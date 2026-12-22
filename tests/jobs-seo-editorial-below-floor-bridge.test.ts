/**
 * Regression guard for the GSC Coverage Drilldown 404 sweep sibling bug class
 * in build-plugins/jobsSeoPagesPlugin.ts (same class already covered by
 * tests/profession-canton-landings.test.ts and
 * tests/ch-canton-below-floor-bridge.test.ts): a per-canton editorial page
 * used to silently `continue` past a canton once it fell under
 * MIN_JOBS_FOR_CANTON_PAGE (or, for the care-variant cluster, once it had
 * zero matching jobs), dropping a URL Google may already have indexed
 * straight to a GH Pages hard 404 with no bridge.
 *
 * jobsSeoPagesPlugin.ts is a single closeBundle()-hook Vite plugin that only
 * runs inside a full SSG build (RAM-bound, not invocable in a lightweight
 * unit test -- see tests/jobs-seo-pages-plugin.test.ts's own
 * "static payload budget" test for the established source-assertion pattern
 * this file uses in place of a full render). This test follows that same
 * convention: it asserts the below-floor bridge helpers exist and are wired
 * up at every known below-floor site, and that the old bare-`continue`
 * bug pattern has not been reintroduced.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EDITORIAL_BELOW_FLOOR_BRIDGE_COPY } from '../build-plugins/jobEditorialLanding';
import { buildEditorialBelowFloorBridgeHtml } from '../build-plugins/shared/editorialBelowFloorBridge';

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(__dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
const editorialBridgeSource = readFileSync(resolve(__dirname, '../build-plugins/shared/editorialBelowFloorBridge.ts'), 'utf8');

describe('jobsSeoPagesPlugin editorial-canton below-floor bridges', () => {
  it('defines the shared editorial below-floor bridge helper', () => {
    expect(source).toContain('const emitEditorialBelowFloorBridge = (locale: \'it\' | \'en\' | \'de\' | \'fr\', canton: string, slug: string, localize = false): void => {');
  });

  it('uses localized copy for a noindex bridge that links back to the canton hub', () => {
    expect(EDITORIAL_BELOW_FLOOR_BRIDGE_COPY.it.ctaLabel).toBe('Vedi tutte le offerte');
    expect(EDITORIAL_BELOW_FLOOR_BRIDGE_COPY.en.ctaLabel).toBe('View all jobs');
    expect(EDITORIAL_BELOW_FLOOR_BRIDGE_COPY.de.ctaLabel).toBe('Alle Stellen ansehen');
    expect(EDITORIAL_BELOW_FLOOR_BRIDGE_COPY.fr.ctaLabel).toBe('Voir toutes les offres');
    expect(new Set(Object.values(EDITORIAL_BELOW_FLOOR_BRIDGE_COPY).map(({ description }) => description)).size).toBe(4);

    expect(buildEditorialBelowFloorBridgeHtml('it', '/cerca-lavoro-ticino/'))
      .toContain('https://frontaliereticino.ch/cerca-lavoro-ticino/');
    expect(source).toContain('? buildEditorialBelowFloorBridgeHtml(locale, targetPath)');
    expect(source).toContain('body: `${JOB_BOARD_EDITORIAL_NOINDEX_BRIDGE_MARKER} Questa URL ha una versione aggiornata. Apri la pagina canonica per consultare il contenuto corretto.`');
  });

  it('keeps below-floor intent bridges out of the sitemap', () => {
    const intentStart = source.indexOf('for (const intentKey of JOB_INTENT_KEYS)');
    const bridgeStart = source.indexOf("if (!isIndexableLocalePage('it', intentIndexableLocales))", intentStart);
    const bridgeContinue = source.indexOf('continue;', bridgeStart);
    const sitemapEntry = source.indexOf('pushEditorialSitemapEntry(', intentStart);
    expect(intentStart).toBeGreaterThan(-1);
    expect(bridgeStart).toBeGreaterThan(intentStart);
    expect(bridgeContinue).toBeGreaterThan(bridgeStart);
    expect(sitemapEntry).toBeGreaterThan(bridgeContinue);
    expect(source.slice(bridgeStart, bridgeContinue)).toContain(
      "reserveAndEmitEditorialBelowFloorBridge(locale, editorialCanton, getJobIntentLandingSlug(locale, intentKey), intentKey === 'weekend');",
    );
    expect(source.slice(bridgeStart, bridgeContinue)).not.toContain('pushEditorialSitemapEntry(');
  });

  it('wires the bridge helper into every editorial-canton floor-check site', () => {
    const expectedSlugGetters = [
      'getJobTodayLandingSlug(locale, editorialCanton)',
      'getJobNursesHubSlug(locale, editorialCanton)',
      'getJobPartTimeLandingSlug(locale, editorialCanton)',
    ];
    for (const slugGetter of expectedSlugGetters) {
      expect(source).toContain(`reserveAndEmitEditorialBelowFloorBridge(locale, editorialCanton, ${slugGetter});`);
    }
    // Care-variant has two distinct below-floor sites (the shared canton
    // floor-check and the cluster-specific zero-jobs check) that both bridge
    // via the same careClusterSlug(...) call -- both must be wired.
    const careCallSites = source.split('reserveAndEmitEditorialBelowFloorBridge(locale, editorialCanton, careClusterSlug(clusterKey, editorialCanton, locale));').length - 1;
    expect(careCallSites).toBe(2);
  });

  it('passes the route locale to weekend job cards and leaves other intent cards on the default locale', () => {
    expect(source).toContain("const cardLocale = intentKey === 'weekend' ? locale : undefined;");
    expect(source).toContain('renderJobList(model.feed.jobs, cardLocale)');
    expect(source).toContain('renderJobList(model.latestJobs, cardLocale)');
  });

  it('does not contain the bare bare-continue 404 bug pattern for editorial-canton floors', () => {
    expect(source).not.toContain('(editorialCantonJobCounts.get(editorialCanton) ?? 0) < MIN_JOBS_FOR_CANTON_PAGE) continue;');
    expect(source).not.toContain('if (italianCareModel.totalJobs === 0) continue;');
  });

  it('no longer defines a per-canton sector-hub below-floor bridge — the sector-hub floor was removed entirely (owner decision 2026-07-16, PR #4254 follow-up)', () => {
    expect(source).not.toContain('const emitSectorHubBelowFloorBridge');
    expect(source).not.toContain('emitSectorHubBelowFloorBridge(locale, canton, SECTOR_HUB_SLUG[locale][sector]);');
  });

  it('does not contain the bare-continue 404 bug pattern for the sector-hub canton floor', () => {
    expect(source).not.toContain('if (cantonTotal < MIN_JOBS_FOR_CANTON_PAGE) continue;');
  });

  it('defines the per-canton company and company×city below-floor bridge helpers and wires them in (#3747)', () => {
    expect(source).toContain('const emitCompanyCantonBelowFloorBridge = (');
    expect(source).toContain('companyName: string,');
    expect(source).toContain('companyJobs: ReadonlyArray<any>,');
    expect(source).toContain('emitCompanyCantonBelowFloorBridge(locale, canton, companyName, sortedJobs, `${companyRoutePrefix[locale]}-${cSlug}`);');
    expect(source).toContain('const emitCompanyCityBelowFloorBridge = (locale: \'it\' | \'en\' | \'de\' | \'fr\', canton: string, fullSlug: string): void => {');
    expect(source).toContain('emitCompanyCityBelowFloorBridge(locale, canton, `${companyRoutePrefix[locale]}-${cSlug}-${citySlug}`);');
  });

  it('does not contain the bare-continue 404 bug pattern for the per-sector/company/company-city floors (#3747)', () => {
    expect(source).not.toContain('if (sJobs.length < MIN_JOBS_PER_CANTON_SECTOR) continue;');
    expect(source).not.toContain('if (companyJobs.length < MIN_JOBS_PER_CANTON_COMPANY) continue;');
    expect(source).not.toContain('if (ccJobs.length < MIN_JOBS_PER_CANTON_COMPANY_CITY) continue;');
  });

  it('every below-floor bridge uses the canton-aware section and the right noindex contract', () => {
    for (const helperStart of [
      "const emitEditorialBelowFloorBridge = (locale: 'it' | 'en' | 'de' | 'fr', canton: string, slug: string, localize = false): void => {",
      "const emitCompanyCityBelowFloorBridge = (locale: 'it' | 'en' | 'de' | 'fr', canton: string, fullSlug: string): void => {",
    ]) {
      const startIdx = source.indexOf(helperStart);
      expect(startIdx).toBeGreaterThan(-1);
      const body = source.slice(startIdx, startIdx + 800);
      expect(body).toContain('buildCantonAwareSection(locale, canton)');
      expect(helperStart === "const emitEditorialBelowFloorBridge = (locale: 'it' | 'en' | 'de' | 'fr', canton: string, slug: string, localize = false): void => {"
        ? editorialBridgeSource
        : body).toContain('noindex: true');
    }

    const companyStart = source.indexOf('const emitCompanyCantonBelowFloorBridge = (');
    expect(companyStart).toBeGreaterThan(-1);
    const companyBody = source.slice(companyStart, companyStart + 6000);
    expect(companyBody).toContain('buildCantonAwareSection(locale, canton)');
    expect(companyBody).toContain("robots: 'noindex,follow'");
    expect(companyBody).toContain('canonicalUrl,');
    expect(companyBody).toContain('jobCardListBody(companyJobs, locale)');
    expect(companyBody).toContain('mapCantonJobsToListItems(companyJobs, locale)');
    expect(companyBody).toContain('COMPANY_CANTON_NOINDEX_BRIDGE_MARKER');
  });

  it('defines the TI location/type/sector below-floor bridge helpers and wires them into every floor-check site', () => {
    expect(source).toContain('const emitLocationBelowFloorBridge = (locale: \'it\' | \'en\' | \'de\' | \'fr\', loc: string): void => {');
    expect(source).toContain('const emitLocationTypeBelowFloorBridge = (locale: \'it\' | \'en\' | \'de\' | \'fr\', loc: string, typeKeyArg: (typeof editorialTypeKeys)[number]): void => {');
    expect(source).toContain('const emitLocationSectorBelowFloorBridge = (locale: \'it\' | \'en\' | \'de\' | \'fr\', loc: string, sectorKeyArg: (typeof editorialSectorKeys)[number]): void => {');
    expect(source).toContain('emitLocationBelowFloorBridge(locale, location);');
    expect(source).toContain('emitLocationTypeBelowFloorBridge(locale, location, typeKey);');
    expect(source).toContain('emitLocationSectorBelowFloorBridge(locale, location, sectorKey);');
  });

  it('does not contain the bare-continue 404 bug pattern for the TI location/type/sector floors', () => {
    expect(source).not.toContain('if (italianLocationModel.totalJobs === 0) continue;');
    expect(source).not.toContain('if (italianTypeModel.totalJobs === 0) continue;');
    expect(source).not.toContain('if (italianSectorModel.totalJobs === 0) continue;');
  });

  it('location-level below-floor bridge dual-writes both the clean city-hub URL and the legacy editorial URL when they differ', () => {
    const startIdx = source.indexOf("const emitLocationBelowFloorBridge = (locale: 'it' | 'en' | 'de' | 'fr', loc: string): void => {");
    expect(startIdx).toBeGreaterThan(-1);
    const body = source.slice(startIdx, startIdx + 1400);
    expect(body).toContain('buildCityHubPath(locale, cityHubKey)');
    expect(body).toContain("if (!cityHubKey || legacyPath !== buildCityHubPath(locale, cityHubKey)) writeLocationFamilyBridge(legacyPath, targetPath, locale);");
  });

  it('location/type/sector bridges all route through the shared writer with noindex canonical-bridge pages', () => {
    expect(source).toContain('const writeLocationFamilyBridge = (canonicalPath: string, targetPath: string, locale: \'it\' | \'en\' | \'de\' | \'fr\'): void => {');
    const startIdx = source.indexOf('const writeLocationFamilyBridge = ');
    const endIdx = source.indexOf('const emitLocationBelowFloorBridge = ', startIdx);
    expect(endIdx).toBeGreaterThan(startIdx);
    const body = source.slice(startIdx, endIdx);
    expect(body).toContain('canonicalUrl: `${BASE_URL}${targetPath}`');
    expect(body).toMatch(/if \(!shouldEmitLocale\(locale\)\) return;\s+const html = buildCanonicalBridgePage\(/);
    expect(body).toContain('noindex: true');
  });

  it('gates editorial and location-family bridge writes in their shared writers, with the same locale', () => {
    const editorialStart = source.indexOf('const reserveAndEmitEditorialBelowFloorBridge = ');
    const editorialEnd = source.indexOf('for (const editorialCanton of EDITORIAL_CANTONS)', editorialStart);
    expect(editorialStart).toBeGreaterThan(-1);
    expect(editorialEnd).toBeGreaterThan(editorialStart);
    expect(source.slice(editorialStart, editorialEnd)).toContain(
      'if (shouldEmitLocale(locale)) emitEditorialBelowFloorBridge(locale, canton, slug, localize);',
    );
    expect(source.match(/\bemitEditorialBelowFloorBridge\(/g)).toHaveLength(1);
    expect(source.match(/\breserveAndEmitEditorialBelowFloorBridge\(locale, editorialCanton,/g)).toHaveLength(6);

    // The three location emitters share one shard gate in writeLocationFamilyBridge.
    expect(source.match(/\bwriteLocationFamilyBridge\([^;]*, targetPath, locale\);/g)).toHaveLength(4);
  });

  it('gates both company bridge call sites with the same locale before emission', () => {
    for (const helper of ['emitCompanyCantonBelowFloorBridge', 'emitCompanyCityBelowFloorBridge']) {
      expect(source.split(`${helper}(locale, canton,`)).toHaveLength(2);
      expect(source).toContain(`if (!shouldEmitLocale(locale)) continue;\n ${helper}(locale, canton,`);
    }
  });

  it('the shared _qw writer funnels every below-floor bridge write through collector.add (the real shard-locale chokepoint), never a raw fs write', () => {
    const startIdx = source.indexOf('function _qw(filePath: string, content: string) {');
    expect(startIdx).toBeGreaterThan(-1);
    const body = source.slice(startIdx, startIdx + 300);
    expect(body).toContain('collector.add(');
    expect(body).not.toContain('fs.writeFileSync(');
  });
});
