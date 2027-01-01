import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import itVita from '@/services/locales/it-vita';
import itCore from '@/services/locales/it-core';
import { MAX_ANSWER_CHARS } from '@/functions/src/lib/answerRules.js';
import { MAX_RESIDENCE_LENGTH } from '@/services/residenceLocalities';

// Owner rule of 2027-01-01: what a person writes in the profile is neither cut nor lost, and the page never says
// «saved» for something that is not.
const mocks = vi.hoisted(() => ({
  user: { uid: 'persona-di-prova', email: 'bruna.esempio@example.test' },
  save: vi.fn(), editAnswer: vi.fn(), loadCv: vi.fn(),
}));
vi.mock('@/services/i18n', async (original) => {
  const strings: Record<string, string> = { ...(await import('@/services/locales/it-core')).default, ...(await import('@/services/locales/it-vita')).default };
  const t = (key: string, values?: Record<string, string | number>) => Object.entries(values || {})
    .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), strings[key] ?? key);
  return { ...await original<typeof import('@/services/i18n')>(), useLocale: () => ['it', () => {}], useTranslation: () => ({ locale: 'it', t }) };
});
vi.mock('@/services/authService', () => ({
  useAuth: () => ({ user: mocks.user, loading: false, signIn: vi.fn() }),
  renderGoogleButtonWithReadiness: vi.fn(async () => true), renderGoogleButton: vi.fn(), promptOneTap: vi.fn(async () => {}), cancelOneTap: vi.fn(),
  eagerAuth: vi.fn(), consumeFacebookProfilePrefill: vi.fn(() => null), getUserDisplayName: () => 'Bruna Esempio', getUserPhotoURL: () => null,
  getAuthEmail: () => mocks.user.email, getLinkedProviders: () => [], isLinkedInSignInAvailable: vi.fn(async () => false),
  signInWithLinkedIn: vi.fn(), signInWithFacebook: vi.fn(), reAuthFacebook: vi.fn(), deleteCurrentUser: vi.fn(),
}));
vi.mock('@/services/firebase', async (original) => ({ ...await original<typeof import('@/services/firebase')>(), getApp: async () => { throw new Error('offline'); }, initFirestore: async () => null }));
vi.mock('@/services/profileFirestore', async (original) => ({
  ...await original<typeof import('@/services/profileFirestore')>(),
  loadUserCvProfile: mocks.loadCv, loadUserProfile: async () => null,
  loadUserProfileWithStatus: async () => ({ success: true, exists: false, profile: null }), saveUserProfile: mocks.save,
}));
vi.mock('@/services/candidateJobProfile', async (original) => ({
  ...await original<typeof import('@/services/candidateJobProfile')>(), editCandidateProfileAnswer: mocks.editAnswer,
}));

import UserProfile from '@/components/pages/UserProfile';

const QUESTION = 'Perché ti interessa questo settore?';
const words = { ...itCore, ...itVita } as Record<string, string>;
const type = (field: Element, value: string) => fireEvent.change(field, { target: { value } });
const town = () => screen.getByLabelText(words['profile.applicationResidence']) as HTMLInputElement;
const open = async () => {
  await act(async () => { render(<UserProfile />); });
  await waitFor(() => expect(town()).toBeTruthy());
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
  mocks.save.mockReset().mockResolvedValue(true);
  mocks.editAnswer.mockReset().mockResolvedValue(undefined);
  mocks.loadCv.mockReset().mockResolvedValue({
    userId: mocks.user.uid, status: 'ready', cvDocument: { fileName: 'cv.pdf', sourceType: 'assisted_application' },
    confirmedProfileAnswers: { motivo: { question: { question: QUESTION, type: 'text' }, answer: 'Mi piace.', updateStatus: 'confirmed', provenance: { confirmedAt: Date.now() } } },
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the personal details', () => {
  it('say when they are not saved, and are saved again with one tap', async () => {
    await open();
    mocks.save.mockResolvedValue(false);
    type(town(), 'Porlezza');
    const retry = await screen.findByRole('button', { name: words['upload.retry'] }, { timeout: 5_000 });
    expect(screen.getByText(words['profile.saveFailed'])).toBeTruthy();
    expect(screen.queryByText(words['profile.saved'])).toBeNull();
    expect(town().value).toBe('Porlezza');
    mocks.save.mockResolvedValue(true);
    fireEvent.click(retry);
    await screen.findByText(words['profile.saved'], {}, { timeout: 5_000 });
    expect(mocks.save.mock.lastCall![1]).toMatchObject({ residenceLocation: 'Porlezza' });
    expect(screen.queryByText(words['profile.saveFailed'])).toBeNull();
  });

  it('keep a residence over the limit on the page, say it is not saved and save the rest', async () => {
    await open();
    const long = 'x'.repeat(MAX_RESIDENCE_LENGTH + 1);
    type(town(), long);
    expect(screen.getByText(words['profile.residenceNotSaved'])).toBeTruthy();
    expect(town().value).toBe(long);
    await waitFor(() => expect(mocks.save).toHaveBeenCalled(), { timeout: 5_000 });
    const saved = mocks.save.mock.lastCall![1];
    expect(saved).toHaveProperty('municipality');
    expect(saved).not.toHaveProperty('residenceLocation');
    expect(saved).not.toHaveProperty('residenceCountry');
  });
});

describe('an answer kept from an earlier application', () => {
  it('is not sent over the limit: the page counts, says why and keeps the text', async () => {
    await open();
    const question = await screen.findByText(QUESTION, { selector: 'p' });
    fireEvent.click(screen.getByText(words['profile.cv.import.answerEdit']));
    const field = screen.getByRole('textbox', { name: new RegExp(QUESTION.replace('?', '\\?')) }) as HTMLInputElement;
    expect(question && field.hasAttribute('maxlength')).toBe(false);
    const long = 'x'.repeat(MAX_ANSWER_CHARS + 20);
    type(field, long);
    expect(document.querySelector('[data-text-limit="over"]')?.textContent).toContain('20 ');
    fireEvent.submit(field.closest('form')!);
    const problem = await screen.findByText('La risposta è troppo lunga.');
    expect(problem).toHaveAttribute('role', 'alert');
    expect(field.value).toBe(long);
    expect(mocks.editAnswer).not.toHaveBeenCalled();

    type(field, 'Mi piace il lavoro di squadra.');
    expect(screen.queryByText('La risposta è troppo lunga.')).toBeNull();
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(mocks.editAnswer).toHaveBeenCalledWith(mocks.user.uid, 'motivo', 'edit', 'Mi piace il lavoro di squadra.'));
  });
});
