import { newJobFirstSeenIso, renderNewJobsSitemapEntry } from '../../scripts/lib/new-jobs-sitemap.mjs';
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

export type PendingJobSitemapContentDiagnostic =
  'titleWouldExclude' | 'sourceDescription' | 'otherDescription' | 'shortDescription';

export function isPendingJobLocaleContentEligible(
  job: ActiveJobSitemapCandidate,
  locale: ActiveJobSitemapLocale,
  source: ActiveJobSitemapLocale,
  recordDiagnostic?: (reason: PendingJobSitemapContentDiagnostic) => void,
): boolean {
  // A translation cannot qualify a posting whose source text is too thin.
  if (sourceLocaleDescriptionWordCount(job, source) < MIN_SITEMAP_DESCRIPTION_WORDS) {
    recordDiagnostic?.('shortDescription');
    return false;
  }
  if (locale === source) return true;

  const description = String(job.descriptionByLocale?.[locale] || '').replace(/<[^>]+>/g, ' ').trim();
  if (contentWordCount([description]) < MIN_SITEMAP_DESCRIPTION_WORDS) {
    recordDiagnostic?.('shortDescription');
    return false;
  }

  const sourceValue = String(job.descriptionByLocale?.[source] || job.description || '').replace(/<[^>]+>/g, ' ');
  const detected = detectTextLocale(description, '');
  if (normalizeLocalizedValue(description) === normalizeLocalizedValue(sourceValue) || detected.lang === source) {
    recordDiagnostic?.('sourceDescription');
    return false;
  }
  // Require positive language evidence. The 0.15 margin retained all 321
  // sampled matching bodies with at least 50 words across the four locales.
  if (detected.lang !== locale || detected.confidence < 0.15) {
    recordDiagnostic?.('otherDescription');
    return false;
  }

  // Count pages whose titles would have failed the former rule, without
  // making title detection part of sitemap eligibility.
  const title = job.titleByLocale?.[locale];
  if (recordDiagnostic && (!String(title || '').trim() || shouldDropLocalizedValue({
    value: title,
    locale,
    sourceLocale: source,
    sourceValue: undefined,
    minCharsForDetection: 8,
    minConfidence: 0.55,
    detect: detectJobTitleLocaleDetails,
  }))) recordDiagnostic('titleWouldExclude');

  return true;
}

export function isActiveJobSitemapGroupCandidate(job: ActiveJobSitemapCandidate): boolean {
  const source = pendingTranslationSourceLocale(job);
  return source === null
    ? isActiveJobSitemapEligible(job)
    : sourceLocaleDescriptionWordCount(job, source) >= MIN_SITEMAP_DESCRIPTION_WORDS;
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

export function buildNewJobSitemapRows(
  job: ActiveJobSitemapCandidate & { firstSeenAt?: unknown },
  regularPaths: ReadonlyMap<ActiveJobSitemapLocale, string>,
  pendingPaths: ReadonlyMap<ActiveJobSitemapLocale, string>,
  baseUrl: string,
  nowMs: number,
) {
  const lastmod = newJobFirstSeenIso(job, nowMs);
  const source = pendingTranslationSourceLocale(job);
  const sourceLocaleOnly = source !== null && source !== 'it';
  const paths = job.needsRetranslation === true ? pendingPaths : regularPaths;
  const listed = lastmod !== null && (sourceLocaleOnly ? paths.size > 0 : paths.has('it'));
  const alternates = listed && !sourceLocaleOnly ? activeJobSitemapAlternates(paths, null, baseUrl) : [];
  const rows = listed ? [...paths.values()].map((path) => {
    const loc = baseUrl + path;
    return { loc, block: renderNewJobsSitemapEntry({ loc, alternates, lastmod }) };
  }) : [];
  return { lastmod, sourceLocaleOnly, rows };
}

/** Marker for locale shards whose group has no Italian entry in the legacy sitemap. */
export const NO_ITALIAN_JOB_SITEMAP_CHANGEFREQ = 'daily';

/** Keep the existing 72-hour sitemap eligibility rule. */
export function isNewJobLocaleSitemapEligible(
  job: ActiveJobSitemapCandidate,
  locale: ActiveJobSitemapLocale,
): boolean {
  const source = pendingTranslationSourceLocale(job);
  if (source === null) return isActiveJobSitemapEligible(job);
  if (sourceLocaleDescriptionWordCount(job, source) < MIN_SITEMAP_DESCRIPTION_WORDS) return false;
  return source === 'it' || locale === source;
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
  recordPendingContentDiagnostic?: (reason: PendingJobSitemapContentDiagnostic) => void;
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
    : isPendingJobLocaleContentEligible(job, locale, source, decision.recordPendingContentDiagnostic);
}
