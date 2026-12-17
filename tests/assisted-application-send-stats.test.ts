// functions/src/assistedApplicationSendStats.js and its endpoint: «Invii per portale» on invented orders.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSendStats, medianOf, millisOf } from '../functions/src/assistedApplicationSendStats.js';
import { appendRunStats, sanitizeRunStats, totalRunStats } from '../functions/src/assistedApplicationRunStats.js';

const NOW = Date.UTC(2026, 11, 17, 9, 0, 0);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type Spec = {
  family?: string; label?: string; via?: string; takeover?: boolean; paidDaysAgo: number; sentDaysAgo?: number;
  heldBy?: string[]; state?: string; paymentOption?: string; runStats?: unknown[]; paymentStatus?: string;
};

function item(spec: Spec) {
  const paidAt = NOW - spec.paidDaysAgo * DAY;
  const sent = spec.sentDaysAgo !== undefined;
  return {
    order: {
      submissionStatus: sent ? 'submitted' : 'in_progress',
      paymentStatus: spec.paymentStatus || 'paid',
      paidAt: new Date(paidAt),
      ...(sent ? { submittedAt: { toMillis: () => NOW - (spec.sentDaysAgo as number) * DAY } } : {}),
      cvStorageKey: 'x',
      ...(spec.paymentOption ? { paymentOption: spec.paymentOption } : {}),
    },
    flow: {
      state: sent ? 'submitted' : (spec.state || 'owner_takeover'),
      heldBy: spec.heldBy || [],
      ...(spec.via ? { submittedVia: spec.via } : {}),
      history: spec.takeover ? [{ at: paidAt, event: 'submit_handoff', state: 'owner_takeover' }] : [{ at: paidAt, event: 'start', state: 'submitting' }],
      ...(spec.runStats ? { runStats: spec.runStats } : {}),
    },
    draft: spec.family ? { channel: { type: spec.family, label: spec.label || spec.family } } : null,
  };
}

const orders = [
  // Workday: 2 by the robot, one of them after a takeover, 1 by hand, 1 with the extension.
  item({ family: 'workday', label: 'Workday', via: 'portal', paidDaysAgo: 3, sentDaysAgo: 2, runStats: [{ phase: 'draft', ms: 600000 }, { phase: 'submit', ms: 120000 }] }),
  item({ family: 'workday', label: 'Workday', via: 'portal', takeover: true, paidDaysAgo: 10, sentDaysAgo: 9 }),
  item({ family: 'workday', label: 'Workday', via: 'owner', paidDaysAgo: 12, sentDaysAgo: 10 }),
  item({ family: 'workday', label: 'Workday', via: 'owner_extension', paidDaysAgo: 20, sentDaysAgo: 19 }),
  // E-mail: one sent by the robot, a month and a half ago (out of both windows).
  item({ family: 'email', label: 'E-mail', via: 'email', paidDaysAgo: 3, sentDaysAgo: 3 }),
  item({ family: 'email', label: 'E-mail', via: 'email', paidDaysAgo: 50, sentDaysAgo: 45 }),
  // Stuck: two on a CAPTCHA and one on an ambiguous send, a charge refused on a later payment option.
  item({ family: 'workday', label: 'Workday', paidDaysAgo: 4, heldBy: ['portal:captcha'] }),
  item({ family: 'workday', label: 'Workday', paidDaysAgo: 6, heldBy: ['portal:captcha'] }),
  item({ family: 'workday', label: 'Workday', paidDaysAgo: 8, heldBy: ['portal_ambiguous'], paymentOption: 'on_submission' }),
  item({ family: 'umantis', label: 'Abacus Umantis', paidDaysAgo: 2, heldBy: ['charge_failed'], paymentOption: 'on_submission', paymentStatus: 'paid' }),
  // Still in the robot's hands: not a stop.
  item({ family: 'umantis', label: 'Abacus Umantis', paidDaysAgo: 1, state: 'submitting' }),
  // Sent without any draft on record.
  item({ via: 'owner', paidDaysAgo: 5, sentDaysAgo: 1 }),
];

describe('send statistics per portal family', () => {
  const stats = buildSendStats({ orders, nowMs: NOW });
  const month = stats.windows.month;
  const week = stats.windows.week;
  const row = (window: typeof month, family: string) => window.families.find((entry) => entry.family === family)!;

  it('counts what left, how, and without a hand on it, per family', () => {
    expect(row(month, 'workday')).toMatchObject({ sent: 4, automatic: 1, manual: 1, extension: 1, email: 0 });
    expect(row(month, 'email')).toMatchObject({ sent: 1, automatic: 1, email: 1 });
    // A send with no draft on record is kept, under a family of its own.
    expect(row(month, 'unknown')).toMatchObject({ label: 'Non classificato', sent: 1, manual: 1, automatic: 0 });
    expect(month.totals).toMatchObject({ sent: 6, automatic: 2, manual: 2, extension: 1, email: 1 });
  });

  it('keeps the two windows apart: the 45-day-old send counts in neither', () => {
    expect(week.totals.sent).toBe(3);
    expect(week.totals.sent).toBeLessThan(month.totals.sent);
    expect(row(week, 'workday')).toMatchObject({ sent: 1, automatic: 1 });
    expect(row(week, 'email').sent).toBe(1);
  });

  it('ranks the three first causes of the orders still stuck, per family and in total', () => {
    expect(row(month, 'workday').topCauses).toEqual([
      { key: 'captcha', label: 'CAPTCHA sul portale', count: 2 },
      { key: 'portal_ambiguous', label: 'Invio al portale con esito incerto', count: 1 },
    ]);
    expect(row(month, 'umantis').topCauses).toEqual([{ key: 'charge_failed', label: 'Addebito rifiutato', count: 1 }]);
    expect(row(month, 'umantis').sent).toBe(0);
    expect(month.totals.topCauses.map((cause) => cause.key)).toEqual(['captcha', 'charge_failed', 'portal_ambiguous']);
    // The order the robot is working on is no stop.
    expect(month.totals.topCauses.reduce((sum, cause) => sum + cause.count, 0)).toBe(4);
  });

  it('measures the median time from payment to send', () => {
    // Workday: 1, 1, 2, 1 days; the unclassified send: 4 days.
    expect(row(month, 'workday').medianPayToSendMs).toBe(DAY);
    expect(row(month, 'unknown').medianPayToSendMs).toBe(4 * DAY);
    expect(row(month, 'umantis').medianPayToSendMs).toBeNull();
    expect(medianOf([1, 3])).toBe(2);
    expect(medianOf([])).toBeNull();
  });

  it('splits by payment option (absent = subito) and counts the refused charges', () => {
    expect(month.byPaymentOption).toEqual(expect.arrayContaining([
      { option: 'subito', orders: 9, sent: 6, stuck: 2 },
      { option: 'on_submission', orders: 2, sent: 0, stuck: 2 },
    ]));
    expect(month.chargeFailed).toBe(1);
    expect(week.chargeFailed).toBe(1);
  });

  it('sums the robot time and AI use the runner reported', () => {
    expect(row(month, 'workday').medianRunMs).toBe(720000);
    expect(row(month, 'workday').tokenOrders).toBe(0);
  });

  it('carries no personal data: no order ids, names or addresses in the sums', () => {
    const text = JSON.stringify(stats);
    expect(text).not.toMatch(/@|orderId|applicant/);
  });

  it('reads a Firestore Timestamp, a Date, an ISO string and a number alike', () => {
    expect(millisOf({ toMillis: () => 5 })).toBe(5);
    expect(millisOf(new Date(7))).toBe(7);
    expect(millisOf('1970-01-01T00:00:00.009Z')).toBe(9);
    expect(millisOf(11)).toBe(11);
    expect(millisOf(null)).toBe(0);
  });

  it('is empty, not broken, with no orders', () => {
    const empty = buildSendStats({ orders: [], nowMs: NOW });
    expect(empty.windows.month.totals.sent).toBe(0);
    expect(empty.windows.month.families).toEqual([]);
    expect(empty.windows.week.byPaymentOption).toEqual([]);
  });
});

describe('the compact stats of a runner phase', () => {
  it('keeps only a known phase with a bounded duration, and tokens only as a pair', () => {
    expect(sanitizeRunStats({ phase: 'draft', ms: 1234.4, provider: 'codex' })).toEqual({ phase: 'draft', ms: 1234, provider: 'codex' });
    expect(sanitizeRunStats({ phase: 'submit', ms: 10, inputTokens: 5, outputTokens: 7 })).toEqual({ phase: 'submit', ms: 10, inputTokens: 5, outputTokens: 7 });
    expect(sanitizeRunStats({ phase: 'submit', ms: 10, inputTokens: 5 })).toEqual({ phase: 'submit', ms: 10 });
    expect(sanitizeRunStats({ phase: 'other', ms: 10 })).toBeNull();
    expect(sanitizeRunStats({ phase: 'draft', ms: -1 })).toBeNull();
    expect(sanitizeRunStats({ phase: 'draft', ms: 'abc' })).toBeNull();
    expect(sanitizeRunStats(null)).toBeNull();
    expect(sanitizeRunStats({ phase: 'draft', ms: 99 * 3600 * 1000 })?.ms).toBe(6 * 3600 * 1000);
    expect(sanitizeRunStats({ phase: 'draft', ms: 1, provider: 'a b@c.example!' })?.provider).toBe('abc.example');
  });

  it('appends to the flow, the last twelve only, and ignores an untrustworthy report', () => {
    expect(appendRunStats({}, { phase: 'draft', ms: 5 })).toEqual([{ phase: 'draft', ms: 5 }]);
    expect(appendRunStats({}, { phase: 'bogus', ms: 5 })).toBeNull();
    let flow: Record<string, unknown> = {};
    for (let index = 0; index < 15; index += 1) flow = { runStats: appendRunStats(flow, { phase: 'submit', ms: index }) };
    expect((flow.runStats as unknown[]).length).toBe(12);
    expect((flow.runStats as Array<{ ms: number }>)[0].ms).toBe(3);
  });

  it('totals the phases of a flow, tokens only where reported', () => {
    expect(totalRunStats({ runStats: [{ phase: 'draft', ms: 100, inputTokens: 10, outputTokens: 4 }, { phase: 'submit', ms: 50 }] }))
      .toEqual({ phases: 2, ms: 150, inputTokens: 10, outputTokens: 4, tokenPhases: 1 });
    expect(totalRunStats(null)).toMatchObject({ phases: 0, ms: 0 });
  });
});

describe('send-then-pay orders in the statistics', () => {
  const onSubmission = (extra: Record<string, unknown>, flow: Record<string, unknown> = {}) => ({
    order: { submissionStatus: 'in_progress', paymentStatus: 'authorized', paymentOption: 'on_submission', authorizedAt: NOW - 2 * DAY, ...extra },
    flow: { state: 'owner_takeover', heldBy: [], history: [], ...flow },
    draft: { channel: { type: 'workday', label: 'Workday' } },
  });

  it('counts an order from its authorization, before any paidAt exists, and splits it from the immediate ones', () => {
    const stats = buildSendStats({ nowMs: NOW, orders: [
      onSubmission({}, { heldBy: ['portal:captcha'] }),
      item({ family: 'workday', label: 'Workday', via: 'portal', paidDaysAgo: 3, sentDaysAgo: 2, paymentOption: 'now' }),
    ] });
    expect(stats.windows.month.byPaymentOption).toEqual(expect.arrayContaining([
      { option: 'on_submission', orders: 1, sent: 0, stuck: 1 },
      { option: 'subito', orders: 1, sent: 1, stuck: 0 },
    ]));
    expect(stats.windows.week.families[0].topCauses).toEqual([{ key: 'captcha', label: 'CAPTCHA sul portale', count: 1 }]);
  });

  it('measures payment to send from the authorization when the charge comes after the send', () => {
    const sent = onSubmission({
      submissionStatus: 'submitted', authorizedAt: NOW - 3 * DAY, submittedAt: NOW - 2 * DAY, paidAt: NOW - 2 * DAY + HOUR, paymentStatus: 'paid',
    }, { state: 'submitted', submittedVia: 'portal' });
    const stats = buildSendStats({ nowMs: NOW, orders: [sent] });
    expect(stats.windows.month.totals).toMatchObject({ sent: 1, medianPayToSendMs: DAY });
  });

  it('puts a held or unknown charge in the stuck causes, even for an application already sent, and counts each', () => {
    const sentWith = (status: string) => onSubmission({ submissionStatus: 'submitted', submittedAt: NOW - DAY, paymentStatus: 'charge_failed', submissionCharge: { status } }, { state: 'submitted', submittedVia: 'portal' });
    const stats = buildSendStats({ nowMs: NOW, orders: [
      sentWith('held'), sentWith('held'), sentWith('unknown'), sentWith('failed'),
      // On their way or done: not a problem.
      sentWith('retry_wait'), sentWith('scheduled'),
      onSubmission({ paymentStatus: 'paid', submissionCharge: { status: 'succeeded' } }, { state: 'submitting' }),
    ] });
    const month = stats.windows.month;
    expect(month.chargeHeld).toBe(2);
    expect(month.chargeUnknown).toBe(1);
    // Only the `failed` one: a charge waiting for its retry is not refused yet.
    expect(month.chargeFailed).toBe(1);
    const labels = month.totals.topCauses.map((cause) => cause.label);
    expect(labels[0]).toBe('Addebito da decidere');
    expect(labels).toEqual(expect.arrayContaining(['Esito dell’addebito incerto']));
  });

  it('says so when the read was capped', () => {
    expect(buildSendStats({ orders: [], nowMs: NOW }).partial).toBe(false);
    expect(buildSendStats({ orders: [], nowMs: NOW, partial: true }).partial).toBe(true);
  });
});

describe('the send-stats endpoint reads a bounded set and keeps the result for a few minutes', () => {
  afterEach(() => { vi.resetModules(); });

  async function load() {
    vi.resetModules();
    vi.doMock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => ({}) }) }));
    return import('../functions/src/assistedApplicationAdminCore.js');
  }

  type Doc = { id: string; data: Record<string, unknown>; flow?: Record<string, unknown>; draft?: Record<string, unknown> };
  function fakeDb(docs: Doc[], cap = 1000) {
    const queries: unknown[][] = [];
    const reads = { flow: 0, draft: 0 };
    const subdoc = (id: string, kind: 'flow' | 'draft') => ({
      get: async () => {
        reads[kind] += 1;
        const found = docs.find((entry) => entry.id === id);
        const data = kind === 'flow' ? found?.flow : found?.draft;
        return { exists: Boolean(data), data: () => data };
      },
    });
    const db = {
      collection: () => ({
        // Each query returns the documents that carry the field it ranges over, like Firestore does.
        where: (field: string, ...rest: unknown[]) => {
          queries.push([field, ...rest]);
          return {
            limit: (limit: number) => {
              queries.push(['limit', limit]);
              const matching = docs.filter((entry) => entry.data[field] !== undefined).slice(0, cap);
              return { get: async () => ({ docs: matching.map((entry) => ({ id: entry.id, data: () => entry.data })) }) };
            },
          };
        },
        doc: (id: string) => ({
          collection: (name: string) => ({ doc: () => subdoc(id, name === 'automation' ? 'flow' : 'draft') }),
        }),
      }),
    };
    return { db, queries, reads };
  }

  const stamp = (daysAgo: number) => ({ toMillis: () => NOW - daysAgo * DAY });
  const paid = (daysAgo: number, extra: Record<string, unknown> = {}) => ({ paymentStatus: 'paid', paidAt: stamp(daysAgo), submissionStatus: 'in_progress', ...extra });
  const authorized = (daysAgo: number, extra: Record<string, unknown> = {}) => ({
    paymentStatus: 'authorized', paymentOption: 'on_submission', authorizedAt: stamp(daysAgo), submissionStatus: 'in_progress', ...extra,
  });

  it('queries the last 90 days by paidAt and by authorizedAt, joins by id, reads details only for orders that can count, and caches', async () => {
    const { handleSendStats, resetSendStatsCache } = await load();
    resetSendStatsCache();
    const { db, queries, reads } = fakeDb([
      { id: 'a1', data: paid(3), flow: { state: 'owner_takeover', heldBy: ['portal:captcha'], history: [] }, draft: { channel: { type: 'workday', label: 'Workday' } } },
      { id: 'a2', data: paid(60) },
      { id: 'a3', data: paid(5, { billingMode: 'application_concierge' }) },
      // Card registered, not charged yet: no paidAt, so only the second query finds it.
      { id: 'a4', data: authorized(4), flow: { state: 'owner_takeover', heldBy: ['portal:captcha'], history: [] }, draft: { channel: { type: 'workday', label: 'Workday' } } },
      // Charged after the send: both queries find it, it counts once.
      { id: 'a5', data: authorized(6, { paidAt: stamp(5), paymentStatus: 'paid', submissionStatus: 'submitted', submittedAt: stamp(5) }), flow: { state: 'submitted', submittedVia: 'portal', history: [] }, draft: { channel: { type: 'workday', label: 'Workday' } } },
      // A card registered and never completed (pending) is not an order.
      { id: 'a6', data: { paymentStatus: 'pending', authorizedAt: stamp(1) } },
    ]);
    const first = await handleSendStats(db, { nowMs: NOW });
    expect(first.status).toBe(200);
    expect(first.body.cached).toBe(false);
    expect(first.body.stats.partial).toBe(false);
    const workday = first.body.stats.windows.month.families.find((row: any) => row.family === 'workday');
    expect(workday).toMatchObject({ sent: 1, topCauses: [{ key: 'captcha', count: 2 }] });
    const fields = queries.filter((query) => query[0] !== 'limit').map((query) => [query[0], query[1], (query[2] as { toMillis: () => number }).toMillis()]);
    expect(fields).toEqual([['paidAt', '>=', NOW - 90 * DAY], ['authorizedAt', '>=', NOW - 90 * DAY]]);
    expect(queries.filter((query) => query[0] === 'limit')).toEqual([['limit', 1000], ['limit', 1000]]);
    // a1, a4 and a5 only: a2 is older than 30 days, a3 is concierge, a6 is not active.
    expect(reads).toEqual({ flow: 3, draft: 3 });

    const second = await handleSendStats(db, { nowMs: NOW + 2 * 60 * 1000 });
    expect(second.body.cached).toBe(true);
    expect(reads).toEqual({ flow: 3, draft: 3 });
    const refreshed = await handleSendStats(db, { nowMs: NOW + 2 * 60 * 1000, refresh: true });
    expect(refreshed.body.cached).toBe(false);
    const expired = await handleSendStats(db, { nowMs: NOW + 8 * 60 * 1000 });
    expect(expired.body.cached).toBe(false);
  });

  it('flags the numbers as partial when a query reaches the cap', async () => {
    const { handleSendStats, resetSendStatsCache } = await load();
    resetSendStatsCache();
    const many = (count: number): Doc[] => Array.from({ length: count }, (_, index) => ({ id: `b${index}`, data: paid(2) }));
    const capped = await handleSendStats(fakeDb(many(1000)).db, { nowMs: NOW });
    expect(capped.body.stats.partial).toBe(true);
    resetSendStatsCache();
    const roomy = await handleSendStats(fakeDb(many(999)).db, { nowMs: NOW });
    expect(roomy.body.stats.partial).toBe(false);
  });

  it('has a «Robot» column and every row and total adds up to the sent applications', () => {
    const stats = buildSendStats({ orders, nowMs: NOW });
    const columns = (row: any) => row.manual + row.extension + row.email + row.portal + row.other;
    for (const windowStats of Object.values(stats.windows) as any[]) {
      for (const row of [...windowStats.families, windowStats.totals]) expect(columns(row)).toBe(row.sent);
    }
    const workday = stats.windows.month.families.find((row: any) => row.family === 'workday');
    expect(workday).toMatchObject({ sent: 4, portal: 2, manual: 1, extension: 1 });
    expect(stats.windows.month.totals.portal).toBe(2);
  });

  it('counts a robot send that went through owner_takeover as «Robot», but not as without a hand', () => {
    const stats = buildSendStats({ nowMs: NOW, orders: [
      item({ family: 'workday', label: 'Workday', via: 'portal', paidDaysAgo: 3, sentDaysAgo: 2 }),
      item({ family: 'workday', label: 'Workday', via: 'portal', takeover: true, paidDaysAgo: 4, sentDaysAgo: 3 }),
    ] });
    expect(stats.windows.month.totals).toMatchObject({ sent: 2, portal: 2, automatic: 1 });
  });
});
