/**
 * The id of a posting pasted as a link («Incolla link»): `ext-` and 24 hex digits of the hash of its address.
 * Alone in its own module, with no import, because the readers of a posting (liveness, job card, posting fetch)
 * need only this and are also loaded by the runner.
 */
export const EXTERNAL_POSTING_ID_RE = /^ext-[a-f0-9]{24}$/;
export const isExternalPostingId = (value) => EXTERNAL_POSTING_ID_RE.test(String(value ?? ''));
/** What a posting of another site is called on the order (`order.jobSource`). */
export const EXTERNAL_JOB_SOURCE = 'external_link';
