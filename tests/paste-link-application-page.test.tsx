// @vitest-environment jsdom
/**
 * «Incolla link»: the link pasted before signing in is kept in sessionStorage until its preview has an answer,
 * and the check restarts by itself once the candidate is signed in (also after a redirect, i.e. a new mount).
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const { previewMock, checkoutMock, trackMock } = vi.hoisted(() => ({ previewMock: vi.fn(), checkoutMock: vi.fn(), trackMock: vi.fn() }));

vi.mock('@/services/firebase', () => ({ fetchAndActivate: async () => false, getPublicConfigValue: vi.fn(async () => 'on') }));
vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ locale: 'it', t: (key: string, params?: { price?: string }) => (params?.price ? `${key} ${params.price}` : key) }),
  useLocale: () => ['it', () => {}],
}));
vi.mock('@/services/lazyRetry', () => ({ lazyRetry: (load: () => Promise<any>) => React.lazy(load) }));
vi.mock('@/services/externalPostingPreview', () => ({ previewExternalPosting: previewMock }));
vi.mock('@/services/assistedApplicationCheckout', () => ({
  createAssistedApplicationCheckout: checkoutMock,
  getAssistedApplicationCheckoutErrorCode: (error: { code?: string } | null) => error?.code || 'unknown',
  isAssistedPaymentStartedResponse: () => false,
}));
vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 399,
  trackAssistedApplicationEvent: trackMock,
}));
vi.mock('@/components/community/preloadSumUpPaymentWidget', () => ({ preloadSumUpPaymentWidget: vi.fn() }));
vi.mock('@/components/community/AssistedApplicationLegalLinks', () => ({ AssistedApplicationLegalLinks: () => null }));
vi.mock('@/components/community/AssistedApplicationCardPanel', () => ({ default: (props: any) => <div data-testid="card-panel" data-checkout={props.checkoutId || ''} data-amount={props.amountCents ?? ''} /> }));
vi.mock('@/components/community/AssistedApplicationUpload', () => ({ default: () => <div data-testid="upload" /> }));

import { getPublicConfigValue } from '@/services/firebase';
import { PASTE_LINK_EXPLAINER_VIDEOS } from '@/services/pasteLinkExplainerVideo';
import PasteLinkApplicationPage from '@/components/community/PasteLinkApplicationPage';
import { clearPendingPasteLink, readPendingPasteLink, savePendingPasteLink } from '@/services/pasteLinkApplication';

const LINK = 'https://jobs.example.ch/addetto';
const pageSource = readFileSync(resolve(process.cwd(), 'components/community/PasteLinkApplicationPage.tsx'), 'utf8');
const user = { uid: 'user-42', getIdToken: async () => 'token', isAnonymous: false };
const accepted = {
  status: 'accepted',
  posting: { source: 'external', jobId: 'ext-0123456789abcdef01234567', jobUrl: LINK, title: 'Addetto logistica', company: 'Esempio Logistica SA', location: 'Mendrisio', state: 'open', host: 'jobs.example.ch' },
};

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

beforeEach(() => {
  sessionStorage.clear();
  previewMock.mockReset();
  trackMock.mockClear();
  checkoutMock.mockReset();
  checkoutMock.mockResolvedValue({ ok: true, paymentProvider: 'sumup', checkoutId: 'checkout-1', orderId: 'order-1' });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('PasteLinkApplicationPage: the link form and explainer', () => {
  it('waits for its switch in the column of the page, one screen tall', async () => {
    vi.mocked(getPublicConfigValue).mockImplementationOnce(() => new Promise<string>(() => {}));
    render(<PasteLinkApplicationPage />);
    const waiting = screen.getByRole('status');
    expect(waiting.getAttribute('aria-busy')).toBe('true');
    expect(waiting.classList).toContain('max-w-[1120px]');
    expect(waiting.classList).toContain('min-h-dvh');
  });

  it('omits the badge and video when there is no video in the current language', async () => {
    const italianVideo = PASTE_LINK_EXPLAINER_VIDEOS.it;
    delete PASTE_LINK_EXPLAINER_VIDEOS.it;
    try {
      const { container } = render(<PasteLinkApplicationPage />);
      await screen.findByTestId('paste-link-input');
      expect(screen.queryByText('jobBoard.pasteLink.badge')).toBeNull();
      expect(container.querySelector('figure')).toBeNull();
    } finally {
      if (italianVideo) PASTE_LINK_EXPLAINER_VIDEOS.it = italianVideo;
    }
  });

  it('focuses the field and explains what to paste when the check is submitted empty', async () => {
    render(<PasteLinkApplicationPage authUser={user} />);
    const input = await screen.findByTestId('paste-link-input');
    const check = screen.getByTestId('paste-link-check') as HTMLButtonElement;
    expect(check.disabled).toBe(false);
    fireEvent.click(check);
    expect(document.activeElement).toBe(input);
    expect(screen.getByTestId('paste-link-message').textContent).toBe('jobBoard.pasteLink.emptyLink');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(previewMock).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: LINK } });
    expect(screen.queryByTestId('paste-link-message')).toBeNull();
  });

  it('renders a localized video with a poster, native controls and captions', async () => {
    const published = PASTE_LINK_EXPLAINER_VIDEOS.it;
    if (!published) throw new Error('Missing Italian explainer in the published video map');
    const italianVideo = { ...published, priceEurCents: 399 };
    PASTE_LINK_EXPLAINER_VIDEOS.it = italianVideo;
    onTestFinished(() => { PASTE_LINK_EXPLAINER_VIDEOS.it = published; });
    const { container } = render(<PasteLinkApplicationPage />);
    await screen.findByTestId('paste-link-input');

    const video = container.querySelector('video')!;
    expect(video.getAttribute('src')).toBe(italianVideo.src);
    expect(video.getAttribute('poster')).toBe(italianVideo.poster);
    expect(video.crossOrigin).toBe('anonymous');
    expect(video.preload).toBe('none');
    expect(video.playsInline).toBe(true);
    expect(video.controls).toBe(true);
    const captions = video.querySelector('track');
    expect(captions?.getAttribute('kind')).toBe('captions');
    expect(captions?.getAttribute('src')).toBe(italianVideo.captions);
    expect(captions?.getAttribute('srclang')).toBe('it');
    expect(screen.getByRole('button', { name: 'jobBoard.pasteLink.playVideo' })).toBeTruthy();
  });
});

describe('PasteLinkApplicationPage: the price on screen', () => {
  const amountOf = (text: string | null) => (text || '').replace(/\s/g, ' ');

  it('hides an explainer whose narration says another price', async () => {
    const published = PASTE_LINK_EXPLAINER_VIDEOS.it!;
    PASTE_LINK_EXPLAINER_VIDEOS.it = { ...published, priceEurCents: 299 };
    onTestFinished(() => { PASTE_LINK_EXPLAINER_VIDEOS.it = published; });
    const { container } = render(<PasteLinkApplicationPage />);
    await screen.findByTestId('paste-link-input');
    expect(container.querySelector('video')).toBeNull();
    expect(amountOf(container.textContent)).toContain('jobBoard.pasteLink.currentPrice 3,99 €');
  });

  it.each([
    ['the amount the server answered', { amountCents: 299 }, 299, '2,99 €'],
    ['today’s price when an older server names none', {}, 399, '3,99 €'],
  ])('shows %s on the open order, and measures it', async (_label, answer, cents, shown) => {
    previewMock.mockResolvedValue(accepted);
    checkoutMock.mockResolvedValue({ ok: true, paymentProvider: 'sumup', checkoutId: 'checkout-1', orderId: 'order-1', ...answer });
    savePendingPasteLink(LINK);
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect((await screen.findByTestId('card-panel')).getAttribute('data-amount')).toBe(String(cents));
    expect(amountOf(screen.getByTestId('paste-link-today').textContent)).toContain(shown);
    expect(trackMock).toHaveBeenCalledWith('checkout_started', expect.objectContaining({ price_eur_cents: cents }));
  });
});

describe('PasteLinkApplicationPage: backend-confirmed order measurement', () => {
  it('does not count the widget success callback before the order page reads the backend state', () => {
    const start = pageSource.indexOf('const handlePaymentResponse = useCallback(');
    const end = pageSource.indexOf('// The order is paid:', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const response = pageSource.slice(start, end);
    expect(response).toContain("if (type === 'success') {");
    expect(response).toContain('window.location.assign(returnUrl.toString());');
    expect(response).not.toContain("trackAssistedApplicationEvent('assisted_application_order_confirmed'");
  });
});

describe('PasteLinkApplicationPage: the link survives the sign-in', () => {
  it('offers sign-in before the field and retains a link already entered', async () => {
    const onRequireAuth = vi.fn();
    render(<PasteLinkApplicationPage onRequireAuth={onRequireAuth} />);
    const input = await screen.findByTestId('paste-link-input');
    const signIn = screen.getByRole('button', { name: 'jobBoard.pasteLink.signInCta' });
    expect(signIn.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(input, { target: { value: LINK } });
    fireEvent.click(signIn);
    expect(onRequireAuth).toHaveBeenCalledOnce();
    expect(readPendingPasteLink()).toBe(LINK);
  });

  it('keeps the link, asks to sign in, and checks by itself once signed in', async () => {
    previewMock.mockResolvedValue(accepted);
    const onRequireAuth = vi.fn();
    const view = render(<PasteLinkApplicationPage authUser={null} onRequireAuth={onRequireAuth} />);
    await settle();
    fireEvent.change(await screen.findByTestId('paste-link-input'), { target: { value: LINK } });
    fireEvent.click(screen.getByTestId('paste-link-check'));
    await settle();
    expect(screen.getByTestId('paste-link-sign-in')).toBeTruthy();
    expect(previewMock).not.toHaveBeenCalled();
    expect(readPendingPasteLink()).toBe(LINK);

    view.rerender(<PasteLinkApplicationPage authUser={user} onRequireAuth={onRequireAuth} />);
    await settle();
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(previewMock).toHaveBeenCalledWith(LINK, user);
    expect(screen.getByTestId('paste-link-title').textContent).toBe('Addetto logistica');
    expect(readPendingPasteLink()).toBe('');
    view.rerender(<PasteLinkApplicationPage authUser={{ ...user }} onRequireAuth={onRequireAuth} />);
    await settle();
    expect(previewMock).toHaveBeenCalledTimes(1);
  });

  it('restarts after a redirect: a new mount with the link kept and the account already signed in', async () => {
    previewMock.mockResolvedValue(accepted);
    savePendingPasteLink(LINK);
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(previewMock).toHaveBeenCalledWith(LINK, user);
    expect(screen.getByTestId('paste-link-title').textContent).toBe('Addetto logistica');
  });

  it('does nothing without a link kept, and forgets the link once the preview is answered with a refusal', async () => {
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect(previewMock).not.toHaveBeenCalled();
    cleanup();

    previewMock.mockResolvedValue({ status: 'rejected', reason: 'closed' });
    savePendingPasteLink(LINK);
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('paste-link-message').textContent).toBe('jobBoard.pasteLink.reason.closed');
    expect(readPendingPasteLink()).toBe('');
  });

  it('keeps the link when the server still asks for a sign-in, and an anonymous visitor is not signed in', async () => {
    previewMock.mockResolvedValue({ status: 'error', code: 'sign_in_required' });
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    fireEvent.change(screen.getByTestId('paste-link-input'), { target: { value: LINK } });
    fireEvent.click(screen.getByTestId('paste-link-check'));
    await settle();
    expect(readPendingPasteLink()).toBe(LINK);
    expect(screen.getByTestId('paste-link-sign-in')).toBeTruthy();
    cleanup();

    previewMock.mockClear();
    render(<PasteLinkApplicationPage authUser={{ ...user, isAnonymous: true }} />);
    await settle();
    expect(previewMock).not.toHaveBeenCalled();
    clearPendingPasteLink();
  });

  it('takes the payment away, and points to the open ads, when the posting closed after its preview', async () => {
    previewMock.mockResolvedValue(accepted);
    checkoutMock.mockRejectedValue(Object.assign(new Error('job_unavailable'), { code: 'job_unavailable', status: 409 }));
    savePendingPasteLink(LINK);
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect(screen.getByTestId('paste-link-message').textContent).toContain('jobBoard.assisted.paymentJobUnavailable');
    expect(screen.getByTestId('assisted-posting-closed-link').getAttribute('href')).toBe('/cerca-lavoro-ticino/');
    expect(screen.queryByTestId('card-panel')).toBeNull();
    expect(checkoutMock).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith('checkout_failed', expect.objectContaining({ reason: 'job_unavailable' }));
  });

  it('draws no empty spacer under the fixed bar', async () => {
    previewMock.mockResolvedValue(accepted);
    savePendingPasteLink(LINK);
    const view = render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect(screen.getByTestId('paste-link-actions')).toBeTruthy();
    expect(view.container.querySelector('.h-8[aria-hidden="true"]')).toBeNull();
  });

  const postingFor = (id: string, title: string, url: string) => ({
    status: 'accepted',
    posting: { source: 'external', jobId: id, jobUrl: url, title, company: 'Esempio Logistica SA', location: 'Mendrisio', state: 'open', host: 'jobs.example.ch' },
  });
  const LINK_B = 'https://jobs.example.ch/magazziniere';
  const A = postingFor('ext-aaaaaaaaaaaaaaaaaaaaaaaa', 'Addetto logistica', LINK);
  const B = postingFor('ext-bbbbbbbbbbbbbbbbbbbbbbbb', 'Magazziniere', LINK_B);

  it('closes the field and the check button once a preview is accepted: one primary button is left', async () => {
    previewMock.mockResolvedValue(A);
    savePendingPasteLink(LINK);
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect(screen.getByTestId('paste-link-result')).toBeTruthy();
    expect(screen.queryByTestId('paste-link-input')).toBeNull();
    expect(screen.queryByTestId('paste-link-check')).toBeNull();
    expect(screen.getByTestId('paste-link-change')).toBeTruthy();
    expect(screen.getByTestId('card-panel').getAttribute('data-checkout')).toBe('checkout-1');
    expect(screen.getByTestId('card-panel').closest('[data-bottom-overlay]')).toBe(screen.getByTestId('paste-link-page'));
    expect(screen.getByTestId('paste-link-actions').classList.contains('paste-link-sticky-action')).toBe(true);
  });

  it('«Cambia link» reopens the field with the old link selected and focused, and drops everything payable; the next preview is what is paid', async () => {
    previewMock.mockResolvedValueOnce(A).mockResolvedValueOnce(B);
    savePendingPasteLink(LINK);
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect(checkoutMock).toHaveBeenCalledTimes(1);
    expect(checkoutMock.mock.calls[0][0]).toMatchObject({ jobId: 'ext-aaaaaaaaaaaaaaaaaaaaaaaa', checkoutInitiation: 'explicit' });
    expect(trackMock).toHaveBeenCalledWith('checkout_started', expect.objectContaining({ details: 'tap' }));

    fireEvent.click(screen.getByTestId('paste-link-change'));
    await settle();
    const input = screen.getByTestId('paste-link-input') as HTMLInputElement;
    expect(input.value).toBe(LINK);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(LINK.length);
    expect(screen.queryByTestId('paste-link-result')).toBeNull();
    expect(screen.queryByTestId('card-panel')).toBeNull();
    expect(screen.queryByTestId('paste-link-actions')).toBeNull();

    fireEvent.change(input, { target: { value: LINK_B } });
    fireEvent.click(screen.getByTestId('paste-link-check'));
    await settle();
    expect(previewMock).toHaveBeenLastCalledWith(LINK_B, user);
    expect(screen.getByTestId('paste-link-title').textContent).toBe('Magazziniere');
    expect(checkoutMock).toHaveBeenCalledTimes(2);
    expect(checkoutMock.mock.calls[1][0]).toMatchObject({ jobId: 'ext-bbbbbbbbbbbbbbbbbbbbbbbb', jobUrl: LINK_B, jobTitle: 'Magazziniere' });
  });

  it('drops a late preview answer for a link that is no longer the one in the field', async () => {
    let resolveA: (value: unknown) => void = () => {};
    previewMock.mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; })).mockResolvedValueOnce(B);
    render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    const input = screen.getByTestId('paste-link-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: LINK } });
    fireEvent.click(screen.getByTestId('paste-link-check'));
    await settle();
    fireEvent.change(input, { target: { value: LINK_B } });
    await act(async () => { resolveA(A); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByTestId('paste-link-result')).toBeNull();
    expect(checkoutMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('paste-link-check'));
    await settle();
    expect(screen.getByTestId('paste-link-title').textContent).toBe('Magazziniere');
    expect(checkoutMock).toHaveBeenCalledTimes(1);
    expect(checkoutMock.mock.calls[0][0]).toMatchObject({ jobId: 'ext-bbbbbbbbbbbbbbbbbbbbbbbb' });
  });
});
