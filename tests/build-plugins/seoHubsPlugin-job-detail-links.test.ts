import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCantonArchiveJobHref, emitSeoHubs } from '../../build-plugins/seoHubsPlugin';
import { readActiveJobCountsSnapshotByLocale } from '../../build-plugins/jobBoardSeo';
import { HUB_LOCALES, HUB_SLUGS, JOBS_PAGE_SIZE, hubSlugFor } from '../../build-plugins/seoHubsData';
import { KNOWN_SLUGS_LEGACY_FILE, writeAllKnownJobSlugs } from '../../scripts/lib/all-known-job-slugs-store.mjs';

describe('SEO job archive detail links', () => {
  let rootDir = '';

  afterEach(() => {
    if (rootDir) fs.rmSync(rootDir, { recursive: true, force: true });
    rootDir = '';
  });

  it('rebuilds historical registry links under the current canton section', () => {
    expect(buildCantonArchiveJobHref(
      'it',
      'ZH',
      '/cerca-lavoro-ticino/translated-zurich-job/',
      'fallback-slug',
    )).toBe('/cerca-lavoro-zurigo/translated-zurich-job/');
    expect(buildCantonArchiveJobHref(
      'en',
      'ZH',
      '/en/find-jobs-ticino/translated-zurich-job/',
      'fallback-slug',
    )).toBe('/en/find-jobs-zurich/translated-zurich-job/');
    expect(buildCantonArchiveJobHref(
      'it',
      'ZH',
      'https://foreign.example/job/translated-zurich-job/',
      'fallback-slug',
    )).toBe('/cerca-lavoro-zurigo/fallback-slug/');
    expect(buildCantonArchiveJobHref(
      'it',
      'ZH',
      '/it/calcola-stipendio/',
      'fallback-slug',
    )).toBe('/cerca-lavoro-zurigo/fallback-slug/');
  });

  it('reports live jobs separately from published pages and preserves detail links when moving unnamed jobs', () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-hub-job-archive-'));
    const distDir = path.join(rootDir, 'dist');
    fs.mkdirSync(path.join(rootDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'services'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'services/jobDataNormalization.ts'), 'export const CRAWLED_COMPANY_LOGOS = {};');

    const namedSlugs = Array.from({ length: JOBS_PAGE_SIZE }, (_, index) => `role-${String(index).padStart(3, '0')}`);
    const slugs = ['0-0-0-0', '1', ...namedSlugs];
    const detailPath = (locale: typeof HUB_LOCALES[number], slug: string) =>
      HUB_SLUGS[locale].jobsAll.replace(/[^/]+\/$/, `${slug}/`);
    const registry = slugs.map((slug) => {
      const translations = HUB_LOCALES.map((locale) => {
        const href = detailPath(locale, slug);
        const detailFile = path.join(distDir, href.slice(1), 'index.html');
        fs.mkdirSync(path.dirname(detailFile), { recursive: true });
        fs.writeFileSync(detailFile, '<!doctype html>');
        return [locale, href];
      });
      return [slug, Object.fromEntries(translations)] as const;
    });

    const jobsFile = path.join(rootDir, 'data/jobs.json');
    const activeJobs = [
      { id: 'role-000', title: 'Ruolo Ticino', company: 'Esempio SA', canton: 'TI' },
      { id: 'role-001', title: 'Ruolo Zurigo', company: 'Esempio AG', canton: 'ZH' },
    ];
    fs.writeFileSync(jobsFile, JSON.stringify([
      ...activeJobs,
      activeJobs[0],
      { id: 'role-002', title: 'Ruolo scaduto', company: 'Esempio SA', canton: 'TI', expired: true },
    ]));

    const emit = (entries: typeof registry) => {
      // Write the legacy input directly because the sharded writer sorts keys.
      fs.writeFileSync(path.join(rootDir, KNOWN_SLUGS_LEGACY_FILE), JSON.stringify(Object.fromEntries(entries)));
      const pages = new Map<string, string>();
      emitSeoHubs({
        rootDir, distDir, fs, np: path, entryJs: '', entryCss: '', hasSpaBundle: false,
        qw: (file, html) => { pages.set(path.relative(distDir, file), html); },
      });
      return pages;
    };
    const archiveHtml = (pages: Map<string, string>, archivePath: string) =>
      pages.get(path.join(archivePath.slice(1), 'index.html'));
    const detailLinks = (html: string) =>
      [...html.matchAll(/<a class="s-7DS5hj" href="([^"]+)">([^<]+)<\/a>/g)].map((match) => match[1]);

    const output = emit(registry);
    const reorderedOutput = emit([...registry].reverse());
    const copy = {
      it: ['Archivio degli annunci: attivi e scaduti', '2 offerte attive · 2 pagine in archivio', 'Annuncio senza titolo'],
      en: ['Job listings archive: active and expired', '2 active openings · 1 archive page', 'Untitled job listing'],
      de: ['Stellenarchiv: aktive und abgelaufene Anzeigen', '2 aktive Stellen · 1 Archivseite', 'Stellenanzeige ohne Titel'],
      fr: ['Archives des offres : actives et expirées', '2 offres actives · 1 page d’archives', 'Offre sans titre'],
    };
    for (const locale of HUB_LOCALES) {
      const base = HUB_SLUGS[locale].jobsAll;
      const first = archiveHtml(output, base)!;
      const second = archiveHtml(output, `${base}page-2/`);
      expect(first).toBe(archiveHtml(reorderedOutput, base));
      expect(second).toBe(archiveHtml(reorderedOutput, `${base}page-2/`));
      expect(first).toMatch(new RegExp(`<h1[^>]*>${copy[locale][0]}</h1>`));
      expect(first).toContain(copy[locale][1]);
      expect(first).toContain(`"numberOfItems":${slugs.length}`);

      if (locale === 'it') {
        expect(detailLinks(first)).toEqual(namedSlugs.map((slug) => detailPath(locale, slug)));
        expect(detailLinks(second!)).toEqual(slugs.slice(0, 2).map((slug) => detailPath(locale, slug)));
        expect(second).toContain(copy[locale][2]);
        expect(first).toContain(`rel="next" href="https://frontaliereticino.ch${base}page-2/"`);
        expect(second).toContain(`rel="prev" href="https://frontaliereticino.ch${base}"`);
      } else {
        expect(detailLinks(first)).toEqual([...slugs.slice(2, JOBS_PAGE_SIZE), ...slugs.slice(0, 2)]
          .map((slug) => detailPath(locale, slug)));
        expect(first).toContain(copy[locale][2]);
        expect(second).toBeUndefined();
        expect(first).not.toContain('rel="next"');
        expect(first).not.toContain(`${base}page-2/`);
      }
    }

    fs.writeFileSync(jobsFile, JSON.stringify([]));
    const emptyInventoryOutput = emit(registry);
    const emptyInventoryCopy = {
      it: '0 offerte attive · 2 pagine in archivio',
      en: '0 active openings · 1 archive page',
      de: '0 aktive Stellen · 1 Archivseite',
      fr: '0 offres actives · 1 page d’archives',
    };
    for (const locale of HUB_LOCALES) {
      expect(archiveHtml(emptyInventoryOutput, HUB_SLUGS[locale].jobsAll)).toContain(emptyInventoryCopy[locale]);
    }

    fs.unlinkSync(jobsFile);
    const missingInventoryOutput = emit(registry);
    const unavailableCopy = {
      it: 'Conteggio delle offerte attive non disponibile · 2 pagine in archivio',
      en: 'Active listing count unavailable · 1 archive page',
      de: 'Anzahl aktiver Stellen nicht verfügbar · 1 Archivseite',
      fr: 'Nombre d’offres actives indisponible · 1 page d’archives',
    };
    for (const locale of HUB_LOCALES) {
      expect(archiveHtml(missingInventoryOutput, HUB_SLUGS[locale].jobsAll)).toContain(unavailableCopy[locale]);
    }

    fs.writeFileSync(jobsFile, '{ malformed inventory');
    expect(readActiveJobCountsSnapshotByLocale(rootDir)).toEqual({
      available: false,
      counts: { it: 0, en: 0, de: 0, fr: 0 },
    });
  });

  it('does not link historical registry entries without an emitted detail page', () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-hub-job-links-'));
    const dataDir = path.join(rootDir, 'data');
    const distDir = path.join(rootDir, 'dist');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(distDir, { recursive: true });
    fs.mkdirSync(path.join(rootDir, 'services'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'services/jobDataNormalization.ts'), 'export const CRAWLED_COMPANY_LOGOS = {};');

    const emittedPath = '/cerca-lavoro-appenzello/published-listing/';
    const retiredPath = '/cerca-lavoro-appenzello/retired-listing/';
    writeAllKnownJobSlugs({
      'published-listing': { it: emittedPath },
      'retired-listing': { it: retiredPath },
    }, rootDir);
    const emittedFile = path.join(distDir, emittedPath.slice(1), 'index.html');
    fs.mkdirSync(path.dirname(emittedFile), { recursive: true });
    fs.writeFileSync(emittedFile, '<!doctype html><title>Published listing</title>');

    emitSeoHubs({
      rootDir,
      distDir,
      fs,
      np: path,
      entryJs: '/assets/entry.js',
      entryCss: '/assets/entry.css',
      hasSpaBundle: false,
      qw: (file, html) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, html);
      },
    });

    const hubFile = path.join(distDir, HUB_SLUGS.it.jobsAll.slice(1), 'index.html');
    const html = fs.readFileSync(hubFile, 'utf8');
    expect(html).toContain(`href="${emittedPath}"`);
    expect(html).not.toContain(`href="${retiredPath}"`);

    // The legacy company directory lives outside the job-board section.
    // Its existence must not suppress the canton-local company indexes.
    for (const locale of HUB_LOCALES) {
      const companyPath = hubSlugFor('TI', locale, 'aziende');
      const companyHtml = fs.readFileSync(path.join(distDir, companyPath.slice(1), 'index.html'), 'utf8');
      expect(companyHtml).toContain(`<link rel="canonical" href="https://frontaliereticino.ch${companyPath}">`);
      for (const alternate of HUB_LOCALES) {
        expect(companyHtml).toContain(`<link rel="alternate" hreflang="${alternate}" href="https://frontaliereticino.ch${hubSlugFor('TI', alternate, 'aziende')}">`);
      }
    }
  });
});
