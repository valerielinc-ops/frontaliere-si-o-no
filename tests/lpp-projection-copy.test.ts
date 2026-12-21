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
});
