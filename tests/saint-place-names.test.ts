/** Swiss places called Saint-…, which French spells like a country or shortens to «St-». */
import { describe, expect, it } from 'vitest';
import { evaluateSourceBackedSwissGeography } from '../scripts/lib/prospector/location-evidence.mjs';
import { resolvePublicWorkplace } from '../scripts/lib/public-employer-source.mjs';

const place = (addressLocality: string, canton = 'VS') => resolvePublicWorkplace({ addressLocality, addressCountry: 'CH' }, { canton });

describe('Swiss places called Saint-…', () => {
  it.each(['Saint-Maurice', '1890 Saint-Maurice', 'Saint-Martin', 'Saint-Barthélemy'])('%s is not read as a country', (location) => {
    expect(evaluateSourceBackedSwissGeography([{ location, addressCountry: 'CH' }] as never).explicitlyForeign).toBe(false);
  });

  it.each(['Maurice', 'Port Louis, Maurice', 'Marigot, Saint-Martin, France'])('%s stays abroad', (location) => {
    expect(evaluateSourceBackedSwissGeography([{ location, addressCountry: '' }] as never).explicitlyForeign).toBe(true);
  });

  it('reads the short French form', () => {
    expect(place('St-Maurice')).toMatchObject({ kind: 'ad', locality: 'Saint-Maurice', canton: 'VS' });
    expect(place('1162 St-Prex', 'VD')).toMatchObject({ kind: 'ad', locality: 'Saint-Prex', canton: 'VD' });
    expect(place('St-Imier', 'NE')).toMatchObject({ kind: 'ad', locality: 'Saint-Imier', canton: 'BE' });
  });

  it('leaves the names written with St. and the doubtful ones as they are', () => {
    expect(place('St. Moritz', 'GR')).toMatchObject({ kind: 'ad', locality: 'St. Moritz', canton: 'GR' });
    expect(place('St. Gallen', 'SG')).toMatchObject({ kind: 'ad', locality: 'St. Gallen', canton: 'SG' });
    expect(place('St-Aubin', 'NE').kind).toBe('unresolved');
  });
});
