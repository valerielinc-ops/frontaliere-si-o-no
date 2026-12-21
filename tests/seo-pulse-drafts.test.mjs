import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const imports = join(base, 'imports');
  const dossiers = join(base, 'dossiers');
  await mkdir(imports, { mode: 0o700 });
  await mkdir(dossiers, { mode: 0o700 });
  for (const slot of fixtures) {
    if (slot.existing) await writeFile(join(imports, slot.existing), 'Bozza immutabile ' + slot.id, { mode: 0o600 });
    else await writeFile(join(dossiers, slot.promptId + '.json'), JSON.stringify(dossier(slot)), { mode: 0o600 });
  }
  return { directory, imports, dossiers, now, fetchImpl: webFixture, generate: draftFixture, base };
}

test('pilot has two dated slots in each ISO week and respects the ISO year boundary', async () => {
  assert.equal(isoWeek('2027-01-01T23:59:00Z'), '2026-W53');
  assert.equal(isoWeek('2027-01-04T00:00:00Z'), '2027-W01');
  assert.equal(isoWeek('2029-12-31T12:00:00Z'), '2030-W01');
  assert.equal(new Set(fixtures.map(slot => slot.id)).size, 12);
  assert.deepEqual(fixtures.map(slot => slot.promptId),
    ['P06', 'P14', 'P02', 'P04', 'P08', 'P10', 'P11', 'P12', 'P07', 'P09', 'P13', 'P15']);
  for (const slot of fixtures) assert.match(slot.plannedAt, /T10:45:00\.000Z$/);
  for (let i = 1; i <= 6; i++) {
    assert.deepEqual(fixtures.filter(slot => slot.week === '2027-W0' + i)
      .map(slot => new Date(slot.plannedAt).getUTCDay()), [1, 4]);
  }
  const schedule = await readFile(new URL('../scripts/seo-pulse-drafts.launchd.plist', import.meta.url), 'utf8');
  assert.match(schedule, /<key>Hour<\/key><integer>11<\/integer><key>Minute<\/key><integer>45<\/integer>/);
});

test('replays all twelve with private atomic records and preserves both input drafts', async t => {
  const input = await sandbox(t);
  const originals = await Promise.all(fixtures.slice(0, 2).map(slot => readFile(join(input.imports, slot.existing))));
  assert.deepEqual(await runSlots(input), { ready: 10, imported: 2, recovered: 0, pending: 0, integrityFailures: [] });
  assert.equal((await lstat(input.directory)).mode & 0o777, 0o700);
  assert.equal((await readdir(input.directory)).length, 12);
  for (const [i, slot] of fixtures.entries()) {
    const path = join(input.directory, slot.id + '.json');
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    const record = JSON.parse(await readFile(path));
    assert.equal(record.status, 'ready_for_review');
    assert.equal(record.slot.plannedAt, slot.plannedAt);
    if (slot.existing) {
      assert.deepEqual(await readFile(record.import.reference), originals[i]);
      assert.equal(record.import.sha256, createHash('sha256').update(originals[i]).digest('hex'));
      assert.equal(record.draft, undefined);
    } else {
      assert.equal(record.draft.cta, cta);
      assert.match(record.draft.disclosure, /intelligenza artificiale|AI helped/);
      assert.equal(record.draft.sources[0].url, source);
      assert.equal(record.draft.checkedOn, '2027-02-12');
    }
  }
  assert.deepEqual(await runSlots({ ...input, fetchImpl: assert.fail, generate: assert.fail }),
    { ready: 0, imported: 0, recovered: 12, pending: 0, integrityFailures: [] });
});

test('keeps missing evidence, invalid CTA and failed commits recoverable without duplicating earlier slots', async t => {
  const input = await sandbox(t);
  const firstNew = fixtures[2];
  const secondNew = fixtures[3];
  const dossierFile = join(input.dossiers, firstNew.promptId + '.json');
  const repos = join(input.dossiers, secondNew.promptId + '.json');
  const timestamp = new Date(secondNew.plannedAt);
  const opts = { ...input, now: timestamp };
  await writeFile(dossierFile, JSON.stringify(dossier(firstNew, { sources: [] })));
  await writeFile(repos, JSON.stringify(dossier(secondNew, { cta: 'https://invalid.example/fixture/' })));
  assert.deepEqual(await runSlots({ ...opts, fetchImpl: assert.fail, generate: assert.fail }),
    { ready: 0, imported: 2, recovered: 0, pending: 2, integrityFailures: [] });
  const fresh = { verifiedOn: timestamp.toISOString().slice(0, 10), url: source, title: 'Fonte fixture', version: 'v1' };
  await writeFile(dossierFile, JSON.stringify(dossier(firstNew, { sources: [fresh] })));
  await writeFile(repos, JSON.stringify(dossier(secondNew, { sources: [fresh] })));
  const brokenCanonical = () => new Response('<html><head></head></html>', { headers: { 'content-type': 'text/html' } });
  assert.deepEqual(await runSlots({ ...opts, fetchImpl: async url => url === cta ? brokenCanonical() : new Response('fixture'), generate: assert.fail }),
    { ready: 0, imported: 0, recovered: 2, pending: 2, integrityFailures: [] });
  const busy = Object.assign(new Error('Fixture guard busy'), { code: 75 });
  await assert.rejects(runSlots({ ...opts, generate: async () => { throw busy; } }), { code: 75 });
  assert.equal((await readdir(input.directory)).length, 2);
  await writeFile(join(input.directory, firstNew.id + '.json.fixture.tmp'), 'interrupted before link', { mode: 0o600 });
  assert.deepEqual(await runSlots(opts), { ready: 2, imported: 0, recovered: 2, pending: 0, integrityFailures: [] });
  assert.deepEqual(await runSlots({ ...opts, fetchImpl: assert.fail, generate: assert.fail }),
    { ready: 0, imported: 0, recovered: 4, pending: 0, integrityFailures: [] });
});

test('review and replay attest the original bytes and recover after restoring them', async t => {
  const input = await sandbox(t);
  const [first, , generated] = fixtures;
  const opts = { ...input, now: new Date(generated.plannedAt) };
  const fresh = { verifiedOn: '2027-01-11', url: source, title: 'Fonte fixture', version: 'v1' };
  await writeFile(join(input.dossiers, generated.promptId + '.json'), JSON.stringify(dossier(generated, { sources: [fresh] })));
  assert.deepEqual(await runSlots(opts), { ready: 1, imported: 2, recovered: 0, pending: 0, integrityFailures: [] });

  const original = join(input.imports, first.existing);
  const originalBytes = await readFile(original);
  const originalRecord = join(input.directory, first.id + '.json');
  const originalRecordBytes = await readFile(originalRecord);
  const before = await readdir(input.directory);
  const importedReview = { ...opts, id: first.id, verdict: 'approved' };
  const mismatch = { code: 'draft_attestation_mismatch' };
  await writeFile(original, 'Sostituzione della bozza A con B');
  assert.deepEqual((await runSlots(opts)).integrityFailures, [first.id]);
  await assert.rejects(recordReview(importedReview), mismatch);
  await writeFile(original, originalBytes);
  await chmod(original, 0o644);
  await assert.rejects(recordReview(importedReview), mismatch);
  assert.deepEqual(await readFile(originalRecord), originalRecordBytes);
  assert.deepEqual(await readdir(input.directory), before);
  await chmod(original, 0o600);
  assert.deepEqual(await runSlots({ ...opts, fetchImpl: assert.fail, generate: assert.fail }),
    { ready: 0, imported: 0, recovered: 3, pending: 0, integrityFailures: [] });
  await recordReview(importedReview);

  const generatedPath = join(input.directory, generated.id + '.json');
  const generatedBytes = await readFile(generatedPath);
  const generatedRecord = JSON.parse(generatedBytes);
  const changedDraft = { ...generatedRecord, draft: { ...generatedRecord.draft, body: 'Testo sostituito' } };
  const generatedReview = { ...opts, id: generated.id, verdict: 'approved' };
  await writeFile(generatedPath, JSON.stringify(changedDraft));
  await assert.rejects(recordReview(generatedReview), mismatch);
  assert.deepEqual((await runSlots(opts)).integrityFailures, [generated.id]);
  await writeFile(generatedPath, generatedBytes);
  await recordReview(generatedReview);

  const names = (await readdir(input.directory)).filter(name => name.includes('-review-'));
  assert.equal(names.length, 2);
  const imported = JSON.parse(await readFile(join(input.directory, names.find(name => name.startsWith(first.id)))));
  assert.equal(imported.sha256, createHash('sha256').update(originalBytes).digest('hex'));
  assert.equal(imported.recordSha256, createHash('sha256').update(originalRecordBytes).digest('hex'));
  const reviewed = JSON.parse(await readFile(join(input.directory, names.find(name => name.startsWith(generated.id)))));
  assert.equal(reviewed.sha256, createHash('sha256').update(JSON.stringify(generatedRecord.draft)).digest('hex'));
  assert.equal(reviewed.recordSha256, createHash('sha256').update(generatedBytes).digest('hex'));
});

test('an altered or missing P06 leaves its ledger intact while later slots complete', async t => {
  const input = await sandbox(t);
  const first = fixtures[0];
  const last = fixtures.at(-1);
  const original = join(input.imports, first.existing);
  const bytes = await readFile(original);
  await runSlots({ ...input, now: new Date(first.plannedAt) });
  const path = join(input.directory, first.id + '.json');
  const ledger = await readFile(path);
  await writeFile(original, 'Originale alterato');
  const busy = Object.assign(new Error('Fixture guard busy'), { code: 75 });
  await assert.rejects(runSlots({ ...input, generate: async () => { throw busy; } }), { code: 75 });
  assert.deepEqual(await runSlots(input),
    { ready: 10, imported: 0, recovered: 1, pending: 0, integrityFailures: [first.id] });
  const final = JSON.parse(await readFile(join(input.directory, last.id + '.json')));
  assert.equal(final.slot.promptId, 'P15');
  await rm(original);
  assert.deepEqual(await runSlots({ ...input, generate: assert.fail }),
    { ready: 0, imported: 0, recovered: 11, pending: 0, integrityFailures: [first.id] });
  assert.deepEqual(await readFile(path), ledger);
  await writeFile(original, bytes, { mode: 0o600 });
  assert.deepEqual(await runSlots({ ...input, generate: assert.fail }),
    { ready: 0, imported: 0, recovered: 12, pending: 0, integrityFailures: [] });
});

test('P13 accepts both exact primary-source hosts and rejects lookalikes without fetching them', async t => {
  const input = await sandbox(t);
  const slot = fixtures.find(item => item.promptId === 'P13');
  const path = join(input.dossiers, 'P13.json');
  const tariff = 'https://arcobaleno.ch/fixture';
  const rate = 'https://www.ecb.europa.eu/fixture';
  const requested = [];
  const reference = url => ({ url, title: 'Fonte fixture', verifiedOn: '2027-02-01', version: 'v1' });
  const opts = { ...input, fetchImpl: async (url, options) => {
    requested.push(url);
    if ([tariff, rate].includes(url)) {
      assert.equal(options.redirect, 'manual');
      return new Response('fonte fixture');
    }
    return webFixture(url, options);
  }, generate: slot => slot.promptId === 'P13'
    ? { ...draftFixture(slot), sourceUrls: [tariff, rate] }
    : draftFixture(slot) };
  for (const url of ['https://www.arcobaleno.ch/', 'https://arcobaleno.ch.example.com/', 'https://ecb.europa.eu/', 'https://www.ecb.europa.eu.example.com/']) {
    await writeFile(path, JSON.stringify(dossier(slot, { sources: [reference(url)] })));
    assert.equal((await runSlots(opts)).pending, 1);
    assert.ok(!requested.includes(url));
  }
  await writeFile(path, JSON.stringify(dossier(slot, { sources: [reference(tariff), reference(rate)] })));
  assert.deepEqual(await runSlots(opts), { ready: 1, imported: 0, recovered: 11, pending: 0, integrityFailures: [] });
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
