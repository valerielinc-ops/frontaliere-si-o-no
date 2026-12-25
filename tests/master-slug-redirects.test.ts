import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectMasterSlugLeaves, planMasterSlugRedirects, routePolicySlugs } from '../build-plugins/shared/masterSlugRedirects';
import { createPreviousJobAliasOwnership } from '../build-plugins/shared/previousJobAliasOwnership';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';

const job = {
  id: 'careers-page-01', canton: 'BE', slug: 'impiegato-dossier-bern',
  slugByLocale: { it: 'impiegato-dossier-bern', de: 'sachbearbeiter-dossiers-bern' },
};
const open = {
  admitsPhysicalBridge: () => false,
  admits: () => true,
  isRendered: () => true,
  isExcluded: () => false,
  isHeldByArchive: () => false,
};
const planned = (jobs: Array<Record<string, unknown>>, rules: Partial<Parameters<typeof planMasterSlugRedirects>[1]> = {}) =>
  [...planMasterSlugRedirects(jobs, { ...open, ...rules }).values()]
    .filter((redirect) => redirect.locale === 'de' && redirect.slug === job.slug);

describe('planMasterSlugRedirects', () => {
  it('sends the master slug to the current page of the same posting', () => {
    expect(planned([job])).toEqual([{
      locale: 'de', slug: job.slug,
      targetPath: buildCanonicalJobDetailPath('de', 'BE', job.slugByLocale.de),
    }]);
  });

  it.each([
    ['a physical copy is written there', { admitsPhysicalBridge: () => true }],
    ['the admission refuses the destination', { admits: () => false }],
    ['the destination has no page', { isRendered: () => false }],
    ['another route owns the slug', { isExcluded: () => true }],
    ['a closed advertisement used the address', { isHeldByArchive: () => true }],
  ])('plans nothing when %s', (_reason, rules) => {
    expect(planned([job], rules)).toEqual([]);
  });

  it.each([
    ['current slug', { slugByLocale: { de: job.slug } }],
    ['previous slug', { previousSlugsByLocale: { de: [job.slug] } }],
    ['locale-less previous slug', { previousSlugs: [job.slug] }],
  ])('plans nothing for a name that is also another posting\'s %s', (_name, fields) => {
    expect(planned([job, { id: 'careers-page-02', canton: 'BE', slug: 'other-posting', ...fields }])).toEqual([]);
  });

  it('plans nothing onto a slug the map plugin could drop as offensive, and counts every outcome', () => {
    const offensive = { ...job, slugByLocale: { ...job.slugByLocale, de: 'pedophile-beratung-bern' } };
    const stats = { candidates: 0, targetNotRendered: 0, excluded: 0, archived: 0, unproven: 0, ambiguous: 0 };
    const redirects = planMasterSlugRedirects([offensive], open, stats);
    expect([...redirects.values()].filter((redirect) => redirect.locale === 'de')).toEqual([]);
    expect(stats.excluded).toBe(1);
    expect(stats.candidates).toBe(stats.excluded + redirects.size);
  });

  // A closed posting never reaches the bridge planner for this address, so the
  // ownership module answers from the archive itself.
  describe('against the closed records that used the address', () => {
    const advert = { companyKey: 'careers', title: 'Sachbearbeiter Dossiers', location: 'Bern' };
    const watched = () => createPreviousJobAliasOwnership(new Set(), undefined, new Set(), collectMasterSlugLeaves([job]));
    // A closed copy whose address in this language is now another one.
    const moved = { slugByLocale: { de: 'koch-neu' }, previousSlugsByLocale: { de: [job.slug] } };
    const held = (closed: Record<string, unknown>[], open: Record<string, unknown>[] = [{ ...job, ...advert }]) => {
      const ownership = createPreviousJobAliasOwnership(
        new Set(), undefined, new Set(), collectMasterSlugLeaves([job]), open,
      );
      for (const record of closed) ownership.observeMasterClaims(record);
      return planned([{ ...job, ...advert }], {
        isHeldByArchive: (locale, slug, claimant) => !ownership.admitsMasterAddress(locale, slug, claimant),
      }).length === 0;
    };

    it.each([
      ['master slug', { slug: job.slug }],
      ['localized slug', { slugByLocale: { de: job.slug } }],
      ['previous slug', { previousSlugsByLocale: { de: [job.slug] } }],
      ['locale-less previous slug', { previousSlugs: [job.slug] }],
    ])('keeps the address of another advertisement, named as its %s', (_name, fields) => {
      expect(held([{ ...advert, title: 'Buchhalter', ...fields }])).toBe(true);
    });

    it('redirects a former address of a closed copy of this advertisement', () => {
      expect(held([{ ...advert, ...moved }])).toBe(false);
    });

    it('keeps the address where the closed copy still has its page', () => {
      expect(held([{ ...advert, slug: job.slug }])).toBe(true);
      expect(held([{ ...advert, slugByLocale: { de: job.slug } }])).toBe(true);
    });

    it('keeps the address while two open postings carry the advertisement', () => {
      expect(held([{ ...advert, ...moved }], [{ ...job, ...advert }, { ...advert, id: 'careers-page-03' }])).toBe(true);
    });

    it('keeps the address when the closed record cannot be read, or one of two differs', () => {
      expect(held([moved])).toBe(true);
      expect(held([{ ...advert, ...moved }, { ...advert, location: 'Thun', ...moved }])).toBe(true);
    });

    it('refuses a slug that was not watched', () => {
      expect(watched().admitsMasterAddress('de', 'never-watched', job)).toBe(false);
    });
  });

  it('leaves to their own route policy the slugs it names', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'route-policy-'));
    try {
      fs.mkdirSync(path.join(root, 'data'));
      fs.writeFileSync(path.join(root, 'data', 'job-canonical-overrides.json'), JSON.stringify({
        cantonRootRedirects: [{ slug: 'retired-posting', locale: 'de', path: '/de/jobs-in-bern/' }],
      }));
      expect([...routePolicySlugs(root)]).toEqual(['retired-posting']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
