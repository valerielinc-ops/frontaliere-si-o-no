// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { archivedPostalLocationCorrection, unambiguousArchivedCanton, withInferredCanton } from '../build-plugins/shared/archivedRecordCanton';
import { buildArchivedJobPosting } from '../build-plugins/shared/archivedJobPosting';
import type { ExpiredArchiveRecordWithIdentity } from '../build-plugins/shared/expiredArchiveOwner';
import { verifiedExpiredArchiveRoute } from '../build-plugins/shared/expiredArchiveOwner';
import { resolveExpiredRouteForEmission } from '../build-plugins/shared/expiredArchiveRoute';
import { ExpiredArchiveOwnerIndex, ExpiredSliceOverflow } from '../build-plugins/shared/expiredSliceOverflow';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import municipalities from '../data/canton-municipalities.json';

// Most archived rows carry only `location`. The site build may publish them from
// the canton their place proves, but only where the explicit evidence publishes
// nothing: adding inference must never move or drop a page that exists without it.
type Row = ExpiredArchiveRecordWithIdentity;
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const row = (location: string, city: string, extra: Record<string, unknown> = {}): Row => ({
  id: `job-${city}`,
  title: 'Metzger 100%',
  company: 'Coop',
  companyKey: 'coop-ticino',
  url: `https://jobs.example.ch/${extra.id ?? city}`,
  slug: `metzger-coop-${city}`,
  slugByLocale: { de: `metzger-coop-${city}` },
  location,
  ...extra,
} as Row);

const claims = (job: Row) => jobDetailOwnershipRouteClaimsFor(job, { expired: true })
  .filter((claim) => claim.locale === 'de');
const emission = (job: Row) => resolveExpiredRouteForEmission(job, 'de', String(job.slugByLocale?.de));

describe('archive content with a written postcode', () => {
  it('corrects an archived Biel address while retaining the Wallis URL', () => {
    const job = row('2503 Biel', 'biel', {
      canton: 'VS', postalCode: '3989', addressLocality: 'Vallese', salaryCurrency: 'CHF',
    });
    const route = emission(job);
    expect(route).toMatchObject({ kind: 'resolved', path: '/de/jobs-im-wallis/metzger-coop-biel/' });
    const address = archivedPostalLocationCorrection(job);
    expect(address).toEqual({ canton: 'BE', postalCode: '2503', locality: 'Biel' });
    const schema = buildArchivedJobPosting({
      title: 'Metzger 100%',
      company: 'Coop',
      expiredAt: '2026-12-22T00:00:00.000Z',
      addressRegion: address?.canton,
      addressLocality: address?.locality,
      postalCode: address?.postalCode,
    }, 'Closed vacancy', {
      locale: 'de',
      url: 'https://frontaliereticino.ch/de/jobs-im-wallis/metzger-coop-biel/',
      now: new Date('2026-12-27T00:00:00.000Z'),
    });
    expect(schema?.jobLocation).toMatchObject({
      address: { addressRegion: 'BE', postalCode: '2503', addressLocality: 'Biel/Bienne' },
    });
    expect(emission(job)).toEqual(route);
  });

  it.each([
    { location: 'Biel' },
    { location: '3989 Biel' },
    { location: '2503 Biel / Sion' },
    { country: 'FR' },
    { streetAddress: 'Rue de la Gare 1' },
    { canton: 'BE' },
  ])('does not apply a correction with conflicting or insufficient evidence: %j', (fields) => {
    expect(archivedPostalLocationCorrection({ location: '2503 Biel', canton: 'VS', ...fields })).toBeNull();
  });
});

/** `slug` names no locale of its own, so a posting owns its leaf in all four. */
const inAllLocales = (canton: 'VS' | 'SG', slug: string, id: string): Record<string, string> => Object.fromEntries(
  LOCALES.map((locale) => [buildCanonicalJobDetailPath(locale, canton, slug), id]),
);

type Emission = {
  infer?: boolean; memoryLimit?: number;
  isPublishedRoute?: (locale: string, slug: string, path?: string) => boolean;
  keepsOtherSlug?: (locale: string, slug: string) => boolean;
};

/** Pages the sweep emits from the archive: route -> id of the posting on it. */
function emittedPages(
  rows: Row[], { infer = true, memoryLimit = 10, isPublishedRoute = () => true, keepsOtherSlug }: Emission = {},
): Record<string, string | undefined> {
  const primary = new Map<string, Row>();
  const overflow = new ExpiredSliceOverflow<Row>();
  const pages: Record<string, string | undefined> = {};
  try {
    const index = new ExpiredArchiveOwnerIndex<Row>(primary, overflow, () => true, infer ? { infer: withInferredCanton, isPublishedRoute, keepsOtherSlug } : undefined);
    index.add(rows, memoryLimit, () => 0);
    index.adoptInferred();
    for (const slug of index.keys()) {
      const scoped = index.pathScopedRoutes(slug);
      for (const route of scoped) pages[`/${route.path}/`] = route.job.id;
      const owner = scoped.length > 0 ? undefined : primary.get(slug) ?? overflow.get(slug);
      if (!owner) continue;
      expect(index.matches(owner, slug)).toBe(true);
      for (const locale of LOCALES) {
        if (keepsOtherSlug?.(locale, slug) || !verifiedExpiredArchiveRoute(owner, slug, locale)) continue;
        const route = resolveExpiredRouteForEmission(owner, locale, slug);
        if (route.kind === 'resolved') pages[route.path] = owner.id;
      }
    }
    // Nothing of the inferred competition stays behind on disk.
    expect([...overflow.keys()].filter((key) => key.startsWith('\u0001'))).toEqual([]);
  } finally {
    overflow.close();
  }
  return pages;
}

describe('cantone di una riga archiviata senza campo canton', () => {
  it('una sede in un solo cantone risolve rivendicazione ed emissione', () => {
    const sion = row('Sion', 'sion');
    expect(claims(sion).every((claim) => !claim.resolved)).toBe(true);
    expect(emission(sion).kind).toBe('unknown');

    const filled = withInferredCanton(sion) as Row;
    expect(filled.canton).toBe('VS');
    expect(claims(filled).map((claim) => claim.canton)).toEqual(['VS']);
    expect(emission(filled)).toMatchObject({ kind: 'resolved', canton: 'VS', path: '/de/jobs-im-wallis/metzger-coop-sion/' });
  });

  it('la pagina si emette dalla memoria e dal record riletto dal disco', () => {
    for (const memoryLimit of [Infinity, 0]) {
      expect(emittedPages([row('Sion', 'sion')], { infer: false, memoryLimit })).toEqual({});
      expect(emittedPages([row('Sion', 'sion')], { memoryLimit })).toEqual(inAllLocales('VS', 'metzger-coop-sion', 'job-sion'));
    }
  });

  it.each([
    ['Wil SG', 'SG'], ['Buchs SG', 'SG'], ['Aesch BL', 'BL'], ['Buchs (AG)', 'AG'], ['Wil, St. Gallen', 'SG'],
    ['Wil SG, St. Gallen', 'SG'], ['Muri AG', 'AG'], ['Muri bei Bern', 'BE'], ['Biel/Bienne', 'BE'], ['Lugano (CH)', 'TI'],
  ])('la sede prova il cantone: %s', (location, canton) => {
    expect(unambiguousArchivedCanton({ location })).toBe(canton);
  });

  it('Wil SG non finisce mai sotto Zurigo, un omonimo senza codice non finisce da nessuna parte', () => {
    expect(emittedPages([row('Wil SG', 'wil-sg')])).toEqual(inAllLocales('SG', 'metzger-coop-wil-sg', 'job-wil-sg'));
    expect(withInferredCanton(row('Wil', 'wil'))).toBeNull();
    expect(emittedPages([row('Wil', 'wil')])).toEqual({});
  });

  it('nessun nome presente in due cantoni viene attribuito', () => {
    const owners = new Map<string, Set<string>>();
    for (const [canton, info] of Object.entries(municipalities.cantons as Record<string, { municipalities?: string[] }>)) {
      for (const name of info.municipalities ?? []) {
        const bare = name.replace(/\s*\([A-Z]{2}\)$/, '');
        owners.set(bare, (owners.get(bare) ?? new Set()).add(canton));
      }
    }
    const homonyms = [...owners].filter(([, cantons]) => cantons.size > 1).map(([name]) => name);
    expect(homonyms.length).toBeGreaterThan(20);
    expect(homonyms.filter((location) => unambiguousArchivedCanton({ location }) !== null)).toEqual([]);
  });

  // "Biel" is an official locality of VS only, "Muri" a municipality of AG only.
  it.each([['Biel'], ['Muri'], ['Wohlen'], ['Bremgarten'], ['Wangen']])(
    'un nome breve usato anche altrove in forma composta resta irrisolto: %s', (location) => {
      expect(unambiguousArchivedCanton({ location })).toBeNull();
    },
  );

  it('un comune con indirizzi oltre confine sotto lo stesso CAP non è un omonimo', () => {
    expect(unambiguousArchivedCanton({ location: 'Dietikon' })).toBe('ZH');
    expect(unambiguousArchivedCanton({ location: 'Kirchberg' })).toBeNull();
  });

  it.each([
    ['Luogo Inesistente'], ['Zürich, Bern'], ['Zürich / Bern'], ['Schweiz'], [''],
  ])('sede ignota o multipla irrisolta: %s', (location) => {
    expect(unambiguousArchivedCanton({ location })).toBeNull();
  });

  it.each([['Hybrid - SO'], ['Remote, be'], ['Remote BE']])('un codice senza una città nota non basta: %s', (location) => {
    expect(unambiguousArchivedCanton({ location })).toBeNull();
  });
});

describe('omonimi esteri', () => {
  it.each([
    [{ location: 'Rheinfelden (DE)' }], [{ location: 'Carona (IT)' }], [{ location: 'Lugano (IT)' }], [{ location: 'Lugano (it)' }],
    [{ location: 'Rheinfelden (FR)' }], [{ location: 'Rheinfelden DE' }], [{ location: 'Lugano, Italia' }], [{ location: 'Laufenburg (Baden)' }],
    [{ location: 'Rheinfelden', addressLocality: 'Rheinfelden (DE)' }],
    [{ location: 'Koblenz', postalCode: '56068' }], [{ location: 'Ponte Tresa', postalCode: '21027' }],
    [{ location: 'Koblenz', postalCode: 'D-5322' }], [{ location: '56068 Koblenz' }],
    [{ location: 'Koblenz', country: 'DE' }], [{ location: 'Koblenz', addressCountry: 'Germany' }],
    [{ location: 'Koblenz', countryCode: 'de' }], [{ location: 'Koblenz', addressCountry: { name: 'DE' } }],
    [{ location: 'Koblenz', salaryCurrency: 'EUR' }],
    // Comune di confine con un omonimo all'estero: il nome da solo non prova nulla.
    [{ location: 'Koblenz' }], [{ location: 'Rheinfelden' }], [{ location: 'Lindau' }],
  ])('respinto: %o', (place) => {
    expect(unambiguousArchivedCanton(place)).toBeNull();
  });

  it('gli stessi nomi con prove svizzere restano risolti', () => {
    expect(unambiguousArchivedCanton({ location: 'Rheinfelden', postalCode: '4310', addressCountry: 'CH' })).toBe('AG');
    expect(unambiguousArchivedCanton({ location: 'Koblenz', postalCode: 'CH-5322', country: 'Schweiz', salaryCurrency: 'CHF' })).toBe('AG');
    expect(unambiguousArchivedCanton({ location: '5322 Koblenz' })).toBe('AG');
    expect(unambiguousArchivedCanton({ location: 'Koblenz, Aargau' })).toBe('AG');
    expect(unambiguousArchivedCanton({ location: 'Koblenz', salaryCurrency: 'CHF' })).toBe('AG');
    expect(unambiguousArchivedCanton({ location: 'Zürich', postalCode: '8048' })).toBe('ZH');
  });

  it('un CAP svizzero di un altro cantone toglie la certezza', () => {
    expect(unambiguousArchivedCanton({ location: 'Sion', postalCode: '1950' })).toBe('VS');
    expect(unambiguousArchivedCanton({ location: 'Sion', postalCode: '8001' })).toBeNull();
    expect(unambiguousArchivedCanton({ location: '8001 Sion' })).toBeNull();
  });
});

describe('il cantone registrato vale più di quello ricavato', () => {
  const explicit = row('Sion', 'sion', { id: 'esplicito', canton: 'VS' });
  const inferred = row('Sion', 'sion', { id: 'ricavato', title: 'Metzgerin' });

  it.each([['prima', [explicit, inferred]], ['dopo', [inferred, explicit]]])(
    'lo stesso indirizzo resta al record con canton esplicito, letto %s', (_order, rows) => {
      const page = inAllLocales('VS', 'metzger-coop-sion', 'esplicito');
      expect(emittedPages(rows as Row[], { infer: false })).toEqual(page);
      expect(emittedPages(rows as Row[])).toEqual(page);
      expect(emittedPages(rows as Row[], { memoryLimit: 0 })).toEqual(page);
    },
  );

  it('uno slug corrente ricavato non toglie un alias a un record esplicito', () => {
    const alias = row('Sion', 'altro-sion', { id: 'esplicito', canton: 'VS', previousSlugsByLocale: { it: ['metzger-coop-sion'] } });
    const rival = row('Sion', 'sion', { id: 'ricavato', slugByLocale: { it: 'metzger-coop-sion', de: 'metzger-coop-sion' } });
    const before = emittedPages([alias, rival], { infer: false });
    const after = emittedPages([alias, rival]);
    expect(after).toMatchObject(before);
    expect(after['/cerca-lavoro-vallese/metzger-coop-sion/']).not.toBe('ricavato');
  });

  it('due record espliciti in conflitto restano senza pagina: il ricavato non ne approfitta', () => {
    const other = row('Sion', 'sion', { id: 'esplicito-2', canton: 'VS' });
    expect(emittedPages([explicit, other], { infer: false })).toEqual({});
    expect(emittedPages([explicit, other, inferred])).toEqual({});
  });

  it('due record ricavati sullo stesso indirizzo restano senza pagina', () => {
    expect(emittedPages([inferred, row('Sion', 'sion', { id: 'ricavato-2' })])).toEqual({});
  });

  it('lo slug corrente di una riga senza cantone provato blocca l\'alias di un\'altra', () => {
    const doubtful = row('Luogo Inesistente', 'x', { id: 'ignoto', slug: 'metzger-coop-sion', slugByLocale: { de: 'metzger-coop-sion' } });
    const alias = row('Sion', 'nuovo-sion', { id: 'ricavato', previousSlugsByLocale: { de: ['metzger-coop-sion'] } });
    expect(emittedPages([doubtful, alias])['/de/jobs-im-wallis/metzger-coop-sion/']).toBeUndefined();
  });

  // The registry still names Zurich for this posting: its page there would give
  // way to a redirect and a St. Gallen URL that never existed would appear.
  it('non sposta la pagina di uno slug che il sito pubblica in un\'altra sezione', () => {
    const wil = row('Wil SG', 'wil-sg');
    const servedIn = (canton: string) => (locale: string, slug: string, path = '') => (
      path.replace(/^\/|\/$/g, '') === buildCanonicalJobDetailPath(locale as 'de', canton as 'SG', slug).replace(/^\/|\/$/g, '')
    );
    expect(emittedPages([wil], { isPublishedRoute: servedIn('ZH') })).toEqual({});
    expect(emittedPages([wil], { isPublishedRoute: servedIn('SG') })).toEqual(inAllLocales('SG', 'metzger-coop-wil-sg', 'job-wil-sg'));
    expect(emittedPages([wil], { isPublishedRoute: (locale, slug, path) => locale !== 'fr' && servedIn('SG')(locale, slug, path) })).toEqual({});
  });

  // The registry holds one address per language: for an Italian slug the other
  // three end in the translated slug. That is no reason to leave it unanswered.
  it('aggancia lo slug di una lingua anche se nelle altre il registro ha l\'indirizzo tradotto', () => {
    const published = (locale: string, slug: string, path = '') => locale === 'it'
      && path === `/${buildCanonicalJobDetailPath('it', 'VS', slug)}/`.replace(/\/+/g, '/');
    const sion = row('Sion', 'sion');
    expect(emittedPages([sion], { isPublishedRoute: published })).toEqual({});
    const pages = emittedPages([sion], { isPublishedRoute: published, keepsOtherSlug: (locale) => locale !== 'it' });
    expect(pages).toEqual({ '/cerca-lavoro-vallese/metzger-coop-sion/': 'job-sion' });
    // The translated address does not excuse a section the site does not serve.
    expect(emittedPages([sion], { isPublishedRoute: () => false, keepsOtherSlug: (locale) => locale !== 'it' })).toEqual({});
  });

  it('non pubblica una rotta esatta dove il registro ha l\'indirizzo tradotto', () => {
    const shared = { slug: 'metzger-coop', slugByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, 'metzger-coop'])) };
    const rows = [row('Sion', 'sion', { ...shared, id: 'sion' }), row('Wil SG', 'wil-sg', { ...shared, id: 'wil' })];
    const all = Object.entries(emittedPages(rows));
    expect(all.filter(([page]) => page.startsWith('/de/')).map(([, id]) => id).sort()).toEqual(['sion', 'wil']);
    const pages = Object.entries(emittedPages(rows, { keepsOtherSlug: (locale) => locale === 'de' }));
    expect(pages).toEqual(all.filter(([page]) => !page.startsWith('/de/')));
  });

  it('lo controlla anche per uno slug principale che nessuna lingua rivendica', () => {
    const slugByLocale = Object.fromEntries(LOCALES.map((locale) => [locale, `${locale}-metzger-coop-sion`]));
    const pages = emittedPages([row('Sion', 'sion', { slugByLocale })], { isPublishedRoute: (_locale, slug) => slug !== 'metzger-coop-sion' });
    expect(Object.keys(pages)).toContain('/de/jobs-im-wallis/de-metzger-coop-sion/');
    expect(Object.keys(pages).filter((page) => page.includes('/metzger-coop-sion/'))).toEqual([]);
  });

  it('un canton registrato non viene mai sostituito, nemmeno se non valido', () => {
    for (const canton of ['SG', 'XX']) expect(withInferredCanton(row('Sion', 'sion', { canton }))).toBeNull();
  });
});

describe('alias storici di una riga col cantone ricavato', () => {
  const wil = (extra: Record<string, unknown>) => row('Wil SG', 'wil-sg', extra);
  const pagesOf = (alias: string, extra: Record<string, unknown> = {}) => Object.keys(
    emittedPages([wil({ previousSlugsByLocale: { de: [alias] }, previousSlugs: [alias], ...extra })]),
  ).filter((page) => page.includes(`/${alias}/`));

  it('un alias che nomina la stessa sede e lo stesso cantone rivendica', () => {
    expect(pagesOf('butcher-coop-wil-sg')).toContain('/de/jobs-in-st-gallen/butcher-coop-wil-sg/');
    expect(pagesOf('butcher-coop-wil-sg-3e787204')).toContain('/de/jobs-in-st-gallen/butcher-coop-wil-sg-3e787204/');
  });

  it.each([['butcher-coop-wil'], ['butcher-coop'], ['butcher-coop-zurich'], ['butcher-coop-wil-zh'], ['butcher-coop-gossau-sg']])(
    'un alias senza quella prova non crea un indirizzo: %s', (alias) => {
      expect(pagesOf(alias)).toEqual([]);
    },
  );

  it('una sede che qualifica un altro luogo non è una prova', () => {
    const olten = row('Olten', 'olten', { previousSlugsByLocale: { de: ['koch-coop-wangen-bei-olten', 'koch-coop-olten'] } });
    const pages = Object.keys(emittedPages([olten]));
    expect(pages).toContain('/de/jobs-in-solothurn/koch-coop-olten/');
    expect(pages.some((page) => page.includes('wangen'))).toBe(false);
  });

  it('un cantone registrato per l\'alias vale solo per quella lingua e resta quello registrato', () => {
    const extra = { previousSlugCantonByLocale: { de: { 'butcher-coop-wil': 'ZH' } } };
    const alias = wil({ previousSlugsByLocale: { de: ['butcher-coop-wil'], it: ['butcher-coop-wil'] }, ...extra });
    const routes = jobDetailOwnershipRouteClaimsFor(withInferredCanton(alias), { expired: true })
      .filter((claim) => claim.slug === 'butcher-coop-wil');
    expect(routes.map((claim) => [claim.locale, claim.canton])).toEqual([['de', 'ZH']]);
  });

  it('la riga letta da data/ non viene modificata', () => {
    const source = wil({ previousSlugs: ['butcher-coop-wil'], previousSlugsByLocale: { de: ['butcher-coop-wil'] } });
    const text = JSON.stringify(source);
    const copy = withInferredCanton(source) as Row;
    expect(copy.previousSlugsByLocale).toEqual({ de: [] });
    expect(JSON.stringify(source)).toBe(text);
  });

  it('il plugin applica l\'inferenza dopo aver letto tutto l\'archivio', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    expect(source).toContain('new ExpiredArchiveOwnerIndex(expiredBySlug, archiveOverflow, isTrackedSlug, {\n  infer: withInferredCanton,');
    expect(source.indexOf('expiredArchiveOwners.adoptOwnSlugs()')).toBeGreaterThan(source.lastIndexOf('expiredArchiveOwners.add('));
    expect(source.indexOf('expiredArchiveOwners.adoptInferred()')).toBeGreaterThan(source.indexOf('expiredArchiveOwners.adoptOwnSlugs()'));
    expect(source.indexOf('expiredArchiveOwners.adoptInferred()')).toBeLessThan(source.indexOf('expiredArchiveOwners.exactClaimStats()'));
  });
});
