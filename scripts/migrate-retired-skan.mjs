#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * One-shot, idempotent retirement of the `skan` slice in favour of `skan-com`.
 *
 * `skan` ("Skan AG") and `skan-com` ("SKAN AG") are two prospector specs for the
 * same SuccessFactors page (jobs.skan.com, Allschwil): same seed, same detail
 * template, the same set of advertisements. They published each vacancy twice
 * under two different slug series, and each ran its own AI localisation chain.
 * `skan-com` is the survivor (canonical URL form, postal code and street
 * address on every record).
 *
 * Every record of the retired slice either collapses into its twin in
 * `skan-com` (same SuccessFactors id: the slug history moves to the survivor
 * through `transferSlugHistory`) or is re-homed under `skan-com` with the
 * survivor's URL form and id, so the next `skan-com` run recognises it and its
 * locale routes stay served; a re-homed record whose vacancy has left the
 * source is retired by the normal lifecycle into the expired archive. The run
 * aborts if any locale route would be lost.
 *
 * Re-running after the retired slice is gone is a no-op. On a conflict with a
 * crawler commit, take `main`'s version of both slices and run it again.
 *
 * Usage (repo root):
 *   node scripts/migrate-retired-skan.mjs          # dry-run
 *   node scripts/migrate-retired-skan.mjs --apply  # write
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalizeJobUrl } from './lib/dedicated-crawler-common.mjs';
import {
  localeRouteKeys,
  mergeRetiredCrawlerJobs,
} from './reconcile-crawler-company-ownership.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
export const RETIRED_KEY = 'skan';
export const CANONICAL_KEY = 'skan-com';
const SKAN_HOST = 'jobs.skan.com';

/**
 * Strict: a payload that is neither an array nor `{ jobs: [...] }` is refused, never read
 * as an empty slice, because `--apply` deletes the retired slice after the merge.
 */
export function jobsOf(payload, label = 'slice') {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object' && Array.isArray(payload.jobs)) return payload.jobs;
  throw new Error(`${label}: unexpected shape (expected an array or { jobs: [] }); refusing to write or delete anything`);
}

function withJobs(payload, jobs) {
  return Array.isArray(payload) ? jobs : { ...payload, jobs };
}

/** The URL and id `skan-com`'s own parser gives the same vacancy. */
export function skanComIdentity(rawUrl = '') {
  const raw = String(rawUrl || '').trim();
  const url = new URL(raw);
  if (url.hostname.toLowerCase() !== SKAN_HOST) {
    throw new Error(`unexpected retired Skan host: ${url.hostname}`);
  }
  const publicUrl = canonicalizeJobUrl(raw) || raw;
  const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
  return { url: publicUrl, id: `${CANONICAL_KEY}-${urlHash}` };
}

/**
 * @param {object[]} canonicalJobs records of data/jobs/by-crawler/skan-com.json
 * @param {object[]} retiredJobs records of data/jobs/by-crawler/skan.json
 */
export function migrateRetiredSkanJobs(canonicalJobs, retiredJobs) {
  const template = canonicalJobs[0] || {};
  const rewrite = (job) => {
    const { url, id } = skanComIdentity(job?.url);
    return {
      ...job,
      id,
      url,
      applyUrl: url,
      company: template.company || 'SKAN AG',
      companyKey: CANONICAL_KEY,
      companyDomain: template.companyDomain || SKAN_HOST,
      source: template.source || 'SKAN AG Dedicated Parser',
    };
  };
  const result = mergeRetiredCrawlerJobs(canonicalJobs, retiredJobs.map(rewrite), CANONICAL_KEY);
  const before = new Set([...canonicalJobs, ...retiredJobs].flatMap((job) => [...localeRouteKeys(job)]));
  const after = new Set(result.jobs.flatMap((job) => [...localeRouteKeys(job)]));
  const lost = [...before].filter((route) => !after.has(route));
  if (lost.length > 0) {
    throw new Error(`${lost.length} locale routes lost (${lost.slice(0, 5).join(', ')})`);
  }
  return { ...result, routesBefore: before.size, routesAfter: after.size };
}

export function runMigration({ root = ROOT, apply = false } = {}) {
  const canonicalFile = path.join(root, 'data/jobs/by-crawler', `${CANONICAL_KEY}.json`);
  const retiredFile = path.join(root, 'data/jobs/by-crawler', `${RETIRED_KEY}.json`);
  const retiredSummary = path.join(root, 'data/jobs-crawler-summaries/by-crawler', `${RETIRED_KEY}.json`);
  if (!fs.existsSync(canonicalFile)) {
    throw new Error(`${CANONICAL_KEY} slice absent; refusing to delete retired jobs`);
  }
  const canonical = JSON.parse(fs.readFileSync(canonicalFile, 'utf8'));
  const retired = fs.existsSync(retiredFile) ? JSON.parse(fs.readFileSync(retiredFile, 'utf8')) : null;
  // Both shapes are validated before any write or deletion.
  const canonicalJobs = jobsOf(canonical, CANONICAL_KEY);
  const retiredJobs = retired === null ? [] : jobsOf(retired, RETIRED_KEY);
  const result = migrateRetiredSkanJobs(canonicalJobs, retiredJobs);
  console.log(JSON.stringify({
    canonicalBefore: canonicalJobs.length,
    retired: retiredJobs.length,
    collapsed: result.collapsed,
    rehomed: result.rehomed,
    slugsTransferred: result.slugsTransferred,
    canonicalAfter: result.jobs.length,
    routesBefore: result.routesBefore,
    routesAfter: result.routesAfter,
  }));
  if (!apply) return;
  if (!retired) {
    if (fs.existsSync(retiredSummary)) fs.rmSync(retiredSummary);
    console.log(`${RETIRED_KEY} slice already migrated: nothing to do`);
    return;
  }
  writeJsonAtomic(canonicalFile, withJobs(canonical, result.jobs));
  fs.rmSync(retiredFile);
  if (fs.existsSync(retiredSummary)) fs.rmSync(retiredSummary);
  console.log('applied');
}

function main() {
  runMigration({ apply: process.argv.includes('--apply') });
}

if (process.argv[1] && (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})()) main();
