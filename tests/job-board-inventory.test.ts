import { describe, expect, it } from 'vitest';
import { isListingInventoryJob, normalizeListingIdentity, selectJobBoardInventory } from '../services/jobBoardInventory';
import {
  dedupeListingInventoryById,
  hasReliableListingIdentity,
} from '../scripts/lib/listing-inventory-identity.mjs';

const valid = { id: 'one', title: 'Ingegnere', company: 'Esempio SA', canton: 'ZH', location: 'Zürich' };

describe('shared job listing eligibility', () => {
  it('requires a real title and company but not a description or locality', () => {
    expect(isListingInventoryJob(valid)).toBe(true);
    expect(isListingInventoryJob({ ...valid, location: undefined })).toBe(true);
    for (const job of [null, undefined, false, {}, { ...valid, company: undefined },
      { ...valid, company: '  ' }, { ...valid, title: '' }, { ...valid, title: 4 }]) {
      expect(isListingInventoryJob(job)).toBe(false);
    }
  });

  it('preserves foreign-city exclusions, Swiss exceptions and locality precedence', () => {
    expect(isListingInventoryJob({ ...valid, location: 'London' })).toBe(false);
    expect(isListingInventoryJob({ ...valid, location: 'Zürich', addressLocality: 'London' })).toBe(false);
    expect(isListingInventoryJob({ ...valid, location: 'London', addressLocality: 'Zürich' })).toBe(true);
    for (const location of ['Münchenstein', 'Münchenbuchsee', 'Münchenwiler', 'Romanshorn', 'Romandie']) {
      expect(isListingInventoryJob({ ...valid, location })).toBe(true);
    }
  });

  it('keeps a stable fallback identity and route before locale flattening', () => {
    const raw = { title: 'Cuoco', company: 'Acme' };
    expect(normalizeListingIdentity(raw)).toMatchObject({ ...raw, id: expect.stringMatching(/^listing-[a-f0-9]{64}$/), slug: 'cuoco-acme-ticino' });
    expect(normalizeListingIdentity(raw).id).not.toBe(normalizeListingIdentity({ ...raw, location: 'Zürich' }).id);
    const unsafe = normalizeListingIdentity({ title: 'Developer (m/f/d) #1?'.repeat(30), company: 'Acme' });
    expect(unsafe.id).toMatch(/^listing-[a-f0-9]{64}$/);
    expect(normalizeListingIdentity({ ...raw, slug: 'existing' })).toMatchObject({ id: 'existing', slug: 'existing' });
  });

  it('uses source identity when location is absent and retains unidentified rows for route ownership', () => {
    const raw = { title: 'Cuoco', company: 'Acme' };
    const fromFirstSource = normalizeListingIdentity({ ...raw, sourceIdentity: 'url:https://jobs.example/a' });
    const fromSecondSource = normalizeListingIdentity({ ...raw, sourceIdentity: 'url:https://jobs.example/b' });
    const sameCityFromFirstSource = normalizeListingIdentity({
      ...raw,
      location: 'Lugano',
      sourceIdentity: 'url:https://jobs.example/city-a',
    });
    const sameCityFromSecondSource = normalizeListingIdentity({
      ...raw,
      location: 'Lugano',
      sourceIdentity: 'url:https://jobs.example/city-b',
    });
    const ambiguousFirst = normalizeListingIdentity(raw);
    const ambiguousSecond = normalizeListingIdentity({ ...raw, salaryMin: 70_000 });

    expect(fromFirstSource.id).not.toBe(fromSecondSource.id);
    expect(sameCityFromFirstSource.id).not.toBe(sameCityFromSecondSource.id);
    expect(hasReliableListingIdentity(ambiguousFirst)).toBe(false);
    expect(dedupeListingInventoryById([ambiguousFirst, ambiguousSecond])).toEqual([
      ambiguousFirst,
      ambiguousSecond,
    ]);
    expect(selectJobBoardInventory([ambiguousFirst, ambiguousSecond], '_AGGREGATE_')).toHaveLength(2);
  });

  it('deduplicates eligible members without mutating the input and keeps listing-only jobs', () => {
    const jobs = Object.freeze([valid, { ...valid, id: 'missing', company: '' }, valid,
      { ...valid, id: 'other', canton: 'TI' }]);
    expect(selectJobBoardInventory(jobs, 'ZH')).toEqual([valid]);
    expect(selectJobBoardInventory(jobs, '_AGGREGATE_')).toHaveLength(2);
    expect(jobs).toHaveLength(4);
    expect(selectJobBoardInventory([], 'ZH')).toEqual([]);
    expect(selectJobBoardInventory([{ ...valid, canton: 'BL' }, { ...valid, id: 'bs', canton: 'BS' }], 'BASILEA')).toHaveLength(2);
  });

  it('deduplicates a national inventory by stable ID while preserving first-row ownership', () => {
    const first = { ...valid, id: 'stable-job', canton: 'TI' };
    const duplicate = { ...first, slug: 'older-route', canton: 'ZH', location: 'Zürich' };
    const survivor = { ...valid, id: 'other-job', canton: 'GR' };

    expect(dedupeListingInventoryById([first, duplicate, survivor])).toEqual([first, survivor]);
  });
});
