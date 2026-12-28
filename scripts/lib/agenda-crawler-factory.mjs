#!/usr/bin/env node
/**
 * scripts/lib/agenda-crawler-factory.mjs
 *
 * Reusable quota-free "agenda" crawler factory (issue #3644, F2 of #3125).
 *
 * Generalizes the fetch-loop → parse → merge-by-id → DOM-drift-guard →
 * mirror-images → write-slice orchestration that scripts/crawl-tio-agenda.mjs's
 * own `main()` pioneered, so a new source-canton pilot doesn't hand-roll it
 * again — same relationship as `createWorkdaySwissParser` has to the job
 * crawlers (scripts/lib/workday-swiss-job-parser-common.mjs): validates
 * required config, returns a small object of functions; every source-specific
 * detail (URL shape, card selectors, comune resolution, date-text parsing)
 * lives in the caller-supplied `baseUrl`/`parseDayHtml`, not here.
 *
 * `crawl-tio-agenda.mjs` itself is NOT refactored onto this factory — it has
 * extra per-event enrichment (geocoding, title translation). Re-plumbing a
 * crawler that commits straight to `main`
 * daily is a bigger, separate risk than this issue's stated scope (one pilot
 * canton). New agenda sources should use this factory; nothing here
 * duplicates it (there was no factory before this file).
 *
 * Contract per iteration `i` (0-based, opaque — interpreted by the caller):
 *   - tio.ch is DAY-indexed: `i` is a day offset from today.
 *   - Ville de Genève's `/agenda` listing is PAGE-indexed (`?page=N`,
 *     chronologically ascending, no date in the URL) — `i` is a page number.
 *   Either way, `baseUrl(i)` returns the URL to fetch for that iteration and
 *   `parseDayHtml(html, i)` returns the events found on it.
 *
 * Required per-event fields from `parseDayHtml` (assembler's own gate — see
 * assemble-events-dataset.mjs `assemble()`): `id` (MUST come from
 * `eventStableId(sourceKey, rawId)` so identity is stable run-to-run),
 * `title`, `startDate`.
 *
 * Recurrence across iterations: an id seen again on a later iteration has its
 * `endDate` extended forward (mirrors tio-agenda's own within-run merge) —
 * only matters for sources whose `parseDayHtml` can re-emit the same id with
 * a later `startDate` (day-indexed sources); a no-op for page-indexed sources
 * where each event appears on exactly one page.
 *
 * DOM-drift guard (issue #3644): if at least one page fetched OK (HTTP 200)
 * but the WHOLE run parsed 0 events, `process.exitCode = 1` so
 * crawl-events.yml opens a failure issue instead of letting the dataset go
 * silently stale — mirrors crawl-tio-agenda.mjs's own guard exactly. If every
 * fetch failed instead (network/WAF), that's treated as transient: soft-exit
 * 0 by default, no slice write, existing slice on disk is left untouched.
 * Sources may opt into a consecutive failed-page limit and report a total
 * outage at their entry point.
 *
 * Termination for page-indexed sources (no fixed day horizon): two optional,
 * off-by-default knobs so day-indexed sources (there are none on this
 * factory yet, but the default must stay safe) are unaffected —
 *   - `horizonDays`: stop paging once an iteration's furthest-seen
 *     `startDate` reaches `today + horizonDays` (assumes ascending
 *     chronological order, true for Genève's listing — verified live).
 *   - `stopOnEmptyPage`: once at least one event has been collected, stop
 *     after 2 consecutive iterations that parsed 0 events (real end of a
 *     paginated listing returns HTTP 200 with 0 cards, verified live at
 *     `?page=999`) — NOT applied before any event has been seen, so a
 *     source with genuine event-free gaps early in its horizon doesn't
 *     terminate early.
 *   `iterations` remains a hard safety ceiling in all cases.
 *
 * Image policy: every event's `imageUrl` is passed through the shared
 * `mirrorEventImage` gate before the slice is written. Only an explicitly
 * allowlisted open-licence source can be mirrored; all other source images
 * become absent rather than remaining as raw URLs.
 */
import path from 'node:path';
import { EVENT_SOURCES, EVENTS_SLICE_DIR, mirrorEventImage, isEventImageSourceAllowed } from './events-utils.mjs';
import { fillEventPeopleDefaults } from './event-metadata.mjs';
import { mergeEventsIntoSlice } from './crawl-checkpoint.mjs';
import { fetchWithRetry, RETRYABLE_STATUS } from './transient-fetch.mjs';

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch)';
const DEFAULT_FETCH_TIMEOUT_MS = 20000;
const DEFAULT_FETCH_RETRIES = 1;
const DEFAULT_FETCH_RETRY_BASE_MS = 1000;
const DEFAULT_POLITE_DELAY_MS = 600;
const DEFAULT_IMAGE_MIRROR_DELAY_MS = 150;
const DEFAULT_ITERATIONS = 21;
const CONSECUTIVE_EMPTY_LIMIT = 2;

class AgendaAccessBlockedError extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @typedef {object} AgendaCrawlerConfig
 * @property {string} sourceKey - must have a matching `EVENT_SOURCES` entry.
 * @property {(i: number) => string} baseUrl
 * @property {(html: string, i: number) => Array<object> | Promise<Array<object>>} parseDayHtml
 * @property {(event: object, fetchHtml: Function) => Promise<object>} [enrichEvent] - source detail metadata, before mirroring/writing.
 * @property {number} [iterations] - default loop count / hard safety ceiling.
 * @property {number} [horizonDays] - stop once furthest-seen startDate reaches today+N.
 * @property {boolean} [stopOnEmptyPage] - stop after 2 consecutive empty-but-ok pages (once >=1 event seen).
 * @property {number} [maxConsecutiveFailures] - abort pagination after this many failed pages in a row.
 * @property {boolean} [stopOnAccessBlocked] - abort all collection immediately on HTTP 403 or 429.
 * @property {string} [userAgent]
 * @property {number} [fetchTimeoutMs]
 * @property {number} [fetchRetries] - max transient retries per URL.
 * @property {number} [fetchRetryBaseMs] - base delay for transient retries.
 * @property {number} [politeDelayMs]
 * @property {number} [imageMirrorDelayMs]
 * @property {boolean} [mirrorImages] - default true (no-hotlink policy).
 * @property {string} [detailFailureStrategy] - explicit source-backed fallback
 *   strategy for a source whose listing remains publishable when detail
 *   enrichment fails; default is the shared reuse-or-reject policy.
 * @property {typeof fetch} [fetchImpl] - injectable for tests.
 * @property {string} [sliceDir] - where the per-source slice is merged;
 *   default EVENTS_SLICE_DIR (data/events/by-source). Tests pass a tmpdir so
 *   they never create files inside the checkout.
 */

/** @param {AgendaCrawlerConfig} config */
export function createAgendaCrawler(config) {
  const {
    sourceKey,
    baseUrl,
    parseDayHtml,
    enrichEvent,
    iterations: defaultIterations = DEFAULT_ITERATIONS,
    horizonDays,
    stopOnEmptyPage = false,
    maxConsecutiveFailures = Infinity,
    stopOnAccessBlocked = false,
    userAgent = DEFAULT_USER_AGENT,
    fetchTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
    fetchRetries = DEFAULT_FETCH_RETRIES,
    fetchRetryBaseMs = DEFAULT_FETCH_RETRY_BASE_MS,
    politeDelayMs = DEFAULT_POLITE_DELAY_MS,
    imageMirrorDelayMs = DEFAULT_IMAGE_MIRROR_DELAY_MS,
    mirrorImages = true,
    detailFailureStrategy = 'reuse-or-reject',
    fetchImpl = fetch,
    sliceDir = EVENTS_SLICE_DIR,
  } = config || {};

  if (!sourceKey || typeof sourceKey !== 'string') {
    throw new Error('createAgendaCrawler: sourceKey (string) is required');
  }
  if (typeof baseUrl !== 'function') {
    throw new Error('createAgendaCrawler: baseUrl(i) function is required');
  }
  if (typeof parseDayHtml !== 'function') {
    throw new Error('createAgendaCrawler: parseDayHtml(html, i) function is required');
  }
  const source = EVENT_SOURCES[sourceKey];
  if (!source) {
    throw new Error(`createAgendaCrawler: no EVENT_SOURCES['${sourceKey}'] entry — add one in events-utils.mjs first`);
  }

  async function fetchHtml(url) {
    try {
      return await fetchWithRetry(async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), fetchTimeoutMs);
        try {
          const res = await fetchImpl(url, { headers: { 'User-Agent': userAgent }, signal: controller.signal });
          if (stopOnAccessBlocked && (res.status === 403 || res.status === 429)) {
            throw new AgendaAccessBlockedError(`HTTP ${res.status} — stopping collection, previous slice kept`);
          }
          if (RETRYABLE_STATUS.has(res.status)) {
            const error = new Error(`HTTP ${res.status} for ${url}`);
            error.status = res.status;
            error.retryable = true;
            error.response = res;
            throw error;
          }
          if (!res.ok) return null;
          return await res.text();
        } finally {
          clearTimeout(timer);
        }
      }, { retries: fetchRetries, retryBaseMs: fetchRetryBaseMs });
    } catch (err) {
      if (err instanceof AgendaAccessBlockedError) throw err;
      return null;
    }
  }

  /** Returns a NEW array (does not mutate `events`). */
  async function mirrorImagesForEvents(events) {
    if (!mirrorImages) return events;
    const out = [];
    for (const ev of events) {
      if (!ev.imageUrl) {
        out.push(ev);
        continue;
      }
      const mirrored = isEventImageSourceAllowed(sourceKey)
        ? await mirrorEventImage(ev.imageUrl, ev.id, sourceKey)
        : null;
      const { imageUrl: _sourceImageUrl, ...withoutSourceImage } = ev;
      out.push(mirrored ? { ...withoutSourceImage, imageUrl: mirrored } : withoutSourceImage);
      if (isEventImageSourceAllowed(sourceKey)) await sleep(imageMirrorDelayMs);
    }
    return out;
  }

  /**
   * Run the fetch → parse → merge loop, then write the per-source slice
   * (unless `dryRun`). Never overwrites a good slice with an empty one —
   * see the DOM-drift guard in the file header.
   *
   * @param {{ iterations?: number, dryRun?: boolean }} [options]
   */
  async function crawl({ iterations = defaultIterations, dryRun = false } = {}) {
    const crawledAt = new Date().toISOString();
    const today = crawledAt.slice(0, 10);
    const horizonDate = horizonDays ? new Date(Date.now() + horizonDays * 86400000).toISOString().slice(0, 10) : null;

    const byId = new Map();
    let pagesOk = 0;
    let pagesFail = 0;
    let consecutiveFailures = 0;
    let emptyStreak = 0;
    let maxSeenDate = '';
    const detailFailureIds = [];

    for (let i = 0; i < iterations; i += 1) {
      const html = await fetchHtml(baseUrl(i));
      if (!html) {
        pagesFail += 1;
        consecutiveFailures += 1;
        if (consecutiveFailures >= maxConsecutiveFailures) {
          if (pagesOk > 0) {
            throw new Error(`${consecutiveFailures} consecutive page fetch failures after ${pagesOk} successful page(s) — previous slice kept`);
          }
          break;
        }
        if (i < iterations - 1) await sleep(politeDelayMs);
        continue;
      }
      pagesOk += 1;
      consecutiveFailures = 0;

      let parsed = [];
      try {
        parsed = (await parseDayHtml(html, i)) || [];
      } catch (err) {
        // A parser may fetch event pages itself: a refusal there ends the run too.
        if (err instanceof AgendaAccessBlockedError) throw err;
        console.error(`[${sourceKey}] parseDayHtml threw on iteration ${i}: ${err?.message || err}`);
        parsed = [];
      }

      if (parsed.length > 0) {
        emptyStreak = 0;
        for (const ev of parsed) {
          if (!ev || !ev.id) continue;
          if (ev.startDate && ev.startDate > maxSeenDate) maxSeenDate = ev.startDate;
          const existing = byId.get(ev.id);
          if (existing) {
            if (ev.startDate && ev.startDate > (existing.endDate || existing.startDate)) {
              existing.endDate = ev.startDate;
            }
          } else {
            // Per-event source stamp, not just slice-level metadata below —
            // downstream attribution and source-specific rendering read these
            // values from each normalized event.
            byId.set(ev.id, { ...ev, sourceKey: source.key, sourceName: source.label, crawledAt });
          }
        }
      } else if (stopOnEmptyPage && byId.size > 0) {
        emptyStreak += 1;
        if (emptyStreak >= CONSECUTIVE_EMPTY_LIMIT) break;
      }

      if (horizonDate && maxSeenDate >= horizonDate) break;
      if (i < iterations - 1) await sleep(politeDelayMs);
    }

    const events = [...byId.values()];
    console.log(
      `[${sourceKey}] ${events.length} events over ${pagesOk + pagesFail} iteration(s) ` +
        `(${pagesOk} pages ok, ${pagesFail} failed, today=${today})`,
    );

    if (events.length === 0) {
      console.log(`[${sourceKey}] 0 events parsed — leaving existing slice untouched`);
      if (pagesOk > 0) {
        console.error(
          `[${sourceKey}] DOM drift? ${pagesOk} page(s) returned HTTP 200 but yielded 0 events — check parseDayHtml's selectors`,
        );
        process.exitCode = 1;
      }
      return {
        events: [], pagesOk, pagesFail, written: false,
        detailFailureIds, detailAttemptCount: 0,
      };
    }

    const enrichedEvents = [];
    for (const event of events) {
      let enriched = event;
      if (enrichEvent) {
        try {
          const detailResult = await enrichEvent(event, fetchHtml);
          if (!detailResult
            || typeof detailResult !== 'object'
            || detailResult.detailFetchFailed === true) {
            detailFailureIds.push(event.id);
          }
          enriched = {
            ...event,
            ...(detailResult && typeof detailResult === 'object' ? detailResult : {}),
          };
        } catch (err) {
          if (err instanceof AgendaAccessBlockedError) throw err;
          console.warn(`[${sourceKey}] detail enrichment failed for ${event.id}: ${err?.message || err}`);
          detailFailureIds.push(event.id);
        }
        await sleep(politeDelayMs);
      }
      enrichedEvents.push(enriched);
    }
    const normalizedEvents = enrichedEvents.map((event) => fillEventPeopleDefaults(event, source));
    const mirroredEvents = await mirrorImagesForEvents(normalizedEvents);
    const sorted = [...mirroredEvents].sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''));

    if (dryRun) {
      console.log(`[${sourceKey}] dry-run — slice not written`);
      return {
        events: sorted,
        pagesOk,
        pagesFail,
        written: false,
        detailFailureIds,
        detailAttemptCount: events.length,
      };
    }

    const slicePath = path.join(sliceDir, `${source.key}.json`);
    const total = mergeEventsIntoSlice({
      slicePath,
      sourceKey: source.key,
      sourceName: source.label,
      canton: source.canton,
      freshEvents: sorted,
      goneIds: [],
      crawledAt,
      detailFailureIds,
      detailAttemptCount: events.length,
      detailFailureStrategy,
    });
    console.log(`[${sourceKey}] merged ${sorted.length} events → ${total} total in ${path.relative(process.cwd(), slicePath)}`);
    return {
      events: sorted,
      pagesOk,
      pagesFail,
      written: true,
      detailFailureIds,
      detailAttemptCount: events.length,
    };
  }

  return { fetchHtml, crawl };
}
