import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createCrawlerGenerationSentinel, GROUP_IDS } from '../../scripts/lib/crawler-generation-contract.mjs';
import { createCrawlerSlotLauncher } from '../../scripts/lib/crawler-slot-launcher.mjs';
import { openCrawlerSlotJournal, provisionCrawlerSlotJournal } from '../../scripts/lib/crawler-slot-journal.mjs';

import { CLAIM_COLLECTION, CRAWLER_OUTBOX_STATUS } from './cloudSchedulerWorkflowContract.js';
import { consumeCrawlerSlot, createCrawlerSlotOutbox } from './crawlerSlotHandoff.js';

const scheduledAt = '2026-12-12T21:00:03.022Z';
const expiresAtMs = Date.parse('2026-12-12T21:10:00Z');
const source = { scheduledAt, expiresAtMs, repoId: 13,
  corpusCodeCommit: 'f3602fcc5d158a0985504af8516753026d92c086',
  siteCodeCommit: 'd446626954a47bf6dc8ce3d5244231f27604e79a' };
const key = 'orchestrate-crawlers.yml_2026-12-12T21:00:00.000Z';
const now = () => Date.parse(scheduledAt);

function database(t) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'f360-slot-handoff-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const open = () => {
    const db = new DatabaseSync(join(directory, 'emulator.db'));
    db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS claim (key TEXT PRIMARY KEY, payload TEXT)');
    return db;
  };
  const journalPath = join(directory, 'execution.db');
  const expectedJournal = provisionCrawlerSlotJournal(journalPath);
  open.journal = () => {
    const executionJournal = openCrawlerSlotJournal(journalPath, expectedJournal);
    t.after(() => executionJournal.close());
    return executionJournal;
  };
  return open;
}

function adapter(db) {
  const read = (key) => {
    const row = db.prepare('SELECT payload FROM claim WHERE key = ?').get(key);
    return { exists: Boolean(row), data: () => row && JSON.parse(row.payload) };
  };
  return {
    create(key, payload) {
      db.prepare('INSERT INTO claim VALUES (?, ?)').run(key, JSON.stringify(payload));
    },
    collection(name) {
      assert.equal(name, CLAIM_COLLECTION);
      return { doc: (key) => ({ key, get: async () => read(key) }) };
    },
    async runTransaction(run) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await run({
          get: async (ref) => read(ref.key), create: (ref, payload) => this.create(ref.key, payload),
        });
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

test('uses the original slot identity and never overwrites the current transport claim', async (t) => {
  const db = database(t)();
  t.after(() => db.close());
  const claims = adapter(db);
  const outbox = createCrawlerSlotOutbox(claims);
  await assert.rejects(outbox.enqueue({ ...source, scheduledAt: '2026-12-12T20:59:00Z' }), /Not a crawler scheduler slot/);
  claims.create(key, { status: 'pending' });
  await assert.rejects(outbox.enqueue(source), /different delivery/);
});

test('durable outbox replays the exact approved message and rejects drift or substitution', async (t) => {
  const db = database(t)();
  t.after(() => db.close());
  const outbox = createCrawlerSlotOutbox(adapter(db));
  const message = await outbox.enqueue(source);
  assert.equal(message.slotIso, key.slice('orchestrate-crawlers.yml_'.length));
  assert.equal((await adapter(db).collection(CLAIM_COLLECTION).doc(key).get()).data().status, CRAWLER_OUTBOX_STATUS);
  assert.deepEqual(await outbox.enqueue({ ...source, scheduledAt: '2026-12-12T21:00:30Z' }), message);
  await assert.rejects(outbox.enqueue({ ...source, siteCodeCommit: '0'.repeat(40) }), /different delivery/);
  await assert.rejects(outbox.read({ ...message, corpusCodeCommit: '0'.repeat(40) }), /Invalid crawler outbox/);
  await assert.rejects(outbox.read({ ...message, unknown: true }), /Invalid crawler outbox/);
  await assert.rejects(outbox.read({ ...message, id: '0'.repeat(64) }), /Invalid crawler outbox/);
});

test('concurrent redelivery never launches twice and acknowledged replay survives reopen', async (t) => {
  const open = database(t);
  const first = open();
  const outbox = createCrawlerSlotOutbox(adapter(first));
  const message = await outbox.enqueue(source);
  let calls = 0;
  let allowReturn;
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  const gate = new Promise((resolve) => { allowReturn = resolve; });
  const launcher = async (received) => {
    assert.deepEqual(received, message);
    calls += 1;
    started();
    await gate;
    return { corpusCodeCommit: received.corpusCodeCommit, siteCodeCommit: received.siteCodeCommit,
      digest: `sha256:${"a".repeat(64)}` };
  };
  const pending = consumeCrawlerSlot({ message, outbox, journal: open.journal(), launcher, now });
  await entered;
  assert.deepEqual(await consumeCrawlerSlot({ message, outbox, journal: open.journal(), launcher, now }),
    { status: 'reconcile-only', ack: false });
  allowReturn();
  assert.deepEqual(await pending, { status: 'submitted', ack: true });
  first.close();

  const second = open();
  t.after(() => second.close());
  assert.deepEqual(await consumeCrawlerSlot({
    message, outbox: createCrawlerSlotOutbox(adapter(second)), journal: open.journal(), launcher, now,
  }), { status: 'duplicate', ack: true });
  assert.equal(calls, 1);
});

test('ambiguous submission and late delivery never retry the launcher across reopen', async (t) => {
  const open = database(t);
  const first = open();
  const outbox = createCrawlerSlotOutbox(adapter(first));
  const message = await outbox.enqueue(source);
  let calls = 0;
  const launcher = async () => { calls += 1; throw new Error('response missing'); };
  await assert.rejects(consumeCrawlerSlot({ message, outbox, journal: open.journal(), launcher, now }),
    /response missing/);
  first.close();

  const second = open();
  t.after(() => second.close());
  const delivery = { message, outbox: createCrawlerSlotOutbox(adapter(second)), journal: open.journal(), launcher };
  assert.deepEqual(await consumeCrawlerSlot({ ...delivery, now }), { status: 'reconcile-only', ack: false });
  assert.deepEqual(await consumeCrawlerSlot({ ...delivery, now: () => expiresAtMs }),
    { status: 'expired-or-early', ack: false });
  assert.equal(calls, 1);
});


test('launcher adapter uses the exact cohort contract and holds an incomplete wave', async () => {
  const generationToken = '701-1';
  const admittedWave = async () => ({ generationToken, checkpointPath: 'private-emulator.json' });
  const configuration = { runWave: async (input) => {
    assert.deepEqual(input.groupIds, GROUP_IDS);
    assert.equal(input.delayMs, 60_000);
    assert.equal(input.shadowReady, true);
    assert.equal(input.generationToken, generationToken);
    const groupRunIds = Object.fromEntries(input.groupIds.map((group) => [group, String(Number(group))]));
    return createCrawlerGenerationSentinel({ ...input, groupRunIds }, GROUP_IDS);
  }, admittedWave };
  assert.equal((await createCrawlerSlotLauncher(configuration)(source, () => {})).groups['25'].runId, '25');
  await assert.rejects(createCrawlerSlotLauncher({
    ...configuration,
    runWave: (input) => createCrawlerGenerationSentinel({
      ...input, groupRunIds: Object.fromEntries(input.groupIds.map((group) => [group, null])),
    }, GROUP_IDS),
  })(source, () => {}), /does not bind|did not submit/);
});


test('expiry during reservation or private preparation never reaches the wave', async (t) => {
  const open = database(t);
  const db = open();
  t.after(() => db.close());
  const outbox = createCrawlerSlotOutbox(adapter(db));
  const message = await outbox.enqueue(source);
  let clock = expiresAtMs - 1;
  let launched = 0;
  const ledger = open.journal();
  const delayedJournal = {
    ...ledger,
    reserve: async (...args) => {
      const result = await ledger.reserve(...args);
      clock = expiresAtMs;
      return result;
    },
  };
  const outcome = await consumeCrawlerSlot({ message, outbox, journal: delayedJournal,
    now: () => clock, launcher: async () => { launched += 1; } });
  assert.deepEqual(outcome, { status: 'reconcile-only', ack: false });

  const adapted = createCrawlerSlotLauncher({
    runWave: () => { launched += 1; },
    admittedWave: async () => {
      clock = expiresAtMs;
      return {};
    },
  });
  clock = expiresAtMs - 1;
  await assert.rejects(adapted(message, () => {
    if (clock >= expiresAtMs) throw new Error('Crawler delivery expired before launch');
  }), /expired before launch/);
  assert.equal(launched, 0);
});


test('a removed, replaced, or symlinked journal fails closed on reopen', (t) => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'f360-journal-identity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'execution.db');
  const retained = join(directory, 'retained.db');
  const identity = provisionCrawlerSlotJournal(path);
  assert.throws(() => provisionCrawlerSlotJournal(path), /EEXIST/);
  assert.throws(() => openCrawlerSlotJournal(path, { ...identity, journalId: 'wrong' }), /does not match/);
  renameSync(path, retained);
  assert.throws(() => openCrawlerSlotJournal(path, identity), /ENOENT/);
  copyFileSync(retained, path);
  assert.throws(() => openCrawlerSlotJournal(path, identity), /substituted/);
  rmSync(path);
  symlinkSync(retained, path);
  assert.throws(() => openCrawlerSlotJournal(path, identity), /Invalid physical/);
});


test('expiry after the initial checkpoint refuses the former first provider POST', async (t) => {
  const open = database(t);
  const db = open();
  t.after(() => db.close());
  const outbox = createCrawlerSlotOutbox(adapter(db));
  const message = await outbox.enqueue(source);
  const journal = open.journal();
  let clock = expiresAtMs - 1;
  let providerPosts = 0;
  const launcher = createCrawlerSlotLauncher({
    admittedWave: async () => ({ dispatch: () => { providerPosts += 1; } }),
    runWave: async (options) => {
      // The original wave first persists its checkpoint, then catches dispatch
      // errors and requests the inter-group sleep.
      clock = expiresAtMs;
      await assert.rejects(options.dispatch({ group: '01' }), /expired before launch/);
      return options.sleep(60_000);
    },
  });
  await assert.rejects(consumeCrawlerSlot({ message, outbox, journal, launcher, now: () => clock }),
    /expired before launch/);
  clock = expiresAtMs - 1;
  assert.deepEqual(await consumeCrawlerSlot({ message, outbox, journal, launcher, now: () => clock }),
    { status: 'reconcile-only', ack: false });
  assert.equal(providerPosts, 0);
});
