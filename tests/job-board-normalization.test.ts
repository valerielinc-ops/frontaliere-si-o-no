import { describe, expect, it } from 'vitest';
import { normalizeIncomingJob } from '../components/community/JobBoard';
import { dedupeJobsForListing } from '../components/community/JobBoard';
import { buildSlimSeed } from '../build-plugins/shared/slimJobIndex';
import { normalizeListingIdentity } from '../services/jobBoardInventory';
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
      deadline: '2030-01-01',
      externalId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      officialApplicationEvidenceId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      officialNoticeApplicationDelivery: 'electronically',
    });

    expect(job).toMatchObject({
      employmentType: 'FULL_TIME',
      contractType: 'full-time',
      validThrough: '2030-01-01',
      deadline: '2030-01-01',
      externalId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      officialApplicationEvidenceId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
      officialNoticeApplicationDelivery: 'electronically',
    });
  });

  it('keeps ambiguous identity proof through the normalized object spread', () => {
    const job = normalizeIncomingJob({ title: 'Cuoco', company: 'Acme' });

    expect(job.id).toMatch(/^listing-[a-f0-9]{64}$/);
    expect(job.slug).toBe('cuoco-acme-ticino');
    expect(hasReliableListingIdentity(job)).toBe(false);
  });

  it('persists ambiguous identity through slim-index JSON reload and SPA dedupe', () => {
    const normalizedSource = normalizeListingIdentity({ title: 'Cuoco', company: 'Acme' });
    const slimJson = JSON.stringify(buildSlimSeed(normalizedSource, 'it'));
    const reloaded = JSON.parse(slimJson) as Record<string, unknown>;
    const first = normalizeIncomingJob(reloaded);
    const second = normalizeIncomingJob({ ...reloaded, salaryMin: 70_000 });

    expect(reloaded.listingIdentityReliable).toBe(false);
    expect(hasReliableListingIdentity(first)).toBe(false);
    expect(dedupeJobsForListing([first, second])).toEqual([first, second]);
  });
});
