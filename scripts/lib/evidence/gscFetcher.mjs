// GSC fetcher for the evidence layer — aggregates by query, with a second
// pass to attach the top landing-page URL per query and a third page-only
// pass. Resilient: never throws, and each pass is isolated so a failure in
// one preserves the others' partial results. Returns
// `{ queries, orphanQueries, pages, pageClicks, error? }` (`error` is set when any pass
// or the token fetch failed, including an unexhausted pagination cap;
// partial data is still returned).
//
// Auth: Firebase service-account JSON (FIREBASE_SERVICE_ACCOUNT_JSON or
// GOOGLE_APPLICATION_CREDENTIALS). The Firebase SA doubles as a GSC
// credential in this project (see project memory).

import {
  GSC_MIN_IMP,
  ORPHAN_MAX_CTR,
  ORPHAN_MIN_IMP,
  ORPHAN_MIN_POS,
  SITE_DOMAIN,
} from './constants.mjs';
import { mergeGscPageRows } from '../perf-sources/gsc.mjs';

const SCOPES = ['https://www.googleapis.com/auth/webmasters.readonly'];
const MAX_PAGES = 10;

async function getServiceAccountToken() {
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    throw new Error('no service-account credentials (FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS)');
  }
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const tmp = path.join(os.tmpdir(), `firebase-sa-${process.pid}.json`);
    fs.writeFileSync(tmp, process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    process.env.GOOGLE_APPLICATION_CREDENTIALS = tmp;
  }
  const { GoogleAuth } = await import('google-auth-library');
  const auth = new GoogleAuth({ scopes: SCOPES });
  const client = await auth.getClient();
  const { token } = await client.getAccessToken();
  return token;
}

async function gscQuery(token, body, fetchImpl) {
  const site = `sc-domain:${SITE_DOMAIN}`;
  const encoded = encodeURIComponent(site);
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encoded}/searchAnalytics/query`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.ok) return await res.json();
  const fallback = encodeURIComponent(`https://${SITE_DOMAIN}/`);
  const fallbackUrl = `https://www.googleapis.com/webmasters/v3/sites/${fallback}/searchAnalytics/query`;
  const r2 = await fetchImpl(fallbackUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r2.ok) throw new Error(`gsc ${r2.status}: ${await r2.text()}`);
  return await r2.json();
}

/**
 * Pull the path component off a GSC `page` value.
 * GSC may return either an absolute URL (URL-prefix property) or a path
 * (sc-domain). We accept both.
 */
function pathFromGscPage(value) {
  if (!value) return '';
  if (value.startsWith('/')) return value;
  try {
    return new URL(value).pathname;
  } catch {
    return '';
  }
}

/** A `page` row of Search Console as `mergeGscPageRows` reads it. */
function gscPageRow(row) {
  const page = row.keys?.[0] || '';
  return { url: page.startsWith('/') ? `https://${SITE_DOMAIN}${page}` : page, clicks: row.clicks, impressions: row.impressions };
}

/**
 * Fetch GSC search analytics aggregated per query, paginated.
 * @param {object} options
 * @param {string} options.startDate - ISO8601 date (YYYY-MM-DD)
 * @param {string} options.endDate - ISO8601 date
 * @param {number} [options.rowLimit=25000]
 * @param {Function} [options.fetchImpl=fetch]
 * @param {Function} [options.getTokenImpl=getServiceAccountToken]
 * @returns {Promise<{queries: object, orphanQueries: array, pages: object, pageClicks: object, error?: string}>}
 */
export async function fetchGscQueries({
  startDate,
  endDate,
  rowLimit = 25000,
  fetchImpl = fetch,
  getTokenImpl = getServiceAccountToken,
} = {}) {
  let token;
  try {
    token = await getTokenImpl();
    if (!token) throw new Error('no service-account token');
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    return { queries: {}, orphanQueries: [], pages: {}, pageClicks: {}, error: reason };
  }

  // Each pass is an independent paginated GSC sweep. They are isolated in
  // their own try/catch so a failure in one (quota/timeout/network) preserves
  // the partial results of the others, accumulating errors instead of zeroing
  // every GSC source — a single throw used to drop queries+pages wholesale and
  // over-thin pages that Google still shows. Mirrors posthogFetcher.
  const errors = [];
  const queryAgg = new Map();
  const topPagePerQuery = new Map();
  const pages = {};
  const pageClicks = {};

  // Pass 1 — query-only aggregation. Paginate via startRow.
  try {
    let startRow = 0;
    while (true) {
      const data = await gscQuery(
        token,
        {
          startDate,
          endDate,
          dimensions: ['query'],
          rowLimit,
          startRow,
        },
        fetchImpl,
      );
      const rows = data.rows || [];
      for (const r of rows) {
        const q = (r.keys?.[0] || '').toLowerCase();
        if (!q) continue;
        const imp = r.impressions || 0;
        if (imp < GSC_MIN_IMP) continue;
        queryAgg.set(q, {
          imp,
          clicks: r.clicks || 0,
          pos: r.position ?? 0,
          ctr: r.ctr ?? 0,
        });
      }
      if (rows.length < rowLimit) break;
      startRow += rowLimit;
      // A full final batch cannot prove exhaustion. Preserve observed rows,
      // but report incomplete coverage instead of treating missing rows as zero.
      if (startRow >= rowLimit * MAX_PAGES) throw new Error(`pagination incomplete: reached ${startRow} row safety cap`);
    }
  } catch (err) {
    errors.push(`pass1 (query): ${err && err.message ? err.message : String(err)}`);
  }

  // Pass 2 — query+page to identify each query's top landing page.
  // We re-paginate; only keep top-imp page per query.
  try {
    let startRow = 0;
    while (true) {
      const data = await gscQuery(
        token,
        {
          startDate,
          endDate,
          dimensions: ['query', 'page'],
          rowLimit,
          startRow,
        },
        fetchImpl,
      );
      const rows = data.rows || [];
      for (const r of rows) {
        const q = (r.keys?.[0] || '').toLowerCase();
        if (!q || !queryAgg.has(q)) continue;
        const path = pathFromGscPage(r.keys?.[1] || '');
        if (!path) continue;
        const imp = r.impressions || 0;
        const prev = topPagePerQuery.get(q);
        if (!prev || imp > prev.imp) topPagePerQuery.set(q, { path, imp });
      }
      if (rows.length < rowLimit) break;
      startRow += rowLimit;
      if (startRow >= rowLimit * MAX_PAGES) throw new Error(`pagination incomplete: reached ${startRow} row safety cap`);
    }
  } catch (err) {
    errors.push(`pass2 (query+page): ${err && err.message ? err.message : String(err)}`);
  }

  // Pass 3 — page-only aggregation. The full set of URLs Google has shown
  // at least once in the window (page dimension, not just the per-query
  // top-1 landing page captured in Pass 2). This is the comprehensive
  // page-level impression signal the traffic-evidence filter needs to gate
  // thinning correctly: Pass 2's `topLandingPage` only surfaces ~one page
  // per query (a few thousand), whereas the page dimension surfaces every
  // impressed URL (tens of thousands), including long-tail pages that rank
  // #2+ for any query and never own a query outright. Without this, those
  // pages are invisible to the "has-traffic" gate and risk being thinned
  // despite confirmed Google interest. Threshold at 1 impression so any
  // page Google has shown is protected.
  const pageRows = [];
  try {
    let startRow = 0;
    while (true) {
      const data = await gscQuery(
        token,
        {
          startDate,
          endDate,
          dimensions: ['page'],
          rowLimit,
          startRow,
        },
        fetchImpl,
      );
      const rows = data.rows || [];
      pageRows.push(...rows.map(gscPageRow));
      if (rows.length < rowLimit) break;
      startRow += rowLimit;
      if (startRow >= rowLimit * MAX_PAGES) throw new Error(`pagination incomplete: reached ${startRow} row safety cap`);
    }
  } catch (err) {
    errors.push(`pass3 (page): ${err && err.message ? err.message : String(err)}`);
  }
  for (const [path, row] of mergeGscPageRows(pageRows)) {
    if (row.impressions < 1) continue;
    // Store impressions as a compact number (key presence is what the
    // filter checks; the count aids diagnostics/tuning).
    pages[path] = row.impressions;
    // Kept apart because that filter reads `pages` values as numbers. Ranks
    // the links of the canton job hubs (build-plugins/shared/hubDemandLinks.ts).
    if (row.clicks >= 1) pageClicks[path] = row.clicks;
  }

  const queries = {};
  const orphanQueries = [];
  for (const [q, agg] of queryAgg) {
    const top = topPagePerQuery.get(q);
    const topLandingPage = top ? top.path : '';
    queries[q] = {
      imp: agg.imp,
      clicks: agg.clicks,
      pos: Number(agg.pos.toFixed(2)),
      ctr: Number(agg.ctr.toFixed(4)),
      topLandingPage,
    };
    if (
      agg.imp >= ORPHAN_MIN_IMP
      && agg.pos >= ORPHAN_MIN_POS
      && agg.ctr <= ORPHAN_MAX_CTR
    ) {
      orphanQueries.push({
        query: q,
        imp: agg.imp,
        clicks: agg.clicks,
        pos: Number(agg.pos.toFixed(2)),
        topLandingPage,
      });
    }
  }

  const result = { queries, orphanQueries, pages, pageClicks };
  if (errors.length) result.error = errors.join(' | ');
  return result;
}

/**
 * Fetch page-level GSC impressions only (page dimension, single paginated
 * pass — the same shape as `fetchGscQueries`'s Pass 3, factored out for
 * callers that only need the impression-per-URL signal and can't afford
 * the query + query-page passes). Reuses the same auth/query plumbing as
 * `fetchGscQueries` (no new auth code).
 *
 * Used by scripts/fetch-thin-page-promotions.mjs: PostHog/GA4
 * `thin_page_view` events only fire once a JS-enabled client actually
 * lands on a page, but a thin page structurally suppresses the
 * click-through needed to trigger that in the first place. GSC records an
 * impression the moment Google *shows* the URL, independent of any click,
 * so it reaches pages the click-based signal never can. That job runs
 * hourly and is documented as "cheap" (a couple of API calls) — a single
 * page-dimension pass keeps it that way instead of paying for all three
 * `fetchGscQueries` passes every run.
 *
 * @param {object} options
 * @param {string} options.startDate - ISO8601 date (YYYY-MM-DD)
 * @param {string} options.endDate - ISO8601 date
 * @param {number} [options.rowLimit=25000]
 * @param {number} [options.minImpressions=1]
 * @param {Function} [options.fetchImpl=fetch]
 * @param {Function} [options.getTokenImpl=getServiceAccountToken]
 * @returns {Promise<{pages: object, error?: string}>}
 */
export async function fetchGscPageImpressions({
  startDate,
  endDate,
  rowLimit = 25000,
  minImpressions = 1,
  fetchImpl = fetch,
  getTokenImpl = getServiceAccountToken,
} = {}) {
  let token;
  try {
    token = await getTokenImpl();
    if (!token) throw new Error('no service-account token');
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    return { pages: {}, error: reason };
  }

  const pageRows = [];
  const collected = () => Object.fromEntries([...mergeGscPageRows(pageRows)]
    .filter(([, row]) => row.impressions >= minImpressions)
    .map(([path, row]) => [path, row.impressions]));
  try {
    let startRow = 0;
    while (true) {
      const data = await gscQuery(
        token,
        {
          startDate,
          endDate,
          dimensions: ['page'],
          rowLimit,
          startRow,
        },
        fetchImpl,
      );
      const rows = data.rows || [];
      pageRows.push(...rows.map(gscPageRow));
      if (rows.length < rowLimit) break;
      startRow += rowLimit;
      // Same bounded sweep and incomplete-coverage contract as fetchGscQueries.
      if (startRow >= rowLimit * MAX_PAGES) throw new Error(`pagination incomplete: reached ${startRow} row safety cap`);
    }
  } catch (err) {
    return { pages: collected(), error: `page: ${err && err.message ? err.message : String(err)}` };
  }
  return { pages: collected() };
}
