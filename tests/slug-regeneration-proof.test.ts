import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  assertSlugRegenerationPostRun,
  compareActiveRouteCoverage,
  compareSlugBridgeCoverage,
  createSlugRegenerationProof,
  snapshotSlugCorpus,
} from '../scripts/lib/slug-regeneration-proof.mjs';
import { cleanPreviousSlugsPerLocale } from '../scripts/lib/dedicated-crawler-common.mjs';

describe('slug regeneration post-run proof', () => {
  it('binds before/after snapshots and preserves every old bridge', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-regeneration-proof-'));
    const slicePath = path.join(root, 'slice.json');
    const before = {
      jobs: [{
        id: 'job-1',
        slug: 'canonical-it',
        slugByLocale: { it: 'canonical-it', en: 'canonical-en' },
        previousSlugs: ['canonical-it', 'old-flat'],
        previousSlugsByLocale: { it: ['canonical-it'], en: ['old-en'] },
      }],
    };
    const after = {
      jobs: [{
        id: 'job-1',
        slug: 'canonical-it',
        slugByLocale: { it: 'canonical-it', en: 'canonical-en' },
        previousSlugs: ['old-flat'],
        previousSlugsByLocale: { en: ['old-en'] },
      }],
    };

    try {
      fs.writeFileSync(slicePath, JSON.stringify(before));
      const beforeSnapshot = snapshotSlugCorpus([slicePath], { root });
      fs.writeFileSync(slicePath, JSON.stringify(after));
      const afterSnapshot = snapshotSlugCorpus([slicePath], { root });
      const verification = assertSlugRegenerationPostRun({
        before: beforeSnapshot,
        after: afterSnapshot,
        ownership: { moved: 0, emptyLocaleBucketsPruned: 0 },
      });

      expect(beforeSnapshot.selfBridgeCount).toBe(1);
      expect(afterSnapshot.selfBridgeCount).toBe(0);
      expect(verification).toMatchObject({ pass: true, missingBridgeCount: 0 });
      expect(createSlugRegenerationProof({
        generationToken: '12121-1',
        before: beforeSnapshot,
        after: afterSnapshot,
        verification,
      })).toMatchObject({
        schemaVersion: 1,
        kind: 'slug-regeneration-post-run-proof',
        generationToken: '12121-1',
        before: { digest: beforeSnapshot.digest },
        after: { digest: afterSnapshot.digest },
        verification: { pass: true },
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed when a historical bridge disappears', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-regeneration-proof-missing-'));
    const slicePath = path.join(root, 'slice.json');
    try {
      fs.writeFileSync(slicePath, JSON.stringify({
        jobs: [{ slug: 'canonical', previousSlugs: ['old-route'] }],
      }));
      const before = snapshotSlugCorpus([slicePath], { root });
      fs.writeFileSync(slicePath, JSON.stringify({ jobs: [{ slug: 'canonical' }] }));
      const after = snapshotSlugCorpus([slicePath], { root });

      expect(compareSlugBridgeCoverage(before, after)).toMatchObject({ missingBridgeCount: 1 });
      expect(() => assertSlugRegenerationPostRun({
        before,
        after,
        ownership: { moved: 0, emptyLocaleBucketsPruned: 0 },
      })).toThrow(/missing_bridge_count=1/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed when a pre-run active locale route disappears', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-regeneration-proof-active-'));
    const slicePath = path.join(root, 'slice.json');
    try {
      fs.writeFileSync(slicePath, JSON.stringify({
        jobs: [{
          slug: 'canonical-it',
          slugByLocale: { it: 'canonical-it', en: 'served-en' },
        }],
      }));
      const before = snapshotSlugCorpus([slicePath], { root });
      fs.writeFileSync(slicePath, JSON.stringify({
        jobs: [{
          slug: 'canonical-it',
          slugByLocale: { it: 'canonical-it', en: 'replacement-en' },
        }],
      }));
      const after = snapshotSlugCorpus([slicePath], { root });

      expect(compareActiveRouteCoverage(before, after)).toMatchObject({
        beforeActiveRouteRefs: 5,
        missingActiveRouteCount: 1,
        missingActiveRouteSamples: [{ kind: 'locale', locale: 'en', slug: 'served-en' }],
      });
      expect(() => assertSlugRegenerationPostRun({
        before,
        after,
        ownership: { moved: 0, emptyLocaleBucketsPruned: 0 },
      })).toThrow(/missing_active_route_count=1/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });


  it('rejects a route held by a different job in the same locale', () => {
    const before = snapshotSlugCorpus(['slice'], { read: () => ({ jobs: [
      { id: 'old-owner', slug: 'master', slugByLocale: { en: 'served-en' } },
      { id: 'other', slug: 'other-slug' },
    ] }) });
    const after = snapshotSlugCorpus(['slice'], { read: () => ({ jobs: [
      { id: 'old-owner', slug: 'master', slugByLocale: { en: 'replacement' } },
      { id: 'other', slug: 'other-slug', previousSlugs: ['served-en'] },
    ] }) });

    expect(compareActiveRouteCoverage(before, after)).toMatchObject({
      missingActiveRouteCount: 1,
      missingActiveRouteSamples: [{ jobId: 'old-owner', locale: 'en', slug: 'served-en' }],
    });
  });

  it('accepts an unchanged duplicate-ID group but refuses to use it as ownership evidence', () => {
    const first = { id: 'duplicate', slug: 'first' };
    const second = { id: 'duplicate', slug: 'second' };
    const snapshot = (jobs: object[]) => snapshotSlugCorpus(['slice'], { read: () => ({ jobs }) });
    const before = snapshot([first, second]);
    const retained = snapshot([second, first]);
    const collapsed = snapshot([{ ...second, previousSlugs: ['first'] }]);

    expect(compareActiveRouteCoverage(before, retained).missingActiveRouteCount).toBe(0);
    expect(compareActiveRouteCoverage(before, collapsed).missingActiveRouteCount).toBeGreaterThan(0);
  });

  it('rejects a flat-only route narrowed to a different locale on the same job', () => {
    const before = snapshotSlugCorpus(['slice'], { read: () => ({ jobs: [
      { id: 'owner', slug: 'master', previousSlugs: ['old-route'] },
    ] }) });
    const after = snapshotSlugCorpus(['slice'], { read: () => ({ jobs: [
      { id: 'owner', slug: 'master', previousSlugs: ['old-route'], previousSlugsByLocale: { de: ['old-route'] } },
    ] }) });

    expect(compareSlugBridgeCoverage(before, after)).toMatchObject({
      missingBridgeCount: 1,
      missingBridgeSamples: [{ jobId: 'owner', kind: 'flat', slug: 'old-route' }],
    });
  });

  it('accepts an active locale route moved to locale-aware history', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-regeneration-proof-preserved-'));
    const slicePath = path.join(root, 'slice.json');
    try {
      fs.writeFileSync(slicePath, JSON.stringify({
        jobs: [{
          slug: 'canonical-it',
          slugByLocale: { it: 'canonical-it', en: 'served-en' },
        }],
      }));
      const before = snapshotSlugCorpus([slicePath], { root });
      fs.writeFileSync(slicePath, JSON.stringify({
        jobs: [{
          slug: 'canonical-it',
          slugByLocale: { it: 'canonical-it', en: 'replacement-en' },
          previousSlugsByLocale: { en: ['served-en'] },
        }],
      }));
      const after = snapshotSlugCorpus([slicePath], { root });

      expect(assertSlugRegenerationPostRun({
        before,
        after,
        ownership: { moved: 0, emptyLocaleBucketsPruned: 0 },
      })).toMatchObject({ pass: true, missingActiveRouteCount: 0 });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not classify the master slug as a self bridge in another locale bucket', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-regeneration-proof-cross-locale-'));
    const slicePath = path.join(root, 'slice.json');
    try {
      fs.writeFileSync(slicePath, JSON.stringify({
        jobs: [{
          slug: 'canonical-it',
          slugByLocale: { it: 'canonical-it', en: 'canonical-en' },
          previousSlugsByLocale: { en: ['canonical-it'] },
        }],
      }));

      const snapshot = snapshotSlugCorpus([slicePath], { root });

      expect(snapshot.selfBridgeCount).toBe(0);
      expect(assertSlugRegenerationPostRun({
        before: snapshot,
        after: snapshot,
        ownership: { moved: 0, emptyLocaleBucketsPruned: 0 },
      })).toMatchObject({ pass: true, selfBridgeCount: 0 });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Acceptance: a missing locale slug falls back to master for self-bridge counting.
  it('counts a master bridge as self when the locale has no explicit active slug', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-regeneration-proof-fallback-'));
    const slicePath = path.join(root, 'slice.json');
    try {
      fs.writeFileSync(slicePath, JSON.stringify({
        jobs: [{
          slug: 'master',
          slugByLocale: {},
          previousSlugsByLocale: { en: ['master'] },
        }],
      }));

      expect(snapshotSlugCorpus([slicePath], { root }).selfBridgeCount).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // #20768: an `it` bucket at the cap kept the cleaner from moving a flat-only
  // active slug, and the proof then failed with self_bridge_count on every run.
  it('passes after the cleaner settles a flat-only active slug beside a full it bucket', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-regeneration-proof-full-bucket-'));
    const slicePath = path.join(root, 'slice.json');
    const fullIt = Array.from({ length: 20 }, (_, i) => `rotta-storica-it-${i}`);
    const record: any = {
      id: 'job-full-bucket',
      slug: 'canonical-it',
      slugByLocale: { it: 'canonical-it', en: 'canonical-en', de: 'canonical-de', fr: 'canonical-fr' },
      previousSlugs: [...fullIt, 'canonical-de', 'canonical-fr'],
      previousSlugsByLocale: { it: [...fullIt], en: ['rotta-storica-en'] },
    };
    try {
      fs.writeFileSync(slicePath, JSON.stringify({ jobs: [record] }));
      const before = snapshotSlugCorpus([slicePath], { root });
      expect(before.selfBridgeCount).toBe(2);

      cleanPreviousSlugsPerLocale(record);
      fs.writeFileSync(slicePath, JSON.stringify({ jobs: [record] }));
      const after = snapshotSlugCorpus([slicePath], { root });

      expect(after.selfBridgeCount).toBe(0);
      expect(assertSlugRegenerationPostRun({
        before,
        after,
        ownership: { moved: 0, emptyLocaleBucketsPruned: 0 },
      })).toMatchObject({ pass: true, missingBridgeCount: 0, missingActiveRouteCount: 0 });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
