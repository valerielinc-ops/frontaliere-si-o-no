import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { planPage } from '../scripts/assisted-application/lib/portal/plan.mjs';
import {
  MAX_DOC_CHARS,
  PLAN_REUSE_DOC_ID,
  PLAN_REUSE_TTL_MS,
  anonymizedPageAddress,
  createPlanReuse,
  planReuseEnabled,
  datesIn,
  planReuseId,
  zurichDay,
  planReuseStore,
} from '../functions/src/assistedApplicationPlanReuse.js';

const NOW = 1_800_000_000_000;
const SECRET = randomBytes(32);
const DAY = 86_400_000;

// One Firestore document per order and id, enough for the store.
function fakeDb() {
  const docs: Record<string, unknown> = {};
  const counts = { transactions: 0 };
  const db = {
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      counts.transactions += 1;
      return work({
        get: (ref: { get: () => unknown }) => ref.get(),
        set: (ref: { set: (value: unknown) => unknown }, value: unknown) => ref.set(value),
      });
    },
    collection: () => ({
      doc: (orderId: string) => ({
        collection: () => ({
          doc: (id: string) => {
            const key = `${orderId}/${id}`;
            return {
              get: async () => ({ data: () => docs[key] }),
              set: async (value: unknown) => { docs[key] = value; },
            };
          },
        }),
      }),
    }),
  };
  return { db, docs, counts };
}

const field = (over = {}) => ({ id: 'f1', kind: 'text', label: 'Nome', required: true, ...over });
const snapshot = (fields: unknown[] = [field()], extra = {}) => ({
  url: 'https://jobs.example.test/apply/12345/form', title: 'Candidati', fields, ...extra,
});
const candidate = (over = {}) => ({
  identity: { fullName: 'Anna Prova' },
  profile: {},
  answers: {},
  job: { title: 'Magazziniere', company: 'Esempio SA' },
  ...over,
});
const plan = {
  actions: [{ fieldId: 'f1', action: 'fill', value: 'Anna', document: 'none', source: 'identity', evidence: '' }],
  missingRequired: [],
};

function setup({ model = 'model-a', nowMs = NOW } = {}) {
  const { db, docs } = fakeDb();
  const make = (opts: Record<string, unknown> = {}) => createPlanReuse({
    store: planReuseStore({ db, orderId: 'order1', key: SECRET, nowMs: () => nowMs }),
    secret: SECRET, model, nowMs: () => nowMs, ...opts,
  });
  const codex = vi.fn(async (): Promise<unknown> => structuredClone(plan));
  return { db, docs, make, codex };
}
const run = (reuse: unknown, codex: unknown, over: Record<string, unknown> = {}) => planPage({
  snapshot: snapshot(), candidate: candidate(), candidateLocale: 'it', codex, reuse, ...over,
} as never);

describe('plan reuse', () => {
  it('is off unless the switch says on', () => {
    expect(planReuseEnabled({})).toBe(false);
    expect(planReuseEnabled({ ASSISTED_APPLICATION_PLAN_REUSE: 'yes' })).toBe(false);
    expect(planReuseEnabled({ ASSISTED_APPLICATION_PLAN_REUSE: ' ON ' })).toBe(true);
  });

  it('without reuse, asks the model every time', async () => {
    const { codex } = setup();
    await run(null, codex);
    await run(null, codex);
    expect(codex).toHaveBeenCalledTimes(2);
  });

  it('the same form costs no model call and gives the same plan', async () => {
    const { make, codex } = setup();
    const first = await run(make(), codex);
    const reuse = make();
    const second = await run(reuse, codex);
    expect(codex).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(reuse.stats()).toMatchObject({ reused: 1, callsAvoided: 1, modelCalls: 0 });
  });

  it('keeps the plan encrypted and without the candidate in clear', async () => {
    const { make, codex, docs } = setup();
    await run(make(), codex);
    const stored = JSON.stringify(docs[`order1/${PLAN_REUSE_DOC_ID}`]);
    expect(stored).not.toContain('Anna');
    expect(stored).not.toContain('Magazziniere');
    expect(stored).not.toContain('jobs.example.test');
  });

  const selectField = (options: string[]) => snapshot([field({ kind: 'select', options })]);
  it.each([
    ['an option more', { snapshot: selectField(['a', 'b']) }, { snapshot: selectField(['a', 'b', 'c']) }],
    ['a label changed', {}, { snapshot: snapshot([field({ label: 'Cognome' })]) }],
    ['a field turned optional', {}, { snapshot: snapshot([field({ required: false })]) }],
    ['a limit changed', {}, { snapshot: snapshot([field({ maxLength: 10 })]) }],
    ['a fact changed', {}, { candidate: candidate({ identity: { fullName: 'Anna Altra' } }) }],
    ['another posting', {}, { candidate: candidate({ job: { title: 'Autista', company: 'Esempio SA' } }) }],
    ['another page', {}, { snapshot: { ...snapshot(), url: 'https://jobs.example.test/apply/other/step2' } }],
    ['another locale (prompt)', {}, { candidateLocale: 'de' }],
  ])('%s: plans again', async (_name, first, second) => {
    const { make, codex } = setup();
    await run(make(), codex, first);
    const reuse = make();
    await run(reuse, codex, second);
    expect(codex).toHaveBeenCalledTimes(2);
    expect(reuse.stats().reused).toBe(0);
  });

  it('another model plans again', async () => {
    const a = setup({ model: 'model-a' });
    await run(a.make(), a.codex);
    await run(a.make({ model: 'model-b' }), a.codex);
    expect(a.codex).toHaveBeenCalledTimes(2);
  });

  it('another rules version or prompt gives another key', () => {
    const base = { secret: SECRET, url: snapshot().url, payload: { form: { fields: [] }, candidate: {} }, systemPrompt: 's', schema: {}, model: 'm' };
    const id = (over = {}) => planReuseId({ ...base, ...over });
    expect(id()).toBe(id());
    expect(id({ rulesVersion: 2 })).not.toBe(id({ rulesVersion: 1 }));
    expect(id({ systemPrompt: 't' })).not.toBe(id());
  });

  it('a page with portal errors is never reused nor stored', async () => {
    const { make, codex, docs } = setup();
    const withErrors = { snapshot: snapshot([field({ invalid: true })], { errors: ['Valore non valido'] }) };
    const reuse = make();
    await run(reuse, codex, withErrors);
    await run(reuse, codex, withErrors);
    expect(codex).toHaveBeenCalledTimes(2);
    expect(reuse.stats()).toMatchObject({ bypassed: 2, reused: 0 });
    expect(docs[`order1/${PLAN_REUSE_DOC_ID}`]).toBeUndefined();
    // A stored plan of the clean form is not used for the rejected one either.
    await run(make(), codex);
    await run(make(), codex, withErrors);
    expect(codex).toHaveBeenCalledTimes(4);
  });

  it('drops a stored plan after 14 days', async () => {
    const a = setup();
    await run(a.make(), a.codex);
    const reuse = createPlanReuse({
      store: planReuseStore({ db: a.db, orderId: 'order1', key: SECRET, nowMs: () => NOW + PLAN_REUSE_TTL_MS + 1 }),
      secret: SECRET, model: 'model-a', nowMs: () => NOW,
    });
    await run(reuse, a.codex);
    expect(a.codex).toHaveBeenCalledTimes(2);
  });

  it('does not share plans between orders', async () => {
    const a = setup();
    await run(a.make(), a.codex);
    const other = createPlanReuse({
      store: planReuseStore({ db: a.db, orderId: 'order2', key: SECRET, nowMs: () => NOW }),
      secret: SECRET, model: 'model-a', nowMs: () => NOW,
    });
    await run(other, a.codex);
    expect(a.codex).toHaveBeenCalledTimes(2);
  });

  it('discards a stored plan the guards of today no longer accept, and plans again', async () => {
    const { make, codex } = setup();
    await run(make(), codex);
    const reuse = make();
    // The guard answers differently from when the plan was stored (a rule changed).
    const changedGuard = vi.fn(() => ({ actions: [], missingRequired: [{ fieldId: 'f1' }] }));
    await planPage({
      snapshot: snapshot(), candidate: candidate(), candidateLocale: 'it', codex,
      reuse: { plan: (args: Record<string, unknown>) => reuse.plan({ ...args, guard: changedGuard } as never) },
    } as never);
    expect(changedGuard).toHaveBeenCalledTimes(2); // the stored plan, then the fresh one
    expect(codex).toHaveBeenCalledTimes(2);
    expect(reuse.stats()).toMatchObject({ discarded: 1, reused: 0, modelCalls: 1 });
  });

  it('discards a stored plan that is not a plan of the schema', async () => {
    const { db, docs } = fakeDb();
    const store = planReuseStore({ db, orderId: 'order1', key: SECRET, nowMs: () => NOW });
    const reuse = createPlanReuse({ store, secret: SECRET, model: 'm', nowMs: () => NOW });
    const schema = { type: 'object', required: ['actions'], properties: { actions: { type: 'array' } }, additionalProperties: false };
    const args = {
      url: snapshot().url, payload: { form: { fields: [] }, candidate: {} }, fields: [], errors: [], systemPrompt: 's', schema,
      guard: (raw: unknown) => ({ seen: raw }),
    };
    await reuse.plan({ ...args, ask: async () => ({ actions: [] }) });
    // Tamper: the same key now holds an answer that no longer fits the schema.
    const entries = (docs[`order1/${PLAN_REUSE_DOC_ID}`] as { entries: Record<string, { enc: unknown }> }).entries;
    const [id] = Object.keys(entries);
    await store.put(id, { raw: { actions: 'oops' }, guarded: 'whatever' });
    const ask = vi.fn(async () => ({ actions: [] }));
    const nextRun = createPlanReuse({ store, secret: SECRET, model: 'm', nowMs: () => NOW });
    await nextRun.plan({ ...args, ask });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(nextRun.stats()).toMatchObject({ discarded: 1, reused: 0 });
  });

  it('a store that fails never stops the plan', async () => {
    const codex = vi.fn(async () => structuredClone(plan));
    const store = { get: async () => { throw new Error('down'); }, put: async () => { throw new Error('down'); } };
    const reuse = createPlanReuse({ store, secret: SECRET, model: 'm' });
    await expect(run(reuse, codex)).resolves.toMatchObject({ actions: expect.any(Array) });
  });

  it('keeps only the newest entries', async () => {
    const { db, docs } = fakeDb();
    let now = NOW;
    const store = planReuseStore({ db, orderId: 'order1', key: SECRET, nowMs: () => now });
    for (let i = 0; i < 40; i += 1) { now += 1; await store.put(`id${i}`, { raw: {}, guarded: 'x' }); }
    const entries = (docs[`order1/${PLAN_REUSE_DOC_ID}`] as { entries: Record<string, unknown> }).entries;
    expect(Object.keys(entries)).toHaveLength(30);
    expect(entries.id39).toBeTruthy();
    expect(entries.id0).toBeUndefined();
  });

  it('twin steps with the same fields and another title are two plans', async () => {
    const { make, codex } = setup();
    await run(make(), codex, { snapshot: { ...snapshot(), title: 'Esperienza 1' } });
    await run(make(), codex, { snapshot: { ...snapshot(), title: 'Esperienza 2' } });
    expect(codex).toHaveBeenCalledTimes(2);
    await run(make(), codex, { snapshot: { ...snapshot(), title: 'Esperienza 1' } });
    expect(codex).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['?step=2 against ?step=1', '/apply/form?step=1', '/apply/form?step=2'],
    ['a step in the fragment', '/apply/form#/step/2', '/apply/form#/step/3'],
    ['a short number in the path', '/apply/1/form', '/apply/2/form'],
    ['a step segment', '/apply/step-1', '/apply/step-2'],
  ])('%s: two plans', async (_name, first, second) => {
    const { make, codex } = setup();
    const at = (path: string) => ({ snapshot: { ...snapshot(), url: `https://jobs.example.test${path}` } });
    await run(make(), codex, at(first));
    await run(make(), codex, at(second));
    expect(codex).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a session in the query', '/apply/form?sid=aaa111', '/apply/form?sid=bbb222'],
    ['a long id in the path', '/apply/12345678/form', '/apply/87654321/form'],
    ['a token in the fragment', '/apply/form#access_token=abc', '/apply/form#access_token=def'],
    ['a step parameter in another order', '/apply/form?step=2&lang=it', '/apply/form?lang=de&step=2'],
  ])('%s: one plan', async (_name, first, second) => {
    const { make, codex } = setup();
    const at = (path: string) => ({ snapshot: { ...snapshot(), url: `https://jobs.example.test${path}` } });
    await run(make(), codex, at(first));
    await run(make(), codex, at(second));
    expect(codex).toHaveBeenCalledTimes(1);
  });

  it('the same page coming back in a run is planned again; in the next run it is reused', async () => {
    const { make, codex } = setup();
    const round = make();
    await run(round, codex);
    await run(round, codex);
    await run(round, codex);
    expect(codex).toHaveBeenCalledTimes(3);
    expect(round.stats()).toMatchObject({ reused: 0, repeated: 2, modelCalls: 3 });
    const next = make();
    await run(next, codex);
    expect(codex).toHaveBeenCalledTimes(3);
    expect(next.stats().reused).toBe(1);
    // A page reused from the store counts as seen too.
    await run(next, codex);
    expect(codex).toHaveBeenCalledTimes(4);
  });

  it('writes in a transaction', async () => {
    const { db, counts } = fakeDb();
    const store = planReuseStore({ db, orderId: 'order1', key: SECRET, nowMs: () => NOW });
    await store.put('a', { raw: {}, guarded: 'x' });
    await store.put('b', { raw: {}, guarded: 'x' });
    expect(counts.transactions).toBe(2);
  });

  it('drops the oldest plans to stay under the size limit, and stores none that exceeds it alone', async () => {
    const { db, docs } = fakeDb();
    let now = NOW;
    const store = planReuseStore({ db, orderId: 'order1', key: SECRET, nowMs: () => now });
    const size = () => JSON.stringify(docs[`order1/${PLAN_REUSE_DOC_ID}`]).length;
    for (let i = 0; i < 6; i += 1) { now += 1; await store.put(`id${i}`, { raw: { pad: 'x'.repeat(200_000) }, guarded: 'x' }); }
    const entries = Object.keys((docs[`order1/${PLAN_REUSE_DOC_ID}`] as { entries: object }).entries);
    expect(size()).toBeLessThanOrEqual(MAX_DOC_CHARS);
    expect(entries).toEqual(['id5', 'id4']);
    // One plan that is too big by itself: nothing is written, the others stay.
    now += 1;
    expect(await store.put('huge', { raw: { pad: 'x'.repeat(600_000) }, guarded: 'x' })).toBe(false);
    expect(Object.keys((docs[`order1/${PLAN_REUSE_DOC_ID}`] as { entries: object }).entries)).toEqual(['id5', 'id4']);
    expect(await store.get('id5')).toBeTruthy();
  });

  it('anonymizes the page address', () => {
    expect(anonymizedPageAddress('https://Jobs.Example.test/apply/12345/Form?x=1#y')).toBe('jobs.example.test/apply/*/form');
    expect(anonymizedPageAddress('nope')).toBe('');
    expect(anonymizedPageAddress('https://jobs.example.test/apply/2/step-3/abcdef123456?sid=zzz&step=2#/section/4'))
      .toBe('jobs.example.test/apply/2/step-3/*?step=2#/section/4');
  });
});

// The clock is the real Date, faked: the key, the guards (ageAt) and the store read the same instant.
describe('plan reuse over time', () => {
  const at = (iso: string) => vi.setSystemTime(new Date(iso));
  const MADE = '2027-03-10T12:00:00Z'; // 13:00 in Zurich (CET)
  const signatureForm = () => snapshot([field(), field({ id: 'f2', label: 'Data', kind: 'text' })]);
  const signaturePlan = (value: string) => ({
    actions: [
      ...plan.actions,
      { fieldId: 'f2', action: 'fill', value, document: 'none', source: 'rule', evidence: '' },
    ],
    missingRequired: [],
  });
  const make = (codex: unknown) => {
    const { db } = fakeDb();
    return () => createPlanReuse({ store: planReuseStore({ db, orderId: 'order1', key: SECRET }), secret: SECRET, model: 'm' });
  };
  const runSignature = (reuse: unknown, codex: unknown, over: Record<string, unknown> = {}) => run(reuse, codex, { snapshot: signatureForm(), ...over });

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); at(MADE); });
  afterEach(() => { vi.useRealTimers(); });

  it('the same form the day after costs no model call and gives the same plan', async () => {
    const codex = vi.fn(async () => structuredClone(plan));
    const reuse = make(codex);
    const first = await run(reuse(), codex);
    at('2027-03-11T12:00:00Z');
    const next = reuse();
    expect(await run(next, codex)).toEqual(first);
    expect(codex).toHaveBeenCalledTimes(1);
    expect(next.stats().reused).toBe(1);
  });

  it('is unchanged around midnight in Zurich when the plan holds no date', async () => {
    const codex = vi.fn(async () => structuredClone(plan));
    const reuse = make(codex);
    at('2027-03-10T22:59:00Z'); // 23:59
    await run(reuse(), codex);
    at('2027-03-10T23:01:00Z'); // 00:01 of the next day
    await run(reuse(), codex);
    expect(codex).toHaveBeenCalledTimes(1);
  });

  it('plans again on the birthday, not before', async () => {
    const withBirth = { candidate: candidate({ profile: { dateOfBirth: '1990-03-11' } }) };
    const codex = vi.fn(async () => structuredClone(plan));
    const reuse = make(codex);
    await run(reuse(), codex, withBirth);
    at('2027-03-10T23:00:00Z');
    await run(reuse(), codex, withBirth);
    expect(codex).toHaveBeenCalledTimes(1);
    at('2027-03-11T12:00:00Z');
    await run(reuse(), codex, withBirth);
    expect(codex).toHaveBeenCalledTimes(2);
    // A candidate with no date of birth has no age to change.
    await run(reuse(), codex);
    at('2027-03-20T12:00:00Z');
    await run(reuse(), codex);
    expect(codex).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['ISO', '2027-03-10'],
    ['dd.mm.yyyy', '10.03.2027'],
    ['dd/mm/yyyy', '10/03/2027'],
    ['mm/dd/yyyy', '03/10/2027'],
    ['one digit', '3/10/2027'],
    ['in a line', 'Lugano, 10.03.2027'],
  ])('a plan with today\'s date written in (%s) holds that day only', async (_name, value) => {
    const codex = vi.fn(async () => signaturePlan(value));
    const reuse = make(codex);
    const first = await runSignature(reuse(), codex);
    at('2027-03-10T18:00:00Z');
    expect(await runSignature(reuse(), codex)).toEqual(first);
    expect(codex).toHaveBeenCalledTimes(1);
    at('2027-03-11T12:00:00Z');
    const next = reuse();
    await runSignature(next, codex);
    expect(codex).toHaveBeenCalledTimes(2);
    expect(next.stats()).toMatchObject({ discarded: 1, reused: 0 });
  });

  it('a date written without a leading zero is read as well', () => {
    expect([...datesIn('1.3.2027')].sort()).toEqual(['2027-01-03', '2027-03-01']);
    expect([...datesIn('Ort, Datum: 2027-03-10')]).toEqual(['2027-03-10']);
    expect(datesIn('t 12:30, 2027')).toEqual(new Set());
  });

  it('a plan holds its day until midnight in Zurich, not in UTC', async () => {
    const codex = vi.fn(async () => signaturePlan('10.03.2027'));
    const reuse = make(codex);
    await runSignature(reuse(), codex);
    at('2027-03-10T22:59:00Z'); // 23:59 in Zurich
    await runSignature(reuse(), codex);
    expect(codex).toHaveBeenCalledTimes(1);
    at('2027-03-10T23:00:00Z'); // 00:00 in Zurich, still the 10th in UTC
    await runSignature(reuse(), codex);
    expect(codex).toHaveBeenCalledTimes(2);
    expect(zurichDay(Date.parse('2027-03-10T23:00:00Z'))).toBe('2027-03-11');
  });

  it('a plan made just after midnight in Zurich holds the Zurich day, or the UTC one the model wrote', async () => {
    at('2027-03-10T23:30:00Z'); // 00:30 on the 11th in Zurich, the 10th in UTC
    const zurich = vi.fn(async () => signaturePlan('11.03.2027'));
    const reuseZurich = make(zurich);
    await runSignature(reuseZurich(), zurich);
    at('2027-03-11T10:00:00Z');
    await runSignature(reuseZurich(), zurich);
    expect(zurich).toHaveBeenCalledTimes(1);

    at('2027-03-10T23:30:00Z');
    const utc = vi.fn(async () => signaturePlan('10.03.2027'));
    const reuseUtc = make(utc);
    await runSignature(reuseUtc(), utc);
    at('2027-03-11T00:30:00Z'); // the UTC day is over
    await runSignature(reuseUtc(), utc);
    expect(utc).toHaveBeenCalledTimes(2);
  });

  it('a date that is a fact of the candidate is no date of the day', async () => {
    const facts = { candidate: candidate({ answers: { availability: '10.03.2027' } }) };
    const codex = vi.fn(async () => signaturePlan('2027-03-10'));
    const reuse = make(codex);
    await runSignature(reuse(), codex, facts);
    at('2027-03-12T12:00:00Z');
    await runSignature(reuse(), codex, facts);
    expect(codex).toHaveBeenCalledTimes(1);
    // The same date inside a timestamp is not a statement of it.
    const stamped = { candidate: candidate({ answers: { savedAt: '2027-03-10T09:00:00Z' } }) };
    at(MADE);
    const other = make(codex);
    await runSignature(other(), codex, stamped);
    at('2027-03-12T12:00:00Z');
    await runSignature(other(), codex, stamped);
    expect(codex).toHaveBeenCalledTimes(3);
  });

  it('another date in the form, one that is not today\'s, does not bind the plan to a day', async () => {
    const codex = vi.fn(async () => signaturePlan('15.04.2027'));
    const reuse = make(codex);
    await runSignature(reuse(), codex);
    at('2027-03-20T12:00:00Z');
    await runSignature(reuse(), codex);
    expect(codex).toHaveBeenCalledTimes(1);
  });

  it('plans again after 14 days, not before', async () => {
    const codex = vi.fn(async () => structuredClone(plan));
    const reuse = make(codex);
    await run(reuse(), codex);
    at('2027-03-23T12:00:00Z'); // 13 days
    await run(reuse(), codex);
    expect(codex).toHaveBeenCalledTimes(1);
    at('2027-03-25T12:00:00Z'); // 15 days
    await run(reuse(), codex);
    expect(codex).toHaveBeenCalledTimes(2);
  });
});
