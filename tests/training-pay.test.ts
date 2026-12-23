import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildJobPostingFaqPairs, type FaqLocale } from '../build-plugins/shared/jobPostingFaq';
import { buildJobPostingFacts, buildJobPostingSchema, type JobInput } from '../build-plugins/shared/jobPostingSchema';
import { realSalaryMedianChf } from '../build-plugins/shared/realSalaryMedian';
import { buildJobsStatsSummary } from '../scripts/lib/job-board-stats.mjs';
import { ensureStructuredSalary, withCurrentTrainingEstimate } from '../scripts/lib/structured-salary.mjs';
import { APPRENTICESHIP_PAY, FEDERAL_INTERNSHIP_MONTHLY, MEDIAN_BANDS, trainingPayBand } from '../scripts/lib/training-pay.mjs';
import { classifyTrainingRole, TRAINING_FALLBACK_BAND, withoutTrainingRoles } from '../scripts/lib/training-role.mjs';

/** What the estimator printed until December 2026 on a logistics apprenticeship in Vaud. */
const EMPLOYEE_BAND = { salaryMin: 60500, salaryMax: 91500 };
const LOGISTICS_APPRENTICE = {
  title: 'Apprentissage de logisticienne/logisticien CFC',
  company: 'Azienda di prova SA',
  category: 'logistics',
  canton: 'VD',
  location: 'Lausanne',
};

describe('riconoscimento dei ruoli formativi dal titolo originale', () => {
  it.each([
    ['Lehrstelle Detailhandelsfachfrau/-mann EFZ', 'apprenticeship'],
    ['Lernende/r Logistiker:in EFZ', 'apprenticeship'],
    ['Apprentissage de gestionnaire du commerce de détail CFC', 'apprenticeship'],
    ['Apprendista impiegato di commercio AFC', 'apprenticeship'],
    ['Tirocinio impiegata di vendita AFC', 'apprenticeship'],
    ['Praktikant:in Marketing', 'internship'],
    ['Stagiaire en communication', 'internship'],
    ['Stagista ufficio tecnico', 'internship'],
    ['Finance Intern', 'internship'],
    ['Schnupperlehre Köchin/Koch', 'orientation'],
    ['Berufswahlpraktikum Dentalassistent/in', 'orientation'],
    ['Auszubildende/r Fachfrau/Fachmann Gesundheit EFZ', 'apprenticeship'],
    // La parola fra parentesi, o accanto a una di coordinamento, è ancora il ruolo di chi si candida.
    ['Fachfrau / Fachmann Betreuung EFZ (Lehrstelle)', 'apprenticeship'],
    ['Lernende Fachfrau Betreuung Kind/Lernender Fachmann Betreuung Kind', 'apprenticeship'],
    ['Gestionnaire du commerce de détail - textile (apprentissage)', 'apprenticeship'],
    ['Apprentissage Automaticien/ne CFC', 'apprenticeship'],
    ['Junior Project Coordinator (Internship)', 'internship'],
    ['Internship - Career Center Coordinator', 'internship'],
    ['Retail Auditor Intern - EMEA Internship Program', 'internship'],
    ['Wissenschaftliche/-r Hochschulpraktikant/-in', 'internship'],
    ['Stage en gestion de projet', 'internship'],
    // «(intern)» dice chi può candidarsi e non cancella il ruolo; dopo «in» può esserci un luogo.
    ['Lehrstelle Kaufmann EFZ (intern)', 'apprenticeship'],
    ['Apprendista (intern) impiegato di commercio AFC', 'apprenticeship'],
    ['Praktikant Softwareentwicklung (intern)', 'internship'],
    ['Stage Marketing in Lugano', 'internship'],
    // Il ruolo offerto dopo una professione: il posto, la persona, il diploma accanto.
    ['Logistiker:in Lehrstelle 2027', 'apprenticeship'],
    ['Logistiker EBA - Lehre', 'apprenticeship'],
    ['Kauffrau / Kaufmann Bank in Chur (Lehrbeginn 2027)', 'apprenticeship'],
    ['Cuoco (apprendistato)', 'apprenticeship'],
    ['Employé de commerce en apprentissage', 'apprenticeship'],
    ['Avocat·e·s stagiaires', 'internship'],
    ['Assistente marketing in stage', 'internship'],
    ['Event Manager Internship', 'internship'],
    ['Marketing intern', 'internship'],
    ['Juristisches Volontariat', 'internship'],
    // «intern» in un titolo che non è tedesco: chi si forma, non chi è già in azienda.
    ['Junior controller intern', 'internship'],
    ['FHH forum, intern', 'internship'],
    ['Auditor intern', 'internship'],
    // «Ausbildung» vale con un mestiere che si impara con il tirocinio EFZ/EBA.
    ['Ausbildung als Fachfrau / Fachmann Gesundheit EFZ ab August 2027', 'apprenticeship'],
    ['Ausbildung Augenoptiker EFZ (w/m/d)', 'apprenticeship'],
    ['2 Ausbildungsplätze als Kauffrau/Kaufmann EFZ', 'apprenticeship'],
    ['Köchin / Koch EFZ in Ausbildung 2027 (m/w/d)', 'apprenticeship'],
    ['Detailhandelsfachfrau/-mann Möbel (Ausbildung)', 'apprenticeship'],
    ['Formation Cuisinier/ère CFC', 'apprenticeship'],
    ['Formazione Cuoco/a AFC', 'apprenticeship'],
  ])('«%s» → %s', (title, kind) => {
    expect(classifyTrainingRole(title)).toBe(kind);
  });

  it.each([
    'Logistiker:in EFZ',
    'Berufsbildner:in Logistik',
    'Verantwortliche:r Lernende',
    'Responsable des apprentis',
    'Maître d’apprentissage horlogerie (H/F)',
    'Trainer:in (Lernende)',
    'Teamleitung Lernende und Berufsbildung',
    'Head of Apprenticeship Program',
    'Program Manager Apprenticeships',
    'Apprenticeship Trainer',
    'HR Specialist - Apprenticeship & Vocational Training',
    'Coordinatrice stages',
    'Assistant-e en soins et santé communautaire avec mandat d’encadrement apprenti-e-s',
    'Chef·fe de stage',
    'Referente per gli apprendisti',
    'Lernende Organisation Coach',
    // «Intern» tedesco: dentro l’azienda.
    'Mitarbeiter Verkauf intern',
    'Buchhalter/in (intern)',
    'Software-Entwickler intern',
    'Oberärztin für intern.-onkologische Rehabilitation',
    'Sachbearbeiter (m/w) intern',
    'Koch (intern)',
    'Projektleiter intern',
    'Hauswart, intern',
    'Stellvertretung intern',
    'Kundenberater intern/extern',
    // La parola segue un altro ruolo: chi si candida lavora con apprendisti e stagisti.
    'Verkäufer:in Lehrlinge begleiten',
    'Recruiter Apprenticeship Program',
    'Talent Acquisition Partner – Apprentices & Interns',
    'Software Engineer Lernende Unterstützung',
    'HR Business Partner Lernende',
    'Praxisanleiter Auszubildende',
    'Metallbauer/in EFZ mit Betreuung von Lernenden',
    'Gestionnaire RH apprentis et stagiaires',
    'Responsabile tirocini e stage',
    'Lehrperson Vorlehre',
    'Koch mit abgeschlossener Lehre',
    // Il diploma da solo è di chi ce l'ha già; le scuole superiori non sono un tirocinio.
    'Informatiker/in EFZ Applikationsentwicklung',
    'Ausbildung dipl. Pflegefachperson HF, September 2027',
    'Filialleiter*in in Ausbildung',
    'Leiter/in Ausbildung Logistiker EFZ',
    'Lehrperson in der Ausbildung Mediamatiker:in EFZ',
    'Schreiner EFZ für Ausbildung von Lernenden',
    'Assistante en pharmacie CFC – Formation continue',
    // L’apprendimento delle macchine.
    'Ingénieur apprentissage automatique',
    'Ingénieur(e) en apprentissage par renforcement',
    // Lo stage che non è un tirocinio: il palco, la fase, l’incarico a termine delle ferrovie.
    'Restaurant supervisor (m/w) - restaurant is your stage',
    'Stage Teamleiter:in in Zürich Altstetten',
    'Ressourcenplaner:in Einsatzplanung (Stage 18 Monate)',
    'Early Stage Investment Manager',
    'Stage Manager',
    'International Account Manager',
    '',
  ])('«%s» resta un impiego', (title) => {
    expect(classifyTrainingRole(title)).toBeNull();
  });
});

describe('fasce per anno di formazione', () => {
  it('apprendista in logistica: i salari raccomandati, non quelli di un dipendente', () => {
    // 800 CHF al primo anno e 1'450 all'ultimo per dodici mensilità: l'elenco svizzero non parla di tredicesima.
    expect(trainingPayBand(LOGISTICS_APPRENTICE.title, 'VD')).toMatchObject({ min: 9600, max: 17400, kind: 'apprenticeship', profession: 'logistics' });
    // La formazione biennale si ferma al secondo anno.
    expect(trainingPayBand('Apprentissage de logisticien AFP', 'VD')).toMatchObject({ min: 9600, max: 13200 });
  });

  it('in Ticino valgono i minimi cantonali della professione', () => {
    // Commercio al dettaglio AFC: 650 e 1'100 CHF per tredici mensilità.
    expect(trainingPayBand('Apprendista impiegato del commercio al dettaglio AFC', 'TI')).toMatchObject({ min: 8500, max: 14300 });
  });

  it('il muratore ticinese è pagato a ore: 42 per 52 settimane, tredicesima compresa', () => {
    const hoursPerYear = 42 * 52;
    const year = (hourly: number) => Math.round((hourly * hoursPerYear) / 100) * 100;
    expect(trainingPayBand('Apprendista muratore AFC', 'TI')).toMatchObject({ min: year(6.6), max: year(13.25) });
    expect(trainingPayBand('Apprendista muratore CFP', 'TI')).toMatchObject({ min: year(4.8), max: year(8) });
  });

  it('stage di 52 settimane in Ticino: dal minimo cantonale di 1\'300 CHF per tredici mensilità', () => {
    expect(trainingPayBand('Stage 52 settimane impiegata/impiegato di commercio', 'TI')).toMatchObject({ min: 16900, max: 25100, kind: 'internship' });
  });

  it('stage universitario: le retribuzioni della Confederazione per dodici mesi', () => {
    const { duringBachelor, afterMaster } = FEDERAL_INTERNSHIP_MONTHLY;
    expect(trainingPayBand('Hochschulpraktikum Kommunikation', 'BE')).toMatchObject({ min: duringBachelor * 12, max: afterMaster * 12, kind: 'internship' });
  });

  it('ogni riga delle tabelle ha importi crescenti e plausibili', () => {
    for (const [profession, , regions] of APPRENTICESHIP_PAY) {
      for (const pay of Object.values(regions).flatMap((region) => Object.values(region as Record<string, string>))) {
        // Conta l'importo più alto di ogni anno: l'agricoltore parte da 1'400 CHF al secondo e da 1'250 al terzo.
        const years = pay.split(' x')[0].split(' | ').map((year) => Number(year.split('-').at(-1)));
        expect(years, `${profession}: ${pay}`).toEqual([...years].sort((a, b) => a - b));
        expect(Math.min(...years), String(profession)).toBeGreaterThanOrEqual(200);
        // Il massimo dell'elenco SDBB: posatore di pavimenti AFC, quarto anno, 3'000 CHF.
        expect(Math.max(...years), String(profession)).toBeLessThanOrEqual(3000);
      }
    }
  });

  it('la fascia generica usata nel browser esce dalle stesse tabelle', () => {
    expect(TRAINING_FALLBACK_BAND.apprenticeship).toEqual(MEDIAN_BANDS.ch);
    expect(TRAINING_FALLBACK_BAND.orientation).toEqual(TRAINING_FALLBACK_BAND.apprenticeship);
    expect(TRAINING_FALLBACK_BAND.internship).toEqual({
      min: FEDERAL_INTERNSHIP_MONTHLY.duringBachelor * 12,
      max: FEDERAL_INTERNSHIP_MONTHLY.afterMaster * 12,
    });
  });
});

describe('annunci già salvati con lo stipendio di un dipendente', () => {
  it.each(['estimated', 'reported'])('la vecchia stima segnata «%s» viene rifatta', (salarySource) => {
    const { job } = ensureStructuredSalary({ ...LOGISTICS_APPRENTICE, ...EMPLOYEE_BAND, salarySource });
    expect(job).toMatchObject({ salaryMin: 9600, salaryMax: 17400, salarySource: 'estimated' });
    expect(job.baseSalary.value).toMatchObject({ minValue: 9600, maxValue: 17400, unitText: 'YEAR' });
    expect(ensureStructuredSalary(job).changed).toBe(false);
  });

  it('un salario scritto dall’azienda resta com’è', () => {
    const published = { ...LOGISTICS_APPRENTICE, salaryMin: 10200, salaryMax: 16900, salarySource: 'reported' };
    expect(ensureStructuredSalary(published).job).toMatchObject({ salaryMin: 10200, salaryMax: 16900, salarySource: 'reported' });
    expect(withCurrentTrainingEstimate(published)).toBe(published);
  });

  it('la cifra scritta nell’annuncio vince anche quando coincide con una nostra fascia', () => {
    const intern = { title: 'Stage Marketing in Lugano', category: 'marketing', canton: 'TI', ...EMPLOYEE_BAND, salarySource: 'reported' };
    expect(ensureStructuredSalary(intern).job).toMatchObject({ salaryMin: 34500, salarySource: 'estimated' });
    for (const description of ['Compenso annuo: CHF 60\'500 – 91\'500.', 'Offriamo 60’500 franchi all’anno.', 'Lohn: 7\'625 CHF pro Monat, zwölfmal.']) {
      expect(ensureStructuredSalary({ ...intern, description }).job, description).toMatchObject({ ...EMPLOYEE_BAND, salarySource: 'reported' });
    }
    // Un numero che non è una paga non è una dichiarazione.
    expect(ensureStructuredSalary({ ...intern, description: 'Azienda con 60\'500 clienti.' }).job.salarySource).toBe('estimated');
  });

  it.each([
    ['Ausbildung als Fachfrau / Fachmann Gesundheit EFZ ab August 2027', 'BS', 'healthcare', 64500, 110000, 'apprenticeship'],
    ['Ausbildung Augenoptiker EFZ (w/m/d)', 'BE', 'retail', 68500, 104000, 'apprenticeship'],
    ['Junior controller intern', 'TI', 'finance', 41600, 63000, 'internship'],
    ['FHH forum, intern', 'GE', 'other', 51100, 77500, 'internship'],
  ])('la stima da impiegato già salvata si ricalcola: «%s»', (title, canton, category, salaryMin, salaryMax, kind) => {
    for (const salarySource of ['estimated', 'reported', undefined]) {
      const job = ensureStructuredSalary({ title, canton, category, salaryMin, salaryMax, salarySource, company: 'Azienda di prova SA' }).job;
      expect(job.salarySource).toBe('estimated');
      expect(job.salaryMax).toBeLessThan(kind === 'apprenticeship' ? 25000 : salaryMin * 1.31);
      expect([job.salaryMin, job.salaryMax]).not.toEqual([salaryMin, salaryMax]);
    }
  });

  it('una nostra stima non diventa mai la cifra dell’azienda quando l’annuncio viene letto in altro modo', () => {
    const internPay = { salaryMin: 34500, salaryMax: 54000, salarySource: 'estimated' };
    const employee = { ...LOGISTICS_APPRENTICE, title: 'Logisticien CFC' };
    const fresh = ensureStructuredSalary(employee).job;
    // Letto come stage fino a ieri, oppure con il settore di un'altra categoria.
    for (const stored of [internPay, { salaryMin: 79000, salaryMax: 134500, salarySource: 'estimated' }]) {
      expect(ensureStructuredSalary({ ...employee, ...stored }).job).toMatchObject({
        salaryMin: fresh.salaryMin, salaryMax: fresh.salaryMax, salarySource: 'estimated',
      });
    }
    // Le tabelle degli apprendisti cambiano ogni anno: la fascia dell'anno prima è ancora una stima.
    expect(ensureStructuredSalary({ ...LOGISTICS_APPRENTICE, salaryMin: 9300, salaryMax: 17100, salarySource: 'estimated' }).job)
      .toMatchObject({ salaryMin: 9600, salaryMax: 17400, salarySource: 'estimated' });
    // Una cifra che nessun nostro modello produce arriva dall'azienda, anche con il segno vecchio.
    expect(ensureStructuredSalary({ ...employee, salaryMin: 71234, salaryMax: 80000, salarySource: 'estimated' }).job)
      .toMatchObject({ salaryMin: 71234, salarySource: 'reported' });
  });

  it('l’archivio degli annunci chiusi si corregge in lettura, gli impieghi non cambiano', () => {
    const archived = { ...LOGISTICS_APPRENTICE, ...EMPLOYEE_BAND, salarySource: 'reported' };
    expect(withCurrentTrainingEstimate(archived)).toMatchObject({ salaryMin: 9600, salaryMax: 17400 });
    const employee = { ...archived, title: 'Logisticien CFC' };
    expect(withCurrentTrainingEstimate(employee)).toBe(employee);
    expect(withCurrentTrainingEstimate(undefined)).toBeUndefined();
  });
});

describe('pagina dell’annuncio', () => {
  const YEAR_WORDS: Record<FaqLocale, [string, string]> = {
    it: ['primo anno di tirocinio', 'associazioni professionali'],
    en: ['first year of the apprenticeship', 'trade associations'],
    de: ['erste Lehrjahr', 'Berufsverbände'],
    fr: ['première année d\'apprentissage', 'associations professionnelles'],
  };
  const input: JobInput = { ...LOGISTICS_APPRENTICE, slug: 'annuncio-di-prova', url: 'https://example.com/annuncio' };
  const salaryAnswer = (job: JobInput, locale: FaqLocale) => buildJobPostingFaqPairs(buildJobPostingFacts(job, locale), {
    locale, jobUrl: 'https://example.com/annuncio', cantonDisplay: 'Vaud', isTicino: false,
  })[0].a;

  it.each(Object.keys(YEAR_WORDS) as FaqLocale[])('%s: la risposta sullo stipendio dice su quali anni e su quale fonte si basa', (locale) => {
    const estimated = { ...input, salaryMin: 9600, salaryMax: 17400, salarySource: 'estimated' };
    for (const words of YEAR_WORDS[locale]) expect(salaryAnswer(estimated, locale)).toContain(words);
    const published = { ...estimated, salarySource: 'reported' };
    expect(salaryAnswer(published, locale)).not.toContain(YEAR_WORDS[locale][1]);
  });

  it('un titolo tradotto non fa perdere il ruolo: conta quello scritto dall’azienda', () => {
    const translated = { ...input, title: 'Logista interno', sourceTitle: 'Praktikant:in Logistik' };
    expect(buildJobPostingFacts(translated, 'it').salary).toMatchObject({ training: 'internship' });
  });

  it('senza alcuna cifra salvata il baseSalary usa la fascia dell’apprendistato', () => {
    const schema = buildJobPostingSchema(input, { locale: 'it', url: 'https://example.com/annuncio' });
    const { min, max } = TRAINING_FALLBACK_BAND.apprenticeship;
    expect(schema?.baseSalary.value).toMatchObject({ minValue: min, maxValue: max });
  });
});

describe('medie e fasce che riassumono più annunci', () => {
  const employee = { title: 'Logistiker:in EFZ', salaryMin: 62000 };
  const apprentice = { title: 'Lernende:r Logistiker:in EFZ', salaryMin: 9600 };

  it('gli apprendisti non abbassano lo stipendio dei dipendenti', () => {
    expect(withoutTrainingRoles([employee, apprentice])).toEqual([employee]);
  });

  it('un gruppo di soli apprendisti resta com’è', () => {
    expect(withoutTrainingRoles([apprentice])).toEqual([apprentice]);
  });

  it('le statistiche contano tutti gli annunci e tengono separate le medie', () => {
    const board = [
      { ...employee, slug: 'a', salaryMax: 78000 },
      { ...apprentice, slug: 'b', salaryMax: 17400 },
    ];
    expect(buildJobsStatsSummary(board).salary.coverage).toMatchObject({
      jobsWithSalary: 2, coveragePct: 100, avgMin: 62000, avgMax: 78000, medianMid: 70000,
      training: { jobsWithSalary: 1, avgMin: 9600, avgMax: 17400 },
    });
  });

  it('la mediana di una professione non conta la paga pubblicata per un apprendista', () => {
    const reported = (title: string, salaryMin: number) => ({ title, salaryMin, salaryMax: salaryMin, salarySource: 'reported' });
    const staff = [60000, 64000, 68000].map((pay) => reported('Logistiker:in EFZ', pay));
    expect(realSalaryMedianChf([...staff, reported('Lernende:r Logistiker:in EFZ', 9600)])).toBe(64000);
  });

  it('le pagine azienda chiamano annue le cifre annue', () => {
    const plugin = readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const start = plugin.indexOf('const renderCompanyHubSalaryRangeHtml');
    const hub = plugin.slice(start, plugin.indexOf('const renderCompanyHubFaqHtml', start));
    expect(start).toBeGreaterThan(0);
    expect(hub).toContain('Stima lorda annua');
    expect(hub).not.toMatch(/lordo\/mese|al mese|gross\/month|per month|brutto\/Monat|pro Monat|brut\/mois|par mois/);
  });
});
