#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * audit-orphan-pages-in-sitemaps.mjs
 *
 * Detect "orphaned pages in sitemaps" — URLs listed in any of the live
 * sitemap-*.xml files but not reachable via internal-link traversal from
 * the homepage `/`. Semrush flags these (currently ~4,936 on
 * frontaliereticino.ch) because they consume crawl budget without site-
 * structure support and tend to rank worse.
 *
 * --------------------------------------------------------------------------
 * Pipeline
 * --------------------------------------------------------------------------
 * 1. Fetch sitemap.xml index from https://frontaliereticino.ch/sitemap.xml
 *    and follow every <sitemap><loc> child it lists. 30s timeout per fetch;
 *    failures are LOUD (no silent skips — a missing sitemap is a real bug).
 * 2. Parse <loc> entries from each child sitemap into:
 *      sitemapsToUrls: Map<sitemapName, Set<canonicalPath>>
 *    where canonicalPath strips the host, fragments, and normalises
 *    trailing slashes consistently.
 * 3. Build the "linked" set from the LOCAL worktree:
 *      Mode A (preferred): BFS reachability from `/` over dist/**\/*.html.
 *                          Start at dist/index.html, follow every <a href>,
 *                          follow `noindex,follow` pages and stop only at
 *                          explicit `nofollow` pages (the latter are
 *                          crawl-graph dead-ends),
 *                          stop at files that don't exist in dist/. The
 *                          returned set is the reachable subgraph.
 *      Mode B (fallback):  scan source files (App.tsx, components/,
 *                          services/, build-plugins/, scripts/) for
 *                          string/template literals shaped like internal
 *                          paths ('/foo/bar' or `/foo/${slug}`). Approximate;
 *                          used only when dist/ is empty.
 *    Mode A is used automatically when dist/ has ≥ 10 HTML files. Force
 *    Mode B with --source-mode (faster local iteration).
 * 4. Diff: orphans = sitemapUrls \ linkedUrls.
 * 5. Output:
 *      - Stdout table (Sitemap | Total | Orphans | %).
 *      - Top N orphan example URLs per sitemap.
 *      - JSON report at data/orphan-pages-audit.json.
 *      - Baseline at data/orphan-pages-baseline.json (only if missing,
 *        unless --rebaseline).
 *
 * --------------------------------------------------------------------------
 * Caveats
 * --------------------------------------------------------------------------
 * - Mode B is approximate: dynamic href values built at runtime
 *   (e.g. `/${locale}/articles/${slug}`) may underestimate the linked set,
 *   inflating the orphan count. The ratchet baseline shipped from a Mode-B
 *   run is therefore only a stop-gap; once CI runs Mode A on a real dist/,
 *   regenerate via --rebaseline.
 * - Trailing slashes: both `/foo/` and `/foo` are normalised to the
 *   no-trailing-slash form on BOTH sides before set-diffing (so we never
 *   classify a page as orphan due to a slash mismatch).
 * - The `--gate=baseline` ratchet only makes sense in Mode A. The two modes
 *   measure fundamentally different things (graph reachability vs source-
 *   string membership), so cross-mode comparison is meaningless. Invoking
 *   the gate in Mode B exits 1 with a clear error.
 *
 * --------------------------------------------------------------------------
 * CLI flags
 * --------------------------------------------------------------------------
 *   --feature=<name>    Limit output to one sitemap (e.g. --feature=blog
 *                       matches sitemap-blog.xml).
 *   --limit=<n>         Examples per sitemap in stdout (default 20).
 *   --source-mode       Force Mode B even when dist/ is populated.
 *   --out=<path>        Override the JSON report path (default
 *                       data/orphan-pages-audit.json).
 *   --rebaseline        Overwrite data/orphan-pages-baseline.json from this
 *                       run. Use after a deliberate improvement.
 *   --gate=baseline     Compare current run to baseline; exit 1 if any
 *                       sitemap's orphan RATE (orphans/total) regresses beyond
 *                       tolerance AND its orphan count grows by >minAbsDelta.
 *                       Sitemaps absent from the baseline count against a zero
 *                       baseline. Organic URL growth at a flat orphan rate passes.
 *                       Mode A only.
 */

import { readdir, readFile, stat, writeFile, access } from 'node:fs/promises';
import { join, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';
import { writeAuditReport, relBaseline } from './lib/auditReport.mjs';
import { orphanPagesAuditReportPath } from './lib/orphan-pages-report-path.mjs';
import { evaluateSampledRate, extrapolateSampledCount, formatRegressedFeature } from './lib/mixAdjustedRateGate.mjs';
import { flatString } from './lib/flat-string.mjs';
import { isExternallyServedSitemapFile, isExternallyServedUrl } from './lib/externally-served-paths.mjs';

// See audit-text-html-ratio.mjs's identical constant for the rationale.
// Currently dormant here — same validate-dist-postbuild-bfs job as
// audit-bfs-depth.mjs, never sees AUDIT_SAMPLE_RATE — fixed for
// defense-in-depth, closing the PR #4695 review's unconfirmed "likely"
// flag on this exact file.
const SAMPLE_RATE = (() => {
  const v = Number(process.env.AUDIT_SAMPLE_RATE);
  return v > 0 && v <= 1 ? v : 1;
})();

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
// `--dist=<path>` audits an alternate dist/ (same flag as audit-bfs-depth.mjs);
// parsed here because DIST is needed before the generic flag loop below.
const DIST = (() => {
  const a = process.argv.slice(2).find((x) => x.startsWith('--dist='));
  if (!a) return join(ROOT, 'dist');
  const v = a.slice('--dist='.length);
  return isAbsolute(v) ? v : join(ROOT, v);
})();
const DATA_DIR = join(ROOT, 'data');
const HOST = 'https://frontaliereticino.ch';

const argv = process.argv.slice(2);
const args = new Map();
for (const a of argv) {
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    args.set(k, v ?? true);
  }
}

const FEATURE_FILTER = typeof args.get('feature') === 'string' ? args.get('feature') : null;
const LIMIT = Number(args.get('limit') ?? 20);
// Pages named per sitemap in the audit report: enough to act on a red gate without rebuilding dist.
const ORPHANS_LISTED_PER_SITEMAP = 500;
const FORCE_SOURCE_MODE = args.has('source-mode');
// Default di --out: la stessa risoluzione del lettore in
// cathedral-seo-gates-check.mjs (ORPHAN_PAGES_AUDIT_REPORT rispetto alla root
// del repo, altrimenti il report tracciato), da un unico modulo.
const OUT_PATH = args.get('out')
  ? resolvePath(String(args.get('out')))
  : orphanPagesAuditReportPath(ROOT);
const REBASELINE = args.has('rebaseline');
const GATE = args.get('gate'); // string | true | undefined
const GATE_BASELINE = GATE === 'baseline';
const BASELINE_PATH = join(DATA_DIR, 'orphan-pages-baseline.json');

function resolvePath(p) {
  return isAbsolute(p) ? p : join(ROOT, p);
}

// ---------------------------------------------------------------------------
// HTTPS fetch with timeout (no extra deps — node stdlib only).
// ---------------------------------------------------------------------------

function fetchText(url, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'orphan-pages-audit/1.0' } }, (res) => {
      // Follow one redirect if present.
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

// ---------------------------------------------------------------------------
// Sitemap parsing — extracts every <loc> via a non-validating regex. The
// live sitemaps are well-formed XML, so the regex is sufficient and avoids
// adding a parser dependency.
// ---------------------------------------------------------------------------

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
  while ((m = re.exec(xml)) !== null) {
    out.push(flatString(m[1].trim()));
  }
  return out;
}

function urlToCanonicalPath(url) {
  try {
    const u = new URL(url);
    let p = u.pathname || '/';
    // Strip trailing slash from non-root paths.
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
  // Prefer LOCAL dist/sitemap*.xml when available — fetching live sitemaps
  // creates an apples-to-oranges comparison: BFS walks just-built dist/
  // while the sitemap reflects the LAST DEPLOY's data. When data refreshes
  // between deploys add/drop pages, the live sitemap names URLs the local
  // dist no longer emits, surfacing as phantom orphans (deploy-blocking
  // false positives). Only fall back to fetching live when dist/ is empty
  // (e.g. running this audit against the deployed site directly).
  const localIndexPath = join(DIST, 'sitemap.xml');
  let indexXml;
  let isLocal = false;
  try {
    await access(localIndexPath);
    indexXml = await readFile(localIndexPath, 'utf-8');
    isLocal = true;
    process.stderr.write(`[audit] Reading local sitemap index ${localIndexPath}\n`);
  } catch {
    const indexUrl = `${HOST}/sitemap.xml`;
    process.stderr.write(`[audit] Fetching index ${indexUrl}\n`);
    indexXml = await fetchText(indexUrl);
  }
  const indexProblem = describeSitemapProblem(indexXml);
  if (indexProblem) throw new SitemapInconclusiveError([{ name: 'sitemap.xml', cause: `sitemap index malformed: ${indexProblem}` }]);
  const childUrls = extractLocs(indexXml).filter((u) => /\.xml(\?|$)/i.test(u));

  if (childUrls.length === 0) {
    throw new Error('Sitemap index returned zero <loc> entries — refusing to continue.');
  }

  process.stderr.write(`[audit] Index lists ${childUrls.length} child sitemaps\n`);

  /** @type {Map<string, Set<string>>} */
  const sitemapsToUrls = new Map();
  /** @type {Map<string, string>} */
  const canonicalToOriginal = new Map();

  /** @type {Array<{ name: string; cause: string }>} */
  const problems = [];
  // Sequential to be polite to the host.
  for (const childUrl of childUrls) {
    const name = sitemapNameFromUrl(childUrl);
    let xml;
    if (isLocal) {
      // Listed in the index but unreadable/absent: INCONCLUSIVE, never skipped.
      try {
        xml = await readFile(join(DIST, name), 'utf-8');
        process.stderr.write(`[audit]   Reading local ${name} ...\n`);
      } catch (e) {
        // Exception: a corpus-published article sitemap is served by the Worker
        // from R2 and lists pages this dist never holds, so its absence here is
        // the expected state; its URLs are not this build's to measure.
        if (e.code === 'ENOENT' && isExternallyServedSitemapFile(name)) {
          process.stderr.write(`[audit]   ${name}: served by the edge from R2 for the corpus, absent from dist by design, skipped\n`);
          continue;
        }
        problems.push({ name, cause: `listed in the index but not readable in local dist (${e.code ?? e.message})` });
        continue;
      }
    } else {
      process.stderr.write(`[audit]   Fetching ${name} ...\n`);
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
      process.stderr.write(`[audit]   ${name}: ${pages.length - locs.length}/${pages.length} URL(s) served by the edge from R2, not measured\n`);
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
// File-walking helpers.
// ---------------------------------------------------------------------------

async function* walkFiles(dir, predicate) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    // Skip dot-prefixed dirs (debug artifacts, not deployed pages).
    if (entry.isDirectory() && entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(full, predicate);
    } else if (entry.isFile() && predicate(full, entry.name)) {
      yield full;
    }
  }
}

async function distHasEnoughHtml(distRoot = DIST) {
  try {
    await access(distRoot);
  } catch {
    return false;
  }
  let count = 0;
  for await (const _ of walkFiles(distRoot, (_, name) => name.endsWith('.html'))) {
    count += 1;
    if (count >= 10) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Path normalisation — used both when extracting hrefs from HTML and when
// matching against sitemap canonical paths.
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
  // Strip fragments and queries — the sitemap canonical paths don't carry them.
  const hash = h.indexOf('#');
  if (hash >= 0) h = h.slice(0, hash);
  const q = h.indexOf('?');
  if (q >= 0) h = h.slice(0, q);
  if (!h) return null;
  // Absolute URLs to the canonical host.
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
  // Bare leading-slash internal path.
  if (h.startsWith('/')) {
    // Reject protocol-relative ('//foo') and scheme-like prefixes.
    if (h.startsWith('//')) return null;
    let p = h;
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    return p;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Mode A: BFS reachability from `/` over dist/.
// ---------------------------------------------------------------------------

/**
 * Resolve a normalised internal path to a dist HTML file path.
 * Returns null if neither candidate exists.
 *   `/foo/bar` → dist/foo/bar/index.html OR dist/foo/bar.html
 *   `/`        → dist/index.html
 */
async function resolvePathToDistFile(distRoot, path) {
  if (path === '/' || path === '') {
    const indexFile = join(distRoot, 'index.html');
    try {
      await access(indexFile);
      return indexFile;
    } catch {
      return null;
    }
  }
  // Strip leading slash for join.
  const rel = path.replace(/^\/+/, '');
  const candidateA = join(distRoot, rel, 'index.html');
  try {
    await access(candidateA);
    return candidateA;
  } catch {
    /* fall through */
  }
  const candidateB = join(distRoot, `${rel}.html`);
  try {
    await access(candidateB);
    return candidateB;
  } catch {
    return null;
  }
}

// Quote-flexible: PR #478 baked `removeAttributeQuotes` upstream, so single-token
// attribute values lose their quotes in dist/ (`name=robots`, `content=noindex`).
// Keep the parser aligned with audit-bfs-depth: attribute order is arbitrary,
// and an unquoted value ends before the tag-closing slash.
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

function htmlHasNofollow(html) {
  return robotsDirectives(html).includes('nofollow');
}

/**
 * Extract every <a href="..."> from an HTML string. Deliberately ignores
 * <link rel="alternate"> and <link rel="canonical"> — Semrush-style BFS
 * reachability follows only <a> tags (those are the navigable graph).
 */
function extractAnchorHrefs(html) {
  const out = [];
  // Match <a ...> (NOT <link ...>) and capture its href value.
  const tagRe = /<a\b[^>]*\shref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const href = m[2] ?? m[3] ?? m[4];
    if (typeof href === 'string') out.push(href);
  }
  return out;
}

/**
 * BFS reachability from `/` across dist/.
 * Returns { linked, stats }:
 *   linked:        Set of normalised paths visited (i.e. files that exist
 *                  AND were reached via the link graph from `/`).
 *   stats.visited: linked.size
 *   stats.nofollow: count of pages reached but not crawled-through
 *                   (their outgoing links were skipped)
 *   stats.dead:    count of frontier paths whose target file did not exist
 *                  in dist/ (i.e. dangling links — interesting for separate
 *                  diagnostics but not part of the reachable set)
 */
async function bfsReachableFromHome(distRoot) {
  const startFile = await resolvePathToDistFile(distRoot, '/');
  if (!startFile) {
    throw new Error(`BFS start node missing: ${join(distRoot, 'index.html')} does not exist.`);
  }

  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {Set<string>} */
  const enqueued = new Set();
  /** @type {string[]} */
  const frontier = ['/'];
  enqueued.add('/');

  let nofollowCount = 0;
  let deadCount = 0;
  // Index cursor instead of `frontier.shift()`: shift() is O(n) per call (it
  // copies down the whole remaining backing array), so draining a frontier of
  // N reachable paths costs O(n²) total — at dist/'s scale (millions of
  // pages) that's the dominant cost behind this audit's ~900s runtime and
  // eventual heap OOM (repeated large-array reallocation under GC pressure).
  // The frontier only ever grows (nothing is spliced out), so an
  // append-and-advance cursor is behaviorally identical, O(1) per dequeue.
  let cursor = 0;

  while (cursor < frontier.length) {
    const current = frontier[cursor++];
    const file = await resolvePathToDistFile(distRoot, current);
    if (!file) {
      // Dangling internal link — counts as unreachable (nothing to crawl).
      deadCount += 1;
      continue;
    }
    let html;
    try {
      html = await readFile(file, 'utf8');
    } catch {
      deadCount += 1;
      continue;
    }
    // The page exists, so it IS reachable. Record it.
    visited.add(current);
    // `noindex,follow` is intentionally a crawlable pagination/bridge page.
    // Only an explicit nofollow directive makes this node a graph barrier.
    if (htmlHasNofollow(html)) {
      nofollowCount += 1;
      continue;
    }
    const hrefs = extractAnchorHrefs(html);
    for (const href of hrefs) {
      const p = normaliseInternalPath(href);
      if (!p) continue;
      if (enqueued.has(p)) continue;
      enqueued.add(p);
      frontier.push(p);
    }
  }

  return {
    linked: visited,
    stats: { visited: visited.size, nofollow: nofollowCount, dead: deadCount },
  };
}

// ---------------------------------------------------------------------------
// Mode B: source-tree scan for path-shaped string/template literals.
// (Unchanged from prior implementation — kept as a fallback when no dist/.)
// ---------------------------------------------------------------------------

const SOURCE_ROOTS = ['App.tsx', 'components', 'services', 'build-plugins', 'scripts'];
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.mjs', '.js', '.jsx', '.cjs']);

function looksLikeInternalSlugLiteral(s) {
  if (!s.startsWith('/')) return false;
  if (s.startsWith('//')) return false;
  if (/^\/(?:Users|home|tmp|var|opt|usr|etc)(?:\/|$)/.test(s)) return false;
  if (s.includes('\\')) return false;
  if (!/^\/[A-Za-z0-9._\-/${}]*$/.test(s)) return false;
  if (s.length > 200) return false;
  return true;
}

async function collectLinkedUrlsModeB() {
  /** @type {Set<string>} */
  const linked = new Set();
  /** @type {Set<string>} */
  const linkedPrefixes = new Set();

  const stringRe = /(['"`])((?:\\\1|(?!\1).)*?)\1/g; // single, double, backtick
  for (const root of SOURCE_ROOTS) {
    const full = join(ROOT, root);
    let s;
    try {
      s = await stat(full);
    } catch {
      continue;
    }
    if (s.isFile()) {
      await scanSourceFile(full, linked, linkedPrefixes, stringRe);
    } else if (s.isDirectory()) {
      for await (const file of walkFiles(full, (_, name) => {
        const dot = name.lastIndexOf('.');
        if (dot < 0) return false;
        return SOURCE_EXTS.has(name.slice(dot));
      })) {
        await scanSourceFile(file, linked, linkedPrefixes, stringRe);
      }
    }
  }

  return { linked, linkedPrefixes };
}

async function scanSourceFile(file, linked, linkedPrefixes, stringRe) {
  let src;
  try {
    src = await readFile(file, 'utf8');
  } catch {
    return;
  }
  let m;
  stringRe.lastIndex = 0;
  while ((m = stringRe.exec(src)) !== null) {
    const lit = m[2];
    if (!lit) continue;
    if (!looksLikeInternalSlugLiteral(lit)) continue;

    const dollar = lit.indexOf('${');
    if (dollar < 0) {
      let p = lit;
      if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
      // Same retention hazard as the HTML walk: `lit` slices into the whole
      // source file, and `linked` outlives the scan of every file.
      linked.add(flatString(p));
    } else {
      const prefix = lit.slice(0, dollar);
      let pre = prefix;
      if (pre.length > 1 && pre.endsWith('/')) pre = pre.slice(0, -1);
      const slashCount = (pre.match(/\//g) || []).length;
      if (slashCount >= 2) {
        linkedPrefixes.add(flatString(pre));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Orphan computation.
// ---------------------------------------------------------------------------

function isLinked(path, linked, linkedPrefixes) {
  if (linked.has(path)) return true;
  if (!linkedPrefixes || linkedPrefixes.size === 0) return false;
  for (const pre of linkedPrefixes) {
    if (path === pre) return true;
    if (path.startsWith(pre + '/')) return true;
  }
  return false;
}

function computeOrphans(sitemapsToUrls, linked, linkedPrefixes, canonicalToOriginal) {
  /** @type {Record<string, { total: number; orphans: number; examples: string[]; orphansList: string[] }>} */
  const perSitemap = {};
  let totalSitemapUrls = 0;
  let totalOrphans = 0;

  const sortedSitemaps = [...sitemapsToUrls.keys()].sort();
  for (const name of sortedSitemaps) {
    const urls = sitemapsToUrls.get(name);
    const orphans = [];
    for (const p of urls) {
      if (!isLinked(p, linked, linkedPrefixes)) {
        orphans.push(p);
      }
    }
    perSitemap[name] = {
      total: urls.size,
      orphans: orphans.length,
      examples: orphans.slice(0, LIMIT).map((p) => canonicalToOriginal.get(p) || p),
      // Internal field used for regression diff; not retained in baseline copy
      // because the example slice is already representative.
      orphansList: orphans,
    };
    totalSitemapUrls += urls.size;
    totalOrphans += orphans.length;
  }

  return { perSitemap, totalSitemapUrls, totalOrphans };
}

// ---------------------------------------------------------------------------
// Output.
// ---------------------------------------------------------------------------

function printTable(report, mode) {
  const lines = [];
  lines.push(`Mode: ${mode}`);
  lines.push('');
  const header = `${'Sitemap'.padEnd(40)} ${'Total'.padStart(7)} ${'Orphans'.padStart(8)} ${'%'.padStart(7)}`;
  lines.push(header);
  lines.push('-'.repeat(header.length));

  const rows = Object.entries(report.perSitemap).filter(([name]) => {
    if (!FEATURE_FILTER) return true;
    return name.includes(String(FEATURE_FILTER));
  });

  for (const [name, row] of rows) {
    const pct = row.total === 0 ? 0 : (row.orphans / row.total) * 100;
    lines.push(
      `${name.padEnd(40)} ${String(row.total).padStart(7)} ${String(row.orphans).padStart(8)} ${pct.toFixed(1).padStart(6)}%`,
    );
  }
  lines.push('-'.repeat(header.length));
  const totalPct = report.totalSitemapUrls === 0 ? 0 : (report.totalOrphans / report.totalSitemapUrls) * 100;
  lines.push(
    `${'TOTAL'.padEnd(40)} ${String(report.totalSitemapUrls).padStart(7)} ${String(report.totalOrphans).padStart(8)} ${totalPct.toFixed(1).padStart(6)}%`,
  );

  for (const [name, row] of rows) {
    if (row.orphans === 0) continue;
    lines.push('');
    lines.push(`# ${name} — top ${Math.min(LIMIT, row.examples.length)} orphan examples`);
    for (const ex of row.examples) lines.push(`  ${ex}`);
  }

  process.stdout.write(lines.join('\n') + '\n');
}

// ---------------------------------------------------------------------------
// Baseline / ratchet plumbing.
// ---------------------------------------------------------------------------

async function readBaseline() {
  try {
    const txt = await readFile(BASELINE_PATH, 'utf8');
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

// Rate-ratchet tolerance — IDENTICAL shape + defaults to the bfs-depth gate
// (DEFAULT_BFS_TOL). relPct/maxDeltaPp bound the relative slack, absPp the
// absolute slack, minAbsDelta the count floor below which a rate wobble is
// noise. maxDeltaPp caps the relative term so a sitemap already deeply
// orphaned can't silently absorb a huge absolute regression.
export const DEFAULT_ORPHAN_TOL = { relPct: 15, absPp: 5, minAbsDelta: 20, maxDeltaPp: 8 };

const orphanRatePct = (orphans, total) => (total ? (orphans / total) * 100 : 0);

/**
 * Compare current run against baseline — RATE-BASED ratchet.
 *
 * A sitemap regresses only when its orphan SHARE (orphans/total) worsens
 * beyond tolerance AND its absolute orphan count grows by more than
 * minAbsDelta. Organic URL growth (orphans + total rising in lockstep) keeps
 * the rate flat → no regression. This replaces the old absolute-count ratchet
 * (`row.orphans > prev.orphans`), which false-failed every time the corpus
 * grew — e.g. sitemap-jobs went 1039/2409 (43%) → 1046/8721 (12%): +7 orphans
 * tripped the count gate even though the orphan share dropped 31pp. Same fix
 * the bfs-depth gate already shipped (see data/bfs-depth-baseline.json
 * _comment + evaluateBfsGate).
 *
 * Returns:
 *   { regressed, regressions, unbaselined }
 * where `newOrphans` surfaces paths present now but not in the baseline
 * examples (best-effort; falls back to the current full list) so the CI log
 * carries every offending URL — diagnosing without the dist artifact is
 * non-negotiable. Sitemaps absent from the baseline are collected in
 * `unbaselined` AND judged against a zero baseline, so a new family with real
 * orphans regresses (`regressions[].unbaselined === true`) instead of being
 * skipped; a fresh rebaseline folds it in so the rate ratchet then guards it.
 */
function compareAgainstBaseline(current, baseline, perSitemapInMemory, tol, sampleRate = SAMPLE_RATE) {
  if (!baseline) return { regressed: false, regressions: [], unbaselined: [] };
  const resolvedTol = { ...DEFAULT_ORPHAN_TOL, ...(tol ?? baseline.tolerance ?? {}) };
  const regressions = [];
  const unbaselined = [];
  for (const [name, row] of Object.entries(current.perSitemap)) {
    const curRate = orphanRatePct(row.orphans, row.total);
    const baselined = baseline.perSitemap?.[name];
    // A sitemap family with no baseline entry is judged against a ZERO baseline
    // (0 orphans, 0%), through the same tolerance as every other family. It used
    // to be `continue`d here, so a brand-new family (the sharded
    // `sitemap-jobs-expired-NNN.xml`, 650k orphans) never counted and the gate
    // said `pass` at current 649,997 vs baseline 1,982. The tolerance still
    // absorbs noise (rate cap = absPp, count floor = minAbsDelta); the baseline
    // and thresholds are untouched.
    const prev = baselined ?? { orphans: 0, total: 0, ratePct: 0, examples: [] };
    if (!baselined) {
      unbaselined.push({ sitemap: name, orphans: row.orphans, total: row.total, ratePct: Number(curRate.toFixed(2)) });
    }
    // Derive prevRate from the stored ratePct (v2 baseline) or fall back to
    // recomputing from prev.total/orphans (v1 baseline carried both).
    const prevRate = Number(prev.ratePct ?? orphanRatePct(prev.orphans, prev.total));
    const rateCap = prevRate + Math.min(prevRate * resolvedTol.relPct / 100, resolvedTol.maxDeltaPp) + resolvedTol.absPp;
    // Denominator-shrink (corpus contraction) is INTENTIONALLY not a regression
    // here. If `total` drops (linked pages de-indexed/removed) while `orphans`
    // stays flat, curRate spikes purely from the smaller denominator — yet the
    // count floor (`orphans > prev.orphans + minAbsDelta`) stays false, so the
    // gate passes. That is correct, not a blind spot: a pure shrink buries NO
    // new page (the exact same orphan URLs exist before and after), so it adds
    // zero crawl-budget waste — the actual SEO harm Semrush flags is the
    // ABSOLUTE orphan count, which is unchanged. The count floor is
    // denominator-independent, so any REAL burial above the noise floor still
    // trips it regardless of how `total` moved (and contraction only inflates
    // curRate, making the rate side MORE likely to fire, never less). Gating on
    // a bare rate spike from contraction would deploy-block legitimate corpus
    // shrink (e.g. expired job listings dropping out of sitemap-jobs) — a NEW
    // organic false-fail, the same class #1604 removed. The only uncaught case
    // is an orphan-count growth of ≤ minAbsDelta, the intended noise floor,
    // identical with or without contraction. (Verified deferred-item #3, #1605.)
    const { exceeds } = evaluateSampledRate({ offenders: row.orphans, scanned: row.total, sampleRate, rateCap, label: name });
    if (exceeds && extrapolateSampledCount(row.orphans, sampleRate) > prev.orphans + resolvedTol.minAbsDelta) {
      const baselineExamplesSet = new Set(prev.examples || []);
      const fullList = perSitemapInMemory?.[name]?.orphansList || row.examples || [];
      const newOrphans = fullList.filter((u) => !baselineExamplesSet.has(u));
      const surfaced = newOrphans.length > 0 ? newOrphans : fullList;
      regressions.push({
        sitemap: name,
        prev: prev.orphans,
        current: row.orphans,
        prevRate: Number(prevRate.toFixed(2)),
        curRate: Number(curRate.toFixed(2)),
        rateCap: Number(rateCap.toFixed(2)),
        unbaselined: !baselined,
        newOrphans: surfaced,
      });
    }
  }
  return {
    regressed: regressions.length > 0,
    regressions,
    unbaselined,
  };
}

/**
 * The orphans of every sitemap, for the audit report. Its `topOffenders` keeps
 * the first 100 rows, i.e. the first sitemaps in alphabetical order.
 */
function listOrphansBySitemap(perSitemap, canonicalToOriginal, limit = ORPHANS_LISTED_PER_SITEMAP) {
  const bySitemap = {};
  for (const [name, row] of Object.entries(perSitemap)) {
    const list = row.orphansList || row.examples || [];
    if (list.length > 0) bySitemap[name] = list.slice(0, limit).map((url) => canonicalToOriginal.get(url) || url);
  }
  return bySitemap;
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------

async function main() {
  // Determine mode FIRST so we can fail fast on gate-vs-mode mismatch before
  // any network traffic.
  const useModeA = !FORCE_SOURCE_MODE && (await distHasEnoughHtml());
  const mode = useModeA ? 'html' : 'source';

  if (GATE_BASELINE && !useModeA) {
    process.stderr.write(
      '[audit] FATAL: --gate=baseline requires Mode A (built dist/). Run `npm run build` first, then re-run.\n',
    );
    process.exit(1);
  }

  const { sitemapsToUrls, canonicalToOriginal } = await fetchAllSitemaps();
  process.stderr.write(`[audit] Using Mode ${useModeA ? 'A (BFS from /)' : 'B (source scan)'}\n`);

  let linked;
  let linkedPrefixes;
  if (useModeA) {
    const r = await bfsReachableFromHome(DIST);
    linked = r.linked;
    linkedPrefixes = new Set();
    process.stderr.write(
      `[audit] BFS visited ${r.stats.visited} reachable pages (skipped ${r.stats.nofollow} nofollow barriers, ${r.stats.dead} dead-ends)\n`,
    );
  } else {
    const r = await collectLinkedUrlsModeB();
    linked = r.linked;
    linkedPrefixes = r.linkedPrefixes;
    process.stderr.write(
      `[audit] Linked set: ${linked.size} exact paths, ${linkedPrefixes.size} dynamic prefixes\n`,
    );
  }

  const report = computeOrphans(sitemapsToUrls, linked, linkedPrefixes, canonicalToOriginal);

  // Strip the heavy orphansList field before serialising so the JSON stays
  // small. examples[] is already capped at LIMIT (default 20).
  const perSitemapForOutput = {};
  for (const [name, row] of Object.entries(report.perSitemap)) {
    perSitemapForOutput[name] = {
      total: row.total,
      orphans: row.orphans,
      // ratePct is what the rate-ratchet gates on, so organic URL growth
      // (which adds orphans AND total in lockstep) keeps the rate flat
      // instead of false-failing the build.
      ratePct: row.total ? Number(((row.orphans / row.total) * 100).toFixed(4)) : 0,
      examples: row.examples,
    };
  }

  const json = {
    version: 2,
    generatedAt: new Date().toISOString(),
    mode,
    totalSitemapUrls: report.totalSitemapUrls,
    totalOrphans: report.totalOrphans,
    perSitemap: perSitemapForOutput,
  };

  await writeFile(OUT_PATH, JSON.stringify(json, null, 2) + '\n', 'utf8');
  process.stderr.write(`[audit] Wrote report → ${relative(ROOT, OUT_PATH)}\n`);

  // Build the structured offenders list once — used by every exit branch below.
  const _flatOrphans = [];
  const _byFeatureForReport = {};
  for (const [name, row] of Object.entries(report.perSitemap)) {
    const list = row.orphansList || row.examples || [];
    _byFeatureForReport[name] = row.orphans;
    for (const u of list) {
      _flatOrphans.push({
        path: canonicalToOriginal.get(u) || u,
        feature: name,
        metric: 1,
        ratio: null,
        sitemap: name,
      });
    }
  }
  const _writeOrphanReport = (passed, baselineDelta) => writeAuditReport({
    audit: 'orphan-sitemap-pages',
    passed,
    threshold: { metric: 'rate', value: 0, comparator: '<=baselineRate+tol' },
    baselineFile: relBaseline(BASELINE_PATH),
    baselineDelta,
    offenders: _flatOrphans,
    byFeature: _byFeatureForReport,
    extra: {
      mode,
      totalSitemapUrls: report.totalSitemapUrls,
      orphansBySitemap: listOrphansBySitemap(report.perSitemap, canonicalToOriginal),
    },
  });

  // Baseline read + gate-check / rebaseline handling.
  const existing = await readBaseline();

  if (GATE_BASELINE) {
    if (!existing) {
      process.stderr.write('[audit] FATAL: --gate=baseline invoked but no baseline found.\n');
      process.exit(1);
    }
    const cmp = compareAgainstBaseline(json, existing, report.perSitemap);
    if (cmp.regressed) {
      const lines = [];
      lines.push('[gate] REGRESSION — orphan-pages-in-sitemaps (rate ratchet)');
      for (const r of cmp.regressions) {
        lines.push(
          `  ${r.sitemap}: orphan-rate ${r.prevRate}% → ${r.curRate}% (cap ${r.rateCap}%), ` +
            `${formatRegressedFeature({ feature: r.name ?? r.sitemap ?? "sitemap", count: r.current, max: r.prev }, SAMPLE_RATE)}`,
        );
        for (const u of r.newOrphans) lines.push(`    - ${u}`);
      }
      process.stderr.write(lines.join('\n') + '\n');
      printTable(report, mode);
      const prevTotal = cmp.regressions.reduce((s, r) => s + r.prev, 0);
      const currTotal = cmp.regressions.reduce((s, r) => s + r.current, 0);
      await _writeOrphanReport(false, { before: prevTotal, after: currTotal, regression: currTotal - prevTotal });
      process.exit(1);
    }
    // Surface (non-failing) any unbaselined sitemaps so a new shard's orphan
    // rate is visible in the log. These never fail the gate — a fresh
    // rebaseline folds them in, after which the rate ratchet guards them.
    if (cmp.unbaselined.length > 0) {
      const u = cmp.unbaselined
        .filter((s) => s.orphans > 0)
        .sort((a, b) => b.ratePct - a.ratePct);
      if (u.length > 0) {
        process.stderr.write(
          '[gate] note — sitemaps not in baseline (judged against a zero baseline):\n' +
            u.map((s) => `  ${s.sitemap}: ${s.orphans}/${s.total} (${s.ratePct}%)`).join('\n') +
            '\n',
        );
      }
    }
    process.stderr.write('[gate] OK — no rate regression\n');
    printTable(report, mode);
    await _writeOrphanReport(true, null);
    return;
  }

  if (REBASELINE || !existing) {
    // v2 rate baseline: carries per-sitemap ratePct + the tolerance the gate
    // reads, so the ratchet survives organic growth. Shape mirrors
    // data/bfs-depth-baseline.json.
    const baselineJson = {
      version: 2,
      mode: 'rate',
      generatedAt: json.generatedAt,
      scanMode: mode,
      totalSitemapUrls: report.totalSitemapUrls,
      totalOrphans: report.totalOrphans,
      tolerance: DEFAULT_ORPHAN_TOL,
      perSitemap: perSitemapForOutput,
      _comment:
        'Rate-based baseline for audit-orphan-pages-in-sitemaps.mjs. The gate ' +
        'tracks each sitemap\'s orphan SHARE (orphans/total), not the absolute ' +
        'count, so organic URL growth at a flat orphan rate does NOT fail the ' +
        'build. A sitemap fails only when its rate exceeds baseRate*(1+relPct/100)+' +
        'absPp (capped by maxDeltaPp) AND its orphan count grows by more than ' +
        'minAbsDelta — a real internal-link regression burying previously-linked ' +
        'URLs. Sitemaps absent from the baseline are judged against a zero ' +
        'baseline (they count); a fresh rebaseline folds them in so the rate ratchet then guards ' +
        'them. Fix orphans via internal links from a hub, never noindex. ' +
        'Rates must only DECREASE going forward (modulo tolerance).',
    };
    await writeFile(BASELINE_PATH, JSON.stringify(baselineJson, null, 2) + '\n', 'utf8');
    process.stderr.write(
      `[audit] ${REBASELINE ? 'Rebaselined' : 'Seeded baseline'} → ${relative(ROOT, BASELINE_PATH)}\n`,
    );
  }

  printTable(report, mode);
  await _writeOrphanReport(report.totalOrphans === 0, null);
}

// Only run main() when invoked directly as a script (not when imported by
// tests via dynamic import).
const invokedDirectly = (() => {
  try {
    const argv1 = process.argv[1] ? process.argv[1] : '';
    return argv1 && ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })());
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().catch((err) => {
    if (err instanceof SitemapInconclusiveError) {
      process.stderr.write(`[audit] ${err.message}\n[audit] Exit 2 = INCONCLUSIVE (not a pass, not a regression).\n`);
      process.exit(2);
    }
    process.stderr.write(`[audit] FATAL: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}

// ---------------------------------------------------------------------------
// Internal exports for tests. (Node ignores these when invoked as a script;
// they're only reachable via dynamic import().)
// ---------------------------------------------------------------------------

export const __test = {
  describeSitemapProblem,
  bfsReachableFromHome,
  extractAnchorHrefs,
  htmlHasNoindex,
  htmlHasNofollow,
  normaliseInternalPath,
  resolvePathToDistFile,
  compareAgainstBaseline,
  distHasEnoughHtml,
  listOrphansBySitemap,
  DEFAULT_ORPHAN_TOL,
};
