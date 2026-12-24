import { describe, expect, it } from 'vitest';
import { keepPublishedPlace, splitSenevitaCantonPrefix } from '@/scripts/lib/senevita-job-parser.mjs';
import { resolveSbbCanton } from '@/scripts/update-sbb-jobs.mjs';

describe('homonymous places and employer seat', () => {
  it('reads the canton Senevita writes in front of the town', () => {
    expect(splitSenevitaCantonPrefix('SG Abtwil')).toEqual({ city: 'Abtwil', cantonPrefix: 'SG' });
    expect(splitSenevitaCantonPrefix('ZH Buchs')).toEqual({ city: 'Buchs', cantonPrefix: 'ZH' });
    expect(splitSenevitaCantonPrefix('Muri b. Bern')).toEqual({ city: 'Muri b. Bern', cantonPrefix: '' });
  });

  it('keeps the canton and town of a posting already published', () => {
    const fresh = [
      { url: 'https://jobs.senevita.ch/old', canton: 'SG', location: 'Abtwil', addressLocality: 'Abtwil', addressRegion: 'SG' },
      { url: 'https://jobs.senevita.ch/new', canton: 'SG', location: 'Abtwil', addressLocality: 'Abtwil', addressRegion: 'SG' },
    ];
    const stored = [{ url: 'https://jobs.senevita.ch/old', canton: 'AG', location: 'SG Abtwil', addressLocality: 'SG Abtwil', addressRegion: 'AG' }];
    const [old, added] = keepPublishedPlace(fresh, stored);
    expect(old).toMatchObject({ canton: 'AG', location: 'SG Abtwil', addressRegion: 'AG' });
    expect(added).toBe(fresh[1]);
  });

  it('falls back to the SBB seat in Bern, not to Ticino', () => {
    expect(resolveSbbCanton('', '')).toBe('BE');
    expect(resolveSbbCanton('', 'Ticino (TI)')).toBe('TI');
    expect(resolveSbbCanton('Bellinzona', '')).toBe('TI');
  });
});
