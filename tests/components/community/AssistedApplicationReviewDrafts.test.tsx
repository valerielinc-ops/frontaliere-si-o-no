import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AssistedApplicationReview from '@/components/community/AssistedApplicationReview';

/**
 * Regola del proprietario (1 gennaio 2027): un testo scritto dal candidato non si taglia e non si perde, né per un
 * errore, né per un ricaricamento, né perché una risposta del server sovrascrive il campo.
 */
const mocks = vi.hoisted(() => {
  class ReviewRequestError extends Error {
    constructor(public readonly code: string, public readonly fields: Record<string, string> = {}) { super(code); }
  }
  return { fetchReview: vi.fn(), sendReviewAction: vi.fn(), ReviewRequestError };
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
const TOKEN = 'ar1.ordine-di-prova.1.abc.def';
const MOTIVATION = 'Perché ti interessa questo lavoro?';
const HEALTH = 'Hai problemi di salute da segnalare?';

function payload(overrides: Record<string, any> = {}): any {
  return {
    ok: true, state: 'candidate_review', stale: false, round: 1, roundsLeft: 2, deadlineAt: null, locale: 'it', ready: true,
    job: { title: 'Impiegata', company: 'Studio di prova', channel: 'portal', jobUrl: '', applyUrl: '', channelLabel: null },
    can: { answer: true, edit: true, approve: true, reject: true, withdraw: true, chooseCv: true, reviewCvLines: true, confirmSubmitted: false },
    questions: [
      { id: 'motivation', question: MOTIVATION, why: '', type: 'text', options: [], required: false },
      { id: 'health', question: HEALTH, why: '', type: 'text', options: [], required: false, sensitive: true },
    ],
    answers: {}, answerRevisions: { motivation: 'r0', health: 'r0' }, answerQuestionSnapshots: { motivation: 's0', health: 's0' },
    formAnswers: [], documents: [], feedback: [], feedbackMaxChars: 5000,
    coverLetter: { subject: 'Candidatura', text: 'Lettera com’era.' }, coverLetterUrl: null, applicationEmail: null,
    editSnapshot: 'e0', editLimits: { coverLetterText: { min: 5, max: 200 }, emailSubject: { min: 3, max: 250 }, emailBody: { min: 20, max: 4000 } },
    tailoredCv: {
      url: null, choice: 'tailored', changes: { summary: null, roles: [{ title: 'Cassiera', employer: 'Negozio', lines: [
        { id: 'r0l0', adapted: 'Gestione della cassa', original: 'Cassa', use: 'adapted', text: '' }] }] },
    },
    ats: null,
    ...overrides,
  };
}

const field = (label: string) => screen.getByLabelText(new RegExp(label.replace(/[?]/g, '\\?')));
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const open = async (review = payload(), token = TOKEN) => {
  mocks.fetchReview.mockResolvedValue(review);
  const view = render(<AssistedApplicationReview token={token} />);
  await screen.findByText(`${R}.questionsTitle`);
  return view;
};
const refused = (code: string, fields: Record<string, string> = {}) => new mocks.ReviewRequestError(code, fields);
const keys = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) || '').filter((key) => key.startsWith('ft_text_draft:'));
const stored = () => keys().map((key) => localStorage.getItem(key)).join('\n');
/** The page goes to the background: what iOS gives as the only notice before it drops a page. */
const hidePage = () => act(() => { window.dispatchEvent(new Event('pagehide')); });

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  mocks.sendReviewAction.mockResolvedValue({ ok: true, state: 'candidate_review' });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('the answers being written', () => {
  it('stay in the field when another action reads the page again', async () => {
    await open();
    type(MOTIVATION, 'Mi piace lavorare in contabilità');
    mocks.fetchReview.mockResolvedValue(payload({ answers: { health: 'No' } }));
    fireEvent.click(screen.getByLabelText(`${R}.cvChooseOriginal`));
    await waitFor(() => expect(mocks.fetchReview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(field(HEALTH)).toHaveValue('No'));
    expect(field(MOTIVATION)).toHaveValue('Mi piace lavorare in contabilità');
  });

  it('say so when another device saved a different answer, and keep both in view', async () => {
    await open();
    type(MOTIVATION, 'La mia versione');
    mocks.sendReviewAction.mockRejectedValueOnce(refused('changed_meanwhile'));
    mocks.fetchReview.mockResolvedValue(payload({ answers: { motivation: 'Salvata dal telefono' }, answerRevisions: { motivation: 'r1', health: 'r0' } }));
    fireEvent.click(screen.getByText(`${R}.saveAnswers`));
    expect(await screen.findByText(`${R}.savedElsewhere Salvata dal telefono`)).toBeInTheDocument();
    expect(field(MOTIVATION)).toHaveValue('La mia versione');
    fireEvent.click(screen.getByText(`${R}.saveAnswers`));
    await waitFor(() => expect(mocks.sendReviewAction).toHaveBeenCalledTimes(2));
    expect(mocks.sendReviewAction.mock.calls[1][2]).toMatchObject({ answers: { motivation: 'La mia versione' }, answersWritten: ['motivation'], answerRevisions: { motivation: 'r1' } });
  });

  it('survive a lost connection and a reload, and leave the browser once saved', async () => {
    const first = await open();
    type(MOTIVATION, 'Testo scritto in treno');
    mocks.sendReviewAction.mockRejectedValueOnce(new TypeError('offline'));
    fireEvent.click(screen.getByText(`${R}.saveAnswers`));
    await screen.findByText(`${R}.error.network`);
    expect(field(MOTIVATION)).toHaveValue('Testo scritto in treno');
    hidePage();
    first.unmount();

    await open();
    await waitFor(() => expect(field(MOTIVATION)).toHaveValue('Testo scritto in treno'));
    mocks.fetchReview.mockResolvedValue(payload({ answers: { motivation: 'Testo scritto in treno' } }));
    fireEvent.click(screen.getByText(`${R}.saveAnswers`));
    await screen.findByText(`${R}.answersSaved`);
    hidePage();
    expect(stored()).toBe('');
  });

  it('never rest in the browser when the question asks for sensitive data', async () => {
    await open();
    type(MOTIVATION, 'Frase qualunque');
    type(HEALTH, 'Una informazione riservata');
    hidePage();
    expect(stored()).toContain('Frase qualunque');
    expect(stored()).not.toContain('riservata');
    expect(stored()).not.toContain('ordine-di-prova');
    expect(keys().join()).not.toContain('ordine-di-prova');
  });

  it('are never cut: past the limit the page counts and the server keeps the text with its reason', async () => {
    await open();
    const long = 'a'.repeat(520);
    type(MOTIVATION, long);
    expect(field(MOTIVATION)).not.toHaveAttribute('maxlength');
    expect(field(MOTIVATION)).toHaveValue(long);
    expect(screen.getByText('textLimit.over 20 500')).toBeInTheDocument();
    mocks.sendReviewAction.mockRejectedValueOnce(refused('invalid_answers', { motivation: 'Risposta troppo lunga' }));
    fireEvent.click(screen.getByText(`${R}.saveAnswers`));
    expect(await screen.findByText('Risposta troppo lunga')).toBeInTheDocument();
    expect(mocks.sendReviewAction.mock.calls[0][2].answers.motivation).toBe(long);
    expect(field(MOTIVATION)).toHaveValue(long);
  });

  it('come back in the field when an earlier save refused them, with the reason', async () => {
    await open(payload({ keptAnswers: [{ id: 'motivation', text: 'Scritta ieri dal telefono', question: MOTIVATION, message: 'Da correggere', matched: true }] }));
    expect(field(MOTIVATION)).toHaveValue('Scritta ieri dal telefono');
    expect(screen.getByText('Da correggere')).toBeInTheDocument();
    fireEvent.click(screen.getByText(`${R}.saveAnswers`));
    await waitFor(() => expect(mocks.sendReviewAction).toHaveBeenCalled());
    expect(mocks.sendReviewAction.mock.calls[0][2]).toMatchObject({ keptAnswersShown: ['motivation'], answersWritten: ['motivation'] });
  });

  it('are listed to copy when their question is gone, or when the link has expired', async () => {
    const view = await open();
    type(MOTIVATION, 'Risposta a una domanda tolta');
    mocks.fetchReview.mockResolvedValue(payload({ questions: [payload().questions[1]] }));
    fireEvent.click(screen.getByLabelText(`${R}.cvChooseOriginal`));
    const box = await screen.findByRole('region', { name: `${R}.unsaved.title` });
    expect(within(box).getByText('Risposta a una domanda tolta')).toBeInTheDocument();
    expect(within(box).getByText(MOTIVATION)).toBeInTheDocument();
    hidePage();
    view.unmount();

    mocks.fetchReview.mockRejectedValue(refused('link_expired'));
    render(<AssistedApplicationReview token={TOKEN} />);
    expect(await screen.findByText('Risposta a una domanda tolta')).toBeInTheDocument();
    expect(screen.getByText(`${R}.error.link_expired`)).toBeInTheDocument();
    fireEvent.click(screen.getByText(`${R}.unsaved.dismiss`));
    expect(screen.queryByText('Risposta a una domanda tolta')).not.toBeInTheDocument();
  });

  it('hold the approval until they are saved or taken back', async () => {
    await open();
    const approve = screen.getByText(`${R}.approve`).closest('button') as HTMLButtonElement;
    expect(approve).toBeEnabled();
    type(MOTIVATION, 'Non ancora salvata');
    expect(approve).toBeDisabled();
    expect(screen.getByText(`${R}.unsavedBeforeApproval`)).toBeInTheDocument();
    type(MOTIVATION, '');
    expect(approve).toBeEnabled();
  });

  it('do not follow the candidate to another application', async () => {
    const view = await open();
    type(MOTIVATION, 'Solo per la prima candidatura');
    view.rerender(<AssistedApplicationReview token="ar1.altro-ordine.1.abc.def" />);
    await waitFor(() => expect(field(MOTIVATION)).toHaveValue(''));
    expect(screen.queryByText('Solo per la prima candidatura')).not.toBeInTheDocument();
  });
});

describe('the letter being edited', () => {
  const LETTER = `${R}.letterLabel`;
  const startEditing = () => fireEvent.click(screen.getByText(`${R}.edit`));

  it('is kept after a conflict: the newer version in the field, the candidate’s text to copy', async () => {
    await open();
    startEditing();
    type(LETTER, 'La lettera riscritta da me.');
    mocks.sendReviewAction.mockRejectedValueOnce(refused('changed_meanwhile'));
    mocks.fetchReview.mockResolvedValue(payload({ coverLetter: { subject: '', text: 'Lettera salvata altrove.' }, editSnapshot: 'e1' }));
    fireEvent.click(screen.getByText(`${R}.saveEdits`));
    const box = await screen.findByRole('region', { name: `${R}.unsaved.title` });
    expect(within(box).getByText('La lettera riscritta da me.')).toBeInTheDocument();
    expect(field(LETTER)).toHaveValue('Lettera salvata altrove.');
  });

  it('goes back on top of a page that changed elsewhere, with the version it was made on', async () => {
    await open();
    startEditing();
    type(LETTER, 'La lettera riscritta da me.');
    mocks.sendReviewAction.mockRejectedValueOnce(refused('changed_meanwhile'));
    mocks.fetchReview.mockResolvedValue(payload({ editSnapshot: 'e1' }));
    fireEvent.click(screen.getByText(`${R}.saveEdits`));
    await screen.findByText(`${R}.error.changed_meanwhile`);
    expect(field(LETTER)).toHaveValue('La lettera riscritta da me.');
    fireEvent.click(screen.getByText(`${R}.saveEdits`));
    await waitFor(() => expect(mocks.sendReviewAction).toHaveBeenCalledTimes(2));
    expect(mocks.sendReviewAction.mock.calls.map((call) => call[2].editSnapshot)).toEqual(['e0', 'e1']);
  });

  it('is not thrown away by «Annulla» or a reload', async () => {
    const view = await open();
    startEditing();
    type(LETTER, 'Mezza lettera');
    fireEvent.click(screen.getByText(`${R}.cancelEdits`));
    expect(screen.getByText(`${R}.editsParked`)).toBeInTheDocument();
    expect(screen.getByText(`${R}.approve`).closest('button')).toBeDisabled();
    hidePage();
    view.unmount();
    await open();
    fireEvent.click(await screen.findByText(`${R}.editsResume`));
    expect(field(LETTER)).toHaveValue('Mezza lettera');
    fireEvent.click(screen.getByText(`${R}.cancelEdits`));
    fireEvent.click(screen.getByText(`${R}.editsDiscard`));
    hidePage();
    expect(stored()).toBe('');
  });
});

describe('the request for changes, the withdrawal and the CV lines', () => {
  it('keeps the request until it is sent, whatever happens', async () => {
    const view = await open();
    fireEvent.click(screen.getByText(`${R}.requestChanges`));
    const text = `Non riesco ad allegare il certificato. ${'x'.repeat(3000)}`;
    type(`${R}.feedbackLabel`, text);
    expect(screen.getByText(`${R}.feedbackHelp`)).toBeInTheDocument();
    mocks.sendReviewAction.mockRejectedValueOnce(refused('http_503'));
    fireEvent.click(screen.getByText(`${R}.sendFeedback`));
    await screen.findByText(`${R}.error.http_503`);
    expect(field(`${R}.feedbackLabel`)).toHaveValue(text);
    hidePage();
    view.unmount();
    await open();
    await waitFor(() => expect(field(`${R}.feedbackLabel`)).toHaveValue(text));
    mocks.fetchReview.mockResolvedValue(payload({ state: 'regenerating', can: {} }));
    fireEvent.click(screen.getByText(`${R}.sendFeedback`));
    await waitFor(() => expect(mocks.sendReviewAction.mock.calls.at(-1)?.slice(1)).toEqual(['reject', { feedback: text }]));
    await screen.findByText(`${R}.waiting.regenerating`);
    expect(screen.queryByRole('region', { name: `${R}.unsaved.title` })).not.toBeInTheDocument();
    hidePage();
    expect(stored()).toBe('');
  });

  it('keeps the request when the application moved on before it was sent', async () => {
    await open();
    fireEvent.click(screen.getByText(`${R}.requestChanges`));
    type(`${R}.feedbackLabel`, 'Cambia la data di inizio');
    mocks.fetchReview.mockResolvedValue(payload({ state: 'submitting', can: {}, questions: [] }));
    fireEvent.click(screen.getByLabelText(`${R}.cvChooseOriginal`));
    const box = await screen.findByRole('region', { name: `${R}.unsaved.title` });
    expect(within(box).getByText('Cambia la data di inizio')).toBeInTheDocument();
  });

  it('does not empty the withdrawal reason on Escape, and counts it', async () => {
    await open();
    fireEvent.click(screen.getByText(`${R}.withdraw`));
    type(`${R}.withdrawReasonLabel`, 'b'.repeat(1003));
    expect(screen.getByText('textLimit.over 3 1000')).toBeInTheDocument();
    expect(screen.getByText(`${R}.withdrawSubmit`).closest('button')).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByText(`${R}.withdraw`));
    expect(field(`${R}.withdrawReasonLabel`)).toHaveValue('b'.repeat(1003));
  });

  it('keeps the candidate’s own CV line through another choice, a reading and a reload', async () => {
    const view = await open();
    const own = () => screen.getByRole('textbox', { name: `${R}.cvLineUse.own` });
    fireEvent.click(screen.getByLabelText(`${R}.cvLineUse.own`, { selector: 'input' }));
    fireEvent.change(own(), { target: { value: 'Cassa e chiusura di fine giornata' } });
    fireEvent.click(screen.getByLabelText(`${R}.cvLineUse.adapted`));
    fireEvent.click(screen.getByLabelText(`${R}.cvLineUse.own`, { selector: 'input' }));
    expect(own()).toHaveValue('Cassa e chiusura di fine giornata');
    type(MOTIVATION, 'x');
    fireEvent.click(screen.getByText(`${R}.saveAnswers`));
    await waitFor(() => expect(mocks.fetchReview).toHaveBeenCalledTimes(2));
    expect(own()).toHaveValue('Cassa e chiusura di fine giornata');
    hidePage();
    view.unmount();
    await open();
    await waitFor(() => expect(own()).toHaveValue('Cassa e chiusura di fine giornata'));
    mocks.sendReviewAction.mockRejectedValueOnce(refused('invalid_cv_choices', { r0l0: 'too_long' }));
    fireEvent.click(screen.getByText(`${R}.cvChangesSave`));
    expect(await screen.findByText(`${R}.textTooLong`)).toBeInTheDocument();
    fireEvent.click(screen.getByText(`${R}.cvChangesSave`));
    await waitFor(() => expect(mocks.sendReviewAction.mock.calls.at(-1)?.[2]).toEqual({ choices: { r0l0: { use: 'own', text: 'Cassa e chiusura di fine giornata' } } }));
  });
});
