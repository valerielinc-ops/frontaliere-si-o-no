import { describe, expect, it } from 'vitest';
import { compareWindows, isFastWindow, typicalWaitLabel, waitBandBounds, waitBandMidpoint } from '../services/borderWaitBand';

describe('borderWaitBand', () => {
  it('reads a range, a single value and zero minutes, and nothing else', () => {
    expect(waitBandBounds('4-12 min')).toEqual({ low: 4, high: 12 });
    expect(waitBandBounds('0 min')).toEqual({ low: 0, high: 0 });
    expect(waitBandBounds(undefined)).toBeNull();
    expect(waitBandMidpoint('0-5 min')).toBe(2.5);
    expect(waitBandMidpoint('0 min')).toBe(0);
    expect(waitBandMidpoint(undefined)).toBeNull();
  });

  it('says that a missing figure is not available, in the page language', () => {
    expect((['it', 'en', 'de', 'fr'] as const).map((locale) => typicalWaitLabel(undefined, locale)))
      .toEqual(['n.d.', 'n/a', 'k. A.', 'n.d.']);
    expect(typicalWaitLabel('0 min', 'it')).toBe('0 min');
  });

  it('falls back to the traffic level only where there is no measure', () => {
    expect(isFastWindow('0 min', 'high', 10)).toBe(true);
    expect(isFastWindow('0-36 min', 'low', 10)).toBe(false);
    expect(isFastWindow(undefined, 'low', 10)).toBe(true);
    expect(isFastWindow(undefined, 'high', 10)).toBe(false);
    expect(isFastWindow(undefined, undefined, 10)).toBe(false);
  });

  it('puts zero minutes on top, then the slower crossings, then the unmeasured by traffic', () => {
    const windows = [
      { band: undefined, trafficLevel: 'high' },
      { band: undefined, trafficLevel: undefined },
      { band: '0-8 min', trafficLevel: 'low' },
      { band: undefined, trafficLevel: 'low' },
      { band: '0 min', trafficLevel: 'high' },
      { band: '0-1 min', trafficLevel: 'medium' },
    ] as const;
    expect([...windows].sort(compareWindows).map(({ band, trafficLevel }) => band ?? trafficLevel))
      .toEqual(['0 min', '0-1 min', '0-8 min', 'low', 'high', undefined]);
  });
});
