import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { hostKey, portalAccountStore } = await import('../scripts/assisted-application/lib/portal/account.mjs');
const { accountAfterRejectedPassword, reserveOrBusyHandoff } = await import('../scripts/assisted-application/lib/portal/accountDeposit.mjs');
const { scopeHistoryFindingToJob } = await import('../scripts/assisted-application/lib/portal/accountHistoryScope.mjs');
const { PORTAL_DEPOSIT_LEASE_TTL_MS, candidateDepositRef, portalAccountsFor, portalAccountsScopeFor, deleteCandidateDeposit } = await import('../functions/src/assistedApplicationPortalDeposit.js');
const { candidateOrderFacts } = await import('../functions/src/assistedApplicationUnmatchedInbox.js');
const { resolveInboundOrder } = await import('../functions/src/assistedApplicationInboundMatch.js');
const { claimedByPortalAccount } = await import('../functions/src/assistedApplicationInbound.js');
const { removeOrderAlias, candidateHash } = await import('../functions/src/assistedApplicationAlias.js');
const { portalStopContract } = await import('../functions/src/lib/portalStopCodes.js');

const KEY = Buffer.from(randomBytes(32).toString('base64'), 'base64');
const HOST = 'jobs.portal-uno.example';
const ADDRESS = 'mario.rossi@candidature.frontaliereticino.ch';
const ON = { ASSISTED_APPLICATION_CANDIDATE_IDENTITY: 'on' };
const DEPOSIT = 'assisted_application_identities/u1/automation/accounts';

const order = (userId: string, extra: Record<string, unknown> = {}) => ({
  paymentStatus: 'paid', userId, candidateAlias: { address: ADDRESS, active: true, scope: 'candidate' }, ...extra,
});

function seeded(extra: Record<string, any> = {}) {
  return createMemoryFirestore({
    'assisted_applications/o1': order('u1', { companyName: 'Alfa Holding', jobTitle: 'Contabile' }),
    'assisted_applications/o2': order('u1', { companyName: 'Beta Group', jobTitle: 'Magazziniere' }),
    'assisted_applications/o3': order('u2', { candidateAlias: { address: 'anna.verdi@candidature.frontaliereticino.ch', active: true, scope: 'candidate' } }),
    ...extra,
  });
}

function storeFor(store: ReturnType<typeof createMemoryFirestore>, orderId: string, env: Record<string, string> = ON, nowMs = () => 1000) {
  return portalAccountStore({ db: store.db, orderId, key: KEY, nowMs, env } as any) as any;
}

describe('one portal account per candidate and portal', () => {
  it('two orders of the same candidate on the same portal use one account', async () => {
    const store = seeded();
    await storeFor(store, 'o1').save(HOST, { email: ADDRESS, password: 'Invented-Pass-1Aa7!' });
    const second = await storeFor(store, 'o2').load(HOST);
    expect(second).toMatchObject({ email: ADDRESS, password: 'Invented-Pass-1Aa7!', status: 'pending' });
    expect(store.read('assisted_applications/o1')?.portalAccountsScope).toBe('candidate');
    expect(store.read('assisted_applications/o2')?.portalAccountsScope).toBe('candidate');
    // Nothing on the orders' own documents; the envelope, not the password, is in the deposit.
    expect(store.read('assisted_applications/o1/automation/accounts')).toBeUndefined();
    expect(JSON.stringify(store.read(DEPOSIT))).not.toContain('Invented-Pass-1Aa7!');
    expect(Object.keys(store.read(DEPOSIT) || {})).toEqual([hostKey(HOST)]);
  });

  it('two candidates never share an account', async () => {
    const store = seeded();
    await storeFor(store, 'o1').save(HOST, { email: ADDRESS, password: 'Invented-Pass-1Aa7!' });
    expect(await storeFor(store, 'o3').load(HOST)).toBeNull();
    await storeFor(store, 'o3').save(HOST, { email: 'anna.verdi@candidature.frontaliereticino.ch', password: 'Invented-Pass-2Bb7!' });
    expect(store.read('assisted_application_identities/u2/automation/accounts')).toBeTruthy();
    expect((await storeFor(store, 'o1').load(HOST))?.password).toBe('Invented-Pass-1Aa7!');
  });

  it('with the switch off everything stays on the order, with no extra write', async () => {
    const store = seeded();
    const accounts = storeFor(store, 'o1', {});
    await accounts.save(HOST, { email: ADDRESS, password: 'Invented-Pass-1Aa7!' });
    expect(store.read('assisted_applications/o1/automation/accounts')?.[hostKey(HOST)]).toMatchObject({ host: HOST, status: 'pending' });
    expect(store.read(DEPOSIT)).toBeUndefined();
    expect(store.read('assisted_applications/o1')?.portalAccountsScope).toBeUndefined();
    expect(await storeFor(store, 'o2', {}).load(HOST)).toBeNull();
    expect(await accounts.sharedAcrossOrders()).toBe(false);
    expect(await accounts.reserve(HOST)).toMatchObject({ status: 'reserved' });
    expect(await accounts.rejectPassword(HOST)).toBe(false);
  });

  it('an order that already holds an account keeps it, and one already marked keeps its deposit when the switch goes off', async () => {
    const store = seeded();
    await storeFor(store, 'o2', {}).save(HOST, { email: ADDRESS, password: 'Invented-Pass-3Cc7!' });
    expect((await storeFor(store, 'o2', ON).load(HOST))?.password).toBe('Invented-Pass-3Cc7!');
    expect(store.read(DEPOSIT)).toBeUndefined();
    expect(portalAccountsScopeFor({ order: order('u1'), ownAccounts: {}, flagOn: true })).toBe('candidate');
    expect(portalAccountsScopeFor({ order: order('u1'), ownAccounts: {}, flagOn: false })).toBe('order');
    expect(portalAccountsScopeFor({ order: order('u1', { candidateAlias: { address: 'c-abcdefghjk@x' } }), ownAccounts: {}, flagOn: true })).toBe('order');

    await storeFor(store, 'o1', ON).save(HOST, { email: ADDRESS, password: 'Invented-Pass-4Dd7!' });
    expect((await storeFor(store, 'o1', {}).load(HOST))?.password).toBe('Invented-Pass-4Dd7!');
  });
});

describe('one order at a time', () => {
  it('a contested lease is busy for the second order, renewed for the first, free after expiry or release', async () => {
    const store = seeded();
    let now = 1000;
    const one = storeFor(store, 'o1', ON, () => now);
    const two = storeFor(store, 'o2', ON, () => now);
    expect(await one.reserve(HOST)).toMatchObject({ status: 'reserved' });
    const busy = await two.reserve(HOST);
    expect(busy).toMatchObject({ status: 'busy', owner: 'o1' });
    expect(busy.retryAt).toBeGreaterThan(now);
    now += 10 * 60 * 1000;
    expect(await one.reserve(HOST)).toMatchObject({ status: 'reserved' });
    expect(await two.reserve(HOST)).toMatchObject({ status: 'busy' });
    // Another portal is another lease.
    expect(await two.reserve('jobs.portal-due.example')).toMatchObject({ status: 'reserved' });
    await one.release();
    expect(await two.reserve(HOST)).toMatchObject({ status: 'reserved' });
    // A dead run's lease expires by itself.
    now += 100 * 60 * 1000;
    expect(await one.reserve(HOST)).toMatchObject({ status: 'reserved' });
  });

  it('a lease document carries a TTL field and the index file declares it', async () => {
    const store = seeded();
    await storeFor(store, 'o1', ON, () => 5000).reserve(HOST);
    const lease = store.read(`assisted_application_identities/u1/portal_account_leases/${hostKey(HOST)}`)!;
    expect(lease.expires_at).toBeInstanceOf(Date);
    expect(lease.expires_at.getTime()).toBeGreaterThan(lease.expiresAt);
    const indexes = JSON.parse(readFileSync(new URL('../firestore.indexes.json', import.meta.url), 'utf8'));
    expect(indexes.fieldOverrides.find((o: any) => o.collectionGroup === 'portal_account_leases' && o.fieldPath === 'expires_at')).toMatchObject({ ttl: true, indexes: [] });
  });

  it('the owner e-mail names a busy account, with or without a scheduled retry', async () => {
    const { describeTakeover } = await import('../functions/src/assistedApplicationAutomationEmails.js');
    for (const portalAutoRetryAt of [Date.now() + 600_000, 0]) {
      const text = describeTakeover({ reason: 'portal:account_busy', stage: 'submit', attempts: 1, portalAutoRetryAt });
      expect(text.reason).toContain('stesso candidato');
      expect(text.hint).not.toContain('Dalla coda completa tu');
    }
  });

  it('a lease covers a whole run: the longest run plus five minutes', async () => {
    const { PORTAL_RUN_MAX_RUNTIME_MS } = await import('../scripts/assisted-application/lib/portal/portal.mjs');
    expect(PORTAL_DEPOSIT_LEASE_TTL_MS).toBe(PORTAL_RUN_MAX_RUNTIME_MS + 5 * 60 * 1000);
    const store = seeded();
    let now = 1000;
    await storeFor(store, 'o1', ON, () => now).reserve(HOST);
    // At the very end of a longest run another order still finds it taken.
    now += PORTAL_RUN_MAX_RUNTIME_MS;
    expect(await storeFor(store, 'o2', ON, () => now).reserve(HOST)).toMatchObject({ status: 'busy' });
    now += 5 * 60 * 1000;
    expect(await storeFor(store, 'o2', ON, () => now).reserve(HOST)).toMatchObject({ status: 'reserved' });
  });

  it('a busy account is a handoff that comes back later, on the short transport ladder', async () => {
    const store = seeded();
    await storeFor(store, 'o1').reserve(HOST);
    expect(await reserveOrBusyHandoff(storeFor(store, 'o2'), HOST)).toMatchObject({ handoff: 'account_busy' });
    expect(await reserveOrBusyHandoff(storeFor(store, 'o1'), HOST)).toBeNull();
    expect(await reserveOrBusyHandoff(null, HOST)).toBeNull();
    expect(portalStopContract('portal:account_busy')).toMatchObject({ known: true, retryLane: 'transport', automaticRetry: true });
  });
});

describe('a refused password', () => {
  async function verifiedAccount() {
    const store = seeded();
    const one = storeFor(store, 'o1');
    await one.save(HOST, { email: ADDRESS, password: 'Invented-Pass-5Ee7!' });
    await one.mark(HOST, { status: 'created', verifiedAt: 1500 });
    return { store, one };
  }

  it('pauses the account, never types that password again and leaves the recovery its limits', async () => {
    const { store, one } = await verifiedAccount();
    const paused = await accountAfterRejectedPassword(one, HOST);
    expect(paused).toMatchObject({ password: null, status: 'exists_unknown_password' });
    const entry = store.read(DEPOSIT)![hostKey(HOST)];
    expect(entry).toMatchObject({ passwordEnc: null, pausedReason: 'password_rejected', pausedBy: 'o1' });
    expect(JSON.stringify(entry)).not.toContain('Invented-Pass-5Ee7!');
    // The other order finds it paused too.
    expect(await storeFor(store, 'o2').load(HOST)).toMatchObject({ password: null, status: 'exists_unknown_password' });
    // The existing recovery, with its own limits.
    expect(await one.beginRecovery(HOST, { email: ADDRESS, password: 'Invented-Pass-6Ff7!' })).toMatchObject({ status: 'started' });
    expect(await one.beginRecovery(HOST, { email: ADDRESS, password: 'Invented-Pass-7Gg7!' })).toMatchObject({ status: 'in_progress' });
    // A failed recovery restores the previous state: the refused password is still never offered.
    await one.abortRecovery(HOST, { requestSubmitted: true, reason: 'reset_rejected' });
    expect((await storeFor(store, 'o2').load(HOST))?.password).toBeNull();
  });

  it('an order with its own account is unaffected', async () => {
    const store = seeded();
    const accounts = storeFor(store, 'o2', {});
    await accounts.save(HOST, { email: ADDRESS, password: 'Invented-Pass-9Ii7!' });
    expect(await accountAfterRejectedPassword(accounts, HOST)).toBeNull();
    expect((await accounts.load(HOST))?.password).toBe('Invented-Pass-9Ii7!');
  });
});

describe('a code or a reset reaches the order that asked', () => {
  it('routes by the order that has the operation in progress', async () => {
    const store = seeded();
    const one = storeFor(store, 'o1');
    await one.reserve(HOST);
    await one.save(HOST, { email: ADDRESS, password: 'Invented-Pass-1Aa7!' });
    // A second order takes over the account: the operation in progress is now its.
    await one.release();
    const two = storeFor(store, 'o2');
    expect(await two.reserve(HOST)).toMatchObject({ status: 'reserved' });
    expect(store.read(DEPOSIT)![hostKey(HOST)]).toMatchObject({ operationOrderId: 'o2' });

    const facts = await candidateOrderFacts({ db: store.db, userId: 'u1', address: ADDRESS });
    expect(facts.find((fact: any) => fact.id === 'o2')?.waiting).toEqual([{ host: HOST, since: 1000 }]);
    expect(facts.find((fact: any) => fact.id === 'o1')?.waiting).toEqual([]);
    const routed = resolveInboundOrder({ message: { from: `no-reply@${HOST}`, subject: 'Your code', text: 'Code 123456', operation: true }, orders: facts });
    expect(routed).toMatchObject({ orderId: 'o2', via: 'operation' });
  });

  it('inbound mail claims the verification only for the order that has it in progress', async () => {
    const store = seeded();
    const one = storeFor(store, 'o1');
    await one.reserve(HOST);
    await one.save(HOST, { email: ADDRESS, password: 'Invented-Pass-1Aa7!' });
    const link = `https://${HOST}/verify/abc`;
    const text = `Verify your account: ${link}`;
    const classification = { category: 'verification', verificationUrl: link };
    const context = { authenticated: true, verificationAsked: true, linkAsked: true, text, receivedAt: 5000 };
    const sender = `no-reply@${HOST}`;
    expect(await claimedByPortalAccount(store.db.collection('assisted_applications').doc('o1'), classification, sender, context)).toBe(true);
    expect(await claimedByPortalAccount(store.db.collection('assisted_applications').doc('o2'), classification, sender, context)).toBe(false);
    // The panel and the reconciliation read the whole account (o2 is marked once it has used a portal account).
    await storeFor(store, 'o2').load(HOST);
    expect(Object.keys(await portalAccountsFor({ db: store.db, orderId: 'o2', view: 'all' }))).toEqual([hostKey(HOST)]);
    expect(await portalAccountsFor({ db: store.db, orderId: 'o2', view: 'operation' })).toEqual({});
  });
});

describe('the deposit goes with the identity', () => {
  const identity = () => seeded({
    'assisted_application_identities/u1': { localPart: 'mario.rossi', status: 'active' },
    'assisted_application_aliases/mario.rossi': { scope: 'candidate', userId: 'u1', ruleId: 'r1' },
  });

  it('is deleted with the candidate’s address, leases included', async () => {
    const store = identity();
    await storeFor(store, 'o1').save(HOST, { email: ADDRESS, password: 'Invented-Pass-1Aa7!' });
    await storeFor(store, 'o1').reserve(HOST);
    expect(store.list('assisted_application_identities/u1/')).toHaveLength(2);
    await store.db.collection('assisted_applications').doc('o2').set({ retentionPurgedAt: 5 }, { merge: true });
    const cf = { deleteRule: vi.fn(async () => {}) };
    expect(await removeOrderAlias({ db: store.db, order: store.read('assisted_applications/o1')!, orderId: 'o1', cf, nowMs: 9 })).toBe(true);
    expect(store.list('assisted_application_identities/u1/')).toEqual([]);
    expect(store.read('assisted_application_aliases/mario.rossi')).toMatchObject({ status: 'taken', candidateHash: candidateHash('u1') });
  });

  it('is kept while another order still holds the address', async () => {
    const store = identity();
    await storeFor(store, 'o1').save(HOST, { email: ADDRESS, password: 'Invented-Pass-1Aa7!' });
    await removeOrderAlias({ db: store.db, order: store.read('assisted_applications/o1')!, orderId: 'o1', cf: { deleteRule: async () => {} }, nowMs: 9 });
    expect(store.read(DEPOSIT)).toBeTruthy();
    await deleteCandidateDeposit({ db: store.db, userId: 'u1' });
    expect((await candidateDepositRef(store.db, 'u1').get()).exists).toBe(false);
  });
});

describe('«already applied» only for the same posting', () => {
  const uncertain = { status: 'uncertain_application_history', matchedBy: 'application_list' };
  const freed = { status: 'no_application_found', matchedBy: 'other_postings_only' };
  const scope = (text: string, job: any, extra: Record<string, unknown> = {}) => scopeHistoryFindingToJob(uncertain, { listPage: true, text, job, ...extra });
  const nurse = {
    title: 'Infermiere/a diplomato/a 80-100% (m/f)',
    titleByLocale: { de: 'Dipl. Pflegefachfrau/-mann HF 80-100% (m/w/d)', fr: 'Infirmier/ière diplômé/e 80-100% (h/f)' },
  };

  it('a row that only writes the title differently still names this posting (it, de, fr)', () => {
    expect(scope('Le mie candidature\nInfermiere diplomato — inviata', nurse)).toBe(uncertain);
    expect(scope('Le mie candidature\nInfermiera diplomata 100% — inviata', { title: nurse.title })).toBe(uncertain);
    expect(scope('Meine Bewerbungen\nDipl. Pflegefachmann HF — übermittelt', { title: nurse.titleByLocale.de })).toBe(uncertain);
    expect(scope('Mes candidatures\nInfirmière diplômée — envoyée', { title: nurse.titleByLocale.fr })).toBe(uncertain);
    // The portal lists it in another language than the order's main one: the draft knows that title too.
    expect(scope('Meine Bewerbungen\nPflegefachmann HF Dipl. — übermittelt', nurse)).toBe(uncertain);
    expect(scope('Le mie candidature\nRichiesta REQ-4471', { ...nurse, requisitionId: 'REQ-4471' })).toBe(uncertain);
  });

  it('a list with really different postings frees the order', () => {
    const text = 'Le mie candidature\nMagazziniere con patente — inviata\nAutista C1 — inviata';
    expect(scope(text, nurse)).toEqual(freed);
    expect(scopeHistoryFindingToJob({ status: 'already_applied', matchedBy: 'portal_confirmation' }, { listPage: true, text, job: nurse })).toEqual(freed);
    // One shared word is not half of the title.
    expect(scope('Le mie candidature\nInfermiere di sala operatoria', { title: 'Infermiere diplomato pronto soccorso' })).toEqual(freed);
  });

  it('a list is complete only on proof: a page command among the controls keeps the finding', () => {
    const rn = { title: 'Registered Nurse' };
    // The exact case of the review.
    expect(scope('Other role', rn, { controls: ['Next'] })).toBe(uncertain);
    const text = 'Le mie candidature\nMagazziniere con patente — inviata';
    for (const control of ['Avanti', 'Pagina successiva', 'Weiter', 'Nächste Seite', 'Suivant', 'Page suivante', 'Mehr anzeigen', 'Carica altro', 'Voir plus', 'Show all', 'More', 'Altro']) {
      expect(scope(text, nurse, { controls: [control] }), control).toBe(uncertain);
    }
    for (const arrow of ['›', '»', '>', '→', ' › ']) expect(scope(text, nurse, { controls: [arrow] }), arrow).toBe(uncertain);
    // Numbered pages, whatever their aria-label.
    expect(scope(text, nurse, { controls: ['1', '2', '3'] })).toBe(uncertain);
    expect(scope(text, nurse, { controls: ['2'] })).toBe(uncertain);
    expect(scope(text, nurse, { controls: ['Vai alla pagina successiva'] })).toBe(uncertain);
  });

  it('a count above the rows seen keeps the finding; a complete list with no command still frees the order', () => {
    const rows = 'Le mie candidature\nMagazziniere con patente — inviata\nAutista C1 — inviata';
    expect(scope(`${rows}\n1–2 di 23`, nurse)).toBe(uncertain);
    expect(scope(`${rows}\n10 von 23`, nurse)).toBe(uncertain);
    expect(scope(`${rows}\n23 applications`, nurse)).toBe(uncertain);
    expect(scope(`${rows}\n23 candidatures`, nurse)).toBe(uncertain);
    expect(scope(`${rows}\nTotale: 23`, nurse)).toBe(uncertain);
    // No recognised row at all: nothing proves the list was read.
    expect(scope('Le mie candidature', nurse)).toBe(uncertain);
    expect(scope('', nurse)).toBe(uncertain);
    // Complete, with controls that are not page commands.
    expect(scope(rows, nurse, { controls: ['Esci', 'Profilo', 'Aiuto'] })).toEqual(freed);
    expect(scope(`${rows}\n2 candidature`, nurse, { controls: [] })).toEqual(freed);
  });

  it('keeps the finding on any doubt', () => {
    const text = 'Le mie candidature\nMagazziniere — inviata';
    // A title of one significant word cannot be told from another.
    expect(scope(text, { title: 'Cuoco/a (m/f) 100%' })).toBe(uncertain);
    expect(scope(text, { title: 'Cuoco/a', titleByLocale: { de: 'Koch/Köchin' } })).toBe(uncertain);
    // A paginated list is not shown whole.
    expect(scope(`${text}\nMostra altro`, nurse)).toBe(uncertain);
    expect(scope(`${text}\n1-10 of 34`, nurse)).toBe(uncertain);
    expect(scope(text, nurse, { controls: ['Show more'] })).toBe(uncertain);
    // Not a list, no job, no title, a text cut short.
    expect(scopeHistoryFindingToJob(uncertain, { listPage: false, text, job: nurse })).toBe(uncertain);
    expect(scope(text, null)).toBe(uncertain);
    expect(scope(text, { title: '' })).toBe(uncertain);
    expect(scope(text.padEnd(60_000, ' x'), nurse)).toBe(uncertain);
    expect(scopeHistoryFindingToJob({ status: 'no_application_found' }, { listPage: true, text, job: nurse })).toEqual({ status: 'no_application_found' });
    expect(scopeHistoryFindingToJob(null, { listPage: true, text, job: nurse })).toBeNull();
  });
});
