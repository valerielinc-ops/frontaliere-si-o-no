// lowYieldSitemapPolicy.ts
//
// Which URLs of a LOW-YIELD sitemap family stay listed in that family's sitemap.
//
// Sitemap membership ONLY. The page itself is untouched: same robots
// directive, same HTML, same JSON-LD, same hreflang block in the head, same
// internal links, same publication in its shard, same 200 (owner decision
// 2026-12-04, the same one `expiredJobSitemapPolicy.ts` applies to expired
// jobs: a URL nobody searches for leaves the sitemap, never the site).
//
// Why. Googlebot spends a demand-limited crawl budget; families whose URLs
// almost never get an impression dilute the sitemap signal and eat scans.
// Measured 2026-12-04 over the live sitemaps against 90 days of Search Console
// pages: salary-hub 7.0 % of URLs with an impression, fuel-italian-cities
// 12.1 %. A URL of a family covered by this rule stays listed when AT LEAST ONE
// of these holds:
//   1. it had a Search Console impression in the last 90 days, on its current
//      path or on a known legacy path (`impressions`);
//   2. it reached a sitemap for the first time less than
//      LOW_YIELD_SITEMAP_FRESH_DAYS ago (`fresh`). The date is the URL's
//      entry in the url-first-seen ledger (the first day the URL was listed),
//      i.e. the creation of the datum. The `lastmod` of a family is NOT used:
//      fuel pages carry the day of the observed price, which renews every day
//      without the page changing in a way that matters for a searcher;
//   3. the evidence cannot be trusted (`dormant-evidence`: the demand gate is
//      dormant or released) or the age of the URL is not proven
//      (`unknown-age`: no ledger entry, or the ledger was released). Unknown
//      must never read as old: a broken pull or a late ledger can never empty
//      a sitemap, exactly as `demand.active === false` keeps every job in F4.
//
// Pure: no I/O and no clock. The caller supplies the evidence and `nowMs`
// (BUILD_DATE_STAMP in the build, so the it/en/de/fr shards agree).

import type { GscDemandEvidence } from './trafficEvidenceFilter';

/** A URL first listed less than this many days ago stays in the sitemap. */
export const LOW_YIELD_SITEMAP_FRESH_DAYS = 30;

export type LowYieldSitemapReason =
  | 'impressions'
  | 'fresh'
  | 'dormant-evidence'
  | 'unknown-age'
  | 'left-out';

export interface LowYieldSitemapEvidence {
  /** The same 90-day Search Console demand gate P1 and F4 read. */
  readonly demand: Pick<GscDemandEvidence, 'active' | 'hasImpressions'>;
  /** Epoch ms of the first day the URL was listed; undefined when unproven. */
  readonly firstSeenMs: (urlPath: string) => number | undefined;
  /** "Today" in epoch ms. */
  readonly nowMs: number;
}

export interface LowYieldSitemapDecision {
  readonly keep: boolean;
  readonly reason: LowYieldSitemapReason;
}

/**
 * Decide one URL. `paths[0]` is the page's own (current) path and the only one
 * its age is read from; further entries are known legacy paths, which only
 * count as impression probes (a legacy URL went live at another time, so its
 * age says nothing about this page).
 */
export function lowYieldSitemapDecision(
  paths: readonly string[],
  evidence: LowYieldSitemapEvidence,
): LowYieldSitemapDecision {
  if (!evidence.demand.active) return { keep: true, reason: 'dormant-evidence' };
  if (evidence.demand.hasImpressions(paths)) return { keep: true, reason: 'impressions' };
  const firstSeen = paths.length > 0 ? evidence.firstSeenMs(paths[0]) : undefined;
  if (firstSeen === undefined || !Number.isFinite(firstSeen)) return { keep: true, reason: 'unknown-age' };
  if (evidence.nowMs - firstSeen < LOW_YIELD_SITEMAP_FRESH_DAYS * 86_400_000) return { keep: true, reason: 'fresh' };
  return { keep: false, reason: 'left-out' };
}

/** Per-family rule with a running tally, for the build log. */
export interface LowYieldSitemapRule {
  readonly family: string;
  /** Decide one URL and count it. */
  keeps(paths: readonly string[]): boolean;
  readonly counts: Readonly<Record<LowYieldSitemapReason, number>>;
  /** Total `<loc>` kept and left out so far. */
  readonly listed: number;
  readonly leftOut: number;
  /** One log line in the shape of F4's `Expired sitemap per-language rule`. */
  summary(): string;
}

export function createLowYieldSitemapRule(family: string, evidence: LowYieldSitemapEvidence): LowYieldSitemapRule {
  const counts: Record<LowYieldSitemapReason, number> = {
    impressions: 0,
    fresh: 0,
    'dormant-evidence': 0,
    'unknown-age': 0,
    'left-out': 0,
  };
  return {
    family,
    keeps(paths) {
      const decision = lowYieldSitemapDecision(paths, evidence);
      counts[decision.reason] += 1;
      return decision.keep;
    },
    counts,
    get listed() { return counts.impressions + counts.fresh + counts['dormant-evidence'] + counts['unknown-age']; },
    get leftOut() { return counts['left-out']; },
    summary() {
      const listed = counts.impressions + counts.fresh + counts['dormant-evidence'] + counts['unknown-age'];
      return `Low-yield sitemap rule [${family}]: ${listed} <loc> listed, ${counts['left-out']} <loc> left out `
        + `(first listed > ${LOW_YIELD_SITEMAP_FRESH_DAYS} d ago, no GSC impression in 90 d); `
        + `kept by: impressions ${counts.impressions}, fresh ${counts.fresh}, `
        + `dormant evidence ${counts['dormant-evidence']}, unknown age ${counts['unknown-age']}; pages unchanged`;
    },
  };
}

/** The slice of `TrafficEvidenceFilter` the rule reads (kept structural for tests). */
export interface LowYieldSitemapEvidenceSource {
  gscDemand(): Pick<GscDemandEvidence, 'active' | 'hasImpressions'>;
  firstSeenMs(urlPath: string): number | undefined;
}

export function lowYieldSitemapEvidenceFrom(source: LowYieldSitemapEvidenceSource, nowMs: number): LowYieldSitemapEvidence {
  return {
    // Read lazily on every call: the demand gate flips to dormant when released.
    get demand() { return source.gscDemand(); },
    firstSeenMs: (urlPath) => source.firstSeenMs(urlPath),
    nowMs,
  };
}

/** `YYYY-MM-DD` build date -> epoch ms at 00:00 UTC; NaN-safe (falls back to the given clock). */
export function lowYieldSitemapNowMs(buildDateStamp: string, fallbackMs: number = Date.now()): number {
  const ms = Date.parse(`${buildDateStamp}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

/** Subset of the `locales` whose own path stays listed (called once per locale, in order). */
export function lowYieldSitemapLocales<TLocale extends string>(
  locales: readonly TLocale[],
  pathsFor: (locale: TLocale) => readonly string[],
  rule: Pick<LowYieldSitemapRule, 'keeps'>,
): TLocale[] {
  return locales.filter((locale) => rule.keeps(pathsFor(locale)));
}

/**
 * Hreflang annotations of a sitemap group that lost some of its languages.
 *
 * Google honours sitemap hreflang only when every alternate is itself a listed
 * `<loc>` that points back, and `sanitizeSitemapHreflangReciprocity` strips the
 * annotations of a group that names an unlisted URL. So the block is rebuilt
 * over the kept languages only (reciprocal by construction), `x-default` is
 * emitted only when its target (the IT URL) is itself listed, and a group left
 * with a single language carries no annotation at all. The HTML head of every
 * page keeps its full four-language mesh.
 */
export function lowYieldSitemapAlternates<TLocale extends string>(
  keptLocales: readonly TLocale[],
  hrefFor: (locale: TLocale) => string,
  opts: { readonly xDefaultLocale: TLocale; readonly indent?: string },
): string {
  if (keptLocales.length < 2) return '';
  const indent = opts.indent ?? '    ';
  const lines = keptLocales.map(
    (locale) => `${indent}<xhtml:link rel="alternate" hreflang="${locale}" href="${hrefFor(locale)}"/>`,
  );
  if (keptLocales.includes(opts.xDefaultLocale)) {
    lines.push(`${indent}<xhtml:link rel="alternate" hreflang="x-default" href="${hrefFor(opts.xDefaultLocale)}"/>`);
  }
  return lines.join('\n');
}
