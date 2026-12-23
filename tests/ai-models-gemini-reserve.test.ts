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
  const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
  const filesUnder = (top: string) => (readdirSync(path.join(ROOT, top), { recursive: true }) as string[])
    .map((name) => path.join(top, name))
    .filter((file) => /\.(ya?ml|m?js|cjs|ts|sh)$/.test(file) && !file.includes('node_modules'));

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

  it('keeps the key a scoped server parameter that the explainer names', () => {
    expect(RC_TO_ENV.SERVER_GEMINI_API_KEY).toEqual(['SERVER_GEMINI_API_KEY']);
    expect(SOCIAL_SERVER_RC_KEYS.has('SERVER_GEMINI_API_KEY')).toBe(true);
    expect(SOCIAL_SCOPED_RC_KEYS.has('SERVER_GEMINI_API_KEY')).toBe(true);
    expect(read('.github/workflows/social-explainer-video.yml')).toContain('--only-env=SERVER_GEMINI_API_KEY');
  });

  // Workflows, composite actions shared with the mail senders, scripts and functions: whoever
  // sets the switch gets the reserve, so every one of them is looked at.
  it('is switched on only by the explainer, which writes from public pages', () => {
    const assigns = /GEMINI_FALLBACK_ENABLED['"\]]*\s*[:=](?!=)\s*['"]?(1|true)/;
    const enabled = ['.github', 'scripts', 'functions/src']
      .flatMap((top) => filesUnder(top))
      .filter((file) => read(file).split('\n')
        .some((line) => !/^\s*(#|\/\/|\*|\/\*)/.test(line) && assigns.test(line)));
    expect(enabled).toEqual(['.github/workflows/social-explainer-video.yml']);
  });
});
