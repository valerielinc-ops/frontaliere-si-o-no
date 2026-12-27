/**
 * Cross-crawler duplicate postings for the monolithic housekeeping pass
 * (`cleanup-jobs.mjs`, step 3).
 *
 * Two records are the same posting only when the source proves it:
 *   - same title, company, location, postal code AND street (a fully
 *     resolved workplace), or
 *   - same title, company and location under the same source identity (the stable id
 *     or normalized URL of `mergeUrlKey`: Bank Cler serves req 2740 under
 *     both `/jobs-und-karriere/` and `/jobs-und-karriere-2026/`).
 *
 * Title, company and locality alone are not a proof. The old key
 * `title|company|location` deleted distinct vacancies whose pages stay
 * online: Coop advertises "Verkäufer:in Food" for several Zürich stores
 * (different postal codes and streets), Rituals opens one Workday req per
 * vacancy at Carouge La Praille (R2402, R2403, R2404), Rolex and Liebherr
 * publish the same title under different requisition numbers. A record
 * without a postal code or street and without a shared source identity is
 * never removed here (same rule as `identicalPostingKey` in
 * `identical-posting-dedupe.mjs`).
 *
 * A full workplace does not tell two vacancies of one employer apart either:
 * FFS lists several at its Bern head office under one title, and each weekly
 * pass removed some 500 adverts that the next crawl brought back, their
 * addresses redirected to a twin meanwhile (#23573). Two adverts that one
 * source publishes under different numbers (or, without a number, different
 * addresses) AND describes differently are distinct, whatever else they share. With the same words and numbers, or none to compare, the full
 * workplace still proves a repost: punctuation, dates, times and counters do not
 * count.
 *
 * The newest `crawledAt` wins, as before.
 */
import { mergeUrlKey } from './job-url-key.mjs';

function normalized(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * The `title|company|location` key the dedup proof sidecar carries
 * (`crawler-slice-integrity.mjs` recomputes it to validate each removal).
 * Every pair this module groups shares it.
 */
export function titleCompanyLocationKey(job) {
  return `${normalized(job?.title)}|${normalized(job?.company)}|${normalized(job?.location)}`;
}

/**
 * The grouping keys that prove a duplicate: full workplace and source
 * identity. Empty when the record carries neither proof.
 *
 * @param {object} job
 * @returns {string[]}
 */
export function housekeepingDuplicateKeys(job) {
  const title = normalized(job?.title);
  const company = normalized(job?.company);
  if (!title) return [];
  const keys = [];
  const postalCode = normalized(job?.postalCode);
  const streetAddress = normalized(job?.streetAddress);
  if (postalCode && streetAddress) {
    keys.push(`place\u0000${title}\u0000${company}\u0000${normalized(job?.location)}\u0000${postalCode}\u0000${streetAddress}`);
  }
  const sourceKey = mergeUrlKey(String(job?.url || ''));
  if (sourceKey) keys.push(`source\u0000${title}\u0000${company}\u0000${normalized(job?.location)}\u0000${sourceKey}`);
  return keys;
}

/**
 * A number under the six digits the shared URL key asks for (`…/offres/2544`,
 * `…-im-service-1884`, `?jobid=1001`). Read here only: that key is persisted.
 */
function shortAdvertNumber({ pathname, search }) {
  const number = pathname.replace(/\/+$/, '').match(/[/_-](\d{3,5})$/)?.[1]
    ?? search.match(/[?&][\w-]*(?:id|job|nr)=(\d{3,5})(?:&|$)/i)?.[1];
  return number ? `num:${number}` : null;
}

// Query parameters that change the address of a page without changing the advert.
const PASSING_PARAM = /^(?:utm_\w+|gclid|fbclid|msclkid|mc_[a-z]+|mkt_tok|_hsenc|_hsmi|ved|_ga|s?sid|sess_?id|session_?id|phpsessid|jsessionid|token|lang|lng|language|locale|sprache|hl|source)$/i;

/**
 * The address of an advert on its host, for sources that number none: without
 * the session and tracking parts, the language, and the publication revisions
 * seen in the data (`…/pub/2/…` on Refline, `…/sikn4317.10/`). The fragment
 * stays: some career pages name the advert there and nowhere else.
 */
function advertAddress({ pathname, search, hash }) {
  const path = pathname
    .replace(/;jsessionid=[^/]*/i, '')
    .replace(/^\/(?:de|fr|it|en|rm)(?:-[a-z]{2})?(?=\/)/i, '')
    .replace(/\/pub\/\d+(?=\/|$)/i, '/pub')
    .replace(/\.\d{1,3}(?=\/?$)/, '')
    .replace(/\/index\.html?$/i, '')
    .replace(/\/+$/, '');
  const query = [...new URLSearchParams(search)]
    .filter(([name]) => !PASSING_PARAM.test(name))
    .map(([name, value]) => `${name}=${value}`)
    .sort()
    .join('&');
  return `${path}?${query}${hash}`.toLowerCase();
}

/** Where a source publishes an advert: its host, the number it gives it (or null) and the address. */
function sourceAdvert(job) {
  const url = String(job?.url || '');
  const key = mergeUrlKey(url);
  if (!key) return null;
  try {
    const parsed = new URL(url);
    // `url:` is the whole address, not a number: two languages of one page differ there too.
    const number = key.startsWith('url:') ? shortAdvertNumber(parsed) : key;
    return { host: parsed.host.toLowerCase().replace(/^www\./, ''), number, address: advertAddress(parsed) };
  } catch {
    return null;
  }
}

// Matched on lower-case text without accents.
const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december'
  + '|januar|janner|februar|marz|mai|juni|juli|oktober|dezember'
  + '|janvier|fevrier|mars|avril|juin|juillet|aout|septembre|octobre|novembre|decembre'
  + '|gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|dicembre'
  + '|jan|feb|mar|apr|jun|jul|aug|sept?|oct|okt|nov|dec|dez)\\b\\.?';
const WEEKDAY = '(?:\\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday'
  + '|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag'
  + '|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche'
  + '|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)\\b,?\\s*(?:(?:den|le|il|the)\\s+)?)?';
const COUNTED = '(?:views?|aufrufe|klicks?|clicks?|visualizzazioni|vues|consultations|applications?|applicants'
  + '|bewerbungen|bewerber|candidatures?|candidati)';
const DAY = '\\d{1,2}(?:\\.|er|st|nd|rd|th)?';

/**
 * What a crawl restamps on an unchanged advert: dates, times of day, ages and
 * view or application counters. Every other number is content: a workload, a
 * school cycle, a language level or a salary tells two vacancies apart.
 */
const CRAWL_STAMPS = [
  `${WEEKDAY}\\b\\d{4}-\\d{2}-\\d{2}(?:t[\\d:.]+(?:z|[+-]\\d{2}:?\\d{2})?)?`,
  `${WEEKDAY}\\b\\d{1,2}[./]\\d{1,2}[./](?:20)?\\d{2}\\b`,
  `${WEEKDAY}\\b${DAY}\\s*${MONTH}(?:\\s+\\d{4}\\b)?`,
  `${WEEKDAY}\\b${MONTH}\\s+(?:\\d{1,2}(?:st|nd|rd|th)?\\b,?\\s*)?\\d{4}\\b`,
  '\\b\\d{1,2}:\\d{2}(?::\\d{2})?\\b',
  '\\b(?:vor|il y a)\\s+\\d+\\s+(?:tagen?|stunden?|jours?|heures?)\\b',
  '\\b\\d+\\s+(?:days? ago|hours? ago|giorni fa|ore fa)\\b',
  `\\b\\d[\\d'’.,]*\\s*${COUNTED}\\b`,
  `\\b${COUNTED}\\s*:\\s*\\d[\\d'’.,]*`,
].map((source) => new RegExp(source, 'g'));

/**
 * The words and numbers of the text, without punctuation and crawl stamps. A
 * source that also renumbers its adverts at every crawl would otherwise leave
 * one more copy each night.
 */
function textOf(job) {
  const text = String(job?.description || '')
    .replace(/<[^>]*>|&#?\w+;/g, ' ')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  return CRAWL_STAMPS.reduce((rest, stamp) => rest.replace(stamp, ' '), text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ');
}

/** Two vacancies of one source: its numbers, or else its addresses, differ and so do the texts. */
export function areDistinctSourceAdverts(a, b) {
  const first = sourceAdvert(a);
  const second = sourceAdvert(b);
  if (!first || !second || first.host !== second.host) return false;
  const samePlace = first.number && second.number ? first.number === second.number : first.address === second.address;
  if (samePlace) return false;
  const texts = [textOf(a), textOf(b)];
  return Boolean(texts[0] && texts[1]) && texts[0] !== texts[1];
}

function crawledAtMs(job) {
  return job?.crawledAt ? new Date(job.crawledAt).getTime() : 0;
}

/**
 * Remove the duplicate postings, keeping the newest `crawledAt` of each group
 * at the position of the first record seen (the order `cleanup-jobs.mjs`
 * always produced).
 *
 * @template T
 * @param {T[]} jobs
 * @returns {{ kept: T[], removed: Array<{ loser: T, retained: T, duplicateKey: string }> }}
 */
export function dropHousekeepingDuplicatePostings(jobs = []) {
  // A key holds one group per vacancy: distinct adverts share title and workplace.
  const groupsByKey = new Map();
  const kept = [];
  const removed = [];
  for (const job of jobs) {
    const keys = housekeepingDuplicateKeys(job);
    const group = keys.flatMap((key) => groupsByKey.get(key) ?? [])
      .find(({ members }) => !members.some((member) => areDistinctSourceAdverts(member, job)));
    const target = group ?? { retained: job, members: [] };
    target.members.push(job);
    for (const key of keys) {
      const groups = groupsByKey.get(key) ?? [];
      if (!groups.includes(target)) groupsByKey.set(key, [...groups, target]);
    }
    if (!group) {
      kept.push(job);
      continue;
    }
    let loser = job;
    if (crawledAtMs(job) > crawledAtMs(group.retained)) {
      loser = group.retained;
      const idx = kept.indexOf(loser);
      if (idx !== -1) kept[idx] = job;
      group.retained = job;
    }
    removed.push({ loser, retained: group.retained, duplicateKey: titleCompanyLocationKey(loser) });
  }
  return { kept, removed };
}
