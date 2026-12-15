import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const aiModels = (await import('../../scripts/lib/ai-models.mjs')) as typeof import('../../scripts/lib/ai-models.mjs');
const {
  AI_MODELS,
  callSingleModel,
  classifyNonRetryableError,
  resetState,
} = aiModels;

const originalFetch = globalThis.fetch;
const savedPat = process.env.GH_MODELS_PAT;

beforeEach(() => {
  process.env.GH_MODELS_PAT = 'test-pat';
  resetState();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (savedPat === undefined) delete process.env.GH_MODELS_PAT;
  else process.env.GH_MODELS_PAT = savedPat;
  resetState();
});

function response(body: unknown, status = 200, contentType: string | null = null): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => typeof body === 'string' ? body : JSON.stringify(body),
  } as unknown as Response;
}

describe('GitHub Models successor endpoint', () => {
  it('usa il successore e invia il publisher osservato', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return response({ choices: [{ message: { content: 'ok' } }] });
    }) as typeof globalThis.fetch;

    await callSingleModel([{ role: 'user', content: 'x' }], {
      model: AI_MODELS.GPT4O,
      githubModelsCatalog: [{ id: 'openai/gpt-4o' }],
      maxRetriesPerModel: 1,
      recordScore: false,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://models.github.ai/inference/chat/completions');
    expect(JSON.parse(String(calls[0].init?.body)).model).toBe('openai/gpt-4o');
  });

  it('accetta il wrapper successivo popolato dopo models vuoto', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      if (url.endsWith('/catalog/models')) {
        return response({ models: [], data: [{ id: 'openai/gpt-4o' }] });
      }
      return response({ choices: [{ message: { content: 'ok' } }] });
    }) as typeof globalThis.fetch;

    await callSingleModel([{ role: 'user', content: 'x' }], {
      model: AI_MODELS.GPT4O,
      maxRetriesPerModel: 1,
      recordScore: false,
    });

    expect(urls).toEqual([
      'https://models.github.ai/catalog/models',
      'https://models.github.ai/inference/chat/completions',
    ]);
  });

  it('riconosce il servizio ritirato (200 text/plain «OK») e spegne i modelli GitHub per la run', async () => {
    let catalogCalls = 0;
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith('/catalog/models')) {
        catalogCalls += 1;
        return response('OK\n', 200, 'text/plain');
      }
      throw new Error('la completion non deve partire');
    }) as typeof globalThis.fetch;

    expect(aiModels.isModelAvailable(AI_MODELS.GPT4O)).toBe(true);
    await expect(callSingleModel([{ role: 'user', content: 'x' }], {
      model: AI_MODELS.GPT4O,
      maxRetriesPerModel: 1,
      recordScore: false,
    })).rejects.toMatchObject({
      message: expect.stringContaining('catalogo GitHub Models ritirato'),
      nonRetryableReason: 'github_models_retired',
    });
    expect(catalogCalls).toBe(1);
    expect(aiModels.isGitHubModelsRetired()).toBe(true);
    // Nessun altro modello GitHub e' piu' un membro della catena.
    expect(aiModels.isModelAvailable(AI_MODELS.GPT4O)).toBe(false);
    expect(aiModels.isModelAvailable(AI_MODELS.GPT_4_1)).toBe(false);
    // resetState apre il ciclo della run successiva.
    resetState();
    expect(aiModels.isGitHubModelsRetired()).toBe(false);
    expect(aiModels.isModelAvailable(AI_MODELS.GPT4O)).toBe(true);
  });

  it('distingue il ritiro da un body troncato, che resta un guasto transitorio con tipo e corpo nel messaggio', async () => {
    expect(aiModels.isGitHubModelsRetiredResponse(200, 'text/plain; charset=utf-8', 'OK\n')).toBe(true);
    expect(aiModels.isGitHubModelsRetiredResponse(200, 'application/json', 'OK')).toBe(false);
    expect(aiModels.isGitHubModelsRetiredResponse(200, 'text/plain', '{')).toBe(false);
    expect(aiModels.isGitHubModelsRetiredResponse(503, 'text/plain', 'OK')).toBe(false);
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith('/catalog/models')) return response('{', 200, 'text/plain');
      throw new Error('la completion non deve partire');
    }) as typeof globalThis.fetch;

    await expect(callSingleModel([{ role: 'user', content: 'x' }], {
      model: AI_MODELS.GPT4O,
      maxRetriesPerModel: 1,
      recordScore: false,
    })).rejects.toMatchObject({
      message: expect.stringContaining('JSON non valido (HTTP 200, content-type text/plain, corpo "{")'),
      githubModelsCatalogFault: true,
      transportFault: true,
    });
    expect(aiModels.isGitHubModelsRetired()).toBe(false);
  });

  it('tratta due liste catalogo popolate come fault del provider', async () => {
    globalThis.fetch = (async (url: string) => {
      if (url.endsWith('/catalog/models')) {
        return response({
          models: [{ id: 'openai/gpt-4o' }],
          data: [{ id: 'azure/gpt-4o' }],
        });
      }
      throw new Error('la completion non deve partire');
    }) as typeof globalThis.fetch;

    await expect(callSingleModel([{ role: 'user', content: 'x' }], {
      model: AI_MODELS.GPT4O,
      maxRetriesPerModel: 1,
      recordScore: false,
    })).rejects.toMatchObject({
      githubModelsCatalogFault: true,
      transportFault: true,
      nonRetryable: false,
      markExhausted: false,
    });
  });
});

it('classifica il brownout 410 solo per GitHub Models', () => {
  const body = '{"error":{"code":"github_models_retirement_brownout"}}';
  expect(classifyNonRetryableError(410, body, 'GitHub')).toEqual({
    nonRetryable: true,
    markExhausted: true,
    reason: 'github_models_retirement_brownout',
  });
  expect(classifyNonRetryableError(410, body, 'Gemini')).toEqual({
    nonRetryable: true,
    markExhausted: true,
  });
});

it('usa il model id bare per il cap della policy anche nel payload qualificato', async () => {
  let sent: Record<string, unknown> | undefined;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return response({ choices: [{ message: { content: 'ok' } }] });
  }) as typeof globalThis.fetch;

  await callSingleModel([{ role: 'user', content: 'x' }], {
    model: AI_MODELS.PHI_4_MINI_REASON,
    githubModelsCatalog: [{ id: 'openai/Phi-4-mini-reasoning' }],
    maxTokens: 8000,
    maxRetriesPerModel: 1,
    recordScore: false,
  });

  expect(sent?.model).toBe('openai/Phi-4-mini-reasoning');
  expect(sent?.max_completion_tokens).toBe(4000);
});
