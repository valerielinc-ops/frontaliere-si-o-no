/**
 * Salary Hub SEO — Vite build plugin.
 *
 * Generates ~500 static salary calculation pages at build time.
 * Each page has pre-computed results, 14 AdSense slots, structured data,
 * and localized content in 4 locales (it/en/de/fr).
 *
 * Also generates sitemap-salary-hub.xml and patches it into the main
 * sitemap.xml index.
 */

import path from 'node:path';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { WriteCollector } from './batchWrite';
import { declareSharedPath } from './sharedWriteRegistry';
import { BASE_URL, BUILD_DATE_STAMP } from './constants';
import {
  generateAllScenarios,
  scenarioToInputs,
  buildFullPath,
  type SalaryHubScenario,
} from './salaryHubScenarios';
import { generatePageHtml } from './salaryHubContent';
import { EVERGREEN_ARTICLES, generateArticleHtml } from './salaryHubArticles';
import { calculateSimulation } from '../services/calculationService';
import { buildScenarioIndexHtml, SCENARIO_INDEX_PATH } from './salaryHubIndex';
import { TI_WITHHOLDING_TARIFF_YEAR } from '../services/ticinoTariffYear';
import { resolveSalaryHubFlushed } from './shared/buildSignals';
import { getTrafficEvidenceFilter } from './shared/trafficEvidenceFilter';
import {
  createLowYieldSitemapRule,
  lowYieldSitemapAlternates,
  lowYieldSitemapEvidenceFrom,
  lowYieldSitemapLocales,
  lowYieldSitemapNowMs,
} from './shared/lowYieldSitemapPolicy';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];

export const SALARY_HUB_SCENARIO_OWNERSHIP_PATTERN =
  /\/(stipendio-netto|net-salary|nettogehalt|salaire-net)-\d+-chf(?:-[^/]+)*(\/index\.html|\.html)$/;

export const SALARY_HUB_SCENARIO_INDEX_OWNERSHIP_PATTERN =
  /\/(calcola-stipendio\/scenari|en\/calculate-salary\/scenarios|de\/gehalt-berechnen\/szenarien|fr\/calculer-salaire\/scenarios)(\/index\.html|\.html)$/;

/**
 * Declare salaryHubPlugin as the canonical owner of every salary-scenario path
 * it emits, so writes from staticPagesPlugin (which iterates its seoMap and
 * happens to cover the same locale-prefixed scenario URLs) don't collide on
 * the same target file.
 *
 * Without this declaration, both plugins' parallel `WriteCollector.add` calls
 * targeted /(en|de|fr)/(calculate-salary|gehalt-berechnen|calculer-salaire)/
 * (net-salary|nettogehalt|salaire-net)-{N}-chf/index.html and the
 * non-deterministic flush race resolved between salaryHubPlugin's richer
 * 14 KB content and staticPagesPlugin's simpler 13 KB shell. Declaring the
 * winner makes the registry skip-write the loser's add() — same outcome
 * every build, no race.
 *
 * The pattern matches both the directory-form (.../net-salary-NN-chf/index.html)
 * and the flat-form (.../net-salary-NN-chf.html) so flatHtmlRedirectPlugin's
 * later post-processing into a redirect bridge is unaffected.
 *
 * Module-load registration: declareSharedPath is idempotent for matching
 * (pattern, winner) pairs, so vite watch-mode rebuilds re-importing this
 * module never accumulate stale entries.
 */
declareSharedPath({
  pattern: SALARY_HUB_SCENARIO_OWNERSHIP_PATTERN,
  winner: 'salaryHubPlugin',
  reason:
    'salaryHubPlugin emits ~500 pre-computed salary scenarios across 4 locales with full simulation data + AdSense slots. staticPagesPlugin reaches the same paths via its seoMap loop and would race-overwrite with a less-rich shell. Winner is salaryHubPlugin.',
});

declareSharedPath({
  pattern: SALARY_HUB_SCENARIO_INDEX_OWNERSHIP_PATTERN,
  winner: 'salaryHubPlugin',
  reason:
    'salaryHubPlugin emits the browseable scenario index for every locale. staticPagesPlugin can derive the same locale paths from sitemap alternates, but those fallback pages miss the salary landing shell.',
});

/**
 * Known alternate URLs of a salary-hub page, for the low-yield sitemap rule
 * (an impression on one of them keeps the current URL listed).
 *
 * Scenario and evergreen-article pages have NO historical redirect map: a scan
 * of the repo's redirect and alias sources (legacyRedirectsPlugin, the worker
 * legacy stubs, legacy-aliases, article-redirects) finds none that targets
 * them, and `data/seo-404-compat` only lists dead URLs without a target. The
 * one alternate URL the build itself emits for every page is the flat
 * `<path>.html` file (flatHtmlRedirectPlugin turns it into a bridge to the
 * trailing-slash page), so that is the probe.
 */
export function salaryHubLegacyPaths(currentPath: string): string[] {
  return currentPath.length > 1 && currentPath.endsWith('/') ? [`${currentPath.slice(0, -1)}.html`] : [];
}

export function salaryHubPlugin(rootDir: string): Plugin {
  return {
    name: 'salary-hub-seo',
    apply: 'build',
    async closeBundle() {
      const distDir = path.resolve(rootDir, 'dist');

      const collector = new WriteCollector({
        distDir,
        pluginName: 'salaryHubPlugin',
      });

      // ── Generate all scenarios ────────────────────────────
      const scenarios = generateAllScenarios();
      console.log(
        `\x1b[35m[salary-hub]\x1b[0m Generating pages for ${scenarios.length} scenarios x ${LOCALES.length} locales...`,
      );

      // ── Pre-compute simulation results for every scenario ──
      const results = new Map<SalaryHubScenario, ReturnType<typeof calculateSimulation>>();
      for (const scenario of scenarios) {
        const inputs = scenarioToInputs(scenario);
        results.set(scenario, calculateSimulation(inputs));
      }

      // ── Generate HTML pages for every scenario x locale ───
      const sitemapEntries: string[] = [];
      let pageCount = 0;

      // Low-yield family (7 % of its URLs ever get an impression): a URL
      // stays in sitemap-salary-hub.xml only with a 90-day GSC impression or
      // when it was first listed < 30 days ago. SITEMAP MEMBERSHIP ONLY: every
      // page below is still written, linked and published exactly as before.
      const lowYieldFilter = getTrafficEvidenceFilter(rootDir);
      const lowYieldRule = createLowYieldSitemapRule(
        'salary-hub',
        lowYieldSitemapEvidenceFrom(lowYieldFilter, lowYieldSitemapNowMs(BUILD_DATE_STAMP)),
      );
      // One <url> per kept language; hreflang annotations only among the kept
      // ones so the sitemap group stays reciprocal.
      const pushSitemapGroup = (
        pathFor: (locale: Locale) => string,
        tags: string,
      ): void => {
        const kept = lowYieldSitemapLocales(LOCALES, (locale) => [pathFor(locale), ...salaryHubLegacyPaths(pathFor(locale))], lowYieldRule);
        const alternates = lowYieldSitemapAlternates(kept, (locale) => `${BASE_URL}${pathFor(locale)}`, { xDefaultLocale: 'it' });
        for (const locale of kept) {
          sitemapEntries.push(
            `  <url>\n    <loc>${BASE_URL}${pathFor(locale)}</loc>\n${tags}${alternates ? `\n${alternates}` : ''}\n  </url>`,
          );
        }
      };

      for (const scenario of scenarios) {
        const result = results.get(scenario)!;

        for (const locale of LOCALES) {
          const html = generatePageHtml(scenario, result, locale, scenarios, distDir, results);
          const urlPath = buildFullPath(scenario, locale);

          // Write /calcola-stipendio/slug/index.html
          const indexPath = path.join(distDir, urlPath, 'index.html');
          collector.add(indexPath, html);

          // Write flat /calcola-stipendio/slug.html (for GitHub Pages compatibility)
          const flatSlug = urlPath.replace(/\/$/, '');
          const flatPath = path.join(distDir, `${flatSlug}.html`);
          collector.add(flatPath, html);

          pageCount++;
        }

        // Sitemap group (kept languages only; see pushSitemapGroup)
        pushSitemapGroup(
          (loc) => buildFullPath(scenario, loc),
          '    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>',
        );
      }

      // ── Generate evergreen blog articles ──────────────────
      // Le guide sono scritte per il 2026 («Per il 2026, un frontaliere single...»):
      // i loro netti restano su quella tariffa anche quando le simulazioni passano al 2027.
      const scenarioData = {
        scenarios,
        results: new Map(scenarios.map((scenario) =>
          [scenario, calculateSimulation(scenarioToInputs(scenario, TI_WITHHOLDING_TARIFF_YEAR))] as const)),
      };
      let articleCount = 0;
      const ARTICLE_PREFIX: Record<Locale, string> = {
        it: '/guida-frontaliere',
        en: '/en/cross-border-guide',
        de: '/de/grenzgaenger-ratgeber',
        fr: '/fr/guide-frontalier',
      };

      for (const article of EVERGREEN_ARTICLES) {
        for (const locale of LOCALES) {
          const html = generateArticleHtml(article, locale, scenarioData, distDir);
          const urlPath = `${ARTICLE_PREFIX[locale]}/${article.slugs[locale]}/`;

          collector.add(path.join(distDir, urlPath, 'index.html'), html);
          collector.add(path.join(distDir, `${urlPath.replace(/\/$/, '')}.html`), html);

          articleCount++;
        }

        pushSitemapGroup(
          (loc) => `${ARTICLE_PREFIX[loc]}/${article.slugs[loc]}/`,
          '    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>',
        );
      }
      console.log(`\x1b[35m[salary-hub]\x1b[0m Generated ${articleCount} evergreen article pages`);

      // ── Emit browseable scenario index (eliminates 1 732 orphans)
      const relatedArticlesByLocale: Record<Locale, Array<{ title: string; href: string }>> = {
        it: [],
        en: [],
        de: [],
        fr: [],
      };
      for (const article of EVERGREEN_ARTICLES) {
        for (const loc of LOCALES) {
          relatedArticlesByLocale[loc].push({
            title: article.titles[loc],
            href: `${ARTICLE_PREFIX[loc]}/${article.slugs[loc]}/`,
          });
        }
      }

      let indexCount = 0;
      for (const locale of LOCALES) {
        const indexHtml = buildScenarioIndexHtml({
          locale,
          allScenarios: scenarios,
          results,
          relatedArticles: relatedArticlesByLocale[locale],
          distDir,
        });
        const indexPath = SCENARIO_INDEX_PATH[locale];
        collector.add(path.join(distDir, indexPath, 'index.html'), indexHtml);
        const flatSlug = indexPath.replace(/\/$/, '');
        collector.add(path.join(distDir, `${flatSlug}.html`), indexHtml);

        indexCount++;
      }
      pushSitemapGroup(
        (loc) => SCENARIO_INDEX_PATH[loc],
        '    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>',
      );
      console.log(
        `\x1b[35m[salary-hub]\x1b[0m Generated ${indexCount} scenario index pages (one per locale)`,
      );

      // ── Flush all writes ────────────────────────────────
      const t0 = Date.now();
      const written = await collector.flush();
      const skipped = collector.skippedByHash;
      console.log(
        `\x1b[35m[salary-hub]\x1b[0m Flushed ${written} files (${pageCount} pages) in ${((Date.now() - t0) / 1000).toFixed(1)}s` +
          (skipped > 0 ? ` (${skipped} skipped by content hash)` : ''),
      );

      // ── Write sitemap-salary-hub.xml ────────────────────
      // No per-URL <lastmod> in this sitemap, so the bytes are a pure
      // function of the (deterministic) sitemapEntries.
      // A sitemap with no <url> is neither emitted nor listed in the index:
      // the stale file and any index entry left by an incremental dist are
      // removed.
      console.log(`\x1b[35m[salary-hub]\x1b[0m ${lowYieldRule.summary()}`);
      fs.mkdirSync(distDir, { recursive: true });
      const sitemapPath = path.join(distDir, 'sitemap-salary-hub.xml');
      const sitemapIndexPath = path.join(distDir, 'sitemap.xml');
      if (sitemapEntries.length === 0) {
        fs.rmSync(sitemapPath, { force: true });
        if (fs.existsSync(sitemapIndexPath)) {
          const idx = fs.readFileSync(sitemapIndexPath, 'utf-8');
          const pruned = idx.replace(
            /[ \t]*<sitemap>\s*<loc>https:\/\/frontaliereticino\.ch\/sitemap-salary-hub\.xml<\/loc>[\s\S]*?<\/sitemap>\n?/,
            '',
          );
          if (pruned !== idx) fs.writeFileSync(sitemapIndexPath, pruned, 'utf-8');
        }
        console.log('\x1b[35m[salary-hub]\x1b[0m sitemap-salary-hub.xml has no URL left: not emitted');
      } else {
        const sitemapContent = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${sitemapEntries.join('\n')}\n</urlset>\n`;
        fs.writeFileSync(sitemapPath, sitemapContent, 'utf-8');
        console.log(
          `\x1b[35m[salary-hub]\x1b[0m Generated sitemap-salary-hub.xml with ${sitemapEntries.length} URLs`,
        );

        // ── Patch sitemap.xml index with today's date ────────────────
        // The sitemap.xml index file is re-emitted by other plugins each
        // build, so our entry's <lastmod> would otherwise drop out. Date
        // is intentionally today (the index advertises "this submap was
        // last touched on date X").
        const dateStamp = new Date().toISOString().slice(0, 10);
        if (fs.existsSync(sitemapIndexPath)) {
          let idx = fs.readFileSync(sitemapIndexPath, 'utf-8');
          if (!idx.includes('sitemap-salary-hub.xml')) {
            idx = idx.replace(
              '</sitemapindex>',
              `  <sitemap>\n    <loc>${BASE_URL}/sitemap-salary-hub.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
            );
          } else {
            idx = idx.replace(
              /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-salary-hub\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
              `$1${dateStamp}$2`,
            );
          }
          fs.writeFileSync(sitemapIndexPath, idx, 'utf-8');
        }
      }

      // ── Always-run: signal downstream linker plugins ─────────────
      // After cache restore the salary-hub HTML is on disk, so consumers
      // (salaryHubIndexLinkPlugin) can read it. Resolve unconditionally.
      resolveSalaryHubFlushed();
    },
  };
}
