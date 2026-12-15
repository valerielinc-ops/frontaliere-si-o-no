#!/usr/bin/env node
/** December 2026 recovery plan. The weekly artifact contains only Search Console data. */
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { SECTION_LEGACY_TI_PATH } from '../build-plugins/shared/cantonResolvers.mjs';
import launchBaseline from './data/seo-recovery-launch-20261207.json' with { type: 'json' };
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { fetchGsc } from './lib/gsc-fetch.mjs';
import { selectGscRecoveryWindows, fetchGscSearchAnalyticsRows } from './lib/gsc-recovery-source.mjs';
import { gscCalendarDay } from './lib/gsc-final-window.mjs';
import { GSC_READONLY_SCOPE, GSC_SITE_PROPERTY, GSC_SITE_URL } from './lib/gsc-property.mjs';
import { DEFAULT_GA4_PROPERTY_ID, GA4_READONLY_SCOPE, getServiceAccountToken, runGa4ReportPaged } from './lib/ga4-service-account.mjs';
import { buildReportBodies, landingDataQuality } from './landing-value-report.mjs';

const reference = {
  peak: { start: '2026-09-09', end: '2026-10-06', webClicks: 68230, jobListingClicks: 38176, jobListingImpressions: 1028085 },
  launch: { ...launchBaseline.window, webClicks: launchBaseline.property.clicks,
    jobListingClicks: launchBaseline.jobListing.clicks, jobListingImpressions: launchBaseline.jobListing.impressions },
};
export const COHORTS = {
  profession: [`${SECTION_LEGACY_TI_PATH.it}cuochi/`, `${SECTION_LEGACY_TI_PATH.it}infermieri/`, '/lavoro-ticino-autista/', '/lavoro-ticino-infermiere/'],
  employer: [`${SECTION_LEGACY_TI_PATH.it}azienda-eoc-ente-ospedaliero-cantonale/`],
  jobControl: ['/lavoro-ticino-ostetrica/', `${SECTION_LEGACY_TI_PATH.it}case-anziani/`],
  taxTables: ['/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026/', '/guida-frontaliere/imposta-alla-fonte-ticino-tabelle-a-b-c-h/'],
  simulator: ['/', '/calcola-stipendio/'],
  fuel: ['/prezzi-benzina/oggi/', '/prezzi-diesel/oggi/'],
};
const pages = Object.values(COHORTS).flat();
const queries = ['eoc offerte di lavoro', 'offerte lavoro ticino', 'simulazione tasse nuovi frontalieri',
  'tabelle imposte alla fonte 2026 ticino', 'tabella imposta alla fonte 2026'];
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactRegex = (values) => '^(?:' + values.map(escapeRegex).join('|') + ')$';
const filter = (dimension, operator, expression) => ({ dimension, operator, expression });

export function recoveryTargets(clicks) {
  if (!Number.isSafeInteger(clicks) || clicks < 0) throw new Error('Invalid property click total');
  const gap = reference.peak.webClicks - reference.launch.webClicks;
  return {
    recoveredClicks: clicks - reference.launch.webClicks,
    recoveredFraction: (clicks - reference.launch.webClicks) / gap,
    day60Clicks: reference.launch.webClicks + gap / 4,
    day90Clicks: reference.launch.webClicks + gap / 2,
  };
}

async function measureGscWindow(token, window) {
  const request = async (dimensions, filters = []) => {
    const result = await fetchGscSearchAnalyticsRows(token, {
      startDate: window.start, endDate: window.end, type: 'web', dataState: 'final', dimensions,
      ...(filters.length ? { dimensionFilterGroups: [{ filters }] } : {}),
    }, { fetchImpl: fetchGsc });
    return result.rows.map(({ keys = [], clicks, impressions, ctr, position }) => {
      if (keys.length !== dimensions.length || !Number.isSafeInteger(clicks) || clicks < 0 ||
          !Number.isSafeInteger(impressions) || impressions < clicks ||
          !Number.isFinite(ctr) || ctr < 0 || ctr > 1 || !Number.isFinite(position) || position < 0) {
        throw new Error('Invalid Search Console row for ' + dimensions.join(','));
      }
      return { ...Object.fromEntries(dimensions.map((name, index) => [name, keys[index]])), clicks, impressions, ctr, position };
    });
  };
  const monitoredPages = filter('page', 'includingRegex', exactRegex(pages.map(path => GSC_SITE_URL + path)));
  const monitoredQueries = filter('query', 'includingRegex', exactRegex(queries));
  const [property, jobListing, pageRows, domainQueries, pageQueries] = await Promise.all([
    request([]), request([], [filter('searchAppearance', 'equals', 'JOB_LISTING')]), request(['page'], [monitoredPages]),
    request(['query'], [monitoredQueries]), request(['query', 'page'], [monitoredQueries, monitoredPages]),
  ]);
  if (property.length !== 1 || jobListing.length > 1) throw new Error('Missing or ambiguous property total');
  return { window, property: property[0], jobListing: jobListing[0] ?? null, pageRows, domainQueries, pageQueries };
}

async function privateJobHandoffs(token, window) {
  const paths = [...COHORTS.profession, ...COHORTS.employer, ...COHORTS.jobControl];
  const pathFilter = { filter: { fieldName: 'landingPage', inListFilter: {
    values: paths.flatMap(path => [path, path.slice(0, -1)]), caseSensitive: true,
  } } };
  const bodies = buildReportBodies({ dateRange: { startDate: window.start, endDate: window.end } });
  const run = (body, metric) => runGa4ReportPaged({ token, propertyId: process.env.GA4_PROPERTY_ID || DEFAULT_GA4_PROPERTY_ID,
    body: { ...body, metrics: [{ name: metric }],
      dimensionFilter: { andGroup: { expressions: [body.dimensionFilter, pathFilter] } } } });
  const [sessions, events] = await Promise.all([run(bodies.landings, 'sessions'), run(bodies.applies, 'eventCount')]);
  const quality = [...landingDataQuality(sessions, 'sessions'), ...landingDataQuality(events, 'events')];
  const count = (report, path) => report.rows.filter(row => [path, path.slice(0, -1)].includes(row.dimensionValues[0].value))
    .reduce((n, row) => n + Number(row.metricValues[0].value), 0);
  return { window, quality, pages: paths.map(path => {
    const visits = count(sessions, path), handoffs = count(events, path);
    return { path, sessions: visits, handoffs, handoffsPer100: !quality.length && visits > 0 ? 100 * handoffs / visits : null };
  }) };
}

export function compareMeasurements(before, after) {
  const change = (left, right) => left && right ? {
    clicks: right.clicks - left.clicks, impressions: right.impressions - left.impressions,
    relativeClicks: left.clicks ? right.clicks / left.clicks - 1 : null,
  } : null;
  const zeroFilledChange = (left, right) => {
    if (!left && !right) return null;
    const zero = { clicks: 0, impressions: 0 };
    return change(left ?? zero, right ?? zero);
  };
  const by = (rows, key, value) => rows.find(row => row[key] === value);
  return {
    property: change(before.property, after.property),
    jobListing: zeroFilledChange(before.jobListing, after.jobListing),
    pages: Object.fromEntries(pages.map(path => {
      const url = GSC_SITE_URL + path;
      return [path, zeroFilledChange(by(before.pageRows, 'page', url), by(after.pageRows, 'page', url))];
    })),
    // Compute the site's query balance independently of which of its pages rank.
    domainQueries: Object.fromEntries(queries.map(query => [query,
      change(by(before.domainQueries, 'query', query), by(after.domainQueries, 'query', query))])),
  };
}

export async function collectScorecard({ token, today = gscCalendarDay(), ga4Token = null,
  select = selectGscRecoveryWindows, measure = measureGscWindow, handoffs = privateJobHandoffs }) {
  const selected = await select(token, { today, days: 28, lookbackDays: 42, fetchImpl: fetchGsc });
  if (!selected.complete || !selected.previous?.complete) throw new Error(selected.reason || selected.previous?.reason || 'Incomplete Search Console window');
  const windows = { launch: { start: reference.launch.start, end: reference.launch.end },
    previous: selected.previous.window, current: selected.window };
  const measured = new Map();
  for (const window of Object.values(windows)) {
    if (measured.has(window.end)) continue;
    const gsc = window.end === launchBaseline.window.end ? launchBaseline : await measure(token, window);
    measured.set(window.end, { ...gsc,
      ...(ga4Token ? { organicJobHandoffs: await handoffs(ga4Token, window) } : {}) });
  }
  const periods = Object.fromEntries(Object.entries(windows).map(([key, window]) => [key, measured.get(window.end)]));
  return { source: GSC_SITE_PROPERTY, searchType: 'web', dataState: 'final', timezone: 'America/Los_Angeles',
    reference, cohorts: COHORTS, queries, periods,
    previousPeriodChange: compareMeasurements(periods.previous, periods.current),
    changeSinceLaunch: compareMeasurements(periods.launch, periods.current), progress: recoveryTargets(periods.current.property.clicks) };
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' }, 'as-of': { type: 'string' }, 'private-ga4': { type: 'boolean' } } });
  if (!values.out) throw new Error('Usage: --out FILE [--as-of YYYY-MM-DD] [--private-ga4]');
  const token = await getServiceAccountToken([GSC_READONLY_SCOPE]);
  if (!token) throw new Error('Missing read-only Search Console credential');
  const ga4Token = values['private-ga4'] ? await getServiceAccountToken([GA4_READONLY_SCOPE]) : null;
  if (values['private-ga4'] && !ga4Token) throw new Error('Missing read-only GA4 credential');
  const report = await collectScorecard({ token, today: values['as-of'], ga4Token });
  await writeFile(values.out, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}
if (isInvokedDirectly(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
