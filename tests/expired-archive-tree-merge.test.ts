// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { placement } from '../scripts/lib/expired-archive-tree-merge.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';

describe('expired archive tree merge placement', () => {
  it('tracks same-leaf Buchs AG and SG records by their distinct emitted routes', () => {
    const slug = 'role-example-buchs';
    const ag = {
      id: 'buchs-ag',
      slug,
      slugByLocale: { it: slug },
      canton: 'AG',
      location: 'Buchs',
      expiredAt: new Date(Date.now() - 86_400_000).toISOString(),
    };
    const sg = {
      id: 'buchs-sg',
      slug,
      slugByLocale: { it: slug },
      canton: 'SG',
      location: 'Buchs',
      expiredAt: new Date(Date.now() - 86_400_000).toISOString(),
    };
    const routeFor = (job: typeof ag): string => {
      const claim = jobDetailOwnershipRouteClaimsFor(job, { expired: true })
        .find((candidate) => candidate.locale === 'it' && candidate.slug === slug);
      expect(claim?.resolved).toBe(true);
      return claim!.routeKey;
    };
    const agRoute = routeFor(ag);
    const sgRoute = routeFor(sg);

    const before = placement([{ name: 'acme.json', rows: [sg, ag] }]);
    const afterMove = placement([
      { name: 'acme.json', rows: [ag] },
      { name: 'acme.shard-001.json', rows: [sg] },
    ]);

    expect(agRoute).not.toBe(sgRoute);
    expect(before.get(agRoute)).toBe('acme.json');
    expect(before.get(sgRoute)).toBe('acme.json');
    expect(afterMove.get(agRoute)).toBe('acme.json');
    expect(afterMove.get(sgRoute)).toBe('acme.shard-001.json');
  });
});
