import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { hostKey, portalAccountStore } = await import('../scripts/assisted-application/lib/portal/account.mjs');
const { accountAfterRejectedPassword, reserveOrBusyHandoff } = await import('../scripts/assisted-application/lib/portal/accountDeposit.mjs');
const { scopeHistoryFindingToJob } = await import('../scripts/assisted-application/lib/portal/accountHistoryScope.mjs');
const { candidateDepositRef, portalAccountsFor, portalAccountsScopeFor, deleteCandidateDeposit } = await import('../functions/src/assistedApplicationPortalDeposit.js');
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
    now += 60 * 60 * 1000;
    expect(await one.reserve(HOST)).toMatchObject({ status: 'reserved' });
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
  const job = { title: 'Contabile senior', titleByLocale: { de: 'Buchhalter/in' }, requisitionId: 'REQ-4471' };
  const listPage = { listPage: true, job };
  const uncertain = { status: 'uncertain_application_history', matchedBy: 'application_list' };

  it('a list that names other postings only is no sign of this one', () => {
    const text = 'Le mie candidature\nMagazziniere — inviata\nAutista C1 — inviata';
    expect(scopeHistoryFindingToJob(uncertain, { ...listPage, text })).toEqual({ status: 'no_application_found', matchedBy: 'other_postings_only' });
    expect(scopeHistoryFindingToJob({ status: 'already_applied', matchedBy: 'portal_confirmation' }, { ...listPage, text: `${text}\nYou have already applied` }))
      .toEqual({ status: 'no_application_found', matchedBy: 'other_postings_only' });
  });

  it('a list that names this posting (title or reference) stays as the portal said', () => {
    expect(scopeHistoryFindingToJob(uncertain, { ...listPage, text: 'Le mie candidature\nContabile senior — inviata' })).toBe(uncertain);
    expect(scopeHistoryFindingToJob(uncertain, { ...listPage, text: 'Meine Bewerbungen\nBuchhalter/in — übermittelt' })).toBe(uncertain);
    expect(scopeHistoryFindingToJob(uncertain, { ...listPage, text: 'Le mie candidature\nRichiesta REQ-4471' })).toBe(uncertain);
  });

  it('keeps the finding on any doubt: not a list, no job, no title, or a text cut short', () => {
    const text = 'Le mie candidature\nMagazziniere — inviata';
    expect(scopeHistoryFindingToJob(uncertain, { listPage: false, text, job })).toBe(uncertain);
    expect(scopeHistoryFindingToJob(uncertain, { listPage: true, text, job: null })).toBe(uncertain);
    expect(scopeHistoryFindingToJob(uncertain, { listPage: true, text, job: { title: '' } })).toBe(uncertain);
    expect(scopeHistoryFindingToJob(uncertain, { listPage: true, text: text.padEnd(60_000, ' x'), job })).toBe(uncertain);
    expect(scopeHistoryFindingToJob({ status: 'no_application_found' }, { ...listPage, text })).toEqual({ status: 'no_application_found' });
    expect(scopeHistoryFindingToJob(null, { ...listPage, text })).toBeNull();
  });
});
