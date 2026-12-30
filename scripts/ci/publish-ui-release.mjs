#!/usr/bin/env node
/**
 * publish-ui-release.mjs: puts one SPA release on the CDN without a full deploy,
 * and, only when asked, makes it the live one.
 *
 * Used by .github/workflows/ui-fast-publish.yml. `publish` uploads
 * `assets/releases/<id>/` plus the content-addressed files next to it, and
 * nothing else: every key goes through `isAdditiveKey`, which refuses stable
 * names, markers and other releases, and rclone runs with `--ignore-existing`.
 * No page loads the release until `activate` replaces the bootstrap
 * `assets/index-entry.js` and `assets/index.css` under the rules of
 * ui-release-swap.mjs. `cdn-build-id.txt` is never written: it belongs to the
 * full deploy, whose shards wait for it.
 *
 * Commands, in workflow order:
 *   resolve-snapshot   find the newest `prepared-snapshot` artifact of deploy.yml on main
 *   overlay-sources    bring data/ files that changed after that snapshot back to HEAD
 *   queue-release      write the manifest read by scripts/publish-versioned-cdn-assets.mjs
 *   publish            upload, verify every import, prove the shared keys did not move
 *   activate           make the uploaded release live, keeping a rollback copy
 *   rollback           put back the pair that ROLLBACK_RELEASE replaced
 * Command of the full deploy (scripts/lib/deploy-it-pages-prep.sh):
 *   guard-deploy       keep a newer fast release live instead of this deploy's pair
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import {
  BROWSER_ORIGIN_HEADER, CDN_ASSETS_BASE, CHUNK_GRAPH_ENTRY_PAGES, extractSitePaths, linkCheck, observe,
  parseModuleLinks, SITE_ORIGIN, STRONG_REF_KINDS,
} from './cdn-chunk-graph.mjs';
import {
  BOOTSTRAP_KEY, commitRelation, COMPLETE_MARKER_KEY, FAST_PUBLISHER, guardDeployStage, lostPageClasses,
  parseBootstrap, previousKeys, recordKey, resolveRouteChunks, stableLeafImports, START_MARKER_KEY,
  STYLESHEET_KEY, SWAP_PUT_TIMEOUT_MS, swapUi,
} from './ui-release-swap.mjs';

const LOG = '[ui-release]';
export const DEPLOY_WORKFLOW_PATH = '.github/workflows/deploy.yml';
export const SNAPSHOT_ARTIFACT = 'prepared-snapshot';
export const IMMUTABLE_CACHE_CONTROL = 'public,max-age=31536000,immutable';
/** Cache policy of the live pair, the same the full deploy gives it. */
export const LIVE_CACHE_CONTROL = 'public,max-age=600,must-revalidate';

const BUILD_MARKER_KEY = 'cdn-build-id.txt';
/** Keys shared by every visitor or by the deploy handshake. `publish` reads them before and after, and never writes them. */
export const PROTECTED_KEYS = Object.freeze([
  BOOTSTRAP_KEY, STYLESHEET_KEY, BUILD_MARKER_KEY, START_MARKER_KEY, COMPLETE_MARKER_KEY,
]);

const BUILD_ID_RX = /^\d{13}$/;
const SAFE_RELATIVE_RX = /^(?!.*(?:^|\/)\.)[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
// staticScriptsPlugin loaders: the name carries the first 12 hex digits of the
// file's own SHA-256, so the claim can be checked against the bytes.
const HASHED_LOADER_RX = /^(?:gtag-init|site-support|adsense-loader|meta-pixel-base-code)-([a-f0-9]{12})\.js$/;
// Rollup `assets/[name]-[hash][extname]` (vite.config.ts assetFileNames). Never
// JS or CSS: those names are stable, and `vendor-calendar.js` would look hashed.
const HASHED_MEDIA_RX = /^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|wasm)$/;
// Article bodies: tens of thousands of stable leaves outside the release
// (versionedCdnAssetsPlugin.ts, isStableBlogBodyAsset).
const BODY_LEAF_RX = /^[^/]+\.(?:it|en|de|fr)\.js$/;

/** The only gate between `publish` and the bucket: true for keys that can be added, never replaced. */
export function isAdditiveKey(key, buildId) {
  if (!BUILD_ID_RX.test(String(buildId)) || typeof key !== 'string') return false;
  const prefix = `assets/releases/${buildId}/`;
  if (key.startsWith(prefix)) return SAFE_RELATIVE_RX.test(key.slice(prefix.length));
  const name = key.startsWith('assets/') ? key.slice('assets/'.length) : '';
  return HASHED_LOADER_RX.test(name) || HASHED_MEDIA_RX.test(name);
}

export function assertAdditiveKeys(keys, buildId) {
  const refused = keys.filter((key) => !isAdditiveKey(key, buildId));
  if (refused.length) {
    throw new Error(`refusing to upload ${refused.length} key(s) outside the additive set: ${refused.slice(0, 5).join(', ')}`);
  }
  if (new Set(keys).size !== keys.length) throw new Error('refusing a plan with duplicate keys');
  return keys;
}

function walk(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return walk(path.join(dir, entry.name), relative);
    if (!entry.isFile()) throw new Error(`unexpected non-file in the release: ${relative}`);
    return [relative];
  }).sort();
}

/**
 * Upload plan from a finished dist/assets: the whole release, the loaders whose
 * name matches their bytes, and the hashed media the release itself mentions.
 * Everything else in dist/assets (stable aliases, bootstrap, CSS) is left out.
 */
export function planRelease({ assetsDir, buildId }) {
  if (!BUILD_ID_RX.test(String(buildId))) throw new Error(`invalid release id: ${buildId}`);
  const releaseDir = path.join(assetsDir, 'releases', buildId);
  if (!fs.existsSync(path.join(releaseDir, 'index-entry.js'))) {
    throw new Error(`release ${buildId} has no index-entry.js: publish-versioned-cdn-assets did not run`);
  }
  const sources = new Map(walk(releaseDir).map((name) => [name, fs.readFileSync(path.join(releaseDir, name), 'utf8')]));
  const releaseText = [...sources.values()].join('\n');
  const hashed = fs.readdirSync(assetsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => {
      const digest = HASHED_LOADER_RX.exec(name)?.[1];
      if (digest) {
        const actual = createHash('sha256').update(fs.readFileSync(path.join(assetsDir, name))).digest('hex');
        if (!actual.startsWith(digest)) throw new Error(`${name} does not match its content hash`);
        return true;
      }
      return HASHED_MEDIA_RX.test(name) && releaseText.includes(name);
    })
    .sort();
  const keys = [...[...sources.keys()].map((name) => `assets/releases/${buildId}/${name}`), ...hashed.map((name) => `assets/${name}`)];
  return { buildId, keys: assertAdditiveKeys(keys, buildId), sources, hashed };
}

/** Arguments of the single write `publish` performs. `copy` never deletes, `--ignore-existing` never replaces. */
export function uploadArgs({ assetsDir, bucket, listFile }) {
  return [
    'copy', assetsDir, `:s3:${bucket}/assets`,
    '--files-from-raw', listFile,
    '--no-traverse', '--ignore-existing', '--immutable',
    '--header-upload', `Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`,
    '--transfers=24', '--checkers=48', '--stats=30s', '--stats-one-line', '--stats-log-level=NOTICE',
  ];
}

/**
 * Did this run move a shared key? A deploy may legitimately do so meanwhile,
 * and it announces itself first: it writes cdn-publish-start-id.txt before any
 * asset. A change with no such announcement, or one that names this release,
 * is ours.
 */
export function judgeProtectedKeys(before, after, buildId) {
  const changed = PROTECTED_KEYS.filter((key) => before[key] !== after[key]);
  const naming = changed.filter((key) => String(after[key] ?? '').includes(buildId));
  const deployWindow = before[START_MARKER_KEY] !== after[START_MARKER_KEY]
    || before[START_MARKER_KEY] !== before[COMPLETE_MARKER_KEY];
  return { changed, blamed: deployWindow ? naming : changed, deployWindow };
}

/** Every URL the release needs, split by how it is proved. */
export function collectReleaseRefs({ sources, buildId }) {
  const modules = new Map();
  const urls = new Set();
  const bodyLeaves = new Set();
  for (const [name, source] of sources) {
    const url = new URL(`releases/${buildId}/${name}`, CDN_ASSETS_BASE).href;
    urls.add(url);
    if (!/\.m?js$/.test(name)) continue;
    const links = parseModuleLinks(source, url);
    modules.set(url, links);
    for (const ref of links.imports) {
      if (!STRONG_REF_KINDS.has(ref.kind)) continue;
      const rootName = ref.url.slice(CDN_ASSETS_BASE.length);
      if (BODY_LEAF_RX.test(rootName)) bodyLeaves.add(rootName);
      else urls.add(ref.url);
    }
  }
  return { modules, urls, bodyLeaves };
}

async function mapLimit(items, limit, task) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await task(item);
  }));
}

/**
 * Every release file, hashed file and import must answer 200, and every name
 * imported from a stable leaf must exist in the copy the CDN serves: a leaf
 * that answers 200 without the export still fails at link time. Article bodies
 * are checked on the bucket listing, where one call covers all of them.
 */
export async function verifyRelease({ plan, listBodyLeaves, observeImpl = observe, concurrency = 16 }) {
  const { modules, urls, bodyLeaves } = collectReleaseRefs(plan);
  for (const name of plan.hashed) urls.add(new URL(name, CDN_ASSETS_BASE).href);
  const failures = [];
  const served = new Map();
  await mapLimit(urls, concurrency, async (url) => {
    const isLeaf = !modules.has(url) && /\.m?js$/.test(url) && !plan.hashed.includes(url.slice(CDN_ASSETS_BASE.length));
    const result = await observeImpl(url, { method: isLeaf ? 'GET' : 'HEAD', origin: BROWSER_ORIGIN_HEADER });
    served.set(url, result.status === 200);
    if (result.status !== 200) failures.push(`${url} answered ${result.status || result.error}`);
    else if (isLeaf) modules.set(url, parseModuleLinks(result.body, url));
  });
  if (bodyLeaves.size) {
    const stored = new Set(await listBodyLeaves());
    for (const name of [...bodyLeaves].sort()) if (!stored.has(name)) failures.push(`assets/${name} is not in the bucket`);
  }
  for (const broken of linkCheck(modules, served)) {
    if (broken.reason === 'missing_export') failures.push(`${broken.from} imports ${broken.name}, absent from ${broken.to}`);
  }
  return { failures: failures.sort(), checkedUrls: urls.size, checkedBodies: bodyLeaves.size };
}

/** Newest usable snapshot: other workflows upload the same artifact name, so the producing run decides. */
export function pickSnapshot(artifacts, runOf) {
  const candidates = artifacts
    .filter((a) => a.name === SNAPSHOT_ARTIFACT && !a.expired && a.workflow_run?.head_branch === 'main'
      && a.workflow_run.head_repository_id === a.workflow_run.repository_id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  for (const artifact of candidates) {
    const run = runOf(artifact.workflow_run.id);
    if (run.path === DEPLOY_WORKFLOW_PATH && run.event !== 'pull_request' && /^[0-9a-f]{40}$/.test(run.head_sha)) {
      return { runId: String(run.id), sha: run.head_sha, createdAt: artifact.created_at };
    }
  }
  return null;
}

/** `git diff --name-status -z --no-renames` split into files to restore from HEAD and files HEAD deleted. */
export function parseOverlay(diff) {
  const fields = diff.split('\0');
  const restore = [];
  const remove = [];
  for (let i = 0; i + 1 < fields.length; i += 2) (fields[i] === 'D' ? remove : restore).push(fields[i + 1]);
  return { restore, remove };
}

function run(command, args, { input, timeoutMs = 120_000, inherit = false, okStatus = [0] } = {}) {
  const result = spawnSync(command, args, {
    input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs,
    stdio: [input === undefined ? 'ignore' : 'pipe', inherit ? 'inherit' : 'pipe', inherit ? 'inherit' : 'pipe'],
  });
  if (result.error || !okStatus.includes(result.status)) {
    throw new Error(`${command} ${args[0]} failed (${result.error?.code || result.signal || result.status}): ${String(result.stderr || '').slice(-600)}`, { cause: result.error });
  }
  return result.stdout ?? '';
}

function requireEnv(name) {
  const value = (process.env[name] || '').trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Credentials reach rclone through its environment, never through argv or a config file. */
function exportRcloneEnv() {
  Object.assign(process.env, {
    RCLONE_S3_PROVIDER: 'Cloudflare',
    RCLONE_S3_ACCESS_KEY_ID: requireEnv('R2_ACCESS_KEY_ID'),
    RCLONE_S3_SECRET_ACCESS_KEY: requireEnv('R2_SECRET_ACCESS_KEY'),
    RCLONE_S3_ENDPOINT: requireEnv('R2_S3_ENDPOINT'),
    RCLONE_S3_REGION: 'auto',
    RCLONE_S3_NO_CHECK_BUCKET: 'true',
    RCLONE_CONTIMEOUT: '15s',
    RCLONE_TIMEOUT: '60s',
  });
  return requireEnv('R2_BUCKET');
}

// 3 and 4 are rclone's "directory/file not found": an absent key reads as ''.
const rcloneRead = (args, timeoutMs) => run('rclone', args, { timeoutMs, okStatus: [0, 3, 4] });

// Passing a file path directly to cat lists its parent prefix, which can
// require many pages. An exact filter with no traversal uses a HEAD and a GET.
function readBucketObject(bucket, key, timeoutMs) {
  return run('rclone', ['cat', `:s3:${bucket}/`, '--files-from-raw', '-', '--no-traverse'], {
    input: `${key}\n`, timeoutMs, okStatus: [0, 3, 4],
  });
}

function readProtectedKeys(bucket) {
  return Object.fromEntries(PROTECTED_KEYS.map((key) => [key, readBucketObject(bucket, key, 60_000)]));
}

function setOutputs(values) {
  const text = Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join('');
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, text);
  process.stdout.write(text);
}

function resolveSnapshotCommand() {
  const repo = requireEnv('GITHUB_REPOSITORY');
  const api = (route) => JSON.parse(run('gh', ['api', '-X', 'GET', `repos/${repo}/${route}`]));
  const { artifacts } = api(`actions/artifacts?name=${SNAPSHOT_ARTIFACT}&per_page=50`);
  const snapshot = pickSnapshot(artifacts, (id) => api(`actions/runs/${id}`));
  if (!snapshot) throw new Error('no unexpired prepared-snapshot of deploy.yml on main: run this again after the next deploy prep');
  setOutputs({ run_id: snapshot.runId, sha: snapshot.sha, created_at: snapshot.createdAt });
}

function overlaySourcesCommand() {
  const sha = requireEnv('SNAPSHOT_SHA');
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('SNAPSHOT_SHA is not a commit id');
  run('git', ['fetch', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', sha], { timeoutMs: 180_000 });
  // data/jobs holds the crawler slices: the bundle reads the assembled data/jobs.json of the snapshot instead.
  const { restore, remove } = parseOverlay(run('git', [
    'diff', '--name-status', '--no-renames', '-z', sha, 'HEAD', '--', 'data', 'public/data', ':(exclude)data/jobs',
  ]));
  if (restore.length) {
    run('git', ['restore', '--source=HEAD', '--worktree', '--ignore-skip-worktree-bits', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      input: restore.map((file) => `:(top,literal)${file}`).join('\0'), timeoutMs: 300_000,
    });
  }
  for (const file of remove) fs.rmSync(file, { force: true });
  console.log(`${LOG} data/ aligned to HEAD: ${restore.length} file(s) restored, ${remove.length} removed`);
}

async function queueReleaseCommand() {
  const { VERSIONED_CDN_POST_BUILD_MANIFEST } = await import('../../build-plugins/versionedCdnAssetsPlugin.ts');
  const { getRegisteredRouteChunks } = await import('../../build-plugins/shared/modulePreloads.ts');
  const buildId = requireEnv('DEPLOY_BUILD_ID');
  // The plugin that writes this manifest runs in the SSG stage, which collects
  // the route chunks of the static pages. Those pages are the live ones here, so
  // the list comes from the live bootstrap, plus what the bundle stage handed off.
  const response = await observe(`${CDN_ASSETS_BASE}index-entry.js?ui_release=${buildId}`, { origin: BROWSER_ORIGIN_HEADER });
  const live = response.ok ? parseBootstrap(response.body) : null;
  if (!live) throw new Error(`could not read the live bootstrap (${response.status || response.error})`);
  const routeChunks = resolveRouteChunks({
    live: live.routeChunks,
    bundle: getRegisteredRouteChunks(),
    hasAsset: (name) => fs.existsSync(path.join('dist/assets', name)),
  });
  const manifest = {
    cdnOrigin: requireEnv('ASSET_CDN'), buildId, routeChunks, sourceSha: requireEnv('GITHUB_SHA'), publisher: FAST_PUBLISHER,
  };
  fs.writeFileSync(path.join('dist', VERSIONED_CDN_POST_BUILD_MANIFEST), JSON.stringify(manifest));
  if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, `UI_BASE_RELEASE_ID=${live.releaseId}\n`);
  console.log(`${LOG} ${routeChunks.length} route chunk(s) allowed, from live release ${live.releaseId}`);
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const logLine = (line) => console.log(`${LOG} ${line}`);

/** Preflight runs before the swap clock starts and can retry an idempotent read. */
export async function readSwapPreflight(read, phase, key, wait = sleep, log = logLine) {
  const message = `${phase} preflight could not read ${key}`;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return read(key);
    } catch (error) {
      if (error.cause?.code !== 'ETIMEDOUT' || attempt === 2) {
        throw new Error(`${message} (attempt ${attempt}): ${error.message}`, { cause: error });
      }
      log(`${message} (attempt ${attempt} timed out), retrying`);
      await wait(1_000);
    }
  }
}

/** The bucket, as ui-release-swap.mjs sees it. An absent key reads as ''. */
function bucketStore(bucket) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-swap-'));
  return {
    // Two of these fit between the last write of a swap and its restore deadline.
    read: (key) => readBucketObject(bucket, key, 25_000),
    // A file, not `rcat`: rclone streams stdin in parts, and a multipart object
    // has no plain MD5 ETag for the deploy's --checksum copy to compare.
    write: (key, content) => {
      const file = path.join(scratch, 'object');
      fs.writeFileSync(file, content);
      const live = key === BOOTSTRAP_KEY || key === STYLESHEET_KEY;
      const type = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' }[path.extname(key)];
      run('rclone', [
        'copyto', file, `:s3:${bucket}/${key}`, '--ignore-times', '--retries=1',
        '--header-upload', `Cache-Control: ${live ? LIVE_CACHE_CONTROL : 'no-store, max-age=0'}`,
        '--header-upload', `Content-Type: ${type}; charset=utf-8`,
      ], { timeoutMs: SWAP_PUT_TIMEOUT_MS });
    },
    remove: (key) => { run('rclone', ['deletefile', `:s3:${bucket}/${key}`, '--retries=1'], { timeoutMs: 30_000, okStatus: [0, 3, 4] }); },
  };
}

/**
 * Ancestry from a commits-only fetch in a scratch repository: the checkouts of
 * both workflows are shallow, and the repository is public, so this needs no
 * token. 3000 commits are about two weeks of main (2 MB, 5 s on 2026-12-23).
 */
function ancestryProbe() {
  let repo = null;
  return (base, head) => {
    if (!repo) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ancestry-'));
      process.env.GIT_TERMINAL_PROMPT = '0';
      run('git', ['init', '-q', '--bare', dir]);
      run('git', ['-C', dir, 'fetch', '-q', '--no-tags', '--filter=tree:0', '--depth=3000',
        `https://github.com/${requireEnv('GITHUB_REPOSITORY')}.git`, base, head], { timeoutMs: 90_000 });
      repo = dir;
    }
    const { status } = spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', base, head], { timeout: 30_000 });
    if (status !== 0 && status !== 1) throw new Error('git merge-base failed');
    return status === 0;
  };
}

/** The live pages the new stylesheet must still cover: the entry pages of the chunk graph check, in every locale. */
async function readEntryPages() {
  const pages = [];
  await mapLimit(CHUNK_GRAPH_ENTRY_PAGES, 4, async (page) => {
    const parent = await observe(`${SITE_ORIGIN}${page.path}`);
    if (!parent.ok) throw new Error(`could not read ${page.path} (${parent.status || parent.error}): its classes cannot be checked`);
    pages.push(parent.body);
    const child = page.derive && extractSitePaths(parent.body).find((candidate) => page.derive.pattern.test(candidate));
    const detail = child ? await observe(`${SITE_ORIGIN}${child}`) : null;
    if (detail?.ok) pages.push(detail.body);
  });
  return pages;
}

/** Purge the two fixed names, then prove that both cache variants serve the new bytes. */
async function refreshEdge(pair) {
  const expected = new Map([
    [`${CDN_ASSETS_BASE}index-entry.js`, pair.bootstrap],
    [`${CDN_ASSETS_BASE}index.css`, pair.stylesheet],
  ]);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      run(process.execPath, ['scripts/cf-purge-cache.mjs', `--files=${[...expected.keys()].join(',')}`], { inherit: true });
    } catch (error) {
      logLine(`purge attempt ${attempt} failed: ${error.message}`);
    }
    for (let probe = 0; probe < 15; probe += 1) {
      await sleep(2_000);
      const stale = [];
      for (const [url, content] of expected) {
        for (const origin of [null, BROWSER_ORIGIN_HEADER]) {
          if ((await observe(url, { origin })).body !== content) stale.push(url);
        }
      }
      if (!stale.length) return;
    }
  }
  throw new Error('the bucket holds the new pair but the edge still serves the old one: it expires within 10 minutes');
}

/** Main only, and never without the token: cf-purge-cache.mjs would skip the purge and exit 0. */
function requireSwapContext() {
  if (process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('the live interface changes from main only');
  requireEnv('CF_API_TOKEN');
  const bucket = exportRcloneEnv();
  return {
    store: bucketStore(bucket),
    // The exact read may connect, HEAD and GET. Allow rclone's 60 s I/O
    // timeout to fire before the outer wall-clock cap on this attempt.
    readPreflight: (key) => readBucketObject(bucket, key, 120_000),
  };
}

const rollbackCommandLine = (releaseId) => `gh workflow run ui-fast-publish.yml --repo ${process.env.GITHUB_REPOSITORY} --ref main -f rollback_release=${releaseId}`;

function reportSwap(lines) {
  const text = `${lines.join('\n')}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  console.log(text);
}

async function activateCommand() {
  const { store, readPreflight } = requireSwapContext();
  const buildId = requireEnv('DEPLOY_BUILD_ID');
  const sourceSha = requireEnv('GITHUB_SHA');
  const assetsDir = path.resolve('dist/assets');
  const { sources } = planRelease({ assetsDir, buildId });
  const next = {
    bootstrap: fs.readFileSync(path.join(assetsDir, 'index-entry.js'), 'utf8'),
    stylesheet: fs.readFileSync(path.join(assetsDir, 'index.css'), 'utf8'),
  };
  const built = parseBootstrap(next.bootstrap);
  if (built?.releaseId !== buildId || built.sourceSha !== sourceSha || !built.fast || !built.routeChunks?.length || !next.stylesheet) {
    throw new Error('the bootstrap or stylesheet in dist/assets is not the one of this release');
  }

  // Everything slow happens before the swap window opens.
  const live = {
    bootstrap: await readSwapPreflight(readPreflight, 'activate', BOOTSTRAP_KEY),
    stylesheet: await readSwapPreflight(readPreflight, 'activate', STYLESHEET_KEY),
  };
  const current = parseBootstrap(live.bootstrap);
  if (!current || current.releaseId !== requireEnv('UI_BASE_RELEASE_ID')) {
    throw new Error('the live release changed while this one was being built: run the workflow again');
  }
  if (!current.sourceSha) {
    throw new Error(`live release ${current.releaseId} does not name its commit: activation works after the first full deploy that includes this check`);
  }
  if (commitRelation(current.sourceSha, sourceSha, ancestryProbe()) !== 'contains') {
    throw new Error(`cannot show that ${sourceSha} contains the live release ${current.releaseId} (${current.sourceSha}): the live interface may be newer`);
  }
  const lost = lostPageClasses({ liveCss: live.stylesheet, nextCss: next.stylesheet, pages: await readEntryPages() });
  if (lost.length) {
    throw new Error(`published pages use ${lost.length} class(es) the new stylesheet lost: ${lost.slice(0, 10).join(' ')}. Use the full deploy`);
  }
  store.write(recordKey(buildId), JSON.stringify({ releaseId: buildId, sourceSha, leaves: stableLeafImports(sources, buildId) }));

  await swapUi({
    store, releaseId: buildId, next, savePrevious: true, now: Date.now, sleep, log: logLine,
    check: (found) => {
      if (found.bootstrap !== live.bootstrap || found.stylesheet !== live.stylesheet) {
        throw new Error('the live interface changed during the checks: run the workflow again');
      }
    },
  });
  reportSwap([
    `## UI release ${buildId} is live`, '',
    `- Replaced release: \`${current.releaseId}\``,
    `- Rollback: \`${rollbackCommandLine(buildId)}\``,
  ]);
  await refreshEdge(next);
}

async function rollbackCommand() {
  const { store, readPreflight } = requireSwapContext();
  const releaseId = requireEnv('ROLLBACK_RELEASE');
  if (!BUILD_ID_RX.test(releaseId)) throw new Error('ROLLBACK_RELEASE is not a release id');
  const keys = previousKeys(releaseId);
  const next = {
    bootstrap: await readSwapPreflight(readPreflight, 'rollback', keys.bootstrap),
    stylesheet: await readSwapPreflight(readPreflight, 'rollback', keys.stylesheet),
  };
  const target = parseBootstrap(next.bootstrap);
  if (!target || !next.stylesheet) throw new Error(`no rollback copy for release ${releaseId}`);
  if (!await readSwapPreflight(readPreflight, 'rollback', `assets/releases/${target.releaseId}/index-entry.js`)) {
    throw new Error(`release ${target.releaseId} is no longer in the bucket`);
  }
  await swapUi({
    store, releaseId, next, windowWaitMs: 30 * 60_000, now: Date.now, sleep, log: logLine,
    check: (found) => {
      const live = parseBootstrap(found.bootstrap)?.releaseId;
      if (live !== releaseId) throw new Error(`the live release is ${live}, not ${releaseId}: there is nothing to roll back`);
    },
  });
  reportSwap([
    `## UI release ${releaseId} rolled back to ${target.releaseId}`, '',
    '- The next full deploy publishes main again: revert the faulty commit before it runs.',
  ]);
  await refreshEdge(next);
}

/** Never fails: whatever goes wrong here, the deploy publishes its own complete pair. */
async function guardDeployCommand() {
  let result;
  try {
    const assetsDir = process.argv[3];
    if (!assetsDir) throw new Error('usage: guard-deploy <assets dir>');
    result = await guardDeployStage({
      store: bucketStore(exportRcloneEnv()), assetsDir, fallbackSha: process.env.EXPECTED_SOURCE_SHA,
      isAncestor: ancestryProbe(), now: Date.now, sleep, log: logLine,
    });
  } catch (error) {
    console.log(`::warning title=Fast UI check failed::${LOG} publishing this deploy's interface: ${error.message}`);
    return;
  }
  if (result.action === 'hold') {
    console.log(`::warning title=Fast UI release kept live::${LOG} bootstrap and index.css stay as they are: ${result.reason}`);
  } else {
    logLine(`the deploy publishes its own bootstrap and index.css: ${result.reason}`);
  }
}

function writeSummary({ buildId, plan, verification, failures }) {
  const started = Number(process.env.UI_RELEASE_STARTED_AT);
  const seconds = started > 0 ? Math.round(Date.now() / 1000 - started) : null;
  const text = [
    `## UI release ${buildId}: ${failures.length ? 'FAILED' : 'uploaded'}`,
    '',
    `- Release id: \`${buildId}\``,
    `- Duration: ${seconds === null ? 'unknown' : `${Math.floor(seconds / 60)} min ${seconds % 60} s`}`,
    `- URL: ${new URL(`releases/${buildId}/index-entry.js`, CDN_ASSETS_BASE).href}`,
    `- Files: ${plan ? `${plan.sources.size} in the release, ${plan.hashed.length} content-addressed` : 'none planned'}`,
    `- Checked: ${verification ? `${verification.checkedUrls} URL(s) over HTTP, ${verification.checkedBodies} article bodies in the bucket` : 'not reached'}`,
    '- Visitors keep the current release: this step does not write the bootstrap.',
    ...(failures.length ? ['', '### Failures', '', ...failures.slice(0, 30).map((line) => `- ${line}`)] : []),
    '',
  ].join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  console.log(text);
}

async function publishCommand() {
  const buildId = requireEnv('DEPLOY_BUILD_ID');
  const failures = [];
  let plan = null;
  let verification = null;
  let bucket = null;
  let before = null;
  try {
    const assetsDir = path.resolve('dist/assets');
    plan = planRelease({ assetsDir, buildId });
    bucket = exportRcloneEnv();
    if (rcloneRead(['lsf', `:s3:${bucket}/assets/releases/${buildId}`, '--max-depth', '1'], 60_000).trim()) {
      throw new Error(`release ${buildId} already exists in the bucket`);
    }
    before = readProtectedKeys(bucket);
    if (!before[BOOTSTRAP_KEY] || !before[BUILD_MARKER_KEY]) throw new Error('could not read the live bootstrap and build marker');
    const listFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-release-')), 'files.txt');
    fs.writeFileSync(listFile, `${assertAdditiveKeys(plan.keys, buildId).map((key) => key.slice('assets/'.length)).join('\n')}\n`);
    run('rclone', uploadArgs({ assetsDir, bucket, listFile }), { timeoutMs: 420_000, inherit: true });
    verification = await verifyRelease({
      plan,
      listBodyLeaves: () => rcloneRead(['lsf', `:s3:${bucket}/assets`, '--max-depth', '1', '--files-only', '--fast-list'], 180_000).split('\n'),
    });
    failures.push(...verification.failures);
  } catch (error) {
    failures.push(error.message);
  }
  // Also after a failed upload or check: a shared key that moved is the worst outcome.
  if (before) {
    try {
      const verdict = judgeProtectedKeys(before, readProtectedKeys(bucket), buildId);
      failures.push(...verdict.blamed.map((key) => `shared key ${key} changed during this run`));
      if (verdict.changed.length && !verdict.blamed.length) {
        console.log(`::notice::${LOG} a deploy published meanwhile and changed: ${verdict.changed.join(', ')}`);
      }
    } catch (error) {
      failures.push(`could not re-read the shared keys: ${error.message}`);
    }
  }
  writeSummary({ buildId, plan, verification, failures });
  if (failures.length) throw new Error(`${failures.length} failure(s), first: ${failures[0]}`);
}

const COMMANDS = {
  'resolve-snapshot': resolveSnapshotCommand,
  'overlay-sources': overlaySourcesCommand,
  'queue-release': queueReleaseCommand,
  publish: publishCommand,
  activate: activateCommand,
  rollback: rollbackCommand,
  'guard-deploy': guardDeployCommand,
};

if (isInvokedDirectly(import.meta.url)) {
  const command = COMMANDS[process.argv[2]];
  try {
    if (!command) throw new Error(`usage: publish-ui-release.mjs <${Object.keys(COMMANDS).join('|')}>`);
    await command();
  } catch (error) {
    console.error(`::error title=UI release::${LOG} ${error.message}`);
    process.exitCode = 1;
  }
}
