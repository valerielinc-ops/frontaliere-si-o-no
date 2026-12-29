import { SECTOR_HUB_DISPLAY, SECTOR_HUB_SLUG } from '../../build-plugins/jobSectorLanding';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { jobsSeoPagesPlugin } from '../../build-plugins/jobsSeoPagesPlugin';
import { emitSeoHubs } from '../../build-plugins/seoHubsPlugin';
import { hubSlugFor } from '../../build-plugins/seoHubsData';
import { normalizeCitySlug } from '../../build-plugins/shared/cantonCities';
import { buildJobLocationLandingModel } from '../../build-plugins/jobEditorialLanding';
import { employerProfilePagesPlugin } from '../../build-plugins/employerProfilePagesPlugin';
import { localeJobsSplitPlugin } from '../../build-plugins/localeJobsSplitPlugin';
import { getActiveJobCountsByLocale } from '../../build-plugins/jobBoardSeo';
import { AGGREGATE_KEY, ALL_CANTON_CODES, resolveCantonSection as buildCantonAwareSection } from '../../build-plugins/shared/cantonSection';
import { SWISS_CANTON_DETAIL_NAV_SLOT_MARKER } from '../../build-plugins/shared/hubDemandLinks';
import { GSC_DEMAND_MIN_IMPRESSED_PATHS } from '../../build-plugins/shared/trafficEvidenceFilter';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';
import { EXPIRED_JOB_EDGE_DATASET_PREFIX, expiredJobEdgeShardId } from '../../scripts/lib/expired-job-edge-dataset.mjs';
import { selectJobBoardInventory } from '../../services/jobBoardInventory';
import { runActiveJobPostingCoverageGate } from '../../scripts/ci/assert-active-jobposting-coverage.mjs';
import { buildJobBoardListingMetadata } from '../../services/seo/jobBoardListingMetadata';
import { findRelativePostedText } from '../helpers/relativePostedText';
import { formatLatestPostingSentence } from '../../build-plugins/shared/latestPostingDate';

const locales = ['it', 'en', 'de', 'fr'] as const;
const prefix = (locale: string) => locale === 'it' ? '' : `/${locale}`;
const hubPath = (locale: typeof locales[number], canton: string) => `${prefix(locale)}/${buildCantonAwareSection(locale, canton)}/`;
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
const activeFirstSeenAt = daysAgo(3);
const listingObservedAt = daysAgo(1);
const description = 'La posizione prevede la collaborazione con il gruppo di lavoro e la gestione delle attività quotidiane. Cerchiamo una persona con esperienza professionale, precisione e capacità organizzative, interessata a crescere in un ambiente qualificato. Offriamo formazione continua, un contratto stabile e condizioni di lavoro trasparenti. Le candidature complete vengono esaminate dal responsabile delle risorse umane.';
const semanticDescription = `${description}\n\n## Mansioni\n- Gestire il dossier completo\n\n## Requisiti\n- **Laurea riconosciuta**\n\n${'Contenuto originale senza omissioni. '.repeat(30)}Conclusione integrale della descrizione.`;
let root: string;
let coverageSidecar: string;
const previousCoverageOut = process.env.JOBPOSTING_COVERAGE_OUT;
const jobs = Array.from({ length: 8 }, (_, i) => ({
  id: `audit-position-${i}`, slug: `audit-position-${i}`, title: `Specialista amministrativo ${i}`,
  titleByLocale: { it: `Specialista amministrativo ${i}`, en: `Administrative specialist ${i}`, de: `Verwaltungsspezialist ${i}`, fr: `Spécialiste administratif ${i}` },
  company: 'Audit Example SA', companyKey: 'audit-example', canton: i < 6 ? 'ZH' : 'TI',
  location: i < 6 ? 'Zürich' : 'Lugano', addressLocality: i < 6 ? 'Zürich' : 'Lugano',
  postalCode: i < 6 ? '8001' : '6900', streetAddress: i < 6 ? 'Bahnhofstrasse 1' : 'Piazza Riforma 1', streetAddressSource: 'listing-source',
  description: semanticDescription, descriptionByLocale: Object.fromEntries(locales.map((locale) => [locale, semanticDescription])),
  previousSlugs: i === 0 ? ['old-audit-position'] : [],
  requirements: ['IT', 'Go', ...Array.from({ length: 15 }, (_, item) => `Requisito originale ${item}`)],
  postingDateSource: i === 1 ? undefined : 'reported', datePosted: daysAgo(2), postedDate: daysAgo(2), crawledAt: daysAgo(1),
  tags: i === 4 || i >= 6 ? ['infermiere'] : [],
  employmentType: 'FULL_TIME', contract: 'full-time', salaryMin: 70000, salaryMax: 90000,
  url: `https://example.test/careers/${i}/`,
}));


const archiveDates = { posted: daysAgo(10), crawled: daysAgo(5), expired: daysAgo(2), future: daysAgo(-2) };
const archiveSlug = (id: string) => `${id}-lugano`;
const archivePath = (locale: typeof locales[number], id: string) => `${hubPath(locale, 'TI')}${archiveSlug(id)}/`;
const archiveRecord = (id: string, overrides: Record<string, unknown> = {}) => ({
  ...jobs[7], id, slug: archiveSlug(id), url: `https://example.test/closed/${id}/`,
  datePosted: archiveDates.posted, postedDate: archiveDates.posted,
  crawledAt: archiveDates.crawled, expiredAt: archiveDates.expired, ...overrides,
});
const noPostingDates = { datePosted: undefined, postedDate: undefined, crawledAt: undefined, expiredAt: undefined };
const edgeArchiveTitle = 'Coordinatore dell’archivio logistico';
const edgeArchiveDetail = 'Conservare il registro delle consegne originali.';
const edgeArchive = archiveRecord('archived-edge-position', {
  title: edgeArchiveTitle, titleByLocale: {},
  description: `${semanticDescription} ${edgeArchiveDetail}`, descriptionByLocale: {},
  datePosted: daysAgo(60), postedDate: daysAgo(60), crawledAt: daysAgo(45), expiredAt: daysAgo(40),
});
const edgeCanonicalPath = archivePath('it', edgeArchive.id);
const edgeTrackingPath = `${hubPath('it', AGGREGATE_KEY)}${edgeArchive.slug}/`;
const archivedJobs = [
  edgeArchive,
  archiveRecord('archived-audit-position'),
  archiveRecord('archived-unverified', { postingDateSource: 'unknown' }),
  archiveRecord('archived-crawl-only', { ...noPostingDates, crawledAt: archiveDates.crawled }),
  archiveRecord('archived-first-seen', { postingDateSource: undefined, datePosted: undefined, postedDate: undefined, firstSeenAt: archiveDates.posted }),
  archiveRecord('archived-source-on-expiry', { ...noPostingDates, datePosted: archiveDates.expired, expiredAt: archiveDates.expired }),
  archiveRecord('archived-posted-only', { ...noPostingDates, postedDate: archiveDates.posted }),
  archiveRecord('archived-expiry-only', { ...noPostingDates, expiredAt: archiveDates.expired }),
  archiveRecord('archived-future-expiry', { expiredAt: archiveDates.future }),
  archiveRecord('archived-late-posting', { datePosted: archiveDates.future, postedDate: archiveDates.future }),
  archiveRecord('archived-sparse', { ...noPostingDates, crawledAt: archiveDates.crawled,
    description: '', descriptionByLocale: {}, salaryMin: undefined, salaryMax: undefined, contract: undefined }),
  archiveRecord('archived-short-description', { description: 'Reparto dati.', descriptionByLocale: {} }),
  archiveRecord('archived-medium-description', { description: 'Esperienza in analisi dati e report.', descriptionByLocale: {} }),
  archiveRecord('archived-markup-short', { description: '<div class="source-role-description"><strong>Reparto dati.</strong></div>', descriptionByLocale: {} }),
  archiveRecord('archived-no-dates', noPostingDates),
  archiveRecord('archived-invalid-dates', { datePosted: 'not-a-date', postedDate: 'not-a-date', crawledAt: 'not-a-date', expiredAt: 'not-a-date' }),
  archiveRecord('archived-future-only', { datePosted: archiveDates.future, postedDate: archiveDates.future, crawledAt: archiveDates.future, expiredAt: archiveDates.future }),
  archiveRecord('archived-no-employer', { company: '', companyKey: '' }),
  archiveRecord('archived-localized-title-only', { title: '' }),
  archiveRecord('archived-no-title', { title: '', titleByLocale: {} }),
  archiveRecord('archived-wrong-city', {
    location: 'Bellinzona', addressLocality: 'Bellinzona', postalCode: '6500', streetAddress: undefined,
  }),
];

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-board-hub-output-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  // The canton emitter imports its ESM helpers relative to rootDir.
  fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
  fs.writeFileSync(path.join(root, 'dist/index.html'), '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
  fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(root, 'data/canton-url-slugs.json'));
  // One duplicate and a short translation reproduce the difference between the
  // visible inventory and the smaller sitemap-eligible subset.
  const listingOnly = Array.from({ length: 120 }, (_, i) => ({ id: `listing-only-${i}`, slug: `listing-only-${i}`, title: `Posizione ${i}`, company: 'Audit Example SA', canton: 'ZH', location: 'Zürich', crawledAt: listingObservedAt }));
  const sgJobs = Array.from({ length: 6 }, (_, i) => ({ ...jobs[0], id: `sg-position-${i}`, slug: `sg-position-${i}`, canton: 'SG', location: 'St. Gallen' }));
  // The canton only in words, as some crawlers write it: no two-letter code.
  const jobStatedInWords = { ...jobs[0], id: 'stated-in-words', slug: 'stated-in-words', canton: 'Jura', location: 'Canton Jura', addressLocality: '', postalCode: '', streetAddress: undefined, previousSlugs: [], tags: ['infermiere'] };
  const invalidListings = [
    { ...jobs[0], id: 'missing-company', slug: 'missing-company', company: undefined },
    { ...jobs[0], id: 'blank-company', slug: 'blank-company', company: '  ' },
    { ...jobs[0], id: 'missing-title', slug: 'missing-title', title: '' },
    { ...jobs[0], id: 'foreign-location', slug: 'foreign-location', location: 'London', addressLocality: 'London' },
  ];
  fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify([...jobs, { ...jobs[0], id: 'active-unverified', slug: 'active-unverified', postingDateSource: 'unknown', tags: ['infermiere'] }, { ...jobs[0], id: 'active-first-seen', slug: 'active-first-seen', postingDateSource: 'unknown', datePosted: '', postedDate: '', firstSeenAt: activeFirstSeenAt }, ...listingOnly, ...sgJobs, jobStatedInWords, ...invalidListings, { title: 'Developer (m/f/d) #1?', company: 'Acme', canton: 'TI', description, crawledAt: listingObservedAt }, { title: 'Cuoco', company: 'Acme', canton: 'TI', titleByLocale: { it: 'Cuoco', en: 'Cook', de: 'Koch', fr: 'Cuisinier' }, crawledAt: listingObservedAt }, jobs[0], { ...jobs[1], id: 'short-translation', slug: 'short-translation', descriptionByLocale: { it: 'Testo breve' } }]));
  // The archive emitter consumes its historical snapshot, independently of
  // current listing counts: ZH has one archive page and SG has two.
  fs.mkdirSync(path.join(root, 'data/jobs-snapshots-history'));
  fs.writeFileSync(path.join(root, 'data/jobs-snapshots-history/2026-10-01.json'), JSON.stringify({ jobs: [
    ...Array.from({ length: 80 }, (_, i) => ({ slug: `snapshot-zh-${i}`, role: `Ruolo ${i}`, employer: 'Audit Example SA', employerKey: 'audit-example', canton: 'ZH', city: 'Zürich' })),
    ...Array.from({ length: 120 }, (_, i) => ({ slug: `snapshot-sg-${i}`, role: `Ruolo ${i}`, employer: 'Audit Example SA', employerKey: 'audit-example', canton: 'SG', city: 'St. Gallen' })),
  ] }));
  writeAllKnownJobSlugs(Object.fromEntries([
    ...archivedJobs.map(({ slug }) => [slug,
      Object.fromEntries(locales.map((locale) => [
        locale,
        slug === edgeArchive.slug && locale === 'it' ? edgeTrackingPath : `${hubPath(locale, 'TI')}${slug}`,
      ])),
    ]),
    // The historical registry can retain a former canton section while the
    // current snapshot already places the job in ZH. Canton archive cards must
    // rebuild this edge instead of sending Googlebot through the TI bridge.
    ['snapshot-zh-0', Object.fromEntries(locales.map((locale) => [locale, `${hubPath(locale, 'TI')}snapshot-zh-0/`]))],
  ]), root);
  fs.writeFileSync(path.join(root, 'data/expired-jobs.json'), JSON.stringify(archivedJobs));
  fs.writeFileSync(path.join(root, 'data/evidence-index.json'), JSON.stringify({
    windowDays: 90,
    gsc: { pages: Object.fromEntries(Array.from({ length: GSC_DEMAND_MIN_IMPRESSED_PATHS }, (_, i) => [`/impressed-${i}/`, 1])) },
    expiredJobGa4Traffic: {
      generatedAt: daysAgo(0),
      dateRange: { startDate: daysAgo(90).slice(0, 10), endDate: daysAgo(1).slice(0, 10) },
      pages: {},
      coverage: { complete: true, returnedRows: 0, reportedRows: 0 },
    },
  }));
  coverageSidecar = path.join(root, 'jobposting-coverage.json');
  process.env.JOBPOSTING_COVERAGE_OUT = coverageSidecar;
  await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
  (localeJobsSplitPlugin(root).closeBundle as () => void)();
  vi.stubEnv('EXPIRED_JOB_EDGE_SECTIONS', 'ticino');
  try {
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
  } finally {
    vi.unstubAllEnvs();
  }
  emitSeoHubs({ rootDir: root, distDir: path.join(root, 'dist'), fs, np: path, entryJs: '/assets/index-test.js', entryCss: '', hasSpaBundle: false, qw: (file, html) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  } });
}, 300000);

afterAll(() => {
  if (previousCoverageOut === undefined) delete process.env.JOBPOSTING_COVERAGE_OUT;
  else process.env.JOBPOSTING_COVERAGE_OUT = previousCoverageOut;
  if (root) fs.rmSync(root, { recursive: true, force: true });
});
function htmlDoc(relative: string): Document {
  return new JSDOM(fs.readFileSync(path.join(root, 'dist', relative, 'index.html'), 'utf8')).window.document;
}
function structured(document: Document): any[] {
  return [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((script) => JSON.parse(script.textContent || '{}'));
}
function allTypes(value: any): string[] {
  if (!value || typeof value !== 'object') return [];
  return [...(typeof value['@type'] === 'string' ? [value['@type']] : []), ...Object.values(value).flatMap(allTypes)];
}

describe('job-board emitted output', () => {
  it('self-heals the verified tracking route when its canonical archive is served at the edge', () => {
    const edgeDir = path.join(root, 'dist', EXPIRED_JOB_EDGE_DATASET_PREFIX, 'it');
    const manifest = JSON.parse(fs.readFileSync(path.join(edgeDir, 'manifest.json'), 'utf8'));
    expect(manifest.activeSections).toContain('ticino');
    const shard = JSON.parse(fs.readFileSync(path.join(edgeDir, manifest.generation, `${expiredJobEdgeShardId(edgeCanonicalPath)}.json`), 'utf8'));
    expect(shard.pages[edgeCanonicalPath]?.title).toBe(edgeArchiveTitle);
    expect(fs.existsSync(path.join(root, 'dist', edgeCanonicalPath, 'index.html'))).toBe(false);

    const fallback = htmlDoc(edgeTrackingPath);
    expect(fallback.querySelector('h1')?.textContent).toContain(edgeArchiveTitle);
    expect(fallback.querySelector('[data-job-description-full]')?.textContent).toContain(edgeArchiveDetail);
  });

  it.each(locales)('links the emitted TI company hub from the canton company index in %s', (locale) => {
    const index = htmlDoc(hubSlugFor('TI', locale, 'aziende'));
    const companyPrefix = { it: 'azienda', en: 'company', de: 'unternehmen', fr: 'entreprise' }[locale];
    const links = [...index.querySelectorAll('a[href]')]
      .map((a) => a.getAttribute('href')!)
      .filter((href) => href.startsWith(`${hubPath(locale, 'TI')}${companyPrefix}-`));
    expect(links.length).toBeGreaterThan(0);
    for (const href of links) {
      expect(fs.existsSync(path.join(root, 'dist', href.slice(1), 'index.html')), href).toBe(true);
    }
  });

  it.each(locales)('keeps every canton one hop from the national hub and reserves the detailed block there for BFS in %s', (locale) => {
    const document = htmlDoc(hubPath(locale, AGGREGATE_KEY));
    const cantonListLabel = {
      it: 'Cerca per cantone',
      en: 'Browse by canton',
      de: 'Nach Kanton suchen',
      fr: 'Rechercher par canton',
    }[locale];
    const cantonList = [...document.querySelectorAll('section')]
      .find((section) => section.querySelector('h2')?.textContent?.trim() === cantonListLabel);
    expect(cantonList).toBeDefined();

    const cantonPaths = [...(cantonList?.querySelectorAll('a[href]') ?? [])]
      .map((anchor) => new URL(anchor.getAttribute('href')!, 'https://frontaliereticino.ch').pathname);
    expect(cantonPaths).toHaveLength(ALL_CANTON_CODES.length);
    expect(new Set(cantonPaths).size).toBe(ALL_CANTON_CODES.length);
    for (const canton of ALL_CANTON_CODES) expect(cantonPaths).toContain(hubPath(locale, canton));

    expect(cantonList?.nextElementSibling?.hasAttribute(SWISS_CANTON_DETAIL_NAV_SLOT_MARKER)).toBe(true);
    expect(document.querySelectorAll(`[${SWISS_CANTON_DETAIL_NAV_SLOT_MARKER}]`)).toHaveLength(1);
    expect(htmlDoc(hubPath(locale, 'ZH')).querySelector(`[${SWISS_CANTON_DETAIL_NAV_SLOT_MARKER}]`)).toBeNull();
  });

  it.each(locales)('emits full active, expired and previous-slug details with complete SEO in %s', (locale) => {
    const activePath = `${hubPath(locale, 'ZH')}audit-position-0/`;
    const expiredPath = archivePath(locale, 'archived-audit-position');
    const aliasPath = `${hubPath(locale, 'ZH')}old-audit-position/`;
    for (const route of [activePath, expiredPath, aliasPath]) {
      const doc = htmlDoc(route);
      expect(doc.querySelectorAll('h1'), route).toHaveLength(1);
      expect(doc.querySelector('[data-job-description-full]')?.textContent, route).toContain('Conclusione integrale della descrizione.');
      expect(doc.querySelector('[data-job-description-full] ul li')?.textContent, route).toBe('Gestire il dossier completo');
      expect(doc.querySelector('[data-job-description-full] strong')?.textContent, route).toBe('Laurea riconosciuta');
      expect(doc.querySelector('#job-auth-gate, [data-job-description-preview]'), route).toBeNull();
      expect(doc.body.textContent).toContain('Requisito originale 14');
      expect([...doc.querySelectorAll('li')].some((item) => item.textContent?.trim() === 'Go')).toBe(true);
      for (const name of ['description', 'robots', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
        expect(doc.querySelector(`meta[name="${name}"]`)?.getAttribute('content'), `${route} ${name}`).toBeTruthy();
      }
      for (const name of ['og:title', 'og:description', 'og:url', 'og:image', 'og:locale', 'og:type']) {
        expect(doc.querySelector(`meta[property="${name}"]`)?.getAttribute('content'), `${route} ${name}`).toBeTruthy();
      }
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://frontaliereticino.ch${route === aliasPath ? activePath : route}`);
      expect(doc.querySelector('link[rel="alternate"][hreflang]')).not.toBeNull();
      const entities = structured(doc);
      const posting = entities.find((value) => value['@type'] === 'JobPosting');
      expect(posting, route).toBeTruthy();
      expect(posting.description.length).toBeGreaterThan(220);
      for (const key of ['title', 'datePosted', 'hiringOrganization', 'employmentType', 'baseSalary', 'jobLocation', 'validThrough']) expect(posting[key], `${route} ${key}`).toBeTruthy();
      expect(posting.jobLocation.address.postalCode).toBeTruthy();
      expect(posting.jobLocation.address.streetAddress).toBeTruthy();
      expect(entities.some((value) => value['@type'] === 'BreadcrumbList')).toBe(true);
      if (route === expiredPath) expect(Date.parse(posting.validThrough)).toBeLessThan(Date.now());
    }
  });

  it.each([
    ['it', 'Pagina generata', 'Aggiornato'],
    ['en', 'Page generated', 'Updated'],
    ['de', 'Seite erstellt', 'Aktualisiert'],
    ['fr', 'Page générée', 'Mis à jour'],
  ] as const)('dates the city page from its newest reported offer, not from the build, in %s', (locale, generated, updated) => {
    const document = htmlDoc(`${hubPath(locale, 'ZH')}zurich/`);
    const eyebrow = document.querySelector('header .sx-kick');
    const day = jobs[0].datePosted.slice(0, 10);
    expect(eyebrow?.querySelector('time')?.getAttribute('datetime')).toBe(day);
    expect(eyebrow?.textContent).toBe(formatLatestPostingSentence(day, locale));
    expect(eyebrow?.textContent).not.toContain(generated);
    expect(eyebrow?.textContent).not.toContain(updated);
  });

  it.each([
    ['it', 'Zurigo città', 'a Zurigo'],
    ['en', 'Zurich city', 'in Zurich'],
    ['de', 'der Stadt Zürich', 'in Zürich'],
    ['fr', 'Zurich ville', 'à Zurich'],
  ] as const)('answers at the top of every job hub with its own numbers and links its towns, in %s', (locale, town, atTown) => {
    const emitted = (href: string) => fs.existsSync(path.join(root, 'dist', href.slice(1), 'index.html'));
    const cityPath = `${hubPath(locale, 'ZH')}zurich/`;
    const city = htmlDoc(cityPath);
    expect(city.querySelector('h1')?.textContent).toContain(town);
    const open = city.querySelector('main .s-9UotdJ')!.textContent!;
    expect(Number(open)).toBeGreaterThan(6);
    for (const [document, count] of [
      [city, open],
      [htmlDoc(hubPath(locale, 'ZH')), htmlDoc(hubPath(locale, 'ZH')).querySelector('[data-stat-tile="accent"] .s-I_TRkF')!.textContent!],
    ] as const) {
      const answer = document.querySelector('header [data-hub-answer]');
      expect(answer?.querySelector('strong')?.textContent).toMatch(new RegExp(`^${count}\\b`));
      expect(answer?.textContent).toContain('Audit Example SA (');
      const links = [...answer!.querySelectorAll('a')].map((link) => link.getAttribute('href')!);
      expect(links.length).toBeGreaterThan(0);
      for (const href of links) expect(emitted(href), href).toBe(true);
    }
    // A town without jobs has no numbers to give: it links the towns that have them.
    const empty = htmlDoc(`${hubPath(locale, 'ZH')}winterthur/`);
    expect(empty.querySelector('[data-hub-answer]')).toBeNull();
    expect(empty.querySelector(`[data-sister-hubs] a[href="${cityPath}"]`)?.textContent).toContain(atTown);
    expect(city.querySelector(`[data-sister-hubs] a[href="${cityPath}"]`)).toBeNull();
    // And every job page links the hub of its own town.
    expect(htmlDoc(`${hubPath(locale, 'ZH')}audit-position-0/`).querySelector(`.pillrow a[href="${cityPath}"]`)?.textContent).toContain(atTown);
    // The newest-jobs counter counts them all, not the few left out of the first list.
    const lugano = htmlDoc(`${hubPath(locale, 'TI')}lugano/`);
    const [active, newest] = [...lugano.querySelectorAll('main .s-9UotdJ')].map((tile) => Number(tile.textContent));
    expect(newest).toBeGreaterThan(0);
    expect(newest).toBeLessThanOrEqual(active);
    expect(lugano.querySelector('header [data-hub-answer]')?.textContent).toContain('Lugano');
  });

  it.each(locales)('keeps the words of the town page when the app takes over in %s', async (locale) => {
    const luganoPath = `${hubPath(locale, 'TI')}lugano/`;
    const page = htmlDoc(luganoPath);
    const described = page.querySelector('meta[name="description"]')!.getAttribute('content')!;
    const heading = page.querySelector('main h1')!.textContent!;
    expect(page.querySelector('[data-hub-lede]')?.textContent).toBe(described);
    // It names a field of the town, which the app does not count.
    const field = SECTOR_HUB_DISPLAY[locale].infermieri;
    expect(page.querySelector('[data-hub-answer]')?.textContent).toContain(field);
    expect(described.toLowerCase()).toContain(field.toLowerCase());

    vi.resetModules();
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', { location: { pathname: luganoPath } });
    const { staticHubHead } = await import('../../services/staticHubAnswer');
    vi.unstubAllGlobals();
    const inApp = (location: string, countPending: boolean) => buildJobLocationLandingModel({
      jobs: countPending ? [] : jobs.filter((job) => job.canton === 'TI'),
      locale, location, countPending, served: staticHubHead(), localizedSlug: (job) => String(job.slug),
      baseUrl: 'https://example.test', sectionSlug: buildCantonAwareSection(locale, 'TI'), localePrefix: prefix(locale),
    });
    expect(inApp('Lugano', true)).toMatchObject({ heading, description: described });
    expect(inApp('Lugano', false).description).toBe(described);
    // The next town opened in the app has words of its own, without fields nobody counted.
    const next = inApp('Mendrisio', false);
    expect(`${next.heading} ${next.description}`).not.toContain('Lugano');
    expect(next.description.toLowerCase()).not.toContain(field.toLowerCase());
  });

  it('uses the loaded listing snapshot for all hub counts and geographic metadata', () => {
    for (const locale of locales) {
      const index = JSON.parse(fs.readFileSync(path.join(root, 'dist/data', `jobs-${locale}-index.json`), 'utf8'));
      for (const canton of ['ZH', '_AGGREGATE_']) {
        const count = selectJobBoardInventory(index, canton).length;
        const document = htmlDoc(hubPath(locale, canton));
        expect(document.title).toBe(buildJobBoardListingMetadata(locale, canton, count).title);
        const collection = structured(document).find((entry) => entry['@type'] === 'CollectionPage');
        expect(collection.mainEntity.numberOfItems).toBe(count);
        expect(document.body.textContent).toContain(String(count));
        expect(document.title).not.toContain('Swiss Italy');
        expect(structured(document).flatMap(allTypes)).not.toContain('JobPosting');
        const html = fs.readFileSync(path.join(root, 'dist', hubPath(locale, canton), 'index.html'), 'utf8');
        expect(html).toContain('<!--JOBS_FAST_LANE_LIST_START-->');
        expect(html).toContain('<!--JOBS_FAST_LANE_LIST_END-->');
      }
      expect(getActiveJobCountsByLocale(root)[locale]).toBe(selectJobBoardInventory(index, '_AGGREGATE_').length);
    }
  });

  it('keeps low-volume canton roots and every canonical city hub indexable', () => {
    const emptyCity = normalizeCitySlug('Altstätten');
    const populatedCity = normalizeCitySlug('St. Gallen');
    // Each canton root must link its full emitted municipality set.
    for (const locale of locales) {
      for (const relative of [
        hubPath(locale, 'SG'),
        `${hubPath(locale, 'SG')}${emptyCity}/`,
        `${hubPath(locale, 'SG')}${populatedCity}/`,
      ]) {
        const document = htmlDoc(relative);
        expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).not.toMatch(/noindex/i);
        expect(document.querySelector('main.seo-static-content')).toBeTruthy();
      }
      expect(htmlDoc(`${hubPath(locale, 'SG')}${emptyCity}/`).body.textContent).toContain('Altstatten');
    }
  });

  it('links every emitted canonical city from a canton root', () => {
    for (const locale of locales) {
      const cantonRoot = htmlDoc(hubPath(locale, 'SG'));
      const cityLinks = [...cantonRoot.querySelectorAll('[data-explore-cities] a[href]')];
      expect(cityLinks.length).toBeGreaterThan(8);
      expect(new Set(cityLinks.map((link) => link.getAttribute('href'))).size).toBe(cityLinks.length);
      for (const link of cityLinks) {
        const pathname = new URL(link.getAttribute('href')!, 'https://frontaliereticino.ch').pathname;
        expect(fs.existsSync(path.join(root, 'dist', pathname, 'index.html')), pathname).toBe(true);
      }
    }
  });

  it('excludes incomplete identities from published inventory, totals and static cards', () => {
    for (const locale of locales) {
      const index = JSON.parse(fs.readFileSync(path.join(root, 'dist/data', `jobs-${locale}-index.json`), 'utf8'));
      const selected = selectJobBoardInventory(index, 'ZH');
      expect(selected).toHaveLength(129);
      for (const id of ['missing-company', 'blank-company', 'missing-title', 'foreign-location']) {
        expect(index.some((job: any) => job.id === id)).toBe(false);
        expect(htmlDoc(hubPath(locale, 'ZH')).querySelector(`[href*="${id}"]`)).toBeNull();
      }
    }
  });

  it('paginates listing-only records and emits reachable noindex detail pages', () => {
    const pageWord = { it: 'pagina', en: 'page', de: 'seite', fr: 'page' };
    for (const locale of locales) {
      const hub = hubPath(locale, 'ZH');
      const firstPage = htmlDoc(hub);
      const firstItemList = structured(firstPage).find((entry) => entry['@type'] === 'ItemList');
      // The first canton-root sample is intentionally dominated by
      // listing-only records. They emit reachable noindex detail pages for
      // pagination, but must not be advertised from an indexable root as an
      // ItemList target. The graph fix therefore omits the empty filtered
      // ItemList instead of reintroducing raw noindex links.
      expect(firstItemList).toBeUndefined();
      const lastPage = htmlDoc(`${hub}${pageWord[locale]}-7/`);
      const itemList = structured(lastPage).find((entry) => entry['@type'] === 'ItemList');
      expect(itemList.numberOfItems).toBe(itemList.itemListElement.length);
      expect(itemList.itemListElement).toHaveLength(0);
      expect(lastPage.querySelector('link[rel="next"]')).toBeNull();
      // Whatever the order, a structured list names indexable pages only.
      for (let page = 2; page <= 7; page++) {
        const items = structured(htmlDoc(`${hub}${pageWord[locale]}-${page}/`)).find((entry) => entry['@type'] === 'ItemList').itemListElement;
        for (const { url } of items) {
          expect(htmlDoc(new URL(url).pathname).querySelector('meta[name="robots"]')?.getAttribute('content'), url).not.toContain('noindex');
        }
      }
      expect(fs.existsSync(path.join(root, 'dist', hub, `${pageWord[locale]}-8/index.html`))).toBe(false);
      expect(htmlDoc(hub).querySelector(`[data-explore-pagination] a[href$="/${pageWord[locale]}-7/"]`)).toBeTruthy();
      const detail = htmlDoc(`${hub}listing-only-0/`);
      expect(detail.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('noindex');
      expect(detail.querySelector('h1')?.textContent).toContain('Posizione 0');
      // A listing-only record is still an active job: it keeps JobPosting
      // (owner decision 2026-10-24) while the thin page stays noindex.
      expect(structured(detail).find((entry) => entry['@type'] === 'JobPosting')?.datePosted).toBeTruthy();
      expect([...detail.scripts].some((script) => script.textContent?.includes('window.__JOB_SEED__'))).toBe(true);
      for (const link of lastPage.querySelectorAll('a[href*="listing-only-"]')) {
        const pathname = new URL(link.getAttribute('href')!, 'https://frontaliereticino.ch').pathname;
        expect(fs.existsSync(path.join(root, 'dist', pathname, 'index.html')), pathname).toBe(true);
      }
    }
  });

  it('keeps locale indexes and direct routes aligned without a source slug or locality', () => {
    for (const locale of locales) {
      const index = JSON.parse(fs.readFileSync(path.join(root, 'dist/data', `jobs-${locale}-index.json`), 'utf8'));
      const job = index.find((entry: any) => entry.slug === 'cuoco-acme-ticino');
      expect(job.id).toMatch(/^listing-[a-f0-9]{64}$/);
      const unsafeSource = index.find((entry: any) => entry.title === 'Developer (m/f/d) #1?');
      expect(unsafeSource.id).toMatch(/^listing-[a-f0-9]{64}$/);
      expect(fs.existsSync(path.join(root, 'dist/data/job-detail', `${unsafeSource.id}.json`))).toBe(true);
      expect(fs.existsSync(path.join(root, 'dist', hubPath(locale, 'TI'), `${({ it: 'pagina', en: 'page', de: 'seite', fr: 'page' })[locale]}-2/index.html`))).toBe(false);
      expect(job.slug).toBe('cuoco-acme-ticino');
      const detail = htmlDoc(`${hubPath(locale, 'TI')}${job.slug}/`);
      expect(detail.querySelector('h1')?.textContent).toContain(job.title);
      expect(detail.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('noindex');
      expect(detail.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://frontaliereticino.ch${hubPath(locale, 'TI')}${job.slug}/`);
    }
    // The emitter may add locale/canton shards as the build graph evolves;
    // inspect the files that this fixture actually generated.
    const jobSitemaps = fs.readdirSync(path.join(root, 'dist')).filter((name) => /^sitemap-jobs(?:-[a-z0-9-]+)?\.xml$/.test(name));
    expect(jobSitemaps).toEqual(expect.arrayContaining(['sitemap-jobs.xml', 'sitemap-jobs-zurigo.xml', 'sitemap-jobs-svizzera.xml']));
    for (const name of jobSitemaps) {
      const xml = fs.readFileSync(path.join(root, 'dist', name), 'utf8');
      expect(xml).not.toContain('listing-only-0/');
      expect(xml).not.toContain('cuoco-acme-ticino/');
    }
  });

  it('links only archive pages emitted from the historical snapshot', () => {
    for (const locale of locales) {
      const zurichBase = hubSlugFor('ZH', locale, 'tutti');
      const zurichRootDoc = htmlDoc(hubPath(locale, 'ZH'));
      const zurichArchiveDoc = htmlDoc(zurichBase);
      const currentCantonJobPath = `${hubPath(locale, 'ZH')}snapshot-zh-0/`;
      const formerCantonJobPath = `${hubPath(locale, 'TI')}snapshot-zh-0/`;
      // Historical snapshot cards are emitted by the canton tutti archive;
      // the canton root's editorial block only owns archive pagination links.
      expect(zurichArchiveDoc.querySelector(`a[href="${currentCantonJobPath}"]`)).not.toBeNull();
      expect(zurichArchiveDoc.querySelector(`a[href="${formerCantonJobPath}"]`)).toBeNull();
      expect(zurichRootDoc.querySelector(`[data-canton-editorial] a[href="${zurichBase}page-2/"]`)).toBeNull();
      expect(fs.existsSync(path.join(root, 'dist', zurichBase, 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(root, 'dist', zurichBase, 'page-2/index.html'))).toBe(false);

      const sgBase = hubSlugFor('SG', locale, 'tutti');
      const sgRootDoc = htmlDoc(hubPath(locale, 'SG'));
      const archiveLinks = [...sgRootDoc.querySelectorAll('[data-canton-editorial] a[href]')]
        .map((link) => link.getAttribute('href')!).filter((href) => href.startsWith(sgBase));
      expect(archiveLinks).toContain(`${sgBase}page-2/`);
      for (const href of archiveLinks) expect(fs.existsSync(path.join(root, 'dist', href, 'index.html')), href).toBe(true);
    }
  });

  it('emits reciprocal HTML and sitemap alternates for the actual national/canton hubs', () => {
    for (const [canton, shard] of [['ZH', 'zurigo'], ['_AGGREGATE_', 'svizzera']] as const) {
      const xml = new JSDOM(fs.readFileSync(path.join(root, 'dist', `sitemap-jobs-${shard}.xml`), 'utf8'), { contentType: 'text/xml' }).window.document;
      for (const locale of locales) {
        const relative = hubPath(locale, canton);
        const expected = [...locales.map((language) => [language, `https://frontaliereticino.ch${hubPath(language, canton)}`]), ['x-default', `https://frontaliereticino.ch${hubPath('it', canton)}`]];
        const alternates = [...htmlDoc(relative).querySelectorAll('link[hreflang]')].map((link) => [link.getAttribute('hreflang'), link.getAttribute('href')]);
        expect(alternates).toEqual(expected);
        const entry = [...xml.querySelectorAll('url')].find((url) => url.querySelector('loc')?.textContent === `https://frontaliereticino.ch${relative}`);
        expect(entry).toBeTruthy();
        const sitemapAlternates = [...entry!.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'link')].map((link) => [link.getAttribute('hreflang'), link.getAttribute('href')]);
        expect(sitemapAlternates).toEqual(expected);
      }
    }
  });

  it('keeps JobPosting on legacy active pages, dated by the crawler observation', () => {
    for (const locale of locales) {
      const document = htmlDoc(`${hubPath(locale, 'ZH')}${jobs[1].slug}/`);
      const posting = structured(document).find((entry) => entry['@type'] === 'JobPosting');
      expect(posting?.datePosted).toBe(jobs[1].crawledAt);
      expect(document.querySelector('h1')?.textContent).toBeTruthy();
      expect(structured(document).some((entry) => entry['@type'] === 'FAQPage')).toBe(true);
      expect(document.querySelector('a.mab-cta')?.getAttribute('href')).toMatch(/^https?:\/\//);
      expect(document.querySelector('#job-auth-gate')).toBeNull();
    }
  });

  it('lists a job on the sector page of the canton its record names only in words', () => {
    for (const locale of locales) {
      const sectorPage = `${hubPath(locale, 'JU')}${SECTOR_HUB_SLUG[locale].infermieri}/`;
      const listed = [...htmlDoc(sectorPage).querySelectorAll('a')].filter((a) => a.getAttribute('href')?.endsWith('/stated-in-words/'));
      expect(listed.length, sectorPage).toBeGreaterThan(0);
    }
  });

  it('does not promote collection timestamps into the canton sector fresh-publication tile', () => {
    const labels = { it: 'Nuove · 7gg', en: 'New · 7d', de: 'Neu · 7T', fr: 'Récent · 7j' };
    for (const locale of locales) {
      const document = htmlDoc(`${hubPath(locale, 'ZH')}${SECTOR_HUB_SLUG[locale].infermieri}/`);
      const label = [...document.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent?.trim() === labels[locale]);
      expect(label).toBeTruthy();
      expect(label!.parentElement?.textContent).toContain('+1');
      expect(document.querySelectorAll('[data-posted]')).toHaveLength(1);
    }
  });

  // Regression of PR 11394 (2026-10-04): an unverified publication date used
  // to withhold JobPosting from the emitted page.
  it('emits JobPosting dated by first-seen when the source date is unverified', () => {
    for (const locale of locales) {
      const document = htmlDoc(`${hubPath(locale, 'ZH')}active-first-seen/`);
      const posting = structured(document).find((entry) => entry['@type'] === 'JobPosting');
      expect(posting?.datePosted).toBe(activeFirstSeenAt);
      expect(posting?.hiringOrganization?.name).toBe('Audit Example SA');
    }
  });

  it('keeps active content, application link, FAQ and JobPosting for an unverified date without first-seen', () => {
    for (const locale of locales) {
      const document = htmlDoc(`${hubPath(locale, 'ZH')}active-unverified/`);
      const entries = structured(document);
      expect(entries.find((entry) => entry['@type'] === 'JobPosting')?.datePosted).toBe(jobs[0].crawledAt);
      expect(entries.flatMap(allTypes)).toEqual(expect.arrayContaining(['FAQPage', 'BreadcrumbList']));
      // The page names the job in its own language (owner decision 2026-11-10).
      expect(document.querySelector('h1')?.textContent).toContain(jobs[0].titleByLocale[locale]);
      expect(document.body.textContent).toContain('La posizione prevede');
      const applicationHref = document.querySelector('a.mab-cta')?.getAttribute('href');
      expect(applicationHref).toBeTruthy();
      expect(applicationHref).toMatch(/^https?:\/\//);
      expect(document.querySelector('#job-auth-gate')).toBeNull();
      const seed = [...document.scripts].find((script) => script.textContent?.includes('window.__JOB_SEED__'));
      expect(seed?.textContent).toContain('https://example.test/careers/0/');
    }
  });

  // OBSERVER (owner decision 2026-11-10): a job page whose locale has a
  // translated title must name the job in the page's language on every
  // title surface. Fails if any of them falls back to the original (Italian)
  // title, or to another locale's slot, while the translation exists.
  it.each(locales)('names an active job in the page language on every title surface in %s', (locale) => {
    const job = jobs[2];
    const translated = job.titleByLocale[locale];
    const otherTitles = [job.title, ...Object.values(job.titleByLocale)].filter((title) => title !== translated);
    const document = htmlDoc(`${hubPath(locale, 'ZH')}${job.slug}/`);
    const surfaces: Record<string, string> = {
      '<title>': document.title,
      h1: document.querySelector('h1')?.textContent || '',
      'og:title': document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '',
      'twitter:title': document.querySelector('meta[name="twitter:title"]')?.getAttribute('content') || '',
      'meta description': document.querySelector('meta[name="description"]')?.getAttribute('content') || '',
    };
    const entities = structured(document);
    const posting = entities.find((entry) => entry['@type'] === 'JobPosting');
    surfaces['JobPosting.title'] = posting?.title || '';
    const breadcrumb = entities.find((entry) => entry['@type'] === 'BreadcrumbList');
    surfaces['BreadcrumbList (last)'] = breadcrumb?.itemListElement?.at(-1)?.name || '';
    for (const [surface, value] of Object.entries(surfaces)) {
      expect(value, `${locale} ${surface}`).toContain(translated);
      for (const other of otherTitles) expect(value, `${locale} ${surface} leaks "${other}"`).not.toContain(other);
    }
    expect(posting.title).toBe(translated);
    expect(posting.directApply).toBe(true);
  });

  it('names ItemList job entries in the page language on every emitted page', () => {
    // Walks the emitted dist: any ItemList entry naming an audit job must use
    // the translated title of the page's locale.
    const auditTitle = /amministrativ|administrati|Verwaltungsspezialist/i;
    const seen: Record<string, number> = { it: 0, en: 0, de: 0, fr: 0 };
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name)) : entry.name === 'index.html' ? [path.join(dir, entry.name)] : []);
    const dist = path.join(root, 'dist');
    for (const file of walk(dist)) {
      const relative = path.relative(dist, file);
      const locale = (['en', 'de', 'fr'] as const).find((candidate) => relative.startsWith(`${candidate}/`)) || 'it';
      const html = fs.readFileSync(file, 'utf8');
      if (!html.includes('ItemList') || !auditTitle.test(html)) continue;
      const blocks = [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]));
      const lists = blocks.flatMap(function collect(value: any): any[] {
        if (!value || typeof value !== 'object') return [];
        return [...(value['@type'] === 'ItemList' ? [value] : []), ...Object.values(value).flatMap(collect)];
      });
      for (const list of lists) {
        for (const item of list.itemListElement || []) {
          const name = String(item?.name || item?.item?.name || '');
          if (!auditTitle.test(name)) continue;
          seen[locale] += 1;
          const index = name.match(/(\d+)$/)?.[1];
          const job = jobs.find((candidate) => candidate.title.endsWith(` ${index}`));
          expect(name, `${relative}`).toBe(job?.titleByLocale[locale]);
        }
      }
    }
    for (const locale of locales) expect(seen[locale], `${locale} ItemList entries naming an audit job`).toBeGreaterThan(0);
  }, 120000);

  it('emits no relative publication age on any job detail or job-card page', () => {
    // A relative "N giorni fa / days ago / vor N Tagen / il y a N jours" in
    // static HTML is false after a day and rewrites every page at every build:
    // the emitted date must be an absolute <time datetime="YYYY-MM-DD">.
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name)) : entry.name === 'index.html' ? [path.join(dir, entry.name)] : []);
    const dist = path.join(root, 'dist');
    const offenders: string[] = [];
    const scanned = { detail: 0, cards: 0, datedDetail: 0 };
    for (const file of walk(dist)) {
      const html = fs.readFileSync(file, 'utf8');
      const isDetail = /class="?mobile-action-block/.test(html);
      if (!isDetail && !html.includes('data-posted=')) continue;
      if (isDetail) scanned.detail += 1; else scanned.cards += 1;
      if (isDetail && /<time datetime="?\d{4}-\d{2}-\d{2}/.test(html)) scanned.datedDetail += 1;
      const hit = findRelativePostedText(html);
      if (hit) offenders.push(`${path.relative(dist, file)}: "${hit}"`);
    }
    expect(scanned.detail).toBeGreaterThan(0);
    expect(scanned.cards).toBeGreaterThan(0);
    expect(scanned.datedDetail).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  }, 120000);

  it('keeps every mandatory field on active details in all four locales', () => {
    for (const locale of locales) {
      const document = htmlDoc(`${hubPath(locale, 'ZH')}audit-position-0/`);
      const posting = structured(document).find((entry) => entry['@type'] === 'JobPosting');
      expect(posting).toBeTruthy();
      for (const field of ['title', 'description', 'datePosted', 'jobLocation']) expect(posting[field]).toBeTruthy();
      expect(posting.hiringOrganization.name).toBe('Audit Example SA');
      // Source values win; omitted non-critical values use the canonical
      // fallback contract.
      expect(posting.employmentType).toBe('FULL_TIME');
      expect(posting.baseSalary.value.minValue).toBe(70000);
      expect(posting.jobLocation.address.postalCode).toBe('8001');
      expect(posting.jobLocation.address.streetAddress).toBe('Bahnhofstrasse 1');
      expect(posting.validThrough).toBeTruthy();
    }
  });

  it.each([
    ['archived-audit-position', archiveDates.posted, archiveDates.expired],
    ['archived-short-description', archiveDates.posted, archiveDates.expired],
    ['archived-medium-description', archiveDates.posted, archiveDates.expired],
    ['archived-markup-short', archiveDates.posted, archiveDates.expired],
    ['archived-localized-title-only', archiveDates.posted, archiveDates.expired],
  ])('keeps complete expired schema with reported publication dates for %s', (id, datePosted, validThrough) => {
    for (const locale of locales) {
      const document = htmlDoc(archivePath(locale, id));
      const entries = structured(document);
      const postings = entries.filter((entry) => entry['@type'] === 'JobPosting');
      expect(postings).toHaveLength(1);
      const posting = postings[0];
      for (const field of ['title', 'description', 'datePosted', 'jobLocation']) expect(posting[field]).toBeTruthy();
      expect(posting.employmentType).toBe('FULL_TIME');
      // Archived pages name the job in the page's language too (owner
      // decision 2026-11-10); the recorded translation is not invented.
      expect(posting.title).toBe(jobs[7].titleByLocale[locale]);
      if (['archived-short-description', 'archived-markup-short'].includes(id)) expect(posting.description).toContain('Reparto dati.');
      if (id === 'archived-medium-description') expect(posting.description).toContain('Esperienza in analisi dati e report.');
      if (['archived-sparse', 'archived-short-description', 'archived-medium-description', 'archived-markup-short'].includes(id)) {
        expect(posting.description).toContain('Requisito originale 14');
        expect(document.querySelector('.ft-expired-status')?.textContent?.trim()).toBeTruthy();
      }
      expect(posting.description).not.toMatch(/Candidatura diretta|Apply directly through|Direkte Bewerbung|Candidature directe/);
      expect(posting.description).not.toContain('source-role-description');
      expect(posting.hiringOrganization.name).toBe('Audit Example SA');
      expect(posting.jobLocation.address.postalCode).toBe('6900');
      expect(posting.jobLocation.address.streetAddress).toBe('Piazza Riforma 1');
      expect(posting.baseSalary.value.minValue).toBe(70000);
      expect(posting.datePosted).toBe(datePosted);
      expect(posting.validThrough).toBe(validThrough);
      expect(posting.directApply).toBe(false);
      expect(Date.parse(posting.validThrough)).toBeLessThan(Date.now());
      expect(Date.parse(posting.datePosted)).toBeLessThan(Date.parse(posting.validThrough));
      expect(entries.flatMap(allTypes)).toEqual(expect.arrayContaining(['WebPage', 'BreadcrumbList']));
      expect(document.querySelector('h1')).toBeTruthy();
    }
  });

  it.each(['archived-first-seen', 'archived-unverified', 'archived-crawl-only', 'archived-expiry-only', 'archived-sparse', 'archived-no-employer'])(
    'emits a complete closed JobPosting with verified ownership and partial archive metadata: %s', (id) => {
      for (const locale of locales) {
        const document = htmlDoc(archivePath(locale, id));
        const entries = structured(document);
        expect(document.querySelector('h1')?.textContent?.trim()).toBeTruthy();
        const postings = entries.filter((entry) => entry['@type'] === 'JobPosting');
        expect(postings).toHaveLength(1);
        const posting = postings[0];
        expect(posting['@type']).toBe('JobPosting');
        for (const field of ['title', 'description', 'datePosted', 'hiringOrganization', 'employmentType', 'baseSalary', 'jobLocation', 'validThrough']) {
          expect(posting[field], `${id} ${locale} ${field}`).toBeTruthy();
        }
        expect(posting.description.length).toBeGreaterThanOrEqual(50);
        expect(posting.hiringOrganization.name).toBeTruthy();
        expect(posting.jobLocation.address.postalCode).toMatch(/^\d{4,5}$/);
        expect(posting.jobLocation.address.streetAddress).toBeTruthy();
        expect(posting.directApply).toBe(false);
        expect(Date.parse(posting.datePosted)).toBeLessThan(Date.parse(posting.validThrough));
        expect(Date.parse(posting.validThrough)).toBeLessThan(Date.now());
        expect(entries.flatMap(allTypes)).toEqual(expect.arrayContaining(['WebPage', 'BreadcrumbList']));
      }
    },
  );

  it.each(['archived-no-title', 'archived-wrong-city'])(
    'keeps unverified archive owners noindex without JobPosting: %s', (id) => {
      for (const locale of locales) {
        const document = htmlDoc(archivePath(locale, id));
        expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('noindex');
        expect(structured(document).flatMap(allTypes)).not.toContain('JobPosting');
      }
    },
  );

  // No archive date at all (missing or unparseable): the only deadline left
  // would be the build clock, which is neither evidence nor stable between
  // builds, so the closed vacancy carries no JobPosting (archivedJobPosting.ts).
  it.each(['archived-source-on-expiry', 'archived-posted-only', 'archived-future-only', 'archived-future-expiry', 'archived-late-posting', 'archived-no-dates', 'archived-invalid-dates'])(
    'does not emit JobPosting for contradictory or missing archive evidence: %s', (id) => {
      for (const locale of locales) {
        const document = htmlDoc(archivePath(locale, id));
        const entries = structured(document);
        expect(document.querySelector('h1')?.textContent?.trim()).toBeTruthy();
        expect(entries.flatMap(allTypes)).not.toContain('JobPosting');
        expect(entries.flatMap(allTypes)).toEqual(expect.arrayContaining(['WebPage', 'BreadcrumbList']));
      }
    },
  );

  it('records every active detail it emits and the post-build gate finds JobPosting on each', () => {
    const sidecar = JSON.parse(fs.readFileSync(coverageSidecar, 'utf8'));
    expect(sidecar.total).toBe(sidecar.pages.length);
    expect(sidecar.pages.some((page: { path: string }) => page.path.endsWith('/active-first-seen/'))).toBe(true);
    const errors: string[] = [];
    const status = runActiveJobPostingCoverageGate({ distDir: path.join(root, 'dist'), sidecarPath: coverageSidecar, log: () => {}, error: (line: string) => errors.push(line) });
    expect(errors).toEqual([]);
    expect(status).toBe(0);
  });

  it('fails the post-build gate when a later step strips JobPosting from an emitted page', () => {
    const sidecar = JSON.parse(fs.readFileSync(coverageSidecar, 'utf8'));
    const target = sidecar.pages.find((page: { path: string }) => page.path.endsWith('/active-first-seen/'));
    const file = path.join(root, 'dist', target.path, 'index.html');
    const original = fs.readFileSync(file, 'utf8');
    try {
      fs.writeFileSync(file, original.replace(/<script type="?application\/ld\+json"?>[^<]*"JobPosting"[^<]*<\/script>/g, ''));
      const errors: string[] = [];
      const status = runActiveJobPostingCoverageGate({ distDir: path.join(root, 'dist'), sidecarPath: coverageSidecar, log: () => {}, error: (line: string) => errors.push(line) });
      expect(status).toBe(1);
      expect(errors.join('\n')).toContain('active-first-seen');
    } finally {
      fs.writeFileSync(file, original);
    }
  });
});
