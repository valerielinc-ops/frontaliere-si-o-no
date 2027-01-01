/**
 * Render the latest committed traffic collection and publish its canonical HTML.
 * The traffic-scheduler concurrency group serializes the sole R2 writer.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AGENT_SEARCH_HEAD_HTML,
  BORDER_WAIT_EDGE_MANIFEST,
  BORDER_WAIT_EDGE_PREFIX,
  CDN_BASE,
  articlesApiBaseScriptTag,
  borderWaitEdgeObjectPath,
  isBorderWaitEdgeCandidate,
} from '../infra/cloudflare-worker/locale-router.js';
import { BORDER_READING_MAX_AGE_MS } from '../functions/src/borderWaitQuality.js';
import { BORDER_WAIT_LOCALES, BORDER_WAIT_ROUTES, buildRootHubPath } from '../build-plugins/borderWaitData';
import {
  borderWaitPublicationHtml,
  generateBorderWaitPages,
  readBorderWaitPageInputs,
} from '../build-plugins/borderWaitPagesPlugin';
import {
  fuseBorderWaitWeather,
  loadBorderWaitWeatherSnapshot,
} from '../build-plugins/weatherBorderWaitFusionPlugin';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { DEFAULT_LIVE_CHECK_USER_AGENT } from './lib/live-link-check.mjs';

const SITE_ORIGIN = 'https://frontaliereticino.ch';
const checksum = (html: string) => createHash('sha256').update(html).digest('hex');
const OBJECTS_KEY = `${BORDER_WAIT_EDGE_PREFIX.slice(1)}/objects`;

type BorderWaitInputs = ReturnType<typeof readBorderWaitPageInputs>;
type WeatherSnapshot = ReturnType<typeof loadBorderWaitWeatherSnapshot>;
type Manifest = { schemaVersion: 1; commit: string; snapshotAt: string; pages: Record<string, string> };

export function renderTrafficPages(
  inputs: BorderWaitInputs,
  weather: WeatherSnapshot,
  today: Date,
  distDir: string,
  ogImageUrlResolver?: Parameters<typeof generateBorderWaitPages>[0]['ogImageUrlResolver'],
) {
  const generated = generateBorderWaitPages({
    ...inputs,
    archivePages: inputs.archives,
    today,
    distDir,
    ogImageUrlResolver,
  });
  return Object.fromEntries(BORDER_WAIT_ROUTES.map((pathname) => {
    const html = generated[pathname];
    if (!html || !isBorderWaitEdgeCandidate(pathname)) throw new Error(`Missing canonical render: ${pathname}`);
    return [pathname, fuseBorderWaitWeather(pathname, borderWaitPublicationHtml(pathname, html).html, weather)];
  }));
}

export function planTrafficPublication(
  commit: string,
  snapshotAt: string,
  pages: Record<string, string>,
  previous: Manifest | null,
  now = Date.now(),
) {
  const observed = Date.parse(snapshotAt);
  if (!/^[a-f0-9]{40}$/.test(commit) || !Number.isFinite(observed) || observed > now) {
    throw new Error('Invalid traffic collection commit or timestamp');
  }
  if (now - observed >= BORDER_READING_MAX_AGE_MS || (previous && Date.parse(previous.snapshotAt) >= observed)) {
    return null;
  }
  const objects = new Map<string, string>();
  const next: Manifest = { schemaVersion: 1, commit, snapshotAt, pages: {} };
  const previouslyPublished = new Set(Object.values(previous?.pages ?? {}));
  for (const [pathname, html] of Object.entries(pages)) {
    const sha256 = checksum(html);
    next.pages[pathname] = sha256;
    if (!previouslyPublished.has(sha256)) objects.set(sha256, html);
  }
  return { next, objects };
}

/**
 * The manifest in R2, or null before the first publication. `rclone cat` prints
 * nothing and exits 0 both on a missing S3 object and on an empty one, so the
 * listing decides: a manifest that is there and does not parse is an error,
 * because without it an older collection could replace newer pages.
 */
export function readTrafficManifest(run: (args: string[]) => string, root: string): Manifest | null {
  const { dir, base } = path.posix.parse(BORDER_WAIT_EDGE_MANIFEST);
  try {
    if (!run(['lsf', `${root}${dir}`, '--files-only', '--max-depth', '1']).split('\n').includes(base)) return null;
  } catch (error) {
    if ([3, 4].includes((error as { status: number }).status)) return null;
    throw error;
  }
  const manifest = JSON.parse(run(['cat', `${root}${BORDER_WAIT_EDGE_MANIFEST}`])) as Manifest;
  if (manifest.schemaVersion !== 1 || !Number.isFinite(Date.parse(manifest.snapshotAt)) || !manifest.pages) {
    throw new Error('Invalid current traffic manifest');
  }
  return manifest;
}

/**
 * The upload time comes from the listing itself. Without `--use-server-modtime` rclone asks the store for the time of
 * every object, one HEAD each: on 31 December 2026 the daily pass went over its three minutes and turned a collection red
 * after all its pages were already published and verified.
 */
export function pruneObjectsArgs(target: string, activeList: string): string[] {
  return ['delete', target, '--min-age', '48h', '--exclude-from', activeList, '--use-server-modtime', '--checkers=32'];
}

function rcloneStore() {
  function required(name: string) {
    const value = process.env[name];
    if (!value) throw new Error(`Missing ${name}`);
    return value;
  }
  const root = `:s3:${required('R2_BUCKET')}`;
  const env = {
    ...process.env,
    RCLONE_S3_PROVIDER: 'Cloudflare',
    RCLONE_S3_ACCESS_KEY_ID: required('R2_ACCESS_KEY_ID'),
    RCLONE_S3_SECRET_ACCESS_KEY: required('R2_SECRET_ACCESS_KEY'),
    RCLONE_S3_ENDPOINT: required('R2_S3_ENDPOINT'),
    RCLONE_S3_REGION: 'auto',
    RCLONE_S3_NO_CHECK_BUCKET: 'true',
  };
  const run = (args: string[]) => execFileSync('rclone', args, {
    env,
    encoding: 'utf8',
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return {
    readManifest: () => readTrafficManifest(run, root),
    listWebcamImages() {
      try {
        return new Set(run(['lsf', `${root}/og/border-wait`, '--files-only', '--max-depth', '1']).split('\n'));
      } catch (error) {
        if ([3, 4].includes((error as { status: number }).status)) return new Set<string>();
        throw error;
      }
    },
    putObjects(source: string) {
      run(['copy', source, `${root}/${OBJECTS_KEY}`, '--no-check-dest', '--transfers=16',
        '--header-upload', 'Content-Type: text/html; charset=utf-8',
        '--header-upload', 'Cache-Control: public, max-age=86400']);
    },
    putManifest(file: string) {
      run(['copyto', file, `${root}${BORDER_WAIT_EDGE_MANIFEST}`, '--ignore-times',
        '--header-upload', 'Content-Type: application/json; charset=utf-8',
        '--header-upload', 'Cache-Control: public, max-age=30']);
    },
    pruneObjects(activeList: string) {
      run(pruneObjectsArgs(`${root}/${OBJECTS_KEY}`, activeList));
    },
  };
}

/** What the Worker adds to the <head> of every page: the published bytes come without it. */
const WORKER_HEAD_ADDITIONS = [articlesApiBaseScriptTag(), AGENT_SEARCH_HEAD_HTML];

export async function verifyCanonicals(
  manifest: Manifest,
  { fetchImpl = fetch, wait = sleep }: { fetchImpl?: typeof fetch; wait?: (ms: number) => Promise<unknown> } = {},
) {
  // The manifest has a short edge TTL. Give already-active copies time to expire
  // before requiring the new commit and exact bytes on all four locale origins.
  const paths = BORDER_WAIT_LOCALES.map(buildRootHubPath);
  for (let attempt = 0; attempt < 5; attempt++) {
    const verified = await Promise.all(paths.map(async (pathname) => {
      try {
        const response = await fetchImpl(new URL(pathname, SITE_ORIGIN), {
          // The site answers 403 to the default User-Agent of Node.
          headers: { 'User-Agent': DEFAULT_LIVE_CHECK_USER_AGENT },
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok || response.headers.get('x-frontaliere-traffic-commit') !== manifest.commit) return false;
        const html = WORKER_HEAD_ADDITIONS.reduce((page, added) => page.replace(added, ''), await response.text());
        return checksum(html) === manifest.pages[pathname];
      } catch {
        return false;
      }
    }));
    if (verified.every(Boolean)) return paths;
    if (attempt < 4) await wait(12_000);
  }
  throw new Error('Canonical traffic HTML verification failed in one or more locales');
}

async function main() {
  const [commit, receiptFile] = process.argv.slice(2);
  if (!commit || !receiptFile || process.env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error('Expected collection commit and receipt path from traffic-scheduler on main');
  }
  const root = process.cwd();
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== commit) throw new Error('Traffic renderer is not checked out at the collection commit');
  execFileSync('git', ['diff', '--exit-code', 'HEAD', '--', 'data/border-wait-current.json',
    'data/border-wait-history', 'data/border-wait-archive', 'data/border-wait-recovery-archive.json',
    'data/a9-closures.json', 'data/weather-snapshot.json']);
  const store = rcloneStore();
  const previous = store.readManifest();
  const { updatedAt: snapshotAt } = JSON.parse(readFileSync(path.join(root, 'data/border-wait-current.json'), 'utf8'));
  const now = new Date();
  if (!planTrafficPublication(commit, snapshotAt, {}, previous, now.getTime())) {
    console.log('[border-wait-html] Collection is superseded, already published, or expired');
    return;
  }
  const stage = mkdtempSync(path.join(tmpdir(), 'border-wait-html-'));
  try {
    const dist = path.join(stage, 'dist');
    const webcams = store.listWebcamImages();
    const raw = renderTrafficPages(
      readBorderWaitPageInputs(root, now, dist), loadBorderWaitWeatherSnapshot(root), now, dist,
      (crossing) => webcams.has(`${crossing}.jpg`) ? `${SITE_ORIGIN}/og/border-wait/${crossing}.jpg` : undefined,
    );
    const files = Object.keys(raw).map((pathname) => {
      const relative = `${pathname.slice(1)}index.html`;
      const target = path.join(dist, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, raw[pathname]);
      return relative;
    });
    const fileList = path.join(stage, 'files');
    writeFileSync(fileList, files.join('\0'));
    execFileSync(process.execPath, [path.join(root, 'scripts/offload-generated-images-cdn.mjs'), '--files-from', fileList], {
      cwd: stage,
      env: { ...process.env, CDN_BASE },
      stdio: 'inherit',
      timeout: 60_000,
    });
    const html = Object.fromEntries(Object.keys(raw).map((pathname, index) => [
      pathname, readFileSync(path.join(dist, files[index]), 'utf8'),
    ]));
    const publication = planTrafficPublication(commit, snapshotAt, html, previous);
    if (!publication) throw new Error('Traffic collection expired during rendering');
    const { next, objects } = publication;
    const objectsDir = path.join(stage, 'objects');
    mkdirSync(objectsDir);
    for (const [sha256, bytes] of objects) {
      writeFileSync(path.join(objectsDir, path.basename(borderWaitEdgeObjectPath(sha256))), bytes);
    }
    if (objects.size) store.putObjects(objectsDir);
    const file = path.join(stage, 'manifest.json');
    writeFileSync(file, JSON.stringify(next));
    store.putManifest(file);
    // Keep the receipt even when the public check fails after the manifest PUT.
    writeFileSync(receiptFile, JSON.stringify({ ...next, uploadedObjects: objects.size, verified: [] }, null, 2));
    const verified = await verifyCanonicals(next);
    writeFileSync(receiptFile, JSON.stringify({ ...next, uploadedObjects: objects.size, verified }, null, 2));
    const activeList = path.join(stage, 'active.txt');
    writeFileSync(activeList, [...new Set(Object.values(next.pages))].map((sha) => `/${sha}.html`).join('\n'));
    if (!previous || previous.snapshotAt.slice(0, 10) !== snapshotAt.slice(0, 10)) {
      store.pruneObjects(activeList);
    }
    console.log(`[border-wait-html] ${Object.keys(next.pages).length} canonicals, ${objects.size} uploaded objects, ${verified.length} locale probes passed`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((error) => {
    console.error('[border-wait-html]', error);
    process.exitCode = 1;
  });
}
