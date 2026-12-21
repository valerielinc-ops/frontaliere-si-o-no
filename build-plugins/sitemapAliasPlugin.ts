/**
 * Post-build sitemap tasks:
 * 0. Sanitize hreflang reciprocity: strip `xhtml:link` annotation groups
 *    that violate Google's sitemap-hreflang method (issue #3474). See
 *    `sanitizeSitemapHreflangReciprocity` below.
 * 1. Keep backward compatibility with the legacy sitemap_news.xml filename
 * 2. Regenerate `dist/sitemap.xml` as a sitemap index containing every
 *    eligible `dist/sitemap-*.xml` file present after the build. This turns
 *    the index into an auto-discovered manifest so future feature plugins
 *    don't have to manually patch it — they just write their own
 *    `sitemap-*.xml` at `closeBundle` and this plugin picks it up.
 *
 * Ordering:
 *   - `enforce: 'post'` + `closeBundle.order: 'post'` ensure this plugin
 *     runs AFTER every SEO plugin that emits a sub-sitemap. Vite's closeBundle
 *     order across plugins is preserved (declaration order) but `post`
 *     guarantees we run in the last batch.
 *
 * Legacy entries (sitemap-pages.xml, sitemap-blog.xml, …) are preserved
 * because those files are seeded by `public/` and copied into `dist/` by
 * Vite, so they appear in the `readdirSync(distDir)` listing exactly like
 * the dynamic ones.
 */

import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import path from 'path';
import type { Plugin } from 'vite';
import { withPhaseInstrument } from './shared/phaseInstrument';
import { BASE_URL } from './constants';
import {
  fuelDailyPagesFlushed,
  jobsSeoPagesFlushed,
  shouldAwaitJobsSeoPagesFlushed,
  staticPagesFlushed,
} from './shared/buildSignals';
import {
  FUEL_SITEMAP_FILES,
  isFuelSitemapFile,
} from './fuelDailyData';
import { pruneAlreadyListedLocaleVariants } from './shared/localeVariantSitemap';
import { deriveSitemapLastmods, newestSitemapDay } from './shared/sitemapDerivedLastmod';
import { pruneSeededPagesAlreadyListed } from './shared/sitemapUrlsetDedupe';
import {
  dropOverwrittenLocs,
  dropUrlBlocksByLoc,
  extractSitemapLocs,
  createForeignDirectoryIndex,
  getFinalSitemapMirrorLocs,
  isClusterSitemapFilename,
  reconcileSitemapJobsWithDist,
  reconcileSitemapSearchClustersWithDist,
  type ForeignDirectoryIndex,
} from './relatedSearchClustersPlugin';
import { isJobSitemapFilename } from '../scripts/lib/sitemap-shard.mjs';
import {
  EMIT_ALL_LOCALES,
  localeOfDistPath,
  shouldEmitLocale,
} from './shared/localeEmitFilter';
import { isApexNonFinalLoc } from './shared/edgeRedirectMembership';
import { EXTERNALLY_SERVED_SITEMAP_FILES } from '../scripts/lib/externally-served-paths.mjs';

/**
 * Filenames that must NEVER appear in the sitemap index itself:
 *  - `sitemap.xml` — the index we're regenerating
 *  - `sitemap_news.xml` — legacy alias of sitemap-news.xml (same content;
 *    listing both would be a duplicate entry)
 *  - `sitemap-index.xml` — the cathedral per-canton job-shard index
 *    (scripts/lib/sitemap-shard.mjs) is itself a `<sitemapindex>`; the
 *    sitemap protocol forbids an index from listing another index and
 *    Google reports the nested entry as an error (#3506). No coverage is
 *    lost: every `sitemap-jobs-<canton>.xml` shard it references is also
 *    discovered directly by this sweep.
 */
const EXCLUDED_SITEMAP_FILES = new Set<string>([
  'sitemap.xml',
  'sitemap_news.xml',
  'sitemap-index.xml',
]);

/**
/** Match `sitemap-<name>.xml` — underscore separator is reserved for legacy. */
const SITEMAP_FILE_PATTERN = /^sitemap-[a-z0-9][a-z0-9-]*\.xml$/i;
const ARTICLE_SITEMAP_FILE_PATTERN = /^sitemap-(?:blog(?:-ch)?|locale-variants(?:-\d+)?|news)\.xml$/i;

export interface DiscoveredSitemap {
  file: string;
  /** Newest `<lastmod>` the file lists (YYYY-MM-DD); absent when it dates nothing. */
  lastmod?: string;
}

/**
 * Discover every `sitemap-*.xml` in `distDir` and return a de-duplicated,
 * alphabetically sorted list with the date of each file's newest entry.
 * `sitemap.xml` itself, `sitemap_news.xml` and the nested `sitemap-index.xml`
 * are excluded. Every emitted sitemap family remains discoverable; final
 * dist-truth reconciliation removes only URLs whose rendered page is missing,
 * noindex, redirected, or not self-canonical.
 *
 * The date comes from the file's content, never from its mtime: every sitemap
 * is rewritten on every build, so the mtime only ever said "built today" and
 * gave all 159 index entries the same value (GEO audit 2026-10-31). A file that
 * dates none of its URLs has no honest date, and `lastmod` is optional in a
 * sitemap index.
 *
 * The function is pure (no writes) so unit tests can exercise it with a
 * seeded tmpdir.
 */
export async function discoverSitemapFiles(distDir: string): Promise<DiscoveredSitemap[]> {
  const fs = await import('node:fs');
  if (!fs.existsSync(distDir)) return [];
  const entries = fs.readdirSync(distDir);
  const seen = new Set<string>();
  const discovered: DiscoveredSitemap[] = [];
  for (const file of entries) {
    if (EXCLUDED_SITEMAP_FILES.has(file)) continue;
    if (!SITEMAP_FILE_PATTERN.test(file)) continue;
    // The sitemap index must not advertise a sitemap file that the apex
    // Worker itself answers with a 301/410 (for example the old
    // sitemap-jobs-ticino.xml alias). File discovery is a separate contract
    // from URLset reconciliation, so enforce it here as well.
    if (isApexNonFinalLoc(`${BASE_URL}/${file}`)) continue;
    if (seen.has(file)) continue;
    seen.add(file);
    let lastmod: string | undefined;
    try {
      lastmod = newestSitemapDay(fs.readFileSync(path.join(distDir, file), 'utf-8'));
    } catch {
      // Unreadable: list it undated rather than crash the build over a
      // transient filesystem hiccup.
      lastmod = undefined;
    }
    discovered.push({ file, lastmod });
  }
  // Alphabetical sort — stable, deterministic output across builds.
  discovered.sort((a, b) => a.file.localeCompare(b.file));
  return discovered;
}

/**
 * Reconcile a sitemap family against the final HTML bytes in dist/.
 *
 * The final artifact is the source of truth: a present page is eligible only
 * when it is indexable and self-canonical, except for canonical bridge rules
 * already classified by `canonicalExemptions`. Missing HTML stays advertised
 * during a locale-shard build because a sibling artifact may still provide it;
 * the post-rehydration pass can disable that behavior after assembly.
 */
async function reconcileSitemapFamilyWithDist(
  distDir: string,
  filePredicate: (file: string) => boolean,
  familyLabel: string,
  options: {
    foreignDirectoryIndex?: ForeignDirectoryIndex;
    keepMissing?: boolean;
    /** Static sitemap families may advertise present non-HTML assets. */
    keepPresentNonHtmlFiles?: boolean;
    ignoreShardOwnership?: boolean;
  } = {},
): Promise<number> {
  if (!fs.existsSync(distDir)) return 0;

  const files = fs
    .readdirSync(distDir)
    .filter(filePredicate)
    .map((file) => ({ file, xml: fs.readFileSync(path.join(distDir, file), 'utf-8') }));
  if (files.length === 0) return 0;

  const locs = [...new Set(files.flatMap(({ xml }) => extractSitemapLocs(xml)))];
  if (locs.length === 0) return 0;

  // The final HTML tree cannot see an unconditional edge 301/410. Keep this
  // membership check alongside the dist-truth predicate so a live-looking
  // origin fallback can never re-advertise an edge-owned non-final URL.
  const edgeNonFinalLocs = new Set(locs.filter(isApexNonFinalLoc));

  const kept = new Set(await dropOverwrittenLocs(distDir, locs, {
    inspectForeignPresent: true,
    keepMissing: options.keepMissing ?? true,
    keepPresentNonHtmlFiles: options.keepPresentNonHtmlFiles,
    ignoreShardOwnership: options.ignoreShardOwnership,
    preserveCanonicalExemptions: true,
    foreignDirectoryIndex: options.foreignDirectoryIndex,
    label: familyLabel,
  }));
  const dropLocs = [...new Set(locs.filter((loc) => edgeNonFinalLocs.has(loc) || !kept.has(loc)))];
  if (dropLocs.length === 0) return 0;

  let dropped = 0;
  const changedFiles: string[] = [];
  for (const { file, xml } of files) {
    const next = dropUrlBlocksByLoc(xml, dropLocs);
    if (next.dropped === 0) continue;
    dropped += next.dropped;
    const target = path.join(distDir, file);
    if (extractSitemapLocs(next.xml).length === 0) fs.rmSync(target, { force: true });
    else fs.writeFileSync(target, next.xml, 'utf-8');
    changedFiles.push(file);
  }

  if (dropped > 0) {
    console.log(
      `\x1b[33m[sitemap-alias]\x1b[0m final dist-truth reconciliation removed ${dropped} ` +
        `${familyLabel} URL(s) whose edge response or final HTML was non-final ` +
        `(edge redirect/gone, noindex, redirect, or non-self-canonical) ` +
        `(files=${changedFiles.join(', ')})`,
    );
  }
  return dropped;
}

/** Remove noindex/non-self-canonical article URLs while retaining shard-missing URLs. */
export async function reconcileArticleSitemapsWithDist(
  distDir: string,
  options: {
    foreignDirectoryIndex?: ForeignDirectoryIndex;
    keepMissing?: boolean;
    ignoreShardOwnership?: boolean;
  } = {},
): Promise<number> {
  return reconcileSitemapFamilyWithDist(
    distDir,
    (file) => ARTICLE_SITEMAP_FILE_PATTERN.test(file),
    'article sitemap',
    options,
  );
}

/**
 * Apply the same final-dist predicate to sitemap families not owned by one of
 * the specialized dynamic reconcilers above. Keeping the population derived
 * from the emitted filenames prevents a new sitemap producer from silently
 * bypassing the noindex/canonical contract.
 */
export async function reconcileRemainingSitemapsWithDist(
  distDir: string,
  options: {
    foreignDirectoryIndex?: ForeignDirectoryIndex;
    keepMissing?: boolean;
    ignoreShardOwnership?: boolean;
  } = {},
): Promise<number> {
  return reconcileSitemapFamilyWithDist(
    distDir,
    (file) =>
      SITEMAP_FILE_PATTERN.test(file) &&
      !EXCLUDED_SITEMAP_FILES.has(file) &&
      !ARTICLE_SITEMAP_FILE_PATTERN.test(file) &&
      !isClusterSitemapFilename(file) &&
      !isJobSitemapFilename(file) &&
      !isFuelSitemapFile(file),
    'static sitemap',
    { ...options, keepPresentNonHtmlFiles: true },
  );
}

/**
 * The entries of `/sitemap.xml`: every sitemap discovered in `distDir`, plus
 * the sitemaps the corpus publishes to R2 itself (EXTERNALLY_SERVED_SITEMAP_FILES,
 * today `sitemap-articles-archive.xml`, `sitemap-blog.xml` and
 * `sitemap-blog-ch.xml`) when dist/ has no copy.
 *
 * Those files list article pages this build does not serve, so the final
 * dist-truth pass empties the local copy and deletes it. `discoverSitemapFiles`
 * then never sees them, and the index stopped listing the two blog article
 * sitemaps although the apex Worker serves them from R2 (EDGE_PUSHED_FILES).
 * A copy still present in dist/ keeps its content-derived lastmod; an absent
 * one is listed undated, because this build holds nothing that dates it.
 *
 * Every writer of the index calls this: the plugin's closeBundle,
 * plateAuctionsPagesPlugin's closeBundle (it rewrites the index after adding
 * its shards) and scripts/ci/reconcile-rehydrated-sitemaps.ts.
 */
export async function discoverSitemapIndexEntries(
  distDir: string,
  externallyServed: readonly string[] = EXTERNALLY_SERVED_SITEMAP_FILES,
): Promise<DiscoveredSitemap[]> {
  const discovered = await discoverSitemapFiles(distDir);
  const listed = new Set(discovered.map((entry) => entry.file));
  for (const file of externallyServed) {
    if (listed.has(file) || EXCLUDED_SITEMAP_FILES.has(file) || !SITEMAP_FILE_PATTERN.test(file)) continue;
    if (isApexNonFinalLoc(`${BASE_URL}/${file}`)) continue;
    listed.add(file);
    discovered.push({ file });
  }
  discovered.sort((a, b) => a.file.localeCompare(b.file));
  return discovered;
}

/**
 * Build a complete sitemap-index XML from a list of discovered entries.
 * Callers pass the base URL explicitly so tests can pin it without relying
 * on the `BASE_URL` constant.
 */
export function buildSitemapIndexXml(
  sitemaps: readonly DiscoveredSitemap[],
  baseUrl: string,
): string {
  const entries = sitemaps
    .map(
      (s) =>
        `  <sitemap>\n    <loc>${baseUrl}/${s.file}</loc>\n${s.lastmod ? `    <lastmod>${s.lastmod}</lastmod>\n` : ''}  </sitemap>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</sitemapindex>
`;
}

/**
 * Return only the route directories that a locale shard may need to inspect.
 *
 * The final reconciliation receives a shared foreign-directory index for all
 * sitemap families. Building it without candidates makes the index recursively
 * walk all of dist/, even though every lookup is already driven by a sitemap
 * <loc>. On a shard, keep the same present-foreign-page semantics while
 * probing only those route paths; on an all-locale build no foreign probe can
 * run, so an empty candidate set deliberately disables the inventory walk.
 */
async function* readSitemapLocs(filePath: string): AsyncGenerator<string> {
  const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let insideLoc = false;
  const OPEN_TAG = '<loc>';
  const CLOSE_TAG = '</loc>';

  const parseAvailable = function* (text: string): Generator<string> {
    pending += text;
    while (true) {
      if (!insideLoc) {
        const openIndex = pending.indexOf(OPEN_TAG);
        if (openIndex < 0) {
          // Keep enough bytes for an opening tag split across stream chunks.
          pending = pending.slice(-(OPEN_TAG.length - 1));
          return;
        }
        pending = pending.slice(openIndex + OPEN_TAG.length);
        insideLoc = true;
      }

      const closeIndex = pending.indexOf(CLOSE_TAG);
      if (closeIndex < 0) return;
      const loc = pending.slice(0, closeIndex);
      // Keep the same non-empty, plain-text value contract as extractSitemapLocs.
      if (loc.length > 0 && !loc.includes('<')) yield loc;
      pending = pending.slice(closeIndex + CLOSE_TAG.length);
      insideLoc = false;
    }
  };

  for await (const chunk of stream) {
    yield* parseAvailable(decoder.write(chunk));
  }
  yield* parseAvailable(decoder.end());
}

/**
 * Visit each `<loc>` value without decoding the whole sitemap into one V8
 * string. The parser remains centralized in `readSitemapLocs` so locale-shard
 * discovery keeps its UTF-8 boundary and plain-text validation guarantees.
 */
export async function forEachSitemapLocInFile(
  filePath: string,
  onLoc: (loc: string) => void,
): Promise<void> {
  for await (const loc of readSitemapLocs(filePath)) onLoc(loc);
}

async function collectForeignDirectoryCandidates(distDir: string): Promise<Set<string>> {
  const candidates = new Set<string>();
  if (EMIT_ALL_LOCALES) return candidates;

  const sitemapFiles = fs
    .readdirSync(distDir)
    .filter((file) => SITEMAP_FILE_PATTERN.test(file) && !EXCLUDED_SITEMAP_FILES.has(file));
  for (const file of sitemapFiles) {
    await forEachSitemapLocInFile(path.join(distDir, file), (loc) => {
      const urlPath = new URL(loc).pathname.replace(/\/+$/u, '');
      if (shouldEmitLocale(localeOfDistPath(urlPath, ''))) return;
      candidates.add(path.join(distDir, urlPath));
    });
  }
  return candidates;
}

/** One sitemap file's name + raw XML content, as read from dist/. */
export interface SitemapXmlFile {
  file: string;
  xml: string;
}

/** Remove numeric fuel sitemap shards left by an older incremental build. */
function removeStaleFuelSitemapFiles(distDir: string): string[] {
  const current = new Set<string>(FUEL_SITEMAP_FILES);
  const removed: string[] = [];
  for (const file of fs.readdirSync(distDir)) {
    if (!isFuelSitemapFile(file) || current.has(file)) continue;
    try {
      fs.rmSync(path.join(distDir, file), { force: true });
      removed.push(file);
    } catch {
      // The final reconciliation below still filters current files. A stale
      // shard that cannot be removed must not make the build fail here.
    }
  }
  return removed;
}

/**
 * Reconcile every fuel sitemap against the final HTML in dist/.
 *
 * Fuel pages are emitted by one plugin but can be overwritten later by a
 * bridge/alias emitter, and incremental builds can carry an old fuel shard.
 * The path arrays collected before the final write are therefore not enough:
 * a loc remains indexable only when its final document exists, is indexable,
 * and self-canonical. Missing or noindex bridge pages are deliberately kept
 * as HTML recovery pages but removed from the sitemap.
 *
 * Exported for the dist-artifact regression test; the Vite hook calls it after
 * all page emitters have completed.
 */
export async function reconcileSitemapFuelWithDist(
  distDir: string,
  options: { keepMissing?: boolean; ignoreShardOwnership?: boolean } = {},
): Promise<number> {
  if (!fs.existsSync(distDir)) return 0;

  const removedShards = removeStaleFuelSitemapFiles(distDir);
  if (removedShards.length > 0) {
    console.log(
      `\x1b[33m[sitemap-alias]\x1b[0m removed stale fuel sitemap shard(s): ${removedShards.join(', ')}`,
    );
  }

  const files = fs
    .readdirSync(distDir)
    .filter((file) => isFuelSitemapFile(file))
    .map((file) => ({ file, xml: fs.readFileSync(path.join(distDir, file), 'utf-8') }));
  if (files.length === 0) return 0;

  const locs = files.flatMap(({ xml }) => extractSitemapLocs(xml));
  if (locs.length === 0) return 0;

  // On a locale shard, a genuinely absent foreign-locale page belongs to a
  // sibling artifact and must remain in the main sitemap. If that foreign
  // path is present on disk (for example, a direct-fs bridge), inspect it so
  // noindex/non-self-canonical HTML cannot leak through.
  const kept = new Set(
    await dropOverwrittenLocs(distDir, locs, {
      inspectForeignPresent: true,
      keepMissing: options.keepMissing,
      ignoreShardOwnership: options.ignoreShardOwnership,
      label: 'fuel',
    }),
  );
  const dropLocs = [...new Set(locs.filter((loc) => !kept.has(loc)))];
  if (dropLocs.length === 0) return 0;

  let dropped = 0;
  const changedFiles: string[] = [];
  for (const { file, xml } of files) {
    const result = dropUrlBlocksByLoc(xml, dropLocs);
    if (result.xml === xml || result.dropped === 0) continue;
    if (extractSitemapLocs(result.xml).length === 0) {
      fs.rmSync(path.join(distDir, file), { force: true });
    } else {
      fs.writeFileSync(path.join(distDir, file), result.xml, 'utf-8');
    }
    dropped += result.dropped;
    changedFiles.push(file);
  }
  if (dropped > 0) {
    console.log(
      `\x1b[33m[sitemap-alias]\x1b[0m fuel sitemap dist-truth reconciliation removed ` +
        `${dropped} URL(s) whose final HTML was missing, noindex, or non-self-canonical ` +
        `(files=${changedFiles.join(', ')})`,
    );
  }
  return dropped;
}

/** A `<url>` block that carries xhtml:link hreflang annotations. */
interface AnnotatedBlock {
  file: string;
  loc: string;
  hrefs: { lang: string; href: string }[];
  alive: boolean;
}

const URL_BLOCK_RX = /<url>[\s\S]*?<\/url>/g;
const LOC_RX = /<loc>\s*([^<]+?)\s*<\/loc>/;
const XHTML_LINK_ELEMENT_RX = /<xhtml:link\b[^>]*?\/>/g;
/** Matches a whole xhtml:link line incl. leading indent + trailing newline. */
const XHTML_LINK_LINE_RX = /[ \t]*<xhtml:link\b[^>]*?\/>[ \t]*\r?\n?/g;

/**
 * Strip hreflang annotation groups that violate sitemap-hreflang reciprocity
 * (issue #3474).
 *
 * Google's sitemap-hreflang method requires every alternate URL referenced by
 * an `xhtml:link` annotation to (a) appear as its own `<url><loc>` entry in
 * one of the site's sitemaps and (b) annotate the referring URL back (return
 * tag). Incomplete groups are ignored by Google and surface as "no return
 * tag" noise in Search Console. The committed blog/blog-ch/glossario/news
 * sitemaps annotate IT-only `<loc>` entries whose EN/DE/FR alternates are
 * listed nowhere, so those annotations never had effect at the sitemap level.
 *
 * This pass removes the `xhtml:link` elements from every `<url>` block whose
 * annotation group is incomplete — including degenerate self-only groups
 * (every href equal to the block's own `<loc>`) — and keeps complete groups
 * byte-identical
 * (e.g. sitemap-salary-hub.xml, the reciprocal subsets of
 * sitemap-pages.xml). `<loc>` entries are NEVER added or removed. The
 * on-page HTML hreflang mesh — complete and reciprocal for every stripped
 * URL — remains the authoritative hreflang signal (same valid pattern as the
 * sitemap-jobs-* / sitemap-search-clusters-* shards).
 *
 * NOTE: only the emitted dist/ copies are sanitized. The `public/` sitemap
 * sources keep their annotations on purpose: they are load-bearing build
 * metadata (staticPagesPlugin locale-variant emission, legacyRedirectsPlugin
 * hreflang map, llms.txt, IndexNow locale-URL submission).
 *
 * Pure function (no I/O) so unit tests can exercise it with fixtures.
 * Returns a Map of file name → sanitized XML for the files that changed.
 */
export function sanitizeSitemapHreflangReciprocity(
  files: readonly SitemapXmlFile[],
): Map<string, string> {
  // ── Pass 1: global <loc> set + annotated blocks ──
  const locSet = new Set<string>();
  const annotated: AnnotatedBlock[] = [];
  for (const { file, xml } of files) {
    for (const blockMatch of xml.matchAll(URL_BLOCK_RX)) {
      const block = blockMatch[0];
      const loc = block.match(LOC_RX)?.[1];
      if (!loc) continue;
      locSet.add(loc);
      const hrefs: { lang: string; href: string }[] = [];
      for (const el of block.matchAll(XHTML_LINK_ELEMENT_RX)) {
        const lang = el[0].match(/hreflang="([^"]+)"/)?.[1];
        const href = el[0].match(/href="([^"]+)"/)?.[1];
        if (lang && href) hrefs.push({ lang, href });
      }
      if (hrefs.length > 0) annotated.push({ file, loc, hrefs, alive: true });
    }
  }

  // ── Pass 1.5: cross-file <loc> collision guard ──
  // `locSet`/`backRefs` treat <loc> as a single global identity across every
  // sitemap file, which is correct for the *intentional* case of the same
  // URL re-listed by multiple shard files (see sitemapUrlsetDedupe.ts) — those
  // always carry identical annotations. If two DIFFERENT hub-type generators
  // ever emitted the same <loc> for what are really two different pages
  // (slug collision), their annotation sets would disagree, and one page's
  // alternates would spuriously satisfy the other's reciprocity check. Detect
  // that disagreement up front — before it can affect the fixpoint below —
  // by grouping blocks per <loc> and comparing their (order-independent)
  // hreflang signature; more than one distinct signature for the same <loc>
  // means it was annotated inconsistently, so drop every block sharing it
  // rather than trust either side.
  const signatureOf = (hrefs: { lang: string; href: string }[]) =>
    hrefs.map((a) => `${a.lang}|${a.href}`).sort().join(' ');
  const signaturesByLoc = new Map<string, Set<string>>();
  for (const b of annotated) {
    let sigs = signaturesByLoc.get(b.loc);
    if (!sigs) {
      sigs = new Set<string>();
      signaturesByLoc.set(b.loc, sigs);
    }
    sigs.add(signatureOf(b.hrefs));
  }
  const conflictedLocs = new Set<string>();
  for (const [loc, sigs] of signaturesByLoc) {
    if (sigs.size > 1) conflictedLocs.add(loc);
  }
  if (conflictedLocs.size > 0) {
    for (const b of annotated) if (conflictedLocs.has(b.loc)) b.alive = false;
    console.warn(
      `\x1b[33m[sitemap-alias]\x1b[0m Cross-file <loc> collision: ${[...conflictedLocs].join(', ')} — annotated with conflicting hreflang sets by more than one sitemap file. Dropping all annotations for these <loc> entries instead of trusting either side.`,
    );
  }

  // ── Pass 2: reciprocity fixpoint ──
  // A group survives iff every annotated href is a listed <loc> AND that
  // loc's own (still-alive) annotations point back. Stripping a one-sided
  // group can orphan a neighbour that relied on its return tag, so iterate
  // until stable (symmetric groups converge in one round; the loop only
  // ever strips more, so it terminates).
  for (;;) {
    const backRefs = new Map<string, Set<string>>();
    for (const b of annotated) {
      if (!b.alive) continue;
      let refs = backRefs.get(b.loc);
      if (!refs) {
        refs = new Set<string>();
        backRefs.set(b.loc, refs);
      }
      for (const a of b.hrefs) refs.add(a.href);
    }
    let changed = false;
    for (const b of annotated) {
      if (!b.alive) continue;
      // A group whose every href is the block's own <loc> (seo-hubs page-N
      // emits a single self-referential hreflang="it" link) self-satisfies
      // the reciprocity check while carrying zero hreflang information — and
      // an it-only survivor makes validate-locale-shard-build's all-locales
      // check depend on readdir order. Degenerate ⇒ strip.
      const ok =
        b.hrefs.some((a) => a.href !== b.loc) &&
        b.hrefs.every(
          (a) => locSet.has(a.href) && backRefs.get(a.href)?.has(b.loc),
        );
      if (!ok) {
        b.alive = false;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const deadByFile = new Map<string, Set<string>>();
  for (const b of annotated) {
    if (b.alive) continue;
    let dead = deadByFile.get(b.file);
    if (!dead) {
      dead = new Set<string>();
      deadByFile.set(b.file, dead);
    }
    dead.add(b.loc);
  }

  // ── Pass 3: rewrite only the files with dead groups ──
  const out = new Map<string, string>();
  for (const { file, xml } of files) {
    const dead = deadByFile.get(file);
    if (!dead || dead.size === 0) continue;
    const nextXml = xml.replace(URL_BLOCK_RX, (block) => {
      const loc = block.match(LOC_RX)?.[1];
      if (!loc || !dead.has(loc)) return block;
      return block.replace(XHTML_LINK_LINE_RX, '');
    });
    if (nextXml !== xml) out.set(file, nextXml);
  }
  return out;
}

/**
 * Apply the final dist-truth gate to every emitted sitemap family.
 *
 * Individual producers can run before a later page emitter overwrites a
 * route. Keeping this pass here makes the published sitemap reflect the
 * files that will actually be served from the completed dist/ tree.
 */
export async function reconcileFinalSitemapsWithDist(
  distDir: string,
  mirrorLocs: ReadonlyArray<string> = getFinalSitemapMirrorLocs(),
  options: { keepMissing?: boolean; ignoreShardOwnership?: boolean } = {},
): Promise<void> {
  // Family-level passes run earlier while a locale shard may legitimately be
  // missing a sibling locale's HTML. This function is the final producer
  // boundary: absent local pages are no longer a hand-off, so the default is
  // the strict dist-truth contract. A shard still preserves genuinely foreign
  // locs through dropOverwrittenLocs' ownership check.
  const finalOptions = {
    keepMissing: options.keepMissing ?? false,
    ignoreShardOwnership: options.ignoreShardOwnership,
  };
  // Tempi per famiglia (`[sitemap-alias-detail]`): sono la sola attribuzione
  // possibile dei ~9-11 minuti del plugin senza un secondo run profilato.
  const __detail = async <T>(step: string, run: () => Promise<T> | T): Promise<T> => {
    const startedAt = performance.now();
    try {
      return await run();
    } finally {
      console.log(`[sitemap-alias-detail] ${step} wall_s=${((performance.now() - startedAt) / 1000).toFixed(1)}`);
    }
  };
  const foreignDirectoryIndex = await __detail('foreign-candidates', async () => {
    const foreignCandidates = options.ignoreShardOwnership
      ? new Set<string>()
      : await collectForeignDirectoryCandidates(distDir);
    return createForeignDirectoryIndex(distDir, foreignCandidates);
  });
  await __detail('search-clusters', () => reconcileSitemapSearchClustersWithDist(distDir, {
    ...finalOptions,
    // A locale shard may contain a foreign-locale bridge emitted directly to
    // dist/. Inspect present pages, but keep genuinely missing foreign pages
    // until the assembled-dist pass can evaluate them all together.
    inspectForeignPresent: true,
    foreignDirectoryIndex,
  }));
  await __detail('jobs', () => reconcileSitemapJobsWithDist(distDir, mirrorLocs, {
    ...finalOptions,
    foreignDirectoryIndex,
  }));
  await __detail('fuel', () => reconcileSitemapFuelWithDist(distDir, finalOptions));
  await __detail('articles', () =>
    reconcileArticleSitemapsWithDist(distDir, { ...finalOptions, foreignDirectoryIndex }),
  );
  await __detail('remaining-static', () =>
    reconcileRemainingSitemapsWithDist(distDir, { ...finalOptions, foreignDirectoryIndex }),
  );
}

export function sitemapAliasPlugin(rootDir: string): Plugin {
  return withPhaseInstrument('sitemap-alias', buildSitemapAliasPlugin(rootDir));
}

function buildSitemapAliasPlugin(rootDir: string): Plugin {
  return {
    name: 'sitemap-alias',
    apply: 'build',
    // `enforce: 'post'` ensures this plugin is ordered after plugins without
    // an `enforce` flag. Combined with `closeBundle.order: 'post'`, this
    // guarantees the sitemap index is regenerated after every other plugin
    // has written its sub-sitemap.
    enforce: 'post',
    closeBundle: {
      order: 'post',
      sequential: true,
      async handler() {
        const fs = await import('node:fs');
        const distDir = path.resolve(rootDir, 'dist');

        // 0. Final dist-truth reconciliation for every sitemap family. This hook
        //    is deliberately the last sitemap hook in the post phase: the
        //    producers' first passes run before later page emitters, so only
        //    this position can catch a late noindex, non-self-canonical, or
        //    redirect/missing overwrite in either family.
        //    The explicit jobs barrier is required even though this hook is
        //    post/sequential: closeBundle scheduling can otherwise expose a
        //    stale foreign-locale shard before the jobs writer resolves.
        // FAST_BUILD omits the whole SEO plugin block, including the producer
        // that resolves staticPagesFlushed; waiting there would deadlock the
        // lightweight build. Full builds must wait for its sitemap backfill.
        const buildSignals: Promise<void>[] = process.env.FAST_BUILD
          ? []
          : [staticPagesFlushed, fuelDailyPagesFlushed];
        if (shouldAwaitJobsSeoPagesFlushed()) buildSignals.push(jobsSeoPagesFlushed);
        await Promise.all(buildSignals);
        if (!fs.existsSync(distDir)) return;

        await reconcileFinalSitemapsWithDist(distDir, getFinalSitemapMirrorLocs(), {
          keepMissing: false,
          ignoreShardOwnership: false,
        });

        // 1. Hreflang-reciprocity sanitizer (issue #3474). Runs BEFORE the
        //    legacy alias copy so sitemap_news.xml inherits sanitized
        //    content, and before index regeneration.
        let sitemapFiles: SitemapXmlFile[] = fs
          .readdirSync(distDir)
          .filter(
            (f) => SITEMAP_FILE_PATTERN.test(f) && !EXCLUDED_SITEMAP_FILES.has(f),
          )
          .map((file) => ({
            file,
            xml: fs.readFileSync(path.join(distDir, file), 'utf-8'),
          }));

        // 1-pre. Locale-variant backfill de-duplication (issue #5110).
        //    staticPagesPlugin writes sitemap-locale-variants-*.xml from its
        //    own emit bookkeeping, in a closeBundle that runs in parallel with
        //    every other SEO plugin's — it cannot know which URLs
        //    sitemap-salary-hub.xml or sitemap-jobs-*.xml will claim. This is
        //    the first point where all of them are on disk, so the backfill
        //    yields here: any URL another sitemap already lists is dropped
        //    from the cohort. Without it a double-listed URL whose two
        //    annotation sets disagree trips the cross-file collision guard
        //    below, which would then drop the annotations on BOTH copies.
        const deduped = pruneAlreadyListedLocaleVariants(sitemapFiles);
        if (deduped.size > 0) {
          for (const [file, xml] of deduped) {
            fs.writeFileSync(path.join(distDir, file), xml, 'utf-8');
          }
          sitemapFiles = sitemapFiles.map((f) =>
            deduped.has(f.file) ? { file: f.file, xml: deduped.get(f.file)! } : f,
          );
          console.log(
            `\x1b[36m[sitemap-alias]\x1b[0m Locale-variant backfill yielded already-listed URLs in ${deduped.size} shard(s): ${[...deduped.keys()].join(', ')}`,
          );
        }

        // 1-pre-b. A URL its own family lists leaves the seeded sitemap-pages.xml,
        //    so the two copies cannot disagree in the guard below.
        const yielded = pruneSeededPagesAlreadyListed(sitemapFiles);
        for (const [file, xml] of yielded) {
          fs.writeFileSync(path.join(distDir, file), xml, 'utf-8');
        }
        if (yielded.size > 0) {
          sitemapFiles = sitemapFiles.map((f) =>
            yielded.has(f.file) ? { file: f.file, xml: yielded.get(f.file)! } : f,
          );
        }

        const __tSanitize = performance.now();
        const sanitized = sanitizeSitemapHreflangReciprocity(sitemapFiles);
        console.log(`[sitemap-alias-detail] hreflang-sanitize wall_s=${((performance.now() - __tSanitize) / 1000).toFixed(1)} files=${sitemapFiles.length}`);
        for (const [file, xml] of sanitized) {
          fs.writeFileSync(path.join(distDir, file), xml, 'utf-8');
        }
        if (sanitized.size > 0) {
          console.log(
            `\x1b[36m[sitemap-alias]\x1b[0m Stripped one-sided hreflang groups from ${sanitized.size} sitemap(s): ${[...sanitized.keys()].join(', ')}`,
          );
        }

        // 1-post. Dates the undated listing pages can prove. Last rewrite of the
        //    urlsets: it needs the final <loc> set and the final HTML.
        const __tLastmod = performance.now();
        const dated = deriveSitemapLastmods(
          sitemapFiles.map((f) => (sanitized.has(f.file) ? { file: f.file, xml: sanitized.get(f.file)! } : f)),
          (loc) => {
            try {
              return fs.readFileSync(path.join(distDir, new URL(loc).pathname, 'index.html'), 'utf-8');
            } catch {
              return null;
            }
          },
        );
        for (const [file, xml] of dated) {
          fs.writeFileSync(path.join(distDir, file), xml, 'utf-8');
        }
        console.log(`[sitemap-alias-detail] derived-lastmod wall_s=${((performance.now() - __tLastmod) / 1000).toFixed(1)} files=${dated.size}`);

        // 2. Legacy alias: sitemap-news.xml → sitemap_news.xml
        //    Must run BEFORE discovery so the alias file exists when the
        //    discovery step runs (the alias is excluded from the index, but
        //    we still need it on disk for legacy consumers).
        const source = path.join(distDir, 'sitemap-news.xml');
        const target = path.join(distDir, 'sitemap_news.xml');
        if (fs.existsSync(source)) {
          fs.copyFileSync(source, target);
          console.log('\x1b[36m[sitemap-alias]\x1b[0m Created sitemap_news.xml alias');
        }

        // 3. The job shard writer still leaves its own `sitemap-index.xml`, a
        //    partial duplicate of the real index (96 of 159 children, SEO audit
        //    2026-10-31) that nothing declares. /sitemap.xml is the only index:
        //    the file stops being published and the edge redirects its URL.
        fs.rmSync(path.join(distDir, 'sitemap-index.xml'), { force: true });

        // 4. Auto-discover all sitemap-*.xml in dist/, add the corpus-published
        //    article sitemaps the Worker serves from R2, and regenerate the index
        const discovered = await discoverSitemapIndexEntries(distDir);
        const indexPath = path.join(distDir, 'sitemap.xml');
        const xml = buildSitemapIndexXml(discovered, BASE_URL);
        fs.writeFileSync(indexPath, xml, 'utf-8');

        const fileNames = discovered.map((s) => s.file).join(', ');
        console.log(
          `\x1b[36m[sitemap-alias]\x1b[0m Regenerated sitemap.xml with ${discovered.length} sub-sitemap(s): ${fileNames || '(none)'}`,
        );
      },
    },
  };
}
