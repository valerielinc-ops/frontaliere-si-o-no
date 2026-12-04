import { buildStableJobIdentity } from './job-identity.mjs';
import { carryForwardMarks } from './job-mark-persistence.mjs';
import { deduplicateJobsBySlug, deterministicDisambiguatedSlugs } from './job-slug-dedup.mjs';
import { jobDetailPathsFor, loadServedSlugLedger, slugWasServed } from './published-slug-stability.mjs';

function text(value) {
  return String(value ?? '').trim();
}

// The tail `disambiguateActiveSlug` appends: 10 hex digits of a sha256. Requiring
// a digit and a letter keeps a plain 10-digit number (a vendor id) or a word out.
const MINTED_SUFFIX_TAIL = /-(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{10}$/;

/**
 * The suffixed Italian slug `job` has already served, or null.
 *
 * Identity, not title: a job with a stable source identity (URL or vendor id)
 * whose persisted `slugByLocale.it` differs from its base slug and ends in a
 * minted suffix keeps that slug when the ledger shows the route was served.
 * The slug is not rebuilt from the current title, so a retitled posting keeps
 * the URL it serves. The ledger is read only for such a job, and not at all
 * when it is absent from the checkout.
 */
function servedSuffixedSlug(job) {
  const persisted = text(job?.slugByLocale?.it);
  if (!persisted || persisted === text(job?.slug)) return null;
  const identity = buildStableJobIdentity(job);
  if (!identity.startsWith('url:') && !identity.startsWith('id:')) return null;
  const mintedForThisJob = deterministicDisambiguatedSlugs(job).includes(persisted);
  if (!mintedForThisJob && !MINTED_SUFFIX_TAIL.test(persisted)) return null;
  return slugWasServed('it', persisted, job) === true ? persisted : null;
}

function firstSeenMs(job) {
  const parsed = Date.parse(text(job?.firstSeenAt) || text(job?.crawledAt));
  // A record with no first-seen evidence has not been persisted before: it is
  // the newest claimant.
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

// Per claimant and slug: its own canonical route, and whether it was served.
// Both are worked out once, on first use, not on every comparison of the sort,
// and only for the length of one dedup pass (the ledger can change between two).
function claimOf(claimCache, slug, job) {
  let bySlug = claimCache.get(job);
  if (!bySlug) {
    bySlug = new Map();
    claimCache.set(job, bySlug);
  }
  let claim = bySlug.get(slug);
  if (!claim) {
    claim = { path: jobDetailPathsFor('it', slug, job)[0] || '', served: undefined };
    bySlug.set(slug, claim);
  }
  return claim;
}

/**
 * Whether the claimant's OWN canonical route for `slug` was served. A non-TI
 * job also answers `slugWasServed` for the legacy Ticino mirror of the same
 * slug, which belongs to whoever served it first, so that answer cannot decide
 * between claimants in different cantons. The ledger (hundreds of MB on a full
 * checkout) is loaded here, on the first call that needs it.
 */
function ownRouteServed(claim) {
  if (claim.served === undefined) {
    const ledger = loadServedSlugLedger();
    claim.served = Boolean(ledger) && Boolean(claim.path) && ledger.has(claim.path);
  }
  return claim.served;
}

/**
 * Order the postings that claim one plain route. The claimant whose own route
 * (its canton section) was served keeps it ahead of one whose route was not.
 * When both served it, the posting seen first keeps it and a later one takes
 * the suffix. When neither did (or the checkout has no ledger) the caller's
 * order stands. Two claimants on the same route seen at the same moment (or
 * with no first-seen evidence at all) cannot be told apart by any of this, so
 * they never reach the ledger.
 */
function createRouteClaimComparator() {
  const claimCache = new WeakMap();
  return (slug, left, right) => {
    const leftClaim = claimOf(claimCache, slug, left);
    const rightClaim = claimOf(claimCache, slug, right);
    const leftSeen = firstSeenMs(left);
    const rightSeen = firstSeenMs(right);
    if (leftSeen === rightSeen && leftClaim.path === rightClaim.path) return 0;
    const leftServed = ownRouteServed(leftClaim);
    const rightServed = ownRouteServed(rightClaim);
    if (leftServed !== rightServed) return leftServed ? -1 : 1;
    if (!leftServed || leftSeen === rightSeen) return 0;
    return leftSeen < rightSeen ? -1 : 1;
  };
}

/**
 * Resolve the assembler's slug collisions without dropping distinct postings.
 * The posting that already served the plain route keeps it; distinct later
 * postings receive deterministic Italian routes, and a posting that already
 * serves such a suffixed route keeps it for as long as it exists. Confirmed
 * duplicate records retain the existing retranslation-mark handoff.
 */
export function deduplicateAssembledJobsBySlug(jobs) {
  const result = deduplicateJobsBySlug(jobs, {
    disambiguateFirst: false,
    establishedSlug: servedSuffixedSlug,
    compareRouteClaim: createRouteClaimComparator(),
  });
  let marksCarried = 0;
  for (const { winner, loser } of result.duplicates) {
    marksCarried += carryForwardMarks(winner, loser);
  }
  return { ...result, marksCarried };
}
