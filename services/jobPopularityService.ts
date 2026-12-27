// jobPopularityService.ts
//
// Runtime loader for the {slug: viewCount} job-popularity map that powers the
// JobBoard "trending" strip (services/personalizationScoring.ts
// getTrendingByLocation → components/community/TrendingSection.tsx).
//
// WHY THIS EXISTS — issue #5001, /cerca-lavoro-ticino/ measured perf 0.03 on
// mobile (LHCI run 31177021266, the worst template on the site).
// components/community/JobBoard.tsx used to `import popularityData from
// '@/data/job-popularity.json'`. A static JSON import is inlined by Rollup into
// the importing chunk, so the map shipped INSIDE assets/JobBoard.js. Measured
// on production 2026-08-07:
//
//   assets/JobBoard.js            4,103,109 B raw / 811,767 B transferred
//   └─ inlined popularity map     3,598,764 B raw  (88% of the chunk)
//      48,890 entries, of which 31,878 have exactly 1 view
//
// and build-plugins/staticPagesPlugin.ts maps that page's section slug to the
// JobBoard chunk (sectionChunks), so it emits a `modulepreload` for it in the
// static shell — i.e. the browser fetches all 812 KB at HIGH priority, before
// anything the page paints with. The map's entire job is to rank a 4-card strip
// that renders below the fold and only when 3+ matches exist.
//
// Fetching it instead moves it off the critical path. The browser reads one file
// per locale holding only that locale's live jobs, written to dist/data/ by
// build-plugins/localeJobsSplitPlugin.ts and served from the CDN by the deploy's
// `cp -r dist/data` + offload. The complete map is still published by
// build-plugins/adminDataPlugin.ts for chunks already in a browser's cache.
//
// FAIL-SOFT: every failure path resolves to `{}`. getTrendingByLocation()
// returns [] for an empty map and TrendingSection only renders at 3+ jobs, so a
// CDN miss degrades to "no trending strip", never to a broken board. A failed
// load is NOT cached, so a later mount retries.
//
// NOT the whole story for this page: the popularity map was the SECOND cost on
// /cerca-lavoro-ticino/. The first is /data/jobs-it-index.json (3.45 MB
// transferred / 27.8 MB raw / 21,027 records — 49.7% of everything the page
// downloads), still open. Measurements and the plan are on issue #5001; do not
// re-derive them here.
//
// FRESHNESS: the map changes only when refresh-job-popularity.yml commits it,
// i.e. only via a deploy — so it needs no cdnFreshUrl() rotation (that helper is
// for files a publisher rewrites BETWEEN deploys).

import { cdnDataUrl } from './cdnDataBase';

/** Same-origin path; cdnDataUrl() resolves it to the CDN when offloaded. */
export function jobPopularityDataUrl(locale: string): string {
  return `/data/job-popularity-${locale}.json`;
}

/** Stable identity for "not loaded yet" — reused so React memo deps don't churn. */
export const EMPTY_JOB_POPULARITY: Record<string, number> = Object.freeze({});

const cached = new Map<string, Record<string, number>>();
const inFlight = new Map<string, Promise<Record<string, number>>>();

/**
 * Keep only finite positive view counts.
 *
 * WHY, and why HERE. Before #5313 this map was a build-time JSON import: its
 * values were whatever the repo had committed, i.e. trusted. Fetching it makes
 * it an EXTERNAL payload, and a truthy non-numeric value (a string from a
 * corrupted/partial CDN object) survives every existing downstream guard:
 * `getTrendingByLocation` filters on `popularity[slug]` being truthy, then
 * sorts with `b.views - a.views` → NaN, which makes the comparator inconsistent
 * and the "top 4" arbitrary; `TrendingSection` would render the raw value.
 * Both consumers would fail SOFTLY and wrongly instead of loudly.
 *
 * Sanitising at the loader boundary fixes every consumer at one point rather
 * than hardening each of them separately. Cost: one pass over ~49k entries,
 * ~5 ms, and it runs at idle — off the critical path by construction.
 *
 * Dropping (rather than coercing to 0) is deliberate: a job with an unusable
 * count must be invisible to `getTrendingByLocation`, whose own contract is
 * "only jobs WITH popularity data" — a 0 would still be a key in the map.
 */
function sanitize(raw: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Object.keys(raw)) {
    const v = raw[key];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[key] = v;
  }
  return out;
}

/**
 * Load one locale's popularity map. Cached after the first successful load;
 * concurrent callers share one request. Never throws.
 */
export async function loadJobPopularity(locale: string): Promise<Record<string, number>> {
  const loaded = cached.get(locale);
  if (loaded) return loaded;
  const pending = inFlight.get(locale);
  if (pending) return pending;

  const request = (async (): Promise<Record<string, number>> => {
    try {
      const res = await fetch(cdnDataUrl(jobPopularityDataUrl(locale)));
      if (!res.ok) return {};
      const data: unknown = await res.json();
      // Guard the shape: a 200 serving an HTML error page (or the array shape of
      // a different data file) must not be handed to the scorer as a map.
      if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
      const map = sanitize(data as Record<string, unknown>);
      cached.set(locale, map);
      return map;
    } catch {
      return {};
    } finally {
      inFlight.delete(locale);
    }
  })();

  inFlight.set(locale, request);
  return request;
}

/** Test-only: drop the module-level cache between cases. */
export function __resetJobPopularityCache(): void {
  cached.clear();
  inFlight.clear();
}
