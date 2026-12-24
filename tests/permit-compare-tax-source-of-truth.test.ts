import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { getPermitGSwissTaxRate, getPermitBSwissTaxRate } from '@/components/guide/PermitCompare';
import { getTicinoTaxRate } from '@/services/calculationService';

const HERE = dirname(fileURLToPath(import.meta.url));
const PERMIT_COMPARE = resolve(HERE, '../components/guide/PermitCompare.tsx');

/**
 * Issue #5375 — `PermitCompare` carried a SECOND copy of the Ticino A/B barème,
 * calibrated on 7 points against the 20 of `services/calculationService.ts`.
 * Same interpolation algorithm, different tables, so the same gross salary showed
 * one withholding rate in `TaxCreditCalculator`/`WithholdingRatesHub` and another
 * in `PermitCompare` — in production, on the same site, for the same G/B comparison.
 *
 * The golden master below is read from the OFFICIAL AFC tariff for Ticino 2026
 * (tar26ti, tariffs A0N and B0N: row containing income / 12), extracted by an
 * independent script from the raw AFC file, NOT from `PermitCompare` nor from the
 * repo JSON. Since F12 the engine no longer interpolates: `getTicinoTaxRate` reads
 * `data/withholding-tax/ti-2026.json`, so these tests now assert both that the two
 * callers AGREE and that the value is the OFFICIAL one.
 */

// Golden master: rate in PERCENT, from the official AFC TI 2026 tariff (A0N / B0N).
// Hardcoded on purpose — computing them from the repo data at test time would make the
// test agree with any future edit to it instead of pinning the official output.
//
// Coverage rule: every segment of both tables gets BOTH knots and one interior
// (midpoint) sample, plus the two clamps. That density is not cosmetic. The
// "agrees with getTicinoTaxRate" test below is a CONSISTENCY check — it compares two
// callers of the same helper, so a bug inside the shared helper keeps both sides
// equal and slips through. The golden master is the only thing standing under
// `interpolate` itself, and a sparse one has blind spots: an off-by-one that
// skipped the first segment (`let i = 1`) left barème A below CHF 17.000 and barème
// B below CHF 25.000 returning 0, and an earlier version of this file passed it
// because it sampled no income in those bands.
const GOLDEN_A: Array<[number, string]> = [
 [0, '0.000'],
 [8500, '0.500'],
 [17000, '0.200'],
 [21000, '0.700'],
 [25000, '2.000'],
 [27500, '2.600'],
 [30000, '3.200'],
 [35000, '3.700'],
 [40000, '4.700'],
 [45000, '5.800'],
 [50000, '6.800'],
 [55000, '7.700'],
 [60000, '8.400'],
 [70000, '9.900'],
 [80000, '11.200'],
 [90000, '12.300'],
 [100000, '13.100'],
 [110000, '14.000'],
 [120000, '14.900'],
 [125000, '15.300'],
 [130000, '15.700'],
 [132500, '15.800'],
 [135000, '16.000'],
 [137500, '16.200'],
 [140000, '16.400'],
 [145000, '16.800'],
 [150000, '17.100'],
 [165000, '18.200'],
 [180000, '19.100'],
 [190000, '19.700'],
 [200000, '20.300'],
 [225000, '21.400'],
 [250000, '22.500'],
 [275000, '23.500'],
 [300000, '24.300'],
 [400000, '26.700'],
 [500000, '28.300'],
 [750000, '30.300'],
 [1000000, '31.200'],
 [1050000, '31.400'],
];
const GOLDEN_B: Array<[number, string]> = [
 [0, '0.000'],
 [12500, '0.700'],
 [25000, '0.300'],
 [27500, '0.300'],
 [30000, '0.600'],
 [35000, '1.400'],
 [40000, '1.900'],
 [45000, '2.200'],
 [50000, '2.600'],
 [55000, '3.100'],
 [60000, '3.700'],
 [70000, '5.000'],
 [80000, '6.200'],
 [90000, '7.400'],
 [100000, '8.600'],
 [110000, '9.600'],
 [120000, '10.600'],
 [130000, '11.600'],
 [140000, '12.500'],
 [150000, '13.300'],
 [160000, '14.000'],
 [170000, '14.700'],
 [180000, '15.400'],
 [190000, '16.100'],
 [200000, '16.900'],
 [225000, '18.600'],
 [250000, '20.000'],
 [275000, '21.300'],
 [300000, '22.300'],
 [400000, '25.300'],
 [500000, '27.200'],
 [550000, '27.900'],
];

const pct = (fraction: number) => (fraction * 100).toFixed(3);

/** Source with comments stripped — so the prose ABOUT the old table never satisfies a guard. */
function sourceWithoutComments(): string {
 return readFileSync(PERMIT_COMPARE, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('PermitCompare — Ticino barème comes from the single source of truth (#5375)', () => {
 it('permit G rates match the calculationService golden master', () => {
  for (const [income, expected] of GOLDEN_A) {
   expect(pct(getPermitGSwissTaxRate(income, 'old', 2026)), `barème A at CHF ${income}`).toBe(expected);
  }
 });

 it('permit B rates match the calculationService golden master', () => {
  for (const [income, expected] of GOLDEN_B) {
   expect(pct(getPermitBSwissTaxRate(income, 2026)), `barème B at CHF ${income}`).toBe(expected);
  }
 });

 // The anti-divergence property. A re-forked local table passes the golden master
 // only if it reproduces it exactly at every one of these incomes — which a
 // 7-point recalibration cannot do. This sweep is what makes a fork detectable
 // between the golden-master anchor points.
 it('agrees with getTicinoTaxRate at every income from 0 to 300k', () => {
  const mismatches: string[] = [];
  for (let income = 0; income <= 300_000; income += 500) {
   const g = getPermitGSwissTaxRate(income, 'old', 2026);
   const b = getPermitBSwissTaxRate(income, 2026);
   const refG = getTicinoTaxRate(income, 'SINGLE', 0, false).rate;
   const refB = getTicinoTaxRate(income, 'MARRIED', 0, false).rate;
   if (g !== refG) mismatches.push(`A@${income}: ${pct(g)} vs ${pct(refG)}`);
   if (b !== refB) mismatches.push(`B@${income}: ${pct(b)} vs ${pct(refB)}`);
  }
  expect(mismatches.slice(0, 10), 'PermitCompare diverged from calculationService').toEqual([]);
 });

 it('declares no local interpolation table or interpolate helper', () => {
  const src = sourceWithoutComments();
  // Every barème point table in this codebase starts with the [0, 0] origin pair.
  expect(/\[\s*\[\s*0\s*,\s*0\s*\]\s*,/.test(src), 'a local point table was reintroduced').toBe(false);
  expect(/(?:function|const|let|var)\s+interpolate\b/.test(src), 'a local interpolate() was reintroduced').toBe(false);
  expect(src.includes('getTicinoTaxRate'), 'must consume calculationService').toBe(true);
 });

 it('takes the franchigia from @/constants, not a bare literal', () => {
  const src = sourceWithoutComments();
  expect(src.includes('FRANCHIGIA_NUOVI_FRONTALIERI')).toBe(true);
  // Both former sites (`const franchigia = 10000` and `grossEUR - 10000`) are gone.
  expect(/\b10000\b/.test(src), 'a bare 10000 franchigia literal is back').toBe(false);
 });
});
