#!/usr/bin/env node
/**
 * Verifica e pubblicazione dei canali delle candidature spontanee.
 *
 * Legge i sidecar `data/spontaneous-channels/by-crawler/*.json` (scritti dai
 * crawler, vedi scripts/lib/spontaneous-channels.mjs), verifica i canali dovuti
 * (https 200 e pagina che parla di candidatura spontanea; ricontrollo ogni 30
 * giorni, due verifiche fallite = `inactive`) e ricostruisce il file compatto
 * `data/spontaneous-channels.json`, un record per datore, solo canali `active`.
 *
 * Una richiesta alla volta, a ritmo basso. Non tocca `data/jobs/`.
 *
 *   node scripts/verify-spontaneous-channels.mjs [--max 20] [--delay-ms 2500] [--crawler <chiave>]
 *   node scripts/verify-spontaneous-channels.mjs --build-only   # solo il file compatto, senza rete
 *   node scripts/verify-spontaneous-channels.mjs --dry-run      # verifica senza scrivere
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import {
  buildCompactChannels,
  readAllSidecars,
  spontaneousChannelsAggregatePath,
  spontaneousChannelsDir,
  verifyDueChannels,
} from './lib/spontaneous-channels.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseArgs(argv = []) {
  const flags = { max: 20, delayMs: 2500, crawler: null, buildOnly: false, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--build-only') flags.buildOnly = true;
    else if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--max') flags.max = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === '--delay-ms') flags.delayMs = Math.max(1000, Number(argv[++i]) || 2500);
    else if (arg === '--crawler') flags.crawler = String(argv[++i] || '') || null;
  }
  return flags;
}

export async function run(argv = [], { root = ROOT, fetchImpl = globalThis.fetch, sleep } = {}) {
  const flags = parseArgs(argv);
  const dir = spontaneousChannelsDir(root);
  let verification = null;
  if (!flags.buildOnly) {
    verification = await verifyDueChannels({
      dir,
      sourceCrawler: flags.crawler,
      max: flags.max,
      delayMs: flags.delayMs,
      fetchImpl,
      ...(sleep ? { sleep } : {}),
      write: !flags.dryRun,
    });
  }
  const sidecars = readAllSidecars(dir);
  const unreadable = sidecars.filter((item) => item.unreadable).map((item) => item.sourceCrawler);
  const compact = buildCompactChannels(sidecars);
  if (!flags.dryRun && unreadable.length === 0) {
    const target = spontaneousChannelsAggregatePath(root);
    const next = `${JSON.stringify(compact)}\n`;
    let current = '';
    try { current = fs.readFileSync(target, 'utf8'); } catch { /* first build */ }
    // Never replace a published file with an empty one because the sidecars are unreadable.
    const sidecarsExist = fs.existsSync(dir) && fs.readdirSync(dir).some((name) => name.endsWith('.json'));
    if (next !== current && (compact.count > 0 || sidecarsExist)) fs.writeFileSync(target, next, 'utf8');
  }
  // Un sidecar illeggibile = aggregato non riscritto (mancherebbero i suoi canali).
  if (unreadable.length > 0) {
    console.warn(`⚠️ Spontaneous channels: unreadable sidecar(s) ${unreadable.join(', ')}; aggregate left untouched`);
  }
  return { verification, count: compact.count, unreadable };
}

if (isInvokedDirectly(import.meta.url)) {
  run(process.argv.slice(2)).then(({ verification, count }) => {
    if (verification) {
      console.log(`Spontaneous channels: checked ${verification.checked} (ok ${verification.ok}, failed ${verification.failed}, transient ${verification.transient}), inactivated ${verification.inactivated}`);
    }
    console.log(`Spontaneous channels published: ${count}`);
  }).catch((err) => {
    console.error(`❌ verify-spontaneous-channels failed: ${err?.message || err}`);
    process.exit(1);
  });
}
