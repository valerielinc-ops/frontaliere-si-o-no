/**
 * Pull the article data surface from the repository that owns it.
 *
 * The corpus lives in nanakokyobashi-rgb/frontaliere-articles, which republishes
 * it as plain JSON + sitemaps on every push. This site is a CONSUMER: it fetches
 * those artifacts over HTTP and writes them into public/, instead of generating
 * them from an in-tree copy of the corpus. That is what lets the two repositories
 * move independently — an article lands there and is announced to crawlers
 * without this repo rebuilding anything.
 *
 * Why HTTP JSON rather than an imported module: the previous coupling shipped the
 * registry as a Rollup-shaped ES module. Imported both statically and dynamically,
 * Rollup emitted a generated namespace export and rewrote the dynamic site to
 * `.then(m => m.blogArticlesData)`. Republished out-of-band as a standalone
 * esbuild bundle carrying only `ARTICLES`, that pick resolved to `undefined`, the
 * guard threw past the chunk-load recovery, and every article page sat on a
 * loading skeleton with nothing in the console. A JSON document has no module
 * shape to disagree about.
 *
 * Safety posture — this overwrites live SEO surface, so it refuses rather than
 * degrades. Everything is fetched and validated BEFORE anything is written, and
 * on any failure it exits non-zero having written nothing, so the committed copy
 * keeps serving.
 *
 * The alternate-count gate is not belt-and-braces: the first version of the
 * publisher derived its shape from the file served in production, which is a
 * reduced variant, and emitted sitemaps with the right url count and ZERO
 * hreflang alternates. Gating on urls alone would have accepted it and dropped
 * 15225 alternates from the index in one commit.
 *
 * Consistency with the corpus pull — see scripts/lib/articles-sync-pin.mjs. The
 * sitemaps this writes and the slug registry pull-articles-corpus.mjs writes are
 * committed together, so they must describe the SAME upstream state. The two
 * agree on `manifest.json`'s `commit` field. The manifest is checked both before
 * and after the complete staged artifact batch; if the surface moves during
 * either window, this script skips (exit 0, nothing written) rather than commit
 * a pair that disagrees. The workflow retries both pulls as one bounded unit.
 * `ARTICLES_SYNC_COMMIT` carries the pin between the steps.
 *
 * Usage:
 *   node scripts/pull-articles-api.mjs                 # write public/
 *   node scripts/pull-articles-api.mjs --check         # verify only, write nothing
 *   node scripts/pull-articles-api.mjs --sitemaps-only # validate/write only sitemaps
 *   node scripts/pull-articles-api.mjs --require-new   # treat the migration
 *       artifacts (hero-image manifest, sitemap-news candidates) as mandatory
 *       rather than not-yet-published. Set this once nanako's generator is live;
 *       see the ARTICLES_PULL_REQUIRE_NEW block below.
 */
import fs from 'node:fs';
import path from 'node:path';

import { ARTICLES_API_BASE as API_BASE } from './lib/articles-api-base.mjs';
import {
  DISCOVERY_ARTICLES_ARTIFACT,
  DISCOVERY_ARTICLES_DESTINATION,
  parseDiscoveryArticleIndex,
} from './lib/newsletter-discovery-selection.mjs';
import { emitSkip, pinVerdict, publishPin, readPin } from './lib/articles-sync-pin.mjs';
import {
  dropArticleIndexExcludedSitemapUrlBlocks,
  dropShadowedSitemapUrlBlocks,
  indexExcludedArticleIds,
  loadAllShadowedSlugs,
  loadSectionCanonicalOverrides,
} from './lib/article-canonical-overrides.mjs';
import { dropRetiredSitemapUrlBlocks, isRetiredLoc } from './lib/sitemap-retired-urls.mjs';
import { readSlugRegistryWithRows } from './lib/article-slug-registry.mjs';
import {
  articleRegistryObjectBodies,
  articleRegistryObjectFields,
} from '../packages/articles/engine/shared/articleRegistryObjectBodies.mjs';
import { ARTICLE_SECTION_CORE } from '../build-plugins/shared/articleSectionCore.mjs';
import { ARTICLE_INDEX_EXCLUSIONS_FILES } from '../packages/articles/engine/shared/articleIndexExclusions.mjs';
import { isArticleLocaleEmitted, readArticleBodyIds } from '../packages/articles/engine/shared/articleReaderSource.mjs';
import { isReservedPublishedSlug } from './lib/published-slug-guard.mjs';
import { validatePublishedBlogImageEvidence } from './lib/published-blog-image-evidence.mjs';
import { validateGeneratedImageRegistry } from '../packages/articles/engine/shared/generatedImageRegistry.mjs';
import {
  parsePublishedCantonArticles,
  PUBLISHED_CANTON_ARTICLES_ARTIFACT,
  PUBLISHED_CANTON_ARTICLES_PATH,
} from './lib/published-canton-articles.mjs';

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, 'public');
const CHECK_ONLY = process.argv.includes('--check');
const SITEMAPS_ONLY = process.argv.includes('--sitemaps-only');
const SITEMAP_SURFACE_CHECK_ONLY = CHECK_ONLY && SITEMAPS_ONLY;
// The read-only sitemap check must not depend on unrelated published indexes.
const BLOG_CREDITS_ARTIFACT = 'data/image-credits-blog.json';
const SLUGS_ARTIFACT = 'slugs.json';
const BLOG_GENERATED_EVIDENCE_SNAPSHOT = path.join(ROOT, 'data/published-blog-generated-image-evidence.json');
const BLOG_GENERATED_IMAGE_REGISTRY = path.join(ROOT, 'data/blog-generated-image-registry.json');
const SHARED_GENERATED_IMAGE_REGISTRY = path.join(ROOT, 'data/generated-image-registry.json');
const DISCOVERY_ARTICLES_PATH = path.join(PUBLIC_DIR, DISCOVERY_ARTICLES_DESTINATION);
const DISCOVERY_ARTICLES_MANIFEST_PATH = path.join(PUBLIC_DIR, 'data/discovery-articles-manifest.json');

/**
 * Sitemaps this site serves verbatim from the articles repo.
 *
 * `sitemap-articles-archive.xml` joined them for issue #4974: the
 * `/{section}/{all}/` pages and their `page-N` chain appeared in NO sitemap at
 * all. `emitSeoHubs` does push an entry per page, but only into the file the
 * site build writes — and the site stopped emitting these pages when
 * BUILD_EMIT_SKIP went on, while fast-publish (which does emit them) passes
 * `sitemapEntries: []`. Measured on the live index before the fix: zero
 * archive URLs across every sitemap it lists, against ~240 indexable pages.
 */
const SITEMAPS = [
  'sitemap-blog.xml',
  'sitemap-blog-ch.xml',
  'sitemap-articles-archive.xml',
];

/**
 * RSS feeds, served verbatim like the sitemaps (issue #4974 item 2). Ten files:
 * two sections x four locales, plus each section's main feed, which is a byte
 * copy of its Italian one.
 */
const FEEDS = [
  'rss.xml',
  'rss-it.xml',
  'rss-en.xml',
  'rss-de.xml',
  'rss-fr.xml',
  'rss-svizzera.xml',
  'rss-svizzera-it.xml',
  'rss-svizzera-en.xml',
  'rss-svizzera-de.xml',
  'rss-svizzera-fr.xml',
];

/** Slim homepage-ticker payload; the build plugin reads it from public/. */
const TICKER = 'news-ticker-live.json';

/** Items below which a feed is treated as broken rather than merely short. */
const MIN_FEED_ITEMS = 10;

/** Article count below which the published surface is treated as broken. */
const MIN_ARTICLES = 100;

/** Maximum time allowed for one artifact request, including its response body. */
const DEFAULT_ARTICLES_API_FETCH_TIMEOUT_MS = 30_000;
const MAX_ARTICLES_API_FETCH_TIMEOUT_MS = 2 ** 32 - 1;
const configuredArticlesApiFetchTimeoutMs = Number(process.env.ARTICLES_API_FETCH_TIMEOUT_MS);
const ARTICLES_API_FETCH_TIMEOUT_MS = (
  Number.isSafeInteger(configuredArticlesApiFetchTimeoutMs)
  && configuredArticlesApiFetchTimeoutMs > 0
  && configuredArticlesApiFetchTimeoutMs <= MAX_ARTICLES_API_FETCH_TIMEOUT_MS
    ? configuredArticlesApiFetchTimeoutMs
    : DEFAULT_ARTICLES_API_FETCH_TIMEOUT_MS
);

const log = (msg) => console.log(`[pull-articles-api] ${msg}`);
const fail = (msg) => {
  console.error(`::error::[pull-articles-api] ${msg}`);
  process.exit(1);
};

const failSnapshotMismatch = (msg) => {
  const output = process.env.GITHUB_OUTPUT;
  if (output) {
    try {
      // The hint is consumed by the pair wrapper. Keep remote-derived details
      // out of the workflow command file; the diagnostic remains in stderr.
      fs.appendFileSync(output, 'retryable-snapshot=true\n');
    } catch {
      // The pull still fails closed if the wrapper cannot read this hint.
    }
  }
  fail(msg);
};

// ── Artifacts the generator migration adds (issue #4974 item 3) ──────
//
// docs/articles-generator-migration.md §3 lists two writes `create-article.mjs`
// does today that it loses when generation moves to nanako, and §5.5 says this
// script must be able to RECEIVE them before nanako starts emitting them for
// real. That ordering is the whole point, and it dictates the posture below:
// a missing artifact is NOT an error yet, because on the day this ships nanako
// publishes neither. A PRESENT-but-malformed one still refuses, exactly like
// every other pull here — "not emitted yet" and "emitted wrong" are different
// facts and only the second one is a failure.
//
// Flip `ARTICLES_PULL_REQUIRE_NEW=1` (or pass --require-new) in the same commit
// that turns nanako's publisher on: from then on, absence IS the failure, and
// silently serving a stale news sitemap is the thing being guarded against.
const IMAGE_MANIFEST = 'images-manifest.json';
const NEWS_CANDIDATES = 'sitemap-news-candidates.xml';
/** Site-consumed ranking snapshot nanako republishes (§4). */
const BORDER_RANKING = 'border-wait-ranking.json';
const NEWS_SITEMAP = 'sitemap-news.xml';
const SITEMAP_INDEX = 'sitemap.xml';

const REQUIRE_NEW =
  process.env.ARTICLES_PULL_REQUIRE_NEW === '1' || process.argv.includes('--require-new');

/**
 * Google News freshness window, in hours — the same prune
 * `scripts/cleanup-news-sitemap.mjs` runs today as a pre-generation step inside
 * `generate-article.yml`. When that workflow goes away with the generator, the
 * prune has to live wherever the file is assembled, which is here.
 *
 * Read from `data/news-sitemap-whitelist.ts`, which exports it, rather than
 * re-typing the number: main is about to hold this window in two places at once
 * (that file and this script) while nanako holds a vendored third, and a literal
 * here would be the copy nobody remembers to update. Regex rather than an import
 * because the sync workflow runs this under plain `node` — pulling in tsx just to
 * read one integer would add a runtime dependency to a job whose entire job is to
 * be boring.
 *
 * The fallback is the Google News spec value, not a guess, and it is only reachable
 * once main stops carrying the whitelist at all (post-cutover, when it is fully
 * vendored nanako-side) — hence a log rather than a refusal.
 */
const NEWS_WINDOW_HOURS = (() => {
  const spec = 48;
  const wl = path.join(ROOT, 'data', 'news-sitemap-whitelist.ts');
  try {
    const src = fs.readFileSync(wl, 'utf-8');
    const m = src.match(/NEWS_SITEMAP_WINDOW_HOURS\s*=\s*(\d+)/);
    if (m) return Number(m[1]);
    log(`data/news-sitemap-whitelist.ts has no NEWS_SITEMAP_WINDOW_HOURS — using ${spec}h`);
  } catch {
    log(`data/news-sitemap-whitelist.ts not present — using the ${spec}h Google News spec window`);
  }
  return spec;
})();

/** Matches `BLOG_IMAGE_HARD_MAX_BYTES` in scripts/create-article.mjs. */
const IMAGE_MAX_BYTES = 320 * 1024;

/**
 * Hero-image paths are the one place this script lets a REMOTE document choose a
 * filesystem destination, so the pattern is an allowlist, not a sanitiser: anchored,
 * literal `images/blog/` or `images/generated/` prefix, a conservative basename
 * charset, `.webp` only. No
 * `..` can survive it and no absolute path can, which is the property that matters —
 * `path.join(PUBLIC_DIR, x)` with an attacker-chosen `x` is otherwise a write
 * anywhere in the checkout, and this runs in a workflow that commits its output.
 */
const IMAGE_PATH_RE = /^images\/(?:blog|generated)\/[a-z0-9][a-z0-9._-]*\.webp$/;

/**
 * Validate the cheap invariants that protect the committed hero-image tree.
 * This is intentionally shared by the existing-file and download paths: a
 * previously committed file can be truncated or contain a corrupt binary just
 * as easily as a newly fetched response can be an HTML error page.
 */
function isValidHeroImage(bytes, expectedBytes) {
  if (!bytes || bytes.length > IMAGE_MAX_BYTES) return false;
  if (bytes.length <= 12) return false;
  if (bytes.subarray(0, 4).toString('latin1') !== 'RIFF') return false;
  if (bytes.subarray(8, 12).toString('latin1') !== 'WEBP') return false;
  // The RIFF size field counts everything after itself. A truncated download or
  // a binary that went through a text round trip keeps a plausible header but
  // no longer matches its own length — the state that failed the deploy's
  // thumbnail step on 2026-10-02 (run 37035643275).
  if (bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
  return typeof expectedBytes !== 'number' || expectedBytes === bytes.length;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch one artifact, retrying transient failures.
 *
 * Not defensive padding: observed on 2026-07-30, when a sync landed mid-publish
 * and Pages answered `sitemap-blog-ch.xml` with a 503 while the surface was
 * being replaced. The script did the right thing — refused, wrote nothing — but
 * the run failed for a condition that resolves itself in seconds, and the next
 * scheduled run was the only recovery.
 *
 * That was three fetches. This now pulls fourteen, so the odds of clipping a
 * publish window rise with it. Only 5xx/429 and network errors are retried; a
 * 404 is a real absence and fails immediately, as it should.
 */
async function fetchArtifact(name, { binary = false } = {}) {
  const url = `${API_BASE}/${name}`;
  const attempts = 4;
  let lastErr;

  for (let i = 1; i <= attempts; i++) {
    try {
      // Keep the signal alive through arrayBuffer()/text(), not just until the
      // headers arrive: a publisher or proxy can leave a response body open
      // forever after sending a successful status line.
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(ARTICLES_API_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        const retryable = res.status >= 500 || res.status === 429;
        const err = new Error(`${url} → HTTP ${res.status}`);
        if (!retryable) throw err;
        lastErr = err;
      } else if (binary) {
        const body = Buffer.from(await res.arrayBuffer());
        if (body.length > 0) return body;
        lastErr = new Error(`${url} → empty body`);
      } else {
        const body = await res.text();
        if (body.length > 0) return body;
        // An empty 200 during a publish swap is the same transient class.
        lastErr = new Error(`${url} → empty body`);
      }
    } catch (err) {
      // fetch() itself rejects on DNS/TLS/socket errors — retryable too.
      if (err instanceof Error && /HTTP (4\d\d)/.test(err.message)) throw err;
      lastErr = err;
    }

    if (i < attempts) {
      const waitMs = 1000 * 2 ** (i - 1); // 1s, 2s, 4s
      log(`${name}: ${lastErr.message} — retry ${i}/${attempts - 1} in ${waitMs}ms`);
      await sleep(waitMs);
    }
  }
  throw lastErr;
}

const get = (name) => fetchArtifact(name);
const getBinary = (name) => fetchArtifact(name, { binary: true });

/**
 * Fetch an artifact nanako may not publish yet. Only a 404 counts as "absent" —
 * a 500, a timeout or a truncated body is still a real failure, since treating
 * a flaky publish as "not emitted yet" is precisely how a stale surface would
 * sail through unnoticed. Under --require-new a 404 is fatal too, unless the
 * artifact is one whose absence stays meaningful after cutover (`requiredWhenNew`).
 *
 * That exception is not a loophole, it is the images manifest's actual contract.
 * The two artifacts have opposite absence semantics and only one of them can be
 * made mandatory:
 *
 *   - sitemap-news-candidates.xml is DERIVED from the corpus and emitted on every
 *     publish, empty <urlset> and all — a quiet day is a correct outcome, not an
 *     absence. So once nanako publishes, missing == broken publisher. Mandatory.
 *   - images-manifest.json is emitted only when nanako actually holds hero images,
 *     because THIS script refuses a manifest listing zero of them (see below: an
 *     empty list is indistinguishable from a publisher that died mid-write). While
 *     generation still runs here, nanako holds none, so the correct publisher
 *     behaviour is to emit nothing at all.
 *
 * Requiring both would therefore be unsatisfiable: nanako cannot publish an empty
 * manifest (this script refuses it) and cannot omit it (--require-new refuses that).
 * Found by running this script against nanako's real build output, not by reading —
 * with both mandatory, the first --require-new sync fails on a publisher that is
 * behaving exactly as specified. The manifest becomes mandatory on its own day, the
 * one the first hero image is generated in nanako.
 */
async function getIfPublished(name, { binary = false, requiredWhenNew = true } = {}) {
  try {
    return await fetchArtifact(name, { binary });
  } catch (err) {
    if (/HTTP 404/.test(err.message)) {
      if (REQUIRE_NEW && requiredWhenNew) {
        fail(`${name} is absent but --require-new is set — refusing`);
      }
      log(
        REQUIRE_NEW
          ? `${name}: not published (absence is a valid state for this artifact) — skipping`
          : `${name}: not published yet — skipping (pass --require-new to make this fatal)`,
      );
      return null;
    }
    fail(`${name} unavailable: ${err.message}`);
  }
}

const countUrls = (xml) => (xml.match(/<url>/g) ?? []).length;
const countAlternates = (xml) => (xml.match(/xhtml:link/g) ?? []).length;
const ARCHIVE_SITEMAP = 'sitemap-articles-archive.xml';
const ARCHIVE_PAGE_ONE_PATHS = new Set([
  '/articoli-frontaliere/tutti/',
  '/en/cross-border-articles/all/',
  '/de/grenzgaenger-artikel/alle/',
  '/fr/articles-frontalier/tous/',
  '/articoli-svizzera/tutti/',
  '/en/swiss-articles/all/',
  '/de/schweiz-artikel/alle/',
  '/fr/articles-suisse/tous/',
]);
const ARCHIVE_HREFLANGS = new Set(['it', 'en', 'de', 'fr', 'x-default']);
const CANONICAL_SITE_ORIGIN = 'https://frontaliereticino.ch';
const ARCHIVE_ALTERNATE_PATHS = new Map([
  [
    '/articoli-frontaliere/tutti/',
    {
      it: '/articoli-frontaliere/tutti/',
      en: '/en/cross-border-articles/all/',
      de: '/de/grenzgaenger-artikel/alle/',
      fr: '/fr/articles-frontalier/tous/',
      'x-default': '/articoli-frontaliere/tutti/',
    },
  ],
  [
    '/en/cross-border-articles/all/',
    {
      it: '/articoli-frontaliere/tutti/',
      en: '/en/cross-border-articles/all/',
      de: '/de/grenzgaenger-artikel/alle/',
      fr: '/fr/articles-frontalier/tous/',
      'x-default': '/articoli-frontaliere/tutti/',
    },
  ],
  [
    '/de/grenzgaenger-artikel/alle/',
    {
      it: '/articoli-frontaliere/tutti/',
      en: '/en/cross-border-articles/all/',
      de: '/de/grenzgaenger-artikel/alle/',
      fr: '/fr/articles-frontalier/tous/',
      'x-default': '/articoli-frontaliere/tutti/',
    },
  ],
  [
    '/fr/articles-frontalier/tous/',
    {
      it: '/articoli-frontaliere/tutti/',
      en: '/en/cross-border-articles/all/',
      de: '/de/grenzgaenger-artikel/alle/',
      fr: '/fr/articles-frontalier/tous/',
      'x-default': '/articoli-frontaliere/tutti/',
    },
  ],
  [
    '/articoli-svizzera/tutti/',
    {
      it: '/articoli-svizzera/tutti/',
      en: '/en/swiss-articles/all/',
      de: '/de/schweiz-artikel/alle/',
      fr: '/fr/articles-suisse/tous/',
      'x-default': '/articoli-svizzera/tutti/',
    },
  ],
  [
    '/en/swiss-articles/all/',
    {
      it: '/articoli-svizzera/tutti/',
      en: '/en/swiss-articles/all/',
      de: '/de/schweiz-artikel/alle/',
      fr: '/fr/articles-suisse/tous/',
      'x-default': '/articoli-svizzera/tutti/',
    },
  ],
  [
    '/de/schweiz-artikel/alle/',
    {
      it: '/articoli-svizzera/tutti/',
      en: '/en/swiss-articles/all/',
      de: '/de/schweiz-artikel/alle/',
      fr: '/fr/articles-suisse/tous/',
      'x-default': '/articoli-svizzera/tutti/',
    },
  ],
  [
    '/fr/articles-suisse/tous/',
    {
      it: '/articoli-svizzera/tutti/',
      en: '/en/swiss-articles/all/',
      de: '/de/schweiz-artikel/alle/',
      fr: '/fr/articles-suisse/tous/',
      'x-default': '/articoli-svizzera/tutti/',
    },
  ],
]);

/**
 * The corpus archive sitemap intentionally announces page 1 only. The rest
 * of the HTML chain remains reachable through the archive pager but is
 * noindex, and the manifest carries the exact URL count. Keep this check
 * structural: a short or malformed publisher response must still fail closed.
 */
function isCanonicalArchiveProjection(xml, expectedCount) {
  if (expectedCount !== ARCHIVE_PAGE_ONE_PATHS.size) return false;
  const blocks = xml.match(/<url>[\s\S]*?<\/url>/g) ?? [];
  if (blocks.length !== expectedCount) return false;

  const paths = new Set();
  for (const block of blocks) {
    const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
    let pathname;
    try {
      const url = new URL(loc);
      if (
        url.origin !== CANONICAL_SITE_ORIGIN
        || url.search
        || url.hash
        || url.username
        || url.password
      ) return false;
      pathname = url.pathname;
    } catch {
      return false;
    }
    if (!ARCHIVE_PAGE_ONE_PATHS.has(pathname) || paths.has(pathname)) return false;
    paths.add(pathname);
    const expectedAlternatePaths = ARCHIVE_ALTERNATE_PATHS.get(pathname);
    if (!expectedAlternatePaths) return false;

    const alternates = [...block.matchAll(
      /<xhtml:link\b[^>]*\bhreflang="([^"]+)"[^>]*\bhref="([^"]+)"[^>]*\/?>(?:\s*<\/xhtml:link>)?/g,
    )];
    if (alternates.length !== ARCHIVE_HREFLANGS.size) return false;
    const seenHreflangs = new Set();
    for (const [, hreflang, href] of alternates) {
      if (!ARCHIVE_HREFLANGS.has(hreflang) || seenHreflangs.has(hreflang)) return false;
      try {
        const alternate = new URL(href);
        if (
          alternate.origin !== CANONICAL_SITE_ORIGIN
          || alternate.search
          || alternate.hash
          || alternate.username
          || alternate.password
          || alternate.pathname !== expectedAlternatePaths[hreflang]
        ) return false;
      } catch {
        return false;
      }
      seenHreflangs.add(hreflang);
    }
    if (seenHreflangs.size !== ARCHIVE_HREFLANGS.size) return false;
  }
  return paths.size === ARCHIVE_PAGE_ONE_PATHS.size;
}

let manifest;
try {
  manifest = JSON.parse(await get('manifest.json'));
} catch (err) {
  fail(`manifest unavailable, keeping the committed copy: ${err.message}`);
}

if (typeof manifest.counts?.articles !== 'number' || manifest.counts.articles < MIN_ARTICLES) {
  fail(`manifest reports ${manifest.counts?.articles} articles (min ${MIN_ARTICLES}) — refusing`);
}
const publishedArchiveUrlCount = manifest.counts?.sitemapArchiveUrls;
if (!Number.isSafeInteger(publishedArchiveUrlCount) || publishedArchiveUrlCount <= 0) {
  fail(`manifest reports invalid ${ARCHIVE_SITEMAP} count (${publishedArchiveUrlCount}) — refusing`);
}

// ── The other half of the consistency pin (issue #5298) ──────────────────────
//
// pull-articles-corpus.mjs ran first, checked the corpus out at the commit THIS
// manifest named, and exported it. The manifest is read again here, and if it
// now names a different commit a publish landed during that ~15k-file clone —
// nanako publishes every 10-20 minutes during generation hours, so the window is
// real, not theoretical. Writing the newer sitemaps next to the older registry
// is precisely the pair that reddens tests/blog-slugs-sitemap-sync.test.ts on
// every open branch, so the run is abandoned instead.
//
// Nothing has been written at this point (the whole script fetches and validates
// before it writes a single file), so a skip here costs one wasted run and
// leaves the committed copy serving. See scripts/lib/articles-sync-pin.mjs.
{
  const pin = pinVerdict({ pinned: readPin(), manifestCommit: manifest.commit });
  if (!pin.ok) {
    emitSkip('pull-articles-api', pin.reason);
    process.exit(0);
  }
  // Idempotent when the corpus pull already published it (the verdict above just
  // proved they agree); load-bearing when this script runs first or alone, as it
  // does from `git-push-with-retry.sh --regenerate-cmd`, where re-pulling the
  // surface under a pin the environment already carries is what keeps the
  // regenerated commit consistent with the corpus it is rebased onto.
  publishPin(pin.commit, { tag: 'pull-articles-api' });
}

log(`manifest: commit ${String(manifest.commit).slice(0, 8)}, ${manifest.counts.articles} articles`);

// Fetch and validate everything first, so a mid-way failure cannot leave public/
// holding a half-updated set.
// ── Articles this repo published, which nanako's sitemap cannot know about ───
//
// The sitemaps below are served VERBATIM from the corpus repo. That is correct
// for everything nanako owns — and silently wrong for an article this repo
// published itself, because `generate-article.yml` still runs create-article.mjs
// here while the content mirror upward (`mirror-articles-corpus.yml`) is
// dispatch-only and being retired. Such an article is in the local slug
// registry, answers HTTP 200, and appears in NO published sitemap. Overwriting
// public/sitemap-blog*.xml with the upstream copy de-lists a live page from the
// site's own index.
//
// So the staged document is the union: upstream's, plus a synthesized <url> for
// every registry article upstream has not got. When the content mirror finally
// carries an article up, upstream starts emitting it and the synthesized block
// stops being generated — no duplicate, nothing to clean up. One producer
// writes this file, which is the property modifySitemap()'s removal was
// protecting; this is a merge inside that one producer, not a second author.
// (#5289)
const SECTION_SITEMAPS = {
  'sitemap-blog.xml': {
    registry: ['packages/articles/content/routerBlogData.ts', 'BLOG_SLUGS'],
    bases: {
      it: 'https://frontaliereticino.ch/articoli-frontaliere/',
      en: 'https://frontaliereticino.ch/en/cross-border-articles/',
      de: 'https://frontaliereticino.ch/de/grenzgaenger-artikel/',
      fr: 'https://frontaliereticino.ch/fr/articles-frontalier/',
    },
  },
  'sitemap-blog-ch.xml': {
    registry: ['packages/articles/content/routerSwissData.ts', 'SWISS_SLUGS'],
    bases: {
      it: 'https://frontaliereticino.ch/articoli-svizzera/',
      en: 'https://frontaliereticino.ch/en/swiss-articles/',
      de: 'https://frontaliereticino.ch/de/schweiz-artikel/',
      fr: 'https://frontaliereticino.ch/fr/articles-suisse/',
    },
    // A canonical-overridden swiss article is dropped from this sitemap ON
    // PURPOSE (issue #3010 item 1). Reinstating it would undo that decision.
    overrides: 'data/swiss-article-canonical-overrides.json',
  },
};

const PUBLISHED_SLUG_SECTIONS = {
  'sitemap-blog.xml': 'blog',
  'sitemap-blog-ch.xml': 'swiss',
};

const ARTICLE_INDEX_SECTIONS_BY_SLUG_SECTION = {
  blog: 'frontaliere',
  swiss: 'svizzera',
};

// These are the corpus builder's sitemap-retention rules for the dated daily
// editions. The API does not publish a separate retired-id manifest, but the
// article ids are the keys of slugs.json and the builder keeps the newest 90.
const DAILY_EDITION_ID_RE = /^bollettino-frontaliere-\d{4}-\d{2}-\d{2}$/;
const DAILY_EDITION_SITEMAP_KEEP = 90;

const CANONICAL_SHADOWED_SLUGS_BY_SECTION = {
  blog: new Set(Object.keys(loadSectionCanonicalOverrides(ROOT, 'frontaliere'))),
  swiss: new Set(Object.keys(loadSectionCanonicalOverrides(ROOT, 'svizzera'))),
};

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isFallbackLocale(slugDocument, sectionName, articleId, locale) {
  const reasons = slugDocument?.fallbackReasons?.[sectionName]?.[articleId];
  return Boolean(
    reasons
    && typeof reasons === 'object'
    && Object.prototype.hasOwnProperty.call(reasons, locale),
  );
}

function isExplicitlyExcludedRow(slugs) {
  return slugs.retired === true || slugs.noindex === true || slugs.excluded === true;
}

function isPublishedLocaleSlug(slugDocument, sectionName, articleId, locale, slug, slugs) {
  return Boolean(
    !isExplicitlyExcludedRow(slugs)
    && typeof slug === 'string'
    && slug.trim()
    && !isReservedPublishedSlug(slug)
    && !isFallbackLocale(slugDocument, sectionName, articleId, locale),
  );
}

function retiredDailyEditionSlugs(rows) {
  const retiredIds = Object.keys(rows)
    .filter((id) => DAILY_EDITION_ID_RE.test(id))
    .sort()
    .reverse()
    .slice(DAILY_EDITION_SITEMAP_KEEP);
  return new Set(
    retiredIds
      .map((id) => rows[id]?.it)
      .filter((slug) => typeof slug === 'string' && slug),
  );
}

function isExpectedInSitemap(name, row, slugDocument, retiredDailySlugs, indexExcludedIds) {
  const sectionName = PUBLISHED_SLUG_SECTIONS[name];
  const itSlug = row.slugs.it;
  if (!isPublishedLocaleSlug(slugDocument, sectionName, row.id, 'it', itSlug, row.slugs)) {
    return false;
  }

  if (indexExcludedIds.has(row.id)) return false;
  if (CANONICAL_SHADOWED_SLUGS_BY_SECTION[sectionName]?.has(itSlug)) return false;
  if (retiredDailySlugs.has(itSlug)) return false;
  return !isRetiredLoc(`${SECTION_SITEMAPS[name].bases.it}${itSlug}/`);
}

/**
 * The corpus publishes the slug registry and the sitemaps from one API
 * release. Validate that relationship before the sitemap enters `public/` so
 * a stale or independently generated hreflang block cannot overwrite the
 * site's matching registry on the next sync.
 */
function assertSitemapUsesPublishedSlugMap(name, xml, slugDocument) {
  const sectionName = PUBLISHED_SLUG_SECTIONS[name];
  if (!sectionName) return new Set();

  const cfg = SECTION_SITEMAPS[name];
  const localRegistry = readSlugRegistry(...cfg.registry);
  const rows = slugDocument?.[sectionName];
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) {
    fail(`${SLUGS_ARTIFACT} has no ${sectionName} slug registry — refusing ${name}`);
  }
  const indexExcludedIds = indexExcludedArticleIds(
    ROOT,
    ARTICLE_INDEX_SECTIONS_BY_SLUG_SECTION[sectionName],
    rows,
  );

  const byItSlug = new Map();
  for (const [id, slugs] of Object.entries(rows)) {
    if (!slugs || typeof slugs !== 'object' || typeof slugs.it !== 'string' || !slugs.it) {
      fail(`${SLUGS_ARTIFACT} has an invalid ${sectionName} row for ${id} — refusing ${name}`);
    }
    if (byItSlug.has(slugs.it)) {
      fail(`${SLUGS_ARTIFACT} has duplicate ${sectionName} IT slug ${slugs.it} — refusing ${name}`);
    }
    byItSlug.set(slugs.it, { id, slugs });
  }

  const itLoc = new RegExp(`^${escapeRegExp(cfg.bases.it)}([^/]+)/$`);
  const blocks = xml.match(/<url>[\s\S]*?<\/url>/g) ?? [];
  const seenItSlugs = new Set();
  const retiredDailySlugs = sectionName === 'blog' ? retiredDailyEditionSlugs(rows) : new Set();
  for (const block of blocks) {
    const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
    const itMatch = loc?.match(itLoc);
    if (!itMatch) continue;

    const row = byItSlug.get(itMatch[1]);
    if (!row) {
      fail(`${name}: ${loc} is absent from ${SLUGS_ARTIFACT}.${sectionName} — refusing`);
    }
    if (indexExcludedIds.has(row.id)) {
      fail(`${name}: ${row.id} is excluded from index but present in the sitemap — refusing`);
    }
    seenItSlugs.add(itMatch[1]);

    const seenLocales = new Set();
    for (const match of block.matchAll(/hreflang="(it|en|de|fr)"\s+href="([^"]+)"/g)) {
      const locale = match[1];
      seenLocales.add(locale);
      const expectedSlug = row.slugs[locale];
      if (!isPublishedLocaleSlug(slugDocument, sectionName, row.id, locale, expectedSlug, row.slugs)) {
        fail(`${name}: ${row.id} has a non-publishable ${locale} hreflang — refusing`);
      }
      const expectedUrl = `${cfg.bases[locale]}${expectedSlug}/`;
      if (match[2] !== expectedUrl) {
        fail(
          `${name}: ${row.id} ${locale} hreflang is ${match[2]}, `
          + `but ${SLUGS_ARTIFACT}.${sectionName}.${row.id}.${locale} is ${expectedUrl} — refusing`,
        );
      }
    }
    for (const locale of ['it', 'en', 'de', 'fr']) {
      if (
        isPublishedLocaleSlug(slugDocument, sectionName, row.id, locale, row.slugs[locale], row.slugs)
        && !seenLocales.has(locale)
      ) {
        fail(`${name}: ${row.id} has no ${locale} hreflang in the same release as ${SLUGS_ARTIFACT} — refusing`);
      }
    }
  }

  const missing = [];
  for (const [itSlug, row] of byItSlug) {
    if (!isExpectedInSitemap(name, row, slugDocument, retiredDailySlugs, indexExcludedIds)
      || seenItSlugs.has(itSlug)) continue;

    // The upstream publisher can omit an entry from a sitemap even when the
    // same release's slug map contains it. Reinstatement below already owns
    // site-local rows; allow an upstream row through that same safe path only
    // when this checkout has the exact same locale slugs. A missing local row
    // or any slug disagreement still refuses the batch, so this cannot turn a
    // publisher mismatch into a guessed URL.
    const localSlugs = localRegistry?.get(row.id);
    const matchesLocal = localSlugs
      && ['it', 'en', 'de', 'fr'].every((locale) => localSlugs[locale] === row.slugs[locale]);
    if (!matchesLocal) missing.push(`${row.id} (${itSlug})`);
  }
  if (missing.length > 0) {
    fail(`${name}: ${missing.join(', ')} absent from the sitemap — refusing`);
  }
  return indexExcludedIds;
}

/**
 * `{ id: {it,en,de,fr} }` out of a registry .ts, or null when the file is not
 * in this checkout. The shared parser is used because these are TypeScript
 * and this is a plain .mjs script with no TS pipeline.
 *
 * Absent ≠ empty: a tree without the corpus (the script's own tests, a fixture
 * run) simply cannot judge and reinstates nothing. A file that EXISTS but
 * parses to zero entries is corrupt and refuses, because treating it as empty
 * would silently stop protecting every article at once.
 */
function readSlugRegistry(file, constName) {
  const abs = path.join(ROOT, file);
  if (!fs.existsSync(abs)) return null;
  const parsed = readSlugRegistryWithRows(abs, constName);
  if (parsed.rows === 0 || Object.keys(parsed.registry).length !== parsed.rows) {
    fail(`could not parse ${constName} out of ${file}: ${Object.keys(parsed.registry).length}/${parsed.rows} rows — refusing`);
  }
  return new Map(Object.entries(parsed.registry));
}

function readOverrideKeys(file) {
  const abs = path.join(ROOT, file);
  if (!fs.existsSync(abs)) return new Set();
  const raw = JSON.parse(fs.readFileSync(abs, 'utf-8'));
  return new Set(Object.keys(raw?.overrides ?? raw ?? {}));
}

/**
 * The locales of an article whose page is emitted: the very rule og-pages uses
 * (`isArticleLocaleEmitted`: the locale's slug AND its body, judged against the
 * body listing of the section, read once per section; a tree that carries no
 * body at all judges by the slug). A slug without a body is not a page, so it must not be advertised
 * as an hreflang alternate. Italian is the canonical URL of the entry and is
 * always listed.
 */
function emittedAlternateLocales(id, slugs, bodyIds) {
  return ['it', 'en', 'de', 'fr'].filter(
    (locale) => locale === 'it' || isArticleLocaleEmitted(slugs, locale, id, bodyIds),
  );
}

/** The upstream document plus a <url> for each registry article it lacks. */
function reinstateLocalArticles(name, xml) {
  const cfg = SECTION_SITEMAPS[name];
  if (!cfg) return { xml, added: [] };
  const registry = readSlugRegistry(...cfg.registry);
  if (!registry) return { xml, added: [] };

  const sectionName = PUBLISHED_SLUG_SECTIONS[name];
  const indexExcludedIds = indexExcludedArticleIds(
    ROOT,
    ARTICLE_INDEX_SECTIONS_BY_SLUG_SECTION[sectionName],
    Object.fromEntries(registry),
  );
  const shadowed = cfg.overrides ? readOverrideKeys(cfg.overrides) : new Set();
  const present = new Set(
    [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()),
  );

  // The body listing of the section, read once for the whole loop (four
  // directory listings) instead of four existsSync per article.
  const bodyDir = ARTICLE_SECTION_CORE[ARTICLE_INDEX_SECTIONS_BY_SLUG_SECTION[sectionName]].bodyDir;
  const bodyIds = readArticleBodyIds(fs, path, path.join(ROOT, 'services', 'locales', bodyDir));

  const blocks = [];
  const added = [];
  for (const [id, slugs] of registry) {
    if (indexExcludedIds.has(id)) continue;
    if (shadowed.has(slugs.it)) continue;
    const canonical = `${cfg.bases.it}${slugs.it}/`;
    if (present.has(canonical)) continue;
    // Only the locales that have a page: a translation not published yet, or
    // with a slug but no body, gets no alternate.
    const alts = emittedAlternateLocales(id, slugs, bodyIds)
      .map((l) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${cfg.bases[l]}${slugs[l]}/" />`)
      .join('\n');
    blocks.push(
      `  <url>\n    <loc>${canonical}</loc>\n${alts}\n`
      + `    <xhtml:link rel="alternate" hreflang="x-default" href="${canonical}" />\n`
      + `    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>`,
    );
    added.push(id);
  }
  if (blocks.length === 0) return { xml, added: [] };

  const close = xml.lastIndexOf('</urlset>');
  if (close === -1) fail(`${name} has no </urlset> — refusing`);
  return { xml: `${xml.slice(0, close)}${blocks.join('\n')}\n${xml.slice(close)}`, added };
}

// Every locale's slug of every shadowed page, both sections. Read once: the
// files are small but the loop below would otherwise re-read them per sitemap.
const shadowedSitemapSlugs = loadAllShadowedSlugs(ROOT);
log(`canonical-override shadowed slugs held out of the sitemaps: ${shadowedSitemapSlugs.size}`);

const slugsBytes = manifest.files?.[SLUGS_ARTIFACT];
if (!Number.isSafeInteger(slugsBytes) || slugsBytes <= 0) {
  fail(`manifest is missing a valid byte count for ${SLUGS_ARTIFACT} — refusing`);
}

let slugsRaw;
try {
  slugsRaw = await get(SLUGS_ARTIFACT);
} catch (err) {
  fail(`${SLUGS_ARTIFACT} unavailable: ${err.message}`);
}
if (Buffer.byteLength(slugsRaw, 'utf8') !== slugsBytes) {
  failSnapshotMismatch(`${SLUGS_ARTIFACT} byte count differs from manifest — refusing`);
}

let publishedSlugs;
try {
  publishedSlugs = JSON.parse(slugsRaw);
} catch (err) {
  fail(`${SLUGS_ARTIFACT} is not valid JSON: ${err.message}`);
}
if (!publishedSlugs || typeof publishedSlugs !== 'object' || Array.isArray(publishedSlugs)
  || typeof publishedSlugs.commit !== 'string') {
  fail(`${SLUGS_ARTIFACT} has an invalid JSON contract — refusing`);
}
if (publishedSlugs.commit !== manifest.commit) {
  failSnapshotMismatch(`${SLUGS_ARTIFACT} does not match manifest commit ${manifest.commit} — refusing`);
}

const staged = new Map();

if (!SITEMAP_SURFACE_CHECK_ONLY) {
  // Canton article registries are published as a JSON artifact because their
  // source stays in the corpus/R2 boundary rather than in this checkout. Keep
  // the manifest commit and byte count as the transport contract before the
  // cover-ledger sync consumes the article/image pairs.
  const cantonArticleCount = manifest.counts?.cantonArticles;
  const cantonArticlesBytes = manifest.files?.[PUBLISHED_CANTON_ARTICLES_ARTIFACT];
  if (!Number.isSafeInteger(cantonArticleCount) || cantonArticleCount < 0) {
    fail(`manifest is missing a valid canton article count for ${PUBLISHED_CANTON_ARTICLES_ARTIFACT} — refusing`);
  }
  if (!Number.isSafeInteger(cantonArticlesBytes) || cantonArticlesBytes <= 0) {
    fail(`manifest is missing a valid byte count for ${PUBLISHED_CANTON_ARTICLES_ARTIFACT} — refusing`);
  }
  let cantonArticlesRaw;
  try {
    cantonArticlesRaw = await get(PUBLISHED_CANTON_ARTICLES_ARTIFACT);
  } catch (err) {
    fail(`${PUBLISHED_CANTON_ARTICLES_ARTIFACT} unavailable: ${err.message}`);
  }
  if (Buffer.byteLength(cantonArticlesRaw, 'utf8') !== cantonArticlesBytes) {
    failSnapshotMismatch(`${PUBLISHED_CANTON_ARTICLES_ARTIFACT} byte count differs from manifest — refusing`);
  }
  try {
    parsePublishedCantonArticles(cantonArticlesRaw, {
      label: PUBLISHED_CANTON_ARTICLES_ARTIFACT,
      expectedCommit: manifest.commit,
      expectedCount: cantonArticleCount,
    });
  } catch (err) {
    fail(`${err.message}`);
  }
  staged.set(path.join(ROOT, PUBLISHED_CANTON_ARTICLES_PATH), cantonArticlesRaw);
  log(`${PUBLISHED_CANTON_ARTICLES_ARTIFACT}: validated ${cantonArticleCount} articles`);
}

if (!SITEMAP_SURFACE_CHECK_ONLY) {
// The public blog index   carries the generated-image registry alongside the
  // reader-facing credit records. Keep that evidence pinned to the same manifest
  // commit and byte count as the article registry; the later cover-ledger sync
  // must never promote an inferred cover from a stale or truncated response.
  const creditsBytes = manifest.files?.[BLOG_CREDITS_ARTIFACT];
  if (!Number.isSafeInteger(creditsBytes) || creditsBytes <= 0) {
    fail(`manifest is missing a valid byte count for ${BLOG_CREDITS_ARTIFACT} — refusing`);
  }

  let creditsRaw;
  try {
    creditsRaw = await get(BLOG_CREDITS_ARTIFACT);
  } catch (err) {
    fail(`${BLOG_CREDITS_ARTIFACT} unavailable: ${err.message}`);
  }
  if (Buffer.byteLength(creditsRaw, 'utf8') !== creditsBytes) {
    failSnapshotMismatch(`${BLOG_CREDITS_ARTIFACT} byte count differs from manifest — refusing`);
  }

  let credits;
  try {
    credits = JSON.parse(creditsRaw);
  } catch (err) {
    fail(`${BLOG_CREDITS_ARTIFACT} is not valid JSON: ${err.message}`);
  }
  if (!credits || typeof credits !== 'object' || Array.isArray(credits)) {
    fail(`${BLOG_CREDITS_ARTIFACT} has an invalid JSON contract — refusing`);
  }
  if (typeof credits.commit !== 'string') {
    fail(`${BLOG_CREDITS_ARTIFACT} has an invalid JSON contract — refusing`);
  }
  if (credits.schema !== 1 || credits.section !== 'blog'
    || !credits.generated || typeof credits.generated !== 'object' || Array.isArray(credits.generated)) {
    fail(`${BLOG_CREDITS_ARTIFACT} does not match the pinned blog-index contract — refusing`);
  }
  if (credits.commit !== manifest.commit) {
    failSnapshotMismatch(`${BLOG_CREDITS_ARTIFACT} does not match the pinned blog-index contract — refusing`);
  }
  const blogGeneratedRegistry = JSON.parse(fs.readFileSync(BLOG_GENERATED_IMAGE_REGISTRY, 'utf-8'));
  const blogGeneratedRegistryValidation = validateGeneratedImageRegistry(blogGeneratedRegistry, {
    scope: 'article-hero',
    allowLegacyVision: true,
  });
  if (!blogGeneratedRegistryValidation.valid) {
    fail(`${BLOG_GENERATED_IMAGE_REGISTRY} is invalid: ${blogGeneratedRegistryValidation.errors.join('; ')}`);
  }
  const sharedGeneratedRegistry = fs.existsSync(SHARED_GENERATED_IMAGE_REGISTRY)
    ? JSON.parse(fs.readFileSync(SHARED_GENERATED_IMAGE_REGISTRY, 'utf-8'))
    : null;
  if (sharedGeneratedRegistry) {
    const sharedGeneratedRegistryValidation = validateGeneratedImageRegistry(sharedGeneratedRegistry, {
      allowLegacyVision: true,
    });
    if (!sharedGeneratedRegistryValidation.valid) {
      fail(`${SHARED_GENERATED_IMAGE_REGISTRY} is invalid: ${sharedGeneratedRegistryValidation.errors.join('; ')}`);
    }
  }
  for (const [imageUrl, record] of Object.entries(credits.generated)) {
    const validation = validatePublishedBlogImageEvidence(imageUrl, record, {
      legacyVisionRegistry: blogGeneratedRegistry,
      legacyVisionRegistries: {
        'article-hero': blogGeneratedRegistry,
        place: sharedGeneratedRegistry,
      },
    });
    const errors = [...validation.errors];
    if (errors.length > 0) {
      fail(`${BLOG_CREDITS_ARTIFACT} has invalid article image evidence for ${imageUrl}: ${errors.join('; ')}`);
    }
  }
  staged.set(BLOG_GENERATED_EVIDENCE_SNAPSHOT, `${JSON.stringify({
    schema: 1,
    commit: credits.commit,
    generated: credits.generated,
  }, null, 2)}\n`);
  log(`${BLOG_CREDITS_ARTIFACT}: validated ${Object.keys(credits.generated).length} article image evidence records`);
}

let discoveryArtifactAbsent = true;
if (!SITEMAP_SURFACE_CHECK_ONLY) {
  // Discovery articles are optional until the corpus publisher starts emitting
  // the artifact. Once it is declared, the count, byte size, release pin, schema,
  // and freshness are all mandatory before the batch can write anything.
  const discoveryBytes = manifest.files?.[DISCOVERY_ARTICLES_ARTIFACT];
  const discoveryCount = manifest.counts?.discoveryArticles;
  discoveryArtifactAbsent = discoveryBytes === undefined && discoveryCount === undefined;
  if (discoveryArtifactAbsent) {
    log(`${DISCOVERY_ARTICLES_ARTIFACT}: not published yet — current newsletter behavior remains active`);
  } else {
    if (!Number.isSafeInteger(discoveryBytes) || discoveryBytes <= 0) {
      fail(`manifest is missing a valid byte count for ${DISCOVERY_ARTICLES_ARTIFACT} — refusing`);
    }
    if (!Number.isSafeInteger(discoveryCount) || discoveryCount < 0) {
      fail(`manifest is missing a valid discoveryArticles count for ${DISCOVERY_ARTICLES_ARTIFACT} — refusing`);
    }
    let discoveryRaw;
    try {
      discoveryRaw = await get(DISCOVERY_ARTICLES_ARTIFACT);
    } catch (err) {
      fail(`${DISCOVERY_ARTICLES_ARTIFACT} unavailable: ${err.message}`);
    }
    try {
      parseDiscoveryArticleIndex(discoveryRaw, {
        expectedBytes: discoveryBytes,
        expectedCount: discoveryCount,
        expectedCommit: manifest.commit,
      });
    } catch (err) {
      fail(err.message);
    }
    staged.set(DISCOVERY_ARTICLES_PATH, discoveryRaw);
    // Keep the exact API pin beside the pulled index. The newsletter can use
    // this pair as a last-known-good snapshot if the live API is briefly down;
    // the index alone cannot establish that its count/bytes came from a trusted
    // manifest release.
    staged.set(DISCOVERY_ARTICLES_MANIFEST_PATH, `${JSON.stringify({
      schema: 1,
      commit: manifest.commit,
      files: { [DISCOVERY_ARTICLES_ARTIFACT]: discoveryBytes },
      counts: { discoveryArticles: discoveryCount },
    }, null, 2)}\n`);
    log(`${DISCOVERY_ARTICLES_ARTIFACT}: validated ${discoveryCount} published discovery articles`);
  }
}

// Site publication must project the editorial index ledger even in a sparse
// checkout. Treating a missing ledger as empty can re-list noindex articles
// during the local registry reconciliation below.
if (!ARTICLE_INDEX_EXCLUSIONS_FILES.some((file) => fs.existsSync(path.join(ROOT, file)))) {
  fail(`article index exclusions ledger missing (${ARTICLE_INDEX_EXCLUSIONS_FILES.join(' or ')}) — refusing sitemap sync`);
}

for (const name of SITEMAPS) {
  let xml;
  try {
    xml = await get(name);
  } catch (err) {
    fail(`${name} unavailable: ${err.message}`);
  }

  // The map is the corpus's source of truth for localized URLs. Check the
  // upstream sitemap against that same release before adding any site-owned
  // entries or staging the document.
  const indexExcludedIds = assertSitemapUsesPublishedSlugMap(name, xml, publishedSlugs);
  const sectionCfg = SECTION_SITEMAPS[name];
  const indexExcludedLocs = new Set();
  if (sectionCfg) {
    const sectionName = PUBLISHED_SLUG_SECTIONS[name];
    for (const id of indexExcludedIds) {
      const itSlug = publishedSlugs?.[sectionName]?.[id]?.it;
      if (itSlug) indexExcludedLocs.add(`${sectionCfg.bases.it}${itSlug}/`);
    }
  }

  // Before the count guards, so the shrink comparison below is made against
  // the document that will actually be written.
  const reinstated = reinstateLocalArticles(name, xml);
  xml = reinstated.xml;
  for (const id of reinstated.added) {
    log(`${name}: re-listing ${id} — in the slug registry but absent upstream`);
  }

  // De-list the pages a canonical override shadows (issue #3010 item 1,
  // generalised to both sections). This has to happen HERE, on ingest, and not
  // only in the file committed to public/: these sitemaps are fetched from the
  // corpus publisher and overwrite the committed copy on every run of
  // sync-articles-sitemaps.yml (dispatch + cron 5:23/17:23), so an edit made by
  // hand to public/sitemap-blog.xml survives at most half a day. A <loc> whose
  // page canonicalises elsewhere is a hard CI gate failure with no override
  // exception (scripts/audit-sitemap-canonicals.mjs,
  // scripts/validate-sitemap-pages.mjs) — letting one back in through the pull
  // is the "corpus data reddens the site on every branch" shape.
  //
  // The page is NOT removed: it keeps answering 200 at its own URL, per the
  // repo anti-cut rule. Only the crawl-priority signal goes. Runs after the
  // reinstate above so a shadowed article cannot be re-listed and then kept.
  // Deliberately before the count guards, so the shrink comparison is made
  // against the document that will actually be written.
  const deShadowed = dropShadowedSitemapUrlBlocks(xml, shadowedSitemapSlugs);
  xml = deShadowed.xml;
  for (const loc of deShadowed.dropped) {
    log(`${name}: de-listing ${loc} — canonicalises elsewhere (canonical override)`);
  }

  // Same posture for URLs the edge already answers 301/410 (issue #7670). The
  // publisher has no way to know about EDGE_RETIRED_PATHS — it is this repo's
  // table — so left alone it re-lists every retired article on every sync, and
  // the site's own index keeps asking Google to crawl pages the Worker refuses
  // to serve. Pruning HERE is what makes the reintroduction impossible; the
  // retirement commit itself prunes the committed copy with
  // scripts/prune-retired-sitemap-urls.mjs, which is what closes the ~12h
  // cron window between the 301 going live and the next sync.
  const deRetired = dropRetiredSitemapUrlBlocks(xml);
  xml = deRetired.xml;
  for (const loc of deRetired.dropped) {
    log(`${name}: de-listing ${loc} — retired at the edge (301/410)`);
  }

  const urls = countUrls(xml);
  const alts = countAlternates(xml);
  if (urls === 0) fail(`${name} has no <url> entries — refusing`);
  if (alts === 0) fail(`${name} has no hreflang alternates — refusing`);
  const intentionalArchiveProjection =
    name === ARCHIVE_SITEMAP
    && urls === publishedArchiveUrlCount
    && isCanonicalArchiveProjection(xml, publishedArchiveUrlCount);
  if (name === ARCHIVE_SITEMAP && urls !== publishedArchiveUrlCount) {
    fail(
      `${name} has ${urls} urls but manifest counts.sitemapArchiveUrls is `
        + `${publishedArchiveUrlCount} — refusing`,
    );
  }
  if (name === ARCHIVE_SITEMAP && urls === ARCHIVE_PAGE_ONE_PATHS.size && !intentionalArchiveProjection) {
    fail(`${name} has ${urls} urls but is not the complete canonical page-1 projection — refusing`);
  }

  const dest = path.join(PUBLIC_DIR, name);
  if (fs.existsSync(dest)) {
    // The committed copy is compared AFTER the same two de-listings, so the
    // shrink guard measures what the publisher lost — not what this script
    // deliberately removed. Without it, the first sync after a retirement reads
    // its own pruning as the publisher dropping pages and refuses, freezing the
    // whole surface. A no-op whenever the committed copy is already pruned,
    // which is the steady state the gate enforces.
    const current = dropRetiredSitemapUrlBlocks(
      dropShadowedSitemapUrlBlocks(fs.readFileSync(dest, 'utf-8'), shadowedSitemapSlugs).xml,
    ).xml;
    const currentWithoutIndexExcluded = dropArticleIndexExcludedSitemapUrlBlocks(
      current,
      indexExcludedLocs,
    );
    const curUrls = countUrls(currentWithoutIndexExcluded.xml);
    const curAlts = countAlternates(currentWithoutIndexExcluded.xml);
    if (currentWithoutIndexExcluded.dropped.length > 0) {
      log(
        `${name}: shrink baseline omits ${currentWithoutIndexExcluded.dropped.length} ` +
          'article-index exclusions already withdrawn by the corpus',
      );
    }
    // Shrinking either dimension drops pages or alternates from the index.
    if (urls < curUrls && !intentionalArchiveProjection) {
      fail(`${name} would shrink from ${curUrls} to ${urls} urls — refusing`);
    }
    if (alts < curAlts && !intentionalArchiveProjection) {
      fail(
        `${name} would shrink from ${curAlts} to ${alts} hreflang alternates — refusing. ` +
          `Same url count with fewer alternates means the publisher lost the ` +
          `<xhtml:link> block; fix it there before letting this through.`,
      );
    }
    log(`${name}: ${curUrls} → ${urls} urls, ${curAlts} → ${alts} alternates`);
  } else {
    log(`${name}: ${urls} urls, ${alts} alternates (new)`);
  }
  staged.set(dest, xml);
}

// The three sitemaps form an independently validated publication surface. A
// missing image/feed artifact elsewhere in the API must not prevent this
// explicitly scoped update from restoring known-live article routes. All
// sitemap, slug-map, shrink, and final-manifest checks above still apply, and
// this mode writes no other staged artifact.
if (SITEMAPS_ONLY) {
  let finalManifest;
  try {
    finalManifest = JSON.parse(await get('manifest.json'));
  } catch (err) {
    fail(`final manifest unavailable after sitemap validation, keeping the committed copy: ${err.message}`);
  }
  const finalPin = pinVerdict({ pinned: manifest.commit, manifestCommit: finalManifest.commit });
  if (!finalPin.ok) {
    emitSkip('pull-articles-api', finalPin.reason);
    process.exit(0);
  }

  if (CHECK_ONLY) {
    log(`--check: validated ${SITEMAPS.length} sitemaps, wrote nothing`);
    process.exit(0);
  }

  for (const name of SITEMAPS) {
    const dest = path.join(PUBLIC_DIR, name);
    const body = staged.get(dest);
    if (typeof body !== 'string') fail(`${name} was not staged — refusing partial sitemap update`);
    fs.writeFileSync(dest, body);
    log(`wrote ${path.relative(ROOT, dest)}`);
  }
  log(`done — ${SITEMAPS.length} sitemap artifact(s) from ${API_BASE}`);
  process.exit(0);
}

// ── RSS feeds ────────────────────────────────────────────────────────
//
// Same posture as the sitemaps: validate everything before writing anything,
// and refuse rather than degrade. A feed is a subscription surface — replacing
// a good one with an empty or truncated one drops the channel for every reader
// at once, and unlike a page nobody looks at a feed to notice.
const countItems = (xml) => (xml.match(/<item>/g) ?? []).length;

for (const name of FEEDS) {
  let xml;
  try {
    xml = await get(name);
  } catch (err) {
    fail(`${name} unavailable: ${err.message}`);
  }

  const items = countItems(xml);
  if (items < MIN_FEED_ITEMS) {
    fail(`${name} has ${items} items (min ${MIN_FEED_ITEMS}) — refusing`);
  }

  const dest = path.join(PUBLIC_DIR, name);
  if (fs.existsSync(dest)) {
    const curItems = countItems(fs.readFileSync(dest, 'utf-8'));
    // The feeds are capped at 50 newest, so the count is stable in normal
    // operation; a drop means the publisher lost entries, not that the corpus
    // shrank.
    if (items < curItems) {
      fail(`${name} would shrink from ${curItems} to ${items} items — refusing`);
    }
  }
  log(`${name}: ${items} items`);
  staged.set(dest, xml);
}

// ── News-ticker payload ──────────────────────────────────────────────
//
// The homepage ticker renders from this. `newsTickerDataPlugin` reads the
// committed copy at build time, so a malformed one ships straight to the
// homepage — hence the shape check here rather than a bare write. A raw i18n
// key as a title is the specific way this fails silently: it renders as
// `blog.article.<id>.title` to a real visitor.
{
  let raw;
  try {
    raw = await get(TICKER);
  } catch (err) {
    fail(`${TICKER} unavailable: ${err.message}`);
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    fail(`${TICKER} is not valid JSON: ${err.message}`);
  }

  const articles = payload?.articles;
  if (!Array.isArray(articles) || articles.length === 0) {
    fail(`${TICKER} carries no articles — refusing`);
  }
  for (const art of articles) {
    if (!art?.id) fail(`${TICKER} has an article with no id — refusing`);
    for (const loc of ['it', 'en', 'de', 'fr']) {
      const title = art.title?.[loc];
      if (!title) fail(`${TICKER}: '${art.id}' has no ${loc} title — refusing`);
      if (title === `blog.article.${art.id}.title`) {
        fail(`${TICKER}: '${art.id}' ${loc} title is the raw i18n key — refusing`);
      }
      if (!art.slug?.[loc]) fail(`${TICKER}: '${art.id}' has no ${loc} slug — refusing`);
    }
  }
  log(`${TICKER}: ${articles.length} articles`);
  staged.set(path.join(PUBLIC_DIR, TICKER), raw);
}

// ── Hero images (docs/articles-generator-migration.md §3, §5.5) ──────
//
// `gitAddAll()` in the corpus stages a record-bearing catalog cover under
// `public/images/blog/<id>.webp`, or a governed generated cover under
// `public/images/generated/<asset-id>.webp`. Once generation runs in nanako,
// main has no copy — and unlike the sitemaps, an image is not a document this
// script can re-derive, so it has to be transferred.
//
// The manifest is a plain list, not a diff: nanako republishes the full set on
// every push and main downloads only what it is missing. That keeps the pull
// idempotent and cheap (a steady-state run fetches zero images) without either
// side tracking what the other already has.
//
// Deliberately additive: an id that disappears from the manifest does NOT
// delete the local file. Article images are referenced by already-published
// sitemap and RSS entries with a 48h Google News tail, so unlinking one on the
// strength of a single manifest read trades a little disk for a broken <image:loc>
// in a surface that is already out the door. Removal, if it is ever wanted, is a
// separate deliberate job — not a side effect of a sync.
{
  // requiredWhenNew: false — see getIfPublished's header. Nanako emits this file
  // only when it holds at least one hero image, so its absence stays a valid
  // state after cutover and must not fail the sync.
  const raw = await getIfPublished(IMAGE_MANIFEST, { requiredWhenNew: false });
  if (raw === null) {
    // Nothing to do — nanako has not started publishing images.
  } else {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      fail(`${IMAGE_MANIFEST} is not valid JSON: ${err.message}`);
    }

    const images = payload?.images;
    if (!Array.isArray(images)) fail(`${IMAGE_MANIFEST} has no images[] array — refusing`);
    if (images.length === 0) fail(`${IMAGE_MANIFEST} lists zero images — refusing`);

    const imagesDir = path.join(PUBLIC_DIR, 'images');
    const seen = new Set();
    let fetched = 0;
    let present = 0;

    for (const entry of images) {
      const id = entry?.id;
      const relPath = entry?.path;
      if (typeof id !== 'string' || id === '') {
        fail(`${IMAGE_MANIFEST} has an entry with no id — refusing`);
      }
      if (typeof relPath !== 'string' || !IMAGE_PATH_RE.test(relPath)) {
        fail(
          `${IMAGE_MANIFEST}: '${id}' has path ${JSON.stringify(relPath)}, which is not an ` +
            `images/blog/<name>.webp or images/generated/<name>.webp path — refusing`,
        );
      }
      if (seen.has(relPath)) fail(`${IMAGE_MANIFEST}: ${relPath} listed twice — refusing`);
      seen.add(relPath);

      const dest = path.join(PUBLIC_DIR, relPath);
      // Belt to the regex's braces: whatever the pattern let through, the
      // resolved destination must still land inside public/images.
      if (path.relative(imagesDir, dest).startsWith('..')) {
        fail(`${IMAGE_MANIFEST}: ${relPath} resolves outside public/images — refusing`);
      }

      if (fs.existsSync(dest)) {
        try {
          const localBytes = fs.readFileSync(dest);
          if (isValidHeroImage(localBytes, entry.bytes)) {
            present += 1;
            continue;
          }
          log(`${relPath}: local file failed validation; refreshing from publisher`);
        } catch (err) {
          log(`${relPath}: local file could not be read (${err.message}); refreshing from publisher`);
        }
      }

      let bytes;
      try {
        bytes = await getBinary(relPath);
      } catch (err) {
        fail(`${IMAGE_MANIFEST}: '${id}' listed but ${relPath} is unavailable: ${err.message}`);
      }

      if (bytes.length > IMAGE_MAX_BYTES) {
        fail(
          `${relPath} is ${bytes.length} bytes (cap ${IMAGE_MAX_BYTES}) — refusing. ` +
            `The generator's own optimizeImageToWebp enforces the same ceiling, so this ` +
            `means the publisher shipped an unoptimised file.`,
        );
      }
      // A WebP is "RIFF" + 4 size bytes + "WEBP". Checking it here rather than
      // trusting the extension is what stops an HTML error page that came back
      // with a 200 from being committed as an article's hero image.
      if (!isValidHeroImage(bytes)) {
        fail(`${relPath} is not a WebP file (bad RIFF/WEBP header, or a length its header contradicts) — refusing`);
      }

      if (typeof entry.bytes === 'number' && entry.bytes !== bytes.length) {
        fail(
          `${relPath}: manifest says ${entry.bytes} bytes, fetched ${bytes.length} — refusing`,
        );
      }

      staged.set(dest, bytes);
      fetched += 1;
    }

    log(`${IMAGE_MANIFEST}: ${images.length} listed, ${present} already local, ${fetched} to fetch`);
  }
}

// ── Border-wait ranking snapshot (§4) ────────────────────────────────
//
// Not article content: this feeds InlineBorderWaitRanking, the live chart. It is
// pulled rather than computed here because the ranking is derived from the same
// 7-day window nanako already holds, and two producers of one number disagree
// the moment their windows differ by a run.
//
// requiredWhenNew: false — nanako emits this only once its ranking producer has
// run there, which is a later step of the cutover than the publisher itself. Same
// posture as the image manifest: absence is a state, malformed is a failure.
{
  const raw = await getIfPublished(BORDER_RANKING, { requiredWhenNew: false });
  if (raw !== null) {
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      fail(`${BORDER_RANKING} is not valid JSON: ${err.message}`);
    }
    const entries = Array.isArray(payload?.ranking) ? payload.ranking : null;
    if (!entries || entries.length === 0) {
      fail(`${BORDER_RANKING} carries no ranking entries — refusing to blank the live chart`);
    }
    staged.set(path.join(PUBLIC_DIR, 'data', BORDER_RANKING), raw);
    log(`${BORDER_RANKING}: ${entries.length} crossings`);
  }
}

// ── Google News sitemap (docs/articles-generator-migration.md §3, §5.5) ──
//
// §3 picks option (a): nanako decides Google News eligibility ONCE, at generation
// time, from the whitelist vendored into its own tree (§5.3), and publishes the
// resulting <url> blocks as candidates. Main never re-decides eligibility — it
// merges the candidates over what it is serving and applies the mechanical 48h
// prune. Two independent eligibility codepaths is the "two producers, last writer
// wins" failure modifySitemap()'s own comment already warns about; there is
// exactly one author here, and main is a mechanism, not a second opinion.
//
// NOTE the shrink guard is deliberately NOT the one the sitemaps above use. This
// file is *supposed* to shrink — the 48h window prunes it every day, and a count
// floor would refuse every correct quiet-day run. What must never happen is losing
// an entry that is still inside its window, so that is what is asserted instead.
{
  const raw = await getIfPublished(NEWS_CANDIDATES);
  if (raw === null) {
    // Nothing to do — nanako has not started publishing candidates. The file
    // keeps being written by create-article.mjs until the generator cuts over.
  } else {
    const blocksOf = (xml) => (xml.match(/<url>[\s\S]*?<\/url>/g) ?? []);
    const locOf = (block) => block.match(/<loc>([^<]+)<\/loc>/)?.[1] ?? '';
    const publishedAtOf = (block) =>
      block.match(/<news:publication_date>([^<]+)<\/news:publication_date>/)?.[1];

    const candidates = blocksOf(raw);
    if (candidates.length === 0 && !/<urlset[^>]*>/.test(raw)) {
      fail(`${NEWS_CANDIDATES} is not a sitemap document — refusing`);
    }

    // ── De-listed articles must leave, even inside the window (#5289) ────────
    //
    // The merge below is a UNION of what main is serving and what nanako
    // publishes, and the only thing that ever removes an entry is ageing out of
    // the 48h window. That assumes every serving entry still corresponds to an
    // article — and it stops being true the moment the corpus pull removes one.
    //
    // That is not hypothetical. `generate-article.yml` writes an article into
    // this repo (registry + a news entry via create-article.mjs), nanako never
    // receives it because the content mirror upward is dispatch-only, and the
    // next pull-articles-corpus.mjs run deletes it from the registry. The news
    // entry has no such owner, so it stays — pointing Google News at a page the
    // site has just de-listed, and turning
    // tests/blog-slugs-sitemap-sync.test.ts red on every open PR until it
    // expires on its own. `rimborsi-730-sostituti-imposta` did exactly this.
    //
    // The registries use the shared textual parser rather than being imported:
    // they are TypeScript and this is a plain .mjs script with no TS pipeline.
    // Since 2026-10-24 the candidates carry one <loc> per published locale page
    // (it/en/de/fr), so every locale slug is read and every localized section
    // prefix is matched: an EN/DE/FR entry whose article left the registry must
    // leave too, not linger until the window ages it out.
    // Absent registry ≠ empty registry. A checkout without the corpus (the
    // script's own tests run against a throwaway tree, and so does anyone
    // pointing ARTICLES_API_BASE at a fixture) simply cannot judge what is
    // de-listed, so it prunes nothing. A file that EXISTS but yields no slugs
    // is the corrupt case and still refuses — parsing it as empty would de-list
    // the entire sitemap in one run.
    const NEWS_LOCALES = ['it', 'en', 'de', 'fr'];
    // A guide the generator declared evergreen is not news either: it leaves
    // this feed the way a de-listed entry does. The page and sitemap-blog keep it.
    const evergreenIdsOf = (file) => {
      const abs = path.join(ROOT, file);
      const ids = new Set();
      if (!fs.existsSync(abs)) return ids;
      for (const body of articleRegistryObjectBodies(fs.readFileSync(abs, 'utf8'))) {
        const fields = articleRegistryObjectFields(body);
        if (fields.get('articleType') === 'evergreen' && fields.get('id')) ids.add(fields.get('id'));
      }
      return ids;
    };
    const localeSlugsOf = (file, articlesFile, constName, section) => {
      const abs = path.join(ROOT, file);
      if (!fs.existsSync(abs)) return null;
      const parsed = readSlugRegistryWithRows(abs, constName);
      if (parsed.rows === 0 || Object.keys(parsed.registry).length !== parsed.rows) {
        fail(`could not parse ${constName} out of ${file}: ${Object.keys(parsed.registry).length}/${parsed.rows} rows — refusing`);
      }
      const evergreenIds = evergreenIdsOf(articlesFile);
      const indexExcludedIds = indexExcludedArticleIds(ROOT, section, parsed.registry);
      const slugsFor = (entries, loc) => new Set(entries.map((slugs) => slugs?.[loc]).filter(Boolean));
      return Object.fromEntries(
        NEWS_LOCALES.map((loc) => [loc, {
          slugs: slugsFor(Object.values(parsed.registry), loc),
          evergreen: slugsFor([...evergreenIds].map((id) => parsed.registry[id]), loc),
          indexExcluded: slugsFor(
            [...indexExcludedIds].map((id) => parsed.registry[id]),
            loc,
          ),
        }]),
      );
    };

    // Hub slugs per locale from the shared section core, not re-typed here.
    const registries = [
      { section: 'frontaliere', file: 'packages/articles/content/routerBlogData.ts', articlesFile: 'packages/articles/content/blog-articles-data.ts', constName: 'BLOG_SLUGS' },
      { section: 'svizzera', file: 'packages/articles/content/routerSwissData.ts', articlesFile: 'packages/articles/content/swiss-articles-data.ts', constName: 'SWISS_SLUGS' },
    ].flatMap(({ section, file, articlesFile, constName }) => {
      const slugsByLocale = localeSlugsOf(file, articlesFile, constName, section);
      if (slugsByLocale === null) return [];
      const { indexSlug } = ARTICLE_SECTION_CORE[section];
      return NEWS_LOCALES.map((loc) => ({
        pattern: new RegExp(
          `^https://frontaliereticino\\.ch/${loc === 'it' ? '' : `${loc}/`}${indexSlug[loc].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([^/]+)/$`,
        ),
        ...slugsByLocale[loc],
      }));
    });

    // A <loc> that is not article-shaped is not this check's business — say so
    // by returning false rather than by guessing.
    const deListed = (block) => {
      const loc = locOf(block);
      for (const { pattern, slugs } of registries) {
        const m = loc.match(pattern);
        if (m) return !slugs.has(m[1]);
      }
      return false;
    };
    const isIndexExcluded = (block) => {
      const loc = locOf(block);
      for (const { pattern, indexExcluded } of registries) {
        const m = loc.match(pattern);
        if (m) return indexExcluded.has(m[1]);
      }
      return false;
    };
    const isEvergreen = (block) => {
      const loc = locOf(block);
      for (const { pattern, evergreen } of registries) {
        const m = loc.match(pattern);
        if (m) return evergreen.has(m[1]);
      }
      return false;
    };
    const leavesFeed = (block) => deListed(block) || isIndexExcluded(block) || isEvergreen(block);

    const now = Date.now();
    const inWindow = (block) => {
      const at = publishedAtOf(block);
      if (!at) return false;
      const ts = new Date(at).getTime();
      if (Number.isNaN(ts)) return false;
      const ageHours = (now - ts) / 3_600_000;
      // A future date is a clock or timezone bug at the publisher, not an
      // exceptionally fresh article; refusing it here keeps a bad timestamp
      // from pinning an entry in the sitemap forever.
      return ageHours >= 0 && ageHours <= NEWS_WINDOW_HOURS;
    };

    for (const block of candidates) {
      const loc = locOf(block);
      if (!loc) fail(`${NEWS_CANDIDATES} has a <url> with no <loc> — refusing`);
      if (!publishedAtOf(block)) {
        fail(`${NEWS_CANDIDATES}: ${loc} has no <news:publication_date> — refusing`);
      }
    }

    const dest = path.join(PUBLIC_DIR, NEWS_SITEMAP);
    const current = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf-8') : '';
    const currentBlocks = blocksOf(current);

    // Candidate wins on a shared <loc>: it carries the fresher publication date
    // and the newer hreflang set, and it is the side that owns the decision.
    const merged = new Map();
    for (const block of currentBlocks) merged.set(locOf(block), block);
    for (const block of candidates) merged.set(locOf(block), block);

    const kept = [...merged.values()].filter((b) => inWindow(b) && !leavesFeed(b));

    // The guard: anything main is serving that is still inside its window has to
    // come out the other side. A candidate document that silently dropped a live
    // entry would de-list a page from Google News with no other signal.
    //
    // De-listed entries are exempt, and have to be: they are dropped ON PURPOSE
    // just above, so without this the prune would trip the very guard meant to
    // catch an accidental loss.
    const keptLocs = new Set(kept.map(locOf));
    for (const block of currentBlocks) {
      const loc = locOf(block);
      if (inWindow(block) && !leavesFeed(block) && !keptLocs.has(loc)) {
        fail(
          `${NEWS_SITEMAP}: ${loc} is still inside the ${NEWS_WINDOW_HOURS}h window but the ` +
            `merge dropped it — refusing`,
        );
      }
    }

    // Named, not just counted: dropping an entry from Google News is a visible
    // act and the run log is where a human would look for it.
    for (const block of currentBlocks) {
      if (deListed(block)) {
        log(`${NEWS_SITEMAP}: dropping ${locOf(block)} — no longer in the slug registry`);
      } else if (isIndexExcluded(block)) {
        log(`${NEWS_SITEMAP}: dropping ${locOf(block)} — withdrawn from the index`);
      } else if (isEvergreen(block)) {
        log(`${NEWS_SITEMAP}: dropping ${locOf(block)} — declared evergreen, not news`);
      }
    }

    const header =
      current.match(/^[\s\S]*?<urlset[^>]*>/)?.[0] ??
      raw.match(/^[\s\S]*?<urlset[^>]*>/)?.[0] ??
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"\n        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"\n        xmlns:xhtml="http://www.w3.org/1999/xhtml">';
    const body = kept.map((b) => `  ${b.replace(/^\s+/, '')}`).join('\n\n');
    staged.set(dest, `${header}\n\n${body}\n\n</urlset>\n`);

    const pruned = merged.size - kept.length;
    log(
      `${NEWS_SITEMAP}: ${currentBlocks.length} serving + ${candidates.length} candidate ` +
        `→ ${kept.length} entries (${pruned} outside the ${NEWS_WINDOW_HOURS}h window)`,
    );

    // §3: whoever rewrites a child sitemap bumps the index's <lastmod> for it, in
    // the same commit. That used to be updateSitemapIndexLastmod() inside the
    // generator; with the generator gone, this is the same actor doing the same
    // write, so no new coupling is introduced.
    const indexPath = path.join(PUBLIC_DIR, SITEMAP_INDEX);
    if (fs.existsSync(indexPath)) {
      const src = fs.readFileSync(indexPath, 'utf-8');
      const today = new Date().toISOString().slice(0, 10);
      const rx =
        /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-news\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/;
      if (rx.test(src)) {
        const next = src.replace(rx, `$1${today}$2`);
        if (next !== src) {
          staged.set(indexPath, next);
          log(`${SITEMAP_INDEX}: bumped sitemap-news.xml lastmod to ${today}`);
        }
      } else {
        fail(`${SITEMAP_INDEX} has no sitemap-news.xml <lastmod> to bump — refusing`);
      }
    }
  }
}

// A static deployment can advance while this script is reading its many HTTP
// artifacts. Re-read the release token after the entire staged batch has been
// validated; if it changed, discard the batch so the caller can retry against
// one coherent manifest. Nothing has been written yet.
let finalManifest;
try {
  finalManifest = JSON.parse(await get('manifest.json'));
} catch (err) {
  fail(`final manifest unavailable after artifact fetch, keeping the committed copy: ${err.message}`);
}
const finalPin = pinVerdict({ pinned: manifest.commit, manifestCommit: finalManifest.commit });
if (!finalPin.ok) {
  emitSkip('pull-articles-api', finalPin.reason);
  process.exit(0);
}

if (CHECK_ONLY) {
  log('--check: validated, wrote nothing');
  process.exit(0);
}

for (const [dest, body] of staged) {
  // The two image trees may legitimately not exist yet on a fresh checkout;
  // everything else writes next to a committed file.
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, body);
  log(`wrote ${path.relative(ROOT, dest)}`);
}
if (discoveryArtifactAbsent && fs.existsSync(DISCOVERY_ARTICLES_PATH)) {
  fs.rmSync(DISCOVERY_ARTICLES_PATH);
  log(`removed stale ${path.relative(ROOT, DISCOVERY_ARTICLES_PATH)} because the manifest no longer declares it`);
}
if (discoveryArtifactAbsent && fs.existsSync(DISCOVERY_ARTICLES_MANIFEST_PATH)) {
  fs.rmSync(DISCOVERY_ARTICLES_MANIFEST_PATH);
  log(`removed stale ${path.relative(ROOT, DISCOVERY_ARTICLES_MANIFEST_PATH)} because the manifest no longer declares it`);
}
log(`done — ${staged.size} artifact(s) from ${API_BASE}`);
