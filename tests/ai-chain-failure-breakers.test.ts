import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DISCOVERY_PROVIDERS,
  __installScoreStoreForTests,
  callLLM,
  classifyNonRetryableError,
  resetState,
} from '../scripts/lib/ai-models.mjs';

// Misura 2026-12-15 sui log della flotta crawler (557 membri, 7.356 chiamate AI,
// 1.183 riuscite): nemotron-3.5-bolt 3.343 HTTP 400 «DEGRADED function», OpenRouter
// scaledown/toolcall 1.678 HTTP 400 «response_format», cinque modelli NVIDIA in
// timeout uno dopo l'altro per ogni membro. Questi test fissano le tre difese:
// niente id rotti in discovery, 400 strutturali che esauriscono, interruttore per run.

const BOLT_BODY = '{"status":400,"title":"Bad Request","detail":"Function id \'9fd8dea3\': DEGRADED function cannot be invoked"}';
const TOOLCALL_BODY = '{"error":{"message":"response_format is not supported by the toolcall model, which only returns tool calls","code":400}}';

function discoveryProvider(name: string) {
  const cfg = DISCOVERY_PROVIDERS.find((p: { name: string }) => p.name === name);
  if (!cfg) throw new Error(`provider ${name} assente`);
  return cfg as { pick: (m: unknown) => string | null };
}

describe('classifyNonRetryableError: guasti strutturali del provider', () => {
  it('una funzione NVIDIA DEGRADED esaurisce il modello per il run', () => {
    const r = classifyNonRetryableError(400, BOLT_BODY, 'nvidia');
    expect(r.nonRetryable).toBe(true);
    expect(r.markExhausted).toBe(true);
  });

  it('un modello che restituisce solo tool call esaurisce il modello per il run', () => {
    const r = classifyNonRetryableError(400, TOOLCALL_BODY, 'openrouter');
    expect(r.nonRetryable).toBe(true);
    expect(r.markExhausted).toBe(true);
  });

  it('un response_format rifiutato da un modello normale resta non esaurito (specifico della richiesta)', () => {
    const r = classifyNonRetryableError(400, '{"error":{"message":"response_format is not supported by this model"}}', 'groq');
    expect(r.nonRetryable).toBe(true);
    expect(r.markExhausted).toBe(false);
  });
});

describe('discovery: id rotti non entrano piu\' in catena', () => {
  it('NVIDIA scarta nemotron-3.5-bolt ma lascia passare un sibling vivo', () => {
    const nv = discoveryProvider('NVIDIA');
    expect(nv.pick({ id: 'nvidia/nemotron-3.5-bolt-e4b', context_length: 131072 })).toBeNull();
    expect(nv.pick({ id: 'nvidia/nemotron-3.5-lightning-30b-a3b', context_length: 131072 })).not.toBeNull();
  });

  it('OpenRouter scarta i modelli «toolcall» ma lascia passare un free normale', () => {
    const or = discoveryProvider('OpenRouter');
    expect(or.pick({ id: 'scaledown/toolcall:free', context_length: 131072 })).toBeNull();
    expect(or.pick({ id: 'meta/muse-ember-1.1:free', context_length: 131072 })).not.toBeNull();
  });
});

describe('callLLM: interruttore per run sui guasti consecutivi', () => {
  const realFetch = globalThis.fetch;
  const saved: Record<string, string | undefined> = {};
  let calls: string[] = [];
  let behaviour: Record<string, () => { status: number; body: string }> = {};

  beforeAll(() => { __installScoreStoreForTests(null); });

  beforeEach(() => {
    resetState();
    for (const k of ['NVIDIA_API_KEY', 'GROQ_API_KEY', 'AI_FAILURE_BREAKER_DISABLE']) saved[k] = process.env[k];
    process.env.NVIDIA_API_KEY = 'test-key';
    process.env.GROQ_API_KEY = 'test-key';
    delete process.env.AI_FAILURE_BREAKER_DISABLE;
    calls = [];
    behaviour = {};
    globalThis.fetch = (async (_url: string, init: { body?: string }) => {
      const model = JSON.parse(String(init?.body || '{}')).model as string;
      calls.push(model);
      const { status, body } = (behaviour[model] || (() => ({ status: 500, body: '{"error":"boom"}' })))();
      return { ok: status >= 200 && status < 300, status, headers: new Headers(), text: async () => body, json: async () => JSON.parse(body) };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    resetState();
  });

  const ok = () => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content: 'tradotto' } }] }) });
  const opts = (chain: string[]) => ({ chain, maxRetriesPerModel: 1, backoffMs: 1, timeout: 2000 });
  const messages = [{ role: 'user', content: 'ciao' }];

  it('un modello con guasti 5xx consecutivi viene saltato dopo la soglia', async () => {
    const chain = ['nvidia/vendor/dead-a'];
    for (let i = 0; i < 3; i++) await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    const before = calls.length;
    expect(before).toBe(3);
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    expect(calls.length).toBe(before);
  });

  it('un successo azzera il conteggio dei guasti consecutivi del modello', async () => {
    const chain = ['nvidia/vendor/flaky'];
    let n = 0;
    behaviour['vendor/flaky'] = () => (++n === 3 ? ok() : { status: 500, body: '{"error":"boom"}' });
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    await expect(callLLM(messages, opts(chain))).resolves.toBe('tradotto');
    // dopo il successo servono di nuovo 3 guasti prima dello stop
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    const before = calls.length;
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    expect(calls.length).toBe(before + 1);
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    expect(calls.length).toBe(before + 1);
  });

  it('tre modelli diversi dello stesso provider in guasto mettono il provider in cooldown: il quarto non viene chiamato', async () => {
    const chain = ['nvidia/vendor/m1', 'nvidia/vendor/m2', 'nvidia/vendor/m3', 'nvidia/vendor/m4', 'groq/vendor/ok'];
    behaviour['vendor/ok'] = ok;
    await expect(callLLM(messages, opts(chain))).resolves.toBe('tradotto');
    expect(calls).toEqual(['vendor/m1', 'vendor/m2', 'vendor/m3', 'vendor/ok']);
    // il run continua: nessun elemento successivo ritocca la catena NVIDIA
    calls = [];
    await expect(callLLM(messages, opts(chain))).resolves.toBe('tradotto');
    expect(calls).toEqual(['vendor/ok']);
  });

  it('un successo di un modello del provider azzera il conteggio dei modelli falliti', async () => {
    behaviour['vendor/good'] = ok;
    // m1 e m2 falliscono, poi good risponde: il provider NVIDIA ha risposto, il conto riparte da zero
    await expect(callLLM(messages, opts(['nvidia/vendor/m1', 'nvidia/vendor/m2', 'nvidia/vendor/good']))).resolves.toBe('tradotto');
    expect(calls).toEqual(['vendor/m1', 'vendor/m2', 'vendor/good']);
    // Senza l'azzeramento il provider avrebbe gia' due modelli falliti e m3 lo metterebbe in cooldown:
    // m1 e m2 non verrebbero ritentati. Con l'azzeramento tutti e tre vengono chiamati.
    calls = [];
    await expect(callLLM(messages, opts(['nvidia/vendor/m3', 'nvidia/vendor/m1', 'nvidia/vendor/m2']))).rejects.toThrow();
    expect([...calls].sort()).toEqual(['vendor/m1', 'vendor/m2', 'vendor/m3']);
  });

  it('recordScore:false: tre modelli falliti dello stesso provider lasciano il provider e i modelli disponibili per la cascata ordinaria', async () => {
    const chain = ['nvidia/vendor/m1', 'nvidia/vendor/m2', 'nvidia/vendor/m3', 'groq/vendor/ok'];
    behaviour['vendor/ok'] = ok;
    const diagnostic = { ...opts(chain), recordScore: false };
    // Piu' giri diagnostici: nessun modello raggiunge la soglia e il provider non si raffredda.
    for (let i = 0; i < 4; i++) await expect(callLLM(messages, diagnostic)).resolves.toBe('tradotto');
    expect(calls.filter((m) => m === 'vendor/m1')).toHaveLength(4);
    expect(calls.filter((m) => m === 'vendor/m3')).toHaveLength(4);
    // La cascata ordinaria successiva trova NVIDIA ancora disponibile: m1..m3 vengono tentati.
    calls = [];
    await expect(callLLM(messages, opts(chain))).resolves.toBe('tradotto');
    expect(calls).toEqual(['vendor/m1', 'vendor/m2', 'vendor/m3', 'vendor/ok']);
  });

  it('i 429 non contano come guasti di salute (hanno il loro cooldown)', async () => {
    const chain = ['nvidia/vendor/rate'];
    behaviour['vendor/rate'] = () => ({ status: 429, body: '{"error":"rate limit"}' });
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    // dopo 2 429 scatta MAX_CONSECUTIVE_429, non l'interruttore dei guasti: nessun log 'breaker'
    expect(calls.length).toBeLessThanOrEqual(2);
  });

  it('AI_FAILURE_BREAKER_DISABLE=1 spegne l\'interruttore', async () => {
    process.env.AI_FAILURE_BREAKER_DISABLE = '1';
    const chain = ['nvidia/vendor/dead-b'];
    for (let i = 0; i < 5; i++) await expect(callLLM(messages, opts(chain))).rejects.toThrow();
    expect(calls.length).toBe(5);
  });
});
