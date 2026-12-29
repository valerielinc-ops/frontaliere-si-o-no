import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PREV_SLUG_CAP,
  LOCALES,
  cleanPreviousSlugsPerLocale,
  getPreviousSlugsForLocale,
  isSelfCanonicalPreviousSlug,
  stableSlugHash,
} from '../scripts/lib/dedicated-crawler-common.mjs';
import { decontaminateEntries, decontaminateJobs } from '../scripts/decontaminate-prev-slugs.mjs';
import { localeRouteKeys } from '../scripts/lib/expired-jobs-archive.mjs';
import { jobDetailOwnershipPathsFor } from '../scripts/lib/published-slug-stability.mjs';
import { snapshotSlugCorpus } from '../scripts/lib/slug-regeneration-proof.mjs';
import type { ExpiredArchiveRecordWithIdentity } from '../build-plugins/shared/expiredArchiveOwner';

// A flat `previousSlugs` entry with no locale bucket is served under all four
// locales. Being the ACTIVE slug of one locale makes it a self-redirect there
// only: the other locales still serve it as an old route. The cleaner dropped
// the whole entry, which `recover-prev-slugs.yml` then persisted through
// `decontaminate-prev-slugs.mjs --apply`.
const ACTIVE = {
  it: 'magazziniere-turno-serale-acme-lugano',
  en: 'evening-shift-warehouse-clerk-acme-lugano',
  de: 'lagermitarbeiter-spaetschicht-acme-lugano',
  fr: 'magasinier-equipe-du-soir-acme-lugano',
};

const job = (extra: Record<string, unknown> = {}): any => ({
  id: 'acme-1',
  url: 'https://jobs.example.com/posting/acme-1',
  slug: ACTIVE.it,
  slugByLocale: { ...ACTIVE },
  canton: 'TI',
  ...extra,
});

const routeFor = (record: ExpiredArchiveRecordWithIdentity & { expiredAt?: unknown }, locale: string, slug: string): string | undefined =>
  jobDetailOwnershipPathsFor(locale, slug, record, { expired: record.expiredAt !== undefined })?.paths[0];

const lost = (before: Set<string>, after: Set<string>): string[] =>
  [...before].filter((route) => !after.has(route));

describe('flat-only previous slug that is one locale active slug', () => {
  for (const locale of LOCALES as Array<keyof typeof ACTIVE>) {
    it(`keeps the other three routes when it is the active ${locale} slug`, () => {
      const record = job({ previousSlugs: [ACTIVE[locale]] });
      const before = localeRouteKeys(record);

      cleanPreviousSlugsPerLocale(record);

      expect(lost(before, localeRouteKeys(record))).toEqual([]);
      expect(record.previousSlugs).toBeUndefined();
      expect(record.previousSlugsByLocale).toEqual(Object.fromEntries(
        LOCALES.filter((other: string) => other !== locale).map((other: string) => [other, [ACTIVE[locale]]]),
      ));
      const settled = structuredClone(record);
      cleanPreviousSlugsPerLocale(record);
      expect(record).toEqual(settled);
    });
  }

  it('keeps the other routes through the ownership pass the recovery workflow applies', () => {
    const record = job({ previousSlugs: [ACTIVE.de, 'older-flat-route'] });
    const before = localeRouteKeys(record);

    decontaminateJobs([record]);

    expect(lost(before, localeRouteKeys(record))).toEqual([]);
    expect(record.previousSlugs).toEqual(['older-flat-route']);
  });

  it('adds nothing when the slug is the active one in every locale', () => {
    const same = 'one-route-everywhere';
    const record = job({
      slug: same,
      slugByLocale: { it: same, en: same, de: same, fr: same },
      previousSlugs: [same],
    });

    cleanPreviousSlugsPerLocale(record);

    expect(record.previousSlugs).toBeUndefined();
    expect(record.previousSlugsByLocale).toBeUndefined();
  });

  it('cleans master fallback bridges when all locale slugs are missing', () => {
    const record = job({
      slugByLocale: undefined,
      previousSlugs: [ACTIVE.it],
      previousSlugsByLocale: Object.fromEntries(LOCALES.map((locale: string) => [locale, [ACTIVE.it]])),
    });

    decontaminateJobs([record]);

    expect(record.previousSlugsByLocale).toBeUndefined();
    expect(record.previousSlugs).toBeUndefined();
  });

  it('keeps the master bridge after a locale gets its own slug', () => {
    const record = job({
      slugByLocale: { it: ACTIVE.it, fr: ACTIVE.fr },
      previousSlugs: [ACTIVE.it],
      previousSlugsByLocale: { it: [ACTIVE.it], en: [ACTIVE.it], de: [ACTIVE.it], fr: [ACTIVE.it] },
    });

    expect(isSelfCanonicalPreviousSlug(record, 'fr', ACTIVE.it)).toBe(false);
    decontaminateJobs([record]);

    expect(record.previousSlugsByLocale).toEqual({ fr: [ACTIVE.it] });
    expect(getPreviousSlugsForLocale(record, 'en')).toEqual([]);
    expect(getPreviousSlugsForLocale(record, 'fr')).toEqual([ACTIVE.it]);
  });

  it('keeps explicit archive bridges in locales without an active slug', () => {
    const record = job({
      expiredAt: new Date().toISOString(),
      slugByLocale: { it: ACTIVE.it },
      previousSlugsByLocale: { en: [ACTIVE.it] },
    });

    expect(isSelfCanonicalPreviousSlug(record, 'en', ACTIVE.it)).toBe(false);
    decontaminateJobs([record]);

    expect(localeRouteKeys(record)).toContain(routeFor(record, 'en', ACTIVE.it));
  });

  for (const [shape, history] of [
    ['flat-only', { previousSlugs: [ACTIVE.de] }],
    ['bucketed under it', { previousSlugs: [ACTIVE.de], previousSlugsByLocale: { it: [ACTIVE.de] } }],
  ] as const) {
    it(`keeps the Italian route of an expired record whose master is not its Italian slug (${shape})`, () => {
      const record = job({ slug: ACTIVE.de, expiredAt: new Date().toISOString(), ...structuredClone(history) });
      const before = localeRouteKeys(record);
      expect(before).toContain(routeFor(record, 'it', ACTIVE.de));

      cleanPreviousSlugsPerLocale(record);

      expect(lost(before, localeRouteKeys(record))).toEqual([]);
      expect(record.previousSlugsByLocale.it).toEqual([ACTIVE.de]);
    });
  }

  it('leaves the flat entry alone when one target bucket is full and nothing in it is kept by the flat fallback', () => {
    // The bucket entries are not in the flat array: dropping one would lose its route.
    const full = Array.from({ length: DEFAULT_PREV_SLUG_CAP }, (_, i) => `older-fr-route-${i}`);
    const record = job({
      previousSlugs: [ACTIVE.de],
      previousSlugsByLocale: { fr: [...full] },
    });
    const before = localeRouteKeys(record);

    cleanPreviousSlugsPerLocale(record);

    expect(lost(before, localeRouteKeys(record))).toEqual([]);
    expect(record.previousSlugs).toContain(ACTIVE.de);
    // All or nothing: one bucket entry would end the flat fallback for the rest.
    expect(record.previousSlugsByLocale).toEqual({ fr: full });
    expect(getPreviousSlugsForLocale(record, 'it')).toContain(ACTIVE.de);
  });

  it('counts the room taken by an earlier entry of the same pass', () => {
    const nearlyFull = Array.from({ length: DEFAULT_PREV_SLUG_CAP - 1 }, (_, i) => `older-fr-route-${i}`);
    const record = job({
      previousSlugs: [ACTIVE.de, ACTIVE.en],
      previousSlugsByLocale: { fr: [...nearlyFull] },
    });
    const before = localeRouteKeys(record);

    cleanPreviousSlugsPerLocale(record);

    expect(lost(before, localeRouteKeys(record))).toEqual([]);
    expect(record.previousSlugsByLocale.fr).toEqual([...nearlyFull, ACTIVE.de]);
    expect(record.previousSlugs).toContain(ACTIVE.en);
    expect(record.previousSlugs).not.toContain(ACTIVE.de);
  });

  it('does not widen a mirror of a bucket that only held the self-redirect', () => {
    const record = job({
      previousSlugs: [ACTIVE.de],
      previousSlugsByLocale: { de: [ACTIVE.de] },
    });
    const before = localeRouteKeys(record);

    cleanPreviousSlugsPerLocale(record);

    expect(localeRouteKeys(record)).toEqual(before);
    expect(record.previousSlugs).toBeUndefined();
    expect(record.previousSlugsByLocale).toBeUndefined();
  });

  it('still moves a slug carrying another posting hash to that posting, in every locale', () => {
    const owner = job({
      id: 'acme-2',
      url: 'https://jobs.example.com/posting/acme-2',
      slug: 'autista-acme-lugano',
      slugByLocale: { it: 'autista-acme-lugano' },
    });
    const foreign = `route-of-the-other-posting-${stableSlugHash(owner)}`;
    const claimant = job({ previousSlugs: [foreign, ACTIVE.de] });
    const own = localeRouteKeys(claimant);
    for (const locale of LOCALES) {
      const route = routeFor(claimant, locale, foreign);
      if (route) own.delete(route);
    }

    const result = decontaminateEntries([{ filePath: null, slice: { jobs: [claimant, owner] } }], { apply: false });

    expect(result.moved).toBe(1);
    expect(lost(own, localeRouteKeys(claimant))).toEqual([]);
    for (const locale of LOCALES) {
      expect(localeRouteKeys(claimant)).not.toContain(routeFor(claimant, locale, foreign));
      expect(localeRouteKeys(owner)).toContain(routeFor(owner, locale, foreign));
    }
  });

  it('attests only the exact owner and locale of a transfer that was persisted', () => {
    const claimantFile = 'data/jobs/by-crawler/claimant.json';
    const targetFile = 'data/jobs/by-crawler/target.json';
    const url = 'https://jobs.example.com/posting/language-owner';
    const foreign = `foreign-claim-${stableSlugHash({ url })}`;
    const entries = () => [
      { filePath: claimantFile, slice: { jobs: [job({ previousSlugsByLocale: { en: [foreign] } })] } },
      { filePath: targetFile, slice: { jobs: [job({ id: 'acme-2', url })] } },
    ];
    const proofs: unknown[] = [];
    const onTransfer = (proof: object) => proofs.push(proof);

    decontaminateEntries(entries(), { apply: true, writeSlice: () => true, onTransfer });
    expect(proofs).toEqual([{
      filePath: claimantFile, jobId: 'acme-1', locale: 'en', slug: foreign,
      targetFilePath: targetFile, targetJobId: 'acme-2',
    }]);

    proofs.length = 0;
    decontaminateEntries(entries(), {
      apply: true, writeSlice: (file: string) => file !== targetFile, onTransfer,
    });
    expect(proofs).toEqual([]);
  });

  it('gives an expired owner the Italian route that its master alone does not serve', () => {
    const url = 'https://jobs.example.com/posting/expired-owner';
    const master = `rotta-del-proprietario-scaduto-${stableSlugHash({ url })}`;
    const owner = job({
      id: 'acme-3',
      url,
      slug: master,
      slugByLocale: { it: 'titolo-italiano-diverso', de: 'anderer-titel' },
      expiredAt: new Date().toISOString(),
    });
    const claimant = job({ previousSlugsByLocale: { it: [master] } });

    decontaminateEntries([{ filePath: null, slice: { jobs: [claimant, owner] } }], { apply: false });

    expect(localeRouteKeys(claimant)).not.toContain(routeFor(claimant, 'it', master));
    expect(localeRouteKeys(owner)).toContain(routeFor(owner, 'it', master));
  });

  // The reader matches a flat value against the buckets byte for byte, so the
  // cleaner must too: a value that differs only in spacing is still flat-only.
  for (const [shape, flat, bucketed] of [
    ['padded flat value', 'old ', 'old'],
    ['padded bucket value', 'old', 'old '],
    ['inner double space', 'old  route', 'old route'],
  ] as const) {
    it(`keeps the fallback when the emptied bucket only looks like the flat entry (${shape})`, () => {
      const route = bucketed.trim();
      const record: any = {
        slug: 'master',
        slugByLocale: { it: 'it-new', en: route, de: 'de-new', fr: 'fr-new' },
        canton: 'TI',
        previousSlugs: [flat],
        previousSlugsByLocale: { en: [bucketed] },
      };

      cleanPreviousSlugsPerLocale(record);

      for (const locale of ['it', 'de', 'fr']) {
        expect(getPreviousSlugsForLocale(record, locale)).toContain(route);
      }
    });
  }

  it('does not let a look-alike bucket value keep a flat entry the reader treats as flat-only', () => {
    const record = job({ previousSlugs: [`${ACTIVE.en} `], previousSlugsByLocale: { de: [ACTIVE.en] } });

    cleanPreviousSlugsPerLocale(record);

    expect(record.previousSlugs).toBeUndefined();
    for (const locale of ['it', 'de', 'fr']) {
      expect(getPreviousSlugsForLocale(record, locale)).toContain(ACTIVE.en);
    }
  });

  const reviewInput = (flat: string): any => ({
    url: 'https://jobs.example.com/posting/slug-cleanup-fixture',
    slug: 'master',
    slugByLocale: { it: 'it-new', en: 'old', de: 'de-new', fr: 'fr-new' },
    canton: 'TI',
    previousSlugs: [flat],
    previousSlugsByLocale: { en: ['old'] },
  });

  it('identical flat and en bucket: it, de and fr never served the slug, and no route is lost over two passes', () => {
    const record = reviewInput('old');
    for (const locale of ['it', 'de', 'fr']) {
      expect(getPreviousSlugsForLocale(record, locale)).toEqual([]);
    }
    const before = localeRouteKeys(record);
    const enRoute = routeFor(record, 'en', 'old');
    expect([...before].filter((route) => route.endsWith('/old'))).toEqual([enRoute]);

    for (const pass of [1, 2]) {
      cleanPreviousSlugsPerLocale(record);

      expect({ pass, lost: lost(before, localeRouteKeys(record)) }).toEqual({ pass, lost: [] });
      expect([...localeRouteKeys(record)].filter((route) => route.endsWith('/old'))).toEqual([enRoute]);
    }
  });

  it('padded flat "old " beside an en bucket "old": fr keeps serving old over two passes', () => {
    const record = reviewInput('old ');

    for (const pass of [1, 2]) {
      cleanPreviousSlugsPerLocale(record);

      expect({ pass, fr: getPreviousSlugsForLocale(record, 'fr') }).toEqual({ pass, fr: ['old'] });
    }
  });
});

// #20768: a record whose `it` bucket is at the cap, with an active slug of
// another locale still flat-only, failed the post-run proof with
// self_bridge_count>0 on every run. The bucket entries that the flat array
// still carries can leave the bucket without losing their route.
describe('full bucket that holds entries the flat fallback keeps serving', () => {
  const selfBridges = (record: any): number =>
    snapshotSlugCorpus(['record'], { read: () => ({ jobs: [record] }) }).selfBridgeCount;

  const fullIt = Array.from({ length: DEFAULT_PREV_SLUG_CAP }, (_, i) => `vecchia-rotta-it-${i}`);

  const fullItRecord = (flatActive: string[], bucketIt: string[] = fullIt): any => job({
    previousSlugs: [...bucketIt, 'rotta-solo-piatta', ...flatActive],
    previousSlugsByLocale: { it: [...bucketIt], en: ['old-en-route'], de: ['old-de-route'] },
  });

  for (const locale of ['en', 'de', 'fr'] as const) {
    it(`brings the self bridge to zero when the flat-only active slug is the ${locale} one`, () => {
      const record = fullItRecord([ACTIVE[locale]]);
      const flatBefore = record.previousSlugs.length;
      const before = localeRouteKeys(record);
      expect(selfBridges(record)).toBe(1);

      cleanPreviousSlugsPerLocale(record);

      expect(selfBridges(record)).toBe(0);
      expect(lost(before, localeRouteKeys(record))).toEqual([]);
      expect(record.previousSlugsByLocale.it).toHaveLength(DEFAULT_PREV_SLUG_CAP);
      expect(record.previousSlugsByLocale.it).not.toContain(fullIt[0]);
      expect(record.previousSlugsByLocale.it).toContain(ACTIVE[locale]);
      // The evicted entry is still served, now from the flat fallback.
      expect(getPreviousSlugsForLocale(record, 'it')).toContain(fullIt[0]);
      expect(record.previousSlugs).toContain(fullIt[0]);
      // The flat array loses only the active slug and never grows.
      expect(record.previousSlugs).toHaveLength(flatBefore - 1);
      expect(record.previousSlugs).not.toContain(ACTIVE[locale]);

      const settled = structuredClone(record);
      cleanPreviousSlugsPerLocale(record);
      expect(record).toEqual(settled);
    });
  }

  it('settles two flat-only active slugs of one record (the rolex shape)', () => {
    const record = fullItRecord([ACTIVE.fr, ACTIVE.en]);
    const before = localeRouteKeys(record);
    expect(selfBridges(record)).toBe(2);

    cleanPreviousSlugsPerLocale(record);

    expect(selfBridges(record)).toBe(0);
    expect(lost(before, localeRouteKeys(record))).toEqual([]);
    expect(record.previousSlugsByLocale.it).toHaveLength(DEFAULT_PREV_SLUG_CAP);
  });

  it('skips an entry another bucket also holds, because the flat fallback would not serve it in it', () => {
    const shared = fullIt[0];
    const record = fullItRecord([ACTIVE.de]);
    record.previousSlugsByLocale.en.push(shared);
    const before = localeRouteKeys(record);

    cleanPreviousSlugsPerLocale(record);

    expect(lost(before, localeRouteKeys(record))).toEqual([]);
    expect(record.previousSlugsByLocale.it).toContain(shared);
    expect(record.previousSlugsByLocale.it).not.toContain(fullIt[1]);
    expect(selfBridges(record)).toBe(0);
  });

  it('never frees a place with an active slug or the master', () => {
    const bucket = [ACTIVE.fr, ACTIVE.it, ...fullIt.slice(2)];
    const record = fullItRecord([ACTIVE.de], bucket);

    cleanPreviousSlugsPerLocale(record);

    // Self-canonical entries leave the bucket through the regular pass, not as an eviction.
    expect(record.previousSlugsByLocale.it).not.toContain(ACTIVE.it);
    expect(record.previousSlugsByLocale.it).toContain(ACTIVE.fr);
    expect(selfBridges(record)).toBe(0);
  });

  it('leaves a record unchanged when no entry of the full bucket is eligible', () => {
    const record = job({
      previousSlugs: [ACTIVE.de],
      previousSlugsByLocale: { it: [...fullIt], en: [...fullIt] },
    });
    const settled = structuredClone(record);

    cleanPreviousSlugsPerLocale(record);

    expect(record.previousSlugsByLocale).toEqual(settled.previousSlugsByLocale);
    expect(record.previousSlugs).toEqual(settled.previousSlugs);
    expect(selfBridges(record)).toBe(1);
  });

  it('frees as many places as an overflowing bucket needs, and only if it can', () => {
    const overflow = Array.from({ length: DEFAULT_PREV_SLUG_CAP + 3 }, (_, i) => `vecchia-rotta-it-${i}`);
    const record = fullItRecord([ACTIVE.de], overflow);

    cleanPreviousSlugsPerLocale(record);

    expect(record.previousSlugsByLocale.it).toHaveLength(DEFAULT_PREV_SLUG_CAP);
    expect(record.previousSlugsByLocale.it).toContain(ACTIVE.de);
    for (const route of overflow.slice(0, 4)) expect(getPreviousSlugsForLocale(record, 'it')).toContain(route);
    expect(selfBridges(record)).toBe(0);

    // Only two entries are mirrored in the flat array: four places cannot be freed.
    const stuck = job({
      previousSlugs: [ACTIVE.de, overflow[0], overflow[1]],
      previousSlugsByLocale: { it: [...overflow] },
    });
    const untouched = structuredClone(stuck);
    cleanPreviousSlugsPerLocale(stuck);
    expect(stuck).toEqual(untouched);
  });

  it('is all or nothing when a second target bucket has nothing to give', () => {
    const record = fullItRecord([ACTIVE.de]);
    record.previousSlugsByLocale.en = Array.from({ length: DEFAULT_PREV_SLUG_CAP }, (_, i) => `solo-bucket-en-${i}`);
    const untouched = structuredClone(record);

    cleanPreviousSlugsPerLocale(record);

    expect(record).toEqual(untouched);
  });
});
