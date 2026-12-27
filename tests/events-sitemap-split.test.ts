// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEventSitemaps, buildSitemap, pathForEventDetail } from '../build-plugins/eventsSeoPagesPlugin';
import { buildSitemapIndexXml, discoverSitemapFiles } from '../build-plugins/sitemapAliasPlugin';
import { SITEMAP_SHARD_CAP } from '../scripts/lib/sitemap-limits.mjs';
import { sitemapLocs } from '../scripts/lib/event-demand-retained.mjs';

const ORIGIN = 'https://frontaliereticino.ch';
const locales = ['it', 'en', 'de', 'fr'] as const;
const detail = (canton: string, slug: string, comune = 'Comune') => ({ canton, comune, slug });
const detailLocs = ({ canton, comune, slug }: ReturnType<typeof detail>) =>
  locales.map((locale) => ORIGIN + pathForEventDetail(locale, comune, slug, canton));

function locOwners(files: Map<string, string>) {
  const owners = new Map<string, string>();
  for (const [file, xml] of files) {
    for (const loc of sitemapLocs(xml)) {
      if (owners.has(loc)) throw new Error(`Duplicate sitemap loc: ${loc}`);
      owners.set(loc, file);
    }
  }
  return owners;
}

describe('upcoming-event sitemap assembly', () => {
  it('keeps hubs and border details in the main file, using the existing Italian canton slugs', async () => {
    const hubs = [
      { canton: 'BS', comuni: ['Basel'], digests: [], ladders: [{ comune: 'Basel', pages: [2] }] },
      { canton: 'BL', comuni: ['Basel'], digests: [] },
      { canton: 'GE', comuni: ['Lancy'], digests: [] },
    ];
    const basel = detail('BS', 'event', 'Basel');
    const entries = [
      basel, { ...basel, canton: 'BL' },
      detail('TI', 'ticino'), detail('GR', 'grigioni'), detail('VS', 'vallese'),
      detail('ZH', 'zurich'), detail('__UNRESOLVED-CANTON__', 'unresolved'),
    ];
    const files = buildEventSitemaps(hubs, entries);
    expect([...files.keys()]).toEqual([
      'sitemap-eventi.xml', 'sitemap-eventi-basilea.xml', 'sitemap-eventi-zurigo.xml', 'sitemap-eventi-altri-cantoni.xml',
    ]);
    const owners = locOwners(files);
    expect([...owners.keys()].sort()).toEqual(sitemapLocs(buildSitemap(hubs, entries)).sort());
    for (const loc of [...sitemapLocs(buildSitemap(hubs)), ...entries.slice(2, 5).flatMap(detailLocs)]) {
      expect(owners.get(loc)).toBe('sitemap-eventi.xml');
    }
    for (const loc of detailLocs(basel)) expect(owners.get(loc)).toBe('sitemap-eventi-basilea.xml');

    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'events-sitemaps-'));
    try {
      for (const [file, xml] of files) fs.writeFileSync(path.join(dist, file), xml);
      const index = buildSitemapIndexXml(await discoverSitemapFiles(dist), ORIGIN);
      expect(sitemapLocs(index).sort()).toEqual([...files.keys()].map((file) => `${ORIGIN}/${file}`).sort());
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });

  it.each([
    ['ZH', 'sitemap-eventi-zurigo'],
    ['TI', 'sitemap-eventi'],
  ])('carries all locales to a continuation when %s grows beyond the cap', (canton, stem) => {
    const entries = Array.from({ length: 10_000 }, (_, index) => detail(canton, `event-${index}`));
    const files = buildEventSitemaps([], entries);
    const first = `${stem}.xml`;
    const second = `${stem}-2.xml`;
    expect([...files.keys()]).toEqual(canton === 'TI' ? [first, second] : ['sitemap-eventi.xml', first, second]);
    for (const xml of files.values()) expect(sitemapLocs(xml).length).toBeLessThanOrEqual(SITEMAP_SHARD_CAP);
    expect(sitemapLocs(files.get(first)).length).toBe(SITEMAP_SHARD_CAP);
    const owners = locOwners(files);
    expect(owners.size).toBe(40_004);
    let splitLocales = 0;
    for (const entry of entries) {
      const ownersOfEntry = new Set(detailLocs(entry).map((loc) => owners.get(loc)));
      if (ownersOfEntry.size !== 1 || ownersOfEntry.has(undefined)) splitLocales += 1;
    }
    expect(splitLocales).toBe(0);
  });
});
