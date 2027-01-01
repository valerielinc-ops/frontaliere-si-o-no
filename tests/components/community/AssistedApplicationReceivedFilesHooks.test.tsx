import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AssistedApplicationReview from '@/components/community/AssistedApplicationReview';
import AssistedApplicationAutomationPanel from '@/components/pages/AssistedApplicationAutomationPanel';

// The files sent by e-mail are on the candidate's page and in the owner's panel (owner rule of 2027-01-01: a
// document is never lost). The boxes themselves: tests/assisted-application-received-files-ui.test.tsx.
const mocks = vi.hoisted(() => ({ fetchReview: vi.fn(), sendReviewAction: vi.fn() }));

vi.mock('@/services/i18n', () => {
  const t = (key: string, vars?: Record<string, unknown> | string) => (
    vars && typeof vars === 'object' ? `${key} ${Object.values(vars).join(' ')}` : key);
  return { useTranslation: () => ({ locale: 'it', revision: 0, t }), useLocale: () => ['it', () => {}] };
});
vi.mock('@/services/firebase', () => ({ getConfigValue: async () => 'off' }));
vi.mock('@/services/jobsService', () => ({ fetchJobsForCanton: vi.fn() }));
vi.mock('@/services/analytics', () => ({ Analytics: { trackEvent: vi.fn() } }));
vi.mock('@/services/router', () => ({ APPLICATION_CONCIERGE_PATHS: { it: '/x' }, buildPath: () => '/x/' }));
vi.mock('@/services/assistedApplicationReviewService', () => ({
  fetchReview: (...args: unknown[]) => mocks.fetchReview(...args),
  sendReviewAction: (...args: unknown[]) => mocks.sendReviewAction(...args),
  downloadPostalPacket: vi.fn(),
  ReviewRequestError: class extends Error {},
}));
vi.mock('@/services/useAssistedApplicationDocumentRechecks', () => ({ useAssistedApplicationDocumentRechecks: vi.fn() }));
vi.mock('@/components/community/AssistedApplicationCompanyContacts', () => ({ AssistedApplicationCompanyContacts: () => null }));
vi.mock('@/components/admin/ui/AdminConfirmDialog', () => ({ useAdminConfirm: () => ({ requestConfirmation: async () => true }) }));

const R = 'jobBoard.assisted.review.received';
const file = { id: 'f1', name: 'scan.pdf', size: 2048, detectedType: 'pdf', receivedAt: 1_798_800_000_000, looksLikeCv: false, url: 'https://signed.example/f1' };
const review = (receivedFiles: unknown): any => ({
  ok: true, state: 'candidate_review', stale: false, round: 1, roundsLeft: 2, deadlineAt: null, locale: 'it', ready: true,
  job: { title: 'Impiegata', company: 'Studio di prova', channel: 'portal', jobUrl: '', applyUrl: '', channelLabel: null },
  can: { answer: true, edit: true, approve: true, reject: true, withdraw: true },
  questions: [], answers: {}, answerRevisions: {}, answerQuestionSnapshots: {}, formAnswers: [], documents: [], feedback: [],
  coverLetter: { subject: 'Candidatura', text: 'Lettera di prova.' }, coverLetterUrl: null, applicationEmail: null, tailoredCv: null, ats: null, receivedFiles,
});

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  mocks.sendReviewAction.mockResolvedValue({ ok: true, state: 'candidate_review' });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('files sent by e-mail', () => {
  it('are on the review page, where the candidate says what each one is', async () => {
    mocks.fetchReview.mockResolvedValue(review({ files: [file], missed: [], canUse: true, documents: [{ id: 'diploma', label: 'Diploma', missing: true }] }));
    render(<AssistedApplicationReview token="ar1.ordine-di-prova.1.abc.def" />);
    fireEvent.click(await screen.findByRole('button', { name: `${R}.useNamed scan.pdf` }));
    await waitFor(() => expect(mocks.sendReviewAction).toHaveBeenCalledOnce());
    expect(mocks.sendReviewAction.mock.calls[0].slice(1)).toEqual(['received_file_use', { fileId: 'f1', documentId: 'diploma' }]);
    await waitFor(() => expect(screen.getByRole('button', { name: `${R}.removeNamed scan.pdf` })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: `${R}.removeNamed scan.pdf` }));
    await waitFor(() => expect(mocks.sendReviewAction).toHaveBeenCalledTimes(2));
    expect(mocks.sendReviewAction.mock.calls[1].slice(1)).toEqual(['received_file_remove', { fileId: 'f1' }]);
  });

  it('add nothing to the page when there are none', async () => {
    mocks.fetchReview.mockResolvedValue(review(null));
    render(<AssistedApplicationReview token="ar1.ordine-di-prova.1.abc.def" />);
    await screen.findByText('jobBoard.assisted.review.letterTitle');
    expect(screen.queryByText(`${R}.title`)).toBeNull();
  });

  it('are in the owner\'s panel, also for an order that has nothing else yet', () => {
    const order = {
      orderId: 'ordine_di_prova', jobTitle: 'Impiegata', companyName: 'Studio di prova', paymentStatus: 'paid', submissionStatus: 'awaiting_upload', hasCv: false,
      automation: { flow: null, draft: null, receivedFiles: { files: [{ ...file, status: 'waiting' }], missed: [] } },
    };
    render(<AssistedApplicationAutomationPanel order={order as any} user={{ getIdToken: async () => 'token' }} onChanged={vi.fn()} />);
    expect(screen.getByRole('region', { name: 'File arrivati per email' })).toHaveTextContent('scan.pdf');
  });
});
