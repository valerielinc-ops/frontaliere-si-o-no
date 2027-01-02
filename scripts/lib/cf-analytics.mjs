/**
 * Shared Cloudflare GraphQL Analytics primitives.
 *
 * Extracted (AGENTS.md #6 — no literal duplication of funnel-critical
 * constructs across sibling scripts) so the CF-analytics consumers share
 * one implementation instead of drifting copies:
 *   - scripts/cf-status-report.mjs        (human/JSON status-code report)
 *   - scripts/discover-404s-via-cloudflare.mjs (feeds 404 paths to the
 *                                              seo-404-compat reconciler)
 *   - scripts/build-cf-hot-404s.mjs       (bounded job-detail hot-list for
 *                                          cfHot404BridgePlugin)
 * The latter two both need the FULL distinct-path universe, not just the
 * top 10k by count — see sweepErrorPathsWindowed() below.
 *
 * Free-plan facts baked in:
 *   - The httpRequestsAdaptiveGroups dataset accepts a time range of AT MOST
 *     1 day per query → callers must keep windows under MAX_HOURS.
 *   - Retention on the free plan is short (~3 days); older windows return empty.
 *
 * Auth: every function takes a Cloudflare API token with Zone→Analytics→Read on
 * the target zone (stored in Firebase Remote Config as CF_API_TOKEN). These
 * helpers THROW on error (libraries must not process.exit); callers decide how
 * to surface failures.
 */

export const GRAPHQL_ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';
export const REST_BASE = 'https://api.cloudflare.com/client/v4';
export const DEFAULT_ZONE_NAME = 'frontaliereticino.ch';
/** Email click links, behind our Worker (infra/cloudflare-click-worker). */
export const CLICK_HOST = `click.${DEFAULT_ZONE_NAME}`;

/**
 * The request path as a report may print it. Reports end up in public issues
 * and in data/cf-5xx-history.jsonl, while a path on the click host carries the
 * message reference or, in older links, the whole destination with the
 * recipient's autologin code: only the version segment is kept.
 */
export function reportablePath(host, path) {
  if (String(host).toLowerCase() !== CLICK_HOST) return path;
  return String(path ?? '').match(/^\/v\d+\//)?.[0] ?? '/';
}

/** host + reportable path of one `httpRequestsAdaptiveGroups` row. */
export function reportableUrl({ clientRequestHTTPHost: host, clientRequestPath: path }) {
  return host + reportablePath(host, path);
}

const DEFAULT_CF_ANALYTICS_TIMEOUT_MS = 30_000;
const MAX_CF_ANALYTICS_TIMEOUT_MS = 120_000;
const DEFAULT_SWEEP_WINDOW_HOURS = 1;
const DEFAULT_SWEEP_WINDOW_COUNT = 48;
// The free plan retains only a short rolling window. Keep the sweep bounded
// even when a workflow override is accidentally much larger than the useful
// retention horizon.
const MAX_SWEEP_LOOKBACK_HOURS = 72;
const MAX_SWEEP_WINDOWS = 72;

function boundedTimeoutMs(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_CF_ANALYTICS_TIMEOUT_MS;
  return Math.min(Math.max(1, numeric), MAX_CF_ANALYTICS_TIMEOUT_MS);
}

export const CF_ANALYTICS_TIMEOUT_MS = boundedTimeoutMs(
  process.env.CF_ANALYTICS_TIMEOUT_MS || DEFAULT_CF_ANALYTICS_TIMEOUT_MS,
);

// Stay safely under the free-plan 1-day-per-query cap (clock skew once tripped
// "1d96ms > 1d").
export const MAX_HOURS = 23.9;
/** Cloudflare's maximum result rows for one httpRequestsAdaptiveGroups query. */
export const CF_ANALYTICS_MAX_ROWS = 10_000;

function boundedPositiveNumber(value, fallback, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return Math.min(numeric, max);
}

function boundedPositiveInteger(value, fallback, max) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric <= 0) return fallback;
  return Math.min(numeric, max);
}

function boundedHours(value, fallback = MAX_HOURS) {
  return boundedPositiveNumber(value, fallback, MAX_HOURS);
}

function boundedRows(value) {
  return boundedPositiveInteger(value, CF_ANALYTICS_MAX_ROWS, CF_ANALYTICS_MAX_ROWS);
}

function normalizeSweepOptions(opts) {
  const windowHours = boundedHours(opts.windowHours, DEFAULT_SWEEP_WINDOW_HOURS);
  const maxWindowsForRetention = Math.max(1, Math.floor(MAX_SWEEP_LOOKBACK_HOURS / windowHours));
  const windowCount = Math.min(
    boundedPositiveInteger(opts.windowCount, DEFAULT_SWEEP_WINDOW_COUNT, MAX_SWEEP_WINDOWS),
    maxWindowsForRetention,
  );
  return { windowHours, windowCount };
}

function normalizePath(pathValue) {
  if (typeof pathValue !== 'string') return null;
  const normalized = pathValue.trim().replace(/\/+$/, '');
  return normalized || '/';
}

/**
 * POST a GraphQL query; return `data` or throw with the CF error message.
 *
 * `fetchImpl` is injectable so bounded callers can account for every network
 * request in their cycle budget; existing consumers keep the global fetch
 * default.
 */
export async function cfGraphQL(
  token,
  query,
  variables,
  fetchImpl = fetch,
  timeoutMs = CF_ANALYTICS_TIMEOUT_MS,
) {
  const { res, json } = await fetchJsonWithDeadline(
    GRAPHQL_ENDPOINT,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    },
    fetchImpl,
    timeoutMs,
  );
  if (Number.isInteger(res?.status) && res.status >= 400) {
    throw cfHttpError(`Cloudflare GraphQL returned HTTP ${res.status}.`, res.status);
  }
  if (!json) throw new Error(`Cloudflare GraphQL returned non-JSON (HTTP ${res.status}).`);
  if (json.errors && json.errors.length) {
    throw new Error(`Cloudflare GraphQL error: ${json.errors.map((e) => e.message).join('; ')}`);
  }
  return json.data;
}

/**
 * Fetch JSON with one deadline covering both response headers and body.
 * `fetchImpl` remains injectable so consumers can test without Cloudflare.
 */
async function fetchJsonWithDeadline(url, init, fetchImpl, timeoutMs) {
  const effectiveTimeoutMs = boundedTimeoutMs(timeoutMs);
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  const timeoutError = () => {
    const error = new Error(`Cloudflare API ${url} timed out after ${effectiveTimeoutMs}ms`);
    error.name = 'TimeoutError';
    error.code = 'CF_ANALYTICS_TIMEOUT';
    return error;
  };
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(timeoutError());
    }, effectiveTimeoutMs);
  });
  try {
    const res = await Promise.race([
      fetchImpl(url, { ...init, signal: controller.signal }),
      deadline,
    ]);
    const json = await Promise.race([res.json().catch(() => null), deadline]);
    return { res, json };
  } catch (error) {
    if (timedOut) throw timeoutError();
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** An Error that keeps the HTTP status, so retry logic never parses messages. */
export function cfHttpError(message, status) {
  const error = new Error(message);
  if (Number.isInteger(status)) error.status = status;
  return error;
}

/**
 * Only failures that say nothing about the request itself: HTTP 429/5xx, our
 * request deadlines, and undici's network errors. 401/403, every other HTTP
 * answer and unknown errors (including an invalid header value) are final.
 */
export function isTransientCfError(error) {
  if (Number.isInteger(error?.status)) return error.status === 429 || (error.status >= 500 && error.status <= 599);
  if (error?.name === 'TimeoutError') return true;
  return error?.name === 'TypeError' && (error.message === 'fetch failed' || error.message === 'terminated');
}

/**
 * The real failure text (plus the network cause), safe for a log: one line, with
 * the token removed. undici quotes the whole header value in its "invalid header
 * value" TypeError, so an unredacted message can print the credential.
 */
export function describeCfError(error, token) {
  const cause = error?.cause;
  const causeText = cause ? [cause.code, cause.message].filter(Boolean).join(' ') : '';
  let text = `${error?.message || String(error)}${causeText ? ` (cause: ${causeText})` : ''}`;
  text = text.replace(/Bearer\s+[^"'\s]+/g, 'Bearer [redacted]');
  for (const secret of [token, token?.trim()]) {
    if (secret) text = text.split(secret).join('[redacted]');
  }
  return text.replace(/\s+/g, ' ').trim();
}

export const CF_RETRY_ATTEMPTS = 3;
const CF_RETRY_BASE_MS = 1000;

/**
 * Run an idempotent Cloudflare call with bounded exponential backoff (1s, 2s).
 * Non-transient errors, and the last transient one, are rethrown unchanged.
 */
export async function withCfRetry(
  operation,
  {
    label = 'Cloudflare request',
    token,
    attempts = CF_RETRY_ATTEMPTS,
    baseMs = CF_RETRY_BASE_MS,
    sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = console.warn,
  } = {},
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientCfError(error) || attempt >= attempts) throw error;
      const waitMs = baseMs * 2 ** (attempt - 1);
      log(`${label}: transient failure on attempt ${attempt}/${attempts}, retrying in ${waitMs}ms: ${describeCfError(error, token)}`);
      await sleepImpl(waitMs);
    }
  }
}

/**
 * Resolve a zone id from its name (or return the override if provided).
 * @param {typeof fetch} [fetchImpl=fetch] network implementation
 */
export async function resolveZoneId(
  token,
  zoneName = DEFAULT_ZONE_NAME,
  zoneIdOverride,
  fetchImpl = fetch,
  timeoutMs = CF_ANALYTICS_TIMEOUT_MS,
) {
  if (zoneIdOverride) return zoneIdOverride;
  const { res, json } = await fetchJsonWithDeadline(
    `${REST_BASE}/zones?name=${encodeURIComponent(zoneName)}`,
    { headers: { Authorization: `Bearer ${token}` } },
    fetchImpl,
    timeoutMs,
  );
  const httpStatus = Number.isInteger(res?.status) ? `HTTP ${res.status}` : 'HTTP status sconosciuto';
  if (!json) {
    throw cfHttpError(`Cloudflare zone lookup returned non-JSON (${httpStatus}).`, res?.status);
  }
  if (!json || !json.success || !json.result?.length) {
    const apiErrors = Array.isArray(json.errors) && json.errors.length > 0
      ? `: ${json.errors.map((error) => error?.message || JSON.stringify(error)).join('; ')}`
      : '';
    // 429/5xx say nothing about the token: do not send the reader to its scope.
    const hint = isTransientCfError({ status: res?.status }) ? '' : '; check token scope';
    throw cfHttpError(`Could not resolve Cloudflare zone id for ${zoneName} (${httpStatus}${hint}${apiErrors}).`, res?.status);
  }
  return json.result[0].id;
}

const ERROR_PATHS_QUERY = `
query($zone:String!,$limit:Int!,$filter:ZoneHttpRequestsAdaptiveGroupsFilter_InputObject){
  viewer{ zones(filter:{zoneTag:$zone}){
    httpRequestsAdaptiveGroups(limit:$limit,filter:$filter,orderBy:[count_DESC]){
      count dimensions{ edgeResponseStatus clientRequestHTTPHost clientRequestPath }
    }
  }}
}`;

const googlebotPathsQuery = (coverage = false) => `
query($zone:String!,$limit:Int!,$filter:ZoneHttpRequestsAdaptiveGroupsFilter_InputObject){
  viewer{ zones(filter:{zoneTag:$zone}){
    httpRequestsAdaptiveGroups(limit:$limit,filter:$filter,orderBy:[count_DESC]){
      count ${coverage ? 'avg{ sampleInterval } ' : ''}dimensions{ clientRequestPath }
    }
  }}
}`;
const GOOGLEBOT_PATHS_QUERY = googlebotPathsQuery();
const GOOGLEBOT_COVERAGE_QUERY = googlebotPathsQuery(true);
const GOOGLEBOT_WINDOW_MS = 60 * 60 * 1000;
const GOOGLEBOT_MAX_SPLIT_DEPTH = 1;

// See fetchErrorDiagnostics(). The three extra dimensions (hour, origin status, cache
// outcome) were verified against the live zone before any code was written on top of them:
// the adaptive dataset exposes all three, returning e.g.
// `edge=502 origin=0 cache=none host=cdn.…` alongside `edge=502 origin=502 cache=bypass`.
const ERROR_DIAGNOSTICS_QUERY = `
query($zone:String!,$limit:Int!,$filter:ZoneHttpRequestsAdaptiveGroupsFilter_InputObject){
  viewer{ zones(filter:{zoneTag:$zone}){
    httpRequestsAdaptiveGroups(limit:$limit,filter:$filter,orderBy:[count_DESC]){
      count dimensions{ datetimeHour edgeResponseStatus originResponseStatus cacheStatus clientRequestHTTPHost }
    }
  }}
}`;

const HOURLY_PAGES_QUERY = `
query($zone:String!,$limit:Int!,$filter:ZoneHttpRequestsAdaptiveGroupsFilter_InputObject){
  viewer{ zones(filter:{zoneTag:$zone}){
    httpRequestsAdaptiveGroups(limit:$limit,filter:$filter,orderBy:[datetimeHour_ASC]){
      count dimensions{ datetimeHour }
    }
  }}
}`;

/**
 * Human HTML page requests (status 200, eyeball traffic) per UTC hour over one
 * sub-1-day window: the edge-side reference the tracking-health monitor
 * compares GA4 against (scripts/lib/tracking-health.mjs).
 *
 * @returns {Promise<Array<{hour:string,count:number}>>}
 */
export async function fetchHourlyPageRequests(token, zoneId, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const hours = boundedHours(opts.hours ?? MAX_HOURS);
  const until = opts.until ? new Date(opts.until) : new Date();
  if (!Number.isFinite(until.getTime())) throw new Error('Invalid Cloudflare analytics window end.');
  const filter = {
    datetime_geq: new Date(until.getTime() - hours * 3600 * 1000).toISOString(),
    datetime_leq: until.toISOString(),
    edgeResponseStatus: 200,
    edgeResponseContentTypeName: 'html',
    requestSource: 'eyeball',
  };
  const data = await cfGraphQL(token, HOURLY_PAGES_QUERY, { zone: zoneId, limit: CF_ANALYTICS_MAX_ROWS, filter }, fetchImpl);
  const zones = data?.viewer?.zones;
  if (!Array.isArray(zones) || zones.length === 0) throw new Error('Cloudflare analytics returned no matching zone.');
  const rows = zones[0]?.httpRequestsAdaptiveGroups;
  if (!Array.isArray(rows)) throw new Error('Cloudflare analytics returned an unknown hourly result.');
  return rows.map((r) => ({ hour: r.dimensions.datetimeHour, count: r.count }));
}

/**
 * Fetch `(status, host, path, count)` rows for requests with
 * edgeResponseStatus >= minStatus over a single sub-1-day window.
 *
 * @param {string} token   CF API token (Analytics:Read)
 * @param {string} zoneId  resolved zone tag
 * @param {object} [opts]
 * @param {number} [opts.hours=MAX_HOURS]  lookback window (clamped to MAX_HOURS)
 * @param {number} [opts.minStatus=404]    floor on edgeResponseStatus (>=)
 * @param {number} [opts.maxStatus]        ceiling on edgeResponseStatus (<=).
 *                                         Set this (e.g. minStatus=maxStatus=404)
 *                                         to capture ONLY 404s — a >= filter
 *                                         alone also sweeps in 5xx, which would
 *                                         poison a 404-only consumer.
 * @param {string} [opts.host]             filter to one clientRequestHTTPHost
 * @param {number} [opts.limit=10000]      max distinct rows
 * @param {Date|string} [opts.until=now]   window end (for day-by-day looping)
 * @param {string|null} [opts.requestSource='eyeball']  filter on requestSource.
 *                                         Default 'eyeball' = real client
 *                                         requests ONLY. Pass null to include
 *                                         Worker-internal rows — almost never
 *                                         what you want: the locale-router's
 *                                         former Cache API usage logged every
 *                                         cache.match() MISS as a synthetic
 *                                         `edgeWorkerCacheAPI` 504 (~124k/day,
 *                                         empty UA, originResponseDurationMs 0)
 *                                         and every cache.put() as a 204 —
 *                                         phantom rows misread as a real
 *                                         outage three PRs in a row
 *                                         (#1791/#1814/#1830).
 * @param {typeof fetch} [opts.fetchImpl=fetch] network implementation
 * @returns {Promise<Array<{status:number,host:string,path:string,count:number}>>}
 */
export async function fetchErrorPaths(token, zoneId, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const hours = boundedHours(opts.hours ?? MAX_HOURS);
  const minStatus = opts.minStatus ?? 404;
  const limit = boundedRows(opts.limit ?? CF_ANALYTICS_MAX_ROWS);
  const until = opts.until ? new Date(opts.until) : new Date();
  if (!Number.isFinite(until.getTime())) throw new Error('Invalid Cloudflare analytics window end.');
  const sinceISO = new Date(until.getTime() - hours * 3600 * 1000).toISOString();
  const requestSource = opts.requestSource === undefined ? 'eyeball' : opts.requestSource;
  const filter = {
    datetime_geq: sinceISO,
    datetime_leq: until.toISOString(),
    edgeResponseStatus_geq: minStatus,
  };
  if (requestSource) filter.requestSource = requestSource;
  if (opts.maxStatus != null) filter.edgeResponseStatus_leq = opts.maxStatus;
  if (opts.host) filter.clientRequestHTTPHost = opts.host;

  const data = await cfGraphQL(token, ERROR_PATHS_QUERY, { zone: zoneId, limit, filter }, fetchImpl);
  const zones = data?.viewer?.zones;
  if (!Array.isArray(zones) || zones.length === 0) {
    throw new Error('Cloudflare analytics returned no matching zone.');
  }
  const rows = zones[0]?.httpRequestsAdaptiveGroups;
  if (!Array.isArray(rows)) throw new Error('Cloudflare analytics returned an unknown path result.');
  return rows.map((r) => ({
    status: r.dimensions.edgeResponseStatus,
    host: r.dimensions.clientRequestHTTPHost,
    path: reportablePath(r.dimensions.clientRequestHTTPHost, r.dimensions.clientRequestPath),
    count: r.count,
  }));
}

/**
 * Fetch Googlebot's successful page paths over contiguous windows no wider
 * than one hour. A saturated hour is split once into two half-hour windows;
 * if either half is still capped, or any response is incomplete, the entire
 * call throws so callers can keep the previous readThrough and send using the
 * ordinary ordering. Returned observations carry the end of their complete
 * window (exclusive, rounded back one millisecond) as `readAt`.
 *
 * Cloudflare documents that HTTP 200 may still include GraphQL errors and that
 * each dataset has a per-query record cap. `cfGraphQL` rejects those errors;
 * this function treats a full 10k row result as saturated rather than as a
 * complete inventory.
 *
 * @param {string} token CF API token (Analytics:Read)
 * @param {string} zoneId resolved zone tag
 * @param {object} opts
 * @param {Date|string} opts.since inclusive start
 * @param {Date|string} opts.until exclusive end
 * @param {typeof fetch} [opts.fetchImpl=fetch]
 * @param {(ms:number)=>Promise<void>} [opts.sleepImpl] retry delay override
 * @param {(message:string)=>void} [opts.log] retry logger override
 * @returns {Promise<Array<{path:string,readAt:string}>>}
 */
export function fetchGooglebotPaths(token, zoneId, opts = {}) {
  return sweepGooglebotPaths(token, zoneId, opts);
}

/**
 * Read a path's count only when each slice has positive coverage from the
 * same Googlebot query. Empty slices have no sampling metadata. A capped,
 * malformed or failed response throws, as for the notification ledger.
 */
export async function fetchGooglebotPathCount(token, zoneId, path, opts) {
  let complete = true;
  let count = 0;
  await sweepGooglebotPaths(token, zoneId, opts, (rows) => {
    if (rows.length === 0 || rows.some((row) => row.avg?.sampleInterval !== 1)) {
      complete = false;
      return;
    }
    for (const row of rows) {
      if (row.dimensions.clientRequestPath === path) count += Number(row.count);
    }
  });
  return complete ? count : null;
}

async function sweepGooglebotPaths(token, zoneId, opts, onWindow) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const since = new Date(opts.since).getTime();
  const until = new Date(opts.until).getTime();
  const maxRange = MAX_SWEEP_LOOKBACK_HOURS * GOOGLEBOT_WINDOW_MS;
  if (!Number.isFinite(since) || !Number.isFinite(until) || since >= until || until - since > maxRange) {
    throw new Error('Invalid Cloudflare Googlebot observation window.');
  }

  const readWindow = async (from, to, depth = 0) => {
    const filter = {
      datetime_geq: new Date(from).toISOString(),
      datetime_lt: new Date(to).toISOString(),
      clientRequestHTTPHost: DEFAULT_ZONE_NAME,
      userAgent_like: '%Googlebot/2.1%',
      edgeResponseStatus: 200,
    };
    const data = await withCfRetry(
      () => cfGraphQL(token, onWindow ? GOOGLEBOT_COVERAGE_QUERY : GOOGLEBOT_PATHS_QUERY, {
        zone: zoneId,
        limit: CF_ANALYTICS_MAX_ROWS,
        filter,
      }, fetchImpl),
      {
        label: 'Cloudflare Googlebot paths',
        token,
        sleepImpl: opts.sleepImpl,
        log: opts.log,
      },
    );
    const zones = data?.viewer?.zones;
    if (!Array.isArray(zones) || zones.length !== 1) {
      throw new Error('Cloudflare Googlebot query returned no unique matching zone.');
    }
    const rows = zones[0]?.httpRequestsAdaptiveGroups;
    if (!Array.isArray(rows)) throw new Error('Cloudflare Googlebot query returned an incomplete path result.');
    if (rows.length >= CF_ANALYTICS_MAX_ROWS) {
      if (depth >= GOOGLEBOT_MAX_SPLIT_DEPTH || to - from <= 60_000) {
        throw new Error('Cloudflare Googlebot query remained saturated after splitting.');
      }
      const middle = Math.floor((from + to) / 2);
      if (middle <= from || middle >= to) throw new Error('Cloudflare Googlebot window cannot be split further.');
      return [
        ...(await readWindow(from, middle, depth + 1)),
        ...(await readWindow(middle, to, depth + 1)),
      ];
    }
    const readAt = new Date(to - 1).toISOString();
    const observations = rows.map((row) => {
      const path = row?.dimensions?.clientRequestPath;
      if (typeof path !== 'string' || !path.startsWith('/')
        || !Number.isFinite(Number(row?.count)) || Number(row.count) <= 0) {
        throw new Error('Cloudflare Googlebot query returned a malformed path row.');
      }
      return { path, readAt };
    });
    onWindow?.(rows);
    return onWindow ? [] : observations;
  };

  const observations = [];
  for (let from = since; from < until; from += GOOGLEBOT_WINDOW_MS) {
    const to = Math.min(until, from + GOOGLEBOT_WINDOW_MS);
    observations.push(...await readWindow(from, to));
  }
  return observations;
}

/**
 * 5xx rows grouped by HOUR and by the dimensions that explain *why*.
 *
 * `fetchErrorPaths()` above answers "which URLs failed". This answers the two questions it
 * cannot, and that cost a wrong diagnosis on 2026-08-05:
 *
 *   - `originResponseStatus` — 0 means the origin never answered and the error is
 *     SYNTHESISED by Cloudflare; a real value means the origin itself returned the error.
 *     Opposite remedies.
 *   - `cacheStatus` — says whether a servable copy existed, i.e. whether `serve_stale` had
 *     any material to act on. Without it the mitigation's effectiveness is unmeasurable.
 *
 * Grouping by `datetimeHour` is what makes the never-verified "5xx cluster inside deploy
 * windows" hypothesis testable: cardinality stays tiny (24 hours x a handful of combinations),
 * so the 10k row cap never bites and the windowing of `sweepErrorPathsWindowed()` is not needed.
 *
 * Deliberately does NOT include `clientRequestPath`: mixing path into these dimensions blows
 * up cardinality and puts the query back under the 10k cap. Per-URL detail stays in
 * `fetchErrorPaths()`. Two queries, two purposes, one shared GraphQL construct.
 *
 * @param {string} token
 * @param {string} zoneId
 * @param {object} [opts]
 * @param {number} [opts.hours=23.9]
 * @param {number} [opts.minStatus=500]
 * @param {Date|string} [opts.until=now]
 * @param {string|null} [opts.requestSource='eyeball']  see the anti-phantom note in fetchErrorPaths
 * @param {typeof fetch} [opts.fetchImpl=fetch] network implementation
 * @returns {Promise<Array<{hour:string,edgeStatus:number,originStatus:number|null,cacheStatus:string|null,host:string,count:number}>>}
 */
export async function fetchErrorDiagnostics(token, zoneId, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const hours = boundedHours(opts.hours ?? MAX_HOURS);
  const minStatus = opts.minStatus ?? 500;
  const until = opts.until ? new Date(opts.until) : new Date();
  if (!Number.isFinite(until.getTime())) throw new Error('Invalid Cloudflare analytics window end.');
  const sinceISO = new Date(until.getTime() - hours * 3600 * 1000).toISOString();
  const requestSource = opts.requestSource === undefined ? 'eyeball' : opts.requestSource;
  const filter = {
    datetime_geq: sinceISO,
    datetime_leq: until.toISOString(),
    edgeResponseStatus_geq: minStatus,
  };
  if (requestSource) filter.requestSource = requestSource;

  const data = await cfGraphQL(token, ERROR_DIAGNOSTICS_QUERY, {
    zone: zoneId,
    limit: CF_ANALYTICS_MAX_ROWS,
    filter,
  }, fetchImpl);
  const zones = data?.viewer?.zones;
  if (!Array.isArray(zones) || zones.length === 0) {
    throw new Error('Cloudflare analytics returned no matching zone.');
  }
  const rows = zones[0]?.httpRequestsAdaptiveGroups;
  if (!Array.isArray(rows)) throw new Error('Cloudflare analytics returned an unknown diagnostics result.');
  return rows.map((r) => ({
    hour: r.dimensions.datetimeHour,
    edgeStatus: r.dimensions.edgeResponseStatus,
    originStatus: r.dimensions.originResponseStatus ?? null,
    cacheStatus: r.dimensions.cacheStatus ?? null,
    host: r.dimensions.clientRequestHTTPHost,
    count: r.count,
  }));
}

/**
 * Time-sliced sweep across `windowCount` contiguous `windowHours` windows,
 * summing per-path counts. A single httpRequestsAdaptiveGroups query is
 * capped at 10k rows ordered by count_DESC, so one day-long window only ever
 * surfaces the 10k HOTTEST paths — the long tail of distinct lower-frequency
 * 404 paths (each hit a handful of times, but numerous) never enters the
 * result and is silently lost, every call, forever. CF's free-plan adaptive
 * retention is ~3 days, so sweeping the last `windowCount` contiguous narrow
 * windows and summing non-overlapping per-path counts reconstructs each
 * path's true multi-window hit total: a path outside one window's top-10k
 * still surfaces in another.
 *
 * Extracted from build-cf-hot-404s.mjs (AGENTS.md #6 — no literal
 * duplication of a funnel-critical construct across sibling scripts) so
 * every CF-sweep consumer shares ONE windowing implementation instead of
 * drifting copies:
 *   - scripts/build-cf-hot-404s.mjs         (bounded non-Ticino job-detail
 *                                            hot-list, cfHot404BridgePlugin)
 *   - scripts/discover-404s-via-cloudflare.mjs (general seo-404-compat
 *     accumulator feed — previously a single un-windowed 10k-row query that
 *     saturated its cap every single day, silently truncating the long tail
 *     of real content 404s before they could ever reach the compat
 *     accumulator / prune / bridge pipeline)
 *
 * @param {string} token   CF API token (Analytics:Read)
 * @param {string} zoneId  resolved zone tag
 * @param {object} [opts]
 * @param {number} [opts.windowHours=1]   size of each window, in hours (bounded below one day)
 * @param {number} [opts.windowCount=48]  number of contiguous windows to sweep (bounded to the retention horizon)
 * @param {number} [opts.minStatus=404]   floor on edgeResponseStatus (>=)
 * @param {number} [opts.maxStatus]       ceiling on edgeResponseStatus (<=)
 * @param {string} [opts.host]            filter to one clientRequestHTTPHost
 * @param {Date|string} [opts.until=now]  end of the most recent window
 * @param {typeof fetch} [opts.fetchImpl=fetch] network implementation
 * @returns {Promise<{rows:Array<{path:string,count:number}>, windowsOk:number, windowCount:number}>}
 *   `rows` — normalized (trailing-slash-stripped) path + summed count across
 *   all successful windows. `windowsOk` — windows that returned successfully (a
 *   single failed window is skipped, not fatal, to tolerate transient CF 5xx;
 *   if every window fails, the first error is propagated rather than returning
 *   an empty dataset that could be mistaken for no 404s).
 */
export async function sweepErrorPathsWindowed(token, zoneId, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const { windowHours, windowCount } = normalizeSweepOptions(opts);
  const until = opts.until ? new Date(opts.until) : new Date();
  if (!Number.isFinite(until.getTime())) throw new Error('Invalid Cloudflare analytics sweep end.');
  const nowMs = until.getTime();
  const swept = new Map(); // normalized path -> summed count across windows
  let windowsOk = 0;
  let firstError = null;
  for (let i = 0; i < windowCount; i++) {
    const windowUntil = new Date(nowMs - i * windowHours * 3600 * 1000);
    let windowRows;
    try {
      windowRows = await fetchErrorPaths(token, zoneId, {
        hours: windowHours,
        minStatus: opts.minStatus ?? 404,
        maxStatus: opts.maxStatus,
        host: opts.host,
        limit: CF_ANALYTICS_MAX_ROWS,
        until: windowUntil,
        fetchImpl,
      });
    } catch (error) {
      // A single failed window (transient CF 5xx / retention edge) must not
      // abort the sweep — skip it, keep everything gathered so far.
      firstError ||= error;
      continue;
    }
    windowsOk++;
    if (windowRows.length >= CF_ANALYTICS_MAX_ROWS) {
      const windowLabel = `${windowUntil.toISOString().slice(0, 13)}h (window ${i})`;
      console.warn(
        `[cf-sweep] window saturated: ${windowLabel} hit 10k cap — sub-window split may be needed`,
      );
    }
    for (const r of windowRows) {
      const status = Number(r?.status);
      const minStatus = Number(opts.minStatus ?? 404);
      const maxStatus = opts.maxStatus == null ? null : Number(opts.maxStatus);
      const count = Number(r?.count);
      if (!Number.isFinite(status) || status < minStatus) continue;
      if (maxStatus !== null && (!Number.isFinite(maxStatus) || status > maxStatus)) continue;
      if (!Number.isFinite(count) || count <= 0) continue;
      const norm = normalizePath(r?.path);
      if (norm === null) continue;
      swept.set(norm, (swept.get(norm) || 0) + count);
    }
  }
  if (windowsOk === 0) {
    if (firstError) throw firstError;
    throw new Error('Cloudflare analytics sweep returned no successful windows.');
  }
  const rows = [...swept.entries()].map(([path, count]) => ({ path, count }));
  return { rows, windowsOk, windowCount };
}
