/**
 * The professions that exist only as profession × city landings: who matches
 * them, where their slugs go, and that nothing looks for a canton page of theirs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { emitProfessionCityPages, professionCityHubPath } from '../build-plugins/professionCityLandings';
import { planCityLinks, professionCityLinksPlugin } from '../build-plugins/professionCityLinksPlugin';
import {
  germanRoleOpenings,
  professionCityRoleInSentence,
  professionCityRoleName,
  professionCitySearchRole,
} from '../build-plugins/professionCityNames';
import { buildProfessionCityPath, getProfessionCityDef, getProfessionCityPages } from '../build-plugins/professionCityData';
import {
  ALL_PROFESSION_CITY_IDS,
  CITY_ONLY_PROFESSION_IDS,
  CITY_ONLY_ROLES,
  professionCityRoleSlug,
  type CityOnlyProfessionId,
} from '../build-plugins/professionCityRoles';
import {
  _resetProfessionJobsAggregateCache,
  aggregateProfessionJobsByCanton,
  aggregateProfessionJobsByCity,
} from '../build-plugins/professionJobsAggregate';
import { PROFESSION_LOCALES } from '../build-plugins/professionLandingsData';
import { resolveProfessionCitiesFlushed, resolveProfessionCantonsFlushed, resolveStaticPagesFlushed } from '../build-plugins/shared/buildSignals';
import { SITE_MAP_PAGE_DIR } from '../build-plugins/shared/siteMapPageDir';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  _resetProfessionJobsAggregateCache();
});

function temporaryRoot(jobs: readonly object[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profession-city-roles-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(jobs));
  // The emitter refuses to run on an empty publication ledger.
  fs.writeFileSync(path.join(root, 'data', 'url-first-seen.json'), JSON.stringify({ '/unrelated': '2026-10-01' }));
  return root;
}

function rawJob(n: number | string, title: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `job-${n}`,
    slug: `job-${n}`,
    title,
    company: `Test ${n} AG`,
    canton: 'ZH',
    addressLocality: 'Winterthur',
    location: 'Winterthur',
    ...over,
  };
}

const matches = (id: CityOnlyProfessionId, title: string): boolean => {
  const { ignore, title: pattern, exclude } = CITY_ONLY_ROLES[id];
  return pattern.test(ignore ? title.replace(ignore, ' ') : title) && !exclude?.test(title);
};

describe('city-only professions: slugs and names', () => {
  it('gives every profession its own slug in every locale', () => {
    for (const locale of PROFESSION_LOCALES) {
      const slugs = ALL_PROFESSION_CITY_IDS.map((id) => professionCityRoleSlug(locale, id));
      expect(new Set(slugs).size).toBe(slugs.length);
      for (const slug of slugs) expect(slug).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
    }
  });

  it('writes a phrase as «Stellen als …» and a word as a compound', () => {
    expect(germanRoleOpenings('Schreiner', 'Stellen')).toBe('Schreiner-Stellen');
    expect(germanRoleOpenings('Fachperson Apotheke', 'Stellen')).toBe('Stellen als Fachperson Apotheke');
    expect(germanRoleOpenings('Lehrperson', 'Stelle')).toBe('Stelle als Lehrperson');
  });

  it('keeps acronyms and German nouns capitalised inside a sentence', () => {
    expect(professionCityRoleInSentence('de', 'assistente-medico')).toBe('MPA');
    expect(professionCityRoleInSentence('en', 'informatico')).toBe('IT specialist');
    expect(professionCityRoleInSentence('it', 'venditore')).toBe('addetto alle vendite');
    expect(professionCityRoleName('fr', 'venditore')).toBe('Vendeur');
  });

  it('has a search term without gender slashes in every locale', () => {
    for (const id of CITY_ONLY_PROFESSION_IDS) {
      for (const locale of PROFESSION_LOCALES) expect(professionCitySearchRole(locale, id)).toMatch(/^[^/()]+$/);
    }
  });
});

describe('city-only professions: the title has to name the person', () => {
  it.each([
    ['venditore', 'Verkäufer:in Teilzeit 60%', 'Verkaufsberater Aussendienst'],
    ['medico', 'Assistenzärztin Innere Medizin', 'Secrétaire au département de médecine'],
    ['medico', 'Chef de clinique en médecine interne', 'Tierärztin Kleintiere'],
    ['capoprogetto', 'Projektleiter/in Tiefbau', 'Zeichner mit Projektleitung'],
    ['capocantiere', 'Bauleiter Hochbau', 'Bauleitender Monteur'],
    ['informatico', 'Senior Java Developer', 'Business Developer Schweiz'],
    ['metalcostruttore', 'Metallbauer EFZ', 'Projektassistenz Metallbau'],
    ['falegname', 'Schreiner/in 100%', 'Büroangestellte Schreinerei'],
    ['falegname', 'Menuisier poseur', 'Schreiner/in als Personalberater/in'],
    ['giardiniere', 'Gärtner/in EFZ', 'Buchhalter/in Gartenbau'],
    ['assistente-medico', 'MPA 60-80%', 'MPA Tierklinik'],
    ['idraulico', 'Sanitärinstallateur EFZ', 'Meccanico oleodinamico e idraulico'],
    ['meccatronico', 'Automobil-Mechatroniker', 'Luftfahrzeugmechaniker/-in'],
    ['meccatronico', 'Automechaniker (m/w)', 'Landmaschinenmechaniker'],
    ['consulente-vendita', 'Verkaufsberater Innendienst', 'Verkaufsleiter Aussendienst'],
    ['installatore-riscaldamento', 'Heizungsmonteur', 'Lüftungsmonteur'],
    ['pittore', 'Maler EFZ', 'Sachbearbeiterin Malergeschäft'],
    ['lattoniere', 'Spengler EFZ', 'Dachdecker EFZ'],
    ['gruista', 'Kranführer Kat. A', 'Maschinist Verpackung'],
    ['panettiere', 'Bäcker-Konditor', 'Verkäuferin Bäckerei'],
    ['custode', 'Hauswart 100%', 'Concierge de nuit, hôtel 5*'],
    ['aiuto-cucina', 'Mitarbeiter:in Küche', 'Mitarbeiter:in Küchenplanung & Verkauf'],
    ['controller', 'Financial Controller', 'Leiter Controlling'],
    ['ricercatore', 'Postdoc in Biochemistry', 'Wissenschaftlicher Mitarbeiter Amt für Verkehr'],
    ['giurista', 'Legal Counsel', 'Paralegal 80%'],
    ['acquisitore', 'Strategischer Einkäufer', 'Procurement Analyst'],
  ] as const)('%s', (id, yes, no) => {
    expect(matches(id, yes)).toBe(true);
    expect(matches(id, no)).toBe(false);
  });

  it.each([
    'Carpentiere (M/F)',
    'Carpentiere AFC – Officina e posa (M/F/D)',
    'Aiuto carpentiere',
    'Carpentiere/trice (m/f/d)',
    'Squadra di carpentieri',
    'Holzbaubearbeiter/in für Systembau und Innenausbau',
  ])('carpentiere: %s', (title) => {
    expect(matches('carpentiere', title)).toBe(true);
  });

  it('leaves the metal and formwork «carpentiere» out', () => {
    for (const title of ['Carpentiere metallico', 'Carpentieri in ferro', 'Carpentiere casserista', 'Carpentiere edile – casseri']) {
      expect(matches('carpentiere', title), title).toBe(false);
    }
  });

  it.each([
    ['meccatronico', 'Apprendisti meccatronici d\'automobili AFC (m/f)'],
    ['gruista', 'Pneukranfahrer / in 100%'],
    ['gruista', 'Chauffeur camion-grue (h/f)'],
    ['controller', '(Senior) Bereichscontroller:in 80–100 %'],
    ['controller', 'Produktionscontroller (m/w/d)'],
  ] as const)('reads the other wordings of %s: %s', (id, title) => {
    expect(matches(id, title)).toBe(true);
  });

  it('counts a «Maschinist» only when the site word follows', () => {
    expect(matches('gruista', 'Maschinist / Maschinistin Tiefbau')).toBe(true);
    expect(matches('gruista', 'Maschinist M3')).toBe(true);
    expect(matches('gruista', 'Kranbahn Verpackung: Maschinist')).toBe(false);
  });

  it('reads a title sent with decomposed accents', () => {
    const root = temporaryRoot([rawJob(1, 'Ga\u0308rtner/in EFZ')]);
    expect(aggregateProfessionJobsByCity(root).winterthur?.giardiniere?.liveCount).toBe(1);
  });
});

describe('city-only professions: aggregation', () => {
  it('counts the canton by itself and leaves the canton family without them', () => {
    const root = temporaryRoot([
      rawJob(1, 'Schreiner EFZ'),
      rawJob(2, 'Schreiner EFZ', { addressLocality: 'Uster', location: 'Uster' }),
      rawJob(3, 'Schreiner EFZ', { addressLocality: '', location: 'Kanton Zürich' }),
    ]);
    const snapshot = aggregateProfessionJobsByCity(root).winterthur?.falegname;
    expect(snapshot?.liveCount).toBe(1);
    expect(snapshot?.cantonLiveCount).toBe(3);
    expect(Object.keys(aggregateProfessionJobsByCanton(root).ZH)).not.toContain('falegname');
  });

  it('extends the existing recognisers to the wordings they missed', () => {
    const root = temporaryRoot([
      rawJob(1, 'Fachfrau/-mann Gesundheit EFZ'),
      rawJob(2, 'Teamleitung Pflege 80%'),
      rawJob(3, 'Betriebselektriker'),
      rawJob(4, 'Employé-e de commerce'),
      rawJob(5, 'Bauingenieur/in'),
      rawJob(6, 'Mitarbeiterin Reinigung'),
      rawJob(7, 'Assistante dentaire'),
      rawJob(8, 'Köchin EFZ'),
      rawJob(9, 'Chef de Rang'),
      rawJob(10, 'Chefmetzger'),
    ]);
    const zh = aggregateProfessionJobsByCanton(root).ZH;
    for (const id of ['oss', 'infermiere', 'elettricista', 'impiegato', 'ingegnere', 'addetto-pulizie', 'assistente-dentale', 'cuoco', 'cameriere', 'macellaio'] as const) {
      expect(zh[id].liveCount, id).toBeGreaterThan(0);
    }
  });
});

describe('city-only professions: pages', () => {
  const jobs = [1, 2, 3].map((n) => rawJob(n, `Schreiner EFZ ${n}`));

  it('writes the page in four locales, with a text search and no canton link', async () => {
    const root = temporaryRoot(jobs);
    const { emittedPaths } = await emitProfessionCityPages({ rootDir: root, distDir: path.join(root, 'dist') });
    const paths = PROFESSION_LOCALES.map((locale) => buildProfessionCityPath(locale, 'winterthur', 'falegname'));
    expect(emittedPaths).toEqual(expect.arrayContaining(paths));
    expect(paths[0]).toBe('/lavoro-winterthur-falegname/');
    const read = (p: string): string => fs.readFileSync(path.join(root, 'dist', p, 'index.html'), 'utf8');
    const de = read(paths[2]);
    expect(de).toContain('3 Schreiner-Stellen in Winterthur');
    expect(de).not.toContain('Schreiner-Stellen im Kanton');
    expect(de).not.toMatch(/href="\/de\/arbeit-(?:zuerich|kanton-zuerich)-schreiner\/"/);
    expect(de).toContain('?q=schreiner+winterthur"');
    expect(read(paths[0])).toContain('Lavoro come falegname a Winterthur: 3 offerte');
  });

  it('links them from the city hub without asking for a canton page', async () => {
    const root = temporaryRoot(jobs);
    const dist = path.join(root, 'dist');
    const { emittedPaths } = await emitProfessionCityPages({ rootDir: root, distDir: dist });
    for (const locale of PROFESSION_LOCALES) {
      const sitemapDir = path.join(dist, SITE_MAP_PAGE_DIR[locale]);
      fs.mkdirSync(sitemapDir, { recursive: true });
      fs.writeFileSync(path.join(sitemapDir, 'index.html'), '<html><body><main></main></body></html>');
    }
    resolveProfessionCitiesFlushed(emittedPaths);
    resolveProfessionCantonsFlushed([]);
    resolveStaticPagesFlushed();
    const plugin = professionCityLinksPlugin(root) as unknown as { closeBundle: () => Promise<void> };
    await expect(plugin.closeBundle()).resolves.toBeUndefined();
    expect(fs.readFileSync(path.join(dist, SITE_MAP_PAGE_DIR.it, 'index.html'), 'utf8')).toContain('/lavoro-winterthur-falegname/');
  });

  it('lists every profession on the city hub and none of them on the site map', async () => {
    const titles = [
      'Verkäufer', 'Schreiner', 'Maler', 'Gärtner', 'Zimmermann', 'Informatiker', 'Metallbauer',
      'Filialleiter', 'Lehrperson', 'Kranführer', 'Gipser', 'Servicetechniker', 'Projektleiter', 'Kundenberater',
    ];
    const root = temporaryRoot(titles.flatMap((title, t) => [1, 2, 3].map((n) => rawJob(`${t}-${n}`, `${title} EFZ ${n}`))));
    const dist = path.join(root, 'dist');
    const fileOf = (p: string): string => path.join(dist, p, 'index.html');
    const { emittedPaths } = await emitProfessionCityPages({ rootDir: root, distDir: dist });
    const hubs = PROFESSION_LOCALES.map((locale) => professionCityHubPath(locale, getProfessionCityDef('winterthur')!));
    for (const p of [...hubs, ...PROFESSION_LOCALES.map((locale) => SITE_MAP_PAGE_DIR[locale])]) {
      fs.mkdirSync(path.dirname(fileOf(p)), { recursive: true });
      fs.writeFileSync(fileOf(p), '<html><body><main></main></body></html>');
    }
    resolveProfessionCitiesFlushed(emittedPaths);
    resolveProfessionCantonsFlushed([]);
    resolveStaticPagesFlushed();
    const plugin = professionCityLinksPlugin(root) as unknown as { closeBundle: () => Promise<void> };
    await plugin.closeBundle();

    PROFESSION_LOCALES.forEach((locale, i) => {
      const links = planCityLinks(locale, getProfessionCityPages()).byCity.get('winterthur')!;
      expect(links.length).toBeGreaterThan(12);
      const hub = fs.readFileSync(fileOf(hubs[i]!), 'utf8');
      const siteMap = fs.readFileSync(fileOf(SITE_MAP_PAGE_DIR[locale]), 'utf8');
      expect(siteMap).toContain(`href="${hubs[i]}"`);
      for (const { href } of links) {
        expect(hub).toContain(`href="${href}"`);
        expect(siteMap).not.toContain(`href="${href}"`);
      }
    });
  });
});
