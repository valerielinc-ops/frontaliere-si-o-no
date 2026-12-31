/**
 * Event URL retention helpers.
 *
 * This module is site-only: the corpus has an adapted, inert copy of
 * events-utils.mjs and does not run the crawler/build pipeline. Keeping the
 * archive metadata here avoids changing that adapted mirror for a behavior
 * that belongs to the site's published event routes.
 */

import {
  isoDay,
  slugifyEvent,
  reserveLadderShape,
  disambiguateEventSlug,
  resolveCantonUrlKey,
  upcomingEvents,
  OTHER_EVENTS_COMUNE_KEY,
  UNRESOLVED_CANTON_KEY,
} from './events-utils.mjs';
import { firstDaysBetween } from './event-occurrences.mjs';

const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_TIME_PATTERN = /^(?:[0-9]|[01]\d|2[0-3]):[0-5]\d$/u;
const DAY_MS = 86400000;

function isValidIsoDay(value) {
  if (typeof value !== 'string' || !ISO_DAY_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isMultiDayOrRecurring(event) {
  if (event?.recurring === true) return true;
  return isValidIsoDay(event?.startDate)
    && isValidIsoDay(event?.endDate)
    && event.endDate > event.startDate;
}

function isTioScheduleEvent(event) {
  return event?.sourceKey === 'tio-agenda'
    || (typeof event?.id === 'string' && event.id.startsWith('tio-agenda:'));
}

/**
 * Keep an event's earlier start only when both rows describe the same
 * continuous multi-day or recurring event. Tio's schedule rows already carry
 * the authoritative day from the calendar box, so their date resolution stays
 * with the Tio crawler.
 */
export function keepStableStart(previous, incoming) {
  if (!previous || !incoming || typeof previous !== 'object' || typeof incoming !== 'object') {
    return incoming;
  }
  if (
    typeof previous.id !== 'string'
    || !previous.id.trim()
    || previous.id !== incoming.id
    || isTioScheduleEvent(incoming)
  ) return incoming;

  const oldStart = previous.startDate;
  const newStart = incoming.startDate;
  if (!isValidIsoDay(oldStart) || !isValidIsoDay(newStart) || oldStart >= newStart) return incoming;

  const oldEnd = previous.endDate || oldStart;
  if (!isValidIsoDay(oldEnd) || oldEnd < oldStart) return incoming;
  if (incoming.endDate && (!isValidIsoDay(incoming.endDate) || incoming.endDate < newStart)) return incoming;
  if (!isMultiDayOrRecurring(previous) && !isMultiDayOrRecurring(incoming)) return incoming;

  const newStartMs = Date.parse(`${newStart}T00:00:00.000Z`);
  const oldEndMs = Date.parse(`${oldEnd}T00:00:00.000Z`);
  if (newStartMs > oldEndMs + DAY_MS) return incoming;

  const stable = { ...incoming, startDate: oldStart };
  delete stable.startTime;
  if (typeof previous.startTime === 'string' && ISO_TIME_PATTERN.test(previous.startTime)) {
    stable.startTime = previous.startTime;
  }
  // The end hour belongs to the start hour it was read with.
  if (stable.startTime !== incoming.startTime) delete stable.endTime;
  // A page lists the days to come: "every day" reaches back to the older start
  // only when an earlier reading had already found every day up to this one.
  if (incoming.everyDay && !previous.everyDay) {
    delete stable.everyDay;
    stable.occurrenceDates = firstDaysBetween(newStart, incoming.endDate);
  }
  return stable;
}

function routeBucketForEvent(event) {
  const rawCanton = typeof event?.canton === 'string' ? event.canton.trim() : '';
  const rawComune = typeof event?.comune === 'string' ? event.comune.trim() : '';
  return {
    canton: rawCanton ? resolveCantonUrlKey(rawCanton) : UNRESOLVED_CANTON_KEY,
    comune: rawComune || OTHER_EVENTS_COMUNE_KEY,
  };
}

/** The resolved route currently derived for an event. */
export function eventRouteForHistory(event, overrides = {}) {
  const slug = overrides.slug || event?.__historySlug || slugifyEvent(event);
  if (!slug) return null;
  const bucket = routeBucketForEvent(event);
  return {
    canton: overrides.canton || event?.__historyCanton || bucket.canton,
    comune: overrides.comune || event?.__historyComune || bucket.comune,
    slug,
  };
}

function normalizeEventHistoryRoute(route, fallbackRoute) {
  if (!route || typeof route !== 'object') return null;
  const slug = typeof route.slug === 'string' ? route.slug.trim() : '';
  if (!slug) return null;
  return {
    canton: resolveCantonUrlKey(
      typeof route.canton === 'string' && route.canton.trim()
        ? route.canton.trim()
        : fallbackRoute?.canton || UNRESOLVED_CANTON_KEY,
    ),
    comune:
      typeof route.comune === 'string' && route.comune.trim()
        ? route.comune.trim()
        : fallbackRoute?.comune || OTHER_EVENTS_COMUNE_KEY,
    slug,
  };
}

function eventHistoryRouteKey(route) {
  return `${route?.canton || ''}|${route?.comune || ''}|${route?.slug || ''}`;
}

function sameEventHistoryRoute(first, second) {
  return Boolean(first?.slug && second?.slug)
    && eventHistoryRouteKey(first) === eventHistoryRouteKey(second);
}

/** Carry route history from older records into a newer event record. */
export function preserveEventHistory(event, priorEvents = [], currentRouteOverride = null) {
  const current = eventRouteForHistory(event, currentRouteOverride || {});
  const candidates = [];
  const priorFallbacks = priorEvents.map((record) => eventRouteForHistory(record));
  for (let index = 0; index < priorEvents.length; index += 1) {
    const record = priorEvents[index];
    const fallback = priorFallbacks[index];
    candidates.push(fallback);
    for (const route of Array.isArray(record?.previousRoutes) ? record.previousRoutes : []) {
      candidates.push(normalizeEventHistoryRoute(route, fallback));
    }
  }
  const incomingFallback = priorFallbacks[0] || current;
  for (const route of Array.isArray(event?.previousRoutes) ? event.previousRoutes : []) {
    candidates.push(normalizeEventHistoryRoute(route, incomingFallback));
  }
  const seen = new Set();
  const previousRoutes = [];
  for (const candidate of candidates) {
    const route = candidate?.slug ? candidate : normalizeEventHistoryRoute(candidate, incomingFallback);
    if (!route) continue;
    if (current && eventHistoryRouteKey(route) === eventHistoryRouteKey(current)) continue;
    const key = eventHistoryRouteKey(route);
    if (seen.has(key)) continue;
    seen.add(key);
    previousRoutes.push(route);
  }
  if (previousRoutes.length === 0) {
    if (!Array.isArray(event?.previousRoutes) || event.previousRoutes.length === 0) return event;
    const clean = { ...event };
    delete clean.previousRoutes;
    return clean;
  }
  return { ...event, previousRoutes };
}

/**
 * Merge a fresh crawl record without losing the old URL(s) for its id.
 * `publishedRoute` is the slug actually assigned by the previous build when
 * the record was one of several same-title/date siblings.
 */
export function mergeEventHistory(existing, incoming, publishedRoute = null, currentPublishedRoute = null) {
  const prior = existing && publishedRoute
    ? {
        ...existing,
        __historySlug: publishedRoute.slug,
        __historyCanton: publishedRoute.canton,
        __historyComune: publishedRoute.comune,
      }
    : existing;
  const sameLogicalRoute = existing
    && sameEventHistoryRoute(eventRouteForHistory(existing), eventRouteForHistory(incoming));
  return preserveEventHistory(
    incoming,
    prior ? [prior] : [],
    currentPublishedRoute || (sameLogicalRoute ? publishedRoute : null),
  );
}

/**
 * Match the build plugin's collision-resolved slug assignment in data code.
 * @param {Iterable<string>} [reservedBaseSlugs]
 * @returns {Map<string, string>}
 */
export function assignEventSlugsForHistory(list, reservedBaseSlugs = new Set()) {
  const used = new Set([...reservedBaseSlugs].map((slug) => reserveLadderShape(slug, 'evento')));
  const slugFor = new Map();
  for (const event of list) {
    const base = slugifyEvent(event);
    let slug = base;
    let n = 2;
    while (used.has(slug)) slug = disambiguateEventSlug(base, n++);
    used.add(slug);
    slugFor.set(event.id, slug);
  }
  return slugFor;
}

function routeGroups(events) {
  const groups = new Map();
  for (const event of events) {
    const route = eventRouteForHistory(event);
    const key = `${route.canton}|${route.comune}`;
    const group = groups.get(key) || { canton: route.canton, comune: route.comune, events: [] };
    group.events.push(event);
    groups.set(key, group);
  }
  return groups;
}

/** Derive the route slug that the last static build assigned to each event. */
export function publishedEventRoutes(events, todayIso) {
  const liveRoutes = new Map();
  const routes = new Map();
  for (const group of routeGroups(upcomingEvents(events, todayIso)).values()) {
    const assigned = assignEventSlugsForHistory(group.events);
    const reserved = new Set();
    for (const event of group.events) {
      const route = eventRouteForHistory(event, {
        canton: group.canton,
        comune: group.comune,
        slug: assigned.get(event.id),
      });
      routes.set(event.id, route);
      reserved.add(route.slug);
    }
    liveRoutes.set(`${group.canton}|${group.comune}`, reserved);
  }
  for (const group of routeGroups(allEndedEvents(events, todayIso)).values()) {
    const assigned = assignEventSlugsForHistory(
      group.events,
      liveRoutes.get(`${group.canton}|${group.comune}`) || new Set(),
    );
    for (const event of group.events) {
      routes.set(
        event.id,
        eventRouteForHistory(event, {
          canton: group.canton,
          comune: group.comune,
          slug: assigned.get(event.id),
        }),
      );
    }
  }
  return routes;
}

/**
 * All events whose last relevant date is before today, sorted like the
 * short-grace helper. The page builder uses this permanent archive pass so a
 * historical detail URL never becomes a 404 merely because it aged out of a
 * bridge window. The page builder keeps these routes as indexable historical
 * archive pages so direct links do not lose their search visibility.
 */
export function allEndedEvents(events, todayIso) {
  const today = todayIso || isoDay(new Date());
  return [...events]
    .filter((e) => {
      if (!e || typeof e.startDate !== 'string') return false;
      const end = e.endDate || e.startDate;
      return end < today;
    })
    .sort(
      (a, b) =>
        (b.endDate || b.startDate || '').localeCompare(a.endDate || a.startDate || '') ||
        (a.title || '').localeCompare(b.title || '') ||
        (a.id || '').localeCompare(b.id || ''),
    );
}
