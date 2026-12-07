import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { readFile } from 'node:fs/promises';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import { fetchGsc } from './lib/gsc-fetch.mjs';
import { selectWeeklySeoPage } from './lib/seo-weekly-selection.mjs';
import {
  assessGscFinalWindow,
  gscCalendarDay,
  normalizeGscFirstIncompleteDate,
  selectLatestGscFinalWindow,
  shiftGscDay,
} from './lib/gsc-final-window.mjs';

const PROPERTY = 'sc-domain:frontaliereticino.ch';
const ORIGIN = 'https://frontaliereticino.ch';
const DAYS = 56;
const ROW_LIMIT = 25_000;
const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const COUNTRY = { dimension: 'country', operator: 'equals', expression: 'ita' };

export const PAGES = [
  {
    id: 'spesa-alimentare-svizzera-italia-convieni-frontaliere',
    route: '/articoli-svizzera/spesa-alimentare-svizzera-italia-convieni-frontaliere/',
    corpus: 'ch',
    action: 'snippet',
    intent: /\b(?:spesa|supermercat\w*|prezzi alimentari)\b/u,
  },
  {
    id: 'frontaliere-assicurazione-auto-svizzera-italia',
    route: '/articoli-frontaliere/frontaliere-assicurazione-auto-svizzera-italia/',
    corpus: 'frontaliere',
    action: 'snippet',
    requiresSources: true,
    intent: /\b(?:assicurazione auto|rc auto|polizza auto)\b/u,
  },
  {
    id: 'stipendio-magazziniere-frontaliere-ticino',
    route: '/articoli-frontaliere/stipendio-magazziniere-frontaliere-ticino/',
    corpus: 'frontaliere',
    action: 'internal-link',
    intent: /\b(?:stipendio|salario|retribuzione|guadagna)\b/u,
  },
];

async function searchAnalytics(token, { state = 'final', window, dimensions, page }) {
  const filters = [COUNTRY];
  if (page) {
    filters.push({ dimension: 'page', operator: 'equals', expression: ORIGIN + page });
  }
  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(PROPERTY)}/searchAnalytics/query`;
  const response = await fetchGsc(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      startDate: window.start,
      endDate: window.end,
      type: 'web',
      dataState: state,
      dimensions,
      dimensionFilterGroups: [{ filters }],
      rowLimit: ROW_LIMIT,
    }),
  });
  if (!response.ok) throw new Error(`Search Console returned HTTP ${response.status}`);
  const data = await response.json();
  if (data.rows?.length >= ROW_LIMIT) throw new Error('Search Console response reached the row limit');
  return data;
}

function metrics(row) {
  if (!row) return null;
  const { clicks, impressions, ctr, position } = row;
  if (![clicks, impressions, ctr, position].every(Number.isFinite) ||
      clicks < 0 || impressions < clicks || ctr < 0 || ctr > 1 || position < 1) {
    throw new Error('Invalid Search Console metrics');
  }
  return { clicks, impressions, ctr, position };
}

function matchingIntent(rows, intent) {
  return rows.reduce((total, row) => {
    const query = row.keys[0].normalize('NFKC').toLowerCase();
    return intent.test(query) ? total + metrics(row).impressions : total;
  }, 0);
}

export async function collectWeeklyGsc(now = new Date()) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
    || await readFile(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8');
  const token = await getServiceAccountAccessToken(JSON.parse(serviceAccount), SCOPE);

  const today = gscCalendarDay(now);
  const lookbackDays = 2 * DAYS + 14;
  const probe = { start: shiftGscDay(today, 1 - lookbackDays), end: today };
  const [final, all] = await Promise.all([
    searchAnalytics(token, { window: probe, dimensions: ['date'] }),
    searchAnalytics(token, { window: probe, dimensions: ['date'], state: 'all' }),
  ]);
  const metadata = normalizeGscFirstIncompleteDate(all.metadata);
  const proof = {
    availableDates: (final.rows ?? []).map(row => row.keys[0]),
    firstIncompleteDate: metadata.firstIncompleteDate,
    metadataError: metadata.error,
  };
  const current = selectLatestGscFinalWindow({ today, days: DAYS, lookbackDays, ...proof });
  if (!current.complete) throw new Error(current.reason);
  const previousWindow = {
    start: shiftGscDay(current.window.start, -DAYS),
    end: shiftGscDay(current.window.start, -1),
  };
  const previous = assessGscFinalWindow(previousWindow, proof);
  const pages = await Promise.all(PAGES.map(async page => {
    const request = { page: page.route, window: current.window };
    const [totals, queries, devices, baseline] = await Promise.all([
      searchAnalytics(token, { ...request, dimensions: ['page'] }),
      searchAnalytics(token, { ...request, dimensions: ['query'] }),
      searchAnalytics(token, { ...request, dimensions: ['device'] }),
      previous.complete
        ? searchAnalytics(token, { ...request, window: previousWindow, dimensions: ['page'] })
        : null,
    ]);
    return {
      id: page.id,
      url: ORIGIN + page.route,
      current: metrics(totals.rows?.[0]),
      previous: metrics(baseline?.rows?.[0]),
      devices: Object.fromEntries((devices.rows ?? []).map(row => [row.keys[0], metrics(row)])),
      disclosedQueryImpressions: (queries.rows ?? []).reduce((sum, row) => sum + metrics(row).impressions, 0),
      matchingIntentImpressions: matchingIntent(queries.rows ?? [], page.intent),
    };
  }));

  return {
    property: PROPERTY,
    country: COUNTRY.expression,
    type: 'web',
    dataState: 'final',
    retrievedAt: now.toISOString(),
    currentWindow: current.window,
    previousWindow: previous.complete ? previousWindow : null,
    firstIncompleteDate: metadata.firstIncompleteDate,
    pages,
  };
}

if (isInvokedDirectly(import.meta.url)) {
  const snapshot = await collectWeeklyGsc();
  const decision = selectWeeklySeoPage({ queue: PAGES, snapshot });
  console.log(JSON.stringify({ schemaVersion: 1, snapshot, decision }, null, 2));
}
