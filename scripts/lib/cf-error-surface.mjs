/**
 * cf-error-surface.mjs — the ONE taxonomy of this zone's error surfaces.
 *
 * Why it exists (2026-08-05). The `cloudflare-5xx` family was treated for weeks as a single
 * defect: "R2 does not answer and Cloudflare synthesises the 502". Measuring the zone with
 * `originResponseStatus` + `cacheStatus` showed it is at least FOUR surfaces, with different
 * origins, that one label was hiding:
 *
 *   502 on cdn.frontaliereticino.ch/assets|data           -> origin R2
 *   502 on frontaliereticino.ch/commit-hash.txt, /fonts/  -> origin GitHub Pages
 *   503 on Worker-routed section paths (including /articoli-frontaliere/) -> Pages shard
 *   5xx on frontaliereticino.ch/api/public-config/         -> Worker -> public-config Function
 *
 * The cost of that conflation is concrete: `serve_stale`, applied to the CDN rule only, was
 * taken to mitigate #5082 too — which is a 503 on the apex and could never be touched by it.
 * Closing it "because the 5xx went down" would have filed away a defect nobody diagnosed.
 *
 * The site-path partition mirrors one-to-one the cache rules that
 * `scripts/cf-locale-failover-setup.mjs` owns on the zone. The GitHub webhook hosts are
 * separate Cloudflare Tunnel ingress surfaces; their receiver ports come from the workspace
 * tunnel configuration, and status codes alone do not attribute a failure to a tunnel hop.
 */

import { CLICK_HOST } from './cf-analytics.mjs';
import { PUBLIC_CONFIG_PATH } from '../../services/publicConfigConstants.mjs';
import { SECTION_ROUTES } from '../../infra/cloudflare-worker/locale-router.js';

/** R2 CDN host. Also used by cf-5xx-snapshot.mjs for per-surface reporting. */
export const CDN_HOST = 'cdn.frontaliereticino.ch';
/** Apex host. */
export const APEX_HOST = 'frontaliereticino.ch';
/** Cloudflare Tunnel hostname for the default local GitHub webhook receiver. */
export const GH_DEFAULT_TUNNEL_HOST = 'gh-default.frontaliereticino.ch';
/** Explicit agent-webhook hostname observed in the zone analytics report. */
export const GH_DEFAULT_AGENTI_TUNNEL_HOST = 'gh-default-agenti.frontaliereticino.ch';
/** Cloudflare Tunnel hostname for the nanako local GitHub webhook receiver. */
export const GH_NANAKO_TUNNEL_HOST = 'gh-nanako.frontaliereticino.ch';
/** New nanako agents webhook hostname observed in zone analytics. */
export const GH_NANAKO_AGENTI_TUNNEL_HOST = 'gh-nanako-agenti.frontaliereticino.ch';

/**
 * Generic locale prefixes served by the `frontaliere-locale-router` Worker to the per-locale
 * Pages shards. Section routes are more specific and live in `SECTION_SHARD_PREFIXES` below;
 * keeping this fallback preserves the `/en|/de|/fr` root contract without guessing that every
 * localized path belongs to the same kind of origin.
 */
export const LOCALE_SHARD_PREFIXES = ['/en/', '/de/', '/fr/'];
/** Exact shard root paths, from the expression of that same rule. */
export const LOCALE_SHARD_EXACT = new Set(['/en', '/de', '/fr', '/en.html', '/de.html', '/fr.html']);

/**
 * Section prefixes that the Worker sends to a per-locale Pages shard.
 *
 * This is derived from the Worker's dispatch table rather than copied here. In particular,
 * `/articoli-frontaliere/` is an IT section route even though it has no `/en|/de|/fr` prefix;
 * omitting that route silently misattributes its 5xx responses to the apex Pages origin.
 */
export const SECTION_SHARD_PREFIXES = Object.freeze(
  [...new Set(SECTION_ROUTES.map((route) => route.prefix))],
);

/** Mirror `matchSection()`'s boundary rules for the observability taxonomy. */
export function isSectionShardPath(pathname) {
  if (typeof pathname !== 'string') return false;
  return SECTION_SHARD_PREFIXES.some(
    (prefix) => pathname === prefix
      || pathname === `${prefix}.html`
      || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * The surfaces. `origin` is the field that matters for diagnosis: it says WHO failed to
 * answer, which is exactly the information the `cloudflare-5xx` label erased.
 */
export const SURFACES = {
  'cdn-r2': {
    origin: 'Cloudflare R2',
    cacheRule: 'cdn-r2-passthrough-cache',
    /** serve_stale is live here since 2026-08-05 (#5158). */
    serveStale: true,
  },
  'worker-shard': {
    origin: 'frontaliere-locale-router Worker -> per-locale GitHub Pages shard',
    cacheRule: 'locale-shard-failover-cache',
    serveStale: false,
  },
  'worker-public-config': {
    origin: 'frontaliere-locale-router Worker -> public-config Cloud Function',
    cacheRule: 'public-config-cache',
    serveStale: false,
  },
  'apex-pages': {
    origin: 'GitHub Pages (apex, passthrough)',
    cacheRule: 'it-apex-html-cache',
    serveStale: false,
  },
  'github-webhook-default': {
    origin: 'Cloudflare Tunnel -> default GitHub webhook receiver (localhost:18787)',
    cacheRule: null,
    serveStale: false,
  },
  'github-webhook-default-agenti': {
    origin: 'Cloudflare Tunnel -> default agents GitHub webhook receiver',
    cacheRule: null,
    serveStale: false,
  },
  'github-webhook-nanako': {
    origin: 'Cloudflare Tunnel -> nanako GitHub webhook receiver (localhost:18788)',
    cacheRule: null,
    serveStale: false,
  },
  'github-webhook-nanako-agenti': {
    origin: 'Cloudflare Tunnel -> nanako agents GitHub webhook receiver',
    cacheRule: null,
    serveStale: false,
  },
  'click-worker': {
    origin: 'frontaliere-click-redirect Worker -> Maileroo (click.maileroo.net)',
    cacheRule: null,
    serveStale: false,
  },
  'www-redirect': { origin: 'www -> apex redirect', cacheRule: null, serveStale: false },
  other: { origin: 'unknown', cacheRule: null, serveStale: false },
};

/** The webhook surfaces are explicit so receiver alerts never fall through to the site. */
export const WEBHOOK_TUNNEL_SURFACES = Object.freeze([
  'github-webhook-default',
  'github-webhook-default-agenti',
  'github-webhook-nanako',
  'github-webhook-nanako-agenti',
]);

/** True only for the explicitly known GitHub webhook tunnel surfaces. */
export function isWebhookTunnelSurface(surface) {
  return WEBHOOK_TUNNEL_SURFACES.includes(surface);
}

/** @typedef {'cdn-r2'|'worker-shard'|'worker-public-config'|'apex-pages'|'github-webhook-default'|'github-webhook-default-agenti'|'github-webhook-nanako'|'github-webhook-nanako-agenti'|'click-worker'|'www-redirect'|'other'} SurfaceKey */

/**
 * Classify a request into the surface that served it.
 *
 * Deliberately keyed on (host, path) and nothing else: those are the only two dimensions the
 * edge itself decides on, so the classification cannot drift from real behaviour.
 *
 * `path` may be absent (the hourly diagnostics query does not group by it — see
 * fetchErrorDiagnostics). In that case an apex host is genuinely undecidable between shard and
 * Pages, and this returns `apex-unknown` instead of guessing: defaulting to `apex-pages` would
 * attribute the shard 503s to the wrong surface, i.e. reproduce the exact mistake this module
 * exists to prevent.
 *
 * @param {{host?: string|null, path?: string|null}} row
 * @returns {SurfaceKey|'apex-unknown'}
 */
export function classifySurface(row) {
  const host = String(row?.host ?? '').toLowerCase().trim();
  if (!host) return 'other';
  if (host === CDN_HOST) return 'cdn-r2';
  if (host === GH_DEFAULT_TUNNEL_HOST) return 'github-webhook-default';
  if (host === GH_DEFAULT_AGENTI_TUNNEL_HOST) return 'github-webhook-default-agenti';
  if (host === GH_NANAKO_TUNNEL_HOST) return 'github-webhook-nanako';
  if (host === GH_NANAKO_AGENTI_TUNNEL_HOST) return 'github-webhook-nanako-agenti';
  if (host === CLICK_HOST) return 'click-worker';
  if (host.startsWith('www.')) return 'www-redirect';
  if (host !== APEX_HOST) return 'other';

  const path = row?.path == null ? null : String(row.path);
  if (path === '' || path === null) return 'apex-unknown';
  if (path === PUBLIC_CONFIG_PATH) return 'worker-public-config';
  if (isSectionShardPath(path)) return 'worker-shard';
  if (LOCALE_SHARD_EXACT.has(path)) return 'worker-shard';
  if (LOCALE_SHARD_PREFIXES.some((p) => path.startsWith(p))) return 'worker-shard';
  return 'apex-pages';
}

/** Classify a reported URL using the same host/path table as snapshot rows. */
export function classifyCfErrorUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return 'other';
  try {
    const parsed = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return classifySurface({ host: parsed.hostname, path: parsed.pathname });
  } catch {
    return 'other';
  }
}

/**
 * A 5xx SYNTHESISED by Cloudflare: the origin returned nothing at all.
 *
 * This is the discriminator between "our origin is dead" and "our origin returned an error",
 * and the two have opposite remedies. In the adaptive dataset an origin that never answered
 * shows up as `originResponseStatus: 0`; a genuine origin error carries its own status
 * (e.g. 502-on-502, measured on this zone).
 *
 * @param {{edgeStatus?: number, originStatus?: number|null}} row
 */
export function isSynthesizedByEdge(row) {
  const edge = Number(row?.edgeStatus ?? 0);
  if (!(edge >= 500)) return false;
  const origin = row?.originStatus == null ? 0 : Number(row.originStatus);
  return origin === 0;
}

/**
 * cacheStatus values that mean a servable copy existed at the edge.
 *
 * Exported because the snapshot's report renderer needs the same notion to flag which rows
 * serve_stale could have rescued. Two independent definitions of "servable copy" is precisely
 * the ambiguity this module exists to remove: if a new cacheStatus value appears and only one
 * copy learns about it, `staleRescuable` and the report flag diverge without a word.
 */
export const CACHE_HAD_COPY = new Set(['hit', 'expired', 'revalidated', 'stale', 'updating']);

/**
 * Could serve_stale have rescued this request?
 *
 * Only if there was a cached copy to serve. A `cacheStatus` of none/miss/bypass means there
 * was nothing, so the mitigation is structurally powerless for that request no matter how
 * well the rule is configured. This is the number to watch so a mitigation that simply had no
 * material to work with is not declared a failure, and (the other way round) not declared a
 * success when the drop came from somewhere else.
 *
 * READ IT AS A SIGNAL, NOT A PROOF. Measured 2026-08-05, every CDN 502 in the window came
 * back `cache=none`, which reads as "serve_stale had nothing to serve" — but on a response
 * the edge SYNTHESISED the request may never have reached a cache-serve decision at all, so
 * `none` can also mean "the dimension is not meaningful here" rather than "no copy existed".
 * The two are not distinguishable from this dataset. What IS conclusive is the other
 * direction: if `stale`/`updating` starts appearing in the cacheStatus histogram, serve_stale
 * is demonstrably firing. Treat a persistent 0 as "unconfirmed", not as "proven inert".
 *
 * @param {{surface?: string, cacheStatus?: string|null}} row
 * @returns {boolean|null} null when the surface has no serve_stale configured
 */
export function couldServeStaleHaveHelped(row) {
  const surface = SURFACES[row?.surface];
  if (!surface || !surface.serveStale) return null;
  return CACHE_HAD_COPY.has(String(row?.cacheStatus ?? '').toLowerCase());
}
