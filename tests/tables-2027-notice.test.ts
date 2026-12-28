import { describe, expect, it } from 'vitest';
import { tables2027Notice } from '../services/fisco/tables2027Notice';
import { defaultTicinoCalculatorTaxYear } from '../services/ticinoTariffYear';

describe('2027 calculator tariff notice', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('announces the transition in %s up to the start of 2027 in Ticino', locale => {
    const before = defaultTicinoCalculatorTaxYear(new Date('2026-12-31T22:59:59Z'));
    const after = defaultTicinoCalculatorTaxYear(new Date('2026-12-31T23:00:00Z'));
    const scheduled = tables2027Notice(locale, before);
    const effective = tables2027Notice(locale, after);
    expect(scheduled.effective).toMatch(/1.+2027/);
    expect(scheduled.transition).toContain('2026');
    expect(effective.effective).toBe(scheduled.effective);
    expect(effective.transition).toBeUndefined();
    expect(scheduled.href).toMatch(/2027\/$/);
  });
});
