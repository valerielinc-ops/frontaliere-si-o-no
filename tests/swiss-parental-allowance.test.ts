import { describe, expect, it } from 'vitest';
import { swissParentalAllowance } from '@/services/swissParentalAllowance';

describe('swissParentalAllowance', () => {
  it('reaches the published maximum at 8,250 francs a month', () => {
    // AHV/IV leaflet 6.02: 8250 × 0.8 ÷ 30 = 220 a day, for 98 days.
    expect(swissParentalAllowance(8250, 'maternity').dailyAllowance).toBeCloseTo(220, 6);
    expect(swissParentalAllowance(8250, 'maternity').totalAllowance).toBeCloseTo(21560, 6);
    expect(swissParentalAllowance(12000, 'maternity').totalAllowance).toBe(21560);
    // Leaflet 6.04 and BSV: at most 3,080 francs for the other parent.
    expect(swissParentalAllowance(12000, 'paternity').totalAllowance).toBe(3080);
  });

  it('pays 80% of the salary below the maximum', () => {
    const result = swissParentalAllowance(6000, 'maternity');
    expect(result.dailyAllowance).toBeCloseTo(160, 6);
    expect(result.totalAllowance).toBeCloseTo(15680, 6);
    expect(result.gapVsSalary).toBeCloseTo(3920, 6);
  });

  it('gives zero without a salary', () => {
    expect(swissParentalAllowance(0, 'maternity')).toEqual({ days: 98, dailyAllowance: 0, totalAllowance: 0, gapVsSalary: 0 });
    expect(swissParentalAllowance(-10, 'paternity').totalAllowance).toBe(0);
  });
});
