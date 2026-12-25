// Shards that keep archive pages the build did not render (SHARD_RETAINED_DIR):
// the published pages survive every push, and each case that cannot prove it
// leaves the remote exactly as it was. Real publisher, fake local remotes.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MANIFEST_VERSION, PAGE_KINDS } from '../build-plugins/shared/incrementalManifest.mjs';
import { loadRetainedList } from '../scripts/ci/shard-retained.mjs';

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
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-retained-'));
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
  retained?: string[];
  written?: string[];
  dropped?: string[];
  list?: string | null;
  mode?: string;
  render?: string;
  env?: Record<string, string>;
};

/** One build and its push. Without `retained` & co. the option is off. */
function push(pages: Pages, { retained, written, dropped, list, mode = 'delta', render = 'v1', env = {} }: Push = {}) {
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
    jobsSeoEmitterFingerprint: { 'active-job': `active-${render}`, 'expired-soft-landing': `expired-${render}` },
  }));
  fs.mkdirSync(path.join(run, 'manifest'));
  fs.writeFileSync(path.join(run, 'manifest', 'en.jsonl'), `${lines.join('\n')}\n`);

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
    if (list !== null) fs.writeFileSync(path.join(run, 'retained', 'en.txt'), text);
  }

  // The live layout probe and the layout registry, answered locally.
  const bin = path.join(run, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nprintf "HTTP/2 204\\nx-frontaliere-section-tree-layout: hash-v1\\nx-frontaliere-section: zurigo\\n"\n', { mode: 0o755 });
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
console.log(JSON.stringify({ decision: fanned ? 'already' : 'keep', moved: Number(process.env.TEST_LAYOUT_MOVED || 0), sections: ${JSON.stringify(fanned)} }));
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
      SHARD_REPO_OVERRIDE: `file://${remote}`,
      SHARD_INCREMENTAL_MANIFEST_DIR: path.join(run, 'manifest'),
      RUNNER_TEMP: temp,
      SHARD_PUSH_MODE: mode,
      SHARD_PUSH_RETRY_DELAY: '0',
      GITHUB_PAT: '',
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
  };
}

const FIRST: Pages = {
  job: active('open job'), other: active('other job'),
  old1: archived('closed 1'), old2: archived('closed 2'), nude: bare('closed without a record'),
};
const LIVE: Pages = { job: active('open job, edited'), other: FIRST.other };
const ARCHIVE = ['old1', 'old2', 'nude'];

function seed(): string {
  const first = push(FIRST);
  expect(first.status, first.output).toBe(0);
  return head();
}

/** The push must fail, say why, and leave the remote untouched. */
function expectStopped(result: ReturnType<typeof push>, before: string, message: RegExp): void {
  expect(result.output).toMatch(message);
  expect(result.status).not.toBe(0);
  expect(result.pushed).toBe(false);
  expect(result.output).not.toContain('using full overlay');
  expect(head()).toBe(before);
}

describe('section shard with retained archive pages', () => {
  it.each(['uri', 'zurigo'] as const)('keeps them over several pushes, with and without the hash layout (%s)', (name) => {
    useSection(name);
    // The hash layout is reached by the full overlay; the next push is a delta.
    seed();
    const second = push(LIVE, { retained: ARCHIVE });
    expect(second.status, second.output).toBe(0);
    expect(second.output).toContain('retained=3 overridden=0 written=0 removed-declared=0 removed-ordinary=0 losses=0');
    expect(published()).toEqual({
      '': 'section root', job: 'open job, edited', other: 'other job',
      old1: 'closed 1', old2: 'closed 2', nude: 'closed without a record',
    });
    expect(service('.shard-filecount')).toBe('6');

    // Their manifest entries survived too: dropping one later still works.
    const third = push(LIVE, { retained: ['old1', 'nude'], dropped: ['old2'] });
    expect(third.status, third.output).toBe(0);
    expect(Object.keys(published()).sort()).toEqual(['', 'job', 'nude', 'old1', 'other']);

    // Back to a build that renders everything, option off.
    const fourth = push({ ...FIRST, old1: archived('closed 1, new text') });
    expect(fourth.status, fourth.output).toBe(0);
    expect(published()).toMatchObject({ old1: 'closed 1, new text', old2: 'closed 2', job: 'open job' });
  }, 120_000);

  it('lets a rendered page win over its retained line', () => {
    seed();
    const result = push({ ...LIVE, old1: active('open again') }, { retained: ARCHIVE });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('retained=2 overridden=1');
    expect(published()).toMatchObject({ old1: 'open again', old2: 'closed 2' });
  }, 60_000);

  it('publishes a page that has just closed and still removes an ordinary one', () => {
    seed();
    const result = push({ job: archived('job closed today') }, { retained: ARCHIVE, written: ['job'] });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('removed-ordinary=1 losses=0');
    expect(published()).toEqual({
      '': 'section root', job: 'job closed today', old1: 'closed 1', old2: 'closed 2', nude: 'closed without a record',
    });
  }, 60_000);

  it('re-evaluates a rendered page after a renderer change without touching the retained ones', () => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE, render: 'v2' }).status).toBe(0);
    const sidecar = service('.deploy-manifest/v1/en.jsonl').split('\n');
    const footer = JSON.parse(sidecar[sidecar.length - 1]);
    // Jobs were all rendered by v2; the retained pages were not.
    expect(footer.renderFingerprint['active-job']).toBe('active-v2');
    expect(footer.renderFingerprint).not.toHaveProperty('expired-soft-landing');
    // Same input, other bytes: the old hash alone would call it unchanged.
    const again = push({ ...LIVE, ...FIRST, job: LIVE.job }, { render: 'v2' });
    expect(again.output).toMatch(/render-stale=expired-soft-landing:2/);
  }, 60_000);

  it('drops the history at the cap without losing a page or fetching the blobs', () => {
    seed();
    const trace = path.join(root, 'trace');
    const result = push(LIVE, { retained: ARCHIVE, env: { SHARD_HISTORY_CAP: '1', GIT_TRACE_PACKET: trace } });
    expect(result.status, result.output).toBe(0);
    // Blobs asked for one by one: the bookkeeping files, never a retained page.
    const wanted = new Set([...fs.readFileSync(trace, 'utf8').matchAll(/want ([0-9a-f]{40})/g)].map(([, oid]) => oid));
    for (const name of ARCHIVE) expect(wanted.has(git('-C', remote, 'rev-parse', `main:${scope}/${name}/index.html`))).toBe(false);
    expect(wanted.size).toBeGreaterThan(1);
    expect(commits()).toBe('1');
    expect(service('.shard-deploys')).toBe('1');
    expect(Object.keys(published())).toHaveLength(6);
    git('-C', remote, 'fsck', '--full', '--strict');
    expect(result.output).toContain('republished without history');
    // And the next delta starts from there.
    const next = push({ ...LIVE, job: active('edited twice') }, { retained: ARCHIVE });
    expect(next.status, next.output).toBe(0);
    expect(commits()).toBe('2');
    expect(published()).toMatchObject({ job: 'edited twice', old1: 'closed 1' });
  }, 60_000);

  it('stays published when the history cannot be dropped', () => {
    seed();
    fs.writeFileSync(path.join(remote, 'hooks', 'pre-receive'),
      '#!/bin/sh\nread old new ref\ngit cat-file -p "$new" | grep -q "^parent "\n', { mode: 0o755 });
    const result = push(LIVE, { retained: ARCHIVE, env: { SHARD_HISTORY_CAP: '1' } });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('its history could not be dropped');
    expect(published()).toMatchObject({ job: 'open job, edited', old1: 'closed 1' });
    expect([commits(), service('.shard-deploys')]).toEqual(['2', '2']);
  }, 60_000);

  it('stops when a retained page is not published', () => {
    const before = seed();
    const result = push(LIVE, { retained: [...ARCHIVE, 'never'] });
    expectStopped(result, before, /never\/index\.html: conservata ma assente dal pubblicato/);
    expect(result.reason).toContain('archive pages would be lost');
  }, 60_000);

  it('stops when an archive page disappears undeclared', () => {
    const before = seed();
    expectStopped(push(LIVE, { retained: ['old1', 'nude'] }), before, /old2\/index\.html: pagina d'archivio tolta senza essere dichiarata/);
  }, 60_000);

  it('stops when a page declared written was not', () => {
    const before = seed();
    expectStopped(push(LIVE, { retained: ['old1', 'old2'], written: ['nude'] }), before, /nude\/index\.html: dichiarata scritta/);
  }, 60_000);

  it('stops rather than keep an open job on a closed address', () => {
    const before = seed();
    expectStopped(push({ job: LIVE.job }, { retained: [...ARCHIVE, 'other'] }), before, /delta not possible/);
  }, 60_000);

  it('stops instead of rebuilding the tree when the delta is not possible', () => {
    // First push, with an empty remote.
    const empty = push(LIVE, { retained: ARCHIVE });
    expect(empty.status).not.toBe(0);
    expect(() => head()).toThrow();

    // A remote published without the manifest sidecar.
    const full = push(FIRST, { mode: 'full', env: { SHARD_PUSH_VERIFY: '0' } });
    expect(full.status, full.output).toBe(0);
    let before = head();
    expectStopped(push(LIVE, { retained: ARCHIVE }), before, /previous manifest missing/);

    // No sidecar problem any more, but the caller asks for a full push, has no
    // deploy key, or the layout is about to move.
    expect(push(FIRST).status).toBe(0);
    before = head();
    expectStopped(push(LIVE, { retained: ARCHIVE, mode: 'full' }), before, /need SHARD_PUSH_MODE=delta/);
    expectStopped(push(LIVE, { retained: ARCHIVE, env: { SHARD_URI_EN_DEPLOY_KEY: '', SHARD_PUSH_PAT: 'test-token' } }), before, /full overlay/);
    expectStopped(push(LIVE, { retained: ARCHIVE, env: { TEST_LAYOUT_MOVED: '3' } }), before, /tree layout is changing/);
  }, 120_000);

  it('does not flatten when the push itself is refused', () => {
    const before = seed();
    fs.writeFileSync(path.join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const result = push(LIVE, { retained: ARCHIVE });
    expectStopped(result, before, /shard push failed/);
    expect(result.output).not.toContain('self-heal');
  }, 180_000);

  it('stops on a missing, truncated or foreign list', () => {
    const before = seed();
    const row = `R\t${scope}/old1/index.html`;
    const header = JSON.stringify({ type: 'header', version: 1, locale: 'en' });
    const footer = (rows: number) => JSON.stringify({ type: 'footer', rows });
    for (const list of [
      null,
      '',
      `${header}\n${row}\n`,
      `${header}\n${row}\n${footer(2)}\n`,
      `${header}\n${row}\n${row}\n${footer(2)}\n`,
      `${header}\n${row}\n${footer(1)}`,
      `${JSON.stringify({ type: 'header', version: 1, locale: 'de' })}\n${row}\n${footer(1)}\n`,
      `${JSON.stringify({ type: 'header', version: 2, locale: 'en' })}\n${row}\n${footer(1)}\n`,
      `${header}\nR\t${scope}/../x/index.html\n${footer(1)}\n`,
    ]) {
      expectStopped(push(LIVE, { list }), before, /unreadable retained list/);
    }
  }, 120_000);

  it('leaves a shard without retained pages on the ordinary path', () => {
    // Same bytes and same fallbacks as with the option off.
    const elsewhere = `${JSON.stringify({ type: 'header', version: 1, locale: 'en' })}\nR\ten/another-section/x/index.html\n${JSON.stringify({ type: 'footer', rows: 1 })}\n`;
    const trees = [undefined, elsewhere].map((list) => {
      fs.rmSync(remote, { recursive: true, force: true });
      git('init', '--bare', '-q', '-b', 'main', remote);
      const env = { GITHUB_SHA: 'abcdef0123456789' };
      const first = push(FIRST, { list, env });
      expect(first.output).toContain('using full overlay');
      expect(push(LIVE, { list, env }).status).toBe(0);
      const capped = push({ job: LIVE.job, old1: FIRST.old1, other: FIRST.other }, { list, env: { ...env, SHARD_HISTORY_CAP: '2' } });
      expect(capped.output).toContain('using full overlay');
      expect(capped.status, capped.output).toBe(0);
      return git('-C', remote, 'rev-parse', 'main^{tree}');
    });
    expect(trees[1]).toBe(trees[0]);
  }, 120_000);
});

describe('loadRetainedList', () => {
  it('returns only the rows of the shard, relative to it', () => {
    const file = path.join(root, 'en.txt');
    fs.writeFileSync(file, [
      JSON.stringify({ type: 'header', version: 1, locale: 'en' }),
      'R\ten/find-jobs-uri/a/index.html', 'W\ten/find-jobs-uri/b/index.html', 'D\ten/find-jobs-uri-x/c/index.html',
      JSON.stringify({ type: 'footer', rows: 3 }), '',
    ].join('\n'));
    const list = loadRetainedList(file, { locale: 'en', scope: 'en/find-jobs-uri' });
    expect([[...list.R], [...list.W], [...list.D]]).toEqual([['a/index.html'], ['b/index.html'], []]);
  });
});
