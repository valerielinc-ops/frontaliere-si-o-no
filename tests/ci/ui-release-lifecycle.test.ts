// @vitest-environment node
/**
 * The real commands of the fast UI publish and the real `_publish_cdn_r2` and
 * `_janitor_cdn_r2` of the full deploy, on one bucket kept in a directory:
 * activation, a deploy that is older, rollback, a deploy that is newer. Only the
 * network ends are fake (rclone, aws, git, fetch).
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildVersionedBootstrap } from '../../build-plugins/versionedCdnAssetsPlugin';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/ci/publish-ui-release.mjs');
const PREP = path.join(ROOT, 'scripts/lib/deploy-it-pages-prep.sh');
const [A, B, C] = ['a', 'b', 'c'].map((letter) => letter.repeat(40));
const NOW = Date.now();
const [OLD, FAST, HELD, NEWER] = [3, 2, 1, 0].map((hours) => String(NOW - hours * 3_600_000));

const FAKE_RCLONE = `
import fs from 'node:fs'; import path from 'node:path';
const withValue = new Set(['--files-from-raw', '--header-upload', '--include', '--max-depth']);
const flags = {}; const args = [];
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (withValue.has(arg)) flags[arg] = process.argv[i += 1];
  else if (arg.startsWith('-')) flags[arg.split('=')[0]] = true;
  else args.push(arg);
}
const local = (p) => (p.startsWith(':s3:') ? path.join(process.env.BUCKET_DIR, p.slice(4).split('/').slice(1).join('/')) : p);
const put = (from, to, name) => {
  const bytes = fs.readFileSync(from);
  if (!flags['--ignore-times'] && fs.existsSync(to) && bytes.equals(fs.readFileSync(to))) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, bytes);
  if (to.startsWith(process.env.BUCKET_DIR)) fs.appendFileSync(process.env.PUT_LOG, path.relative(process.env.BUCKET_DIR, to) + '\\n');
  if (flags['--use-json-log']) console.log(JSON.stringify({ level: 'info', msg: 'Copied (new)', object: name }));
};
const [command, source, target] = args;
if (command === 'cat') {
  const keys = fs.readFileSync(0, 'utf8').trimEnd().split('\\n');
  if (!source.endsWith('/') || flags['--files-from-raw'] !== '-' || !flags['--no-traverse'] || keys.length !== 1) {
    throw new Error('bucket reads must request one exact object without traversing the prefix');
  }
  const file = path.join(local(source), keys[0]);
  if (fs.existsSync(file)) process.stdout.write(fs.readFileSync(file));
}
else if (command === 'copyto') { if (fs.existsSync(local(source))) put(local(source), local(target), path.basename(target)); }
else if (command === 'copy') {
  if (fs.existsSync(source)) for (const entry of fs.readdirSync(source, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isFile()) put(file, path.join(local(target), path.relative(source, file)), path.relative(source, file));
  }
} else if (command === 'deletefile') fs.rmSync(local(source), { force: true });
`;
// The edge: the bucket for the CDN host, one page for the site, a purge that works.
const FAKE_FETCH = `
import fs from 'node:fs'; import path from 'node:path';
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  if (url.hostname === 'api.cloudflare.com') return Response.json({ success: true, result: [{ id: 'zone' }] });
  if (url.hostname === 'frontaliereticino.ch') return new Response('<main class="flex"></main>');
  const file = path.join(process.env.BUCKET_DIR, url.pathname);
  return fs.existsSync(file) ? new Response(fs.readFileSync(file)) : new Response('', { status: 404 });
};
`;

const temporary: string[] = [];
afterAll(() => { for (const dir of temporary) rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-lifecycle-'));
  temporary.push(dir);
  const [bin, bucket] = [path.join(dir, 'bin'), path.join(dir, 'bucket')];
  mkdirSync(bin);
  writeFileSync(path.join(dir, 'rclone.mjs'), FAKE_RCLONE);
  writeFileSync(path.join(dir, 'fetch.mjs'), FAKE_FETCH);
  const stubs: Record<string, string> = {
    rclone: `exec "$REAL_NODE" "${dir}/rclone.mjs" "$@"`,
    // Commit letters are in order: a is an ancestor of b, b of c.
    git: 'case "$*" in *"merge-base --is-ancestor"*) base="${@: -2:1}"; [[ "$base" < "${@: -1}" ]] ;; esac',
    aws: 'case "$*" in *"s3 cp"*) cat "$BUCKET_DIR/assets/index-entry.js" ;; *) echo "[]" ;; esac',
    node: 'case "$1" in *check-house-ad-images.mjs|*job-canon-affected-files.mjs|*-handshake.mjs|*cf-purge-cache.mjs) exit 0 ;; esac; exec "$REAL_NODE" "$@"',
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  symlinkSync(path.join(ROOT, 'scripts'), path.join(dir, 'scripts'), 'dir');
  const env = {
    PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: dir, RUNNER_TEMP: dir, BUCKET_DIR: bucket, PUT_LOG: path.join(dir, 'puts.log'),
    REAL_NODE: process.execPath, R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_S3_ENDPOINT: 'https://r2.invalid', R2_BUCKET: 'bkt',
    CF_API_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_REF: 'refs/heads/main',
  };
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
  };
  const run = (command: string, args: string[], extra: Record<string, string>) => {
    try {
      return { code: 0, out: execFileSync(command, args, { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }) };
    } catch (error) {
      const failed = error as { status?: number; stdout?: string; stderr?: string };
      return { code: failed.status ?? -1, out: `${failed.stdout}${failed.stderr}` };
    }
  };
  const release = (root: string, id: string, sha: string, publisher = '') => {
    write(`${root}/assets/index-entry.js`, buildVersionedBootstrap('https://cdn.frontaliereticino.ch', id, { modules: [], routeChunks: ['App.js'] }, { sourceSha: sha, publisher }));
    write(`${root}/assets/index.css`, `.flex{display:flex;order:${id}}`);
    write(`${root}/assets/registry.js`, 'const p=[];export{p as ARTICLES}');
    write(`${root}/assets/releases/${id}/index-entry.js`, 'import{ARTICLES}from"../../registry.js";');
  };
  const ui = (command: string, extra: Record<string, string> = {}) =>
    run(process.execPath, [SCRIPT, command], { NODE_OPTIONS: `--import=${path.join(dir, 'fetch.mjs')}`, ...extra });
  return {
    read: (key: string) => (existsSync(path.join(bucket, key)) ? readFileSync(path.join(bucket, key), 'utf8') : null),
    live: () => /RELEASE_ID="(\d+)"/.exec(readFileSync(path.join(bucket, 'assets/index-entry.js'), 'utf8'))?.[1],
    css: () => /order:(\d+)/.exec(readFileSync(path.join(bucket, 'assets/index.css'), 'utf8'))?.[1],
    puts: () => (existsSync(env.PUT_LOG) ? readFileSync(env.PUT_LOG, 'utf8').split('\n').filter(Boolean) : []),
    files: () => readdirSync(bucket, { recursive: true }).map(String).filter((name) => statSync(path.join(bucket, name)).isFile()).sort(),
    deploy: (id: string, sha: string) => {
      const stage = `stage-${id}`;
      release(stage, id, sha);
      write(`${stage}/index.html`, '<!doctype html>');
      write(`${stage}/job-canon/releases/${id}/ab.json`, '{}');
      return run('bash', ['-c', `source "${PREP}" && _publish_cdn_r2 "$1" 2>&1`, '_', path.join(dir, stage)], { DEPLOY_BUILD_ID: id });
    },
    janitor: (id: string, apply: boolean) =>
      run('bash', ['-c', `source "${PREP}" && _janitor_cdn_r2 "$1" ${apply ? 'apply' : 'dry-run'}`, '_', path.join(dir, `stage-${id}`)], apply ? { R2_JANITOR_APPLY: '1' } : {}),
    activate: (id: string, sha: string, base: string, extra = {}) => {
      release('dist', id, sha, 'ui-fast-publish');
      // What the `publish` command has already done at this point.
      cpSync(path.join(dir, 'dist/assets/releases', id), path.join(bucket, 'assets/releases', id), { recursive: true });
      return ui('activate', { DEPLOY_BUILD_ID: id, GITHUB_SHA: sha, UI_BASE_RELEASE_ID: base, ...extra });
    },
    rollback: (id: string) => ui('rollback', { ROLLBACK_RELEASE: id }),
  };
}

describe('fast UI publish and full deploy on the same bucket', () => {
  it('activate, older deploy, rollback, newer deploy', () => {
    const cdn = setup();
    expect(cdn.deploy(OLD, A)).toMatchObject({ code: 0 });
    expect([cdn.live(), cdn.css()]).toEqual([OLD, OLD]);

    const activated = cdn.activate(FAST, B, OLD);
    expect(activated.code, activated.out).toBe(0);
    expect(activated.out).toContain(`-f rollback_release=${FAST}`);
    expect([cdn.live(), cdn.css()]).toEqual([FAST, FAST]);
    expect(cdn.read('cdn-build-id.txt')).toBe(OLD);
    expect(cdn.read('ui-fast-publish/swap.json')).toBeNull();

    // Older source, newer build id: everything is published except the live pair.
    const held = cdn.deploy(HELD, A);
    expect(held.code, held.out).toBe(0);
    expect(held.out).toContain('Fast UI release kept live');
    expect([cdn.live(), cdn.css()]).toEqual([FAST, FAST]);
    expect(cdn.read('cdn-build-id.txt')).toBe(HELD);
    expect(cdn.read('cdn-publish-complete-id.txt')).toBe(cdn.read('cdn-publish-start-id.txt'));
    expect(cdn.read(`assets/releases/${HELD}/index-entry.js`)).not.toBeNull();
    // The stage of that deploy does not know the live release: nothing may be deleted.
    expect(cdn.janitor(HELD, true).out).toContain(`live release ${FAST} is not in`);

    const undone = cdn.rollback(FAST);
    expect(undone.code, undone.out).toBe(0);
    expect([cdn.live(), cdn.css()]).toEqual([OLD, OLD]);
    expect(cdn.rollback(FAST)).toMatchObject({ code: 1 });
    expect(cdn.live()).toBe(OLD);

    expect(cdn.deploy(NEWER, C).out).not.toContain('::warning title=Fast UI');
    expect([cdn.live(), cdn.css()]).toEqual([NEWER, NEWER]);
    expect(cdn.janitor(NEWER, true).out).toContain('nothing to prune');
  }, 120_000);

  it('refuses to activate over a newer, unnamed or changed release, and from a branch', () => {
    const cdn = setup();
    cdn.deploy(OLD, B);
    const before = cdn.files();
    expect(cdn.activate(FAST, A, OLD).out).toMatch(/cannot show that .* contains the live release/);
    expect(cdn.activate(FAST, C, HELD).out).toMatch(/live release changed/);
    expect(cdn.activate(FAST, C, OLD, { GITHUB_REF: 'refs/heads/x' }).out).toMatch(/from main only/);
    expect(cdn.activate(FAST, C, OLD, { CF_API_TOKEN: '' }).out).toMatch(/CF_API_TOKEN is not set/);
    expect(cdn.live()).toBe(OLD);
    expect(cdn.files()).toEqual([...before, `assets/releases/${FAST}/index-entry.js`].sort());

    const unnamed = setup();
    unnamed.deploy(OLD, '');
    expect(unnamed.activate(FAST, B, OLD).out).toMatch(/does not name its commit/);
    expect(unnamed.live()).toBe(OLD);
  }, 60_000);

  it('without a fast release the deploy writes its own files and nothing else', () => {
    const cdn = setup();
    expect(cdn.deploy(OLD, A).code).toBe(0);
    expect(cdn.puts().filter((key) => key.startsWith('ui-fast-publish/'))).toEqual([]);
    expect(cdn.files()).toEqual([
      'assets/index-entry.js', 'assets/index.css', 'assets/registry.js', `assets/releases/${OLD}/index-entry.js`,
      'cdn-build-id.txt', 'cdn-publish-complete-id.txt', 'cdn-publish-start-id.txt', 'index.html',
      `job-canon/releases/${OLD}/ab.json`, 'purge-ledger/assets.json',
    ]);
    const puts = cdn.puts();
    expect(puts.indexOf('assets/index-entry.js')).toBeGreaterThan(puts.indexOf(`assets/releases/${OLD}/index-entry.js`));
    expect(puts.indexOf('assets/index-entry.js')).toBeGreaterThan(puts.indexOf('assets/index.css'));
  }, 60_000);
});
