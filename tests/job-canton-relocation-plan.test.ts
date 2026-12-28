import { describe, expect, it } from 'vitest';
import { planJobCantonRelocations } from '../scripts/lib/job-canton-relocation-plan.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';

const old = {
  id: 'job-a', title: 'Job A', url: 'https://example.test/jobs/a', canton: 'JU', slug: 'vacancy-a',
  slugByLocale: { it: 'vacancy-a', en: 'vacancy-en', de: 'vacancy-de', fr: 'vacancy-fr' },
  previousSlugsByLocale: { it: ['vacancy-old'], fr: ['vacancy-old-fr'] },
};
const moved = { ...old, canton: 'AG' };
const claims = (job: typeof old) => jobDetailOwnershipRouteClaimsFor(job, { expired: false })
  .map(({ locale, path }) => ({ locale, path: `${path.replace(/\/+$/, '')}/` }));
const newPaths = new Set(claims(moved).map(({ path }) => path));
const sources = claims(old).filter(({ path }) => !newPaths.has(path));
const move = {
  ownerId: old.id, sourcePostingUrl: old.url, fromCanton: 'JU', toCanton: 'AG', sources,
  historicalSlugs: { slug: old.slug, slugByLocale: old.slugByLocale, previousSlugsByLocale: old.previousSlugsByLocale },
};
const plan = (activeJobs: typeof old[], archivedJobs: typeof old[] = []) => (
  planJobCantonRelocations({ moves: [move], activeJobs, archivedJobs })
);

describe('exact canton relocation plan', () => {
  it('remains dormant while the original path is canonical', () => {
    expect(plan([old])).toEqual({ active: [], dormant: [old.id], rejected: [] });
    const refreshed = { ...old, previousSlugsByLocale: { ...old.previousSlugsByLocale, it: ['vacancy-older'] } };
    expect(plan([refreshed])).toEqual({ active: [], dormant: [old.id], rejected: [] });
  });

  it('maps every lost route, including localized aliases, to its locale canonical', () => {
    const result = plan([moved]);
    expect(result.rejected).toEqual([]);
    expect(result.active).toHaveLength(sources.length);
    expect(result.active).toContainEqual({
      ownerId: old.id, locale: 'fr', source: '/fr/trouver-emploi-jura/vacancy-old-fr/',
      target: '/fr/trouver-emploi-argovie/vacancy-fr/',
    });
  });

  it('keeps the exact historical sources when the crawler derives a new master slug', () => {
    const result = plan([{ ...moved, slug: 'vacancy-spreitenbach' }]);
    expect(result.rejected).toEqual([]);
    expect(result.active.map(({ source }) => source)).toEqual(sources.map(({ path }) => path));
    expect(result.active).toContainEqual({
      ownerId: old.id, locale: 'it', source: '/cerca-lavoro-giura/vacancy-a/',
      target: '/cerca-lavoro-argovia/vacancy-a/',
    });
  });

  it('withholds all bridges on owner, canton, and exact route conflicts', () => {
    for (const result of [
      plan([{ ...moved, canton: '' }]),
      plan([moved, { ...moved, id: 'other' }]),
      plan([moved, { ...moved, id: 'other', url: 'https://example.test/jobs/b' }]),
      plan([moved], [old]),
      planJobCantonRelocations({ moves: [{ ...move, sources: sources.slice(1) }], activeJobs: [moved] }),
    ]) {
      expect(result.active).toEqual([]);
      expect(result.rejected).toHaveLength(1);
    }
  });
});
