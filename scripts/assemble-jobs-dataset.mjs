#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { hasPostingDateProvenance, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import { usesAmbientCloudCredentials } from './lib/cloud-run-credentials.mjs';
import {
  cachedRegisteredCompanyAddress,
  readJobpostingAddressCache,
} from './lib/jobposting-address-cache.mjs';
import {
  resolveActiveJobPostingDeadline,
  resolveJobPostingStreetAddress,
} from './lib/jobposting-field-enrichment.mjs';
/**
 * scripts/assemble-jobs-dataset.mjs
 *
 * Assembles the global jobs artifacts from per-crawler slice files.
 *
 * Source directories (written by each migrated crawler):
 *   data/jobs/by-crawler/<key>.json
 *     → { crawlerKey, assembledAt, jobs: [...] }
 *   data/jobs-crawler-summaries/by-crawler/<key>.json
 *     → summary entry ({ key, label, generatedAt, total, ... })
 *
 * Assembled outputs (consumed by runtime/build — unchanged interface):
 *   data/jobs.json
 *   public/data/jobs.json
 *   data/jobs-crawler-summaries.json
 * This module is a crawler-contract source input; changes trigger reattestation.
 *
 * Merge rules:
 *   1. Stable identity: url → id/externalId → slug → title+company+location fallback.
 *   2. When the same identity appears in multiple slices, the slice with the
 *      newest `assembledAt` timestamp wins (last-write wins).
 *   3. Final sort: descending postedDate, then ascending stable identity for ties.
 *
 * Usage:
 *   node scripts/assemble-jobs-dataset.mjs                 # assemble only
 *   node scripts/assemble-jobs-dataset.mjs --stats         # assemble + regenerate stats
 *   node scripts/assemble-jobs-dataset.mjs --no-summaries  # assemble, skip jobs-crawler-summaries.json
 *   node scripts/assemble-jobs-dataset.mjs --active-only --no-summaries
 *                                                            # active jobs only
 *   node scripts/assemble-jobs-dataset.mjs --projection-only  # derived active dataset; source slices read-only
 *
 * Module API (for crawlers):
 *   writeJobsCrawlerSlice(crawlerKey, jobs)    → write data/jobs/by-crawler/<key>.json
 *   writeSummaryCrawlerSlice(summaryEntry)     → write data/jobs-crawler-summaries/by-crawler/<key>.json
 *   assembleJobsDataset({ withStats?, withSummaries?, withExpired?, projectionOnly? })
 *                                                            → run assembly
 */

import { publicJobSlugHistory } from './lib/offensive-term-guard.mjs';
import { repairJobTranslationSemanticsInPlace } from './lib/job-title-semantic-repair.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listSliceFilePaths } from './lib/crawler-slice-files.mjs';
import { normalizeAbortKind, normalizeFetchOutcome } from './lib/crawler-fetch-outcome.mjs';
import { normalizeCrawlerFetchReceipt } from './lib/crawler-fetch-receipt.mjs';
import { normalizeCrawlerFailureDiagnostic } from './lib/crawler-failure-diagnostic.mjs';
export { normalizeCrawlerFailureDiagnostic } from './lib/crawler-failure-diagnostic.mjs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { GH_EXEC_MAX_BUFFER } from './lib/gh-exec-buffer.mjs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  createEmptyCrawlerSummaryStore,
  readCrawlerSummaryStore,
  writeCrawlerSummaryStore,
} from './lib/crawler-summary-store.mjs';
import {
  archiveRecordSourceIdentities,
  buildAssembledJobIdentity,
  buildStableJobIdentity,
  hasPublishedRouteIdentity,
  stablePostingIdentities,
} from './lib/job-identity.mjs';
import { createAssemblerDedupIdentity } from './lib/assembler-dedup-identity.mjs';
import { applyAnnualRecurringJobRoutes, slugsNamedByOtherSlices } from './lib/annual-recurring-job-routes.mjs';
import { deduplicateAssembledJobsBySlug } from './lib/assemble-job-slug-dedup.mjs';
import {
  applyDeclaredBrandRelabel,
  refreshDeclaredBrandSlugs,
  declaredBrandLabels,
  BRAND_RELABELLED_CRAWLER_KEYS,
} from './lib/crawler-brand-relabel.mjs';
import { dedupeByIdentityPreservingMarks, mergeBaselinePublicationEvidence } from './lib/job-mark-persistence.mjs';
import { supersedeCrawledByPublisher } from './lib/publisher-supersede.mjs';
import { hardenJobsWithStructuredSalary } from './lib/structured-salary.mjs';
import { normalizeDescriptionBullets, cleanCrawlerArtifacts, restoreExistingSlugIdentity } from './lib/crawler-template.mjs';
import { reconcileDuplicateIdJobs } from './reconcile-duplicate-stable-id-jobs.mjs';
import { repairJobMojibakeInPlace } from './lib/repair-mojibake.mjs';
import { computeCrawlerQualityAggregate, computeJobQualityScore, buildStableId, cleanPreviousSlugsPerLocale, isLocationExplicitlyForeign, healTruncatedStLocalities, addPreviousSlugForLocale, captureLostSlugs, DEFAULT_PREV_SLUG_CAP, stableSlugHash, appendSlugDisambiguator, isLikelyJobDetailUrl, isSelfCanonicalPreviousSlug, getPreviousSlugsForLocale, restoreFlatOnlyRoute, LOCALES, repairOffensiveJobsInPlace, repairOffensiveJobLocales, buildLocaleSlugClaims, getOffensiveRepairStats, resetOffensiveRepairStats, formatOffensiveRepairLog, repairPlaceholderArtifactsInPlace } from './lib/dedicated-crawler-common.mjs';
import { cantonsNamedByLocationLabel, inferAnyCanton, isAreaLocationLabel, isKnownSwissCity, isCantonOnlyLabel, isKnownSwissLocationFieldToken, isKnownSwissMunicipalityInCanton, locationFieldHasSwissSignal, normalizeSwissTargetLocationText, placeInTitle, swissCityFromLocationField, swissCityOfCantonInLocationField, rescueSwissCityFromText, structuredExonymTown, isTargetCanton, TARGET_CANTONS } from './lib/target-swiss-locations.mjs';
import { crawlerCantonIsRuledOut, inferCantonFromJobEvidence, jobAdText, settledHomonymCanton } from './lib/canton-evidence.mjs';
import { createCrawlerLocationRecordIndex } from './lib/crawler-location-record-index.mjs';
import { cantonNamedByLocation } from './lib/job-location-display.mjs';
import { getCantonDisplayName, markLocationDerivedFromVacancyText } from './lib/crawler-location-config.mjs';
import { filterFixtureJobs } from './lib/fixture-data-filter.mjs';
import { splitSwissLocalitySentences } from './lib/swiss-locality-sentence-split.mjs';
import { commitInChunks } from './lib/firestore-batch.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import {
  ambiguousGhostArchiveEntries,
  ghostArchiveNamesPosting,
  ghostReconciliationEntryIdentity,
  isSafeSourceGeographyPruneJobs,
  writeHousekeepingProofFile,
} from './lib/crawler-slice-integrity.mjs';
import { readOrphanEnriched } from './lib/orphan-enriched-store.mjs';
import { resolveJobDiffKey } from './lib/job-match-key.mjs';
import { validateJobUrls } from './lib/validate-job-url.mjs';
import { absoluteJobUrl } from './lib/job-url-host.mjs';
import {
  archiveFilteredJobsToSlices,
  archiveRemovedJobsToSlice,
  carryReplacedExpiredEntry,
  writeSliceWithArchiveProjection,
  collapseDuplicateRouteEntries,
  normalizeExpiredAtEntries,
  createActiveRouteOwnersIndex,
  repairExpiredRoutesAgainstActive,
  localeRouteKeys,
} from './lib/expired-jobs-archive.mjs';
import { carryForwardFirstSeenAt } from './lib/first-seen-history.mjs';
import { loadSourceHostOwnership, dropForeignOwnedVacancies } from './lib/crawler-source-hosts.mjs';
import { compareExpiredAt } from './lib/compare-expired-at.mjs';
import { createPostingProof, holdsEveryRoute, mergeGhostRoutes, postingMetadataKey } from './lib/ghost-route-transfer.mjs';
import { jobDetailOwnershipRouteClaimsFor } from './lib/published-slug-stability.mjs';
import { validateJyskRequisitionHandoffs } from './lib/jysk-requisition-reconciliation.mjs';
import { sameStableIdAndExactOwnPostingUrl } from './lib/single-posting-identity.mjs';
import { detailDropSummaryFields } from './lib/crawler-detail-drop.mjs';
import { stampCodeCommit } from './lib/checkout-code-commit.mjs';
import { readJsonFile } from './lib/read-large-json.mjs';
import { hasExpiredPersonalJobContactPolicy, repairExpiredPersonalJobContacts } from './lib/strip-contact-pii.mjs';
import { expiredSliceKeyOf, readExpiredSliceRows, rebalanceOversizeExpiredSlices } from './lib/expired-slice-store.mjs';
import { createExpiredDescriptionSpill, withoutDescriptions } from './lib/expired-description-spill.mjs';
import { filterRetiredJobPostings, isRetiredJobPosting } from './lib/retired-job-postings.mjs';
import { startHeapPhase } from './lib/heap-phase-monitor.mjs';
import { hydrateWorkdayCooldown, workdayCooldownSummaryField } from './lib/workday-rate-limit-cooldown.mjs';
import { alignSummaryWithPublishedSlice, publishedSliceFor, recordPublishedSlice } from './lib/crawler-summary-partition.mjs';
import { decontaminateEntries, decontaminateJobs, readFleetForSingleOwner } from './decontaminate-prev-slugs.mjs';
import { collapseRepeatedRole, extractNarrativeJobTitle, stripTitleMarkup } from './lib/job-title-normalization.mjs';
import { titleRepairSourceLang, titleRepairSourceTitle } from './lib/untranslated-title-repair.mjs';
import { migrateLegacyCantonPins } from './lib/job-canton-pin-migration.mjs';
import {
  applyTranslationHold,
  formatTranslationHoldSummary,
  canPublishIgnoringTranslationHold,
  includeTranslationHeldFromEnv,
  isEmployerAttributionHeld,
  partitionHeldFromPublication,
  summarizeTranslationHold,
} from './lib/translation-publication-hold.mjs';
import { countPopulationSlots } from './lib/job-locale-population.mjs';
import {
  dropSpuriousRetranslationFlags,
  getRetranslationBaseline,
  recordRetranslationBaseline,
} from './lib/crawler-retranslation-baseline.mjs';
import { previousRunSliceJobs, recordPreviousRunSlice } from './lib/crawler-previous-run-slice.mjs';
import { isIncomplete } from './lib/translation-incomplete.mjs';
import {
  doubleNamedLocality,
  officialPostalCodeForLocation,
  resolveSwissPostalCodePlace,
} from './lib/swiss-locality-directory.mjs';
import { startPipelinePhase } from './lib/pipeline-phase-timing.mjs';
import { stampWriterObservedCrawledAt } from './lib/job-observation-heartbeat.mjs';
import {
  buildSpontaneousHousekeepingProof,
  divertSpontaneousJobs,
  flushSpontaneousChannels,
  spontaneousChannelsDir,
} from './lib/spontaneous-channels.mjs';
import { reexecWithLargerHeap } from './lib/cli-heap-reexec.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export { inferCantonFromJobEvidence };

const SOURCE_BACKED_IPERSONAL_PARSERS = new Set([
  'med-ipersonal:iPersonal AG Dedicated Parser',
  'ipersonal:MediPersonal Dedicated Parser',
]);

/**
 * Return only the structured canton already verified by the iPersonal source
 * resolver. This is intentionally not inferred from `location`: the generic
 * BFS path below remains responsible for every other crawler.
 *
 * @param {Record<string, any>} job
 * @returns {string}
 */
export function resolveSourceBackedIpersonalCanton(job = {}) {
  const identity = `${String(job?.companyKey || '').trim()}:${String(job?.source || '').trim()}`;
  if (!SOURCE_BACKED_IPERSONAL_PARSERS.has(identity)) return '';
  const region = String(job?.addressRegion || '').trim().toUpperCase().replace(/^CH-/, '');
  return isTargetCanton(region) ? region : '';
}

/**
 * Preserve the assembled canton when the raw source identity is ambiguous
 * or its matched record has no canton.
 * Conflicting source rows cannot nominate one crawler stamp safely, but the
 * assembled row still carries the best per-record fallback for downstream
 * locality inference.
 *
 * @param {{sourceLookup?: {status?: string, record?: {canton?: string}|null}, jobCanton?: string, sourceBackedCanton?: string}} input
 * @returns {string}
 */
export function resolveCrawlerCantonForAssembly({
  sourceLookup = {},
  jobCanton = '',
  sourceBackedCanton = '',
} = {}) {
  const sourceRecord = sourceLookup?.status === 'found' ? sourceLookup.record : null;
  if (sourceBackedCanton) return sourceBackedCanton;
  if (sourceLookup?.status === 'ambiguous') return jobCanton || '';
  return sourceRecord?.canton || jobCanton || '';
}

function isHttpsJobUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Restore the minimum trusted handoff when a crawler omitted applyUrl.
 *
 * The canonical job URL is allowed as a handoff only when the URL classifier
 * proves that it is a job-detail page. Listing/search pages are deliberately
 * excluded: a syntactically valid HTTPS URL is not evidence of an individual
 * vacancy or an application destination. If a source supplied a mailto CTA,
 * keep its address as provenance while publishing the HTTPS detail page so
 * the L3 validator can distinguish a navigable handoff from a broken href.
 *
 * @param {object} job job being normalized in place
 * @returns {boolean} whether applyUrl was repaired
 */
function backfillApplyUrlFromDetail(job) {
  if (!job || typeof job !== 'object') return false;

  const absoluteUrl = absoluteJobUrl(job.url);
  if (absoluteUrl && absoluteUrl !== job.url && isHttpsJobUrl(absoluteUrl)) {
    job.url = absoluteUrl;
  }
  if (isHttpsJobUrl(job.applyUrl)) return false;
  if (!isHttpsJobUrl(job.url) || !isLikelyJobDetailUrl(job.url)) return false;

  const rawApplyUrl = String(job.applyUrl || '').trim();
  if (/^mailto:/i.test(rawApplyUrl)) {
    const email = rawApplyUrl.slice('mailto:'.length).split('?')[0].trim();
    if (email && !job.applicationEmail && !job.contactEmail) {
      job.applicationEmail = email;
    }
  }
  job.applyUrl = job.url;
  return true;
}

function observationIdentityKeys(job) {
  const keys = [];
  const id = String(job?.id || '').trim();
  if (id) keys.push(`id:${id}`);
  const url = absoluteJobUrl(job?.url);
  if (isHttpsJobUrl(url)) keys.push(`url:${url}`);
  return keys;
}

/**
 * Refresh the liveness heartbeat only for records present in this successful
 * source observation. The persisted slice can also contain retained records
 * from a partial crawl, so stamping every row at write time would falsely
 * make unseen vacancies look live.
 *
 * @param {object[]} jobs persisted slice rows, mutated in place
 * @param {object[]} observedJobs rows returned by the current source fetch
 * @param {Date|string|number} observedAt time of the successful observation
 * @returns {number} number of persisted rows whose heartbeat was updated
 */
export function stampObservedCrawledAt(jobs, observedJobs, observedAt = new Date()) {
  if (!Array.isArray(jobs) || !Array.isArray(observedJobs) || observedJobs.length === 0) return 0;
  const observedDate = observedAt instanceof Date ? observedAt : new Date(observedAt);
  if (!Number.isFinite(observedDate.getTime())) {
    throw new TypeError('stampObservedCrawledAt: observedAt must be a valid date');
  }
  const timestamp = observedDate.toISOString();
  const observedKeys = new Set(observedJobs.flatMap(observationIdentityKeys));
  let refreshed = 0;
  for (const job of jobs) {
    if (!job || typeof job !== 'object' || !observationIdentityKeys(job).some((key) => observedKeys.has(key))) continue;
    if (job.crawledAt !== timestamp) {
      job.crawledAt = timestamp;
      refreshed++;
    }
  }
  return refreshed;
}

const EXPLICIT_SWISS_COUNTRY_LABELS = new Set([
  'ch', 'che', 'schweiz', 'suisse', 'svizzera', 'switzerland',
]);

function normalizeExplicitCountryEvidence(job) {
  let canonicalized = 0;
  let emptyRemoved = 0;
  for (const field of ['country', 'addressCountry']) {
    const value = job[field];
    if (value === null || (typeof value === 'string' && !value.trim())) {
      if (field in job) {
        delete job[field];
        emptyRemoved++;
      }
      continue;
    }
    if (typeof value !== 'string') continue;
    if (EXPLICIT_SWISS_COUNTRY_LABELS.has(value.trim().toLowerCase())) {
      if (value !== 'CH') canonicalized++;
      job[field] = 'CH';
    }
  }
  return { canonicalized, emptyRemoved };
}

/* ── Summary guard — ensures every crawler writes a summary on exit ──── */

let _summaryWritten = false;
let _summaryAbortKind = null;

/** Set the early-exit cause before `exitCrawlerOnError` calls process.exit(0). */
export function markCrawlerSummaryAbortKind(kind) {
  _summaryAbortKind = normalizeAbortKind(kind);
}

/**
 * Load the previous run's Workday rate-limit record (#20279) from this
 * crawler's own summary slice, so the client can skip a tenant still in
 * cooldown. Best-effort and fail-open: no file, no field or bad JSON means
 * no cooldown. The text pre-check keeps the common case free of a JSON parse.
 */
function hydrateWorkdayCooldownFromSummary(key) {
  try {
    const text = fs.readFileSync(path.join(SUMMARIES_SLICES_DIR, `${key}.json`), 'utf8');
    if (!text.includes('"workdayRateLimit"')) return;
    hydrateWorkdayCooldown(JSON.parse(text).workdayRateLimit);
  } catch { /* no previous summary: contact the tenant as usual */ }
}

/**
 * Register a process-exit guard that writes a minimal summary if the crawler
 * exits (via early return, process.exit, or uncaught error) before calling
 * writeSummaryCrawlerSlice().
 *
 * Call this once at the top of main() in each crawler script.
 *
 * @param {string} key   - Crawler key (same as COMPANY_KEY)
 * @param {string} label - Human-readable label (company name)
 * @param {{discovered?: number|null, parsed?: number|null, lastFetchOutcome?: string|null, abortKind?: string|null, fetchReceipt?: object|null, sourceBodyFailures?: object[], failureStage?: string|null, failureKind?: string|null, failureStatus?: number|null}|null} [counts] - Optional mutable
 *   counter the crawler updates as it discovers candidates (issue #5945):
 *   `counts.discovered` set right after the pre-filter fetch lets an early
 *   return (e.g. "0 Swiss jobs after filtering") report a non-zero
 *   `discovered` count, so `check-crawler-health.mjs` can tell "filtered"
 *   from "broken" without a human verifying the source live. Omit when the
 *   crawler hasn't been instrumented — behaviour is unchanged.
 */
export function registerCrawlerSummaryGuard(key, label, counts = null) {
  hydrateWorkdayCooldownFromSummary(key);
  process.on('exit', (code) => {
    if (_summaryWritten) return;
    try {
      const discovered =
        counts && Number.isFinite(counts.discovered) ? counts.discovered : null;
      // Post-parser count (#7707): an aborted run that had already parsed jobs
      // must not leave a slice that reads as a geographic filter-empty.
      const parsed = counts && Number.isFinite(counts.parsed) ? counts.parsed : null;
      const detailDropFields = detailDropSummaryFields(counts?.detailDrop);
      // Fetch verdict (#7897). The soft exit on a zero-job run is exactly the
      // slice whose cause matters most — a `selector_miss` reaches the monitor
      // only through here, because the pipeline returns before ever writing a
      // published summary. Dropping it on the guard path would instrument the
      // one case that never needed instrumenting.
      const lastFetchOutcome = normalizeFetchOutcome(counts ? counts.lastFetchOutcome : null);
      const abortKind =
        normalizeAbortKind(counts?.abortKind, lastFetchOutcome) ??
        _summaryAbortKind ??
        (code === 0 ? null : 'crash');
      const sourceBodyFailures = Array.isArray(counts?.sourceBodyFailures)
        ? counts.sourceBodyFailures.slice(0, 100)
        : [];
      const fetchReceipt = normalizeCrawlerFetchReceipt(counts?.fetchReceipt);
      writeSummaryCrawlerSlice({
        ...detailDropFields,
        key,
        label: label || key,
        generatedAt: new Date().toISOString(),
        total: 0,
        discovered,
        parsed,
        lastFetchOutcome,
        fetchReceipt,
        ...normalizeCrawlerFailureDiagnostic(counts),
        sourceBodyFailureCount: sourceBodyFailures.length,
        sourceBodyFailures,
        abortKind,
        written: 0,
        newCount: 0,
        updatedCount: 0,
        removedCount: 0,
        unchangedCount: 0,
        newJobs: [],
        updatedJobs: [],
        removedJobs: [],
        unchangedJobs: [],
        earlyExit: true,
        exitCode: code,
      });
    } catch { /* best-effort — process is exiting */ }

    // Also write GH Actions step summary
    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (summaryFile) {
      const status = code === 0 ? '⚠️ Uscita anticipata' : `❌ Errore (exit ${code})`;
      try {
        fs.appendFileSync(summaryFile,
          `\n## 📋 Riepilogo crawler — ${label || key}\n\n` +
          `${status} — nessun riepilogo dettagliato disponibile.\n`);
      } catch { /* non-blocking */ }
    }
  });
}

/**
 * Defensive sanitizer for the `location` / `addressLocality` field.
 *
 * Many per-crawler parsers extract the city by stripping the "Location"
 * label from a node's textContent — but when the source page inlines
 * "Location: Ticino, Switzerland.Availability to work…" mid-paragraph
 * (no newline), that strategy returns the entire paragraph tail as the
 * city. The corrupted value then leaks into the slug, the canton, and
 * the <title> tag downstream.
 *
 * Rules (mirror scripts/lib/alten-job-parser.mjs):
 *   1. Strip a leading "Location" label, optional `:` / `.`, and whitespace.
 *   2. Cut at the first sentence boundary (`;`, newline, or a sentence-ending
 *      `.`) — but NOT a period that belongs to a "St."/"Ste." abbreviation in
 *      a Swiss city name. Splitting on every `.` truncated "St. Moritz" →
 *      "St" / "St. Gallen" → "St", which then failed the Swiss-municipality
 *      whitelist below and silently dropped every job for those employers.
 *   3. Strip a leading `:` / whitespace left over from `Location:Ticino`.
 *   4. Trim.
 *   5. If the value still smells like prose (>60 char OR contains tell-tale
 *      body-content keywords), fall back to the job's OWN canton label.
 *
 * On (5) and on the empty/"undefined" guard the fallback used to be the literal
 * `'Ticino'` — written when by-crawler files really were Ticino-only. The funnel
 * now serves all 26 cantons, so that constant silently relabels a Nidwalden or
 * Bern posting as Ticino: `inferAnyCanton('Ticino')` then returns TI, the canton
 * field flips, the job is emitted under `/cerca-lavoro-ticino/`, ships
 * `addressRegion:"TI"` in its JobPosting (AGENTS.md Non-Negotiable #3) and
 * pollutes the single query that carries most of the organic traffic. Callers
 * therefore pass the job's own canton label (`cantonFallbackLocality`), and the
 * bare `'Ticino'` survives only where there is genuinely no canton on record.
 *
 * @param {unknown} rawValue
 * @param {string} [fallbackLocality='Ticino'] locality to use when the value
 *   carries no usable city — derive it from the job's canton, never hardcode.
 */
function sanitizeJobLocationField(rawValue, fallbackLocality = 'Ticino') {
  if (typeof rawValue !== 'string') return rawValue;
  const original = rawValue;
  const fallback = String(fallbackLocality || '').trim() || 'Ticino';
  // A detail parser that returns the literal string "undefined"/"null" (or an
  // empty/whitespace value) slips past every `|| fallback` (truthy) and would
  // become `addressLocality: "undefined"` → Google rejects the JobPosting
  // structured data → de-index (AGENTS.md non-negotiable #3). Issue #900.
  const trimmedOriginal = original.trim();
  if (trimmedOriginal === '' || /^(undefined|null)$/i.test(trimmedOriginal)) {
    return fallback;
  }
  let s = splitSwissLocalitySentences(
    original.replace(/^.*?Location\s*[:.]?\s*/i, ''),
  )[0]
    // Shared sentence-boundary cut that preserves "St."/"Ste." abbreviation
    // periods in Swiss city names and cuts at later prose punctuation.
    // Shared with alten-job-parser.mjs — see swiss-locality-sentence-split.mjs.
    .replace(/^[\s:]+/, '')
    // `Worblaufen & Homeoffice`: un suffisso di lavoro ibrido dopo la città non
    // è prosa. Senza toglierlo, la regola «home office» qui sotto buttava la
    // città vera e pubblicava il nome del cantone (issue 5253).
    .replace(/\s*[&+\/,]\s*home[\s-]?off(?:ice)?\.?\s*$/i, '')
    .trim();
  if (s.length > 60 || /\b(availability|offer you|requirements|inspektionen|home ?office|company address|posizione esclusivamente|ottima conoscenza|befristet)\b/i.test(s)) {
    return fallback;
  }
  return s === '' ? original : s;
}

/**
 * Locality label to use when a job's own location text is unusable.
 *
 * Returns the Italian display name of the job's canton ("NW" → "Nidvaldo"), so
 * the placeholder agrees with the canton the crawler recorded instead of
 * contradicting it. Falls back to `'Ticino'` only for a job with no canton at
 * all — there the funnel's primary canton is the historical default and the
 * canton fill/pin logic downstream is what decides the real section.
 *
 * @param {object} job
 * @returns {string}
 */
export function cantonFallbackLocality(job) {
  const code = String(job?.canton || '').toUpperCase().trim();
  if (!code) return 'Ticino';
  const label = getCantonDisplayName(code, 'it');
  return label && label !== code ? label : 'Ticino';
}

/**
 * Re-label a canton-ONLY locality that names a canton the job is not in.
 *
 * A locality like "Ticino" is not a municipality — it is the canton's own name
 * standing in for a city, produced by `safeLocationToken`'s default fallback,
 * by a publisher intake field, or by a parser that scraped the region label.
 * `isWeakCantonOnlyLabelOverride` (#4570) already stops such a label flipping
 * the job's `canton`, and `resolveCantonAgainstPin` stops a stale pin doing the
 * same — but the string itself survives into `addressLocality`, so a Solothurn
 * or Nidwalden posting still ships `jobLocation.address.addressLocality:
 * "Ticino"` in its JobPosting (AGENTS.md Non-Negotiable #3 — jobLocation must
 * be correct, in every locale) and reads as a Ticino job to anyone scanning the
 * card. 111 live records carried this shape.
 *
 * Rewrites the label to the job's OWN canton name; leaves real city names, and
 * labels that already agree with the job's canton, untouched.
 *
 * @param {string} value current locality string
 * @param {string} canton job's canton code
 * @returns {string} the value, or the job's canton label when the value names a
 *   different canton
 */
export function realignCantonOnlyLocality(value, canton) {
  const s = String(value ?? '').trim();
  const code = String(canton || '').toUpperCase().trim();
  if (!s || !code) return value;
  if (!isCantonOnlyLabel(s)) return value;
  // A real municipality of the job's OWN canton is never a placeholder.
  //
  // `isCantonOnlyLabel` answers `true` for a bare AMBIGUOUS municipality name:
  // each canton's alias list folds in representative city names to strengthen
  // fuzzy canton detection, and BFS stores a name shared by several cantons
  // only in disambiguated `<City> (XX)` form, so the bare spelling resolves to
  // whichever canton owns the alias. `inferAnyCanton('Buchs')` is therefore
  // `SG`, and on an AG job the two checks above both fell through and rewrote
  // the correct city into its canton's name — `Buchs` → `Argovia`. That is
  // precisely the shape this function exists to REMOVE from `addressLocality`
  // (AGENTS.md Non-Negotiable #3: jobLocation must be correct in every
  // locale), produced by the repair itself.
  //
  // Seven BFS municipalities carry this collision — Buchs (AG), Reinach (AG),
  // Rapperswil (BE), Kilchberg (BL), Buchs (ZH), Gossau (ZH), Wil (ZH) — and
  // swisslog's five Buchs AG postings shipped `addressLocality: "Argovia"`,
  // the single `locationMismatch` that holds that crawler CRITICAL in
  // audit-parser-quality.yml (the source detail page says `Buchs`).
  //
  // The BFS snapshot is the authority for canton membership, so ask it
  // directly instead of going through the alias-folded inference.
  if (isKnownSwissMunicipalityInCanton(s, code)) return value;
  if (inferAnyCanton(s) === code) return value;
  const label = getCantonDisplayName(code, 'it');
  return label && label !== code ? label : value;
}

/**
 * Repair a `company` value that is actually a slice of the job DESCRIPTION.
 *
 * The extraction bug that produced these was fixed upstream on 2026-07-27
 * (`looksLikeShortLabelValue` in scripts/lib/shared-jobs-crawler.mjs, #4810),
 * but records crawled before that keep the bad value forever: a job is only
 * rewritten when it is re-crawled, and `company` feeds the job page's
 * structured-data `hiringOrganization.name` (AGENTS.md Non-Negotiable #3) plus
 * the newsletter/job-alert context. This is the persist-time net that repairs
 * them and stops the same class returning through any of the ~80 other parsers.
 *
 * Deliberately LOOSER than `looksLikeShortLabelValue`: that one filters a
 * risky extraction branch and may safely reject a real name (another branch
 * then supplies it), whereas here a false positive would discard a genuine
 * employer. Verified against the live dataset: flags all 37 corrupted records
 * and none of "asana Spital AG (Menziken / Leuggern)",
 * "tl (Transports publics de la région lausannoise)" or
 * "KSML — Kantonaler Stellenmarkt für Lehrerinnen und Lehrer (Kanton Bern)".
 *
 * @param {string} rawValue
 * @param {string} [fallback] display name to use when the value is prose
 * @returns {string} the original value, or the fallback when it was prose
 */
export function sanitizeJobCompanyField(rawValue, fallback = '') {
  const s = String(rawValue ?? '').trim();
  if (!s) return fallback || s;
  // Control / bidi / zero-width characters never belong in an employer name.
  if (/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/.test(s)) return fallback || '';
  // Short values are names, however oddly cased ("tl", "asana Spital AG").
  if (s.length <= 60) return s;
  const startsMidSentence = /^[^\p{Lu}\p{N}]/u.test(s);
  const hasSentenceBreak = /[.;]\s+\p{Ll}/u.test(s);
  if (startsMidSentence || hasSentenceBreak) return fallback || '';
  return s;
}

/**
 * Strip a markdown wrapper or recover the title from the specific AI
 * translation narrative shape left by the translation pipeline:
 * `**Partner Comercial de Recursos Humanos**` → the title, and
 * `I need to ... **Translated title** ...` → the translated title.
 *
 * Deliberately the narrowest rule that fixes the observed defect, because
 * asterisks in a job title are usually REAL CONTENT and removing them
 * corrupts an employer's own wording:
 *
 *   - `Verkaufsberater:in ***delicatessa 40-60% (w/m/d)` — Globus brands its
 *     food hall `***delicatessa`. Verified on the employer's page, where it
 *     appears 12 times including `<title>` and `og:title`.
 *   - `Verkäufer*in`, `Mitarbeiter*in` — the German gender star, a single `*`
 *     that must never be touched.
 *   - `Un chargé ou une chargée de communication ***` — trailing source
 *     decoration, left alone: it is what the employer published.
 *
 * So the wrapper is stripped ONLY when the entire trimmed title opens with
 * `**`, closes with `**`, and carries no other asterisk in between — the one
 * shape that cannot be anything but markdown.
 */
export function sanitizeJobTitleField(rawValue) {
  const s = stripTitleMarkup(rawValue);
  const t = s.trim();
  const narrative = extractNarrativeJobTitle(t);
  if (narrative) return narrative;
  if (t.length < 5 || !t.startsWith('**') || !t.endsWith('**')) return s;
  const inner = t.slice(2, -2).trim();
  if (!inner || inner.includes('*')) return s;
  return inner;
}

/** Repair source-backed display semantics, then sanitize title formatting. */
function sanitizeJobDisplayFieldsInPlace(job) {
  let fixed = repairJobTranslationSemanticsInPlace(job);
  if (typeof job.title === 'string') {
    const cleaned = sanitizeJobTitleField(job.title);
    if (cleaned !== job.title) { job.title = cleaned; fixed++; }
  }
  if (job.titleByLocale && typeof job.titleByLocale === 'object') {
    const sourceLang = titleRepairSourceLang(job);
    const sourceTitle = titleRepairSourceTitle(job);
    for (const [loc, v] of Object.entries(job.titleByLocale)) {
      if (typeof v !== 'string') continue;
      const cleaned = loc === sourceLang
        ? sanitizeJobTitleField(v)
        : collapseRepeatedRole(sanitizeJobTitleField(v), sourceTitle);
      if (cleaned !== v) { job.titleByLocale[loc] = cleaned; fixed++; }
    }
  }
  return fixed;
}

/** "zurich-insurance-sede-ticino" → "Zurich Insurance Sede Ticino". */
function humanizeCompanyKey(key) {
  return String(key || '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Upstream normalization applied to every crawler slice BEFORE it is written
 * to disk (the single funnel `writeJobsCrawlerSlice`). This moves location
 * hardening to write-time so corrupted `location` strings never reach the
 * assemble-time Swiss-municipality whitelist — the biggest source of dropped
 * jobs. It also backfills SAFE, non-forged metadata defaults required by the
 * JobPosting structured-data contract.
 *
 * Idempotent and additive:
 *   - `location` / `addressLocality` run through `sanitizeJobLocationField`
 *     (same logic as the assemble-time safety net, so that net becomes a
 *     no-op for slices written after this change).
 *   - `addressLocality` is backfilled from the (sanitized) `location`.
 *   - `addressRegion` defaults to the canton code.
 *   - `url` is rewritten to its absolute form (`absoluteJobUrl`).
 *
 * Deliberately does NOT invent `postalCode` or `streetAddress`: forging an HQ
 * postal code is exactly what slipped foreign jobs past the whitelist (the
 * Swatch incident). Postal-code enrichment stays in the assembler, where it is
 * derived from a city table rather than guessed. Job `id` backfill likewise
 * stays in the assembler (`buildStableId`) to avoid a second, divergent id
 * formula.
 *
 * Also deliberately does NOT default `addressCountry` / `country` to 'CH'
 * when absent (#5384): an undeclared country and a declared-Swiss one are
 * different pieces of evidence. Exact, explicit Swiss labels are canonicalized
 * to `CH`, while blank values are removed as absent evidence; foreign values
 * are preserved. Stamping an undeclared country as Swiss would destroy that
 * distinction at rest — it is unrecoverable once the source listing expires
 * (see #5380, where 898 already-expired jobs could no longer be re-checked).
 * The "if undeclared, treat as CH" assumption belongs at the point of
 * consumption (`job.addressCountry || 'CH'`), where it is a local, reversible
 * read-time choice, not a persisted assertion.
 *
 * The `url` rewrite is the one place where the scheme normalization already
 * used to READ a row's host (`jobUrlHost`, #7721/#7758) is also WRITTEN down.
 * A scheme-less `url` that survives to disk is a broken apply CTA on the job
 * page — a bare `med-ipersonal.ch/jobs/1` in an `href` resolves relative to
 * frontaliereticino.ch — and a liveness probe that fails on the string's
 * shape instead of on the listing. Write-time is the right choke point for
 * the same reason `location` is: it is the single funnel every slice passes
 * through, so the consumers stay free of a per-caller repair. Unlike
 * `addressCountry` (#5384) this asserts nothing new about the row — the
 * authority is exactly the one the source wrote, only spelled absolutely.
 *
 * @param {object[]} jobs jobs about to be persisted in a slice (mutated in place)
 * @returns {{ locationFixed: number, localityBackfilled: number, regionDefaulted: number, sourceGeographyReconciled: number, urlNormalized: number, applyUrlBackfilled: number, countryEvidenceCanonicalized: number, emptyCountryEvidenceRemoved: number, streetAddressResolved: number, streetAddressToEnrich: number, validThroughResolved: number }}
 */
export function normalizeParsedJobsForSlice(jobs) {
  let locationFixed = 0;
  let companyFixed = 0;
  let localityBackfilled = 0;
  let regionDefaulted = 0;
  let sourceGeographyReconciled = 0;
  let urlNormalized = 0;
  let applyUrlBackfilled = 0;
  let countryEvidenceCanonicalized = 0;
  let emptyCountryEvidenceRemoved = 0;
  let streetAddressResolved = 0;
  let streetAddressToEnrich = 0;
  let validThroughResolved = 0;
  const addressCache = readJobpostingAddressCache();
  const enrichmentClock = new Date();
  for (const job of jobs) {
    if (!job || typeof job !== 'object') continue;

    const countryEvidence = normalizeExplicitCountryEvidence(job);
    countryEvidenceCanonicalized += countryEvidence.canonicalized;
    emptyCountryEvidenceRemoved += countryEvidence.emptyRemoved;

    if (typeof job.url === 'string' && job.url.trim()) {
      const absoluteUrl = absoluteJobUrl(job.url);
      if (absoluteUrl && absoluteUrl !== job.url) {
        job.url = absoluteUrl;
        urlNormalized++;
      }
    }

    if (backfillApplyUrlFromDetail(job)) applyUrlBackfilled++;

    const localityFallback = cantonFallbackLocality(job);

    if (typeof job.location === 'string') {
      const cleaned = realignCantonOnlyLocality(
        sanitizeJobLocationField(job.location, localityFallback),
        job.canton,
      );
      if (cleaned !== job.location) {
        job.location = cleaned;
        locationFixed++;
      }
    }

    if (isEmployerAttributionHeld(job)) {
      job.company = '';
    } else if (typeof job.company === 'string') {
      const cleanedCompany = sanitizeJobCompanyField(job.company, humanizeCompanyKey(job.companyKey));
      if (cleanedCompany !== job.company) {
        job.company = cleanedCompany;
        companyFixed++;
      }
    }

    sanitizeJobDisplayFieldsInPlace(job);
    // Guard on .trim(): an empty/whitespace addressLocality is `typeof string`
    // but carries no city, so it must fall through to the backfill branch
    // rather than persisting an empty locality (which propagates to
    // deriveCanton/deriveStreetAddress lookups that key on addressLocality).
    if (typeof job.addressLocality === 'string' && job.addressLocality.trim()) {
      const cleanedAddr = realignCantonOnlyLocality(
        sanitizeJobLocationField(job.addressLocality, localityFallback),
        job.canton,
      );
      if (cleanedAddr !== job.addressLocality) job.addressLocality = cleanedAddr;
    } else if (!String(job.addressLocality || '').trim() && typeof job.location === 'string' && job.location.trim()) {
      job.addressLocality = job.location;
      localityBackfilled++;
    }

    const sourceCanton = resolveSourceBackedIpersonalCanton(job);
    if (sourceCanton) {
      const changed = job.canton !== sourceCanton || job.addressRegion !== sourceCanton;
      job.canton = sourceCanton;
      job.addressRegion = sourceCanton;
      if (changed) sourceGeographyReconciled++;
    } else if (!job.addressRegion && job.canton) {
      job.addressRegion = String(job.canton).toUpperCase();
      regionDefaulted++;
    }

    if (!isEmployerAttributionHeld(job) && !job.companyRegisteredAddress) {
      const registered = cachedRegisteredCompanyAddress(job, addressCache);
      if (registered) job.companyRegisteredAddress = registered;
    }
    const resolvedStreet = resolveJobPostingStreetAddress(job, {
      addressLocality: job.addressLocality || job.city || job.location || localityFallback,
      addressRegion: job.addressRegion || job.canton,
      postalCode: job.postalCode,
    });
    if (resolvedStreet.streetAddress && resolvedStreet.streetAddress !== job.streetAddress) {
      job.streetAddress = resolvedStreet.streetAddress;
      streetAddressResolved++;
    }
    job.streetAddressSource = resolvedStreet.streetAddressSource;
    if (resolvedStreet.streetAddressSource === 'to-enrich') streetAddressToEnrich++;

    const deadline = resolveActiveJobPostingDeadline(job, enrichmentClock);
    if (deadline.validThrough) {
      if (deadline.validThrough !== job.validThrough || deadline.validThroughSource !== job.validThroughSource) {
        validThroughResolved++;
      }
      job.validThrough = deadline.validThrough;
      job.validThroughSource = deadline.validThroughSource;
    }
  }
  return {
    locationFixed,
    localityBackfilled,
    regionDefaulted,
    sourceGeographyReconciled,
    urlNormalized,
    applyUrlBackfilled,
    countryEvidenceCanonicalized,
    emptyCountryEvidenceRemoved,
    streetAddressResolved,
    streetAddressToEnrich,
    validThroughResolved,
  };
}

const assemblerDedupIdentity = createAssemblerDedupIdentity();

function assemblerIdentity(job = {}) {
  return buildAssembledJobIdentity(job);
}

/**
 * Cross-job per-locale slug collision guard.
 *
 * The IT base slug (`job.slug`) is the natural owner of its (canton, slug)
 * tuple across all locales. When another job's translated locale slug
 * (`slugByLocale.en/de/fr`) coincides with someone else's IT base in the
 * same canton, that route already belongs to the base-slug owner. Resolve the
 * collision immediately with this job's stable suffix. The colliding route
 * must NEVER be recorded in `previousSlugs`: a bridge would claim another
 * live job's canonical route and is cross-job history contamination (#6784).
 *
 * A slug collision is not reliable evidence that the translated title is
 * wrong. Common retail/clinical titles routinely collide across independent
 * postings, and deterministic translation regenerates the same value. Stable
 * disambiguation preserves the useful title while making the route unique on
 * the first pass, without a delete/retranslate/bridge cycle.
 *
 * Pure: mutates the passed jobs in-place AND returns a report. Exported so
 * the gate has a unit-testable surface independent of the assembler IO.
 *
 * @param {Array<object>} jobs jobs already deduped by IT base slug
 * @returns {{ count: number, details: string[] }}
 */
export function applyPerLocaleSlugCollisionGuard(jobs) {
  const baseSlugOwners = new Map();
  for (const job of jobs) {
    const baseSlug = String(job?.slug || '').trim();
    if (!baseSlug) continue;
    const canton = String(job?.canton || 'TI').toUpperCase();
    const key = `${canton}|${baseSlug}`;
    if (!baseSlugOwners.has(key)) baseSlugOwners.set(key, assemblerIdentity(job));
  }
  let count = 0;
  const details = [];
  for (const job of jobs) {
    if (!job?.slugByLocale || typeof job.slugByLocale !== 'object') continue;
    const myId = assemblerIdentity(job);
    const myBaseSlug = String(job.slug || '').trim();
    const canton = String(job.canton || 'TI').toUpperCase();
    for (const locale of ['en', 'de', 'fr']) {
      const slug = String(job.slugByLocale[locale] || '').trim();
      if (!slug || slug === myBaseSlug) continue;
      const owner = baseSlugOwners.get(`${canton}|${slug}`);
      if (!owner || owner === myId) continue;

      const disambiguator = stableSlugHash(job) || String(job.id || '').slice(-6) || 'dup';
      job.slugByLocale[locale] = appendSlugDisambiguator(slug, disambiguator);
      count++;
      if (details.length < 10) {
        details.push(`${canton}/${locale}/${slug}: ${myId} → owned by ${owner} (disambiguated)`);
      }
    }
  }
  return { count, details };
}
const ROOT = path.resolve(__dirname, '..');

const JOBS_SLICES_DIR = path.join(ROOT, 'data', 'jobs', 'by-crawler');
const EXPIRED_SLICES_DIR = path.join(ROOT, 'data', 'jobs', 'expired', 'by-crawler');
const SUMMARIES_SLICES_DIR = path.join(ROOT, 'data', 'jobs-crawler-summaries', 'by-crawler');

const DATA_JOBS = path.join(ROOT, 'data', 'jobs.json');
const PUBLIC_JOBS = path.join(ROOT, 'public', 'data', 'jobs.json');
const DATA_EXPIRED = path.join(ROOT, 'data', 'expired-jobs.json');
const PUBLIC_EXPIRED = path.join(ROOT, 'public', 'data', 'expired-jobs.json');
const DATA_META = path.join(ROOT, 'data', 'jobs-meta.json');
const DATA_SUMMARIES = path.join(ROOT, 'data', 'jobs-crawler-summaries.json');

/** Maximum number of expired jobs to keep across all crawlers. */
const EXPIRED_JOBS_CAP = 5000;

/* ── Content-addressable cache for assembled outputs ─────────────────────
 *
 * Repository runs ~96 deploys/day driven by an article-publish cron (every
 * 15 min). Inputs (slice files) only change on a handful of cron hours
 * (06:00, 12:00, 00:00, 00:20, 03:20, 08:00, 20:00 UTC) plus per-crawler
 * runs and translate-pending. Between events the inputs are stable for
 * hours → ~80 % of deploys can skip the 58 s assembly entirely.
 *
 * Cache key = assembler output-version + Node major + sha256(filePath \0
 * bytes \0 …) of every slice file across the three input directories + the
 * bytes of every OTHER input the assembly reads: the source of its local
 * import closure (walked at runtime, so a new `./lib/*` import is covered
 * without editing a list) and the tracked data files in
 * ASSEMBLE_AUX_DATA_INPUTS, plus package-lock.json for npm dependencies.
 *
 * Why the closure and the aux files are in the key: the send-* workflows
 * (job alerts, company alerts, newsletter, saved-jobs digest) restore this
 * cache from GitHub Actions and mail the restored `data/jobs.json` to
 * subscribers. A key that covered only the slices would keep serving the
 * output of the PREVIOUS assembler after a merged fix to `scripts/lib/*` or to
 * `data/job-canton-pins.json`, until the next slice commit. A false HIT is the
 * failure that matters here; a false MISS only costs one full assembly.
 */
const CACHE_ROOT = path.join(ROOT, '.cache', 'assemble-jobs');
const DATA_STATS = path.join(ROOT, 'data', 'jobs-stats.json');
export const ASSEMBLE_OUTPUT_CACHE_VERSION = '2026-12-28-spitex-archive-contact-redaction-v1';
const ASSEMBLE_NODE_MAJOR = process.versions.node.split('.')[0];

/**
 * Compute a fingerprint of all crawler-slice input files so the assembly can
 * be cached. Hashes file *contents* (sha256), not mtime+size: `actions/checkout`
 * resets mtime on every CI run, which would invalidate every cache key on every
 * deploy even when the bytes are identical. Content hashing is ~0.3s for ~47MB
 * — negligible vs. the 60s+ full assembly it replaces.
 *
 * Sorted by absolute path before hashing for cross-machine determinism.
 *
 * @returns {string} full sha256 fingerprint as 64 lowercase hex characters
 */
export function computeAssembleInputFingerprint() {
  const dirs = [JOBS_SLICES_DIR, EXPIRED_SLICES_DIR, SUMMARIES_SLICES_DIR];
  const files = [];
  for (const d of dirs) {
    files.push(...listSliceFiles(d));
  }
  files.sort();
  const hasher = crypto.createHash('sha256');
  hasher.update(`version:${ASSEMBLE_OUTPUT_CACHE_VERSION}`);
  hasher.update('\0');
  hasher.update(`node:${ASSEMBLE_NODE_MAJOR}`);
  hasher.update('\0');
  for (const f of files) {
    const buf = fs.readFileSync(f);
    hasher.update(f);
    hasher.update('\0');
    hasher.update(String(buf.length));
    hasher.update('\0');
    hasher.update(buf);
    hasher.update('\0');
  }
  hasher.update('code\0');
  for (const f of listAssembleCodeClosure()) {
    hashRepoFile(hasher, f);
  }
  hasher.update('aux\0');
  for (const rel of ASSEMBLE_AUX_DATA_INPUTS) {
    const abs = path.join(ROOT, rel);
    let stat = null;
    try { stat = fs.statSync(abs); } catch { stat = null; }
    if (stat?.isDirectory()) {
      for (const f of listFilesRecursive(abs)) hashRepoFile(hasher, f);
    } else {
      hashRepoFile(hasher, abs);
    }
  }
  return hasher.digest('hex');
}

/**
 * Tracked files, outside the three slice directories, that the assembly reads
 * (directly or through its local import closure) and whose bytes can change
 * the emitted `data/jobs.json` / `expired-jobs.json` / `jobs-meta.json` /
 * `jobs-crawler-summaries.json`. Missing entries hash as `missing:<path>`, so
 * adding or removing one also changes the key. Over-inclusion is safe (it only
 * costs a cache miss); an omission is a false HIT. The coverage test in
 * tests/scripts/assemble-jobs-cache-key-coverage.test.ts fails when a module in
 * the closure names a `data/` path that is neither here nor explicitly excluded.
 */
export const ASSEMBLE_AUX_DATA_INPUTS = Object.freeze([
  'data/job-canton-pins.json',
  'data/swiss-postal-codes.json',
  'data/swiss-locality-postal-codes.json',
  'data/swiss-postal-code-index.json',
  'data/prospector/jobposting-address-cache.json',
  'data/orphan-indexed-job-slugs.json',
  'data/orphan-enriched-data.json',
  'data/orphan-enriched-data',
  'data/prev-slug-restore-denylist.json',
  'data/gsc-job-urls.json',
  'data/gsc-orphan-job-slugs.json',
  'data/url-first-seen.json',
  'data/url-first-seen',
  // Exists only during a deploy (scripts/ci/list-previous-build-pages.mjs, before
  // this key is computed): it completes the ledger above with the pages of the
  // previous build, so it can change which slug is kept as already served.
  'data/url-first-seen-previous-build.json',
  'data/canton-url-slugs.json',
  'data/canton-municipalities.json',
  'data/crawler-companies-auto.json',
  'data/jobs-crawler-config.json',
  'data/ticino-companies-extra.json',
  'data/jobs-crawler-adapters',
  'data/swiss-canton-salary-index.json',
  'package-lock.json',
]);

// Relative specifiers only, in the four forms: static `from`, dynamic
// `import(...)`, side-effect `import`, and a `new URL(...)` worker entry. Bare
// npm specifiers are covered by package-lock.json in ASSEMBLE_AUX_DATA_INPUTS.
// (Written without a quoted example on purpose: this file is itself scanned.)
const LOCAL_SPECIFIER_RX = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bnew\s+URL\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;

/**
 * Local (relative-import) closure of this script, as sorted absolute paths.
 * Includes dynamic imports and worker entry points; an unresolvable specifier
 * is kept as a path that hashes as `missing:<path>`.
 *
 * @param {string} [entry] absolute path of the entry module
 * @returns {string[]}
 */
export function listAssembleCodeClosure(entry = fileURLToPath(import.meta.url)) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (file.endsWith('.json')) continue;
    let src;
    try { src = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const m of src.matchAll(LOCAL_SPECIFIER_RX)) {
      let target = path.resolve(path.dirname(file), m[1]);
      if (!fs.existsSync(target)) {
        const withExt = ['.mjs', '.js', '.json'].map((ext) => target + ext).find((c) => fs.existsSync(c));
        if (withExt) target = withExt;
      }
      stack.push(target);
    }
  }
  return [...seen].sort();
}

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(abs));
    else if (entry.isFile()) out.push(abs);
  }
  return out.sort();
}

function hashRepoFile(hasher, abs) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  let buf;
  try { buf = fs.readFileSync(abs); } catch { buf = null; }
  hasher.update(buf === null ? `missing:${rel}` : rel);
  hasher.update('\0');
  if (buf !== null) {
    hasher.update(String(buf.length));
    hasher.update('\0');
    hasher.update(buf);
    hasher.update('\0');
  }
}

/**
 * Cache key (sub-directory name under .cache/assemble-jobs/) that a run with
 * these options would look up and then snapshot into. Exposed on the CLI as
 * `--print-cache-key`, so a workflow can key `actions/cache` on exactly the
 * value the script checks — no second, weaker `hashFiles()` definition.
 */
export function shouldSkipSlugReconciliation({ projectionOnly = false } = {}) {
  return projectionOnly || String(process.env.JOBS_SKIP_RECONCILIATION || '0') === '1';
}

export function computeAssembleCacheKey({ withStats = false, withSummaries = true, withExpired = true, projectionOnly = false } = {}) {
  const inputFingerprint = computeAssembleInputFingerprint();
  const skipReconciliation = shouldSkipSlugReconciliation({ projectionOnly });
  const includeTranslationHeld = includeTranslationHeldFromEnv();
  // The suffix is part of the key because the snapshot below copies whatever is
  // on disk: a `--no-summaries` run stores the PREVIOUS jobs-crawler-summaries
  // .json, so sharing a key with a full run would let a later full run restore
  // that stale file from cache instead of regenerating it. The active-only
  // mode likewise gets its own key because its snapshot intentionally omits
  // the expired archive. The translate-pending projection (held agency jobs
  // included) must never be restored by a publishing run, hence `_withheld`.
  return {
    inputFingerprint,
    cacheKey: `${inputFingerprint}_${withStats ? 'stats' : 'nostats'}${withSummaries ? '' : '_nosummaries'}${withExpired ? '' : '_activeonly'}${projectionOnly ? '_projection' : ''}${skipReconciliation ? '_noreconcile' : ''}${includeTranslationHeld ? '_withheld' : ''}`,
    includeTranslationHeld,
  };
}

export function assembleCacheFileContract({ withStats = false, withSummaries = true, withExpired = true } = {}) {
  const requiredSnapshotFiles = ['jobs.json', 'jobs-meta.json'];
  if (withExpired) requiredSnapshotFiles.push('expired-jobs.json');
  if (withSummaries) requiredSnapshotFiles.push('jobs-crawler-summaries.json');
  if (withStats) requiredSnapshotFiles.push('jobs-stats.json');
  const allowedSnapshotFiles = withSummaries
    ? requiredSnapshotFiles
    : [...requiredSnapshotFiles, 'jobs-crawler-summaries.json'];
  return { requiredSnapshotFiles, allowedSnapshotFiles };
}

/**
 * Validate the metadata for an exact assembler snapshot before restoring any
 * output files. A matching outer Actions cache key is not enough: the manifest
 * must describe the full input hash, output version, runtime, mode and complete
 * set of files expected by this invocation.
 */
export function isAssembleCacheManifestValid(manifest, expected) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  if (typeof expected?.projectionOnly !== 'boolean') return false;
  const manifestProjectionOnly = Object.prototype.hasOwnProperty.call(manifest, 'projectionOnly')
    ? manifest.projectionOnly
    : false;
  if (typeof manifestProjectionOnly !== 'boolean') return false;
  if (!Array.isArray(manifest.snapshotFiles)
    || manifest.snapshotFiles.some((name) => typeof name !== 'string')) return false;
  const snapshotFileSet = new Set(manifest.snapshotFiles);
  if (snapshotFileSet.size !== manifest.snapshotFiles.length) return false;
  return manifest.inputFingerprint === expected.inputFingerprint
    && manifest.cacheKey === expected.cacheKey
    && manifest.outputCacheVersion === ASSEMBLE_OUTPUT_CACHE_VERSION
    && manifest.nodeMajor === ASSEMBLE_NODE_MAJOR
    && manifest.includeTranslationHeld === expected.includeTranslationHeld
    && manifest.withStats === expected.withStats
    && manifest.withSummaries === expected.withSummaries
    && manifest.withExpired === expected.withExpired
    && manifestProjectionOnly === expected.projectionOnly
    && Number.isSafeInteger(manifest.fileCount)
    && manifest.fileCount === manifest.snapshotFiles.length
    && expected.requiredSnapshotFiles.every((name) => snapshotFileSet.has(name))
    && manifest.snapshotFiles.every((name) => expected.allowedSnapshotFiles.includes(name));
}

/* ── I/O helpers ──────────────────────────────────────────────────────── */

function readJson(filePath, fallback) {
  try {
    return readJsonFile(filePath);
  } catch {
    return fallback;
  }
}

function jobsFromJson(value) {
  return Array.isArray(value) ? value : (Array.isArray(value?.jobs) ? value.jobs : []);
}

// Excludes cleanup-jobs.mjs's own scratch file (`<slice>.cleanup-tmp.json`,
// gitignored). It's written+unlinked in a try/finally, but a hard process
// kill (e.g. OOM) mid-run can skip the finally and leave it on disk for the
// rest of the SAME job — the malformed-slice guard below then hard-fails
// assembly on the assembler's own transient scratch file, not real data
// (run 28783188549: lidl-svizzera housekeeping died silently, orphaning
// lidl-svizzera.json.cleanup-tmp.json, which the next "Assemble dataset"
// step in the same job picked up as a slice and refused to parse).
export function listSliceFiles(dir) {
  // Predicato in scripts/lib/crawler-slice-files.mjs: era duplicato in tre
  // copie divergenti, e le due piu' magre non escludevano ne' `-locale-cache` ne'
  // `.cleanup-tmp` — cioe' proprio il file che ha fatto fallire questa
  // assembly nella run 28783188549.
  return listSliceFilePaths(dir);
}

/* ── Parallel slice parsing (worker pool) ─────────────────────────────────
 *
 * The assembler reads ~178 per-crawler slice files (~43 MB total) before it
 * can dedup. Sequential `readFileSync + JSON.parse` is single-threaded and
 * blocks ~10-15s of the 64s CI step. We farm the read+parse out to N workers
 * (N = max(availableParallelism(), cpus().length)) and reassemble the results
 * in the original input order on the main thread, so dedup iteration order
 * is byte-identical to the sequential path.
 *
 * Set ASSEMBLE_PARSE_WORKERS=1 to force single-threaded execution (useful when
 * profiling, or on a single-core runner where worker spawn cost would dominate).
 * ──────────────────────────────────────────────────────────────────────── */

function resolveParseWorkerCount(fileCount) {
  const override = process.env.ASSEMBLE_PARSE_WORKERS;
  if (override) {
    const n = Number.parseInt(override, 10);
    if (Number.isFinite(n) && n > 0) {
      return Math.max(1, Math.min(n, fileCount));
    }
  }
  const fromAP =
    typeof os.availableParallelism === 'function' ? os.availableParallelism() : 0;
  const fromCpus = os.cpus()?.length ?? 0;
  const detected = Math.max(fromAP, fromCpus, 1);
  return Math.max(1, Math.min(detected, fileCount));
}

function chunkRoundRobin(items, n) {
  const chunks = Array.from({ length: n }, () => []);
  for (let i = 0; i < items.length; i++) {
    chunks[i % n].push(items[i]);
  }
  return chunks;
}

function runParseWorker(workerUrl, paths) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { workerData: { paths } });
    worker.once('message', (msg) => resolve(msg.results));
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`parse-job-slices-worker exited with code ${code}`));
    });
  });
}

/**
 * Read + JSON.parse a list of slice paths in parallel using worker threads.
 *
 * Returns `{ path, parsed }[]` in the SAME order as the input `paths` array.
 * Failed paths are returned with `parsed: null` and a warning is printed —
 * mirroring the legacy `readJson(filePath, null)` "skip malformed" behavior
 * on the main thread.
 */
async function parseSlicesInParallel(paths) {
  if (paths.length === 0) return [];
  const workerCount = resolveParseWorkerCount(paths.length);
  if (workerCount <= 1) {
    // Single-threaded fallback — mirrors the original readJson(..., null) path.
    return paths.map((p) => {
      try {
        const text = fs.readFileSync(p, 'utf8');
        return { path: p, parsed: JSON.parse(text) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { path: p, parsed: null, error: msg };
      }
    });
  }
  const chunks = chunkRoundRobin(paths, workerCount);
  const workerUrl = new URL('./lib/parse-job-slices-worker.mjs', import.meta.url);
  const chunkResults = await Promise.all(chunks.map((chunk) => runParseWorker(workerUrl, chunk)));
  // Reassemble in original `paths` order. Workers preserve order within their
  // chunk, but we round-robin'd them out — index back into a path→result map.
  const byPath = new Map();
  for (const chunk of chunkResults) {
    for (const r of chunk) byPath.set(r.path, r);
  }
  return paths.map((p) => byPath.get(p) || { path: p, parsed: null, error: 'missing-from-worker' });
}

/* ── Per-crawler slice readers/writers (used by migrated crawlers) ────── */

/**
 * Read existing jobs for a company from the per-crawler slice file.
 *
 * Dedicated crawlers use this to find existing jobs for deduplication and
 * locale preservation. Falls back to data/jobs.json if the per-crawler
 * file doesn't exist (legacy path), then to an empty array.
 *
 * @param {string} crawlerKey - Normalised company key (e.g. 'dot-life', 'axpo-group')
 * @param {string} [dataJobsPath] - Optional fallback path to data/jobs.json
 * @returns {object[]} Array of existing job objects
 */
export function readExistingCrawlerJobs(crawlerKey, dataJobsPath) {
  const slicePath = path.join(JOBS_SLICES_DIR, `${crawlerKey}.json`);
  // The previous run's slice, before the seed can replace it
  // (lib/crawler-previous-run-slice.mjs). Later reads never replace it.
  recordPreviousRunSlice(slicePath);
  if (fs.existsSync(slicePath)) {
    const data = readJson(slicePath);
    // Do not turn an unreadable or wrong-shaped slice into an empty baseline:
    // that would misclassify every retained flag as a new record. The
    // previous-run registry has the same fail-closed distinction, and the
    // writer will report the missing baseline explicitly below.
    const jobs = Array.isArray(data)
      ? data
      : (Array.isArray(data?.jobs) ? data.jobs : null);
    if (jobs) {
      // First read of the run = the previous run's committed slice: the
      // baseline writeJobsCrawlerSlice judges this run's new flags against
      // (lib/crawler-retranslation-baseline.mjs). Later reads never replace it.
      recordRetranslationBaseline(crawlerKey, jobs);
      if (jobs.length > 0) return jobs;
    }
  }
  // Fallback: data/jobs.json (gitignored, only available locally)
  if (dataJobsPath && fs.existsSync(dataJobsPath)) {
    return jobsFromJson(readJson(dataJobsPath));
  }
  return [];
}

/* ── Boilerplate Guard ─────────────────────────────────────────────────
 *
 * Detects when a crawler's detail-page parser silently fails, causing
 * buildXxxLocalizedContent to emit generic boilerplate instead of real
 * job descriptions. Runs inside writeJobsCrawlerSlice before the slice
 * is persisted.
 *
 * Detection: marker phrases (Condition A) OR low unique word count (Condition B).
 * Threshold: 50% of jobs per crawler.
 * ──────────────────────────────────────────────────────────────────── */

const BOILERPLATE_MARKER_PHRASES = [
  "è un'azienda internazionale leader",
  'collaboratori in tutto il mondo',
  'Candidati online su',
  'transizione energetica e industriale',
  'offre servizi di ingegneria',
  'Tipologie di Dati raccolti',
  'Types of Data collected',
  'Pursuant to Article 13',
];

const BOILERPLATE_MARKER_REGEX = /cerca .+ con sede a/i;

const CONTENT_HEADINGS_RE = /\b(COMPITI|PROFILO|Responsabilit[aà]|Requisiti|Qualifiche|Tasks|Requirements|Aufgaben|Anforderungen)\b/i;

const BOILERPLATE_THRESHOLD = 0.5; // 50%
const MIN_UNIQUE_WORDS = 30;

// Sample-size floor (Diakoniewerk-Neumünster incident, 2026-07-02, issue #3254):
// a low-volume dedicated crawler can have as few as 1-2 jobs ELIGIBLE for the
// boilerplate check on a given run (fresh discoveries are excluded via
// `needsRetranslation` — see detectBoilerplateDescriptions below). At n=2 a
// single genuinely-short-but-legitimate description (e.g. a synthesized
// fallback for a JS-only ATS, or a naturally terse listing) trips the 50%
// ratio the same way 25/50 boilerplate jobs would on a large crawler — the
// ratio alone can't tell "one short job" from "systemic parser break" below
// a minimum sample. Mirrors the identical floor already applied to the
// sibling thin-source guard in validateDedicatedLocaleCoverage
// (dedicated-crawler-common.mjs SYSTEMIC_MIN_TOTAL/absolute-count floor): a
// genuine parser regression manifests across MANY jobs, not one or two, so
// below this floor the signal is too weak to justify bricking the whole run.
// Keep small marker-only samples quarantineable: 8/8 is enough to remove the
// bad records from the slice, but not enough to prove a fleet-wide parser break.
const BOILERPLATE_MIN_ELIGIBLE_FLOOR = 8;
const BOILERPLATE_MIN_ELIGIBLE_DEFAULT = 10;

/**
 * Resolve the boilerplate guard's eligible-sample floor without allowing an
 * environment override to weaken the small-sample protection.
 *
 * @param {unknown} rawValue
 * @returns {number}
 */
export function resolveBoilerplateMinEligible(rawValue) {
  const configured = Number(rawValue);
  if (!Number.isFinite(configured) || configured <= 0) {
    return BOILERPLATE_MIN_ELIGIBLE_DEFAULT;
  }
  return Math.max(BOILERPLATE_MIN_ELIGIBLE_FLOOR, configured);
}

const BOILERPLATE_MIN_ELIGIBLE = resolveBoilerplateMinEligible(
  process.env.JOBS_BOILERPLATE_MIN_ELIGIBLE,
);
const BOILERPLATE_MIN_COUNT = Number(process.env.JOBS_BOILERPLATE_MIN_COUNT) || 2;

// Anti-shrink guard thresholds (axa-svizzera incident, 2026-07-01): only
// guard crawlers with a meaningful baseline, and only trigger on a drop deep
// enough to be clearly abnormal — observed normal 15-day churn never dropped
// below ~50-70% of a crawler's own recent baseline in a single run.
const SHRINK_GUARD_MIN_BASELINE = 20;
const SHRINK_GUARD_RATIO = 0.4;

// Stricter ratio applied below SHRINK_GUARD_MIN_BASELINE. The full ratio is
// deliberately skipped down there to let small crawlers churn freely (e.g.
// 6 -> 3, a 50% drop, is normal noise for a small employer). But that same
// permissiveness let a near-total (non-zero) wipeout sail through too: a
// source degrading from 17 real jobs to 1 stray job (94% loss) is the same
// failure mode as a total wipeout, just missing the "exactly zero" edge
// (#3840, follow-up to the corner-banca incident #3838 fixed). This ratio is
// intentionally much stricter than SHRINK_GUARD_RATIO so only genuinely
// abnormal drops (>80% loss) are blocked below baseline, not ordinary churn.
const SHRINK_GUARD_SMALL_BASELINE_RATIO = 0.2;

/**
 * Whether writeJobsCrawlerSlice should refuse to persist a shrink from
 * priorCount to newCount jobs.
 *
 * The MIN_BASELINE ratio-gate below exists to avoid false positives on
 * small crawlers' natural churn swings (e.g. 6 jobs -> 3 jobs is normal
 * noise for a small employer, not a broken parser). But that same gate
 * created a blind spot: a crawler with a small baseline (<20 jobs) that
 * goes to exactly zero is a 100% wipeout — never legitimate churn — and
 * sailed through completely unguarded (corner-banca incident, 2026-07-06:
 * 17 real jobs -> 0, below MIN_BASELINE, guard never even evaluated the
 * ratio). A total wipeout is caught unconditionally, regardless of
 * baseline size, before falling back to the baseline-gated ratio check.
 *
 * Below MIN_BASELINE, a near-total (non-zero) drop is caught too, via a much
 * stricter ratio than the one used at/above baseline (#3840).
 */
/**
 * Machine-readable marker of the shrink-guard refusal, so a caller that can
 * handle it (`writeJobsCrawlerSliceVerified`) recognises it by `code` and not
 * by the `[shrink-guard]` prefix of the message. Same reason as
 * `LegacyRouteCapError`: the wording is a log string no gate protects, so a
 * reword would make the refusal unrecognisable and an unrelated defect whose
 * message happened to start with the prefix would be handled as a refusal.
 */
export const SHRINK_GUARD_ERROR_CODE = 'SHRINK_GUARD_REFUSAL';

export function shouldBlockShrink(priorCount, newCount) {
  if (priorCount > 0 && newCount === 0) return true;
  if (priorCount >= SHRINK_GUARD_MIN_BASELINE) {
    return newCount < priorCount * SHRINK_GUARD_RATIO;
  }
  return priorCount > 0 && newCount < priorCount * SHRINK_GUARD_SMALL_BASELINE_RATIO;
}

/* ── Evidence-based shrink acceptance (issue #5016 / #5017) ─────────────
 *
 * The shrink guard above is a *refusal*: it keeps the prior slice on disk and
 * throws. That is right when the source degraded, but it had no counterpart
 * for the opposite (and equally real) case — the employer genuinely closed
 * most of its vacancies. In that state the guard bricks the crawler forever:
 * every run trips it, throws, fails the workflow step, re-files the
 * "Crawler Failure" issue, and — because the group workflow only runs
 * housekeeping and commit when the crawl step SUCCEEDED — the slice freezes
 * with jobs that no longer exist at the source. Those dead jobs keep their
 * live job pages instead of being archived into the expired soft-landing
 * path, so the guard designed to prevent silent content loss starts causing
 * silent content ROT.
 *
 * Observed on grace-la-margna: 14 winter-season postings expired at the end
 * of July 2026, hotelcareer.com has listed exactly 1 open position on every
 * run since (runs 30814154182, 30905340681, 30955742385 all discovered the
 * same single "Restaurant Supervisor (m/w)" posting), the independent board
 * catererglobal.com shows 0, and the crawler has failed 10 runs in a row.
 *
 * The fix is NOT a lower threshold: the threshold is untouched. It is a
 * *proof requirement*. Before a shrink is accepted, every job the new payload
 * drops must be shown to be gone at its own source URL, using the same
 * fail-open validator housekeeping already uses (`validateJobUrl`) and
 * counting ONLY its `definitive` verdicts — HTTP 404/410, redirect to a
 * generic listing, an ATS "position closed" marker, or an explicit
 * "no longer available" phrase. Anything ambiguous (timeout, 403/429, bot
 * challenge, auth wall, network error) is reported as still-alive, so a
 * blocked or degraded source can never masquerade as a legitimate shrink —
 * which is exactly the failure mode the guard exists to catch.
 */

/** Identity used to diff prior vs new slice jobs. */
function shrinkJobKey(job) {
  return resolveJobDiffKey(job) || `title:${String(job?.title || '').trim().toLowerCase()}`;
}

/**
 * Full prior records that a slice rewrite would retire.
 *
 * This deliberately uses the same identity as the shrink guard: a title or
 * locale refresh on the same posting is not a retirement, while a posting no
 * longer present in the writer's final payload is. Returning the prior object
 * preserves the exact title and locale routes that were actually served; no
 * replacement content is synthesized at the archive boundary.
 */
export function removedJobsForArchive(priorJobs, nextJobs) {
  const nextKeys = new Set((nextJobs || []).map(shrinkJobKey));
  return (priorJobs || []).filter((job) => {
    if (!job?.slug) return false;
    return !nextKeys.has(shrinkJobKey(job));
  });
}

/**
 * Merge two housekeeping-proof lists without naming a posting twice (the proof
 * checks reject a duplicate). With nothing to add, `base` is returned as it is.
 */
function mergeHousekeepingProofs(base, extra) {
  if (!Array.isArray(extra) || extra.length === 0) return base;
  const merged = [...(Array.isArray(base) ? base : [])];
  const named = new Set(merged.map((entry) => entry?.job).filter(Boolean).map(shrinkJobKey));
  for (const entry of extra) {
    const key = shrinkJobKey(entry.job);
    if (named.has(key)) continue;
    named.add(key);
    merged.push(entry);
  }
  return merged;
}

/** True when `proof` names every prior row that `nextJobs` no longer carries. */
function proofCoversEveryRemoval(priorJobs, nextJobs, proof) {
  const nextKeys = new Set((nextJobs || []).map(shrinkJobKey));
  const proven = new Set((proof || []).map((entry) => shrinkJobKey(entry.job)));
  const removed = (priorJobs || []).filter((job) => !nextKeys.has(shrinkJobKey(job)));
  return removed.length > 0 && removed.every((job) => proven.has(shrinkJobKey(job)));
}

export function assertRemovedJobsArchivable(removedJobs, crawlerKey = '') {
  const untitled = (removedJobs || []).filter((job) => {
    if (typeof job?.title === 'string' && job.title.trim()) return false;
    return !Object.values(job?.titleByLocale || {}).some(
      (title) => typeof title === 'string' && title.trim(),
    );
  });
  if (untitled.length === 0) return;
  const samples = untitled.slice(0, 3).map((job) => job.slug).join(', ');
  throw new Error(
    `[retired-archive-guard] ${crawlerKey || 'crawler'} would retire ${untitled.length} `
      + `posting(s) without title evidence (${samples}) — refusing to replace the active slice`,
  );
}

/**
 * Probe the jobs a shrinking write would drop and decide whether the source
 * itself corroborates the drop.
 *
 * Pure orchestration around an injectable validator so it is unit-testable
 * without network access.
 *
 * @param {object[]} priorJobs  Jobs currently persisted in the slice.
 * @param {object[]} newJobs    Jobs this run wants to persist.
 * @param {object} [options]
 * @param {(jobs: Array<{id: string, url: string}>, opts?: object) => Promise<Array<{id?: string, valid: boolean, definitive?: boolean, reason: string}>>} [options.validate]
 *   Defaults to the shared `validateJobUrls`.
 * @param {number} [options.concurrency]
 * @param {number} [options.timeoutMs]
 * @param {(job: object) => boolean} [options.isTargetJob]
 *   The crawler's own company predicate (e.g. `isFustJob`). A disappeared job
 *   that fails it needs no network probe: its own stored `company` field
 *   already proves it was never legitimately this crawler's job (shared
 *   multi-brand medium contamination — e.g. a `company: "Coop Genossenschaft"`
 *   entry stamped `companyKey: "fust"` before the source got a proper
 *   per-company filter, #5975). Self-corroborated, zero network cost.
 * @returns {Promise<{corroborated: boolean, checked: number, dead: number, alive: number, unverifiable: number, evidence: Array<{id: string, url: string, reason: string, definitive: boolean}>, survivors: Array<{url: string, reason: string}>}>}
 */
export async function verifyShrinkAgainstSource(priorJobs, newJobs, options = {}) {
  const validate = options.validate || validateJobUrls;
  const isTargetJob = options.isTargetJob;
  const keptKeys = new Set((newJobs || []).map(shrinkJobKey));
  const disappeared = (priorJobs || []).filter((job) => !keptKeys.has(shrinkJobKey(job)));

  // Nothing disappeared. Two very different situations produce this, and only
  // one of them is safe:
  //   (a) pure dedup — the prior slice held the same job twice, every key
  //       survives, no content is lost. Corroborated, nothing to probe.
  //   (b) the caller diffed the WRONG arrays — e.g. `newJobs` is a pre-filter
  //       snapshot while the count that tripped the guard came from a filtered
  //       one. Then "nothing disappeared" is vacuously true and accepting it
  //       would wave a real drop through with zero evidence.
  // The caller can pass `expectedNewCount` (the count the guard actually
  // measured) to tell them apart: if the array we diffed is not the array that
  // was measured, we refuse rather than guess.
  const expectedNewCount = options.expectedNewCount;
  if (Number.isFinite(expectedNewCount) && (newJobs || []).length !== expectedNewCount) {
    return {
      corroborated: false,
      checked: 0,
      dead: 0,
      alive: 0,
      unverifiable: (priorJobs || []).length,
      evidence: [],
      survivors: [],
      disappearedJobs: [],
      reason: `array-mismatch: diffed ${(newJobs || []).length} jobs but the guard measured ${expectedNewCount}`,
    };
  }
  if (disappeared.length === 0) {
    return { corroborated: true, checked: 0, dead: 0, alive: 0, unverifiable: 0, evidence: [], survivors: [], disappearedJobs: [] };
  }

  // Off-target: a job the crawler's own predicate already rejects is
  // corroborated straight from the record it held, no network round-trip
  // involved. It still needs no PROBE budget for that reason, but it must not
  // bypass the VOLUME cap below: `isTargetJob` misclassifying real drops as
  // off-target (e.g. a recruiting-agency `company` value) would otherwise let
  // an unbounded mass-expiry through at zero cost and zero human look.
  const offTarget = isTargetJob ? disappeared.filter((job) => !isTargetJob(job)) : [];
  const onTarget = isTargetJob ? disappeared.filter((job) => isTargetJob(job)) : disappeared;

  // Bound the probe budget. A legitimately huge drop is possible, but probing
  // it unbounded inside the crawl step is not: at DEFAULT_CONCURRENCY=10 and a
  // 7s timeout the worst case grows linearly. The same cap also bounds
  // `offTarget`, which needs no network probe but still needs a volume limit:
  // above the cap we REFUSE (the guard stands, prior slice kept) rather than
  // accept on partial evidence — the conservative direction, and the drop can
  // still be applied deliberately via SKIP_SHRINK_GUARD=1 after a human look.
  const maxProbes = Number(process.env.SHRINK_VERIFY_MAX_PROBES) || options.maxProbes || 500;
  if (disappeared.length > maxProbes) {
    return {
      corroborated: false,
      checked: onTarget.length,
      dead: 0,
      alive: 0,
      unverifiable: disappeared.length,
      evidence: [],
      survivors: [],
      disappearedJobs: disappeared,
      reason: `probe-budget-exceeded: ${disappeared.length} disappearing jobs (${onTarget.length} on-target, ${offTarget.length} off-target) > cap ${maxProbes}`,
    };
  }

  // A job with no URL can never be proven dead — treat it as still-alive so
  // the shrink stays blocked rather than accepted on absent evidence.
  const probeable = onTarget.filter((job) => typeof job?.url === 'string' && job.url.trim());
  const unverifiable = onTarget.length - probeable.length;

  const results = probeable.length
    ? await validate(
        probeable.map((job) => ({ id: shrinkJobKey(job), url: job.url })),
        { concurrency: options.concurrency, timeoutMs: options.timeoutMs },
      )
    : [];

  const evidence = offTarget.map((job) => ({
    id: shrinkJobKey(job),
    url: job?.url || '',
    reason: 'off-target-company',
    definitive: false,
  }));
  const survivors = [];
  results.forEach((result, i) => {
    const url = probeable[i]?.url || '';
    // ONLY a definitive dead verdict is evidence. `valid: false` without
    // `definitive` never occurs today, but treating it as non-evidence keeps
    // this correct if the validator gains softer signals later.
    if (result && result.valid === false && result.definitive === true) {
      evidence.push({
        id: shrinkJobKey(probeable[i]),
        url,
        reason: result.reason,
        definitive: true,
      });
    } else {
      survivors.push({ url, reason: result?.reason || 'unknown' });
    }
  });

  return {
    corroborated: unverifiable === 0 && survivors.length === 0 && evidence.length === disappeared.length,
    checked: onTarget.length,
    dead: evidence.length,
    alive: survivors.length,
    unverifiable,
    evidence,
    survivors,
    // Full job objects (slug + locale data intact) so an accepted shrink can
    // archive them into the expired soft-landing slice instead of leaving
    // their indexed URLs to 404.
    disappearedJobs: disappeared,
  };
}

/**
 * Validate explicit thin-source quarantine evidence and resolve the
 * disappearing jobs it covers. Full-proof callers enforce complete coverage;
 * partial-proof callers source-check the remaining disappearing jobs.
 */
function buildProvidedHousekeepingProofSubset(priorJobs, newJobs, proofEntries) {
  if (!Array.isArray(proofEntries) || proofEntries.length === 0) return null;
  const keptKeys = new Set((newJobs || []).map(shrinkJobKey));
  const disappeared = (priorJobs || []).filter((job) => !keptKeys.has(shrinkJobKey(job)));
  if (disappeared.length === 0) return null;

  const disappearedByKey = new Map();
  for (const job of disappeared) {
    const key = shrinkJobKey(job);
    if (!key || disappearedByKey.has(key)) return null;
    disappearedByKey.set(key, job);
  }

  const proofByKey = new Map();
  for (const entry of proofEntries) {
    if (entry?.definitive !== true || !entry.job) return null;
    // A metadata-only row has no published URL, slug, ID, or locale route to
    // preserve. It is already proven non-indexable by the thin-source
    // quarantine itself, so requiring a source probe here would make the
    // shrink guard retain the malformed row forever (#5253). Keep this escape
    // narrow to that exact quarantine reason; a route-bearing job without a
    // URL still needs the ordinary source proof below.
    const metadataOnlyThinQuarantine = entry.reason === 'thin-source-quarantine'
      && !hasPublishedRouteIdentity(entry.job);
    if (!metadataOnlyThinQuarantine && (
      typeof entry.job.url !== 'string' || !entry.job.url.trim()
    )) return null;
    const key = shrinkJobKey(entry.job);
    const disappearedJob = disappearedByKey.get(key);
    if (!key || !disappearedJob || proofByKey.has(key)) return null;
    if (metadataOnlyThinQuarantine) {
      if (hasPublishedRouteIdentity(disappearedJob)) return null;
    } else if (entry.job.url !== disappearedJob.url) return null;
    proofByKey.set(key, entry);
  }

  return { disappeared, proofByKey };
}

function buildProvidedHousekeepingVerdict(priorJobs, newJobs, proofEntries) {
  const subset = buildProvidedHousekeepingProofSubset(priorJobs, newJobs, proofEntries);
  if (!subset || subset.proofByKey.size !== subset.disappeared.length) return null;

  return {
    corroborated: true,
    checked: subset.disappeared.length,
    dead: subset.disappeared.length,
    alive: 0,
    unverifiable: 0,
    evidence: subset.disappeared.map((job) => ({
      id: shrinkJobKey(job),
      url: job.url,
      reason: subset.proofByKey.get(shrinkJobKey(job)).reason || 'thin-source-quarantine',
      definitive: true,
    })),
    survivors: [],
    disappearedJobs: subset.disappeared,
  };
}

/**
 * Combine deterministic quarantine evidence with source verification for the
 * removals it does not cover. The validator is deliberately called with only
 * the unproven jobs, so a known thin-source quarantine is never re-probed as
 * if it were an ordinary source removal.
 *
 * @param {object[]} priorJobs
 * @param {object[]} newJobs
 * @param {object[]} proofEntries definitive proof for a subset of removals
 * @param {object} [options] verifyShrinkAgainstSource options
 * @returns {Promise<object>} combined shrink verdict
 */
export async function verifyShrinkWithProvidedHousekeepingProof(
  priorJobs,
  newJobs,
  proofEntries,
  options = {},
) {
  const subset = buildProvidedHousekeepingProofSubset(priorJobs, newJobs, proofEntries);
  if (!subset) return verifyShrinkAgainstSource(priorJobs, newJobs, options);

  const unprovenJobs = subset.disappeared.filter(
    (job) => !subset.proofByKey.has(shrinkJobKey(job)),
  );
  if (unprovenJobs.length === 0) {
    return buildProvidedHousekeepingVerdict(priorJobs, newJobs, proofEntries);
  }

  // `expectedNewCount` belongs to the full measured array. The reduced
  // source-verification input intentionally has no survivors, so forwarding
  // that count would manufacture an array-mismatch refusal.
  const { expectedNewCount: _expectedNewCount, ...sourceOptions } = options;
  const sourceVerdict = await verifyShrinkAgainstSource(unprovenJobs, [], sourceOptions);
  const providedEvidence = subset.disappeared
    .filter((job) => subset.proofByKey.has(shrinkJobKey(job)))
    .map((job) => {
      const entry = subset.proofByKey.get(shrinkJobKey(job));
      return {
        id: shrinkJobKey(job),
        url: job.url,
        reason: entry.reason || 'thin-source-quarantine',
        definitive: true,
      };
    });

  return {
    ...sourceVerdict,
    dead: providedEvidence.length + sourceVerdict.dead,
    evidence: [...providedEvidence, ...sourceVerdict.evidence],
    disappearedJobs: subset.disappeared,
  };
}

/**
 * Async wrapper around `writeJobsCrawlerSlice` that gives a genuinely-shrunk
 * source a way through the guard, with proof.
 *
 * Behaviour is identical to calling `writeJobsCrawlerSlice` directly except
 * that an explicit housekeeping proof is carried through the write and
 * archived, while a guard-blocked shrink is either accepted from that proof
 * or probed against the source. Only a fully corroborated removal retries the
 * write with the guard bypassed for that single write. Otherwise the original
 * guard error is rethrown unchanged, so a degraded scrape still fails loudly
 * and still keeps the prior slice.
 *
 * @param {string} crawlerKey
 * @param {object[]} jobs
 * @param {object} [options] Passed through to `writeJobsCrawlerSlice`; also
 *   accepts `validate` / `concurrency` / `timeoutMs` for the probe and an
 *   optional `housekeepingProof` array for deliberate source-backed housekeeping
 *   (including thin-source quarantine or a parser/fetch failure).
 * @param {boolean} [options.verifyUnprovenHousekeeping] When true, the
 *   housekeeping proof may cover only a deterministic subset; if the shrink
 *   guard trips, the remaining removals are verified at their source URLs.
 */
export async function writeJobsCrawlerSliceVerified(crawlerKey, jobs, options = {}) {
  const {
    validate,
    concurrency,
    timeoutMs,
    isTargetJob,
    housekeepingProof: requestedHousekeepingProof,
    verifyUnprovenHousekeeping = false,
    ...writeOptions
  } = options;
  const hasRequestedHousekeepingProof = Array.isArray(requestedHousekeepingProof)
    && requestedHousekeepingProof.length > 0;
  const projectedArchive = typeof writeOptions.projectArchiveRow === 'function';
  const definitiveProofJobs = hasRequestedHousekeepingProof
    ? requestedHousekeepingProof
      .filter((entry) => entry?.definitive === true && entry.job?.slug)
      .map((entry) => entry.job)
    : [];
  try {
    writeJobsCrawlerSlice(crawlerKey, jobs, {
      ...writeOptions,
      ...(hasRequestedHousekeepingProof && !verifyUnprovenHousekeeping
        ? { housekeepingProof: requestedHousekeepingProof }
        : {}),
      // The verified wrapper archives the evidence itself. Keep the single
      // archive call at that decision boundary instead of archiving once
      // before and once after the retry write. The writer still archives every
      // removal the proof does not name.
      callerArchivedJobs: definitiveProofJobs,
      // This wrapper owns the evidence decision. Do not file a parser-health
      // issue until the deterministic housekeeping proof/source probe says
      // whether the shrink is real; a proven quarantine is an accepted write,
      // not a parser failure.
      deferShrinkGuardIssue: true,
    });
    if (hasRequestedHousekeepingProof && !projectedArchive) {
      const archived = archiveRemovedJobsToSlice(definitiveProofJobs, crawlerKey);
      if (archived > 0) {
        console.warn(`  📦 Archived ${archived} housekeeping job(s) → data/jobs/expired/by-crawler/${crawlerKey}.json (soft-landing pages preserved).`);
      }
      return { written: true, shrinkAccepted: false, archived };
    }
    return { written: true, shrinkAccepted: false };
  } catch (err) {
    if (err?.code !== SHRINK_GUARD_ERROR_CODE) throw err;

    // Use the arrays the guard ACTUALLY measured, not this function's `jobs`
    // argument. writeJobsCrawlerSlice reassigns `jobs` internally
    // (quarantineBoilerplateJobs returns a new filtered array) and hardens it,
    // so a quarantine-driven shrink is invisible in the caller's array: diffing
    // against it would find nothing disappeared and wave the write through with
    // no evidence at all. Without the attached payload we cannot know what was
    // measured, so we refuse instead of guessing.
    const measured = err?.shrinkGuard;
    if (!measured || !Array.isArray(measured.finalJobs) || !Array.isArray(measured.priorJobs)) {
      console.error(
        `  🚫 ${crawlerKey}: shrink guard tripped without a measurement payload — cannot verify, keeping the prior slice.`,
      );
      throw err;
    }
    // Rows the writer itself took out as spontaneous applications (registered in
    // the channel data) are invisible to the caller's own proof: the writer
    // names them. They are definitive for those rows only; any other removal in
    // the same round is still probed at the source, as with a caller's partial proof.
    const spontaneousProof = Array.isArray(measured.spontaneousProof) ? measured.spontaneousProof : [];
    const housekeepingRequested = mergeHousekeepingProofs(requestedHousekeepingProof, spontaneousProof);
    const verifyUnproven = verifyUnprovenHousekeeping || spontaneousProof.length > 0;
    const shrinkReport = {
      crawlerKey,
      priorCount: measured.priorCount,
      newCount: measured.newCount,
      ratio: measured.priorCount > 0 ? measured.newCount / measured.priorCount : 0,
    };
    const priorJobs = measured.priorJobs;
    const suppliedVerdict = buildProvidedHousekeepingVerdict(
      priorJobs,
      measured.finalJobs,
      housekeepingRequested,
    );
    if (projectedArchive && !suppliedVerdict) {
      // An attribution repair requires the crawler's own evidence bound to
      // every identity. A liveness probe cannot establish an employer.
      _createShrinkGuardIssue(crawlerKey, shrinkReport);
      throw err;
    }
    const providedProofIds = new Set(
      (Array.isArray(housekeepingRequested) ? housekeepingRequested : [])
        .filter((entry) => entry?.definitive === true && entry.job)
        .map((entry) => shrinkJobKey(entry.job)),
    );
    if (suppliedVerdict) {
      console.log(
        `  🔬 ${crawlerKey}: shrink guard tripped (${measured.priorCount} → ${measured.newCount}) — housekeeping proof covers every removed job.`,
      );
    } else if (verifyUnproven && providedProofIds.size > 0) {
      console.log(
        `  🔬 ${crawlerKey}: shrink guard tripped (${measured.priorCount} → ${measured.newCount}) — housekeeping proof covers ${providedProofIds.size} removed job(s); probing the remaining removal(s) against the source before deciding.`,
      );
    } else {
      console.log(
        `  🔬 ${crawlerKey}: shrink guard tripped (${measured.priorCount} → ${measured.newCount}) — probing the disappearing job(s) against the source before deciding.`,
      );
    }
    let verdict;
    try {
      verdict = suppliedVerdict || (verifyUnproven
        ? await verifyShrinkWithProvidedHousekeepingProof(
          priorJobs,
          measured.finalJobs,
          housekeepingRequested,
          {
            validate,
            concurrency,
            timeoutMs,
            expectedNewCount: measured.newCount,
            isTargetJob,
          },
        )
        : await verifyShrinkAgainstSource(priorJobs, measured.finalJobs, {
          validate,
          concurrency,
          timeoutMs,
          expectedNewCount: measured.newCount,
          isTargetJob,
        }));
    } catch (probeError) {
      // Preserve the alert if source verification itself fails unexpectedly;
      // an unverifiable shrink must remain visible and fail closed.
      _createShrinkGuardIssue(crawlerKey, shrinkReport);
      throw probeError;
    }

    if (!verdict.corroborated) {
      // The initial writer call deliberately deferred the alert. Only an
      // uncorroborated shrink is a parser-health incident; proven housekeeping
      // must not create a false-positive issue before this branch is reached.
      _createShrinkGuardIssue(crawlerKey, shrinkReport);
      console.error(
        `  🚫 ${crawlerKey}: shrink NOT corroborated — ${verdict.alive} of ${verdict.checked} disappearing job(s) are still live at the source` +
          (verdict.unverifiable ? `, ${verdict.unverifiable} have no URL to probe` : '') +
          (verdict.reason ? ` [${verdict.reason}]` : '') +
          `. Keeping the prior slice (guard stands).`,
      );
      for (const s of verdict.survivors.slice(0, 5)) {
        console.error(`     ↳ still live: ${s.url} (${s.reason})`);
      }
      throw err;
    }

    const acceptedProvidedProofCount = verdict.evidence.filter(
      (entry) => entry.definitive === true && providedProofIds.has(entry.id),
    ).length;
    console.warn(
      suppliedVerdict
        ? `  ✅ ${crawlerKey}: shrink CORROBORATED by deliberate housekeeping proof — ${verdict.dead} removed job(s) have route-preserving evidence. Accepting the smaller slice.`
        : acceptedProvidedProofCount > 0
        ? `  ✅ ${crawlerKey}: shrink CORROBORATED — ${acceptedProvidedProofCount} removed job(s) have housekeeping proof and ${verdict.dead - acceptedProvidedProofCount} are provably gone at the source. Accepting the smaller slice.`
        : `  ✅ ${crawlerKey}: shrink CORROBORATED — all ${verdict.dead} disappearing job(s) are provably gone at the source. Accepting the smaller slice.`,
    );
    for (const e of verdict.evidence.slice(0, 10)) {
      console.warn(`     ↳ ${providedProofIds.has(e.id) ? 'quarantined' : 'gone'}: ${e.url} (${e.reason})`);
    }

    // SEO continuity: a job leaving the slice without an expired entry turns
    // its indexed URL into a hard 404 instead of an enriched soft-landing
    // page (docs/CRAWLERS.md → "Slug Lifecycle & SEO Continuity"). The
    // template pipeline already archives `diff.removedJobs` at its own step;
    // archiving here as well closes the same gap for bespoke runners that have
    // no such step. It is repeatable because the archive recognises a posting
    // it already holds by source identity, NOT only by slug: the collision repair
    // moves a record's slug to a deterministic alias, so a by-slug merge would miss
    // it and mint a second record. This call passes no `activeJobs`, so a route a
    // still-active posting has taken over is judged from the slice itself: the
    // record's own routes or another record's. Otherwise the route is merged back
    // and the assembly repair moves it to the alias the record already holds.
    const archived = projectedArchive ? 0 : archiveRemovedJobsToSlice(verdict.disappearedJobs, crawlerKey);
    if (archived > 0) {
      console.warn(`  📦 Archived ${archived} expired job(s) → data/jobs/expired/by-crawler/${crawlerKey}.json (soft-landing pages preserved).`);
    }

    const evidenceByIdentity = new Map(verdict.evidence.map((entry) => [entry.id, entry]));
    const housekeepingProof = verdict.disappearedJobs.map((job) => {
      const evidence = evidenceByIdentity.get(shrinkJobKey(job));
      return {
        job,
        reason: evidence?.reason || 'source-confirmed',
        definitive: evidence?.definitive === true,
      };
    });
    // Retry with the exact post-hardening array measured by the semantic
    // guard. Reusing the caller's pre-filter array could make the byte guard
    // validate proof for a different payload (e.g. after quarantine).
    writeJobsCrawlerSlice(crawlerKey, measured.finalJobs, {
      ...writeOptions,
      skipShrinkGuard: true,
      housekeepingProof,
      // `verdict.disappearedJobs` was archived immediately above; the retry
      // must not send the same records through the archive writer again.
      skipRetiredArchive: true,
    });
    return { written: true, shrinkAccepted: true, verdict, archived };
  }
}

/**
 * The canton of a label that is an area of one canton only («Kanton Zürich»,
 * «Thal-Gäu»), or ''. «Zentralschweiz» lies in six and gives none.
 *
 * @param {string} label
 * @returns {string}
 */
function cantonOfAreaLabel(label) {
  const cantons = isAreaLocationLabel(label) ? [...cantonsNamedByLocationLabel(label) || []] : [];
  return cantons.length === 1 ? cantons[0] : '';
}

/**
 * Canton the evidence of an assembled job points to, and the crawler's stamp as
 * far as it still counts against the pin ledger: '' when the published town
 * rules it out. Without that, a job of Fleurier (NE) stamped GE and pinned to a
 * third canton moved to GE in one build and to NE in the next, once the pin
 * agreed with the wrong stamp: two address changes for one correction.
 * `settled` says the ad itself picked the canton among namesakes («5033 Buchs»),
 * which is more than the bare name that `isWeakCantonOnlyLabelOverride` stops.
 *
 * @param {object} job
 * @param {{ crawlerCanton?: string }} options
 * @returns {{ canton: string, crawlerCanton: string, settled: boolean }}
 */
export function inferCantonForAssembledJob(job, { crawlerCanton = '' } = {}) {
  const city = String(job.addressLocality || job.location || '').trim();
  if (city.length < 2 || city === 'CH') return { canton: '', crawlerCanton, settled: false };
  const adText = jobAdText(job);
  const canton = cantonOfAreaLabel(city) || inferCantonFromJobEvidence({
    cityText: city,
    locationText: job.location,
    crawlerCanton,
    sourceLocationCanton: job.sourceLocationCanton,
    adText,
  }) || '';
  const ruledOut = crawlerCantonIsRuledOut({ cityText: city, crawlerCanton, inferredCanton: canton, adText });
  return {
    canton,
    crawlerCanton: ruledOut ? '' : crawlerCanton,
    settled: Boolean(canton) && settledHomonymCanton(city, adText) === canton,
  };
}

/**
 * Decide whether a raw `inferAnyCanton()` result may be used to fill/correct
 * a job's canton. `inferAnyCanton` scans all 26 Swiss cantons (BFS-backed),
 * not just TARGET_CANTONS — the funnel's set of cantons that actually have a
 * live `/cerca-lavoro-<canton>/` URL section (currently all 26, but this is a
 * configured subset, not a given). Filling a job with an off-target canton
 * would silently turn a recognizable orphan-empty job into a harder-to-spot
 * orphan-non-target (canton set, but no URL section to place it in) — worse
 * than leaving it empty. Returns `rawInferred` unchanged if accepted, or
 * `null` if it must be rejected (caller keeps the existing/empty canton).
 * Exported for unit testing.
 *
 * @param {string|null|undefined} rawInferred - raw inferAnyCanton() output.
 * @returns {string|null}
 */
export function acceptInferredCantonForFill(rawInferred) {
  if (!rawInferred) return null;
  return TARGET_CANTONS.includes(rawInferred) ? rawInferred : null;
}

/**
 * A canton-only label ("Ticino", "TI") location string names the canton
 * itself, not a real municipality — it carries no more precision than the
 * canton field it would be overriding. Good enough to FILL an empty canton
 * (see the fill-from-inference comment below — UBS roles posted with
 * location "Ticino" self-heal from canton=""), but not precise enough to
 * OVERRIDE an already-assigned, DIFFERENT canton the crawler recorded.
 *
 * Without this guard, a job whose location field is forged/corrupted to the
 * literal canton name — while its own `canton` field is correct — gets the
 * correct value silently clobbered by this low-precision text match, then
 * frozen there forever by the pin ledger (issue #4570: ETA SA/Swatch Group
 * jobs correctly tagged canton=SO by the crawler, but with
 * location="Ticino", were overwritten to canton=TI here). Exported for unit
 * testing.
 *
 * @param {string} existingCanton - job's canton BEFORE this fix step.
 * @param {string} locationText - job.addressLocality || job.location.
 * @returns {boolean} true if an inferred-from-location canton must be
 *   ignored (not applied) because it's only a bare canton-name match against
 *   a job that already has a different canton on record.
 */
export function isWeakCantonOnlyLabelOverride(existingCanton, locationText) {
  return Boolean(existingCanton) && isCantonOnlyLabel(String(locationText || '').trim());
}

/**
 * Reconcile a job's canton with the canton PIN ledger, and say what the ledger
 * must hold afterwards.
 *
 * The ledger exists to stop the URL section (`/cerca-lavoro-<canton>/<slug>/`)
 * drifting between builds as `inferAnyCanton`'s municipality DB grows. That is
 * a tie-break job: it is only ever the *best available* signal when the record
 * carries no canton of its own.
 *
 * It used to be more than that — the pin won over the job's own `canton`
 * whenever `inferAnyCanton(city)` came back empty, which is the normal outcome
 * for any city BFS doesn't list as a municipality (a hamlet, a resort, a
 * "Remote" placeholder). `Obbürgen` (a village inside Stansstad, NW) is exactly
 * that: Bürgenstock Hotels AG records canton NW on all 39 postings, BFS cannot
 * resolve "Obbürgen", a stale TI pin therefore overwrote NW on every build, and
 * — because a wrong pin was never rewritten — it could never heal (#4838).
 * Measured across `data/jobs/by-crawler/`: **1,188 jobs** in 100+ employers were
 * being relabelled this way, plus 455 where inference already beat the pin but
 * the stale value stayed in the ledger and would take over again the moment the
 * location text degraded.
 *
 * Precedence, highest first — four branches once the job contradicts the pin,
 * decided by WHO contradicts it and how (see inline comments below for the
 * measurements behind each one):
 *   1. crawler-heal — the crawler has spoken, is on-funnel, and disagrees with
 *      the pin: the crawler wins (#4838, galenica). Per-job evidence beats a
 *      stale ledger even when a BFS inference disagrees with the crawler too
 *      — see the trade-off note on that branch below.
 *   2. off-funnel guard — the crawler wrote a non-funnel value ("CH"): never
 *      unlocks the freeze, regardless of what the inference says.
 *   3. freeze on silent/agreeing crawler — the crawler offers no evidence
 *      against the pin, and a lone BFS inference is not per-job evidence on
 *      its own (it re-derives from a municipality DB that grows over time):
 *      freeze to the pin.
 *   4. inference-wins-on-a-third-value — UNLESS a confident inference
 *      converges on a value neither the pin NOR the crawler agree with, in
 *      which case the crawler's agreement with the pin is not independent
 *      confirmation (Jegensdorf) and the inference wins.
 *
 * When the job's own resolved canton contradicts the ledger the ledger is
 * REWRITTEN, so the correction is durable instead of being re-applied (and
 * re-lost) every build. Re-sectioning an already-indexed URL is covered by the
 * cross-canton relocation bridge (#3144, `activeDriftRealPathByCompat` in
 * build-plugins/jobsSeoPagesPlugin.ts), which serves the legacy path as a
 * canonical bridge to the live page.
 *
 * Exported for unit testing.
 *
 * @param {object} args
 * @param {string} args.jobCanton      job's canton AFTER the inference fill step.
 * @param {string|null} args.inferredCanton  accepted `inferAnyCanton` result, or null.
 * @param {string|undefined} args.pinnedCanton  ledger value for this identity.
 * @param {string|undefined} args.crawlerCanton  the crawler's OWN canton field,
 *   captured BEFORE the inference fill step overwrote `jobCanton` — provenance
 *   the branches above need to tell a stale pin (crawler may heal) from a
 *   drifting inference (crawler may not). `undefined` (vs. `''`) means the
 *   caller cannot supply provenance at all; see the note on `crawlerHasSpoken`.
 * @returns {{canton: string, pin: string, outcome: 'pin-frozen'|'pin-agrees'|'pin-corrected'|'pin-added'|'unpinned'}}
 *   `canton` = the canton to emit; `pin` = the value the ledger must hold
 *   (`''` means "do not record a pin for this identity").
 */
export function resolveCantonAgainstPin({ jobCanton, inferredCanton, pinnedCanton, crawlerCanton }) {
  const raw = String(jobCanton || '').toUpperCase().trim();
  const inferred = String(inferredCanton || '').toUpperCase().trim();
  const pinned = String(pinnedCanton || '').toUpperCase().trim();
  // Provenance of the contested canton. `jobCanton` arrives AFTER the inference
  // fill step, so on its own it cannot say whether the value is the crawler's
  // per-job evidence or a BFS guess — and only the former may rewrite a pin.
  // Omitting `crawlerCanton` keeps the pre-#6xxx behaviour (every contradiction
  // rewrites the ledger) — distinct from PASSING an empty string, which means
  // "the crawler was asked and had nothing", a real input the branches below
  // must be able to see.
  const crawlerHasSpoken = crawlerCanton !== undefined;
  const crawlerRaw = String(crawlerCanton || '').toUpperCase().trim();
  const crawler = isTargetCanton(crawlerRaw) ? crawlerRaw : '';
  // A value was WRITTEN but is off-funnel (e.g. "CH", 3 live records) is a
  // different signal than the field being empty: it is proof the crawler's
  // canton detection misfired for this record, not merely silent. Kept
  // distinct from `!crawler` below on purpose.
  const crawlerOffFunnel = crawlerRaw !== '' && !crawler;
  // "A canton of our own" means one the funnel actually serves. A crawler that
  // records the COUNTRY code (`canton: "CH"` — 3 live records) or any other
  // off-funnel value has no URL section to be placed in, so it must neither
  // overrule the ledger nor be written INTO it: doing so would turn a job the
  // pin was placing correctly into an orphan-non-target, the exact outcome
  // `acceptInferredCantonForFill` already prevents on the inference path. Same
  // guard, other input.
  const job = isTargetCanton(raw) ? raw : '';

  if (!pinned) {
    // Only pin a NON-EMPTY canton backed by a confident city inference: pinning
    // "" would freeze the job mis-placed forever, and pinning an unverified
    // value would re-create the stale ledger this function exists to drain.
    if (inferred && job) return { canton: job, pin: job, outcome: 'pin-added' };
    // Nothing better to offer: hand back the value unchanged rather than
    // blanking it — an off-funnel canton with no pin is a crawler bug for the
    // location audit to surface, not something to silently erase here.
    return { canton: raw, pin: '', outcome: 'unpinned' };
  }
  if (!job) {
    // No canton of our own — the pin is the only signal there is. Freeze to it:
    // this is the URL-stability guarantee the ledger was built for.
    return { canton: pinned, pin: pinned, outcome: 'pin-frozen' };
  }
  if (job === pinned) return { canton: job, pin: pinned, outcome: 'pin-agrees' };
  // The job contradicts the ledger. WHO contradicts it, and how, decides the
  // outcome.
  //
  // The crawler's own canton is normally per-job evidence: it comes from the
  // posting or the parser config, so it does not change between builds. When
  // it disagrees with the pin, the pin is usually the stale one — that is
  // #4838 (Obbürgen frozen to a TI pin) and the galenica identity collision
  // (220 non-TI jobs on TI) — and it must heal the ledger.
  //
  // This wins unconditionally over `inferred`, even when `inferred` disagrees
  // with the crawler too — deliberately, not an oversight (test "heals with
  // the CRAWLER value, not `job`, when inference has overwritten job.canton to
  // a THIRD value", tests/canton-pin-crawler-authority.test.ts): #6318 was
  // exactly the opposite bug, a BFS guess overriding a crawler's specific,
  // stable, per-job evidence (Obbürgen, crawler=NW) — letting `inferred` win
  // here whenever it forms a "third value" would silently reopen that
  // regression. Review finding (PR #6364) asked whether the SAME skepticism
  // that protects the agree branch below (a same-crawler self-inconsistency,
  // Jegensdorf) should gate this branch too. Measured 2026-08-24 on the real
  // assembled dataset (25,997 active jobs; instrumented this branch, forced a
  // full non-cached run): of the jobs where this branch fires, exactly ONE has
  // a confident `inferred` that diverges from BOTH crawler and pin —
  // jobs.galenica.com job.id=12692413, city "Seewen" (crawler=SZ, pin=BL
  // stale from the galenica identity collision, inferred=SO). That is not a
  // demonstrated-unreliable crawler like coop-ticino/Jegensdorf (which stamps
  // FIVE different cantons on the identical location, provably self-
  // inconsistent evidence in THIS dataset) — Seewen is a genuinely ambiguous
  // town name shared by a SZ and an SO municipality, so there is no dataset
  // evidence either value is wrong. Given the volume (1 of 25,997) and the
  // absence of the kind of self-inconsistency that justified the agree-branch
  // guard, adding the same guard here would trade a proven, tested fix
  // (#4838/#6318) for an unproven one on a single ambiguous case — not taken.
  // If canton-url-drift-monitor.yml (added alongside this fix) ever shows this
  // branch producing real misclassifications, re-measure from there.
  if (crawlerHasSpoken && !crawlerOffFunnel && crawler && crawler !== pinned) {
    return { canton: crawler, pin: crawler, outcome: 'pin-corrected' };
  }

  // An off-funnel crawler value ("CH", 3 live records) is proof of a crawler
  // bug, not evidence: it must never unlock the freeze, regardless of what
  // the inference says. Pre-existing guard, kept exactly as it was.
  if (crawlerHasSpoken && crawlerOffFunnel) {
    return { canton: pinned, pin: pinned, outcome: 'pin-frozen' };
  }

  // Here the crawler either never spoke, or spoke and AGREES with the pin —
  // either way it offers no evidence AGAINST the pin. A BFS inference is not
  // per-job evidence on its own (it is a lookup of a `location` string the
  // crawler re-extracts every run, against a municipality DB that grows), so
  // when it merely agrees or is silent, freeze:
  //
  // Measured 2026-08-24 on data/all-known-job-slugs (5 of 32 shards, 44,919
  // slugs common to 2026-08-17 and 2026-08-24): 387 slugs — 0.86%/week —
  // changed section, ~10,500 already-indexed URLs per week across the 4
  // locales. Of the 330 with a municipality named in the slug to check
  // against, only 108 moved TOWARDS that municipality's canton: 154 moved
  // away and 68 were lateral, so the churn is noise, not convergence. GSC
  // reported 188,160 URLs in "Page with redirect" on 2026-08-21, ~75% of
  // them job detail pages whose section had moved.
  if (crawlerHasSpoken && (!inferred || inferred === pinned)) {
    return { canton: pinned, pin: pinned, outcome: 'pin-frozen' };
  }

  // But when a confident inference converges on a THIRD value that neither
  // the pin NOR the crawler agree with, freezing anyway is unsafe. Verified
  // 2026-08-24 (tests/canton-ti-misclassification-guard.test.ts, on the real
  // assembled dataset): 5 coopjobs.ch postings at "Jegensdorf" (BE) carried a
  // stale TI pin that a crawler-stamped "TI" merely repeated — "the crawler
  // agrees with the pin" is not independent confirmation when the SAME
  // crawler stamps FIVE different cantons (BE/SG/TI/ZH…) on other postings at
  // the identical location, which is what this dataset shows for Interdiscount
  // postings scraped by coop-ticino. A same-crawler stamp that merely repeats
  // a pin is weaker evidence than a location match that is otherwise
  // unambiguous. Confirmed by diffing against origin/main on the SAME
  // assembled dataset: main passes this guard (2/2); an earlier draft of this
  // fix that froze unconditionally whenever job and crawler agreed did not
  // (5 offenders).
  //
  // This does give up some of the drift protection above whenever the crawler
  // happens to agree with a pin that turns out to be wrong — but the
  // give-up is bounded: a crawler canton is present on 99.6% of live jobs
  // (30,219 of 30,332, data/jobs/by-crawler/*.json, 2026-08-24), so
  // "crawler-canton" being wrong (as opposed to merely absent) is the
  // exception, not the rule this branch has to defend against on every job.
  // A wrong URL section is a redirect; a wrong canton here is a plain
  // misclassification live in production (wrong addressRegion in the
  // JobPosting, AGENTS.md Non-Negotiable #3) — correctness outranks URL
  // stability when the two are in direct conflict, and canton-url-drift-monitor.yml
  // (added alongside this fix) watches whether this trade gives the churn
  // back; if it does, its issue links straight back here.
  return { canton: job, pin: job, outcome: 'pin-corrected' };
}

const SWISS_PC_RE = /^\d{4}$/;

/** BFS valid Swiss postal-code range. */
export function isSwissPostalCode(pc) {
  const s = String(pc || '').trim();
  if (!SWISS_PC_RE.test(s)) return false;
  const n = +s;
  return n >= 1000 && n <= 9658;
}

/**
 * Rescue guard for a job whose primary locality (`addressLocality`/
 * `location`) is neither a known Swiss city nor a canton-only label —
 * likely garbage text (e.g. a company name leaking through a free-text
 * intake field instead of a real location). Trusts the job's own
 * structured `canton` field (not user free text — set/defaulted upstream,
 * e.g. publisher intake) the same way a canton-only label gets a second
 * chance: a Swiss postal code on record, or a real Swiss city named in
 * the description/haystack text. Exported for unit testing.
 *
 * @param {string} canton
 * @param {string|number|null|undefined} postalCode
 * @param {string} haystack - job description text (all locales) + street.
 * @returns {boolean}
 */
export function acceptBadLocalityViaCanton(canton, postalCode, haystack, rescueOptions = {}) {
  if (!isTargetCanton(canton)) return false;
  if (isSwissPostalCode(postalCode)) return true;
  return Boolean(rescueSwissCityFromText(haystack, rescueOptions));
}

/**
 * Description-rescue options for a job whose primary locality is neither a
 * known Swiss city nor a canton-only label (whitelist step 4). When that
 * locality carries no Swiss signal at all — no country word, no canton name or
 * code, no municipality — and the record has no Swiss postal code either, the
 * job is unknown geography, which the owner's rule keeps fail-closed (#9846):
 * "Mississauga", "Penzberg", "Venlo", and also "Baden-Württemberg" on a Ticino
 * record, where the Aargau Baden is only glued to a foreign word. The
 * description may then rescue it only with a city that is not inside a foreign
 * compound, is written as a proper noun, is not the employer's headquarters and
 * is not one entry of a list of sites.
 *
 * @param {string} primaryLoc
 * @param {string|number|null|undefined} postalCode
 * @param {string} [canton] - the record's own canton, see locationFieldHasSwissSignal()
 * @returns {{ foreignContext: boolean, isForeignPlace: (item: string) => boolean }}
 */
export function textRescueOptionsForLocality(primaryLoc, postalCode, canton) {
  const knownGeography = locationFieldHasSwissSignal(primaryLoc, canton, {
    includeOfficialLocality: true,
  }) || isSwissPostalCode(postalCode);
  return { foreignContext: !knownGeography, isForeignPlace: isLocationExplicitlyForeign };
}

// Match: 5-digit ZIP within ~40 chars of an unambiguous foreign-country
// word. Avoids false positives on lone numbers in tax/salary text.
const FOREIGN_ADDRESS_RE = /\b\d{5}\b[\s\S]{0,40}?\b(?:Italy|Italia|Italie|Italien|France|Frankreich|Francia|Germany|Deutschland|Allemagne|Germania|Austria|Österreich|Autriche|Spagna|España|Spain|Espagne|Portugal|United Kingdom|UK\b|Belgium|Belgio|Belgien|Belgique|Netherlands|Nederland|Pays-Bas)\b/i;

/**
 * A location field can be an office list rather than the job's locality
 * ("Paris, Geneva, London"). Once an English/French/German exonym is added to
 * the Swiss whitelist, blindly extracting the first Swiss token would make
 * that list look like a Swiss address. Keep the existing description-rescue
 * path for such mixed lists; a single foreign segment is enough to make the
 * field ambiguous, while "Geneva, Switzerland" remains a valid decorated
 * Swiss locality.
 */
function locationFieldContainsForeignSegment(value = '') {
  return String(value || '')
    .split(/[,;|/]/)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .some((segment) => isLocationExplicitlyForeign(segment));
}

/**
 * Whether a town, with or without its canton marker («Rossens FR»), lies in a
 * canton according to the official directories.
 *
 * @param {string} place
 * @param {string} canton
 * @returns {boolean}
 */
function placeIsInCanton(place, canton) {
  const bare = place.replace(new RegExp(`\\s*\\(?\\b${canton}\\)?$`), '');
  return [place, bare].some((name) => (
    isKnownSwissMunicipalityInCanton(name, canton, { allowOfficialLocality: true })
  ));
}

/**
 * The town a location field names. Half of a double name is that place («Biel»
 * on a Bernese record is Biel/Bienne, not the hamlet in Valais), and a canton
 * spelled out next to the town decides between two («Basel-Pratteln, Kanton
 * Basel-Landschaft»). '' when the field is an area, or names no town.
 *
 * @param {string} label
 * @param {string} [canton]
 * @returns {string}
 */
function townInLocationField(label, canton = '') {
  if (isAreaLocationLabel(label)) return '';
  const town = swissCityFromLocationField(label, canton);
  if (!town) return doubleNamedLocality(label);
  const spelledOut = label.split(/[,;/|()]/).filter((part) => isAreaLocationLabel(part));
  const [declared] = spelledOut.length === 1 ? cantonsNamedByLocationLabel(spelledOut[0]) : [];
  if (declared && !placeIsInCanton(town, declared)) return swissCityOfCantonInLocationField(label, declared) || town;
  if (!canton || placeIsInCanton(town, canton)) return town;
  return doubleNamedLocality(town, canton) || town;
}

/**
 * Whether the label lists several places and `town` is one of them: «Basel oder
 * Bern», «Region Bremgarten / Affoltern am Albis».
 *
 * @param {string} label
 * @param {string} town
 * @returns {boolean}
 */
function labelListsTown(label, town) {
  const parts = label.split(/[,;/|&]|\s[-–]\s|\s(?:oder|und|ou|et|or|and|o|e)\s/i).map(normalizeSwissTargetLocationText);
  return parts.length > 1 && parts.includes(normalizeSwissTargetLocationText(town));
}

/**
 * Whether the label already names `town`, in any of its spellings: «Bern
 * (Wankdorf)» names Wankdorf, «Geneva, Switzerland» Genève, «Affoltern a.A»
 * Affoltern am Albis. The text then only completes the label.
 *
 * @param {string} label
 * @param {string} labelTown the town read from the label
 * @param {string} town
 * @returns {boolean}
 */
function labelNamesTown(label, labelTown, town) {
  const bare = normalizeSwissTargetLocationText(town.replace(/\s*\(?\b[A-Z]{2}\)?$/, ''));
  return ` ${normalizeSwissTargetLocationText(label)} `.includes(` ${bare} `)
    || bare.startsWith(`${normalizeSwissTargetLocationText(labelTown)} `)
    || normalizeSwissTargetLocationText(structuredExonymTown(labelTown)) === bare;
}

/**
 * Whether the label itself writes the canton of its town: «Mendrisio, TI»,
 * «Mendrisio, Kanton Tessin», «6850 Mendrisio». Such a label is complete: a
 * record stamped with another canton is then wrong, and no town of that canton
 * in the text can move the job there.
 *
 * @param {string} label
 * @param {string} town the town read from the label
 * @returns {boolean}
 */
function labelWritesItsCanton(label, town) {
  const areas = label.split(/[,;/|()]/).filter((part) => isAreaLocationLabel(part));
  const spelledOut = areas.length === 1 ? [...cantonsNamedByLocationLabel(areas[0])] : [];
  const written = cantonNamedByLocation(label)
    || (spelledOut.length === 1 ? spelledOut[0] : '')
    || settledHomonymCanton(town, label);
  return Boolean(written) && placeIsInCanton(town, written);
}

/**
 * Whether a town read in the ad's text may place a job whose label says less:
 * inside the area the label names, or announced as the area of the work.
 * «Kanton Aargau» plus «mit dem Zug schnell in Zürich» stays in Aargau, while
 * «Grossraum Niedergösgen, SO» under the same label is where the job is.
 *
 * @param {string} town
 * @param {string} label
 * @param {string} text
 * @returns {boolean}
 */
function textTownFitsLabel(town, label, text) {
  const area = cantonsNamedByLocationLabel(label);
  if (!area || [...area].some((canton) => placeIsInCanton(town, canton))) return true;
  const name = town.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:\\b(?:Gross)?raum|\\bRegion)\\s+${name}(?!\\p{L})`, 'iu').test(text);
}

/**
 * The town of the record's own postal code, for a label that is one of the
 * employer's buildings («Hirslanden Clinique des Grange», 1224, GE): a town of
 * another canton in the text then names something else (the clinic, Grangettes).
 *
 * @param {object} job
 * @param {string} label
 * @returns {string}
 */
function townOfEmployerBuilding(job, label) {
  const employer = normalizeSwissTargetLocationText(job.company).split(' ')[0];
  const words = normalizeSwissTargetLocationText(label).split(' ');
  if (employer.length < 5 || words.length < 2 || !words.includes(employer)) return '';
  const place = resolveSwissPostalCodePlace(job.postalCode);
  return place?.canton === job.canton ? place.locality : '';
}

/**
 * Restore a concrete per-posting locality before the Swiss whitelist runs.
 *
 * Dedicated crawlers attach `_targetScope` when they have already selected a
 * physical workplace for the posting. A stale slice can still carry an
 * aggregate `addressLocality`/`location` from an older crawl; letting the
 * whitelist reduce that aggregate with description text (or a later canton
 * marker) makes the structured locality disagree with the crawler's own
 * primary target. Adapter seed metadata is deliberately excluded: it describes
 * the crawl entry point, not this posting.
 *
 * Only a target scope that resolves to a known Swiss locality in its declared
 * canton is accepted. No first-match or free-text fallback is allowed here.
 *
 * @param {object} job
 * @returns {boolean} whether the structured locality was repaired
 */
function reconcileVerifiedTargetScopeLocality(job) {
  const scope = job?._targetScope;
  if (!scope || scope.type === 'adapter_seed_meta') return false;

  const scopeCanton = String(scope.canton || '').trim().toUpperCase();
  const scopeLocation = String(scope.location || '').trim();
  if (!isTargetCanton(scopeCanton) || !scopeLocation) return false;

  const scopedLocality = swissCityFromLocationField(scopeLocation, scopeCanton);
  if (!scopedLocality || !isKnownSwissMunicipalityInCanton(scopedLocality, scopeCanton, {
    allowOfficialLocality: true,
  })) return false;

  const alreadyAligned = String(job.addressLocality || '').trim() === scopedLocality
    && String(job.addressRegion || '').trim().toUpperCase() === scopeCanton;
  if (alreadyAligned) return false;

  job.addressLocality = scopedLocality;
  job.addressRegion = scopeCanton;
  return true;
}

/**
 * Foreign filter + Swiss-municipality whitelist of the assembly, as a pure
 * function over the deduped jobs. Mutates the locality of a job the whitelist
 * rescues (step 4) and returns the survivors with per-reason counts plus the
 * full dropped rows. The dropped rows are retained by the caller for the
 * expired archive; filtering an indexed job must never silently delete its
 * soft-landing page.
 *
 * Jobs in explicitly foreign locations (London, Luxembourg, Singapore, etc.)
 * should not appear on the Swiss job board, so they are dropped before they
 * reach the frontend or static page generation.
 *
 * The blacklist only catches jobs whose location *string* names a known
 * foreign place. Swatch Group's Italian retail jobs slipped through because
 * the crawler hardcoded `location: "Ticino"`, `postalCode: "6500"`,
 * `addressCountry: "CH"` (all forged HQ defaults) while the actual city
 * ("Forte dei Marmi, 55042") only appeared in the description body. Hence the
 * whitelist:
 *   1. Negative signal first: if the description body contains explicit
 *      foreign markers (5-digit postal codes — Italian/DE/FR format — next to
 *      a country word like "Italy/Italia/Italie"), drop. This overrides any
 *      potentially-forged metadata fields.
 *   2. Positive signal: primary location must resolve to a known Swiss
 *      municipality (BFS dataset, 2,110 entries + aliases). A canton-only
 *      label ("Ticino", "TI") needs a Swiss anchor: Swiss postal code on the
 *      record OR a known Swiss city of ≥4 chars in description.
 *
 * @param {object[]} jobs
 * @returns {{ jobs: object[], foreignCount: number, droppedBadSwissCity: number, droppedCantonOnlyNoCity: number, droppedForeignAddress: number, dropped: Array<{ job: object, reason: string }> }}
 */
export function applySwissLocationGate(jobs) {
  const dropped = [];
  const foreignFiltered = jobs.filter((job) => {
    const loc = String(job.addressLocality || job.location || '');
    if (isLocationExplicitlyForeign(loc)) {
      dropped.push({ job, reason: 'foreign-location' });
      return false;
    }
    return true;
  });
  const foreignCount = jobs.length - foreignFiltered.length;

  let droppedBadSwissCity = 0;
  let droppedCantonOnlyNoCity = 0;
  let droppedForeignAddress = 0;
  const swissValidated = foreignFiltered.filter((job) => {
    // A verified per-posting target is stronger than a stale aggregate
    // locality. Apply it after the explicit foreign-location filter so a
    // mixed foreign list cannot be hidden by the repair.
    reconcileVerifiedTargetScopeLocality(job);
    const haystack = `${job.description || ''} ${job.descriptionByLocale?.it || ''} ${job.descriptionByLocale?.en || ''} ${job.descriptionByLocale?.de || ''} ${job.descriptionByLocale?.fr || ''} ${job.streetAddress || ''}`;

    // (1) Strong negative: description body explicitly states a foreign
    // address (5-digit ZIP next to a non-Swiss country name). Drop even
    // if metadata fields claim Switzerland — those are likely forged.
    if (FOREIGN_ADDRESS_RE.test(haystack)) {
      droppedForeignAddress++;
      dropped.push({ job, reason: 'foreign-address-in-description' });
      return false;
    }

    const primaryLoc = String(job.addressLocality || job.location || '').trim();
    if (!primaryLoc) {
      dropped.push({ job, reason: 'missing-locality' });
      return false;
    }

    // (2) Strong positive: primary location names a known Swiss city. The
    // record's canton disambiguates BFS names stored as "City (XX)"
    // (Bremgarten, Gossau, Altdorf, …); omitting it caused the false-negative
    // class measured on 2026-10-05.
    if (isKnownSwissCity(primaryLoc, job.canton)) {
      // Official locality directories also contain quarters/sub-localities
      // (e.g. Estavayer-le-Lac). Keep the published schema at the canonical
      // municipality level, as the decorated-locality path already does.
      const canonicalLocality = swissCityFromLocationField(primaryLoc, job.canton);
      if (canonicalLocality) {
        job.addressLocality = canonicalLocality;
        job.location = canonicalLocality;
      }
      return true;
    }

    // (3) Canton-only labels need a Swiss anchor.
    // The canton keyword table deliberately remains conservative for parsers
    // and free text. An explicit locality field is stronger evidence: the
    // official postal directory rescues real localities such as Biel that are
    // also used as a canton keyword, without weakening isCantonOnlyLabel()
    // for source parsers that must reject a bare canton-like label. Let those
    // field values continue into step (4), where stale-canton reconciliation
    // can still prefer a city named in the job's own-canton description.
    if (isCantonOnlyLabel(primaryLoc) && !isKnownSwissLocationFieldToken(primaryLoc, job.canton)) {
      if (isSwissPostalCode(job.postalCode)) return true;
      // Look for a real Swiss city in the description. rescueSwissCityFromText
      // is the single source of truth for description scanning: it applies both
      // the ≥4-char rule and the everyday-word blocklist. Calling the raw
      // findSwissCityInText here used to bypass the blocklist, which is exactly
      // how "alle"/"rolle" descriptions anchored non-Swiss postings.
      if (rescueSwissCityFromText(haystack)) return true;
      droppedCantonOnlyNoCity++;
      dropped.push({ job, reason: 'canton-only-without-anchor' });
      return false;
    }

    // (4) primaryLoc is neither a known city nor a canton-only label —
    // likely a decorated locality or garbage (e.g. a company name leaking
    // through a free-text intake field). A Swiss-signed decorated locality is
    // authoritative on its own: `Switzerland (Mex)` must not depend on a
    // description or postal code. Mixed office lists remain ambiguous so a
    // Swiss exonym cannot mask a foreign segment.
    const listedLocalityCity = townInLocationField(primaryLoc, job.canton);
    const mixedForeignLocality = locationFieldContainsForeignSegment(primaryLoc);
    const directLocalityCity = !mixedForeignLocality
      && (locationFieldHasSwissSignal(primaryLoc, job.canton, {
        includeOfficialLocality: true,
      }) || listedLocalityCity === doubleNamedLocality(primaryLoc))
      ? listedLocalityCity
      : '';
    if (directLocalityCity) {
      // A stale canton can coexist with a real Swiss locality in the field
      // (the Roche replay has Rotkreuz on a BS record). If the description
      // explicitly names a city owned by that record canton, retain the
      // established rescue result; otherwise the authoritative field wins.
      //
      // Both sides are judged on the town itself. The label as published
      // («Kantonsspital Münsterlingen», «Mendrisio, TI», «2540 Grenchen») is
      // no town of any canton, and a town of another canton named in the text
      // (St. Gallen, Oerlikon, Sion) is no reason to move the workplace. A
      // label that lists several towns leaves the choice to the text, and one
      // that writes its own canton («Mendrisio, TI») leaves none.
      const textCity = rescueSwissCityFromText(haystack);
      const labelIsDecorated = !isKnownSwissMunicipalityInCanton(primaryLoc, job.canton, {
        allowOfficialLocality: true,
      });
      const labelIsElsewhere = Boolean(job.canton) && !placeIsInCanton(directLocalityCity, job.canton)
        && !labelWritesItsCanton(primaryLoc, directLocalityCity);
      if (textCity && (
        labelListsTown(primaryLoc, textCity)
        || (placeIsInCanton(textCity, job.canton)
          && (labelIsElsewhere || (labelIsDecorated && labelNamesTown(primaryLoc, directLocalityCity, textCity))))
      )) {
        job.addressLocality = textCity;
        job.location = textCity;
        markLocationDerivedFromVacancyText(job);
        return true;
      }
      job.addressLocality = directLocalityCity;
      job.location = directLocalityCity;
      return true;
    }

    // Give the structured `canton` field the same second chance as a
    // canton-only label. When primaryLoc carries no Swiss signal it is
    // unknown geography, and the description rescue runs with the
    // foreign-context guards (#9846).
    const rescueOptions = textRescueOptionsForLocality(primaryLoc, job.postalCode, job.canton);
    // An area inside the record's canton («Kanton Zürich» on ZH) is a declared
    // Swiss workplace even without a postal code or a town.
    const declaresOwnArea = Boolean(job.canton) && cantonOfAreaLabel(primaryLoc) === job.canton;
    if (declaresOwnArea || acceptBadLocalityViaCanton(job.canton, job.postalCode, haystack, rescueOptions)) {
      // Sanitize: never ship the garbage primaryLoc verbatim — it would
      // leak into the JobPosting schema, sitemap slug, and search/filter
      // UI (e.g. Hirslanden Arbeitsort leak: "Bern - Futsal Minerva…
      // Besetzung per: 1").
      //
      // Order matters. Prefer a city recovered from primaryLoc ITSELF: the
      // field usually still contains the true city with a suffix that stopped
      // isKnownSwissCity from matching the whole string ("Geneva, Switzerland",
      // "Baden, Aargau", "Luzern / hybrid", "2540 Grenchen Phone"). The
      // description is a much weaker signal and is only consulted when the
      // locality yields nothing — reaching for it first is what published
      // Geneva postings as Root (LU) and Baden postings as Alle (JU).
      //
      // No blocklist on primaryLoc: an explicit locality field naming "Rolle"
      // or "Fully" is a location the author typed on purpose. The blocklist
      // exists for free-text description scanning only.
      const area = mixedForeignLocality || listedLocalityCity ? null : cantonsNamedByLocationLabel(primaryLoc);
      const cityFromLocalityField = mixedForeignLocality
        ? ''
        : listedLocalityCity || (area && placeInTitle(job.title, area)?.town) || '';
      const cityInVacancyText = cityFromLocalityField
        ? ''
        : rescueSwissCityFromText(haystack, {
          ...rescueOptions,
          ...(mixedForeignLocality && listedLocalityCity
            ? { skipTokens: new Set([normalizeSwissTargetLocationText(listedLocalityCity)]) }
            : {}),
        });
      const elsewhere = Boolean(cityInVacancyText) && !placeIsInCanton(cityInVacancyText, job.canton);
      const cityOfBuilding = elsewhere ? townOfEmployerBuilding(job, primaryLoc) : '';
      const cityFromVacancyText = cityOfBuilding
        || (elsewhere && !mixedForeignLocality && !textTownFitsLabel(cityInVacancyText, primaryLoc, haystack))
        ? ''
        : cityInVacancyText;
      const rescuedCity = cityFromLocalityField || cityOfBuilding || cityFromVacancyText;
      if (rescuedCity) {
        job.addressLocality = rescuedCity;
        job.location = rescuedCity;
        if (cityFromVacancyText) markLocationDerivedFromVacancyText(job);
      }
      return true;
    }

    // Neither a known Swiss city, canton-only label, nor an anchored
    // canton — likely a non-Swiss locality that escaped the explicit-
    // foreign blacklist (e.g. small Italian town).
    droppedBadSwissCity++;
    dropped.push({ job, reason: 'unknown-locality' });
    return false;
  });
  return { jobs: swissValidated, foreignCount, droppedBadSwissCity, droppedCantonOnlyNoCity, droppedForeignAddress, dropped };
}

/**
 * Detect boilerplate descriptions in a set of jobs.
 *
 * @param {object[]} jobs       - Array of job objects
 * @param {string}   crawlerKey - Company key for logging
 * @returns {{ boilerplateJobs: Array<{slug:string, title:string, reason:string, totalWords:number, uniqueWords:number}>, totalJobs:number, boilerplateCount:number, ratio:number }}
 */
export function detectBoilerplateDescriptions(jobs, crawlerKey) {
  const boilerplateJobs = [];
  let eligibleCount = 0;

  for (const job of jobs) {
    // Parser health is measured on the SOURCE text the parser produced.
    // A job crawled from a German/French source with SKIP_AI_TRANSLATION=1 can
    // have a real source description but an empty or stale IT locale until
    // translate-pending fills it — that is a translation backlog, not a
    // parser failure. Prefer the declared source-locale slot, then the
    // authoritative top-level parser field, before considering translated
    // locale fallbacks. This keeps the guard's purpose (catch parsers that
    // silently emit nothing/boilerplate) without hard-failing whole CH-wide
    // crawls on untranslated-yet jobs (Coop 95% false-positive, run 27381349097).
    const sourceLocale = String(job.sourceLang || '').trim();
    const desc =
      String(job.descriptionByLocale?.[sourceLocale] || '').trim() ||
      String(job.description || '').trim() ||
      String(job.descriptionByLocale?.it || '').trim() ||
      String(job.descriptionByLocale?.de || '').trim() ||
      String(job.descriptionByLocale?.en || '').trim() ||
      String(job.descriptionByLocale?.fr || '').trim();
    if (!desc) {
      // A translation-backlog marker must never hide a missing source.
      eligibleCount++;
      boilerplateJobs.push({
        slug: job.slug || job.title || 'unknown',
        title: job.title || '',
        reason: 'empty_description',
        totalWords: 0,
        uniqueWords: 0,
      });
      continue;
    }

    const totalWords = desc.split(/\s+/).filter(Boolean).length;

    // Condition A: >=2 marker phrases AND no content headings
    let markerCount = 0;
    for (const phrase of BOILERPLATE_MARKER_PHRASES) {
      if (desc.includes(phrase)) markerCount++;
    }
    if (BOILERPLATE_MARKER_REGEX.test(desc)) markerCount++;

    const hasContentHeadings = CONTENT_HEADINGS_RE.test(desc);

    if (markerCount >= 2 && !hasContentHeadings) {
      // Evaluate source health before honoring needsRetranslation: the marker
      // is a parser failure, not a translation-backlog condition.
      eligibleCount++;
      boilerplateJobs.push({
        slug: job.slug || job.title || 'unknown',
        title: job.title || '',
        reason: 'marker_phrases',
        totalWords,
        uniqueWords: totalWords, // not computed for marker match
      });
      continue;
    }

    // Condition B: low unique content after removing marker substrings
    let cleaned = desc;
    for (const phrase of BOILERPLATE_MARKER_PHRASES) {
      cleaned = cleaned.replaceAll(phrase, '');
    }
    cleaned = cleaned.replace(BOILERPLATE_MARKER_REGEX, '');
    const uniqueWords = cleaned.split(/\s+/).filter(w => w.length > 0).length;

    if (uniqueWords < MIN_UNIQUE_WORDS) {
      // Same separation as above for a short/boilerplate source. A queued job
      // is exempt only when its source text itself is healthy.
      eligibleCount++;
      boilerplateJobs.push({
        slug: job.slug || job.title || 'unknown',
        title: job.title || '',
        reason: 'low_unique_words',
        totalWords,
        uniqueWords,
      });
      continue;
    }

    if (job.needsRetranslation) continue;
    eligibleCount++;
  }

  const ratio = eligibleCount > 0 ? boilerplateJobs.length / eligibleCount : 0;

  return {
    boilerplateJobs,
    totalJobs: eligibleCount,
    boilerplateCount: boilerplateJobs.length,
    ratio,
  };
}

/**
 * Whether a detectBoilerplateDescriptions() report represents a SYSTEMIC
 * boilerplate failure — i.e. a signal reliable enough to hard-fail the
 * crawler run — as opposed to one or two naturally-short descriptions on a
 * low-volume crawler crossing the ratio threshold by chance.
 *
 * Requires BOTH the ratio to meet BOILERPLATE_THRESHOLD AND an absolute
 * sample-size floor (>= BOILERPLATE_MIN_ELIGIBLE eligible jobs and
 * >= BOILERPLATE_MIN_COUNT boilerplate jobs). See the floor constants above
 * for rationale (issue #3254).
 *
 * @param {{ratio:number, boilerplateCount:number, totalJobs:number}} report
 * @returns {boolean}
 */
/**
 * A `low_unique_words` description this close to the floor is a SHORT
 * description, not an absent one.
 *
 * `MIN_UNIQUE_WORDS` stays 30 and still flags/warns: what changes here is only
 * what counts as evidence that the PARSER broke. The two populations measured
 * on the crawler-group runs of 2026-09-18 do not overlap and are not close:
 *
 *   posta-svizzera-centro-regionale (group 08, run 35351265455)
 *     5/5 low_unique_words at 27, 28, 28, 29, 29 unique words — real prose
 *     ("Zusteller:in Briefe und Pakete", an apprenticeship ad). Its own slice
 *     holds 211 jobs with a MEDIAN of 163 unique words and only 3 below the
 *     floor, so the crawler is bimodal and the eligible sample (5 of 211,
 *     because fresh discoveries are excluded) happened to be all-terse. 100%
 *     ratio, whole crawler bricked, group red.
 *
 *   csd-engineers (group 05, run 35350952957)
 *     10/12 low_unique_words at 6, 8, 8, 9, 9, 9, 10, 10, 10, 11 unique words —
 *     the synthesized `<title> — CSD ENGINEERS, <city>` placeholder, i.e. no
 *     description at all.
 *
 * 11 against 27 is a 2.45x separation with NO observed value in between, so
 * the band sits at 60% of the floor (18) with >=5 words of margin on each
 * side. Above it the systemic verdict stops counting the job; the job is still
 * reported, and marker-phrase or empty descriptions are untouched at any
 * length — which is why artificialy (10/12 `marker_phrases` at 24-27 unique
 * words) keeps failing.
 */
const MARGINAL_UNIQUE_WORDS_FLOOR = Math.ceil(MIN_UNIQUE_WORDS * 0.6);

/**
 * A short-but-real description: `low_unique_words` within the marginal band.
 *
 * @param {{reason?:string, uniqueWords?:number}} job
 * @returns {boolean}
 */
export function isMarginallyTerseDescription(job) {
  return job?.reason === 'low_unique_words'
    && Number.isFinite(Number(job?.uniqueWords))
    && Number(job.uniqueWords) >= MARGINAL_UNIQUE_WORDS_FLOOR;
}

export function isSystemicBoilerplateFailure(report) {
  // Callers that pass only the aggregate (the #3254 floor tests, and any
  // consumer that kept the documented `{ratio, boilerplateCount, totalJobs}`
  // shape) keep the exact pre-existing verdict: without the per-job reasons
  // there is nothing to discriminate on, and inventing one would be worse
  // than the ratio.
  const jobs = Array.isArray(report?.boilerplateJobs) ? report.boilerplateJobs : null;
  const count = jobs
    ? jobs.filter((job) => !isMarginallyTerseDescription(job)).length
    : report.boilerplateCount;
  const ratio = jobs
    ? (report.totalJobs > 0 ? count / report.totalJobs : 0)
    : report.ratio;
  return (
    ratio >= BOILERPLATE_THRESHOLD &&
    count >= BOILERPLATE_MIN_COUNT &&
    report.totalJobs >= BOILERPLATE_MIN_ELIGIBLE
  );
}

/**
 * Remove confirmed-boilerplate jobs from the array about to be persisted.
 *
 * Mirrors the sibling thin-source quarantine in dedicated-crawler-common.mjs
 * (validateDedicatedLocaleCoverage's `quarantineSlugs`/non-systemic path,
 * L4248-4265): below the systemic floor the guard must not hard-fail the
 * run (see isSystemicBoilerplateFailure), but confirmed marker-phrase
 * boilerplate must still never reach the committed dataset. GDPR/privacy-
 * notice boilerplate (BOILERPLATE_MARKER_PHRASES, e.g. "Pursuant to
 * Article 13") easily runs past 50 words, long enough to sail past the
 * build's <50-word sitemap/noindex filter — the only other safety net — so
 * warn-and-keep would let it publish and get indexed indefinitely on a
 * permanently low-volume crawler.
 *
 * ONLY quarantines reason === 'marker_phrases' (Condition A). Condition B
 * (`low_unique_words`, <30 words) is deliberately EXCLUDED: it's the exact
 * pattern this guard's own sample-size floor exists to protect (issue
 * #3254, Diakoniewerk "Berufsbildnerin" — a legitimate naturally-short
 * description from a JS-only ATS detail page that lands on either side of
 * the 30-word threshold run to run). Condition B jobs are by construction
 * <30 words, already below the build's <50-word noindex/sitemap-exclude
 * filter, so quarantining them adds zero SEO protection while silently and
 * permanently dropping real short listings with no GitHub issue filed.
 *
 * @param {object[]} jobs
 * @param {Array<{slug:string, reason:string}>} boilerplateJobs - bpReport.boilerplateJobs
 * @returns {object[]} jobs with the marker-phrase boilerplate entries dropped
 */
export function quarantineBoilerplateJobs(jobs, boilerplateJobs) {
  const markerPhraseJobs = (boilerplateJobs || []).filter(bj => bj.reason === 'marker_phrases');
  if (markerPhraseJobs.length === 0) return jobs;
  const quarantineSlugs = new Set(markerPhraseJobs.map(bj => bj.slug));
  return jobs.filter(j => !quarantineSlugs.has(j?.slug || j?.title || 'unknown'));
}

/**
 * Create or update a GitHub Issue for a boilerplate guard failure.
 * Best-effort: failures are logged but do not suppress the guard error.
 */
function _createBoilerplateGuardIssue(crawlerKey, report) {
  try {
    // Check for existing open issue. execFileSync passes argv directly to gh
    // (no shell), so job titles/slugs embedded in the body below can't be
    // interpreted as shell syntax (backticks, $(), etc. — see shrink-guard sibling).
    const searchResult = execFileSync(
      'gh',
      ['issue', 'list', '--label', 'parser-broken', '--state', 'open', '--search', crawlerKey, '--json', 'number,title', '--limit', '5'],
      { encoding: 'utf8', timeout: 15000, maxBuffer: GH_EXEC_MAX_BUFFER },
    ).trim();

    const existing = JSON.parse(searchResult || '[]');
    const existingIssue = existing.find(i => i.title?.includes(`[parser-health] ${crawlerKey}`));

    const dateStr = new Date().toISOString();
    const ratioPercent = Math.round(report.ratio * 100);

    if (existingIssue) {
      // Add comment to existing issue
      execFileSync(
        'gh',
        [
          'issue',
          'comment',
          String(existingIssue.number),
          '--body',
          `Updated: ${dateStr} — still detecting ${report.boilerplateCount}/${report.totalJobs} boilerplate jobs.`,
        ],
        { encoding: 'utf8', timeout: 15000, maxBuffer: GH_EXEC_MAX_BUFFER },
      );
      console.log(`📋 Updated existing issue #${existingIssue.number}`);
    } else {
      // Create new issue
      const jobsTable = report.boilerplateJobs
        .slice(0, 20)
        .map((j, i) => `| ${i + 1} | ${j.title} | ${j.slug} | ${j.uniqueWords} | ${j.reason} |`)
        .join('\n');

      const body = `## Parser Health Alert

**Crawler:** ${crawlerKey}
**Boilerplate ratio:** ${ratioPercent}% (${report.boilerplateCount}/${report.totalJobs} jobs)
**Threshold:** 50%
**Run:** ${dateStr}

### Affected jobs

| # | Job title | Slug | Unique words | Reason |
|---|-----------|------|-------------|--------|
${jobsTable}

### Investigation checklist

- [ ] Check if the source site changed its HTML structure
- [ ] Review the parser at \`scripts/lib/${crawlerKey}-job-parser.mjs\`
- [ ] Compare parser selectors with current page structure
- [ ] Fix the parser and re-run: \`node scripts/update-${crawlerKey}-jobs.mjs\``;

      execFileSync(
        'gh',
        [
          'issue',
          'create',
          '--title',
          `[parser-health] ${crawlerKey}: ${report.boilerplateCount}/${report.totalJobs} jobs have boilerplate-only descriptions`,
          '--label',
          'parser-broken',
          '--label',
          'automated',
          '--body',
          body,
        ],
        { encoding: 'utf8', timeout: 15000, maxBuffer: GH_EXEC_MAX_BUFFER },
      );
      console.log(`📋 Created new GitHub Issue for ${crawlerKey}`);
    }
  } catch (err) {
    console.warn(`⚠️  [boilerplate-guard] GitHub Issue creation failed: ${err.message}`);
  }
}

function _createShrinkGuardIssue(crawlerKey, report) {
  try {
    // execFileSync passes argv directly to gh (no shell), so a job title or
    // slug containing backticks/$() can't be executed as a shell command
    // (this is what previously caused "Permission denied" on a script path
    // embedded in the markdown body, see issues #3544/#3468).
    const searchResult = execFileSync(
      'gh',
      ['issue', 'list', '--label', 'parser-broken', '--state', 'open', '--search', crawlerKey, '--json', 'number,title', '--limit', '5'],
      { encoding: 'utf8', timeout: 15000, maxBuffer: GH_EXEC_MAX_BUFFER },
    ).trim();

    const existing = JSON.parse(searchResult || '[]');
    const existingIssue = existing.find(i => i.title?.includes(`[parser-health] ${crawlerKey}`));

    const dateStr = new Date().toISOString();
    const ratioPercent = Math.round(report.ratio * 100);

    if (existingIssue) {
      execFileSync(
        'gh',
        [
          'issue',
          'comment',
          String(existingIssue.number),
          '--body',
          `Updated: ${dateStr} — slice shrunk again: ${report.newCount}/${report.priorCount} jobs (${ratioPercent}% of prior).`,
        ],
        { encoding: 'utf8', timeout: 15000, maxBuffer: GH_EXEC_MAX_BUFFER },
      );
      console.log(`📋 Updated existing issue #${existingIssue.number}`);
    } else {
      const body = `## Parser Health Alert — silent data loss

**Crawler:** ${crawlerKey}
**Shrink:** ${report.newCount}/${report.priorCount} jobs (${ratioPercent}% of prior baseline)
**Threshold:** below ${Math.round(SHRINK_GUARD_RATIO * 100)}% of a baseline of ${SHRINK_GUARD_MIN_BASELINE}+ jobs
**Run:** ${dateStr}

The write was refused — the prior slice on disk was kept, no data was lost.

### Investigation checklist

- [ ] Check if the source site returned a degraded/error page or empty pagination
- [ ] Review the parser at \`scripts/lib/${crawlerKey}-job-parser.mjs\`
- [ ] Compare parser selectors with current page structure
- [ ] If the shrink is legitimate (real listing count drop), re-run with \`SKIP_SHRINK_GUARD=1 node scripts/update-${crawlerKey}-jobs.mjs\``;

      execFileSync(
        'gh',
        [
          'issue',
          'create',
          '--title',
          `[parser-health] ${crawlerKey}: slice would shrink to ${ratioPercent}% of prior (${report.newCount}/${report.priorCount})`,
          '--label',
          'parser-broken',
          '--label',
          'automated',
          '--body',
          body,
        ],
        { encoding: 'utf8', timeout: 15000, maxBuffer: GH_EXEC_MAX_BUFFER },
      );
      console.log(`📋 Created new GitHub Issue for ${crawlerKey}`);
    }
  } catch (err) {
    console.warn(`⚠️  [shrink-guard] GitHub Issue creation failed: ${err.message}`);
  }
}

/**
 * Cross-locale NEAR-duplicate title detector (#3509).
 *
 * A failed/partial AI translation can return the source-language title almost
 * verbatim (e.g. a FR title that is 90% Italian with only a trailing noun
 * translated). The exact-equality duplicate check misses it, the wrong-language
 * word list rarely covers domain-specific vocabulary, and the page then serves
 * a source-language <title>/H1/JSON-LD title next to a localized
 * description+slug.
 *
 * Heuristic: accent-normalized significant tokens (len ≥ 4); when ≥70% of the
 * source-title tokens survive verbatim in the candidate title AND the source
 * title has ≥5 significant tokens, the "translation" is still the source text.
 * Short titles are deliberately excluded — brand/proper-noun tokens dominate
 * them (legitimately untranslated) and the exact-equality rule already covers
 * the fully-identical case.
 *
 * @param {string} candidate - Localized title under test (locale ≠ sourceLang)
 * @param {string} source    - Source-language title
 * @returns {boolean}
 */
export function isNearDuplicateLocalizedTitle(candidate, source) {
  const tokens = (text) => String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);
  const src = [...new Set(tokens(source))];
  if (src.length < 5) return false;
  const cand = new Set(tokens(candidate));
  const shared = src.filter((w) => cand.has(w)).length;
  return shared / src.length >= 0.7;
}

/**
 * Write a per-crawler jobs slice.
 *
 * Migrated crawlers call this instead of writing directly to data/jobs.json.
 * The assembler reads these slices and merges them into the global file.
 *
 * @param {string} crawlerKey   - Normalised company key (e.g. 'coop', 'galenica')
 * @param {object[]} jobs       - Array of job objects discovered in this run
 * @param {object} [options]
 * @param {boolean} [options.preserveExistingSlugs] - Re-pin active slug fields
 *   and their history after every writer hardening pass. Use only when a
 *   metadata correction must not rename already-published vacancy URLs.
 * @param {boolean} [options.skipShrinkGuard] - Bypass the anti-shrink guard
 *   for THIS write only. Reserved for callers that have already verified,
 *   deterministically, that a shrink (including to zero) is a real
 *   correction rather than a degraded/failed scrape — e.g. a brand-identity
 *   re-filter that found real content this run but confirmed none of it
 *   belongs to this company (see scripts/update-swatchgroup-jobs.mjs,
 *   issue #4866). Do not use to paper over an actual parser regression.
 * @param {boolean} [options.skipOwnershipGuard] - Bypass the duplicate-identity
 *   guard (issue #6759) for THIS write only. Reserved for a deliberate
 *   hand-over, where this crawler is MEANT to take vacancies from the key that
 *   currently holds them; the reconciler does not need it, since it writes
 *   slices directly. Env equivalent: SKIP_OWNERSHIP_GUARD=1.
 * @param {boolean} [options.deferShrinkGuardIssue] - Internal: defer creation
 *   of the shrink issue until `writeJobsCrawlerSliceVerified` has corroborated
 *   the removal. The anti-shrink refusal itself is never bypassed.
 * @param {object[]} [options.observedJobs] - Rows returned by this run's
 *   successful source fetch; only matching persisted rows get a fresh
 *   `crawledAt` heartbeat. Declare it when the slice can carry rows this run
 *   did NOT see without marking them (`crawlerMissStreak`); an empty array
 *   declares a write that observed nothing. When it is omitted the write
 *   itself is the observation: every active row (not grace, not expired)
 *   whose heartbeat the writer owns gets a fresh `crawledAt`
 *   (lib/job-observation-heartbeat.mjs), so no crawler can persist an active
 *   vacancy without one.
 * @param {unknown[]} [options.housekeepingProof] - Definitive route-preserving
 *   evidence for every removed job when accepting a source-verified shrink or
 *   a deliberate thin-source quarantine. Internal callers only; unproven
 *   removals remain blocked by the byte guard.
 * @param {boolean} [options.forbidRetirement] - Partial detail runs may upsert
 *   only while every prior posting keeps its exact identity.
 * @param {(jobs: object[]) => void} [options.validateFinalJobs] - Synchronous,
 *   read-only assertion before writing the prepared active slice or archive.
 * @param {boolean} [options.divertSpontaneous] - Default true: titles of a
 *   spontaneous application leave the vacancies for the channel data. Pass
 *   `false` only for a source that is not a crawl (the paid publisher ads).
 * @param {object[]} [options.jyskRequisitionHandoffs] - JYSK-only exact requisition handoffs
 *   whose route coverage is rechecked on the final writer payload.
 * @param {boolean} [options.skipRetiredArchive] - Internal: the verified
 *   wrapper already archived ALL the measured removals at its evidence
 *   boundary; prevents the retry write from duplicating that archive call.
 * @param {object[]} [options.callerArchivedJobs] - Internal: the removals the
 *   caller archives itself right after this write; the writer archives the rest.
 */
/**
 * The description as writeJobsCrawlerSlice stores it: artifact clean-up, then
 * line-start bullet recovery, both idempotent. One helper for the in-place
 * normalization and for the views that judge a record before it runs.
 */
function writtenDescriptionText(text) {
  return normalizeDescriptionBullets(cleanCrawlerArtifacts(text));
}

/** A copy of `job` whose descriptions read as writeJobsCrawlerSlice will store them. */
function withWrittenDescriptions(job) {
  if (!job || typeof job !== 'object') return job;
  const view = { ...job };
  if (typeof job.description === 'string' && job.description) {
    view.description = writtenDescriptionText(job.description);
  }
  if (job.descriptionByLocale && typeof job.descriptionByLocale === 'object') {
    view.descriptionByLocale = Object.fromEntries(
      Object.entries(job.descriptionByLocale).map(([locale, text]) => [
        locale,
        typeof text === 'string' && text ? writtenDescriptionText(text) : text,
      ]),
    );
  }
  return view;
}

/** Same identity evidence the build reads (build-plugins/shared/jobArchiveEvidence.ts). */
function hasArchivedTitle(entry) {
  const nonblank = (value) => typeof value === 'string' && value.trim().length > 0;
  return nonblank(entry?.title) || Object.values(entry?.titleByLocale || {}).some(nonblank);
}

/** Every locale route (current and history) the rows answer on. */
function routeKeysOf(rows) {
  const routes = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const route of localeRouteKeys(row)) routes.add(route);
  }
  return routes;
}

/** Whether `job` answers on a locale route that is not in `heldRoutes`. */
function hasUnheldRoute(job, heldRoutes) {
  return [...localeRouteKeys(job)].some((route) => !heldRoutes.has(route));
}

/**
 * Rows of the previous run that a slice write retires: no written row carries
 * their identity (`resolveJobDiffKey`) and at least one of their locale routes
 * (current + previous slugs) is answered neither by a written row nor by a row
 * handed to another crawler key. A renamed posting keeps its id, and a
 * collapsed duplicate carries all its routes over, so neither is retired.
 * Sharing ONE slug with a live row is not enough: store chains reuse a generic
 * slug across dozens of postings, and the other routes of the dropped one would
 * be lost (Denner, wave 10df597a2d5 of 2026-11-28).
 *
 * @param {object[]|null} priorJobs  The slice of the previous run.
 * @param {object[]} writtenJobs      The rows this write persisted.
 * @param {object[]} [handedOverJobs] Rows the ownership guard moved away.
 * @returns {object[]}
 */
export function retiredSliceRows(priorJobs, writtenJobs, handedOverJobs = []) {
  if (!Array.isArray(priorJobs) || priorJobs.length === 0) return [];
  const liveRows = [...(Array.isArray(writtenJobs) ? writtenJobs : []), ...(handedOverJobs || [])];
  const liveKeys = new Set(
    liveRows.filter((job) => job && typeof job === 'object').map(resolveJobDiffKey).filter(Boolean),
  );
  const liveRoutes = routeKeysOf(liveRows);
  return priorJobs.filter((job) => {
    if (!job || typeof job !== 'object' || !job.slug) return false;
    const key = resolveJobDiffKey(job);
    if (key && liveKeys.has(key)) return false;
    return hasUnheldRoute(job, liveRoutes);
  });
}

/**
 * Archive the rows a slice write retired into the crawler's expired slice.
 * Never fatal: this runs inside the crawler cron, where a throw abandons the
 * whole run, and the slice itself is already written. A failure is logged
 * with its cause so the missing archive records stay visible.
 */
function archiveRetiredSliceRows(crawlerKey, priorJobs, writtenJobs, handedOverJobs, callerArchivedKeys) {
  const retired = retiredSliceRows(priorJobs, writtenJobs, handedOverJobs)
    .filter((job) => !callerArchivedKeys.has(shrinkJobKey(job)));
  if (retired.length === 0) return 0;
  try {
    // A slug the archive already holds with a title, with every route of the
    // row held by the archive or by a live row, was archived by the caller's own
    // step (template pipeline, housekeeping, corroborated shrink) or by a
    // previous write of this run: rewriting it would only move its expiredAt
    // forward. The slug alone proves nothing: a posting revived and dropped
    // again meets its older record, which lacks the routes gained since.
    // Read through readJsonFile (#18272) and fail closed: an archive that
    // exists but cannot be read must not reach archiveRemovedJobsToSlice,
    // whose own reader starts from `[]` on a parse error and would rewrite
    // the slice with only this run's rows.
    // Monolith + `<key>.shard-NNN.json` (expired-slice-store.mjs); throws on
    // an unreadable or non-array file.
    const existingArchive = readExpiredSliceRows(crawlerKey, { dir: EXPIRED_SLICES_DIR });
    const archivedWithTitle = new Set(
      existingArchive
        .filter((entry) => entry?.slug && hasArchivedTitle(entry))
        .map((entry) => entry.slug),
    );
    const heldRoutes = routeKeysOf([...existingArchive, ...writtenJobs, ...(handedOverJobs || [])]);
    const missing = retired.filter(
      (job) => !archivedWithTitle.has(job.slug) || hasUnheldRoute(job, heldRoutes),
    );
    if (missing.length === 0) return 0;
    const archived = archiveRemovedJobsToSlice(missing, crawlerKey, { activeJobs: writtenJobs });
    console.log(
      `  📦 Retired ${retired.length} row(s) from ${crawlerKey}: ${archived} new archive record(s) → `
        + `data/jobs/expired/by-crawler/${crawlerKey}.json (expired soft-landing, not the unverified stub).`,
    );
    return archived;
  } catch (err) {
    // A slice past the push-safety ceiling must stop the run with its own
    // message (assert-file-size-ceiling.mjs), not surface later as a push
    // GitHub rejects.
    if (err?.code === 'FILE_SIZE_CEILING') throw err;
    console.error(
      `  ❌ ${crawlerKey}: ${retired.length} retired row(s) NOT archived (${err?.message || err}) — `
        + 'their URLs will be served as unverified stubs until backfill-expired-from-history runs.',
    );
    return 0;
  }
}

export function writeJobsCrawlerSlice(crawlerKey, jobs, options = {}) {
  if (!crawlerKey || typeof crawlerKey !== 'string') {
    throw new TypeError('writeJobsCrawlerSlice: crawlerKey must be a non-empty string');
  }
  if (!Array.isArray(jobs)) {
    throw new TypeError('writeJobsCrawlerSlice: jobs must be an array');
  }

  // The writer is the final common funnel for dedicated and legacy callers.
  // Capture the previous slice here as a safety net for callers that did not
  // pass through readExistingCrawlerJobs/seedCrawlerSlicesFromDataJobs. The
  // raw previous-run registry is first-write-wins, so this never reads the
  // current run's seeded or written slice as a baseline.
  const slicePath = path.join(JOBS_SLICES_DIR, `${crawlerKey}.json`);
  recordPreviousRunSlice(slicePath);

  // ── Spontaneous applications leave the vacancies here ─────────────────
  // «Candidatura spontanea» is an application container, not an opening. The
  // template pipeline and mergeAndDeduplicate already take it out (same
  // function); ~120 runners write their slice through this funnel without
  // passing from either, so the rule is applied once more at the entrance:
  // with no spontaneous title in `jobs` nothing below changes. The caller's
  // array is not touched. `seenInFeed` follows the heartbeat convention: with a
  // declared observation only the rows the fetch returned count; otherwise a
  // row in grace (`crawlerMissStreak > 0`) was not seen by this run.
  // `divertSpontaneous: false` is for a source that is not a crawl (the paid
  // publisher ads): its titles are the advertiser's own listing.
  let spontaneous = { kept: jobs, diverted: [], channels: 0 };
  // An attribution repair has its own projected archive and proof: not diverted.
  if (options.divertSpontaneous !== false && typeof options.projectArchiveRow !== 'function') {
    const declaredKeys = Array.isArray(options.observedJobs)
      ? new Set(options.observedJobs.flatMap(observationIdentityKeys))
      : null;
    spontaneous = divertSpontaneousJobs(jobs, {
      sourceCrawler: crawlerKey,
      isSeenInFeed: (job) => (declaredKeys
        ? observationIdentityKeys(job).some((key) => declaredKeys.has(key))
        : !(Number(job?.crawlerMissStreak) > 0)),
    });
    if (spontaneous.diverted.length > 0) {
      jobs = spontaneous.kept;
      console.log(
        `  📨 ${crawlerKey}: ${spontaneous.diverted.length} spontaneous-application entr${spontaneous.diverted.length === 1 ? 'y' : 'ies'} `
        + `left the vacancies for the channel data (${spontaneous.channels} employer(s)).`,
      );
    }
  }
  // Proof for the removals this entrance caused, and only for them.
  const spontaneousProofFor = (removed) => (spontaneous.diverted.length > 0
    ? buildSpontaneousHousekeepingProof(removed, spontaneous.diverted, shrinkJobKey)
    : []);

  // ── Upstream normalization (write-time) ───────────────────────────────
  // Harden location + backfill safe metadata defaults BEFORE any downstream
  // gate so corrupted location strings never reach the assemble-time Swiss
  // whitelist (the biggest dropper). Idempotent with the assemble-time net.
  // Only refresh crawledAt for rows this run's successful source fetch saw;
  // retained jobs in a partial slice are not proof of current liveness. A
  // caller that declares its observation (`observedJobs`) is taken at its
  // word. Otherwise the successful write is the observation of the active rows
  // it carries: grace rows (`crawlerMissStreak > 0`) are the crawler's own
  // "not seen this run" mark and stay unstamped, and a heartbeat a crawler sets
  // at fetch time is left to it. Without this default 39 crawlers persisted
  // 1.544 active vacancies with no crawledAt at all (2026-11-10), which no
  // age-out ever reached.
  const observedCrawledAtRefreshed = Array.isArray(options.observedJobs)
    ? stampObservedCrawledAt(jobs, options.observedJobs)
    : stampWriterObservedCrawledAt(jobs);
  const norm = normalizeParsedJobsForSlice(jobs);
  if (observedCrawledAtRefreshed > 0 || norm.locationFixed > 0 || norm.localityBackfilled > 0 || norm.regionDefaulted > 0 || norm.sourceGeographyReconciled > 0 || norm.urlNormalized > 0 || norm.applyUrlBackfilled > 0 || norm.countryEvidenceCanonicalized > 0 || norm.emptyCountryEvidenceRemoved > 0 || norm.streetAddressResolved > 0 || norm.validThroughResolved > 0 || norm.streetAddressToEnrich > 0) {
    console.log(`  🧭 Upstream normalize: observed crawledAt refreshed ${observedCrawledAtRefreshed}, location cleaned ${norm.locationFixed}, addressLocality backfilled ${norm.localityBackfilled}, addressRegion defaulted ${norm.regionDefaulted}, source geography reconciled ${norm.sourceGeographyReconciled}, streetAddress resolved ${norm.streetAddressResolved} (to-enrich ${norm.streetAddressToEnrich}), validThrough resolved ${norm.validThroughResolved}, country evidence canonicalized ${norm.countryEvidenceCanonicalized}, empty country evidence removed ${norm.emptyCountryEvidenceRemoved}, url absolutized ${norm.urlNormalized}, applyUrl backfilled ${norm.applyUrlBackfilled}`);
  }

  // Quality gate: flag jobs where any locale has content in the wrong language.
  // Checks: (1) wrong-language words in titles/slugs, (2) cross-locale title duplicates.
  const _LANG_WORDS = {
    it: new Set('assemblaggio,imballo,imballaggio,collaudo,edile,cantiere,geometra,impiegato,impiegata,responsabile,tecnico,tecnica,ingegnere,manutenzione,magazzino,produzione,qualita,logistica,vendita,pulizia,operaio,operaia,conduttore,conduttrice,contabile,elettricista,meccanico,meccanica,direttore,direttrice,gestione,amministrazione,segretario,segretaria,cuoco,cuoca,cameriere,cameriera,operatore,operatrice,educatore,educatrice,infermiere,infermiera,fisioterapista,caporeparto,servizio,ricercatore,ricercatrice,architetto,laboratorio,metrologia,saldatore,fresatore,tornitore,verniciatore,falegname,muratore,idraulico,giardiniere,autista,magazziniere,addetto,addetta,apprendista,collaboratore,collaboratrice,specialista,descrizione,mansioni,requisiti,candidato,principali'.split(',')),
    de: new Set('mitarbeiter,mitarbeitende,aufgaben,bewerbung,bewerben,arbeitsort,anfallenden,unternehmen,lernender,lehrjahr,detailhandel,kassieren,filiale,filialen,qualifikationsverfahren,ferien,ausbildung,angebot,beschreibung,stellenangebot,verantwortungsvolles,einsatzbereitschaft,teamgeist,karriere,arbeitsbeginn,pensum,vollzeit,teilzeit,berufserfahrung,anforderungen,voraussetzungen,leistung,entlohnung,schulung,weiterbildung,pflegefachfrau,pflegefachmann,systemgastronomie,diatkoch'.split(',')),
    fr: new Set('responsable,candidature,postuler,emploi,salaire,formation,recrutement,disponibilite,competences,qualifications,experience,horaires,contrat,entreprise,taches,principales,description,auxiliaire'.split(',')),
    // English words that are distinctively English and should not appear in IT/DE/FR job titles
    en: new Set('responsibilities,requirements,qualifications,applications,deadline,teamwork,fulltime,parttime,employment,vacancy,benefits,workplace,colleagues,onboarding,outstanding,performance,accountability'.split(',')),
  };
  const _getWords = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/).filter(w => w.length > 5);
  // For title checks: flag if ≥2 wrong-language words found.
  // For slug checks: stricter threshold (≥3) because slugs are short and share more tokens.
  const _hasWrongLangWords = (text, locale, threshold = 2) => {
    const words = _getWords(text);
    for (const [lang, wordSet] of Object.entries(_LANG_WORDS)) {
      if (lang === locale) continue;
      if (words.filter(w => wordSet.has(w)).length >= threshold) return true;
    }
    return false;
  };
  let flagged = 0;
  // #3509 throttle: the near-duplicate detector uncovers a LARGE latent
  // backlog (measured 2026-07-04: ~1.5k jobs across 268 slices whose non-source
  // titles are still mostly source-language text). Flagging them all at once
  // would drop ~6% of job URLs from the sitemap in one deploy and swamp the
  // relocalize queue (RELOCALIZE_MAX_JOBS defaults to 200/day). Cap near-dup
  // flags per slice write so the backlog drains gradually (cap x staggered
  // crawler runs/day inflow, close to the relocalize drain rate) while NEW
  // partial translations are still caught within a few runs. Exact-duplicate
  // and wrong-language-word flags stay uncapped (existing behavior). Override
  // for a deliberate owner-driven backfill: NEAR_DUP_TITLE_FLAG_CAP=<n>.
  const nearDupFlagCap = Number.parseInt(process.env.NEAR_DUP_TITLE_FLAG_CAP || '3', 10);
  let nearDupFlagged = 0;
  for (const job of jobs) {
    // Skip already-flagged and jobs the pipeline gave up on (relocalize sets
    // localeMismatchSuppressed after repeated failed retranslation runs) —
    // re-flagging suppressed jobs is what kept the backlog looping.
    if (job.needsRetranslation || job.localeMismatchSuppressed) continue;
    const sl = job.sourceLang || 'it';
    const titles = job.titleByLocale || {};
    let needsFlag = false;
    for (const locale of ['it', 'en', 'de', 'fr']) {
      if (!titles[locale]) continue;
      // Cross-locale duplicate: title identical to source-language title
      if (locale !== sl && titles[locale] === titles[sl]) { needsFlag = true; break; }
      // Cross-locale NEAR-duplicate (#3509): a partially-translated title keeps
      // most source-language tokens verbatim (observed: FR title 90% Italian
      // with only the trailing lab name translated) — the exact-equality check
      // above misses it and the page ships a source-language <title>/H1/
      // JSON-LD title next to a localized description+slug.
      if (locale !== sl && nearDupFlagged < nearDupFlagCap
        && isNearDuplicateLocalizedTitle(titles[locale], titles[sl])) {
        needsFlag = true; nearDupFlagged++; break;
      }
      // Wrong-language words in title
      if (_hasWrongLangWords(titles[locale], locale)) { needsFlag = true; break; }
      // Wrong-language words in slug
      if (locale !== 'it' && _hasWrongLangWords((job.slugByLocale?.[locale] || '').replace(/-/g, ' '), locale, 3)) { needsFlag = true; break; }
    }
    if (needsFlag) { job.needsRetranslation = true; flagged++; }
  }
  if (flagged > 0) console.log(`🔍 Quality gate: flagged ${flagged} jobs with wrong-language content${nearDupFlagged > 0 ? ` (${nearDupFlagged} near-duplicate titles, cap ${nearDupFlagCap}/run)` : ''}`);

  // ── Crawler flags on unchanged, complete records (RETRANS-FLAG, 2026-10-04) ──
  // Every flagger above and upstream (localization with SKIP_AI_TRANSLATION,
  // hardenJobLocaleFields, the word-list gate just run) re-judges translations
  // the previous crawl already published. translate-pending clears any flag on
  // a record that passes isIncomplete() before translating it, so such a flag
  // is erased unrepaired one run later and re-raised on the next crawl — 98,7%
  // of the 9.223 flags of the 2026-09-26 wave had unchanged source text. Keep
  // a flag only when it is not new, the source text changed, or the
  // translations are incomplete; see lib/crawler-retranslation-baseline.mjs.
  // The baseline is the slice as this process first read it, or an explicit
  // `options.retranslationBaseline` (records or snapshot) from the caller.
  let retranslationBaseline = null;
  {
    // The line is printed whenever this slice carries flags, not only when some
    // are dropped: on 2026-10-14 Senevita kept 91 flags on unchanged, complete
    // records and the log said nothing, so the rule that kept them was unknown.
    let baseline = options.retranslationBaseline ?? getRetranslationBaseline(crawlerKey);
    if (!baseline) {
      // A missing slice is a valid empty previous snapshot: every incoming
      // record is new and its flag remains kept. An invalid slice is null and
      // must stay unknown/fail-closed instead of being guessed as new.
      const previousJobs = previousRunSliceJobs(slicePath);
      if (Array.isArray(previousJobs)) {
        recordRetranslationBaseline(crawlerKey, previousJobs);
        baseline = getRetranslationBaseline(crawlerKey);
      }
    }
    retranslationBaseline = baseline;
    if (!baseline) {
      const flagged = jobs.filter((job) => job?.needsRetranslation === true).length;
      if (flagged > 0) {
        console.log(
          `  🧮 Retranslation flags: ${flagged} kept, no baseline recorded for ${crawlerKey} `
            + `(classification: baseline-unavailable=${flagged}; source changed/incomplete/already flagged/new=unknown)`,
        );
      }
    } else {
      // Completeness is judged on the record as this writer will store it:
      // the description clean-up below runs after this point. On the raw
      // crawl, a repeated paragraph makes the description longer than its
      // source-locale slot and isIncomplete reads a missing translation
      // (2026-10-15, Senevita live: 192 of 207 records incomplete raw, 0 of
      // those 192 once cleaned; the run kept 103 flags as «incomplete»).
      const retrans = dropSpuriousRetranslationFlags(jobs, baseline, {
        isIncomplete: (job) => isIncomplete(withWrittenDescriptions(job)),
      });
      if (retrans.flagged > 0) {
        console.log(
          `  🧮 Retranslation flags: dropped ${retrans.dropped}/${retrans.flagged} raised on unchanged, complete records `
            + `(kept: ${retrans.keptSourceChanged} source changed, ${retrans.keptIncomplete} incomplete, `
            + `${retrans.keptAlreadyFlagged} already flagged, ${retrans.keptNoBaseline} new, `
            + `${retrans.keptUnattributed} unknown identity)`,
        );
      }
    }
  }

  // Boilerplate guard: detect parsers that silently fell back to generic descriptions.
  if (!process.env.SKIP_BOILERPLATE_GUARD) {
    const visibleJobs = jobs.filter((job) => !isEmployerAttributionHeld(job));
    const bpReport = detectBoilerplateDescriptions(visibleJobs, crawlerKey);
    const systemic = isSystemicBoilerplateFailure(bpReport);

    if (bpReport.boilerplateCount > 0 && !systemic) {
      for (const bj of bpReport.boilerplateJobs) {
        console.log(`[boilerplate-guard] ${bj.slug}: ${bj.reason} (${bj.uniqueWords} unique words)`);
      }
      if (bpReport.ratio >= BOILERPLATE_THRESHOLD) {
        console.warn(
          `⚠️  [boilerplate-guard] ${crawlerKey}: ${bpReport.boilerplateCount}/${bpReport.totalJobs} jobs (${(bpReport.ratio * 100).toFixed(0)}%) meet the boilerplate ratio, ` +
          `but the eligible sample is below the reliability floor (needs >=${BOILERPLATE_MIN_ELIGIBLE} eligible jobs and >=${BOILERPLATE_MIN_COUNT} boilerplate jobs to be a systemic signal) — not failing the run. ` +
          `A genuine parser regression shows up across many jobs, not one or two naturally-short ones.`
        );
      }
      // Non-systemic: quarantine the marker-phrase boilerplate jobs from the
      // slice rather than only warning (mirrors dedicated-crawler-common.mjs's
      // quarantineSlugs on its non-systemic path — see quarantineBoilerplateJobs
      // above, which deliberately excludes low_unique_words). The good jobs
      // (including legitimate naturally-short low_unique_words ones) still
      // commit unchanged.
      const beforeQuarantine = jobs.length;
      const kept = new Set(quarantineBoilerplateJobs(visibleJobs, bpReport.boilerplateJobs));
      jobs = jobs.filter((job) => isEmployerAttributionHeld(job) || kept.has(job));
      if (jobs.length < beforeQuarantine) {
        console.warn(
          `🧹 [boilerplate-guard] ${crawlerKey} quarantined ${beforeQuarantine - jobs.length} marker-phrase boilerplate job(s) from the slice (${beforeQuarantine} → ${jobs.length}) — never persisted/indexed.`
        );
      }
    }

    if (systemic) {
      console.error(`\n🚨 Boilerplate guard FAILED for ${crawlerKey}`);
      console.error(`   ${bpReport.boilerplateCount}/${bpReport.totalJobs} jobs (${(bpReport.ratio * 100).toFixed(0)}%) have boilerplate-only descriptions\n`);
      console.error('   Affected jobs:');
      for (const bj of bpReport.boilerplateJobs) {
        console.error(`   - ${bj.title} [${bj.reason}, ${bj.uniqueWords} unique words]`);
      }
      _createBoilerplateGuardIssue(crawlerKey, bpReport);
      throw new Error(`[boilerplate-guard] ${crawlerKey}: ${bpReport.boilerplateCount}/${bpReport.totalJobs} jobs (${(bpReport.ratio * 100).toFixed(0)}%) have boilerplate-only descriptions — threshold is ${(BOILERPLATE_THRESHOLD * 100).toFixed(0)}%`);
    }
  }

  const hardened = hardenJobsWithStructuredSalary(jobs);

  // Repair recoverable malformed UTF-8 before the crawler slice is persisted.
  // Ambiguous fragments stay in the source slice and receive
  // needsRetranslation so the queue can inspect them; the assembly copy drops
  // those unresolved values before publication.
  const writeTimeMojibakeRepairs = hardened.jobs.reduce(
    (count, job) => count + repairJobMojibakeInPlace(job),
    0,
  );
  if (writeTimeMojibakeRepairs > 0) {
    console.log(`  🔤 Encoding normalize: repaired ${writeTimeMojibakeRepairs} malformed job text field(s)`);
  }

  // offensive_repair (K7): a translated title/slug that introduces an offensive
  // term the employer's title lacks goes back to the source language before the
  // slice is persisted; the old slug stays as a 301.
  const sliceOffensive = repairOffensiveJobsInPlace(hardened.jobs);
  if (sliceOffensive.records > 0) {
    console.log(`  🛡️  offensive_repair: ${sliceOffensive.records} records, ${sliceOffensive.slugs} slugs (${crawlerKey})`);
  }

  // ── Truncated "St" locality heal (issue #1158) ────────────────────────
  // A bare "St"/"St." addressLocality is a textContent artifact (e.g.
  // "St. Moritz" split on the period). It must never reach the committed
  // by-crawler slice / JSON-LD. hardenJobsRichResultsData heals the AGGREGATE
  // data/jobs.json, but each crawler's slice is written here from its own
  // payload and bypassed that pass — so new crawls kept re-leaking bare "St"
  // (corpus-invariant guard, repeated main-red). Heal per-record (HQ/URL/slug)
  // + same-site consensus before the slice is persisted; records with no
  // recoverable signal keep the bare token and are surfaced as a warning.
  const stHeal = healTruncatedStLocalities(hardened.jobs);
  if (stHeal.healed > 0) {
    console.log(`  🏙️  St-locality heal: recovered full city for ${stHeal.healed} truncated "St"/"St." job(s)`);
  }
  if (stHeal.deferred > 0) {
    console.warn(`  ⚠️  St-locality: ${stHeal.deferred} job(s) left bare "St"/"St." (no recoverable signal — manual review)`);
  }

  // Per-locale safety net: only strip a previousSlug if it matches the SAME
  // locale's active slug. Cross-locale matches are preserved for bridge pages.
  for (const job of hardened.jobs) {
    cleanPreviousSlugsPerLocale(job);
  }

  // ── Description structure normalization ───────────────────────────────
  // Parsers that wrap their HTML stripping in a `normalizeSpace`-style helper
  // collapse the `\n` markers that `stripHtml` produced for `<li>` items
  // (`\n• `) into single spaces, leaving inline bullets like "... • foo • bar"
  // that the audit's `hasStructuredContent` (`/^\s*[-•*]\s/m`) cannot detect.
  // Centralizing the bullet-recovery step here means every crawler benefits
  // without each parser having to remember to call it. Applied to both the
  // source description and every locale-specific translation. Idempotent.
  // Apply both normalization passes: cleanCrawlerArtifacts (drops empty bolds,
  // separator lines, dedups paragraphs) runs FIRST so the bullet-recovery step
  // sees clean line boundaries. Both are idempotent.
  for (const job of hardened.jobs) {
    if (typeof job.description === 'string' && job.description) {
      const normalized = writtenDescriptionText(job.description);
      if (normalized !== job.description) job.description = normalized;
    }
    if (job.descriptionByLocale && typeof job.descriptionByLocale === 'object') {
      for (const [locale, text] of Object.entries(job.descriptionByLocale)) {
        if (typeof text !== 'string' || !text) continue;
        const normalized = writtenDescriptionText(text);
        if (normalized !== text) job.descriptionByLocale[locale] = normalized;
      }
    }
  }

  // ── firstSeenAt backfill ──────────────────────────────────────────────
  // Carry forward firstSeenAt from existing slice; fall back to crawledAt
  // (the original discovery time) for genuinely new jobs.
  fs.mkdirSync(JOBS_SLICES_DIR, { recursive: true });
  const existingSlice = fs.existsSync(slicePath) ? readJson(slicePath) : null;
  // The slice the previous run committed. In the dedicated-runner path the
  // seed (seedCrawlerSlicesFromDataJobs) has already replaced the file on disk
  // with this run's working set, so `existingSlice` would compare the run
  // with itself: the record taken before the seed is the one to compare with
  // (lib/crawler-previous-run-slice.mjs). Every check below that carries
  // something over from the previous run, or measures this run against it,
  // reads `priorJobs`: firstSeenAt and postedDate carry-forward, the
  // prev-slug safety net, the anti-shrink guard, the slug-identity restore
  // and the admission threshold. Without a record it is the file on disk, as
  // before. Measured over 7 days of crawler-group commits (234.900 continuing
  // jobs) while these checks read the seeded file: 1.789 firstSeenAt moved and
  // 1.527 postedDate moved later; reproduced, together with a 40→5 collapse
  // the shrink guard let through, in tests/scripts/assemble-translation-hold.
  const previousRunJobs = previousRunSliceJobs(slicePath);
  const priorJobs = previousRunJobs ?? (Array.isArray(existingSlice?.jobs) ? existingSlice.jobs : null);
  // The slice this process started from, kept untouched for the summary
  // partition (scripts/lib/crawler-summary-partition.mjs). Only the first
  // write of a key in a process defines it, so later writes skip the copy.
  // Its own parse: the checks below may hand prior objects on to the jobs
  // being written, and the partition must compare two independent sets.
  const beforeJobsForSummary = publishedSliceFor(crawlerKey)
    ? null
    : (previousRunSliceJobs(slicePath) ?? structuredClone(Array.isArray(existingSlice?.jobs) ? existingSlice.jobs : []));
  const previousSliceRaw = (options.housekeepingProof || spontaneous.diverted.length > 0) && fs.existsSync(slicePath)
    ? fs.readFileSync(slicePath, 'utf8')
    : null;
  const existingFirstSeen = new Map();
  // ── postedDate churn guard (#1720 item 4) ─────────────────────────────
  // Listing-only parsers without a source date set `postedDate: new Date()…`
  // on every run (decathlon, implenia, liebherr + ~90 siblings). Without a
  // carry-forward the JobPosting.datePosted "ringiovanisce" each crawl —
  // a misleading freshness signal for Google Jobs and pure diff noise on the
  // dataset. Capture the prior slice's postedDate per stable identity and,
  // for jobs that already existed, keep the EARLIER of (prior, new) so a
  // re-crawl never moves datePosted forward. A genuinely-newer source date
  // (parser read a real value) is still respected because we only pin DOWN,
  // never up; brand-new jobs keep their fresh date untouched. Centralized
  // here (not in 90 parsers) so the whole class is fixed by-construction.
  const existingPostedDate = new Map();
  const existingPostingEvidence = new Map();
  let expiredSlice;
  try {
    expiredSlice = readExpiredSliceRows(crawlerKey, { dir: EXPIRED_SLICES_DIR });
  } catch {
    expiredSlice = [];
  }
  const firstSeenHistory = carryForwardFirstSeenAt(hardened.jobs, {
    existingJobs: priorJobs || [],
    archivedJobs: Array.isArray(expiredSlice) ? expiredSlice : [],
  });
  // The carry-forward key. A stable identity shared by several postings (a
  // crawler that writes the listing page as every job's URL — Galenica,
  // État de Vaud, …) names a page, not a posting: keyed on it, every NEW
  // posting inherited the firstSeenAt/postedDate of whichever prior posting
  // was indexed last, so it was never "new" for the CompanyAlert sender. Such
  // an identity falls back to the posting's own id (scripts/lib/first-seen-history.mjs).
  const carryKey = (job) => {
    const identity = buildStableJobIdentity(job);
    if (!identity || !firstSeenHistory.ambiguousIdentities.has(identity)) return identity;
    const id = String(job?.id ?? '').trim();
    return id ? `id:${id}` : '';
  };
  for (const ej of (priorJobs || [])) {
    const identity = carryKey(ej);
    if (!identity) continue;
    if (ej.firstSeenAt) existingFirstSeen.set(identity, ej.firstSeenAt);
    if (ej.postedDate) existingPostedDate.set(identity, ej.postedDate);
    existingPostingEvidence.set(identity, ej);
  }
  if (firstSeenHistory.restored > 0 || firstSeenHistory.suppressed > 0) {
    console.log(
      `  🕰️ firstSeenAt history: restored ${firstSeenHistory.restored}, `
      + `suppressed legacy reintroduction ${firstSeenHistory.suppressed}`,
    );
  }
  const now = new Date().toISOString();
  for (const job of hardened.jobs) {
    const identity = carryKey(job);
    if (!job.firstSeenAt && !firstSeenHistory.suppressedJobs.has(job)) {
      job.firstSeenAt = (identity && existingFirstSeen.get(identity)) || job.crawledAt || now;
    }
    const previousPosting = identity ? existingPostingEvidence.get(identity) : undefined;
    if (hasPostingDateProvenance(job) || hasPostingDateProvenance(previousPosting)) {
      Object.assign(job, mergeSourcePostingDates(previousPosting, job));
    } else if (identity && job.postedDate) {
      const prior = existingPostedDate.get(identity);
      // Pin to the earliest known posting date for the same job (date-only
      // lexicographic compare is correct for ISO YYYY-MM-DD strings).
      if (prior && String(prior).slice(0, 10) < String(job.postedDate).slice(0, 10)) {
        job.postedDate = prior;
      }
    }
  }

  // `firstSeenAt` is carried/backfilled above, after the write-time location
  // pass. Resolve the bounded deadline once more here so a newly discovered
  // active listing still has `validThrough` in this same persisted slice.
  // Subsequent writes reuse this fixed first-seen date; only a refreshed
  // `crawledAt` from an actual successful observation can extend the window.
  let deadlineResolvedAfterFirstSeen = 0;
  const deadlineClock = new Date(now);
  for (const job of hardened.jobs) {
    const deadline = resolveActiveJobPostingDeadline(job, deadlineClock);
    if (!deadline.validThrough) continue;
    if (deadline.validThrough !== job.validThrough || deadline.validThroughSource !== job.validThroughSource) {
      deadlineResolvedAfterFirstSeen++;
    }
    job.validThrough = deadline.validThrough;
    job.validThroughSource = deadline.validThroughSource;
  }
  if (deadlineResolvedAfterFirstSeen > 0) {
    console.log(`  🗓️ JobPosting deadline resolved after firstSeenAt backfill: ${deadlineResolvedAfterFirstSeen}`);
  }

  // ── Final-state duplicate collapse (opt-in, #20424) ────────────────────
  // A runner that collapses reposts before this writer sees records whose
  // address, description and first-seen date are not final: this funnel then
  // resolves the street, normalizes the body and carries firstSeenAt forward.
  // Measured 2026-11-28: 22 Coop groups (same title, store and body under two
  // UUIDs) stayed published because the runner-side pass ran first. The hook
  // runs here, on the exact records that will be persisted; the dropped rows
  // reach the retired-row archive below and their routes were already moved to
  // the keeper by the hook, so no indexed URL answers 404.
  if (typeof options.collapseRepublishedJobs === 'function') {
    const collapsedKept = options.collapseRepublishedJobs(hardened.jobs);
    if (Array.isArray(collapsedKept)) hardened.jobs = collapsedKept;
  }

  // ── prev-slug safety net (FRO-prev-slug-attribution, 2026-05-20) ───────
  // Even with the writer fixes (shared-jobs-crawler.ensureLocaleFields →
  // addPreviousSlugForLocale, pre-AI captureLostSlugs), a missed mutation
  // site or future regression could drop a historical slug. Compare the
  // jobs we are about to persist against the previous run's slice
  // (`priorJobs`) and restore any previousSlugs the new payload would
  // otherwise lose.
  if (priorJobs && priorJobs.length > 0) {
    const drift = trackSlugHistoryDrift(priorJobs, hardened.jobs);
    if (drift.mergedSlugs > 0) {
      console.log(`  🛟 prev-slug safety-net: restored ${drift.mergedSlugs} slugs across ${drift.driftCount} jobs from prior slice`);
    }
  }

  // ── Anti-shrink guard (axa-svizzera incident, 2026-07-01) ──────────────
  // A crawler whose mergeJobs() only keeps discoveredJobs.map(...) (the
  // pattern shared by ~74 update-*.mjs scripts) silently drops any existing
  // job not rediscovered this run — no floor, no threshold. A source page
  // returning a degraded/error result (broken pagination, changed markup)
  // still exits 0. Observed: axa-svizzera 152→5 jobs in one run. Centralized
  // here (not in 90 parsers) so the whole class is fixed by-construction.
  if (!process.env.SKIP_SHRINK_GUARD && !options.skipShrinkGuard && priorJobs) {
    const priorCount = priorJobs.length;
    const newCount = hardened.jobs.length;
    const shrinkWouldBlock = shouldBlockShrink(priorCount, newCount);
    const safeSourceGeographyPrune = shrinkWouldBlock && isSafeSourceGeographyPruneJobs(
      slicePath,
      priorJobs,
      hardened.jobs,
    );
    // Every row this write removes is a spontaneous entry registered in the
    // channel data: the slice did not shrink, its application containers moved.
    // A real drop in the same round leaves a removal without this proof and the
    // guard stands, with its thresholds untouched.
    const spontaneousShrinkProof = shrinkWouldBlock && !safeSourceGeographyPrune
      ? spontaneousProofFor(removedJobsForArchive(priorJobs, hardened.jobs))
      : [];
    const spontaneousOnlyShrink = spontaneousShrinkProof.length > 0
      && proofCoversEveryRemoval(priorJobs, hardened.jobs, spontaneousShrinkProof);
    if (shrinkWouldBlock && !safeSourceGeographyPrune && !spontaneousOnlyShrink) {
      const report = { crawlerKey, priorCount, newCount, ratio: newCount / priorCount };
      console.error(`\n🚨 Shrink guard FAILED for ${crawlerKey}: ${newCount}/${priorCount} jobs (${Math.round(report.ratio * 100)}% of prior) — refusing to persist, prior slice on disk kept\n`);
      if (!options.deferShrinkGuardIssue) _createShrinkGuardIssue(crawlerKey, report);
      const shrinkErr = new Error(`[shrink-guard] ${crawlerKey}: slice would shrink from ${priorCount} to ${newCount} jobs (${Math.round(report.ratio * 100)}% of prior) — refusing to write, source likely returned degraded results. Override with SKIP_SHRINK_GUARD=1 if this is a legitimate drop.`);
      // Carry the EXACT arrays the guard measured. `jobs` is reassigned inside
      // this function (`quarantineBoilerplateJobs` returns a new filtered
      // array, it does not mutate the caller's), so the caller's own `jobs`
      // argument is NOT what `newCount` counted. Any consumer that re-derives
      // the drop set from the caller's array would miss a quarantine-driven
      // shrink entirely and see an empty diff — i.e. "nothing disappeared" —
      // which is vacuously true and would wave the write through with zero
      // evidence. Attaching the measured arrays makes that class impossible.
      shrinkErr.code = SHRINK_GUARD_ERROR_CODE;
      shrinkErr.shrinkGuard = {
        crawlerKey,
        priorCount,
        newCount,
        priorJobs,
        finalJobs: hardened.jobs,
        // Rows this writer took out as spontaneous applications: the caller that
        // measures the refusal cannot see them in its own proof.
        spontaneousProof: spontaneousShrinkProof,
      };
      throw shrinkErr;
    }
    if (spontaneousOnlyShrink) {
      console.warn(
        `  ✅ ${crawlerKey}: ${priorCount} → ${newCount} accepted: every removed row is a spontaneous application `
        + 'registered in the channel data.',
      );
    }
    if (safeSourceGeographyPrune) {
      console.warn(
        `  ✅ ${crawlerKey}: accepting the proven source-geography migration `
        + `(${priorCount} → ${newCount}); retained jobs are source-backed Swiss locations `
        + `and removed rows match the crawler-specific legacy foreign/HQ-fallback signature.`,
      );
    }
  }

  const mergedJobs = options.preserveExistingSlugs && priorJobs
    ? restoreExistingSlugIdentity(priorJobs, hardened.jobs).jobs
    : hardened.jobs;

  // ── Duplicate-identity guard (issue #6759) ────────────────────────────
  // A vacancy URL already published by ANOTHER crawler key is not ours to
  // publish again: two crawler keys on one vacancy is two company cards on the
  // site for one employer. The audit has reported this class for months and the
  // repair was twice a data migration, so the pairs came back — the write was
  // never the thing that changed. Centralized here, next to the shrink guard
  // and for the same reason: the rule holds for all ~137 callers instead of
  // being asked of each parser.
  //
  // Deliberately AFTER the shrink guard. The guard's question is "did this
  // scrape degrade?", and a deterministic ownership drop is not a degraded
  // scrape — measuring it as one would abort a crawler over a correction it
  // asked for. Deliberately non-fatal for the same reason `preserveSlugHistory`
  // and `collapseDuplicateRouteEntries` are: this runs inside the crawler cron,
  // where a throw abandons the whole run.
  let finalJobs = mergedJobs;
  // Vacancies this write hands to the crawler key that already publishes them:
  // still live under that key, so they are not retired rows (see
  // archiveRetiredSliceRows below).
  let ownershipHandedOver = [];
  if (!process.env.SKIP_OWNERSHIP_GUARD && !options.skipOwnershipGuard) {
    try {
      const ownership = loadSourceHostOwnership(ROOT, { urls: true });
      // The index is re-read at every write, so a key this same process wrote
      // earlier in the run is an incumbent here — deliberately (issue #7618,
      // item 2). Whoever writes first keeps the vacancy and it stays published
      // exactly once; discounting the in-run gain would leave it ownerless and
      // let this key publish a second copy of a URL already on disk. Moving a
      // vacancy between keys is a hand-over, and a hand-over has to remove it
      // from the losing slice: that is reconcile-crawler-company-ownership.mjs,
      // not a write-time drop.
      const owned = dropForeignOwnedVacancies(crawlerKey, mergedJobs, ownership);
      if (owned.dropped.length > 0) {
        const byOwner = new Map();
        for (const { owner } of owned.dropped) byOwner.set(owner, (byOwner.get(owner) || 0) + 1);
        const breakdown = [...byOwner].sort((a, b) => b[1] - a[1])
          .map(([owner, n]) => `${owner}×${n}`).join(', ');
        // Floor, same predicate the anti-shrink guard uses. The ownership index
        // is built by reading the slice DIRECTORY, not a roster of live
        // crawlers, so a retired alias slice left on disk (the exact residue
        // #6798/#7043 kept sweeping up) presents itself as a legitimate owner.
        // Without a floor a live crawler could meet its whole catalogue "owned
        // by someone else" and persist an empty slice, deleting every job page
        // it serves — precisely the loss the shrink guard exists to stop,
        // re-entered through the door next to it. A drop that large is never a
        // real ownership correction: refuse it whole and keep the vacancies.
        if (shouldBlockShrink(mergedJobs.length, owned.jobs.length)) {
          console.error(`\n🚨 Ownership guard REFUSED for ${crawlerKey}: dropping ${owned.dropped.length}/${mergedJobs.length} vacancy would gut the slice (${breakdown}) — keeping all jobs. A stale alias slice on disk is the usual cause; run scripts/audit-duplicate-crawler-companies.mjs\n`);
        } else {
          finalJobs = owned.jobs;
          const ownedKept = new Set(owned.jobs);
          ownershipHandedOver = mergedJobs.filter((job) => !ownedKept.has(job));
          console.warn(`  🪪 Ownership guard: ${owned.dropped.length} vacancy already published by another crawler dropped from ${crawlerKey} (${breakdown})`);
        }
      }
    } catch (err) {
      // Never let a guard defect cost a crawl. A missing/unreadable slice dir
      // yields an empty ownership map upstream, which drops nothing by design.
      console.warn(`  ⚠️ Ownership guard skipped for ${crawlerKey}: ${err.message}`);
    }
  }

  // -- One id per posting within the slice --------------------------------
  // Several parsers derive the id from data an employer can reuse for distinct
  // postings (Emmi's reference code, a shared ostendis token on Vista, PwC):
  // the slice then holds two postings under one id and translate-pending's
  // scatter parity refuses to publish (`duplicateAssembledKeys`, runs
  // 38854975768 and 38937686046, 2026-10-16). reconcile-duplicate-stable-id-
  // jobs.mjs already repairs this, but only when recover-prev-slugs.yml runs
  // it, after the duplicate has been published. The same function runs here,
  // on every write: distinct postings keep one id each (the first seen keeps
  // it, the others get a stable id derived from their own identity), true
  // duplicates collapse with their slugs carried over. Unlike the guards
  // above it is fatal: a slice it cannot reconcile is not written, so the last
  // verified slice stays on disk instead of a duplicate id reaching the
  // scatter parity (review of PR 13609).
  //
  // The collapse carries a dropped record's flag onto the survivor, so the
  // rule above has to judge those survivors again: PwC writes one record per
  // city of a listing under the same URL, only one of them is stored, and the
  // others arrive untranslated on every crawl. Their flag re-queued about
  // ten complete, unchanged PwC ads per wave (2026-12-21..23, 17 groups). Records
  // already flagged before the collapse keep the verdict they had.
  try {
    const unflagged = new Set(finalJobs.filter((job) => job?.needsRetranslation !== true));
    const reconciled = reconcileDuplicateIdJobs(finalJobs);
    if (reconciled.groups > 0) {
      finalJobs = reconciled.jobs;
      const inherited = finalJobs.filter((job) => unflagged.has(job) && job.needsRetranslation === true);
      if (retranslationBaseline && inherited.length > 0) {
        const { dropped } = dropSpuriousRetranslationFlags(inherited, retranslationBaseline, { isIncomplete });
        console.log(`  🧮 Retranslation flags: dropped ${dropped}/${inherited.length} inherited from a collapsed duplicate`);
      }
      console.log(`  🪪 Duplicate ids in ${crawlerKey}: ${reconciled.groups} group(s), ${reconciled.rekeyed} distinct posting(s) re-keyed, ${reconciled.collapsed} duplicate(s) collapsed`);
      for (const line of reconciled.report.slice(0, 5)) console.log(`     ${line}`);
    }
  } catch (err) {
    throw new Error(`Duplicate-id reconciliation failed for ${crawlerKey}; slice not written: ${err.message}`);
  }

  // After ownership and duplicates chose the final rows, before the writer
  // archives what left: the yearly address must not look like a removed one.
  const recurring = applyAnnualRecurringJobRoutes(finalJobs, {
    takenElsewhere: (slugs) => slugsNamedByOtherSlices(JOBS_SLICES_DIR, crawlerKey, slugs),
  });
  if (recurring > 0) console.log(`  🔁 Concorsi annuali: ${recurring} con l'indirizzo dell'edizione precedente`);

  // ── Soglia di ammissione agenzie (decisione del proprietario 2026-10-03) ──
  // Timbra qui, sui job che stanno davvero per essere scritti e contro lo slice
  // del run precedente, chi arriva non tradotto: resta nello slice (coda di
  // translate-pending) ma l'assemblatore non lo pubblica finché i titoli non
  // sono tradotti. I job già presenti non vengono mai ritirati. Vedi
  // scripts/lib/translation-publication-hold.mjs. Non il file su disco: dopo
  // il seed contiene già ogni arrivo di questo run.
  const hold = applyTranslationHold(crawlerKey, finalJobs, priorJobs || []);
  if (hold.gated) {
    console.log(
      `  ⏸️  Soglia di ammissione: ${hold.held} job trattenuti in attesa di traduzione `
        + `(${hold.newlyHeld} nuovi), ${hold.released} rilasciati, ${hold.admittedOnArrival} ammessi già tradotti`,
    );
  }

  // A crawler rerun can carry a previously published brand-bearing slug
  // through the merge's identity-preservation net. Keep the declared brand
  // and its active routes atomic at the slice-write boundary; waiting for the
  // separate post-translation regeneration pass leaves live-data gates with a
  // window in which company and slug disagree.
  if (BRAND_RELABELLED_CRAWLER_KEYS.includes(crawlerKey)) {
    const writerBrandLabels = declaredBrandLabels();
    const writerRelabel = applyDeclaredBrandRelabel(finalJobs, writerBrandLabels);
    const writerSlugRefresh = refreshDeclaredBrandSlugs(finalJobs, writerBrandLabels);
    if (writerRelabel.relabelled > 0 || writerSlugRefresh.refreshed > 0) {
      console.log(
        `  🏷️  Write-time brand relabel: ${writerRelabel.relabelled} label(s), `
          + `${writerSlugRefresh.refreshed} active slug(s) refreshed`,
      );
    }
  }

  // Last word on the text of every crawler, after each step above that can carry
  // a stored value forward: no `[object Object]`, `undefined` or `NaN` in place
  // of a word is persisted.
  // Both baselines: a row on disk that the previous run does not list is online too.
  const artifacts = repairPlaceholderArtifactsInPlace(finalJobs, [...(existingSlice?.jobs || []), ...(priorJobs || [])]);
  if (artifacts.fields > 0 || artifacts.slugs > 0) {
    console.warn(`  🧩 placeholder artifacts repaired: ${artifacts.fields} text field(s), ${artifacts.slugs} slug(s) (${crawlerKey})`);
  }

  if (options.forbidRetirement === true) {
    if (!priorJobs && fs.existsSync(slicePath)) {
      throw new Error(`[partial-detail] ${crawlerKey}: the existing slice cannot be verified`);
    }
    const exactRow = (job) => JSON.stringify([job.id ?? '', job.url ?? '', job.referenceNumber ?? '']);
    const finalGroups = Map.groupBy(finalJobs, exactRow);
    const priorGroups = Map.groupBy(priorJobs || [], exactRow);
    if ([...priorGroups].some(([key, jobs]) => (finalGroups.get(key)?.length || 0) < jobs.length)) {
      throw new Error(`[partial-detail] ${crawlerKey}: refusing a slice that would remove or rekey an existing posting`);
    }
  }

  options.validateFinalJobs?.(finalJobs);

  // Every ordinary removal crosses this write boundary, including the many
  // bespoke runners that do not use crawler-template's diff/archive step.
  // Archive the exact prior records before replacing the active slice. The
  // archive writer is idempotent by slug, so template and verified-shrink
  // callers may reach the same boundary without duplicating records. Missing
  // title evidence is not repaired with a guessed label: the active write is
  // refused and the previously served row stays on disk.
  const removedJobs = options.forbidRetirement !== true && Array.isArray(existingSlice?.jobs)
    ? removedJobsForArchive(existingSlice.jobs, mergedJobs)
    : [];
  assertRemovedJobsArchivable(removedJobs, crawlerKey);
  // The caller's proof plus the spontaneous rows this write removed. The byte
  // guard accepts a prune only when the proof names every removed row, so a
  // real drop in the same round is not covered by it.
  const writerHousekeepingProof = typeof options.projectArchiveRow === 'function'
    ? options.housekeepingProof
    : mergeHousekeepingProofs(options.housekeepingProof, spontaneousProofFor(removedJobs));
  // The caller already archived these exact rows. Other exemptions must prove
  // that the posting and all of its routes remain live under a verified owner.
  const archiveExemptKeys = new Set((options.callerArchivedJobs || []).map(shrinkJobKey));
  if (options.jyskRequisitionHandoffs?.length) {
    if (crawlerKey !== 'jysk') throw new TypeError('Exact JYSK requisition handoffs require the JYSK writer');
    const baseline = [...(priorJobs || [])];
    const baselineKeys = new Set(baseline.map(shrinkJobKey));
    // A newly found alternate URL may exist only in the current disk seed.
    baseline.push(...(existingSlice?.jobs || []).filter((job) => !baselineKeys.has(shrinkJobKey(job))));
    const exemptions = validateJyskRequisitionHandoffs({
      coalesced: options.jyskRequisitionHandoffs,
      priorJobs: baseline,
      finalJobs,
      archivedJobs: readExpiredSliceRows(crawlerKey, { dir: EXPIRED_SLICES_DIR }),
    });
    for (const job of exemptions) archiveExemptKeys.add(shrinkJobKey(job));
  }
  // `finalJobs` is the payload written below, so a route carried onto an active
  // twin of a removed row (same posting, new slug) is persisted with it.
  const projectArchiveRow = options.projectArchiveRow;
  const projectedArchive = typeof projectArchiveRow === 'function';
  const skipArchive = options.skipRetiredArchive || projectedArchive || options.forbidRetirement === true;
  const archived = skipArchive
    ? 0
    : archiveRemovedJobsToSlice(
      removedJobs.filter((job) => !archiveExemptKeys.has(shrinkJobKey(job))),
      crawlerKey,
      { liveJobs: finalJobs, retainedLive: [] },
    );
  if (archived > 0) {
    console.log(
      `  📦 Retired archive guard: archived ${archived} removed job(s) `
        + `→ data/jobs/expired/by-crawler/${crawlerKey}.json`,
    );
  }

  const payload = {
    crawlerKey,
    assembledAt: new Date().toISOString(),
    runId: process.env.GITHUB_RUN_ID ? String(process.env.GITHUB_RUN_ID) : null,
    jobs: finalJobs,
  };
  if (projectedArchive) {
    const proven = new Set((options.housekeepingProof || [])
      .filter((entry) => entry.definitive === true)
      .map((entry) => shrinkJobKey(entry.job)));
    const dropped = removedJobsForArchive(priorJobs, finalJobs);
    if (dropped.some((job) => !proven.has(shrinkJobKey(job)))) {
      throw new Error(`[employer-attribution] ${crawlerKey}: declining to retire jobs without definitive evidence`);
    }
    const visible = finalJobs.filter((job) => !isEmployerAttributionHeld(job));
    const retiringRoutes = retiredSliceRows(priorJobs, visible, ownershipHandedOver);
    writeSliceWithArchiveProjection(slicePath, payload, {
      housekeepingProof: options.housekeepingProof,
      retiringRoutes,
      visible,
      projectRow: projectArchiveRow,
    });
  } else {
    writeJson(slicePath, payload, { housekeepingProof: writerHousekeepingProof || null });
  }
  // A normal atomic write must run first so its anti-loss guard can preserve
  // any history the fresh payload would otherwise drop. The ownership pass is
  // intentionally second: removing a confirmed foreign route before that
  // guard runs would make the guard recapture the same contamination onto the
  // claimant. Include every existing slice in the owner index so the writer
  // covers cross-file owners as well as the current payload's same-file ones.
  // Scan every active slice as a source as well as an owner namespace. A new
  // posting can appear after its old alias was attached to a sibling slice;
  // restricting the source set to the fresh payload leaves that stale claimant
  // in place forever. The pass only writes entries with a redirect or pruned
  // bucket, so the fleet-wide scan is order-independent without rewriting
  // unrelated slices.
  //
  // This writer owns one file. Its group siblings run in the same checkout and
  // own theirs: a sibling's slice is written here only to carry out a redirect
  // that involves this slice, and only if it is still the file that was read
  // (issue 12467 — a sibling read in its seed state and written back after it
  // had published reverted its master slugs to the raw parser form).
  const fleet = readFleetForSingleOwner(listSliceFilePaths(JOBS_SLICES_DIR), {
    ownPath: slicePath,
    readSlice: (filePath) => readJson(filePath, null),
    write: (filePath, slice) => writeJson(filePath, slice),
  });
  const currentEntry = { filePath: slicePath, slice: payload };
  const ownership = decontaminateEntries(
    [...fleet.entries, currentEntry],
    {
      sourceEntries: [...fleet.entries, currentEntry],
      ownedEntries: [currentEntry],
      apply: true,
      writeSlice: fleet.writeSlice,
    },
  );
  if (ownership.moved > 0 || ownership.emptyLocaleBucketsPruned > 0) {
    console.log(`  🧭 prev-slug ownership: redirected ${ownership.moved} confirmed foreign route(s), pruned ${ownership.emptyLocaleBucketsPruned} empty locale bucket(s)`);
  }
  if (fleet.refused.length > 0) {
    console.log(`  🧭 prev-slug ownership: left ${fleet.refused.length} sibling slice(s) untouched because their owner rewrote them meanwhile (${fleet.refused.map((filePath) => path.basename(filePath)).join(', ')})`);
  }
  // The proof the writer added alone (spontaneous rows) is evidence for the CI
  // commit helper: outside a CI run (no run id, e.g. a repair script on a laptop)
  // there is no commit to prove, so only a caller's own proof must be persisted.
  const persistHousekeepingProof = Array.isArray(writerHousekeepingProof) && writerHousekeepingProof.length > 0
    && (writerHousekeepingProof === options.housekeepingProof || Boolean(process.env.GITHUB_RUN_ID));
  if (persistHousekeepingProof) {
    // The isolated commit helper validates the bytes after its own merge, not
    // the in-process write above. Persist the same definitive evidence in its
    // external sidecar only after ownership/decontamination has produced the
    // final candidate bytes, so a later candidate digest check remains exact.
    writeHousekeepingProofFile(slicePath, writerHousekeepingProof, {
      baseRaw: previousSliceRaw,
      candidateRaw: fs.readFileSync(slicePath, 'utf8'),
    });
  }
  // `currentEntry.slice.jobs` is the array decontamination rewrote in place:
  // exactly the jobs now in the slice file.
  recordPublishedSlice(crawlerKey, {
    beforeJobs: beforeJobsForSummary?.filter((job) => !isEmployerAttributionHeld(job)),
    afterJobs: currentEntry.slice.jobs.filter((job) => !isEmployerAttributionHeld(job)),
  });
  // ── Retired rows → expired archive ────────────────────────────────────
  // A row of the previous run that this write no longer carries leaves the
  // site. Without an archive record its indexed URL is served as the noindex
  // «Offerta non verificata» stub (build-plugins/shared/jobArchiveEvidence.ts)
  // instead of the expired soft-landing with title, data and similar jobs.
  // The template pipeline, housekeeping and the corroborated shrink path
  // archived their own removals, but ~119 bespoke runners call this writer
  // directly: an ordinary drop (one bando of ten, below the shrink guard) left
  // nothing behind. Measured 2026-11-12: Città di Locarno (2026-11-07,
  // b56ac5328bf0), Guess (2026-11-05, 2cef9bb5b374) and Sintetica
  // (2026-11-10, d2f9db568bf6) dropped postings with GSC clicks that never
  // reached data/jobs/expired/by-crawler. The archive merges by slug, so the
  // callers that already archived see an idempotent write.
  if (!skipArchive) {
    archiveRetiredSliceRows(
      crawlerKey, priorJobs, currentEntry.slice.jobs, ownershipHandedOver, archiveExemptKeys,
    );
  }
  // Spontaneous applications the crawler dropped from the vacancies go to their
  // own sidecar, never into this slice. Fail-open: the channel is secondary data.
  try {
    const channels = flushSpontaneousChannels(crawlerKey, { dir: spontaneousChannelsDir(ROOT) });
    if (channels.reason === 'unreadable') console.warn(`  ⚠️ Spontaneous-application channels for ${crawlerKey}: existing sidecar unreadable, left untouched`);
    if (channels.written) console.log(`  📨 Spontaneous-application channels: ${channels.count} employer(s) in data/spontaneous-channels/by-crawler/${crawlerKey}.json`);
  } catch (err) {
    console.warn(`  ⚠️ Spontaneous-application channels not written for ${crawlerKey}: ${err?.message || err}`);
  }
  const hardeningSuffix = hardened.updated > 0 ? `, salary hardened ${hardened.updated}` : '';
  console.log(`📂 Wrote jobs slice: data/jobs/by-crawler/${crawlerKey}.json (${finalJobs.length} jobs${hardeningSuffix})`);
}

function publishedSliceForSummary(summaryKey, publishedSliceKeys) {
  if (!Array.isArray(publishedSliceKeys)) return publishedSliceFor(summaryKey);
  const beforeJobs = [];
  const afterJobs = [];
  for (const key of publishedSliceKeys) {
    let record = publishedSliceFor(key);
    if (!record) {
      const onDisk = readJson(path.join(JOBS_SLICES_DIR, `${key}.json`), null);
      const jobs = Array.isArray(onDisk?.jobs) ? onDisk.jobs : [];
      record = { beforeJobs: jobs, afterJobs: jobs };
    }
    beforeJobs.push(...record.beforeJobs);
    afterJobs.push(...record.afterJobs);
  }
  return { beforeJobs, afterJobs };
}

/**
 * Write a per-crawler summary slice.
 *
 * Migrated crawlers call this so each run's summary is isolated and
 * can be assembled without clobbering concurrent writes.
 *
 * @param {object} summaryEntry - Summary entry object (key, label, generatedAt, ...)
 * @param {object} [options]
 * @param {string[]} [options.publishedSliceKeys] - the job slices this summary
 *   describes, when they are not just `summaryEntry.key` (an aggregate such as
 *   `swatchgroup`, or a sub-brand whose slice write may have been refused).
 *   A listed key this process did not write contributes its slice on disk as
 *   unchanged: that is exactly what the run left published for it.
 */
export function writeSummaryCrawlerSlice(summaryEntry, options = {}) {
  _summaryWritten = true;
  if (!summaryEntry?.key || typeof summaryEntry.key !== 'string') {
    throw new TypeError('writeSummaryCrawlerSlice: summaryEntry.key must be a non-empty string');
  }

  // Strip heavy locale/description data from job lists — summaries should only
  // contain metadata (title, slug, company, url) for monitoring, not full translations.
  // Compute per-job quality score BEFORE stripping (needs description/locale fields).
  const HEAVY_FIELDS = ['descriptionByLocale', 'titleByLocale', 'slugByLocale', 'description', 'baseSalary', 'previousSlugs', 'previousSlugsByLocale', 'requirementsByLocale', 'requirements'];
  const stripJob = (job) => {
    if (!job || typeof job !== 'object') return job;
    backfillApplyUrlFromDetail(job);
    // Compute quality score while full data is still available
    if (computeJobQualityScore) {
      try {
        const qs = computeJobQualityScore(job);
        job = { ...job, _qualityScore: qs.total, _qualityBreakdown: qs.breakdown };
      } catch { /* skip quality on error */ }
    }
    const slim = {};
    for (const [k, v] of Object.entries(job)) {
      if (!HEAVY_FIELDS.includes(k)) slim[k] = v;
    }
    return slim;
  };
  // `codeCommit`: il commit del checkout che ha prodotto questa summary (anche
  // quando la scrive la guardia di uscita, che passa da qui). Assente se non
  // determinabile.
  // total/written and new+updated+unchanged describe ONE set: the slice this
  // process published for the key, whatever set the caller computed its diff
  // on (L3 Job Quality partition, issue 8407). Without a slice write in this
  // process the declared values stay as they are.
  let entryForSlice = summaryEntry;
  const published = publishedSliceForSummary(summaryEntry.key, options.publishedSliceKeys);
  if (published) {
    const aligned = alignSummaryWithPublishedSlice(summaryEntry, published);
    entryForSlice = aligned.summary;
    if (aligned.changed.length > 0) {
      console.log(`  🧮 Summary partition aligned with the published slice of ${summaryEntry.key}: ${aligned.changed.join(', ')}`);
    }
  }
  const failureDiagnostic = normalizeCrawlerFailureDiagnostic(entryForSlice);
  const safeEntryForSlice = { ...entryForSlice };
  delete safeEntryForSlice.failureStage;
  delete safeEntryForSlice.failureKind;
  delete safeEntryForSlice.failureStatus;
  Object.assign(safeEntryForSlice, failureDiagnostic);
  const stripped = stampCodeCommit(safeEntryForSlice);
  // Cross-run Workday cooldown (#20279): absent unless the run closed (or was
  // skipped) in 429, so the first successful run clears it by omission.
  const workdayRateLimit = workdayCooldownSummaryField();
  if (workdayRateLimit) stripped.workdayRateLimit = workdayRateLimit;
  else delete stripped.workdayRateLimit;
  for (const listKey of ['newJobs', 'updatedJobs', 'removedJobs', 'unchangedJobs']) {
    if (Array.isArray(stripped[listKey])) {
      stripped[listKey] = stripped[listKey].map(stripJob);
    }
  }

  fs.mkdirSync(SUMMARIES_SLICES_DIR, { recursive: true });
  const slicePath = path.join(SUMMARIES_SLICES_DIR, `${summaryEntry.key}.json`);
  writeJson(slicePath, stripped);
  console.log(`📂 Wrote summary slice: data/jobs-crawler-summaries/by-crawler/${summaryEntry.key}.json`);
}

/* ── Assembly logic ───────────────────────────────────────────────────── */

/**
 * Assemble per-crawler job slices into data/jobs.json.
 *
 * **Hybrid mode (transition period):**
 * While only some crawlers are migrated to per-crawler slices, the assembler
 * operates in hybrid mode:
 *   1. Start with the existing monolithic data/jobs.json as the baseline.
 *   2. Remove all jobs that belong to migrated crawlers (those with slices).
 *   3. Add all jobs from the per-crawler slices.
 *
 * This preserves all non-migrated crawler jobs in the global file while
 * replacing migrated crawlers' sections with slice-derived content.
 *
 * **Full mode (after all crawlers are migrated):**
 * When every crawler writes a slice, the baseline is effectively empty
 * and the global file is fully assembled from slices only.
 *
 * Returns the assembled jobs array, or null if no slices exist.
 */
async function assembleJobs({ projectionOnly = false } = {}) {
  const finishAssemblyTiming = startPipelinePhase('jobs-dataset', 'active-jobs assembly');
  const sliceFiles = listSliceFiles(JOBS_SLICES_DIR);

  if (sliceFiles.length === 0) {
    const existingJobs = jobsFromJson(readJson(DATA_JOBS, []));
    const retainedJobs = filterRetiredJobPostings(existingJobs);
    if (retainedJobs.length !== existingJobs.length) {
      console.log(`  🧹 Retired posting filter: removed ${existingJobs.length - retainedJobs.length} from existing active output`);
      finishAssemblyTiming();
      return retainedJobs;
    }
    console.log('ℹ️  No per-crawler job slices found — data/jobs.json left unchanged.');
    finishAssemblyTiming();
    return null;
  }

  // Parse all slices in parallel (read+JSON.parse only — dedup stays sequential
  // below, in the same alphabetical input order, so output is byte-identical
  // to the legacy single-threaded path).
  const finishParseTiming = startPipelinePhase('jobs-dataset', 'read and parse crawler slices');
  const parsed = await parseSlicesInParallel(sliceFiles);
  finishParseTiming();
  const slices = [];
  const malformed = [];
  for (const { path: slicePath, parsed: slice, error } of parsed) {
    if (!slice || !Array.isArray(slice.jobs)) {
      const reason = error ? ` (${error})` : '';
      malformed.push(`${path.basename(slicePath)}${reason}`);
      continue;
    }
    // Keep an unverified posting in its raw slice for future proof, but keep
    // it out of deduplication so it cannot absorb a verified live posting.
    slice.jobs = filterRetiredJobPostings(slice.jobs).filter(canPublishIgnoringTranslationHold);
    slices.push(slice);
    console.log(`  📄 ${path.basename(slicePath)}: ${slice.jobs.length} jobs (assembledAt: ${slice.assembledAt || '?'})`);
  }
  if (malformed.length > 0) {
    // Hard-fail: silently dropping slices has caused production incidents
    // (see incident 2026-05-21 — 92 slices skipped, ~3.5k jobs lost).
    // Run `node scripts/recover-conflict-marker-slices.mjs` if these contain
    // unresolved git merge markers.
    const list = malformed.map((m) => `  - ${m}`).join('\n');
    throw new Error(
      `Refusing to assemble: ${malformed.length} malformed slice(s) detected.\n${list}\n` +
      `Resolve before re-running (do not silently skip — see CLAUDE.md rule #1).`,
    );
  }

  if (slices.length === 0) {
    finishAssemblyTiming();
    return null;
  }

  const finishMergeTiming = startPipelinePhase('jobs-dataset', 'merge, dedupe, and normalize active jobs');
  // Keep raw crawler location evidence attached to the stable source identity
  // before any assembly-time normalization or deduplication changes the row.
  // The assembled copy can inherit fields from a different duplicate; the
  // source record is the only safe authority for the canton decision.
  const crawlerLocationRecords = createCrawlerLocationRecordIndex();
  for (const slice of slices) {
    for (const job of slice.jobs) crawlerLocationRecords.add(job);
  }

  // Existing slices may have been written by a producer before the shared
  // handoff contract was hardened. Repair only source-backed detail URLs at
  // assembly too, so a deploy does not keep publishing a broken apply CTA
  // until that crawler happens to run again.
  let assembledApplyUrlBackfilled = 0;
  for (const slice of slices) {
    for (const job of slice.jobs) {
      if (backfillApplyUrlFromDetail(job)) assembledApplyUrlBackfilled++;
    }
  }
  if (assembledApplyUrlBackfilled > 0) {
    console.log(`  🔗 Assembly handoff normalize: applyUrl backfilled ${assembledApplyUrlBackfilled}`);
  }

  // offensive_repair (K7): repair the assembled copy as well, so a deploy fixes
  // already-published records before the next crawl of their slice. Claims span
  // every slice so a repaired slug never takes another posting's route.
  {
    const offensiveClaims = buildLocaleSlugClaims(slices.flatMap((slice) => slice.jobs));
    for (const slice of slices) {
      for (const job of slice.jobs) repairOffensiveJobLocales(job, { claims: offensiveClaims });
    }
  }

  // Collect the set of crawlerKeys that have been migrated
  const migratedKeys = new Set(slices.map((s) => s.crawlerKey).filter(Boolean));

  // Baseline: existing monolithic jobs.json, minus jobs from migrated crawlers
  const existing = jobsFromJson(readJson(DATA_JOBS, []));
  const baseline = existing.filter((job) => {
    const key = String(job.companyKey || '').toLowerCase();
    return !migratedKeys.has(key) && !isRetiredJobPosting(job);
  });

  if (migratedKeys.size < (existing.length > 0 ? 1 : 0)) {
    console.log(`  🔄 Hybrid mode: keeping ${baseline.length} jobs from non-migrated crawlers`);
  }

  // Collect all slice jobs, tag with assembledAt for dedup
  const allTagged = [];
  for (const slice of slices) {
    for (const job of slice.jobs) {
      allTagged.push({ job, assembledAt: slice.assembledAt || '' });
    }
  }

  // Deduplicate slice jobs: last-write wins (newest assembledAt per identity)
  // — EXCEPT for `needsRetranslation`, which is merged per-record instead of
  // being decided by whichever copy has the newest timestamp (#5645).
  //
  // WHY THE EXCEPTION. The same job is routinely committed by several crawlers
  // (measured on b10e8eed: 931 slugs present in more than one by-crawler
  // slice). `mark-locale-mismatched-jobs.mjs` marks every copy, but a crawler
  // that re-crawls one of those slices afterwards rebuilds its records from
  // scratch — without the flag — and gives that slice a fresher `assembledAt`.
  // Taking that copy whole is exactly the "keep one side" resolution that
  // corpus PR #329 had to abandon on an append-only registry: it does not lose
  // an update, it DELETES a record's state. Same commit, same measurement: 223
  // slugs whose committed copies disagree on `needsRetranslation`, 25 of them
  // with the mark only on the copy that loses this very race — 25 marks thrown
  // away on every assembly, re-detected and re-written by the next marker run,
  // forever. That is the #5637 failure re-entering through the dedup.
  const { winners: sliceJobs, marksCarried, collapsed } = dedupeByIdentityPreservingMarks(
    allTagged,
    assemblerDedupIdentity
  );
  if (marksCarried > 0) {
    console.log(
      `  🔁 Duplicate-identity merge: carried ${marksCarried} needsRetranslation mark(s) `
        + `onto the surviving copy (${collapsed} duplicate record(s) collapsed)`
    );
  }

  // Merge baseline + slice jobs
  // Deduplicate across them: slice jobs take precedence over baseline
  // Publication evidence is independent of slice precedence; a baseline
  // clock must not survive through the later sort/slug collision winner.
  const merged = mergeBaselinePublicationEvidence(baseline, sliceJobs, assemblerDedupIdentity);

  // Stable sort: newest postedDate first, then stable by identity string
  const sorted = merged.sort((a, b) => {
    const dateA = String(a.postedDate || '').slice(0, 10);
    const dateB = String(b.postedDate || '').slice(0, 10);
    if (dateB > dateA) return 1;
    if (dateA > dateB) return -1;
    // Tiebreak: stable by assembler identity
    const idA = assemblerIdentity(a) || '';
    const idB = assemblerIdentity(b) || '';
    return idA.localeCompare(idB);
  });

  // ── Final slug reconciliation ───────────────────────────────────────
  // Same-identity repeats collapse; distinct postings that share a slug get
  // a town-specific route instead of disappearing from the published set.
  const slugDedup = deduplicateAssembledJobsBySlug(sorted);
  const deduped = slugDedup.jobs;
  if (slugDedup.duplicates.length > 0) {
    console.log(`  🧹 Slug dedup: removed ${slugDedup.duplicates.length} confirmed same-identity entries (${deduped.length} remaining)`);
    if (slugDedup.marksCarried > 0) {
      console.log(`     ↳ carried ${slugDedup.marksCarried} needsRetranslation mark(s) onto the kept copy`);
    }
  }
  if (slugDedup.distinctCollisions.length > 0) {
    console.log(`  🔀 Kept ${slugDedup.distinctPostingCount} distinct posting(s) with colliding slugs active under Italian town-specific routes.`);
  }

  // ── Per-locale slug collision guard (translator-hallucination defense) ─
  // The dedup above protects only the master IT base slug (`job.slug`).
  // It misses the case where one job's translated `slugByLocale[en|de|fr]`
  // (derived from a hallucinated AI title) equals ANOTHER job's IT base slug.
  // Example incident 2026-05-26: axpo-group-3b351c9ebffe's EN title was
  // hallucinated as "Projektmanager (m/w/d)" → slug
  // `projektmanager-m-w-d-kernkraftwerk-leibstadt-ag-leibstadt` which
  // exactly matched axpo-group-b16db3a9513c's IT base slug. Both jobs
  // emit at /en/find-jobs-aargau/projektmanager-.../ and the resulting
  // canonical drift failed `audit:sitemap-canonicals` and blocked deploy.
  const collisionReport = applyPerLocaleSlugCollisionGuard(deduped);
  if (collisionReport.count > 0) {
    console.log(`  🧹 Per-locale slug collisions resolved: ${collisionReport.count} (translator hallucination guard)`);
    for (const d of collisionReport.details) console.log(`     • ${d}`);
  }

  // ── Defensive location sanitization ─────────────────────────────────
  // Per-crawler parsers occasionally leak description-body text into the
  // `location`/`addressLocality` field when the source page inlines the
  // "Location: …" label inside a paragraph (no newline before the next
  // sentence). This shared cleanup catches those records before they
  // contaminate downstream artifacts (slug, canton, <title> tag, schema).
  // The first known root-cause fix was alten-job-parser.mjs (2026-04-28);
  // this layer is the safety net for the other 177 parsers until each one
  // is hardened.
  let sanitizedLoc = 0;
  for (const job of deduped) {
    const localityFallback = cantonFallbackLocality(job);
    const cleanedLoc = realignCantonOnlyLocality(
      sanitizeJobLocationField(job.location, localityFallback),
      job.canton,
    );
    const cleanedAddr = realignCantonOnlyLocality(
      sanitizeJobLocationField(job.addressLocality, localityFallback),
      job.canton,
    );
    if (cleanedLoc !== job.location) {
      job.location = cleanedLoc;
      sanitizedLoc++;
    }
    if (cleanedAddr !== job.addressLocality) {
      job.addressLocality = cleanedAddr;
    }
  }
  // Same shape, for markdown left wrapped around a whole title by the
  // translation pipeline. Needed HERE and not only in the write-time funnel
  // because the affected slices are already on disk: without this net the
  // 0-tolerance audit:no-literal-markdown gate stays red until every crawler
  // happens to re-run.
  let sanitizedTitles = 0;
  for (const job of deduped) sanitizedTitles += sanitizeJobDisplayFieldsInPlace(job);
  if (sanitizedTitles > 0) {
    console.log(`  🧼 Title sanitize: repaired ${sanitizedTitles} job title(s) (markdown, HTML tags, a role named twice)`);
  }

  if (sanitizedLoc > 0) {
    console.log(`  🧼 Location sanitize: cleaned ${sanitizedLoc} job(s) with leaked body text in location field`);
  }

  // Same shape again, for the employer LABEL of a crawler that corrected its
  // own brand. Needed HERE for a stronger reason than the two nets above: the
  // employer-profile slug derives from `company`, not from `companyKey`
  // (companyProfileSlug.mjs → rawCompanySlug), so while two crawlers that
  // SWAPPED labels wait for their separately-scheduled workflows to re-run,
  // both slices carry the same name and the loser's `/aziende/<slug>/` drops
  // to zero rows — below BRIDGE_FLOOR in build-employer-profiles.mjs, i.e. a
  // 404 on an indexed route plus a sitemap exit. Reconciling at assembly makes
  // the swap atomic: one deploy flips both slices, whatever order the crawlers
  // happen to run in. See scripts/lib/crawler-brand-relabel.mjs.
  const brandLabels = declaredBrandLabels();
  const relabel = applyDeclaredBrandRelabel(deduped, brandLabels);
  const slugRefresh = refreshDeclaredBrandSlugs(deduped, brandLabels);
  if (relabel.relabelled > 0 || slugRefresh.refreshed > 0) {
    const perKey = Object.entries(relabel.byKey).map(([k, n]) => `${k}×${n}`).join(', ');
    const refreshed = slugRefresh.refreshed > 0 ? `; refreshed ${slugRefresh.refreshed} slug(s)` : '';
    console.log(`  🏷️  Brand relabel: realigned ${relabel.relabelled} job(s) to the label their parser declares (${perKey || 'slug-only'})${refreshed}`);
  }
  finishMergeTiming();

  // ── Foreign filter + Swiss-municipality whitelist ───────────────────
  // See applySwissLocationGate() for the rules; the gate itself remains pure so
  // replay tests run the exact filtering logic, while this assembly boundary
  // preserves an expired route for every filtered job.
  const finishSwissGateTiming = startPipelinePhase('jobs-dataset', 'Swiss location filter');
  const swissGate = applySwissLocationGate(deduped);
  finishSwissGateTiming();
  let swissValidated = swissGate.jobs;
  const { foreignCount, droppedBadSwissCity, droppedCantonOnlyNoCity, droppedForeignAddress } = swissGate;
  if (foreignCount > 0) {
    console.log(`  🌍 Foreign location filter: excluded ${foreignCount} non-Swiss jobs (${deduped.length - foreignCount} remaining)`);
  }
  const totalDropped = droppedBadSwissCity + droppedCantonOnlyNoCity + droppedForeignAddress;
  if (totalDropped > 0) {
    console.log(`  🇨🇭 Swiss whitelist: excluded ${totalDropped} jobs (${droppedBadSwissCity} unknown locality, ${droppedCantonOnlyNoCity} canton-only without anchor, ${droppedForeignAddress} foreign address in description; ${swissValidated.length} remaining)`);
  }
  if (projectionOnly) {
    console.log('  📐 Projection-only: Swiss-gate exclusions stay out of the derived dataset without mutating expired slices');
  } else {
    const finishFilteredArchiveTiming = startPipelinePhase('jobs-dataset', 'archive Swiss-filtered jobs');
    const filteredArchive = archiveFilteredJobsToSlices(swissGate.dropped);
    finishFilteredArchiveTiming();
    if (filteredArchive.added > 0) {
      console.log(`  📦 Archived ${filteredArchive.added} Swiss-gate exclusion(s) → data/jobs/expired/by-crawler (soft-landing pages preserved).`);
    }
  }

  // ── Publisher supersedes crawled (anti double-listing) ───────────────
  // Runs AFTER the foreign + Swiss-municipality filters: a publisher record that
  // those filters would drop must NOT supersede (and bridge onto) a crawled twin
  // that survives — that would orphan the already-indexed crawled URL. See
  // scripts/lib/publisher-supersede.mjs.
  const finishPublisherSupersedeTiming = startPipelinePhase('jobs-dataset', 'publisher supersede');
  {
    const before = swissValidated.length;
    const res = supersedeCrawledByPublisher(swissValidated);
    swissValidated = res.jobs;
    if (res.superseded > 0) {
      console.log(`  🏷️  Publisher supersede: dropped ${res.superseded} crawled duplicate(s) of employer-published ads (${before} → ${swissValidated.length})`);
    }
  }
  finishPublisherSupersedeTiming();

  // ── Canton validation — fix mismatches using BFS data ──────────────
  // Some crawlers assign HQ canton instead of the actual city's canton.
  // Use inferAnyCanton (backed by 2,110 BFS municipalities) to correct.
  //
  // ── Canton PIN ledger (drift kill) ─────────────────────────────────
  // The canton drives the URL SECTION (/cerca-lavoro-<canton>/<slug>/). It was
  // re-derived every build, so it flipped whenever inferAnyCanton's municipality
  // DB grew or job.location text varied between crawls → the previously-emitted
  // (and Google-indexed) URL orphaned → 404. This is the #1 source of residual
  // Cloudflare 404s (canton drift). The pin freezes each job's canton, keyed by
  // the assembly identity, the first time the location yields a CONFIDENT
  // canton (inferred != null). The assembly identity retains meaningful URL
  // fragments, which is required for listing portals such as Galenica where all
  // jobs share one apply-page URL and the requisition ID lives in `#job.id`.
  // Murky-location jobs stay flexible until their city resolves, then pin. Once
  // pinned, the pin always wins — the URL section can never drift again.
  // Recovery of ALREADY-orphaned URLs lives on the emit/resolver side
  // (build-plugins/searchConsoleCompat.ts).
  const finishCantonTiming = startPipelinePhase('jobs-dataset', 'canton resolution and pin migration');
  const cantonPinsPath = path.join(ROOT, 'data', 'job-canton-pins.json');
  let cantonPins = {};
  try { cantonPins = JSON.parse(fs.readFileSync(cantonPinsPath, 'utf-8')) || {}; }
  catch { cantonPins = {}; }
  const legacyPinMigration = migrateLegacyCantonPins(cantonPins, swissValidated);
  if (legacyPinMigration.legacyKeysRemoved > 0 || legacyPinMigration.fragmentPinsWritten > 0) {
    console.log(
      `  🔑 Canton pin migration: split ${legacyPinMigration.legacyKeysRemoved} legacy key(s) `
        + `into ${legacyPinMigration.fragmentPinsWritten} fragment pin(s)`,
    );
  }
  if (legacyPinMigration.skippedGroups > 0) {
    console.warn(`  ⚠️  Canton pin migration: left ${legacyPinMigration.skippedGroups} ambiguous/incomplete legacy group(s) untouched`);
  }
  let cantonPinsFrozen = 0;
  let cantonPinsAdded = 0;
  let cantonPinsCorrected = 0;

  let cantonFixes = 0;
  let cantonFilled = 0;
  let lowercaseFixes = 0;
  let cantonOffTargetSkipped = 0;
  // Issue #2772 item 2: self-heal (fill above) only re-pins a canton when the
  // location signal is still inferable at assemble time. A job whose city text
  // disappeared from the crawl entirely (canton "" AND no location text at all)
  // can never self-heal — it stays orphaned silently, indistinguishable in the
  // logs from a job that simply never had a canton fixed yet. Track and surface
  // this residual explicitly so it's visible/countable instead of silent.
  let cantonEmptyNoSignal = 0;
  const cantonEmptyNoSignalSamples = [];
  for (const job of swissValidated) {
    // Fix lowercase canton codes
    if (job.canton && job.canton !== job.canton.toUpperCase()) {
      job.canton = job.canton.toUpperCase();
      lowercaseFixes++;
    }
    // The crawler's own canton, captured BEFORE the inference fill step below
    // overwrites it. resolveCantonAgainstPin needs the provenance to tell a
    // stale pin (which the crawler may heal) from a drifting inference (which
    // it may not) — see the precedence note there.
    const sourceLookup = crawlerLocationRecords.getWithStatus(job);
    // The raw index supplies the crawler's own stamp by stable identity. Keep
    // the assembled locality fields for inference: the Swiss gate may have
    // rescued/sanitized a raw marker into a real city ("Suisse" → "Bern"),
    // and throwing that derived evidence away would reintroduce stale cantons
    // across the corpus. Conflicting source rows cannot safely nominate a
    // crawler stamp, so the assembled field remains the only inference input.
    const sourceBackedCanton = resolveSourceBackedIpersonalCanton(job);
    const crawlerCanton = resolveCrawlerCantonForAssembly({
      sourceLookup,
      jobCanton: job.canton,
      sourceBackedCanton,
    });
    const city = String(job.addressLocality || job.location || '').trim();
    const hasCity = city.length >= 2 && city !== 'CH';
    const evidence = inferCantonForAssembledJob(job, { crawlerCanton });
    const rawInferred = sourceBackedCanton || evidence.canton;
    // Guard: only accept the inference if it lands in a canton the funnel
    // actually serves (has a URL section). Otherwise leave the canton as-is
    // (empty stays empty — recognizable — rather than silently becoming an
    // off-funnel orphan-non-target). See acceptInferredCantonForFill above.
    const inferred = acceptInferredCantonForFill(rawInferred);
    if (rawInferred && !inferred) {
      cantonOffTargetSkipped++;
      console.warn(`  🚧 Canton off-target: inferred "${rawInferred}" for "${city}" has no funnel URL section — left as-is for triage (${job.url || job.id || '?'})`);
    }
    if (!job.canton && !hasCity) {
      cantonEmptyNoSignal++;
      if (cantonEmptyNoSignalSamples.length < 10) {
        cantonEmptyNoSignalSamples.push(job.url || job.id || job.slug || '(no id)');
      }
    }
    // Apply the inferred canton whenever it differs from the stored one —
    // INCLUDING when the stored canton is empty. The old `&& job.canton` guard
    // skipped empty-canton jobs, so a job with a perfectly inferable location
    // (e.g. UBS roles posted with location "Ticino") kept canton="" and was then
    // FROZEN empty by the pin ledger below → permanently mis-placed / orphaned.
    // Filling from inference is always safe (an empty canton is never intended).
    // EXCEPT when the only evidence is a bare canton-name label overriding an
    // already-different, non-empty canton — see isWeakCantonOnlyLabelOverride
    // (#4570).
    if (sourceBackedCanton) {
      // The structured region was already verified by the iPersonal source
      // resolver. Keep it paired with `canton`; a BFS lookup must not invent a
      // replacement for source evidence at the assembly boundary.
      if (job.canton !== sourceBackedCanton) cantonFixes++;
      job.canton = sourceBackedCanton;
      job.addressRegion = sourceBackedCanton;
    } else if (inferred && job.canton !== inferred && (evidence.settled || !isWeakCantonOnlyLabelOverride(job.canton, city))) {
      if (job.canton) cantonFixes++;
      else cantonFilled++;
      job.canton = inferred;
      if (job.addressRegion && job.addressRegion.length === 2) {
        job.addressRegion = inferred;
      }
    }
    // Freeze/restore via the pin ledger so an already-indexed URL never migrates
    // sections. The freeze applies to EVERY job (even one whose city dropped out
    // of this crawl); a NEW pin is recorded only with a confident inferred canton.
    const pinId = buildAssembledJobIdentity(job);
    if (pinId) {
      // Precedence + ledger self-healing live in resolveCantonAgainstPin: the
      // pin fills a canton the job does not have, and is REWRITTEN whenever the
      // job resolved one of its own that contradicts it. Do not use
      // buildStableJobIdentity here: it strips the fragment and COLLIDES when
      // a crawler reuses one listing URL across postings (Galenica ships every
      // role as https://jobs.galenica.com/it/jobs). The shared pin would then
      // freeze unrelated jobs to the first requisition's canton. The assembly
      // identity keeps the requisition fragment while retaining stable fallback
      // behaviour for jobs without one.
      const pinned = cantonPins[pinId];
      const decision = resolveCantonAgainstPin({
        jobCanton: job.canton,
        inferredCanton: inferred,
        pinnedCanton: pinned,
        crawlerCanton: sourceBackedCanton || evidence.crawlerCanton,
      });
      if (decision.canton !== job.canton) {
        job.canton = decision.canton;
        if (job.addressRegion && job.addressRegion.length === 2) job.addressRegion = decision.canton;
      }
      if (decision.pin && cantonPins[pinId] !== decision.pin) cantonPins[pinId] = decision.pin;
      if (decision.outcome === 'pin-frozen') cantonPinsFrozen++;
      else if (decision.outcome === 'pin-corrected') cantonPinsCorrected++;
      else if (decision.outcome === 'pin-added') cantonPinsAdded++;
    }
  }
  // A job may have carried an empty/stale canton before the resolution pass
  // above, so it could not participate in the pre-lookup migration. Retry
  // after resolution to remove the legacy shared key once every fragment has
  // a usable current canton; this remains idempotent for already-migrated
  // groups.
  const resolvedLegacyPinMigration = migrateLegacyCantonPins(cantonPins, swissValidated);
  if (resolvedLegacyPinMigration.legacyKeysRemoved > 0 || resolvedLegacyPinMigration.fragmentPinsWritten > 0) {
    console.log(
      `  🔑 Canton pin migration (post-resolution): split ${resolvedLegacyPinMigration.legacyKeysRemoved} legacy key(s) `
        + `into ${resolvedLegacyPinMigration.fragmentPinsWritten} fragment pin(s)`,
    );
  }
  if (resolvedLegacyPinMigration.skippedGroups > 0) {
    console.warn(`  ⚠️  Canton pin migration (post-resolution): left ${resolvedLegacyPinMigration.skippedGroups} ambiguous/incomplete legacy group(s) untouched`);
  }
  try {
    fs.writeFileSync(cantonPinsPath, JSON.stringify(cantonPins) + '\n', 'utf-8');
  } catch (e) {
    console.warn(`  ⚠️  Canton pins: failed to persist ledger (${e?.message || e})`);
  }
  if (cantonFixes > 0 || cantonFilled > 0 || lowercaseFixes > 0) {
    console.log(`  🏔️  Canton validation: fixed ${cantonFixes} mismatches, filled ${cantonFilled} empty, ${lowercaseFixes} lowercase codes`);
  }
  if (cantonOffTargetSkipped > 0) {
    console.log(`  🚧 Canton off-target: skipped ${cantonOffTargetSkipped} inferred-but-off-funnel canton(s) (left as-is — see warnings above for triage)`);
  }
  if (cantonPinsFrozen > 0 || cantonPinsAdded > 0 || cantonPinsCorrected > 0) {
    console.log(`  📌 Canton pins: froze ${cantonPinsFrozen} canton-less job(s) to the pinned canton, added ${cantonPinsAdded}, corrected ${cantonPinsCorrected} (job's own canton overrode a contradicting pin — ledger rewritten) (ledger ${Object.keys(cantonPins).length})`);
  }
  if (cantonEmptyNoSignal > 0) {
    // #2772 item 2: these jobs cannot self-heal next assemble either — their
    // location signal is gone, not just currently unresolved — so they need
    // manual triage (bad crawler field mapping) rather than silently persisting.
    console.warn(`  ⚠️  Canton no-signal orphans: ${cantonEmptyNoSignal} job(s) with empty canton AND no location text at all (cannot self-heal) — sample: ${cantonEmptyNoSignalSamples.join(', ')}`);
  }
  finishCantonTiming();

  // ── Backfill empty description from descriptionByLocale ────────────
  // Some crawlers (skip_ai_translation=1 mode) write jobs with empty
  // description but populated descriptionByLocale. The build plugin
  // needs description for its validity filter, so backfill from Italian.
  let backfilledDescs = 0;
  for (const job of swissValidated) {
    if (!job.description && job.descriptionByLocale) {
      const fallback = job.descriptionByLocale.it || job.descriptionByLocale.de || job.descriptionByLocale.en || job.descriptionByLocale.fr || '';
      if (fallback) {
        job.description = fallback;
        backfilledDescs++;
      }
    }
  }
  if (backfilledDescs > 0) {
    console.log(`  📝 Backfilled ${backfilledDescs} empty descriptions from descriptionByLocale`);
  }

  // ── Backfill missing IDs ─────────────────────────────────────────────
  // Some crawlers write slices without job IDs. Assign a stable hash-based
  // ID so cleanup-jobs.mjs and the build system can identify them.
  let backfilledIds = 0;
  for (const job of swissValidated) {
    if (!job.id) {
      job.id = buildStableId(job);
      backfilledIds++;
    }
  }
  if (backfilledIds > 0) {
    console.log(`  🆔 Backfilled ${backfilledIds} missing job IDs (of ${swissValidated.length} total)`);
  }

  // ── Fixture-data filter ─────────────────────────────────────────────
  // Drop test/dev fixture jobs (e.g. "Fixture Corp SA" seed records used
  // for local builds when per-crawler slices aren't available). Without
  // this gate, fixture jobs end up persisted into data/jobs.json and
  // downstream consumers (newsletter, jobsSeoPagesPlugin, GSC orphan
  // tracking) propagate them to production. See scripts/lib/fixture-data-filter.mjs.
  const finishPostFilterTiming = startPipelinePhase('jobs-dataset', 'post-filter normalization and assembly output');
  const cleaned = filterRetiredJobPostings(
    filterFixtureJobs(swissValidated, 'assemble-jobs-dataset'),
  );

  // Existing slices can predate the write-time funnel above. Normalize the
  // assembled copy as well, so a deploy repairs already-published jobs before
  // data/jobs.json and the SEO pages are generated.
  const assembled = hardenJobsWithStructuredSalary(cleaned).jobs;
  const assembleTimeMojibakeRepairs = assembled.reduce(
    (count, job) => count + repairJobMojibakeInPlace(job, { dropUnrecoverable: true }),
    0,
  );
  if (assembleTimeMojibakeRepairs > 0) {
    console.log(`  🔤 Assembly encoding normalize: repaired ${assembleTimeMojibakeRepairs} malformed job text field(s)`);
  }
  finishPostFilterTiming();
  finishAssemblyTiming();
  return assembled;
}

/**
 * Assemble all per-crawler summary slices into data/jobs-crawler-summaries.json.
 * Returns the assembled store or null if no slices exist.
 */
function assembleSummaries() {
  const sliceFiles = listSliceFiles(SUMMARIES_SLICES_DIR);

  if (sliceFiles.length === 0) {
    console.log('ℹ️  No per-crawler summary slices found — data/jobs-crawler-summaries.json left unchanged.');
    return null;
  }

  // Collect all slice entries
  const sliceEntries = [];
  const malformedSummary = [];
  for (const slicePath of sliceFiles) {
    const entry = readJson(slicePath, null);
    if (!entry || typeof entry.key !== 'string') {
      malformedSummary.push(path.basename(slicePath));
      continue;
    }
    sliceEntries.push(entry);
  }
  if (malformedSummary.length > 0) {
    throw new Error(
      `Refusing to assemble crawler summaries: ${malformedSummary.length} malformed slice(s):\n` +
      malformedSummary.map((m) => `  - ${m}`).join('\n') +
      `\nResolve before re-running.`,
    );
  }

  let assembledSummaryApplyUrlBackfilled = 0;
  for (const entry of sliceEntries) {
    for (const listKey of ['newJobs', 'updatedJobs', 'removedJobs', 'unchangedJobs']) {
      if (!Array.isArray(entry[listKey])) continue;
      for (const job of entry[listKey]) {
        if (backfillApplyUrlFromDetail(job)) assembledSummaryApplyUrlBackfilled++;
      }
    }
  }
  if (assembledSummaryApplyUrlBackfilled > 0) {
    console.log(`  🔗 Summary handoff normalize: applyUrl backfilled ${assembledSummaryApplyUrlBackfilled}`);
  }

  // Merge with existing global summaries: slice entries take precedence over
  // entries from the monolithic store (the slice is the source of truth).
  const existingStore = readCrawlerSummaryStore(DATA_SUMMARIES, { allowMissing: true });
  const sliceKeys = new Set(sliceEntries.map((e) => e.key));

  // Keep existing entries that have NOT been migrated to per-crawler slices
  const legacyEntries = existingStore.summaries.filter((s) => !sliceKeys.has(s.key));

  // ── FRO-585: Enrich summary entries with quality scores from job slices ──
  const jobSliceFiles = listSliceFiles(JOBS_SLICES_DIR);
  const jobsByCrawler = new Map();
  for (const slicePath of jobSliceFiles) {
    const slice = readJson(slicePath, null);
    if (slice && Array.isArray(slice.jobs) && slice.crawlerKey) {
      jobsByCrawler.set(slice.crawlerKey, slice.jobs);
    }
  }

  for (const entry of sliceEntries) {
    const crawlerJobs = jobsByCrawler.get(entry.key);

    // Always set activeJobCount from the actual job slice — the source of truth.
    // summary.total only reflects the last crawl run and is 0 on earlyExit.
    entry.activeJobCount = crawlerJobs ? crawlerJobs.length : 0;

    if (crawlerJobs && crawlerJobs.length > 0) {
      const qualityAggregate = computeCrawlerQualityAggregate(crawlerJobs, entry.key);
      entry.qualityScore = {
        avgScore: qualityAggregate.avgScore,
        breakdown: qualityAggregate.breakdown,
        jobCount: qualityAggregate.jobCount,
        lastUpdated: qualityAggregate.lastUpdated,
        worstJobs: qualityAggregate.worstJobs,
      };
    }
  }

  // Most-recently-generated entries first
  const sortedSliceEntries = [...sliceEntries].sort((a, b) => {
    const tA = a.generatedAt || '';
    const tB = b.generatedAt || '';
    return tB.localeCompare(tA);
  });

  const payload = {
    updatedAt: new Date().toISOString(),
    summaries: [...sortedSliceEntries, ...legacyEntries].slice(0, 120),
  };

  return payload;
}

/* ── Expired jobs assembly ─────────────────────────────────────────────── */

/**
 * Normalize a source slice and persist the repair before aggregation can cap it.
 * Route ownership is repaired here too, while the source slice is still the
 * complete population. Returns the number of persisted repairs, including zero
 * for an already-clean slice so callers can keep their existing flow unchanged.
 */
export function normalizeAndPersistExpiredSlice(slicePath, entries, options = {}) {
  // offensive_repair (K7) applies to archived records too: their soft-landing
  // pages and `sitemap-jobs-expired-*` URLs come from these slugs.
  const offensive = repairOffensiveJobsInPlace(entries, { preferSourceSlug: true });
  const normalized = normalizeExpiredAtEntries(entries, options)
    + entries.reduce((count, job) => count + repairJobTranslationSemanticsInPlace(job), 0)
    + offensive.records
    + repairExpiredPersonalJobContacts(expiredSliceKeyOf(path.basename(slicePath)), entries);
  const routeResult = collapseDuplicateRouteEntries(entries, {
    source: `${options.source || 'assemble-expired-slice'}/route-repair`,
    // This is the publication boundary: keep an ambiguous record separate,
    // but never publish the same locale route under two expired records.
    repairUnprovenCollisions: true,
  });
  const routeChanged = routeResult.collapsed > 0 || routeResult.repairedRoutes > 0;
  if (routeChanged) entries.splice(0, entries.length, ...routeResult.entries);
  const repaired = normalized + (routeChanged
    ? routeResult.collapsed + routeResult.repairedRoutes
    : 0);
  // `writeJson` is the writeJsonAtomic import above. Keep the repair atomic:
  // this helper runs before the aggregate cap and must not leave a truncated
  // source slice if the process is interrupted during persistence.
  if (repaired > 0) writeJson(slicePath, entries);
  return repaired;
}

/**
 * offensive_repair (K7) for the persisted expired slices, on their own.
 *
 * A cache HIT restores only the assembled aggregates; the repair that a full
 * run persists into `data/jobs/expired/by-crawler/*.json` is NOT in the cache,
 * and the deploy ships those slices (prepared snapshot) to the soft-landing
 * pages and `sitemap-jobs-expired-*`. Without this pass an offensive slug of an
 * archived record stays published for as long as the cache keeps hitting. Same
 * pure repair, same per-slice claims as `normalizeAndPersistExpiredSlice`, so
 * the result equals what the full run persisted. Idempotent; a clean slice is
 * not rewritten.
 *
 * @returns {{ slices: number, records: number, slugs: number, titles: number }}
 */
export function repairOffensiveExpiredSlices({ sliceDir = EXPIRED_SLICES_DIR } = {}) {
  const total = { slices: 0, records: 0, slugs: 0, titles: 0 };
  for (const slicePath of listSliceFiles(sliceDir)) {
    const entries = readJson(slicePath, null);
    // The full run refuses a malformed expired slice; a skip here would hide
    // an unrepaired one.
    if (!Array.isArray(entries)) {
      throw new Error(`offensive_repair: expired slice ${path.basename(slicePath)} is unreadable or not an array`);
    }
    const repaired = repairOffensiveJobsInPlace(entries, { preferSourceSlug: true });
    const contacts = repairExpiredPersonalJobContacts(expiredSliceKeyOf(path.basename(slicePath)), entries);
    if (repaired.records === 0 && contacts === 0) continue;
    try {
      writeJson(slicePath, entries);
    } catch (err) {
      throw new Error(`offensive_repair: cannot persist expired slice ${path.basename(slicePath)}: ${err?.message || err}`, { cause: err });
    }
    total.slices += 1;
    total.records += repaired.records;
    if (contacts > 0) console.log(`  🛡️  expired personal contacts: ${contacts} records repaired`);
    total.slugs += repaired.slugs;
    total.titles += repaired.titles;
  }
  return total;
}

/**
 * Repair persisted expired routes after active assembly has established the
 * current route owners. The caller runs this before aggregate assembly and
 * applies the same pure repair to the in-memory aggregate for legacy entries
 * that exist only in the old aggregate file.
 */
export function repairExpiredArchiveSlicesAgainstActive(
  activeJobs,
  { sliceDir = EXPIRED_SLICES_DIR, ceilingOptions = {} } = {},
) {
  // An empty active assembly is valid: the uncapped slice still needs route
  // canonicalization before the live route-recovery observer reads it.
  if (!Array.isArray(activeJobs)) {
    return {
      changed: 0,
      repairedRoutes: 0,
      collapsedRoutes: 0,
      details: [],
      ghostCount: 0,
      mergedSlugs: 0,
      retainedGhostCount: 0,
    };
  }
  const slicesHeap = startHeapPhase('expired slices: route repair');
  let changed = 0;
  let repairedRoutes = 0;
  let collapsedRoutes = 0;
  const details = [];
  const allEntries = [];
  let malformed = false;
  // The active route set is constant for this entire scan. Rebuilding this
  // index for every crawler slice made cold assembly scale as active jobs ×
  // slice count, even when the archive needed no route changes.
  const activeRouteOwners = createActiveRouteOwnersIndex(activeJobs);
  for (const slicePath of listSliceFiles(sliceDir)) {
    const entries = readJson(slicePath, null);
    if (!Array.isArray(entries)) {
      malformed = true;
      continue;
    }
    // The aggregate pass below collapses duplicate route components in memory,
    // but the live route-recovery observer reads this uncapped slice directly.
    // Canonicalize the persisted slice first so an internal expired/expired
    // collision cannot survive outside the aggregate's publication cap.
    const collapsed = collapseDuplicateRouteEntries(entries, {
      source: `assemble-jobs-dataset/expired-slice/${path.basename(slicePath)}`,
      // The uncapped slice is published to route-recovery consumers directly;
      // preserve both records while giving a shared route one deterministic
      // owner before the aggregate cap is applied.
      repairUnprovenCollisions: true,
    });
    const archiveChanged = collapsed.collapsed > 0 || collapsed.repairedRoutes > 0;
    const workingEntries = archiveChanged ? collapsed.entries : entries;
    collapsedRoutes += collapsed.collapsed;
    changed += collapsed.collapsed + collapsed.repairedRoutes;
    repairedRoutes += collapsed.repairedRoutes;
    if (details.length < 20) details.push(...(collapsed.repairDetails || []));

    const result = repairExpiredRoutesAgainstActive(workingEntries, activeJobs, { activeRouteOwners });
    if (result.changed > 0) {
      writeJson(slicePath, workingEntries);
      changed += result.changed;
      repairedRoutes += result.repairedRoutes;
      if (details.length < 20) details.push(...result.details);
    } else if (archiveChanged) {
      writeJson(slicePath, workingEntries);
    }
    // Only ghost reconciliation reads this population, and it matches on
    // identity, title, company, location and routes. Its removals re-read the
    // slices, so the descriptions must not stay alive for the whole corpus.
    for (const entry of workingEntries) allEntries.push(withoutDescriptions(entry));
    slicesHeap.sample(path.basename(slicePath));
  }
  slicesHeap.finish();

  // Ghost reconciliation used to see only the capped aggregate assembled
  // below. A same-posting expired entry beyond EXPIRED_JOBS_CAP therefore
  // survived in its uncapped source slice and still owned the active route.
  // Scan the complete slice corpus before aggregation so the cap remains a
  // publication limit, never a correctness boundary.
  const ghostHeap = startHeapPhase('expired slices: ghost reconciliation');
  const ghostRepair = malformed
    ? { ghostCount: 0, mergedSlugs: 0 }
    : reconcileGhostExpired(activeJobs, allEntries, { sliceDir });
  ghostHeap.finish();
  // The repairs above rewrite one file at a time. A malformed slice is left to
  // the reader that reports it: rebalancing would throw on it here.
  if (!malformed) rebalanceOversizeExpiredSlices({ ...ceilingOptions, dir: sliceDir });

  return {
    changed,
    repairedRoutes,
    collapsedRoutes,
    details,
    ghostCount: ghostRepair.ghostCount,
    mergedSlugs: ghostRepair.mergedSlugs,
    retainedGhostCount: ghostRepair.retainedGhostCount ?? 0,
  }
}

/**
 * Assemble all per-crawler expired job slices into data/expired-jobs.json.
 * Each slice is an array of expired job entries with slugs as unique keys.
 * When no slice exists, carry the legacy aggregate through the same caller
 * path so active-route ownership repair can still run before persistence.
 * Returns the assembled array, or null if neither slices nor a legacy
 * aggregate exists.
 *
 * The path overrides are used by the isolated regression test; production
 * callers use the repository defaults.
 */
function relabelExpiredArchiveEntries(entries) {
  const expiredBrandLabels = declaredBrandLabels();
  applyDeclaredBrandRelabel(entries, expiredBrandLabels);
  // Archive rows keep the title-derived slug their pages are served under.
  refreshDeclaredBrandSlugs(entries, expiredBrandLabels, { keepBrandedSlugs: false });
}

export function assembleExpiredJobs({ sliceDir = EXPIRED_SLICES_DIR, aggregatePath = DATA_EXPIRED } = {}) {
  const sliceFiles = listSliceFiles(sliceDir);

  if (sliceFiles.length === 0) {
    const legacyEntries = readJson(aggregatePath, null);
    if (!Array.isArray(legacyEntries)) {
      console.log('ℹ️  No per-crawler expired job slices or readable legacy archive found — expired archive left unchanged.');
      return null;
    }

    // The legacy aggregate is still a live source when slice generation is
    // absent (for example during a partial crawler rollout). Keep it in the
    // normal return path so the caller repairs route ownership against the
    // active dataset and persists the repaired archive below.
    const retainedLegacyEntries = filterRetiredJobPostings(legacyEntries);
    repairOffensiveJobsInPlace(retainedLegacyEntries, { preferSourceSlug: true });
    normalizeExpiredAtEntries(retainedLegacyEntries, { source: 'assemble/legacy-aggregate' });
    const collapsedLegacy = collapseDuplicateRouteEntries(retainedLegacyEntries, {
      source: 'assemble-jobs-dataset/expired-legacy',
      repairUnprovenCollisions: true,
    });
    relabelExpiredArchiveEntries(collapsedLegacy.entries);
    console.log(`  📄 No per-crawler expired slices: carried ${collapsedLegacy.entries.length} legacy archive entries into assembly`);
    return collapsedLegacy.entries;
  }

  // Keyed by companyKey+slug, not bare slug — this aggregates EVERY
  // crawler's expired slice into one Map, and two companies' jobs sharing a
  // computed slug would silently drop one company's expired-job record here
  // (same collision class fixed in scatter-jobs-to-slices.mjs /
  // reconcile-job-slugs.mjs for issue #3734).
  const expiredKey = (entry) => `${entry.companyKey || ''}::${entry.slug}`;
  const bySlug = new Map();
  const projectedArchiveIdentities = new Map();
  const contactPolicyByArchiveKey = new Map();
  let totalSliceEntries = 0;
  const malformedExpired = [];

  // Every file is validated before the first one is rewritten below. The parsed
  // rows are dropped at once: only one file is held at a time in either pass.
  const validateHeap = startHeapPhase('expired assembly: validate slices');
  for (const slicePath of sliceFiles) {
    if (!Array.isArray(readJson(slicePath, null))) {
      malformedExpired.push(path.basename(slicePath));
    }
    validateHeap.sample(path.basename(slicePath));
  }
  validateHeap.finish();
  if (malformedExpired.length > 0) {
    throw new Error(
      `Refusing to assemble expired slices: ${malformedExpired.length} malformed:\n` +
      malformedExpired.map((m) => `  - ${m}`).join('\n') +
      `\nResolve before re-running.`,
    );
  }

  const descriptions = createExpiredDescriptionSpill();
  const readHeap = startHeapPhase('expired assembly: normalize and dedupe slices');
  for (const slicePath of sliceFiles) {
    const entries = readJson(slicePath, null);
    // Validated above: only a concurrent writer can get here.
    if (!Array.isArray(entries)) {
      throw new Error(`Refusing to assemble expired slices: ${path.basename(slicePath)} changed during assembly`);
    }
    totalSliceEntries += entries.length;
    // Repair before the entries reach the sort + `slice(0, EXPIRED_JOBS_CAP)`
    // below: `compareExpiredAt` sends an unparseable value to the tail, which
    // past the cap means the soft landing for a still-indexed URL disappears.
    normalizeAndPersistExpiredSlice(slicePath, entries, {
      source: `assemble/${path.basename(slicePath)}`,
    });
    const crawlerKey = expiredSliceKeyOf(path.basename(slicePath));
    const hasContactPolicy = hasExpiredPersonalJobContactPolicy(crawlerKey);
    for (const entry of entries) {
      if (isRetiredJobPosting(entry)) continue;
      if (!entry.slug) continue;
      if (hasContactPolicy) contactPolicyByArchiveKey.set(expiredKey(entry), crawlerKey);
      if (entry.sourceIdentity && entry.employerAttribution) {
        const owners = projectedArchiveIdentities.get(entry.sourceIdentity) || [];
        owners.push(entry);
        projectedArchiveIdentities.set(entry.sourceIdentity, owners);
      }
      const key = expiredKey(entry);
      const existing = bySlug.get(key);
      // Keep the most recently expired entry for each slug
      if (!existing || compareExpiredAt(entry.expiredAt, existing.expiredAt) >= 0) {
        bySlug.set(key, entry);
        // After the slice was persisted above, which needs the full rows.
        descriptions.detach(entry);
      }
    }
    readHeap.sample(path.basename(slicePath));
  }
  readHeap.finish();

  const collapseHeap = startHeapPhase('expired assembly: merge aggregate, collapse and cap');
  // Also merge any existing aggregated expired-jobs.json (from deploy-time cleanup)
  const existingAgg = readJson(aggregatePath, []);
  if (Array.isArray(existingAgg)) {
    normalizeExpiredAtEntries(existingAgg, { source: 'assemble/existing-aggregate' });
    for (const entry of existingAgg) {
      if (isRetiredJobPosting(entry)) continue;
      // The owning slice's evidence supersedes a cached copy of this posting.
      // Move its historical routes even when the cache still has an older slug.
      if (!entry.slug) continue;
      const projectedOwners = projectedArchiveIdentities.get(entry.sourceIdentity);
      const projected = projectedOwners?.find((row) => row.slug === entry.slug) || projectedOwners?.[0];
      if (projected) {
        if (!carryReplacedExpiredEntry(projected, entry, 'assemble/expired-employer-attribution')) {
          throw new Error(`Cannot retain historical routes for repaired archive entry ${projected.slug}`);
        }
        continue;
      }
      const key = expiredKey(entry);
      // The aggregate wins on equal timestamps and can carry an older, raw
      // copy of a row already repaired in its authoritative slice.
      repairExpiredPersonalJobContacts(contactPolicyByArchiveKey.get(key), [entry]);
      const existing = bySlug.get(key);
      if (!existing || compareExpiredAt(entry.expiredAt, existing.expiredAt) >= 0) {
        bySlug.set(key, entry);
        descriptions.detach(entry);
      }
    }
  }
  collapseHeap.sample('existing aggregate merged');

  // Sort by expiredAt descending, cap at EXPIRED_JOBS_CAP.
  // `expiredKey` dedups on companyKey + CURRENT slug, which two entries whose
  // `previousSlugs` overlap both survive: they then own the same locale route
  // and the soft landing for that URL is ambiguous. Collapse by route before
  // capping — same primitive the slice writers use, route-union preserving.
  const collapsedExpired = collapseDuplicateRouteEntries(
    [...bySlug.values()].sort((a, b) => compareExpiredAt(b.expiredAt, a.expiredAt)),
    {
      source: 'assemble-jobs-dataset/expired',
      // The aggregate is another publication boundary. Generic archive
      // writers stay fail-closed; assembly must nevertheless make its live
      // route ownership invariant true without merging unknown records.
      repairUnprovenCollisions: true,
    },
  );
  let assembled = filterRetiredJobPostings(collapsedExpired.entries);
  if (assembled.length > EXPIRED_JOBS_CAP) {
    assembled = assembled.slice(0, EXPIRED_JOBS_CAP);
  }
  for (const entry of assembled) descriptions.restore(entry);

  // Expired entries carry `company` too, and feed the soft-landing pages that
  // sit under the same employer brand. Reconcile them in the same pass so a
  // corrected label does not read one way on the active page and another on
  // the expired one.
  relabelExpiredArchiveEntries(assembled);
  collapseHeap.finish();

  console.log(`  📄 ${sliceFiles.length} expired slices: ${totalSliceEntries} entries → ${assembled.length} unique slugs`);
  return assembled;
}

function publicJobRecord(job) {
  return { ...job, ...publicJobSlugHistory(job) };
}

export function persistExpiredArchive(entries, {
  aggregatePath = DATA_EXPIRED,
  publicPath = PUBLIC_EXPIRED,
} = {}) {
  const publishableEntries = filterRetiredJobPostings(entries);
  writeJson(aggregatePath, publishableEntries, { streamArray: true });
  fs.mkdirSync(path.dirname(publicPath), { recursive: true });
  writeJson(publicPath, publishableEntries.map(publicJobRecord), { streamArray: true });
}

/* ── Auto slug-history tracking ────────────────────────────────────── */

/** Flat previous slugs of `job` that no supported locale bucket claims. */
function flatOnlyPreviousSlugs(job) {
  const bucketed = new Set(LOCALES.flatMap((locale) => (
    job?.previousSlugsByLocale?.[locale] || []
  )));
  return new Set((job?.previousSlugs || [])
    .filter((slug) => typeof slug === 'string' && slug && !bucketed.has(slug)));
}

/**
 * Compare the just-assembled active jobs against the PRIOR snapshot of
 * `data/jobs.json` (captured before assembly began). For each job whose
 * stable identity matches a prior entry but whose slug or per-locale slug
 * differs from before, append the OLD slug(s) into the active job's
 * `previousSlugs` / `previousSlugsByLocale`. This closes the upstream
 * gap that previously fed the GSC 404 cohort:
 *   - Translation drift (re-translated title produces a new locale slug)
 *   - Tail-hash mutation (`-ncbhm0` → `-9yar0z` between crawls)
 *   - Source-side rename (employer edits the title on the source ATS)
 *
 * Without this step, downstream consumers (jobsSeoPagesPlugin's
 * previousSlugs bridge, sitemap entries, GSC orphan ingestion) never
 * learn about the old slug → cold visits 404 until the next manual
 * GSC CSV import + bridge plugin run.
 *
 * Side-effect: mutates active job entries in place.
 * Returns: { driftCount, mergedSlugs }.
 */
export function trackSlugHistoryDrift(priorJobs, activeJobs) {
  if (!Array.isArray(activeJobs)) {
    return { driftCount: 0, mergedSlugs: 0 };
  }

  if (!Array.isArray(priorJobs) || priorJobs.length === 0) {
    // The assembled writer can receive a snapshot without a prior run (or a
    // partially recovered one). Still apply the ownership ratchet: an alias
    // whose URL-derived hash identifies a different active job must never be
    // left on the claimant merely because there was no carry-forward pass.
    decontaminateJobs(activeJobs);
    return { driftCount: 0, mergedSlugs: 0 };
  }

  // Index prior jobs by stable identity (URL-first, with buildStableJobIdentity fallback).
  const priorByIdentity = new Map();
  for (const pj of priorJobs) {
    const id = assemblerIdentity(pj);
    if (!id) continue;
    // Last-write-wins on duplicates (shouldn't happen in a well-formed jobs.json).
    priorByIdentity.set(id, pj);
  }

  let driftCount = 0;
  let mergedSlugs = 0;

  for (const job of activeJobs) {
    const id = assemblerIdentity(job);
    if (!id) continue;
    const prior = priorByIdentity.get(id);
    if (!prior) continue;

    // Snapshot "already known" values BEFORE mutation, so carry-forward below
    // doesn't re-add values that are already the job's current active slug
    // (per-locale or master) or already tracked anywhere.
    const knownNew = new Set();
    if (job.slug) knownNew.add(String(job.slug));
    for (const s of Object.values(job.slugByLocale || {})) if (s) knownNew.add(String(s));
    for (const s of (job.previousSlugs || [])) if (s) knownNew.add(String(s));
    if (job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object') {
      for (const arr of Object.values(job.previousSlugsByLocale)) {
        for (const s of (arr || [])) if (s) knownNew.add(String(s));
      }
    }

    let driftedThisJob = false;

    // Flat + per-locale slug drift → journaled capture (addPreviousSlugForLocale),
    // same helper the per-crawl write path uses.
    const lost = captureLostSlugs(job, prior.slugByLocale || {}, prior.slug || '', 20);
    if (lost.length > 0) {
      for (const s of lost) knownNew.add(String(s));
      mergedSlugs += lost.length;
      driftedThisJob = true;
    }

    // Also carry forward any previousSlugs from the prior entry that aren't
    // already on the current entry (defensive: keeps the history monotonically
    // growing even if a crawler slice rewrites the record from scratch).
    const priorFlatOnly = flatOnlyPreviousSlugs(prior);
    for (const s of (prior.previousSlugs || [])) {
      const sStr = String(s || '');
      // A flat-only entry is restored after both passes, in its own form.
      if (!sStr || knownNew.has(sStr) || priorFlatOnly.has(sStr)) continue;
      addPreviousSlugForLocale(job, 'it', sStr, DEFAULT_PREV_SLUG_CAP, 'trackSlugHistoryDrift/carry-forward-flat');
      knownNew.add(sStr);
      mergedSlugs++;
      driftedThisJob = true;
    }
    if (prior.previousSlugsByLocale && typeof prior.previousSlugsByLocale === 'object') {
      for (const [locale, arr] of Object.entries(prior.previousSlugsByLocale)) {
        for (const s of (arr || [])) {
          const sStr = String(s || '');
          if (!sStr) continue;
          // FRO-prev-slug-attribution: do NOT short-circuit on knownNew here —
          // an entry may already be in the flat array (from the block above)
          // but still missing from the locale bucket. Bridge-page emission
          // routes through previousSlugsByLocale[locale] preferentially, so
          // we must hydrate the locale bucket even when flat already has it.
          // Dedup per-locale instead.
          const bucket = (job.previousSlugsByLocale && job.previousSlugsByLocale[locale]) || [];
          if (bucket.includes(sStr)) continue;
          addPreviousSlugForLocale(job, locale, sStr, DEFAULT_PREV_SLUG_CAP, 'trackSlugHistoryDrift/carry-forward-locale');
          knownNew.add(sStr);
          mergedSlugs++;
          driftedThisJob = true;
        }
      }
    }

    // The prior flat-only entries were served under all four locales. Bucketing
    // one (here, or earlier in this run) narrows it to that locale: 42 EOC jobs
    // had their flat history trimmed by the runner on 2026-11-28 and restored
    // into the Italian bucket, and en/de URLs left the site.
    for (const s of priorFlatOnly) {
      const narrowed = LOCALES.some((locale) => (
        !getPreviousSlugsForLocale(job, locale).includes(s) && !isSelfCanonicalPreviousSlug(job, locale, s)
      ));
      if (!narrowed) continue;
      restoreFlatOnlyRoute(job, s, 'trackSlugHistoryDrift/carry-forward-flat');
      if (!knownNew.has(s)) mergedSlugs++;
      knownNew.add(s);
      driftedThisJob = true;
    }

    if (driftedThisJob) driftCount++;
  }

  // Carry-forward is deliberately defensive and may replay a contaminated
  // assembled snapshot. Reconcile after the whole fleet is present, so the
  // stable URL-derived owner wins regardless of crawler/job iteration order.
  // The helper is idempotent: a second writer pass sees no redirect plan.
  decontaminateJobs(activeJobs);

  return { driftCount, mergedSlugs };
}

/* ── Ghost expired reconciliation ──────────────────────────────────── */

/**
 * Cross-reference expired jobs against active jobs to find "ghosts" —
 * expired entries that refer to jobs still active under a different slug
 * (due to title retranslation). Removes ghosts from expired, merges their
 * old slugs into previousSlugs on the matching active job, and updates
 * the per-crawler slices on disk.
 *
 * Matched on title+company+location, NOT title+company alone: high-volume
 * retail/multi-site employers (Coop, Migros, ...) post the SAME generic
 * title (e.g. "Verkäufer:in Food") at dozens-to-hundreds of distinct store
 * locations under one company name. A title+company-only key collapses all
 * of those DIFFERENT real postings onto whichever active job happens to be
 * "first" in iteration order, so an expired job from Store A gets treated as
 * a "ghost" of an unrelated still-active posting at Store B and its slugs get
 * merged onto the wrong job's previousSlugs — cross-job contamination (issue
 * #4602: 669 misattributed slugs across 24 slices, concentrated in
 * coop-ticino.json at 441/24 where "Verkäufer:in Food"||"Coop Genossenschaft"
 * alone matched 198 postings across 128 distinct locations). Location doesn't
 * change on a same-posting retranslation, so adding it as a third key segment
 * keeps the intended match (title+company unchanged, slug changed) while
 * rejecting the false-positive collisions across different store locations.
 *
 * Exact source evidence with a unique stable ID can also supply a candidate
 * when the metadata changed. Route ownership and full coverage still apply.
 *
 * Returns { cleanedExpired, ghostCount, mergedSlugs, retainedGhostCount }.
 */
export function reconcileGhostExpired(activeJobs, expiredJobs, { sliceDir = EXPIRED_SLICES_DIR } = {}) {
  if (!activeJobs?.length || !expiredJobs?.length) {
    return { cleanedExpired: expiredJobs || [], ghostCount: 0, mergedSlugs: 0, retainedGhostCount: 0 };
  }

  // Keep every active record for a metadata key. Shared title/company/location
  // fields are a candidate set, never identity proof by themselves.
  const activeByTCL = new Map();
  const activeByStableId = new Map();
  const stableIdOf = (job) => typeof job.id === 'string' ? job.id.trim() : '';
  for (const j of activeJobs) {
    const id = stableIdOf(j);
    if (id) activeByStableId.set(id, activeByStableId.has(id) ? null : j);
    const key = postingMetadataKey(j);
    const candidates = activeByTCL.get(key) || [];
    candidates.push(j);
    activeByTCL.set(key, candidates);
  }

  // Index the canonical paths each active row can emit. Locale+slug alone is
  // not route identity: a TI and ZH posting can share both while serving
  // separate URLs. Keep unresolved ownership claims as blockers.
  const activeRouteOwners = new Map();
  for (const j of activeJobs) {
    for (const claim of jobDetailOwnershipRouteClaimsFor(j, { expired: false })) {
      const owners = activeRouteOwners.get(claim.routeKey) || new Set();
      owners.add(j);
      activeRouteOwners.set(claim.routeKey, owners);
    }
  }

  const archiveIdCounts = new Map();
  for (const record of expiredJobs) {
    const id = stableIdOf(record);
    if (id) archiveIdCounts.set(id, (archiveIdCounts.get(id) || 0) + 1);
  }

  const ghostIds = new Set();
  const ghostEvidenceById = new Map();
  let mergedSlugs = 0;
  const postingProof = createPostingProof(activeJobs, expiredJobs);
  const ambiguous = ambiguousGhostArchiveEntries(expiredJobs);

  for (const ej of expiredJobs) {
    if (ambiguous.has(ej)) continue;
    const key = postingMetadataKey(ej);
    const metadataCandidates = activeByTCL.get(key) || [];
    const id = stableIdOf(ej);
    const stableIdMatch = activeByStableId.get(id);
    // Corrected metadata can hide a proven twin from the metadata lookup.
    // Already-owned routes can leave the archive without transferring aliases.
    const exactMatch = stableIdMatch && !metadataCandidates.includes(stableIdMatch)
      && archiveIdCounts.get(id) === 1
      && sameStableIdAndExactOwnPostingUrl(ej, stableIdMatch)
      && postingProof.sameDeclaredPosting(ej, stableIdMatch)
      ? stableIdMatch
      : null;
    const candidates = exactMatch ? [...metadataCandidates, exactMatch] : metadataCandidates;
    if (candidates.length === 0) continue;

    const expiredIdentities = archiveRecordSourceIdentities(ej);
    const identityMatches = candidates.filter((candidate) => ghostArchiveNamesPosting(ej, candidate));
    let match = null;
    if (expiredIdentities.size > 0) {
      // Stable archive identity must select exactly one active posting. A
      // missing active identity, a mismatch, or a duplicated identity stays
      // archived.
      if (identityMatches.length !== 1) continue;
      match = identityMatches[0];
    } else {
      // Preserve the bounded legacy fallback only when neither side has
      // stable identity and the metadata key has exactly one active candidate.
      if (candidates.length !== 1 || identityMatches.length !== 1) continue;
      if (stablePostingIdentities(candidates[0]).size > 0) continue;
      match = candidates[0];
    }

    // Examine every emitted archive path and every active owner. An unknown
    // canton or alias owner blocks the slug key; a matching slug in a distinct
    // canton remains a separate route with no overlap.
    const expiredClaims = jobDetailOwnershipRouteClaimsFor(ej, { expired: true });
    if (expiredClaims.length === 0 || expiredClaims.some((claim) => !claim.resolved || !claim.path)) continue;
    if (expiredClaims.some((claim) => (
      activeRouteOwners.has(`unresolved:${JSON.stringify([claim.locale, claim.slug])}`)
    ))) continue;
    const routeOwners = [];
    for (const claim of expiredClaims) {
      const owners = activeRouteOwners.get(claim.routeKey);
      if (!owners?.size) continue;
      routeOwners.push({ routeKey: claim.routeKey, owners });
    }
    if (routeOwners.some(({ owners }) => owners.size !== 1 || !owners.has(match))) continue;
    const overlapRouteKey = routeOwners[0]?.routeKey || null;
    if (!match || !overlapRouteKey) continue;
    // Only the matched archive identity may inherit this route evidence.
    const ghostId = ghostReconciliationEntryIdentity(ej);
    if (!ghostId) continue;
    ghostIds.add(ghostId);
    ghostEvidenceById.set(ghostId, {
      match,
      overlapRouteKey,
      overlapJob: match,
      exactIdentityMatch: match === exactMatch,
    });

    // The match above may rest on merge history, a raw id or a URL key that
    // drops the fragment: enough to find a candidate, not to give it routes.
    // Routes move only on identities each record declares for itself (or when
    // neither declares any); per-locale history also needs a single-posting
    // token. Otherwise the record keeps its routes. Nothing is evicted.
    const mayMoveRoutes = postingProof.sameDeclaredPosting(ej, match)
      || (stablePostingIdentities(ej).size === 0 && stablePostingIdentities(match).size === 0);
    if (mayMoveRoutes && match !== exactMatch) {
      mergedSlugs += mergeGhostRoutes(match, ej, { proven: postingProof.sameSinglePosting(ej, match) });
    }
  }

  // Ghost reconciliation runs after the active assembly's normal ownership
  // pass and can replay a stale hash-tailed bridge carried by the expired
  // record. Reconcile only after the complete merge, so the final in-memory
  // active snapshot is order-independent and cannot regrow cross-job history
  // when it is later projected back to crawler slices (#17834).
  decontaminateJobs(activeJobs);

  // A ghost record leaves only when its active match serves every route it
  // served, judged on the final active snapshot. The deploy mines routes from
  // the expired slices left on disk (mine-all-job-slugs.mjs), so a kept record
  // keeps its pages. Removal is by identity: one record that must stay keeps
  // every record sharing that identity.
  const retainedIds = new Set();
  let allActiveRoutes = null;
  const activeRoutes = () => (allActiveRoutes ??= new Set(activeJobs.flatMap((job) => (
    jobDetailOwnershipRouteClaimsFor(job, { expired: false })
      .filter((claim) => claim.resolved && claim.path)
      .map((claim) => claim.path)
  ))));
  for (const ej of expiredJobs) {
    const id = ghostReconciliationEntryIdentity(ej);
    if (!ghostIds.has(id)) continue;
    const evidence = ghostEvidenceById.get(id);
    const routesOutsideMatch = evidence?.exactIdentityMatch ? () => new Set() : activeRoutes;
    if (!holdsEveryRoute(evidence?.match, ej, routesOutsideMatch)) retainedIds.add(id);
  }
  for (const id of retainedIds) ghostIds.delete(id);

  // Filter out ghosts
  const cleanedExpired = expiredJobs.filter(ej => {
    const id = ghostReconciliationEntryIdentity(ej);
    return !ghostIds.has(id);
  });

  const ghostCount = ghostIds.size;
  const retainedGhostCount = retainedIds.size;

  // Update per-crawler expired slices on disk — remove ONLY the detected
  // ghosts. The previous implementation kept an entry only if it appeared in
  // `cleanedSlugSet` (derived from the EXPIRED_JOBS_CAP-capped `expiredJobs`),
  // which silently DROPPED every long-tail entry beyond the 5000-most-recent
  // cap from the slices whenever any ghost existed. That re-capped the slices
  // and defeated the uncapped slice-content coverage the soft-landing build
  // plugin relies on (jobsSeoPagesPlugin reads the slices directly to render
  // orphan pages past the cap — e.g. the USI André Corboz PhD page). Filtering
  // by `ghostIds` removes the ghosts and nothing else, so cap-excluded
  // long-tail entries survive in the slices.
  if (ghostCount > 0) {
    const sliceFiles = listSliceFiles(sliceDir);
    for (const fp of sliceFiles) {
      const slice = readJson(fp, null);
      if (!Array.isArray(slice)) continue;
      const ambiguousSliceEntries = ambiguousGhostArchiveEntries(slice);
      const removed = [];
      const cleaned = slice.filter(ej => {
        const id = ghostReconciliationEntryIdentity(ej);
        if (ghostIds.has(id) && !ambiguousSliceEntries.has(ej)) {
          removed.push(ej);
          return false;
        }
        return true;
      });
      if (cleaned.length < slice.length) {
        const previousRaw = fs.readFileSync(fp, 'utf8');
        const candidateRaw = `${JSON.stringify(cleaned, null, 2)}\n`;
        const proofEntries = removed.map((ej) => {
          const id = ghostReconciliationEntryIdentity(ej);
          const evidence = ghostEvidenceById.get(id);
          return {
            expired: ej,
            match: evidence?.match,
            overlapRouteKey: evidence?.overlapRouteKey || null,
            overlapJob: evidence?.overlapJob || null,
          };
        });
        writeJson(fp, cleaned, {
          housekeepingProof: {
            schemaVersion: 1,
            type: 'ghost-expired-reconciliation',
            path: path.relative(ROOT, fp).split(path.sep).join('/'),
            baseRaw: previousRaw,
            candidateRaw,
            entries: proofEntries,
          },
        });
        // The in-process proof above protects assembly itself. Persist the
        // same exact evidence for the later grouped-isolated commit, which
        // sees only the checkout blob and the post-merge candidate.
        if (process.env.GITHUB_RUN_ID && process.env.GITHUB_RUN_ATTEMPT) {
          const committedCandidateRaw = fs.readFileSync(fp, 'utf8');
          const ghostProof = {
            schemaVersion: 1,
            type: 'ghost-expired-reconciliation',
            path: path.relative(ROOT, fp).split(path.sep).join('/'),
            baseRaw: previousRaw,
            candidateRaw: committedCandidateRaw,
            entries: proofEntries,
          };
          writeHousekeepingProofFile(fp, [{
            operation: 'reconcile-ghost-expired',
            removedCount: slice.length - cleaned.length,
          }], {
            baseRaw: previousRaw,
            candidateRaw: committedCandidateRaw,
            metadata: ghostProof,
          });
        }
      }
    }
  }

  return { cleanedExpired, ghostCount, mergedSlugs, retainedGhostCount };
}

/* ── Meta generation ──────────────────────────────────────────────────── */

/**
 * Generate data/jobs-meta.json from the assembled jobs array.
 */
function generateMeta(jobCount, holdSummary = null) {
  const existing = readJson(DATA_META, {});
  return {
    ...existing,
    lastUpdated: new Date().toISOString(),
    totalJobs: jobCount,
    // Agency jobs kept out of publication until translated: still inventory
    // (they stay in their slices), read by check-active-jobs-regression.mjs so
    // the deploy gate counts published + held. Internal file, never served.
    translationHold: {
      held: holdSummary?.held || 0,
      byCrawler: { ...(holdSummary?.byCrawler || {}) },
      oldestHeldSince: holdSummary?.oldestHeldSince || null,
      // Same slot filters as the job-locale ratchets: their population guard
      // adds these back (tests/job-locale-consistency.test.ts).
      populationSlots: { ...(holdSummary?.populationSlots || { titles: 0, descriptions: 0 }) },
    },
    sources: {
      ...(existing.sources || {}),
      arbeitSwiss: 0,
      ubs: 0,
      migros: 0,
      tutti: 0,
      remotive: 0,
      findwork: 0,
      curatedTicino: jobCount,
    },
  };
}

/* ── Main assembly entry point ────────────────────────────────────────── */

/**
 * Run the full assembly pipeline.
 *
 * @param {object} [options]
 * @param {boolean} [options.withStats=false] - Whether to regenerate job board stats after assembly
 */

// ── FRO-585: Firestore persistence for crawler quality scores ──────────
const QUALITY_SCORES_COLLECTION = 'crawler-quality-scores';

async function persistQualityScoresToFirestore(summaries) {
  const entriesWithScores = summaries.filter((s) => s.qualityScore);
  if (entriesWithScores.length === 0) return;

  try {
    const { applicationDefault, getApps, initializeApp } = await import('firebase-admin/app');
    const { getFirestore } = await import('firebase-admin/firestore');
    if (!getApps().length) {
      if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !usesAmbientCloudCredentials(process.env)) {
        console.log('ℹ️  [QualityScores] No GOOGLE_APPLICATION_CREDENTIALS — skipping Firestore persistence');
        return;
      }
      initializeApp({ credential: applicationDefault() });
    }
    const db = getFirestore();
    const now = new Date().toISOString();

    // Chunk the write so it scales past the Firestore 500-op batch cap (one
    // entry per crawler slug — grows with crawler count; a single commit() over
    // >500 would throw and persist nothing that run).
    await commitInChunks(db, entriesWithScores, (batch, entry) => {
      const docRef = db.collection(QUALITY_SCORES_COLLECTION).doc(entry.key);
      batch.set(docRef, {
        slug: entry.key,
        avgScore: entry.qualityScore.avgScore,
        breakdown: entry.qualityScore.breakdown,
        jobCount: entry.qualityScore.jobCount,
        lastUpdated: now,
        worstJobs: (entry.qualityScore.worstJobs || []).slice(0, 5),
      }, { merge: true });
    });
    console.log(`☁️  [QualityScores] Persisted ${entriesWithScores.length} crawler quality scores to Firestore`);
  } catch (err) {
    // Non-fatal: quality scores are also in the summary JSON
    console.warn(`⚠️  [QualityScores] Firestore persistence failed (non-fatal): ${err?.message || err}`);
  }
}

async function regenerateAssemblyStats({ cacheHit = false } = {}) {
  const { generateJobBoardStats } = await import('./generate-job-board-stats.mjs');
  const result = generateJobBoardStats();
  const message = cacheHit ? 'jobs-stats regenerated on cache HIT' : 'Stats regenerated';
  console.log(`📈 ${message}: ${result.summary.totals.activeJobs} active jobs`);
}

export async function assembleJobsDataset({ withStats = false, withSummaries = true, withExpired = true, projectionOnly = false } = {}) {
  const finishDatasetTiming = startPipelinePhase('jobs-dataset', 'dataset orchestration');
  resetOffensiveRepairStats();
  // A projection is read-only with respect to both active and expired source
  // slices. Keep the API safe even when a programmatic caller omits the CLI's
  // implicit `withExpired: false` normalization.
  if (projectionOnly) withExpired = false;
  // In slice-only mode crawlers skip assembly — it runs during deploy instead.
  if (String(process.env.CRAWLER_SLICE_ONLY || '0') === '1') {
    console.log('📦 Slice-only mode: skipping assembly (will run at deploy time)');
    finishDatasetTiming('skipped');
    return;
  }

  // --- Content-addressable cache lookup ---
  // Skip the 58 s assembly when the slice fingerprint matches a previous run.
  // Inputs change on a few cron hours per day; between those events, ~80 % of
  // deploys feed identical bytes through the same pipeline.
  const finishFingerprintTiming = startPipelinePhase('jobs-dataset', 'input fingerprint and cache lookup');
  const { inputFingerprint, cacheKey, includeTranslationHeld } = computeAssembleCacheKey({ withStats, withSummaries, withExpired, projectionOnly });
  finishFingerprintTiming();
  const skipReconciliation = shouldSkipSlugReconciliation({ projectionOnly });
  if (skipReconciliation) {
    console.log('⏭️  Slug reconciliation skipped (JOBS_SKIP_RECONCILIATION=1)');
  }
  const cacheDir = path.join(CACHE_ROOT, cacheKey);
  const manifestPath = path.join(cacheDir, 'manifest.json');

  if (fs.existsSync(manifestPath)) {
    const t0 = Date.now();
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      // Invalid or unreadable manifests are cache misses.
    }
    const { requiredSnapshotFiles, allowedSnapshotFiles } = assembleCacheFileContract({
      withStats,
      withSummaries,
      withExpired,
    });
    const manifestValid = isAssembleCacheManifestValid(manifest, {
      inputFingerprint,
      cacheKey,
      includeTranslationHeld,
      withStats,
      withSummaries,
      withExpired,
      projectionOnly,
      requiredSnapshotFiles,
      allowedSnapshotFiles,
    });
    const restorePairs = [
      [path.join(cacheDir, 'jobs.json'), DATA_JOBS],
      [path.join(cacheDir, 'jobs-meta.json'), DATA_META],
    ];
    if (withExpired) {
      restorePairs.push([path.join(cacheDir, 'expired-jobs.json'), DATA_EXPIRED]);
    }
    // Preserve the --no-summaries contract: a snapshot may carry a prior
    // summary, but a runner with no prior summary can still reuse the other
    // exact outputs without manufacturing one.
    if (withSummaries || (manifestValid && manifest.snapshotFiles.includes('jobs-crawler-summaries.json'))) {
      restorePairs.push([path.join(cacheDir, 'jobs-crawler-summaries.json'), DATA_SUMMARIES]);
    }
    // Verify the exact manifest and every required file BEFORE writing
    // anything. A prefix restore, incompatible version or partial snapshot
    // must fall through to a full miss rather than half-restoring outputs.
    const allPresent = manifestValid && manifest.snapshotFiles.every((name) => {
      try { return fs.statSync(path.join(cacheDir, name)).isFile(); } catch { return false; }
    });
    if (allPresent) {
      const finishRestoreTiming = startPipelinePhase('jobs-dataset', 'restore cached artifacts');
      for (const [src, dst] of restorePairs) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        // Preserve the source mtime/atime — left over from when the
        // build-plugin cache existed and hashed these files. Cheap to
        // keep; harmless now that the plugin cache is gone.
        const srcStat = fs.statSync(src);
        fs.utimesSync(dst, srcStat.atime, srcStat.mtime);
      }
      writeJson(PUBLIC_JOBS, readJson(DATA_JOBS, []).map(publicJobRecord), { compact: true, streamArray: true });
      if (withExpired) writeJson(PUBLIC_EXPIRED, readJson(DATA_EXPIRED, []).map(publicJobRecord), { streamArray: true });
      const dt = ((Date.now() - t0) / 1000).toFixed(2);
      console.log(`✅ assemble-jobs cache HIT (key=${cacheKey.slice(0, 12)}..., restored ${restorePairs.length} files in ${dt}s)`);
      // K7c: the aggregates are repaired, the expired slices of this checkout
      // are not (the cache does not carry them): repair them before the deploy
      // snapshot packs `data/`. Then the same line the full run prints.
      // No try/catch on purpose: a slice that cannot be repaired or written
      // must stop the deploy, not ship the offensive slug it still carries.
      if (withExpired) {
        const onHit = repairOffensiveExpiredSlices();
        if (onHit.records > 0) {
          console.log(`  🛡️  offensive_repair (cache hit, expired slices): ${onHit.records} records, ${onHit.slugs} slugs in ${onHit.slices} slices`);
        }
      }
      console.log(`  🛡️  ${formatOffensiveRepairLog({ records: manifest.offensiveRepair?.records ?? 0, slugs: manifest.offensiveRepair?.slugs ?? 0 })} (from the cache manifest)`);
      finishRestoreTiming();
      // The cached jobs are reusable, but the history and its summary depend on today's run.
      if (withStats) {
        const finishStatsTiming = startPipelinePhase('jobs-dataset', 'optional job statistics');
        await regenerateAssemblyStats({ cacheHit: true });
        finishStatsTiming();
      }
      finishDatasetTiming();
      return;
    }
    const missReason = manifestValid ? 'missing snapshot files' : 'manifest does not match current inputs or assembler';
    console.log(`⚠️  assemble-jobs cache partial (key=${cacheKey.slice(0, 12)}..., ${missReason}) — running full assembly`);
  } else {
    console.log(`⚠️  assemble-jobs cache MISS (key=${cacheKey.slice(0, 12)}...) — running full assembly`);
  }

  console.log('🔧 Assembling jobs dataset from per-crawler slices...');

  // Snapshot the prior data/jobs.json BEFORE assembly overwrites it. Used
  // by trackSlugHistoryDrift() to detect translation/hash drift on
  // re-crawl and auto-populate previousSlugs[ByLocale] so the slug-bridge
  // pipeline keeps every historical URL resolving on next deploy.
  const priorJobsSnapshot = jobsFromJson(readJson(DATA_JOBS, []));

  // --- Jobs ---
  const finishActiveAssemblyTiming = startPipelinePhase('jobs-dataset', 'assemble active dataset');
  const assembledAll = await assembleJobs({ projectionOnly });
  finishActiveAssemblyTiming();
  // ── Soglia di ammissione agenzie (decisione del proprietario 2026-10-03) ──
  // Il taglio della pubblicazione è QUI: data/jobs.json e public/data/jobs.json
  // alimentano il build (jobsSeoPagesPlugin, hub, sitemap, conteggi), gli
  // alert e i feed, quindi un job trattenuto che non c'è non genera niente a
  // valle per costruzione. I pochi lettori diretti degli slice che pubblicano
  // (mining degli slug, archivio scaduti, unioni slice dei plugin, fallback)
  // applicano lo stesso predicato isHeldFromPublication. Restare negli slice lo tiene
  // nella coda di translate-pending; translate-pending, che legge ANCHE
  // data/jobs.json (fase 2b, marcatori), lo assembla con
  // JOBS_INCLUDE_TRANSLATION_HELD=1. Le riconciliazioni con l'archivio degli
  // scaduti girano sempre sui soli pubblicati: un job trattenuto non è mai
  // stato pubblico e non deve assorbire né generare route storiche.
  const finishActiveOutputTiming = startPipelinePhase('jobs-dataset', 'active dataset reconciliation and writes');
  const includeHeld = includeTranslationHeld;
  let assembled = assembledAll;
  let publishedJobs = assembledAll;
  let holdSummary = null;
  // Every reconciliation below only marks the dataset: nothing reads the two
  // large files back in between, so each phase writes them once.
  let activeDatasetPending = false;
  const flushActiveDataset = () => {
    if (!activeDatasetPending) return;
    writeJson(DATA_JOBS, assembled, { compact: true, streamArray: true });
    writeJson(PUBLIC_JOBS, assembled.map(publicJobRecord), { compact: true, streamArray: true });
    activeDatasetPending = false;
  };
  if (assembledAll !== null) {
    const hold = partitionHeldFromPublication(assembledAll);
    publishedJobs = hold.published;
    const translationHeld = hold.held.filter(canPublishIgnoringTranslationHold);
    assembled = includeHeld ? assembledAll.filter(canPublishIgnoringTranslationHold) : hold.published;
    holdSummary = { ...summarizeTranslationHold(translationHeld), populationSlots: countPopulationSlots(translationHeld) };
    console.log(`  ${formatTranslationHoldSummary(holdSummary)}${includeHeld ? ' — inclusi in data/jobs.json per translate-pending' : ''}`);
  }
  if (assembled !== null) {
    // --- Auto slug-history tracking (translation/hash drift) ---
    const drift = trackSlugHistoryDrift(priorJobsSnapshot, assembled);
    if (drift.driftCount > 0) {
      console.log(`  🧭 Slug-history drift tracked: ${drift.driftCount} jobs with changed slug, ${drift.mergedSlugs} historical slugs preserved in previousSlugs[ByLocale]`);
    }

    // Jobs with partially-populated localized descriptions are not fully
    // translated yet. Keep them out of strict completeness gates until the
    // translate-pending pipeline fills the missing locales.
    let partialDescriptionFlags = 0;
    for (const job of assembled) {
      // Skip ONLY needsRetranslation — the SAME exemption the completeness test
      // applies (tests/job-locale-completeness.test.ts skips needsRetranslation
      // only). Do NOT also skip localeMismatchSuppressed: relocalize-pending-
      // jobs.mjs can `delete needsRetranslation` then set
      // localeMismatchSuppressed=true, leaving a {suppressed, flag-absent,
      // missing-description} job that this guard would skip → never flagged →
      // test-red AND indexed (jobsSeoPagesPlugin excludes only
      // needsRetranslation===true). Aligning the skip-set to the test (matching
      // the titleByLocale guard below) closes that latent class. NOTE (PR #1990):
      // needsTranslation() now prioritises needsRetranslation first, so suppressed
      // re-flagged jobs DO re-enter the translate pool. The give-up counter cannot
      // advance (per-crawler files lack needsRetranslation post-gaveup → 'noop').
      if (job.needsRetranslation) continue;
      const descriptions = job.descriptionByLocale && typeof job.descriptionByLocale === 'object'
        ? job.descriptionByLocale
        : {};
      const missingDescription = ['it', 'en', 'de', 'fr']
        .some((locale) => !String(descriptions[locale] || '').trim());
      if (missingDescription) {
        job.needsRetranslation = true;
        partialDescriptionFlags++;
      }
    }
    if (partialDescriptionFlags > 0) {
      console.log(`  🌍 Locale completeness: flagged ${partialDescriptionFlags} jobs with partial descriptionByLocale`);
    }

    // Same contract for titleByLocale: an unflagged job is treated as
    // fully-translated and indexed in all 4 locales, and
    // tests/job-locale-completeness.test.ts holds it to full titleByLocale
    // coverage. A job whose titleByLocale lost a locale (e.g. de/en/fr present,
    // `it` dropped — Coop / Two-Spice prospective slices, the #1920 deadlock
    // class) can pass the descriptionByLocale guard above (its descriptions are
    // complete) yet still be title-incomplete, turning the test red and getting
    // indexed with a source-language title fallback. Mirror the description
    // guard so it is flagged out of the indexable set until translate-pending
    // fills the missing locale; render already falls back to `job.title`.
    // NOTE: skip ONLY needsRetranslation here, NOT localeMismatchSuppressed.
    // The completeness test exempts only needsRetranslation jobs, so a
    // localeMismatchSuppressed job with an incomplete title (the pipeline gave
    // up reconciling its locales but never set needsRetranslation) would stay
    // test-red. Flagging it needsRetranslation is the truthful state and routes
    // it out of the indexable set; translate-pending may retry, and if it
    // re-suppresses, the flag persists — stable across re-assembly.
    let partialTitleFlags = 0;
    for (const job of assembled) {
      if (job.needsRetranslation) continue;
      const titles = job.titleByLocale && typeof job.titleByLocale === 'object'
        ? job.titleByLocale
        : {};
      const missingTitle = ['it', 'en', 'de', 'fr']
        .some((locale) => !String(titles[locale] || '').trim());
      if (missingTitle) {
        job.needsRetranslation = true;
        partialTitleFlags++;
      }
    }
    if (partialTitleFlags > 0) {
      console.log(`  🌍 Locale completeness: flagged ${partialTitleFlags} jobs with partial titleByLocale`);
    }

    // --- slugByLocale completeness backfill ---
    // Fixed-translation jobs (needsRetranslation:false) MUST expose a slug for
    // every locale. Some legacy crawlers populate only the source-language slug
    // even after the i18n pipeline has run. Backfill missing entries from any
    // available slug so router lookups + sitemap-jobs entries never 404.
    let slugBackfilled = 0;
    for (const job of assembled) {
      if (job.needsRetranslation) continue;
      const sbl = job.slugByLocale && typeof job.slugByLocale === 'object'
        ? job.slugByLocale
        : (job.slugByLocale = {});
      // Pick the best fallback: existing slug, else any populated locale.
      const fallback = String(job.slug || '').trim()
        || String(sbl.it || sbl.de || sbl.en || sbl.fr || '').trim();
      if (!fallback) continue;
      for (const locale of ['it', 'en', 'de', 'fr']) {
        if (!String(sbl[locale] || '').trim()) {
          sbl[locale] = fallback;
          slugBackfilled++;
        }
      }
    }
    if (slugBackfilled > 0) {
      console.log(`  🧷 slugByLocale backfill: filled ${slugBackfilled} missing locale entries from canonical slug`);
    }

    activeDatasetPending = true;
    console.log(`✅ data/jobs.json assembled: ${assembled.length} jobs from ${listSliceFiles(JOBS_SLICES_DIR).length} slices`);

    // --- PostalCode enrichment (ensures 100% postalCode for JobPosting schema) ---
    const plzPath = path.join(ROOT, 'data', 'swiss-postal-codes.json');
    const plz = fs.existsSync(plzPath)
      ? JSON.parse(fs.readFileSync(plzPath, 'utf-8'))
      : {};
    const cantonCapitals = { TI: '6500', GR: '7000', VS: '1950', ZH: '8001', BE: '3001', SG: '9000', LU: '6003', AG: '5000', SO: '4500', BL: '4001', BS: '4001', AR: '9100', AI: '9050', GL: '8750', SH: '8200', TG: '8500', ZG: '6300', SZ: '6430', NW: '6370', OW: '6060', UR: '6460', FR: '1700', NE: '2000', JU: '2800', VD: '1003', GE: '1201' };
    let postalFilled = 0;
    for (const job of assembled) {
      const loc = (job.addressLocality || job.location || '').trim();
      if (!loc) continue;
      const official = officialPostalCodeForLocation(loc, job.canton);
      if (official.postalCode) {
        if (job.postalCode !== official.postalCode) {
          job.postalCode = official.postalCode;
          postalFilled++;
        }
        continue;
      }
      if (official.known || job.postalCode) continue;
      if (plz[loc]) { job.postalCode = plz[loc]; postalFilled++; continue; }
      const parts = loc.split(/[,·\-/]/).map(s => s.trim()).filter(Boolean);
      let found = false;
      for (const p of parts) { if (plz[p]) { job.postalCode = plz[p]; postalFilled++; found = true; break; } }
      if (found) continue;
      const m = loc.match(/\b(\d{4})\b/);
      if (m && !(Number(m[1]) >= 2020 && Number(m[1]) <= 2039)) { job.postalCode = m[1]; postalFilled++; continue; }
      const canton = (job.canton || '').toUpperCase();
      if (canton && cantonCapitals[canton]) { job.postalCode = cantonCapitals[canton]; postalFilled++; }
    }
    if (postalFilled > 0) {
      activeDatasetPending = true;
      console.log(`  📮 PostalCode enrichment: corrected/filled ${postalFilled}/${assembled.length} jobs`);
    }

    // --- Quality score enrichment (persisted for frontend sorting) ---
    let qsChanged = 0;
    for (const job of assembled) {
      const { total } = computeJobQualityScore(job);
      if (job.qualityScore !== total) { qsChanged++; }
      job.qualityScore = total;
    }
    if (qsChanged > 0) {
      activeDatasetPending = true;
      console.log(`  📊 Quality score: computed for ${assembled.length} jobs (${qsChanged} changed)`);
    }

    // --- Meta (derived from assembled jobs) ---
    // Meta counts what the site publishes, also in the translate-pending projection.
    const meta = generateMeta(publishedJobs.length, holdSummary);
    writeJson(DATA_META, meta);
    console.log(`✅ data/jobs-meta.json generated: ${publishedJobs.length} total jobs`);
  }

  // On disk before the expired phase, which can refuse a malformed archive.
  flushActiveDataset();
  finishActiveOutputTiming();

  // --- Expired jobs ---
  // Some consumers (for example the 404-risk audit) only need the active
  // dataset. Keep the expired archive and its write-time integrity guards out
  // of that read-only consumer path; the default remains the full assembly.
  const finishExpiredTiming = startPipelinePhase('jobs-dataset', 'expired archive and orphan reconciliation');
  if (withExpired) {
    let sliceRepair = { changed: 0, repairedRoutes: 0, details: [] };
    if (assembled) sliceRepair = repairExpiredArchiveSlicesAgainstActive(publishedJobs);
    if (assembled && sliceRepair.retainedGhostCount > 0) {
      console.log(`  👻 Expired slice ghost reconciliation: kept ${sliceRepair.retainedGhostCount} ghost identities whose routes the active dataset does not hold`);
    }
    // A kept record can still hand slugs to its active match, so writing the
    // active dataset back depends on the merge, not only on a removal.
    if (assembled && (sliceRepair.ghostCount > 0 || sliceRepair.mergedSlugs > 0)) {
      console.log(
        `  👻 Expired slice ghost reconciliation: removed ${sliceRepair.ghostCount} ghost expired entries, `
        + `merged ${sliceRepair.mergedSlugs} slugs into active previousSlugs`,
      );
      activeDatasetPending = true;
    }
    const expiredJobs = assembleExpiredJobs();
    const publishHeap = startHeapPhase('expired archive: reconcile and persist');
    if (expiredJobs !== null) {
      let repairedExpiredJobs = expiredJobs;
      if (assembled) {
        const aggregateRepair = repairExpiredRoutesAgainstActive(expiredJobs, publishedJobs);
        repairedExpiredJobs = aggregateRepair.entries;
        const repairedRoutes = sliceRepair.repairedRoutes + aggregateRepair.repairedRoutes;
        if (repairedRoutes > 0) {
          console.log(
            `  🧭 Expired route ownership: disambiguated ${repairedRoutes} routes across `
            + `${sliceRepair.changed + aggregateRepair.changed} archive entries`,
          );
          if (sliceRepair.details.length > 0) {
            console.log(`     ${sliceRepair.details.slice(0, 5).join('; ')}`);
          }
        }
      }
      // --- Ghost reconciliation: remove expired entries that match active jobs ---
      if (assembled) {
        const { cleanedExpired, ghostCount, mergedSlugs } = reconcileGhostExpired(publishedJobs, repairedExpiredJobs);
        if (ghostCount > 0 || mergedSlugs > 0) {
          console.log(`  👻 Ghost reconciliation: removed ${ghostCount} ghost expired entries, merged ${mergedSlugs} slugs into active previousSlugs`);
          // Write back active jobs with merged previousSlugs
          activeDatasetPending = true;
        }
        persistExpiredArchive(cleanedExpired);
        console.log(`✅ data/expired-jobs.json assembled: ${cleanedExpired.length} expired jobs`);

        // --- Orphan + Expired slug reconciliation (Jaccard similarity) ---
        // Translation runs assemble the same slices several times. The first,
        // post-mop-up, and true-final passes only need the dataset projection;
        // the expensive historical-slug sweep belongs to a full assembly pass.
        // The cache key carries the flag so a no-reconcile snapshot can never
        // satisfy a later full-reconciliation request.
        if (!skipReconciliation) try {
          const { reconcileOrphanSlugs, reconcileExpiredSlugs } = await import('./reconcile-job-slugs.mjs');

          // Reconcile orphan slugs → merge into active jobs' previousSlugs
          const orphanFile = path.join(ROOT, 'data', 'orphan-indexed-job-slugs.json');
          if (fs.existsSync(orphanFile)) {
            const orphanSlugs = JSON.parse(fs.readFileSync(orphanFile, 'utf8'));
            // Sharded ledger (#4248); returns [] when absent, which is what the
            // previous `fs.existsSync ? parse : {}` degraded to for a missing file.
            const enrichedData = readOrphanEnriched(ROOT);
            // reconcile* mutano `assembled` in place (aggiungono previousSlugs);
            // NON scrivono slice (l'opzione `writeSlices` non è implementata in
            // reconcile-job-slugs.mjs — vi si legge solo { dryRun, verbose, max }).
            // La persistenza canonica è il writeJson sotto, gated su mergedCount.
            const orphanResult = reconcileOrphanSlugs(publishedJobs, orphanSlugs, enrichedData, { dryRun: false });
            if (orphanResult.mergedCount > 0) {
              console.log(`  🔗 Orphan reconciliation: ${orphanResult.mergedCount} slugs merged into active jobs' previousSlugs`);
              activeDatasetPending = true;
            }
          }

          // Reconcile expired slugs → merge into active jobs' previousSlugs
          const expResult = reconcileExpiredSlugs(publishedJobs, cleanedExpired, { dryRun: false });
          if (expResult.mergedCount > 0) {
            console.log(`  🔗 Expired reconciliation: ${expResult.mergedCount} slugs merged into active jobs' previousSlugs`);
            activeDatasetPending = true;
            persistExpiredArchive(cleanedExpired);
          }
        } catch (err) {
          console.warn(`  ⚠️ Slug reconciliation skipped: ${err.message}`);
        }

        // Ghost/orphan reconciliation runs after the first active write and
        // can append a bridge from an archive or GSC snapshot. Re-apply the
        // fleet ownership ratchet after every such writer so a stale snapshot
        // cannot reintroduce a hash-tailed alias on the wrong current job.
        // It also tidies self-canonical bridges without counting them, and those
        // must not ride along: what is pending goes to disk first.
        flushActiveDataset();
        const ownership = decontaminateJobs(assembled);
        if (ownership.moved > 0 || ownership.emptyLocaleBucketsPruned > 0) {
          console.log(
            `  🧭 Final previous-slug ownership: redirected ${ownership.moved} route(s), `
            + `pruned ${ownership.emptyLocaleBucketsPruned} empty locale bucket(s)`,
          );
          activeDatasetPending = true;
        }
      } else {
        persistExpiredArchive(repairedExpiredJobs);
        console.log(`✅ data/expired-jobs.json assembled: ${repairedExpiredJobs.length} expired jobs`);
      }
    }
    publishHeap.finish();
  } else {
    console.log('⏭️  Expired jobs skipped (--active-only): archive and expired-slug reconciliation left as-is');
  }
  flushActiveDataset();
  finishExpiredTiming();

  // --- Summaries ---
  // `withSummaries: false` skips the SECOND full read of data/jobs/by-crawler/*
  // that assembleSummaries() performs to enrich each entry with
  // computeCrawlerQualityAggregate(). Measured 131-209 s (median 169,1) inside
  // the `Re-assemble dataset after Argos bulk` step of
  // .github/workflows/translate-pending-logic.yml. The translation pipeline
  // keeps the default full assembly because its baseline and cascade consume
  // the post-Argos dataset before the later final re-assembles. The option stays
  // opt-in for callers that explicitly accept a stale summary aggregate.
  const finishSummariesTiming = startPipelinePhase('jobs-dataset', 'crawler summary aggregation');
  if (withSummaries) {
    const summaryStore = assembleSummaries();
    if (summaryStore !== null) {
      writeCrawlerSummaryStore(DATA_SUMMARIES, summaryStore);
      console.log(`✅ data/jobs-crawler-summaries.json assembled: ${summaryStore.summaries.length} crawler entries`);

      // FRO-585: Persist quality scores to Firestore
      await persistQualityScoresToFirestore(summaryStore.summaries);
    }
  } else {
    console.log('⏭️  Summaries skipped (--no-summaries): data/jobs-crawler-summaries.json left as-is');
  }
  finishSummariesTiming();

  // --- Stats (optional) ---
  const finishStatsTiming = startPipelinePhase('jobs-dataset', 'optional job statistics');
  if (withStats) await regenerateAssemblyStats();
  finishStatsTiming();

  // --- Snapshot to cache for next run ---
  // Wrapped in try/catch — cache write failures must never fail the deploy;
  // worst case the next run pays the 58 s assembly cost again.
  const finishSnapshotTiming = startPipelinePhase('jobs-dataset', 'cache snapshot and pruning');
  try {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    const snapshotPairs = [
      [DATA_JOBS, 'jobs.json'],
      [DATA_META, 'jobs-meta.json'],
    ];
    if (withExpired) snapshotPairs.push([DATA_EXPIRED, 'expired-jobs.json']);
    snapshotPairs.push([DATA_SUMMARIES, 'jobs-crawler-summaries.json']);
    if (withStats) {
      snapshotPairs.push([DATA_STATS, 'jobs-stats.json']);
    }
    const snapshotFiles = [];
    for (const [src, name] of snapshotPairs) {
      if (fs.existsSync(src)) {
        const dstPath = path.join(cacheDir, name);
        fs.copyFileSync(src, dstPath);
        // Preserve source mtime in the snapshot so subsequent HIT restores
        // can replay the exact mtime — see the HIT-path utimesSync above.
        const srcStat = fs.statSync(src);
        fs.utimesSync(dstPath, srcStat.atime, srcStat.mtime);
        snapshotFiles.push(name);
      }
    }
    const { requiredSnapshotFiles } = assembleCacheFileContract({ withStats, withSummaries, withExpired });
    const missingRequiredFiles = requiredSnapshotFiles.filter((name) => !snapshotFiles.includes(name));
    if (missingRequiredFiles.length > 0) {
      throw new Error(`required snapshot files missing: ${missingRequiredFiles.join(', ')}`);
    }
    fs.writeFileSync(manifestPath, JSON.stringify({
      inputFingerprint,
      cacheKey,
      outputCacheVersion: ASSEMBLE_OUTPUT_CACHE_VERSION,
      nodeMajor: ASSEMBLE_NODE_MAJOR,
      includeTranslationHeld,
      withStats,
      withSummaries,
      withExpired,
      projectionOnly,
      snapshotFiles,
      // Totals of this run's offensive_repair, so a cache HIT can print them.
      offensiveRepair: (({ records, slugs }) => ({ records, slugs }))(getOffensiveRepairStats()),
      snapshotAt: new Date().toISOString(),
      fileCount: snapshotFiles.length,
    }, null, 2));
    console.log(`💾 assemble-jobs cached ${snapshotFiles.length} files at .cache/assemble-jobs/${cacheKey.slice(0, 12)}...`);

    // Prune sibling subdirs (older fingerprint entries) so the GH Actions
    // cache that wraps CACHE_ROOT doesn't accumulate stale snapshots over
    // time. Each cron run that touches a slice file changes the
    // inputFingerprint → new cacheKey → previously-saved subdir becomes
    // dead weight inside the tarball. Without this prune, the assemble-jobs
    // cache POST grew from ~5 small JSONs (~37 MB raw) to 540 MB compressed
    // on cold deploys (observed in run 25581472175). Mirrors the cluster-pages
    // fix (deploy 25593562039 / commit ca7cfa3a3b). Wrapped in its own
    // try/catch so a partial prune never breaks the just-written snapshot.
    try {
      for (const entry of fs.readdirSync(CACHE_ROOT)) {
        if (entry === cacheKey) continue;
        fs.rmSync(path.join(CACHE_ROOT, entry), { recursive: true, force: true });
      }
    } catch (pruneErr) {
      console.warn(`⚠️  assemble-jobs sibling-prune failed (non-fatal): ${pruneErr.message}`);
    }
  } catch (err) {
    // Actions cache keys are immutable. Remove a partial snapshot so any
    // outer cache/save step skips this failed entry instead of pinning it
    // forever under the exact input fingerprint.
    try {
      fs.rmSync(CACHE_ROOT, { recursive: true, force: true });
    } catch (cleanupErr) {
      console.warn(`⚠️  assemble-jobs partial-cache cleanup failed (non-fatal): ${cleanupErr.message}`);
    }
    console.warn(`⚠️  assemble-jobs cache snapshot failed (non-fatal): ${err.message}`);
    finishSnapshotTiming('failure');
  }

  // K7: one line with the totals of every offensive_repair pass of this run
  // (slice writes, aggregate, expired slices). 0 is the healthy value.
  console.log(`  🛡️  ${formatOffensiveRepairLog(getOffensiveRepairStats())}`);
  console.log('✅ Assembly complete.');
  finishSnapshotTiming();
  finishDatasetTiming();
}

/* ── CLI entry point ──────────────────────────────────────────────────── */

/**
 * CLI flags → assembleJobsDataset() options.
 *
 * Exported so the OPT-IN contract of `--no-summaries` is checkable by a test
 * without running an assembly (which writes into tracked data/ files): the
 * default arms must stay `withSummaries: true` and `withExpired: true` for
 * every caller that does not pass an explicit opt-out.
 *
 * @param {string[]} argv  argv WITHOUT the node/script prefix
 */
export function parseAssembleCliArgs(argv = []) {
  const projectionOnly = argv.includes('--projection-only');
  return {
    withStats: argv.includes('--stats'),
    withSummaries: !argv.includes('--no-summaries'),
    withExpired: !projectionOnly && !argv.includes('--active-only'),
    ...(projectionOnly ? { projectionOnly: true } : {}),
  };
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })() && process.argv.includes('--print-cache-key')) {
  // Prints ONLY the key on stdout (last line), assembles nothing. Workflows
  // use it as the actions/cache key: see .github/workflows/send-*.yml.
  const { cacheKey } = computeAssembleCacheKey(parseAssembleCliArgs(process.argv.slice(2)));
  process.stdout.write(`${cacheKey}\n`);
  process.exit(0);
} else if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  // The dataset no longer fits Node's default heap and most callers set no
  // NODE_OPTIONS (#9608). CLI only: importers keep their own process.
  if (!reexecWithLargerHeap({ guardEnvVar: 'ASSEMBLE_JOBS_HEAP_REEXEC' })) {
    assembleJobsDataset(parseAssembleCliArgs(process.argv.slice(2)))
      .then(() => {
        // Some optional SDKs imported during assembly can leave idle handles
        // open in CI. The CLI contract is done once artifacts are written.
        process.exit(0);
      })
      .catch((err) => {
        console.error('❌ Assembly failed:', err?.message || err);
        process.exit(1);
      });
  }
}
