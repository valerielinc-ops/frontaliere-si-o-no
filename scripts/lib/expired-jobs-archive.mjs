/**
 * Per-crawler expired-jobs archival.
 *
 * Dedicated crawlers refetch the upstream ATS each run and overwrite their
 * `data/jobs/by-crawler/<key>.json` slice with the current vacancies. When a
 * job disappears from upstream (vacancy filled, listing removed) it is
 * dropped from the slice silently — `mergePreserveLocaleData` iterates only
 * the fresh batch, so any prior entry not present in the new fetch is gone.
 *
 * Without archival, indexed-by-Google detail URLs (and their previousSlug
 * bridges) 404 on the next deploy instead of rendering JobExpiredView. This
 * module captures those drops into `data/jobs/expired/by-crawler/<key>.json`
 * so the build plugin can emit the soft-landing page.
 *
 * Shape of an expired entry mirrors `cleanup-jobs.mjs:buildExpiredEntry`
 * so both code paths produce the same on-disk format.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from './atomic-write-json.mjs';
import { compareExpiredAt } from './compare-expired-at.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import {
  addPreviousSlugForLocale,
  appendSlugDisambiguator,
  DEFAULT_PREV_SLUG_CAP,
  decodeUnicodeEscapeLeaks,
  getPreviousSlugsForLocale,
  isLegacyRouteCapRefusal,
  LOCALES,
  promotePreviousSlugToLegacy,
} from './dedicated-crawler-common.mjs';
import {
  addPreviousSlugRoutesKeepAll,
  addPreviousSlugToLegacyKeepAll,
  replaceSlugRouteEverywhere,
} from './slug-history-journal.mjs';
import {
  archiveRecordNamesPosting,
  archiveRecordSourceIdentities,
  buildStableJobIdentity,
  declaredSourcePostingIdentities,
  mcdoExactPostingIdentity,
  stablePostingIdentities,
} from './job-identity.mjs';
import { isHeldFromPublication } from './translation-publication-hold.mjs';
import { hasExactMedimeoHeldPublicationRoutes } from './medimeo-workplace-hold.mjs';
import { assertByteSizeCeiling } from './assert-file-size-ceiling.mjs';
import { readExpiredSliceRows, readExpiredSliceShards, writeExpiredSliceRows } from './expired-slice-store.mjs';
import {
  activeJobEmittedRouteSlugsForLocale,
} from './active-job-route-slug.mjs';
import {
  moveExpiredRouteCanton,
  resolveExpiredRouteCanton,
  setExpiredRouteCanton,
} from './expired-route-canton.mjs';
import {
  EXPIRED_ROUTE_OWNER_FIELDS,
  explicitExpiredRouteOwnersFor,
  jobDetailRouteClaimsOverlap,
  jobDetailOwnershipPathsFor,
  jobDetailOwnershipRouteClaimsFor,
  preserveActiveRouteOwnersInExpiredEntry,
} from './published-slug-stability.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_EXPIRED_SLICES_DIR = path.join(ROOT, 'data', 'jobs', 'expired', 'by-crawler');
const UNRESOLVED_ROUTE_OWNERSHIP_CODE = 'UNRESOLVED_ROUTE_OWNERSHIP';
const DISTINCT_ROUTE_OWNERSHIP_CODE = 'DISTINCT_ROUTE_OWNERSHIP';

function isRouteOwnershipMergeRefusal(error) {
  return error?.code === UNRESOLVED_ROUTE_OWNERSHIP_CODE
    || error?.code === DISTINCT_ROUTE_OWNERSHIP_CODE;
}

/** True only when two route owners cannot share one archive record. */
export function isDistinctRouteOwnershipRefusal(error) {
  return error?.code === DISTINCT_ROUTE_OWNERSHIP_CODE;
}

/** True only when the route record has no safe canton owner. */
export function isUnresolvedRouteOwnershipRefusal(error) {
  return error?.code === UNRESOLVED_ROUTE_OWNERSHIP_CODE;
}

/**
 * Build an expired-job archive entry from a job object. Preserves the fields
 * the build plugin needs to render an enriched JobExpiredView under any
 * locale prefix (slugByLocale, descriptionByLocale, previousSlugs, salary +
 * address). Keeps its shape aligned with `scripts/cleanup-jobs.mjs:buildExpiredEntry`.
 *
 * @param {object} job
 * @returns {object} expired entry
 */
export function buildExpiredEntry(job) {
  const routeOwnerEvidence = explicitExpiredRouteOwnersFor(job);
  if (routeOwnerEvidence.invalid.length > 0) {
    const error = new Error('buildExpiredEntry: malformed route-owner evidence cannot be archived');
    error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
    throw error;
  }
  const sourceIdentity = job?.sourceIdentity || (job?.url ? buildStableJobIdentity(job) : '');
  const entry = {
    id: job?.id || job?.externalId || job?.jobId || undefined,
    slug: job.slug,
    title: job.title || '',
    titleByLocale: { ...(job.titleByLocale || {}) },
    company: job.company || '',
    companyKey: job.companyKey || '',
    location: job.location || '',
    canton: job.canton || undefined,
    addressLocality: job.addressLocality || '',
    descriptionByLocale: job.descriptionByLocale || {},
    slugByLocale: job.slugByLocale || {},
    sector: job.sector || '',
    expiredAt: new Date().toISOString(),
    previousSlugs:
      Array.isArray(job.previousSlugs) && job.previousSlugs.length > 0
        ? [...job.previousSlugs]
        : undefined,
    previousSlugsByLocale:
      job.previousSlugsByLocale &&
      typeof job.previousSlugsByLocale === 'object' &&
      Object.keys(job.previousSlugsByLocale).length > 0
        ? JSON.parse(JSON.stringify(job.previousSlugsByLocale))
        : undefined,
    previousSlugCantonByLocale:
      job.previousSlugCantonByLocale &&
      typeof job.previousSlugCantonByLocale === 'object' &&
      Object.keys(job.previousSlugCantonByLocale).length > 0
        ? JSON.parse(JSON.stringify(job.previousSlugCantonByLocale))
        : undefined,
    routeOwners: routeOwnerEvidence.owners.length > 0
      ? JSON.parse(JSON.stringify(routeOwnerEvidence.owners))
      : undefined,
    postalCode: job.postalCode || '',
    streetAddress: job.streetAddress || '',
    salaryMin: job.salaryMin || null,
    salaryMax: job.salaryMax || null,
    salaryCurrency: job.salaryCurrency || 'CHF',
    salaryPeriod: job.salaryPeriod || 'YEAR',
    dedupArchive: job.dedupArchive === true ? true : undefined,
    sourceIdentity: sourceIdentity || undefined,
    firstSeenAt: job.firstSeenAt || undefined,
    sourceIdentityHistory:
      Array.isArray(job.sourceIdentityHistory) && job.sourceIdentityHistory.length > 0
        ? JSON.parse(JSON.stringify(job.sourceIdentityHistory))
        : undefined,
  };
  normalizeExpiredEntryTitles(entry);
  if (!entry.postalCode) delete entry.postalCode;
  if (!entry.streetAddress) delete entry.streetAddress;
  if (!entry.salaryMin) delete entry.salaryMin;
  if (!entry.salaryMax) delete entry.salaryMax;
  if (!entry.canton) delete entry.canton;
  if (!entry.id) delete entry.id;
  if (entry.dedupArchive !== true) delete entry.dedupArchive;
  if (!entry.sourceIdentity) delete entry.sourceIdentity;
  if (!entry.firstSeenAt) delete entry.firstSeenAt;
  if (!entry.sourceIdentityHistory) delete entry.sourceIdentityHistory;
  if (!entry.routeOwners) delete entry.routeOwners;
  return entry;
}

/** An `expiredAt` that `Date.parse` can actually order. */
export function isParsableExpiredAt(value) {
  return typeof value === 'string' && value !== '' && Number.isFinite(Date.parse(value));
}

/**
 * Repair title fields that were persisted with a literal JSON unicode escape.
 *
 * Refline's old title extractor could read an escaped `<h1>` from JSON-LD and
 * write values such as `Interpr\\u00e8te` into a job. Active crawler hardening
 * already repairs this class, but expired entries do not get crawled again, so
 * the archive writers need the same last-resort boundary. Descriptions are
 * deliberately excluded: unlike titles, they may legitimately quote escape
 * syntax in developer-facing job text.
 *
 * @param {object} entry
 * @returns {boolean} whether a title field changed
 */
export function normalizeExpiredEntryTitles(entry) {
  if (!entry || typeof entry !== 'object') return false;
  let changed = false;
  const decode = (value) => {
    if (typeof value !== 'string') return value;
    const decoded = decodeUnicodeEscapeLeaks(value);
    if (decoded !== value) changed = true;
    return decoded;
  };

  if (typeof entry.title === 'string') entry.title = decode(entry.title);
  if (entry.titleByLocale && typeof entry.titleByLocale === 'object' && !Array.isArray(entry.titleByLocale)) {
    for (const [locale, value] of Object.entries(entry.titleByLocale)) {
      entry.titleByLocale[locale] = decode(value);
    }
  }
  return changed;
}

const DETERMINISTIC_EXPIRED_AT_EPOCH = Date.parse('2025-01-01T00:00:00.000Z');
const DETERMINISTIC_EXPIRED_AT_SPAN = 365 * 24 * 60 * 60 * 1000;

/**
 * Derive a repeatable fallback timestamp for a legacy entry with no usable
 * expiry date. Stable identity fields are preferred; the hash only spreads
 * otherwise indistinguishable records across one fixed historical year.
 */
export function deterministicExpiredAt(entry = {}) {
  const identity = [entry.id, entry.url, entry.slug, entry.firstSeenAt]
    .find((value) => value != null && String(value).trim() !== '');
  const seed = identity != null
    ? String(identity)
    : JSON.stringify({
        companyKey: entry.companyKey || '',
        title: entry.title || '',
        location: entry.location || '',
      });
  const hash = createHash('sha1').update(seed).digest('hex').slice(0, 12);
  const offset = Number.parseInt(hash, 16) % DETERMINISTIC_EXPIRED_AT_SPAN;
  return new Date(DETERMINISTIC_EXPIRED_AT_EPOCH + offset).toISOString();
}

/**
 * Give every entry read back from disk an `expiredAt` the downstream sort can
 * order and clean title fields before it reaches one of the two
 * `slice(0, EXPIRED_JOBS_CAP)` cuts (`assemble-jobs-dataset.mjs`,
 * `cleanup-jobs.mjs`).
 *
 * `buildExpiredEntry` always stamps a fresh ISO timestamp, so an unparseable
 * value can only arrive from an archive already on disk (hand-edit, legacy
 * format, truncated write). `compareExpiredAt` sends such a value to the tail
 * BY CONSTRUCTION — the safe direction for a comparator, but the archive is
 * then cut at 5000, so an entry that sat inside the cap in the input gets
 * pushed out of it and the soft landing for a still-indexed URL 404s. The
 * comparator is not the defect: the defect is that the value reaches it at
 * all, so it is repaired at the ingress instead.
 *
 * The repair stamps a deterministic timestamp derived from the entry identity
 * (or an explicitly supplied `now` for a controlled backfill). That keeps the
 * relative order stable when a deploy pipeline reads the same legacy input
 * again, including when the entry sits near the aggregate cap.
 *
 * Mutates in place — every caller hands over entries it just parsed from JSON.
 *
 * @param {object[]} entries
 * @param {object} [opts]
 * @param {string} [opts.now] - Explicit timestamp for a controlled backfill;
 *   production callers use the deterministic identity-derived fallback.
 * @param {string} [opts.source] - Label for the log line
 * @returns {number} repaired count
 */
export function normalizeExpiredAtEntries(entries, opts = {}) {
  if (!Array.isArray(entries)) return 0;
  const explicitNow = isParsableExpiredAt(opts.now) ? opts.now : '';
  const source = opts.source || 'expired-archive-normalize';
  let repaired = 0;
  const stamped = new Set();
  let timestampRepairs = 0;
  let titleRepairs = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const titlesChanged = normalizeExpiredEntryTitles(entry);
    if (titlesChanged) titleRepairs += 1;
    const routeOwnerEvidence = explicitExpiredRouteOwnersFor(entry);
    if (routeOwnerEvidence.invalid.length > 0) {
      const error = new Error(`${source}: malformed route-owner evidence for ${entry.slug || '<unknown>'}`);
      error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
      throw error;
    }
    const currentRouteOwners = JSON.stringify(entry.routeOwners || []);
    const canonicalRouteOwners = JSON.stringify(routeOwnerEvidence.owners);
    const legacyRouteOwnerFields = EXPIRED_ROUTE_OWNER_FIELDS.some((field) => Object.hasOwn(entry, field));
    let routeOwnersChanged = false;
    if (canonicalRouteOwners !== currentRouteOwners || legacyRouteOwnerFields) {
      if (routeOwnerEvidence.owners.length > 0) entry.routeOwners = routeOwnerEvidence.owners;
      else delete entry.routeOwners;
      for (const field of EXPIRED_ROUTE_OWNER_FIELDS) delete entry[field];
      routeOwnersChanged = true;
    }
    let changed = titlesChanged || routeOwnersChanged;
    if (!isParsableExpiredAt(entry.expiredAt)) {
      entry.expiredAt = explicitNow || deterministicExpiredAt(entry);
      stamped.add(entry.expiredAt);
      timestampRepairs += 1;
      changed = true;
    }
    if (changed) repaired += 1;
  }
  if (timestampRepairs > 0) {
    console.log(`  🩹 ${source}: ${timestampRepairs} expired entries had no parsable expiredAt → stamped ${[...stamped].join(', ')}`);
  }
  if (titleRepairs > 0) {
    console.log(`  🩹 ${source}: ${titleRepairs} expired entries had literal unicode escapes in title fields → decoded`);
  }
  return repaired;
}

function hasExplicitlyDifferentSourceIdentity(expiredJob, activeJob) {
  const expiredIdentities = archiveRecordSourceIdentities(expiredJob);
  const activeIdentities = stablePostingIdentities(activeJob);
  if (expiredIdentities.size === 0 || activeIdentities.size === 0) return false;
  return ![...expiredIdentities].some((identity) => activeIdentities.has(identity));
}

function explicitArchiveSourceIdentities(record = {}) {
  return archiveRecordSourceIdentities(record);
}

function collisionRouteSuffix(entry, route, attempt) {
  const identities = [...archiveRecordSourceIdentities(entry)].sort();
  const source = identities[0] || String(entry.sourceIdentity || '').trim();
  return createHash('sha1')
    .update(`expired-route-owner\0${source}\0${route}\0${attempt}`)
    .digest('hex')
    .slice(0, 8);
}

/** Upper bound for the alias search; far above any real chain, it only stops a runaway loop. */
const MAX_COLLISION_ATTEMPTS = 10_000;

/**
 * Count how many records (active or expired) hold each locale-qualified route.
 * A count, not a set: an alias can legitimately be held by more than one record
 * (histories are transferred between records), and "is it MINE alone?" needs to
 * tell those apart.
 */
function addRouteHolders(holders, keys) {
  for (const key of keys) holders.set(key, (holders.get(key) || 0) + 1);
}

/**
 * Pick the alias a colliding record should move `route` to, in `locale`.
 *
 * Deterministic: the candidates are `collisionRouteSuffix(entry, route, 0, 1, 2…)`.
 * The first one NO OTHER record holds wins. A candidate the record already owns
 * is reused, not skipped: that is what makes the repair idempotent. The old loop
 * treated the record's own alias as "reserved", discarded it and coined the next
 * attempt, so every time the route re-entered the record (a fresh payload, a
 * history merge) it got one more alias — 197 aliases of one stem inside a single
 * Denner record, 73% of the expired sitemap slugs ending in 8 hex digits.
 *
 * @returns {{ replacement: string, key: string, reused: boolean }}
 */
function chooseCollisionReplacement(entry, route, locale, routePath, routeHolders, ownKeys, activeRouteOwners = null) {
  const normalizedRoutePath = String(routePath ?? '').replace(/\/+$/g, '');
  if (!normalizedRoutePath.startsWith('/') || !normalizedRoutePath.endsWith(`/${route}`)) {
    const error = new Error(`expired route collision has no exact path proof for ${locale}:${route}`);
    error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
    throw error;
  }
  for (let attempt = 0; attempt < MAX_COLLISION_ATTEMPTS; attempt += 1) {
    const replacement = appendSlugDisambiguator(route, collisionRouteSuffix(entry, route, attempt));
    const key = `${normalizedRoutePath.slice(0, -route.length)}${replacement}`;
    const own = ownKeys.has(key);
    const activeHolders = activeRouteOwners?.get(key)?.length || 0;
    const expiredHolders = routeHolders.get(key) || 0;
    const heldByOthers = activeHolders + expiredHolders - (own ? 1 : 0) > 0;
    if (heldByOthers) continue;
    return { replacement, key, reused: own };
  }
  throw new Error(`expired route collision repair found no free alias for ${locale}:${route} after ${MAX_COLLISION_ATTEMPTS} attempts`);
}

/** After a record was repaired, bring the holder counts in line with the routes it serves now. */
function syncRouteHolders(holders, before, after) {
  if (before === after) return;
  for (const key of before) {
    if (after.has(key)) continue;
    const count = holders.get(key) || 0;
    if (count <= 1) holders.delete(key);
    else holders.set(key, count - 1);
  }
  for (const key of after) if (!before.has(key)) holders.set(key, (holders.get(key) || 0) + 1);
}

/**
 * One repair can expose another: moving a flat previous slug out of one locale
 * copies it into the others, where it may collide too. Re-check the record until
 * it is clean (bounded), so a single call leaves a fixed point and a second call
 * has nothing left to do.
 */
const MAX_REPAIR_ROUNDS = 8;

/**
 * Build the immutable active-route owner index used while repairing expired
 * records. A full assembly applies the same active population to every archive
 * slice, so callers can build this once and share it across those repairs.
 *
 * @param {object[]} activeJobs
 * @returns {Map<string, object[]>}
 */
export function createActiveRouteOwnersIndex(activeJobs) {
  const activeRouteOwners = new Map();
  if (!Array.isArray(activeJobs)) return activeRouteOwners;

  for (const activeJob of activeJobs) {
    for (const routeKey of localeRouteKeys(activeJob, { expired: false })) {
      const owners = activeRouteOwners.get(routeKey) || [];
      if (!owners.includes(activeJob)) owners.push(activeJob);
      activeRouteOwners.set(routeKey, owners);
    }
  }

  return activeRouteOwners;
}

/**
 * Keep an expired archive record from claiming a route that belongs to a
 * different active posting.
 *
 * A title/company/location slug is not a posting identity. The active and
 * expired records can therefore legitimately share that derived slug while
 * naming different source URLs. Ghost reconciliation must retain that source
 * identity distinction, but the route index still needs one owner. In that
 * narrow, source-proven case, deterministically move every occurrence of the
 * archived route (current and historical, including locale maps) to a unique
 * archive route. Unknown or identity-less records are left untouched so this
 * repair never guesses which posting owns a route.
 *
 * Mutates `expiredJobs` in place and is idempotent: the alias for `(route, attempt)`
 * is deterministic and a record that already owns it reuses it, so a second pass
 * over the same input changes nothing (`changed === 0`) and never mints another
 * alias, even if the route re-entered the record in between.
 *
 * @param {object[]} expiredJobs
 * @param {object[]} activeJobs
 * @param {{activeRouteOwners?: Map<string, object[]>}} [options]
 * @returns {{ entries: object[], changed: number, repairedRoutes: number, details: string[] }}
 */
export function repairExpiredRoutesAgainstActive(expiredJobs, activeJobs, {
  activeRouteOwners = null,
} = {}) {
  if (!Array.isArray(expiredJobs) || !Array.isArray(activeJobs) || activeJobs.length === 0) {
    return { entries: Array.isArray(expiredJobs) ? expiredJobs : [], changed: 0, repairedRoutes: 0, details: [] };
  }

  const routeOwners = activeRouteOwners instanceof Map
    ? activeRouteOwners
    : createActiveRouteOwnersIndex(activeJobs);

  // Keep only per-slice expired counts here. Active counts stay in the shared
  // index and are read on demand, avoiding a full active-route map clone for
  // every archived crawler slice.
  const routeHolders = new Map();
  const routeKeys = createExpiredRouteKeys();
  for (const expiredJob of expiredJobs) addRouteHolders(routeHolders, routeKeys.of(expiredJob));

  let changed = 0;
  let repairedRoutes = 0;
  const details = [];
  for (const expiredJob of expiredJobs) {
    if (!expiredJob || typeof expiredJob !== 'object') continue;
    const initialKeys = routeKeys.of(expiredJob);
    for (let round = 0; round < MAX_REPAIR_ROUNDS; round += 1) {
      const ownKeys = routeKeys.of(expiredJob);
      const conflictingRouteKeys = [...ownKeys].filter((routeKey) => {
        if (routeKey.startsWith('unresolved:')) return false;
        const owners = routeOwners.get(routeKey);
        if (!owners || owners.length === 0) return false;
        // If any active owner is provably the same posting, ghost reconciliation
        // owns this route and must be allowed to remove/merge it normally.
        if (owners.some((owner) => archiveRecordNamesPosting(expiredJob, owner))) return false;
        // A collision is repairable only when every active owner is explicitly
        // different. Ambiguous source evidence must not trigger a rewrite.
        return owners.every((owner) => hasExplicitlyDifferentSourceIdentity(expiredJob, owner));
      });
      if (conflictingRouteKeys.length === 0) break;

      let progressed = false;
      for (const routeKey of conflictingRouteKeys) {
        if (routeKey.startsWith('unresolved:')) {
          const error = new Error(`expired route repair refused unresolved ownership ${routeKey}`);
          error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
          throw error;
        }
        const locale = localeFromRouteKey(routeKey);
        const route = rawRouteFromLocaleKey(routeKey);
        const { replacement } = chooseCollisionReplacement(
          expiredJob, route, locale, routeKey, routeHolders, ownKeys, routeOwners,
        );

        routeKeys.clear();
        if (!replaceSlugRouteEverywhere(expiredJob, route, replacement, {
          source: 'expired-jobs-archive.repairExpiredRoutesAgainstActive',
          reason: 'route collides with a distinct active posting',
          locale,
          path: routeKey,
          cap: DEFAULT_PREV_SLUG_CAP,
        })) continue;
        moveExpiredRouteCanton(expiredJob, locale, route, replacement, { path: routeKey });
        progressed = true;
        changed += 1;
        repairedRoutes += 1;
        if (details.length < 20) {
          const replacementPath = jobDetailOwnershipPathsFor(locale, replacement, expiredJob, { expired: true })
            ?.paths[0] || `unresolved:${JSON.stringify([locale, replacement])}`;
          details.push(`${routeKey} → ${replacementPath}`);
        }
      }
      if (!progressed) break;
    }
    syncRouteHolders(routeHolders, initialKeys, routeKeys.of(expiredJob));
  }

  return { entries: expiredJobs, changed, repairedRoutes, details };
}

function hasExplicitlyDifferentArchiveIdentity(left, right) {
  const leftIdentities = explicitArchiveSourceIdentities(left);
  const rightIdentities = explicitArchiveSourceIdentities(right);
  if (leftIdentities.size === 0 || rightIdentities.size === 0) return false;
  return [...leftIdentities].every((identity) => !rightIdentities.has(identity));
}

function explicitArchiveDeclaredSourceIdentities(record = {}) {
  const sourceIdentityHistory = Array.isArray(record.sourceIdentityHistory)
    ? record.sourceIdentityHistory.map((entry) => ({ sourceIdentity: entry?.sourceIdentity }))
    : [];
  return archiveRecordSourceIdentities({
    sourceIdentity: record.sourceIdentity,
    sourceIdentityHistory,
  });
}

function hasExplicitlyDifferentDeclaredSourceIdentity(left, right) {
  const leftIdentities = explicitArchiveDeclaredSourceIdentities(left);
  const rightIdentities = explicitArchiveDeclaredSourceIdentities(right);
  if (leftIdentities.size === 0 || rightIdentities.size === 0) return false;
  return [...leftIdentities].every((identity) => !rightIdentities.has(identity));
}

function hasExplicitlySharedDeclaredSourceIdentity(left, right) {
  const leftIdentities = explicitArchiveDeclaredSourceIdentities(left);
  const rightIdentities = explicitArchiveDeclaredSourceIdentities(right);
  if (leftIdentities.size === 0 || rightIdentities.size === 0) return false;
  return [...leftIdentities].some((identity) => rightIdentities.has(identity));
}

function hasExplicitlySharedArchiveIdentity(left, right) {
  const leftIdentities = explicitArchiveSourceIdentities(left);
  const rightIdentities = explicitArchiveSourceIdentities(right);
  if (leftIdentities.size === 0 || rightIdentities.size === 0) return false;
  return [...leftIdentities].some((identity) => rightIdentities.has(identity));
}

function localeFromRouteKey(routeKey) {
  const value = String(routeKey);
  if (value.startsWith('unresolved:')) {
    try {
      const parsed = JSON.parse(value.slice('unresolved:'.length));
      return Array.isArray(parsed) && LOCALES.includes(parsed[0]) ? parsed[0] : 'it';
    } catch {
      return 'it';
    }
  }
  const pathLocale = value.match(/^\/(en|de|fr)\//)?.[1];
  if (pathLocale) return pathLocale;
  const separator = value.indexOf(':');
  return separator > 0 ? value.slice(0, separator) : 'it';
}

function rawRouteFromLocaleKey(routeKey) {
  const value = String(routeKey);
  if (value.startsWith('unresolved:')) {
    try {
      const parsed = JSON.parse(value.slice('unresolved:'.length));
      return Array.isArray(parsed) && typeof parsed[1] === 'string' ? parsed[1] : '';
    } catch {
      return '';
    }
  }
  if (value.startsWith('/')) return value.split('/').filter(Boolean).at(-1) || '';
  const separator = value.indexOf(':');
  return separator >= 0 ? value.slice(separator + 1) : value;
}

/**
 * Give a distinct expired posting its own route before route-collapse can
 * mistake it for a same-posting history merge.
 *
 * A current/history slug is derived data, not a posting identity. When two
 * entries in the same company archive have a locale route in common, merging
 * them is safe only when the source identities are not provably different.
 * The identity-less and ambiguous cases remain untouched; a guessed rewrite
 * would be worse than a visible duplicate that a later reconciliation can
 * inspect. A proven distinct older entry keeps all of its route-bearing fields,
 * but the shared raw slug is moved everywhere through the journal primitive so
 * no locale/history mirror retains the old owner.
 *
 * Mutates `entries` in place and is idempotent (same reuse rule as
 * `repairExpiredRoutesAgainstActive`: the deterministic alias a record already
 * owns is reused, never replaced by a new one).
 *
 * @param {object[]} entries
 * @param {{source?: string, repairUnprovenCollisions?: boolean, repairSharedIdentityCollisions?: boolean, repairSharedIdentityCollisionScopes?: Array<{entries: Set<object>, routes: Set<string>}>, sourceIdentityOnly?: boolean}} [options]
 * `repairUnprovenCollisions` is reserved for an ownership reconciliation
 * boundary that has already refused a lossy history merge. It keeps the
 * records separate and repairs only the duplicate route; the default remains
 * fail-closed for ambiguous archive identity in the general writers.
 * `repairSharedIdentityCollisions` is reserved for the same cap-refused
 * boundary when both records declare the same posting. The merge was already
 * attempted and could not preserve the full route union, so one deterministic
 * alias is still required to leave the route uniquely owned without dropping
 * either record.
 * `repairSharedIdentityCollisionScopes` narrows that fallback to the exact
 * cap-refused components from the current pass; each scope carries the entry
 * references and locale-route keys that belong to that component.
 * `sourceIdentityOnly` is for archive ownership reconciliation: raw `id` and
 * `url` fields can differ between crawler slices that carry the same historic
 * alias, so only persisted `sourceIdentity` provenance can preempt that merge.
 * @returns {{entries: object[], changed: number, repairedRoutes: number, details: string[]}}
 */
export function repairExpiredRoutesWithinArchive(entries, options = {}) {
  return repairExpiredRoutesWithinArchiveObserved(entries, options);
}

/**
 * `repairExpiredRoutesWithinArchive` plus a hook for the collapse driver:
 * `beforeFirstMutation` is called once, before the first record this call may
 * mutate, so the caller can still observe the state it is about to change.
 */
function repairExpiredRoutesWithinArchiveObserved(
  entries,
  {
    source = 'expired-jobs-archive.repairExpiredRoutesWithinArchive',
    repairUnprovenCollisions = false,
    repairSharedIdentityCollisions = false,
    repairSharedIdentityCollisionScopes = undefined,
    sourceIdentityOnly = false,
  } = {},
  beforeFirstMutation = null,
  routeKeys = createExpiredRouteKeys(),
) {
  if (!Array.isArray(entries) || entries.length < 2) {
    return {
      entries: Array.isArray(entries) ? entries : [],
      changed: 0,
      repairedRoutes: 0,
      details: [],
    };
  }

  const ordered = [...entries].sort(compareArchiveEntries);
  const owners = new Map();
  const routeHolders = new Map();
  for (const entry of ordered) {
    if (entry && typeof entry === 'object') {
      addRouteHolders(routeHolders, routeKeys.of(entry));
    }
  }
  let changed = 0;
  let repairedRoutes = 0;
  const details = [];
  const isSharedIdentityCollisionInScope = (entry, routeKey) => (
    repairSharedIdentityCollisionScopes == null
      || repairSharedIdentityCollisionScopes.some((scope) => (
        scope?.entries?.has(entry) && scope?.routes?.has(routeKey)
      ))
  );

  for (const entry of ordered) {
    if (!entry || typeof entry !== 'object' || !entry.companyKey) continue;

    // The keys only change when the record is mutated below, so they are
    // recomputed after a mutation attempt and reused otherwise.
    const initialKeys = routeKeys.of(entry);
    let currentKeys = initialKeys;
    let mutationAttempted = false;
    for (let round = 0; round < MAX_REPAIR_ROUNDS; round += 1) {
      if (mutationAttempted) currentKeys = routeKeys.of(entry);
      mutationAttempted = false;
      const ownKeys = currentKeys;
      const conflictingRouteKeys = [];
      for (const routeKey of ownKeys) {
        if (routeKey.startsWith('unresolved:')) continue;
        const ownerKey = `${entry.companyKey}::${routeKey}`;
        const routeOwners = owners.get(ownerKey) || [];
        if (routeOwners.length === 0) continue;
        const explicitlyDifferent = sourceIdentityOnly
          ? hasExplicitlyDifferentDeclaredSourceIdentity
          : hasExplicitlyDifferentArchiveIdentity;
        const hasProvenSharedIdentity = routeOwners.some((owner) => (
          sourceIdentityOnly
            ? hasExplicitlySharedDeclaredSourceIdentity(entry, owner)
            : hasExplicitlySharedArchiveIdentity(entry, owner)
        ));
        if ((repairUnprovenCollisions && !hasProvenSharedIdentity)
          || (repairSharedIdentityCollisions
            && hasProvenSharedIdentity
            && isSharedIdentityCollisionInScope(entry, routeKey))
          || routeOwners.every((owner) => explicitlyDifferent(entry, owner))) {
          conflictingRouteKeys.push(routeKey);
        }
      }
      if (conflictingRouteKeys.length === 0) break;

      let progressed = false;
      for (const routeKey of conflictingRouteKeys) {
        if (routeKey.startsWith('unresolved:')) {
          const error = new Error(`expired route repair refused unresolved ownership ${routeKey}`);
          error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
          throw error;
        }
        const locale = localeFromRouteKey(routeKey);
        const route = rawRouteFromLocaleKey(routeKey);
        const { replacement } = chooseCollisionReplacement(
          entry, route, locale, routeKey, routeHolders, ownKeys,
        );

        mutationAttempted = true;
        if (beforeFirstMutation) {
          const notify = beforeFirstMutation;
          beforeFirstMutation = null;
          notify();
        }
        routeKeys.clear();
        if (!replaceSlugRouteEverywhere(entry, route, replacement, {
          source,
          reason: 'route collides with a distinct expired posting',
          locale,
          path: routeKey,
          cap: DEFAULT_PREV_SLUG_CAP,
        })) continue;
        moveExpiredRouteCanton(entry, locale, route, replacement, { path: routeKey });

        progressed = true;
        changed += 1;
        repairedRoutes += 1;
        if (details.length < 20) {
          const replacementPath = jobDetailOwnershipPathsFor(locale, replacement, entry, { expired: true })
            ?.paths[0] || `unresolved:${JSON.stringify([locale, replacement])}`;
          details.push(`${routeKey} → ${replacementPath}`);
        }
      }
      if (!progressed) break;
    }
    const finalKeys = mutationAttempted ? routeKeys.of(entry) : currentKeys;
    syncRouteHolders(routeHolders, initialKeys, finalKeys);

    for (const routeKey of finalKeys) {
      if (routeKey.startsWith('unresolved:')) continue;
      const ownerKey = `${entry.companyKey}::${routeKey}`;
      const routeOwners = owners.get(ownerKey) || [];
      if (!routeOwners.includes(entry)) routeOwners.push(entry);
      owners.set(ownerKey, routeOwners);
    }
  }

  return { entries, changed, repairedRoutes, details };
}

/**
 * Preserve first-seen metadata when two archive payloads collapse onto one
 * route. Route history can represent multiple legitimate source postings, so
 * a single `sourceIdentity` is not enough after a dedup merge.
 *
 * @returns {boolean} whether the survivor changed
 */
export function mergeSourceIdentityHistory(survivor, removed) {
  if (!survivor || typeof survivor !== 'object' || !removed || typeof removed !== 'object') {
    return false;
  }

  const byIdentity = new Map();
  const add = (identity, firstSeenAt, title) => {
    if (!identity) return;
    const incoming = {
      sourceIdentity: identity,
      ...(firstSeenAt ? { firstSeenAt } : {}),
      ...(title ? { title } : {}),
    };
    const current = byIdentity.get(identity);
    if (!current) {
      byIdentity.set(identity, incoming);
      return;
    }
    const currentTime = Date.parse(current.firstSeenAt || '');
    const incomingTime = Date.parse(incoming.firstSeenAt || '');
    if ((!Number.isFinite(currentTime) && Number.isFinite(incomingTime))
      || (Number.isFinite(currentTime) && Number.isFinite(incomingTime) && incomingTime < currentTime)) {
      byIdentity.set(identity, { ...current, ...incoming });
    }
  };
  const addRecord = (record) => {
    add(record.sourceIdentity, record.firstSeenAt, record.title);
    for (const history of Array.isArray(record.sourceIdentityHistory) ? record.sourceIdentityHistory : []) {
      add(history?.sourceIdentity, history?.firstSeenAt || record.firstSeenAt, history?.title || record.title);
    }
  };
  addRecord(survivor);
  addRecord(removed);

  const history = [...byIdentity.values()].sort((a, b) => (
    a.sourceIdentity < b.sourceIdentity ? -1 : a.sourceIdentity > b.sourceIdentity ? 1 : 0
  ));
  const before = JSON.stringify({
    sourceIdentity: survivor.sourceIdentity,
    firstSeenAt: survivor.firstSeenAt,
    sourceIdentityHistory: survivor.sourceIdentityHistory,
  });

  if (!survivor.sourceIdentity && history[0]) survivor.sourceIdentity = history[0].sourceIdentity;
  if (!survivor.firstSeenAt && history[0]?.firstSeenAt) survivor.firstSeenAt = history[0].firstSeenAt;
  if (history.length > 1) survivor.sourceIdentityHistory = history;
  else delete survivor.sourceIdentityHistory;

  const after = JSON.stringify({
    sourceIdentity: survivor.sourceIdentity,
    firstSeenAt: survivor.firstSeenAt,
    sourceIdentityHistory: survivor.sourceIdentityHistory,
  });
  return before !== after;
}

/**
 * Preserve route evidence when a historical archive payload is merged into a
 * newer record for the same canonical slug. The newer payload remains the
 * content winner, but its locale map/history must not erase routes that were
 * actually served by the older payload. Canton is part of the public route;
 * fill it only when the newer record has no value, never overwrite a newer
 * explicit context. A legacy-route cap refusal is an expected non-merge: the
 * survivor remains untouched so callers can keep the records separate or keep
 * the already-persisted winner. Other transfer failures still propagate.
 *
 * @param {object} [options]
 * @param {(error: Error) => void} [options.onLegacyRouteCapRefusal]
 * @param {(error: Error) => void} [options.onUnresolvedRouteOwnershipRefusal]
 * @returns {boolean} whether route evidence or context changed
 */
export function mergeExpiredRouteEvidence(
  survivor,
  historical,
  source = 'expired-route-evidence',
  { onLegacyRouteCapRefusal, onUnresolvedRouteOwnershipRefusal } = {},
) {
  if (!survivor || typeof survivor !== 'object' || !historical || typeof historical !== 'object') {
    return false;
  }
  validateSlugHistoryShape(survivor, 'survivor');
  validateSlugHistoryShape(historical, 'removed');
  const candidate = structuredClone(survivor);
  const before = JSON.stringify({
    canton: candidate.canton,
    location: candidate.location,
    slugByLocale: candidate.slugByLocale,
    previousSlugs: candidate.previousSlugs,
    previousSlugsByLocale: candidate.previousSlugsByLocale,
    previousSlugCantonByLocale: candidate.previousSlugCantonByLocale,
    routeOwners: candidate.routeOwners,
  });
  if (!candidate.canton && historical.canton) candidate.canton = historical.canton;
  if (!candidate.location && historical.location) candidate.location = historical.location;
  // The archive merge already carries locale-attributed evidence in its
  // exact buckets. Do not flatten those values into legacy history a second
  // time: that changes the persisted representation on the next identical
  // crawl even though no route changed.
  try {
    transferSlugHistory(candidate, historical, source, {
      syncLegacy: false,
      preserveAllExpiredRoutes: true,
    });
  } catch (error) {
    if (isLegacyRouteCapRefusal(error)) {
      onLegacyRouteCapRefusal?.(error);
      return false;
    }
    if (isRouteOwnershipMergeRefusal(error)) {
      onUnresolvedRouteOwnershipRefusal?.(error);
      return false;
    }
    throw error;
  }
  const after = JSON.stringify({
    canton: candidate.canton,
    location: candidate.location,
    slugByLocale: candidate.slugByLocale,
    previousSlugs: candidate.previousSlugs,
    previousSlugsByLocale: candidate.previousSlugsByLocale,
    previousSlugCantonByLocale: candidate.previousSlugCantonByLocale,
    routeOwners: candidate.routeOwners,
  });
  // Cleanup, history recovery and route collapse can prefer a newer copy
  // written before this source's employer was checked. The proof stays with
  // the exact posting even when the chosen archive payload changes.
  const inheritEmployerEvidence = !candidate.employerAttribution
    && ['verified', 'unverified'].includes(historical.employerAttribution)
    && candidate.sourceIdentity && candidate.sourceIdentity === historical.sourceIdentity;
  if (inheritEmployerEvidence) {
    candidate.employerAttribution = historical.employerAttribution;
    candidate.company = historical.company || '';
    candidate.companyKey = historical.companyKey || '';
    for (const key of ['companySlug', 'companyWebsite', 'companyDomain', 'companyLogoUrl']) {
      if (historical[key]) candidate[key] = historical[key];
      else delete candidate[key];
    }
  }
  if (before !== after || inheritEmployerEvidence) {
    for (const key of Object.keys(survivor)) {
      if (!(key in candidate)) delete survivor[key];
    }
    Object.assign(survivor, candidate);
  }
  return before !== after || Boolean(inheritEmployerEvidence);
}

function mergeRouteOwnerEvidence(target, source) {
  const targetIdentities = archiveRecordSourceIdentities(target);
  const sourceIdentities = archiveRecordSourceIdentities(source);
  const incoming = Array.isArray(source.routeOwners) ? source.routeOwners : [];
  if (incoming.length === 0) return false;
  if (targetIdentities.size === 0 || sourceIdentities.size === 0
    || ![...targetIdentities].some((identity) => sourceIdentities.has(identity))) {
    const error = new Error('expired-route-evidence: route-owner evidence has no shared posting identity');
    error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
    throw error;
  }
  const existingEvidence = explicitExpiredRouteOwnersFor(target);
  if (existingEvidence.invalid.length > 0) {
    const error = new Error('expired-route-evidence: existing route-owner evidence is malformed');
    error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
    throw error;
  }
  const before = JSON.stringify(Array.isArray(target.routeOwners) ? target.routeOwners : []);
  if (existingEvidence.owners.length > 0) target.routeOwners = existingEvidence.owners;
  else target.routeOwners = [];
  let changed = before !== JSON.stringify(target.routeOwners);
  for (const owner of incoming) {
    const samePath = target.routeOwners.find((existing) => existing.path === owner.path);
    if (samePath) {
      if (samePath.locale !== owner.locale || samePath.slug !== owner.slug || samePath.canton !== owner.canton) {
        const error = new Error(`expired-route-evidence: exact route ${owner.path} has conflicting route-owner evidence`);
        error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
        throw error;
      }
      continue;
    }
    const standardClaim = jobDetailOwnershipRouteClaimsFor(target, { expired: true })
      .find((claim) => !claim.routeOwner && claim.resolved && claim.path === owner.path);
    if (standardClaim) {
      if (standardClaim.locale !== owner.locale || standardClaim.slug !== owner.slug
        || standardClaim.canton !== owner.canton) {
        const error = new Error(`expired-route-evidence: exact route ${owner.path} has conflicting route ownership`);
        error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
        throw error;
      }
      continue;
    }
    target.routeOwners.push(structuredClone(owner));
    changed = true;
  }
  if (target.routeOwners.length === 0) delete target.routeOwners;
  return changed;
}

/**
 * Let a newer payload take over an archived record without forgetting what that
 * record served: its routes and source identities travel onto `entry`.
 *
 * @param {object} entry the newer payload (mutated)
 * @param {object|undefined} previous the archived record it would replace
 * @param {string} source label for the slug journal
 * @returns {boolean} `false` when the route cap refuses the union: the caller
 *   keeps `previous`, still the only proven owner of its routes.
 */
export function carryReplacedExpiredEntry(entry, previous, source) {
  let routeCapRefused = false;
  let routeOwnershipRefused = false;
  mergeExpiredRouteEvidence(
    entry,
    previous,
    source,
    {
      onLegacyRouteCapRefusal: () => { routeCapRefused = true; },
      onUnresolvedRouteOwnershipRefusal: () => { routeOwnershipRefused = true; },
    },
  );
  if (routeCapRefused || routeOwnershipRefused) return false;
  mergeSourceIdentityHistory(entry, previous);
  return true;
}

/**
 * Index an archive by source identity, so a writer can recognise a posting the
 * archive already represents under ANOTHER slug (a rename, or the alias a
 * collision repair moved it to). Shared by `archiveRemovedJobsToSlice` and the
 * history backfill: a writer keyed by slug alone mints a second record for that
 * posting, the next repair coins an alias for it, and the following run finds
 * the original slug missing again.
 *
 * Every record the caller keeps must be `add`ed, a replaced one `remove`d, and
 * every in-place merge wrapped in `update`.
 *
 * @param {object[]} records
 * @param {{activeJobs?: object[], isAmbiguousIdentity?: (identity: string) => boolean}} [options]
 *   `isAmbiguousIdentity` names identities that point at a page rather than one
 *   posting (a bare listing URL); under such an identity only the same job `id`
 *   proves that two payloads are the same posting.
 */
export function createSameIdentityArchiveIndex(records, { activeJobs, isAmbiguousIdentity } = {}) {
  const recordsBySourceIdentity = new Map(); // identity -> Set<record>, insertion order
  const routeHolders = new Map();
  const activeRouteKeys = new Set();
  for (const activeJob of Array.isArray(activeJobs) ? activeJobs : []) {
    for (const routeKey of localeRouteKeys(activeJob, { expired: false })) activeRouteKeys.add(routeKey);
  }
  const indexIdentities = (record) => {
    for (const identity of archiveRecordSourceIdentities(record)) {
      let owners = recordsBySourceIdentity.get(identity);
      if (!owners) recordsBySourceIdentity.set(identity, owners = new Set());
      owners.add(record);
    }
  };
  const add = (record) => {
    indexIdentities(record);
    addRouteHolders(routeHolders, localeRouteKeys(record, { expired: true }));
  };
  const remove = (record) => {
    for (const identity of archiveRecordSourceIdentities(record)) {
      const owners = recordsBySourceIdentity.get(identity);
      if (!owners) continue;
      owners.delete(record);
      if (owners.size === 0) recordsBySourceIdentity.delete(identity);
    }
    syncRouteHolders(routeHolders, localeRouteKeys(record, { expired: true }), new Set());
  };
  const update = (record, mutate) => {
    const before = localeRouteKeys(record, { expired: true });
    const result = mutate();
    syncRouteHolders(routeHolders, before, localeRouteKeys(record, { expired: true }));
    indexIdentities(record); // it may have gained identities from a merged history
    return result;
  };
  for (const record of records) add(record);

  /**
   * Same posting already archived under another slug: NEVER a second record. The
   * existing record stays the owner of the posting; routes it no longer serves are
   * merged into its history, so no URL stops resolving. A route counts as served when
   *   - the record holds it, or
   *   - an active posting (when the caller knows them) or ANOTHER record of the
   *     slice holds it.
   * A collision alias is a DIFFERENT URL: holding `<route>-<hex8>` does not serve
   * `<route>`. With no known holder the route comes back into the record. If an
   * active posting the caller did not pass still owns it, the next repair moves
   * it to the alias the record already holds (deterministic, so none is minted).
   * The payload's master `slug` is one of its URLs too, also when
   * `slugByLocale.it` differs and `localeRouteKeys` therefore leaves it out.
   *
   * @returns {null | {record: object, changed: boolean}} `null` when no record
   *   is proven to be this posting: the caller keeps `entry` as it did before.
   */
  const absorb = (entry) => {
    const mcdoIdentity = mcdoExactPostingIdentity(entry);
    if (mcdoIdentity === null) return null;
    const identity = mcdoIdentity || entry?.sourceIdentity;
    if (!identity) return null;
    const owners = [...(recordsBySourceIdentity.get(identity) || [])];
    const routeClaims = (candidate) => jobDetailOwnershipRouteClaimsFor(candidate, { expired: true });
    const incomingClaims = routeClaims(entry);
    const record = isAmbiguousIdentity?.(identity)
      ? owners.find((owner) => entry.id && owner.id === entry.id)
      : owners.find((owner) => jobDetailRouteClaimsOverlap(routeClaims(owner), incomingClaims)) || owners[0];
    if (!record) return null;
    // A legacy record without an id takes the one of the posting it stands for.
    const adoptId = () => {
      if (record.id || !entry.id) return false;
      record.id = entry.id;
      return true;
    };
    const held = localeRouteKeys(record, { expired: true });
    const incoming = localeRouteKeys(entry, { expired: true });
    const unserved = [...incoming].filter((routeKey) => {
      if (held.has(routeKey) || activeRouteKeys.has(routeKey)) return false;
      return (routeHolders.get(routeKey) || 0) === 0; // else another record holds it (not this one: `held` is checked above)
    });
    if (unserved.length === 0) return { record, changed: adoptId() };
    // Merge on a copy first: a route the record cannot represent must not be
    // dropped with the payload, so the caller keeps `entry` instead. Only the
    // two fields the merge writes are copied and adopted: every other field
    // (descriptions included) is never cloned or reassigned here.
    const routeFields = ['previousSlugsByLocale', 'previousSlugCantonByLocale', 'routeOwners'];
    const candidate = { ...record };
    for (const field of routeFields) {
      if (record[field]) candidate[field] = structuredClone(record[field]);
    }
    const priorClaims = routeClaims(record);
    const priorPathsByLocaleSlug = new Map();
    for (const claim of priorClaims) {
      if (!claim.resolved) continue;
      const key = `${claim.locale}\u0000${claim.slug}`;
      const paths = priorPathsByLocaleSlug.get(key) || new Set();
      paths.add(claim.path);
      priorPathsByLocaleSlug.set(key, paths);
    }
    if (!Array.isArray(candidate.routeOwners)) candidate.routeOwners = [];
    const routeOwnerPathsAdded = new Set();
    const historyRoutes = [];
    for (const routeKey of unserved) {
      const claim = incomingClaims.find((row) => row.routeKey === routeKey);
      if (!claim?.resolved || !claim.path || !claim.canton) continue;
      const stem = `${claim.locale}\u0000${claim.slug}`;
      const priorPaths = priorPathsByLocaleSlug.get(stem);
      const isPathDistinctSameSlug = priorPaths && !priorPaths.has(claim.path);
      if (claim.routeOwner === true || isPathDistinctSameSlug) {
        const samePath = candidate.routeOwners.find((owner) => owner.path === claim.path);
        if (samePath && (samePath.locale !== claim.locale || samePath.slug !== claim.slug
          || samePath.canton !== claim.canton)) return null;
        if (!samePath && !routeOwnerPathsAdded.has(claim.path)) {
          candidate.routeOwners.push({
            locale: claim.locale, slug: claim.slug, path: claim.path, canton: claim.canton,
          });
          routeOwnerPathsAdded.add(claim.path);
        }
      } else {
        historyRoutes.push(routeKey);
      }
    }
    if (candidate.routeOwners.length === 0) delete candidate.routeOwners;
    if (historyRoutes.length > 0) mergeUnservedRoutesIntoRecord(candidate, historyRoutes, entry);
    const merged = localeRouteKeys(candidate, { expired: true });
    if (!unserved.every((routeKey) => merged.has(routeKey))) return null;
    // Adopt the checked copy: merging twice would journal twice.
    update(record, () => {
      for (const field of routeFields) {
        if (candidate[field]) record[field] = candidate[field];
        else delete record[field];
      }
    });
    adoptId();
    return { record, changed: true };
  };

  return { add, remove, update, absorb };
}

/**
 * Add locale-qualified routes (`it:slug`) to an archived record's history
 * through `mergeExpiredRouteEvidence`: nothing is trimmed or replaced, and a
 * caller never assembles the slug history fields itself (#5157).
 *
 * @param {object} record archived record (mutated)
 * @param {string[]} routeKeys
 * @param {{cantons?: Record<string, Record<string, string>>, source?: string}} [options]
 *   `cantons` maps locale -> slug -> the canton that served that route.
 * @returns {boolean} whether the record changed
 */
export function addExpiredRoutes(record, routeKeys, { cantons = {}, source = 'addExpiredRoutes' } = {}) {
  const routesByLocale = {};
  const cantonsByLocale = {};
  for (const routeKey of routeKeys) {
    const locale = localeFromRouteKey(routeKey);
    const slug = rawRouteFromLocaleKey(routeKey);
    (routesByLocale[locale] ||= []).push(slug);
    const canton = cantons[locale]?.[slug];
    if (canton) (cantonsByLocale[locale] ||= {})[slug] = canton;
  }
  return mergeExpiredRouteEvidence(
    record,
    { previousSlugsByLocale: routesByLocale, previousSlugCantonByLocale: cantonsByLocale },
    source,
  );
}

/**
 * Archive removed jobs to a per-crawler expired slice file.
 *
 * Merges with any existing entries by `slug`, keeping the most-recently
 * expired entry per slug. Skips jobs without a slug (no static page to land
 * on). An empty `removedJobs` list still reads the existing file so
 * title/timestamp repairs are persisted during a clean housekeeping run.
 * Returns the number of newly-added entries; zero means no new slug was added.
 *
 * @param {object[]} removedJobs - Full job objects (NOT `{ id }` refs)
 * @param {string} crawlerKey
 * @param {object} [opts]
 * @param {string} [opts.dir] - Override directory (default: data/jobs/expired/by-crawler)
 * @param {object[]} [opts.activeJobs] - Current active generation. When provided,
 *   expired routes that belong to a distinct source posting are disambiguated
 *   before the slice is persisted (including slice-only crawler runs).
 * @param {object[]} [opts.liveJobs] - Active records to look for the twin in
 *   (see `retainedLive`); defaults to `opts.activeJobs`. A writer that must not
 *   trigger the active-route repair passes only this.
 * @param {object[]} [opts.retainedLive] - Opt-in OUTPUT array. A removed job whose posting is still
 *   active under another record (see `findLiveIdentityTwins`) is not archived as
 *   expired: its routes are carried onto that active record, which is mutated
 *   in place, and `{ removed, active }` is pushed here. The caller owns
 *   persisting the mutated active records; a caller that cannot must not pass it.
 * @returns {number} added count
 */
/**
 * Refuse an expired slice that would cross the push-safety ceiling
 * (scripts/lib/assert-file-size-ceiling.mjs, 90 MB for these slices) BEFORE it
 * is written: a slice over GitHub's 100 MB limit otherwise fails only as a
 * rejected push, after the crawler run that grew it. Measured on the bytes
 * writeJsonAtomic would write for this array.
 *
 * @param {string} slicePath
 * @param {object[]} entries
 */
export function assertExpiredSliceSize(slicePath, entries) {
  let bytes;
  try {
    bytes = Buffer.byteLength(`${JSON.stringify(entries, null, 2)}\n`, 'utf8');
  } catch (error) {
    // Past V8's string limit the slice is far over any ceiling.
    if (error instanceof RangeError) bytes = Number.MAX_SAFE_INTEGER;
    else throw error;
  }
  assertByteSizeCeiling(slicePath, bytes);
}

/**
 * Read a crawler's expired archive — the monolith and every
 * `<key>.shard-NNN.json` (scripts/lib/expired-slice-store.mjs) — read-only;
 * missing or corrupt → `[]`.
 *
 * @param {string} crawlerKey
 * @param {{ dir?: string }} [opts]
 * @returns {object[]}
 */
export function readExpiredSlice(crawlerKey, opts = {}) {
  if (!crawlerKey) return [];
  const dir = opts.dir || DEFAULT_EXPIRED_SLICES_DIR;
  try {
    return readExpiredSliceRows(crawlerKey, { dir });
  } catch {
    return [];
  }
}

/**
 * Merge routes an existing record no longer serves into ITS history through the journal
 * primitive `addPreviousSlugRoutesKeepAll`, which never trims: `transferSlugHistory` goes
 * through the 20-entry buckets and would evict served routes from a record that is already
 * far over the cap (one Denner record holds 1 029 entries in `it`). Only the given routes
 * travel: a route the repair already moved to an alias must not come back as a stem.
 *
 * @returns {boolean} whether the routes were merged
 */
function mergeUnservedRoutesIntoRecord(record, routeKeys, sourceRecord) {
  const byLocale = {};
  for (const routeKey of routeKeys) {
    const locale = localeFromRouteKey(routeKey);
    (byLocale[locale] ||= []).push(rawRouteFromLocaleKey(routeKey));
  }
  addPreviousSlugRoutesKeepAll(record, byLocale, {
    source: 'expired-jobs-archive.archiveRemovedJobsToSlice/same-identity',
    cap: DEFAULT_PREV_SLUG_CAP,
    keepMasterSlug: true,
  });
  // Only `record` is written below (its route fields are the caller's clones),
  // so the source's claims hold for every route: derive them once, not per route.
  const sourceClaims = jobDetailOwnershipRouteClaimsFor(sourceRecord, { expired: true });
  for (const routeKey of routeKeys) {
    const locale = localeFromRouteKey(routeKey);
    const slug = rawRouteFromLocaleKey(routeKey);
    const canton = resolveExpiredRouteCanton(sourceRecord, locale, slug, null, sourceClaims);
    if (canton) setExpiredRouteCanton(record, locale, slug, canton);
  }
  return true;
}

const ROUTE_HISTORY_FIELDS = ['previousSlugs', 'previousSlugsByLocale', 'previousSlugCantonByLocale', 'routeOwners'];

function trimmedId(record) {
  return String(record?.id ?? record?.externalId ?? record?.jobId ?? '').trim();
}

function lowerSlug(record) {
  return String(record?.slug ?? '').trim().toLowerCase();
}

/**
 * Two records that BOTH declare source identities (`sourceIdentity` and every
 * `sourceIdentityHistory` entry) whose sets share nothing name different
 * postings. A record that declares none is not a conflict: the stable-identity
 * match the caller already made stands.
 */
function declaredSourceIdentitiesDisjoint(left, right) {
  const leftDeclared = declaredSourcePostingIdentities(left);
  const rightDeclared = declaredSourcePostingIdentities(right);
  if (leftDeclared.size === 0 || rightDeclared.size === 0) return false;
  return ![...leftDeclared].some((identity) => rightDeclared.has(identity));
}

/**
 * Removed jobs whose posting is still published under ANOTHER active record.
 *
 * A record can leave a crawler's slice while the source posting stays open: the
 * match key or the slug changed (a translated title, a new id scheme), so the
 * old record was "absent" for the grace rounds and the new one is "new". Archiving
 * the old record turns a live posting into an expired soft landing and leaves
 * two URLs for one vacancy. Such a record is paired with its active twin here,
 * and the writer carries its routes over instead of archiving it.
 *
 * Deliberately conservative: a pair is accepted only when ALL hold,
 *  - the posting identities (`stablePostingIdentities`: URL, id, declared
 *    source identity and its history) of the two records intersect;
 *  - exactly ONE active record of the same company (`companyKey`, when both
 *    declare one) shares an identity with the removed job. An identity held by
 *    several active postings names a page, not a posting (Galenica writes one
 *    listing URL for every role), so such a job is archived as before;
 *  - the two records do not declare disjoint source identities
 *    (`declaredSourceIdentitiesDisjoint`) and do not carry different job ids;
 *  - the pair is proven to be one posting by more than the shared URL: the same
 *    job id, the same slug, or a route of the removed job the active one already
 *    serves. The last two are weak evidence, so they are refused on an identity
 *    that, anywhere in the removed and active sets, belongs to postings with
 *    different ids (a listing page whose other roles have left).
 *
 * @param {object[]} removedJobs full job objects leaving the active slice
 * @param {object[]} activeJobs current active generation
 * @returns {Map<object, object>} removed job -> its single active twin
 */
export function findLiveIdentityTwins(removedJobs, activeJobs) {
  const twins = new Map();
  if (!Array.isArray(removedJobs) || !Array.isArray(activeJobs)) return twins;
  if (removedJobs.length === 0 || activeJobs.length === 0) return twins;

  const activesByIdentity = new Map(); // identity -> Set<active>
  const idsByIdentity = new Map(); // identity -> Set<job id>
  const noteIds = (identity, record) => {
    const id = trimmedId(record);
    if (!id) return;
    let ids = idsByIdentity.get(identity);
    if (!ids) idsByIdentity.set(identity, ids = new Set());
    ids.add(id.toLowerCase());
  };
  const seenActive = new Set();
  for (const active of activeJobs) {
    if (!active || typeof active !== 'object' || seenActive.has(active)) continue;
    seenActive.add(active);
    for (const identity of stablePostingIdentities(active)) {
      let owners = activesByIdentity.get(identity);
      if (!owners) activesByIdentity.set(identity, owners = new Set());
      owners.add(active);
      noteIds(identity, active);
    }
  }
  const removedIdentities = new Map();
  for (const removed of removedJobs) {
    if (!removed || typeof removed !== 'object') continue;
    const identities = stablePostingIdentities(removed);
    removedIdentities.set(removed, identities);
    for (const identity of identities) noteIds(identity, removed);
  }

  const sameCompany = (left, right) => !left?.companyKey || !right?.companyKey
    || left.companyKey === right.companyKey;
  for (const [removed, identities] of removedIdentities) {
    const matches = new Set();
    for (const identity of identities) {
      for (const active of activesByIdentity.get(identity) || []) {
        if (active !== removed && sameCompany(removed, active)) matches.add(active);
      }
    }
    if (matches.size !== 1) continue; // none, or an identity several active postings share
    const [active] = matches;
    // Explicit source identities (own and merge history) that do not intersect
    // name two different postings, whatever the URL, id, slug or route say.
    if (declaredSourceIdentitiesDisjoint(removed, active)) continue;
    const mcdoIdentity = mcdoExactPostingIdentity(removed);
    if (mcdoIdentity && mcdoIdentity === mcdoExactPostingIdentity(active)) {
      twins.set(removed, active);
      continue;
    }
    const removedId = trimmedId(removed);
    const activeId = trimmedId(active);
    if (removedId && activeId && removedId.toLowerCase() !== activeId.toLowerCase()) continue;
    if (removedId && activeId) {
      twins.set(removed, active); // the crawler's own id names the posting
      continue;
    }
    const sharedIdentities = [...identities].filter((identity) => activesByIdentity.get(identity)?.has(active));
    if (sharedIdentities.some((identity) => (idsByIdentity.get(identity)?.size || 0) > 1)) continue;
    const activeRoutes = localeRouteKeys(active, { expired: false });
    const sameSlug = lowerSlug(removed) !== '' && lowerSlug(removed) === lowerSlug(active);
    const servesRoute = [...localeRouteKeys({ ...removed, expiredAt: undefined }, { expired: false })]
      .some((routeKey) => activeRoutes.has(routeKey));
    if (sameSlug || servesRoute) twins.set(removed, active);
  }
  return twins;
}

/**
 * Carry every route of `removed` onto its active twin, in place. Works on a copy
 * of the twin's route fields and adopts it only when the result serves the
 * removed record's routes AND every route the twin served before; a route cap
 * refusal or a malformed history leaves the twin untouched and returns `false`,
 * and the caller archives the removed job as it always did.
 *
 * @returns {boolean} whether the twin now serves the removed job's routes
 */
function carryRemovedRoutesOntoLiveTwin(active, removed, source) {
  try {
    const candidate = { ...active };
    for (const field of ROUTE_HISTORY_FIELDS) {
      if (active[field]) candidate[field] = structuredClone(active[field]);
    }
    const before = localeRouteKeys(active, { expired: false });
    transferSlugHistory(candidate, removed, source);
    const after = localeRouteKeys(candidate, { expired: false });
    const required = [...localeRouteKeys({ ...removed, expiredAt: undefined }, { expired: false }), ...before];
    if (!required.every((routeKey) => after.has(routeKey))) {
      console.warn(`  ⚠️ ${source}: ${removed.slug} not retained, the active twin would not serve all its routes → archived as expired.`);
      return false;
    }
    for (const field of ROUTE_HISTORY_FIELDS) {
      if (candidate[field]) active[field] = candidate[field];
    }
    return true;
  } catch (error) {
    console.warn(`  ⚠️ ${source}: ${removed?.slug} not retained (${error?.message || error}) → archived as expired.`);
    return false;
  }
}

/**
 * A published ad is not also expired: the archived records holding its id or
 * one of its current addresses hand their routes to it and leave the archive.
 * `publishedJobs` are changed in place; call `commit()` only after the active
 * slice is written, so an interrupted run leaves the duplicate for the next one
 * and never loses an address.
 *
 * @returns {{released: number, commit: () => void}}
 */
export function releasePublishedFromArchive(publishedJobs, crawlerKey, opts = {}) {
  const dir = opts.dir || DEFAULT_EXPIRED_SLICES_DIR;
  const shards = readExpiredSliceShards(crawlerKey, { dir });
  const rows = shards.flatMap((shard) => shard.rows);
  const addresses = (job) => Object.entries(job?.slugByLocale || {}).map(([locale, slug]) => `${locale}:${slug}`);
  const released = new Set();
  for (const job of publishedJobs) {
    const own = new Set(addresses(job));
    for (const record of rows) {
      if (released.has(record)) continue;
      if (!(record.id && record.id === job.id) && !addresses(record).some((key) => own.has(key))) continue;
      // A legacy record has no canton, and without one its routes are unknown:
      // the town it names gives it, as at build time.
      const placed = record.canton ? record : { ...record, canton: inferSwissTargetCanton(record.location) || undefined };
      if (carryRemovedRoutesOntoLiveTwin(job, placed, `release-published-from-archive/${crawlerKey}`)) {
        released.add(record);
      }
    }
  }
  return {
    released: released.size,
    commit: () => {
      if (released.size === 0) return;
      writeExpiredSliceRows(crawlerKey, rows.filter((record) => !released.has(record)), { dir, existing: shards });
    },
  };
}

export function medimeoRetirementArchiveInput(job, crawlerKey) {
  if (crawlerKey !== 'medimeo' || !hasExactMedimeoHeldPublicationRoutes(job)
    || isHeldFromPublication({ ...job, workplaceVerificationHold: null })) return null;
  return { ...job, location: '', addressLocality: '', postalCode: '', streetAddress: '' };
}

export function archiveRemovedJobsToSlice(removedJobs, crawlerKey, opts = {}) {
  if (!crawlerKey) return 0;
  if (!Array.isArray(removedJobs)) return 0;

  const dir = opts.dir || DEFAULT_EXPIRED_SLICES_DIR;
  fs.mkdirSync(dir, { recursive: true });

  // Every file of the crawler's archive (monolith + shards). Fails closed on
  // an unreadable file: starting from `[]` would rewrite it with only this
  // run's rows.
  const shards = readExpiredSliceShards(crawlerKey, { dir });
  const existing = shards.flatMap((shard) => shard.rows);
  const repaired = normalizeExpiredAtEntries(existing, {
    source: `archive-removed-jobs-to-slice/${crawlerKey}`,
  });

  const byRouteOwner = new Map();
  for (const ej of existing) {
    if (ej?.slug) appendArchiveOwner(byRouteOwner, ej);
  }
  const sizeBefore = existing.length;
  // Index the archive by exact emitted owner path, not slug. The active renderer
  // can emit two distinct paths for one Italian master slug (its canton route
  // and the legacy-TI mirror); a slug-only index silently replaced one owner
  // before route reconciliation could preserve it. Source identity remains a
  // secondary lookup for renamed postings, but only when the route claims can
  // safely share one archive record.
  //
  // The identity index lives for the whole call: each record is indexed as it
  // enters, and replaced records are removed. Distinct exact paths for one
  // locale/slug stay as separate records even when the source identity matches.
  const identityIndex = createSameIdentityArchiveIndex(existing, { activeJobs: opts.activeJobs });

  const liveTwins = Array.isArray(opts.retainedLive)
    ? findLiveIdentityTwins(removedJobs, opts.liveJobs ?? opts.activeJobs)
    : null;

  let added = 0;
  let metadataChanged = false;
  const firstSeenMetadata = (entry) => JSON.stringify({
    sourceIdentity: entry?.sourceIdentity,
    firstSeenAt: entry?.firstSeenAt,
    sourceIdentityHistory: entry?.sourceIdentityHistory,
  });
  for (const job of removedJobs) {
    if (!job?.slug) continue;
    // Translation and attribution holds can precede first publication.
    // A verified Medimeo workplace hold records this posting's exact prior
    // public paths, which are still owed an archive when the source retires it.
    const archivedWorkplaceHold = medimeoRetirementArchiveInput(job, crawlerKey);
    if (isHeldFromPublication(job) && !archivedWorkplaceHold) continue;
    const archiveJob = archivedWorkplaceHold || job;
    // The posting is still published under another active record: it did not
    // expire. Its routes move onto that record instead of a soft landing that
    // contradicts a live page (findLiveIdentityTwins).
    const liveTwin = liveTwins?.get(job);
    if (
      liveTwin
      && !archivedWorkplaceHold
      && carryRemovedRoutesOntoLiveTwin(liveTwin, job, `archive-removed-jobs-to-slice/${crawlerKey}/live-identity`)
    ) {
      opts.retainedLive.push({ removed: job, active: liveTwin });
      continue;
    }
    for (const [routeEntryIndex, entry] of expiredEntriesForRemovedJob(archiveJob).entries()) {
      const ownerKey = archiveRouteOwnerKey(entry);
      const sameRouteRows = byRouteOwner.get(ownerKey) || [];
      const prev = sameRouteRows.find((candidate) => {
        if (mcdoExactPostingIdentity(candidate) !== '' || mcdoExactPostingIdentity(entry) !== '') {
          return archiveRecordNamesPosting(candidate, entry) && archiveRecordNamesPosting(entry, candidate);
        }
        const priorIdentities = archiveRecordSourceIdentities(candidate);
        const incomingIdentities = archiveRecordSourceIdentities(entry);
        // A route with one identity-less legacy row keeps the historical
        // replacement behavior: the exact URL is still its only owner proof.
        // Two different named postings remain separate for collision repair.
        if (priorIdentities.size === 0 || incomingIdentities.size === 0) return true;
        return archiveRecordNamesPosting(candidate, entry)
          && archiveRecordNamesPosting(entry, candidate);
      });
      const update = (record, mutate) => {
        const previousKey = archiveRouteOwnerKey(record);
        const changed = identityIndex.update(record, mutate);
        const nextKey = archiveRouteOwnerKey(record);
        if (previousKey !== nextKey) {
          removeArchiveOwner(byRouteOwner, record, previousKey);
          appendArchiveOwner(byRouteOwner, record);
        }
        return changed;
      };
      if (!prev) {
        // Same posting already archived under another slug (its slug was moved
        // to a deterministic alias): see createSameIdentityArchiveIndex. That
        // lookup refuses to absorb a path-distinct owner into a single row.
        const absorbed = identityIndex.absorb(entry);
        if (absorbed) {
          metadataChanged = absorbed.changed || metadataChanged;
          continue;
        }
        appendArchiveOwner(byRouteOwner, entry);
        identityIndex.add(entry);
        // Keep the public count at one per newly archived posting. A route-only
        // mirror is an additional row for the same posting, not another job.
        if (routeEntryIndex === 0) added++;
      } else if (opts.projectRow && entry.sourceIdentity && entry.sourceIdentity === prev.sourceIdentity) {
        // Attribution repairs preserve the archive's original closure date and
        // payload. The existing route owner only needs missing route evidence.
        metadataChanged = update(prev, () => {
          const routeChanged = mergeExpiredRouteEvidence(prev, entry, 'archive-removed-jobs-to-slice');
          return mergeSourceIdentityHistory(prev, entry) || routeChanged;
        }) || metadataChanged;
      } else if (compareExpiredAt(entry.expiredAt, prev.expiredAt) >= 0) {
        let routeCapRefused = false;
        const routeEvidenceMerged = mergeExpiredRouteEvidence(
          entry,
          prev,
          `archive-removed-jobs-to-slice/${crawlerKey}`,
          { onLegacyRouteCapRefusal: () => { routeCapRefused = true; } },
        );
        if (routeCapRefused) {
          // A refusal means the old record is still the only proven owner of
          // its routes. Keep it indexed and do not replace it with the newer
          // payload whose history could not carry those routes.
          continue;
        }
        const adoptsId = !entry.id && Boolean(prev.id);
        if (adoptsId) entry.id = prev.id;
        const previousMetadata = firstSeenMetadata(prev);
        const previousKey = archiveRouteOwnerKey(prev);
        identityIndex.remove(prev); // the replaced record no longer owns its identities or routes
        removeArchiveOwner(byRouteOwner, prev, previousKey);
        appendArchiveOwner(byRouteOwner, entry);
        const merged = mergeSourceIdentityHistory(entry, prev) || routeEvidenceMerged;
        identityIndex.add(entry); // after the merge: it may now carry the old record's identity history
        // A newer payload may replace a legacy entry that has no metadata. The
        // merge itself is intentionally a no-op when there is only one source
        // identity, so compare the selected payload before returning below.
        metadataChanged = merged
          || previousMetadata !== firstSeenMetadata(entry)
          || metadataChanged;
      } else {
        if (!prev.id && entry.id) {
          prev.id = entry.id;
          metadataChanged = true;
        }
        metadataChanged = update(prev, () => {
          const routeEvidenceMerged = mergeExpiredRouteEvidence(
            prev,
            entry,
            `archive-removed-jobs-to-slice/${crawlerKey}`,
          );
          return mergeSourceIdentityHistory(prev, entry) || routeEvidenceMerged;
        }) || metadataChanged;
      }
    }
  }

  const rows = [...byRouteOwner.values()].flat();
  const needsArchiveWrite = added > 0
    || rows.length !== sizeBefore
    || repaired > 0
    || metadataChanged;
  // Read and canonicalize even a clean archive: a previous writer may have
  // left two distinct source postings owning one historical route, and that
  // repair must not wait for an unrelated new removal.
  const collapsed = collapseDuplicateRouteEntries(
    rows.sort((a, b) => compareExpiredAt(b.expiredAt, a.expiredAt)),
    { source: 'archive-removed-jobs-to-slice' },
  );
  const archived = collapsed.entries;
  const routeRepair = Array.isArray(opts.activeJobs)
    ? repairExpiredRoutesAgainstActive(archived, opts.activeJobs)
    : { changed: 0 };
  const routeChanged = collapsed.collapsed > 0
    || collapsed.repairedRoutes > 0
    || routeRepair.changed > 0;
  if (!needsArchiveWrite && !routeChanged && !opts.projectRow) return 0;
  // Per-file 90 MB ceiling + shard placement (expired-slice-store.mjs).
  writeExpiredSliceRows(crawlerKey, opts.projectRow ? archived.map(opts.projectRow) : archived, {
    dir, existing: shards, onBeforeWrite: opts.onBeforeWrite,
  });
  return added;
}

/**
 * Commit an attribution projection with the guarded active slice. The byte
 * guard runs before the first archive mutation. If publishing either file
 * fails, restore the archive files the transaction touched.
 */
export function writeSliceWithArchiveProjection(file, payload, {
  housekeepingProof = null, retiringRoutes, visible, projectRow, dir = DEFAULT_EXPIRED_SLICES_DIR,
}) {
  const archiveJournal = new Map();
  try {
    writeJsonAtomic(file, payload, {
      housekeepingProof,
      beforeReplace() {
        archiveRemovedJobsToSlice(retiringRoutes, payload.crawlerKey, {
          activeJobs: visible,
          projectRow,
          dir,
          onBeforeWrite(file) {
            archiveJournal.set(file, fs.existsSync(file) ? fs.readFileSync(file) : null);
          },
        });
      },
    });
  } catch (error) {
    for (const [file, bytes] of archiveJournal) {
      if (bytes === null) fs.rmSync(file, { force: true });
      else {
        const rollback = `${file}.${process.pid}.rollback`;
        fs.writeFileSync(rollback, bytes);
        fs.renameSync(rollback, file);
      }
    }
    throw error;
  }
}

/** Exact route keys, with unresolved ownership represented by its explicit marker. */
export function localeRouteKeys(job = {}, options = {}) {
  return new Set(jobDetailOwnershipRouteClaimsFor(job, options).map((claim) => claim.routeKey));
}

/**
 * `localeRouteKeys` of expired records, derived once per state of the record.
 * Repairing and collapsing an archive asks for the same records several times
 * and mutates very few of them. Two records can share a nested slug map, so
 * whoever mutates one calls `clear`, not a removal of that record alone.
 */
function createExpiredRouteKeys() {
  const byEntry = new Map();
  return {
    of(entry) {
      let keys = byEntry.get(entry);
      if (!keys) byEntry.set(entry, (keys = localeRouteKeys(entry, { expired: true })));
      return keys;
    },
    clear() {
      byEntry.clear();
    },
  };
}

/**
 * Archive jobs removed by a publication-time filter.
 *
 * Unlike a source-slice disappearance, a Swiss gate drop happens after the
 * crawler has already handed the job to assembly. Keep the same SEO contract:
 * the active record may disappear, but its expired detail route must remain.
 * Existing slugs/routes are skipped before calling the normal archive writer
 * so a repeated assembly does not refresh `expiredAt` on every run.
 *
 * @param {Array<{job?: object, reason?: string}|object>} droppedRows
 * @param {{ dir?: string }} [opts]
 * @returns {{ added: number, skipped: number, byCrawler: Record<string, number> }}
 */
export function archiveFilteredJobsToSlices(droppedRows, opts = {}) {
  if (!Array.isArray(droppedRows) || droppedRows.length === 0) {
    return { added: 0, skipped: 0, byCrawler: {} };
  }

  const grouped = new Map();
  let skipped = 0;
  for (const row of droppedRows) {
    const job = row?.job && typeof row.job === 'object' ? row.job : row;
    // Legacy baseline rows can lack companyKey. They still have a public slug,
    // so keep them in a dedicated assembly slice instead of silently deleting
    // their expired page at the filter boundary.
    const crawlerKey = String(job?.companyKey || job?.crawlerKey || 'assembly-filtered').trim();
    if (!job?.slug || isHeldFromPublication(job)) {
      skipped++;
      continue;
    }
    if (!grouped.has(crawlerKey)) grouped.set(crawlerKey, []);
    grouped.get(crawlerKey).push(job);
  }

  let added = 0;
  const byCrawler = {};
  for (const [crawlerKey, jobs] of grouped) {
    const existing = readExpiredSlice(crawlerKey, opts);
    const existingSlugs = new Set(existing.map((entry) => entry?.slug).filter(Boolean));
    const existingRoutes = new Set(existing.flatMap((entry) => [...localeRouteKeys(entry, { expired: true })]));
    const candidates = jobs.filter((job) => {
      if (existingSlugs.has(job.slug)) return false;
      const routes = localeRouteKeys(job, { expired: false });
      return ![...routes].some((route) => existingRoutes.has(route));
    });
    const count = archiveRemovedJobsToSlice(candidates, crawlerKey, opts);
    if (count > 0) {
      added += count;
      byCrawler[crawlerKey] = count;
    }
  }

  return { added, skipped, byCrawler };
}

/**
 * Preserve active renderer paths that are not implicit expired routes as
 * explicit path-keyed owners inside the same archive record. This covers the
 * Italian legacy-TI mirror without duplicating the posting row or overwriting
 * its factual canton/location.
 */
function expiredEntriesForRemovedJob(job) {
  const entry = buildExpiredEntry(job);
  preserveActiveRouteOwnersInExpiredEntry(entry, job);
  return [entry];
}

function archiveRouteOwnerKey(entry) {
  const ownership = jobDetailOwnershipPathsFor('it', entry?.slug, entry, { expired: true });
  const paths = (ownership?.paths || []).slice().sort();
  // Preserve the historic same-slug reconciliation path for unresolved rows;
  // their owner is not guessed from raw fields or source identity. Ambiguous
  // identities are reported by the final route-ownership gate before writing.
  return JSON.stringify([entry?.slug || '', paths.length > 0 ? paths : ['unresolved']]);
}

function appendArchiveOwner(index, entry) {
  const key = archiveRouteOwnerKey(entry);
  const rows = index.get(key) || [];
  rows.push(entry);
  index.set(key, rows);
}

function removeArchiveOwner(index, entry, key = archiveRouteOwnerKey(entry)) {
  const rows = index.get(key);
  if (!rows) return;
  const indexOf = rows.indexOf(entry);
  if (indexOf >= 0) rows.splice(indexOf, 1);
  if (rows.length === 0) index.delete(key);
}

/**
 * Preserve routes known by `removed` on `survivor`.
 * `preserveAllExpiredRoutes` is used only by expired-record reconciliation;
 * the default active/general path retains its locale and flat payload caps.
 */
export function transferSlugHistory(
  survivor,
  removed,
  source = 'reconcile-crawler-company-ownership',
  {
    syncLegacy = true,
    preserveAllExpiredRoutes = false,
    allowDistinctRouteOwnership = false,
    preserveActivePaths = false,
  } = {},
) {
  validateSlugHistoryShape(survivor, 'survivor');
  validateSlugHistoryShape(removed, 'removed');
  for (const [label, record] of [['survivor', survivor], ['removed', removed]]) {
    const unresolved = jobDetailOwnershipRouteClaimsFor(record, { expired: true })
      .filter((claim) => !claim.resolved);
    if (unresolved.length > 0) {
      const error = new Error(`${source}: ${label} has unresolved route canton ownership: ${unresolved
        .map((claim) => `${claim.locale}:${claim.slug}`).join(', ')}`);
      error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
      throw error;
    }
  }
  if (preserveActivePaths) {
    // A former Italian master may have a legacy-TI mirror that a simple
    // alias on the current active posting cannot emit. Refuse before any
    // history or journal mutation when the survivor cannot represent a URL.
    for (const claim of jobDetailOwnershipRouteClaimsFor(removed, { expired: false })) {
      const target = jobDetailOwnershipPathsFor(claim.locale, claim.slug, survivor, { expired: false });
      if (claim.resolved && target?.paths.includes(claim.path)) continue;
      const error = new Error(`${source}: active route ${claim.routeKey} cannot move to the survivor`);
      error.code = DISTINCT_ROUTE_OWNERSHIP_CODE;
      throw error;
    }
  }
  const claimsByLocaleSlug = (record) => {
    const claims = new Map();
    for (const claim of jobDetailOwnershipRouteClaimsFor(record, { expired: true })) {
      // Exact archive routeOwners are additional path identities for the same
      // posting. Their proof is merged below; they do not make the underlying
      // slug-history payloads distinct records by themselves.
      if (claim.routeOwner === true) continue;
      const key = `${claim.locale}\u0000${claim.slug}`;
      const paths = claims.get(key) || new Set();
      paths.add(claim.path);
      claims.set(key, paths);
    }
    return claims;
  };
  const survivorClaims = claimsByLocaleSlug(survivor);
  const removedClaims = claimsByLocaleSlug(removed);
  const routeOwnerCandidate = structuredClone(survivor);
  mergeRouteOwnerEvidence(routeOwnerCandidate, removed);
  const survivorIdentities = archiveRecordSourceIdentities(survivor);
  const removedIdentities = archiveRecordSourceIdentities(removed);
  const hasSharedPostingIdentity = [...survivorIdentities].some((identity) => removedIdentities.has(identity));
  for (const [key, survivorPaths] of survivorClaims) {
    const removedPaths = removedClaims.get(key);
    if (!removedPaths
      || (survivorPaths.size === removedPaths.size
        && [...survivorPaths].every((routePath) => removedPaths.has(routePath)))) continue;
    if (!hasSharedPostingIdentity) {
      const error = new Error(`${source}: ${key.replace('\u0000', ':')} has distinct emitted paths without shared posting identity`);
      error.code = DISTINCT_ROUTE_OWNERSHIP_CODE;
      throw error;
    }
    if (!preserveAllExpiredRoutes && !allowDistinctRouteOwnership) {
      const error = new Error(`${source}: ${key.replace('\u0000', ':')} has distinct emitted paths; this consumer cannot merge route owners`);
      error.code = DISTINCT_ROUTE_OWNERSHIP_CODE;
      throw error;
    }
    for (const claim of jobDetailOwnershipRouteClaimsFor(removed, { expired: true })) {
      if (claim.routeOwner === true || !claim.resolved || !claim.path
        || `${claim.locale}\u0000${claim.slug}` !== key || survivorPaths.has(claim.path)) continue;
      if (!claim.canton) {
        const error = new Error(`${source}: ${claim.locale}:${claim.slug} has no canton for exact route ${claim.path}`);
        error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
        throw error;
      }
      const samePath = (routeOwnerCandidate.routeOwners || []).find((owner) => owner.path === claim.path);
      if (samePath && (samePath.locale !== claim.locale || samePath.slug !== claim.slug
        || samePath.canton !== claim.canton)) {
        const error = new Error(`${source}: exact route ${claim.path} has conflicting route-owner evidence`);
        error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
        throw error;
      }
      if (!samePath) {
        if (!Array.isArray(routeOwnerCandidate.routeOwners)) routeOwnerCandidate.routeOwners = [];
        routeOwnerCandidate.routeOwners.push({
          locale: claim.locale, slug: claim.slug, path: claim.path, canton: claim.canton,
        });
      }
    }
  }
  const storedCantonFor = (record, locale, slug) => {
    const mappings = record?.previousSlugCantonByLocale;
    const bySlug = mappings?.[locale];
    return bySlug && Object.hasOwn(bySlug, slug) ? bySlug[slug] : undefined;
  };
  const routeCantonForTransfer = (locale, slug) => {
    const sourceOwnership = jobDetailOwnershipPathsFor(locale, slug, removed, { expired: true });
    if (!sourceOwnership) return undefined;
    if (storedCantonFor(removed, locale, slug)) return sourceOwnership.canton;
    const survivorOwnership = jobDetailOwnershipPathsFor(locale, slug, survivor, { expired: true });
    return survivorOwnership?.canton === sourceOwnership.canton ? undefined : sourceOwnership.canton;
  };
  const currentRouteSlugsForTransfer = (record, locale) => {
    if (preserveAllExpiredRoutes
      || (record && typeof record === 'object' && Object.hasOwn(record, 'expiredAt'))) {
      const explicit = String(record.slugByLocale?.[locale] || '').trim();
      const italianMaster = locale === 'it' ? String(record.slug || '').trim() : '';
      return [...new Set([explicit, italianMaster].filter(Boolean))];
    }
    return activeJobEmittedRouteSlugsForLocale(record, locale).map(({ slug }) => slug);
  };
  const exactRouteClaimsForTransfer = (record, locale, slug) => {
    const expired = preserveAllExpiredRoutes
      || (record && typeof record === 'object' && Object.hasOwn(record, 'expiredAt'));
    return jobDetailOwnershipRouteClaimsFor(record, { expired })
      .filter((claim) => claim.locale === locale && claim.slug === slug);
  };
  let transferred = 0;
  const requiredRoutes = new Map();
  const requiredRouteCantons = new Map();
  for (const locale of LOCALES) {
    const required = new Set([
      ...getPreviousSlugsForLocale(survivor, locale),
      ...getPreviousSlugsForLocale(removed, locale),
      ...currentRouteSlugsForTransfer(removed, locale),
    ]);
    requiredRoutes.set(locale, required);
    const cantons = new Map();
    for (const slug of required) {
      const canton = routeCantonForTransfer(locale, slug);
      if (canton) cantons.set(slug, canton);
    }
    requiredRouteCantons.set(locale, cantons);
  }
  const add = (locale, slug, routeCanton = routeCantonForTransfer(locale, slug)) => {
    const activeRouteSlugs = new Set(currentRouteSlugsForTransfer(survivor, locale));
    if (!slug) return;
    if (activeRouteSlugs.has(slug)) {
      const sourceClaims = exactRouteClaimsForTransfer(removed, locale, slug);
      if (sourceClaims.length === 0) return;
      const survivorClaims = exactRouteClaimsForTransfer(survivor, locale, slug);
      const unresolvedClaim = [...sourceClaims, ...survivorClaims]
        .find((claim) => !claim.resolved || !claim.path);
      if (unresolvedClaim) {
        const error = new Error(
          `${source}: ${locale}:${slug} has unresolved exact route ownership`,
        );
        error.code = UNRESOLVED_ROUTE_OWNERSHIP_CODE;
        throw error;
      }
      const survivorPaths = new Set(survivorClaims.map((claim) => claim.path));
      const missingPaths = sourceClaims
        .map((claim) => claim.path)
        .filter((routePath) => !survivorPaths.has(routePath));
      if (missingPaths.length === 0) return;
      if (!preserveAllExpiredRoutes && !allowDistinctRouteOwnership) {
        const error = new Error(
          `${source}: ${locale}:${slug} has exact route paths the survivor does not own: ${missingPaths.join(', ')}`,
        );
        error.code = DISTINCT_ROUTE_OWNERSHIP_CODE;
        throw error;
      }
    }
    if (preserveAllExpiredRoutes) {
      const flatLegacy = Array.isArray(survivor.previousSlugs)
        && survivor.previousSlugs.includes(slug);
      const hasSupportedLocaleAttribution = LOCALES.some((routeLocale) => (
        survivor.previousSlugsByLocale?.[routeLocale]?.includes(slug)
      ));
      // Adding one locale bucket would mask an existing flat-only value from
      // every locale in getPreviousSlugsForLocale. Materialize the already-
      // served flat route in all locale buckets before preserving its new
      // locale evidence, retaining the route union and the prior canton map.
      const targetLocales = flatLegacy && !hasSupportedLocaleAttribution ? LOCALES : [locale];
      for (const targetLocale of targetLocales) {
        const before = new Set(survivor.previousSlugsByLocale?.[targetLocale] || []).size;
        addPreviousSlugRoutesKeepAll(survivor, { [targetLocale]: [slug] }, {
          source: `expired-jobs-archive.transferSlugHistory/${source}`,
          cap: DEFAULT_PREV_SLUG_CAP,
        });
        const after = new Set(survivor.previousSlugsByLocale?.[targetLocale] || []).size;
        if (after > before) transferred += 1;
        const knownCanton = survivor.previousSlugCantonByLocale?.[targetLocale]?.[slug];
        const targetCanton = targetLocale === locale
          ? routeCanton
          : routeCantonForTransfer(targetLocale, slug);
        const currentRouteKeepsItsRowCanton = currentRouteSlugsForTransfer(survivor, targetLocale).includes(slug)
          && (routeOwnerCandidate.routeOwners || []).some((owner) => (
            owner.locale === targetLocale && owner.slug === slug && owner.canton === targetCanton
          ));
        if (targetCanton && !knownCanton && !currentRouteKeepsItsRowCanton) {
          setExpiredRouteCanton(survivor, targetLocale, slug, targetCanton);
        }
      }
      return;
    }
    const before = new Set(survivor.previousSlugsByLocale?.[locale] || []).size;
    addPreviousSlugForLocale(
      survivor,
      locale,
      slug,
      DEFAULT_PREV_SLUG_CAP,
      source,
      { syncLegacy },
    );
    const after = new Set(survivor.previousSlugsByLocale?.[locale] || []).size;
    if (after > before) transferred += 1;
    if (routeCanton) setExpiredRouteCanton(survivor, locale, slug, routeCanton);
  };

  for (const locale of LOCALES) {
    for (const slug of currentRouteSlugsForTransfer(removed, locale)) {
      add(locale, slug, routeCantonForTransfer(locale, slug));
    }
    for (const slug of removed.previousSlugsByLocale?.[locale] || []) {
      add(locale, slug, routeCantonForTransfer(locale, slug));
    }
  }
  add('it', removed.slug, routeCantonForTransfer('it', removed.slug));

  // A flat-only legacy slug has no locale provenance. The SEO bridge contract
  // deliberately serves it under every locale prefix. Attributing it to `it`
  // would silently remove the existing EN/DE/FR routes. Keep those entries
  // flat while locale-attributed history stays in its exact bucket.
  const attributed = new Set();
  for (const locale of LOCALES) {
    const slugs = removed.previousSlugsByLocale?.[locale];
    if (Array.isArray(slugs)) for (const slug of slugs) attributed.add(slug);
  }
  const flatOnly = new Set(
    (removed.previousSlugs || []).filter((slug) => slug && !attributed.has(slug)),
  );
  for (const slug of flatOnly) {
    if (preserveAllExpiredRoutes) {
      // If the survivor already attributed this same slug to a locale, adding
      // it only to the flat list would make getPreviousSlugsForLocale treat it
      // as attributed and hide it from the other locale routes. Widen those
      // existing entries explicitly while retaining their known attribution.
      const alreadyAttributed = LOCALES
        .some((locale) => survivor.previousSlugsByLocale?.[locale]?.includes(slug));
      if (alreadyAttributed) {
        for (const locale of LOCALES) {
          add(locale, slug, routeCantonForTransfer(locale, slug));
        }
      }
      if (addPreviousSlugToLegacyKeepAll(survivor, slug, {
        source: `expired-jobs-archive.transferSlugHistory/${source}/flat-history`,
      })) transferred += 1;
      for (const locale of LOCALES) {
        // Keep an exact route-canton mapping already known by the survivor;
        // otherwise carry the historical locale mapping or its top-level
        // fallback for this locale-specific rendering of a flat legacy route.
        const knownCanton = survivor.previousSlugCantonByLocale?.[locale]?.[slug];
        const routeCanton = routeCantonForTransfer(locale, slug);
        if (!knownCanton && routeCanton) setExpiredRouteCanton(survivor, locale, slug, routeCanton);
      }
    } else {
      if (promotePreviousSlugToLegacy(
        survivor,
        slug,
        undefined,
        `${source}/flat-history`,
      )) transferred += 1;
      const routeCanton = routeCantonForTransfer('it', slug);
      if (routeCanton) {
        for (const locale of LOCALES) setExpiredRouteCanton(survivor, locale, slug, routeCanton);
      }
    }
  }

  // Merging two histories can overflow a 20-entry locale bucket. Promote an
  // evicted route to unattributed legacy history: that bucket remains capped,
  // while the old URL is still served (conservatively under every locale).
  for (const [locale, required] of requiredRoutes) {
    if (preserveAllExpiredRoutes) continue;
    const served = new Set(getPreviousSlugsForLocale({
      ...survivor,
    }, locale));
    const activeSlug = survivor.slugByLocale?.[locale] || survivor.slug;
    if (activeSlug) served.add(activeSlug);
    for (const slug of required) {
      if (!slug || served.has(slug)) continue;
      promotePreviousSlugToLegacy(
        survivor,
        slug,
        undefined,
        `${source}/cap-overflow`,
      );
      const routeCanton = requiredRouteCantons.get(locale)?.get(slug);
      if (routeCanton) {
        for (const routeLocale of LOCALES) {
          setExpiredRouteCanton(survivor, routeLocale, slug, routeCanton);
        }
      }
      served.add(slug);
      transferred += 1;
    }
  }
  if (routeOwnerCandidate.routeOwners) survivor.routeOwners = routeOwnerCandidate.routeOwners;
  else delete survivor.routeOwners;
  return transferred;
}

function validateSlugHistoryShape(record, label) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError(`transferSlugHistory: ${label} must be an object`);
  }
  if (record.previousSlugs != null && !Array.isArray(record.previousSlugs)) {
    throw new TypeError(`transferSlugHistory: ${label}.previousSlugs must be an array`);
  }
  if (record.previousSlugsByLocale != null) {
    if (typeof record.previousSlugsByLocale !== 'object' || Array.isArray(record.previousSlugsByLocale)) {
      throw new TypeError(`transferSlugHistory: ${label}.previousSlugsByLocale must be an object`);
    }
    for (const [locale, slugs] of Object.entries(record.previousSlugsByLocale)) {
      if (!Array.isArray(slugs)) {
        throw new TypeError(`transferSlugHistory: ${label}.previousSlugsByLocale.${locale} must be an array`);
      }
    }
  }
  if (record.previousSlugCantonByLocale != null) {
    if (typeof record.previousSlugCantonByLocale !== 'object'
      || Array.isArray(record.previousSlugCantonByLocale)) {
      throw new TypeError(`transferSlugHistory: ${label}.previousSlugCantonByLocale must be an object`);
    }
    for (const [locale, bySlug] of Object.entries(record.previousSlugCantonByLocale)) {
      if (!bySlug || typeof bySlug !== 'object' || Array.isArray(bySlug)) {
        throw new TypeError(`transferSlugHistory: ${label}.previousSlugCantonByLocale.${locale} must be an object`);
      }
      for (const [slug, canton] of Object.entries(bySlug)) {
        if (typeof slug !== 'string' || typeof canton !== 'string' || !canton.trim()) {
          throw new TypeError(`transferSlugHistory: ${label}.previousSlugCantonByLocale.${locale} must map slugs to canton strings`);
        }
      }
    }
  }
}

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Serialize route-bearing payloads independently of object insertion order. */
function stableSerialize(value) {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort(compareCodeUnits)
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? '';
}

/** Canonical newest-first order, including the route payload as final tie-break. */
function compareArchiveEntries(a, b) {
  return compareExpiredAt(b?.expiredAt, a?.expiredAt)
    || compareCodeUnits(String(a?.slug || ''), String(b?.slug || ''))
    || compareCodeUnits(String(a?.companyKey || ''), String(b?.companyKey || ''))
    || compareCodeUnits(stableSerialize(a?.slugByLocale), stableSerialize(b?.slugByLocale))
    || compareCodeUnits(
      stableSerialize(a?.previousSlugsByLocale),
      stableSerialize(b?.previousSlugsByLocale),
    )
    || compareCodeUnits(
      stableSerialize(a?.previousSlugCantonByLocale),
      stableSerialize(b?.previousSlugCantonByLocale),
    )
    || compareCodeUnits(stableSerialize(a?.previousSlugs), stableSerialize(b?.previousSlugs));
}

/**
 * Collapse archive entries that already share a locale route.
 *
 * The writers above key an archive by `slug` — the entry's CURRENT slug — but
 * the invariant the site actually needs is that every locale-qualified URL is
 * served by exactly one record. Two entries whose current slugs differ while
 * their `previousSlugs` overlap (a retired crawler alias surviving inside the
 * history of two vacancies) both pass a slug-keyed dedup and then own the same
 * route, which is what `assertNoDuplicateRoutesWithin` refuses.
 *
 * Routes are namespaced by `companyKey`: two companies may legitimately compute
 * the same slug (the collision class of issue #3734), and an entry without a
 * companyKey claims no route at all rather than merging across companies.
 *
 * The collapse is greedy and therefore sensitive to the order the conflicts
 * arrive in, so the entries are visited in a CANONICAL order and the "is this
 * route somebody else's?" question is answered from a pre-pass index of the
 * whole input rather than from the incremental one. Both used to be read off
 * the caller's array: reversing the input changed the output of 4 of the 547
 * committed slices (measured 2026-09-06), and a survivor could take a route
 * owned by an entry further down — a 301 to the wrong vacancy.
 *
 * A merge is applied only when it provably preserves the component's whole
 * route union. Two histories can be too deep to fit the legacy previousSlugs
 * cap, and `promotePreviousSlugToLegacy` correctly refuses to drop the
 * overflow; measured on 2026-09-05, 9 of the 547 committed slices hit that
 * wall. A cap-refused component with a proven shared source identity is not
 * ambiguous: keep both payloads but move the duplicate route to its
 * deterministic alias. An identity-less or otherwise unproven component is
 * left exactly as it was: a duplicated route is an ambiguity, a lost route is
 * a 404 on an indexed URL, and this runs inside the crawler cron where a throw
 * would abort the whole archival step. Those residual duplicates stay visible
 * to `assertNoDuplicateRoutesWithin`.
 *
 * A component never mixes an entry that NAMES its source posting (url,
 * `sourceIdentity` or the `sourceIdentityHistory` an earlier merge left) with
 * one that names none. The survivor is chosen by expiredAt and then by slug,
 * never by evidence, so an identity-less member can become the payload every
 * real posting of the component collapses onto. Measured on the Rittmeyer
 * archive at 1c37bfda6c2d (2026-11-09): an identity-less record carrying the
 * Vitrea slugs of another company's old archive won the slug tie-break, the
 * "Sales Project Engineer (a) Ticino" posting collapsed onto it, and the
 * re-listed active row then inherited the Vitrea slug from the archive — its
 * indexed Rittmeyer URL became an unverified stub. Such an entry keeps its
 * routes (a lost route is a 404) and still counts as "somebody else's" holder
 * in the anti-theft check below, so no survivor can gain one of its routes.
 * Two legacy entries that BOTH lack an identity still collapse as before: there
 * is no posting for either of them to contaminate, and the retired-alias
 * repairs this function exists for are almost all of that shape.
 */
function collapseDuplicateRouteEntriesOnce(
  entries,
  { source = 'expired-archive-dedup' } = {},
  routeKeys = createExpiredRouteKeys(),
) {
  // Every route an entry holds, namespaced by company. Used to decide whether
  // a route a survivor would GAIN is already somebody else's.
  const namespaced = (entry) => (entry?.companyKey
    ? Array.from(routeKeys.of(entry), (route) => `${entry.companyKey}::${route}`)
    : []);
  // The routes an entry may MERGE through. The companyKey namespace is what
  // keeps two companies apart (a component never spans two companyKeys); the
  // identity class is what keeps an unattributable record from dictating the
  // survivor payload of a real posting (see the docblock above).
  const identityClasses = new Map();
  const identityClass = (entry) => {
    let cls = identityClasses.get(entry);
    if (!cls) {
      cls = archiveRecordSourceIdentities(entry).size > 0 ? 'named' : 'unnamed';
      identityClasses.set(entry, cls);
    }
    return cls;
  };
  const mergeRoutesOfClass = (entry, cls) => (entry?.companyKey
    ? Array.from(routeKeys.of(entry), (route) => `${entry.companyKey}::${cls}::${route}`)
    : []);
  const mergeRoutes = (entry) => mergeRoutesOfClass(entry, identityClass(entry));
  const otherClass = (entry) => (identityClass(entry) === 'named' ? 'unnamed' : 'named');
  let identityRefused = 0;
  // Entries are visited in a CANONICAL order, not the caller's. The collapse is
  // greedy — each entry is merged onto the component it already conflicts with —
  // so the order the conflicts arrive in decides which merges are attempted and
  // which are refused. Reading that order off the input made the result depend
  // on it: reversing the input changed the output of 4 of the 547 committed
  // slices (measured 2026-09-06), and `archiveRemovedJobsToSlice`,
  // `cleanup-jobs` and `backfill-*` do not all hand over the same order. Newest
  // first matches the survivor rule below (the most recently expired payload
  // wins); the slug/companyKey/payload tie-breaks keep two records expired in
  // the same millisecond from swapping roles.
  const input = [...entries].sort(compareArchiveEntries);
  const out = [];
  const owners = new Map();
  // The incremental index below answers "which SURVIVING entry holds this
  // route?" — it only ever knows the entries already processed. That is the
  // right answer for resolving a component, but the wrong one for the
  // anti-theft check further down, which asks "is this route somebody else's?"
  // and must count the entries still ahead in the input too. Answering it from
  // the incremental index made the result depend on input order: a survivor
  // that gained, via `promotePreviousSlugToLegacy`, a route belonging to a
  // later entry saw the route as free and stole it (a 301 to the wrong
  // vacancy). Measured on 2026-09-06, 4 of the 547 committed slices collapsed
  // differently when the input was reversed. This pre-pass indexes every
  // namespaced route of every input entry ONCE — O(n), never rebuilt, so the
  // complexity contract on `keep()` below still holds.
  const claimants = new Map();
  for (const entry of input) {
    for (const route of namespaced(entry)) {
      let holders = claimants.get(route);
      if (!holders) claimants.set(route, (holders = new Set()));
      holders.add(entry);
    }
  }
  // A survivor is a clone, absent from the pre-pass index, so a component
  // member cannot be matched against it by identity. Track which INPUT entries
  // each surviving record represents: that is what "my own component" means
  // once records start merging.
  const origins = new Map();
  let collapsed = 0;
  let slugsTransferred = 0;
  let unmergeable = 0;
  let capRefused = 0;
  // The post-collapse repair must not infer a global mode from this counter:
  // another same-identity component can be unmergeable for heldByOthers and
  // must retain its routes unchanged. Keep the exact component references and
  // route keys from each cap refusal so the next stage can scope the fallback.
  const capRefusedScopes = [];
  // The index is maintained incrementally, never rebuilt: this runs over the
  // ~30k-entry aggregate archive, where a full rebuild per entry would be
  // quadratic. An entry whose merge was refused is kept in `out` but claims no
  // route, so a later entry cannot try (and fail) to collapse onto it again.
  const keep = (entry, { claimsRoutes = true, represents = [entry], routes = null } = {}) => {
    out.push(entry);
    origins.set(entry, new Set(represents));
    if (claimsRoutes) for (const route of routes ?? mergeRoutes(entry)) owners.set(route, entry);
  };

  for (const entry of input) {
    // A shared route with an entry of the other identity class is left as it
    // is: counted here so the refusal is visible in the archive reports.
    if (mergeRoutesOfClass(entry, otherClass(entry)).some((route) => owners.has(route))) {
      identityRefused += 1;
    }
    const entryRoutes = mergeRoutes(entry);
    const claimed = new Set(entryRoutes.map((route) => owners.get(route)).filter(Boolean));
    if (claimed.size === 0) {
      keep(entry, { routes: entryRoutes });
      continue;
    }
    // One entry can bridge several previously separate records through
    // different locale/history routes: collapse the whole connected component
    // onto the most recently expired payload.
    const component = [...claimed, entry].sort(compareArchiveEntries);
    const required = new Set(component.flatMap(namespaced));
    const survivor = structuredClone(component[0]);
    const componentOrigins = new Set();
    for (const member of component) {
      for (const origin of origins.get(member) ?? [member]) componentOrigins.add(origin);
    }
    let transferred = 0;
    let merged = true;
    try {
      for (const removed of component) {
        if (removed === component[0]) continue;
        mergeSourceIdentityHistory(survivor, removed);
        transferred += transferSlugHistory(survivor, removed, source, { allowDistinctRouteOwnership: true });
      }
    } catch (error) {
      // Only the legacy-bucket cap refusal is an expected outcome. Anything
      // else is a defect in the entry or in this code, and swallowing it would
      // make the component silently `unmergeable` — indistinguishable from a
      // legitimate refusal, and invisible in the cron log. The refusal is
      // recognised by TYPE, not by its message: the wording is a log string
      // that no gate protects, so a reword would abort the whole archival step
      // and an unrelated defect that happened to match would be swallowed.
      if (isRouteOwnershipMergeRefusal(error)) {
        merged = false;
      } else if (isLegacyRouteCapRefusal(error)) {
        merged = false;
        capRefused += 1;
        capRefusedScopes.push({
          entries: new Set(component),
          routes: new Set(component.flatMap((member) => [...routeKeys.of(member)])),
        });
      } else {
        throw error;
      }
    }
    if (merged) {
      const served = new Set(namespaced(survivor));
      // A gained route is free only if nobody else holds it — neither an
      // already-surviving record (incremental index) nor an input entry not yet
      // processed (pre-pass index). Consulting only the first made the verdict
      // depend on where the other holder happened to sit in the input.
      const heldByOthers = (route) => {
        if (owners.has(route)) return true;
        for (const holder of claimants.get(route) ?? []) {
          if (!componentOrigins.has(holder)) return true;
        }
        return false;
      };
      // `promotePreviousSlugToLegacy` moves a slug out of its per-locale bucket
      // into flat `previousSlugs`, which the SEO bridge serves under EVERY
      // locale prefix. The survivor can therefore gain routes neither original
      // entry served — and one of those may already belong to a third record.
      // Requiring the union is not enough: the gained routes must be free.
      merged = [...required].every((route) => served.has(route))
        && [...served].every((route) => required.has(route) || !heldByOthers(route));
    }
    if (!merged) {
      unmergeable += 1;
      keep(entry, { claimsRoutes: false });
      continue;
    }
    for (let index = out.length - 1; index >= 0; index -= 1) {
      if (!claimed.has(out[index])) continue;
      for (const route of mergeRoutes(out[index])) owners.delete(route);
      origins.delete(out[index]);
      out.splice(index, 1);
    }
    slugsTransferred += transferred;
    collapsed += component.length - 1;
    // Safe to re-add wholesale: the survivor was accepted only after proving it
    // serves the component's entire route union, so it re-claims every route
    // just deleted plus its own.
    keep(survivor, { represents: componentOrigins });
  }

  // A survivor is pushed at the position of the OLDEST member of its component
  // while carrying the NEWEST payload, so collapsing scrambles the expiredAt
  // ordering the callers rely on: `assemble-jobs-dataset` and `cleanup-jobs`
  // both `slice(0, EXPIRED_JOBS_CAP)` and document that cut as "the 5000 most
  // recent". Without this re-sort, 350 of the entries that belong in that
  // window fall past index 5000 and are dropped — the soft landings of the
  // jobs that expired last, i.e. the URLs Google indexed most recently.
  return {
    entries: out.sort(compareArchiveEntries),
    collapsed,
    slugsTransferred,
    unmergeable,
    capRefused,
    identityRefused,
    capRefusedScopes,
  };
}

/**
 * The legacy-route cap can make a component unmergeable for one pass while a
 * different component is still removable. Removing that other component may
 * make the first component mergeable on the next pass, so every archive
 * writer must receive a fixed point rather than a merely sorted intermediate.
 *
 * Eight passes is the measured upper bound for the committed fixtures and is
 * deliberately finite: a cycle or a newly introduced non-convergent merge is
 * a correctness failure, not a reason to churn a large archive indefinitely.
 */
export const MAX_COLLAPSE_PASSES = 8;

/**
 * Hash an archive without materialising its complete JSON representation.
 *
 * The aggregate archive is already larger than V8's maximum string length.
 * `JSON.stringify(entries)` therefore throws before the first collapse pass,
 * even with ample heap. Feeding the same array framing and per-entry JSON to
 * SHA-256 keeps the fixed-point/cycle comparison order-sensitive while
 * bounding every intermediate string to one archive record.
 */
function archiveEntriesSignature(entries) {
  const hash = createHash('sha256');
  hash.update('[');
  for (let index = 0; index < entries.length; index += 1) {
    if (index > 0) hash.update(',');
    hash.update(JSON.stringify(entries[index]) ?? 'null');
  }
  hash.update(']');
  return hash.digest('hex');
}

export function collapseDuplicateRouteEntries(entries, options = {}) {
  // `collapseDuplicateRouteEntriesOnce` never writes to its input and asks for a
  // survivor's keys only once its history is complete, so one set of keys serves
  // every pass.
  const routeKeys = createExpiredRouteKeys();
  const routeRepair = repairExpiredRoutesWithinArchiveObserved(entries, options, null, routeKeys);
  let current = entries;
  // The initial state is hashed only when a pass needs it. Nothing mutates a
  // record between here and the first mutation of the post-collapse repair
  // (`collapseDuplicateRouteEntriesOnce` clones its survivors and never writes
  // to its input), so the hash is taken just before that repair first writes.
  let currentSignature = null;
  const seenSignatures = new Set();
  const hashInitialState = () => {
    if (currentSignature !== null) return;
    currentSignature = archiveEntriesSignature(current);
    seenSignatures.add(currentSignature);
  };
  let collapsed = 0;
  let slugsTransferred = 0;
  let firstPassCapRefused = 0;
  let repairedRoutes = routeRepair.repairedRoutes;
  const repairDetails = [...routeRepair.details];

  for (let pass = 0; pass < MAX_COLLAPSE_PASSES; pass += 1) {
    const result = collapseDuplicateRouteEntriesOnce(current, options, routeKeys);
    const { capRefusedScopes = [], ...resultSummary } = result;
    if (pass === 0) firstPassCapRefused = result.capRefused;
    collapsed += result.collapsed;
    slugsTransferred += result.slugsTransferred;

    // Collapsing a component can transfer a route from one survivor to
    // another. That transfer is route-preserving for the component, but it
    // can expose a distinct archive posting that now owns the same route as
    // the survivor. Repair the post-collapse state before deciding that the
    // archive reached a fixed point; otherwise the first writer pass can
    // persist a slice that a second read immediately changes again.
    let repairMutated = false;
    // On the first pass, a collapse that merged and refused nothing returns the
    // very records the initial repair just left untouched, and the options below
    // reduce to the initial ones: the repair is a deterministic function of its
    // records and options, so repeating it can only repeat its no-op.
    const repeatsInitialRepair = pass === 0
      && routeRepair.changed === 0
      && result.collapsed === 0
      && result.capRefused === 0
      && !options.repairSharedIdentityCollisions;
    const postCollapseRepair = repeatsInitialRepair
      ? { repairedRoutes: 0, details: [] }
      : repairExpiredRoutesWithinArchiveObserved(result.entries, {
        ...options,
        // A cap refusal is non-destructive only while the component remains
        // route-unique. Shared source identity normally permits a merge, but
        // when that merge is refused the residual duplicate needs the same
        // deterministic alias fallback as every other proven collision.
        repairSharedIdentityCollisions: options.repairSharedIdentityCollisions === true
          || result.capRefused > 0,
        repairSharedIdentityCollisionScopes: options.repairSharedIdentityCollisions === true
          ? options.repairSharedIdentityCollisionScopes
          : capRefusedScopes,
      }, () => {
        repairMutated = true;
        hashInitialState();
      }, routeKeys);
    repairedRoutes += postCollapseRepair.repairedRoutes;
    if (repairDetails.length < 20) {
      repairDetails.push(...postCollapseRepair.details.slice(0, 20 - repairDetails.length));
    }

    // Two passes need no hash to be recognised as the fixed point.
    //  - `settled`: nothing merged, nothing refused and nothing repaired, so the
    //    pass handed back the same records, only in canonical order. The next
    //    pass would sort that same sequence, repeat this very pass and return it.
    //    A refused component is excluded: replaying it would record its
    //    slug-journal events again.
    //  - `unchanged`: nothing merged and nothing repaired, and the very same
    //    records came back in the very same order, so the archive is
    //    byte-for-byte what the last signature (or the initial state) described.
    const noMerge = !repairMutated && result.collapsed === 0;
    //    Never on the last pass: a pass that only reorders must still reach the
    //    signature comparison there, because that is what raises the
    //    non-convergence error. The guard keeps that exception identical.
    //    Nor can `settled` hide a "cycle detected": a pass that merges, refuses
    //    and repairs nothing leaves the sorted state T as a fixed point of the
    //    deterministic pass, so if T had already been seen, the pass started
    //    from T would have returned T and the cycle would have closed there.
    const settled = noMerge && result.unmergeable === 0 && result.capRefused === 0
      && pass < MAX_COLLAPSE_PASSES - 1;
    const unchanged = noMerge
      && result.entries.length === current.length
      && result.entries.every((record, index) => record === current[index]);
    let nextSignature = null;
    if (!settled && !unchanged) {
      hashInitialState();
      nextSignature = archiveEntriesSignature(result.entries);
    }
    if (settled || unchanged || nextSignature === currentSignature) {
      return {
        ...resultSummary,
        collapsed,
        slugsTransferred,
        // Preserve the pre-fixpoint meaning used by the archive reports:
        // this is the number refused by the first canonical pass. The final
        // pass is exposed separately for convergence diagnostics.
        capRefused: firstPassCapRefused,
        finalCapRefused: result.capRefused,
        repairedRoutes,
        repairDetails,
      };
    }

    if (seenSignatures.has(nextSignature)) {
      throw new Error(
        `expired archive route collapse did not converge: cycle detected after ${pass + 1} pass(es)`,
      );
    }
    seenSignatures.add(nextSignature);
    current = result.entries;
    currentSignature = nextSignature;
  }

  throw new Error(
    `expired archive route collapse did not converge after ${MAX_COLLAPSE_PASSES} passes`,
  );
}
