import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { ensureOrderAlias, ALIAS_DOMAIN } = await import('../functions/src/assistedApplicationAlias.js');
const { handleAssistedApplicationInbound, processAssistedApplicationInbound, forwardUnmatchedInbound } = await import('../functions/src/assistedApplicationInbound.js');
const { assignUnmatchedMessage, unmatchedForAdmin, purgeExpiredUnmatched, UNMATCHED_COLLECTION } = await import('../functions/src/assistedApplicationUnmatchedInbox.js');
const { recordOutboundMail } = await import('../functions/src/assistedApplicationOutboundMail.js');
const { removeOrderAlias } = await import('../functions/src/assistedApplicationAlias.js');
const { loadAutomationForAdmin } = await import('../functions/src/assistedApplicationAutomationAdmin.js');

const RUN_KEY = Buffer.alloc(32, 3).toString('base64');
const SECRET = 'worker-secret';
const on = async () => 'on';
const ADDRESS = `mario.rossi@${ALIAS_DOMAIN}`;

function fakeCf() {
  const rules = new Map<string, string>();
  return {
    rules,
    async createRule(address: string) { const id = `rule-${rules.size + 1}`; rules.set(id, address); return id; },
    async deleteRule(id: string) { rules.delete(id); },
  };
}

function fakeBucket() {
  const files = new Map<string, string>();
  return {
    files,
    file: (key: string) => ({
      async save(content: string) { files.set(key, String(content)); },
      async download() { return [Buffer.from(files.get(key) || '')]; },
      async delete() { files.delete(key); },
    }),
  };
}

function mail({ from = 'Anna Muster <hr@unknown-sender.example>', subject = 'Ihre Bewerbung', text = 'Guten Tag, wir melden uns bald.', headers = [] as string[], messageId = '' } = {}) {
  return Buffer.from([
    `From: ${from}`,
    'Authentication-Results: mx.cloudflare.net; dkim=pass header.d=unknown-sender.example',
    `Subject: ${subject}`,
    ...(messageId ? [`Message-ID: ${messageId}`] : []),
    ...headers,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text, 'utf8').toString('base64'),
    '',
  ].join('\r\n'), 'latin1');
}

const request = (raw: Buffer, to: string) => ({
  method: 'POST',
  rawBody: raw,
  get: (name: string) => ({ 'x-stop-secret': SECRET, 'x-envelope-to': to } as Record<string, string>)[name],
});

const orderDoc = (over: Record<string, unknown>) => ({
  paymentStatus: 'paid', userId: 'u1', applicantName: 'Mario Rossi', applicantEmail: 'mario@example.com', locale: 'de', createdAt: 1, ...over,
});

async function setup(orders: Record<string, Record<string, unknown>>) {
  const store = createMemoryFirestore(Object.fromEntries(Object.entries(orders).map(([id, data]) => [`assisted_applications/${id}`, orderDoc(data)])));
  const cf = fakeCf();
  for (const id of Object.keys(orders)) await ensureOrderAlias({ db: store.db, orderId: id, cf, nowMs: 1, read: on });
  return { store, cf, bucket: fakeBucket() };
}

const TWO = {
  oA: { companyName: 'Muster Pflege AG', jobTitle: 'Pflegefachfrau', jobUrl: 'https://careers.muster-pflege.example/job/1', createdAt: 1 },
  oB: { companyName: 'Beispiel Logistik SA', jobTitle: 'Magazziniere', jobUrl: 'https://jobs.beispiel-logistik.example/9', createdAt: 2 },
};

const deliver = (ctx: any, raw: Buffer, extra: Record<string, unknown> = {}) => handleAssistedApplicationInbound(
  request(raw, ADDRESS), { db: ctx.store.db, bucket: ctx.bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 1000, ...extra },
);

const classify = async () => ({
  category: 'other', summaryIt: 'Messaggio', summaryCandidate: 'Messaggio', interviewWhen: '', requestedDocuments: [], verificationCode: '', verificationUrl: '', needsReply: false,
});

describe('mail on the candidate’s own address', () => {
  it('goes to the order the message names: stored under it, with the road that found it', async () => {
    const ctx = await setup(TWO);
    const accepted = await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>' }));
    expect(accepted).toMatchObject({ status: 200, body: { ok: true, matched: true } });
    expect(accepted.body.unmatched).toBeUndefined();
    const [path] = ctx.store.list('assisted_applications/oA/inbox/');
    expect(ctx.store.read(path)).toMatchObject({ status: 'received', matchedBy: 'domain' });
    expect(ctx.store.list('assisted_applications/oB/inbox/')).toEqual([]);
    expect(ctx.store.list(`${UNMATCHED_COLLECTION}/`)).toEqual([]);
  });

  it('a reply to a message we sent for the order goes to that order', async () => {
    const ctx = await setup(TWO);
    await recordOutboundMail(ctx.store.db, 'oB', { messageIds: ['<provider-1@mail.example>', '<aa-oB-5@candidature.frontaliereticino.ch>'], to: 'hr@beispiel-logistik.example', subject: 'Candidatura', at: 5 });
    const accepted = await deliver(ctx, mail({ headers: ['In-Reply-To: <provider-1@mail.example>'] }));
    expect(accepted.body.matched).toBe(true);
    expect(ctx.store.list('assisted_applications/oB/inbox/')).toHaveLength(1);
    expect(ctx.store.read(ctx.store.list('assisted_applications/oB/inbox/')[0])).toMatchObject({ matchedBy: 'thread' });
  });

  it('a reply to a message whose id the provider replaced is found through the provider log', async () => {
    const ctx = await setup(TWO);
    await recordOutboundMail(ctx.store.db, 'oA', { messageIds: [], to: 'jobs@muster-pflege.example', subject: 'Bewerbung als Pflegefachfrau', at: 5 });
    const readOutbound = vi.fn(async () => Buffer.from(['To: jobs@muster-pflege.example', 'Subject: Bewerbung als Pflegefachfrau', 'Message-ID: <prov-9@mail.example>', '', 'x'].join('\r\n')));
    const accepted = await deliver(ctx, mail({ headers: ['In-Reply-To: <prov-9@mail.example>'] }), { readOutbound });
    expect(accepted.body.unmatched).toBeUndefined();
    expect(ctx.store.list('assisted_applications/oA/inbox/')).toHaveLength(1);
    expect(readOutbound).toHaveBeenCalledWith('prov-9@mail.example');
  });

  it('a code goes to the order with the operation waiting on that portal', async () => {
    const ctx = await setup(TWO);
    ctx.store.docs.set('assisted_applications/oB/automation/accounts', {
      'portal-two': { host: 'jobs.portal-two.example', passwordEnc: { v: 1 }, verifiedAt: null, createdAt: 50 },
    });
    const accepted = await deliver(ctx, mail({ from: 'no-reply@jobs.portal-two.example', subject: 'Verifizierungscode', text: 'Ihr Bestätigungscode lautet 482913' }));
    expect(accepted.body.unmatched).toBeUndefined();
    expect(ctx.store.list('assisted_applications/oB/inbox/')).toHaveLength(1);
    expect(ctx.store.read(ctx.store.list('assisted_applications/oB/inbox/')[0])).toMatchObject({ matchedBy: 'operation' });
  });

  it('with two orders at the same employer: queued, forwarded to the candidate, nothing changes on any order', async () => {
    const ctx = await setup({
      oA: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Pflegefachfrau' },
      oB: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Nachtwache', createdAt: 2 },
    });
    const raw = mail({ from: 'Anna <hr@muster-pflege.example>', subject: 'Rueckfrage', text: 'Bitte schicken Sie uns Ihr Zeugnis.', messageId: '<m1@muster-pflege.example>' });
    const accepted = await deliver(ctx, raw);
    expect(accepted).toMatchObject({ status: 200, body: { ok: true, matched: true, unmatched: true } });
    const [queuedPath] = ctx.store.list(`${UNMATCHED_COLLECTION}/`);
    const queued = ctx.store.read(queuedPath)!;
    expect(queued).toMatchObject({ userId: 'u1', status: 'pending', address: ADDRESS, hostOrderId: 'oB', reason: 'ambiguous', subject: 'Rueckfrage' });
    expect(queued.candidateOrders).toBeUndefined(); // the panel reads the candidate's orders itself
    expect(queued.suggestedOrderIds).toEqual([]);
    expect(ctx.bucket.files.has(queued.rawKey)).toBe(true);
    for (const id of ['oA', 'oB']) {
      expect(ctx.store.list(`assisted_applications/${id}/inbox/`)).toEqual([]);
      expect(ctx.store.read(`assisted_applications/${id}`)?.employerReplies).toBeUndefined();
    }

    // the candidate gets it at once, as it is, with the sender as Reply-To
    const sendCascade = vi.fn(async (emails: any[], options: any) => {
      await options.beforeProviderAttempt?.(emails[0], 'maileroo');
      await options.onSent?.(emails[0], { provider: 'maileroo' });
      return { sent: [{ provider: 'maileroo' }], failed: [] };
    });
    const messageId = queuedPath.split('/').pop()!;
    const result = await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade, nowMs: 2000 });
    expect(result.forwarded).toBe('sent');
    const payload = sendCascade.mock.calls[0][0][0].payload;
    expect(payload.to).toEqual(['mario@example.com']);
    expect(payload.replyTo).toBe('hr@muster-pflege.example');
    expect(payload.text).toContain('Bitte schicken Sie uns Ihr Zeugnis.');
    expect(payload.subject).toContain('Rueckfrage');
    // asked again (trigger retry, sweep): never a second send
    expect((await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade, nowMs: 3000 })).skipped).toBe(true);
    expect(sendCascade).toHaveBeenCalledTimes(1);
    // the same message again from the Worker: the same single queue entry
    await deliver(ctx, raw);
    expect(ctx.store.list(`${UNMATCHED_COLLECTION}/`)).toHaveLength(1);
  });

  it('shows in the panel of each possible order with its possible orders, and is assigned without a second forward', async () => {
    const ctx = await setup({
      oA: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Pflegefachfrau' },
      oB: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Nachtwache', createdAt: 2 },
    });
    await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>', subject: 'Rueckfrage' }));
    const [queuedPath] = ctx.store.list(`${UNMATCHED_COLLECTION}/`);
    const messageId = queuedPath.split('/').pop()!;
    const sendCascade = vi.fn(async (emails: any[], options: any) => {
      await options.beforeProviderAttempt?.(emails[0], 'maileroo');
      await options.onSent?.(emails[0], { provider: 'maileroo' });
      return { sent: [{ provider: 'maileroo' }], failed: [] };
    });
    await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade, nowMs: 2000 });

    const view = await unmatchedForAdmin(ctx.store.db, 'u1', ADDRESS);
    expect(view).toHaveLength(1);
    expect(view[0]).toMatchObject({ messageId, subject: 'Rueckfrage', forwarded: 'sent' });
    expect(view[0].orders.map((item) => item.jobTitle).sort()).toEqual(['Nachtwache', 'Pflegefachfrau']);
    const panel = await loadAutomationForAdmin(ctx.store.db, 'oA');
    expect(panel?.unmatchedInbox).toHaveLength(1);

    expect(await assignUnmatchedMessage({ db: ctx.store.db, bucket: ctx.bucket, messageId, orderId: 'oZ', nowMs: 3000 })).toMatchObject({ ok: false, error: 'order_not_possible' });
    ctx.store.docs.set('assisted_applications/oX', orderDoc({ userId: 'u2', companyName: 'Altro', jobTitle: 'X' }));
    expect(await assignUnmatchedMessage({ db: ctx.store.db, bucket: ctx.bucket, messageId, orderId: 'oX', nowMs: 3000 })).toMatchObject({ ok: false, error: 'order_not_possible' });
    const assigned = await assignUnmatchedMessage({ db: ctx.store.db, bucket: ctx.bucket, messageId, orderId: 'oA', adminEmail: 'owner@example.com', nowMs: 3000 });
    expect(assigned).toMatchObject({ ok: true, forwardStatus: 'sent' });
    expect(await unmatchedForAdmin(ctx.store.db, 'u1', ADDRESS)).toEqual([]);
    expect(await assignUnmatchedMessage({ db: ctx.store.db, bucket: ctx.bucket, messageId, orderId: 'oB', nowMs: 3100 })).toMatchObject({ ok: true, duplicate: true });
    expect(ctx.store.list('assisted_applications/oB/inbox/')).toEqual([]);

    // the normal treatment of the order now runs, and forwards nothing a second time
    const sendAgain = vi.fn(async () => ({ sent: [], failed: [] }));
    const processed = await processAssistedApplicationInbound({
      db: ctx.store.db, bucket: ctx.bucket, orderId: 'oA', messageId, runKey: RUN_KEY, classify, sendCascade: sendAgain, nowMs: 4000,
    });
    expect(processed.ok).toBe(true);
    expect(sendAgain).not.toHaveBeenCalled();
    const inbox = ctx.store.read(`assisted_applications/oA/inbox/${messageId}`)!;
    expect(inbox).toMatchObject({ status: 'processed', forwarded: { status: 'sent' }, assignedFromQueue: true });
    expect(inbox.ownerReviewRequired).toBeUndefined();
    expect(ctx.store.read('assisted_applications/oA')?.employerReplies).toBe(1);
  });

  const PAIR = {
    oA: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Pflegefachfrau' },
    oB: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Nachtwache', createdAt: 2 },
  };
  const accepting = () => vi.fn(async (emails: any[], options: any) => {
    await options.beforeProviderAttempt?.(emails[0], 'maileroo');
    await options.onSent?.(emails[0], { provider: 'maileroo' });
    return { sent: [{ provider: 'maileroo' }], failed: [] };
  });
  const process = (ctx: any, messageId: string, sendCascade: any, nowMs: number) => processAssistedApplicationInbound({
    db: ctx.store.db, bucket: ctx.bucket, orderId: 'oB', messageId, runKey: RUN_KEY, classify, sendCascade, nowMs,
  });

  it('assigned before the candidate was forwarded: the queue still forwards it, once, and the order does not', async () => {
    const ctx = await setup(PAIR);
    await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>', subject: 'Einladung zum Gespraech', text: 'Wir laden Sie am 12. Oktober um 10:00 zum Vorstellungsgespraech ein.' }));
    const messageId = ctx.store.list(`${UNMATCHED_COLLECTION}/`)[0].split('/').pop()!;
    expect(await assignUnmatchedMessage({ db: ctx.store.db, bucket: ctx.bucket, messageId, orderId: 'oB', nowMs: 3000 })).toMatchObject({ ok: true });
    const orderSend = vi.fn(async () => ({ sent: [], failed: [] }));
    await process(ctx, messageId, orderSend, 3200);
    expect(orderSend).not.toHaveBeenCalled();
    expect(ctx.store.read(`assisted_applications/oB/inbox/${messageId}`)).toMatchObject({ status: 'processed', forwardDelivery: { status: 'skipped', reason: 'forward_by_queue' } });

    const queueSend = accepting();
    expect((await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade: queueSend, nowMs: 3500 })).forwarded).toBe('sent');
    expect(queueSend).toHaveBeenCalledTimes(1);
    expect(ctx.store.read(`${UNMATCHED_COLLECTION}/${messageId}`)).toMatchObject({ status: 'assigned', assignedOrderId: 'oB', forwarded: { status: 'sent' } });
    // the order's inbox shows the outcome of the queue's forward
    expect(ctx.store.read(`assisted_applications/oB/inbox/${messageId}`)).toMatchObject({ forwarded: { status: 'sent' }, forwardDelivery: { status: 'sent', reason: 'forward_by_queue' } });
    await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade: queueSend, nowMs: 3600 });
    expect(queueSend).toHaveBeenCalledTimes(1);
  });

  it('assigned while the forward is sending, then the provider refuses it: still repeated, and the candidate gets it once', async () => {
    const ctx = await setup(PAIR);
    await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>', subject: 'Rueckfrage' }));
    const messageId = ctx.store.list(`${UNMATCHED_COLLECTION}/`)[0].split('/').pop()!;
    // the first attempt is in flight when the owner assigns the message
    let assignedDuring: any = null;
    const refusing = vi.fn(async (emails: any[], options: any) => {
      await options.beforeProviderAttempt?.(emails[0], 'maileroo');
      assignedDuring = await assignUnmatchedMessage({ db: ctx.store.db, bucket: ctx.bucket, messageId, orderId: 'oB', nowMs: 2100 });
      return { sent: [], failed: [{ error: 'rejected' }] };
    });
    expect((await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade: refusing, nowMs: 2000 })).forwarded).toBe('retry_scheduled');
    expect(assignedDuring).toMatchObject({ ok: true, forwardStatus: 'sending' });
    expect(ctx.store.read(`${UNMATCHED_COLLECTION}/${messageId}`)).toMatchObject({ status: 'assigned', forwardDelivery: { status: 'retry_scheduled' } });

    // the order processes the message meanwhile: it leaves the forward to the queue
    const orderSend = vi.fn(async () => ({ sent: [], failed: [] }));
    await process(ctx, messageId, orderSend, 2500);
    expect(orderSend).not.toHaveBeenCalled();

    const retryAt = ctx.store.read(`${UNMATCHED_COLLECTION}/${messageId}`)!.forwardDelivery.retryAt;
    const accepted = accepting();
    expect((await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade: accepted, nowMs: retryAt + 1 })).forwarded).toBe('sent');
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(ctx.store.read(`assisted_applications/oB/inbox/${messageId}`)).toMatchObject({ forwarded: { status: 'sent' } });
    await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade: accepted, nowMs: retryAt + 5 });
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it('an outcome nobody knows is not repeated: the interrupted attempt is shown on the order as uncertain', async () => {
    const ctx = await setup(PAIR);
    await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>', subject: 'Rueckfrage' }));
    const messageId = ctx.store.list(`${UNMATCHED_COLLECTION}/`)[0].split('/').pop()!;
    // the worker dies after the request left, with the message assigned in between
    const dying = vi.fn(async (emails: any[], options: any) => {
      await options.beforeProviderAttempt?.(emails[0], 'maileroo');
      throw new Error('worker killed');
    });
    await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade: dying, nowMs: 2000 });
    const state = ctx.store.read(`${UNMATCHED_COLLECTION}/${messageId}`)!.forwardDelivery.status;
    expect(['ambiguous', 'retry_scheduled']).toContain(state);
    if (state === 'retry_scheduled') {
      // an error before the provider answered is a plain retry; make the next attempt the interrupted one
      const doc = ctx.store.read(`${UNMATCHED_COLLECTION}/${messageId}`)!;
      ctx.store.docs.set(`${UNMATCHED_COLLECTION}/${messageId}`, { ...doc, forwardDelivery: { ...doc.forwardDelivery, status: 'sending', leaseUntil: 2500, providerAttemptStartedAt: 2200 } });
    }
    await assignUnmatchedMessage({ db: ctx.store.db, bucket: ctx.bucket, messageId, orderId: 'oB', nowMs: 2100 });
    await process(ctx, messageId, vi.fn(), 2150);
    const later = vi.fn(async () => ({ sent: [{ provider: 'maileroo' }], failed: [] }));
    const result = await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade: later, nowMs: 9_000_000 });
    expect(later).not.toHaveBeenCalled();
    expect(result.forwarded).toBe('ambiguous');
    expect(ctx.store.read(`${UNMATCHED_COLLECTION}/${messageId}`)).toMatchObject({ forwarded: { status: 'ambiguous' } });
    expect(ctx.store.read(`assisted_applications/oB/inbox/${messageId}`)).toMatchObject({ forwarded: { status: 'ambiguous' } });
  });

  it('assigned after an uncertain outcome: the order shows it and nothing is sent again', async () => {
    const ctx = await setup(PAIR);
    await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>', subject: 'Rueckfrage' }));
    const messageId = ctx.store.list(`${UNMATCHED_COLLECTION}/`)[0].split('/').pop()!;
    const doc = ctx.store.read(`${UNMATCHED_COLLECTION}/${messageId}`)!;
    ctx.store.docs.set(`${UNMATCHED_COLLECTION}/${messageId}`, {
      ...doc, forwarded: { status: 'ambiguous' }, forwardDelivery: { status: 'ambiguous', attempts: 1, lastError: 'provider_outcome_unknown' },
    });
    await assignUnmatchedMessage({ db: ctx.store.db, bucket: ctx.bucket, messageId, orderId: 'oB', nowMs: 2100 });
    const orderSend = vi.fn(async () => ({ sent: [], failed: [] }));
    await process(ctx, messageId, orderSend, 2200);
    expect(orderSend).not.toHaveBeenCalled();
    expect(ctx.store.read(`assisted_applications/oB/inbox/${messageId}`)).toMatchObject({ forwarded: { status: 'ambiguous' } });
  });

  it('a forward that no provider took is retried within the same limits as an order’s message', async () => {
    const ctx = await setup({
      oA: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Pflegefachfrau' },
      oB: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Nachtwache', createdAt: 2 },
    });
    await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>' }));
    const messageId = ctx.store.list(`${UNMATCHED_COLLECTION}/`)[0].split('/').pop()!;
    const failing = vi.fn(async () => ({ sent: [], failed: [{ error: 'rejected' }] }));
    const first = await forwardUnmatchedInbound({ db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, sendCascade: failing, nowMs: 2000 });
    expect(first.forwarded).toBe('retry_scheduled');
    const retryAt = ctx.store.read(`${UNMATCHED_COLLECTION}/${messageId}`)?.forwardDelivery.retryAt;
    expect(retryAt).toBeGreaterThan(2000);
    const later = retryAt + 1;
    const retried = await forwardUnmatchedInbound({
      db: ctx.store.db, bucket: ctx.bucket, messageId, runKey: RUN_KEY, nowMs: later,
      sendCascade: async (emails: any[], options: any) => {
        await options.beforeProviderAttempt?.(emails[0], 'maileroo');
        await options.onSent?.(emails[0], { provider: 'maileroo' });
        return { sent: [{ provider: 'maileroo' }], failed: [] };
      },
    });
    expect(retried.forwarded).toBe('sent');
  });

  it('with no order left holding the address, the message is refused as for any unknown address', async () => {
    const ctx = await setup(TWO);
    for (const id of ['oA', 'oB']) await ctx.store.db.collection('assisted_applications').doc(id).set({ retentionPurgedAt: 9 }, { merge: true });
    expect(await deliver(ctx, mail())).toMatchObject({ status: 422, body: { reason: 'unknown_alias' } });
  });
});

describe('retention of the queue', () => {
  it('goes with the candidate’s address and after 90 days at the latest', async () => {
    const ctx = await setup({
      oA: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Pflegefachfrau' },
      oB: { ...TWO.oA, companyName: 'Muster Pflege AG', jobTitle: 'Nachtwache', createdAt: 2 },
    });
    await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>', subject: 'Eins' }));
    await deliver(ctx, mail({ from: 'Anna <hr@muster-pflege.example>', subject: 'Zwei' }), { nowMs: 1000 + 91 * 86_400_000 });
    expect(ctx.store.list(`${UNMATCHED_COLLECTION}/`)).toHaveLength(2);
    const old = ctx.store.list(`${UNMATCHED_COLLECTION}/`).find((path) => ctx.store.read(path)?.subject === 'Eins')!;
    const oldKey = ctx.store.read(old)!.rawKey;
    expect(await purgeExpiredUnmatched({ db: ctx.store.db, bucket: ctx.bucket, nowMs: 1000 + 91 * 86_400_000 })).toBe(1);
    expect(ctx.store.read(old)).toBeUndefined();
    expect(ctx.bucket.files.has(oldKey)).toBe(false);

    // the last order that holds the address is purged: what still waits goes with it
    for (const id of ['oA', 'oB']) {
      await removeOrderAlias({ db: ctx.store.db, order: ctx.store.read(`assisted_applications/${id}`)!, orderId: id, cf: ctx.cf, bucket: ctx.bucket, nowMs: 5 });
      await ctx.store.db.collection('assisted_applications').doc(id).set({ retentionPurgedAt: 5, candidateAlias: null }, { merge: true });
    }
    expect(ctx.store.list(`${UNMATCHED_COLLECTION}/`)).toEqual([]);
    expect([...ctx.bucket.files.keys()].filter((key) => key.includes('/unmatched/'))).toEqual([]);
    expect(ctx.cf.rules.size).toBe(0);
  });
});

describe('what we send is remembered for the thread', () => {
  it('keeps the last twelve mails of an order, once each', async () => {
    const store = createMemoryFirestore({ 'assisted_applications/oA': orderDoc({}) });
    for (let at = 1; at <= 14; at += 1) await recordOutboundMail(store.db, 'oA', { messageIds: [`<m${at}@mail.example>`], to: 'HR@Muster.example', subject: `S${at}`, at });
    await recordOutboundMail(store.db, 'oA', { messageIds: ['<m14@mail.example>'], to: 'hr@muster.example', subject: 'S14', at: 14 });
    const list = store.read('assisted_applications/oA')!.outboundMail;
    expect(list).toHaveLength(12);
    expect(list[0].messageIds).toEqual(['<m3@mail.example>']);
    expect(list.at(-1)).toMatchObject({ to: 'hr@muster.example', subject: 'S14' });
    expect(await recordOutboundMail(store.db, 'oA', { messageIds: [], to: '', subject: 'x', at: 1 })).toBe(false);
  });
});
