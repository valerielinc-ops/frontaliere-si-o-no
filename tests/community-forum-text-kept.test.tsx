/** A question or an answer written in the forum is not cut, and stays there when publishing it fails. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import itCore from '@/services/locales/it-core';
import { clearAllTextDrafts } from '@/services/textDrafts';

const mocks = vi.hoisted(() => ({ createQuestion: vi.fn(), createAnswer: vi.fn(), getQuestions: vi.fn(), getAnswers: vi.fn() }));
vi.mock('@/services/i18n', () => {
  const t = (key: string) => (itCore as Record<string, string>)[key] || key;
  return { useTranslation: () => ({ locale: 'it', t }) };
});
vi.mock('@/services/authService', () => {
  const session = { user: { uid: 'persona' }, signIn: async () => null };
  return { useAuth: () => session, getUserDisplayName: () => 'Bruna', getUserPhotoURL: () => null };
});
vi.mock('@/services/gamificationService', () => ({ unlockAchievement: vi.fn() }));
vi.mock('@/services/firestoreService', () => ({
  ...mocks, upvoteQuestion: vi.fn(), upvoteAnswer: vi.fn(), FORUM_CATEGORIES: ['generale'],
}));

import CommunityForum from '@/components/community/CommunityForum';

const BODY = 'Lavoro in Ticino da marzo e non capisco quale modulo serve.';
const question = (id: string, title: string) => ({
  id, title, body: 'Testo', authorId: 'altra', authorName: 'Carla', authorPhoto: null, category: 'generale', tags: [],
  upvotes: 0, upvotedBy: [], answerCount: 0, createdAt: null,
});
const write = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
const TITLE_FIELD = itCore['forum.titlePlaceholder'];
const BODY_FIELD = itCore['forum.bodyPlaceholder'];
const ANSWER_FIELD = itCore['forum.answerPlaceholder'];
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const open = async () => { await act(async () => { render(<CommunityForum />); }); };
const openQuestion = (title: string) => act(async () => { fireEvent.click(screen.getByText(title)); });
const leave = () => { act(() => { window.dispatchEvent(new Event('pagehide')); }); cleanup(); };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  clearAllTextDrafts();
  mocks.getQuestions.mockResolvedValue([question('uno', 'Prima domanda'), question('due', 'Seconda domanda')]);
  mocks.getAnswers.mockResolvedValue([]);
  mocks.createQuestion.mockResolvedValue('nuova');
  mocks.createAnswer.mockResolvedValue('nuova');
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('a new question', () => {
  it('is not cut: a title too long is counted and not sent', async () => {
    await open();
    await click(itCore['forum.askQuestion']);
    write(TITLE_FIELD, 'x'.repeat(210));
    write(BODY_FIELD, BODY);
    expect(value(TITLE_FIELD)).toHaveLength(210);
    expect(document.querySelector('[data-text-limit="over"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: itCore['forum.submit'] })).toBeDisabled();
  });

  it('stays in its fields with a message when publishing fails, and the draft goes once it is published', async () => {
    mocks.createQuestion.mockRejectedValueOnce(new Error('permission-denied'));
    await open();
    await click(itCore['forum.askQuestion']);
    write(TITLE_FIELD, 'Quale modulo serve?');
    write(BODY_FIELD, BODY);
    await click(itCore['forum.submit']);
    expect(screen.getByRole('alert')).toHaveTextContent(itCore['forum.sendError']);
    expect([value(TITLE_FIELD), value(BODY_FIELD)]).toEqual(['Quale modulo serve?', BODY]);

    leave();
    await open();
    expect([value(TITLE_FIELD), value(BODY_FIELD)]).toEqual(['Quale modulo serve?', BODY]);
    expect(screen.getByText(itCore['textDraft.restored'])).toBeInTheDocument();
    await click(itCore['forum.submit']);
    expect(mocks.createQuestion).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Quale modulo serve?', body: BODY }));
    leave();
    await open();
    expect(screen.queryByLabelText(TITLE_FIELD)).toBeNull();
    await click(itCore['forum.askQuestion']);
    expect([value(TITLE_FIELD), value(BODY_FIELD)]).toEqual(['', '']);
  });

  it('does not wait forever offline: it says so and keeps the text', async () => {
    await open();
    await click(itCore['forum.askQuestion']);
    write(TITLE_FIELD, 'Quale modulo serve?');
    write(BODY_FIELD, BODY);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await click(itCore['forum.submit']);
    expect(mocks.createQuestion).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(itCore['forum.sendError']);
    expect(value(BODY_FIELD)).toBe(BODY);
  });

  it('closed with «Annulla» stays closed at the next visit, with its text inside', async () => {
    await open();
    await click(itCore['forum.askQuestion']);
    write(BODY_FIELD, BODY);
    await click(itCore['forum.cancel']);
    leave();
    await open();
    expect(screen.queryByLabelText(BODY_FIELD)).toBeNull();
    await click(itCore['forum.askQuestion']);
    expect(value(BODY_FIELD)).toBe(BODY);
  });
});

describe('an answer', () => {
  it('stays under its own question, through the list and a reload', async () => {
    await open();
    await openQuestion('Prima domanda');
    write(ANSWER_FIELD, BODY);
    await click(itCore['forum.backToList']);
    await openQuestion('Seconda domanda');
    expect(value(ANSWER_FIELD)).toBe('');
    leave();
    await open();
    await openQuestion('Prima domanda');
    expect(value(ANSWER_FIELD)).toBe(BODY);
  });

  it('stays in its field with a message when publishing fails', async () => {
    mocks.createAnswer.mockRejectedValueOnce(new Error('unavailable'));
    await open();
    await openQuestion('Prima domanda');
    write(ANSWER_FIELD, BODY);
    await click(itCore['forum.submitAnswer']);
    expect(screen.getByRole('alert')).toHaveTextContent(itCore['forum.sendError']);
    expect(value(ANSWER_FIELD)).toBe(BODY);
    await click(itCore['forum.submitAnswer']);
    await waitFor(() => expect(value(ANSWER_FIELD)).toBe(''));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('published but not read back is not called a failure: nobody is invited to send it twice', async () => {
    await open();
    await openQuestion('Prima domanda');
    write(ANSWER_FIELD, BODY);
    mocks.getAnswers.mockRejectedValueOnce(new Error('unavailable'));
    await click(itCore['forum.submitAnswer']);
    expect(mocks.createAnswer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(value(ANSWER_FIELD)).toBe('');
  });
});
