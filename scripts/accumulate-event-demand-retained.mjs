#!/usr/bin/env node
/**
 * Accumulates data/event-demand-retained.json (hysteresis of the P1 demand gate
 * for upcoming events, see scripts/lib/event-demand-retained.mjs).
 *
 * Run by .github/workflows/build-evidence-and-tune.yml right after
 * scripts/build-evidence-index.mjs, so the file moves in the same PR as the
 * evidence it was derived from. Only ever ADDS or refreshes entries, and prunes
 * the idle past ones (never a future one). Fail-open for the refresh job: any error
 * (an unreadable existing file included) leaves the file untouched and exits 0; the
 * write is atomic, so the file is never left truncated. The build, on the other hand,
 * fails loudly on a present but unreadable file (readEventDemandRetained).
 *
 *   node scripts/accumulate-event-demand-retained.mjs [--evidence data/evidence-index.json]
 *     [--file data/event-demand-retained.json] [--sitemap-url https://frontaliereticino.ch/sitemap-eventi.xml]
 *     [--sitemap-file <path>] [--today YYYY-MM-DD] [--no-live]
 */
import fs from 'node:fs';
import {
  EVENT_DEMAND_RETAINED_FILE,
  EVENT_DEMAND_RETAINED_PRUNE_DAYS,
  accumulateEventDemandRetained,
  readEventDemandRetained,
  sitemapLocs,
  writeEventDemandRetained,
} from './lib/event-demand-retained.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const DEFAULT_SITEMAP_URL = 'https://frontaliereticino.ch/sitemap-eventi.xml';
const USER_AGENT = 'frontaliere-evidence-refresh/1.0 (+https://frontaliereticino.ch)';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const [key, inline] = token.slice(2).split('=', 2);
    if (key === 'no-live') { args[key] = true; continue; }
    args[key] = inline ?? argv[++i];
  }
  return args;
}

async function readLiveSitemap(args) {
  if (args['no-live']) return null;
  try {
    if (args['sitemap-file']) return sitemapLocs(fs.readFileSync(args['sitemap-file'], 'utf8'));
    const response = await fetch(args['sitemap-url'] ?? DEFAULT_SITEMAP_URL, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return sitemapLocs(await response.text());
  } catch (error) {
    console.warn(`[event-demand-retained] live sitemap unavailable (${error.message}); adding only, no pruning`);
    return null;
  }
}

export async function main(argv = process.argv.slice(2), { beforeReplace = null } = {}) {
  const args = parseArgs(argv);
  const file = args.file ?? EVENT_DEMAND_RETAINED_FILE;
  const evidenceFile = args.evidence ?? 'data/evidence-index.json';
  const today = args.today ?? new Date().toISOString().slice(0, 10);
  try {
    const evidence = JSON.parse(fs.readFileSync(evidenceFile, 'utf8'));
    const impressed = Object.entries(evidence?.gsc?.pages ?? {})
      .filter(([, impressions]) => Number(impressions) >= 1)
      .map(([page]) => page);
    // A failed GSC pull (pass3) would read as "no impressions": do not touch the file on it.
    if (/\bpass3\b/u.test(String(evidence?.gsc?.error ?? ''))) {
      console.warn(`[event-demand-retained] evidence has a pass3 error (${evidence.gsc.error}); file left untouched`);
      return 0;
    }
    const livePaths = await readLiveSitemap(args);
    const before = readEventDemandRetained(file);
    const { entries, stats } = accumulateEventDemandRetained({
      entries: before, impressedPaths: impressed, livePaths, today, pruneDays: EVENT_DEMAND_RETAINED_PRUNE_DAYS,
    });
    // Atomic: an error mid-write leaves the previous file byte for byte (never a truncated JSON).
    writeEventDemandRetained(file, entries, { beforeReplace });
    console.log(`[event-demand-retained] ${Object.keys(before).length} -> ${Object.keys(entries).length} entries (added ${stats.added}, refreshed ${stats.refreshed}, pruned ${stats.pruned}; impressed details ${stats.impressedDetails}, live sitemap details ${livePaths ? stats.liveDetails : 'n/a'})`);
  } catch (error) {
    console.warn(`[event-demand-retained] not updated: ${error.message}`);
  }
  return 0;
}

if (isInvokedDirectly(import.meta.url)) main().then((code) => process.exit(code));
