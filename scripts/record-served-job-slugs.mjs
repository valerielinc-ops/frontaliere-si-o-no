#!/usr/bin/env node
/**
 * record-served-job-slugs.mjs — writes into each job's slug history the slug
 * the site serves for it today.
 *
 * The deploy derives a slug again when the slice's one no longer names the
 * job's town (`hardenJobLocaleFields`). That derived slug is the published and
 * indexed one, but it exists only in the build: the slice keeps its own. When
 * the town is corrected later, the served address changes and nothing can
 * redirect the old one. On 2027-01-02, between two publications, 61 addresses
 * of 41 jobs were lost this way, 26 of them for the canton fix of #24228.
 *
 * The public index carries the same stable job ID as the slice, so the served
 * slug goes into `previousSlugsByLocale`. While it is still the active one the
 * renderer ignores the entry; once it is not, the entry is the redirect.
 *
 * Usage: node scripts/record-served-job-slugs.mjs [--dry-run]
 * Env:   SERVED_JOB_SLUGS_DIR — slices directory (tests point it at a copy).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeJobPersistedSlugForLocale } from './lib/active-job-route-slug.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { listSliceFileNames } from './lib/crawler-slice-files.mjs';
import {
  DEFAULT_PREV_SLUG_CAP,
  LOCALES,
  addPreviousSlugForLocale,
  getPreviousSlugsForLocale,
  isSelfCanonicalPreviousSlug,
} from './lib/dedicated-crawler-common.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const RECOVERY_FILE = path.join(DATA_DIR, 'job-served-slug-recovery.json');
const INDEX_BASE = 'https://cdn.frontaliereticino.ch/data/';
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Add to the history of every job the slugs it is, or was, served under.
 *
 * A slug that is another job's active one in the same locale stays out: the
 * address belongs to that job now. A full history stays as it is, because a
 * new entry would push out the oldest redirect.
 *
 * @param {object[]} jobs all the slice jobs, mutated in place
 * @param {Map<string, Record<string, string[]>>} served job ID → locale → slugs
 * @returns {Set<object>} the jobs whose history changed
 */
export function recordServedSlugs(jobs, served) {
  const owners = new Map();
  for (const job of jobs) {
    for (const locale of LOCALES) {
      const slug = activeJobPersistedSlugForLocale(job, locale);
      if (slug) owners.set(`${locale}:${slug}`, job.id);
    }
  }
  const changed = new Set();
  for (const job of jobs) {
    for (const [locale, slugs] of Object.entries(served.get(job.id) || {})) {
      for (const slug of slugs) {
        const owner = owners.get(`${locale}:${slug}`);
        if (owner !== undefined && owner !== job.id) continue;
        if (isSelfCanonicalPreviousSlug(job, locale, slug)) continue;
        const known = getPreviousSlugsForLocale(job, locale);
        if (known.includes(slug) || known.length >= DEFAULT_PREV_SLUG_CAP) continue;
        addPreviousSlugForLocale(job, locale, slug, DEFAULT_PREV_SLUG_CAP, 'recordServedSlugs');
        changed.add(job);
      }
    }
  }
  return changed;
}

function addServed(served, id, locale, slug) {
  if (!id || !LOCALES.includes(locale) || !SLUG_RE.test(slug || '')) return;
  if (!served.has(id)) served.set(id, {});
  const byLocale = served.get(id);
  byLocale[locale] = [...new Set([...(byLocale[locale] || []), slug])];
}

/**
 * The slugs of the published indexes, plus the lost ones of the recovery file.
 * A locale that cannot be read is skipped: its slugs wait for the next run.
 *
 * @param {{ fetchImpl?: typeof fetch, recovery?: { jobs?: Record<string, Record<string, string>> } | null, log?: (line: string) => void }} [opts]
 */
export async function readServedSlugs({ fetchImpl = fetch, recovery = null, log = console.log } = {}) {
  const served = new Map();
  for (const [id, byLocale] of Object.entries(recovery?.jobs || {})) {
    for (const [locale, slug] of Object.entries(byLocale)) addServed(served, id, locale, slug);
  }
  for (const locale of LOCALES) {
    try {
      const response = await fetchImpl(`${INDEX_BASE}jobs-${locale}-index.json`, {
        headers: { 'user-agent': 'frontaliere-served-slugs/1.0' },
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new Error('not a list');
      for (const row of rows) addServed(served, row?.id, locale, row?.slug);
    } catch (error) {
      log(`⚠️  jobs-${locale}-index.json not read (${error.message}): locale skipped`);
    }
  }
  return served;
}

export async function main({ dir = process.env.SERVED_JOB_SLUGS_DIR || path.join(DATA_DIR, 'jobs', 'by-crawler'), dryRun = false, ...read } = {}) {
  const served = await readServedSlugs(read);
  const slices = listSliceFileNames(dir)
    .map((name) => path.join(dir, name))
    .map((file) => ({ file, slice: JSON.parse(fs.readFileSync(file, 'utf8')) }))
    .filter(({ slice }) => Array.isArray(slice?.jobs));
  const changed = recordServedSlugs(slices.flatMap(({ slice }) => slice.jobs), served);
  const written = slices.filter(({ slice }) => slice.jobs.some((job) => changed.has(job)));
  // Same envelope, same assembledAt: this is not a new crawl.
  if (!dryRun) for (const { file, slice } of written) writeJson(file, slice);
  console.log(`✅ Served slugs: ${served.size} jobs known to the site or to the recovery file, history completed for ${changed.size} jobs in ${written.length} slices${dryRun ? ' (dry run)' : ''}`);
  return { served: served.size, changed: changed.size, slices: written.length };
}

if (isInvokedDirectly(import.meta.url)) {
  const recovery = fs.existsSync(RECOVERY_FILE) ? JSON.parse(fs.readFileSync(RECOVERY_FILE, 'utf8')) : null;
  await main({ dryRun: process.argv.includes('--dry-run'), recovery });
}
