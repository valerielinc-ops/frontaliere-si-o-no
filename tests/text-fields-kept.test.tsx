/** What a person writes in the site's forms is neither cut nor lost: reload, failed sending, limits, rewriting. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import itCore from '@/services/locales/it-core';
import { clearAllTextDrafts } from '@/services/textDrafts';

const mocks = vi.hoisted(() => ({
  addDoc: vi.fn(), updateDoc: vi.fn(), getDoc: vi.fn(), editCv: vi.fn(),
  recaptcha: { getTokenForApi: async () => 'token', verifyToken: async () => ({ passed: true, score: 1 }), executeRecaptcha: async () => 'token' },
}));
vi.mock('@/services/i18n', () => ({
  getLocale: () => 'it', useLocale: () => ['it'],
  useTranslation: () => ({ locale: 'it', t: (key: string, params?: Record<string, string>) => Object.entries(params || {})
    .reduce((text, [name, value]) => text.replace(`{${name}}`, value), (itCore as Record<string, string>)[key] || key) }),
}));
vi.mock('firebase/firestore', () => ({
  getFirestore: () => ({}), collection: () => ({}), doc: () => ({}), serverTimestamp: () => 0,
  addDoc: mocks.addDoc, updateDoc: mocks.updateDoc, getDoc: mocks.getDoc,
}));
vi.mock('@/services/recaptchaService', () => ({ recaptchaService: mocks.recaptcha, default: mocks.recaptcha }));
vi.mock('@/services/candidateJobProfile', () => ({ editCandidateCvData: mocks.editCv }));

import ContactPage from '@/components/pages/ContactPage';
import ConsultingPage from '@/components/pages/ConsultingPage';
import { FeedbackSection } from '@/components/community/FeedbackSection';
import CandidateCvDataEditor from '@/components/community/CandidateCvDataEditor';
import SpontaneousApplicationCard from '@/components/community/SpontaneousApplicationCard';
import { AssistedApplicationCandidateFacts, candidateFactsComplete, cleanCandidateFacts } from '@/components/community/AssistedApplicationCandidateFacts';

const MESSAGE = 'Non riesco ad allegare il certificato richiesto per il lavoro.';
const write = (field: Element, value: string) => fireEvent.change(field, { target: { value } });
const field = <T extends HTMLElement = HTMLTextAreaElement>(id: string) => document.getElementById(id) as unknown as T & { value: string };
/** As iOS does before it drops the page. */
const leave = () => { act(() => { window.dispatchEvent(new Event('pagehide')); }); cleanup(); };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  clearAllTextDrafts();
  mocks.addDoc.mockResolvedValue({ id: 'x' });
  mocks.editCv.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState({}, '', '/'); });

describe('contact page', () => {
  const fill = () => {
    write(field('contact-name'), 'Bruna Esempio');
    write(field('contact-email'), 'bruna.esempio@gmail.com');
    write(field('contact-topic'), 'contact.topic.bug');
    write(field('contact-message'), MESSAGE);
  };
  const submit = () => act(async () => { fireEvent.submit(field('contact-message').closest('form')!); });

  it('gives the message back after a reload, without keeping name and address', () => {
    render(<ContactPage />);
    fill();
    leave();
    expect(Object.values({ ...localStorage }).join(' ')).not.toContain('bruna.esempio');
    render(<ContactPage />);
    expect(field('contact-message').value).toBe(MESSAGE);
    expect(field('contact-topic').value).toBe('contact.topic.bug');
    expect(field('contact-email').value).toBe('');
    expect(screen.getByText(itCore['textDraft.restored'])).toBeInTheDocument();
  });

  it('keeps the message in the field when the sending fails, and forgets the draft once it is sent', async () => {
    mocks.addDoc.mockRejectedValueOnce(new Error('offline'));
    render(<ContactPage />);
    fill();
    await submit();
    await waitFor(() => expect(mocks.addDoc).toHaveBeenCalledTimes(1));
    expect(field('contact-message').value).toBe(MESSAGE);
    await submit();
    await waitFor(() => expect(mocks.addDoc).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(field('contact-message')).toBeNull());
    leave();
    render(<ContactPage />);
    expect(field('contact-message').value).toBe('');
  });
});

describe('paid consultation form', () => {
  it('gives the description back after a reload, for the same session only', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ status: 'paid', detailsSubmitted: false, tier: 'base' }) });
    const open = async (session: string) => {
      window.history.replaceState({}, '', `/consulenza/?session_id=${session}`);
      render(<ConsultingPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
      return document.querySelector('textarea')!;
    };
    write(await open('cs_test_uno'), MESSAGE);
    leave();
    expect((await open('cs_test_due')).value).toBe('');
    leave();
    expect((await open('cs_test_uno')).value).toBe(MESSAGE);
  });
});

describe('feedback form', () => {
  it('lets the person go back to their own words after the rewriting', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () => (String(url).includes('geminiGenerate') ? { ok: true, text: 'Testo riscritto' } : []) })));
    await act(async () => { render(<FeedbackSection />); });
    write(field('feedback-details'), MESSAGE);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /AI Help/ })); });
    await waitFor(() => expect(field('feedback-details').value).toBe('Testo riscritto'));
    fireEvent.click(screen.getByRole('button', { name: itCore['feedback.undoRewrite'] }));
    expect(field('feedback-details').value).toBe(MESSAGE);
    leave();
    await act(async () => { render(<FeedbackSection />); });
    expect(field('feedback-details').value).toBe(MESSAGE);
  });
});

describe('data read from the CV', () => {
  const record = { userId: 'utente', profile: { headline: 'Infermiera', skills: ['Triage', 'Medicazioni'] } } as any;

  it('says that a value is too long instead of cutting it', () => {
    render(<CandidateCvDataEditor record={record} onChange={async () => {}} />);
    fireEvent.click(screen.getAllByText(itCore['profile.cv.import.answerEdit'])[0]);
    write(screen.getByRole('textbox', { hidden: true }), 'x'.repeat(401));
    expect((screen.getByRole('textbox', { hidden: true }) as HTMLTextAreaElement).value).toHaveLength(401);
    expect(document.querySelector('[data-text-limit="over"]')).not.toBeNull();
    expect(screen.getByText(itCore['profile.cv.import.answerConfirm']).closest('button')).toBeDisabled();
  });

  it('keeps the text being written when another value is deleted', async () => {
    render(<CandidateCvDataEditor record={record} onChange={async () => {}} />);
    fireEvent.click(screen.getAllByText(itCore['profile.cv.import.answerEdit'])[0]);
    write(screen.getByRole('textbox', { hidden: true }), 'Infermiera di pronto soccorso');
    await act(async () => { fireEvent.click(screen.getByText(itCore['profile.cv.import.answerDelete'])); });
    expect(mocks.editCv).toHaveBeenCalledWith('utente', 'delete', 'skills', undefined);
    expect((screen.getByRole('textbox', { hidden: true }) as HTMLTextAreaElement).value).toBe('Infermiera di pronto soccorso');
  });
});

describe('spontaneous application', () => {
  const channel = { id: 'canale', company: 'Azienda Esempio', url: 'https://example.test/', kind: 'form' } as any;
  const open = () => {
    const onApply = vi.fn();
    render(<SpontaneousApplicationCard channel={channel} offerAvailable onApply={onApply} startOpen />);
    const [role, area] = screen.getAllByRole('textbox');
    return { onApply, role, area, submit: () => fireEvent.submit(role.closest('form')!) };
  };

  it('does not drop an area it cannot use without a word', () => {
    const { onApply, role, area, submit } = open();
    write(role, 'Infermiera');
    write(area, 'https://example.test/reparto');
    submit();
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(itCore['jobBoard.spontaneous.areaInvalid']);
    write(area, 'Pronto soccorso');
    submit();
    expect(onApply).toHaveBeenCalledWith(channel, { desiredRole: 'Infermiera', desiredArea: 'Pronto soccorso' });
  });

  it('does not send a role cut at the limit', () => {
    const { onApply, role, submit } = open();
    write(role, 'Infermiera '.repeat(10));
    submit();
    expect(onApply).not.toHaveBeenCalled();
    expect(document.querySelector('[data-text-limit="over"]')).not.toBeNull();
  });
});

describe('statements of the candidate', () => {
  const facts = { workPermit: 'permit_g', passport: 'eu_efta', nationality: 'Italiana', criminalRecord: 'no', debtRecord: 'no' };

  it('are not complete with a text longer than what is stored, and nothing is cut', () => {
    const salary = 'tra 70 e 80 mila franchi, da discutere con la tredicesima';
    expect(candidateFactsComplete(facts)).toBe(true);
    expect(candidateFactsComplete({ ...facts, salaryExpectation: salary })).toBe(false);
    expect(cleanCandidateFacts({ ...facts, salaryExpectation: salary }).salaryExpectation).toBe(salary);
    render(<AssistedApplicationCandidateFacts value={{ ...facts, salaryExpectation: salary }} onChange={() => {}} locale="it" disabled={false} />);
    expect(document.querySelector('[data-text-limit="over"]')).not.toBeNull();
  });
});
