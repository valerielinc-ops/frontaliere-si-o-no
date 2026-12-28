/**
 * Informational audit of the title Google can read from final JobPosting HTML.
 *
 * The caller supplies a page-to-source-job resolver and a reader for final
 * built HTML. This module retains only aggregate counters: no title, URL,
 * slug, employer, location, or page body is returned or written here.
 * Missing/source-copy/truncated titles are counted separately from translated
 * titles. The report has no threshold and never changes JobPosting coverage.
 */
import { extractJobPostingsFromHtml } from './active-jobposting-coverage.mjs';
import { localizedJobDisplayTitle, localizedJobTitleResolution } from './job-title-identity.mjs';
import { titleRepairDetectorVerdict, titleRepairSourceLang } from './untranslated-title-repair.mjs';

const LOCALES = Object.freeze(['de', 'en', 'fr', 'it']);
const LOCALE_SET = new Set(LOCALES);

function localeKey(value) {
  return String(value || '').trim().toLowerCase().split(/[-_]/)[0];
}

function emptyCounts() {
  return {
    activePages: 0,
    eligibleTranslated: 0,
    excludedSourceLocale: 0,
    excludedUntranslated: 0,
    excludedTruncated: 0,
    unknown: 0,
  };
}

/**
 * Classify one final built page without retaining the serialized title.
 * A title that differs from the source job's render resolver is unknown: the
 * mapping or final markup cannot be proven from this input alone.
 */
export function classifyFinalJobPostingTitle({ html, job, locale } = {}) {
  const targetLocale = localeKey(locale);
  if (!LOCALE_SET.has(targetLocale) || !job || typeof job !== 'object') return 'unknown';

  const postings = extractJobPostingsFromHtml(html);
  if (postings.length !== 1) return 'unknown';
  const finalTitle = typeof postings[0]?.title === 'string' ? postings[0].title.trim() : '';
  if (!finalTitle) return 'unknown';

  if (localeKey(titleRepairSourceLang(job)) === targetLocale) return 'excludedSourceLocale';

  const resolution = localizedJobTitleResolution(job, targetLocale);
  if (resolution.reason === 'truncated') return 'excludedTruncated';
  if (resolution.reason === 'missing') return 'excludedUntranslated';

  const expectedTitle = String(localizedJobDisplayTitle(job, targetLocale) || '').trim();
  if (!expectedTitle || finalTitle !== expectedTitle) return 'unknown';

  const verdict = titleRepairDetectorVerdict({ job, locale: targetLocale, title: finalTitle });
  if (verdict?.untranslated === true) return 'excludedUntranslated';
  if (verdict?.untranslated !== false) return 'unknown';
  return 'eligibleTranslated';
}

/**
 * Read pages listed by the active-JobPosting sidecar and return only aggregate
 * counters. `jobForPage` must return null when a route is absent or ambiguous.
 */
export function auditFinalJobPostingTitles({ sidecar, readPage, jobForPage } = {}) {
  const pages = Array.isArray(sidecar?.pages) ? sidecar.pages : [];
  const totals = emptyCounts();
  const byLocale = Object.fromEntries(LOCALES.map((locale) => [locale, emptyCounts()]));

  for (const page of pages) {
    const locale = localeKey(page?.locale);
    const bucket = byLocale[locale];
    totals.activePages += 1;
    if (bucket) bucket.activePages += 1;

    const html = typeof readPage === 'function' ? readPage(page?.path) : null;
    const job = typeof jobForPage === 'function' ? jobForPage(page) : null;
    const outcome = html === null
      ? 'unknown'
      : classifyFinalJobPostingTitle({ html, job, locale });
    if (Object.hasOwn(totals, outcome) && outcome !== 'activePages') totals[outcome] += 1;
    else totals.unknown += 1;
    if (bucket) {
      if (Object.hasOwn(bucket, outcome) && outcome !== 'activePages') bucket[outcome] += 1;
      else bucket.unknown += 1;
    }
  }

  return {
    schemaVersion: 1,
    scope: 'final-jobposting-title-locale',
    generatedAtUtc: new Date().toISOString(),
    input: {
      sidecarPageListMatchesTotal: Number(sidecar?.total) === pages.length,
      expectedPopulationMatches: sidecar?.expectedTotal == null
        || Number(sidecar.expectedTotal) === Number(sidecar.total),
    },
    totals,
    byLocale,
  };
}
