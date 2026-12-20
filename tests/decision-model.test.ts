import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DECISION_BREAKER_THRESHOLD,
  DECISION_SHADOW_TTL_MS,
  DECISION_USES,
  decide,
  decisionThreshold,
  firestoreShadowSink,
  parseDecisionMode,
  resetDecisionModelState,
} from '../functions/src/lib/decisionModel.js';

const { loadAdminApp, writeShadowRecord, adminApps } = vi.hoisted(() => ({
  loadAdminApp: vi.fn(),
  writeShadowRecord: vi.fn(),
  adminApps: [{}],
}));
vi.mock('firebase-admin/app', () => {
  loadAdminApp();
  return { getApps: () => adminApps };
});
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({ collection: () => ({ add: writeShadowRecord }) }),
}));

const KEY = 'sk-invented-key-0000';
const TOKEN = 'cf-invented-token-0000';
const QUESTIONS = [
  {
    name: 'state', type: 'choice', instructions: 'What does this page show?',
    options: [
      { value: 'submitted', description: 'The employer has the application' },
      { value: 'form', description: 'A form to fill in' },
      { value: 'review', description: 'A last check before sending' },
      { value: 'error', description: 'Refused or a field is wrong' },
    ],
  },
  { name: 'sent', type: 'predicate', instructions: 'Has the employer received it?' },
];
const ON = { DECISION_USE_PORTAL_PAGE: 'on', DECISION_API_ENABLED: '1', DECISION_API_KEY: KEY, CF_API_TOKEN: TOKEN, CF_ACCOUNT_ID: 'acct1' };

const openAiOk = (choice = 'form', confidence = 0.97, probability = 0.02) => ({
  answers: [{ name: 'state', choice, confidence }, { name: 'sent', probability }],
});
const clefOk = (choice = 'form', confidence = 0.95, noul = 0.03) => ({
  success: true, result: { answers: { state: { choice, confidence }, sent: { noul } } },
});
const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

type Call = { url: string; init: any };
function network(handlers: { openai?: () => any; clef?: () => any }) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string, init: any) => {
    calls.push({ url, init });
    const handler = String(url).includes('openai') ? handlers.openai : handlers.clef;
    if (!handler) throw new Error('unexpected network');
    return handler();
  });
  return { calls, fetchImpl };
}
const run = (config: Record<string, string>, deps: Record<string, unknown>, extra: Record<string, unknown> = {}) => decide(
  { text: 'Bozza salvata. Lettera di motivazione* Continua', questions: QUESTIONS, use: 'portal_page', locale: 'it', ...extra },
  { config, readRemote: async () => '', ...deps },
);

beforeEach(() => {
  resetDecisionModelState();
  adminApps.splice(0, adminApps.length, {});
  loadAdminApp.mockClear();
  writeShadowRecord.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('decide: answers', () => {
  it('skips the default shadow sink under Vitest or NODE_ENV=test and warns once', async () => {
    const net = network({ openai: () => reply(openAiOk()) });
    const config = { ...ON, DECISION_USE_PORTAL_PAGE: 'shadow' };
    const sinkResults: boolean[] = [];
    const deps = { fetchImpl: net.fetchImpl, onShadowSinkResult: (saved: boolean) => sinkResults.push(saved) };
    try {
      vi.stubEnv('VITEST', 'true');
      vi.stubEnv('NODE_ENV', 'production');
      expect((await run(config, deps)).state.reason).toBe('shadow');

      vi.stubEnv('VITEST', undefined);
      vi.stubEnv('NODE_ENV', 'test');
      expect((await run(config, deps)).state.reason).toBe('shadow');

      expect(loadAdminApp).not.toHaveBeenCalled();
      expect(writeShadowRecord).not.toHaveBeenCalled();
      expect(console.warn).toHaveBeenCalledExactlyOnceWith('decision_model: shadow records not written in tests');
      expect(sinkResults).toEqual([false, false]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports a missing Firebase Admin app as a failed default shadow sink', async () => {
    const net = network({ openai: () => reply(openAiOk()) });
    const results: boolean[] = [];
    try {
      vi.stubEnv('VITEST', undefined);
      vi.stubEnv('NODE_ENV', 'production');
      adminApps.length = 0;
      const config = { ...ON, DECISION_USE_PORTAL_PAGE: 'shadow' };
      expect((await run(config, { fetchImpl: net.fetchImpl, onShadowSinkResult: (saved: boolean) => results.push(saved) })).state.reason)
        .toBe('shadow');
      expect(results).toEqual([false]);
      expect(writeShadowRecord).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      adminApps.splice(0, adminApps.length, {});
    }
  });

  it('answers each question with confidence and provider from OpenAI', async () => {
    const net = network({ openai: () => reply(openAiOk('form', 0.97, 0.02)) });
    const out = await run(ON, { fetchImpl: net.fetchImpl });
    expect(out.state).toEqual({ answer: 'form', confidence: 0.97, provider: 'openai' });
    expect(out.sent).toEqual({ answer: false, confidence: 0.98, provider: 'openai' });
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0].init.headers.Authorization).toBe(`Bearer ${KEY}`);
  });

  it('uses the reserve once when OpenAI errors', async () => {
    const net = network({ openai: () => reply({}, 500), clef: () => reply(clefOk('review', 0.9, 0.9)) });
    const out = await run(ON, { fetchImpl: net.fetchImpl });
    expect(out.state).toEqual({ answer: 'review', confidence: 0.9, provider: 'clef' });
    expect(out.sent.answer).toBe(true);
    expect(net.calls.map((call) => call.url.includes('openai'))).toEqual([true, false]);
    expect(net.calls[1].url).toContain('/accounts/acct1/ai/run/@cf/cloudflare/clef');
  });

  it('uses the reserve when OpenAI times out, and when it invents an option', async () => {
    const timeout = Object.assign(new Error('x'), { name: 'TimeoutError' });
    const slow = network({ openai: () => { throw timeout; }, clef: () => reply(clefOk()) });
    expect((await run(ON, { fetchImpl: slow.fetchImpl })).state.provider).toBe('clef');
    resetDecisionModelState();
    const invented = network({ openai: () => reply(openAiOk('maybe')), clef: () => reply(clefOk()) });
    expect((await run(ON, { fetchImpl: invented.fetchImpl })).state.provider).toBe('clef');
  });

  it('is null, never an error, when both providers fail', async () => {
    const net = network({ openai: () => { throw new Error('boom'); }, clef: () => reply({}, 503) });
    const out = await run(ON, { fetchImpl: net.fetchImpl });
    expect(out).toEqual({ state: { answer: null, reason: 'provider_unavailable' }, sent: { answer: null, reason: 'provider_unavailable' } });
    expect(net.calls).toHaveLength(2);
  });

  it('is null below the threshold of the use and the language, and keeps the answer above it', async () => {
    const net = network({ openai: () => reply(openAiOk('form', 0.6, 0.5)) });
    const out = await run(ON, { fetchImpl: net.fetchImpl });
    expect(out.state).toMatchObject({ answer: null, reason: 'below_threshold', confidence: 0.6 });
    const lowered = await run(ON, { fetchImpl: net.fetchImpl, threshold: 0.5 });
    expect(lowered.state.answer).toBe('form');
    expect(decisionThreshold('portal_page', 'de')).toBeGreaterThan(0.5);
    expect(decisionThreshold('portal_page', 'zz')).toBe(decisionThreshold('portal_page', 'it'));
  });

  it('sends the options in the order the caller wrote them, call after call', async () => {
    const net = network({ openai: () => reply(openAiOk()), clef: () => reply(clefOk()) });
    await run(ON, { fetchImpl: net.fetchImpl });
    await run(ON, { fetchImpl: net.fetchImpl });
    const orders = net.calls.map((call) => JSON.parse(call.init.body).questions[0].choices.map((choice: any) => choice.value));
    expect(orders[0]).toEqual(['submitted', 'form', 'review', 'error']);
    expect(orders[1]).toEqual(orders[0]);
    const clef = network({ openai: () => reply({}, 500), clef: () => reply(clefOk()) });
    await run(ON, { fetchImpl: clef.fetchImpl });
    expect(Object.keys(JSON.parse(clef.calls[1].init.body).questions.state.criteria)).toEqual(['submitted', 'form', 'review', 'error']);
  });

  it('opens the circuit of a provider after repeated failures and skips it for a while', async () => {
    let now = 1_000_000;
    const net = network({ openai: () => reply({}, 500), clef: () => reply(clefOk()) });
    for (let i = 0; i < DECISION_BREAKER_THRESHOLD; i += 1) await run(ON, { fetchImpl: net.fetchImpl, now: () => now });
    net.calls.length = 0;
    await run(ON, { fetchImpl: net.fetchImpl, now: () => now + 1_000 });
    expect(net.calls.map((call) => call.url.includes('openai'))).toEqual([false]);
    net.calls.length = 0;
    await run(ON, { fetchImpl: net.fetchImpl, now: () => now + 120_000 });
    expect(net.calls[0].url).toContain('openai');
  });
});

describe('decide: one time limit for the whole attempt', () => {
  afterEach(() => vi.useRealTimers());

  it('gives ai/run only what is left of the 8 s after a slow /accounts, and the attempt ends within 8 s', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const seen: Record<string, number> = {};
    let aiRunSignal: AbortSignal | null = null;
    const fetchImpl = vi.fn((url: string, init: any) => {
      if (String(url).includes('openai')) return Promise.resolve(reply({}, 500));
      if (String(url).endsWith('/accounts')) {
        seen.accountsAt = Date.now() - t0;
        return new Promise((resolve) => setTimeout(() => resolve(reply({ result: [{ id: 'acct9' }] })), 7_000));
      }
      seen.aiRunAt = Date.now() - t0;
      aiRunSignal = init.signal;
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => { seen.abortedAt = Date.now() - t0; reject(init.signal.reason); }, { once: true });
        setTimeout(() => resolve(reply(clefOk())), 5_000);
      });
    });
    const { CF_ACCOUNT_ID: _omit, ...config } = ON;
    const pending = run(config, { fetchImpl, timeoutMs: 8_000, now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(8_000);
    const out = await pending;
    expect(seen.aiRunAt).toBe(7_000);
    expect(seen.abortedAt).toBe(8_000);
    expect(aiRunSignal!.aborted).toBe(true);
    expect(out.state).toEqual({ answer: null, reason: 'provider_unavailable' });
    expect(Date.now() - t0).toBe(8_000);
  });

  it('counts the reading of the body and the Remote Config reads inside the same limit', async () => {
    vi.useFakeTimers();
    const hangingBody = network({
      openai: () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }),
      clef: () => reply(clefOk()),
    });
    const bodyRun = run(ON, { fetchImpl: hangingBody.fetchImpl, timeoutMs: 8_000, now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await bodyRun).state.provider).toBe('clef');

    resetDecisionModelState();
    const slowKey = network({ openai: () => reply(openAiOk()), clef: () => reply(clefOk()) });
    const { DECISION_API_KEY: _key, ...withoutKey } = ON;
    const keyRun = run(withoutKey, {
      env: {}, fetchImpl: slowKey.fetchImpl, timeoutMs: 8_000, now: () => Date.now(),
      readRemote: (name: string) => (name === 'DECISION_API_KEY' ? new Promise(() => {}) : Promise.resolve('')),
    });
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await keyRun).state.provider).toBe('clef');
    expect(slowKey.calls.some((call) => call.url.includes('openai'))).toBe(false);
  });
});

describe('decide: switches', () => {
  it('off (the default) never touches the network', async () => {
    const net = network({});
    for (const config of [{ ...ON, DECISION_USE_PORTAL_PAGE: 'off' }, { ...ON, DECISION_USE_PORTAL_PAGE: '' }, { ...ON, DECISION_USE_PORTAL_PAGE: 'whatever' }]) {
      expect((await run(config, { fetchImpl: net.fetchImpl })).state).toEqual({ answer: null, reason: 'off' });
    }
    expect(net.fetchImpl).not.toHaveBeenCalled();
  });

  it('is off, with no call, when the global switch is not 1, the use is unknown or the questions are bad', async () => {
    const net = network({});
    expect((await run({ ...ON, DECISION_API_ENABLED: '0' }, { fetchImpl: net.fetchImpl })).state.reason).toBe('disabled');
    expect((await run(ON, { fetchImpl: net.fetchImpl }, { use: 'nope' })).state.reason).toBe('unknown_use');
    expect((await run(ON, { fetchImpl: net.fetchImpl }, { questions: [{ name: 'x', type: 'choice', instructions: 'q', options: [{ value: 'a', description: 'A' }] }] }))).toEqual({ x: { answer: null, reason: 'invalid_questions' } });
    expect(net.fetchImpl).not.toHaveBeenCalled();
  });

  it('shadow asks the model, records it, and does not change the outcome', async () => {
    const net = network({ openai: () => reply(openAiOk('form', 0.99, 0.01)) });
    const records: any[] = [];
    const shadowSink = async (batch: any[]) => { records.push(...batch); };
    const now = () => Date.UTC(2026, 11, 17);
    const out = await run({ ...ON, DECISION_USE_PORTAL_PAGE: 'shadow' }, { fetchImpl: net.fetchImpl, shadowSink, now }, { rules: { state: 'submitted', sent: true } });
    expect(out).toEqual({ state: { answer: null, reason: 'shadow' }, sent: { answer: null, reason: 'shadow' } });
    expect(net.calls).toHaveLength(1);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ use: 'portal_page', locale: 'it', mode: 'shadow', question: 'state', rules_outcome: 'submitted', model_outcome: 'form', confidence: 0.99, provider: 'openai' });
    expect(records[1]).toMatchObject({ question: 'sent', rules_outcome: 'true', model_outcome: 'false' });
    expect(records[0]).toMatchObject({ sink_correlation_version: 1 });
    expect(records[0].sink_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(records[1].sink_id).toBe(records[0].sink_id);
    expect(records[0].expires_at.getTime() - records[0].created_at.getTime()).toBe(DECISION_SHADOW_TTL_MS);
    expect(records[0].text_hash).toMatch(/^[0-9a-f]{24}$/);
    expect(JSON.stringify(records)).not.toContain('Lettera di motivazione');
  });

  it('records on answers without changing the result and never records in off', async () => {
    const net = network({ openai: () => reply(openAiOk()) });
    const shadowSink = vi.fn();
    const deps = { fetchImpl: net.fetchImpl, shadowSink };
    const out = await run(ON, deps);
    expect(out.state).toEqual({ answer: 'form', confidence: 0.97, provider: 'openai' });
    expect(out.sent).toMatchObject({ answer: false });
    expect(shadowSink).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ mode: 'on', question: 'state', model_outcome: 'form' }),
      expect.objectContaining({ mode: 'on', question: 'sent', model_outcome: 'false' }),
    ]);
    shadowSink.mockClear();
    await run({ ...ON, DECISION_USE_PORTAL_PAGE: 'off' }, deps);
    expect(shadowSink).not.toHaveBeenCalled();
  });

  it('does not record crawler answers in on', async () => {
    const net = network({ openai: () => reply(openAiOk()) });
    const shadowSink = vi.fn();
    const out = await run({ ...ON, DECISION_USE_CRAWLER: 'on' }, { fetchImpl: net.fetchImpl, shadowSink }, { use: 'crawler' });
    expect(out.state).toMatchObject({ answer: 'form' });
    expect(shadowSink).not.toHaveBeenCalled();
  });

  it('shadow records a failure and survives a sink that throws', async () => {
    const net = network({ openai: () => reply({}, 500), clef: () => reply({}, 500) });
    const records: any[] = [];
    await run({ ...ON, DECISION_USE_PORTAL_PAGE: 'shadow' }, { fetchImpl: net.fetchImpl, shadowSink: async (batch: any[]) => { records.push(...batch); } });
    expect(records[0]).toMatchObject({ provider: 'none', model_outcome: null, failure: 'http_500' });
    const out = await run({ ...ON, DECISION_USE_PORTAL_PAGE: 'shadow' }, { fetchImpl: net.fetchImpl, shadowSink: async () => { throw new Error('down'); } });
    expect(out.state.reason).toBe('shadow');
  });

  it('observes only whether a shadow sink persisted, without exposing its error', async () => {
    const net = network({ openai: () => reply(openAiOk()) });
    const results: Array<{ saved: boolean; sinkId: string }> = [];
    const persisted: any[] = [];
    const shadow = { ...ON, DECISION_USE_PORTAL_PAGE: 'shadow' };
    await run(shadow, {
      fetchImpl: net.fetchImpl,
      shadowSink: async (batch: any[]) => { persisted.push(...batch); },
      onShadowSinkResult: (saved: boolean, sinkId: string) => results.push({ saved, sinkId }),
    });
    await run(shadow, { fetchImpl: net.fetchImpl, shadowSink: async () => { throw new Error('private sink detail'); }, onShadowSinkResult: (saved: boolean, sinkId: string) => results.push({ saved, sinkId }) });
    expect(results.map(({ saved }) => saved)).toEqual([true, false]);
    expect(new Set(results.map(({ sinkId }) => sinkId)).size).toBe(2);
    expect(results[0].sinkId).toBe(persisted[0].sink_id);
  });

  it('declares the uses and reads modes defensively', () => {
    expect(Object.keys(DECISION_USES)).toEqual(['portal_page', 'inbox', 'crawler']);
    expect(['on', ' SHADOW ', 'off', '', undefined, 'yes'].map(parseDecisionMode)).toEqual(['on', 'shadow', 'off', 'off', 'off', 'off']);
  });
});

describe('decide: what leaves and what is logged', () => {
  it('cleans the text before it leaves and refuses an empty or too long one', async () => {
    const net = network({ openai: () => reply(openAiOk()) });
    await run(ON, { fetchImpl: net.fetchImpl }, {
      text: 'Grazie Anna Beispiel, ti scriviamo a anna.beispiel@example.test o al +41 79 000 11 22. Continua',
      known: { name: 'Anna Beispiel' },
    });
    const sent = String(JSON.parse(net.calls[0].init.body).input);
    expect(sent).toContain('Grazie');
    for (const leaked of ['Anna', 'Beispiel', 'example.test', '000 11 22']) expect(sent).not.toContain(leaked);
    expect((await run(ON, { fetchImpl: net.fetchImpl }, { text: '   ' })).state.reason).toBe('empty_text');
    expect((await run(ON, { fetchImpl: net.fetchImpl }, { text: 'a '.repeat(DECISION_USES.portal_page.maxChars) })).state.reason).toBe('text_too_long');
    expect(net.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('logs neither a key nor a text, even when everything fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const net = network({ openai: () => { throw new Error(`failed with ${KEY} and the page text`); }, clef: () => reply({ error: TOKEN }, 401) });
    await run(ON, { fetchImpl: net.fetchImpl }, { text: 'Testo riservato della pagina' });
    const logged = JSON.stringify([...warn.mock.calls, ...log.mock.calls, ...error.mock.calls]);
    expect(logged).toContain('decision_model');
    for (const secret of [KEY, TOKEN, 'Testo riservato']) expect(logged).not.toContain(secret);
  });

  it('reads the key from the environment, then from Remote Config, and is null without one', async () => {
    const net = network({ openai: () => reply(openAiOk()) });
    const fromEnv = await decide(
      { text: 'Bozza', questions: QUESTIONS, use: 'portal_page' },
      { env: { ...ON }, fetchImpl: net.fetchImpl, readRemote: async () => '' },
    );
    expect(fromEnv.state.provider).toBe('openai');
    const remote: Record<string, string> = { ...ON };
    const fromRemote = await decide(
      { text: 'Bozza', questions: QUESTIONS, use: 'portal_page' },
      { env: {}, fetchImpl: net.fetchImpl, readRemote: async (name: string) => remote[name] || '' },
    );
    expect(fromRemote.state.provider).toBe('openai');
    const none = network({});
    const noKey = await run({ DECISION_USE_PORTAL_PAGE: 'on', DECISION_API_ENABLED: '1' }, { fetchImpl: none.fetchImpl });
    expect(noKey.state.reason).toBe('provider_unavailable');
    expect(none.fetchImpl).not.toHaveBeenCalled();
  });
});

describe('Firestore shadow rows', () => {
  it('fails closed when a retry mixes prior and new sink identities', async () => {
    const stored = new Map();
    const sink = firestoreShadowSink({
      collection: () => ({
        doc: (id: string) => ({
          create: async (record: object) => {
            if (stored.has(id)) throw Object.assign(new Error('duplicate'), { code: 6 });
            stored.set(id, record);
          },
          get: async () => ({ exists: stored.has(id), data: () => stored.get(id) }),
        }),
      }),
    });
    const state = { page_key: 'fixture-page', mode: 'shadow', question: 'state', model_outcome: 'form', sink_correlation_version: 1, sink_id: '00000000-0000-4000-8000-000000000001' };
    const sent = { ...state, question: 'sent', model_outcome: 'false', sink_id: '00000000-0000-4000-8000-000000000002' };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await sink([state]);
      await expect(sink([{ ...state, model_outcome: 'error', sink_id: sent.sink_id }, sent])).resolves.toBe(false);
      expect([...stored.values()]).toEqual([state, sent]);
      expect(info).toHaveBeenCalledExactlyOnceWith('decision_model: shadow_duplicates=1');
    } finally {
      info.mockRestore();
    }
  });

  it('reports the persisted identity for an all-duplicate retry', async () => {
    const stored = new Map();
    const sink = firestoreShadowSink({
      collection: () => ({
        doc: (id: string) => ({
          create: async (record: object) => {
            if (stored.has(id)) throw Object.assign(new Error('duplicate'), { code: 6 });
            stored.set(id, record);
          },
          get: async () => ({ exists: stored.has(id), data: () => stored.get(id) }),
        }),
      }),
    });
    const net = network({ openai: () => reply(openAiOk()) });
    const results: Array<{ saved: boolean; sinkId: string; duplicateOf?: string }> = [];
    const config = { ...ON, DECISION_USE_PORTAL_PAGE: 'shadow' };
    const deps = {
      fetchImpl: net.fetchImpl,
      shadowSink: sink,
      onShadowSinkResult: (saved: boolean, sinkId: string, duplicateOf?: string) => results.push({ saved, sinkId, duplicateOf }),
    };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await run(config, deps, { pageKey: 'fixture-page' });
      await run(config, deps, { pageKey: 'fixture-page' });
      const [persisted] = [...stored.values()] as any[];
      expect(results).toHaveLength(2);
      expect(results[0]).toMatchObject({ saved: true, sinkId: persisted.sink_id });
      expect(results[1]).toEqual({ saved: true, sinkId: expect.any(String), duplicateOf: persisted.sink_id });
      expect(results[1].sinkId).not.toBe(results[1].duplicateOf);
    } finally {
      info.mockRestore();
    }
  });

  it('counts every create failure and logs only aggregate counts', async () => {
    const failures = [new Error('private diagnostic A'), new Error('private diagnostic B')];
    const create = vi.fn()
      .mockRejectedValueOnce(failures[0])
      .mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: 6 }))
      .mockRejectedValueOnce(failures[1]);
    const sink = firestoreShadowSink({ collection: () => ({ doc: () => ({ create }) }) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await expect(sink(['state', 'method', 'sent'].map(question => ({
        page_key: 'fixture-page', mode: 'shadow', question,
      })))).rejects.toMatchObject({ errors: failures });
      expect(warn).toHaveBeenCalledExactlyOnceWith('decision_model: shadow_create_failures=2');
      expect(info).toHaveBeenCalledExactlyOnceWith('decision_model: shadow_duplicates=1');
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });
});
