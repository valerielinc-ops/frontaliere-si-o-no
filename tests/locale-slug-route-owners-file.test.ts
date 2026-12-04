// @vitest-environment node
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROUTE_OWNERS_FILE, loadRouteOwners } from '../scripts/lib/locale-slug-route-claims.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('committed locale slug route owners file', () => {
  it('is present, well formed, and one owner per route', () => {
    const loaded = loadRouteOwners(path.join(ROOT, ROUTE_OWNERS_FILE));
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') return;
    expect(Date.parse(loaded.updatedAt)).toBeGreaterThan(0);
    const keys = Object.keys(loaded.owners);
    expect(keys.length).toBeGreaterThan(0);
    expect([...keys].sort()).toEqual(keys);
    for (const key of keys) {
      const [locale, canton, ...slug] = key.split('|');
      expect(['en', 'de', 'fr']).toContain(locale);
      expect(canton).toMatch(/^[A-Z_]+$/);
      expect(slug.join('|')).not.toBe('');
    }
  });
});
