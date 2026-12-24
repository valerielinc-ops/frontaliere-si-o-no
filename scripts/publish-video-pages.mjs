#!/usr/bin/env node
/**
 * publish-video-pages.mjs — publishes the /video/ section without a site build.
 *
 *   node --import tsx scripts/publish-video-pages.mjs [--dry-run] [--out=<dir>]
 *
 * Always with the `tsx` loader: the page template is build-plugins/videoPageShell.ts.
 *
 * Remote Config `VIDEO_PAGES_MODE` (off | dry | live, default off) is the switch:
 *   off   exits at once (with --dry-run it renders, like `dry`).
 *   dry   renders pages, sitemap and library into --out. Nothing is uploaded, data/ is not written.
 *   live  copies each new MP4 and cover to R2 `videos/web/<slug>-<hash>.*`, PUTs the changed pages under
 *         `edge/video/**` and the video sitemap (the apex Worker serves both), purges exactly those URLs
 *         and records the result in data/video-library.json.
 *
 * Idempotent: media is copied when its sha256 changes, a page is PUT when its bytes change. A failed
 * upload leaves the library as it was for that video, so the next run retries it; the run exits 1.
 *
 * `off` stops publishing; it does not remove pages that are already live.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CDN_BASE, VIDEO_SECTION_PREFIX, videoSectionCdnKey } from '../infra/cloudflare-worker/locale-router.js';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { purgeUrlsInChunks, uploadFile } from './publish-edge-files.mjs';
import {
  LIBRARY_SCHEMA_VERSION,
  MANIFEST_NAME_RE,
  MEDIA_ORIGIN,
  SITE_ORIGIN,
  VIDEO_USER_AGENT,
  mergeLibrary,
  sortOldestFirst,
  sourceIsLive,
  videoMediaKey,
  videoSitemapXml,
} from './lib/video-library.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIBRARY_FILE = path.join('data', 'video-library.json');
const MANIFEST_DIR = path.join('data', 'social-explainer');
const SITEMAP_PATH = '/sitemap-video.xml';
const PAGE_CACHE_CONTROL = 'public, max-age=300';
// Stable keys, so not `immutable`: a newer video of the same source overwrites them (and purges them).
const MEDIA_CACHE_CONTROL = 'public, max-age=604800';
const RELATED_VIDEOS = 4;

export const VIDEO_PAGES_MODES = Object.freeze(['off', 'dry', 'live']);

/** @returns {'off'|'dry'|'live'} */
export function resolveVideoPagesMode(env = process.env) {
  const raw = String(env?.VIDEO_PAGES_MODE ?? '').trim().toLowerCase();
  return VIDEO_PAGES_MODES.includes(raw) ? /** @type {any} */ (raw) : 'off';
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const cdnUrl = (key) => `${MEDIA_ORIGIN}/${key.replace(/^\//, '')}`;

export function readLibrary(file) {
  if (!existsSync(file)) return { schemaVersion: LIBRARY_SCHEMA_VERSION, videos: [] };
  // A library that cannot be read must stop the run: starting from an empty one would change published slugs.
  const library = JSON.parse(readFileSync(file, 'utf8'));
  if (library?.schemaVersion !== LIBRARY_SCHEMA_VERSION || !Array.isArray(library.videos)) {
    throw new Error(`${file}: schema non riconosciuto`);
  }
  return library;
}

export function readManifests(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => MANIFEST_NAME_RE.test(name)).sort()
    .map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')));
}

async function loadTemplate() {
  // A per-run build id would change every page on every run, and tell the SPA it comes from another build.
  process.env.STATIC_BUILD_ID_META = 'off';
  return import('../build-plugins/videoPageShell.ts');
}

async function fetchBytes(url, fetchImpl) {
  const response = await fetchImpl(url, { headers: { 'User-Agent': VIDEO_USER_AGENT }, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** The first source that answers with the expected bytes, or null. */
async function firstMatching(urls, accept, fetchImpl) {
  for (const url of urls) {
    try {
      const bytes = await fetchBytes(url, fetchImpl);
      if (accept(bytes)) return bytes;
    } catch {
      // next source
    }
  }
  return null;
}

async function copyMedia(video, { put, fetchImpl }) {
  const mp4 = await firstMatching(video.sources.video, (bytes) => sha256(bytes) === video.sha256, fetchImpl);
  const cover = await firstMatching(video.sources.poster, (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8, fetchImpl);
  if (!mp4 || !cover) return false;
  return put(mp4, videoMediaKey(video.slug, video.sha256, 'mp4'), MEDIA_CACHE_CONTROL)
    && put(cover, videoMediaKey(video.slug, video.sha256, 'jpg'), MEDIA_CACHE_CONTROL);
}

function defaultPublishSitemap(dir) {
  return spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts/publish-edge-files.mjs'), `--only=${SITEMAP_PATH}`, `--from-dir=${dir}`, '--strict'],
    { stdio: 'inherit' },
  ).status === 0;
}

/**
 * @returns {Promise<{ videos: object[], skipped: object[], failures: string[], uploaded: string[] }>}
 */
export async function publishVideoPages({
  mode,
  root = ROOT,
  outDir,
  log = console.log,
  checkSource = sourceIsLive,
  fetchImpl = fetch,
  upload = uploadFile,
  purge = purgeUrlsInChunks,
  publishSitemap = defaultPublishSitemap,
}) {
  const { renderVideoWatchPage, renderVideoIndexPage, videoPagePath } = await loadTemplate();
  const libraryFile = path.join(root, LIBRARY_FILE);
  const library = readLibrary(libraryFile);
  const { videos: merged, skipped } = await mergeLibrary(library, readManifests(path.join(root, MANIFEST_DIR)), { checkSource });
  for (const { id, reason } of skipped) log(`  saltato ${id} — ${reason}`);

  const failures = [];
  const uploaded = [];
  if (!merged.length) {
    log('[video-pages] nessun video pubblicabile');
    return { videos: [], skipped, failures, uploaded };
  }
  mkdirSync(outDir, { recursive: true });
  const write = (relative, data) => {
    const file = path.join(outDir, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
    return file;
  };
  const save = (file, videos, hashes) => writeFileSync(
    file,
    `${JSON.stringify({ schemaVersion: LIBRARY_SCHEMA_VERSION, ...hashes, videos }, null, 2)}\n`,
  );
  const renderPage = (video, older) => renderVideoWatchPage(video, {
    related: older.slice(-RELATED_VIDEOS).reverse(),
    distDir: outDir,
  });
  const renderIndex = (videos) => renderVideoIndexPage([...videos].reverse(), { distDir: outDir });
  const hashes = { indexSha256: library.indexSha256, sitemapSha256: library.sitemapSha256 };

  if (mode !== 'live') {
    merged.forEach((video, index) => write(`${videoPagePath(video.slug).slice(1)}index.html`, renderPage(video, merged.slice(0, index))));
    write('video/index.html', renderIndex(merged));
    write('sitemap-video.xml', videoSitemapXml([...merged].reverse(), videoPagePath));
    save(path.join(outDir, 'video-library.json'), merged, {});
    log(`[video-pages] prova: ${merged.length} pagine in ${outDir}, niente caricato`);
    return { videos: merged, skipped, failures, uploaded };
  }

  const purgeUrls = [];
  const put = (data, key, cacheControl) => {
    const file = write(path.join('upload', key.replace(/^\//, '')), data);
    const ok = upload(file, key.replace(/^\//, ''), cacheControl);
    if (ok) {
      uploaded.push(key.replace(/^\//, ''));
      purgeUrls.push(cdnUrl(key));
    }
    return ok;
  };
  const putPage = (html, pagePath) => {
    const ok = put(html, videoSectionCdnKey(pagePath), PAGE_CACHE_CONTROL);
    if (ok) purgeUrls.push(`${SITE_ORIGIN}${pagePath}`);
    return ok;
  };

  const previousBySource = new Map(library.videos.map((video) => [video.sourceUrl, video]));
  const published = [];
  for (const candidate of merged) {
    const previous = previousBySource.get(candidate.sourceUrl);
    const video = { ...candidate };
    const fail = (what) => {
      failures.push(`${video.slug}: ${what}`);
      // Keep what is already live; a video that never made it stays out of index and sitemap.
      if (previous) published.push(previous);
    };
    if (video.mediaSha256 !== video.sha256) {
      if (!(await copyMedia(video, { put, fetchImpl }))) {
        fail('copia di video e copertina non riuscita');
        continue;
      }
      video.mediaSha256 = video.sha256;
    }
    const html = renderPage(video, published);
    if (sha256(html) !== video.pageSha256) {
      if (!putPage(html, videoPagePath(video.slug))) {
        fail('pagina non caricata');
        continue;
      }
      video.pageSha256 = sha256(html);
    }
    published.push(video);
  }
  const videos = sortOldestFirst(published);

  if (videos.length) {
    const index = renderIndex(videos);
    if (sha256(index) !== hashes.indexSha256) {
      if (putPage(index, `${VIDEO_SECTION_PREFIX}/`)) hashes.indexSha256 = sha256(index);
      else failures.push('indice /video/ non caricato');
    }
    const sitemap = videoSitemapXml([...videos].reverse(), videoPagePath);
    if (sha256(sitemap) !== hashes.sitemapSha256) {
      // publish-edge-files.mjs owns this upload and its purge, like every other edge-pushed sitemap.
      write(SITEMAP_PATH.slice(1), sitemap);
      if (publishSitemap(outDir)) hashes.sitemapSha256 = sha256(sitemap);
      else failures.push('sitemap video non caricata');
    }
  }

  if (purgeUrls.length) purge(purgeUrls);
  if (uploaded.length || videos.length !== library.videos.length) {
    mkdirSync(path.dirname(libraryFile), { recursive: true });
    save(libraryFile, videos, hashes);
  }
  log(`[video-pages] ${videos.length} video in sezione, ${uploaded.length} oggetti caricati su ${new URL(CDN_BASE).host}`);
  return { videos, skipped, failures, uploaded };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const forceDry = argv.includes('--dry-run');
  const mode = forceDry ? 'dry' : resolveVideoPagesMode(env);
  if (mode === 'off') {
    console.log('ℹ️  VIDEO_PAGES_MODE=off: la sezione video non viene pubblicata.');
    return 0;
  }
  const out = argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length);
  const outDir = out ? path.resolve(out) : mkdtempSync(path.join(os.tmpdir(), 'video-pages-'));
  try {
    const { failures } = await publishVideoPages({ mode, outDir });
    for (const failure of failures) console.error(`::error::[video-pages] ${failure}`);
    return failures.length ? 1 : 0;
  } finally {
    if (!out && mode === 'live') rmSync(outDir, { recursive: true, force: true });
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(`::error::[video-pages] ${error?.stack || error}`);
    process.exitCode = 1;
  });
}
