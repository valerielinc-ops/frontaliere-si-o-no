/**
 * Mirror switched off == the Worker at the cutoff commit. The golden file was
 * written by running tests/helpers/shardMirrorParityMatrix.mjs against the
 * Worker of 87d05cc2804 (436 request/time-point pairs: the 20 prefixes in
 * eight shapes, the 53 URLs measured on 2026-11-29, recovery chains, before and
 * after the 503 deadline). Nothing here may be regenerated from this Worker.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as router from '../infra/cloudflare-worker/locale-router.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS helper.
import { collectParity } from './helpers/shardMirrorParityMatrix.mjs';

const golden = JSON.parse(readFileSync(new URL('./fixtures/shard-mirror-off-parity.json', import.meta.url), 'utf8'));
let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  router.setRestoredPagesSectionsForTests([]);
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  router.setRestoredPagesSectionsForTests();
  router.setShardMirrorEnabledForTests();
  errorLog.mockRestore();
});

describe('shard mirror switch', () => {
  it('ships on', () => {
    expect(router.SHARD_MIRROR_ENABLED).toBe(true);
    expect(router.isShardMirrorEnabled()).toBe(true);
  });

  it('off (seam at false): every status, header, body and subrequest equals the cutoff Worker, with no mirror request', async () => {
    router.setShardMirrorEnabledForTests(false);
    const records = await collectParity(router);
    expect(records).toHaveLength(golden.length);
    expect(records.every((record: any) => record.mirrorFetches === 0)).toBe(true);
    expect(records.map((record: any) => ({ ...record, mirrorFetches: 0 }))).toEqual(golden);
  }, 120_000);

  it.each(['absent', 'off'])(
    'on with the original offline origins and every pointer %s: same status, redirect, retry and subrequests; only the pointer reads are added',
    async (pointerMode) => {
      expect(router.isShardMirrorEnabled()).toBe(true);
      const records = await collectParity(router, { pointerMode });
      expect(records).toHaveLength(golden.length);
      records.forEach((record: any, index: number) => {
        const base = golden[index];
        const label = `${record.when} ${record.method} ${record.path}`;
        expect(record.status, label).toBe(base.status);
        expect(record.fetched, label).toEqual(base.fetched);
        for (const name of ['location', 'retry-after', 'x-frontaliere-offline-section']) {
          expect(record.headers[name], `${label} ${name}`).toBe(base.headers[name]);
        }
        // The only intended difference: the 404 body of an IT section is the
        // localized page, not the GitHub text.
        if (base.status !== 404) {
          expect(record.bodySha256, label).toBe(base.bodySha256);
          expect(record.headers, label).toEqual(base.headers);
        }
      });
      expect(records.some((record: any) => record.mirrorFetches > 0)).toBe(true);
    },
    120_000,
  );
});
