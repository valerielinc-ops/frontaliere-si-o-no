/**
 * «Already applied» only for the same posting. A candidate's portal account is shared by their orders (accountDeposit.mjs),
 * so its application history legitimately lists applications to OTHER postings of the same portal. After a password
 * recovery the runner reads that history (portal.mjs holdRecoveredDuplicateApplication); a list that names other
 * postings only must neither prove this one was sent nor hold the order as «history uncertain».
 *
 * Pure. Conservative on every doubt: no posting title to look for, a text cut short, or the posting named in the list
 * leave the finding as the portal page produced it.
 */

// accountApplicationDuplicate's own text is capped at 60 000 characters (applicationHistoryText): beyond that a row may be missing.
const TEXT_CAP = 59_000;
const MIN_NEEDLE = 4;

const fold = (value) => ` ${String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** The names the posting goes by: its titles in every language the draft knows and its reference numbers. */
export function postingNeedles(job = {}) {
  const titles = [job.title, job.sourceTitle, job.postingTitle,
    ...Object.values(job.titleByLocale && typeof job.titleByLocale === 'object' ? job.titleByLocale : {})];
  const references = [job.requisitionId, job.reqId, job.referenceId, job.jobId, job.reference];
  return [...new Set([...titles, ...references].map((value) => fold(value).trim()).filter((value) => value.length >= MIN_NEEDLE))];
}

/** Whether the history text names this posting (a title or a reference number, as whole words). */
export function historyNamesPosting(text, job) {
  const haystack = fold(text);
  return postingNeedles(job).some((needle) => haystack.includes(` ${needle} `));
}

/**
 * @param {{status:string, matchedBy?:string}|null} finding what accountApplicationDuplicate found on the page
 * @param {{listPage:boolean, text:string, job:object|null}} context `listPage`: the page is the account's list of
 *   applications (not the posting's own page); `job`: the order's posting, only for a shared account
 */
export function scopeHistoryFindingToJob(finding, { listPage = false, text = '', job = null } = {}) {
  if (!finding || !job || !listPage) return finding;
  if (finding.status !== 'already_applied' && finding.status !== 'uncertain_application_history') return finding;
  if (String(text || '').length >= TEXT_CAP || !postingNeedles(job).length) return finding;
  if (historyNamesPosting(text, job)) return finding;
  return { status: 'no_application_found', matchedBy: 'other_postings_only' };
}
