import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

/** The edition is chosen from the clock when the module loads. */
async function rateCopyAt(clock: string) {
  vi.useFakeTimers({ now: new Date(clock), toFake: ['Date'] });
  vi.resetModules();
  return (await import('@/services/lppProjectionCopy')).formatLppProjectionRateCopyParams;
}

describe.each([
  { clock: '2026-12-31T23:59:59Z', year: 2026, minimum: 1.25, dot: '1.25', comma: '1,25' },
  { clock: '2027-01-01T00:00:00Z', year: 2027, minimum: 2, dot: '2', comma: '2' },
])('parametri della spiegazione rendimento LPP, $clock', ({ clock, year, minimum, dot, comma }) => {
  it('mantiene il tasso scelto distinto dal minimo legale pubblicato', async () => {
    const format = await rateCopyAt(clock);
    expect(format({ lppInterestRate: 3.5 }, 'en')).toEqual({ rate: '3.5', minimumRate: dot, year });
    expect(format({ lppInterestRate: minimum }, 'de')).toEqual({ rate: comma, minimumRate: comma, year });
  });

  it.each([
    ['en', '1.234', dot],
    ['it', '1,234', comma],
    ['de', '1,234', comma],
    ['fr', '1,234', comma],
  ])('preserva 1.234 nel locale %s senza arrotondare la scelta', async (locale, rate, minimumRate) => {
    const format = await rateCopyAt(clock);
    expect(format({ lppInterestRate: 1.234 }, locale)).toEqual({ rate, minimumRate, year });
  });
});
