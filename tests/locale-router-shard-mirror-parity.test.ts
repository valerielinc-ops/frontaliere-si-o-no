/**
 * Mirror switched off == the Worker at the cutoff commit. The golden file was
 * written by running tests/helpers/shardMirrorParityMatrix.mjs against the
 * Worker of 87d05cc2804 (436 request/time-point pairs: the 20 prefixes in
 * eight shapes, the 53 URLs measured on 2026-11-29, recovery chains, before and
 * after the 503 deadline). Nothing here may be regenerated from this Worker.
 *
 * Status, every header and the body hash stay compared EXACTLY. The list of
 * subrequests (`fetched`) is compared strictly but no longer for equality: the
 * F16 refactor (#21040) removes two reads that the cutoff Worker still makes,
 * with identical responses. `compareFetched` accepts only these omissions and
 * counts them per kind, so any other omission, any addition and any reorder
 * fails:
 *   (a) `edge/expired-jobs/v1/<loc>/manifest.json`, only when an earlier request
 *       of the same time point already fetched that very URL (the isolate memo
 *       holds its answer; in this matrix the CDN answers 404, which the memo keeps
 *       for 15 s, and the mocked clock does not move inside a time point);
 *   (b) a second, identical read of `job-canon/releases/<id>/v2/<shard>.json`
 *       inside the same request (the map is now passed from the drift recovery to
 *       the expired-slug check).
 * The mirror parity itself is unchanged and still exact: no mirror request with
 * the switch off, and with it on only the pointer reads are added (they are
 * recorded apart as `mirrorFetches`).
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import * as router from '../infra/cloudflare-worker/locale-router.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS helper.
import { collectParity } from './helpers/shardMirrorParityMatrix.mjs';

const MANIFEST_RE = /\/edge\/expired-jobs\/v1\/[a-z]{2}\/manifest\.json$/u;
const JOB_CANON_MAP_RE = /\/job-canon\/releases\/\d+\/v2\/[0-9a-f]+\.json$/u;

type Omissions = { manifestMemo: number; mapSecondRead: number; unexpected: string[] };

/**
 * `next` must be an ordered subsequence of `base`, and every element of `base`
 * missing from it must be one of the two allowed omissions (see the header).
 */
function compareFetched(base: string[], next: string[], earlierSameTime: string[][]): Omissions {
  const result: Omissions = { manifestMemo: 0, mapSecondRead: 0, unexpected: [] };
  const kept = new Set<string>();
  let cursor = 0;
  base.forEach((url, index) => {
    if (cursor < next.length && next[cursor] === url) {
      kept.add(url);
      cursor += 1;
    } else if (MANIFEST_RE.test(url) && earlierSameTime.some((earlier) => earlier.includes(url))) {
      result.manifestMemo += 1;
    } else if (JOB_CANON_MAP_RE.test(url) && base.slice(0, index).includes(url) && kept.has(url)) {
      result.mapSecondRead += 1;
    } else {
      result.unexpected.push(`omitted ${url}`);
    }
  });
  // Anything left in `next` is an addition or a reordering.
  for (const url of next.slice(cursor)) result.unexpected.push(`added or reordered ${url}`);
  return result;
}

/** Applies compareFetched to every record and returns the omissions per kind. */
function auditFetched(records: any[]): Omissions {
  const total: Omissions = { manifestMemo: 0, mapSecondRead: 0, unexpected: [] };
  records.forEach((record, index) => {
    const earlier = records
      .slice(0, index)
      .filter((previous) => previous.when === record.when)
      .map((previous) => previous.fetched as string[]);
    const outcome = compareFetched(golden[index].fetched, record.fetched, earlier);
    total.manifestMemo += outcome.manifestMemo;
    total.mapSecondRead += outcome.mapSecondRead;
    total.unexpected.push(...outcome.unexpected.map((line) => `${record.when} ${record.method} ${record.path}: ${line}`));
  });
  return total;
}

// What the matrix is expected to omit, per kind. A change here means the Worker
// stopped (or started) omitting something: review it, do not just update it.
const EXPECTED_OMISSIONS = { manifestMemo: 104, mapSecondRead: 74 };

const golden = JSON.parse(readFileSync(new URL('./fixtures/shard-mirror-off-parity.json', import.meta.url), 'utf8'));
let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Each run of the matrix starts with an empty isolate memo of the soft-landing
  // manifest, so the first request of a locale and time point does fetch it.
  router.resetExpiredJobEdgeManifestMemoForTests();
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

  it('off (seam at false): every status, header, body and subrequest equals the cutoff Worker (subrequests: only the two F16 omissions), with no mirror request', async () => {
    router.setShardMirrorEnabledForTests(false);
    const records = await collectParity(router);
    expect(records).toHaveLength(golden.length);
    expect(records.every((record: any) => record.mirrorFetches === 0)).toBe(true);
    const withoutFetched = ({ fetched: _fetched, ...rest }: any) => rest;
    expect(records.map((record: any) => withoutFetched({ ...record, mirrorFetches: 0 }))).toEqual(golden.map(withoutFetched));
    const omissions = auditFetched(records);
    expect(omissions.unexpected).toEqual([]);
    expect({ manifestMemo: omissions.manifestMemo, mapSecondRead: omissions.mapSecondRead }).toEqual(EXPECTED_OMISSIONS);
  }, 120_000);

  it.each(['absent', 'off'])(
    'on with the original offline origins and every pointer %s: same status, redirect and retry, subrequests only minus the two F16 omissions; only the pointer reads are added',
    async (pointerMode) => {
      expect(router.isShardMirrorEnabled()).toBe(true);
      const records = await collectParity(router, { pointerMode });
      expect(records).toHaveLength(golden.length);
      records.forEach((record: any, index: number) => {
        const base = golden[index];
        const label = `${record.when} ${record.method} ${record.path}`;
        expect(record.status, label).toBe(base.status);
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
      const omissions = auditFetched(records);
      expect(omissions.unexpected).toEqual([]);
      expect({ manifestMemo: omissions.manifestMemo, mapSecondRead: omissions.mapSecondRead }).toEqual(EXPECTED_OMISSIONS);
      expect(records.some((record: any) => record.mirrorFetches > 0)).toBe(true);
    },
    120_000,
  );
});

describe('the subrequest comparison is strict', () => {
  const REGISTRY = 'https://cdn.frontaliereticino.ch/edge/section-tree-layout.json';
  const MANIFEST = 'https://cdn.frontaliereticino.ch/edge/expired-jobs/v1/it/manifest.json';
  const MARKER = 'https://cdn.frontaliereticino.ch/cdn-build-id.txt';
  const MAP = 'https://cdn.frontaliereticino.ch/job-canon/releases/1001/v2/5dd.json';
  const OTHER_MAP = 'https://cdn.frontaliereticino.ch/job-canon/releases/1001/v2/0aa.json';

  it('accepts exactly the two F16 omissions and counts them', () => {
    const base = [REGISTRY, MANIFEST, MARKER, MAP, MAP];
    expect(compareFetched(base, [REGISTRY, MARKER, MAP], [[REGISTRY, MANIFEST]])).toEqual({
      manifestMemo: 1, mapSecondRead: 1, unexpected: [],
    });
    expect(compareFetched(base, base, [])).toEqual({ manifestMemo: 0, mapSecondRead: 0, unexpected: [] });
  });

  it('rejects a manifest omission when no earlier request of the time point fetched it', () => {
    const outcome = compareFetched([REGISTRY, MANIFEST, MARKER], [REGISTRY, MARKER], []);
    expect(outcome.unexpected).toEqual([`omitted ${MANIFEST}`]);
  });

  it('rejects any other omission, including a first read of a map and the marker', () => {
    expect(compareFetched([REGISTRY, MARKER, MAP], [REGISTRY, MARKER], []).unexpected).toEqual([`omitted ${MAP}`]);
    expect(compareFetched([REGISTRY, MARKER, MAP], [REGISTRY, MAP], []).unexpected).toEqual([`omitted ${MARKER}`]);
    expect(compareFetched([REGISTRY, MAP, OTHER_MAP], [REGISTRY, MAP], []).unexpected).toEqual([`omitted ${OTHER_MAP}`]);
  });

  it('rejects an addition and a reordering', () => {
    expect(compareFetched([REGISTRY, MARKER], [REGISTRY, MARKER, MAP], []).unexpected).toEqual([`added or reordered ${MAP}`]);
    expect(compareFetched([REGISTRY, MARKER, MAP], [REGISTRY, MAP, MARKER], []).unexpected.length).toBeGreaterThan(0);
  });
});
