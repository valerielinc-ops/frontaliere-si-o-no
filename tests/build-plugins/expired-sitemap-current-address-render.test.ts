import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { htmlHasIndexableRobots } from '../../build-plugins/shared/incrementalHtmlReuse.mjs';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';

vi.mock('../../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'VS', 'BE'] };
});

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
const TEXT = {
  it: 'In filiale accogliete la clientela al banco, preparate le ordinazioni e curate il rispetto delle norme di igiene. Lavorate a stretto contatto con il gruppo, gestite gli ordini della merce e seguite la formazione degli apprendisti durante tutto il percorso, con turni pubblicati ogni mese.',
  en: 'In the branch you welcome customers at the counter, prepare their orders and look after hygiene rules. You work closely with the team, manage the stock orders and follow the training of the apprentices through the whole course, with shifts published every month in advance for everyone.',
  de: 'In der Filiale beraten Sie die Kundschaft an der Theke, bereiten Bestellungen vor und sorgen für die Einhaltung der Hygienevorschriften. Sie arbeiten eng mit dem Team zusammen, bewirtschaften das Sortiment und begleiten die Ausbildung der Lernenden während der gesamten Lehrzeit im Betrieb.',
  fr: 'Dans la succursale vous accueillez la clientèle au comptoir, préparez les commandes et veillez au respect des règles d’hygiène. Vous travaillez en étroite collaboration avec l’équipe, gérez les commandes de marchandise et suivez la formation des apprentis pendant tout leur parcours.',
};

it('lists a closed job at its current address only: former addresses leave the sitemap, their pages and archive rows stay', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-sitemap-address-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const current = {
    it: 'macellaio-esempio-sion', en: 'butcher-example-sion', de: 'metzgerin-beispiel-sion', fr: 'boucher-exemple-sion',
  };
  const former = 'fleischfachperson-beispiel-sion';
  // Two pages that must stay noindex: a job closed long ago that nobody searches
  // for, and a registry address whose job is unknown (no title, no closing date).
  const dormant = 'panettiere-esempio-sion';
  const unknown = 'indirizzo-senza-annuncio-sion';
  const impressed = buildCanonicalJobDetailPath('de', 'VS', former);
  const rows = Object.fromEntries([...Object.values(current), former, dormant, unknown].map((slug) => [
    slug, Object.fromEntries(LOCALES.map((locale) => [locale, buildCanonicalJobDetailPath(locale, 'VS', slug)])),
  ]));
  const job = {
    id: 'archive-1', slug: current.it, slugByLocale: current, previousSlugs: [former],
    previousSlugsByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, [former]])),
    url: 'https://ats.example/job/1/', title: 'Metzgerin', company: 'Beispiel AG', companyKey: 'beispiel',
    titleByLocale: { it: 'Macellaio', en: 'Butcher', de: 'Metzgerin', fr: 'Boucher' },
    location: 'Sion', addressLocality: 'Sion', canton: 'VS', sourceLang: 'de',
    description: TEXT.de, descriptionByLocale: TEXT,
    datePosted: daysAgo(18), crawledAt: daysAgo(3), expiredAt: daysAgo(2), postingDateSource: 'reported',
  };
  // `withFormer: true` switches the former-address rule off: the sitemap as it was before.
  let archiveRows: unknown = null;
  const build = async (locale: typeof LOCALES[number], withFormer = false): Promise<Map<string, boolean>> => {
    fs.rmSync(dist, { recursive: true, force: true });
    fs.mkdirSync(dist);
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    writeAllKnownJobSlugs(rows, root);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', locale);
    vi.doMock('../../build-plugins/shared/expiredJobSitemapPolicy', async (importOriginal) => ({
      ...await importOriginal<typeof import('../../build-plugins/shared/expiredJobSitemapPolicy')>(),
      ...(withFormer ? { expiredJobAddressLocales: (_record: unknown, locales: ReadonlySet<string>) => locales } : {}),
    }));
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    const { getExpiredArchiveRows } = await import('../../build-plugins/shared/buildSignals');
    archiveRows = structuredClone(getExpiredArchiveRows());
    // Every page of ours this language build wrote: is it indexable?
    return new Map(Object.keys(rows).flatMap((slug) => {
      const address = buildCanonicalJobDetailPath(locale, 'VS', slug);
      const file = path.join(dist, address, 'index.html');
      if (!fs.existsSync(file)) return [];
      return [[address, htmlHasIndexableRobots(fs.readFileSync(file, 'utf8'))] as const];
    }));
  };
  try {
    fs.mkdirSync(path.join(data, 'jobs', 'expired', 'by-crawler'), { recursive: true });
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([{
      ...job, id: 'active-1', slug: 'contabile-esempio-berna', slugByLocale: undefined, previousSlugs: undefined, previousSlugsByLocale: undefined,
      url: 'https://ats.example/job/2/', location: 'Bern', addressLocality: 'Bern', canton: 'BE', expiredAt: undefined, crawledAt: daysAgo(1),
    }]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify([job, {
      ...job, id: 'archive-2', slug: dormant, slugByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, dormant])),
      previousSlugs: undefined, previousSlugsByLocale: undefined, url: 'https://ats.example/job/3/',
      datePosted: daysAgo(90), crawledAt: daysAgo(46), expiredAt: daysAgo(45),
    }]));
    // Enough impressed paths for the demand gate to be active; only one is ours.
    const pages = Object.fromEntries(Array.from({ length: 12_000 }, (_, n) => [`/altro/${n}/`, 1]));
    fs.writeFileSync(path.join(data, 'evidence-index.json'), JSON.stringify({
      windowDays: 90, gsc: { pages: { ...pages, [impressed]: 3 } },
    }));

    // The Italian build writes the expired sitemap for all four languages.
    const sitemap = () => [...new Set(fs.readdirSync(dist)
      .filter((file) => /^sitemap-jobs-expired.*\.xml$/u.test(file))
      .flatMap((file) => [...fs.readFileSync(path.join(dist, file), 'utf8').matchAll(/<loc>https:\/\/[^/]+([^<]+)<\/loc>/gu)].map((m) => m[1])))].sort();
    await build('it', true);
    const before = sitemap();
    const archiveBefore = archiveRows;
    const indexable = await build('it');
    const listed = sitemap();
    const currentAddresses = LOCALES.map((locale) => buildCanonicalJobDetailPath(locale, 'VS', current[locale])).sort();
    // Before: the current addresses, and former ones (the impressed one among them).
    expect(before).toContain(impressed);
    expect(before).toEqual(expect.arrayContaining(currentAddresses));
    expect(before.length).toBeGreaterThan(currentAddresses.length);
    // After: the current ones alone (the Italian `<loc>` is left to the later reconciliation, as before).
    expect(listed).toEqual(currentAddresses);
    // Only the sitemap changed: the archive links the same pages as before.
    expect(archiveRows).toEqual(archiveBefore);
    expect(JSON.stringify(archiveRows)).toContain(impressed);
    // No alternate points at an address the sitemap dropped.
    const alternates = fs.readdirSync(dist)
      .filter((file) => /^sitemap-jobs-expired.*\.xml$/u.test(file))
      .flatMap((file) => [...fs.readFileSync(path.join(dist, file), 'utf8').matchAll(/href="https:\/\/[^/]+([^"]+)"/gu)].map((m) => m[1]));
    for (const address of alternates) expect(listed, address).toContain(address);

    // Each language writes its own pages: what the sitemap lists is indexable there.
    for (const locale of ['en', 'de', 'fr'] as const) for (const [address, value] of await build(locale)) indexable.set(address, value);
    // What left the sitemap is still served and indexable, like what stayed.
    for (const address of before) expect(indexable.get(address), address).toBe(true);
    const noindex = [...indexable].filter(([, value]) => !value).map(([address]) => address);
    for (const locale of LOCALES) for (const slug of [dormant, unknown]) {
      expect(noindex).toContain(buildCanonicalJobDetailPath(locale, 'VS', slug));
    }
    expect(noindex.filter((address) => listed.includes(address))).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
