import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emitSeoHubs } from '../../build-plugins/seoHubsPlugin';
import { getActiveJobCountsByLocale, readActiveJobCountsSnapshotByLocale } from '../../build-plugins/jobBoardSeo';
import { HUB_LOCALES, HUB_SLUGS, JOBS_PAGE_SIZE } from '../../build-plugins/seoHubsData';
import { writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';

describe('SEO job archive summary', () => {
  let rootDir = '';

  afterEach(() => {
    if (rootDir) fs.rmSync(rootDir, { recursive: true, force: true });
    rootDir = '';
  });

  it('keeps the 101st-item partition and locale page emission unchanged', () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-hub-job-summary-'));
    const distDir = path.join(rootDir, 'dist');
    fs.mkdirSync(path.join(rootDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'services'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'services/jobDataNormalization.ts'), 'export const CRAWLED_COMPANY_LOGOS = {};');

    const slugs = Array.from({ length: JOBS_PAGE_SIZE + 1 }, (_, index) => `role-${String(index).padStart(3, '0')}`);
    const detailPath = (locale: typeof HUB_LOCALES[number], slug: string) =>
      HUB_SLUGS[locale].jobsAll.replace(/[^/]+\/$/, `${slug}/`);
    const registry = Object.fromEntries(slugs.map((slug) => {
      const localizedPaths = Object.fromEntries(HUB_LOCALES.map((locale) => {
        const href = detailPath(locale, slug);
        const detailFile = path.join(distDir, href.slice(1), 'index.html');
        fs.mkdirSync(path.dirname(detailFile), { recursive: true });
        fs.writeFileSync(detailFile, '<!doctype html>');
        return [locale, href];
      }));
      return [slug, localizedPaths];
    }));
    writeAllKnownJobSlugs(registry, rootDir);

    const jobsFile = path.join(rootDir, 'data/jobs.json');
    const activeJobs = [
      { id: 'active-ti', title: 'Ruolo Ticino', company: 'Esempio SA', canton: 'TI' },
      { id: 'active-zh', title: 'Ruolo Zurigo', company: 'Esempio AG', canton: 'ZH' },
      { id: 'active-ti', title: 'Ruolo Ticino duplicato', company: 'Esempio SA', canton: 'TI' },
      { id: 'expired', title: 'Ruolo scaduto', company: 'Esempio SA', canton: 'TI', expired: true },
    ];
    fs.writeFileSync(jobsFile, JSON.stringify(activeJobs));

    const emit = () => {
      const emitted = new Map<string, string>();
      emitSeoHubs({
        rootDir,
        distDir,
        fs,
        np: path,
        entryJs: '',
        entryCss: '',
        hasSpaBundle: false,
        qw: (file, html) => { emitted.set(path.relative(distDir, file), html); },
      });
      return emitted;
    };
    const emitted = emit();

    const archiveHtmlFrom = (pages: Map<string, string>, locale: typeof HUB_LOCALES[number], page = 1) => {
      const basePath = HUB_SLUGS[locale].jobsAll;
      const pagePath = page === 1 ? basePath : `${basePath}page-${page}/`;
      return pages.get(path.join(pagePath.slice(1), 'index.html'));
    };
    const archiveHtml = (locale: typeof HUB_LOCALES[number], page = 1) => archiveHtmlFrom(emitted, locale, page);
    const archiveLinks = (html: string) =>
      [...html.matchAll(/<a class="s-7DS5hj" href="([^"]+)">([^<]+)<\/a>/g)].map((match) => match[1]);
    const archiveCopy = {
      it: {
        title: 'Archivio delle offerte di lavoro',
        h1: 'Archivio degli annunci: attivi e scaduti',
        count: '2 offerte attive · 2 pagine in archivio',
        zero: '0 offerte attive · 2 pagine in archivio',
        unavailable: 'Conteggio delle offerte attive non disponibile · 2 pagine in archivio',
      },
      en: {
        title: 'Cross-border job listings archive',
        h1: 'Job listings archive: active and expired',
        count: '2 active openings · 1 archive page',
        zero: '0 active openings · 1 archive page',
        unavailable: 'Active listing count unavailable · 1 archive page',
      },
      de: {
        title: 'Archiv der Stellenangebote',
        h1: 'Stellenarchiv: aktive und abgelaufene Anzeigen',
        count: '2 aktive Stellen · 1 Archivseite',
        zero: '0 aktive Stellen · 1 Archivseite',
        unavailable: 'Anzahl aktiver Stellen nicht verfügbar · 1 Archivseite',
      },
      fr: {
        title: 'Archives des offres d’emploi',
        h1: 'Archives des offres : actives et expirées',
        count: '2 offres actives · 1 page d’archives',
        zero: '0 offres actives · 1 page d’archives',
        unavailable: 'Nombre d’offres actives indisponible · 1 page d’archives',
      },
    };

    for (const locale of HUB_LOCALES) {
      const firstPage = archiveHtml(locale)!;
      expect(archiveLinks(firstPage)).toEqual(slugs.slice(0, JOBS_PAGE_SIZE).map((slug) => detailPath(locale, slug)));
      expect(firstPage).toContain(`<title>${archiveCopy[locale].title}`);
      expect(firstPage).toContain(`<h1 class="s-e3gkVi">${archiveCopy[locale].h1}</h1>`);
      expect(firstPage).toContain(archiveCopy[locale].count);
      if (locale === 'it') {
        expect(archiveLinks(archiveHtml(locale, 2)!)).toEqual([detailPath(locale, slugs[JOBS_PAGE_SIZE]!)]);
      } else {
        expect(archiveHtml(locale, 2)).toBeUndefined();
      }
    }

    expect(readActiveJobCountsSnapshotByLocale(rootDir)).toEqual({
      available: true,
      counts: { it: 2, en: 2, de: 2, fr: 2 },
    });
    expect(getActiveJobCountsByLocale(rootDir)).toEqual({ it: 2, en: 2, de: 2, fr: 2 });

    fs.writeFileSync(jobsFile, '[]');
    const emptyInventory = emit();
    expect(readActiveJobCountsSnapshotByLocale(rootDir)).toEqual({
      available: true,
      counts: { it: 0, en: 0, de: 0, fr: 0 },
    });
    expect(getActiveJobCountsByLocale(rootDir)).toEqual({ it: 0, en: 0, de: 0, fr: 0 });
    for (const locale of HUB_LOCALES) {
      expect(archiveHtmlFrom(emptyInventory, locale)).toContain(archiveCopy[locale].zero);
    }

    fs.rmSync(jobsFile);
    const unavailableInventory = emit();
    expect(readActiveJobCountsSnapshotByLocale(rootDir)).toEqual({
      available: false,
      counts: { it: 0, en: 0, de: 0, fr: 0 },
    });
    expect(getActiveJobCountsByLocale(rootDir)).toEqual({ it: 0, en: 0, de: 0, fr: 0 });
    for (const locale of HUB_LOCALES) {
      expect(archiveHtmlFrom(unavailableInventory, locale)).toContain(archiveCopy[locale].unavailable);
    }

    fs.writeFileSync(jobsFile, '{ malformed inventory');
    expect(readActiveJobCountsSnapshotByLocale(rootDir).available).toBe(false);
  });
});
