/**
 * A crawl merge may not move a stored job onto a slug another job of the same
 * slice already uses. Two postings with one title get one slug from their
 * parser as soon as the place in it stops telling them apart («Ostschweiz» for
 * both); the build serves a path once, so the second page would not be emitted.
 * The job keeps the slug it had.
 */
const LOCALES = ['it', 'en', 'de', 'fr'];

/**
 * @param {object} input
 * @param {any[]} input.stored the stored jobs that entered the merge
 * @param {any[]} input.merged the merge result, mutated in place
 * @param {(job: any) => string} input.keyOf the merge identity
 * @returns {number} locale slugs put back
 */
export function keepSlugsUnique({ stored, merged, keyOf }) {
  const storedByKey = new Map(stored.map((job) => [keyOf(job), job]).filter(([key]) => key));
  let restored = 0;
  for (const locale of LOCALES) {
    const uses = new Map();
    for (const job of merged) {
      const slug = job.slugByLocale?.[locale];
      if (slug) uses.set(slug, (uses.get(slug) || 0) + 1);
    }
    // Decided on the counts of the merge result, so two jobs moving onto one
    // slug both stay where they were.
    for (const job of merged) {
      const slug = job.slugByLocale?.[locale];
      if (!slug || uses.get(slug) < 2) continue;
      const before = storedByKey.get(keyOf(job))?.slugByLocale?.[locale];
      if (!before || before === slug || uses.has(before)) continue;
      job.slugByLocale[locale] = before;
      if (job.slug === slug) job.slug = before;
      const history = job.previousSlugsByLocale?.[locale];
      if (history) job.previousSlugsByLocale[locale] = history.filter((entry) => entry !== before);
      restored += 1;
    }
  }
  return restored;
}
