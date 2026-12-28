/**
 * Dataset-level coherence coverage for data/municipalities.ts and the
 * fiscal-guide builder that consumes it (issue #4922 population-placeholder
 * fix). Complements tests/fiscal-municipality-pages.test.ts (which covers
 * the render layer) and tests/municipality-plausibility-guard.test.ts
 * (which covers the shared guard in isolation) — this file is the one that
 * fails if data/municipalities.ts itself regresses back to placeholder
 * data, or if data/fiscal-municipalities.json drifts from its source.
 *
 * Reads the LIVE data/municipalities.ts via the builder's own exported
 * parse/build functions (never a hardcoded copy of counts), so a future
 * edit to the source data is checked automatically, not just today's fix.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  buildDataset,
  parseMunicipalities,
  CORRIDOR_PROVINCES,
  MIN_POPULATION,
  MAX_DISTANCE_KM,
  RENT_MAX_VALUE_SHARE,
  RENT_MAX_VALUE_COHORT,
  RENT_MIN_DISTINCT_VALUES,
} from '../scripts/build-fiscal-municipalities.mjs';
import { buildMunicipality } from '../scripts/geocode-municipalities.mjs';
import { distanceToSwissBorderKm } from '../scripts/lib/swiss-canton-geo.mjs';
import {
  assertPlausibleDistribution,
  assertDistinctValueFloor,
  MIN_PLAUSIBLE_POPULATION,
  MAX_PLAUSIBLE_POPULATION,
} from '../scripts/lib/municipality-plausibility-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'data', 'municipalities.ts');
const JSON_OUT = path.join(ROOT, 'data', 'fiscal-municipalities.json');

const tsSource = fs.readFileSync(SRC, 'utf-8');
const all = parseMunicipalities(tsSource);
const dataset = buildDataset(all);
const corridorRecords = [...dataset.aboveFloor, ...dataset.belowFloor];
const PLACEHOLDER_POPULATION = 2000;

describe('municipality border distances (#23915)', () => {
  it('recomputes a stored distance while retaining curated data', () => {
    const coords = { lat: 45.9257, lng: 8.5528 };
    const existing = {
      ...coords, distanceKm: 999, irpefAddizionale: 0.7,
      avgRentMonthly: 500, population: 30000, fascia: '1A',
    };
    const entry = { name: 'Verbania', province: 'VB', hasFascia1: true, hasFascia1A: true };
    expect(buildMunicipality(entry, coords, existing)).toMatchObject({
      ...existing, distanceKm: 19,
    });
  });

  it('matches the swisstopo geometry for every published municipality', () => {
    expect(all).toHaveLength(518);
    for (const m of all) {
      const distance = distanceToSwissBorderKm(m);
      expect(distance).not.toBeNull();
      expect(m.distanceKm, m.name).toBe(Math.round(distance as number));
    }
  });

  it('keeps Stresa at its original slug in the below-floor dataset', () => {
    expect(dataset.aboveFloor.some((m) => m.slug === 'stresa')).toBe(false);
    expect(dataset.belowFloor.find((m) => m.slug === 'stresa')).toMatchObject({
      name: 'Stresa', population: 5000, distanceKm: 23,
    });
  });

  it('does not admit a comune over 20 km when rounded display distance is 20', () => {
    const meda = all.find((m) => m.name === 'Meda');
    expect(meda).toBeDefined();
    if (!meda) return;

    const unroundedDistance = distanceToSwissBorderKm(meda);
    expect(unroundedDistance).not.toBeNull();
    expect(unroundedDistance as number).toBeGreaterThan(MAX_DISTANCE_KM);
    expect(meda.distanceKm).toBe(MAX_DISTANCE_KM);
    expect(dataset.belowFloor.some((m) => m.slug === 'meda')).toBe(true);
  });
});

describe('data/municipalities.ts — no unreplaced population placeholder (issue #4922)', () => {
  it('parses the full 518-comune dataset (no silent drop)', () => {
    expect(all.length).toBe(518);
  });

  it('no single population value covers an implausible share of the corridor', () => {
    // Real regression test: this call must NOT throw against the live,
    // fixed data/municipalities.ts. Before the #4922 fix, population: 2000
    // covered 417/518 rows (80%) and this same assertion — run against the
    // pre-fix data — throws (see the paired "fails loud" describe below).
    const corridorRaw = all.filter(
      (m) => CORRIDOR_PROVINCES.includes(m.province) && Number.isFinite(m.population),
    );
    expect(() =>
      assertPlausibleDistribution(corridorRaw, { field: 'population', sourceLabel: 'test' }),
    ).not.toThrow();
  });

  it('the placeholder value (2000) is no longer the population of every corridor comune', () => {
    const corridorAll = all.filter((m) => CORRIDOR_PROVINCES.includes(m.province));
    const stillPlaceholder = corridorAll.filter((m) => m.population === PLACEHOLDER_POPULATION);
    // A handful of genuine comuni landing on exactly 2000 by coincidence is
    // plausible; hundreds is the placeholder-default signature #4922 fixed.
    expect(stillPlaceholder.length).toBeLessThan(corridorAll.length * 0.05);
  });

  it('every corridor municipality has a population within the shared plausible range', () => {
    for (const m of all.filter((mm) => CORRIDOR_PROVINCES.includes(mm.province))) {
      expect(m.population, `population for "${m.name}" (${m.province})`).toBeGreaterThanOrEqual(
        MIN_PLAUSIBLE_POPULATION,
      );
      expect(m.population, `population for "${m.name}" (${m.province})`).toBeLessThanOrEqual(
        MAX_PLAUSIBLE_POPULATION,
      );
      expect(Number.isFinite(m.population), `population for "${m.name}" must be a real number`).toBe(true);
      expect(m.population, `population for "${m.name}" must not be zero`).toBeGreaterThan(0);
    }
  });
});

describe('data/municipalities.ts — fails loud against the pre-fix placeholder-dominated shape', () => {
  it('buildDataset() throws the distribution guard when fed a synthetic dataset shaped like the original defect', () => {
    // Reconstructs the pre-#4922 shape WITHOUT depending on git history or
    // any external fixture: same corridor provinces, same ~80% share of
    // rows pinned to the placeholder, same total order of magnitude — this
    // is what data/municipalities.ts looked like before this fix, and
    // proves the guard would have caught it.
    const total = 320;
    const placeholderShare = 0.8;
    const placeholderCount = Math.round(total * placeholderShare);
    const synthetic: Array<Record<string, unknown>> = [];
    for (let i = 0; i < placeholderCount; i++) {
      synthetic.push({
        name: `Placeholder Comune ${i}`,
        province: CORRIDOR_PROVINCES[i % CORRIDOR_PROVINCES.length],
        irpefAddizionale: 0.5,
        distanceKm: 10,
        population: PLACEHOLDER_POPULATION,
      });
    }
    for (let i = placeholderCount; i < total; i++) {
      synthetic.push({
        name: `Real Comune ${i}`,
        province: CORRIDOR_PROVINCES[i % CORRIDOR_PROVINCES.length],
        irpefAddizionale: 0.5,
        distanceKm: 10,
        population: 3000 + i,
      });
    }
    expect(() => buildDataset(synthetic)).toThrow(/implausible distribution/);
    expect(() => buildDataset(synthetic)).toThrow(new RegExp(`population=${PLACEHOLDER_POPULATION}`));
  });
});

describe('fiscal-municipalities floor classification stays correct after the population fix', () => {
  it('every above-floor record actually satisfies the floor (population AND distance) — floor itself untouched', () => {
    expect(MIN_POPULATION).toBe(5000);
    expect(MAX_DISTANCE_KM).toBe(20);
    for (const m of dataset.aboveFloor) {
      expect(m.population, `above-floor population for "${m.name}"`).toBeGreaterThanOrEqual(MIN_POPULATION);
      const unroundedDistance = distanceToSwissBorderKm(m);
      expect(unroundedDistance, `above-floor border distance for "${m.name}"`).not.toBeNull();
      expect(
        unroundedDistance as number,
        `above-floor border distance for "${m.name}"`,
      ).toBeLessThanOrEqual(MAX_DISTANCE_KM);
      expect(CORRIDOR_PROVINCES).toContain(m.province);
    }
  });

  it('every below-floor record actually fails at least one leg of the floor', () => {
    for (const m of dataset.belowFloor) {
      const unroundedDistance = distanceToSwissBorderKm(m);
      expect(unroundedDistance, `below-floor border distance for "${m.name}"`).not.toBeNull();
      const passesFloor =
        m.population >= MIN_POPULATION && (unroundedDistance as number) <= MAX_DISTANCE_KM;
      expect(passesFloor, `below-floor "${m.name}" unexpectedly satisfies the floor`).toBe(false);
    }
  });

  it('has no duplicate slugs across the corridor dataset', () => {
    const slugs = corridorRecords.map((m) => m.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});

describe('data/municipalities.ts — avgRentMonthly cannot get coarser (issue #4545 residual 4)', () => {
  const corridorRaw = all.filter(
    (m) => CORRIDOR_PROVINCES.includes(m.province) && Number.isFinite(m.population),
  );

  function rentCohorts() {
    const counts = new Map<number, number>();
    for (const m of corridorRaw) counts.set(m.avgRentMonthly, (counts.get(m.avgRentMonthly) ?? 0) + 1);
    return counts;
  }

  it('states the baseline this guard ratchets against, so a drift is visible in the diff', () => {
    // Committed state at the time the guard landed: 518 comuni, 32 distinct
    // rent values, widest band 400 on 135 rows (26.1%). These are the numbers
    // the thresholds were chosen from — if they move, the reasoning in
    // scripts/build-fiscal-municipalities.mjs needs re-reading, not silently
    // re-baselining.
    const counts = rentCohorts();
    expect(corridorRaw.length).toBe(518);
    expect(counts.size).toBe(32);
    expect(Math.max(...counts.values())).toBe(135);
  });

  it('no single rent value covers more than the committed ceiling of comuni', () => {
    // The guard the fix is really about: 550 sits on 118 comuni today. A mass
    // re-assignment onto one band — the placeholder signature #4922 fixed for
    // `population` — pushes some cohort past 155 and fails the build.
    const worst = Math.max(...rentCohorts().values());
    expect(worst).toBeLessThanOrEqual(RENT_MAX_VALUE_COHORT);
    expect(worst / corridorRaw.length).toBeLessThanOrEqual(RENT_MAX_VALUE_SHARE);
    expect(() =>
      assertPlausibleDistribution(corridorRaw, {
        field: 'avgRentMonthly',
        maxShare: RENT_MAX_VALUE_SHARE,
        sourceLabel: 'test',
      }),
    ).not.toThrow();
  });

  it('the ceiling is above the committed worst band — a guard that fails on day one is not a guard', () => {
    // Deliberate: any ceiling at or below today's 135-comune band could only
    // be satisfied by inventing per-comune variety (the exact defect) or by
    // deleting the signal. Documented at RENT_MAX_VALUE_SHARE.
    expect(RENT_MAX_VALUE_COHORT).toBeGreaterThan(135);
    // ...but still far under the 80% share the real #4922 placeholder reached.
    expect(RENT_MAX_VALUE_SHARE).toBeLessThan(0.5);
  });

  it('granularity has not collapsed below the committed distinct-value floor', () => {
    expect(() =>
      assertDistinctValueFloor(corridorRaw, {
        field: 'avgRentMonthly',
        minDistinct: RENT_MIN_DISTINCT_VALUES,
        sourceLabel: 'test',
      }),
    ).not.toThrow();
  });

  it('FAILS loud against a synthetic dataset flattened onto one rent band', () => {
    // Proves the protection actually fires: the same corridor with every
    // comune re-stamped to 550, i.e. what a re-introduced placeholder would
    // look like.
    const flattened = corridorRaw.map((m) => ({ ...m, avgRentMonthly: 550 }));
    expect(() =>
      assertPlausibleDistribution(flattened, {
        field: 'avgRentMonthly',
        maxShare: RENT_MAX_VALUE_SHARE,
        sourceLabel: 'test',
      }),
    ).toThrow(/avgRentMonthly=550/);
    expect(() =>
      assertDistinctValueFloor(flattened, {
        field: 'avgRentMonthly',
        minDistinct: RENT_MIN_DISTINCT_VALUES,
        sourceLabel: 'test',
      }),
    ).toThrow(/only 1 distinct value/);
  });

  it('every corridor comune still carries a finite, positive rent (absence is not silently zero)', () => {
    for (const m of corridorRaw) {
      expect(Number.isFinite(m.avgRentMonthly), `rent for "${m.name}"`).toBe(true);
      expect(m.avgRentMonthly, `rent for "${m.name}"`).toBeGreaterThan(0);
    }
  });
});

describe('data/fiscal-municipalities.json — committed JSON matches the live source', () => {
  it('is not stale (re-run node scripts/build-fiscal-municipalities.mjs if this fails)', () => {
    expect(fs.existsSync(JSON_OUT), 'data/fiscal-municipalities.json must be committed').toBe(true);
    const committed = JSON.parse(fs.readFileSync(JSON_OUT, 'utf-8'));
    expect(committed.aboveFloor.length).toBe(dataset.aboveFloor.length);
    expect(committed.belowFloor.length).toBe(dataset.belowFloor.length);
    expect(committed).toEqual(dataset);
  });
});
