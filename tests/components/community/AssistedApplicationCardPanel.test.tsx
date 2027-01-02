// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => (values ? `${key}|${Object.values(values).join('|')}` : key),
  }),
}));

vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
  getAssistedApplicationSumUpResponseReason: (body: unknown) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return 'unknown';
    const response = body as { error_code?: unknown; message?: unknown };
    const errorCode = typeof response.error_code === 'string' ? response.error_code.trim().toUpperCase() : '';
    if (['CANCELLED', 'CANCELED', 'PAYMENT_CANCELLED', 'USER_CANCELLED'].includes(errorCode)) return 'payment_cancelled';
    const message = typeof response.message === 'string' ? response.message : '';
    if (/\bno payment method\b|\b(?:choose|select) (?:a )?payment method\b/i.test(message)) return 'no_payment_method';
    return 'unknown';
  },
}));

const firebaseMocks = vi.hoisted(() => ({ getConfigValue: vi.fn() }));
vi.mock('@/services/firebase', () => firebaseMocks);

import AssistedApplicationCardPanel from '@/components/community/AssistedApplicationCardPanel';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';
import { loadSumUpPaymentWidgetResources } from '@/services/sumUpPaymentWidgetResources';

type MountOptions = {
  id: string;
  checkoutId: string;
  amount: string;
  showFooter: boolean;
  showSubmitButton?: boolean;
  implicitCardConsent?: boolean;
  googlePay?: unknown;
  onResponse: (type: string, body: unknown) => void;
  onLoad?: () => void;
};

const submit = vi.fn();
const unmount = vi.fn();
const FIXED_SUMUP_FIELD_NAMES = ['cardDetails.number', 'cardDetails.expiry', 'cardDetails.cvc'] as const;
let maxConcurrentCardNumberFields = 0;

function createMockSumUpCard(options: MountOptions, submitAction = submit) {
  const container = document.getElementById(options.id);
  const fields = FIXED_SUMUP_FIELD_NAMES.map((name) => {
    const frame = document.createElement('iframe');
    frame.name = name;
    container?.appendChild(frame);
    return frame;
  });
  maxConcurrentCardNumberFields = Math.max(
    maxConcurrentCardNumberFields,
    document.querySelectorAll('iframe[name="cardDetails.number"]').length,
  );
  return {
    unmount: () => {
      fields.forEach((field) => field.remove());
      unmount();
    },
    submit: submitAction,
  };
}

const mount = vi.fn((options: MountOptions) => createMockSumUpCard(options));

function renderPanel(overrides: Partial<ComponentProps<typeof AssistedApplicationCardPanel>> = {}) {
  const props: ComponentProps<typeof AssistedApplicationCardPanel> = {
    option: 'now',
    checkoutId: 'checkout-now',
    locale: 'it',
    onResponse: vi.fn(),
    onError: vi.fn(),
    onClose: vi.fn(),
    onSubmitStart: vi.fn(),
    ...overrides,
  };
  const view = render(<AssistedApplicationCardPanel {...props} />);
  return { props, ...view };
}

// The widget loads the SDK and reads the Google Pay key before mounting: a few ticks of the event loop.
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

async function formOnScreen() {
  await settle();
  act(() => mount.mock.calls[mount.mock.calls.length - 1][0].onLoad?.());
}

beforeEach(() => {
  firebaseMocks.getConfigValue.mockResolvedValue('merchant-test');
  maxConcurrentCardNumberFields = 0;
  (window as unknown as { SumUpCard: { mount: typeof mount } }).SumUpCard = { mount };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  delete (window as unknown as { SumUpCard?: unknown }).SumUpCard;
});

describe('AssistedApplicationCardPanel', () => {
  it('draws its own pay button and hides SumUp\'s button and footer', async () => {
    renderPanel();
    await formOnScreen();

    expect(mount).toHaveBeenCalledWith(expect.objectContaining({
      checkoutId: 'checkout-now',
      amount: '2.99',
      showSubmitButton: false,
      showFooter: false,
    }));
    expect(mount.mock.calls[0][0]).not.toHaveProperty('implicitCardConsent');
    expect(screen.getByTestId('assisted-application-card-submit')).toHaveTextContent('jobBoard.assisted.card.payCta|2,99');
    expect(screen.getByText('jobBoard.assisted.card.payNote')).toBeInTheDocument();
  });

  it('waits for the form before the button works, then submits exactly once however many times it is pressed', async () => {
    const { props } = renderPanel();
    const button = screen.getByTestId('assisted-application-card-submit');
    expect(button).toBeDisabled();

    await formOnScreen();
    expect(button).toBeEnabled();
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(submit).toHaveBeenCalledTimes(1);
    expect(props.onSubmitStart).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('lets the card be corrected after SumUp reports invalid data, and says what to check', async () => {
    renderPanel();
    await formOnScreen();
    await act(async () => {
      fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
      await Promise.resolve();
    });

    act(() => mount.mock.calls[0][0].onResponse('invalid', {}));

    expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.card.errorInvalidPay');
    expect(screen.getByTestId('assisted-application-card-submit')).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
      await Promise.resolve();
    });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('assisted-application-card-error')).toBeNull();
  });

  it('reuses one acknowledged marker after a native invalid only in the same mounted panel context', async () => {
    const onSubmitStart = vi.fn(async () => true);
    const { props, rerender } = renderPanel({ onSubmitStart });
    await formOnScreen();
    const button = screen.getByTestId('assisted-application-card-submit');
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(submit).toHaveBeenCalledTimes(1);

    act(() => mount.mock.calls[0][0].onResponse('invalid', {}));
    expect(props.onResponse).toHaveBeenCalledWith('invalid', {}, expect.objectContaining({
      option: 'now', checkoutId: 'checkout-now', widgetResetKey: 0, markedAttemptInvalid: true,
    }));

    // The parent retains its uncertain order lock; this one mounted panel has the sole local retry exception.
    rerender(<AssistedApplicationCardPanel {...props} paymentCheckStatus="pending" busy />);
    expect(button).toBeEnabled();
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(onSubmitStart).toHaveBeenCalledTimes(1);
  });

  it('does not carry the invalid retry marker to another panel instance', async () => {
    const onSubmitStart = vi.fn(async () => true);
    const first = renderPanel({ onSubmitStart });
    await formOnScreen();
    await act(async () => {
      fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
      await Promise.resolve();
    });
    act(() => mount.mock.calls[0][0].onResponse('invalid', {}));
    first.unmount();

    renderPanel({ onSubmitStart, paymentCheckStatus: 'pending', busy: true });
    await formOnScreen();
    const button = screen.getByTestId('assisted-application-card-submit');
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(onSubmitStart).toHaveBeenCalledTimes(1);
  });

  it('keeps an invalid callback after 3-D Secure locked and unqualified for marker reuse', async () => {
    const onSubmitStart = vi.fn(async () => true);
    const { props } = renderPanel({ onSubmitStart });
    await formOnScreen();
    await act(async () => {
      fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
      await Promise.resolve();
    });
    act(() => mount.mock.calls[0][0].onResponse('auth-screen', {}));
    act(() => mount.mock.calls[0][0].onResponse('invalid', {}));

    expect(screen.getByTestId('assisted-application-card-submit')).toBeDisabled();
    expect(props.onResponse).toHaveBeenCalledWith('invalid', {}, expect.not.objectContaining({ markedAttemptInvalid: true }));
    fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(onSubmitStart).toHaveBeenCalledTimes(1);
  });

  it('ignores a late invalid event from the previous checkout context', async () => {
    const onSubmitStart = vi.fn(async () => true);
    const { props, rerender } = renderPanel({ onSubmitStart });
    await formOnScreen();
    await act(async () => {
      fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
      await Promise.resolve();
    });
    const oldContextResponse = mount.mock.calls[0][0].onResponse;
    act(() => oldContextResponse('invalid', {}));
    expect(props.onResponse).toHaveBeenCalledTimes(1);

    rerender(<AssistedApplicationCardPanel {...props} option="on_submission" checkoutId="checkout-setup" paymentCheckStatus="pending" busy />);
    await settle();
    const newButton = screen.getByTestId('assisted-application-card-submit');
    act(() => oldContextResponse('invalid', {}));

    expect(newButton).toBeDisabled();
    expect(props.onResponse).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  // SumUp draws the wallet buttons inside its form: a wallet payment is seen only through the widget's answers.
  describe('wallet payments', () => {
    const noAttempt = expect.objectContaining({ noPaymentAttempt: true });

    it('offers Google Pay next to our own pay button, and never on the card registration', async () => {
      // The form does not wait for the merchant key: here it has arrived already, as when the offer opens.
      await vi.waitFor(async () => expect((await loadSumUpPaymentWidgetResources()).googlePay).toBeDefined());
      const { rerender, props } = renderPanel();
      await formOnScreen();
      expect(mount.mock.calls[0][0]).toMatchObject({
        showSubmitButton: false,
        googlePay: { merchantId: 'merchant-test', merchantName: 'Frontaliere Ticino' },
      });

      rerender(<AssistedApplicationCardPanel {...props} option="on_submission" checkoutId="checkout-setup" />);
      await settle();
      expect(mount.mock.calls[1][0]).toMatchObject({ checkoutId: 'checkout-setup', implicitCardConsent: true });
      expect(mount.mock.calls[1][0]).not.toHaveProperty('googlePay');
    });

    it('tells the caller that nothing was sent when the wallet sheet is closed, and the button works at once', async () => {
      const onSubmitStart = vi.fn(async () => true);
      const { props } = renderPanel({ onSubmitStart });
      await formOnScreen();
      const button = screen.getByTestId('assisted-application-card-submit');

      act(() => mount.mock.calls[0][0].onResponse('invalid', { error_code: 'PAYMENT_CANCELLED' }));
      act(() => mount.mock.calls[0][0].onResponse('invalid', { error_code: 'PAYMENT_CANCELLED' }));

      expect(props.onResponse).toHaveBeenCalledTimes(2);
      expect(props.onResponse).toHaveBeenLastCalledWith('invalid', expect.anything(), noAttempt);
      expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.card.errorCancelled');
      expect(button).toBeEnabled();
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      expect(onSubmitStart).toHaveBeenCalledTimes(1);
      expect(submit).toHaveBeenCalledTimes(1);
    });

    // The default `renderPanel` caller keeps no lock of its own, like the paste-link page.
    it.each(['sent', 'auth-screen', 'success', 'fail', 'error'])('locks our button on a wallet %s and keeps it locked on a late invalid', async (type) => {
      const { props } = renderPanel({ onCheckPayment: vi.fn() });
      await formOnScreen();
      const button = screen.getByTestId('assisted-application-card-submit');

      act(() => mount.mock.calls[0][0].onResponse(type, {}));
      expect(button).toBeDisabled();
      act(() => mount.mock.calls[0][0].onResponse('invalid', { error_code: 'PAYMENT_CANCELLED' }));

      expect(props.onResponse).toHaveBeenLastCalledWith('invalid', expect.anything(), expect.not.objectContaining({ noPaymentAttempt: true }));
      expect(button).toBeDisabled();
      expect(screen.getByTestId('assisted-application-card-check-payment')).toBeInTheDocument();
      // A click queued before the button was disabled.
      (button as HTMLButtonElement).disabled = false;
      fireEvent.click(button);
      expect(props.onSubmitStart).not.toHaveBeenCalled();
      expect(submit).not.toHaveBeenCalled();
    });

    it('asks for a status check when a sent wallet payment has no answer within a minute', async () => {
      const { props } = renderPanel({ onCheckPayment: vi.fn() });
      await formOnScreen();
      vi.useFakeTimers();
      act(() => mount.mock.calls[0][0].onResponse('sent', {}));
      act(() => vi.advanceTimersByTime(59_999));
      expect(props.onResponse).not.toHaveBeenCalledWith('timeout', expect.anything(), expect.anything());
      act(() => vi.advanceTimersByTime(1));

      expect(props.onResponse).toHaveBeenCalledWith('timeout', { reason: 'no_response' }, {
        checkoutId: 'checkout-now', option: 'now', widgetResetKey: 0,
      });
      expect(screen.getByTestId('assisted-application-card-submit')).toBeDisabled();
      expect(screen.getByTestId('assisted-application-card-check-payment')).toBeInTheDocument();
      act(() => mount.mock.calls[0][0].onResponse('sent', {}));
      act(() => vi.advanceTimersByTime(120_000));
      expect(vi.mocked(props.onResponse).mock.calls.filter(([name]) => name === 'timeout')).toHaveLength(1);
    });

    it('after a refused card, a closed wallet keeps the retry open and a sent wallet payment ends it', async () => {
      const onSubmitStart = vi.fn(async () => true);
      const { props, rerender } = renderPanel({ onSubmitStart });
      await formOnScreen();
      const button = screen.getByTestId('assisted-application-card-submit');
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      act(() => mount.mock.calls[0][0].onResponse('invalid', {}));
      // The caller keeps the order locked after a recorded marker; only this panel may retry.
      rerender(<AssistedApplicationCardPanel {...props} paymentCheckStatus="pending" busy />);
      act(() => mount.mock.calls[0][0].onResponse('invalid', { error_code: 'PAYMENT_CANCELLED' }));
      expect(button).toBeEnabled();
      expect(props.onResponse).not.toHaveBeenCalledWith('invalid', expect.anything(), noAttempt);

      act(() => mount.mock.calls[0][0].onResponse('sent', {}));
      expect(button).toBeDisabled();
      fireEvent.click(button);
      act(() => mount.mock.calls[0][0].onResponse('invalid', { error_code: 'PAYMENT_CANCELLED' }));
      expect(button).toBeDisabled();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(onSubmitStart).toHaveBeenCalledTimes(1);
    });

    it('does not unlock a panel mounted on an order that is already locked', async () => {
      const { props } = renderPanel({ paymentCheckStatus: 'pending', busy: true, onCheckPayment: vi.fn() });
      await formOnScreen();
      act(() => mount.mock.calls[0][0].onResponse('invalid', { error_code: 'PAYMENT_CANCELLED' }));

      expect(props.onResponse).toHaveBeenCalledWith('invalid', expect.anything(), expect.not.objectContaining({ noPaymentAttempt: true }));
      expect(screen.getByTestId('assisted-application-card-submit')).toBeDisabled();
      expect(screen.getByTestId('assisted-application-card-check-payment')).toBeInTheDocument();
    });
  });

  it('registers a card at 0 €: no Google Pay, no «save for future payments» switch, the authorization text', async () => {
    renderPanel({ option: 'on_submission', checkoutId: 'checkout-setup' });
    await formOnScreen();

    const options = mount.mock.calls[0][0];
    expect(options).toMatchObject({
      checkoutId: 'checkout-setup',
      amount: '0.00',
      implicitCardConsent: true,
      showSubmitButton: false,
      showFooter: false,
    });
    expect(options).not.toHaveProperty('googlePay');
    expect(screen.getByTestId('assisted-application-card-submit')).toHaveTextContent('jobBoard.assisted.card.registerCta');
    expect(screen.getByText(/^jobBoard\.assisted\.card\.registerNote\|7,99/)).toBeInTheDocument();
  });

  it('authorizes the amount of the open registration, not today’s price', async () => {
    renderPanel({ option: 'on_submission', checkoutId: 'checkout-setup', laterAmountCents: 599 });
    await formOnScreen();

    expect(screen.getByText(/^jobBoard\.assisted\.card\.registerNote\|5,99/)).toBeInTheDocument();
  });

  it('points to «Salva per pagamenti futuri» when the registration comes back invalid', async () => {
    renderPanel({ option: 'on_submission', checkoutId: 'checkout-setup' });
    await formOnScreen();
    fireEvent.click(screen.getByTestId('assisted-application-card-submit'));

    act(() => mount.mock.calls[0][0].onResponse('invalid', {}));

    expect(screen.getByTestId('assisted-application-card-error'))
      .toHaveTextContent('jobBoard.assisted.card.errorInvalidRegister');
  });

  it('passes every SumUp response on, locks after failure, and offers a status check', async () => {
    const onCheckPayment = vi.fn();
    const { props } = renderPanel({ onCheckPayment });
    await formOnScreen();
    fireEvent.click(screen.getByTestId('assisted-application-card-submit'));

    act(() => mount.mock.calls[0][0].onResponse('sent', {}));
    act(() => mount.mock.calls[0][0].onResponse('fail', {}));

    expect(props.onResponse).toHaveBeenCalledWith('sent', {}, expect.objectContaining({ checkoutId: 'checkout-now' }));
    expect(props.onResponse).toHaveBeenCalledWith('fail', {}, expect.objectContaining({ checkoutId: 'checkout-now' }));
    expect(screen.getByTestId('assisted-application-card-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('assisted-application-card-check-payment'));
    expect(onCheckPayment).toHaveBeenCalledOnce();
  });

  it('checks the order by itself after a refused payment, then says so above a button that works again', async () => {
    const onCheckPayment = vi.fn();
    const { props, rerender } = renderPanel({ onCheckPayment });
    await formOnScreen();
    fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
    await settle();
    expect(submit).toHaveBeenCalledOnce();
    act(() => mount.mock.calls[0][0].onResponse('sent', {}));
    act(() => mount.mock.calls[0][0].onResponse('success', { status: 'FAILED' }));

    expect(props.onResponse).toHaveBeenLastCalledWith('fail', { status: 'FAILED' }, expect.objectContaining({ checkoutId: 'checkout-now' }));
    expect(onCheckPayment).toHaveBeenCalledOnce();
    expect(screen.getByTestId('assisted-application-card-submit')).toBeDisabled();
    expect(screen.queryByText('jobBoard.assisted.card.errorRefused')).toBeNull();

    // The server confirmed that nothing is under way: the page mounts the form again.
    rerender(<AssistedApplicationCardPanel {...props} widgetResetKey={1} />);
    await formOnScreen();
    expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.card.errorRefused');
    expect(screen.getByTestId('assisted-application-card-submit')).toBeEnabled();
    expect(screen.queryByTestId('assisted-application-card-check-payment')).toBeNull();

    fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
    await settle();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('jobBoard.assisted.card.errorRefused')).toBeNull();
    expect(onCheckPayment).toHaveBeenCalledOnce();
  });

  it('shows a skeleton of the form\'s height, never a second form, while the registration is prepared', async () => {
    const { rerender, props } = renderPanel({ option: 'on_submission', checkoutId: null });

    const skeleton = screen.getByTestId('assisted-application-card-panel');
    expect(skeleton.className).toMatch(/min-h-\[340px\]/);
    expect(screen.queryByTestId('assisted-application-card-submit')).toBeNull();
    expect(mount).not.toHaveBeenCalled();

    rerender(<AssistedApplicationCardPanel {...props} option="on_submission" checkoutId="checkout-setup" />);
    await formOnScreen();
    expect(mount).toHaveBeenCalledTimes(1);

    // Back to the first option: the registration form is taken down before the other is mounted.
    rerender(<AssistedApplicationCardPanel {...props} option="now" checkoutId="checkout-now" />);
    await settle();
    expect(unmount).toHaveBeenCalledTimes(1);
    expect(mount).toHaveBeenCalledTimes(2);
  });

  it('offers a retry when the registration could not be prepared', () => {
    const onRetry = vi.fn();
    renderPanel({ option: 'on_submission', checkoutId: null, prepareFailed: true, onRetry });

    fireEvent.click(screen.getByRole('button', { name: 'jobBoard.assisted.checkoutRetry' }));

    expect(screen.getByRole('alert')).toHaveTextContent('jobBoard.assisted.checkoutError');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('draws the pay button in the bar slot when the offer has one, and keeps the note under the form', async () => {
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    render(
      <AssistedApplicationActionSlotContext.Provider value={slot}>
        <AssistedApplicationCardPanel option="on_submission" checkoutId="checkout-setup" locale="it" onResponse={vi.fn()} onError={vi.fn()} onClose={vi.fn()} />
      </AssistedApplicationActionSlotContext.Provider>,
    );
    // Disabled and readable while SumUp is not ready.
    expect(slot.querySelector('[data-testid="assisted-application-card-submit"]')).toBeDisabled();
    expect(slot).toHaveTextContent('jobBoard.assisted.card.preparing');

    await formOnScreen();

    const button = slot.querySelector('[data-testid="assisted-application-card-submit"]') as HTMLButtonElement;
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('jobBoard.assisted.card.registerCta');
    // One button only, and the authorisation note stays right under the card fields.
    expect(screen.getAllByTestId('assisted-application-card-submit')).toHaveLength(1);
    expect(screen.getByTestId('assisted-application-card-note')).toHaveTextContent('jobBoard.assisted.card.registerNote');
    slot.remove();
  });

  it('marks the SumUp form as compact and brings the form into view on invalid fields and on 3-D Secure', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderPanel();
    await formOnScreen();
    expect(mount.mock.calls[0][0]).toBeDefined();
    expect(document.querySelector('.sumup-compact')).not.toBeNull();

    scrollIntoView.mockClear();
    act(() => mount.mock.calls[0][0].onResponse('invalid', {}));
    expect(scrollIntoView).toHaveBeenCalled();

    scrollIntoView.mockClear();
    act(() => mount.mock.calls[0][0].onResponse('auth-screen', {}));
    expect(scrollIntoView).toHaveBeenCalled();
    delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
  });

  describe('one SumUp form at a time', () => {
    it('T1: never mounts two checkouts together and unmounts the old form when the option changes', async () => {
      const { rerender, props } = renderPanel({ checkoutId: 'checkout-now' });
      await formOnScreen();

      expect(mount).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('assisted-application-card-form-now')).toHaveAttribute('data-visible', 'true');
      expect(screen.queryByTestId('assisted-application-card-form-on_submission')).toBeNull();
      expect(document.querySelectorAll('iframe[name="cardDetails.number"]')).toHaveLength(1);

      rerender(<AssistedApplicationCardPanel {...props} option="on_submission" checkoutId="checkout-setup" />);
      await settle();

      expect(unmount).toHaveBeenCalledTimes(1);
      expect(mount).toHaveBeenCalledTimes(2);
      expect(mount.mock.calls[1][0]).toMatchObject({ checkoutId: 'checkout-setup', amount: '0.00', implicitCardConsent: true });
      expect(screen.queryByTestId('assisted-application-card-form-now')).toBeNull();
      expect(screen.getByTestId('assisted-application-card-form-on_submission')).toHaveAttribute('data-visible', 'true');
      expect(document.querySelectorAll('iframe[name="cardDetails.number"]')).toHaveLength(1);
      expect(maxConcurrentCardNumberFields).toBe(1);
    });

    it('T2: puts payment errors in the fixed action bar above the button', async () => {
      const actionSlot = document.createElement('div');
      document.body.appendChild(actionSlot);
      const props: ComponentProps<typeof AssistedApplicationCardPanel> = {
        option: 'now',
        checkoutId: 'checkout-now',
        locale: 'it',
        onResponse: vi.fn(),
        onError: vi.fn(),
        onClose: vi.fn(),
      };
      render(
        <AssistedApplicationActionSlotContext.Provider value={actionSlot}>
          <AssistedApplicationCardPanel {...props} />
        </AssistedApplicationActionSlotContext.Provider>,
      );
      await formOnScreen();
      fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
      act(() => mount.mock.calls[0][0].onResponse('invalid', { message: 'Please select a payment method' }));

      const alert = actionSlot.querySelector('[data-testid="assisted-application-card-error"]');
      expect(alert).toHaveAttribute('role', 'alert');
      expect(alert).toHaveTextContent('jobBoard.assisted.card.errorChooseMethod');
      expect(alert?.nextElementSibling).toHaveAttribute('data-testid', 'assisted-application-card-note-bar');
      expect(actionSlot.querySelector('[data-testid="assisted-application-card-submit"]')).not.toBeNull();
      actionSlot.remove();
    });

    it('T3: keeps the button disabled until the newly mounted option reports ready', async () => {
      const onReady = vi.fn();
      const submitNow = vi.fn();
      const submitSetup = vi.fn();
      mount.mockImplementationOnce((options) => createMockSumUpCard(options, submitNow));
      mount.mockImplementationOnce((options) => createMockSumUpCard(options, submitSetup));
      const { rerender, props } = renderPanel({ checkoutId: 'checkout-now', onReady });
      await formOnScreen();
      expect(onReady).toHaveBeenNthCalledWith(1, 'now');

      rerender(<AssistedApplicationCardPanel {...props} onReady={onReady} option="on_submission" checkoutId="checkout-setup" />);
      await settle();
      const button = screen.getByTestId('assisted-application-card-submit');
      expect(button).toBeDisabled();
      expect(submitNow).not.toHaveBeenCalled();
      expect(unmount).toHaveBeenCalledTimes(1);

      act(() => mount.mock.calls[1][0].onLoad?.());
      expect(onReady).toHaveBeenNthCalledWith(2, 'on_submission');
      expect(button).toBeEnabled();
      await act(async () => {
        fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
        await Promise.resolve();
      });
      expect(submitSetup).toHaveBeenCalledTimes(1);
      expect(submitNow).not.toHaveBeenCalled();
    });

    it('shows a cancellation message when SumUp returns a cancelled response', async () => {
      renderPanel({ onCheckPayment: vi.fn() });
      await formOnScreen();
      fireEvent.click(screen.getByTestId('assisted-application-card-submit'));

      act(() => mount.mock.calls[0][0].onResponse('fail', { error_code: 'CANCELLED' }));

      expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.card.errorCancelled');
      expect(screen.getByTestId('assisted-application-card-submit')).toBeDisabled();
      expect(screen.getByTestId('assisted-application-card-check-payment')).toBeInTheDocument();
    });

    it('pauses the timeout throughout 3-D Secure and exits on a terminal callback', async () => {
      const onCheckPayment = vi.fn();
      const { props } = renderPanel({ onCheckPayment });
      await formOnScreen();
      vi.useFakeTimers();
      const button = screen.getByTestId('assisted-application-card-submit');
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      act(() => mount.mock.calls[0][0].onResponse('auth-screen', {}));


      act(() => vi.advanceTimersByTime(59_999));
      expect(button).toBeDisabled();
      act(() => vi.advanceTimersByTime(1));

      expect(button).toBeDisabled();
      expect(screen.queryByTestId('assisted-application-card-error')).toBeNull();
      expect(props.onResponse).not.toHaveBeenCalledWith('timeout', { reason: 'no_response' }, expect.anything());
      const check = screen.getByTestId('assisted-application-card-check-payment');
      expect(check).toHaveTextContent('jobBoard.assisted.card.checkPaymentStatus');
      fireEvent.click(check);
      expect(onCheckPayment).toHaveBeenCalledOnce();

      act(() => mount.mock.calls[0][0].onResponse('success', {}));
      expect(props.onResponse).toHaveBeenCalledWith('success', {}, {
        checkoutId: 'checkout-now', option: 'now', widgetResetKey: 0,
      });
      expect(screen.queryByTestId('assisted-application-card-check-payment')).toBeNull();
    });

    it('keeps a lost callback locked and offers only a read-only status check after the response timeout', async () => {
      const { props } = renderPanel({ onCheckPayment: vi.fn() });
      await formOnScreen();
      vi.useFakeTimers();
      const button = screen.getByTestId('assisted-application-card-submit');
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      act(() => vi.advanceTimersByTime(60_000));

      expect(button).toBeDisabled();
      expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.card.errorNoResponse');
      expect(props.onResponse).toHaveBeenCalledWith('timeout', { reason: 'no_response' }, {
        checkoutId: 'checkout-now', option: 'now', widgetResetKey: 0,
      });
      expect(screen.getByTestId('assisted-application-card-check-payment')).toBeInTheDocument();
      fireEvent.click(button);
      expect(submit).toHaveBeenCalledTimes(1);
    });

    it('T5: changing options cannot clear an uncertain submit; only a confirmed reset permits another submit', async () => {
      const onSubmitStart = vi.fn(async () => true);
      const { rerender, props } = renderPanel({ onSubmitStart, onCheckPayment: vi.fn() });
      await formOnScreen();
      await act(async () => {
        fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
        await Promise.resolve();
      });
      expect(submit).toHaveBeenCalledTimes(1);

      act(() => mount.mock.calls[0][0].onResponse('auth-screen', {}));
      act(() => mount.mock.calls[0][0].onResponse('fail', {}));
      rerender(<AssistedApplicationCardPanel {...props} option="on_submission" checkoutId="checkout-setup" paymentCheckStatus="pending" />);
      await settle();
      act(() => mount.mock.calls[1][0].onLoad?.());
      const setupButton = screen.getByTestId('assisted-application-card-submit');
      expect(setupButton).toBeDisabled();
      fireEvent.click(setupButton);
      await settle();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(onSubmitStart).toHaveBeenCalledTimes(1);

      rerender(<AssistedApplicationCardPanel {...props} option="now" checkoutId="checkout-now" paymentCheckStatus="idle" widgetResetKey={1} />);
      await settle();
      const resetButton = screen.getByTestId('assisted-application-card-submit');
      expect(resetButton).toBeDisabled();
      act(() => mount.mock.calls[2][0].onLoad?.());
      expect(resetButton).toBeEnabled();
      await act(async () => {
        fireEvent.click(resetButton);
        await Promise.resolve();
      });
      expect(submit).toHaveBeenCalledTimes(2);
      expect(onSubmitStart).toHaveBeenCalledTimes(2);
    });

    it('keeps submit locked while the backend reports pending, even for a queued click', async () => {
      const { props, rerender } = renderPanel({ onCheckPayment: vi.fn() });

      await formOnScreen();
      vi.useFakeTimers();
      const button = screen.getByTestId('assisted-application-card-submit');
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      act(() => mount.mock.calls[0][0].onResponse('auth-screen', {}));
      rerender(<AssistedApplicationCardPanel {...props} paymentCheckStatus="pending" />);
      const pendingButton = screen.getByTestId('assisted-application-card-submit');
      act(() => vi.advanceTimersByTime(120_000));

      expect(screen.queryByTestId('assisted-application-card-error')).toBeNull();
      expect(pendingButton).toBeDisabled();
      expect(props.onResponse).not.toHaveBeenCalledWith('timeout', { reason: 'no_response' });

      // Exercise the handler guard too, as if a queued click arrived while the challenge is active.
      (pendingButton as HTMLButtonElement).disabled = false;
      fireEvent.click(pendingButton);
      expect(submit).toHaveBeenCalledTimes(1);
    });
  });
});
