import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  linkedPages,
  publishedPages,
  replaceUnemploymentEvidence,
  resolvePageLinks,
  withholdingRateTable,
} from '../scripts/lib/llms-evidence.mjs';
import { ticinoTariffRate } from '../services/withholdingTariffTi';
import { parsePath } from '../services/router';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';

const PUBLIC = path.resolve(__dirname, '../public');
const read = (file: string) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');
const FILES = {
  it: ['llms.txt', 'llms-full.txt'],
  en: ['en/llms.txt', 'en/llms-full.txt'],
  de: ['de/llms.txt'],
  fr: ['fr/llms.txt'],
} as const;
const LOCALES = Object.keys(FILES) as (keyof typeof FILES)[];
const seeds = LOCALES.flatMap((locale) => FILES[locale].map((file) => ({ locale, file, content: read(file) })));
const pages = publishedPages([read('sitemap-pages.xml')], linkedPages(seeds.map((seed) => seed.content)));

const entry = (loc: string, alternates: Record<string, string>) => `<url><loc>https://frontaliereticino.ch${loc}</loc>${
  Object.entries(alternates).map(([lang, href]) => `<xhtml:link rel="alternate" hreflang="${lang}" href="https://frontaliereticino.ch${href}"/>`).join('')
}</url>`;

describe('page links of the llms files', () => {
  it('links the version of the page in the language of the file', () => {
    const map = publishedPages([entry('/calcola/', { it: '/calcola/', de: '/de/rechner/' })], new Set(['/calcola/']));
    expect(resolvePageLinks('- **Rechner** — {{page:/calcola/}} — Netto', 'de', map)).toEqual({
      content: '- **Rechner** — [/de/rechner/](https://frontaliereticino.ch/de/rechner/) — Netto',
      missing: [],
    });
  });

  it('prints the bare address for a link that has its own text', () => {
    const map = publishedPages([entry('/calcola/', { en: '/en/calc/' })], new Set(['/calcola/']));
    expect(resolvePageLinks('[Net salary]({{url:/calcola/}})', 'en', map).content).toBe('[Net salary](https://frontaliereticino.ch/en/calc/)');
  });

  it('leaves out a page that is not published in that language, and says so', () => {
    const map = publishedPages([entry('/calcola/', { it: '/calcola/', de: '/de/rechner/' })], new Set(['/calcola/']));
    expect(resolvePageLinks('uno\n- {{page:/calcola/}}\ndue', 'fr', map)).toEqual({ content: 'uno\ndue', missing: ['/calcola/'] });
  });

  it('reads the final sitemap after the committed one', () => {
    const map = publishedPages([
      entry('/calcola/', { de: '/de/alt/' }), entry('/calcola/', { de: '/de/neu/' }),
    ], new Set(['/calcola/']));
    expect(map.get('/calcola/')?.de).toBe('/de/neu/');
  });

  it.each(seeds)('resolves every marker of $file', ({ content, locale }) => {
    expect(resolvePageLinks(content, locale, pages).missing).toEqual([]);
  });

  it.each(seeds)('writes by hand only routed addresses in the language of $file', ({ content, locale }) => {
    // Files, endpoints and the other language versions are not pages of this one.
    const byHand = [...content.matchAll(/https:\/\/frontaliereticino\.ch(\/[^\s)\]`"|>*]*)/g)]
      .map((match) => match[1].replace(/[.,;:]+$/, ''))
      .filter((url) => !/\.\w{2,5}$|\/\.well-known|[?{]/.test(url));
    for (const url of byHand) {
      const parsed = parsePath(url);
      expect(parsed.notFoundPath, url).toBeUndefined();
      expect(url.endsWith('/'), `${url} has no trailing slash`).toBe(true);
      // The Italian files list the four FAQ hubs and the event calendars.
      if (locale !== 'it') expect(parsed.locale, url).toBe(locale);
    }
    expect(content, 'page paths as code cannot be checked: use {{page:…}}').not.toMatch(/ — `\/[a-z]/);
  });
});

describe('years in the llms files', () => {
  // The line that links the tax calendar names every year the page title names.
  const years = SEO_PAGES_METADATA.calendar.title.match(/20\d\d/g) ?? [];

  it.each(seeds)('$file dates the tax calendar as its page does', ({ content }) => {
    const lines = content.split('\n').filter((line) => line.includes('/tasse-e-pensione/scadenze-fiscali/'));
    expect(years.length).toBeGreaterThan(0);
    for (const line of lines) expect(line.match(/20\d\d/g), line).toEqual(years);
  });
});

describe('figures of the llms files', () => {
  it('prints the rates the calculator uses', () => {
    const table = withholdingRateTable(2026);
    const percent = (code: string) => `${(ticinoTariffRate(code, 80_000, 2026) * 100).toFixed(2)}%`;
    expect(table).toContain(`| 80,000 | ${['A0', 'B0', 'C0', 'R0', 'S0', 'T0'].map(percent).join(' | ')} |`);
    expect(table).toContain('(2026)');
    expect(withholdingRateTable(2027)).toContain('(2027)');
    expect(withholdingRateTable(2031)).toContain('(2027)');
  });

  it('dates the unemployment rate, or leaves the line out', () => {
    const line = 'a\n- Unemployment: {{CH_UNEMPLOYMENT}}\nb';
    expect(replaceUnemploymentEvidence(line, { rate: 3.1, period: '2026-11' }, 'en')).toBe('a\n- Unemployment: 3.1% (2026-11, SECO)\nb');
    expect(replaceUnemploymentEvidence(line, null, 'en')).toBe('a\nb');
  });
});
