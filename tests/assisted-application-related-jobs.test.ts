import { describe, expect, it, vi } from 'vitest';
import { buildReviewPayload } from '../functions/src/assistedApplicationReview.js';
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
