/**
 * Resilient dynamic import for lazily-loaded service chunks.
 *
 * Chunk filenames are STABLE (non-hashed) on this site (see vite.config rollup
 * output). After a deploy, two distinct stale-deploy failure modes can hit a
 * client still running the previous build:
 *
 *  1. import() REJECTS with "Failed to fetch dynamically imported module" —
 *     the chunk URL 404s because the CDN replaced/purged the old file.
 *
 *  2. import() RESOLVES but the returned module's named exports are undefined —
 *     the CDN/Cloudflare SPA fallback served index.html (HTTP 200) for the
 *     missing .js, so import() parses an HTML document as an (empty) module.
 *     Downstream code then throws on a MINIFIED name, e.g.
 *     "n.getApp is not a function", "n is not a function",
 *     "Ze is not a constructor", "[clarity.init] e is not a function".
 *
 * Both are the same root cause (stale build vs. current CDN assets). This helper
 * clears caches, retries once, and finally reloads the page to fetch fresh HTML
 * that references the current chunk URLs. A single sessionStorage key guards
 * against reload loops across every caller.
 */

/**
 * SINGLE SOURCE OF TRUTH for the fetch-time stale-chunk substring signatures.
 * Consumed here by isChunkLoadError, by lazyRetry.ts and seoService.ts's
 * retry wrappers (via direct import — this module has no dependencies of its
 * own so no import cycle), and by build-plugins/constants.ts at BUILD TIME to
 * generate the equivalent regex embedded in SELF_HEAL_SCRIPT_CONTENT (the
 * emitted early-boot.js cannot `import` this module — it runs before any
 * module JS loads — so constants.ts inlines `.join('|')` of these strings
 * into the raw script text instead). Before this consolidation these four
 * call sites drifted independently (AGENTS.md §Non-Negotiables #6): the
 * early-boot.js copy was missing 'Importing a module script failed' (WebKit's
 * generic module-load-failure wording), so a Safari user hitting that signature
 * on a static SEO page had no self-heal listener for it (issue #3216 item 1).
 *
 * 'Loading chunk' / 'Loading CSS chunk' are legacy webpack wordings kept for
 * back-compat with very old cached client JS; Vite never throws them but
 * matching is a pure widening (safe — guarded by the same reload budget).
 */
export const CHUNK_LOAD_ERROR_SUBSTRINGS = [
  'Importing a module script failed',
  'Failed to fetch dynamically imported module',
  'error loading dynamically imported module',
  'Loading chunk',
  'Loading CSS chunk',
] as const;

export function isChunkLoadError(err: unknown): boolean {
  const msg = (err as Error)?.message || '';
  return (
    CHUNK_LOAD_ERROR_SUBSTRINGS.some((s) => msg.includes(s)) || (err as Error)?.name === 'ChunkLoadError'
  );
}

function escapeRegExpLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Regex-source (escaped, `|`-joined) form of CHUNK_LOAD_ERROR_SUBSTRINGS, for
 * consumers that need a `RegExp.test()` rather than the `.includes()` chain
 * above — `ChunkLoadErrorBoundary.tsx` (combines it with its own `/i` flag +
 * a bare 'ChunkLoadError' alternative) and `build-plugins/constants.ts`
 * (interpolates it into the raw SELF_HEAL_SCRIPT_CONTENT string at build
 * time, since the emitted early-boot.js cannot import this module).
 */
export const CHUNK_LOAD_ERROR_PATTERN_SOURCE = CHUNK_LOAD_ERROR_SUBSTRINGS.map(escapeRegExpLiteral).join('|');

/**
 * SINGLE SOURCE OF TRUTH for the "this resource-load failure is a content/ad
 * blocker, not a genuine bug" classifier used by the two pre-module bootstrap
 * handlers in index.html (script/link load errors, dynamic-import rejections)
 * and their mirrored copy in build-plugins/constants.ts (SELF_HEAL_SCRIPT_CONTENT,
 * via `.map(r => r.source).join('|')` at BUILD TIME — same technique as
 * CHUNK_LOAD_ERROR_PATTERN_SOURCE above). index.html's two copies are hand-synced
 * (cannot `import` this module — see the comment on CHUNK_LOAD_ERROR_SUBSTRINGS).
 *
 * Confirmed via a live PostHog HogQL query (issue #4304, 2026-07-16): of 6,986
 * `resource_load_error` events/30d, ~1,420 (~20%) were failed loads of
 * THIRD-PARTY resources routinely blocked by ad/privacy blockers — Microsoft
 * Clarity, Google Funding Choices (consent CMP), the Cloudflare Web Analytics
 * beacon, and this site's own PostHog reverse-proxy subdomain (mirrors
 * `POSTHOG_HOST` in services/posthog.ts and build-plugins/constants.ts) — but
 * the pre-existing pattern list only covered generic tracking/ads keywords,
 * missing all four, so those failures were misclassified `ad_blocker: false`
 * (counted as genuine app errors), inflating the reported error rate. Each new
 * entry is domain-anchored (not a bare keyword) so it cannot accidentally match
 * a first-party chunk filename (e.g. services/clarity.ts's own lazy-loaded
 * chunk has no `.ms` TLD in its name).
 *
 * GA4 2026-10-31: doubleclick, googlesyndication and hash-named `/tag/` hosts
 * made up 14 of the 48 labelled events, all counted as genuine.
 */
export const AD_BLOCKER_TRIGGER_PATTERNS: readonly RegExp[] = [
  /analytics/,
  /tracking/,
  /adsense/,
  /adsbygoogle/,
  /googletag/,
  /firebase/,
  /gtag/,
  /recaptcha/,
  /clarity\.ms/,
  /fundingchoices/,
  /cloudflareinsights/,
  /doubleclick\.net/,
  /googlesyndication\.com/,
  /[0-9a-f]{32,}\.com\/tag\//,
  /t\.frontaliereticino\.ch/,
];

/**
 * Regex-source (`|`-joined) form of AD_BLOCKER_TRIGGER_PATTERNS, for consumers
 * that interpolate it into a raw script string (build-plugins/constants.ts) or
 * build their own case-insensitive RegExp from it.
 */
export const AD_BLOCKER_TRIGGER_PATTERN_SOURCE = AD_BLOCKER_TRIGGER_PATTERNS.map((re) => re.source).join('|');

/** True when `url` (a failed resource src, or an import()-rejection message
 * carrying the failing URL) matches a known ad/privacy-blocker trigger. */
export function isAdBlockerTriggerUrl(url: string): boolean {
  return new RegExp(AD_BLOCKER_TRIGGER_PATTERN_SOURCE, 'i').test(url);
}

/**
 * A LINK-TIME ES-module mismatch SyntaxError — the cross-browser wordings the
 * browser throws when an importer chunk requests an export the (already loaded,
 * HTTP 200) dependency chunk does not provide. Used by isVersionSkewError below
 * and mirrored as an inline regex in index.html's runtime-error / rejection
 * handlers (which cannot import this module — keep the two in sync).
 *
 * Wordings observed across engines (the binding name in quotes is app-specific):
 *   - V8 / Chrome / Edge: "...does not provide an export named 'House'"
 *   - Firefox:            "import not found: House" / "ambiguous indirect export: House"
 *   - WebKit / Safari:    "Importing binding name 'House' is not found."
 */
/**
 * SINGLE SOURCE OF TRUTH for the link-time module-export-mismatch wordings.
 * Consumed here by isModuleLinkSkewMessage AND by build-plugins/constants.ts
 * at BUILD TIME (via `.map(r => r.source).join('|')`) to generate the
 * equivalent inline regex in SELF_HEAL_SCRIPT_CONTENT — see the
 * CHUNK_LOAD_ERROR_SUBSTRINGS comment above for why constants.ts cannot
 * simply `import` this module's functions into the emitted script.
 */
export const MODULE_LINK_SKEW_PATTERNS: readonly RegExp[] = [
  /does not provide an export named/,
  /import not found/,
  /indirect export/,
  /Importing binding name/,
];

export function isModuleLinkSkewMessage(msg: string): boolean {
  return MODULE_LINK_SKEW_PATTERNS.some((re) => re.test(msg));
}

/**
 * A SyntaxError that escaped a dynamic `import()` and is NOT the LINK-time
 * export-set skew above — i.e. the bytes the browser fetched for the chunk did
 * not PARSE as a module (issue #5531).
 *
 * The two SyntaxError classes need OPPOSITE recoveries, which is why this is a
 * separate predicate rather than a widening of isModuleLinkSkewMessage:
 *
 *  - LINK-time ("does not provide an export named 'X'"): the bytes are fine,
 *    a cached IMPORTER links a name the fresh dependency no longer exports.
 *    Re-running the same import() re-links the same cached pair, so retrying is
 *    pointless — lazyRetry rethrows to the ErrorBoundary, whose
 *    isVersionSkewError → recoverFromStaleChunk clears caches and reloads once.
 *  - PARSE-time ("Unexpected identifier 'diploma'", "Unexpected token '<'"):
 *    the response body is not JavaScript at all, or is truncated. Observed
 *    signature is a CONTENT word from this site's own pages appearing as a bare
 *    identifier, i.e. an HTML document (a 404 page, or the SPA fallback) served
 *    for a `.js` URL and then parsed as a module. Here a cache-busting RETRY is
 *    exactly the right move: the bad bytes are in the HTTP/CacheStorage layer.
 *
 * Scoped BY CONSTRUCTION to errors that came out of an import() call (lazyRetry
 * / resilientImport wrap only the factory), so an ordinary `JSON.parse`
 * SyntaxError elsewhere in the app is never classified as a stale chunk. Kept
 * out of isVersionSkewError for the same reason: that predicate runs against
 * every error reaching the global handlers and the top-level ErrorBoundary,
 * where a blanket SyntaxError match WOULD mask genuine app bugs as skew.
 */
export function isModuleParseError(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null | undefined;
  if (!e || e.name !== 'SyntaxError') return false;
  return !isModuleLinkSkewMessage(e.message || '');
}

/**
 * Detect a CROSS-CHUNK VERSION-SKEW error — a stale-deploy failure mode the
 * fetch-based detectors above do not cover. Two distinct shapes, ONE root cause
 * (stable filenames + per-asset cache lifetimes → a client ends up with a
 * MISMATCHED set of stable-named chunks), ONE recovery (clear caches + reload).
 *
 * (a) CALL-TIME (TypeError): Rollup minifies internal cross-chunk export names
 *     to single letters (`export { lt as m }`) that are REASSIGNED every build
 *     from pure minifier ordering. A client holding a previously-cached importer
 *     chunk binds the OLD letter (`import { m as ls }`) to whatever the FRESH
 *     dependency chunk now exports under `m`. Both chunks load fine (HTTP 200) —
 *     the mismatch only surfaces at CALL time as a TypeError: the bound symbol
 *     is the wrong kind of value. (`minifyInternalExports:false` in vite.config
 *     attacks the cause; this is the runtime safety net.)
 *       - "ls(...).then is not a function" / "n is not a function"
 *       - "Ze is not a constructor" / "e is not iterable"
 *       - "Cannot read properties of undefined (reading 'apply')" from a
 *         stale navigation-tracking chunk that still wraps History methods
 *
 * (b) LINK-TIME (SyntaxError, issue #3097): the dependency chunk's EXPORT SET
 *     changes between deploys (e.g. lucide-react tree-shaking adds/removes icons
 *     in `vendor-icons.js`), so a cached importer (`BlogArticles.js` importing
 *     `House`) links against a stale/old `vendor-icons.js` that does not export
 *     that name. The ES module linker throws a SyntaxError at instantiation
 *     ("...does not provide an export named 'House'"), surfaced through
 *     React.lazy → ErrorBoundary. Same skew, same clear-caches + one-reload fix.
 *
 * Neither is throwable at import() time as a chunk-load error: (a) fires deep in
 * render/effects, (b) rejects the lazy import() with a SyntaxError that the
 * fetch-failure predicates (isChunkLoadError) do not match. Both reach the React
 * ErrorBoundary (in-render) or the global window handlers (outside React), which
 * route here → recoverFromStaleChunk().
 *
 * The predicate is signature-based. A genuine app bug producing the same message
 * costs at most MAX_RELOADS extra reloads before the per-session guard blocks
 * further reloads and the error UI is shown — identical to the existing
 * chunk-recovery tradeoff, and far better than a permanent white screen on a
 * real skew.
 */
/**
 * SINGLE SOURCE OF TRUTH for the call-time version-skew TypeError wordings.
 * Mirrored (via `.map(r => r.source).join('|')`) into SELF_HEAL_SCRIPT_CONTENT
 * at BUILD TIME by build-plugins/constants.ts — see the
 * CHUNK_LOAD_ERROR_SUBSTRINGS comment above.
 */
export const CALL_TIME_SKEW_PATTERNS: readonly RegExp[] = [
  /\bis not a function\b/,
  /\bis not a constructor\b/,
  /\bis not iterable\b/,
  // A pre-#5606 navigation-tracking chunk can keep a stale History wrapper
  // and call `.apply` on an unavailable implementation. Fresh chunks use
  // callNativeHistory, so this exact runtime shape is a mixed chunk set, not
  // a reason to leave the session on a broken deep link. Keep the Safari form
  // beside the Chromium wording because this classifier feeds all browsers.
  /\bcannot read propert(?:y|ies) of undefined \(reading 'apply'\)/i,
  /\bundefined is not an object \(evaluating '[^']*\.apply'\)/i,
  // Cross-chunk skew can also leave a lazy-proxy singleton import (e.g. the
  // `Analytics` object from services/analyticsProxy.ts) bound to `undefined`
  // at the call site, so `Analytics.trackCalculation(...)` throws instead of
  // "is not a function" — see analyticsProxy.ts's doc comment, which cites
  // this as the site's #1 runtime exception. Anchored to the closed
  // track*/init*/set* naming convention shared by every Analytics method
  // (services/analytics.ts) rather than a blanket property-name wildcard,
  // so unrelated first-party null-pointer bugs elsewhere are not masked as
  // version skew.
  // V8/Chrome/Edge/Node: "Cannot read properties of undefined (reading 'trackCalculation')"
  /\bcannot read propert(?:y|ies) of undefined \(reading '(?:track|init|set)[A-Za-z]*'\)/i,
  // Safari/WebKit: "undefined is not an object (evaluating 't.Analytics.trackCalculation')"
  /\bundefined is not an object \(evaluating '[^']*\.(?:track|init|set)[A-Za-z]*'\)/i,
  // React.lazy reads `.default` off whatever its factory RESOLVED. Under the
  // same skew, a chunk can resolve to `undefined` instead of a module namespace
  // — Rollup rewrites `import('@/x')` to `import('./x.js').then(m => m.<ns>)`
  // when x is also statically imported, so a chunk published out-of-band
  // without that generated namespace export resolves undefined rather than
  // failing to fetch (#4881; the resilientImport() nullish guard below is the
  // same defence for non-lazy callers). React then throws this INSTEAD of any
  // "is not a function" wording, so none of the patterns above matched and the
  // crash reached the user as a blank page (issue #5533).
  // lazyRetry now converts its own occurrence of this into a ChunkLoadError
  // before React can see it; these two entries are the safety net for the
  // deliberately-unwrapped React.lazy call sites (App.tsx SafeLazy group,
  // ErrorBoundary.tsx ad slots) and for the pre-module early-boot listener.
  // Anchored to the exact `default` property — the module-namespace read — so
  // ordinary null-pointer bugs on app objects are not masked as skew.
  // Explicit case classes, not /i: build-plugins/constants.ts mirrors only
  // `re.source` into early-boot.js and drops the flags.
  /[Cc]annot read propert(?:y|ies) of undefined \(reading '[Dd]efault'\)/,
  // Safari/WebKit wording for the same read.
  /undefined is not an object \(evaluating '[^']*\.default'\)/,
];

export function isVersionSkewError(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null | undefined;
  if (!e) return false;
  const msg = e.message || '';
  if (e.name === 'TypeError') {
    return CALL_TIME_SKEW_PATTERNS.some((re) => re.test(msg));
  }
  if (e.name === 'SyntaxError') {
    return isModuleLinkSkewMessage(msg);
  }
  return false;
}

// Session-wide reload BUDGET shared across every recovery surface: resilientImport's
// chunk-load path (below), recoverFromStaleChunk (called by ErrorBoundary + the
// global window-error handler), lazyRetry.ts, index.html's bootstrap handlers, and
// their mirrored copy in build-plugins/constants.ts (SELF_HEAL_SCRIPT_CONTENT,
// injected into every static SEO page). Keep all in sync — none of the non-module
// copies can import this file.
//
// Stored as a JSON map `{ [signature]: attempts }` under BOOTSTRAP_RELOAD_KEY,
// keyed on WHAT went stale (the failing chunk URL or error message) rather than a
// single flat counter. A flat counter (previous design, raised 1→2 in #3184)
// conflates "this exact bug keeps looping" with "the session hit a genuinely NEW,
// independently-stale chunk" — a client that recovers from vendor-icons.js on page
// A and i18n.js on page B has legitimately spent both slots and is then PERMANENTLY
// stranded if a THIRD, unrelated chunk goes stale on page C, even though recovery
// would have worked again given the chance (#3097 recurrence, jul02). Per-signature
// tracking gives each distinct stale chunk its own MAX_RELOADS attempts, while a
// bug that keeps throwing the IDENTICAL message is still capped — and
// MAX_TOTAL_RELOADS backstops the (unlikely) case of many distinct signatures
// reload-storming the user.
const BOOTSTRAP_RELOAD_KEY = '_swReloadCount';
export const MAX_RELOADS = 2;
export const MAX_TOTAL_RELOADS = 6;

function readReloadBudget(): Record<string, number> {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(BOOTSTRAP_RELOAD_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Attempt to spend one reload against the shared per-signature budget. Returns
 * true (and records the attempt) if `signature` has not yet exhausted its own
 * MAX_RELOADS allowance and the session-wide MAX_TOTAL_RELOADS ceiling has not
 * been reached; false if the caller should give up and show the error UI.
 */
export function hasReloadBudget(signature: string): boolean {
  const budget = readReloadBudget();
  const key = (signature || 'unknown').slice(0, 150);
  const total = Object.values(budget).reduce((a, b) => a + b, 0);
  const count = budget[key] || 0;
  return count < MAX_RELOADS && total < MAX_TOTAL_RELOADS;
}

export function consumeReloadBudget(signature: string): boolean {
  if (!hasReloadBudget(signature)) return false;
  const budget = readReloadBudget();
  const key = (signature || 'unknown').slice(0, 150);
  budget[key] = (budget[key] || 0) + 1;
  try {
    sessionStorage.setItem(BOOTSTRAP_RELOAD_KEY, JSON.stringify(budget));
  } catch {
    /* private mode — proceed without persisting the guard */
  }
  return true;
}

export const PAGE_RELOAD_NAVIGATION_DELAY_MS = 3_000;

export type PageReloadCancelReason = 'pagehide' | 'popstate' | 'hashchange' | 'url-changed';

export interface PageReloadGuard {
  reloadIfCurrent(allowReload?: () => boolean): Promise<'reloaded' | 'cancelled' | 'blocked'>;
  cancel(): void;
}

/**
 * Keep a stale-chunk recovery from replacing a page while the visitor is
 * leaving it. Listeners are installed before cache busting starts, then the
 * caller starts the three-second settle window after cache work ends. History
 * API pushes have no event, so the final exact-URL check covers them.
 */
export function createPageReloadGuard(
  expectedHref?: string,
  onNavigation?: (reason: PageReloadCancelReason) => void,
): PageReloadGuard {
  if (typeof window === 'undefined'
    || typeof window.addEventListener !== 'function'
    || typeof window.removeEventListener !== 'function'
    || typeof window.setTimeout !== 'function'
    || typeof window.clearTimeout !== 'function') {
    return { reloadIfCurrent: async () => 'blocked', cancel: () => undefined };
  }

  const hrefAtStart = expectedHref ?? window.location.href;
  let cancelled = false;
  let finished = false;
  let timer: number | undefined;
  let resolvePending: ((result: 'cancelled') => void) | undefined;

  const removeListeners = () => {
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('popstate', onHistoryNavigation);
    window.removeEventListener('hashchange', onHashNavigation);
  };
  const cancelForNavigation = (reason: PageReloadCancelReason) => {
    if (cancelled || finished) return;
    cancelled = true;
    removeListeners();
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
    onNavigation?.(reason);
    resolvePending?.('cancelled');
    resolvePending = undefined;
  };
  const onPageHide = () => cancelForNavigation('pagehide');
  const onHistoryNavigation = () => cancelForNavigation('popstate');
  const onHashNavigation = () => cancelForNavigation('hashchange');

  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('popstate', onHistoryNavigation);
  window.addEventListener('hashchange', onHashNavigation);

  return {
    reloadIfCurrent: (allowReload = () => true) => {
      if (cancelled || finished) return Promise.resolve('cancelled');
      if (window.location.href !== hrefAtStart) {
        cancelForNavigation('url-changed');
        return Promise.resolve('cancelled');
      }

      return new Promise((resolve) => {
        resolvePending = resolve;
        timer = window.setTimeout(() => {
          timer = undefined;
          resolvePending = undefined;
          if (cancelled || finished) {
            resolve('cancelled');
            return;
          }
          if (window.location.href !== hrefAtStart) {
            cancelForNavigation('url-changed');
            resolve('cancelled');
            return;
          }

          removeListeners();
          let allowed = false;
          try {
            allowed = allowReload();
          } catch {
            allowed = false;
          }
          finished = true;
          if (!allowed) {
            resolve('blocked');
            return;
          }
          try {
            window.location.reload();
            resolve('reloaded');
          } catch {
            resolve('blocked');
          }
        }, PAGE_RELOAD_NAVIGATION_DELAY_MS);
      });
    },
    cancel: () => {
      if (cancelled || finished) return;
      cancelled = true;
      removeListeners();
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      resolvePending?.('cancelled');
      resolvePending = undefined;
    },
  };
}

// Upper bound on how long the HTTP-cache bust may run before we reload anyway.
// Asset chunks are small and refetched in parallel; this is only a backstop so a
// hung/blocked refetch can never strand the user on the error page.
const BUST_TIMEOUT_MS = 4000;

// Resource Timing's default buffer is spec-floored at 250 entries and this is a
// long-lived SPA session (client-side routing, no full navigation between
// in-app pages) with AdSense Auto Ads/GTM/Firebase/Clarity generating many
// resource loads over a session — realistic enough to overflow the default
// buffer and silently EVICT the oldest entries, including a version-skewed
// `/assets/*` chunk's own timing entry (issue #3149). Raising the cap can only
// prevent FUTURE eviction, not restore entries already dropped, so this alone
// is set here as a defensive backstop; the real mitigation is raising it
// EARLY, before the buffer fills — the pre-module bootstrap scripts do the
// same raise at page start (index.html inline script and
// `SELF_HEAL_SCRIPT_CONTENT` in build-plugins/constants.ts — keep the value in
// sync across all three, none of the non-module copies can import this file).
const RESOURCE_TIMING_BUFFER_SIZE = 1000;

const ASSET_CHUNK_URL_RE = /^https?:\/\/[^/]+\/assets\/[^?#\s]+\.(?:js|css)(?:[?#].*)?$/i;

function isAssetChunkUrl(value: string): boolean {
  return ASSET_CHUNK_URL_RE.test(value);
}

/**
 * Recover the first-party asset URL carried by a dynamic-import rejection.
 * Native `import()` does not create a DOM node, and a failed request may not
 * produce a Resource Timing entry, so the error message is the only reliable
 * source for the exact chunk that must be refetched (#9465).
 */
export function extractAssetChunkUrl(error: unknown): string | null {
  const value = error as {
    message?: unknown;
    payload?: { message?: unknown };
    detail?: { message?: unknown };
  } | null | undefined;
  const messages = [
    typeof error === 'string' ? error : undefined,
    value?.message,
    value?.payload?.message,
    value?.detail?.message,
  ]
    .filter((message): message is string => typeof message === 'string');

  for (const message of messages) {
    const candidates = message.match(/https?:\/\/[^\s"'<>]+/g) || [];
    for (const candidate of candidates) {
      const cleaned = candidate.replace(/[),.;]+$/, '');
      if (isAssetChunkUrl(cleaned)) return cleaned;
    }
  }
  return null;
}

/**
 * Overwrite the STALE entries the skewed chunks occupy in the browser's HTTP
 * disk cache, so the subsequent reload loads a consistent, current chunk set.
 *
 * Why this is necessary on top of `caches.delete()` (issue #3097, recurrence of
 * the #3071/#3131 self-heal): the version-skewed chunks are cross-origin module
 * scripts served from `cdn.frontaliereticino.ch/assets/*` with
 * `Cache-Control: max-age=600, must-revalidate`. CacheStorage (`caches.*`) is
 * EMPTY on this site — no service worker caches `/assets` — so `caches.delete()`
 * is a no-op, and a plain `location.reload()` re-serves the SAME stale bytes from
 * the HTTP cache within the 600 s window. The one allowed reload is then wasted
 * and the error page persists (works in incognito only because there is no
 * persistent HTTP cache). `fetch(url, { cache: 'reload' })` bypasses the HTTP
 * cache AND replaces the stored entry with current bytes, breaking the skew.
 *
 * Best-effort and time-boxed: every refetch swallows its own error and the whole
 * batch races a {@link BUST_TIMEOUT_MS} timer, so recovery never hangs. Resolves
 * once the cache has been refreshed (or the timer fires); the caller then reloads.
 */
export async function bustAssetHttpCache(additionalUrls: readonly string[] = []): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;

  try {
    if (typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') {
      performance.setResourceTimingBufferSize(RESOURCE_TIMING_BUFFER_SIZE);
    }
  } catch {
    /* unsupported — proceed with whatever entries the buffer already holds. */
  }

  let urls: string[] = additionalUrls.filter(isAssetChunkUrl);
  try {
    const entries =
      typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
        ? performance.getEntriesByType('resource')
        : [];
    urls.push(
      ...entries
      .map((e) => (e as PerformanceResourceTiming).name)
      .filter((u) => /\/assets\/.+\.(?:js|css)(?:\?|$)/.test(u)),
    );
  } catch {
    /* Resource Timing unavailable — the DOM scan below still runs. */
  }
  // Second, INDEPENDENT enumeration path — always unioned with Resource Timing
  // (not just when it comes back empty), so a partial eviction that dropped
  // only SOME entries still recovers the ones still present as DOM nodes. Note
  // this cannot enumerate chunks loaded via dynamic import(): a native ES
  // module dynamic import never leaves a <script>/<link> element in the DOM.
  // `clearAssetCaches(reason)` supplies the exact URL from the import error;
  // the raised Resource Timing cap remains the fallback for browser errors
  // that omit the URL.
  if (typeof document !== 'undefined') {
    try {
      document
        .querySelectorAll<HTMLScriptElement | HTMLLinkElement>(
          'script[src*="/assets/"], link[href*="/assets/"]',
        )
        .forEach((el) => {
          const u = (el as HTMLScriptElement).src || (el as HTMLLinkElement).href;
          if (u) urls.push(u);
        });
    } catch {
      /* DOM unavailable */
    }
  }

  const unique = Array.from(new Set(urls));
  if (unique.length === 0) return;

  // `cache: 'reload'` forces a network refetch that overwrites the cache entry.
  // `mode: 'cors'` matches how module fetches are always CORS-enabled requests
  // (HTML spec, independent of any `crossorigin` attribute). `credentials:
  // 'same-origin'` matches the credentials mode module scripts use when their
  // top-level <script type="module"> carries no `crossorigin` attribute (the
  // spec default) — NOT 'omit'. On the CDN deploy (cdn.frontaliereticino.ch,
  // cross-origin from frontaliereticino.ch) 'same-origin' already omits
  // credentials for that foreign origin, identical to the old hardcoded
  // 'omit'. But when ASSET_CDN is unset (vite.config.ts renderBuiltUrl) chunks
  // are same-origin, where the module loader's default DOES send credentials —
  // a hardcoded 'omit' would then diverge from what the browser actually
  // fetches, risking a distinct cache entry for a differently-credentialed
  // response. 'same-origin' reproduces the real module-fetch behaviour in both
  // deploy shapes with one value instead of branching on ASSET_CDN.
  const refetch = Promise.all(
    unique.map((u) =>
      fetch(u, { cache: 'reload', mode: 'cors', credentials: 'same-origin' }).catch(() => {
        /* one failed refetch must not block the others or the reload */
      }),
    ),
  );
  await Promise.race([
    refetch,
    new Promise<void>((resolve) => setTimeout(resolve, BUST_TIMEOUT_MS)),
  ]);
}

/**
 * Clear both cache layers that can retain a stale stable-named module.
 * CacheStorage is usually empty for `/assets`, while the browser HTTP cache
 * is not; every dynamic-import recovery path must clear both before retrying.
 */
export async function clearAssetCaches(reason?: unknown): Promise<void> {
  if (typeof window === 'undefined') return;

  if ('caches' in window) {
    try {
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
    } catch {
      /* CacheStorage eviction is best-effort. */
    }
  }

  const failedAssetUrl = extractAssetChunkUrl(reason);
  await bustAssetHttpCache(failedAssetUrl ? [failedAssetUrl] : []);
}

/**
 * Clear all asset cache layers and reload the page so the browser refetches a
 * CONSISTENT set of stable-named chunks (post-propagation, the skew is gone).
 * Called by the ErrorBoundary version-skew recovery; shares the `_swReloadCount`
 * per-signature budget (see consumeReloadBudget) with the index.html bootstrap
 * recovery so every skew surface (React-caught + global window error) draws from
 * one pool, capped at MAX_RELOADS attempts per distinct stale chunk/message and
 * MAX_TOTAL_RELOADS overall. No-op outside the browser. Returns true only when
 * the guarded reload actually starts, false when navigation or the budget
 * prevents it.
 */
export async function recoverFromStaleChunk(reason: string, expectedHref?: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  // Dev (Vite HMR) produces transient skew that resolves itself — never reload.
  if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
    return false;
  }
  if (expectedHref && expectedHref !== window.location.href) return false;
  if (!hasReloadBudget(reason)) return false;
  const navigation = createPageReloadGuard(expectedHref);
  try {
    await clearAssetCaches(reason);
  } catch (error) {
    navigation.cancel();
    throw error;
  }
  return (await navigation.reloadIfCurrent(() => {
    if (!consumeReloadBudget(reason)) return false;
    // Best-effort breadcrumb for Analytics.initGlobalErrorTracking() after the
    // reload actually starts. A cancelled navigation must not report a reload.
    try {
      sessionStorage.setItem(
        '_forceReloadInfo',
        JSON.stringify({
          source: 'resilient_import',
          reason,
          pagePath: window.location.pathname + window.location.search,
          timestamp: new Date().toISOString(),
        }),
      );
    } catch {
      /* storage unavailable */
    }
    return true;
  })) === 'reloaded';
}

/**
 * Rejection handler for the app boot in index.tsx (`mountApp()`). A failed
 * chunk in the static App graph (for example a short network drop) rejects
 * `mountApp()`; without a handler it escapes as an unhandled rejection. Chunk
 * and link-skew errors go to the same clear-caches + budgeted reload as the
 * early-boot self-heal script, keyed on the same message signature. Ad-blocker
 * URLs, other errors and an exhausted budget rethrow unchanged.
 */
export async function recoverFromBootFailure(err: unknown): Promise<void> {
  const reason = (err as Error)?.message || String(err || '');
  if (
    (isChunkLoadError(err) || isVersionSkewError(err))
    && !isAdBlockerTriggerUrl(reason)
    && (await recoverFromStaleChunk(reason))
  ) {
    return;
  }
  throw err;
}

/**
 * Load a dynamically-imported module, recovering from stale-deploy failures.
 *
 * @param factory  the `() => import(...)` thunk.
 * @param validate optional guard run against the resolved module. Return
 *                 `false` when an expected export is missing (mode 2 above):
 *                 the module is then treated as a stale chunk and retried with
 *                 the same cache-clear → reload path as an outright fetch error.
 */
export async function resilientImport<T>(
  factory: () => Promise<T>,
  validate?: (mod: T) => boolean,
): Promise<T> {
  const navigation = typeof window !== 'undefined' ? createPageReloadGuard() : undefined;
  const attempt = async (): Promise<T> => {
    const mod = await factory();
    // A resolved-but-nullish module is always a broken chunk: Rollup rewrites
    // `import('@/data/x')` to `import('./x.js').then(m => m.<namespace>)` when the
    // module is also statically imported, so a chunk published out-of-band without
    // that generated namespace export resolves to `undefined` rather than failing
    // to fetch (#4881 — the article registry, which stranded every article page on
    // its loading skeleton).
    // `validate` runs against untrusted module shape, so a mismatch must never
    // escape as a raw TypeError: that bypasses `isChunkLoadError` below and skips
    // the whole recovery path, surfacing to callers whose `.catch()` then swallows
    // it silently. Treat a throwing guard exactly like a `false` one.
    let valid = mod != null;
    if (valid && validate) {
      try {
        valid = validate(mod);
      } catch {
        valid = false;
      }
    }
    if (!valid) {
      // Resolved, but missing expected exports — SPA-fallback HTML served for a
      // purged chunk. Surface it as a chunk-load error so the recovery path runs.
      const stale = new Error(
        'Failed to fetch dynamically imported module (stale chunk: expected exports missing)',
      );
      stale.name = 'ChunkLoadError';
      throw stale;
    }
    return mod;
  };

  try {
    const mod = await attempt();
    navigation?.cancel();
    return mod;
  } catch (err) {
    // PARSE-time SyntaxError folded in too (issue #5531, isModuleParseError
    // doc comment above): the chunk URL answered with non-JS bytes (HTML
    // 404/SPA-fallback) that `factory()` itself throws on before `validate`
    // ever runs, so the mode-2 nullish/shape guard in `attempt()` above never
    // sees it. Same recovery as a fetch-failure — cache-bust then retry.
    if (!isChunkLoadError(err) && !isModuleParseError(err)) {
      navigation?.cancel();
      throw err;
    }
    // Clear both cache layers before retrying. Stable asset URLs can otherwise
    // serve the same stale bytes from the browser HTTP cache even when
    // CacheStorage is empty.
    try {
      await clearAssetCaches(err);
    } catch (cacheError) {
      navigation?.cancel();
      throw cacheError;
    }
    // Retry once after cache clear.
    try {
      const mod = await attempt();
      navigation?.cancel();
      return mod;
    } catch (err2) {
      // Chunk truly gone — reload to get fresh HTML with current chunk URLs.
      if (typeof window !== 'undefined') {
        const signature = (err2 as Error)?.message || 'chunk_load';
        // Clear both asset cache layers before the guarded reload: a stale-but-200
        // chunk (HTML served for a purged name, or a skewed dependency) would
        // otherwise be re-served from the disk cache and the reload wasted.
        try {
          await clearAssetCaches(err2);
        } catch (cacheError) {
          navigation?.cancel();
          throw cacheError;
        }
        await navigation?.reloadIfCurrent(() => consumeReloadBudget(signature));
      } else {
        navigation?.cancel();
      }
      throw err2;
    }
  }
}
