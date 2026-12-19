import {
  detectJobTitleLocaleDetails,
  detectTextLocale,
  normalizeLocalizedValue,
  shouldDropLocalizedValue,
} from '../../scripts/lib/job-locale-utils.mjs';

export interface ActiveJobSitemapCandidate {
  titleByLocale?: Partial<Record<ActiveJobSitemapLocale, unknown>> | null;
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

const LOCALES: readonly ActiveJobSitemapLocale[] = ['it', 'en', 'de', 'fr'];

export function pendingTranslationSourceLocale(
  job: ActiveJobSitemapCandidate,
): ActiveJobSitemapLocale | null {
  if (job.needsRetranslation !== true) return null;
  return LOCALES.find((locale) => locale === (job.sourceLang || 'it')) ?? null;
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

export function isPendingJobLocaleContentEligible(
  job: ActiveJobSitemapCandidate,
  locale: ActiveJobSitemapLocale,
  source: ActiveJobSitemapLocale,
): boolean {
  if (locale === source) {
    return sourceLocaleDescriptionWordCount(job, source) >= MIN_SITEMAP_DESCRIPTION_WORDS;
  }
  const title = job.titleByLocale?.[locale];
  const description = String(job.descriptionByLocale?.[locale] || '').trim();
  if (!String(title || '').trim() || contentWordCount([description]) < MIN_SITEMAP_DESCRIPTION_WORDS) return false;

  // A shared short title can be legitimate. Require the detector's evidence
  // of the wrong language without treating equality with the source as proof.
  if (shouldDropLocalizedValue({
    value: title,
    locale,
    sourceLocale: source,
    sourceValue: undefined,
    minCharsForDetection: 8,
    minConfidence: 0.55,
    detect: detectJobTitleLocaleDetails,
  })) return false;

  const sourceValue = job.descriptionByLocale?.[source] || job.description;
  const substantial = description.length >= 120 && normalizeLocalizedValue(description) !== normalizeLocalizedValue(sourceValue);
  return !shouldDropLocalizedValue({
    value: description,
    locale,
    sourceLocale: source,
    sourceValue,
    minCharsForDetection: substantial ? 200 : 80,
    minConfidence: substantial ? 0.70 : 0.25,
    checkScoreRatio: substantial,
    detect: (value, fallback) => {
      const detected = detectTextLocale(value, fallback);
      return detected.lang === source ? detected : { ...detected, lang: locale };
    },
  });
}

export function isActiveJobSitemapGroupCandidate(job: ActiveJobSitemapCandidate): boolean {
  const source = pendingTranslationSourceLocale(job);
  return source === null
    ? isActiveJobSitemapEligible(job)
    : LOCALES.some((locale) => isPendingJobLocaleContentEligible(job, locale, source));
}

export function activeJobSitemapAlternates(
  localePaths: ReadonlyMap<ActiveJobSitemapLocale, string>,
  source: ActiveJobSitemapLocale | null,
  baseUrl: string,
): Array<{ hreflang: string; href: string }> {
  if (source !== null && localePaths.size < 2) return [];
  const alternates: Array<{ hreflang: string; href: string }> = [...localePaths]
    .map(([hreflang, path]) => ({ hreflang, href: baseUrl + path }));
  const defaultPath = localePaths.get('it') ?? (source && localePaths.get(source));
  if (defaultPath) alternates.push({ hreflang: 'x-default', href: baseUrl + defaultPath });
  return alternates;
}

/** Marker for locale shards whose group has no Italian entry in the legacy sitemap. */
export const NO_ITALIAN_JOB_SITEMAP_CHANGEFREQ = 'daily';

/** Keep the existing 72-hour sitemap eligibility rule. */
export function isNewJobLocaleSitemapEligible(
  job: ActiveJobSitemapCandidate,
  locale: ActiveJobSitemapLocale,
): boolean {
  if (isActiveJobSitemapEligible(job)) return true;
  const source = pendingTranslationSourceLocale(job);
  return source !== null && locale === source
    && sourceLocaleDescriptionWordCount(job, source) >= MIN_SITEMAP_DESCRIPTION_WORDS;
}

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
  const source = pendingTranslationSourceLocale(job);
  return source === null
    ? isActiveJobSitemapEligible(job)
    : isPendingJobLocaleContentEligible(job, locale, source);
}
