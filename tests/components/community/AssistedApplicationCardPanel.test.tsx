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
}));

const firebaseMocks = vi.hoisted(() => ({ getConfigValue: vi.fn() }));
vi.mock('@/services/firebase', () => firebaseMocks);

import AssistedApplicationCardPanel from '@/components/community/AssistedApplicationCardPanel';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';

type MountOptions = {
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
const mount = vi.fn((_options: MountOptions) => ({ unmount, submit }));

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
  (window as unknown as { SumUpCard: { mount: typeof mount } }).SumUpCard = { mount };
});

afterEach(() => {
  cleanup();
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
    fireEvent.click(button);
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
    fireEvent.click(screen.getByTestId('assisted-application-card-submit'));

    act(() => mount.mock.calls[0][0].onResponse('invalid', {}));

    expect(screen.getByTestId('assisted-application-card-error')).toHaveTextContent('jobBoard.assisted.card.errorInvalidPay');
    expect(screen.getByTestId('assisted-application-card-submit')).toBeEnabled();
    fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
    expect(submit).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('assisted-application-card-error')).toBeNull();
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

  it('passes every SumUp response on, and re-enables the button after a failure', async () => {
    const { props } = renderPanel();
    await formOnScreen();
    fireEvent.click(screen.getByTestId('assisted-application-card-submit'));

    act(() => mount.mock.calls[0][0].onResponse('sent', {}));
    act(() => mount.mock.calls[0][0].onResponse('fail', {}));

    expect(props.onResponse).toHaveBeenCalledWith('sent', {});
    expect(props.onResponse).toHaveBeenCalledWith('fail', {});
    expect(screen.getByTestId('assisted-application-card-submit')).toBeEnabled();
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

  describe('both forms ready ahead (the radio only chooses which one shows)', () => {
    const bothForms = { option: 'now' as const, checkoutId: 'checkout-now', standbyCheckoutId: 'checkout-setup' };

    it('mounts the other form once the first is on screen, never before', async () => {
      renderPanel(bothForms);
      await settle();
      expect(mount).toHaveBeenCalledTimes(1);
      expect(mount.mock.calls[0][0].checkoutId).toBe('checkout-now');

      act(() => mount.mock.calls[0][0].onLoad?.());
      await settle();
      expect(mount).toHaveBeenCalledTimes(2);
      expect(mount.mock.calls[1][0]).toMatchObject({ checkoutId: 'checkout-setup', amount: '0.00', implicitCardConsent: true });
    });

    it('switching the radio back and forth mounts nothing, unmounts nothing and creates no checkout', async () => {
      const { rerender, props } = renderPanel(bothForms);
      await settle();
      act(() => mount.mock.calls[0][0].onLoad?.());
      await settle();
      act(() => mount.mock.calls[1][0].onLoad?.());
      expect(mount).toHaveBeenCalledTimes(2);

      for (let round = 0; round < 3; round += 1) {
        rerender(<AssistedApplicationCardPanel {...props} option="on_submission" checkoutId="checkout-setup" standbyCheckoutId="checkout-now" />);
        await settle();
        expect(screen.getByTestId('assisted-application-card-form-on_submission')).toHaveAttribute('data-visible', 'true');
        expect(screen.getByTestId('assisted-application-card-form-now')).toHaveAttribute('data-visible', 'false');
        expect(screen.getByTestId('assisted-application-card-submit')).toHaveTextContent('jobBoard.assisted.card.registerCta');
        expect(screen.getByTestId('assisted-application-card-submit')).toBeEnabled();

        rerender(<AssistedApplicationCardPanel {...props} option="now" checkoutId="checkout-now" standbyCheckoutId="checkout-setup" />);
        await settle();
        expect(screen.getByTestId('assisted-application-card-form-now')).toHaveAttribute('data-visible', 'true');
        expect(screen.getByTestId('assisted-application-card-submit')).toHaveTextContent('jobBoard.assisted.card.payCta');
      }

      expect(mount).toHaveBeenCalledTimes(2);
      expect(unmount).not.toHaveBeenCalled();
    });

    it('keeps the hidden form out of the way (no focus, no screen reader) but with its width', async () => {
      renderPanel(bothForms);
      await settle();
      act(() => mount.mock.calls[0][0].onLoad?.());
      await settle();
      const hidden = screen.getByTestId('assisted-application-card-form-on_submission');
      expect(hidden).toHaveAttribute('aria-hidden', 'true');
      expect(hidden).toHaveAttribute('inert');
      expect(hidden.className).toMatch(/invisible/);
      expect(hidden.className).toMatch(/h-0/);
      expect(hidden.className.split(/\s+/)).not.toContain('hidden');
    });

    it('presses the button of the chosen form only, and reports which form is ready', async () => {
      const onReady = vi.fn();
      const submitNow = vi.fn();
      const submitSetup = vi.fn();
      // Each form has its own submit(): the first mount belongs to «now», the second to the registration.
      mount.mockImplementationOnce(() => ({ unmount, submit: submitNow }));
      mount.mockImplementationOnce(() => ({ unmount, submit: submitSetup }));
      const { rerender, props } = renderPanel({ ...bothForms, onReady });
      await settle();
      act(() => mount.mock.calls[0][0].onLoad?.());
      await settle();
      act(() => mount.mock.calls[1][0].onLoad?.());
      expect(onReady).toHaveBeenNthCalledWith(1, 'now');
      expect(onReady).toHaveBeenNthCalledWith(2, 'on_submission');

      rerender(<AssistedApplicationCardPanel {...props} onReady={onReady} option="on_submission" checkoutId="checkout-setup" standbyCheckoutId="checkout-now" />);
      await settle();
      fireEvent.click(screen.getByTestId('assisted-application-card-submit'));
      expect(submitSetup).toHaveBeenCalledTimes(1);
      expect(submitNow).not.toHaveBeenCalled();
    });

    it('does not let a failure of the form out of sight break the one on screen, and reports it when its option is chosen', async () => {
      const onError = vi.fn();
      mount.mockImplementationOnce(() => ({ unmount, submit }));
      mount.mockImplementationOnce(() => { throw new Error('sumup_mount_failed'); });
      const { rerender, props } = renderPanel({ ...bothForms, onError });
      await settle();
      act(() => mount.mock.calls[0][0].onLoad?.());
      await settle();
      expect(mount).toHaveBeenCalledTimes(2);
      expect(onError).not.toHaveBeenCalled();
      expect(screen.getByTestId('assisted-application-card-form-now')).toHaveAttribute('data-visible', 'true');

      rerender(<AssistedApplicationCardPanel {...props} onError={onError} option="on_submission" checkoutId="checkout-setup" standbyCheckoutId="checkout-now" />);
      await settle();
      expect(onError).toHaveBeenCalledTimes(1);
    });
  });
});
