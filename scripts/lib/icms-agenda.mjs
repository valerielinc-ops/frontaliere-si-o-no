/**
 * Parsers for cantonal/municipal agendas published on the iCMS platform
 * (i-web.ch hosting: nw.ch, ow.ch, stadtluzern.ch, …) — P9a, sezioni
 * cantonali, sources verified by the 2026-10-05 survey. Two structured
 * shapes, no prose parsing:
 *
 *  1. "Anlässe" listing pages (`/anlaesseaktuelles`): the visible table is
 *     rendered client-side from a JSON payload in the `data-entities`
 *     attribute of the list element. Each row carries `id`, `name` (an
 *     anchor to `/_rte/anlass/<id>`), `_datumVon` / `_datumBis` (ISO days),
 *     `_anlassTime` ("13.30 Uhr", optional), `_ort` (locality, sometimes
 *     prefixed by its postal code), `lokalitaet` (venue) and `organisator`.
 *     Reading the payload is reading the data the page itself renders.
 *  2. Event RSS (`/aktuelles/termine.rss`): RSS 2.0 with the RSS event
 *     module (`ev:startdate` "YYYY-MM-DD[ HH:MM:SS]", `ev:enddate`).
 *     The `<author>` element carries a staff e-mail/phone: never read.
 *
 * The event page behind an "Anlässe" row adds the time, street and postal
 * code that the listing lacks (`parseIcmsEventDetail`).
 *
 * A row/item without a valid start day is skipped and counted, never given a
 * guessed date. Exported pure functions: tests run on fixtures, no network.
 */

import { JSDOM } from 'jsdom';
import { XMLParser } from 'fast-xml-parser';
import { sharedEndTime } from './event-occurrences.mjs';
import { eventTariffPrice } from './event-metadata.mjs';
import { eventStableId, cleanEventText, hasParsedPrice, resolveComuneNationwide, resolveComune, loadCantonComuni, isEventImageSourceAllowed } from './events-utils.mjs';

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validIsoDay(value) {
  const match = ISO_DAY_RE.exec(String(value || '').trim());
  if (!match) return null;
  const [y, m, d] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? match[0] : null;
}

/**
 * Wall-clock time guard shared by the cantonal agenda parsers (fr.ch and
 * iCMS): hours 00–23, minutes 00–59. An event whose source time is out of
 * range is rejected, never published with an impossible `startTime`.
 */
export function isValidClockTime(hours, minutes) {
  const h = Number(hours);
  const m = Number(minutes);
  return Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

/** "13.30 Uhr" / "9.00 Uhr" / "13:30" → "13:30"; anything else → undefined. */
export function parseIcmsTime(raw) {
  const match = /^\s*(\d{1,2})[.:](\d{2})(?:\s*Uhr)?\s*$/i.exec(String(raw || ''));
  if (!match) return undefined;
  if (!isValidClockTime(match[1], match[2])) return undefined;
  return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}`;
}

/** Today in Switzerland, the calendar the agendas are written in. */
function zurichToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());
}

/** "6370 Stans" → "Stans"; trims stray whitespace. */
function localityName(raw) {
  return cleanEventText(String(raw || '')).replace(/^\d{4,5}\s+/, '').trim();
}

/**
 * Canton/comune of a row listed by `sourceCanton`'s own agenda: the locality
 * is first matched against that canton's comuni, then nationwide (a NW agenda
 * can list an event in Sachseln, OW), and only when neither names a comune
 * does the agenda's own canton stand (the canton-hint rule of
 * `resolveComuneNationwide`). Only the locality is matched — never the
 * title, where a comune name is often just a topic.
 */
function attributeLocality(locality, sourceCanton) {
  const { comune, canton, method } = resolveComuneNationwide({ venue: locality, title: '' }, sourceCanton);
  return { comune: comune || undefined, comuneMatch: method || undefined, canton: canton || sourceCanton };
}

function absoluteUrl(href, origin) {
  try {
    const url = new URL(href, origin);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const ICMS_EVENT_PATH_BY_SOURCE = Object.freeze({
  'nw-agenda': 'anlaesseaktuelles',
  'ow-agenda': 'anlaesseaktuelles',
  'lu-stadt-agenda': 'sitzung',
  'chur-agenda': 'anlaesseaktuelles',
  'herisau-agenda': 'anlaesseaktuelles',
  'schwyz-agenda': 'anlaesseaktuelles',
});

/**
 * Agendas of one municipality. A bare locality there is a place of that
 * municipality or its canton, never a namesake elsewhere: "Seewen" on
 * gemeindeschwyz.ch is not Seewen SO, "Rickenbach b. Schwyz" is not
 * Rickenbach SO. `districts` are the municipality's own villages, listed
 * under their name instead of the municipality's.
 */
const MUNICIPAL_AGENDAS = Object.freeze({
  'chur-agenda': { comune: 'Chur', districts: ['Haldenstein', 'Maladers', 'Praden', 'Tschiertschen'] },
  'herisau-agenda': { comune: 'Herisau', districts: [] },
  'schwyz-agenda': { comune: 'Schwyz', districts: ['Ibach', 'Rickenbach b. Schwyz', 'Seewen', 'Seewen SZ'] },
});

/** From this many dates on, one title at one venue is a series, not a run of events. */
const SERIES_MIN_DATES = 4;

// What a municipality files in its agenda without inviting anyone: votes,
// sessions of its bodies, school holidays, waste collection, closures and
// cancellations. A collection of art ("Die Sammlung Ulmberg") and a holiday
// course ("Sportferienkurs") are events: only these exact words are matched.
const NOT_A_PUBLIC_EVENT_RE = new RegExp([
  '^(?:abstimmung(?:en)?|wahlen)(?!\\p{L})',
  '(?<!\\p{L})(?:gemeindeversammlung|einwohnerratssitzung|rechtsberatung)(?!\\p{L})',
  '(?<!\\p{L})(?:weihnachts|sport|frühlings|sommer|herbst|fasnachts|schul)?ferien$',
  '(?:papier|karton|grüngut|sperrgut|alteisen|altmetall|kleider)-?sammlung(?!\\p{L})',
  '(?<!\\p{L})(?:altpapier|christbäume|\\p{L}*abfuhr|recycling)(?!\\p{L})',
  '(?<!\\p{L})(?:fällt aus|ausfall|abgesagt)(?!\\p{L})',
].join('|'), 'iu');

/** True when the title of a municipal agenda row names an event people can attend. */
export function isPublicMunicipalEvent(title) {
  return !NOT_A_PUBLIC_EVENT_RE.test(String(title || '').normalize('NFC').trim());
}

function attributeMunicipalLocality(locality, municipality, sourceCanton) {
  if (municipality.districts.includes(locality)) {
    return { comune: municipality.comune, comuneMatch: 'exact', canton: sourceCanton };
  }
  const { comune, method } = resolveComune({ venue: locality, title: '' }, loadCantonComuni(sourceCanton));
  return { comune: comune || undefined, comuneMatch: comune ? method : undefined, canton: sourceCanton };
}

/**
 * Keep only the next date of a series (same title, same venue). A weekly
 * meeting listed for a year is one appointment with fifty pages; publishing
 * it as a range would instead claim that it runs every day of the year.
 */
export function keepNextOfSeries(events) {
  const keyOf = (event) => [event.title, event.venue || ''].join('\u0000');
  const dates = new Map();
  for (const event of events) dates.set(keyOf(event), [...(dates.get(keyOf(event)) || []), event.startDate]);
  const seen = new Set();
  return [...events]
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .filter((event) => {
      const key = keyOf(event);
      if (dates.get(key).length < SERIES_MIN_DATES) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * iCMS exposes event records through `/_rte/anlass/<id>`, but the public
 * detail routes are source-specific and the former path redirects (or is
 * reported as a broken external link by crawlers). Keep non-iCMS URLs
 * untouched: this helper only canonicalizes the known platform route.
 */
function canonicalIcmsHref(sourceKey, href, rawId) {
  const path = ICMS_EVENT_PATH_BY_SOURCE[sourceKey];
  if (!path || !/\/_rte\/anlass\/\d+(?:[/?#]|$)/.test(String(href || ''))) return href;
  return `/${path}/${rawId}`;
}

/**
 * Parse an iCMS "Anlässe" page into events.
 * @param {string} html
 * @param {{ sourceKey: string, canton: string, origin: string }} source
 */
export function parseIcmsAnlaesseHtml(html, { sourceKey, canton, origin, today = zurichToday() }) {
  const municipality = MUNICIPAL_AGENDAS[sourceKey];
  const dom = new JSDOM(String(html || ''));
  const events = [];
  let skippedNoDate = 0;
  try {
    const doc = dom.window.document;
    for (const el of doc.querySelectorAll('[data-entities]')) {
      let payload;
      try {
        payload = JSON.parse(el.getAttribute('data-entities') || '');
      } catch {
        continue;
      }
      const rows = Array.isArray(payload?.data) ? payload.data : [];
      // Only the events table: news tables on the same platform share the
      // attribute but have no `_datumVon`.
      if (!rows.some((row) => row && '_datumVon' in row)) continue;
      for (const row of rows) {
        const rawId = String(row?.id || '').trim();
        if (!/^\d+$/.test(rawId)) continue;
        const nameDom = JSDOM.fragment(String(row.name || ''));
        const title = cleanEventText(nameDom.textContent || '');
        if (!title) continue;
        const startDate = validIsoDay(row._datumVon);
        if (!startDate) {
          skippedNoDate += 1;
          continue;
        }
        const endDay = validIsoDay(row._datumBis);
        // A municipal agenda also lists years-old rows and rows that invite nobody.
        if (municipality && ((endDay || startDate) < today || !isPublicMunicipalEvent(title))) continue;
        const href = nameDom.querySelector('a[href]')?.getAttribute('href') || `/_rte/anlass/${rawId}`;
        const canonicalHref = canonicalIcmsHref(sourceKey, href, rawId);
        const locality = localityName(row._ort || row.ort);
        const venueName = cleanEventText(String(row.lokalitaet || ''));
        const organizer = cleanEventText(String(row.organisator || ''));
        const startTime = parseIcmsTime(row._anlassTime);
        events.push({
          id: eventStableId(sourceKey, rawId),
          title,
          startDate,
          ...(endDay && endDay > startDate ? { endDate: endDay } : {}),
          ...(startTime ? { startTime } : {}),
          ...(venueName || locality ? { venue: [venueName, locality].filter(Boolean).join(', ') } : {}),
          ...(municipality
            ? attributeMunicipalLocality(locality, municipality, canton)
            : attributeLocality(locality || venueName, canton)),
          url: absoluteUrl(canonicalHref, origin),
          ...(locality ? { address: { locality } } : {}),
          ...(organizer ? { organizer: { '@type': 'Organization', name: organizer } } : {}),
        });
      }
    }
  } finally {
    dom.window.close();
  }
  if (skippedNoDate > 0) console.warn(`[${sourceKey}] skipped ${skippedNoDate} row(s) without a valid _datumVon`);
  return municipality ? keepNextOfSeries(events) : events;
}

/**
 * Facts of one event page (`/anlaesseaktuelles/<id>`). The platform prints
 * them in one block, one per line: venue, street (optional), "6430 Schwyz",
 * "14. Jan. 2027, 19.00 Uhr - 21.00 Uhr". The contact person has a block of
 * its own (`<address>`), which is never read. The price stands further down, in
 * the «Preis» row of the information list.
 *
 * `description` is the organizer's text. The caller asks for it only where
 * the site allows it, and it goes to the private rewrite input, never to git.
 * @returns {{ startTime?: string, endTime?: string, street?: string, postalCode?: string, locality?: string, price?: object, description?: string } | null}
 */
export function parseIcmsEventDetail(html, { text = false, sourceKey } = {}) {
  const dom = new JSDOM(String(html || ''));
  try {
    const doc = dom.window.document;
    const lead = doc.querySelector('.icms-lead-container');
    if (!lead) return null;
    for (const br of lead.querySelectorAll('br')) br.replaceWith('\n');
    const lines = lead.textContent.split('\n').map((line) => cleanEventText(line)).filter(Boolean);
    const placeIndex = lines.findIndex((line) => /^\d{4}\s+\p{L}/u.test(line));
    const [, postalCode, locality] = /^(\d{4})\s+(.+)$/u.exec(lines[placeIndex] || '') || [];
    const street = placeIndex >= 2 && !/@|\d{5,}/.test(lines[placeIndex - 1]) ? lines[placeIndex - 1] : undefined;
    const clock = lines
      .map((line) => /\b\d{4},\s*(\d{1,2}[.:]\d{2})\s*Uhr(?:\s*[-–]\s*(\d{1,2}[.:]\d{2})\s*Uhr)?/u.exec(line))
      .find(Boolean);
    const startTime = parseIcmsTime(clock?.[1]);
    // Both hours stand after one date, so they belong to the same day.
    const endTime = sharedEndTime([{ start: { time: startTime }, end: { time: parseIcmsTime(clock?.[2]) } }]);
    const priceLabel = [...doc.querySelectorAll('dt')].find((label) => cleanEventText(label.innerHTML) === 'Preis');
    const price = eventTariffPrice(priceLabel?.nextElementSibling?.innerHTML ?? '', sourceKey, 'preis');
    const description = text
      ? cleanEventText([...doc.querySelectorAll('.icms-text-container > .icms-wysiwyg')].map((el) => el.innerHTML).join(' '))
        .replace(/[\w.+-]+@[\w.-]+\.\w+/gu, '')
        .replace(/(?:\+41|\b0)[\s\d/()-]{8,}\d/gu, '')
        .replace(/\s{2,}/gu, ' ')
        .trim()
      : '';
    return {
      ...(startTime && startTime !== '00:00' ? { startTime } : {}),
      ...(endTime ? { endTime } : {}),
      ...(street ? { street } : {}),
      ...(postalCode ? { postalCode, locality } : {}),
      ...(hasParsedPrice(price) ? { price } : {}),
      ...(description ? { description } : {}),
    };
  } finally {
    dom.window.close();
  }
}

/** The listing's own values win; the event page only fills what the listing lacks. */
function withDetail(event, { startTime, endTime, street, postalCode, locality, price, description }) {
  const address = {
    ...(street ? { street } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(event.address?.locality || locality ? { locality: event.address?.locality || locality } : {}),
  };
  return {
    ...event,
    ...(event.startTime || !startTime ? {} : { startTime }),
    // An end hour counts only with the start hour it was printed with.
    ...(endTime && !event.endTime && (event.startTime || startTime) === startTime ? { endTime } : {}),
    ...(Object.keys(address).length ? { address } : {}),
    ...(price ? { price } : {}),
    ...(description ? { description } : {}),
  };
}

/** Consecutive unreadable event pages after which the rest waits for the next run. */
const MAX_CONSECUTIVE_DETAIL_FAILURES = 3;

/**
 * Add the event-page facts to a listing. A page is read once: `readIds` (the
 * source's checkpoint) names the pages already read, and their facts are
 * carried over from the previous slice, because the fresh row replaces it.
 * Unread events are read nearest first, at most `limit` per run; the rest
 * waits for the next runs. Then come, once, the pages read before the price was
 * (those not in `priceReadIds`): until then the row keeps the facts it has. A
 * page that cannot be read leaves the row as it is and is tried again.
 * @returns the rows, the ids whose page is read by now and the ones read for the price
 */
export async function addIcmsEventDetails(events, {
  sourceKey, previousEvents = [], readIds = [], priceReadIds = [], fetchHtml, text = false, limit = 150, delayMs = 600, today = zurichToday(),
}) {
  const previousById = new Map(previousEvents.map((event) => [event.id, event]));
  const known = new Set(readIds);
  const isRead = (event) => known.has(event.id) && previousById.has(event.id);
  const priced = new Set(priceReadIds);
  const isPriceRead = (event) => isRead(event) && priced.has(event.id);
  const queue = events
    .filter((event) => event.url && !isPriceRead(event) && (event.endDate || event.startDate) >= today)
    .sort((a, b) => Number(isRead(a)) - Number(isRead(b)) || a.startDate.localeCompare(b.startDate))
    .slice(0, limit);
  const details = new Map();
  let failures = 0;
  let consecutiveFailures = 0;
  for (const event of queue) {
    const html = await fetchHtml(event.url);
    const detail = html ? parseIcmsEventDetail(html, { text, sourceKey }) : null;
    if (detail) {
      details.set(event.id, detail);
      consecutiveFailures = 0;
    } else {
      failures += 1;
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_DETAIL_FAILURES) break;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  console.log(`[${sourceKey}] event pages: ${details.size} read, ${failures} unreadable, ${events.filter(isRead).length} known`);
  const rows = events.map((event) => {
    if (details.has(event.id)) return withDetail(event, details.get(event.id));
    if (!isRead(event)) return event;
    const { startTime, endTime, address, price, sourceDescriptionHash } = previousById.get(event.id);
    // The hash ties the row to the description written from its source text.
    return {
      ...withDetail(event, { startTime, endTime, ...address, price }),
      ...(sourceDescriptionHash ? { sourceDescriptionHash } : {}),
    };
  });
  const idsOf = (wasRead) => rows.filter((event) => details.has(event.id) || wasRead(event)).map((event) => event.id);
  return { events: rows, readIds: idsOf(isRead), priceReadIds: idsOf(isPriceRead) };
}

function textOf(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return textOf(value['#text']);
  return String(value);
}

/** "2026-10-09 12:00:00" / "2026-10-03 " → { day, time } or null (invalid day or time). */
export function parseRssEventDate(raw) {
  const match = /^\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(String(raw || ''));
  const day = match && validIsoDay(match[1]);
  if (!day) return null;
  if (match[2] !== undefined && !isValidClockTime(match[2], match[3])) return null;
  const time = match[2] ? `${match[2]}:${match[3]}` : undefined;
  return { day, time: time && time !== '00:00' ? time : undefined };
}

/**
 * Parse an iCMS events RSS (RSS event module) into events.
 * @param {string} xml
 * @param {{ sourceKey: string, canton: string, origin?: string }} source
 */
export function parseIcmsTermineRss(xml, { sourceKey, canton, origin }) {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, trimValues: true });
  let doc;
  try {
    doc = parser.parse(String(xml || ''));
  } catch {
    return [];
  }
  const rawItems = doc?.rss?.channel?.item;
  const items = rawItems === undefined ? [] : Array.isArray(rawItems) ? rawItems : [rawItems];
  const comuni = loadCantonComuni(canton);
  const events = [];
  let skippedNoDate = 0;
  for (const item of items) {
    const link = textOf(item?.link).trim();
    const rawId = /\/_rte\/anlass\/(\d+)/.exec(link)?.[1];
    const title = cleanEventText(textOf(item?.title));
    if (!rawId || !title) continue;
    const start = parseRssEventDate(textOf(item?.['ev:startdate']));
    if (!start) {
      skippedNoDate += 1;
      continue;
    }
    const end = parseRssEventDate(textOf(item?.['ev:enddate']));
    const endTime = sharedEndTime([{ start, end }]);
    const descriptionHtml = textOf(item?.description);
    const description = cleanEventText(descriptionHtml);
    const imageUrl = isEventImageSourceAllowed(sourceKey)
      ? /<img[^>]+src="(https:\/\/[^"]+)"/i.exec(descriptionHtml)?.[1]
      : undefined;
    const { comune, method } = resolveComune({ venue: description, title }, comuni);
    const canonicalHref = canonicalIcmsHref(sourceKey, link, rawId);
    events.push({
      id: eventStableId(sourceKey, rawId),
      title,
      startDate: start.day,
      ...(end && end.day > start.day ? { endDate: end.day } : {}),
      ...(start.time ? { startTime: start.time } : {}),
      ...(endTime ? { endTime } : {}),
      ...(description ? { description } : {}),
      ...(comune ? { comune, comuneMatch: method } : {}),
      canton,
      url: absoluteUrl(canonicalHref, origin) || link,
      ...(imageUrl ? { imageUrl } : {}),
    });
  }
  if (skippedNoDate > 0) console.warn(`[${sourceKey}] skipped ${skippedNoDate} item(s) without a valid ev:startdate`);
  return events;
}

/**
 * Exit status of a single-document agenda crawl. The shared factory treats a
 * run whose every fetch failed as transient (exit 0, previous slice kept);
 * for these one-document sources that would hide an outage indefinitely, so
 * an unreachable source fails the step (exit 1) — still without touching the
 * previous slice, which the factory never writes when nothing was parsed.
 * Returns true when the failure was flagged.
 */
export function failIfSourceUnreachable(sourceKey, result, setExitCode = (code) => { process.exitCode = code; }) {
  if (result && result.pagesOk === 0 && result.pagesFail > 0) {
    console.error(`[${sourceKey}] source unreachable: ${result.pagesFail} fetch(es) failed, previous slice kept`);
    setExitCode(1);
    return true;
  }
  return false;
}
