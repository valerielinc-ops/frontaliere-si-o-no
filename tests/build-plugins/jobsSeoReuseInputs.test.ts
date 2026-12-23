import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  rewriteActiveBridgeHtml,
  rewriteActiveJobHtml,
  type ActiveJobReuseFragments,
} from '../../build-plugins/jobsSeoPagesPlugin';
import { renderExpiredRelatedJobsHtml } from '../../build-plugins/shared/expiredRelatedJobsHtml';
import { minifyHtml } from '../../build-plugins/shared/htmlMinify';
import {
  createJobsSeoHtmlReuse,
  jobsSeoProbeShapeHints,
  jobsSeoProbeStratum,
  jobsSeoReuseProbePath,
  jobsSeoSourceHtmlDigest,
} from '../../build-plugins/shared/incrementalHtmlReuse.mjs';
import {
  buildActiveJobPageInput,
  buildActiveJobPageReuseInput,
  buildExpiredSoftLandingPageInput,
  IncrementalManifest,
  releaseIncrementalManifestState,
} from '../../build-plugins/shared/incrementalManifest.mjs';
import { buildCompanyOrganization, hasKnownEmployerProfile } from '../../build-plugins/shared/jobPostingSchema';
import { buildSlimSeed } from '../../build-plugins/shared/slimJobIndex';

/**
 * Every value a reusable job page prints must be in its reuse input, or be
 * refreshed on a cache hit. Each case below drives the real two-build protocol
 * (render + persist, then lookup) with one build that reuses and one that must
 * render again.
 */

const ENV_KEYS = [
  'JOBS_SEO_REUSE',
  'JOBS_SEO_REUSE_VERIFY',
  'JOBS_SEO_REUSE_VERIFY_SAMPLE',
  'JOBS_SEO_REUSE_PROBE',
  'JOBS_SEO_REUSE_PROBE_RATE',
  'JOBS_SEO_REUSE_PROBE_MIN',
  'JOBS_SEO_REUSE_PROBE_MAX',
  'JOBS_SEO_REUSE_PROBE_PER_STRATUM',
  'JOBS_SEO_REUSE_HTML_CACHE_DIR',
];
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const roots: string[] = [];

afterEach(() => {
  for (const [key, value] of Object.entries(envBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const root of roots.splice(0)) {
    releaseIncrementalManifestState(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

const KINDS = [
  'active-job',
  'expired-soft-landing',
  'legacy-slug-bridge',
  'previous-slugs-full-content',
  'cross-locale-reconciliation',
] as const;
type Kind = typeof KINDS[number];
const fingerprints = (version: string) => Object.fromEntries(KINDS.map((kind) => [kind, `${kind}:${version}`]));

type Page = {
  path: string;
  html: string;
  input: unknown;
  reuseInput?: unknown;
  hints?: Record<string, unknown> | null;
  rewriteHtml?: (html: string) => string;
};

/** One production build of a block: lookup, render or reuse, finish, manifest. */
async function build(rootDir: string, kind: Kind, block: string, version: string, pages: Page[]) {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  process.env.JOBS_SEO_REUSE = '1';
  const reuse = (await createJobsSeoHtmlReuse(rootDir, ['it'], fingerprints(version)))!;
  const manifest = new IncrementalManifest('it');
  manifest.setJobsSeoEmitterFingerprint(fingerprints(version));
  const outcomes: string[] = [];
  const emitted: string[] = [];
  for (const page of pages) {
    const reuseInput = page.reuseInput ?? page.input;
    const candidate = reuse.lookup('it', page.path, kind, page.input, block, page.hints ?? null, {
      reuseInput,
      rewriteHtml: page.rewriteHtml,
    });
    const reused = candidate.hit && !reuse.shouldRender(candidate);
    const html = reused ? reuse.reusedHtml(candidate, null)! : page.html;
    outcomes.push(reused ? 'reuse' : candidate.probe ? 'probe' : 'render');
    emitted.push(html);
    reuse.finish(candidate, html);
    manifest.register(page.path, kind, page.input, undefined, undefined, reuseInput);
  }
  reuse.logSummary();
  manifest.write(rootDir, path.join(rootDir, '.cache', 'incremental-manifest-prev'));
  return { outcomes, emitted };
}

function newRoot(): string {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-seo-reuse-inputs-'));
  roots.push(rootDir);
  return rootDir;
}

/** Outcome of the second build of one page whose first build used `before`. */
async function secondBuild(kind: Kind, block: string, before: Page, after: Page) {
  const rootDir = newRoot();
  expect((await build(rootDir, kind, block, 'v1', [before])).outcomes).toEqual(['render']);
  const result = await build(rootDir, kind, block, 'v1', [after]);
  // Whatever the path taken, the emitted page is the one a full render prints.
  expect(result.emitted[0]).toBe(after.html);
  return result.outcomes[0];
}

const esc = (value: unknown) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
type RelatedJob = { id: string; title: string; company: string; location: string; crawledAt?: string };
const related: RelatedJob[] = [
  { id: 'a', title: 'Praktikant Sales', company: 'IWC & Co', location: 'Schaffhausen', crawledAt: '2026-12-21' },
  { id: 'b', title: 'Praktikant Care', company: 'IWC & Co', location: 'Schaffhausen', crawledAt: '2026-12-21' },
];
const allLinked = (job: RelatedJob) => `https://example.test/de/${job.id}/`;
const renderRelated = (overrides: Partial<Parameters<typeof renderExpiredRelatedJobsHtml<RelatedJob>>[0]> = {}) => (
  renderExpiredRelatedJobsHtml<RelatedJob>({
    locale: 'de',
    company: 'IWC & Co',
    displayCanton: 'Schaffhausen',
    sameCompanyJobs: related,
    recentJobs: () => related,
    hrefFor: allLinked,
    titleFor: (job) => job.title,
    linkAttrsFor: (job) => ` data-job-id="${job.id}"`,
    esc,
    ...overrides,
  })
);

describe('related links of an expired page', () => {
  it('prints the two sections exactly as the page template did', () => {
    expect(renderRelated()).toEqual({
      source: 'company',
      linkCount: 2,
      html: '<section><h2>Weitere Stellen bei IWC &amp; Co</h2><ul>'
        + '<li><a href="https://example.test/de/a/" data-job-id="a">Praktikant Sales</a> — Schaffhausen</li>'
        + '<li><a href="https://example.test/de/b/" data-job-id="b">Praktikant Care</a> — Schaffhausen</li>'
        + '</ul></section>',
    });
    expect(renderRelated({ sameCompanyJobs: [], recentJobs: () => [related[0], { ...related[1], company: '', location: '' }] }).html)
      .toBe('<section><h2>Weitere offene Stellen — Schaffhausen</h2><ul>'
        + '<li><a href="https://example.test/de/a/" data-job-id="a">Praktikant Sales</a> — IWC &amp; Co, Schaffhausen</li>'
        + '<li><a href="https://example.test/de/b/" data-job-id="b">Praktikant Care</a></li>'
        + '</ul></section>');
    const headings = (['it', 'en', 'de', 'fr'] as const).map((locale) => [
      renderRelated({ locale }).html.match(/<h2>(.*?)<\/h2>/)?.[1],
      renderRelated({ locale, sameCompanyJobs: [] }).html.match(/<h2>(.*?)<\/h2>/)?.[1],
    ]);
    expect(headings).toEqual([
      ['Altre offerte di IWC &amp; Co', 'Altre posizioni attive — Schaffhausen'],
      ['More jobs at IWC &amp; Co', 'Other active positions — Schaffhausen'],
      ['Weitere Stellen bei IWC &amp; Co', 'Weitere offene Stellen — Schaffhausen'],
      ['Autres offres chez IWC &amp; Co', 'Autres postes actifs — Schaffhausen'],
    ]);
  });

  it('prints nothing when no target survives, and never falls back from company to recent', () => {
    const recentJobs = vi.fn(() => related);
    expect(renderRelated({ hrefFor: () => null, recentJobs }))
      .toEqual({ source: 'company', linkCount: 0, html: '' });
    expect(recentJobs.mock.calls.length).toBe(0);
    expect(renderRelated({ sameCompanyJobs: [], recentJobs: () => [] }).html).toBe('');
  });

  it('memoizes items without mixing the two sections or keeping a filtered link', () => {
    const itemCache = { company: new Map(), recent: new Map() };
    const hrefFor = vi.fn((job: RelatedJob) => (job.id === 'a' ? null : allLinked(job)));
    const options = { itemCache, hrefFor };
    const first = [renderRelated(options).html, renderRelated({ ...options, sameCompanyJobs: [] }).html];
    const calls = hrefFor.mock.calls.length;
    expect([renderRelated(options).html, renderRelated({ ...options, sameCompanyJobs: [] }).html]).toEqual(first);
    expect(hrefFor.mock.calls.length).toBe(calls);
    expect(first).toEqual([
      renderRelated({ hrefFor }).html,
      renderRelated({ hrefFor, sameCompanyJobs: [] }).html,
    ]);
    expect(first[0]).not.toBe(first[1]);
  });
});

describe('expired page inputs: one build that reuses, one that renders', () => {
  const expiredPage = (overrides: Record<string, unknown> = {}): Page => ({
    path: '/de/jobs-in-schaffhausen/praktikant-iwc/',
    // Stands for the full page: any printed input must move these bytes.
    html: `<html><body>${JSON.stringify({ relatedJobsHtml: renderRelated().html, ...overrides })}</body></html>`,
    input: buildExpiredSoftLandingPageInput({
      job: { id: 'expired-1', slug: 'praktikant-iwc' },
      locale: 'de',
      slug: 'praktikant-iwc',
      relatedJobsHtml: renderRelated().html,
      path: '/de/jobs-in-schaffhausen/praktikant-iwc/',
      title: 'Praktikant',
      expiredPayloadJson: '{"slug":"praktikant-iwc"}',
      postalCode: '',
      derivedFromUnhashedSource: true,
      ...overrides,
    } as Parameters<typeof buildExpiredSoftLandingPageInput>[0]),
  });

  it('reuses the page when nothing it prints moved', async () => {
    expect(await secondBuild('expired-soft-landing', 'expired-soft-landing', expiredPage(), expiredPage())).toBe('reuse');
  });

  it('reuses the page when a linked job changes only a field no link prints', async () => {
    // The crawler refreshes `crawledAt` at every pass: hashing the candidate
    // records would rebuild every page that links the job.
    const refreshed = renderRelated({ sameCompanyJobs: related.map((job) => ({ ...job, crawledAt: '2026-12-22' })) }).html;
    expect(await secondBuild(
      'expired-soft-landing',
      'expired-soft-landing',
      expiredPage(),
      expiredPage({ relatedJobsHtml: refreshed }),
    )).toBe('reuse');
  });

  it.each([
    // Same candidates, one target gone from the sitemap registry: the exact
    // difference that invalidated the DE and FR blocks on 2026-12-22.
    ['a related link was dropped', { relatedJobsHtml: renderRelated({ hrefFor: (job) => (job.id === 'a' ? null : allLinked(job)) }).html }],
    ['the route-derived title moved', { renderedTitle: 'Praktikant (neu)' }],
    ['the fallback description moved', { renderedDescription: 'Neue Beschreibung' }],
    ['a ledger title switched a section off', { ledgerTitled: true }],
    ['the employer profile appeared', { employerProfileKnown: true }],
  ])('renders the page again when %s', async (_name, overrides) => {
    expect(await secondBuild(
      'expired-soft-landing',
      'expired-soft-landing',
      expiredPage(),
      expiredPage(overrides as Record<string, unknown>),
    )).toBe('render');
    expect(await secondBuild(
      'expired-soft-landing',
      'expired-soft-landing',
      expiredPage(overrides as Record<string, unknown>),
      expiredPage(overrides as Record<string, unknown>),
    )).toBe('reuse');
  });

  it('answers the employer-profile question exactly like the JobPosting builder', () => {
    const known = new Set(['iwc-schaffhausen']);
    for (const job of [
      { company: 'IWC Schaffhausen' },
      { companySlug: 'iwc-schaffhausen' },
      { company: 'Altra Azienda' },
      { company: '' },
    ]) {
      const url = buildCompanyOrganization(job as never, { locale: 'de', baseUrl: 'https://example.test', knownSlugs: known }).url;
      expect(hasKnownEmployerProfile(job, known)).toBe(Boolean(url));
    }
    expect(hasKnownEmployerProfile({ company: 'IWC Schaffhausen' }, known)).toBe(true);
  });
});

describe('active page inputs: one build that reuses, one that renders', () => {
  const marker = (name: string, value: string) => (
    `<!-- jobs-seo-reuse:${name}:start -->${value}<!-- jobs-seo-reuse:${name}:end -->`
  );
  const baseJob = { id: 'job-1', slug: 'infermiere', title: 'Infermiere', crawledAt: '2026-12-21T04:00:00.000Z' };
  const seedJson = (job: Record<string, unknown>) => JSON.stringify(buildSlimSeed(job as never, 'it'));
  // The contract of `buildJobPostingSchema`: complete, and without `crawledAt`.
  const posting = (day: string) => `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: 'Infermiere',
    description: 'A complete test description with enough detail for the shared contract.',
    datePosted: '2026-12-01T00:00:00.000Z',
    validThrough: `${day}T00:00:00.000Z`,
    hiringOrganization: { name: 'Test AG' },
    baseSalary: { currency: 'CHF', value: { minValue: 60000, unitText: 'YEAR' } },
    employmentType: 'FULL_TIME',
    jobLocation: { address: { addressLocality: 'Bellinzona', addressRegion: 'TI', addressCountry: 'CH', streetAddress: 'Via Test 1', postalCode: '6500' } },
  })}</script>`;
  const activePage = (options: {
    title?: string; feed?: string; day?: string; job?: Record<string, unknown>; employerProfileKnown?: boolean;
  } = {}): Page => {
    const { title = 'Infermiere - Test AG', feed = 'feed 1', day = '2027-01-20', job = baseJob, employerProfileKnown = false } = options;
    const input = buildActiveJobPageInput({
      job,
      locale: 'it',
      slug: 'infermiere',
      canonicalJob: job,
      canton: 'TI',
      canonicalUrl: 'https://example.test/cerca-lavoro-ticino/infermiere/',
      relatedArticlesHtml: feed,
      title,
      employerProfileKnown,
      renderDateBucket: day,
    } as Parameters<typeof buildActiveJobPageInput>[0]);
    const fragments: ActiveJobReuseFragments = {
      jobPostingDatePosted: '2026-12-01T00:00:00.000Z',
      jobPostingDateProvenance: 'reported',
      jobPostingValidThrough: `${day}T00:00:00.000Z`,
      jobPostingCrawledAt: String(job.crawledAt),
      heroBadges: `badges ${day}`,
      mobileAction: `action ${day}`,
      recentArticles: feed,
      jobSeed: seedJson(job),
    };
    return {
      path: '/cerca-lavoro-ticino/infermiere/',
      html: `<html><head><title>${title}</title>${marker('job-posting', posting(day))}`
        + `<script>window.__JOB_SEED__=${seedJson(job)};</script></head><body>${employerProfileKnown ? 'profile' : ''}`
        + `${marker('hero-badges', `badges ${day}`)}${marker('mobile-action', `action ${day}`)}${marker('recent-articles', feed)}</body></html>`,
      input,
      reuseInput: buildActiveJobPageReuseInput(input),
      rewriteHtml: (html) => rewriteActiveJobHtml(html, fragments),
    };
  };

  it('reuses a page whose volatile fragments moved, and emits the fresh bytes', async () => {
    // New feed, new build day and a new crawler heartbeat. `secondBuild` checks
    // that the reused page equals the full render, `__JOB_SEED__` included.
    const next = activePage({ feed: 'feed 2', day: '2027-01-21', job: { ...baseJob, crawledAt: '2026-12-22T04:00:00.000Z' } });
    expect(next.html).toContain('2026-12-22T04:00:00.000Z');
    expect(await secondBuild('active-job', 'active', activePage(), next)).toBe('reuse');
  });

  it.each([
    ['another job of the locale changed its composed title', { title: 'Infermiere · rif. 1a2b' }],
    ['the employer profile appeared', { employerProfileKnown: true }],
  ])('renders the page again when %s', async (_name, options) => {
    expect(await secondBuild('active-job', 'active', activePage(), activePage(options))).toBe('render');
  });
});

describe('alias pages copied from the canonical page on disk', () => {
  const canonical = (feed: string, buildId = '1') => minifyHtml(
    `<html><head><meta name="ft-build-id" content="${buildId}"></head><body>`
    + `<!-- jobs-seo-reuse:hero-badges:start --><p>badge</p><!-- jobs-seo-reuse:hero-badges:end -->`
    + `<!-- jobs-seo-reuse:recent-articles:start --><p>${feed}</p><!-- jobs-seo-reuse:recent-articles:end --></body></html>`,
  );
  const alias = (source: string): Page => ({
    path: '/cerca-lavoro-ticino/vecchio-slug',
    html: source.replace(/<meta name="?ft-build-id"?[^>]*>/, ''),
    input: { source: 'active-job', jobId: 'job-1', oldSlug: 'vecchio-slug', sourceInputHash: jobsSeoSourceHtmlDigest(source) },
  });

  it('cannot refresh markers in place: the page on disk no longer has them', () => {
    // Why these lookups take no `rewriteHtml`: it would reject every page.
    expect(canonical('feed 1')).not.toContain('jobs-seo-reuse:recent-articles');
    expect(() => rewriteActiveBridgeHtml(canonical('feed 1'), canonical('feed 2'))).toThrow('missing active-page source marker');
  });

  it('reuses an alias across build ids and renders it when the article feed moved', async () => {
    const run = (next: string) => secondBuild(
      'previous-slugs-full-content',
      'previous-slug-legacy',
      alias(canonical('feed 1')),
      alias(next),
    );
    expect(await run(canonical('feed 1', '2'))).toBe('reuse');
    expect(await run(canonical('feed 2'))).toBe('render');
  });

  it('never passes the cache-hit rewrite in the shape-hints position', () => {
    // `lookup(locale, path, kind, input, block, shapeHints, options)`: three call
    // sites passed `{ rewriteHtml }` sixth, where it was read as a page shape.
    const source = fs.readFileSync(path.resolve(__dirname, '../../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    const calls = source.match(/jobsSeoReuse\?\.lookup\(/g) || [];
    expect(calls.length).toBeGreaterThanOrEqual(7);
    expect(source).not.toMatch(/'(?:active|expired-soft-landing|previous-slug-legacy|cross-locale-reconciliation)',\s*\{\s*(?:reuseInput|rewriteHtml)/);
  });
});

describe('output probe strata', () => {
  const page = (index: number, template = 'A'): Page => ({
    path: `/de/jobs/job-${index}/`,
    html: `<html><body data-template="${template}">${index}</body></html>`,
    input: {
      jobId: `job-${index}`,
      location: `Ort ${index}`,
      hreflangDigest: jobsSeoSourceHtmlDigest(`hreflang ${index}`),
      expiredPayloadDigest: jobsSeoSourceHtmlDigest(`payload ${index}`),
      sourceInputHash: jobsSeoSourceHtmlDigest(`source ${index}`),
    },
    hints: { ...jobsSeoProbeShapeHints({ location: 'Bern' }), hreflang: index % 2 === 0 },
  });
  const pages = Array.from({ length: 40 }, (_, index) => page(index));

  function enableProbe() {
    process.env.JOBS_SEO_REUSE_PROBE = '1';
    process.env.JOBS_SEO_REUSE_PROBE_MIN = '4';
    process.env.JOBS_SEO_REUSE_PROBE_MAX = '4';
    process.env.JOBS_SEO_REUSE_PROBE_PER_STRATUM = '2';
    process.env.JOBS_SEO_REUSE_PROBE_RATE = '0.01';
  }

  it('reuses the block after a code change although every page has its own digests', async () => {
    enableProbe();
    const rootDir = newRoot();
    await build(rootDir, 'expired-soft-landing', 'expired-soft-landing', 'v1', pages);
    const { outcomes, emitted } = await build(rootDir, 'expired-soft-landing', 'expired-soft-landing', 'v2', pages);
    // Two strata (with and without hreflang), two samples each. With digests by
    // value there were 40 strata and all 40 pages were rendered as samples.
    expect(outcomes.filter((outcome) => outcome === 'probe')).toHaveLength(4);
    expect(outcomes.filter((outcome) => outcome === 'reuse')).toHaveLength(36);
    expect(emitted).toEqual(pages.map(({ html }) => html));
  });

  it('still samples a branch that a digest used to hide, and stops on its change', async () => {
    enableProbe();
    const rootDir = newRoot();
    await build(rootDir, 'expired-soft-landing', 'expired-soft-landing', 'v1', pages);
    const changed = pages.map((_, index) => page(index, index % 2 === 0 ? 'B' : 'A'));
    const { outcomes, emitted } = await build(rootDir, 'expired-soft-landing', 'expired-soft-landing', 'v2', changed);
    expect(outcomes).not.toContain('reuse');
    expect(emitted).toEqual(changed.map(({ html }) => html));
    const verdict = JSON.parse(fs.readFileSync(jobsSeoReuseProbePath(rootDir, 'it'), 'utf8'));
    expect(verdict.blocks['expired-soft-landing']).toMatchObject({ verdict: 'invalidate', reused: 0 });
  });

  it('keeps branch-selecting values apart', () => {
    const stratum = (input: Record<string, unknown>, hints: Record<string, unknown> | null = null) => (
      jobsSeoProbeStratum('expired-soft-landing', 'it', input, hints)
    );
    expect(stratum({ relatedJobsDigest: 'aa' })).toBe(stratum({ relatedJobsDigest: 'bb' }));
    expect(stratum({ ledgerTitled: true })).not.toBe(stratum({ ledgerTitled: false }));
    expect(stratum({ canton: 'TI' })).not.toBe(stratum({ canton: 'ZH' }));
    expect(stratum({}, { related: 'company:1' })).not.toBe(stratum({}, { related: 'recent:1' }));
  });
});
