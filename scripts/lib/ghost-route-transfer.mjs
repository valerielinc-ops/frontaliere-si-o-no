/**
 * Route bookkeeping for the assembler's ghost pass (`reconcileGhostExpired`).
 *
 * Three rules:
 *  - no route at all moves unless both records declare for themselves a posting
 *    that nobody else declares differently (merge history, raw ids and
 *    fragment-less URL keys only find the candidate);
 *  - per-locale history moves to an active job only on proof that both records
 *    are the same single posting, from the identity each declares for ITSELF;
 *  - nothing is ever evicted to make room. What does not fit stays on the
 *    archive record, which the caller then keeps;
 *  - so does an old address of a town that neither record knows (#23573).
 */
import {
  addPreviousSlugForLocale,
  promotePreviousSlugToLegacy,
  DEFAULT_PREV_SLUG_CAP,
  LEGACY_PREV_SLUGS_CAP,
} from './dedicated-crawler-common.mjs';
import { localeRouteKeys } from './expired-jobs-archive.mjs';
import {
  jobDetailOwnershipPathsFor,
  jobDetailOwnershipRouteClaimsFor,
} from './published-slug-stability.mjs';
import { namesTownOfNeither } from './other-town-addresses.mjs';
import {
  hasSinglePostingToken, ownPostingIdentities, postingIdentityRouteKey,
} from './single-posting-identity.mjs';

export { hasSinglePostingToken, ownPostingIdentities } from './single-posting-identity.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];
const SOURCE = 'assemble-jobs-dataset.reconcileGhostExpired';

/** Title, company and location: what every declarer of one posting must share. */
export function postingMetadataKey(job) {
  // JSON, not a joined string: a delimiter inside a field must not merge two tuples.
  return JSON.stringify([job.title, job.company, job.location].map((value) => (value || '').toLowerCase().trim()));
}

/**
 * Index who declares each identity, across the active and archived corpus. Both
 * answers need one identity the two records declare for themselves, with
 * `active` as its only active declarer.
 *  - `sameDeclaredPosting`: enough to move current and flat slugs. A trailing
 *    slash may differ, and no third title, company or location may declare the
 *    identity (the two records may differ: a title in another language).
 *  - `sameSinglePosting`: needed for per-locale history. Every declarer has the
 *    same title, company and location, and the identity is written identically
 *    and carries a single-posting token.
 */
export function createPostingProof(activeJobs, archivedJobs) {
  const declarers = new Map();
  const register = (record, isActive) => {
    for (const key of new Set([...ownPostingIdentities(record)].map(postingIdentityRouteKey))) {
      let entry = declarers.get(key);
      if (!entry) declarers.set(key, entry = { actives: 0, keys: new Set() });
      if (isActive) entry.actives += 1;
      entry.keys.add(postingMetadataKey(record));
    }
  };
  for (const job of activeJobs) register(job, true);
  for (const job of archivedJobs) register(job, false);

  const soleActive = (key) => (declarers.get(key)?.actives === 1 ? declarers.get(key) : null);

  return {
    sameDeclaredPosting(archived, active) {
      const activeKeys = new Set([...ownPostingIdentities(active)].map(postingIdentityRouteKey));
      const pair = new Set([postingMetadataKey(archived), postingMetadataKey(active)]);
      return [...ownPostingIdentities(archived)].map(postingIdentityRouteKey).some((key) => {
        const entry = activeKeys.has(key) && soleActive(key);
        return Boolean(entry) && [...entry.keys].every((metadata) => pair.has(metadata));
      });
    },
    sameSinglePosting(archived, active) {
      const activeIdentities = ownPostingIdentities(active);
      return [...ownPostingIdentities(archived)].some((identity) => (
        activeIdentities.has(identity) && hasSinglePostingToken(identity)
          && soleActive(postingIdentityRouteKey(identity))?.keys.size === 1
      ));
    },
  };
}

function flatUnion(job, slug) {
  const union = new Set(Array.isArray(job.previousSlugs) ? job.previousSlugs : []);
  for (const values of Object.values(job.previousSlugsByLocale || {})) {
    if (Array.isArray(values)) for (const value of values) union.add(value);
  }
  union.add(slug);
  return union;
}

/**
 * Add one locale history route unless that would push another route out: either
 * the locale bucket or the flat union the helper keeps in sync is full.
 */
export function addGhostSlugWithoutEviction(job, locale, slug, source = SOURCE) {
  const bucket = job.previousSlugsByLocale?.[locale];
  if (Array.isArray(bucket) && !bucket.includes(slug) && bucket.length >= DEFAULT_PREV_SLUG_CAP) return false;
  if (flatUnion(job, slug).size > LEGACY_PREV_SLUGS_CAP) return false;
  addPreviousSlugForLocale(job, locale, slug, DEFAULT_PREV_SLUG_CAP, source);
  return true;
}

function isInSomeBucket(job, slug) {
  return LOCALES.some((locale) => job.previousSlugsByLocale?.[locale]?.includes(slug));
}

/**
 * Carry the ghost's flat-only slugs (locale unknown, served under all four) as
 * flat-only: banking them under one locale would drop the other three routes.
 */
function transferUnattributedSlugs(match, ghost, added) {
  const unattributed = new Set(
    (ghost.previousSlugs || []).filter((slug) => slug && !isInSomeBucket(ghost, slug)),
  );
  for (const slug of unattributed) {
    // Already attributed to a locale on the match: do not widen or narrow it.
    if (isInSomeBucket(match, slug) || namesTownOfNeither(slug, ghost, match)) continue;
    const routeTransferable = LOCALES.every((locale) => {
      const archivedOwnership = jobDetailOwnershipPathsFor(locale, slug, ghost, { expired: true });
      const activeOwnership = jobDetailOwnershipPathsFor(locale, slug, match, { expired: false });
      return Boolean(archivedOwnership && activeOwnership)
        && archivedOwnership.paths.every((route) => activeOwnership.paths.includes(route));
    });
    if (!routeTransferable) continue;
    const served = localeRouteKeys(match, { expired: false });
    const emittedEverywhere = LOCALES.every((locale) => {
      const ownership = jobDetailOwnershipPathsFor(locale, slug, match, { expired: false });
      return Boolean(ownership?.paths.length)
        && ownership.paths.every((route) => served.has(route));
    });
    if (emittedEverywhere) continue;
    if (flatUnion(match, slug).size > LEGACY_PREV_SLUGS_CAP) continue;
    promotePreviousSlugToLegacy(match, slug, LEGACY_PREV_SLUGS_CAP, SOURCE);
    added.add(slug);
  }
}

/** The ghost's live routes: its locale slugs, and the master slug when it is the Italian one. */
function currentRoutes(ghost) {
  const routes = Object.entries(ghost.slugByLocale || {}).filter(([locale]) => LOCALES.includes(locale));
  if (!ghost.slugByLocale?.it && ghost.slug) routes.push(['it', ghost.slug]);
  return routes;
}

/** Per-locale history. Only the proven path may call this. */
function historyRoutes(ghost, match) {
  return LOCALES.flatMap((locale) => (ghost.previousSlugsByLocale?.[locale] || [])
    .filter((slug) => !namesTownOfNeither(slug, ghost, match))
    .map((slug) => [locale, slug]));
}

/**
 * Copy a ghost's routes to its active match, each under its own locale, without
 * evicting anything. The caller has shown that both are one posting
 * (`sameDeclaredPosting`, or neither declares any identity). Current slugs and
 * flat-only slugs then travel; the per-locale history only when `proven`.
 * Without proof it is assigned to nobody, including its copies in the flat `previousSlugs` union. Returns the number of
 * distinct slugs added (one slug can fill several locale routes).
 */
export function mergeGhostRoutes(match, ghost, { proven = false } = {}) {
  const added = new Set();
  transferUnattributedSlugs(match, ghost, added);
  const heldRoutes = new Set(jobDetailOwnershipRouteClaimsFor(match, { expired: false })
    .filter((claim) => claim.resolved && claim.path)
    .map((claim) => claim.path));
  const routes = proven ? [...currentRoutes(ghost), ...historyRoutes(ghost, match)] : currentRoutes(ghost);
  for (const [locale, slug] of routes) {
    if (!slug) continue;
    const archivedOwnership = jobDetailOwnershipPathsFor(locale, slug, ghost, { expired: true });
    const ownership = jobDetailOwnershipPathsFor(locale, slug, match, { expired: false });
    if (
      !archivedOwnership
      || !ownership
      || archivedOwnership.paths.some((route) => !ownership.paths.includes(route))
      || ownership.paths.some((route) => heldRoutes.has(route))
    ) continue;
    if (addGhostSlugWithoutEviction(match, locale, slug)) {
      added.add(slug);
      for (const route of ownership.paths) heldRoutes.add(route);
    }
  }
  return added.size;
}

/**
 * Whether every route `record` serves is served by the active dataset: by its
 * match, or by the job a later ownership pass moved the route to. `activeRoutes`
 * is only asked for when the match alone does not cover the record.
 */
export function holdsEveryRoute(match, record, activeRoutes) {
  if (!match) return false;
  const recordClaims = jobDetailOwnershipRouteClaimsFor(record, { expired: true });
  const matchClaims = jobDetailOwnershipRouteClaimsFor(match, { expired: false });
  if (
    recordClaims.length === 0
    || recordClaims.some((claim) => !claim.resolved || !claim.path)
    || matchClaims.some((claim) => !claim.resolved || !claim.path)
  ) return false;
  const held = new Set(matchClaims.map((claim) => claim.path));
  const missing = recordClaims.map((claim) => claim.path).filter((route) => !held.has(route));
  if (missing.length === 0) return true;
  const everywhere = activeRoutes();
  return missing.every((route) => everywhere.has(route));
}
