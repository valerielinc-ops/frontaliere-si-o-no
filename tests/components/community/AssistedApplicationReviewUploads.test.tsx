import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AssistedApplicationReview from '@/components/community/AssistedApplicationReview';

// Owner rule of 2027-01-01: a file the candidate chooses is taken and kept; what cannot be used is said, by name.
const mocks = vi.hoisted(() => {
  class ReviewRequestError extends Error {
    constructor(public readonly code: string, public readonly fields: Record<string, string> = {}) { super(code); }
  }
  return { fetchReview: vi.fn(), sendReviewAction: vi.fn(), imageAsJpeg: vi.fn(), ReviewRequestError };
});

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
  ReviewRequestError: mocks.ReviewRequestError,
}));
vi.mock('@/services/useAssistedApplicationDocumentRechecks', () => ({ useAssistedApplicationDocumentRechecks: vi.fn() }));
vi.mock('@/components/community/AssistedApplicationCompanyContacts', () => ({ AssistedApplicationCompanyContacts: () => null }));

const R = 'jobBoard.assisted.review';
const MB = 1024 * 1024;

function payload(overrides: Record<string, any> = {}): any {
  return {
    ok: true, state: 'candidate_review', stale: false, round: 1, roundsLeft: 2, deadlineAt: null, locale: 'it', ready: true,
    job: { title: 'Impiegata', company: 'Studio di prova', channel: 'portal', jobUrl: '', applyUrl: '', channelLabel: null },
    can: { answer: true, edit: true, approve: true, reject: true, withdraw: true, chooseCv: true, uploadPhoto: true, confirmSubmitted: false },
    questions: [], answers: {}, answerRevisions: {}, answerQuestionSnapshots: {}, formAnswers: [], documents: [], feedback: [],
    coverLetter: { subject: 'Candidatura', text: 'Lettera di prova.' }, coverLetterUrl: null, applicationEmail: null,
    tailoredCv: { url: null, choice: 'tailored', photo: false, photoAdvice: 'optional', photoMaxBytes: 2 * MB },
    ats: null,
    ...overrides,
  };
}

const open = async (review = payload()) => {
  mocks.fetchReview.mockResolvedValue(review);
  const view = render(<AssistedApplicationReview token="ar1.ordine-di-prova.1.abc.def" />);
  await screen.findByText(`${R}.letterTitle`);
  return view;
};
const sized = (file: File, size: number) => Object.defineProperty(file, 'size', { value: size });
const photoInput = () => screen.getByLabelText(`${R}.photoAdd`) as HTMLInputElement;
const choose = (file: File) => fireEvent.change(photoInput(), { target: { files: [file] } });

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  mocks.sendReviewAction.mockResolvedValue({ ok: true, state: 'candidate_review' });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('the photo of the adapted CV', () => {
  it('goes whatever its format and size, with its name: the server reduces what this browser cannot', async () => {
    await open();
    expect(photoInput().accept).toBe('image/*');
    choose(sized(new File(['contenuto'], 'IMG_0001.HEIC'), 12 * MB));
    await waitFor(() => expect(mocks.sendReviewAction).toHaveBeenCalledOnce());
    expect(mocks.sendReviewAction.mock.calls[0].slice(1)).toEqual(['photo_upload', { fileName: 'IMG_0001.HEIC', contentBase64: btoa('contenuto') }]);
    await waitFor(() => expect(photoInput()).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([['foto.exe', 'MZ', 'program'], ['foto.jpg', '', 'empty']])('is refused only when it is a program or empty, by name: %s', async (name, content, problem) => {
    await open();
    choose(new File([content], name));
    expect((await screen.findByRole('alert')).textContent).toContain(`upload.problem.${problem} ${name}`);
    expect(mocks.sendReviewAction).not.toHaveBeenCalled();
    expect(photoInput()).toBeEnabled();
  });

  it('is sent again with one tap when the connection drops', async () => {
    await open();
    mocks.sendReviewAction.mockRejectedValueOnce(new TypeError('offline'));
    choose(new File(['contenuto'], 'foto.png', { type: 'image/png' }));
    fireEvent.click(await screen.findByRole('button', { name: 'upload.retryFile foto.png' }));
    await waitFor(() => expect(mocks.sendReviewAction).toHaveBeenCalledTimes(2));
    expect(mocks.sendReviewAction.mock.calls[1]).toEqual(mocks.sendReviewAction.mock.calls[0]);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('says next to the button, once, what the server found wrong with the picture', async () => {
    await open();
    mocks.sendReviewAction.mockRejectedValueOnce(new mocks.ReviewRequestError('photo_unreadable'));
    choose(new File(['contenuto'], 'foto.png', { type: 'image/png' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`${R}.error.photo_unreadable`);
    expect(alert.parentElement).toContainElement(photoInput());
    expect(screen.queryByText('upload.retry')).toBeNull();
  });
});

describe('a paper application', () => {
  const passport = { id: 'passaporto', label: 'Passaporto', required: true, kind: 'document', localOnly: true, files: [], exemption: null, delivery: 'upload' };
  const postal = (overrides = {}) => payload({
    state: 'candidate_handoff',
    can: { ...payload().can, approve: false, uploadPhoto: false, uploadDocuments: true, confirmSubmitted: true },
    postalSubmission: { recipient: 'Studio di prova', address: 'Via di prova 1', deadline: '', envelopeMarking: '', instructions: '', officialFormUrl: null },
    postalPacket: {
      ready: true, unsupportedFiles: [], separateFiles: [], missingDocuments: [], localDocuments: [{ id: 'passaporto', label: 'Passaporto', required: true }],
      missingSizes: false, tooLarge: false, sourceBytes: 40 * MB, maxBytes: 48 * MB, ...overrides,
    },
    documents: [passport],
  });

  it('is not held back by a local file too large for the packet, and takes 15 files when the page names no limit', async () => {
    const { container } = await open(postal());
    expect(screen.queryByText(`${R}.postal.downloadPacket`)).toBeNull();
    expect(container.textContent).toContain(`${R}.documents.postalFormats 20 15`);
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [sized(new File(['%PDF-1.7'], 'passaporto.pdf', { type: 'application/pdf' }), 15 * MB)] } });
    expect(await screen.findByText(`${R}.postal.downloadPacket`)).toBeEnabled();
    expect(container.textContent).not.toContain('packetTooLarge');
  });

  it('names the saved files that are printed apart', async () => {
    const { container } = await open(postal({ localDocuments: [], separateFiles: ['diploma.heic'] }));
    expect(screen.getByText(`${R}.postal.downloadPacket`)).toBeEnabled();
    expect(container.textContent).toContain(`${R}.postal.packetSeparate diploma.heic`);
  });
});
