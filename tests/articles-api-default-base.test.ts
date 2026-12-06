// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ARTICLES_API_BASE } from '../scripts/lib/articles-api-default-base.mjs';

const ROOT = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Every reader of the corpus API that carries a default of its own. */
const READERS_WITH_DEFAULT = [
  'scripts/lib/articles-api-base.mjs',
  'services/articlesApiBase.ts',
  'build-plugins/shared/publishedArticleLinkIndex.ts',
  'scripts/ci/check-hydrated-article-parity.mjs',
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('articles API default base', () => {
  it('is the corpus Pages origin, without a trailing slash and without a query', () => {
    expect(DEFAULT_ARTICLES_API_BASE).toBe('https://consolatoliechtenstein-art.github.io/frontaliere-articles');
  });

  it.each(READERS_WITH_DEFAULT)('%s takes the default from the shared constant, not from a literal', (file) => {
    const source = read(file);
    expect(source).toContain('articles-api-default-base.mjs');
    expect(source).not.toMatch(/https?:\/\/[^'"`\s]*github\.io/);
    expect(source).not.toContain('frontaliere-articles');
  });

  it('keeps every Node and browser default equal to the shared constant', async () => {
    delete process.env.ARTICLES_API_BASE;
    vi.resetModules();
    const { ARTICLES_API_BASE } = await import('../scripts/lib/articles-api-base.mjs');
    const { articlesApiBase } = await import('../services/articlesApiBase');
    expect(ARTICLES_API_BASE).toBe(DEFAULT_ARTICLES_API_BASE);
    expect(articlesApiBase()).toBe(DEFAULT_ARTICLES_API_BASE);
  });

  it('still lets a run point somewhere else through ARTICLES_API_BASE', async () => {
    vi.stubEnv('ARTICLES_API_BASE', 'http://127.0.0.1:9/fixture');
    vi.resetModules();
    const { ARTICLES_API_BASE } = await import('../scripts/lib/articles-api-base.mjs');
    expect(ARTICLES_API_BASE).toBe('http://127.0.0.1:9/fixture');
  });

  it('keeps the browser override (window.__ARTICLES_API_BASE__) ahead of the default', async () => {
    vi.stubGlobal('window', { __ARTICLES_API_BASE__: 'http://127.0.0.1:9/fixture/' });
    vi.resetModules();
    const { articlesApiBase } = await import('../services/articlesApiBase');
    expect(articlesApiBase()).toBe('http://127.0.0.1:9/fixture');
  });

  it('keeps the Worker injection and alias lookup aligned with the default', async () => {
    // The Worker derives the API base from its single owner constant: the value
    // must equal the shared default, and the registry read must use it.
    const router = await import('../infra/cloudflare-worker/locale-router.js');
    expect(router.ARTICLES_API_BASE_INJECTED_URL).toBe(DEFAULT_ARTICLES_API_BASE);
    expect(router.ARTICLES_API_BASE_INJECTED_URL)
      .toBe(`https://${router.CORPUS_PAGES_OWNER}.github.io/frontaliere-articles`);
    const worker = read('infra/cloudflare-worker/locale-router.js');
    expect(worker).toContain('fetch(`${ARTICLES_API_BASE_INJECTED_URL}/slugs.json`');
  });
});
