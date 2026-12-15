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
    expect(firebaseMocks.getConfigValue).toHaveBeenCalledTimes(2);
    expect(firebaseMocks.getConfigValue).toHaveBeenNthCalledWith(1, 'SUMUP_GOOGLE_PAY_MERCHANT_ID');
    expect(firebaseMocks.getConfigValue).toHaveBeenNthCalledWith(2, 'SUMUP_GOOGLE_PAY_MERCHANT_ID');
  });
});
