// A posting's open list is one requested document (functions/src/assistedApplicationExtraDocuments.js
// groupGenericDocuments). Real case of 2026-12: «dossier completi (curriculum vitae, attestati, certificati, ecc.)»
// became two mandatory documents, and a candidate who had one language certificate waited for ever.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const {
  currentDocumentHolds, documentFilesOf, documentsView, enclosedDocumentLabels, extraDocumentsToSend, mergeRequiredDocuments,
  openRequiredDocuments, requiredDocumentById, requiredDocumentsFor, requiredDocumentsFromRequirements,
}: any = await import('../functions/src/assistedApplicationExtraDocuments.js');
const { genericDocumentFamily }: any = await import('../functions/src/lib/assistedApplicationDocumentKind.js');
const { CANDIDATE_REMINDER_BEFORE_MS, CANDIDATE_REVIEW_MS, transition }: any = await import('../functions/src/assistedApplicationFlow.js');
const { runAutomationSweep }: any = await import('../functions/src/assistedApplicationAutomation.js');
const { runAutomationEffect }: any = await import('../functions/src/assistedApplicationAutomationEffects.js');
const { handleAutomationAdminAction, loadAutomationForAdmin }: any = await import('../functions/src/assistedApplicationAutomationAdmin.js');
const { handleAssistedApplicationReview }: any = await import('../functions/src/assistedApplicationReview.js');
const { mintReviewToken }: any = await import('../functions/src/assistedApplicationReviewToken.js');
const { postalPacketSources }: any = await import('../functions/src/assistedApplicationPostalPacket.js');

const ORDER = 'order_GROUP1';
const BASE = `assisted_applications/${ORDER}`;
const SECRET = 'g'.repeat(40);
const HOUR = 3_600_000;
const NOW = Date.now();
const QUOTE = 'dossier completi (curriculum vitae, attestati, certificati, ecc.)';
const key = (name: string) => `assisted-application-uploads/${ORDER}/${name}`;
const file = (slot: string, n = 1, extra: Record<string, unknown> = {}) => ({
  key: key(`doc-${slot}-${n}-0a1b2c3${n}.pdf`), name: `${slot}-${n}.pdf`, size: 1000 + n, detectedType: 'pdf', uploadedAt: NOW - 20 * HOUR, clientCheck: { verdict: 'unreadable' }, ...extra,
});
const entry = (label: string, kind: string, quote = QUOTE, extra: Record<string, unknown> = {}) => ({
  id: label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_'), label, kind, keywords: [label], required: true, quote, ...extra,
});
const REAL = [entry('attestati', 'certificate'), entry('certificati', 'certificate')];
const draftOf = (requiredDocuments: any[], extra: Record<string, unknown> = {}) => ({
  status: 'ready', round: 1, questions: [], requiredDocuments, factCheck: { ok: true, unsupported: [] },
  job: { source: 'job_detail', title: 'Impiegata', applyUrl: 'https://jobs.lever.co/x/1/apply' },
  channel: { type: 'lever', label: 'Lever', applyUrl: 'https://jobs.lever.co/x/1/apply' },
  coverLetter: { subject: 'Candidatura', text: 'Testo' }, ...extra,
});
const idsOf = (documents: any[]) => requiredDocumentsFor(draftOf(documents), null).map(({ id, required }: any) => `${id}${required ? '' : '?'}`);

describe('which entries are one document', () => {
  it('reads the general entries of one list as one requirement, in the four languages', () => {
    expect(requiredDocumentsFor({ requiredDocuments: REAL }, null)).toEqual([{
      id: 'attestati', label: 'attestati, certificati', kind: 'certificate', keywords: ['attestati', 'certificati'], required: true, quote: QUOTE, absorbedIds: ['certificati'],
    }]);
    for (const labels of [['Zeugnisse', 'Zertifikate'], ['attestations', 'certificats'], ['certificates', 'attestations'], ['copie di attestati', 'eventuali certificati'], ['Attestati', 'certificati', 'certificazioni']]) {
      const quote = `dossier: ${labels.join(', ')}, ecc.`;
      expect(idsOf(labels.map((label) => entry(label, 'certificate', quote)))).toHaveLength(1);
    }
    // One quote can be a piece of the other.
    expect(idsOf([entry('attestati', 'certificate'), entry('certificati', 'certificate', 'attestati, certificati')])).toEqual(['attestati']);
  });

  // Labels and kinds of real orders (2026-12), by how the requirements pass read them.
  it.each([
    ['study and work certificates', [['certificati di studio', 'certificate'], ['certificati di lavoro', 'reference']]],
    ['study certificates read as a diploma', [['certificati di studio', 'diploma'], ['certificati di lavoro', 'reference']]],
    ['study certificates read as school reports', [['certificati di studio', 'school_report'], ['certificati di lavoro', 'reference']]],
    ['work references and diplomas', [['Zeugnisse', 'reference'], ['Diplome', 'diploma']]],
    ['references and degree certificates', [['references', 'reference'], ['degree certificates', 'diploma']]],
    ['work references and general certificates', [['Zeugnisse', 'reference'], ['Zertifikate', 'certificate']]],
    ['three driver documents', [['extrait du casier conducteur', 'other'], ['carte de qualification de conducteur', 'certificate'], ['permis de conduire', 'identity']]],
    ['a given school\'s diploma', [['diploma SUPSI', 'diploma'], ['certificati', 'certificate']]],
    ['one diploma', [['diploma', 'diploma'], ['certificati', 'certificate']]],
    ['one French diploma', [['diplôme', 'diploma'], ['certificats', 'certificate']]],
    ['school reports of three years', [['Bulletins des trois dernières années', 'school_report'], ['certificats', 'certificate']]],
    ['two tests', [['test EVA', 'aptitude_test'], ['test GRI', 'aptitude_test']]],
    ['a register extract', [['estratto del casellario giudiziale', 'certificate'], ['certificati', 'certificate']]],
    ['a language certificate', [['certificato di lingua tedesca', 'certificate'], ['attestati', 'certificate']]],
  ])('keeps apart: %s', (_name, pairs) => {
    const quote = `allegare ${pairs.map(([label]) => label).join(', ')}`;
    const documents = pairs.map(([label, kind]) => entry(label, kind, quote));
    expect(requiredDocumentsFor({ requiredDocuments: documents }, null).map(({ id, required, absorbedIds }: any) => ({ id, required, absorbedIds })))
      .toEqual(documents.map(({ id }) => ({ id, required: true, absorbedIds: undefined })));
  });

  it('keeps apart two general entries of different passages, or without a quote', () => {
    expect(idsOf([entry('attestati', 'certificate', 'Inviare gli attestati'), entry('certificati', 'certificate', 'Al colloquio portare i certificati')])).toEqual(['attestati', 'certificati']);
    expect(idsOf([entry('attestati', 'certificate', ''), entry('certificati', 'certificate', '')])).toEqual(['attestati', 'certificati']);
  });

  it('asks for the diplomas, and for the general certificates next to them only if there are any', () => {
    const quote = 'CV, diplomi, certificati e attestati di lavoro';
    const documents = [entry('diplomi', 'diploma', quote), entry('certificati', 'certificate', quote), entry('attestati di lavoro', 'reference', quote)];
    expect(idsOf(documents)).toEqual(['diplomi', 'certificati?', 'attestati_di_lavoro']);
    const draft = draftOf(documents);
    const references = { attestati_di_lavoro: { files: [file('attestati_di_lavoro')] } };
    // Only the diploma: nothing else to give. Only a certificate: the title asked for is still missing.
    expect(openRequiredDocuments(draft, { ...references, diplomi: { files: [file('diplomi')] } })).toEqual([]);
    expect(openRequiredDocuments(draft, { ...references, certificati: { files: [file('certificati')] } })).toEqual(['diplomi']);
    // A mandatory field of the live form for the certificates is a request of its own.
    expect(idsOf(mergeRequiredDocuments(documents, [{ id: 'form_certificati', label: 'Certificati', kind: 'certificate', required: true }]))).toEqual(['diplomi', 'certificati', 'attestati_di_lavoro']);
    expect(idsOf(mergeRequiredDocuments(documents, [{ id: 'form_certificati', label: 'Certificati', kind: 'certificate', required: false }]))).toEqual(['diplomi', 'certificati?', 'attestati_di_lavoro']);
    // In another passage they are a request of their own.
    expect(idsOf([entry('diplomi', 'diploma', 'allegare i diplomi'), entry('certificati', 'certificate', 'i certificati si consegnano con il CV')])).toEqual(['diplomi', 'certificati']);
  });

  it('reads the family from the label, and the kind can only take it out', () => {
    expect(genericDocumentFamily('certificati', 'certificate')).toBe('certificate');
    expect(genericDocumentFamily('certificati', 'other')).toBe('certificate');
    expect(genericDocumentFamily('certificati', 'reference')).toBeNull();
    expect(genericDocumentFamily('Zeugnisse', 'other')).toBeNull();
    expect(genericDocumentFamily('Diplome', 'diploma')).toBe('diploma');
    expect(genericDocumentFamily('certificato', 'certificate')).toBeNull();
    expect(genericDocumentFamily('e', 'certificate')).toBeNull();
    expect(genericDocumentFamily('', 'certificate')).toBeNull();
  });

  it('leaves the draft as the posting words it, and the owner\'s own list as the owner wrote it', () => {
    const requirements = { requestedDocuments: REAL.map(({ label, ...item }) => ({ ...item, document: label })) };
    expect(requiredDocumentsFromRequirements(requirements).map(({ id }: any) => id)).toEqual(['attestati', 'certificati']);
    // The live form names one of the two: still one request.
    const merged = mergeRequiredDocuments(REAL, [{ id: 'portal_certificati', label: 'Certificati', kind: 'certificate', required: true }]);
    expect(idsOf(merged)).toEqual(['attestati']);
    const curated = { requestedDocumentsOverride: true, requestedDocuments: REAL };
    expect(requiredDocumentsFor({}, curated).map(({ id, required }: any) => ({ id, required }))).toEqual([{ id: 'attestati', required: true }, { id: 'certificati', required: true }]);
    expect(openRequiredDocuments({}, { attestati: { files: [file('attestati')] } }, curated)).toEqual(['certificati']);
  });
});

describe('files given before and after', () => {
  const draft = draftOf([...REAL, entry('certificati di lavoro', 'reference')]);

  it.each([['attestati'], ['certificati']])('counts a file stored under «%s», shows it and sends it once', (slot) => {
    const flow = { documents: { [slot]: { files: [file(slot)] } } };
    expect(openRequiredDocuments(draft, flow.documents, flow)).toEqual(['certificati_di_lavoro']);
    const [view] = documentsView(draft, flow);
    expect(view).toMatchObject({ id: 'attestati', label: 'attestati, certificati' });
    expect(view.files.map(({ name }: any) => name)).toEqual([`${slot}-1.pdf`]);
    expect(extraDocumentsToSend(draft, flow, ORDER)).toEqual([
      { id: 'attestati', slot: 'extra_1', label: 'attestati, certificati', kind: 'certificate', keywords: ['attestati', 'certificati'], files: [file(slot)] },
    ]);
    expect(enclosedDocumentLabels(draft, flow, ORDER)).toEqual(['attestati, certificati']);
  });

  it('sends the files of both entries, the same paper given twice once, and moves no later slot', () => {
    const twice = file('certificati', 3, { name: 'attestati-1.pdf', size: 1001 });
    const flow = { documents: {
      attestati: { files: [1, 2, 3, 4, 5].map((n) => file('attestati', n)) },
      certificati: { files: [file('certificati', 1), file('certificati', 2), twice] },
      certificati_di_lavoro: { files: [file('certificati_di_lavoro')] },
    } };
    const [group, references] = extraDocumentsToSend(draft, flow, ORDER);
    expect(group.files).toHaveLength(7);
    expect(new Set(group.files.map((item: any) => item.key)).size).toBe(7);
    expect(references).toMatchObject({ id: 'certificati_di_lavoro', slot: 'extra_3' });
    // Nothing is hidden from the candidate, who can take either copy away.
    expect(documentsView(draft, flow)[0].files).toHaveLength(8);
    const sources = postalPacketSources({ order: { cvStorageKey: key('cv.pdf') }, orderId: ORDER, draft, flow: { ...flow, postalSubmission: { enabled: true } } });
    expect(sources.missingDocuments).toEqual([]);
    // The seven of the group and the work reference.
    expect(sources.documents.filter((item: any) => item.documentId === 'attestati')).toHaveLength(7);
    expect(sources.documents).toHaveLength(8);
  });

  it('still refuses a file of another order or of another document', () => {
    const [group] = requiredDocumentsFor(draft, null);
    const flow = { documents: { certificati: { files: [
      { ...file('certificati'), key: 'assisted-application-uploads/other/doc-certificati-1-0a1b2c31.pdf' }, file('certificati_di_lavoro'), file('certificati'),
    ] } } };
    expect(documentFilesOf(flow, ORDER, group).map((item: any) => item.key)).toEqual([file('certificati').key]);
  });

  it('names an older hold as the draft names it now', () => {
    expect(currentDocumentHolds(['question:q', 'document:certificati', 'document:attestati', 'document:unknown'], draft, null))
      .toEqual(['question:q', 'document:attestati', 'document:unknown']);
    expect(requiredDocumentById(draft, null, 'certificati')?.id).toBe('attestati');
    expect(requiredDocumentById(draft, null, '')).toBeNull();
  });
});

describe('orders already held', () => {
  const draft = draftOf(REAL);
  const held = (extra: Record<string, unknown> = {}) => ({
    state: 'candidate_review', round: 1, shownRounds: [1], answers: {}, heldBy: ['document:certificati'], heldSince: NOW - 20 * HOUR, heldNudges: 0,
    reminderAt: NOW + 4 * HOUR, deadlineAt: null, documents: { attestati: { files: [file('attestati')] } }, ...extra,
  });
  const tick = (flow: any, event: any = { type: 'tick' }, nowMs = NOW) => transition(flow, event, { draft, documents: flow.documents, nowMs });

  function setup(flow: any, order: Record<string, unknown> = {}) {
    const store = createMemoryFirestore({
      [BASE]: { orderId: ORDER, paymentStatus: 'paid', submissionStatus: 'in_progress', automationState: flow.state, automationDueAt: flow.reminderAt,
        cvStorageKey: key('cv.pdf'), jobTitle: 'Impiegata', companyName: 'Esempio SA', locale: 'it', applicantName: 'Anna Prova', applicantEmail: 'candidate@example.test', ...order },
      [`${BASE}/automation/flow`]: flow,
      [`${BASE}/ai_drafts/current`]: draft,
    });
    const sent: string[] = [];
    const runEffect = vi.fn(async (context: any) => (context.effect.type === 'email'
      ? runAutomationEffect(context, { getSecret: async () => SECRET, sendNotification: async ({ key: name }: any) => { sent.push(name); return { ok: true, key: name }; } })
      : { ok: true }));
    return { store, sent, runEffect, flow: () => store.read(`${BASE}/automation/flow`)!, order: () => store.read(BASE)! };
  }

  it('releases the review on a tick: no hold, the 12 h clock, the page link once and no reminder of the document', () => {
    const released = tick(held());
    expect(released.flow).toMatchObject({ state: 'candidate_review', heldBy: [], heldSince: null, deadlineAt: NOW + CANDIDATE_REVIEW_MS, reminderAt: NOW + CANDIDATE_REVIEW_MS - CANDIDATE_REMINDER_BEFORE_MS });
    expect(released.effects).toEqual([{ type: 'email', kind: 'candidate_review', held: false, round: 1 }]);
    // Also with its reminder due, and with the file under the entry that held.
    expect(tick(held({ reminderAt: NOW - 1 })).effects).toEqual(released.effects);
    expect(tick(held({ heldBy: ['document:attestati'], documents: { certificati: { files: [file('certificati')] } } })).flow).toMatchObject({ heldBy: [], deadlineAt: NOW + CANDIDATE_REVIEW_MS });
  });

  it('keeps one hold while no file is given', () => {
    const waiting = tick(held({ heldBy: ['document:attestati', 'document:certificati'], documents: {} }));
    expect(waiting.flow).toMatchObject({ state: 'candidate_review', heldBy: ['document:attestati'], deadlineAt: null, reminderAt: NOW + 4 * HOUR });
    expect(waiting.effects).toEqual([]);
    expect(tick(held({ documents: {} })).flow.heldBy).toEqual(['document:attestati']);
    expect(tick(waiting.flow).ignored).toBe('nothing_due');
  });

  it('resumes an approved round the portal stopped for the second entry', () => {
    const stopped = held({ state: 'needs_candidate_action', dispatch: { mode: 'submit', round: 1, requestedAt: NOW - 30 * HOUR } });
    expect(tick(stopped)).toMatchObject({ flow: { state: 'submitting', heldBy: [] }, effects: [{ type: 'dispatch', mode: 'submit', reason: 'resolved_candidate_requirements' }] });
    // A runner that names the second entry is asking for the group.
    const asked = transition({ state: 'submitting', round: 1, dispatch: { mode: 'submit', round: 1 }, heldBy: [] },
      { type: 'submit_needs_candidate', documents: ['certificati'] }, { draft, documents: {}, nowMs: NOW });
    expect(asked.flow).toMatchObject({ state: 'needs_candidate_action', heldBy: ['document:attestati'] });
  });

  it('is released by the first sweep, before any reminder is due, with one e-mail however many sweeps follow', async () => {
    const order = setup(held());
    const first = await runAutomationSweep({ db: order.store.db, runEffect: order.runEffect, nowMs: NOW });
    expect(first).toMatchObject({ documentsRegrouped: 1, ticks: 1, failed: 0 });
    expect(order.flow()).toMatchObject({ state: 'candidate_review', heldBy: [], deadlineAt: NOW + CANDIDATE_REVIEW_MS });
    expect(order.order()).toMatchObject({ automationState: 'candidate_review', automationDueAt: NOW + CANDIDATE_REVIEW_MS - CANDIDATE_REMINDER_BEFORE_MS });
    for (const minutes of [5, 10]) {
      const next = await runAutomationSweep({ db: order.store.db, runEffect: order.runEffect, nowMs: NOW + minutes * 60_000 });
      expect(next.documentsRegrouped).toBeUndefined();
    }
    expect(order.sent).toEqual(['auto_candidate_review_r1']);
    // Then today's rules: the reminder 3 h before, and the sending at 12 h.
    await runAutomationSweep({ db: order.store.db, runEffect: order.runEffect, nowMs: NOW + 9 * HOUR });
    expect(order.sent).toEqual(['auto_candidate_review_r1', 'auto_candidate_reminder_r1']);
    await runAutomationSweep({ db: order.store.db, runEffect: order.runEffect, nowMs: NOW + 12 * HOUR });
    expect(order.flow().state).toBe('submitting');
  });

  it('leaves an order without a file held, renamed once, and its reminder goes out as before', async () => {
    const order = setup(held({ documents: {} }));
    expect(await runAutomationSweep({ db: order.store.db, runEffect: order.runEffect, nowMs: NOW })).toMatchObject({ documentsRegrouped: 1 });
    expect(order.flow()).toMatchObject({ heldBy: ['document:attestati'], deadlineAt: null, reminderAt: NOW + 4 * HOUR });
    expect((await runAutomationSweep({ db: order.store.db, runEffect: order.runEffect, nowMs: NOW + 300_000 })).documentsRegrouped).toBeUndefined();
    expect(order.sent).toEqual([]);
    await runAutomationSweep({ db: order.store.db, runEffect: order.runEffect, nowMs: NOW + 4 * HOUR });
    expect(order.sent).toHaveLength(1);
    expect(order.sent[0]).toMatch(/^auto_candidate_questions_reminder/);
  });

  it('does not touch an order whose ad is known closed, nor one held for a document of its own', async () => {
    const closed = setup(held({ postingExpiredAt: NOW - HOUR, reminderAt: null }));
    expect((await runAutomationSweep({ db: closed.store.db, runEffect: closed.runEffect, nowMs: NOW })).documentsRegrouped).toBeUndefined();
    expect(closed.flow().heldBy).toEqual(['document:certificati']);
    const own = transition(held({ heldBy: ['document:certificati'], documents: {} }), { type: 'candidate_stale_archive' },
      { draft: draftOf([REAL[1]]), documents: {}, nowMs: NOW });
    expect(own.ignored).toBe('not_stale');
  });
});

describe('the page and the owner\'s panel', () => {
  const PDF = Buffer.from('%PDF-1.4\nattestato\n%%EOF');
  let store: ReturnType<typeof createMemoryFirestore>;
  let saved: Map<string, Buffer>;
  const bucket = { file: (name: string) => ({ save: async (content: Buffer) => { saved.set(name, content); }, delete: async () => { saved.delete(name); } }) };
  const runEffect = vi.fn(async () => ({ ok: true }));
  const deps = () => ({ db: store.db, bucket, runEffect, getSecret: async () => SECRET, signUrl: async () => 'https://signed.example/x', nowMs: NOW });
  const post = (body: Record<string, unknown>) => handleAssistedApplicationReview({ method: 'POST', body: { t: mintReviewToken({ secret: SECRET, orderId: ORDER, round: 1, nowMs: NOW }), ...body } }, deps());
  const flow = () => store.read(`${BASE}/automation/flow`)!;
  const seed = (state: Record<string, unknown>, requiredDocuments: any[] = REAL) => {
    saved = new Map();
    store = createMemoryFirestore({
      [BASE]: { paymentStatus: 'paid', submissionStatus: 'in_progress', automationState: 'candidate_review', cvStorageKey: key('cv.pdf'), jobTitle: 'Impiegata', companyName: 'Esempio SA', locale: 'it', applicantName: 'Anna Prova', applicantEmail: 'candidate@example.test' },
      [`${BASE}/automation/flow`]: { state: 'candidate_review', round: 1, answers: {}, heldBy: ['document:attestati', 'document:certificati'], heldSince: NOW - HOUR, ...state },
      [`${BASE}/ai_drafts/current`]: draftOf(requiredDocuments),
    });
  };
  beforeEach(() => seed({}));

  it('one upload is enough, also from a page opened before the grouping', async () => {
    expect(await post({ action: 'document_upload', documentId: 'certificati', fileName: 'goethe.pdf', contentBase64: PDF.toString('base64') })).toMatchObject({ status: 200 });
    expect(flow()).toMatchObject({ heldBy: [], deadlineAt: NOW + CANDIDATE_REVIEW_MS });
    expect(flow().documents.attestati.files).toHaveLength(1);
    expect(saved.size).toBe(1);
  });

  it('takes a file away from the entry that holds it, and the hold comes back once', async () => {
    seed({ heldBy: [], deadlineAt: NOW + HOUR, documents: { attestati: { files: [file('attestati')] }, certificati: { files: [file('certificati')] } } });
    const fileId = file('certificati').key.split('/').pop();
    expect(await post({ action: 'document_remove', documentId: 'attestati', fileId })).toMatchObject({ status: 200 });
    expect(flow().documents).toEqual({ attestati: { files: [file('attestati')] }, certificati: { files: [] } });
    expect(flow().heldBy).toEqual([]);
    expect(await post({ action: 'document_remove', documentId: 'attestati', fileId })).toMatchObject({ status: 400 });
    expect(await post({ action: 'document_remove', documentId: 'attestati', fileId: file('attestati').key.split('/').pop() })).toMatchObject({ status: 200 });
    expect(flow()).toMatchObject({ heldBy: ['document:attestati'], deadlineAt: null });
  });

  it('shows the owner the group as given, and a saved list keeps the files with their entry', async () => {
    seed({ state: 'owner_review', heldBy: [], documents: { certificati: { files: [file('certificati')] } } });
    const { draft } = await loadAutomationForAdmin(store.db, ORDER, { signUrl: async () => null }) as any;
    expect(draft.requiredDocuments.map(({ id }: any) => id)).toEqual(['attestati']);
    expect(draft.uploadedDocumentIds).toContain('attestati');
    const save = (documents: any[]) => handleAutomationAdminAction(store.db, { action: 'automationSetRequiredDocuments', orderId: ORDER, documents }, 'owner@example.test', { runEffect, bucket, nowMs: NOW } as any);
    await save(draft.requiredDocuments);
    expect(openRequiredDocuments(store.read(`${BASE}/ai_drafts/current`), flow().documents, flow())).toEqual([]);
    expect(extraDocumentsToSend({}, flow(), ORDER)[0].files).toEqual([file('certificati')]);
    // The owner splits them: two documents, each with its own files.
    await save([{ id: 'attestati', label: 'Attestati' }, { id: 'certificati', label: 'Certificati' }]);
    expect(openRequiredDocuments({}, flow().documents, flow())).toEqual(['attestati']);
  });
});
