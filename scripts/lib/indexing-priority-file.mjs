/**
 * The `--priority-file` handed to submit-google-indexing-jobs.js: job URLs to
 * notify first and, when the writer knows it, which of them are the pages in
 * the language their job was written in (`sourceUrls`).
 *
 * The published dataset carries that language too, but only a full publish
 * writes it. On 2026-12-22 it stood still until 16:00 UTC while the fast lane
 * published the new jobs: their language was unknown and the Italian page was
 * notified instead of the original one (23.6% in the source language).
 */
import { existsSync, readFileSync } from 'node:fs';
import { urlLocale } from './indexing-jobs-planner.mjs';

const strings = (list) => (Array.isArray(list) ? list.filter((u) => typeof u === 'string') : []);

/**
 * Content of the file for the offers a fast publish put live.
 * @param {Array<{id: string, loc: string, variants?: Array<{loc: string}>}>} sitemapEntries
 * @param {Array<{id: string, job?: {sourceLang?: unknown}}>} candidates
 */
export function fastPublishPriority(sitemapEntries, candidates) {
  const sourceLangById = new Map(candidates.map(({ id, job }) => [id, job?.sourceLang]));
  const urls = new Set();
  const sourceUrls = new Set();
  for (const { id, loc, variants } of sitemapEntries) {
    for (const url of strings([loc, ...(variants || []).map((variant) => variant.loc)])) {
      urls.add(url);
      if (urlLocale(url) === sourceLangById.get(id)) sourceUrls.add(url);
    }
  }
  return { urls: [...urls], sourceUrls: [...sourceUrls] };
}

/** Read the file; missing or malformed is an empty list, never a failed run. */
export function readPriorityFile(file) {
  if (!file || !existsSync(file)) return { urls: [], sourceUrls: [] };
  try {
    const data = JSON.parse(readFileSync(file, 'utf-8'));
    return { urls: strings(Array.isArray(data) ? data : data.urls), sourceUrls: strings(data.sourceUrls) };
  } catch { return { urls: [], sourceUrls: [] }; }
}
