/**
 * Per-family URL-count ratchet used by the post-deploy sitemap comparison.
 * Counts include each unique canonical loc and its listed hreflang URLs.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isExternallyServedUrl } from './externally-served-paths.mjs';
import { EVENT_ARCHIVE_NOINDEX_TARGET_MARKER } from '../../build-plugins/shared/eventArchiveNoindexTargetMarker.mjs';

export const SITEMAP_SITE_ORIGIN = 'https://frontaliereticino.ch';

export const SITEMAP_FAMILY_COVERAGE_KEYS = Object.freeze([
  'events',
  'fuel-italian-stations',
  'job-market',
  'orphan-landings',
  'profession-cantons',
  'profession-cities',
  'topics',
]);

/**
 * These families have membership driven by live data: rendered indexability
 * (matchingJobs >= 3 and wordCount >= MIN) for orphan-landings, the ad floor
 * for profession-cities, and the presence of a fuel price for
 * fuel-italian-stations (a station that loses its diesel price keeps its
 * route slot). Below the floor, the build emits a noindex,follow bridge at
 * the same URL and removes that page from the sitemap (AGENTS.md).
 * 0.1 is a COLLAPSE bound (loss of the mechanism), not a churn allowance.
 * Never add a structural family here without an explicit decision. Adding
 * fuel-italian-stations is that motivated decision: the family is data-driven,
 * not structural, and the tolerance still requires valid bridge evidence for
 * every removed URL (noindex,follow file in dist).
 * Evidence: publisher 43795558997 (orphan-landings 1913→1906 = -0.4%,
 * profession-cities 252→248 = -1.6%); publisher 44286440277
 * (fuel-italian-stations 4120→4112 = -0.19%: 2 stations without a diesel
 * price x 4 locales = 8 URLs replaced by noindex,follow bridges).
 *
 * Per-family proof that membership is data/time driven AND the build keeps a
 * noindex,follow document at the SAME URL when the page leaves the sitemap:
 * - fuel-italian-stations: price presence; build-plugins/fuelDailyPagesPlugin.ts:5560
 *   (generateFuelItalianStationAvailabilityBridges) -> renderFuelBelowFloorBridge
 *   (fuelDailyPagesPlugin.ts:211, buildCanonicalBridgePage noindex).
 * - profession-cantons: jobs floor (meetsJobsFloor); build-plugins/professionCantonLandings.ts:607
 *   and :644 -> renderProfessionBelowFloorBridge -> shared/salaryStatsBridge.ts:55-63 (noindex: true).
 * - topics: TOPIC_HUB_MIN_ARTICLES floor and thin-page gate; build-plugins/topicClusterHubsPlugin.ts:1085
 *   and :1120 -> renderBridgePage (:639, robots 'noindex,follow' at :667), same URL.
 * - job-market: weekly archives past WEEKLY_INDEXABLE_LIMIT; build-plugins/jobMarketSnapshotPlugin.ts:2276-2286
 *   keeps emitting the page with noindex (robots at :1766) and drops it from the sitemap (:2301).
 * NOT here by construction: events. Event details are content pages; ended details
 * move to the indexable sitemap-eventi-storici.xml and the redirect bridge is
 * `noindex: false`. A decrease can still be supported by low-yield retention
 * evidence (the page stays `index`, canonical on itself), or by the one explicit
 * noindex transition for municipal historical archives: the rendered page must
 * carry EVENT_ARCHIVE_NOINDEX_TARGET, `data-events-page=historical_archive`,
 * `data-events-lifecycle=past`, `noindex,follow`, and a self-canonical URL.
 * Detail-page noindex, absent pages, and other unclassified event transitions
 * remain regressions. None of these proofs uses the percentage cap above.
 */
export const SITEMAP_FAMILY_CHURN_TOLERANCE = Object.freeze({
  'fuel-italian-stations': 0.1,
  'job-market': 0.1,
  'orphan-landings': 0.1,
  'profession-cantons': 0.1,
  'profession-cities': 0.1,
  topics: 0.1,
});

export const SITEMAP_FAMILY_BRIDGE_EVIDENCE_VERSION = 1;

/**
 * Retention evidence (F8b): symmetric to the bridge evidence. A URL that leaves
 * a family's sitemap while its page stays published at the same URL (`index`,
 * canonical on itself) is not a lost page, it is the owner decision of
 * 2026-12-04: "leave the sitemap, never the site". The build receipt carries,
 * for every removed URL, the path in dist, the SHA-256 (`hash`) of that file,
 * the robots verdict and the canonical-self verdict. The builder
 * (scripts/ci/build-sitemap-family-bridge-evidence.mjs, `--retention-out`)
 * checked the file in the dist it was given; the gate validates the receipt,
 * as it does for the bridge evidence.
 */
export const SITEMAP_FAMILY_RETENTION_EVIDENCE_VERSION = 1;
export const SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND = 'sitemap-family-retention-evidence';
export const SITEMAP_FAMILY_RETENTION_REASON = 'low-yield-sitemap-left-out';
export const SITEMAP_FAMILY_EVENT_ARCHIVE_BRIDGE_REASON = 'intentional-municipal-event-archive';
export const SITEMAP_FAMILY_EVENT_ARCHIVE_PAGE_TYPE = 'historical_archive';
export const SITEMAP_FAMILY_EVENT_ARCHIVE_LIFECYCLE = 'past';
export const SITEMAP_FAMILY_EVENT_ARCHIVE_TARGET_MARKER = EVENT_ARCHIVE_NOINDEX_TARGET_MARKER;
/**
 * Families whose build applies the low-yield sitemap rule
 * (build-plugins/shared/lowYieldSitemapPolicy.ts) and may therefore leave a
 * still-published page out of the sitemap. A family joins this list in the same
 * commit that wires the rule into its plugin; any other family keeps the old
 * contract (tolerance with bridge, or an exact declaration).
 *
 * `fuel-italian-stations` (F8c) is also in SITEMAP_FAMILY_CHURN_TOLERANCE: a
 * station that loses its price becomes a noindex,follow bridge (bridge
 * evidence), a station the rule leaves out stays `index` (retention evidence).
 * A decrease may mix the two: every removed URL is covered by exactly one of
 * them (retention first; the bridge share stays under the tolerance bound).
 */
export const SITEMAP_FAMILY_RETENTION_FAMILIES = Object.freeze([
  'events',
  'fuel-italian-stations',
  'profession-cantons',
]);
const RETENTION_ERROR_SAMPLE = 5;

/**
 * Left-out receipt: what makes retention evidence a statement about the rule.
 * Each low-yield plugin writes, for every language, the URLs its rule decided
 * `left-out` into `dist/assets/sitemap-left-out-<family>-<locale>.json`; the
 * evidence builder accepts a removed URL only if it is listed there. A URL the
 * rule kept (an impression, a fresh page, dormant evidence) and that a bug then
 * dropped from the sitemap is not in the receipt and so gets no retention entry.
 */
export const SITEMAP_LEFT_OUT_RECEIPT_KIND = 'sitemap-left-out-receipt';
export const SITEMAP_LEFT_OUT_RECEIPT_VERSION = 1;
export function sitemapLeftOutReceiptName(family, locale) {
  return `sitemap-left-out-${family}-${locale}.json`;
}

const RECEIPT_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);

/** Language of a sitemap URL, from its path prefix (no prefix is Italian). */
export function sitemapUrlLocale(url) {
  const pathname = new URL(url).pathname;
  for (const locale of ['en', 'de', 'fr']) {
    if (pathname.startsWith(`/${locale}/`)) return locale;
  }
  return 'it';
}

/** Exact dist file candidates for a page URL owned by this site. */
export function sitemapUrlPageCandidates(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return []; }
  if (parsed.origin !== SITEMAP_SITE_ORIGIN) return [];
  let pathname;
  try { pathname = decodeURIComponent(parsed.pathname); } catch { return []; }
  if (pathname.includes('\0') || pathname.split('/').includes('..')) return [];
  if (pathname === '/') return ['index.html'];
  const relative = pathname.replace(/^\/+|\/+$/gu, '');
  if (path.posix.extname(relative)) return [relative];
  return [`${relative}/index.html`, `${relative}.html`];
}

/** A sitemap event archive proof is for a canonical page URL, never an alias. */
export function sitemapEventArchivePageCandidates(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return []; }
  if (parsed.origin !== SITEMAP_SITE_ORIGIN || parsed.search || parsed.hash
    || (parsed.pathname !== '/' && !parsed.pathname.endsWith('/'))) return [];
  return sitemapUrlPageCandidates(url);
}

/**
 * The ONE loader of the left-out receipts, used by the evidence builder and by
 * the gate's validator so the two cannot read them differently. Returns
 * `Map<family, Map<locale, Set<url>>>` with only the receipts that are valid for
 * their own slot: right kind, schema version, `complete: true`, and the family
 * and locale of the file name they were read from. An absent, unreadable or
 * mismatched file leaves its slot out, and a slot that is out covers nothing.
 */
export function loadSitemapLeftOutReceipts(dir, families = SITEMAP_FAMILY_RETENTION_FAMILIES) {
  const receipts = new Map();
  if (!dir) return receipts;
  for (const family of families) {
    const byLocale = new Map();
    for (const locale of RECEIPT_LOCALES) {
      try {
        const receipt = JSON.parse(fs.readFileSync(path.join(dir, sitemapLeftOutReceiptName(family, locale)), 'utf8'));
        if (receipt?.kind === SITEMAP_LEFT_OUT_RECEIPT_KIND
          && receipt.schemaVersion === SITEMAP_LEFT_OUT_RECEIPT_VERSION
          && receipt.complete === true
          && receipt.family === family
          && receipt.locale === locale
          && Array.isArray(receipt.urls)) {
          byLocale.set(locale, new Set(receipt.urls.map(String)));
        }
      } catch { /* absent or unreadable: no receipt for this slot */ }
    }
    receipts.set(family, byLocale);
  }
  return receipts;
}

function leftOutSetFor(leftOutReceipts, family, url) {
  let locale;
  try { locale = sitemapUrlLocale(url); } catch { return null; }
  return leftOutReceipts?.get?.(family)?.get?.(locale) ?? null;
}

/**
 * Keep the family-count ratchet inside the same ownership boundary as the
 * publisher sitemap validator. Article URLs are refreshed and served by the
 * corpus repo, so their local copies cannot prove this site's coverage.
 */
export function filterExternallyServedUrlsFromSitemapCoverage(snapshot) {
  if (!snapshot || Array.isArray(snapshot) || !snapshot.perSitemap
    || typeof snapshot.perSitemap !== 'object' || Array.isArray(snapshot.perSitemap)) {
    return snapshot;
  }
  return {
    ...snapshot,
    perSitemap: Object.fromEntries(Object.entries(snapshot.perSitemap).map(([name, urls]) => [
      name,
      Array.isArray(urls) ? urls.filter((url) => !isExternallyServedUrl(url)) : urls,
    ])),
  };
}

/**
 * Expired job pages have a separate archive-evidence contract. Their sitemap
 * population is intentionally much larger than the active page manifests, so
 * the publisher gate must not treat those URLs as active-page omissions.
 */
export const EXPIRED_JOB_SITEMAP_FILE_RX = /^sitemap-jobs-expired(?:-\d+)?\.xml$/u;

export function isExpiredJobSitemapKey(key) {
  const name = String(key || '').split('/').pop().toLowerCase();
  return EXPIRED_JOB_SITEMAP_FILE_RX.test(name);
}

export function sitemapCoverageFamilyForKey(key) {
  const name = String(key || '').split('/').pop().toLowerCase();
  if (name === 'sitemap-orphan-landings.xml') return 'orphan-landings';
  if (name === 'sitemap-profession-cantons.xml') return 'profession-cantons';
  if (name === 'sitemap-profession-cities.xml') return 'profession-cities';
  if (name === 'sitemap-fuel-italian-stations.xml') return 'fuel-italian-stations';
  if (name === 'sitemap-job-market.xml') return 'job-market';
  if (/^sitemap-topics-[a-z0-9-]+\.xml$/i.test(name)) return 'topics';
  if (/^sitemap-eventi(?:-[a-z0-9-]+)?\.xml$/i.test(name)) return 'events';
  return null;
}

function sitemapFamilyUrlSets(snapshot) {
  if (!snapshot || Array.isArray(snapshot) || !snapshot.perSitemap || typeof snapshot.perSitemap !== 'object') {
    throw new Error('A per-sitemap snapshot is required for family coverage comparison');
  }

  const urlsByFamily = new Map(SITEMAP_FAMILY_COVERAGE_KEYS.map((family) => [family, new Set()]));
  for (const [key, urls] of Object.entries(snapshot.perSitemap)) {
    const family = sitemapCoverageFamilyForKey(key);
    if (!family) continue;
    if (!Array.isArray(urls)) throw new Error(`Invalid URL list for ${key}`);
    const familyUrls = urlsByFamily.get(family);
    for (const url of urls) {
      if (typeof url !== 'string' || !url) throw new Error(`Invalid sitemap URL in ${key}`);
      familyUrls.add(url);
    }
  }
  return urlsByFamily;
}

/** Count unique URLs across each restored family, merging its sitemap shards. */
export function countSitemapFamilyUrls(snapshot) {
  const urlsByFamily = sitemapFamilyUrlSets(snapshot);
  return Object.fromEntries([...urlsByFamily].map(([family, urls]) => [family, urls.size]));
}

/** Return the complete unique URL difference within one family. */
export function sitemapFamilyUrlDifferences(previousSnapshot, currentSnapshot, family) {
  const previousUrls = sitemapFamilyUrlSets(previousSnapshot).get(family) ?? new Set();
  const currentUrls = sitemapFamilyUrlSets(currentSnapshot).get(family) ?? new Set();
  return {
    removedUrls: [...previousUrls].filter((url) => !currentUrls.has(url)).sort(),
    addedUrls: [...currentUrls].filter((url) => !previousUrls.has(url)).sort(),
  };
}

/** Compare unique URLs within one family and return sorted bounded samples. */
export function diffSitemapFamilyUrls(previousSnapshot, currentSnapshot, family) {
  const { removedUrls, addedUrls } = sitemapFamilyUrlDifferences(previousSnapshot, currentSnapshot, family);
  return {
    removed: removedUrls.length,
    added: addedUrls.length,
    removedSample: removedUrls.slice(0, 5),
    addedSample: addedUrls.slice(0, 5),
  };
}

function bridgeEvidenceEntriesForFamily(bridgeEvidence, family) {
  if (!bridgeEvidence || bridgeEvidence.schemaVersion !== SITEMAP_FAMILY_BRIDGE_EVIDENCE_VERSION
    || bridgeEvidence.kind !== 'sitemap-family-bridge-evidence'
    || bridgeEvidence.complete !== true
    || !Array.isArray(bridgeEvidence.entries)) {
    return { entries: [], validShape: false };
  }
  return {
    entries: bridgeEvidence.entries.filter((entry) => entry?.family === family),
    validShape: true,
  };
}

/**
 * Validate the lightweight build receipt for URLs removed from a data-driven
 * sitemap family. The receipt is generated from the same dist tree that
 * produced the new sitemap, so the gate can verify bridge coverage without
 * downloading the full published site.
 */
export function validateSitemapFamilyBridgeEvidence(
  previousSnapshot,
  currentSnapshot,
  bridgeEvidence,
  family,
) {
  const previousUrls = sitemapFamilyUrlSets(previousSnapshot).get(family) ?? new Set();
  const currentUrls = sitemapFamilyUrlSets(currentSnapshot).get(family) ?? new Set();
  const removedUrls = [...previousUrls]
    .filter((url) => !currentUrls.has(url) && !isExternallyServedUrl(url))
    .sort();
  if (removedUrls.length === 0) return { valid: true, errors: [], entries: [] };

  const { entries, validShape } = bridgeEvidenceEntriesForFamily(bridgeEvidence, family);
  const errors = [];
  if (!validShape) {
    return {
      valid: false,
      errors: [`${family}: bridge evidence is missing or has an unsupported schema`],
      entries: [],
    };
  }

  const byUrl = new Map();
  for (const entry of entries) {
    const url = String(entry?.url ?? '');
    if (!url || byUrl.has(url)) {
      errors.push(`${family}: bridge evidence has a missing or duplicate URL ${JSON.stringify(url)}`);
      continue;
    }
    byUrl.set(url, entry);
    if (typeof entry.path !== 'string' || !entry.path || entry.path.startsWith('/') || entry.path.split('/').includes('..')) {
      errors.push(`${family}: bridge evidence path is invalid for ${url}`);
    }
    if (!/^[0-9a-f]{64}$/u.test(String(entry.sha256 ?? '').toLowerCase())) {
      errors.push(`${family}: bridge evidence hash is invalid for ${url}`);
    }
    if (entry.robots !== 'noindex,follow') {
      errors.push(`${family}: bridge evidence is not noindex,follow for ${url}`);
    }
    if (!removedUrls.includes(url)) {
      errors.push(`${family}: bridge evidence URL is not a removed sitemap URL: ${url}`);
    }
  }
  for (const url of removedUrls) {
    if (!byUrl.has(url)) errors.push(`${family}: missing bridge evidence for removed URL ${url}`);
  }

  return { valid: errors.length === 0, errors, entries };
}

function retentionEvidenceEntriesForFamily(retentionEvidence, family) {
  if (!retentionEvidence || retentionEvidence.schemaVersion !== SITEMAP_FAMILY_RETENTION_EVIDENCE_VERSION
    || retentionEvidence.kind !== SITEMAP_FAMILY_RETENTION_EVIDENCE_KIND
    || retentionEvidence.complete !== true
    || !Array.isArray(retentionEvidence.entries)) {
    return { entries: [], validShape: false };
  }
  return {
    entries: retentionEvidence.entries.filter((entry) => entry?.family === family),
    validShape: true,
  };
}

function entryPathIsSafe(entryPath) {
  return typeof entryPath === 'string' && entryPath !== ''
    && !entryPath.startsWith('/') && !entryPath.split('/').includes('..');
}

/**
 * Validate the build receipt for URLs that left a family's sitemap while the
 * page stayed published. Every removed URL needs a valid retention entry of its
 * own family (page in dist, SHA-256, robots `index`, canonical on itself); a
 * family-tolerant family may also cover a removed URL with a valid
 * noindex,follow bridge entry, bounded by the same tolerance as before. A
 * family left empty is a collapse and is never accepted here (the caller checks
 * `currentCount > 0`; this function re-checks it from the snapshots).
 */
export function validateSitemapFamilyRetentionEvidence(
  previousSnapshot,
  currentSnapshot,
  retentionEvidence,
  bridgeEvidence,
  family,
  leftOutReceipts = null,
) {
  if (!SITEMAP_FAMILY_RETENTION_FAMILIES.includes(family)) {
    return { valid: false, errors: [`${family}: the family does not use the low-yield sitemap rule, retention evidence does not apply`], retainedCount: 0, bridgedCount: 0 };
  }
  const previousUrls = sitemapFamilyUrlSets(previousSnapshot).get(family) ?? new Set();
  const currentUrls = sitemapFamilyUrlSets(currentSnapshot).get(family) ?? new Set();
  const removedUrls = [...previousUrls]
    .filter((url) => !currentUrls.has(url) && !isExternallyServedUrl(url))
    .sort();
  if (removedUrls.length === 0) return { valid: true, errors: [], retainedCount: 0, bridgedCount: 0 };
  if (currentUrls.size === 0) {
    return { valid: false, errors: [`${family}: the family is empty, a collapse is never accepted as retention`], retainedCount: 0, bridgedCount: 0 };
  }

  const { entries, validShape } = retentionEvidenceEntriesForFamily(retentionEvidence, family);
  if (!validShape) {
    return {
      valid: false,
      errors: [`${family}: retention evidence is missing, incomplete or has an unsupported schema`],
      retainedCount: 0,
      bridgedCount: 0,
    };
  }

  const errors = [];
  const removedSet = new Set(removedUrls);
  const retainedByUrl = new Map();
  const eventArchiveByUrl = new Map();
  for (const entry of entries) {
    const url = String(entry?.url ?? '');
    if (!url || retainedByUrl.has(url)) {
      errors.push(`${family}: retention evidence has a missing or duplicate URL ${JSON.stringify(url)}`);
      continue;
    }
    if (!removedSet.has(url)) {
      errors.push(`${family}: retention evidence URL is not a removed sitemap URL: ${url}`);
      continue;
    }
    let entryOk = true;
    if (!entryPathIsSafe(entry.path)) { errors.push(`${family}: retention evidence path is invalid for ${url}`); entryOk = false; }
    if (!/^[0-9a-f]{64}$/u.test(String(entry.hash ?? '').toLowerCase())) { errors.push(`${family}: retention evidence hash is invalid for ${url}`); entryOk = false; }
    if (entry.robots !== 'index') { errors.push(`${family}: retention evidence is not index for ${url}`); entryOk = false; }
    if (entry.canonicalSelf !== true) { errors.push(`${family}: retention evidence canonical is not the page itself for ${url}`); entryOk = false; }
    if (entry.reason !== SITEMAP_FAMILY_RETENTION_REASON) { errors.push(`${family}: retention evidence reason is unsupported for ${url}`); entryOk = false; }
    if (entryOk) retainedByUrl.set(url, entry);
  }

  // Tolerant families may cover part of the removal with noindex,follow bridges.
  const tolerance = SITEMAP_FAMILY_CHURN_TOLERANCE[family];
  const bridgeUrls = new Set();
  if (tolerance !== undefined) {
    const bridge = bridgeEvidenceEntriesForFamily(bridgeEvidence, family);
    if (bridge.validShape) {
      for (const entry of bridge.entries) {
        if (entry.robots === 'noindex,follow' && entryPathIsSafe(entry.path)
          && /^[0-9a-f]{64}$/u.test(String(entry.sha256 ?? '').toLowerCase())) {
          bridgeUrls.add(String(entry.url ?? ''));
        }
      }
    }
  }

  // Historical municipal event pages deliberately remain at their former
  // URL as noindex,follow archives. They are outside the sitemap by design,
  // but unlike an absent page they are not a lost route. Accept only the
  // producer's explicit archive marker, page lifecycle, self-canonical, and
  // a build path that maps back to this exact removed URL.
  if (family === 'events' && bridgeEvidence) {
    const archiveEvidence = bridgeEvidenceEntriesForFamily(bridgeEvidence, family);
    if (archiveEvidence.validShape) {
      for (const entry of archiveEvidence.entries) {
        const url = String(entry?.url ?? '');
        if (!url || eventArchiveByUrl.has(url)) {
          errors.push(`events: municipal archive evidence has a missing or duplicate URL ${JSON.stringify(url)}`);
          continue;
        }
        if (entry.reason !== SITEMAP_FAMILY_EVENT_ARCHIVE_BRIDGE_REASON) {
          errors.push(`events: municipal archive evidence reason is unsupported for ${url}`);
          continue;
        }
        if (!removedSet.has(url)) {
          errors.push(`events: municipal archive evidence URL is not a removed sitemap URL: ${url}`);
          continue;
        }
        let entryOk = true;
        if (!entryPathIsSafe(entry.path) || !sitemapEventArchivePageCandidates(url).includes(entry.path)) {
          errors.push(`events: municipal archive evidence path does not match its URL for ${url}`);
          entryOk = false;
        }
        if (!/^[0-9a-f]{64}$/u.test(String(entry.sha256 ?? '').toLowerCase())) {
          errors.push(`events: municipal archive evidence hash is invalid for ${url}`);
          entryOk = false;
        }
        if (entry.robots !== 'noindex,follow') {
          errors.push(`events: municipal archive evidence is not noindex,follow for ${url}`);
          entryOk = false;
        }
        if (entry.canonicalSelf !== true) {
          errors.push(`events: municipal archive evidence canonical is not the page itself for ${url}`);
          entryOk = false;
        }
        if (entry.targetMarker !== SITEMAP_FAMILY_EVENT_ARCHIVE_TARGET_MARKER
          || entry.pageType !== SITEMAP_FAMILY_EVENT_ARCHIVE_PAGE_TYPE
          || entry.lifecycle !== SITEMAP_FAMILY_EVENT_ARCHIVE_LIFECYCLE) {
          errors.push(`events: municipal archive evidence lacks the declared past-archive context for ${url}`);
          entryOk = false;
        }
        if (retainedByUrl.has(url)) {
          errors.push(`events: URL has both low-yield retention and municipal archive evidence: ${url}`);
          entryOk = false;
        }
        if (entryOk) eventArchiveByUrl.set(url, entry);
      }
    }
  }

  // Defense in depth: an entry only counts if the URL is ALSO in the left-out
  // receipt of its family and language, i.e. the rule decided `left-out`. An
  // entry from a different or faulty builder cannot cover a URL the rule kept.
  const unreceipted = [];
  for (const url of [...retainedByUrl.keys()]) {
    const leftOut = leftOutSetFor(leftOutReceipts, family, url);
    if (!leftOut || !leftOut.has(url)) {
      retainedByUrl.delete(url);
      unreceipted.push({ url, missing: !leftOut });
    }
  }
  if (unreceipted.length > 0) {
    const noReceipt = unreceipted.filter((item) => item.missing).length;
    errors.push(
      `${family}: ${unreceipted.length} retention entr${unreceipted.length === 1 ? 'y is' : 'ies are'} not backed by the left-out receipt `
      + `(${noReceipt} for lack of a valid receipt of its family and language; first ${Math.min(RETENTION_ERROR_SAMPLE, unreceipted.length)}: `
      + `${unreceipted.slice(0, RETENTION_ERROR_SAMPLE).map((item) => item.url).join(' ')})`,
    );
  }

  const uncovered = [];
  let bridgedCount = 0;
  for (const url of removedUrls) {
    if (retainedByUrl.has(url)) continue;
    if (eventArchiveByUrl.has(url)) continue;
    if (bridgeUrls.has(url)) { bridgedCount += 1; continue; }
    uncovered.push(url);
  }
  if (uncovered.length > 0) {
    errors.push(
      `${family}: ${uncovered.length} removed URL(s) have no retention evidence (first ${Math.min(RETENTION_ERROR_SAMPLE, uncovered.length)}: ${uncovered.slice(0, RETENTION_ERROR_SAMPLE).join(' ')})`,
    );
  }
  if (tolerance !== undefined && bridgedCount > Math.floor(previousUrls.size * tolerance)) {
    errors.push(`${family}: ${bridgedCount} URL(s) are covered only by a noindex,follow bridge, above the ${tolerance * 100}% bound`);
  }
  return {
    valid: errors.length === 0,
    errors,
    retainedCount: retainedByUrl.size,
    bridgedCount,
    eventArchiveCount: eventArchiveByUrl.size,
  };
}

function declarationsByFamily(declarations) {
  if (!declarations || declarations.version !== 1 || !Array.isArray(declarations.decreases)) {
    throw new Error('Coverage declarations must use schema version 1 and a decreases array');
  }
  const byFamily = new Map();
  const invalid = [];
  for (const [index, declaration] of declarations.decreases.entries()) {
    const family = declaration?.family;
    const reason = typeof declaration?.reason === 'string' ? declaration.reason.trim() : '';
    const valid = SITEMAP_FAMILY_COVERAGE_KEYS.includes(family)
      && Number.isInteger(declaration?.previousCount)
      && declaration.previousCount >= 0
      && Number.isInteger(declaration?.currentCount)
      && declaration.currentCount >= 0
      && declaration.currentCount < declaration.previousCount
      && reason.length >= 20;
    if (!valid || byFamily.has(family)) {
      invalid.push({ index, family: String(family || ''), reason: 'invalid or duplicate decrease declaration' });
      continue;
    }
    byFamily.set(family, { ...declaration, reason });
  }
  return { byFamily, invalid };
}

/** Compare current family counts with the pre-deploy snapshot. */
export function evaluateSitemapFamilyCoverage(previous, current, declarations, bridgeEvidence = null, retentionEvidence = null, leftOutReceipts = null) {
  const before = countSitemapFamilyUrls(previous);
  const after = countSitemapFamilyUrls(current);
  const { byFamily, invalid } = declarationsByFamily(declarations);
  const usedDeclarations = new Set();
  const families = SITEMAP_FAMILY_COVERAGE_KEYS.map((family) => ({
    family,
    previousCount: before[family],
    currentCount: after[family],
    delta: after[family] - before[family],
  }));
  const regressions = [];
  const allowedDecreases = [];
  const churn = [];
  const retained = [];
  const eventArchiveTransitions = [];
  const bridgeEvidenceErrors = [];
  const retentionEvidenceErrors = [];

  for (const entry of families) {
    if (entry.delta >= 0) continue;
    const tolerance = SITEMAP_FAMILY_CHURN_TOLERANCE[entry.family];
    let heldBridgeErrors = [];
    let heldRetentionErrors = [];
    // 1. tolerance with a noindex,follow bridge for every removed URL.
    if (tolerance !== undefined
      && entry.currentCount > 0
      && entry.previousCount - entry.currentCount <= Math.floor(entry.previousCount * tolerance)) {
      const bridge = validateSitemapFamilyBridgeEvidence(previous, current, bridgeEvidence, entry.family);
      if (bridge.valid) {
        churn.push({ ...entry, tolerance });
        continue;
      }
      heldBridgeErrors = bridge.errors;
    }
    // 2. retention evidence: the removed pages are still served, index, on their own URL.
    // A family left empty is a collapse and never takes this path.
    if (entry.currentCount > 0 && retentionEvidence) {
      const retention = validateSitemapFamilyRetentionEvidence(previous, current, retentionEvidence, bridgeEvidence, entry.family, leftOutReceipts);
      if (retention.valid) {
        if (retention.retainedCount > 0 || retention.bridgedCount > 0) {
          retained.push({ ...entry, retainedCount: retention.retainedCount, bridgedCount: retention.bridgedCount });
        }
        if (retention.eventArchiveCount > 0) {
          eventArchiveTransitions.push({ ...entry, eventArchiveCount: retention.eventArchiveCount });
        }
        continue;
      }
      heldRetentionErrors = retention.errors;
    }
    bridgeEvidenceErrors.push(...heldBridgeErrors);
    // 3. exact declaration.
    const declaration = byFamily.get(entry.family);
    if (!declaration
      || declaration.previousCount !== entry.previousCount
      || declaration.currentCount !== entry.currentCount) {
      regressions.push(entry);
      // Only a decrease that ends as a regression reports why retention failed.
      retentionEvidenceErrors.push(...heldRetentionErrors);
      continue;
    }
    usedDeclarations.add(entry.family);
    allowedDecreases.push({ ...entry, reason: declaration.reason });
  }

  // Once an exact declared decrease has been deployed, its resulting count
  // becomes the previous snapshot. Retire that declaration automatically so
  // the next deploy does not fail on an already-consumed exception. A later
  // decrease still fails above because it cannot match the same exact pair.
  const consumedDeclarations = [...byFamily.entries()]
    .filter(([family, declaration]) =>
      !usedDeclarations.has(family) && before[family] === declaration.currentCount,
    )
    .map(([family]) => ({ family, reason: 'declared decrease is now the previous deployment baseline' }));
  const consumedFamilies = new Set(consumedDeclarations.map(({ family }) => family));
  // Data-driven families use the collapse bound; their declarations are exact
  // fallbacks beyond it, not baselines that can become stale during evidenced churn.
  const staleDeclarations = [...byFamily.keys()]
    .filter((family) => SITEMAP_FAMILY_CHURN_TOLERANCE[family] === undefined)
    .filter((family) => !usedDeclarations.has(family) && !consumedFamilies.has(family))
    .map((family) => ({ family, reason: 'declaration does not match a current decrease or deployed baseline' }));

  return {
    families,
    regressions,
    allowedDecreases,
    churn,
    retained,
    eventArchiveTransitions,
    bridgeEvidenceErrors,
    retentionEvidenceErrors,
    consumedDeclarations,
    invalidDeclarations: invalid,
    staleDeclarations,
  };
}
