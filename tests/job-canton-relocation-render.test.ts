import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';

vi.mock('../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'JU', 'AG'] };
});

const locales = ['it', 'en', 'de', 'fr'] as const;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const description = 'Unsere Filiale sucht eine erfahrene Fachperson für den Verkauf. Sie beraten die Kundschaft und unterstützen das Team bei der Warenpräsentation, der Lagerverwaltung und der Planung. Wir bieten eine gründliche Einführung und die Möglichkeit, sich im Betrieb weiterzuentwickeln.';

// Deploy run 52424251670: the Italian mirror was also a previous slug of the
// vacancy, so the bridge plan already owned its path and the build stopped.
it.each([
  { name: 'relocation page', previousItalian: [], inWorkerMap: true },
  { name: 'Worker redirect', previousItalian: ['vecchio-addetto-vendita-limmattal'], inWorkerMap: true },
  { name: 'previous-slug page', previousItalian: ['vecchio-addetto-vendita-limmattal'], inWorkerMap: false },
])('renders exact JU and Italian compatibility bridges to the same localized AG posting while retaining the unrelated archive: mirror served by the $name', async ({ previousItalian, inWorkerMap }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canton-relocation-render-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const job = {
    id: 'company-test-relocation', url: 'https://ats.example/jobs/sales-spreitenbach/',
    slug: 'addetto-vendita-limmattal', title: 'Verkauf in Spreitenbach',
    slugByLocale: { it: 'addetto-vendita-limmattal', en: 'sales-limmattal', de: 'verkauf-limmattal', fr: 'vente-limmattal' },
    previousSlugsByLocale: { it: previousItalian, fr: ['ancienne-vente-limmattal'] },
    titleByLocale: { it: 'Addetto vendite', en: 'Sales Associate', de: 'Verkauf in Spreitenbach', fr: 'Collaborateur de vente' },
    company: 'Test Retail AG', companyKey: 'test-retail',
    location: 'Spreitenbach', addressLocality: 'Spreitenbach', postalCode: '8957',
    streetAddress: 'Shopping Center', streetAddressSource: 'listing-source', canton: 'AG',
    description, descriptionByLocale: { it: description, en: description, de: description, fr: description },
    sourceLang: 'de', datePosted: daysAgo(3), crawledAt: daysAgo(1), postingDateSource: 'reported',
    employmentType: 'FULL_TIME', salaryMin: 50000, salaryMax: 70000,
  };
  const archived = {
    ...job, id: 'company-archive-other', url: 'https://ats.example/jobs/archive-other/',
    slug: 'unabhaengige-archivstelle', title: 'Unabhängige Archivstelle',
    slugByLocale: { it: 'unabhaengige-archivstelle', en: 'unabhaengige-archivstelle', de: 'unabhaengige-archivstelle', fr: 'unabhaengige-archivstelle' },
    titleByLocale: { de: 'Unabhängige Archivstelle' }, previousSlugsByLocale: {},
    canton: 'JU', location: 'Delémont', addressLocality: 'Delémont', postalCode: '2800',
    datePosted: daysAgo(18), crawledAt: daysAgo(6), expiredAt: daysAgo(2),
  };
  const normalizedClaims = (row: typeof job) => jobDetailOwnershipRouteClaimsFor(row, { expired: false })
    .filter((claim) => claim.resolved && claim.path)
    .map(({ locale, path }) => ({ locale, path: path!.replace(/\/?$/, '/') }));
  const historical = {
    ...job, slug: 'vecchio-addetto-vendita-limmattal',
    slugByLocale: { ...job.slugByLocale, it: 'vecchio-addetto-vendita-limmattal' },
  };
  const retained = new Set(normalizedClaims(historical).map(({ path }) => path));
  const sources = normalizedClaims({ ...historical, canton: 'JU' }).filter(({ path }) => !retained.has(path));
  const compatibilitySource = '/cerca-lavoro-ticino/vecchio-addetto-vendita-limmattal/';
  const archiveRoutes = Object.fromEntries(locales.map((locale) => [
    locale, buildCanonicalJobDetailPath(locale, 'JU', archived.slug),
  ]));

  try {
    fs.mkdirSync(data);
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([job]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify([archived]));
    fs.writeFileSync(path.join(data, 'job-canton-relocations.json'), JSON.stringify([{
      ownerId: job.id, sourcePostingUrl: job.url, fromCanton: 'JU', toCanton: 'AG', sources,
      historicalSlugs: historical, compatibilitySource,
    }]));
    writeAllKnownJobSlugs({ [archived.slug]: archiveRoutes }, root);
    vi.stubEnv('BUILD_LOCALE', '');
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    const workerMap = path.join(dist, 'data', 'jobs-slug-map.json');
    expect(JSON.stringify(JSON.parse(fs.readFileSync(workerMap, 'utf8')))).toContain(job.slug);
    if (!inWorkerMap) fs.writeFileSync(workerMap, '[]');
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();

    const read = (route: string) => fs.readFileSync(path.join(dist, route, 'index.html'), 'utf8');
    expect(new Set(sources.map(({ locale }) => locale))).toEqual(new Set(locales));
    for (const { locale, path: source } of [...sources, { locale: 'it', path: compatibilitySource }]) {
      const language = locale as (typeof locales)[number];
      const target = buildCanonicalJobDetailPath(language, 'AG', job.slugByLocale[language]);
      const canonical = 'https://frontaliereticino.ch' + target;
      if (source === compatibilitySource && previousItalian.length && inWorkerMap) {
        // No page: the Worker answers from the slug map with a redirect.
        expect(fs.existsSync(path.join(dist, source, 'index.html'))).toBe(false);
        const row = JSON.parse(fs.readFileSync(workerMap, 'utf8')).find((entry: { id: string }) => entry.id === job.id);
        expect(row.previousSlugsByLocale.it).toContain(historical.slug);
      } else {
        const bridge = read(source);
        expect(bridge).toMatch(new RegExp(`rel="?canonical"? href="${canonical}"`));
        if (source === compatibilitySource && previousItalian.length) expect(bridge).toContain('"value":"' + job.id + '"');
        else expect(bridge).toContain(`location.replace("${canonical}"`);
      }
      const terminal = read(target);
      expect(terminal).toContain('"value":"' + job.id + '"');
      expect(terminal).toContain('"url":"' + canonical + '"');
    }
    const archive = read(archiveRoutes.de);
    expect(archive).toContain(archived.title);
    expect(archive).not.toContain(job.id);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
