#!/usr/bin/env node
/**
 * audit-404-risk.mjs
 *
 * Proactive "404-risk detector": find URLs/links that would return a GitHub
 * Pages 404 BEFORE a user (or a newsletter recipient) hits them.
 *
 * --------------------------------------------------------------------------
 * Why this exists (the proven incident)
 * --------------------------------------------------------------------------
 * 2026-06-09 the daily newsletter linked
 *     /de/jobs-im-tessin/azienda-eoc-ente-ospedaliero-cantonale
 * using the ITALIAN company-route prefix `azienda-`, but the real DE page is
 *     /de/jobs-im-tessin/unternehmen-eoc-ente-ospedaliero-cantonale
 * (the DE prefix is `unternehmen-`) → live 404. The bug lives in
 * `services/newsletter-content.mjs::companyPageUrl`, which hard-codes
 * `azienda-${slug}` for ALL four locales instead of using the localized
 * `companyRoutePrefix` map ({it:'azienda', en:'company', de:'unternehmen',
 * fr:'entreprise'}) that `build-plugins/jobsSeoPagesPlugin.ts` uses when it
 * EMITS the pages. The existing `validateJobUrls` only checks job-detail
 * slugs, never company-hub links, so nothing caught it.
 *
 * --------------------------------------------------------------------------
 * Architecture context (locale shards behind a Cloudflare Worker)
 * --------------------------------------------------------------------------
 * Non-primary locales are served from SEPARATE GitHub Pages repos:
 *   frontaliere-en / frontaliere-de / frontaliere-fr   (default branch `main`)
 * fronted by a Cloudflare Worker. So `/en /de /fr` URLs resolve via the
 * Worker → shard origins; `/assets /data /og` are proxied to
 * cdn.frontaliereticino.ch; everything else is the main repo.
 *
 * Since 2026-07-01 (PR #3177, TICINO_SHARD_LIVE=true) the Ticino job/company
 * section is carved out AGAIN, on top of the above: `cerca-lavoro-ticino`
 * (IT) and its `en/find-jobs-ticino` / `de/jobs-im-tessin` /
 * `fr/trouver-emploi-tessin` counterparts are stripped from the IT apex AND
 * from every locale shard's own tree, and pushed to FOUR MORE dedicated repos
 * `frontaliere-ticino-{it,en,de,fr}` (see SECTION_SHARD_REPOS below and
 * docs/TICINO-SHARD-RUNBOOK.md; svizzera/zurigo were added the same way,
 * generalized — see docs/SECTION-SHARD-RUNBOOK.md). Missing this union was
 * the root cause of
 * issue #3173 (19 real offenders on 2026-06-30 → thousands of false-positive
 * Ticino-section 404s from 2026-07-01 onward, once this script's served set
 * no longer matched what the locale-router Worker actually serves).
 *
 * Consequence for a STATIC check: the main repo's post-strip dist no longer
 * contains /en /de /fr, nor the Ticino subtree. To know the full SERVED set
 * you must UNION:
 *   - main IT pages  (from the live sitemap index, or local dist if present)
 *   - the three locale shard repos' file trees
 *   - the four Ticino shard repos' file trees.
 * A dist-only check on the main artifact would falsely flag every /en/de/fr
 * and every Ticino-section URL as missing. We list each shard tree with a
 * cheap blobless shallow clone (`git clone --filter=blob:none --no-checkout
 * --depth 1`), which returns the COMPLETE tree (the GitHub
 * `git/trees?recursive=1` API truncates above its entry cap and silently
 * under-reports — unusable here).
 *
 * Each emitted page is served as `<route>/index.html`, so a served route
 * `/de/jobs-im-tessin/x` maps to the tree entry `de/jobs-im-tessin/x/index.html`.
 *
 * --------------------------------------------------------------------------
 * What this MVP checks (highest-value 404 sources — the proven incidents)
 * --------------------------------------------------------------------------
 *   (A) SITEMAP COVERAGE — every `<loc>` in every child sitemap must resolve
 *       to a served path (main IT + shard trees). Catches shard-coverage
 *       gaps (a /de URL in the sitemap that the de shard never emitted).
 *       The article sections have no shard to list: the corpus publishes them
 *       to R2 and the Worker serves them. Their URLs are requested live, on a
 *       sample that moves every day; see PAUSED_ARTICLE_SECTIONS.
 *   (B) NEWSLETTER HUB-LINK CORRECTNESS — re-derive the company-hub URL the
 *       newsletter builder (`companyPageUrl`) WOULD emit, for every locale,
 *       across a representative company sample, and verify each one exists in
 *       the served set. This directly reproduces the EOC incident: the
 *       `azienda-` form on /de/ is absent from the de shard → flagged.
 *       A current crawler snapshot can, however, advance after the deployed
 *       apex has published its sitemap. A canonical hub absent from the live
 *       sitemap is deferred only when its slice `assembledAt` is newer than
 *       the deployed apex commit; old missing hubs and builder-prefix errors
 *       remain failures.
 *
 * Both are checked STATICALLY (fast, no per-URL network) against the served
 * set. `--live` adds an HTTP confirmation probe of a small sample against the
 * public domain (which transparently routes through the Worker) — use it to
 * spot-check that the static served set matches reality.
 *
 * --------------------------------------------------------------------------
 * Reuses existing patterns (does NOT duplicate / does NOT lower any gate)
 * --------------------------------------------------------------------------
 *   - sitemap fetch + <loc> regex parse + path normalisation: same shape as
 *     scripts/audit-orphan-pages-in-sitemaps.mjs.
 *   - localized companyRoutePrefix / sectionByLocale: mirrors the SINGLE
 *     source of truth in build-plugins/jobsSeoPagesPlugin.ts. (The fix for
 *     the root-cause bug belongs in newsletter-content.mjs; this audit is the
 *     GATE that would have caught it.)
 *
 * --------------------------------------------------------------------------
 * CLI flags
 * --------------------------------------------------------------------------
 *   --no-shards        Skip cloning shard trees; treat any /en|/de|/fr URL as
 *                      "assumed served" (degrades (A)/(B) for shards to a
 *                      no-op). Use for a fast IT-only smoke run.
 *   --live[=N]         After the static check, HTTP-probe up to N offending
 *                      URLs (default 12) against https://frontaliereticino.ch
 *                      to confirm the 404. Network required.
 *   --article-probes=N Article URLs of the sitemap requested live (default 400).
 *   --sample=N         Company sample size for check (B) (default 200).
 *   --limit=N          Sample offending URLs printed per check (default 20).
 *   --json=<path>      Write a structured JSON report to <path>.
 *
 * Exit code: 0 when no would-be-404s are found, 1 otherwise (CI-ready).
 */

import { readFile, access, mkdtemp, rm, readdir, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import {
  SECTION_TREE_FANOUT_SECTIONS,
  legacyTicinoTreeBucket,
  sectionTreeBucket,
  sectionUsesHashFanout,
} from '../infra/cloudflare-worker/ticino-tree-bucket.js';
import { createSectionTreeLayoutReader } from '../infra/cloudflare-worker/section-tree-layout.js';
import { SECTION_TREE_LAYOUT_REGISTRY_URL } from '../infra/cloudflare-worker/section-tree-layout-schema.js';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import https from 'node:https';
import { flatString } from './lib/flat-string.mjs';
import { readJsonFile } from './lib/read-large-json.mjs';
import { CORPUS_ACCOUNT_PAUSED } from './ci/lib/corpus-account-pause.mjs';
import { CORPUS_ARTICLE_SHARD_OWNER } from './lib/corpus-identity.mjs';
// Exercise the REAL newsletter URL builder, not a frozen copy of the bug — so
// check (B) auto-resolves once companyPageUrl is fixed AND catches any future
// prefix/slug regression (the builder is the single source of truth).
// `companyHubUrlIfEmitted` + `buildCompanyHubSlugSet` are the production GATE
// (issue #3557): the raw `companyPageUrl` builds a URL for every company
// unconditionally, but the build only ever EMITS a hub page at this (Ticino
// board) URL for companies with >=1 active TI job — a non-TI-only company
// gets a *different* per-canton hub URL instead, never this one. Testing the
// ungated builder flagged companies the real newsletter never even links.
import {
  slugifyCompanyName,
  buildCompanyHubSlugSet,
  companyHubUrlIfEmitted,
} from '../services/newsletter-content.mjs';
import { SECTION_LEGACY_TI as SECTION_BY_LOCALE } from '../build-plugins/shared/cantonResolvers.mjs';
import { listSliceFilePaths } from './lib/crawler-slice-files.mjs';

const execFileP = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DIST = join(ROOT, 'dist');
const DATA_DIR = join(ROOT, 'data');
const HOST = 'https://frontaliereticino.ch';
const sectionTreeLayoutReader = createSectionTreeLayoutReader({ url: SECTION_TREE_LAYOUT_REGISTRY_URL });
const GITHUB_COMMIT_API = 'https://api.github.com/repos/valerielinc-ops/frontaliere-si-o-no/commits';

// ── Locale routing maps ──────────────────────────────────────────────────────
// SECTION_BY_LOCALE is imported (not copied) from cantonResolvers.SECTION_LEGACY_TI,
// so a TI section rename can no longer leave this audit pointing at dead paths.
const LOCALE_PREFIX = { it: '', en: '/en', de: '/de', fr: '/fr' };
const COMPANY_ROUTE_PREFIX = {
  it: 'azienda',
  en: 'company',
  de: 'unternehmen',
  fr: 'entreprise',
};
const SHARD_REPOS = {
  en: 'valerielinc-ops/frontaliere-en',
  de: 'valerielinc-ops/frontaliere-de',
  fr: 'valerielinc-ops/frontaliere-fr',
};

// Canton-section shards (issue #3173 root cause, added 2026-07-03; GENERALIZED
// 2026-07-19 from Ticino-only — see below). PR #3177 (2026-06-30) carved the
// Ticino job/company section out of the IT apex AND every en/de/fr locale
// shard into FOUR dedicated per-locale Pages repos (frontaliere-ticino-<loc>),
// gated by the `TICINO_SHARD_LIVE` repo variable (flipped true
// 2026-07-01T06:30Z — see docs/TICINO-SHARD-RUNBOOK.md). Once live,
// strip-section-subtree.sh removes the section's subtree from the apex and
// from every locale shard's own dist before push — the content is real and
// served (via the locale-router Worker → origin-<section>-<loc>), just no
// longer present in SHARD_REPOS' trees. This script's shard map was never
// updated in PR #3177 (post-deploy-validate-dist.yml's rehydrate step was, in
// the same PR — this was the missed sibling), so from 2026-07-01 onward EVERY
// Ticino-section en/de/fr page was a false-positive 404-risk (19 real
// offenders on 06-30 → 3581 false + real by 07-02). To not repeat that when a
// 3rd/4th section is added, this now reads section×locale from the SAME
// single-source-of-truth JSON the rest of the shard mechanism uses
// (scripts/lib/section-shard-slugs.json — shared with push-section-shard.sh /
// strip-section-subtree.sh / post-deploy-validate-dist.yml's rehydrate_section
// / locale-router.js's SECTION_ROUTES) instead of a second hardcoded copy, so
// a future section is covered automatically with no change here.
const SECTION_SLUGS = JSON.parse(
  readFileSync(join(ROOT, 'scripts/lib/section-shard-slugs.json'), 'utf8')
);
// Per-section GitHub owner override (default valerielinc-ops) — see
// scripts/lib/section-shard-owners.json header comment for why a section
// moves owner (stuck Pages cert on the default account).
const SECTION_OWNERS = Object.assign({}, ...['section-shard-owners.json', 'section-shard-site-owners.json'].map(
  (file) => JSON.parse(readFileSync(join(ROOT, 'scripts/lib', file), 'utf8')),
));
const SECTION_SHARD_REPOS = Object.fromEntries(
  Object.keys(SECTION_SLUGS)
    .filter((section) => !section.startsWith('_'))
    .map((section) => [
      section,
      Object.fromEntries(
        Object.keys(SECTION_SLUGS[section]).map((loc) => [
          loc,
          `${SECTION_OWNERS[section] || 'valerielinc-ops'}/frontaliere-${section}-${loc}`,
        ])
      ),
    ])
);

// Degenerate-clone floor: a successful clone of a real locale shard returns
// hundreds of thousands of served pages, whereas an empty/partial tree (renamed
// repo, failed push, rate-limited clone) returns ≈0 → without the floor that
// near-zero count makes EVERY sitemap URL for the locale look unserved and
// poisons the report with tens of thousands of false 404s. The floor catches
// that. It is NOT an assertion that a shard must ALWAYS exceed it: an
// early-stage locale could legitimately sit below 1000, in which case a fixed
// floor would put the monitor permanently RED (alert fatigue → real 404s
// ignored). So the floor is overridable — globally via AUDIT_404_SHARD_FLOOR or
// per-locale via AUDIT_404_SHARD_FLOOR_<LOC> (e.g. AUDIT_404_SHARD_FLOOR_FR=0
// disables it for a brand-new fr shard) — without a code change. Same intent as
// the configurable `opts.floor` in scripts/lib/compat-paths-floor-guard.mjs
// (kept separate: that guard compares prev/next of an on-disk accumulator;
// this is a fresh-clone size check with no prior state to diff against).
const DEFAULT_SHARD_FLOOR = 1000;
function shardFloor(loc) {
  const raw = process.env[`AUDIT_404_SHARD_FLOOR_${loc.toUpperCase()}`]
    ?? process.env.AUDIT_404_SHARD_FLOOR;
  if (raw == null) return DEFAULT_SHARD_FLOOR;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_SHARD_FLOOR;
}
// Same floor guard, separate knobs, for the Ticino shards (~222k pages each per
// docs/TICINO-SHARD-RUNBOOK.md — degenerate-clone risk is identical to the
// locale shards, so reuse DEFAULT_SHARD_FLOOR unless overridden).
function sectionShardFloor(section, loc) {
  const sectionUpper = section.toUpperCase();
  const raw = process.env[`AUDIT_404_${sectionUpper}_SHARD_FLOOR_${loc.toUpperCase()}`]
    ?? process.env[`AUDIT_404_${sectionUpper}_SHARD_FLOOR`];
  if (raw == null) return DEFAULT_SHARD_FLOOR;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_SHARD_FLOOR;
}

// ── CLI args ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const args = new Map();
for (const a of argv) {
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    args.set(k, v ?? true);
  }
}
const NO_SHARDS = args.has('no-shards');
const LIVE = args.has('live');
const LIVE_N = LIVE ? Number(args.get('live') === true ? 12 : args.get('live')) : 0;
const ARTICLE_PROBES = Number(args.get('article-probes') ?? 400);
const SAMPLE = Number(args.get('sample') ?? 200);
const LIMIT = Number(args.get('limit') ?? 20);
const JSON_OUT = args.get('json')
  ? (isAbsolute(String(args.get('json'))) ? String(args.get('json')) : join(ROOT, String(args.get('json'))))
  : null;

const log = (...m) => process.stderr.write(m.join(' ') + '\n');

const isPausedArticleRepo = (repo) => CORPUS_ACCOUNT_PAUSED && repo.startsWith(`${CORPUS_ARTICLE_SHARD_OWNER}/`);

/**
 * Sections whose repos belong to the paused corpus owner. From 2026-11-29 this
 * audit refused to run at all because of them, and measured nothing else for a
 * month. Their repos are still never read; their URLs are requested live.
 */
const PAUSED_ARTICLE_SECTIONS = new Set(Object.entries(SECTION_SHARD_REPOS)
  .filter(([, repos]) => Object.values(repos).some(isPausedArticleRepo))
  .map(([section]) => section));

function shardCloneTasks(repos, pausedSections) {
  return Object.entries(repos)
    .filter(([section]) => !pausedSections.has(section))
    .flatMap(([section, byLoc]) => Object.entries(byLoc).map(([loc, repo]) => ({ section, loc, repo })));
}

/**
 * Evenly spaced URLs, starting one place later every day. Rounding the step up
 * keeps each day within `size` and gives every URL its day: none is left over.
 */
function articleProbeSample(paths, size, day) {
  if (size <= 0) return [];
  const step = Math.max(1, Math.ceil(paths.length / size));
  return paths.filter((_path, index) => index % step === day % step);
}

/** 404 and 410 are missing pages; no answer, a refusal or a server error measures nothing. */
function articleProbeVerdict(results) {
  const unserved = results.filter(({ status }) => status === 404 || status === 410).map(({ path }) => path);
  const unmeasured = results.filter(({ status }) => status < 200 || (status >= 400 && status !== 404 && status !== 410));
  return { unserved, unmeasured, reliable: results.length > 0 && unmeasured.length <= results.length / 10 };
}

// ── HTTPS GET with timeout + one-redirect-follow (stdlib only) ───────────────
function fetchText(url, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'audit-404-risk/1.0' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        fetchText(new URL(res.headers.location, url).toString(), timeoutMs).then(resolve, reject);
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Timeout fetching ${url}`)));
  });
}

// The deployed apex commit is published as a SHA, not as a timestamp. Prefer
// the local checkout (cheap and offline); scheduled audit checkouts are shallow
// and often do not contain the deployed commit, so fall back to the public
// commit API. If both sources fail, callers keep the fail-closed verdict for a
// missing hub rather than treating an unmeasurable snapshot as skew.
async function resolveApexCommitAt(sha) {
  if (!sha) return null;
  try {
    const { stdout } = await execFileP(
      'git',
      ['show', '-s', '--format=%cI', `${sha}^{commit}`],
      { timeout: 8_000, maxBuffer: 1024 * 1024 },
    );
    const local = stdout.trim();
    if (Number.isFinite(Date.parse(local))) return local;
  } catch { /* shallow checkout or unavailable object — use the API below */ }

  try {
    const raw = await fetchText(`${GITHUB_COMMIT_API}/${encodeURIComponent(sha)}`);
    const payload = JSON.parse(raw);
    const remote = payload?.commit?.committer?.date || payload?.commit?.author?.date;
    if (Number.isFinite(Date.parse(remote))) return remote;
    log(`[404]   WARN deployed commit ${sha} has no usable timestamp`);
  } catch (error) {
    log(`[404]   WARN could not resolve deployed commit time for ${sha}: ${error.message}`);
  }
  return null;
}

function headStatus(url, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    const req = https.request(url, { method: 'GET', headers: { 'User-Agent': 'audit-404-risk/1.0' } }, (res) => {
      res.resume();
      resolve(res.statusCode || 0);
    });
    req.on('error', () => resolve(-1));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(-1); });
    req.end();
  });
}

// ── Path normalisation: strip host, fragment, query, trailing slash ──────────
function normPath(input) {
  let p;
  try {
    p = new URL(input, HOST).pathname;
  } catch {
    p = String(input).split('#')[0].split('?')[0];
  }
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

function localeOf(path) {
  if (path.startsWith('/en/') || path === '/en') return 'en';
  if (path.startsWith('/de/') || path === '/de') return 'de';
  if (path.startsWith('/fr/') || path === '/fr') return 'fr';
  return 'it';
}

// ── extract <loc> entries from a sitemap (non-validating regex) ──────────────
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

// Localised sitemap variants are commonly emitted as xhtml:link alternates
// inside the same <url> block rather than as their own <loc>. Check (A) must
// continue to count only <loc> entries, while check (B) needs the complete
// deployed URL inventory to distinguish a newly published source record from
// a hub that the deployed build forgot to emit.
function extractAlternateHrefs(xml) {
  const out = [];
  const re = /<xhtml:link\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) out.push(flatString(m[2].trim()));
  return out;
}

// ── Served-path set construction ─────────────────────────────────────────────
// A served path is the route a user hits, normalised (no trailing slash). For
// shard trees, the file entry `<route>/index.html` (or `<route>.html`) yields
// the route `/<route>`.
function treeEntryToRoute(entry, section = null, loc = null, fannedSections = null) {
  // entry e.g. "de/<job-section>/x/index.html" → "/de/<job-section>/x"
  //            "de.html"                          → "/de"
  const toPublicRoute = (value) => {
    let route = value.replace(/\/index\.html$/i, '');
    if (route.endsWith('.html')) route = route.slice(0, -'.html'.length);
    return route;
  };
  let e = toPublicRoute(entry);

  // Hash-fanned section shards are physically fanned out as
  // `<section>/_tree/<hash-bucket>/<canonical-entry>` to keep GitHub tree
  // objects under their size limit. The Pages worker serves the canonical
  // route without `_tree/<bucket>`; counting the storage path verbatim makes
  // every fanned-out URL look absent from the served set. Keep this mapping
  // scoped to sections that use hash-v1 and derive the public section prefix
  // from the shared slug manifest so unrelated shards remain untouched.
  const sectionSlug = sectionUsesHashFanout(section, fannedSections) && loc
    ? SECTION_SLUGS[section]?.[loc]
    : null;
  if (sectionSlug) {
    const routeRoot = loc === 'it' ? sectionSlug : `${loc}/${sectionSlug}`;
    const fanoutPrefix = `${routeRoot}/_tree/`;
    if (entry.startsWith(fanoutPrefix)) {
      const bucketAndEntry = entry.slice(fanoutPrefix.length);
      const bucketEnd = bucketAndEntry.indexOf('/');
      if (bucketEnd > 0 && bucketEnd < bucketAndEntry.length - 1) {
        const bucket = bucketAndEntry.slice(0, bucketEnd);
        const canonicalEntry = bucketAndEntry.slice(bucketEnd + 1);
        const topLevelName = canonicalEntry.split('/')[0];
        const expectedBuckets = new Set([sectionTreeBucket(topLevelName)]);
        if (section === 'ticino') expectedBuckets.add(legacyTicinoTreeBucket(topLevelName));
        // The router derives this exact bucket from the public first-level
        // entry. Accept the historical first-two-character bucket only while
        // old Ticino trees remain published during the hash-v1 rollout; an
        // unrelated bucket is still a real 404 risk and must not be
        // normalized into a false-positive served route.
        if (expectedBuckets.has(bucket)) e = toPublicRoute(`${routeRoot}/${canonicalEntry}`);
      }
    }
  }

  return normPath('/' + e);
}

// Returns the list of tracked file paths, or `null` if the repo has no
// commits yet (a genuinely empty repo — e.g. a section shard repo freshly
// `gh repo create`d but not yet seeded by the first push-section-shard.sh
// run). That's NOT a degenerate clone: the section's content is simply still
// served from wherever it hasn't been stripped from yet, so callers that can
// tolerate a not-yet-seeded shard should treat `null` as "0 pages, skip the
// floor check" rather than a failure. Any other clone/list error still
// throws (auth, network, wrong repo name — real problems).
// Bounded-concurrency mapper — mirrors the MAX_PARALLEL=4 cap used for
// section-shard push/pack/rehydrate elsewhere in the pipeline (conservative
// margin against runner disk/network limits when fanning out across up to
// ~27 sections x 4 locales of `git clone`).
async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// The Worker can recover a non-IT job-detail orphan with a registry alias. The
// audit mirrors only the v2 contract here: the release marker selects immutable
// bytes and the djb2-xor bucket key keeps the lookup bounded to the buckets
// represented by this run's offenders. A missing marker/map is deliberately
// not evidence of a redirect, so the original offender remains visible.
const JOB_CANON_CDN_BASE = 'https://cdn.frontaliereticino.ch';
const JOB_CANON_V2_SHARD_COUNT = 4096;
// Keep each release-map batch small enough to bound transient response bytes,
// while processing every requested bucket.  The former all-or-nothing cap
// skipped alias recovery entirely as soon as a large sitemap crossed 64
// buckets, turning verified redirects into thousands of false 404s.
const JOB_CANON_ALIAS_MAX_BUCKETS = 64;
const JOB_CANON_ALIAS_MAX_CONCURRENCY = 4;
const JOB_CANON_ALIAS_FETCH_TIMEOUT_MS = 5_000;
const JOB_DETAIL_RE =
  /^(?:\/(?:en|de|fr))?\/(?:cerca-lavoro|find-jobs|jobs-im|jobs-in|trouver-emploi|job-search|jobsuche|recherche-emploi)-[a-z-]+\/([^/]+)(?:\/(\d+))?\/?$/;

function isValidJobCanonBuildId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 20
    && /^[0-9]+$/.test(value);
}

// Mirrors the Worker/plugin's lowerSegment rule for a single path segment.
function lowerSegment(seg) {
  try {
    return decodeURIComponent(seg).toLowerCase();
  } catch {
    return seg.toLowerCase();
  }
}

function jobCanonV2ShardKey(slug) {
  let hash = 5381;
  for (let i = 0; i < slug.length; i++) {
    hash = ((hash * 33) ^ slug.charCodeAt(i)) >>> 0;
  }
  return (hash % JOB_CANON_V2_SHARD_COUNT).toString(16).padStart(3, '0');
}

function jobCanonV2MapUrl(buildId, bucket) {
  if (!isValidJobCanonBuildId(buildId) || !/^[0-9a-f]{3}$/.test(bucket)) return null;
  return new URL(`/job-canon/releases/${buildId}/v2/${bucket}.json`, JOB_CANON_CDN_BASE).toString();
}

function isLocaleCanonicalJobDetail(path, locale) {
  if (!JOB_DETAIL_RE.test(path)) return false;
  // Use the same registered section routes as the served-inventory check.
  const owner = shardOwnerOf(path);
  return owner.kind === 'section' && owner.loc === locale;
}

function jobCanonAliasTarget(aliasPath, locale) {
  if (typeof aliasPath !== 'string' || !['it', 'en', 'de', 'fr'].includes(locale)) return null;
  const trimmed = aliasPath.replace(/\/+$/, '');
  const inLocale = locale === 'it'
    ? trimmed.startsWith('/') && !/^\/(?:en|de|fr)\//.test(trimmed)
    : trimmed.startsWith(`/${locale}/`);
  if (!trimmed || !inLocale || trimmed.includes('//') || trimmed.includes('?') || trimmed.includes('#')) return null;
  const normalized = normPath(`${trimmed}/`);
  return localeOf(normalized) === locale && isLocaleCanonicalJobDetail(normalized, locale)
    ? normalized
    : null;
}

function jobCanonAliasCandidate(path) {
  const normalized = normPath(path);
  const match = JOB_DETAIL_RE.exec(normalized);
  if (!match) return null;
  const locale = localeOf(normalized);
  if (!isLocaleCanonicalJobDetail(normalized, locale)) return null;
  // This recovery is intentionally non-IT only. IT paths must remain audit
  // offenders even if a future map happens to contain an alias.it value.
  if (locale === 'it') return null;
  const slug = lowerSegment(match[1]);
  if (!slug) return null;
  return { path: normalized, locale, slug, bucket: jobCanonV2ShardKey(slug) };
}

function recoverJobCanonAliases(offenders, served, mapsByBucket) {
  const recovered = [];
  const remaining = [];
  for (const original of offenders) {
    const candidate = jobCanonAliasCandidate(original);
    if (!candidate) {
      remaining.push(original);
      continue;
    }
    const map = mapsByBucket instanceof Map ? mapsByBucket.get(candidate.bucket) : null;
    const entry = map && typeof map === 'object' && !Array.isArray(map)
      ? map[candidate.slug]
      : null;
    // Mirror jobCanonTarget() in the Worker: a current slug stores a section
    // prefix directly on entry[locale], while a localized-slug migration
    // stores the complete destination under entry.alias[locale].
    const prefix = entry && typeof entry === 'object' && !Array.isArray(entry)
      ? entry[candidate.locale]
      : null;
    const alias = entry && typeof entry === 'object' && !Array.isArray(entry)
      && entry.alias && typeof entry.alias === 'object' && !Array.isArray(entry.alias)
      ? entry.alias[candidate.locale]
      : null;
    const rawTarget = typeof prefix === 'string' && prefix
      ? `${prefix.replace(/\/+$/, '')}/${candidate.slug}/`
      : alias;
    const target = jobCanonAliasTarget(rawTarget, candidate.locale);
    if (!target || target === candidate.path || !served?.has(target)) {
      remaining.push(original);
      continue;
    }
    recovered.push({
      source: original,
      locale: candidate.locale,
      slug: candidate.slug,
      target,
      bucket: candidate.bucket,
    });
  }
  return { recovered, remaining };
}

async function lookupJobCanonAliases(offenders, served) {
  const candidates = offenders.map(jobCanonAliasCandidate).filter(Boolean);
  const buckets = [...new Set(candidates.map(({ bucket }) => bucket))];
  const noRecovery = (lookup) => ({ recovered: [], remaining: offenders, lookup });
  if (buckets.length === 0) {
    return noRecovery({ status: 'not-needed', bucketsRequested: 0, mapsLoaded: 0, mapsUnavailable: 0 });
  }
  let buildId;
  try {
    buildId = (await fetchText(
      `${JOB_CANON_CDN_BASE}/cdn-build-id.txt`,
      JOB_CANON_ALIAS_FETCH_TIMEOUT_MS,
    )).trim();
  } catch (error) {
    log(`[404]   WARN job-canon v2 marker unavailable (${error.message}) — keeping ${offenders.length} offender(s)`);
    return noRecovery({ status: 'marker-unavailable', bucketsRequested: buckets.length, mapsLoaded: 0, mapsUnavailable: buckets.length });
  }
  if (!isValidJobCanonBuildId(buildId)) {
    log('[404]   WARN job-canon v2 marker invalid — keeping sitemap offender(s)');
    return noRecovery({ status: 'marker-invalid', bucketsRequested: buckets.length, mapsLoaded: 0, mapsUnavailable: buckets.length });
  }

  const loadBatch = (buckets) => mapPool(buckets, JOB_CANON_ALIAS_MAX_CONCURRENCY, async (bucket) => {
    try {
      const raw = await fetchText(jobCanonV2MapUrl(buildId, bucket), JOB_CANON_ALIAS_FETCH_TIMEOUT_MS);
      const map = JSON.parse(raw);
      if (!map || typeof map !== 'object' || Array.isArray(map)) return { bucket, map: null };
      return { bucket, map };
    } catch {
      return { bucket, map: null };
    }
  });
  let mapsLoaded = 0;
  let remaining = offenders;
  const recovered = [];
  for (let offset = 0; offset < buckets.length; offset += JOB_CANON_ALIAS_MAX_BUCKETS) {
    const batch = buckets.slice(offset, offset + JOB_CANON_ALIAS_MAX_BUCKETS);
    const batchMaps = new Map();
    for (const { bucket, map } of await loadBatch(batch)) {
      if (map) batchMaps.set(bucket, map);
    }
    mapsLoaded += batchMaps.size;
    const batchRecovery = recoverJobCanonAliases(remaining, served, batchMaps);
    recovered.push(...batchRecovery.recovered);
    remaining = batchRecovery.remaining;
  }
  return {
    recovered,
    remaining,
    lookup: {
      status: 'available',
      buildId,
      bucketsRequested: buckets.length,
      mapsLoaded,
      mapsUnavailable: buckets.length - mapsLoaded,
      batchSize: JOB_CANON_ALIAS_MAX_BUCKETS,
      maxConcurrency: JOB_CANON_ALIAS_MAX_CONCURRENCY,
    },
  };
}

// ── Deploy-generation provenance (issue #4079) ──────────────────────────────
// Every shard push stamps the SOURCE repo's commit into its own commit
// subject: push-section-shard.sh writes "<section>-<loc> shard <sha8> (run
// <run_id>)" and push-locale-shard.sh writes "locale shard <loc> <sha8> (run
// <run_id>)". Both scripts also write .shard-source, which forces a lightweight
// commit when the served bytes are unchanged. The apex publishes the same
// commit as /commit-hash.txt. That pair is what lets this audit tell "this URL
// has no page" apart from "these two snapshots are from different deploys" —
// see resolveApexGeneration().
const SHA8_IN_SUBJECT = /\b([0-9a-f]{8})\b/;

function shaFromSubject(subject) {
  const m = SHA8_IN_SUBJECT.exec(String(subject || ''));
  return m ? m[1] : null;
}

async function listShardTree(repo) {
  if (isPausedArticleRepo(repo)) throw new Error(`corpus-owned article section shard reads are paused; refusing to clone ${repo}`);
  const dir = await mkdtemp(join(tmpdir(), 'audit404-'));
  try {
    await execFileP('git', [
      'clone', '--filter=blob:none', '--no-checkout', '--depth', '1', '--quiet',
      `https://github.com/${repo}.git`, dir,
    ], { maxBuffer: 64 * 1024 * 1024 });
    try {
      // `-z`, and it is load-bearing — NOT a micro-optimisation.
      //
      // With its default `core.quotePath=true`, git QUOTES any path containing
      // a non-ASCII byte: it wraps the name in literal double quotes and
      // octal-escapes the bytes, so
      //
      //   de/grenzgaenger-artikel/88-jährige-frau-…/index.html
      //
      // comes back as the 46-character-longer
      //
      //   "de/grenzgaenger-artikel/88-j\303\244hrige-frau-…/index.html"
      //
      // treeEntryToRoute() then fails to strip `/index.html` (the string ends
      // in `"`, not `l`) and normPath() percent-encodes the quote and the
      // backslashes, so the served set gains a junk `/%22de/…` route and LOSES
      // the real one. Every URL whose slug carries an umlaut or an accent then
      // reads as "no served page".
      //
      // That is issue #5244 exactly: 85 reported 404s, every single one of
      // them percent-encoded (`%C3%A4`, `%C3%B6`, `%C3%A0`, …) and every
      // single one returning HTTP 200 live. It survived six recurrences and a
      // `needs-human` parking because the offenders look like the publish-skew
      // this audit already knows about — but skew moves between runs, and this
      // is deterministic: the same slugs, every day, for as long as they
      // contain a non-ASCII character.
      //
      // `-z` emits NUL-separated raw bytes and is not subject to
      // `core.quotePath` at all, so this cannot regress if a runner's global
      // git config differs. (Checked 2026-08-07: the shards store NFC, the
      // same normalisation the sitemap emits, so no case folding is needed
      // here — only the quoting was ever wrong.)
      const { stdout } = await execFileP('git', ['-C', dir, 'ls-tree', '-r', '--name-only', '-z', 'HEAD'], {
        maxBuffer: 256 * 1024 * 1024,
      });
      const entries = stdout.split('\0').filter(Boolean);
      // Free: the commit is already local from the --depth 1 clone.
      let generation = null;
      try {
        const { stdout: head } = await execFileP('git', ['-C', dir, 'log', '-1', '--format=%s%x09%cI'], {
          maxBuffer: 1024 * 1024,
        });
        const [subject, at] = head.trim().split('\t');
        generation = { sha: shaFromSubject(subject), at: at || null, subject: (subject || '').slice(0, 120) };
      } catch { /* provenance is best-effort — absence downgrades to "cannot classify" */ }
      return { entries, generation };
    } catch (err) {
      if (/Not a valid object name HEAD/.test(String(err.stderr || err.message || ''))) return null;
      throw err;
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Local-dist fallback for main IT pages (used only if dist/ exists with HTML).
async function listDistRoutes() {
  const routes = new Set();
  async function walk(dir, rel) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const abs = join(dir, ent.name);
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) await walk(abs, r);
      else if (ent.name.endsWith('.html')) routes.add(treeEntryToRoute(r));
    }
  }
  try {
    const s = await stat(DIST);
    if (!s.isDirectory()) return null;
  } catch { return null; }
  await walk(DIST, '');
  return routes.size >= 10 ? routes : null;
}

async function buildServedSet() {
  const served = new Set();
  const meta = {
    shards: {},
    sectionShards: {},
    itSource: null,
    distRoutes: 0,
    // Filled below: which deploy each side of the comparison came from.
    generation: { apexSha: null, apexAt: null, shards: {}, sectionShards: {} },
  };

  // Main IT routes: prefer local dist; else use the live IT sitemap <loc>s.
  const distRoutes = await listDistRoutes();
  if (distRoutes) {
    meta.itSource = 'local-dist';
    meta.distRoutes = distRoutes.size;
    for (const r of distRoutes) served.add(r);
  } else {
    meta.itSource = 'live-sitemap';
  }

  // Shard routes: clone each shard tree (unless --no-shards).
  if (!NO_SHARDS) {
    const fannedSections = await sectionTreeLayoutReader.sections({ requireRegistry: true });
    for (const [loc, repo] of Object.entries(SHARD_REPOS)) {
      log(`[404] listing ${loc} shard tree (${repo}) …`);
      // These locale shards must ALWAYS have content (unlike section shards
      // below) — a `null` here (empty repo) is exactly as bad as n=0 from a
      // truncated tree, so it flows into the same floor check rather than a
      // silent skip.
      const result = await listShardTree(repo);
      const entries = result?.entries ?? [];
      meta.generation.shards[loc] = result?.generation ?? null;
      let n = 0;
      for (const e of entries) {
        if (!/\.html$/i.test(e)) continue;
        served.add(treeEntryToRoute(e));
        n++;
      }
      const floor = shardFloor(loc);
      meta.shards[loc] = n;
      log(`[404]   ${loc}: ${n} served pages (floor ${floor})`);
      // Fail loud on a degenerate clone (renamed repo, failed push, rate-limit
      // returning an empty/partial tree). Without this, n≈0 makes EVERY sitemap
      // URL for that locale look unserved → a report poisoned with tens of
      // thousands of false 404s. See shardFloor() for why the floor is
      // overridable (legitimately-small early-stage shard ≠ broken clone).
      if (n < floor) {
        throw new Error(`shard ${loc} (${repo}) returned only ${n} pages (< floor ${floor}) — degenerate clone, refusing to emit a poisoned report. If this locale is legitimately smaller than the floor, lower it via AUDIT_404_SHARD_FLOOR_${loc.toUpperCase()} (or AUDIT_404_SHARD_FLOOR).`);
      }
    }

    // Canton-section shards (Ticino/Svizzera/Zurigo, issue #3173): additive to
    // the locale shards above, NOT a replacement — once a section's
    // `<SECTION>_SHARD_LIVE` flips, its subtree is stripped out of the IT apex
    // and out of every en/de/fr locale shard, so without this loop every page
    // in that section looks unserved even though it's live on
    // frontaliere-<section>-<loc>. See SECTION_SHARD_REPOS comment.
    for (const section of Object.keys(SECTION_SHARD_REPOS)) {
      if (PAUSED_ARTICLE_SECTIONS.has(section)) {
        meta.sectionShards[section] = 'requested live';
        continue;
      }
      meta.sectionShards[section] = {};
      meta.generation.sectionShards[section] = {};
    }
    const shardTasks = shardCloneTasks(SECTION_SHARD_REPOS, PAUSED_ARTICLE_SECTIONS);
    // Bounded concurrency (MAX_PARALLEL=4, same cap as the push/pack/rehydrate
    // loops this mirrors): up to ~27 sections x 4 locales of `git clone` run
    // one-at-a-time here used to be the slow path this audit shares with the
    // deploy pipeline it audits.
    await mapPool(shardTasks, 4, async ({ section, loc, repo }) => {
      log(`[404] listing ${loc} ${section} shard tree (${repo}) …`);
      const result = await listShardTree(repo);
      const entries = result === null ? null : result.entries;
      meta.generation.sectionShards[section][loc] = result?.generation ?? null;
      if (entries === null) {
        // Genuinely empty repo (no commits) — this section isn't seeded/
        // live yet (e.g. a new section between `gh repo create` and its
        // first push-section-shard.sh run). Its content is still fully
        // served from wherever it hasn't been stripped from, so this
        // contributes 0 pages with NO floor check — not a degenerate-clone
        // regression. See listShardTree()'s doc comment.
        meta.sectionShards[section][loc] = null;
        log(`[404]   ${section}-${loc}: not seeded yet (empty repo) — skipping`);
        return;
      }
      let n = 0;
      for (const e of entries) {
        if (!/\.html$/i.test(e)) continue;
        served.add(treeEntryToRoute(e, section, loc, fannedSections));
        n++;
      }
      const floor = sectionShardFloor(section, loc);
      meta.sectionShards[section][loc] = n;
      log(`[404]   ${section}-${loc}: ${n} served pages (floor ${floor})`);
      // Same degenerate-clone guard as the locale shards above — a renamed
      // repo / failed push / rate-limited clone must fail loud, not
      // silently report tens of thousands of false section-scoped 404s.
      if (n < floor) {
        throw new Error(`${section} shard ${loc} (${repo}) returned only ${n} pages (< floor ${floor}) — degenerate clone, refusing to emit a poisoned report. If this is expected (e.g. ${section.toUpperCase()}_SHARD_LIVE rolled back), lower it via AUDIT_404_${section.toUpperCase()}_SHARD_FLOOR_${loc.toUpperCase()} (or AUDIT_404_${section.toUpperCase()}_SHARD_FLOOR).`);
      }
    });
  }
  return { served, meta };
}

// Membership test that tolerates the IT-from-sitemap and no-shards modes.
function makeResolver(served, meta) {
  return (path) => {
    const loc = localeOf(path);
    // IT, when we only have the live sitemap (no dist): the sitemap IS the IT
    // served set, so IT-sitemap members resolve by construction; we cannot
    // independently disprove an IT path, so treat IT as resolvable here and
    // rely on (B)/live for IT link checks.
    if (loc === 'it' && meta.itSource === 'live-sitemap' && meta.distRoutes === 0) {
      return true; // IT path not independently disprovable without local dist
    }
    if (NO_SHARDS && loc !== 'it') return true; // shards skipped → can't disprove
    return served.has(path);
  };
}

// ── Publish-generation classification (issue #4079) ─────────────────────────
//
// WHY THIS EXISTS. This audit compares the LIVE apex sitemap against the LIVE
// shard repos' git trees. Those are two DIFFERENT publication channels with
// different latencies: a shard goes live the instant push-section-shard.sh
// force-pushes it, while the apex sitemap only goes live once
// deploy-publish.yml's `actions/deploy-pages` finishes. The deploy is not
// atomic across ~110 repos, so at any given moment the two sides can be from
// different deploys — and then a URL "missing" from a shard tree is not
// evidence of a 404, it is evidence of a snapshot skew this audit cannot see.
//
// Measured (2026-08-05), five consecutive daily runs: 32 · 0 · 0 · 97 · 0
// offenders, ZERO of them persisting into the next run, and 5/5 sampled
// offenders from the 97-offender run returning HTTP 200 live. The 32-offender
// run (2026-08-01) was ENTIRELY `…/2026-07` month-scoped URLs — a July
// sitemap measured against August shard trees, which is the skew signature in
// its purest form.
//
// So the offenders are classified, not suppressed: every one is still listed
// in the report and in the issue body. What changes is which ones FAIL the
// audit — only those whose owning shard is from the same deploy as the
// sitemap, i.e. the ones where "no served page" is a sound conclusion. A
// URL attributed to an off-generation shard is a measurement artifact, and
// reporting it as a silent 404 is what made this issue unactionable enough to
// be parked `needs-human` after six recurrences.
//
// This is strictly MORE information, never less: nothing is hidden, and the
// per-shard generation table now surfaces publish drift the audit previously
// could not see at all.

// Route prefix → owning section shard, from the same single source of truth
// the shard mechanism itself uses (section-shard-slugs.json).
const SECTION_BY_ROUTE_PREFIX = new Map();
for (const [section, byLoc] of Object.entries(SECTION_SLUGS)) {
  if (section.startsWith('_')) continue;
  for (const [loc, slug] of Object.entries(byLoc)) {
    if (!slug) continue;
    SECTION_BY_ROUTE_PREFIX.set(loc === 'it' ? `/${slug}` : `/${loc}/${slug}`, { section, loc });
  }
}

/** Which repo actually serves this path: a section shard, a locale shard, or the apex. */
function shardOwnerOf(path) {
  const loc = localeOf(path);
  const segs = path.split('/').filter(Boolean);
  const prefix = loc === 'it' ? `/${segs[0] ?? ''}` : `/${segs[0] ?? ''}/${segs[1] ?? ''}`;
  const section = SECTION_BY_ROUTE_PREFIX.get(prefix);
  if (section) return { kind: 'section', section: section.section, loc };
  if (loc !== 'it') return { kind: 'locale', loc };
  return { kind: 'apex', loc };
}

function ownerGeneration(owner, gen) {
  if (owner.kind === 'section') return gen.sectionShards?.[owner.section]?.[owner.loc] ?? null;
  if (owner.kind === 'locale') return gen.shards?.[owner.loc] ?? null;
  return null;
}

/**
 * 'unserved'     — the owning shard is from the SAME deploy as the sitemap, so
 *                  the page really is absent. This is what fails the audit.
 * 'publish-skew' — the owning shard is from a DIFFERENT deploy, so the two
 *                  sides are not comparable for this URL.
 *
 * Every ambiguity resolves to 'unserved': no apex sha, no shard provenance,
 * an apex-owned path — all keep today's behaviour rather than quietly
 * excusing an offender.
 */
function classifyOffender(path, gen) {
  if (!gen?.apexSha) return 'unserved';
  const owner = shardOwnerOf(path);
  if (owner.kind === 'apex') return 'unserved';
  const g = ownerGeneration(owner, gen);
  if (!g || !g.sha) return 'unserved';
  return gen.apexSha.startsWith(g.sha) ? 'unserved' : 'publish-skew';
}

function splitByGeneration(paths, gen) {
  const unserved = [];
  const skew = [];
  for (const p of paths) (classifyOffender(p, gen) === 'unserved' ? unserved : skew).push(p);
  return { unserved, skew };
}

// A shard that is merely off-generation is a transient: the deploy is still
// in flight. A shard that has not been pushed for this long has stopped
// publishing, and deferring its URLs forever would be exactly the silent skip
// this classification must not become. Deploys run every ~2.5 h, so 24 h is
// ~10 missed deploys. The publisher writes .shard-source even when the served
// tree is byte-identical, so this age check now measures a missing publication
// event rather than merely a low-activity shard. Overridable for a deliberately
// frozen shard.
const SHARD_MAX_AGE_H = Number(process.env.AUDIT_404_SHARD_MAX_AGE_H ?? 24);

/** Flatten the per-shard generation table into a compact, reportable summary. */
function generationSummary(gen, now = Date.now()) {
  const rows = [];
  for (const [loc, g] of Object.entries(gen.shards || {})) {
    rows.push({ shard: `locale-${loc}`, sha: g?.sha ?? null, at: g?.at ?? null });
  }
  for (const [section, byLoc] of Object.entries(gen.sectionShards || {})) {
    for (const [loc, g] of Object.entries(byLoc || {})) {
      // A not-yet-seeded shard has no commit at all — that is already covered
      // by the section floor logic, not a stale-publish signal.
      if (g === null && byLoc[loc] === null) continue;
      rows.push({ shard: `${section}-${loc}`, sha: g?.sha ?? null, at: g?.at ?? null });
    }
  }
  const isSame = (r) => Boolean(r.sha && gen.apexSha && gen.apexSha.startsWith(r.sha));
  const ageH = (r) => (r.at ? (now - Date.parse(r.at)) / 3_600_000 : null);
  const offGeneration = rows.filter((r) => !isSame(r));
  return {
    apexSha: gen.apexSha,
    apexAt: gen.apexAt ?? null,
    maxAgeHours: SHARD_MAX_AGE_H,
    shardsTotal: rows.length,
    shardsSameGeneration: rows.length - offGeneration.length,
    offGeneration: offGeneration
      .map((r) => ({ shard: r.shard, sha: r.sha, at: r.at, ageHours: ageH(r) }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at))),
    // Off-generation AND not pushed for longer than the window: this shard has
    // stopped publishing. Incident 2026-07-30: uri-it failed on every deploy
    // for 3 days behind a `::warning::` inside a green run, and this audit had
    // no way to see it.
    staleShards: offGeneration
      .filter((r) => {
        const h = ageH(r);
        return h !== null && h > SHARD_MAX_AGE_H;
      })
      .map((r) => ({ shard: r.shard, sha: r.sha, at: r.at, ageHours: Math.round(ageH(r)) }))
      .sort((a, b) => b.ageHours - a.ageHours),
  };
}

// ── Company sample for check (B): real companies from the jobs dataset ───────
// Returns both the company sample AND the full jobs array — the latter feeds
// `buildCompanyHubSlugSet(jobs)` so check (B) can gate on the same TI-only
// allow-set the real newsletter builder uses (issue #3557).
async function loadCompanySourceTimestamps(companyNames) {
  const wanted = new Set(companyNames);
  // Company names are display labels, not stable identities: crawler slices
  // may change Unicode punctuation (for example the EOC en dash), while the
  // newsletter/build contract identifies the hub by this same slug. Match
  // the source timestamp on that canonical identity so a sentinel or a
  // localized display variant cannot turn publish skew into a false 404.
  const wantedIdentities = new Set(
    [...wanted].map((name) => slugifyCompanyName(name)).filter(Boolean),
  );
  const newest = new Map();
  if (wantedIdentities.size === 0) return newest;

  for (const slicePath of listSliceFilePaths(join(DATA_DIR, 'jobs', 'by-crawler'))) {
    try {
      const raw = JSON.parse(await readFile(slicePath, 'utf8'));
      const assembledAt = String(raw?.assembledAt || '');
      if (!Number.isFinite(Date.parse(assembledAt)) || !Array.isArray(raw?.jobs)) continue;
      for (const job of raw.jobs) {
        const name = String(job?.company || job?.companyName || '').trim();
        const identity = slugifyCompanyName(name);
        if (!wantedIdentities.has(identity)) continue;
        const previous = newest.get(name);
        if (!previous || Date.parse(assembledAt) > Date.parse(previous)) newest.set(name, assembledAt);
      }
    } catch { /* the assembler has already validated the active dataset */ }
  }
  return newest;
}

function sourceAssembledAtForCompany(company, sourceAssembledAtByCompany) {
  const exact = sourceAssembledAtByCompany?.get(company);
  if (exact) return exact;
  const identity = slugifyCompanyName(company);
  if (!identity || !sourceAssembledAtByCompany?.entries) return '';

  // A display-name variant can miss the exact Map key. The slug is the
  // proven hub identity, so use the newest matching source snapshot; a
  // duplicate display spelling cannot make a newer source look older.
  let newest = '';
  for (const [candidate, assembledAt] of sourceAssembledAtByCompany.entries()) {
    if (slugifyCompanyName(candidate) !== identity) continue;
    if (!newest || Date.parse(assembledAt) > Date.parse(newest)) newest = assembledAt;
  }
  return newest;
}

async function loadCompanySample(limit) {
  // Try assembled jobs dataset, then a few known fallbacks. Each entry → a
  // company display name; we only need a representative spread of slugs.
  const candidates = [
    join(DIST, 'data', 'jobs.json'),
    join(ROOT, 'public', 'data', 'jobs.json'),
    join(DATA_DIR, 'jobs.json'),
  ];
  let jobs = null;
  for (const p of candidates) {
    try {
      await access(p);
    } catch { continue; /* not present: try the next candidate */ }
    // The file exists. `readFile(..., 'utf8')` + JSON.parse throws
    // ERR_STRING_TOO_LONG on the 539 MB dataset and the old catch turned that
    // into an empty company sample without a word. readJsonFile parses
    // item-wise above the limit; a genuine read/parse failure now stops the
    // audit instead of auditing a sample of one.
    let raw;
    try {
      raw = readJsonFile(p);
    } catch (err) {
      throw new Error(`audit-404-risk: cannot read ${p}: ${err?.message || err}`);
    }
    jobs = Array.isArray(raw) ? raw : (Array.isArray(raw?.jobs) ? raw.jobs : null);
    if (jobs) break;
  }
  if (!jobs) {
    console.warn('::warning::audit-404-risk: no readable jobs dataset found — the company sample is limited to the built-in sentinel');
  }
  const names = new Set();
  if (jobs) {
    for (const j of jobs) {
      const c = j && (j.company || j.companyName);
      if (c) names.add(String(c));
      if (names.size >= limit) break;
    }
  }
  // Slug via the SAME function the real builder uses (slugifyCompanyName), so
  // the URL we test matches what the newsletter actually emits.
  // Always include the proven-incident company so the gate self-tests (EOC is
  // a real, currently-active TI employer, so it passes the TI-only gate below).
  names.add('EOC Ente Ospedaliero Cantonale');
  const companies = [...names].map((name) => ({ name, slug: slugifyCompanyName(name) })).filter((c) => c.slug);
  return {
    companies,
    jobs: jobs || [],
    sourceAssembledAtByCompany: await loadCompanySourceTimestamps(companies.map(({ name }) => name)),
  };
}

// The path the REAL newsletter builder emits for a company hub, for the given
// locale — gated through the SAME TI-only allow-set (`emittedSlugs`) the real
// newsletter uses, so a company the builder never links (e.g. a non-TI-only
// company, issue #3557) isn't flagged as a would-be-404: there is no link to
// begin with. Returns '' when the builder emits no link at all.
function builderHubPath(name, locale, emittedSlugs) {
  const url = companyHubUrlIfEmitted(name, locale, emittedSlugs);
  return url ? normPath(url) : '';
}
// The locally-correct localized form, used only for a human-readable hint in the
// report (the offender DETECTION above is driven by the real builder).
function expectedHubPath(slug, locale) {
  const board = `${LOCALE_PREFIX[locale]}/${SECTION_BY_LOCALE[locale]}`.replace(/^\//, '');
  return normPath(`/${board}/${COMPANY_ROUTE_PREFIX[locale]}-${slug}`);
}

// A company-hub bridge can intentionally be absent from the sitemap while
// still serving the requested route. Sitemap absence is useful when deciding
// whether crawler data is newer than the deployed apex, but it is not itself
// evidence of a GitHub Pages 404.
function isUnservedHubLink(builderUrl, expectedUrl, resolves) {
  return expectedUrl !== builderUrl || !resolves(builderUrl);
}

function isSourceSnapshotNewer(company, sourceAssembledAtByCompany, deployedAt) {
  const sourceAt = Date.parse(sourceAssembledAtForCompany(company, sourceAssembledAtByCompany));
  const deployed = Date.parse(deployedAt || '');
  return Number.isFinite(sourceAt) && Number.isFinite(deployed) && sourceAt > deployed;
}

/**
 * Split company-hub findings without confusing a moving source snapshot with
 * a same-snapshot missing page. The builder mismatch branch is deliberately
 * checked first: a bad locale prefix is a real URL bug even when the current
 * crawler data is newer than the deployed site.
 */
function splitHubOffenders(
  offenders,
  deployedSitemapPaths,
  sourceAssembledAtByCompany,
  deployedAt,
  generation,
) {
  const unserved = [];
  const publishSkew = [];
  const sourceSkew = [];
  for (const offender of offenders) {
    const builderMismatch = offender.expectedUrl !== offender.builderUrl;
    if (builderMismatch) {
      // A wrong locale prefix is a real builder defect, regardless of which
      // generation the owning shard currently exposes.
      unserved.push(offender);
      continue;
    }
    if (
      !deployedSitemapPaths.has(offender.builderUrl)
      && isSourceSnapshotNewer(offender.company, sourceAssembledAtByCompany, deployedAt)
    ) {
      sourceSkew.push({
        ...offender,
        reason: 'current crawler snapshot is newer than the deployed apex sitemap',
      });
      continue;
    }
    (classifyOffender(offender.builderUrl, generation) === 'unserved' ? unserved : publishSkew).push(offender);
  }
  return { unserved, publishSkew, sourceSkew };
}

// ───────────────────────────────────────────────────────────────────────────
async function main() {
  log('[404] building served-path set (main IT + shards) …');
  const { served, meta } = await buildServedSet();
  // Which deploy the sitemap side of the comparison came from. Published by
  // the same build that publishes the sitemap, so this is the reference the
  // shard stamps are compared against. Best-effort: on failure every offender
  // stays classified 'unserved', i.e. exactly today's behaviour.
  try {
    meta.generation.apexSha = (await fetchText(`${HOST}/commit-hash.txt`)).trim().toLowerCase() || null;
    log(`[404] apex generation: ${meta.generation.apexSha}`);
    meta.generation.apexAt = await resolveApexCommitAt(meta.generation.apexSha);
    if (meta.generation.apexAt) log(`[404] apex commit time: ${meta.generation.apexAt}`);
  } catch (e) {
    log(`[404]   WARN could not read ${HOST}/commit-hash.txt (${e.message}) — every offender will be reported as unserved`);
  }
  const resolves = makeResolver(served, meta);
  log(`[404] served set: ${served.size} paths | IT source: ${meta.itSource} | shards: ${JSON.stringify(meta.shards)} | section shards: ${JSON.stringify(meta.sectionShards)}`);

  const report = {
    generatedAt: new Date().toISOString(),
    servedSetSize: served.size,
    meta,
    checks: {},
  };

  // ── (A) SITEMAP COVERAGE ───────────────────────────────────────────────
  log('[404] (A) sitemap coverage — fetching sitemap index …');
  let sitemapOffenders = [];
  let sitemapTotal = 0;
  const articlePaths = [];
  const deployedSitemapPaths = new Set();
  const failedSitemapChildren = [];
  try {
    const indexXml = await fetchText(`${HOST}/sitemap.xml`);
    const children = extractLocs(indexXml).filter((u) => /\.xml(\?|$)/i.test(u));
    for (const child of children) {
      let xml;
      try {
        xml = await fetchText(child);
      } catch (e) {
        log(`[404]   WARN sitemap ${child}: ${e.message}`);
        failedSitemapChildren.push(child);
        continue;
      }
      for (const loc of extractLocs(xml)) {
        if (/\.xml(\?|$)/i.test(loc)) continue; // nested index, already followed
        const p = normPath(loc);
        sitemapTotal++;
        deployedSitemapPaths.add(p);
        if (PAUSED_ARTICLE_SECTIONS.has(shardOwnerOf(p).section)) articlePaths.push(p);
        else if (!resolves(p)) sitemapOffenders.push(p);
      }
      // A locale alternate is part of the deployed sitemap contract even when
      // only the canonical <loc> is counted by check (A).
      for (const href of extractAlternateHrefs(xml)) {
        const p = normPath(href);
        if (!/\.xml(\?|$)/i.test(href)) deployedSitemapPaths.add(p);
      }
    }
  } catch (e) {
    // Fail loud: a sitemap-index fetch failure means check (A) couldn't run.
    // Silently reporting 0/0 (+ (B)=0 post-fix) would exit green on a broken run
    // — the same "silently green" trap the shard floor guards against.
    log(`[404]   FATAL: sitemap index fetch failed: ${e.message}`);
    process.exit(2);
  }
  if (failedSitemapChildren.length > 0) {
    log(`[404]   FATAL: sitemap inventory incomplete; child fetch failed for ${failedSitemapChildren.join(', ')}`);
    process.exit(2);
  }
  const sitemapOffendersBeforeAliasRecovery = sitemapOffenders;
  const jobCanonAliasRecovery = await lookupJobCanonAliases(sitemapOffenders, served);
  sitemapOffenders = jobCanonAliasRecovery.remaining;
  const articleSample = NO_SHARDS ? [] : articleProbeSample(articlePaths, ARTICLE_PROBES, Math.floor(Date.now() / 86_400_000));
  if (articleSample.length > 0) {
    log(`[404] requesting ${articleSample.length} of ${articlePaths.length} article URLs …`);
    const verdict = articleProbeVerdict(await mapPool(articleSample, 4, async (path) => {
      const first = await headStatus(`${HOST}${path}/`);
      return { path, status: first >= 200 && first < 400 ? first : await headStatus(`${HOST}${path}/`) };
    }));
    report.checks.articleProbe = {
      totalUrls: articlePaths.length,
      requested: articleSample.length,
      wouldBe404: verdict.unserved.length,
      unmeasured: verdict.unmeasured.length,
      unmeasuredSample: verdict.unmeasured.slice(0, LIMIT),
    };
    if (!verdict.reliable) {
      log(`[404]   FATAL: ${verdict.unmeasured.length} of ${articleSample.length} article requests got no usable answer: ${JSON.stringify(verdict.unmeasured.slice(0, 5))}`);
      process.exit(2);
    }
    sitemapOffenders = [...sitemapOffenders, ...verdict.unserved];
  }
  report.checks.jobCanonAliasRecovery = {
    ...jobCanonAliasRecovery.lookup,
    recovered: jobCanonAliasRecovery.recovered.length,
    sample: jobCanonAliasRecovery.recovered.slice(0, LIMIT),
  };
  const sitemapSplit = splitByGeneration(sitemapOffenders, meta.generation);
  report.checks.publishGeneration = generationSummary(meta.generation);
  report.checks.sitemapCoverage = {
    totalUrls: sitemapTotal,
    offendersBeforeAliasRecovery: sitemapOffendersBeforeAliasRecovery.length,
    jobCanonAliasesRecovered: jobCanonAliasRecovery.recovered.length,
    jobCanonAliasesRecoveredSample: jobCanonAliasRecovery.recovered.slice(0, LIMIT),
    // Only same-generation offenders are a sound "no served page" verdict —
    // see classifyOffender()'s comment for the measurement behind this.
    wouldBe404: sitemapSplit.unserved.length,
    sample: sitemapSplit.unserved.slice(0, LIMIT),
    // Reported, never suppressed: these are the URLs whose owning shard is
    // from a different deploy than the sitemap.
    publishSkew: sitemapSplit.skew.length,
    publishSkewSample: sitemapSplit.skew.slice(0, LIMIT),
    offendersBeforeGenerationSplit: sitemapOffenders.length,
  };

  // ── (B) NEWSLETTER HUB-LINK CORRECTNESS ────────────────────────────────
  log('[404] (B) newsletter hub-link correctness …');
  const { companies, jobs, sourceAssembledAtByCompany } = await loadCompanySample(SAMPLE);
  // TI-only allow-set the real newsletter gates company-hub links through
  // (issue #3557) — a company outside this set gets NO link at all, so it's
  // not a would-be-404, it's correctly-absent.
  const emittedSlugs = buildCompanyHubSlugSet(jobs);
  const hubOffenders = [];
  for (const { name, slug } of companies) {
    for (const locale of ['it', 'en', 'de', 'fr']) {
      const url = builderHubPath(name, locale, emittedSlugs); // what the REAL builder emits (TI-gated)
      if (!url) continue; // builder emits no link for this company/locale — correctly gated, nothing to 404-check
      const expected = expectedHubPath(slug, locale);
      if (!isUnservedHubLink(url, expected, resolves)) continue;
      hubOffenders.push({
        company: name,
        locale,
        builderUrl: url,
        expectedUrl: expected,
        reason: expected !== url
          ? `builder emits wrong locale prefix → expected '${COMPANY_ROUTE_PREFIX[locale]}-'`
          : 'hub page not present in served set',
      });
    }
  }
  const { unserved: hubUnserved, publishSkew: hubSkew, sourceSkew: hubSourceSkew } = splitHubOffenders(
    hubOffenders,
    deployedSitemapPaths,
    sourceAssembledAtByCompany,
    meta.generation.apexAt,
    meta.generation,
  );
  report.checks.newsletterHubLinks = {
    companiesSampled: companies.length,
    wouldBe404: hubUnserved.length,
    sample: hubUnserved.slice(0, LIMIT),
    publishSkew: hubSkew.length,
    publishSkewSample: hubSkew.slice(0, LIMIT),
    sourceSkew: hubSourceSkew.length,
    sourceSkewSample: hubSourceSkew.slice(0, LIMIT),
    offendersBeforeGenerationSplit: hubOffenders.length,
  };

  // ── (live) optional HTTP confirmation of a small offender sample ────────
  if (LIVE) {
    log(`[404] (live) probing up to ${LIVE_N} offending URLs against ${HOST} …`);
    // Probe the SOUND offenders first — those are the ones a live 404 would
    // confirm; skew candidates fill any remaining budget.
    const probe = [
      ...sitemapSplit.unserved.slice(0, Math.ceil(LIVE_N / 2)),
      ...hubUnserved.slice(0, Math.floor(LIVE_N / 2)).map((o) => o.builderUrl),
      ...sitemapSplit.skew,
      ...hubSourceSkew.map((o) => o.builderUrl),
    ].slice(0, LIVE_N);
    const live = [];
    for (const p of probe) {
      const code = await headStatus(`${HOST}${p}/`);
      live.push({ path: p, status: code });
      log(`[404]   ${code}  ${p}`);
    }
    report.checks.liveProbe = live;
  }

  // ── Report ──────────────────────────────────────────────────────────────
  const a = report.checks.sitemapCoverage;
  const b = report.checks.newsletterHubLinks;
  const total404 = a.wouldBe404 + b.wouldBe404;
  // A shard that stopped publishing is a real, currently-invisible outage —
  // and it is also what stops the publish-skew deferral from being open-ended.
  const staleCount = report.checks.publishGeneration.staleShards.length;

  const g = report.checks.publishGeneration;

  process.stdout.write('\n=== 404-RISK AUDIT ===\n');
  process.stdout.write(`served set: ${served.size} paths (IT: ${meta.itSource}; shards: ${JSON.stringify(meta.shards)}; section shards: ${JSON.stringify(meta.sectionShards)})\n`);
  process.stdout.write(`publish generation: apex ${g.apexSha ?? 'UNKNOWN'} · ${g.shardsSameGeneration}/${g.shardsTotal} shards on the same deploy\n`);
  if (g.offGeneration.length) {
    process.stdout.write('  shards on a different deploy than the sitemap (their URLs are not comparable this run):\n');
    for (const r of g.offGeneration.slice(0, LIMIT)) {
      process.stdout.write(`      · ${r.shard}  ${r.sha ?? '(no stamp)'}  ${r.at ?? ''}\n`);
    }
  }
  if (g.staleShards.length) {
    process.stdout.write(`\n(C) Stale shards:           ${g.staleShards.length} shard(s) have not published for > ${g.maxAgeHours}h\n`);
    for (const r of g.staleShards) {
      process.stdout.write(`      ✗ ${r.shard} last pushed ${r.at} (${r.ageHours}h ago, stamp ${r.sha ?? 'none'})\n`);
    }
  }
  process.stdout.write(`\n(A) Sitemap coverage:       ${a.wouldBe404} / ${a.totalUrls} URLs would 404\n`);
  process.stdout.write(`    + ${a.jobCanonAliasesRecovered} non-IT job-canon alias(es) verified against the served set (${report.checks.jobCanonAliasRecovery.status})\n`);
  for (const alias of a.jobCanonAliasesRecoveredSample) {
    process.stdout.write(`      ↪ [${alias.locale}] ${alias.source}  →  ${alias.target}\n`);
  }
  for (const u of a.sample) process.stdout.write(`      ✗ ${u}\n`);
  const articles = report.checks.articleProbe;
  if (articles) {
    process.stdout.write(`    article sections: ${articles.wouldBe404} of ${articles.requested} requested live would 404 (${articles.totalUrls} URLs, ${articles.unmeasured} without a usable answer)\n`);
  }
  if (a.publishSkew) {
    process.stdout.write(`    + ${a.publishSkew} URL(s) on an off-generation shard — snapshot skew, not a verdict:\n`);
    for (const u of a.publishSkewSample) process.stdout.write(`      ~ ${u}\n`);
  }
  process.stdout.write(`\n(B) Newsletter hub links:   ${b.wouldBe404} would 404 (${b.companiesSampled} companies × 4 locales)\n`);
  for (const o of b.sample) process.stdout.write(`      ✗ [${o.locale}] ${o.builderUrl}  →  expected ${o.expectedUrl}  (${o.reason})\n`);
  if (b.publishSkew) {
    process.stdout.write(`    + ${b.publishSkew} hub link(s) on an off-generation shard — snapshot skew, not a verdict\n`);
  }
  if (b.sourceSkew) {
    process.stdout.write(`    + ${b.sourceSkew} hub link(s) from a newer crawler snapshot — source publish skew, not a same-generation verdict\n`);
    for (const o of b.sourceSkewSample) process.stdout.write(`      ~ [${o.locale}] ${o.builderUrl}\n`);
  }
  process.stdout.write(`\nTOTAL would-be-404s: ${total404}`);
  const skewTotal = (a.publishSkew || 0) + (b.publishSkew || 0) + (b.sourceSkew || 0);
  process.stdout.write(skewTotal ? ` (+ ${skewTotal} deferred as publish skew)\n` : '\n');

  if (JSON_OUT) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(JSON_OUT, JSON.stringify(report, null, 2));
    log(`[404] wrote report → ${JSON_OUT}`);
  }

  if (total404 > 0 || staleCount > 0) {
    if (total404 > 0) process.stdout.write('\n❌ would-be-404s detected — failing.\n');
    if (staleCount > 0) process.stdout.write(`\n❌ ${staleCount} shard(s) have stopped publishing — failing.\n`);
    process.exit(1);
  }
  process.stdout.write('\n✅ no would-be-404s detected.\n');
}

main().catch((e) => {
  log(`[404] FATAL: ${e.stack || e.message}`);
  process.exit(2);
});
