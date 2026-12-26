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
import { readArchiveNotices } from '../scripts/ci/report-shard-push-failure.mjs';
import { describeRetainedList, findLosses, loadRetainedList, undeclaredLimit } from '../scripts/ci/shard-retained.mjs';
import { ordinaryLimit } from '../scripts/lib/expired-archive-lane.mjs';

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
function push(pages: Pages, { retained, written, dropped, list, declared, rendered, whole, run: archiveRun, gitShim, sshError, mode = 'delta', render = 'v1', env = {} }: Push = {}) {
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

const FIRST: Pages = {
  job: active('open job'), other: active('other job'),
  old1: archived('closed 1'), old2: archived('closed 2'), old3: archived('closed 3'),
  nude: bare('old address without a record'),
};
const LIVE: Pages = { job: active('open job, edited'), other: FIRST.other, nude: FIRST.nude };
const ARCHIVE = ['old1', 'old2', 'old3'];

function seed(): string {
  const first = push(FIRST, { run: '100' });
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

/** As expectStopped, on a path that tries the full overlay first. */
function expectStopped2(result: ReturnType<typeof push>, before: string, message: RegExp): void {
  expect(result.output).toMatch(message);
  expect([result.status, result.pushed]).toEqual([1, false]);
  expect(result.reason).toMatch(/^retained pages: /);
  expect(head()).toBe(before);
}

/** The gate could not read something, and no page is known to be kept there. */
function expectUnreadable(result: ReturnType<typeof push>, before: string, what: string): void {
  expect(result.output).toContain(`${what} cannot be read, and this build does not say it rendered every archive page`);
  expect([result.status, result.pushed]).toEqual([1, false]);
  expect(result.reason).toBe(`${what} cannot be read, and the build does not say it rendered every archive page`);
  expect(head()).toBe(before);
}

/** A valid list whose only line belongs to another shard. */
const foreignList = () => [
  JSON.stringify({ type: 'header', version: 1, locale: 'en' }), 'R\ten/another-section/x/index.html',
  JSON.stringify({ type: 'footer', rows: 1 }), '',
].join('\n');

describe('section shard with retained archive pages', () => {
  it.each(['uri', 'zurigo'] as const)('keeps them over several pushes, with and without the hash layout (%s)', (name) => {
    useSection(name);
    // The hash layout is reached by the full overlay; the next push is a delta.
    seed();
    const second = push(LIVE, { retained: ARCHIVE });
    expect(second.status, second.output).toBe(0);
    expect(second.output).toContain('retained=3 (fast-lane=0) overridden=0 written=0 removed-declared=0 removed-undeclared=0 removed-ordinary=0 losses=0');
    expect(published()).toEqual({
      '': 'section root', job: 'open job, edited', other: 'other job',
      old1: 'closed 1', old2: 'closed 2', old3: 'closed 3', nude: 'old address without a record',
    });
    expect(service('.shard-filecount')).toBe('7');
    expect(service('.shard-carried')).toBe('3');

    // Their manifest entries survived too: dropping one later still works.
    const third = push(LIVE, { retained: ['old1', 'old3'], dropped: ['old2'] });
    expect(third.status, third.output).toBe(0);
    expect(Object.keys(published()).sort()).toEqual(['', 'job', 'nude', 'old1', 'old3', 'other']);

    // Back to a build that renders everything, option off.
    const fourth = push({ ...FIRST, old1: archived('closed 1, new text') });
    expect(fourth.status, fourth.output).toBe(0);
    expect(published()).toMatchObject({ old1: 'closed 1, new text', old2: 'closed 2', job: 'open job' });
    expect(() => service('.shard-carried')).toThrow();
  }, 120_000);

  it('lets a rendered page win over its retained line', () => {
    seed();
    const result = push({ ...LIVE, old1: active('open again') }, { retained: ARCHIVE });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('retained=2 (fast-lane=0) overridden=1');
    expect(published()).toMatchObject({ old1: 'open again', old2: 'closed 2' });
  }, 60_000);

  it('publishes a page that has just closed and still removes an ordinary one', () => {
    seed();
    const result = push({ job: archived('job closed today'), nude: FIRST.nude }, { retained: ARCHIVE, written: ['job'] });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('removed-ordinary=1 losses=0');
    expect(published()).toEqual({
      '': 'section root', job: 'job closed today', old1: 'closed 1', old2: 'closed 2', old3: 'closed 3', nude: 'old address without a record',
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
    expect(again.output).toMatch(/render-stale=expired-soft-landing:3/);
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
    expect(Object.keys(published())).toHaveLength(7);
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

  it('stops when a page kept before disappears undeclared, and lets a newer one go', () => {
    seed();
    // Closed after the build's list was made: in no line of it, rendered once.
    expect(push({ ...LIVE, late: archived('closed later') }, { retained: ARCHIVE }).status).toBe(0);
    const before = head();
    expectStopped(push({ ...LIVE, late: archived('closed later') }, { retained: ['old1', 'old3'] }), before,
      /pagine conservate sparite senza dichiarazione, per esempio .*old2/);
    const gone = push(LIVE, { retained: ARCHIVE });
    expect(gone.status, gone.output).toBe(0);
    expect(gone.output).toContain('removed-undeclared=1 removed-ordinary=0 losses=0');
    expect(gone.output).toContain('1 archive pages newer than the list are gone, first 1: late/index.html');
    expect(published()).not.toHaveProperty('late');
  }, 60_000);

  it('stops when too many archive pages disappear undeclared, or the list has no line for the shard', () => {
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`many${i}`, archived(`closed ${i}`)]));
    expect(push({ ...FIRST, ...many }, { run: '100' }).status).toBe(0);
    const before = head();
    const env = { SHARD_SHRINK_GUARD_PCT: '95' };
    expectStopped(push(LIVE, { retained: ARCHIVE, env }), before, /tolta senza essere dichiarata \(21 su 24\)/);
    // The list is valid and declared, but every line belongs to another shard.
    const elsewhere = foreignList();
    const all = push({ ...LIVE, ...many }, { list: elsewhere });
    expectStopped(all, before, /tolta senza essere dichiarata \(3 su 24\)/);
    expect(all.reason).toContain('archive pages would be lost');
    // The same through the full overlay, reached here at the history cap.
    expectStopped2(push({ ...LIVE, ...many }, { list: elsewhere, env: { SHARD_HISTORY_CAP: '1' } }), before, /tolta senza essere dichiarata/);
  }, 120_000);

  it('publishes a shard the plan left out as after a complete build, on the word of the build only', () => {
    // Signed by build 100 and passed over by build 200: the list of 200 has
    // no line for the pages that closed for good in between.
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`many${i}`, archived(`closed ${i}`)]));
    expect(push({ ...FIRST, ...many }, { run: '100' }).status).toBe(0);
    expect(push({ ...LIVE, ...many, old1: FIRST.old1 }, { retained: ['old2', 'old3'], written: ['old1', ...Object.keys(many)] }).status).toBe(0);
    const before = head();
    const env = { SHARD_SHRINK_GUARD_PCT: '95' };
    const now = { ...LIVE, job: active('open job, edited twice'), old1: FIRST.old1 };
    const short = { written: ['old1'], run: '200', env };
    // Not said, or said with another number: old2 and old3 were kept so far.
    expectStopped2(push(now, short), before, /conservata finora, non rifatta e non dichiarata/);
    expectStopped2(push(now, { ...short, whole: 2 }), before, /dichiara 2 pagine d'archivio rifatte in .*, il suo manifest ne ha 1/);
    expectStopped2(push(now, { ...short, retained: ['old2'], whole: 1 }), before, /insieme 1 pagine conservate/);

    const result = push(now, { ...short, whole: 1 });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(/removed-undeclared=21 .* losses=0 already-gone=0 shard rendered whole/);
    expect(result.output).toContain('21 archive pages newer than the list are gone, first 20: many0/index.html');
    expect(result.output).toContain('2 pages kept so far are gone, by a build that rendered every archive page here, first 2: old2/index.html');
    expect(published()).toEqual({ '': 'section root', job: 'open job, edited twice', other: 'other job', old1: 'closed 1', nude: 'old address without a record' });
    // Nothing the list of build 200 knows is promised here.
    expect(() => service('.shard-archive-run')).toThrow();
    expect(() => service('.shard-carried')).toThrow();
  }, 180_000);

  it('stops when the build kept pages and its list got lost on the way', () => {
    const before = seed();
    // Before any shard says so itself: the build manifest is the only witness.
    const lost = push(LIVE, { retained: ARCHIVE, list: null });
    expectStopped(lost, before, /dichiara 3 pagine conservate ma l'elenco manca/);
    expect(lost.reason).toContain('unusable list');
    expectStopped(push(LIVE, { retained: ARCHIVE, env: { SHARD_RETAINED_DIR: '' } }), before, /l'elenco manca/);
    expectStopped(push(LIVE, { retained: ARCHIVE, declared: false }), before, /non dichiarata dal manifest/);
    expectStopped(push(LIVE, { retained: ARCHIVE, declared: { sha256: '0'.repeat(64), retained: 3 } }), before, /non è quella dichiarata/);
  }, 60_000);

  it.each(['delta', 'full'])('stops when the kept pages are missing from a build that declares nothing (%s)', (mode) => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    const before = head();
    const env = { SHARD_SHRINK_GUARD_PCT: '95', SHARD_PUSH_VERIFY: '0' };
    expectStopped2(push(LIVE, { mode, env }), before, /conservata finora, non rifatta e non dichiarata/);
    expectStopped2(push(LIVE, { mode, env: { ...env, SHARD_HISTORY_CAP: '1' } }), before, /published archive pages would be lost/);
    expectStopped2(push({ ...LIVE, old1: FIRST.old1, old2: FIRST.old2 }, { mode, env }), before, /old3/);
    // Rendering them all again is the way back, whatever the path.
    const back = push({ ...LIVE, old1: FIRST.old1, old2: archived('closed 2, new text'), old3: FIRST.old3 }, { mode, env });
    expect(back.status, back.output).toBe(0);
    expect(published()).toMatchObject({ old1: 'closed 1', old2: 'closed 2, new text', old3: 'closed 3' });
    expect(() => service('.shard-carried')).toThrow();
  }, 180_000);

  it('goes back to a full flatten at the history cap once everything is rendered', () => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    const back = push(FIRST, { env: { SHARD_HISTORY_CAP: '1' } });
    expect(back.status, back.output).toBe(0);
    expect(commits()).toBe('1');
    expect(Object.keys(published())).toHaveLength(7);
    expect(() => service('.shard-carried')).toThrow();
  }, 60_000);

  /** A clone with one more commit, ready to land while the publisher works. */
  function otherWriter(): { theirs: string; lands: (when: string) => NonNullable<Push['gitShim']> } {
    const other = path.join(root, 'other');
    git('clone', '-q', `file://${remote}`, other);
    git('-C', other, 'config', 'user.email', 'other@example.com');
    git('-C', other, 'config', 'user.name', 'other');
    fs.writeFileSync(path.join(other, 'theirs.txt'), 'published meanwhile');
    git('-C', other, 'add', '-A');
    git('-C', other, 'commit', '-qm', 'other writer');
    const theirs = git('-C', other, 'rev-parse', 'HEAD');
    return {
      theirs,
      lands: (when) => (real, run) => `case " $* " in *" ${when} "*)
  if [ ! -e '${run}/raced' ]; then : > '${run}/raced'; ${real} -C '${other}' push -q origin HEAD:main >/dev/null 2>&1; fi;; esac`,
    };
  }

  it.each(['commit-tree', 'push'])('stops when another writer publishes before %s, and keeps its commit', (when) => {
    seed();
    const { theirs, lands } = otherWriter();
    const result = push(LIVE, { retained: ARCHIVE, gitShim: lands(when) });
    expect(result.output).toMatch(/another publication arrived|stale info/);
    expect(result.output).not.toContain('self-heal');
    expect([result.status === 0, result.pushed]).toEqual([false, false]);
    expect(head()).toBe(theirs);
    expect(published()).toMatchObject({ job: 'open job', old1: 'closed 1' });
  }, 60_000);

  it.each([{}, { SHARD_HISTORY_CAP: '1' }])('replaces only the commit it checked when it sends everything (%o)', (env) => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    const { theirs, lands } = otherWriter();
    const result = push(FIRST, { mode: 'full', gitShim: lands('push'), env: { ...env, SHARD_PUSH_VERIFY: '0' } });
    expect(result.output).toContain('stale info');
    expect([result.status === 0, result.pushed]).toEqual([false, false]);
    expect(head()).toBe(theirs);
  }, 60_000);

  it('tells an unreadable remote from an empty one', () => {
    const noClone = (real: string) => `case " $1 $* " in " clone "*" --no-checkout "*) echo 'early EOF' >&2; exit 128;; esac; : ${real}`;
    const offline = () => 'case "$1" in clone|ls-remote) echo "early EOF" >&2; exit 128;; esac';
    // Nothing kept there: a failed clone ends in an orphan push, as ever.
    seed();
    const orphan = push({ ...FIRST, job: active('b') }, { run: '100', gitShim: noClone });
    expect(orphan.output).toContain('full orphan push');
    expect(orphan.status, orphan.output).toBe(0);
    expect([commits(), published().job]).toEqual(['1', 'b']);
    // Unless not even the branch can be read, by a build that does not say it
    // rendered everything: some page may exist only there.
    let before = head();
    expectUnreadable(push(FIRST, { gitShim: offline }), before, 'the published branch');
    const all = push({ ...FIRST, job: active('c') }, { gitShim: offline, run: '100' });
    expect(all.status, all.output).toBe(0);
    expect(all.output).toContain('::warning::uri-en shard: the published branch cannot be read — publishing all the same');
    expect(published().job).toBe('c');

    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    before = head();
    expectStopped2(push(LIVE, { gitShim: noClone }), before, /conservata finora, non rifatta e non dichiarata/);
    expectUnreadable(push(LIVE, { gitShim: offline }), before, 'the published branch');
    // Three pages counted, two in the manifest: not a build of everything.
    expectUnreadable(push({ ...LIVE, old1: FIRST.old1, old2: FIRST.old2 }, { gitShim: offline, rendered: 3 }), before, 'the published branch');
    // The marks were read after all, and nothing is missing.
    const back = push(FIRST, { gitShim: noClone });
    expect(back.status, back.output).toBe(0);
    expect(() => service('.shard-carried')).toThrow();
  }, 180_000);

  /** Shell for a git call that matches `calls`: fail the first `times` ones. */
  const failing = (calls: string, times: number) => (_real: string, run: string) => `case " $* " in ${calls})
  echo x >> '${run}/failed'; if [ "$(wc -l < '${run}/failed')" -le ${times} ]; then echo 'fatal: early EOF' >&2; exit 128; fi;; esac`;

  it.each([
    'git@github.com: Permission denied (publickey).',
    'ssh: connect to host github.com port 22: Connection timed out',
  ])('reads the shard over HTTPS when the push has to go that way (%s)', (sshError) => {
    seed();
    const next = push({ ...FIRST, job: active('b') }, { sshError, run: '100' });
    expect(next.status, next.output).toBe(0);
    expect(next.output).toContain('pushed via the PAT fallback');
    expect(next.output).not.toContain('test-pat ');
    expect(published()).toMatchObject({ job: 'b', old1: 'closed 1' });

    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    const before = head();
    // What was kept there is known over this road too.
    expectStopped2(push(LIVE, { sshError }), before, /conservata finora, non rifatta e non dichiarata/);
    expectStopped(push(LIVE, { retained: ARCHIVE, sshError }), before, /delta not possible/);
    const back = push(FIRST, { sshError, rendered: true });
    expect(back.status, back.output).toBe(0);
    expect(() => service('.shard-carried')).toThrow();
  }, 180_000);

  it('survives a failed read before the push', () => {
    seed();
    const cap = { SHARD_HISTORY_CAP: '1' };
    // At the cap the published commit is no longer in the stage: one more clone.
    const flat = push({ ...FIRST, job: active('b') }, { run: '100', env: cap, gitShim: failing('*" --bare "*', 2) });
    expect(flat.status, flat.output).toBe(0);
    expect([commits(), published().job]).toEqual(['1', 'b']);
    // The commit read at the start stands in for the branch.
    const blind = push({ ...FIRST, job: active('c') }, { run: '100', gitShim: failing('*" ls-remote "*', 99) });
    expect(blind.status, blind.output).toBe(0);
    expect(published().job).toBe('c');
    const kept = push(LIVE, { retained: ARCHIVE, gitShim: failing('*" ls-remote "*', 99) });
    expect(kept.status, kept.output).toBe(0);
    let before = head();
    expectStopped2(push(LIVE, { gitShim: failing('*" ls-remote "*', 99) }), before, /conservata finora, non rifatta/);

    // The branch answers, no clone does.
    const noClones = failing('" clone "*', 99);
    expectUnreadable(push(FIRST, { gitShim: noClones }), before, 'the published commit');
    const all = push(FIRST, { gitShim: noClones, rendered: true });
    expect(all.status, all.output).toBe(0);
    expect(all.output).toContain('the published commit cannot be read — publishing all the same');
    expect(all.reason).toBe('');
    before = head();
    expectStopped2(push(LIVE, { retained: ARCHIVE, gitShim: noClones }), before, /delta not possible/);
  }, 180_000);

  it('replaces only the commit it read when the branch does not answer', () => {
    seed();
    const { theirs, lands } = otherWriter();
    const noBranch = failing('*" ls-remote "*', 99);
    const gitShim: Push['gitShim'] = (real, run) => `${lands('commit-tree')(real, run)}\n${noBranch(real, run)}`;
    const blind = push({ ...FIRST, job: active('b') }, { run: '100', gitShim });
    expect(blind.status, blind.output).not.toBe(0);
    expect([blind.pushed, head()]).toEqual([false, theirs]);
  }, 60_000);

  it.each(['delta', 'full'])('gets out of a published manifest of another version with a build of everything (%s)', (mode) => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    const other = path.join(root, 'other');
    git('clone', '-q', `file://${remote}`, other);
    const sidecar = path.join(other, '.deploy-manifest/v1/en.jsonl');
    fs.writeFileSync(sidecar, fs.readFileSync(sidecar, 'utf8').replace(`"manifestVersion":${MANIFEST_VERSION}`, '"manifestVersion":999'));
    git('-C', other, '-c', 'user.email=o@example.com', '-c', 'user.name=o', 'commit', '-qam', 'other version');
    git('-C', other, 'push', '-q', 'origin', 'HEAD:main');
    const before = head();
    const env = { SHARD_PUSH_VERIFY: '0' };
    expectUnreadable(push(FIRST, { mode, env }), before, 'the published manifest');
    const back = push(FIRST, { mode, env, rendered: true });
    expect(back.status, back.output).toBe(0);
    expect(back.output).toContain('the published manifest cannot be read — publishing all the same, because this build rendered every archive page (kept so far: 3)');
    expect(() => service('.shard-carried')).toThrow();
  }, 120_000);

  const FAST = { mode: 'fast-overlay', env: { SHARD_FAST_OVERLAY_ONLY: '1' } };

  it.each(['uri', 'zurigo'] as const)('knows which kept addresses the fast lane took in the meantime (%s)', (name) => {
    useSection(name);
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    const fast = push({ old1: active('open again') }, FAST);
    expect(fast.status, fast.output).toBe(0);
    expect(published()).toMatchObject({ old1: 'open again', old2: 'closed 2' });
    expect(service('.shard-fast-pages').split('\n')).toEqual(['index.html', 'old1/index.html']);

    // A build that did not know leaves the open page alone and says so.
    const next = push(LIVE, { retained: ARCHIVE });
    expect(next.status, next.output).toBe(0);
    expect(next.output).toContain('retained=3 (fast-lane=1)');
    expect(published()).toMatchObject({ old1: 'open again' });
    expect(service('.shard-fast-pages')).toBe('old1/index.html');

    // Rendered with the input it had when it was archived: the entry alone
    // would call it unchanged and leave the fast lane's page there.
    const closed = push({ ...LIVE, old1: FIRST.old1 }, { retained: ['old2', 'old3'], written: ['old1'] });
    expect(closed.status, closed.output).toBe(0);
    expect(published()).toMatchObject({ old1: 'closed 1' });
    expect(() => service('.shard-fast-pages')).toThrow();
  }, 180_000);

  it('never lets the fast lane replace a publication it did not see', () => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    const { theirs, lands } = otherWriter();
    const fast = push({ novel: active('new job') }, { ...FAST, gitShim: lands('commit-tree') });
    expectStopped2(fast, theirs, /another publication arrived in the meantime/);
    // Nor when it cannot see: the push itself refuses.
    const noBranch = failing('*" ls-remote "*', 99);
    const alone = push({ novel: active('new job') }, { ...FAST, gitShim: noBranch });
    expect(alone.status, alone.output).toBe(0);
    expect(published()).toMatchObject({ novel: 'new job', old1: 'closed 1' });
  }, 120_000);

  it('goes back to the option off after the fast lane took a kept address', () => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    expect(push({ old1: active('open again') }, FAST).status).toBe(0);
    const back = push(FIRST, { rendered: true });
    expect(back.status, back.output).toBe(0);
    expect(published()).toMatchObject({ old1: 'closed 1', old2: 'closed 2', old3: 'closed 3' });
    for (const file of ['.shard-carried', '.shard-fast-pages']) expect(() => service(file)).toThrow();
  }, 60_000);

  it('stops when a kept page changed online and nobody listed it', () => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    const other = path.join(root, 'other');
    git('clone', '-q', `file://${remote}`, other);
    fs.writeFileSync(path.join(other, scope, 'old2/index.html'), 'edited by hand');
    git('-C', other, '-c', 'user.email=o@example.com', '-c', 'user.name=o', 'commit', '-qam', 'other');
    git('-C', other, 'push', '-q', 'origin', 'HEAD:main');
    expectStopped2(push(LIVE, { retained: ARCHIVE }), head(), /old2\/index\.html: conservata ma cambiata online/);
  }, 60_000);

  it.each(['delta', 'full'])('lets a kept page go with the option off, when the build says it rendered the whole archive (%s)', (mode) => {
    seed();
    expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
    // old2 is gone on purpose: open again elsewhere, or moved to another canton.
    const pages = { ...LIVE, old1: FIRST.old1, old3: FIRST.old3 };
    const env = { SHARD_PUSH_VERIFY: '0' };
    const before = head();
    expectStopped2(push(pages, { mode, env }), before, /conservata finora, non rifatta/);
    expectStopped2(push(pages, { mode, env, rendered: false }), before, /conservata finora, non rifatta/);
    // Two pages in the manifest, three written: one got lost on the way.
    expectStopped2(push(pages, { mode, env, rendered: 3 }), before, /dichiara 3 pagine d'archivio rifatte in .*, il suo manifest ne ha 2/);
    const result = push(pages, { mode, env, rendered: true });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(/1 pages kept so far are gone, by a build that rendered every archive page here, first 1: .*old2/);
    expect(Object.keys(published()).sort()).toEqual(['', 'job', 'nude', 'old1', 'old3', 'other']);
    expect(() => service('.shard-carried')).toThrow();
  }, 120_000);

  it('warns when a short build removes many pages of other kinds, and only then', () => {
    const bares = (name: string, length: number) => Object.fromEntries(Array.from({ length }, (_, i) => [`${name}-${i}`, bare(`${name} ${i}`)]));
    const many = bares('tutti', 101);
    // Enough other pages not to meet the guard on large shrinks first.
    const stay = bares('stay', 110);
    const all = { ...FIRST, ...stay, ...many };
    expect(push(all, { run: '100' }).status).toBe(0);
    // One page less than that is an ordinary night.
    const few = push({ ...LIVE, ...stay, 'tutti-0': many['tutti-0'] }, { retained: ARCHIVE });
    expect([few.status, few.notices], few.output).toEqual([0, {}]);
    expect(few.output).toContain('removed-ordinary=100 losses=0');

    expect(push(all, { run: '100' }).status).toBe(0);
    const short = push({ ...LIVE, ...stay }, { retained: ARCHIVE });
    expect(short.status, short.output).toBe(0);
    expect(service('.shard-filecount')).toBe('117');
    expect(short.output).toContain(`::warning::${scope}: 101 pages that are not archive ones removed`);
    expect(short.notices[section]).toEqual([expect.stringMatching(new RegExp(`^101 pagine che non sono d'archivio .*46\\.33% di 218 file, di solito al massimo 100\\), prime 20: (${scope}/tutti-\\d+/index\\.html ?){20}$`))]);

    // A complete build is judged as before.
    expect(push(all, { run: '100' }).status).toBe(0);
    const complete = push({ ...FIRST, ...stay }, { run: '200' });
    expect([complete.status, complete.notices], complete.output).toEqual([0, {}]);

    // The case that asked for it: 7'284 of 323'853 pages; a normal night removed 408 of 325'584.
    expect(ordinaryLimit(323_853)).toBe(3_238);
  }, 180_000);

  it('warns when a build of everything lets many kept pages go', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`a${i}`, archived(`c${i}`)]));
    expect(push({ ...LIVE, ...many }, { run: '100' }).status).toBe(0);
    for (const [left, warns] of [[24, true], [30, false]] as const) {
      expect(push(LIVE, { retained: Object.keys(many) }).status).toBe(0);
      const back = push({ ...LIVE, ...Object.fromEntries(Object.entries(many).slice(0, left)) }, { rendered: true });
      expect(back.status, back.output).toBe(0);
      expect(back.output.includes(`::warning::${scope}: ${40 - left} archive pages kept so far were not rendered`), back.output).toBe(warns);
      // The log of a green run is read by nobody: the same goes into an issue.
      expect(Object.keys(back.notices)).toEqual(warns ? [section] : []);
      if (warns) expect(back.notices[section]).toEqual([expect.stringMatching(new RegExp(`^${40 - left} pagine d'archivio .*prime ${40 - left}: ${scope}/`))]);
      expect(push({ ...LIVE, ...many }, { run: '100' }).status).toBe(0);
    }
  }, 180_000);

  it('stops rather than shrink past the guard, and publishes a full rewrite', () => {
    const jobs = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`job${i}`, active(`job ${i}`)]));
    expect(push({ ...FIRST, ...jobs }, { run: '100' }).status).toBe(0);
    const before = head();
    expectStopped(push(LIVE, { retained: ARCHIVE }), before, /delta not possible \(shrink guard would reject 19 -> 7/);
    // Over 90% of what the build rendered moved: the other write path.
    const edited = Object.fromEntries([...Object.keys(jobs), 'job', 'other'].map((name) => [name, active(`${name}, edited`)]));
    const rewrite = push({ ...edited, nude: FIRST.nude }, { retained: ARCHIVE });
    expect(rewrite.status, rewrite.output).toBe(0);
    expect(rewrite.output).toContain('full-rewrite fast path');
    expect(published()).toMatchObject({ job3: 'job3, edited', old1: 'closed 1', old2: 'closed 2', old3: 'closed 3' });
  }, 120_000);

  it('keeps them through a push split in checkpoints', () => {
    seed();
    const result = push(LIVE, { retained: ARCHIVE, env: { SHARD_DELTA_RESUME_THRESHOLD: '1', SHARD_DELTA_CHECKPOINT_FILES: '1' } });
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('resumable delta enabled');
    expect(published()).toMatchObject({ job: 'open job, edited', old1: 'closed 1', old2: 'closed 2', old3: 'closed 3' });
  }, 60_000);

  it('stops once the history could not be dropped for as many pushes as the cap', () => {
    seed();
    for (const text of ['b', 'c']) expect(push({ ...LIVE, job: active(text) }, { retained: ARCHIVE }).status).toBe(0);
    const before = head();
    const result = push(LIVE, { retained: ARCHIVE, env: { SHARD_HISTORY_CAP: '1' } });
    expectStopped(result, before, /publications without dropping the history \(cap 1\)/);
    expect(result.reason).toContain('without dropping the history');
  }, 60_000);

  it('stops on a kept page without a published archive entry, or written in another file', () => {
    const before = seed();
    const { nude: _, ...rest } = LIVE;
    expectStopped(push(rest, { retained: [...ARCHIVE, 'nude'] }), before, /nude\/index\.html: conservata ma senza una voce d'archivio/);
    const flat = findLosses({
      head: new Map([['a.html', '1']]), next: new Map([['a.html', '1'], ['a/index.html', '2']]),
      list: { R: new Set(['a.html']), W: new Set(), D: new Set() }, payload: new Set(['a/index.html']),
      entries: [{ path: 's/a', kind: 'expired-soft-landing' }], scope: 's',
    });
    expect(flat.losses).toEqual([['a.html', expect.stringContaining('altro file')]]);
    expect([undeclaredLimit(100), undeclaredLimit(275_846)]).toEqual([10, 689]);
  }, 60_000);

  it('stops when a page declared written was not', () => {
    const before = seed();
    expectStopped(push(LIVE, { retained: ['old1', 'old2'], written: ['old3'] }), before, /old3\/index\.html: dichiarata scritta/);
  }, 60_000);

  it('stops rather than keep an open job on a closed address', () => {
    const before = seed();
    expectStopped(push({ job: LIVE.job, nude: FIRST.nude }, { retained: [...ARCHIVE, 'other'] }), before, /delta not possible/);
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
    expect(push(FIRST, { run: '100' }).status).toBe(0);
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

  it('keeps pages only on the word of a complete build that is online', () => {
    seed();
    expect(service('.shard-archive-run')).toBe('100');
    // Pages rendered or removed since then are named, for the next plan.
    const reuse = push({ ...LIVE, old3: archived('closed 3, new text') }, { retained: ['old1'], written: ['old3'], dropped: ['old2'] });
    expect(reuse.status, reuse.output).toBe(0);
    expect(service('.shard-archive-changed')).toBe('old2/index.html\nold3/index.html');
    // A build that could not know yet: old2 is not missing by mistake.
    const late = push(LIVE, { retained: ARCHIVE });
    expect(late.status, late.output).toBe(0);
    expect(late.output).toMatch(/retained=3 \(fast-lane=0\) .* already-gone=1/);
    expect(late.output).toContain('the next build renders them, first 1: old2/index.html');
    expect(published()).toMatchObject({ old1: 'closed 1', old3: 'closed 3, new text' });

    // The next complete build signs; the running one still relies on the last.
    const { old1: _, ...rest } = FIRST;
    const complete = push(rest, { run: '200' });
    expect(complete.status, complete.output).toBe(0);
    expect(service('.shard-archive-run')).toBe('200 100');
    expect(() => service('.shard-archive-changed')).toThrow();
    // No publication since build 200 removed old1: it can only be a mistake.
    expectStopped(push(LIVE, { retained: ARCHIVE, run: '200' }), head(), /old1\/index\.html: conservata ma assente dal pubblicato/);
    const running = push(LIVE, { retained: ARCHIVE, run: '100' });
    expect(running.status, running.output).toBe(0);
    expect(running.output).toContain('already-gone=1');
    expect(running.output).toMatch(/::warning::.*1 pages to keep are not online/);
    expect(service('.shard-archive-changed').split('\n')).toContain('old1/index.html');
    const later = { ...LIVE, job: active('open job, edited twice') };
    const before = head();
    expectStopped(push(later, { retained: ['old2', 'old3'], run: '99' }), before, /dipende dalla build 99, lo shard è firmato da 200 100/);
    expectStopped(push(later, { retained: ['old2', 'old3'], run: 'x' }), before, /non dice da quale build completa dipende/);
    expectStopped(push(FIRST, { rendered: 4, run: '300' }), before, /dichiara 4 pagine d'archivio rifatte/);

    // A build outside the lane changes pages without naming them.
    expect(push(FIRST, { rendered: true }).status).toBe(0);
    expect(() => service('.shard-archive-run')).toThrow();
    expectStopped(push(LIVE, { retained: ARCHIVE }), head(), /lo shard è firmato da nessuna/);
    // Nothing is kept there: a wrong count costs the signature, not the publication.
    const miscounted = push({ ...FIRST, job: active('c') }, { rendered: 4, run: '300' });
    expect(miscounted.status, miscounted.output).toBe(0);
    expect(miscounted.output).toMatch(/::warning::.*dichiara 4 pagine d'archivio rifatte/);
    expect(miscounted.notices[section]).toEqual([expect.stringMatching(/dichiara 4 pagine d'archivio rifatte/)]);
    expect(() => service('.shard-archive-run')).toThrow();
  }, 240_000);

  it('signs the shard through the full overlay too', () => {
    const env = { SHARD_PUSH_VERIFY: '0' };
    seed();
    const result = push(FIRST, { mode: 'full', env, run: '200' });
    expect(result.status, result.output).toBe(0);
    expect(service('.shard-archive-run')).toBe('200 100');
    expect(push(FIRST, { env: { ...env, SHARD_HISTORY_CAP: '1' }, run: '300' }).status).toBe(0);
    expect([commits(), service('.shard-archive-run')]).toEqual(['1', '300 200']);
    expect(push(FIRST, { mode: 'full', env, rendered: true }).status).toBe(0);
    expect(() => service('.shard-archive-run')).toThrow();
  }, 120_000);

  it('names the pages the fast lane wrote before any page was kept', () => {
    seed();
    expect(push({ old1: active('open again') }, FAST).status).toBe(0);
    expect(service('.shard-fast-pages').split('\n')).toEqual(['index.html', 'old1/index.html']);
    // Rendered with its old input: other bytes are online, and the plan knew.
    const next = push({ ...LIVE, old1: FIRST.old1 }, { retained: ['old2', 'old3'], written: ['old1'] });
    expect(next.status, next.output).toBe(0);
    expect(published()).toMatchObject({ old1: 'closed 1' });
    expect(service('.shard-archive-changed').split('\n')).toContain('old1/index.html');
  }, 60_000);

  it('uploads nothing when a directory is too large for the remote', () => {
    const before = seed();
    for (const mode of ['delta', 'full']) {
      const result = push(LIVE, { mode, env: { SHARD_REMOTE_TREE_REJECT_BYTES: '1' } });
      expect(result.status).toBe(3);
      expect(result.output).toMatch(/refusing push before upload/);
      expect(result.output).not.toMatch(/self-heal/);
      expect(head()).toBe(before);
    }
  }, 180_000);

  it('stops on a missing, truncated or foreign list', () => {
    const before = seed();
    const row = `R\t${scope}/old1/index.html`;
    const header = JSON.stringify({ type: 'header', version: 1, locale: 'en' });
    const footer = (rows: number) => JSON.stringify({ type: 'footer', rows });
    for (const list of [
      '',
      `${header}\n${row}\n`,
      `${header}\n${row}\n${footer(2)}\n`,
      `${header}\n${row}\n${row}\n${footer(2)}\n`,
      `${header}\n${row}\n${footer(1)}`,
      `${JSON.stringify({ type: 'header', version: 1, locale: 'de' })}\n${row}\n${footer(1)}\n`,
      `${JSON.stringify({ type: 'header', version: 2, locale: 'en' })}\n${row}\n${footer(1)}\n`,
      `${header}\nR\t${scope}/../x/index.html\n${footer(1)}\n`,
    ]) {
      expectStopped(push(LIVE, { list }), before, /unusable retained list/);
    }
  }, 120_000);

  it('leaves a shard without archive pages on the ordinary path', () => {
    // Same bytes and same fallbacks as with the option off.
    const [one, two]: Pages[] = [{ job: active('a'), other: active('b') }, { job: active('c'), other: active('b') }];
    const trees = [undefined, foreignList()].map((list) => {
      fs.rmSync(remote, { recursive: true, force: true });
      git('init', '--bare', '-q', '-b', 'main', remote);
      const env = { GITHUB_SHA: 'abcdef0123456789' };
      expect(push(one, { env }).output).toContain('using full overlay');
      expect(push(two, { list, env }).status).toBe(0);
      const capped = push(one, { list, env: { ...env, SHARD_HISTORY_CAP: '2' } });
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
