import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const {
  ALIAS_DOMAIN,
  aliasLocalPart,
  aliasNamePart,
  ensureOrderAlias,
  newAliasLocalPart,
  orderIdForAlias,
  removeOrderAlias,
} = await import('../functions/src/assistedApplicationAlias.js');
const { claimedByPortalAccount, classifyByRules, correctedCategory, handleAssistedApplicationInbound, inboundMessageIdentity, processAssistedApplicationInbound } = await import('../functions/src/assistedApplicationInbound.js');
const { parseMimeMessage } = await import('../functions/src/lib/mimeMessage.js');
const { candidateIdentity } = await import('../functions/src/assistedApplicationAiDraftCore.js');
const { runAutomationEffect } = await import('../functions/src/assistedApplicationAutomationEffects.js');
const { confirmSubmissionByEmployer } = await import('../functions/src/assistedApplicationAutomation.js');
const { DAY_MS } = await import('../functions/src/assistedApplicationFollowup.js');
const { decryptJson } = await import('../functions/src/lib/evidenceCrypto.js');

const ORDER = 'order_INBOX1';
const RUN_KEY = Buffer.alloc(32, 3).toString('base64');
const SECRET = 'worker-secret';

function fakeCf({ fail = false } = {}) {
  const rules = new Map<string, string>();
  return {
    rules,
    async createRule(address: string) {
      if (fail) throw new Error('cf_403');
      const id = `rule-${rules.size + 1}`;
      rules.set(id, address);
      return id;
    },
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
    }),
  };
}

describe('order alias', () => {
  it('has the documented shape and only our domain resolves', () => {
    const local = newAliasLocalPart();
    expect(local).toMatch(/^c-[a-z2-9]{10}$/);
    expect(aliasLocalPart(`${local}@${ALIAS_DOMAIN}`)).toBe(local);
    expect(aliasLocalPart(`${local}@frontaliereticino.ch`)).toBe('');
    expect(aliasLocalPart('valerie@candidature.frontaliereticino.ch')).toBe('');
  });

  it('carries the candidate’s name and 4 random characters, and cannot be guessed from the name alone', () => {
    const bytes = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(newAliasLocalPart(bytes, 'Luigi Prova')).toBe('luigi.prova.bcde');
    expect(aliasNamePart("Luigi D'Angelo-Müller")).toBe('luigi.dangelo-mueller');
    expect(aliasNamePart('Maria De Luca')).toBe('maria.de.luca');
    expect(aliasNamePart('François Côté')).toBe('francois.cote');
    expect(aliasNamePart('Jean-Pierre van der Berg Dupont')).toBe('jean-pierre.dupont');
    expect(aliasNamePart('Anna-Maria Verylongsurnamethatgoesonandonforever').length).toBeLessThanOrEqual(30);
    // No usable name (missing, or no Latin letter): the random shape as before.
    expect(newAliasLocalPart(bytes, '')).toMatch(/^c-[a-z2-9]{10}$/);
    expect(newAliasLocalPart(bytes, '李 小龙')).toMatch(/^c-[a-z2-9]{10}$/);
    // The per-order shapes resolve. The bare name is the candidate's own address (lib/candidateAddress.js):
    // it has the shape, but only a row of a candidate gives it an owner, so it never reaches a per-order alias.
    expect(aliasLocalPart(`luigi.prova.bcde@${ALIAS_DOMAIN}`)).toBe('luigi.prova.bcde');
    expect(aliasLocalPart(`luigi.prova@${ALIAS_DOMAIN}`)).toBe('luigi.prova');
    expect(aliasLocalPart(`luigi.prova.bcd1@${ALIAS_DOMAIN}`)).toBe('');
  });

  it('uses the applicant’s name when the order has one', async () => {
    const store = createMemoryFirestore({ [`assisted_applications/${ORDER}`]: { paymentStatus: 'paid', applicantName: 'Luigi Prova' } });
    const alias = await ensureOrderAlias({ db: store.db, orderId: ORDER, cf: fakeCf(), nowMs: 1 });
    expect(alias.address).toMatch(/^luigi\.prova\.[a-z2-9]{4}@candidature\.frontaliereticino\.ch$/);
    expect(await orderIdForAlias(store.db, alias.address)).toBe(ORDER);
  });

  it('is created once, activated with its routing rule, and removed by retention', async () => {
    const store = createMemoryFirestore({ [`assisted_applications/${ORDER}`]: { paymentStatus: 'paid' } });
    const cf = fakeCf();
    const first = await ensureOrderAlias({ db: store.db, orderId: ORDER, cf, nowMs: 1 });
    expect(first.active).toBe(true);
    expect(await ensureOrderAlias({ db: store.db, orderId: ORDER, cf, nowMs: 2 })).toEqual(first);
    expect(cf.rules.size).toBe(1);
    expect(await orderIdForAlias(store.db, first.address)).toBe(ORDER);
    const order = store.read(`assisted_applications/${ORDER}`);
    expect(order?.candidateAlias).toMatchObject({ address: first.address, active: true });
    expect(await removeOrderAlias({ db: store.db, order, cf })).toBe(true);
    expect(cf.rules.size).toBe(0);
    expect(await orderIdForAlias(store.db, first.address)).toBeNull();
  });

  it('stays inactive when Cloudflare refuses the rule, and the candidate keeps their own address', async () => {
    const store = createMemoryFirestore({ [`assisted_applications/${ORDER}`]: { paymentStatus: 'paid' } });
    const result = await ensureOrderAlias({ db: store.db, orderId: ORDER, cf: fakeCf({ fail: true }) });
    expect(result.active).toBe(false);
    const order = store.read(`assisted_applications/${ORDER}`)!;
    expect(candidateIdentity({ ...order, applicantEmail: 'maria@example.com' }, {}).email).toBe('maria@example.com');
    expect(candidateIdentity({ ...order, candidateAlias: { ...order.candidateAlias, active: true }, applicantEmail: 'maria@example.com' }, {}).email).toBe(result.address);
  });
});
function employerMail({ subject = 'Einladung zum Vorstellungsgespräch', text = 'Guten Tag, wir laden Sie am 12. Oktober um 10:00 ein. Code: 482913', auto = false, authenticated = false } = {}) {
  return Buffer.from([
    'From: Anna Muster <hr@arbeitgeber.ch>',
    ...(authenticated ? ['Authentication-Results: mx.cloudflare.net; dkim=pass header.d=arbeitgeber.ch'] : []),
    `Subject: ${subject}`,
    ...(auto ? ['Auto-Submitted: auto-generated'] : []),
    'Content-Type: multipart/mixed; boundary="m"',
    '',
    '--m',
    'Content-Type: text/plain; charset=utf-8',
    '',
    text,
    '--m',
    'Content-Type: application/pdf; name="Einladung.pdf"',
    'Content-Disposition: attachment; filename="Einladung.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('%PDF-1.4 invite').toString('base64'),
    '--m--',
    '',
  ].join('\r\n'), 'latin1');
}

function htmlEmployerMail({ subject = 'Mot de passe à usage unique pour vérifier le compte du candidat', code = '482913' } = {}) {
  const html = `<html><head><title>SuccessFactors</title></head><body><p>Mot de passe à usage unique pour vérifier le compte du candidat.</p><p>Votre code est <strong>${code}</strong>.</p><p><a href="https://career5.successfactors.eu/verify?code=${code}&amp;source=email">Vérifier le compte</a></p><script>ignore-me-482913</script></body></html>`;
  return Buffer.from([
    'From: Carrières Rolex <system@successfactors.eu>',
    'Authentication-Results: mx.cloudflare.net; dkim=pass header.d=successfactors.eu',
    `Subject: ${subject}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html, 'utf8').toString('base64'),
    '',
  ].join('\r\n'), 'latin1');
}

function htmlEmployerLinkMail() {
  const html = '<html><body><p>Per i dettagli:</p><p><a href="https://careers.example.test/application?id=abc&amp;source=email">Apri il portale</a></p></body></html>';
  return Buffer.from([
    'From: Recruiting System <notices@employer.example>',
    'Reply-To: Recruiting <team@employer.example>',
    'Authentication-Results: mx.cloudflare.net; dkim=pass header.d=employer.example',
    'Subject: Documenti candidatura',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html, 'utf8').toString('base64'),
    '',
  ].join('\r\n'), 'latin1');
}

async function setupInbound() {
  const store = createMemoryFirestore({
    [`assisted_applications/${ORDER}`]: { paymentStatus: 'paid', locale: 'de', companyName: 'Arbeitgeber AG', jobTitle: 'Pflegefachfrau', applicantEmail: 'maria@example.com' },
  });
  const alias = await ensureOrderAlias({ db: store.db, orderId: ORDER, cf: fakeCf() });
  return { store, alias };
}

const request = (raw: Buffer, to: string, secret = SECRET) => ({
  method: 'POST',
  rawBody: raw,
  get: (name: string) => ({ 'x-stop-secret': secret, 'x-envelope-to': to } as Record<string, string>)[name],
});

/** The Worker's handoff (accepted at once), then the trigger's processing. */
async function deliver({ store, alias, raw, classify, sendCascade, bucket = fakeBucket(), nowMs = 1000, runEffect = null, db = store.db }: any) {
  const accepted = await handleAssistedApplicationInbound(request(raw, alias.address), { db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs });
  const messageId = accepted.body.accepted;
  const processed = await processAssistedApplicationInbound({ db, bucket, orderId: ORDER, messageId, runKey: RUN_KEY, classify, sendCascade, runEffect, nowMs });
  return { accepted, processed, messageId, bucket };
}

describe('employer messages on the alias', () => {
  it('accepts the message at once, before any classification, so the Worker never waits on Codex', async () => {
    const { store, alias } = await setupInbound();
    const bucket = fakeBucket();
    const accepted = await handleAssistedApplicationInbound(request(employerMail(), alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 1000 });
    expect(accepted).toMatchObject({ status: 200, body: { ok: true, matched: true } });
    const [doc] = store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => store.read(path)!);
    expect(doc).toMatchObject({ status: 'received', receivedAt: 1000 });
    expect(bucket.files.has(doc.rawKey)).toBe(true);
  });

  it('uses a stable message identity so a repeated webhook creates no second inbox or notification', async () => {
    const { store, alias } = await setupInbound();
    const raw = employerMail({ subject: 'Application received', text: 'We have received your application.' });
    const bucket = fakeBucket();
    const first = await handleAssistedApplicationInbound(request(raw, alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 1000 });
    const repeated = await handleAssistedApplicationInbound(request(raw, alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 2000 });
    expect(repeated.body).toMatchObject({ accepted: first.body.accepted, duplicate: true });
    expect(store.list(`assisted_applications/${ORDER}/inbox/`)).toHaveLength(1);
    expect(bucket.files.size).toBe(1);
    expect(inboundMessageIdentity(raw)).toEqual({ messageId: first.body.accepted });

    const classify = vi.fn(async () => ({ category: 'auto_acknowledgement', summaryIt: '', summaryCandidate: '', interviewWhen: '', requestedDocuments: [], verificationCode: '', verificationUrl: '', needsReply: false }));
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
    await processAssistedApplicationInbound({ db: store.db, bucket, orderId: ORDER, messageId: first.body.accepted, runKey: RUN_KEY, classify, sendCascade, nowMs: 3000 });
    expect(sendCascade).not.toHaveBeenCalled();
  });

  it('prefers one valid RFC Message-ID over transport differences', async () => {
    const first = Buffer.from('Message-ID: <reply-123@example.test>\r\nSubject: A\r\n\r\nFirst');
    const second = Buffer.from('Message-ID: <reply-123@example.test>\r\nSubject: B\r\n\r\nSecond');
    expect(inboundMessageIdentity(first)).toEqual(inboundMessageIdentity(second));
    expect(inboundMessageIdentity(first).sourceMessageId).toBe('<reply-123@example.test>');
  });

  it('falls back to raw bytes for malformed RFC Message-IDs', () => {
    for (const messageId of ['<foo>', '<shared id>', '<foo@>', '<@example.test>', '<foo..bar@example.test>', '<foo@example..test>']) {
      const first = Buffer.from(`Message-ID: ${messageId}\r\n\r\nA`);
      const second = Buffer.from(`Message-ID: ${messageId}\r\n\r\nB`);
      expect(inboundMessageIdentity(first).messageId).not.toBe(inboundMessageIdentity(second).messageId);
      expect(inboundMessageIdentity(first)).not.toHaveProperty('sourceMessageId');
    }
  });

  it('keeps the classified message and schedules forwarding recovery when the provider cascade throws', async () => {
    const { store, alias } = await setupInbound();
    const bucket = fakeBucket();
    const accepted = await handleAssistedApplicationInbound(request(employerMail(), alias.address), { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, nowMs: 1000 });
    const messageId = accepted.body.accepted;
    const classify = vi.fn(async () => ({ category: 'question', summaryIt: '', summaryCandidate: '', interviewWhen: '', requestedDocuments: [], verificationCode: '', verificationUrl: '', needsReply: true }));
    const args = { db: store.db, bucket, orderId: ORDER, messageId, runKey: RUN_KEY, classify, nowMs: 2000 };
    const failedCascade = vi.fn(async () => { throw new Error('resend_down'); });
    expect(await processAssistedApplicationInbound({ ...args, sendCascade: failedCascade })).toMatchObject({ ok: true, category: 'question', forwarded: 'retry_scheduled' });
    expect(store.read(`assisted_applications/${ORDER}/inbox/${messageId}`)).toMatchObject({
      status: 'processed',
      forwardDelivery: { status: 'retry_scheduled', attempts: 1, retryAt: 62_000, lastError: 'forward_preparation_or_provider_error' },
      forwarded: { status: 'retry_scheduled', error: 'forward_preparation_or_provider_error' },
    });
    expect(store.read(`assisted_applications/${ORDER}`)?.employerReplies).toBe(1);
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{}] }));
    // A redelivered trigger leaves recovery to the scheduled sweep.
    expect(await processAssistedApplicationInbound({ ...args, sendCascade })).toEqual({ ok: true, skipped: true });
    expect(failedCascade).toHaveBeenCalledOnce();
    expect(sendCascade).not.toHaveBeenCalled();
  });

  it('classifies with Codex, keeps only verbatim verification data, stores it encrypted and forwards it', async () => {
    const { store, alias } = await setupInbound();
    const bucket = fakeBucket();
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
    const classify = vi.fn(async () => ({
      category: 'interview_invite',
      summaryIt: 'Invito a colloquio il 12 ottobre.',
      summaryCandidate: 'Einladung zum Gespräch am 12. Oktober um 10:00.',
      interviewWhen: '12. Oktober um 10:00',
      requestedDocuments: [],
      verificationCode: '999999',
      verificationUrl: 'https://evil.example/verify',
      needsReply: true,
    }));
    const { processed } = await deliver({ store, alias, raw: employerMail(), classify, sendCascade, bucket });
    expect(processed).toEqual({ ok: true, category: 'interview_invite', forwarded: 'sent' });
    const inbox = store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => store.read(path)!);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ status: 'processed', category: 'interview_invite', verificationCode: '', verificationUrl: '', from: 'hr@arbeitgeber.ch', classifiedBy: 'codex', forwarded: { status: 'sent', provider: 'maileroo' } });
    const envelope = JSON.parse(bucket.files.get(inbox[0].rawKey)!);
    expect(Buffer.from(decryptJson(envelope, Buffer.from(RUN_KEY, 'base64')).raw, 'base64').toString('latin1')).toContain('Einladung zum Vorstellungsgespr');
    const [[items, options]] = sendCascade.mock.calls as any;
    expect(options).toMatchObject({
      delayMs: 0,
      forceProvider: ['maileroo', 'resend'],
      beforeProviderAttempt: expect.any(Function),
      onSent: expect.any(Function),
      onAmbiguous: expect.any(Function),
    });
    expect(items[0].payload).toMatchObject({ to: ['maria@example.com'], replyTo: 'hr@arbeitgeber.ch', subject: '[Vorstellungsgespräch] Einladung zum Vorstellungsgespräch' });
    expect(items[0].payload.attachments).toMatchObject([{ filename: 'Einladung.pdf', contentType: 'application/pdf' }]);
    expect(items[0].payload.text).toContain('Einladung zum Gespräch am 12. Oktober');
    expect(store.read(`assisted_applications/${ORDER}`)).toMatchObject({ lastEmployerReplyCategory: 'interview_invite' });
  });

  it('uses Maileroo for employer replies without attachments', async () => {
    const { store, alias } = await setupInbound();
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
    const raw = Buffer.from([
      'From: Erika Muster <erika@arbeitgeber.ch>',
      'Reply-To: recruiter@arbeitgeber.ch',
      'Subject: Availability',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Könnten Sie bitte bestätigen, ob Sie ab Januar verfügbar sind?',
      '',
    ].join('\r\n'), 'latin1');
    const classify = vi.fn(async () => ({
      category: 'question',
      summaryIt: 'Domanda del datore di lavoro.',
      summaryCandidate: 'Frage des Arbeitgebers.',
      interviewWhen: '',
      requestedDocuments: [],
      verificationCode: '',
      verificationUrl: '',
      needsReply: true,
    }));
    await deliver({ store, alias, raw, classify, sendCascade });
    const [[, options]] = sendCascade.mock.calls as any;
    expect(options).toMatchObject({
      delayMs: 0,
      forceProvider: ['maileroo', 'resend'],
      beforeProviderAttempt: expect.any(Function),
      onSent: expect.any(Function),
      onAmbiguous: expect.any(Function),
    });
    expect(sendCascade.mock.calls[0][0][0].payload.attachments).toBeUndefined();
  });

  it('keeps a real verification code and falls back to rules when Codex is unavailable', async () => {
    const { store, alias } = await setupInbound();
    // The runner created an account on this portal and waits for its verification.
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({ arbeitgeber_ch: { host: 'arbeitgeber.ch', passwordEnc: { v: 1 }, verifiedAt: null } });
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{}] }));
    await deliver({
      store, alias, raw: employerMail({ subject: 'Bitte bestätigen Sie Ihre E-Mail', text: 'Ihr Bestätigungscode lautet 482913', authenticated: true }), sendCascade,
      classify: async () => ({ category: 'verification', summaryIt: '', summaryCandidate: '', interviewWhen: '', requestedDocuments: [], verificationCode: '482913', verificationUrl: '', needsReply: false }),
    });
    const [first] = store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => store.read(path)!);
    expect(first).toMatchObject({ category: 'verification', verificationCode: '482913' });
    // The portal runner reads it from the inbox: the candidate never gets it.
    expect(first.forwarded).toEqual({ status: 'skipped', reason: 'portal_verification' });
    expect(sendCascade).not.toHaveBeenCalled();

    const again = await setupInbound();
    await deliver({
      store: again.store, alias: again.alias, raw: employerMail({ subject: 'Ihre Bewerbung', text: 'Wir haben Ihre Bewerbung erhalten.', auto: true }), sendCascade,
      classify: async () => { throw new Error('codex_auth_expired'); },
    });
    const [ack] = again.store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => again.store.read(path)!);
    expect(ack).toMatchObject({ category: 'auto_acknowledgement', classifiedBy: 'rules' });
  });

  it('keeps an authenticated verbatim OTP when the model also proposes multiple URLs', async () => {
    const { store, alias } = await setupInbound();
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({ arbeitgeber_ch: { host: 'arbeitgeber.ch', passwordEnc: { v: 1 }, verifiedAt: null } });
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{}] }));
    const verificationUrl = 'https://arbeitgeber.ch/verify/123';
    const text = `Verify your account. Your verification code is 123456. ${verificationUrl} https://arbeitgeber.ch/privacy`;
    await deliver({
      store,
      alias,
      raw: employerMail({ subject: 'Verify your account', text, authenticated: true }),
      sendCascade,
      classify: async () => ({
        category: 'verification', summaryIt: '', summaryCandidate: '', interviewWhen: '', requestedDocuments: [],
        // The proposed URL is verbatim and exact, but the second footer URL
        // makes the URL path ambiguous, so only the OTP can claim.
        verificationCode: '123456', verificationUrl, needsReply: false,
      }),
    });
    const [inbox] = store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => store.read(path)!);
    expect(inbox).toMatchObject({ portalVerificationHost: 'arbeitgeber.ch', verificationCode: '123456', verificationUrl, forwarded: { status: 'skipped', reason: 'portal_verification' } });
    expect(sendCascade).not.toHaveBeenCalled();
    const orderRef = store.db.collection('assisted_applications').doc(ORDER);
    expect(await claimedByPortalAccount(orderRef, {
      category: 'verification', verificationCode: '999999', verificationUrl: 'https://evil.example/altered',
    }, 'hr@arbeitgeber.ch', {
      authenticated: true, verificationAsked: true, linkAsked: true, text,
    })).toBe(false);
  });

  it('reads an HTML-only portal verification message and keeps its code for the waiting account', async () => {
    const { store, alias } = await setupInbound();
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({ career5_successfactors_eu: { host: 'career5.successfactors.eu', passwordEnc: { v: 1 }, verifiedAt: null } });
    const parsed = parseMimeMessage(htmlEmployerMail());
    expect(parsed.text).toContain('Mot de passe à usage unique');
    expect(parsed.text).toContain('482913');
    expect(parsed.text).toContain('https://career5.successfactors.eu/verify?code=482913&source=email');
    expect(parsed.text).not.toContain('ignore-me-482913');

    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{}] }));
    const { processed } = await deliver({
      store,
      alias,
      raw: htmlEmployerMail(),
      sendCascade,
      classify: async () => { throw new Error('codex_down'); },
    });
    expect(processed).toEqual({ ok: true, category: 'verification', forwarded: 'skipped' });
    const [inbox] = store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => store.read(path)!);
    expect(inbox).toMatchObject({ category: 'verification', classifiedBy: 'rules', verificationCode: '482913', forwarded: { status: 'skipped', reason: 'portal_verification' } });
    expect(sendCascade).not.toHaveBeenCalled();
  });

  it('keeps an unclaimed account verification message in the concierge', async () => {
    const verification = (url: string, code = '') => async () => ({ category: 'verification', summaryIt: '', summaryCandidate: '', interviewWhen: '', requestedDocuments: [], verificationCode: code, verificationUrl: url, needsReply: false });
    const mail = (text: string) => employerMail({ subject: 'Confirm your e-mail', text, authenticated: true });

    // A link on a sibling ATS tenant is still an account-verification message.
    const other = await setupInbound();
    await other.store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({ careers_arbeitgeber_ch: { host: 'careers.arbeitgeber.ch', passwordEnc: { v: 1 }, verifiedAt: null } });
    const sendOther = vi.fn(async () => ({ failed: [], sent: [{}] }));
    await deliver({ store: other.store, alias: other.alias, raw: mail('Confirm: https://login.other-ats.com/confirm?t=abc'), sendCascade: sendOther, classify: verification('https://login.other-ats.com/confirm?t=abc') });
    const [forwarded] = other.store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => other.store.read(path)!);
    expect(forwarded).toMatchObject({ verificationUrl: 'https://login.other-ats.com/confirm?t=abc', forwarded: { status: 'skipped', reason: 'account_verification' } });
    expect(sendOther).not.toHaveBeenCalled();

    // With no waiting account, a verification code remains in the concierge.
    const none = await setupInbound();
    await none.store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({ careers_arbeitgeber_ch: { host: 'careers.arbeitgeber.ch', passwordEnc: { v: 1 }, verifiedAt: 1000 } });
    const sendNone = vi.fn(async () => ({ failed: [], sent: [{}] }));
    await deliver({ store: none.store, alias: none.alias, raw: mail('Ihr Bestätigungscode lautet 482913'), sendCascade: sendNone, classify: verification('', '482913') });
    const [coded] = none.store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => none.store.read(path)!);
    expect(coded).toMatchObject({ verificationCode: '482913', forwarded: { status: 'skipped', reason: 'account_verification' } });
    expect(sendNone).not.toHaveBeenCalled();

    // A code from the employer's own domain while the order's sole account waits on its ATS host
    // (Federal Administration on career74.sapsf.eu, 2026-11-10): the runner consumes it, the
    // candidate does not receive it (owner instruction 2026-11-10).
    const sole = await setupInbound();
    await sole.store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({ jobs_other_portal_com: { host: 'jobs.other-portal.com', passwordEnc: { v: 1 }, verifiedAt: null, createdAt: 500 } });
    const sendSole = vi.fn(async () => ({ failed: [], sent: [{}] }));
    await deliver({ store: sole.store, alias: sole.alias, raw: mail('Ihr Bestätigungscode lautet 482913'), sendCascade: sendSole, classify: verification('', '482913') });
    const [claimed] = sole.store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => sole.store.read(path)!);
    expect(claimed).toMatchObject({ verificationCode: '482913', portalVerificationHost: 'jobs.other-portal.com', forwarded: { status: 'skipped', reason: 'portal_verification' } });
    expect(sendSole).not.toHaveBeenCalled();

    // Two unrelated accounts wait: the ambiguous code still stays in the concierge.
    const unrelated = await setupInbound();
    await unrelated.store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({
        jobs_other_portal_com: { host: 'jobs.other-portal.com', passwordEnc: { v: 1 }, verifiedAt: null },
        login_third_ats_com: { host: 'login.third-ats.com', passwordEnc: { v: 1 }, verifiedAt: null },
      });
    const sendUnrelated = vi.fn(async () => ({ failed: [], sent: [{}] }));
    await deliver({ store: unrelated.store, alias: unrelated.alias, raw: mail('Ihr Bestätigungscode lautet 482913'), sendCascade: sendUnrelated, classify: verification('', '482913') });
    const [unclaimed] = unrelated.store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => unrelated.store.read(path)!);
    expect(unclaimed).toMatchObject({ verificationCode: '482913', forwarded: { status: 'skipped', reason: 'account_verification' } });
    expect(sendUnrelated).not.toHaveBeenCalled();

    // A link on the waiting account's site is kept for the runner.
    const same = await setupInbound();
    await same.store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('accounts')
      .set({ careers_arbeitgeber_ch: { host: 'careers.arbeitgeber.ch', passwordEnc: { v: 1 }, verifiedAt: null } });
    const sendSame = vi.fn(async () => ({ failed: [], sent: [{}] }));
    await deliver({ store: same.store, alias: same.alias, raw: mail('Activate: https://careers.arbeitgeber.ch/activate?t=abc'), sendCascade: sendSame, classify: verification('https://careers.arbeitgeber.ch/activate?t=abc') });
    const [kept] = same.store.list(`assisted_applications/${ORDER}/inbox/`).map((path) => same.store.read(path)!);
    expect(kept.forwarded).toEqual({ status: 'skipped', reason: 'portal_verification' });
    expect(sendSame).not.toHaveBeenCalled();
  });

  it('drops unknown aliases and unauthenticated calls', async () => {
    const { store } = await setupInbound();
    const deps = { db: store.db, bucket: fakeBucket(), secret: SECRET, runKey: RUN_KEY, sendCascade: vi.fn(), classify: vi.fn() };
    expect(await handleAssistedApplicationInbound(request(employerMail(), `c-abcdefghjk@${ALIAS_DOMAIN}`), deps)).toMatchObject({
      status: 422, body: { matched: false, reason: 'unknown_alias' },
    });
    expect((await handleAssistedApplicationInbound(request(employerMail(), 'x', 'wrong'), deps)).status).toBe(403);
  });

  it('classifies common multilingual messages by rules', () => {
    expect(classifyByRules({ subject: 'Colloquio conoscitivo', text: '' })).toBe('interview_invite');
    expect(classifyByRules({ subject: 'Votre candidature', text: 'Malheureusement nous avons retenu un autre candidat.' })).toBe('rejection');
    expect(classifyByRules({ subject: 'Candidatura', text: 'Abbiamo ricevuto la sua candidatura.' })).toBe('auto_acknowledgement');
    expect(classifyByRules({ subject: 'Mot de passe à usage unique', text: 'Votre code est 482913.' })).toBe('verification');
    expect(classifyByRules({ subject: 'Hello', text: 'See attached', autoSubmitted: false })).toBe('other');
  });

  // Coop's SuccessFactors, 2026-10-03: the account's own mail is no receipt of the application.
  it('never takes a portal account confirmation for an acknowledgement of the application', () => {
    const coop = { subject: 'Registrierungsbestätigung Stellenportal der Coop-Gruppe', text: 'Vielen Dank für deine Registrierung auf dem Stellenportal der Coop-Gruppe.' };
    expect(correctedCategory('auto_acknowledgement', coop)).toBe('verification');
    expect(correctedCategory('auto_acknowledgement', { subject: 'Welcome', text: 'Your account has been created.' })).toBe('verification');
    expect(correctedCategory('auto_acknowledgement', { subject: 'Conferma di registrazione', text: 'Il tuo account è stato creato.' })).toBe('verification');
    expect(correctedCategory('auto_acknowledgement', { subject: "Confirmation d'inscription", text: 'Votre compte a été créé.' })).toBe('verification');
    // A receipt that also mentions the profile stays a receipt.
    expect(correctedCategory('auto_acknowledgement', { subject: 'Eingang Ihrer Bewerbung', text: 'Ihr Profil wurde erstellt und Ihre Bewerbung ist eingegangen.' })).toBe('auto_acknowledgement');
    expect(correctedCategory('auto_acknowledgement', { subject: 'Candidatura', text: 'Abbiamo ricevuto la sua candidatura.' })).toBe('auto_acknowledgement');
    // Other categories are left as they are.
    expect(correctedCategory('interview_invite', coop)).toBe('interview_invite');
    // Review of #11022: a receipt in the rules' own words stays a receipt; the rules' fallback is corrected too.
    expect(correctedCategory('auto_acknowledgement', { subject: 'Registration confirmation', text: 'Thank you for your application' })).toBe('auto_acknowledgement');
    expect(classifyByRules({ subject: 'Registrierungsbestätigung Stellenportal', text: 'Ihr Profil wurde erstellt.', autoSubmitted: true })).toBe('verification');
    expect(classifyByRules({ subject: 'Ihre Bewerbung', text: 'Vielen Dank, wir haben Ihre Bewerbung erhalten.', autoSubmitted: true })).toBe('auto_acknowledgement');
  });
});

describe('employer acknowledgement of a submit of unknown outcome', () => {
  // career-ops apply.md: an application is "sent" on the success page OR the confirmation e-mail.
  const ORDER_PATH = `assisted_applications/${ORDER}`;
  const GUARD_PATH = `${ORDER_PATH}/automation/submission`;
  const FLOW_PATH = `${ORDER_PATH}/automation/flow`;
  const classifyAs = (category: string) => async () => ({ category, summaryIt: '', summaryCandidate: '', interviewWhen: '', requestedDocuments: [], verificationCode: '', verificationUrl: '', needsReply: false });
  const ackMail = (id: string) => Buffer.from([`Message-ID: <synthetic-${id}@example.test>`, employerMail({ subject: 'Ihre Bewerbung', text: 'Wir haben Ihre Bewerbung erhalten.', auto: true }).toString('latin1')].join('\r\n'), 'latin1');

  /** By default: the portal's final click at 600, the run reported portal_ambiguous, Valerie holds the order. */
  async function ambiguousOrder({
    flow = { state: 'owner_takeover', round: 1, heldBy: ['portal_ambiguous'] },
    guard = { state: 'sending', channel: 'portal', startedAt: 500, clickedAt: 600 },
    draft = null,
  }: any = {}) {
    const { store, alias } = await setupInbound();
    const orderRef = store.db.collection('assisted_applications').doc(ORDER);
    await orderRef.set({ submissionStatus: 'ready_for_manual_submission' }, { merge: true });
    await orderRef.collection('automation').doc('flow').set(flow);
    await orderRef.collection('automation').doc('submission').set({ r1: guard });
    if (draft) await orderRef.collection('ai_drafts').doc('current').set(draft);
    const effects: any[] = [];
    const runEffect = async (context: any) => {
      effects.push(context.effect);
      return runAutomationEffect(context);
    };
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{}] }));
    let delivery = 0;
    const receive = async (category: string, { nowMs = 1000, db = store.db }: any = {}) => (
      await deliver({ store, alias, db, raw: ackMail(`${category}-${delivery++}`), classify: classifyAs(category), sendCascade, runEffect, nowMs })
    ).processed;
    return { store, effects, sendCascade, receive };
  }

  it('confirms an ambiguous portal submit on the automatic acknowledgement, once', async () => {
    const { store, effects, receive } = await ambiguousOrder();
    expect(await receive('auto_acknowledgement')).toEqual({ ok: true, category: 'auto_acknowledgement', forwarded: 'skipped', submissionConfirmed: true });
    expect(store.read(GUARD_PATH)!.r1).toMatchObject({ state: 'sent', channel: 'portal', sentAt: 600, confirmedBy: 'acknowledgement', confirmedAt: 1000 });
    expect(store.read(FLOW_PATH)).toMatchObject({ state: 'submitted', heldBy: [], submittedVia: 'portal' });
    expect(store.read(ORDER_PATH)).toMatchObject({ submissionStatus: 'submitted', automationState: 'submitted', automationDueAt: null });
    expect(effects).toEqual([{ type: 'mark_submitted' }]);
    const audit = store.list(`${ORDER_PATH}/events/`).map((path) => store.read(path));
    expect(audit.some((entry) => entry?.eventType === 'submit_acknowledged' && entry?.actor === 'employer_email' && entry?.fromState === 'owner_takeover')).toBe(true);

    // A second acknowledgement changes nothing.
    expect(await receive('auto_acknowledgement', { nowMs: 2000 })).toEqual({ ok: true, category: 'auto_acknowledgement', forwarded: 'skipped' });
    expect(store.read(GUARD_PATH)!.r1.confirmedAt).toBe(1000);
    expect(effects).toHaveLength(1);
  });

  it('does not write an employer receipt when the live flow no longer accepts the acknowledgement', async () => {
    const { store } = await ambiguousOrder();
    const originalTransaction = store.db.runTransaction.bind(store.db);
    const transaction = vi.spyOn(store.db, 'runTransaction').mockImplementation(async (callback: any) => {
      store.docs.set(FLOW_PATH, { ...store.read(FLOW_PATH), state: 'candidate_review' });
      return originalTransaction(callback);
    });

    try {
      await expect(confirmSubmissionByEmployer({
        db: store.db, orderId: ORDER, receivedAt: 700, nowMs: 1000, runEffect: async () => ({ ok: true }),
      })).resolves.toMatchObject({ ok: false, ignored: 'not_ambiguous_submit' });
      expect(store.read(GUARD_PATH)!.r1).toMatchObject({ state: 'sending', clickedAt: 600 });
      expect(store.read(GUARD_PATH)!.r1.receipt).toBeUndefined();
      expect(store.read(FLOW_PATH)!.state).toBe('candidate_review');
    } finally {
      transaction.mockRestore();
    }
  });

  it('rejects an employer receipt when a concurrent claim supersedes the confirmed attempt', async () => {
    const { store } = await ambiguousOrder({
      guard: { state: 'sending', channel: 'portal', attemptId: 'attempt-old', startedAt: 500, clickedAt: 600 },
    });
    const originalTransaction = store.db.runTransaction.bind(store.db);
    const transaction = vi.spyOn(store.db, 'runTransaction').mockImplementation(async (callback: any) => {
      const submission = store.read(GUARD_PATH)!;
      store.docs.set(GUARD_PATH, { ...submission, r1: { ...submission.r1, attemptId: 'attempt-new' } });
      return originalTransaction(callback);
    });

    try {
      await expect(confirmSubmissionByEmployer({
        db: store.db, orderId: ORDER, receivedAt: 700, nowMs: 1000, runEffect: async () => ({ ok: true }),
      })).rejects.toThrow('submission_attempt_superseded');
      expect(store.read(GUARD_PATH)!.r1).toMatchObject({ state: 'sending', attemptId: 'attempt-new' });
      expect(store.read(GUARD_PATH)!.r1.receipt).toBeUndefined();
      expect(store.read(FLOW_PATH)!.state).toBe('owner_takeover');
      expect(store.read(ORDER_PATH)!.submissionStatus).toBe('ready_for_manual_submission');
    } finally {
      transaction.mockRestore();
    }
  });

  it('confirms an ambiguous e-mail application on the employer’s reply and schedules its follow-ups', async () => {
    const { store, effects, receive } = await ambiguousOrder({
      flow: { state: 'owner_takeover', round: 1, heldBy: ['email_ambiguous'] },
      guard: { state: 'sending', channel: 'email', startedAt: 600, clickedAt: null },
      draft: { round: 1, channel: { type: 'email', email: 'jobs@employer.example' }, applicationEmail: { to: 'jobs@employer.example', subject: 'Bewerbung als Pflegefachfrau' } },
    });
    expect((await receive('interview_invite')).submissionConfirmed).toBe(true);
    expect(store.read(GUARD_PATH)!.r1).toMatchObject({ state: 'sent', channel: 'email', sentAt: 600, confirmedBy: 'acknowledgement' });
    expect(store.read(FLOW_PATH)).toMatchObject({ state: 'submitted', submittedVia: 'email' });
    expect(store.read(ORDER_PATH)).toMatchObject({ submissionStatus: 'submitted', followupDueAt: 600 + 7 * DAY_MS });
    expect(store.read(`${ORDER_PATH}/automation/followup`)).toMatchObject({ state: 'scheduled', to: 'jobs@employer.example', subject: 'Bewerbung als Pflegefachfrau', messageId: '', submittedAt: 600 });
    expect(effects).toEqual([{ type: 'mark_submitted' }]);
  });

  // Owner decision of 2026-10-04: the record follows the send. The runner wrote what it was sending on
  // the draft before the send (scripts/assisted-application/lib/submit.mjs `sentAttempt`).
  it('makes the runner’s record of the uncertain send the record of what left', async () => {
    const attempt = {
      at: 600, channel: 'email', packaging: 'separate', reason: 'default', ad: '', adCue: '', documentsGrouped: false, documentsReason: null,
      pages: null, bytes: null, letterRenderer: 'typst', letterKey: `assisted-application-uploads/${ORDER}/sent-r1-600-letter.pdf`,
      files: [{ kind: 'cv', name: 'CV_Luca_Bianchi.pdf', key: `assisted-application-uploads/${ORDER}/1-cv.pdf` }],
    };
    const { store, receive } = await ambiguousOrder({
      flow: { state: 'owner_takeover', round: 1, heldBy: ['email_ambiguous'] },
      guard: { state: 'sending', channel: 'email', startedAt: 600, clickedAt: null },
      draft: { round: 1, channel: { type: 'email', email: 'jobs@employer.example' }, applicationEmail: { to: 'jobs@employer.example', subject: 'Bewerbung als Pflegefachfrau' }, sentAttempt: attempt },
    });
    expect(await receive('auto_acknowledgement')).toMatchObject({ submissionConfirmed: true });
    expect(store.read(`${ORDER_PATH}/ai_drafts/current`)).toMatchObject({ sent: { ...attempt, confirmedBy: 'acknowledgement', confirmedAt: 1000 }, sentAttempt: null });
  });

  it('does not settle or forward an account verification or an unrelated message', async () => {
    for (const category of ['verification', 'other']) {
      const { store, effects, sendCascade, receive } = await ambiguousOrder();
      expect((await receive(category)).submissionConfirmed).toBeUndefined();
      expect(store.read(GUARD_PATH)!.r1).toEqual({ state: 'sending', channel: 'portal', startedAt: 500, clickedAt: 600 });
      expect(store.read(FLOW_PATH)!.state).toBe('owner_takeover');
      expect(store.read(ORDER_PATH)!.submissionStatus).toBe('ready_for_manual_submission');
      expect(effects).toEqual([]);
      expect(sendCascade).not.toHaveBeenCalled();
    }
  });

  it('never fires when nothing left: no final click, or a message older than the click', async () => {
    // The run died before pressing submit: an acknowledgement is about another application.
    const unclicked = await ambiguousOrder({ flow: { state: 'submitting', round: 1 }, guard: { state: 'sending', channel: 'portal', startedAt: 500, clickedAt: null } });
    expect((await unclicked.receive('auto_acknowledgement')).submissionConfirmed).toBeUndefined();
    expect(unclicked.store.read(GUARD_PATH)!.r1).toMatchObject({ state: 'sending', clickedAt: null });
    expect(unclicked.store.read(FLOW_PATH)!.state).toBe('submitting');
    expect(unclicked.effects).toEqual([]);

    // Received before the click (e.g. the portal account's welcome message, classified later).
    const early = await ambiguousOrder({ flow: { state: 'submitting', round: 1 }, guard: { state: 'sending', channel: 'portal', startedAt: 500, clickedAt: 1500 } });
    expect((await early.receive('auto_acknowledgement', { nowMs: 1000 })).submissionConfirmed).toBeUndefined();
    expect(early.store.read(GUARD_PATH)!.r1.state).toBe('sending');
    // After the click, a run still out is settled too.
    expect((await early.receive('auto_acknowledgement', { nowMs: 2000 })).submissionConfirmed).toBe(true);
    expect(early.store.read(FLOW_PATH)!.state).toBe('submitted');
    expect(early.store.read(GUARD_PATH)!.r1).toMatchObject({ state: 'sent', sentAt: 1500, confirmedAt: 2000 });
  });

  it('leaves a flow already submitted, and its guard, untouched', async () => {
    // e.g. the candidate confirmed it after a handoff: the guard still says "sending".
    const { store, effects, receive } = await ambiguousOrder({ flow: { state: 'submitted', round: 1 } });
    expect((await receive('auto_acknowledgement')).submissionConfirmed).toBeUndefined();
    expect(store.read(GUARD_PATH)!.r1).toEqual({ state: 'sending', channel: 'portal', startedAt: 500, clickedAt: 600 });
    expect(store.read(FLOW_PATH)!.state).toBe('submitted');
    expect(effects).toEqual([]);
  });

  it('keeps the message processed when the settlement fails, and settles on the employer’s next message', async () => {
    const { store, effects, sendCascade, receive } = await ambiguousOrder();
    let failFlow = true;
    // Fail the flow settlement itself, independently of inbox/projection transactions.
    const flaky = {
      ...store.db,
      runTransaction: async (callback: any) => store.db.runTransaction((tx: any) => callback({
        ...tx,
        get: async (ref: any) => {
          if (ref.path === FLOW_PATH && failFlow) {
            failFlow = false;
            throw new Error('transaction aborted');
          }
          return tx.get(ref);
        },
      })),
    };
    expect(await receive('auto_acknowledgement', { db: flaky })).toEqual({ ok: true, category: 'auto_acknowledgement', forwarded: 'skipped' });
    expect(store.read(GUARD_PATH)!.r1).toMatchObject({ state: 'sending', clickedAt: 600 });
    expect(store.read(GUARD_PATH)!.r1.receipt).toBeUndefined();
    expect(store.read(FLOW_PATH)!.state).toBe('owner_takeover');
    expect(effects).toEqual([]);

    expect((await receive('rejection', { nowMs: 2000 })).submissionConfirmed).toBe(true);
    expect(store.read(FLOW_PATH)!.state).toBe('submitted');
    expect(store.read(GUARD_PATH)!.r1).toMatchObject({ state: 'sent', sentAt: 600, confirmedAt: 2000 });
    expect(store.read(GUARD_PATH)!.r1.receipt).toMatchObject({
      orderId: ORDER,
      round: 1,
      attemptId: 'ack-2000',
      channel: 'portal',
      proofKind: 'employer_acknowledgement',
      observedAt: 2000,
    });
    expect(effects).toEqual([{ type: 'mark_submitted' }]);
    expect(sendCascade).toHaveBeenCalledTimes(1);
  });
});


it('commits inbox processing and employer response in one transaction and keeps duplicate delivery inert', async () => {
  const { store, alias } = await setupInbound();
  const batches: string[][] = [];
  const original = store.db.runTransaction.bind(store.db);
  const db = { ...store.db, runTransaction: (fn: any) => original((tx: any) => {
    const writes: string[] = []; batches.push(writes);
    return fn({ ...tx, set: (ref: any, data: any, options: any) => { writes.push(ref.path); return tx.set(ref, data, options); } });
  }) };
  const classify = vi.fn(async () => ({ category: 'auto_acknowledgement', summaryIt: 'Ricezione confermata.', summaryCandidate: 'Received.', interviewWhen: '', requestedDocuments: [], verificationCode: '', verificationUrl: '', needsReply: false }));
  const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
  const { messageId, bucket } = await deliver({ db, store, alias, raw: employerMail({ subject: 'Application received', text: 'We have received your application and are reviewing it.' }), classify, sendCascade, nowMs: 5000 });
  const orderPath = `assisted_applications/${ORDER}`;
  const inboxPath = `${orderPath}/inbox/${messageId}`;
  expect(batches.some(paths => paths.includes(orderPath) && paths.includes(inboxPath))).toBe(true);
  expect(store.read(orderPath)?.employerResponse).toMatchObject({ category: 'auto_acknowledgement', receivedAt: 5000, needsReply: false });
  expect(store.read(orderPath)?.employerResponseTimeline).toEqual([{ category: 'auto_acknowledgement', receivedAt: 5000, needsReply: false, messageId }]);
  expect(await processAssistedApplicationInbound({ db, bucket, orderId: ORDER, messageId, runKey: RUN_KEY, classify, sendCascade, nowMs: 6000 })).toEqual({ ok: true, skipped: true });
  expect(sendCascade).not.toHaveBeenCalled();
});

it('keeps UTF-8 and the full long employer text in a wrapping forwarded email', async () => {
  const { store, alias } = await setupInbound();
  const text = 'Könnten Sie bestätigen, welche Dokumente eingegangen sind? Réception confirmée — documenti ricevuti. Grüße. ' + 'https://example.test/' + 'long-path'.repeat(50);
  const raw = Buffer.from(['From: HR <hr@example.test>', 'Subject: Documents received', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(text).toString('base64')].join('\r\n'));
  const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
  await deliver({ store, alias, raw, sendCascade, classify: async () => ({ category: 'question', summaryCandidate: '', needsReply: true }) });
  const payload = (sendCascade.mock.calls as any)[0][0][0].payload;
  expect(payload.text).toContain(text);
  expect(payload.html).toContain('overflow-wrap:anywhere');
  expect(payload.html).toContain('word-break:break-word');
  expect(payload.html).toContain('Réception confirmée');
  expect(payload.replyTo).toBe('hr@example.test');
});

it('keeps HTML-only HTTPS links clickable and uses the authenticated original Reply-To', async () => {
  const { store, alias } = await setupInbound();
  const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
  const { processed } = await deliver({
    store,
    alias,
    raw: htmlEmployerLinkMail(),
    sendCascade,
    classify: async () => ({ category: 'documents_request', summaryCandidate: 'Invia i documenti richiesti.', needsReply: true }),
  });

  expect(processed).toMatchObject({ ok: true, category: 'documents_request', forwarded: 'sent' });
  const payload = (sendCascade.mock.calls as any)[0][0][0].payload;
  expect(payload.replyTo).toBe('team@employer.example');
  expect(payload.text).toContain('Apri il portale https://careers.example.test/application?id=abc&source=email');
  expect(payload.html).toContain('Apri il portale <a href="https://careers.example.test/application?id=abc&amp;source=email"');
  expect(payload.html).toContain('overflow-wrap:anywhere;word-break:break-all');
});


it('does not recreate a purged inbox or reply projection if retention finishes during forwarding', async () => {
  const { store, alias } = await setupInbound();
  const classify = async () => ({ category: 'question', needsReply: true });
  const sendCascade = async () => {
    await store.db.collection('assisted_applications').doc(ORDER).set({
      retentionPurgedAt: 6000,
      employerResponse: null,
      employerReplies: 0,
      lastEmployerReplyAt: null,
      lastEmployerReplyCategory: null,
    }, { merge: true });
    for (const path of store.list(`assisted_applications/${ORDER}/inbox/`)) store.docs.delete(path);
    return { failed: [], sent: [{ provider: 'maileroo' }] };
  };
  await deliver({ store, alias, raw: employerMail({ subject: 'Availability', text: 'Could you confirm whether you are available in January?' }), classify, sendCascade, nowMs: 5000 });
  expect(store.list(`assisted_applications/${ORDER}/inbox/`)).toEqual([]);
  expect(store.read(`assisted_applications/${ORDER}`)?.employerResponse).toBeNull();
});

it.each(['drafting', 'regenerating', 'owner_review', 'candidate_review'])(
  'holds non-system ATS emails in owner_review and never forwards them to the candidate during %s',
  async (flowState) => {
    const { store, alias } = await setupInbound();
    await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({
      state: flowState, round: 1, heldBy: [],
    });
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
    const classify = async () => ({
      category: 'question',
      summaryCandidate: 'Conferma il tuo profilo sul portale.',
      needsReply: true,
    });
    const raw = employerMail({
      subject: 'Complete your candidate profile',
      text: 'Please sign in to your candidate portal profile to continue.',
    });
    const { processed } = await deliver({ store, alias, raw, classify, sendCascade, nowMs: 5000 });

    expect(processed).toMatchObject({ ok: true, category: 'question', forwarded: 'skipped' });
    expect(sendCascade).not.toHaveBeenCalled();
    const inboxPath = store.list(`assisted_applications/${ORDER}/inbox/`)[0];
    expect(store.read(inboxPath)).toMatchObject({
      candidateForwardAllowed: false,
      ownerReviewRequired: true,
      ownerReviewStatus: 'pending',
      forwardDelivery: { status: 'skipped', reason: 'owner_review' },
    });
  },
);

it('resumes candidate forwarding once automation/flow reaches submitted', async () => {
  const { store, alias } = await setupInbound();
  await store.db.collection('assisted_applications').doc(ORDER).collection('automation').doc('flow').set({
    state: 'submitted', round: 1, heldBy: [],
  });
  const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] }));
  const classify = async () => ({
    category: 'question',
    summaryCandidate: 'L’azienda chiede la tua disponibilità per un colloquio.',
    needsReply: true,
  });
  const raw = employerMail({
    subject: 'Availability check',
    text: 'Could you share your availability for next week?',
  });
  const { processed } = await deliver({ store, alias, raw, classify, sendCascade, nowMs: 5000 });

  expect(processed).toMatchObject({ ok: true, category: 'question', forwarded: 'sent' });
  expect(sendCascade).toHaveBeenCalledOnce();
});
