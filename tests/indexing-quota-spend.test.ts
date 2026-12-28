// @vitest-environment node
/**
 * Spending the whole Indexing API quota of the day (200 requests):
 *  - the run keeps live-checking candidates until its budget is spent (the
 *    2026-12-17 run sent 12 of 140 because a fixed window of 560 checks was
 *    all landing pages);
 *  - a run may take a share of the unspent quota that grows with the Pacific
 *    day (`--pace-remainder`), so a day with few runs does not close with the
 *    top-up reserve unused;
 *  - the notified representative of a job is a page the build lists in the
 *    sitemaps (isActiveJobLocaleSitemapEligible), never a noindex, not
 *    self-canonical or not-yet-translated page.
 */
import { describe, expect, it } from 'vitest';
import {
  createLedger,
  observeSitemap,
  planSubmissions,
  buildJobGroups,
  recordOutcome,
  urlLocale,
} from '../scripts/lib/indexing-jobs-planner.mjs';
import {
  parseArgs,
  runBudgetFor,
  quotaDayElapsed,
  liveCheckWaves,
  selectLiveChecks,
  runLiveChecks,
  MAX_LIVE_CHECKS_PER_RUN,
  MIN_LIVE_CHECK_WAVE,
  DAILY_BUDGET,
} from '../scripts/submit-google-indexing-jobs.js';
import { inspectPublishedJob, pageCanonicalHref } from '../scripts/lib/indexing-jobs-dataset.mjs';

const S = 'https://frontaliereticino.ch';
const job = (p: string) => `${S}${p}`;

describe('runBudgetFor with --pace-remainder', () => {
  // 2026-12-19 in America/Los_Angeles (UTC-8): 20:00Z = 12:00 PT.
  const at = (utc: string) => new Date(`2026-12-19T${utc}:00Z`);

  it('measures the elapsed part of the Pacific day, not the UTC one', () => {
    expect(quotaDayElapsed(at('08:00'))).toBe(0);
    expect(quotaDayElapsed(at('20:00'))).toBe(0.5);
    expect(quotaDayElapsed(at('07:59'))).toBeCloseTo(1439 / 1440, 5);
  });

  it('holds the top-up reserve until 05:00 in Los Angeles', () => {
    for (const pacing of [[], ['--pace-remainder']]) {
      const args = parseArgs(['--max', '15', '--max-first-run', '140', ...pacing]);
      expect(runBudgetFor(args, 140, at('09:00'))).toBe(0);
      expect(runBudgetFor(args, 140, at('12:59'))).toBe(0);
      expect(runBudgetFor(args, 140, at('13:00'))).toBe(15);
    }
  });

  it('a top-up takes more of the unspent quota the later the Pacific day', () => {
    const args = parseArgs(['--max', '15', '--max-first-run', '140', '--pace-remainder']);
    // 60 requests left (the opening run spent 140).
    expect(runBudgetFor(args, 140, at('13:00'))).toBe(15);
    expect(runBudgetFor(args, 140, at('20:00'))).toBe(30);
    expect(runBudgetFor(args, 140, at('04:00'))).toBe(50);
    expect(runBudgetFor(args, 140, at('07:55'))).toBe(60);
  });

  it('never goes past the quota, and a spent day stays closed', () => {
    const args = parseArgs(['--max', '15', '--pace-remainder']);
    expect(runBudgetFor(args, DAILY_BUDGET - 3, at('07:55'))).toBe(3);
    expect(runBudgetFor(args, DAILY_BUDGET, at('07:55'))).toBe(0);
  });

  it('an explicit --max 0 stays a hard stop, pacing included', () => {
    expect(runBudgetFor(parseArgs(['--max', '0', '--pace-remainder']), 100, at('07:55'))).toBe(0);
  });

  it('without the flag the cap is the fixed one, as before', () => {
    const args = parseArgs(['--max', '15', '--max-first-run', '140']);
    expect(args.paceRemainder).toBe(false);
    expect(runBudgetFor(args, 140, at('07:55'))).toBe(15);
    expect(runBudgetFor(args, 0, at('07:55'))).toBe(140);
  });

  it('the opening run is never paced below its first-run share', () => {
    const args = parseArgs(['--max', '15', '--max-first-run', '140', '--pace-remainder']);
    expect(runBudgetFor(args, 0, at('09:00'))).toBe(140);
    // Opening late in the Pacific day (a delayed cron tick): the paced share of the whole quota can be larger.
    expect(runBudgetFor(args, 0, at('07:00'))).toBe(Math.ceil(DAILY_BUDGET * quotaDayElapsed(at('07:00'))));
  });
});

describe('liveCheckWaves', () => {
  const candidates = (n: number) => Array.from({ length: n }, (_, i) => ({
    url: `${S}/cerca-lavoro-ticino/c-${i}/`, type: 'URL_UPDATED' as const, tier: 'new', source: 'sitemap',
  }));

  /** Consume the waves like main(): count the ok ones as sent until the budget is spent. */
  const spend = async (selected: ReturnType<typeof candidates>, budget: number, isOk: (i: number) => boolean, extra = {}) => {
    let sent = 0;
    let checked = 0;
    const check = async (_t: string, url: string) => (isOk(Number(url.match(/c-(\d+)/)![1])) ? 'ok' : 'not-job');
    for await (const wave of liveCheckWaves(selected, { remaining: () => budget - sent, check, ...extra })) {
      checked += wave.length;
      for (const { verdict } of wave) {
        if (sent >= budget) break;
        if (verdict === 'ok') sent += 1;
      }
    }
    return { sent, checked };
  };

  it('keeps checking past the old fixed window of 4x the budget when the head of the plan is not usable', async () => {
    // 2026-12-17: budget 140, 560 checks, 548 failed. Here the first 1,500 candidates are landing pages.
    const { sent, checked } = await spend(candidates(3000), 140, (i) => i >= 1500);
    expect(sent).toBe(140);
    expect(checked).toBeGreaterThan(1500);
    expect(checked).toBeLessThan(1500 + 140 * 2 + MIN_LIVE_CHECK_WAVE * 4);
  });

  it('stops checking as soon as the budget is spent: no wave past the last send', async () => {
    const { sent, checked } = await spend(candidates(5000), 20, () => true);
    expect(sent).toBe(20);
    expect(checked).toBe(Math.max(MIN_LIVE_CHECK_WAVE, 40));
  });

  it('ends when the candidates run out, sending what it found', async () => {
    const { sent, checked } = await spend(candidates(300), 140, (i) => i % 10 === 0);
    expect(checked).toBe(300);
    expect(sent).toBe(30);
  });

  it('stops at the deadline of the checking phase', async () => {
    let clock = 0;
    const { checked } = await spend(candidates(3000), 140, () => false, { now: () => (clock += 400_000), deadlineMs: 600_000 });
    // started=400k; wave 1 runs (now-started 400k < 600k); wave 2 would start at 1.2M-400k=800k >= 600k.
    expect(checked).toBeLessThan(3000);
    expect(checked).toBeLessThanOrEqual(280 * 2);
  });

  it('a candidate that was never checked is never reported, so it is never recorded', async () => {
    const seen = new Set<string>();
    const check = async (_t: string, url: string) => { seen.add(url); return 'ok'; };
    for await (const wave of liveCheckWaves(candidates(1000), { remaining: () => 10, check })) { void wave; break; }
    expect(seen.size).toBe(MIN_LIVE_CHECK_WAVE);
  });

  it('the per-run bound is on the whole run and caps the GETs of a plan made only of landing pages', () => {
    const plan = candidates(MAX_LIVE_CHECKS_PER_RUN + 500);
    const selected = selectLiveChecks(plan, new Map(), { maxChecks: MAX_LIVE_CHECKS_PER_RUN, maxDatasetChecks: MAX_LIVE_CHECKS_PER_RUN / 2 });
    expect(selected).toHaveLength(MAX_LIVE_CHECKS_PER_RUN);
    expect(MAX_LIVE_CHECKS_PER_RUN).toBeGreaterThan(560);
  });

  it('runLiveChecks still returns results in plan order', async () => {
    const r = await runLiveChecks(candidates(5), { check: async (_t: string, url: string) => url.slice(-3) });
    expect(r.map((x) => x.item.url.slice(-3))).toEqual(r.map((x) => x.verdict));
  });
});

describe('quota after the new tier is exhausted', () => {
  it('uses the last request for an active, never-notified job before a deletion', () => {
    const day0 = '2026-12-01';
    const today = '2026-12-19';
    const active = { loc: job('/cerca-lavoro-ticino/active/'), lastmod: day0 };
    const expired = { loc: job('/cerca-lavoro-ticino/expired/'), lastmod: day0 };
    const changed = { loc: job('/cerca-lavoro-ticino/changed/'), lastmod: day0 };
    const ledger = createLedger(day0);
    observeSitemap(ledger, [active, expired, changed], day0);
    recordOutcome(ledger, { url: changed.loc, type: 'URL_UPDATED' }, 'sent', day0);
    observeSitemap(ledger, [active, { ...changed, lastmod: today }], today);

    const plan = planSubmissions(ledger, { today, max: 2 });
    expect(plan).toEqual([
      { url: changed.loc, type: 'URL_UPDATED', tier: 'updated' },
      { url: active.loc, type: 'URL_UPDATED', tier: 'backlog' },
      { url: expired.loc, type: 'URL_DELETED', tier: 'delete' },
    ]);
  });
});

describe('the representative of a job is a page the build lists', () => {
  const day0 = '2026-12-01';
  const today = '2026-12-19';
  const itUrl = job('/cerca-lavoro-zurigo/chefarzt-zurigo-abc123/');
  const en = job('/en/find-jobs-zurich/chefarzt-zurich-abc123/');
  const de = job('/de/jobs-in-zuerich/chefarzt-zuerich-abc123/');
  const fr = job('/fr/trouver-emploi-zurich/chefarzt-zurich-abc123/');
  const all = [itUrl, en, de, fr].map((loc) => ({ loc, lastmod: '2026-12-19', group: itUrl }));

  const plan = (entries: Array<{ loc: string; lastmod: string | null; group?: string; sourceLang?: string }>, datasetOnly: string[], hide = (_: string) => false) => {
    const l = createLedger(day0);
    observeSitemap(l, entries, today, { datasetOnly: new Set(datasetOnly) });
    const groups = buildJobGroups(entries, new Set(datasetOnly));
    for (const u of Object.keys(l.urls)) if (hide(u)) recordOutcome(l, { url: u, type: 'URL_UPDATED' }, 'not-job', today);
    return planSubmissions(l, { today, max: 50, groups });
  };

  it('marks each URL listed or dataset-only, and nothing when the caller cannot tell', () => {
    expect(buildJobGroups(all, new Set([itUrl])).get(itUrl)?.listed).toBe(false);
    expect(buildJobGroups(all, new Set([itUrl])).get(de)?.listed).toBe(true);
    expect(buildJobGroups(all).get(de)).not.toHaveProperty('listed');
  });

  it('a job waiting for its translation is notified through its listed source page, not the Italian one', () => {
    // #22369: only the German source page is in the sitemap; the dataset knows the four locales.
    const p = plan(all, [itUrl, en, fr]);
    const news = p.filter((x) => x.tier === 'new');
    expect(news.map((x) => x.url)).toEqual([de]);
    // The unlisted siblings are not eligible: not even as backlog.
    expect(p.map((x) => x.url)).toEqual([de]);
  });

  const germanSource = all.map((entry) => ({ ...entry, sourceLang: 'de' }));

  it('uses the source-language representative when that URL is listed', () => {
    expect(plan(germanSource, []).find((x) => x.tier === 'new')?.url).toBe(de);
  });

  it('keeps the existing locale order when the source-language URL is unlisted', () => {
    expect(plan(germanSource, [de]).find((x) => x.tier === 'new')?.url).toBe(itUrl);
  });

  it('a fully listed job from a legacy index keeps the usual order: Italian first', () => {
    const p = plan(all, []);
    expect(p.find((x) => x.tier === 'new')?.url).toBe(itUrl);
    expect(p).toHaveLength(4);
  });

  it('when the listed page fails the live check the job is not notified through an unlisted one', () => {
    const p = plan(all, [itUrl, en, fr], (u) => u === de);
    expect(p.filter((x) => x.tier === 'new')).toEqual([]);
    expect(p.map((x) => urlLocale(x.url))).not.toContain('it');
  });

  it('a job no sitemap lists yet (only the dataset knows it) keeps the plain locale order', () => {
    const p = plan(germanSource, [itUrl, en, de, fr]);
    expect(p.find((x) => x.tier === 'new')?.url).toBe(itUrl);
  });

  it('without eligibility information (no `listed`) nothing changes', () => {
    const l = createLedger(day0);
    observeSitemap(l, all, today);
    const p = planSubmissions(l, { today, max: 50, groups: buildJobGroups(all) });
    expect(p.find((x) => x.tier === 'new')?.url).toBe(itUrl);
    expect(p).toHaveLength(4);
  });
});

describe('the page to notify is self-canonical', () => {
  const url = job('/cerca-lavoro-ticino/cuoco-lugano-abc123/');
  const page = (head: string, id = 'company-abc123') => `<!doctype html><html><head>${head}
<script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Cuoco","url":"${url}"}</script>
</head><body><script>window.__JOB_SEED__={"id":"${id}","title":"Cuoco"};</script></body></html>`;

  it('reads the canonical link with or without quotes, in any attribute order', () => {
    expect(pageCanonicalHref(`<link rel=canonical href="${url}">`)).toBe(url);
    expect(pageCanonicalHref(`<link href=${url} rel="canonical">`)).toBe(url);
    expect(pageCanonicalHref(`<link rel=alternate hreflang=de href="${url}">`)).toBeNull();
    expect(pageCanonicalHref('<head></head>')).toBeNull();
    // Other attributes that merely end in `rel`/`href` are not the canonical link.
    expect(pageCanonicalHref(`<link data-rel="canonical" data-href="https://evil.example/"><link rel="canonical" href="${url}">`)).toBe(url);
    expect(pageCanonicalHref(`<link title="x rel=canonical" href="https://evil.example/"><link rel=canonical href="${url}">`)).toBe(url);
    expect(pageCanonicalHref(`<link rel=canonical data-href="https://evil.example/" href=${url}>`)).toBe(url);
    expect(pageCanonicalHref(`<link rel="alternate canonical" href="${url}" />`)).toBe(url);
  });

  it('accepts a self-canonical page, also when the canonical differs only by the trailing slash', () => {
    expect(inspectPublishedJob({ status: 200, url, html: page(`<link rel=canonical href="${url}">`) }).verdict).toBe('ok');
    expect(inspectPublishedJob({ status: 200, url, html: page(`<link rel=canonical href="${url.slice(0, -1)}">`) }).verdict).toBe('ok');
  });

  it('rejects a page whose canonical is another URL', () => {
    const other = job('/cerca-lavoro-ticino/cuoco-lugano-xyz999/');
    expect(inspectPublishedJob({ status: 200, url, html: page(`<link rel=canonical href="${other}">`) }).verdict).toBe('not-job');
  });

  it('a page without any canonical link is not rejected: the JobPosting url already ties it to the URL', () => {
    expect(inspectPublishedJob({ status: 200, url, html: page('') }).verdict).toBe('ok');
  });
});
