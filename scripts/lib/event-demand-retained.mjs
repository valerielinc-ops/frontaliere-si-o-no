/**
 * Hysteresis of the P1 demand gate for upcoming event details.
 *
 * The gate (`eventDetailDemandGate`, build-plugins/eventsSeoPagesPlugin.ts)
 * keeps an upcoming event outside TI/GR/VS indexable only while one of its four
 * language URLs has a Search Console impression in the 90-day window. That
 * window moves with the daily evidence refresh, so an event Google already
 * indexed (and that is listed in sitemap-eventi.xml) flips to noindex,follow
 * the day its last impression ages out (#21708: 8 events at once). A page
 * Google already indexed must not leave the index for that reason alone.
 *
 * This module is the persistent memory of "already indexed" events:
 * `data/event-demand-retained.json`, a committed, ACCUMULATED file (the build
 * never writes it). `{ version: 1, entries: { "<detail path>": "<YYYY-MM-DD last seen>" } }`.
 * An entry means: this URL had >= 1 impression, or was listed in
 * sitemap-eventi.xml, on that day.
 *
 * Accumulation (scripts/accumulate-event-demand-retained.mjs, run by the same
 * workflow that refreshes data/evidence-index.json):
 *   - every event-detail path with an impression in the fresh evidence, and every
 *     event-detail URL of the live upcoming-event sitemap family, is added, or its day refreshed
 *     to today when the stored one is at least a week old;
 *   - nothing is ever removed because the impressions stopped;
 *   - an entry is pruned only when it is idle AND past: not seen for more than
 *     EVENT_DEMAND_RETAINED_PRUNE_DAYS, and its slug date (the event START date)
 *     is also older than that. An upcoming event that stays indexable is listed in
 *     the live sitemap every day, so its entry is refreshed daily and never ages.
 *     A future slug date is never pruned. With no live sitemap (fetch failed or
 *     implausibly small) nothing is pruned at all.
 */
import fs from 'node:fs';
import { writeJsonAtomic } from './atomic-write-json.mjs';

export const EVENT_DEMAND_RETAINED_FILE = 'data/event-demand-retained.json';
export const EVENT_DEMAND_RETAINED_VERSION = 1;
/**
 * Days after which an idle, past entry is dropped. 60: the demand window is 90
 * days and a past event is exempt from the gate anyway (permanent archive), so
 * an entry only matters while the event can still be upcoming. Event start dates
 * (the slug date) precede the end date of long-running exhibitions and festivals
 * by weeks, so a shorter margin could drop an entry whose event is still running;
 * requiring the entry to be idle too (not in the live sitemap, no impression)
 * for the same 60 days makes that harmless. 60 days is also longer than any
 * publish outage seen (the sitemap baseline simply stays as it was).
 */
export const EVENT_DEMAND_RETAINED_PRUNE_DAYS = 60;
/**
 * An existing entry's day is rewritten only when it is at least this old: the
 * file is committed daily, and a weekly granularity keeps the refresh PR diff
 * to the new and the stale entries (the prune window is 60 days, so a week of
 * slack changes nothing).
 */
export const EVENT_DEMAND_RETAINED_REFRESH_DAYS = 7;
/** An impressed path whose slug date is older than this is not worth remembering. */
export const EVENT_DEMAND_RETAINED_MAX_PAST_DAYS = 400;
/** A live upcoming-event sitemap family with fewer detail URLs than this is treated as unusable (no pruning). */
export const EVENT_DEMAND_RETAINED_MIN_LIVE_DETAILS = 500;

const DETAIL_RE = /^\/(?:eventi|en\/events|de\/veranstaltungen|fr\/evenements)\/[^/]+\/[^/]+\/[^/]+-(\d{4}-\d{2}-\d{2})(?:-\d+)?\/?$/u;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 86_400_000;

/** Normalise to the build's path shape: leading and trailing slash, no origin, no query. */
export function normalizeEventPath(value) {
  let p = String(value ?? '').trim();
  if (/^https?:\/\//iu.test(p)) {
    try { p = new URL(p).pathname; } catch { return ''; }
  }
  p = p.split(/[?#]/u)[0];
  if (!p.startsWith('/')) p = `/${p}`;
  if (!p.endsWith('/')) p = `${p}/`;
  return p;
}

/** The slug date (the event START date) of an event DETAIL path, or null for anything else (hubs, other sections). */
export function eventDetailSlugDate(value) {
  const match = DETAIL_RE.exec(normalizeEventPath(value));
  return match ? match[1] : null;
}

export function isEventDetailPath(value) {
  return eventDetailSlugDate(value) !== null;
}

function dayNumber(day) {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
}

/**
 * Reads the file, FAIL-CLOSED. An ABSENT file is the empty set (before the seed,
 * or when the gate is dormant nothing reads it). A file that is PRESENT but
 * unreadable, not valid JSON, of another version or with a malformed entry
 * throws: reading it as "empty" would silently de-index every retained upcoming
 * event, so the build must fail loudly instead.
 */
export function readEventDemandRetained(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw new Error(`${file} exists but cannot be read (${error.message}); refusing to treat it as an empty set`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${file} is not valid JSON (${error.message}); refusing to treat it as an empty set`);
  }
  if (parsed?.version !== EVENT_DEMAND_RETAINED_VERSION || !parsed.entries
    || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
    throw new Error(`${file} does not have the expected shape (version ${EVENT_DEMAND_RETAINED_VERSION} with an entries object)`);
  }
  const entries = {};
  for (const [key, seen] of Object.entries(parsed.entries)) {
    const path = normalizeEventPath(key);
    if (!isEventDetailPath(path) || !DAY_RE.test(String(seen))) {
      throw new Error(`${file} has a malformed entry ${JSON.stringify(key)}: ${JSON.stringify(seen)}`);
    }
    entries[path] = String(seen);
  }
  return entries;
}

/** The document that is written: sorted keys, so the committed diff stays stable. */
export function eventDemandRetainedDocument(entries) {
  return {
    version: EVENT_DEMAND_RETAINED_VERSION,
    entries: Object.fromEntries(Object.keys(entries).sort().map((key) => [key, entries[key]])),
  };
}

/**
 * The ONLY writer of the file, shared by the accumulation and the seed. Atomic
 * (temp file next to the target, then rename: scripts/lib/atomic-write-json.mjs),
 * so an error or a kill mid-write leaves the previous bytes untouched.
 * `beforeReplace` runs after the temp file is complete and before the rename (tests).
 */
export function writeEventDemandRetained(file, entries, { beforeReplace = null } = {}) {
  writeJsonAtomic(file, eventDemandRetainedDocument(entries), { beforeReplace });
}

/**
 * Pure accumulation step. `entries` is the current file content (path -> day).
 * `impressedPaths` are the evidence `gsc.pages` keys with >= 1 impression;
 * `livePaths` are the URLs/paths of the live upcoming-event sitemap family, or `null` when
 * they could not be read (then nothing is pruned). Returns a new object.
 */
export function accumulateEventDemandRetained({
  entries,
  impressedPaths = [],
  livePaths = null,
  today,
  pruneDays = EVENT_DEMAND_RETAINED_PRUNE_DAYS,
  maxPastDays = EVENT_DEMAND_RETAINED_MAX_PAST_DAYS,
}) {
  if (!DAY_RE.test(String(today))) throw new Error(`today must be YYYY-MM-DD, got ${today}`);
  const todayNumber = dayNumber(today);
  const next = { ...entries };
  const stats = { added: 0, refreshed: 0, pruned: 0, liveDetails: 0, impressedDetails: 0 };
  const touch = (path) => {
    if (path in next) {
      if (todayNumber - dayNumber(next[path]) < EVENT_DEMAND_RETAINED_REFRESH_DAYS) return;
      stats.refreshed += 1;
    } else {
      stats.added += 1;
    }
    next[path] = today;
  };
  for (const raw of impressedPaths) {
    const path = normalizeEventPath(raw);
    const slugDate = eventDetailSlugDate(path);
    if (!slugDate) continue;
    if (todayNumber - dayNumber(slugDate) > maxPastDays) continue;
    stats.impressedDetails += 1;
    touch(path);
  }
  let liveUsable = false;
  if (livePaths) {
    for (const raw of livePaths) {
      const path = normalizeEventPath(raw);
      if (!eventDetailSlugDate(path)) continue;
      stats.liveDetails += 1;
      touch(path);
    }
    liveUsable = stats.liveDetails >= EVENT_DEMAND_RETAINED_MIN_LIVE_DETAILS;
  }
  if (liveUsable) {
    for (const [path, seen] of Object.entries(next)) {
      const slugDate = eventDetailSlugDate(path);
      // A future (or recent) slug date is never pruned; neither is an entry seen recently.
      if (slugDate && todayNumber - dayNumber(slugDate) > pruneDays && todayNumber - dayNumber(seen) > pruneDays) {
        delete next[path];
        stats.pruned += 1;
      }
    }
  }
  return { entries: next, stats };
}

/** `<loc>` values of a sitemap document (an upcoming-event sitemap URL set). */
export function sitemapLocs(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gu)].map((match) => match[1]);
}

/**
 * The gate itself. `demand` is a GscDemandEvidence (`active`, `hasImpressions`),
 * `retained` the set of paths of the file above, `pathsFor` maps a detail to its
 * four language paths. Dormant demand evidence keeps every detail indexable
 * (unchanged); past details and exempt cantons are indexable as before; an
 * upcoming detail outside the exempt cantons is indexable when ANY of its four
 * URLs has an impression in the window OR is in the retained set.
 */
export function makeEventDemandGate({ demand, retained, exemptCantons, pathsFor }) {
  if (!demand.active) return () => true;
  return (entry, isPast) => {
    if (isPast || exemptCantons.has(String(entry.canton).toUpperCase())) return true;
    const paths = pathsFor(entry);
    return demand.hasImpressions(paths) || paths.some((p) => retained.has(normalizeEventPath(p)));
  };
}
