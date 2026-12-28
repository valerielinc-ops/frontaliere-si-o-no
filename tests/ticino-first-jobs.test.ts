import { describe, expect, it } from 'vitest';
import { splitTicinoFirstJobs, ticinoFirstCountLabel, ticinoFirstEmptyDescription, ticinoFirstSectionCopy } from '../build-plugins/shared/ticinoFirstJobs';

describe('splitTicinoFirstJobs', () => {
  it('moves Ticino jobs from the tail ahead of other cantons and preserves order within groups', () => {
    const jobs = [
      { id: 'other-a', canton: 'ZH', location: 'Zürich' },
      { id: 'ti-a', canton: 'TI', location: 'Lugano' },
      { id: 'unknown', location: 'Unmapped place' },
      { id: 'ti-b', location: 'Bellinzona' },
      { id: 'other-b', canton: 'VD', location: 'Lausanne' },
    ];

    const result = splitTicinoFirstJobs(jobs, 4, 2);

    expect(result.ticino.map((job) => job.id)).toEqual(['ti-a', 'ti-b']);
    expect(result.elsewhere.map((job) => job.id)).toEqual(['other-a', 'unknown', 'other-b']);
    expect(result.visibleTicino.map((job) => job.id)).toEqual(['ti-a', 'ti-b']);
    expect(result.visibleElsewhere.map((job) => job.id)).toEqual(['other-a', 'unknown']);
    expect([...result.visibleTicino, ...result.visibleElsewhere]).toHaveLength(4);
  });

  it('fills the visible list with other Swiss jobs when Ticino has no matches', () => {
    const result = splitTicinoFirstJobs([
      { id: 'unknown', location: 'Unmapped place' },
      { id: 'zh', canton: 'ZH', location: 'Zürich' },
    ], 2, 20);

    expect(result.ticino).toEqual([]);
    expect(result.visibleTicino).toEqual([]);
    expect(result.visibleElsewhere.map((job) => job.id)).toEqual(['unknown', 'zh']);
  });

  it('reports full section totals while applying the Ticino and overall caps', () => {
    const jobs = [
      ...Array.from({ length: 23 }, (_, i) => ({ id: `ti-${i}`, canton: 'TI', location: 'Lugano' })),
      ...Array.from({ length: 12 }, (_, i) => ({ id: `other-${i}`, canton: 'BE', location: 'Bern' })),
    ];
    const result = splitTicinoFirstJobs(jobs, 30, 20);

    expect(result.ticino).toHaveLength(23);
    expect(result.elsewhere).toHaveLength(12);
    expect(result.visibleTicino).toHaveLength(20);
    expect(result.visibleElsewhere).toHaveLength(10);
  });

  it('localises both section labels and capped denominators in all four locales', () => {
    expect(ticinoFirstSectionCopy('it').ticino).toBe('Offerte in Ticino');
    expect(ticinoFirstSectionCopy('en').elsewhere).toBe('Other Swiss openings');
    expect(ticinoFirstSectionCopy('de').noTicino).toContain('Tessin');
    expect(ticinoFirstSectionCopy('fr').noElsewhere).toContain('offre suisse');
    expect(ticinoFirstCountLabel('it', 20, 23)).toBe('20 di 23');
    expect(ticinoFirstCountLabel('en', 20, 23)).toBe('20 of 23');
    expect(ticinoFirstCountLabel('de', 20, 23)).toBe('20 von 23');
    expect(ticinoFirstCountLabel('fr', 20, 23)).toBe('20 sur 23');
    expect(ticinoFirstCountLabel('fr', 3, 3)).toBe('3');
  });

  it('uses a localized empty result description without claiming zero Ticino offers', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const description = ticinoFirstEmptyDescription(locale);
      expect(description).not.toMatch(/0\s+(offert|job|stellen|offre)/i);
      expect(description).toMatch(/Ticino|Tessin/);
      expect(description).toMatch(/Swiss|Schweizer|svizzer|suisse/i);
    }
  });
});
