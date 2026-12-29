import fs from 'node:fs';
import path from 'node:path';

import { activeJobEmittedRouteSlugsForLocale } from './active-job-route-slug.mjs';
import { resolveJobDiffKey } from './job-match-key.mjs';
import { digestDocument } from './canonical-json-digest.mjs';
import { isCrawlerGenerationToken } from './crawler-generation-token.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];

function normalizedSlug(value) {
  return String(value ?? '').trim();
}

function ensureSet(map, key) {
  if (!map.has(key)) map.set(key, new Set());
  return map.get(key);
}

function relativePath(filePath, root) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function publicSnapshot(snapshot) {
  return {
    digest: snapshot.digest,
    fileCount: snapshot.fileCount,
    jobCount: snapshot.jobCount,
    activeSlugCount: snapshot.activeSlugCount,
    activeRouteCount: snapshot.activeRouteCount,
    bridgeCount: snapshot.bridgeCount,
    selfBridgeCount: snapshot.selfBridgeCount,
    missingCanonicalCount: snapshot.missingCanonicalCount,
    files: snapshot.files,
  };
}

/**
 * Capture a compact, digest-bound view of the active slug corpus.
 *
 * The route sets stay in memory for the before/after comparison and are not
 * serialized into the receipt. This keeps the artifact small without losing
 * evidence that every pre-run bridge is still either live or preserved.
 */
export function snapshotSlugCorpus(filePaths, { root = process.cwd(), read = readJson } = {}) {
  const activeByLocale = new Map(LOCALES.map((locale) => [locale, new Set()]));
  const owners = new Map();
  const duplicateOwners = new Map();
  const activeRouteRefs = [];
  const bridgeRefs = [];
  const files = [];
  let jobCount = 0;
  let activeSlugCount = 0;
  let activeRouteCount = 0;
  let bridgeCount = 0;
  let selfBridgeCount = 0;
  let missingCanonicalCount = 0;
  const flatLengths = [];

  for (const filePath of [...filePaths].sort()) {
    const payload = read(filePath);
    const jobs = Array.isArray(payload) ? payload : payload?.jobs;
    if (!Array.isArray(jobs)) throw new Error(`Invalid crawler slice: ${filePath}`);
    files.push({
      path: relativePath(filePath, root),
      digest: digestDocument(payload),
      jobs: jobs.length,
    });

    for (const job of jobs) {
      if (!job || typeof job !== 'object') continue;
      jobCount++;
      const jobId = resolveJobDiffKey(job);
      const holder = { jobId, filePath };
      const ownerKey = referenceOwnerKey(holder);
      const ownerRoutes = new Map(LOCALES.map((locale) => [locale, new Set()]));
      const slugByLocale = job.slugByLocale && typeof job.slugByLocale === 'object'
        ? job.slugByLocale
        : {};
      const masterSlug = normalizedSlug(job.slug);
      const activeForJob = new Set();
      for (const locale of LOCALES) {
        const explicitSlug = normalizedSlug(slugByLocale[locale]);
        const activeSlugs = new Set(
          activeJobEmittedRouteSlugsForLocale(job, locale).map(({ slug }) => slug),
        );
        if (locale === 'it' && masterSlug) activeSlugs.add(masterSlug);
        for (const activeSlug of activeSlugs) {
          ownerRoutes.get(locale).add(activeSlug);
          if (!ensureSet(activeByLocale, locale).has(activeSlug)) activeSlugCount++;
          ensureSet(activeByLocale, locale).add(activeSlug);
          activeRouteCount++;
          activeRouteRefs.push({ kind: 'locale', locale, slug: activeSlug, ...holder });
        }
        const localeCanonical = explicitSlug || masterSlug;
        if (localeCanonical) activeForJob.add(localeCanonical);
      }

      let jobBridgeCount = 0;
      for (const [locale, slugs] of Object.entries(job.previousSlugsByLocale || {})) {
        if (!LOCALES.includes(locale) || !Array.isArray(slugs)) continue;
        const activeLocale = normalizedSlug(slugByLocale[locale]) || masterSlug;
        for (const slugValue of slugs) {
          const slug = normalizedSlug(slugValue);
          if (!slug) continue;
          bridgeCount++;
          jobBridgeCount++;
          ownerRoutes.get(locale).add(slug);
          bridgeRefs.push({ kind: 'locale', locale, slug, ...holder });
          // A locale-aware bridge is self-referential only when it points to
          // that locale's effective active route. When a locale has no
          // explicit slug, the active route falls back to the master slug;
          // once translated, the old master route under en/de/fr is a valid
          // historical bridge and no longer counts as self-referential.
          if (slug === activeLocale) {
            selfBridgeCount++;
          }
        }
      }

      if (Array.isArray(job.previousSlugs)) {
        flatLengths.push({ length: job.previousSlugs.length, ...holder });
        const localeAwareHistory = new Set(
          LOCALES.map((locale) => job.previousSlugsByLocale?.[locale])
            .flatMap((slugs) => (Array.isArray(slugs) ? slugs : [])),
        );
        for (const slugValue of job.previousSlugs) {
          const slug = normalizedSlug(slugValue);
          if (!slug) continue;
          bridgeCount++;
          jobBridgeCount++;
          if (!localeAwareHistory.has(slugValue)) {
            for (const locale of LOCALES) ownerRoutes.get(locale).add(slug);
            bridgeRefs.push({ kind: 'flat', slug, ...holder });
          }
          // The flat array is a legacy union of locale-aware history. A slug
          // that is active in another locale but still has locale provenance
          // is a valid cross-locale bridge; only a flat-only active slug is a
          // self-bridge.
          if (activeForJob.has(slug) && !localeAwareHistory.has(slugValue)) selfBridgeCount++;
        }
      }

      if (jobBridgeCount > 0 && activeForJob.size === 0) missingCanonicalCount++;
      if (!ownerKey) continue;
      if (owners.has(ownerKey)) {
        const group = duplicateOwners.get(ownerKey) ?? [ownerRouteSignature(owners.get(ownerKey))];
        group.push(ownerRouteSignature(ownerRoutes));
        duplicateOwners.set(ownerKey, group);
        owners.set(ownerKey, null);
      } else {
        owners.set(ownerKey, ownerRoutes);
      }
    }
  }

  for (const [owner, group] of duplicateOwners) {
    duplicateOwners.set(owner, JSON.stringify(group.sort()));
  }
  return {
    ...publicSnapshot({
      digest: digestDocument(files),
      fileCount: files.length,
      jobCount,
      activeSlugCount,
      activeRouteCount,
      bridgeCount,
      selfBridgeCount,
      missingCanonicalCount,
      files,
    }),
    root,
    owners,
    duplicateOwners,
    activeRouteRefs,
    bridgeRefs,
    flatLengths,
  };
}

function ownerRouteSignature(routes) {
  return JSON.stringify(LOCALES.map((locale) => [...routes.get(locale)].sort()));
}

function referenceOwnerKey({ filePath, jobId }) {
  return jobId ? JSON.stringify([filePath, jobId]) : null;
}

function routeIsHeld({ kind, locale, slug, ...owner }, snapshot) {
  const routes = snapshot.owners.get(referenceOwnerKey(owner));
  if (!routes) return false;
  return (kind === 'flat' ? LOCALES : [locale]).every((lang) => routes.get(lang)?.has(slug));
}

export function slugTransferKey({ filePath, jobId, locale, slug }) {
  return JSON.stringify([filePath, jobId, locale ?? null, slug]);
}

export function indexSlugTransfers(transfers = []) {
  return new Map(transfers.map((transfer) => [slugTransferKey(transfer), transfer]));
}

function bridgeIsCovered(reference, before, after, transfers) {
  const owner = referenceOwnerKey(reference);
  // Legacy duplicate IDs are ambiguous. An unchanged group proves no route
  // moved between records, even when another job in the slice changed.
  const beforeGroup = before.duplicateOwners.get(owner);
  if (beforeGroup) return beforeGroup === after.duplicateOwners.get(owner);
  if (after.owners.get(owner) === null) return false;
  if (routeIsHeld(reference, after)) return true;
  const transfer = transfers.get(slugTransferKey(reference));
  return Boolean(transfer && routeIsHeld({
    ...reference,
    filePath: transfer.targetFilePath,
    jobId: transfer.targetJobId,
  }, after));
}

/**
 * A flat route the preservation guard evicted past its declared hard cap, on
 * the very job that held it. Nothing else is exempt from the proof.
 */
function isDeclaredEviction(reference, declaredEvictions) {
  return reference.kind === 'flat' && declaredEvictions.some((eviction) => (
    eviction.jobId === reference.jobId && eviction.slug === reference.slug
    && eviction.file === path.basename(reference.filePath)
  ));
}

/**
 * Every route the pre-run corpus held and the post-run one lost, each with the
 * job (`jobId`, `filePath`) that held it. Same predicate as the proof.
 */
export function missingRouteReferences(before, after, declaredEvictions = [], transfers = new Map()) {
  return [...before.activeRouteRefs, ...before.bridgeRefs]
    .filter((reference) => !bridgeIsCovered(reference, before, after, transfers)
      && !isDeclaredEviction(reference, declaredEvictions));
}

export function compareSlugBridgeCoverage(before, after, declaredEvictions = [], transfers = new Map()) {
  const uncovered = before.bridgeRefs.filter((reference) => !bridgeIsCovered(reference, before, after, transfers));
  const missing = uncovered.filter((reference) => !isDeclaredEviction(reference, declaredEvictions));
  return {
    beforeBridgeRefs: before.bridgeRefs.length,
    declaredEvictionCount: uncovered.length - missing.length,
    missingBridgeCount: missing.length,
    missingBridgeSamples: missing.slice(0, 10),
  };
}

export function compareActiveRouteCoverage(before, after, transfers = new Map()) {
  const missing = before.activeRouteRefs.filter((reference) => !bridgeIsCovered(reference, before, after, transfers));
  return {
    beforeActiveRouteRefs: before.activeRouteRefs.length,
    missingActiveRouteCount: missing.length,
    missingActiveRouteSamples: missing.slice(0, 10),
  };
}

export function assertSlugRegenerationPostRun({
  before, after, ownership, declaredEvictions = [], transfers = new Map(),
}) {
  const bridgeCoverage = compareSlugBridgeCoverage(before, after, declaredEvictions, transfers);
  const activeRouteCoverage = compareActiveRouteCoverage(before, after, transfers);
  const ownershipResiduals = {
    moved: Number(ownership?.moved || 0),
    emptyLocaleBucketsPruned: Number(ownership?.emptyLocaleBucketsPruned || 0),
  };
  const failures = [];
  if (after.selfBridgeCount > 0) failures.push(`self_bridge_count=${after.selfBridgeCount}`);
  if (after.missingCanonicalCount > 0) failures.push(`missing_canonical_count=${after.missingCanonicalCount}`);
  if (bridgeCoverage.missingBridgeCount > 0) {
    failures.push(`missing_bridge_count=${bridgeCoverage.missingBridgeCount}`);
  }
  if (activeRouteCoverage.missingActiveRouteCount > 0) {
    failures.push(`missing_active_route_count=${activeRouteCoverage.missingActiveRouteCount}`);
  }
  if (ownershipResiduals.moved > 0) failures.push(`ownership_moved=${ownershipResiduals.moved}`);
  if (ownershipResiduals.emptyLocaleBucketsPruned > 0) {
    failures.push(`ownership_empty_locale_buckets=${ownershipResiduals.emptyLocaleBucketsPruned}`);
  }
  if (failures.length > 0) {
    throw new Error(`Slug regeneration post-run proof failed: ${failures.join(', ')}`);
  }
  return {
    pass: true,
    selfBridgeCount: after.selfBridgeCount,
    missingCanonicalCount: after.missingCanonicalCount,
    ...bridgeCoverage,
    ...activeRouteCoverage,
    ownershipResiduals,
  };
}

export function createSlugRegenerationProof({
  generationToken, before, after, verification, declaredEvictions = [], transfers = [],
}) {
  if (!isCrawlerGenerationToken(generationToken)) {
    throw new TypeError('Slug regeneration proof requires a valid generation token');
  }
  return {
    schemaVersion: 1,
    kind: 'slug-regeneration-post-run-proof',
    generationToken,
    before: publicSnapshot(before),
    after: publicSnapshot(after),
    verification,
    declaredEvictions,
    transfers: transfers.map((transfer) => ({
      ...transfer,
      filePath: relativePath(transfer.filePath, before.root),
      targetFilePath: relativePath(transfer.targetFilePath, before.root),
    })),
  };
}
