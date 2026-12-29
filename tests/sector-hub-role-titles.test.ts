/**
 * Which invented ad titles enter the hubs that name one kind of role.
 *
 * The apprenticeship hub used to list internships, the plumbing hub missed
 * heating and sheet-metal fitters, and office staff, internships, factory
 * workers and gardeners had no hub at all.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { _resetCareerJobsAggregateCache, aggregateCareerLandings } from '../build-plugins/careerJobsAggregate';
import {
  SECTOR_HUB_KEYS,
  jobMatchesSector,
  jobMatchesSectorFallback,
  type SectorCountableJob,
  type SectorHubKey,
} from '../build-plugins/jobSectorLanding';
import * as roleTitles from '../build-plugins/shared/sectorRoleTitles';
import { classifyTrainingRole } from '../scripts/lib/training-role.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

function ad(title: string, extra: Partial<SectorCountableJob> = {}): SectorCountableJob {
  return { title, company: 'Esempio SA', location: 'Lugano', canton: 'TI', ...extra } as SectorCountableJob;
}

/** Every locale must agree: these hubs read the title the employer wrote. */
function isIn(title: string, sector: SectorHubKey, extra?: Partial<SectorCountableJob>): boolean {
  const answers = new Set(LOCALES.map((locale) => jobMatchesSector(ad(title, extra), sector, locale)));
  expect(answers.size, `${title}: the languages disagree on ${sector}`).toBe(1);
  return [...answers][0];
}

function check(sector: SectorHubKey, titles: readonly string[], expected: boolean): void {
  const wrong = titles.filter((title) => isIn(title, sector) !== expected);
  expect(wrong, `${sector} should ${expected ? 'list' : 'leave out'} these titles`).toEqual([]);
}

const APPRENTICES = [
  'Apprendista polimeccanico AFC 2027',
  'Apprendistato come addetta alla logistica CFP',
  'Lernende Kauffrau EFZ',
  'Lehrstelle als Schreiner EFZ 2027',
  'Apprenti cuisinier CFC',
  'Apprentice electrician',
];
const INTERNS = [
  'Stagista marketing',
  'Stage in contabilità (6 mesi)',
  'Praktikantin Kommunikation',
  'Praktikum im Personalwesen',
  'Stagiaire en communication',
  'Finance Intern',
  'Summer Internship 2027',
];

describe('apprenticeships and internships are two hubs', () => {
  it('lists apprentices only among the apprenticeships', () => {
    check('apprendistato', APPRENTICES, true);
    check('stage', APPRENTICES, false);
  });

  it('lists interns only among the internships', () => {
    check('stage', INTERNS, true);
    check('apprendistato', INTERNS, false);
  });

  it('is not misled by words that only look like training', () => {
    const others = [
      'Stage Manager',
      'Backstage Koordinator',
      'Praktiker/in EBA Logistik',
      'International Sales Manager',
      'Internal Auditor',
      'Lehrer Primarschule',
      'Responsabile della formazione',
      'Berufsbildner Elektro',
    ];
    check('stage', others, false);
    check('apprendistato', others, false);
  });

  it('does not take a job because of a wrong translation', () => {
    const translated = { titleByLocale: { it: 'Stagista vendite', en: 'Sales intern', de: 'Praktikant Verkauf', fr: 'Stagiaire vente' } };
    expect(isIn('Sales Associate', 'stage', translated)).toBe(false);
  });

  it('never hides a title that the shared training classifier recognises', () => {
    for (const title of [...APPRENTICES, ...INTERNS]) {
      const kind = classifyTrainingRole(title);
      const word = kind === 'internship' ? roleTitles.INTERNSHIP_WORD : roleTitles.APPRENTICESHIP_WORD;
      expect(kind, title).not.toBeNull();
      expect(word.test(title), `${title}: the word filter drops it`).toBe(true);
    }
  });
});

describe('the internship guide of Lugano', () => {
  it('leaves out apprentices, even when the source marks them as interns', () => {
    const root = mkdtempSync(join(tmpdir(), 'stage-lugano-'));
    const seen = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const jobs = [
      ['Stagista marketing', 'FULL_TIME'],
      ['Assistente comunicazione', 'INTERN'],
      ['Apprendista cuoco AFC', 'INTERN'],
      ['Lernende Kauffrau EFZ', 'INTERN'],
    ].map(([title, employmentType], index) => ({
      ...ad(title), id: `guide-${index}`, slug: `guide-${index}`, employmentType,
      url: `https://example.com/${index}`, addressLocality: 'Lugano', datePosted: seen, postedDate: seen, crawledAt: seen,
    }));
    try {
      mkdirSync(join(root, 'data'));
      writeFileSync(join(root, 'data/jobs.json'), JSON.stringify(jobs));
      _resetCareerJobsAggregateCache();
      const { liveCount, featured } = aggregateCareerLandings(root, Date.now())['stage-lugano'];
      expect(featured.map((job) => job.title).sort()).toEqual(['Assistente comunicazione', 'Stagista marketing']);
      expect(liveCount).toBe(2);
    } finally {
      _resetCareerJobsAggregateCache();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('office staff', () => {
  it('lists clerks, secretaries and assistants in four languages', () => {
    check('impiegati', [
      'Impiegata amministrativa 80%',
      'Impiegato/a di commercio',
      'Segretaria di direzione',
      'Addetto alla segreteria',
      'Assistente di direzione',
      'Kaufmännische Mitarbeiterin',
      'Kauffrau EFZ Administration',
      'Sachbearbeiter Verkaufsinnendienst',
      'Sekretärin 60%',
      'Employée de commerce',
      'Secrétaire médicale',
      'Assistante administrative',
      'Administrative Assistant',
      'Executive Assistant',
    ], true);
  });

  it('leaves out employees who do not work in an office, and heads of institutions', () => {
    check('impiegati', [
      'Impiegato in logistica',
      'Impiegata di pulizia',
      'Impiegato del commercio al dettaglio AFC',
      'Impiegata di ristorazione',
      'Segretario comunale',
      'Generalsekretärin',
      'Gewerkschaftssekretär',
      'Personalberater kaufmännische Berufe',
      'Office-Mitarbeiter Küche',
      'Front Office Manager',
    ], false);
  });

  it('leaves commercial apprentices to the apprenticeships', () => {
    check('impiegati', ['Lernende Kauffrau EFZ', 'Apprendista impiegato di commercio AFC'], false);
    check('apprendistato', ['Lernende Kauffrau EFZ', 'Apprendista impiegato di commercio AFC'], true);
  });
});

describe('factory and general workers', () => {
  it('lists production and general workers in four languages', () => {
    check('operai', [
      'Operaia di produzione',
      'Operaio generico',
      'Operatore di linea di produzione',
      'Addetta al confezionamento',
      'Ausiliario industria alimentare',
      'Produktionsmitarbeiter Schicht',
      'Mitarbeiterin Produktion',
      'Ouvrier de production',
      'Opératrice de fabrication',
      'Factory Worker',
      'Production Operator',
    ], true);
  });

  it('leaves out building sites, farms, roads and people who lead', () => {
    check('operai', [
      'Bauarbeiter',
      'Operaio edile qualificato',
      'Operaio stradale',
      'Operaio agricolo',
      'Hilfsarbeiter Hochbau',
      'Ouvrier viticole',
      'Ouvrier de chantier',
      'Leiter Produktion',
      'Responsabile di produzione',
      'Sozialarbeiter',
    ], false);
  });
});

describe('gardeners', () => {
  const GARDENERS = ['Giardiniere paesaggista', 'Aiuto giardiniere', 'Gärtner EFZ', 'Gärtnerin Unterhalt', 'Landschaftsgärtner', 'Jardinier', 'Jardinière-paysagiste', 'Gardener'];

  it('lists them in four languages, and keeps them in agriculture', () => {
    check('giardinieri', GARDENERS, true);
    check('agricoltura', ['Giardiniere paesaggista', 'Gärtner EFZ', 'Jardinier', 'Gardener'], true);
  });

  it('lists garden apprentices too, like the other trade hubs', () => {
    check('giardinieri', ['Apprendista giardiniere AFC'], true);
  });

  it('leaves out nursery teachers, architects and shop staff', () => {
    check('giardinieri', ['Kindergärtnerin', 'Landschaftsarchitekt', 'Architecte paysagiste', 'Verkäuferin Gärtnerei', 'Maestra di scuola dell’infanzia'], false);
  });
});

describe('plumbing, heating and sheet metal', () => {
  it('lists the building-services trades in four languages', () => {
    check('idraulici', [
      'Idraulico',
      'Installatore di impianti sanitari AFC',
      'Installatore di riscaldamenti',
      'Lattoniere edile',
      'Sanitärinstallateur EFZ',
      'Heizungsinstallateur',
      'Installateur sanitaire CFC',
      'Installateur en chauffage',
      'Ferblantier',
      'Plombier',
      'Plumber',
      'Heating Engineer',
    ], true);
  });

  it('leaves out car bodies and insulation', () => {
    check('idraulici', ['Lattoniere di carrozzeria', 'Carrozziere lattoniere', 'Autospengler', 'Insulation plumber'], false);
  });
});

describe('shop staff', () => {
  it('lists shop assistants, sales staff and cashiers in four languages', () => {
    check('commercio', [
      'Commessa part-time',
      'Commessa/o di vendita al dettaglio',
      'Commessa:o dettaglio',
      'Commessa/Commesso con responsabilità di turno',
      'Venditrice abbigliamento',
      'Cassiera 60%',
      'Impiegata del commercio al dettaglio AFC',
      'Detailhandelsfachfrau EFZ',
      'Mitarbeiter Verkauf',
      'Kassierer',
      'Vendeuse en boulangerie',
      'Caissière',
      'Shop Assistant',
      'Sales Associate',
    ], true);
  });

  it('leaves out orders, head offices and field sales', () => {
    check('commercio', [
      'Tecnico di commessa',
      'Responsabile commesse di progetto',
      'Responsabile di commesse, direttore dei lavori di manutenzione',
      'Capo commessa edilizia',
      'Project manager commesse',
      'Commesse di progetto, assistente tecnico',
      'Elettroinstallatore per commesse di assistenza e industriali',
      'Key Account Manager Retail',
      'Retail Banking Advisor',
      'Verkaufsmitarbeiter im Aussendienst',
      'Mitarbeiter Verkauf Innendienst',
    ], false);
  });
});

describe('the tables behind the hubs', () => {
  it('keeps the new hubs last: similar ads take the first hub that matches', () => {
    expect(SECTOR_HUB_KEYS.slice(-4)).toEqual(['impiegati', 'stage', 'operai', 'giardinieri']);
  });

  it('never fills these hubs from a description or a translated title', () => {
    const job = {
      ...ad('Collaboratrice', { titleByLocale: { it: 'Operaia di produzione', de: 'Gärtnerin' } }),
      description: 'Cerchiamo una stagista o un giardiniere per il nostro ufficio.',
    };
    for (const sector of ['apprendistato', ...SECTOR_HUB_KEYS.slice(-4)] as SectorHubKey[]) {
      expect(jobMatchesSectorFallback(job, sector, 'title'), sector).toBe(false);
      expect(jobMatchesSectorFallback(job, sector, 'description'), sector).toBe(false);
    }
  });

  it('reads long titles full of slashes without backtracking', () => {
    const titles = [
      `Impiegato${'/a'.repeat(60)}`,
      `Operatore${' / b'.repeat(60)}`,
      `Installatore${'/ou'.repeat(60)}`,
      `assistant ${'ou '.repeat(60)}`,
    ];
    const started = performance.now();
    for (const pattern of Object.values(roleTitles)) {
      if (pattern instanceof RegExp) for (const title of titles) pattern.test(title);
    }
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
