/**
 * An ad that left the listing is not closed until its own page says so.
 *
 * Some sources rotate or truncate their listing, so «not listed in this run»
 * retires open vacancies once the miss grace is over. Before the merge result
 * is written, every stored job it is about to drop has its detail page read:
 *
 *   closed   404/410, a closure notice, a redirect to the listing, or a
 *            `validThrough` in the past: the job is retired as before;
 *   open     the page still carries this vacancy's JobPosting, or, with no
 *            structured data at all, shows its title over an apply control:
 *            the job stays;
 *   unknown  an error, a block, or a page that does not say: the job stays and
 *            is read again after CRAWLER_MISS_MIN_INTERVAL_HOURS, at most
 *            CLOSURE_CHECK_MAX_ATTEMPTS times.
 *
 * No job outlives UNLISTED_MAX_DAYS outside the listing. A job that the run
 * publishes again under another address is not read: keeping it would show the
 * same vacancy twice.
 */

import { CRAWLER_MISS_MIN_INTERVAL_HOURS } from './crawler-miss-accounting.mjs';
import { decodeHtmlEntities } from './decode-html-entities.mjs';
import { extractJobPostingNodes } from './jobposting-jsonld.mjs';
import { validateJobUrl } from './validate-job-url.mjs';

export const CLOSURE_CHECK_MAX_PER_RUN = 200;
export const CLOSURE_CHECK_MAX_ATTEMPTS = 3;
export const UNLISTED_MAX_DAYS = 60;
/** Two requests a second at most, and no new one after this much time. */
export const CLOSURE_CHECK_REQUEST_GAP_MS = 500;
export const CLOSURE_CHECK_TIME_BUDGET_MS = 3 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** `CRAWLER_CLOSURE_CHECK=0` turns the check off (test runs, offline replays). */
export function closureCheckEnabled(env = process.env) {
  return env.CRAWLER_CLOSURE_CHECK !== '0';
}

const textKey = (value) => decodeHtmlEntities(String(value || ''))
  .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function endOfValidity(value) {
  const raw = String(value || '').trim();
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59Z` : raw);
}

const APPLY_CONTROL = /<(?:a|button)\b[^>]*>(?:\s|<[^>]+>)*(?:jetzt\s+|online\s+|hier\s+)?(?:bewerben|apply|postuler|candidati|candidarsi)\b/i;
const headings = (html) => [...html.matchAll(/<h1\b[^>]*>([\s\S]{0,400}?)<\/h1>/gi)]
  .map((match) => match[1].replace(/<[^>]+>/g, ' '));

/** @returns {Promise<{state: 'open'|'closed'|'unknown', reason: string}>} */
export async function probeVacancyPage(job, { now = Date.now(), validate = validateJobUrl } = {}) {
  let html = '';
  const verdict = await validate(job.url, {
    id: job.id,
    // Called only for a page the closure rules call open: keep its text.
    closedHint: (_url, text) => { html = text; return null; },
  });
  if (verdict.valid === false) return { state: 'closed', reason: verdict.reason };
  if (verdict.reason !== 'ok') return { state: 'unknown', reason: verdict.reason };
  const wanted = [job.title, job.titleByLocale?.[job.sourceLang]].map(textKey).filter((key) => key.length > 5);
  const matches = (value) => {
    const title = textKey(value);
    return title.length > 5 && wanted.some((key) => key.includes(title) || title.includes(key));
  };
  const postings = extractJobPostingNodes(html);
  const posting = postings.find((node) => matches(node?.title));
  if (posting) {
    if (endOfValidity(posting.validThrough) < now) return { state: 'closed', reason: 'valid-through-past' };
    return { state: 'open', reason: 'posting-on-page' };
  }
  if (postings.length === 0 && headings(html).some(matches) && APPLY_CONTROL.test(html)) {
    return { state: 'open', reason: 'title-and-apply-on-page' };
  }
  // Umantis pages have neither structured data nor a heading: the link to the
  // application form of this very vacancy is the sign that it takes candidates.
  const vacancy = String(job.url).match(/\/Vacancies\/(\d+)\//)?.[1];
  if (postings.length === 0 && vacancy && html.includes(`/Vacancies/${vacancy}/Application`)) {
    return { state: 'open', reason: 'application-link-on-page' };
  }
  return { state: 'unknown', reason: 'vacancy-not-shown' };
}

/** Drop the fields of this check: the source lists the job again. */
export function withoutClosureState(job) {
  const { crawlerUnlistedSince: _since, crawlerClosureCheckedAt: _at, crawlerClosureChecks: _count, ...rest } = job;
  return rest;
}

/**
 * @param {object} input
 * @param {any[]} input.stored the stored jobs the merge was given
 * @param {any[]} input.fresh the jobs this run publishes
 * @param {any[]} input.merged the merge result
 * @param {(job: any) => string} input.keyOf the merge identity
 * @returns {Promise<{retained: any[], open: number, closed: number, unknown: number, deferred: number, givenUp: number}>}
 *   `retained` are the dropped jobs that stay in the slice.
 */
export async function keepUnlistedStillOpen({
  stored,
  fresh,
  merged,
  keyOf,
  probe = probeVacancyPage,
  now = Date.now(),
  wait = sleep,
  clock = Date.now,
}) {
  const result = { retained: [], open: 0, closed: 0, unknown: 0, deferred: 0, givenUp: 0 };
  const identities = (job) => [keyOf(job), job.id, job.url].filter(Boolean);
  const kept = new Set(merged.flatMap(identities));
  const vacancy = (job) => `${textKey(job.title)}|${textKey(job.location)}`;
  const published = new Set(fresh.map(vacancy));
  const dropped = stored
    .filter((job) => /^https?:\/\//i.test(String(job.url || '')))
    .filter((job) => !identities(job).some((identity) => kept.has(identity)))
    .filter((job) => !published.has(vacancy(job)))
    // never read first, then the longest unread
    .sort((a, b) => String(a.crawlerClosureCheckedAt || '').localeCompare(String(b.crawlerClosureCheckedAt || '')));

  const started = clock();
  const nowIso = new Date(now).toISOString();
  let requests = 0;
  for (const job of dropped) {
    const attempts = Number(job.crawlerClosureChecks) || 0;
    const since = Date.parse(job.crawlerUnlistedSince || '');
    if (attempts >= CLOSURE_CHECK_MAX_ATTEMPTS || now - since > UNLISTED_MAX_DAYS * 24 * HOUR_MS) {
      result.givenUp += 1;
      continue;
    }
    const checked = Date.parse(job.crawlerClosureCheckedAt || '');
    const tooSoon = now - checked < CRAWLER_MISS_MIN_INTERVAL_HOURS * HOUR_MS;
    if (tooSoon || requests >= CLOSURE_CHECK_MAX_PER_RUN || clock() - started >= CLOSURE_CHECK_TIME_BUDGET_MS) {
      // Not read this time: unchanged, with the miss grace held off.
      result.retained.push(job.crawlerMissStreak ? { ...job, crawlerMissAt: nowIso } : job);
      result.deferred += 1;
      continue;
    }
    if (requests > 0) await wait(CLOSURE_CHECK_REQUEST_GAP_MS);
    requests += 1;
    const { state } = await probe(job, { now });
    if (state === 'closed') {
      result.closed += 1;
      continue;
    }
    const seen = { ...job, crawlerUnlistedSince: job.crawlerUnlistedSince || nowIso, crawlerClosureCheckedAt: nowIso };
    if (state === 'open') {
      result.open += 1;
      const { crawlerMissStreak: _streak, crawlerMissAt: _missAt, crawlerClosureChecks: _count, ...open } = seen;
      result.retained.push(open);
    } else {
      result.unknown += 1;
      result.retained.push({
        ...seen,
        crawlerMissStreak: Number(job.crawlerMissStreak) || 1,
        crawlerMissAt: nowIso,
        crawlerClosureChecks: attempts + 1,
      });
    }
  }
  return result;
}

/** One line for the run log, or '' when nothing was about to be dropped. */
export function closureCheckSummary(label, { open, closed, unknown, deferred, givenUp }) {
  if (open + closed + unknown + deferred + givenUp === 0) return '';
  return `${label}: ads gone from the listing, read on their own page: ${open} still open (kept), `
    + `${closed} closed, ${unknown} not readable (kept, read again later), ${deferred} not read this run, `
    + `${givenUp} retired after the limit.`;
}
