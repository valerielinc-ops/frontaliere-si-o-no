export interface ActiveJobSitemapCandidate {
  description?: unknown;
  descriptionByLocale?: Partial<Record<ActiveJobSitemapLocale, unknown>> | null;
  needsRetranslation?: unknown;
  sourceLang?: unknown;
}

export type ActiveJobSitemapLocale = 'it' | 'en' | 'de' | 'fr';

const MIN_SITEMAP_DESCRIPTION_WORDS = 50;

function contentWordCount(parts: unknown[]): number {
  return parts
    .map((part) => String(part || '').replace(/<[^>]+>/g, ' '))
    .join(' ')
    .split(/\s+/)
    .filter(Boolean).length;
}

export function isActiveJobSitemapEligible(job: ActiveJobSitemapCandidate): boolean {
  if (job.needsRetranslation === true && (job.sourceLang || 'it') !== 'it') return false;

  const wordCount = contentWordCount([
    job.descriptionByLocale?.it || job.description || '',
  ]);

  return wordCount >= MIN_SITEMAP_DESCRIPTION_WORDS;
}

const SOURCE_ONLY_LOCALES: readonly ActiveJobSitemapLocale[] = ['en', 'de', 'fr'];

/**
 * The only locale that may be listed while a job waits for its translation.
 *
 * A job flagged `needsRetranslation` whose own source language is not Italian
 * has no Italian body yet: the Italian page carries the source text. Its page
 * in the source language is the original text, nothing mixed, so that single
 * locale can be listed on its own; the other three stay out until the
 * translation lands and the flag drops. Returns null for every other job
 * (translated, or Italian-sourced: those follow `isActiveJobSitemapEligible`).
 */
export function pendingTranslationSourceLocale(
  job: ActiveJobSitemapCandidate,
): ActiveJobSitemapLocale | null {
  if (job.needsRetranslation !== true) return null;
  const source = String(job.sourceLang || 'it');
  return (SOURCE_ONLY_LOCALES as readonly string[]).includes(source)
    ? (source as ActiveJobSitemapLocale)
    : null;
}

/**
 * Same 50-word floor as the Italian group, measured on the source-language text
 * only: while the translation is pending the Italian copy is no evidence that
 * the page in the source language has enough text.
 */
function sourceLocaleDescriptionWordCount(
  job: ActiveJobSitemapCandidate,
  source: ActiveJobSitemapLocale,
): number {
  return contentWordCount([
    job.descriptionByLocale?.[source] || job.description || '',
  ]);
}

/**
 * Job-level gate for building a sitemap group at all: the regular Italian
 * group, or (while the translation is pending) the source-language-only group.
 * The per-locale decision (`isActiveJobLocaleSitemapEligible`) still has to
 * pass for every URL that is actually listed.
 */
export function isActiveJobSitemapGroupCandidate(job: ActiveJobSitemapCandidate): boolean {
  if (isActiveJobSitemapEligible(job)) return true;
  const source = pendingTranslationSourceLocale(job);
  return source !== null && sourceLocaleDescriptionWordCount(job, source) >= MIN_SITEMAP_DESCRIPTION_WORDS;
}

/** True when the job is listed only through its source language (pending translation). */
export function isActiveJobSourceLocaleOnly(job: ActiveJobSitemapCandidate): boolean {
  return pendingTranslationSourceLocale(job) !== null && !isActiveJobSitemapEligible(job);
}

/**
 * `<changefreq>` of a source-language-only shard entry. Such an entry has no
 * Italian twin in `sitemap-jobs.xml` and no hreflang annotation left (a group
 * of one is degenerate and the reciprocity sanitizer strips it), so a
 * reconciler that rebuilds the active allowlist from the written files
 * (rehydrated dist, cache hit) cannot tell it from a stale detail URL. The
 * value is the marker that lets it recognise the entry; regular detail
 * entries keep `weekly`.
 */
export const SOURCE_LOCALE_ONLY_CHANGEFREQ = 'daily';

export type ActiveJobSitemapExclusionReason = 'thinDescription';

/** Why a job gets no sitemap group at all (null when it has one). */
export function activeJobSitemapGroupExclusion(
  job: ActiveJobSitemapCandidate,
): ActiveJobSitemapExclusionReason | null {
  return isActiveJobSitemapGroupCandidate(job) ? null : 'thinDescription';
}

export interface ActiveJobLocaleIndexabilityDecision {
  canonicalUrl: string;
  effectiveCanonicalUrl: string;
  hasIndexableRenderedBody: boolean;
  sourceDetailWordCount: number;
}

/**
 * Decide whether one rendered locale is both indexable and sitemap-safe.
 *
 * The renderer and sitemap must call this same predicate. A job-level Italian
 * description proves that the listing can own an Italian sitemap group; it
 * does not prove that every translated page has enough source content or that
 * the page is self-canonical.
 */
export function isActiveJobLocaleIndexable(
  _job: ActiveJobSitemapCandidate,
  _locale: ActiveJobSitemapLocale,
  decision: ActiveJobLocaleIndexabilityDecision,
): boolean {
  if (decision.effectiveCanonicalUrl !== decision.canonicalUrl) return false;
  return decision.hasIndexableRenderedBody
    || decision.sourceDetailWordCount >= MIN_SITEMAP_DESCRIPTION_WORDS;
}

export function isActiveJobLocaleSitemapEligible(
  job: ActiveJobSitemapCandidate,
  locale: ActiveJobSitemapLocale,
  decision: ActiveJobLocaleIndexabilityDecision,
): boolean {
  if (!isActiveJobLocaleIndexable(job, locale, decision)) return false;
  if (isActiveJobSitemapEligible(job)) return true;
  // Pending translation of a non-Italian source: only the source-language
  // page is listed, and only if the source text clears the same word floor.
  const source = pendingTranslationSourceLocale(job);
  return source !== null
    && locale === source
    && sourceLocaleDescriptionWordCount(job, source) >= MIN_SITEMAP_DESCRIPTION_WORDS;
}
