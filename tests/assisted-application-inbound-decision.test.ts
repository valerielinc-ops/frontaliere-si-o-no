import { beforeEach, describe, expect, it, vi } from 'vitest';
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
const { needsSecondLook, secondLookCategory, settlesOrder, inboundDecisionText } = await import('../functions/src/assistedApplicationInboundDecision.js');
const { resetDecisionModelState } = await import('../functions/src/lib/decisionModel.js');

// Names, addresses and texts here are invented.
const answer = (category: string | null, confidence = 0.96) => ({
  category: category ? { answer: category, confidence, provider: 'openai' } : { answer: null, reason: 'below_threshold' },
});

describe('when the model takes a second look', () => {
  it('looks only at `other` and at a classifier that disagrees with the rules', () => {
    expect(needsSecondLook({ category: 'other' }, { category: 'other' })).toBe(true);
    expect(needsSecondLook({ category: 'rejection' }, { category: 'other' })).toBe(true);
    expect(needsSecondLook({ category: 'rejection' }, { category: 'rejection' })).toBe(false);
    expect(needsSecondLook({ category: 'interview_invite' }, { category: 'interview_invite' })).toBe(false);
  });

  it('is not even asked when today’s answer is settled', async () => {
    const decide = vi.fn(async () => answer('offer'));
    expect(await secondLookCategory({ message: { subject: 's', text: 't' }, classification: { category: 'rejection' }, rules: { category: 'rejection' }, authenticated: true }, { decide })).toBeNull();
    expect(decide).not.toHaveBeenCalled();
  });

  it('changes the category only on a new, clear answer', async () => {
    const base = { message: { subject: 's', text: 't' }, classification: { category: 'other' }, rules: { category: 'other' }, authenticated: true };
    expect(await secondLookCategory(base, { decide: async () => answer('rejection') })).toMatchObject({ category: 'rejection', provider: 'openai' });
    expect(await secondLookCategory(base, { decide: async () => answer(null) })).toBeNull();
    expect(await secondLookCategory(base, { decide: async () => answer('other') })).toBeNull();
    expect(await secondLookCategory(base, { decide: async () => { throw new Error('boom'); } })).toBeNull();
  });

  it('never turns a message into a receipt for a sender that is not authenticated', async () => {
    const base = { message: { subject: 's', text: 't' }, classification: { category: 'other' }, rules: { category: 'other' } };
    expect(await secondLookCategory({ ...base, authenticated: false }, { decide: async () => answer('auto_acknowledgement', 0.99) })).toBeNull();
    expect(await secondLookCategory({ ...base, authenticated: true }, { decide: async () => answer('auto_acknowledgement', 0.99) })).toMatchObject({ category: 'auto_acknowledgement' });
    expect(await secondLookCategory({ ...base, authenticated: false }, { decide: async () => answer('rejection') })).toMatchObject({ category: 'rejection' });
  });

  it('sends subject and text without the sender, cut to the limit, and asks the use `inbox` with the measured question', async () => {
    const decide = vi.fn(async () => answer(null));
    await secondLookCategory({
      message: { subject: 'Ihre Bewerbung', text: 'x'.repeat(10_000), headers: [['to', 'Anna Beispiel <anna.beispiel.k3j2@alias.example.test>']], from: 'HR <hr@employer.example>' },
      classification: { category: 'other' }, rules: { category: 'other' }, authenticated: true, orderId: 'order_1', locale: 'de',
      loadKnown: async () => ({ order: { applicantName: 'Anna Beispiel', candidateAlias: { address: 'anna.beispiel.k3j2@alias.example.test' } }, profile: { lastName: 'Beispielmann' } }),
    }, { decide });
    const input = (decide.mock.calls as any)[0][0];
    expect(input.use).toBe('inbox');
    expect(input.questions[0].name).toBe('category');
    expect(input.ref).toBe('order_1');
    expect(input.text.length).toBeLessThanOrEqual(7_500);
    expect(input.text).not.toContain('employer.example');
    expect(input.rules).toEqual({ category: 'other' });
    const known = JSON.stringify(await input.known());
    expect(known).toContain('Beispielmann');
    expect(known).toContain('anna.beispiel.k3j2');
    expect(inboundDecisionText({ subject: 'a', text: 'b' })).toBe('Subject: a\n\nb');
  });

  it('lets a category only the model gave settle nothing', () => {
    expect(settlesOrder({ modelCategory: 'rejection', recordedCategory: 'rejection', rulesCategory: 'other' })).toBe(false);
    expect(settlesOrder({ modelCategory: 'rejection', recordedCategory: 'rejection', rulesCategory: 'rejection' })).toBe(true);
    expect(settlesOrder({ modelCategory: undefined, recordedCategory: 'offer', rulesCategory: 'other' })).toBe(true);
  });
});

// ── the whole path, with the real model module and a stubbed provider ───────────────────────────
const ORDER = 'order_DECISION1';
const ORDER_PATH = `assisted_applications/${ORDER}`;
const RUN_KEY = Buffer.alloc(32, 7).toString('base64');
const SECRET = 'worker-secret';
const cf = () => ({ async createRule() { return 'rule-1'; }, async deleteRule() {} });

function fakeBucket() {
  const files = new Map<string, string>();
  return {
    file: (key: string) => ({
      async save(content: string) { files.set(key, String(content)); },
      async getMetadata() { return [{ generation: '1' }]; },
      async delete() { files.delete(key); },
      async download() { return [Buffer.from(files.get(key) || '')]; },
    }),
  };
}

const mail = (text: string, headers: string[] = []) => Buffer.from([
  'From: Recruiting <hr@employer.example>',
  `Subject: =?utf-8?B?${Buffer.from('Aggiornamento', 'utf8').toString('base64')}?=`,
  ...headers,
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from(text, 'utf8').toString('base64'),
  '',
].join('\r\n'), 'latin1');

// A message today's rules and classifier both leave as `other`.
const NEUTRAL = 'Gentile candidata, la informiamo che il dossier resta in lavorazione presso il nostro team.';

async function deliver({ mode, choice = 'rejection', confidence = 0.97, headers = [] as string[], shadow = [] as any[] }: any) {
  const store = createMemoryFirestore({
    [ORDER_PATH]: { paymentStatus: 'paid', locale: 'it', companyName: 'Muster AG', jobTitle: 'Testrolle', applicantName: 'Anna Beispiel', applicantEmail: 'candidate@example.test' },
  });
  const alias = await ensureOrderAlias({ db: store.db, orderId: ORDER, cf: cf() });
  const bucket = fakeBucket();
  const req = {
    method: 'POST',
    rawBody: mail(NEUTRAL, headers),
    get: (name: string) => ({ 'x-stop-secret': SECRET, 'x-envelope-to': alias.address } as Record<string, string>)[name],
  };
  const accepted = await handleAssistedApplicationInbound(req, { db: store.db, bucket, secret: SECRET, runKey: RUN_KEY, now: () => 1000, nowMs: 1000 });
  const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ answers: [{ name: 'category', choice, confidence }] }) }));
  const processed = await processAssistedApplicationInbound({
    db: store.db, bucket, orderId: ORDER, messageId: accepted.body.accepted, runKey: RUN_KEY, nowMs: 1000,
    classify: async () => ({ category: 'other' }),
    sendCascade: vi.fn(async () => ({ failed: [], sent: [{ provider: 'maileroo' }] })),
    decisionDeps: {
      config: { DECISION_USE_INBOX: mode, DECISION_API_ENABLED: '1', DECISION_API_KEY: 'test-key' },
      readRemote: async () => '',
      fetchImpl,
      shadowSink: async (records: any[]) => { shadow.push(...records); },
    },
  });
  return { processed, inbox: store.read(`${ORDER_PATH}/inbox/${accepted.body.accepted}`)!, fetchImpl, shadow };
}

describe('the inbox use through processAssistedApplicationInbound', () => {
  beforeEach(() => { resetDecisionModelState(); });

  it('off: identical to today, and the model is never asked', async () => {
    const { processed, inbox, fetchImpl } = await deliver({ mode: 'off' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(processed.category).toBe('other');
    expect(inbox.category).toBe('other');
    expect(inbox.decisionModelCategory).toBeUndefined();
  });

  it('shadow: identical to today, plus the record next to today’s category', async () => {
    const shadow: any[] = [];
    const { processed, inbox, fetchImpl } = await deliver({ mode: 'shadow', shadow });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(processed.category).toBe('other');
    expect(inbox.category).toBe('other');
    expect(inbox.decisionModelCategory).toBeUndefined();
    expect(shadow).toHaveLength(1);
    expect(shadow[0]).toMatchObject({ use: 'inbox', question: 'category', rules_outcome: 'other', model_outcome: 'rejection', provider: 'openai', ref: ORDER });
    expect(JSON.stringify(shadow)).not.toContain('dossier');
  });

  it('on: the category follows the model above the threshold, and settles nothing by itself', async () => {
    const { processed, inbox } = await deliver({ mode: 'on', choice: 'rejection' });
    expect(processed.category).toBe('rejection');
    expect(inbox.category).toBe('rejection');
    expect(inbox.decisionModelCategory).toBe('rejection');
    expect(inbox.correlationStatus).toBe('unknown');
    expect(processed.submissionConfirmed).toBeUndefined();
  });

  it('on: a doubt below the threshold keeps today’s category', async () => {
    const { inbox } = await deliver({ mode: 'on', choice: 'rejection', confidence: 0.6 });
    expect(inbox.category).toBe('other');
  });

  it('on: a model that calls an unauthenticated message a receipt changes nothing', async () => {
    const { inbox } = await deliver({ mode: 'on', choice: 'auto_acknowledgement', confidence: 0.99 });
    expect(inbox.category).toBe('other');
    expect(inbox.automaticApplicationReceipt).toBeUndefined();
  });
});
