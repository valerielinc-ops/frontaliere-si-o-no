import { describe, expect, it } from 'vitest';
import { splitSenevitaCantonPrefix } from '@/scripts/lib/senevita-job-parser.mjs';
import { inferAnyCanton, isTargetSwissLocation } from '@/scripts/lib/target-swiss-locations.mjs';
import { resolveSbbCanton } from '@/scripts/update-sbb-jobs.mjs';

describe('homonymous places and employer seat', () => {
  it('reads the canton Senevita writes in front of the town', () => {
    expect(splitSenevitaCantonPrefix('SG Abtwil')).toEqual({ city: 'Abtwil', cantonPrefix: 'SG' });
    expect(splitSenevitaCantonPrefix('ZH Buchs')).toEqual({ city: 'Buchs', cantonPrefix: 'ZH' });
    expect(splitSenevitaCantonPrefix('Muri b. Bern')).toEqual({ city: 'Muri b. Bern', cantonPrefix: '' });
  });

  it('does not read the German Neuenburg am Rhein as Swiss', () => {
    expect(inferAnyCanton('Neuenburg am Rhein')).toBe('');
    expect(isTargetSwissLocation('Neuenburg am Rhein', { includeAllCantons: true })).toBe(false);
    expect(inferAnyCanton('Neuenburg')).toBe('NE');
    expect(inferAnyCanton('Stein am Rhein')).toBe('SH');
  });

  it('places the Thal-Gäu district in Solothurn', () => {
    expect(inferAnyCanton('Thal-Gäu')).toBe('SO');
    expect(inferAnyCanton('Thal')).toBe('SG');
  });

  it('falls back to the SBB seat in Bern, not to Ticino', () => {
    expect(resolveSbbCanton('', '')).toBe('BE');
    expect(resolveSbbCanton('', 'Ticino (TI)')).toBe('TI');
    expect(resolveSbbCanton('Bellinzona', '')).toBe('TI');
  });
});
