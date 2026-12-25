/**
 * The archive derives the routes of a record millions of times, so the claims
 * no longer copy the record for each route. They must stay the paths of
 * `jobDetailPathsFor` for a record in the owned canton.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { createCantonResolvers } from '../build-plugins/shared/cantonResolvers.mjs';
import { jobDetailOwnershipRouteClaimsFor, jobDetailPathsFor } from '../scripts/lib/published-slug-stability.mjs';

const cantonSlugFile = JSON.parse(readFileSync('data/canton-url-slugs.json', 'utf8'));
const municipalitiesFile = JSON.parse(readFileSync('data/canton-municipalities.json', 'utf8'));
const resolvers = createCantonResolvers({ cantonSlugFile, municipalitiesFile });
const codes = [...new Set([
  ...Object.keys(cantonSlugFile.cantons),
  ...Object.keys(cantonSlugFile.cantonGroups ?? {}),
  ...Object.values(cantonSlugFile.cantonGroups ?? {}).flatMap((group) => (group as { members: string[] }).members),
  ' zh ', 'Walli',
])];

describe('route claims of a job record', () => {
  it('a resolved canton resolves to itself, whatever the location says', () => {
    let known = 0;
    for (const code of codes) {
      const canton = resolvers.resolveKnownJobCanton({ canton: code });
      if (!canton) continue;
      known++;
      expect(resolvers.resolveJobCanton({ canton, location: 'Lugano' }), code).toBe(canton);
    }
    expect(known).toBeGreaterThan(20);
  });

  it.each([true, false])('are the detail paths of the record in its canton (expired: %s)', (expired) => {
    let checked = 0;
    for (const canton of codes) {
      const job = {
        slug: 'cuoco-esempio', location: 'Lugano', canton, url: 'https://example.com/1',
        slugByLocale: { it: 'cuoco-esempio-it', en: 'cook-example', de: ' koch/beispiel/ ' },
        previousSlugs: ['cuoco-vecchio', '/con/barre//', 'x/index.html'],
        previousSlugsByLocale: { fr: ['cuisinier-exemple'] },
        ...(expired ? { expiredAt: '2026-01-01', previousSlugCantonByLocale: { it: { 'cuoco-vecchio': 'GR' } } } : {}),
      };
      const owned = resolvers.resolveKnownJobCanton({ canton });
      for (const claim of jobDetailOwnershipRouteClaimsFor(job, { expired })) {
        if (!owned && claim.canton !== 'GR') {
          expect(claim.resolved).toBe(false);
          continue;
        }
        const record = { ...job, canton: claim.canton, slug: expired ? undefined : job.slug };
        // The Italian master mirror has only its legacy path, so: one of them.
        expect(jobDetailPathsFor(claim.locale, claim.slug, record)).toContain(claim.path);
        expect(claim.routeKey).toBe(claim.path);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it('keeps one claim per route, and the explicit owner on it', () => {
    const [path] = jobDetailPathsFor('de', 'koch', { canton: 'ZH' });
    const claims = jobDetailOwnershipRouteClaimsFor({
      slug: 'cuoco', canton: 'ZH', expiredAt: '2026-01-01', slugByLocale: { de: 'koch' }, previousSlugs: ['koch'],
      routeOwners: [{ locale: 'de', slug: 'koch', path, canton: 'ZH' }, { locale: 'de', slug: 'koch', path, canton: 'GR' }],
    }, { expired: true });
    expect(claims.filter((claim) => claim.path === path)).toEqual([
      { locale: 'de', slug: 'koch', routeKey: path, path, canton: 'ZH', resolved: true, routeOwner: true },
    ]);
    expect(claims.filter((claim) => claim.routeOwner && !claim.resolved)).toHaveLength(1);
  });
});
