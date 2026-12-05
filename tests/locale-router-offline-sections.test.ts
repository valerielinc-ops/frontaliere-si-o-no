/**
 * The offline-section bridge (503 instead of 404 until 2026-12-06) and the
 * origin cutoff are gone: every section is published again, the editorial ones
 * from the corpus project pages. What must hold now is that the Worker keeps no
 * trace of the bridge and that a missing page is an ordinary 404.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error — standalone JavaScript Worker.
import worker, * as router from '../infra/cloudflare-worker/locale-router.js';
import { useShardMirrorOff } from './helpers/shardMirrorOff';

useShardMirrorOff();

const APEX = 'https://frontaliereticino.ch';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const source = readFileSync(new URL('../infra/cloudflare-worker/locale-router.js', import.meta.url), 'utf8');

beforeEach(() => {
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('offline bridge removed', () => {
  it.each([
    'OFFLINE_SECTIONS_503_UNTIL_MS', 'OFFLINE_SECTION_ORIGIN_CUTOFF', 'RESTORED_PAGES_SECTIONS',
    'isOfflineSectionPath', 'isOfflineSectionOrigin', 'bridgeOfflineSection', 'setRestoredPagesSectionsForTests',
    'setOfflineSectionOriginCutoffForTests',
  ])('does not export or mention %s', (name) => {
    expect((router as Record<string, unknown>)[name]).toBeUndefined();
    expect(source).not.toContain(name);
  });

  it('keeps no origin-articoli* host anywhere', () => {
    const code = source.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
    expect(code.filter((line) => /origin-articoli/.test(line))).toEqual([]);
  });

  it.each([
    ['/cerca-lavoro-vaud/inesistente/', 404],
    ['/en/find-jobs-vallais/inesistente/', 404],
  ])('a missing canton page %s is an ordinary %i, with no offline header', async (path, status) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('Not found', { status: 404 }));
    const response = await worker.fetch(new Request(`${APEX}${path}`), {}, ctx);
    expect(response.status).toBe(status);
    expect(response.headers.get('X-Section-Offline')).toBeNull();
    expect(response.headers.get('Retry-After')).toBeNull();
  });
});
