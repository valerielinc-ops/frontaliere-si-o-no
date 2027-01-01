#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
/**
 * Crawler — Guidle (nationwide Switzerland events aggregator, issue #3125).
 *
 * guidle.com (https://www.guidle.com) is a white-label events/tourism platform
 * used by hundreds of Swiss municipalities and tourism offices, aggregated
 * under one public portal, natively published in up to 8 languages (we only
 * care about it/en/de/fr, the site's 4 "main" locales and the ones the rest of
 * the events pipeline localizes into — see EVENTS_BASE_PATH).
 *
 * Verified live 2026-07-02, in order of what was tried:
 *   - The listing pages (`/de/veranstaltungen/alle` etc) are a client-side Vue
 *     app (`portal-app.min.js`) that calls a `/api/rest/2.0/portals/*` REST
 *     API with `withCredentials:true` + a static `X-Wizard-App` header. Even
 *     with that header and a session cookie the `search-offers` endpoint kept
 *     returning `{"valid":false}` for every id tried (page id, root id,
 *     sitemap id, filters id) — the real request additionally needs a
 *     `sectionId` resolved from a `page/<id>` call plus store-internal state
 *     that isn't worth fully reverse-engineering when a much simpler, fully
 *     public path exists (see next point). Not used.
 *   - Serving a `Googlebot` user-agent to a listing page returns a fully
 *     prerendered version (dynamic rendering for SEO) — confirmed this is
 *     real, but deliberately NOT used: claiming to be Google's own crawler
 *     would be identity spoofing, not the "respectful, clearly-identified"
 *     crawling this feature requires (see events-utils.mjs mirrorEventImage
 *     header). Not used.
 *   - `https://www.guidle.com/sitemapindex.xml` → 6 gzipped shards
 *     (`sitemap1.xml.gz` … `sitemap6.xml.gz`, ~180k `<loc>` lines each) that
 *     ARE fully public and robots.txt-allowed (robots.txt only disallows
 *     ajax/print/utility paths). Together they list 119'800 unique individual
 *     event detail URLs (deduped by their trailing `_<code>` id, verified live
 *     — zero collisions across the full corpus) across it/en/de/fr/cs/es/nl/pt.
 *     This is the enumeration mechanism used here.
 *   - Every event detail page (e.g.
 *     `https://www.guidle.com/it/eventi/party/ascona/floating-notes…_AS26x6V`)
 *     is plain server-rendered HTML (no JS needed, no bot UA needed) and
 *     usually embeds schema.org Event JSON-LD (a single object, an ARRAY of
 *     objects, or an `@graph` containing event nodes — one per occurrence for
 *     recurring events). Some real details omit JSON-LD but retain the same
 *     server-rendered detail boundary and a semantic `<time datetime>`; that
 *     narrow DOM form is the fallback for title, description and start date.
 *     JSON-LD remains the primary source for venue, address, image, organizer
 *     and performer. `<meta name="geo.position" content="lat;lng">` gives
 *     geo coordinates and `<meta name="geo.region" content="CH-ZG">` gives the
 *     canton directly (stripped of the `CH-` prefix) — a strong `cantonHint`
 *     for `resolveComuneNationwide`, which most sources don't have. Category
 *     and free-text price are NOT in the JSON-LD; they're DOM-scraped from
 *     `.accordion-wrap` blocks labelled "Kategorie"/"Preis" (and their
 *     it/en/fr translations — see CATEGORY_LABELS/PRICE_LABELS).
 *   - The in-page language `<select id="lang-selector">` proves the SAME path
 *     (everything after the 2-letter locale prefix, code included) resolves
 *     for every locale of the SAME event — e.g. both
 *     `/de/eventi/party/ascona/…_AS26x6V` and `/it/eventi/party/ascona/…_AS26x6V`
 *     are valid (the middle path segment is NOT re-translated by the
 *     selector). Routine refreshes read one sitemap-listed locale; a changed
 *     known date/place or a 404/410 triggers all four main locales. Existing
 *     titles, municipality and canonical link are kept.
 *   - A large fraction of sitemap entries are stale (event already happened)
 *     and 404/410 on fetch — skipped per-locale (and the whole event is
 *     skipped if EVERY locale 404s/410s).
 *   - Verified live 2026-10-04 (run 37198131294): some organizer descriptions
 *     are pasted into the JSON-LD string with raw line breaks, which makes the
 *     block invalid JSON; `parseJsonLdText` repairs exactly that defect.
 *
 * Detail-failure accounting (shared fail-closed policy, see
 * scripts/lib/detail-failure-reuse-policy.mjs): an event whose every locale
 * answered 404/410 is a confirmed source disappearance, not a parse failure —
 * it goes to `goneIds` and leaves both numerator and denominator of the ratio.
 * Likewise an `undated` listing — a verified detail page that carries neither
 * Event JSON-LD nor a machine-readable or absolute textual calendar date: the
 * source publishes no usable schedule, so there is nothing for the parser to
 * read. The older film catalog's explicit empty microdata date is retained as
 * another positive undated signal. Real
 * HTML that did not parse (`drift`) and a detail that never answered
 * (`unreachable`: network error, WAF, 5xx, rate limit) stay failures.
 *
 * Automated refreshes prioritize known future events that lack a usable
 * published description or whose sitemap `lastmod` changed, then the unchanged
 * ones whose page may hold schedule facts we lack (`needsScheduleRead`). One
 * visit in five, and every visit once that queue is empty, goes to an event of
 * the catalog we do not have (`planGuidleDiscoveries`): one page each (four only
 * to confirm a 404/410), newest `lastmod` first,
 * published only when the page places it in a Swiss canton. Every visit, an
 * event that turned out to be abroad included, is remembered with its `lastmod`
 * in data/events/checkpoints/guidle-visti.json.
 * The source slice remains available for explicit `--ids` refreshes.
 * A run is bounded by GUIDLE_CRAWL_BUDGET_MS and writes only after sitemap and
 * detail-failure checks pass.
 *
 * Respectful, non-evasive crawling: plain `fetch`, no headless browser, no
 * bot-identity spoofing, a clearly identifying User-Agent (matches the
 * tio-agenda / myswitzerland / mirrorEventImage convention), and a politeness
 * delay between every request to the guidle.com origin. Image URLs are passed
 * through the shared licence gate and are currently dropped because Guidle
 * provides no explicit open image licence — the output slice NEVER references
 * a guidle.com/imagekit.io image URL directly.
 *
 * Usage:
 *   node scripts/crawl-guidle-events.mjs                # refresh known future events needing work
 *   node scripts/crawl-guidle-events.mjs --limit=5      # cap a local refresh selection
 *   node scripts/crawl-guidle-events.mjs --dry-run      # parse + report, no write
 *
 * A missing/partial sitemap or detail failure above the reuse threshold exits
 * 1 without writing; HTTP 403/429 stops the run immediately. Lower failure
 * rates leave failed events queued while successful known events can persist.
 */

import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import {
  EVENT_SOURCES,
  EVENTS_DATASET_PATH,
  EVENTS_SLICE_DIR,
  EVENT_DESCRIPTION_REWRITE_CACHE_PATH,
  loadEventsDataset,
  eventStableId,
  loadCantonComuni,
  resolveComuneNationwide,
  mirrorEventImage,
  isEventImageSourceAllowed,
  cleanEventText,
  hasConfidentPrice,
  hasParsedPrice,
  withEventPriceSource,
} from './lib/events-utils.mjs';
import { loadGenericCursor, saveGenericCursor, mergeEventsIntoSlice } from './lib/crawl-checkpoint.mjs';
import { cantonAtPoint } from './lib/swiss-canton-geo.mjs';
import { growingEventsBlobBytes, newRowsFittingEventsJson } from './lib/event-data-json.mjs';
import {
  loadEventDescriptionRewriteCache,
} from './lib/event-description-policy.mjs';
import { pickSourceText } from './lib/event-source-text.mjs';
import { placeSlug } from './lib/event-place-name.mjs';
import { eventTicketUrl, scheduleDaysOf, sharedEndTime, sourceDayTime } from './lib/event-occurrences.mjs';
import { isMinimalRewriteDescription } from './lib/event-description-fallback.mjs';
import { supportedEventBookingUrl } from './lib/event-booking-price.mjs';
import { DETAIL_FAILURE_RATIO_THRESHOLD, isDetailFailureWithinGrace } from './lib/detail-failure-reuse-policy.mjs';
import {
  extractEventOfferMetadata,
  extractStructuredEventPrice,
  parseEventPriceText,
  extractEventPeopleFromText,
  extractEventPeopleFromTitle,
  firstEventImageUrl,
  fillEventPeopleDefaults,
  withoutFalseEventPerformers,
  normalizeEventPeople,
} from './lib/event-metadata.mjs';
import { parseJsonLdText } from './lib/json-ld-text.mjs';
import {
  eventJsonLdCandidates,
  extractJsonLdScriptContents,
  isSchemaEventJsonLdType,
} from './lib/schema-event-jsonld.mjs';

// Re-exported so existing importers (tests/crawl-guidle-events.test.ts) keep
// working — the parser itself now lives in events-utils.mjs, shared with
// crawl-tio-agenda.mjs's own free-text "Prezzo:" field (AGENTS.md §6).
export { parsePriceText } from './lib/events-utils.mjs';

const SOURCE = EVENT_SOURCES.guidle;
const SITE_ORIGIN = 'https://www.guidle.com';
const SITEMAP_INDEX_URL = `${SITE_ORIGIN}/sitemapindex.xml`;
const LOCALES = ['it', 'en', 'de', 'fr'];
// Guidle's "film by movie" catalog: a film index, not a dated event list.
// Verified on the whole sitemap 2026-10-04: these two section slugs hold only
// location-less entries (37.5k of 147.7k codes, under `ohne-ortsangabe`,
// `sans-indication-de-lieu` and `senza-posizione`), sampled pages carry an
// empty microdata startDate and no Event JSON-LD.
const UNDATED_FILM_CATALOG_PATH_RE = /^\/(?:kino-nach-film|cinema-by-movie)\/(?:ohne-ortsangabe|sans-indication-de-lieu|senza-posizione)\//i;
const GUIDLE_DOM_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GUIDLE_ABSOLUTE_DATE_TEXT_RE = /(?:\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b|\b\d{1,2}\D{1,24}(?:19|20)\d{2}\b)/;
const GUIDLE_MONTH_NUMBER = new Map([
  [['januar', 'january', 'janvier', 'gennaio'], 1],
  [['februar', 'february', 'fevrier', 'febbraio'], 2],
  [['marz', 'maerz', 'march', 'mars', 'marzo'], 3],
  [['april', 'avril', 'aprile'], 4],
  [['mai', 'may', 'maggio'], 5],
  [['juni', 'june', 'juin', 'giugno'], 6],
  [['juli', 'july', 'juillet', 'luglio'], 7],
  [['august', 'aout', 'agosto'], 8],
  [['september', 'septembre', 'settembre'], 9],
  [['oktober', 'october', 'octobre', 'ottobre'], 10],
  [['november', 'novembre'], 11],
  [['dezember', 'december', 'decembre', 'dicembre'], 12],
].flatMap(([names, month]) => names.map((name) => [name, month])));
const GUIDLE_MONTH_PATTERN = [...GUIDLE_MONTH_NUMBER.keys()].sort((a, b) => b.length - a.length).join('|');
const GUIDLE_TEXT_DATE_RE = new RegExp(`\\b(\\d{1,2})\\.\\s*(${GUIDLE_MONTH_PATTERN})(?:\\s+((?:19|20)\\d{2}))?\\b`, 'giu');
const GUIDLE_SHARED_MONTH_RANGE_RE = new RegExp(
  `\\b(\\d{1,2})\\.\\s*[–—-]\\s*(\\d{1,2})\\.\\s*(${GUIDLE_MONTH_PATTERN})\\s+((?:19|20)\\d{2})\\b`,
  'iu',
);

const USER_AGENT = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch)';
const FETCH_TIMEOUT_MS = 20000;
const SITEMAP_DELAY_MS = 300; // between sitemap shard fetches
const DETAIL_DELAY_MS = 400; // between guidle.com origin detail-page fetches
const RUN_BUDGET_MS = Number(process.env.GUIDLE_CRAWL_BUDGET_MS) || 8 * 60_000; // per-run wall-clock cap
const KNOWN_REFRESHES_PER_DISCOVERY = 4;
/**
 * Rows read before this day came from a parser that ignored the end hour, the
 * days of a repeated event and the ticket link the page already gave: each is
 * read once more. A few days after the parser learned them, because a row that
 * already carries one of the three is not asked again.
 */
const SCHEDULE_FACTS_SINCE = '2027-01-05';
/** A repeated event keeps its next ten days only: past them, its page is read again. */
const REPEATED_EVENT_REREAD_DAYS = 7;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function isGuidleStopStatus(status) {
  return status === 403 || status === 429;
}

function throwIfGuidleBlocked(status) {
  if (!isGuidleStopStatus(status)) return;
  const error = new Error(`Guidle refused the crawl (HTTP ${status})`);
  error.name = 'GuidleBlockedResponseError';
  error.status = status;
  throw error;
}

export function isGuidleBlockedError(error) {
  return error?.name === 'GuidleBlockedResponseError';
}

async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal });
    throwIfGuidleBlocked(res.status);
    if (!res.ok) return null;
    return await res.text();
  } catch (error) {
    if (isGuidleBlockedError(error)) throw error;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Like fetchText, but keeps the HTTP status (0 when no response arrived). */
async function fetchTextWithStatus(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal });
    throwIfGuidleBlocked(res.status);
    if (!res.ok) return { status: res.status, text: null };
    return { status: res.status, text: await res.text() };
  } catch (error) {
    if (isGuidleBlockedError(error)) throw error;
    return { status: 0, text: null };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGzipText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal });
    throwIfGuidleBlocked(res.status);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return gunzipSync(buf).toString('utf-8');
  } catch (error) {
    if (isGuidleBlockedError(error)) throw error;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── Sitemap parsing (pure — no network) ──────────────────────────────────

const SHARD_LOC_RE = /<loc>(https:\/\/www\.guidle\.com\/sitemap\d+\.xml\.gz)<\/loc>/g;

/** Extract the gzipped shard URLs out of `sitemapindex.xml`. */
export function parseSitemapIndexXml(xml) {
  if (typeof xml !== 'string' || !xml) return [];
  const out = [];
  SHARD_LOC_RE.lastIndex = 0;
  let m;
  while ((m = SHARD_LOC_RE.exec(xml))) out.push(m[1]);
  return out;
}

const SITEMAP_URL_BLOCK_RE = /<url\b[^>]*>([\s\S]*?)<\/url>/giu;
const SITEMAP_BLOCK_LOC_RE = /<loc>\s*([^<]+?)\s*<\/loc>/iu;
const SITEMAP_BLOCK_LASTMOD_RE = /<lastmod>\s*([^<]+?)\s*<\/lastmod>/iu;
const EVENT_LOC_RE = /^https:\/\/www\.guidle\.com\/([a-z]{2})(\/[^<]*)$/iu;
const EVENT_CODE_RE = /_([A-Za-z0-9]{5,10})$/;

function normalizedLastmod(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function sitemapEntryTimestamp(entry) {
  const value = normalizedLastmod(entry?.lastmod);
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : -1;
}

function preferSitemapEntry(candidate, current) {
  const candidateSupported = LOCALES.includes(candidate.locale);
  const currentSupported = LOCALES.includes(current.locale);
  if (candidateSupported !== currentSupported) return candidateSupported;
  const candidateTime = sitemapEntryTimestamp(candidate);
  const currentTime = sitemapEntryTimestamp(current);
  if (candidateTime !== currentTime) return candidateTime > currentTime;
  if (candidate.lastmod && !current.lastmod) return true;
  return false;
}

/**
 * Extract individual event detail URLs from one sitemap shard, deduped by
 * their trailing `_<code>` id (stable across every locale variant of the
 * same event — verified live, zero collisions across the full 119'800-url
 * corpus). Category/region listing and `/print` pages have no trailing code
 * and are filtered out. Returns `{ code, pathSuffix }` — `pathSuffix` is
 * everything after the 2-letter locale prefix (e.g.
 * `/veranstaltungen/zug/stadtfuehrung_AZ3RYEB`), reusable behind ANY of
 * it/en/de/fr (the language selector does not re-translate this segment).
 */
export function extractEventUrlsFromSitemapXml(xml) {
  if (typeof xml !== 'string' || !xml) return [];
  const byCode = new Map();
  SITEMAP_URL_BLOCK_RE.lastIndex = 0;
  let m;
  while ((m = SITEMAP_URL_BLOCK_RE.exec(xml))) {
    const loc = SITEMAP_BLOCK_LOC_RE.exec(m[1])?.[1]?.trim();
    const urlMatch = loc ? EVENT_LOC_RE.exec(loc) : null;
    if (!urlMatch) continue;
    const locale = urlMatch[1].toLowerCase();
    const pathSuffix = urlMatch[2];
    if (!pathSuffix || pathSuffix.includes('/print')) continue;
    const codeMatch = EVENT_CODE_RE.exec(pathSuffix);
    if (!codeMatch) continue;
    const code = codeMatch[1];
    const entry = {
      code,
      pathSuffix,
      locale,
      lastmod: normalizedLastmod(SITEMAP_BLOCK_LASTMOD_RE.exec(m[1])?.[1]),
    };
    const existing = byCode.get(code);
    if (!existing || preferSitemapEntry(entry, existing)) byCode.set(code, entry);
  }
  return [...byCode.values()];
}

// ── Detail-page parsing (pure — no network) ──────────────────────────────

/**
 * Pick the schema.org Event occurrences off a detail page. A non-recurring
 * event's JSON-LD block is a single Event(-subtype) object; a recurring one
 * can be a JSON ARRAY or an `@graph` containing one object per future
 * occurrence (verified live: an 18-item array for a weekly guided tour). All
 * shapes are normalized here into a flat array (empty when no Event block is
 * found).
 */
export function extractEventJsonLdOccurrences(html) {
  if (typeof html !== 'string' || !html) return [];
  for (const raw of extractJsonLdScriptContents(html)) {
    let parsed;
    try {
      parsed = parseJsonLdText(raw);
    } catch {
      continue; // malformed block — keep scanning the rest of the page
    }
    const events = eventJsonLdCandidates(parsed)
      .filter((o) => isSchemaEventJsonLdType(o['@type']) && typeof o.startDate === 'string');
    if (events.length) return events;
  }
  return [];
}

/**
 * Summarize a list of Event occurrences into one {startDate, startTime,
 * endDate, recurring} record: earliest occurrence's date+time as the
 * canonical start, latest occurrence's date as the end, `recurring: true`
 * when there is more than one. guidle's JSON-LD dates have no timezone
 * suffix (e.g. `"2026-07-04T09:50"`) — they are already Europe/Zurich local
 * time, so no conversion is needed (unlike myswitzerland's UTC Algolia data).
 */
export function summarizeOccurrences(occurrences) {
  if (!Array.isArray(occurrences) || occurrences.length === 0) return null;
  const sorted = [...occurrences].sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const startDate = String(first.startDate || '').slice(0, 10);
  if (!startDate) return null;
  const startTimeRaw = String(first.startDate || '').slice(11, 16);
  const startTime = /^\d{2}:\d{2}$/.test(startTimeRaw) ? startTimeRaw : undefined;
  const endRaw = last.endDate || last.startDate;
  const endDate = String(endRaw || '').slice(0, 10) || undefined;
  return { startDate, startTime, endDate, recurring: occurrences.length > 1 };
}

/** The end hour and the days the page lists, for the occurrences of one event between its first and last day. */
function scheduleFacts(occurrences, range) {
  const dated = occurrences.map((occurrence) => ({
    start: sourceDayTime(occurrence.startDate),
    end: sourceDayTime(occurrence.endDate),
  }));
  const endTime = sharedEndTime(dated);
  return { ...(endTime ? { endTime } : {}), ...scheduleDaysOf(dated, range) };
}

function cleanText(value) {
  return cleanEventText(value);
}

function text(el) {
  return cleanText(el?.textContent || '');
}

/** {street, postalCode} from a JSON-LD `location.address` (PostalAddress), or undefined. */
export function extractAddress(address) {
  if (!address || typeof address !== 'object') return undefined;
  const street = cleanText(address.streetAddress) || undefined;
  const postalCode = cleanText(address.postalCode) || undefined;
  if (!street && !postalCode) return undefined;
  return { street, postalCode };
}

// Accordion h3 labels, per locale — DOM-scraped fields (category, price) are
// NOT in the JSON-LD, they live in `.accordion-wrap` blocks whose heading
// text is translated per locale (verified live for all 4).
const CATEGORY_LABELS = { it: 'Categoria', de: 'Kategorie', fr: 'Catégorie', en: 'Category' };
const PRICE_LABELS = { it: 'Prezzo', de: 'Preis', fr: 'Prix', en: 'Price' };

function findAccordion(doc, label) {
  if (!label) return null;
  for (const wrap of doc.querySelectorAll('.accordion-wrap')) {
    const h3 = wrap.querySelector('h3');
    if (h3 && text(h3) === label) return wrap.querySelector('.accordion');
  }
  return null;
}

/** First category `<li>` under the "Kategorie"/"Categoria"/… accordion, or undefined. */
export function extractCategory(doc, locale) {
  const acc = findAccordion(doc, CATEGORY_LABELS[locale]);
  const li = acc?.querySelector('li');
  const value = li ? text(li) : '';
  return value || undefined;
}

const CHF_AMOUNT = String.raw`((?:[1-9]\d{0,2}(?:['’]\d{3})+|[1-9]\d{0,3})(?:[.,]\d{2})?)(?:[.,][–—-]{1,2})?`;
const EXACT_PRICE_RE = new RegExp(
  String.raw`^(?:(?:Eintritt|Eintrittspreis|Entrata|Ingresso|Entrée|Entry|Admission|Preis|Prezzo|Prix|Price)\s*:?\s*)?`
    + String.raw`(?:CHF\s*${CHF_AMOUNT}|${CHF_AMOUNT}\s*CHF)$`,
  'iu',
);

/**
 * The amount of a text that is one price and nothing else: one number, CHF
 * written out, at most a neutral label before it. A second number, "from", an
 * age group, a discount or any other word leaves the text to the parser.
 */
export function exactChfPrice(value) {
  const match = EXACT_PRICE_RE.exec(cleanText(value));
  return match ? Number((match[1] || match[2]).replace(/['’]/gu, '').replace(',', '.')) : undefined;
}

/**
 * Price from the "Preis"/"Prezzo"/… accordion, or undefined when absent. The
 * accordion is organizer-written tariff text, so a parsed value is stamped
 * `priceField: 'price-accordion'`: recorded, never reliable on its own. A text
 * that is a single CHF price (`exactChfPrice`) is stamped `price-accordion-exact`.
 */
export function extractPrice(doc, locale) {
  const acc = findAccordion(doc, PRICE_LABELS[locale]);
  if (!acc) return undefined;
  // From the markup, where two lines do not run into one number.
  const amount = exactChfPrice(acc.innerHTML);
  if (amount) return withEventPriceSource({ amount, currency: 'CHF', isFree: false }, SOURCE.key, 'price-accordion-exact');
  const price = parseEventPriceText(text(acc));
  return hasParsedPrice(price) ? withEventPriceSource(price, SOURCE.key, 'price-accordion') : price;
}

/**
 * Geo coordinates + canton from `<meta name="geo.position">` /
 * `<meta name="geo.region">` — both present on every real event detail page
 * (verified live). `geo.region` is a strong, source-provided canton signal
 * (`CH-ZG` → `ZG`) most sources don't have, used as `resolveComuneNationwide`'s
 * `cantonHint`.
 */
export function extractGeoAndCanton(doc) {
  const geoContent = doc.querySelector('meta[name="geo.position"]')?.getAttribute('content') || '';
  const [latStr, lngStr] = geoContent.split(';');
  const lat = Number.parseFloat(latStr);
  const lng = Number.parseFloat(lngStr);
  const geo = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : undefined;

  const regionContent = doc.querySelector('meta[name="geo.region"]')?.getAttribute('content') || '';
  const cantonMatch = /^CH-([A-Za-z]{2})$/.exec(regionContent.trim());
  const canton = cantonMatch ? cantonMatch[1].toUpperCase() : undefined;

  return { geo, canton };
}

/**
 * Locate the source-native boundary of a real Guidle event detail. Requiring
 * the offer component plus both event microdata labels keeps generic portal
 * pages and other offer types out of the DOM fallback.
 */
function guidleDomDetailRoot(doc) {
  const root = doc?.querySelector('main.content section.section-detailpage');
  if (!root?.querySelector('offer-details-app[offer-id]')) return null;
  if (!text(root.querySelector('[itemprop="eventType"]'))) return null;
  if (!text(root.querySelector('[itemprop="summary"]'))) return null;
  return root;
}

function guidleIsoDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function extractGuidleTextDateRange(value) {
  const normalized = String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const sharedMonthRange = GUIDLE_SHARED_MONTH_RANGE_RE.exec(normalized);
  if (sharedMonthRange) {
    const month = GUIDLE_MONTH_NUMBER.get(sharedMonthRange[3]);
    const year = Number(sharedMonthRange[4]);
    const startDate = guidleIsoDate(year, month, Number(sharedMonthRange[1]));
    const endDate = guidleIsoDate(year, month, Number(sharedMonthRange[2]));
    return startDate && endDate && startDate <= endDate ? { startDate, endDate } : null;
  }
  const dates = [];
  GUIDLE_TEXT_DATE_RE.lastIndex = 0;
  let match;
  while ((match = GUIDLE_TEXT_DATE_RE.exec(normalized))) {
    dates.push({ day: Number(match[1]), month: GUIDLE_MONTH_NUMBER.get(match[2]), year: Number(match[3]) || null });
  }
  const declaredYear = dates.findLast((date) => date.year)?.year;
  if (!dates.length || !declaredYear) return null;
  const last = dates.at(-1);
  const resolved = dates.map((date, index) => ({
    ...date,
    year: date.year || (index === 0 && date.month > last.month ? declaredYear - 1 : declaredYear),
  }));
  const startDate = guidleIsoDate(resolved[0].year, resolved[0].month, resolved[0].day);
  const endDate = guidleIsoDate(resolved.at(-1).year, resolved.at(-1).month, resolved.at(-1).day);
  return startDate && endDate ? { startDate, endDate } : null;
}

/** Event-shaped occurrence from Guidle's semantic server-rendered fallback. */
function extractGuidleDomEventOccurrence(doc) {
  const root = guidleDomDetailRoot(doc);
  if (!root) return null;
  const date = root.querySelector('time[datetime]')?.getAttribute('datetime')?.trim();
  const semanticDate = GUIDLE_DOM_DATE_RE.test(date || '')
    ? guidleIsoDate(...date.split('-').map(Number))
    : null;
  const nativeDate = guidleNativeDateDeclaration(root);
  const textDateRange = nativeDate ? extractGuidleTextDateRange(text(nativeDate.wrap)) : null;
  if (!semanticDate && !textDateRange) return null;
  // "08:00 - 12:00", or the start alone.
  const timeMatch = /(?:^|\D)((?:[01]\d|2[0-3]):[0-5]\d)(?!\d)(?:\s*[-–]\s*((?:[01]\d|2[0-3]):[0-5]\d)(?!\d))?/
    .exec(text(root.querySelector('.time-label')));
  const addressLocality = text(root.querySelector('header > h3')) || undefined;
  return {
    '@type': 'Event',
    name: text(root.querySelector('[itemprop="summary"]')),
    description: text(root.querySelector('[itemprop="description"]')) || undefined,
    startDate: semanticDate ? `${semanticDate}${timeMatch ? `T${timeMatch[1]}` : ''}` : textDateRange.startDate,
    endDate: semanticDate
      ? (timeMatch?.[2] > timeMatch?.[1] ? `${semanticDate}T${timeMatch[2]}` : undefined)
      : textDateRange.endDate,
    location: addressLocality ? { address: { addressLocality } } : undefined,
    image: doc.querySelector('meta[property="og:image"]')?.getAttribute('content') || undefined,
  };
}

function guidleNativeDateDeclaration(root) {
  for (const wrap of root.querySelectorAll('.accordion-wrap')) {
    const label = text(wrap.querySelector('h3')).toLowerCase();
    if (label !== 'datum' && label !== 'date' && label !== 'data') continue;
    const declaration = wrap.querySelector('.accordion');
    if (declaration) return { wrap, declaration };
  }
  return null;
}

/**
 * True when the verified film-catalog path declares that it has no schedule:
 * no readable Event JSON-LD, and every microdata `startDate` present is empty.
 * A page outside that catalog, with no `startDate` declaration at all, or
 * with a filled one, is NOT excused — that is markup the parser should have
 * read (drift).
 * @param {string} html
 * @param {string} pathSuffix
 */
export function isUndatedGuidleListing(html, pathSuffix) {
  if (typeof html !== 'string' || !html) return false;
  if (extractEventJsonLdOccurrences(html).length) return false;
  const doc = new JSDOM(html).window.document;
  const declarations = [...doc.querySelectorAll('time[datetime], [itemprop="startDate"]')];
  const declarationValues = declarations.map((el) => String(
    el.getAttribute('datetime') ?? el.getAttribute('content') ?? el.textContent ?? '',
  ).trim());
  if (declarationValues.some(Boolean)) return false;
  if (typeof pathSuffix === 'string' && UNDATED_FILM_CATALOG_PATH_RE.test(pathSuffix)) {
    return declarations.length > 0;
  }
  const root = guidleDomDetailRoot(doc);
  if (!root) return false;
  const nativeDate = guidleNativeDateDeclaration(root);
  return Boolean(nativeDate)
    && !text(nativeDate.declaration)
    && !GUIDLE_ABSOLUTE_DATE_TEXT_RE.test(text(nativeDate.wrap));
}

/**
 * Decide whether an empty run is a transient fetch failure or parser drift.
 * Any mapped event, confirmed gone event, or verified undated catalog entry is
 * a meaningful observation and lets the caller continue to the merge path.
 */
export function guidleEmptyRunOutcome({ mappedCount, goneCount, undatedCount, successfulDetailFetches }) {
  if (mappedCount > 0 || goneCount > 0 || undatedCount > 0) return 'publish';
  return successfulDetailFetches > 0 ? 'drift' : 'transient';
}

/**
 * Pure mapping: one fetched detail page (a single locale variant of one
 * event) → a flat data record. Never touches the network. Returns `null`
 * when the page has no usable Event JSON-LD (missing/expired/wrong page).
 */
export function mapDetailPageToLocaleData(html, locale, baseUrl) {
  const doc = new JSDOM(html).window.document;
  const jsonLdOccurrences = extractEventJsonLdOccurrences(html);
  const domOccurrence = jsonLdOccurrences.length ? null : extractGuidleDomEventOccurrence(doc);
  const occurrences = jsonLdOccurrences.length ? jsonLdOccurrences : domOccurrence ? [domOccurrence] : [];
  const summary = summarizeOccurrences(occurrences);
  if (!summary) return null;
  const first = occurrences[0];
  const title = cleanText(first.name);
  if (!title) return null;
  const description = cleanText(first.description) || undefined;
  const category = extractCategory(doc, locale);
  const descriptionElement = doc.querySelector('[itemprop="description"]');
  const sourceDescription = cleanText(descriptionElement?.textContent) || undefined;
  const textPeople = extractEventPeopleFromText(
    [sourceDescription, description].filter(Boolean).join('. '),
    { includePerformer: 'explicit' },
  );
  // The organizer stands on a line of its own ("Presented by …"): read it from
  // the text that still has its line breaks.
  const textOrganizer = extractEventPeopleFromText(
    [descriptionElement?.innerHTML, String(first.description || '').replace(/\n/gu, '<br>')].filter(Boolean).join('<br>'),
    { includePerformer: false },
  ).organizer;
  const titlePeople = extractEventPeopleFromTitle(title, { category });
  const venue = cleanText(first.location?.name) || undefined;
  const address = extractAddress(first.location?.address);
  const addressLocality = cleanText(first.location?.address?.addressLocality) || undefined;
  const imageSourceUrl = occurrences.map((occurrence) => firstEventImageUrl(occurrence.image, SITE_ORIGIN)).find(Boolean);
  const organizer = occurrences.map((occurrence) => normalizeEventPeople(occurrence.organizer, baseUrl || SITE_ORIGIN)).find(Boolean)
    || normalizeEventPeople(textOrganizer, baseUrl || SITE_ORIGIN);
  const sourcePerformer = occurrences.map((occurrence) => normalizeEventPeople(occurrence.performer, SITE_ORIGIN)).find(Boolean)
    || normalizeEventPeople(textPeople.performer, SITE_ORIGIN)
    || normalizeEventPeople(titlePeople.performer, SITE_ORIGIN);

  // Guidle's structured field is the Event JSON-LD `offers`/`isAccessibleForFree`
  // (rarely filled); when present it wins over the accordion text.
  const structuredPrice = occurrences
    .map((occurrence) => extractStructuredEventPrice(occurrence, baseUrl || occurrence.url || SITE_ORIGIN, SOURCE.key))
    .find(Boolean);
  const price = structuredPrice || extractPrice(doc, locale);
  const offerMetadata = occurrences
    .map((occurrence) => extractEventOfferMetadata(occurrence.offers, baseUrl || occurrence.url))
    .find(Boolean);
  // A structured price already carries the metadata of the Offer it came from.
  const enrichedPrice = !structuredPrice && price && offerMetadata ? { ...price, ...offerMetadata } : price;
  const ticketHref = doc.querySelector('#ticketingUrl')?.getAttribute('href');
  const ticketUrl = eventTicketUrl(ticketHref, baseUrl);
  const { geo, canton } = extractGeoAndCanton(doc);
  const { performer } = withoutFalseEventPerformers(
    { performer: sourcePerformer, venue, address, placeName: addressLocality, canton },
    SOURCE,
  );

  return {
    title,
    description,
    longDescription: sourceDescription,
    ...summary,
    ...scheduleFacts(occurrences, summary),
    venue,
    address,
    addressLocality,
    imageSourceUrl,
    category,
    price: enrichedPrice,
    ...(ticketUrl ? { ticketUrl } : {}),
    bookingUrl: supportedEventBookingUrl(ticketHref),
    geo,
    canton,
    ...(organizer ? { organizer } : {}),
    ...(performer ? { performer } : {}),
  };
}

/**
 * The reliable price among the language versions of a page, else the one of the
 * primary version. A text that is one price in a language and says something
 * else in another is not exact any more.
 */
function priceAcrossLocales(prices, primaryPrice) {
  const isExact = (price) => price.priceField === 'price-accordion-exact';
  const price = prices.find((entry) => hasConfidentPrice(entry) && !isExact(entry)) || prices.find(hasConfidentPrice) || primaryPrice;
  return price && isExact(price) && prices.some((entry) => !isExact(entry) || entry.amount !== price.amount)
    ? { ...price, priceField: 'price-accordion' }
    : price;
}

/**
 * Pure merge: per-locale detail-page data (up to 4, one per it/en/de/fr,
 * `null` for a locale that 404s/410s/has no usable Event) → a SiteEvent-shaped
 * record. Structured fields (dates, category, price, geo, canton, venue,
 * address) come from the FIRST locale (in it→en→de→fr order) that has data —
 * they don't vary by locale, only the text does. Optional source metadata
 * (image, organizer, performer) can fall back to a later locale variant when
 * the primary variant omitted it; the mapper applies the deterministic source
 * and venue defaults used by the public Event contract when still absent.
 * `titleByLocale`/`descriptionByLocale` collect the REAL text of every locale
 * that resolved, which is honestly identical to the source language for
 * events an organizer never translated (not a bug — see file header).
 * Returns `null` when every locale is unusable (event fully gone).
 */
export function mapGuidleEvent(code, localeResults) {
  const primaryLocale = LOCALES.find((l) => localeResults[l]);
  if (!primaryLocale) return null;
  const primary = localeResults[primaryLocale];
  const imageSourceUrl = LOCALES.map((locale) => localeResults[locale]?.imageSourceUrl).find(Boolean);
  const organizerSource = LOCALES.map((locale) => localeResults[locale]?.organizer).find(Boolean);
  const organizer = organizerSource
    ? normalizeEventPeople(organizerSource, primary.url || SITE_ORIGIN)
    : undefined;
  const performer = LOCALES.map((locale) => localeResults[locale]?.performer).find(Boolean);
  const ticketUrl = LOCALES.map((locale) => localeResults[locale]?.ticketUrl).find(Boolean);

  const titleByLocale = {};
  const descriptionByLocale = {};
  const longDescriptionByLocale = {};
  for (const locale of LOCALES) {
    const d = localeResults[locale];
    if (!d) continue;
    if (d.title) titleByLocale[locale] = d.title;
    if (d.description) descriptionByLocale[locale] = d.description;
    if (d.longDescription) longDescriptionByLocale[locale] = d.longDescription;
  }
  const longDescription = longDescriptionByLocale.it
    || longDescriptionByLocale.en
    || longDescriptionByLocale.de
    || longDescriptionByLocale.fr;

  return {
    event: fillEventPeopleDefaults({
      id: eventStableId(SOURCE.key, code),
      title: primary.title,
      titleByLocale: Object.keys(titleByLocale).length ? titleByLocale : undefined,
      description: primary.description,
      descriptionByLocale: Object.keys(descriptionByLocale).length ? descriptionByLocale : undefined,
      startDate: primary.startDate,
      endDate: primary.endDate,
      startTime: primary.startTime,
      ...(primary.endTime ? { endTime: primary.endTime } : {}),
      ...(primary.everyDay ? { everyDay: true } : {}),
      ...(primary.occurrenceDates ? { occurrenceDates: primary.occurrenceDates } : {}),
      ...(ticketUrl ? { ticketUrl } : {}),
      category: primary.category || 'Event',
      venue: primary.venue,
      comune: undefined,
      canton: '',
      url: primary.url,
      sourceKey: SOURCE.key,
      sourceName: SOURCE.label,
      price: priceAcrossLocales(LOCALES.map((locale) => localeResults[locale]?.price).filter(Boolean), primary.price),
      address: primary.address,
      geo: primary.geo,
      recurring: primary.recurring,
      ...(organizer ? { organizer } : {}),
      ...(performer ? { performer } : {}),
    }, SOURCE),
    longDescription: {
      description: longDescription || undefined,
      descriptionByLocale: Object.keys(longDescriptionByLocale).length ? longDescriptionByLocale : undefined,
    },
    imageSourceUrl,
    addressLocality: primary.addressLocality,
    cantonHint: primary.canton,
    bookingUrl: LOCALES.map(locale => localeResults[locale]?.bookingUrl).find(Boolean),
  };
}

// ── Network orchestration ────────────────────────────────────────────────

/**
 * Walk the sitemap index + shards, keeping one locale and lastmod for each
 * event code. A partial or missing sitemap is never a publishable snapshot.
 */
export async function collectEventUrls(limit) {
  const indexXml = await fetchText(SITEMAP_INDEX_URL);
  if (!indexXml) return { entries: [], shardsOk: 0, shardsFailed: 0, sitemapComplete: false };
  const shardUrls = parseSitemapIndexXml(indexXml);
  if (shardUrls.length === 0) return { entries: [], shardsOk: 0, shardsFailed: 0, sitemapComplete: false };

  const byCode = new Map();
  let shardsOk = 0;
  let shardsFailed = 0;
  for (const shardUrl of shardUrls) {
    const xml = await fetchGzipText(shardUrl);
    await sleep(SITEMAP_DELAY_MS);
    if (!xml) {
      shardsFailed += 1;
      continue;
    }
    shardsOk += 1;
    for (const entry of extractEventUrlsFromSitemapXml(xml)) {
      const existing = byCode.get(entry.code);
      if (!existing || preferSitemapEntry(entry, existing)) byCode.set(entry.code, entry);
    }
    if (limit && byCode.size >= limit) break;
  }

  const entries = [...byCode.values()];
  return {
    entries: limit ? entries.slice(0, limit) : entries,
    shardsOk,
    shardsFailed,
    sitemapComplete: !limit && shardsFailed === 0,
  };
}

/**
 * Returns `{ htmlOk, data }` — `htmlOk` is true whenever real HTML came back
 * (independent of parse outcome) and is the signal callers use to tell
 * "page genuinely unreachable" (htmlOk=false, safe to treat as gone) apart
 * from "page loaded fine but our parser couldn't extract anything from it"
 * (htmlOk=true, data=null — a structural-drift signal, NOT evidence the
 * event is gone; must never feed into `goneIds`).
 */
export async function fetchLocaleData(pathSuffix, locale) {
  const url = `${SITE_ORIGIN}/${locale}${pathSuffix}`;
  const { status, text: html } = await fetchTextWithStatus(url);
  await sleep(DETAIL_DELAY_MS);
  if (!html) return { htmlOk: false, data: null, status, undated: false };
  const mapped = mapDetailPageToLocaleData(html, locale, url);
  if (mapped) return { htmlOk: true, data: { ...mapped, url }, status, undated: false };
  return { htmlOk: true, data: null, status, undated: isUndatedGuidleListing(html, pathSuffix) };
}

const GONE_STATUSES = new Set([404, 410]);

/**
 * Why an event mapped to nothing, from the HTTP status of each locale fetch
 * (0 = no response) and, per locale, whether the page declared no schedule
 * (`isUndatedGuidleListing`). HTML that came back is `drift` unless EVERY
 * locale that answered declared itself undated. `gone` needs a definitive
 * 404/410 from EVERY locale: a timeout, WAF block, 5xx or 429 says nothing
 * about the event, so it stays an `unreachable` failure — otherwise an outage
 * would read as mass disappearance and slip under the fail-closed policy.
 * @param {number[]} localeStatuses
 * @param {boolean[]} [localeUndated]
 * @returns {'drift'|'undated'|'gone'|'unreachable'}
 */
export function classifyUnmappedGuidleDetail(localeStatuses, localeUndated = []) {
  const statuses = Array.isArray(localeStatuses) ? localeStatuses : [];
  const hasUnreachableLocale = statuses.some((status) => (
    !(status >= 200 && status < 300) && !GONE_STATUSES.has(status)
  ));
  if (hasUnreachableLocale) return 'unreachable';
  const answered = statuses
    .map((status, index) => ({ ok: status >= 200 && status < 300, undated: localeUndated?.[index] === true }))
    .filter(({ ok }) => ok);
  if (answered.length) return answered.every(({ undated }) => undated) ? 'undated' : 'drift';
  if (statuses.length && statuses.every((status) => GONE_STATUSES.has(status))) return 'gone';
  return 'unreachable';
}

/**
 * Turn per-event outcomes into the inputs of mergeEventsIntoSlice's
 * fail-closed detail policy. A confirmed disappearance (`gone`) and a listing
 * that publishes no schedule (`undated`) are crawl observations, not details
 * the parser failed to read: they are left out of both the failure numerator
 * and the attempt denominator, so they can neither trip the threshold nor
 * dilute real drift below it. Only `gone` is reported in `goneIds`.
 * @param {Array<{id: string, kind: 'mapped'|'drift'|'undated'|'gone'|'unreachable'}>} outcomes
 */
export function guidleDetailFailureAccounting(outcomes) {
  const list = Array.isArray(outcomes) ? outcomes : [];
  const byKind = { mapped: [], drift: [], undated: [], gone: [], unreachable: [] };
  for (const { id, kind } of list) (byKind[kind] || byKind.unreachable).push(id);
  return {
    goneIds: byKind.gone,
    undatedIds: byKind.undated,
    detailFailureIds: list
      .filter(({ kind }) => kind !== 'mapped' && kind !== 'gone' && kind !== 'undated')
      .map(({ id }) => id),
    detailAttemptCount: list.length - byKind.gone.length - byKind.undated.length,
    driftIds: byKind.drift,
    unreachableIds: byKind.unreachable,
  };
}

export function parseGuidleArgs(argv) {
  const dryRun = argv.includes('--dry-run');
  let limit;
  const eqArg = argv.find((a) => a.startsWith('--limit='));
  if (eqArg) {
    limit = Number.parseInt(eqArg.slice('--limit='.length), 10);
  } else {
    const idx = argv.indexOf('--limit');
    if (idx >= 0) limit = Number.parseInt(argv[idx + 1] || '', 10);
  }
  if (!Number.isFinite(limit) || limit <= 0) limit = undefined;
  const flags = argv.filter(arg => arg === '--ids' || arg.startsWith('--ids='));
  if (flags.length > 1) throw new Error('Specify --ids only once');
  let ids;
  if (flags.length) {
    const flag = flags[0];
    const raw = flag === '--ids' ? argv[argv.indexOf(flag) + 1] : flag.slice(6);
    const tokens = typeof raw === 'string' ? raw.split(',').map(id => id.trim().replace(/^guidle:/i, '')) : [];
    if (!tokens.length || tokens.some(id => !/^[A-Za-z0-9]{7}$/.test(id))) {
      throw new Error('--ids requires comma-separated Guidle codes (7 alphanumeric characters)');
    }
    ids = [...new Set(tokens)].sort();
  }
  return { dryRun, limit, ids };
}

export function selectGuidleEntries(entries, ids) {
  if (!ids) return { entries, selectionKey: null };
  const requested = new Set(ids);
  const selected = entries
    .filter((entry) => requested.has(guidleCatalogCode(entry)))
    .sort((left, right) => guidleCatalogCode(left).localeCompare(guidleCatalogCode(right)));
  const selectionKey = createHash('sha256').update(JSON.stringify([ids, selected.map(guidleCatalogCode)])).digest('hex');
  return { entries: selected, selectionKey };
}

function guidleCatalogCode(entry) {
  return Array.isArray(entry) ? entry[0] : entry?.code;
}

function normalizeGuidleCatalogEntry(entry) {
  if (Array.isArray(entry)) {
    return { code: entry[0], pathSuffix: entry[1], locale: entry[2], lastmod: normalizedLastmod(entry[3]) };
  }
  return entry && typeof entry === 'object'
    ? { ...entry, lastmod: normalizedLastmod(entry.lastmod) }
    : null;
}

function eventList(value) {
  if (Array.isArray(value)) return value;
  return Array.isArray(value?.events) ? value.events : [];
}

function sourceCodeFromEventId(id) {
  const prefix = `${SOURCE.key}:`;
  return typeof id === 'string' && id.startsWith(prefix) ? id.slice(prefix.length) : null;
}

function hasTruePublishedDescription(event) {
  if (event?.descriptionRewriteValidated !== true) return false;
  const descriptions = [event.description, ...Object.values(event.descriptionByLocale || {})];
  return descriptions.some((value) => typeof value === 'string'
    && value.trim()
    && !isMinimalRewriteDescription(value));
}

function eventSortDate(event) {
  const startDate = typeof event?.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(event.startDate)
    ? event.startDate : null;
  const endDate = typeof event?.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(event.endDate)
    ? event.endDate : null;
  return startDate || endDate;
}

function localeFromKnownEventUrl(event) {
  const match = /^https:\/\/www\.guidle\.com\/([a-z]{2})\//iu.exec(String(event?.url || ''));
  const locale = match?.[1]?.toLowerCase();
  return LOCALES.includes(locale) ? locale : null;
}

/** A row whose page may hold schedule facts we do not have, although the source did not change it. */
function needsScheduleRead(event, today) {
  const readOn = String(event.crawledAt || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(readOn)) return false;
  if (event.everyDay) return false;
  if (readOn < SCHEDULE_FACTS_SINCE && !event.endTime && !event.occurrenceDates && !event.ticketUrl) return true;
  const staleOn = new Date(Date.parse(today) - REPEATED_EVENT_REREAD_DAYS * 86_400_000).toISOString().slice(0, 10);
  return event.recurring === true && readOn <= staleOn && event.occurrenceDates?.at(-1) !== event.endDate;
}

/**
 * Plan a deterministic, known-event-only refresh. The full archive envelope
 * supplies `generatedAt`, so the future-event test does not read the clock.
 * Events the source did not change come last, repeated ones first, and only
 * when their page may hold schedule facts the row lacks.
 */
export function planGuidleVisits(catalogo, nostri, archivio, visti) {
  const archiveDate = typeof archivio?.generatedAt === 'string'
    ? archivio.generatedAt.slice(0, 10)
    : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(archiveDate)) return [];

  const currentByCode = new Map();
  for (const event of eventList(nostri)) {
    const code = sourceCodeFromEventId(event?.id);
    if (code && !currentByCode.has(code)) currentByCode.set(code, event);
  }
  const archiveById = new Map(eventList(archivio).map((event) => [event?.id, event]));
  const seen = visti && typeof visti === 'object' && !Array.isArray(visti) ? visti : {};
  const noDescription = [];
  const changed = [];
  const schedule = [];
  const uniqueCatalog = new Map();

  for (const rawEntry of Array.isArray(catalogo) ? catalogo : []) {
    const entry = normalizeGuidleCatalogEntry(rawEntry);
    if (!entry?.code || !entry.pathSuffix) continue;
    const existing = uniqueCatalog.get(entry.code);
    if (!existing || preferSitemapEntry(entry, existing)) uniqueCatalog.set(entry.code, entry);
  }

  for (const entry of uniqueCatalog.values()) {
    const existing = currentByCode.get(entry.code);
    if (!existing) continue;
    const eventDates = [existing.startDate, existing.endDate]
      .filter((value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))
      .sort();
    const lastRelevantDate = eventDates.at(-1);
    if (!lastRelevantDate || lastRelevantDate < archiveDate) continue;
    const locale = LOCALES.includes(entry.locale) ? entry.locale : localeFromKnownEventUrl(existing);
    if (!locale) continue;
    const lastmod = normalizedLastmod(entry.lastmod);
    if (lastmod && Object.prototype.hasOwnProperty.call(seen, entry.code) && seen[entry.code] === lastmod) {
      if (needsScheduleRead(existing, archiveDate)) {
        schedule.push({ ...entry, locale, existing, needsDescription: false, scheduleOnly: true });
      }
      continue;
    }

    const archived = archiveById.get(existing.id);
    const needsDescription = !hasTruePublishedDescription(archived);
    const visit = { ...entry, locale, existing, needsDescription };
    (needsDescription ? noDescription : changed).push(visit);
  }

  const bySoonestDate = (left, right) => eventSortDate(left.existing).localeCompare(eventSortDate(right.existing))
    || left.code.localeCompare(right.code);
  noDescription.sort(bySoonestDate);
  changed.sort(bySoonestDate);
  schedule.sort((left, right) => Number(right.existing.recurring === true) - Number(left.existing.recurring === true)
    || bySoonestDate(left, right));
  return [...noDescription, ...changed, ...schedule];
}

/** First path segment of the event sections, with the language it is written in. */
const GUIDLE_EVENT_SECTIONS = Object.freeze({ veranstaltungen: 'de', events: 'en', evenements: 'fr', eventi: 'it' });
/** Words that place a listing abroad when they stand in its path, before the title. */
const FOREIGN_PATH_WORDS = new Set([
  'deutschland', 'germany', 'allemagne', 'germania', 'bayern', 'berlin', 'hamburg', 'muenchen',
  'oesterreich', 'austria', 'autriche', 'wien', 'salzburg', 'tirol', 'vorarlberg',
  'italien', 'italia', 'france', 'frankreich', 'liechtenstein', 'ceska',
]);

/** Path of a listing without its title, which may name any place. */
function guidlePlaceSegments(pathSuffix) {
  return String(pathSuffix || '').toLowerCase().split('/').filter(Boolean).slice(0, -1);
}

/**
 * Events of the catalog we have never read, or whose `lastmod` changed since we
 * read them and left them out: newest change first. The catalog also lists more
 * than 100,000 films, museums, restaurants and youth sports fixtures: only the
 * event sections enter, and only when their path does not name another country.
 *
 * @param {unknown[]} catalogo
 * @param {Set<string>} knownCodes codes already in the slice or in the archive
 * @param {Record<string, string|null>} visti
 */
export function planGuidleDiscoveries(catalogo, knownCodes, visti) {
  const seen = visti && typeof visti === 'object' && !Array.isArray(visti) ? visti : {};
  const queue = new Map();
  for (const rawEntry of Array.isArray(catalogo) ? catalogo : []) {
    const entry = normalizeGuidleCatalogEntry(rawEntry);
    if (!entry?.code || !entry.pathSuffix || knownCodes.has(entry.code) || queue.has(entry.code)) continue;
    const segments = guidlePlaceSegments(entry.pathSuffix);
    const sectionLocale = Object.hasOwn(GUIDLE_EVENT_SECTIONS, segments[0] ?? '') ? GUIDLE_EVENT_SECTIONS[segments[0]] : null;
    if (!sectionLocale) continue;
    if (segments.some((segment) => segment.split('-').some((word) => FOREIGN_PATH_WORDS.has(word)))) continue;
    if (Object.hasOwn(seen, entry.code) && seen[entry.code] === entry.lastmod) continue;
    queue.set(entry.code, { ...entry, locale: LOCALES.includes(entry.locale) ? entry.locale : sectionLocale });
  }
  return [...queue.values()].sort((left, right) => sitemapEntryTimestamp(right) - sitemapEntryTimestamp(left)
    || left.code.localeCompare(right.code));
}

/** Municipality of `canton` named by the path (`…/musik/wil-sg/<title>`), or null. */
function comuneFromGuidlePath(pathSuffix, canton) {
  const bySlug = new Map(loadCantonComuni(canton).map((name) => [placeSlug(name), name]));
  const cantonSuffix = `-${canton.toLowerCase()}`;
  for (const segment of guidlePlaceSegments(pathSuffix).slice(1).reverse()) {
    const hit = bySlug.get(segment)
      ?? (segment.endsWith(cantonSuffix) ? bySlug.get(segment.slice(0, -cantonSuffix.length)) : undefined);
    if (hit) return hit;
  }
  return null;
}

/**
 * Where a new event takes place, or null when nothing places it in Switzerland.
 * The canton is the one the page declares, else the one its coordinates fall in:
 * a municipality name in the text proves nothing (Lindau is a town in Bavaria
 * and a municipality near Zurich). The municipality must belong to that canton.
 *
 * @param {{ event: object, addressLocality?: string, cantonHint?: string }} mapped
 * @param {string} pathSuffix
 * @returns {{ canton: string, comune: string|undefined }|null}
 */
export function swissPlaceOfNewGuidleEvent(mapped, pathSuffix) {
  const declared = String(mapped?.cantonHint || '').toUpperCase();
  const canton = declared && loadCantonComuni(declared).length > 0 ? declared : cantonAtPoint(mapped?.event?.geo);
  if (!canton) return null;
  const inText = resolveComuneNationwide(
    { venue: [mapped.event.venue, mapped.addressLocality].filter(Boolean).join(' '), title: mapped.event.title, region: undefined },
    canton,
  );
  const comune = comuneFromGuidlePath(pathSuffix, canton) || (inText.canton === canton ? inText.comune : null);
  return { canton, comune: comune || undefined };
}

function normalizedComparisonValue(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'string') return value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('und');
  if (Array.isArray(value)) return JSON.stringify(value.map(normalizedComparisonValue));
  if (typeof value === 'object') {
    return JSON.stringify(Object.keys(value).sort().map((key) => [key, normalizedComparisonValue(value[key])]));
  }
  return String(value);
}

function differsWhenPreviouslyKnown(previous, current) {
  const before = normalizedComparisonValue(previous);
  const after = normalizedComparisonValue(current);
  return Boolean(before) && before !== after;
}

/** The page lists the days to come only: its start advances while the event is the same. */
function onlyElapsedDays(previous, event) {
  return previous?.recurring === true && previous.endDate === event.endDate
    && previous.startDate < event.startDate && event.startDate <= event.endDate;
}

/** A changed date or place needs a four-locale refresh for consistent facts. */
export function guidleNeedsFullLocaleRead(previous, mapped) {
  const event = mapped?.event || {};
  return [
    [onlyElapsedDays(previous, event) ? event.startDate : previous?.startDate, event.startDate],
    [previous?.endDate, event.endDate],
    [previous?.startTime, event.startTime],
    [previous?.venue, event.venue],
    [previous?.address, event.address],
    [previous?.comune, mapped?.addressLocality],
    [previous?.canton, mapped?.cantonHint],
  ].some(([before, after]) => differsWhenPreviouslyKnown(before, after));
}

/** Fetch one sitemap locale, escalating to all four only for a changed event or a 404/410. */
export async function readGuidleKnownEvent(entry, existing, fetchLocale, { deadline = Number.POSITIVE_INFINITY } = {}) {
  const localeResults = {};
  const pageResults = [];
  const first = await fetchLocale(entry.pathSuffix, entry.locale);
  localeResults[entry.locale] = first.data;
  pageResults.push(first);
  let mapped = mapGuidleEvent(entry.code, localeResults);
  let fullLocaleRead = false;

  const needsFactConfirmation = mapped && guidleNeedsFullLocaleRead(existing, mapped);
  const needsGoneConfirmation = !mapped && GONE_STATUSES.has(first.status);
  if (needsFactConfirmation || needsGoneConfirmation) {
    fullLocaleRead = true;
    for (const locale of LOCALES) {
      if (locale === entry.locale) continue;
      if (Date.now() >= deadline) {
        return {
          mapped: null,
          fullLocaleRead,
          budgetInterrupted: true,
          localeFetches: pageResults.length,
          successfulDetailFetches: 0,
          detailAttempts: 0,
          detailFailures: 0,
          pageResults,
        };
      }
      const result = await fetchLocale(entry.pathSuffix, locale);
      localeResults[locale] = result.data;
      pageResults.push(result);
    }
    mapped = mapGuidleEvent(entry.code, localeResults);
  }

  const outcome = mapped
    ? 'mapped'
    : classifyUnmappedGuidleDetail(
      pageResults.map((result) => result?.status),
      pageResults.map((result) => result?.undated === true),
    );
  const accounting = guidleDetailFailureAccounting([{ id: eventStableId(SOURCE.key, entry.code), kind: outcome }]);

  return {
    mapped,
    fullLocaleRead,
    outcome,
    localeFetches: pageResults.length,
    successfulDetailFetches: pageResults.filter((result) => result?.status >= 200 && result.status < 300).length,
    detailAttempts: accounting.detailAttemptCount,
    detailFailures: accounting.detailFailureIds.length,
    pageResults,
  };
}

/** Preserve stable editorial fields while refreshing source facts and prose. */
export function mergeKnownGuidleEvent(existing, mapped, crawledAt) {
  const fresh = mapped.event;
  const resolved = resolveComuneNationwide(
    { venue: [fresh.venue, mapped.addressLocality].filter(Boolean).join(' '), title: existing.title || fresh.title, region: undefined },
    mapped.cantonHint,
  );
  const merged = {
    ...fresh,
    ...existing,
    id: existing.id || fresh.id,
    title: existing.title || fresh.title,
    titleByLocale: existing.titleByLocale,
    comune: existing.comune || resolved.comune || fresh.comune,
    url: existing.url || fresh.url,
    startDate: fresh.startDate || existing.startDate,
    endDate: fresh.endDate || existing.endDate,
    startTime: fresh.startTime || existing.startTime,
    endTime: fresh.endTime,
    everyDay: fresh.everyDay,
    occurrenceDates: fresh.occurrenceDates,
    ticketUrl: fresh.ticketUrl,
    category: existing.category || fresh.category,
    venue: fresh.venue || existing.venue,
    canton: resolved.canton || existing.canton || '',
    price: fresh.price || existing.price,
    address: fresh.address || existing.address,
    geo: fresh.geo || existing.geo,
    recurring: typeof fresh.recurring === 'boolean' ? fresh.recurring : existing.recurring,
    organizer: fresh.organizer || existing.organizer,
    performer: fresh.performer || existing.performer,
    description: fresh.description,
    descriptionByLocale: fresh.descriptionByLocale,
    crawledAt,
  };
  const hasFreshText = Boolean(merged.description)
    || Object.values(merged.descriptionByLocale || {}).some((value) => typeof value === 'string' && value.trim());
  if (hasFreshText) delete merged.sourceDescriptionHash;
  return merged;
}

/** Whether the complete batch passed every pre-write gate. */
export function guidleRefreshCanPersist(batch) {
  if (!batch?.sitemapComplete || !Array.isArray(batch.updatedEvents)
    || !Number.isFinite(batch.detailAttempts) || batch.detailAttempts < 0
    || !Number.isFinite(batch.detailFailures) || batch.detailFailures < 0) return false;
  if (batch.detailFailures > 0 && !isDetailFailureWithinGrace(batch.detailFailures, batch.detailAttempts)) return false;
  return batch.updatedEvents.length > 0 || batch.visitedChanged;
}

/** Avoid every disk/private-cache write until sitemap and failure checks pass. */
export function persistGuidleRefreshBatch(batch, persist) {
  if (!guidleRefreshCanPersist(batch) || typeof persist !== 'function') return false;
  persist(batch);
  return true;
}

export async function collectGuidleRefreshBatch({
  sitemapComplete,
  catalogo,
  nostri,
  archivio,
  visti = {},
  fetchLocale,
  descriptionRewriteCache = {},
  crawledAt,
  maxVisits,
  discoverNew = false,
  maxNewEvents = Number.POSITIVE_INFINITY,
  deadline = Number.POSITIVE_INFINITY,
}) {
  const initialSeen = visti && typeof visti === 'object' && !Array.isArray(visti) ? visti : {};
  const nextSeen = { ...initialSeen };
  const batch = {
    sitemapComplete: sitemapComplete === true,
    updatedEvents: [],
    visited: nextSeen,
    visitedChanged: false,
    plannedCount: 0,
    noDescriptionPlanned: 0,
    noDescriptionVisited: 0,
    noDescriptionRemaining: null,
    knownVisitedCount: 0,
    discoveryVisitedCount: 0,
    discoveryPlanned: 0,
    discoveredCount: 0,
    abroadCount: 0,
    endedCount: 0,
    unreadableCount: 0,
    visitedCount: 0,
    detailAttempts: 0,
    detailFailures: 0,
    detailFailureIds: [],
    goneCount: 0,
    undatedCount: 0,
    successfulDetailFetches: 0,
    imageJobs: [],
    timeBudgetReached: false,
  };
  if (!batch.sitemapComplete) return batch;

  const plan = planGuidleVisits(catalogo, nostri, archivio, initialSeen);
  batch.plannedCount = plan.length;
  batch.noDescriptionPlanned = plan.filter((visit) => visit.needsDescription).length;
  // Archive ids too: an event already published keeps its title and address.
  const knownCodes = new Set([...eventList(nostri), ...eventList(archivio)]
    .map((event) => sourceCodeFromEventId(event?.id))
    .filter(Boolean));
  const discoveries = discoverNew === true ? planGuidleDiscoveries(catalogo, knownCodes, initialSeen) : [];
  batch.discoveryPlanned = discoveries.length;
  const today = String(crawledAt || '').slice(0, 10);
  let discoveryIndex = 0;
  let knownIndex = 0;
  let knownSinceDiscovery = 0;
  const discoveryOpen = () => discoveryIndex < discoveries.length && batch.discoveredCount < maxNewEvents;
  const maxCompleted = Number.isFinite(maxVisits) && maxVisits > 0 ? Math.floor(maxVisits) : Number.POSITIVE_INFINITY;

  while (batch.visitedCount < maxCompleted && (knownIndex < plan.length || discoveryOpen())) {
    if (Date.now() >= deadline) {
      batch.timeBudgetReached = true;
      break;
    }

    if (discoveryOpen() && (knownIndex >= plan.length || knownSinceDiscovery >= KNOWN_REFRESHES_PER_DISCOVERY)) {
      const entry = discoveries[discoveryIndex];
      discoveryIndex += 1;
      // One page, or all four languages when the listed one is a 404/410.
      const result = await readGuidleKnownEvent(entry, null, fetchLocale, { deadline });
      if (result.budgetInterrupted) {
        batch.timeBudgetReached = true;
        break;
      }
      batch.detailAttempts += result.detailAttempts;
      batch.detailFailures += result.detailFailures;
      if (result.detailFailures > 0) batch.detailFailureIds.push(eventStableId(SOURCE.key, entry.code));
      batch.successfulDetailFetches += result.successfulDetailFetches;
      if (result.outcome === 'gone') batch.goneCount += 1;
      if (result.outcome === 'undated') batch.undatedCount += 1;
      batch.visitedCount += 1;
      batch.discoveryVisitedCount += 1;
      knownSinceDiscovery = 0;
      // A page that never answered is asked again on the next run. Every other
      // answer is final until the source changes the event, a page we could not
      // read included: it counts as a failure here, but asked again every day
      // such pages would pile up until they alone passed the failure threshold.
      if (result.outcome === 'unreachable') continue;
      // Without a `lastmod` no later change could reopen an unread page.
      const lastmod = normalizedLastmod(entry.lastmod);
      if (result.mapped || lastmod) nextSeen[entry.code] = lastmod;
      if (result.outcome === 'drift') batch.unreadableCount += 1;
      if (!result.mapped) continue;

      if ((result.mapped.event.endDate || result.mapped.event.startDate) < today) {
        batch.endedCount += 1;
        continue;
      }
      const place = swissPlaceOfNewGuidleEvent(result.mapped, entry.pathSuffix);
      if (!place) {
        batch.abroadCount += 1;
        continue;
      }
      const selectedSourceText = pickSourceText({
        id: result.mapped.event.id,
        short: {
          description: result.mapped.event.description,
          descriptionByLocale: result.mapped.event.descriptionByLocale,
        },
        long: result.mapped.longDescription,
        cache: descriptionRewriteCache,
        event: result.mapped.event,
      });
      batch.updatedEvents.push({
        ...result.mapped.event,
        description: selectedSourceText.description,
        descriptionByLocale: selectedSourceText.descriptionByLocale,
        comune: place.comune,
        canton: place.canton,
        crawledAt,
      });
      batch.discoveredCount += 1;
      continue;
    }

    if (knownIndex >= plan.length) break;
    const visit = plan[knownIndex];
    knownIndex += 1;
    const result = await readGuidleKnownEvent(visit, visit.existing, fetchLocale, { deadline });
    if (result.budgetInterrupted) {
      batch.timeBudgetReached = true;
      break;
    }
    batch.detailAttempts += result.detailAttempts;
    batch.detailFailures += result.detailFailures;
    if (result.detailFailures > 0) batch.detailFailureIds.push(eventStableId(SOURCE.key, visit.code));
    batch.successfulDetailFetches += result.successfulDetailFetches;
    if (visit.needsDescription) batch.noDescriptionVisited += 1;
    if (result.outcome === 'gone') batch.goneCount += 1;
    if (result.outcome === 'undated') batch.undatedCount += 1;
    batch.visitedCount += 1;
    batch.knownVisitedCount += 1;
    knownSinceDiscovery += 1;

    if (result.mapped && result.detailFailures === 0) {
      const selectedSourceText = pickSourceText({
        id: result.mapped.event.id,
        short: {
          description: result.mapped.event.description,
          descriptionByLocale: result.mapped.event.descriptionByLocale,
        },
        long: result.mapped.longDescription,
        cache: descriptionRewriteCache,
        event: result.mapped.event,
      });
      const updated = mergeKnownGuidleEvent(visit.existing, result.mapped, crawledAt);
      if (visit.scheduleOnly) {
        // The source did not change its text. One language read now instead of
        // the four of the first reading would give it another hash, and the
        // description already written for the event would be lost: the row keeps
        // its text fields as they are, with or without a hash.
        for (const field of ['description', 'descriptionByLocale', 'sourceDescriptionHash']) {
          if (visit.existing[field] === undefined) delete updated[field];
          else updated[field] = visit.existing[field];
        }
      } else {
        updated.description = selectedSourceText.description;
        updated.descriptionByLocale = selectedSourceText.descriptionByLocale;
      }
      batch.updatedEvents.push(updated);
      if (result.mapped.imageSourceUrl) {
        batch.imageJobs.push({ eventIndex: batch.updatedEvents.length - 1, sourceUrl: result.mapped.imageSourceUrl });
      }
      nextSeen[visit.code] = normalizedLastmod(visit.lastmod);
    } else if (!result.mapped && result.detailFailures === 0) {
      // A clean 404/410 or a verified no-schedule page is an observation, not
      // a parser failure; keep the historic event and avoid rereading it until
      // its sitemap lastmod changes.
      nextSeen[visit.code] = normalizedLastmod(visit.lastmod);
      // Read for its schedule alone: the day of this reading is what keeps the
      // same missing page from being asked again on every run.
      if (visit.scheduleOnly) batch.updatedEvents.push({ ...visit.existing, crawledAt });
    }
  }
  batch.visitedChanged = JSON.stringify(nextSeen) !== JSON.stringify(initialSeen);
  batch.noDescriptionRemaining = planGuidleVisits(catalogo, nostri, archivio, nextSeen)
    .filter((visit) => visit.needsDescription).length;
  return batch;
}

export function targetedGuidleResumeIndex(checkpoint, selectionKey) {
  return checkpoint?.selectionKey === selectionKey && Number.isInteger(checkpoint.nextIndex) && checkpoint.nextIndex >= 0
    ? checkpoint.nextIndex : 0;
}

function readGuidleEventDocument(filePath, label) {
  const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
  if (!parsed || !Array.isArray(parsed.events)) {
    throw new Error(`[guidle] invalid ${label} event document`);
  }
  return parsed;
}

async function main() {
  const { dryRun, limit, ids } = parseGuidleArgs(process.argv.slice(2));
  const crawledAt = new Date().toISOString();
  const deadline = Date.now() + RUN_BUDGET_MS;
  const { entries: catalog, shardsOk, shardsFailed, sitemapComplete } = await collectEventUrls(ids ? undefined : limit);
  console.log(`[guidle] sitemap: ${shardsOk} shard(s) ok, ${shardsFailed} failed, ${catalog.length} unique event(s) in catalog`);

  if (!sitemapComplete) {
    console.error('[guidle] sitemap missing or incomplete — leaving slice, private export and checkpoints untouched');
    process.exitCode = 1;
    return;
  }

  const selected = selectGuidleEntries(catalog, ids);
  if (ids && selected.entries.length === 0) {
    throw new Error('No requested Guidle IDs are available in the sitemap catalog');
  }
  if (ids) {
    console.log(`[guidle] targeted selection: ${selected.entries.length}/${ids.length} requested ID(s) available; only known future events can be refreshed`);
  }

  const slicePath = path.join(EVENTS_SLICE_DIR, `${SOURCE.key}.json`);
  const archivePath = EVENTS_DATASET_PATH;
  const checkpointPath = path.join(EVENTS_SLICE_DIR, '..', 'checkpoints', 'guidle-visti.json');
  const currentSlice = readGuidleEventDocument(slicePath, 'source slice');
  // An index with parts or the single file: a missing archive stays fatal here,
  // because an empty one would send every published event back to the source.
  if (!existsSync(archivePath)) throw new Error('[guidle] missing published archive');
  const archive = loadEventsDataset(archivePath, { normalizeStartTimes: false });
  const visited = loadGenericCursor(checkpointPath, {});
  const initialVisited = visited && typeof visited === 'object' && !Array.isArray(visited) ? { ...visited } : {};
  if (ids) {
    for (const code of ids) delete initialVisited[code];
  }
  const publishedBytes = growingEventsBlobBytes({ datasetPath: archivePath, slicePath });
  const maxNewEvents = newRowsFittingEventsJson(publishedBytes);
  const descriptionRewriteCache = loadEventDescriptionRewriteCache(EVENT_DESCRIPTION_REWRITE_CACHE_PATH);
  const cachedRewrites = Object.keys(descriptionRewriteCache.entries || {}).length;
  console.log(`[guidle] ${cachedRewrites} rewritten description(s) available to keep`);

  const batch = await collectGuidleRefreshBatch({
    sitemapComplete,
    catalogo: ids ? selected.entries : catalog,
    nostri: currentSlice,
    archivio: { ...archive, generatedAt: crawledAt },
    visti: initialVisited,
    fetchLocale: fetchLocaleData,
    descriptionRewriteCache,
    crawledAt,
    maxVisits: limit,
    discoverNew: !ids,
    maxNewEvents,
    deadline,
  });
  console.log(
    `[guidle] planned ${batch.plannedCount} known future event(s), visited ${batch.knownVisitedCount} known + ` +
      `${batch.discoveryVisitedCount} discovery, added ${batch.discoveredCount}; ` +
      `event-detail failures ${batch.detailFailures}/${batch.detailAttempts}; ` +
      `no-description queue: before ${batch.noDescriptionPlanned}, visited ${batch.noDescriptionVisited}, ` +
      `projected residual ${batch.noDescriptionRemaining}`,
  );
  console.log(
    `[guidle] new events: ${batch.discoveryPlanned} in queue, read ${batch.discoveryVisitedCount}, added ${batch.discoveredCount} ` +
      `(${batch.abroadCount} outside Switzerland, ${batch.endedCount} already over, ${batch.goneCount} gone, ` +
      `${batch.undatedCount} undated, ${batch.unreadableCount} unreadable)`,
  );
  if (batch.discoveredCount >= maxNewEvents) {
    console.warn(`[guidle] the largest events file is ${publishedBytes ?? 'unknown'} bytes: at most ${maxNewEvents} new event(s) this run`);
  }
  if (batch.timeBudgetReached) {
    console.log(`[guidle] time budget (${RUN_BUDGET_MS}ms) reached; unvisited codes remain queued`);
  }

  if (dryRun) {
    console.log('🏃 dry-run — slice/private export/checkpoint not written');
    return;
  }

  if (batch.updatedEvents.length === 0 && batch.visitedCount > 0) {
    const emptyRunOutcome = guidleEmptyRunOutcome({
      mappedCount: batch.updatedEvents.length,
      goneCount: batch.goneCount,
      undatedCount: batch.undatedCount,
      successfulDetailFetches: batch.successfulDetailFetches,
    });
    if (emptyRunOutcome !== 'publish') {
      if (emptyRunOutcome === 'transient') {
        console.log('[guidle] no detail pages loaded successfully — transient, no source/checkpoint changes written');
      } else {
        console.error(`[guidle] ${batch.successfulDetailFetches} detail page(s) returned HTML but no event mapped — possible parser drift; no writes`);
        process.exitCode = 1;
      }
      return;
    }
  }

  if (!guidleRefreshCanPersist(batch)) {
    if (batch.detailFailures > 0 && !isDetailFailureWithinGrace(batch.detailFailures, batch.detailAttempts)) {
      const threshold = Math.round(DETAIL_FAILURE_RATIO_THRESHOLD * 100);
      console.error(`[guidle] more than ${threshold}% of event details failed — no slice, private export or checkpoint changes written`);
      process.exitCode = 1;
      return;
    }
    if (batch.timeBudgetReached && batch.visitedCount === 0) {
      console.log('[guidle] budget reached before an event completed; codes remain queued and no writes were needed');
      return;
    }
    console.log('[guidle] no known refresh or eligible discovery event needs an update');
    console.log(`[guidle] nostri senza testo: ${batch.noDescriptionRemaining} in coda (checkpoint corrente)`);
    return;
  }

  if (isEventImageSourceAllowed(SOURCE.key)) {
    for (const job of batch.imageJobs) {
      const event = batch.updatedEvents[job.eventIndex];
      const imageUrl = await mirrorEventImage(job.sourceUrl, event.id, SOURCE.key);
      if (imageUrl) event.imageUrl = imageUrl;
    }
  }

  const persisted = persistGuidleRefreshBatch(batch, (accepted) => {
    if (accepted.updatedEvents.length > 0) {
      const total = mergeEventsIntoSlice({
        slicePath,
        sourceKey: SOURCE.key,
        sourceName: SOURCE.label,
        freshEvents: accepted.updatedEvents,
        goneIds: [],
        crawledAt,
        detailFailureIds: accepted.detailFailureIds,
        detailAttemptCount: accepted.detailAttempts,
      });
      console.log(
        `[guidle] merged ${accepted.updatedEvents.length - accepted.discoveredCount} known refresh(es) + ` +
          `${accepted.discoveredCount} discovered event(s) → ${total} total in ${path.relative(process.cwd(), slicePath)}`,
      );
    }
    if (accepted.visitedChanged) saveGenericCursor(checkpointPath, accepted.visited);
  });
  if (!persisted) console.error('[guidle] accepted batch changed before persistence; no writes performed');
  else console.log(`[guidle] nostri senza testo: ${batch.noDescriptionRemaining} in coda dopo il checkpoint`);
}

// Only crawl when invoked directly (`node scripts/crawl-guidle-events.mjs`),
// so tests can import the pure parsing/mapping functions without triggering a
// live crawl.
if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => {
    console.error(`[guidle] crawl failed: ${err?.message || err}`);
    process.exit(1);
  });
}
