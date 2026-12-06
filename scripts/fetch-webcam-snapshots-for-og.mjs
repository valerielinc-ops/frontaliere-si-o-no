import { realpathSync } from 'node:fs';
/**
 * fetch-webcam-snapshots-for-og.mjs — F8 Open-Graph image refresh
 *
 * WHY?
 * ────
 * Each border-wait landing page (`/traffico-dogane/{crossing}/oggi/`) embeds a
 * live PolCa / ASTRA webcam GIF. When users share the URL on WhatsApp, Telegram
 * or Facebook, the preview currently shows the generic site OG image
 * (`/og-image.png`). The goal of this script is to capture the FIRST webcam
 * frame at build-time and save it as a 1200×675 JPEG to
 * `dist/og/border-wait/{crossing-slug}.jpg`, so the border-wait plugin can use
 * it as a per-page `og:image`. Sharing a page now previews the REAL traffic
 * state at the crossing → viral social shares + higher CTR.
 *
 * Safety / ToS
 * ────────────
 * - Identifies itself with `User-Agent: FrontaliereTicino-OGBot` and a 10s
 *   timeout so the script never blocks a production build beyond that.
 * - Resizes to 1200×675, the standard 16:9 social-share size. The source
 *   webcam frame remains the same; the larger canvas prevents social crawlers
 *   from classifying the preview as undersized.
 * - JPEG quality 80 keeps the output ≤200 KB per file.
 * - Stores provenance in `{slug}.jpg.meta.json` with source URL + fetched
 *   timestamp so we can attribute correctly.
 * - On any error (403, 404, timeout, invalid bytes) we SKIP that crossing and
 *   the page falls back to the site default OG image. Build is never blocked.
 *
 * Usage:
 *   node scripts/fetch-webcam-snapshots-for-og.mjs              # dist/og/border-wait/
 *   node scripts/fetch-webcam-snapshots-for-og.mjs --out-dir=X  # custom dir
 *   node scripts/fetch-webcam-snapshots-for-og.mjs --out-dir=X --manifest-out=Y
 *
 * Exit code: always 0 unless a hard filesystem error (mkdir) fails.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { buildCookieHeader, updateCookieJar } from './lib/tiChCookieJar.mjs';
import { slugifyCrossingName as slugifyName } from '../services/borderCrossingSlug.ts';

// ── Config ────────────────────────────────────────────────────
const DEFAULT_OUT_SUBDIR = path.join('og', 'border-wait');
const USER_AGENT = 'FrontaliereTicino-OGBot';
// 30s instead of the original 10s: from CI's Azure pool, www4.ti.ch's F5
// BIG-IP responds slowly even on the cookie-jar-warmed fast path. Run
// 25312420503 saw 4 of 5 crossings hit "This operation was aborted" at
// 10s; bumping to 30s keeps the worst-case post-build window bounded
// (5 crossings × 30s = 150s upper bound, all skipped) while letting the
// usual 1-3s warm responses succeed reliably.
const FETCH_TIMEOUT_MS = 30_000;
const TARGET_WIDTH = 1200;
const TARGET_HEIGHT = 675;
const JPEG_QUALITY = 80;
const MAX_BYTES = 200 * 1024; // 200 KB per file
const MAX_CONCURRENT_ORIGINS = 4;
const REPLAY_MANIFEST_FILENAME = 'manifest.json';

// F5 BIG-IP ASM on www4.ti.ch sets session cookies (dtCookie, BIGipServer*,
// TS*) on the first response. Subsequent requests from a CI Azure datacenter
// IP without those cookies get 403 — that's why crossings beyond the first
// one ('chiasso-strada', 'gaggiolo', etc.) fail with the generic "fetch
// failed" while the very first crossing succeeds. The shared cookie jar
// (scripts/lib/tiChCookieJar.mjs) re-uses cookies across feeds, exactly as
// `analyze-webcam-frame.mjs` does for the runtime traffic-monitor fetcher
// (commit d8d71dbd1e).

/**
 * Fetch a URL with a User-Agent header and a timeout. Returns a Buffer or
 * throws. Uses Node 20+ global fetch (no node-fetch dependency).
 *
 * @param {string} url
 * @param {number} [timeoutMs]
 * @returns {Promise<Buffer>}
 */
export async function fetchImageBytes(url, timeoutMs = FETCH_TIMEOUT_MS, fetchFn = globalThis.fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const cookieHeader = buildCookieHeader();
    const res = await fetchFn(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': USER_AGENT,
        // Referer + Accept improve compatibility with F5 BIG-IP ASM rules
        // that some Canton Ticino services apply to direct image hits.
        'Referer': 'https://www4.ti.ch/',
        'Accept': 'image/gif,image/*,*/*',
        ...(cookieHeader ? { 'Cookie': cookieHeader } : {}),
      },
      redirect: 'follow',
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    // Persist cookies set by THIS response so the next image in the loop
    // re-uses them — bypassing the 403-on-no-cookies path.
    updateCookieJar(res);
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  } finally {
    clearTimeout(timer);
  }
}

// libvips rifiuta un JPEG con byte spuri prima di un marker (camedo: «608
// extraneous bytes before marker 0xfe»); `failOn: 'none'` lo tollera. Piu' stretto
// del ritaglio manuale: non tocca i byte e la decodifica resta in libvips. Un buffer
// che non e' un'immagine continua a lanciare («unsupported image format»), quindi
// il chiamante lo salta come prima: nessuna immagine grigia o vuota.
const SHARP_INPUT_OPTIONS = { animated: false, failOn: 'none' };

/**
 * Resize a raw image buffer to 1200×675 JPEG at quality 80.
 *
 * @param {Buffer} buf
 * @returns {Promise<Buffer>}
 */
export async function resizeToOgJpeg(buf) {
  let quality = JPEG_QUALITY;
  let out = await sharp(buf, SHARP_INPUT_OPTIONS)
    .resize(TARGET_WIDTH, TARGET_HEIGHT, { fit: 'cover', position: 'centre' })
    .jpeg({ quality, progressive: true })
    .toBuffer();
  // Belt-and-suspenders: if the output still exceeds 200 KB (shouldn't at 1200×675
  // Q80, but webcam frames with heavy noise can balloon), step quality down.
  while (out.byteLength > MAX_BYTES && quality > 50) {
    quality -= 10;
    out = await sharp(buf, SHARP_INPUT_OPTIONS)
      .resize(TARGET_WIDTH, TARGET_HEIGHT, { fit: 'cover', position: 'centre' })
      .jpeg({ quality, progressive: true })
      .toBuffer();
  }
  return out;
}

/**
 * Parse CLI args of the form `--key=value`.
 */
function parseArgs(argv) {
  const out = {};
  for (const arg of argv.slice(2)) {
    const m = arg.match(/^--([^=]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
    else if (arg.startsWith('--')) out[arg.slice(2)] = true;
  }
  return out;
}

/**
 * Core orchestration: iterates the borderCrossings registry and snapshots the
 * first webcam of each crossing that has an explicitly embeddable feed.
 * Link-only sources are deliberately excluded so a public image URL is never
 * fetched or copied locally without a provider permission to embed it.
 *
 * @param {Object} opts
 * @param {Array}  opts.crossings    registry array (borderCrossings)
 * @param {string} opts.outDir       output directory, absolute
 * @param {typeof globalThis.fetch} [opts.fetchFn]  injected for tests
 * @param {(msg: string) => void}    [opts.log]
 * @returns {Promise<{ snapshotted: number, skipped: number, total: number, results: Array }>}
 */
/**
 * Bench-only replay (deploy-matrix-experiment.yml `compare_variants`): copy the
 * snapshots a previous run of this script wrote into `replayDir` instead of
 * fetching the live webcams. The bench builds its variants hours apart and
 * compares their dist byte for byte; a live frame is different by construction
 * (bench run 40105860066: og/border-wait/*.jpg + .meta.json were the only
 * non-article differences with the clock frozen). Production never sets
 * OG_WEBCAM_REPLAY_DIR, so it keeps fetching.
 */
async function replayWebcamSnapshots({ crossings, outDir, replayDir, logger }) {
  const seen = new Set();
  let snapshotted = 0;
  let skipped = 0;
  const results = [];
  const manifestPath = path.join(replayDir, REPLAY_MANIFEST_FILENAME);
  let manifestEntries = null;
  try {
    const parsed = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.entries)) {
      throw new Error(`Unsupported webcam replay manifest: ${manifestPath}`);
    }
    manifestEntries = new Map();
    for (const entry of parsed.entries) {
      if (
        typeof entry?.slug !== 'string' ||
        !entry.slug ||
        !['captured', 'skipped'].includes(entry.status) ||
        manifestEntries.has(entry.slug)
      ) {
        throw new Error(`Invalid webcam replay manifest entry: ${manifestPath}`);
      }
      manifestEntries.set(entry.slug, entry.status);
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const withWebcams = crossings.filter((c) =>
    Array.isArray(c.webcams) && c.webcams.some((webcam) => webcam?.embedAllowed !== false),
  );
  for (const c of withWebcams) {
    const slug = slugifyName(c.name);
    if (seen.has(slug)) continue;
    seen.add(slug);
    const replayStatus = manifestEntries?.get(slug);
    if (manifestEntries && !replayStatus) {
      throw new Error(`Replay manifest missing crossing ${slug} in ${manifestPath}`);
    }
    if (replayStatus === 'skipped') {
      skipped++;
      results.push({ slug, ok: false, skipped: true });
      continue;
    }
    const src = path.join(replayDir, `${slug}.jpg`);
    try {
      await fs.copyFile(src, path.join(outDir, `${slug}.jpg`));
      await fs.copyFile(`${src}.meta.json`, path.join(outDir, `${slug}.jpg.meta.json`));
      snapshotted++;
      results.push({ slug, ok: true });
    } catch (err) {
      // Replay inputs are captured once for every matrix leg. Only a missing
      // source marked `captured` is artifact corruption; intentional fetch
      // skips are recorded in the manifest and reproduce the production fallback.
      await fs.rm(path.join(outDir, `${slug}.jpg`), { force: true });
      await fs.rm(path.join(outDir, `${slug}.jpg.meta.json`), { force: true });
      throw new Error(
        `Replay input incomplete for ${slug} in ${replayDir}: ${err?.code ?? String(err)}`,
        { cause: err },
      );
    }
  }
  logger(
    `\x1b[36m[og-webcam]\x1b[0m replayed ${snapshotted} of ${withWebcams.length} crossings from ${replayDir} (${skipped} skipped).`,
  );
  return { snapshotted, skipped, total: withWebcams.length, results };
}

/**
 * Persist which optional live captures were available so a benchmark replay
 * can reproduce intentional production fallbacks without treating them as a
 * corrupted artifact. Missing files for entries marked `captured` still fail
 * closed during replay.
 *
 * @param {string} manifestPath
 * @param {Array<{slug: string, ok: boolean}>} results
 */
export async function writeWebcamReplayManifest(manifestPath, results) {
  const seen = new Set();
  const entries = results.map(({ slug, ok }) => {
    if (typeof slug !== 'string' || !slug || typeof ok !== 'boolean' || seen.has(slug)) {
      throw new Error(`Invalid or duplicate webcam replay result slug: ${slug}`);
    }
    seen.add(slug);
    return { slug, status: ok ? 'captured' : 'skipped' };
  });
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(
    manifestPath,
    JSON.stringify({ schemaVersion: 1, entries }, null, 2) + '\n',
  );
}

export async function snapshotWebcamsForOg({
  crossings,
  outDir,
  fetchFn = undefined,
  log = undefined,
  replayDir = undefined,
}) {
  const logger = log ?? ((m) => console.log(m));
  const fn = fetchFn ?? globalThis.fetch;
  await fs.mkdir(outDir, { recursive: true });
  const replayFrom = replayDir ?? (fetchFn ? '' : process.env.OG_WEBCAM_REPLAY_DIR || '');
  if (replayFrom) return replayWebcamSnapshots({ crossings, outDir, replayDir: replayFrom, logger });

  const withWebcams = crossings.filter((c) =>
    Array.isArray(c.webcams) && c.webcams.some((webcam) => webcam?.embedAllowed !== false),
  );
  const resultsByOrder = [];
  let snapshotted = 0;
  let skipped = 0;

  // Deduplicate by slug: the registry can theoretically have duplicates (same
  // underlying Firestore doc id). We only need one snapshot per slug.
  const seen = new Set();
  const groupsByOrigin = new Map();
  for (const c of withWebcams) {
    const slug = slugifyName(c.name);
    if (seen.has(slug)) continue;
    seen.add(slug);

    const webcam = c.webcams.find((candidate) => candidate?.embedAllowed !== false);
    const imageUrl = webcam?.imageUrl;
    if (!imageUrl) {
      skipped++;
      continue;
    }

    let origin;
    try {
      origin = new URL(imageUrl).origin;
    } catch {
      // Preserve the old per-image error handling for malformed source URLs.
      origin = `invalid-url-${resultsByOrder.length}`;
    }
    const task = { slug, webcam, imageUrl, resultOrder: resultsByOrder.length };
    resultsByOrder.push(undefined);
    const group = groupsByOrigin.get(origin) ?? [];
    group.push(task);
    groupsByOrigin.set(origin, group);
  }

  const snapshotStartedAt = Date.now();
  const groups = [...groupsByOrigin.values()];
  const processTask = async ({ slug, webcam, imageUrl, resultOrder }) => {
    try {
      const buf = await fetchImageBytes(imageUrl, FETCH_TIMEOUT_MS, fn);
      const jpeg = await resizeToOgJpeg(buf);
      const outPath = path.join(outDir, `${slug}.jpg`);
      await fs.writeFile(outPath, jpeg);
      const meta = {
        slug,
        sourceUrl: imageUrl,
        sourceName: webcam.sourceName ?? '',
        sourceLabel: webcam.label ?? '',
        fetchedAt: new Date().toISOString(),
        width: TARGET_WIDTH,
        height: TARGET_HEIGHT,
        bytes: jpeg.byteLength,
        userAgent: USER_AGENT,
      };
      await fs.writeFile(`${outPath}.meta.json`, JSON.stringify(meta, null, 2) + '\n');
      snapshotted++;
      resultsByOrder[resultOrder] = { slug, ok: true, bytes: jpeg.byteLength };
    } catch (err) {
      skipped++;
      resultsByOrder[resultOrder] = { slug, ok: false, error: err?.message ?? String(err) };
      logger(`\x1b[33m[og-webcam]\x1b[0m ${slug} skipped: ${err?.message ?? err}`);
    }
  };

  // Session cookies are shared by the host. Keep requests to one origin
  // sequential, while fetching independent origins in bounded parallel batches.
  for (let offset = 0; offset < groups.length; offset += MAX_CONCURRENT_ORIGINS) {
    const batch = groups.slice(offset, offset + MAX_CONCURRENT_ORIGINS);
    await Promise.all(batch.map(async (group) => {
      for (const task of group) await processTask(task);
    }));
  }

  logger(
    `\x1b[36m[og-webcam]\x1b[0m snapshotted ${snapshotted} of ${withWebcams.length} crossings (${skipped} skipped) in ${((Date.now() - snapshotStartedAt) / 1000).toFixed(1)}s.`,
  );

  return { snapshotted, skipped, total: withWebcams.length, results: resultsByOrder };
}

// ── CLI entry ─────────────────────────────────────────────────

async function loadRegistryForCli() {
  // Import the TS registry via tsx / ts-node at runtime would be heavy; at CLI
  // time we load from the compiled dist or a JSON snapshot. The script is
  // primarily invoked PROGRAMMATICALLY from borderWaitPagesPlugin.ts which
  // imports the TS registry directly. CLI is for local debugging only.
  try {
    // tsx is available in devDependencies — allow direct TS import when running
    // via `npx tsx scripts/fetch-webcam-snapshots-for-og.mjs`.
    const mod = await import('../data/borderCrossings.ts');
    return mod.borderCrossings;
  } catch {
    throw new Error(
      'CLI invocation requires `npx tsx scripts/fetch-webcam-snapshots-for-og.mjs`. ' +
        'For build-time integration, import {snapshotWebcamsForOg} programmatically.',
    );
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const distDir = path.resolve(args['dist-dir'] ?? 'dist');
  const outDir = args['out-dir']
    ? path.resolve(args['out-dir'])
    : path.join(distDir, DEFAULT_OUT_SUBDIR);

  const crossings = await loadRegistryForCli();
  const result = await snapshotWebcamsForOg({
    crossings,
    outDir,
  });
  if (args['manifest-out']) {
    await writeWebcamReplayManifest(path.resolve(args['manifest-out']), result.results);
  }
  const { snapshotted, skipped, total } = result;

  console.log(
    `\x1b[32m[og-webcam]\x1b[0m done — ${snapshotted}/${total} written to ${outDir} (${skipped} skipped).`,
  );
}

// Only run main() when invoked as a script, not when imported.
const invokedDirectly =
  (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();
if (invokedDirectly) {
  main().catch((err) => {
    console.error('\x1b[31m[og-webcam]\x1b[0m fatal:', err);
    process.exit(1);
  });
}

// Export for tests + plugin integration.
export { slugifyName, DEFAULT_OUT_SUBDIR, TARGET_WIDTH, TARGET_HEIGHT };
