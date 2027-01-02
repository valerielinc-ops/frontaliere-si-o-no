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

// The temporary checkout has no source code to fingerprint: with the manifest on,
// the input key of each page is what counts here.
vi.mock('../build-plugins/shared/incrementalHtmlReuse.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build-plugins/shared/incrementalHtmlReuse.mjs')>();
  return {
    ...actual,
    computeJobsSeoEmitterFingerprints: () => Object.fromEntries(actual.JOBS_SEO_EMITTER_KINDS.map((kind) => [kind, `code-${kind}`])),
    computeJobsSeoRenderDataDigest: () => 'render-data',
  };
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

it('hands the IT Worker-map owner all four canonical targets from the real renderer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canton-relocation-it-matrix-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const buildId = '1770000000001';
  const job = {
    id: 'company-matrix-relocation',
    url: 'https://ats.example/jobs/matrix-spreitenbach/',
    slug: 'addetto-vendita-spreitenbach',
    slugByLocale: {
      it: 'addetto-vendita-spreitenbach', en: 'sales-associate-spreitenbach',
      de: 'verkauf-spreitenbach', fr: 'collaborateur-vente-spreitenbach',
    },
    title: 'Verkauf in Spreitenbach',
    titleByLocale: {
      it: 'Addetto vendite', en: 'Sales Associate',
      de: 'Verkauf in Spreitenbach', fr: 'Collaborateur de vente',
    },
    company: 'Matrix Retail AG',
    companyKey: 'matrix-retail',
    canton: 'AG',
    location: 'Spreitenbach',
    addressLocality: 'Spreitenbach',
    postalCode: '8957',
    streetAddress: 'Shopping Center',
    streetAddressSource: 'listing-source',
    description,
    descriptionByLocale: { it: description, en: description, de: description, fr: description },
    sourceLang: 'de',
    datePosted: daysAgo(3),
    crawledAt: daysAgo(1),
    postingDateSource: 'reported',
    employmentType: 'FULL_TIME',
    salaryMin: 50000,
    salaryMax: 70000,
  };

  try {
    fs.mkdirSync(data);
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([job]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), '[]');
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    const routes = locales.map(locale => ({
      locale,
      path: buildCanonicalJobDetailPath(locale, 'JU', job.slugByLocale[locale]),
      ownerId: job.id,
      sourcePostingUrlHref: job.url,
    }));
    fs.writeFileSync(path.join(data, 'job-historical-routes.json'), JSON.stringify({ routes }));
    writeAllKnownJobSlugs({}, root);

    // localeEmitFilter reads BUILD_LOCALE at module load, as each CI leg does.
    vi.stubEnv('BUILD_LOCALE', 'it');
    vi.stubEnv('BUILD_STAGE', 'single');
    vi.stubEnv('DEPLOY_BUILD_ID', buildId);
    vi.stubEnv('FAST_BUILD', '');
    vi.stubEnv('JOBS_SEO_FALLBACK_WORKERS', '0');
    vi.resetModules();
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    const { jobCanonRedirectMapPlugin } = await import('../build-plugins/jobCanonRedirectMapPlugin');
    const { createJobPagesManifestLookup, JOB_PAGES_MANIFEST_FILE } =
      await import('../build-plugins/shared/jobPagesManifest.mjs');
    const { jobCanonV2ShardKey } = await import('../services/jobSlugShards');

    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    await (localeJobsSplitPlugin(root).closeBundle as () => Promise<void>)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();

    const inventory = createJobPagesManifestLookup(
      JSON.parse(fs.readFileSync(path.join(dist, JOB_PAGES_MANIFEST_FILE), 'utf8')),
    );
    expect(inventory).not.toBeNull();
    const targets = locales.map(locale => buildCanonicalJobDetailPath(locale, 'AG', job.slugByLocale[locale]));
    for (const [index, target] of targets.entries()) {
      expect(inventory!.has(target), target).toBe(true);
      const html = path.join(dist, target, 'index.html');
      expect(fs.existsSync(html), target).toBe(locales[index] === 'it');
      if (locales[index] === 'it') expect(fs.readFileSync(html, 'utf8')).toContain(buildId);
    }

    await (jobCanonRedirectMapPlugin(root).closeBundle as () => Promise<void>)();
    const release = path.join(dist, 'job-canon');
    const manifest = JSON.parse(fs.readFileSync(path.join(release, 'manifest.json'), 'utf8'));
    const expectedFiles = new Set<string>();
    for (const [index, source] of routes.entries()) {
      const { locale } = source;
      const slug = job.slugByLocale[locale];
      const file = jobCanonV2ShardKey(slug) + '.json';
      expectedFiles.add(file);
      const shard = JSON.parse(fs.readFileSync(path.join(release, 'v2', file), 'utf8'));
      expect(shard[slug].exactRoutes[source.path]).toEqual({
        target: targets[index], locale, ownerId: job.id, sourcePostingUrlHref: job.url, buildId,
      });
    }
    expect(manifest.exactRoutes).toEqual({ buildId, files: [...expectedFiles].sort() });
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

/** One Italian leg, page renderer and job-canon writer included, over invented vacancies. */
async function runItalianLeg({ jobs, expired, routes, overrides = {}, buildId = '1770000000001', manifest = false }: {
  jobs: Record<string, unknown>[]; expired: string; routes: Record<string, unknown>[]; overrides?: Record<string, string>;
  buildId?: string; manifest?: boolean;
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canton-relocation-exclusion-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    fs.mkdirSync(data);
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify(jobs));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), expired);
    fs.writeFileSync(path.join(data, 'job-canonical-overrides.json'), JSON.stringify({ overrides }));
    fs.writeFileSync(path.join(data, 'job-historical-routes.json'), JSON.stringify({ routes }));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    writeAllKnownJobSlugs({}, root);
    vi.stubEnv('BUILD_LOCALE', 'it');
    vi.stubEnv('BUILD_STAGE', 'single');
    vi.stubEnv('DEPLOY_BUILD_ID', buildId);
    if (manifest) vi.stubEnv('INCREMENTAL_MANIFEST', '1');
    vi.stubEnv('FAST_BUILD', '');
    vi.stubEnv('JOBS_SEO_FALLBACK_WORKERS', '0');
    vi.resetModules();
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    const { jobCanonRedirectMapPlugin } = await import('../build-plugins/jobCanonRedirectMapPlugin');
    const { getIncrementalManifestMap } = await import('../build-plugins/shared/incrementalManifest.mjs');
    for (const plugin of [employerProfilePagesPlugin, localeJobsSplitPlugin, jobsSeoPagesPlugin, jobCanonRedirectMapPlugin]) {
      await (plugin(root).closeBundle as () => Promise<void>)();
    }
    const release = path.join(dist, 'job-canon');
    const published = fs.readdirSync(path.join(release, 'v2')).flatMap((file) => (
      Object.values(JSON.parse(fs.readFileSync(path.join(release, 'v2', file), 'utf8')) as Record<string, { exactRoutes?: object }>)
        .flatMap(({ exactRoutes }) => Object.keys(exactRoutes ?? {}).map((source) => ({ file, source })))
    ));
    const inputs = getIncrementalManifestMap(root, ['it'])?.get('it')?.entriesByPath as
      Map<string, { kind: string; hash: string }>;
    return {
      inputs,
      published: published.map(({ source }) => source).sort(),
      files: [...new Set(published.map(({ file }) => file))].sort(),
      manifest: JSON.parse(fs.readFileSync(path.join(release, 'manifest.json'), 'utf8')),
      warnings: log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('historical job routes left out')),
      pages: fs.readdirSync(dist, { recursive: true }).map(String)
        .filter((file) => file.endsWith('/index.html')).map((file) => `/${file.slice(0, -'index.html'.length)}`),
    };
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
    vi.resetModules();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const relocated = (name: string, slug = `addetto-${name}-spreitenbach`) => ({
  id: `company-${name}`, url: `https://ats.example/jobs/${name}/`, slug,
  slugByLocale: { it: slug, en: `en-${slug}`, de: `de-${slug}`, fr: `fr-${slug}` },
  title: `Verkauf ${name}`, titleByLocale: { it: `Addetto ${name}`, en: `Associate ${name}`, de: `Verkauf ${name}`, fr: `Vente ${name}` },
  company: 'Matrix Retail AG', companyKey: 'matrix-retail', canton: 'AG',
  location: 'Spreitenbach', addressLocality: 'Spreitenbach', postalCode: '8957',
  streetAddress: 'Shopping Center', streetAddressSource: 'listing-source',
  description, descriptionByLocale: { it: description, en: description, de: description, fr: description },
  sourceLang: 'de', datePosted: daysAgo(3), crawledAt: daysAgo(1), postingDateSource: 'reported',
  employmentType: 'FULL_TIME', salaryMin: 50000, salaryMax: 70000,
});
const oldRoutes = (job: ReturnType<typeof relocated>) => locales.map((locale) => ({
  locale, path: buildCanonicalJobDetailPath(locale, 'JU', job.slugByLocale[locale]),
  ownerId: job.id, sourcePostingUrlHref: job.url,
}));
const pathsOf = (job: ReturnType<typeof relocated>) => oldRoutes(job).map(({ path: route }) => route);

it('leaves out each historical route it cannot prove and publishes the others from the same build', async () => {
  const healthy = relocated('regolare');
  const overridden = relocated('canonico-altrove');
  const archivedElsewhere = relocated('archivio-altrui');
  const displaced = relocated('pagina-altrui');
  // No recorded canton, so the plan cannot see the claim; the renderer places it by town.
  const { canton: _unrecorded, ...tenant } = { ...relocated('inquilino-recente', displaced.slug), datePosted: daysAgo(1) };
  const planned = [healthy, overridden, archivedElsewhere, displaced];
  const [italianOverridden] = pathsOf(overridden);
  const [italianArchived] = pathsOf(archivedElsewhere);
  const [italianDisplaced] = pathsOf(displaced);
  const rival = {
    ...relocated('proprietario-diverso'), slug: archivedElsewhere.slug, canton: 'JU',
    slugByLocale: { it: archivedElsewhere.slug, en: 'other-owner', de: 'anderer-inhaber', fr: 'autre-titulaire' },
    location: 'Delémont', addressLocality: 'Delémont', postalCode: '2800',
    datePosted: daysAgo(18), crawledAt: daysAgo(6), expiredAt: daysAgo(2),
  };
  const result = await runItalianLeg({
    jobs: [...planned, tenant], routes: planned.flatMap(oldRoutes), expired: JSON.stringify([rival]),
    overrides: { [overridden.slug]: 'https://frontaliereticino.ch/cerca-lavoro-argovia/' },
  });

  const [pages] = result.warnings;
  expect(pages).toContain('::warning::[jobs-seo-pages]');
  for (const [job, route, reason] of [
    [overridden, italianOverridden, 'target_canonicalized_away'],
    [archivedElsewhere, italianArchived, 'foreign_archived_claim'],
    [displaced, italianDisplaced, 'target_not_rendered'],
  ] as const) {
    expect(pages).toContain(`${job.id} ${route} (${reason})`);
    expect(result.published).not.toContain(route);
  }
  // The map writer reads that decision: it publishes none of them on its own.
  expect(result.warnings[1]).toContain('[job-canon-redirect-map]');
  expect(result.warnings[1]).toContain('"not_proven_by_page_build"');
  for (const route of pathsOf(healthy)) {
    expect(result.published).toContain(route);
    expect(result.pages).not.toContain(route);
  }
  expect(result.pages).toContain(buildCanonicalJobDetailPath('it', 'AG', healthy.slug));
  expect(result.manifest.exactRoutes).toEqual({ buildId: '1770000000001', files: result.files });
}, 120_000);

it('publishes no historical route when an archive cannot be read, and still finishes the build', async () => {
  const job = relocated('regolare');
  const result = await runItalianLeg({ jobs: [job], routes: oldRoutes(job), expired: '[{"id":' });
  expect(result.published).toEqual([]);
  expect(result.manifest).not.toHaveProperty('exactRoutes');
  expect(result.warnings[0]).toContain('left out=4 reasons={"unreadable_archive":4}');
  expect(result.pages).toContain(buildCanonicalJobDetailPath('it', 'AG', job.slug));
}, 120_000);

it('sends the target of an old address again at every build, and no other page', async () => {
  const moved = relocated('trasferito');
  const settled = relocated('stabile');
  const run = (buildId: string) => runItalianLeg({
    jobs: [moved, settled], routes: oldRoutes(moved), expired: '[]', buildId, manifest: true,
  });
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  try {
    const before = await run('1770000000001');
    const after = await run('1770000000002');
    const target = buildCanonicalJobDetailPath('it', 'AG', moved.slug);
    expect(before.published).toContain(pathsOf(moved)[0]);
    expect([...after.inputs.keys()].sort()).toEqual([...before.inputs.keys()].sort());
    // What the delta publication compares: a different input is a page to send.
    const changed = [...after.inputs].filter(([page, entry]) => entry.hash !== before.inputs.get(page)!.hash);
    expect(changed.map(([page]) => `/${page.replace(/index\.html$/, '')}`)).toEqual([target]);
  } finally {
    vi.useRealTimers();
  }
}, 240_000);
