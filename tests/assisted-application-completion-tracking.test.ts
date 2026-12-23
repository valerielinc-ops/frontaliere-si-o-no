import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ track: vi.fn(), suppress: vi.fn(() => false), ga4: vi.fn() }));
vi.mock('../services/analytics', () => ({ Analytics: { trackExperimentEvent: mocks.ga4 } }));
vi.mock('../services/assistedApplicationExperiment', () => ({
  ASSISTED_APPLICATION_PRICE_EUR_CENTS: 299,
  trackAssistedApplicationEvent: mocks.track,
  shouldSuppressAssistedApplicationEvent: mocks.suppress,
}));

const context = { variant: 'assisted_application' as const, jobId: 'job-test', companyId: 'company-test', price_eur_cents: 299 };
let storage: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.suppress.mockReturnValue(false);
  storage = new Map();
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
});
afterEach(() => vi.unstubAllGlobals());

const load = () => import('../services/assistedApplicationCompletionTracking');

describe('assisted paid-order funnel deduplication', () => {
  it('emits each order once and keeps its price/attribution intact', async () => {
    const { trackAssistedApplicationCompletionOnce: track } = await load();
    expect(track('order-one', context)).toBe(true);
    expect(track('order-one', context)).toBe(false);
    expect(track('order-two', context)).toBe(true);
    expect(mocks.track).toHaveBeenCalledTimes(2);
    expect(mocks.track).toHaveBeenCalledWith('checkout_completed', context);
  });

  it('sends the GA4 purchase once per order, next to checkout_completed, with the public price', async () => {
    const { trackAssistedApplicationCompletionOnce: track } = await load();
    track('order-one', context);
    track('order-one', context);
    // Not the amount of the order: the public price of the way it was paid.
    track('order-later', { ...context, price_eur_cents: 599 });
    track('order-other-amount', { ...context, price_eur_cents: 150 });
    expect(mocks.ga4.mock.calls.map(([name, params]) => [name, params.transaction_id, params.value])).toEqual([
      ['purchase', 'order-one', 2.99],
      ['purchase', 'order-later', 5.99],
      ['purchase', 'order-other-amount', 2.99],
    ]);
    expect(mocks.ga4.mock.calls[0][1]).toEqual({
      transaction_id: 'order-one',
      value: 2.99,
      currency: 'EUR',
      items: [{ item_id: 'assisted_application', item_name: 'Assisted application', price: 2.99, quantity: 1 }],
    });
  });

  it('sends no purchase for suppressed traffic or for an order already counted before the reload', async () => {
    mocks.suppress.mockReturnValue(true);
    (await load()).trackAssistedApplicationCompletionOnce('order-one', context);
    expect(mocks.ga4).not.toHaveBeenCalled();
    mocks.suppress.mockReturnValue(false);
    storage.set('frontaliere_assisted_completion_v1:order-one', '1');
    vi.resetModules();
    (await load()).trackAssistedApplicationCompletionOnce('order-one', context);
    expect(mocks.ga4).not.toHaveBeenCalled();
  });

  it('does not emit an old paid order again after the page/module reloads', async () => {
    (await load()).trackAssistedApplicationCompletionOnce('order-one', context);
    vi.resetModules();
    expect((await load()).trackAssistedApplicationCompletionOnce('order-one', context)).toBe(false);
    expect(mocks.track).toHaveBeenCalledOnce();
  });

  it('does not consume the marker for suppressed automated traffic', async () => {
    const { trackAssistedApplicationCompletionOnce: track } = await load();
    mocks.suppress.mockReturnValue(true);
    expect(track('order-one', context)).toBe(false);
    expect(storage.size).toBe(0);
    mocks.suppress.mockReturnValue(false);
    expect(track('order-one', context)).toBe(true);
    expect(mocks.track).toHaveBeenCalledOnce();
  });

  it('retains page-local deduplication when browser storage is denied', async () => {
    Object.defineProperty(window, 'localStorage', { get: () => { throw new Error('denied'); } });
    const { trackAssistedApplicationCompletionOnce: track } = await load();
    expect(track('order-one', context)).toBe(true);
    expect(track('order-one', context)).toBe(false);
    expect(mocks.track).toHaveBeenCalledOnce();
  });

  it('does not persist a completion when the emitter throws', async () => {
    const { trackAssistedApplicationCompletionOnce: track } = await load();
    mocks.track.mockImplementationOnce(() => { throw new Error('emitter-failed'); });
    expect(() => track('order-one', context)).toThrow('emitter-failed');
    expect(storage.size).toBe(0);
    expect(track('order-one', context)).toBe(true);
  });
});
