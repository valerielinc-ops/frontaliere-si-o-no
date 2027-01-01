/**
 * audit-bfs-depth-rate-gate.test.ts
 *
 * Unit coverage for the rate-based BFS-depth ratchet introduced in PR #1085
 * and the new-shard hard-fail added for issue #1095. The gating decision lives
 * in the pure, exported `evaluateBfsGate` (scripts/audit-bfs-depth.mjs) so it
 * can be exercised without crawling a live dist.
 *
 * The gate is funnel-critical: it is the primary defence against false-fails
 * from organic URL growth (churn category #1077) while still catching a real
 * internal-link regression that buries previously-shallow URLs (orphan from
 * Ahrefs/Googlebot → zero organic traffic). A future edit that weakens it —
 * flipping the AND (`&&`) to OR, dropping `minAbsDelta`, or removing the
 * new-shard hard-fail — MUST break one of these tests.
 *
 * Do NOT relax the asserted thresholds to make a failing build pass
 * (AGENTS.md non-negotiable #1). Fix the gate's root cause instead.
 */
import { describe, expect, it } from 'vitest';
import {
  evaluateBfsGate,
  DEFAULT_BFS_TOL,
  NEW_SHARD_BURIED_RATE_FAIL,
} from '../../scripts/audit-bfs-depth.mjs';

type SitemapRow = { total: number; atDepthGtMax: number; deepest: number };

const evaluate = evaluateBfsGate as (args: {
  perSitemap: Record<string, SitemapRow>;
  baseline: unknown;
  tol?: Record<string, number>;
}) => {
  regressions: Array<{ name: string; prev: number; current: number; curRate?: number; rateCap?: number }>;
  unbaselined: Array<{ name: string; atDepthGtMax: number; ratePct: number }>;
  buriedNewShards: Array<{ name: string; atDepthGtMax: number; total: number; ratePct: number }>;
};

const TOL = DEFAULT_BFS_TOL as { relPct: number; absPp: number; minAbsDelta: number; maxDeltaPp: number };

/** Build a rate-mode baseline (v2) from a per-sitemap snapshot. */
function rateBaseline(perSitemap: Record<string, SitemapRow>): unknown {
  const out: Record<string, { total: number; atDepthGtMax: number; ratePct: number }> = {};
  for (const [name, row] of Object.entries(perSitemap)) {
    out[name] = {
      total: row.total,
      atDepthGtMax: row.atDepthGtMax,
      ratePct: row.total ? Number((row.atDepthGtMax / row.total * 100).toFixed(4)) : 0,
    };
  }
  return { version: 2, mode: 'rate', maxDepth: 4, tolerance: TOL, perSitemap: out };
}

const row = (total: number, atDepthGtMax: number, deepest = 6): SitemapRow => ({ total, atDepthGtMax, deepest });

describe('evaluateBfsGate — rate-mode ratchet (#1085)', () => {
  it('(a) flat rate under proportional organic growth → PASS', () => {
    // Baseline: 100 URLs, 5 buried (5%). The shard 4× in size (organic growth)
    // with the SAME 5% buried rate → 20 buried. Absolute count jumps +15 but the
    // RATE is flat, so the gate must NOT fire (this is the #1077 false-fail it
    // was built to stop).
    const baseline = rateBaseline({ 'sitemap-jobs.xml': row(100, 5) });
    const { regressions } = evaluate({
      perSitemap: { 'sitemap-jobs.xml': row(400, 20) },
      baseline,
    });
    expect(regressions).toHaveLength(0);
  });

  it('(b) per-template regression (≈2.4× thin rate) → FAIL', () => {
    // Baseline 5% buried (rateCap = 5 + min(5*.15, 8) + 5 = 10.75%). A real
    // internal-link regression buries 12% on a same-size shard. Rate exceeds the
    // cap AND absolute count grows by more than minAbsDelta (120 > 50+20) →
    // must FAIL.
    const baseline = rateBaseline({ 'sitemap-jobs.xml': row(1000, 50) });
    const { regressions } = evaluate({
      perSitemap: { 'sitemap-jobs.xml': row(1000, 120) },
      baseline,
    });
    expect(regressions).toHaveLength(1);
    expect(regressions[0].name).toBe('sitemap-jobs.xml');
    expect(regressions[0].current).toBe(120);
  });

  it('(c) absolute noise (+ a few offenders, rate ~unchanged) → PASS', () => {
    // Baseline 5% buried on 1000 URLs. +minAbsDelta worth of absolute noise but
    // the rate barely moves (stays within tolerance) → the absolute-delta arm of
    // the AND-condition is not enough on its own; gate must NOT fire.
    const baseline = rateBaseline({ 'sitemap-jobs.xml': row(1000, 50) });
    const { regressions } = evaluate({
      perSitemap: { 'sitemap-jobs.xml': row(1000, 52) },
      baseline,
    });
    expect(regressions).toHaveLength(0);
  });

  it('AND-condition guard: a rate spike with a sub-minAbsDelta count bump does NOT fail', () => {
    // Tiny shard: rate doubles (high relative) but only +3 absolute offenders,
    // below minAbsDelta. The `&&` (not `||`) means BOTH arms must trip. If a
    // future edit flips `&&`→`||`, this rate-only spike would wrongly FAIL and
    // break this test.
    const baseline = rateBaseline({ 'sitemap-tiny.xml': row(40, 2) });
    const { regressions } = evaluate({
      perSitemap: { 'sitemap-tiny.xml': row(40, 5) },
      baseline,
    });
    expect(regressions).toHaveLength(0);
  });

  it('minAbsDelta guard: rate clearly over cap but count delta == minAbsDelta does NOT fail', () => {
    // Baseline 1/100 = 1% (rateCap = 1 + min(1*.15, 8) + 5 = 6.15%). New rate
    // jumps to 21% (clearly over cap → the RATE arm of the AND trips), but the
    // count grows by exactly minAbsDelta (not strictly more) so the COUNT arm
    // does NOT. The `> baseOff + minAbsDelta` guard keeps it green. If a future
    // edit drops that arm, this rate spike would wrongly FAIL and break the test.
    const baseline = rateBaseline({ 'sitemap-jobs.xml': row(100, 1) });
    const atExactlyDelta = 1 + TOL.minAbsDelta; // count delta == minAbsDelta (21)
    const { regressions } = evaluate({
      perSitemap: { 'sitemap-jobs.xml': row(100, atExactlyDelta) },
      baseline,
    });
    expect(regressions).toHaveLength(0);
  });

  it('legacy absolute-count baseline (v1) fails on any growth', () => {
    // mode/version absent → isRate false → any atDepthGtMax > prev fails.
    const baseline = { maxDepth: 4, perSitemap: { 'sitemap-jobs.xml': { atDepthGtMax: 5, total: 100 } } };
    const { regressions } = evaluate({
      perSitemap: { 'sitemap-jobs.xml': row(400, 6) },
      baseline,
    });
    expect(regressions).toHaveLength(1);
  });
});

describe('evaluateBfsGate — new non-baseline shard (#1095 item 2)', () => {
  it('100% buried new tier over minAbsDelta URLs → hard-fail (buriedNewShards)', () => {
    const baseline = rateBaseline({ 'sitemap-jobs.xml': row(100, 0) });
    const buriedCount = NEW_SHARD_BURIED_RATE_FAIL; // ≥ minAbsDelta and 100% buried
    const { buriedNewShards, unbaselined, regressions } = evaluate({
      perSitemap: { 'sitemap-new-tier.xml': row(buriedCount, buriedCount) },
      baseline,
    });
    expect(regressions).toHaveLength(0);
    expect(unbaselined.map((u) => u.name)).toContain('sitemap-new-tier.xml');
    expect(buriedNewShards).toHaveLength(1);
    expect(buriedNewShards[0].name).toBe('sitemap-new-tier.xml');
    expect(buriedNewShards[0].ratePct).toBe(100);
  });

  it('small new tier (< minAbsDelta buried URLs) only WARNs, never hard-fails', () => {
    // A legit new tier with a shallow hub path may have a handful of deep URLs;
    // we must NOT false-fail it. Below minAbsDelta → warning only.
    const baseline = rateBaseline({ 'sitemap-jobs.xml': row(100, 0) });
    const tiny = TOL.minAbsDelta - 1;
    const { buriedNewShards, unbaselined } = evaluate({
      perSitemap: { 'sitemap-small-tier.xml': row(tiny, tiny) },
      baseline,
    });
    expect(buriedNewShards).toHaveLength(0);
    expect(unbaselined.map((u) => u.name)).toContain('sitemap-small-tier.xml');
  });

  it('partly-buried new tier below the rate threshold only WARNs, never hard-fails', () => {
    // Large new shard but only ~50% buried (below NEW_SHARD_BURIED_RATE_FAIL).
    // Not "an entire tier below crawl depth" → warning, not a hard-fail.
    const baseline = rateBaseline({ 'sitemap-jobs.xml': row(100, 0) });
    const { buriedNewShards, unbaselined } = evaluate({
      perSitemap: { 'sitemap-half.xml': row(200, 100) },
      baseline,
    });
    expect(buriedNewShards).toHaveLength(0);
    expect(unbaselined.find((u) => u.name === 'sitemap-half.xml')?.ratePct).toBe(50);
  });

  it('fully-reachable new tier produces no warning and no hard-fail', () => {
    const baseline = rateBaseline({ 'sitemap-jobs.xml': row(100, 0) });
    const { buriedNewShards, unbaselined } = evaluate({
      perSitemap: { 'sitemap-clean.xml': row(500, 0) },
      baseline,
    });
    expect(buriedNewShards).toHaveLength(0);
    expect(unbaselined).toHaveLength(0);
  });
});

/**
 * Registration of an already-live warning shard (#5414, run 31259344953).
 *
 * `sitemap-health-facilities.xml` shipped 388/436 URLs (88.9908%) below crawl
 * depth as an UNBASELINED shard: every run warned, and the first organic
 * worsening past 90% would have tripped the new-shard hard-fail on a tier
 * that is not new at all. Registering the measured floor moves it under the
 * rate-ratchet. The gate must hold in BOTH directions around that move:
 * registered-and-flat is green; a real worsening past cap+minAbsDelta on a
 * registered shard (shown on sitemap-salary-stats.xml's real numbers,
 * registered in the same batch) is red. The two topics shards stay OUT of the
 * baseline on purpose — the hard-fail is exactly what forbids freezing a
 * 100%-buried tier (#1095), and the last case pins that it still fires.
 */
describe('evaluateBfsGate — registered warning shards (#5414, run 31259344953)', () => {
  const HEALTH = 'sitemap-health-facilities.xml';
  const healthRow: SitemapRow = { total: 436, atDepthGtMax: 388, deepest: 8 };

  it('registered shard at its measured floor → no buriedNewShards, no unbaselined, no regression', () => {
    const baseline = rateBaseline({ [HEALTH]: healthRow });
    const { regressions, unbaselined, buriedNewShards } = evaluate({
      perSitemap: { [HEALTH]: healthRow },
      baseline,
    });
    expect(regressions).toHaveLength(0);
    expect(unbaselined).toHaveLength(0);
    expect(buriedNewShards).toHaveLength(0);
    // The registered floor is the real measured rate, to 4 decimals — the
    // exact value data/bfs-depth-baseline.json carries.
    expect((baseline as { perSitemap: Record<string, { ratePct: number }> }).perSitemap[HEALTH].ratePct).toBe(88.9908);
  });

  it('the same shard UNregistered would sit one worsening away from the 90% hard-fail', () => {
    // What registration protects against: not the current 88.99% (below the
    // NEW_SHARD_BURIED_RATE_FAIL threshold)…
    const baseline = rateBaseline({ 'sitemap-other.xml': row(100, 0) });
    const before = evaluate({ perSitemap: { [HEALTH]: healthRow }, baseline });
    expect(before.buriedNewShards).toHaveLength(0);
    expect(before.unbaselined.find((u) => u.name === HEALTH)?.ratePct).toBe(88.99);
    // …but the first worsening past 90% (393/436 = 90.14%): hard-fail.
    const after = evaluate({
      perSitemap: { [HEALTH]: { total: 436, atDepthGtMax: 393, deepest: 8 } },
      baseline,
    });
    expect(after.buriedNewShards).toHaveLength(1);
    expect(after.buriedNewShards[0].name).toBe(HEALTH);
  });

  it('registered shard worsening past cap + minAbsDelta → regression (real salary-stats floor)', () => {
    // sitemap-salary-stats.xml registered at 12/96 = 12.5%. rateCap =
    // 12.5 + min(12.5*0.15, 8) + 5 = 19.375%. A real internal-link regression
    // burying 60/96 (62.5%) with +48 offenders (> minAbsDelta 20) must FAIL.
    // (health-facilities cannot demonstrate THIS arm: at a 88.9908% floor the
    // computed cap lands above 100%, so the rate comparison can never fire.
    // That saturation used to make such a shard immune; it is now covered by
    // the count-only arm — see the two cap-saturation tests below.)
    const baseline = rateBaseline({ 'sitemap-salary-stats.xml': row(96, 12, 4) });
    const { regressions } = evaluate({
      perSitemap: { 'sitemap-salary-stats.xml': row(96, 60, 6) },
      baseline,
    });
    expect(regressions).toHaveLength(1);
    expect(regressions[0].name).toBe('sitemap-salary-stats.xml');
    expect(regressions[0].prev).toBe(12);
    expect(regressions[0].current).toBe(60);
  });

  it('registered shard within tolerance does NOT regress (salary-stats, +minAbsDelta-1 at flat-ish rate)', () => {
    // Same registered floor, small worsening: 12 → 18 offenders (rate 18.75%,
    // under the 19.375% cap) — the ratchet must stay green so the registration
    // is a floor, not a tripwire.
    const baseline = rateBaseline({ 'sitemap-salary-stats.xml': row(96, 12, 4) });
    const { regressions } = evaluate({
      perSitemap: { 'sitemap-salary-stats.xml': row(96, 18, 4) },
      baseline,
    });
    expect(regressions).toHaveLength(0);
  });

  it('cap-saturated floor: a real worsening still FAILS via the count arm (health-facilities)', () => {
    // At an 88.9908% floor the cap computes to 101.99% — above any achievable
    // rate — so the rate arm alone would let this shard bury EVERY remaining
    // URL and stay green. Measured on 4 real shards (comuni-frontiera 95%,
    // weather / weather-alerts 88.89%, health-facilities 88.99%). When the cap
    // saturates the gate falls back to the absolute count, which is the signal
    // that still means something at that rate: 388 → 436 buried (+48) fails.
    const baseline = rateBaseline({ [HEALTH]: healthRow });
    const { regressions } = evaluate({
      perSitemap: { [HEALTH]: { total: 436, atDepthGtMax: 436, deepest: 9 } },
      baseline,
    });
    expect(regressions).toHaveLength(1);
    expect(regressions[0].name).toBe(HEALTH);
    expect(regressions[0].current).toBe(436);
  });

  it('cap-saturated floor: growth under the noise floor still PASSES (no new organic red)', () => {
    // The count floor stays in AND, so the fallback cannot turn ordinary churn
    // into a failing build: +19 (< minAbsDelta 20) must stay green. This is
    // what keeps the four already-saturated shards from going red on the very
    // next run — measured deltas there are 0, 0, -8, -8.
    const baseline = rateBaseline({ [HEALTH]: healthRow });
    const { regressions } = evaluate({
      perSitemap: { [HEALTH]: { total: 436, atDepthGtMax: 388 + 19, deepest: 8 } },
      baseline,
    });
    expect(regressions).toHaveLength(0);
  });

  it('a topics-like 100%-buried shard NOT in the baseline still hard-fails — registering it is forbidden', () => {
    // sitemap-topics-frontaliere.xml, run 31259344953: 412/412 unreachable.
    // It must stay out of data/bfs-depth-baseline.json (issue #1095, baseline
    // _comment): the fix is internal links from a hub at depth ≤ 3, and this
    // hard-fail is the mechanism that keeps it that way.
    const baseline = rateBaseline({ [HEALTH]: healthRow });
    const { buriedNewShards } = evaluate({
      perSitemap: { 'sitemap-topics-frontaliere.xml': row(412, 412, 0) },
      baseline,
    });
    expect(buriedNewShards).toHaveLength(1);
    expect(buriedNewShards[0].ratePct).toBe(100);
  });
});

it.each([[8, false], [20, true]])('valuta %s URL profonde dopo il calcolo sul grafo', (atDepthGtMax, regressed) => {
  const result = evaluateBfsGate({
    perSitemap: { example: { total: 100, atDepthGtMax, deepest: 5 } },
    baseline: { mode: 'rate', perSitemap: { example: { total: 100, atDepthGtMax: 5, ratePct: 5 } } },
    tol: { relPct: 20, absPp: 1, minAbsDelta: 5, maxDeltaPp: 3 },
    sampleRate: 0.25,
  });
  expect(result.regressions).toHaveLength(regressed ? 1 : 0);
});
