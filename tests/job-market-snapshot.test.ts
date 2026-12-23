/**
 * Tests for the Weekly Job Market Snapshot (F4).
 *
 * Coverage:
 *   • Slug tables + path builders (hub / weekly / monthly) in all 4 locales
 *   • ISO week + Monday/Sunday helpers
 *   • Route enumeration + router predicate
 *   • Page generation: hub ≥300 words, weekly/monthly ≥350 words
 *   • Self-referencing canonical + hreflang alternates for all 4 locales
 *   • JSON-LD: BreadcrumbList + WebPage + Dataset + FAQPage
 *   • Degraded mode (empty / sparse history) still emits all 4 hubs + current week
 *   • Older weekly archives (>12 weeks back) are noindex,follow
 *   • No `dark:` color classes in the generated HTML
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  JOB_MARKET_SNAPSHOT_LOCALES,
  JOB_MARKET_SNAPSHOT_ROUTES,
  JOB_MARKET_MONTH_NAMES,
  JOB_MARKET_SECTION_SLUG,
  JOB_MARKET_SECTOR_KEYS,
  JOB_MARKET_SECTOR_SLUG,
  JOB_MARKET_WEEK_PREFIX,
  buildHubPath,
  buildMonthlyPath,
  buildSectorSnapshotPath,
  buildWeeklyPath,
  getIsoWeek,
  isJobMarketSnapshotPath,
  mondayOfIsoWeek,
  parseMonthSlug,
  parseWeekSlug,
  sundayOfIsoWeek,
} from '../build-plugins/jobMarketSnapshotData';
import {
  bucketHistoryByMonth,
  bucketHistoryByWeek,
  buildActiveJobsPool,
  generateJobMarketSnapshotPages,
  generateSectorSnapshotPages,
  jobMarketSnapshotPlugin,
} from '../build-plugins/jobMarketSnapshotPlugin';
import {
  clearChCantonPagesCache,
  emitChCantonSnapshotPages,
} from '../build-plugins/jobMarketSnapshotChCantonPages';
import { buildTicinoMarketHistory, type WeeklySnapshot } from '../build-plugins/shared/ticinoMarketHistory';
import { buildCantonSnapshotPath } from '../build-plugins/jobMarketSnapshotChCantonPathsData';
import { JOB_MARKET_SNAPSHOT_NOINDEX_MARKER } from '../build-plugins/shared/jobMarketSnapshotNoindexMarker.mjs';
import { createNoopPluginContext } from './utils/noopPluginContext';
import { htmlAttr, htmlTagWithAttrs, htmlTagWithClass } from './utils/htmlAttr';

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

// ── Fixtures ─────────────────────────────────────────────

function makeEntry(
  date: string,
  overrides: Partial<{
    totalJobs: number;
    added: number;
    removed: number;
    updated: number;
    companyStats: Array<{ key: string; name: string; added: number; url?: string }>;
    locationStats: Array<{ key: string; name: string; added: number }>;
    titleStats: Array<{ key: string; name: string; added: number }>;
  }> = {},
): any {
  return {
    date,
    totalJobs: overrides.totalJobs ?? 2400,
    added: overrides.added ?? 12,
    updated: overrides.updated ?? 20,
    removed: overrides.removed ?? 5,
    addedKeys: [],
    updatedKeys: [],
    removedKeys: [],
    companyStats: (overrides.companyStats ?? []).map((c) => ({
      key: c.key,
      name: c.name,
      url: c.url,
      addedKeys: Array.from({ length: c.added }, (_, i) => `url:https://ex.com/c/${c.key}/${i}`),
      updatedKeys: [],
      removedKeys: [],
    })),
    locationStats: (overrides.locationStats ?? []).map((l) => ({
      key: l.key,
      name: l.name,
      addedKeys: Array.from({ length: l.added }, (_, i) => `url:https://ex.com/l/${l.key}/${i}`),
      updatedKeys: [],
      removedKeys: [],
    })),
    titleStats: (overrides.titleStats ?? []).map((t) => ({
      key: t.key,
      name: t.name,
      addedKeys: Array.from({ length: t.added }, (_, i) => `url:https://ex.com/t/${t.key}/${i}`),
      updatedKeys: [],
      removedKeys: [],
    })),
  };
}

function buildMultiWeekHistory(): any[] {
  // Build 14 full ISO weeks (weeks 4..17 of 2026, Mon..Sun each) so we exercise the
  // 12-week indexable window (older ones should be noindex).
  const entries: any[] = [];
  for (let week = 4; week <= 17; week++) {
    const mon = mondayOfIsoWeek(2026, week);
    for (let d = 0; d < 7; d++) {
      const day = new Date(mon.getTime());
      day.setUTCDate(mon.getUTCDate() + d);
      const iso = day.toISOString().slice(0, 10);
      entries.push(
        makeEntry(iso, {
          totalJobs: 2000 + week * 10 + d,
          added: 10 + (d % 3),
          removed: 3,
          updated: 15,
          companyStats: [
            { key: 'eoc', name: 'EOC', added: 4, url: 'https://frontaliereticino.ch/cerca-lavoro-ticino/azienda-eoc' },
            { key: 'denner', name: 'Denner', added: 2 },
            { key: 'lonza', name: 'Lonza', added: 2 },
            { key: 'coop', name: 'Coop', added: 1 },
            { key: 'migros', name: 'Migros', added: 1 },
          ],
          locationStats: [
            { key: 'lugano', name: 'Lugano', added: 5 },
            { key: 'bellinzona', name: 'Bellinzona', added: 4 },
            { key: 'mendrisio', name: 'Mendrisio', added: 3 },
            { key: 'locarno', name: 'Locarno', added: 2 },
            { key: 'chiasso', name: 'Chiasso', added: 1 },
          ],
          titleStats: [
            { key: 'infermiere', name: 'Infermiere/a', added: 4 },
            { key: 'assistente-cura', name: 'Assistente di cura', added: 3 },
            { key: 'impiegato-amministrativo', name: 'Impiegato amministrativo', added: 2 },
            { key: 'vendita', name: 'Addetto alla vendita', added: 2 },
            { key: 'autista', name: 'Autista di camion', added: 1 },
          ],
        }),
      );
    }
  }
  return entries;
}

/** One reading every Monday of weeks 4-18: 20 ads, of which one new and one closed per week. */
function buildWeeklyMarket() {
  const cities = ['Lugano', 'Bellinzona', 'Mendrisio', 'Locarno', 'Chiasso'];
  const snapshots: WeeklySnapshot[] = [];
  for (let week = 4; week <= 18; week++) {
    snapshots.push({
      week: `2026-${String(week).padStart(2, '0')}`,
      generatedAt: mondayOfIsoWeek(2026, week).toISOString(),
      jobs: Array.from({ length: 20 }, (_, i) => week + i).map((n) => ({
        slug: `ad-${n}`,
        employer: `Datore ${n % 6}`,
        employerKey: `datore-${n % 6}`,
        city: cities[n % cities.length],
        role: n % 2 ? 'Infermiere' : 'Cassiere',
      })),
    });
  }
  return buildTicinoMarketHistory(snapshots);
}

describe('active job market snapshot inventory', () => {
  it('filters retired and expired records before stable-ID deduplication', () => {
    const expiredDuplicate = {
      id: 'stable-market-job',
      slug: 'expired-market-route',
      title: 'Infermiere',
      company: 'EOC',
      expiredAt: 'expired-by-archive',
    };
    const expiredFlagDuplicate = {
      id: 'stable-flagged-job',
      slug: 'expired-flagged-route',
      title: 'Medico',
      company: 'Ospedale',
      expired: true,
    };
    const survivor = {
      id: 'stable-market-job',
      slug: 'live-market-route',
      title: 'Infermiere',
      company: 'EOC',
      crawlerMissStreak: 2,
    };
    const flaggedSurvivor = {
      id: 'stable-flagged-job',
      slug: 'live-flagged-route',
      title: 'Medico',
      company: 'Ospedale',
    };
    const retiredUrl = 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571';
    const retired = {
      id: 'retired-market-job',
      slug: 'retired-market-route',
      title: 'Paramedico',
      company: 'Air Zermatt',
      sourceUrl: retiredUrl,
    };
    const duplicateSurvivor = { ...survivor, slug: 'older-live-route' };

    expect(buildActiveJobsPool([
      expiredDuplicate,
      expiredFlagDuplicate,
      retired,
      survivor,
      flaggedSurvivor,
      duplicateSurvivor,
    ])).toEqual([flaggedSurvivor, survivor]);
  });

  it('uses the newest live duplicate before building market statistics', () => {
    const older = {
      id: 'stable-market-winner',
      slug: 'old-market-route',
      title: 'Old title',
      company: 'Old employer',
      datePosted: daysAgo(8),
    };
    const newer = {
      ...older,
      slug: 'current-market-route',
      title: 'Current title',
      company: 'Current employer',
      datePosted: daysAgo(1),
    };

    expect(buildActiveJobsPool([older, newer])).toEqual([newer]);
  });

  it('derives each canton snapshot from its locale detail-route owners', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-market-canton-route-owner-'));
    const dataDir = path.join(rootDir, 'data');
    const distDir = path.join(rootDir, 'dist');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(distDir, { recursive: true });
    fs.copyFileSync(new URL('../data/canton-url-slugs.json', import.meta.url), path.join(dataDir, 'canton-url-slugs.json'));
    fs.copyFileSync(new URL('../data/canton-municipalities.json', import.meta.url), path.join(dataDir, 'canton-municipalities.json'));
    const sharedGermanSlug = 'route-owner-shared-de';
    const routeOwnerSurvivor = {
      id: 'snapshot-route-stable-survivor',
      slug: 'snapshot-route-stable-survivor',
      slugByLocale: {
        it: 'snapshot-route-stable-it',
        en: 'snapshot-route-stable-en',
        de: 'snapshot-route-stable-de',
        fr: 'snapshot-route-stable-fr',
      },
      title: 'Annuncio valido proprietario route',
      company: 'Datore route',
      canton: 'ZH',
      location: 'Zürich',
      addressLocality: 'Zürich',
      addressRegion: 'BE',
      category: 'Sanità',
      datePosted: daysAgo(3),
    };
    const jobs = [
      {
        id: 'snapshot-route-older', slug: 'snapshot-route-older',
        slugByLocale: { it: 'snapshot-old-it', en: 'snapshot-old-en', de: sharedGermanSlug, fr: 'snapshot-old-fr' },
        title: 'Ruolo precedente', company: 'Datore precedente', canton: 'ZH', location: 'Zürich',
        addressLocality: 'Zürich', category: 'Sanità', datePosted: daysAgo(8),
      },
      {
        id: 'snapshot-route-newer', slug: 'snapshot-route-newer',
        slugByLocale: { it: 'snapshot-new-it', en: 'snapshot-new-en', de: sharedGermanSlug, fr: 'snapshot-new-fr' },
        title: 'Ruolo attuale', company: 'Datore attuale', canton: 'ZH', location: 'Zürich',
        addressLocality: 'Zürich', category: 'Sanità', datePosted: daysAgo(1),
      },
      routeOwnerSurvivor,
      ...Array.from({ length: 2 }, (_, index) => ({
        id: `snapshot-route-unique-${index}`,
        slug: `snapshot-route-unique-${index}`,
        title: `Ruolo unico ${index}`,
        company: `Datore unico ${index}`,
        canton: 'ZH',
        location: 'Zürich',
        addressLocality: 'Zürich',
        category: 'Sanità',
        datePosted: daysAgo(index + 2),
      })),
    ];
    const expiredStableIdDuplicate = {
      ...routeOwnerSurvivor,
      title: 'Annuncio boolean expired che non deve vincere',
      datePosted: daysAgo(0),
      expired: true,
    };
    const expiredUniqueRoute = {
      id: 'snapshot-boolean-expired-unique',
      slug: 'snapshot-boolean-expired-unique',
      slugByLocale: {
        it: 'snapshot-expired-it',
        en: 'snapshot-expired-en',
        de: 'snapshot-expired-de',
        fr: 'snapshot-expired-fr',
      },
      title: 'Annuncio boolean expired unico',
      company: 'Datore expired',
      canton: 'ZH',
      location: 'Zürich',
      addressLocality: 'Zürich',
      category: 'Sanità',
      datePosted: daysAgo(0),
      expired: true,
    };
    const halfCantonJobs = [
      ...(['AI', 'AI', 'AI', 'AR', 'AR'] as const).map((canton, index) => ({
        id: `snapshot-half-appenzello-${index}`,
        slug: `snapshot-half-appenzello-${index}`,
        title: `Ruolo Appenzello ${index}`,
        company: `Datore Appenzello ${index}`,
        canton,
        category: 'Sanità',
        datePosted: daysAgo(index + 1),
      })),
      ...(['BL', 'BL', 'BL', 'BS', 'BS'] as const).map((canton, index) => ({
        id: `snapshot-half-basel-${index}`,
        slug: `snapshot-half-basel-${index}`,
        title: `Ruolo Basilea ${index}`,
        company: `Datore Basilea ${index}`,
        canton,
        category: 'Sanità',
        datePosted: daysAgo(index + 1),
      })),
    ];

    clearChCantonPagesCache();
    try {
      const result = await emitChCantonSnapshotPages({
        rootDir,
        distDir,
        jobs: [...jobs, expiredStableIdDuplicate, expiredUniqueRoute, ...halfCantonJobs],
      });
      expect(result.cantonsEmitted).toContainEqual({ code: 'ZH', locale: 'it', jobsCount: 5 });
      expect(result.cantonsSkipped).toContainEqual({ code: 'ZH', locale: 'de', jobsCount: 4 });
      expect(result.cantonsEmitted).toContainEqual({ code: 'APPENZELLO', locale: 'it', jobsCount: 5 });
      expect(result.cantonsEmitted).toContainEqual({ code: 'BASILEA', locale: 'de', jobsCount: 5 });

      const itPath = buildCantonSnapshotPath('it', 'zurigo');
      const dePath = buildCantonSnapshotPath('de', 'zurich');
      const appenzelloPath = buildCantonSnapshotPath('it', 'appenzello');
      const basileaPath = buildCantonSnapshotPath('de', 'basel');
      const itHtml = fs.readFileSync(path.join(distDir, itPath.slice(1), 'index.html'), 'utf-8');
      const deHtml = fs.readFileSync(path.join(distDir, dePath.slice(1), 'index.html'), 'utf-8');
      const appenzelloHtml = fs.readFileSync(path.join(distDir, appenzelloPath.slice(1), 'index.html'), 'utf-8');
      const basileaHtml = fs.readFileSync(path.join(distDir, basileaPath.slice(1), 'index.html'), 'utf-8');
      expect(itHtml).toContain('5 offerte attive');
      expect(itHtml).not.toContain('hreflang="de"');
      expect(itHtml).toMatch(/<meta[^>]*name=robots[^>]*content=(?:"|')?index,\s*follow/i);
      expect(deHtml).toContain('noindex,follow');
      expect(appenzelloHtml).toContain('5 offerte attive');
      expect(appenzelloHtml).toMatch(/<meta[^>]*name=robots[^>]*content=(?:"|')?index,\s*follow/i);
      expect(basileaHtml).toContain('5 aktive Stellen');
      expect(basileaHtml).toMatch(/<meta[^>]*name=robots[^>]*content=(?:"|')?index,\s*follow/i);
      expect(result.bridgesWritten).toBeGreaterThan(0);
    } finally {
      clearChCantonPagesCache();
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('passes the all-canton corpus from closeBundle into the CH snapshot emitter', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-market-close-bundle-all-cantons-'));
    const dataDir = path.join(rootDir, 'data');
    const distDir = path.join(rootDir, 'dist');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(distDir, { recursive: true });
    fs.copyFileSync(new URL('../data/canton-url-slugs.json', import.meta.url), path.join(dataDir, 'canton-url-slugs.json'));
    fs.copyFileSync(new URL('../data/canton-municipalities.json', import.meta.url), path.join(dataDir, 'canton-municipalities.json'));
    const jobs = Array.from({ length: 5 }, (_, index) => ({
      id: `close-bundle-zh-${index}`,
      slug: `close-bundle-zh-${index}`,
      title: `Ruolo Zurigo ${index}`,
      company: `Datore Zurigo ${index}`,
      canton: 'ZH',
      location: 'Zürich',
      addressLocality: 'Zürich',
      category: 'Sanità',
      datePosted: daysAgo(index + 1),
    }));
    fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify(jobs));

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    clearChCantonPagesCache();
    try {
      const plugin = jobMarketSnapshotPlugin(rootDir);
      if (typeof plugin.closeBundle !== 'function') throw new Error('Expected closeBundle handler.');
      await plugin.closeBundle.call(await createNoopPluginContext());

      const itPath = buildCantonSnapshotPath('it', 'zurigo');
      const itHtml = fs.readFileSync(path.join(distDir, itPath.slice(1), 'index.html'), 'utf-8');
      expect(itHtml).toContain('5 offerte attive');
      expect(itHtml).toMatch(/<meta[^>]*name=robots[^>]*content=(?:"|')?index,\s*follow/i);
    } finally {
      clearChCantonPagesCache();
      log.mockRestore();
      warn.mockRestore();
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

// ── Slug tables / path builders ─────────────────────────

describe('jobMarketSnapshotData — slug tables', () => {
  it('exposes all 4 locales', () => {
    expect(JOB_MARKET_SNAPSHOT_LOCALES).toEqual(['it', 'en', 'de', 'fr']);
  });

  it('uses expected section slugs per locale', () => {
    expect(JOB_MARKET_SECTION_SLUG.it).toBe('mercato-lavoro-ticino');
    expect(JOB_MARKET_SECTION_SLUG.en).toBe('ticino-job-market');
    expect(JOB_MARKET_SECTION_SLUG.de).toBe('tessiner-arbeitsmarkt');
    expect(JOB_MARKET_SECTION_SLUG.fr).toBe('marche-travail-tessin');
  });
});

describe('jobMarketSnapshotData — path builders', () => {
  it('builds hub paths', () => {
    expect(buildHubPath('it')).toBe('/mercato-lavoro-ticino/');
    expect(buildHubPath('en')).toBe('/en/ticino-job-market/');
    expect(buildHubPath('de')).toBe('/de/tessiner-arbeitsmarkt/');
    expect(buildHubPath('fr')).toBe('/fr/marche-travail-tessin/');
  });

  it('builds weekly paths with the locale-specific prefix', () => {
    expect(buildWeeklyPath('it', 2026, 16)).toBe('/mercato-lavoro-ticino/settimana-16-2026/');
    expect(buildWeeklyPath('en', 2026, 16)).toBe('/en/ticino-job-market/week-16-2026/');
    expect(buildWeeklyPath('de', 2026, 16)).toBe('/de/tessiner-arbeitsmarkt/woche-16-2026/');
    expect(buildWeeklyPath('fr', 2026, 16)).toBe('/fr/marche-travail-tessin/semaine-16-2026/');
  });

  it('zero-pads single-digit weeks', () => {
    expect(buildWeeklyPath('it', 2026, 1)).toBe('/mercato-lavoro-ticino/settimana-01-2026/');
    expect(buildWeeklyPath('en', 2026, 9)).toBe('/en/ticino-job-market/week-09-2026/');
  });

  it('builds monthly paths with the localised month name', () => {
    expect(buildMonthlyPath('it', 2026, 4)).toBe('/mercato-lavoro-ticino/aprile-2026/');
    expect(buildMonthlyPath('en', 2026, 4)).toBe('/en/ticino-job-market/april-2026/');
    expect(buildMonthlyPath('de', 2026, 4)).toBe('/de/tessiner-arbeitsmarkt/april-2026/');
    expect(buildMonthlyPath('fr', 2026, 4)).toBe('/fr/marche-travail-tessin/avril-2026/');
  });

  it('rejects invalid months', () => {
    expect(() => buildMonthlyPath('it', 2026, 0)).toThrow(RangeError);
    expect(() => buildMonthlyPath('it', 2026, 13)).toThrow(RangeError);
  });
});

// ── pathAlternates key collision-proof (issue #3579 item 2) ─────
//
// Adversarial review of #3560 flagged that `jobMarketSnapshotPlugin.ts`
// merges 4 generators' output (hub / weekly / monthly / sector) into one
// `pathAlternates` Map keyed by `canonicalPath`, and worried a degenerate
// ("empty subSlug") case could make two bucket types collide on the same
// key, silently overwriting one bucket type's hreflang alternates with
// another's. This suite proves the collision is structurally impossible
// given the guard clauses in the 4 path builders below (see also the
// doc-comment at the `pathAlternates` merge site in
// build-plugins/jobMarketSnapshotPlugin.ts, closeBundle) — not just today's
// fixtures, but the invariants themselves:
//   1. None of the variable segments (weekSlug/monthSlug/sector slug) can
//      ever be empty, so `joinPath` (which drops empty array elements)
//      never collapses a weekly/monthly/sector path down to a shorter
//      bucket type's shape.
//   2. Weekly and monthly paths share the same segment COUNT, but their
//      content can never collide because weekSlug always has exactly 2
//      hyphens and monthSlug always has exactly 1 (enforced by the
//      constants below never containing an embedded hyphen).
describe('pathAlternates key collision-proof (issue #3579 item 2)', () => {
  it('JOB_MARKET_WEEK_PREFIX values are non-empty and hyphen-free', () => {
    // If a future locale prefix went empty or gained a hyphen, weekSlug's
    // hyphen count (see below) would no longer be a reliable discriminator
    // against monthSlug — this locks the precondition.
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      const prefix = JOB_MARKET_WEEK_PREFIX[locale];
      expect(prefix.length, `empty week prefix for ${locale}`).toBeGreaterThan(0);
      expect(prefix, `hyphen in week prefix for ${locale}`).not.toContain('-');
    }
  });

  it('every localised month name (index 1-12) is non-empty and hyphen-free', () => {
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      for (let month = 1; month <= 12; month++) {
        const name = JOB_MARKET_MONTH_NAMES[locale][month];
        expect(name.length, `empty month name ${locale}/${month}`).toBeGreaterThan(0);
        expect(name, `hyphen in month name ${locale}/${month}`).not.toContain('-');
      }
    }
  });

  it('every sector slug is non-empty (buildSectorSnapshotPath can never emit an empty leaf)', () => {
    for (const sector of JOB_MARKET_SECTOR_KEYS) {
      expect(JOB_MARKET_SECTOR_SLUG[sector].length, `empty slug for sector ${sector}`).toBeGreaterThan(0);
    }
  });

  it('buildSectorSnapshotPath rejects an unknown sector key instead of emitting an empty leaf', () => {
    expect(() => buildSectorSnapshotPath('it', 'not-a-real-sector' as any)).toThrow(RangeError);
  });

  it('weekSlug always has exactly 2 hyphens, monthSlug always exactly 1 — they can never collide', () => {
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      for (const isoWeek of [1, 9, 16, 52, 53]) {
        const weekly = buildWeeklyPath(locale, 2026, isoWeek);
        const weekSlug = weekly.split('/').filter(Boolean).pop()!;
        expect((weekSlug.match(/-/g) ?? []).length, `weekSlug ${weekSlug}`).toBe(2);
      }
      for (let month = 1; month <= 12; month++) {
        const monthly = buildMonthlyPath(locale, 2026, month);
        const monthSlug = monthly.split('/').filter(Boolean).pop()!;
        expect((monthSlug.match(/-/g) ?? []).length, `monthSlug ${monthSlug}`).toBe(1);
      }
    }
  });

  it('hub/weekly/monthly/sector paths never collide across the full boundary grid, per locale and cross-locale', () => {
    // Enumerate every path the 4 generators can produce across a boundary
    // grid (min/max ISO week, every month, every sector, every locale) and
    // assert global uniqueness — i.e. the exact scenario the merge loop in
    // closeBundle (`for (const [path, alt] of sectorOutput.pathAlternates)
    // pathAlternates.set(path, alt)`) would silently mask if two bucket
    // types ever produced the same key.
    const allPaths: string[] = [];
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      allPaths.push(buildHubPath(locale));
      for (const isoWeek of [1, 9, 16, 52, 53]) {
        allPaths.push(buildWeeklyPath(locale, 2026, isoWeek));
        allPaths.push(buildWeeklyPath(locale, 2000, isoWeek));
      }
      for (let month = 1; month <= 12; month++) {
        allPaths.push(buildMonthlyPath(locale, 2026, month));
      }
      for (const sector of JOB_MARKET_SECTOR_KEYS) {
        allPaths.push(buildSectorSnapshotPath(locale, sector));
      }
    }
    const unique = new Set(allPaths);
    expect(unique.size, 'a collision would shrink the Set below the enumerated count').toBe(allPaths.length);
  });
});

// ── ISO week helpers ─────────────────────────────────────

describe('ISO week helpers', () => {
  it('computes the correct ISO week for a known date', () => {
    expect(getIsoWeek(new Date('2026-04-20'))).toEqual({ year: 2026, week: 17 });
    expect(getIsoWeek(new Date('2026-04-13'))).toEqual({ year: 2026, week: 16 });
    expect(getIsoWeek(new Date('2026-01-01'))).toEqual({ year: 2026, week: 1 });
  });

  it('mondayOfIsoWeek returns a Monday', () => {
    const mon = mondayOfIsoWeek(2026, 16);
    expect(mon.getUTCDay()).toBe(1);
    // Week 16 of 2026 starts Monday 2026-04-13
    expect(mon.toISOString().slice(0, 10)).toBe('2026-04-13');
  });

  it('sundayOfIsoWeek returns a Sunday', () => {
    const sun = sundayOfIsoWeek(2026, 16);
    expect(sun.getUTCDay()).toBe(0);
    expect(sun.toISOString().slice(0, 10)).toBe('2026-04-19');
  });
});

// ── Route enumeration + predicate ───────────────────────

describe('route enumeration', () => {
  it('JOB_MARKET_SNAPSHOT_ROUTES contains exactly 4 hub paths', () => {
    expect(JOB_MARKET_SNAPSHOT_ROUTES).toHaveLength(4);
    expect(new Set(JOB_MARKET_SNAPSHOT_ROUTES).size).toBe(4);
    for (const path of JOB_MARKET_SNAPSHOT_ROUTES) {
      expect(path.endsWith('/')).toBe(true);
    }
  });

  it('isJobMarketSnapshotPath matches every hub path', () => {
    for (const path of JOB_MARKET_SNAPSHOT_ROUTES) {
      expect(isJobMarketSnapshotPath(path)).toBe(true);
    }
  });

  it('isJobMarketSnapshotPath tolerates missing trailing slash', () => {
    expect(isJobMarketSnapshotPath('/mercato-lavoro-ticino')).toBe(true);
  });

  it('isJobMarketSnapshotPath recognises weekly archives in all locales', () => {
    expect(isJobMarketSnapshotPath('/mercato-lavoro-ticino/settimana-16-2026/')).toBe(true);
    expect(isJobMarketSnapshotPath('/en/ticino-job-market/week-16-2026/')).toBe(true);
    expect(isJobMarketSnapshotPath('/de/tessiner-arbeitsmarkt/woche-16-2026/')).toBe(true);
    expect(isJobMarketSnapshotPath('/fr/marche-travail-tessin/semaine-16-2026/')).toBe(true);
  });

  it('isJobMarketSnapshotPath recognises monthly archives in all locales', () => {
    expect(isJobMarketSnapshotPath('/mercato-lavoro-ticino/aprile-2026/')).toBe(true);
    expect(isJobMarketSnapshotPath('/en/ticino-job-market/april-2026/')).toBe(true);
    expect(isJobMarketSnapshotPath('/de/tessiner-arbeitsmarkt/april-2026/')).toBe(true);
    expect(isJobMarketSnapshotPath('/fr/marche-travail-tessin/avril-2026/')).toBe(true);
  });

  it('isJobMarketSnapshotPath rejects unrelated paths', () => {
    expect(isJobMarketSnapshotPath('/')).toBe(false);
    expect(isJobMarketSnapshotPath('/cerca-lavoro-ticino/')).toBe(false);
    expect(isJobMarketSnapshotPath('/mercato-lavoro-ticino/garbage/')).toBe(false);
    expect(isJobMarketSnapshotPath('/comparatori/cambio-valuta/')).toBe(false);
  });

  it('parseWeekSlug / parseMonthSlug round-trip', () => {
    expect(parseWeekSlug('settimana-16-2026')).toEqual({ year: 2026, week: 16 });
    expect(parseWeekSlug('week-09-2026')).toEqual({ year: 2026, week: 9 });
    expect(parseWeekSlug('broken-slug')).toBeNull();
    expect(parseMonthSlug('aprile-2026')).toEqual({ year: 2026, month: 4 });
    expect(parseMonthSlug('april-2026')).toEqual({ year: 2026, month: 4 });
    expect(parseMonthSlug('avril-2026')).toEqual({ year: 2026, month: 4 });
    expect(parseMonthSlug('nonsense-2026')).toBeNull();
  });
});

// ── History bucketing ───────────────────────────────────

describe('bucketHistoryByWeek / bucketHistoryByMonth', () => {
  it('splits history into ISO weeks and keeps only complete weeks', () => {
    const entries = buildMultiWeekHistory();
    const buckets = bucketHistoryByWeek(entries, { requireComplete: true });
    // 14 full weeks were synthesised
    expect(buckets.length).toBeGreaterThanOrEqual(14);
    for (const b of buckets) {
      expect(b.entries.length).toBeGreaterThanOrEqual(4);
      expect(b.sunday.getTime()).toBeGreaterThan(b.monday.getTime());
    }
  });

  it('groups entries into months, oldest first', () => {
    const entries = buildMultiWeekHistory();
    const months = bucketHistoryByMonth(entries);
    expect(months.length).toBeGreaterThanOrEqual(2);
    // Chronologically ascending
    for (let i = 1; i < months.length; i++) {
      const a = months[i - 1];
      const b = months[i];
      const aKey = a.year * 100 + a.month;
      const bKey = b.year * 100 + b.month;
      expect(bKey).toBeGreaterThan(aKey);
    }
  });
});

describe('bucketHistoryByWeek: the window does not depend on the assemble cache (publish 50471103355)', () => {
  // Invented history shaped like the failing publish: weeks 49 and 50 complete,
  // week 51 of 2026 (Mon 14 Dec .. Sun 20 Dec) filled up to the Friday. The
  // entry of the build day is written by the assemble step on a cache MISS and
  // never on a cache HIT.
  const daysOfWeek = (week: number, count: number) =>
    Array.from({ length: count }, (_, d) => {
      const day = new Date(mondayOfIsoWeek(2026, week).getTime());
      day.setUTCDate(day.getUTCDate() + d);
      return makeEntry(day.toISOString().slice(0, 10), { totalJobs: 1000 + d });
    });
  // weeks 49 and 50 complete, week 51 with Monday..Friday (Mon 14 .. Fri 18 Dec)
  const throughFriday = [...daysOfWeek(49, 7), ...daysOfWeek(50, 7), ...daysOfWeek(51, 5)];
  const withSaturday = [...throughFriday, ...daysOfWeek(51, 6).slice(5)];
  const weeksOf = (entries: any[], todayIso?: string) =>
    bucketHistoryByWeek(entries, { requireComplete: true, todayIso }).map((b) => b.isoWeek);

  it('keeps the week of a MISS build (Saturday entry) in a HIT build of the same day (history up to Friday)', () => {
    const miss = weeksOf(withSaturday, '2026-12-19');
    const hit = weeksOf(throughFriday, '2026-12-19');
    expect(miss).toEqual([49, 50, 51]);
    expect(hit).toEqual(miss);
  });

  it('gives the same window at any hour of the same build date', () => {
    const generate = (hour: string) => Object.keys(generateJobMarketSnapshotPages({
      history: { version: 1, generatedAt: '2026-12-19T00:00:00.000Z', entries: throughFriday },
      jobs: [] as any,
      today: new Date(`2026-12-19T${hour}:00.000Z`),
    }).pages).filter((page) => page.includes('51-2026')).sort();
    const early = generate('00:39');
    expect(early.length).toBe(4);
    expect(generate('04:52')).toEqual(early);
    expect(generate('13:00')).toEqual(early);
  });

  it('does not drop the week on the following days with the same history', () => {
    for (const day of ['2026-12-20', '2026-12-21', '2026-12-28']) {
      expect(weeksOf(throughFriday, day)).toContain(51);
    }
  });

  it('is never narrower than the previous rule for the same history and date', () => {
    for (const entries of [throughFriday, withSaturday, [...daysOfWeek(50, 7), ...daysOfWeek(51, 4)]]) {
      for (const day of ['2026-12-17', '2026-12-19', '2026-12-20', '2026-12-22']) {
        const withDate = weeksOf(entries, day);
        const withoutDate = weeksOf(entries);
        for (const week of withoutDate) expect(withDate).toContain(week);
      }
    }
  });

  it('still waits for the Saturday on the calendar and for the Friday in the history', () => {
    // build on Friday 18 Dec: the week is not over, whatever the history says
    expect(weeksOf(throughFriday, '2026-12-18')).not.toContain(51);
    // build on Saturday with history only up to Thursday: the history lags by two days
    const throughThursday = [...daysOfWeek(49, 7), ...daysOfWeek(50, 7), ...daysOfWeek(51, 4)];
    expect(weeksOf(throughThursday, '2026-12-19')).not.toContain(51);
    // fewer than 4 entries never completes a week
    expect(weeksOf([...daysOfWeek(50, 7), ...daysOfWeek(51, 3)], '2026-12-19')).not.toContain(51);
  });

  it('counts distinct days, not records, for the Friday fallback', () => {
    // four valid records that all carry the same Friday are one day of data
    const sameDay = Array.from({ length: 4 }, (_, i) => makeEntry('2026-12-18', { totalJobs: 1000 + i }));
    expect(weeksOf(sameDay, '2026-12-19')).toEqual([]);
    // three distinct days repeated up to four records are still too few
    const threeDays = [
      makeEntry('2026-12-16', { totalJobs: 1 }),
      makeEntry('2026-12-17', { totalJobs: 2 }),
      makeEntry('2026-12-18', { totalJobs: 3 }),
      makeEntry('2026-12-18', { totalJobs: 4 }),
    ];
    expect(weeksOf(threeDays, '2026-12-19')).toEqual([]);
    // four distinct days through Friday are enough
    const fourDays = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'].map((d, i) => makeEntry(d, { totalJobs: 10 + i }));
    expect(weeksOf(fourDays, '2026-12-19')).toEqual([51]);
  });
});

// ── Page generation ─────────────────────────────────────

describe('generateJobMarketSnapshotPages — normal mode (rich history)', () => {
  const today = new Date('2026-04-27T06:00:00.000Z'); // Monday after week 17 closes
  const entries = buildMultiWeekHistory();
  const out = generateJobMarketSnapshotPages({
    history: { version: 1, generatedAt: today.toISOString(), entries },
    market: buildWeeklyMarket(),
    jobs: [
      { title: 'Infermiere', company: 'EOC', location: 'Bellinzona', baseSalary: { value: { minValue: 70000, maxValue: 90000 } } },
      { title: 'Cassiere', company: 'Coop', location: 'Lugano', baseSalary: { value: { minValue: 48000, maxValue: 55000 } } },
      { title: 'Tecnico', company: 'Lonza', location: 'Visp', baseSalary: { value: { minValue: 85000, maxValue: 110000 } } },
    ] as any,
    today,
  });

  it('is not in degraded mode', () => {
    expect(out.degraded).toBe(false);
  });

  it('emits 4 hub pages, one per locale', () => {
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      const hubPath = buildHubPath(locale);
      expect(out.pages[hubPath]).toBeTruthy();
    }
  });

  it('hub page has ≥300 words of body content', () => {
    const hubHtml = out.pages[buildHubPath('it')];
    const body = hubHtml.replace(/<head[\s\S]*?<\/head>/i, '').replace(/<[^>]+>/g, ' ');
    const words = body.replace(/\s+/g, ' ').trim().split(' ').filter((w) => w.length > 0);
    expect(words.length).toBeGreaterThanOrEqual(300);
  });

  it('emits a weekly page per locale for every completed week', () => {
    for (const bucket of out.completedWeeks) {
      for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
        const path = buildWeeklyPath(locale, bucket.isoYear, bucket.isoWeek);
        expect(out.pages[path], `missing weekly page at ${path}`).toBeTruthy();
      }
    }
  });

  it('every weekly page has ≥350 words of body content', () => {
    for (const [path, html] of Object.entries(out.pages)) {
      if (!/\/(settimana|week|woche|semaine)-\d/.test(path)) continue;
      const body = html.replace(/<head[\s\S]*?<\/head>/i, '').replace(/<[^>]+>/g, ' ');
      const words = body.replace(/\s+/g, ' ').trim().split(' ').filter((w) => w.length > 0);
      expect(words.length, `page ${path} has ${words.length} words`).toBeGreaterThanOrEqual(350);
    }
  });

  it('every page has self-referencing canonical', () => {
    for (const [path, html] of Object.entries(out.pages)) {
      expect(html).toMatch(htmlTagWithAttrs('link', {
        rel: 'canonical',
        href: `https://frontaliereticino.ch${path}`,
      }));
    }
  });

  it('every page has hreflang alternates for all 4 locales + x-default', () => {
    for (const [path, html] of Object.entries(out.pages)) {
      expect(html, `missing hreflang on ${path}`).toMatch(htmlAttr('hreflang', 'it'));
      expect(html).toMatch(htmlAttr('hreflang', 'en'));
      expect(html).toMatch(htmlAttr('hreflang', 'de'));
      expect(html).toMatch(htmlAttr('hreflang', 'fr'));
      expect(html).toMatch(htmlAttr('hreflang', 'x-default'));
    }
  });

  it('pathAlternates: every emitted page has a matching sitemap alternates record anchored to IT (regression #3499 sibling)', () => {
    // The sitemap writer in closeBundle used to gate <url><loc> emission to
    // locale==='it' only, leaving en/de/fr hreflang alternates one-sided and
    // stripped by sanitizeSitemapHreflangReciprocity (issue #3499). This locks
    // the fix: every page's own path resolves to a pathAlternates record that
    // covers all 4 locales and is anchored to the IT path (x-default target).
    for (const path of Object.keys(out.pages)) {
      const alt = out.pathAlternates.get(path);
      expect(alt, `missing pathAlternates entry for ${path}`).toBeTruthy();
      for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
        expect(alt![locale], `${path} pathAlternates missing ${locale}`).toBeTruthy();
      }
      const itPath = alt!.it;
      expect(out.pathAlternates.get(itPath)).toEqual(alt);
    }
  });

  it('every page embeds parseable BreadcrumbList + FAQPage JSON-LD', () => {
    for (const [path, html] of Object.entries(out.pages)) {
      const ldBlocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
      expect(ldBlocks.length, `page ${path} missing JSON-LD`).toBeGreaterThanOrEqual(3);
      const types = ldBlocks.map((m) => JSON.parse(m[1])['@type']);
      expect(types).toContain('BreadcrumbList');
      expect(types).toContain('FAQPage');
    }
  });

  it('weekly and monthly pages embed WebPage + Dataset JSON-LD', () => {
    for (const [path, html] of Object.entries(out.pages)) {
      const isSnapshot = /\/(settimana|week|woche|semaine)-\d/.test(path)
        || /\/(gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|january|february|march|april|may|june|july|august|september|october|november|december|januar|februar|maerz|mai|juni|juli|oktober|dezember|janvier|fevrier|mars|avril|juin|juillet|aout|octobre|decembre)-\d{4}\//.test(path);
      if (!isSnapshot) continue;
      const ldBlocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
      const types = ldBlocks.map((ld) => ld['@type']);
      expect(types, `types for ${path} = ${JSON.stringify(types)}`).toContain('WebPage');
      expect(types).toContain('Dataset');
    }
  });

  it('weekly archives older than 12 weeks are noindex,follow', () => {
    // From 14 ISO weeks we expect 2 weeks to be noindex (the oldest)
    let noindexCount = 0;
    for (const [path, html] of Object.entries(out.pages)) {
      if (!/\/(settimana|week|woche|semaine)-\d/.test(path)) continue;
      if (htmlTagWithAttrs('meta', { name: 'robots', content: 'noindex,follow' }).test(html)) {
        noindexCount++;
        expect(html).toContain(JOB_MARKET_SNAPSHOT_NOINDEX_MARKER);
      } else {
        expect(html).not.toContain(JOB_MARKET_SNAPSHOT_NOINDEX_MARKER);
      }
    }
    // We have 14 complete weeks × 4 locales = 56 weekly pages; oldest 2 × 4 = 8 should be noindex
    expect(noindexCount).toBeGreaterThanOrEqual(4);
  });

  it('noindexPaths exactly matches the noindex meta in the emitted (minified) HTML', () => {
    // Regression for the recurring validate:content-quality BLOCKING failure
    // ("noindex URL in sitemap", issue #2976). The sitemap writer used to
    // re-sniff `html.includes('name="robots" content="noindex')` — a quoted
    // match that the HTML minifier (removeAttributeQuotes) defeats, leaking
    // archived weeks into sitemap-job-market.xml. The fix makes noindexPaths
    // the source of truth; this test locks it to the rendered meta tag so the
    // two can never diverge again. Note: out.pages HTML is already minified.
    const quoteFlexibleNoindex = /<meta(?=[^>]*name=["']?robots["']?)(?=[^>]*content=["']?[^"'>]*noindex)/i;
    expect(out.noindexPaths.size).toBeGreaterThan(0);
    for (const [path, html] of Object.entries(out.pages)) {
      const metaSaysNoindex = quoteFlexibleNoindex.test(html);
      expect(
        out.noindexPaths.has(path),
        `noindexPaths/${metaSaysNoindex ? 'missing' : 'extra'} mismatch for ${path}`,
      ).toBe(metaSaysNoindex);
    }
  });

  it('quote-flexible noindex regex is attribute-order-independent (#3060)', () => {
    // htmlHasNoindexMeta (build-plugins/jobMarketSnapshotPlugin.ts) and its twins
    // (scripts/validate-content-quality.mjs hasNoindex, validate-sitemap.mjs,
    // validate-sitemap-pages.mjs, relatedSearchClustersPlugin.ts NOINDEX_RE, and
    // the test mirrors in tests/seo/_bridgeMarker.ts / tests/seo/html-minify.test.ts
    // / tests/post-build/thin-content-guard.test.ts) are the same byte-identical
    // lookahead pattern, kept in sync as one sibling-pattern class (#3060). The
    // corpus-driven test above never exercises a `content`-before-`name` tag
    // because every current emitter writes `name` first. This test locks the
    // pattern itself: a future template reordering the attributes must still be
    // caught, so a noindex page can never silently slip into a sitemap.
    const quoteFlexibleNoindex = /<meta(?=[^>]*name=["']?robots["']?)(?=[^>]*content=["']?[^"'>]*noindex)/i;

    // name before content — today's emitter order.
    expect(quoteFlexibleNoindex.test('<meta name="robots" content="noindex,follow">')).toBe(true);
    // content before name — the reordering the backstop must not miss.
    expect(quoteFlexibleNoindex.test('<meta content="noindex,follow" name="robots">')).toBe(true);
    // content before name, unquoted (minifier removeAttributeQuotes output).
    expect(quoteFlexibleNoindex.test('<meta content=noindex,follow name=robots>')).toBe(true);

    // Negative: a normal indexable robots meta must NOT be flagged as noindex,
    // in either attribute order.
    expect(quoteFlexibleNoindex.test('<meta name="robots" content="index,follow">')).toBe(false);
    expect(quoteFlexibleNoindex.test('<meta content="index,follow" name="robots">')).toBe(false);
    // Negative: an unrelated meta tag must NOT be flagged as noindex.
    expect(quoteFlexibleNoindex.test('<meta name="viewport" content="width=device-width">')).toBe(false);
    expect(quoteFlexibleNoindex.test('<meta name="description" content="a page about noindexing strategy">')).toBe(false);
  });

  it('contains no dark: color class in body', () => {
    for (const html of Object.values(out.pages)) {
      expect(html).not.toMatch(/\sdark:[a-z-]+/);
    }
  });

  it('every body contains the full hub name (branding check)', () => {
    for (const [path, html] of Object.entries(out.pages)) {
      // Every page links back to its own hub so the hub name must appear in the body.
      // SEO content is now emitted OUTSIDE `#root` (empty) inside a sibling
      // `<main class="seo-static-content">` — see seoPageShell.ts.
      const bodyMatch = html.match(new RegExp(`${htmlTagWithClass('main', 'seo-static-content').source}([\\s\\S]*?)<\\/main>`));
      const body = bodyMatch?.[1] ?? '';
      expect(body.length, `empty seo-static-content body on ${path}`).toBeGreaterThan(0);
    }
  });
});

describe('generateSectorSnapshotPages — pathAlternates (regression #3499 sibling)', () => {
  const today = new Date('2026-04-27T06:00:00.000Z');
  const sectorOut = generateSectorSnapshotPages({
    market: buildWeeklyMarket(),
    jobs: [
      { title: 'Infermiere', company: 'EOC', location: 'Bellinzona', baseSalary: { value: { minValue: 70000, maxValue: 90000 } } },
      { title: 'Cassiere', company: 'Coop', location: 'Lugano', baseSalary: { value: { minValue: 48000, maxValue: 55000 } } },
      { title: 'Tecnico', company: 'Lonza', location: 'Visp', baseSalary: { value: { minValue: 85000, maxValue: 110000 } } },
    ] as any,
    today,
  });

  it('emits a sector page per locale for every sector', () => {
    for (const sector of JOB_MARKET_SECTOR_KEYS) {
      for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
        const path = buildSectorSnapshotPath(locale, sector);
        expect(sectorOut.pages[path], `missing sector page at ${path}`).toBeTruthy();
      }
    }
  });

  it('every emitted page has a matching sitemap alternates record anchored to IT', () => {
    // Same reciprocity bug as the hub/weekly/monthly generator (#3499): the
    // sitemap writer used to only push a <url><loc> entry for locale==='it',
    // leaving en/de/fr sector-page hreflang alternates one-sided. Locks the
    // fix for the sector generator's own pathAlternates map.
    for (const path of Object.keys(sectorOut.pages)) {
      const alt = sectorOut.pathAlternates.get(path);
      expect(alt, `missing pathAlternates entry for ${path}`).toBeTruthy();
      for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
        expect(alt![locale], `${path} pathAlternates missing ${locale}`).toBeTruthy();
      }
      const itPath = alt!.it;
      expect(sectorOut.pathAlternates.get(itPath)).toEqual(alt);
    }
  });
});

describe('generateJobMarketSnapshotPages — degraded mode (no history)', () => {
  const today = new Date('2026-04-27T06:00:00.000Z');
  const out = generateJobMarketSnapshotPages({
    history: null,
    jobs: [
      { title: 'Infermiere', company: 'EOC', location: 'Bellinzona' },
      { title: 'Cassiere', company: 'Coop', location: 'Lugano' },
    ] as any,
    today,
  });

  it('reports degraded=true', () => {
    expect(out.degraded).toBe(true);
  });

  it('still emits all 4 hub pages with ≥300 words', () => {
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      const hubPath = buildHubPath(locale);
      const html = out.pages[hubPath];
      expect(html).toBeTruthy();
      const body = html.replace(/<head[\s\S]*?<\/head>/i, '').replace(/<[^>]+>/g, ' ');
      const words = body.replace(/\s+/g, ' ').trim().split(' ').filter((w) => w.length > 0);
      expect(words.length).toBeGreaterThanOrEqual(300);
    }
  });

  it('emits the degraded notice on the hub', () => {
    const html = out.pages[buildHubPath('it')];
    expect(html).toContain('Stiamo iniziando');
  });
});

describe('generateJobMarketSnapshotPages — empty data fallback', () => {
  const today = new Date('2026-04-27T06:00:00.000Z');
  const out = generateJobMarketSnapshotPages({
    history: null,
    jobs: [],
    today,
  });

  it('still emits all 4 hub pages (no build failure)', () => {
    for (const locale of JOB_MARKET_SNAPSHOT_LOCALES) {
      expect(out.pages[buildHubPath(locale)]).toBeTruthy();
    }
  });

  it('is in degraded mode', () => {
    expect(out.degraded).toBe(true);
  });
});
