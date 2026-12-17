// @vitest-environment jsdom
/**
 * «Incolla link»: the link pasted before signing in is kept in sessionStorage until its preview has an answer,
 * and the check restarts by itself once the candidate is signed in (also after a redirect, i.e. a new mount).
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const { previewMock, checkoutMock } = vi.hoisted(() => ({ previewMock: vi.fn(), checkoutMock: vi.fn() }));

vi.mock('@/services/firebase', () => ({ getPublicConfigValue: vi.fn(async () => 'on') }));
vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  useLocale: () => ['it', () => {}],
}));
vi.mock('@/services/lazyRetry', () => ({ lazyRetry: (load: () => Promise<any>) => React.lazy(load) }));
vi.mock('@/services/externalPostingPreview', () => ({ previewExternalPosting: previewMock }));
vi.mock('@/services/assistedApplicationCheckout', () => ({
  createAssistedApplicationCheckout: checkoutMock,
  getAssistedApplicationCheckoutErrorCode: () => 'unknown',
  isAssistedPaymentStartedResponse: () => false,
}));
vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
  trackAssistedApplicationEvent: vi.fn(),
}));
vi.mock('@/components/community/preloadSumUpPaymentWidget', () => ({ preloadSumUpPaymentWidget: vi.fn() }));
vi.mock('@/components/community/AssistedApplicationLegalLinks', () => ({ AssistedApplicationLegalLinks: () => null }));
vi.mock('@/components/community/AssistedApplicationCardPanel', () => ({ default: () => <div data-testid="card-panel" /> }));
vi.mock('@/components/community/AssistedApplicationUpload', () => ({ default: () => <div data-testid="upload" /> }));

import PasteLinkApplicationPage from '@/components/community/PasteLinkApplicationPage';
import { clearPendingPasteLink, readPendingPasteLink, savePendingPasteLink } from '@/services/pasteLinkApplication';

const LINK = 'https://jobs.example.ch/addetto';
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
  checkoutMock.mockReset();
  checkoutMock.mockResolvedValue({ ok: true, paymentProvider: 'sumup', checkoutId: 'checkout-1', orderId: 'order-1' });
});
afterEach(() => cleanup());

describe('PasteLinkApplicationPage: the link survives the sign-in', () => {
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
    expect((screen.getByTestId('paste-link-input') as HTMLInputElement).value).toBe(LINK);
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

  it('draws no empty spacer under the fixed bar', async () => {
    previewMock.mockResolvedValue(accepted);
    savePendingPasteLink(LINK);
    const view = render(<PasteLinkApplicationPage authUser={user} />);
    await settle();
    expect(screen.getByTestId('paste-link-actions')).toBeTruthy();
    expect(view.container.querySelector('.h-8[aria-hidden="true"]')).toBeNull();
  });
});
