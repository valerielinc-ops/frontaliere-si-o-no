// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { lazy } from 'react';

const { config, track, checkout, preview } = vi.hoisted(() => ({
  config: vi.fn(async () => 'on'),
  track: vi.fn(),
  checkout: vi.fn(),
  preview: vi.fn(),
}));
vi.mock('@/services/firebase', () => ({ fetchAndActivate: async () => true, getPublicConfigValue: config }));
vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  useLocale: () => ['it', () => {}],
}));
vi.mock('@/services/lazyRetry', () => ({ lazyRetry: lazy }));
vi.mock('@/services/externalPostingPreview', () => ({ previewExternalPosting: preview }));
vi.mock('@/services/assistedApplicationCheckout', () => ({
  createAssistedApplicationCheckout: checkout,
  getAssistedApplicationCheckoutErrorCode: () => 'unknown',
  isAssistedPaymentStartedResponse: (type: string) => ['auth-screen', 'sent', 'success'].includes(type),
}));
vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 399,
  trackAssistedApplicationEvent: vi.fn(),
  trackAssistedApplicationExitQuestion: track,
}));
vi.mock('@/components/community/preloadSumUpPaymentWidget', () => ({ preloadSumUpPaymentWidget: vi.fn() }));
vi.mock('@/components/community/AssistedApplicationLegalLinks', () => ({ AssistedApplicationLegalLinks: () => null }));
vi.mock('@/components/community/AssistedApplicationCardPanel', () => ({
  default: ({ onClose, onSubmitStart, onResponse }: {
    onClose: () => void;
    onSubmitStart: () => void;
    onResponse: (type: string) => void;
  }) => <>
    <button type="button" onClick={onClose}>Close card form</button>
    <button type="button" onClick={onSubmitStart}>Submit card</button>
    <button type="button" onClick={() => onResponse('sent')}>Bank verification</button>
  </>,
}));
vi.mock('@/components/community/AssistedApplicationUpload', () => ({ default: () => <div>Paid order</div> }));

import PasteLinkApplicationPage from '@/components/community/PasteLinkApplicationPage';
import { savePendingPasteLink } from '@/services/pasteLinkApplication';

const LINK = 'https://jobs.example.ch/offerta/';
const title = 'jobBoard.assisted.exitQuestion.title';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  track.mockClear();
  preview.mockResolvedValue({
    status: 'accepted',
    posting: { source: 'external', jobId: 'ext-example', jobUrl: LINK, title: 'Addetto', company: 'Esempio', state: 'open' },
  });
  checkout.mockResolvedValue({ ok: true, paymentProvider: 'sumup', checkoutId: 'test-checkout', orderId: 'test-order' });
});
afterEach(cleanup);

async function renderPastePayment() {
  savePendingPasteLink(LINK);
  render(<PasteLinkApplicationPage authUser={{ getIdToken: async () => 'test-token' }} />);
  return screen.findByRole('button', { name: 'Close card form' });
}

describe('PasteLink exit question', () => {
  it.each(['Close card form', 'jobBoard.pasteLink.changeLink'])('opens after %s', async (label) => {
    await renderPastePayment();
    fireEvent.click(screen.getByRole('button', { name: label }));
    await screen.findByRole('region', { name: title });
    expect(track).toHaveBeenCalledExactlyOnceWith();
  });

  it('keeps a submitted payment out of the survey, even after the form closes', async () => {
    const close = await renderPastePayment();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit card' }));
      fireEvent.click(screen.getByRole('button', { name: 'Bank verification' }));
      fireEvent.click(close);
      fireEvent.click(screen.getByRole('button', { name: 'jobBoard.pasteLink.changeLink' }));
    });
    expect(screen.queryByRole('region', { name: title })).toBeNull();
    expect(track).not.toHaveBeenCalled();
  });

  it('omits the survey from the order return route', async () => {
    render(<PasteLinkApplicationPage locationSearch="?assisted_application_order_id=test-order" />);
    await screen.findByText('Paid order');
    expect(screen.queryByRole('region', { name: title })).toBeNull();
  });
});

// Execute the production dismiss callbacks without loading the whole board, data and ads.
const board = readFileSync('components/community/JobBoard.tsx', 'utf8');
const source = ts.createSourceFile('JobBoard.tsx', board, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function findCode(select: (node: ts.Node) => ts.Expression | undefined): string {
  const visit = (node: ts.Node): ts.Expression | undefined => select(node) || ts.forEachChild(node, visit);
  const code = visit(source);
  if (!code) throw new Error('Expected JobBoard dismiss handler');
  return code.getText(source);
}

function variable(name: string) {
  return findCode((node) => ts.isVariableDeclaration(node) && node.name.getText(source) === name ? node.initializer : undefined);
}

function offerHandler(component: string, name: string) {
  return findCode((node) => {
    if (!ts.isJsxSelfClosingElement(node) || node.tagName.getText(source) !== component) return;
    for (const prop of node.attributes.properties) {
      if (ts.isJsxAttribute(prop) && prop.name.getText(source) === name && prop.initializer && ts.isJsxExpression(prop.initializer)) {
        return prop.initializer.expression;
      }
    }
  });
}

function boardDismiss({
  locked = false,
  status = 'idle',
  departed = false,
  free = false,
  busy = false,
} = {}) {
  const deps = {
    useCallback: (callback: unknown) => callback,
    sumUpPaymentSubmissionLockRef: { current: locked },
    sumUpPaymentRecoveryStatusRef: { current: status },
    checkoutNavigationStartedRef: { current: departed },
    rewardedApplicationFreeChosen: free,
    sumUpPaymentBusy: busy,
    invalidateAssistedCheckout: vi.fn(() => !(locked && status !== 'idle')),
    setSumUpPaymentDismissed: vi.fn(),
    setSumUpPaymentBusy: vi.fn(),
    setAssistedApplicationJob: vi.fn(),
    setAssistedOfferSource: vi.fn(),
    setRewardedApplicationJob: vi.fn(),
    setExitQuestionRequested: vi.fn(),
  };
  const result = new Function(...Object.keys(deps), `
    const hasUnresolvedPayment = ${variable('hasUnresolvedPayment')};
    return {
      sheet: ${variable('closeSumUpPayment')},
      single: ${offerHandler('AssistedApplicationOffer', 'onClose')},
      rewarded: ${offerHandler('RewardedApplicationOffer', 'onDismiss')},
    };
  `)(...Object.values(deps));
  return { result, deps };
}

describe('JobBoard exits', () => {
  it.each(['sheet', 'single', 'rewarded'])('asks after closing the unpaid %s surface', (surface) => {
    const { result, deps } = boardDismiss();
    result[surface](true);
    expect(deps.invalidateAssistedCheckout).toHaveBeenCalledOnce();
    expect(deps.setExitQuestionRequested).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each([
    ['pending', { locked: true, status: 'pending' }],
    ['completed', { locked: true, status: 'idle', busy: true }],
    ['hosted checkout', { departed: true }],
    ['free', { free: true }],
  ] as const)('does not ask when the visitor already chose %s', (_state, options) => {
    const { result, deps } = boardDismiss(options);
    result.sheet();
    result.single();
    result.rewarded(true);
    expect(deps.setExitQuestionRequested).not.toHaveBeenCalled();
  });

  it('keeps the existing sheet recovery lock when closed while pending', () => {
    const { result, deps } = boardDismiss({ locked: true, status: 'pending' });
    result.sheet();
    expect(deps.setSumUpPaymentDismissed).toHaveBeenCalledExactlyOnceWith(true);
    expect(deps.setSumUpPaymentBusy).toHaveBeenCalledExactlyOnceWith(false);
    expect(deps.invalidateAssistedCheckout).not.toHaveBeenCalled();
  });

  it('never asks when the rewarded dismissal was outside the paid choice', () => {
    const { result, deps } = boardDismiss();
    result.rewarded();
    expect(deps.setRewardedApplicationJob).toHaveBeenCalledExactlyOnceWith(null);
    expect(deps.setExitQuestionRequested).not.toHaveBeenCalled();
  });
});
