import { describe, expect, it } from 'vitest';
import { formatLppProjectionRateCopyParams } from '@/services/lppProjectionCopy';

describe('parametri della spiegazione rendimento LPP', () => {
  it('mantiene il tasso scelto distinto dal minimo legale pubblicato', () => {
    expect(formatLppProjectionRateCopyParams({ lppInterestRate: 3.5 }, 'en')).toEqual({
      rate: '3.5',
      minimumRate: '1.25',
      year: 2026,
    });

    expect(formatLppProjectionRateCopyParams({ lppInterestRate: 1.25 }, 'de')).toEqual({
      rate: '1,25',
      minimumRate: '1,25',
      year: 2026,
    });
  });

  it.each([
    ['en', '1.234', '1.25'],
    ['it', '1,234', '1,25'],
    ['de', '1,234', '1,25'],
    ['fr', '1,234', '1,25'],
  ])('preserva 1.234 nel locale %s senza arrotondare la scelta', (locale, selectedRate, minimumRate) => {
    expect(formatLppProjectionRateCopyParams({ lppInterestRate: 1.234 }, locale)).toEqual({
      rate: selectedRate,
      minimumRate,
      year: 2026,
    });
  });
});
