#!/usr/bin/env node
import { realpathSync } from 'node:fs';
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
 *     selector). So for every event found in the sitemap we derive its
 *     it/en/de/fr URLs ourselves (swap the locale prefix, keep the rest) and
 *     fetch all 4, instead of only knowing whichever single locale the
 *     sitemap happened to list. This is what gives `titleByLocale`/
 *     `descriptionByLocale` real per-locale text (when an organizer actually
 *     filled in a translation — many haven't, and the untranslated locale
 *     just repeats the source-language text, which is honest, not a bug).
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
 * No artificial cap: the full sitemap (119k+ events × up to 4 locale fetches
 * each) is walked across MANY scheduled runs, not one. A single run is
 * bounded by GUIDLE_CRAWL_BUDGET_MS (default 8 minutes, well inside
 * crawl-events.yml's shared 35-minute job timeout) — it re-derives the full
 * ordered event list from the sitemap every run (cheap: 6 shard fetches),
 * then walks a slice of it starting at a persisted cursor
 * (data/events/checkpoints/guidle.json, see scripts/lib/crawl-checkpoint.mjs)
 * and wraps back to the start once the whole catalog has been visited.
 * Each run MERGES what it found into the existing on-disk slice instead of
 * overwriting it wholesale, so a run that stops at its time budget never
 * loses prior runs' progress — coverage of the full catalog accrues over
 * many scheduled runs (issue #3125: "no pilot batch, must be complete" — no
 * permanent cap on total events ever crawled). Same design used for
 * crawl-myswitzerland-events.mjs.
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
 *   node scripts/crawl-guidle-events.mjs                # one time-budgeted, checkpointed slice of the catalog
 *   node scripts/crawl-guidle-events.mjs --limit=5      # fast local test (bypasses the checkpoint)
 *   node scripts/crawl-guidle-events.mjs --dry-run      # parse + report, no write
 *
 * Exit code is always 0 unless an unexpected crash occurs, EXCEPT when this
 * run's detail-page fetches succeeded (real HTML came back) but yielded zero
 * mapped events (structural drift) — that exits 1 so crawl-events.yml can
 * open a failure issue instead of the dataset going silently stale (same
 * soft/hard-fail distinction as the other two crawlers).
 */

import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import {
  EVENT_SOURCES,
  EVENTS_SLICE_DIR,
  eventStableId,
  resolveComuneNationwide,
  mirrorEventImage,
  isEventImageSourceAllowed,
  cleanEventText,
  loadEventTitleTranslationCache,
  saveEventTitleTranslationCache,
  enrichEventsWithLocaleFallbackTranslations,
  loadGeocodeCache,
  saveGeocodeCache,
  enrichEventsWithGeoComune,
  hasConfidentPrice,
  hasParsedPrice,
  withEventPriceSource,
} from './lib/events-utils.mjs';
import { loadCursor, saveCursor, loadGenericCursor, saveGenericCursor, mergeEventsIntoSlice } from './lib/crawl-checkpoint.mjs';
import {
  loadEventDescriptionRewriteCache,
  sanitizeEventForPublication,
  stripDescriptionTranslationCache,
} from './lib/event-description-policy.mjs';
import { pickSourceText } from './lib/event-source-text.mjs';
import { fetchEventBookingPrice, supportedEventBookingUrl } from './lib/event-booking-price.mjs';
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
// Same unbounded post-loop translation pass as crawl-myswitzerland-events.mjs
// (shared helper, shared flaw): guidle's step measured 19min against an 8min
// budget. It survived only because myswitzerland, running after it, absorbed
// the timeout instead. Capped here too, or fixing one just moves the overrun.
const TRANSLATE_BUDGET_MS = Number(process.env.GUIDLE_TRANSLATE_BUDGET_MS) || 4 * 60_000;
// Same shape again for the geo → comune/canton fallback pass (issue #7328):
// 30 of the 1235 unattributed events are guidle's, so its share of the backlog
// drains in a single paced run — the cap is there so a future guidle growth
// spurt can't quietly eat the workflow's wall clock either.
const GEO_COMUNE_BUDGET_MS = Number(process.env.GUIDLE_GEO_COMUNE_BUDGET_MS) || 2 * 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let detailFetchesOk = 0;

async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal });
    if (!res.ok) return null;
    return await res.text();
  } catch {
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
    if (!res.ok) return { status: res.status, text: null };
    return { status: res.status, text: await res.text() };
  } catch {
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
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return gunzipSync(buf).toString('utf-8');
  } catch {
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

const EVENT_LOC_RE = /<loc>(https:\/\/www\.guidle\.com\/([a-z]{2})(\/[^<]*))<\/loc>/g;
const EVENT_CODE_RE = /_([A-Za-z0-9]{5,10})$/;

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
  const out = [];
  const seen = new Set();
  EVENT_LOC_RE.lastIndex = 0;
  let m;
  while ((m = EVENT_LOC_RE.exec(xml))) {
    const pathSuffix = m[3];
    if (!pathSuffix || pathSuffix.includes('/print')) continue;
    const codeMatch = EVENT_CODE_RE.exec(pathSuffix);
    if (!codeMatch) continue;
    const code = codeMatch[1];
    if (seen.has(code)) continue;
    seen.add(code);
    out.push({ code, pathSuffix });
  }
  return out;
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

/**
 * Price from the "Preis"/"Prezzo"/… accordion, or undefined when absent. The
 * accordion is organizer-written tariff text, so a parsed value is stamped
 * `priceField: 'price-accordion'`: recorded, never reliable on its own.
 */
export function extractPrice(doc, locale) {
  const acc = findAccordion(doc, PRICE_LABELS[locale]);
  if (!acc) return undefined;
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
  const timeMatch = /(?:^|\D)((?:[01]\d|2[0-3]):[0-5]\d)(?!\d)/.exec(text(root.querySelector('.time-label')));
  const addressLocality = text(root.querySelector('header > h3')) || undefined;
  return {
    '@type': 'Event',
    name: text(root.querySelector('[itemprop="summary"]')),
    description: text(root.querySelector('[itemprop="description"]')) || undefined,
    startDate: semanticDate ? `${semanticDate}${timeMatch ? `T${timeMatch[1]}` : ''}` : textDateRange.startDate,
    endDate: semanticDate ? undefined : textDateRange.endDate,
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
  const sourceDescription = cleanText(doc.querySelector('[itemprop="description"]')?.textContent) || undefined;
  const textPeople = extractEventPeopleFromText(
    [sourceDescription, description].filter(Boolean).join('. '),
    { includePerformer: 'explicit' },
  );
  const titlePeople = extractEventPeopleFromTitle(title, { category });
  const venue = cleanText(first.location?.name) || undefined;
  const address = extractAddress(first.location?.address);
  const addressLocality = cleanText(first.location?.address?.addressLocality) || undefined;
  const imageSourceUrl = occurrences.map((occurrence) => firstEventImageUrl(occurrence.image, SITE_ORIGIN)).find(Boolean);
  const organizer = occurrences.map((occurrence) => normalizeEventPeople(occurrence.organizer, baseUrl || SITE_ORIGIN)).find(Boolean)
    || normalizeEventPeople(textPeople.organizer, baseUrl || SITE_ORIGIN);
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
    venue,
    address,
    addressLocality,
    imageSourceUrl,
    category,
    price: enrichedPrice,
    bookingUrl: supportedEventBookingUrl(doc.querySelector('#ticketingUrl')?.getAttribute('href')),
    geo,
    canton,
    ...(organizer ? { organizer } : {}),
    ...(performer ? { performer } : {}),
  };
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
      category: primary.category || 'Event',
      venue: primary.venue,
      comune: undefined,
      canton: '',
      url: primary.url,
      sourceKey: SOURCE.key,
      sourceName: SOURCE.label,
      price: LOCALES.map((locale) => localeResults[locale]?.price).find(hasConfidentPrice) || primary.price,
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
 * Walk the sitemap index + shards, collecting `{code -> pathSuffix}` for
 * every individual event, stopping early once `limit` distinct events are
 * found (fast path for `--limit` local iteration — a full run has no limit
 * and always walks every shard).
 */
async function collectEventUrls(limit) {
  const indexXml = await fetchText(SITEMAP_INDEX_URL);
  if (!indexXml) return { entries: [], shardsOk: 0, shardsFailed: 0 };
  const shardUrls = parseSitemapIndexXml(indexXml);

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
    for (const { code, pathSuffix } of extractEventUrlsFromSitemapXml(xml)) {
      if (!byCode.has(code)) byCode.set(code, pathSuffix);
    }
    if (limit && byCode.size >= limit) break;
  }

  const entries = [...byCode.entries()];
  return { entries: limit ? entries.slice(0, limit) : entries, shardsOk, shardsFailed };
}

/**
 * Returns `{ htmlOk, data }` — `htmlOk` is true whenever real HTML came back
 * (independent of parse outcome) and is the signal callers use to tell
 * "page genuinely unreachable" (htmlOk=false, safe to treat as gone) apart
 * from "page loaded fine but our parser couldn't extract anything from it"
 * (htmlOk=true, data=null — a structural-drift signal, NOT evidence the
 * event is gone; must never feed into `goneIds`).
 */
async function fetchLocaleData(pathSuffix, locale) {
  const url = `${SITE_ORIGIN}/${locale}${pathSuffix}`;
  const { status, text: html } = await fetchTextWithStatus(url);
  await sleep(DETAIL_DELAY_MS);
  if (status >= 200 && status < 300) {
    // HTTP success is the positive run signal even when the source returns an
    // empty body: an empty 2xx response is a loaded page with parser drift,
    // not a transient network failure.
    detailFetchesOk += 1;
  }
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
  const selected = entries.filter(([code]) => requested.has(code)).sort(([left], [right]) => left.localeCompare(right));
  const selectionKey = createHash('sha256').update(JSON.stringify([ids, selected.map(([code]) => code)])).digest('hex');
  return { entries: selected, selectionKey };
}

export function targetedGuidleResumeIndex(checkpoint, selectionKey) {
  return checkpoint?.selectionKey === selectionKey && Number.isInteger(checkpoint.nextIndex) && checkpoint.nextIndex >= 0
    ? checkpoint.nextIndex : 0;
}

async function main() {
  const { dryRun, limit, ids } = parseGuidleArgs(process.argv.slice(2));
  const descriptionRewriteCache = loadEventDescriptionRewriteCache(
    path.join(EVENTS_SLICE_DIR, '..', 'events-description-rewrites.json'),
  );
  const crawledAt = new Date().toISOString();
  const deadline = Date.now() + RUN_BUDGET_MS;

  const { entries: catalog, shardsOk, shardsFailed } = await collectEventUrls(ids ? undefined : limit);
  const { entries, selectionKey } = selectGuidleEntries(catalog, ids);
  if (ids && !entries.length) throw new Error('No requested Guidle IDs are available in the sitemap catalog');
  if (ids) console.log(`[guidle] targeted selection: ${entries.length}/${ids.length} requested ID(s) available; other source events retained`);
  console.log(`[guidle] sitemap: ${shardsOk} shard(s) ok, ${shardsFailed} failed, ${entries.length} unique event(s) in catalog`);

  const targetedCheckpoint = path.join(EVENTS_SLICE_DIR, '..', 'checkpoints', 'guidle-targeted.json');
  const resumeIndex = ids ? targetedGuidleResumeIndex(loadGenericCursor(targetedCheckpoint, null), selectionKey) : loadCursor(SOURCE.key);
  const startIndex = limit ? 0 : resumeIndex % Math.max(entries.length, 1);
  if (!limit && startIndex > 0) {
    console.log(`[guidle] resuming from checkpoint index ${startIndex}/${entries.length}`);
  }

  const events = [];
  const detailOutcomes = [];
  let resolvedComune = 0;
  let visited = 0;
  let cursor = startIndex;

  while (visited < entries.length) {
    if (limit && visited >= limit) break;
    if (!limit && Date.now() >= deadline) {
      console.log(
        `[guidle] time budget (${RUN_BUDGET_MS}ms) reached after ${visited}/${entries.length} event(s) — stopping, will resume next run`,
      );
      break;
    }

    const [code, pathSuffix] = entries[cursor];
    const localeResults = {};
    const localeStatuses = [];
    const localeUndated = [];
    for (const locale of LOCALES) {
      const { data, status, undated } = await fetchLocaleData(pathSuffix, locale);
      localeStatuses.push(status);
      localeUndated.push(undated);
      localeResults[locale] = data;
    }

    const mapped = mapGuidleEvent(code, localeResults);
    if (!mapped) {
      // Real HTML that did not parse is drift (left untouched in the slice,
      // never evidence the event is gone) unless the page declared no
      // schedule; a definitive 404/410 everywhere is a disappearance;
      // anything else never answered. See the file header.
      detailOutcomes.push({
        id: eventStableId(SOURCE.key, code),
        kind: classifyUnmappedGuidleDetail(localeStatuses, localeUndated),
      });
    } else {
      detailOutcomes.push({ id: eventStableId(SOURCE.key, code), kind: 'mapped' });
      const { event, imageSourceUrl, addressLocality, cantonHint, longDescription } = mapped;
      const selectedSourceText = pickSourceText({
        id: event.id,
        short: { description: event.description, descriptionByLocale: event.descriptionByLocale },
        long: longDescription,
        cache: descriptionRewriteCache,
        event,
      });
      event.description = selectedSourceText.description;
      event.descriptionByLocale = selectedSourceText.descriptionByLocale;
      if (!Number.isFinite(event.price?.amount) && mapped.bookingUrl) {
        const bookingPrice = await fetchEventBookingPrice(event, mapped.bookingUrl);
        // A third-party ticketing page is not a Guidle field: recorded, not reliable.
        if (bookingPrice) event.price = { ...event.price, ...withEventPriceSource(bookingPrice, SOURCE.key, 'booking-page') };
      }
      const { comune, canton } = resolveComuneNationwide(
        { venue: [event.venue, addressLocality].filter(Boolean).join(' '), title: event.title, region: undefined },
        cantonHint,
      );
      event.comune = comune || undefined;
      // Do NOT fall back to the raw `cantonHint` here: `resolveComuneNationwide`
      // already retains it when valid (method 'canton-hint', issue #3739) and
      // returns `canton: null` precisely when the hint failed its own
      // `isValidCantonCode` registry check — falling back to the raw hint here
      // would re-introduce an unvalidated 2-letter code as the final canton.
      // Matches the sibling `crawl-myswitzerland-events.mjs` crawler.
      event.canton = canton || '';
      if (event.comune) resolvedComune += 1;
      if (isEventImageSourceAllowed(SOURCE.key)) {
        event.imageUrl = (await mirrorEventImage(imageSourceUrl, event.id, SOURCE.key)) || undefined;
      }
      events.push(event);
    }

    visited += 1;
    cursor = (cursor + 1) % entries.length;
  }

  const { goneIds, undatedIds, detailFailureIds, detailAttemptCount, driftIds, unreachableIds } =
    guidleDetailFailureAccounting(detailOutcomes);
  console.log(
    `[guidle] visited ${visited}/${entries.length} event(s) this run — ${events.length} mapped (${goneIds.length} expired/gone, ` +
      `${undatedIds.length} undated listing(s), ${driftIds.length} suspected drift, ${unreachableIds.length} unreachable) — ` +
      `detail failures ${detailFailureIds.length}/${detailAttemptCount} — comune resolved ${resolvedComune}/${events.length}`,
  );
  if (undatedIds.length > 0) {
    console.log(`[guidle] ${undatedIds.length} catalog entr(y/ies) publish no schedule (empty startDate, no Event JSON-LD) — not events, outside the detail-failure ratio: ${undatedIds.join(', ')}`);
  }
  if (driftIds.length > 0) {
    console.warn(
      `[guidle] ${driftIds.length} event(s) returned real HTML but failed to parse — left untouched in the slice this run, check JSON-LD/DOM selectors for partial drift: ${driftIds.join(', ')}`,
    );
  }
  if (unreachableIds.length > 0) {
    console.warn(`[guidle] ${unreachableIds.length} event(s) never answered on any locale (network/WAF/5xx): ${unreachableIds.join(', ')}`);
  }
  if (goneIds.length > 0) {
    console.log(`[guidle] ${goneIds.length} event(s) answered 404/410 on every locale — source disappearance, outside the detail-failure ratio: ${goneIds.join(', ')}`);
  }

  // #7328: guidle's `CH-XX` canton hint plus venue/title text-matching still
  // leaves events with no comune AND no canton, most of them carrying usable
  // coordinates — resolve those from `geo` instead of dropping them into the
  // unresolved-canton bucket page (same helper as crawl-myswitzerland-events.mjs).
  const geocodeCache = loadGeocodeCache();
  const geoStats = await enrichEventsWithGeoComune(events, geocodeCache, {
    deadline: Date.now() + GEO_COMUNE_BUDGET_MS,
  });
  console.log(
    `[guidle] geo fallback: ${geoStats.cantonFilled} canton / ${geoStats.comuneFilled} comune attributed ` +
      `from coordinates (${geoStats.lookups} reverse-geocode lookup(s) this run)`,
  );

  // #3741: guidle's it→en→de→fr locale-page merge very often carries the SAME
  // title/description text across locales (organizer never translated it)
  // instead of a missing locale — fill those gaps via the free-translate.mjs
  // cascade, same disk cache as crawl-tio-agenda.mjs.
  const translationCache = loadEventTitleTranslationCache();
  const translatedEvents = await enrichEventsWithLocaleFallbackTranslations(events, translationCache, {
    deadline: Date.now() + TRANSLATE_BUDGET_MS,
  });
  const titleFilled = translatedEvents.filter((e) => e.titleByLocale && LOCALES.every((l) => e.titleByLocale[l])).length;
  console.log(`[guidle] locale-fallback translation: ${titleFilled}/${translatedEvents.length} event(s) now have title in all ${LOCALES.length} locales`);

  if (dryRun) {
    console.log('🏃 dry-run — slice/checkpoint not written');
    console.log(JSON.stringify(translatedEvents.slice(0, 3).map(sanitizeEventForPublication), null, 2));
    return;
  }

  stripDescriptionTranslationCache(translationCache);
  saveEventTitleTranslationCache(translationCache);
  saveGeocodeCache(geocodeCache);

  const emptyRunOutcome = guidleEmptyRunOutcome({
    mappedCount: events.length,
    goneCount: goneIds.length,
    undatedCount: undatedIds.length,
    successfulDetailFetches: detailFetchesOk,
  });
  if (emptyRunOutcome !== 'publish') {
    // Never overwrite a good slice with an empty run. Distinguish two causes:
    //  - no detail page returned real HTML this run (network/WAF) → transient, soft-exit 0.
    //  - detail pages loaded fine but nothing mapped to a valid event → likely
    //    structural drift (JSON-LD/DOM markup changed); exit non-zero so
    //    crawl-events.yml opens a failure issue instead of the dataset going
    //    silently stale. Mirrors crawl-tio-agenda.mjs's pagesOk>0 pattern —
    //    a positive success signal, not a cumulative failure counter (a
    //    cumulative counter is almost always >0 at guidle's real scale even
    //    when everything works, since some per-locale fetches always miss).
    console.log('[guidle] 0 events mapped this run — leaving existing slice untouched');
    if (emptyRunOutcome === 'transient') {
      console.log('[guidle] no detail pages loaded successfully this run — transient, soft-exit 0');
    } else {
      console.error(`[guidle] ${detailFetchesOk} detail page(s) returned HTML but yielded 0 events — check JSON-LD/DOM selectors for drift`);
      process.exitCode = 1;
    }
    return;
  }

  const slicePath = path.join(EVENTS_SLICE_DIR, `${SOURCE.key}.json`);
  const total = mergeEventsIntoSlice({
    slicePath,
    sourceKey: SOURCE.key,
    sourceName: SOURCE.label,
    freshEvents: translatedEvents,
    goneIds,
    crawledAt,
    detailFailureIds,
    detailAttemptCount,
  });
  // Advance the catalog only after the detail-failure policy accepts and
  // writes this slice. A rejected batch must be retried from the same cursor.
  if (!limit && entries.length > 0) {
    if (ids) saveGenericCursor(targetedCheckpoint, { selectionKey, nextIndex: cursor, updatedAt: crawledAt });
    else saveCursor(SOURCE.key, cursor, crawledAt);
  }
  console.log(
    `[guidle] merged ${events.length} event(s) (${goneIds.length} source disappearance(s) retained) → ${total} total in ${path.relative(process.cwd(), slicePath)}`,
  );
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
