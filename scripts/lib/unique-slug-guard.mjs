/**
 * A crawl merge may not move a stored job onto a slug another job of the same
 * slice already uses. Two postings with one title get one slug from their
 * parser as soon as the place in it stops telling them apart («Ostschweiz» for
 * both); the build serves a path once, so the second page would not be emitted.
 *
 * The job goes back to the slug it had. When that one is taken too, or is one
 * the merge rightly left behind (a printed program value, `object-object`), it
 * gets the new slug with the suffix from its id that the other repairs use.
 *
 * Scope: ONE crawler. `merged` is one crawler's slice, so a slug shared with a
 * job of another crawler is not seen here (en/de/fr ones are settled at deploy
 * by locale-slug-route-claims.mjs), and a duplicate that no move of this merge
 * produced is left as it is.
 */
import {
  addPreviousSlugForLocale,
  buildLocaleSlugClaims,
  firstFreeLocaleSlug,
  slugifyLocalizedLabel,
} from './dedicated-crawler-common.mjs';
import { slugHasPlaceholderArtifact, stripPlaceholderArtifacts } from './placeholder-artifact.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];

/**
 * The base a suffix goes on: the slug itself, or, when it prints a program
 * value, one built from the posting's own words as the placeholder repair does.
 */
function suffixBase(job, locale, slug) {
  if (!slugHasPlaceholderArtifact(slug, job)) return slug;
  const words = [job.titleByLocale?.[locale] || job.title, job.company, job.addressLocality || job.location]
    .map((part) => stripPlaceholderArtifacts(part)).filter(Boolean).join(' ');
  return slugifyLocalizedLabel(words) || slug;
}

/**
 * @param {object} input
 * @param {any[]} input.stored the stored jobs that entered the merge
 * @param {any[]} input.merged the merge result, mutated in place
 * @param {(job: any) => string} input.keyOf the merge identity
 * @returns {number} locale slugs changed
 */
export function keepSlugsUnique({ stored, merged, keyOf }) {
  const ownerOf = (job) => String(job.id || keyOf(job));
  const storedByKey = new Map(stored.map((job) => [keyOf(job), job]).filter(([key]) => key));
  const beforeOf = (job, locale) => storedByKey.get(keyOf(job))?.slugByLocale?.[locale];
  // Built on the first suffix only: almost every merge needs none.
  let claims = null;
  let changed = 0;
  for (const locale of LOCALES) {
    const uses = new Map();
    const count = (slug, step) => {
      const total = (uses.get(slug) || 0) + step;
      if (total > 0) uses.set(slug, total);
      else uses.delete(slug);
    };
    for (const job of merged) {
      if (job.slugByLocale?.[locale]) count(job.slugByLocale[locale], 1);
    }
    const move = (job, next) => {
      const slug = job.slugByLocale[locale];
      job.slugByLocale[locale] = next;
      if (job.slug === slug) job.slug = next;
      count(slug, -1);
      count(next, 1);
      changed += 1;
    };
    // Read before anything changes, so every mover gets the chance to go back.
    const movers = merged
      .filter((job) => {
        const slug = job.slugByLocale?.[locale];
        const before = beforeOf(job, locale);
        return slug && before && before !== slug && uses.get(slug) > 1;
      })
      .sort((a, b) => ownerOf(a).localeCompare(ownerOf(b)));
    const stuck = [];
    for (const job of movers) {
      const before = beforeOf(job, locale);
      if (uses.has(before) || slugHasPlaceholderArtifact(before, job)) {
        stuck.push(job);
        continue;
      }
      move(job, before);
      const history = job.previousSlugsByLocale?.[locale];
      if (history) job.previousSlugsByLocale[locale] = history.filter((entry) => entry !== before);
    }
    for (const job of stuck) {
      const slug = job.slugByLocale[locale];
      // The others may have gone back and left it free for this one.
      if (uses.get(slug) < 2) continue;
      const before = beforeOf(job, locale);
      claims ||= buildLocaleSlugClaims(merged.map((row) => ({ ...row, id: ownerOf(row) })));
      move(job, firstFreeLocaleSlug(claims, locale, suffixBase(job, locale, slug), ownerOf(job)));
      // A slug another job holds now is that job's, not this one's history.
      if (slugHasPlaceholderArtifact(before, job)) addPreviousSlugForLocale(job, locale, before);
    }
  }
  return changed;
}
