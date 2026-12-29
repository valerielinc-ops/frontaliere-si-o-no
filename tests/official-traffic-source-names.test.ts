import { describe, expect, it } from 'vitest';
import { OFFICIAL_TRAFFIC_SOURCES } from '../scripts/lib/official-traffic-sources.mjs';
import { OFFICIAL_TRAFFIC_SOURCE_NAMES, officialTrafficSourceNames } from '../services/officialTrafficSourceNames';

describe('official traffic source names', () => {
  it('has a public name for every source the collector can store', () => {
    expect(OFFICIAL_TRAFFIC_SOURCES.map(({ id }) => id).filter((id) => !OFFICIAL_TRAFFIC_SOURCE_NAMES[id])).toEqual([]);
  });

  it('prints each name once and leaves unknown ids out', () => {
    expect(officialTrafficSourceNames('ch-astra-traffic-lights,ch-fedro-datex, it-autostrade-a9')).toBe('ASTRA, Autostrade per l’Italia');
    expect(officialTrafficSourceNames('xx-new-source')).toBe('');
    expect(officialTrafficSourceNames(undefined)).toBe('');
  });
});
