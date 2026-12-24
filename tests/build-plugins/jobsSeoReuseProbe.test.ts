import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeInputHash,
  IncrementalManifest,
} from '../../build-plugins/shared/incrementalManifest.mjs';
import {
  createJobsSeoHtmlReuse,
  htmlReuseCachePath,
  htmlReusePackIndexPath,
  htmlReusePackPath,
  normalizeHtmlForReuseProbe,
  discardJobsSeoReuseProbeVerdicts,
  jobsSeoProbeInheritsEmitterChange,
  jobsSeoProbeShapeHints,
  jobsSeoProbeStratum,
  jobsSeoReuseProbePath,
  jobsSeoReuseProbeTarget,
  JOBS_SEO_REUSE_PROBE_DEFAULTS,
  parseJobsSeoReuseSkipBlocks,
} from '../../build-plugins/shared/incrementalHtmlReuse.mjs';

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
  'JOBS_SEO_REUSE_SKIP_BLOCKS',
];
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const roots: string[] = [];

afterEach(() => {
  for (const [key, value] of Object.entries(envBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const KINDS = [
  'active-job',
  'expired-soft-landing',
  'legacy-slug-bridge',
  'previous-slugs-full-content',
  'cross-locale-reconciliation',
] as const;

function fingerprints(version: string) {
  return Object.fromEntries(KINDS.map((kind) => [kind, `${kind}:${version}`]));
}

const V1 = fingerprints('v1');
const V2 = fingerprints('v2');

type Page = { path: string; input: Record<string, unknown>; job: Record<string, unknown> };

function pages(count: number, withSalary: (index: number) => boolean = () => false): Page[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `it/lavoro/job-${index}/`,
    input: { jobId: `job-${index}`, locale: 'it', relatedJobs: [], slug: `job-${index}` },
    job: { id: `job-${index}`, salaryMin: withSalary(index) ? 90000 : undefined, location: 'Lugano' },
  }));
}

/** Old renderer output. `salaryBlock` stands for an optional template branch. */
function renderV1(page: Page) {
  const salary = page.job.salaryMin ? `<p class="salary">${page.job.salaryMin}</p>` : '';
  return `<html><head><meta name="ft-build-id" content="1"></head><body><h1>${page.path}</h1>${salary}</body></html>`;
}

function fixture(allPages: Page[], { writeCache = true } = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-seo-reuse-probe-'));
  roots.push(rootDir);
  const manifest = new IncrementalManifest('it');
  for (const page of allPages) manifest.register(page.path, 'active-job', page.input);
  manifest.setJobsSeoEmitterFingerprint(V1);
  manifest.write(rootDir, path.join(rootDir, '.cache', 'incremental-manifest-prev'));
  if (writeCache) {
    for (const page of allPages) {
      const file = htmlReuseCachePath(
        rootDir,
        'it',
        page.path,
        null,
        'active-job',
        computeInputHash(page.input, 'active-job'),
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, renderV1(page), 'utf8');
    }
  }
  return rootDir;
}

function writeCachedHtml(rootDir: string, page: Page, html: string) {
  const file = htmlReuseCachePath(
    rootDir,
    'it',
    page.path,
    null,
    'active-job',
    computeInputHash(page.input, 'active-job'),
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html, 'utf8');
}

function renderJobPostingPage(description: string, body = 'same body') {
  return '<!doctype html><html><head>'
    + '<script type="application/ld+json">'
    + JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Test job', description })
    + '</script></head><body><main>' + body + '</main></body></html>';
}

function jobPostingScript(html: string) {
  const start = html.indexOf('<script');
  const end = html.indexOf('</script>', start);
  return html.slice(start, end + '</script>'.length);
}

function enableProbe({ min = 2, max = 2, perStratum = 1, rate = 0.01 } = {}) {
  process.env.JOBS_SEO_REUSE = '1';
  delete process.env.JOBS_SEO_REUSE_VERIFY;
  process.env.JOBS_SEO_REUSE_PROBE = '1';
  process.env.JOBS_SEO_REUSE_PROBE_MIN = String(min);
  process.env.JOBS_SEO_REUSE_PROBE_MAX = String(max);
  process.env.JOBS_SEO_REUSE_PROBE_PER_STRATUM = String(perStratum);
  process.env.JOBS_SEO_REUSE_PROBE_RATE = String(rate);
}

/** Drive the same lookup → render-or-reuse → finish protocol as the plugin. */
async function build(
  rootDir: string,
  allPages: Page[],
  render: (page: Page) => string,
  rewriteHtml?: (
    html: string,
    page: Page,
    context?: { emitterFingerprintChanged?: boolean },
  ) => string,
) {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const reuse = (await createJobsSeoHtmlReuse(rootDir, ['it'], V2))!;
  const outcomes: Array<'probe' | 'reuse' | 'render'> = [];
  for (const page of allPages) {
    const candidate = reuse.lookup(
      'it',
      page.path,
      'active-job',
      page.input,
      'active',
      jobsSeoProbeShapeHints(page.job),
      rewriteHtml ? { rewriteHtml: (html, context) => rewriteHtml(html, page, context) } : null,
    );
    let html: string;
    if (!candidate.hit || reuse.shouldRender(candidate)) {
      html = render(page);
      outcomes.push(candidate.probe ? 'probe' : 'render');
    } else {
      html = reuse.reusedHtml(candidate, '2') || candidate.html!;
      outcomes.push('reuse');
    }
    reuse.finish(candidate, html);
  }
  reuse.logSummary();
  const verdict = JSON.parse(fs.readFileSync(jobsSeoReuseProbePath(rootDir, 'it'), 'utf8'));
  return { reuse, outcomes, verdict, warn };
}

describe('jobs SEO reuse output probe (JOBS_SEO_REUSE_PROBE)', () => {
  it('reuses a JobPosting-description-only change with fresh JSON-LD and keeps that cache under the new fingerprint', async () => {
    const allPages = pages(4);
    const rootDir = fixture(allPages);
    const cached = renderJobPostingPage('Old renderer description');
    const current = renderJobPostingPage('Current renderer description');
    allPages.forEach((page) => writeCachedHtml(rootDir, page, cached));
    enableProbe({ min: 1, max: 1, perStratum: 1 });

    expect(normalizeHtmlForReuseProbe(cached)).toBe(normalizeHtmlForReuseProbe(current));
    expect(normalizeHtmlForReuseProbe(cached)).not.toBe(
      normalizeHtmlForReuseProbe(renderJobPostingPage('Current renderer description', 'changed body')),
    );
    expect(normalizeHtmlForReuseProbe(cached)).not.toBe(
      normalizeHtmlForReuseProbe(
        renderJobPostingPage('Current renderer description').replace('"title":"Test job"', '"title" : "Test job"'),
      ),
    );

    const { reuse, outcomes, verdict } = await build(
      rootDir,
      allPages,
      () => current,
      (html, _page, context) => context?.emitterFingerprintChanged
        ? html.replace(jobPostingScript(cached), jobPostingScript(current))
        : html,
    );
    expect(outcomes).toEqual(['probe', 'reuse', 'reuse', 'reuse']);
    expect(verdict.blocks.active).toMatchObject({ verdict: 'inherit', identical: 1, reused: 3 });
    expect(reuse.summary().active).toMatchObject({ probed: 1, reused: 3, mismatches: 0 });

    // The previous reference is still V1: this is the first build after the
    // failed renderer rollout, with no successful intermediate deploy.
    const manifest = new IncrementalManifest('it');
    for (const page of allPages) manifest.register(page.path, 'active-job', page.input);
    manifest.setJobsSeoEmitterFingerprint(V2);
    manifest.write(rootDir, path.join(rootDir, '.cache', 'incremental-manifest-prev'));
    const nextReuse = (await createJobsSeoHtmlReuse(rootDir, ['it'], V2))!;
    const next = nextReuse.lookup('it', allPages[1].path, 'active-job', allPages[1].input, 'active');
    expect(next).toMatchObject({ hit: true, emitterFingerprintChanged: false });
    expect(next.html).toContain('Current renderer description');
  });

  it('still invalidates when the body changes alongside a JobPosting description change', async () => {
    const allPages = pages(4);
    const rootDir = fixture(allPages);
    const cached = renderJobPostingPage('Old renderer description');
    const current = renderJobPostingPage('Current renderer description', 'changed body');
    allPages.forEach((page) => writeCachedHtml(rootDir, page, cached));
    enableProbe({ min: 1, max: 1, perStratum: 1 });

    const { outcomes, verdict } = await build(
      rootDir,
      allPages,
      () => current,
      (html, _page, context) => context?.emitterFingerprintChanged
        ? html.replace(jobPostingScript(cached), jobPostingScript(renderJobPostingPage('Current renderer description')))
        : html,
    );
    expect(outcomes).toEqual(['probe', 'render', 'render', 'render']);
    expect(verdict.blocks.active.verdict).toBe('invalidate');
    expect(verdict.blocks.active.reason).toMatch(/^output-differs:/);
  });

  it('inherits validity when changed code renders byte-identical HTML', async () => {
    const allPages = pages(6);
    const rootDir = fixture(allPages);
    enableProbe({ min: 2, max: 2 });
    // Only the build-id marker differs: normalization ignores it.
    const { reuse, outcomes, verdict } = await build(
      rootDir,
      allPages,
      (page) => renderV1(page).replace('content="1"', 'content="2"'),
    );
    expect(outcomes).toEqual(['probe', 'probe', 'reuse', 'reuse', 'reuse', 'reuse']);
    expect(verdict.blocks.active).toMatchObject({
      verdict: 'inherit',
      reason: 'sample-identical',
      sampled: 2,
      identical: 2,
      differing: 0,
      reused: 4,
    });
    expect(verdict.previousFingerprint).toEqual(V1);
    expect(verdict.currentFingerprint).toEqual(V2);
    expect(reuse.summary().active).toMatchObject({ reused: 4, probed: 2, mismatches: 0 });
    process.env.JOBS_SEO_REUSE_PROBE = '1';
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2)).toMatchObject({ inherit: true });
  });

  it('renders a failed rewrite and continues probing with valid samples', async () => {
    const allPages = pages(4);
    const rootDir = fixture(allPages);
    enableProbe();
    const { outcomes, verdict } = await build(rootDir, allPages, renderV1, (html, page) => {
      if (page === allPages[0]) throw new Error('missing JobPosting field');
      return html;
    });
    expect(outcomes).toEqual(['render', 'probe', 'probe', 'reuse']);
    expect(verdict.blocks.active).toMatchObject({
      verdict: 'inherit', sampled: 2, identical: 2, differing: 0, unavailable: 1, reused: 1,
    });
  });

  it('fails closed when a failed rewrite leaves its stratum without a valid sample', async () => {
    const allPages = pages(4, (index) => index === 0);
    const rootDir = fixture(allPages);
    enableProbe();
    const { outcomes, verdict } = await build(rootDir, allPages, renderV1, (html, page) => {
      if (page === allPages[0]) throw new Error('missing JobPosting field');
      return html;
    });
    expect(outcomes).toEqual(['render', 'probe', 'probe', 'reuse']);
    expect(verdict.blocks.active).toMatchObject({
      verdict: 'invalidate', reason: 'insufficient-valid-samples',
      sampled: 2, identical: 2, differing: 0, unavailable: 1,
    });
  });

  it('samples every page shape and invalidates when one covered shape changes', async () => {
    // Target 2 is reached on salary-less pages; the first salary page is a new
    // stratum and is probed before any page of that shape can be reused.
    const allPages = pages(6, (index) => index >= 3);
    const rootDir = fixture(allPages);
    enableProbe({ min: 2, max: 2, perStratum: 1 });
    const renderV2 = (page: Page) => renderV1(page).replace('class="salary"', 'class="salary salary--v2"');
    const { outcomes, verdict, warn } = await build(rootDir, allPages, renderV2);
    expect(outcomes).toEqual(['probe', 'probe', 'reuse', 'probe', 'render', 'render']);
    expect(verdict.blocks.active).toMatchObject({
      verdict: 'invalidate',
      differing: 1,
      reusedBeforeInvalidate: 1,
    });
    expect(verdict.blocks.active.reason).toMatch(/^output-differs:/);
    expect(warn.mock.calls.flat().join('\n')).toContain('[jobs-seo-reuse-probe] differing block=active');
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2)).toMatchObject({
      inherit: false,
      reason: 'probe-invalidate:it:active',
    });
  });

  it('invalidates when the cache cannot produce a page', async () => {
    const allPages = pages(4);
    const rootDir = fixture(allPages, { writeCache: false });
    enableProbe();
    const { outcomes, verdict } = await build(rootDir, allPages, renderV1);
    expect(outcomes).toEqual(['render', 'render', 'render', 'render']);
    expect(verdict.blocks.active).toMatchObject({ verdict: 'invalidate', reason: 'cache-unavailable' });
  });

  it('invalidates when the cached HTML is corrupt', async () => {
    const allPages = pages(4);
    const rootDir = fixture(allPages);
    const corrupt = htmlReuseCachePath(
      rootDir,
      'it',
      allPages[0].path,
      null,
      'active-job',
      computeInputHash(allPages[0].input, 'active-job'),
    );
    fs.writeFileSync(corrupt, '<html><body>\u0000truncated', 'utf8');
    enableProbe();
    const { outcomes, verdict } = await build(rootDir, allPages, renderV1);
    expect(outcomes).toEqual(['probe', 'render', 'render', 'render']);
    expect(verdict.blocks.active.verdict).toBe('invalidate');
  });

  it('keeps the hard invalidation when the flag is off', async () => {
    const allPages = pages(3);
    const rootDir = fixture(allPages);
    enableProbe();
    delete process.env.JOBS_SEO_REUSE_PROBE;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reuse = (await createJobsSeoHtmlReuse(rootDir, ['it'], V2))!;
    const candidate = reuse.lookup('it', allPages[0].path, 'active-job', allPages[0].input, 'active');
    expect(candidate.hit).toBe(false);
    reuse.finish(candidate, renderV1(allPages[0]));
    reuse.logSummary();
    expect(reuse.summary().active.missReasons).toEqual({ 'emitter-fingerprint-changed': 1 });
    expect(fs.existsSync(jobsSeoReuseProbePath(rootDir, 'it'))).toBe(false);
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2).inherit).toBe(false);
  });

  it('rejects a verdict file bound to other fingerprints', async () => {
    const allPages = pages(3);
    const rootDir = fixture(allPages);
    enableProbe({ min: 1, max: 1 });
    await build(rootDir, allPages, renderV1);
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2).inherit).toBe(true);
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, fingerprints('v3'))).toMatchObject({
      inherit: false,
      reason: 'probe-verdict-stale:it',
    });
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it', 'en'], V1, V2)).toMatchObject({
      inherit: false,
      reason: 'probe-verdict-missing:en',
    });
  });
});

describe('the sampled verify feeds the same verdict as the probe', () => {
  // Once a block starts inheriting, the probe stops looking and the sampled
  // verify is the only net left over the pages that are actually reused. A
  // mismatch there proves the block renders differently with the new code:
  // if it did not reach the verdict, `probe-it.json` would still say
  // `inherit`, the post-walk would skip `fallback=full`, and only the one
  // verified page would land fresh on disk while its siblings stayed stale.
  function enableProbeAndVerify() {
    enableProbe({ min: 1, max: 1, perStratum: 1 });
    process.env.JOBS_SEO_REUSE_VERIFY = '1';
    process.env.JOBS_SEO_REUSE_VERIFY_SAMPLE = '1';
  }

  it('invalidates a block already inheriting when a verified page renders differently', async () => {
    const allPages = pages(4);
    const rootDir = fixture(allPages);
    enableProbeAndVerify();
    // Page 0 is the probe sample and matches, so the block inherits. Page 1 is
    // reused, falls in the verify sample and renders differently.
    const { reuse, outcomes, verdict, warn } = await build(
      rootDir,
      allPages,
      (page) => (page.path === allPages[0].path
        ? renderV1(page)
        : renderV1(page).replace('<h1>', '<h1 class="v2">')),
    );
    // Pages 2 and 3 no longer hit: the invalidation stops the inheritance for
    // the rest of the block instead of letting them through unverified.
    expect(outcomes).toEqual(['probe', 'render', 'render', 'render']);
    expect(reuse.summary().active).toMatchObject({ verified: 1, mismatches: 1 });
    expect(verdict.blocks.active).toMatchObject({
      verdict: 'invalidate',
      sampled: 1,
      identical: 1,
      differing: 0,
      reusedBeforeInvalidate: 1,
    });
    expect(verdict.blocks.active.reason).toMatch(/^verify-output-differs:/);
    expect(warn.mock.calls.flat().join('\n'))
      .toContain('[jobs-seo-reuse-probe] block=active locale=it verdict=invalidate reason=verify-output-differs:');
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2)).toMatchObject({
      inherit: false,
      reason: 'probe-invalidate:it:active',
    });
  });

  it('keeps the inherit verdict when every verified page matches', async () => {
    const allPages = pages(4);
    const rootDir = fixture(allPages);
    enableProbeAndVerify();
    const { reuse, verdict } = await build(
      rootDir,
      allPages,
      (page) => renderV1(page).replace('content="1"', 'content="2"'),
    );
    expect(reuse.summary().active).toMatchObject({ verified: 3, mismatches: 0 });
    expect(verdict.blocks.active).toMatchObject({
      verdict: 'inherit',
      reason: 'sample-identical',
      identical: 1,
      reused: 3,
      reusedBeforeInvalidate: 0,
    });
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2)).toMatchObject({ inherit: true });
  });

  it('invalidates a block that has no probe state because only its sibling kind changed', async () => {
    // `previous-slug-legacy` maps TWO kinds. When only `legacy-slug-bridge`
    // moves, a `previous-slugs-full-content` page reuses without ever entering
    // the probe branch, so the block has no probe state — while the block still
    // counts as changed. Looking the state up instead of creating it would let
    // `probeVerdicts()` synthesize an empty one and answer
    // `inherit`/`no-eligible-pages`: the same fail-open, one level up.
    const allPages = pages(3);
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-seo-reuse-probe-'));
    roots.push(rootDir);
    const manifest = new IncrementalManifest('it');
    for (const page of allPages) manifest.register(page.path, 'previous-slugs-full-content', page.input);
    manifest.setJobsSeoEmitterFingerprint(V1);
    manifest.write(rootDir, path.join(rootDir, '.cache', 'incremental-manifest-prev'));
    for (const page of allPages) {
      const file = htmlReuseCachePath(
        rootDir,
        'it',
        page.path,
        null,
        'previous-slugs-full-content',
        computeInputHash(page.input, 'previous-slugs-full-content'),
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, renderV1(page), 'utf8');
    }
    enableProbeAndVerify();
    const current = { ...V1, 'legacy-slug-bridge': 'legacy-slug-bridge:v2' };
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reuse = (await createJobsSeoHtmlReuse(rootDir, ['it'], current))!;
    const first = reuse.lookup(
      'it',
      allPages[0].path,
      'previous-slugs-full-content',
      allPages[0].input,
      'previous-slug-legacy',
    );
    // The page reuses on its own unchanged fingerprint: no probe involved.
    expect(first.hit).toBe(true);
    expect(first.probe).toBeNull();
    expect(first.verify).toBe(true);
    reuse.finish(first, renderV1(allPages[0]).replace('<h1>', '<h1 class="v2">'));
    reuse.logSummary();
    const verdict = JSON.parse(fs.readFileSync(jobsSeoReuseProbePath(rootDir, 'it'), 'utf8'));
    expect(verdict.blocks['previous-slug-legacy'].verdict).toBe('invalidate');
    expect(verdict.blocks['previous-slug-legacy'].reason).toMatch(/^verify-output-differs:/);
    expect(verdict.blocks['previous-slug-legacy'].eligible).toBe(0);
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, current)).toMatchObject({
      inherit: false,
      reason: 'probe-invalidate:it:previous-slug-legacy',
    });
  });

  it('keeps the first reason and the first exposure on repeated verify mismatches', async () => {
    const allPages = pages(6);
    const rootDir = fixture(allPages);
    enableProbeAndVerify();
    const { verdict } = await build(
      rootDir,
      allPages,
      (page) => (page.path === allPages[0].path
        ? renderV1(page)
        : renderV1(page).replace('<h1>', '<h1 class="v2">')),
    );
    // `invalidateProbe` returns early once the state is already `invalidate`,
    // so a second mismatch cannot overwrite the reason nor inflate the
    // exposure counter that the verdict file carries.
    expect(verdict.blocks.active).toMatchObject({ verdict: 'invalidate', reusedBeforeInvalidate: 1 });
    expect(verdict.blocks.active.reason).toMatch(/^verify-output-differs:/);
  });

  it('stays a silent no-op on a verify mismatch when the probe is off', async () => {
    const allPages = pages(2);
    const rootDir = fixture(allPages);
    process.env.JOBS_SEO_REUSE = '1';
    delete process.env.JOBS_SEO_REUSE_PROBE;
    process.env.JOBS_SEO_REUSE_VERIFY = '1';
    process.env.JOBS_SEO_REUSE_VERIFY_SAMPLE = '1';
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Unchanged fingerprints: the reuse hit here never depended on the probe.
    const reuse = (await createJobsSeoHtmlReuse(rootDir, ['it'], V1))!;
    for (const page of allPages) {
      const candidate = reuse.lookup('it', page.path, 'active-job', page.input, 'active');
      expect(candidate.hit).toBe(true);
      expect(candidate.verify).toBe(true);
      reuse.finish(candidate, renderV1(page).replace('<h1>', '<h1 class="v2">'));
    }
    reuse.logSummary();
    expect(reuse.summary().active).toMatchObject({ verified: 2, mismatches: 2 });
    expect(fs.existsSync(jobsSeoReuseProbePath(rootDir, 'it'))).toBe(false);
    expect(warn.mock.calls.flat().join('\n')).not.toContain('[jobs-seo-reuse-probe]');
  });
});

describe('the verdict sidecar belongs to one build only', () => {
  it('discards a verdict restored from another build before anyone reads it', async () => {
    const allPages = pages(3);
    const rootDir = fixture(allPages);
    const restored = jobsSeoReuseProbePath(rootDir, 'it');
    fs.mkdirSync(path.dirname(restored), { recursive: true });
    // A cache restore can carry the verdict of the PREVIOUS build, with the
    // same fingerprint pair: it must not answer for this build's probe.
    fs.writeFileSync(restored, JSON.stringify({
      version: 2,
      buildId: 'another-build',
      locale: 'it',
      previousFingerprint: V1,
      currentFingerprint: V2,
      blocks: { active: { verdict: 'inherit' } },
    }));
    process.env.JOBS_SEO_REUSE_PROBE = '1';
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2)).toMatchObject({
      inherit: false,
      reason: 'probe-verdict-foreign-build:it',
    });
    enableProbe({ min: 1, max: 1 });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await createJobsSeoHtmlReuse(rootDir, ['it'], V2);
    expect(fs.existsSync(restored)).toBe(false);
  });

  it('leaves no verdict behind when the write fails', async () => {
    const allPages = pages(3);
    const rootDir = fixture(allPages);
    enableProbe({ min: 1, max: 1 });
    const stale = jobsSeoReuseProbePath(rootDir, 'it');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reuse = (await createJobsSeoHtmlReuse(rootDir, ['it'], V2))!;
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, JSON.stringify({ version: 2, buildId: 'another-build' }));
    const realWrite = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (String(file).includes('probe-it.json')) throw new Error('disk full');
      return (realWrite as (...args: unknown[]) => void)(file, ...rest);
    }) as typeof fs.writeFileSync);
    reuse.logSummary();
    vi.mocked(fs.writeFileSync).mockRestore();
    expect(fs.existsSync(stale)).toBe(false);
    expect(warn.mock.calls.flat().join('\n')).toContain('verdict=discarded');
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2).inherit).toBe(false);
  });

  it('exposes the discard helper for callers that skip the reuse object', () => {
    const rootDir = fixture(pages(1));
    const file = jobsSeoReuseProbePath(rootDir, 'it');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
    discardJobsSeoReuseProbeVerdicts(rootDir, ['it']);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('probe sizing and strata', () => {
  it('clamps the per-block target between min and max', () => {
    const config = { ...JOBS_SEO_REUSE_PROBE_DEFAULTS };
    expect(jobsSeoReuseProbeTarget(0, config)).toBe(0);
    expect(jobsSeoReuseProbeTarget(150, config)).toBe(150);
    expect(jobsSeoReuseProbeTarget(2650, config)).toBe(200);
    expect(jobsSeoReuseProbeTarget(33000, config)).toBe(495);
    expect(jobsSeoReuseProbeTarget(364000, config)).toBe(5000);
  });

  it('separates optional template branches into distinct strata', () => {
    const input = { jobId: 'a', relatedJobs: [], slug: 'a', action: 'full' };
    const plain = jobsSeoProbeStratum('active-job', 'it', input, jobsSeoProbeShapeHints({ location: 'Lugano' }));
    const salary = jobsSeoProbeStratum('active-job', 'it', input, jobsSeoProbeShapeHints({ location: 'Lugano', salaryMin: 1 }));
    const multi = jobsSeoProbeStratum('active-job', 'it', input, jobsSeoProbeShapeHints({ location: 'Lugano, Mendrisio' }));
    const related = jobsSeoProbeStratum('active-job', 'it', { ...input, relatedJobs: [{}, {}, {}, {}] }, null);
    const thin = jobsSeoProbeStratum('active-job', 'it', { ...input, action: 'thin' }, null);
    expect(new Set([plain, salary, multi, related, thin]).size).toBe(5);
    // Per-page identity and free text stay presence-only: including them would
    // give every page its own stratum and the probe could never generalize.
    expect(jobsSeoProbeStratum('active-job', 'it', { ...input, jobId: 'b', slug: 'b' }, null))
      .toBe(jobsSeoProbeStratum('active-job', 'it', input, null));
  });

  it('does not create a probe stratum from alias-journal history', () => {
    const current = { location: 'Lugano' };
    const withAliasHistory = {
      ...current,
      previousSlugs: ['old-lugano-role'],
      previousSlugsByLocale: { fr: ['ancien-poste'] },
    };
    expect(jobsSeoProbeShapeHints(withAliasHistory)).toEqual(
      jobsSeoProbeShapeHints(current),
    );
    expect(
      jobsSeoProbeStratum(
        'active-job',
        'fr',
        { jobId: 'same' },
        jobsSeoProbeShapeHints(withAliasHistory),
      ),
    ).toBe(
      jobsSeoProbeStratum(
        'active-job',
        'fr',
        { jobId: 'same' },
        jobsSeoProbeShapeHints(current),
      ),
    );
  });

  it('splits strata on any string nobody enumerated', () => {
    // The dangerous case: a branch selected by a value that is not in any
    // allowlist. The default must be to separate, never to share a verdict.
    const base = { jobId: 'a', slug: 'a', tier: 'full', unknownFutureField: 'alpha' };
    const other = { ...base, tier: 'thin' };
    const future = { ...base, unknownFutureField: 'beta' };
    expect(jobsSeoProbeStratum('active-job', 'it', base, null))
      .not.toBe(jobsSeoProbeStratum('active-job', 'it', other, null));
    expect(jobsSeoProbeStratum('active-job', 'it', base, null))
      .not.toBe(jobsSeoProbeStratum('active-job', 'it', future, null));
    // The same holds for the branch-selecting values read off the job record.
    const withContract = jobsSeoProbeShapeHints({ contract: 'CDI', sector: 'sanita' });
    const withOtherContract = jobsSeoProbeShapeHints({ contract: 'CDD', sector: 'sanita' });
    const withOtherSector = jobsSeoProbeShapeHints({ contract: 'CDI', sector: 'edilizia' });
    expect(jobsSeoProbeStratum('active-job', 'it', base, withContract))
      .not.toBe(jobsSeoProbeStratum('active-job', 'it', base, withOtherContract));
    expect(jobsSeoProbeStratum('active-job', 'it', base, withContract))
      .not.toBe(jobsSeoProbeStratum('active-job', 'it', base, withOtherSector));
  });

  it('never lets a page inherit from a stratum it does not belong to', async () => {
    // Two contract values, identical in the cache; the renderer changes only
    // the CDD branch. The CDI samples must not authorize the CDD pages.
    const allPages = pages(6).map((page, index) => ({
      ...page,
      job: { ...page.job, contract: index >= 3 ? 'CDD' : 'CDI' },
    }));
    const rootDir = fixture(allPages);
    enableProbe({ min: 2, max: 2, perStratum: 1 });
    const { outcomes, verdict } = await build(
      rootDir,
      allPages,
      (page) => (page.job.contract === 'CDD'
        ? renderV1(page).replace('<body>', '<body data-contract="cdd">')
        : renderV1(page)),
    );
    expect(outcomes).toEqual(['probe', 'probe', 'reuse', 'probe', 'render', 'render']);
    expect(verdict.blocks.active).toMatchObject({ verdict: 'invalidate', differing: 1 });
  });
});

describe('JOBS_SEO_REUSE_SKIP_BLOCKS', () => {
  const EXPIRED = { kind: 'expired-soft-landing', block: 'expired-soft-landing' } as const;
  const ACTIVE = { kind: 'active-job', block: 'active' } as const;
  type Target = typeof EXPIRED | typeof ACTIVE;
  const input = { jobId: 'x', locale: 'it', slug: 'x' };
  const pathOf = (target: Target) => `it/${target.block}/x/`;

  /** One deploy: restored cache + previous manifest in, new cache + manifest out. */
  async function deploy(rootDir: string, version: Record<string, string>, body: string) {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reuse = (await createJobsSeoHtmlReuse(rootDir, ['it'], version))!;
    const manifest = new IncrementalManifest('it');
    const written: Record<string, string> = {};
    const hits: Record<string, boolean> = {};
    for (const target of [ACTIVE, EXPIRED]) {
      const candidate = reuse.lookup('it', pathOf(target), target.kind, input, target.block);
      const hit = Boolean(candidate?.hit) && !reuse.shouldRender(candidate);
      const html = hit ? reuse.reusedHtml(candidate, '2') || candidate!.html! : `<html><body>${body}</body></html>`;
      reuse.finish(candidate, html);
      manifest.register(pathOf(target), target.kind, input);
      hits[target.block] = hit;
      written[target.block] = html;
    }
    manifest.setJobsSeoEmitterFingerprint(version);
    reuse.prune('it', manifest);
    const file = manifest.write(rootDir, path.join(rootDir, '.cache', 'incremental-manifest-prev'));
    reuse.logSummary();
    const verdict = process.env.JOBS_SEO_REUSE_PROBE === '1'
      ? JSON.parse(fs.readFileSync(jobsSeoReuseProbePath(rootDir, 'it'), 'utf8')).blocks
      : null;
    reuse.release();
    return { hits, written, verdict, manifest: fs.readFileSync(file, 'utf8') };
  }

  function root() {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-seo-reuse-skip-'));
    roots.push(rootDir);
    process.env.JOBS_SEO_REUSE = '1';
    delete process.env.JOBS_SEO_REUSE_VERIFY;
    delete process.env.JOBS_SEO_REUSE_PROBE;
    delete process.env.JOBS_SEO_REUSE_SKIP_BLOCKS;
    return rootDir;
  }

  it('renders the skipped block, keeps reusing the others and writes the same manifest', async () => {
    const withReuse = root();
    const skipped = root();
    const baseline = [await deploy(withReuse, V1, 'same'), await deploy(withReuse, V1, 'same')];
    process.env.JOBS_SEO_REUSE_SKIP_BLOCKS = 'expired-soft-landing';
    const result = [await deploy(skipped, V1, 'same'), await deploy(skipped, V1, 'same')];

    expect(baseline[1].hits).toEqual({ active: true, 'expired-soft-landing': true });
    expect(result[1].hits).toEqual({ active: true, 'expired-soft-landing': false });
    expect(result.map((run) => run.written)).toEqual(baseline.map((run) => run.written));
    expect(result.map((run) => run.manifest)).toEqual(baseline.map((run) => run.manifest));
    expect(fs.existsSync(htmlReusePackPath(skipped, 'it', 'active'))).toBe(true);
    expect(fs.existsSync(htmlReusePackPath(skipped, 'it', 'expired-soft-landing'))).toBe(false);
  });

  it('never serves HTML older than the pause once the block is turned back on', async () => {
    const rootDir = root();
    await deploy(rootDir, V1, 'before the pause');
    process.env.JOBS_SEO_REUSE_SKIP_BLOCKS = 'expired-soft-landing';
    await deploy(rootDir, V2, 'during the pause');
    expect(fs.existsSync(htmlReusePackIndexPath(rootDir, 'it', 'expired-soft-landing'))).toBe(false);

    process.env.JOBS_SEO_REUSE_SKIP_BLOCKS = 'none';
    const first = await deploy(rootDir, V2, 'during the pause');
    expect(first.hits['expired-soft-landing']).toBe(false);
    expect(first.written['expired-soft-landing']).toContain('during the pause');
    const second = await deploy(rootDir, V2, 'during the pause');
    expect(second.hits['expired-soft-landing']).toBe(true);
    expect(second.written['expired-soft-landing']).toContain('during the pause');
  });

  it('does not vouch for a skipped block when the renderer changed', async () => {
    const rootDir = root();
    process.env.JOBS_SEO_REUSE_SKIP_BLOCKS = 'expired-soft-landing';
    await deploy(rootDir, V1, 'same');
    enableProbe({ min: 1, max: 1 });
    const { verdict } = await deploy(rootDir, V2, 'same');
    expect(verdict.active.verdict).toBe('inherit');
    expect(verdict['expired-soft-landing']).toMatchObject({ verdict: 'invalidate', reason: 'block-skipped' });
    expect(jobsSeoProbeInheritsEmitterChange(rootDir, ['it'], V1, V2)).toEqual({
      inherit: false,
      reason: 'probe-invalidate:it:expired-soft-landing',
    });
  });

  it('parses names, treats unset and "none" as no skip and rejects unknown blocks', () => {
    expect([...parseJobsSeoReuseSkipBlocks(undefined)]).toEqual([]);
    expect([...parseJobsSeoReuseSkipBlocks('none')]).toEqual([]);
    expect([...parseJobsSeoReuseSkipBlocks(' active, expired-soft-landing ')]).toEqual(['active', 'expired-soft-landing']);
    expect(() => parseJobsSeoReuseSkipBlocks('expired')).toThrow(/unknown block "expired"/);
  });

  it('is on in the production build and can be reverted with a repository variable', () => {
    const workflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');
    expect(workflow).toContain(
      "JOBS_SEO_REUSE_SKIP_BLOCKS: ${{ vars.JOBS_SEO_REUSE_SKIP_BLOCKS || 'expired-soft-landing' }}",
    );
  });
});
