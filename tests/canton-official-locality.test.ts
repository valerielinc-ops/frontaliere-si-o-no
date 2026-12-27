/**
 * A town the municipality list does not have («Turgi») must not take the canton
 * of the employer's headquarters.
 */
import { describe, expect, it } from 'vitest';
import { inferCantonFromJobEvidence } from '../scripts/lib/canton-evidence.mjs';
import { applyCompanyDefaults } from '../scripts/lib/dedicated-crawler-common.mjs';
import { resolveUnqualifiedSwissLocalityCanton } from '../scripts/lib/swiss-locality-directory.mjs';

describe('a postal locality that is not a municipality', () => {
  it('takes its canton from the official directory, over the headquarters stamp', () => {
    expect(inferCantonFromJobEvidence({ cityText: 'Turgi', locationText: 'Turgi, Switzerland', crawlerCanton: 'TI' })).toBe('AG');
    const job = applyCompanyDefaults({
      companyKey: 'hitachi-energy', location: 'Turgi, Switzerland', addressLocality: 'Turgi', canton: '',
    });
    expect(job.addressRegion).toBe('AG');
    expect(job.streetAddress).toBeFalsy();
  });

  // Listed alone in one canton, but also as «… b. Bern» or «… b. Zug»: a bare
  // name is not enough to move a job.
  it.each(['Muri', 'Wohlen', 'Oberwil', 'Wangen'])('leaves «%s» undecided', (locality) => {
    expect(resolveUnqualifiedSwissLocalityCanton(locality)).toBe('');
  });
});
