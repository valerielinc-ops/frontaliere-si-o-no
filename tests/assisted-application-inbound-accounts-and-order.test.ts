import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));
vi.mock('../functions/src/assistedApplicationPostalPacket.js', () => ({
  postalPacketReadiness: vi.fn(async () => null),
}));

const { ensureOrderAlias } = await import('../functions/src/assistedApplicationAlias.js');
const { handleAssistedApplicationInbound, processAssistedApplicationInbound } = await import('../functions/src/assistedApplicationInbound.js');

// Two paths of the inbound mail, as they behave today (after the per-candidate address and account work, #21984,
// #21999): a portal's account confirmation (link or code) is read by the runner and kept from the candidate only
// when it binds to a waiting account of the order; and an employer reply delivered late never takes the place of a
// more recent one. Names, hosts and codes are invented.
const ORDER = 'order_ACCT1';
const ORDER_PATH = `assisted_applications/${ORDER}`;
const ACCOUNTS_PATH = `${ORDER_PATH}/automation/accounts`;
const RUN_KEY = Buffer.alloc(32, 7).toString('base64');
const SECRET = 'worker-secret';
const PORTAL_HOST = 'jobs.portal-uno.example';
const SENDER_DOMAIN = 'portal-uno.example';
const LINK = `https://${PORTAL_HOST}/verify?token=Tok3nInvented`;
const CODE = '482913';

function fakeBucket() {
  const files = new Map<string, string>();
  return {
    file: (key: string) => ({
      async save(content: string) { files.set(key, String(content)); },
      async download() { return [Buffer.from(files.get(key) || '')]; },
    }),
  };
}
const cf = () => {
  const rules = new Map<string, string>();
  return {
    async createRule(address: string) { const id = `rule-${rules.size + 1}`; rules.set(id, address); return id; },
    async deleteRule(id: string) { rules.delete(id); },
  };
};

const account = (extra: Record<string, unknown> = {}) => ({
  host: PORTAL_HOST, email: 'candidate-alias@example.test', status: 'pending', createdAt: 500,
  passwordEnc: { v: 1, iv: 'AAAA', tag: 'BBBB', data: 'CCCC' }, ...extra,
});

async function setup({ accounts = { acct1: account() } as Record<string, unknown>, order = {} as Record<string, unknown> } = {}) {
  const store = createMemoryFirestore({
    [ORDER_PATH]: { paymentStatus: 'paid', locale: 'en', companyName: 'Esempio AG', jobTitle: 'Test role', applicantEmail: 'candidate@example.test', ...order },
    ...(Object.keys(accounts).length ? { [ACCOUNTS_PATH]: accounts } : {}),
  });
  const alias = await ensureOrderAlias({ db: store.db, orderId: ORDER, cf: cf() });
  return { store, alias };
}

let sequence = 0;
const mail = ({ subject, text, from = `Portal <no-reply@${SENDER_DOMAIN}>`, authenticated = true }: { subject: string; text: string; from?: string; authenticated?: boolean }) => {
  const domain = /@([^>\s]+)>?$/.exec(from)?.[1] || SENDER_DOMAIN;
  return Buffer.from([
    `Message-ID: <acct-${sequence++}@example.test>`,
    `From: ${from}`,
    ...(authenticated ? [`Authentication-Results: mx.cloudflare.net; dkim=pass header.d=${domain}`] : []),
    `Subject: =?utf-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(text, 'utf8').toString('base64'), '',
  ].join('\r\n'), 'latin1');
};
const request = (raw: Buffer, to: string) => ({
  method: 'POST', rawBody: raw,
  get: (name: string) => ({ 'x-stop-secret': SECRET, 'x-envelope-to': to } as Record<string, string>)[name],
});
const modelAnswer = (overrides: Record<string, unknown> = {}) => ({
  category: 'verification', summaryIt: 'Conferma account.', summaryCandidate: '', interviewWhen: '', requestedDocuments: [],
  verificationCode: '', verificationUrl: '', needsReply: false, ...overrides,
});

/** Accepts the message at `at` (its receivedAt) and processes it, with the model's answer or, when null, the rules alone. */
async function deliver({ store, alias, raw, model, at, bucket = fakeBucket(), runEffect = null as any }: any) {
  const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
  const accepted = await handleAssistedApplicationInbound(request(raw, alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: at });
  const classify = model ? vi.fn(async () => model) : vi.fn(async () => { throw new Error('codex_unavailable'); });
  const messageId = accepted.body.accepted;
  const processed = await processAssistedApplicationInbound({ db: store.db, bucket, orderId: ORDER, messageId, runKey: RUN_KEY, classify, sendCascade, runEffect, nowMs: at });
  return { processed, inbox: store.read(`${ORDER_PATH}/inbox/${messageId}`)!, sendCascade, messageId };
}

const LINK_MAIL = {
  subject: 'Confirm your account',
  text: `Thank you for registering.\n\nPlease confirm your e-mail address to activate your account: ${LINK}\n\nIf you did not register, ignore this message.`,
};
const CODE_MAIL = {
  subject: 'Your verification code',
  text: `Your verification code is ${CODE}. Enter it on the page to confirm your account.\n\nIf you did not register, ignore this message.`,
};

describe('a portal account confirmation by link', () => {
  it.each([['the model', modelAnswer({ verificationUrl: LINK })], ['the rules', null]])(
    'is bound to the waiting account of its exact host and kept from the candidate (%s)', async (_by, model) => {
      const { store, alias } = await setup();
      const { inbox, sendCascade } = await deliver({ store, alias, raw: mail(LINK_MAIL), model, at: 1000 });
      expect(inbox).toMatchObject({ status: 'processed', category: 'verification', portalVerificationHost: PORTAL_HOST, senderAuthenticated: true,
        forwardDelivery: { status: 'skipped', reason: 'portal_verification' } });
      expect(inbox.verificationUrl).toBe(LINK);
      expect(sendCascade).not.toHaveBeenCalled();
    });

  it('binds to no account when its link is on another host, the sender is not authenticated, or there are two links', async () => {
    const other = { ...LINK_MAIL, text: LINK_MAIL.text.replace(PORTAL_HOST, 'jobs.portal-due.example') };
    const two = { ...LINK_MAIL, text: `${LINK_MAIL.text}\n\nHelp: https://${PORTAL_HOST}/help` };
    for (const [name, raw] of [['another host', mail(other)], ['unauthenticated', mail({ ...LINK_MAIL, authenticated: false })], ['two links', mail(two)]] as const) {
      const { store, alias } = await setup();
      const { inbox, sendCascade } = await deliver({ store, alias, raw, model: modelAnswer({ verificationUrl: LINK }), at: 1000 });
      expect(inbox.portalVerificationHost, name).toBe('');
      expect(inbox.forwardDelivery?.reason, name).not.toBe('portal_verification');
      expect(sendCascade, name).not.toHaveBeenCalled();
    }
  });

  it('is not bound once the account is verified, or when it has no pending account', async () => {
    for (const accounts of [{ acct1: account({ verifiedAt: 800 }) }, {}]) {
      const { store, alias } = await setup({ accounts });
      const { inbox } = await deliver({ store, alias, raw: mail(LINK_MAIL), model: modelAnswer({ verificationUrl: LINK }), at: 1000 });
      expect(inbox.portalVerificationHost).toBe('');
    }
  });

  it('ignores a confirmation delivered late, from before the account\'s recovery request', async () => {
    const recovering = { acct1: account({ status: 'recovering', recoveryRequestedAt: 2000, recoveryRequestId: 'req-1' }) };
    const late = await setup({ accounts: recovering });
    expect((await deliver({ ...late, raw: mail(LINK_MAIL), model: modelAnswer({ verificationUrl: LINK }), at: 1500 })).inbox.portalVerificationHost).toBe('');
    const fresh = await setup({ accounts: recovering });
    expect((await deliver({ ...fresh, raw: mail(LINK_MAIL), model: modelAnswer({ verificationUrl: LINK }), at: 2500 })).inbox.portalVerificationHost).toBe(PORTAL_HOST);
    // A pending account that asked for a recovery since: an older confirmation is stale.
    const pending = { acct1: account({ recoveryRequestedAt: 2000 }) };
    const stale = await setup({ accounts: pending });
    expect((await deliver({ ...stale, raw: mail(LINK_MAIL), model: modelAnswer({ verificationUrl: LINK }), at: 1500 })).inbox.portalVerificationHost).toBe('');
  });
});

describe('a portal account confirmation by code', () => {
  it.each([['the model', modelAnswer({ verificationCode: CODE })], ['the rules', null]])(
    'is bound to the waiting account of the sender\'s domain and kept from the candidate (%s)', async (_by, model) => {
      const { store, alias } = await setup();
      const { inbox, sendCascade } = await deliver({ store, alias, raw: mail(CODE_MAIL), model, at: 1000 });
      expect(inbox).toMatchObject({ category: 'verification', portalVerificationHost: PORTAL_HOST, verificationCode: CODE,
        forwardDelivery: { status: 'skipped', reason: 'portal_verification' } });
      expect(sendCascade).not.toHaveBeenCalled();
    });

  it('never keeps a code the message does not contain, and binds none from an unauthenticated sender', async () => {
    const invented = await setup();
    const { inbox } = await deliver({ ...invented, raw: mail(CODE_MAIL), model: modelAnswer({ verificationCode: '999111' }), at: 1000 });
    // The model's code is not in the text: it is never kept; what binds is the code the text itself names.
    expect(inbox.verificationCode).not.toBe('999111');
    expect(inbox.portalVerificationHost).toBe(PORTAL_HOST);
    const forged = await setup();
    const result = await deliver({ ...forged, raw: mail({ ...CODE_MAIL, authenticated: false }), model: modelAnswer({ verificationCode: CODE }), at: 1000 });
    expect(result.inbox.portalVerificationHost).toBe('');
    expect(result.sendCascade).not.toHaveBeenCalled();
  });

  it('does not bind a code from an unrelated domain when two accounts wait', async () => {
    const accounts = { acct1: account(), acct2: account({ host: 'jobs.portal-due.example' }) };
    const { store, alias } = await setup({ accounts });
    const { inbox } = await deliver({ store, alias, raw: mail({ ...CODE_MAIL, from: 'Other <no-reply@elsewhere.example>' }), model: modelAnswer({ verificationCode: CODE }), at: 1000 });
    expect(inbox.portalVerificationHost).toBe('');
  });

  it('does not bind a code to the sole account created after the message arrived', async () => {
    const { store, alias } = await setup({ accounts: { acct1: account({ createdAt: 5000 }) } });
    const { inbox } = await deliver({ store, alias, raw: mail({ ...CODE_MAIL, from: 'Other <no-reply@elsewhere.example>' }), model: modelAnswer({ verificationCode: CODE }), at: 1000 });
    expect(inbox.portalVerificationHost).toBe('');
  });
});

describe('employer replies delivered out of order', () => {
  const submitted = { submissionStatus: 'submitted', submittedAt: 100 };
  const INVITE = { subject: 'Interview invitation', text: 'Dear candidate, we would like to invite you to an interview on Monday at 10:00 at our office. Please confirm your availability.' };
  const REJECTION = { subject: 'Your application', text: 'Dear candidate, we regret to inform you that we cannot offer you the position. Your application has not been successful.' };
  const reply = (category: string, extra: Record<string, unknown> = {}) => modelAnswer({ category, summaryCandidate: 'Messaggio del datore.', ...extra });
  const from = 'Recruiter <hr@stelle.example.test>';

  it('keeps the most recent answer when an older one arrives afterwards, and still forwards both', async () => {
    const { store, alias } = await setup({ accounts: {}, order: submitted });
    const bucket = fakeBucket();
    const inviteAccepted = await handleAssistedApplicationInbound(request(mail({ ...INVITE, from }), alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 1000 });
    const rejectionAccepted = await handleAssistedApplicationInbound(request(mail({ ...REJECTION, from }), alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 3000 });
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
    const run = (messageId: string, category: string, nowMs: number) => processAssistedApplicationInbound({
      db: store.db, bucket, orderId: ORDER, messageId, runKey: RUN_KEY, classify: async () => reply(category), sendCascade, nowMs,
    });
    // The later message is processed first; the earlier one is delivered late.
    expect(await run(rejectionAccepted.body.accepted, 'rejection', 4000)).toMatchObject({ category: 'rejection', forwarded: 'sent' });
    expect(await run(inviteAccepted.body.accepted, 'interview_invite', 5000)).toMatchObject({ category: 'interview_invite', forwarded: 'sent' });
    expect(sendCascade).toHaveBeenCalledTimes(2);
    const order = store.read(ORDER_PATH)!;
    expect(order).toMatchObject({ employerReplies: 2, lastEmployerReplyAt: 3000, lastEmployerReplyCategory: 'rejection',
      employerResponse: { category: 'rejection', receivedAt: 3000 } });
    expect((order.employerResponseTimeline as any[]).map((entry) => [entry.category, entry.receivedAt])).toEqual([['interview_invite', 1000], ['rejection', 3000]]);
  });

  it('gives the same result in the natural order', async () => {
    const { store, alias } = await setup({ accounts: {}, order: submitted });
    const bucket = fakeBucket();
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
    const invite = await handleAssistedApplicationInbound(request(mail({ ...INVITE, from }), alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 1000 });
    await processAssistedApplicationInbound({ db: store.db, bucket, orderId: ORDER, messageId: invite.body.accepted, runKey: RUN_KEY, classify: async () => reply('interview_invite'), sendCascade, nowMs: 1100 });
    const rejection = await handleAssistedApplicationInbound(request(mail({ ...REJECTION, from }), alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 3000 });
    await processAssistedApplicationInbound({ db: store.db, bucket, orderId: ORDER, messageId: rejection.body.accepted, runKey: RUN_KEY, classify: async () => reply('rejection'), sendCascade, nowMs: 3100 });
    expect(store.read(ORDER_PATH)).toMatchObject({ employerReplies: 2, lastEmployerReplyAt: 3000, employerResponse: { category: 'rejection', receivedAt: 3000 } });
  });

  it('does not let a newer automatic receipt replace a meaningful answer', async () => {
    const { store, alias } = await setup({ accounts: {}, order: submitted });
    const bucket = fakeBucket();
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
    const receipt = await handleAssistedApplicationInbound(request(mail({ subject: 'Your application', from: 'Portal <no-reply@stelle.example.test>',
      text: 'Thank you for your interest. We have received your application and will review it carefully. This is an automatically generated e-mail, please do not reply.' }), alias.address),
    { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 1000 });
    const invite = await handleAssistedApplicationInbound(request(mail({ ...INVITE, from }), alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 900 });
    await processAssistedApplicationInbound({ db: store.db, bucket, orderId: ORDER, messageId: invite.body.accepted, runKey: RUN_KEY, classify: async () => reply('interview_invite'), sendCascade, nowMs: 2000 });
    await processAssistedApplicationInbound({ db: store.db, bucket, orderId: ORDER, messageId: receipt.body.accepted, runKey: RUN_KEY, classify: async () => reply('auto_acknowledgement'), sendCascade, nowMs: 2100 });
    expect(store.read(ORDER_PATH)).toMatchObject({ employerResponse: { category: 'interview_invite', receivedAt: 900 } });
  });

  it('records one message once: processing it again changes nothing', async () => {
    const { store, alias } = await setup({ accounts: {}, order: submitted });
    const bucket = fakeBucket();
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
    const accepted = await handleAssistedApplicationInbound(request(mail({ ...INVITE, from }), alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 1000 });
    const input = { db: store.db, bucket, orderId: ORDER, messageId: accepted.body.accepted, runKey: RUN_KEY, classify: async () => reply('interview_invite'), sendCascade, nowMs: 1100 };
    await processAssistedApplicationInbound(input);
    expect(await processAssistedApplicationInbound(input)).toMatchObject({ skipped: true });
    expect(store.read(ORDER_PATH)).toMatchObject({ employerReplies: 1 });
    expect(sendCascade).toHaveBeenCalledTimes(1);
  });
});
