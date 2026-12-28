import { describe, expect, it } from 'vitest';
import { parsePath } from '../services/router';
import { GOTTARDO_TRAFFIC_PATHS } from '../services/gottardoTrafficPaths';

describe('Gotthard and San Bernardino static traffic routes', () => {
  it.each(Object.entries(GOTTARDO_TRAFFIC_PATHS))('keeps the localized %s route on its static guide page', (locale, path) => {
    const parsed = parsePath(path);
    expect(parsed.locale).toBe(locale);
    expect(parsed.route).toMatchObject({
      activeTab: 'guida',
      guidaSubTab: 'border',
      staticOverlay: true,
    });
  });

  it('normalizes a missing trailing slash without changing the locale', () => {
    const parsed = parsePath('/en/gotthard-traffic');
    expect(parsed.locale).toBe('en');
    expect(parsed.route.staticOverlay).toBe(true);
  });
});
