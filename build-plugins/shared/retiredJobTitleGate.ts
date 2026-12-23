/**
 * The titles of the page a job URL without a recorded posting answered with
 * until 23/12/2026. The owner's order: they must never be published again. Such a
 * URL now gets a list of open vacancies (`unresolvedJobLanding.ts`), or its
 * posting back when a record proves it.
 *
 * The jobs plugin calls this for every page it writes, reused HTML included, and
 * for every edge record, so the build stops at the first one instead of
 * publishing it.
 */
export const RETIRED_JOB_TITLES = [
  'Offerta non verificata',
  'Unverified job reference',
  'Unbestätigte Stellenreferenz',
  'Référence d’emploi non vérifiée',
] as const;

const normalized = (text: string): string => text
  .replace(/&(?:#0?39|#x27|apos|rsquo|#8217);|'/gi, '’')
  .replace(/&auml;|&#228;/gi, 'ä')
  .replace(/&eacute;|&#233;/gi, 'é');
const RETIRED = new RegExp(RETIRED_JOB_TITLES.join('|'), 'i');

export function namesRetiredJobTitle(text: string): boolean {
  return RETIRED.test(normalized(text));
}

/**
 * Checks what the page is called: its `<title>` and its first `<h1>`. Body text
 * stays free, so an article may still quote the words.
 */
export function assertNoRetiredJobTitle(html: string, where: string): void {
  for (const [open, close] of [['<title', '</title'], ['<h1', '</h1']] as const) {
    const start = html.indexOf(open);
    if (start === -1) continue;
    const end = html.indexOf(close, start);
    if (namesRetiredJobTitle(html.slice(start, end === -1 ? start + 500 : end))) {
      throw new Error(`[retired-job-title] ${where} is published as an unverified job reference. `
        + 'Give the URL its recorded posting or the open-vacancies page (build-plugins/shared/unresolvedJobLanding.ts).');
    }
  }
}
