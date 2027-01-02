import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { reconcilePayments } from '../scripts/lib/payments-health-data.mjs';
import {
  collectStripeSignals,
  collectSumUpSignals,
  countSumUpWebhookFailures,
  lookupStripeCheckouts,
  paymentsHealthExitCode,
  runPaymentsHealth,
} from '../scripts/payments-health.mjs';

const minute = 60_000;
const nowMs = Date.now();
const start = nowMs - 48 * 60 * minute;
const key = 'fixture-key';
const sensitive = { amount: 1234, currency: 'EUR', email: 'private@example.invalid', card: 'card-fixture' };

function json(body: unknown) {
  return new Response(JSON.stringify(body));
}

function stripePage(data: unknown[] = [], has_more = false) {
  return json({ data, has_more });
}

describe('Stripe signals', () => {
  it('bounds each query, pages events, applies grace periods and projects only known fields', async () => {
    const eventCutoff = Math.floor((nowMs - 15 * minute) / 1000);
    const openCutoff = Math.floor((nowMs - 60 * minute) / 1000);
    const completeCutoff = Math.floor(nowMs / 1000);
    const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.origin).toBe('https://api.stripe.com');
      expect(init.redirect).toBe('error');
      expect(init.headers).toMatchObject({ Authorization: `Bearer ${key}` });
      expect(url.searchParams.get('limit')).toBe('100');
      expect(url.searchParams.get('created[gte]')).toBe(String(Math.ceil(start / 1000)));
      const upper = url.searchParams.get('created[lte]');
      if (url.pathname === '/v1/events') {
        expect(upper).toBe(String(eventCutoff));
        expect(url.searchParams.get('delivery_success')).toBe('false');
        return url.searchParams.has('starting_after')
          ? stripePage([{ id: 'evt_second', created: eventCutoff - 1 }])
          : stripePage([{ id: 'evt_old', created: eventCutoff }, { id: 'evt_recent', created: eventCutoff + 1 }], true);
      }
      if (url.searchParams.get('status') === 'open') {
        expect(upper).toBe(String(openCutoff));
        return stripePage([
          { id: 'cs_old', created: openCutoff, status: 'open', payment_status: 'unpaid' },
          { id: 'cs_recent', created: openCutoff + 1, status: 'open' },
        ]);
      }
      expect(upper).toBe(String(completeCutoff));
      if (url.pathname === '/v1/refunds') {
        return stripePage([
          { id: 're_old', created: completeCutoff, status: 'pending', ...sensitive },
          { id: 're_new', created: completeCutoff, status: 'future_status' },
        ]);
      }
      if (url.pathname === '/v1/disputes') {
        return stripePage([{ id: 'dp_old', created: completeCutoff, status: 'needs_response', ...sensitive }]);
      }
      expect(url.searchParams.get('status')).toBe('complete');
      return stripePage([
        {
          id: 'cs_done', created: completeCutoff, status: 'complete', payment_status: 'paid',
          client_reference_id: 'order_1', ...sensitive,
          metadata: { product: 'assisted_application', orderId: 'order_1', ...sensitive },
        },
        { id: 'cs_reader', created: completeCutoff, status: 'complete', client_reference_id: 'reader_uid' },
      ]);
    });
    const result = await collectStripeSignals({ apiKey: key, nowMs, fetchImpl });
    expect(result.counts).toMatchObject({
      failedEvents: 2, staleOpenCheckouts: 1, refunds: { pending: 1, unknown: 1 },
      disputes: { needs_response: 1 },
    });
    expect(fetchImpl.mock.calls.some(([url]) => url.searchParams.get('starting_after') === 'evt_recent')).toBe(true);
    expect(result.details.completeCheckouts).toMatchObject([
      { id: 'cs_done', orderId: 'order_1', clientReferenceId: 'order_1', paymentStatus: 'paid' },
      { id: 'cs_reader', clientReferenceId: null, paymentStatus: 'unknown' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/amount|currency|private@|card-fixture|future_status|reader_uid/);
    expect(JSON.stringify(result.counts)).not.toMatch(/cs_done|order_1|evt_old/);
  });

  it('rejects incomplete Stripe pages at the cap and detects a cursor stalled by a duplicate', async () => {
    let calls = 0;
    const cappedFetch = async (url: URL) => url.pathname === '/v1/events'
      ? stripePage([{ id: `evt_${++calls}`, created: Math.ceil(start / 1000) }], true)
      : stripePage();
    await expect(collectStripeSignals({ apiKey: key, nowMs, fetchImpl: cappedFetch })).rejects.toThrow('stripe.events: page_limit');
    expect(calls).toBe(20);

    const stalledFetch = async (url: URL) => url.pathname === '/v1/events'
      ? stripePage([{ id: 'evt_duplicate', created: Math.ceil(start / 1000) }], true)
      : stripePage();
    await expect(collectStripeSignals({ apiKey: key, nowMs, fetchImpl: stalledFetch })).rejects.toThrow('stripe.events: pagination_stalled');
  });
});

describe('SumUp signals', () => {
  const scope = { apiKey: key, merchantCode: 'M_TEST', nowMs };
  const path = '/v2.1/merchants/M_TEST/transactions/history';
  const timestamp = new Date(nowMs - 1).toISOString();

  it('counts only merchant history in range and restricts checkout reads to deduped order IDs', async () => {
    const fetchImpl = vi.fn(async (url: URL) => {
      expect(url.origin).toBe('https://api.sumup.com');
      if (url.pathname === path) {
        expect(url.searchParams.get('oldest_time')).toBe(new Date(start).toISOString());
        expect(url.searchParams.get('newest_time')).toBe(new Date(nowMs).toISOString());
        expect(url.searchParams.getAll('types[]')).toEqual(['REFUND', 'CHARGE_BACK']);
        if (url.searchParams.has('newest_ref')) {
          return json({ items: [
            { type: 'CHARGE_BACK', timestamp, ...sensitive },
            { type: 'REFUND', timestamp: new Date(start - 1).toISOString() },
          ], links: [{ rel: 'prev', href: 'oldest_ref=tx_2' }] });
        }
        return json({ items: [{ type: 'REFUND', timestamp }], links: [{ rel: 'next', href: 'newest_ref=tx_1' }] });
      }
      const id = url.pathname.split('/').at(-1);
      return json({
        id, merchant_code: scope.merchantCode, date: timestamp,
        status: id === 'co_1' ? ' paid ' : 'provider-extra',
        checkout_reference: 'order_1~sumup~2', ...sensitive,
      });
    });
    const result = await collectSumUpSignals({ ...scope, checkoutIds: ['co_1', 'co_2', 'co_1'], fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(result.counts).toEqual({
      refunds: 1, chargebacks: 1,
      checkouts: { OPEN: 0, PENDING: 0, PAID: 1, FAILED: 0, EXPIRED: 0, CANCELLED: 0, unknown: 1 },
    });
    expect(result.details.checkouts[0]).toEqual({
      id: 'co_1', status: 'PAID', createdMs: nowMs - 1, checkoutReference: 'order_1~sumup~2', transactionEvidence: 'unknown',
    });
    expect(JSON.stringify(result)).not.toMatch(/amount|currency|private@|card-fixture|provider-extra/);
    expect(JSON.stringify(result.counts)).not.toMatch(/co_1|order_1/);
  });

  it.each([
    'https://api.sumup.com.example.invalid/v2.1/merchants/M_TEST/transactions/history?newest_ref=tx',
    'https://api.sumup.com/v2.1/merchants/OTHER/transactions/history?newest_ref=tx',
    'newest_ref=tx&types%5B%5D=PAYMENT',
  ])('rejects a next link outside the original scope (%s)', async (href) => {
    const fetchImpl = vi.fn(async () => json({ items: [], links: [{ rel: 'next', href }] }));
    await expect(collectSumUpSignals({ ...scope, checkoutIds: [], fetchImpl })).rejects.toThrow('sumup.transactions: invalid_pagination');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('accepts an exact next URL and rejects repeated cursors and missing pagination on full pages', async () => {
    const href = `https://api.sumup.com${path}?newest_ref=tx`;
    const repeatedFetch = vi.fn(async () => json({ items: [], links: [{ rel: 'next', href }] }));
    await expect(collectSumUpSignals({ ...scope, checkoutIds: [], fetchImpl: repeatedFetch }))
      .rejects.toThrow('sumup.transactions: pagination_stalled');
    expect(repeatedFetch).toHaveBeenCalledTimes(2);

    const fullFetch = async () => json({ items: Array.from({ length: 100 }, () => ({ type: 'REFUND', timestamp })) });
    await expect(collectSumUpSignals({ ...scope, checkoutIds: [], fetchImpl: fullFetch }))
      .rejects.toThrow('sumup.transactions: invalid_pagination');
  });

  it('rejects history with a continuation beyond page twenty', async () => {
    let page = 0;
    const fetchImpl = vi.fn(async () => json({
      items: [{ type: 'REFUND', timestamp }],
      links: [{ rel: 'next', href: `newest_ref=tx_${++page}` }],
    }));
    await expect(collectSumUpSignals({ ...scope, checkoutIds: [], fetchImpl }))
      .rejects.toThrow('sumup.transactions: page_limit');
    expect(fetchImpl).toHaveBeenCalledTimes(20);
  });

  it('fails incomplete scopes, oversized scopes and mismatched checkout IDs', async () => {
    const fetchImpl = vi.fn(async (url: URL) => url.pathname === path ? json({ items: [] }) : json({ id: 'other' }));
    await expect(collectSumUpSignals({ ...scope, fetchImpl })).rejects.toThrow('sumup: invalid_scope');
    await expect(collectSumUpSignals({
      ...scope, checkoutIds: Array.from({ length: 201 }, (_, i) => `co_${i}`), fetchImpl,
    })).rejects.toThrow('sumup.checkouts: checkout_limit');
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(collectSumUpSignals({ ...scope, checkoutIds: ['co_1'], fetchImpl }))
      .rejects.toThrow('sumup.checkouts: checkout_mismatch');
  });

  it('keeps checkout concurrency at four', async () => {
    let active = 0;
    let peak = 0;
    const fetchImpl = async (url: URL) => {
      if (url.pathname === path) return json({ items: [] });
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return json({ id: url.pathname.split('/').at(-1), status: 'PENDING' });
    };
    const checkoutIds = Array.from({ length: 9 }, (_, i) => `co_${i}`);
    const result = await collectSumUpSignals({ ...scope, checkoutIds, fetchImpl });
    expect(result.counts.checkouts.PENDING).toBe(9);
    expect(peak).toBe(4);
  });
});

describe('SumUp webhook request logs', () => {
  const scope = { accessToken: key, nowMs };

  it('counts complete pages including when an intermediate page is empty', async () => {
    const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.href).toBe('https://logging.googleapis.com/v2/entries:list');
      expect(init.method).toBe('POST');
      const query = JSON.parse(String(init.body));
      expect(query.resourceNames).toEqual(['projects/frontaliere-ticino']);
      for (const filter of [
        'resource.type="cloud_run_revision"',
        'resource.labels.service_name="sumupassistedapplicationwebhook"',
        'logName="projects/frontaliere-ticino/logs/run.googleapis.com%2Frequests"',
        'httpRequest.status>=500',
        `timestamp >= "${new Date(start).toISOString()}"`,
        `timestamp <= "${new Date(nowMs).toISOString()}"`,
      ]) expect(query.filter).toContain(filter);
      if (!query.pageToken) return json({ entries: [sensitive], nextPageToken: 'more' });
      if (query.pageToken === 'more') return json({ nextPageToken: 'last' });
      return json({ entries: [sensitive, sensitive] });
    });
    await expect(countSumUpWebhookFailures({ ...scope, fetchImpl })).resolves.toBe(3);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('rejects repeated cursors and sanitizes HTTP and network errors', async () => {
    const stalled = async () => json({ nextPageToken: 'same' });
    await expect(countSumUpWebhookFailures({ ...scope, fetchImpl: stalled })).rejects.toThrow(/^cloud_logging.sumup_webhook: pagination_stalled$/);
    const httpError = async () => new Response(sensitive.email, { status: 503 });
    await expect(countSumUpWebhookFailures({ ...scope, fetchImpl: httpError })).rejects.toThrow(/^cloud_logging.sumup_webhook: http_error$/);
    const requestError = async () => { throw new Error(sensitive.email); };
    await expect(countSumUpWebhookFailures({ ...scope, fetchImpl: requestError })).rejects.toThrow(/^cloud_logging.sumup_webhook: request_failed$/);
  });

  it('rejects log counts with a continuation beyond page twenty', async () => {
    let page = 0;
    const fetchImpl = vi.fn(async () => json({ nextPageToken: `page_${++page}` }));
    await expect(countSumUpWebhookFailures({ ...scope, fetchImpl }))
      .rejects.toThrow('cloud_logging.sumup_webhook: page_limit');
    expect(fetchImpl).toHaveBeenCalledTimes(20);
  });

  it('aborts a request after its timeout even if the injected fetch hangs', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | null | undefined;
      const fetchImpl = (_url: URL, init: RequestInit) => {
        signal = init.signal;
        return new Promise<Response>(() => {});
      };
      const assertion = expect(countSumUpWebhookFailures({ ...scope, fetchImpl }))
        .rejects.toThrow(/^cloud_logging.sumup_webhook: timeout$/);
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

const older = new Date(nowMs - 30 * minute).toISOString();
const recent = new Date(nowMs - minute).toISOString();
const fsRoot = 'projects/frontaliere-ticino/databases/(default)/documents';

function paymentDoc(collection: string, id: string, fields: Record<string, string>, timestamp = older, dateField?: string) {
  return { document: {
    name: `${fsRoot}/${collection}/${id}`,
    fields: {
      ...Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, { stringValue: value }])),
      [dateField ?? (collection === 'reader_checkout_claims' ? 'claimedAt' : collection === 'consulting_orders' ? 'createdAt' : 'updatedAt')]:
        { timestampValue: timestamp },
    },
  } };
}

function runtimeFixture({ webhook = false, orders = false, incomplete = false } = {}) {
  const reportIssue = vi.fn();
  const accessToken = vi.fn(async (scope: string) => scope);
  const fetchImpl = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'firebaseremoteconfig.googleapis.com') {
      return json({ parameters: Object.fromEntries([
        'STRIPE_SECRET_KEY', 'SUMUP_API_KEY', 'SUMUP_MERCHANT_CODE', 'UNRELATED_SECRET',
      ].map((name) => [name, { defaultValue: { value: key } }])) });
    }
    if (url.hostname === 'logging.googleapis.com') {
      return json({});
    }
    if (url.hostname === 'firestore.googleapis.com') {
      const body = JSON.parse(String(init?.body));
      if (init?.method === 'PATCH') return json({});
      expect(url.pathname).toContain(':runQuery');
      const collection = body.structuredQuery.from[0].collectionId;
      expect(body.structuredQuery.select.fields.map(({ fieldPath }: { fieldPath: string }) => fieldPath))
        .not.toEqual(expect.arrayContaining(['uid']));
      if (!orders || body.structuredQuery.orderBy[0].field.fieldPath === 'createdAt'
          && collection === 'assisted_applications') return json([{ readTime: older }]);
      if (collection === 'assisted_applications') return json([
        paymentDoc(collection, 'app_1', { paymentStatus: 'unpaid', stripeCheckoutSessionId: 'cs_assisted' }),
        paymentDoc(collection, 'app_2', { paymentStatus: 'paid', stripeSessionId: 'cs_async' }),
        paymentDoc(collection, 'app_3', { paymentStatus: 'unpaid', stripeCheckoutSessionId: 'cs_grace' }, recent),
        paymentDoc(collection, 'app_4', { paymentStatus: 'paid', stripeSessionId: 'cs_expired' }),
      ]);
      if (collection === 'application_concierge_services') return json([
        paymentDoc(collection, 'service_1', { paymentStatus: 'paid', paymentProvider: 'sumup', sumupCheckoutId: 'su_checkout' }),
        paymentDoc(collection, 'service_2', { paymentStatus: 'paid', paymentProvider: 'sumup', sumupCheckoutId: 'su_wrong' }),
        paymentDoc(collection, 'service_3', { paymentStatus: 'unpaid', sumupCheckoutId: 'su_paid' }),
        paymentDoc(collection, 'service_4', { paymentStatus: 'unpaid', sumupCheckoutId: 'su_near' }),
        paymentDoc(collection, 'service_5', { paymentStatus: 'paid', sumupCheckoutId: 'su_open' }),
        paymentDoc(collection, 'service_6', { paymentStatus: 'paid', sumupCheckoutId: 'su_pending' }),
      ]);
      if (collection === 'orders') return json([
        paymentDoc(collection, 'publisher_order', { status: 'active', stripeCheckoutSessionId: 'cs_publisher' }),
      ]);
      if (collection === 'consulting_orders') return json([
        paymentDoc(collection, 'cs_consulting', { status: 'paid', stripeSessionId: 'cs_consulting' }),
        paymentDoc(collection, 'consulting_reference', { status: 'paid', stripeSessionId: 'cs_consulting_reference' }),
        paymentDoc(collection, 'cs_consulting_conflict', { status: 'paid', stripeSessionId: 'cs_consulting_conflict' }),
        paymentDoc(collection, 'cs_consulting_invalid', { status: 'paid', stripeSessionId: 'cs_consulting_invalid' }),
        paymentDoc(collection, 'consulting_missing_reference', { status: 'paid', stripeSessionId: 'cs_consulting_missing_reference' }),
      ]);
      if (collection === 'reader_checkout_claims') return json([paymentDoc(collection, 'cs_claim', {})]);
      throw new Error('unexpected collection');
    }
    if (url.hostname === 'api.stripe.com') {
      const created = Math.floor((nowMs - 30 * minute) / 1000);
      if (url.searchParams.get('type') === 'payment_intent.succeeded') return stripePage([{
        id: 'evt_paid_fixture', created, type: 'payment_intent.succeeded', livemode: true,
        data: { object: { status: 'succeeded', amount_received: 1 } },
      }]);
      if (url.pathname === '/v1/events') return webhook ? stripePage([{ id: 'evt_fixture', created, ...sensitive }]) : stripePage();
      const status = url.searchParams.get('status');
      if (!orders || !status || status === 'open') return stripePage();
      if (status === 'complete' && incomplete) return stripePage([], true);
      const row = (id: string, metadata: object, payment_status = 'paid', client_reference_id?: string) =>
        ({ id, created, status, payment_status, metadata, client_reference_id, ...sensitive });
      const assisted = (orderId: string) => ({ product: 'assisted_application', orderId });
      return status === 'expired'
        ? stripePage([row('cs_expired', assisted('app_4'), 'unpaid')])
        : stripePage([
          row('cs_assisted', assisted('app_1')),
          row('cs_async', assisted('app_2'), 'unpaid'),
          row('cs_grace', assisted('app_3')),
          row('cs_publisher', { publisherUid: 'owner_fixture', orderId: 'publisher_order' }, 'paid', 'publisher_order'),
          row('cs_consulting', { product: 'consulting' }),
          row('cs_consulting_reference', { product: 'consulting', orderId: 'consulting_reference' }),
          row('cs_consulting_conflict', { product: 'consulting', orderId: 'cs_consulting_conflict_extra' }),
          row('cs_consulting_invalid', { product: 'consulting', orderId: ' ' }),
          row('cs_consulting_missing_reference', { product: 'consulting' }),
          row('cs_claim', { plan: 'reader_noads' }),
          row('cs_unclaimed', { plan: 'reader_noads', readerUid: 'owner_fixture' }, 'paid', 'owner_fixture'),
          row('cs_foreign', {}, 'paid', 'app_2'),
        ]);
    }
    if (url.hostname === 'api.sumup.com') {
      const id = url.pathname.split('/').at(-1);
      const checkouts: Record<string, [string, string]> = {
        su_paid: ['PAID', 'service_3'],
        su_near: ['PAID', 'service_40'],
        su_open: ['OPEN', 'service_5'],
        su_pending: ['PENDING', 'service_6'],
      };
      const [status, checkoutReference] = checkouts[id ?? ''] ?? ['FAILED', 'service_1'];
      return url.pathname.endsWith('/history') ? json({ items: [] }) : json({
        id, status, checkout_reference: `${checkoutReference}~sumup~2`, merchant_code: key,
      });
    }
    throw new Error('unexpected request');
  });
  return { fetchImpl, accessToken, reportIssue };
}

describe('five-day successful payments monitor', () => {
  it.each([
    ['stripe', 'ok'],
    ['sumup', 'ok'],
    ['empty', 'alert'],
    ['partial', 'unknown'],
    ['delayed', 'unknown'],
    ['old_refund', 'unknown'],
    ['change_error', 'unknown'],
    ['error', 'unknown'],
  ])('returns the expected status for %s evidence in dry-run', async (scenario, expected) => {
    const fixture = runtimeFixture();
    const day = 24 * 60 * minute;
    const fetchImpl = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.searchParams.get('type') === 'payment_intent.succeeded') {
        expect(url.searchParams.get('created[gte]')).toBe(String(Math.ceil((nowMs - 5 * day) / 1000)));
        if (scenario === 'partial') return stripePage([], true);
        return stripePage([{
          id: 'evt_fixture', created: Math.floor((nowMs - 3 * day) / 1000),
          type: 'payment_intent.succeeded', livemode: scenario === 'stripe',
          data: { object: { status: 'succeeded', amount_received: 1 } },
        }]);
      }
      if (url.hostname === 'api.stripe.com' && url.searchParams.has('created[gte]')) {
        expect(url.searchParams.get('created[gte]')).toBe(String(Math.ceil((nowMs - 2 * day) / 1000)));
      }
      if (url.searchParams.get('types[]') === 'PAYMENT') {
        const start = new Date(nowMs - 5 * day).toISOString();
        if (url.searchParams.has('changes_since')) {
          expect(url.searchParams.get('changes_since')).toBe(start);
          expect(url.searchParams.has('oldest_time')).toBe(false);
          if (scenario === 'change_error') return new Response(null, { status: 503 });
          if (!url.searchParams.has('oldest_ref')) {
            return json({ items: [], links: [{ rel: 'next', href: 'oldest_ref=fixture_ref' }] });
          }
          return json({ items: [
            { type: 'PAYMENT', timestamp: new Date(nowMs - 6 * day).toISOString(), status: 'SUCCESSFUL', amount: 0 },
            {
              type: 'PAYMENT', timestamp: new Date(nowMs - 6 * day).toISOString(), amount: 1,
              status: scenario === 'delayed' ? 'SUCCESSFUL' : scenario === 'old_refund' ? 'REFUNDED' : 'FAILED',
            },
          ] });
        }
        expect(url.searchParams.get('oldest_time')).toBe(start);
        if (scenario === 'error') return new Response(null, { status: 503 });
        return json({ items: [{
          type: 'PAYMENT', timestamp: new Date(nowMs - 3 * day).toISOString(),
          status: scenario === 'sumup' ? 'SUCCESSFUL' : 'FAILED', amount: 1,
        }] });
      }
      return fixture.fetchImpl(input, init);
    });
    const summary = await runPaymentsHealth({ ...fixture, nowMs, fetchImpl, record: false, notify: false });
    expect(summary.successfulPaymentsFiveDays).toBe(expected);
    expect(paymentsHealthExitCode(summary)).toBe(['partial', 'error', 'change_error'].includes(scenario) ? 1 : 0);
    if (scenario !== 'sumup' && scenario !== 'error') {
      expect(fetchImpl.mock.calls.some(([input]) => new URL(input).searchParams.has('changes_since'))).toBe(true);
    }
    expect(fixture.reportIssue).not.toHaveBeenCalled();
    expect(fetchImpl.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });
});

describe('payments health runtime', () => {
  it('reports a confirmed webhook failure without publishing its count and records by UTC hour', async () => {
    const fixture = runtimeFixture({ webhook: true });
    const summary = await runPaymentsHealth({ ...fixture, nowMs, record: true, notify: true });
    expect(fixture.reportIssue).toHaveBeenCalledExactlyOnceWith({
      title: 'Payments health: webhook falliti non rilevati',
      description: '- Stripe webhook failures',
    });
    expect(summary.incomplete).toEqual([]);
    expect(paymentsHealthExitCode(summary)).toBe(0);
    const writes = fixture.fetchImpl.mock.calls.filter(([, request]) => request?.method === 'PATCH');
    expect(writes).toHaveLength(1);
    expect(decodeURIComponent(String(writes[0][0]))).toContain(`/payments_health/${summary.hour}`);
    expect(writes[0][1]?.body).toContain('"failedEvents":{"integerValue":"1"}');
    for (const output of [summary, writes[0][1]?.body, fixture.reportIssue.mock.calls]) {
      expect(JSON.stringify(output)).not.toMatch(/private@|evt_fixture|fixture-key|card-fixture|1234/);
    }
  });

  it('reports mismatches in both directions while preserving grace and unknown evidence', async () => {
    const fixture = runtimeFixture({ orders: true });
    const summary = await runPaymentsHealth({ ...fixture, nowMs, notify: true });
    expect(summary.reconciliation).toEqual({
      matched: 4, providerPaidAppUnpaid: 2, appPaidProviderIncompatible: 2, grace: 1, unknown: 12, delegated: 0,
    });
    expect(summary.sumup?.checkouts).toMatchObject({ OPEN: 1, PENDING: 1 });
    expect(summary.incomplete).toEqual(['reconciliation.insufficient_evidence']);
    expect(paymentsHealthExitCode(summary)).toBe(0);
    expect(fixture.reportIssue).toHaveBeenCalledExactlyOnceWith({
      title: 'Payments health: payment reconciliation gaps',
      description: '- Provider paid, application unpaid\n- Application paid, provider incompatible',
    });
    expect(JSON.stringify(summary)).not.toMatch(/cs_|app_\d|su_checkout|owner_fixture|publisher_order/);
  });

  it('reports only the independently verified SumUp mismatch when Stripe pagination fails', async () => {
    const fixture = runtimeFixture({ orders: true, incomplete: true });
    const summary = await runPaymentsHealth({ ...fixture, nowMs });
    expect(summary.reconciliation.providerPaidAppUnpaid).toBe(1);
    expect(summary.reconciliation.unknown).toBeGreaterThan(0);
    expect(summary.incomplete).toContain('stripe.complete_checkouts.pagination_stalled');
    expect(paymentsHealthExitCode(summary)).toBe(1);
    expect(fixture.reportIssue).not.toHaveBeenCalled();
  });

  it('fails the run when the sources are unavailable even if the snapshot is written', async () => {
    const fixture = runtimeFixture();
    const fetchImpl = vi.fn(async (input: URL | string, init?: RequestInit) => {
      if (init?.method === 'PATCH') return fixture.fetchImpl(input, init);
      return new Response(null, { status: 403 });
    });
    const summary = await runPaymentsHealth({ ...fixture, fetchImpl, nowMs, record: true, notify: true });

    expect(summary.incomplete).toEqual(expect.arrayContaining([
      'remote_config.unavailable', 'cloud_logging.sumup_webhook.http_error',
      'firestore.orders.query_failed', 'stripe.invalid_scope', 'sumup.invalid_scope',
    ]));
    expect(summary.incomplete).not.toContain('firestore.record_failed');
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(1);
    expect(fixture.reportIssue).not.toHaveBeenCalled();
    expect(paymentsHealthExitCode(summary)).toBe(1);
  });

  it('retains independently verified SumUp evidence when history or another checkout fails', async () => {
    const fixture = runtimeFixture({ orders: true });
    const summary = await runPaymentsHealth({
      ...fixture, nowMs, notify: true,
      fetchImpl: async (input, init) => {
        const url = new URL(input);
        if (url.hostname === 'api.sumup.com'
            && (url.pathname.endsWith('/su_wrong') || url.searchParams.get('types[]') === 'REFUND')) {
          return new Response('private@example.invalid', { status: 503 });
        }
        return fixture.fetchImpl(input, init);
      },
    });
    expect(summary.sumup?.refunds).toBeNull();
    expect(summary.sumup?.checkouts?.FAILED).toBe(1);
    expect(summary.reconciliation.appPaidProviderIncompatible).toBe(2);
    expect(summary.incomplete).toEqual([
      'reconciliation.insufficient_evidence', 'sumup.checkouts.http_error', 'sumup.transactions.http_error',
    ]);
    expect(fixture.reportIssue).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(summary)).not.toContain('private@');
  });

  it('bounds query pagination and records a failed snapshot write using stable codes', async () => {
    const fixture = runtimeFixture();
    let pages = 0;
    const summary = await runPaymentsHealth({
      ...fixture, nowMs, record: true, notify: true,
      fetchImpl: async (input, init) => {
        const url = new URL(input);
        if (url.hostname === 'firestore.googleapis.com' && init?.method === 'PATCH') {
          return new Response('private@example.invalid', { status: 403 });
        }
        if (url.pathname.endsWith(':runQuery')) {
          const { structuredQuery } = JSON.parse(String(init?.body));
          if (structuredQuery.from[0].collectionId === 'orders') {
            const startAt = structuredQuery.startAt;
            expect(structuredQuery.limit).toBe(101);
            if (pages > 0) expect(startAt).toEqual({ before: false, values: [
              { timestampValue: older }, { referenceValue: `${fsRoot}/orders/order_${pages * 100 - 1}` },
            ] });
            const offset = pages++ * 100;
            return json(Array.from({ length: 101 }, (_, index) =>
              paymentDoc('orders', `order_${offset + index}`, { status: 'created' })));
          }
        }
        return fixture.fetchImpl(input, init);
      },
    });
    expect(pages).toBe(10);
    expect(summary.reconciliation.unknown).toBe(1000);
    expect(summary.incomplete).toEqual([
      'firestore.orders.page_limit', 'firestore.record_failed', 'reconciliation.insufficient_evidence',
    ]);
    expect(paymentsHealthExitCode(summary)).toBe(1);
    expect(fixture.reportIssue).not.toHaveBeenCalled();
    expect(JSON.stringify(summary)).not.toContain('private@');
  });

  it('uses ADC and separate scopes through the production read-only path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'payments-health-test-'));
    const credentialsPath = join(directory, 'adc.json');
    const fixture = runtimeFixture({ webhook: true });
    const scopes: string[] = [];
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    try {
      await writeFile(credentialsPath, JSON.stringify({
        client_email: 'synthetic@example.invalid',
        private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
      }), { mode: 0o600 });
      vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', credentialsPath);
      vi.stubGlobal('fetch', async (url: URL | string, init?: RequestInit) => {
        if (new URL(url).hostname === 'oauth2.googleapis.com') {
          const claim = (init?.body as URLSearchParams).get('assertion')!.split('.')[1];
          const { scope } = JSON.parse(Buffer.from(claim, 'base64url').toString());
          scopes.push(scope);
          return json({ access_token: scope });
        }
        return fixture.fetchImpl(url, init);
      });
      const result = await runPaymentsHealth({ nowMs, reportIssue: fixture.reportIssue });
      expect(scopes.sort()).toEqual(['datastore', 'firebase.remoteconfig', 'logging.read']
        .map((scope) => `https://www.googleapis.com/auth/${scope}`));
      expect(result.stripe?.failedEvents).toBe(1);
      expect(result.incomplete).toEqual([]);
      expect(fixture.fetchImpl.mock.calls.every(([url, init]) =>
        !init?.method || (init.method === 'POST' && /:runQuery|entries:list/.test(String(url))))).toBe(true);
      expect(fixture.reportIssue).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });
});


describe('checkout alerts', () => {
  const overdue = new Date(nowMs - 31 * minute).toISOString();
  const alertA = 'Payments health: checkout esplicito senza tentativi';
  const alertB = 'Payments health: tentativi con carta digitata sotto soglia';

  it.each([
    { label: 'empty', transactions: [], date: overdue, initiation: 'explicit', expected: 'alert' },
    { label: 'transaction exists', transactions: [{ id: 'txn_fixture' }], date: overdue, initiation: 'explicit', expected: 'ok' },
    { label: 'no transaction field', transactions: undefined, date: overdue, initiation: 'explicit', expected: 'unknown' },
    { label: 'malformed transaction array', transactions: [{}], date: overdue, initiation: 'explicit', expected: 'unknown' },
    { label: 'automatic', transactions: [], date: overdue, initiation: 'auto', expected: 'ok' },
    { label: 'still in grace', transactions: [], date: recent, initiation: 'explicit', expected: 'ok' },
    { label: 'wrong reference kind', transactions: [], date: overdue, initiation: 'explicit', reference: 'fixture_order~setup~1', expected: 'unknown' },
  ])('evaluates explicit checkouts with $label', async ({ transactions, date, initiation, expected, reference }) => {
    const fixture = runtimeFixture();
    const summary = await runPaymentsHealth({
      ...fixture, nowMs, notify: true,
      fetchImpl: async (input, init) => {
        const url = new URL(input);
        if (url.pathname.endsWith(':runQuery')) {
          const { structuredQuery } = JSON.parse(String(init?.body));
          const collection = structuredQuery.from[0].collectionId;
          if (collection === 'assisted_applications' && structuredQuery.orderBy[0].field.fieldPath === 'updatedAt') {
            return json([paymentDoc(collection, 'fixture_order', {
              checkoutInitiation: initiation, paymentStatus: 'pending', paymentProvider: 'sumup',
              sumupCheckoutId: 'fixture_checkout',
            }, overdue)]);
          }
        }
        if (url.pathname.endsWith('/checkouts/fixture_checkout')) {
          return json({ id: 'fixture_checkout', checkout_reference: reference ?? 'fixture_order',
            status: 'PENDING', date, transactions });
        }
        return fixture.fetchImpl(input, init);
      },
    });
    expect(summary.checkoutSignals.explicitCheckoutStalls).toBe(expected);
    expect(fixture.reportIssue.mock.calls.map(([issue]) => issue.title)).toEqual(expected === 'alert' ? [alertA] : []);
    expect(JSON.stringify(fixture.reportIssue.mock.calls)).not.toMatch(/fixture|\d/);
  });

  it.each([
    { volume: 200, response: 'empty', expected: 'alert' },
    { volume: 1001, response: 'empty', expected: 'alert' },
    { volume: 200, response: 'failed_card', expected: 'ok' },
    { volume: 200, response: 'card_registration', expected: 'ok' },
    { volume: 200, response: 'incomplete', expected: 'unknown' },
    { volume: 200, response: 'ambiguous_mode', expected: 'unknown' },
    { volume: 199, response: 'empty', expected: 'below_volume' },
  ])('evaluates the card signal with $volume openings and $response history', async ({ volume, response, expected }) => {
    const fixture = runtimeFixture();
    let pages = 0;
    let historyCalls = 0;
    const windowStart = new Date(nowMs - 5 * 24 * 60 * minute).toISOString();
    const summary = await runPaymentsHealth({
      ...fixture, nowMs, notify: true,
      fetchImpl: async (input, init) => {
        const url = new URL(input);
        if (url.pathname.endsWith(':runQuery')) {
          const { structuredQuery } = JSON.parse(String(init?.body));
          const collection = structuredQuery.from[0].collectionId;
          if (collection === 'assisted_applications' && structuredQuery.orderBy[0].field.fieldPath === 'createdAt') {
            expect(structuredQuery.where.compositeFilter.filters[0].fieldFilter.value.timestampValue).toBe(windowStart);
            expect(structuredQuery.select.fields).toEqual([{ fieldPath: 'createdAt' }]);
            const offset = pages++ * 100;
            return json(Array.from({ length: Math.min(volume - offset, 101) }, (_, index) =>
              paymentDoc(collection, `fixture_order_${offset + index}`, {}, overdue, 'createdAt')));
          }
        }
        if (url.searchParams.get('entry_modes[]') === 'customer entry') {
          historyCalls++;
          expect(url.searchParams.get('entry_modes[]')).toBe('customer entry');
          expect(url.searchParams.get('oldest_time')).toBe(windowStart);
          if (response === 'incomplete') return new Response('private@example.invalid', { status: 503 });
          if (response === 'ambiguous_mode') return json({ items: [{ type: 'PAYMENT', timestamp: older }] });
          if (response === 'card_registration') {
            return json({ items: [{
              type: 'PAYMENT', timestamp: older, entry_mode: 'customer entry', amount: 0,
              product_summary: 'Candidatura assistita: registrazione carta',
            }] });
          }
          if (response === 'failed_card') {
            return url.searchParams.has('oldest_ref')
              ? json({ items: [{ type: 'PAYMENT', status: 'FAILED', timestamp: older, entry_mode: 'customer entry' }] })
              : json({ items: [], links: [{ rel: 'next', href: 'oldest_ref=fixture_ref' }] });
          }
          return json({ items: [] });
        }
        return fixture.fetchImpl(input, init);
      },
    });
    expect(summary.checkoutSignals.typedCardAttempts).toBe(expected);
    expect(pages).toBe(2);
    expect(historyCalls).toBe(volume < 200 ? 0 : response === 'failed_card' ? 2 : 1);
    expect(fixture.reportIssue.mock.calls.map(([issue]) => issue.title)).toEqual(expected === 'alert' ? [alertB] : []);
    expect(JSON.stringify(fixture.reportIssue.mock.calls)).not.toMatch(/fixture|\d/);
  });
});

describe('reconciliation evidence', () => {
  const record = (over: Record<string, unknown>) => ({
    collection: 'assisted_applications', id: 'app_x', modified: nowMs - 30 * minute,
    state: 'paid', stripeId: null, sumupId: null, delegated: false, ...over,
  });
  const sumup = (status: string, id = 'app_x') => ({ checkouts: [{ id: 'su_x', status, createdMs: null, checkoutReference: id }] });
  const stripeRow = (over: Record<string, unknown>) => ({
    id: 'cs_x', created: 1, status: 'complete', paymentStatus: 'paid', product: 'assisted_application',
    reader: false, publisher: false, referenceConflict: false, orderId: 'app_x', serviceId: null,
    clientReferenceId: null, ...over,
  });

  it('treats an unpaid row with a checkout still being collected as consistent', () => {
    expect(reconcilePayments([record({ state: 'pending', sumupId: 'su_x' })], undefined, sumup('PENDING'), nowMs))
      .toMatchObject({ matched: 1, unknown: 0 });
    expect(reconcilePayments([record({ state: 'pending', sumupId: 'su_x' })], undefined, sumup('OPEN'), nowMs))
      .toMatchObject({ matched: 1, unknown: 0 });
    expect(reconcilePayments([record({ state: 'paid', sumupId: 'su_x' })], undefined, sumup('PENDING'), nowMs))
      .toMatchObject({ matched: 0, unknown: 1 });
  });

  it('counts a refunded row as consistent only when the provider shows the payment', () => {
    expect(reconcilePayments([record({ state: 'refunded', sumupId: 'su_x' })], undefined, sumup('PAID'), nowMs))
      .toMatchObject({ matched: 1, unknown: 0 });
    expect(reconcilePayments([record({ state: 'refunded', sumupId: 'su_x' })], undefined, sumup('FAILED'), nowMs))
      .toMatchObject({ matched: 0, unknown: 1 });
    expect(reconcilePayments([record({ state: 'refunded' })], undefined, undefined, nowMs))
      .toMatchObject({ matched: 0, unknown: 1 });
  });

  it('keeps rows covered by a parent service out of the provider comparison', () => {
    expect(reconcilePayments([record({ delegated: true })], undefined, undefined, nowMs))
      .toMatchObject({ delegated: 1, unknown: 0, matched: 0 });
  });

  it('matches a session found only by id lookup and keeps unknown when it is absent', () => {
    const rec = record({ state: 'refunded', stripeId: 'cs_x' });
    expect(reconcilePayments([rec], { lookedUpCheckouts: [stripeRow({})] }, undefined, nowMs))
      .toMatchObject({ matched: 1, unknown: 0 });
    expect(reconcilePayments([rec], {}, undefined, nowMs)).toMatchObject({ matched: 0, unknown: 1 });
  });
});

describe('Stripe lookup by id', () => {
  it('reads each missing session once, with bounded concurrency and a projected shape', async () => {
    let active = 0;
    let peak = 0;
    const fetchImpl = vi.fn(async (input: URL | string) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      const id = new URL(input).pathname.split('/').at(-1);
      return json({ id, created: 1, status: 'complete', payment_status: 'paid', metadata: { product: 'assisted_application', orderId: 'app_x' }, ...sensitive });
    });
    const rows = await lookupStripeCheckouts({
      apiKey: key, ids: ['cs_1', 'cs_2', 'cs_1', 'cs_3', 'cs_4', 'cs_5', 'cs_6'], nowMs, fetchImpl,
    });
    expect(rows.map((row: { id: string }) => row.id)).toEqual(['cs_1', 'cs_2', 'cs_3', 'cs_4', 'cs_5', 'cs_6']);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(peak).toBeLessThanOrEqual(4);
    expect(JSON.stringify(rows)).not.toMatch(/private@|card-fixture|1234/);
  });

  it('reports a failed or mismatched lookup as incomplete instead of failing the batch', async () => {
    const codes: string[] = [];
    const fetchImpl = vi.fn(async (input: URL | string) => {
      const id = new URL(input).pathname.split('/').at(-1);
      if (id === 'cs_bad') return new Response('{}', { status: 404 });
      return json({ id: id === 'cs_swap' ? 'cs_other' : id, created: 1, status: 'complete', payment_status: 'paid', metadata: {} });
    });
    const rows = await lookupStripeCheckouts({
      apiKey: key, ids: ['cs_ok', 'cs_bad', 'cs_swap'], nowMs, fetchImpl, onIncomplete: (code: string) => codes.push(code),
    });
    expect(rows.map((row: { id: string }) => row.id)).toEqual(['cs_ok']);
    expect(codes.sort()).toEqual(['stripe.checkout_lookup.http_error', 'stripe.checkout_lookup.invalid_response']);
  });

  it('flags a lookup set above the cap', async () => {
    const codes: string[] = [];
    const ids = Array.from({ length: 51 }, (_, i) => `cs_${i}`);
    const fetchImpl = vi.fn(async (input: URL | string) => json({
      id: new URL(input).pathname.split('/').at(-1), created: 1, status: 'expired', payment_status: 'unpaid', metadata: {},
    }));
    const rows = await lookupStripeCheckouts({ apiKey: key, ids, nowMs, fetchImpl, onIncomplete: (code: string) => codes.push(code) });
    expect(rows).toHaveLength(50);
    expect(codes).toEqual(['stripe.checkout_lookup.lookup_limit']);
  });
});
