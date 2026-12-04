import { carryForwardMarks } from './job-mark-persistence.mjs';
import { deduplicateJobsBySlug, deterministicDisambiguatedSlugs } from './job-slug-dedup.mjs';
import { slugWasServed } from './published-slug-stability.mjs';

function text(value) {
  return String(value ?? '').trim();
}

/**
 * The suffixed Italian slug `job` has already served, or null.
 *
 * A job keeps a suffix only if it is one this module minted for the job itself
 * (its persisted `slugByLocale.it` is a deterministic disambiguation of its own
 * title, company and place) and the served-URL ledger shows that route reached
 * a sitemap. The ledger is read only for jobs whose Italian slug already
 * differs from the base slug, and not at all when it is absent from the
 * checkout.
 */
function servedSuffixedSlug(job) {
  const persisted = text(job?.slugByLocale?.it);
  if (!persisted || persisted === text(job?.slug)) return null;
  if (!deterministicDisambiguatedSlugs(job).includes(persisted)) return null;
  return slugWasServed('it', persisted, job) === true ? persisted : null;
}

function firstSeenMs(job) {
  const parsed = Date.parse(text(job?.firstSeenAt) || text(job?.crawledAt));
  // A record with no first-seen evidence has not been persisted before: it is
  // the newest claimant.
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

/**
 * Order the postings that claim one plain route. Once the plain form has been
 * served, the posting seen first keeps it and a later one takes the suffix:
 * the newcomer's route is new, the established one never moves. A route that
 * was never served (or a checkout without the ledger) keeps the caller's
 * order.
 */
function compareRouteClaim(slug, left, right) {
  const leftSeen = firstSeenMs(left);
  const rightSeen = firstSeenMs(right);
  if (leftSeen === rightSeen) return 0;
  if (slugWasServed('it', slug, left) !== true) return 0;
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
