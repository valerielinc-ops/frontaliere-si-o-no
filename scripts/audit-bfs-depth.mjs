#!/usr/bin/env node
/**
 * audit-bfs-depth.mjs
 *
 * Walk `dist/` via BFS from `/`, tracking depth per visited URL. For every URL
 * listed in any `sitemap-*.xml`, record at what BFS depth it was reached
 * (∞ if unreachable). Per-sitemap aggregate: count URLs at depth > MAX_DEPTH
 * (default 4). The gate FAILS only when any sitemap's count goes UP relative
 * to `data/bfs-depth-baseline.json` — same ratchet pattern as
 * `audit-text-html-ratio.mjs` and `audit-orphan-pages-in-sitemaps.mjs`.
 *
 * Why this gate exists
 * --------------------
 * `audit-orphan-pages-in-sitemaps.mjs` walks the link graph TRANSITIVELY —
 * any page reachable via the "next" pagination chain at depth 50 is considered
 * non-orphan. Real crawlers (Ahrefs, Googlebot) cap their crawl depth, so a
 * URL only reachable at depth ≥ 5 is effectively orphan even if our BFS
 * accepts it. The May 2026 Ahrefs audit caught 1,854 IT blog articles in this
 * exact gap: linked from `/articoli-frontaliere/tutti/page-3..21/` chain,
 * passing the existing gate, flagged orphan by Ahrefs.
 *
 * The fix (commit aa987d38f7) added a 21-anchor navigator on
 * `/articoli-frontaliere/` so every archive page sits at depth 2 from `/`.
 * THIS gate prevents a future refactor from undoing that improvement
 * silently.
 *
 * Usage
 * -----
 *   node scripts/audit-bfs-depth.mjs                           # human summary
 *   node scripts/audit-bfs-depth.mjs --max-depth=5             # custom cap
 *   node scripts/audit-bfs-depth.mjs --limit=50                # show top N
 *   node scripts/audit-bfs-depth.mjs --feature=blog            # one bucket
 *   node scripts/audit-bfs-depth.mjs --json                    # JSON report
 *   node scripts/audit-bfs-depth.mjs --baseline=path.json      # ratchet mode
 *   node scripts/audit-bfs-depth.mjs --write-baseline=path.json
 *
 * Baseline / ratchet mode
 * -----------------------
 * The repo ships `data/bfs-depth-baseline.json` with the current per-sitemap
 * "at depth > MAX_DEPTH" counts. With `--baseline=<file>` the audit reads that
 * snapshot and FAILS only when:
 *   - any sitemap's offender count > baseline.perSitemap[name].atDepthGtMax
 *
 * MAX_DEPTH is baked into the baseline. Running with a different --max-depth
 * value than the baseline refuses to compare (false comparison would be
 * meaningless). Regenerate the baseline with --write-baseline=<file> after
 * deliberate improvements; never raise the numbers without explicit
 * justification in the PR description.
 */

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readdir, readFile, writeFile, access } from 'node:fs/promises';
import { join, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';
import { writeAuditReport, relBaseline } from './lib/auditReport.mjs';
import { evaluateSampledRate, extrapolateSampledCount, formatRegressedFeature } from './lib/mixAdjustedRateGate.mjs';
import { flatString } from './lib/flat-string.mjs';
import { isExternallyServedSitemapFile, isExternallyServedUrl } from './lib/externally-served-paths.mjs';
import {
  carryForwardReasons,
  evaluateBaselineJustification,
  formatHighBaselineReport,
} from './lib/bfsBaselineJustification.mjs';

// See audit-text-html-ratio.mjs's identical constant for the rationale.
// Currently dormant here — this script runs in the validate-dist-postbuild-bfs
// job (post-deploy-validate-dist.yml), which never sets AUDIT_SAMPLE_RATE (a
// full BFS link-graph walk can't be meaningfully sampled without breaking
// reachability computation) — fixed for defense-in-depth, closing the
// PR #4695 review's unconfirmed "likely" flag on this exact file.
const SAMPLE_RATE = (() => {
  const v = Number(process.env.AUDIT_SAMPLE_RATE);
  return v > 0 && v <= 1 ? v : 1;
})();

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const HOST = 'https://frontaliereticino.ch';

const argv = process.argv.slice(2);
const args = new Map();
for (const a of argv) {
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    args.set(k, v ?? true);
  }
}

// `--dist=<path>` lets a CI helper run the audit against an alternate dist/
// (e.g. an extracted github-pages artifact at /tmp/dist-prod/) without
// needing to symlink. Defaults to `<repo>/dist`.
const DIST = (() => {
  const v = args.get('dist');
  if (typeof v === 'string') return isAbsolute(v) ? v : join(ROOT, v);
  return join(ROOT, 'dist');
})();

const MAX_DEPTH = Number(args.get('max-depth') ?? 4);
const LIMIT = Number(args.get('limit') ?? 30);
const FEATURE_FILTER = typeof args.get('feature') === 'string' ? args.get('feature') : null;
const MODE_JSON = args.has('json');
const BASELINE_PATH = args.get('baseline');
const WRITE_BASELINE_PATH = args.get('write-baseline');

const resolvePath = (p) => (isAbsolute(p) ? p : join(ROOT, p));

// ---------------------------------------------------------------------------
// HTTPS fetch with timeout (mirror of audit-orphan-pages-in-sitemaps.mjs).
// ---------------------------------------------------------------------------

function fetchText(url, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'audit-bfs-depth/1.0' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        fetchText(next, timeoutMs).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout after ${timeoutMs}ms fetching ${url}`));
    });
  });
}

/**
 * Why a sitemap's XML cannot be trusted as a complete URL list, or `null` when
 * it can. A child sitemap that the index lists but that is absent, unreadable
 * or truncated must make the measurement INCONCLUSIVE: skipping it silently
 * removes a whole URL family from the count (the monolithic
 * `sitemap-jobs-expired.xml` stayed invisible to the BFS/orphan gates this way).
 * Structural check, one linear pass: nesting and closing of <urlset>/<sitemapindex>/
 * <url>/<sitemap>/<loc> must be balanced, no tag may appear inside a <loc>, and each
 * <url>/<sitemap> has exactly one non-empty <loc>. A truncated <loc> inside a document
 * that still ends with the closing root is caught, not silently dropped by extractLocs.
 * The three copies of this function MUST stay identical (tests compare them).
 * Same contract in scripts/ci/assert-dist-complete.mjs and
 * scripts/audit-orphan-pages-in-sitemaps.mjs.
 * @param {string} xml
 * @returns {string | null}
 */
export function describeSitemapProblem(xml) {
  if (typeof xml !== 'string' || xml.trim() === '') return 'file is empty';
  const text = xml.replace(/^﻿/, '');
  // One linear pass over the tags (no backtracking: every alternative is
  // anchored on a fixed terminator). A bare `<` that starts no tag is a hit
  // of the last alternative and means a `<loc>` (or anything else) was cut.
  const tagRe = /<(?:\?[^>]*\?>|!--[\s\S]*?-->|!\[CDATA\[[\s\S]*?\]\]>|(\/?)([A-Za-z][\w.:-]*)[^<>]*?(\/?)>)|</g;
  const stack = []; // frames: { name, locs }
  let root = null;
  let locStart = -1;
  let m;
  while ((m = tagRe.exec(text)) !== null) {
    if (m[0] === '<') return `malformed XML: stray "<" at offset ${m.index} (truncated <loc>?)`;
    if (m[2] === undefined) continue; // <?xml?>, comment, CDATA
    const name = m[2].toLowerCase();
    const closing = m[1] === '/';
    const selfClosing = m[3] === '/';
    const top = stack[stack.length - 1];
    if (top && top.name === 'loc' && !(closing && name === 'loc')) {
      return `malformed XML: <${closing ? '/' : ''}${name}> inside an unclosed <loc> at offset ${m.index} (truncated <loc>?)`;
    }
    if (name !== 'urlset' && name !== 'sitemapindex' && name !== 'url' && name !== 'sitemap' && name !== 'loc') continue;
    if (closing) {
      if (!top || top.name !== name) return `malformed XML: unexpected </${name}> at offset ${m.index}`;
      if (name === 'loc') {
        if (text.slice(locStart, m.index).trim() === '') return `malformed XML: empty <loc> at offset ${m.index}`;
        stack[stack.length - 2].locs++;
      } else if ((name === 'url' || name === 'sitemap') && top.locs !== 1) {
        return `malformed XML: <${name}> with ${top.locs} <loc> elements (need exactly 1) at offset ${m.index}`;
      }
      stack.pop();
      continue;
    }
    if (selfClosing) {
      if (name === 'loc' || name === 'url' || name === 'sitemap') return `malformed XML: empty <${name}/> at offset ${m.index}`;
      if (!top && root === null) { root = name; continue; }
      return `malformed XML: unexpected <${name}/> at offset ${m.index}`;
    }
    if (!top) {
      if (root !== null) return `malformed XML: second root <${name}> at offset ${m.index}`;
      if (name !== 'urlset' && name !== 'sitemapindex') return 'malformed XML: no <urlset> or <sitemapindex> root element';
      root = name;
    } else if (name === 'loc') {
      if (top.name !== 'url' && top.name !== 'sitemap') return `malformed XML: <loc> outside <url>/<sitemap> at offset ${m.index}`;
      locStart = m.index + m[0].length;
    } else if (name === 'urlset' || name === 'sitemapindex') {
      return `malformed XML: nested <${name}> at offset ${m.index}`;
    }
    stack.push({ name, locs: 0 });
  }
  if (root === null) return 'malformed XML: no <urlset> or <sitemapindex> root element';
  if (stack.length > 0) return `malformed XML: <${stack[stack.length - 1].name}> is never closed (truncated file?)`;
  return null;
}

/** Thrown when a sitemap listed in the index cannot be read as a valid sitemap. */
export class SitemapInconclusiveError extends Error {
  /** @param {Array<{ name: string; cause: string }>} problems */
  constructor(problems) {
    super(
      `INCONCLUSIVE: ${problems.length} sitemap(s) listed in the sitemap index are unreadable, so the ` +
        `measurement would silently drop their URLs:\n` +
        problems.map((p) => `  ${p.name}: ${p.cause}`).join('\n'),
    );
    this.name = 'SitemapInconclusiveError';
    this.problems = problems;
  }
}

function extractLocs(xml) {
  const out = [];
  const re = /<loc>\s*([^<\s][^<]*?)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) out.push(flatString(m[1].trim()));
  return out;
}

function urlToCanonicalPath(url) {
  try {
    const u = new URL(url);
    let p = u.pathname || '/';
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    return p;
  } catch {
    return null;
  }
}

function sitemapNameFromUrl(url) {
  const last = url.split('/').filter(Boolean).pop();
  return last || url;
}

async function fetchAllSitemaps() {
  const localIndexPath = join(DIST, 'sitemap.xml');
  let indexXml;
  let isLocal = false;
  try {
    await access(localIndexPath);
    indexXml = await readFile(localIndexPath, 'utf-8');
    isLocal = true;
    process.stderr.write(`[audit-bfs-depth] Reading local sitemap index ${relative(ROOT, localIndexPath)}\n`);
  } catch {
    const indexUrl = `${HOST}/sitemap.xml`;
    process.stderr.write(`[audit-bfs-depth] Fetching index ${indexUrl}\n`);
    indexXml = await fetchText(indexUrl);
  }
  const indexProblem = describeSitemapProblem(indexXml);
  if (indexProblem) throw new SitemapInconclusiveError([{ name: 'sitemap.xml', cause: `sitemap index malformed: ${indexProblem}` }]);
  const childUrls = extractLocs(indexXml).filter((u) => /\.xml(\?|$)/i.test(u));
  if (childUrls.length === 0) {
    throw new Error('Sitemap index returned zero <loc> entries — refusing to continue.');
  }
  process.stderr.write(`[audit-bfs-depth] Index lists ${childUrls.length} child sitemaps\n`);

  /** @type {Map<string, Set<string>>} */
  const sitemapsToUrls = new Map();
  /** @type {Map<string, string>} */
  const canonicalToOriginal = new Map();

  /** @type {Array<{ name: string; cause: string }>} */
  const problems = [];
  for (const childUrl of childUrls) {
    const name = sitemapNameFromUrl(childUrl);
    let xml;
    if (isLocal) {
      // Listed in the index but unreadable/absent: INCONCLUSIVE, never skipped
      // (a sitemap NOT listed in the index is never reached by this loop).
      try {
        xml = await readFile(join(DIST, name), 'utf-8');
      } catch (e) {
        // Exception: a corpus-published article sitemap is served by the Worker
        // from R2 and lists pages this dist never holds, so its absence here is
        // the expected state; its URLs are not this build's to measure.
        if (e.code === 'ENOENT' && isExternallyServedSitemapFile(name)) {
          process.stderr.write(`[audit-bfs-depth]   ${name}: served by the edge from R2 for the corpus, absent from dist by design, skipped\n`);
          continue;
        }
        problems.push({ name, cause: `listed in the index but not readable in local dist (${e.code ?? e.message})` });
        continue;
      }
    } else {
      try {
        xml = await fetchText(childUrl);
      } catch (e) {
        throw new Error(`Failed to fetch child sitemap ${childUrl}: ${e.message}`);
      }
    }
    const problem = describeSitemapProblem(xml);
    if (problem) {
      problems.push({ name, cause: problem });
      continue;
    }
    const pages = extractLocs(xml).filter((u) => !/\.xml(\?|$)/i.test(u)); // exclude nested sitemap entries
    // Article and video pages are served from R2 and are never in this dist:
    // the walk cannot open them, so they are not this build's to measure (same
    // rule as the absent corpus sitemaps above).
    const locs = pages.filter((u) => !isExternallyServedUrl(u));
    if (locs.length < pages.length) {
      process.stderr.write(`[audit-bfs-depth]   ${name}: ${pages.length - locs.length}/${pages.length} URL(s) served by the edge from R2, not measured\n`);
      if (locs.length === 0) continue;
    }
    const set = new Set();
    for (const u of locs) {
      const p = urlToCanonicalPath(u);
      if (!p) continue;
      set.add(p);
      if (!canonicalToOriginal.has(p)) canonicalToOriginal.set(p, u);
    }
    sitemapsToUrls.set(name, set);
  }
  if (problems.length > 0) throw new SitemapInconclusiveError(problems);
  return { sitemapsToUrls, canonicalToOriginal };
}

// ---------------------------------------------------------------------------
// BFS-with-depth over dist/. Returns Map<canonicalPath, depth>.
// ---------------------------------------------------------------------------

// Everything this returns is stored in a Map/Set that lives for the whole BFS
// walk, while `href` is a regex capture slicing INTO the megabyte-sized HTML
// document it was scraped from. Flattening here — the one boundary whose
// output is long-lived — is what stops each retained path from pinning its
// whole source page in the heap (issue #7419, rationale in
// scripts/lib/flat-string.mjs).
function normaliseInternalPath(href) {
  return flatString(normaliseInternalPathRaw(href));
}

function normaliseInternalPathRaw(href) {
  if (!href) return null;
  let h = href.trim();
  if (!h) return null;
  const hash = h.indexOf('#');
  if (hash >= 0) h = h.slice(0, hash);
  const q = h.indexOf('?');
  if (q >= 0) h = h.slice(0, q);
  if (!h) return null;
  if (/^https?:\/\//i.test(h)) {
    try {
      const u = new URL(h);
      const allowedHosts = new Set(['frontaliereticino.ch', 'www.frontaliereticino.ch']);
      if (!allowedHosts.has(u.host.toLowerCase())) return null;
      let p = u.pathname || '/';
      if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
      return p;
    } catch {
      return null;
    }
  }
  if (h.startsWith('/')) {
    if (h.startsWith('//')) return null;
    let p = h;
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    return p;
  }
  return null;
}

async function resolvePathToDistFile(path) {
  if (path === '/' || path === '') {
    const indexFile = join(DIST, 'index.html');
    try { await access(indexFile); return indexFile; } catch { return null; }
  }
  const rel = path.replace(/^\/+/, '');
  const a = join(DIST, rel, 'index.html');
  try { await access(a); return a; } catch { /* fall through */ }
  const b = join(DIST, `${rel}.html`);
  try { await access(b); return b; } catch { return null; }
}

// Quote-flexible: PR #478 baked `removeAttributeQuotes` upstream, so single-token
// attribute values lose their quotes in dist/ (`name=robots`, `content=noindex`).
// Parse one meta tag at a time instead of using a cross-attribute lookahead:
// that keeps `name` and `content` on the same element, supports either order,
// and stops an unquoted value before the tag-closing slash.
const META_TAG_RE = /<meta\b[^>]*>/gi;
const META_ATTRIBUTE_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/g;

function robotsContent(html) {
  for (const match of html.matchAll(META_TAG_RE)) {
    const attributes = new Map();
    for (const attribute of match[0].slice(5, -1).matchAll(META_ATTRIBUTE_RE)) {
      const name = attribute[1].toLowerCase();
      if (!attributes.has(name)) attributes.set(name, attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
    }
    if (attributes.get('name')?.trim().toLowerCase() === 'robots') return attributes.get('content') ?? '';
  }
  return '';
}

function robotsDirectives(html) {
  return robotsContent(html).toLowerCase().split(/[\s,]+/).filter(Boolean);
}

function htmlHasNoindex(html) {
  return robotsDirectives(html).includes('noindex');
}

/**
 * `noindex,follow` is deliberately crawlable: pagination pages use it to
 * leave the index while still carrying the links to their sitemap-listed
 * items. The BFS must stop only at an explicit `nofollow` barrier; treating
 * every noindex page as a wall made the 2026-10-24 pagination policy orphan
 * thousands of otherwise linked events, jobs, fuel pages and locale variants.
 */
function htmlHasNofollow(html) {
  return robotsDirectives(html).includes('nofollow');
}

function extractAnchorHrefs(html) {
  const out = [];
  const tagRe = /<a\b[^>]*\shref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const href = m[2] ?? m[3] ?? m[4];
    if (typeof href === 'string') out.push(href);
  }
  return out;
}

async function bfsWithDepth() {
  const startFile = await resolvePathToDistFile('/');
  if (!startFile) {
    throw new Error(`BFS start node missing: ${join(DIST, 'index.html')} does not exist.`);
  }
  /** @type {Map<string, number>} */
  const depthOf = new Map();
  // Frontier holds bare path strings, not {path, depth} wrapper objects —
  // depth is looked up from `depthOf` (which already stores it) when a node
  // is dequeued. At dist/'s real scale (millions of pages) the wrapper
  // objects were an extra allocation per discovered path on top of the Map
  // entry already holding the same data, contributing to the heap OOM this
  // audit hit in the CI light pool (see workflow comment for the pool-
  // placement fix — that's the primary OOM cause; this is a secondary,
  // zero-behavior-change memory reduction).
  /** @type {string[]} */
  const frontier = ['/'];
  depthOf.set('/', 0);
  // Index cursor instead of `frontier.shift()`: shift() is O(n) per call (it
  // copies down the whole remaining backing array), so draining a frontier of
  // N reachable paths costs O(n²) total — at dist/'s scale (millions of
  // pages) that's the dominant cost behind this audit's ~900s runtime and
  // eventual heap OOM (repeated large-array reallocation under GC pressure).
  // The frontier only ever grows (nothing is spliced out), so an
  // append-and-advance cursor is behaviorally identical, O(1) per dequeue.
  let cursor = 0;

  while (cursor < frontier.length) {
    const cur = frontier[cursor++];
    const depth = depthOf.get(cur);
    const file = await resolvePathToDistFile(cur);
    if (!file) continue;
    let html;
    try { html = await readFile(file, 'utf8'); } catch { continue; }
    if (htmlHasNofollow(html)) continue; // an explicit nofollow page is a graph barrier
    const hrefs = extractAnchorHrefs(html);
    for (const href of hrefs) {
      const p = normaliseInternalPath(href);
      if (!p) continue;
      if (depthOf.has(p)) continue; // already visited at lower-or-equal depth (BFS)
      depthOf.set(p, depth + 1);
      frontier.push(p);
    }
  }
  return depthOf;
}

// ---------------------------------------------------------------------------
// Aggregate per sitemap.
// ---------------------------------------------------------------------------

function computePerSitemap(sitemapsToUrls, depthOf, canonicalToOriginal) {
  /** @type {Record<string, { total: number; reached: number; atDepthGtMax: number; deepest: number; examples: Array<{ url: string; depth: number | 'unreachable' }> }>} */
  const perSitemap = {};
  for (const [name, urls] of [...sitemapsToUrls.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    let reached = 0;
    let deepest = 0;
    /** @type {Array<{ url: string; depth: number | 'unreachable' }>} */
    const offenders = [];
    for (const p of urls) {
      const d = depthOf.has(p) ? depthOf.get(p) : Infinity;
      if (Number.isFinite(d)) {
        reached++;
        if (d > deepest) deepest = d;
      }
      if (d > MAX_DEPTH) {
        offenders.push({ url: canonicalToOriginal.get(p) || p, depth: Number.isFinite(d) ? d : 'unreachable' });
      }
    }
    offenders.sort((a, b) => {
      const ai = a.depth === 'unreachable' ? Infinity : a.depth;
      const bi = b.depth === 'unreachable' ? Infinity : b.depth;
      return bi - ai;
    });
    perSitemap[name] = {
      total: urls.size,
      reached,
      atDepthGtMax: offenders.length,
      deepest,
      examples: offenders.slice(0, LIMIT),
      // Internal field used for regression dump only — not serialized to the
      // baseline JSON. Carries the FULL offender list so CI can dump every
      // offending URL on regression.
      offendersList: offenders,
    };
  }
  return perSitemap;
}

function printTable(perSitemap) {
  const header = `${'Sitemap'.padEnd(40)} ${'Total'.padStart(7)} ${'Reached'.padStart(8)} ${`>${MAX_DEPTH}`.padStart(7)} ${'Deepest'.padStart(8)}`;
  console.log(header);
  console.log('-'.repeat(header.length));
  let totals = { total: 0, reached: 0, gt: 0 };
  const entries = Object.entries(perSitemap).filter(([n]) => !FEATURE_FILTER || n.includes(String(FEATURE_FILTER)));
  for (const [name, row] of entries) {
    console.log(`${name.padEnd(40)} ${String(row.total).padStart(7)} ${String(row.reached).padStart(8)} ${String(row.atDepthGtMax).padStart(7)} ${String(row.deepest).padStart(8)}`);
    totals.total += row.total;
    totals.reached += row.reached;
    totals.gt += row.atDepthGtMax;
  }
  console.log('-'.repeat(header.length));
  console.log(`${'TOTAL'.padEnd(40)} ${String(totals.total).padStart(7)} ${String(totals.reached).padStart(8)} ${String(totals.gt).padStart(7)}`);
  for (const [name, row] of entries) {
    if (row.atDepthGtMax === 0) continue;
    console.log(`\n# ${name} — top ${Math.min(LIMIT, row.examples.length)} URLs at depth > ${MAX_DEPTH}`);
    for (const ex of row.examples) console.log(`  depth=${String(ex.depth).padStart(3)}  ${ex.url}`);
  }
}

// maxDeltaPp caps the relative term: a sitemap already ~75% below crawl depth
// would otherwise tolerate +11pp from relPct alone (a silent indexability
// regression). With the cap the worst-case slack is maxDeltaPp + absPp.
export const DEFAULT_BFS_TOL = { relPct: 15, absPp: 5, minAbsDelta: 20, maxDeltaPp: 8 };

// Item 2 hard-fail (#1095): a brand-new sitemap shard has no baseline entry so
// the per-shard rate ratchet cannot judge it. Without this gate an entire new
// content tier shipping 100% below crawl depth would only WARN and then get
// "floored" into the next rebaseline — buried state accepted forever (zero
// organic traffic on that tier). We hard-fail a non-baseline shard only when it
// is overwhelmingly buried AND carries enough URLs to be a real tier (not a
// 1-2 URL fluke). The thresholds are deliberately conservative so a legit new
// tier with a shallow hub link path never trips them: a new shard is expected
// to be reachable, so ≥90% buried over ≥minAbsDelta URLs is a genuine bug, not
// organic noise.
export const NEW_SHARD_BURIED_RATE_FAIL = 90; // percent of URLs below crawl depth

/**
 * Pure decision core of the BFS-depth ratchet. Compares the current per-sitemap
 * roll-up against a baseline and classifies each shard. No I/O, no process.exit
 * — returns structured results the CLI turns into logs + exit codes. Exported so
 * the rate-gate AND the new-shard hard-fail are unit-testable (issue #1095).
 *
 * @param {object} args
 * @param {Record<string, { total: number; atDepthGtMax: number; deepest: number }>} args.perSitemap
 * @param {object} args.baseline  parsed baseline JSON ({ mode|version, perSitemap, tolerance })
 * @param {{ relPct: number; absPp: number; minAbsDelta: number; maxDeltaPp: number }} [args.tol]
 * @param {number} [args.sampleRate=1]  explicit sample scale for CLI reports;
 *   unit callers stay deterministic even when the process has report sampling env.
 * @returns {{
 *   regressions: Array<{ name: string; prev: number; current: number; deepest: number; prevRate?: number; curRate?: number; rateCap?: number }>,
 *   unbaselined: Array<{ name: string; atDepthGtMax: number; ratePct: number }>,
 *   buriedNewShards: Array<{ name: string; atDepthGtMax: number; total: number; ratePct: number }>
 * }}
 */
export function evaluateBfsGate({ perSitemap, baseline, tol, sampleRate = 1 }) {
  const isRate = baseline?.mode === 'rate' || Number(baseline?.version) >= 2;
  const resolvedTol = { ...DEFAULT_BFS_TOL, ...(tol ?? baseline?.tolerance ?? {}) };
  const regressions = [];
  const unbaselined = [];
  const buriedNewShards = [];
  for (const [name, row] of Object.entries(perSitemap)) {
    const prev = baseline?.perSitemap?.[name];
    if (!prev) {
      // A brand-new sitemap shard has no baseline entry, so the rate ratchet
      // can't judge it (same in v1). Surface ones that ship buried URLs as a
      // NON-gating warning so an entirely-buried new content tier doesn't slip
      // in silently — it gets registered (and floored) on the next rebaseline.
      if (row.atDepthGtMax > 0) {
        const ratePct = row.total ? Number((row.atDepthGtMax / row.total * 100).toFixed(2)) : 0;
        unbaselined.push({ name, atDepthGtMax: row.atDepthGtMax, ratePct });
        // Item 2 (#1095): hard-fail an overwhelmingly-buried new tier so it can
        // never be silently floored into the baseline as "accepted buried".
        if (ratePct >= NEW_SHARD_BURIED_RATE_FAIL && row.atDepthGtMax >= resolvedTol.minAbsDelta) {
          buriedNewShards.push({ name, atDepthGtMax: row.atDepthGtMax, total: row.total, ratePct });
        }
      }
      continue;
    }
    const prevOff = Number(prev.atDepthGtMax ?? 0);
    if (isRate) {
      // Rate-ratchet: fail only when the share below crawl depth genuinely
      // worsens (beyond tolerance) AND the offender count grows meaningfully.
      // Organic URL growth keeps the rate flat → no regression.
      const curRate = row.total ? (row.atDepthGtMax / row.total * 100) : 0;
      const prevRate = Number(prev.ratePct ?? (Number(prev.total ?? 0) ? prevOff / Number(prev.total) * 100 : 0));
      const rateCap = prevRate + Math.min(prevRate * resolvedTol.relPct / 100, resolvedTol.maxDeltaPp) + resolvedTol.absPp;
      // Denominator-shrink (corpus contraction) is INTENTIONALLY not gated here,
      // same as the orphan-pages gate (see audit-orphan-pages-in-sitemaps.mjs).
      // If `total` drops (pages de-indexed/removed) while `atDepthGtMax` stays
      // flat, curRate spikes purely from the smaller denominator, but the count
      // floor (`atDepthGtMax > prevOff + minAbsDelta`) stays false → pass. A pure
      // shrink buries NO new URL, so it adds zero crawl-budget waste; the harm
      // metric is the ABSOLUTE buried count, unchanged. The count floor is
      // denominator-independent, so every REAL regression above the noise floor
      // still fires regardless of `total` (contraction only makes the rate side
      // MORE likely to fire). Gating a bare rate spike from contraction would
      // deploy-block legitimate corpus shrink — a new organic false-fail, the
      // class #1604 removed. (Verified deferred-item #3, #1605.)
      // Cap saturo: sopra ~87% di rate a baseline il cap calcolato supera il
      // 100%, quindi `curRate > rateCap` non può MAI essere vero e lo shard
      // diventa immune — anche seppellendo il 100% delle sue URL. Misurato su
      // 4 shard reali (comuni-frontiera 95% → cap 108%, weather e
      // weather-alerts 88,89% → 101,89%, health-facilities 88,99% → 101,99%).
      // In quel regime il segnale utile è il CONTEGGIO: le pagine appena
      // sepolte, che la seconda condizione già misura. Non è un rilassamento —
      // rende gated ciò che prima passava sempre; il floor +minAbsDelta resta
      // in AND, quindi la crescita organica sotto il rumore continua a passare.
      const capSaturated = rateCap >= 100;
      const countGrew = extrapolateSampledCount(row.atDepthGtMax, sampleRate) > prevOff + resolvedTol.minAbsDelta;
      if (countGrew && (capSaturated || evaluateSampledRate({
        offenders: row.atDepthGtMax, scanned: row.total, sampleRate, rateCap, label: name,
      }).exceeds)) {
        regressions.push({ name, prev: prevOff, current: row.atDepthGtMax, deepest: row.deepest, prevRate: Number(prevRate.toFixed(3)), curRate: Number(curRate.toFixed(3)), rateCap: Number(rateCap.toFixed(3)) });
      }
    } else if (row.atDepthGtMax > prevOff) {
      // Legacy v1 absolute-count ratchet (un-migrated baseline).
      regressions.push({ name, prev: prevOff, current: row.atDepthGtMax, deepest: row.deepest });
    }
  }
  return { regressions, unbaselined, buriedNewShards };
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------

async function main() {
  const { sitemapsToUrls, canonicalToOriginal } = await fetchAllSitemaps();
  process.stderr.write(`[audit-bfs-depth] BFS-walking dist/ from /\n`);
  const depthOf = await bfsWithDepth();
  process.stderr.write(`[audit-bfs-depth] Visited ${depthOf.size} reachable paths\n`);

  const perSitemap = computePerSitemap(sitemapsToUrls, depthOf, canonicalToOriginal);

  // Flatten per-sitemap offenders into a single list for the shared report
  // schema. Each offender carries its source sitemap as `feature` so the
  // breakdown matches the human stdout table. Sort worst (deepest) first.
  /** @type {Array<{path:string, feature:string, metric:number|string, ratio:null, sitemap:string, depth:number|string}>} */
  const flatOffenders = [];
  /** @type {Record<string, number>} */
  const byFeatureForReport = {};
  for (const [name, row] of Object.entries(perSitemap)) {
    const list = row.offendersList || [];
    byFeatureForReport[name] = list.length;
    for (const o of list) {
      flatOffenders.push({
        path: o.url,
        feature: name,
        metric: o.depth,
        ratio: null,
        sitemap: name,
        depth: o.depth,
      });
    }
  }
  flatOffenders.sort((a, b) => {
    const av = a.depth === 'unreachable' ? Infinity : Number(a.depth);
    const bv = b.depth === 'unreachable' ? Infinity : Number(b.depth);
    return bv - av;
  });

  const writeReport = (passed, baselineDelta) => writeAuditReport({
    audit: 'max-bfs-depth',
    passed,
    threshold: { metric: 'depth', value: MAX_DEPTH, comparator: '<=' },
    baselineFile: relBaseline(typeof BASELINE_PATH === 'string' ? BASELINE_PATH : null),
    baselineDelta,
    offenders: flatOffenders,
    byFeature: byFeatureForReport,
    extra: { perSitemapSummary: Object.fromEntries(Object.entries(perSitemap).map(([n, r]) => [n, { total: r.total, reached: r.reached, atDepthGtMax: r.atDepthGtMax, deepest: r.deepest }])) },
  });

  if (MODE_JSON) {
    process.stdout.write(JSON.stringify({ maxDepth: MAX_DEPTH, perSitemap }, null, 2) + '\n');
  } else {
    printTable(perSitemap);
  }

  // Strip examples for the baseline-shape report (kept lean). `ratePct` is the
  // share of a sitemap's URLs sitting below crawl depth — the metric the
  // rate-ratchet gates on, so organic URL growth (which adds offenders AND
  // total in lockstep) keeps the rate flat instead of failing the build.
  const perSitemapForBaseline = {};
  for (const [name, row] of Object.entries(perSitemap)) {
    perSitemapForBaseline[name] = {
      total: row.total,
      reached: row.reached,
      atDepthGtMax: row.atDepthGtMax,
      ratePct: row.total ? Number((row.atDepthGtMax / row.total * 100).toFixed(4)) : 0,
      deepest: row.deepest,
    };
  }

  if (WRITE_BASELINE_PATH && typeof WRITE_BASELINE_PATH === 'string') {
    const baseline = {
      version: 2,
      mode: 'rate',
      generatedAt: new Date().toISOString(),
      maxDepth: MAX_DEPTH,
      tolerance: DEFAULT_BFS_TOL,
      perSitemap: perSitemapForBaseline,
      _comment:
        'Rate-based baseline for audit-bfs-depth.mjs. The hard rule is unchanged: ' +
        'URLs must be reachable within ' + MAX_DEPTH + ' hops of /. This ratchet tracks ' +
        'the SHARE (atDepthGtMax/total) of each sitemap below crawl depth, so organic ' +
        'URL growth at the existing pagination depth keeps the rate flat and does NOT ' +
        'fail the build. A sitemap fails only when its rate exceeds ' +
        'baseRate*(1+relPct/100)+absPp AND its offender count grows by more than ' +
        'minAbsDelta — i.e. a real internal-link regression burying previously-shallow ' +
        'URLs (Ahrefs/Googlebot would flag them as orphan). Fix via internal links from ' +
        'a hub at depth ≤ ' + (MAX_DEPTH - 1) + ', never noindex. Rates must only DECREASE.',
    };
    const outPath = resolvePath(WRITE_BASELINE_PATH);
    // Carry `reason` fields across the rebaseline (#5545). Every entry above
    // is rebuilt from the current measurement, so without this a justification
    // written into the baseline survives exactly until the next
    // `npm run audit:max-bfs-depth:rebaseline` and the whole justification
    // mechanism becomes vacuous after one run — the failure mode where a gate
    // stays green because it no longer has anything to read. Reasons are NOT
    // carried onto an entry whose rate got worse: the justification was
    // written about a specific number and has to be re-argued, not inherited.
    try {
      const previous = JSON.parse(await readFile(outPath, 'utf8'));
      const { carried, dropped } = carryForwardReasons({
        previousPerSitemap: previous?.perSitemap,
        nextPerSitemap: perSitemapForBaseline,
      });
      if (carried.length > 0) {
        process.stderr.write(`[audit-bfs-depth] carried ${carried.length} baseline reason(s) forward\n`);
      }
      for (const d of dropped) {
        process.stderr.write(
          `[audit-bfs-depth] DROPPED the reason on ${d.name}: rate ${d.from}% → ${d.to}%. ` +
            'The justification described the old number — re-argue it, do not paste it back.\n',
        );
      }
    } catch {
      // No previous baseline at this path (first seed) — nothing to carry.
    }
    await writeFile(outPath, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
    process.stderr.write(`\n→ wrote baseline to ${relative(ROOT, outPath)}\n`);
  }

  if (BASELINE_PATH && typeof BASELINE_PATH === 'string') {
    const inPath = resolvePath(BASELINE_PATH);
    let baseline;
    try {
      baseline = JSON.parse(await readFile(inPath, 'utf8'));
    } catch (err) {
      console.error(`\nFAIL: baseline file ${relative(ROOT, inPath)} could not be read: ${err.message}`);
      console.error('   Generate one first with --write-baseline=' + relative(ROOT, inPath));
      process.exit(2);
    }
    if (Number(baseline.maxDepth) !== MAX_DEPTH) {
      console.error(`\nFAIL: baseline maxDepth=${baseline.maxDepth} ≠ run maxDepth=${MAX_DEPTH}.`);
      console.error('   The two settings produce non-comparable counts. Either pass');
      console.error(`   --max-depth=${baseline.maxDepth} or rebaseline with the new value.`);
      process.exit(2);
    }
    // #5545 report half: the per-sitemap ratchet judges each shard against its
    // OWN baseline, so it can never say anything about the baseline itself.
    // Print the high end on every gated run — non-gating here (the gating half
    // is the static check in tests/seo/bfs-baseline-justification.test.ts,
    // which runs at PR time, i.e. when a high baseline would be REGISTERED,
    // rather than post-deploy once it has already shipped).
    const justification = evaluateBaselineJustification({ baseline });
    if (justification.high.length > 0) {
      process.stderr.write('\n' + formatHighBaselineReport(justification).join('\n') + '\n');
      process.stderr.write(
        'A high baseline is an assertion that the majority of a family is unreachable and that this is fine.\n' +
          'Entries marked UNJUSTIFIED carry no written reason — see scripts/lib/bfsBaselineJustification.mjs.\n',
      );
    }

    const { regressions, unbaselined, buriedNewShards } = evaluateBfsGate({ perSitemap, baseline, sampleRate: SAMPLE_RATE });
    if (unbaselined.length > 0) {
      process.stderr.write(`\n[audit-bfs-depth] WARNING (non-gating): ${unbaselined.length} sitemap shard(s) not in baseline ship URLs below crawl depth — rebaseline to register (and floor) them:\n`);
      for (const u of unbaselined.sort((a, b) => b.ratePct - a.ratePct)) {
        process.stderr.write(`  ${u.name}: ${u.atDepthGtMax} URLs > depth ${MAX_DEPTH} (${u.ratePct}%)\n`);
      }
    }
    // Item 2 hard-fail (#1095): a new, un-baselined shard that is overwhelmingly
    // buried (≥ NEW_SHARD_BURIED_RATE_FAIL% of ≥ minAbsDelta URLs below crawl
    // depth) is a genuine indexability hole, not organic noise. Block the build
    // so it can never be silently floored into the baseline as "accepted buried".
    if (buriedNewShards.length > 0) {
      console.error('\n══════════════════════════════════════════════════════════════════════');
      console.error('FAIL: new sitemap shard ships an entire content tier below crawl depth');
      console.error('══════════════════════════════════════════════════════════════════════');
      console.error('');
      console.error('A brand-new sitemap shard has no baseline entry, so the rate ratchet');
      console.error('cannot judge it. These shards ship the OVERWHELMING majority of their');
      console.error(`URLs at BFS depth > ${MAX_DEPTH} from / — effectively orphan from`);
      console.error('Ahrefs/Googlebot, which cap crawl depth. Floored into the next');
      console.error('baseline they would be accepted buried forever (zero organic traffic).');
      console.error('');
      for (const b of buriedNewShards.sort((a, c) => c.ratePct - a.ratePct)) {
        const full = perSitemap[b.name]?.offendersList || [];
        console.error(`  ${b.name}: ${b.atDepthGtMax}/${b.total} URLs (${b.ratePct}%) at depth > ${MAX_DEPTH}`);
        for (const o of full) console.error(`    depth=${o.depth}  ${o.url}`);
      }
      console.error('');
      console.error('How to fix');
      console.error('----------');
      console.error(`Link this tier's URLs from a hub page at depth ≤ ${MAX_DEPTH - 1} so real`);
      console.error('crawlers reach them, then rebuild. Per CLAUDE.md non-negotiable #5:');
      console.error('orphans are fixed via internal links, never noindex, never by');
      console.error('flooring the buried state into the baseline.');
      await writeReport(false, { before: 0, after: buriedNewShards.reduce((s, b) => s + b.atDepthGtMax, 0), regression: buriedNewShards.reduce((s, b) => s + b.atDepthGtMax, 0) });
      process.exit(1);
    }
    if (regressions.length > 0) {
      console.error('\n══════════════════════════════════════════════════════════════════════');
      console.error('FAIL: BFS-depth gate REGRESSED');
      console.error('══════════════════════════════════════════════════════════════════════');
      console.error('');
      console.error('Why this gate exists');
      console.error('--------------------');
      console.error(`URLs at BFS depth > ${MAX_DEPTH} from / are effectively orphan from`);
      console.error('Ahrefs/Googlebot perspective: real crawlers cap their crawl depth.');
      console.error('Even if the URL is technically reachable via deep pagination,');
      console.error('search engines will not credit it with internal-link equity.');
      console.error('');
      console.error('What just happened');
      console.error('------------------');
      for (const r of regressions) {
        if (r.curRate != null) {
          console.error(`  ${formatRegressedFeature({ feature: r.name, count: r.current, max: r.prev, rate: r.curRate, maxRate: r.rateCap }, SAMPLE_RATE)} — deepest now ${r.deepest}`);
        } else {
          console.error(`  ${formatRegressedFeature({ feature: r.name, count: r.current, max: r.prev }, SAMPLE_RATE)} URL(s) at depth > ${MAX_DEPTH}, deepest now ${r.deepest}`);
        }
      }
      console.error('');
      // Dump ALL offenders for each regressed sitemap so the CI log alone is
      // enough to diagnose without downloading the dist artifact.
      for (const r of regressions) {
        const full = perSitemap[r.name]?.offendersList || [];
        console.error(`Full offender list for sitemap ${formatRegressedFeature({ feature: r.name, count: r.current, max: r.prev }, SAMPLE_RATE)} at depth > ${MAX_DEPTH}:`);
        for (const o of full) {
          console.error(`  depth=${o.depth}  ${o.url}`);
        }
        console.error('');
      }
      console.error('How to fix');
      console.error('----------');
      console.error('1. Run locally to see the offending URLs:');
      console.error(`     node scripts/audit-bfs-depth.mjs --limit=50`);
      console.error('');
      console.error('2. For each regressed sitemap, identify which hub page should');
      console.error(`   link the buried URLs at depth ≤ ${MAX_DEPTH - 1}. Add the links and rebuild.`);
      console.error('   Common pattern: replace compact pagination ("1, current, last") with');
      console.error('   a full page navigator linking every page-N from the section index.');
      console.error('');
      console.error('3. After lowering the count, regenerate the baseline:');
      console.error('     npm run build && \\');
      console.error('       npm run audit:max-bfs-depth:rebaseline');
      console.error('   Commit the new baseline JSON together with the linking change.');
      console.error('');
      console.error('4. The baseline number must only ever DECREASE. Per CLAUDE.md');
      console.error('   non-negotiable rule #5: orphans are fixed via internal links,');
      console.error('   never noindex.');
      const regressionTotal = regressions.reduce((sum, r) => sum + (r.current - r.prev), 0);
      const beforeTotal = regressions.reduce((sum, r) => sum + r.prev, 0);
      const afterTotal = regressions.reduce((sum, r) => sum + r.current, 0);
      await writeReport(false, { before: beforeTotal, after: afterTotal, regression: regressionTotal });
      process.exit(1);
    }
    process.stderr.write('[audit-bfs-depth] ratchet OK — no regression\n');
    await writeReport(true, null);
    return;
  }
  // No baseline check requested — still emit a report so artifact diffs work.
  await writeReport(flatOffenders.length === 0, null);
}

// Only crawl + gate when run as a CLI. Importing this module (e.g. the unit
// tests for `evaluateBfsGate`) must NOT trigger the live sitemap fetch / BFS.
const invokedDirectly = (() => {
  // Entrypoint canonico, non suffisso del path (#7292): `endsWith` diceva true
  // per QUALUNQUE entrypoint il cui `argv[1]` finisse con questo nome di file;
  // `realpathSync` copre l'invocazione via symlink, dove `argv[1]` e' il link.
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (invokedDirectly) {
  main().catch((err) => {
    if (err instanceof SitemapInconclusiveError) {
      console.error(`\n[audit-bfs-depth] ${err.message}`);
      console.error('Exit 2 = INCONCLUSIVE (not a pass, not a regression): fix the dist/sitemap input and re-run.');
      process.exit(2);
    }
    console.error('audit-bfs-depth crashed:', err.stack || err.message);
    process.exit(2);
  });
}

// ---------------------------------------------------------------------------
// Internal exports for tests. (Node ignores these when invoked as a script;
// they're only reachable via dynamic import(), which the `invokedDirectly`
// guard above keeps side-effect-free.) Mirrors the `__test` surface of
// audit-orphan-pages-in-sitemaps.mjs, the sibling walking the same graph.
// ---------------------------------------------------------------------------

export const __test = {
  bfsWithDepth,
  extractAnchorHrefs,
  extractLocs,
  htmlHasNoindex,
  htmlHasNofollow,
  normaliseInternalPath,
  resolvePathToDistFile,
};
