// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const firebaseMocks = vi.hoisted(() => ({
  getConfigValue: vi.fn(),
}));

vi.mock('@/services/firebase', () => firebaseMocks);

beforeEach(() => {
  vi.resetModules();
  document.head.innerHTML = '';
  firebaseMocks.getConfigValue.mockReset().mockResolvedValue('merchant-123');
  delete (window as unknown as { SumUpCard?: unknown }).SumUpCard;
});

describe('SumUp payment widget resources', () => {
  it('starts a high-priority SDK request on preload and reuses it when the widget mounts', async () => {
    const resources = await import('@/services/sumUpPaymentWidgetResources');

    resources.preloadSumUpPaymentWidgetResources();

    const sdkScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://gateway.sumup.com/gateway/ecom/card/v2/sdk.js"]',
    );
    expect(document.querySelectorAll('script[src="https://gateway.sumup.com/gateway/ecom/card/v2/sdk.js"]')).toHaveLength(1);
    expect(sdkScript).not.toBeNull();
    expect(sdkScript).toHaveProperty('async', true);
    expect(sdkScript).toHaveProperty('fetchPriority', 'high');
    expect(document.querySelector('link[rel="preconnect"][href="https://gateway.sumup.com"]')).not.toBeNull();

    await vi.waitFor(() => expect(firebaseMocks.getConfigValue).toHaveBeenCalledTimes(1));
    const loaded = resources.loadSumUpPaymentWidgetResources();
    sdkScript?.dispatchEvent(new Event('load'));

    await expect(loaded).resolves.toEqual({
      googlePay: {
        merchantId: 'merchant-123',
        merchantName: 'Frontaliere Ticino',
      },
    });
    expect(document.querySelectorAll('script[src="https://gateway.sumup.com/gateway/ecom/card/v2/sdk.js"]')).toHaveLength(1);
    // The key read at preload is reused: the form does not ask for it again.
    expect(firebaseMocks.getConfigValue).toHaveBeenCalledTimes(1);
    expect(firebaseMocks.getConfigValue).toHaveBeenCalledWith('SUMUP_GOOGLE_PAY_MERCHANT_ID');
  });

  it('opens the preconnects the card form needs', async () => {
    const resources = await import('@/services/sumUpPaymentWidgetResources');

    resources.preloadSumUpPaymentWidgetResources();

    for (const origin of [
      'https://gateway.sumup.com',
      'https://api.sumup.com',
      'https://js.sumup.com',
      'https://static.sumup.com',
    ]) {
      expect(document.querySelectorAll(`link[rel="preconnect"][href="${origin}"]`)).toHaveLength(1);
    }
    resources.preloadSumUpPaymentWidgetResources();
    expect(document.querySelectorAll('link[rel="preconnect"]')).toHaveLength(4);
  });

  it('does not hold the card form back for a Google Pay key that has not arrived', async () => {
    firebaseMocks.getConfigValue.mockReturnValue(new Promise(() => undefined));
    const resources = await import('@/services/sumUpPaymentWidgetResources');

    const loaded = resources.loadSumUpPaymentWidgetResources();
    document.querySelector('script[src="https://gateway.sumup.com/gateway/ecom/card/v2/sdk.js"]')
      ?.dispatchEvent(new Event('load'));

    await expect(loaded).resolves.toEqual({ googlePay: undefined });
  });
});
