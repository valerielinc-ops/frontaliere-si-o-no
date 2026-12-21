import { SECTION_LEGACY_TI_PATH } from '../../build-plugins/shared/cantonResolvers.mjs';
import { fetchGsc } from './gsc-fetch.mjs';
import { gscCalendarDay, shiftGscDay } from './gsc-final-window.mjs';
import { GSC_SITE_PROPERTY, GSC_SITE_URL } from './gsc-property.mjs';
import { fetchGscSearchAnalyticsRows, selectGscRecoveryWindows } from './gsc-recovery-source.mjs';
import { isJobBoardCategoryHubPath, isJobBoardDetailPath } from './job-board-detail-path.mjs';
import { hasJobPostingRichResult, isIndexedUrlInspection } from './job-rich-result-guard.mjs';
import { collectScorecard } from '../seo-recovery-scorecard.mjs';

const JOB_HUB = GSC_SITE_URL + SECTION_LEGACY_TI_PATH.it;
const JOB_HUBS = ['da-ieri/', 'ultimi-3-giorni/'].map(path => JOB_HUB + path);
const ARTICLE_FILTER = '(articoli-|artikel|-articles|articles-|guida-|guide|vita-in-ticino|domande-frequenti|faq)';
const JOB_APPEARANCES = ['JOB_LISTING', 'JOB_DETAILS'];
const SITEMAPS_URL = 'https://www.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(GSC_SITE_PROPERTY) + '/sitemaps';

const filter = (dimension, operator, expression) => ({ dimension, operator, expression });
const absent = reason => ({ status: 'missing', reason, value: null });
const ok = value => ({ status: 'ok', value });
const failure = reason => ({ status: 'error', reason, value: null });

export function mondayOf(day) {
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
  return shiftGscDay(day, -((weekday + 6) % 7));
}

export function weekMarker(createdAt) {
  const created = new Date(createdAt).toISOString().slice(0, 10);
  const monday = mondayOf(created);
  const thursday = shiftGscDay(monday, 3);
  const year = thursday.slice(0, 4);
  const firstMonday = mondayOf(year + '-01-04');
  const week = 1 + Math.round((Date.parse(monday) - Date.parse(firstMonday)) / 604_800_000);
  return '<!-- seo-monday:' + year + '-W' + String(week).padStart(2, '0') + ' -->';
}

export function aggregateRows(rows) {
  if (!rows.length) return absent('no_rows_returned');
  let clicks = 0;
  let impressions = 0;
  let weightedPosition = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.clicks) || row.clicks < 0 ||
        !Number.isSafeInteger(row.impressions) || row.impressions < row.clicks ||
        !Number.isFinite(row.position) || row.position < 0) {
      return failure('invalid_source_rows');
    }
    clicks += row.clicks;
    impressions += row.impressions;
    weightedPosition += row.position * row.impressions;
  }
  return ok({ clicks, impressions, ctr: impressions ? clicks / impressions : null,
    position: impressions ? weightedPosition / impressions : null, observedRows: rows.length });
}

// Source errors can include request or account details. Only stable categories enter reports.
function classify(error) {
  const message = String(error?.message);
  if (/safety cap reached/.test(message)) return 'pagination_limit';
  if (/\b429\b/.test(message)) return 'quota';
  if (/\b40[13]\b/.test(message)) return 'access_denied';
  if (/timed out/.test(message)) return 'timeout';
  return 'source_unavailable';
}

async function measure(task) {
  try {
    return await task();
  } catch (error) {
    return failure(classify(error));
  }
}

function search(token, window, dimensions, filters, aggregationType) {
  return fetchGscSearchAnalyticsRows(token, {
    startDate: window.start, endDate: window.end, type: 'web', dataState: 'final',
    dimensions, aggregationType,
    ...(filters.length ? { dimensionFilterGroups: [{ filters }] } : {}),
  }, { fetchImpl: fetchGsc });
}

async function windowMetrics(token, { window, property }) {
  const metrics = [
    ['queries2027', [], [filter('query', 'contains', '2027')], 'byProperty'],
    ['ticinoHub', [], [filter('page', 'equals', JOB_HUB)], 'byPage'],
    ['ticinoHubHeadQuery', [], [filter('page', 'equals', JOB_HUB), filter('query', 'equals', 'offerte di lavoro ticino')], 'byPage'],
    ['guidesAndArticles', ['page'], [filter('page', 'includingRegex', ARTICLE_FILTER)], 'byPage'],
  ];
  const results = await Promise.all(metrics.map(async ([name, dimensions, filters, aggregation]) => {
    const result = await measure(async () => aggregateRows((await search(token, window, dimensions, filters, aggregation)).rows));
    return [name, { ...result, aggregation }];
  }));
  return { window, property: { ...aggregateRows([property]), aggregation: 'byProperty' }, ...Object.fromEntries(results) };
}

async function historicalSeries(token, end) {
  const window = { start: shiftGscDay(end, -69), end };
  const names = ['web', ...JOB_APPEARANCES];
  const series = await Promise.all(names.map(name => measure(async () => {
    const filters = name === 'web' ? [] : [filter('searchAppearance', 'equals', name)];
    const { rows } = await search(token, window, ['date'], filters, 'auto');
    const byWeek = new Map();
    for (const row of rows) {
      const week = mondayOf(row.keys[0]);
      if (!byWeek.has(week)) byWeek.set(week, []);
      byWeek.get(week).push(row);
    }
    return ok(byWeek);
  })));
  const weeks = [];
  for (let monday = mondayOf(window.start); monday <= end; monday = shiftGscDay(monday, 7)) {
    weeks.push({ monday, ...Object.fromEntries(names.map((name, index) => {
      const entry = series[index];
      return [name, entry.status === 'ok' ? aggregateRows(entry.value.get(monday) ?? []) : entry];
    })) });
  }
  const listingWindow = { start: shiftGscDay(end, -20), end };
  const listingPages = await measure(async () => {
    const { rows } = await search(token, listingWindow, ['page'], [filter('searchAppearance', 'equals', 'JOB_LISTING')], 'auto');
    return rows.length ? ok(new Set(rows.filter(row => row.impressions > 0).map(row => row.keys[0])).size) : absent('no_rows_returned');
  });
  return { window, weeks, listingWindow, listingPages, note: 'Date con righe osservate indicate in observedRows. La settimana ai margini può essere parziale.' };
}

async function readGoogle(token, url, options = {}) {
  const response = await fetchGsc(url, {
    ...options, headers: { Authorization: 'Bearer ' + token, ...options.headers },
  });
  if (!response.ok) throw new Error('Google API HTTP ' + response.status);
  return response.json();
}

async function sitemapSummary(token) {
  const { sitemap = [] } = await readGoogle(token, SITEMAPS_URL);
  if (!sitemap.length) return absent('no_submitted_sitemaps_returned');
  const families = new Map();
  const indexes = [];
  for (const entry of sitemap) {
    const url = new URL(entry.path);
    if (url.origin !== GSC_SITE_URL) continue;
    if (entry.isSitemapsIndex) indexes.push({ path: url.pathname, lastDownloaded: entry.lastDownloaded ?? null,
      errors: entry.errors ?? null, warnings: entry.warnings ?? null });
    const name = url.pathname.slice(1).replace(/(-\d{3,})?\.xml$/, '');
    for (const content of entry.contents ?? []) {
      const submitted = Number(content.submitted);
      if (!Number.isSafeInteger(submitted) || submitted < 0) return failure('invalid_sitemap_source');
      families.set(name, (families.get(name) ?? 0) + submitted);
    }
  }
  return ok({ submittedByFamily: Object.fromEntries(families), indexes });
}

export function recentHubLinks(html, hub) {
  const links = new Set();
  for (const match of html.matchAll(/<a\b[^>]*?\shref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    const url = URL.parse(match[1] ?? match[2] ?? match[3], hub);
    if (!url || url.origin !== GSC_SITE_URL || url.search || url.hash ||
        !/^[a-z0-9-]{30,}\/$/.test(url.pathname.split('/').slice(-2).join('/')) ||
        !isJobBoardDetailPath(url.pathname) || isJobBoardCategoryHubPath(url.pathname)) continue;
    links.add(url.href);
  }
  return links;
}

export function summarizeRecentInspections(linkedOnHubs, scanned) {
  const failures = {};
  let inspected = 0;
  let indexed = 0;
  let withJobPostingRich = 0;
  for (const item of scanned) {
    const verdict = item.value?.indexStatusResult?.verdict;
    if (item.status !== 'ok' || !['PASS', 'FAIL', 'NEUTRAL'].includes(verdict)) {
      const reason = item.status === 'ok' ? 'inspection_verdict_undetermined' : item.reason;
      failures[reason] = (failures[reason] ?? 0) + 1;
      continue;
    }
    inspected++;
    if (isIndexedUrlInspection({ verdict })) indexed++;
    if (hasJobPostingRichResult(item.value.richResultsResult)) withJobPostingRich++;
  }

  const status = inspected === scanned.length ? 'ok' : inspected ? 'partial'
    : scanned.some(item => item.status === 'error') ? 'error' : 'missing';
  return {
    status,
    ...(status === 'missing' ? { reason: 'inspection_verdict_undetermined' } : {}),
    value: { linkedOnHubs, sampled: scanned.length, inspected, indexed: inspected ? indexed : null,
      withJobPostingRich: inspected ? withJobPostingRich : null, failures },
  };
}

async function recentJobs(token) {
  const hubs = await Promise.all(JOB_HUBS.map(url => measure(async () => {
    const response = await fetchGsc(url, { headers: { 'User-Agent': 'frontaliere-seo-monday/1.0' } });
    if (!response.ok) throw new Error('Hub HTTP ' + response.status);
    return ok(recentHubLinks(await response.text(), url));
  })));
  if (hubs.some(hub => hub.status !== 'ok')) return failure('incomplete_hub_sample');
  const links = [...new Set(hubs.flatMap(hub => [...hub.value]))];
  const sample = links.slice(0, 30);
  if (!sample.length) return absent('no_candidate_jobs_on_hubs');
  const scanned = [];
  for (let start = 0; start < sample.length; start += 5) {
    scanned.push(...await Promise.all(sample.slice(start, start + 5).map(inspectionUrl => measure(async () => {
      const { inspectionResult } = await readGoogle(token, 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspectionUrl, siteUrl: GSC_SITE_PROPERTY, languageCode: 'en-US' }),
      });
      return ok(inspectionResult);
    }))));
  }
  return summarizeRecentInspections(links.length, scanned);
}

export async function collectMondayMeasurements({ token, asOf, scorecard = collectScorecard }) {
  const today = asOf ?? gscCalendarDay();
  const comparability = { status: 'reconciling', cohort: 'R3-inventario-2026-12-21',
    expectedUrls: 268, verifiedDenominator: null, value: null, reason: 'coorte_storica_non_riconciliata' };
  const metadata = { schemaVersion: 1, asOf: today, source: GSC_SITE_PROPERTY, searchType: 'web', dataState: 'final',
    timezone: 'America/Los_Angeles', r3: comparability };
  if (!token) {
    const unavailable = failure('credentials_unavailable');
    return { ...metadata, windows: unavailable, historical: unavailable, sitemaps: unavailable, recentJobs: unavailable };
  }
  const [windows, sitemaps, recent] = await Promise.all([
    measure(async () => {
      const selection = await selectGscRecoveryWindows(token, { today, days: 28, lookbackDays: 42, fetchImpl: fetchGsc });
      if (!selection.complete || !selection.previous?.complete) return absent('final_windows_unavailable');
      const card = await scorecard({ token, today, select: async () => selection });
      return ok(await Promise.all([card.periods.previous, card.periods.current].map(period => windowMetrics(token, period))));
    }),
    measure(() => sitemapSummary(token)),
    measure(() => recentJobs(token)),
  ]);
  const end = windows.value?.[1]?.window.end;
  const historical = end ? await measure(async () => ok(await historicalSeries(token, end))) : absent('final_windows_unavailable');
  return { ...metadata, windows, historical, sitemaps, recentJobs: recent };
}
