/**
 * Google Indexing API — job URL planner (pure, no network).
 *
 * Decides WHICH job URLs to notify on a given day and in which order, from:
 *   - the live job sitemaps (what Google is told exists right now),
 *   - the active jobs of the published dataset (scripts/lib/indexing-jobs-dataset.mjs):
 *     the job sitemaps only move with a full publish, the offer pages also go
 *     live through the section shard pushes, so a page can be live and in no
 *     sitemap for days. Ledger entries first seen ONLY there carry `o: 1`;
 *     the caller live-checks every dataset-only URL as the ACTIVE page of its
 *     job before spending a request on it (judgeDatasetLive),
 *   - a persistent ledger of what was already notified (pulled from and
 *     pushed back to Firestore by scripts/lib/indexing-ledger-store.mjs),
 *   - an optional priority list (job pages the GSC monitor inspected and found
 *     WITHOUT a "Job Postings" rich result).
 *
 * Why a ledger and not "most recent N jobs.json entries" (the pre-2026-10
 * behaviour): between 4 and 22 October 2026 many job pages were served without
 * JobPosting and Google kept that last crawl. Picking the 15 newest jobs per
 * deploy would never reach the ~31k pages already crawled in that state; the
 * ledger lets every active job page be notified once, then keeps new and
 * updated ones flowing first.
 *
 * Quota: Google's default Indexing API quota is 200 publish requests per day
 * per GCP project (DAILY_BUDGET, see indexing-api-quota.mjs), reset at
 * midnight America/Los_Angeles. The day key below is therefore the Pacific
 * date, not UTC. With 200 requests for ~32k job URLs nothing may be spent
 * twice: a URL is notified again only when its type changes (UPDATED →
 * DELETED), the sitemap lastmod moves past the last notification, or the GSC
 * monitor has kept it in the rich-result recovery queue past its cooldown.
 *
 * @module scripts/lib/indexing-jobs-planner
 */

import {
  JOB_BOARD_SECTION_PREFIX_SOURCE,
  JOB_BOARD_COMPANY_HUB_PATH_RX,
} from './jobBoardSections.mjs';
import { DAILY_BUDGET } from './indexing-api-quota.mjs';
import { ASCII_NAMED_REFS } from './html-ascii-named-refs.mjs';
import {
  isFreshLinksHoldout,
  linkBucket,
  NOTIFY_SALT,
} from '../../build-plugins/shared/freshLinksExperiment.mjs';
import { hasKnownStaffingBrandAlias } from './staffing-brand-aliases.mjs';

export const LEDGER_VERSION = 1;
export { DAILY_BUDGET };
/** A priority URL (monitor: no Jobs rich result) is re-notified at most this often. */
export const PRIORITY_RESUBMIT_DAYS = 3;
/**
 * A never-notified job is "new" (top tier) while its sitemap lastmod — the
 * job's datePosted/update date — or the day the ledger first saw it in the
 * sitemaps is at most this many days old. Three days = 72 hours at the
 * date-only resolution of a sitemap lastmod: on a day when the 200 requests
 * run out (2026-12-01: 200/200 with new jobs still waiting) the leftovers stay
 * in the top tier the next day instead of dropping to the backlog.
 */
export const NEW_JOB_DAYS = 3;
/**
 * Share of every run's budget kept for the priority tier (the GSC monitor's
 * rich-result recovery queue) while new jobs are waiting: new jobs take the
 * rest first, and what exceeds the share comes after the priority URLs.
 * Measured 2026-12-01..04: the queue carried 0-2 URLs per day, so the share
 * only matters on a day the monitor finds hundreds.
 */
export const PRIORITY_RESERVE_SHARE = 0.2;
const LOCALE_ORDER = ['it', 'en', 'de', 'fr'];
/** A URL that failed the live JobPosting check is re-checked after this many days. */
export const NOT_JOB_RECHECK_DAYS = 7;
/**
 * A dataset-only URL that answered 404/410 (its page is not published yet) is
 * re-checked on the next quota day, not after the 7-day not-job penalty: it is
 * a fresh offer waiting for its shard, the case this source exists for.
 */
export const NOT_LIVE_RECHECK_DAYS = 1;
/** A URL gone from the sitemaps but still served indexable is re-checked after this many days. */
export const GONE_RECHECK_DAYS = 7;
/** Ledger entries for URLs gone from the sitemaps are dropped after this many days. */
export const GONE_FORGET_DAYS = 45;
/** Days of per-day counters kept in the ledger. */
const DAY_COUNTERS_KEPT = 10;

const SITE_ORIGIN = 'https://frontaliereticino.ch';
const JOB_DETAIL_PATH_RX = new RegExp(
  `^(?:/(?:en|de|fr))?/(?:${JOB_BOARD_SECTION_PREFIX_SOURCE})-[a-z][a-z-]*/([a-z0-9][a-z0-9-]*)/$`,
);
/**
 * Value groups of a new job, by the search demand of its canton: Ticino and
 * Grisons first, then the French-speaking border cantons. Measured in December
 * 2026 as clicks per new job; groups 1 and 2 take about 120 new jobs a day, so
 * they fit the quota.
 */
const cantonSectionRx = (slugs) => new RegExp(
  // `der-`: the German section of Vaud is `jobs-in-der-waadt`.
  `^(?:/(?:en|de|fr))?/(?:${JOB_BOARD_SECTION_PREFIX_SOURCE})-(?:der-)?(?:${slugs})/`,
);
const PREFERRED_CANTON_PATH_RX = cantonSectionRx('ticino|tessin|grigioni|graubunden|grisons');
const TICINO_PATH_RX = cantonSectionRx('ticino|tessin');
const DEMANDED_CANTON_PATH_RX = cantonSectionRx(
  'vallese|valais|wallis|vaud|waadt|ginevra|geneva|genf|geneve|friburgo|fribourg|freiburg',
);
const inCantons = (urls, rx) => urls.some((url) => rx.test(url.slice(SITE_ORIGIN.length)));
const inPreferredCanton = (urls) => inCantons(urls, PREFERRED_CANTON_PATH_RX);
const PAGINATION_SLUG_RX = /^(?:pagina|page|seite)-\d+$/;

/**
 * Quota day key: the America/Los_Angeles calendar date (YYYY-MM-DD).
 * @param {Date} [now]
 */
export function quotaDayKey(now = new Date()) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

/** Whole days between two YYYY-MM-DD strings (b - a). */
export function daysBetween(a, b) {
  if (!a || !b) return Infinity;
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function isFreshEntry(e, today) {
  return !e.gone
    && !(e.n && daysBetween(e.n, today) < NOT_JOB_RECHECK_DAYS)
    && !(e.u && daysBetween(e.u, today) < NOT_LIVE_RECHECK_DAYS);
}

function isPriorityDue(e, today) {
  return !e.s || daysBetween(e.s, today) >= PRIORITY_RESUBMIT_DAYS;
}

/**
 * Cheap shape filter for a job DETAIL page: one slug segment below a canton
 * job-board section, not a company hub, not a pagination page. It is a
 * pre-filter only — landing pages such as `/cerca-lavoro-ticino/oss-ticino/`
 * share the shape, so the caller still verifies the live page carries
 * JobPosting before notifying it.
 * @param {string} url
 */
export function isJobDetailCandidate(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.origin !== SITE_ORIGIN || u.search || u.hash) return false;
  const m = JOB_DETAIL_PATH_RX.exec(u.pathname);
  if (!m) return false;
  if (PAGINATION_SLUG_RX.test(m[1])) return false;
  if (JOB_BOARD_COMPANY_HUB_PATH_RX.test(u.pathname)) return false;
  return true;
}

/**
 * Extract `{loc, lastmod}` from a sitemap urlset (regex: sitemap XML here is
 * machine-emitted by scripts/lib/sitemap-shard.mjs, one <url> per block).
 * @param {string} xml
 * @returns {Array<{loc: string, lastmod: string|null}>}
 */
export function parseSitemapUrlset(xml) {
  const out = [];
  const blockRx = /<url>([\s\S]*?)<\/url>/g;
  let m;
  while ((m = blockRx.exec(xml)) !== null) {
    const loc = /<loc>\s*([^<\s]+)\s*<\/loc>/.exec(m[1])?.[1];
    if (!loc) continue;
    const lastmod = /<lastmod>\s*([^<\s]+)\s*<\/lastmod>/.exec(m[1])?.[1] || null;
    const entry = { loc: decodeXmlEntities(loc), lastmod: lastmod ? lastmod.slice(0, 10) : null };
    const group = sitemapGroupKey(m[1]);
    if (group) entry.group = group;
    out.push(entry);
  }
  return out;
}

/**
 * Identity of the job a `<url>` block belongs to: the hreflang `x-default`
 * alternate (the Italian URL), else the `it` alternate. The four locale URLs
 * of one job list the same alternates, so they share this key.
 */
function sitemapGroupKey(block) {
  const links = [...block.matchAll(/<xhtml:link\b[^>]*>/g)].map((m) => m[0]);
  const href = (lang) => {
    const tag = links.find((t) => new RegExp(`hreflang=["']${lang}["']`).test(t));
    const h = tag && /href=["']([^"']+)["']/.exec(tag)?.[1];
    return h ? decodeXmlEntities(h) : null;
  };
  return href('x-default') || href('it');
}

/** Locale of a job URL: `en`/`de`/`fr` by prefix, Italian otherwise. */
export function urlLocale(url) {
  return /^https:\/\/[^/]+\/(en|de|fr)\//.exec(url)?.[1] || 'it';
}

/**
 * url → `{key, sourceLang, listed}` for every entry that says which job it belongs to
 * (`group`, see sitemapGroupKey / datasetJobEntries) and, when known, the
 * language the job was written in. Entries without a `group` stay their own
 * job, so a source that does not know the grouping behaves as before.
 *
 * `listed` says whether the build itself lists the URL in the job sitemaps. The
 * sitemap builder applies `isActiveJobLocaleSitemapEligible`
 * (build-plugins/shared/activeJobSitemapEligibility.ts): a page that is
 * noindex, not self-canonical, thin, or whose body still waits for its
 * translation is never listed. The published source language is a preference
 * among eligible pages. Set `listed` only when the caller says which URLs
 * came from the dataset alone (`datasetOnly`).
 * @param {Array<{loc: string, group?: string|null, sourceLang?: string|null}>} entries
 * @param {{has(url: string): boolean}|null} [datasetOnly] URLs found only in the dataset
 */
export function buildJobGroups(entries, datasetOnly = null) {
  const groups = new Map();
  for (const { loc, group, sourceLang, id, company } of entries) {
    if (!group) continue;
    groups.set(loc, {
      key: group,
      sourceLang: LOCALE_ORDER.includes(sourceLang) ? sourceLang : null,
      ...(typeof id === 'string' && id ? { id } : {}),
      ...(typeof company === 'string' && company ? { company } : {}),
      ...(datasetOnly ? { listed: !datasetOnly.has(loc) } : {}),
    });
  }
  return groups;
}

function normalizedObservationPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const path = rawPath.trim().split(/[?#]/, 1)[0];
  if (!path.startsWith('/')) return null;
  const collapsed = path.replace(/\/{2,}/g, '/');
  return collapsed.endsWith('/') ? collapsed : `${collapsed}/`;
}

/**
 * Record positive Googlebot observations only for URLs already in the
 * notification ledger. The caller invokes this only after the entire
 * Cloudflare window has been read successfully, so a partial response cannot
 * create a false "already read" marker.
 * @param {object} ledger mutated in place
 * @param {Array<{path:string,readAt:string}>} observations
 * @param {string} readThrough ISO hour boundary through which the query is complete
 * @returns {number} existing URL entries whose read day advanced
 */
export function applyGooglebotReads(ledger, observations, readThrough) {
  const throughMs = Date.parse(readThrough);
  if (!Number.isFinite(throughMs) || !Array.isArray(observations)) {
    throw new Error('Invalid complete Googlebot observation window.');
  }
  const validated = observations.map((observation) => {
    const path = normalizedObservationPath(observation?.path);
    const readAt = Date.parse(observation?.readAt);
    if (!path || !Number.isFinite(readAt) || readAt > throughMs) {
      throw new Error('Cloudflare returned an incomplete Googlebot path row.');
    }
    return { path, readAt };
  });
  const byPath = new Map();
  for (const [url, entry] of Object.entries(ledger.urls || {})) {
    try {
      const path = normalizedObservationPath(new URL(url).pathname);
      if (path && entry && typeof entry === 'object') byPath.set(path, { url, entry });
    } catch { /* malformed ledger URLs are not observation targets */ }
  }

  let advanced = 0;
  for (const { path, readAt } of validated) {
    const target = byPath.get(path);
    if (!target) continue;
    const readDay = new Date(readAt).toISOString().slice(0, 10);
    if (!target.entry.r || readDay > target.entry.r) {
      target.entry.r = readDay;
      advanced += 1;
    }
  }

  const existingThrough = Date.parse(ledger.readThrough);
  if (!Number.isFinite(existingThrough) || throughMs >= existingThrough) {
    ledger.readThrough = new Date(throughMs).toISOString();
  }
  return advanced;
}

/**
 * Give a source language to the entries the dataset does not know yet.
 * `sourceUrls` (indexing-priority-file.mjs) are the pages a fast publish put
 * live in the language of their job; the ledger keeps the mark (`l: 1`) for the
 * later runs, until a full publish brings the job into the dataset.
 * @param {object} ledger mutated in place
 * @param {Array<{loc: string, sourceLang?: string|null}>} entries mutated in place
 * @param {string[]} [sourceUrls]
 */
export function applySourceUrls(ledger, entries, sourceUrls = []) {
  const published = new Set(sourceUrls);
  for (const entry of entries) {
    const e = ledger.urls[entry.loc];
    if (!e) continue;
    if (entry.sourceLang) { delete e.l; continue; }
    if (published.has(entry.loc)) e.l = 1;
    if (e.l) entry.sourceLang = urlLocale(entry.loc);
  }
}

/** Sub-sitemap URLs of the job family listed in a sitemap index. */
export function parseJobSitemapIndex(xml) {
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
  // The expired-jobs sitemap lists pages that must NOT be URL_UPDATED.
  return locs.filter((l) => /\/sitemap-jobs(?:-[a-z0-9-]+)?\.xml$/.test(l) && !/sitemap-jobs-expired(?:-\d+)?\.xml$/.test(l));
}

/**
 * Character references of an HTML attribute value, per the WHATWG tokenizer
 * ("character reference state"). Numeric references take their digits greedily
 * and the `;` is optional (`no&#105ndex` is `noindex`); code point 0, above
 * U+10FFFF or a surrogate becomes U+FFFD. Named references use the longest name
 * of the spec table; without `;` a name decodes only if it is a legacy one and
 * the next character is not `=` or an ASCII alphanumeric.
 *
 * Only names whose value is entirely ASCII are decoded (table vendored in
 * html-ascii-named-refs.mjs); the C1 remap of 0x80-0x9F is left out too. This
 * is equivalent for robots: directives are split on ASCII whitespace/commas and
 * lower-cased on ASCII only, so a non-ASCII character and the literal `&name;`
 * are both just a token that differs from `noindex`/`none`. The longest-match
 * rule agrees as well: an ASCII legacy name that is a prefix of a longer
 * non-ASCII one is always followed by an alphanumeric and stays literal.
 */
export function decodeHtmlText(s) {
  return s.replace(/&(?:#([0-9]+);?|#[xX]([0-9a-fA-F]+);?|([A-Za-z0-9]+)(;?))/g, (whole, dec, hex, run, semi, offset, str) => {
    if (run === undefined) {
      const cp = dec ? Number(dec) : parseInt(hex, 16);
      return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '�' : String.fromCodePoint(cp);
    }
    if (semi && Object.hasOwn(ASCII_NAMED_REFS, `${run};`)) return ASCII_NAMED_REFS[`${run};`];
    for (let n = run.length; n > 0; n--) {
      const name = run.slice(0, n);
      if (!Object.hasOwn(ASCII_NAMED_REFS, name)) continue;
      // Legacy name (no `;` in the table). Inside an attribute it is literal when an
      // alphanumeric (a longer run) or `=` follows.
      if (n < run.length) return whole;
      const next = semi ? ';' : str[offset + whole.length];
      return next === '=' ? whole : ASCII_NAMED_REFS[name] + semi;
    }
    return whole;
  });
}

function decodeXmlEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

/** Empty ledger. `createdAt` separates the bootstrap population from genuinely new jobs. */
export function createLedger(today) {
  return { version: LEDGER_VERSION, createdAt: today, days: {}, urls: {}, notifications: {} };
}

function isDayCounters(days) {
  return Boolean(days) && typeof days === 'object' && !Array.isArray(days)
    && Object.values(days).every((n) => Number.isFinite(n) && n >= 0);
}

/**
 * Parse a ledger. `raw === null` means no ledger exists yet and is the only
 * case that starts from zero; only the ledger owner may pass it (see
 * submit-google-indexing-jobs.js). Anything else that fails validation returns
 * null: treating it as empty would forget what was already spent today.
 * `notifications` may be absent because it postdates the first ledgers.
 */
export function loadLedger(raw, today) {
  if (raw === null) return createLedger(today);
  try {
    const l = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (l && l.version === LEDGER_VERSION && l.urls && typeof l.urls === 'object' && l.createdAt && isDayCounters(l.days)) {
      l.notifications = l.notifications && typeof l.notifications === 'object' ? l.notifications : {};
      return l;
    }
  } catch { /* fall through */ }
  return null;
}

/** Requests already spent on the given quota day (by every caller sharing the ledger). */
export function spentOn(ledger, day) {
  return Number(ledger.days?.[day]) || 0;
}

/** Reserve one real Indexing API publish request before making the POST. */
export function reserveQuota(ledger, today) {
  const spent = spentOn(ledger, today);
  if (spent >= DAILY_BUDGET) return false;
  ledger.days[today] = spent + 1;
  return true;
}

/** Keep the latest non-job caller visible in the shared ledger. */
export function recordNotification(ledger, { url, type = 'URL_UPDATED', source = 'article' }, outcome, today) {
  if (!ledger.notifications || typeof ledger.notifications !== 'object') ledger.notifications = {};
  ledger.notifications[url] = {
    source,
    type,
    attempted: today,
    ...(outcome.ok ? { sent: today } : { status: outcome.status ?? 0, error: outcome.error || 'request_failed' }),
  };
}

/**
 * Record the current population (sitemaps + dataset): set first-seen on new
 * URLs, refresh the observed lastmod, and mark entries that left both sources.
 * @param {object} ledger mutated in place
 * @param {Array<{loc: string, lastmod: string|null}>} entries job-detail candidates only
 * @param {string} today YYYY-MM-DD
 * @param {{datasetOnly?: {has(url: string): boolean}}} [opts] URLs of `entries`
 *   found only in the dataset. A ledger entry CREATED from one of them gets
 *   `o: 1` ("first seen outside the sitemaps"); seeing the URL in a sitemap
 *   clears it.
 */
export function observeSitemap(ledger, entries, today, { datasetOnly = null } = {}) {
  const present = new Set();
  for (const { loc, lastmod } of entries) {
    present.add(loc);
    const onlyDataset = Boolean(datasetOnly?.has(loc));
    let e = ledger.urls[loc];
    if (!e) {
      e = ledger.urls[loc] = { f: today };
      if (onlyDataset) e.o = 1;
    } else if (!onlyDataset) {
      delete e.o;
    }
    if (lastmod) e.m = lastmod;
    delete e.gone;
  }
  for (const [url, e] of Object.entries(ledger.urls)) {
    if (present.has(url)) continue;
    // Never in a sitemap, never notified: Google has nothing to forget and the
    // delete tier skips it, so keeping it would only grow the ledger (~2.8k
    // dataset URLs leave every day).
    if (e.o && !e.s) { delete ledger.urls[url]; continue; }
    if (!e.gone) e.gone = today;
    if (daysBetween(e.gone, today) > GONE_FORGET_DAYS) delete ledger.urls[url];
  }
  for (const day of Object.keys(ledger.days).sort().slice(0, -DAY_COUNTERS_KEPT)) delete ledger.days[day];
  return present;
}

/**
 * Ordered work list. Tiers (first wins):
 *   1. new — never notified, posted (lastmod) or first seen in the sitemaps
 *      within NEW_JOB_DAYS. ONE URL per job (see below); a dataset-only entry
 *      (`o`) counts by lastmod alone: its lastmod already includes the job's
 *      firstSeenAt, while the ledger's first-seen day is only the day this
 *      source was switched on (2026-11-12: every offer posted since the
 *      sitemaps froze would otherwise be "new" at once);
 *   2. priority — active URLs the GSC monitor found without a Jobs rich
 *      result (`job-rich-missing`), re-notified at most every
 *      PRIORITY_RESUBMIT_DAYS. PRIORITY_RESERVE_SHARE of the budget is
 *      guaranteed: new jobs fill the budget minus that share, then the
 *      priority URLs, then whatever new jobs are left;
 *   3. updated — sitemap lastmod newer than the last notification;
 *   4. backlog — never notified, newest lastmod first; the URLs that are not
 *      the representative of their job (below) come after all the others;
 *   5. delete — dropped from the sitemaps after the ledger saw it there, never
 *      URL_DELETED-notified (the caller still verifies 404/410/noindex: an
 *      expired job that is still served as 200 is never deleted). A
 *      dataset-only entry never notified is skipped: Google was never told
 *      about it, by a sitemap or by us.
 * One URL per job: `groups` (buildJobGroups) says which locale URLs are the
 * same job. A job is notified through a single URL — the one in its source
 * language when listed in a sitemap, else the Italian one, else the first locale still a
 * candidate. In Ticino and Grisons the listed Italian page comes before the
 * source language: that is the page people search there. Google finds the other
 * locales through hreflang and the sitemaps. Once any URL of the job was notified the job is covered: its
 * other locales leave the new tier and wait at the end of the backlog.
 * Never planned: an URL+type already notified whose lastmod has not moved,
 * unless it is due in the rich-result recovery queue, or a priority URL that
 * is not an active sitemap job.
 *
 * @param {object} ledger
 * @param {{today: string, max: number, priority?: string[], groups?: Map<string, {key: string, sourceLang?: string|null, listed?: boolean, id?: string, company?: string}>|null, hasDemand?: (url: string) => boolean, newValueCounts?: number[]|null, freshPercent?: number, useGooglebotReads?: boolean, filterStats?: {outsideGroup?: number, missingId?: number, alreadyRead?: number}}} opts
 * @returns {Array<{url: string, type: 'URL_UPDATED'|'URL_DELETED', tier: string, valueGroup?: number}>}
 */
export function planSubmissions(ledger, {
  today,
  max,
  priority = [],
  groups = null,
  hasDemand = () => false,
  newValueCounts = null,
  freshPercent = 0,
  useGooglebotReads = true,
  filterStats = null,
}) {
  if (!(max > 0)) return [];
  const stats = filterStats || {};
  stats.outsideGroup ??= 0;
  stats.missingId ??= 0;
  stats.alreadyRead ??= 0;
  const out = [];
  const taken = new Set();
  // One request per job in the notify-as-UPDATED tiers: a job already chosen
  // by an earlier tier (new, priority, updated) is not chosen again through
  // another locale. Backlog siblings and URL_DELETED are deliberately exempt.
  const chosenJobs = new Set();
  const readBlockedJobs = new Set();
  const countedReadUrls = new Set();
  const excludedUrls = new Map();
  const jobKeyOf = (url) => groups?.get(url)?.key ?? url;
  const ONE_PER_JOB = new Set(['new', 'priority', 'updated']);
  const push = (url, type, tier) => {
    if (taken.has(url)) return;
    if (ONE_PER_JOB.has(tier)) {
      const key = jobKeyOf(url);
      if (chosenJobs.has(key)) return;
      chosenJobs.add(key);
    }
    taken.add(url);
    out.push({ url, type, tier, ...(tier === 'new' ? { valueGroup: valueGroups.get(url) } : {}) });
  };
  const fresh = (e) => isFreshEntry(e, today);
  const entries = Object.entries(ledger.urls);
  const isExcluded = (url) => {
    if (excludedUrls.has(url)) return true;
    if (freshPercent !== 80) return false;
    const info = groups?.get(url);
    const alternateLanguage = urlLocale(url) !== 'it';
    let reason = null;
    if (urlLocale(url) !== 'it' && !info?.id) reason = 'missing-id';
    else if (info?.id && ((alternateLanguage && isFreshLinksHoldout(info.id, freshPercent))
      || linkBucket(info.id, NOTIFY_SALT) >= 90)) {
      reason = 'outside-group';
    }
    if (!reason) return false;
    excludedUrls.set(url, reason);
    if (reason === 'missing-id') stats.missingId += 1;
    else stats.outsideGroup += 1;
    return true;
  };
  const readDay = (value) => typeof value === 'string' ? value.slice(0, 10) : '';
  const readSuppressed = (url, entry, tier) => {
    if (!useGooglebotReads || !entry?.r) return false;
    const r = readDay(entry.r);
    const m = readDay(entry.m);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r)) return false;
    let suppressed = false;
    if (tier === 'priority') suppressed = !entry.s;
    else if (tier === 'updated') suppressed = Boolean(m && r > m);
    else suppressed = !(m && m > r);
    if (suppressed && !countedReadUrls.has(url)) {
      countedReadUrls.add(url);
      stats.alreadyRead += 1;
    }
    return suppressed;
  };

  // Jobs: ledger URLs grouped by the job they belong to.
  const jobs = new Map();
  const isListed = (url) => groups?.get(url)?.listed === true;
  for (const [url, e] of entries) {
    const key = groups?.get(url)?.key ?? url;
    const job = jobs.get(key) || jobs.set(key, {
      urls: [], covered: false, sourceLang: null, anyListed: false, id: null, company: null,
    }).get(key);
    job.urls.push(url);
    if (e.s) job.covered = true;
    if (isListed(url)) job.anyListed = true;
    const info = groups?.get(url);
    const lang = info?.sourceLang;
    if (lang) job.sourceLang = lang;
    if (info?.id) job.id = info.id;
    if (info?.company) job.company = info.company;
  }
  // A job the build lists in the sitemaps is notified only through a URL the
  // build lists: the pages it leaves out (noindex, not self-canonical, thin,
  // body not translated yet) are not eligible, whatever the locale order says.
  // A job with no listed URL at all (a fresh offer only the dataset knows)
  // keeps the plain locale order: there is no eligibility signal to apply.
  const isEligible = (job, url) => !job.anyListed || isListed(url);
  const jobOfUrl = new Map();
  for (const job of jobs.values()) for (const u of job.urls) jobOfUrl.set(u, job);
  const preferredOf = (job, candidates) => {
    const eligible = candidates.filter((url) => !isExcluded(url));
    const listedIn = (lang) => eligible.find((u) => isListed(u) && urlLocale(u) === lang);
    return (inPreferredCanton(job.urls) && listedIn('it')) || (job.sourceLang && listedIn(job.sourceLang));
  };
  const representativeOf = (job) => {
    const candidates = job.urls.filter((u) => fresh(ledger.urls[u]) && isEligible(job, u) && !isExcluded(u));
    const preferred = preferredOf(job, candidates);
    if (preferred) return preferred;
    for (const lang of LOCALE_ORDER) {
      const hit = candidates.find((u) => urlLocale(u) === lang);
      if (hit) return hit;
    }
    return candidates[0] || null;
  };
  const representatives = new Set();
  for (const job of jobs.values()) {
    if (job.covered) continue;
    job.rep = representativeOf(job);
    if (job.rep) representatives.add(job.rep);
  }

  const isNew = (e) => fresh(e) && !e.s && (
    (e.m && daysBetween(e.m, today) <= NEW_JOB_DAYS)
    || (!e.o && e.f > ledger.createdAt && daysBetween(e.f, today) <= NEW_JOB_DAYS)
  );
  const valueGroups = new Map();
  const newUrls = [];
  for (const job of jobs.values()) {
    if (!job.rep || !job.urls.some((url) => isNew(ledger.urls[url]))) continue;
    if (readSuppressed(job.rep, ledger.urls[job.rep], 'new')) {
      readBlockedJobs.add(jobKeyOf(job.rep));
      continue;
    }
    const activeUrls = job.urls.filter((url) => !ledger.urls[url].gone);
    const group = newJobValueGroup(activeUrls, hasDemand, job.company);
    valueGroups.set(job.rep, group);
    if (newValueCounts) newValueCounts[group - 1] = (newValueCounts[group - 1] || 0) + 1;
    newUrls.push(job.rep);
  }
  newUrls.sort((a, b) => valueGroups.get(a) - valueGroups.get(b)
    || (ledger.urls[b].m || '').localeCompare(ledger.urls[a].m || '')
    || Number(urlLocale(b) === 'it') - Number(urlLocale(a) === 'it'));

  // One URL per job here too: the fast lane lists every locale of an offer,
  // Italian first, so among several the preferred page wins, not the first.
  const priorityJobs = new Map();
  for (const url of new Set(priority)) {
    const e = ledger.urls[url];
    if (!e || !fresh(e) || !isPriorityDue(e, today)) continue;
    const key = jobKeyOf(url);
    if (priorityJobs.has(key)) priorityJobs.get(key).push(url);
    else priorityJobs.set(key, [url]);
  }
  const priorityUrls = [];
  for (const urls of priorityJobs.values()) {
    const job = jobOfUrl.get(urls[0]);
    const selected = preferredOf(job, urls) || urls.find((url) => !isExcluded(url));
    if (!selected) continue;
    if (readSuppressed(selected, ledger.urls[selected], 'priority')) {
      readBlockedJobs.add(jobKeyOf(selected));
      continue;
    }
    priorityUrls.push(selected);
  }
  const reserved = Math.min(priorityUrls.length, Math.floor(max * PRIORITY_RESERVE_SHARE));
  const newHead = Math.max(0, max - reserved);
  newUrls.slice(0, newHead).forEach((url) => push(url, 'URL_UPDATED', 'new'));
  priorityUrls.slice(0, reserved).forEach((url) => push(url, 'URL_UPDATED', 'priority'));
  newUrls.slice(newHead).forEach((url) => push(url, 'URL_UPDATED', 'new'));
  priorityUrls.slice(reserved).forEach((url) => push(url, 'URL_UPDATED', 'priority'));

  const updatedUrls = [];
  for (const job of jobs.values()) {
    const candidates = job.urls.filter((url) => {
      const entry = ledger.urls[url];
      return fresh(entry) && entry.s && entry.m && entry.m > entry.s;
    });
    if (!candidates.length) continue;
    const selected = preferredOf(job, candidates) || candidates.find((url) => !isExcluded(url));
    if (!selected) continue;
    if (readSuppressed(selected, ledger.urls[selected], 'updated')) {
      readBlockedJobs.add(jobKeyOf(selected));
      continue;
    }
    updatedUrls.push(selected);
  }
  for (const url of updatedUrls) push(url, 'URL_UPDATED', 'updated');
  const backlog = entries
    .filter(([url, e]) => fresh(e) && !e.s && isEligible(jobOfUrl.get(url), url) && !isExcluded(url))
    .sort(([ua, a], [ub, b]) => Number(representatives.has(ub)) - Number(representatives.has(ua))
      || (b.m || '').localeCompare(a.m || '') || backlogRank(ua) - backlogRank(ub));
  for (const [url, entry] of backlog) {
    const key = jobKeyOf(url);
    if (readBlockedJobs.has(key)) continue;
    if (readSuppressed(url, entry, 'backlog')) {
      readBlockedJobs.add(key);
      continue;
    }
    push(url, 'URL_UPDATED', 'backlog');
  }

  entries
    .filter(([, e]) => e.gone && !e.d && !(e.o && !e.s) && !(e.g && daysBetween(e.g, today) < GONE_RECHECK_DAYS))
    .sort(([, a], [, b]) => String(b.gone).localeCompare(String(a.gone)))
    .forEach(([url]) => push(url, 'URL_DELETED', 'delete'));

  return out;
}

/**
 * URLs the planner deliberately did NOT plan because Google already has the
 * current version: notified URL_UPDATED with no lastmod change since, or gone
 * and already URL_DELETED. Logged every run so the saving is visible.
 * @param {object} ledger
 */
export function countDedupSkipped(ledger, { today = null, priority = [] } = {}) {
  const prioritySet = new Set(priority);
  let n = 0;
  for (const [url, e] of Object.entries(ledger.urls)) {
    if (today && prioritySet.has(url) && isFreshEntry(e, today) && isPriorityDue(e, today)) continue;
    if (e.gone ? Boolean(e.d) : Boolean(e.s && !(e.m && e.m > e.s))) n += 1;
  }
  return n;
}

/**
 * 1: Ticino or Grisons. 2: a French-speaking border canton, or a title people
 * search. 3: the rest. 4: known staffing agencies outside Ticino. "Has a listed Italian page" is no criterion: nearly
 * every job has one, so on 2026-12-23 group 1 held 3,679 of 3,876 new jobs and
 * the 200 requests followed the date alone.
 * @param {string[]} urls locale URLs of one job
 * @param {(url: string) => boolean} hasDemand
 * @param {string|null} [company]
 * @returns {1|2|3|4}
 */
export function newJobValueGroup(urls, hasDemand, company = null) {
  if (hasKnownStaffingBrandAlias(company) && !inCantons(urls, TICINO_PATH_RX)) return 4;
  if (inPreferredCanton(urls)) return 1;
  return inCantons(urls, DEMANDED_CANTON_PATH_RX) || urls.some(hasDemand) ? 2 : 3;
}

/**
 * Backlog tie-break when lastmod is equal or absent: Ticino before the other
 * cantons (it carries most JOB_LISTING clicks, seo-data pages-L28 2026-10),
 * then the Italian URL before its EN/DE/FR alternates. Stable sort keeps the
 * sitemap order inside each bucket.
 * @param {string} url
 */
export function backlogRank(url) {
  const path = url.slice(SITE_ORIGIN.length);
  const localized = /^\/(?:en|de|fr)\//.test(path) ? 1 : 0;
  const ticino = /^(?:\/(?:en|de|fr))?\/[a-z-]*-(?:ticino|tessin)\//.test(path) ? 0 : 2;
  return ticino + localized;
}

/**
 * Apply the outcome of one attempt to the ledger.
 * @param {object} ledger
 * @param {{url: string, type: string}} item
 * @param {'sent'|'not-job'|'not-live'|'still-live'|'transient'|'failed'} outcome
 *   `transient` (timeout, network error, 429/5xx) leaves the entry untouched,
 *   so the URL stays plannable on the next run. `not-live` (dataset-only URL,
 *   404/410: not published yet) parks it until the next quota day.
 * @param {string} today
 */
export function recordOutcome(ledger, item, outcome, today, { quotaReserved = false } = {}) {
  const e = ledger.urls[item.url] || (ledger.urls[item.url] = { f: today });
  if (outcome === 'sent') {
    if (item.type === 'URL_DELETED') e.d = today; else { e.s = today; delete e.n; delete e.u; }
    if (!quotaReserved) ledger.days[today] = spentOn(ledger, today) + 1;
  } else if (outcome === 'not-job') {
    e.n = today;
  } else if (outcome === 'not-live') {
    e.u = today;
  } else if (outcome === 'still-live') {
    e.g = today;
  }
}


const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\f' || c === '\r';
/** ASCII-only lower-casing: `toLowerCase()` would map U+212A (Kelvin) to `k`. */
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/** Elements whose content is text, not markup, up to the matching end tag (`noscript` with scripting on). */
const RAW_TEXT_TAGS = new Set(['style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);

/**
 * Tokenize the start/end tag opened at `html[i]` like the WHATWG tokenizer:
 * the tag name ends at whitespace, `/` or `>`; an attribute name ends at
 * whitespace, `/`, `>` or `=` (a leading `=` belongs to the name); an unquoted
 * value ends ONLY at ASCII whitespace or `>` (so `noindex/` keeps its slash);
 * the first occurrence of a repeated attribute wins. Values are returned raw.
 * Returns null when the document ends inside the tag (a browser drops it).
 * @returns {{name: string, closing: boolean, attrs: Map<string, string>, end: number, selfClosing: boolean} | null}
 */
function readTag(html, i) {
  const n = html.length;
  let k = i + 1;
  const closing = html[k] === '/';
  if (closing) k++;
  const nameStart = k;
  while (k < n && !isWs(html[k]) && html[k] !== '/' && html[k] !== '>') k++;
  const name = asciiLower(html.slice(nameStart, k));
  const attrs = new Map();
  let selfClosing = false;
  for (;;) {
    while (k < n && (isWs(html[k]) || html[k] === '/')) {
      if (html[k] === '/' && html[k + 1] === '>') selfClosing = true;
      k++;
    }
    if (k >= n) return null;
    if (html[k] === '>') return { name, closing, attrs, end: k, selfClosing };
    const nameFrom = k++;
    while (k < n && !isWs(html[k]) && html[k] !== '/' && html[k] !== '>' && html[k] !== '=') k++;
    const attrName = asciiLower(html.slice(nameFrom, k));
    let q = k;
    while (q < n && isWs(html[q])) q++;
    let value = '';
    if (html[q] === '=') {
      q++;
      while (q < n && isWs(html[q])) q++;
      const c = html[q];
      if (c === '"' || c === "'") {
        const close = html.indexOf(c, q + 1);
        if (close === -1) return null;
        value = html.slice(q + 1, close);
        q = close + 1;
      } else {
        const from = q;
        while (q < n && !isWs(html[q]) && html[q] !== '>') q++;
        if (q >= n) return null;
        value = html.slice(from, q);
      }
    }
    if (!attrs.has(attrName)) attrs.set(attrName, value);
    k = q;
  }
}

/**
 * Index just after the end of a `<script>` element whose start tag ended at
 * `from - 1`, or -1 if it never closes. Follows the script data states: after
 * `<!--` the element is "escaped", and a `<script` inside it opens a "double
 * escaped" section in which `</script>` does NOT close the element, until `-->`.
 */
function scriptEnd(html, from) {
  const re = /<!--->|<!-->|<!--|-->|<(\/?)script(?=[\t\n\f\r />])/gi;
  re.lastIndex = from;
  let state = 0; // 0 plain, 1 escaped, 2 double escaped
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[0] === '<!--->' || m[0] === '<!-->' || m[0] === '-->') state = 0;
    else if (m[0] === '<!--') { if (state === 0) state = 1; }
    else if (!m[1]) { if (state === 1) state = 2; }
    else if (state === 2) state = 1;
    else {
      const tag = readTag(html, m.index);
      return tag ? tag.end + 1 : -1;
    }
  }
  return -1;
}

/**
 * The attributes of the real `<meta>` start tags of a document, as an HTML
 * parser with scripting enabled (Googlebot) sees them. The dangerous error is
 * counting a `<meta>` the parser would not treat as an element: it turns an
 * indexable page into a URL_DELETED. A missed meta costs at most an extra
 * URL_UPDATED or a deferred delete, so in doubt a meta is not counted, and an
 * inert context that is never closed swallows the rest of the document.
 * Not markup: comments (also unclosed, `<!-->`, `<!--->`), bogus comments, the
 * contents of raw-text/RCDATA elements (script, style, textarea, title, xmp,
 * iframe, noembed, noframes, and `noscript`, which is raw text when scripting
 * is on), everything after `<plaintext>`, a document with a `<frameset>` (the
 * parser may drop the body built so far or ignore the tags after it, so nothing
 * is counted), and metas inside `<template>`
 * (inert fragment), `<select>` (the parser ignores a meta start tag there) or
 * `<svg>`/`<math>` (foreign elements, not HTML). Template, select and foreign
 * content are tracked with a depth, so inner comments and raw-text are still
 * handled. Foreign content is coarser than the parser (an HTML integration
 * point such as `foreignObject` is not re-entered), which only errs on the safe
 * side. One linear pass, no dependencies.
 * @param {string} html
 * @returns {Map<string, string>[]} raw attribute values of each counted meta
 */
function metaElements(html) {
  const metas = [];
  let template = 0;
  let foreign = 0;
  let select = false;
  let i = html.indexOf('<');
  while (i !== -1 && i < html.length) {
    if (html.startsWith('<!--', i)) {
      if (html.startsWith('<!-->', i)) { i += 5; }
      else if (html.startsWith('<!--->', i)) { i += 6; }
      else {
        const close = /--!?>/g; // one scan, stops at the first `-->` or `--!>`
        close.lastIndex = i + 4;
        const m = close.exec(html);
        if (!m) break; // unclosed comment runs to the end of the document
        i = m.index + m[0].length;
      }
    } else if (html[i + 1] === '!' || html[i + 1] === '?' || (html[i + 1] === '/' && !/[a-zA-Z]/.test(html[i + 2] ?? ''))) {
      // Bogus comment (`<!DOCTYPE`, `<![CDATA[`, `<?`, `</` + non-letter): runs to the first `>`, or to the end of the document. `</>` is just ignored.
      if (html.startsWith('</>', i)) { i += 3; }
      else {
        const e = html.indexOf('>', i + 2);
        if (e === -1) break;
        i = e + 1;
      }
    } else if (/^<\/?[a-zA-Z]/.test(html.slice(i, i + 3))) {
      const tag = readTag(html, i);
      if (!tag) break;
      const { name, closing } = tag;
      i = tag.end + 1;
      if (name === 'template') template = closing ? Math.max(0, template - 1) : template + 1;
      else if (name === 'select') select = !closing;
      else if (name === 'svg' || name === 'math') foreign = closing ? Math.max(0, foreign - 1) : foreign + (tag.selfClosing ? 0 : 1);
      else if (closing) { /* other end tags are not markup we track */ }
      else if (name === 'plaintext') break; // the rest of the document is text
      else if (name === 'frameset') return []; // the parser may drop the body, or ignore every meta after it: count nothing
      else if (name === 'script') {
        const e = scriptEnd(html, i);
        if (e === -1) break;
        i = e;
      } else if (RAW_TEXT_TAGS.has(name)) {
        const closer = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'ig');
        closer.lastIndex = i;
        const m = closer.exec(html);
        if (!m) break; // unclosed raw-text element swallows the rest
        const end = readTag(html, m.index);
        if (!end) break;
        i = end.end + 1;
      } else if (name === 'meta' && !template && !select && !foreign) metas.push(tag.attrs);
    } else {
      i += 1;
    }
    i = html.indexOf('<', i);
  }
  return metas;
}

/**
 * True when a `<meta name=robots|googlebot>` tag of the document carries a
 * `noindex` (or `none`) directive. Reads each tag's attributes the way the
 * HTML tokenizer does — double-quoted, single-quoted or UNQUOTED values, in any
 * attribute order — because the published HTML is minified and drops the
 * quotes (`<meta name=robots content=noindex,follow>`, seen live on
 * 2026-12-04). Directives are split on ASCII whitespace and commas and compared
 * as whole ASCII-lower-cased tokens, so `index, follow, max-snippet:-1` is not
 * noindex and neither is `noindex` with a trailing non-ASCII character.
 * @param {string} html
 */
export function hasRobotsNoindex(html) {
  for (const attrs of metaElements(String(html))) {
    const name = asciiLower(decodeHtmlText(attrs.get('name') ?? ''));
    if (name !== 'robots' && name !== 'googlebot') continue;
    const content = asciiLower(decodeHtmlText(attrs.get('content') ?? ''));
    if (content.split(/[\t\n\f\r ,]+/).some((d) => d === 'noindex' || d === 'none')) return true;
  }
  return false;
}

/**
 * Classify a live response for the planned notification type.
 * URL_UPDATED requires a 200 job page carrying JobPosting and no noindex.
 * URL_DELETED requires the page to be really gone for Google: 404/410, or a
 * 200 with a robots noindex (Google's Indexing API removal contract).
 * @param {'URL_UPDATED'|'URL_DELETED'} type
 * @param {{status: number, html?: string}} res
 * A 429/5xx is `transient`: the edge said nothing about the page itself.
 * @returns {'ok'|'not-job'|'still-live'|'transient'}
 */
export function judgeLive(type, { status, html = '' }) {
  if (status === 429 || status >= 500) return 'transient';
  const noindex = hasRobotsNoindex(html);
  if (type === 'URL_DELETED') {
    if (status === 404 || status === 410) return 'ok';
    if (status === 200 && noindex) return 'ok';
    return 'still-live';
  }
  if (status !== 200 || noindex) return 'not-job';
  return /"@type"\s*:\s*"JobPosting"/.test(html) ? 'ok' : 'not-job';
}
