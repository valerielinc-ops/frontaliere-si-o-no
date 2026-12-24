import { describe, expect, it } from 'vitest';

import { AGGREGATE_KEY } from '@/build-plugins/shared/cantonSection';
import { createRelatedJobSelector } from '@/build-plugins/shared/relatedJobSelection';

type Job = { slug: string; canton: string; sector: string | null; location: string };

const job = (slug: string, canton: string, sector: string | null, location: string): Job => ({ slug, canton, sector, location });
const many = (count: number, canton: string, sector: string | null, location: string): Job[] =>
  Array.from({ length: count }, (_, index) => job(`${canton}-${sector}-${location}-${index}`, canton, sector, location));
const selectorFor = (jobs: Job[]) => createRelatedJobSelector(jobs, ({ canton, sector }) => ({ canton, sector }));

describe('related jobs of a job page', () => {
  it('stays in the same canton and sector when they can fill the list', () => {
    const physio = job('physio-dietikon', 'ZH', 'fisioterapisti', 'Dietikon');
    const selector = selectorFor([
      physio,
      ...many(40, 'TI', 'fisioterapisti', 'Lugano'),
      ...many(10, 'ZH', 'fisioterapisti', 'Zürich'),
      ...many(40, 'ZH', 'banca', 'Dietikon'),
    ]);
    const related = selector.select(physio, 12345);
    expect(related).toHaveLength(6);
    expect(related.every((entry) => entry.canton === 'ZH' && entry.sector === 'fisioterapisti')).toBe(true);
    expect(new Set(related.map((entry) => entry.slug)).size).toBe(6);
  });

  it('completes a short sector with the same town, then the same canton', () => {
    const source = job('source', 'UR', 'energia', 'Altdorf');
    const related = selectorFor([
      source,
      job('same-sector', 'UR', 'energia', 'Erstfeld'),
      ...many(2, 'UR', 'banca', 'Altdorf'),
      ...many(20, 'UR', 'hotel', 'Andermatt'),
      ...many(20, 'ZH', 'energia', 'Zürich'),
    ]).select(source, 7);
    expect(related[0].slug).toBe('same-sector');
    expect(related.slice(1, 3).map((entry) => entry.location)).toEqual(['Altdorf', 'Altdorf']);
    expect(related.slice(3).every((entry) => entry.location === 'Andermatt')).toBe(true);
    expect(related).toHaveLength(6);
  });

  it('never links another canton, even when its own cannot fill the list', () => {
    const source = job('source', 'APPENZELLO', 'orologeria', 'Herisau');
    const related = selectorFor([
      source,
      job('neighbor', 'APPENZELLO', 'hotel', 'Appenzell'),
      ...many(3, 'NE', 'orologeria', 'Le Locle'),
      ...many(30, 'NE', 'banca', 'Neuchâtel'),
    ]).select(source, 99);
    expect(related.map((entry) => entry.slug)).toEqual(['neighbor']);
  });

  it('returns nothing when the trade exists only in other cantons', () => {
    const source = job('source', 'UR', 'orologeria', 'Altdorf');
    const related = selectorFor([source, ...many(9, 'NE', 'orologeria', 'Le Locle')]).select(source, 11);
    expect(related).toEqual([]);
  });

  it('does not treat unclassified jobs as one shared trade', () => {
    const source = job('source', 'ZG', null, 'Zug');
    const related = selectorFor([source, ...many(8, 'GE', null, 'Genève')]).select(source, 3);
    expect(related).toEqual([]);
  });

  it('starts an unclassified job from its town, then from its canton', () => {
    const source = job('source', 'ZG', null, 'Zug');
    const related = selectorFor([
      source,
      ...many(20, 'ZG', null, 'Baar'),
      ...many(6, 'ZG', 'banca', 'Zug'),
      ...many(20, 'ZG', 'banca', 'Cham'),
    ]).select(source, 3);
    expect(related.map((entry) => entry.location)).toEqual(['Zug', 'Zug', 'Zug', 'Baar', 'Baar', 'Baar']);
  });

  it('keeps the unclassified jobs of a large canton reachable', () => {
    const unclassified = many(60, 'ZH', null, 'Zürich');
    const selector = selectorFor([...unclassified, ...many(400, 'ZH', 'banca', 'Zürich')]);
    const linked = new Set<string>();
    unclassified.forEach((entry, index) => {
      selector.select(entry, Math.imul(index + 1, 2654435761) >>> 0).forEach(({ slug }) => linked.add(slug));
    });
    expect(unclassified.filter(({ slug }) => linked.has(slug)).length).toBeGreaterThan(50);
  });

  it('gives a job without a known canton its own trade anywhere, before other such jobs', () => {
    const source = job('source', AGGREGATE_KEY, 'infermieri', 'Svizzera');
    const pool = [
      source,
      ...many(9, AGGREGATE_KEY, 'banca', 'Remote'),
      ...many(4, 'ZH', 'infermieri', 'Zürich'),
      ...many(4, 'TI', 'infermieri', 'Lugano'),
    ];
    expect(selectorFor(pool).select(source, 5).map((entry) => entry.sector)).toEqual(Array(6).fill('infermieri'));
    // Nor does it take a place among the jobs of a canton that can fill its list.
    const lugano = many(8, 'TI', 'banca', 'Lugano');
    expect(selectorFor([...pool, ...lugano]).select(lugano[0], 5).every((entry) => entry.canton === 'TI')).toBe(true);
  });

  it('spreads links over the whole pool and repeats the pick for the same seed', () => {
    const pool = many(60, 'BE', 'medici', 'Bern');
    const selector = selectorFor(pool);
    const linked = new Set<string>();
    pool.forEach((entry, index) => {
      const seed = Math.imul(index + 1, 2654435761) >>> 0;
      const related = selector.select(entry, seed);
      expect(related.map(({ slug }) => slug)).not.toContain(entry.slug);
      expect(selector.select(entry, seed)).toEqual(related);
      related.forEach(({ slug }) => linked.add(slug));
    });
    expect(linked.size).toBeGreaterThan(55);
  });

  it('releases every index', () => {
    const selector = selectorFor(many(3, 'BE', 'medici', 'Bern'));
    selector.clear();
    expect([selector.byCategory.size, selector.byLocation.size, selector.byCanton.size]).toEqual([0, 0, 0]);
  });
});
