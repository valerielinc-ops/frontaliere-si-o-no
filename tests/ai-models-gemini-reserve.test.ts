import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  AI_MODELS, callLLM, getPreferredModel, isModelAvailable, resetState, __installScoreStoreForTests,
} from '../scripts/lib/ai-models.mjs';
import { RC_TO_ENV, SOCIAL_SCOPED_RC_KEYS, SOCIAL_SERVER_RC_KEYS } from '../scripts/load-rc-env.mjs';

// Gemini is a reserve for when Codex cannot answer (owner decision 2026-12-23).
// It is inert unless a workflow opts in, because the free tier must only ever see
// public content: these tests guard both the switch and who turns it on.
describe('Gemini reserve', () => {
  const ROOT = path.resolve(__dirname, '..');
  const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
  const codeLines = (file: string) => read(file).split('\n').filter((line) => !/^\s*(#|\/\/|\*|\/\*)/.test(line));

  beforeAll(() => { __installScoreStoreForTests(null); });
  beforeEach(() => {
    resetState();
    vi.stubEnv('GEMINI_FALLBACK_ENABLED', '');
    vi.stubEnv('SERVER_GEMINI_API_KEY', 'test-key');
    vi.stubEnv('CODEX_AUTH_BROKER_SOCKET', '');
    vi.stubEnv('AI_MODELS_PREFER', '');
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('stays off without the switch, even with a key in the environment', () => {
    expect(isModelAvailable(AI_MODELS.GEMINI_31_FLASH_LITE_GA)).toBe(false);
    expect(getPreferredModel()).not.toBe(AI_MODELS.GEMINI_31_FLASH_LITE_GA);
  });

  it('stays off with the switch but no key', () => {
    vi.stubEnv('GEMINI_FALLBACK_ENABLED', '1');
    vi.stubEnv('SERVER_GEMINI_API_KEY', '');
    expect(isModelAvailable(AI_MODELS.GEMINI_31_FLASH_LITE_GA)).toBe(false);
  });

  it('comes first on the default chain when Codex is not there', () => {
    vi.stubEnv('GEMINI_FALLBACK_ENABLED', '1');
    expect(getPreferredModel()).toBe(AI_MODELS.GEMINI_31_FLASH_LITE_GA);
  });

  it('never goes ahead of Codex', () => {
    vi.stubEnv('GEMINI_FALLBACK_ENABLED', '1');
    vi.stubEnv('CODEX_AUTH_BROKER_SOCKET', '/tmp/codex-broker-test.sock');
    expect(getPreferredModel()).toBe(AI_MODELS.CODEX_CLI_PRIMARY);
  });

  it('leaves an explicit chain alone', () => {
    vi.stubEnv('GEMINI_FALLBACK_ENABLED', '1');
    expect(getPreferredModel({ chain: [AI_MODELS.GEMMA_4_26B] })).toBe(AI_MODELS.GEMMA_4_26B);
  });

  it('keeps the key a scoped server parameter, loaded before the videos are built', () => {
    expect(RC_TO_ENV.SERVER_GEMINI_API_KEY).toEqual(['SERVER_GEMINI_API_KEY']);
    expect(SOCIAL_SERVER_RC_KEYS.has('SERVER_GEMINI_API_KEY')).toBe(true);
    expect(SOCIAL_SCOPED_RC_KEYS.has('SERVER_GEMINI_API_KEY')).toBe(true);
    const lines = codeLines('.github/workflows/social-explainer-video.yml');
    const load = lines.findIndex((line) => line.includes('--only-env=SERVER_GEMINI_API_KEY'));
    const build = lines.findIndex((line) => line.includes('name: Build the videos and queue them'));
    expect(load).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(load);
  });

  // Whoever names the switch in code or configuration can turn it on (an expression, a loader
  // mapping, a Python step): outside comments only the router, which reads it, and the explainer may.
  it('is switched on only by the explainer, which writes from public pages', () => {
    const named = execFileSync('git', ['grep', '-l', '-z', 'GEMINI_FALLBACK_ENABLED', '--', '.github', 'scripts', 'functions'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((file) => file && codeLines(file).some((line) => line.includes('GEMINI_FALLBACK_ENABLED')));
    expect(named.sort()).toEqual(['.github/workflows/social-explainer-video.yml', 'scripts/lib/ai-models.mjs']);
  });

  // The article script asks for one attempt per model; an overloaded reserve must still get another try.
  describe('when Google is only momentarily busy', () => {
    const ok = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ciao' }] } }] }), { status: 200 });
    const busy = () => new Response('{"error":{"code":503,"message":"The model is overloaded."}}', { status: 503 });
    const perMinute = () => new Response(JSON.stringify({ error: { code: 429, message: 'You exceeded your current quota', details: [
      { violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }, { retryDelay: '0s' },
    ] } }), { status: 429 });
    const ask = () => callLLM([{ role: 'user', content: 'ciao' }], {
      model: AI_MODELS.GEMINI_35_FLASH_LITE, chain: [AI_MODELS.GEMINI_35_FLASH_LITE],
      maxRetriesPerModel: 1, backoffMs: 1, recordScore: false,
    });
    beforeEach(() => {
      vi.stubEnv('GEMINI_FALLBACK_ENABLED', '1');
      vi.stubEnv('GEMINI_BUSY_WAIT_MS', '1');
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('tries the same model again after a 503', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(ok());
      vi.stubGlobal('fetch', fetchMock);
      await expect(ask()).resolves.toBe('ciao');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('gives up after four answers', async () => {
      const fetchMock = vi.fn().mockImplementation(async () => busy());
      vi.stubGlobal('fetch', fetchMock);
      await expect(ask()).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it('does not read a per-minute limit as the end of the daily quota', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(perMinute()).mockResolvedValueOnce(ok());
      vi.stubGlobal('fetch', fetchMock);
      await expect(ask()).resolves.toBe('ciao');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
