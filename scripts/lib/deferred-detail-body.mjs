/**
 * A vacancy page that could not be read for a temporary reason (429, 5xx,
 * timeout) says nothing about the vacancy. Publishing the shorter listing text
 * in that run replaces the body stored from an earlier read: the merge takes it
 * for a changed source, drops the translations and queues the job for
 * retranslation, and the next successful read does the same again.
 *
 * A parser marks such a job with {@link deferDetailBody}; before the merge the
 * runner calls {@link restoreDeferredDetailBodies} with the stored slice. The
 * mark is a symbol, so it survives object spreads and never reaches a slice.
 * A JSON round trip or structuredClone() drops it without an error: nothing
 * between the parser and the restore may copy jobs that way (the runner tests
 * in prospective-detail-temporary-failure.test.ts go red if something does).
 */
import { decodeHtmlEntities } from './decode-html-entities.mjs';
import { sourceBodyForJob } from './stored-source-body.mjs';

const DEFERRED_DETAIL_BODY = Symbol('deferredDetailBody');

// The source title as one comparable word: case, punctuation, spacing and
// entity encoding differ between a fresh row and the stored one.
function titleKey(value) {
  return decodeHtmlEntities(String(value || '')).normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * @param {object} job  fresh job still carrying its listing text
 * @param {(storedBody: string) => boolean} accepts  whether a stored body is a
 *   body of this vacancy, by the parser's own rule for a freshly read page
 */
export function deferDetailBody(job, accepts) {
  job[DEFERRED_DETAIL_BODY] = accepts;
}

/**
 * Give every marked job the body stored for it. A job with no stored record
 * (new vacancy), whose identity two stored or two fresh records share, whose
 * stored record has another source title (a reused requisition), or whose
 * stored body the parser rejects keeps its listing text and is read again on
 * the next run.
 *
 * @param {object[]} jobs  fresh jobs, updated in place
 * @param {object[]} storedJobs  the crawler's stored slice
 * @param {(job: object) => string} [keyOfJob]  the identity the merge uses
 * @returns {number} how many jobs kept their stored body
 */
export function restoreDeferredDetailBodies(jobs, storedJobs, keyOfJob = (job) => job?.url) {
  const storedByKey = new Map();
  for (const stored of Array.isArray(storedJobs) ? storedJobs : []) {
    const key = keyOfJob(stored);
    if (key) storedByKey.set(key, storedByKey.has(key) ? null : stored);
  }
  const fresh = Array.isArray(jobs) ? jobs : [];
  const seenFreshKeys = new Set();
  const sharedFreshKeys = new Set();
  for (const job of fresh) {
    const key = keyOfJob(job);
    if (!key) continue;
    if (seenFreshKeys.has(key)) sharedFreshKeys.add(key);
    seenFreshKeys.add(key);
  }
  let restored = 0;
  for (const job of fresh) {
    const accepts = job?.[DEFERRED_DETAIL_BODY];
    if (!accepts) continue;
    const key = keyOfJob(job);
    const stored = sharedFreshKeys.has(key) ? null : storedByKey.get(key);
    if (!stored) continue;
    const title = titleKey(job.title);
    if (!title || title !== titleKey(stored.titleByLocale?.[stored.sourceLang] || stored.title)) continue;
    const body = sourceBodyForJob(stored);
    if (!body || !accepts(body)) continue;
    const sourceLang = job.sourceLang || 'de';
    const listingText = job.descriptionByLocale?.[sourceLang] || job.description || '';
    // Locale slots seeded with the listing text (PwC, Agroscope) follow it.
    const byLocale = { ...(job.descriptionByLocale || {}) };
    for (const [locale, value] of Object.entries(byLocale)) {
      if (value === listingText) byLocale[locale] = body;
    }
    byLocale[sourceLang] = body;
    job.description = body;
    job.descriptionByLocale = byLocale;
    restored += 1;
  }
  return restored;
}
