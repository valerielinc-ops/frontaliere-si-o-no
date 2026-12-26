#!/usr/bin/env node
/**
 * fachkraft.ch GmbH job parser — Fetcher and job builder.
 *
 * Source: https://www.fachkraft.ch/stellen/
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllFachkraftJobs()  — Fetch and parse all jobs
 *   - isFachkraftJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { resolveReportedPostingDate } from './job-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookup as dnsLookup } from 'node:dns/promises';
import { gateLookup, MAX_CONCURRENT_LOOKUPS } from './dns-lookup-gate.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, SNAPSHOT_VALIDATED_PARTIAL } from './crawler-template.mjs';
import { extractDetailFields } from './prospector/extract.mjs';
import { politeFetch } from './prospector/polite-fetch.mjs';
import { resolveProspectorFetch } from './prospector/public-fetch-policy.mjs';
import {
  resolveDetailOrListingSwissGeography,
  sourceBackedSwissGeographyFields,
} from './prospector/location-evidence.mjs';
import {
  createSpecUrlPolicy,
  geographyFieldsForDecision,
  loadSpec,
} from './prospector/spec-crawler.mjs';
import { DATA_ROOT } from './prospector/config.mjs';
import {
  detectJinaErrorBody,
  fetchHtmlViaJinaWithRetry,
  looksLikeAntiBotChallenge,
} from './jina-proxy.mjs';
import { fachkraftApplicationFromPosting, sameFachkraftPostingRoute, verifiedFachkraftApplicationUrl } from './fachkraft-application-route.mjs';
import { WAF_IP_BLOCK_STATUS } from './transient-fetch.mjs';
import {
  DETAIL_REVISION_FIELD,
  buildRevisionStamp,
  detailCodeRevision,
  formatReusePlan,
  formatReuseResult,
  planDetailFetches,
  resolveRefreshDays,
  stableStringify,
  summarizeStampAge,
} from './detail-reuse.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const FACHKRAFT_KEY = 'fachkraft';
export const FACHKRAFT_COMPANY_NAME = 'fachkraft.ch GmbH';
export const FACHKRAFT_COMPANY_DOMAIN = 'fachkraft.ch';

const CAREER_URL = 'https://www.fachkraft.ch/stellen/';
const FACHKRAFT_MAX_LISTING_PAGES = 300;

export const FACHKRAFT_DESCRIPTION_MIN_WORDS = 50;
export const FACHKRAFT_FETCH_BUDGET = Object.freeze({
  requestTimeoutMs: 15_000,
  // fachkraft.ch rate-limits (HTTP 429) after a few hundred sequential detail
  // requests even at the polite 1 req/host-delay pace; a single retry (#7134)
  // exhausts before the site's cooldown window clears. politeFetch already
  // renews the shared host cooldown from Retry-After on every fresh 429
  // (bounded 60s/attempt), so more attempts buy proportionally more patience
  // — well within the 90-minute run budget below.
  retries: 4,
  retryBaseMs: 2_000,
  runTimeoutMs: 90 * 60_000,
  detailWorkers: 4,
});

// Every published detail page is read again at least this often (detail-reuse.mjs
// staggers the deadlines between half the window and the window).
// `JOBS_FACHKRAFT_DETAIL_REFRESH_DAYS=0` reads every page on every run.
export const FACHKRAFT_DETAIL_REFRESH_DAYS = 7;
// Re-reads of already published details per run, as a multiple of the even daily
// share (candidates / window). 2 because the deadlines of pages read on the same
// day all fall in the second half of the window. The cap makes a first run
// without stamps, a parser change or a listing redesign spread over a few runs
// instead of asking the origin for ~3.000 pages at once, which its WAF blocks.
const FACHKRAFT_REFRESH_SHARE = 2;
// Consecutive refusals (403, 429, challenge page) after which a run stops re-reading: the origin
// has blocked this address, and the records it has not reached keep their data.
const FACHKRAFT_REFRESH_REFUSAL_LIMIT = 10;
// When a re-read failed. The stamp keeps saying when the page was last read;
// this only sends the record to the back of the queue, so pages that keep
// failing cannot hold the others back. A successful read drops it.
const FACHKRAFT_FAILED_AT_FIELD = '_detailFailedAt';
const FACHKRAFT_LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
// The code that turns a detail page into the stored fields.
const FACHKRAFT_CODE_REVISION_FILES = [
  'fachkraft-job-parser.mjs',
  'fachkraft-application-route.mjs',
  'prospector/extract.mjs',
  'prospector/location-evidence.mjs',
].map((file) => path.join(FACHKRAFT_LIB_DIR, file));

const FACHKRAFT_EXISTING_SLICE = path.join(DATA_ROOT, 'jobs', 'by-crawler', `${FACHKRAFT_KEY}.json`);

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

const LOCATION_TOKEN_MIN_LENGTH = 3;

// Significant words of a location string: strips canton codes (2 letters),
// postal codes (pure digits) and other short noise so `locationsMatch()`
// below compares the actual place name rather than a raw substring. Formats
// like "Zürich" / "Zürich, ZH" / "8000 Zürich" all reduce to ["zurich"].
function locationTokens(value) {
  return normalize(value)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= LOCATION_TOKEN_MIN_LENGTH && !/^\d+$/.test(token));
}

// Two location strings are the same place when the shorter one's significant
// tokens are all present in the other's — robust to formatting drift between
// runs (canton suffix, postal code, punctuation added/removed) that broke the
// previous `existingLocation.includes(rowLocation)` substring check (#7250).
function locationsMatch(a, b) {
  const tokensA = locationTokens(a);
  const tokensB = locationTokens(b);
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  const [shorter, longer] = tokensA.length <= tokensB.length ? [tokensA, tokensB] : [tokensB, tokensA];
  return shorter.every((token) => longer.includes(token));
}

function wordCount(value = '') {
  return normalizeSpace(value).split(/\s+/u).filter(Boolean).length;
}

export function isPublishableFachkraftDescription(value = '') {
  return wordCount(stripHtml(value)) >= FACHKRAFT_DESCRIPTION_MIN_WORDS;
}

function boundedInteger(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function abortError(message, code = 'ERR_FACHKRAFT_ABORTED') {
  const error = new Error(message);
  error.name = 'AbortError';
  error.code = code;
  error.retryable = false;
  return error;
}

function raceWithSignal(promise, signal, message) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason || abortError(message));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason || abortError(message));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}

function throwIfAborted(signal, message) {
  if (signal?.aborted) throw signal.reason || abortError(message);
}

function rescueBodyRejectionReason(body, label, { source = 'browser' } = {}) {
  // The short-body/error-envelope heuristic belongs to Jina's 200 response
  // contract. Browser rendering can legitimately return a compact detail page
  // (especially when the page is mostly structured data), so applying this
  // check to browser output turns a valid detail rescue into a false failure.
  if (source === 'jina') {
    const jinaReason = detectJinaErrorBody(body);
    if (jinaReason) return jinaReason;
  }
  if (looksLikeAntiBotChallenge(body)) return 'anti-bot challenge marker';
  if (/^listing(?: page \d+)?$/u.test(label)
    && !/<li\b[^>]*\bclass\s*=\s*["'][^"']*\bff-job-entry\b[^"']*["']/iu.test(String(body))) {
    return 'listing has no ff-job-entry cards';
  }
  return null;
}

function combineSignals(...signals) {
  const active = signals.filter(Boolean);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

function createBoundedRuntime(options, runSignal) {
  const envRequestTimeout = String(process.env.JOBS_CRAWLER_TIMEOUT_MS || '').trim();
  const requestTimeoutMs = boundedInteger(
    options.requestTimeoutMs ?? (envRequestTimeout || undefined),
    FACHKRAFT_FETCH_BUDGET.requestTimeoutMs,
    { min: 10, max: FACHKRAFT_FETCH_BUDGET.requestTimeoutMs },
  );
  const retries = boundedInteger(options.retries, FACHKRAFT_FETCH_BUDGET.retries, { min: 0, max: 6 });
  const retryBaseMs = boundedInteger(options.retryBaseMs, FACHKRAFT_FETCH_BUDGET.retryBaseMs, {
    min: 0,
    max: 10_000,
  });
  // Every direct request carries the public-DNS policy's npm-undici dispatcher
  // (politeFetch). Node's bundled fetch rejects that dispatcher under undici 8
  // ("invalid onRequestStart method"), so default to the paired fetch.
  const fetchImpl = resolveProspectorFetch(options.fetchImpl);
  // `raceWithSignal` below only stops *waiting* on a timed-out lookup, not the
  // underlying `lookupImpl` call itself (node:dns/promises has no cancellation
  // hook) — gate it so abandoned lookups can't pile up unbounded (#7149 item 3).
  const lookupImpl = gateLookup(options.lookupImpl || dnsLookup, MAX_CONCURRENT_LOOKUPS);
  const sleepImpl = options.sleepImpl || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  const boundedFetch = async (url, init = {}) => {
    const requestSignal = AbortSignal.timeout(requestTimeoutMs);
    const signal = combineSignals(init.signal, requestSignal, runSignal);
    if (signal.aborted) throw signal.reason || abortError(`fachkraft request aborted for ${url}`);
    return raceWithSignal(
      Promise.resolve().then(() => fetchImpl(url, { ...init, signal })),
      signal,
      `fachkraft request timeout for ${url}`,
    );
  };
  const boundedLookup = (hostname, lookupOptions) => raceWithSignal(
    lookupImpl(hostname, lookupOptions),
    combineSignals(AbortSignal.timeout(requestTimeoutMs), runSignal),
    `fachkraft DNS timeout for ${hostname}`,
  );
  return {
    requestTimeoutMs,
    retries,
    retryBaseMs,
    fetchImpl: boundedFetch,
    lookupImpl: boundedLookup,
    sleepImpl,
  };
}

function classBody(html, className, tags = 'p|div|span') {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(
    `<(${tags})\\b[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i',
  ).exec(html);
  return stripHtml(match?.[2] || '');
}

function htmlAttribute(attributes, name) {
  return new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(attributes)?.[1] || '';
}

function parseFachkraftListingNavigation(html, currentUrl) {
  const source = String(html || '');
  const countMatch = /\bdata-count\s*=\s*["'](\d+)["']/i.exec(source);
  const declaredCount = countMatch ? Number(countMatch[1]) : null;
  let nextUrl = null;

  for (const match of source.matchAll(/<a\b[^>]*>/gi)) {
    const attributes = match[0];
    const className = htmlAttribute(attributes, 'class');
    const rel = htmlAttribute(attributes, 'rel');
    const ariaLabel = htmlAttribute(attributes, 'aria-label');
    if (!/\bff-pagination__next\b/i.test(className)
      && !/^next$/i.test(rel)
      && !/\b(next|weiter|successiva)\b/i.test(ariaLabel)) continue;
    const href = htmlAttribute(attributes, 'href');
    if (!href) continue;
    try {
      nextUrl = new URL(href, currentUrl).toString();
    } catch {
      throw new Error('fachkraft listing pagination contained an invalid next URL');
    }
    break;
  }

  return { declaredCount, nextUrl };
}

/** Parse the authoritative current listing index. Malformed cards fail closed. */
export function parseFachkraftListingPage(html = '') {
  const cards = [...String(html).matchAll(
    /<li\b([^>]*\bclass\s*=\s*["'][^"']*\bff-job-entry\b[^"']*["'][^>]*)>([\s\S]*?)<\/li>/gi,
  )];
  if (cards.length === 0) {
    throw new Error('fachkraft listing page contained no ff-job-entry cards');
  }

  const rows = [];
  const malformed = [];
  for (const [index, card] of cards.entries()) {
    const attributes = card[1];
    const body = card[2];
    const anchor = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(body);
    const canton = /\bdata-canton\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1] || '';
    const title = normalizeSpace(stripHtml(anchor?.[2] || ''));
    const url = normalizeSpace(anchor?.[1] || '');
    const teaser = normalizeSpace(classBody(body, 'ff-job-entry__description', 'p|div'));
    const location = normalizeSpace(
      classBody(body, 'ff-job-entry__region', 'div|p').replace(/^Region\s*:\s*/i, ''),
    );
    if (!title || !url || !teaser || !isTrustedDomain(url)) {
      malformed.push(index + 1);
      continue;
    }
    rows.push({
      title,
      url,
      teaser,
      location,
      addressLocality: location,
      addressRegion: canton.toUpperCase(),
      addressCountry: 'CH',
      country: 'CH',
    });
  }
  if (malformed.length > 0) {
    throw new Error(
      `fachkraft listing snapshot malformed: ${malformed.length}/${cards.length} cards (first: ${malformed.slice(0, 5).join(', ')})`,
    );
  }

  const byUrl = new Map();
  for (const row of rows) byUrl.set(row.url, row);
  if (byUrl.size !== rows.length) {
    throw new Error(`fachkraft listing snapshot has ${rows.length - byUrl.size} duplicate URL card(s)`);
  }
  return [...byUrl.values()];
}

function readExistingFachkraftJobs(options = {}) {
  if (Array.isArray(options.existingJobs)) return options.existingJobs;
  const existingJobsPath = options.existingJobsPath || FACHKRAFT_EXISTING_SLICE;
  if (!fs.existsSync(existingJobsPath)) return [];
  const raw = JSON.parse(fs.readFileSync(existingJobsPath, 'utf8'));
  return Array.isArray(raw) ? raw : Array.isArray(raw?.jobs) ? raw.jobs : [];
}

function currentSourceText(job, field) {
  const locale = String(job?.sourceLang || 'de');
  const localized = job?.[`${field}ByLocale`]?.[locale];
  return normalizeSpace(localized || job?.[field] || '');
}

/**
 * Revision of one listing card. The source publishes no modification time, so
 * the revision is the hash of everything the card says (title, teaser, place):
 * a card that reads differently is read again at once, and an edit below the
 * teaser is caught by the rotation.
 */
function listingCardRevision(row) {
  return {
    modifiedAt: '',
    contentHash: createHash('sha1').update(stableStringify(row)).digest('hex').slice(0, 16),
  };
}

// Which due re-reads go first when a run cannot take them all: records whose
// last re-read did not fail, among them changed cards, then expired deadlines
// (oldest read first), then records with no valid stamp; failed ones last,
// longest-waiting first.
const REFRESH_PRIORITY = { rotation: 1, code: 2, unstamped: 3 };

/**
 * Split the cached rows into the ones read again now and the ones published
 * from the previous slice without a request.
 */
function planCachedRefresh(candidates, { codeRevision, nowMs, refreshDays }) {
  const plan = planDetailFetches({
    urls: candidates.map((item) => item.row.url),
    revisionByUrl: Object.fromEntries(candidates.map((item) => [item.row.url, item.revision])),
    previousJobs: candidates.map((item) => item.existing),
    codeRevision,
    storedBody: stripHtml,
    nowMs,
    refreshDays,
  });
  const readAt = (item) => Date.parse(item.existing?.[DETAIL_REVISION_FIELD]?.fetchedAt || '') || 0;
  const failedAt = (item) => Date.parse(item.existing?.[FACHKRAFT_FAILED_AT_FIELD] || '') || 0;
  const priority = (item) => REFRESH_PRIORITY[plan.fetchReasons.get(item.row.url)] || 0;
  const due = candidates
    .filter((item) => plan.fetchReasons.has(item.row.url))
    .sort((a, b) => failedAt(a) - failedAt(b) || priority(a) - priority(b) || readAt(a) - readAt(b) || a.index - b.index);
  const limit = refreshDays > 0
    ? Math.ceil((candidates.length / refreshDays) * FACHKRAFT_REFRESH_SHARE)
    : due.length;
  const refresh = due.slice(0, limit);
  const refreshed = new Set(refresh);
  return { plan, refresh, keep: candidates.filter((item) => !refreshed.has(item)), deferred: due.length - refresh.length };
}

function reusableExistingListing(row, existing) {
  if (!existing || normalize(currentSourceText(existing, 'title')) !== normalize(row.title)) return null;
  // An otherwise reusable cached body with unknown/legacy provenance must be
  // refreshed: the source detail may now expose a verified JobPosting date.
  if (existing.postingDateSource !== 'reported') return null;
  const description = currentSourceText(existing, 'description');
  if (!isPublishableFachkraftDescription(description)) return null;
  const existingLocation = normalizeSpace(existing.location || existing.addressLocality || '');
  const rowLocation = normalizeSpace(row.location || '');
  const locationMatches = Boolean(
    existingLocation && (!rowLocation || locationsMatch(existingLocation, rowLocation)),
  );
  const location = locationMatches ? existingLocation : rowLocation || existingLocation;
  const preGeography = {
    ...row,
    location,
    // When the location diverged (locationMatches === false), `location` above was
    // just refreshed to rowLocation from the current listing; falling back to
    // existing.addressLocality/canton here would pair that fresh location with a
    // stale city/canton from a previous run (#7249). Only reuse the existing
    // addressLocality/canton when location did NOT change, leaving
    // resolveDetailOrListingSwissGeography to decide from row.addressRegion/
    // current listing text otherwise.
    addressLocality: (locationMatches ? existing.addressLocality : '') || rowLocation || location,
    addressRegion: row.addressRegion || (locationMatches ? existing.addressRegion || existing.canton || '' : ''),
    addressCountry: existing.addressCountry || existing.country || row.addressCountry,
    country: existing.country || existing.addressCountry || row.country,
  };
  const geography = geographyFieldsForDecision(resolveDetailOrListingSwissGeography({}, preGeography));
  if (!geography) return null;
  // Merge the accepted geography fields in now (parity with freshDetailListing
  // below): the acceptance decision above is the ONLY authoritative evaluation
  // of this listing's geography. Downstream (fetchAllFachkraftJobs) must read
  // these fields as-is rather than re-deriving them, because that decision can
  // legitimately accept a listing via loose canton inference (no explicit
  // addressLocality/addressRegion) while the fields synthesized here as a
  // fallback are not guaranteed to pass the same evaluator's *stricter*
  // explicit-evidence branch a second time — re-running it would silently
  // drop a listing already counted as published in the snapshot audit (#7134).
  return {
    ...preGeography,
    ...geography,
    description,
    // The application URL was bound to the posting's reference when its page was
    // last read; the route and key are checked again here, and the rotation
    // re-reads the page itself.
    applyUrl: verifiedFachkraftApplicationUrl(existing.applyUrl, row.url),
    revisionStamp: existing[DETAIL_REVISION_FIELD],
    detailFailedAt: existing[FACHKRAFT_FAILED_AT_FIELD],
    // Cached legacy/crawl dates are not evidence of employer publication.
    postedDate: resolveReportedPostingDate(existing),
    employmentType: existing.employmentType || existing.contract || '',
    ...(existing.postalCode ? { postalCode: existing.postalCode } : {}),
    ...(existing.streetAddress ? { streetAddress: existing.streetAddress } : {}),
  };
}

// The pipeline lays the published text out with bullets and line breaks the page
// does not have. A re-read that says the same keeps the published text, or every
// rotation would rewrite the record (and rebuild its pages) for whitespace.
function keepPublishedText(fresh, cached) {
  const letters = (text) => String(text || '').replace(/[\s•]+/gu, '');
  return letters(fresh.description) === letters(cached.description)
    ? { ...fresh, description: cached.description }
    : fresh;
}

function freshDetailListing(row, page) {
  const detail = extractDetailFields(page.body, page.url || row.url);
  const decision = resolveDetailOrListingSwissGeography(detail, row);
  const geography = geographyFieldsForDecision(decision);
  const description = normalizeSpace(stripHtml(detail.description || ''));
  if (!geography || !isPublishableFachkraftDescription(description)) return null;
  return {
    ...row,
    ...geography,
    title: normalizeSpace(detail.title || row.title),
    description,
    postedDate: detail.postedDate || null,
    applyUrl: sameFachkraftPostingRoute(page.url || row.url, row.url)
      ? fachkraftApplicationFromPosting(page.body, row.url) : '',
    employmentType: detail.employmentType || '',
  };
}

export async function fetchFachkraftPage(
  url,
  transport,
  urlPolicy,
  signal,
  label,
  fetchJinaImpl = fetchHtmlViaJinaWithRetry,
  fetchBrowserImpl,
  { allowRescue = true } = {},
) {
  const startedAt = Date.now();
  const result = await politeFetch(url, {
    urlPolicy,
    dispatcher: urlPolicy.dispatcher,
    fetchImpl: (target, init) => transport.fetchImpl(target, {
      ...init,
      signal: combineSignals(init?.signal, signal),
    }),
    lookupImpl: transport.lookupImpl,
    sleepImpl: (ms) => raceWithSignal(
      transport.sleepImpl(ms),
      signal,
      `fachkraft ${label} retry/politeness sleep aborted`,
    ),
    retries: transport.retries,
    retryBaseMs: transport.retryBaseMs,
    timeoutMs: transport.requestTimeoutMs,
  });
  throwIfAborted(signal, `fachkraft ${label} transport aborted`);
  const jinaOptions = {
    timeoutMs: transport.requestTimeoutMs,
    retries: transport.retries,
    retryBaseMs: transport.retryBaseMs,
    fetchImpl: (target, init = {}) => transport.fetchImpl(target, {
      ...init,
      signal: combineSignals(init.signal, signal),
    }),
    sleepImpl: (ms) => raceWithSignal(
      transport.sleepImpl(ms),
      signal,
      `fachkraft ${label} Jina rescue sleep aborted`,
    ),
  };

  const rescueWithJina = async (reason) => {
    try {
      throwIfAborted(signal, `fachkraft ${label} Jina rescue aborted`);
      console.warn(`⚠️ fachkraft ${label} returned ${reason} — trying Jina egress rescue`);
      const rescued = await fetchJinaImpl(url, jinaOptions);
      throwIfAborted(signal, `fachkraft ${label} Jina rescue aborted`);
      const rejectionReason = rescueBodyRejectionReason(rescued, label, { source: 'jina' });
      if (rejectionReason) {
        console.warn(`⚠️ fachkraft ${label} Jina rescue unusable (${rejectionReason}); trying browser rescue`);
        return null;
      }
      return rescued;
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error;
      console.warn(`⚠️ fachkraft ${label} Jina rescue failed: ${error?.message || error}`);
      return null;
    }
  };

  const connectionLevelFailure = !result.policyBlocked
    && !result.blockedByRobots
    && !result.status
    && Boolean(result.transportError);
  const hardWafResponse = WAF_IP_BLOCK_STATUS.has(Number(result.status));
  // A timeout means this source request did not answer within the crawler's
  // bounded deadline. Replaying it through Jina/browser would multiply the
  // deadline cost without distinguishing a slow origin from a blocked egress;
  // keep the standard connection-level soft-exit for it, but reserve rescue
  // attempts for transport failures that a clean route can actually change.
  const routeRescueEligible = connectionLevelFailure && result.transportError !== 'timeout';
  const routeRescueEligibleWithPolicy = !result.policyBlocked
    && !result.blockedByRobots
    && (routeRescueEligible || hardWafResponse);
  let rescuedBody = null;
  if (allowRescue && routeRescueEligibleWithPolicy) {
    const reason = connectionLevelFailure
      ? `transport ${result.transportError || 'other'}`
      : `HTTP ${result.status}`;
    rescuedBody = await rescueWithJina(reason);
  }

  const directChallenge = result.ok && looksLikeAntiBotChallenge(result.body);
  const antiBotResponse = directChallenge || hardWafResponse;
  if (allowRescue && !rescuedBody && directChallenge) rescuedBody = await rescueWithJina('anti-bot challenge');

  if (rescuedBody) {
    return { ...result, ok: true, body: rescuedBody, status: 200, proxiedBy: 'jina' };
  }

  const browserRescueEligible = allowRescue && !result.policyBlocked
    && !result.blockedByRobots
    && (routeRescueEligible || antiBotResponse);
  if (browserRescueEligible && typeof fetchBrowserImpl === 'function') {
    try {
      throwIfAborted(signal, `fachkraft ${label} browser rescue aborted`);
      const rendered = await raceWithSignal(
        fetchBrowserImpl(url, {
          timeoutMs: transport.requestTimeoutMs,
          signal,
        }),
        signal,
        `fachkraft ${label} browser rescue aborted`,
      );
      throwIfAborted(signal, `fachkraft ${label} browser rescue aborted`);
      const rejectionReason = rescueBodyRejectionReason(rendered, label, { source: 'browser' });
      if (typeof rendered === 'string' && rendered.trim() && !rejectionReason) {
        return { ...result, ok: true, body: rendered, status: 200, proxiedBy: 'browser' };
      }
      if (rejectionReason) {
        console.warn(`⚠️ fachkraft ${label} browser rescue unusable (${rejectionReason})`);
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error;
      console.warn(`⚠️ fachkraft ${label} browser rescue failed: ${error?.message || error}`);
    }
  }

  if (result.ok && !directChallenge) return result;
  if (directChallenge) {
    const error = new Error(`fachkraft ${label} returned an exhausted anti-bot challenge`);
    error.status = result.status;
    error.retryable = false;
    error.antiBotExhausted = true;
    throw error;
  }
  const reason = result.policyBlocked
    ? result.error || 'public URL policy rejected the request'
    : result.blockedByRobots ? 'robots.txt denied the request'
      : result.status ? `HTTP ${result.status}`
        : `transport ${result.transportError || 'other'}`;
  const error = new Error(
    `fachkraft ${label} failed after <=${transport.retries + 1} attempt(s) in ${Date.now() - startedAt}ms: ${reason}`,
  );
  const hasHttpStatus = Number.isFinite(result.status) && result.status > 0;
  const preserveStatusSentinel = result.policyBlocked || result.blockedByRobots;
  if (hasHttpStatus || preserveStatusSentinel) error.status = result.status;
  error.retryable = connectionLevelFailure;
  if (result.transportError) error.transportError = result.transportError;
  if (antiBotResponse) error.antiBotExhausted = true;
  throw error;
}

async function fetchFachkraftListingSnapshot({
  transport,
  urlPolicy,
  signal,
  maxPages,
  fetchJinaImpl,
  fetchBrowserImpl,
}) {
  const rows = [];
  const seenPages = new Set();
  const seenRows = new Set();
  let duplicateListingUrls = 0;
  let declaredCount = null;
  const declaredCounts = [];
  let nextUrl = CAREER_URL;
  let pages = 0;

  while (nextUrl) {
    const pageUrl = new URL(nextUrl, CAREER_URL).toString();
    if (seenPages.has(pageUrl)) {
      throw new Error(`fachkraft listing pagination cycle detected at ${pageUrl}`);
    }
    if (pages >= maxPages) {
      throw new Error(`fachkraft listing pagination exceeded ${maxPages} pages`);
    }
    seenPages.add(pageUrl);

    const listingPage = await fetchFachkraftPage(
      pageUrl,
      transport,
      urlPolicy,
      signal,
      pages === 0 ? 'listing' : `listing page ${pages + 1}`,
      fetchJinaImpl,
      fetchBrowserImpl,
    );
    const pageRows = parseFachkraftListingPage(listingPage.body);
    const navigation = parseFachkraftListingNavigation(listingPage.body, pageUrl);
    if (pages === 0 && navigation.declaredCount === null) {
      throw new Error('fachkraft initial listing missing authoritative data-count');
    }
    if (navigation.declaredCount !== null) {
      declaredCounts.push(navigation.declaredCount);
      if (declaredCount !== null && declaredCount !== navigation.declaredCount) {
        console.warn(
          `⚠️ fachkraft listing declared count changed across pages: `
          + `${declaredCount}/${navigation.declaredCount}; continuing to collect the maximum observed snapshot`,
        );
      }
      declaredCount = navigation.declaredCount;
    }
    const pageSeenRows = new Set();
    for (const row of pageRows) {
      if (pageSeenRows.has(row.url)) {
        throw new Error(
          `fachkraft listing page contains duplicate URL: ${row.url}`,
        );
      }
      pageSeenRows.add(row.url);
      if (seenRows.has(row.url)) {
        duplicateListingUrls++;
        console.warn(
          `⚠️ fachkraft listing snapshot repeated URL across pages; keeping the first occurrence: ${row.url}`,
        );
        continue;
      }
      seenRows.add(row.url);
      rows.push(row);
    }

    pages++;
    nextUrl = navigation.nextUrl;
  }

  const distinctDeclaredCounts = [...new Set(declaredCounts)];
  const listingCountDrift = distinctDeclaredCounts.length > 1;
  const declaredCountMin = distinctDeclaredCounts.length > 0 ? Math.min(...distinctDeclaredCounts) : null;
  const declaredCountMax = distinctDeclaredCounts.length > 0 ? Math.max(...distinctDeclaredCounts) : null;
  if (!listingCountDrift && declaredCount !== null && rows.length !== declaredCount) {
    throw new Error(
      `fachkraft listing pagination incomplete: collected ${rows.length}/${declaredCount} cards across ${pages} page(s)`,
    );
  }
  return {
    rows,
    pages,
    declaredCount: listingCountDrift ? null : declaredCount,
    declaredCounts: distinctDeclaredCounts,
    declaredCountMin,
    declaredCountMax,
    duplicateListingUrls,
    listingCountDrift,
    paginationTerminated: nextUrl === null,
    coverage: listingCountDrift ? 'max-observed' : 'complete',
  };
}

function isGoneDetailError(error) {
  const status = Number(error?.status);
  return status === 404 || status === 410;
}

/**
 * One complete source snapshot. Transport and parse failures remain
 * all-or-nothing: they abort sibling workers and reject before the standard
 * pipeline can write a scratch slice. A source listing that has just gone
 * away (HTTP 404/410) is different: it is a stale card in the authoritative
 * index, so dropping that one card is safer than rejecting every still-live
 * listing (#7134).
 */
export async function fetchFachkraftSnapshot(options = {}) {
  const runTimeoutMs = boundedInteger(options.runTimeoutMs, FACHKRAFT_FETCH_BUDGET.runTimeoutMs, {
    min: 50,
    max: FACHKRAFT_FETCH_BUDGET.runTimeoutMs,
  });
  const runController = new AbortController();
  const runTimer = setTimeout(() => runController.abort(abortError(
    `fachkraft authoritative snapshot exceeded ${runTimeoutMs}ms`,
    'ERR_FACHKRAFT_RUN_TIMEOUT',
  )), runTimeoutMs);
  const transport = createBoundedRuntime(options, runController.signal);
  const fetchJinaImpl = options.fetchJinaImpl || fetchHtmlViaJinaWithRetry;
  // Browser rescue is opt-in at the parser boundary so offline/unit callers
  // never launch Chromium implicitly. The production runner wires the shared
  // bounded browser implementation explicitly.
  const fetchBrowserImpl = options.fetchBrowserImpl;
  const spec = options.spec || loadSpec(FACHKRAFT_KEY);
  const urlPolicy = createSpecUrlPolicy(spec, { lookupImpl: transport.lookupImpl });
  try {
    console.log(
      `[fachkraft] bounded transport: request=${transport.requestTimeoutMs}ms retries=${transport.retries} run=${runTimeoutMs}ms`,
    );
    const listing = await fetchFachkraftListingSnapshot({
      transport,
      urlPolicy,
      signal: runController.signal,
      maxPages: FACHKRAFT_MAX_LISTING_PAGES,
      fetchJinaImpl,
      fetchBrowserImpl,
    });
    const { rows } = listing;
    const declaredLabel = listing.listingCountDrift
      ? listing.declaredCounts.join('/')
      : (listing.declaredCount ?? 'unknown');
    console.log(
      `[fachkraft] listing-pages=${listing.pages} declared=${declaredLabel} `
      + `coverage=${listing.coverage} cards=${rows.length}`,
    );
    const existingByUrl = new Map(readExistingFachkraftJobs(options).map((job) => [job?.url, job]));
    const enriched = new Array(rows.length);
    const cacheCandidates = [];
    const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    const refreshDays = resolveRefreshDays({
      env: options.env || process.env,
      envName: 'JOBS_FACHKRAFT_DETAIL_REFRESH_DAYS',
      defaultDays: FACHKRAFT_DETAIL_REFRESH_DAYS,
    });
    const codeRevision = detailCodeRevision(FACHKRAFT_CODE_REVISION_FILES);
    const stampOf = (revision) => buildRevisionStamp(revision, {
      codeRevision,
      fetchedAt: new Date(nowMs).toISOString(),
    });
    const pending = [];
    let reused = 0;
    for (const [index, row] of rows.entries()) {
      const existing = existingByUrl.get(row.url);
      const cached = reusableExistingListing(row, existing);
      const revision = listingCardRevision(row);
      if (cached) cacheCandidates.push({ index, row, cached, existing, revision });
      else pending.push({ index, row, revision });
    }
    console.log(`[fachkraft] listing=${rows.length} cache-candidates=${cacheCandidates.length} detail-required=${pending.length}`);
    // The listing alone decides which vacancies exist: a card that left it is
    // never published from the cache. Here only the detail reads are thinned out.
    const { plan, refresh, keep, deferred } = planCachedRefresh(cacheCandidates, { codeRevision, nowMs, refreshDays });
    console.log(`${formatReusePlan('fachkraft', plan, { refreshDays, codeRevision })}; reading ${refresh.length} now, ${deferred} left to the next runs`);
    for (const item of keep) enriched[item.index] = item.cached;
    reused = keep.length;

    let next = 0;
    let completed = 0;
    let qualityDropped = 0;
    let staleDropped = 0;
    let refreshNext = 0;
    let refreshCompleted = 0;
    let refreshed = 0;
    let refreshFallbacks = 0;
    let refreshSkipped = 0;
    let refusals = 0;
    let firstError = null;
    const detailController = new AbortController();
    const detailSignal = combineSignals(runController.signal, detailController.signal);

    const worker = async () => {
      while (!firstError && next < pending.length) {
        const item = pending[next++];
        try {
          const page = await fetchFachkraftPage(
            item.row.url,
            transport,
            urlPolicy,
            detailSignal,
            `detail ${item.index + 1}/${rows.length}`,
            fetchJinaImpl,
            fetchBrowserImpl,
          );
          const fresh = freshDetailListing(item.row, page);
          if (fresh) enriched[item.index] = { ...fresh, revisionStamp: stampOf(item.revision) };
          else qualityDropped++;
          completed++;
          if (completed % 100 === 0 || completed === pending.length) {
            console.log(
              `[fachkraft] detail progress ${completed}/${pending.length}; `
              + `quality-dropped=${qualityDropped}; stale-dropped=${staleDropped}`,
            );
          }
        } catch (error) {
          if (isGoneDetailError(error)) {
            staleDropped++;
            completed++;
            console.warn(
              `⚠️ fachkraft detail ${item.index + 1}/${rows.length} disappeared from the source `
              + `(HTTP ${error.status}); dropping the stale listing and continuing`,
            );
            continue;
          }
          firstError ||= error;
          detailController.abort(error);
        }
      }
    };
    const workerCount = Math.max(1, Math.min(
      boundedInteger(options.detailWorkers, FACHKRAFT_FETCH_BUDGET.detailWorkers, { min: 1, max: 8 }),
      pending.length || 1,
    ));
    await Promise.allSettled(Array.from({ length: workerCount }, worker));
    if (firstError) throw firstError;
    if (runController.signal.aborted) throw runController.signal.reason;
    if (completed !== pending.length) {
      throw new Error(`fachkraft detail accounting incomplete: ${completed}/${pending.length}`);
    }

    // Re-reads come last and take no rescue route: every record here already has
    // valid data, so a blocked address must cost neither a Jina call nor a browser.
    const refreshWorker = async () => {
      while (refreshNext < refresh.length) {
        throwIfAborted(runController.signal, 'fachkraft cached detail refresh aborted');
        const item = refresh[refreshNext++];
        if (refusals >= FACHKRAFT_REFRESH_REFUSAL_LIMIT) {
          enriched[item.index] = item.cached;
          reused++;
          refreshSkipped++;
          refreshCompleted++;
          continue;
        }
        try {
          const page = await fetchFachkraftPage(
            item.row.url,
            transport,
            urlPolicy,
            runController.signal,
            `cached detail ${item.index + 1}/${rows.length}`,
            undefined,
            undefined,
            { allowRescue: false },
          );
          refusals = 0;
          const fresh = freshDetailListing(item.row, page);
          if (fresh) {
            enriched[item.index] = { ...keepPublishedText(fresh, item.cached), revisionStamp: stampOf(item.revision) };
            refreshed++;
          } else {
            // Only a 404/410 says the vacancy is gone: a page that yields no
            // usable detail keeps the record, stamp included, at the back of the queue.
            enriched[item.index] = { ...item.cached, detailFailedAt: new Date(nowMs).toISOString() };
            reused++;
            refreshFallbacks++;
          }
        } catch (error) {
          if (runController.signal.aborted) throw runController.signal.reason || error;
          if (isGoneDetailError(error)) {
            staleDropped++;
            console.warn(
              `⚠️ fachkraft cached detail ${item.index + 1}/${rows.length} disappeared from the source `
              + `(HTTP ${error.status}); dropping the stale listing and continuing`,
            );
          } else {
            if (error?.antiBotExhausted || Number(error?.status) === 429) refusals++;
            // A transient read failure is not evidence that a previously
            // published detail disappeared: retain the bounded cache entry with
            // its old stamp, so the next run tries again.
            enriched[item.index] = { ...item.cached, detailFailedAt: new Date(nowMs).toISOString() };
            reused++;
            refreshFallbacks++;
          }
        } finally {
          refreshCompleted++;
        }
      }
    };
    const refreshWorkerCount = Math.max(1, Math.min(
      boundedInteger(options.detailWorkers, FACHKRAFT_FETCH_BUDGET.detailWorkers, { min: 1, max: 8 }),
      refresh.length || 1,
    ));
    await Promise.allSettled(Array.from({ length: refreshWorkerCount }, refreshWorker));
    if (runController.signal.aborted) throw runController.signal.reason;
    if (refreshCompleted !== refresh.length) {
      throw new Error(`fachkraft cached detail accounting incomplete: ${refreshCompleted}/${refresh.length}`);
    }
    if (refreshFallbacks + refreshSkipped > 0) {
      console.warn(
        `⚠️ fachkraft retained ${refreshFallbacks} cached detail(s) after a failed re-read`
        + `${refreshSkipped > 0 ? ` and ${refreshSkipped} not asked after ${FACHKRAFT_REFRESH_REFUSAL_LIMIT} refusals in a row` : ''}`,
      );
    }

    const listings = enriched.filter(Boolean);
    const audit = Object.freeze({
      complete: !listing.listingCountDrift,
      coverage: listing.coverage,
      listingPages: listing.pages,
      listingDeclaredCount: listing.declaredCount,
      listingDeclaredCounts: listing.declaredCounts,
      listingDeclaredCountMin: listing.declaredCountMin,
      listingDeclaredCountMax: listing.declaredCountMax,
      duplicateListingUrls: listing.duplicateListingUrls,
      listingCountDrift: listing.listingCountDrift,
      paginationTerminated: listing.paginationTerminated,
      discovered: rows.length,
      published: listings.length,
      reused,
      refreshRequested: refresh.length,
      refreshed,
      refreshFallbacks,
      refreshSkipped,
      refreshDeferred: deferred,
      detailRequested: pending.length,
      detailCompleted: completed,
      qualityDropped,
      staleDropped,
      fetchFailures: 0,
      accounted: listings.length + qualityDropped + staleDropped,
    });
    if (audit.accounted !== audit.discovered) {
      throw new Error(`fachkraft snapshot accounting mismatch: ${audit.accounted}/${audit.discovered}`);
    }
    const age = summarizeStampAge(
      listings.map((item) => ({ [DETAIL_REVISION_FIELD]: item.revisionStamp })),
      { nowMs, refreshDays },
    );
    console.log(formatReuseResult('fachkraft', { reused, read: refreshed + completed }, age, refreshDays));
    Object.defineProperty(listings, 'fachkraftSnapshot', { value: audit, enumerable: false });
    return listings;
  } finally {
    clearTimeout(runTimer);
    await urlPolicy.dispatcher.close();
  }
}

export function validateFachkraftAuthoritativeSnapshot(jobs) {
  const audit = jobs?.fachkraftSnapshot;
  if (audit?.droppedMissingGeography > 0) {
    throw new Error(
      `fachkraft snapshot dropped ${audit.droppedMissingGeography} listing(s) for missing location/canton `
      + 'after upstream geography validation — the accepted-geography guarantee that fetchAllFachkraftJobs relies on is broken',
    );
  }
  const accountingIsComplete = audit?.discovered > 0
    && audit.fetchFailures === 0
    && audit.detailCompleted === audit.detailRequested
    && audit.accounted === audit.discovered
    && audit.published === jobs.length;
  const stableCountIsVerified = audit?.complete
    && audit.listingDeclaredCount != null
    && audit.listingDeclaredCount === audit.discovered;
  const driftIsAccepted = audit?.listingCountDrift === true
    && audit.coverage === 'max-observed'
    && audit.paginationTerminated === true
    && audit.listingDeclaredCountMax >= audit.discovered;
  if (!accountingIsComplete || (!stableCountIsVerified && !driftIsAccepted)) {
    throw new Error(`fachkraft authoritative snapshot proof missing or incomplete: ${JSON.stringify(audit || null)}`);
  }
  if (stableCountIsVerified) return true;
  // Drift accepted: the max-observed snapshot is published (DECISIONS.md
  // 2026-09-23), but it is not proof that a stored job is gone. While the
  // declared total moves, the listing order shifts between page requests: the
  // same card shows up on two pages and another card on none. Measured on
  // group 23, 28-09 → 04-10: 98-727 repeated URLs per run, 3307-3487 unique
  // cards against 3786-3842 declared, and 277-538 live jobs retired per run
  // that came back one or two runs later. Missing jobs therefore
  // keep the ordinary miss grace instead of the authoritative retirement.
  return SNAPSHOT_VALIDATED_PARTIAL;
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to fachkraft.ch GmbH.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isFachkraftJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === FACHKRAFT_KEY ||
    key.startsWith('fachkraft') ||
    company.includes('fachkraft.ch gmbh') ||
    url.includes('fachkraft.ch')
  );
}

/**
 * Validate that a URL belongs to fachkraft.ch GmbH's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'fachkraft.ch' || host.endsWith('.fachkraft.ch');
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Fetcher guidato dalla spec ───────────────────────────────
 * Spec: data/prospector/crawlers/{key}.json — seed, modalita' di estrazione e
 * template degli URL di dettaglio, appresi dalla pagina reale.
 */
async function fetchJobListings(options = {}) {
  return fetchFachkraftSnapshot(options);
}

/**
 * Fetch all fachkraft.ch GmbH jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllFachkraftJobs(options = {}) {
  console.log(`🔍 Fetching fachkraft.ch GmbH jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings(options);
  if (!listings) {
    console.warn('⚠️ No job listings returned.');
    return [];
  }

  if (listings.length === 0) {
    console.warn('⚠️ Authoritative source snapshot contains no publishable listings.');
    const empty = [];
    empty.discoveredCount = listings.fachkraftSnapshot?.discovered ?? 0;
    Object.defineProperty(empty, 'fachkraftSnapshot', {
      value: listings.fachkraftSnapshot,
      enumerable: false,
    });
    return empty;
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  let droppedMissingGeography = 0;
  for (const listing of listings) {
    // TODO: Extract fields from each listing.
    // Adapt these field names to match the actual API response.
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    // Trust the geography already accepted by fetchFachkraftSnapshot (via
    // reusableExistingListing/freshDetailListing) rather than re-deriving it:
    // that evaluator's acceptance can rest on loose canton inference from raw
    // evidence, while re-running it here on the *synthesized* addressLocality/
    // addressRegion fallback fields hits its stricter explicit-evidence branch
    // and can reject a listing that was already counted in the snapshot audit
    // (`published`), breaking the published===jobs.length invariant that
    // validateFachkraftAuthoritativeSnapshot enforces (#7134).
    const location = normalizeSpace(listing.location || '');
    const canton = normalizeSpace(listing.canton || '');
    if (!location || !canton) {
      // Unreachable today: both producers above guarantee validated geography.
      // Counted (not just `continue`d) so a future regression that breaks
      // that guarantee is diagnosed by name instead of surfacing only as the
      // generic published!==jobs.length mismatch (#7225).
      droppedMissingGeography++;
      continue;
    }
    const structuredGeography = sourceBackedSwissGeographyFields(listing, { location, canton });
    const descriptionText = normalizeSpace(stripHtml(listing.description || ''));
    if (!isPublishableFachkraftDescription(descriptionText)) continue;
    const publicUrl = listing.url || CAREER_URL;

    const sourceLang = detectLang(descriptionText || title, 'de');
    const jobSlug = slugify(`${title} ${location} fachkraft ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `fachkraft-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: FACHKRAFT_COMPANY_NAME,
      companyKey: FACHKRAFT_KEY,
      companyDomain: FACHKRAFT_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'fachkraft.ch GmbH Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: normalizeSpace(structuredGeography?.addressLocality || listing.addressLocality || location.split(/[,;/|]/)[0]),
      addressRegion: normalizeSpace(structuredGeography?.addressRegion || listing.addressRegion || canton),
      addressCountry: normalizeSpace(structuredGeography?.addressCountry || listing.addressCountry || "CH"),
      country: normalizeSpace(structuredGeography?.addressCountry || listing.addressCountry || "CH"),
      ...(listing.postalCode ? { postalCode: normalizeSpace(listing.postalCode) } : {}),
      ...(listing.streetAddress ? { streetAddress: normalizeSpace(listing.streetAddress) } : {}),
      category: detectCategory(title),
      contract: 'full-time',
      employmentType: detectEmploymentType(listing.employmentType || listing.timeType || title),
      experienceLevel: detectExperienceLevel(title),
      sector: 'Altro', // TODO: Set appropriate sector
      currency: 'CHF',
      featured: false,
      // Source JSON-LD can advertise a future date. Keep publication unknown
      // until valid; crawledAt remains the independent collection timestamp.
      ...sourcePostingDateFields(listing.postedDate),
      applyUrl: listing.applyUrl || publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
      ...(listing.revisionStamp ? { [DETAIL_REVISION_FIELD]: listing.revisionStamp } : {}),
      ...(listing.detailFailedAt ? { [FACHKRAFT_FAILED_AT_FIELD]: listing.detailFailedAt } : {}),
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total fachkraft.ch GmbH jobs discovered: ${jobs.length}`);
  if (droppedMissingGeography > 0) {
    console.warn(`⚠️ ${droppedMissingGeography} listing(s) dropped for missing location/canton despite upstream geography validation`);
  }
  jobs.discoveredCount = listings.fachkraftSnapshot?.discovered ?? listings.length;
  Object.defineProperty(jobs, 'fachkraftSnapshot', {
    value: listings.fachkraftSnapshot
      ? Object.freeze({ ...listings.fachkraftSnapshot, droppedMissingGeography })
      : listings.fachkraftSnapshot,
    enumerable: false,
  });
  return jobs;
}
