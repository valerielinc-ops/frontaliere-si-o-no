import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { candidateLocalPart, isCandidateLocalPart, CANDIDATE_LOCAL_PART_MAX } = await import('../functions/src/lib/candidateAddress.js');
const {
  ALIAS_DOMAIN,
  aliasLocalPart,
  aliasTarget,
  candidateHash,
  ensureOrderAlias,
  orderIdForAlias,
  removeOrderAlias,
} = await import('../functions/src/assistedApplicationAlias.js');
// Worker module, no types: it keeps its own copy of the address format.
// @ts-expect-error — Cloudflare Worker module
const { isAssistedAlias } = await import('../infra/cloudflare-email-worker/stop-reply-handler.js');

const on = async () => 'on';

function fakeCf() {
  const rules = new Map<string, string>();
  return {
    rules,
    async createRule(address: string) {
      const id = `rule-${rules.size + 1}-${address}`;
      rules.set(id, address);
      return id;
    },
    async deleteRule(id: string) { rules.delete(id); },
  };
}

/** Firestore serialises conflicting transactions; the in-memory double does not, so do it here. */
function serialised(store: ReturnType<typeof createMemoryFirestore>) {
  let tail: Promise<unknown> = Promise.resolve();
  const db = Object.create(store.db);
  db.runTransaction = (callback: any) => {
    const run = tail.then(() => store.db.runTransaction(callback));
    tail = run.catch(() => undefined);
    return run;
  };
  return db;
}

const order = (userId: string, applicantName: string, extra: Record<string, unknown> = {}) => ({ paymentStatus: 'paid', userId, applicantName, ...extra });

describe('the candidate’s address: format', () => {
  it('is nome.cognome, then initial.surname, then the surname cut, at most 17 characters', () => {
    expect(candidateLocalPart('Mario Rossi')).toBe('mario.rossi');
    expect(candidateLocalPart('Mario Rossi', 2)).toBe('mario.rossi2');
    expect(candidateLocalPart('Mario Rossi', 13)).toBe('mario.rossi13');
    expect(candidateLocalPart('Alessandro Bernasconi')).toBe('a.bernasconi');
    expect(candidateLocalPart('Alessandro Montefiascone-Bernasconi')).toBe('a.montefiascone-b');
    expect(candidateLocalPart('Alessandro Montefiascone Bernasconi')).toBe('a.bernasconi');
    expect(candidateLocalPart('Alessandro Xyzzyxyzzyxyzzyxyzzy-Roth', 2)).toBe('a.xyzzyxyzzyxyzz2');
    for (const name of ['Alessandro Montefiascone-Bernasconi', 'Maria Grazia De Luca Bianchi', 'Jean-Pierre Müller-Roth']) {
      for (const n of [1, 2, 9, 10, 99]) {
        const local = candidateLocalPart(name, n);
        expect(local.length).toBeLessThanOrEqual(CANDIDATE_LOCAL_PART_MAX);
        expect(isCandidateLocalPart(local)).toBe(true);
      }
    }
  });

  it('folds accents, German letters and apostrophes and keeps particles with the surname', () => {
    expect(candidateLocalPart('François Côté')).toBe('francois.cote');
    expect(candidateLocalPart('Jürg Müller')).toBe('juerg.mueller');
    expect(candidateLocalPart("Luigi D'Angelo")).toBe('luigi.dangelo');
    expect(candidateLocalPart('Maria De Luca')).toBe('maria.deluca');
    expect(candidateLocalPart('Hans van der Berg')).toBe('hans.vanderberg');
    expect(candidateLocalPart('Anne-Li Dupont')).toBe('anne-li.dupont');
    expect(candidateLocalPart('Marie-Claire Dupont')).toBe('m.dupont');
    expect(candidateLocalPart('Maria Grazia Rossi')).toBe('maria.rossi');
  });

  it('gives nothing when the name does not read as a first name and a surname', () => {
    expect(candidateLocalPart('')).toBe('');
    expect(candidateLocalPart('Mario')).toBe('');
    expect(candidateLocalPart('李 小龙')).toBe('');
    expect(candidateLocalPart('1234 5678')).toBe('');
  });

  it('is accepted by aliasLocalPart and by the Email Worker, and nothing that only looks like it', () => {
    for (const local of ['mario.rossi', 'mario.rossi2', 'a.bernasconi', 'anne-li.dupont', 'mario.rossi13']) {
      expect(aliasLocalPart(`${local}@${ALIAS_DOMAIN}`)).toBe(local);
      expect(isAssistedAlias(`${local}@${ALIAS_DOMAIN}`)).toBe(true);
    }
    // Worker and Functions agree on a spread of shapes, old and new.
    const samples = [
      'c-abcdefghjk', 'luigi.prova.k7m2', 'Maria.De.Luca.x9ab', 'luigi.dangelo-mueller.k7m2', 'luigi.prova', 'luigi.prova.k7m1',
      'mario.rossi1', 'mario.rossi0', 'mario.rossi1000', 'mario', 'mario.', '.rossi', 'mario..rossi', 'mario.rossi-', 'mario.rossi.', 'valerie',
      'abcdefghijklm.nopqrstu', 'abcdefghij.klmnopq', 'abcdefghijk.lmnopq', `${'a'.repeat(40)}.k7m2`, 'mario.rossi99',
    ];
    for (const sample of samples) {
      const address = `${sample}@${ALIAS_DOMAIN}`;
      expect(isAssistedAlias(address), address).toBe(aliasLocalPart(address.toLowerCase()) !== '');
    }
    expect(isAssistedAlias(`mario.rossi@frontaliereticino.ch`)).toBe(false);
    expect(isAssistedAlias(`mario.rossi@${ALIAS_DOMAIN}@x`)).toBe(false);
  });
});

describe('ensureOrderAlias with the candidate-identity switch', () => {
  it('switch off: the per-order alias of today, nothing written for the candidate', async () => {
    const store = createMemoryFirestore({ 'assisted_applications/o1': order('u1', 'Mario Rossi') });
    const cf = fakeCf();
    const alias = await ensureOrderAlias({ db: store.db, orderId: 'o1', cf, nowMs: 1, read: async () => '' });
    expect(alias.address).toMatch(/^mario\.rossi\.[a-z2-9]{4}@/);
    expect(await orderIdForAlias(store.db, alias.address)).toBe('o1');
    expect(store.list('assisted_application_identities/')).toEqual([]);
    expect(store.read('assisted_applications/o1')?.candidateAlias?.scope).toBeUndefined();
    const ruleCreatedAt = store.read('assisted_applications/o1')?.candidateAlias?.ruleCreatedAt;
    expect(ruleCreatedAt).toBeGreaterThan(1);
    expect(store.read(`assisted_application_aliases/${aliasLocalPart(alias.address)}`)).toMatchObject({ ruleCreatedAt });
    for (const value of ['off', 'true', 'yes', '']) {
      const other = createMemoryFirestore({ 'assisted_applications/o1': order('u1', 'Mario Rossi') });
      const result = await ensureOrderAlias({ db: other.db, orderId: 'o1', cf: fakeCf(), nowMs: 1, read: async () => value });
      expect(result.address.startsWith('mario.rossi.'), value).toBe(true);
    }
    const spaced = createMemoryFirestore({ 'assisted_applications/o1': order('u1', 'Mario Rossi') });
    expect((await ensureOrderAlias({ db: spaced.db, orderId: 'o1', cf: fakeCf(), nowMs: 1, read: async () => ' ON ' })).address).toBe(`mario.rossi@${ALIAS_DOMAIN}`);
  });

  it('switch on: the candidate’s own address, written on the order with scope candidate', async () => {
    const store = createMemoryFirestore({ 'assisted_applications/o1': order('u1', 'Mario Rossi') });
    const cf = fakeCf();
    const alias = await ensureOrderAlias({ db: store.db, orderId: 'o1', cf, nowMs: 1, read: on });
    expect(alias).toEqual({ address: `mario.rossi@${ALIAS_DOMAIN}`, active: true });
    expect(store.read('assisted_applications/o1')?.candidateAlias).toMatchObject({ address: alias.address, active: true, scope: 'candidate' });
    expect(await aliasTarget(store.db, alias.address)).toEqual({ kind: 'candidate', userId: 'u1', localPart: 'mario.rossi' });
    expect(await orderIdForAlias(store.db, alias.address)).toBeNull();
    expect(store.read('assisted_application_identities/u1')).toMatchObject({ localPart: 'mario.rossi', status: 'active' });
  });

  it('a second order of the same candidate gets the same address and no new rule', async () => {
    const store = createMemoryFirestore({
      'assisted_applications/o1': order('u1', 'Mario Rossi'),
      'assisted_applications/o2': order('u1', 'Mario Rossi'),
    });
    const cf = fakeCf();
    const first = await ensureOrderAlias({ db: store.db, orderId: 'o1', cf, nowMs: 1, read: on });
    const second = await ensureOrderAlias({ db: store.db, orderId: 'o2', cf, nowMs: 2, read: on });
    expect(second).toEqual(first);
    expect(cf.rules.size).toBe(1);
    expect(store.read('assisted_applications/o2')?.candidateAlias).toMatchObject({ address: first.address, active: true, scope: 'candidate' });
    const ruleCreatedAt = store.read('assisted_application_identities/u1')?.ruleCreatedAt;
    expect(ruleCreatedAt).toBeGreaterThan(2);
    expect(store.read('assisted_applications/o1')?.candidateAlias.ruleCreatedAt).toBe(ruleCreatedAt);
    expect(store.read('assisted_applications/o2')?.candidateAlias.ruleCreatedAt).toBe(ruleCreatedAt);
  });

  it('two orders of one candidate started together create one identity and one rule', async () => {
    const store = createMemoryFirestore({
      'assisted_applications/o1': order('u1', 'Mario Rossi'),
      'assisted_applications/o2': order('u1', 'Mario Rossi'),
    });
    const db = serialised(store);
    const cf = fakeCf();
    const [first, second] = await Promise.all([
      ensureOrderAlias({ db, orderId: 'o1', cf, nowMs: 1, read: on }),
      ensureOrderAlias({ db, orderId: 'o2', cf, nowMs: 1, read: on }),
    ]);
    expect(first.address).toBe(second.address);
    expect(cf.rules.size).toBe(1);
    expect(store.list('assisted_application_identities/')).toHaveLength(1);
  });

  it('homonyms at the same moment get mario.rossi, mario.rossi2, mario.rossi3: never the same address', async () => {
    const store = createMemoryFirestore({
      'assisted_applications/o1': order('u1', 'Mario Rossi'),
      'assisted_applications/o2': order('u2', 'Mario Rossi'),
      'assisted_applications/o3': order('u3', 'Mario Rossi'),
    });
    const db = serialised(store);
    const cf = fakeCf();
    const results = await Promise.all(['o1', 'o2', 'o3'].map((orderId) => ensureOrderAlias({ db, orderId, cf, nowMs: 1, read: on })));
    expect(new Set(results.map((item) => item.address)).size).toBe(3);
    expect(results.map((item) => item.address.split('@')[0]).sort()).toEqual(['mario.rossi', 'mario.rossi2', 'mario.rossi3']);
    expect(cf.rules.size).toBe(3);
  });

  it('an order that already has an alias keeps it, whichever kind, even with the switch on', async () => {
    const store = createMemoryFirestore({
      'assisted_applications/o1': order('u1', 'Mario Rossi', { candidateAlias: { address: `mario.rossi.k7m2@${ALIAS_DOMAIN}`, active: true } }),
      'assisted_applications/o2': order('u2', 'Anna Bianchi', { candidateAlias: { address: `anna.bianchi.k7m2@${ALIAS_DOMAIN}`, active: false } }),
    });
    expect(await ensureOrderAlias({ db: store.db, orderId: 'o1', cf: fakeCf(), nowMs: 1, read: on })).toEqual({ address: `mario.rossi.k7m2@${ALIAS_DOMAIN}`, active: true });
    const second = await ensureOrderAlias({ db: store.db, orderId: 'o2', cf: fakeCf(), nowMs: 1, read: on });
    expect(second.address).toBe(`anna.bianchi.k7m2@${ALIAS_DOMAIN}`);
    expect(store.list('assisted_application_identities/')).toEqual([]);
  });

  it('without a readable name, or without a user, the random form of today stays', async () => {
    const store = createMemoryFirestore({
      'assisted_applications/o1': order('u1', ''),
      'assisted_applications/o2': { paymentStatus: 'paid', applicantName: 'Mario Rossi' },
    });
    const none = await ensureOrderAlias({ db: store.db, orderId: 'o1', cf: fakeCf(), nowMs: 1, read: on });
    expect(none.address).toMatch(/^c-[a-z2-9]{10}@/);
    const guest = await ensureOrderAlias({ db: store.db, orderId: 'o2', cf: fakeCf(), nowMs: 1, read: on });
    expect(guest.address).toMatch(/^mario\.rossi\.[a-z2-9]{4}@/);
  });

  it('a refused routing rule leaves the address inactive and the next call completes it, once', async () => {
    const store = createMemoryFirestore({ 'assisted_applications/o1': order('u1', 'Mario Rossi') });
    const cf = fakeCf();
    let fail = true;
    const flaky = { ...cf, async createRule(address: string) { if (fail) throw new Error('cf_403'); return cf.createRule(address); } };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = await ensureOrderAlias({ db: store.db, orderId: 'o1', cf: flaky, nowMs: 1, read: on });
    error.mockRestore();
    expect(first).toEqual({ address: `mario.rossi@${ALIAS_DOMAIN}`, active: false });
    expect(store.read('assisted_applications/o1')?.candidateAlias).toMatchObject({ active: false, scope: 'candidate' });
    fail = false;
    expect(await ensureOrderAlias({ db: store.db, orderId: 'o1', cf: flaky, nowMs: 2, read: async () => '' })).toEqual({ address: `mario.rossi@${ALIAS_DOMAIN}`, active: true });
    expect(cf.rules.size).toBe(1);
  });
});

describe('retention of the candidate’s address', () => {
  async function twoOrders() {
    const store = createMemoryFirestore({
      'assisted_applications/o1': order('u1', 'Mario Rossi'),
      'assisted_applications/o2': order('u1', 'Mario Rossi'),
    });
    const cf = fakeCf();
    const alias = await ensureOrderAlias({ db: store.db, orderId: 'o1', cf, nowMs: 1, read: on });
    await ensureOrderAlias({ db: store.db, orderId: 'o2', cf, nowMs: 1, read: on });
    return { store, cf, alias };
  }

  it('goes only with the last order that holds it, and leaves a row without personal data', async () => {
    const { store, cf, alias } = await twoOrders();
    const o1 = store.read('assisted_applications/o1')!;
    expect(await removeOrderAlias({ db: store.db, order: o1, orderId: 'o1', cf, nowMs: 5 })).toBe(true);
    // o1 is purged, o2 still holds the address: the rule stays.
    await store.db.collection('assisted_applications').doc('o1').set({ retentionPurgedAt: 5, candidateAlias: null }, { merge: true });
    expect(cf.rules.size).toBe(1);
    expect(await aliasTarget(store.db, alias.address)).toMatchObject({ kind: 'candidate' });

    const o2 = store.read('assisted_applications/o2')!;
    expect(await removeOrderAlias({ db: store.db, order: o2, orderId: 'o2', cf, nowMs: 9 })).toBe(true);
    expect(cf.rules.size).toBe(0);
    expect(store.read('assisted_application_identities/u1')).toBeUndefined();
    const row = store.read('assisted_application_aliases/mario.rossi')!;
    expect(row).toEqual({ scope: 'candidate', status: 'taken', candidateHash: candidateHash('u1'), takenAt: 9 });
    expect(JSON.stringify(row)).not.toContain('u1');
    expect(await aliasTarget(store.db, alias.address)).toBeNull();
  });

  it('a taken address never passes to somebody else, and comes back only to the same candidate', async () => {
    const { store, cf } = await twoOrders();
    for (const id of ['o1', 'o2']) {
      await removeOrderAlias({ db: store.db, order: store.read(`assisted_applications/${id}`)!, orderId: id, cf, nowMs: 9 });
      await store.db.collection('assisted_applications').doc(id).set({ retentionPurgedAt: 9, candidateAlias: null }, { merge: true });
    }
    await store.db.collection('assisted_applications').doc('o3').set(order('u2', 'Mario Rossi'));
    const other = await ensureOrderAlias({ db: store.db, orderId: 'o3', cf, nowMs: 20, read: on });
    expect(other.address).toBe(`mario.rossi2@${ALIAS_DOMAIN}`);
    await store.db.collection('assisted_applications').doc('o4').set(order('u1', 'Mario Rossi'));
    const same = await ensureOrderAlias({ db: store.db, orderId: 'o4', cf, nowMs: 21, read: on });
    expect(same.address).toBe(`mario.rossi@${ALIAS_DOMAIN}`);
    expect(await aliasTarget(store.db, same.address)).toMatchObject({ kind: 'candidate', userId: 'u1' });
  });

  it('a per-order alias goes as before', async () => {
    const store = createMemoryFirestore({ 'assisted_applications/o1': order('u1', 'Mario Rossi') });
    const cf = fakeCf();
    const alias = await ensureOrderAlias({ db: store.db, orderId: 'o1', cf, nowMs: 1, read: async () => '' });
    expect(await removeOrderAlias({ db: store.db, order: store.read('assisted_applications/o1')!, orderId: 'o1', cf })).toBe(true);
    expect(cf.rules.size).toBe(0);
    expect(await aliasTarget(store.db, alias.address)).toBeNull();
  });
});
