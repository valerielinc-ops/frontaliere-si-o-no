import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { createSharedCrawlerFence, controlPath, slotMessage } from './crawlerAuthorityFence.js';

const slot = '2026-12-12T21:00:00.000Z';
const deadline = Date.parse(slot) + 120_000;
const key = 'orchestrate-crawlers.yml_' + slot;
const source = {
  siteCodeCommit: 'd446626954a47bf6dc8ce3d5244231f27604e79a',
  corpusCodeCommit: 'f3602fcc5d158a0985504af8516753026d92c086',
};

function setup(t, provision = true) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE documents (id TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const get = (name) => {
    const row = sqlite.prepare('SELECT value FROM documents WHERE id=?').get(name);
    return { exists: Boolean(row), data: () => row && JSON.parse(row.value) };
  };
  const insert = (id, value) => sqlite.prepare('INSERT INTO documents VALUES (?,?)').run(id, JSON.stringify(value));
  if (provision) insert(controlPath, { activeClaim: null, authority: 'cloud', epoch: 1, drainAnchor: 'sha256:' + 'a'.repeat(64) });
  let order = Promise.resolve();
  const db = {
    collection(name) {
      assert.equal(name, 'workflow_dispatch_claims');
      return { doc: (id) => ({
        id, get: async () => get(id),
        set: async (value, options) => {
          const merged = options?.merge ? { ...get(id).data(), ...value } : value;
          sqlite.prepare('INSERT INTO documents VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value')
            .run(id, JSON.stringify(merged));
        },
      }) };
    },
    runTransaction(fn) {
      const result = order.then(async () => {
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          const output = await fn({
            get: async ({ id }) => get(id),
            create: ({ id }, value) => insert(id, value),
            update: ({ id }, value) => sqlite.prepare('UPDATE documents SET value=? WHERE id=?')
              .run(JSON.stringify({ ...get(id).data(), ...value }), id),
          });
          sqlite.exec('COMMIT');
          return output;
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      });
      order = result.catch(() => {});
      return result;
    },
  };
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const terminalVerifier = ({ claimKey, snapshot, receipt }) => claimKey === key
    && receipt?.id === 'fixture-terminal-record' && receipt.epoch === snapshot.epoch
    && receipt.authority === snapshot.authority;
  const fence = createSharedCrawlerFence({
    db, stationPublicKey: publicKey, source, now: () => Date.parse(slot) + 1,
    verifyProviderTerminal: terminalVerifier,
  });
  function station(epoch) {
    const offer = slotMessage({ authority: 'mac', epoch, scheduledAt: slot, expiresAtMs: deadline, ...source });
    return [offer, sign(null, Buffer.from(JSON.stringify(offer)), privateKey)];
  }
  return { fence, station, insert, get, db, terminalVerifier };
}

test('native cloud POST acknowledgement is not drain and terminal proof releases only its unique claim', async (t) => {
  const { fence, station, get } = setup(t);
  const cloud = fence.cloudTransport(deadline).claimStore;
  assert.equal(await cloud.acquire(key), 'acquired');
  await cloud.markDispatched(key, Date.parse(slot) + 2);
  assert.equal(get(key).data().status, 'crawler-fence-pending');
  assert(get(key).data().leaseUntilMs > Date.parse(slot) + 86_400_000);
  assert.equal(await cloud.acquire(key), 'in_flight');
  assert.equal(await fence.reserveMac(...station(2)), 'inactive');
  await assert.rejects(fence.switchAuthority({ authority: 'cloud', epoch: 1 }, 'mac'), /unresolved/);
  await assert.rejects(fence.finishFromProvider(key, { id: 'mismatch' }), /terminal proof/);
  await fence.finishFromProvider(key, { id: 'fixture-terminal-record', authority: 'cloud', epoch: 1 });
  assert.deepEqual(await fence.switchAuthority({ authority: 'cloud', epoch: 1 }, 'mac'), { authority: 'mac', epoch: 2 });
  assert.equal(await fence.reserveMac(...station(2)), 'duplicate');
  assert.equal(await cloud.acquire(key), 'in_flight');
});

test('cutover and competing claims use one transaction order, rollback refuses unresolved outcomes', async (t) => {
  const { fence, station } = setup(t);
  const [changed, cloud, mac] = await Promise.all([
    fence.switchAuthority({ authority: 'cloud', epoch: 1 }, 'mac'),
    fence.cloudTransport(deadline).claimStore.acquire(key),
    fence.reserveMac(...station(2)),
  ]);
  assert.deepEqual(changed, { authority: 'mac', epoch: 2 });
  assert.deepEqual([cloud, mac], ['in_flight', 'reserved']);
  await assert.rejects(fence.switchAuthority(changed, 'cloud'), /unresolved/);
  await fence.finishFromProvider(key, { id: 'fixture-terminal-record', authority: 'mac', epoch: 2 });
  assert.deepEqual(await fence.switchAuthority(changed, 'cloud'), { authority: 'cloud', epoch: 3 });
  assert.equal(await fence.cloudTransport(deadline).claimStore.acquire(key), 'dispatched');
  assert.equal(await fence.reserveMac(...station(2)), 'inactive');
});

test('unknown initial boundary, preexisting claim and forged station signature all fail closed', async (t) => {
  assert.throws(() => createSharedCrawlerFence({ source }), /terminal verifier is required/);
  const { fence: missing } = setup(t, false);
  await assert.rejects(missing.cloudTransport(deadline).claimStore.acquire(key), /unprovisioned/);
  const { fence, station, insert } = setup(t);
  insert(key, { status: 'pending', leaseUntilMs: 0 });
  assert.equal(await fence.cloudTransport(deadline).claimStore.acquire(key), 'in_flight');
  await assert.rejects(fence.switchAuthority({ authority: 'cloud', epoch: 1 }, 'mac'), /unresolved/);
  const [message, signature] = station(2);
  await assert.rejects(fence.reserveMac({ ...message, epoch: 3 }, signature), /invalid station/);
  assert.equal(await fence.reserveMac(message, signature), 'inactive');
});

test('exact original Cloud dispatcher uses the shared fence and emits one allowlisted emulated POST', async (t) => {
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.endsWith('/cloudSchedulerWorkflowDispatch.js')) {
        const fixtures = {
          './githubProxy.js': 'export const GITHUB_API = "https://api.github.com"; export async function getRepoConfig() { throw new Error("No production credentials in fixture"); }',
          './newsletterResendWebhookCore.js': 'export function getAdminDb() { return globalThis[Symbol.for("crawler-fence-test-db")]; }',
        };
        if (Object.hasOwn(fixtures, specifier)) {
          return { url: 'data:text/javascript,' + encodeURIComponent(fixtures[specifier]), shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { createFirestoreClaimStore, dispatchOrchestrator, dispatchScheduledOrchestrator } = await import('./orchestratorCronDispatch.js');
  const { fence, db } = setup(t);
  globalThis[Symbol.for('crawler-fence-test-db')] = db;
  t.after(() => { delete globalThis[Symbol.for('crawler-fence-test-db')]; });
  const originalClaims = await createFirestoreClaimStore();
  const endpoint = 'https://api.github.com/repos/site-owner/site-repo/actions/workflows/orchestrate-crawlers.yml/dispatches';
  let posts = 0;
  const dispatch = () => dispatchOrchestrator({
    scheduledAt: slot,
    now: () => Date.parse(slot) + 1,
    getRepoConfigImpl: async () => ({ owner: 'site-owner', repo: 'site-repo', pat: 'isolated-fixture-placeholder' }),
    ...fence.cloudTransport(deadline, async (url, options) => {
      posts += 1;
      assert.equal(url, endpoint);
      assert.deepEqual(JSON.parse(options.body),
        { ref: 'main', inputs: { trigger_source: 'cloud-scheduler', scheduled_slot: slot } });
      return { ok: true, status: 204 };
    }, endpoint),
  });
  assert.equal((await dispatch()).dispatched, true);
  assert.equal((await dispatch()).reason, 'in_flight');
  assert.equal(await originalClaims.acquire(key, Date.parse(slot) + 120_000), 'in_flight');
  assert.equal(posts, 1);

  const legacy = setup(t, false);
  globalThis[Symbol.for('crawler-fence-test-db')] = legacy.db;
  let legacyPosts = 0;
  const fixtureDispatch = (options) => dispatchOrchestrator({
    fetchImpl: async () => { legacyPosts += 1; return { ok: true, status: 204 }; },
    getRepoConfigImpl: async () => ({ owner: 'site-owner', repo: 'site-repo', pat: 'isolated-fixture-placeholder' }),
    ...options,
  });
  const legacyInputs = { scheduledAt: slot, now: () => Date.parse(slot) + 1, dispatch: fixtureDispatch };
  assert.equal((await dispatchScheduledOrchestrator(legacyInputs)).dispatched, true);
  assert.equal(legacyPosts, 1);
  assert.equal(legacy.get(key).data().status, 'dispatched');

  const shared = setup(t);
  globalThis[Symbol.for('crawler-fence-test-db')] = shared.db;
  const sharedInputs = {
    ...legacyInputs,
    mode: 'shared-fence',
    configuration: { ...source, windowMs: 120_000 },
    getDb: () => shared.db,
    verifyProviderTerminal: shared.terminalVerifier,
    post: async () => { throw new Error('inactive Cloud route reached provider'); },
  };
  for (const missing of [undefined, {}]) {
    await assert.rejects(dispatchScheduledOrchestrator({
      ...sharedInputs,
      getDb: () => assert.fail('missing verifier reached Firestore'),
      verifyProviderTerminal: missing,
      dispatch: () => assert.fail('missing verifier reached the dispatcher'),
    }), /requires a provider terminal verifier/);
  }
  assert.equal(shared.get(key).exists, false);
  assert.equal((await dispatchScheduledOrchestrator(legacyInputs)).reason, 'in_flight');
  const mac = await shared.fence.switchAuthority({ authority: 'cloud', epoch: 1 }, 'mac');
  assert.equal((await dispatchScheduledOrchestrator(sharedInputs)).reason, 'in_flight');
  assert.equal(await shared.fence.reserveMac(...shared.station(mac.epoch)), 'reserved');
  assert.equal((await dispatchScheduledOrchestrator(legacyInputs)).reason, 'in_flight');
  assert.equal(legacyPosts, 1);

  const cloudOnly = setup(t);
  let fencedPosts = 0;
  assert.equal((await dispatchScheduledOrchestrator({
    ...sharedInputs,
    getDb: () => cloudOnly.db,
    verifyProviderTerminal: cloudOnly.terminalVerifier,
    dispatch: (options) => dispatchOrchestrator({
      ...options,
      getRepoConfigImpl: async () => ({ owner: 'valerielinc-ops', repo: 'frontaliere-si-o-no', pat: 'fixture' }),
    }),
    post: async () => { fencedPosts += 1; return { ok: true, status: 204 }; },
  })).dispatched, true);
  assert.equal(fencedPosts, 1);
  await cloudOnly.fence.finishFromProvider(key, { id: 'fixture-terminal-record', authority: 'cloud', epoch: 1 });
  assert.equal(cloudOnly.get(controlPath).data().activeClaim, null);
  assert.equal(cloudOnly.get(key).data().terminalVerified, true);
});
