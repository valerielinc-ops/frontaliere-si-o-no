#!/usr/bin/env node
/**
 * Regenerate slugByLocale from titleByLocale — SLUG-ONLY, never touches titles.
 *
 * This is the safe replacement for hardenJobLocaleFields (Phase 3).
 * hardenJobLocaleFields was destructive: it re-translated titles, put Italian
 * in EN/DE/FR slots, and set needsRetranslation=true — creating infinite loops.
 *
 * This script ONLY:
 *   1. Reads titleByLocale[locale] + company + location
 *   2. Generates slugByLocale[locale] = slugify(title-company-location) for a
 *      locale whose slug is missing, was never served, or no longer carries
 *      the job's company/location (published-slug stability, 2026-11-13)
 *   3. Preserves old slugs in previousSlugs for SEO bridge pages
 *
 * It NEVER:
 *   - Modifies titleByLocale or descriptionByLocale
 *   - Sets needsRetranslation
 *   - Changes the master slug independently of the Italian route
 *   - Touches sourceLang or any other job field
 */

import { repairSourcePostingSlugOwnership } from './lib/slug-registry-corrections.mjs';
import fs from 'node:fs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { resolveCrawlerGenerationToken } from './lib/crawler-generation-token.mjs';
import {
  assertSlugRegenerationPostRun,
  compareActiveRouteCoverage,
  compareSlugBridgeCoverage,
  createSlugRegenerationProof,
  indexSlugTransfers,
  missingRouteReferences,
  snapshotSlugCorpus,
} from './lib/slug-regeneration-proof.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// SLUG_REGENERATION_SLICES_DIR_OVERRIDE lets a test run the whole script on a
// fixture, like SLUG_REGISTRY_PATH_OVERRIDE. Unset in every workflow.
const BY_CRAWLER_DIR = process.env.SLUG_REGENERATION_SLICES_DIR_OVERRIDE
  ? path.resolve(process.env.SLUG_REGENERATION_SLICES_DIR_OVERRIDE)
  : path.join(ROOT, 'data', 'jobs', 'by-crawler');
const LOCALES = ['it', 'en', 'de', 'fr'];

import {
  addPreviousSlugForLocale,
  cleanPreviousSlugsPerLocale,
  repairPlaceholderArtifactsInPlace,
  getRegisteredSlugForWrite,
  getPreviousSlugsForLocale,
  loadSlugRegistry,
  replaceActiveLocaleSlug,
  replaceItalianMasterSlug,
  registryPinnedLocaleSlug,
  restoreFlatOnlyRoute,
  slugifyLocalizedLabel,
  sourceSlugPinContext,
} from './lib/dedicated-crawler-common.mjs';
import {
  appendDisambiguatorTail,
  buildSlug,
  isLikelyUntranslated,
  shortJobHash,
  slugMatchesTitle,
  slugNeedsBrandRefresh,
} from './lib/regenerate-slugs-helpers.mjs';
import { applyDeclaredBrandRelabel, declaredBrandLabels } from './lib/crawler-brand-relabel.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { GUARD_LEGACY_CAP, GUARD_LEGACY_HARD_CAP, denylistKey, flatHardCapEvictions, loadGuardDenylist } from './lib/slug-preservation-guard.mjs';
import { hasUsableJobId, resolveJobDiffKey } from './lib/job-match-key.mjs';
import { decontaminateSliceDirectory } from './decontaminate-prev-slugs.mjs';
import { localeTitleDropsSourceWords, losslessSlugTitle } from './lib/job-title-identity.mjs';
import { localizedActiveJobSlug } from '../build-plugins/shared/activeJobPageSelection.ts';
import { activeJobEmittedRouteSlugsForLocale } from './lib/active-job-route-slug.mjs';
import {
  loadServedSlugLedger,
  mayReplacePublishedSlug,
  slugFirstServedAt,
} from './lib/published-slug-stability.mjs';
import { jobTitleSourceLang } from './lib/job-locale-utils.mjs';

function servedSlugClaimKey(locale, slug) {
  return `${locale}\u0000${String(slug || '').trim()}`;
}

function servedSlugOwnershipConflict(job, locale, slug, {
  usedSlugs = null,
  candidateClaims = null,
} = {}) {
  const activeOwner = usedSlugs?.get(slug);
  if (activeOwner && activeOwner !== job.id) {
    return { reason: 'active-owner-conflict', conflictingJobId: activeOwner };
  }

  const historicalOwners = candidateClaims?.get(servedSlugClaimKey(locale, slug));
  if (historicalOwners && (historicalOwners.size !== 1 || !historicalOwners.has(job.id))) {
    return { reason: 'ambiguous-history' };
  }

  return null;
}

/**
 * Source-backed candidates for a locale slot. Flat `previousSlugs` are
 * deliberately excluded because they do not prove which locale owned a URL.
 */
export function servedSlugCandidates(job, locale) {
  if (!job || typeof job !== 'object' || !LOCALES.includes(locale)) return [];
  // Every slug keeps the SET of origins that claim it. A URL that is both in
  // the locale history and what the deploy derives from the title is the
  // title-derived URL the deploy serves on every build: the first writer used
  // to win, so it was labelled `locale-history` and FU-007 never persisted it.
  const candidates = new Map();
  const add = (slug, origin) => {
    const clean = String(slug || '').trim();
    if (!clean) return;
    if (!candidates.has(clean)) candidates.set(clean, new Set());
    candidates.get(clean).add(origin);
  };

  // Ownership must mirror the renderer, including its master-slug fallback
  // for EN/DE/FR and its title fallback when no stored slug exists.
  const currentSlug = localizedActiveJobSlug(job, locale);
  add(currentSlug, 'active');
  // Route ownership includes the full-content master bridge, even though a
  // bridge-only URL is not itself a selectable canonical restoration target.
  for (const route of activeJobEmittedRouteSlugsForLocale(job, locale)) {
    if (route.kind === 'master-slug-bridge') add(route.slug, 'master-bridge');
  }
  for (const slug of job.previousSlugsByLocale?.[locale] || []) add(slug, 'locale-history');

  const sourceLang = jobTitleSourceLang(job, job.sourceLang || 'it');
  const sourceTitle = String(job.title || job.titleByLocale?.[sourceLang] || '').trim();
  const title = locale === sourceLang
    ? String(job.titleByLocale?.[locale] || '').trim()
    : losslessSlugTitle(String(job.titleByLocale?.[locale] || '').trim(), sourceTitle).trim();
  const company = String(job.company || '');
  // Mirror hardenJobLocaleFields: losslessSlugTitle substitutes the source
  // title for a truncated translation and addressLocality wins over location.
  const location = String(job.addressLocality || job.location || '');
  if (title.length >= 3) {
    add(slugifyLocalizedLabel([title, company, location].filter(Boolean).join(' ')), 'title-derived');
  }

  return [...candidates].map(([slug, originSet]) => {
    const origins = [...originSet];
    // `active` stays authoritative for the current slot; a history slug that
    // is also derived from the title is title-derived.
    const origin = originSet.has('active')
      ? 'active'
      : originSet.has('title-derived') ? 'title-derived' : origins[0];
    return { slug, origin, origins };
  });
}

/**
 * Index every source-backed claim so a historical slug shared by two jobs is
 * never promoted by guesswork. The active-owner map remains a second guard.
 */
export function indexServedSlugCandidateClaims(job, claimsByLocale) {
  if (!hasUsableJobId(job)) return;
  for (const locale of LOCALES) {
    const localeClaims = claimsByLocale.get(locale);
    for (const candidate of servedSlugCandidates(job, locale)) {
      const key = servedSlugClaimKey(locale, candidate.slug);
      const owners = localeClaims.get(key) || new Set();
      owners.add(job.id);
      localeClaims.set(key, owners);
    }
  }
}

/**
 * Move one locale slot to an exact URL already present in the served ledger.
 *
 * By default this only aligns a never-served slice slug to a served candidate
 * (FU-007). `allowFirstServedRestore` enables the separately reviewed one-shot
 * repair that restores an earlier locale-history URL over a later served slug
 * (FU-005). The function mutates only after provenance and ownership pass.
 */
export function servedSlugSliceWriter(job, locale, {
  usedSlugs = null,
  candidateClaims = null,
  allowFirstServedRestore = false,
  requireCurrentServed = false,
  source = null,
} = {}) {
  if (!job || typeof job !== 'object' || !LOCALES.includes(locale)) {
    return { changed: false, reason: 'invalid-input' };
  }
  if (!hasUsableJobId(job)) return { changed: false, reason: 'missing-job-id' };
  if (!loadServedSlugLedger()) return { changed: false, reason: 'missing-ledger' };
  const mutationSource = String(source || '').trim();
  if (!mutationSource) return { changed: false, reason: 'missing-mutation-source' };

  const currentSlug = localizedActiveJobSlug(job, locale);
  const currentServedAt = currentSlug ? slugFirstServedAt(locale, currentSlug, job) : null;
  if (requireCurrentServed && !currentServedAt) {
    return { changed: false, reason: 'current-unserved' };
  }
  if (currentServedAt && !allowFirstServedRestore) {
    return { changed: false, reason: 'current-served' };
  }

  const servedCandidates = servedSlugCandidates(job, locale)
    // A master bridge reserves its emitted URL for collision checks, but a
    // bridge alone is not provenance to make it the locale's canonical slug.
    .filter((candidate) => !candidate.origins.includes('master-bridge')
      || candidate.origins.some((origin) => origin !== 'master-bridge'))
    // FU-007 is specifically the title-derived URL that the deploy already
    // served while the slice retained a never-served value. Historical
    // candidates belong to the separately approved FU-005 restoration.
    // A history URL that is also title-derived stays a FU-005 restoration
    // candidate (it is still historical) and is also a FU-007 candidate.
    .filter((candidate) => (
      currentServedAt
        ? candidate.origins.some((origin) => origin !== 'title-derived')
        : candidate.origin === 'title-derived'
    ))
    .map((candidate) => ({
      ...candidate,
      firstServedAt: slugFirstServedAt(locale, candidate.slug, job),
    }))
    .filter((candidate) => candidate.firstServedAt)
    .sort((left, right) => (
      left.firstServedAt.localeCompare(right.firstServedAt)
      || left.slug.localeCompare(right.slug)
    ));
  const selected = servedCandidates[0];
  if (!selected || selected.slug === currentSlug) {
    return { changed: false, reason: selected ? 'already-first-served' : 'no-served-candidate' };
  }
  if (currentServedAt && selected.firstServedAt >= currentServedAt) {
    return { changed: false, reason: 'current-is-earliest' };
  }

  const ownershipConflict = servedSlugOwnershipConflict(job, locale, selected.slug, {
    usedSlugs,
    candidateClaims,
  });
  if (ownershipConflict) return { changed: false, ...ownershipConflict };

  if (!replaceActiveLocaleSlug(job, locale, currentSlug, selected.slug, mutationSource, currentSlug)) {
    return { changed: false, reason: 'active-slot-changed' };
  }
  if (locale === 'it') syncItalianMasterSlug(job, currentSlug, selected.slug, mutationSource);

  if (usedSlugs) {
    if (currentSlug && usedSlugs.get(currentSlug) === job.id) usedSlugs.delete(currentSlug);
    usedSlugs.set(selected.slug, job.id);
  }
  return {
    changed: true,
    reason: currentServedAt ? 'restore-first-served' : 'align-served-candidate',
    jobId: job.id,
    locale,
    previousSlug: currentSlug,
    nextSlug: selected.slug,
    firstServedAt: selected.firstServedAt,
    candidateOrigin: selected.origin,
  };
}

/**
 * True when `slug`, company/location/disambiguator tokens removed, only drops
 * words of the employer's title — the slug of a truncated translation.
 */
export function slugDropsTitleWords(slug, employerTitle, company, location, disambiguator = '') {
  const noise = new Set(
    `${company || ''} ${location || ''} ${disambiguator || ''}`
      .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9]+/).filter(Boolean),
  );
  const titlePart = String(slug || '').split('-').filter((t) => t && !noise.has(t)).join(' ');
  return localeTitleDropsSourceWords(titlePart, employerTitle);
}

/**
 * Keep the master route aligned with an Italian locale replacement.
 *
 * `job.slug` is the fallback Italian route whenever `slugByLocale.it` is
 * absent, and remains a separately served legacy route after the locale slot
 * becomes explicit. Preserve that old master route before switching it so a
 * registry pin cannot make the proof lose the pre-run Italian URL.
 */
export function syncItalianMasterSlug(job, previousItalianSlug, nextItalianSlug, source = 'regenerate-slugs-by-locale') {
  if (!job || typeof job !== 'object') return false;
  const masterSlug = String(job.slug || '').trim();
  const nextSlug = String(nextItalianSlug || '').trim();
  if (!nextSlug || masterSlug === nextSlug) return false;
  return replaceItalianMasterSlug(job, previousItalianSlug, nextSlug, source);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

// The post-run proof fails on any self bridge in the corpus, but the cleaner
// only runs on the slices this regeneration changed. A crawler can write a
// self bridge into a slice nobody else touches; the proof's own predicate
// (snapshotSlugCorpus, never a copy of it) decides which jobs need the cleaner.
const SELF_BRIDGE_DIAGNOSTIC_LIMIT = 20;

/** Self bridges the post-run proof counts in `jobs`, using the proof's predicate. */
export function selfBridgeCountOfJobs(jobs) {
  return snapshotSlugCorpus(['jobs'], { read: () => ({ jobs }) }).selfBridgeCount;
}

/**
 * Run the cleaner on every job of an unchanged slice that has a self bridge.
 * Jobs without one are not touched. Returns how many jobs actually changed.
 */
export function cleanSelfBridgeJobs(jobs) {
  if (!Array.isArray(jobs) || selfBridgeCountOfJobs(jobs) === 0) return 0;
  let changed = 0;
  for (const job of jobs) {
    if (!job || typeof job !== 'object' || selfBridgeCountOfJobs([job]) === 0) continue;
    const before = JSON.stringify(job);
    cleanPreviousSlugsPerLocale(job);
    if (JSON.stringify(job) !== before) changed++;
  }
  return changed;
}

function bucketLengths(job) {
  return LOCALES
    .map((locale) => `${locale}:${Array.isArray(job.previousSlugsByLocale?.[locale]) ? job.previousSlugsByLocale[locale].length : 0}`)
    .join(',');
}

/**
 * Rows describing the self bridges of one job: which slug, in which locale
 * bucket (or the flat array), with the bucket lengths. Each candidate is
 * tested with the proof's own snapshot on a copy that holds only that entry.
 */
export function selfBridgeRowsOfJob(job) {
  const rows = [];
  const base = { slug: job.slug, slugByLocale: job.slugByLocale };
  const buckets = job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object'
    ? job.previousSlugsByLocale : {};
  const describe = (locale, slug, tipo) => rows.push(
    `id=${job.id} locale=${locale} slug=${slug} tipo=${tipo} buckets=${bucketLengths(job)} flat=${Array.isArray(job.previousSlugs) ? job.previousSlugs.length : 0}`,
  );
  for (const locale of LOCALES) {
    for (const slug of new Set(Array.isArray(buckets[locale]) ? buckets[locale] : [])) {
      if (selfBridgeCountOfJobs([{ ...base, previousSlugsByLocale: { [locale]: [slug] } }]) > 0) {
        describe(locale, slug, 'locale');
      }
    }
  }
  const withoutFlat = selfBridgeCountOfJobs([{ ...base, previousSlugsByLocale: buckets }]);
  for (const slug of new Set(Array.isArray(job.previousSlugs) ? job.previousSlugs : [])) {
    const withFlat = selfBridgeCountOfJobs([{ ...base, previousSlugsByLocale: buckets, previousSlugs: [slug] }]);
    if (withFlat > withoutFlat) describe('flat', slug, 'flat');
  }
  return rows;
}

/**
 * Extract printed when the post-run proof fails, so the next issue has more
 * than a count: up to `limit` lines for self bridges (job id, locale, slug,
 * kind, bucket lengths), missing bridges and missing active routes. Reads the
 * slices again, so it runs on the failure path only.
 */
export function slugProofFailureDiagnostics({ before, after, slicePaths, limit = SELF_BRIDGE_DIAGNOSTIC_LIMIT, read = readJson }) {
  const lines = [];
  if (after.selfBridgeCount > 0) {
    for (const slicePath of slicePaths) {
      const payload = read(slicePath);
      const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
      if (selfBridgeCountOfJobs(jobs) === 0) continue;
      for (const job of jobs) {
        if (!job || typeof job !== 'object' || selfBridgeCountOfJobs([job]) === 0) continue;
        for (const row of selfBridgeRowsOfJob(job)) {
          lines.push(`self_bridge slice=${path.basename(slicePath)} ${row}`);
        }
      }
      if (lines.length >= limit) break;
    }
  }
  const bridge = compareSlugBridgeCoverage(before, after);
  for (const ref of bridge.missingBridgeSamples) {
    lines.push(`missing_bridge locale=${ref.locale ?? 'flat'} slug=${ref.slug} tipo=${ref.kind}`);
  }
  const active = compareActiveRouteCoverage(before, after);
  for (const ref of active.missingActiveRouteSamples) {
    lines.push(`missing_active_route locale=${ref.locale ?? 'flat'} slug=${ref.slug} tipo=${ref.kind}`);
  }
  return lines.slice(0, limit);
}

/**
 * How many lost routes one run may repair. Every failure on record lost
 * exactly one: the runs of 2026-12-04 and the three of 2026-12-22/23, all with
 * missing_bridge_count=1 (#20768). A job that loses its master can miss it in
 * four locales, so one job always fits. More than this is a broken writer: the
 * phase must fail on it, not commit around it.
 */
export const MAX_ROUTE_REPAIRS_PER_RUN = 5;

/** One line on how far the flat lists are past their soft cap. */
export function flatLengthReport({ flatLengths }) {
  const over = flatLengths.filter(({ length }) => length > GUARD_LEGACY_CAP);
  const longest = flatLengths.reduce((max, entry) => (entry.length > (max?.length ?? 0) ? entry : max), null);
  return `📏 previousSlugs: ${over.length} job(s) above ${GUARD_LEGACY_CAP}, longest ${longest?.length ?? 0}${longest ? ` (${longest.jobId})` : ''}, hard cap ${GUARD_LEGACY_HARD_CAP}`;
}

/**
 * Put every route this run lost back on the job that held it before the run.
 *
 * One job that loses a redirect used to fail the whole phase: no slug commit
 * and no cache save for the entire fleet, on every run, until someone fixed
 * the writer (#20768). The pre-run snapshot is the evidence, so the repair is
 * additive and exact: a locale route returns to its locale history, a flat one
 * to the flat history that serves it under every locale. No cap applies. The
 * caller must run the unchanged proof again afterwards; a route whose job is
 * gone, or has no stable record key, is reported as unresolved and still fails it. So
 * does a slug on the restore denylist, which the guard does not bring back
 * either. Above MAX_ROUTE_REPAIRS_PER_RUN nothing is repaired or written.
 */
export function repairMissingRoutes({
  before,
  after,
  read = readJson,
  write = writeJson,
  denylist = null,
  declaredEvictions = [],
  transfers = new Map(),
}) {
  const missing = missingRouteReferences(before, after, declaredEvictions, transfers);
  if (missing.length === 0) return { repaired: [], unresolved: [], overLimit: false };
  const distinct = new Set(missing.map((ref) => JSON.stringify([ref.filePath, ref.jobId, ref.locale ?? null, ref.slug])));
  if (distinct.size > MAX_ROUTE_REPAIRS_PER_RUN) return { repaired: [], unresolved: missing, overLimit: true };
  const denied = denylist ?? loadGuardDenylist(ROOT);
  const byFile = new Map();
  for (const ref of missing) {
    if (!byFile.has(ref.filePath)) byFile.set(ref.filePath, []);
    byFile.get(ref.filePath).push(ref);
  }
  const repaired = [];
  const unresolved = [];
  const source = 'regenerate-slugs-by-locale/post-run-route-repair';
  for (const [filePath, refs] of byFile) {
    const payload = read(filePath);
    const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
    const holders = new Map();
    for (const job of jobs) {
      const jobId = resolveJobDiffKey(job);
      if (!jobId) continue;
      holders.set(jobId, holders.has(jobId) ? null : job);
    }
    let changed = false;
    // Locale routes first: a slug that had a bucket was served by it alone, so
    // its flat copy needs no repair of its own.
    for (const ref of [...refs].sort((a, b) => Number(a.kind === 'flat') - Number(b.kind === 'flat'))) {
      const job = holders.get(ref.jobId);
      if (!job || denied.has(denylistKey(path.basename(filePath), ref.slug))) {
        unresolved.push(ref);
        continue;
      }
      if (ref.kind === 'locale') {
        addPreviousSlugForLocale(job, ref.locale, ref.slug, Number.MAX_SAFE_INTEGER, source, { syncLegacy: false });
      } else {
        const heldAsActive = (locale) => activeJobEmittedRouteSlugsForLocale(job, locale)
          .some(({ slug }) => slug === ref.slug) || (locale === 'it' && job.slug === ref.slug);
        if (LOCALES.some(heldAsActive) || LOCALES.some((locale) => job.previousSlugsByLocale?.[locale]?.includes(ref.slug))) {
          for (const locale of LOCALES) {
            if (heldAsActive(locale) || getPreviousSlugsForLocale(job, locale).includes(ref.slug)) continue;
            addPreviousSlugForLocale(job, locale, ref.slug, Number.MAX_SAFE_INTEGER, source, { syncLegacy: false });
          }
        } else {
          restoreFlatOnlyRoute(job, ref.slug, source);
        }
      }
      repaired.push(ref);
      changed = true;
    }
    if (changed) write(filePath, payload);
  }
  return { repaired, unresolved, overLimit: false };
}

export function flatOnlyPreviousSlugs(job) {
  const localeAware = new Set();
  for (const locale of LOCALES) {
    const values = job?.previousSlugsByLocale?.[locale];
    if (Array.isArray(values)) {
      for (const value of values) localeAware.add(String(value || '').trim());
    }
  }
  return [...new Set((Array.isArray(job?.previousSlugs) ? job.previousSlugs : [])
    .map((value) => String(value || '').trim())
    .filter((value) => value && !localeAware.has(value)))];
}

/**
 * Preserve only ledger-proven locale routes for a selected FU-007 slug that
 * existed as an unattributed flat alias before the alignment. The assembler
 * removes flat aliases that now equal any active locale slug; adding proven,
 * non-active locale buckets first keeps those routes without guessing locale
 * ownership from the slug text. Every target locale uses the same active and
 * historical ownership guard as the canonical slice writer.
 */
function attributeSelectedFlatSlugAliases(job, flatLegacyBefore, selectedSlugs, {
  usedSlugs = null,
  candidateClaims = null,
} = {}) {
  if (!job || flatLegacyBefore.length === 0 || selectedSlugs.size === 0) return 0;
  if (!loadServedSlugLedger()) return 0;

  const flatLegacy = new Set(flatLegacyBefore);
  const activeLocalesBySlug = new Map();
  for (const locale of LOCALES) {
    const activeSlug = localizedActiveJobSlug(job, locale);
    if (!activeSlug) continue;
    const activeLocales = activeLocalesBySlug.get(activeSlug) || new Set();
    activeLocales.add(locale);
    activeLocalesBySlug.set(activeSlug, activeLocales);
  }

  let attributed = 0;
  for (const slug of selectedSlugs) {
    if (!flatLegacy.has(slug)) continue;
    const activeLocales = activeLocalesBySlug.get(slug);
    if (!activeLocales) continue;

    for (const locale of LOCALES) {
      if (activeLocales.has(locale) || !slugFirstServedAt(locale, slug, job)) continue;
      if (job.previousSlugsByLocale?.[locale]?.includes(slug)) continue;
      const ownershipConflict = servedSlugOwnershipConflict(job, locale, slug, {
        usedSlugs: usedSlugs?.get(locale),
        candidateClaims: candidateClaims?.get(locale),
      });
      if (ownershipConflict) continue;
      addPreviousSlugForLocale(
        job,
        locale,
        slug,
        20,
        'regenerate-slugs-by-locale/FU-007-ledger-attribution',
      );
      attributed++;
    }
  }
  return attributed;
}

async function main() {
  // FU-007's one-time data alignment uses the same canonical slice writer and
  // registry precedence as the full regeneration, while skipping every other
  // regeneration and ownership cleanup in the corpus.
  const alignUnservedOnly = process.argv.includes('--align-unserved-only');
  const files = listSliceFileNames(BY_CRAWLER_DIR).sort();
  const slicePaths = files.map((file) => path.join(BY_CRAWLER_DIR, file));
  console.log(alignUnservedOnly
    ? `🧭 Applying FU-007 served-slug alignment across ${files.length} per-crawler slices...\n`
    : `🔗 Regenerating slugByLocale across ${files.length} per-crawler slices...\n`);

  // ── Pre-pass: cross-job slug uniqueness map ────────────────────────────
  // Walks every slice and records the CURRENT mapping `slug → owning jobId`
  // per locale. The generation pass below uses this map to detect when a
  // newly-derived slug would steal another job's slug (Phase 4 case 5 —
  // prevent "shared slugs" that cause downstream emit collisions like
  // Projektleiter/Projektingenieur sharing `project-manager-...-chur`).
  // When a collision is detected, the new job gets `-${shortJobHash(id)}`
  // appended so the slug stays stable across builds (job.id is
  // content-addressed by the crawler) without flipping who owns the bare
  // form.
  const usedSlugs = new Map(); // locale → Map<slug, jobId>
  for (const locale of LOCALES) usedSlugs.set(locale, new Map());
  const candidateClaims = new Map(); // locale → Map<locale+slug, Set<jobId>>
  for (const locale of LOCALES) candidateClaims.set(locale, new Map());
  let preScanJobs = 0;
  let preScanMappings = 0;
  for (const file of files) {
    const slicePath = path.join(BY_CRAWLER_DIR, file);
    const sliceData = readJson(slicePath);
    const jobs = Array.isArray(sliceData?.jobs) ? sliceData.jobs : [];
    let postingRepaired = false;
    for (const job of jobs) {
      if (repairSourcePostingSlugOwnership(job)) postingRepaired = true;
      preScanJobs++;
      if (!hasUsableJobId(job)) continue;
      indexServedSlugCandidateClaims(job, candidateClaims);
      for (const locale of LOCALES) {
        const slug = localizedActiveJobSlug(job, locale);
        if (!slug) continue;
        const slugMap = usedSlugs.get(locale);
        // First-write wins for the pre-scan: if two jobs in CURRENT data
        // already share a slug (legacy collision), the first one we see
        // owns it from this build's perspective. The second one will
        // detect the conflict during the generation pass and acquire a
        // disambiguator on its next regen.
        if (!slugMap.has(slug)) {
          slugMap.set(slug, job.id);
          preScanMappings++;
        }
      }
    }
    if (postingRepaired) writeJson(slicePath, sliceData);
  }
  console.log(`🗺️  Pre-scan: ${preScanJobs} jobs, ${preScanMappings} unique (locale, slug) mappings indexed`);
  // The preservation proof tracks routes belonging to a posting. Apply the
  // source-attested repair first, so it cannot restore a different job's slug.
  const beforeSnapshot = alignUnservedOnly ? null : snapshotSlugCorpus(slicePaths, { root: ROOT });

  // Immutable slug-registry: a job already registered with a real per-locale
  // translation must keep that slug even if its title was re-translated into a
  // different form on a later crawl. Without this pin, a non-deterministic AI
  // re-translation here mints a brand-new slug (old URL only survives via the
  // previousSlugs bridge) — the exact instability this script otherwise feeds.
  const slugRegistry = loadSlugRegistry();

  let totalFixed = 0;
  let totalJobs = 0;
  let totalDisambiguated = 0;
  let totalPinned = 0;
  let totalKeptPublished = 0;
  let totalServedAligned = 0;
  let totalServedLegacyAliasesAttributed = 0;
  let slicesChanged = 0;
  let slicesSelfBridgeCleaned = 0;
  let totalRelabelled = 0;
  let totalSourceRefreshed = 0;
  const brandLabels = declaredBrandLabels();

  for (const file of files) {
    const slicePath = path.join(BY_CRAWLER_DIR, file);
    const sliceData = readJson(slicePath);
    const jobs = Array.isArray(sliceData?.jobs) ? sliceData.jobs : [];
    if (jobs.length === 0) continue;

    let sliceChanged = false;
    // Before any slug is derived from a title: no `[object Object]`, `undefined`
    // or `NaN` in place of a word (lib/placeholder-artifact.mjs). The rows are
    // their own previous version, so a nameless one stays as it is.
    if (!alignUnservedOnly) {
      const artifacts = repairPlaceholderArtifactsInPlace(jobs, [...jobs]);
      if (artifacts.fields > 0 || artifacts.slugs > 0) sliceChanged = true;
    }
    const brandRelabelledKey = brandLabels.has(file.replace(/\.json$/, ''));
    if (brandRelabelledKey && !alignUnservedOnly) {
      const { relabelled } = applyDeclaredBrandRelabel(jobs, brandLabels);
      if (relabelled > 0) {
        totalRelabelled += relabelled;
        sliceChanged = true;
      }
    }

    for (const job of jobs) {
      const sourceLang = jobTitleSourceLang(job, job.sourceLang || 'it');
      const tbl = job.titleByLocale || {};
      let sbl = job.slugByLocale || {};
      const company = job.company || '';
      const location = job.location || job.addressLocality || '';
      const disambiguator = String(job.slugDisambiguator || '').trim();
      const flatLegacyOnlyBefore = alignUnservedOnly ? flatOnlyPreviousSlugs(job) : [];
      const selectedAlignmentSlugs = new Set();
      const previousMasterSlug = alignUnservedOnly ? '' : String(job.slug || '').trim();
      const fallbackLocales = previousMasterSlug
        ? LOCALES.filter((locale) => !String(sbl[locale] || '').trim())
        : [];

      totalJobs++;

      for (const locale of LOCALES) {
        const title = (tbl[locale] || '').trim();
        const currentSlug = (sbl[locale] || '').trim();
        const needsBrandRefresh = (slug) => slugNeedsBrandRefresh({
          isBrandRelabelledKey: brandRelabelledKey,
          currentSlug: slug,
          title,
          company,
          location,
          disambiguator,
        });
        const brandRefresh = needsBrandRefresh(currentSlug);
        const sourceBrandRefresh = locale === sourceLang && brandRefresh;

        // ── Registry pin ────────────────────────────────────────────────────
        // If this job is registered with a real slug for this locale, the
        // immutable registry slug wins over anything derived from the title
        // below, in the source locale too: hardenJobLocaleFields pins every
        // registered locale at each crawl, translation, housekeeping and
        // deploy. The source locale used to skip the registry and align itself
        // to the title-derived served URL, so a new German posting registered
        // as `…-willisau-luzern-sta-ch` flipped to `…-sta-personal-ag-willisau`
        // here and back at the next harden, until both URLs had been served.
        // Same context as every other pin call site (sourceSlugPinContext), so
        // no pass refuses a pin that another one restores.
        const registeredSlug = registryPinnedLocaleSlug(
          getRegisteredSlugForWrite(job, slugRegistry), locale, sourceLang, sourceSlugPinContext(job, sourceLang),
        );
        const pinnedSlug = registeredSlug && !needsBrandRefresh(registeredSlug) ? registeredSlug : null;

        // A narrow alignment run leaves brand repairs to full regeneration.
        if (alignUnservedOnly && sourceBrandRefresh && !pinnedSlug) continue;

        // The regeneration intentionally leaves an unregistered source locale
        // to its crawler. FU-007 is narrower: when the deploy has already
        // served the exact title-derived source URL, persist that proven URL
        // in the slice before returning to the crawler-owned path.
        if (locale === sourceLang && !sourceBrandRefresh && !pinnedSlug) {
          const sourceAlignment = servedSlugSliceWriter(job, locale, {
            usedSlugs: usedSlugs.get(locale),
            candidateClaims: candidateClaims.get(locale),
            source: 'regenerate-slugs-by-locale/FU-007',
          });
          if (sourceAlignment.changed) {
            sbl = job.slugByLocale;
            sliceChanged = true;
            totalServedAligned++;
            selectedAlignmentSlugs.add(sourceAlignment.nextSlug);
          }
          continue;
        }

        if (alignUnservedOnly && (brandRefresh || pinnedSlug)) {
          // Preserve the full regeneration's ownership map effect without
          // writing the registry-pinned slug in this narrow mode. This keeps
          // later writer calls from claiming a pin-owned slug.
          if (pinnedSlug) {
            const slugMap = usedSlugs.get(locale);
            if (slugMap.get(pinnedSlug) && slugMap.get(pinnedSlug) !== job.id) {
              console.warn(`[registry-pin] ${locale} slug "${pinnedSlug}" registered to ${job.id} also owned by ${slugMap.get(pinnedSlug)} — canonical split (pre-existing registry collision)`);
            }
            if (currentSlug && slugMap.get(currentSlug) === job.id) slugMap.delete(currentSlug);
            slugMap.set(pinnedSlug, job.id);
          }
          continue;
        }
        // Restore the pin when the slice drifted, preserving the drifted slug as
        // a previousSlug bridge, then skip title-based regeneration entirely.
        if (pinnedSlug) {
          // Defense-in-depth: the registry pin bypasses the cross-job
          // disambiguator the title-derivation path applies below, so surface a
          // pre-existing registry collision (two job ids registered to the same
          // per-locale slug) instead of silently minting two identical URLs.
          const slugMap = usedSlugs.get(locale);
          const owner = slugMap.get(pinnedSlug);
          if (owner && owner !== job.id) {
            console.warn(`[registry-pin] ${locale} slug "${pinnedSlug}" registered to ${job.id} also owned by ${owner} — canonical split (pre-existing registry collision)`);
          }
          if (currentSlug && currentSlug !== pinnedSlug) {
            addPreviousSlugForLocale(job, locale, currentSlug, 20, 'regenerate-slugs-by-locale', { syncLegacy: false });
            if (slugMap.get(currentSlug) === job.id) slugMap.delete(currentSlug);
            slugMap.set(pinnedSlug, job.id);
            sbl[locale] = pinnedSlug;
            job.slugByLocale = sbl;
            sliceChanged = true;
            totalPinned++;
          } else if (!currentSlug) {
            sbl[locale] = pinnedSlug;
            job.slugByLocale = sbl;
            slugMap.set(pinnedSlug, job.id);
            sliceChanged = true;
            totalPinned++;
          }
          if (locale === 'it' && syncItalianMasterSlug(job, currentSlug, pinnedSlug, 'regenerate-slugs-by-locale/registry-pin')) {
            sliceChanged = true;
          }
          continue;
        }

        if (!brandRefresh) {
          const servedAlignment = servedSlugSliceWriter(job, locale, {
            usedSlugs: usedSlugs.get(locale),
            candidateClaims: candidateClaims.get(locale),
            source: 'regenerate-slugs-by-locale/FU-007',
          });
          if (servedAlignment.changed) {
            sbl = job.slugByLocale;
            sliceChanged = true;
            totalServedAligned++;
            selectedAlignmentSlugs.add(servedAlignment.nextSlug);
            continue;
          }
        }

        if (alignUnservedOnly) continue;

        // No title → can't generate slug
        if (!title || title.length < 3) continue;

        // A truncated translation ("M1, M2" for "Macchinista M1, M2,M3") must
        // not feed the slug: the slug would lose the trade. Derive from the
        // employer's title instead (scripts/lib/job-title-identity.mjs — the
        // same rule hardenJobLocaleFields and ensureLocaleFields apply, so the
        // writers converge on one slug).
        const employerTitle = String(job.title || tbl[sourceLang] || '').trim();
        const truncatedTitle = Boolean(employerTitle) && localeTitleDropsSourceWords(title, employerTitle);
        const slugTitle = truncatedTitle ? employerTitle : title;

        // If title is a source copy or partial heuristic translation, skip slug
        // regeneration. Uses Jaccard similarity (>0.5) on slugified tokens to catch
        // both exact copies and partial translations that changed only 1-2 words.
        // Without this, an Italian title in the EN slot would overwrite a properly
        // translated English slug with an Italian-derived one.
        const sourceTitle = (tbl[sourceLang] || '').trim();
        const slugEncodesTitle = Boolean(currentSlug)
          && slugMatchesTitle(currentSlug, slugTitle, company, location, disambiguator)
          // slugMatchesTitle ignores tokens under 3 chars, so `m1-m2-…` would
          // "match" an empty title-token set: a truncated slot is judged by
          // whether the slug still carries the employer's words.
          && !(truncatedTitle && slugDropsTitleWords(currentSlug, employerTitle, company, location, disambiguator));
        // A declared brand refresh must update every locale, even when a
        // translated title currently looks like a source-language copy. A
        // truncation repair derives from the source title on purpose.
        const skipUntranslatedGuard = brandRefresh || truncatedTitle;
        if (!skipUntranslatedGuard && sourceTitle && isLikelyUntranslated(title, sourceTitle)) continue;

        // If slug already matches title+company+location (+ disambiguator), skip
        if (!brandRefresh && slugEncodesTitle) continue;

        // Generate new slug from locale title, re-appending disambiguator
        let newSlug = buildSlug(slugTitle, company, location, disambiguator);
        if (!newSlug || newSlug === currentSlug) continue;

        // Don't replace if slug is the same as another locale's slug (avoid collisions)
        const otherSlugs = new Set(
          LOCALES.filter(l => l !== locale).map(l => (sbl[l] || '').trim()).filter(Boolean)
        );
        // A declared brand refresh is authoritative even when a copied
        // translation currently has the same candidate. Locale prefixes keep
        // those routes distinct, and skipping one locale leaves a stale
        // source-brand slug active (#7722).
        // A truncation repair may legitimately equal the source-locale slug:
        // locale prefixes keep the routes distinct (same as a brand refresh).
        if (!brandRefresh && !truncatedTitle && otherSlugs.has(newSlug)) continue;

        // A served slug stays canonical (scripts/lib/published-slug-stability.mjs):
        // a re-translated title, a truncated translation or a slug that still
        // copies another locale only derive a slug that is missing or was never
        // served (still held for translation, or released by this run). Only a
        // change of identity (company or location no longer in the slug) or a
        // declared brand refresh may replace one that is already served.
        if (!brandRefresh && !mayReplacePublishedSlug(currentSlug, { company, location }, { job, locale, justReleased: true })) {
          totalKeptPublished++;
          continue;
        }

        // Cross-job uniqueness check (Phase 4 case 5).
        // If another active job already owns `newSlug` for this locale,
        // append a deterministic short hash of THIS job's id so the slug
        // is unique across the feed. The hash is stable for a given
        // job.id (content-addressed by the crawler), so once a job
        // acquires a disambiguator it keeps it across rebuilds — Google's
        // link equity stays glued to one URL per job. This prevents the
        // downstream emit collisions documented in Phase 4 cases 1 and 4
        // (Convit, Projektleiter/Projektingenieur, etc).
        if (hasUsableJobId(job)) {
          const slugMap = usedSlugs.get(locale);
          const owner = slugMap.get(newSlug);
          if (owner && owner !== job.id) {
            const tail = shortJobHash(job.id);
            const disambig = appendDisambiguatorTail(newSlug, tail);
            // Pathological: even the disambiguated form is taken (extremely
            // unlikely with a 6-hex tail, but possible if two jobs share
            // the bare slug AND collide on hash). Skip rather than
            // overwrite a wrong owner.
            const ownerAfter = slugMap.get(disambig);
            if (ownerAfter && ownerAfter !== job.id) {
              console.warn(`[slug-uniqueness] could not derive unique ${locale} slug for ${job.id}: ${newSlug} taken by ${owner}, ${disambig} taken by ${ownerAfter} — keeping current`);
              continue;
            }
            newSlug = disambig;
            totalDisambiguated++;
          }
        }

        // Preserve old slug in previousSlugsByLocale for SEO bridge pages
        // The locale bucket already serves the bridge without evicting flat-only aliases.
        if (currentSlug && currentSlug !== newSlug) {
          addPreviousSlugForLocale(job, locale, currentSlug, 20, 'regenerate-slugs-by-locale', { syncLegacy: false });
        }

        // Update the cross-job uniqueness map: this job now owns newSlug
        // for this locale, and (if changing from currentSlug) releases
        // currentSlug back to the pool.
        if (hasUsableJobId(job)) {
          const slugMap = usedSlugs.get(locale);
          if (currentSlug && slugMap.get(currentSlug) === job.id) {
            slugMap.delete(currentSlug);
          }
          slugMap.set(newSlug, job.id);
        }

        sbl[locale] = newSlug;
        job.slugByLocale = sbl;

        // Keep master slug in sync with IT slug (master serves the IT path)
        if (locale === 'it') syncItalianMasterSlug(job, currentSlug, newSlug, 'regenerate-slugs-by-locale/title-regeneration');

        sliceChanged = true;
        totalFixed++;
        if (sourceBrandRefresh) totalSourceRefreshed++;
      }

      // A missing locale slot served the master slug before regeneration.
      // Preserve that exact locale route when it gains a different active slug.
      for (const locale of fallbackLocales) {
        if (localizedActiveJobSlug(job, locale) === previousMasterSlug) continue;
        addPreviousSlugForLocale(job, locale, previousMasterSlug, 20,
          'regenerate-slugs-by-locale/displaced-master-fallback', { syncLegacy: false });
      }

      if (alignUnservedOnly && selectedAlignmentSlugs.size > 0) {
        totalServedLegacyAliasesAttributed += attributeSelectedFlatSlugAliases(
          job,
          flatLegacyOnlyBefore,
          selectedAlignmentSlugs,
          { usedSlugs, candidateClaims },
        );
      }
    }

    if (sliceChanged) {
      slicesChanged++;
      const crawlerKey = file.replace('.json', '');

      // The regular regeneration runs a cleanup over every job in a changed
      // slice. FU-007 keeps all existing flat legacy aliases: the renderer
      // already suppresses a bridge where that alias equals the active slug,
      // while the flat value may still be the only evidence for another locale.
      if (!alignUnservedOnly) {
        for (const job of jobs) {
          cleanPreviousSlugsPerLocale(job);
        }
      }

      console.log(`  ✅ ${crawlerKey}`);
      writeJson(slicePath, sliceData);
    } else if (!alignUnservedOnly) {
      // The proof counts self bridges over every slice, including the ones a
      // crawler wrote and this run left alone: clean them in the same phase.
      const cleaned = cleanSelfBridgeJobs(jobs);
      if (cleaned > 0) {
        slicesSelfBridgeCleaned++;
        console.log(`  🧹 ${file.replace('.json', '')}: ${cleaned} job(s) with a self bridge cleaned`);
        writeJson(slicePath, sliceData);
      }
    }
  }

  if (!alignUnservedOnly) {
    // This script is another direct slice writer in the canonical translation
    // workflow. Slug regeneration can capture a bridge while it changes the
    // active slug, so perform the same fleet-wide ownership pass before its
    // phase is committed.
    const declaredTransfers = [];
    const ownership = decontaminateSliceDirectory(BY_CRAWLER_DIR, {
      apply: true,
      onTransfer: (transfer) => declaredTransfers.push(transfer),
    });
    const transfers = indexSlugTransfers(declaredTransfers);
    if (ownership.moved > 0 || ownership.emptyLocaleBucketsPruned > 0) {
      console.log(`🧭 prev-slug ownership: redirected ${ownership.moved} slug(s), pruned ${ownership.emptyLocaleBucketsPruned} empty locale bucket(s) across ${ownership.affected.length} slice(s).`);
    }

    // The ownership pass is a writer too. A second dry-run is the convergence
    // proof: if it still finds a redirect or an empty bucket, the bytes that
    // would be committed are not canonical yet and the phase must fail closed.
    let residualOwnership = decontaminateSliceDirectory(BY_CRAWLER_DIR, { apply: false });
    let afterSnapshot = snapshotSlugCorpus(slicePaths, { root: ROOT });
    const { repaired, unresolved, overLimit } = repairMissingRoutes({
      before: beforeSnapshot,
      after: afterSnapshot,
      declaredEvictions: flatHardCapEvictions(),
      transfers,
    });
    if (overLimit) {
      console.error(`[slug-proof] ${unresolved.length} missing route reference(s), more than ${MAX_ROUTE_REPAIRS_PER_RUN} distinct routes: no repair, the writer has to be fixed`);
    }
    for (const [label, refs] of [['repaired', repaired], ['unresolved', unresolved]]) {
      for (const ref of refs.slice(0, SELF_BRIDGE_DIAGNOSTIC_LIMIT)) {
        console.warn(`[slug-proof] ${label} slice=${path.basename(ref.filePath)} id=${ref.jobId} locale=${ref.locale ?? 'flat'} slug=${ref.slug}`);
      }
    }
    if (repaired.length > 0) {
      // Visible on the run page: a writer of this phase still drops routes.
      console.log(`::warning title=Slug regeneration::${repaired.length} lost route(s) put back on their job before the post-run proof`);
      residualOwnership = decontaminateSliceDirectory(BY_CRAWLER_DIR, { apply: false });
      afterSnapshot = snapshotSlugCorpus(slicePaths, { root: ROOT });
    }
    console.log(flatLengthReport(afterSnapshot));
    const declaredEvictions = flatHardCapEvictions();
    let verification;
    try {
      verification = assertSlugRegenerationPostRun({
        before: beforeSnapshot,
        after: afterSnapshot,
        ownership: residualOwnership,
        declaredEvictions,
        transfers,
      });
    } catch (error) {
      try {
        const lines = slugProofFailureDiagnostics({ before: beforeSnapshot, after: afterSnapshot, slicePaths });
        for (const line of lines) console.error(`[slug-proof] ${line}`);
      } catch (diagnosticError) {
        console.error(`[slug-proof] diagnostics unavailable: ${diagnosticError?.message || diagnosticError}`);
      }
      throw error;
    }

    const proofPath = process.env.SLUG_REGENERATION_PROOF_PATH
      || (process.env.RUNNER_TEMP
        ? path.join(process.env.RUNNER_TEMP, 'slug-regeneration-proof.json')
        : null);
    if (proofPath) {
      const generationToken = resolveCrawlerGenerationToken();
      if (!generationToken) {
        throw new Error('Slug regeneration proof requires CRAWLER_GENERATION_TOKEN or GitHub run coordinates');
      }
      writeJson(proofPath, createSlugRegenerationProof({
        generationToken,
        before: beforeSnapshot,
        after: afterSnapshot,
        verification,
        declaredEvictions,
        transfers: declaredTransfers,
      }));
      console.log(`🧾 Slug regeneration proof: ${path.basename(proofPath)} (${generationToken})`);
    }
  }

  console.log(alignUnservedOnly
    ? `\n📊 FU-007 alignment complete: ${totalServedAligned} locale slugs aligned across ${slicesChanged} slices (${totalJobs} total jobs)`
    : `\n📊 Slug regeneration complete: ${totalFixed} locale slugs fixed across ${slicesChanged} slices (${totalJobs} total jobs)${slicesSelfBridgeCleaned > 0 ? `; self bridges cleaned in ${slicesSelfBridgeCleaned} unchanged slice(s)` : ''}`);
  if (totalRelabelled > 0) {
    console.log(`🏷️  Brand relabel: ${totalRelabelled} record riallineati all'etichetta dichiarata dal parser`);
  }
  if (totalSourceRefreshed > 0) {
    console.log(`🔤 Source-locale: ${totalSourceRefreshed} slug riallineati dopo la rietichettatura`);
  }
  if (totalKeptPublished > 0) {
    console.log(`🔒 Published slugs kept: ${totalKeptPublished} locale slug(s) whose title moved on a served slug with unchanged company and location`);
  }
  if (totalServedAligned > 0) {
    console.log(`🧭 Served slug alignment: ${totalServedAligned} never-served slice slug(s) replaced by an exact URL already present in the served ledger`);
  }
  if (totalServedLegacyAliasesAttributed > 0) {
    console.log(`🗂️  FU-007 legacy attribution: ${totalServedLegacyAliasesAttributed} ledger-proven locale route(s) preserved before assembler cleanup`);
  }
  if (totalPinned > 0) {
    console.log(`🔒 Registry pin: ${totalPinned} locale slug(s) restored to the immutable registry value (drift demoted to previousSlugs)`);
  }
  if (totalDisambiguated > 0) {
    console.log(`🔠 Cross-job uniqueness: ${totalDisambiguated} slug(s) acquired a -<hash> tail to avoid colliding with another job's slug for the same locale`);
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(err => {
    console.error('❌ Slug regeneration failed:', err?.message || err);
    process.exit(1);
  });
}
