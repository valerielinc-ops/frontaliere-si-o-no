import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import itCore from '@/services/locales/it-core';
import itVita from '@/services/locales/it-vita';
import { forwardedApplicationHtml } from '@/functions/src/publisherApplicationsCore.js';

// Owner rule of 2027-01-01: the message of a candidate to a publisher survives an interrupted visit and a failed
// send, and arrives as it was written.
const mocks = vi.hoisted(() => ({ addDoc: vi.fn(), passed: true }));
vi.mock('@/services/i18n', async () => {
  const strings: Record<string, string> = { ...(await import('@/services/locales/it-core')).default, ...(await import('@/services/locales/it-vita')).default };
  return { useTranslation: () => ({ locale: 'it', t: (key: string) => strings[key] ?? key }), useLocale: () => ['it', () => {}], getLocale: () => 'it' };
});
vi.mock('@/services/authService', () => ({ useAuth: () => ({ user: null }), getAuthEmail: () => null, getUserDisplayName: () => '' }));
vi.mock('@/services/firebase', () => ({ getApp: async () => ({}) }));
vi.mock('firebase/firestore', () => ({ getFirestore: () => ({}), collection: () => ({}), addDoc: mocks.addDoc, serverTimestamp: () => 'now' }));
vi.mock('@/services/recaptchaService', () => ({ recaptchaService: { getTokenForApi: async () => 'token', verifyToken: async () => ({ passed: mocks.passed }) } }));
vi.mock('@/services/publisherAnalyticsService', () => ({ trackPublisherApplyClick: vi.fn() }));
vi.mock('@/services/errorReporter', () => ({ reportCaughtError: vi.fn() }));
vi.mock('@/services/analytics', () => ({ Analytics: { trackUIInteraction: vi.fn() } }));

import PublisherApplyForm from '@/components/community/PublisherApplyForm';

const words: Record<string, string> = { ...itCore, ...itVita };
const MESSAGE = 'Buongiorno,\nposso iniziare subito.';
const open = (jobId = 'job-test') => render(<PublisherApplyForm jobId={jobId} publisherUid="publisher-test" jobTitle="Posizione di prova" />);
const box = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(box(id), { target: { value } });
const leave = () => act(() => { window.dispatchEvent(new Event('pagehide')); });
const stored = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.getItem(localStorage.key(index)!)).join('\n');

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 }))); localStorage.clear(); mocks.passed = true; mocks.addDoc.mockReset().mockResolvedValue({ id: 'application-test' }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the message to the publisher', () => {
  it('comes back after an interrupted visit, on its own ad only, without the name or the address', () => {
    open();
    type('apply-name', 'Bruna Esempio');
    type('apply-email', 'bruna.esempio@example.test');
    type('apply-message', MESSAGE);
    leave();
    cleanup();
    expect(stored()).toContain('posso iniziare subito');
    expect(stored()).not.toMatch(/Bruna|bruna/);

    open('another-job');
    expect(box('apply-message').value).toBe('');
    cleanup();
    open();
    expect(box('apply-message').value).toBe(MESSAGE);
    expect(box('apply-name').value).toBe('');
    expect(screen.getByText(words['textDraft.restored'])).toBeTruthy();
  });

  it('is kept while the send fails and forgotten once it is sent', async () => {
    open();
    type('apply-name', 'Bruna Esempio');
    type('apply-email', 'bruna.esempio@azienda.example');
    type('apply-message', MESSAGE);
    fireEvent.click(screen.getByRole('checkbox'));
    leave();
    mocks.addDoc.mockRejectedValueOnce(new Error('unavailable'));
    fireEvent.click(screen.getByRole('button', { name: words['publisherApply.submit'] }));
    expect(await screen.findByText(words['publisherApply.error'])).toBeTruthy();
    expect(box('apply-message').value).toBe(MESSAGE);
    expect(stored()).toContain('posso iniziare subito');

    fireEvent.click(screen.getByRole('button', { name: words['publisherApply.submit'] }));
    expect(await screen.findByText(words['publisherApply.successTitle'])).toBeTruthy();
    expect(mocks.addDoc.mock.lastCall![1]).toMatchObject({ message: MESSAGE });
    leave();
    await waitFor(() => expect(stored()).not.toContain('posso iniziare subito'));
  });
});

describe('the e-mail the publisher reads', () => {
  const appData = { candidateName: 'Bruna <Esempio>', candidateEmail: 'bruna.esempio@example.test', message: 'Buongiorno,\r\nho 3 anni di esperienza.\n\n<script>x</script>', cvUrl: '' };

  it('keeps the line breaks of the message, and nothing of it becomes markup', () => {
    const html = forwardedApplicationHtml({ appData, jobTitle: 'Posizione di prova', cvLink: null });
    expect(html).toContain('Buongiorno,<br>ho 3 anni di esperienza.<br><br>&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('Bruna &lt;Esempio&gt;');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('CV:');
  });

  it('says that a CV was given when its link cannot be made, and links it when it can', () => {
    const withCv = { ...appData, cvUrl: 'cv-uploads/job-test/1-cv.odt' };
    expect(forwardedApplicationHtml({ appData: withCv, jobTitle: 'x', cvLink: null })).toContain('ha allegato un CV');
    const html = forwardedApplicationHtml({ appData: withCv, jobTitle: 'x', cvLink: 'https://storage.example/cv?a=1&b=2' });
    expect(html).toContain('href="https://storage.example/cv?a=1&amp;b=2"');
    expect(html).not.toContain('ha allegato un CV');
  });
});
