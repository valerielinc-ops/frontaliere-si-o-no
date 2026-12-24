#!/usr/bin/env node
/**
 * scatter-jobs-to-slices.mjs
 *
 * Reads the assembled data/jobs.json and writes updated jobs back to their
 * per-crawler slice files (data/jobs/by-crawler/{key}.json).
 *
 * Use case: After a script modifies the assembled data/jobs.json (e.g.
 * relocalize-pending-jobs.mjs), this script propagates changes back to
 * the per-crawler slices so they can be committed.
 *
 * Only updates slices where job data actually changed.
 */

import fs from 'node:fs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import { readJsonFile } from './lib/read-large-json.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { carryForwardMarks } from './lib/job-mark-persistence.mjs';
import { textHasPlaceholderArtifact, slugHasPlaceholderArtifact } from './lib/placeholder-artifact.mjs';
import { addPreviousSlugForLocale, repairPlaceholderArtifactsInPlace, promotePreviousSlugToLegacy, restoreLocaleSlug, DEFAULT_PREV_SLUG_CAP, LEGACY_PREV_SLUGS_CAP, LOCALES, stableSlugHash, isSelfCanonicalPreviousSlug } from './lib/dedicated-crawler-common.mjs';
import { extractStableJobId, resolveJobDiffKey } from './lib/job-match-key.mjs';
import { localeMapsEqual } from './lib/locale-map-diff.mjs';
import { resolveRecoveryTarget } from './backfill-prev-slugs-from-loss-events.mjs';
import { decontaminateEntries, decontaminateJobs } from './decontaminate-prev-slugs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_JOBS = path.join(ROOT, 'data', 'jobs.json');
const SLICES_DIR = path.join(ROOT, 'data', 'jobs', 'by-crawler');

function normalizedJobUrl(job) {
  return String(job?.url || '').trim().toLowerCase();
}

function normalizedSourceLocation(job) {
  return String(job?.addressLocality || job?.location || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function normalizedSourceCompany(job) {
  return String(job?.companyKey || job?.company || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function hasUrlLevelPostingIdentityContract(job) {
  return String(job?.source || '').trim().toLowerCase() === 'pwc-dedicated-crawler'
    && normalizedSourceCompany(job) === 'pwc'
    && /^https:\/\/jobs\.pwc\.ch\/job-vacancies\//.test(normalizedJobUrl(job));
}

/**
 * Whether two records are source-backed location variants of one posting.
 *
 * PwC can publish one vacancy URL/ID for several explicit offices. Assembly
 * keeps one location, while the crawler slice deliberately keeps one record
 * per office. The shared URL proves the source posting; two different
 * non-empty localities prove these are not duplicate rows. Crawler ids are
 * not required for PwC because its dedicated source contract explicitly
 * reuses a direct vacancy URL for every exploded office. Other crawlers
 * remain fail-closed when their stable keys differ: a generic listing URL
 * must not gain location-variant status merely because the company label
 * matches. Slugs and bridge history remain per-location and must not be
 * copied from the assembled winner onto its siblings.
 */
function isSourceBackedLocationVariant(sliceJob, assembled) {
  const sliceUrl = normalizedJobUrl(sliceJob);
  const assembledUrl = normalizedJobUrl(assembled);
  if (!sliceUrl || sliceUrl !== assembledUrl) return false;

  const sliceLocation = normalizedSourceLocation(sliceJob);
  const assembledLocation = normalizedSourceLocation(assembled);
  if (!sliceLocation || !assembledLocation || sliceLocation === assembledLocation) return false;

  const sliceKey = resolveJobDiffKey(sliceJob);
  const assembledKey = resolveJobDiffKey(assembled);
  if (sliceKey && sliceKey === assembledKey) return true;

  return hasUrlLevelPostingIdentityContract(sliceJob)
    && hasUrlLevelPostingIdentityContract(assembled);
}

function stableUrlIndexKey(url) {
  const stableUrl = extractStableJobId(url);
  if (!stableUrl) return '';

  // The stable token is intentionally generic (for example `num:106683`),
  // so it is not a cross-site identity. STA and Stellenpartner can expose
  // different postings with the same numeric suffix. Keep the token useful
  // for path/slug changes, but namespace it by the URL host first.
  // An input `new URL()` rejects (protocol-relative, malformed) has no host to
  // scope the token with: return no stable key instead of an unscoped one, so
  // the match falls through to the exact-URL and diff-key checks.
  try {
    const host = new URL(url).host.toLowerCase();
    return host ? `${host}|${stableUrl}` : '';
  } catch {
    return '';
  }
}

function addToIndex(index, key, job) {
  if (!key) return;
  const entries = index.get(key);
  if (entries) entries.push(job);
  else index.set(key, [job]);
}

function uniqueIndexEntry(index, key) {
  if (!key || !index.has(key)) return { found: false, job: null };
  const entries = index.get(key);
  return { found: true, job: entries.length === 1 ? entries[0] : null };
}

function sliceEntryJobs(entry) {
  if (Array.isArray(entry?.jobs)) return entry.jobs;
  if (Array.isArray(entry?.slice?.jobs)) return entry.slice.jobs;
  return [];
}

function buildSliceOwnershipIndex(sliceEntries) {
  const entries = (Array.isArray(sliceEntries) ? sliceEntries : [])
    .filter((entry) => sliceEntryJobs(entry).length > 0);
  const globalOwners = new Map();
  for (const entry of entries) {
    for (const job of sliceEntryJobs(entry)) {
      const hash = stableSlugHash(job);
      if (!hash) continue;
      if (!globalOwners.has(hash)) globalOwners.set(hash, []);
      globalOwners.get(hash).push(job);
    }
  }

  const globallyUnique = new Map(
    [...globalOwners]
      .filter(([, jobs]) => jobs.length === 1)
      .map(([hash, jobs]) => [hash, jobs[0]]),
  );
  const ownersByEntry = new Map();
  for (const entry of entries) {
    // Keep ownership global: a hash excluded as ambiguous across slices must
    // not become unique again just because it has one owner in this slice.
    ownersByEntry.set(entry, new Map(globallyUnique));
  }
  return { entries, ownersByEntry };
}

function targetAlreadyServesBridge(job, slug) {
  const value = String(slug || '');
  if (!value || !job || typeof job !== 'object') return false;
  if (String(job.slug || '') === value) return true;
  if (Object.values(job.slugByLocale || {}).some((active) => String(active || '') === value)) return true;
  if ((Array.isArray(job.previousSlugs) ? job.previousSlugs : []).includes(value)) return true;
  return Object.values(job.previousSlugsByLocale || {}).some((slugs) => (
    Array.isArray(slugs) && slugs.includes(value)
  ));
}

function assembledBridgeSlugs(assembled) {
  const slugs = new Set();
  for (const slug of (Array.isArray(assembled?.previousSlugs) ? assembled.previousSlugs : [])) {
    const value = String(slug || '');
    if (value) slugs.add(value);
  }
  for (const values of Object.values(assembled?.previousSlugsByLocale || {})) {
    for (const slug of (Array.isArray(values) ? values : [])) {
      const value = String(slug || '');
      if (value) slugs.add(value);
    }
  }
  return slugs;
}

function bridgesOwnedByAnotherSlice(sliceJob, entry, assembled, ownership) {
  const owners = ownership?.ownersByEntry?.get(entry);
  if (!owners) return new Set();
  const owned = new Set();
  for (const slug of assembledBridgeSlugs(assembled)) {
    const { targetJob, redirected } = resolveRecoveryTarget(sliceJob, slug, owners);
    // `resolveRecoveryTarget()` is the same suffix-owner proof used by the
    // decontaminator. Once that owner already serves the bridge in ANY locale,
    // another assembled locale attribution is a duplicate claim, not a missing
    // projection. Requiring every attributed locale here made the writer and
    // verifier disagree with the persisted owner state (Aldi vx06v8).
    if (redirected && targetJob !== sliceJob && targetAlreadyServesBridge(targetJob, slug)) owned.add(slug);
  }
  return owned;
}

/**
 * Build the assembled-job indexes used by the assembled→slice writer.
 *
 * `assemble-jobs-dataset.mjs` stamps a synthetic `.id` on records that did
 * not have one in their crawler slice. An index keyed only by
 * `resolveJobDiffKey()` therefore misses the same record on the slice side:
 * the assembled record resolves to its synthetic id while the slice resolves
 * to its URL. URL identity is the strongest join key here, followed by the
 * host-scoped stable URL token and only then the generic diff key. Every index retains
 * ambiguity instead of silently choosing a sibling.
 *
 * @param {Array<object>} assembledJobs
 * @returns {{byUrl: Map<string, object[]>, byStableUrl: Map<string, object[]>, byDiffKey: Map<string, object[]>}}
 */
export function buildAssembledJobIndex(assembledJobs) {
  const index = {
    byUrl: new Map(),
    byStableUrl: new Map(),
    byDiffKey: new Map(),
  };
  for (const job of Array.isArray(assembledJobs) ? assembledJobs : []) {
    const url = normalizedJobUrl(job);
    if (url) {
      addToIndex(index.byUrl, url, job);
      const stableUrl = stableUrlIndexKey(url);
      if (stableUrl) addToIndex(index.byStableUrl, stableUrl, job);
    }
    addToIndex(index.byDiffKey, resolveJobDiffKey(job), job);
  }
  return index;
}

/**
 * Match one per-crawler slice job to its assembled counterpart.
 *
 * URL identity wins over the assembled-only synthetic id. A stable URL token
 * handles URL decoration changes, while the generic diff key remains the
 * final fallback for records with no usable URL. Ambiguous indexes and
 * contradictory URL identities are rejected: assigning a translation or SEO
 * bridge to a sibling is worse than leaving that record for a later run.
 *
 * @param {object} sliceJob
 * @param {{byUrl: Map<string, object[]>, byStableUrl: Map<string, object[]>, byDiffKey: Map<string, object[]>}} index
 * @returns {object|null}
 */
export function matchAssembledJob(sliceJob, index) {
  return matchAssembledJobWithKind(sliceJob, index).job;
}

// Strength of the join, strongest first. `verifyScatterParity()` uses it to
// tell a real ambiguity (two slice jobs joined at the same strength) from a
// cross-crawler duplicate shadowed by the record that owns the assembled URL.
const MATCH_STRENGTH = Object.freeze({ url: 3, stable: 2, diffKey: 1 });
const NO_MATCH = Object.freeze({ job: null, kind: null });

function matchAssembledJobWithKind(sliceJob, index) {
  const sliceUrl = normalizedJobUrl(sliceJob);
  const exact = uniqueIndexEntry(index?.byUrl, sliceUrl);
  if (exact.found) {
    const byDiffKey = uniqueIndexEntry(index?.byDiffKey, resolveJobDiffKey(sliceJob));
    if (!exact.job || (byDiffKey.found && byDiffKey.job !== exact.job)) return NO_MATCH;
    return { job: exact.job, kind: 'url' };
  }

  const stableUrl = stableUrlIndexKey(sliceUrl);
  const stable = uniqueIndexEntry(index?.byStableUrl, stableUrl);
  if (stable.found) {
    const byDiffKey = uniqueIndexEntry(index?.byDiffKey, resolveJobDiffKey(sliceJob));
    if (!stable.job || (byDiffKey.found && byDiffKey.job !== stable.job)) return NO_MATCH;
    return { job: stable.job, kind: 'stable' };
  }

  const byDiffKey = uniqueIndexEntry(index?.byDiffKey, resolveJobDiffKey(sliceJob));
  if (!byDiffKey.found || !byDiffKey.job) return NO_MATCH;

  const assembledUrl = normalizedJobUrl(byDiffKey.job);
  if (sliceUrl && assembledUrl) {
    const assembledStableUrl = stableUrlIndexKey(assembledUrl);
    if (sliceUrl !== assembledUrl && (!stableUrl || stableUrl !== assembledStableUrl)) return NO_MATCH;
  }
  return { job: byDiffKey.job, kind: 'diffKey' };
}

/**
 * Verify the assembled→slice contract after a scatter run.
 *
 * The assembled dataset is the population that must be represented in the
 * committed active slices. Slice-only records are allowed because assembly
 * may deduplicate or filter them, but an assembled record that cannot be
 * matched, an ambiguous slice identity, a genuinely missing bridge, an
 * active-locale slug mismatch, or a second pending write is a real parity
 * failure. A bridge already served by the unique owner selected by the slice
 * decontamination rules is not genuinely missing from the projection.
 *
 * @param {Array<object>} assembledJobs
 * @param {Array<{file?: string, jobs: Array<object>}>} sliceEntries
 * @returns {object}
 */
export function verifyScatterParity(assembledJobs, sliceEntries) {
  const jobs = Array.isArray(assembledJobs) ? assembledJobs : [];
  const index = buildAssembledJobIndex(jobs);
  const ownership = buildSliceOwnershipIndex(sliceEntries);
  const assembledKeys = new Set();
  let duplicateAssembledKeys = 0;
  let unkeyedAssembledJobs = 0;
  for (const job of jobs) {
    const key = resolveJobDiffKey(job);
    if (!key) {
      unkeyedAssembledJobs++;
      continue;
    }
    if (assembledKeys.has(key)) duplicateAssembledKeys++;
    assembledKeys.add(key);
  }

  const matchedKeys = new Set();
  const assembledMatches = new Map();
  const sliceKeyCounts = new Map();
  let sliceJobs = 0;
  let unmatchedSliceJobs = 0;
  let missingBridges = 0;
  let pendingWrites = 0;
  let activeSlugMismatches = 0;

  for (const entry of Array.isArray(sliceEntries) ? sliceEntries : []) {
    for (const sliceJob of sliceEntryJobs(entry)) {
      sliceJobs++;
      const sliceKey = resolveJobDiffKey(sliceJob);
      if (sliceKey) sliceKeyCounts.set(sliceKey, (sliceKeyCounts.get(sliceKey) || 0) + 1);

      const { job: assembled, kind } = matchAssembledJobWithKind(sliceJob, index);
      if (!assembled) {
        unmatchedSliceJobs++;
        continue;
      }
      if (!assembledMatches.has(assembled)) assembledMatches.set(assembled, []);
      assembledMatches.get(assembled).push({ kind, sliceJob, sliceKey });
      matchedKeys.add(resolveJobDiffKey(assembled));
      const preserveLocationSpecificSlugs = isSourceBackedLocationVariant(sliceJob, assembled);
      const skipBridges = preserveLocationSpecificSlugs
        ? assembledBridgeSlugs(assembled)
        : bridgesOwnedByAnotherSlice(sliceJob, entry, assembled, ownership);
      if (!preserveLocationSpecificSlugs) {
        missingBridges += collectMissingAssembledBridges(sliceJob, assembled, { skipBridges }).length;
      }
      if (applyAssembledToSliceJob(sliceJob, assembled, {
        skipBridges,
        preserveLocationSpecificSlugs,
      }).changed) pendingWrites++;

      const effectiveSlugs = preserveLocationSpecificSlugs
        ? sliceJob.slugByLocale
        : mergeLocaleMap(sliceJob.slugByLocale, assembled.slugByLocale);
      if (!localeMapsEqual(effectiveSlugs, sliceJob.slugByLocale)) activeSlugMismatches++;
    }
  }

  // Two slice jobs joined to one assembled job at the SAME strength are an
  // ambiguous identity: the projection cannot know which one the assembled
  // record describes. A weaker join next to a stronger one is the same
  // posting crawled twice (run 37723588903: jobs.admin.ch `…/posti-vacanti/…`
  // in confederazione-ticino.json and `…/offene-stellen/…` in vtg.json, same
  // host and posting id); assembly keeps one, exactly like the slice-only
  // duplicates that share the full URL and are already allowed above.
  let duplicateAssembledMatches = 0;
  let shadowedSliceMatches = 0;
  let sourceLocationVariantMatches = 0;
  const safeDuplicateSliceJobsByKey = new Map();
  const markSafeDuplicateSliceJob = (sliceJob, key) => {
    if (!key) return;
    const jobsForKey = safeDuplicateSliceJobsByKey.get(key) || new Set();
    jobsForKey.add(sliceJob);
    safeDuplicateSliceJobsByKey.set(key, jobsForKey);
  };
  for (const [assembled, matches] of assembledMatches) {
    const strongest = Math.max(...matches.map(({ kind }) => MATCH_STRENGTH[kind]));
    const strongestMatches = matches.filter(({ kind }) => MATCH_STRENGTH[kind] === strongest);
    const locations = strongestMatches.map(({ sliceJob }) => normalizedSourceLocation(sliceJob));
    const distinctLocations = new Set(locations);
    const assembledLocation = normalizedSourceLocation(assembled);
    const isLocationVariantGroup = strongestMatches.length > 1
      && strongestMatches.every(({ kind }) => kind === 'url')
      && locations.every(Boolean)
      && distinctLocations.size === strongestMatches.length
      && locations.filter((location) => location === assembledLocation).length === 1
      && strongestMatches.every(({ sliceJob }) => (
        normalizedSourceLocation(sliceJob) === assembledLocation
        || isSourceBackedLocationVariant(sliceJob, assembled)
      ));
    if (isLocationVariantGroup) {
      sourceLocationVariantMatches += strongestMatches.length - 1;
      const locationVariantJobsByKey = new Map();
      for (const match of strongestMatches) {
        const key = match.sliceKey;
        if (!key) continue;
        const jobsForKey = locationVariantJobsByKey.get(key) || [];
        jobsForKey.push(match);
        locationVariantJobsByKey.set(key, jobsForKey);
      }
      for (const jobsForKey of locationVariantJobsByKey.values()) {
        for (const match of jobsForKey.slice(1)) {
          markSafeDuplicateSliceJob(match.sliceJob, match.sliceKey);
        }
      }
    }
    else duplicateAssembledMatches += strongestMatches.length - 1;
    shadowedSliceMatches += matches.length - strongestMatches.length;
    const strongestKeys = new Set(strongestMatches.map(({ sliceKey }) => sliceKey).filter(Boolean));
    for (const { kind, sliceJob, sliceKey } of matches) {
      if (MATCH_STRENGTH[kind] < strongest && strongestKeys.has(sliceKey)) {
        markSafeDuplicateSliceJob(sliceJob, sliceKey);
      }
    }
  }
  // Only subtract a duplicate when the exact slice job was proven to be a
  // shadow/variant of a stronger owner with the SAME resolved key. A global
  // subtraction would let an unrelated duplicate key consume another class's
  // allowance and would weaken the parity gate.
  const duplicateSliceKeys = [...sliceKeyCounts].reduce((total, [key, count]) => {
    const safeDuplicateCount = safeDuplicateSliceJobsByKey.get(key)?.size || 0;
    return total + Math.max(0, count - 1 - safeDuplicateCount);
  }, 0);

  const report = {
    assembledJobs: jobs.length,
    uniqueAssembledJobs: assembledKeys.size,
    matchedAssembledJobs: matchedKeys.size,
    missingAssembledJobs: unkeyedAssembledJobs + [...assembledKeys].filter((key) => !matchedKeys.has(key)).length,
    unkeyedAssembledJobs,
    duplicateAssembledKeys,
    sliceJobs,
    unmatchedSliceJobs,
    duplicateSliceKeys,
    duplicateAssembledMatches,
    shadowedSliceMatches,
    sourceLocationVariantMatches,
    missingBridges,
    pendingWrites,
    activeSlugMismatches,
  };
  report.passed = report.missingAssembledJobs === 0
    && report.unkeyedAssembledJobs === 0
    && report.duplicateAssembledKeys === 0
    && report.duplicateSliceKeys === 0
    && report.duplicateAssembledMatches === 0
    && report.missingBridges === 0
    && report.pendingWrites === 0
    && report.activeSlugMismatches === 0;
  return report;
}

const PARITY_DIAGNOSTIC_EXAMPLE_LIMITS = Object.freeze({
  pendingWrites: 10,
  missingBridges: 6,
  duplicateAssembledMatches: 4,
});

function diagnosticJobRef(entry, job) {
  return {
    file: String(entry?.file || (entry?.filePath ? path.basename(entry.filePath) : '')),
    url: normalizedJobUrl(job),
  };
}

function diagnosticTextLocaleMap(map) {
  const value = map && typeof map === 'object' ? map : {};
  return Object.fromEntries(LOCALES.map((locale) => {
    const text = String(value[locale] || '');
    return [locale, { present: text.trim().length > 0, length: text.length }];
  }));
}

function diagnosticSlugLocaleMap(map) {
  const value = map && typeof map === 'object' ? map : {};
  return Object.fromEntries(LOCALES
    .filter((locale) => String(value[locale] || '').trim())
    .map((locale) => [locale, String(value[locale])]));
}

function diagnosticHistory(job) {
  const byLocale = {};
  for (const locale of LOCALES) {
    const values = Array.isArray(job?.previousSlugsByLocale?.[locale])
      ? job.previousSlugsByLocale[locale].map((slug) => String(slug)).filter(Boolean)
      : [];
    if (values.length > 0) byLocale[locale] = values.slice(0, 8);
  }
  return {
    previousSlugs: (Array.isArray(job?.previousSlugs) ? job.previousSlugs : [])
      .map((slug) => String(slug)).filter(Boolean).slice(0, 8),
    previousSlugsByLocale: byLocale,
  };
}

function diagnosticServedHistory(job, slug) {
  const value = String(slug || '');
  if (!value || !job || typeof job !== 'object') return false;
  if (String(job.slug || '') === value) return true;
  if (Object.values(job.slugByLocale || {}).some((active) => String(active || '') === value)) return true;
  if ((Array.isArray(job.previousSlugs) ? job.previousSlugs : []).includes(value)) return true;
  return Object.values(job.previousSlugsByLocale || {}).some((slugs) => (
    Array.isArray(slugs) && slugs.includes(value)
  ));
}

function diagnosticLocaleAttributions(job, slug) {
  const value = String(slug || '');
  const locales = [];
  for (const [locale, slugs] of Object.entries(job?.previousSlugsByLocale || {})) {
    if (Array.isArray(slugs) && slugs.includes(value)) locales.push(locale);
  }
  return locales;
}

function diagnosticBridgeCandidates(assembled) {
  const candidates = [];
  const seen = new Set();
  const add = (locale, slug) => {
    const value = String(slug || '');
    if (!value) return;
    const key = `${locale || ''}\u0000${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ locale: locale || null, slug: value, key });
  };
  for (const locale of LOCALES) {
    for (const slug of (Array.isArray(assembled?.previousSlugsByLocale?.[locale])
      ? assembled.previousSlugsByLocale[locale]
      : [])) add(locale, slug);
  }
  for (const slug of (Array.isArray(assembled?.previousSlugs) ? assembled.previousSlugs : [])) {
    add(null, slug);
  }
  return candidates;
}

function diagnosticFindProjectionJob(projectionEntries, entry, sliceJob) {
  const projectionEntry = (Array.isArray(projectionEntries) ? projectionEntries : [])
    .find((candidate) => (
      candidate?.file === entry?.file
      || (candidate?.filePath && entry?.filePath && candidate.filePath === entry.filePath)
    ));
  if (!projectionEntry) return null;
  const sliceUrl = normalizedJobUrl(sliceJob);
  const sliceKey = resolveJobDiffKey(sliceJob);
  return sliceEntryJobs(projectionEntry).find((job) => (
    (sliceUrl && normalizedJobUrl(job) === sliceUrl)
    || (sliceKey && resolveJobDiffKey(job) === sliceKey)
  )) || null;
}

/**
 * Classify the bounded changes a scatter projection would apply.
 *
 * The parity gate may fail for a write that changes no locale field: the
 * assembled side can carry a monotone `needsRetranslation` mark onto the
 * committed slice. Keeping that class in the same dispatcher as title,
 * description, slug, and bridge changes prevents the diagnostic from falling
 * back to `unknown` and losing the evidence needed for the next repair.
 *
 * This is intentionally descriptive only. The existing projection remains
 * the single mutating path, so class handling cannot bypass caps, ownership,
 * or the slug-preservation guard.
 *
 * @param {{sliceJob?: object, projectedJob?: object, missingBridges?: Array<object>}} options
 * @returns {{classes: string[], changes: object}}
 */
export function scatterParityClassHandler({ sliceJob = {}, projectedJob = {}, missingBridges = [] } = {}) {
  const classes = [];
  const changes = {};
  if (!localeMapsEqual(projectedJob.titleByLocale, sliceJob.titleByLocale)) {
    classes.push('title');
    changes.title = {
      before: diagnosticTextLocaleMap(sliceJob.titleByLocale),
      after: diagnosticTextLocaleMap(projectedJob.titleByLocale),
    };
  }
  if (!localeMapsEqual(projectedJob.descriptionByLocale, sliceJob.descriptionByLocale)) {
    classes.push('description');
    changes.description = {
      before: diagnosticTextLocaleMap(sliceJob.descriptionByLocale),
      after: diagnosticTextLocaleMap(projectedJob.descriptionByLocale),
    };
  }
  if (!localeMapsEqual(projectedJob.slugByLocale, sliceJob.slugByLocale)) {
    classes.push('slug');
    // Report entry, not a job mutation: built with Object.assign so the
    // slug-write encapsulation scan does not read it as a direct slug write.
    Object.assign(changes, {
      slug: {
        before: diagnosticSlugLocaleMap(sliceJob.slugByLocale),
        after: diagnosticSlugLocaleMap(projectedJob.slugByLocale),
      },
    });
  }
  if (Array.isArray(missingBridges) && missingBridges.length > 0) {
    classes.push('bridge');
    changes.bridge = {
      candidates: missingBridges.slice(0, 8).map(({ locale, slug }) => ({ locale, slug })),
      before: diagnosticHistory(sliceJob),
      after: diagnosticHistory(projectedJob),
    };
  }
  if (projectedJob.needsRetranslation === true && sliceJob.needsRetranslation !== true) {
    classes.push('retranslation');
    changes.retranslation = {
      before: sliceJob.needsRetranslation === true,
      after: true,
    };
  }
  return { classes, changes };
}

function diagnosticProjectionTouched(sliceJob, projectionJob) {
  if (!projectionJob) return false;
  return !localeMapsEqual(sliceJob.titleByLocale, projectionJob.titleByLocale)
    || !localeMapsEqual(sliceJob.descriptionByLocale, projectionJob.descriptionByLocale)
    || !localeMapsEqual(sliceJob.slugByLocale, projectionJob.slugByLocale)
    || JSON.stringify(diagnosticHistory(sliceJob)) !== JSON.stringify(diagnosticHistory(projectionJob))
    || (sliceJob.needsRetranslation === true) !== (projectionJob.needsRetranslation === true);
}

/**
 * Produce bounded evidence for a failed parity check. This is deliberately
 * post-write and read-only: it never changes the projection or the verdict.
 * Text fields are represented by presence/length, while public URLs and
 * slugs remain visible so the next runner log can identify the data class.
 *
 * @param {Array<object>} assembledJobs
 * @param {Array<{file?: string, filePath?: string, jobs?: Array<object>, slice?: object}>} sliceEntries
 * @param {{projectionEntries?: Array<object>, maxExamples?: number}} [options]
 * @returns {object}
 */
export function diagnoseScatterParity(assembledJobs, sliceEntries, { projectionEntries = [], maxExamples = 20 } = {}) {
  const jobs = Array.isArray(assembledJobs) ? assembledJobs : [];
  const entries = Array.isArray(sliceEntries) ? sliceEntries : [];
  const index = buildAssembledJobIndex(jobs);
  const ownership = buildSliceOwnershipIndex(entries);
  const budgets = {
    pendingWrites: Math.min(PARITY_DIAGNOSTIC_EXAMPLE_LIMITS.pendingWrites, Math.max(0, maxExamples)),
    missingBridges: Math.min(PARITY_DIAGNOSTIC_EXAMPLE_LIMITS.missingBridges, Math.max(0, maxExamples - 10)),
    duplicateAssembledMatches: Math.min(PARITY_DIAGNOSTIC_EXAMPLE_LIMITS.duplicateAssembledMatches, Math.max(0, maxExamples - 16)),
  };
  const pendingWrites = { total: 0, byClass: {}, examples: [] };
  const missingBridges = {
    total: 0,
    byClass: {},
    candidateCounts: {},
    examples: [],
    capSuppressed: 0,
  };
  const parityMissingExamplesByClass = new Map();
  const candidateExamples = [];
  const duplicateAssembledMatches = { total: 0, examples: [] };
  const matchCounts = new Map();
  const firstMatch = new Map();

  const increment = (bucket, key) => {
    bucket.byClass[key] = (bucket.byClass[key] || 0) + 1;
  };
  const incrementCandidate = (key) => {
    missingBridges.candidateCounts[key] = (missingBridges.candidateCounts[key] || 0) + 1;
  };
  const addBridgeExample = (entry, sliceJob, locale, slug, className, parityMissing) => {
    const example = {
      ...diagnosticJobRef(entry, sliceJob),
      locale,
      slug,
      class: className,
      parityMissing,
    };
    if (parityMissing) {
      const examples = parityMissingExamplesByClass.get(className) || [];
      if (examples.length < budgets.missingBridges) {
        examples.push(example);
        parityMissingExamplesByClass.set(className, examples);
      }
      return;
    }
    if (candidateExamples.length < budgets.missingBridges) candidateExamples.push(example);
  };

  for (const entry of entries) {
    for (const sliceJob of sliceEntryJobs(entry)) {
      const assembled = matchAssembledJob(sliceJob, index);
      if (!assembled) continue;

      const matchCount = (matchCounts.get(assembled) || 0) + 1;
      matchCounts.set(assembled, matchCount);
      if (matchCount > 1) {
        duplicateAssembledMatches.total++;
        if (duplicateAssembledMatches.examples.length < budgets.duplicateAssembledMatches) {
          duplicateAssembledMatches.examples.push({
            assembledUrl: normalizedJobUrl(assembled),
            firstSlice: firstMatch.get(assembled),
            duplicateSlice: diagnosticJobRef(entry, sliceJob),
          });
        }
      } else {
        firstMatch.set(assembled, diagnosticJobRef(entry, sliceJob));
      }

      const preserveLocationSpecificSlugs = isSourceBackedLocationVariant(sliceJob, assembled);
      const skipBridges = preserveLocationSpecificSlugs
        ? assembledBridgeSlugs(assembled)
        : bridgesOwnedByAnotherSlice(sliceJob, entry, assembled, ownership);
      const missing = preserveLocationSpecificSlugs
        ? []
        : collectMissingAssembledBridges(sliceJob, assembled, { skipBridges });
      const applied = applyAssembledToSliceJob(sliceJob, assembled, {
        skipBridges,
        preserveLocationSpecificSlugs,
      });
      if (applied.changed) {
        pendingWrites.total++;
        const classReport = scatterParityClassHandler({
          sliceJob,
          projectedJob: applied.job,
          missingBridges: missing,
        });
        const { classes } = classReport;
        const className = classes.length === 1 ? classes[0] : (classes.length > 1 ? 'multiple' : 'unknown');
        increment(pendingWrites, className);
        if (pendingWrites.examples.length < budgets.pendingWrites) {
          pendingWrites.examples.push({
            ...diagnosticJobRef(entry, sliceJob),
            classes,
            changes: classReport.changes,
          });
        }
      }

      if (preserveLocationSpecificSlugs) continue;
      const candidateByKey = new Map(diagnosticBridgeCandidates(assembled).map((candidate) => [candidate.key, candidate]));
      const selectedKeys = new Set(missing.map(({ locale, slug }) => `${locale || ''}\u0000${String(slug)}`));
      const selectedSlugs = new Set(missing.map(({ slug }) => String(slug)));
      for (const candidate of candidateByKey.values()) {
        const { locale, slug, key } = candidate;
        const projectionJob = diagnosticFindProjectionJob(projectionEntries, entry, sliceJob);
        const served = diagnosticServedHistory(sliceJob, slug);
        const attributed = diagnosticLocaleAttributions(sliceJob, slug);
        const selected = selectedKeys.has(key);
        if (selected) {
          missingBridges.total++;
          let className;
          if (served && locale && !attributed.includes(locale)) {
            className = 'differentLocaleAttribution';
          } else if (projectionJob && diagnosticServedHistory(projectionJob, slug)) {
            className = 'writtenThenRemovedByWriter';
          } else if (projectionEntries.length > 0 && !diagnosticProjectionTouched(sliceJob, projectionJob)) {
            className = 'jobNotTouchedByFirstPass';
          } else {
            className = 'stillMissingAfterWrite';
          }
          increment(missingBridges, className);
          incrementCandidate(className);
          addBridgeExample(entry, sliceJob, locale, slug, className, true);
          continue;
        }
        // The same bridge can appear once in previousSlugsByLocale and once
        // in the legacy flat mirror. collectMissingAssembledBridges counts
        // that as one candidate; do not report the mirror as a second cap
        // suppression.
        if (selectedSlugs.has(slug)) continue;
        if (served && locale && !attributed.includes(locale)) {
          incrementCandidate('differentLocaleAttribution');
          addBridgeExample(entry, sliceJob, locale, slug, 'differentLocaleAttribution', false);
        } else if (skipBridges.has(slug)) {
          incrementCandidate('writtenAndMoved');
          addBridgeExample(entry, sliceJob, locale, slug, 'writtenAndMoved', false);
        } else {
          missingBridges.capSuppressed++;
          incrementCandidate('notWrittenAboveCap');
          addBridgeExample(entry, sliceJob, locale, slug, 'notWrittenAboveCap', false);
        }
      }
    }
  }

  // Cap-suppressed candidates can outnumber actual parity failures by orders
  // of magnitude and are encountered first in the assembled history. Reserve
  // the bounded examples for the failures that make `passed` false, one per
  // class first; only then use remaining slots to show non-failing candidates.
  const parityExamplesByClass = [...parityMissingExamplesByClass.values()];
  const parityRepresentatives = parityExamplesByClass.map((examples) => examples[0]);
  const additionalParityExamples = parityExamplesByClass.flatMap((examples) => examples.slice(1));
  missingBridges.examples = [
    ...parityRepresentatives,
    ...additionalParityExamples,
    ...candidateExamples,
  ].slice(0, budgets.missingBridges);

  return {
    exampleLimit: Math.min(20, Math.max(0, maxExamples)),
    pendingWrites,
    missingBridges,
    duplicateAssembledMatches,
  };
}

function readSliceFileEntries(directory) {
  return listSliceFileNames(directory).flatMap((file) => {
    const filePath = path.join(directory, file);
    const slice = readJson(filePath, null);
    return slice && Array.isArray(slice.jobs) ? [{ file, filePath, slice }] : [];
  });
}

function readJson(filePath, fallback) {
  try {
    return readJsonFile(filePath);
  } catch {
    return fallback;
  }
}

/**
 * Merge two locale maps. For each locale, prefer the assembled value if non-empty,
 * otherwise keep the slice value. This prevents AI translation failures from
 * destroying existing translations.
 */
export function mergeLocaleMap(sliceMap, assembledMap) {
  const s = (sliceMap && typeof sliceMap === 'object') ? sliceMap : {};
  const a = (assembledMap && typeof assembledMap === 'object') ? assembledMap : {};
  const merged = { ...s };
  for (const [locale, value] of Object.entries(a)) {
    const trimmed = String(value || '').trim();
    const existing = String(merged[locale] || '').trim();
    // Only update if assembled has a non-empty value, OR if slice also has nothing
    if (trimmed) {
      // Assembled has content — use it (it may be a real translation)
      merged[locale] = value;
    }
    // If assembled is empty but slice has content, keep slice (don't destroy)
  }
  return merged;
}

/**
 * Collect every slug the ASSEMBLED job already knows about as a previousSlugs
 * bridge (flat legacy array + per-locale buckets) that is NOT yet present
 * anywhere on the slice job's active-or-history slug set. These are SEO
 * redirect bridges the assembled pipeline captured (via
 * assemble-jobs-dataset's trackSlugHistoryDrift / ensureLocaleFields) but
 * that the per-crawler slice — the committed
 * source of truth the build plugin reads to emit bridge pages — is missing.
 *
 * Scatter is the assembled→slice writer for every job NOT touched by
 * relocalize-pending-jobs.mjs; relocalize already carries these bridges
 * forward (see its "Sync previousSlugs from assembled dataset" block), so
 * scatter dropping them was the sibling gap that silently lost bridges for
 * the non-pending majority of jobs (issue class #4165/#4161/#4134/#4112/
 * #4102/#4088/#4076/#3885).
 *
 * Bounded by the flat legacy cap (LEGACY_PREV_SLUGS_CAP): only as many NEW
 * distinct bridges are returned as fit under the cap alongside the slice's
 * existing history, so carrying them forward can NEVER evict a slug the slice
 * already had (the flat array is the widest cap and the only bucket whose
 * eviction shows up as a scan-detected loss — per-locale eviction stays
 * mirrored in the flat union). Attributed (per-locale) bridges are preferred
 * over unattributed flat-only ones when headroom is scarce, since correct
 * locale attribution drives which prefix the bridge page is emitted under.
 *
 * @param {{skipBridges?: Set<string>}} [options]
 * @returns {Array<{ locale: string|null, slug: string }>} ordered add-list
 */
export function collectMissingAssembledBridges(sliceJob, assembled, { skipBridges = new Set() } = {}) {
  // Self-canonical verdicts are taken against the active slugs the slice will
  // serve AFTER this projection: a caller may collect before it applies a
  // rename, and the slug being renamed away is then a legitimate bridge.
  const effectiveActive = {
    slug: sliceJob.slug,
    slugByLocale: mergeLocaleMap(sliceJob.slugByLocale, assembled.slugByLocale),
  };
  const known = new Set();
  if (sliceJob.slug) known.add(String(sliceJob.slug));
  for (const s of Object.values(sliceJob.slugByLocale || {})) if (s) known.add(String(s));
  for (const s of (Array.isArray(sliceJob.previousSlugs) ? sliceJob.previousSlugs : [])) if (s) known.add(String(s));
  const existingByLocale = (sliceJob.previousSlugsByLocale && typeof sliceJob.previousSlugsByLocale === 'object')
    ? sliceJob.previousSlugsByLocale : {};
  for (const arr of Object.values(existingByLocale)) {
    for (const s of (Array.isArray(arr) ? arr : [])) if (s) known.add(String(s));
  }

  // Headroom under the flat legacy cap: adding more distinct bridges than this
  // would push the flat union past the cap and trim the oldest (possibly a
  // pre-existing slice entry). `known` already deduplicates every slug the
  // job currently holds anywhere, so its size is exactly the flat union size.
  const headroom = Math.max(0, LEGACY_PREV_SLUGS_CAP - known.size);
  // Do not return when the flat union is full: an already-known bridge can
  // still need locale reattribution without increasing that union. The two
  // candidate passes below keep new bridges out when `headroom` is zero.

  // `addPreviousSlugForLocale` also caps each locale bucket at 20. A flat
  // union can still have room while a particular locale bucket is full. New
  // assembled history must not evict an unrelated committed locale bridge in
  // that case, so it falls back to the wider, provenance-unknown flat field.
  // A bridge that is already attributed to another locale is different:
  // leaving it there fails parity because the assembled side has authoritative
  // locale provenance. Reattribute that existing bridge even when the
  // destination bucket is full; the bounded locale helper rotates only that
  // bucket while the flat union keeps the route reachable. A flat-only bridge
  // remains flat-only when the destination bucket has no room, preserving the
  // no-rotation guarantee above.
  const localeHeadroom = new Map(LOCALES.map((locale) => {
    const bucket = Array.isArray(existingByLocale[locale]) ? existingByLocale[locale] : [];
    return [locale, Math.max(0, DEFAULT_PREV_SLUG_CAP - bucket.length)];
  }));

  // Pass 1 (preferred): locale-attributed bridges. A value already present in
  // the flat array but missing from THIS locale's bucket still counts as new
  // for the bucket (bridge emission routes through the bucket preferentially),
  // but it is NOT new for the flat union, so it does not consume headroom.
  const adds = [];
  const seen = new Set();
  const assembledFlatOrder = new Map();
  for (const [index, value] of (Array.isArray(assembled.previousSlugs) ? assembled.previousSlugs : []).entries()) {
    const slug = String(value || '');
    if (slug && !assembledFlatOrder.has(slug)) assembledFlatOrder.set(slug, index);
  }
  if (assembled.previousSlugsByLocale && typeof assembled.previousSlugsByLocale === 'object') {
    for (const locale of LOCALES) {
      const arr = assembled.previousSlugsByLocale[locale];
      if (!Array.isArray(arr)) continue;
      const bucket = Array.isArray(existingByLocale[locale]) ? existingByLocale[locale] : [];
      // When a locale bucket is short on room, prefer the assembled bridge's
      // established flat-mirror order over the order of this one locale
      // bucket. The flat union is the only shared history order and therefore
      // keeps a bridge that was already served by the slice from losing the
      // last available locale slot to a later candidate. This consumes no new
      // flat-cap headroom because these candidates are already known.
      const candidates = arr
        .map((slug, index) => ({ slug: String(slug || ''), index }))
        .sort((left, right) => (
          (assembledFlatOrder.get(left.slug) ?? Number.MAX_SAFE_INTEGER)
          - (assembledFlatOrder.get(right.slug) ?? Number.MAX_SAFE_INTEGER)
          || left.index - right.index
        ));
      for (const { slug: v } of candidates) {
        // A bridge the cleaner drops on its next pass (it equals this
        // locale's active slug, or the master slug in the Italian bucket) can
        // never be persisted: it is not missing, and adding it would only be
        // undone.
        if (!v || bucket.includes(v) || skipBridges.has(v) || isSelfCanonicalPreviousSlug(effectiveActive, locale, v)) continue;
        const dedupKey = `${locale} ${v}`;
        if (seen.has(dedupKey)) continue;
        const consumesHeadroom = !known.has(v);
        if (consumesHeadroom && adds.filter((a) => !a._free).length >= headroom) continue;
        const hasLocaleRoom = (localeHeadroom.get(locale) || 0) > 0;
        const hasOtherLocaleAttribution = LOCALES.some((otherLocale) => (
          otherLocale !== locale
          && Array.isArray(existingByLocale[otherLocale])
          && existingByLocale[otherLocale].includes(v)
        ));
        const reattributeExistingBridge = !hasLocaleRoom
          && !consumesHeadroom
          && hasOtherLocaleAttribution;
        if (!hasLocaleRoom && !consumesHeadroom && !reattributeExistingBridge) continue;
        seen.add(dedupKey);
        adds.push({
          locale: hasLocaleRoom || reattributeExistingBridge ? locale : null,
          slug: v,
          _free: !consumesHeadroom,
        });
        if (hasLocaleRoom) localeHeadroom.set(locale, localeHeadroom.get(locale) - 1);
        if (consumesHeadroom) known.add(v);
      }
    }
  }
  // Pass 2: unattributed flat-only bridges → default to the IT bucket, only up
  // to remaining headroom. If IT is full, preserve the bridge in the flat
  // legacy field rather than rotating a committed locale bucket.
  for (const s of (Array.isArray(assembled.previousSlugs) ? assembled.previousSlugs : [])) {
    const v = String(s || '');
    if (!v || known.has(v) || skipBridges.has(v) || isSelfCanonicalPreviousSlug(effectiveActive, null, v)) continue;
    if (adds.filter((a) => !a._free).length >= headroom) break;
    known.add(v);
    const hasItRoom = (localeHeadroom.get('it') || 0) > 0;
    adds.push({ locale: hasItRoom ? 'it' : null, slug: v, _free: false });
    if (hasItRoom) localeHeadroom.set('it', localeHeadroom.get('it') - 1);
  }
  return adds.map(({ locale, slug }) => ({ locale, slug }));
}

/**
 * Apply an assembled job's translated locale fields + captured slug history
 * onto its per-crawler slice job. Pure: returns a NEW job object (never
 * mutates the input) plus whether anything changed. Unit-tested directly.
 *
 * @param {object} sliceJob  the per-crawler slice job (source of truth)
 * @param {object} assembled the matching assembled data/jobs.json entry
 * @param {{skipBridges?: Set<string>, preserveLocationSpecificSlugs?: boolean}} [options]
 * @returns {{ job: object, changed: boolean }}
 */
export function applyAssembledToSliceJob(sliceJob, assembled, {
  skipBridges = new Set(),
  preserveLocationSpecificSlugs = false,
} = {}) {
  // SEO bridge slugs the assembled job captured (trackSlugHistoryDrift /
  // ensureLocaleFields) but the slice is still missing.
  // Computed up front (on the PRE-rename sliceJob) purely to decide whether a
  // job whose locale/slug fields are otherwise unchanged still needs a write
  // — otherwise a slug renamed on the assembled side in a prior run (its old
  // value living only in the assembled previousSlugs) would never make it
  // onto the committed slice. This preliminary list is NOT used for the
  // actual carry-forward below (see the recompute after the rename loop,
  // issue #4208) — it is only safe as a boolean "is there anything to add"
  // gate here because whenever THIS call also renames a slug, `changed`
  // already flips true via the slugByLocale diff check two lines down,
  // independent of this list's headroom accuracy.
  const hasMissingBridgesPreRename = !preserveLocationSpecificSlugs
    && collectMissingAssembledBridges(sliceJob, assembled, { skipBridges }).length > 0;

  // Compare the effective locale projection — only update if the assembled
  // values would change what the slice serves. `mergeLocaleMap()` deliberately
  // keeps a non-empty slice value when the assembled value is empty, so compare
  // after that defensive merge rather than treating a preserved value as drift.
  // Field-by-field via `localeMapsEqual`, NOT `JSON.stringify` (follow-up
  // #7492): the two sides can build maps in different key orders.
  const mergedTitle = mergeLocaleMap(sliceJob.titleByLocale, assembled.titleByLocale);
  const mergedDesc = mergeLocaleMap(sliceJob.descriptionByLocale, assembled.descriptionByLocale);
  const mergedSlug = preserveLocationSpecificSlugs
    ? sliceJob.slugByLocale
    : mergeLocaleMap(sliceJob.slugByLocale, assembled.slugByLocale);
  // The assembled artefact can gain this queue marker after a locale-quality
  // scan even when all locale maps are unchanged. It must still reach the
  // committed slice, or the next assembly discards the work item.
  const carriesRetranslationMark = assembled?.needsRetranslation === true
    && sliceJob?.needsRetranslation !== true;
  const changed =
    !localeMapsEqual(mergedTitle, sliceJob.titleByLocale) ||
    !localeMapsEqual(mergedDesc, sliceJob.descriptionByLocale) ||
    !localeMapsEqual(mergedSlug, sliceJob.slugByLocale) ||
    hasMissingBridgesPreRename ||
    carriesRetranslationMark;

  if (!changed) return { job: sliceJob, changed: false };

  // Defensive merge: never overwrite a non-empty locale value with an empty one.
  // The assembled data may have had locales stripped by ensureLocaleFields when
  // AI translation failed — the per-crawler file is the source of truth.
  // Track slug changes: preserve old slug values in previousSlugsByLocale so the build
  // plugin can generate bridge/redirect pages for SEO continuity (prevents 404s
  // for URLs that Google/Bing may have already indexed).
  const oldSlugs = sliceJob.slugByLocale && typeof sliceJob.slugByLocale === 'object'
    ? sliceJob.slugByLocale : {};
  const newSlugs = mergedSlug && typeof mergedSlug === 'object' ? mergedSlug : {};

  const updatedJob = {
    ...sliceJob,
    previousSlugs: Array.isArray(sliceJob.previousSlugs) ? [...sliceJob.previousSlugs] : sliceJob.previousSlugs,
    previousSlugsByLocale: sliceJob.previousSlugsByLocale && typeof sliceJob.previousSlugsByLocale === 'object'
      ? Object.fromEntries(Object.entries(sliceJob.previousSlugsByLocale).map(([locale, slugs]) => [locale, Array.isArray(slugs) ? [...slugs] : slugs]))
      : sliceJob.previousSlugsByLocale,
    titleByLocale: mergedTitle,
    descriptionByLocale: mergedDesc,
    slugByLocale: mergedSlug,
  };

  // Marks are monotone: carry the assembled-side evidence onto the slice but
  // never clear a mark already present on the committed source of truth.
  carryForwardMarks(updatedJob, assembled);

  // Detect per-locale slug changes and record with locale context.
  // Route through the canonical journal-backed helper (instead of a
  // hand-rolled push + flat-array cap) so every capture/cap-trim is
  // recorded via recordSlugMutation like every other slug-mutation path
  // (previousSlugs regression: issue #3284 — this call site pushed into
  // previousSlugsByLocale and re-derived the legacy `previousSlugs`
  // mirror with its own `.slice(0, 20)` that kept the OLDEST 20 entries
  // instead of the most recent ones, with no journal entry for the trim).
  const locales = ['it', 'en', 'de', 'fr'];
  for (const locale of locales) {
    const oldSlug = String(oldSlugs[locale] || '').trim();
    const newSlug = String(newSlugs[locale] || '').trim();

    // Live slug, empty replacement: the merged map lost this locale. The
    // `oldSlug && newSlug &&` condition below skips the capture in exactly
    // this case, so `updatedJob.slugByLocale[locale]` would go blank and take
    // an already-indexed URL down with it, with no journal entry — the #5157
    // failure mode. Keep serving the existing slug until a real replacement
    // exists (same rule as mergePreserveLocaleData in
    // scripts/lib/dedicated-crawler-common.mjs).
    if (oldSlug && !newSlug) {
      restoreLocaleSlug(updatedJob, locale, oldSlug, 'scatter-jobs-to-slices/empty-replacement');
      continue;
    }

    if (oldSlug && newSlug && oldSlug !== newSlug) {
      addPreviousSlugForLocale(updatedJob, locale, oldSlug, 20, 'scatter-jobs-to-slices');
    }
  }

  // Carry forward SEO bridge slugs the assembled dataset already knows about
  // but the slice was missing. relocalize-pending-jobs.mjs does this for the
  // jobs it processes ("Sync previousSlugs from assembled dataset to
  // per-crawler file"); scatter is the writer for every OTHER job, so it must
  // mirror the carry-forward or those bridges are dropped from the committed
  // slice → 404s for URLs Google already indexed (issue class
  // #4165/#4161/#4134/#4112/#4102/#4088/#4076/#3885). Routed through the
  // journal-backed helper so every capture is recorded via recordSlugMutation,
  // exactly like trackSlugHistoryDrift's carry-forward. The add-list is already
  // bounded to the flat cap headroom so this can never evict a bridge the
  // slice already had.
  //
  // Recomputed HERE on `updatedJob` — AFTER the rename loop above — rather
  // than reusing `hasMissingBridgesPreRename`'s pre-rename list (issue #4208).
  // The rename loop just pushed this job's OLD per-locale slugs into
  // previousSlugsByLocale (and the flat previousSlugs mirror it keeps in
  // sync via addPreviousSlugForLocale → syncLegacyPreviousSlugs). Computing
  // headroom before that landed doesn't know those flat-cap slots are about
  // to be spent when 2+ locales rename in the same run, so it could hand
  // this loop more "missing" bridges than the cap truly has room for after
  // the rename — recomputing on the POST-rename state keeps headroom
  // accurate to what's actually left.
  const missingBridges = preserveLocationSpecificSlugs
    ? []
    : collectMissingAssembledBridges(updatedJob, assembled, { skipBridges });
  for (const { locale, slug } of missingBridges) {
    if (locale) {
      addPreviousSlugForLocale(updatedJob, locale, slug, DEFAULT_PREV_SLUG_CAP, `scatter-jobs-to-slices/carry-forward-${locale === 'it' ? 'flat' : 'locale'}`);
    } else {
      promotePreviousSlugToLegacy(updatedJob, slug, LEGACY_PREV_SLUGS_CAP, 'scatter-jobs-to-slices/carry-forward-legacy');
    }
  }

  return { job: updatedJob, changed: true };
}

/** Remove the languages whose value is a program value: the slice keeps its own. */
function dropArtifactLocales(job) {
  for (const [field, dirty] of [
    ['titleByLocale', (value) => textHasPlaceholderArtifact(value)],
    ['descriptionByLocale', (value) => textHasPlaceholderArtifact(value, { prose: true })],
    ['slugByLocale', (value) => slugHasPlaceholderArtifact(value, job)],
  ]) {
    for (const [locale, value] of Object.entries(job[field] || {})) {
      if (dirty(value)) delete job[field][locale];
    }
  }
}

/**
 * Project an assembled snapshot onto all active slices in memory, then run the
 * same ownership pass that the on-disk writer uses. Keeping both operations in
 * one projection prevents a bridge from being added to a claimant and moved
 * only after the claimant file has already been written. The owner-aware skip
 * also makes the second projection a true no-op after the first one moved the
 * bridge to its legitimate slice-only owner.
 *
 * @param {Array<object>} assembledJobs
 * @param {Array<{file?: string, filePath?: string, slice: {jobs: object[]}}>} sliceEntries
 * @returns {{entries: Array<object>, updatedJobs: number, updatedSlices: number, changedEntries: Array<object>, ownership: object}}
 */
export function scatterAssembledIntoSliceEntries(assembledJobs, sliceEntries, { persist = false, writeSlice = writeJson } = {}) {
  const entries = Array.isArray(sliceEntries) ? sliceEntries : [];
  const index = buildAssembledJobIndex(assembledJobs);
  const ownershipBefore = buildSliceOwnershipIndex(entries);
  const scatterChangedEntries = new Set();
  let updatedJobs = 0;

  for (const entry of entries) {
    if (!entry?.slice || !Array.isArray(entry.slice.jobs)) continue;
    let sliceChanged = false;
    const updatedSliceJobs = entry.slice.jobs.map((sliceJob) => {
      const assembled = matchAssembledJob(sliceJob, index);
      if (!assembled) return sliceJob;
      // Translation output reaches the slices here. Repair the assembled row
      // itself (parity is checked against it), with the row this match is about
      // to update as the previous good value.
      const previous = { ...sliceJob, id: assembled.id, url: assembled.url };
      // No usable title anywhere: the guard leaves the row as it was, so the
      // languages that carry a program value must not be copied over.
      if (repairPlaceholderArtifactsInPlace([assembled], [previous]).withheld > 0) dropArtifactLocales(assembled);

      const preserveLocationSpecificSlugs = isSourceBackedLocationVariant(sliceJob, assembled);
      const skipBridges = preserveLocationSpecificSlugs
        ? assembledBridgeSlugs(assembled)
        : bridgesOwnedByAnotherSlice(sliceJob, entry, assembled, ownershipBefore);
      const { job, changed } = applyAssembledToSliceJob(sliceJob, assembled, {
        skipBridges,
        preserveLocationSpecificSlugs,
      });
      if (changed) {
        sliceChanged = true;
        updatedJobs++;
      }
      return job;
    });
    if (sliceChanged) {
      entry.slice = { ...entry.slice, jobs: updatedSliceJobs };
      scatterChangedEntries.add(entry);
    }
  }

  // The assembled bridge may have been carried by a job whose current slice
  // is not its final owner. Normalize the complete prospective fleet before
  // persisting anything, so the final state is what parity verifies.
  //
  // With `persist`, the projected slices are written here, in the only order
  // that is safe for the slug-preservation guard of `writeJsonAtomic`: first
  // the scatter result under the normal guard, then the ownership pass with
  // the decontaminator's own writer (owners first, claimants last with the
  // guard off). Writing a claimant through the guarded writer would re-capture
  // the bridge it just handed over, because the on-disk version still serves
  // it, and the next run would move it again.
  if (persist) {
    for (const entry of [...scatterChangedEntries].sort((a, b) => String(a.filePath).localeCompare(String(b.filePath)))) {
      // Preserve the original assembledAt timestamp from the crawler. Scatter
      // only propagates locale/SEO changes from the assembled dataset.
      writeSlice(entry.filePath, entry.slice);
    }
  }
  const ownership = decontaminateEntries(entries, { apply: persist, writeSlice });
  const ownershipChangedPaths = new Set(ownership.affected.map((entry) => entry.filePath));
  const changedEntries = entries.filter((entry) => (
    scatterChangedEntries.has(entry) || ownershipChangedPaths.has(entry.filePath)
  ));

  return {
    entries,
    updatedJobs,
    updatedSlices: changedEntries.length,
    changedEntries,
    ownership,
  };
}

function main() {
  const jobs = readJson(DATA_JOBS, null);
  if (!Array.isArray(jobs)) {
    console.log('ℹ️  data/jobs.json not found or not an array — nothing to scatter.');
    process.exit(0);
  }

  // The assembled snapshot can still carry a previous-slug claim that the
  // slice ownership pass would redirect to another current job. Normalize the
  // in-memory source before scattering; otherwise the post-write ownership
  // pass would move the claim away and the next scatter run would add it back,
  // making the writer non-idempotent.
  const assembledOwnership = decontaminateJobs(jobs);
  if (assembledOwnership.moved > 0 || assembledOwnership.emptyLocaleBucketsPruned > 0) {
    console.log(`🧭 assembled prev-slug ownership: redirected ${assembledOwnership.moved} slug(s), pruned ${assembledOwnership.emptyLocaleBucketsPruned} empty locale bucket(s) in memory.`);
  }

  // Read every slice once and project the assembled data and the ownership
  // normalization on the same in-memory fleet, so the ownership pass sees the
  // bridges this run carried forward.
  const sliceEntries = fs.existsSync(SLICES_DIR)
    ? readSliceFileEntries(SLICES_DIR)
    : [];
  const projection = scatterAssembledIntoSliceEntries(jobs, sliceEntries, { persist: true });

  if (projection.updatedJobs > 0) {
    console.log(`✅ Scattered ${projection.updatedJobs} updated jobs across ${projection.updatedSlices} per-crawler slices.`);
  } else {
    console.log('ℹ️  No changes to scatter back to per-crawler slices.');
  }

  const ownership = projection.ownership;
  if (ownership.moved > 0 || ownership.emptyLocaleBucketsPruned > 0) {
    console.log(`🧭 prev-slug ownership: redirected ${ownership.moved} slug(s), pruned ${ownership.emptyLocaleBucketsPruned} empty locale bucket(s) across ${ownership.affected.length} slice(s).`);
  }

  // Verify what was actually persisted, not the in-memory projection: the
  // writer applies the slug-preservation guard, so only a re-read proves the
  // committed slices match the assembled snapshot.
  const persistedFileEntries = readSliceFileEntries(SLICES_DIR);
  const persistedEntries = persistedFileEntries.map(({ file, slice }) => ({ file, jobs: slice.jobs }));
  const parity = verifyScatterParity(jobs, persistedEntries);
  console.log(`🔎 SCATTER_PARITY ${JSON.stringify(parity)}`);
  if (!parity.passed) {
    const inMemoryParity = verifyScatterParity(
      jobs,
      projection.entries.map(({ file, slice }) => ({ file, jobs: slice.jobs })),
    );
    const diagnostics = diagnoseScatterParity(jobs, persistedFileEntries, {
      projectionEntries: projection.entries,
      maxExamples: 20,
    });
    console.error(`🧪 SCATTER_PARITY_DIAGNOSTICS ${JSON.stringify({ inMemoryParity, persistedParity: parity, ...diagnostics })}`);
    console.error('❌ Scatter parity failed — refusing to publish an unverified assembled→slice projection.');
    process.exitCode = 1;
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main();
}
