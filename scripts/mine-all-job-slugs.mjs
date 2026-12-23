#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * mine-all-job-slugs.mjs
 *
 * Comprehensive slug mining: scans ALL local data sources to discover
 * every job slug that has ever existed, ensures they're in the canonical
 * slug registry (sharded under data/all-known-job-slugs/, #4248) with
 * proper 4-locale paths, and
 * feeds gaps to the compat file (seo-404-compat-paths.json).
 *
 * This is the stable, automated solution to the 13.4K GSC 404 problem.
 * Run it before every build (in deploy.yml or sync-gsc-orphans.yml)
 * to ensure zero gaps between known slugs and generated pages.
 *
 * Usage:
 *   node scripts/mine-all-job-slugs.mjs
 *   node scripts/mine-all-job-slugs.mjs --dry-run
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { assertCompatFloor } from './lib/compat-paths-floor-guard.mjs';
import {
  forEachCompatPathsStrict,
  prepareCompatPathsForTracking,
} from './lib/compat-paths-store.mjs';
import {
  readAllKnownJobSlugs,
  writeAllKnownJobSlugs,
  KNOWN_SLUGS_SHARD_COUNT,
} from './lib/all-known-job-slugs-store.mjs';
import { readOrphanEnriched } from './lib/orphan-enriched-store.mjs';
import { JOB_BOARD_SEGMENT_RX } from './lib/jobBoardSections.mjs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import { createCantonResolvers } from '../build-plugins/shared/cantonResolvers.mjs';
import { isHeldFromPublication, isTranslationHoldCrawlerKey } from './lib/translation-publication-hold.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DRY_RUN = process.argv.includes('--dry-run');
const COMPAT_SOURCE_LOCALE_MASK = Symbol('compatSourceLocaleMask');
const LOCALE_MASK = { it: 1, en: 2, de: 4, fr: 8 };

const cantonSlugFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-url-slugs.json'), 'utf8'));
const municipalitiesFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'canton-municipalities.json'), 'utf8'));
const { resolveCantonSection, resolveJobCanton } = createCantonResolvers({ cantonSlugFile, municipalitiesFile });

// Non-job slug prefixes — filter these out
const NON_JOB_SLUG_PREFIXES = [
  'ricerca-', 'search-', 'suche-', 'recherche-',
  'azienda-', 'company-', 'unternehmen-', 'entreprise-',
];

function dataPath(...segments) {
  return path.join(ROOT, 'data', ...segments);
}

function readJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Measure the character length JSON.stringify would emit for a plain JSON
 * object without allocating one monolithic serialized string. The canonical
 * slug registry is already sharded on disk, but its logical map can exceed
 * V8's maximum string length when serialized as one value.
 */
export function measureSerializedJsonObjectLength(record) {
  let length = 2; // opening and closing braces
  let propertyCount = 0;
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const valueJson = JSON.stringify(record[key]);
    // JSON.stringify omits object properties whose value is undefined,
    // function, or symbol.
    if (valueJson === undefined) continue;
    const keyJson = JSON.stringify(key);
    if (propertyCount > 0) length++;
    length += keyJson.length + 1 + valueJson.length; // key, colon, value
    propertyCount++;
  }
  return length;
}

export function isValidJobSlug(slug) {
  if (!slug || typeof slug !== 'string' || slug.length < 3) return false;
  // A real job slug is a single path segment — anything containing a slash
  // is a multi-segment URL tail (e.g. hub-pagination `<hub>/page-N`), not a
  // job slug. Rejecting here closes every mining source in one place.
  if (slug.includes('/')) return false;
  if (NON_JOB_SLUG_PREFIXES.some((p) => slug.startsWith(p))) return false;
  // Filter out clearly corrupted slugs
  if (slug.includes('undefined') || slug.includes('null')) return false;
  if (slug.length > 250) return false; // filesystem limit safety
  // A job slug is derived from words. One with no letter at all (`0-0-0-…-0`,
  // 3 production URLs) is a corrupted derivation, not a job route.
  if (!/\p{L}/u.test(slug)) return false;
  return true;
}

// Canton-aware: GSC/compat paths live under every canton's job-board section
// (`cerca-lavoro-{slug}`, `find-jobs-{slug}`, …), not just the legacy TI board
// — see scripts/lib/jobBoardSections.mjs.
function extractSlugFromPath(urlPath) {
  if (!urlPath || typeof urlPath !== 'string') return null;
  // Match case-insensitively (GSC may index a locale segment with drifted
  // casing, e.g. `/EN/find-jobs-ticino/...`) — mirrors inferLocale() in
  // build-plugins/searchConsoleCompat.ts.
  const pathname = urlPath.toLowerCase().replace(/^\/(en|de|fr)\//, '/');
  const parts = pathname.split('/').filter(Boolean);
  const boardIdx = parts.findIndex((part) => JOB_BOARD_SEGMENT_RX.test(part));
  if (boardIdx === -1) return null;
  const slug = parts[boardIdx + 1]?.replace(/\/$/, '');
  return slug && !slug.includes('/') ? slug : null;
}

// `cantonCode` defaults to the legacy TI board when unknown/unresolvable —
// same default resolveCantonSection() itself applies for a falsy/absent code.
function buildLocalePathsForCanton(cantonCode, slug) {
  const paths = {};
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const section = resolveCantonSection(locale, cantonCode);
    paths[locale] = locale === 'it' ? `/${section}/${slug}` : `/${locale}/${section}/${slug}`;
  }
  return paths;
}

function buildLocalePathsForJob(job, slug) {
  const cantonCode = resolveJobCanton({ canton: job?.canton, location: job?.location });
  return buildLocalePathsForCanton(cantonCode, slug);
}

// Fill any locale not yet set on `entry.locales` using cantonCode. Shared by
// mineActiveJobs/mineExpiredJobs's "Main slug" (and "Previous slugs")
// branches — #4593: each call site used to resolve cantonCode then apply it
// to only the `it` locale, leaving en/de/fr unset; those then fell through
// to a hardcoded-TI last-resort default in main(), so an entry's `it` path
// pointed at the job's real canton while en/de/fr stayed stuck on the
// legacy TI board. Centralizing the fill here means the class can't recur
// the next time a mining source is added.
function fillMissingLocalePaths(entry, cantonCode, slug) {
  const paths = buildLocalePathsForCanton(cantonCode, slug);
  for (const l of ['it', 'en', 'de', 'fr']) {
    if (!entry.locales[l]) entry.locales[l] = paths[l];
  }
  return entry;
}

// Swap the trailing slug segment of an already-resolved entry's locale paths
// — used when recovering a slug variant (fuzzy match) of a known entry, so
// the recovered slug inherits its parent's real canton section instead of
// defaulting to TI.
function reuseLocalePathsForSlug(entry, newSlug) {
  const result = {};
  for (const l of ['it', 'en', 'de', 'fr']) {
    const p = entry?.locales?.[l];
    if (!p) continue;
    result[l] = p.slice(0, p.lastIndexOf('/') + 1) + newSlug;
  }
  return result;
}

// ══════════════════════════════════════════════════════════
// Mining sources
// ══════════════════════════════════════════════════════════

// Slugs owned ONLY by jobs held out of publication for translation (agency
// admission threshold, scripts/lib/translation-publication-hold.mjs). Filled by
// mineActiveJobs — the first source — and subtracted from the sources that
// carry no evidence of a public URL (the slug registry, which translate-pending
// fills for every job it touches, and the slice git history). A slug that only
// a held job ever had was never served: registering it would make
// jobsSeoPagesPlugin emit an "offerta non più disponibile" soft-landing for it.
const heldOnlySlugs = new Set();
const HELD_SLUG_FILTERED_SOURCES = new Set(['Slug registry', 'Git history (removed slugs)']);

function jobRouteSlugs(job) {
  const out = new Set();
  const add = (value) => { if (isValidJobSlug(value)) out.add(value); };
  add(job?.slug);
  for (const value of Object.values(job?.slugByLocale || {})) add(value);
  for (const value of job?.previousSlugs || []) add(value);
  for (const values of Object.values(job?.previousSlugsByLocale || {})) {
    for (const value of Array.isArray(values) ? values : []) add(value);
  }
  return out;
}

/** True when `slug` belongs only to held jobs and `sourceName` cannot prove it was ever public. */
function isHeldOnlySlugForSource(sourceName, slug) {
  return HELD_SLUG_FILTERED_SOURCES.has(sourceName) && heldOnlySlugs.has(slug);
}

function mineActiveJobs(dir = dataPath('jobs', 'by-crawler')) {
  const slugs = new Map(); // slug → { locales: { it, en, de, fr } }
  const heldSlugs = new Set();
  const publishedSlugs = new Set();

  for (const f of listSliceFileNames(dir)) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8'));
      const jobs = Array.isArray(data) ? data : (data.jobs || []);
      for (const job of jobs) {
        if (isHeldFromPublication(job)) {
          for (const s of jobRouteSlugs(job)) heldSlugs.add(s);
          continue;
        }
        for (const s of jobRouteSlugs(job)) publishedSlugs.add(s);
        const cantonCode = resolveJobCanton({ canton: job?.canton, location: job?.location });

        // Main slug. #4593: this branch used to set ONLY `.it` even though
        // cantonCode is already resolved here — every other locale then fell
        // through to the last-resort hardcoded-TI default further down
        // (`for (const l ...) if (!localePaths[l]) ... buildLocalePathsForCanton('TI', slug)`),
        // producing entries where `it` correctly pointed at the job's real
        // canton section but en/de/fr stayed on the legacy TI board. Resolve
        // all 4 locales from the SAME cantonCode up front via the shared
        // fillMissingLocalePaths helper, same pattern used for previousSlugs
        // below.
        if (isValidJobSlug(job.slug)) {
          if (!slugs.has(job.slug)) slugs.set(job.slug, { locales: {} });
          fillMissingLocalePaths(slugs.get(job.slug), cantonCode, job.slug);
        }

        // Locale-specific slugs
        if (job.slugByLocale) {
          for (const [locale, s] of Object.entries(job.slugByLocale)) {
            if (!isValidJobSlug(s) || !['it', 'en', 'de', 'fr'].includes(locale)) continue;
            if (!slugs.has(s)) slugs.set(s, { locales: {} });
            slugs.get(s).locales[locale] = buildLocalePathsForCanton(cantonCode, s)[locale];
          }
        }

        // Previous slugs (these are IT slugs used for all locale paths)
        for (const ps of (job.previousSlugs || [])) {
          if (!isValidJobSlug(ps)) continue;
          if (!slugs.has(ps)) slugs.set(ps, { locales: {} });
          fillMissingLocalePaths(slugs.get(ps), cantonCode, ps);
        }
      }
    } catch {}
  }
  heldOnlySlugs.clear();
  for (const s of heldSlugs) if (!publishedSlugs.has(s)) heldOnlySlugs.add(s);
  return slugs;
}

function mineExpiredJobs() {
  const slugs = new Map();
  const dir = dataPath('jobs', 'expired', 'by-crawler');

  for (const f of listSliceFileNames(dir)) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8'));
      const jobs = Array.isArray(data) ? data : (data.jobs || []);
      for (const job of jobs) {
        const cantonCode = resolveJobCanton({ canton: job?.canton, location: job?.location });
        // #4593: same fix as mineActiveJobs's "Main slug" branch — resolve
        // all 4 locales from cantonCode instead of only `.it`, via the
        // shared fillMissingLocalePaths helper.
        if (isValidJobSlug(job.slug)) {
          if (!slugs.has(job.slug)) slugs.set(job.slug, { locales: {} });
          fillMissingLocalePaths(slugs.get(job.slug), cantonCode, job.slug);
        }
        if (job.slugByLocale) {
          for (const [locale, s] of Object.entries(job.slugByLocale)) {
            if (!isValidJobSlug(s) || !['it', 'en', 'de', 'fr'].includes(locale)) continue;
            if (!slugs.has(s)) slugs.set(s, { locales: {} });
            slugs.get(s).locales[locale] = buildLocalePathsForCanton(cantonCode, s)[locale];
          }
        }
        for (const ps of (job.previousSlugs || [])) {
          if (!isValidJobSlug(ps)) continue;
          if (!slugs.has(ps)) slugs.set(ps, fillMissingLocalePaths({ locales: {} }, cantonCode, ps));
        }
      }
    } catch {}
  }
  return slugs;
}

function mineSlugRegistry(registryPath = dataPath('slug-registry.json')) {
  const slugs = new Map();
  const registry = readJson(registryPath);
  if (!registry) return slugs;

  for (const entry of Object.values(registry)) {
    if (typeof entry === 'string') {
      // Simple fingerprint → slug format — no canton context available for
      // this legacy shape, defaults to the legacy TI board (see
      // buildLocalePathsForCanton).
      if (isValidJobSlug(entry)) slugs.set(entry, { locales: buildLocalePathsForCanton('TI', entry) });
    } else if (typeof entry === 'object' && entry !== null) {
      // Rich format: { canonicalSlug, canton, slugByLocale: { it, en, de, fr } }
      const canonical = entry.canonicalSlug || entry.slug;
      const cantonCode = entry.canton || 'TI';
      if (isValidJobSlug(canonical)) {
        const locales = {};
        if (entry.slugByLocale) {
          for (const [l, s] of Object.entries(entry.slugByLocale)) {
            if (isValidJobSlug(s) && ['it', 'en', 'de', 'fr'].includes(l)) {
              locales[l] = buildLocalePathsForCanton(cantonCode, s)[l];
              // Also register the locale-specific slug as its own entry
              if (s !== canonical && isValidJobSlug(s)) {
                if (!slugs.has(s)) slugs.set(s, { locales: {} });
                slugs.get(s).locales[l] = locales[l];
              }
            }
          }
        }
        // Fill missing locales with canonical slug
        const canonicalPaths = buildLocalePathsForCanton(cantonCode, canonical);
        for (const l of ['it', 'en', 'de', 'fr']) {
          if (!locales[l]) locales[l] = canonicalPaths[l];
        }
        if (!slugs.has(canonical)) slugs.set(canonical, { locales });
        else {
          const existing = slugs.get(canonical);
          for (const [l, p] of Object.entries(locales)) {
            if (!existing.locales[l]) existing.locales[l] = p;
          }
        }
      }
    }
  }
  return slugs;
}

function mineOrphanData(orphansOverride = null) {
  const slugs = new Map();
  const orphans = orphansOverride ?? readOrphanEnriched(ROOT);
  if (!Array.isArray(orphans)) return slugs;

  for (const o of orphans) {
    if (!isValidJobSlug(o.slug)) continue;
    // Entries carry the actual observed `path`/`locale` (real canton board
    // section GSC indexed it under) — use that instead of assuming TI.
    // `observedPaths` (issue #4248) holds every locale path seen for the slug:
    // before the de-amplification fix those lived in three EXTRA ~2.5 KB
    // records, one per locale, which is what inflated the orphan store past
    // GitHub's 100 MB blob limit. Reading the map here keeps the per-locale
    // coverage of the canonical slug registry byte-identical while the
    // duplicates collapse. Legacy records without the map keep working via the
    // `path`/`locale` pair below.
    const observed = o.observedPaths && typeof o.observedPaths === 'object' ? o.observedPaths : null;
    const pairs = [];
    if (observed) {
      for (const [loc, p] of Object.entries(observed)) {
        if (p && ['it', 'en', 'de', 'fr'].includes(loc)) pairs.push([loc, p]);
      }
    }
    if (o.path && o.locale && ['it', 'en', 'de', 'fr'].includes(o.locale)) {
      pairs.push([o.locale, o.path]);
    }
    if (pairs.length > 0) {
      if (!slugs.has(o.slug)) slugs.set(o.slug, { locales: {} });
      const target = slugs.get(o.slug).locales;
      for (const [loc, p] of pairs) {
        if (!target[loc]) target[loc] = p;
      }
    } else if (!slugs.has(o.slug)) {
      slugs.set(o.slug, { locales: buildLocalePathsForCanton('TI', o.slug) });
    }
  }
  return slugs;
}

async function mineCompatPaths(onSlugPath) {
  let pathCount = 0;
  await forEachCompatPathsStrict(ROOT, (p) => {
    const slug = extractSlugFromPath(p);
    if (!isValidJobSlug(slug)) return;
    // Detect locale from path, case-insensitively (GSC may index a locale
    // segment with drifted casing, e.g. `/EN/find-jobs-ticino/...`) — mirrors
    // inferLocale() in build-plugins/searchConsoleCompat.ts.
    const lowerPath = p.toLowerCase();
    const locale = lowerPath.startsWith('/en/') ? 'en'
      : lowerPath.startsWith('/de/') ? 'de'
        : lowerPath.startsWith('/fr/') ? 'fr' : 'it';
    onSlugPath(slug, locale, p);
    pathCount++;
  }, {
    allowStaleManifest: !DRY_RUN,
    repairExactCrossShardDuplicates: !DRY_RUN,
    warnDuplicates: false,
  });
  return pathCount;
}

// ══════════════════════════════════════════════════════════
// Source 6: Git history — mine removed slugByLocale values from diffs
// ══════════════════════════════════════════════════════════

/**
 * Mine removed slug values from git diffs of by-crawler JSON files.
 * These are slugs that were replaced when jobs mutated (location change,
 * title rewording, truncation difference) — exactly the slugs Google
 * indexed but that no longer exist in current data.
 */
// An agency slice (translation admission threshold) whose removed slug lines
// may belong to a job that was held out of publication when it was removed.
const GATED_ACTIVE_SLICE_RE = /^data\/jobs\/by-crawler\/([^/]+)\.json$/;
const NULL_BLOB_RE = /^0+$/;

function gatedActiveSlicePath(filePath) {
  const m = String(filePath || '').match(GATED_ACTIVE_SLICE_RE);
  return Boolean(m && isTranslationHoldCrawlerKey(m[1]));
}

/**
 * Route slugs that, in one slice version, belong only to jobs held out of
 * publication. `null` when the blob cannot be read: the caller then keeps the
 * slug, because hiding a slug that may have been public is the worse error.
 */
function heldOnlySlugsInBlob(blob, cwd) {
  try {
    const raw = execFileSync('git', ['cat-file', 'blob', blob], {
      cwd, maxBuffer: 512 * 1024 * 1024, encoding: 'utf8', timeout: 120_000,
    });
    const data = JSON.parse(raw);
    const jobs = Array.isArray(data) ? data : (data?.jobs || []);
    const held = new Set();
    const published = new Set();
    for (const job of jobs) {
      const target = isHeldFromPublication(job) ? held : published;
      for (const s of jobRouteSlugs(job)) target.add(s);
    }
    for (const s of published) held.delete(s);
    return held;
  } catch {
    return null;
  }
}

/**
 * True when the clone holds exactly one commit, as every `fetch-depth: 1`
 * checkout does. `git log -p` prints that commit as a root commit: only added
 * lines, so no slug can have been removed and the whole diff of the slice tree
 * (20-30 s in the deploy prep) is read to find nothing. A clone that cannot
 * answer returns false and takes the normal path, with its own error handling.
 */
function hasSingleCommit(cwd) {
  try {
    const commits = execFileSync('git', ['rev-list', '--all', '--max-count=2'], {
      cwd, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return commits.split('\n').filter(Boolean).length === 1;
  } catch {
    return false;
  }
}

async function mineGitRemovedSlugs({ cwd = ROOT } = {}) {
  const slugs = new Map();
  if (hasSingleCommit(cwd)) {
    // Complete, not incomplete: there is no removed line this clone could show.
    console.log('  ⏭️  Git history: single-commit clone, no removed lines to mine');
    return slugs;
  }
  let historyComplete = true;
  // Removed slug lines of an agency slice are judged on the slice version the
  // commit removed them FROM (its pre-image blob): a slug that belonged only to
  // a held job there was never served, and the job leaving its slice (or
  // changing slug while held) is not evidence of a public URL. Deciding from
  // the commit itself needs no record of departed held jobs: no new data, no
  // hook at each removal point (crawler merge, cleanup, archive).
  const gatedRemovals = new Map(); // slug → { data, blobs: Set }
  // Same semantics as before the held-era filter: a locale line sets that
  // locale, a top-level `slug` line seeds all four only for a new slug.
  const addSlug = (target, slug, locale, localePath, fullPaths) => {
    if (fullPaths) {
      if (!target.has(slug)) target.set(slug, { locales: { ...fullPaths } });
      return;
    }
    if (!target.has(slug)) target.set(slug, { locales: {} });
    target.get(slug).locales[locale] = localePath;
  };

  try {
    let inSlugByLocale = false;
    let braceDepth = 0;
    const localeSlugRe = /"(it|en|de|fr)":\s*"([a-z0-9][a-z0-9-]{10,})"/;
    let preImageBlob = null;
    let gatedFile = false;
    const record = (slug, locale, localePath, fullPaths) => {
      if (gatedFile && preImageBlob) {
        if (!gatedRemovals.has(slug)) gatedRemovals.set(slug, { data: new Map(), blobs: new Set() });
        const pending = gatedRemovals.get(slug);
        pending.blobs.add(preImageBlob);
        addSlug(pending.data, slug, locale, localePath, fullPaths);
        return;
      }
      addSlug(slugs, slug, locale, localePath, fullPaths);
    };

    const consumeLine = (line) => {
      if (line.startsWith('diff --git ')) {
        const m = line.match(/^diff --git a\/(\S+) b\//);
        gatedFile = gatedActiveSlicePath(m?.[1]);
        preImageBlob = null;
        inSlugByLocale = false;
        return;
      }
      if (line.startsWith('index ')) {
        const m = line.match(/^index ([0-9a-f]+)\.\./);
        preImageBlob = m && !NULL_BLOB_RE.test(m[1]) ? m[1] : null;
        return;
      }
      const raw = (line.startsWith('+') || line.startsWith('-')) ? line.substring(1) : line;
      const trimmed = raw.trim();

      if (trimmed.includes('"slugByLocale"')) { inSlugByLocale = true; braceDepth = 0; }
      if (inSlugByLocale) {
        for (const ch of trimmed) {
          if (ch === '{') braceDepth++;
          if (ch === '}') { braceDepth--; if (braceDepth <= 0) inSlugByLocale = false; }
        }
      }

      if (!line.startsWith('-')) return;

      // Raw git diff text only exposes the slug value, never the job's canton
      // field at this parse point — defaults to the legacy TI board (same
      // default buildLocalePathsForCanton/resolveCantonSection apply for an
      // unresolvable canton).
      if (inSlugByLocale || trimmed.includes('"slugByLocale"')) {
        const m = trimmed.match(localeSlugRe);
        if (m) {
          const [, locale, slug] = m;
          if (isValidJobSlug(slug) && ['it', 'en', 'de', 'fr'].includes(locale)) {
            record(slug, locale, buildLocalePathsForCanton('TI', slug)[locale], null);
          }
        }
      }

      const topMatch = trimmed.match(/^\s*"slug":\s*"([a-z0-9][a-z0-9-]{10,})"/);
      if (topMatch && isValidJobSlug(topMatch[1])) {
        const slug = topMatch[1];
        record(slug, null, null, buildLocalePathsForCanton('TI', slug));
      }
    };

    // Do not capture the history diff in a spawnSync/execSync buffer. The
    // publication checkout can produce hundreds of megabytes here; line
    // streaming keeps only the current line plus the mined slug maps resident.
    const child = spawn('git', [
      'log', '--all', '-300', '-p', '--full-index', '--',
      'data/jobs/by-crawler/*.json',
      'data/jobs/expired/by-crawler/*.json',
    ], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 180_000,
    });
    let stderr = '';
    let spawnError = null;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-8192);
    });
    child.on('error', (err) => { spawnError = err; });
    const closePromise = new Promise((resolve) => {
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    for await (const line of lines) consumeLine(line);
    const { code, signal } = await closePromise;
    if (spawnError) throw spawnError;
    if (code !== 0) {
      throw new Error(`git log exited ${code ?? signal ?? 'without a status'}${stderr ? `: ${stderr.trim()}` : ''}`);
    }
  } catch (err) {
    // Keep every slug already observed in the stream. A partial history read
    // can add evidence but must never remove slugs from the other sources.
    // The caller also disables destructive size pruning when this source is
    // incomplete, so unobserved historical slugs are not discarded.
    historyComplete = false;
    console.warn(`  ⚠️  Git history mining incomplete: ${err.message?.substring(0, 120)}`);
  }

  // A slug removed from a version where it was published (or whose version
  // cannot be read) is mined; one that was held-only in every version it was
  // removed from is not.
  const heldOnlyByBlob = new Map();
  let heldEraSkipped = 0;
  for (const [slug, { data, blobs }] of gatedRemovals) {
    let everPublic = false;
    for (const blob of blobs) {
      if (!heldOnlyByBlob.has(blob)) heldOnlyByBlob.set(blob, heldOnlySlugsInBlob(blob, cwd));
      const heldOnly = heldOnlyByBlob.get(blob);
      if (!heldOnly || !heldOnly.has(slug)) { everPublic = true; break; }
    }
    if (!everPublic) { heldEraSkipped++; continue; }
    const locales = data.get(slug)?.locales || {};
    if (!slugs.has(slug)) slugs.set(slug, { locales: {} });
    const entry = slugs.get(slug);
    for (const [l, p] of Object.entries(locales)) if (!entry.locales[l]) entry.locales[l] = p;
  }
  if (heldEraSkipped > 0) {
    console.log(`  ⏸️  Git history: ${heldEraSkipped} removed slug(s) belonged only to jobs held for translation — never served, not mined`);
  }

  if (!historyComplete) {
    Object.defineProperty(slugs, 'miningIncomplete', { value: true });
  }
  return slugs;
}

// ══════════════════════════════════════════════════════════
// Fuzzy prefix reconciliation — recover truncated/changed slugs
// ══════════════════════════════════════════════════════════

/**
 * After all exact mining is done, scan GSC orphan data for slugs that
 * are "near-misses" — truncated or slightly changed versions of known slugs.
 * Uses longest-common-prefix matching (min 40 chars) to find the parent job.
 * Returns a Map of recovered slugs → locale paths.
 */
function fuzzyReconcileOrphans(knownSlugs) {
  const reconciled = new Map();
  const MIN_PREFIX = 40;

  const knownSet = new Set(knownSlugs.keys());

  // Collect unresolved slugs from all orphan/GSC sources
  const unknown = new Set();

  const orphanJobSlugs = readJson(dataPath('gsc-orphan-job-slugs.json'));
  if (Array.isArray(orphanJobSlugs)) {
    for (const s of orphanJobSlugs) {
      if (typeof s === 'string' && isValidJobSlug(s) && !knownSet.has(s)) unknown.add(s);
    }
  }

  const enriched = readOrphanEnriched(ROOT);
  if (Array.isArray(enriched)) {
    for (const o of enriched) {
      if (o?.slug && isValidJobSlug(o.slug) && !knownSet.has(o.slug)) unknown.add(o.slug);
    }
  }

  if (unknown.size === 0) return reconciled;

  // Sorted known slugs for binary-search prefix matching
  const sorted = [...knownSet].sort();

  let matched = 0;
  for (const orphan of unknown) {
    if (orphan.length < MIN_PREFIX) continue;

    // Binary search: find where orphan would be inserted
    let lo = 0, hi = sorted.length - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; sorted[m] < orphan ? lo = m + 1 : hi = m - 1; }

    let best = null, bestLen = 0;
    // Check neighbours around insertion point
    for (let i = Math.max(0, lo - 1); i < Math.min(sorted.length, lo + 20); i++) {
      const known = sorted[i];
      // Longest common prefix
      let lcp = 0;
      const max = Math.min(orphan.length, known.length);
      while (lcp < max && orphan[lcp] === known[lcp]) lcp++;
      if (lcp >= MIN_PREFIX && lcp > bestLen) { bestLen = lcp; best = known; }
    }

    if (best) {
      matched++;
      // Reuse the matched parent slug's own resolved board section rather
      // than assuming TI — the fuzzy match is a truncated/renamed variant of
      // `best`, so it lives under the same canton section.
      const bestEntry = knownSlugs.get(best);
      reconciled.set(orphan, { locales: reuseLocalePathsForSlug(bestEntry, orphan) });
    }
  }

  if (matched > 0) {
    console.log(`  🔗 Fuzzy reconciled: ${matched} of ${unknown.size} unknown orphan slugs`);
  }
  return reconciled;
}

// ══════════════════════════════════════════════════════════
// Main
// ══════════════════════════════════════════════════════════

/**
 * Merge the mined sources in order. 'Active jobs' must come first: it fills the
 * held-only slug set the registry and git sources are filtered against.
 *
 * @param {{ name: string, fn?: () => Map<string, { locales: Record<string, string> }>, stream?: (onSlugPath: (slug: string, locale: string, value: string) => void) => Promise<number> }[]} sources
 */
async function mergeMinedSources(sources) {
  const allSlugs = new Map(); // slug → { locales: { it?, en?, de?, fr? } }
  // Track slugs seen from any non-git source — used for size-cap pruning below.
  const nonGitSourceSlugs = new Set();
  // Track slugs from high-value primary sources (active/expired jobs, slug registry,
  // orphan data). Used for tier-2 size-cap pruning: compat-path-only echoes that
  // don't appear in any primary source are the safest entries to drop when the
  // tracking file grows toward GitHub's 100 MiB limit.
  const highValueSlugs = new Set();
  const HIGH_VALUE_SOURCES = new Set(['Active jobs', 'Expired jobs', 'Slug registry', 'Orphan data']);

  let heldSlugsSkipped = 0;
  const incompleteSources = new Set();
  for (const { name, fn, stream } of sources) {
    if (stream) {
      let streamedPaths = 0;
      let streamedSlugs = 0;
      const pathCount = await stream((slug, locale, value) => {
        if (isHeldOnlySlugForSource(name, slug)) {
          heldSlugsSkipped++;
          return;
        }
        nonGitSourceSlugs.add(slug);
        if (!allSlugs.has(slug)) allSlugs.set(slug, { locales: {} });
        const entry = allSlugs.get(slug);
        let sourceMask = entry[COMPAT_SOURCE_LOCALE_MASK];
        if (!Object.hasOwn(entry, COMPAT_SOURCE_LOCALE_MASK)) {
          let mask = 0;
          for (const localeName of Object.keys(LOCALE_MASK)) {
            if (!entry.locales[localeName]) mask |= LOCALE_MASK[localeName];
          }
          sourceMask = mask;
        }
        if (!(sourceMask & 16)) {
          streamedSlugs++;
          sourceMask |= 16;
        }
        if (!Object.hasOwn(entry, COMPAT_SOURCE_LOCALE_MASK)) {
          // The main loop deletes this mask; strict mode throws if it is non-configurable (run 44535238046).
          Object.defineProperty(entry, COMPAT_SOURCE_LOCALE_MASK, { value: sourceMask, writable: true, configurable: true });
        } else entry[COMPAT_SOURCE_LOCALE_MASK] = sourceMask;
        // Preserve old precedence: earlier sources win, while the last compat
        // path for a locale wins among paths from this source.
        if (sourceMask & LOCALE_MASK[locale]) {
          entry.locales[locale] = value;
        }
        streamedPaths++;
      });
      console.log(`  📦 ${name}: ${streamedSlugs} slugs (${streamedPaths} streamed paths; ${pathCount} valid paths)`);
      continue;
    }

    const mined = await fn();
    const isGit = name === 'Git history (removed slugs)';
    const isHighValue = HIGH_VALUE_SOURCES.has(name);
    if (mined.miningIncomplete) incompleteSources.add(name);
    console.log(`  📦 ${name}: ${mined.size} slugs`);
    for (const [slug, data] of mined) {
      if (isHeldOnlySlugForSource(name, slug)) {
        heldSlugsSkipped++;
        continue;
      }
      if (!isGit) nonGitSourceSlugs.add(slug);
      if (isHighValue) highValueSlugs.add(slug);
      if (!allSlugs.has(slug)) {
        allSlugs.set(slug, { locales: {} });
      }
      const entry = allSlugs.get(slug);
      for (const [l, p] of Object.entries(data.locales)) {
        if (p && !entry.locales[l]) entry.locales[l] = p;
      }
    }
  }
  return { allSlugs, nonGitSourceSlugs, highValueSlugs, heldSlugsSkipped, incompleteSources };
}

async function main() {
  console.log('⛏️  Mining all job slugs from local data sources...\n');

  // Mine all sources
  const sources = [
    { name: 'Active jobs', fn: mineActiveJobs },
    { name: 'Expired jobs', fn: mineExpiredJobs },
    { name: 'Slug registry', fn: mineSlugRegistry },
    { name: 'Orphan data', fn: mineOrphanData },
    { name: 'Compat paths', stream: mineCompatPaths },
    { name: 'Git history (removed slugs)', fn: mineGitRemovedSlugs },
  ];

  const { allSlugs, nonGitSourceSlugs, highValueSlugs, heldSlugsSkipped, incompleteSources } = await mergeMinedSources(sources);

  if (heldOnlySlugs.size > 0) {
    console.log(`  ⏸️  ${heldOnlySlugs.size} slug(s) of jobs held out of publication for translation — not registered (${heldSlugsSkipped} skipped from registry/git sources)`);
  }
  console.log(`\n  📊 Total unique slugs mined: ${allSlugs.size}`);

  // Fuzzy reconciliation: recover truncated/changed orphan slugs
  const fuzzyRecovered = fuzzyReconcileOrphans(allSlugs);
  for (const [slug, data] of fuzzyRecovered) {
    if (!allSlugs.has(slug)) {
      allSlugs.set(slug, data);
    }
    nonGitSourceSlugs.add(slug); // fuzzy-matched orphans are GSC-indexed — keep
    highValueSlugs.add(slug);   // fuzzy-matched = GSC-indexed, treat as high value
  }
  if (fuzzyRecovered.size > 0) {
    console.log(`  📊 After fuzzy reconciliation: ${allSlugs.size}`);
  }

  // Load current tracking
  const tracking = readAllKnownJobSlugs(ROOT);
  const initialCount = Object.keys(tracking).length;

  // Update tracking: add missing slugs, fill missing locales
  let added = 0;
  let patched = 0;
  let reservedHubsSkipped = 0;

  // Sector + city hub slugs are owned by jobSectorPagesPlugin / cityJobsHubPlugin.
  // Registering them in the job tracker would let jobsSeoPagesPlugin emit a
  // soft-landing that overwrites the legitimate hub HTML.
  const RESERVED_HUB_SLUGS = new Set([
    'infermieri', 'nurses', 'pflegepersonal', 'infirmiers',
    'case-anziani', 'elderly-care', 'altenpflege', 'maisons-retraite',
    'educatori', 'educators', 'erzieher', 'educateurs',
    'ingegneri', 'engineers', 'ingenieure', 'ingenieurs',
    'autisti', 'drivers', 'fahrer', 'chauffeurs',
    'sviluppatori', 'developers', 'entwickler', 'developpeurs',
    'ristorazione', 'restaurants', 'gastronomie', 'restauration',
    'operatori-socio-sanitari', 'healthcare-assistants', 'pflegeassistenten', 'aides-soignants',
    'logistica', 'logistics', 'logistik', 'logistique',
    'apprendistato', 'apprenticeships', 'lehrstellen', 'apprentissages',
    'lugano', 'mendrisio', 'bellinzona', 'locarno', 'chiasso',
  ]);

  for (const [slug, data] of allSlugs) {
    delete data[COMPAT_SOURCE_LOCALE_MASK];
    if (RESERVED_HUB_SLUGS.has(slug)) {
      reservedHubsSkipped++;
      continue;
    }
    // Ensure slug has all 4 locale paths. By this point every mining source
    // has already tried to resolve the real canton section (see sources
    // above) — a locale still missing here means NO source had canton
    // context for it, so this last-resort fill defaults to the legacy TI
    // board (same default buildLocalePathsForCanton/resolveCantonSection
    // apply for an unresolvable canton).
    const localePaths = { ...data.locales };
    for (const l of ['it', 'en', 'de', 'fr']) {
      if (!localePaths[l]) localePaths[l] = buildLocalePathsForCanton('TI', slug)[l];
    }

    if (!tracking[slug]) {
      tracking[slug] = nonGitSourceSlugs.has(slug)
        ? localePaths
        : { ...localePaths, _gitOnly: true };
      added++;
    } else {
      // Patch missing locales in existing entry
      let didPatch = false;
      for (const l of ['it', 'en', 'de', 'fr']) {
        if (!tracking[slug][l]) {
          tracking[slug][l] = localePaths[l];
          didPatch = true;
        }
      }
      if (didPatch) patched++;
      // Upgrade: slug previously marked git-only but now visible from a non-git source.
      if (tracking[slug]._gitOnly && nonGitSourceSlugs.has(slug)) {
        delete tracking[slug]._gitOnly;
      }
    }
  }

  // allSlugs/nonGitSourceSlugs are not read past this loop: release them
  // before the ~7M-path compat store is loaded (OOM at the 4 GB default
  // heap in deploy run 44489201411).
  const allSlugsSize = allSlugs.size;
  allSlugs.clear();
  nonGitSourceSlugs.clear();

  console.log(`\n  Tracking: ${added} new, ${patched} patched (${initialCount} → ${Object.keys(tracking).length})`);
  if (reservedHubsSkipped > 0) {
    console.log(`  🛡️  Skipped ${reservedHubsSkipped} reserved hub slug(s) (would clobber sector/city hub HTML)`);
  }

  // Prepare the compat union in deterministic shard order. Each shard is
  // merged independently; no global path array/Set is built beside tracking.
  const compatFile = dataPath('seo-404-compat'); // sharded dir (issue #2988)
  const preparedCompat = await prepareCompatPathsForTracking(tracking, {
    rootDir: ROOT,
    dryRun: DRY_RUN,
    lastUpdated: new Date().toISOString().split('T')[0],
  });
  const compatAdded = preparedCompat.compatAdded;
  if (preparedCompat.changed) {
    console.warn(
      `⚠️ Repaired stale seo-404-compat manifest count ${preparedCompat.previousManifestTotalPaths} → `
        + `${preparedCompat.previousTotalPaths} from validated shards`,
    );
  }
  console.log(
    `  Compat: ${compatAdded} new paths `
      + `(${preparedCompat.previousTotalPaths} → ${preparedCompat.totalPaths})`,
  );

  // Write outputs only after the streamed merge has validated every source
  // shard and the shared truncation floor has passed. Stage cleanup also runs
  // if the registry writer fails before compat shards are committed.
  try {
    if (!DRY_RUN) {
      assertCompatFloor(preparedCompat.previousTotalPaths, preparedCompat.totalPaths, { label: compatFile });
      // Size guard: GitHub rejects files ≥ 100 MiB (~104 MB). Two-tier prune.
      // All consumers use JSON.parse() so compact JSON (no indent) is fine.
      //
      // Tier 1 — remove `_gitOnly` entries (removed slugs from git history, lowest
      //   signal: not present in any live data source). These are marked at first-add
      //   time and are the first to drop when the file grows.
      // Tier 2 — if tier 1 alone is insufficient (e.g. 0 _gitOnly entries remain after
      //   previous runs already pruned them), remove entries NOT seen from any high-value
      //   primary source in *this run* (active/expired jobs, slug registry, orphan data,
      //   fuzzy-matched orphans). These are "compat-path echoes" — slugs that were mined
      //   FROM the compat file itself and never (re)appeared in primary data. Pruning
      //   them from tracking drops their soft-landing pages but their compat-paths remain,
      //   so 404 compat redirects are preserved until prune-404-compat-paths.ts cleans up.
      // The registry is sharded (#4248), so GitHub's ~100 MiB limit applies to
      // each `data/all-known-job-slugs/part-NN.json`, not to the whole registry.
      // The invariant this guard enforces is unchanged — "no blob may approach
      // 100 MiB" — but the budget it translates to is now per-shard × shard count
      // instead of one file. The two-tier prune below is DESTRUCTIVE (it drops
      // historical slugs from an accumulator nothing can rebuild), so it must fire
      // only when a shard would genuinely be unpushable: with the monolith it was
      // firing on every run at 116 MB, silently deleting slugs to buy headroom the
      // split now provides structurally.
      const SIZE_CAP = 95 * 1024 * 1024 * KNOWN_SLUGS_SHARD_COUNT; // 95 MiB per shard
      let serializedLength = measureSerializedJsonObjectLength(tracking);
      if (serializedLength > SIZE_CAP && incompleteSources.size > 0) {
        console.warn(
          `  ⚠️  Skipping destructive size pruning because mining was incomplete: ${[...incompleteSources].join(', ')}`,
        );
      } else if (serializedLength > SIZE_CAP) {
        const preMB = (serializedLength / 1e6).toFixed(1);

        // Tier 1: prune git-history-only entries
        let pruned1 = 0;
        for (const slug of Object.keys(tracking)) {
          if (tracking[slug]?._gitOnly === true) {
            delete tracking[slug];
            pruned1++;
          }
        }
        if (pruned1 > 0) serializedLength = measureSerializedJsonObjectLength(tracking);
        console.log(`\n  ✂️  Size cap tier 1: pruned ${pruned1} git-history-only entries (${preMB} MB → ${(serializedLength / 1e6).toFixed(1)} MB)`);

        // Tier 2: if still over cap, prune compat-path-only echoes
        if (serializedLength > SIZE_CAP) {
          let pruned2 = 0;
          for (const slug of Object.keys(tracking)) {
            if (!highValueSlugs.has(slug)) {
              delete tracking[slug];
              pruned2++;
            }
          }
          serializedLength = measureSerializedJsonObjectLength(tracking);
          console.log(`  ✂️  Size cap tier 2: pruned ${pruned2} compat-path-only entries (→ ${(serializedLength / 1e6).toFixed(1)} MB)`);
          if (serializedLength > SIZE_CAP) {
            console.warn(`  ⚠️  Still over ${(SIZE_CAP / 1e6).toFixed(0)} MB after two-tier prune — high-value sources are the growth driver`);
          }
        }
      }
      writeAllKnownJobSlugs(tracking, ROOT);
      preparedCompat.commit(new Date().toISOString().split('T')[0]);
      console.log('\n  ✅ Files written');
    } else {
      console.log('\n  🔍 Dry run — no files written');
    }
  } finally {
    preparedCompat.cleanup();
  }

  // Summary
  console.log('\n' + '═'.repeat(50));
  console.log('⛏️  Mining Summary');
  console.log('═'.repeat(50));
  console.log(`  Unique slugs mined:    ${allSlugsSize}`);
  console.log(`  Tracking entries:      ${Object.keys(tracking).length}`);
  console.log(`  New tracking entries:  ${added}`);
  console.log(`  Patched entries:       ${patched}`);
  console.log(`  Compat paths:          ${preparedCompat.totalPaths}`);
  console.log(`  New compat paths:      ${compatAdded}`);
  console.log(`  Total URLs covered:    ${Object.keys(tracking).length * 4} (${Object.keys(tracking).length} × 4 locales)`);

  const changed = added > 0 || patched > 0 || compatAdded > 0;
  if (changed) {
    console.log('\n🚀 MINING_CHANGED=true — rebuild recommended');
  }

  return changed;
}

// #4593: guard so the module is safely importable for unit testing (e.g.
// `tests/mine-all-job-slugs.test.ts`) without executing the real,
// data-mutating pipeline as a side effect of import — established
// convention, see `scripts/assemble-jobs-dataset.mjs`'s CLI entry point.
if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => {
    console.error(err?.stack || err?.message || String(err));
    process.exitCode = 1;
  });
}

export {
  buildLocalePathsForCanton,
  buildLocalePathsForJob,
  fillMissingLocalePaths,
  isHeldOnlySlugForSource,
  mergeMinedSources,
  mineActiveJobs,
  mineGitRemovedSlugs,
  mineOrphanData,
  mineSlugRegistry,
};
