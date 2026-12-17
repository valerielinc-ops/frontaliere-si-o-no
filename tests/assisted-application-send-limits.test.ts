import { describe, expect, it } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import {
  DAY_MS,
  RESERVATION_TTL_MS,
  gateSubmitDispatch,
  limitKeys,
  parsePauseMinutes,
  parseSendLimitsConfig,
  postingExpiresWithin24h,
  readSendLimitsConfig,
  recordManualSend,
} from '../functions/src/assistedApplicationSendLimits.js';
import { computeDueAt, runAutomationSweep } from '../functions/src/assistedApplicationAutomation.js';
import { runAutomationEffect } from '../functions/src/assistedApplicationAutomationEffects.js';
import { sendWaitDueAt, sendWaitLabel } from '../functions/src/assistedApplicationSendWait.js';

const now = Date.UTC(2026, 11, 17, 9, 0, 0);
const MIN = 60 * 1000;
const noPause = { minMinutes: 0, maxMinutes: 0 };
const config = (over: Record<string, unknown> = {}) => ({ enabled: true, portalLimit: 8, employerLimit: 2, pause: noPause, ...over });
const orderPath = (id: string) => `assisted_applications/${id}`;

type Seed = {
  company?: string; channel?: Record<string, unknown>; validThrough?: string;
  flow?: Record<string, unknown>; record?: Record<string, unknown> | null; round?: number;
};

function seed(store: ReturnType<typeof createMemoryFirestore>, id: string, options: Seed = {}) {
  const round = options.round ?? 1;
  store.docs.set(orderPath(id), {
    paymentStatus: 'paid', submissionStatus: 'in_progress', automationState: 'submitting',
    companyName: options.company ?? `Azienda ${id}`, companyKey: 'aggregatore-condiviso',
  });
  store.docs.set(`${orderPath(id)}/automation/flow`, {
    state: 'submitting', round, dispatch: { mode: 'submit', round, attempts: 1, requestedAt: now }, ...(options.flow || {}),
  });
  store.docs.set(`${orderPath(id)}/ai_drafts/current`, {
    status: 'ready', round,
    channel: options.channel ?? { type: 'workday', host: 'x.myworkdayjobs.com' },
    job: options.validThrough ? { validThrough: options.validThrough } : {},
  });
  if (options.record) store.docs.set(`${orderPath(id)}/automation/submission`, { [`r${round}`]: options.record });
}

/** The run sent: its submission record proves it (the gate has let it start before). */
function markSent(store: ReturnType<typeof createMemoryFirestore>, id: string, sentAt: number, round = 1) {
  store.docs.set(`${orderPath(id)}/automation/submission`, { [`r${round}`]: { state: 'sent', sentAt, clickedAt: sentAt } });
}

/** Firestore serializes conflicting transactions: the memory store runs them one after the other too. */
function serialized(store: ReturnType<typeof createMemoryFirestore>) {
  const original = store.db.runTransaction.bind(store.db);
  let tail: Promise<unknown> = Promise.resolve();
  store.db.runTransaction = (callback: any) => {
    const run = tail.then(() => original(callback));
    tail = run.catch(() => undefined);
    return run;
  };
}

const flowOf = (store: ReturnType<typeof createMemoryFirestore>, id: string) => store.read(`${orderPath(id)}/automation/flow`) as any;
const gate = (store: ReturnType<typeof createMemoryFirestore>, id: string, over: Record<string, unknown> = {}) => gateSubmitDispatch({
  db: store.db, orderId: id, flow: flowOf(store, id), nowMs: now, config: config(), rng: () => 0.5, ...over,
}) as Promise<any>;

describe('configuration', () => {
  it('is off unless the switch says on, and an empty or invalid value is the default', () => {
    expect(parseSendLimitsConfig({}).enabled).toBe(false);
    expect(parseSendLimitsConfig({ flag: 'off' }).enabled).toBe(false);
    expect(parseSendLimitsConfig({ flag: 'On' }).enabled).toBe(true);
    expect(parseSendLimitsConfig({ flag: 'on' })).toMatchObject({ portalLimit: 8, employerLimit: 2, pause: { minMinutes: 3, maxMinutes: 6 } });
    expect(parseSendLimitsConfig({ flag: 'on', portalLimit: '12', employerLimit: '1', pause: '1-2' }))
      .toMatchObject({ portalLimit: 12, employerLimit: 1, pause: { minMinutes: 1, maxMinutes: 2 } });
    for (const bad of ['', '0', '-3', 'abc', '2.5', '99999']) {
      expect(parseSendLimitsConfig({ flag: 'on', portalLimit: bad, employerLimit: bad })).toMatchObject({ portalLimit: 8, employerLimit: 2 });
    }
    expect(parsePauseMinutes('5')).toEqual({ minMinutes: 5, maxMinutes: 5 });
    expect(parsePauseMinutes('0-0')).toEqual({ minMinutes: 0, maxMinutes: 0 });
    for (const bad of ['', '6-3', 'x-y', '3-', '-4', '1-999']) expect(parsePauseMinutes(bad)).toEqual({ minMinutes: 3, maxMinutes: 6 });
  });

  it('reads Remote Config, failing closed on the switch and to the default on a value', async () => {
    const values: Record<string, string> = { ASSISTED_APPLICATION_SEND_LIMITS: 'on', ASSISTED_APPLICATION_PORTAL_DAILY_LIMIT: '5' };
    const read = async (key: string) => {
      if (key === 'ASSISTED_APPLICATION_SEND_PAUSE_MINUTES') throw new Error('rc down');
      return values[key] ?? '';
    };
    expect(await readSendLimitsConfig(read)).toMatchObject({ enabled: true, portalLimit: 5, employerLimit: 2, pause: { minMinutes: 3, maxMinutes: 6 } });
    expect((await readSendLimitsConfig(async () => { throw new Error('rc down'); })).enabled).toBe(false);
    expect((await readSendLimitsConfig(async () => '')).enabled).toBe(false);
  });
});

describe('keys', () => {
  it('keys the employer by the name shown, not by the aggregator companyKey', () => {
    const a = limitKeys({ companyName: 'Rossi Logistica SA', companyKey: 'ipersonal' }, { channel: { type: 'workday' } });
    const b = limitKeys({ companyName: 'Bianchi Edilizia SA', companyKey: 'ipersonal' }, { channel: { type: 'workday' } });
    expect(a.employer).toBe('e_rossi-logistica-sa');
    expect(b.employer).not.toBe(a.employer);
    expect(a.portal).toBe('p_f_workday');
  });

  it('counts an e-mail for the employer only, and an own site by its host', () => {
    expect(limitKeys({ companyName: 'Verdi SA' }, { channel: { type: 'email', email: 'a@example.org' } })).toEqual({ employer: 'e_verdi-sa', portal: null });
    expect(limitKeys({ companyName: 'Verdi SA' }, { channel: { type: 'employer_site', host: 'Lavoro.Esempio.CH' } }).portal).toBe('p_h_lavoro.esempio.ch');
    expect(limitKeys({ companyName: 'Verdi SA' }, { channel: { type: 'unknown' } }).portal).toBeNull();
  });

  it('reads the posting end: within 24 hours, a date alone valid through its end of day', () => {
    expect(postingExpiresWithin24h({ job: { validThrough: new Date(now + 5 * 3600_000).toISOString() } }, now)).toBe(true);
    expect(postingExpiresWithin24h({ job: { validThrough: new Date(now + 30 * 3600_000).toISOString() } }, now)).toBe(false);
    expect(postingExpiresWithin24h({ job: { validThrough: new Date(now - 3600_000).toISOString() } }, now)).toBe(false);
    expect(postingExpiresWithin24h({ job: { validThrough: '2026-12-17' } }, now)).toBe(true);
    expect(postingExpiresWithin24h({ job: { validThrough: '' } }, now)).toBe(false);
    expect(postingExpiresWithin24h({ job: { validThrough: 'presto' } }, now)).toBe(false);
  });
});

describe('the daily limit of a portal', () => {
  it('delays the ninth send, then lets it go after a day, without using an attempt', async () => {
    const store = createMemoryFirestore();
    for (let i = 1; i <= 8; i += 1) {
      seed(store, `p${i}`);
      expect(await gate(store, `p${i}`)).toMatchObject({ wait: false, reserved: true });
      markSent(store, `p${i}`, now - 10 * MIN + i * MIN);
    }
    seed(store, 'p9');
    const waiting = await gate(store, 'p9');
    expect(waiting).toMatchObject({ wait: true, cause: 'portal_daily_limit', until: now - 9 * MIN + DAY_MS });
    expect(flowOf(store, 'p9')).toMatchObject({ state: 'submitting', sendWait: { cause: 'portal_daily_limit', until: now - 9 * MIN + DAY_MS, round: 1 }, dispatch: { attempts: 1 } });
    expect(store.read(orderPath('p9')).automationDueAt).toBe(now - 9 * MIN + DAY_MS);
    expect(computeDueAt(flowOf(store, 'p9'))).toBe(now - 9 * MIN + DAY_MS);
    expect(sendWaitDueAt(flowOf(store, 'p9'))).toBe(now - 9 * MIN + DAY_MS);

    // Not due a second before: the sweep does not even pick it.
    const dispatches: any[] = [];
    const runEffect = (context: any) => runAutomationEffect(context, {
      dispatch: async (args: any) => { dispatches.push(args); return { ok: true }; },
      sendLimitGate: (args: any) => gateSubmitDispatch({ ...args, config: config() }),
    });
    await runAutomationSweep({ db: store.db, runEffect, nowMs: now - 9 * MIN + DAY_MS - 1 });
    expect(dispatches).toEqual([]);

    const summary: any = await runAutomationSweep({ db: store.db, runEffect, nowMs: now - 9 * MIN + DAY_MS });
    expect(summary).toMatchObject({ sendLimitResumed: 1, failed: 0 });
    expect(dispatches).toEqual([{ orderId: 'p9', mode: 'submit', round: 1 }]);
    expect(flowOf(store, 'p9')).toMatchObject({ sendWait: null, dispatch: { attempts: 1, requestedAt: now - 9 * MIN + DAY_MS } });
    expect(store.read(orderPath('p9')).automationDueAt).not.toBe(now - 9 * MIN + DAY_MS);
  });

  it('asks again when the place is still taken, and says so again', async () => {
    const store = createMemoryFirestore();
    for (let i = 1; i <= 2; i += 1) {
      seed(store, `q${i}`);
      await gate(store, `q${i}`, { config: config({ portalLimit: 2 }), nowMs: now + i * 3 * 3600_000 });
      markSent(store, `q${i}`, now + i * 3 * 3600_000);
    }
    seed(store, 'q3');
    const first = await gate(store, 'q3', { config: config({ portalLimit: 2 }), nowMs: now + 7 * 3600_000 });
    expect(first.until).toBe(now + 3 * 3600_000 + DAY_MS);
    const again = await gate(store, 'q3', { config: config({ portalLimit: 2 }), nowMs: first.until });
    expect(again).toMatchObject({ wait: false, reserved: true });
    seed(store, 'q4');
    const next = await gate(store, 'q4', { config: config({ portalLimit: 2 }), nowMs: first.until });
    expect(next).toMatchObject({ wait: true, cause: 'portal_daily_limit' });
    // The wait started at the first look, and moves only its end.
    expect(flowOf(store, 'q4').sendWait.since).toBe(first.until);
  });

  it('does not let two simultaneous launches pass the limit', async () => {
    const store = createMemoryFirestore();
    serialized(store);
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
    for (const id of ids) seed(store, id);
    const results = await Promise.all(ids.map((id) => gate(store, id, { config: config({ portalLimit: 3 }) })));
    expect(results.filter((result) => !result.wait)).toHaveLength(3);
    expect(results.filter((result) => result.wait && result.cause === 'portal_daily_limit')).toHaveLength(3);
    const ledger = store.read('assisted_application_send_limits/p_f_workday') as any;
    expect(ledger.entries).toHaveLength(3);
  });

  it('is the same for a send that is granted twice (a watchdog redispatch holds one place)', async () => {
    const store = createMemoryFirestore();
    seed(store, 'r1');
    expect(await gate(store, 'r1')).toMatchObject({ wait: false, reserved: true });
    expect(await gate(store, 'r1')).toMatchObject({ wait: false, reserved: false });
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).entries).toHaveLength(1);
  });
});

describe('what counts as a send', () => {
  it('gives the place back when the run fails before sending, and keeps it while the run is under way', async () => {
    const store = createMemoryFirestore();
    for (const id of ['f1', 'f2']) { seed(store, id); await gate(store, id, { config: config({ portalLimit: 2 }) }); }
    seed(store, 'f3');
    expect(await gate(store, 'f3', { config: config({ portalLimit: 2 }), nowMs: now + 5 * MIN }))
      .toMatchObject({ wait: true, cause: 'portal_daily_limit', until: now + 35 * MIN });
    // f1's run failed before sending: the flow left `submitting`, the place is free.
    store.docs.set(`${orderPath('f1')}/automation/flow`, { state: 'owner_takeover', round: 1, heldBy: ['submit_failed'] });
    expect(await gate(store, 'f3', { config: config({ portalLimit: 2 }), nowMs: now + 6 * MIN })).toMatchObject({ wait: false, reserved: true });
  });

  it('gives back a reservation that outlived its run', async () => {
    const store = createMemoryFirestore();
    seed(store, 't1');
    await gate(store, 't1', { config: config({ portalLimit: 1 }) });
    seed(store, 't2');
    expect(await gate(store, 't2', { config: config({ portalLimit: 1 }), nowMs: now + RESERVATION_TTL_MS - MIN })).toMatchObject({ wait: true });
    expect(await gate(store, 't2', { config: config({ portalLimit: 1 }), nowMs: now + RESERVATION_TTL_MS })).toMatchObject({ wait: false });
  });

  it('counts an uncertain send as a send, and never holds back the order whose record shows it', async () => {
    const store = createMemoryFirestore();
    seed(store, 'u1', { record: { state: 'sending', channel: 'portal', clickedAt: now - 10 * MIN, confirmedNotSent: false } });
    store.docs.set('assisted_application_send_limits/p_f_workday', {
      entries: [{ o: 'u1', r: 1, at: now - 20 * MIN, st: 'reserved' }], urgent: [],
    });
    seed(store, 'u2');
    // u1's click may have left: it is a send now, for good, even if its flow moved on.
    store.docs.set(`${orderPath('u1')}/automation/flow`, { state: 'owner_takeover', round: 1, heldBy: ['portal_ambiguous'] });
    expect(await gate(store, 'u2', { config: config({ portalLimit: 1 }) })).toMatchObject({ wait: true, cause: 'portal_daily_limit', until: now - 10 * MIN + DAY_MS });
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).entries[0]).toMatchObject({ o: 'u1', st: 'counted', at: now - 10 * MIN });
    // The order with the uncertain send itself is never re-dispatched by the limit: it passes to the submission guard.
    store.docs.set(`${orderPath('u1')}/automation/flow`, { state: 'submitting', round: 1, dispatch: { mode: 'submit', attempts: 1 } });
    expect(await gate(store, 'u1', { config: config({ portalLimit: 1 }) })).toMatchObject({ wait: false });
  });

  it('does not count `submittedAt`, which the end of the CV upload also writes', async () => {
    const store = createMemoryFirestore();
    seed(store, 's1');
    store.docs.set(orderPath('s1'), { ...(store.read(orderPath('s1')) as any), submittedAt: now - MIN });
    seed(store, 's2');
    await gate(store, 's2', { config: config({ portalLimit: 1 }) });
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).entries).toHaveLength(1);
    expect(await gate(store, 's1', { config: config({ portalLimit: 2 }) })).toMatchObject({ wait: false });
  });

  it('counts the owner\'s own sends and never blocks them', async () => {
    const store = createMemoryFirestore();
    for (let i = 1; i <= 3; i += 1) {
      seed(store, `m${i}`, { flow: { state: 'owner_takeover' } });
      expect(await recordManualSend({ db: store.db, orderId: `m${i}`, nowMs: now, config: config({ portalLimit: 2 }) })).toMatchObject({ recorded: true });
    }
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).entries).toHaveLength(3);
    seed(store, 'm4');
    expect(await gate(store, 'm4', { config: config({ portalLimit: 2 }) })).toMatchObject({ wait: true, cause: 'portal_daily_limit', until: now + DAY_MS });
    // Twice for the same round is one send.
    await recordManualSend({ db: store.db, orderId: 'm1', nowMs: now + MIN, config: config() });
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).entries).toHaveLength(3);
    expect(await recordManualSend({ db: store.db, orderId: 'm1', config: config({ enabled: false }) })).toMatchObject({ recorded: false });
  });
});

describe('the daily limit of an employer', () => {
  it('counts e-mails and every portal together, by the employer\'s name', async () => {
    const store = createMemoryFirestore();
    seed(store, 'e1', { company: 'Rossi Logistica SA', channel: { type: 'email', email: 'a@example.org' } });
    seed(store, 'e2', { company: 'Rossi  Logistica SA', channel: { type: 'lever', host: 'jobs.lever.co' } });
    seed(store, 'e3', { company: 'rossi logistica sa', channel: { type: 'workday' } });
    seed(store, 'e4', { company: 'Bianchi Edilizia SA', channel: { type: 'workday' } });
    expect(await gate(store, 'e1')).toMatchObject({ wait: false });
    expect(await gate(store, 'e2')).toMatchObject({ wait: false });
    expect(await gate(store, 'e3')).toMatchObject({ wait: true, cause: 'employer_daily_limit' });
    expect(await gate(store, 'e4')).toMatchObject({ wait: false });
    // The e-mail took no portal place.
    expect(store.read('assisted_application_send_limits/p_f_workday')).toBeDefined();
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).entries.map((entry: any) => entry.o).sort()).toEqual(['e4']);
    expect(store.read('assisted_application_send_limits/p_f_lever')).toBeDefined();
  });

  it('keeps a refused order out of the ledger of the portal it passed', async () => {
    const store = createMemoryFirestore();
    seed(store, 'k1', { company: 'Verdi SA' });
    seed(store, 'k2', { company: 'Verdi SA' });
    await gate(store, 'k1', { config: config({ employerLimit: 1 }) });
    expect(await gate(store, 'k2', { config: config({ employerLimit: 1 }) })).toMatchObject({ wait: true, cause: 'employer_daily_limit' });
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).entries.map((entry: any) => entry.o)).toEqual(['k1']);
  });
});

describe('the pause between two sends on a portal', () => {
  const pause = { minMinutes: 3, maxMinutes: 6 };
  it('waits a random pause on the same portal, and none on another', async () => {
    const store = createMemoryFirestore();
    seed(store, 'a1'); seed(store, 'a2'); seed(store, 'a3', { channel: { type: 'lever' } });
    expect(await gate(store, 'a1', { config: config({ pause }) })).toMatchObject({ wait: false });
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).nextAt).toBe(now + 4.5 * MIN);
    expect(await gate(store, 'a2', { config: config({ pause }) })).toMatchObject({ wait: true, cause: 'portal_pause', until: now + 4.5 * MIN });
    expect(await gate(store, 'a3', { config: config({ pause }) })).toMatchObject({ wait: false });
    expect(await gate(store, 'a2', { config: config({ pause }), nowMs: now + 4.5 * MIN })).toMatchObject({ wait: false });
  });

  it('draws the pause between the bounds', async () => {
    for (const [draw, expected] of [[0, 3], [0.999, 6]] as const) {
      const store = createMemoryFirestore();
      seed(store, 'b1');
      await gate(store, 'b1', { config: config({ pause }), rng: () => draw });
      expect(Math.round(((store.read('assisted_application_send_limits/p_f_workday') as any).nextAt - now) / MIN)).toBe(expected);
    }
  });

  it('does not apply to an order whose posting ends within 24 hours', async () => {
    const store = createMemoryFirestore();
    seed(store, 'd1'); seed(store, 'd2', { validThrough: new Date(now + 6 * 3600_000).toISOString() });
    await gate(store, 'd1', { config: config({ pause }) });
    expect(await gate(store, 'd2', { config: config({ pause }) })).toMatchObject({ wait: false, reserved: true });
  });

  it('is not applied to e-mails', async () => {
    const store = createMemoryFirestore();
    seed(store, 'g1', { channel: { type: 'email' } }); seed(store, 'g2', { channel: { type: 'email' } });
    await gate(store, 'g1', { config: config({ pause }) });
    expect(await gate(store, 'g2', { config: config({ pause }) })).toMatchObject({ wait: false });
  });
});

describe('an order whose posting ends soon', () => {
  it('takes the freed place before an order that is not urgent', async () => {
    const store = createMemoryFirestore();
    const limited = config({ portalLimit: 1 });
    seed(store, 'x1');
    await gate(store, 'x1', { config: limited });
    markSent(store, 'x1', now);
    seed(store, 'x2'); // not urgent, first in line
    seed(store, 'x3', { validThrough: new Date(now + 12 * 3600_000).toISOString() });
    const slow = await gate(store, 'x2', { config: limited, nowMs: now + MIN });
    const fast = await gate(store, 'x3', { config: limited, nowMs: now + 2 * MIN });
    expect(slow.until).toBe(fast.until);
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).urgent).toEqual([{ o: 'x3', r: 1, until: fast.until }]);

    // Both wake together: the urgent one goes first, the other keeps waiting for the next place.
    const later = fast.until;
    store.docs.set(`${orderPath('x3')}/ai_drafts/current`, { ...(store.read(`${orderPath('x3')}/ai_drafts/current`) as any), job: { validThrough: new Date(later + 6 * 3600_000).toISOString() } });
    expect(await gate(store, 'x2', { config: limited, nowMs: later })).toMatchObject({ wait: true, cause: 'portal_daily_limit' });
    expect(await gate(store, 'x3', { config: limited, nowMs: later })).toMatchObject({ wait: false, reserved: true });
    expect((store.read('assisted_application_send_limits/p_f_workday') as any).urgent).toEqual([]);
  });
});

describe('switched off', () => {
  it('is identical to today: nothing read, nothing written, the effect dispatches', async () => {
    const store = createMemoryFirestore();
    for (let i = 1; i <= 12; i += 1) seed(store, `o${i}`, { company: 'Verdi SA' });
    for (let i = 1; i <= 12; i += 1) expect(await gate(store, `o${i}`, { config: config({ enabled: false }) })).toEqual({ wait: false, disabled: true });
    expect(store.list('assisted_application_send_limits')).toEqual([]);

    const dispatches: any[] = [];
    const result: any = await runAutomationEffect(
      { db: store.db, orderId: 'o1', effect: { type: 'dispatch', mode: 'submit' }, flow: flowOf(store, 'o1'), nowMs: now },
      { dispatch: async (args: any) => { dispatches.push(args); return { ok: true }; }, sendLimitGate: (args: any) => gateSubmitDispatch({ ...args, config: config({ enabled: false }) }) },
    );
    expect(result).toEqual({ ok: true });
    expect(dispatches).toHaveLength(1);
  });

  it('lets go of an order left waiting by an earlier «on»', async () => {
    const store = createMemoryFirestore();
    seed(store, 'w1', { flow: { sendWait: { cause: 'portal_daily_limit', until: now + 5 * 3600_000, since: now - MIN, round: 1 } } });
    expect(await gate(store, 'w1', { config: config({ enabled: false }), nowMs: now + MIN })).toMatchObject({ wait: false });
    expect(flowOf(store, 'w1')).toMatchObject({ sendWait: null, dispatch: { attempts: 1, requestedAt: now + MIN } });
    expect(store.list('assisted_application_send_limits')).toEqual([]);
  });

  it('never gates a draft', async () => {
    const store = createMemoryFirestore();
    const gateSpy = async () => { throw new Error('must not be asked'); };
    const dispatches: any[] = [];
    await runAutomationEffect(
      { db: store.db, orderId: 'z', effect: { type: 'dispatch', mode: 'draft' }, flow: { round: 1 }, nowMs: now },
      { dispatch: async (args: any) => { dispatches.push(args); return { ok: true }; }, sendLimitGate: gateSpy },
    );
    expect(dispatches).toHaveLength(1);
  });
});

describe('the dispatch effect over a limit', () => {
  it('does not dispatch and reports a deferral the callers settle as handled', async () => {
    const store = createMemoryFirestore();
    seed(store, 'h1', { company: 'Verdi SA' }); seed(store, 'h2', { company: 'Verdi SA' });
    const deps = {
      dispatch: async () => { throw new Error('must not dispatch'); },
      sendLimitGate: (args: any) => gateSubmitDispatch({ ...args, config: config({ employerLimit: 1 }) }),
    };
    const ok: any = await runAutomationEffect({ db: store.db, orderId: 'h1', effect: { type: 'dispatch', mode: 'submit' }, flow: flowOf(store, 'h1'), nowMs: now }, { ...deps, dispatch: async () => ({ ok: true }) });
    expect(ok).toEqual({ ok: true });
    const deferred: any = await runAutomationEffect({ db: store.db, orderId: 'h2', effect: { type: 'dispatch', mode: 'submit' }, flow: flowOf(store, 'h2'), nowMs: now }, deps);
    expect(deferred).toMatchObject({ ok: true, deferred: 'send_limit', cause: 'employer_daily_limit' });
  });
});

describe('the clock and the day the time changes', () => {
  it('counts 24 elapsed hours, not a calendar day, across the autumn change', async () => {
    // 2026-10-25 03:00 CEST becomes 02:00 CET: that day has 25 hours.
    const sentAt = Date.UTC(2026, 9, 24, 22, 30); // 00:30 CEST on the 25th
    const store = createMemoryFirestore();
    seed(store, 'dst1');
    await gate(store, 'dst1', { config: config({ portalLimit: 1 }), nowMs: sentAt });
    markSent(store, 'dst1', sentAt);
    seed(store, 'dst2');
    const waiting = await gate(store, 'dst2', { config: config({ portalLimit: 1 }), nowMs: sentAt + 3600_000 });
    expect(waiting.until).toBe(sentAt + DAY_MS);
    expect(sendWaitLabel({ cause: 'portal_daily_limit', until: waiting.until }, { nowMs: sentAt + 3600_000 }))
      .toBe('In attesa: limite giornaliero del portale, riparte alle 23:30');
    expect(await gate(store, 'dst2', { config: config({ portalLimit: 1 }), nowMs: sentAt + DAY_MS - 1 })).toMatchObject({ wait: true });
    expect(await gate(store, 'dst2', { config: config({ portalLimit: 1 }), nowMs: sentAt + DAY_MS })).toMatchObject({ wait: false });
  });

  it('counts 24 elapsed hours across the spring change', async () => {
    // 2027-03-28 02:00 CET becomes 03:00 CEST: that day has 23 hours.
    const sentAt = Date.UTC(2027, 2, 27, 22, 30); // 23:30 CET on the 27th
    const store = createMemoryFirestore();
    seed(store, 'sp1');
    await gate(store, 'sp1', { config: config({ portalLimit: 1 }), nowMs: sentAt });
    markSent(store, 'sp1', sentAt);
    seed(store, 'sp2');
    const waiting = await gate(store, 'sp2', { config: config({ portalLimit: 1 }), nowMs: sentAt + 3600_000 });
    expect(waiting.until).toBe(sentAt + DAY_MS);
    // 24 elapsed hours; on the wall clock of Zurich, 23:30 CET becomes 00:30 CEST (the 29th).
    expect(sendWaitLabel({ cause: 'portal_daily_limit', until: waiting.until }, { nowMs: sentAt + 3600_000 }))
      .toBe('In attesa: limite giornaliero del portale, riparte domani alle 00:30');
  });

  it('writes the restart time on the clock of Zurich, whatever the viewer\'s zone', () => {
    const until = Date.UTC(2026, 11, 17, 13, 35); // 14:35 in Zurich in winter
    expect(sendWaitLabel({ cause: 'portal_daily_limit', until }, { nowMs: Date.UTC(2026, 11, 17, 9, 0) })).toBe('In attesa: limite giornaliero del portale, riparte alle 14:35');
    expect(sendWaitLabel({ cause: 'employer_daily_limit', until }, { nowMs: Date.UTC(2026, 11, 17, 9, 0) })).toBe('In attesa: limite giornaliero del datore, riparte alle 14:35');
    expect(sendWaitLabel({ cause: 'portal_pause', until: Date.UTC(2026, 6, 1, 12, 5) }, { nowMs: Date.UTC(2026, 6, 1, 8, 0) })).toBe('In attesa: pausa fra due invii sullo stesso portale, riparte alle 14:05');
    // Near midnight Zurich: 23:30 UTC on the 17th is already the 18th, 00:30, in Zurich.
    expect(sendWaitLabel({ cause: 'portal_daily_limit', until: Date.UTC(2026, 11, 17, 23, 30) }, { nowMs: Date.UTC(2026, 11, 17, 22, 0) })).toBe('In attesa: limite giornaliero del portale, riparte domani alle 00:30');
    expect(sendWaitLabel({ cause: 'unknown', until: 1 })).toBe('');
  });
});
