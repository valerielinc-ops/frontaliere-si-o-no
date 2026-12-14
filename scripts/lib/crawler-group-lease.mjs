#!/usr/bin/env node
/**
 * Lease Firestore "gruppo crawler vivo" per i Cloud Run Jobs, senza API GitHub.
 *
 * `scripts/check-crawler-group-live-run.mjs` protegge `ci_leases/crawler-group-live-NN`
 * con una transazione Firestore e, in aggiunta, interroga le run Actions del
 * gruppo (`gh api .../runs`). Un task di `crawler-wave` non ha ne' un `gh`
 * ne' un token per quell'API, e non deve dipendere da GitHub per decidere se
 * puo' partire: qui resta solo la lease, sullo STESSO documento e con lo
 * stesso TTL (6 h), cosi' il vecchio entry point Actions e il runner nuovo si
 * escludono a vicenda se mai girassero insieme sullo stesso gruppo.
 *
 * Uso:
 *   node scripts/lib/crawler-group-lease.mjs acquire <NN|crawler-group-NN.yml> [ttl-secondi]
 *   node scripts/lib/crawler-group-lease.mjs release <NN|crawler-group-NN.yml>
 *
 * Exit: 0 acquisita/rilasciata, 3 occupata da un altro proprietario, 4 stato
 * della lease sconosciuto (errore Firestore persistente: non si parte).
 * Il proprietario viene da DATA_PIPELINE_LEASE_OWNER (impostato dall'entrypoint).
 */
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import {
  CRAWLER_GROUP_LIVE_LEASE_TRANSIENT_ATTEMPTS,
  CRAWLER_GROUP_LIVE_LEASE_TRANSIENT_RETRY_MS,
  CRAWLER_GROUP_LIVE_LEASE_TTL_MS,
  CRAWLER_GROUP_LIVE_LEASE_WAIT_MS,
  crawlerGroupLeaseDoc,
} from '../check-crawler-group-live-run.mjs';
import {
  acquireLease,
  describeLeaseBusy,
  releaseLease,
} from './global-data-pipeline-lease.mjs';

export const CRAWLER_GROUP_LEASE_BUSY_EXIT = 3;
export const CRAWLER_GROUP_LEASE_UNKNOWN_EXIT = 4;

/** `01`, `1` and `crawler-group-01.yml` all name the same group. */
export function normalizeGroupFile(value) {
  const text = String(value ?? '').trim();
  const fromFile = /^crawler-group-(\d{2})\.yml$/u.exec(text);
  if (fromFile) return text;
  const digits = /^(\d{1,2})$/u.exec(text);
  if (digits) return `crawler-group-${digits[1].padStart(2, '0')}.yml`;
  throw new Error(`invalid crawler group: ${JSON.stringify(value)}`);
}

export async function acquireCrawlerGroupLease(group, {
  acquire = acquireLease,
  ttlMs = CRAWLER_GROUP_LIVE_LEASE_TTL_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  logger = console,
} = {}) {
  const leaseDoc = crawlerGroupLeaseDoc(normalizeGroupFile(group));
  const attempt = () => acquire({ leaseDoc, ttlMs, waitMs: CRAWLER_GROUP_LIVE_LEASE_WAIT_MS });
  let result;
  try {
    result = await attempt();
    // waitMs=0 turns a transient Firestore error into "not acquired": retry a
    // few times before declaring the state unknown (same budget as the guard).
    for (let n = 1; result?.transientError && n < CRAWLER_GROUP_LIVE_LEASE_TRANSIENT_ATTEMPTS; n += 1) {
      logger.warn(`crawler group lease ${leaseDoc}: transient Firestore error (${result.error || 'unknown'}); retry ${n}`);
      await sleep(CRAWLER_GROUP_LIVE_LEASE_TRANSIENT_RETRY_MS);
      result = await attempt();
    }
  } catch (error) {
    logger.error(`crawler group lease ${leaseDoc}: ${error?.message || String(error)}`);
    return { ok: false, reason: 'unknown', leaseDoc };
  }
  if (result?.transientError) {
    logger.error(`crawler group lease ${leaseDoc}: state unknown (${describeLeaseBusy(result)}); refusing to start`);
    return { ok: false, reason: 'unknown', leaseDoc };
  }
  if (result?.busy) {
    logger.error(`crawler group lease ${leaseDoc}: held by another run (${describeLeaseBusy(result)}); refusing to start a concurrent group`);
    return { ok: false, reason: 'busy', leaseDoc };
  }
  if (result?.acquired !== true) {
    logger.error(`crawler group lease ${leaseDoc}: not acquired`);
    return { ok: false, reason: 'unknown', leaseDoc };
  }
  return { ok: true, reason: 'acquired', leaseDoc };
}

export async function releaseCrawlerGroupLease(group, {
  release = releaseLease,
  ttlMs = CRAWLER_GROUP_LIVE_LEASE_TTL_MS,
  logger = console,
} = {}) {
  const leaseDoc = crawlerGroupLeaseDoc(normalizeGroupFile(group));
  try {
    const result = await release({ leaseDoc, ttlMs });
    if (result?.notOwner) logger.warn(`crawler group lease ${leaseDoc} was not owned by this task; left untouched`);
    return { ok: true, leaseDoc, result };
  } catch (error) {
    logger.warn(`could not release crawler group lease ${leaseDoc}: ${error?.message || String(error)}; the TTL is the recovery path`);
    return { ok: false, leaseDoc, result: null };
  }
}

export async function runCli(argv, io = {}) {
  const [action, group, ttlSeconds] = argv;
  if (!['acquire', 'release'].includes(action) || !group) {
    console.error('usage: crawler-group-lease.mjs acquire|release <NN> [ttl-seconds]');
    return 2;
  }
  if (action === 'release') {
    const released = await releaseCrawlerGroupLease(group, io);
    // A failed release never fails the group: the TTL is the recovery path.
    void released;
    return 0;
  }
  const ttlMs = ttlSeconds ? Number(ttlSeconds) * 1000 : CRAWLER_GROUP_LIVE_LEASE_TTL_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    console.error('ttl-seconds must be a positive integer');
    return 2;
  }
  const acquired = await acquireCrawlerGroupLease(group, { ...io, ttlMs });
  if (acquired.ok) return 0;
  return acquired.reason === 'busy' ? CRAWLER_GROUP_LEASE_BUSY_EXIT : CRAWLER_GROUP_LEASE_UNKNOWN_EXIT;
}

const invokedDirectly = (() => {
  try { return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
})();
if (invokedDirectly) {
  runCli(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error?.message || String(error));
    process.exitCode = CRAWLER_GROUP_LEASE_UNKNOWN_EXIT;
  });
}
