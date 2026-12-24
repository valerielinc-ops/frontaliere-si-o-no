/**
 * «Translate this slot again» for a published text in the wrong language that
 * the completeness predicate cannot see.
 *
 * Kept apart from translation-incomplete.mjs on purpose: `needsRetranslation`
 * takes a job out of the sitemap, the sector hubs and the job alerts, and these
 * pages are live and indexed. Nothing is flagged and nothing is unpublished:
 * the free local translation queue derives the slots from the stored text,
 * behind every new ad, and the published text stays until a checked
 * translation replaces it.
 */
import { functionWordLanguage } from './function-word-language.mjs';
import { normalizeJobLocale, sourceLocaleTextForTranslation } from './job-locale-utils.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];

/**
 * The language of the crawled description, which overrules a `sourceLang` that
 * says otherwise (a SECO ad filed `fr` with an Italian body).
 */
export function writtenSourceLang(job) {
  return functionWordLanguage(job?.description) || normalizeJobLocale(job?.sourceLang) || 'it';
}

/**
 * @param {object} job
 * @returns {{ locale: string, field: 'description', sourceLang: string }[]}
 */
export function languageRefreshSlots(job) {
  if (!job || job.localeMismatchSuppressed) return [];
  const sourceLang = writtenSourceLang(job);
  const wrong = LOCALES.filter((locale) => {
    if (locale === sourceLang) return false;
    const found = functionWordLanguage(job.descriptionByLocale?.[locale]);
    return found !== '' && found !== locale;
  });
  if (wrong.length === 0) return [];
  // A bilingual or unreadable source is not one to translate from.
  const source = sourceLocaleTextForTranslation({ ...job, sourceLang }, 'description');
  if (functionWordLanguage(source) !== sourceLang) return [];
  return wrong.map((locale) => ({ locale, field: 'description', sourceLang }));
}
