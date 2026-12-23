/**
 * Emits the previously-inline analytics / SPA bootstrap scripts (and, since
 * the critical-CSS externalization, one stylesheet) as standalone files under
 * dist/assets/ at the end of the build. Used by:
 *
 *   GTAG_SNIPPET                  → /assets/gtag-init.js
 *   ADSENSE_SNIPPET               → /assets/adsense-loader.js
 *   EARLY_BOOT_SCRIPT             → /assets/early-boot.js
 *                                   (concat of dark-mode-init + spa-action-redirect
 *                                   + version-skew self-heal)
 *   POSTHOG_SNIPPET               → /assets/posthog-init.js
 *   FUEL_CHART_SCRIPT             → /assets/fuel-chart.js
 *   RETIRED_VENDOR_TAG_CONTENT    → /assets/partnerize-tag*.js (no page asks for it any more)
 *   META_PIXEL_LOADER_CONTENT     → /assets/meta-pixel-base-code.js
 *   OFFERWALL_FC_SCRIPT_CONTENT   → /assets/job-board-fc-loader.js
 *   CRITICAL_CSS                  → /assets/critical.css (CRITICAL_CSS_LINK)
 *
 * critical.css used to be a per-page inline `<style>` block (~4.3 KB ×
 * 55k+ static SEO pages); it is written here from the same
 * `shared/criticalCss.ts` constant so there is exactly one source, and
 * referenced via a render-BLOCKING `<link>` (CRITICAL_CSS_LINK) — not the
 * media=print async-swap the other externalised stylesheets below use —
 * because it must still be in effect before first paint.
 *
 * The two async-swapped stylesheets (SEO_STATIC_CSS_LINK → /assets/seo-static.css,
 * BRIDGE_CSS_LINK → /assets/bridge.css) need no step here: Vite copies them
 * verbatim from public/assets/ to dist/assets/ under the same STABLE name the
 * page tags reference (constants.ts). They used to be renamed to a hashed copy
 * by this plugin; stable names (vite.config.ts rationale) made that rename —
 * and the dev-server middleware that shimmed the hashed URLs — redundant.
 *
 * Each SEO-static HTML page (per-job, soft-landing, bridge, hub, etc.) used to
 * inline all four constants directly. That duplicated ~2.5 KB per page × ~200k
 * pages → ~500 MB across dist. After this plugin runs, each page only references
 * the small <script src="/assets/..."> tag and the browser caches the JS file
 * once globally.
 *
 * New HTML uses stable aliases for global shell scripts, so a small producer
 * change does not rewrite every static page. The current content-addressed
 * copies stay in dist/assets for HTML that is already cached or published.
 *
 * The dark-mode + spa-action-redirect + self-heal merge collapses what would be
 * three synchronous <script> tags into one — dark-mode still runs first because
 * it is concatenated first into the bundle (the constants `EARLY_BOOT_CONTENT`
 * enforces that order at build time). The self-heal handlers (version-skew
 * SyntaxError/TypeError recovery) previously existed ONLY inline in the root
 * index.html; every static SEO page that loads this shared file now gets the
 * same recovery instead of being permanently stranded on a stale chunk.
 */

// Import statico, NON `await import()` dentro closeBundle (#5001): quell'await
// sospende il plugin e un altro plugin `enforce:'post'` puo' girare per intero
// prima che riprenda — gia' costato due bug silenziosi questa settimana.
import fs from 'fs';
import path from 'path';
import type { Plugin } from 'vite';
import {
  GTAG_INIT_CONTENT,
  GTAG_INIT_FILENAME,
  GTAG_INIT_VERSIONED_FILENAME,
  AD_RECOVERY_CONTENT,
  AD_RECOVERY_FILENAME,
  AD_RECOVERY_VERSIONED_FILENAME,
  AD_RECOVERY_SNIPPET,
  ADSENSE_LOADER_CONTENT,
  ADSENSE_LOADER_FILENAME,
  ADSENSE_LOADER_VERSIONED_FILENAME,
  EARLY_BOOT_CONTENT,
  EARLY_BOOT_FILENAME,
  POSTHOG_INIT_CONTENT,
  POSTHOG_INIT_FILENAME,
  FUEL_CHART_SCRIPT_CONTENT,
  FUEL_CHART_SCRIPT_FILENAME,
  RETIRED_VENDOR_TAG_CONTENT,
  RETIRED_VENDOR_TAG_FILENAMES,
  THIRD_PARTY_DOCUMENT_GUARD_SNIPPET,
  META_PIXEL_LOADER_CONTENT,
  META_PIXEL_LOADER_FILENAME,
  META_PIXEL_LOADER_VERSIONED_FILENAME,
  OFFERWALL_FC_SCRIPT_CONTENT,
} from './constants';
import { CRITICAL_CSS, CRITICAL_CSS_FILENAME } from './shared/criticalCss';
import {
  GPT_LOADER_CONTENT,
  GPT_LOADER_FILENAME,
  JOB_BOARD_FC_LOADER_FILENAME,
} from './jobBoardGpt';

/**
 * Every file this plugin writes to dist/assets, as [name, content].
 *
 * Exported for tests/cdn-shell-producers.test.ts: a name derived from its own
 * content reaches the CDN only with a full deploy, so each one listed here must
 * also be published by the fast emitters before they push HTML
 * (scripts/lib/cdn-shell-producers.mjs, #12270).
 */
export function listStaticScriptFiles(): Array<readonly [string, string]> {
  return [
    [GTAG_INIT_VERSIONED_FILENAME, GTAG_INIT_CONTENT],
    [GTAG_INIT_FILENAME, GTAG_INIT_CONTENT],
    [AD_RECOVERY_FILENAME, AD_RECOVERY_CONTENT],
    [AD_RECOVERY_VERSIONED_FILENAME, AD_RECOVERY_CONTENT],
    [ADSENSE_LOADER_FILENAME, ADSENSE_LOADER_CONTENT],
    [ADSENSE_LOADER_VERSIONED_FILENAME, ADSENSE_LOADER_CONTENT],
    [EARLY_BOOT_FILENAME, EARLY_BOOT_CONTENT],
    [POSTHOG_INIT_FILENAME, POSTHOG_INIT_CONTENT],
    [FUEL_CHART_SCRIPT_FILENAME, FUEL_CHART_SCRIPT_CONTENT],
    [META_PIXEL_LOADER_FILENAME, META_PIXEL_LOADER_CONTENT],
    [META_PIXEL_LOADER_VERSIONED_FILENAME, META_PIXEL_LOADER_CONTENT],
    [GPT_LOADER_FILENAME, GPT_LOADER_CONTENT],
    [JOB_BOARD_FC_LOADER_FILENAME, OFFERWALL_FC_SCRIPT_CONTENT],
    [CRITICAL_CSS_FILENAME, CRITICAL_CSS],
  ];
}

/**
 * Inert overwrites of scripts no new page references. Only the full build writes
 * them, outside listStaticScriptFiles(): fast emitters have nothing to check for
 * them, and their hashed names deliberately do not match the bytes.
 */
export function listRetiredScriptFiles(): Array<readonly [string, string]> {
  return RETIRED_VENDOR_TAG_FILENAMES.map((name) => [name, RETIRED_VENDOR_TAG_CONTENT] as const);
}

export function staticScriptsPlugin(rootDir: string): Plugin {
  return {
    name: 'static-scripts',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        // The root page gets the same inline guard as every generated page.
        return html.replace('<!-- third-party-document-guard -->', THIRD_PARTY_DOCUMENT_GUARD_SNIPPET)
          .replace('<script defer data-cfasync="false" src="/assets/site-support.js"></script>', AD_RECOVERY_SNIPPET);
      },
    },
    async closeBundle() {
      const outDir = path.resolve(rootDir, 'dist', 'assets');
      fs.mkdirSync(outDir, { recursive: true });

      const files = [...listStaticScriptFiles(), ...listRetiredScriptFiles()];

      let totalBytes = 0;
      for (const [name, content] of files) {
        fs.writeFileSync(path.join(outDir, name), content, 'utf-8');
        totalBytes += content.length;
      }

      // eslint-disable-next-line no-console
      console.log(
        `\x1b[36m[static-scripts]\x1b[0m Emitted ${files.length} script(s) ` +
          `→ dist/assets/ (${totalBytes} bytes)`,
      );
    },
  };
}
