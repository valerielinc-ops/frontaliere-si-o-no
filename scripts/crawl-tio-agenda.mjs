#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
/**
 * Crawler — Tio.ch Agenda (events for the whole canton of Ticino).
 *
 * One quota-free crawler (plain fetch + jsdom, no API key) covers every Ticino
 * comune: tio.ch publishes a day-indexed agenda at `/agenda/day/<YYYYMMDD>`
 * with one card per event (date, time, category, region, title, venue, flyer
 * image and a detail link). We walk the next N days, parse the cards, resolve
 * each event to a canonical comune (see scripts/lib/events-utils.mjs) and write
 * a per-source slice that `assemble-events-dataset.mjs` merges into the global
 * dataset consumed by `eventsSeoPagesPlugin`.
 *
 * Flyer images (issue #3036 item 3): the raw flyer URL each card links to
 * (tio.ch embeds thumbnails hosted on biglietteria.ch, a third-party ticketing
 * site with no stated reuse terms) is NEVER hotlinked or downloaded into
 * production. `mirrorEventImages` applies the shared licence gate and drops
 * the URL because this source is not allowlisted.
 *
 * Detail metadata (description/address/offers gap): the day-page card carries
 * only the compact event summary; the per-event detail page exposes the
 * source description, address and a "Prezzo:" label (empty/hidden when tio.ch
 * has no price on file). `enrichEventsWithPrice` below fetches each event's
 * detail page once and parses that source metadata with the shared helpers, so
 * `eventLd()` (build-plugins/eventsSeoPagesPlugin.ts) can publish the fields
 * Tio supplies and fill the remaining structured-data fields deterministically.
 *
 * Usage:
 *   node scripts/crawl-tio-agenda.mjs                 # next 21 days
 *   node scripts/crawl-tio-agenda.mjs --days 30       # custom horizon
 *   node scripts/crawl-tio-agenda.mjs --ids 123,456   # refresh existing events by Tio ID
 *   node scripts/crawl-tio-agenda.mjs --dry-run       # parse + report, no write
 *
 * Exit code is always 0 unless an unexpected crash occurs (CI-soft).
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  EVENT_SOURCES,
  EVENTS_SLICE_DIR,
  EVENTS_CANTON,
  eventStableId,
  isoFromCompactDate,
  isoDay,
  resolveComune,
  loadCantonComuni,
  mirrorEventImage,
  isEventImageSourceAllowed,
  normalizeText,
  geocodeVenue,
  loadGeocodeCache,
  saveGeocodeCache,
  loadEventTitleTranslationCache,
  saveEventTitleTranslationCache,
  hasParsedPrice,
  withEventPriceSource,
} from './lib/events-utils.mjs';
import { freeTranslateWithRetryDetailed, asTranslationResult } from './lib/free-translate.mjs';
import {
  extractEventPeopleFromText,
  eventTariffPrice,
  statesFreeAdmission,
  extractEventPeopleFromTitle,
  fillEventPeopleDefaults,
  normalizeEventPeople,
} from './lib/event-metadata.mjs';
import { mergeEventsIntoSlice } from './lib/crawl-checkpoint.mjs';
import { sanitizeEventForPublication, stripDescriptionTranslationCache } from './lib/event-description-policy.mjs';

const SOURCE = EVENT_SOURCES['tio-agenda'];
const DAY_URL = (compact) => `https://www.tio.ch/agenda/day/${compact}`;
const USER_AGENT = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch)';
const FETCH_TIMEOUT_MS = 20000;
const POLITE_DELAY_MS = 1000;
const DAY_MS = 86400000;
const MAX_SCAN_DAYS = 180;
const DEFAULT_DAYS = MAX_SCAN_DAYS;
// For requested horizons of at least 60 days, keep the first 60 pages
// unconditional; only confirmed empty pages after that minimum can satisfy
// the cutoff, so an earlier gap cannot hide day 61.
const MIN_SCAN_DAYS_BEFORE_EMPTY_STOP = 60;
const EMPTY_DAYS_TO_STOP = 30;
// Politeness delay between per-event flyer-image mirror fetches (a distinct
// host, biglietteria.ch, from the tio.ch day pages above) — short since
// mirrorEventImage is idempotent (skips the network call for any id already
// in data/events-image-manifest.json — since #6163 the mirrored bytes are on
// the CDN, not in git, so the committed manifest is what carries the
// "already mirrored" fact across runs), so a steady-state re-crawl only pays
// this for genuinely new events.
const IMAGE_MIRROR_DELAY_MS = 150;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function compactDay(date) {
  return isoDay(date).replace(/-/g, '');
}

async function fetchHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: controller.signal });
    if ([403, 429].includes(res.status) || res.headers.get('cf-mitigated') === 'challenge') {
      throw new Error(`Tio denied the crawl (HTTP ${res.status})`);
    }
    if (!res.ok) return null;
    return await res.text();
  } catch (error) {
    if (error.message.startsWith('Tio denied')) throw error;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Category key from the `background_agenda_<cat>` color span class. */
function categoryFromCard(card) {
  const span = card.querySelector('.category-color');
  const cls = span?.className || '';
  const m = /background_agenda_([a-z0-9-]+)/i.exec(cls);
  return m ? m[1].toLowerCase() : '';
}

function text(el) {
  return (el?.textContent || '').replace(/\s+/g, ' ').trim();
}

export function parseTioEventIds(args) {
  const idsIndex = args.indexOf('--ids');
  if (idsIndex < 0) return [];
  const rawIds = args[idsIndex + 1] || '';
  const ids = [...new Set(rawIds.split(',').map((id) => id.trim()).filter(Boolean))];
  if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) {
    throw new Error('--ids requires a comma-separated list of numeric Tio event IDs');
  }
  if (args.includes('--days')) throw new Error('--ids cannot be combined with --days');
  return ids;
}

export function selectTioEventsByIds(events, ids) {
  const byId = new Map(events.map((event) => [event.id, event]));
  const requestedIds = new Set(ids.map((id) => eventStableId(SOURCE.key, id)));
  const selected = ids.map((id) => byId.get(eventStableId(SOURCE.key, id)));
  const missing = ids.filter((_, index) => !selected[index]);
  if (missing.length) {
    throw new Error(`[tio-agenda] event ID(s) not found in the existing source slice: ${missing.join(', ')}`);
  }
  // Keep the canonical source-slice order so equivalent --ids inputs do not
  // create ordering-only diffs.
  return events.filter((event) => requestedIds.has(event.id));
}

export function mergeTioEventsById(existingEvents, refreshedEvents) {
  const refreshedById = new Map(refreshedEvents.map((event) => [event.id, event]));
  const seen = new Set();
  const changedEvents = [];
  const events = existingEvents.map((previous) => {
    const refreshed = refreshedById.get(previous.id);
    if (!refreshed) return previous;
    seen.add(previous.id);

    const previousData = sanitizeEventForPublication(previous);
    const refreshedData = sanitizeEventForPublication(refreshed);
    delete previousData.crawledAt;
    delete refreshedData.crawledAt;
    if (isDeepStrictEqual(previousData, refreshedData)) {
      return { ...refreshed, crawledAt: previous.crawledAt };
    }
    changedEvents.push(refreshed);
    return refreshed;
  });
  const missing = refreshedEvents.filter((event) => !seen.has(event.id)).map((event) => event.id);
  if (missing.length) {
    throw new Error(`[tio-agenda] refreshed event(s) missing from the existing source slice: ${missing.join(', ')}`);
  }
  return { events, changedEvents };
}

function loadExistingTioEvents({ optional = false } = {}) {
  const slicePath = path.join(EVENTS_SLICE_DIR, `${SOURCE.key}.json`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(slicePath, 'utf8'));
  } catch (error) {
    if (optional && error.code === 'ENOENT') return [];
    throw error;
  }
  if (!Array.isArray(parsed?.events)) throw new Error(`[tio-agenda] invalid source slice: ${slicePath}`);
  return parsed.events;
}

/**
 * Parse one day page into event objects. Real event cards carry an href of the
 * form `/agenda/day/<date>/<id>`; the date-picker cards (`/agenda/day/<date>`
 * only) are filtered out.
 */
export function parseDayHtml(html, compact) {
  const startDate = isoFromCompactDate(compact);
  const doc = new JSDOM(html).window.document;
  const comuni = loadCantonComuni(EVENTS_CANTON);
  const events = [];
  const seen = new Set();

  for (const card of doc.querySelectorAll('.agenda-event')) {
    const a = card.querySelector('a[href]');
    const href = a?.getAttribute('href') || '';
    const detail = /\/agenda\/day\/\d+\/(\d+)/.exec(href);
    if (!detail) continue; // date-picker card, not an event

    const rawId = detail[1];
    if (seen.has(rawId)) continue;
    seen.add(rawId);

    const title = text(card.querySelector('.card-title'));
    if (!title) continue;

    const smalls = [...card.querySelectorAll('.card-text small')].map(text);
    const time = (smalls.find((s) => /^\d{1,2}[.:]\d{2}$/.test(s)) || '').replace('.', ':');
    const region = smalls.length ? smalls[smalls.length - 1] : '';
    const category = categoryFromCard(card);
    const venue = text(card.querySelector('.card-text.description'));
    const img = card.querySelector('img.card-img-top, img');
    const imageUrl = img?.getAttribute('src') || img?.getAttribute('data-src') || '';
    const { comune, method } = resolveComune({ venue, title, region }, comuni);

    events.push({
      id: eventStableId(SOURCE.key, rawId),
      title,
      startDate,
      startTime: time || undefined,
      category: category || undefined,
      region: region || undefined,
      venue: venue || undefined,
      comune: comune || undefined,
      comuneMatch: method || undefined,
      canton: SOURCE.canton,
      url: href.startsWith('http') ? href : `https://www.tio.ch${href}`,
      imageUrl: imageUrl || undefined,
      sourceKey: SOURCE.key,
      sourceName: SOURCE.label,
    });
  }
  return events;
}

function hasConfirmedEmptyTioDay(html, compact) {
  const doc = new JSDOM(html).window.document;
  const agendaDay = doc.querySelector('.agenda-day');
  const expectedUrl = DAY_URL(compact);
  const canonicalUrls = [...doc.querySelectorAll('link[rel~="canonical"][href]')]
    .map((link) => link.getAttribute('href'));
  const openGraphUrls = [...doc.querySelectorAll('meta[property="og:url"][content]')]
    .map((meta) => meta.getAttribute('content'));
  if (
    !doc.querySelector('#agendaCalendar')
    || !doc.querySelector('#agendaCategory')
    || !doc.querySelector('#agendaLocation')
    || !agendaDay
    || canonicalUrls.length !== 1
    || canonicalUrls[0] !== expectedUrl
    || openGraphUrls.length !== 1
    || openGraphUrls[0] !== expectedUrl
  ) return false;

  const cards = [...doc.querySelectorAll('.agenda-event')];
  if (cards.some((card) => !agendaDay.contains(card))) return false;
  if (cards.length === 0) return true;

  const datePickerHref = /^\/agenda\/day\/\d{8}$/;
  const hrefs = cards.map((card) => ({
    href: card.querySelector('a[href]')?.getAttribute('href') || '',
    hasTitle: Boolean(text(card.querySelector('.card-title'))),
  }));
  return hrefs.some(({ href }) => href === `/agenda/day/${compact}`)
    && hrefs.every(({ href, hasTitle }) => datePickerHref.test(href) && !hasTitle);
}

function hasRecognizedTioEventCards(html, compact) {
  const doc = new JSDOM(html).window.document;
  const agendaDay = doc.querySelector('.agenda-day');
  if (!agendaDay) return false;

  const cards = [...doc.querySelectorAll('.agenda-event')];
  if (cards.length === 0 || cards.some((card) => !agendaDay.contains(card))) return false;
  const datePickerHref = /^\/agenda\/day\/\d{8}$/;
  const eventDetailHref = new RegExp(`^/agenda/day/${compact}/\\d+$`);
  return cards.every((card) => {
    const href = card.querySelector('a[href]')?.getAttribute('href') || '';
    if (datePickerHref.test(href)) return !text(card.querySelector('.card-title'));
    return eventDetailHref.test(href) && Boolean(text(card.querySelector('.card-title')));
  });
}

// Thresholds for the low-confidence comune-attribution warning below.
const REGION_FALLBACK_WARN_RATIO = 0.5;
const REGION_FALLBACK_MIN_SAMPLE = 10;

/**
 * Warn when the 'region' resolveComune() path (lower confidence — the
 * venue/title text never named a specific comune, so the event is
 * attributed to the region's main comune instead) dominates a run's
 * resolved events (issue #3036 item 4). This doesn't break anything
 * visibly, but it silently concentrates per-comune SEO content on a few
 * main comuni, so a dominant share is worth surfacing — countable
 * run-over-run instead of buried in the plain summary log line above.
 * Skipped below `REGION_FALLBACK_MIN_SAMPLE` so a small/fixture run can't
 * false-positive on ratio alone.
 */
export function warnIfLowConfidenceComuneShare(byMethod, resolved) {
  if (resolved < REGION_FALLBACK_MIN_SAMPLE) return false;
  const regionShare = (byMethod.region || 0) / resolved;
  if (regionShare <= REGION_FALLBACK_WARN_RATIO) return false;
  console.warn(
    `[tio-agenda] low-confidence comune attribution: ${byMethod.region || 0}/${resolved} ` +
      `(${Math.round(regionShare * 100)}%) resolved via region fallback, not an exact venue/` +
      `title match — per-comune SEO pages may over-concentrate on each region's main comune; ` +
      `see resolveComune() jsdoc in scripts/lib/events-utils.mjs`,
  );
  return true;
}

/**
 * Apply the event-image licence gate before an event reaches the slice file /
 * dataset. The shared mirror contract requires `imageUrl` to be either a
 * site-relative path from an allowlisted source or absent, NEVER the raw
 * tio.ch/biglietteria.ch flyer URL `parseDayHtml` extracts from the DOM. This
 * is a post-pass because tio-agenda parses every event straight off the
 * already-fetched day pages; the card itself never carries the detail
 * metadata either, that's a separate per-event fetch, see
 * `enrichEventsWithPrice` below.
 *
 * Returns a NEW array (does not mutate `events`). `mirrorFn` is injectable so
 * tests can verify the replace-or-drop contract without a live network call.
 */
export async function mirrorEventImages(events, mirrorFn = mirrorEventImage) {
  const out = [];
  for (const ev of events) {
    const mirrored = await mirrorFn(ev.imageUrl, ev.id, SOURCE.key);
    const { imageUrl: _sourceImageUrl, ...withoutSourceImage } = ev;
    out.push(mirrored ? { ...withoutSourceImage, imageUrl: mirrored } : withoutSourceImage);
    // Only pace real network attempts (skipped for events with no source
    // image at all, and skipped entirely under an injected test mirrorFn).
    if (mirrorFn === mirrorEventImage && ev.imageUrl && isEventImageSourceAllowed(SOURCE.key)) {
      await sleep(IMAGE_MIRROR_DELAY_MS);
    }
  }
  return out;
}

/**
 * Parse an event detail page's "Prezzo:" label via the shared
 * `eventTariffPrice` (same reader guidle's price accordion uses), stamped
 * `price-label-exact` or `price-label-tariff`. tio.ch renders the label
 * unconditionally but leaves it empty when no price is on file: the reader
 * returns `undefined` for that case, so no price signal never becomes a
 * fabricated one. Returns `undefined` when the label itself is missing (page shape
 * changed, or fetch returned something unexpected).
 */
export function extractTioPrice(html) {
  const m = /<strong>\s*Prezzo:\s*<\/strong>\s*([^<]*)/i.exec(html || '');
  const inline = m ? eventTariffPrice(m[1], SOURCE.key, 'price-label') : undefined;
  if (hasParsedPrice(inline)) return inline;

  // Some detail pages render the label as a plain paragraph, while the
  // amount is text in the same element. Restrict this fallback to paragraphs
  // whose complete text starts with the label so dates/amounts elsewhere on
  // the page cannot be mistaken for a ticket price.
  const doc = new JSDOM(html || '').window.document;
  for (const paragraph of doc.querySelectorAll('p')) {
    const value = text(paragraph);
    const labelled = /^Prezzo:\s*(.+)$/i.exec(value);
    if (!labelled) continue;
    const parsed = eventTariffPrice(labelled[1], SOURCE.key, 'price-label');
    if (hasParsedPrice(parsed)) return parsed;
  }
  return undefined;
}

const ITALIAN_MONTHS = 'gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split(' ');
const ITALIAN_DATE = `(?:lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica)\\s+(\\d{1,2})\\s+(${ITALIAN_MONTHS.join('|')})\\s+(\\d{4})\\b`;
const TIO_DATE_RANGE = new RegExp(`^da\\s+${ITALIAN_DATE}\\s+a\\s+${ITALIAN_DATE}`, 'iu');
const TIO_DATE_SINGLE = new RegExp(`^${ITALIAN_DATE}`, 'iu');

function tioDate(day, month, year) {
  const monthNumber = ITALIAN_MONTHS.indexOf(month.toLowerCase()) + 1;
  const iso = `${year}-${String(monthNumber).padStart(2, '0')}-${day.padStart(2, '0')}`;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && isoDay(date) === iso ? iso : undefined;
}

function extractTioSchedule(doc) {
  for (const panel of doc.querySelectorAll('.info')) {
    if (text(panel.querySelector('p strong')).toLowerCase() !== 'info evento') continue;
    for (const paragraph of panel.querySelectorAll('p')) {
      const lines = paragraph.cloneNode(true);
      for (const br of lines.querySelectorAll('br')) br.replaceWith(' ');
      const value = text(lines);
      const range = TIO_DATE_RANGE.exec(value);
      const match = range || TIO_DATE_SINGLE.exec(value);
      if (!match) continue;
      const scheduleStart = tioDate(...match.slice(1, 4));
      const scheduleEnd = range ? tioDate(...range.slice(4, 7)) : scheduleStart;
      if (scheduleStart && scheduleEnd && scheduleStart <= scheduleEnd) return { scheduleStart, scheduleEnd };
    }
  }
  return {};
}

export function resolveTioDates(event, metadata, previous, today) {
  if (metadata.scheduleStart) return { startDate: metadata.scheduleStart, endDate: metadata.scheduleEnd };
  const yesterday = isoDay(new Date(Date.parse(today) - DAY_MS));
  if (previous?.id !== event.id || !previous.startDate ||
      (previous.endDate || previous.startDate) < yesterday) return {};
  return {
    startDate: [event.startDate, previous.startDate].sort()[0],
    endDate: [event.endDate || event.startDate, previous.endDate || previous.startDate].sort().at(-1),
  };
}

export function shouldRefreshTioDetail(event, previous, crawledAt) {
  if (!previous) return true;
  const leadDays = (Date.parse(previous.startDate || event.startDate) - Date.parse(crawledAt.slice(0, 10))) / DAY_MS;
  const interval = leadDays <= 21 ? 1 : 7;
  const elapsed = (Date.parse(crawledAt.slice(0, 10)) - Date.parse(previous.crawledAt?.slice(0, 10))) / DAY_MS;
  return !Number.isFinite(elapsed) || elapsed < 0 || elapsed >= interval;
}

export function selectTioDetailUpserts(events, existingById, crawledAt) {
  return events.filter((event) => shouldRefreshTioDetail(event, existingById.get(event.id), crawledAt));
}

/**
 * Extract optional metadata from a Tio detail page without guessing fields
 * that are not published by the source. The event column contains the source
 * description as direct paragraphs after the event title; the side column
 * exposes the address as four labelled paragraphs.
 */
export function extractTioDetailMetadata(html) {
  if (typeof html !== 'string' || !html) return {};
  const doc = new JSDOM(html).window.document;
  const eventTitle = [...doc.querySelectorAll('h1')].find((heading) => !heading.classList.contains('page-title'));
  const titleText = text(eventTitle);
  const eventColumn = eventTitle?.parentElement;
  const titleIndex = eventColumn ? [...eventColumn.children].indexOf(eventTitle) : -1;
  const paragraphs =
    eventColumn && titleIndex >= 0
      ? [...eventColumn.children]
          .slice(titleIndex + 1)
          .filter((element) => element.tagName === 'P')
          .map(text)
          .filter(Boolean)
      : [];
  const descriptionText = paragraphs.join(' ').trim();

  const addressLines = [...doc.querySelectorAll('.address p')].map(text).filter(Boolean);
  const values = addressLines.slice(1);
  const postalIndex = values.findIndex((value) => /^(?:CH[- ]?)?\d{4}\b/i.test(value));
  const postalLine = postalIndex >= 0 ? values[postalIndex] : '';
  const postalMatch = /^(?:CH[- ]?)?(\d{4})\s*,?\s*(.+)$/i.exec(postalLine);
  const address = {};
  if (postalIndex > 0) address.street = values[postalIndex - 1];
  if (postalMatch) {
    address.postalCode = postalMatch[1];
    address.locality = postalMatch[2].trim();
  }

  // «Lezione di prova gratuita» or a free concert of a festival is not free admission.
  const price = extractTioPrice(html) || (statesFreeAdmission(descriptionText)
    ? withEventPriceSource({ amount: 0, currency: 'CHF', isFree: true }, SOURCE.key, 'description-free')
    : undefined);
  const sourcePeople = extractEventPeopleFromText(descriptionText, { includePerformer: 'explicit' });
  const titlePeople = extractEventPeopleFromTitle(titleText);
  return {
    ...extractTioSchedule(doc),
    ...(descriptionText.length >= 30 ? { description: descriptionText } : {}),
    ...(Object.keys(address).length ? { address } : {}),
    ...(values[0] ? { venue: values[0] } : {}),
    ...(price ? { price } : {}),
    ...(sourcePeople.organizer ? { organizer: sourcePeople.organizer } : {}),
    ...(sourcePeople.performer || titlePeople.performer
      ? { performer: sourcePeople.performer || titlePeople.performer }
      : {}),
  };
}

/**
 * Fetch each event's own detail page once and attach a `price` (the day-page
 * card this crawler otherwise parses never carries one — see file header).
 * Populating `price` here lets `eventLd()` preserve a real source price and
 * its ticket metadata; when the detail page has no parseable price,
 * eventLd() supplies the deterministic structured-data fallback while the
 * visible price line remains hidden by its confidence gate.
 *
 * The caller selects which details are due. A fetch failure (network/timeout) just
 * leaves `price` unset, same soft-fail convention as `fetchHtml` callers
 * elsewhere in this file.
 *
 * Returns a NEW array (does not mutate `events`). `fetchFn` is injectable so
 * tests can verify parsing without a live network call.
 */
export async function enrichEventsWithPrice(events, fetchFn = fetchHtml, existingById = new Map()) {
  const out = [];
  const detailFailureIds = [];
  let detailAttemptCount = 0;
  for (const ev of events) {
    if (ev.url) detailAttemptCount += 1;
    const html = ev.url ? await fetchFn(ev.url) : null;
    const metadata = html ? extractTioDetailMetadata(html) : {};
    if (ev.url && (!html || Object.keys(metadata).length === 0)) detailFailureIds.push(ev.id);
    const detailComune = metadata.address?.locality
      ? resolveComune({ venue: metadata.address.locality, title: '', region: '' }).comune
      : undefined;
    const next = {
      ...ev,
      ...resolveTioDates(ev, metadata, existingById.get(ev.id), ev.crawledAt?.slice(0, 10) || isoDay(new Date())),
      ...(metadata.description ? { description: metadata.description } : {}),
      ...(metadata.address ? { address: metadata.address } : {}),
      ...(metadata.venue ? { venue: metadata.venue } : {}),
      ...(metadata.price ? { price: metadata.price } : {}),
      ...(metadata.organizer ? { organizer: normalizeEventPeople(metadata.organizer, ev.url) } : {}),
      ...(metadata.performer ? { performer: metadata.performer } : {}),
      ...(detailComune ? { comune: detailComune, comuneMatch: 'exact' } : {}),
    };
    out.push(fillEventPeopleDefaults(next, SOURCE));
    if (fetchFn === fetchHtml) await sleep(POLITE_DELAY_MS);
  }
  Object.defineProperty(out, 'detailFailureIds', {
    value: detailFailureIds,
    enumerable: false,
  });
  Object.defineProperty(out, 'detailAttemptCount', {
    value: detailAttemptCount,
    enumerable: false,
  });
  return out;
}

// Nominatim usage policy caps free/anonymous search at ~1 request/second.
const GEOCODE_DELAY_MS = 1100;

/**
 * Attach `geo` (lat/lng) to every event that has neither — tio-agenda cards
 * carry no coordinates at all (unlike guidle/myswitzerland), so a detail page
 * previously had nothing to put on a map (see events-utils.mjs `geocodeVenue`
 * header). Resolves via free OpenStreetMap Nominatim, disk-cached by
 * normalized "venue, comune, Ticino, Switzerland" query so a venue already
 * geocoded on a previous run never re-hits the network — the crawler
 * rewrites its whole slice from scratch every run (see `main` below), so
 * without this cache every event would pay a fresh geocode every day.
 * Skips events with neither `venue` nor `comune` (nothing to search for) —
 * never fabricates a location.
 *
 * Returns a NEW array (does not mutate `events`). `geocodeFn`/`cache` are
 * injectable so tests can verify the enrichment without a live network call.
 */
export async function enrichEventsWithGeo(events, cache, geocodeFn = geocodeVenue) {
  const out = [];
  for (const ev of events) {
    if (ev.geo || (!ev.venue && !ev.comune)) {
      out.push({ ...ev });
      continue;
    }
    const query = [ev.venue, ev.comune, 'Ticino', 'Switzerland'].filter(Boolean).join(', ');
    const wasCached = Object.prototype.hasOwnProperty.call(cache, normalizeText(query));
    const geo = await geocodeFn(query, cache);
    out.push(geo ? { ...ev, geo } : { ...ev });
    if (geocodeFn === geocodeVenue && !wasCached) await sleep(GEOCODE_DELAY_MS);
  }
  return out;
}

const TRANSLATE_DELAY_MS = 200;
const TRANSLATE_LOCALES = ['en', 'de', 'fr'];
// Wall-clock cap of the title-translation pass, same shape as guidle's
// GUIDLE_TRANSLATE_BUDGET_MS. One title is up to three sequential cascade
// calls, and with DeepL out of quota and Azure answering 401 each call walks
// the whole cascade: the pass took 22.4 min on 2026-09-24 (run 36029589003,
// then cancelled at the 60-minute timeout) and 32.8 min on 2026-09-25 (run
// 36124423043, 89.7 of 90 minutes). Titles past the deadline keep their
// Italian text and are retried on the next run.
const TRANSLATE_BUDGET_MS = Number(process.env.TIO_TRANSLATE_BUDGET_MS) || 6 * 60_000;

// A cached slot is settled when it holds usable text or the `null`
// passthrough marker; anything else (absent, empty) is asked again.
function isSettledTranslation(value) {
  return value === null || (typeof value === 'string' && value.trim() !== '');
}

/**
 * Attach `titleByLocale` to every event — tio-agenda cards carry only a
 * single Italian `title` (unlike guidle/myswitzerland, which already ship
 * real per-locale titles), so en/de/fr readers previously saw untranslated
 * Italian text. Translates via the free-translate.mjs cascade, disk-cached by
 * normalized Italian title so a recurring event title already translated on
 * a previous run never re-hits the network — the crawler rewrites its whole
 * slice from scratch every run (see `main` below), so without this cache the
 * same recurring titles would be re-translated every single day.
 *
 * Only the locales a cached entry does not settle yet are asked, and a
 * partial entry is cached too: before, an entry was stored only once all
 * three locales came back, so a title whose `en` kept failing re-paid its
 * `de` and `fr` as well on every run. After the 2026-09-28 run 17 of the 237
 * distinct titles were in that state, each with one or two locales already
 * translated and thrown away.
 *
 * `deadline` (epoch ms, opt-in) caps the pass. It is checked before EVERY
 * network call, not only before a title: past it, the locales still missing
 * keep their Italian text (cached locales are still used), including the rest
 * of a title whose first call crossed the deadline.
 *
 * Returns a NEW array (does not mutate `events`). `translateFn`/`cache` are
 * injectable so tests can verify the enrichment without a live network call.
 */
export async function enrichEventsWithTranslations(
  events,
  cache,
  translateFn = freeTranslateWithRetryDetailed,
  { deadline = null } = {},
) {
  const out = [];
  let deferred = 0;
  for (const ev of events) {
    const key = normalizeText(ev.title);
    if (!key) {
      out.push({ ...ev });
      continue;
    }
    let entry = cache[key] || {};
    const missing = TRANSLATE_LOCALES.filter((locale) => !isSettledTranslation(entry[locale]));
    if (missing.length > 0) {
      entry = { ...entry };
      let asked = false;
      for (const locale of missing) {
        if (deadline !== null && Date.now() >= deadline) {
          deferred += 1;
          break;
        }
        asked = true;
        const { text: translated, passthrough } = asTranslationResult(
          await translateFn({
            text: ev.title,
            sourceLang: 'it',
            targetLang: locale,
            fieldType: 'title',
            maxRetries: 1,
          }),
        );
        if (translated) entry[locale] = translated;
        // Passthrough = la cascata ha stabilito che il titolo e' gia' identico
        // in quella lingua (un festival, un toponimo): esito deterministico,
        // memoizzato come `null`. Senza questo slot il locale resterebbe
        // scoperto, e questo crawler — che riscrive la sua slice da zero ogni
        // giorno — ripagherebbe la cascata su quel titolo a ogni run.
        else if (passthrough) entry[locale] = null;
        if (translateFn === freeTranslateWithRetryDetailed) await sleep(TRANSLATE_DELAY_MS);
      }
      if (asked && TRANSLATE_LOCALES.some((locale) => isSettledTranslation(entry[locale]))) cache[key] = entry;
    }
    // I marker `null` non sono traduzioni: il locale resta scoperto e legge
    // l'italiano come prima, esattamente come quando la traduzione mancava.
    const usable = Object.fromEntries(
      Object.entries(entry).filter(([, v]) => typeof v === 'string' && v.trim() !== ''),
    );
    if (Object.keys(usable).length === 0) {
      out.push({ ...ev });
      continue;
    }
    out.push({ ...ev, titleByLocale: { it: ev.title, ...usable } });
  }
  if (deferred) {
    console.log(
      `[tio-agenda] title translation: budget reached — ${deferred}/${events.length} event(s) keep the Italian title `
        + 'for the missing locales, retried next run',
    );
  }
  return out;
}

export async function scanTioDays(today, days = DEFAULT_DAYS, fetchFn = fetchHtml) {
  const byId = new Map();
  let pagesOk = 0;
  let pagesFail = 0;
  let pagesUnknown = 0;
  let consecutiveEmptyDaysAfterMinimum = 0;
  const scanDays = Math.min(days, MAX_SCAN_DAYS);
  for (let i = 0; i < scanDays; i += 1) {
    if (i > 0 && fetchFn === fetchHtml) await sleep(POLITE_DELAY_MS);
    const dayNumber = i + 1;
    const compact = compactDay(new Date(today.getTime() + i * DAY_MS));
    const html = await fetchFn(DAY_URL(compact));
    if (!html) {
      pagesFail += 1;
      consecutiveEmptyDaysAfterMinimum = 0;
      continue;
    }
    pagesOk += 1;
    const events = parseDayHtml(html, compact);
    const confirmedEmpty = events.length === 0 && hasConfirmedEmptyTioDay(html, compact);
    const hasParseableEvents = events.length > 0 && hasRecognizedTioEventCards(html, compact);
    if (!confirmedEmpty && !hasParseableEvents) {
      pagesUnknown += 1;
      consecutiveEmptyDaysAfterMinimum = 0;
      continue;
    }
    if (dayNumber > MIN_SCAN_DAYS_BEFORE_EMPTY_STOP) {
      consecutiveEmptyDaysAfterMinimum = confirmedEmpty ? consecutiveEmptyDaysAfterMinimum + 1 : 0;
    }
    for (const event of events) {
      const existing = byId.get(event.id);
      if (existing) existing.endDate = event.startDate;
      else byId.set(event.id, event);
    }
    if (
      dayNumber > MIN_SCAN_DAYS_BEFORE_EMPTY_STOP
      && consecutiveEmptyDaysAfterMinimum >= EMPTY_DAYS_TO_STOP
    ) break;
  }
  return { events: [...byId.values()], pagesOk, pagesFail, pagesUnknown };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const daysIdx = args.indexOf('--days');
  const days = daysIdx >= 0 ? Number.parseInt(args[daysIdx + 1], 10) : DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_SCAN_DAYS) {
    throw new Error(`--days must be an integer between 1 and ${MAX_SCAN_DAYS}`);
  }
  const requestedIds = parseTioEventIds(args);
  const crawledAt = new Date().toISOString();
  const today = new Date(`${isoDay(new Date())}T00:00:00Z`);
  const existingTioEvents = loadExistingTioEvents({ optional: requestedIds.length === 0 });
  const existingById = new Map(existingTioEvents.map((event) => [event.id, event]));

  let events;
  let pagesOk = 0;
  let pagesFail = 0;
  let pagesUnknown = 0;
  if (requestedIds.length) {
    events = selectTioEventsByIds(existingTioEvents, requestedIds);
    console.log(`[tio-agenda] targeted refresh of ${events.length} existing event(s)`);
  } else {
    ({ events, pagesOk, pagesFail, pagesUnknown } = await scanTioDays(today, days));
  }
  events = events.map((event) => ({ ...event, crawledAt }));

  const resolved = events.filter((e) => e.comune).length;
  const byMethod = events.reduce((acc, e) => {
    const k = e.comuneMatch || 'none';
    acc[k] = (acc[k] || 0) + 1;
    return acc;
  }, {});

  console.log(
    `[tio-agenda] ${events.length} event(s)${requestedIds.length
      ? ' targeted'
      : ` (up to ${days} days requested, ${pagesOk + pagesFail} day page(s) attempted)`} ` +
      `(${pagesOk} HTTP 200, ${pagesFail} failed, ${pagesUnknown} unrecognized) — ` +
      `comune resolved ${resolved}/${events.length} ` +
      `(exact ${byMethod.exact || 0}, region ${byMethod.region || 0}, none ${byMethod.none || 0})`,
  );

  warnIfLowConfidenceComuneShare(byMethod, resolved);

  if (pagesUnknown > 0) {
    console.error(
      `[tio-agenda] ${pagesUnknown} HTTP 200 page(s) lacked recognized agenda-day markup — leaving existing slice untouched`,
    );
    process.exitCode = 1;
    return;
  }

  if (events.length === 0) {
    // No event cards on a recognized calendar page is a real empty result;
    // transport failures remain a soft no-op. Unknown 200 markup fails above.
    console.log('[tio-agenda] 0 events found — leaving existing slice untouched');
    return;
  }

  // Per-event detail fetch: attach source description/address/price metadata
  // BEFORE mirroring images or writing the slice — see
  // `enrichEventsWithPrice` above.
  const dueEvents = requestedIds.length
    ? events
    : selectTioDetailUpserts(events, existingById, crawledAt);
  if (!dueEvents.length) {
    console.log('[tio-agenda] no details due; existing slice left untouched');
    return;
  }
  if (!requestedIds.length) await sleep(POLITE_DELAY_MS);
  const pricedEvents = await enrichEventsWithPrice(dueEvents, undefined, existingById);
  const detailFailureIds = pricedEvents.detailFailureIds || [];
  const detailAttemptCount = pricedEvents.detailAttemptCount;
  const withPrice = pricedEvents.filter((e) => e.price).length;
  const withDescription = pricedEvents.filter((e) => e.description).length;
  const withAddress = pricedEvents.filter((e) => e.address).length;
  console.log(
    `[tio-agenda] detail metadata resolved: description ${withDescription}/${dueEvents.length}, ` +
      `address ${withAddress}/${dueEvents.length}, price ${withPrice}/${dueEvents.length}`,
  );

  const mirroredEvents = await mirrorEventImages(pricedEvents);

  // Geo + title-translation enrichment (tio-agenda cards carry neither, see
  // enrichEventsWithGeo/enrichEventsWithTranslations above) — disk-cached so
  // a from-scratch daily rebuild never re-pays the network for a venue/title
  // it already resolved on a previous run.
  const geocodeCache = loadGeocodeCache();
  const geoEvents = await enrichEventsWithGeo(mirroredEvents, geocodeCache);
  const withGeo = geoEvents.filter((e) => e.geo).length;
  console.log(`[tio-agenda] geo resolved ${withGeo}/${geoEvents.length}`);

  const translationCache = loadEventTitleTranslationCache();
  const translatedEvents = await enrichEventsWithTranslations(geoEvents, translationCache, undefined, {
    deadline: Date.now() + TRANSLATE_BUDGET_MS,
  });
  const withTranslation = translatedEvents.filter((e) => e.titleByLocale).length;
  console.log(`[tio-agenda] title translated ${withTranslation}/${translatedEvents.length}`);

  if (dryRun) {
    console.log('🏃 dry-run — slice not written');
    console.log(JSON.stringify(translatedEvents.slice(0, 3).map(sanitizeEventForPublication), null, 2));
    return;
  }

  let eventUpserts = translatedEvents;
  if (requestedIds.length) {
    const update = mergeTioEventsById(existingTioEvents, translatedEvents);
    if (!update.changedEvents.length) {
      console.log('[tio-agenda] targeted refresh unchanged; source slice and shared caches left untouched');
      return;
    }
    eventUpserts = update.changedEvents;
  }

  // Targeted historical refreshes update only the event slice. Their shared
  // geo/translation caches stay untouched so the cache-publisher step remains
  // a no-op for this operation.
  if (requestedIds.length) {
    console.log('[tio-agenda] targeted refresh leaves shared geo/translation caches untouched');
  } else {
    // Persist caches only on a real (non-dry-run) write, so a --dry-run/test
    // invocation never pollutes the tracked cache files with speculative data.
    saveGeocodeCache(geocodeCache);
    stripDescriptionTranslationCache(translationCache);
    saveEventTitleTranslationCache(translationCache);
  }

  const slicePath = path.join(EVENTS_SLICE_DIR, `${SOURCE.key}.json`);
  const total = mergeEventsIntoSlice({
    slicePath,
    sourceKey: SOURCE.key,
    sourceName: SOURCE.label,
    canton: SOURCE.canton,
    // The checkpoint carries over skipped rows. Calendar observations never
    // become upserts or tombstones without a detail refresh.
    freshEvents: eventUpserts,
    goneIds: [],
    crawledAt,
    detailFailureIds,
    detailAttemptCount,
  });
  console.log(`[tio-agenda] merged ${eventUpserts.length} events → ${total} total in ${path.relative(process.cwd(), slicePath)}`);
}

// Only crawl when invoked directly (`node scripts/crawl-tio-agenda.mjs`), so
// tests can import `parseDayHtml` without triggering a live fetch.
if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => {
    console.error(`[tio-agenda] crawl failed: ${err?.message || err}`);
    process.exit(1);
  });
}
