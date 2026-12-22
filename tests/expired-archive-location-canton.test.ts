import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_ROUTE_CLAIM_OPTIONS,
  jobDetailOwnershipRouteClaimsFor,
} from '../scripts/lib/published-slug-stability.mjs';

// Most archived rows carry only `location`. The site build has to own the route
// their page was emitted on, while crawler guards keep asking for `canton`.
const row = {
  slug: 'metzger-coop-schaffhausen-aaaa1111',
  slugByLocale: { de: 'metzger-coop-schaffhausen-bbbb2222' },
  location: 'Schaffhausen',
};

const germanClaim = (job: Record<string, unknown>, options: object) => (
  jobDetailOwnershipRouteClaimsFor(job, options)
    .find((claim) => claim.locale === 'de' && claim.slug === 'metzger-coop-schaffhausen-bbbb2222')
);

describe('claim delle rotte scadute senza campo canton', () => {
  it('la build ricava il cantone dalla sede', () => {
    const claim = germanClaim(row, ARCHIVE_ROUTE_CLAIM_OPTIONS);
    expect(claim?.resolved).toBe(true);
    expect(claim?.canton).toBe('SH');
    expect(claim?.path).toContain('schaffhausen/metzger-coop-schaffhausen-bbbb2222');
  });

  it('le guardie dei crawler restano chiuse', () => {
    expect(germanClaim(row, { expired: true })?.resolved).toBe(false);
  });

  it('una sede sconosciuta non diventa TI', () => {
    expect(germanClaim({ ...row, location: 'Luogo Inesistente' }, ARCHIVE_ROUTE_CLAIM_OPTIONS)?.resolved).toBe(false);
  });

  it('un canton esplicito non valido resta irrisolto', () => {
    expect(germanClaim({ ...row, canton: 'XX' }, ARCHIVE_ROUTE_CLAIM_OPTIONS)?.resolved).toBe(false);
  });

  it('il cantone registrato per lo slug storico vince sulla sede', () => {
    const claim = germanClaim({
      ...row,
      previousSlugCantonByLocale: { de: { 'metzger-coop-schaffhausen-bbbb2222': 'SG' } },
    }, ARCHIVE_ROUTE_CLAIM_OPTIONS);
    expect(claim?.canton).toBe('SG');
  });
});
