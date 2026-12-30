#!/usr/bin/env node
/**
 * assert-dist-complete.mjs
 *
 * PRECONDITION check for every dist-walking audit: assert that `dist/` is the
 * COMPLETE logical site, not just the trunk `github-pages` artifact.
 *
 * Why this exists
 * ---------------
 * Once `LOCALE_SHARDS_LIVE` / `<SECTION>_SHARD_LIVE` are on, the published
 * `github-pages` artifact has the `en/de/fr` subtrees AND the per-section
 * subtrees (`cerca-lavoro-ticino`, `cerca-lavoro-svizzera`, …) stripped out —
 * they are served from their own shard repos through the Cloudflare Worker at
 * the SAME URLs. `post-deploy-validate-dist.yml` therefore rehydrates both
 * shard families into `dist/` before auditing (see its "Rehydrate locale then
 * section shards" step) so the audits keep full coverage.
 *
 * A consumer that extracts the artifact and audits it WITHOUT rehydrating
 * walks a fraction of the site, and every dist-walking audit then reports the
 * missing subtrees as a structural defect of the *site* instead of a defect of
 * the *measurement*. That happened in audit replay run 30346794790
 * (issue #4857): 224,032 files restored, 41,837 reachable paths visited, and
 * `audit:max-bfs-depth` reported `sitemap-search-clusters-006/007` as an
 * entire content tier below crawl depth — while the same report showed
 * `reached: 0` for shards 001-005 too, which `data/bfs-depth-baseline.json`
 * records as 100% reachable at depth ≤4. Every cluster canonicalizes under
 * `/cerca-lavoro-svizzera/`, i.e. exactly one of the stripped section
 * subtrees. The verdict was an artifact of the partial dist; it cost a
 * wrong-root-cause issue and an agent investigation.
 *
 * What this does NOT do
 * ---------------------
 * This is a precondition, NOT a replacement for any gate. "Sitemap advertises
 * a URL with no page behind it" stays owned by `validate:sitemap-pages` /
 * `audit:orphan-sitemap-pages`, which run on the complete dist. This check
 * only distinguishes "the measurement input is incomplete" (exit 2 —
 * inconclusive, rehydrate and re-run) from "the site has a defect" (an audit
 * verdict). It never relaxes a threshold and never downgrades an audit
 * failure: it fails the job EARLIER, before a misleading report is produced.
 *
 * Usage
 * -----
 *   node scripts/ci/assert-dist-complete.mjs
 *   node scripts/ci/assert-dist-complete.mjs --dist=/tmp/dist-prod --sample=60
 *   node scripts/ci/assert-dist-complete.mjs --json
 *
 * Fixing every offender in ONE pass
 * ---------------------------------
 * The default 40-URL sample answers "is this dist complete?" cheaply, but it is
 * the wrong tool for "which URLs do I have to fix?": it names at most 5 example
 * URLs per sitemap, so a maintainer fixes those, re-runs the ~hours-long publish
 * pipeline, and meets the next five. `--full --report=<path>` checks EVERY
 * sitemap URL and writes the COMPLETE offender list as JSON, so one run yields
 * the whole work list. `--full` costs a stat() per URL (~240k on this site)
 * instead of ~2.7k, which is why it is opt-in rather than the default.
 *
 *   node scripts/ci/assert-dist-complete.mjs --full --report=/tmp/missing.json
 */

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readdir, readFile, access, stat, writeFile } from 'node:fs/promises';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flatString } from '../lib/flat-string.mjs';
import { isExternallyServedSitemapFile, isExternallyServedUrl } from '../lib/externally-served-paths.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

const argv = process.argv.slice(2);
const args = new Map();
for (const a of argv) {
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    args.set(k, v ?? true);
  }
}

const resolvePath = (p) => (isAbsolute(p) ? p : join(ROOT, p));
const DIST = resolvePath(String(args.get('dist') ?? 'dist'));
const MODE_JSON = Boolean(args.get('json'));
// `--full` (or `--sample=0`) means "no sampling": sampleEvenly() returns the
// whole list once the requested count reaches its length, so Infinity is the
// no-op sample rather than a special case threaded through the walk.
const MODE_FULL = Boolean(args.get('full'));
const rawSample = Number(args.get('sample') ?? 40);
const SAMPLE_PER_SITEMAP = MODE_FULL || rawSample === 0 ? Infinity : rawSample;
const REPORT_PATH = args.get('report') ? resolvePath(String(args.get('report'))) : null;

/**
 * Thresholds. A rehydrated dist samples at ~0% missing; a trunk-only dist
 * samples at ~100% missing for every sharded subtree. The gap between those
 * two populations is the whole signal, so the bar sits far from both:
 *
 *  • SHARD_MISSING_FAIL_PCT (50%) — half a sitemap's sampled URLs having no
 *    file at all is an entire subtree absent, never organic drift.
 *  • MIN_SAMPLE_FOR_SHARD (20) — tiny sitemaps (a handful of URLs) can hit a
 *    high percentage on one miss, so they only count toward the overall rate.
 *  • OVERALL_MISSING_FAIL_PCT (10%) — catches a partial restore spread across
 *    many sitemaps (e.g. one locale subtree missing) that no single sitemap
 *    crosses 50% on.
 */
export const DEFAULT_COMPLETENESS_TOL = {
  shardMissingFailPct: 50,
  minSampleForShard: 20,
  overallMissingFailPct: 10,
};

/**
 * Pure evaluation half, exported for unit tests (same split as
 * `evaluateBfsGate` in scripts/audit-bfs-depth.mjs). No I/O, no process.exit.
 *
 * @param {object} input
 * @param {Record<string, { sampled: number; missing: number; examples: string[] }>} input.perSitemap
 * @param {typeof DEFAULT_COMPLETENESS_TOL} [input.tol]
 * @returns {{ ok: boolean, sampledTotal: number, missingTotal: number, overallMissingPct: number,
 *             failures: Array<{ name: string; sampled: number; missing: number; missingPct: number; examples: string[] }> }}
 */
export function evaluateDistCompleteness({ perSitemap, tol }) {
  const resolvedTol = { ...DEFAULT_COMPLETENESS_TOL, ...(tol ?? {}) };
  let sampledTotal = 0;
  let missingTotal = 0;
  const failures = [];

  for (const [name, row] of Object.entries(perSitemap)) {
    const sampled = Number(row?.sampled ?? 0);
    const missing = Number(row?.missing ?? 0);
    sampledTotal += sampled;
    missingTotal += missing;
    if (sampled < resolvedTol.minSampleForShard) continue;
    const missingPct = sampled ? (missing / sampled) * 100 : 0;
    if (missingPct >= resolvedTol.shardMissingFailPct) {
      failures.push({
        name,
        sampled,
        missing,
        missingPct: Number(missingPct.toFixed(2)),
        examples: (row?.examples ?? []).slice(0, 5),
      });
    }
  }

  const overallMissingPct = sampledTotal ? (missingTotal / sampledTotal) * 100 : 0;
  const overallFails = overallMissingPct >= resolvedTol.overallMissingFailPct;

  failures.sort((a, b) => b.missingPct - a.missingPct);

  return {
    ok: failures.length === 0 && !overallFails,
    sampledTotal,
    missingTotal,
    overallMissingPct: Number(overallMissingPct.toFixed(2)),
    failures,
  };
}

/**
 * Deterministic even-stride sample — no RNG, so a re-run on the same dist
 * inspects the same URLs and a failure is reproducible from the log alone.
 */
export function sampleEvenly(items, count) {
  if (items.length <= count) return items.slice();
  const stride = items.length / count;
  const out = [];
  for (let i = 0; i < count; i++) out.push(items[Math.floor(i * stride)]);
  return out;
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
  // flatString: each loc is a regex capture slicing INTO the whole sitemap XML,
  // and the derived paths outlive it in a cross-sitemap accumulator — see
  // scripts/lib/flat-string.mjs (issue #7419).
  while ((m = re.exec(xml)) !== null) out.push(flatString(m[1].trim()));
  return out;
}

function urlToRelPath(url) {
  try {
    const u = new URL(url);
    let p = u.pathname || '/';
    if (p.startsWith('/')) p = p.slice(1);
    if (p.endsWith('/')) p = p.slice(0, -1);
    return p;
  } catch {
    return null;
  }
}

/**
 * Mirrors `resolvePathToDistFile` in scripts/audit-bfs-depth.mjs, plus a
 * literal-path fallback so a sitemap that lists a non-HTML resource (an image
 * or PDF sitemap — none today, all 81 children are page sitemaps) resolves on
 * the file itself instead of counting as an absent page.
 */
async function hasDistFile(rel) {
  for (const candidate of [join(DIST, rel, 'index.html'), join(DIST, `${rel}.html`)]) {
    try { await access(candidate); return true; } catch { /* try next */ }
  }
  // Literal path last, and only when it is a FILE: `dist/<rel>` exists as a
  // DIRECTORY for every stripped page too (the shard strip removes index.html
  // but can leave the folder), so an access() check alone would report a
  // missing page as present and defeat the whole check.
  try {
    const st = await stat(join(DIST, rel));
    return st.isFile();
  } catch {
    return false;
  }
}

async function main() {
  let entries;
  try {
    entries = await readdir(DIST);
  } catch (err) {
    console.error(`FAIL: dist directory ${DIST} is unreadable: ${err.message}`);
    process.exit(2);
  }

  const sitemapFiles = entries.filter((f) => /^sitemap.*\.xml$/i.test(f)).sort();
  if (sitemapFiles.length === 0) {
    console.error(`FAIL: no sitemap*.xml found in ${DIST} — dist/ is not a deployed site tree.`);
    process.exit(2);
  }

  // The sitemap INDEX decides which child sitemaps are part of the logical
  // site. A child it lists that is absent, unreadable or truncated makes the
  // check INCONCLUSIVE (exit 2): skipping it would drop a whole URL family from
  // the completeness verdict. Files in dist/ that the index does not list stay
  // best-effort, as before.
  let listed;
  try {
    const indexXml = await readFile(join(DIST, 'sitemap.xml'), 'utf-8');
    const indexProblem = describeSitemapProblem(indexXml);
    if (indexProblem) throw new Error(indexProblem);
    listed = new Set(
      extractLocs(indexXml)
        .filter((u) => /\.xml(\?|$)/i.test(u))
        .map((u) => u.split('/').filter(Boolean).pop().split('?')[0]),
    );
  } catch (err) {
    console.error(new SitemapInconclusiveError([{ name: 'sitemap.xml', cause: `sitemap index unreadable: ${err.message}` }]).message);
    process.exit(2);
  }
  const unreadable = [];
  const checkFiles = [...new Set([...sitemapFiles, ...listed])].sort();

  /** @type {Record<string, { sampled: number; missing: number; examples: string[] }>} */
  const perSitemap = {};

  for (const file of checkFiles) {
    if (file === 'sitemap.xml') continue; // the index itself lists sitemaps, not pages
    let xml;
    try {
      xml = await readFile(join(DIST, file), 'utf-8');
    } catch (e) {
      // A corpus-published article sitemap (sitemap-blog.xml, ...) is served by
      // the Worker from R2 and lists pages this dist never holds: its absence
      // is the expected state, not a hole in the index.
      if (e.code === 'ENOENT' && isExternallyServedSitemapFile(file)) {
        console.log(`[assert-dist-complete] ${file}: served by the edge from R2 for the corpus, absent from dist by design, skipped`);
        continue;
      }
      if (listed.has(file)) unreadable.push({ name: file, cause: `listed in the index but not readable in dist (${e.code ?? e.message})` });
      continue;
    }
    const problem = describeSitemapProblem(xml);
    if (problem) {
      if (listed.has(file)) unreadable.push({ name: file, cause: problem });
      continue;
    }
    // Drop nested-sitemap entries: the index lists child .xml files, not pages.
    const pages = extractLocs(xml).filter((u) => !/\.xml(\?|$)/i.test(u));
    // Article and video pages live on R2: this dist never holds them, so their
    // absence says nothing about completeness. Same exclusion as
    // validate-sitemap-pages.mjs; sitemap-topics-*.xml and most of
    // sitemap-locale-variants-001.xml are made of them.
    const locs = pages.filter((u) => !isExternallyServedUrl(u));
    if (locs.length < pages.length) {
      console.log(`[assert-dist-complete] ${file}: ${pages.length - locs.length}/${pages.length} URL(s) served by the edge from R2, not checked against dist`);
    }
    if (locs.length === 0) continue;

    const sample = sampleEvenly(locs, SAMPLE_PER_SITEMAP);
    let missing = 0;
    const examples = [];
    // Every offender, not just the 5 shown on the console — this is what makes
    // `--report` a complete work list instead of another sampled hint.
    const missingUrls = [];
    for (const loc of sample) {
      const rel = urlToRelPath(loc);
      if (rel === null) continue;
      if (!(await hasDistFile(rel))) {
        missing++;
        missingUrls.push(loc);
        if (examples.length < 5) examples.push(loc);
      }
    }
    perSitemap[file] = { sampled: sample.length, missing, examples, missingUrls, total: locs.length };
  }

  if (unreadable.length > 0) {
    console.error(new SitemapInconclusiveError(unreadable).message);
    console.error('Exit 2 = INCONCLUSIVE: the sitemap input is incomplete, so no completeness verdict is given.');
    process.exit(2);
  }

  const result = evaluateDistCompleteness({ perSitemap });

  // Written on success too: a green run's report is the baseline a later red
  // run gets diffed against, and an always-present path keeps the workflow's
  // upload step from having to branch on the gate's exit code.
  if (REPORT_PATH) {
    const report = {
      dist: DIST,
      mode: MODE_FULL || SAMPLE_PER_SITEMAP === Infinity ? 'full' : `sample:${SAMPLE_PER_SITEMAP}`,
      ok: result.ok,
      sampledTotal: result.sampledTotal,
      missingTotal: result.missingTotal,
      overallMissingPct: result.overallMissingPct,
      failures: result.failures,
      missingBySitemap: Object.fromEntries(
        Object.entries(perSitemap)
          .filter(([, row]) => row.missing > 0)
          .map(([name, row]) => [name, { total: row.total, sampled: row.sampled, missing: row.missing, urls: row.missingUrls }]),
      ),
    };
    try {
      await writeFile(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf-8');
      // stderr, never stdout: under `--json` stdout must stay parseable JSON,
      // and callers redirect it to a file (see revalidate-dist-from-run.yml).
      console.error(`Report written to ${REPORT_PATH} (${result.missingTotal} missing URL(s) listed in full).`);
    } catch (err) {
      // A report is a diagnostic aid; losing it must not change the verdict.
      console.error(`WARN: could not write report to ${REPORT_PATH}: ${err.message}`);
    }
  }

  if (MODE_JSON) {
    process.stdout.write(JSON.stringify({ dist: DIST, perSitemap, ...result }, null, 2) + '\n');
  } else {
    const header = `${'Sitemap'.padEnd(44)} ${'Sampled'.padStart(8)} ${'Missing'.padStart(8)} ${'Missing%'.padStart(9)}`;
    console.log(header);
    console.log('-'.repeat(header.length));
    for (const [name, row] of Object.entries(perSitemap)) {
      const pct = row.sampled ? ((row.missing / row.sampled) * 100).toFixed(1) : '0.0';
      console.log(`${name.padEnd(44)} ${String(row.sampled).padStart(8)} ${String(row.missing).padStart(8)} ${pct.padStart(9)}`);
    }
    console.log('-'.repeat(header.length));
    console.log(`${'TOTAL'.padEnd(44)} ${String(result.sampledTotal).padStart(8)} ${String(result.missingTotal).padStart(8)} ${String(result.overallMissingPct).padStart(9)}`);
  }

  if (result.ok) {
    console.log(`\n✅ dist/ looks complete (${result.missingTotal}/${result.sampledTotal} sampled URLs missing, ${result.overallMissingPct}%).`);
    return;
  }

  console.error('\n══════════════════════════════════════════════════════════════════════');
  console.error('INCONCLUSIVE: dist/ is not the complete logical site — audits aborted');
  console.error('══════════════════════════════════════════════════════════════════════');
  console.error('');
  console.error(`Sampled ${result.sampledTotal} sitemap URLs, ${result.missingTotal} (${result.overallMissingPct}%) have no`);
  console.error(`page file under ${DIST}.`);
  if (result.failures.length > 0) {
    console.error('');
    console.error('Sitemaps whose content is essentially absent from dist/:');
    for (const f of result.failures) {
      console.error(`  ${f.name}: ${f.missing}/${f.sampled} sampled URLs missing (${f.missingPct}%)`);
      for (const ex of f.examples) console.error(`    ${ex}`);
    }
  }
  console.error('');
  console.error('How to fix');
  console.error('----------');
  console.error('The `github-pages` artifact is the TRUNK only: with LOCALE_SHARDS_LIVE /');
  console.error('<SECTION>_SHARD_LIVE on, the en/de/fr subtrees and the per-section subtrees');
  console.error('(cerca-lavoro-ticino, cerca-lavoro-svizzera, …) are stripped from it and');
  console.error('served from their own shard repos at the same URLs. Rehydrate them before');
  console.error('auditing, exactly like post-deploy-validate-dist.yml does:');
  console.error('');
  console.error('  bash scripts/lib/rehydrate-locale-shards.sh');
  console.error('  bash scripts/lib/rehydrate-section-shards.sh');
  console.error('');
  console.error('Do NOT read the aborted audits as a site defect: a partial dist makes every');
  console.error('dist-walking audit report absent subtrees as unreachable/thin/orphan content.');
  console.error('');
  if (!REPORT_PATH) {
    console.error('Only 5 example URLs per sitemap are shown above, and only a sample was');
    console.error('checked. To get EVERY offending URL in one pass — instead of re-running the');
    console.error('publish pipeline once per fix — re-run against the same dist with:');
    console.error('');
    console.error('  node scripts/ci/assert-dist-complete.mjs --full --report=/tmp/missing.json');
    console.error('');
    console.error('and to do that without a rebuild, replay a prior deploy\'s artifacts with the');
    console.error('`Revalidate dist from prior run` workflow (workflow_dispatch, deploy_run_id).');
    console.error('');
  }
  process.exit(2);
}

// Import-safe: unit tests import the pure helpers without triggering a walk.
const invokedDirectly = (() => {
  // Entrypoint canonico, non suffisso del path (#7292): `endsWith` diceva true
  // per QUALUNQUE entrypoint il cui `argv[1]` finisse con questo nome di file;
  // `realpathSync` copre l'invocazione via symlink, dove `argv[1]` e' il link.
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (invokedDirectly) {
  main().catch((err) => {
    console.error('assert-dist-complete crashed:', err.stack || err.message);
    process.exit(2);
  });
}
