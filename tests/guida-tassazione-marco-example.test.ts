// The "Marco" worked example on the taxation pillar page
// (/guida-tassazione-frontalieri-2026) was removed by the fiscal review of
// 24 December 2026. It had been recomputed once (#9733), but it left social
// contributions out of the Italian taxable base and so printed an IRPEF balance
// of about EUR 18,300 that no real payslip would show. A new worked example has
// to deduct them and be recomputed from services/calculationService.
import { describe, expect, it } from 'vitest';
import { SECTION_EDITORIAL } from '../build-plugins/editorialContent';

const PAGE = '/guida-tassazione-frontalieri-2026';

describe('taxation guide: no worked example without social contributions', () => {
  it.each(Object.keys(SECTION_EDITORIAL[PAGE]))('%s: no Marco example and no old 2,000-5,000 claim', (locale) => {
    const text = SECTION_EDITORIAL[PAGE][locale].join('\n');
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain('Marco');
    expect(text).not.toMatch(/2[.,]000-5[.,]000/);
  });
});
