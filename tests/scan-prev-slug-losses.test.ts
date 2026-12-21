/**
 * Regression tests for #3411: scan-prev-slug-losses.mjs's per-commit diff
 * used to build `Map(prev.jobs.map(j => [j.id, j]))`. Several dedicated
 * crawlers (ferrovia-retica, julius-baer, mikron, relewant,
 * swiss-medical-network, casale) commit per-crawler slice files where
 * `.id` is never stamped — it's only added at data/jobs.json assembly
 * time, not written back onto the committed slice. When every job in a
 * slice has `.id === undefined`, the diff Map collapsed them all onto a
 * single `undefined` key, so lookups returned an arbitrary sibling job
 * instead of missing — corrupting the "lost slug" diff into garbage
 * inflated counts instead of a clean skip.
 *
 * diffJobSlices() now resolves jobs via resolveJobDiffKey() (real `.id` >
 * stable URL-derived key > slug), so id-less slices diff correctly instead
 * of colliding.
 */
import { describe, it, expect } from 'vitest';
import {
  classifyCrossJobDecontamination,
  classifyJobSliceRemovals,
  diffJobSlices,
  formatJsonLines,
  isHistoricalOnlyLoss,
  isProvenCurrentCrossJobOwner,
  parseSliceSnapshot,
} from '../scripts/scan-prev-slug-losses.mjs';
import { stableSlugHash } from '../scripts/lib/dedicated-crawler-common.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';

describe('parseSliceSnapshot', () => {
  it('accepts a jobs snapshot and rejects malformed or incomplete history', () => {
    expect(parseSliceSnapshot('{"jobs":[]}')).toEqual({ jobs: [] });
    expect(() => parseSliceSnapshot('{broken', 'history.json')).toThrow(/malformed JSON in history.json/);
    expect(() => parseSliceSnapshot('{"items":[]}', 'history.json')).toThrow(/invalid jobs snapshot in history.json/);
  });

  it('normalizes the bare array shape used by expired crawler archives', () => {
    const expired = [{ slug: 'expired-job', expiredAt: '2026-10-20T00:00:00.000Z' }];
    expect(parseSliceSnapshot(JSON.stringify(expired), 'data/jobs/expired/by-crawler/example.json'))
      .toEqual({ jobs: expired });
  });

  it('rejects a bare array in an active crawler slice', () => {
    expect(() => parseSliceSnapshot('[]', 'data/jobs/by-crawler/example.json'))
      .toThrow(/invalid jobs snapshot/);
  });
});

describe('diffJobSlices', () => {
  it('detects a lost slug for a normal job with .id present', () => {
    const prev = [
      { id: 'company-aaa', slug: 'job-a', previousSlugs: ['job-a-old'] },
    ];
    const cur = [
      { id: 'company-aaa', slug: 'job-a' }, // 'job-a-old' silently dropped
    ];
    const result = diffJobSlices(prev, cur);
    expect(result).toHaveLength(1);
    expect(result[0].jobKey).toBe('company-aaa');
    expect(result[0].lost).toEqual(['job-a-old']);
  });

  it('reports no loss when previousSlugs survive the diff', () => {
    const prev = [
      { id: 'company-aaa', slug: 'job-a', previousSlugs: ['job-a-old'] },
    ];
    const cur = [
      { id: 'company-aaa', slug: 'job-a', previousSlugs: ['job-a-old'] },
    ];
    expect(diffJobSlices(prev, cur)).toHaveLength(0);
  });

  it('does not collide id-less jobs onto a shared undefined key (the #3411 bug)', () => {
    // Mirrors ferrovia-retica.json: every job in the slice has no `.id`,
    // only a `url` and `slug`. Two distinct jobs, each losing its own
    // distinct previousSlugs entry between commits.
    const prev = [
      { url: 'https://www.rhb.ch/it/job/job-a/', slug: 'job-a', previousSlugs: ['job-a-old'] },
      { url: 'https://www.rhb.ch/it/job/job-b/', slug: 'job-b', previousSlugs: ['job-b-old'] },
    ];
    const cur = [
      { url: 'https://www.rhb.ch/it/job/job-a/', slug: 'job-a' },
      { url: 'https://www.rhb.ch/it/job/job-b/', slug: 'job-b' },
    ];

    const result = diffJobSlices(prev, cur);

    // Before the fix: both jobs collided under Map key `undefined`, so
    // byId.get(undefined) always resolved to job-b (the last one inserted)
    // — job-a would incorrectly diff against job-b's before-state, and the
    // real per-job attribution was lost/garbled.
    expect(result).toHaveLength(2);
    const byKey = new Map(result.map(r => [r.jobKey, r.lost]));
    expect(byKey.get('url:https://www.rhb.ch/it/job/job-a')).toEqual(['job-a-old']);
    expect(byKey.get('url:https://www.rhb.ch/it/job/job-b')).toEqual(['job-b-old']);
    // Distinct keys, not the collided `undefined`.
    expect(new Set(result.map(r => r.jobKey)).size).toBe(2);
  });

  it('does not fabricate a loss for an id-less job with no prior counterpart', () => {
    const prev = [
      { url: 'https://www.rhb.ch/it/job/job-a/', slug: 'job-a', previousSlugs: ['job-a-old'] },
    ];
    const cur = [
      { url: 'https://www.rhb.ch/it/job/job-a/', slug: 'job-a' },
      { url: 'https://www.rhb.ch/it/job/job-c/', slug: 'job-c' }, // brand-new job, no prior version
    ];
    const result = diffJobSlices(prev, cur);
    expect(result).toHaveLength(1);
    expect(result[0].jobKey).toBe('url:https://www.rhb.ch/it/job/job-a');
  });

  it('falls back to slug matching when neither id nor url is present', () => {
    const prev = [
      { slug: 'job-a', previousSlugs: ['job-a-old'] },
    ];
    const cur = [
      { slug: 'job-a' },
    ];
    const result = diffJobSlices(prev, cur);
    expect(result).toHaveLength(1);
    expect(result[0].jobKey).toBe('slug:job-a');
  });

  it('skips jobs with no id, url, or slug on either side instead of crashing', () => {
    const prev = [{ previousSlugs: ['orphan-old'] }];
    const cur = [{}];
    expect(diffJobSlices(prev, cur)).toHaveLength(0);
  });

  it('accounts for previousSlugsByLocale and slugByLocale in before/after sets', () => {
    const prev = [
      {
        id: 'company-bbb',
        slugByLocale: { it: 'lavoro-it', en: 'job-en' },
        previousSlugsByLocale: { it: ['lavoro-it-old'] },
      },
    ];
    const cur = [
      {
        id: 'company-bbb',
        slugByLocale: { it: 'lavoro-it', en: 'job-en' },
        // 'lavoro-it-old' dropped from both previousSlugsByLocale and previousSlugs
      },
    ];
    const result = diffJobSlices(prev, cur);
    expect(result).toHaveLength(1);
    expect(result[0].lost).toEqual(['lavoro-it-old']);
  });

  it('returns no results for empty or malformed input arrays', () => {
    expect(diffJobSlices([], [])).toHaveLength(0);
    expect(diffJobSlices(null as unknown as unknown[], [])).toHaveLength(0);
    expect(diffJobSlices([], null as unknown as unknown[])).toHaveLength(0);
  });
});

// Regression tests for #4368 (and its duplicate predecessors #4226/#4243/
// #4249/#4289/#4326): the tripwire fired continuously for days because this
// scanner did a plain before/after set diff with no notion of the documented
// per-locale/legacy cap in dedicated-crawler-common.mjs's
// addPreviousSlugForLocale/capSlugArray, so routine, already-journaled
// cap-trim (evicting the oldest entry once an array exceeds its cap) looked
// identical to a silent-bypass code bug. Confirmed against real data: 91% of
// a 48h sample's "losses" were coop-ticino.json's flat legacy `previousSlugs`
// array (a large pre-migration backlog) catching up to its cap, while every
// per-locale array stayed healthy and within cap.
describe('diffJobSlices cap-trim awareness', () => {
  it('does not flag a per-locale loss that the cap fully explains', () => {
    const prev = [
      {
        id: 'company-aaa',
        slugByLocale: { it: 'job-c' },
        previousSlugsByLocale: { it: ['job-a', 'job-b'] }, // at cap (2)
      },
    ];
    const cur = [
      {
        id: 'company-aaa',
        slugByLocale: { it: 'job-c' },
        // 'job-b' captured on rename, cap=2 evicts oldest ('job-a')
        previousSlugsByLocale: { it: ['job-b', 'job-c-prior'] },
      },
    ];
    const result = diffJobSlices(prev, cur, { perLocaleCap: 2, locales: ['it'] });
    expect(result).toHaveLength(0);
  });

  it('does not flag a flat legacy-array loss that the cap fully explains', () => {
    const prev = [
      { id: 'company-bbb', slug: 'job-c', previousSlugs: ['job-a', 'job-b'] }, // at legacy cap (2)
    ];
    const cur = [
      { id: 'company-bbb', slug: 'job-c', previousSlugs: ['job-b', 'job-d'] }, // 'job-a' evicted, 'job-d' added
    ];
    const result = diffJobSlices(prev, cur, { perLocaleCap: 2, locales: ['it'] });
    expect(result).toHaveLength(0);
  });

  it('flags a cap-shaped removal when current GSC evidence still contains the slug', () => {
    const prev = [
      {
        id: 'company-gsc',
        slug: 'job-current',
        previousSlugsByLocale: { it: ['indexed-old', 'job-older'] },
      },
    ];
    const cur = [
      {
        id: 'company-gsc',
        slug: 'job-current',
        previousSlugsByLocale: { it: ['job-older', 'job-new'] },
      },
    ];

    const result = diffJobSlices(prev, cur, {
      perLocaleCap: 2,
      locales: ['it'],
      gscEvidence: { slugs: new Set(['indexed-old']), complete: true },
    });

    expect(result).toEqual([{ jobKey: 'company-gsc', lost: ['indexed-old'] }]);
  });

  it('does not exempt cap removals when the GSC evidence snapshot is incomplete', () => {
    const prev = [
      { id: 'company-incomplete-gsc', previousSlugsByLocale: { it: ['possibly-indexed', 'job-b'] } },
    ];
    const cur = [
      { id: 'company-incomplete-gsc', previousSlugsByLocale: { it: ['job-b', 'job-new'] } },
    ];

    const result = diffJobSlices(prev, cur, {
      perLocaleCap: 2,
      locales: ['it'],
      gscEvidence: { slugs: new Set(), complete: false },
    });

    expect(result).toEqual([{ jobKey: 'company-incomplete-gsc', lost: ['possibly-indexed'] }]);
  });

  it('still flags losses beyond what the cap can explain', () => {
    const prev = [
      {
        id: 'company-ccc',
        previousSlugsByLocale: { it: ['job-a', 'job-b'] }, // at cap (2)
      },
    ];
    const cur = [
      {
        id: 'company-ccc',
        // Both entries gone, but only one new capture this cycle — the cap
        // can only explain evicting one oldest entry, not both.
        previousSlugsByLocale: { it: ['job-c'] },
      },
    ];
    const result = diffJobSlices(prev, cur, { perLocaleCap: 2, locales: ['it'] });
    expect(result).toHaveLength(1);
    // 'job-a' (oldest) is cap-explained; 'job-b' vanishing too is the part
    // the cap can't account for and stays flagged.
    expect(result[0].lost).toEqual(['job-b']);
  });

  it('still flags a loss when the array was under cap (no eviction possible)', () => {
    const prev = [
      { id: 'company-ddd', previousSlugsByLocale: { it: ['job-a'] } }, // 1 entry, cap is 20
    ];
    const cur = [
      { id: 'company-ddd', previousSlugsByLocale: { it: [] } },
    ];
    const result = diffJobSlices(prev, cur);
    expect(result).toHaveLength(1);
    expect(result[0].lost).toEqual(['job-a']);
  });
});

describe('safe cross-job decontamination classification (#5348)', () => {
  const ownerUrl = 'https://owner.example/jobs/11111111-1111-1111-1111-111111111111';
  const ownerHash = stableSlugHash({ url: ownerUrl });
  const slug = `senior-engineer-real-owner-zurich-${ownerHash}`;
  const claimantBefore = {
    id: 'claimant',
    url: 'https://claimant.example/jobs/22222222-2222-2222-2222-222222222222',
    canton: 'TI',
    slug: 'claimant-current',
    previousSlugsByLocale: { it: [slug] },
  };
  const claimantAfter = { ...claimantBefore, previousSlugsByLocale: {} };
  const owner = {
    id: 'stable-owner',
    url: ownerUrl,
    canton: 'TI',
    slug,
    slugByLocale: { it: slug, en: slug, de: slug, fr: slug },
  };

  function removal() {
    return classifyJobSliceRemovals([claimantBefore], [claimantAfter])[0];
  }

  it('excludes only a historical claimant alias already and still owned by one stable job', () => {
    const result = classifyCrossJobDecontamination(
      removal(),
      [claimantBefore, owner],
      [claimantAfter, owner],
    );
    expect(result.lost).toEqual([]);
    expect(result.safeCrossJobDecontaminations).toEqual([
      { slug, ownerJobId: 'stable-owner' },
    ]);
  });

  it('keeps a TI alias loss when the stable hash owner serves the same slug only in ZH', () => {
    const oldRoute = `senior-engineer-real-owner-zurich-${ownerHash}`;
    const claimantBefore = {
      id: 'claimant',
      url: 'https://claimant.example/jobs/22222222-2222-2222-2222-222222222222',
      canton: 'ZH',
      expiredAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      slug: 'claimant-current',
      previousSlugsByLocale: { it: [oldRoute] },
      previousSlugCantonByLocale: { it: { [oldRoute]: 'TI' } },
    };
    const claimantAfter = {
      ...claimantBefore,
      previousSlugsByLocale: {},
      previousSlugCantonByLocale: {},
    };
    const cantonOwner = {
      id: 'stable-owner',
      url: ownerUrl,
      canton: 'ZH',
      slug: 'owner-current-route',
      slugByLocale: { it: 'owner-current-route' },
      previousSlugsByLocale: { it: [oldRoute] },
    };
    const claimantRoute = jobDetailOwnershipRouteClaimsFor(claimantBefore)
      .find((claim) => claim.locale === 'it' && claim.slug === oldRoute);
    const ownerRoute = jobDetailOwnershipRouteClaimsFor(cantonOwner)
      .find((claim) => claim.locale === 'it' && claim.slug === oldRoute);
    expect(claimantRoute?.routeKey).toContain('lavoro-ticino');
    expect(ownerRoute?.routeKey).not.toBe(claimantRoute?.routeKey);

    const removal = classifyJobSliceRemovals([claimantBefore], [claimantAfter])[0];
    expect(classifyCrossJobDecontamination(
      removal,
      [claimantBefore, cantonOwner],
      [claimantAfter, cantonOwner],
    )).toEqual({ lost: [oldRoute], safeCrossJobDecontaminations: [] });
  });

  it('keeps a real same-job loss recoverable and never treats an active-route drop as cleanup', () => {
    expect(classifyCrossJobDecontamination(
      removal(),
      [claimantBefore],
      [claimantAfter],
    )).toEqual({ lost: [slug], safeCrossJobDecontaminations: [] });

    const activeBefore = { ...claimantBefore, slug };
    const activeAfter = { ...claimantAfter, slug: 'claimant-new' };
    const activeRemoval = classifyJobSliceRemovals([activeBefore], [activeAfter])[0];
    expect(classifyCrossJobDecontamination(
      activeRemoval,
      [activeBefore, owner],
      [activeAfter, owner],
    )).toEqual({ lost: [slug], safeCrossJobDecontaminations: [] });
  });

  it.each([
    {
      name: 'collisione preesistente',
      before: [claimantBefore, owner, { id: 'second-owner', url: ownerUrl, canton: 'TI', previousSlugs: [slug] }],
      after: [claimantAfter, owner, { id: 'second-owner', url: ownerUrl, canton: 'TI', previousSlugs: [slug] }],
    },
    {
      name: 'owner swap',
      before: [claimantBefore, owner],
      after: [claimantAfter, { id: 'replacement-owner', url: ownerUrl, canton: 'TI', slug }],
    },
    {
      name: 'route non più raggiungibile',
      before: [claimantBefore, owner],
      after: [claimantAfter],
    },
    {
      name: 'stringa presente altrove senza claimant nel parent',
      before: [owner],
      after: [owner],
    },
  ])('fails closed on $name', ({ before, after }) => {
    expect(classifyCrossJobDecontamination(removal(), before, after)).toEqual({
      lost: [slug],
      safeCrossJobDecontaminations: [],
    });
  });

  it('uses the active+expired owner union and is idempotent', () => {
    const activeBefore = [claimantBefore];
    const activeAfter = [claimantAfter];
    const expiredAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const expiredBefore = [{ id: 'stable-owner', url: ownerUrl, canton: 'TI', expiredAt, previousSlugsByLocale: { de: [slug] } }];
    const expiredAfter = [{ id: 'stable-owner', url: ownerUrl, canton: 'TI', expiredAt, previousSlugsByLocale: { de: [slug] } }];
    const inputBefore = [...activeBefore, ...expiredBefore];
    const inputAfter = [...activeAfter, ...expiredAfter];
    const event = removal();
    const snapshot = JSON.stringify({ event, inputBefore, inputAfter });

    const first = classifyCrossJobDecontamination(event, inputBefore, inputAfter);
    const second = classifyCrossJobDecontamination(event, inputBefore, inputAfter);
    expect(second).toEqual(first);
    expect(JSON.stringify({ event, inputBefore, inputAfter })).toBe(snapshot);
    expect(classifyJobSliceRemovals(activeAfter, activeAfter)).toEqual([]);
  });

  it('has explicit zero/absent-input outputs instead of manufacturing an event', () => {
    expect(classifyCrossJobDecontamination(
      { jobKey: 'claimant', lost: [], historicalLost: [] },
      undefined as unknown as object[],
      undefined as unknown as object[],
    )).toEqual({ lost: [], safeCrossJobDecontaminations: [] });
    expect(formatJsonLines([])).toBe('');
    expect(formatJsonLines(undefined as unknown as object[])).toBe('');
  });

  it('classifies the 121-event #6909 shape as safe, split across active and expired owners', () => {
    const owners = Array.from({ length: 121 }, (_, i) => {
      const url = `https://owner.example/jobs/stable-posting-identifier-${String(i).padStart(6, '0')}`;
      const slug = `cross-job-alias-${i}-${stableSlugHash({ url })}`;
      return {
        id: `owner-${i}`,
        url,
        canton: 'TI',
        slug,
        slugByLocale: { it: slug, en: slug, de: slug, fr: slug },
      };
    });
    expect(new Set(owners.map((job) => stableSlugHash(job))).size).toBe(121);
    const claimantsBefore = owners.map((ownerJob, i) => ({
      id: `claimant-${i}`,
      url: `https://claimant.example/jobs/stable-posting-identifier-${String(i).padStart(6, '0')}`,
      canton: 'TI',
      slug: `claimant-current-${i}`,
      previousSlugs: [ownerJob.slug],
    }));
    const claimantsAfter = claimantsBefore.map(({ previousSlugs: _removed, ...job }) => job);
    const activeOwners = owners.slice(0, 61);
    const expiredAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const expiredOwners = owners.slice(61).map(({ slug: route, ...job }) => ({
      ...job,
      expiredAt,
      previousSlugs: [route],
    }));
    const beforeUniverse = [...claimantsBefore, ...activeOwners, ...expiredOwners];
    const afterUniverse = [...claimantsAfter, ...activeOwners, ...expiredOwners];
    const removals = classifyJobSliceRemovals(claimantsBefore, claimantsAfter);

    const classified = removals.map((event) => (
      classifyCrossJobDecontamination(event, beforeUniverse, afterUniverse)
    ));
    expect(classified.flatMap((event) => event.lost)).toEqual([]);
    expect(classified.flatMap((event) => event.safeCrossJobDecontaminations)).toHaveLength(121);
  });

  it('recognizes a historical alias already rehomed to its unique current hash owner', () => {
    const owner = { id: 'stable-owner', url: ownerUrl };
    const rehomedSlug = `senior-engineer-real-owner-zurich-${stableSlugHash(owner)}`;

    expect(isProvenCurrentCrossJobOwner(
      rehomedSlug,
      'claimant',
      [{ jobKey: 'stable-owner', file: 'owner.json', hash: stableSlugHash(owner) }],
    )).toBe(true);
  });

  it('fails closed for collisions and for aliases without a hash proof', () => {
    const owner = { id: 'stable-owner', url: ownerUrl };
    const rehomedSlug = `senior-engineer-real-owner-zurich-${stableSlugHash(owner)}`;

    expect(isProvenCurrentCrossJobOwner(
      rehomedSlug,
      'claimant',
      [
        { jobKey: 'owner-a', file: 'owner-a.json', hash: stableSlugHash(owner) },
        { jobKey: 'owner-b', file: 'owner-b.json', hash: stableSlugHash(owner) },
      ],
    )).toBe(false);
    expect(isProvenCurrentCrossJobOwner(
      'senior-engineer-real-owner-zurich',
      'claimant',
      [{ jobKey: 'stable-owner', file: 'owner.json', hash: stableSlugHash(owner) }],
    )).toBe(false);
  });

  it('keeps mixed historical and active loss evidence recoverable', () => {
    const slug = 'senior-engineer-real-owner-zurich-t3ssxj';
    const historicalSlugs = new Set([slug]);

    expect(isHistoricalOnlyLoss(slug, historicalSlugs, new Set())).toBe(true);
    expect(isHistoricalOnlyLoss(slug, historicalSlugs, new Set([slug]))).toBe(false);
  });
});
