#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs, promisify } from 'node:util';
import { PANEL_PROMPTS } from './chatgpt-fanout.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { isSettledDate } from './lib/analytics-settled-window.mjs';
import { DEFAULT_GA4_PROPERTY_ID, fetchRetry, getServiceAccountToken } from './lib/ga4-service-account.mjs';
import { GA4_REPORT_TIMEZONE } from './lib/ga4-report-timezone.mjs';
import { fetchGsc } from './lib/gsc-fetch.mjs';
import { assessGscFinalWindow, gscCalendarDay, normalizeGscFirstIncompleteDate, shiftGscDay } from './lib/gsc-final-window.mjs';
import { GSC_READONLY_SCOPE, GSC_SITE_PROPERTY } from './lib/gsc-property.mjs';
import { fetchGscSearchAnalyticsRows } from './lib/gsc-recovery-source.mjs';
import { aggregateRows } from './lib/seo-monday-gsc.mjs';

const REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
const GA_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const GA_QUERY = 'https://analyticsdata.googleapis.com/v1beta/' + DEFAULT_GA4_PROPERTY_ID + ':batchRunReports';
export const GSC_TIMEZONE = 'America/Los_Angeles';
const GSC_FILTERS = [
  ['property', {}],
  ['query2027', { dimensionFilterGroups: [{ filters: [{ dimension: 'query', operator: 'contains', expression: '2027' }] }] }],
  ['articles', { aggregationType: 'byPage', dimensionFilterGroups: [{ filters: [{ dimension: 'page', operator: 'includingRegex',
    expression: '(articoli-|artikel|-articles|articles-|guida-|guide|vita-in-ticino|domande-frequenti|faq)' }] }] }],
];
const googleAuth = scopes => getServiceAccountToken(scopes, { logInfo() {}, logError() {} });

export function monthPeriod(month) {
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Invalid month');
  const start = month + '-01';
  const next = new Date(start + 'T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { month, start, end: shiftGscDay(next.toISOString().slice(0, 10), -1) };
}

export function scheduledPeriod(createdAt) {
  const anchor = new Date(createdAt);
  if (!Number.isFinite(anchor.getTime()) || anchor.getUTCDate() < 8 || anchor.getUTCDate() > 10) {
    throw new Error('Expected run creation on day 8, 9 or 10 UTC');
  }
  const previous = shiftGscDay(anchor.toISOString().slice(0, 8) + '01', -1).slice(0, 7);
  if (previous < '2026-12') throw new Error('Run before first measurement');
  return monthPeriod(previous);
}

async function readGsc(window, now, { auth, search }) {
  const token = await auth([GSC_READONLY_SCOPE]);
  if (!token) throw new Error('auth');
  const today = gscCalendarDay(now);
  if (today <= window.end) throw new Error('not settled');
  const common = { startDate: window.start, endDate: window.end, type: 'web', aggregationType: 'byProperty' };
  const probe = (endDate, dataState) => search(token, { ...common, endDate, dataState, dimensions: ['date'] }, { fetchImpl: fetchGsc });
  const [final, recent] = await Promise.all([probe(window.end, 'final'), probe(today, 'all')]);
  const metadata = normalizeGscFirstIncompleteDate(recent.metadata);
  const coverage = assessGscFinalWindow(window, {
    availableDates: final.rows.map(row => row?.keys?.[0]),
    firstIncompleteDate: metadata.firstIncompleteDate,
    metadataError: metadata.error,
  });
  if (!final.complete || !recent.complete || !coverage.complete) throw new Error('incomplete');
  return Object.fromEntries(await Promise.all(GSC_FILTERS.map(async ([key, options]) => {
    const result = await search(token, { ...common, dataState: 'final', dimensions: [], ...options }, { fetchImpl: fetchGsc });
    if (!result.complete || result.rows.length > 1) throw new Error('incomplete');
    if (result.rows.length === 0 && key !== 'property') return [key, { clicks: 0, impressions: 0, ctr: null, position: null }];
    const aggregated = aggregateRows(result.rows);
    if (aggregated.status !== 'ok') throw new Error('invalid rows');
    const { clicks, impressions, ctr, position } = aggregated.value;
    return [key, { clicks, impressions, ctr, position }];
  })));
}

const source = value => ({ filter: { fieldName: 'sessionSource', stringFilter: { matchType: 'PARTIAL_REGEXP', value } } });
const landing = value => ({ filter: { fieldName: 'landingPage', stringFilter: { matchType: 'PARTIAL_REGEXP', value } } });
const GA_FILTERS = [
  ['total', null],
  ['chatgpt', source('chatgpt')],
  ['chatgptGuideFisco', { andGroup: { expressions: [
    source('chatgpt'),
    { notExpression: landing('^/(?:(?:en|de|fr)/)?(?:cerca-lavoro|find-jobs|jobs-im|jobs-in|trouver-emploi|lavoro|jobs|emploi|offerte)') },
    landing('calcol|calculat|rechner|simulat|stipendio|salary|salaire|lohn|tasse|tax|steuer|impot|artic|blog|guid|faq|domand|question|frage'),
  ] } }],
  ['forum', source('englishforum|swissforum|finanzaonline|fibra\\.click|fiscoetasse|quora|commentcamarche|routard|frontalier\\.org|gutefrage|forum|community|discourse')],
  ['reddit', source('reddit')],
  ['linkedin', source('linkedin')],
  ['youtube', source('youtube|youtu\\.be')],
];

async function readGa4(window, now, { auth, gaFetch }) {
  // Evaluate the repository's processing lag on the property calendar.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: GA4_REPORT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  if (!isSettledDate(window.end, { now: new Date(day + 'T12:00:00Z') })) throw new Error('not settled');
  const token = await auth([GA_SCOPE]);
  if (!token) throw new Error('auth');
  const requests = GA_FILTERS.map(([, dimensionFilter]) => ({
    dateRanges: [{ startDate: window.start, endDate: window.end }],
    metrics: [{ name: 'sessions' }], ...(dimensionFilter ? { dimensionFilter } : {}),
  }));
  // The GA4 batch endpoint accepts at most five reports per request.
  const batches = await Promise.all([requests.slice(0, 5), requests.slice(5)].map(async batch => {
    const response = await gaFetch(GA_QUERY, { method: 'POST', headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
    }, body: JSON.stringify({ requests: batch }) }, 2, 20_000);
    if (!response?.ok) throw new Error('ga4 unavailable');
    const { reports } = await response.json();
    if (!Array.isArray(reports) || reports.length !== batch.length) throw new Error('incomplete');
    return reports;
  }));
  const counts = batches.flat().map((report, index) => {
    if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('invalid report');
    const { metadata, metricHeaders, rows, rowCount } = report;
    if (metadata !== undefined && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))) {
      throw new Error('invalid metadata');
    }
    const sampling = metadata?.samplingMetadatas;
    if (['subjectToThresholding', 'dataLossFromOtherRow'].some(key =>
      metadata && Object.hasOwn(metadata, key) && metadata[key] !== false) ||
        (sampling !== undefined && (!Array.isArray(sampling) || sampling.length > 0))) {
      throw new Error('unmeasurable');
    }
    const hasSessionHeader = Array.isArray(metricHeaders) && metricHeaders.length === 1 &&
      metricHeaders[0]?.name === 'sessions' &&
      (metricHeaders[0].type === undefined || metricHeaders[0].type === 'TYPE_INTEGER');
    // GA4 may omit rowCount, rows and metricHeaders for a valid empty filtered report.
    const empty = (rows === undefined || (Array.isArray(rows) && rows.length === 0)) &&
      (rowCount === undefined || rowCount === 0) &&
      ['totals', 'minimums', 'maximums', 'dimensionHeaders'].every(key =>
        !Object.hasOwn(report, key) || (Array.isArray(report[key]) && report[key].length === 0));
    if (index > 0 && empty && metadata?.timeZone === GA4_REPORT_TIMEZONE &&
        (metricHeaders === undefined || hasSessionHeader)) return 0;
    const values = rows?.[0]?.metricValues;
    const value = values?.[0]?.value;
    if (!hasSessionHeader || rowCount !== 1 || !Array.isArray(rows) || rows.length !== 1 ||
        !Array.isArray(values) || values.length !== 1 || typeof value !== 'string' ||
        !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('invalid rows');
    return Number(value);
  });
  const totals = Object.fromEntries(GA_FILTERS.map(([key], index) => [key, counts[index]]));
  if (counts.some(count => count > totals.total) || totals.chatgptGuideFisco > totals.chatgpt) throw new Error('invalid counts');
  return totals;
}

export async function collectMonth(window, { now = new Date(), auth = googleAuth,
  search = fetchGscSearchAnalyticsRows, gaFetch = fetchRetry } = {}) {
  const settled = async (reader, timezone) => {
    try {
      return { status: 'ok', timezone, value: await reader(window, now, { auth, search, gaFetch }) };
    } catch {
      return { status: 'unavailable', timezone };
    }
  };
  const [gsc, ga4] = await Promise.all([settled(readGsc, GSC_TIMEZONE), settled(readGa4, GA4_REPORT_TIMEZONE)]);
  return { ...window, gsc, ga4 };
}

const marker = month => '<!-- seo-e5:' + month + ' -->';
const complete = '<!-- seo-e5:complete -->';
const checkpointPrefix = '<!-- seo-e5:report ';
const title = month => '[SEO coordinatore] Pannello prompt ' + month;

function showGsc(result) {
  const names = { property: 'Proprietà', query2027: 'Query 2027', articles: 'Guide e articoli' };
  return GSC_FILTERS.map(([key]) => {
    const { clicks, impressions, ctr, position } = result[key];
    if (!Number.isSafeInteger(clicks) || clicks < 0 || !Number.isSafeInteger(impressions) || impressions < clicks ||
        (impressions > 0 && (!Number.isFinite(ctr) || ctr !== clicks / impressions ||
        !Number.isFinite(position) || position < 0)) || (!impressions && (ctr !== null || position !== null))) {
      throw new Error('Invalid GSC metrics');
    }
    return '- ' + names[key] + ' · ' + clicks + ' clic, ' + impressions + ' impressioni, CTR ' +
      (ctr === null ? '—' : (100 * ctr).toFixed(2) + '%') + ', posizione ' + (position === null ? '—' : position.toFixed(1));
  });
}

export function issueBody(window, report) {
  let finished = false;
  const metrics = [];
  let checkpoint;
  if (report) {
    if (report.month !== window.month || report.start !== window.start || report.end !== window.end ||
        report.gsc?.timezone !== GSC_TIMEZONE || report.ga4?.timezone !== GA4_REPORT_TIMEZONE ||
        ![report.gsc, report.ga4].every(source => ['ok', 'unavailable'].includes(source.status))) throw new Error('Invalid monthly report');
    if (report.gsc.status === 'ok') metrics.push(...showGsc(report.gsc.value));
    else metrics.push('- GSC non disponibile. Il recupero rimane aperto.');
    if (report.ga4.status === 'ok') {
      const n = report.ga4.value;
      if (!GA_FILTERS.every(([key]) => Number.isSafeInteger(n[key]) && n[key] >= 0 && n[key] <= n.total) ||
          n.chatgptGuideFisco > n.chatgpt) throw new Error('Invalid GA4 metrics');
      metrics.push('- GA4 · sessioni totali ' + n.total + ', ChatGPT ' + n.chatgpt + ' (guide e fisco ' + n.chatgptGuideFisco +
        '), forum ' + n.forum + ', Reddit ' + n.reddit + ', LinkedIn ' + n.linkedin + ', YouTube ' + n.youtube + '.');
    } else metrics.push('- GA4 non disponibile. Il recupero rimane aperto.');
    // Encode only validated fields from the collectors, not the input object.
    const gsc = report.gsc.status === 'ok' ? Object.fromEntries(GSC_FILTERS.map(([key]) =>
      [key, Object.fromEntries(['clicks', 'impressions', 'ctr', 'position'].map(metric => [metric, report.gsc.value[key][metric]]))])) : undefined;
    const ga4 = report.ga4.status === 'ok' ? Object.fromEntries(GA_FILTERS.map(([key]) => [key, report.ga4.value[key]])) : undefined;
    checkpoint = checkpointPrefix + JSON.stringify({ gsc, ga4 }) + ' -->';
    finished = report.gsc.status === 'ok' && report.ga4.status === 'ok';
  }
  return [
    marker(window.month), ...(finished ? [complete] : []), ...(checkpoint ? [checkpoint] : []),
    '## Rilevazione mensile', '',
    'Esegui i 20 prompt su ChatGPT con ricerca, Gemini o AI Mode, Perplexity e la scheda Forum di Google.',
    'Salva una copia della griglia nella cartella del mese e annota citazioni, URL, domini e thread.',
    'Se manca, aggiungi alla griglia una colonna con intestazione esatta video_brevi(s/n).',
    'Inserisci s se il blocco è presente e n se è assente. Lascia vuoti gli esiti non determinabili.', '',
    ...PANEL_PROMPTS.map(([id, language, prompt]) => '- ' + id + ' (' + language + ') · ' + prompt),
    '', 'Salva le singole risposte ChatGPT dal campo Response di DevTools come 01.json … 20.json (anche SSE).',
    'Dalla root del sito esegui questo comando. Directory, output e risposte restano nella cartella privata del piano.', '',
    '```sh',
    'piano="$HOME/.config/frontaliere/piano-forum-ai-2026-12-21"',
    'mese="$piano/dati/chatgpt/' + window.month + '"',
    'node scripts/chatgpt-fanout.mjs --dir "$mese" --griglia "$mese/griglia-prompt.csv" --out "$mese/fanout.json"',
    '```', '', 'Segnala in questa issue la disponibilità del pannello senza allegare le risposte grezze.',
    '', '## Misure automatiche', '',
    'Periodo ' + window.start + '–' + window.end + ' incluso. GSC Web finale (' + GSC_SITE_PROPERTY + ', ' + GSC_TIMEZONE +
      '). GA4 (' + DEFAULT_GA4_PROPERTY_ID + ', ' + GA4_REPORT_TIMEZONE + ').', '',
    ...(metrics.length ? metrics : ['Raccolta delle due fonti in attesa.']), '',
  ].join('\n');
}

export async function syncIssue(window, report, github) {
  const matches = (await github.list()).filter(issue => issue.user?.login === 'github-actions[bot]' &&
    issue.title === title(window.month) && issue.body?.startsWith(marker(window.month) + '\n') && !issue.pull_request);
  if (matches.length > 1) throw new Error('Duplicate monthly issue');
  const existing = matches[0];
  if (existing?.body.split('\n')[1] === complete) return 'complete';
  let next = report;
  const stored = existing?.body.split('\n')[1];
  if (report && stored?.startsWith(checkpointPrefix) && stored.endsWith(' -->')) {
    const previous = JSON.parse(stored.slice(checkpointPrefix.length, -4));
    next = { ...report };
    for (const key of ['gsc', 'ga4']) {
      if (report[key]?.status === 'unavailable' && previous[key]) {
        next[key] = { status: 'ok', timezone: report[key].timezone, value: previous[key] };
      }
    }
  }
  const body = issueBody(window, next);
  if (!existing) {
    await github.create(title(window.month), body);
    return 'created';
  }
  if (report && body !== existing.body) {
    await github.update(existing.number, body);
    return 'updated';
  }
  return 'unchanged';
}

function githubClient() {
  if (process.env.GITHUB_REPOSITORY !== REPOSITORY || process.env.GITHUB_EVENT_NAME !== 'schedule') throw new Error('Scheduled repository only');
  const gh = async args => (await promisify(execFile)('gh', args, { timeout: 90_000, maxBuffer: 16 * 1024 * 1024 })).stdout;
  const endpoint = 'repos/' + REPOSITORY + '/issues';
  return {
    list: async () => JSON.parse(await gh(['api', '--paginate', '--slurp', '-X', 'GET', endpoint,
      '-f', 'state=all', '-f', 'creator=github-actions[bot]', '-F', 'per_page=100'])).flat(),
    create: (name, body) => gh(['api', '-X', 'POST', endpoint, '-f', 'title=' + name, '-f', 'body=' + body]),
    update: (number, body) => {
      if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid issue number');
      return gh(['api', '-X', 'PATCH', endpoint + '/' + number, '-f', 'body=' + body]);
    },
  };
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      'created-at': { type: 'string' }, month: { type: 'string' }, out: { type: 'string' }, report: { type: 'string' },
      'dry-run': { type: 'boolean' }, remind: { type: 'boolean' }, deliver: { type: 'boolean' },
    } });
    const { remind, deliver, out, report } = values;
    if (remind && deliver || values['dry-run'] && (remind || deliver) || values.month && !values['dry-run']) throw new Error('Invalid mode');
    const window = values.month ? monthPeriod(values.month) : scheduledPeriod(values['created-at']);
    if (remind || deliver) {
      await syncIssue(window, deliver ? JSON.parse(await readFile(report, 'utf8')) : null, githubClient());
    } else {
      if (!out) throw new Error('Missing report path');
      const data = await collectMonth(window);
      await writeFile(out, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
  } catch {
    console.error('E5 interrotto. Verificare input, accessi e stato della issue mensile.');
    process.exitCode = 1;
  }
}
