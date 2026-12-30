#!/usr/bin/env node
import { realpathSync } from 'node:fs';
/**
 * Crawler — Ville de Genève Agenda (events, pilot non-TI canton, GE).
 *
 * RETIRED from crawl-events.yml on 2026-12-30: geneve.ch has not answered GitHub's
 * runners since 2026-12-22 and the same agenda arrives from OpenAgenda (Ville de
 * Genève). The slice stays as an archive; the script runs only by hand.
 *
 * Issue #3644 (F2 of #3125): validates the reusable `createAgendaCrawler`
 * factory (scripts/lib/agenda-crawler-factory.mjs) on a second, non-Ticino
 * canton. Quota-free: plain fetch + jsdom, no API key.
 *
 * geneve.ch/agenda is the City of Geneva's own official events listing — a
 * Drupal "Views" page, PAGE-indexed (`?page=N`, 0-based, ~20 cards/page,
 * chronologically ascending, verified live) rather than day-indexed like
 * tio.ch. Each card carries: a detail-page link (its slug is the stable raw
 * id), a thumbnail, a free-text French date string, a title, a free-text
 * description (venue/address is embedded in the prose, no separate field),
 * and 1-2 "tags" paragraphs (audience/label tags, then a category).
 *
 * Date text has several observed shapes ("Lundi 6 juillet, 09h30", "Du 6 au
 * 10 juillet", "jusqu'au 2 août", "jusqu'au 3 septembre 2026", "2 et 3
 * août", "31 octobre et 1 novembre") — see `parseGeneveDateFr` below. A card
 * whose date genuinely can't be parsed is skipped and counted, never given
 * a fabricated date.
 *
 * Comune: the listing is entirely scoped to the single municipality
 * "Genève" (quartier names like "Eaux-Vives" only appear in a sidebar
 * facet, not inline on the card), so every card resolves via the
 * `REGION_TO_COMUNE['geneve'] = 'Genève'` fallback (extended in
 * events-utils.mjs for this pilot) — `resolveComune`'s own exact
 * venue/title match still takes priority if a different real GE comune name
 * happens to appear in the description text.
 *
 * Flyer images (licence policy): passed through the factory's shared image
 * gate; this HTML source is not allowlisted, so its third-party images are
 * dropped before the slice is written.
 * Admission tariffs and ticket links come from each event's own detail page.
 */
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { failIfSourceUnreachable } from './lib/icms-agenda.mjs';
import { createAgendaCrawler } from './lib/agenda-crawler-factory.mjs';
import { sanitizeEventForPublication } from './lib/event-description-policy.mjs';
import { EVENT_SOURCES, eventStableId, loadCantonComuni, resolveComune, isoDay, isEventImageSourceAllowed } from './lib/events-utils.mjs';
import { parseEventPriceText } from './lib/event-metadata.mjs';

const SOURCE = EVENT_SOURCES['ge-agenda'];
const ORIGIN = 'https://www.geneve.ch';
const PAGE_URL = (page) => `${ORIGIN}/agenda?page=${page}`;
const HORIZON_DAYS = 21;
// Safety ceiling: live pagination check (2026-07-06) reached the ~21-day
// horizon around page 15; comfortable margin above that so a slower news
// week never gets cut short before `horizonDays` actually kicks in.
const MAX_PAGES = 40;

function text(el) {
  return (el?.textContent || '').replace(/\s+/g, ' ').trim();
}

function stripAccents(value) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toIso(day, month, year) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

// Reviewer adversarial check (#3644 PR review): the token scanner only range-
// checks day as 1-31, so "31 avril" would otherwise silently produce the
// non-existent 2026-04-31. Round-tripping through Date.UTC (which
// auto-normalizes out-of-range days, e.g. April 31 -> May 1) catches every
// invalid day/month combo, leap years included, since it's checked once the
// exact year is already known.
function isValidCalendarDate(day, month, year) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

const MONTHS_FR = {
  janvier: 1,
  fevrier: 2,
  mars: 3,
  avril: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  aout: 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  decembre: 12,
};

const GRACE_DAYS = 3;

/**
 * Infer a year for a bare day/month combo (no year in the source text):
 * prefer the CURRENT year unless that date would land more than
 * `GRACE_DAYS` in the past relative to `now`. This is only a parsing
 * candidate: publication below also checks the source's collection horizon
 * before accepting a year that the date text did not actually publish.
 */
function inferYear(day, month, now) {
  const year = now.getUTCFullYear();
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getTime() < now.getTime() - GRACE_DAYS * 86400000) return year + 1;
  return year;
}

/**
 * Parse Ville de Genève's free-text agenda date string into
 * `{ startDate, endDate }` ISO (date-only) strings — `endDate === startDate`
 * for a single-day event. Returns `null` when the string can't be parsed
 * with reasonable confidence; callers MUST skip the card rather than
 * fabricate a guess.
 * `latestInferredDate`, when supplied by the publisher, bounds unsupported
 * next-year inference before an open-ended date is anchored to today.
 *
 * Exported for tests/crawl-ge-agenda.test.ts — pure string parsing, no live
 * network/DOM needed to cover every observed format.
 */
export function parseGeneveDateFr(rawText, now = new Date(), latestInferredDate = '') {
  if (!rawText || typeof rawText !== 'string') return null;
  let normalized = stripAccents(rawText).toLowerCase().replace(/’/g, "'");

  // Explicit year, if present: extract + strip BEFORE token-scanning so a
  // "2026" is never misread as a 1-2 digit day token.
  let explicitYear;
  const yearMatch = /\b(20\d{2})\b/.exec(normalized);
  if (yearMatch) {
    explicitYear = Number.parseInt(yearMatch[1], 10);
    normalized = normalized.replace(yearMatch[0], ' ');
  }

  // Strip time-of-day tokens ("09h30", "20h") BEFORE scanning day/month —
  // otherwise "09h30"'s leading digits could be misread as a bogus day.
  normalized = normalized.replace(/\d{1,2}h\d{0,2}/g, ' ');

  const isOpenEnded = /jusqu'?\s*au\b/.test(normalized);
  if (isOpenEnded) normalized = normalized.replace(/jusqu'?\s*au\b/, ' ');
  const isRange = !isOpenEnded && /\bdu\b/.test(normalized) && /\bau\b/.test(normalized);

  const TOKEN_RE = /(\d{1,2})(?:er)?(?:\s+([a-z]+))?/g;
  const tokens = [];
  let match;
  while ((match = TOKEN_RE.exec(normalized))) {
    const day = Number.parseInt(match[1], 10);
    if (!Number.isInteger(day) || day < 1 || day > 31) continue;
    const monthWord = match[2] ? match[2].trim() : undefined;
    const month = monthWord && MONTHS_FR[monthWord] ? MONTHS_FR[monthWord] : undefined;
    tokens.push({ day, month });
  }
  if (tokens.length === 0) return null;

  // Right-to-left month inheritance: "Du 6 au 10 juillet" → token[0] (6)
  // borrows token[1]'s (10 juillet) month; "2 et 3 août" the same way.
  for (let i = tokens.length - 2; i >= 0; i -= 1) {
    if (!tokens[i].month) tokens[i].month = tokens[i + 1].month;
  }
  if (tokens.some((t) => !t.month)) return null; // no month found anywhere in the string

  // Per-token year: bump +1 each time month decreases vs. the previous
  // token, so a year-boundary range ("31 décembre et 1 janvier") doesn't
  // silently produce an (wrong) 11-month span.
  const offsets = [];
  let yearOffset = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    if (i > 0 && tokens[i].month < tokens[i - 1].month) yearOffset += 1;
    offsets[i] = yearOffset;
  }
  // Year inference anchors on the LAST token (the range's end): an ongoing
  // range ("Du 6 au 10 juillet" crawled on the 10th) has its start in the
  // past by design, and anchoring on the start rolled the whole event to
  // next year while it was still running. The end date is the only token
  // that tells whether the event is truly over.
  const lastIdx = tokens.length - 1;
  const baseYear = explicitYear
    || (inferYear(tokens[lastIdx].day, tokens[lastIdx].month, now) - offsets[lastIdx]);
  for (let i = 0; i < tokens.length; i += 1) {
    tokens[i].year = baseYear + offsets[i];
  }

  // Reject a non-existent calendar date (e.g. a mis-scanned "31 avril")
  // outright rather than silently fabricating it — skip-on-unparseable is
  // the same contract as every other bail-out in this function.
  if (tokens.some((t) => !isValidCalendarDate(t.day, t.month, t.year))) return null;

  const first = toIso(tokens[0].day, tokens[0].month, tokens[0].year);
  const last = toIso(tokens[tokens.length - 1].day, tokens[tokens.length - 1].month, tokens[tokens.length - 1].year);

  // Old yearless dates are not evidence of next year's edition. Check the
  // source's inferred date, not an open-ended interval's synthetic "today"
  // start. Include a range's inferred end year even when its start is in the
  // current year; keep explicit years, nearby rollover and wholly current-year dates.
  if (!explicitYear && latestInferredDate && tokens[lastIdx].year > now.getUTCFullYear() && last > latestInferredDate) return null;

  if (isOpenEnded) {
    // We don't know the real start — use the crawl day as an honest lower
    // bound (we DO know the event is running as of today, per "jusqu'au").
    const today = isoDay(now);
    return { startDate: today, endDate: last >= today ? last : today };
  }
  if (tokens.length > 1 || isRange) {
    return first <= last ? { startDate: first, endDate: last } : { startDate: last, endDate: first };
  }
  return { startDate: first, endDate: first };
}

function rawIdFromHref(href) {
  const cleaned = (href || '').split('?')[0].split('#')[0].replace(/^\/+|\/+$/g, '');
  return cleaned.replace(/^agenda\//, '') || cleaned;
}

function absoluteUrl(href) {
  if (!href) return undefined;
  if (href.startsWith('http')) return href;
  return `${ORIGIN}${href.startsWith('/') ? '' : '/'}${href}`;
}

/**
 * Parse one `?page=N` listing page into event objects. Exported so tests
 * cover the real card markup (fixture HTML) without a live fetch.
 */
export function parseGeneveAgendaHtml(html, page, now = new Date()) {
  const doc = new JSDOM(html).window.document;
  const comuni = loadCantonComuni(SOURCE.canton);
  const events = [];
  let skippedNoDate = 0;
  const latestInferredDate = new Date(now.getTime() + HORIZON_DAYS * 86400000).toISOString().slice(0, 10);

  for (const card of doc.querySelectorAll('article.event')) {
    const a = card.querySelector('a[href]');
    const href = a?.getAttribute('href') || '';
    if (!href) continue;
    const rawId = rawIdFromHref(href);
    if (!rawId) continue;

    const title = text(card.querySelector('h3.titre'));
    if (!title) continue;

    const dateText = text(card.querySelector('.date small') || card.querySelector('.date'));
    const parsedDate = parseGeneveDateFr(dateText, now, latestInferredDate);
    if (!parsedDate) {
      skippedNoDate += 1;
      continue;
    }

    const paragraphs = [...card.querySelectorAll('.boite__contenu p, p')];
    const tagParagraphs = paragraphs.filter((p) => p.classList.contains('tags'));
    const descriptionEl = paragraphs.find((p) => !p.classList.contains('tags'));
    const description = text(descriptionEl);
    const tags = tagParagraphs.map((p) => text(p)).filter(Boolean);
    const category = tags.length ? tags[tags.length - 1] : undefined;

    const img = card.querySelector('.evenements-lies--img img, img');
    const rawImageUrl = img?.getAttribute('src') || img?.getAttribute('data-src') || '';

    const { comune, method } = resolveComune({ venue: description, title, region: 'Genève' }, comuni);

    events.push({
      id: eventStableId(SOURCE.key, rawId),
      title,
      startDate: parsedDate.startDate,
      endDate: parsedDate.endDate !== parsedDate.startDate ? parsedDate.endDate : undefined,
      category: category || undefined,
      region: 'Genève',
      description: description || undefined,
      comune: comune || undefined,
      comuneMatch: method || undefined,
      canton: SOURCE.canton,
      url: absoluteUrl(href),
      ...(isEventImageSourceAllowed(SOURCE.key) && absoluteUrl(rawImageUrl) ? { imageUrl: absoluteUrl(rawImageUrl) } : {}),
    });
  }

  if (skippedNoDate > 0) {
    console.warn(`[ge-agenda] page ${page}: skipped ${skippedNoDate} card(s) with an unparseable date or unconfirmed year`);
  }
  return events;
}

/** Read only this event's tariff/booking fields, excluding related-event cards. */
export function extractGeneveEventPrice(html, eventUrl) {
  const dom = new JSDOM(html);
  try {
    const doc = dom.window.document;
    const tariff = text(doc.querySelector('.field--name-field-rates-and-conditions'));
    const price = parseEventPriceText(tariff);
    const href = doc.querySelector('.field--name-field-oa-reservation-link a[href]')?.getAttribute('href');
    let ticketUrl;
    if (href) {
      try {
        const url = new URL(href, eventUrl);
        if (url.protocol === 'https:' || url.protocol === 'http:') ticketUrl = url.href;
      } catch {
        // An unusable booking link does not discard a verified tariff.
      }
    }
    return price || ticketUrl ? { ...price, ...(ticketUrl ? { url: ticketUrl } : {}) } : undefined;
  } finally {
    dom.window.close();
  }
}

function isGeneveAgendaUrl(value) {
  try {
    const url = new URL(value);
    return (url.hostname === 'geneve.ch' || url.hostname === 'www.geneve.ch')
      && url.pathname.startsWith('/agenda/');
  } catch {
    return false;
  }
}

function extractGeneveCanonicalUrl(html, eventUrl) {
  const dom = new JSDOM(html);
  try {
    const href = dom.window.document.querySelector('link[rel~="canonical"][href]')?.getAttribute('href');
    if (!href) return undefined;
    const url = new URL(href, eventUrl);
    return isGeneveAgendaUrl(url.href) ? url.href : undefined;
  } catch {
    return undefined;
  } finally {
    dom.window.close();
  }
}

export async function enrichGeneveEvent(event, fetchHtml) {
  const html = await fetchHtml(event.url);
  if (!html) {
    const unchanged = { ...event };
    Object.defineProperty(unchanged, 'detailFetchFailed', {
      value: true,
      enumerable: false,
    });
    return unchanged;
  }
  const canonicalUrl = extractGeneveCanonicalUrl(html, event.url);
  const normalizedEvent = canonicalUrl ? { ...event, url: canonicalUrl } : event;
  const price = extractGeneveEventPrice(html, canonicalUrl || event.url);
  if (!price) return normalizedEvent;

  // The Geneva source sometimes leaves an expired official agenda page in
  // the reservation field. Validate only same-site agenda URLs; third-party
  // ticket providers remain untouched and are not fetched a second time.
  let verifiedPrice = price;
  if (price.url && isGeneveAgendaUrl(price.url) && !(await fetchHtml(price.url))) {
    const { url: _expiredUrl, ...withoutExpiredUrl } = price;
    verifiedPrice = Object.keys(withoutExpiredUrl).length ? withoutExpiredUrl : undefined;
  }
  return verifiedPrice ? { ...normalizedEvent, price: verifiedPrice } : normalizedEvent;
}

const crawler = createAgendaCrawler({
  sourceKey: SOURCE.key,
  baseUrl: PAGE_URL,
  parseDayHtml: parseGeneveAgendaHtml,
  enrichEvent: enrichGeneveEvent,
  iterations: MAX_PAGES,
  horizonDays: HORIZON_DAYS,
  stopOnEmptyPage: true,
  maxConsecutiveFailures: 3,
  stopOnAccessBlocked: true,
  // Three pages timing out, including one retry per page, fit in two minutes.
  fetchTimeoutMs: 18_000,
  // The listing already supplies the title/date/description facts. Detail
  // pages add optional tariff/canonical metadata, so an unavailable detail
  // must not discard a fresh, source-backed listing row.
  detailFailureStrategy: 'source-backed-listing',
});

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const result = await crawler.crawl({ dryRun });
  if (failIfSourceUnreachable(SOURCE.key, result)) return;
  const { events } = result;
  if (dryRun) {
    console.log(JSON.stringify(events.slice(0, 3).map(sanitizeEventForPublication), null, 2));
  }
}

// Only crawl when invoked directly (`node scripts/crawl-ge-agenda.mjs`), so
// tests can import `parseGeneveAgendaHtml`/`parseGeneveDateFr` without
// triggering a live fetch.
if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => {
    console.error(`[ge-agenda] crawl failed: ${err?.message || err}`);
    process.exit(1);
  });
}
