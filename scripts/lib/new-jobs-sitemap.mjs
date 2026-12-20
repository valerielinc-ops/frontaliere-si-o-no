/**
 * `sitemap-new-jobs.xml`: a small, fresh sitemap of the active job pages that
 * were first seen in the last 72 hours, in every indexable language.
 *
 * Why it exists. The job sitemaps are large (the legacy family plus ~100
 * canton/locale shards) and a new job used to be one URL among tens of
 * thousands. This file lets Google find the new ones first. The same URLs stay
 * in the regular job sitemaps: a URL in two sitemaps is allowed by Google and
 * by this repo (only the `sitemap-jobs-*` shards are reconciled against the
 * legacy `sitemap-jobs.xml`, see the file name rule below).
 *
 * FILE NAME. Deliberately NOT `sitemap-jobs-new.xml`. Every `sitemap-jobs-<x>`
 * name matches `JOB_SITEMAP_SHARD_RE` (scripts/lib/sitemap-shard.mjs), so the
 * final reconciler of relatedSearchClustersPlugin
 * (`shardLocsListedInLegacyJobSitemap`, `staleJobShardLocs`) would take such a
 * file for a canton/locale shard, remove every URL that `sitemap-jobs.xml`
 * already lists (all the IT ones) and delete the file once empty. The planner
 * of the Indexing API, IndexNow and the derived-lastmod pass key on the same
 * prefix. `sitemap-new-jobs.xml` matches none of them; `sitemapAliasPlugin`
 * still discovers it (`sitemap-*.xml`) and the static-sitemap reconciler drops
 * any URL whose final page is missing, noindex or not self-canonical, which is
 * the "listed URL is a live, indexable page" guarantee.
 *
 * Membership and `lastmod`. The caller passes only URLs that the regular job
 * sitemap would list (same ownership and per-language indexability decision).
 * `lastmod` is the moment the job was first seen (`firstSeenAt`), never the
 * build clock. A job without a valid `firstSeenAt` is not listed.
 *
 * Plain ESM on purpose: the build plugin, the fast publisher and the edge
 * Worker share the window and the pruning rule.
 */
import { resolveFirstSeenPostingDate } from './job-posting-date.mjs';
import { SITEMAP_SHARD_CAP } from './sitemap-limits.mjs';

export const NEW_JOBS_SITEMAP_FILE = 'sitemap-new-jobs.xml';
export const NEW_JOBS_SITEMAP_PATH = `/${NEW_JOBS_SITEMAP_FILE}`;
export const NEW_JOBS_WINDOW_HOURS = 72;
export const NEW_JOBS_WINDOW_MS = NEW_JOBS_WINDOW_HOURS * 3_600_000;

export const NEW_JOBS_SITEMAP_HEADER =
  '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n'
  + ' xmlns:xhtml="http://www.w3.org/1999/xhtml">\n';

/** Same shape as the active job entries (`<url>` blocks start with one space). */
const URL_BLOCK_RX = /[ \t]*<url>[\s\S]*?<\/url>\n?/g;
const LOC_RX = /<loc>\s*([^<]+?)\s*<\/loc>/;
const LASTMOD_RX = /<lastmod>\s*([^<]+?)\s*<\/lastmod>/;

/**
 * First-seen moment of a job as a W3C datetime (UTC, millisecond precision), or
 * null when the job has no valid `firstSeenAt` or it is outside the window.
 * A future value is invalid (`resolveFirstSeenPostingDate` rejects it).
 */
export function newJobFirstSeenIso(job, nowMs = Date.now()) {
  const resolved = resolveFirstSeenPostingDate(job, new Date(nowMs));
  if (!resolved) return null;
  const ms = Date.parse(resolved);
  if (!Number.isFinite(ms) || !isWithinNewJobsWindow(ms, nowMs)) return null;
  return new Date(ms).toISOString();
}

/** True when `firstSeenMs` is in the last 72 hours (and not in the future). */
export function isWithinNewJobsWindow(firstSeenMs, nowMs = Date.now()) {
  const age = nowMs - firstSeenMs;
  return Number.isFinite(age) && age >= 0 && age < NEW_JOBS_WINDOW_MS;
}

/**
 * One `<url>` block. `alternates` is the hreflang group of the job as listed in
 * the regular sitemap (`{ hreflang, href }`, x-default included by the caller).
 */
export function renderNewJobsSitemapEntry({ loc, alternates = [], lastmod }) {
  const links = alternates
    .map(({ hreflang, href }) => ` <xhtml:link rel="alternate" hreflang="${hreflang}" href="${href}" />`)
    .join('\n');
  return ` <url>\n <loc>${loc}</loc>\n${links ? `${links}\n` : ''} <lastmod>${lastmod}</lastmod>\n <changefreq>daily</changefreq>\n <priority>0.8</priority>\n </url>`;
}

/**
 * Whole document from rendered blocks: newest first, one block per `<loc>`,
 * bounded by the shared per-sitemap cap. Returns '' when there is nothing to
 * list (the caller removes the file instead of publishing an empty urlset).
 */
export function renderNewJobsSitemap(blocks, cap = SITEMAP_SHARD_CAP) {
  const byLoc = new Map();
  for (const block of blocks) {
    const loc = LOC_RX.exec(block)?.[1];
    if (loc && !byLoc.has(loc)) byLoc.set(loc, block);
  }
  const ordered = [...byLoc.values()].sort((a, b) => lastmodMs(b) - lastmodMs(a)).slice(0, cap);
  if (ordered.length === 0) return '';
  return `${NEW_JOBS_SITEMAP_HEADER}${ordered.join('\n')}\n</urlset>\n`;
}

function lastmodMs(block) {
  const value = LASTMOD_RX.exec(block)?.[1];
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/** `<url>` blocks of an existing document. */
export function parseNewJobsSitemapBlocks(xml) {
  return String(xml ?? '').match(URL_BLOCK_RX)?.map((block) => block.replace(/\n$/, '')) ?? [];
}

/**
 * Drop every block whose `lastmod` is missing, unparsable, in the future or older
 * than the 72-hour window, and return the document ('' when nothing is left).
 * A block with no valid date is never kept: a stale row must not outlive the window.
 */
export function pruneNewJobsSitemapXml(xml, nowMs = Date.now(), cap = SITEMAP_SHARD_CAP) {
  const kept = parseNewJobsSitemapBlocks(xml).filter((block) => {
    const value = LASTMOD_RX.exec(block)?.[1];
    const ms = value ? Date.parse(value) : NaN;
    return Number.isFinite(ms) && isWithinNewJobsWindow(ms, nowMs);
  });
  return renderNewJobsSitemap(kept, cap);
}

/**
 * A valid sitemap with no `<url>`. Served by the edge Worker when pruning to the
 * 72-hour window leaves nothing, so a sitemap listed in the index never turns
 * into a 404 and never keeps rows that are past the window.
 */
export const NEW_JOBS_SITEMAP_EMPTY = `${NEW_JOBS_SITEMAP_HEADER}</urlset>\n`;

/** Serve-time view: the pruned document, or the empty urlset. */
export function pruneNewJobsSitemapForServing(xml, nowMs = Date.now()) {
  return pruneNewJobsSitemapXml(xml, nowMs) || NEW_JOBS_SITEMAP_EMPTY;
}

/**
 * Publish-time merge used by the fast lane: the live document, pruned to the
 * window and without the removed locs, plus the blocks of the run (a block
 * replaces a live row with the same `<loc>`). Returns '' when nothing remains.
 */
export function mergeNewJobsSitemap(liveXml, newBlocks, { removeLocs = [], nowMs = Date.now(), cap = SITEMAP_SHARD_CAP } = {}) {
  const removed = new Set(removeLocs);
  const fresh = new Set();
  for (const block of newBlocks) {
    const loc = LOC_RX.exec(block)?.[1];
    if (loc) fresh.add(loc);
  }
  const kept = parseNewJobsSitemapBlocks(liveXml).filter((block) => {
    const loc = LOC_RX.exec(block)?.[1];
    return loc && !removed.has(loc) && !fresh.has(loc);
  });
  const incoming = newBlocks.filter((block) => {
    const loc = LOC_RX.exec(block)?.[1];
    return loc && !removed.has(loc);
  });
  return pruneNewJobsSitemapXml(renderNewJobsSitemap([...incoming, ...kept], cap), nowMs, cap);
}

/**
 * Measure of the 72-hour window for the build log. `record` is called once per
 * job first seen in the window: `listed` when at least one of its URLs went
 * into `sitemap-new-jobs.xml` (`sourceLocaleOnly` when that was only the page
 * in its source language, during a pending translation), otherwise with the
 * `reason` it stayed out. `eligible` = every job in the window that is not
 * excluded for a reason the regular sitemaps share; `listed / eligible` is the
 * share the fix is measured on.
 */
export function createNewJobsCoverage() {
  const summary = { inWindow: 0, listed: 0, sourceLocaleOnly: 0, pendingLocales: { it: 0, en: 0, de: 0, fr: 0 }, excluded: {} };
  return {
    record({ listed, sourceLocaleOnly = false, pendingLocales = [], reason = 'unknown' }) {
      summary.inWindow++;
      for (const locale of pendingLocales) summary.pendingLocales[locale]++;
      if (listed) {
        summary.listed++;
        if (sourceLocaleOnly) summary.sourceLocaleOnly++;
      } else {
        summary.excluded[reason] = (summary.excluded[reason] ?? 0) + 1;
      }
    },
    summary() {
      return { ...summary, pendingLocales: { ...summary.pendingLocales }, excluded: { ...summary.excluded } };
    },
  };
}

/** `[new-jobs-sitemap] window=72h inWindow=N listed=M sourceLocaleOnly=S excluded={thinDescription:a}` */
export function formatNewJobsCoverageLog(summary, windowHours = NEW_JOBS_WINDOW_HOURS) {
  const excluded = Object.entries(summary.excluded)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, count]) => `${reason}:${count}`)
    .join(',');
  const eligible = summary.inWindow - (summary.excluded.thinDescription ?? 0);
  const pending = Object.entries(summary.pendingLocales).map(([locale, count]) => `${locale}:${count}`).join(',');
  return `[new-jobs-sitemap] window=${windowHours}h inWindow=${summary.inWindow} eligible=${eligible} listed=${summary.listed} sourceLocaleOnly=${summary.sourceLocaleOnly} excluded={${excluded}} pendingLocales={${pending}}`;
}
