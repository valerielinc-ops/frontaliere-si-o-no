#!/usr/bin/env node
/**
 * crawl-guidle-sport.mjs — sports calendar of guidle.com (owner decision
 * 2027-01-01), one event per sport, hall and day (scripts/lib/guidle-sport.mjs).
 *
 * It reads the same sitemap and the same kind of page as
 * scripts/crawl-guidle-events.mjs, whose fetching and parsing it reuses, but it
 * has its own slice, its own checkpoint and its own time budget: 15,000 match
 * pages in the queue of the events would hold back concerts and markets, and a
 * match has no description to rewrite and no price to read again.
 *
 * Each page is read once, in the language the sitemap lists, and again only when
 * the source changes it before the day of the match. Pages are read one at a
 * time, after the events run on the same host; a 403 or a 429 ends the run.
 *
 * CLI: --dry-run reads without writing, --limit N reads at most N pages.
 */
import path from 'node:path';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  collectEventUrls,
  fetchLocaleData,
  isGuidleBlockedError,
  parseGuidleArgs,
  readGuidleKnownEvent,
} from './crawl-guidle-events.mjs';
import { EVENTS_SLICE_DIR, EVENT_SOURCES } from './lib/events-utils.mjs';
import { loadGenericCursor, mergeEventsIntoSlice, saveGenericCursor } from './lib/crawl-checkpoint.mjs';
import { isDetailFailureWithinGrace } from './lib/detail-failure-reuse-policy.mjs';
import { newRowsFittingEventsJson } from './lib/event-data-json.mjs';
import { GUIDLE_SPORT_SOURCE_KEY, fixtureFromPage, mergeSportDays, planSportVisits } from './lib/guidle-sport.mjs';

const SOURCE = EVENT_SOURCES[GUIDLE_SPORT_SOURCE_KEY];
const RUN_BUDGET_MS = Number(process.env.GUIDLE_SPORT_CRAWL_BUDGET_MS) || 8 * 60_000;

/**
 * Read the planned pages until the plan, the budget, the limit or the patience
 * of the source ends. Pure orchestration: pages come from `fetchLocale`.
 * `newLimit` holds back new matches only: those already published are the first
 * of the plan and are refreshed whatever the size of the slice.
 */
export async function collectSportFixtures({
  plan, rows, seen, fetchLocale, postalCodes, today,
  limit = Number.POSITIVE_INFINITY, newLimit = Number.POSITIVE_INFINITY, deadline = Number.POSITIVE_INFINITY,
}) {
  const published = new Set(rows.flatMap((row) => (row.fixtures || []).map((match) => match.code)));
  const batch = {
    fixtures: [], goneCodes: [], seen: { ...seen },
    visited: 0, ended: 0, unplaced: 0, attempts: 0, failures: 0, blocked: false, timeBudgetReached: false,
  };
  let added = 0;
  for (const entry of plan) {
    if (batch.visited >= limit || (added >= newLimit && !published.has(entry.code))) break;
    if (Date.now() >= deadline) {
      batch.timeBudgetReached = true;
      break;
    }
    let result;
    try {
      result = await readGuidleKnownEvent(entry, null, fetchLocale, { deadline });
    } catch (error) {
      if (!isGuidleBlockedError(error)) throw error;
      batch.blocked = true;
      break;
    }
    if (result.budgetInterrupted) {
      batch.timeBudgetReached = true;
      break;
    }
    batch.visited += 1;
    batch.attempts += result.detailAttempts;
    batch.failures += result.detailFailures;
    // No answer: asked again on the next run. Any other outcome holds until the source changes the page.
    if (result.outcome === 'unreachable') continue;
    batch.seen[entry.code] = entry.lastmod ?? null;
    if (result.outcome === 'gone' && published.has(entry.code)) batch.goneCodes.push(entry.code);
    if (!result.mapped) continue;
    if (result.mapped.event.startDate < today && !published.has(entry.code)) {
      batch.ended += 1;
      continue;
    }
    const fixture = fixtureFromPage({
      code: entry.code, url: result.mapped.event.url, mapped: result.mapped, pathSuffix: entry.pathSuffix, postalCodes,
    });
    if (!fixture) {
      batch.unplaced += 1;
      continue;
    }
    batch.fixtures.push(fixture);
    if (!published.has(entry.code)) added += 1;
  }
  return batch;
}

/** The checkpoint without the pages the source has removed from its sitemap. */
export function seenInCatalog(seen, catalog) {
  const listed = new Set(catalog.map((entry) => entry.code));
  return Object.fromEntries(Object.entries(seen).filter(([code]) => listed.has(code)));
}

async function main() {
  const { dryRun, limit } = parseGuidleArgs(process.argv.slice(2));
  const crawledAt = new Date().toISOString();
  const today = crawledAt.slice(0, 10);
  const deadline = Date.now() + RUN_BUDGET_MS;
  const slicePath = path.join(EVENTS_SLICE_DIR, `${SOURCE.key}.json`);
  const checkpointPath = path.join(EVENTS_SLICE_DIR, '..', 'checkpoints', `${SOURCE.key}-visti.json`);
  // Sports days stay out of the public copy (scripts/lib/sports-days.mjs): the slice is the only file they grow.
  const sliceBytes = statSync(slicePath, { throwIfNoEntry: false })?.size ?? 0;
  const rows = sliceBytes > 0 ? JSON.parse(readFileSync(slicePath, 'utf-8')).events : [];
  const seen = loadGenericCursor(checkpointPath, {});
  const postalCodes = JSON.parse(readFileSync(path.join(EVENTS_SLICE_DIR, '..', '..', 'swiss-postal-code-index.json'), 'utf-8')).postalCodes;

  const { entries: catalog, sitemapComplete } = await collectEventUrls();
  if (!sitemapComplete) {
    console.error('[guidle-sport] sitemap missing or incomplete — nothing written');
    process.exitCode = 1;
    return;
  }
  const plan = planSportVisits(catalog, rows, seen, today);
  const batch = await collectSportFixtures({
    plan, rows, seen, fetchLocale: fetchLocaleData, postalCodes, today, limit, newLimit: newRowsFittingEventsJson(sliceBytes), deadline,
  });
  const days = mergeSportDays(rows, batch, { sourceName: SOURCE.label, crawledAt });
  console.log(
    `[guidle-sport] ${plan.length} match page(s) to read, read ${batch.visited}: ${batch.fixtures.length} match(es) in ${days.length} day(s), `
      + `${batch.ended} already played, ${batch.unplaced} without a place or teams, ${batch.goneCodes.length} withdrawn, `
      + `${batch.failures}/${batch.attempts} failed${batch.timeBudgetReached ? '; time budget reached' : ''}`,
  );
  if (batch.blocked) {
    console.error('[guidle-sport] the source refused the crawl: stopped here, the rest stays in the queue');
    process.exitCode = 1;
  }
  if (batch.failures > 0 && !isDetailFailureWithinGrace(batch.failures, batch.attempts)) {
    console.error('[guidle-sport] too many pages failed — nothing written');
    process.exitCode = 1;
    return;
  }
  if (dryRun) {
    console.log('🏃 dry-run — nothing written');
    return;
  }
  if (batch.visited === 0) return;
  if (days.length > 0) {
    const total = mergeEventsIntoSlice({
      slicePath, sourceKey: SOURCE.key, sourceName: SOURCE.label, freshEvents: days, goneIds: [], crawledAt,
    });
    console.log(`[guidle-sport] ${days.length} sports day(s) written → ${total} in ${path.relative(process.cwd(), slicePath)}`);
  }
  saveGenericCursor(checkpointPath, seenInCatalog(batch.seen, catalog));
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((error) => {
    console.error(`[guidle-sport] crawl failed: ${error?.message || error}`);
    process.exit(1);
  });
}
