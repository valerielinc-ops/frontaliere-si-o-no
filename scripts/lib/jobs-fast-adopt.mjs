/**
 * Adoption of the offers the full deploy has already published.
 *
 * The fast lane queues an offer when its content differs from the state that only
 * the lane writes. The full deploy publishes the same offers without recording
 * them, so they stay queued although they are online. An offer leaves the queue
 * here only on live proof: every page the lane would publish for it is served
 * identical to what the lane renders, and is listed in a job sitemap where it
 * belongs. Nothing is ever recorded from the dataset alone.
 */
import { setTimeout as sleep } from "node:timers/promises";

/** 200 offers are at most 800 pages: one extra render and about four minutes of reads. */
export const MAX_ADOPTION_OFFERS_PER_RUN = 200;
/** At most four page reads per second, one at a time. */
export const ADOPTION_REQUEST_INTERVAL_MS = 250;
/** An offer whose page differed is read again only after a day, or when it changes. */
export const ADOPTION_RECHECK_MS = 86_400_000;
/** A run of failures says something about the site or the network, not about the offers. */
export const MAX_CONSECUTIVE_ADOPTION_ERRORS = 10;

const switchedOn = (value) => String(value ?? "").trim().toLowerCase() === "true";

/**
 * `write` is true only for a publishing run with the Remote Config flag on. A
 * dry run may measure (`JOBS_FAST_ADOPT_DRY_RUN`), and never writes.
 */
export function liveAdoptionMode(env, { dryRun }) {
  const flag = switchedOn(env.JOBS_FAST_ADOPT_LIVE_ENABLED);
  if (dryRun) return { enabled: flag || switchedOn(env.JOBS_FAST_ADOPT_DRY_RUN), write: false };
  return { enabled: flag, write: flag };
}

const samePathSet = (left, right) =>
  JSON.stringify([...new Set(left)].sort()) === JSON.stringify([...new Set(right)].sort());

/**
 * Queued offers worth a live read, the backlog first (the longer an offer has
 * waited, the likelier a full deploy has published it) and the newest last.
 * Left to a publish: a deadline refresh, an offer whose published address
 * changed (the old one must leave the sitemaps) and an offer with no page.
 */
export function selectAdoptionCandidates(
  queued,
  { pathsForId, excludeIds = new Set(), now = Date.now(), max = MAX_ADOPTION_OFFERS_PER_RUN },
) {
  const backlog = queued.filter(({ recentNew }) => recentNew !== true);
  const recent = queued.filter(({ recentNew }) => recentNew === true).reverse();
  const selected = [];
  for (const candidate of [...backlog, ...recent]) {
    if (selected.length >= max) break;
    if (excludeIds.has(candidate.id) || candidate.deadlineRefresh === true) continue;
    if (candidate.adoptMissHash === candidate.hash &&
      now - candidate.adoptMissAtMs < ADOPTION_RECHECK_MS) continue;
    const paths = pathsForId(candidate.id);
    if (paths.length === 0) continue;
    if (candidate.previousPaths.length > 0 && !samePathSet(candidate.previousPaths, paths)) continue;
    selected.push(candidate);
  }
  return selected;
}

/**
 * Read the live pages of each candidate and sort it into proven or not.
 *
 * @param {Array<{ id: string, hash: string }>} candidates
 * @param {{
 *   pagesForId: (id: string) => Array<{ path: string }>,
 *   readPage: (path: string) => Promise<{ status: number, html?: string }>,
 *   samePage: (live: string, page: { path: string }) => boolean,
 *   isListed: (path: string) => boolean,
 *   wait?: (ms: number) => Promise<unknown>,
 *   clock?: () => number,
 * }} options
 */
export async function compareLiveOffers(
  candidates,
  { pagesForId, readPage, samePage, isListed, wait = sleep, clock = Date.now },
) {
  const proven = [];
  const missed = [];
  const counts = {
    checked: 0, identical: 0, different: 0, missing: 0, unlisted: 0,
    unrendered: 0, errors: 0, requests: 0, rateLimited: false, abandoned: false,
  };
  let nextReadAt = 0;
  let consecutiveErrors = 0;
  const miss = (candidate, reason) => {
    counts[reason] += 1;
    missed.push({ id: candidate.id, hash: candidate.hash });
  };
  for (const candidate of candidates) {
    if (counts.rateLimited || counts.abandoned) break;
    counts.checked += 1;
    const pages = pagesForId(candidate.id);
    if (pages.length === 0) {
      miss(candidate, "unrendered");
      continue;
    }
    // Decided without a request: a page missing from its sitemap needs a publish.
    if (!pages.every((page) => isListed(page.path))) {
      miss(candidate, "unlisted");
      continue;
    }
    let outcome = "identical";
    for (const page of pages) {
      const delay = nextReadAt - clock();
      if (delay > 0) await wait(delay);
      nextReadAt = clock() + ADOPTION_REQUEST_INTERVAL_MS;
      counts.requests += 1;
      let response;
      try {
        response = await readPage(page.path);
      } catch {
        outcome = "errors";
        break;
      }
      if (response.status === 429) {
        counts.rateLimited = true;
        outcome = "errors";
        break;
      }
      if (response.status === 404 || response.status === 410) outcome = "missing";
      else if (response.status !== 200) outcome = "errors";
      else if (!samePage(response.html, page)) outcome = "different";
      if (outcome !== "identical") break;
    }
    if (outcome === "errors") {
      // Nothing learned about the offer: it is read again on the next run.
      counts.errors += 1;
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_ADOPTION_ERRORS) counts.abandoned = true;
      continue;
    }
    consecutiveErrors = 0;
    if (outcome !== "identical") {
      miss(candidate, outcome);
      continue;
    }
    counts.identical += 1;
    proven.push({ id: candidate.id, hash: candidate.hash, paths: pages.map(({ path }) => path) });
  }
  return { proven, missed, counts };
}

/**
 * One adoption pass. With `enabled` false it renders, reads and writes nothing.
 *
 * @param {{
 *   enabled: boolean,
 *   write: boolean,
 *   candidates: Array<{ id: string, hash: string }>,
 *   render: (candidates: Array<object>) => Promise<object>,
 *   markAdopted: (records: Array<object>) => Promise<unknown>,
 *   recordMisses: (records: Array<object>) => Promise<unknown>,
 *   log?: (line: string) => void,
 *   clock?: () => number,
 *   wait?: (ms: number) => Promise<unknown>,
 * }} options `render` returns the `pagesForId`, `readPage`, `samePage` and `isListed` of compareLiveOffers.
 */
export async function runLiveAdoption({
  enabled, write, candidates, render, markAdopted, recordMisses,
  log = console.log, clock = Date.now, wait = sleep,
}) {
  if (!enabled || candidates.length === 0) return null;
  const startedAt = clock();
  let reader;
  try {
    reader = await render(candidates);
  } catch (error) {
    // Set aside for a day, or the same offer would stop every later pass.
    log(`[jobs-fast] adoption render failed offers=${candidates.length}: ${error?.message || error}`);
    if (write) await recordMisses(candidates.map(({ id, hash }) => ({ id, hash })));
    return null;
  }
  const { proven, missed, counts } = await compareLiveOffers(candidates, { ...reader, clock, wait });
  if (write) {
    if (proven.length > 0) await markAdopted(proven);
    if (missed.length > 0) await recordMisses(missed);
  }
  log(`[jobs-fast] adoption checked=${counts.checked} identical=${counts.identical} different=${counts.different} missing=${counts.missing} unlisted=${counts.unlisted} unrendered=${counts.unrendered} errors=${counts.errors} rate_limited=${counts.rateLimited} abandoned=${counts.abandoned} requests=${counts.requests} latency_ms=${clock() - startedAt} recorded=${write ? proven.length : 0}`);
  return { ...counts, recorded: write ? proven.length : 0 };
}
