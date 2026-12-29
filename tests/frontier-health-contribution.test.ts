import { describe, expect, it } from 'vitest';
import { compareFrontierSsnWithLamal, estimateAnnualFrontierSsnEUR, isFrontierSsnFixed, normalizeFrontierSsnMonthlyEUR, normalizeFrontierSsnRate } from '../services/frontierHealthContribution';

describe('calculator SSN rate input boundary', () => {
  it.each([
    [0, 3],
    [10, 6],
  ])('keeps an entered %i%% rate aligned with the calculated %i%% rate', (enteredRate, normalizedRate) => {
    expect(normalizeFrontierSsnRate(enteredRate)).toBe(normalizedRate);
  });
});

describe('frontier-worker SSN annual limits (DM 14 November 2025, article 1)', () => {
  it.each([
    [5000, 3, 360],
    [10000, 10, 600],
    [30000, 1, 900],
    [30000, Number.NaN, 900],
    [30000, 3, 900],
    [30000, 6, 1800],
    [50000, 6, 2400],
    [100000, 3, 2400],
  ])('net EUR %i at %i%% gives EUR %i for 12 worked months', (salary, rate, amount) => {
    expect(estimateAnnualFrontierSsnEUR(salary, rate)).toBe(amount);
  });
});


describe('reachable SSN/LAMal cost crossing', () => {
  it('does not invent a crossing above the capped maximum', () => {
    const result = compareFrontierSsnWithLamal(100000, 3000, 1.096, 2026);
    expect(result.ssnMax).toBeCloseTo(2400 / 1.096);
    expect(result.verdict).toBe('ssn');
    expect(result.breakevenPct).toBeNull();
  });
  it('finds an interior crossing when both costs are attainable', () => {
    const result = compareFrontierSsnWithLamal(30000, 1500, 1, 2026);
    expect(result.verdict).toBe('depends');
    expect(result.breakevenPct).toBe(5);
  });
  it.each([[5000, 360], [100000, 2400]])('handles a flat range and equality at salary %i', (income, cost) => {
    const result = compareFrontierSsnWithLamal(income, cost, 1, 2026);
    expect(result.ssnMin).toBe(result.ssnMax);
    expect(result.saving).toBe(0);
    expect(result.breakevenPct).toBeNull();
  });
});

// Legge di bilancio 2027: dal 2027 un importo fisso regionale fra 30 e 150 EUR al mese.
describe('fixed SSN contribution from 2027', () => {
  it('starts in 2027 and stays between €30 and €150 a month', () => {
    expect([isFrontierSsnFixed(2026), isFrontierSsnFixed(2027)]).toEqual([false, true]);
    expect([undefined, Number.NaN, 0, 30, 80, 150, 200].map(normalizeFrontierSsnMonthlyEUR)).toEqual([30, 30, 30, 30, 80, 150, 150]);
  });
  it('does not depend on the salary', () => {
    const low = compareFrontierSsnWithLamal(20000, 1200, 1, 2027);
    const high = compareFrontierSsnWithLamal(120000, 1200, 1, 2027);
    expect(high).toEqual(low);
    expect([low.ssnMin, low.ssnMax]).toEqual([360, 1800]);
  });
  it('gives the crossing as a monthly amount in EUR, not as a rate', () => {
    const result = compareFrontierSsnWithLamal(60000, 1000, 1.08, 2027);
    expect(result.verdict).toBe('depends');
    expect(result.breakevenPct).toBeNull();
    expect(result.breakevenMonthlyEUR).toBeCloseTo(90);
  });
  it('an adult LAMal premium always costs more than the maximum contribution', () => {
    const result = compareFrontierSsnWithLamal(60000, 3348, 1.08, 2027);
    expect(result.verdict).toBe('ssn');
    expect(result.breakevenMonthlyEUR).toBeNull();
  });
});
