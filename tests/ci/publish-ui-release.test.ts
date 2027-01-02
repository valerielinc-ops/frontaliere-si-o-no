// @vitest-environment node
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import {
  assertAdditiveKeys,
  isAdditiveKey,
  judgeProtectedKeys,
  LIVE_CACHE_CONTROL,
  parseOverlay,
  pickSnapshot,
  planRelease,
  PROTECTED_KEYS,
  readSwapPreflight,
  uploadArgs,
  verifyRelease,
} from '../../scripts/ci/publish-ui-release.mjs';
import { previousKeys, START_MARKER_KEY, SWAP_KEY } from '../../scripts/ci/ui-release-swap.mjs';
import { RC_TO_ENV } from '../../scripts/load-rc-env.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const ID = '1790000000000';
const CDN = 'https://cdn.frontaliereticino.ch/assets/';
const RELEASE = `${CDN}releases/${ID}/`;

const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function assetsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-release-test-'));
  temporary.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

const loaderName = (content: string) => `gtag-init-${createHash('sha256').update(content).digest('hex').slice(0, 12)}.js`;

describe('swap preflight reads', () => {
  const key = 'assets/index-entry.js';
  const timeout = () => new Error('rclone cat failed (ETIMEDOUT)', { cause: { code: 'ETIMEDOUT' } });

  it('recovers one timeout and identifies the phase and object in the log', async () => {
    const read = vi.fn().mockImplementationOnce(() => { throw timeout(); }).mockReturnValue('bootstrap');
    const wait = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();
    await expect(readSwapPreflight(read, 'activate', key, wait, log)).resolves.toBe('bootstrap');
    expect(read.mock.calls).toEqual([[key], [key]]);
    expect(wait.mock.calls).toEqual([[1_000]]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`activate preflight could not read ${key}`));
  });

  it.each([
    ['aborts after two preflight timeouts without writing', 'timeout'],
    ['finishes slow preflight reads and keeps the swap reads bounded', 'slow'],
  ])('rollback %s', (_description, mode) => {
    const dir = assetsDir({
      'timeout-rclone.mjs': `import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const spawn = childProcess.spawnSync;
childProcess.spawnSync = (command, args, options) => {
  if (command !== 'rclone') return spawn(command, args, options);
  appendFileSync(process.env.RCLONE_CALLS, JSON.stringify({
    args, input: options.input, timeout: options.timeout, ioTimeout: process.env.RCLONE_TIMEOUT,
  }) + '\\n');
  const success = (stdout = '') => ({ status: 0, stdout });
  const timeout = () => ({ error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), status: null });
  if (args[0] !== 'cat') return success();
  if (process.env.RCLONE_TEST_MODE === 'timeout' || options.timeout < 26_000) return timeout();
  if (options.input.trim().includes('/previous/') && options.input.trim().endsWith('/index-entry.js')) {
    return success('/* FRONTALIERE_VERSIONED_CDN_BOOTSTRAP */\\nconst FRONTALIERE_RELEASE_ID="123";');
  }
  return success('present');
};
syncBuiltinESMExports();
`,
    });
    const calls = path.join(dir, 'calls.jsonl');
    const result = spawnSync(process.execPath, [
      '--import', path.join(dir, 'timeout-rclone.mjs'),
      path.join(ROOT, 'scripts/ci/publish-ui-release.mjs'), 'rollback',
    ], {
      cwd: ROOT, encoding: 'utf8', timeout: 10_000,
      env: {
        ...process.env,
        GITHUB_REF: 'refs/heads/main',
        ROLLBACK_RELEASE: ID,
        CF_API_TOKEN: 'test',
        R2_ACCESS_KEY_ID: 'test',
        R2_SECRET_ACCESS_KEY: 'test',
        R2_S3_ENDPOINT: 'https://example.invalid',
        R2_BUCKET: 'test-bucket',
        RCLONE_CALLS: calls,
        RCLONE_TEST_MODE: mode,
        TMPDIR: dir,
        TEMP: dir,
        TMP: dir,
      },
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    const attempts: { args: string[]; input?: string; timeout: number; ioTimeout: string }[] = readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const { bootstrap, stylesheet } = previousKeys(ID);
    const expectPreflightRead = (attempt: typeof attempts[number], key: string) => {
      expect(attempt.args).toEqual(['cat', ':s3:test-bucket/', '--files-from-raw', '-', '--no-traverse']);
      expect(attempt.input).toBe(`${key}\n`);
      expect(attempt.ioTimeout).toMatch(/^\d+s$/);
      expect(attempt.timeout).toBeGreaterThan(Number.parseInt(attempt.ioTimeout, 10) * 1_000);
    };
    if (mode === 'timeout') {
      expect(result.stderr).toMatch(/rollback preflight could not read .*\(attempt 2\).*ETIMEDOUT/);
      expect(attempts).toHaveLength(2);
      expectPreflightRead(attempts[0], bootstrap);
      expectPreflightRead(attempts[1], bootstrap);
    } else {
      expect(result.stderr).toMatch(/rclone cat failed \(ETIMEDOUT\)/);
      expect(attempts).toHaveLength(6);
      expectPreflightRead(attempts[0], bootstrap);
      expectPreflightRead(attempts[1], stylesheet);
      expectPreflightRead(attempts[2], 'assets/releases/123/index-entry.js');
      expect(attempts[3].args).toEqual(expect.arrayContaining(['copyto', `:s3:test-bucket/${SWAP_KEY}`]));
      expect(attempts[4]).toMatchObject({ input: `${START_MARKER_KEY}\n`, timeout: 25_000 });
      expect(attempts[5].args).toEqual(expect.arrayContaining(['deletefile', `:s3:test-bucket/${SWAP_KEY}`]));
    }
  });

  it('rejects permanent failures immediately', async () => {
    const read = vi.fn(() => { throw new Error('permission denied'); });
    const wait = vi.fn();
    await expect(readSwapPreflight(read, 'activate', key, wait)).rejects.toThrow('permission denied');
    expect(read).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });
});

describe('additive keys', () => {
  it('accepts only this release and content-addressed names', () => {
    for (const key of [
      `assets/releases/${ID}/index-entry.js`,
      `assets/releases/${ID}/index.css`,
      'assets/gtag-init-0123456789ab.js',
      'assets/layers-BWBAp2CZ.png',
    ]) expect(isAdditiveKey(key, ID), key).toBe(true);
  });

  it('refuses every shared key, stable alias, other release and path trick', () => {
    for (const key of [
      ...PROTECTED_KEYS,
      'index.html',
      'purge-ledger/assets.json',
      'assets/App.js',
      'assets/vendor-calendar.js',
      'assets/some-calendar.css',
      'assets/gtag-init.js',
      'assets/blog-articles-data.js',
      'assets/releases/1780000000000/App.js',
      `assets/releases/${ID}`,
      `assets/releases/${ID}/`,
      `assets/releases/${ID}/../../index-entry.js`,
      `assets/releases/${ID}/.hidden`,
      `/assets/releases/${ID}/App.js`,
      `data/releases/${ID}/App.js`,
    ]) expect(isAdditiveKey(key, ID), key).toBe(false);
    expect(isAdditiveKey('assets/releases//App.js', '')).toBe(false);
    expect(() => assertAdditiveKeys([`assets/releases/${ID}/App.js`, 'assets/index.css'], ID)).toThrow(/assets\/index\.css/);
  });

  it('writes with a copy that neither deletes nor replaces', () => {
    const args = uploadArgs({ assetsDir: '/dist/assets', bucket: 'b', listFile: '/list' });
    expect(args.slice(0, 5)).toEqual(['copy', '/dist/assets', ':s3:b/assets', '--files-from-raw', '/list']);
    expect(args).toContain('--ignore-existing');
    expect(args.join(' ')).not.toMatch(/ignore-times|delete|sync/);
  });
});

describe('release plan', () => {
  it('takes the release and its hashed files, leaving every stable alias behind', () => {
    const loader = 'console.log(1)';
    const dir = assetsDir({
      'index-entry.js': 'bootstrap',
      'index.css': 'body{}',
      'App.js': 'export {}',
      'gtag-init.js': loader,
      [loaderName(loader)]: loader,
      'layers-BWBAp2CZ.png': 'png',
      'unused-CWBAp2CZ.png': 'png',
      [`releases/${ID}/index-entry.js`]: 'import "./App.js";',
      [`releases/${ID}/App.js`]: 'export {}',
      [`releases/${ID}/map.css`]: `.a{background:url(${CDN}layers-BWBAp2CZ.png)}`,
    });
    expect(planRelease({ assetsDir: dir, buildId: ID }).keys).toEqual([
      `assets/releases/${ID}/App.js`,
      `assets/releases/${ID}/index-entry.js`,
      `assets/releases/${ID}/map.css`,
      `assets/${loaderName(loader)}`,
      'assets/layers-BWBAp2CZ.png',
    ]);
  });

  it('leaves the retired vendor tag to the full deploy instead of failing on its frozen names', () => {
    const dir = assetsDir({
      [`releases/${ID}/index-entry.js`]: '',
      'partnerize-tag.js': 'inert',
      'partnerize-tag-bd99f75355f6.js': 'inert',
    });
    expect(planRelease({ assetsDir: dir, buildId: ID }).keys).toEqual([`assets/releases/${ID}/index-entry.js`]);
  });

  it('stops on a loader whose bytes do not match its name, and on a missing release', () => {
    const entry = { [`releases/${ID}/index-entry.js`]: '' };
    expect(() => planRelease({ assetsDir: assetsDir({ ...entry, 'gtag-init-0123456789ab.js': 'x' }), buildId: ID })).toThrow(/content hash/);
    expect(() => planRelease({ assetsDir: assetsDir({ 'index-entry.js': '' }), buildId: ID })).toThrow(/no index-entry\.js/);
  });
});

describe('import verification', () => {
  const plan = {
    buildId: ID,
    hashed: [],
    keys: [],
    sources: new Map([
      ['index-entry.js', 'import { a } from "./App.js";'],
      ['App.js', 'import { posts } from "../../blog-articles-data.js";\nconst b=()=>import("../../uno.it.js");\nexport { b as a };'],
    ]),
  };
  const cdn = (answers: Record<string, { status: number; body?: string }>) => async (url: string) => answers[url] ?? { status: 404 };
  const good = {
    [`${RELEASE}index-entry.js`]: { status: 200 },
    [`${RELEASE}App.js`]: { status: 200 },
    [`${CDN}blog-articles-data.js`]: { status: 200, body: 'const p=[];\nexport { p as posts };' },
  };

  it('passes when every import answers 200 and exports what is imported', async () => {
    const result = await verifyRelease({ plan, listBodyLeaves: () => ['uno.it.js'], observeImpl: cdn(good) });
    expect(result).toEqual({ failures: [], checkedUrls: 3, checkedBodies: 1 });
  });

  it('names a release file, a stable leaf, an article body or an export that is missing', async () => {
    const verify = async (answers: Record<string, { status: number; body?: string }>, bodies = ['uno.it.js']) =>
      (await verifyRelease({ plan, listBodyLeaves: () => bodies, observeImpl: cdn(answers) })).failures.join('\n');
    expect(await verify({ ...good, [`${RELEASE}App.js`]: { status: 404 } })).toContain(`${RELEASE}App.js answered 404`);
    expect(await verify({ ...good, [`${CDN}blog-articles-data.js`]: { status: 503 } })).toContain('blog-articles-data.js answered 503');
    expect(await verify(good, [])).toContain('assets/uno.it.js is not in the bucket');
    expect(await verify({ ...good, [`${CDN}blog-articles-data.js`]: { status: 200, body: 'export { p as other };' } })).toContain('imports posts, absent from');
  });
});

describe('shared keys', () => {
  const idle = {
    'assets/index-entry.js': 'release 1780000000000',
    'assets/index.css': 'css',
    'cdn-build-id.txt': '1780000000000',
    'cdn-publish-start-id.txt': '1',
    'cdn-publish-complete-id.txt': '1',
  };

  it('blames this run for a change no deploy announced, and for any change naming the release', () => {
    expect(judgeProtectedKeys(idle, { ...idle }, ID).blamed).toEqual([]);
    expect(judgeProtectedKeys(idle, { ...idle, 'assets/index.css': 'new' }, ID).blamed).toEqual(['assets/index.css']);
    const announced = { ...idle, 'cdn-publish-start-id.txt': '2', 'assets/index-entry.js': `release ${ID}` };
    expect(judgeProtectedKeys(idle, announced, ID).blamed).toEqual(['assets/index-entry.js']);
  });

  it('does not blame it for a deploy that published meanwhile', () => {
    const after = { ...idle, 'cdn-publish-start-id.txt': '2', 'assets/index.css': 'new', 'cdn-build-id.txt': '1785000000000' };
    expect(judgeProtectedKeys(idle, after, ID)).toMatchObject({ blamed: [], deployWindow: true });
  });
});

describe('deploy snapshot', () => {
  const artifact = (id: number, extra = {}) => ({
    name: 'prepared-snapshot',
    expired: false,
    created_at: `2026-12-2${id}T00:00:00Z`,
    workflow_run: { id, head_branch: 'main', head_repository_id: 1, repository_id: 1 },
    ...extra,
  });
  const sha = 'a'.repeat(40);
  const run = (id: number, file = 'deploy.yml') => ({ id, path: `.github/workflows/${file}`, event: 'schedule', head_sha: sha });

  it('uses the newest live artifact produced by deploy.yml on main', () => {
    const fork = { workflow_run: { id: 4, head_branch: 'main', head_repository_id: 2, repository_id: 1 } };
    const picked = pickSnapshot(
      [artifact(1), artifact(2), artifact(3), artifact(4, fork), artifact(5, { expired: true })],
      (id: number) => run(id, id === 3 ? 'deploy-matrix-experiment.yml' : 'deploy.yml'),
    );
    expect(picked).toMatchObject({ runId: '2', sha });
    expect(pickSnapshot([artifact(3)], (id: number) => run(id, 'other.yml'))).toBeNull();
  });

  it('separates the files to restore from HEAD from those HEAD deleted', () => {
    expect(parseOverlay('M\0data/a b.ts\0D\0data/old.json\0A\0data/new.json\0')).toEqual({
      restore: ['data/a b.ts', 'data/new.json'],
      remove: ['data/old.json'],
    });
    expect(parseOverlay('')).toEqual({ restore: [], remove: [] });
  });
});

describe('ui-fast-publish.yml', () => {
  const load = (name: string) => YAML.parse(readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8'));
  const workflow = load('ui-fast-publish.yml');
  type Step = { name: string; run?: string; if?: string; with?: Record<string, unknown> };
  const steps = workflow.jobs.release.steps as Step[];
  const indexOf = (run: string) => steps.findIndex((step) => step.run?.includes(run));

  it('goes live only when asked, after the upload, and rolls back without building', () => {
    expect(workflow.on.workflow_dispatch.inputs.activate).toMatchObject({ type: 'boolean', default: false });
    expect(workflow.on.workflow_dispatch.inputs.rollback_release.default).toBe('');
    expect(steps[indexOf('publish-ui-release.mjs activate')].if).toBe('inputs.activate');
    expect(indexOf('publish-ui-release.mjs activate')).toBeGreaterThan(indexOf('publish-ui-release.mjs publish'));
    expect(workflow.jobs.release.if).toBe("inputs.rollback_release == ''");
    // The branch is checked here, before any step can load a credential.
    expect(workflow.jobs.rollback.if).toBe("inputs.rollback_release != '' && github.ref == 'refs/heads/main'");
    expect(workflow.jobs.rollback.steps.at(-1).run).toBe('node scripts/ci/publish-ui-release.mjs rollback');
    // From another branch the run must go red, not skip every job and pass.
    expect(workflow.jobs['rollback-refused'].if).toBe("inputs.rollback_release != '' && github.ref != 'refs/heads/main'");
    expect(workflow.jobs['rollback-refused'].steps.at(-1).run).toContain('exit 1');
  });

  it('gives the build every bundled Remote Config value and no credential', () => {
    const scopes = steps.map((step) => /load-rc-env\.mjs\s+--only-env=(\S+)/.exec(step.run ?? '')?.[1]?.split(','));
    const [bundle, publish] = scopes.filter((scope) => scope !== undefined);
    // Vite inlines VITE_ names only: a new one mapped from Remote Config must be added here.
    const inlined = Object.values(RC_TO_ENV).flat().filter((name) => name.startsWith('VITE_'));
    expect(bundle).toEqual(expect.arrayContaining(inlined));
    expect(bundle!.filter((name) => /^(?:R2|CF)_|SECRET|TOKEN|PAT$/.test(name))).toEqual([]);
    expect(scopes.indexOf(publish)).toBeGreaterThan(indexOf('build:ci:stage'));
    expect(steps.filter((step) => /load-rc-env\.mjs(?!\s+--only-env=)/.test(step.run ?? ''))).toEqual([]);
  });

  it('leaves no git credentials in its checkouts', () => {
    const checkouts = [...steps, ...workflow.jobs.rollback.steps as Step[]].filter((step) => step.name.startsWith('Checkout'));
    expect(checkouts.map((step) => step.with?.['persist-credentials'])).toEqual([false, false]);
  });

  it('checks the same rclone archive in every script that installs it', () => {
    const read = (file: string) => readFileSync(path.join(ROOT, 'scripts', file), 'utf8');
    const pinned = read('ci/install-pinned-rclone.sh');
    const version = /^VERSION=(\S+)$/m.exec(pinned)![1];
    const sha = /^SHA256=([0-9a-f]{64})$/m.exec(pinned)![1];
    for (const file of ['lib/upload-cdn-file.sh', 'lib/upload-cdn-json-dir.sh']) {
      const source = read(file);
      expect(source, file).toContain(`https://downloads.rclone.org/${version}/rclone-${version}-linux-amd64.zip`);
      expect(source, file).toContain(`echo "${sha}  $install_dir/rclone.zip" | sha256sum -c -`);
      expect(source, file).toContain('flock -x "$rclone_lock_fd"');
      expect(source, file).toContain('mktemp -d "$rtmp/rclone-install.XXXXXX"');
    }
    const deployPrep = read('lib/deploy-it-pages-prep.sh');
    expect(deployPrep).toContain('flock -x "$rclone_lock_fd"');
    expect(deployPrep).toContain('mktemp -d "$rtmp/rclone-install.XXXXXX"');
  });

  it('upload-cdn-file.sh fails on a wrong rclone archive and only skips when the host is down', () => {
    const dir = assetsDir({ 'a.json': '{}' });
    const stub = (name: string, body: string) => writeFileSync(path.join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    stub('curl', '[ "$CURL_FAILS" = 1 ] && exit 6; while [ $# -gt 0 ]; do [ "$1" = -o ] && echo tampered > "$2"; shift; done');
    stub('sha256sum', 'read -r want file; [ "$(cat "$file")" != tampered ]');
    const upload = (curlFails: string) => spawnSync('/bin/bash', [path.join(ROOT, 'scripts/lib/upload-cdn-file.sh'), path.join(dir, 'a.json'), 'data/a.json'], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:/usr/bin:/bin`, RUNNER_TEMP: dir, CURL_FAILS: curlFails,
        R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_S3_ENDPOINT: 'https://r2.invalid', R2_BUCKET: 'b',
      },
    });
    const wrong = upload('0');
    expect([wrong.status, wrong.stdout]).toEqual([1, expect.stringContaining('does not match its sha256')]);
    const down = upload('1');
    expect([down.status, down.stdout]).toEqual([0, expect.stringContaining('skipping CDN upload')]);
  });

  it.skipIf(spawnSync('/bin/bash', ['-c', 'command -v flock >/dev/null 2>&1']).status !== 0)(
    'parallel single-file uploads share one complete rclone install',
    async () => {
      const dir = assetsDir({});
      const bin = path.join(dir, 'bin');
      mkdirSync(bin, { recursive: true });
      const downloads = path.join(dir, 'downloads.log');
      writeFileSync(downloads, '');
      const stub = (name: string, body: string) => writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      stub('curl', `
printf 'download\\n' >> "$STUB_DOWNLOADS"
output=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = '-o' ]; then output="$2"; shift 2; else shift; fi
done
sleep 0.15
printf 'archive bytes' > "$output"
`);
      stub('sha256sum', 'read -r _ file; [ "$(cat "$file")" = "archive bytes" ]');
      stub('unzip', `
destination=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = '-d' ]; then destination="$2"; shift 2; else shift; fi
done
mkdir -p "$destination"
cat > "$destination/rclone" <<'RCLONE'
#!/bin/bash
exit 0
RCLONE
chmod +x "$destination/rclone"
`);

      const children = Array.from({ length: 8 }, (_, index) => {
        const file = path.join(dir, `asset-${index}.json`);
        writeFileSync(file, '{}');
        const child = spawn('/bin/bash', [path.join(ROOT, 'scripts/lib/upload-cdn-file.sh'), file, `data/asset-${index}.json`], {
          cwd: ROOT,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            PATH: `${bin}:${process.env.PATH ?? ''}`,
            RUNNER_TEMP: dir,
            STUB_DOWNLOADS: downloads,
            R2_ACCESS_KEY_ID: 'k',
            R2_SECRET_ACCESS_KEY: 's',
            R2_S3_ENDPOINT: 'https://r2.invalid',
            R2_BUCKET: 'b',
          },
        });
        let stdout = '';
        let stderr = '';
        child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
        child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
        const result = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
          child.once('close', (code) => resolve({ code, stdout, stderr }));
        });
        return result;
      });

      const results = await Promise.all(children);
      for (const result of results) {
        expect(result.code, result.stderr).toBe(0);
        expect(result.stdout).toContain('✅ uploaded');
      }
      expect(readFileSync(downloads, 'utf8').trim().split('\n')).toHaveLength(1);
      expect(readFileSync(path.join(dir, 'rclone-bin/rclone'), 'utf8')).toContain('exit 0');
    },
  );

  it('gives the live pair the cache policy of the full deploy', () => {
    const prep = readFileSync(path.join(ROOT, 'scripts/lib/deploy-it-pages-prep.sh'), 'utf8');
    expect(prep).toContain(`_r2_sync 420 "$stage/assets" assets "${LIVE_CACHE_CONTROL}"`);
    expect(prep).toContain(`_r2_sync 120 "$_bootstrap_asset_stage" assets "${LIVE_CACHE_CONTROL}"`);
  });

  it('is manual only, read-only on GitHub and outside the deploy lock', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(workflow.concurrency.group).toBe('ui-fast-publish');
    expect(JSON.stringify(workflow.jobs)).not.toMatch(/it-cdn-assets-publish|cf-purge|purge-changed-cdn-assets|deploy-it-pages-prep/);
  });

  it('freezes the VITE_ article ad variant exactly as the deploy does', () => {
    const name = 'Freeze article-detail ATF ad input before SSG';
    const deployed = load('deploy.yml').jobs['build-locale'].steps.find((step: { name?: string }) => step.name === name);
    expect(deployed.run).toBeTruthy();
    expect(steps.find((step) => step.name === name)?.run).toBe(deployed.run);
  });
});
