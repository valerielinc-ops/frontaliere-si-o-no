type TitleRecord = { title?: unknown; titleByLocale?: Record<string, unknown>; source?: unknown };
const nonblank = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;

/** The first argument is an exact alias match from the expired archive index.
 * GSC titles, source URLs and crawl/indexing signals alone are not job content:
 * sync-gsc-orphans also fills them by parsing the URL. Its cache/Wayback writers
 * preserve original localized titles and name the source explicitly.
 */
export function hasRecordedJobIdentity(archive?: TitleRecord | null, enriched?: TitleRecord | null): boolean {
  if (nonblank(archive?.title) || Object.values(archive?.titleByLocale || {}).some(nonblank)) return true;
  if (!Object.values(enriched?.titleByLocale || {}).some(nonblank) || !Array.isArray(enriched?.source)) return false;
  // The historical prefix matcher can pick another posting. Only the exact
  // cache producers (or the same URL's Wayback snapshot) establish identity.
  return enriched.source.some((source) => source === 'wayback' || source === 'translation-cache'
    || source === 'translation-cache:exact');
}
