// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/i18n', () => ({
  useTranslation: () => ({
    t: (key: string) => ({
      'common.close': 'Chiudi',
      'jobBoard.assisted.title': 'Vuoi delegare questa candidatura?',
      'jobBoard.assisted.paidLoading': 'Apro il pagamento…',
      'jobBoard.assisted.priceNote': 'Pagamento unico · nessun abbonamento',
    }[key] || key),
  }),
}));

vi.mock('@/services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
}));

const firebaseMocks = vi.hoisted(() => ({
  getConfigValue: vi.fn(),
}));

vi.mock('@/services/firebase', () => firebaseMocks);

import SumUpPaymentWidget, { SumUpPaymentSheet } from '@/components/community/SumUpPaymentWidget';
import AssistedApplicationCardPanel from '@/components/community/AssistedApplicationCardPanel';

const mount = vi.fn((_options: {
  onResponse: (type: string, body: unknown) => void;
  onLoad?: () => void;
}) => ({ unmount: vi.fn() }));

const renderWidget = (overrides: Partial<ComponentProps<typeof SumUpPaymentWidget>> = {}) => {
  const props: ComponentProps<typeof SumUpPaymentWidget> = {
    checkoutId: 'checkout-1',
    locale: 'it',
    onResponse: vi.fn(),
    onError: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<SumUpPaymentWidget {...props} />);
  return props;
};

beforeEach(() => {
  firebaseMocks.getConfigValue.mockResolvedValue('');
  (window as unknown as { SumUpCard: { mount: typeof mount } }).SumUpCard = { mount };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  firebaseMocks.getConfigValue.mockReset();
  delete (window as unknown as { SumUpCard?: unknown }).SumUpCard;
  document.body.style.overflow = '';
});

describe('SumUpPaymentWidget', () => {
  it('shows a clear payment summary and a mobile-safe dialog shell', async () => {
    renderWidget();

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Pagamento unico · nessun abbonamento')).toBeInTheDocument();
    expect(screen.queryByTestId('assisted-application-payment-options')).not.toBeInTheDocument();
    expect(screen.getByText(/2,99/)).toBeInTheDocument();
    expect(screen.getByTestId('sumup-payment-widget-close')).toHaveAccessibleName('Chiudi');

    await act(async () => {});

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
    expect(mount).toHaveBeenCalledWith(expect.objectContaining({
      checkoutId: 'checkout-1',
      amount: '2.99',
      currency: 'EUR',
    }));

    act(() => mount.mock.calls[0][0].onLoad?.());
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'false');
  });

  it.each([
    ['a refused payment answered as a success', 'success', { status: 'FAILED' }, 'fail'],
    ['a payment that went through', 'success', { status: 'PAID' }, 'success'],
    ['a payment still pending', 'success', { status: 'PENDING' }, 'success'],
    ['a new bank step on a checkout refused before', 'auth-screen', { status: 'FAILED' }, 'auth-screen'],
  ])('tells the caller what became of %s', async (_label, type, body, told) => {
    const { onResponse } = renderWidget();
    await act(async () => {});
    act(() => mount.mock.calls[0][0].onResponse(type, body));
    expect(onResponse).toHaveBeenCalledExactlyOnceWith(told, body);
  });

  it('keeps the separate sheet header and mounts the registration checkout in the card panel', async () => {
    const onClose = vi.fn();
    const cardProps = { locale: 'it' as const, onClose, onError: vi.fn(), onResponse: vi.fn() };
    const sheet = (option: 'now' | 'on_submission', checkoutId: string | null) => (
      <SumUpPaymentSheet onClose={onClose}>
        <AssistedApplicationCardPanel {...cardProps} option={option} checkoutId={checkoutId} />
      </SumUpPaymentSheet>
    );
    const view = render(sheet('now', 'checkout-now'));
    const dialog = screen.getByRole('dialog', { name: 'Vuoi delegare questa candidatura?' });
    expect(dialog).not.toHaveTextContent('Pagamento unico · nessun abbonamento');
    await act(async () => {});
    expect(mount).toHaveBeenLastCalledWith(expect.objectContaining({ checkoutId: 'checkout-now', amount: '2.99' }));

    view.rerender(sheet('on_submission', null));
    expect(screen.getByTestId('assisted-application-card-panel')).toHaveAttribute('data-option', 'on_submission');
    expect(mount).toHaveBeenCalledTimes(1);

    view.rerender(sheet('on_submission', 'checkout-registration'));
    await act(async () => {});
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(mount).toHaveBeenLastCalledWith(expect.objectContaining({
      checkoutId: 'checkout-registration',
      amount: '0.00',
      implicitCardConsent: true,
    }));
  });

  it('supports a different checkout amount and title for the concierge service', async () => {
    renderWidget({
      amountCents: 3999,
      title: 'Completa il pagamento',
    });

    expect(screen.getByRole('heading', { name: 'Completa il pagamento' })).toBeInTheDocument();
    expect(screen.getByText(/39,99/)).toBeInTheDocument();

    await act(async () => {});

    expect(mount).toHaveBeenCalledWith(expect.objectContaining({ amount: '39.99' }));
  });

  it('passes the Google Pay merchant configuration when Remote Config provides it', async () => {
    firebaseMocks.getConfigValue.mockResolvedValue('merchant-123');
    // The offer starts the key read ahead (preload); the form does not wait for a read that is still pending.
    const { preloadSumUpPaymentWidgetResources } = await import('@/services/sumUpPaymentWidgetResources');
    preloadSumUpPaymentWidgetResources();
    await act(async () => {});

    renderWidget();

    await act(async () => {});

    expect(mount).toHaveBeenCalledWith(expect.objectContaining({
      googlePay: {
        merchantId: 'merchant-123',
        merchantName: 'Frontaliere Ticino',
      },
    }));
  });

  it('discards an old SDK callback instead of forwarding it to the replacement checkout handler', async () => {
    const firstResponse = vi.fn();
    const nextResponse = vi.fn();
    const onError = vi.fn();
    const onClose = vi.fn();
    const view = render(<SumUpPaymentWidget checkoutId="first" locale="it" onResponse={firstResponse} onError={onError} onClose={onClose} />);
    await act(async () => {});
    const oldSdkResponse = mount.mock.calls[0][0].onResponse;
    view.rerender(<SumUpPaymentWidget checkoutId="next" locale="it" onResponse={nextResponse} onError={onError} onClose={onClose} />);
    await act(async () => {});
    act(() => oldSdkResponse('success', { checkout: 'first' }));
    expect(firstResponse).not.toHaveBeenCalled();
    expect(nextResponse).not.toHaveBeenCalled();
    act(() => mount.mock.calls[1][0].onResponse('success', { checkout: 'next' }));
    expect(nextResponse).toHaveBeenCalledExactlyOnceWith('success', { checkout: 'next' });
  });

  it('ignores SDK responses after unmount', async () => {
    const response = vi.fn();
    const view = render(<SumUpPaymentWidget checkoutId="removed" locale="it" onResponse={response} onError={vi.fn()} onClose={vi.fn()} />);
    await act(async () => {});
    const oldSdkResponse = mount.mock.calls[0][0].onResponse;
    view.unmount();
    act(() => oldSdkResponse('success', { checkout: 'removed' }));
    expect(response).not.toHaveBeenCalled();
  });

  it('closes from the backdrop but keeps the checkout locked while busy', () => {
    const onClose = vi.fn();
    renderWidget({ onClose });

    fireEvent.mouseDown(screen.getByTestId('sumup-payment-widget'));
    expect(onClose).toHaveBeenCalledTimes(1);

    cleanup();
    renderWidget({ onClose, busy: true });
    fireEvent.mouseDown(screen.getByTestId('sumup-payment-widget'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('sumup-payment-widget-close')).toBeDisabled();
  });
});
