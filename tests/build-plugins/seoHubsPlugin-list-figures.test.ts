/**
 * Two lists built from the weekly snapshot printed raw data: «Lugano ·
 * 2026-12-24T11:09:11+01:00» under a job, and on the «Aziende» page two
 * different totals for the same employer (the snapshot one in the headline,
 * the current one in the list).
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildThinCantonHubHtml, emitSeoHubs } from '../../build-plugins/seoHubsPlugin';
import { hubSlugFor } from '../../build-plugins/seoHubsData';
import { _resetCantonCompanyHubRegistry, markCantonCompanyHub } from '../../build-plugins/shared/cantonCompanyHubRegistry';
import { formatUpdatedDate } from '../../build-plugins/shared/humanDate';

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

describe('figures and dates in the lists of the weekly snapshot', () => {
  let rootDir = '';

  afterEach(() => {
    _resetCantonCompanyHubRegistry();
    if (rootDir) fs.rmSync(rootDir, { recursive: true, force: true });
    rootDir = '';
  });

  function render(jobs: ReadonlyArray<Record<string, string>>): (pagePath: string) => string {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-hub-figures-'));
    const history = path.join(rootDir, 'data/jobs-snapshots-history');
    fs.mkdirSync(history, { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'services'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'services/jobDataNormalization.ts'), 'export const CRAWLED_COMPANY_LOGOS = {};');
    fs.writeFileSync(path.join(history, `${hoursAgo(0).slice(0, 10)}.json`), JSON.stringify({ jobs }));
    const pages = new Map<string, string>();
    const distDir = path.join(rootDir, 'dist');
    fs.mkdirSync(distDir);
    emitSeoHubs({
      rootDir, distDir, fs, np: path, entryJs: '/assets/entry.js', entryCss: '/assets/entry.css', hasSpaBundle: false,
      qw: (file, html) => { pages.set(`/${path.relative(distDir, path.dirname(file))}/`, html); },
    });
    return (pagePath) => pages.get(pagePath) ?? '';
  }

  const ads = Array.from({ length: 6 }, (_, i) => ({
    slug: `annuncio-inventato-${i}`,
    role: `Mestiere ${i}`,
    employer: 'Officina Inventata SA',
    employerKey: 'officina-inventata',
    city: 'Lugano',
    canton: 'TI',
    // One source gives the full timestamp, the others the day.
    postedAt: i === 0 ? hoursAgo(2) : hoursAgo(2).slice(0, 10),
  }));

  it('prints the day of an ad in words, whatever the source gives', () => {
    const html = render(ads)('/cerca-lavoro-ticino/offerte-ultima-settimana/');
    expect(html).toContain(`Lugano · ${formatUpdatedDate(ads[0].postedAt.slice(0, 10), 'it')}`);
    expect(html).not.toMatch(/Lugano · \d{4}-\d{2}/);
  });

  it('names the first employer of the list with the figure of the list', () => {
    markCantonCompanyHub('TI', { slug: 'officina-inventata-sa', name: 'Officina Inventata SA', jobs: 9, logoKey: 'officina-inventata' });
    const read = render(ads);
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const html = read(hubSlugFor('TI', locale, 'aziende'));
      expect(html).toContain('Officina Inventata SA · 9');
      expect(html).not.toContain('Officina Inventata SA · 6');
      const advice = /<aside[^>]*data-canton-advice[^>]*>([\s\S]*?)<\/aside>/.exec(html)?.[1] ?? '';
      expect(advice).toContain('Officina Inventata SA');
      expect(advice).toMatch(/\b9\b/);
    }
  });

  it('falls back to the snapshot when no company page was written', () => {
    expect(render(ads)(hubSlugFor('TI', 'it', 'aziende'))).toContain('Officina Inventata SA · 6');
  });

  it('numbers the archive pages in the language of the page', () => {
    const word = { it: 'Pagina 2', en: 'Page 2', de: 'Seite 2', fr: 'Page 2' } as const;
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      const html = buildThinCantonHubHtml({
        locale, hub: 'tutti', canton: 'UR', cantonLabel: 'Uri', basePath: hubSlugFor('UR', locale, 'tutti'),
        totalItems: 200, items: [], hasSpaBundle: false, entryJs: '', entryCss: '', dateStamp: hoursAgo(0).slice(0, 10), page: 2, totalPages: 3,
      });
      expect(/<title>([^<]*)<\/title>/.exec(html)?.[1]).toContain(word[locale]);
    }
  });
});
