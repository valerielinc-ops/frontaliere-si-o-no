#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
/**
 * Crawler — cantonal/municipal agendas on the iCMS platform (P9a), one
 * source per run, on the shared `createAgendaCrawler` factory:
 *
 *   node scripts/crawl-icms-agenda.mjs --source nw-agenda [--dry-run]
 *   node scripts/crawl-icms-agenda.mjs --source ow-agenda
 *   node scripts/crawl-icms-agenda.mjs --source lu-stadt-agenda
 *   node scripts/crawl-icms-agenda.mjs --source chur-agenda|herisau-agenda|schwyz-agenda
 *
 * Each source is one document fetched once per run (the whole upcoming
 * agenda is in it), parsed by scripts/lib/icms-agenda.mjs. The "Anlässe"
 * sources also read the page of each event once, for its time, address and price.
 * Only facts are taken: nw.ch, chur.ch and herisau.ch require written
 * permission to reproduce their texts, so `detailText` stays off there.
 * HTTP 403 or 429 ends the run at once, with the previous slice kept.
 * A run whose fetch fails writes nothing (the previous slice stays) and exits
 * 1 (`failIfSourceUnreachable`): with one document per source, the factory's
 * "transient, exit 0" default would hide an outage. A page that loads but
 * yields zero events also exits 1 (format drift). Either way crawl-events.yml
 * surfaces the failure after publication.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAgendaCrawler } from './lib/agenda-crawler-factory.mjs';
import { CHECKPOINT_DIR, loadGenericCursor, saveGenericCursor } from './lib/crawl-checkpoint.mjs';
import { sanitizeEventForPublication } from './lib/event-description-policy.mjs';
import { EVENT_SOURCES, EVENTS_SLICE_DIR } from './lib/events-utils.mjs';
import { addIcmsEventDetails, parseIcmsAnlaesseHtml, parseIcmsTermineRss, failIfSourceUnreachable } from './lib/icms-agenda.mjs';

/** Per-source fetch target and parser; keys must exist in EVENT_SOURCES. */
export const ICMS_AGENDAS = {
  // Use the current explicit iCMS route. The former pretty URL is a legacy
  // rewrite and was the only agenda fetch failing in run 44325109263.
  'nw-agenda': { url: 'https://www.nw.ch/index.php/anlaesseaktuelles', origin: 'https://www.nw.ch', format: 'anlaesse' },
  'ow-agenda': { url: 'https://www.ow.ch/anlaesseaktuelles', origin: 'https://www.ow.ch', format: 'anlaesse', detailText: true },
  'lu-stadt-agenda': { url: 'https://www.stadtluzern.ch/aktuelles/termine.rss', origin: 'https://www.stadtluzern.ch', format: 'rss' },
  'chur-agenda': { url: 'https://www.chur.ch/anlaesseaktuelles', origin: 'https://www.chur.ch', format: 'anlaesse' },
  'herisau-agenda': { url: 'https://www.herisau.ch/anlaesseaktuelles', origin: 'https://www.herisau.ch', format: 'anlaesse' },
  'schwyz-agenda': { url: 'https://www.gemeindeschwyz.ch/anlaesseaktuelles', origin: 'https://www.gemeindeschwyz.ch', format: 'anlaesse' },
};

export function parserFor(sourceKey) {
  const agenda = ICMS_AGENDAS[sourceKey];
  const source = EVENT_SOURCES[sourceKey];
  if (!agenda || !source) throw new Error(`unknown iCMS agenda source: ${sourceKey}`);
  const context = { sourceKey, canton: source.canton, origin: agenda.origin };
  return agenda.format === 'rss'
    ? (body) => parseIcmsTermineRss(body, context)
    : (body) => parseIcmsAnlaesseHtml(body, context);
}

function savedSlice(sourceKey) {
  try {
    return JSON.parse(readFileSync(path.join(EVENTS_SLICE_DIR, `${sourceKey}.json`), 'utf8'));
  } catch {
    return {}; // First run of a source: nothing is known yet.
  }
}

/**
 * The event pages already read, only while the list was written with the very
 * slice that holds their facts. The workflow can save the lists and stop before
 * it saves the slices: trusting such a list would skip those pages for good and
 * leave 300 events without the time and address already read (28 December 2026).
 */
export function readIdsOfSlice(cursor, slice, list = 'readIds') {
  return slice?.assembledAt && cursor?.sliceAssembledAt === slice.assembledAt ? cursor[list] || [] : [];
}

function sourceArg(argv) {
  const index = argv.indexOf('--source');
  if (index >= 0) return argv[index + 1];
  return argv.find((arg) => arg.startsWith('--source='))?.slice('--source='.length);
}

async function main() {
  const argv = process.argv.slice(2);
  const sourceKey = sourceArg(argv);
  if (!sourceKey || !ICMS_AGENDAS[sourceKey]) {
    console.error(`usage: node scripts/crawl-icms-agenda.mjs --source <${Object.keys(ICMS_AGENDAS).join('|')}> [--dry-run]`);
    process.exit(2);
  }
  const agenda = ICMS_AGENDAS[sourceKey];
  const parse = parserFor(sourceKey);
  const checkpoint = path.join(CHECKPOINT_DIR, `${sourceKey}-visti.json`);
  const before = savedSlice(sourceKey);
  let checkpointLists;
  const crawler = createAgendaCrawler({
    sourceKey,
    baseUrl: () => agenda.url,
    parseDayHtml: agenda.format === 'rss' ? parse : async (html) => {
      const cursor = loadGenericCursor(checkpoint, {});
      const { events, ...lists } = await addIcmsEventDetails(parse(html), {
        sourceKey,
        previousEvents: before.events || [],
        readIds: readIdsOfSlice(cursor, before),
        priceReadIds: readIdsOfSlice(cursor, before, 'priceReadIds'),
        fetchHtml: crawler.fetchHtml,
        text: agenda.detailText === true,
      });
      checkpointLists = lists;
      return events;
    },
    iterations: 1,
    stopOnAccessBlocked: true,
  });
  const dryRun = argv.includes('--dry-run');
  const result = await crawler.crawl({ dryRun });
  failIfSourceUnreachable(sourceKey, result);
  if (result.written && checkpointLists) {
    saveGenericCursor(checkpoint, { sliceAssembledAt: savedSlice(sourceKey).assembledAt, ...checkpointLists });
  }
  if (dryRun) console.log(JSON.stringify(result.events.slice(0, 3).map(sanitizeEventForPublication), null, 2));
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => {
    console.error(`[icms-agenda] crawl failed: ${err?.message || err}`);
    process.exit(1);
  });
}
