#!/usr/bin/env node
/**
 * Collect the planned closures of the A9 Lainate–Como–Chiasso into
 * data/a9-closures.json, read at build time by the four Chiasso border pages.
 *
 * One public file, no key. If it cannot be read nothing is written: the last
 * copy keeps its own `fetchedAt`, and past its maximum age the pages say that
 * the information is not available.
 *
 * Usage:
 *   node scripts/collect-a9-closures.mjs
 *   node scripts/collect-a9-closures.mjs --check     # read + parse, write nothing
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { A9_CLOSURES_DATA_URL, buildA9Closures } from './lib/a9-closures.mjs';
import { ROAD_EVENTS_USER_AGENT } from './lib/road-events.mjs';

const OUT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'a9-closures.json');
const TIMEOUT_MS = 30_000;
const RETRY_DELAYS_MS = [5_000, 20_000];

async function readSource() {
  for (let attempt = 0; ; attempt += 1) {
    let failure;
    try {
      const response = await fetch(A9_CLOSURES_DATA_URL, {
        headers: { 'User-Agent': ROAD_EVENTS_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) return await response.json();
      failure = new Error(`HTTP ${response.status}`);
      // A refusal is an answer: only a server fault is worth another try.
      if (response.status < 500) throw Object.assign(failure, { final: true });
    } catch (error) {
      failure = error;
    }
    if (failure.final || attempt >= RETRY_DELAYS_MS.length) throw failure;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

function previousCopy() {
  try {
    return JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'));
  } catch {
    return null;
  }
}

try {
  const result = buildA9Closures(await readSource(), { now: new Date(), previous: previousCopy() });
  console.log(`[collect-a9-closures] ${result.closures.length} closures, ${result.unreadable} unreadable`);
  if (process.argv.includes('--check')) console.log(JSON.stringify(result, null, 2));
  else writeJsonAtomic(OUT_PATH, result);
} catch (error) {
  console.error(`::error::[collect-a9-closures] ${error instanceof Error ? error.message : 'read failed'}`);
  process.exitCode = 1;
}
