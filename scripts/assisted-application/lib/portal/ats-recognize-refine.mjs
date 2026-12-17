/**
 * Gaps of the shared ATS recognizer (ats-recognize.mjs) on eight common providers, closed here so that file only
 * calls one function. Pure, no imports. Checked against the form bench of 2026-12-17 (tests/fixtures/form-bench).
 */
const NOT_A_BOARD = new Set(['cdn', 'www', 'api', 'app', 'static', 'assets', 'embed', 'jobs', 'careers', 'oneclick-ui']);

/**
 * Corrections and additions to a recognition result of ats-recognize.mjs.
 * - Greenhouse embedded form (`/embed/job_app?for=<board>`): the board is the `for` parameter, not «embed».
 * - Greenhouse and Ashby on an employer's own page: `gh_jid` / `ashby_jid` in the address name the provider.
 * - SmartRecruiters `oneclick-ui/company/<board>/…`: the board is the company segment.
 * - Recruitee assets host (`cdn.recruitee.com`) is not a board; Workable's legacy `<board>.workable.com` is Workable.
 * @returns {{provider: string, mode: string, boardHint: string, source: string}|null} null = no correction
 */
export function refineRecognition(result = {}, pageUrl = '') {
  let url;
  try { url = new URL(String(pageUrl || '')); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (/(?:^|\.)greenhouse\.io$/u.test(host) && /^\/embed\/job_app\/?$/u.test(url.pathname)) {
    const board = url.searchParams.get('for') || '';
    return /^[a-z0-9][a-z0-9-]*$/iu.test(board) ? { provider: 'greenhouse', mode: 'direct_link', boardHint: board, source: 'route' } : null;
  }
  if (/(?:^|\.)smartrecruiters\.com$/u.test(host)) {
    const match = /^\/oneclick-ui\/company\/([^/]+)/iu.exec(url.pathname);
    if (match) {
      // A malformed escape in the slug is no board: no correction, never an exception.
      let board = '';
      try { board = decodeURIComponent(match[1]); } catch { board = ''; }
      return board ? { provider: 'smartrecruiters', mode: 'path_portal', boardHint: board, source: 'route' } : null;
    }
  }
  if (/^[a-z0-9-]+\.workable\.com$/u.test(host) && !/^(?:www|apply|jobs|help|resources|support)\./u.test(host) && /^\/j\/[a-z0-9]+/iu.test(url.pathname)) {
    return { provider: 'workable', mode: 'subdomain', boardHint: host.split('.')[0], source: 'route' };
  }
  if (!result.provider) {
    if (url.searchParams.has('gh_jid') && /^\d+$/u.test(url.searchParams.get('gh_jid'))) return { provider: 'greenhouse', mode: 'employer_param', boardHint: '', source: 'page_param' };
    if (url.searchParams.has('ashby_jid') && /^[0-9a-f-]{8,}$/iu.test(url.searchParams.get('ashby_jid'))) return { provider: 'ashby', mode: 'employer_param', boardHint: '', source: 'page_param' };
    return null;
  }
  if (result.provider === 'recruitee' && NOT_A_BOARD.has(String(result.boardHint || '').toLowerCase())) return { ...result, boardHint: '' };
  return null;
}
