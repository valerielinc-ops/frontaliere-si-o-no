import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import CandidateProposalJobPanel from '@/components/community/CandidateProposalJobPanel';
import { candidateProposalIdFromSearch } from '../functions/src/candidateProposalLink.js';

const mocks = vi.hoisted(() => ({ loadProfile: vi.fn(), checkout: vi.fn(), trackEvent: vi.fn() }));
vi.mock('@/services/profileFirestore', () => ({ loadUserCvProfile: mocks.loadProfile }));
vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ locale: 'it', t: (key: string) => key }) }));
vi.mock('@/services/router', () => ({ buildPath: () => '/cerca-lavoro-ticino/' }));
vi.mock('@/services/analytics', () => ({ Analytics: { trackEvent: mocks.trackEvent } }));
vi.mock('@/services/candidateJobProfile', () => ({ declineCandidateProposal: vi.fn() }));
vi.mock('@/services/assistedApplicationCheckout', () => ({
  createAssistedApplicationCheckout: mocks.checkout,
  getAssistedApplicationCheckoutErrorCode: (error: { code?: string }) => error?.code || 'unknown',
}));
vi.mock('@/components/community/SumUpPaymentWidget', () => ({ default: () => <div role="dialog" aria-label="SumUp" /> }));

const proposalId = 'ae68b6c7-51db-44cf-8467-b83ba63e0d25';
const jobId = 'published-job';
const user = { uid: 'candidate-owner', getIdToken: async () => 'test-token' };
const proposal = {
  proposalId, jobId, jobUrl: 'https://example.test/employer/', title: 'Developer', company: 'Example SA',
  location: 'Le Brassus', reasons: ['Esperienza pertinente'], gaps: [], verifiedAt: Date.now(),
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/');
});

it('carries the sole opaque ID and rejects ambiguous query parameters', () => {
  expect(candidateProposalIdFromSearch(`?candidate_proposal=${proposalId}`)).toBe(proposalId);
  expect(candidateProposalIdFromSearch(`?candidate_proposal=${proposalId}&candidate_proposal=${proposalId}`)).toBeNull();
  expect(candidateProposalIdFromSearch('?candidate_proposal=unknown')).toBeNull();
});

it('stays on the listing through sign-in and opens payment for the owned proposal', async () => {
  const onSignIn = vi.fn(async () => user);
  const entry = `/cerca-lavoro-vaud/developer/?candidate_proposal=${proposalId}`;
  window.history.replaceState(null, '', entry);
  const { rerender } = render(<CandidateProposalJobPanel jobId={jobId} jobUrl={proposal.jobUrl} proposalId={proposalId} onSignIn={onSignIn} />);
  fireEvent.click(screen.getByRole('button', { name: 'profile.signInWithGoogle' }));
  await waitFor(() => expect(onSignIn).toHaveBeenCalledOnce());
  expect(mocks.loadProfile).not.toHaveBeenCalled();
  expect(window.location.pathname + window.location.search).toBe(entry);

  mocks.loadProfile.mockResolvedValue({ userId: user.uid, emailedApplicationProposals: { [proposalId]: proposal } });
  mocks.checkout.mockResolvedValue({ paymentProvider: 'sumup', orderId: 'order-1', checkoutId: 'payment-1' });
  rerender(<CandidateProposalJobPanel jobId={jobId} jobUrl={proposal.jobUrl} proposalId={proposalId} user={user} />);
  fireEvent.click(await screen.findByRole('button', { name: 'profile.cv.proposal.assistedApply' }));
  expect(await screen.findByRole('dialog', { name: 'SumUp' })).toBeTruthy();
  expect(mocks.checkout).toHaveBeenCalledWith(expect.objectContaining({
    proposalId, requestKey: proposalId, jobId, cancelUrl: window.location.href, checkoutInitiation: 'explicit',
  }), user);
});

it.each([
  { userId: 'other-account', currentApplicationProposal: proposal },
  { userId: user.uid, currentApplicationProposal: { ...proposal, jobId: 'different-job' } },
  { userId: user.uid, currentApplicationProposal: { ...proposal, jobUrl: 'https://example.test/different-job/' } },
  { userId: user.uid, currentApplicationProposal: proposal, declinedApplicationProposals: { [proposalId]: true } },
])('offers no checkout when ownership, listing or proposal state fails', async record => {
  mocks.loadProfile.mockResolvedValue(record);
  render(<CandidateProposalJobPanel jobId={jobId} jobUrl={proposal.jobUrl} proposalId={proposalId} user={user} />);
  expect(await screen.findByText('profile.cv.proposal.unavailable')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'profile.cv.proposal.assistedApply' })).toBeNull();
  expect(mocks.checkout).not.toHaveBeenCalled();
});

it('says that the employer closed the ad, nothing charged, and points to the open ones', async () => {
  mocks.loadProfile.mockResolvedValue({ userId: user.uid, currentApplicationProposal: proposal });
  mocks.checkout
    .mockRejectedValueOnce(Object.assign(new Error('job_unavailable'), { code: 'job_unavailable' }))
    .mockRejectedValueOnce(new Error('network_error'));
  render(<CandidateProposalJobPanel jobId={jobId} jobUrl={proposal.jobUrl} proposalId={proposalId} user={user} />);
  const apply = await screen.findByRole('button', { name: 'profile.cv.proposal.assistedApply' });
  fireEvent.click(apply);
  expect((await screen.findByRole('alert')).textContent).toContain('jobBoard.assisted.paymentJobUnavailable');
  expect(screen.getByRole('link', { name: 'jobBoard.backToList' }).getAttribute('href')).toBe('/cerca-lavoro-ticino/');
  expect(mocks.trackEvent).toHaveBeenCalledWith('candidate_proposal_checkout_failed', { reason: 'job_unavailable' });

  fireEvent.click(apply);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('jobBoard.assisted.checkoutError'));
  expect(screen.queryByRole('dialog', { name: 'SumUp' })).toBeNull();
});
