import { describe, expect, it, vi } from 'vitest';
import { buildReviewPayload, relatedPublicMetadataFor } from '../functions/src/assistedApplicationReview.js';
import { readAssistedPublicJob } from '../functions/src/assistedApplicationJobCard.js';
import { resolveAssistedCantonCode } from '../functions/src/applicationConciergeGeography.js';
import { applicationConciergeOfferAvailable, assistedApplicationAfterSendIsEnabled } from '../functions/src/assistedApplicationAfterSend.js';
import { findAfterSendRelatedJobs, type SimilarJobCandidate } from '../services/similarJobs';

const ORDER = {
  locale: 'it',
  jobId: 'public-listing-17',
  jobUrl: 'https://jobs.example.test/listing-17/',
  jobTitle: 'Impiegata amministrativa',
  companyName: 'Società di prova',
  location: 'Lugano, Ticino',
  canton: 'TI',
};

const DRAFT = {
  status: 'ready',
  round: 1,
  job: { title: ORDER.jobTitle, applyUrl: '' },
  channel: { type: 'portal' },
  profile: {},
  questions: [],
};

function reviewPayload(state: string, order = ORDER, afterSendEnabled = false, conciergeOfferAvailable = false) {
  return buildReviewPayload({
    order,
    flow: { state, round: 1 },
    draft: DRAFT,
    round: 1,
    coverLetterUrl: null,
    afterSendEnabled,
    conciergeOfferAvailable,
  });
}

function listing(overrides: Partial<SimilarJobCandidate> = {}): SimilarJobCandidate {
  return {
    id: 'listing',
    slug: 'listing',
    title: 'Impiegata amministrativa',
    company: 'Società di prova',
    location: 'Lugano',
    canton: 'TI',
    category: 'admin',
    validThrough: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

describe('assisted application related-job contract', () => {
  it('adds only public listing match fields after submission', () => {
    expect(reviewPayload('submitted', ORDER, true, true).job.relatedMatch).toEqual({
      listingId: ORDER.jobId,
      location: 'lugano',
      canton: ORDER.canton,
    });
    expect(reviewPayload('submitted', ORDER, true, true).conciergeOfferAvailable).toBe(true);

    for (const state of ['candidate_review', 'submitting', 'withdrawn']) {
      expect(reviewPayload(state, ORDER, true, true).job).not.toHaveProperty('relatedMatch');
      expect(reviewPayload(state, ORDER, true, true)).not.toHaveProperty('conciergeOfferAvailable');
    }
    expect(reviewPayload('submitted').job).not.toHaveProperty('relatedMatch');
  });

  it('returns no match source when the submitted order has no listing fields', () => {
    const emptyOrder = { locale: 'it', jobTitle: ORDER.jobTitle, companyName: ORDER.companyName };
    expect(reviewPayload('submitted', emptyOrder, true).job.relatedMatch).toBeNull();
    expect(reviewPayload('candidate_review', emptyOrder, true).job).not.toHaveProperty('relatedMatch');
  });

  it('fills missing match metadata from the identity-verified public listing and preserves saved values', () => {
    const order = { ...ORDER, canton: '' };
    const publicJob = { addressLocality: 'Locarno', location: 'Bellinzona', addressRegion: 'Canton of Zug', canton: 'ZH' };
    const payload = buildReviewPayload({
      order,
      flow: { state: 'submitted', round: 1 },
      draft: DRAFT,
      round: 1,
      coverLetterUrl: null,
      afterSendEnabled: true,
      relatedPublicJob: publicJob,
    });

    expect(payload.job.relatedMatch).toEqual({
      listingId: ORDER.jobId,
      location: 'lugano',
      canton: 'ZG',
    });

    const missingLocation = buildReviewPayload({
      order: { ...ORDER, location: '', canton: '' },
      flow: { state: 'submitted', round: 1 },
      draft: DRAFT,
      round: 1,
      coverLetterUrl: null,
      afterSendEnabled: true,
      relatedPublicJob: publicJob,
    });
    expect(missingLocation.job.relatedMatch).toEqual({
      listingId: ORDER.jobId,
      location: 'locarno',
      canton: 'ZG',
    });

    const unknownRegion = buildReviewPayload({
      order: { ...ORDER, canton: '' },
      flow: { state: 'submitted', round: 1 },
      draft: DRAFT,
      round: 1,
      coverLetterUrl: null,
      afterSendEnabled: true,
      relatedPublicJob: { addressRegion: 'Unknown district' },
    });
    expect(unknownRegion.job.relatedMatch).toEqual({ listingId: ORDER.jobId, location: 'lugano' });
  });

  it('only requests public metadata when the enabled after-send page lacks saved locality or canton', async () => {
    const readPublicJob = vi.fn(async () => ({ addressLocality: 'Locarno', addressRegion: 'TI' }));
    const sparseOrder = { ...ORDER, canton: '' };
    await expect(relatedPublicMetadataFor(sparseOrder, { enabled: true, channelType: 'portal', readPublicJob }))
      .resolves.toEqual({ addressLocality: 'Locarno', addressRegion: 'TI' });
    expect(readPublicJob).toHaveBeenCalledWith({ jobId: ORDER.jobId, jobUrl: ORDER.jobUrl, allowPublicListingUrlMatch: true });

    readPublicJob.mockClear();
    await expect(relatedPublicMetadataFor(sparseOrder, { enabled: false, channelType: 'portal', readPublicJob })).resolves.toBeNull();
    await expect(relatedPublicMetadataFor(ORDER, { enabled: true, channelType: 'portal', readPublicJob })).resolves.toBeNull();
    await expect(relatedPublicMetadataFor(sparseOrder, { enabled: true, channelType: 'whatsapp', readPublicJob })).resolves.toBeNull();
    await expect(relatedPublicMetadataFor({ ...sparseOrder, submissionChannel: 'whatsapp' }, { enabled: true, channelType: 'portal', readPublicJob })).resolves.toBeNull();
    expect(readPublicJob).not.toHaveBeenCalled();
  });

  it('fails closed when public metadata cannot be read', async () => {
    await expect(relatedPublicMetadataFor({ ...ORDER, location: '' }, {
      enabled: true,
      channelType: 'portal',
      readPublicJob: async () => { throw new Error('unavailable'); },
    })).resolves.toBeNull();
  });

  it('normalizes real public canton labels and rejects unknown regions', () => {
    expect(resolveAssistedCantonCode('Zürich')).toBe('ZH');
    expect(resolveAssistedCantonCode('Canton of Zug')).toBe('ZG');
    expect(resolveAssistedCantonCode('unknown region')).toBeNull();
  });

  it('opts into exact matching against either public URL while preserving default apply-first behavior', async () => {
    const detail = {
      publicListing: { jobId: ORDER.jobId },
      applyUrl: 'https://jobs.example.test/listing-17/apply/',
      url: ORDER.jobUrl,
      addressLocality: 'Locarno',
    };
    const fetchImpl = async () => ({ ok: true, json: async () => detail });
    const lookup = { jobId: ORDER.jobId, jobUrl: ORDER.jobUrl, fetchImpl };

    await expect(readAssistedPublicJob(lookup)).resolves.toBeNull();
    await expect(readAssistedPublicJob({ ...lookup, allowPublicListingUrlMatch: true })).resolves.toEqual(detail);
    await expect(readAssistedPublicJob({ ...lookup, jobId: 'different-listing', allowPublicListingUrlMatch: true })).resolves.toBeNull();
    await expect(readAssistedPublicJob({ ...lookup, jobUrl: 'https://jobs.example.test/other/', allowPublicListingUrlMatch: true })).resolves.toBeNull();

    const applyUrlDetail = { ...detail, applyUrl: ORDER.jobUrl };
    await expect(readAssistedPublicJob({ ...lookup, fetchImpl: async () => ({ ok: true, json: async () => applyUrlDetail }) }))
      .resolves.toEqual(applyUrlDetail);
  });

  it('uses the existing scorer after submission, capped at three same-trade jobs in the same normalized place and canton', () => {
    const source = listing({ id: 'source', location: 'Lugano, Ticino' });
    const active = [1, 2, 3, 4].map((index) => listing({ id: `active-${index}` }));
    const expired = listing({ id: 'expired', validThrough: new Date(Date.now() - 1000).toISOString() });
    const otherPlace = listing({ id: 'other-place', location: 'Chiasso' });
    const otherTrade = listing({ id: 'other-trade', category: 'sales', title: 'Venditrice' });
    const otherCanton = listing({ id: 'other-canton', canton: 'ZH', location: 'Zürich' });
    const sourceDuplicate = listing({ id: source.id });
    const pool = [...active, expired, otherPlace, otherTrade, otherCanton, sourceDuplicate];
    const computeSimilarJobs = vi.fn((_source: SimilarJobCandidate, candidates: SimilarJobCandidate[], limit = 6) => candidates.slice(0, limit));

    const result = findAfterSendRelatedJobs('submitted', source, pool, computeSimilarJobs, Date.now());

    expect(result.map((job) => job.id)).toEqual(['active-1', 'active-2', 'active-3']);
    expect(computeSimilarJobs).toHaveBeenCalledOnce();
    expect(computeSimilarJobs.mock.calls[0][1].map((job) => job.id)).toEqual(['active-1', 'active-2', 'active-3', 'active-4']);
    expect(computeSimilarJobs.mock.calls[0][2]).toBe(3);
  });

  it('does not invoke matching before submission or for a withdrawn order', () => {
    const source = listing({ id: 'source' });
    const computeSimilarJobs = vi.fn((_source: SimilarJobCandidate, pool: SimilarJobCandidate[]) => pool);

    expect(findAfterSendRelatedJobs('candidate_review', source, [listing()], computeSimilarJobs)).toEqual([]);
    expect(findAfterSendRelatedJobs('withdrawn', source, [listing()], computeSimilarJobs)).toEqual([]);
    expect(computeSimilarJobs).not.toHaveBeenCalled();
  });

  it('shows fewer than three when no local match is available', () => {
    const source = listing({ id: 'source' });
    const computeSimilarJobs = vi.fn((_source: SimilarJobCandidate, pool: SimilarJobCandidate[]) => pool);

    expect(findAfterSendRelatedJobs('submitted', source, [listing({ id: 'far', location: 'Chiasso' })], computeSimilarJobs)).toEqual([]);
    expect(computeSimilarJobs).not.toHaveBeenCalled();
  });

  it('requires a known locality; a shared canton alone is not a match', () => {
    const source = listing({ id: 'source', location: '' });
    const computeSimilarJobs = vi.fn((_source: SimilarJobCandidate, pool: SimilarJobCandidate[]) => pool);

    expect(findAfterSendRelatedJobs('submitted', source, [listing({ id: 'same-canton', location: '' })], computeSimilarJobs)).toEqual([]);
    expect(computeSimilarJobs).not.toHaveBeenCalled();
  });

  it('keeps the after-send flag fail-closed and hides the service when active or unverified', async () => {
    expect(await assistedApplicationAfterSendIsEnabled(async () => 'on')).toBe(true);
    expect(await assistedApplicationAfterSendIsEnabled(async () => 'true')).toBe(false);
    expect(await assistedApplicationAfterSendIsEnabled(async () => { throw new Error('offline'); })).toBe(false);

    const nowMs = Date.now();
    const query = (docs: Array<Record<string, unknown>>) => ({
      collection: () => ({ where: () => ({ get: async () => ({ docs: docs.map((record) => ({ data: () => record })) }) }) }),
    });
    const order = { userId: 'fixture-user' };
    expect(await applicationConciergeOfferAvailable({
      db: query([{ userId: 'fixture-user', serviceStatus: 'active', paymentStatus: 'paid', expiresAt: nowMs + 60_000 }]),
      order,
      nowMs,
    })).toBe(false);
    expect(await applicationConciergeOfferAvailable({
      db: query([{ userId: 'fixture-user', serviceStatus: 'expired', paymentStatus: 'paid', expiresAt: nowMs - 60_000 }]),
      order,
      nowMs,
    })).toBe(true);
    expect(await applicationConciergeOfferAvailable({
      db: { collection: () => ({ where: () => ({ get: async () => { throw new Error('offline'); } }) }) },
      order,
      nowMs,
    })).toBe(false);
  });
});
