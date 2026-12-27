// Real publisher (scripts/lib/push-section-shard.sh) against fake local remotes,
// for shards that keep archive pages the build did not render.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect } from 'vitest';

import { MANIFEST_VERSION, PAGE_KINDS } from '../../build-plugins/shared/incrementalManifest.mjs';
import { readArchiveNotices } from '../../scripts/ci/report-shard-push-failure.mjs';
import { describeRetainedList } from '../../scripts/ci/shard-retained.mjs';

export const ROOT = process.cwd();
export type Kind = 'active-job' | 'expired-soft-landing';
/** `kind: null` = published without a manifest entry, like many old addresses. */
export type Page = { html: string; kind: Kind | null };
export type Pages = Record<string, Page>;
export const active = (html: string): Page => ({ html, kind: 'active-job' });
export const archived = (html: string): Page => ({ html, kind: 'expired-soft-landing' });
export const bare = (html: string): Page => ({ html, kind: null });

export let root: string;
export let remote: string;
export let section: 'uri' | 'zurigo';
export let scope: string;

export const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
export const head = (): string => git('-C', remote, 'rev-parse', 'main');
export const commits = (): string => git('-C', remote, 'rev-list', '--count', 'main');
export const service = (file: string): string => git('-C', remote, 'show', `main:${file}`);

/** Published pages by canonical name, whatever the physical layout. */
export function published(): Record<string, string> {
  const files = git('-C', remote, 'ls-tree', '-r', '--name-only', 'main', '--', `${scope}/`).split('\n');
  // One process for all of them: `<sha> blob <size>`, the text, a newline.
  let left = execFileSync('git', ['-C', remote, 'cat-file', '--batch'], { input: files.map((file) => `main:${file}\n`).join('') });
  return Object.fromEntries(files.map((file) => {
    const start = left.indexOf('\n') + 1;
    const end = start + Number(left.subarray(0, start).toString().split(' ')[2]);
    const text = left.subarray(start, end).toString().trim();
    left = left.subarray(end + 1);
    return [file.slice(scope.length + 1).replace(/^_tree\/[^/]+\//, '').replace(/\/?index\.html$/, ''), text];
  }));
}

/** A bare remote for every test, emptied after it. */
export function useShard(): void {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-retained-'));
    remote = path.join(root, 'remote.git');
    newRemote();
    useSection('uri');
  });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); }, 60_000);
}

function newRemote(): void {
  git('init', '--bare', '-q', '-b', 'main', remote);
  // As on GitHub: the publisher's clone has no blobs, and may not fetch them.
  git('-C', remote, 'config', 'uploadpack.allowFilter', 'true');
}

export function useSection(name: 'uri' | 'zurigo'): void {
  section = name;
  const slugs = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/lib/section-shard-slugs.json'), 'utf8'));
  scope = `en/${slugs[name].en}`;
}

export type Push = {
  retained?: string[];
  written?: string[];
  dropped?: string[];
  list?: string | null;
  /** What the build manifest says about the list; `false` = nothing. */
  declared?: false | { sha256: string; retained: number };
  /** Archive pages the build says it rendered: `true` = the right number. */
  rendered?: boolean | number;
  /** With a list: archive pages the build says it wrote here, all there are. */
  whole?: number;
  /** The complete build this one is or, with a list, relies on. */
  run?: string;
  /** Shell snippet run in place of matching git calls; `real` is the real git. */
  gitShim?: (real: string, run: string) => string;
  /** The shard as on GitHub, over HTTPS with a PAT; SSH fails with this text. */
  sshError?: string;
  mode?: string;
  render?: string;
  env?: Record<string, string>;
};

/** One build and its push. Without `retained` & co. the option is off. */
export function push(pages: Pages, { retained, written, dropped, list, declared, rendered, whole, run: archiveRun, gitShim, sshError, mode = 'delta', render = 'v1', env = {} }: Push = {}) {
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
  const listed = retained || written || dropped || list !== undefined;
  if (listed) {
    fs.mkdirSync(path.join(run, 'retained'));
    const rows = [
      ...(retained ?? []).map((name) => `R\t${file(name)}`),
      ...(written ?? []).map((name) => `W\t${file(name)}`),
      ...(dropped ?? []).map((name) => `D\t${file(name)}`),
    ];
    const text = list ?? [
      JSON.stringify({ type: 'header', version: 1, locale: 'en' }), ...rows,
      JSON.stringify({ type: 'footer', rows: rows.length }), '',
    ].join('\n');
    fs.writeFileSync(path.join(run, 'retained', 'en.txt'), text);
    declared ??= describeRetainedList(path.join(run, 'retained', 'en.txt'));
    if (list === null) fs.rmSync(path.join(run, 'retained', 'en.txt'));
  }
  if (listed) archiveRun ??= '100';
  if (archiveRun) rendered ??= !listed;
  lines.push(JSON.stringify({
    type: 'footer',
    counts: { total: Object.values(byKind).reduce((sum: number, count) => sum + Number(count), 0), byKind },
    ...(declared ? { retained: declared } : {}),
    ...(rendered === undefined ? {} : {
      archive: {
        ...(rendered === false ? { rendered } : { rendered: true, pages: { [scope]: rendered === true ? byKind['expired-soft-landing'] : rendered } }),
        ...(archiveRun ? { run: archiveRun } : {}),
        ...(whole === undefined ? {} : { sections: { [scope]: whole } }),
      },
    }),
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
import { intFromEnv } from '${ROOT}/scripts/lib/int-from-env.mjs';
const args = process.argv.slice(2);
const get = (name) => args[args.indexOf(name) + 1];
const fanned = ${JSON.stringify(fanned)}.includes(get('--section'));
if (fanned && get('--mode') === 'filesystem') {
  execFileSync(process.execPath, ['${ROOT}/scripts/lib/ticino-tree-fanout.mjs', 'fanout', get('--stage') + '/' + get('--sub')]);
}
console.log(JSON.stringify({ decision: fanned ? 'already' : 'keep', moved: intFromEnv('TEST_LAYOUT_MOVED', 0), sections: ${JSON.stringify(fanned)} }));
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
      ...(listed ? { SHARD_RETAINED_DIR: path.join(run, 'retained') } : {}),
      ...env,
    },
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    pushed: fs.existsSync(path.join(temp, `shard-ok-${section}-en`)),
    reason: fs.existsSync(path.join(temp, `shard-fail-reason-${section}-en`))
      ? fs.readFileSync(path.join(temp, `shard-fail-reason-${section}-en`), 'utf8') : '',
    notices: readArchiveNotices({ locale: 'en', runnerTemp: temp }),
  };
}

export const FIRST: Pages = {
  job: active('open job'), other: active('other job'),
  old1: archived('closed 1'), old2: archived('closed 2'), old3: archived('closed 3'),
  nude: bare('old address without a record'),
};
export const LIVE: Pages = { job: active('open job, edited'), other: FIRST.other, nude: FIRST.nude };
export const ARCHIVE = ['old1', 'old2', 'old3'];

export function seed(): string {
  const first = push(FIRST, { run: '100' });
  expect(first.status, first.output).toBe(0);
  return head();
}

/** The push must fail, say why, and leave the remote untouched. */
export function expectStopped(result: ReturnType<typeof push>, before: string, message: RegExp): void {
  expect(result.output).toMatch(message);
  expect(result.status).not.toBe(0);
  expect(result.pushed).toBe(false);
  expect(result.output).not.toContain('using full overlay');
  expect(head()).toBe(before);
}

/** As expectStopped, on a path that tries the full overlay first. */
export function expectStopped2(result: ReturnType<typeof push>, before: string, message: RegExp): void {
  expect(result.output).toMatch(message);
  expect([result.status, result.pushed]).toEqual([1, false]);
  expect(result.reason).toMatch(/^retained pages: /);
  expect(head()).toBe(before);
}

/** The gate could not read something, and no page is known to be kept there. */
export function expectUnreadable(result: ReturnType<typeof push>, before: string, what: string): void {
  expect(result.output).toContain(`${what} cannot be read, and this build does not say it rendered every archive page`);
  expect([result.status, result.pushed]).toEqual([1, false]);
  expect(result.reason).toBe(`${what} cannot be read, and the build does not say it rendered every archive page`);
  expect(head()).toBe(before);
}

/** A valid list whose only line belongs to another shard. */
export const foreignList = () => [
  JSON.stringify({ type: 'header', version: 1, locale: 'en' }), 'R\ten/another-section/x/index.html',
  JSON.stringify({ type: 'footer', rows: 1 }), '',
].join('\n');
