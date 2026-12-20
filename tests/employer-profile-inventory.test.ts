import { describe, expect, it } from 'vitest';
import {
  activeJobDetailInventoryExclusionReason,
  selectEmployerProfileInventory,
} from '../build-plugins/shared/activeJobDetailInventory.mjs';
import {
  buildEmployerProfileRecord,
  groupJobsByEmployerSlug,
} from '../build-plugins/shared/employerProfileRecords.mjs';

const description = Array.from({ length: 60 }, (_, index) => `dettaglio${index}`).join(' ');

function job(id: string, canton: string, location: string) {
  return {
    id,
    slug: `ruolo-${id}`,
    title: `Ruolo ${id}`,
    company: 'Multi Canton Co',
    companyKey: 'multi-canton-co',
    canton,
    location,
    addressLocality: location,
    description,
    salarySource: 'reported',
    currency: 'CHF',
    salaryMin: 80_000,
    salaryMax: 100_000,
  };
}

describe('employer profile inventory', () => {
  it('rejects retired, expired, fixture and non-listing records while retaining miss-streak grace', () => {
    const base = job('base', 'TI', 'Lugano');
    expect(activeJobDetailInventoryExclusionReason(base)).toBeNull();
    expect(activeJobDetailInventoryExclusionReason({ ...base, crawlerMissStreak: 2 })).toBeNull();
    expect(activeJobDetailInventoryExclusionReason({ ...base, expiredAt: '2026-12-18T00:00:00Z' })).toBe('expired');
    expect(activeJobDetailInventoryExclusionReason({ ...base, id: 'fixture-record' })).toBe('fixture');
    expect(activeJobDetailInventoryExclusionReason({ ...base, title: ' ' })).toBe('not-listing');
    expect(activeJobDetailInventoryExclusionReason({
      ...base,
      location: 'London',
      addressLocality: 'London',
    })).toBe('not-listing');
    expect(activeJobDetailInventoryExclusionReason({
      ...base,
      sourceUrl: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
    })).toBe('retired');
  });

  it('deduplicates stable ids once across the all-canton union before deriving profile facts', () => {
    const ti = job('ti-1', 'TI', 'Lugano');
    const zh = job('zh-1', 'ZH', 'Zürich');
    const gr = job('gr-1', 'GR', 'Chur');
    const expiredTi = { ...ti, expiredAt: 'expired-by-archive' };
    const retiredUrl = 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571';
    const retiredTi = { ...ti, sourceUrl: retiredUrl, url: retiredUrl };
    const duplicateTi = { ...ti, slug: 'stale-route-for-same-posting', location: 'Bellinzona', addressLocality: 'Bellinzona' };
    const selected = selectEmployerProfileInventory([expiredTi, retiredTi, ti, zh, gr, duplicateTi]);

    expect(selected).toEqual([ti, zh, gr]);
    const group = groupJobsByEmployerSlug(selected).get('multi-canton-co');
    expect(group).toHaveLength(3);
    const built = buildEmployerProfileRecord('multi-canton-co', group, {
      salarySummary: () => ({ medianChf: 90_000, sampleCount: 3 }),
      trend: null,
    });
    expect(built?.record).toMatchObject({
      activeJobs: 3,
      cantons: [{ name: 'GR', count: 1 }, { name: 'TI', count: 1 }, { name: 'ZH', count: 1 }],
      cities: [{ name: 'Chur', count: 1 }, { name: 'Lugano', count: 1 }, { name: 'Zürich', count: 1 }],
    });
  });

  it('does not count jobs that the shared active-detail source-text gate cannot advertise', () => {
    const active = job('active', 'TI', 'Lugano');
    const thin = { ...job('thin', 'TI', 'Locarno'), description: 'Poche parole.' };
    expect(selectEmployerProfileInventory([active, thin])).toEqual([active]);
  });
});
