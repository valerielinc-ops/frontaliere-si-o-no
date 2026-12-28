import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { withSingleFlightLockAsync } from './lib/single-flight-lock.mjs';
import { fetchRemoteConfigTemplate } from './load-rc-env.mjs';
import {
  CARD_ATTEMPT_MIN_ORDERS, CARD_ATTEMPT_WINDOW_MS, countOpenedOrders, evaluateExplicitCheckoutStalls,
  readPaymentRecords, reconcilePayments, writePaymentsHealth,
} from './lib/payments-health-data.mjs';

const MINUTE_MS = 60_000;
const WINDOW_MS = 48 * 60 * MINUTE_MS;
const PAYMENT_SUCCESS_WINDOW_MS = 5 * 24 * 60 * MINUTE_MS;
const TIMEOUT_MS = 10_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const SUMUP_ORIGIN = 'https://api.sumup.com';
const REFUND_STATES = ['pending', 'requires_action', 'succeeded', 'failed', 'canceled'];
const DISPUTE_STATES = [
  'warning_needs_response', 'warning_under_review', 'warning_closed',
  'needs_response', 'under_review', 'appeal_needs_response', 'appeal_under_review',
  'won', 'lost', 'prevented',
];
const SUMUP_STATES = ['OPEN', 'PENDING', 'PAID', 'FAILED', 'EXPIRED', 'CANCELLED'];
const SUMUP_TYPES = ['REFUND', 'CHARGE_BACK'];

class CollectorError extends Error {
  constructor(source, code) {
    super(`${source}: ${code}`);
    this.code = `${source}.${code}`;
  }
}

function fail(source, code) {
  throw new CollectorError(source, code);
}

function identifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/u.test(value);
}

function reference(value, max = 200) {
  return typeof value === 'string' && value.length <= max && /^[A-Za-z0-9_~-]+$/u.test(value)
    ? value : null;
}

function windowStart(source, secret, nowMs, fetchImpl) {
  if (typeof secret !== 'string' || !secret.trim() || typeof fetchImpl !== 'function'
      || !Number.isSafeInteger(nowMs) || nowMs < WINDOW_MS || nowMs > 8.64e15) {
    fail(source, 'invalid_scope');
  }
  return nowMs - WINDOW_MS;
}

async function requestJson(source, fetchImpl, url, secret, options = {}) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new CollectorError(source, 'timeout'));
      controller.abort();
    }, TIMEOUT_MS);
  });
  const request = async () => {
    let response;
    try {
      response = await fetchImpl(url, {
        ...options,
        headers: { ...options.headers, Authorization: `Bearer ${secret}` },
        redirect: 'error',
        signal: controller.signal,
      });
    } catch {
      fail(source, 'request_failed');
    }
    if (!response?.ok || response.redirected) fail(source, 'http_error');
    try {
      const body = await response.json();
      if (body && typeof body === 'object' && (Array.isArray(body) === (source === 'firestore.query'))) return body;
    } catch {
      // Provider error bodies and parse exceptions can contain sensitive data.
    }
    fail(source, 'invalid_response');
  };
  try {
    return await Promise.race([request(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function stripeList(request, resource, label, start, end, filters, project) {
  const source = `stripe.${label}`;
  const url = new URL(resource, 'https://api.stripe.com');
  const lower = Math.ceil(start / 1000);
  const upper = Math.floor(end / 1000);
  url.search = new URLSearchParams({
    limit: String(PAGE_SIZE), 'created[gte]': String(lower), 'created[lte]': String(upper),
    ...filters,
  }).toString();
  const seen = new Set();
  const results = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await request(source, new URL(url));
    if (!Array.isArray(body.data) || typeof body.has_more !== 'boolean'
        || body.data.length > PAGE_SIZE) fail(source, 'invalid_response');
    for (const row of body.data) {
      if (!identifier(row?.id) || !Number.isSafeInteger(row.created)) fail(source, 'invalid_response');
      if (seen.has(row.id)) fail(source, 'pagination_stalled');
      seen.add(row.id);
      if (row.created >= lower && row.created <= upper) results.push(project(row, source));
    }
    if (!body.has_more) return results;
    const cursor = body.data.at(-1)?.id;
    if (!cursor) fail(source, 'pagination_stalled');
    url.searchParams.set('starting_after', cursor);
  }
  fail(source, 'page_limit');
}

function stripeCheckout(row, source, expectedStatus) {
  if (![expectedStatus].flat().includes(row.status)) fail(source, 'invalid_response');
  const product = row.metadata?.product;
  const orderId = reference(row.metadata?.orderId);
  const serviceId = reference(row.metadata?.serviceId);
  const clientReferenceId = reference(row.client_reference_id);
  const knownReference = product === 'application_concierge' ? serviceId : orderId;
  return {
    id: row.id,
    created: row.created,
    status: row.status,
    paymentStatus: ['paid', 'unpaid', 'no_payment_required'].includes(row.payment_status)
      ? row.payment_status : 'unknown',
    product: ['assisted_application', 'application_concierge', 'consulting'].includes(product)
      ? product : product == null ? null : 'other',
    reader: row.metadata?.plan === 'reader_noads',
    publisher: product == null && !row.metadata?.readerUid && Boolean(reference(row.metadata?.publisherUid)),
    referenceConflict: (product === 'consulting' && row.metadata?.orderId != null && !orderId)
      || Boolean(knownReference && row.client_reference_id != null && clientReferenceId !== knownReference),
    orderId,
    serviceId,
    clientReferenceId: knownReference && clientReferenceId === knownReference ? clientReferenceId : null,
  };
}

function countByStatus(rows, knownStates) {
  const counts = Object.fromEntries([...knownStates, 'unknown'].map((state) => [state, 0]));
  for (const row of rows) counts[row.status]++;
  return counts;
}

function stripeStatus(row, states) {
  return { id: row.id, created: row.created, status: states.includes(row.status) ? row.status : 'unknown' };
}

export async function collectStripeSignals({ apiKey, nowMs, fetchImpl = globalThis.fetch, onIncomplete } = {}) {
  const start = windowStart('stripe', apiKey, nowMs, fetchImpl);
  const request = (source, url) => requestJson(source, fetchImpl, url, apiKey);
  const list = (resource, label, ...args) => {
    const result = stripeList(request, resource, label, ...args);
    return onIncomplete ? result.catch((error) => {
      onIncomplete(error instanceof CollectorError ? error.code : `stripe.${label}.unavailable`);
      return null;
    }) : result;
  };
  const [failedEvents, staleOpenCheckouts, refunds, disputes, completeCheckouts, expiredCheckouts] = await Promise.all([
    list('/v1/events', 'events', start, nowMs - 15 * MINUTE_MS,
      { delivery_success: 'false' }, (row) => ({ id: row.id, created: row.created })),
    list('/v1/checkout/sessions', 'open_checkouts', start, nowMs - 60 * MINUTE_MS,
      { status: 'open' }, (row, source) => stripeCheckout(row, source, 'open')),
    list('/v1/refunds', 'refunds', start, nowMs, {}, (row) => stripeStatus(row, REFUND_STATES)),
    list('/v1/disputes', 'disputes', start, nowMs, {}, (row) => stripeStatus(row, DISPUTE_STATES)),
    list('/v1/checkout/sessions', 'complete_checkouts', start, nowMs,
      { status: 'complete' }, (row, source) => stripeCheckout(row, source, 'complete')),
    onIncomplete && list('/v1/checkout/sessions', 'expired_checkouts', start, nowMs,
      { status: 'expired' }, (row, source) => stripeCheckout(row, source, 'expired')),
  ]);
  return {
    counts: {
      failedEvents: failedEvents?.length ?? null,
      staleOpenCheckouts: staleOpenCheckouts?.length ?? null,
      refunds: refunds && countByStatus(refunds, REFUND_STATES),
      disputes: disputes && countByStatus(disputes, DISPUTE_STATES),
    },
    details: { failedEvents, staleOpenCheckouts, refunds, disputes, completeCheckouts, ...(onIncomplete && { expiredCheckouts }) },
  };
}

function sumUpNext(source, links, initialUrl, pageLength) {
  if (links === undefined && pageLength < PAGE_SIZE) return null;
  if (!Array.isArray(links) || links.some((link) => typeof link?.rel !== 'string')) {
    fail(source, 'invalid_pagination');
  }
  const next = links.filter((link) => link.rel === 'next');
  if (next.length === 0) return null;
  const href = next[0].href;
  if (next.length !== 1 || typeof href !== 'string' || !href || /[\s#\\]/u.test(href)) {
    fail(source, 'invalid_pagination');
  }
  let candidate;
  try {
    if (href.startsWith('https://') || href.startsWith('/')) {
      candidate = new URL(href, initialUrl);
    } else {
      candidate = new URL(initialUrl);
      candidate.search = href;
    }
  } catch {
    fail(source, 'invalid_pagination');
  }
  if (candidate.origin !== SUMUP_ORIGIN || candidate.pathname !== initialUrl.pathname
      || candidate.username || candidate.password || candidate.hash) fail(source, 'invalid_pagination');

  const params = candidate.searchParams;
  for (const name of new Set(params.keys())) {
    const values = params.getAll(name);
    const original = initialUrl.searchParams.getAll(name);
    if (original.length && JSON.stringify([...values].sort()) === JSON.stringify([...original].sort())) continue;
    if (['oldest_ref', 'newest_ref'].includes(name) && values.length === 1 && identifier(values[0])) continue;
    fail(source, 'invalid_pagination');
  }
  if (params.has('oldest_ref') === params.has('newest_ref')) fail(source, 'invalid_pagination');
  for (const name of new Set(initialUrl.searchParams.keys())) {
    if (!params.has(name)) {
      for (const value of initialUrl.searchParams.getAll(name)) params.append(name, value);
    }
  }
  params.sort();
  return candidate;
}

async function sumUpHistory(request, merchantCode, start, nowMs, mode = 'transactions') {
  const source = `sumup.${mode}`;
  const typedCardOnly = mode === 'typed_card_attempts';
  const changedPayments = mode === 'changed_payments';
  const successfulOnly = mode === 'successful_payments' || changedPayments;
  const types = mode === 'transactions' ? SUMUP_TYPES : ['PAYMENT'];
  const initialUrl = new URL(`/v2.1/merchants/${merchantCode}/transactions/history`, SUMUP_ORIGIN);
  initialUrl.search = new URLSearchParams({
    limit: String(PAGE_SIZE), order: 'descending',
    [changedPayments ? 'changes_since' : 'oldest_time']: new Date(start).toISOString(),
    newest_time: new Date(nowMs).toISOString(),
  }).toString();
  for (const type of types) initialUrl.searchParams.append('types[]', type);
  // History includes failed attempts. No success/status filter is applied.
  if (typedCardOnly) initialUrl.searchParams.append('entry_modes[]', 'customer entry');
  initialUrl.searchParams.sort();
  const seen = new Set();
  const counts = Object.fromEntries(types.map((type) => [type, 0]));
  let url = initialUrl;
  for (let page = 0; page < MAX_PAGES; page++) {
    if (seen.has(url.href)) fail(source, 'pagination_stalled');
    seen.add(url.href);
    const body = await request(source, url);
    if (!Array.isArray(body.items) || body.items.length > PAGE_SIZE) fail(source, 'invalid_response');
    for (const row of body.items) {
      const timestamp = typeof row?.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
      if (!Number.isFinite(timestamp) || (row.merchant_code != null && row.merchant_code !== merchantCode)) {
        fail(source, 'invalid_response');
      }
      if (timestamp >= nowMs || (changedPayments ? timestamp >= start : timestamp < start)) continue;
      if (!types.includes(row.type) || (typedCardOnly && row.entry_mode !== 'customer entry')) {
        fail(source, 'invalid_response');
      }
      // Card registration can be reported as a PAYMENT without collecting money.
      if (typedCardOnly && (row.amount === 0 || row.product_summary === 'Candidatura assistita: registrazione carta')) continue;
      if (successfulOnly) {
        if (!['SUCCESSFUL', 'REFUNDED', 'PENDING', 'FAILED', 'CANCELLED'].includes(row.status)
            || !Number.isFinite(row.amount) || row.amount < 0) fail(source, 'invalid_response');
        if (!['SUCCESSFUL', 'REFUNDED'].includes(row.status) || row.amount === 0
            || row.product_summary === 'Candidatura assistita: registrazione carta') continue;
      }
      counts[row.type]++;
    }
    url = sumUpNext(source, body.links, initialUrl, body.items.length);
    if (!url) return counts;
  }
  fail(source, 'page_limit');
}

async function sumUpCheckouts(request, merchantCode, ids, onIncomplete) {
  const source = 'sumup.checkouts';
  const checkouts = [];
  const checkout = async (id) => {
    const row = await request(source, new URL(`/v0.1/checkouts/${id}`, SUMUP_ORIGIN));
    if (row.id !== id || (row.merchant_code != null && row.merchant_code !== merchantCode)) {
      fail(source, 'checkout_mismatch');
    }
    const rawStatus = typeof row.status === 'string' ? row.status.trim() : '';
    const status = /^[A-Za-z]+$/u.test(rawStatus) ? rawStatus.toUpperCase() : '';
    const timestamp = typeof row.date === 'string' ? Date.parse(row.date) : NaN;
    return {
      id,
      status: SUMUP_STATES.includes(status) ? status : 'unknown',
      createdMs: Number.isFinite(timestamp) ? timestamp : null,
      checkoutReference: reference(row.checkout_reference, 64),
      transactionEvidence: !Array.isArray(row.transactions) ? 'unknown'
        : row.transactions.length === 0 ? 'empty'
          : row.transactions.some((item) => identifier(item?.id)) ? 'present' : 'unknown',
    };
  };
  for (let offset = 0; offset < ids.length; offset += 4) {
    const batch = await Promise.all(ids.slice(offset, offset + 4).map((id) => {
      const result = checkout(id);
      return onIncomplete ? result.catch((error) => {
        onIncomplete(error instanceof CollectorError ? error.code : 'sumup.checkouts.unavailable');
        return null;
      }) : result;
    }));
    checkouts.push(...batch.filter(Boolean));
  }
  return checkouts;
}

const STRIPE_LOOKUP_LIMIT = 50;

// The app row can be modified inside the window while its session was created
// before it, so the listings above never see it: read those sessions by id.
export async function lookupStripeCheckouts({ apiKey, ids, nowMs, fetchImpl = globalThis.fetch, onIncomplete } = {}) {
  const source = 'stripe.checkout_lookup';
  windowStart(source, apiKey, nowMs, fetchImpl);
  const unique = [...new Set(ids)].filter(identifier);
  if (unique.length > STRIPE_LOOKUP_LIMIT) onIncomplete?.(`${source}.lookup_limit`);
  const rows = [];
  const lookup = async (id) => {
    const row = await requestJson(source, fetchImpl, new URL(`/v1/checkout/sessions/${id}`, 'https://api.stripe.com'), apiKey);
    if (row.id !== id || !Number.isSafeInteger(row.created)) fail(source, 'invalid_response');
    return stripeCheckout(row, source, ['open', 'complete', 'expired']);
  };
  const targets = unique.slice(0, STRIPE_LOOKUP_LIMIT);
  for (let offset = 0; offset < targets.length; offset += 4) {
    const batch = await Promise.all(targets.slice(offset, offset + 4).map((id) => lookup(id).catch((error) => {
      if (!onIncomplete) throw error;
      onIncomplete(error instanceof CollectorError ? error.code : `${source}.unavailable`);
      return null;
    })));
    rows.push(...batch.filter(Boolean));
  }
  return rows;
}

export async function collectSumUpSignals({ apiKey, merchantCode, checkoutIds, nowMs, fetchImpl = globalThis.fetch, onIncomplete } = {}) {
  const start = windowStart('sumup', apiKey, nowMs, fetchImpl);
  if (!identifier(merchantCode) || !Array.isArray(checkoutIds)) fail('sumup', 'invalid_scope');
  const ids = [...new Set(checkoutIds)];
  if (!ids.every(identifier)) fail('sumup.checkouts', 'invalid_scope');
  if (ids.length > 200) fail('sumup.checkouts', 'checkout_limit');
  const request = (source, url) => requestJson(source, fetchImpl, url, apiKey);
  const read = (result) => onIncomplete ? result.catch((error) => {
    onIncomplete(error instanceof CollectorError ? error.code : 'sumup.unavailable');
    return null;
  }) : result;
  const [transactions, checkouts] = await Promise.all([
    read(sumUpHistory(request, merchantCode, start, nowMs)),
    sumUpCheckouts(request, merchantCode, ids, onIncomplete),
  ]);
  return {
    counts: {
      refunds: transactions?.REFUND ?? null,
      chargebacks: transactions?.CHARGE_BACK ?? null,
      checkouts: checkouts && countByStatus(checkouts, SUMUP_STATES),
    },
    details: { checkouts },
  };
}

export async function countSumUpWebhookFailures({ accessToken, nowMs, fetchImpl = globalThis.fetch } = {}) {
  const source = 'cloud_logging.sumup_webhook';
  const start = windowStart(source, accessToken, nowMs, fetchImpl);
  const url = new URL('https://logging.googleapis.com/v2/entries:list');
  const query = {
    resourceNames: ['projects/frontaliere-ticino'],
    filter: [
      'resource.type="cloud_run_revision"',
      'resource.labels.service_name="sumupassistedapplicationwebhook"',
      'logName="projects/frontaliere-ticino/logs/run.googleapis.com%2Frequests"',
      'httpRequest.status>=500',
      `timestamp >= "${new Date(start).toISOString()}"`,
      `timestamp <= "${new Date(nowMs).toISOString()}"`,
    ].join(' AND '),
    pageSize: PAGE_SIZE,
  };
  let count = 0;
  const seen = new Set();
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await requestJson(source, fetchImpl, url, accessToken, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(query),
    });
    const entries = body.entries === undefined ? [] : body.entries;
    if (!Array.isArray(entries)) fail(source, 'invalid_response');
    count += entries.length;
    const token = body.nextPageToken;
    if (token === undefined || token === '') return count;
    if (typeof token !== 'string' || !token.trim()) fail(source, 'invalid_pagination');
    if (seen.has(token)) fail(source, 'pagination_stalled');
    seen.add(token);
    query.pageToken = token;
  }
  fail(source, 'page_limit');
}

const PROJECT = 'frontaliere-ticino';
const OPEN_DISPUTES = [
  'warning_needs_response', 'warning_under_review', 'needs_response', 'under_review',
  'appeal_needs_response', 'appeal_under_review',
];

async function collectStripePaymentSuccess({ apiKey, nowMs, fetchImpl }) {
  windowStart('stripe.successful_payments', apiKey, nowMs, fetchImpl);
  const request = (source, url) => requestJson(source, fetchImpl, url, apiKey);
  const paid = await stripeList(request, '/v1/events', 'successful_payments',
    nowMs - PAYMENT_SUCCESS_WINDOW_MS, nowMs, { type: 'payment_intent.succeeded' }, (event, source) => {
      const intent = event.data?.object;
      if (event.type !== 'payment_intent.succeeded' || typeof event.livemode !== 'boolean'
          || intent?.status !== 'succeeded' || !Number.isSafeInteger(intent.amount_received)
          || intent.amount_received < 0) fail(source, 'invalid_response');
      return event.livemode && intent.amount_received > 0;
    });
  return paid.includes(true);
}

async function collectSumUpPaymentSuccess({ apiKey, merchantCode, nowMs, fetchImpl }) {
  windowStart('sumup.successful_payments', apiKey, nowMs, fetchImpl);
  if (!identifier(merchantCode)) fail('sumup.successful_payments', 'invalid_scope');
  const request = (source, url) => requestJson(source, fetchImpl, url, apiKey);
  const history = await sumUpHistory(
    request, merchantCode, nowMs - PAYMENT_SUCCESS_WINDOW_MS, nowMs, 'successful_payments',
  );
  if (history.PAYMENT > 0) return true;

  // Updates to older transactions can include a delayed success or a later refund.
  // History reports the current status, without the time of transition to success.
  const changed = await sumUpHistory(
    request, merchantCode, nowMs - PAYMENT_SUCCESS_WINDOW_MS, nowMs, 'changed_payments',
  );
  return changed.PAYMENT > 0 ? null : false;
}

async function reportGithubIssue({ title, description }) {
  // The shared CLI calls createGithubIssue and may print gh diagnostics.
  // Keep those streams out of this monitor's aggregate output.
  const reporterPath = fileURLToPath(new URL('./lib/github-issue-creator.mjs', import.meta.url));
  await promisify(execFile)(process.execPath, [
    reporterPath, '--title', title, '--description', description,
    '--consecutive-gate', '-1', '--require-persisted',
  ], { timeout: 60_000 });
}

export async function runPaymentsHealth({
  nowMs = Date.now(),
  record = false,
  notify = false,
  fetchImpl = globalThis.fetch,
  credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS,
  accessToken = async (scope) => {
    const credentials = JSON.parse(await readFile(credentialsPath, 'utf8'));
    return getServiceAccountAccessToken(credentials, `https://www.googleapis.com/auth/${scope}`);
  },
  reportIssue = reportGithubIssue,
} = {}) {
  const incomplete = new Set();
  const attempt = async (code, operation) => {
    try {
      return await operation();
    } catch (error) {
      incomplete.add(error instanceof CollectorError ? error.code : code);
      return null;
    }
  };
  const [template, firestoreToken, logging] = await Promise.all([
    attempt('remote_config.unavailable', async () => (await fetchRemoteConfigTemplate({
      projectId: PROJECT,
      accessToken: await accessToken('firebase.remoteconfig'),
      fetchImpl: (url, options) => fetchImpl(url, { ...options, redirect: 'error' }),
    })).parameters),
    attempt('firestore.auth_unavailable', () => accessToken('datastore')),
    attempt('cloud_logging.sumup_webhook.unavailable', async () => countSumUpWebhookFailures({
      accessToken: await accessToken('logging.read'), nowMs, fetchImpl,
    })),
  ]);
  const secret = (key) => template?.[key]?.defaultValue?.value;
  const firestore = (path, options) => requestJson(
    path === ':runQuery' ? 'firestore.query' : 'firestore', fetchImpl, new URL(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents${path}`),
    firestoreToken, options,
  );
  const onIncomplete = (code) => incomplete.add(code);
  let assistedRecordsComplete = Boolean(firestoreToken);
  const [stripe, records, openedOrders] = await Promise.all([
    attempt('stripe.unavailable', () => collectStripeSignals({
      apiKey: secret('STRIPE_SECRET_KEY'), nowMs, fetchImpl, onIncomplete,
    })),
    firestoreToken ? readPaymentRecords(firestore, nowMs, (code) => {
      if (code.startsWith('firestore.assisted_applications.')) assistedRecordsComplete = false;
      onIncomplete(code);
    }) : [],
    firestoreToken ? countOpenedOrders(firestore, nowMs, onIncomplete) : null,
  ]);
  if (stripe) {
    const listed = new Set(Object.values(stripe.details).flat().filter(Boolean).map((row) => row.id));
    const missing = records.map((row) => row.stripeId)
      .filter((id) => id && !listed.has(id));
    if (missing.length) {
      const lookedUp = await attempt('stripe.checkout_lookup.unavailable', () => lookupStripeCheckouts({
        apiKey: secret('STRIPE_SECRET_KEY'), ids: missing, nowMs, fetchImpl, onIncomplete,
      }));
      stripe.details.lookedUpCheckouts = lookedUp ?? [];
    }
  }
  const checkoutIds = [...new Set(records.map((row) => row.sumupId).filter(Boolean))];
  if (checkoutIds.length > 200) incomplete.add('sumup.checkouts.checkout_limit');
  const sumup = await attempt('sumup.unavailable', () => collectSumUpSignals({
    apiKey: secret('SUMUP_API_KEY'), merchantCode: secret('SUMUP_MERCHANT_CODE'),
    checkoutIds: checkoutIds.slice(0, 200), nowMs, fetchImpl, onIncomplete,
  }));
  const explicitCheckoutStalls = assistedRecordsComplete
    ? evaluateExplicitCheckoutStalls(records, sumup?.details.checkouts, nowMs) : 'unknown';
  let typedCardAttempts = openedOrders === null ? 'unknown' : 'below_volume';
  if (openedOrders >= CARD_ATTEMPT_MIN_ORDERS) {
    const history = await attempt('sumup.typed_card_attempts.unavailable', () => {
      const apiKey = secret('SUMUP_API_KEY');
      const merchantCode = secret('SUMUP_MERCHANT_CODE');
      windowStart('sumup.typed_card_attempts', apiKey, nowMs, fetchImpl);
      if (!identifier(merchantCode) || nowMs < CARD_ATTEMPT_WINDOW_MS) fail('sumup.typed_card_attempts', 'invalid_scope');
      const request = (source, url) => requestJson(source, fetchImpl, url, apiKey);
      return sumUpHistory(request, merchantCode, nowMs - CARD_ATTEMPT_WINDOW_MS, nowMs, 'typed_card_attempts');
    });
    typedCardAttempts = history === null ? 'unknown' : history.PAYMENT === 0 ? 'alert' : 'ok';
  }
  const [stripePaid, sumupPaid] = await Promise.all([
    attempt('stripe.successful_payments.unavailable', () => collectStripePaymentSuccess({
      apiKey: secret('STRIPE_SECRET_KEY'), nowMs, fetchImpl,
    })),
    attempt('sumup.successful_payments.unavailable', () => collectSumUpPaymentSuccess({
      apiKey: secret('SUMUP_API_KEY'), merchantCode: secret('SUMUP_MERCHANT_CODE'), nowMs, fetchImpl,
    })),
  ]);
  let successfulPaymentsFiveDays = 'unknown';
  if (stripePaid || sumupPaid) successfulPaymentsFiveDays = 'ok';
  else if (stripePaid === false && sumupPaid === false) successfulPaymentsFiveDays = 'alert';

  const reconciliation = reconcilePayments(records, stripe?.details, sumup?.details, nowMs);
  if (reconciliation.unknown) incomplete.add('reconciliation.insufficient_evidence');

  const disputes = stripe?.counts.disputes;
  const openDisputes = disputes ? OPEN_DISPUTES.reduce((total, state) => total + disputes[state], 0) : null;
  const summary = {
    hour: new Date(Math.floor(nowMs / (60 * MINUTE_MS)) * 60 * MINUTE_MS).toISOString(),
    stripe: stripe?.counts ?? null,
    sumup: sumup?.counts ?? null,
    sumupWebhookFailures: logging,
    openStripeDisputes: openDisputes,
    reconciliation,
    checkoutSignals: { explicitCheckoutStalls, typedCardAttempts },
    successfulPaymentsFiveDays,
    incomplete: [],
  };

  const report = (title, sources) => attempt('github.report_failed', async () => {
    const description = sources.filter(([, count]) => count > 0)
      .map(([source]) => `- ${source}`).join('\n');
    if (description) return reportIssue({ title, description });
  });
  if (notify) {
    if (successfulPaymentsFiveDays === 'alert') {
      await report('Payments health: assenza di pagamenti riusciti', [
        ['Pagamenti riusciti sotto la soglia.', true],
      ]);
    }
    if (explicitCheckoutStalls === 'alert') {
      await report('Payments health: checkout esplicito senza tentativi', [
        ['Un checkout esplicito risulta aperto senza attività oltre il periodo di attesa.', true],
      ]);
    }
    if (typedCardAttempts === 'alert') {
      await report('Payments health: tentativi con carta digitata sotto soglia', [
        ['Il traffico è sopra la soglia e i tentativi con carta digitata sono sotto la soglia.', true],
      ]);
    }
    await report('Payments health: webhook falliti non rilevati', [
      ['Stripe webhook failures', stripe?.counts.failedEvents],
      ['SumUp webhook failures (Cloud Logging)', logging],
    ]);
    await report('Payments health: payment reconciliation gaps', [
      ['Provider paid, application unpaid', reconciliation.providerPaidAppUnpaid],
      ['Application paid, provider incompatible', reconciliation.appPaidProviderIncompatible],
      ['Open Stripe disputes', openDisputes],
    ]);
  }
  summary.incomplete = [...incomplete].sort();
  if (record) {
    try {
      if (!firestoreToken) throw new Error('firestore.auth_unavailable');
      await writePaymentsHealth(firestore, summary);
    } catch {
      incomplete.add('firestore.record_failed');
    }
    summary.incomplete = [...incomplete].sort();
  }
  return summary;
}

export function paymentsHealthExitCode({ incomplete }) {
  return incomplete.some((code) => code !== 'reconciliation.insufficient_evidence') ? 1 : 0;
}

if (isInvokedDirectly(import.meta.url)) {
  const flags = process.argv.slice(2);
  try {
    if (flags.some((flag) => !['--record', '--notify'].includes(flag))) throw new Error('invalid_arguments');
    const { value: result, acquired } = await withSingleFlightLockAsync(
      join(tmpdir(), 'frontaliere-payments-health.lock'),
      () => runPaymentsHealth({ record: flags.includes('--record'), notify: flags.includes('--notify') }),
    );
    if (!acquired) {
      console.log(JSON.stringify({ incomplete: ['payments_health.already_running'] }));
    } else {
      // Actions logs are public. The Firestore snapshot retains aggregate diagnostics.
      console.log(JSON.stringify({ checkoutSignals: result.checkoutSignals,
        successfulPaymentsFiveDays: result.successfulPaymentsFiveDays, incomplete: result.incomplete }));
      process.exitCode = paymentsHealthExitCode(result);
    }
  } catch {
    console.error(JSON.stringify({ error: 'payments_health.failed' }));
    process.exitCode = 1;
  }
}
