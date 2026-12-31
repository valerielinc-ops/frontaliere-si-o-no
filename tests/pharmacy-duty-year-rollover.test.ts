// @vitest-environment node
import { readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import catalogueJson from '../data/pharmacy-duties-geneva-catalogue.json';
import genevaSources from '../data/pharmacy-duties-geneva-sources.json';
import { buildGenevaDutyDatasets } from '../scripts/import-pharmacy-duties-geneva.mjs';
import { importSwissCantonPharmacyDuties } from '../scripts/import-pharmacy-duties-swiss-cantons.mjs';

// Le date sono fisse perche' il soggetto del test e' proprio il passaggio
// 2026 -> 2027: ogni caso porta con se' il proprio «adesso».
const fixture = (name: string) => readFileSync(new URL(`./fixtures/pharmacy-duties/${name}/source.html`, import.meta.url), 'utf8');
const GENEVA_2026 = fixture('geneva');
const BASEL = fixture('basel-stadt');
const ZURICH = fixture('zurich');
const GENEVA_2027 = GENEVA_2026
  .replaceAll('Pharmacies de garde 2026', 'Pharmacies de garde 2027')
  .replace('samedi 31 octobre au vendredi 6 novembre 2026', 'samedi 30 octobre au vendredi 5 novembre 2027')
  .replace('samedi 15 août au vendredi 21 août 2026', 'samedi 26 décembre au vendredi 1 janvier 2027');
const GENEVA_BOTH = GENEVA_2027
  .replaceAll('Pharmacies de garde 2027', 'Pharmacies de garde 2026&nbsp;&#8211; 2027');

const DAY_MS = 86_400_000;
const CATALOGUE = catalogueJson.pharmacies as unknown[];

function geneva(html: string, attemptedAt: string) {
  return buildGenevaDutyDatasets({ sourceData: genevaSources, html, attemptedAt, catalogue: CATALOGUE });
}

function urlOf(input: unknown): string {
  return typeof input === 'string' ? input : String((input as { url?: string }).url ?? input);
}

/** Collects the three sources at `at` and asks the site model for `weekStart`. */
async function weekCoverage({ at, now = at, weekStart, genevaHtml }: {
  at: string;
  now?: string;
  weekStart: string;
  genevaHtml: string;
}) {
  const basel = await importSwissCantonPharmacyDuties({ attemptedAt: at, write: false, only: 'BS' });
  const zurich = await importSwissCantonPharmacyDuties({ attemptedAt: at, write: false, only: 'ZH' });
  expect(basel.fetchErrors.baselStadt).toBeNull();
  expect(zurich.fetchErrors.zurich).toBeNull();
  const ge = geneva(genevaHtml, at);
  vi.resetModules();
  vi.doMock('../data/pharmacy-duties-geneva.json', () => ({ default: ge.duties }));
  vi.doMock('../data/pharmacy-duties-geneva-status.json', () => ({ default: ge.status }));
  const { buildSwissCantonDutyCoverage } = await import('../services/pharmacies/swissCantonDuty');
  const result = buildSwissCantonDutyCoverage({
    now: new Date(now),
    weekStart,
    registry: basel.registry as never,
    snapshots: { BS: basel.baselStadtSnapshot, ZH: zurich.zurichSnapshot },
  });
  return {
    diagnostics: result.diagnostics,
    /** Cantons with a pharmacy on duty at the given instant. */
    onDutyAt: (instant: string) => result.operationalCantons
      .filter((canton) => canton.duties.some((duty) => Date.parse(duty.startsAt) <= Date.parse(instant) && Date.parse(duty.endsAt) > Date.parse(instant)))
      .map((canton) => canton.code),
  };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const { hostname } = new URL(urlOf(input));
    if (hostname === 'www.bs.ch') return new Response(BASEL);
    if (hostname === 'www.avkz.ch') return new Response(ZURICH);
    throw new Error(`unexpected request in test: ${hostname}`);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../data/pharmacy-duties-geneva.json');
  vi.doUnmock('../data/pharmacy-duties-geneva-status.json');
  vi.resetModules();
});

describe('pharmacy duties across the 2026-2027 rollover', () => {
  it.each([
    ['30-12-2026, page still titled 2026', '2026-12-30T12:00:00.000Z', GENEVA_2026],
    ['30-12-2026, page already titled 2027', '2026-12-30T12:00:00.000Z', GENEVA_2027],
    ['30-12-2026, page covering both years', '2026-12-30T12:00:00.000Z', GENEVA_BOTH],
    // 23:30Z of 31 December is already 1 January in Zurich.
    ['first half hour of 2027 in Zurich', '2026-12-31T23:30:00.000Z', GENEVA_2026],
    ['01-01-2027, page still titled 2026', '2027-01-01T08:00:00.000Z', GENEVA_2026],
    ['01-01-2027, page titled 2027', '2027-01-01T08:00:00.000Z', GENEVA_2027],
    ['02-01-2027, page still titled 2026', '2027-01-02T08:00:00.000Z', GENEVA_2026],
    ['02-01-2027, page titled 2027', '2027-01-02T08:00:00.000Z', GENEVA_2027],
    ['02-01-2027, page covering both years', '2027-01-02T08:00:00.000Z', GENEVA_BOTH],
  ])('keeps GE, BS and ZH on duty in January: %s', async (_label, at, genevaHtml) => {
    const newYearWeek = await weekCoverage({ at, weekStart: '2026-12-28', genevaHtml });
    expect(newYearWeek.diagnostics).toEqual([]);
    // A day already over at collection time is no longer an operational duty.
    const ahead = ['2027-01-01T12:00:00.000Z', '2027-01-02T12:00:00.000Z', '2027-01-03T12:00:00.000Z']
      .filter((instant) => Date.parse(instant) > Date.parse(at));
    for (const instant of ahead) {
      expect(newYearWeek.onDutyAt(instant)).toEqual(['BS', 'GE', 'ZH']);
    }
    const nextWeek = await weekCoverage({ at, weekStart: '2027-01-04', genevaHtml });
    expect(nextWeek.onDutyAt('2027-01-06T12:00:00.000Z')).toEqual(['BS', 'GE', 'ZH']);
  });

  it('serves the first hours of 2027 from the last collection of 2026', async () => {
    const week = await weekCoverage({
      at: '2026-12-31T12:30:00.000Z',
      now: '2027-01-01T06:00:00.000Z',
      weekStart: '2026-12-28',
      genevaHtml: GENEVA_2026,
    });
    expect(week.onDutyAt('2027-01-01T06:00:00.000Z')).toEqual(['BS', 'GE', 'ZH']);
  });

  it('never extrapolates the dated Geneva rota: only the undated 24/7 service goes past the published year', () => {
    const { duties } = geneva(GENEVA_2026, '2027-01-02T08:00:00.000Z');
    const rows = duties.duties as Array<{ pharmacyId: string; startsAt: string }>;
    const from2027 = rows.filter((row) => Date.parse(row.startsAt) >= Date.parse('2026-12-31T23:00:00.000Z'));
    expect(from2027.length).toBeGreaterThan(0);
    expect(new Set(from2027.map((row) => row.pharmacyId))).toEqual(new Set(['ge-pharma24']));
  });

  it('reads a dated Geneva window that crosses New Year without repeating the start year', () => {
    const { duties } = geneva(GENEVA_2027, '2027-01-01T08:00:00.000Z');
    const plaza = (duties.duties as Array<{ pharmacyId: string; startsAt: string }>)
      .filter((row) => row.pharmacyId === 'ge-pharmacie-plaza')
      .map((row) => row.startsAt.slice(0, 10));
    expect(plaza).toEqual(['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
  });

  it.each([
    ['a page left on 2026 for months', GENEVA_2026, '2027-04-01T08:00:00.000Z'],
    ['a page without a year', GENEVA_2026.replaceAll('Pharmacies de garde 2026', 'Pharmacies de garde'), '2027-01-02T08:00:00.000Z'],
    ['a page titled with non-adjacent years', GENEVA_2026.replaceAll('Pharmacies de garde 2026', 'Pharmacies de garde 2024 - 2026'), '2027-01-02T08:00:00.000Z'],
    ['a page without the 24/7 service', GENEVA_2027.replace('Ouverture 24h/24 et 7j/7', 'Ouverture 08:00 − 20:00'), '2027-01-02T08:00:00.000Z'],
    ['a dated window far beyond the published year', GENEVA_2026.replace('vendredi 21 août 2026', 'vendredi 21 août 2027'), '2026-12-30T12:00:00.000Z'],
  ])('publishes no Geneva duty from %s', (_label, html, at) => {
    const atomic = geneva(html, at);
    expect(atomic.release.state).toBe('not_published');
    expect(atomic.duties.duties).toEqual([]);
    expect((atomic.status as { _errors: string[] })._errors.length).toBeGreaterThan(0);
  });

  it.each([
    ['BS', 'baselStadtSnapshot'],
    ['ZH', 'zurichSnapshot'],
  ] as const)('declares for %s exactly the days it publishes, several weeks past the collection', async (only, key) => {
    const at = '2026-12-30T12:00:00.000Z';
    const snapshot = (await importSwissCantonPharmacyDuties({ attemptedAt: at, write: false, only }))[key];
    const { validFrom, validTo, observedCalendarDays } = snapshot._coverage;
    expect(validFrom).toBe('2026-01-01');
    expect(Date.parse(validTo) - Date.parse(at)).toBeGreaterThan(21 * DAY_MS);
    expect(observedCalendarDays).toBe((Date.parse(validTo) - Date.parse(validFrom)) / DAY_MS + 1);
    expect(snapshot.duties).toHaveLength(observedCalendarDays);
  });
});
