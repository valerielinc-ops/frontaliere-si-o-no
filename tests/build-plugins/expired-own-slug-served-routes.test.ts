import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { jobCanonTarget } from '../../infra/cloudflare-worker/locale-router.js';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';
import { archivedRow } from '../../scripts/recover-unowned-expired-postings';
import { jobCanonV2ShardKey } from '../../services/jobSlugShards';

// Every address the registry serves must still answer after a posting got its
// own slug back: with a page written there, or with a redirect in the map the
// Worker reads. Built for real, in the four languages, by the same two plugins.
vi.mock('../../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'ZH', 'BE'] };
});

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];
type Routes = Record<Locale, string>;
const WORD: Record<Locale, string> = { it: 'macellaia', en: 'butcher', de: 'metzgerin', fr: 'bouchere' };
const slugOf = (locale: Locale, name: string): string => `${WORD[locale]}-${name}-fleisch-beispiel-biel`;
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const TEXT: Record<Locale, string> = {
  it: 'In negozio consiglia la clientela al banco della carne, prepara le ordinazioni e cura il rispetto delle norme di igiene. Lavora a stretto contatto con la squadra e si occupa anche della gestione dell’assortimento e della formazione degli apprendisti.',
  en: 'In the shop you advise customers at the meat counter, prepare their orders and make sure that the hygiene rules are followed. You work closely with the team and also look after the product range and the training of the apprentices.',
  de: 'In der Filiale beraten Sie die Kundschaft an der Fleischtheke, bereiten Bestellungen vor und sorgen für die Einhaltung der Hygienevorschriften. Sie arbeiten eng mit dem Team zusammen und übernehmen auch die Bewirtschaftung des Sortiments sowie die Ausbildung der Lernenden.',
  fr: 'En magasin, vous conseillez la clientèle au rayon boucherie, préparez les commandes et veillez au respect des règles d’hygiène. Vous travaillez en étroite collaboration avec l’équipe et vous occupez aussi de la gestion de l’assortiment et de la formation des apprentis.',
};
const TITLE: Record<Locale, string> = { it: 'Macellaia', en: 'Butcher', de: 'Metzgerin', fr: 'Bouchère' };
const byLocale = (value: (locale: Locale) => string): Routes => Object.fromEntries(LOCALES.map((locale) => [locale, value(locale)])) as Routes;
const posting = (slug: string, marker: string, slugByLocale: Partial<Routes>, place = 'Biel', canton = 'BE') => ({
  id: `archive-${slug}`,
  slug,
  slugByLocale,
  url: `https://ats.example/job/${slug}/`,
  title: `${TITLE.de} ${marker}`,
  titleByLocale: byLocale((locale) => `${TITLE[locale]} ${marker}`),
  company: 'Fleisch Beispiel AG',
  companyKey: 'fleisch-beispiel',
  // «Biel» is not the register's name for the town: only the row's own slug proves it.
  canton, location: place, addressLocality: place,
  sourceLang: 'de',
  description: `${marker} ${TEXT.de}`,
  descriptionByLocale: byLocale((locale) => `${marker} ${TEXT[locale]}`),
  datePosted: daysAgo(18), crawledAt: daysAgo(6), expiredAt: daysAgo(2), postingDateSource: 'reported',
});

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function buildSite(registry: Record<string, Partial<Routes>>, archive: object[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'own-slug-routes-'));
  roots.push(root);
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const slices = path.join(data, 'jobs', 'expired', 'by-crawler');
  fs.mkdirSync(slices, { recursive: true });
  fs.mkdirSync(dist);
  fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
  fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
  fs.writeFileSync(path.join(dist, 'index.html'),
    '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
  const active = 'bueroleitung-fleisch-beispiel-bern';
  fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([{
    ...posting(active, 'AKTIV', { it: active, en: active, de: active, fr: active }, 'Bern'),
    expiredAt: undefined, datePosted: daysAgo(2), crawledAt: daysAgo(1),
  }]));
  fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
  fs.writeFileSync(path.join(slices, 'example.json'), JSON.stringify(archive));
  writeAllKnownJobSlugs(registry, root);

  vi.resetModules();
  vi.stubEnv('BUILD_LOCALE', '');
  vi.stubEnv('BUILD_STAGE', 'single');
  vi.stubEnv('EXPIRED_SLICE_AUGMENT_CAP', '0');
  const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
  const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
  const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
  const { jobCanonRedirectMapPlugin } = await import('../../build-plugins/jobCanonRedirectMapPlugin');
  await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
  (localeJobsSplitPlugin(root).closeBundle as () => void)();
  await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
  const canonPlugin = jobCanonRedirectMapPlugin(root);
  await (canonPlugin.closeBundle as () => Promise<void>).call(canonPlugin);

  const slash = (route: string): string => `/${route.split('/').filter(Boolean).join('/')}/`;
  const page = (route: string): string | null => {
    const file = path.join(dist, route, 'index.html');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  };
  /** Where the Worker sends an address that has no page, read from the published map. */
  const redirect = (locale: Locale, route: string): string | null => {
    const leaf = route.split('/').filter(Boolean).at(-1)!;
    const shard = path.join(dist, 'job-canon', 'v2', `${jobCanonV2ShardKey(leaf)}.json`);
    const target = fs.existsSync(shard) ? jobCanonTarget(JSON.parse(fs.readFileSync(shard, 'utf8'))[leaf], leaf, locale) : null;
    return target ? slash(target) : null;
  };
  return { page, redirect, slash };
}

it('serves the posting in each language whose slug the row carries, and keeps every other address', async () => {
  // The rows carry the German slug alone; the registry serves the other three
  // languages at a translated address, in the same section or in another one.
  // The names are no town: a second town in the slug would refuse the row.
  const sections: Record<string, Record<Locale, string>> = {
    gleich: { it: 'BE', en: 'BE', de: 'BE', fr: 'BE' },
    zweite: { it: 'TI', en: 'TI', de: 'BE', fr: 'TI' },
    dritte: { it: 'ZH', en: 'ZH', de: 'BE', fr: 'ZH' },
  };
  const registry: Record<string, Partial<Routes>> = {};
  const archive: object[] = [];
  for (const [name, cantons] of Object.entries(sections)) {
    registry[slugOf('de', name)] = Object.fromEntries(
      LOCALES.map((locale) => [locale, buildCanonicalJobDetailPath(locale, cantons[locale], slugOf(locale, name))]),
    );
    archive.push(posting(slugOf('de', name), `${name.toUpperCase()}TEXT`, { de: slugOf('de', name) }));
  }
  // This row carries its slug in the four languages, each one a key of the registry.
  const translated = byLocale((locale) => slugOf(locale, 'vollstaendig'));
  for (const locale of LOCALES) {
    registry[translated[locale]] = byLocale((other) => buildCanonicalJobDetailPath(other, 'BE', translated[other]));
  }
  archive.push(posting(translated.de, 'VOLLTEXT', translated));
  // A posting of Lugano whose slug ends in Biel: which of the two towns, nobody knows.
  const twoTowns = 'metzgerin-fleisch-beispiel-lugano-biel';
  registry[twoTowns] = byLocale((locale) => buildCanonicalJobDetailPath(locale, 'TI', twoTowns));
  archive.push(posting(twoTowns, 'ZWEIORTETEXT', byLocale(() => twoTowns), 'Lugano', 'TI'));
  const { page, redirect, slash } = await buildSite(registry, archive);

  for (const [key, routes] of Object.entries(registry)) {
    for (const locale of LOCALES) {
      const route = routes[locale]!;
      expect(page(route), route).not.toBeNull();
      // Nothing in the map moves a reader away from the page that is there.
      expect([null, slash(route)], `${key} ${route}`).toContain(redirect(locale, route));
    }
  }
  for (const locale of LOCALES) {
    const html = page(registry[translated.de][locale]!);
    expect(html, locale).toContain(`${TITLE[locale]} VOLLTEXT`);
    expect(html, locale).toContain(TEXT[locale].slice(0, 60));
    expect(page(registry[twoTowns][locale]!), locale).not.toContain('ZWEIORTETEXT');
    for (const name of Object.keys(sections)) {
      const served = page(registry[slugOf('de', name)][locale]!);
      // The row proves its German address alone.
      if (locale === 'de') expect(served, name).toContain(`${TITLE.de} ${name.toUpperCase()}TEXT`);
      else expect(served, `${locale} ${name}`).not.toContain(`${name.toUpperCase()}TEXT`);
    }
  }
}, 300_000);

it('moves a posting to its own section only where the old address redirects there, in one step', async () => {
  const everywhere = (canton: string, slug: string): Routes => Object.fromEntries(
    LOCALES.map((locale) => [locale, buildCanonicalJobDetailPath(locale, canton, slug)]),
  ) as Routes;
  const same = (slug: string): Routes => ({ it: slug, en: slug, de: slug, fr: slug });
  const moved = 'metzgerin-umzug-fleisch-beispiel-biel';
  const partly = 'metzgerin-teilweise-fleisch-beispiel-biel';
  const shared = 'metzgerin-geteilt-fleisch-beispiel-biel';
  const other = 'macellaia-condivisa-fleisch-beispiel-biel';
  const ticino = 'metzgerin-fleisch-beispiel-ticino';
  const registry: Record<string, Partial<Routes>> = {
    [moved]: everywhere('TI', moved),
    // Already in its section in German.
    [partly]: { ...everywhere('TI', partly), de: buildCanonicalJobDetailPath('de', 'BE', partly) },
    // A second key uses the same German address: its page stays there.
    [shared]: everywhere('TI', shared),
    [other]: { it: buildCanonicalJobDetailPath('it', 'TI', other), de: buildCanonicalJobDetailPath('de', 'TI', shared) },
    // The redirect between cantons does not cover a posting of Ticino.
    [ticino]: everywhere('ZH', ticino),
  };
  const before = structuredClone(registry);
  const TEXT_OF: Record<string, string> = { [moved]: 'UMZUGTEXT', [partly]: 'TEILWEISETEXT' };
  const { page, redirect, slash } = await buildSite(registry, [
    posting(moved, 'UMZUGTEXT', same(moved)),
    posting(partly, 'TEILWEISETEXT', same(partly)),
    posting(shared, 'GETEILTTEXT', same(shared)),
    posting(ticino, 'TICINOTEXT', same(ticino), 'Ticino', 'TI'),
  ]);

  const movedSlugs: string[] = [];
  for (const [key, routes] of Object.entries(before)) {
    for (const locale of LOCALES) {
      const route = routes[locale];
      if (!route) continue;
      if (page(route)) {
        // No redirect in the map takes readers away from a page that is there.
        expect([null, slash(route)], route).toContain(redirect(locale, route));
        continue;
      }
      // No page: the map sends the address to a page, and that page redirects nowhere.
      const target = redirect(locale, route);
      expect(target, route).toBe(slash(buildCanonicalJobDetailPath(locale, 'BE', key)));
      expect(page(target!), route).toContain(`${TITLE[locale]} ${TEXT_OF[key]}`);
      expect(redirect(locale, target!), route).toBe(target);
      movedSlugs.push(`${locale} ${key}`);
    }
  }
  expect(movedSlugs.sort()).toEqual([
    ...LOCALES.map((locale) => `${locale} ${moved}`),
    ...(['it', 'en', 'fr'] as const).map((locale) => `${locale} ${partly}`),
  ].sort());
  expect(page(buildCanonicalJobDetailPath('de', 'BE', moved))).toContain('UMZUGTEXT');
  expect(page(buildCanonicalJobDetailPath('de', 'BE', partly))).toContain('TEILWEISETEXT');
  for (const [canton, slug] of [['BE', shared], ['TI', ticino]] as const) {
    expect(page(buildCanonicalJobDetailPath('de', canton, slug)), slug).toBeNull();
  }
}, 300_000);

it('never leaves another language worse off when a recovered row names one alone', async () => {
  // recover-unowned-expired-postings adds such rows: German gets its posting back,
  // the slug had no posting in any language before.
  const here = 'metzgerin-allein-fleisch-beispiel-biel';
  const elsewhere = 'metzgerin-anderswo-fleisch-beispiel-biel';
  const registry: Record<string, Partial<Routes>> = {
    [here]: byLocale((locale) => buildCanonicalJobDetailPath(locale, 'BE', locale === 'de' ? here : slugOf(locale, 'allein'))),
    [elsewhere]: byLocale((locale) => buildCanonicalJobDetailPath(locale, locale === 'de' ? 'BE' : 'TI', elsewhere)),
  };
  const row = (slug: string) => archivedRow(posting(slug, 'ZURUECKTEXT', { de: slug }), new Set([slug]), daysAgo(2))!;
  const without = await buildSite(registry, []);
  const withRows = await buildSite(registry, [here, elsewhere].map(row));
  const { slash } = withRows;
  const facts = (html: string | null) => html && {
    title: html.match(/<title>([\s\S]*?)<\/title>/u)?.[1],
    heading: html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/u)?.[1],
    robots: html.match(/<meta[^>]*name="?robots"?[^>]*>/u)?.[0],
    canonical: html.match(/<link[^>]*rel="?canonical"?[^>]*>/u)?.[0],
  };
  for (const [slug, routes] of Object.entries(registry)) {
    for (const locale of LOCALES) {
      const route = routes[locale]!;
      const [before, after] = [without.page(route), withRows.page(route)];
      expect(before, route).not.toBeNull();
      expect(before, route).not.toContain('ZURUECKTEXT');
      if (locale === 'de') { expect(after, slug).toContain(`${TITLE.de} ZURUECKTEXT`); continue; }
      if (slug === here) {
        expect(facts(after), route).toEqual(facts(before));
        expect(withRows.redirect(locale, route), route).toEqual(without.redirect(locale, route));
        continue;
      }
      // The site served it in another section than the posting's: one redirect, to the posting.
      expect(after, route).toBeNull();
      const target = withRows.redirect(locale, route)!;
      expect(target, route).toBe(slash(buildCanonicalJobDetailPath(locale, 'BE', elsewhere)));
      expect(withRows.page(target), target).toContain('ZURUECKTEXT');
    }
  }
}, 300_000);

it('rinvia dal Vallese alla stessa offerta scaduta a Berna nelle quattro lingue', async () => {
  const slugs = byLocale((locale) => slugOf(locale, 'verlegung').replace(/biel$/, 'bern'));
  const oldPaths = byLocale((locale) => buildCanonicalJobDetailPath(locale, 'VS', slugs[locale]));
  const newPaths = byLocale((locale) => buildCanonicalJobDetailPath(locale, 'BE', slugs[locale]));
  const registry = Object.fromEntries(LOCALES.map((locale) => [slugs[locale], { [locale]: oldPaths[locale] }]));
  const before = await buildSite(registry, [posting(slugs.it, 'ARCHIVIOTEST', slugs, 'Bern', 'VS')]);
  const mirror = buildCanonicalJobDetailPath('it', 'TI', slugs.it);
  const after = await buildSite(registry, [{
    ...posting(slugs.it, 'ARCHIVIOTEST', slugs, 'Bern', 'BE'),
    routeOwners: [{ locale: 'it', slug: slugs.it, path: mirror, canton: 'TI' }],
  }]);
  expect(after.page(mirror)).toContain('ARCHIVIOTEST');
  for (const locale of LOCALES) {
    expect(before.page(oldPaths[locale]), oldPaths[locale]).not.toBeNull();
    expect(after.page(newPaths[locale]), newPaths[locale]).toContain(`${TITLE[locale]} ARCHIVIOTEST`);
    expect(after.page(oldPaths[locale]), oldPaths[locale]).toBeNull();
    expect(after.redirect(locale, oldPaths[locale]), oldPaths[locale]).toBe(newPaths[locale]);
  }
}, 300_000);
