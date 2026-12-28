import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import AssistedApplicationReview from '@/components/community/AssistedApplicationReview';

const mocks = vi.hoisted(() => {
  const state = { config: 'on', locale: 'it' };
  return {
  state,
  fetchReview: vi.fn(),
  fetchJobsForCanton: vi.fn(),
  getConfigValue: vi.fn(async () => state.config),
  trackEvent: vi.fn(),
  };
});

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({
    locale: mocks.state.locale,
    revision: 0,
    t: (key: string, vars: Record<string, unknown> = {}) => {
      const copy: Record<string, string> = {
        'jobBoard.assisted.review.afterSend.relatedTitle': 'Candidati anche qui con lo stesso CV',
        'jobBoard.assisted.review.afterSend.relatedIntro': 'Altre offerte attive dello stesso mestiere nella tua zona.',
        'jobBoard.assisted.review.afterSend.relatedOpen': 'Apri annuncio',
        'jobBoard.assisted.review.afterSend.conciergeTitle': 'Vuoi candidarti ad altre offerte?',
        'jobBoard.assisted.review.afterSend.conciergeOpen': 'Scopri il servizio',
      };
      if (key === 'jobBoard.assisted.review.afterSend.conciergeBody') {
        return `fino a ${vars.positions} candidature in ${vars.days} giorni, per ${vars.price}`;
      }
      return copy[key] || key;
    },
  }),
}));

vi.mock('@/services/firebase', () => ({ getConfigValue: (...args: unknown[]) => mocks.getConfigValue(...args) }));
vi.mock('@/services/jobsService', () => ({ fetchJobsForCanton: (...args: unknown[]) => mocks.fetchJobsForCanton(...args) }));
vi.mock('@/services/analytics', () => ({ Analytics: { trackEvent: (...args: unknown[]) => mocks.trackEvent(...args) } }));
vi.mock('@/services/router', () => ({
  APPLICATION_CONCIERGE_PATHS: {
    it: '/automatizza-ricerca-lavoro-svizzera',
    en: '/en/automate-job-search-switzerland',
    de: '/de/arbeitssuche-schweiz-automatisieren',
    fr: '/fr/automatiser-recherche-emploi-suisse',
  },
  buildPath: ({ jobBoardCanton, jobSlug }: { jobBoardCanton: string; jobSlug: string }) => `/cerca-lavoro-${jobBoardCanton.toLowerCase()}/${jobSlug}/`,
}));
vi.mock('@/services/assistedApplicationReviewService', () => ({
  fetchReview: (...args: unknown[]) => mocks.fetchReview(...args),
  downloadPostalPacket: vi.fn(),
  sendReviewAction: vi.fn(),
  ReviewRequestError: class ReviewRequestError extends Error {},
}));
vi.mock('@/services/useAssistedApplicationDocumentRechecks', () => ({ useAssistedApplicationDocumentRechecks: vi.fn() }));
vi.mock('@/components/community/AssistedApplicationCompanyContacts', () => ({ AssistedApplicationCompanyContacts: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.state.config = 'on';
  mocks.state.locale = 'it';
});

const validThrough = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const matchingJobs = [1, 2, 3, 4].map((index) => ({
  id: `listing-${index}`,
  slug: `impiegata-${index}`,
  title: 'Impiegata amministrativa',
  company: `Studio ${index}`,
  location: 'Lugano',
  canton: 'TI',
  category: 'admin',
  validThrough,
  crawledAt: validThrough,
}));

function submittedPayload(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    state: 'submitted',
    stale: false,
    locale: 'it',
    job: {
      title: 'Impiegata amministrativa',
      company: 'Studio di prova',
      channel: 'portal',
      relatedMatch: { listingId: 'source-listing', location: 'lugano', canton: 'TI' },
    },
    can: { answer: false, edit: false, approve: false, reject: false, withdraw: false },
    questions: [],
    answers: {},
    formAnswers: [],
    documents: [],
    conciergeOfferAvailable: true,
    ...overrides,
  } as any;
}

describe('AssistedApplicationReview after-send offers', () => {
  it('shows up to three same-area jobs before the available concierge offer', async () => {
    mocks.fetchReview.mockResolvedValue(submittedPayload());
    mocks.fetchJobsForCanton.mockResolvedValue(matchingJobs);

    render(<AssistedApplicationReview token="fixture-token" />);

    const section = await screen.findByRole('region', { name: 'Candidati anche qui con lo stesso CV' });
    expect(within(section).getAllByRole('link')).toHaveLength(3);
    expect(within(section).getAllByRole('link')[0]).toHaveAttribute('href', '/cerca-lavoro-ti/impiegata-1/');
    expect(screen.getByRole('link', { name: /Scopri il servizio/ })).toHaveAttribute('href', '/automatizza-ricerca-lavoro-svizzera/');
    expect(mocks.fetchJobsForCanton).toHaveBeenCalledWith('TI', 'it');
    await waitFor(() => expect(mocks.trackEvent).toHaveBeenCalledWith(
      'assisted_application_after_send_related_seen',
      { source_listing_id: 'source-listing', related_count: 3 },
    ));
  });

  it('shows no related box for zero matches and hides the offer for an active service', async () => {
    mocks.fetchReview.mockResolvedValue(submittedPayload({
      conciergeOfferAvailable: false,
      job: { title: 'Impiegata amministrativa', company: 'Studio di prova', channel: 'portal', relatedMatch: { listingId: 'source-listing', location: 'lugano', canton: 'TI' } },
    }));
    mocks.fetchJobsForCanton.mockResolvedValue([{ ...matchingJobs[0], location: 'Chiasso' }]);

    render(<AssistedApplicationReview token="fixture-token" />);

    await waitFor(() => expect(mocks.fetchJobsForCanton).toHaveBeenCalledOnce());
    expect(screen.queryByRole('region', { name: 'Candidati anche qui con lo stesso CV' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Scopri il servizio/ })).not.toBeInTheDocument();
  });

  it('keeps the after-send UI and job fetch off when Remote Config is missing or off', async () => {
    mocks.state.config = 'off';
    mocks.fetchReview.mockResolvedValue(submittedPayload());

    render(<AssistedApplicationReview token="fixture-token" />);

    await waitFor(() => expect(mocks.fetchReview).toHaveBeenCalledOnce());
    expect(mocks.fetchJobsForCanton).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Candidati anche qui con lo stesso CV' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Scopri il servizio/ })).not.toBeInTheDocument();
  });
});
