import fs from 'node:fs';
import path from 'node:path';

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
  const bridgeByLocale = new Map(LOCALES.map((locale) => [locale, new Set()]));
  const flatHistory = new Set();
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
    const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
    files.push({
      path: relativePath(filePath, root),
      digest: digestDocument(payload),
      jobs: jobs.length,
    });

    for (const job of jobs) {
      if (!job || typeof job !== 'object') continue;
      jobCount++;
      const holder = { jobId: job.id, filePath };
      const slugByLocale = job.slugByLocale && typeof job.slugByLocale === 'object'
        ? job.slugByLocale
        : {};
      const masterSlug = normalizedSlug(job.slug);
      const activeForJob = new Set();
      for (const locale of LOCALES) {
        const explicitSlug = normalizedSlug(slugByLocale[locale]);
        const activeSlug = explicitSlug || masterSlug;
        if (!activeSlug) continue;
        activeForJob.add(activeSlug);
        if (ensureSet(activeByLocale, locale).has(activeSlug) === false) {
          activeSlugCount++;
        }
        ensureSet(activeByLocale, locale).add(activeSlug);
        activeRouteCount++;
        activeRouteRefs.push({ kind: 'locale', locale, slug: activeSlug, ...holder });
      }
      if (masterSlug && !normalizedSlug(slugByLocale.it)) {
        activeForJob.add(masterSlug);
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
          ensureSet(bridgeByLocale, locale).add(slug);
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
          Object.values(job.previousSlugsByLocale || {})
            .flatMap((slugs) => (Array.isArray(slugs) ? slugs : []))
            .map(normalizedSlug)
            .filter(Boolean),
        );
        for (const slugValue of job.previousSlugs) {
          const slug = normalizedSlug(slugValue);
          if (!slug) continue;
          bridgeCount++;
          jobBridgeCount++;
          flatHistory.add(slug);
          bridgeRefs.push({ kind: 'flat', slug, ...holder });
          // The flat array is a legacy union of locale-aware history. A slug
          // that is active in another locale but still has locale provenance
          // is a valid cross-locale bridge; only a flat-only active slug is a
          // self-bridge.
          if (activeForJob.has(slug) && !localeAwareHistory.has(slug)) selfBridgeCount++;
        }
      }

      if (jobBridgeCount > 0 && activeForJob.size === 0) missingCanonicalCount++;
    }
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
    activeByLocale,
    bridgeByLocale,
    flatHistory,
    activeRouteRefs,
    bridgeRefs,
    flatLengths,
  };
}

function bridgeIsCovered(reference, after) {
  if (reference.kind === 'flat') {
    return [...after.activeByLocale.values()].some((slugs) => slugs.has(reference.slug))
      || [...after.bridgeByLocale.values()].some((slugs) => slugs.has(reference.slug))
      || after.flatHistory.has(reference.slug);
  }
  return after.activeByLocale.get(reference.locale)?.has(reference.slug)
    || after.bridgeByLocale.get(reference.locale)?.has(reference.slug)
    || after.flatHistory.has(reference.slug);
}

/**
 * A flat route the preservation guard evicted past its declared hard cap, on
 * the very job that held it. Nothing else is exempt from the proof.
 */
function isDeclaredEviction(reference, declaredEvictions) {
  return reference.kind === 'flat' && declaredEvictions.some((eviction) => (
    eviction.jobId === reference.jobId && eviction.slug === reference.slug
  ));
}

/**
 * Every route the pre-run corpus held and the post-run one lost, each with the
 * job (`jobId`, `filePath`) that held it. Same predicate as the proof.
 */
export function missingRouteReferences(before, after, declaredEvictions = []) {
  return [...before.activeRouteRefs, ...before.bridgeRefs]
    .filter((reference) => !bridgeIsCovered(reference, after)
      && !isDeclaredEviction(reference, declaredEvictions));
}

export function compareSlugBridgeCoverage(before, after, declaredEvictions = []) {
  const uncovered = before.bridgeRefs.filter((reference) => !bridgeIsCovered(reference, after));
  const missing = uncovered.filter((reference) => !isDeclaredEviction(reference, declaredEvictions));
  return {
    beforeBridgeRefs: before.bridgeRefs.length,
    declaredEvictionCount: uncovered.length - missing.length,
    missingBridgeCount: missing.length,
    missingBridgeSamples: missing.slice(0, 10),
  };
}

export function compareActiveRouteCoverage(before, after) {
  const missing = before.activeRouteRefs.filter((reference) => !bridgeIsCovered(reference, after));
  return {
    beforeActiveRouteRefs: before.activeRouteRefs.length,
    missingActiveRouteCount: missing.length,
    missingActiveRouteSamples: missing.slice(0, 10),
  };
}

export function assertSlugRegenerationPostRun({ before, after, ownership, declaredEvictions = [] }) {
  const bridgeCoverage = compareSlugBridgeCoverage(before, after, declaredEvictions);
  const activeRouteCoverage = compareActiveRouteCoverage(before, after);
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

export function createSlugRegenerationProof({ generationToken, before, after, verification }) {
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
  };
}
