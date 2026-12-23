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
import { adsCsv, borderCsv, DATA_CSV, salariesCsv } from '../../build-plugins/shared/citableData';
import { estimatedItAds, ticinoCrossings, writeReportData } from '../helpers/annualReportFixture';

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
    const text = main.textContent || '';
    window.close();
    return { url: url.pathname, html, text, dataset, tables, order, links };
  });
}

const rowsOf = (root: string, file: string): string[] =>
  fs.readFileSync(path.join(root, 'dist/data', file), 'utf8')
    .split('\n').filter((line) => line && !line.startsWith('#')).slice(1);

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
      // Ads, borders, salaries.
      expect(page.tables).toHaveLength(3);
      // Latest reading first: 41 online, 3 new, 2 closed; the first one has nothing to compare with.
      const [latest, first] = page.tables[0].rows;
      expect(latest.slice(1)).toEqual(['41', '5', '3', '2']);
      expect(first.slice(3).join(' ')).not.toMatch(/\d/);
      // 9 morning readings make a figure; 2 evening readings do not.
      expect(page.tables[1].rows).toHaveLength(1);
      expect(page.tables[1].rows[0][1]).toContain('12');
      expect(page.tables[1].rows[0][2]).not.toMatch(/\d/);
      // Official median and site estimate stay in their own columns.
      const [, official, estimate] = page.tables[2].rows[0];
      expect(official).toContain('7’083');
      expect(official).not.toContain('85');
      expect(estimate).toContain('85’500');
      expect(page.links).toEqual(Object.values({
        ads: `/data/${DATA_CSV.ads}`, border: `/data/${DATA_CSV.border}`, salaries: `/data/${DATA_CSV.salaries}`,
      }));
      expect(page.dataset.distribution.map((d: { contentUrl: string }) => d.contentUrl)).toEqual(
        Object.values(DATA_CSV).map((file) => `https://frontaliereticino.ch/data/${file}`),
      );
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
    expect(rowsOf(root, DATA_CSV.salaries)).toEqual([
      'IT,62,Informatica,7083,ok,2024,85500,12',
      'IT,63,Servizi di informazione,,not-published,2024,85500,12',
    ]);
    expect(fs.readFileSync(path.join(root, 'dist/data', DATA_CSV.salaries), 'utf8')).toContain('CC BY 4.0');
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
    const meta = { generatedAt: '2026-12-23', pageUrl: 'https://frontaliereticino.ch/report/frontalieri-2026/' };
    expect(() => adsCsv([], meta)).toThrow('no rows');
    expect(() => borderCsv([], meta)).toThrow('no rows');
    expect(() => salariesCsv([], null, meta)).toThrow('no rows');
  });

  it('computes no estimate for a sector below ten ads or for declared salaries', async () => {
    const declared = estimatedItAds.map((job) => ({ ...job, salarySource: 'reported' }));
    await expect(build(fixtureRoot(declared))).rejects.toThrow('has no rows');
    await expect(build(fixtureRoot(estimatedItAds.slice(0, 9)))).rejects.toThrow('has no rows');
  });
});
