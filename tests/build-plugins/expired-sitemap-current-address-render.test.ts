import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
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

it('lists a recently closed job once per language, at its current address', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-sitemap-address-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const current = {
    it: 'macellaio-esempio-sion', en: 'butcher-example-sion', de: 'metzgerin-beispiel-sion', fr: 'boucher-exemple-sion',
  };
  const former = 'fleischfachperson-beispiel-sion';
  const impressed = buildCanonicalJobDetailPath('de', 'VS', former);
  const rows = Object.fromEntries([...Object.values(current), former].map((slug) => [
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
  try {
    fs.mkdirSync(path.join(data, 'jobs', 'expired', 'by-crawler'), { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([{
      ...job, id: 'active-1', slug: 'contabile-esempio-berna', slugByLocale: undefined, previousSlugs: undefined, previousSlugsByLocale: undefined,
      url: 'https://ats.example/job/2/', location: 'Bern', addressLocality: 'Bern', canton: 'BE', expiredAt: undefined, crawledAt: daysAgo(1),
    }]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify([job]));
    // Enough impressed paths for the demand gate to be active; only one is ours.
    const pages = Object.fromEntries(Array.from({ length: 12_000 }, (_, n) => [`/altro/${n}/`, 1]));
    fs.writeFileSync(path.join(data, 'evidence-index.json'), JSON.stringify({
      windowDays: 90, gsc: { pages: { ...pages, [impressed]: 3 } },
    }));
    writeAllKnownJobSlugs(rows, root);
    vi.resetModules();
    vi.stubEnv('BUILD_LOCALE', 'it');
    const { employerProfilePagesPlugin } = await import('../../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();

    const listed = fs.readdirSync(dist)
      .filter((file) => /^sitemap-jobs-expired.*\.xml$/u.test(file))
      .flatMap((file) => [...fs.readFileSync(path.join(dist, file), 'utf8').matchAll(/<loc>https:\/\/[^/]+([^<]+)<\/loc>/gu)].map((m) => m[1]));
    expect([...new Set(listed)].sort()).toEqual([
      ...LOCALES.map((locale) => buildCanonicalJobDetailPath(locale, 'VS', current[locale])),
      impressed,
    ].sort());
    // Membership only: the page of a former slug is still written.
    expect(fs.existsSync(path.join(dist, buildCanonicalJobDetailPath('it', 'VS', former), 'index.html'))).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
