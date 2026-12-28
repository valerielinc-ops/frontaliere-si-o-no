/**
 * #11596 — previousSlugs ownership regrowth through ghost reconciliation.
 *
 * Two live postings of one employer often share title, company and location
 * (two "Sub-assistant Medicine" vacancies at the same hospital). Housekeeping
 * can archive one of them as a dedup duplicate (`dedupArchive: true`) while the
 * other stays active. Its archive record still carries the ORIGINAL posting's
 * `sourceIdentity` and its own disambiguated slugs (`<base>-<its hash>`).
 *
 * reconcileGhostExpired used to treat that record as a "ghost" of the active
 * sibling: same title+company+location plus one colliding generic locale slug
 * was enough, so the sibling inherited the archived posting's whole route
 * history — including the hash-tailed slug that belongs to the other posting.
 * When the crawler re-listed the archived posting, the fleet held a
 * previousSlugs entry owned by another current job (the live-data observer
 * tests/decontaminate-prev-slugs-live-regression.test.ts went red with
 * moved: 7 on 2026-10-05).
 *
 * A ghost is the SAME posting under a different slug. When both records carry
 * a source identity and they disagree, the archive entry is a different
 * posting and must not be merged.
 */
import { afterAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reconcileGhostExpired } from '../scripts/assemble-jobs-dataset.mjs';
import { reconcileExpiredSlugs } from '../scripts/reconcile-job-slugs.mjs';
import { stableSlugHash } from '../scripts/lib/dedicated-crawler-common.mjs';
import { isProvenGhostExpiredReconciliation } from '../scripts/lib/crawler-slice-integrity.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import { archiveRecordNamesPosting, archiveRecordSourceIdentities } from '../scripts/lib/job-identity.mjs';

// Once a ghost is found, reconcileGhostExpired scans and rewrites `sliceDir`,
// by default the tracked expired archive. These fixtures live in memory: with
// that default every such call parsed the whole archive (more than 1 GB), so
// the two-call case outgrew the test timeout as the data grew.
const sliceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-identity-slices-'));
afterAll(() => fs.rmSync(sliceDir, { recursive: true, force: true }));

const BASE = 'https://careers.example-hospital.test/jobs/sub-assistant-medicine';
const ACTIVE_URL = `${BASE}/11111111-1111-4111-8111-111111111111`;
const ARCHIVED_URL = `${BASE}/22222222-2222-4222-8222-222222222222`;

function activeSibling() {
  return {
    id: 'example-hospital-aaaaaaaaaaaa',
    title: 'Unterassistent/in Medizin (a)',
    company: 'Example Hospital',
    location: 'Liestal',
    canton: 'TI',
    url: ACTIVE_URL,
    slug: 'medicina-subassista-a-example-hospital-liestal',
    slugByLocale: {
      it: 'medicina-subassista-a-example-hospital-liestal',
      en: 'sub-assistant-medicine-a-example-hospital-liestal',
      de: 'unterassistent-in-medizin-a-example-hospital-liestal',
    },
    previousSlugs: ['unterassistent-in-medizin-a-example-hospital-liestal-old'],
    previousSlugsByLocale: { it: ['unterassistent-in-medizin-a-example-hospital-liestal-old'] },
  };
}

function archivedDuplicate(overrides = {}) {
  return {
    title: 'Unterassistent/in Medizin (a)',
    company: 'Example Hospital',
    location: 'Liestal',
    canton: 'TI',
    slug: 'medicina-subassista-a-example-hospital-liestal-s9bict',
    slugByLocale: {
      // Generic locale slug both postings derive from the same title.
      de: 'unterassistent-in-medizin-a-example-hospital-liestal',
      it: 'medicina-subassista-a-example-hospital-liestal-s9bict',
      en: 'sub-assistant-medicine-a-example-hospital-liestal',
    },
    previousSlugs: ['medicina-subassista-a-example-hospital-liestal-s9bict', 'pasticceria-a-example-hospital-liestal'],
    previousSlugsByLocale: { it: ['medicina-subassista-a-example-hospital-liestal-s9bict'] },
    expiredAt: new Date(Date.now() - 6 * 3_600_000).toISOString(),
    dedupArchive: true,
    sourceIdentity: `url:${ARCHIVED_URL}`,
    ...overrides,
  };
}

describe('reconcileGhostExpired — source identity guard (#11596)', () => {
  it('does not merge a dedup-archived sibling posting into the active job', () => {
    const active = activeSibling();
    const before = JSON.stringify([active.previousSlugs, active.previousSlugsByLocale]);
    const expired = [archivedDuplicate()];

    const { ghostCount, mergedSlugs, cleanedExpired } = reconcileGhostExpired([active], expired, { sliceDir });

    expect(ghostCount).toBe(0);
    expect(mergedSlugs).toBe(0);
    expect(cleanedExpired).toEqual(expired);
    expect(JSON.stringify([active.previousSlugs, active.previousSlugsByLocale])).toBe(before);
  });

  it('does not merge when the other posting identity is only in sourceIdentityHistory', () => {
    const active = activeSibling();
    const expired = [archivedDuplicate({
      sourceIdentity: undefined,
      sourceIdentityHistory: [{ sourceIdentity: `url:${ARCHIVED_URL}` }],
    })];

    const { ghostCount, mergedSlugs } = reconcileGhostExpired([active], expired, { sliceDir });

    expect(ghostCount).toBe(0);
    expect(mergedSlugs).toBe(0);
    expect(active.previousSlugs).not.toContain('medicina-subassista-a-example-hospital-liestal-s9bict');
  });

  it('still merges an archive record whose source identity is the active posting', () => {
    const active = activeSibling();
    const expired = [archivedDuplicate({ sourceIdentity: `url:${ACTIVE_URL}` })];

    const { ghostCount, mergedSlugs, cleanedExpired } = reconcileGhostExpired([active], expired, { sliceDir });

    expect(ghostCount).toBe(1);
    expect(mergedSlugs).toBeGreaterThan(0);
    expect(cleanedExpired).toEqual([]);
    expect(active.previousSlugs).toContain('pasticceria-a-example-hospital-liestal');
  });

  describe('metadata changes for the same source posting', () => {
    function archiveBeforeCorrection(overrides = {}) {
      const active = activeSibling();
      return archivedDuplicate({
        id: active.id,
        title: 'Untranslated medical placement title',
        slug: active.slug,
        slugByLocale: { ...active.slugByLocale },
        previousSlugs: [],
        previousSlugsByLocale: {},
        sourceIdentity: `url:${ACTIVE_URL}`,
        ...overrides,
      });
    }

    const proofPath = 'data/jobs/expired/by-crawler/metadata-correction.json';

    function guardAcceptsRemoval(
      active: ReturnType<typeof activeSibling>,
      archived: ReturnType<typeof archiveBeforeCorrection>,
      retained: ReturnType<typeof archiveBeforeCorrection>[] = [],
    ) {
      const activeRoutes = new Set(jobDetailOwnershipRouteClaimsFor(active, { expired: false }).map((claim) => claim.routeKey));
      const overlap = jobDetailOwnershipRouteClaimsFor(archived, { expired: true })
        .find((claim) => activeRoutes.has(claim.routeKey));
      const baseRaw = JSON.stringify([archived, ...retained]);
      const candidateRaw = JSON.stringify(retained);
      return isProvenGhostExpiredReconciliation(proofPath, baseRaw, candidateRaw, {
        schemaVersion: 1,
        type: 'ghost-expired-reconciliation',
        path: proofPath,
        baseRaw,
        candidateRaw,
        entries: [{ expired: archived, match: active, overlapJob: active, overlapRouteKey: overlap?.routeKey }],
      });
    }

    it.each([undefined, ACTIVE_URL])('keeps the sibling with a different ID sharing the URL (%s)', (url) => {
      const active = activeSibling();
      const archived = archiveBeforeCorrection({ url });
      const sibling = archiveBeforeCorrection({ url, id: 'independent-posting', title: active.title });
      const localSliceDir = fs.mkdtempSync(path.join(sliceDir, 'shared-url-'));
      const slicePath = path.join(localSliceDir, 'shared-url.json');
      fs.writeFileSync(slicePath, JSON.stringify([archived, sibling]));

      const result = reconcileGhostExpired([active], [archived, sibling], { sliceDir: localSliceDir });

      expect(result.ghostCount).toBe(1);
      expect(result.cleanedExpired).toEqual([sibling]);
      expect(JSON.parse(fs.readFileSync(slicePath, 'utf8'))).toEqual([sibling]);
      expect(guardAcceptsRemoval(active, archived, [sibling])).toBe(true);
      expect(guardAcceptsRemoval(active, sibling, [archived])).toBe(false);
    });

    it('releases the archive when the exact URL and unique stable ID match and all routes are covered', () => {
      const active = activeSibling();
      const archived = archiveBeforeCorrection();
      const slicePath = path.join(sliceDir, proofPath);
      const localSliceDir = path.dirname(slicePath);
      fs.mkdirSync(localSliceDir, { recursive: true });
      fs.writeFileSync(slicePath, JSON.stringify([archived]));

      const result = reconcileGhostExpired([active], [archived], { sliceDir: localSliceDir });

      expect(result.ghostCount).toBe(1);
      expect(result.mergedSlugs).toBe(0);
      expect(result.cleanedExpired).toEqual([]);
      expect(JSON.parse(fs.readFileSync(slicePath, 'utf8'))).toEqual([]);
      expect(guardAcceptsRemoval(active, archived)).toBe(true);
    });

    it('keeps an archived posting with the same stable ID but a different own URL', () => {
      const active = activeSibling();
      const archived = archiveBeforeCorrection({ sourceIdentity: `url:${ARCHIVED_URL}` });
      const result = reconcileGhostExpired([active], [archived], { sliceDir });

      expect(result.ghostCount).toBe(0);
      expect(result.cleanedExpired).toEqual([archived]);
      expect(guardAcceptsRemoval(active, archived)).toBe(false);
    });

    it('keeps an exact source match when one of its historical routes lacks active coverage', () => {
      const active = activeSibling();
      const historicSlug = 'former-medical-placement-example-hospital-liestal';
      const archived = archiveBeforeCorrection({
        previousSlugsByLocale: { fr: [historicSlug] },
      });
      const result = reconcileGhostExpired([active], [archived], { sliceDir });

      expect(result.ghostCount).toBe(0);
      expect(result.retainedGhostCount).toBe(1);
      expect(result.cleanedExpired).toEqual([archived]);
      expect(active.previousSlugsByLocale).not.toHaveProperty('fr');
      expect(guardAcceptsRemoval(active, archived)).toBe(false);
    });
  });

  it('matches on sourceIdentityHistory, but moves no route and keeps the record', () => {
    const active = activeSibling();
    const expired = [archivedDuplicate({
      sourceIdentityHistory: [
        { sourceIdentity: `url:${ARCHIVED_URL}` },
        { sourceIdentity: `url:${ACTIVE_URL}` },
      ],
    })];

    const before = JSON.stringify([active.previousSlugs, active.previousSlugsByLocale]);

    const result = reconcileGhostExpired([active], expired, { sliceDir });

    // The record declares ARCHIVED_URL for itself: the history entry finds the
    // candidate, it does not prove whose routes these are.
    expect(result.retainedGhostCount).toBe(1);
    expect(result.mergedSlugs).toBe(0);
    expect(result.cleanedExpired).toEqual(expired);
    expect(JSON.stringify([active.previousSlugs, active.previousSlugsByLocale])).toBe(before);
  });

  it('fails closed when an active URL has no archive source identity', () => {
    const active = activeSibling();
    const expired = [archivedDuplicate({ sourceIdentity: undefined, dedupArchive: undefined })];

    const { ghostCount } = reconcileGhostExpired([active], expired, { sliceDir });

    expect(ghostCount).toBe(0);
    expect(active.previousSlugs).not.toContain('medicina-subassista-a-example-hospital-liestal-s9bict');
  });

  it('keeps the bounded legacy fallback only when both postings lack stable identity', () => {
    const active = activeSibling();
    delete active.url;
    delete active.id;
    const expired = [archivedDuplicate({ sourceIdentity: undefined, dedupArchive: undefined })];

    const { ghostCount } = reconcileGhostExpired([active], expired, { sliceDir });

    expect(ghostCount).toBe(1);
  });

  it('uses the archived job id to compare postings when neither record has a URL', () => {
    const archived = { id: 'posting-42', title: 'Same title' };
    const active = { id: 'posting-42', title: 'Same title' };

    expect(archiveRecordSourceIdentities(archived)).toEqual(new Set(['id:posting-42']));
    expect(archiveRecordNamesPosting(archived, active)).toBe(true);
    expect(archiveRecordNamesPosting(archived, { id: 'posting-43' })).toBe(false);
    expect(archiveRecordNamesPosting({ sourceIdentity: 'id:POSTING-42' }, active)).toBe(true);
  });

  it('does not use the legacy fallback when either record has a stable job id', () => {
    expect(archiveRecordNamesPosting({ title: 'Same title' }, { id: 'posting-42', title: 'Same title' })).toBe(false);
    expect(archiveRecordNamesPosting({ id: 'posting-42' }, { title: 'Same title' })).toBe(false);
  });

  it('rejects a shared auxiliary id when explicit source identities disagree', () => {
    expect(archiveRecordNamesPosting(
      { sourceIdentity: 'url:https://jobs/a', id: 'same' },
      { sourceIdentity: 'url:https://jobs/b', id: 'same' },
    )).toBe(false);
  });

  it('rejects disjoint history and current source identities despite a shared id', () => {
    expect(archiveRecordNamesPosting(
      { sourceIdentityHistory: [{ sourceIdentity: 'url:https://jobs/a' }], id: 'same' },
      { sourceIdentity: 'url:https://jobs/b', id: 'same' },
    )).toBe(false);
  });

  it('keeps an explicit source identity match despite different auxiliary ids', () => {
    expect(archiveRecordNamesPosting(
      { sourceIdentity: 'url:https://jobs/a', id: 'archive-id' },
      { sourceIdentity: 'url:https://jobs/a', id: 'active-id' },
    )).toBe(true);
  });

  it('reorders stale hash-tailed bridges and refuses a replay with a different route owner', () => {
    const active = activeSibling();
    const foreignOwner = {
      id: 'example-hospital-foreign-owner',
      url: 'https://careers.example-hospital.test/jobs/foreign-owner',
      canton: 'TI',
      slug: 'foreign-owner-live',
      previousSlugs: [],
    };
    const foreignBridge = `foreign-owner-old-${stableSlugHash(foreignOwner)}`;
    const expired = [archivedDuplicate({
      sourceIdentity: `url:${ACTIVE_URL}`,
      previousSlugs: [...archivedDuplicate().previousSlugs, foreignBridge],
      previousSlugsByLocale: { it: [foreignBridge] },
    })];

    const first = reconcileGhostExpired([active, foreignOwner], expired, { sliceDir });

    expect(first.ghostCount).toBe(1);
    expect(first.cleanedExpired).toEqual([]);
    expect(active.previousSlugs).not.toContain(foreignBridge);
    expect(active.previousSlugsByLocale?.it || []).not.toContain(foreignBridge);
    expect(foreignOwner.previousSlugs).toContain(foreignBridge);

    const beforeRerun = JSON.stringify([active, foreignOwner]);
    const second = reconcileGhostExpired([active, foreignOwner], expired, { sliceDir });
    expect(second.ghostCount).toBe(0);
    expect(second.cleanedExpired).toEqual(expired);
    expect(JSON.stringify([active, foreignOwner])).toBe(beforeRerun);
  });
});

describe('reconcileExpiredSlugs — same source identity guard (#11596 sibling)', () => {
  // The fuzzy slug-Jaccard matcher reaches the same merge with only the
  // archive record's own disambiguated slug: nothing is shared with the
  // active job, so the "already attributed" shortcut does not apply.
  function fuzzyPair(sourceIdentity: string) {
    const active = {
      title: 'Unterassistent/in Medizin (a)',
      company: 'Example Hospital',
      companyKey: 'example-hospital',
      location: 'Liestal',
      addressLocality: 'Liestal',
      url: ACTIVE_URL,
      slug: 'medicina-subassista-a-example-hospital-liestal',
      slugByLocale: { it: 'medicina-subassista-a-example-hospital-liestal' },
      previousSlugs: [] as string[],
    };
    const expired = {
      title: 'Unterassistent/in Medizin (a)',
      company: 'Example Hospital',
      companyKey: 'example-hospital',
      location: 'Liestal',
      addressLocality: 'Liestal',
      slug: 'medicina-subassista-a-example-hospital-liestal-s9bict',
      slugByLocale: { it: 'medicina-subassista-a-example-hospital-liestal-s9bict' },
      dedupArchive: true,
      sourceIdentity,
    };
    return { active, expired };
  }

  it('does not merge the archived sibling posting into its fuzzy best match', () => {
    const { active, expired } = fuzzyPair(`url:${ARCHIVED_URL}`);

    const result = reconcileExpiredSlugs([active], [expired], { dryRun: false });

    expect(result.mergedCount).toBe(0);
    expect(active.previousSlugs).toEqual([]);
    expect(result.updatedExpired).toEqual([expired]);
  });

  it('still merges an archive record of the same posting', () => {
    const { active, expired } = fuzzyPair(`url:${ACTIVE_URL}`);

    const result = reconcileExpiredSlugs([active], [expired], { dryRun: false });

    expect(result.mergedCount).toBe(1);
    expect(active.previousSlugs).toContain('medicina-subassista-a-example-hospital-liestal-s9bict');
  });
});
