import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { getRalComparatorSwissTaxRate } from '@/components/calculator/RalComparator';
import { getTicinoTaxRate } from '@/services/calculationService';

const HERE = dirname(fileURLToPath(import.meta.url));
const RAL_COMPARATOR = resolve(HERE, '../components/calculator/RalComparator.tsx');

/**
 * Issue #5374 — `RalComparator` carried a THIRD copy of the Ticino A/B barème
 * (found while fixing the second copy in `PermitCompare`, #5375/#5895),
 * calibrated on 14/12 points against the 20/16 of `services/calculationService.ts`.
 * Same interpolation algorithm, different (sparser) tables — measured divergence
 * up to 0.85pt on barème A and 3.7pt on barème B versus the shared source.
 *
 * The golden master below is read from the OFFICIAL AFC tariff for Ticino 2026
 * (tar26ti, tariffs A0N and B0N, row containing income / 12), extracted by an
 * independent script from the raw AFC file, NOT from `RalComparator` nor from the
 * repo JSON. Same values as `tests/permit-compare-tax-source-of-truth.test.ts`, since
 * both wrappers reduce to `getTicinoTaxRate(income, 'SINGLE'|'MARRIED', 0, false)`.
 * Since F12 the engine no longer interpolates: it reads the official rows.
 */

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
 [135000, '16.000'],
 [140000, '16.400'],
 [150000, '17.100'],
 [165000, '18.200'],
 [180000, '19.100'],
 [200000, '20.300'],
 [225000, '21.400'],
 [250000, '22.500'],
 [300000, '24.300'],
 [500000, '28.300'],
 [1000000, '31.200'],
];
const GOLDEN_B: Array<[number, string]> = [
 [0, '0.000'],
 [12500, '0.700'],
 [25000, '0.300'],
 [30000, '0.600'],
 [40000, '1.900'],
 [50000, '2.600'],
 [55000, '3.100'],
 [60000, '3.700'],
 [70000, '5.000'],
 [80000, '6.200'],
 [100000, '8.600'],
 [120000, '10.600'],
 [140000, '12.500'],
 [160000, '14.000'],
 [180000, '15.400'],
 [200000, '16.900'],
 [250000, '20.000'],
 [300000, '22.300'],
 [500000, '27.200'],
];

const pct = (fraction: number) => (fraction * 100).toFixed(3);

/** Source with comments stripped — so the prose ABOUT the old table never satisfies a guard. */
function sourceWithoutComments(): string {
 return readFileSync(RAL_COMPARATOR, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('RalComparator — Ticino barème comes from the single source of truth (#5374)', () => {
 it('SINGLE (barème A) rates match the calculationService golden master', () => {
  for (const [income, expected] of GOLDEN_A) {
   expect(pct(getRalComparatorSwissTaxRate(income, 'SINGLE', 2026)), `barème A at CHF ${income}`).toBe(expected);
  }
 });

 it('MARRIED (barème B) rates match the calculationService golden master', () => {
  for (const [income, expected] of GOLDEN_B) {
   expect(pct(getRalComparatorSwissTaxRate(income, 'MARRIED', 2026)), `barème B at CHF ${income}`).toBe(expected);
  }
 });

 it('agrees with getTicinoTaxRate at every income from 0 to 300k', () => {
  const mismatches: string[] = [];
  for (let income = 0; income <= 300_000; income += 500) {
   const single = getRalComparatorSwissTaxRate(income, 'SINGLE', 2026);
   const married = getRalComparatorSwissTaxRate(income, 'MARRIED', 2026);
   const refA = getTicinoTaxRate(income, 'SINGLE', 0, false).rate;
   const refB = getTicinoTaxRate(income, 'MARRIED', 0, false).rate;
   if (single !== refA) mismatches.push(`A@${income}: ${pct(single)} vs ${pct(refA)}`);
   if (married !== refB) mismatches.push(`B@${income}: ${pct(married)} vs ${pct(refB)}`);
  }
  expect(mismatches.slice(0, 10), 'RalComparator diverged from calculationService').toEqual([]);
 });

 it('declares no local interpolation table or interpolate helper', () => {
  const src = sourceWithoutComments();
  expect(/\[\s*\[\s*0\s*,\s*0\s*\]\s*,/.test(src), 'a local point table was reintroduced').toBe(false);
  expect(/(?:function|const|let|var)\s+interpolate\b/.test(src), 'a local interpolate() was reintroduced').toBe(false);
  expect(src.includes('getTicinoTaxRate'), 'must consume calculationService').toBe(true);
 });
});
