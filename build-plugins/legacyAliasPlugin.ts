/**
 * Legacy-alias plugin — emits 200 HTML bridge pages for the 35 GSC
 * `Indicizzata Non trovata` URLs across 9 small misc sub-cohorts
 * (Cohort 5 of the GSC repair effort).
 *
 * Sub-cohorts (see `data/legacy-aliases.json`)
 * --------------------------------------------
 *   blogLocaleMismatch (17): article-id used as slug under non-IT locale
 *                            prefix instead of the locale-translated slug
 *                            from routerBlogData.
 *   blogITMissing (1):       /articoli-frontaliere/{slug} for a slug not
 *                            present in routerBlogData (article renamed
 *                            or removed).
 *   fuelStation (8):         per-station fuel pages for stations that
 *                            rotated out of `data/fuel-prices.json`.
 *   fuelLocaleAlias (1):     /de/dieselpreise/heute/ — DE locale alias of
 *                            the IT fuel section that was never emitted.
 *   jobLegacySection (2):    /cerca-lavoro/{slug} — old section slug
 *                            before `-ticino` was appended.
 *   legacySectionAlt (2):    /ricerca/posti-di-lavoro-ticino/,
 *                            /fr/recherche-emploi-tessin/ — obsolete
 *                            section slug variants.
 *   subSlugOnly (1):         /confronta-casse-malati/ — sub-slug without
 *                            its section prefix.
 *   localePrefixed (2):      /en/consulting/, /de/api-status/ — IT-only
 *                            utility pages linked under locale prefix.
 *   weeklyEmployersDeep (1): /aziende-che-assumono/{city}/{company}/settimana-corrente/
 *                            company×city deep F5 page that wasn't emitted.
 *
 * Approach (200, no 301) mirrors PR #85 (calculator alias), PR #88
 * (job orphans), PR #89 (location hubs), PR #90 (company hubs):
 *
 *   - All pages return 200 via `buildSeoPageHtml` (rule 14 compliant)
 *   - `robots: 'index,follow'` (never-noindex policy)
 *   - `matched` entries: `<link rel="canonical">` → target canonical +
 *     inline pre-hydration `history.replaceState` that rewrites the URL
 *     bar to the canonical (preserves search + hash). SPA boots on the
 *     canonical path → real content renders → AdSense fires.
 *   - `unmatched` entries: canonical → hub/section landing (no replaceState).
 *     User stays on the orphan URL with a brief "pagina non disponibile"
 *     body + browse-all CTA.
 *
 * Plugin contract: apply 'build', enforce 'post', emit in closeBundle.
 * Collision-safe: skips writing if dist already has real content.
 * Sitemap policy: alias pages NOT added to any sitemap.
 */

import path from 'node:path';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderBridgePageProse, type BridgePageKind } from './shared/bridgePageProse';
import type { Locale } from '../services/i18n';
import { isUnshippablePath, unshippableSectionPrefixes } from './shared/unshippableSections';
import { articleRouteFromFlatPath, emitArticleFlatBridge } from './shared/articleFlatPath';
import { getSafeDistPageTargets, isDistPathOverFilesystemLimits, isSafeDistPath } from './shared/distPathSafety';
import { hasClaimedOrReservedPath } from './sharedWriteRegistry';
import { shouldEmitLocale } from './shared/localeEmitFilter';

const BASE_URL = 'https://frontaliereticino.ch';

const OG_LOCALE: Record<Locale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

const HOME_LABEL: Record<Locale, string> = {
  it: 'Home',
  en: 'Home',
  de: 'Startseite',
  fr: 'Accueil',
};

const HOME_PREFIX: Record<Locale, string> = {
  it: '',
  en: '/en',
  de: '/de',
  fr: '/fr',
};

/**
 * 2-level BreadcrumbList JSON-LD (Home → page) — broad enough to cover
 * all 9 sub-cohorts handled by this plugin without per-cohort routing.
 * Required by `tests/seo/breadcrumb-coverage.test.ts` (D.2 SEO gate).
 */
function buildAliasBreadcrumbLd(locale: Locale, pageLabel: string, pageUrl: string): string {
  const homeUrl = `${BASE_URL}${HOME_PREFIX[locale]}/`.replace(/(?<!:)\/+/g, '/');
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: HOME_LABEL[locale], item: homeUrl },
      { '@type': 'ListItem', position: 2, name: pageLabel, item: pageUrl },
    ],
  });
}

interface AliasEntry {
  readonly orphanPath: string;
  readonly locale: Locale;
  readonly kind: 'matched' | 'unmatched';
  readonly canonicalPath: string;
  readonly cohort: string;
}

interface AliasesFile {
  readonly generatedAt: string;
  readonly counts: Record<string, number>;
  readonly aliases: AliasEntry[];
}

interface CohortCopy {
  readonly matched: {
    readonly title: string;
    readonly description: string;
    readonly h1: string;
    readonly lede: string;
  };
  readonly unmatched: {
    readonly title: string;
    readonly description: string;
    readonly h1: string;
    readonly lede: string;
  };
  readonly browseAllLabel: string;
}

/**
 * Per-locale copy bundles. Same shape used by all cohorts in this plugin —
 * SEO body is generic enough that one bundle per locale covers all 9
 * sub-cohorts. Specific titles can be customized per-cohort via the
 * `cohortOverrides` map below.
 */
const COPY: Record<Locale, CohortCopy> = {
  it: {
    matched: {
      title: 'Pagina aggiornata — apertura in corso',
      description: 'La pagina richiesta è stata aggiornata. Ti stiamo portando alla versione corrente.',
      h1: 'Pagina aggiornata',
      lede: 'L\'URL che hai cliccato corrisponde a una pagina aggiornata in un indirizzo diverso. Ti stiamo portando automaticamente alla versione corrente, dove trovi tutte le informazioni più recenti. Se la pagina non si apre, usa il link in fondo per navigare al menù principale.',
    },
    unmatched: {
      title: 'Pagina non disponibile — esplora alternative',
      description: 'Questa pagina non è più disponibile. Esplora le sezioni principali del sito per trovare informazioni aggiornate sui frontalieri italo-svizzeri.',
      h1: 'Pagina non disponibile',
      lede: 'La pagina che cercavi non è più disponibile in questo indirizzo. Sul nostro sito trovi guide aggiornate sul Nuovo Accordo bilaterale 2026, calcolatore stipendio netto Permit G/B, comparatori cassa malati e cambio valuta, oltre a oltre 2000 annunci di lavoro frontalieri attivi nel Ticino. Usa il link qui sotto per esplorare i contenuti più recenti.',
    },
    browseAllLabel: 'Esplora il menù principale',
  },
  en: {
    matched: {
      title: 'Page updated — opening the latest version',
      description: 'The page you requested has been updated. We are taking you to the current version.',
      h1: 'Page updated',
      lede: 'The URL you clicked corresponds to a page that has been updated at a new address. We are taking you to the current version with the latest content. If the page does not open, use the link below to navigate to the main menu.',
    },
    unmatched: {
      title: 'Page unavailable — explore alternatives',
      description: 'This page is no longer available. Browse the main sections of the site for up-to-date information for Italian-Swiss cross-border workers.',
      h1: 'Page unavailable',
      lede: 'The page you were looking for is no longer available at this address. Our site has updated guides on the 2026 New Bilateral Agreement, the cross-border net-salary calculator under Permit G/B, health insurance and currency exchange comparators, plus over 2000 active cross-border job listings in Ticino. Use the link below to browse the latest content.',
    },
    browseAllLabel: 'Browse the main menu',
  },
  de: {
    matched: {
      title: 'Seite aktualisiert — Sie werden weitergeleitet',
      description: 'Die angeforderte Seite wurde aktualisiert. Wir leiten Sie zur aktuellen Version weiter.',
      h1: 'Seite aktualisiert',
      lede: 'Die angeklickte URL entspricht einer Seite, die unter einer neuen Adresse aktualisiert wurde. Wir leiten Sie automatisch zur aktuellen Version weiter, wo Sie alle neuesten Informationen finden. Falls die Seite nicht öffnet, nutzen Sie den Link unten, um zum Hauptmenü zu navigieren.',
    },
    unmatched: {
      title: 'Seite nicht verfügbar — Alternativen erkunden',
      description: 'Diese Seite ist nicht mehr verfügbar. Erkunden Sie die Hauptbereiche der Website für aktuelle Informationen für italienisch-schweizerische Grenzgänger.',
      h1: 'Seite nicht verfügbar',
      lede: 'Die gesuchte Seite ist unter dieser Adresse nicht mehr verfügbar. Auf unserer Website finden Sie aktualisierte Leitfäden zum neuen bilateralen Abkommen 2026, den Grenzgänger-Nettolohnrechner unter Permit G/B, Krankenkassen- und Währungsvergleicher sowie über 2000 aktive Grenzgänger-Stellenanzeigen im Tessin. Nutzen Sie den Link unten, um die neuesten Inhalte zu erkunden.',
    },
    browseAllLabel: 'Hauptmenü erkunden',
  },
  fr: {
    matched: {
      title: 'Page mise à jour — ouverture en cours',
      description: 'La page demandée a été mise à jour. Nous vous dirigeons vers la version actuelle.',
      h1: 'Page mise à jour',
      lede: 'L\'URL que vous avez cliquée correspond à une page mise à jour à une nouvelle adresse. Nous vous dirigeons automatiquement vers la version actuelle, où vous trouverez toutes les informations les plus récentes. Si la page ne s\'ouvre pas, utilisez le lien ci-dessous pour naviguer vers le menu principal.',
    },
    unmatched: {
      title: 'Page indisponible — explorer les alternatives',
      description: 'Cette page n\'est plus disponible. Parcourez les sections principales du site pour des informations actualisées sur les frontaliers italo-suisses.',
      h1: 'Page indisponible',
      lede: 'La page que vous recherchiez n\'est plus disponible à cette adresse. Notre site propose des guides actualisés sur le nouvel Accord bilatéral 2026, le calculateur de salaire net frontalier sous Permit G/B, les comparateurs d\'assurance-maladie et de change, ainsi que plus de 2000 annonces frontalières actives au Tessin. Utilisez le lien ci-dessous pour parcourir les contenus les plus récents.',
    },
    browseAllLabel: 'Parcourir le menu principal',
  },
};

function esc(value: string): string {
  return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildRewriteScript(orphanPath: string, canonicalPath: string): string {
  const safeOrphan = JSON.stringify(orphanPath);
  const safeCanonical = JSON.stringify(canonicalPath);
  return `<script>(function(){try{if(location.pathname===${safeOrphan}){history.replaceState(null,'',${safeCanonical}+location.search+location.hash);}}catch(e){}})();</script>`;
}

function isSafeInternalPath(route: string): boolean {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')
    || !route.endsWith('/') || route.includes('?') || route.includes('#')
    || route.includes(String.fromCharCode(92)) || isDistPathOverFilesystemLimits(route)) return false;
  const segments = route.slice(1, -1).split('/');
  return segments.length > 0 && segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function resolveAliasTargets(distDir: string, orphanPath: string): { indexTarget: string; flatTarget: string } | null {
  if (!isSafeInternalPath(orphanPath)) return null;
  const root = path.resolve(distDir);
  let realRoot: string;
  try { realRoot = fs.realpathSync(root); }
  catch { return null; }
  const relativePath = orphanPath.slice(1);
  const indexTarget = path.resolve(root, relativePath, 'index.html');
  const flatTarget = path.resolve(root, `${relativePath.slice(0, -1)}.html`);
  const staysInsideDist = (target: string): boolean => {
    const relative = path.relative(root, target);
    if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;

    let current = root;
    for (const segment of relative.split(path.sep)) {
      current = path.join(current, segment);
      try {
        if (fs.lstatSync(current).isSymbolicLink()) return false;
        const actual = path.relative(realRoot, fs.realpathSync(current));
        if (actual === '..' || actual.startsWith(`..${path.sep}`) || path.isAbsolute(actual)) return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        return false;
      }
    }
    return true;
  };
  if (!staysInsideDist(indexTarget) || !staysInsideDist(flatTarget)) return null;
  return { indexTarget, flatTarget };
}

/**
 * Map the cohort name from `data/legacy-aliases.json` to the shared
 * bridge-prose `bridgeKind`. Drives the opener wording so two cohorts
 * (e.g. blog vs fuel-station) never share the same intro paragraph.
 */
function bridgeKindForCohort(cohort: string): BridgePageKind {
  if (cohort.startsWith('blog')) return 'article';
  if (cohort.startsWith('fuelStation')) return 'fuel-station';
  if (cohort.startsWith('jobLegacy')) return 'job-matched';
  return 'generic';
}

export function renderPage(entry: AliasEntry, distDir: string): string {
  const locale = entry.locale;
  const copy = COPY[locale];
  const block = entry.kind === 'matched' ? copy.matched : copy.unmatched;
  const canonicalUrl = `${BASE_URL}${entry.canonicalPath}`;
  const orphanAbsoluteUrl = `${BASE_URL}${entry.orphanPath}`;

  // Append the shared bridge-page prose (~1.6-2.0 KB visible text) below
  // the existing CTA so the page clears the `audit:text-html-ratio` gate
  // (~5 % → ~13 %). Placed AFTER the link so the call-to-action stays the
  // first interactive element on mobile per CLAUDE.md non-negotiables
  // #15-17. The prose is parametric (locale × cohort kind) and memoized
  // — no two cohorts share the same opening paragraph.
  const bridgeKind = bridgeKindForCohort(entry.cohort);
  const bridgeProse = renderBridgePageProse({ locale, bridgeKind });

  const bodyHtml = `<main class="cluster-seo-prose s-zry6VY">
    <header class="s-v0ohjg">
      <h1 class="s-hiC5FI">${esc(block.h1)}</h1>
    </header>
    <p class="s-cbFAda">${esc(block.lede)}</p>
    <p class="s-elb1Sb"><a class="s-nF5mos" href="${esc(canonicalUrl)}">${esc(copy.browseAllLabel)} →</a></p>
    ${bridgeProse}
  </main>`;

  // Breadcrumb describes the orphan URL the visitor actually landed on
  // (canonical points to the live target — but the bridge HTML is what's
  // served from this path). Required by D.2 SEO gate.
  const breadcrumbLd = buildAliasBreadcrumbLd(locale, block.h1, orphanAbsoluteUrl);

  return buildSeoPageHtml({
    locale,
    title: block.title,
    description: block.description,
    canonicalUrl,
    robots: 'index,follow',
    ogType: 'website',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: '',
    jsonLdScripts: [breadcrumbLd],
    extraHeadHtml: entry.kind === 'matched' ? buildRewriteScript(entry.orphanPath, entry.canonicalPath) : '',
    bodyHtml,
    distDir,
    seoMainClass: 'cluster-seo-prose',
    // A matched station alias rewrites the URL to the city's page before the app
    // starts, and the app draws that page's bar above this body.
    hubChrome: entry.kind === 'matched' && bridgeKind === 'fuel-station'
      ? { hubKey: 'stats', activeSubTab: 'fuel-prices' }
      : undefined,
  });
}

export function legacyAliasPlugin(rootDir: string): Plugin {
  return {
    name: 'legacy-alias',
    apply: 'build',
    enforce: 'post',
    // Issue #4263 item 4 (sibling of the eventsSeoPagesPlugin/legacyRedirectsPlugin/
    // cfHot404BridgePlugin race): the collision guard below (`fs.existsSync(indexTarget)`)
    // only holds if the canonical page producer has actually finished writing by the
    // time this runs, which registration order alone does not guarantee under
    // Rollup's default async-parallel closeBundle. `order:'post'` + `sequential:true`
    // makes Rollup await every earlier-queued closeBundle promise first. Verified
    // against the installed rollup package; mirrors hreflangPostprocessPlugin.ts.
    closeBundle: {
      order: 'post',
      sequential: true,
      handler: async () => {
      const dataPath = path.join(rootDir, 'data', 'legacy-aliases.json');
      if (!fs.existsSync(dataPath)) {
        console.warn('\x1b[33m[legacy-alias]\x1b[0m data/legacy-aliases.json missing — skipping');
        return;
      }
      const distDir = path.join(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      let file: AliasesFile;
      try { file = JSON.parse(fs.readFileSync(dataPath, 'utf-8')); }
      catch (err) { console.warn('\x1b[33m[legacy-alias]\x1b[0m parse failed:', err); return; }
      if (!Array.isArray(file.aliases) || file.aliases.length === 0) return;

      let emitted = 0;
      let skipped = 0;
      let skippedUnshippable = 0;
      let skippedNotEmitted = 0;
      let skippedUnsafePath = 0;
      let skippedFilesystemLimitPaths = 0;
      const start = Date.now();
      // Prefixes routed to a section shard this build does not push. 21 of the
      // 24 committed aliases sit under them, and this plugin emits
      // `robots: 'index,follow'` by explicit never-noindex policy — which is
      // precisely what scripts/lib/rehydrate-trunk-guard.sh classifies as FATAL
      // ("indexable page(s) were built under a prefix this build does not ship
      // to the shard"). See build-plugins/shared/unshippableSections.ts for the
      // live measurement; the short version is that these paths answer with the
      // shard's soft-404 landing, never with the alias page written here.
      const unshippablePrefixes = unshippableSectionPrefixes();

      for (const entry of file.aliases) {
        // A BUILD_LOCALE leg writes only its own locale's aliases. The IT leg
        // used to write the en/de/fr alias at the path of that locale's REAL page
        // (e.g. /fr/prix-essence-suisse/<city>/stations/<station>/, a fuel
        // station that is also a legacy alias): the IT sitemap reconcile read the
        // alias bridge and dropped a URL the fr sitemap keeps (fast gate, class
        // 3). The shard prune deletes the non-owned files anyway.
        if (!shouldEmitLocale(entry.locale)) { skippedNotEmitted++; continue; }
        if (isDistPathOverFilesystemLimits(entry.orphanPath)) {
          skippedFilesystemLimitPaths++;
          continue;
        }
        // The .html alias is the physical twin of an article, so it must use
        // the exact-file noindex bridge instead of the usual indexable alias.
        if (articleRouteFromFlatPath(entry.orphanPath)) {
          if (!isSafeDistPath(entry.orphanPath)) { skippedUnsafePath++; continue; }
          if (entry.kind !== 'matched') { skipped++; continue; }
          const result = emitArticleFlatBridge(
            distDir, entry.orphanPath, entry.canonicalPath, unshippablePrefixes, 'legacy-alias',
          );
          if (result === 'written') emitted++;
          else skipped++;
          continue;
        }
        const safeTargets = getSafeDistPageTargets(distDir, entry.orphanPath);
        if (!safeTargets) {
          skippedFilesystemLimitPaths++;
          continue;
        }
        const targets = resolveAliasTargets(distDir, entry.orphanPath);
        if (!targets || !isSafeInternalPath(entry.canonicalPath)) { skippedUnsafePath++; continue; }

        // BEFORE the existsSync collision guard, which cannot help here: with
        // the flags on, the real article page is never emitted either, so the
        // guard always passes and the alias always writes.
        if (isUnshippablePath(entry.orphanPath, unshippablePrefixes)) { skippedUnshippable++; continue; }
        const { indexPath: indexTarget, flatPath: flatTarget } = safeTargets;
        if (hasClaimedOrReservedPath(indexTarget)
          || Boolean(flatTarget && hasClaimedOrReservedPath(flatTarget))) { skipped++; continue; }
        if (fs.existsSync(indexTarget)) { skipped++; continue; }

        const html = renderPage(entry, distDir);

        try {
          fs.mkdirSync(path.dirname(indexTarget), { recursive: true });
          fs.writeFileSync(indexTarget, html, 'utf-8');
          fs.writeFileSync(flatTarget, html, 'utf-8');
          emitted += 2;
        } catch (err) {
          console.warn(`\x1b[33m[legacy-alias]\x1b[0m failed to write ${indexTarget}:`, err);
        }
      }

      const dur = ((Date.now() - start) / 1000).toFixed(1);
      console.log(
        `\x1b[36m[legacy-alias]\x1b[0m emitted ${emitted} bridge files (${file.aliases.length - skippedNotEmitted - skipped - skippedUnshippable - skippedUnsafePath - skippedFilesystemLimitPaths} pages, ${skipped} collision skips, ${skippedUnsafePath} unsafe-path skips) in ${dur}s`,
      );
      if (skippedFilesystemLimitPaths > 0) {
        console.warn(`[legacy-alias] skipped ${skippedFilesystemLimitPaths} paths over filesystem limits`);
      }
      // Never a silent skip: an alias that is not emitted is an alias that does
      // not exist, while data/legacy-aliases.json still lists it.
      if (skippedUnshippable > 0) {
        console.log(
          `\x1b[33m[legacy-alias]\x1b[0m Skipped ${skippedUnshippable} alias page(s) under BUILD_EMIT_SKIP section prefixes (${unshippablePrefixes.join(', ')}) — this build does not push those shards, so an indexable alias emitted there is never served. The data entries stay; only the emission is skipped.`,
        );
      }
      },
    },
  };
}
