import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IncrementalManifest } from '../build-plugins/shared/incrementalManifest.mjs';
import {
  captureCrossLocaleEvidence,
  compareCrossLocaleEvidence,
} from '../scripts/ci/cross-locale-html-evidence.mjs';

const locales = ['it', 'en', 'de', 'fr'];
const aliasOf = (locale: string, slug: string) =>
  locale === 'it' ? `cerca-lavoro-ticino/${slug}/` : `${locale}/jobs-market/${slug}/`;
const document = (build: string, body: string) =>
  `<html><head><meta name="ft-build-id" content="${build}"><meta name="robots" content="noindex"></head><body>${body}</body></html>`;

let tmpRoot: string;
beforeEach(async () => {
  tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'cross-locale-html-evidence-'));
});
afterEach(async () => {
  if (tmpRoot) await rm(tmpRoot, { recursive: true, force: true });
});

async function fixture(locale = 'it', run = 1, includeMissing = false) {
  const base = path.join(tmpRoot, `run-${run}-${locale}`);
  const dist = path.join(base, 'dist');
  const activeDataset = path.join(base, 'active-fixture.json');
  const expiredDataset = path.join(base, 'expired-fixture.json');
  await mkdir(dist, { recursive: true });
  await writeFile(activeDataset, JSON.stringify([{ id: 'synthetic', version: run }]));
  await writeFile(expiredDataset, '[]');
  const manifest = new IncrementalManifest(locale);
  const pages = [
    ['markers', document(String(run), 'same'), { job: 'stable' }, undefined],
    ['body', document(String(run), `different ${run}`), { job: 'stable' }, undefined],
    ['changed-key', document(String(run), `new ${run}`), { job: run }, { stable: 1 }],
    ['unrelated', 'unrelated', { job: 'other-kind' }, undefined],
  ] as const;
  for (const [slug, html, input, reuse] of pages) {
    const route = aliasOf(locale, slug);
    await mkdir(path.join(dist, route), { recursive: true });
    await writeFile(path.join(dist, route, 'index.html'), html);
    manifest.register(route, slug === 'unrelated' ? 'active-job' : 'cross-locale-reconciliation',
      input, undefined, undefined, reuse);
  }
  if (includeMissing) {
    manifest.register(aliasOf(locale, 'missing'), 'cross-locale-reconciliation', { job: 'missing' });
  }
  return {
    builder: manifest,
    dir: base,
    capture: {
      dist, manifest: manifest.write(base), activeDataset, expiredDataset, locale,
      runId: String(run), runAttempt: '1', sourceSha: String(run).repeat(40),
    },
  };
}

describe('cross-locale HTML evidence', () => {
  it('captures only alias HTML and retains raw SHA, normalized SHA and both keys', async () => {
    const { capture } = await fixture('it', 1, true);
    const evidence = await captureCrossLocaleEvidence(capture);
    expect(evidence.counts).toMatchObject({ declared: 4, hashed: 3, missing: 1 });
    const marker = evidence.rows.find((row) => row.path.endsWith('/markers/'))!;
    expect(marker.rawSha).toBe(createHash('sha256').update(document('1', 'same')).digest('hex'));
    expect(marker.normalizedSha).not.toBe(marker.rawSha);
    expect(marker.inputHash).toBe(marker.reuseHash);
    expect(evidence.rows.find((row) => row.path.endsWith('/changed-key/'))).toEqual(
      expect.objectContaining({ inputHash: expect.any(String), reuseHash: expect.any(String) }),
    );
    expect(evidence.rows.find((row) => row.path.endsWith('/missing/'))).toMatchObject(
      { rawSha: null, normalizedSha: null },
    );
    expect(JSON.stringify(evidence)).not.toContain('<html>');
  });

  it('distinguishes raw marker changes, body differences, and distinct effective keys', async () => {
    const receipts = async (run: number) => Promise.all(locales.map(async (locale) =>
      captureCrossLocaleEvidence((await fixture(locale, run)).capture)));
    const [before, after] = await Promise.all([receipts(1), receipts(2)]);
    const result = compareCrossLocaleEvidence(before, after);
    expect(result).toMatchObject({ complete: true, rawConsistent: false, normalizedConsistent: false });
    expect(result.locales.de).toMatchObject({
      common: 3, comparable: 3, equalInputDifferentRaw: 2, equalReuseDifferentRaw: 3,
      markerOnly: 1, differentNormalized: 2,
      changes: expect.arrayContaining([
        { path: 'de/jobs-market/markers/', equalInput: true, equalReuse: true, markerOnly: true },
        { path: 'de/jobs-market/body/', equalInput: true, equalReuse: true, markerOnly: false },
        { path: 'de/jobs-market/changed-key/', equalInput: false, equalReuse: true, markerOnly: false },
      ]),
    });
    const markerReceipts = (receipts: typeof before) => receipts.map((receipt) => ({
      ...receipt,
      counts: { ...receipt.counts, declared: 1, hashed: 1 },
      rows: receipt.rows.filter((row) => row.path.endsWith('/markers/')),
    }));
    expect(compareCrossLocaleEvidence(markerReceipts(before), markerReceipts(after))).toMatchObject({
      complete: true, rawConsistent: false, normalizedConsistent: true,
    });
    expect(() => compareCrossLocaleEvidence(before.slice(1), after)).toThrow('four locales');
    expect(() => compareCrossLocaleEvidence(before, before)).toThrow('different assembled jobs data');
    expect(() => compareCrossLocaleEvidence(before, [
      { ...after[0], runAttempt: '2' }, ...after.slice(1),
    ])).toThrow('mixed build evidence');
    expect(() => compareCrossLocaleEvidence(before, [
      { ...after[0], counts: { ...after[0].counts, missing: 1 } }, ...after.slice(1),
    ])).toThrow('counts disagree');
  });

  it('treats missing HTML as incomplete and excludes it from the byte comparison', async () => {
    const [before, after] = await Promise.all([1, 2].map((run) => Promise.all(locales.map(async (locale) =>
      captureCrossLocaleEvidence((await fixture(locale, run, true)).capture)))));
    const result = compareCrossLocaleEvidence(before, after);
    expect(result.complete).toBe(false);
    expect(result.locales.it).toMatchObject({
      common: 4, comparable: 3, missingCommon: 1, missingBefore: 1, missingAfter: 1,
    });
  });

  it('rejects paths outside the owning locale and filesystem aliases outside dist', async () => {
    const { capture, builder, dir } = await fixture('en');
    builder.register('fr/jobs-market/foreign/', 'cross-locale-reconciliation', {});
    await expect(captureCrossLocaleEvidence({ ...capture, manifest: builder.write(dir) }))
      .rejects.toThrow('outside locale');
    builder.register('fr/jobs-market/foreign/', 'active-job', {});
    const escape = aliasOf('en', 'escape');
    builder.register(escape, 'cross-locale-reconciliation', {});
    await mkdir(path.join(capture.dist, escape), { recursive: true });
    await symlink(capture.activeDataset, path.join(capture.dist, escape, 'index.html'));
    await expect(captureCrossLocaleEvidence({ ...capture, manifest: builder.write(dir) }))
      .rejects.toThrow('not a regular file inside dist');
  });
});
