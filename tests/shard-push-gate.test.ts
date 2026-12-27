// The last check before a section shard's push to main, and what it does when the
// published branch cannot be read. Real publisher, fake local remotes.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MANIFEST_VERSION, PAGE_KINDS } from '../build-plugins/shared/incrementalManifest.mjs';

const ROOT = process.cwd();
type Kind = 'active-job' | 'expired-soft-landing';
/** `kind: null` = published without a manifest entry, like many old addresses. */
type Page = { html: string; kind: Kind | null };
type Pages = Record<string, Page>;
const active = (html: string): Page => ({ html, kind: 'active-job' });
const archived = (html: string): Page => ({ html, kind: 'expired-soft-landing' });
const bare = (html: string): Page => ({ html, kind: null });

let root: string;
let remote: string;
let section: 'uri' | 'zurigo';
let scope: string;

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const head = (): string => git('-C', remote, 'rev-parse', 'main');
const commits = (): string => git('-C', remote, 'rev-list', '--count', 'main');
const service = (file: string): string => git('-C', remote, 'show', `main:${file}`);

/** Published pages by canonical name, whatever the physical layout. */
function published(): Record<string, string> {
  const files = git('-C', remote, 'ls-tree', '-r', '--name-only', 'main', '--', `${scope}/`).split('\n');
  return Object.fromEntries(files.map((file) => [
    file.slice(scope.length + 1).replace(/^_tree\/[^/]+\//, '').replace(/\/?index\.html$/, ''),
    git('-C', remote, 'show', `main:${file}`),
  ]));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-push-gate-'));
  remote = path.join(root, 'remote.git');
  git('init', '--bare', '-q', '-b', 'main', remote);
  // As on GitHub: the publisher's clone has no blobs, and may not fetch them.
  git('-C', remote, 'config', 'uploadpack.allowFilter', 'true');
  useSection('uri');
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function useSection(name: 'uri' | 'zurigo'): void {
  section = name;
  const slugs = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/lib/section-shard-slugs.json'), 'utf8'));
  scope = `en/${slugs[name].en}`;
}

type Push = {
  /** Fields the build manifest has in its footer besides the known ones. */
  footer?: Record<string, unknown>;
  /** Shell snippet run in place of matching git calls; `real` is the real git. */
  gitShim?: (real: string, run: string) => string;
  /** The shard as on GitHub, over HTTPS with a PAT; SSH fails with this text. */
  sshError?: string;
  mode?: string;
  render?: string;
  env?: Record<string, string>;
};

/** One build and its push. */
function push(pages: Pages, { footer = {}, gitShim, sshError, mode = 'delta', render = 'v1', env = {} }: Push = {}) {
  const run = fs.mkdtempSync(path.join(root, 'run-'));
  const dist = path.join(run, 'dist');
  const file = (name: string) => `${scope}/${name ? `${name}/` : ''}index.html`;
  for (const [name, { html }] of Object.entries({ '': bare('section root'), ...pages })) {
    fs.mkdirSync(path.dirname(path.join(dist, file(name))), { recursive: true });
    fs.writeFileSync(path.join(dist, file(name)), html);
  }
  const byKind = Object.fromEntries(PAGE_KINDS.map((kind: string) => [kind, 0]));
  const lines = [JSON.stringify({ type: 'header', manifestVersion: MANIFEST_VERSION, format: 'jsonl', locale: 'en' })];
  for (const kind of ['active-job', 'expired-soft-landing'] as const) {
    lines.push(JSON.stringify({ type: 'kind', kind, templateVersion: `${kind}@1`, sourceVersion: 'input@1', state: 'live' }));
    for (const [name, page] of Object.entries(pages).filter(([, entry]) => entry.kind === kind)) {
      byKind[kind]++;
      lines.push(JSON.stringify({ path: `${scope}/${name}/`, hash: createHash('sha256').update(page.html).digest('hex') }));
    }
  }
  lines.push(JSON.stringify({
    type: 'footer',
    counts: { total: Object.values(byKind).reduce((sum: number, count) => sum + Number(count), 0), byKind },
    ...footer,
    jobsSeoEmitterFingerprint: { 'active-job': `active-${render}`, 'expired-soft-landing': `expired-${render}` },
  }));
  fs.mkdirSync(path.join(run, 'manifest'));
  fs.writeFileSync(path.join(run, 'manifest', 'en.jsonl'), `${lines.join('\n')}\n`);


  // The live layout probe and the layout registry, answered locally.
  const bin = path.join(run, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nprintf "HTTP/2 204\\nx-frontaliere-section-tree-layout: hash-v1\\nx-frontaliere-section: zurigo\\n"\n', { mode: 0o755 });
  if (gitShim) {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n${gitShim(real, run)}\nexec ${real} "$@"\n`, { mode: 0o755 });
  }
  const github = `github.com/valerielinc-ops/frontaliere-${section}-en.git`;
  const gitConfig = path.join(run, 'gitconfig');
  fs.writeFileSync(gitConfig, sshError ? `[url "file://${remote}"]\n\tinsteadOf = https://${github}\n` : '');
  if (sshError) fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\necho '${sshError}' >&2\nexit 255\n`, { mode: 0o755 });
  const fanned = ['ticino', 'zurigo', 'berna'];
  const registry = path.join(run, 'registry.mjs');
  fs.writeFileSync(registry, `console.log(${JSON.stringify(JSON.stringify(fanned))});\n`);
  const layoutStage = path.join(run, 'stage.mjs');
  fs.writeFileSync(layoutStage, `
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
const get = (name) => args[args.indexOf(name) + 1];
const fanned = ${JSON.stringify(fanned)}.includes(get('--section'));
if (fanned && get('--mode') === 'filesystem') {
  execFileSync(process.execPath, ['${ROOT}/scripts/lib/ticino-tree-fanout.mjs', 'fanout', get('--stage') + '/' + get('--sub')]);
}
console.log(JSON.stringify({ decision: fanned ? 'already' : 'keep', moved: 0, sections: ${JSON.stringify(fanned)} }));
`);
  const temp = path.join(run, 'temp');
  fs.mkdirSync(temp);
  const result = spawnSync('bash', ['scripts/lib/push-section-shard.sh', section, 'en', dist], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      [`SHARD_${section.toUpperCase()}_EN_DEPLOY_KEY`]: 'test-deploy-key',
      SHARD_REPO_OVERRIDE: sshError ? `git@${github.replace('/', ':')}` : `file://${remote}`,
      GIT_CONFIG_GLOBAL: gitConfig,
      SHARD_INCREMENTAL_MANIFEST_DIR: path.join(run, 'manifest'),
      RUNNER_TEMP: temp,
      SHARD_PUSH_MODE: mode,
      SHARD_PUSH_RETRY_DELAY: '0',
      GITHUB_SHA: 'abcdef0123456789',
      GITHUB_PAT: sshError ? 'test-pat' : '',
      SHARD_PUSH_PAT: '',
      GIT_TERMINAL_PROMPT: '0',
      SECTION_TREE_LAYOUT_REGISTRY_TOOL: registry,
      SECTION_TREE_LAYOUT_STAGE_TOOL: layoutStage,
      ...env,
    },
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    pushed: fs.existsSync(path.join(temp, `shard-ok-${section}-en`)),
    reason: fs.existsSync(path.join(temp, `shard-fail-reason-${section}-en`))
      ? fs.readFileSync(path.join(temp, `shard-fail-reason-${section}-en`), 'utf8') : '',
  };
}

const FIRST: Pages = {
  job: active('open job'), other: active('other job'),
  old1: archived('closed 1'), old2: archived('closed 2'), old3: archived('closed 3'),
  nude: bare('old address without a record'),
};

function seed(): string {
  const first = push(FIRST);
  expect(first.status, first.output).toBe(0);
  return head();
}

/** Shell for a git call that matches `calls`: fail the first `times` ones. */
const failing = (calls: string, times: number) => (_real: string, run: string) => `case " $* " in ${calls})
  echo x >> '${run}/failed'; if [ "$(wc -l < '${run}/failed')" -le ${times} ]; then echo 'fatal: early EOF' >&2; exit 128; fi;; esac`;
const noBranch = failing('*" ls-remote "*', 99);

/** A clone with one more commit, and the shell that publishes it. */
function otherWriter() {
  const other = path.join(root, 'other');
  git('clone', '-q', `file://${remote}`, other);
  fs.writeFileSync(path.join(other, 'theirs.txt'), 'published meanwhile');
  git('-C', other, 'add', '-A');
  git('-C', other, '-c', 'user.email=o@example.com', '-c', 'user.name=o', 'commit', '-qm', 'other writer');
  return {
    theirs: git('-C', other, 'rev-parse', 'HEAD'),
    land: (real: string) => `${real} -C '${other}' push -q origin HEAD:main >/dev/null 2>&1`,
  };
}

describe('section shard push gate', () => {
  // Written by the builds of December 2026; nothing reads them any more.
  it.each(['uri', 'zurigo'] as const)('publishes over and with manifests that carry the old archive fields (%s)', (name) => {
    useSection(name);
    const scoped = (pages: number) => ({ archive: { rendered: true, pages: { [scope]: pages }, run: '52067347401', sections: { [scope]: pages } } });
    // old2 leaves the archive, old1 changes, a job closes.
    const next: Pages = { job: active('open job, edited'), other: archived('other job, closed'), old1: archived('closed 1, new text'), old3: FIRST.old3, nude: FIRST.nude };
    const trees = [[{}, {}], [scoped(3), scoped(3)], [scoped(3), {}]].map(([before, after]) => {
      fs.rmSync(remote, { recursive: true, force: true });
      git('init', '--bare', '-q', '-b', 'main', remote);
      git('-C', remote, 'config', 'uploadpack.allowFilter', 'true');
      expect(push(FIRST, { footer: before }).status).toBe(0);
      if (before.archive) {
        // Also in the manifest online, whatever wrote it there.
        const other = fs.mkdtempSync(path.join(root, 'online-'));
        git('clone', '-q', `file://${remote}`, other);
        const sidecar = path.join(other, '.deploy-manifest/v1/en.jsonl');
        const lines = fs.readFileSync(sidecar, 'utf8').trimEnd().split('\n');
        lines.push(JSON.stringify({ ...JSON.parse(lines.pop()!), ...before }));
        fs.writeFileSync(sidecar, `${lines.join('\n')}\n`);
        git('-C', other, '-c', 'user.email=o@example.com', '-c', 'user.name=o', 'commit', '-qam', 'fields');
        git('-C', other, 'push', '-q', 'origin', 'HEAD:main');
        expect(service('.deploy-manifest/v1/en.jsonl')).toContain('"archive"');
      }
      const result = push(next, { footer: after });
      expect(result.status, result.output).toBe(0);
      expect(result.output).not.toContain('using full overlay');
      expect(published()).toEqual({
        '': 'section root', job: 'open job, edited', other: 'other job, closed',
        old1: 'closed 1, new text', old3: 'closed 3', nude: 'old address without a record',
      });
      return git('-C', remote, 'rev-parse', 'main^{tree}');
    });
    expect(new Set(trees).size).toBe(1);
  }, 180_000);

  // The clone works, so the shrink guard has its count: a small loss passes it.
  it.each([
    ['delta', 'delta', {}],
    ['full', 'full', {}],
    ['at the history cap', 'delta', { SHARD_HISTORY_CAP: '1' }],
    ['in resumable steps', 'delta', { SHARD_DELTA_RESUME_THRESHOLD: '1' }],
  ] as const)('leaves alone a shard it cloned when the branch cannot be read (%s)', (_, mode, extra) => {
    const before = seed();
    const { old3: _gone, ...smaller } = FIRST;
    for (const pages of [smaller, { ...FIRST, job: active('b') }]) {
      const result = push(pages, { mode, gitShim: noBranch, env: { SHARD_PUSH_VERIFY: '0', ...extra } });
      expect(result.output).toContain('::error::uri-en shard: the published branch could not be read — refusing to replace it');
      expect([result.status, result.pushed, result.reason]).toEqual([1, false, 'the published branch could not be read']);
      expect(head()).toBe(before);
    }
  }, 180_000);

  /** Smaller than what is online: with the count read, the shrink guard would stop it. */
  const PARTIAL: Pages = { job: active('partial build') };
  const noClone = failing('*" clone "*', 99);
  const offline = failing('*" clone "*|*" ls-remote "*', 99);
  /** The delta clones the shard, cannot write its index, and the overlay cannot clone it again. */
  const lostHalfway = (real: string, run: string) => `case " $* " in *" update-index "*) exit 128;; *" clone "*)
  if [ -e '${run}/cloned' ]; then echo 'fatal: early EOF' >&2; exit 128; fi; : > '${run}/cloned';; esac`;

  it.each([
    ['no clone', noClone, 'delta', 'the published tree could not be read'],
    ['no clone', noClone, 'full', 'the published tree could not be read'],
    ['no clone after the delta one', lostHalfway, 'delta', 'the published tree could not be read'],
    ['no clone and no branch', offline, 'delta', 'the published branch could not be read'],
    ['no clone and no branch', offline, 'full', 'the published branch could not be read'],
    ['no file count', failing('*"HEAD:.shard-filecount"*', 99), 'delta', 'the published file count could not be read'],
    ['no file count', failing('*"HEAD:.shard-filecount"*', 99), 'full', 'the published file count could not be read'],
  ] as const)('leaves alone a shard it could not read: %s, %#', (_, gitShim, mode, why) => {
    const before = seed();
    // A complete build is refused too, whatever its manifest says.
    for (const pages of [PARTIAL, { ...FIRST, job: active('b') }]) {
      const result = push(pages, { mode, gitShim, env: { SHARD_PUSH_VERIFY: '0' }, footer: { archive: { rendered: true, pages: { [scope]: 3 } } } });
      expect(result.output).toContain(`::error::uri-en shard: ${why} — refusing to replace it`);
      expect([result.status, result.pushed, result.reason]).toEqual([1, false, why]);
      expect(head()).toBe(before);
    }
  }, 180_000);

  it('leaves alone a shard it cannot read over HTTPS either', () => {
    const before = seed();
    const result = push(PARTIAL, { sshError: 'git@github.com: Permission denied (publickey).', gitShim: noClone });
    expect([result.status, result.pushed, result.reason]).toEqual([1, false, 'the published tree could not be read']);
    expect(head()).toBe(before);
  }, 120_000);

  it('clones again after a passing failure', () => {
    seed();
    const result = push({ ...FIRST, job: active('b') }, { mode: 'full', gitShim: failing('*" clone "*', 2), env: { SHARD_PUSH_VERIFY: '0' } });
    expect(result.status, result.output).toBe(0);
    expect([commits(), published().job]).toEqual(['2', 'b']);
  }, 120_000);

  it('publishes a new shard only when the branch is certainly missing', () => {
    const unsure = push(FIRST, { gitShim: noBranch });
    expect([unsure.status, unsure.pushed, unsure.reason]).toEqual([1, false, 'the published branch could not be read']);
    expect(() => head()).toThrow();
    const first = push(FIRST, { gitShim: noClone });
    expect(first.status, first.output).toBe(0);
    expect([commits(), published().job]).toEqual(['1', 'open job']);
  }, 120_000);

  /** Run `then` at the publisher's nth push; the first three, one whole try, fail. */
  const atPush = (nth: number, then: string) => (_real: string, run: string) => `case " $* " in *" push "*)
  echo x >> '${run}/pushes'; n=$(wc -l < '${run}/pushes'); if [ "$n" -eq ${nth} ]; then ${then}; fi
  if [ "$n" -le 3 ]; then echo 'fatal: the remote end hung up unexpectedly' >&2; exit 128; fi;; esac`;

  it.each([
    ['delta', 1, 'another publication arrived in the meantime'],
    ['full', 1, 'another publication arrived in the meantime'],
    // After the second try has read the branch: the push itself refuses.
    ['delta', 4, 'stale info'],
    ['full', 4, 'stale info'],
  ])('never replaces on its second try a commit that arrived meanwhile (%s, push %i)', (mode, nth, why) => {
    seed();
    const { theirs, land } = otherWriter();
    const result = push({ ...FIRST, job: active('b') }, {
      mode, env: { SHARD_PUSH_VERIFY: '0' }, gitShim: (real, run) => atPush(nth, land(real))(real, run),
    });
    expect(result.output).toContain('flattening to a fresh orphan commit');
    expect(result.output).toContain(why);
    expect([result.status === 0, result.pushed]).toEqual([false, false]);
    expect(head()).toBe(theirs);
  }, 120_000);

  it.each(['delta', 'full'])('tries again when the push failed, or landed and said it failed (%s)', (mode) => {
    seed();
    for (const [text, landed] of [['b', false], ['c', true]] as const) {
      const result = push({ ...FIRST, job: active(text) }, {
        mode, env: { SHARD_PUSH_VERIFY: '0' }, gitShim: (real, run) => atPush(1, landed ? `${real} "$@" >/dev/null 2>&1` : ':')(real, run),
      });
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain('flattening to a fresh orphan commit');
      expect([commits(), published().job]).toEqual(['1', text]);
    }
  }, 120_000);

  it.each([
    'git@github.com: Permission denied (publickey).',
    'ssh: connect to host github.com port 22: Connection timed out',
  ])('reads the shard over HTTPS when the push has to go that way (%s)', (sshError) => {
    seed();
    const next = push({ ...FIRST, job: active('b') }, { sshError });
    expect(next.status, next.output).toBe(0);
    expect(next.output).toContain('pushed via the PAT fallback');
    expect(next.output).not.toContain('could not be read');
    expect(next.output).not.toContain('test-pat ');
    expect(published()).toMatchObject({ job: 'b', old1: 'closed 1' });
  }, 120_000);

  it('uploads nothing when a directory is too large for the remote', () => {
    const before = seed();
    for (const mode of ['delta', 'full']) {
      const result = push({ ...FIRST, job: active('b') }, { mode, env: { SHARD_REMOTE_TREE_REJECT_BYTES: '1' } });
      expect(result.status).toBe(3);
      expect(result.output).toMatch(/refusing push before upload/);
      expect(result.output).not.toMatch(/self-heal/);
      expect(head()).toBe(before);
    }
  }, 180_000);
});
