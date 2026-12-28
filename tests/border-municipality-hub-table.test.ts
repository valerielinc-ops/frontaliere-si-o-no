// @vitest-environment node
/**
 * The border-comuni hub answers in a table: every comune of the official list,
 * its distance from the border and the nearest road crossing.
 */
import { describe, expect, it } from 'vitest';
import { patchHubHtml } from '../build-plugins/borderMunicipalityPagesPlugin';
import { borderMunicipalityPathFor, corridorMunicipalities } from '../build-plugins/borderMunicipalityData';
import { borderCrossings } from '../data/borderCrossings';
import { MUNICIPALITIES } from '../data/municipalities';
import { haversineKm } from '../scripts/lib/haversine.mjs';
import { distanceToSwissBorderKm } from '../scripts/lib/swiss-canton-geo.mjs';

const PAGE = '<main><article><h1 class="a">Titolo</h1><p class="b">Prima riga.</p><p>Testo.</p></article><nav class="s-eazYqN"><a href="/">x</a></nav></main>';
const LINKED = corridorMunicipalities();
const patched = (locale: 'it' | 'en' | 'de' | 'fr') => patchHubHtml(PAGE, LINKED, locale, MUNICIPALITIES);
const rowsOf = (html: string) => [...html.matchAll(/<tr><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)]
  .map(([, name, province, border, crossing]) => ({ name: name.replace(/<[^>]+>/g, ''), link: /href="([^"]+)"/.exec(name)?.[1], province, border, crossing }));

describe('border comuni hub: the full table', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('%s: one row per listed comune, linked only when it has a page', (locale) => {
    const rows = rowsOf(patched(locale));
    expect(rows).toHaveLength(MUNICIPALITIES.length);
    expect(new Set(rows.map((row) => row.link).filter(Boolean)))
      .toEqual(new Set(LINKED.map((m) => borderMunicipalityPathFor(locale, m.name))));
    expect(rows.every((row) => /^(?:&lt;1|\d+)$/.test(row.border) && /\((?:&lt;1|\d+)\)$/.test(row.crossing))).toBe(true);
  });

  it('answers right after the first paragraph, with counts that add up to the list', () => {
    const html = patched('it');
    const answer = /<\/h1><p class="b">Prima riga\.<\/p>(<p data-border-municipality-answer="1"[\s\S]*?<\/p>)/.exec(html)?.[1] ?? '';
    const counts = [...answer.replace(/<[^>]+>/g, '').matchAll(/ (\d+)[,.]/g)].map((match) => Number(match[1]));
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(MUNICIPALITIES.length);
    expect(answer).toContain('Como 148, Varese 116');
    const anchor = /href="#([^"]+)"/.exec(answer)?.[1];
    expect(html).toContain(`id="${anchor}"`);
    expect(html.indexOf('data-border-municipality-links')).toBeLessThan(html.indexOf('<nav'));
  });

  it('measures the border on the official map, not on the estimate of the list', () => {
    const rows = new Map(rowsOf(patched('it')).map((row) => [row.name, row]));
    // The list said 5, 3 and 45 km.
    expect(rows.get('Verbania')?.border).toBe('19');
    expect(rows.get('Domodossola')).toMatchObject({ border: '11', crossing: expect.stringContaining('Iselle-Gondo') });
    expect(rows.get('Alagna Valsesia')?.border).toBe('9');
  });

  it('keeps a comune on its own shore of Lake Maggiore', () => {
    const crossingOf = new Map(rowsOf(patched('it')).map((row) => [row.name, row.crossing]));
    // In a straight line Luino is nearer to Verbania, and Cannobio to Tronzano.
    expect(crossingOf.get('Verbania')).toMatch(/^Piaggio Valmara/);
    expect(crossingOf.get('Tronzano Lago Maggiore')).toMatch(/^Zenna-Dirinella/);
  });

  it('names a pass that snow closes, in the language of the page', () => {
    const madesimo = (locale: 'it' | 'de') => rowsOf(patched(locale)).find((row) => row.name === 'Madesimo')?.crossing;
    expect(madesimo('it')).toMatch(/Spluga.*, chiuso con la neve \(/);
    expect(madesimo('de')).toMatch(/Spluga.*, bei Schnee geschlossen \(/);
  });

  it('leaves a page alone when it is already patched or has no place for the table', () => {
    const once = patched('it');
    expect(patchHubHtml(once, LINKED, 'it', MUNICIPALITIES)).toBe(once);
    const bare = '<h1>Titolo</h1><p>Riga.</p>';
    expect(patchHubHtml(bare, LINKED, 'it', MUNICIPALITIES)).toBe(bare);
  });
});

describe('distanceToSwissBorderKm', () => {
  it('never puts the border farther than a crossing on it', () => {
    const open = borderCrossings.filter((crossing) => crossing.trafficLevel !== 'closed');
    const wrong = MUNICIPALITIES.filter((m) => {
      const nearest = Math.min(...open.map((crossing) => haversineKm(m.lat, m.lng, crossing.lat, crossing.lng)));
      // The checkpoint stands beside the line: 2.6 km away at the most (Samnaun).
      return (distanceToSwissBorderKm(m) as number) > nearest + 3;
    });
    expect(wrong.map((m) => m.name)).toEqual([]);
  });

  it('is null without coordinates and reads a small map by hand', () => {
    expect(distanceToSwissBorderKm({ lat: Number.NaN, lng: 9 })).toBeNull();
    const square = [{ code: 'TI', bbox: [8, 46, 9, 47], outer: [8, 46, 9, 46, 9, 47, 8, 47, 8, 46], holes: [] }];
    expect(distanceToSwissBorderKm({ lat: 45.9, lng: 8.5 }, square as never)).toBeCloseTo(11.06, 2);
  });
});
