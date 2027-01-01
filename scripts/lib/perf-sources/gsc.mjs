// GSC search-analytics fetcher. Uses the Firebase service-account JSON
// (FIREBASE_SERVICE_ACCOUNT_JSON env or a file path written by the workflow)
// to mint an OAuth2 token via google-auth-library.
//
// Returns Map<pathname, { clicks, impressions, ctr, position }> for paths
// inside /articoli-frontaliere/. GSC is naturally newsletter-free
// (organic-only).

import { windowDates } from './safe.mjs';
import { GSC_SEARCH_ANALYTICS_ROW_LIMIT } from '../gsc-query-limits.mjs';

const SCOPES = ['https://www.googleapis.com/auth/webmasters.readonly'];
const SITE_DOMAIN = 'frontaliereticino.ch';

async function getServiceAccountToken({ fetchImpl = fetch } = {}) {
  // 1) Inline JSON via env (workflow writes it to /tmp and points
  //    GOOGLE_APPLICATION_CREDENTIALS at the file). Either path works.
  // 2) GoogleAuth() picks up GOOGLE_APPLICATION_CREDENTIALS automatically.
  // We never inline-decode the JSON ourselves — google-auth-library handles it.
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return null;
  }
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    // Fallback: write the inline JSON to a tmp file. Workflow normally does
    // this — we only do it if it didn't.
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

async function gscQuery(token, body, fetchImpl = fetch) {
  const site = `sc-domain:${SITE_DOMAIN}`;
  const encoded = encodeURIComponent(site);
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encoded}/searchAnalytics/query`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.ok) return await res.json();
  // Fall back to URL-prefix property
  const fallbackEncoded = encodeURIComponent(`https://${SITE_DOMAIN}/`);
  const fallbackUrl = `https://www.googleapis.com/webmasters/v3/sites/${fallbackEncoded}/searchAnalytics/query`;
  const r2 = await fetchImpl(fallbackUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r2.ok) throw new Error(`gsc ${r2.status}: ${await r2.text()}`);
  return await r2.json();
}

/**
 * One entry per pathname from GSC `page` rows (`{ url, clicks, impressions,
 * ctr, position }`). Search Console reports the variants of a page as separate
 * rows: keeping the last one replaced a page's 716 impressions with the 12 of
 * its «jump to» link (205 pages and 581 clicks over 14 days, 2027-01-01).
 *
 *   - `…/page/#section` is shown inside the result of `…/page/`: same
 *     impression, different click. Clicks add up; impressions and position stay
 *     those of the page (of the most shown section when the page has no row).
 *   - a different scheme, host or query string is a result of its own:
 *     impressions and clicks add up, position is weighted by impressions.
 *   - the same URL returned by two requests counts once.
 */
export function mergeGscPageRows(rows) {
  const byUrl = new Map();
  for (const row of rows) byUrl.set(row.url, row);
  const byDocument = new Map();
  for (const row of byUrl.values()) {
    let url;
    try {
      url = new URL(row.url);
    } catch {
      continue;
    }
    const isSection = url.hash !== '';
    url.hash = '';
    const clicks = row.clicks || 0;
    const shown = { isSection, impressions: row.impressions || 0, position: row.position ?? null, ctr: row.ctr ?? null };
    const seen = byDocument.get(url.href);
    if (!seen) {
      byDocument.set(url.href, { pathname: url.pathname, clicks, rows: 1, ...shown });
      continue;
    }
    const replaces = seen.isSection && (!isSection || shown.impressions > seen.impressions);
    Object.assign(seen, { clicks: seen.clicks + clicks, rows: seen.rows + 1 }, replaces ? shown : {});
  }
  const perPath = new Map();
  for (const doc of byDocument.values()) {
    const seen = perPath.get(doc.pathname);
    if (!seen) {
      perPath.set(doc.pathname, { ...doc });
      continue;
    }
    const impressions = seen.impressions + doc.impressions;
    if (doc.position !== null && impressions > 0) {
      seen.position = seen.position === null
        ? doc.position
        : (seen.position * seen.impressions + doc.position * doc.impressions) / impressions;
    }
    Object.assign(seen, { clicks: seen.clicks + doc.clicks, impressions, rows: seen.rows + doc.rows });
  }
  return new Map([...perPath].map(([pathname, { clicks, impressions, ctr, position, rows: merged }]) => [pathname, {
    clicks,
    impressions,
    ctr: merged === 1 ? ctr : (impressions > 0 ? clicks / impressions : null),
    position,
  }]));
}

/**
 * Fetch per-page metrics for pages whose path contains `pathContains`
 * (default `/articoli-frontaliere/`, the original single-family use case),
 * last `windowDays`. Returns
 * { rows, perPath: Map<pathname, {clicks, impressions, ctr, position}> }.
 * `pageUrlEquals` instead filters one exact page URI (including scheme/host)
 * and rejects any response row whose full URI differs; page-specific monitors
 * use this to avoid merging same-path rows from another host in a domain
 * property.
 *
 * `pathContains` lets callers reuse this same GSC client for other template
 * families (e.g. `/guida-frontaliere/`, `/tasse-e-pensione/`) instead of
 * duplicating the OAuth2 + searchAnalytics/query plumbing — see
 * scripts/lib/seo-ctr-curve.mjs for the family registry that drives this.
 *
 * `pathContains` also accepts an ARRAY of substrings — one query PER entry,
 * results merged into a single `perPath` map. Verified empirically against
 * the live API (issue #5964): the Search Console API ANDs multiple `contains`
 * filters on the same dimension regardless of whether they sit in separate
 * `dimensionFilterGroups` groups or together in one group's `filters` array —
 * there is no request shape that ORs them. A page whose path contains
 * "/foo/" can never also contain "/bar/", so any single-request shape
 * silently returned zero rows for every family with 2+ `pathAliases` (the
 * original code put each expression in its own group). Separate requests
 * merged client-side is the only way to get the union; safe here because
 * each locale alias is a disjoint path prefix, so no page can be double
 * counted across requests. Used for families whose template is reachable
 * under multiple locale-specific URL slugs, not just one path (see
 * `familyPathPrefixes()` in scripts/lib/seo-ctr-curve.mjs, issue #5961).
 *
 * `pathContains = null` fetches ALL indexed pages site-wide (no filter) —
 * used by the family-discovery pass in scripts/monitor-seo-ctr-by-template.mjs
 * to find high-volume families that aren't in the registry yet.
 */
const ROW_LIMIT = GSC_SEARCH_ANALYTICS_ROW_LIMIT;
const MAX_PAGES = 10;

export async function fetchGscByPage({
  windowDays = 30,
  pathContains = '/articoli-frontaliere/',
  pageUrlEquals = null,
  fetchImpl = fetch,
  getTokenImpl = getServiceAccountToken,
} = {}) {
  const token = await getTokenImpl({ fetchImpl });
  if (!token) throw new Error('no service-account token (set FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS)');
  const { start, end } = windowDates(windowDays);
  // One query per alias (see the OR-across-aliases note above) — `null`
  // means the unfiltered site-wide discovery query, a single "expression".
  // An exact URL filter is used by page-specific acceptance monitors. Keep it
  // separate from the broad path-prefix queries used by family aggregation.
  const expressions = pageUrlEquals
    ? [pageUrlEquals]
    : pathContains === null ? [null] : Array.isArray(pathContains) ? pathContains : [pathContains];
  const collected = [];
  let totalRows = 0;
  for (const expression of expressions) {
    // `rowLimit` alone caps a Search Analytics response at 25 000 rows with no
    // "there is more" signal — a single request looks complete regardless of
    // real row count. Safe when `expression` scopes to one family/alias (well
    // under 25k), but the `expression = null` site-wide discovery query has
    // no such bound and GSC's default ordering is clicks-descending, which
    // would silently truncate exactly the high-impression/low-CTR tail this
    // discovery pass exists to surface. Paginate via `startRow` for both
    // cases; a short page (< ROW_LIMIT rows) is the reliable end-of-data
    // signal, mirroring scripts/refresh-indexed-cluster-urls.mjs:fetchGsc.
    let startRow = 0;
    let exhausted = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await gscQuery(
        token,
        {
          startDate: start,
          endDate: end,
          dimensions: ['page'],
          ...(expression
            ? {
              dimensionFilterGroups: [{ filters: [{
                dimension: 'page',
                operator: pageUrlEquals ? 'equals' : 'contains',
                expression,
              }] }],
            }
            : {}),
          rowLimit: ROW_LIMIT,
          startRow,
        },
        fetchImpl,
      );
      const pageRows = data.rows || [];
      totalRows += pageRows.length;
      for (const r of pageRows) {
        const page = r.keys?.[0] || '';
        if (pageUrlEquals && page !== pageUrlEquals) continue;
        collected.push({ url: page, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });
      }
      if (pageRows.length < ROW_LIMIT) { exhausted = true; break; }
      startRow += pageRows.length;
    }
    if (!exhausted) throw new Error(`gsc response incomplete: cap of ${MAX_PAGES * ROW_LIMIT} rows reached for ${expression ?? 'all pages'}`);
  }
  return { rows: totalRows, perPath: mergeGscPageRows(collected), coverage: { complete: true, returnedRows: totalRows } };
}

/**
 * Pagina le righe pagina×query di UN alias (`expression`, filtro `contains`
 * sulla pagina, `equals` quando è presente `pageUrlEquals`; null = tutto il sito)
 * con l'eventuale `queryRegex` (RE2,
 * `includingRegex`) nello stesso gruppo, quindi in AND. Chiama `onRows` per
 * ogni pagina di risposta. `exhausted` e' false quando il tetto
 * `maxPages × ROW_LIMIT` e' stato raggiunto senza una pagina corta, cioe'
 * quando la risposta potrebbe essere troncata.
 */
async function paginatePageQueryRows({
  token,
  start,
  end,
  expression,
  pageOperator = 'contains',
  queryRegex,
  maxPages = MAX_PAGES,
  fetchImpl,
  onRows,
}) {
  let startRow = 0;
  for (let page = 0; page < maxPages; page++) {
    const filters = [];
    if (expression) filters.push({ dimension: 'page', operator: pageOperator, expression });
    if (queryRegex) filters.push({ dimension: 'query', operator: 'includingRegex', expression: queryRegex });
    const data = await gscQuery(
      token,
      {
        startDate: start,
        endDate: end,
        dimensions: ['page', 'query'],
        ...(filters.length > 0 ? { dimensionFilterGroups: [{ filters }] } : {}),
        rowLimit: ROW_LIMIT,
        startRow,
      },
      fetchImpl,
    );
    const pageRows = data.rows || [];
    onRows(pageRows);
    if (pageRows.length < ROW_LIMIT) return { rowCount: startRow + pageRows.length, exhausted: true };
    startRow += pageRows.length;
  }
  return { rowCount: startRow, exhausted: false };
}

/** Il tetto di righe di una lettura paginata per alias. */
export const GSC_ROW_CAP = MAX_PAGES * ROW_LIMIT;

/**
 * Righe pagina×query per le pagine che contengono `pathContains` (stringa o
 * array, una richiesta per alias come in `fetchGscByPage`), limitate alle
 * query che soddisfano `queryRegex` (RE2, operatore `includingRegex` della
 * Search Console). I due filtri sono su dimensioni diverse e stanno nello
 * stesso gruppo, quindi in AND. `pageUrlEquals` usa il filtro `page equals`
 * sull'URL completo e scarta client-side eventuali righe con URI diversi.
 *
 * Usata dal monitor CTR per template per segmentare le query escluse dalla
 * metrica principale (scripts/lib/seo-ctr-query-segments.mjs): il prefiltro
 * tiene il volume a poche righe invece dell'intero prodotto pagina×query.
 * Quanto poche, per ogni famiglia e alias, lo misura
 * `monitor-seo-ctr-by-template.mjs --measure-cardinality`.
 *
 * Le query anonimizzate non compaiono mai in queste righe. Returns
 * { rows: Array<{path, url, query, clicks, impressions, ctr, position}> }.
 */
export async function fetchGscPageQueryRows({
  windowDays = 14,
  pathContains,
  pageUrlEquals = null,
  queryRegex,
  fetchImpl = fetch,
  getTokenImpl = getServiceAccountToken,
} = {}) {
  if (!queryRegex) throw new Error('fetchGscPageQueryRows: queryRegex obbligatoria');
  const token = await getTokenImpl({ fetchImpl });
  if (!token) throw new Error('no service-account token (set FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS)');
  const { start, end } = windowDates(windowDays);
  const expressions = pageUrlEquals
    ? [pageUrlEquals]
    : Array.isArray(pathContains) ? pathContains : [pathContains];
  const rows = [];
  for (const expression of expressions) {
    const { exhausted } = await paginatePageQueryRows({
      token,
      start,
      end,
      expression,
      pageOperator: pageUrlEquals ? 'equals' : 'contains',
      queryRegex,
      fetchImpl,
      onRows: (pageRows) => {
        for (const r of pageRows) {
          const url = r.keys?.[0] || '';
          if (pageUrlEquals && url !== pageUrlEquals) continue;
          let pathname;
          try {
            pathname = new URL(url).pathname;
          } catch {
            continue;
          }
          rows.push({
            path: pathname,
            url,
            query: r.keys?.[1] || '',
            clicks: r.clicks || 0,
            impressions: r.impressions || 0,
            ctr: r.ctr ?? null,
            position: r.position ?? null,
          });
        }
      },
    });
    if (!exhausted) throw new Error(`gsc response incomplete: cap of ${GSC_ROW_CAP} page×query rows reached for ${expression}`);
  }
  return { rows };
}

/**
 * Conta le righe pagina×query di UN alias, con o senza `queryRegex`, senza
 * tenerle in memoria. Serve alla misura di cardinalita' del monitor CTR: le
 * righe filtrate dal prefiltro contro quelle che si scaricherebbero senza.
 * Non lancia al tetto: restituisce `complete: false`, e chi misura decide.
 *
 * @returns {Promise<{ rows: number, complete: boolean, ms: number }>}
 */
export async function countGscPageQueryRows({
  windowDays = 14,
  pathContains,
  queryRegex = null,
  maxPages = MAX_PAGES,
  fetchImpl = fetch,
  getTokenImpl = getServiceAccountToken,
  now = () => Date.now(),
} = {}) {
  if (Array.isArray(pathContains)) throw new Error('countGscPageQueryRows: un alias per volta');
  const token = await getTokenImpl({ fetchImpl });
  if (!token) throw new Error('no service-account token (set FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS)');
  const { start, end } = windowDates(windowDays);
  const t0 = now();
  const { rowCount, exhausted } = await paginatePageQueryRows({
    token,
    start,
    end,
    expression: pathContains,
    queryRegex,
    maxPages,
    fetchImpl,
    onRows: () => {},
  });
  return { rows: rowCount, complete: exhausted, ms: now() - t0 };
}
