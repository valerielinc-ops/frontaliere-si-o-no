/**
 * publish-edge-files purges in blocks of at most MAX_TARGETED_FILES, and the
 * four registered paths with no producer are gone (publish 47521215262: the
 * 148-URL purge was refused whole by cf-purge-cache.mjs).
 */
import { describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS script module, no type declarations.
import { purgeUrlsInChunks } from '../scripts/publish-edge-files.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, { EDGE_PUSHED_FILES, EDGE_LEGACY_REDIRECTS, resolveEdgePushedFileEntry } from '../infra/cloudflare-worker/locale-router.js';
import { MAX_TARGETED_FILES } from '../scripts/lib/cf-purge-limits.mjs';

const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://frontaliereticino.ch/f${i}.xml`);
const quiet = () => ({ log: vi.fn(), warn: vi.fn() });

describe('purgeUrlsInChunks', () => {
  it('splits 148 URLs into 5 calls of at most 30', () => {
    const run = vi.fn(() => 0);
    const log = quiet();
    const res = purgeUrlsInChunks(urls(148), { run, log });
    expect(run).toHaveBeenCalledTimes(5);
    const sizes = run.mock.calls.map((c) => (c[0] as string[]).length);
    expect(sizes).toEqual([30, 30, 30, 30, 28]);
    expect(sizes.every((s) => s <= MAX_TARGETED_FILES)).toBe(true);
    expect(run.mock.calls.flatMap((c) => c[0] as string[])).toEqual(urls(148));
    expect(res).toEqual({ total: 5, ok: 5, failed: 0 });
    expect(log.log).toHaveBeenLastCalledWith(expect.stringContaining('5/5 block(s) succeeded'));
  });

  it('throws on a failed block in strict mode', () => {
    const run = vi.fn((b: string[]) => (b[0].endsWith('/f30.xml') ? 1 : 0));
    expect(() => purgeUrlsInChunks(urls(148), { strict: true, run, log: quiet() })).toThrow(/block 2\/5/);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('warns and goes on with the other blocks outside strict mode', () => {
    const run = vi.fn((b: string[]) => (b[0].endsWith('/f30.xml') ? 1 : 0));
    const log = quiet();
    const res = purgeUrlsInChunks(urls(148), { run, log });
    expect(run).toHaveBeenCalledTimes(5);
    expect(res).toEqual({ total: 5, ok: 4, failed: 1 });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('block 2/5'));
    expect(log.log).toHaveBeenLastCalledWith(expect.stringContaining('4/5 block(s) succeeded, failed: 2/5'));
  });
});

describe('registered paths without a producer', () => {
  it('EDGE_PUSHED_FILES no longer lists the four dead paths', () => {
    for (const p of [
      '/sitemap-index.xml',
      '/sitemap-jobs-svizzera-en.xml',
      '/sitemap-jobs-svizzera-de.xml',
      '/sitemap-jobs-svizzera-fr.xml',
    ]) {
      expect(EDGE_PUSHED_FILES[p]).toBeUndefined();
    }
    expect(EDGE_PUSHED_FILES['/sitemap-jobs-ticino-en.xml']).toBeDefined();
    expect(resolveEdgePushedFileEntry('/sitemap-jobs-svizzera-en-001.xml')).not.toBeNull();
  });

  it('/sitemap-index.xml still redirects 301 to /sitemap.xml', async () => {
    expect(EDGE_LEGACY_REDIRECTS['/sitemap-index.xml']).toBe('/sitemap.xml');
    const cache = { match: vi.fn(async () => undefined), put: vi.fn(async () => {}) };
    (globalThis as unknown as { caches: unknown }).caches = { default: cache };
    const res = await worker.fetch(new Request('https://frontaliereticino.ch/sitemap-index.xml'), {}, { waitUntil: () => {} });
    delete (globalThis as unknown as { caches?: unknown }).caches;
    expect(res.status).toBe(301);
    expect(new URL(res.headers.get('location')!, 'https://frontaliereticino.ch').pathname).toBe('/sitemap.xml');
  });
});
