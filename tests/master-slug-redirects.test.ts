import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planMasterSlugRedirects, routePolicySlugs } from '../build-plugins/shared/masterSlugRedirects';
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
    const stats = { candidates: 0, targetNotRendered: 0, excluded: 0, unproven: 0, ambiguous: 0 };
    const redirects = planMasterSlugRedirects([offensive], open, stats);
    expect([...redirects.values()].filter((redirect) => redirect.locale === 'de')).toEqual([]);
    expect(stats.excluded).toBe(1);
    expect(stats.candidates).toBe(stats.excluded + redirects.size);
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
