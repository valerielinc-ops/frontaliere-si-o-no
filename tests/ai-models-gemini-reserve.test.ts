import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  AI_MODELS, getPreferredModel, isModelAvailable, resetState, __installScoreStoreForTests,
} from '../scripts/lib/ai-models.mjs';
import { RC_TO_ENV, SOCIAL_SCOPED_RC_KEYS, SOCIAL_SERVER_RC_KEYS } from '../scripts/load-rc-env.mjs';

// Gemini is a reserve for when Codex cannot answer (owner decision 2026-12-23).
// It is inert unless a workflow opts in, because the free tier must only ever see
// public content: these tests guard both the switch and who turns it on.
describe('Gemini reserve', () => {
  const ROOT = path.resolve(__dirname, '..');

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

  it('loads the key only for the caller that names it', () => {
    expect(RC_TO_ENV.SERVER_GEMINI_API_KEY).toEqual(['SERVER_GEMINI_API_KEY']);
    expect(SOCIAL_SERVER_RC_KEYS.has('SERVER_GEMINI_API_KEY')).toBe(true);
    expect(SOCIAL_SCOPED_RC_KEYS.has('SERVER_GEMINI_API_KEY')).toBe(true);
  });

  it('is switched on only by the explainer, which writes from public pages', () => {
    const dir = path.join(ROOT, '.github', 'workflows');
    const enabled = readdirSync(dir).filter((file) => /\.ya?ml$/.test(file)
      && readFileSync(path.join(dir, file), 'utf8').includes('GEMINI_FALLBACK_ENABLED'));
    expect(enabled).toEqual(['social-explainer-video.yml']);
  });
});
