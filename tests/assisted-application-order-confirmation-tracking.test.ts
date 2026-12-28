import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ track: vi.fn(), suppress: vi.fn(() => false) }));
vi.mock('../services/assistedApplicationExperiment', () => ({
  trackAssistedApplicationEvent: mocks.track,
  shouldSuppressAssistedApplicationEvent: mocks.suppress,
}));

const context = {
  variant: 'assisted_application' as const,
  jobId: 'job-test',
  companyId: 'company-test',
  source: 'paste_link',
  price_variant: 'discount_percent' as const,
  payment_provider: 'sumup',
  payment_option: 'now',
  price_eur_cents: 399,
};
const paid = { paymentStatus: 'paid' };
const registered = {
  paymentStatus: 'authorized',
  paymentOption: 'on_submission',
  cardSetup: { status: 'authorized' },
};
let storage: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.suppress.mockReturnValue(false);
  storage = new Map();
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
});
afterEach(() => vi.unstubAllGlobals());

const load = () => import('../services/assistedApplicationOrderConfirmationTracking');

describe('backend-confirmed assisted order measurement', () => {
  it('accepts paid orders and backend-authorized card registration only', async () => {
    const { isBackendConfirmedAssistedApplicationOrder: confirmed } = await load();
    expect(confirmed(paid)).toBe(true);
    expect(confirmed(registered)).toBe(true);
    expect(confirmed({ paymentStatus: 'authorized', paymentOption: 'on_submission' })).toBe(false);
    expect(confirmed({ paymentStatus: 'pending', paymentOption: 'on_submission' })).toBe(false);
    expect(confirmed({ paymentStatus: 'charge_failed', paymentOption: 'on_submission' })).toBe(false);
  });

  it('emits the existing event name with experiment context and no payment data', async () => {
    const { trackAssistedApplicationOrderConfirmedOnce: track } = await load();
    expect(track('paid-order', paid, context)).toBe(true);
    expect(track('registered-order', registered, context)).toBe(true);
    expect(mocks.track.mock.calls.map(([name, payload]) => [name, payload])).toEqual([
      ['assisted_application_order_confirmed', {
        variant: 'assisted_application', jobId: 'job-test', companyId: 'company-test', source: 'paste_link', price_variant: 'discount_percent',
      }],
      ['assisted_application_order_confirmed', {
        variant: 'assisted_application', jobId: 'job-test', companyId: 'company-test', source: 'paste_link', price_variant: 'discount_percent',
      }],
    ]);
  });

  it('does not count pending or unverified card state', async () => {
    const { trackAssistedApplicationOrderConfirmedOnce: track } = await load();
    expect(track('pending-order', { paymentStatus: 'pending', paymentOption: 'now' }, context)).toBe(false);
    expect(track('unverified-card', { paymentStatus: 'authorized', paymentOption: 'on_submission' }, context)).toBe(false);
    expect(mocks.track).not.toHaveBeenCalled();
    expect(storage.size).toBe(0);
  });

  it('deduplicates remounts for a bounded 30-day marker', async () => {
    const { trackAssistedApplicationOrderConfirmedOnce: track } = await load();
    expect(track('retry-order', paid, context)).toBe(true);
    const marker = storage.get('frontaliere_assisted_order_confirmed_v1:retry-order');
    expect(Number(marker)).toBeGreaterThan(Date.now());
    expect(Number(marker) - Date.now()).toBeLessThanOrEqual(30 * 24 * 60 * 60 * 1000);
    expect(Number(marker) - Date.now()).toBeGreaterThan(30 * 24 * 60 * 60 * 1000 - 1000);

    vi.resetModules();
    expect((await load()).trackAssistedApplicationOrderConfirmedOnce('retry-order', paid, context)).toBe(false);
    expect(mocks.track).toHaveBeenCalledOnce();
  });

  it('fails closed for this measurement when durable deduplication is unavailable', async () => {
    Object.defineProperty(window, 'localStorage', { get: () => { throw new Error('denied'); } });
    const { trackAssistedApplicationOrderConfirmedOnce: track } = await load();
    expect(track('private-order', paid, context)).toBe(false);
    expect(mocks.track).not.toHaveBeenCalled();
  });
});
