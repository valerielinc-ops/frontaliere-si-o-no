import { evaluateExpression } from './helpers/workflowNeedsSimulator';
import YAML from 'yaml';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  CDN_ORIGIN,
  CDN_PUBLISH_COMPLETE_ID_PATH,
  CDN_PUBLISH_START_ID_PATH,
  PUBLIC_CONFIG_FRESH_URL,
  PUBLIC_CONFIG_URL,
  classifyCdnPublishWindow,
  classifyPublicConfig,
  evaluateRepairPolicy,
  evaluateProbe,
  formatIssueDescription,
  purgeFromReport,
  probeRuntime,
  probePublicConfig,
  rotationFromEnv,
  runtimeFailureFingerprint,
} from '../scripts/runtime-reliability-watch.mjs';
import {
  HOME_PAGE_LOCALES,
  HOME_PAGE_PATH_BY_LOCALE,
  SITE_ORIGIN,
  evaluateHomePageFreshness,
  extractBuildIdFromHtml,
  homePagePurgeUrls,
} from '../scripts/lib/home-page-freshness.mjs';
import { uncoveredAllowListCode } from '../scripts/ci/verify-checkout-profiles.mjs';

function response(body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return body; },
  };
}

function homePageResponse(url: string, buildId: string) {
  const pathname = new URL(url).pathname;
  const locale = Object.entries(HOME_PAGE_PATH_BY_LOCALE)
    .find(([, path]) => path === pathname)?.[0];
  if (!locale) return null;
  return response(`<html><head><meta name="ft-build-id" content="${buildId}"></head></html>`);
}

const PUBLIC_KEY_FIXTURE = `AIza${'x'.repeat(35)}`;
const publicConfigBody = JSON.stringify({ FIREBASE_API_KEY: PUBLIC_KEY_FIXTURE });

describe('runtime reliability watchdog', () => {
  it('extracts one valid build-id marker and leaves missing or ambiguous HTML unknown', () => {
    expect(extractBuildIdFromHtml('<html><head><meta name="ft-build-id" content="1793621650112"></head></html>')).toBe('1793621650112');
    expect(extractBuildIdFromHtml("<html><head><META content='1793621650112' NAME='ft-build-id'></head></html>")).toBe('1793621650112');
    expect(extractBuildIdFromHtml('<html><head><meta name="ft-build-id" content="old"></head></html>')).toBeNull();
    expect(extractBuildIdFromHtml('<html><head><!-- <meta name="ft-build-id" content="1793621650112"> --></head></html>')).toBeNull();
    expect(extractBuildIdFromHtml('<html><head><script>"<meta name=ft-build-id content=1793621650112>"</script></head></html>')).toBeNull();
    expect(extractBuildIdFromHtml('<html><head><meta name="ft-build-id" content="1793621650112"><meta name="ft-build-id" content="1793621650113"></head></html>')).toBeNull();
    expect(extractBuildIdFromHtml('<html><head><meta name="robots" content="index"></head></html>')).toBeNull();
    expect(extractBuildIdFromHtml('<html><head><div data-template=\'<meta name="ft-build-id" content="1793621650112">\'>'
      + '</div><meta name="ft-build-id" content="1793621650113"></head></html>')).toBe('1793621650113');
  });

  it('purges only home pages whose HTML build-id differs from the fresh site marker', () => {
    const expected = '1793621650112';
    const observations = HOME_PAGE_LOCALES.map((locale) => ({
      locale,
      url: new URL(HOME_PAGE_PATH_BY_LOCALE[locale], SITE_ORIGIN).href,
      status: 200,
      ok: true,
      body: `<html><head><meta name="ft-build-id" content="${locale === 'it' ? '1793363671250' : expected}"></head></html>`,
    }));
    const result = evaluateHomePageFreshness(expected, observations);
    expect(result.ok).toBe(false);
    expect(result.pages.map(({ locale, state }) => [locale, state])).toEqual([
      ['it', 'stale'], ['en', 'healthy'], ['de', 'healthy'], ['fr', 'healthy'],
    ]);
    expect(result.purgeUrls).toEqual(homePagePurgeUrls(['it']));

    const probe = evaluateProbe({
      siteCached: { body: expected, status: 200, ok: true },
      siteFresh: { body: expected, status: 200, ok: true },
      cdnMarker: { body: expected, status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
      }],
      homePageObservations: observations,
      publicConfig: { ok: true },
    });
    expect(probe.purgeUrls).toEqual(homePagePurgeUrls(['it']));
    expect(evaluateRepairPolicy({ probe }).action).toBe('purge');

    const unknown = evaluateHomePageFreshness(expected, observations.map((page) => ({ ...page, body: '<html><head></head></html>' })));
    expect(unknown.ok).toBe(false);
    expect(unknown.purgeUrls).toEqual([]);
    const wrongOrigin = evaluateHomePageFreshness(expected, observations.map((page) => ({ ...page, url: 'https://example.com/' })));
    expect(wrongOrigin.pages.every((page) => page.state === 'unavailable')).toBe(true);
    expect(wrongOrigin.purgeUrls).toEqual([]);
  });

  it('names only exact home cache URLs, including locale paths with and without trailing slash', () => {
    expect(homePagePurgeUrls()).toEqual([
      'https://frontaliereticino.ch/',
      'https://frontaliereticino.ch/en',
      'https://origin-en.frontaliereticino.ch/en',
      'https://frontaliereticino.ch/en/',
      'https://origin-en.frontaliereticino.ch/en/',
      'https://frontaliereticino.ch/de',
      'https://origin-de.frontaliereticino.ch/de',
      'https://frontaliereticino.ch/de/',
      'https://origin-de.frontaliereticino.ch/de/',
      'https://frontaliereticino.ch/fr',
      'https://origin-fr.frontaliereticino.ch/fr',
      'https://frontaliereticino.ch/fr/',
      'https://origin-fr.frontaliereticino.ch/fr/',
    ]);
    expect(homePagePurgeUrls(['it'])).toEqual(['https://frontaliereticino.ch/']);
  });

  it('defers while the CDN origin is being mutated and fails closed when the window stalls', () => {
    const now = Date.parse('2026-10-18T20:10:00Z');
    const start = String(now - 10 * 60_000);
    const previous = String(now - 60 * 60_000);
    expect(classifyCdnPublishWindow({
      startMarker: { ok: true, status: 200, body: start },
      completeMarker: { ok: true, status: 200, body: previous },
      nowMs: now,
    })).toMatchObject({ state: 'in_progress', startId: start, completeId: previous });
    expect(classifyCdnPublishWindow({
      startMarker: { ok: true, status: 200, body: String(now - 51 * 60_000) },
      completeMarker: { ok: true, status: 200, body: previous },
      nowMs: now,
    })).toMatchObject({ state: 'stalled' });

    const deferred = evaluateProbe({
      siteCached: { body: '1792310390925', status: 200, ok: true },
      siteFresh: { body: '1792310390925', status: 200, ok: true },
      cdnMarker: { body: '1792326278647', status: 200, ok: true },
      assets: [],
      cdnPublish: { state: 'in_progress', startId: start, completeId: previous },
      deferReason: 'cdn_publish_in_progress',
    });
    expect(deferred).toMatchObject({ ok: false, deferred: true, purgeUrls: [] });
    expect(evaluateRepairPolicy({ probe: deferred })).toMatchObject({
      action: 'defer',
      reason: 'cdn_publish_in_progress',
    });
  });

  it('keeps stall age based on the timestamp prefix of a nonce-bearing publish token', () => {
    const now = Date.parse('2026-10-18T20:10:00Z');
    const start = `${now - 10 * 60_000}18446744073709551615`;
    const previous = String(now - 60 * 60_000);
    expect(classifyCdnPublishWindow({
      startMarker: { ok: true, status: 200, body: start },
      completeMarker: { ok: true, status: 200, body: previous },
      nowMs: now,
    })).toMatchObject({ state: 'in_progress', startId: start, completeId: previous, ageMs: 10 * 60_000 });
    expect(classifyCdnPublishWindow({
      startMarker: { ok: true, status: 200, body: `${now - 51 * 60_000}18446744073709551615` },
      completeMarker: { ok: true, status: 200, body: previous },
      nowMs: now,
    })).toMatchObject({ state: 'stalled' });
  });

  it('orders fixed-width random publish tokens by their timestamp prefix', () => {
    const now = 1760000001000;
    const start = `${1760000000001}${'9'.padStart(20, '0')}`;
    const previous = `${1760000000000}18446744073709551615`;
    expect(classifyCdnPublishWindow({
      startMarker: { ok: true, status: 200, body: start },
      completeMarker: { ok: true, status: 200, body: previous },
      nowMs: now,
    })).toMatchObject({ state: 'in_progress', startId: start, completeId: previous });
  });

  it('orders a newer publish ahead of a prior marker even when the nonce was short', () => {
    const result = classifyCdnPublishWindow({
      startMarker: { ok: true, body: '17600000000019' },
      completeMarker: { ok: true, body: '176000000000018446744073709551615' },
      nowMs: 1760000001000,
    });
    expect(result.state).toBe('in_progress');
  });

  it('does not read or purge mutable assets while a CDN publish is open', async () => {
    const now = Date.parse('2026-10-18T20:10:00Z');
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      const path = new URL(url).pathname;
      if (url.startsWith(PUBLIC_CONFIG_URL) || url.startsWith(PUBLIC_CONFIG_FRESH_URL)) return response(publicConfigBody);
      if (path === CDN_PUBLISH_START_ID_PATH) return response(String(now - 10 * 60_000));
      if (path === CDN_PUBLISH_COMPLETE_ID_PATH) return response(String(now - 60 * 60_000));
      const page = homePageResponse(url, '1792310390925');
      if (page) return page;
      return response(path === '/build-id.txt' ? '1792310390925' : '1792326278647');
    });
    const result = await probeRuntime({
      fetchImpl: fetchImpl as any,
      now: new Date(now),
      assetPaths: ['/assets/App.js'],
      chunkGraph: false,
    });
    expect(result).toMatchObject({ ok: false, deferred: true, cdnPublishState: 'in_progress', purgeUrls: [] });
    expect(calls.some((url) => new URL(url).pathname.startsWith('/assets/'))).toBe(false);
  });

  it('discards stale findings when a CDN publish starts during the graph walk', async () => {
    const now = Date.parse('2026-10-18T20:10:00Z');
    const stable = String(now - 60 * 60_000);
    const started = String(now - 5 * 60_000);
    let startReads = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (url.startsWith(PUBLIC_CONFIG_URL) || url.startsWith(PUBLIC_CONFIG_FRESH_URL)) return response(publicConfigBody);
      if (path === CDN_PUBLISH_START_ID_PATH) {
        startReads += 1;
        return response(startReads === 1 ? stable : started);
      }
      if (path === CDN_PUBLISH_COMPLETE_ID_PATH) return response(stable);
      if (path === '/assets/App.js') return response(url.includes('ft_reliability=') ? 'new' : 'old');
      const page = homePageResponse(url, '1792310390925');
      if (page) return page;
      return response(path === '/build-id.txt' ? '1792310390925' : '1792326278647');
    });
    const result = await probeRuntime({
      fetchImpl: fetchImpl as any,
      now: new Date(now),
      assetPaths: ['/assets/App.js'],
      chunkGraph: false,
    });
    expect(result).toMatchObject({
      ok: false,
      deferred: true,
      deferReason: 'cdn_publish_changed_during_probe',
      purgeUrls: [],
    });
  });

  it('revalidates publish markers immediately before purge and defers when the start token changes', async () => {
    const now = Date.parse('2026-10-18T20:10:00Z');
    const stable = String(now - 60 * 60_000);
    const started = String(now - 5 * 60_000);
    const purgeImpl = vi.fn();
    const fetchImpl = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === CDN_PUBLISH_START_ID_PATH) return response(started);
      if (path === CDN_PUBLISH_COMPLETE_ID_PATH) return response(stable);
      return response('1792326278647');
    });
    const guarded = await purgeFromReport({
      ok: false,
      deferred: false,
      cdnBuildId: '1792326278647',
      cdnPublishState: 'stable',
      cdnPublishStartId: stable,
      cdnPublishCompleteId: stable,
      purgeUrls: [`${CDN_ORIGIN}/assets/App.js`],
      reasons: ['/assets/App.js: stale'],
    }, {
      fetchImpl: fetchImpl as any,
      now: new Date(now),
      purgeImpl,
    });

    expect(purgeImpl).not.toHaveBeenCalled();
    expect(guarded).toMatchObject({
      deferred: true,
      report: {
        deferred: true,
        deferReason: 'cdn_publish_changed_before_purge',
        cdnPublishState: 'in_progress',
        purgeUrls: [],
        repair: { action: 'defer' },
      },
    });
  });

  it('dispatches the exact purge only when the generation and publish window are unchanged', async () => {
    const stable = '1792320000000';
    const purgeUrls = [`${CDN_ORIGIN}/assets/App.js`];
    const outcome = { purged: 1, batches: 1, failed: [] };
    const purgeImpl = vi.fn(() => outcome);
    const fetchImpl = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === CDN_PUBLISH_START_ID_PATH || path === CDN_PUBLISH_COMPLETE_ID_PATH) {
        return response(stable);
      }
      return response('1792326278647');
    });
    const guarded = await purgeFromReport({
      cdnBuildId: '1792326278647',
      cdnPublishState: 'stable',
      cdnPublishStartId: stable,
      cdnPublishCompleteId: stable,
      purgeUrls,
    }, {
      fetchImpl: fetchImpl as any,
      now: new Date(Number(stable) + 60_000),
      purgeImpl,
    });

    expect(purgeImpl).toHaveBeenCalledOnce();
    expect(purgeImpl).toHaveBeenCalledWith(purgeUrls);
    expect(guarded).toMatchObject({ deferred: false, outcome });
  });

  it('allows a coherent marker pair when every critical asset is fresh', () => {
    const result = evaluateProbe({
      siteCached: { body: '1789306155656', status: 200, ok: true, bytes: 13, hash: 'site' },
      siteFresh: { body: '1789306155656', status: 200, ok: true, bytes: 13, hash: 'site' },
      cdnMarker: { body: '1789306155656', status: 200, ok: true, bytes: 13, hash: 'cdn' },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
      }],
    });
    expect(result).toMatchObject({ ok: true, markerState: 'coherent', purgeUrls: [] });
  });

  it('returns only stale CDN asset URLs for a targeted repair', () => {
    const result = evaluateProbe({
      siteCached: { body: '1789306155656', status: 200, ok: true },
      siteFresh: { body: '1789306155656', status: 200, ok: true },
      cdnMarker: { body: '1789306155656', status: 200, ok: true },
      assets: [
        {
          path: '/assets/App.js',
          cached: { status: 200, ok: true, bytes: 3, hash: 'old' },
          fresh: { status: 200, ok: true, bytes: 3, hash: 'new' },
        },
        {
          path: '/assets/index.css',
          cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
          fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
        },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.purgeUrls).toEqual([`${CDN_ORIGIN}/assets/App.js`]);
  });

  it('deduplicates the same divergence during the repair cooldown', () => {
    const probe = evaluateProbe({
      siteCached: { body: '1789306155656', status: 200, ok: true },
      siteFresh: { body: '1789306155656', status: 200, ok: true },
      cdnMarker: { body: '1789306155656', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'old' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'new' },
      }],
    });
    const at = Date.parse('2026-09-13T00:00:00Z');
    const policy = evaluateRepairPolicy({
      probe,
      previousState: { fingerprint: probe.fingerprint, lastActionAt: new Date(at - 60_000).toISOString() },
      nowMs: at,
    });
    expect(policy).toMatchObject({ action: 'skip_duplicate_purge', circuit: 'open' });
    expect(runtimeFailureFingerprint(probe)).toBe(probe.fingerprint);
  });

  it('does not call an authorized rollout marker blocked when no purge is needed', () => {
    const probe = evaluateProbe({
      siteCached: { body: '1789724819997', status: 200, ok: true },
      siteFresh: { body: '1789724819997', status: 200, ok: true },
      cdnMarker: { body: '1789734217605', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
      }],
    });
    expect(probe.markerState).toBe('rollout_in_progress');
    expect(evaluateRepairPolicy({ probe })).toMatchObject({
      action: 'none',
      reason: 'no_targeted_urls',
    });
  });

  it('riapre il purge dopo il cooldown e blocca un marker che regredisce', () => {
    const stale = evaluateProbe({
      siteCached: { body: '1789306155656', status: 200, ok: true },
      siteFresh: { body: '1789306155656', status: 200, ok: true },
      cdnMarker: { body: '1789306155656', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'old' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'new' },
      }],
    });
    const at = Date.parse('2026-09-13T00:00:00Z');
    expect(evaluateRepairPolicy({
      probe: stale,
      previousState: { fingerprint: stale.fingerprint, lastActionAt: new Date(at - 16 * 60_000).toISOString() },
      nowMs: at,
    }).action).toBe('purge');
    const mismatch = evaluateProbe({
      siteCached: { body: '1789306155656', status: 200, ok: true },
      siteFresh: { body: '1789306155657', status: 200, ok: true },
      cdnMarker: { body: '1789306155656', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'old' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'new' },
      }],
    });
    // Apex ahead of the CDN: R2 may hold an older generation than the live
    // HTML wants, so refilling the edge from it is not a repair.
    expect(mismatch.markerState).toBe('marker_regression');
    expect(evaluateRepairPolicy({ probe: mismatch }).action).toBe('blocked_marker');
    // Same verdict without any purge candidate.
    const mismatchHealthy = evaluateProbe({
      siteCached: { body: '1789306155656', status: 200, ok: true },
      siteFresh: { body: '1789306155657', status: 200, ok: true },
      cdnMarker: { body: '1789306155656', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
      }],
    });
    expect(evaluateRepairPolicy({ probe: mismatchHealthy }).action).toBe('blocked_marker');
  });

  it('fails closed without purging when the apex is ahead of the CDN', () => {
    const result = evaluateProbe({
      siteCached: { body: '1789306155656', status: 200, ok: true },
      siteFresh: { body: '1789306155657', status: 200, ok: true },
      cdnMarker: { body: '1789306155656', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'old' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'new' },
      }],
    });
    // The apex serves HTML for a generation the CDN never received: the one
    // direction of skew that no rollout can explain.
    expect(result.markerState).toBe('marker_regression');
    expect(result.ok).toBe(false);
    // R2 may be older than what the apex references (e.g. after a rollback):
    // no purge against a generation the markers do not vouch for.
    expect(result.purgeUrls).toEqual([]);
    expect(evaluateRepairPolicy({ probe: result }).action).toBe('blocked_marker');
  });

  // Production only ever shows the opposite direction: the deploy mints the CDN
  // marker in the build leg and the apex marker goes live once deploy-publish
  // has pushed the Pages artifact. Measured on 2026-09-18 across 11 watchdog
  // runs: the apex trailed the CDN by 2.61h–7.03h in all nine red runs, with
  // every critical asset healthy and zero purge candidates — so the old verdict
  // failed on a healthy rollout and offered a repair it had already blocked.
  it('treats an apex that trails the CDN as a rollout, not a degradation', () => {
    const result = evaluateProbe({
      siteCached: { body: '1789724819997', status: 200, ok: true },
      siteFresh: { body: '1789724819997', status: 200, ok: true },
      cdnMarker: { body: '1789734217605', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
      }],
    });
    expect(result.markerState).toBe('rollout_in_progress');
    expect(result.ok).toBe(true);
    expect(result.siteBehindMs).toBe(9_397_608);
    // Every asset matches R2: nothing to purge.
    expect(result.purgeUrls).toEqual([]);
    expect(result.reasons).toContain('apex behind CDN by 2.61h');
  });

  // Run 36096588819 (2026-09-25 04:58Z, rollout in progress) saw exactly this
  // for /assets/index.css and blocked the repair; seven hours later the edge
  // still served the previous object. The deploy had already purged every key
  // it re-uploaded, so R2's generation IS the intended edge state mid-rollout.
  it('keeps a stale 200 asset blocking while the CDN rollout is in progress, and purges it', () => {
    const result = evaluateProbe({
      siteCached: { body: '1700000000000', status: 200, ok: true },
      siteFresh: { body: '1700000000000', status: 200, ok: true },
      cdnMarker: { body: '1700000000001', status: 200, ok: true },
      assets: [{
        path: '/assets/index.css',
        cached: { status: 200, ok: true, bytes: 3, hash: 'old' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'new' },
      }],
    });
    // A differing hash does not prove the cached body is the generation the
    // live HTML wants, so it stays degraded until the verification is clean.
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain('/assets/index.css: stale');
    expect(result.purgeUrls).toEqual([`${CDN_ORIGIN}/assets/index.css`]);
    expect(evaluateRepairPolicy({ probe: result }).action).toBe('purge');
  });

  it('names the skew direction instead of leaning on the sign', () => {
    const regression = evaluateProbe({
      siteCached: { body: '1789734217605', status: 200, ok: true },
      siteFresh: { body: '1789734217605', status: 200, ok: true },
      cdnMarker: { body: '1789724819997', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
      }],
    });
    expect(regression.markerState).toBe('marker_regression');
    // Never "behind by -2.61h": the direction an operator must act on is named.
    expect(regression.reasons).toContain('apex AHEAD of CDN by 2.61h');
    expect(regression.reasons.some((r: string) => r.includes('-'))).toBe(false);
  });

  it('classifies the skew direction exactly beyond 2^53', () => {
    // validBuildId accepts long numeric build ids; these two differ by 1 but are
    // indistinguishable as IEEE-754 doubles, so a Number comparison would call
    // a regression a healthy rollout.
    const result = evaluateProbe({
      siteCached: { body: '10000000000000000002', status: 200, ok: true },
      siteFresh: { body: '10000000000000000002', status: 200, ok: true },
      cdnMarker: { body: '10000000000000000001', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
      }],
    });
    expect(Number('10000000000000000002') === Number('10000000000000000001')).toBe(true);
    expect(result.markerState).toBe('marker_regression');
    expect(result.ok).toBe(false);
  });

  it('never reports health when no asset was observed at all', () => {
    const result = evaluateProbe({
      siteCached: { body: '1789306155656', status: 200, ok: true },
      siteFresh: { body: '1789306155656', status: 200, ok: true },
      cdnMarker: { body: '1789306155656', status: 200, ok: true },
      assets: [],
    });
    expect(result.markerState).toBe('coherent');
    expect(result.ok).toBe(false);
  });

  // A rollout explains a stale edge object; it does not explain an asset that
  // is BROKEN. Without this the final probe would exit green and resolve the
  // reliability issue while a critical bundle 404s for every browser — and
  // since the coherent window is narrow by construction, that would be the
  // watchdog's normal state rather than an edge case.
  it.each([
    ['cached_failure', { status: 404, ok: false, bytes: 0, hash: null }, { status: 200, ok: true, bytes: 3, hash: 'new' }, [`${CDN_ORIGIN}/assets/App.js`]],
    ['fresh_failure', { status: 200, ok: true, bytes: 3, hash: 'old' }, { status: 500, ok: false, bytes: 0, hash: null }, []],
    ['unavailable', { status: 0, ok: false, bytes: 0, hash: null }, { status: 0, ok: false, bytes: 0, hash: null }, []],
  ])('stays degraded mid-rollout when a critical asset is %s', (state, cached, fresh, purgeUrls) => {
    const result = evaluateProbe({
      siteCached: { body: '1789724819997', status: 200, ok: true },
      siteFresh: { body: '1789724819997', status: 200, ok: true },
      cdnMarker: { body: '1789734217605', status: 200, ok: true },
      assets: [{ path: '/assets/App.js', cached, fresh }],
    });
    expect(result.markerState).toBe('rollout_in_progress');
    expect(result.assets[0].state).toBe(state);
    expect(result.ok).toBe(false);
    // Only a cached failure over a live R2 copy is purgeable: purging an edge
    // copy R2 no longer has would turn a working page into a 404.
    expect(result.purgeUrls).toEqual(purgeUrls);
  });

  it('compares cache-busted and stable URLs through the same fetch contract', async () => {
    const calls: string[] = [];
    const homeRequests: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = vi.fn(async (url: string, init: any) => {
      calls.push(url);
      if (url.startsWith(PUBLIC_CONFIG_URL) || url.startsWith(PUBLIC_CONFIG_FRESH_URL)) return response(publicConfigBody);
      const isAsset = url.includes('/assets/');
      const page = homePageResponse(url, '1789306155656');
      if (page) {
        homeRequests.push({ url, headers: init.headers });
        return page;
      }
      return response(isAsset ? 'asset' : '1789306155656');
    });
    const result = await probeRuntime({ fetchImpl: fetchImpl as any, now: new Date('2026-09-13T00:00:00Z'), assetPaths: ['/assets/App.js'], chunkGraph: false });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(16); // five markers + public config pair + four homes + asset pair + three closing markers
    expect(calls.some((url) => url.includes('ft_reliability='))).toBe(true);
    expect(calls.filter((url) => HOME_PAGE_LOCALES.some((locale) => new URL(url).pathname === HOME_PAGE_PATH_BY_LOCALE[locale])))
      .toEqual(HOME_PAGE_LOCALES.map((locale) => new URL(HOME_PAGE_PATH_BY_LOCALE[locale], SITE_ORIGIN).href));
    expect(homeRequests.every(({ url, headers }) =>
      new URL(url).search === ''
      && headers.Accept.startsWith('text/html,')
      && !headers['Cache-Control']
      && !headers.Pragma,
    )).toBe(true);
  });

  describe('public Firebase config', () => {
    it.each([
      ['{}', 'missing_api_key'],
      ['{"FIREBASE_API_KEY":42}', 'missing_api_key'],
      ['{"FIREBASE_API_KEY":"placeholder"}', 'invalid_api_key_format'],
      ['<html>unavailable</html>', 'invalid_json'],
      ['null', 'invalid_payload'],
      ['[]', 'invalid_payload'],
    ])('rejects a successful HTTP response with unusable config: %s', (body, state) => {
      expect(classifyPublicConfig({ status: 200, ok: true, body })).toMatchObject({ state, apiKeyFormatValid: false });
    });

    it('never serializes config values or response error bodies into artifacts or issue text', async () => {
      const fetchImpl = vi.fn(async (url: string) => url.includes('ft_reliability=')
        ? response(JSON.stringify({ FIREBASE_API_KEY: PUBLIC_KEY_FIXTURE, UNRELATED: 'sensitive fixture' }))
        : response('sensitive error response', 403));
      const config = await probePublicConfig({ fetchImpl, nonce: 'probe' });
      expect(config).toEqual({
        ok: false,
        cached: { status: 403, state: 'unavailable', apiKeyPresent: false, apiKeyFormatValid: false },
        fresh: { status: 200, state: 'healthy', apiKeyPresent: true, apiKeyFormatValid: true },
      });
      const serialized = JSON.stringify(config) + formatIssueDescription({ publicConfig: config });
      expect(serialized).not.toContain(PUBLIC_KEY_FIXTURE);
      expect(serialized).not.toContain('sensitive');
      expect(serialized).toContain('HTTP 403');
    });

    it('fails the runtime verdict for empty public config without purging any CDN URL', async () => {
      const fetchImpl = vi.fn(async (url: string) => {
        if (url.startsWith(PUBLIC_CONFIG_URL) || url.startsWith(PUBLIC_CONFIG_FRESH_URL)) return response('{}');
        return response(url.includes('/assets/') ? 'asset' : '1789306155656');
      });
      const result = await probeRuntime({ fetchImpl, assetPaths: ['/assets/App.js'], chunkGraph: false });
      expect(result.ok).toBe(false);
      expect(result.reasons).toContain('public config (cached): missing_api_key, HTTP 200');
      expect(result.purgeUrls).toEqual([]);
      expect(evaluateRepairPolicy({ probe: result }).action).toBe('none');
      expect(runtimeFailureFingerprint({ ...result, publicConfig: null })).not.toBe(result.fingerprint);
    });
  });

  it('dispatches the watchdog after every successful Pages deploy, whatever validate-live says', () => {
    const publishWorkflow = readFileSync(
      new URL('../.github/workflows/deploy-publish.yml', import.meta.url),
      'utf8',
    );
    const job = publishWorkflow.slice(
      publishWorkflow.indexOf('  runtime-watchdog:'),
      publishWorkflow.indexOf('  report-failure:'),
    );
    const watchdogStart = job.indexOf('- name: Dispatch runtime reliability watchdog');
    const cathedralStart = job.indexOf('- name: Dispatch exact published dist to Cathedral SEO gates');
    const watchdogStep = job.slice(watchdogStart, job.indexOf('\n      - name:', watchdogStart + 1));
    const cathedralStep = job.slice(cathedralStart);
    // Evaluated, not only matched: every outcome of every dependency, with and
    // without an origin quarantine. Only the Pages deploy may decide.
    const definition = YAML.parse(publishWorkflow).jobs['runtime-watchdog'];
    const needs: string[] = definition.needs;
    // resolve-publish-plan is listed for its quarantine outputs only.
    expect(needs).toEqual([
      'resolve-publish-plan', 'deploy', 'resolve-nonit-publish', 'validate-dist', 'validate-live', 'publish',
    ]);
    let combinations: Array<Record<string, string>> = [{}];
    for (const need of needs) {
      combinations = combinations.flatMap((entry) => ['success', 'failure', 'skipped', 'cancelled']
        .map((outcome) => ({ ...entry, [need]: outcome })));
    }
    expect(combinations).toHaveLength(4 ** needs.length);
    for (const quarantine of ['', 'true', 'false']) {
      const wrong = combinations.filter((results) => Boolean(evaluateExpression(String(definition.if), {
        result: (name) => results[name]!,
        output: () => quarantine,
        input: () => '',
      })) !== (results.deploy === 'success'));
      expect(wrong).toEqual([]);
    }
    // A step `if` would let a skipped job or a quarantine drop the dispatch.
    const dispatch = definition.steps[0];
    expect(dispatch.name).toBe('Dispatch runtime reliability watchdog');
    expect(dispatch.if).toBeUndefined();
    expect(job).toMatch(/if:\s*>-\s*\n\s*\$\{\{ always\(\)/);
    expect(job).toContain("needs.deploy.result == 'success'");
    // The old gate skipped the watchdog exactly when the live site was broken.
    expect(watchdogStart).toBeGreaterThanOrEqual(0);
    expect(watchdogStep).not.toMatch(/needs\.validate-live\.result\s*==/);
    expect(job).toContain('actions: write  # workflow_dispatch is the explicit chained trigger');
    expect(watchdogStep).toContain('gh workflow run runtime-reliability-watch.yml');
    expect(watchdogStep).toContain('--ref main');
    expect(cathedralStart).toBeGreaterThan(watchdogStart);
    expect(cathedralStep).toContain("needs.validate-live.result == 'success'");
    expect(cathedralStep).toContain('PUBLISHER_RUN_ID: ${{ github.run_id }}');
    expect(cathedralStep).toContain('PUBLISHER_SOURCE_SHA: ${{ inputs.source_sha }}');
  });

  it('replaces the removed zone-wide deploy purge with exact live-validation keys', () => {
    const workflow = readFileSync(
      new URL('../.github/workflows/post-deploy-validate-live.yml', import.meta.url),
      'utf8',
    );
    const start = workflow.indexOf('- name: Purge exact cache entry for the Pages home');
    const end = workflow.indexOf('\n      - name:', start + 1);
    const step = workflow.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(workflow.indexOf('run: node scripts/load-rc-env.mjs')).toBeLessThan(start);
    expect(step).toContain("if: steps.propagation.outcome == 'success'");
    expect(step).toContain('CF_ZONE_ID: 435c32ec15993fe826d2bb5eb62d3d43');
    expect(step).toContain('PAGES_PURGE_URLS: https://frontaliereticino.ch/,https://frontaliereticino.ch/sitemap.xml,https://frontaliereticino.ch/cerca-lavoro-ticino/,https://origin-ticino-it.frontaliereticino.ch/cerca-lavoro-ticino/,https://frontaliereticino.ch/cerca-lavoro-zurigo/,https://origin-zurigo-it.frontaliereticino.ch/cerca-lavoro-zurigo/');
    expect(step).toContain('purge_urls="${PAGES_PURGE_URLS:-}"');
    expect(step).toContain('node scripts/cf-purge-cache.mjs "--files=$purge_urls"');
    expect(step).toContain('CF_API_TOKEN missing');
    expect(step).not.toContain('purge_everything');
  });

  describe('runtime-reliability-watch.yml wiring', () => {
    const workflow = readFileSync(
      new URL('../.github/workflows/runtime-reliability-watch.yml', import.meta.url),
      'utf8',
    );

    it('fires on the build that uploads the CDN, not on the chained publish that never delivered', () => {
      const on = workflow.slice(workflow.indexOf('\non:'), workflow.indexOf('\nconcurrency:'));
      expect(on).toMatch(/workflow_run:\s*\n\s*workflows: \["Deploy to GitHub Pages"\]/);
      expect(on).not.toMatch(/workflows: \["Publish to GitHub Pages/);
      expect(on).toContain('schedule:');
      expect(on).toContain('workflow_dispatch:');
      // Cancelled builds skip the job and must not evict a real pending check.
      expect(workflow).toContain("group: ${{ (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success') && 'runtime-reliability-watch' || format('runtime-reliability-watch-noop-{0}', github.run_id) }}");
      expect(workflow).toMatch(/cancel-in-progress: false/);
      // A failed build may have left R2 half-uploaded: never compare or purge
      // against it on the deploy trigger (schedule/manual still run).
      expect(workflow).not.toContain("conclusion == 'failure'");
      expect(workflow).toMatch(/if: >-\s*\n\s*\$\{\{ github\.event_name != 'workflow_run' \|\|\s*\n\s*github\.event\.workflow_run\.conclusion == 'success' \}\}/);
    });

    it('keeps failed workflow_run triggers green without probing a partial deploy', () => {
      const skipJob = workflow.match(/\n  skip-failed-source:\n([\s\S]*?)(?=\n  [a-z][a-z0-9-]*:\n|$)/u)?.[1] ?? '';
      expect(skipJob).toContain("github.event_name == 'workflow_run'");
      expect(skipJob).toContain("github.event.workflow_run.conclusion != 'success'");
      expect(skipJob).toContain('runs-on: ubuntu-latest');
      expect(skipJob).toContain('- name: Record skipped source run');
      expect(skipJob).toContain('The scheduled and manual watchdog paths remain responsible');
    });

    it('purges from the report file in batches, never via one --files list or purge_everything', () => {
      expect(workflow).toContain('node scripts/runtime-reliability-watch.mjs --purge-from runtime-reliability.json');
      expect(workflow).toContain('node scripts/runtime-reliability-watch.mjs --purge-from runtime-reliability-final.json');
      expect(workflow).toContain("steps.purge.outputs.deferred != 'true'");
      expect(workflow).toContain("if [ \"$purge_deferred\" = 'true' ]");
      expect(workflow).toContain('final_probe_retry');
      expect(workflow).not.toContain('PURGE_URLS');
      expect(workflow).not.toContain('scripts/cf-purge-cache.mjs');
      expect(workflow).not.toContain('CF_PURGE_ZONE_WIDE');
      expect(workflow).toContain('--issue-body runtime-reliability-final.json --first runtime-reliability.json');
      expect(workflow).toContain('--annotate runtime-reliability-final.json');
      expect(workflow).toContain('steps.verify.outputs.deferred');
    });

    it('brackets every mutable R2 payload with an observable publish window', () => {
      const deployPrep = readFileSync(
        new URL('../scripts/lib/deploy-it-pages-prep.sh', import.meta.url),
        'utf8',
      );
      const start = deployPrep.indexOf('"$bkt/cdn-publish-start-id.txt"');
      const assets = deployPrep.indexOf('_r2_sync 420 "$stage/assets"');
      const generation = deployPrep.indexOf('"$bkt/cdn-build-id.txt"');
      const complete = deployPrep.indexOf('"$bkt/cdn-publish-complete-id.txt"');
      expect(start).toBeGreaterThan(-1);
      expect(start).toBeLessThan(assets);
      expect(assets).toBeLessThan(generation);
      expect(generation).toBeLessThan(complete);
      expect(CDN_PUBLISH_START_ID_PATH).toBe('/cdn-publish-start-id.txt');
      expect(CDN_PUBLISH_COMPLETE_ID_PATH).toBe('/cdn-publish-complete-id.txt');
    });

    // The first version of this case compared import paths with the pattern
    // list as strings, so a SYMLINK counted as checked out while its target
    // was not: build-plugins/shared/articleSectionCore.mjs → packages/articles/
    // engine/shared/articleSectionCore.mjs, ERR_MODULE_NOT_FOUND on the first
    // run on main (36128534394). The generic allow-list check follows the links
    // and asks git for the match.
    it('checks out every module the watchdog loads, symlink targets included', () => {
      const block = workflow.slice(workflow.indexOf('sparse-checkout: |'), workflow.indexOf('sparse-checkout-cone-mode'));
      const patterns = block.split('\n').slice(1).map((line) => line.trim()).filter(Boolean);
      expect(patterns).toContain('packages/articles/engine/shared/articleSectionCore.mjs');
      expect(uncoveredAllowListCode(
        patterns,
        ['scripts/runtime-reliability-watch.mjs', 'scripts/load-rc-env.mjs', 'scripts/lib/github-issue-creator.mjs'],
        { cone: false },
      )).toEqual([]);
    });

    it('pins the content-sample window once per job', () => {
      expect(workflow).toContain('echo "CHUNK_GRAPH_ROTATION=$(( $(date -u +%s) / 1800 ))" >> "$GITHUB_ENV"');
      expect(workflow).toContain('probeRuntime({ chunkGraphOptions: { rotation: rotationFromEnv() } })');
      expect(rotationFromEnv({ CHUNK_GRAPH_ROTATION: '497314' }, 0)).toBe(497314);
      expect(rotationFromEnv({}, 3 * 1_800_000 + 5)).toBe(3);
      expect(rotationFromEnv({ CHUNK_GRAPH_ROTATION: 'x' }, 7_200_000)).toBe(4);
    });
  });

  describe('chunk graph in the verdict', () => {
    const coherent = {
      siteCached: { body: '1789306155656', status: 200, ok: true },
      siteFresh: { body: '1789306155656', status: 200, ok: true },
      cdnMarker: { body: '1789306155656', status: 200, ok: true },
      assets: [{
        path: '/assets/App.js',
        cached: { status: 200, ok: true, bytes: 3, hash: 'same' },
        fresh: { status: 200, ok: true, bytes: 3, hash: 'same' },
      }],
    };
    const shared = `${CDN_ORIGIN}/assets/shared-services.js`;
    const brokenGraph = {
      entries: [{ locale: 'it', kind: 'jobs', path: '/cerca-lavoro-ticino/', status: 200, derived: null }],
      chunks: [{
        url: shared,
        path: '/assets/shared-services.js',
        strong: true,
        states: { browser: 'stale', plain: 'healthy' },
        variants: { browser: { lastModified: 'Fri, 24 Jul 2026 10:00:00 GMT' }, plain: {} },
        origin: { lastModified: 'Fri, 25 Sep 2026 04:55:50 GMT' },
      }],
      broken: [{ from: `${CDN_ORIGIN}/assets/JobBoard.js`, to: shared, name: 'JOBGATE_RC_KEYS', reason: 'missing_export', variant: 'browser' }],
      families: [],
      colos: ['IAD'],
      namedImports: { browser: 218, plain: 218 },
    };

    it('turns a stale graph chunk into a failure and a purge candidate even with healthy critical assets', () => {
      const result = evaluateProbe({ ...coherent, chunkGraph: brokenGraph });
      expect(result.ok).toBe(false);
      expect(result.purgeUrls).toEqual([shared]);
      expect(result.reasons.some((r: string) => r.includes("lacks 'JOBGATE_RC_KEYS'"))).toBe(true);
      // A new graph failure must reopen the repair path.
      expect(result.fingerprint).not.toBe(evaluateProbe(coherent).fingerprint);
      const repaired = {
        ...brokenGraph,
        broken: [],
        chunks: [{ ...brokenGraph.chunks[0], states: { browser: 'healthy', plain: 'healthy' } }],
      };
      expect(evaluateProbe({ ...coherent, chunkGraph: repaired }).ok).toBe(true);
    });

    it('writes an issue body with the divergent chunk, the broken import and no zone-wide purge', () => {
      const final = evaluateProbe({ ...coherent, chunkGraph: brokenGraph });
      const body = formatIssueDescription(final, {
        first: { ...final, repair: { action: 'purge', reason: 'new_fingerprint' } },
        runUrl: 'https://github.com/o/r/actions/runs/1',
      });
      expect(body).toContain('- Run: https://github.com/o/r/actions/runs/1');
      expect(body).toContain('218 named import(s) link-checked, edge colo IAD');
      expect(body).toContain('- Repair: purge of 1 URL(s) (exact files, both cache variants) — new_fingerprint');
      expect(body).toContain('`/assets/shared-services.js` — edge: browser Fri, 24 Jul 2026 10:00:00 GMT; origin: Fri, 25 Sep 2026 04:55:50 GMT');
      expect(body).toContain('`/assets/JobBoard.js` imports `JOBGATE_RC_KEYS` from `/assets/shared-services.js`, which does not export it (browser variant)');
      expect(body).toContain('No zone-wide purge was performed.');
    });

    it('degrades instead of crashing when the walk throws', async () => {
      const fetchImpl = vi.fn(async (url: string) => response(url.includes('/assets/') ? 'asset' : '1789306155656'));
      const result = await probeRuntime({
        fetchImpl: fetchImpl as any,
        assetPaths: ['/assets/App.js'],
        // An entry list that is not a list makes the walk throw.
        chunkGraphOptions: { entryPages: null as any },
      });
      expect(result.ok).toBe(false);
      expect(result.reasons.some((r: string) => r.startsWith('chunk graph: walk failed'))).toBe(true);
    });
  });

  it('retains the cooldown timestamp when a duplicate purge is skipped', () => {
    const workflow = readFileSync(
      new URL('../.github/workflows/runtime-reliability-watch.yml', import.meta.url),
      'utf8',
    );
    expect(workflow).toContain('const sameFingerprint = Boolean(fingerprint) && previous.fingerprint === fingerprint;');
    expect(workflow).toContain('&& first.fingerprint === fingerprint');
    expect(workflow).toContain("&& first.repair?.action === 'purge'");
    expect(workflow).toContain(': sameFingerprint ? previousLastActionAt : null,');
    expect(workflow).toContain("!Array.isArray(candidate)");
  });
});
