import { describe, expect, it } from 'vitest';
import { normalizeIncomingJob } from '../components/community/JobBoard';
import { hasReliableListingIdentity } from '../scripts/lib/listing-inventory-identity.mjs';

describe('normalizeIncomingJob source provenance', () => {
  it('preserves source JobPosting fields for the selected-job SPA schema', () => {
    const job = normalizeIncomingJob({
      id: 'source-fields',
      title: 'Source job',
      description: 'Source description',
      company: 'Example SA',
      location: 'Lugano',
      canton: 'TI',
      contract: 'full-time',
      employmentType: 'FULL_TIME',
      contractType: 'full-time',
      validThrough: '2030-01-01',
    });

    expect(job).toMatchObject({
      employmentType: 'FULL_TIME',
      contractType: 'full-time',
      validThrough: '2030-01-01',
    });
  });

  it('keeps ambiguous identity proof through the normalized object spread', () => {
    const job = normalizeIncomingJob({ title: 'Cuoco', company: 'Acme' });

    expect(job.id).toMatch(/^listing-[a-f0-9]{64}$/);
    expect(job.slug).toBe('cuoco-acme-ticino');
    expect(hasReliableListingIdentity(job)).toBe(false);
  });
});
