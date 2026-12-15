import { beforeEach, describe, expect, it, vi } from 'vitest';

const firebaseMocks = vi.hoisted(() => ({
  getConfigValue: vi.fn(),
}));
const resourceMocks = vi.hoisted(() => ({
  preloadSumUpPaymentWidgetResources: vi.fn(),
}));

vi.mock('@/services/firebase', () => firebaseMocks);
vi.mock('@/services/sumUpPaymentWidgetResources', () => resourceMocks);
vi.mock('@/components/community/SumUpPaymentWidget', () => ({ default: () => null }));

import { preloadSumUpPaymentWidget } from '@/components/community/preloadSumUpPaymentWidget';

beforeEach(() => {
  firebaseMocks.getConfigValue.mockReset().mockResolvedValue('stripe');
  resourceMocks.preloadSumUpPaymentWidgetResources.mockReset();
});

describe('preloadSumUpPaymentWidget', () => {
  it('does not request SumUp resources when Remote Config selects Stripe', async () => {
    await preloadSumUpPaymentWidget();

    expect(firebaseMocks.getConfigValue).toHaveBeenCalledExactlyOnceWith('ASSISTED_APPLICATION_PAYMENT_PROVIDER');
    expect(resourceMocks.preloadSumUpPaymentWidgetResources).not.toHaveBeenCalled();
  });

  it('starts SumUp resources when Remote Config selects SumUp', async () => {
    firebaseMocks.getConfigValue.mockResolvedValue(' SumUp ');

    await preloadSumUpPaymentWidget();

    expect(resourceMocks.preloadSumUpPaymentWidgetResources).toHaveBeenCalledOnce();
  });

  it('preloads an existing SumUp order even if the current provider hint changed', async () => {
    await preloadSumUpPaymentWidget('sumup');

    expect(firebaseMocks.getConfigValue).not.toHaveBeenCalled();
    expect(resourceMocks.preloadSumUpPaymentWidgetResources).toHaveBeenCalledOnce();
  });
});
