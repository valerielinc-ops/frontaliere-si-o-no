import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AssistedApplicationAutomationPanel from '../components/pages/AssistedApplicationAutomationPanel';
import { runAutomationAdminAction } from '../services/assistedApplicationAdminService';
import { MAX_ANSWER_CHARS } from '../functions/src/lib/answerRules.js';

// Owner rule of 2027-01-01: a text the candidate wrote and we could not save reaches the owner whole, and what the
// owner types for the candidate is not lost when the server refuses it.
vi.mock('@/components/admin/ui/AdminConfirmDialog', () => ({ useAdminConfirm: () => ({ requestConfirmation: async () => true }) }));

const ORDER = 'owner_texts_fixture';
const user = { getIdToken: async () => 'token' };
const WRITTEN = 'Prima riga.\nSeconda riga: posso iniziare subito.';
const order = (flow: Record<string, unknown> = {}) => ({
  orderId: ORDER, jobTitle: 'Ruolo di prova', companyName: 'Azienda di prova', paymentStatus: 'paid', submissionStatus: 'in_progress', hasCv: true,
  automation: {
    flow: { state: 'owner_review', round: 2, heldBy: [], history: [], feedback: [], answers: { motivo: 'Mi piace.', salutation: 'Signora' }, ...flow },
    draft: {
      round: 2, status: 'ready', channel: { type: 'employer_site' }, checksIt: [], requirements: [], matches: [], requiredDocuments: [],
      questions: [{ id: 'motivo', question: 'Perché questo ruolo?', why: '', type: 'text', options: [], required: true }],
      questionSnapshots: { motivo: 'snap' }, coverLetter: { text: 'Lettera di prova', subject: '' }, factCheck: { ok: true, unsupported: [], advisories: [] },
    },
  },
}) as any;
const panel = (value: any, onChanged = vi.fn()) => <AssistedApplicationAutomationPanel order={value} user={user} onChanged={onChanged} />;
const field = () => screen.getByLabelText(/Perché questo ruolo/) as HTMLInputElement;
const answer = (body: Record<string, unknown>, status = 200) => vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}'))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the texts of the candidate that are not among the answers', () => {
  const kept = [
    { id: 'motivo', text: WRITTEN, question: 'Perché questo ruolo?', reason: 'invalid', message: 'La risposta è troppo lunga.', round: 2, at: Date.now() },
    { id: 'vecchia', text: 'Testo di una domanda tolta', question: '', reason: 'unmatched', message: '', round: 1, at: null },
  ];

  it('are shown whole, with the reason, and one tap puts them in the field of their question', () => {
    render(panel(order({ keptAnswers: kept })));
    const section = within(screen.getByRole('region', { name: 'Testi del candidato non salvati come risposta' }));
    const text = section.getByText((_, node) => node?.textContent === WRITTEN);
    expect(text.className).toContain('whitespace-pre-wrap');
    expect(section.getByText(/rifiutata dal controllo: «La risposta è troppo lunga\.»/)).toBeTruthy();
    expect(section.getByText('Testo di una domanda tolta')).toBeTruthy();
    // Only the question still there has a field to go to.
    const copy = section.getAllByRole('button');
    expect(copy).toHaveLength(1);
    fireEvent.click(copy[0]);
    // One line in the field: the words of two lines are not glued together.
    expect(field().value).toBe('Prima riga. Seconda riga: posso iniziare subito.');
  });

  it('take no room when there are none', () => {
    render(panel(order()));
    expect(screen.queryByText('Testi del candidato non salvati come risposta:')).toBeNull();
  });
});

describe('what the owner types', () => {
  it('stays in the field when the server refuses it, even after the queue is read again', async () => {
    const view = render(panel(order()));
    const onChanged = vi.fn(async () => { view.rerender(panel(order(), onChanged)); });
    view.rerender(panel(order(), onChanged));
    const long = 'x'.repeat(MAX_ANSWER_CHARS + 7);
    fireEvent.change(field(), { target: { value: long } });
    expect(document.querySelector('[data-text-limit="over"]')).not.toBeNull();
    answer({ ok: false, error: 'answer_too_long', questionId: 'motivo', maxChars: MAX_ANSWER_CHARS }, 400);
    fireEvent.click(screen.getByRole('button', { name: /Salva risposte/ }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ ok: false, text: expect.stringContaining(`${MAX_ANSWER_CHARS} caratteri`) }));
    await waitFor(() => expect(field().value).toBe(long));

    fireEvent.change(field(), { target: { value: 'Una risposta breve.' } });
    expect(document.querySelector('[data-text-limit]')).toBeNull();
    onChanged.mockImplementation(async () => { view.rerender(panel(order({ answers: { motivo: 'Una risposta breve, salvata.', salutation: 'Signora' } }), onChanged)); });
    fireEvent.click(screen.getByRole('button', { name: /Salva risposte/ }));
    await waitFor(() => expect(field().value).toBe('Una risposta breve, salvata.'));
    expect(JSON.parse(vi.mocked(fetch).mock.lastCall![1]!.body as string)).toMatchObject({ action: 'automationSetAnswers' });
    // Not the salutation: no question of the panel asks it, and the server would refuse the whole save.
    expect(JSON.parse(vi.mocked(fetch).mock.lastCall![1]!.body as string).answers).toEqual({ motivo: 'Una risposta breve.' });
  });

  it('keeps the letter being written when the same draft is read again, and takes a new one', () => {
    const view = render(panel(order()));
    const letter = screen.getByDisplayValue('Lettera di prova');
    fireEvent.change(letter, { target: { value: 'Lettera che sto scrivendo' } });
    view.rerender(panel(order()));
    expect(screen.getByDisplayValue('Lettera che sto scrivendo')).toBeTruthy();
    const next = order();
    next.automation.draft.coverLetter.text = 'Lettera del giro nuovo';
    view.rerender(panel(next));
    expect(screen.getByDisplayValue('Lettera del giro nuovo')).toBeTruthy();
  });

  it('names the limit in plain words when the answer is too long', async () => {
    answer({ ok: false, error: 'answer_too_long', questionId: 'motivo', maxChars: 500 }, 400);
    await expect(runAutomationAdminAction(user as any, ORDER, 'automationSetAnswers', {})).rejects.toThrow(/500 caratteri.*nessuna risposta è stata salvata o tagliata/);
  });
});
