#!/usr/bin/env node
/**
 * publish-edge-files.mjs — pushable-origin publish step (issue #4881 Fase 3).
 *
 * scripts/create-article.mjs already regenerates sitemap/RSS into `public/`
 * in the SAME commit as a fast-published article — the content is correct
 * the moment that commit lands. What is NOT fast is where those apex paths
 * are SERVED from: today they are pure Cloudflare passthrough to the
 * monolithic full-deploy origin, which can lag the fast-published commit
 * by hours (see infra/cloudflare-worker/locale-router.js's file-header
 * comment). This script closes that gap for the handful of paths registered
 * in EDGE_PUSHED_FILES: it PUTs the checked-out repo's current copy of each
 * one to R2 (via scripts/lib/upload-cdn-file.sh), then purges just those
 * exact URLs so the Worker's next request for them (servePushedEdgeFile in
 * locale-router.js) sees the fresh copy immediately instead of waiting out
 * EDGE_PUSHED_CACHE_TTL.
 *
 * Single source of truth: EDGE_PUSHED_FILES / CDN_BASE / EDGE_PUSHED_CACHE_TTL
 * are imported straight from locale-router.js (named exports, same pattern
 * already used by SECTION_ROUTES) rather than a second hardcoded copy of the
 * path/key table — adding a rollout path is then ONE object-literal entry
 * there (+ one wrangler.toml route), never two places that can drift apart.
 *
 * Local-file convention, two sources depending on the entry:
 *   - default (no `source` field): a registered pathname `/foo.xml` is
 *     expected to live at `public/foo.xml` in the checked-out repo — a plain
 *     static file regenerated and committed as-is (sitemap-blog-ch.xml).
 *   - `source: 'generated'`: NOT static — scripts/create-article.mjs never
 *     touches llms.txt, and public/llms.txt itself is a stale placeholder
 *     that must never be patched in place (see generate-llms-txt.mjs's own
 *     header on why — its date/count substitutions are only idempotent
 *     against the pristine seed). Before the main loop, runLlmsGenerator()
 *     below renders the current llms.txt family into a scratch dir via
 *     `npx -y tsx@4.23.15 scripts/generate-llms-txt.mjs` (needs tsx: the generator
 *     transitively imports build-plugins/sitemapAliasPlugin.ts), and
 *     'generated' entries resolve their local file from THAT scratch dir
 *     instead of public/ — same relative path (pathname minus the leading
 *     slash), since generateLlmsTxtFamily writes distDir/llms.txt,
 *     distDir/llms-full.txt, distDir/.well-known/llms.txt, mirroring the
 *     pathnames exactly. Fails open like everything else here: if the
 *     generator subprocess errors, the scratch dir simply won't have that
 *     file, and the existing existsSync check below skips it with the same
 *     ::warning:: as any other missing local file — no special-casing needed.
 *
 * Fail-open, matching every other step in the fast-publish pipeline: a
 * missing local file, missing R2 credentials, or a failed upload/purge is
 * logged (::warning::) and never exits non-zero for that reason alone — the
 * fast-published article stays live via the render/shard-push steps that ran
 * before this one regardless, and the next full deploy.yml run re-syncs
 * everything from scratch anyway. Exit 1 is reserved for a genuinely
 * unexpected top-level failure (so it's still visible in the Actions run
 * summary under `continue-on-error: true`), not for these expected skips.
 *
 * Usage:
 *   node scripts/publish-edge-files.mjs
 *   node scripts/publish-edge-files.mjs --only=/sitemap-news.xml[,/other.xml]
 *   node scripts/publish-edge-files.mjs --only=/sitemap-topics-svizzera.xml --from-dir=/tmp/fast-publish/dist
 *   node scripts/publish-edge-files.mjs --producer=build
 *
 * `--from-dir` resolves the named entries' local files from a RENDERED
 * directory instead of `public/`. It exists for the third kind of local-file
 * source on this table (not to be confused with the `producer` FIELD below,
 * which names who is responsible for freshness, not where the bytes come
 * from): a file that is neither committed static (`public/`) nor
 * re-derivable from a bare checkout ('generated'), but is an output of a
 * render that has already happened in this job and must not be recomputed.
 * `sitemap-topics-<section>.xml` is that: publish-article-fast.mjs writes it
 * from the exact page set it just pushed to the shards, and re-deriving it
 * here from a fresh corpus read would reintroduce the very drift the file
 * exists to eliminate — the published list has to be the rendered list, not
 * an equivalent one. Requires `--only`, because pointing the WHOLE table at a
 * dist dir would publish whatever that dir happens to contain under the other
 * registered names.
 *
 * `--only` restricts the run to the named registered pathnames. It exists for
 * callers that own exactly ONE of these files and must not touch the rest:
 * sync-articles-sitemaps.yml rewrites public/sitemap-news.xml on every
 * articles-published dispatch, but its checkout is not a build — pushing the
 * whole table from there would overwrite the llms.txt family with whatever a
 * non-build checkout happens to render. An unregistered pathname is a hard
 * error (exit 1), not a silent no-op: a typo in a workflow would otherwise
 * look exactly like a successful publish that pushed nothing.
 *
 * `--producer=<name>` is `--only`'s sibling for a caller that owns a whole
 * CLASS of entries rather than one exact path: it resolves to every entry in
 * EDGE_PUSHED_FILES (locale-router.js) whose `producer` field matches
 * `<name>`, straight from that table — never a second, hand-maintained path
 * list that could drift from it. deploy.yml uses `--producer=build` for
 * exactly this reason (issue #5458): a bare invocation used to re-publish the
 * WHOLE table from deploy.yml's own checkout, which can be 2h30m+ stale by
 * the time this step runs, clobbering entries that OTHER, faster automatic
 * publishers (the corpus repo's publish-api.yml, this repo's
 * sync-articles-sitemaps.yml / rerender-article-hubs.yml) keep current. An
 * unknown `--producer` value is a hard error for the same reason an unknown
 * `--only` pathname is: a typo must not look like a successful no-op run.
 * Mutually exclusive with `--only` — pick one selection mechanism per call.
 *
 * Requires the same R2_* env vars as scripts/lib/upload-cdn-file.sh, plus
 * CF_API_TOKEN + CF_ZONE_ID for the purge (all provisioned in CI by
 * `node scripts/load-rc-env.mjs`, already run earlier in this workflow for
 * the CDN image-upload step).
 */
import { realpathSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  EDGE_PUSHED_FILES,
  resolveEdgePushedFileEntry,
  CDN_BASE,
  EDGE_PUSHED_CACHE_TTL,
} from '../infra/cloudflare-worker/locale-router.js';
import { MAX_TARGETED_FILES } from './lib/cf-purge-limits.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const LIVE_ORIGIN = 'https://frontaliereticino.ch';
const GENERATED_SCRATCH_DIR = path.join(os.tmpdir(), 'publish-edge-files-llms');

/**
 * Runs upload-cdn-file.sh for one file and reports whether the PUT actually
 * happened. upload-cdn-file.sh's own documented "Failure posture" is: exit 0
 * for EVERY runtime failure mode (missing local file, missing R2 creds,
 * rclone install failure, upload failure) — only a bad-usage arg-count
 * mismatch is non-zero. Its own header says the reliable signal is grepping
 * stdout for "✅ uploaded", so that's what this checks rather than the exit
 * code (which would otherwise make every skip look like a success).
 */
export function uploadFile(localFile, cdnKey, cacheControl) {
  const result = spawnSync(
    'bash',
    [path.join(REPO_ROOT, 'scripts/lib/upload-cdn-file.sh'), localFile, cdnKey, cacheControl],
    { encoding: 'utf8' },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  process.stdout.write(output);
  return output.includes('✅ uploaded');
}

/**
 * Renders the llms.txt family into GENERATED_SCRATCH_DIR so 'generated'-source
 * EDGE_PUSHED_FILES entries have a fresh local file to PUT (see the header
 * comment's "Local-file convention"). Fail-open: any subprocess error is
 * logged (::warning::) and swallowed — the scratch dir then simply lacks the
 * rendered files, which the main loop's existing existsSync check already
 * treats as "nothing to publish this run" for each affected entry, same as a
 * missing public/ file today.
 */
function runLlmsGenerator() {
  const result = spawnSync(
    'npx',
    ['-y', 'tsx@4.23.15', path.join(REPO_ROOT, 'scripts/generate-llms-txt.mjs'), '--root', REPO_ROOT, '--out', GENERATED_SCRATCH_DIR],
    { encoding: 'utf8' },
  );
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.status !== 0) {
    console.warn(
      '::warning::[publish-edge-files] scripts/generate-llms-txt.mjs failed — generated EDGE_PUSHED_FILES entries will be skipped this run (edge just keeps serving the previous R2 copy or falls open to origin).',
    );
  }
}

/**
 * Resolves the `--only=` / `--producer=` filter into the subset of
 * EDGE_PUSHED_FILES this run publishes. No flag → the whole table (the
 * historical behaviour) — kept for callers that genuinely own everything.
 *
 * Unregistered pathname / unknown producer → throw. A typo in either has no
 * observable difference from a correct run that published nothing (every
 * skip in this script is a ::warning:: and exit 0), so the one place it CAN
 * be caught deterministically is here, before any work happens.
 */
export function selectedEntries(argv = process.argv) {
  const flag = argv.find((a) => a.startsWith('--only='));
  const producerFlag = argv.find((a) => a.startsWith('--producer='));

  if (flag && producerFlag) {
    throw new Error('--only and --producer are mutually exclusive — pick one selection mechanism per call');
  }

  if (producerFlag) {
    const producer = producerFlag.slice('--producer='.length);
    const matches = Object.entries(EDGE_PUSHED_FILES).filter(([, entry]) => entry.producer === producer);
    if (matches.length === 0) {
      const known = [...new Set(Object.values(EDGE_PUSHED_FILES).map((entry) => entry.producer))].join(', ');
      throw new Error(
        `--producer=${producer} matched no entries in EDGE_PUSHED_FILES (infra/cloudflare-worker/locale-router.js). ` +
          `Known producers: ${known}`,
      );
    }
    if (producer !== 'jobs-fast') return matches;
    const fromDirFlag = argv.find((a) => a.startsWith('--from-dir='));
    if (!fromDirFlag) return matches;
    const fromDir = path.resolve(fromDirFlag.slice('--from-dir='.length));
    if (!existsSync(fromDir) || !realpathSync(fromDir)) return matches;
    const dynamic = readdirSync(fromDir)
      .filter((filename) => /^sitemap-jobs-[a-z0-9-]+-(?:en|de|fr)-\d{3}\.xml$/u.test(filename))
      .map((filename) => [`/${filename}`, resolveEdgePushedFileEntry(`/${filename}`)])
      .filter(([, entry]) => entry?.producer === 'jobs-fast');
    const byPath = new Map([...matches, ...dynamic]);
    return [...byPath.entries()].sort(([a], [b]) => a.localeCompare(b));
  }

  if (!flag) {
    if (argv.some((a) => a.startsWith('--from-dir='))) {
      throw new Error('--from-dir requires --only (see the header: it must not be applied to the whole table)');
    }
    return Object.entries(EDGE_PUSHED_FILES);
  }

  const wanted = flag
    .slice('--only='.length)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (wanted.length === 0) {
    throw new Error('--only was passed with no pathnames');
  }

  const resolved = wanted.map((pathname) => [pathname, resolveEdgePushedFileEntry(pathname)]);
  const unknown = resolved.filter(([, entry]) => !entry).map(([pathname]) => pathname);
  if (unknown.length > 0) {
    throw new Error(
      `--only names ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not registered in ` +
        `EDGE_PUSHED_FILES (infra/cloudflare-worker/locale-router.js). Registered: ${Object.keys(EDGE_PUSHED_FILES).join(', ')}`,
    );
  }

  return resolved;
}

function main(argv = process.argv) {
  const strict = argv.includes('--strict');
  const purgeUrls = [];
  const entries = selectedEntries(argv);
  const fromDirFlag = argv.find((a) => a.startsWith('--from-dir='));
  const fromDir = fromDirFlag ? path.resolve(fromDirFlag.slice('--from-dir='.length)) : null;

  // A --from-dir run publishes already-rendered bytes; nothing to generate.
  if (!fromDir && entries.some(([, entry]) => entry.source === 'generated')) {
    runLlmsGenerator();
  }

  for (const [pathname, entry] of entries) {
    const localFile = fromDir
      ? path.join(fromDir, pathname.slice(1))
      : entry.source === 'generated'
        ? path.join(GENERATED_SCRATCH_DIR, pathname.slice(1))
        : path.join(REPO_ROOT, 'public', pathname);
    if (!existsSync(localFile)) {
      if (strict) throw new Error(`strict publish source is missing for ${pathname}`);
      console.warn(
        `::warning::[publish-edge-files] no local file at ${localFile} for registered path ${pathname} — skipping (edge just keeps serving the previous R2 copy or falls open to origin)`,
      );
      continue;
    }

    const cacheControl = `public, max-age=${EDGE_PUSHED_CACHE_TTL}`;
    const uploaded = uploadFile(localFile, entry.cdnKey, cacheControl);
    if (!uploaded) {
      if (strict) throw new Error(`strict publish PUT failed for ${pathname}`);
      console.warn(
        `::warning::[publish-edge-files] upload-cdn-file.sh did not report a successful PUT for ${entry.cdnKey} — not purging (nothing changed at that key; see upload-cdn-file.sh's own warning above for the reason)`,
      );
      continue;
    }

    purgeUrls.push(`${LIVE_ORIGIN}${pathname}`);
    purgeUrls.push(new URL(entry.cdnKey, CDN_BASE).toString());
  }

  if (purgeUrls.length === 0) {
    console.log('[publish-edge-files] nothing published this run — nothing to purge');
    return;
  }

  purgeUrlsInChunks(purgeUrls, { strict });
}

/**
 * Purges `urls` with one cf-purge-cache.mjs call per block of at most
 * MAX_TARGETED_FILES (Cloudflare's free-plan cap: over it the whole call is
 * refused, which left every cdn copy stale until its TTL). A failed block
 * throws in strict mode; otherwise it warns, names the block and the loop
 * carries on with the rest. Returns { total, ok, failed } block counts.
 */
export function purgeUrlsInChunks(urls, { strict = false, run = defaultPurgeRun, log = console } = {}) {
  const blocks = [];
  for (let i = 0; i < urls.length; i += MAX_TARGETED_FILES) {
    blocks.push(urls.slice(i, i + MAX_TARGETED_FILES));
  }
  log.log(
    `[publish-edge-files] purging ${urls.length} URL(s) in ${blocks.length} block(s) of at most ${MAX_TARGETED_FILES}: ${urls.join(', ')}`,
  );
  let ok = 0;
  const failed = [];
  blocks.forEach((block, index) => {
    const label = `${index + 1}/${blocks.length}`;
    if (run(block) === 0) {
      ok += 1;
      return;
    }
    if (strict) throw new Error(`strict publish cache purge failed (block ${label}, ${block.length} URL(s))`);
    failed.push(label);
    // cf-purge-cache.mjs already emits its own ::warning:: with the real
    // staleness window on this path; this one only says which block failed.
    log.warn(
      `::warning::[publish-edge-files] purge block ${label} (${block.length} URL(s), first ${block[0]}) failed — see cf-purge-cache.mjs warning above; continuing with the other blocks.`,
    );
  });
  log.log(`[publish-edge-files] purge: ${ok}/${blocks.length} block(s) succeeded${failed.length ? `, failed: ${failed.join(', ')}` : ''}`);
  return { total: blocks.length, ok, failed: failed.length };
}

function defaultPurgeRun(block) {
  return spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, 'scripts/cf-purge-cache.mjs'), `--files=${block.join(',')}`],
    { stdio: 'inherit' },
  ).status;
}

// Run as standalone only if invoked directly (repo idiom — see
// scripts/audit-footer-root-presence.mjs). Guards against a plain `import`
// of this module executing its whole side-effecting run.
const invokedDirectly = (() => {
  // Entrypoint canonico, non suffisso del path (#7292): `endsWith` diceva true
  // per QUALUNQUE entrypoint il cui `argv[1]` finisse con questo nome di file;
  // `realpathSync` copre l'invocazione via symlink, dove `argv[1]` e' il link.
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (invokedDirectly) {
  try {
    main(process.argv);
  } catch (err) {
    console.error(`::error::[publish-edge-files] unexpected failure: ${err.message}`);
    process.exit(1);
  }
}
