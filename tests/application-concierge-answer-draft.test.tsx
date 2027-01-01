/** Answers to a proposal's questions: kept while they are written, never cut, not lost with the session. */
import type React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import translations from '../services/locales/it-core';
import { clearAllTextDrafts } from '../services/textDrafts';

const mocks = vi.hoisted(() => ({ fetchService: vi.fn(), interest: vi.fn(), save: vi.fn(), requireAuth: vi.fn() }));
vi.mock('@/services/i18n', () => ({
  getLocale: () => 'it', useLocale: () => ['it'],
  useTranslation: () => ({ t: (key: string) => translations[key] || key }),
}));
vi.mock('@/services/authService', () => ({ signInWithCustomAuthToken: vi.fn(), getAuthEmail: (user: any) => user?.email || null }));
vi.mock('@/services/profileFirestore', () => ({ loadEnrichmentProfileFields: vi.fn(async () => null) }));
vi.mock('@/services/applicationConciergeCheckout', () => ({ createApplicationConciergeCheckout: vi.fn() }));
vi.mock('@/services/analyticsProxy', () => ({ Analytics: { trackApplicationConciergeView: vi.fn() } }));
vi.mock('@/components/community/SumUpPaymentWidget', () => ({ default: () => null }));
vi.mock('@/components/community/ResidenceLocationInput', () => ({ default: () => null }));
vi.mock('@/components/community/AssistedApplicationLegalLinks', () => ({ AssistedApplicationLegalLinks: () => null }));
vi.mock('@/services/applicationConciergeService', async importOriginal => ({
  ...await importOriginal<typeof import('../services/applicationConciergeService')>(),
  fetchApplicationConciergeService: mocks.fetchService,
  submitApplicationConciergeProposalInterest: mocks.interest,
  saveApplicationConciergeProfile: mocks.save,
}));

import ApplicationConciergePortal from '../components/community/ApplicationConciergePortal';

const ANSWER = 'Ho gestito per quattro anni le applicazioni di un laboratorio.';
const service: any = {
  serviceId: 'service-test', serviceStatus: 'active', paymentStatus: 'paid', renewal: false,
  acceptedPositionsCount: 0, remainingPositions: 10, maxPositions: 10, hasCv: true, hasConsent: true, consentAccepted: true,
  applicantName: 'Bruna Esempio', applicantEmail: 'bruna@example.test', applicantLocation: 'Lugano',
  proposals: [{
    proposalId: 'proposal-test', jobId: 'job-test', jobUrl: 'https://example.test/job/', companyId: 'company-test', companyName: 'Azienda test',
    jobTitle: 'Posizione test', status: 'proposed', childApplicationId: null, eligibilityStatus: 'clarification_required',
    clarificationQuestions: [
      { id: 'experience', question: 'Hai esperienza nella gestione di applicazioni?', required: true },
      { id: 'health', question: 'Hai limitazioni di salute?', required: true },
    ],
  }],
};
const user = { uid: 'persona', email: 'bruna@example.test', getIdToken: async () => 'token' };

const portal = (authUser: unknown) => <ApplicationConciergePortal serviceId={service.serviceId} locationSearch="" authUser={authUser as any} onRequireAuth={mocks.requireAuth} />;
let rerender: (ui: React.ReactElement) => void;
const open = async () => {
  await act(async () => { ({ rerender } = render(portal(user))); });
  const title = await screen.findByRole('heading', { name: 'Posizione test' });
  return within(title.closest('article')!);
};
const fields = (card: ReturnType<typeof within>) => card.getAllByRole('textbox') as HTMLTextAreaElement[];
const write = (field: Element, value: string) => fireEvent.change(field, { target: { value } });
const submit = (card: ReturnType<typeof within>) => act(async () => { fireEvent.submit(fields(card)[0].closest('form')!); });
const leave = () => { act(() => { window.dispatchEvent(new Event('pagehide')); }); cleanup(); };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  clearAllTextDrafts();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
  mocks.fetchService.mockResolvedValue(service);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('answers to the questions of a proposal', () => {
  it('come back after a reload, except the sensitive ones, and go once they are saved', async () => {
    let card = await open();
    write(fields(card)[0], ANSWER);
    write(fields(card)[1], 'Nessuna limitazione');
    leave();
    expect(Object.values({ ...localStorage }).join(' ')).not.toContain('Nessuna limitazione');
    card = await open();
    expect(fields(card).map(field => field.value)).toEqual([ANSWER, '']);

    mocks.interest.mockResolvedValue(service);
    write(fields(card)[1], 'Nessuna limitazione');
    await submit(card);
    await waitFor(() => expect(mocks.interest).toHaveBeenCalledWith(user, 'service-test', 'proposal-test', [
      { questionId: 'experience', answer: ANSWER }, { questionId: 'health', answer: 'Nessuna limitazione' },
    ]));
    leave();
    expect(fields(await open()).map(field => field.value)).toEqual(['', '']);
  });

  it('stay in their fields when the saving fails or the session has ended', async () => {
    const card = await open();
    write(fields(card)[0], ANSWER);
    write(fields(card)[1], 'Nessuna');
    mocks.interest.mockRejectedValueOnce(new Error('offline'));
    await submit(card);
    expect(fields(card)[0].value).toBe(ANSWER);

    expect(document.querySelector('p[role="alert"]')?.textContent).toBeTruthy();

    // Signed out meanwhile: the page loads again and asks to sign in instead of doing nothing.
    await act(async () => { rerender(portal(null)); });
    const again = within((await screen.findByRole('heading', { name: 'Posizione test' })).closest('article')!);
    expect(fields(again)[0].value).toBe(ANSWER);
    write(fields(again)[1], 'Nessuna');
    await submit(again);
    expect(mocks.requireAuth).toHaveBeenCalled();
    expect(screen.getByText(translations['jobBoard.concierge.errors.auth_required'])).toBeInTheDocument();
    expect(mocks.interest).toHaveBeenCalledTimes(1);
    expect(fields(again)[0].value).toBe(ANSWER);
    leave();
    expect(fields(await open())[0].value).toBe(ANSWER);
  });

  it('are not sent over the limit, and the page says how many characters are too many', async () => {
    const card = await open();
    write(fields(card)[0], 'x'.repeat(520));
    write(fields(card)[1], 'Nessuna');
    expect(fields(card)[0].value).toHaveLength(520);
    expect(document.querySelector('[data-text-limit="over"]')).not.toBeNull();
    expect(card.getByRole('button', { name: translations['jobBoard.concierge.recordInterest'] })).toBeDisabled();
  });
});
