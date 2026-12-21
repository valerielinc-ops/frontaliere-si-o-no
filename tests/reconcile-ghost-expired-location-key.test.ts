/**
 * #4602 — reconcileGhostExpired title+company matching key collapsed
 * different real postings that share a generic title at a high-volume,
 * multi-site employer (Coop, Migros, ...) onto whichever active job happened
 * to be "first" in iteration order, merging the expired job's slugs onto the
 * WRONG job's previousSlugs (669 misattributed slugs across 24 slices,
 * 441 in coop-ticino.json alone). Location is now part of the match key.
 */
import { afterAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reconcileGhostExpired } from '../scripts/assemble-jobs-dataset.mjs';

// A found ghost makes reconcileGhostExpired scan and rewrite `sliceDir`, by
// default the whole tracked expired archive. These fixtures live in memory.
const sliceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-location-slices-'));
afterAll(() => fs.rmSync(sliceDir, { recursive: true, force: true }));

describe('reconcileGhostExpired — title+company+location match key', () => {
  it('does NOT merge an expired job onto an active job at a DIFFERENT location sharing the same generic title+company', () => {
    const activeJobs = [
      {
        title: 'Verkäufer:in Food',
        company: 'Coop Genossenschaft',
        location: 'Bätterkinden, Bern',
        canton: 'BE',
        slug: 'verkaeufer-in-food-baetterkinden',
        slugByLocale: { de: 'verkaeufer-in-food-baetterkinden' },
      },
    ];
    const expiredJobs = [
      {
        title: 'Verkäufer:in Food',
        company: 'Coop Genossenschaft',
        location: 'Thun, Bern',
        canton: 'BE',
        slug: 'verkaeufer-in-food-thun-old',
        slugByLocale: { de: 'verkaeufer-in-food-thun-old' },
      },
    ];

    const { ghostCount, mergedSlugs, cleanedExpired } = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(ghostCount).toBe(0);
    expect(mergedSlugs).toBe(0);
    expect(cleanedExpired).toHaveLength(1);
    expect(activeJobs[0].previousSlugs || []).not.toContain('verkaeufer-in-food-thun-old');
  });

  it('still merges an expired job onto the SAME posting (same title+company+location, slug changed by retranslation)', () => {
    const activeJobs = [
      {
        title: 'Verkäufer:in Food',
        company: 'Coop Genossenschaft',
        location: 'Bätterkinden, Bern',
        canton: 'BE',
        slug: 'verkaeufer-in-food-baetterkinden-new',
        slugByLocale: {
          de: 'verkaeufer-in-food-baetterkinden-new',
          en: 'verkaeufer-in-food-baetterkinden',
        },
      },
    ];
    const expiredJobs = [
      {
        title: 'Verkäufer:in Food',
        company: 'Coop Genossenschaft',
        location: 'Bätterkinden, Bern',
        canton: 'BE',
        slug: 'verkaeufer-in-food-baetterkinden-old',
        slugByLocale: {
          de: 'verkaeufer-in-food-baetterkinden-old',
          en: 'verkaeufer-in-food-baetterkinden',
        },
      },
    ];

    const { ghostCount, mergedSlugs, cleanedExpired } = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(ghostCount).toBe(1);
    expect(mergedSlugs).toBe(1);
    expect(cleanedExpired).toHaveLength(0);
    expect(activeJobs[0].previousSlugs).toContain('verkaeufer-in-food-baetterkinden-old');
  });

  it('keeps an identity-bearing archive when matching active records have no identity', () => {
    const shared = {
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
    };
    const activeJobs = [
      {
        ...shared,
        slugByLocale: { it: 'store-manager-zurich-a' },
      },
      {
        ...shared,
        slugByLocale: { it: 'store-manager-zurich-b' },
      },
    ];
    const expiredJobs = [{
      url: 'https://example.test/store-manager-zurich-legacy',
      ...shared,
      slugByLocale: {
        it: 'store-manager-zurich-legacy',
        de: 'store-manager-zurich-b',
      },
    }];

    const { ghostCount, mergedSlugs, cleanedExpired } = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(ghostCount).toBe(0);
    expect(mergedSlugs).toBe(0);
    expect(cleanedExpired).toEqual(expiredJobs);
    expect(activeJobs[0].previousSlugs || []).not.toContain('store-manager-zurich-legacy');
    expect(activeJobs[1].previousSlugs || []).not.toContain('store-manager-zurich-legacy');
  });

  it('retains an identity-less expired route when three active postings share its metadata key', () => {
    const shared = {
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
    };
    const activeJobs = [
      {
        ...shared,
        slugByLocale: { it: 'store-manager-zurich-a' },
        previousSlugs: ['store-manager-zurich-legacy'],
      },
      { ...shared, slugByLocale: { it: 'store-manager-zurich-b' } },
      { ...shared, slugByLocale: { it: 'store-manager-zurich-c' } },
    ];
    const expiredJobs = [{
      ...shared,
      slugByLocale: { it: 'store-manager-zurich-legacy' },
      previousSlugs: ['store-manager-zurich-expired-alias'],
    }];
    const before = JSON.stringify(activeJobs);

    const result = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(result.ghostCount).toBe(0);
    expect(result.mergedSlugs).toBe(0);
    expect(result.cleanedExpired).toEqual(expiredJobs);
    expect(JSON.stringify(activeJobs)).toBe(before);
    expect(activeJobs.every((job) => !(job.previousSlugs || []).includes('store-manager-zurich-expired-alias'))).toBe(true);
  });

  it('uses stable identity to select the same posting among shared metadata candidates', () => {
    const shared = {
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
    };
    const postingUrl = 'https://careers.example.test/jobs/store-manager/one';
    const activeJobs = [
      {
        ...shared,
        url: postingUrl,
        slugByLocale: { it: 'store-manager-zurich-current' },
        previousSlugs: ['store-manager-zurich-legacy'],
      },
      { ...shared, url: 'https://careers.example.test/jobs/store-manager/two', slugByLocale: { it: 'store-manager-zurich-other' } },
    ];
    const expiredJobs = [{
      ...shared,
      sourceIdentity: `url:${postingUrl}`,
      slugByLocale: { it: 'store-manager-zurich-legacy' },
      previousSlugs: ['store-manager-zurich-old-alias'],
    }];

    const result = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(result.ghostCount).toBe(1);
    expect(result.cleanedExpired).toEqual([]);
    expect(activeJobs[0].previousSlugs).toContain('store-manager-zurich-old-alias');
    expect(activeJobs[1].previousSlugs || []).not.toContain('store-manager-zurich-old-alias');
  });

  it('retains an archive when its stable match has a route also owned by another active posting', () => {
    const shared = {
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
    };
    const postingUrl = 'https://careers.example.test/jobs/store-manager/one';
    const sharedRoute = 'store-manager-zurich-transferred';
    const activeJobs = [
      { ...shared, url: postingUrl, slugByLocale: { it: 'store-manager-zurich-a' }, previousSlugs: [sharedRoute] },
      { ...shared, url: 'https://careers.example.test/jobs/store-manager/two', slugByLocale: { it: 'store-manager-zurich-b' }, previousSlugs: [sharedRoute] },
    ];
    const expiredJobs = [{
      ...shared,
      sourceIdentity: `url:${postingUrl}`,
      slugByLocale: { it: sharedRoute },
      previousSlugs: ['store-manager-zurich-old-alias'],
    }];
    const before = JSON.stringify(activeJobs);

    const result = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(result.ghostCount).toBe(0);
    expect(result.mergedSlugs).toBe(0);
    expect(result.cleanedExpired).toEqual(expiredJobs);
    expect(JSON.stringify(activeJobs)).toBe(before);
  });

  it('does not let a foreign locale slug authorize a locale-only fallback', () => {
    const activeJobs = [
      {
        title: 'Store Manager',
        company: 'Rituals Cosmetics',
        location: 'Zürich',
        canton: 'ZH',
        slugByLocale: { de: 'store-manager-zurich' },
      },
      {
        title: 'Different title',
        company: 'Different company',
        location: 'Lugano',
        canton: 'TI',
        slugByLocale: { de: 'foreign-owner-slug' },
      },
    ];
    const expiredJobs = [{
      title: 'Store Manager',
      company: 'Rituals Cosmetics',
      location: 'Zürich',
      canton: 'ZH',
      slugByLocale: { de: 'foreign-owner-slug' },
    }];

    const result = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(result.ghostCount).toBe(0);
    expect(result.mergedSlugs).toBe(0);
    expect(result.cleanedExpired).toEqual(expiredJobs);
    expect(activeJobs[0].previousSlugs || []).not.toContain('foreign-owner-slug');
  });

  it('does not coerce non-string locale values into ghost evidence', () => {
    const activeJobs = [{
      title: 'Store Manager',
      company: 'Rituals Cosmetics',
      location: 'Zürich',
      canton: 'ZH',
      slugByLocale: { de: {}, fr: 'active-slug' },
    }];
    const expiredJobs = [{
      url: 'https://example.test/expired',
      title: 'Store Manager',
      company: 'Rituals Cosmetics',
      location: 'Zürich',
      canton: 'ZH',
      slugByLocale: { de: {}, fr: 'expired-slug' },
    }];

    const result = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(result.ghostCount).toBe(0);
    expect(result.cleanedExpired).toEqual(expiredJobs);
  });

  it('retains identity-bearing expired URLs when the active route owner has no matching identity', () => {
    const activeJobs = [{
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
      slug: 'collision',
      slugByLocale: { it: 'collision' },
    }];
    const expiredJobs = [
      {
        url: 'https://example.test/first',
        title: 'Store Manager',
        company: 'Rituals Cosmetics Switzerland',
        location: 'Zürich',
        canton: 'ZH',
        slug: 'collision',
        slugByLocale: { it: 'collision' },
      },
      {
        url: 'https://example.test/second',
        title: 'Store Manager',
        company: 'Rituals Cosmetics Switzerland',
        location: 'Zürich',
        canton: 'ZH',
        slug: 'collision',
        slugByLocale: { it: 'different-slug' },
      },
    ];

    const { ghostCount, cleanedExpired } = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(ghostCount).toBe(0);
    expect(cleanedExpired).toEqual(expiredJobs);
  });

  it('uses a top-level slug as overlap evidence when locale slugs are absent', () => {
    const activeJobs = [{
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
      slug: 'store-manager-zurich',
    }];
    const expiredJobs = [{
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
      slug: 'store-manager-zurich',
    }];

    const result = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(result.ghostCount).toBe(1);
    expect(result.cleanedExpired).toEqual([]);
  });

  it('does not remove an expired record without a stable slug identity', () => {
    const activeJobs = [{
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
    }];
    const expiredJobs = [{
      title: 'Store Manager',
      company: 'Rituals Cosmetics Switzerland',
      location: 'Zürich',
      canton: 'ZH',
      description: 'legacy record',
    }];

    const result = reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir });

    expect(result.ghostCount).toBe(0);
    expect(result.cleanedExpired).toEqual(expiredJobs);
  });
});
