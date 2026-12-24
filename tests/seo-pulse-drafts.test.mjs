import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { isoWeek, pilotSlots, recordReview, runSlots } from '../scripts/seo-pulse-drafts.mjs';

const cta = 'https://frontaliereticino.ch/fixture/';
const source = 'https://example.admin.ch/fixture';
const now = new Date('2027-02-12T10:45:00Z');
const fixtures = pilotSlots();

function dossier(slot, overrides) {
  return { promptId: slot.promptId, cta, evidence: 'Sintesi controllata del dossier pubblico usato nella fixture.',
    sources: [{ url: source, title: 'Riferimento fittizio', verifiedOn: '2027-02-01', version: 'fixture' }], ...overrides };
}

function webFixture(url, options) {
  assert.equal(options.redirect, 'manual');
  assert.ok(options.signal);
  if (url === source) return new Response('fixture istituzionale');
  assert.equal(url, cta);
  return new Response('<html><head><link rel="canonical" href="' + cta + '"></head></html>',
    { headers: { 'content-type': 'text/html' } });
}

function draftFixture(slot) {
  return { title: slot.keyword + ' per la fixture', body: 'Testo sintetico di verifica. '.repeat(60), sourceUrls: [source] };
}

async function sandbox(t) {
  const base = await mkdtemp(join(tmpdir(), 'pulse-fixture-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const directory = join(base, 'queue');
  const dossiers = join(base, 'dossiers');
  await mkdir(dossiers, { mode: 0o700 });
  for (const slot of fixtures) {
    await writeFile(join(dossiers, slot.promptId + '.json'), JSON.stringify(dossier(slot)), { mode: 0o600 });
  }
  return { directory, dossiers, now, fetchImpl: webFixture, generate: draftFixture, base };
}

test('pilot has two dated slots in each ISO week and respects the ISO year boundary', async () => {
  assert.equal(isoWeek('2027-01-01T23:59:00Z'), '2026-W53');
  assert.equal(isoWeek('2027-01-04T00:00:00Z'), '2027-W01');
  assert.equal(isoWeek('2029-12-31T12:00:00Z'), '2030-W01');
  assert.equal(new Set(fixtures.map(slot => slot.id)).size, 12);
  assert.deepEqual(fixtures.map(slot => slot.promptId),
    ['T01', 'T02', 'T03', 'T04', 'T05', 'T06', 'P11', 'P12', 'T07', 'T08', 'T09', 'T10']);
  // Temi già usciti come articoli Pulse programmati (#22687): non devono tornare in coda.
  for (const { keyword } of fixtures) {
    assert.doesNotMatch(keyword, /permesso|comuni|stipendio netto|vecchio|cassa malati|naspi|telelavoro|como|cross-border/i);
  }
  for (const slot of fixtures) assert.match(slot.plannedAt, /T10:45:00\.000Z$/);
  for (let i = 1; i <= 6; i++) {
    assert.deepEqual(fixtures.filter(slot => slot.week === '2027-W0' + i)
      .map(slot => new Date(slot.plannedAt).getUTCDay()), [1, 4]);
  }
  const schedule = await readFile(new URL('../scripts/seo-pulse-drafts.launchd.plist', import.meta.url), 'utf8');
  assert.match(schedule, /<key>Hour<\/key><integer>11<\/integer><key>Minute<\/key><integer>45<\/integer>/);
});

test('replays all twelve with private atomic records', async t => {
  const input = await sandbox(t);
  assert.deepEqual(await runSlots(input), { ready: 12, recovered: 0, pending: 0, integrityFailures: [] });
  assert.equal((await lstat(input.directory)).mode & 0o777, 0o700);
  assert.equal((await readdir(input.directory)).length, 12);
  for (const slot of fixtures) {
    const path = join(input.directory, slot.id + '.json');
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    const record = JSON.parse(await readFile(path));
    assert.equal(record.status, 'ready_for_review');
    assert.equal(record.slot.plannedAt, slot.plannedAt);
    assert.equal(record.draft.cta, cta);
    assert.match(record.draft.disclosure, /intelligenza artificiale/);
    assert.equal(record.draft.sources[0].url, source);
    assert.equal(record.draft.checkedOn, '2027-02-12');
  }
  assert.deepEqual(await runSlots({ ...input, fetchImpl: assert.fail, generate: assert.fail }),
    { ready: 0, recovered: 12, pending: 0, integrityFailures: [] });
});

test('keeps missing evidence, invalid CTA and failed commits recoverable without duplicating earlier slots', async t => {
  const input = await sandbox(t);
  const [firstNew, secondNew] = fixtures;
  const dossierFile = join(input.dossiers, firstNew.promptId + '.json');
  const repos = join(input.dossiers, secondNew.promptId + '.json');
  const timestamp = new Date(secondNew.plannedAt);
  const opts = { ...input, now: timestamp };
  await writeFile(dossierFile, JSON.stringify(dossier(firstNew, { sources: [] })));
  await writeFile(repos, JSON.stringify(dossier(secondNew, { cta: 'https://invalid.example/fixture/' })));
  assert.deepEqual(await runSlots({ ...opts, fetchImpl: assert.fail, generate: assert.fail }),
    { ready: 0, recovered: 0, pending: 2, integrityFailures: [] });
  const fresh = { verifiedOn: timestamp.toISOString().slice(0, 10), url: source, title: 'Fonte fixture', version: 'v1' };
  await writeFile(dossierFile, JSON.stringify(dossier(firstNew, { sources: [fresh] })));
  await writeFile(repos, JSON.stringify(dossier(secondNew, { sources: [fresh] })));
  const brokenCanonical = () => new Response('<html><head></head></html>', { headers: { 'content-type': 'text/html' } });
  assert.deepEqual(await runSlots({ ...opts, fetchImpl: async url => url === cta ? brokenCanonical() : new Response('fixture'), generate: assert.fail }),
    { ready: 0, recovered: 0, pending: 2, integrityFailures: [] });
  const busy = Object.assign(new Error('Fixture guard busy'), { code: 75 });
  await assert.rejects(runSlots({ ...opts, generate: async () => { throw busy; } }), { code: 75 });
  assert.equal((await readdir(input.directory)).length, 0);
  await writeFile(join(input.directory, firstNew.id + '.json.fixture.tmp'), 'interrupted before link', { mode: 0o600 });
  assert.deepEqual(await runSlots(opts), { ready: 2, recovered: 0, pending: 0, integrityFailures: [] });
  assert.deepEqual(await runSlots({ ...opts, fetchImpl: assert.fail, generate: assert.fail }),
    { ready: 0, recovered: 2, pending: 0, integrityFailures: [] });
});

test('review and replay attest the draft and leave an altered ledger intact', async t => {
  const input = await sandbox(t);
  const [first, second] = fixtures;
  const fresh = { verifiedOn: '2027-01-04', url: source, title: 'Fonte fixture', version: 'v1' };
  for (const slot of [first, second]) {
    await writeFile(join(input.dossiers, slot.promptId + '.json'), JSON.stringify(dossier(slot, { sources: [fresh] })));
  }
  const opts = { ...input, now: new Date(first.plannedAt) };
  assert.deepEqual(await runSlots(opts), { ready: 1, recovered: 0, pending: 0, integrityFailures: [] });

  const path = join(input.directory, first.id + '.json');
  const bytes = await readFile(path);
  const record = JSON.parse(bytes);
  const review = { ...opts, id: first.id, verdict: 'approved' };
  const changed = JSON.stringify({ ...record, draft: { ...record.draft, body: 'Testo sostituito' } });
  await writeFile(path, changed);
  await assert.rejects(recordReview(review), { code: 'draft_attestation_mismatch' });
  assert.deepEqual(await runSlots({ ...opts, now: new Date(second.plannedAt) }),
    { ready: 1, recovered: 0, pending: 0, integrityFailures: [first.id] });
  assert.equal(await readFile(path, 'utf8'), changed);
  await writeFile(path, bytes);
  await recordReview(review);

  const names = (await readdir(input.directory)).filter(name => name.includes('-review-'));
  assert.equal(names.length, 1);
  const reviewed = JSON.parse(await readFile(join(input.directory, names[0])));
  assert.equal(reviewed.sha256, createHash('sha256').update(JSON.stringify(record.draft)).digest('hex'));
  assert.equal(reviewed.recordSha256, createHash('sha256').update(bytes).digest('hex'));
});

test('official sources are limited to institutional hosts, lookalikes are never fetched', async t => {
  const input = await sandbox(t);
  const [slot] = fixtures;
  const official = 'https://www.normattiva.it/fixture';
  const requested = [];
  const opts = { ...input, now: new Date(slot.plannedAt), fetchImpl: async (url, options) => {
    requested.push(url);
    return url === official ? new Response('fonte fixture') : webFixture(url, options);
  }, generate: item => ({ ...draftFixture(item), sourceUrls: [official] }) };
  const path = join(input.dossiers, slot.promptId + '.json');
  const reference = url => ({ url, title: 'Fonte fixture', verifiedOn: '2027-01-04', version: 'v1' });
  for (const url of ['https://normattiva.it.example.com/', 'https://falsonormattiva.it/']) {
    await writeFile(path, JSON.stringify(dossier(slot, { sources: [reference(url)] })));
    assert.equal((await runSlots(opts)).pending, 1);
    assert.ok(!requested.includes(url));
  }
  await writeFile(path, JSON.stringify(dossier(slot, { sources: [reference(official)] })));
  assert.equal((await runSlots(opts)).ready, 1);
});

test('launcher contends under a host lock and exits 75 without a network call', async t => {
  const { base } = await sandbox(t);
  const state = join(base, '.config', 'frontaliere', 'seo-pulse-drafts');
  await mkdir(state, { recursive: true, mode: 0o700 });
  const fakeBin = join(base, '.local', 'bin');
  await mkdir(fakeBin, { recursive: true });
  await writeFile(join(fakeBin, 'git'), '#!/bin/sh\nexit 4\n', { mode: 0o700 });
  const launcher = fileURLToPath(new URL('../scripts/seo-pulse-drafts-local.sh', import.meta.url));
  const run = () => promisify(execFile)('/bin/bash', [launcher, base, base, '--recover'], { env: { ...process.env, HOME: base } });
  await assert.rejects(run(), { code: 4 });
  const lock = join(state, '.lock');
  const holder = spawn('python3', ['-u', '-c',
    'import fcntl,sys; f=open(sys.argv[1]); fcntl.flock(f,fcntl.LOCK_EX); print("locked"); sys.stdin.read()', lock]);
  const closed = once(holder, 'close');
  try {
    const ready = await Promise.race([once(holder.stdout, 'data'), closed]);
    assert.match(String(ready[0]), /locked/);
    await Promise.all([assert.rejects(run(), { code: 75 }), assert.rejects(run(), { code: 75 })]);
  } finally {
    holder.stdin.end();
    await closed;
  }
  await chmod(state, 0o755);
  await assert.rejects(run(), { code: 1 });
});

const launcherFiles = {
  'scripts/seo-pulse-drafts.mjs': `import { readFileSync, writeFileSync } from 'node:fs';
import { marker } from './lib/is-invoked-directly.mjs';
const schema = JSON.parse(readFileSync(new URL('./seo-pulse-drafts.schema.json', import.meta.url)));
writeFileSync(process.env.HOME + '/ran.json', JSON.stringify({ marker, schema, args: process.argv.slice(2) }));
`,
  'scripts/seo-pulse-drafts.schema.json': '{"title":"fixture"}',
  'scripts/lib/is-invoked-directly.mjs': "export const marker = 'from main';\n",
  'data/unrelated.txt': 'blob che il launcher non deve scaricare',
};

/** A real blob:none clone of a repository holding `files`, and the launcher that runs on it. */
async function partialClone(t, files) {
  const base = await mkdtemp(join(tmpdir(), 'pulse-partial-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  // A hook that runs this test exports GIT_DIR and friends, which would point these commands at the real repository.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    HOME: base, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const exec = (command, args) => promisify(execFile)(command, args, { env });
  const git = async (directory, ...args) => (await exec('git', ['-C', directory, ...args])).stdout.trim();

  const origin = join(base, 'origin');
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(origin, dirname(path)), { recursive: true });
    await writeFile(join(origin, path), content);
  }
  await git(origin, 'init', '--quiet', '--initial-branch=main');
  await git(origin, 'config', 'uploadpack.allowFilter', 'true');
  await git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  await git(origin, 'add', '.');
  await git(origin, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture');

  const repo = join(base, 'frontaliere-si-o-no');
  await exec('git', ['clone', '--quiet', '--no-checkout', '--filter=blob:none', 'file://' + origin, repo]);
  const launcher = fileURLToPath(new URL('../scripts/seo-pulse-drafts-local.sh', import.meta.url));
  await mkdir(join(base, '.config', 'frontaliere'), { recursive: true });
  await mkdir(join(base, '.local', 'bin'), { recursive: true });
  await symlink(process.execPath, join(base, '.local', 'bin', 'node'));
  const state = join(base, '.config', 'frontaliere', 'seo-pulse-drafts');
  return { base, origin, repo, state, git, run: () => exec('/bin/bash', [launcher, base, base, '--recover']) };
}

test('launcher runs the three files of origin/main and leaves every other blob on the remote', async t => {
  const { base, origin, repo, state, git, run } = await partialClone(t, launcherFiles);
  const missing = async () => (await git(repo, 'rev-list', '--objects', '--missing=print', 'origin/main'))
    .split('\n').filter(line => line.startsWith('?')).map(line => line.slice(1)).sort();
  const blobs = await Promise.all(Object.keys(launcherFiles).map(path => git(origin, 'rev-parse', 'main:' + path)));
  assert.deepEqual(await missing(), blobs.toSorted());

  await run();
  assert.deepEqual(JSON.parse(await readFile(join(base, 'ran.json'))), { marker: 'from main', schema: { title: 'fixture' },
    args: ['--workspace', base, '--directory', state, '--imports', base + '/dati/e3', '--dossiers', state + '/dossiers'] });
  assert.match(await readFile(join(state, 'status.txt'), 'utf8'), /^complete \S+\n$/);
  assert.deepEqual((await readdir(state)).filter(name => name.startsWith('runtime.')), []);
  assert.deepEqual(await missing(), [blobs.at(-1)]);
});

test('launcher names the file it could not read, since its output goes to /dev/null', async t => {
  const missing = 'scripts/seo-pulse-drafts.schema.json';
  const { [missing]: _, ...files } = launcherFiles;
  const { base, state, git, origin, run } = await partialClone(t, files);
  await assert.rejects(run());
  const revision = await git(origin, 'rev-parse', 'main');
  assert.match(await readFile(join(state, 'status.txt'), 'utf8'),
    new RegExp(`^retryable_runner \\S+ git_show_failed ${revision}:${missing}\n$`));
  await assert.rejects(readFile(join(base, 'ran.json')), { code: 'ENOENT' });
  assert.deepEqual((await readdir(state)).filter(name => name.startsWith('runtime.')), []);
});
