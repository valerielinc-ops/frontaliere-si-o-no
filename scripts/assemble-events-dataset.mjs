import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * scripts/assemble-events-dataset.mjs
 *
 * Assembles the global events dataset from per-source slice files, mirroring
 * `assemble-jobs-dataset.mjs`.
 *
 * Source slices (written by each crawler):
 *   data/events/by-source/<key>.json
 *     → { schemaVersion, sourceKey, assembledAt, events: [...] }
 *
 * Assembled output (consumed by eventsSeoPagesPlugin at build time):
 *   data/events.json
 *     → { schemaVersion, generatedAt, totalEvents, events: [...] }
 *
 * Merge rules:
 *   1. Stable identity: `event.id` (already `<sourceKey>:<rawId>`).
 *   2. When the same id appears in multiple slices, the slice with the newest
 *      `assembledAt` wins (last-write wins).
 *   3. Cross-source fuzzy dedup (issue #3125): nationwide sources (guidle,
 *      myswitzerland) and the TI-only tio-agenda crawler can each index the
 *      SAME physical event under a different `<sourceKey>:<rawId>` id, so the
 *      by-id merge above does not catch it. A second pass groups the
 *      survivors by `(normalized title, startDate, normalized comune)` and
 *      collapses a group down to the single richest record when either
 *      (a) it spans 2+ DISTINCT sources, (b) same-source records have the
 *      same non-empty source-description hash and identical event payload
 *      apart from crawl identity/history fields, (c) it is a single-source
 *      group whose members ALSO carry near-identical `geo` coordinates
 *      (issue #3744: the same source can re-index its own event under a second
 *      raw id/URL), or (d) the official Geneva agenda URL is duplicated under
 *      its CMS `-0` alias with the same event-defining fields. A same-source
 *      collision without one of those strong signals (e.g. two different
 *      events that share a generic title and a low-confidence region-fallback
 *      comune) is left untouched.
 *   3b. Organizer vs tio.ch (classicAscona, D3 2026-10-05): tio.ch re-titles
 *      the organizer's concerts («Richard Galliano | Nuovo Viaggio Trio» for
 *      «Richard Galliano – New Viaggio Trio», «Un inno di bellezza celeste» for
 *      «A Hymn of Heavenly Beauty») and sometimes names another hall, so the
 *      title key of rule 3 misses them. A classicAscona concert and a tio-agenda
 *      record collapse when they start the same day in the same comune and
 *      share a distinctive word of the title (or of the organizer's URL slug),
 *      matched one-to-one — see `dedupeOrganizerAgainstTio`.
 *   3c. Superseded HTML twins: `ge-agenda` (geneve.ch HTML, retired) is now an
 *      archive next to its licensed API replacement `openagenda`; a duplicate pair keeps
 *      the OpenAgenda record, also when the two date a running event
 *      differently, but only when a physical-location key agrees — see
 *      `SUPERSEDED_EVENT_SOURCES`/`dedupeSupersededTwins`.
 *   4. Italian frontier comuni geo-link (issue #3125): every assembled event
 *      that carries `geo` but has no `italianFrontierComuni` yet (a crawler
 *      may already have attached it) gets `resolveItalianFrontierComuni`
 *      applied and the result attached when non-empty. Nationwide sources
 *      only index Swiss-side events; this tags border-zone Swiss events with
 *      the nearby Italian comuni they are relevant to (a frontaliere living
 *      just across the border), it does NOT crawl Italian municipal sites.
 *   4b. Canton from coordinates (P9a): an event that reaches the assembler
 *      with an empty `canton` but with `geo` gets the canton whose official
 *      boundary contains the point (`cantonAtPoint`, offline, swisstopo
 *      polygons). Points abroad or ambiguous stay unattributed. An existing
 *      `canton` is never overwritten. The route change that follows (from
 *      the canton-neutral bucket to the canton hub) is recorded in
 *      `previousRoutes` by the history pass below, like any other move.
 *   5. Retain past events as an append-only SEO archive. Upcoming/past
 *      indexability is decided by the page builder, never by data deletion.
 *   6. Sort ascending by startDate, then title.
 *
 * Usage:
 *   node scripts/assemble-events-dataset.mjs            # assemble
 *   node scripts/assemble-events-dataset.mjs --stats    # assemble + print stats
 */

import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVENTS_SLICE_DIR,
  EVENT_SOURCES,
  EVENTS_DATASET_PATH,
  loadEventsDataset,
  withKnownStartTime,
  normalizeText,
  resolveItalianFrontierComuni,
  haversineKm,
  EVENT_PRICE_SOURCES,
  hasConfidentPrice,
  hasStructuredPrice,
  isEventImageSourceAllowed,
  serializeEventsDataset,
} from './lib/events-utils.mjs';
import { assertEventDataGitSize } from './lib/event-data-json.mjs';
import { createPublicEventsDataset, writeEventsDatasetParts } from './lib/events-dataset-split.mjs';
import { preserveEventHistory, publishedEventRoutes } from './lib/events-retention.mjs';
import { cantonAtPoint } from './lib/swiss-canton-geo.mjs';
import { eventDateIssues } from './lib/events-date-quality.mjs';
import { assertNoPrivateEvents, isPrivateEventRecord } from './lib/private-event-sources.mjs';
import { assignEventImageAsset, prepareEventImageLibrary } from '../packages/articles/engine/shared/eventImageLibrary.mjs';

const EVENT_IMAGE_LIBRARY_PATH = process.env.EVENT_IMAGE_LIBRARY_PATH
  ? path.resolve(process.env.EVENT_IMAGE_LIBRARY_PATH)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'event-image-library.json');

export function loadEventImageLibrary(filePath = EVENT_IMAGE_LIBRARY_PATH) {
  if (!existsSync(filePath)) return { assets: [] };
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
    return Array.isArray(parsed.assets) ? parsed : { ...parsed, assets: [] };
  } catch {
    return { assets: [] };
  }
}
import { applyDescriptionRewrite, loadEventDescriptionRewriteCache, sanitizeEventForPublication } from './lib/event-description-policy.mjs';
import { applyEditorialOverride, loadEditorialOverrides } from './lib/event-editorial-overrides.mjs';
import { stampContentChanges } from './lib/event-content-changed.mjs';
import { withCleanOrganizer, withoutFalseEventPerformers } from './lib/event-metadata.mjs';
import { withoutUnsupportedPerformers } from './lib/event-people-evidence.mjs';
import { withCurrentSchedule, withSharedScheduleFacts } from './lib/event-occurrences.mjs';
import { townNamedBySource } from './lib/event-place-name.mjs';

/** Keep published past records when a source slice is replaced or removed. */
export function retainPublishedPastEvents(current, previous, todayIso = new Date().toISOString().slice(0, 10)) {
  const byId = new Map(current.map((event) => [event.id, event]));
  // Match the current-ID map: the last record wins, before route assignment
  // can mistake duplicate IDs for separate same-title events.
  const publicPrevious = [...new Map(previous.filter((event) => event?.id && event.title && !isPrivateEventRecord(event) && !eventDateIssues(event).length)
    .map((event) => [event.id, event])).values()];
  const routes = publishedEventRoutes(publicPrevious, todayIso);
  for (const raw of publicPrevious) {
    const prior = sanitizeEventForPublication(stripUnauthorizedEventImage(raw));
    const route = routes.get(prior.id);
    const published = route ? {
      ...prior,
      __historySlug: route.slug,
      __historyCanton: route.canton,
      __historyComune: route.comune,
    } : prior;
    const fresh = byId.get(prior.id);
    if (fresh) {
      byId.set(prior.id, preserveEventHistory(fresh, [published]));
    } else if ((prior.endDate || prior.startDate) < todayIso) {
      // Explicit history also survives cross-source dedup below, which carries
      // previousRoutes from losing ids rather than guessing their old slugs.
      const retained = preserveEventHistory(prior, [published]);
      const previousRoutes = [...(retained.previousRoutes || [])];
      if (route && !previousRoutes.some((old) => old.canton === route.canton && old.comune === route.comune && old.slug === route.slug)) previousRoutes.push(route);
      byId.set(prior.id, { ...retained, previousRoutes });
    }
  }
  return [...byId.values()];
}

function readSlices(sliceDir = EVENTS_SLICE_DIR) {
  if (!existsSync(sliceDir)) return [];
  return readdirSync(sliceDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(path.join(sliceDir, f), 'utf-8'));
      } catch {
        return null;
      }
    })
    .filter((s) => s && Array.isArray(s.events));
}

// ── Cross-source fuzzy dedup ────────────────────────────────────────────
// The same physical event (e.g. a concert in Lugano) can be indexed by more
// than one source with an unrelated raw id, so the by-id merge in assemble()
// never catches it. Two records collide here when they normalize to the same
// title, share the exact same startDate, and resolve to the same comune (a
// missing comune on both sides also counts as a match — an unattributed
// event still deserves de-duplication). Events that merely SHARE a title
// (e.g. a recurring "Mercatino" in two different towns, or the same title on
// two different dates) intentionally do NOT collapse.
function fuzzyDedupKey(ev) {
  return `${normalizeText(ev.title)}|${ev.startDate}|${normalizeText(ev.comune || '')}`;
}

// Optional fields that make an event record more useful to a reader — used
// to score which duplicate to keep. Deliberately excludes fields that are
// near-universal/cheap to fill (category, region) in favor of the fields
// that actually distinguish a "thin" crawl from a "rich" one.
const RICHNESS_FIELDS = ['description', 'imageUrl', 'price', 'address', 'geo', 'venue', 'endDate', 'organizer', 'performer'];

function isPopulated(value) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

/** Count of populated optional fields — higher means a "richer" record. */
export function eventRichnessScore(ev) {
  let score = 0;
  for (const field of RICHNESS_FIELDS) {
    if (isPopulated(ev?.[field])) score += 1;
  }
  return score;
}

// Explicit source priority for the final tie-break (equal richness score):
// tio-agenda is our original hand-tuned TI crawler (best comune attribution,
// oldest/most battle-tested parser); guidle is a structured Swiss-wide
// events aggregator (reliable schema, broad coverage); myswitzerland is a
// tourism-board catalog (good imagery, but skews toward touristy/generic
// listings over hyper-local ones) — lowest priority of the three. Any future
// source not listed here sorts last (lowest priority) rather than crashing.
const SOURCE_PRIORITY = ['tio-agenda', 'openagenda', 'classicascona', 'guidle', 'myswitzerland'];
// openagenda comes before the catalog sources: it is data under an open
// licence (Licence Ouverte 2.0), so on a tie the licensed record wins.

function eventSourceKey(ev) {
  return ev.sourceKey || String(ev.id || '').split(':')[0];
}

function hasOpenAgendaImageEvidence(ev) {
  return ev
    && eventSourceKey(ev) === 'openagenda'
    && typeof ev.imageUrl === 'string'
    && ev.imageUrl.startsWith('/images/events/openagenda-')
    && typeof ev.imageCredit === 'string'
    && ev.imageCredit.trim()
    && typeof ev.imageLicense === 'string'
    && ev.imageLicense.trim()
    && typeof ev.imageLicenseUrl === 'string'
    && /^https:\/\//i.test(ev.imageLicenseUrl);
}

function hasAllowedMirroredSourceImage(ev) {
  const sourceKey = eventSourceKey(ev);
  return Boolean(
    ev
      && isEventImageSourceAllowed(sourceKey)
      && typeof ev.imageUrl === 'string'
      && ev.imageUrl.startsWith(`/images/events/${sourceKey}-`)
      && typeof ev.imageCredit === 'string'
      && ev.imageCredit.trim()
      && typeof ev.imageLicense === 'string'
      && ev.imageLicense.trim()
      && typeof ev.imageLicenseUrl === 'string'
      && /^https:\/\//i.test(ev.imageLicenseUrl),
  );
}

/**
 * Image policy backstop for old slices and hand-edited snapshots. A source
 * can remain a valid event-facts source while its images are unlicensed; in
 * that case remove both the URL and its credit before deduplication so an old
 * record cannot win a richer-record tie or reach a public dataset.
 */
export function stripUnauthorizedEventImage(ev) {
  const hasImageFields = ev && [
    'imageUrl', 'imageCredit', 'imageLicense', 'imageLicenseUrl', 'imageAssetId', 'imageProvider',
    'imageAuthor', 'imageSourcePageUrl', 'imageCopyrightNotice', 'imageAcquireLicensePage', 'imageModifications',
  ].some((field) => Object.prototype.hasOwnProperty.call(ev, field));
  const licensedSourceImage = ev
    && (hasOpenAgendaImageEvidence(ev) || hasAllowedMirroredSourceImage(ev));
  if (!hasImageFields || licensedSourceImage) return ev;
  const {
    imageUrl: _imageUrl,
    imageCredit: _imageCredit,
    imageLicense: _imageLicense,
    imageLicenseUrl: _imageLicenseUrl,
    imageAssetId: _imageAssetId,
    imageProvider: _imageProvider,
    imageAuthor: _imageAuthor,
    imageSourcePageUrl: _imageSourcePageUrl,
    imageCopyrightNotice: _imageCopyrightNotice,
    imageAcquireLicensePage: _imageAcquireLicensePage,
    imageModifications: _imageModifications,
    ...withoutImage
  } = ev;
  return withoutImage;
}

export function assignGeneratedEventImages(events, registry = loadEventImageLibrary()) {
  const library = prepareEventImageLibrary(registry);
  return events.map((event) => assignEventImageAsset(event, library, {
    sourceImageAllowed: (candidate) => Boolean(
      hasOpenAgendaImageEvidence(candidate) || hasAllowedMirroredSourceImage(candidate),
    ),
  }));
}

function sourcePriorityRank(ev) {
  const idx = SOURCE_PRIORITY.indexOf(eventSourceKey(ev));
  return idx === -1 ? SOURCE_PRIORITY.length : idx;
}

/**
 * An HTML crawler replaced by its licensed API twin: `ge-agenda` scraped
 * geneve.ch, whose agenda IS the Ville de Genève OpenAgenda. Its crawl step was
 * retired on 2026-12-30 and its slice stays as an archive, so a duplicate pair
 * always keeps the OpenAgenda record — richness and SOURCE_PRIORITY only decide
 * among the rest.
 */
export const SUPERSEDED_EVENT_SOURCES = Object.freeze({ 'ge-agenda': 'openagenda' });

function isSupersededIn(ev, groupSources) {
  const replacement = SUPERSEDED_EVENT_SOURCES[eventSourceKey(ev)];
  return Boolean(replacement && groupSources.has(replacement));
}

function knownPrice(price) {
  const amount = price?.isFree === true ? 0 : price?.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return undefined;
  return { amount, currency: price.currency || 'CHF', isFree: amount === 0 };
}

// `currencySource` is provenance too: Eventfrog's amount has no currency, and
// its CHF is valid only together with the record that read location.country.
const PRICE_PROVENANCE_FIELDS = ['priceSource', 'priceField', 'currencySource'];

function priceProvenance(price) {
  return Object.fromEntries(PRICE_PROVENANCE_FIELDS.filter((field) => price?.[field]).map((field) => [field, price[field]]));
}

function withoutPriceProvenance(price) {
  if (!price || typeof price !== 'object') return price;
  return Object.fromEntries(Object.entries(price).filter(([key]) => (
    !PRICE_PROVENANCE_FIELDS.includes(key) && key !== 'priceConflicts'
  )));
}

function samePrice(a, b) {
  return a.amount === b.amount && a.currency === b.currency;
}

/**
 * The reliable tariff of a fuzzy-duplicate group: a structured source field
 * first, then an amount read from a tariff text, and a free admission read from
 * a text only when no duplicate asks for money. Within each, by source
 * precedence (EVENT_PRICE_SOURCES: MySwitzerland before Guidle). Every other
 * known duplicate tariff that disagrees is recorded as a conflict, never
 * silently dropped.
 */
function reliableGroupPrice(group) {
  const evidence = ({ price }) => (hasStructuredPrice(price) ? 0 : price.isFree === true || price.amount === 0 ? 2 : 1);
  const ranked = group
    .filter((event) => hasConfidentPrice(event.price) && knownPrice(event.price))
    .sort((a, b) => (
      evidence(a) - evidence(b)
      || EVENT_PRICE_SOURCES.indexOf(a.price.priceSource) - EVENT_PRICE_SOURCES.indexOf(b.price.priceSource)
      || String(a.id).localeCompare(String(b.id))
    ));
  if (!ranked.length) return undefined;
  const chosen = ranked[0];
  const value = knownPrice(chosen.price);
  // «Free» read from a text, while a duplicate asks for money: neither is sure.
  if (evidence(chosen) === 2 && group.some((event) => knownPrice(event.price)?.amount > 0)) return undefined;
  const conflicts = group
    .filter((event) => event !== chosen && knownPrice(event.price) && !samePrice(knownPrice(event.price), value))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((event) => ({ eventId: event.id, ...knownPrice(event.price), ...priceProvenance(event.price) }));
  return { chosen, value: { ...value, ...priceProvenance(chosen.price) }, conflicts };
}

/**
 * Pick the single best record out of a group of fuzzy-duplicate events:
 * a record whose source is superseded by another source of the same group
 * (SUPERSEDED_EVENT_SOURCES) never wins; then the
 * highest richness score wins; ties broken by SOURCE_PRIORITY; any remaining
 * tie (same source, e.g. a future multi-slice source) is broken by the
 * lexicographically smaller id, so the result is deterministic run-to-run.
 * The most reliable tariff of any duplicate (`reliableGroupPrice`) replaces the
 * winner's price as a whole (amount and that record's own Offer metadata), and
 * disagreeing duplicate tariffs are kept in `price.priceConflicts`.
 * Without a reliable price, a missing tariff is recovered only when the
 * known prices of its duplicates agree. Neither path changes the winner's
 * identity. The end hour, the days of a repeated event and the ticket link a
 * duplicate gives for the same schedule fill the ones the winner lacks.
 */
export function pickRichestEvent(group) {
  const groupSources = new Set(group.map(eventSourceKey));
  const winner = [...group].sort((a, b) => {
    const supersededDiff = Number(isSupersededIn(a, groupSources)) - Number(isSupersededIn(b, groupSources));
    if (supersededDiff !== 0) return supersededDiff;
    const scoreDiff = eventRichnessScore(b) - eventRichnessScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    const prioDiff = sourcePriorityRank(a) - sourcePriorityRank(b);
    if (prioDiff !== 0) return prioDiff;
    return String(a.id).localeCompare(String(b.id));
  })[0];
  // The most reliable tariff wins over any other duplicate price, the winner's
  // own included; a disagreement is recorded on the price.
  const reliable = reliableGroupPrice(group);
  const prices = group.map((event) => knownPrice(event.price)).filter(Boolean);
  const agreedPrice = prices.length && prices.every((price) => samePrice(price, prices[0])) ? prices[0] : undefined;
  let enrichedWinner = winner;
  if (reliable && !(reliable.chosen === winner && !reliable.conflicts.length)) {
    // The whole Offer comes from the chosen record: its ticket url,
    // availability, validFrom and evidence describe that value. The winner's
    // own ticketing metadata belongs to a price that lost (or was absent), so
    // pairing it with the chosen amount would publish a mixed Offer.
    enrichedWinner = {
      ...winner,
      price: {
        ...withoutPriceProvenance(reliable.chosen.price),
        ...reliable.value,
        ...(reliable.conflicts.length ? { priceConflicts: reliable.conflicts } : {}),
      },
    };
  } else if (!reliable && hasConfidentPrice(winner.price)) {
    // The winner's own «free» is the one a duplicate contradicts.
    enrichedWinner = { ...winner, price: { ...withoutPriceProvenance(winner.price), amount: null, isFree: false } };
  } else if (!reliable && !knownPrice(winner.price) && agreedPrice) {
    // No reliable tariff: carry the agreed value with the provenance of the
    // record it came from, so it never looks reliable.
    const donor = group.find((event) => knownPrice(event.price));
    enrichedWinner = {
      ...winner,
      price: { ...withoutPriceProvenance(winner.price), ...agreedPrice, ...priceProvenance(donor.price) },
    };
  }
  // Fuzzy duplicates have different stable ids and may not describe the same
  // URL namespace (one can be comune-less). Carry only explicit history from
  // those records; the current route of a discarded duplicate is not safe to
  // reconstruct without a persisted canton/comune route.
  const historicalOnly = group
    .filter((event) => event !== winner && Array.isArray(event.previousRoutes))
    .map((event) => ({ previousRoutes: event.previousRoutes }));
  return preserveEventHistory(withSharedScheduleFacts(enrichedWinner, group), historicalOnly);
}

// Same-source geo-match tolerance (issue #3744): a single crawler can emit
// two records for the SAME physical event under different objectIDs/URLs
// (observed: myswitzerland's "Heididorf Saisoneröffnung" indexed twice, same
// startDate/comune and EXACT geo, two different objectIDs). 50m is tight
// enough to only catch true re-indexing dupes — two genuinely different
// venues that happen to share a generic title/date/region-fallback comune
// are not normally 50m apart — while still tolerant of float rounding in the
// source coordinates.
const SAME_SOURCE_GEO_TOLERANCE_KM = 0.05;

function hasGeo(ev) {
  return (
    typeof ev?.geo?.lat === 'number' &&
    typeof ev?.geo?.lng === 'number' &&
    Number.isFinite(ev.geo.lat) &&
    Number.isFinite(ev.geo.lng)
  );
}

/**
 * Partition a same-`sourceKey` fuzzy-dedup group (already collided on
 * title+startDate+comune) into geo-match clusters — 2+ members MUTUALLY
 * within `SAME_SOURCE_GEO_TOLERANCE_KM` of every OTHER member of the same
 * cluster (a clique, not a chain) — plus the leftover singles (events with no
 * `geo`, or whose `geo` doesn't clique-match anyone else in the group).
 *
 * Deliberately a clique check (`cluster.every(...)`), not a "some existing
 * member is close enough" chain check: a chain check lets a cluster's
 * diameter grow past the tolerance transitively (e.g. A-B 45m, B-C 45m would
 * chain A-B-C together even though A-C is 90m, well past the ~50m same-venue
 * assumption) — exactly the false-positive risk this same-source path exists
 * to avoid (see `dedupeFuzzy` docstring below). Requiring every new member to
 * already be within tolerance of every current member keeps every accepted
 * cluster's own diameter bounded by `SAME_SOURCE_GEO_TOLERANCE_KM`.
 *
 * Reuses the shared `haversineKm` helper (scripts/lib/events-utils.mjs)
 * rather than re-implementing great-circle distance here (AGENTS.md §6).
 */
function clusterBySameGeo(group) {
  const withGeo = group.filter(hasGeo);
  const singles = group.filter((ev) => !hasGeo(ev));
  const clusters = [];
  const assigned = new Set();
  for (let i = 0; i < withGeo.length; i += 1) {
    if (assigned.has(i)) continue;
    const cluster = [withGeo[i]];
    assigned.add(i);
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < withGeo.length; j += 1) {
        if (assigned.has(j)) continue;
        const withinToleranceOfEveryMember = cluster.every(
          (member) =>
            haversineKm(member.geo.lat, member.geo.lng, withGeo[j].geo.lat, withGeo[j].geo.lng) <=
            SAME_SOURCE_GEO_TOLERANCE_KM,
        );
        if (withinToleranceOfEveryMember) {
          cluster.push(withGeo[j]);
          assigned.add(j);
          grew = true;
        }
      }
    }
    if (cluster.length > 1) clusters.push(cluster);
    else singles.push(cluster[0]);
  }
  return { clusters, singles };
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * A source-provided description hash plus an identical structured payload is
 * strong evidence that two records are the same listing even when the source
 * omitted coordinates. Ignore only fields that vary because the crawler
 * assigned a different identity, retained URL history, or read one of the two
 * pages before it knew the end hour, the repeated days, the ticket link and
 * how to tell apart the texts of a price box.
 */
function sameSourcePayloadKey(event) {
  if (typeof event?.sourceKey !== 'string' || !event.sourceKey.trim()) return null;
  if (typeof event?.sourceDescriptionHash !== 'string' || !event.sourceDescriptionHash.trim()) return null;
  const payload = { ...event };
  delete payload.id;
  delete payload.url;
  delete payload.previousRoutes;
  delete payload.crawledAt;
  delete payload.endTime;
  delete payload.everyDay;
  delete payload.occurrenceDates;
  delete payload.ticketUrl;
  if (/^price-accordion-/.test(payload.price?.priceField ?? '')) payload.price = { ...payload.price, priceField: 'price-accordion' };
  return stableJson(payload);
}

function clusterBySameSourcePayload(group) {
  const byPayload = new Map();
  for (const event of group) {
    const key = sameSourcePayloadKey(event);
    if (key === null) continue;
    const matches = byPayload.get(key) || [];
    matches.push(event);
    byPayload.set(key, matches);
  }
  return [...byPayload.values()].filter((matches) => matches.length > 1);
}

/**
 * Geneva's official agenda occasionally exposes one event at both its normal
 * slug and the same slug suffixed with `-0`. Those pages have separate
 * canonicals but identical event identity/content (observed for the Vieille
 * Ville escape game); a price note can differ between the copies. Collapse
 * only a base/`-0` pair, and include the remaining event-defining fields so a
 * second time or venue on the same day is not swallowed.
 */
function genevaAgendaAliasIdentity(event) {
  if (typeof event?.url !== 'string') return null;
  let url;
  try {
    url = new URL(event.url);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== 'www.geneve.ch' && host !== 'geneve.ch') return null;
  const path = url.pathname.replace(/\/$/, '');
  const match = /^\/agenda\/([^/]+?)(-0)?$/u.exec(path);
  if (!match) return null;
  const core = {
    title: normalizeText(event.title),
    startDate: event.startDate,
    endDate: event.endDate || '',
    startTime: event.startTime || '',
    endTime: event.endTime || '',
    comune: normalizeText(event.comune || ''),
    canton: String(event.canton || '').toUpperCase(),
    venue: normalizeText(event.venue || ''),
    address: event.address || null,
    geo: event.geo || null,
    category: event.category || '',
    recurring: event.recurring === true,
    eventStatus: event.eventStatus || '',
    organizer: event.organizer || null,
    performer: event.performer || null,
  };
  return {
    key: `${host.replace(/^www\./u, '')}|/agenda/${match[1]}|${stableJson(core)}`,
    suffixed: Boolean(match[2]),
  };
}

function clusterByGenevaAgendaAlias(group) {
  const byAlias = new Map();
  for (const event of group) {
    const identity = genevaAgendaAliasIdentity(event);
    if (!identity) continue;
    const matches = byAlias.get(identity.key) || [];
    matches.push({ event, suffixed: identity.suffixed });
    byAlias.set(identity.key, matches);
  }
  return [...byAlias.values()]
    .filter((matches) => matches.length > 1 && matches.some((item) => item.suffixed) && matches.some((item) => !item.suffixed))
    .map((matches) => matches.map((item) => item.event));
}

/**
 * Collapse fuzzy duplicates. Returns the deduped event list plus how many
 * records were merged away (for --stats reporting).
 *
 * Two collapse conditions on a title+startDate+comune group:
 *   - >= 2 DISTINCT `sourceKey`s (issue #3125) — the SAME physical event
 *     indexed independently by two-or-more different crawlers.
 *   - a single-source group whose records have the same non-empty
 *     `sourceDescriptionHash` and identical structured payload apart from
 *     crawl identity/history fields — the source emitted the same listing
 *     under multiple ids/URLs without geo data.
 *   - a single-source group where Geneva's official agenda has the same
 *     event URL with and without its CMS `-0` alias, and all event-defining
 *     fields match.
 *   - a single-source group whose members ALSO carry `geo` coordinates
 *     within `SAME_SOURCE_GEO_TOLERANCE_KM` of each other (issue #3744) —
 *     the same source re-indexed its own event under a second raw id/URL.
 *
 * A single-source group WITHOUT an exact payload match or geo match (e.g. two
 * unrelated "Street Food" events on the same day both region-resolved —
 * low-confidence fallback — to the same representative comune) is left
 * untouched — a real, observed false-positive collision that must not eat a
 * genuine second event.
 */
export function dedupeFuzzy(events, { descriptionRewriteCache } = {}) {
  const groups = new Map();
  for (const ev of events) {
    const key = fuzzyDedupKey(ev);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ev);
  }
  const out = [];
  let mergedAway = 0;
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.push(...group);
      continue;
    }
    const distinctSources = new Set(group.map((ev) => ev.sourceKey || String(ev.id || '').split(':')[0]));
    if (distinctSources.size < 2) {
      const exactPayloadClusters = clusterBySameSourcePayload(group);
      const exactPayloadMembers = new Set(exactPayloadClusters.flat());
      const exactPayloadWinners = [];
      for (const cluster of exactPayloadClusters) {
        mergedAway += cluster.length - 1;
        const rewriteHits = descriptionRewriteCache
          ? cluster.filter((event) => applyDescriptionRewrite(event, descriptionRewriteCache).descriptionRewriteValidated === true)
          : [];
        exactPayloadWinners.push(pickRichestEvent(rewriteHits.length ? rewriteHits : cluster));
      }
      const payloadCandidates = [
        ...exactPayloadWinners,
        ...group.filter((event) => !exactPayloadMembers.has(event)),
      ];
      const aliasClusters = clusterByGenevaAgendaAlias(payloadCandidates);
      const aliasMembers = new Set(aliasClusters.flat());
      const aliasWinners = [];
      for (const cluster of aliasClusters) {
        mergedAway += cluster.length - 1;
        const rewriteHits = descriptionRewriteCache
          ? cluster.filter((event) => applyDescriptionRewrite(event, descriptionRewriteCache).descriptionRewriteValidated === true)
          : [];
        aliasWinners.push(pickRichestEvent(rewriteHits.length ? rewriteHits : cluster));
      }
      const geoCandidates = [
        ...aliasWinners,
        ...payloadCandidates.filter((event) => !aliasMembers.has(event)),
      ];
      const { clusters, singles } = clusterBySameGeo(geoCandidates);
      for (const cluster of clusters) {
        mergedAway += cluster.length - 1;
        out.push(pickRichestEvent(cluster));
      }
      out.push(...singles);
      continue;
    }
    mergedAway += group.length - 1;
    out.push(pickRichestEvent(group));
  }
  return { events: out, mergedAway };
}

// ── Organizer vs tio.ch dedup (rule 3b) ─────────────────────────────────
// Organizer sources whose concerts tio.ch also lists under its own titles.
const ORGANIZER_SOURCES_COVERED_BY_TIO = new Set(['classicascona']);

// Words that say nothing about WHICH concert it is: articles/prepositions in
// it/en/de/fr, the generic «concert/music» words and the places of the
// festival. «Next Generation» stays: it names the free series both sources list.
const NON_DISTINCTIVE_TITLE_WORDS = new Set([
  'alla', 'alle', 'agli', 'allo', 'della', 'delle', 'dello', 'degli', 'dalla', 'dalle', 'nella', 'nelle', 'sulla', 'sulle',
  'with', 'from', 'that', 'this', 'their', 'into', 'uber', 'dans', 'pour', 'avec', 'sous',
  'concerto', 'concerti', 'concert', 'concerts', 'konzert', 'konzerte', 'musica', 'music', 'musik', 'musique',
  'festival', 'festivals',
  'settimane', 'musicali', 'classicascona', 'ascona', 'locarno', 'chiesa', 'church', 'kirche', 'eglise',
]);

/** Distinctive lowercase words (≥ 4 letters, not a number) of a title or URL slug. */
export function distinctiveTitleWords(...texts) {
  const words = new Set();
  for (const text of texts) {
    for (const word of normalizeText(String(text || '')).split(/[^a-z0-9]+/)) {
      if (word.length >= 4 && !/^\d+$/.test(word) && !NON_DISTINCTIVE_TITLE_WORDS.has(word)) words.add(word);
    }
  }
  return words;
}

function organizerSlug(event) {
  try {
    return new URL(event.url).pathname.split('/').filter(Boolean).pop() || '';
  } catch {
    return '';
  }
}

/**
 * Rule 3b. Collapse each organizer concert (classicAscona) with the tio-agenda
 * record of the same concert: same `startDate`, same comune, and at least one
 * shared distinctive word between the tio title and the organizer title or
 * URL slug. Matching is one-to-one and only on an unambiguous best score — two
 * concerts of the same evening in the same comune (Evensong and Galliano,
 * 2026-10-07, Ascona) each keep their own tio twin, and a tie merges nothing.
 * The tio record keeps its identity (it is the one already published); the
 * price goes through `pickRichestEvent`, so the organizer's structured tariff
 * replaces tio's text price, with the disagreement recorded in
 * `price.priceConflicts` (Galliano: tio 20, classicAscona from 40).
 */
export function dedupeOrganizerAgainstTio(events) {
  const sourceOf = (event) => event.sourceKey || String(event.id || '').split(':')[0];
  const comuneOf = (event) => normalizeText(event.comune || '');
  const tioByDay = new Map();
  for (const event of events) {
    if (sourceOf(event) !== 'tio-agenda' || !comuneOf(event)) continue;
    const key = `${event.startDate}|${comuneOf(event)}`;
    if (!tioByDay.has(key)) tioByDay.set(key, []);
    tioByDay.get(key).push(event);
  }
  const proposals = [];
  for (const organizer of events) {
    if (!ORGANIZER_SOURCES_COVERED_BY_TIO.has(sourceOf(organizer)) || !comuneOf(organizer)) continue;
    const words = distinctiveTitleWords(organizer.title, organizerSlug(organizer));
    const scored = (tioByDay.get(`${organizer.startDate}|${comuneOf(organizer)}`) || [])
      .map((tio) => ({ tio, score: [...distinctiveTitleWords(tio.title)].filter((word) => words.has(word)).length }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);
    if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) continue;
    proposals.push({ organizer, tio: scored[0].tio, score: scored[0].score });
  }
  // One organizer concert per tio record: the best score wins, a tie merges nothing.
  const byTio = new Map();
  for (const proposal of proposals) {
    if (!byTio.has(proposal.tio)) byTio.set(proposal.tio, []);
    byTio.get(proposal.tio).push(proposal);
  }
  const replaced = new Map();
  let mergedAway = 0;
  for (const [tio, candidates] of byTio) {
    candidates.sort((a, b) => b.score - a.score);
    if (candidates[1] && candidates[1].score === candidates[0].score) continue;
    // The tio record keeps its identity (id, title, route) whatever the
    // richness score says: it is the one already published, and swapping the
    // id would drop its page. The organizer contributes its structured price
    // (with tio's disagreeing text price recorded as a conflict).
    const merged = pickRichestEvent([tio, candidates[0].organizer]);
    replaced.set(tio, merged.id === tio.id ? merged : { ...tio, ...(merged.price ? { price: merged.price } : {}) });
    replaced.set(candidates[0].organizer, null);
    mergedAway += 1;
  }
  if (!mergedAway) return { events, mergedAway };
  const out = [];
  for (const event of events) {
    if (!replaced.has(event)) out.push(event);
    else if (replaced.get(event)) out.push(replaced.get(event));
  }
  return { events: out, mergedAway };
}

function dateCoveredBy(day, ev) {
  return typeof day === 'string' && day >= ev.startDate && day <= (ev.endDate || ev.startDate);
}

function normalizeLocationPart(value) {
  if (typeof value !== 'string') return '';
  return normalizeText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Physical-location dimensions shared by the event sources. A missing
 * dimension is unknown, not a wildcard: only dimensions present on both
 * records may establish a match, and conflicting shared dimensions reject it.
 * This keeps a same-title/same-comune event at another venue from being
 * swallowed by the superseded-source rule.
 */
function physicalLocationKey(event) {
  const venue = normalizeLocationPart(event?.venue);
  const address = event?.address && typeof event.address === 'object' ? event.address : {};
  const street = normalizeLocationPart(address.street || (typeof event?.address === 'string' ? event.address : ''));
  const postalCode = normalizeLocationPart(address.postalCode);
  const locality = normalizeLocationPart(address.locality);
  const lat = typeof event?.geo?.lat === 'number' && Number.isFinite(event.geo.lat)
    ? event.geo.lat.toFixed(6)
    : '';
  const lng = typeof event?.geo?.lng === 'number' && Number.isFinite(event.geo.lng)
    ? event.geo.lng.toFixed(6)
    : '';
  const geo = lat && lng ? `${lat},${lng}` : '';
  return { venue, street, postalCode, locality, geo };
}

function samePhysicalLocation(left, right) {
  const a = physicalLocationKey(left);
  const b = physicalLocationKey(right);
  const dimensions = ['venue', 'street', 'postalCode', 'locality', 'geo'].filter(
    (dimension) => a[dimension] && b[dimension],
  );
  return dimensions.length > 0 && dimensions.every((dimension) => a[dimension] === b[dimension]);
}

/**
 * Second pass for SUPERSEDED_EVENT_SOURCES, after `dedupeFuzzy`: the HTML
 * twin and its API replacement describe the same event with the same title in
 * the same comune and physical location, but not always with the same
 * `startDate` — geneve.ch prints «jusqu'au 25 octobre» for a running
 * exhibition, which ge-agenda dates from the crawl day, while OpenAgenda
 * dates it from its first timing. A superseded record collapses into the ONE
 * replacement record whose date range covers its start; with no location key
 * or zero/several candidates it is left alone, since an ambiguous match could
 * eat a genuine second event.
 */
export function dedupeSupersededTwins(events) {
  const replacementsByKey = new Map();
  for (const ev of events) {
    if (!Object.values(SUPERSEDED_EVENT_SOURCES).includes(eventSourceKey(ev))) continue;
    const key = `${eventSourceKey(ev)}|${normalizeText(ev.title)}|${normalizeText(ev.comune || '')}`;
    if (!replacementsByKey.has(key)) replacementsByKey.set(key, []);
    replacementsByKey.get(key).push(ev);
  }
  const absorbed = new Map();
  const dropped = new Set();
  for (const ev of events) {
    const replacementSource = SUPERSEDED_EVENT_SOURCES[eventSourceKey(ev)];
    if (!replacementSource) continue;
    const key = `${replacementSource}|${normalizeText(ev.title)}|${normalizeText(ev.comune || '')}`;
    const candidates = (replacementsByKey.get(key) || []).filter(
      (candidate) => dateCoveredBy(ev.startDate, candidate) && samePhysicalLocation(ev, candidate),
    );
    if (candidates.length !== 1) continue;
    const [replacement] = candidates;
    if (!absorbed.has(replacement)) absorbed.set(replacement, []);
    absorbed.get(replacement).push(ev);
    dropped.add(ev);
  }
  if (!dropped.size) return { events, mergedAway: 0 };
  const out = [];
  for (const ev of events) {
    if (dropped.has(ev)) continue;
    const twins = absorbed.get(ev);
    if (!twins) {
      out.push(ev);
      continue;
    }
    // Pick the OpenAgenda replacement using the normal richness/source rules,
    // but merge route history explicitly from every dropped ge-agenda twin.
    // The picker receives history-free candidates so it cannot turn a dropped
    // record's route into an implicit current-route fallback.
    const candidates = [ev, ...twins].map((candidate) => {
      if (!Array.isArray(candidate.previousRoutes)) return candidate;
      const { previousRoutes: _previousRoutes, ...withoutHistory } = candidate;
      return withoutHistory;
    });
    const replacement = pickRichestEvent(candidates);
    const previousRoutes = [ev, ...twins].flatMap((candidate) => (
      Array.isArray(candidate.previousRoutes) ? candidate.previousRoutes : []
    ));
    out.push(previousRoutes.length
      ? preserveEventHistory({ ...replacement, previousRoutes }, [])
      : replacement);
  }
  return { events: out, mergedAway: dropped.size };
}

// ── Italian frontier comuni attachment ──────────────────────────────────
/**
 * Attach `italianFrontierComuni` to every event that has `geo` but doesn't
 * already carry the field (a crawler may already have computed it — never
 * redo that work). Mutates and returns the same array for convenience.
 */
export function attachItalianFrontierComuni(events) {
  let attached = 0;
  for (const ev of events) {
    if (!ev.geo || ev.italianFrontierComuni !== undefined) continue;
    const comuni = resolveItalianFrontierComuni(ev.geo);
    if (comuni.length) {
      ev.italianFrontierComuni = comuni;
      attached += 1;
    }
  }
  return attached;
}

// ── Canton from coordinates ─────────────────────────────────────────────
/**
 * Fill an empty `canton` from `geo` with the canton whose official boundary
 * contains the point. Mutates `events` in place; returns how many events got
 * a canton. Never touches an event that already has one, and leaves `comune`
 * alone (a canton polygon says nothing about the municipality). An event that
 * stays without a canton gets '', never a missing field: that is the shape the
 * dataset promises, and one source leaving it out stopped every new source on
 * 28 December 2026. `cantonAt` is injectable for tests.
 */
export function attachCantonFromGeo(events, cantonAt = cantonAtPoint) {
  let attached = 0;
  for (const ev of events) {
    if (typeof ev.canton === 'string' && ev.canton.trim()) continue;
    ev.canton = (ev.geo && cantonAt(ev.geo)) || '';
    if (ev.canton) attached += 1;
  }
  return attached;
}

/** Town of an event without a `comune`: from its postal code, else from the place the source names. */
export function attachPlaceNames(events, postalCodes) {
  for (const event of events) {
    if (event.comune?.trim()) continue;
    const [canton, name] = postalCodes[String(event.address?.postalCode ?? '').trim()] || [];
    if (name) {
      if (!event.canton?.trim() || event.canton.trim().toUpperCase() === canton) event.placeName = name;
      continue;
    }
    const town = townNamedBySource(event, postalCodes);
    if (town) event.placeName = town;
  }
}

/**
 * Paths are injectable only so tests can assemble into a temp dir
 * (tests/events-private-source-exclusions.test.ts); the CLI uses the defaults.
 */
export function assemble({
  sliceDir = EVENTS_SLICE_DIR,
  datasetPath = EVENTS_DATASET_PATH,
  rewriteCachePath = path.join(path.dirname(datasetPath), 'events-description-rewrites.json'),
  recoveryArchivePath = path.join(path.dirname(datasetPath), 'events-recovery-archive.json'),
} = {}) {
  // One clock for the whole run: the public window is later checked against the
  // day of `generatedAt`, so a run that crosses midnight must not split them.
  const generatedAt = new Date().toISOString();
  const todayIso = generatedAt.slice(0, 10);
  const editorialOverrides = loadEditorialOverrides(path.join(path.dirname(datasetPath), 'event-editorial-overrides.json'));
  const priorDataset = loadEventsDataset(datasetPath);
  const recovery = existsSync(recoveryArchivePath) ? JSON.parse(readFileSync(recoveryArchivePath, 'utf8')) : { events: [] };
  if (!Array.isArray(recovery.events)) throw new Error('Invalid event recovery archive: expected events array');
  const priorEvents = retainPublishedPastEvents(
    priorDataset.events.map(sanitizeEventForPublication),
    recovery.events.map(withKnownStartTime),
  );
  const priorById = new Map(priorEvents.map((event) => [event.id, event]));
  const priorRoutes = publishedEventRoutes(priorEvents, priorDataset.generatedAt?.slice(0, 10));
  const slices = readSlices(sliceDir);
  const rewriteCache = loadEventDescriptionRewriteCache(rewriteCachePath);
  const byId = new Map();
  let invalidRecords = 0;
  let privateRecords = 0;

  for (const slice of slices) {
    const sliceTs = Date.parse(slice.assembledAt || '') || 0;
    for (const rawEvent of slice.events) {
      if (!rawEvent || !rawEvent.id || !rawEvent.startDate || !rawEvent.title) continue;
      const ev = applyEditorialOverride(
        sanitizeEventForPublication(stripUnauthorizedEventImage(withKnownStartTime(rawEvent))),
        editorialOverrides,
      );
      // Eventfrog & co. (scripts/lib/private-event-sources.mjs): a record of a
      // private source must never reach data/events.json or its public copy,
      // which the corpus republishes as an open API (AGB §17(3)).
      if (isPrivateEventRecord(ev)) {
        privateRecords += 1;
        continue;
      }
      const dateIssues = eventDateIssues(ev);
      if (dateIssues.length > 0) {
        invalidRecords += 1;
        console.warn(`[assemble-events] skipping ${ev.id}: ${dateIssues.join(', ')}`);
        continue;
      }
      const prev = byId.get(ev.id);
      if (!prev || sliceTs >= (prev.__ts || 0)) {
        const merged = prev ? preserveEventHistory(ev, [prev]) : ev;
        byId.set(ev.id, { ...merged, __ts: sliceTs });
      }
    }
  }

  const merged = [...byId.values()].map(({ __ts, ...ev }) => ev);
  const fuzzy = dedupeFuzzy(retainPublishedPastEvents(merged, priorEvents), {
    descriptionRewriteCache: rewriteCache,
  });
  const twins = dedupeSupersededTwins(fuzzy.events);
  const organizer = dedupeOrganizerAgainstTio(twins.events);
  const deduped = organizer.events;
  const mergedAway = fuzzy.mergedAway + twins.mergedAway + organizer.mergedAway;
  const cantonlessBefore = deduped.filter((event) => !(typeof event.canton === 'string' && event.canton.trim())).length;
  const cantonFromGeo = attachCantonFromGeo(deduped);
  const postalPath = path.join(path.dirname(EVENTS_DATASET_PATH), 'swiss-postal-code-index.json');
  if (existsSync(postalPath)) attachPlaceNames(deduped, JSON.parse(readFileSync(postalPath, 'utf-8')).postalCodes);
  const frontierAttached = attachItalianFrontierComuni(deduped);
  const withLibraryImages = assignGeneratedEventImages(deduped);
  const currentRoutes = publishedEventRoutes(withLibraryImages, todayIso);
  const withHistory = withLibraryImages.map((event) => {
    const prior = priorById.get(event.id);
    const priorRoute = priorRoutes.get(event.id);
    if (!prior || !priorRoute) return event;
    return preserveEventHistory(event, [{
      ...prior,
      __historySlug: priorRoute.slug,
      __historyCanton: priorRoute.canton,
      __historyComune: priorRoute.comune,
    }], currentRoutes.get(event.id));
  });

  // Apply once more after the rewrite cache: a reviewed artist correction is
  // authoritative for public copy and must not be replaced by an older AI
  // rewrite whose source hash still matches the crawled record.
  const eventsWithRewrites = withHistory
    .map((event) => applyDescriptionRewrite(withCurrentSchedule(event, todayIso), rewriteCache))
    .map((event) => {
      const clean = (event.endDate || event.startDate) >= todayIso
        ? withCleanOrganizer(withoutUnsupportedPerformers(withoutFalseEventPerformers(event, EVENT_SOURCES[event.sourceKey])))
        : event;
      return applyEditorialOverride(clean, editorialOverrides);
    });
  const rewrittenDescriptions = eventsWithRewrites.filter((event) => event.description).length;
  const events = stampContentChanges(eventsWithRewrites, priorDataset.events).sort(
    (a, b) =>
      (a.startDate || '').localeCompare(b.startDate || '') ||
      (a.title || '').localeCompare(b.title || ''),
  );

  const out = {
    schemaVersion: 1,
    generatedAt,
    totalEvents: events.length,
    events,
  };
  // Second line of defense: the prior dataset is read back above, so a record
  // that leaked into it once must not be carried forward either.
  assertNoPrivateEvents(events, 'data/events.json and public/data/events.json');
  if (privateRecords > 0) console.warn(`[assemble-events] dropped ${privateRecords} private-source record(s) found in public slices`);

  // The corpus reads only this public, monolithic projection over HTTP. Keep its
  // schemaVersion/events contract, while the site keeps the full history in
  // ordered internal parts. The two files intentionally have different event
  // populations after the split.
  const publicPath = path.join(path.dirname(datasetPath), '..', 'public', 'data', 'events.json');
  const publicJson = serializeEventsDataset(createPublicEventsDataset(out, todayIso));
  // Checked before anything is written: a refused run leaves both copies as they were.
  assertEventDataGitSize(publicJson, 'public/data/events.json');
  writeEventsDatasetParts(datasetPath, out, { todayIso });
  mkdirSync(path.dirname(publicPath), { recursive: true });
  writeFileSync(publicPath, publicJson, 'utf-8');

  return {
    events,
    slices: slices.length,
    mergedAway,
    frontierAttached,
    invalidRecords,
    privateRecords,
    rewrittenDescriptions,
    pendingDescriptions: events.length - rewrittenDescriptions,
    publicPath,
    cantonless: { before: cantonlessBefore, fromGeo: cantonFromGeo },
  };
}

function printStats(events, mergedAway, frontierAttached, cantonless, rewrittenDescriptions = events.filter((event) => event.description).length) {
  const byComune = new Map();
  const byCategory = new Map();
  let withComune = 0;
  for (const e of events) {
    if (e.comune) {
      withComune += 1;
      byComune.set(e.comune, (byComune.get(e.comune) || 0) + 1);
    }
    if (e.category) byCategory.set(e.category, (byCategory.get(e.category) || 0) + 1);
  }
  const topComuni = [...byComune.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log(`\n── events stats ──`);
  console.log(`total: ${events.length} | with comune: ${withComune} | comuni: ${byComune.size}`);
  console.log(`descriptions: ${rewrittenDescriptions} rewritten | ${events.length - rewrittenDescriptions} factual-only pending`);
  console.log(`top comuni: ${topComuni.map(([c, n]) => `${c}(${n})`).join(', ')}`);
  console.log(`categories: ${[...byCategory.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}(${n})`).join(', ')}`);
  console.log(`cross-source fuzzy dedup: merged away ${mergedAway} duplicate(s)`);
  console.log(`italian frontier comuni attached: ${frontierAttached} event(s)`);
  console.log(`canton from coordinates: ${cantonless.fromGeo} of ${cantonless.before} canton-less event(s) attributed — ${cantonless.before - cantonless.fromGeo} still without canton`);
  const count = (test) => events.filter(test).length;
  console.log(`schedule facts: ${count((e) => e.endTime)} with an end hour | ${count((e) => e.everyDay)} on every day | ${count((e) => e.occurrenceDates)} with listed days | ${count((e) => e.ticketUrl)} with a ticket link`);
  const priceFields = new Map();
  let reliablePrices = 0;
  let priceConflicts = 0;
  for (const e of events) {
    if (!e.price || (e.price.amount == null && e.price.isFree !== true)) continue;
    const key = `${e.price.priceSource || 'unsourced'}/${e.price.priceField || 'unknown'}`;
    priceFields.set(key, (priceFields.get(key) || 0) + 1);
    if (hasConfidentPrice(e.price)) reliablePrices += 1;
    if (Array.isArray(e.price.priceConflicts) && e.price.priceConflicts.length) priceConflicts += 1;
  }
  console.log(`prices: ${reliablePrices} reliable (structured source field) | conflicts recorded: ${priceConflicts}`);
  console.log(`price provenance: ${[...priceFields.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}(${n})`).join(', ')}`);
}

// Guard the CLI entry point so importing this module for its exported pure
// functions (dedupeFuzzy / pickRichestEvent / eventRichnessScore /
// attachItalianFrontierComuni / attachCantonFromGeo — see
// tests/assemble-events-dedup.test.ts)
// never runs assemble() as an import side effect and overwrites the tracked
// data/events.json.
const isMainModule = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (isMainModule) {
  const { events, slices, mergedAway, frontierAttached, invalidRecords, cantonless, rewrittenDescriptions } = assemble();
  console.log(`[assemble-events] merged ${slices} slice(s) → ${events.length} retained events (${mergedAway} cross-source dup(s) collapsed; ${invalidRecords} invalid date record(s) skipped) → ${path.relative(process.cwd(), EVENTS_DATASET_PATH)}`);
  if (process.argv.includes('--stats')) printStats(events, mergedAway, frontierAttached, cantonless, rewrittenDescriptions);
}
