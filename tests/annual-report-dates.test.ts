import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { annualReportPlugin } from '../build-plugins/annualReportPlugin';
import { writeReportData } from './helpers/annualReportFixture';

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('annual report source dates', () => {
  it('keeps publication metadata and URL sitemap stable when an unchanged panel is rebuilt', async () => {
    // Keep the rebuild inside one UTC year because the image copyright changes at New Year.
    const current = Date.UTC(2026, 5, 15, 12);
    const results: { xml: string; schemas: unknown[] }[] = [];
    vi.stubEnv('SKIP_ANNUAL_REPORT', '0');
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const offset of [0, 2]) {
      vi.setSystemTime(current + offset * 86_400_000);
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'annual-report-dates-'));
      roots.push(root);
      // The data is written at the first clock and stays the same at the second.
      vi.setSystemTime(current);
      writeReportData(root);
      vi.setSystemTime(current + offset * 86_400_000);
      const plugin = annualReportPlugin(root);
      await (plugin.closeBundle as () => Promise<void>)();
      const xml = fs.readFileSync(path.join(root, 'dist/sitemap-annual-report.xml'), 'utf-8');
      const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1]));
      expect(locs).toHaveLength(4);
      expect(xml).not.toContain('<lastmod>');
      const schemas = locs.flatMap((url) => {
        const html = fs.readFileSync(path.join(root, 'dist', url.pathname, 'index.html'), 'utf-8');
        const dom = new JSDOM(html);
        const doc = dom.window.document;
        const entries = [...doc.querySelectorAll('script[type="application/ld+json"]')]
          .map((script) => JSON.parse(script.textContent || '{}'))
          .filter((entry) => ['WebPage', 'Dataset'].includes(entry['@type']));
        expect(entries).toHaveLength(2);
        for (const entry of entries) {
          if (entry['@type'] === 'WebPage') {
            expect(entry['@id']).toBe(`${entry.url}#article`);
          }
          expect(entry).not.toHaveProperty('datePublished');
          expect(entry).not.toHaveProperty('dateModified');
        }
        dom.window.close();
        return entries;
      });
      results.push({ xml, schemas });
    }
    expect(results[1]).toEqual(results[0]);
  });
});
