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

/**
 * Whether the claimant's OWN canonical route for `slug` was served. A non-TI
 * job also answers `slugWasServed` for the legacy Ticino mirror of the same
 * slug, which belongs to whoever served it first, so that answer cannot decide
 * between claimants in different cantons.
 */
function ownRouteServed(slug, job) {
  const ledger = loadServedSlugLedger();
  if (!ledger) return false;
  const [canonicalPath] = jobDetailPathsFor('it', slug, job);
  return Boolean(canonicalPath) && ledger.has(canonicalPath);
}

/**
 * Order the postings that claim one plain route. The claimant whose own route
 * (its canton section) was served keeps it ahead of one whose route was not.
 * When both served it, the posting seen first keeps it and a later one takes
 * the suffix. When neither did (or the checkout has no ledger) the caller's
 * order stands.
 */
function compareRouteClaim(slug, left, right) {
  const leftServed = ownRouteServed(slug, left);
  const rightServed = ownRouteServed(slug, right);
  if (leftServed !== rightServed) return leftServed ? -1 : 1;
  if (!leftServed) return 0;
  const leftSeen = firstSeenMs(left);
  const rightSeen = firstSeenMs(right);
  if (leftSeen === rightSeen) return 0;
  return leftSeen < rightSeen ? -1 : 1;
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
    compareRouteClaim,
  });
  let marksCarried = 0;
  for (const { winner, loser } of result.duplicates) {
    marksCarried += carryForwardMarks(winner, loser);
  }
  return { ...result, marksCarried };
}
