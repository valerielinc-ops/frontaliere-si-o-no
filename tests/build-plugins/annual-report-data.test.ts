/**
 * /report/frontalieri-2026/ is a page a journalist can quote: three series with
 * real figures and one full CSV each. On 23-12-2026 the live download was a
 * header with no rows and the page showed a placeholder to the reader.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { annualReportPlugin } from '../../build-plugins/annualReportPlugin';
import { dataLicenceUrl } from '../../services/legal/types';
import { adsCsv, borderCsv, DATA_CSV, DATA_CSV_METADATA, salariesCsv, sectorSalaryRows } from '../../build-plugins/shared/citableData';
import { estimatedItAds, ticinoCrossings, writeBorderHistory, writeReportData } from '../helpers/annualReportFixture';
import { BASE_URL } from '../../build-plugins/constants';

// jsdom is an existing dependency without bundled TypeScript declarations.
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string) => { window: { document: Document; close(): void } };
};

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(jobs?: unknown): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'annual-report-data-'));
  roots.push(root);
  writeReportData(root, jobs);
  return root;
}

async function build(root: string): Promise<void> {
  vi.stubEnv('SKIP_ANNUAL_REPORT', '0');
  await (annualReportPlugin(root).closeBundle as () => Promise<void>)();
}

function pages(root: string) {
  const xml = fs.readFileSync(path.join(root, 'dist/sitemap-annual-report.xml'), 'utf8');
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => {
    const url = new URL(match[1]);
    const html = fs.readFileSync(path.join(root, 'dist', url.pathname, 'index.html'), 'utf8');
    const { window } = new JSDOM(html);
    const doc = window.document;
    const dataset = [...doc.querySelectorAll('script[type="application/ld+json"]')]
      .map((el) => JSON.parse(el.textContent || '{}'))
      .find((entry) => entry['@type'] === 'Dataset');
    const tables = [...doc.querySelectorAll('table')].map((table) => ({
      label: table.getAttribute('aria-label'),
      rows: [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent)),
    }));
    const main = doc.querySelector('main')!;
    const order = [...main.querySelectorAll('h1, .s-oLqKsI, table')].map((el) => el.tagName);
    const links = [...main.querySelectorAll('a[download]')].map((a) => a.getAttribute('href'));
    const allHrefs = [...main.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    const tiles = [...main.querySelectorAll('.s-tbase')].map((el) => [...el.children].map((child) => child.textContent));
    const h1 = main.querySelector('h1')!.textContent || '';
    const title = doc.title;
    const text = main.textContent || '';
    window.close();
    return { url: url.pathname, html, text, dataset, tables, order, links, allHrefs, tiles, h1, title };
  });
}

/** The file as a reader of CSV sees it: nothing filtered out. */
const linesOf = (root: string, file: string): string[] =>
  fs.readFileSync(path.join(root, 'dist/data', file), 'utf8').replace(/\n$/, '').split('\n');
const rowsOf = (root: string, file: string): string[] => linesOf(root, file).slice(1);

describe('data page: three series and their CSV', () => {
  it('shows the figures in four languages, numbers right after the H1, and links the three files', async () => {
    const root = fixtureRoot();
    await build(root);
    const rendered = pages(root);
    expect(rendered.map((page) => page.url)).toEqual([
      '/report/frontalieri-2026/', '/en/report/cross-border-workers-2026/',
      '/de/report/grenzgaenger-2026/', '/fr/report/frontaliers-2026/',
    ]);
    for (const page of rendered) {
      expect(page.order.slice(0, 3)).toEqual(['H1', 'SECTION', 'TABLE']);
      expect(page.text).not.toContain('placeholder');
      expect(page.text).not.toContain('jobs.json');
      // The citation quotes the page's own address.
      expect(page.text).toContain(`${page.h1}. ${BASE_URL}${page.url}`);
      // Ads, borders, salaries.
      expect(page.tables).toHaveLength(3);
      // Latest reading first: 41 online, 3 new, 2 closed; the first one has nothing to compare with.
      const [latest, first] = page.tables[0].rows;
      expect(latest.slice(1)).toEqual(['41', '5', '3', '2']);
      expect(first.slice(3).join(' ')).not.toMatch(/\d/);
      // 9 morning readings make a figure; 2 evening readings are still being collected.
      expect(page.tables[1].rows).toHaveLength(1);
      expect(page.tables[1].rows[0][1]).toContain('12');
      expect(page.tables[1].rows[0][2]).toMatch(/2 \D+ 8/);
      expect(page.tables[1].rows[0][2]).not.toContain('20');
      // Three tiles, each with its source and how much it stands on; one crossing counted.
      expect(page.tiles.map((tile) => tile.length)).toEqual([3, 3, 3]);
      expect(page.tiles[0][2]).toContain('2');
      expect(page.tiles[1][2]).toMatch(/153.?987/);
      expect(page.tiles[2][1]).toBe('1');
      expect(page.tiles[2][2]).toContain('9');
      // Nothing on the page is broken down by region, so nothing promises it.
      expect(`${page.h1} ${page.title} ${page.text}`).not.toMatch(/regioni|regions|Regionen|régions/i);
      for (const file of Object.values(DATA_CSV_METADATA)) expect(page.allHrefs).toContain(`/data/${file}`);
      // Official median and site estimate stay in their own columns.
      const [, official, estimate] = page.tables[2].rows[0];
      expect(official).toMatch(/7.083/);
      expect(official).not.toContain('85');
      expect(estimate).toMatch(/85.500/);
      expect(page.links).toEqual(Object.values({
        ads: `/data/${DATA_CSV.ads}`, border: `/data/${DATA_CSV.border}`, salaries: `/data/${DATA_CSV.salaries}`,
      }));
      // The licence link is the terms page in the page's own language.
      const locale = (page.url.match(/^\/(en|de|fr)\//)?.[1] ?? 'it') as 'it' | 'en' | 'de' | 'fr';
      expect(page.dataset.license).toBe(dataLicenceUrl(locale));
      expect(page.dataset.distribution[1].license).toBe(dataLicenceUrl(locale));
      expect(page.dataset.distribution.map((d: { contentUrl: string }) => d.contentUrl)).toEqual(
        Object.values(DATA_CSV).map((file) => `https://frontaliereticino.ch/data/${file}`),
      );
    }
  });

  it('counts no crossing while no window has enough readings, and says when that changes', async () => {
    const root = fixtureRoot();
    writeBorderHistory(root, 3);
    await build(root);
    for (const page of pages(root)) {
      expect(page.tiles).toHaveLength(2);
      expect(page.tables).toHaveLength(2);
      expect(page.text).toContain('8');
    }
    expect(pages(root)[0].text).toContain('La tabella si riempie quando un valico ha almeno 8 rilevazioni');
    expect(rowsOf(root, DATA_CSV.border).every((row) => row.endsWith(',yes'))).toBe(true);
  });

  it('starts every CSV with its header and keeps source, method and licence beside it', async () => {
    const root = fixtureRoot();
    await build(root);
    for (const series of ['ads', 'border', 'salaries'] as const) {
      const [header, ...rows] = linesOf(root, DATA_CSV[series]);
      const metadata = JSON.parse(fs.readFileSync(path.join(root, 'dist/data', DATA_CSV_METADATA[series]), 'utf8'));
      expect(metadata.url).toBe(DATA_CSV[series]);
      // Only the ads file holds nothing but the site's own figures.
      expect(metadata['dc:license']).toContain(series === 'ads' ? 'creativecommons.org/licenses/by/4.0' : '/en/terms-of-service/#licenza-dati');
      expect(metadata['dc:source']).toContain('/report/frontalieri-2026/');
      expect(header).toBe(metadata.tableSchema.columns.map((c: { name: string }) => c.name).join(','));
      for (const row of rows) expect(row.split(',')).toHaveLength(metadata.tableSchema.columns.length);
    }
  });

  it('writes CSV files with rows, empty cells where nothing was measured', async () => {
    const root = fixtureRoot();
    await build(root);
    const ads = rowsOf(root, DATA_CSV.ads);
    expect(ads).toHaveLength(2);
    expect(ads[0]).toMatch(/,40,5,,,no$/);
    expect(ads[1]).toMatch(/,41,5,3,2,no$/);
    const name = ticinoCrossings[0].name;
    expect(rowsOf(root, DATA_CSV.border).map((row) => row.split(',').filter((_, i) => i !== 4 && i !== 5).join(','))).toEqual([
      `${name},morning,12,9,no`, `${name},evening,20,2,yes`,
    ]);
    // Division 63 has no published median here: the sector is described by the one that has.
    expect(rowsOf(root, DATA_CSV.salaries)).toEqual(['IT,62,Informatica,7083,ok,2024,85500,12']);
  });

  it.each([
    ['weekly readings', 'data/jobs-snapshots-history', DATA_CSV.ads],
    ['border readings', 'data/border-wait-history', DATA_CSV.border],
    ['official wages', 'data/ustat-rss-ticino.json', DATA_CSV.salaries],
    ['job ads', 'data/jobs.json', DATA_CSV.salaries],
  ])('stops the build, writing nothing, without %s', async (_label, source, file) => {
    const root = fixtureRoot();
    fs.rmSync(path.join(root, source), { recursive: true, force: true });
    await expect(build(root)).rejects.toThrow(`${file} has no rows`);
    expect(fs.existsSync(path.join(root, 'dist'))).toBe(false);
  });

  it('never serialises a file made of its header', () => {
    expect(() => adsCsv([])).toThrow('no rows');
    expect(() => borderCsv([])).toThrow('no rows');
    expect(() => salariesCsv([], null)).toThrow('no rows');
  });

  it('takes a withheld division from the federal figure and says «not published» when there is none', () => {
    const ads = (category: string) => estimatedItAds.map((job) => ({ ...job, category }));
    const wages = {
      year: 2024, source: 'Ustat', sourceUrl: 'https://www3.ti.ch/DFE/DR/USTAT/',
      total: { label: 'Totale', medianMonthlyChf: 5393, reliability: 'ok' as const },
      divisions: {
        61: { label: 'Telecomunicazioni', medianMonthlyChf: null, reliability: 'not-published' as const },
        65: { label: 'Assicurazioni', medianMonthlyChf: null, reliability: 'not-published' as const },
      },
      federal: { source: 'FSO', sourceUrl: 'https://www.pxweb.bfs.admin.ch/', divisions: { 65: { medianMonthlyChf: 7582 } } },
    };
    expect(sectorSalaryRows(ads('insurance'), wages)[0].official).toEqual([
      { division: '65', label: 'Assicurazioni', medianMonthlyChf: 7582, reliability: 'fso-public-and-private' },
    ]);
    expect(sectorSalaryRows(ads('telecom'), wages)[0].official).toEqual([
      { division: '61', label: 'Telecomunicazioni', medianMonthlyChf: null, reliability: 'not-published' },
    ]);
  });

  it('computes no estimate for a sector below ten ads or for declared salaries', async () => {
    const declared = estimatedItAds.map((job) => ({ ...job, salarySource: 'reported' }));
    await expect(build(fixtureRoot(declared))).rejects.toThrow('has no rows');
    await expect(build(fixtureRoot(estimatedItAds.slice(0, 9)))).rejects.toThrow('has no rows');
  });
});
