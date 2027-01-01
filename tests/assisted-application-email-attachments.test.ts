// The files a candidate sends by e-mail are kept on their order (owner rule of 2027-01-01: a document is never
// lost). Before, only the first CV of an order without one was stored: a certificate asked for by e-mail and
// mailed back disappeared, and its order waited for ever. All names, files and orders here are invented.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

// The real conversion, with a switch for «does not fit what a portal takes».
const conversion = vi.hoisted(() => ({ fitsPortals: true, limits: [] as Array<number | undefined> }));
vi.mock('../functions/src/lib/imageCvToPdf.js', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, convertCvImagesToPdf: async (images: unknown, options?: { maxOutputBytes?: number }) => {
    conversion.limits.push(options?.maxOutputBytes);
    return conversion.fitsPortals || options?.maxOutputBytes ? actual.convertCvImagesToPdf(images, options) : null;
  } };
});

const { candidateNotesFrom, handleAssistedApplicationEmailCv, MAX_RAW_MESSAGE_BYTES }: any = await import('../functions/src/assistedApplicationEmailCv.js');
const { chooseCv, kindsNamed, matchFiles, readEmailFiles }: any = await import('../functions/src/assistedApplicationEmailAttachments.js');
const { MAX_UPLOAD_BYTES }: any = await import('../functions/src/lib/uploadedFileType.js');
const { parseMimeMessage }: any = await import('../functions/src/lib/mimeMessage.js');
const { runAutomationEffect }: any = await import('../functions/src/assistedApplicationAutomationEffects.js');
const { maybeStartAutomation }: any = await import('../functions/src/assistedApplicationAutomation.js');
const { checkAssistedApplicationCv }: any = await import('../functions/src/assistedApplicationCvCheck.js');
const { CANDIDATE_REVIEW_MS }: any = await import('../functions/src/assistedApplicationFlow.js');
const { handleAssistedApplicationReview }: any = await import('../functions/src/assistedApplicationReview.js');
const { mintReviewToken }: any = await import('../functions/src/assistedApplicationReviewToken.js');
const { loadAutomationForAdmin }: any = await import('../functions/src/assistedApplicationAutomationAdmin.js');

const SECRET = 'stop-secret-for-tests';
const REVIEW_SECRET = 'r'.repeat(40);
const ORDER = 'order_ATTACH1';
const BASE = `assisted_applications/${ORDER}`;
const FOLDER = `assisted-application-uploads/${ORDER}/`;
const HOUR = 3_600_000;
const NOW = Date.now();
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`);
const ODT = Buffer.from('PK\u0003\u0004....mimetypeapplication/vnd.oasis.opendocument.text', 'latin1');
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic....'), Buffer.alloc(40_000, 7)]);

type Part = { name?: string; type?: string; content: Buffer; disposition?: 'attachment' | 'inline' | ''; cid?: string };

const base64 = (content: Buffer) => content.toString('base64').replace(/(.{76})/g, '$1\r\n');
function mail({ id = 'one', text = 'In allegato il documento richiesto.', html = '', parts = [] as Part[], from = 'anna.prova@posta.example', auth = 'pass' } = {}) {
  const body = [
    '--mix', 'Content-Type: text/plain; charset=utf-8', '', text,
    ...(html ? ['--mix', 'Content-Type: text/html; charset=utf-8', '', html] : []),
    ...parts.flatMap(({ name, type = 'application/octet-stream', content, disposition = 'attachment', cid }) => [
      '--mix',
      `Content-Type: ${type}${name ? `; name="${name}"` : ''}`,
      ...(disposition ? [`Content-Disposition: ${disposition}${name ? `; filename="${name}"` : ''}`] : []),
      ...(cid ? [`Content-ID: <${cid}>`] : []),
      'Content-Transfer-Encoding: base64', '', base64(content),
    ]),
    '--mix--', '',
  ];
  return Buffer.from([
    `Authentication-Results: mx.cloudflare.net; dkim=${auth} header.d=posta.example`,
    `From: Anna Prova <${from}>`,
    `Message-ID: <${id}@posta.example>`,
    'Subject: Re: la tua candidatura',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="mix"',
    '', ...body,
  ].join('\r\n'), 'utf8');
}

const request = (raw: Buffer, headers: Record<string, string> = {}) => ({
  method: 'POST', rawBody: raw, get: (name: string) => ({ 'x-stop-secret': SECRET, ...headers } as Record<string, string>)[name],
});

const asked = (id: string, label: string, kind: string, extra: Record<string, unknown> = {}) => ({ id, label, kind, keywords: [label], required: true, quote: '', ...extra });
const DIPLOMA = asked('diploma', 'Diploma di commercio', 'diploma');
const PERMIT = asked('permesso', 'Permesso di lavoro', 'work_permit');
const draftOf = (requiredDocuments: any[]) => ({
  status: 'ready', round: 1, questions: [], requiredDocuments, factCheck: { ok: true, unsupported: [] },
  job: { source: 'job_detail', title: 'Impiegata', applyUrl: 'https://jobs.lever.co/x/1/apply' },
  channel: { type: 'lever', label: 'Lever', applyUrl: 'https://jobs.lever.co/x/1/apply' },
  coverLetter: { subject: 'Candidatura', text: 'Testo' },
});
const orderDoc = (extra: Record<string, unknown> = {}) => ({
  paymentStatus: 'paid', submissionStatus: 'in_progress', customerEmail: 'anna.prova@posta.example', applicantEmail: 'anna.prova@posta.example',
  applicantName: 'Anna Prova', jobTitle: 'Impiegata', companyName: 'Esempio SA', locale: 'it', paidAt: new Date(NOW - 48 * HOUR).toISOString(),
  cvStorageKey: `${FOLDER}cv.pdf`, ...extra,
});

/** An order with its flow and draft, its storage folder, and the e-mails it would send. */
function setup({ documents = [DIPLOMA] as any[], order = {}, flow = {} as Record<string, unknown> | null, more = {}, failing = 0 } = {}) {
  const store = createMemoryFirestore({
    [BASE]: orderDoc(order),
    ...(flow ? {
      [`${BASE}/automation/flow`]: {
        state: 'candidate_review', round: 1, shownRounds: [1], answers: {}, documents: {}, history: [], feedback: [],
        heldBy: documents.map(({ id }) => `document:${id}`), heldSince: NOW - HOUR, ...flow,
      },
      [`${BASE}/ai_drafts/current`]: draftOf(documents),
    } : {}),
    ...more,
  });
  const files = new Map<string, { content: Buffer; options: any }>();
  let failures = failing;
  const bucket = {
    file: (key: string) => ({
      async save(content: Buffer, options: any) {
        if (failures > 0) { failures -= 1; throw new Error('storage down'); }
        files.set(key, { content: Buffer.from(content), options });
      },
      async download() {
        if (!files.has(key)) throw Object.assign(new Error('not found'), { code: 404 });
        return [files.get(key)!.content];
      },
      async delete() { files.delete(key); },
    }),
  };
  const sent: string[] = [];
  const effects: any[] = [];
  const runEffect = vi.fn(async (context: any) => {
    effects.push(context.effect);
    if (context.effect.type !== 'email') return { ok: true };
    return runAutomationEffect(context, {
      getSecret: async () => REVIEW_SECRET,
      sendNotification: async ({ key }: any) => {
        if (sent.includes(key)) return { ok: true, skipped: 'already_sent' };
        sent.push(key);
        return { ok: true };
      },
    });
  });
  const receive = async (raw: Buffer, headers: Record<string, string> = {}, nowMs = NOW) => (await handleAssistedApplicationEmailCv(
    request(raw, headers), { db: store.db, bucket, secret: SECRET, runEffect, nowMs },
  )).body;
  const reviewDeps = { db: store.db, bucket, runEffect, getSecret: async () => REVIEW_SECRET, signUrl: async (key: string) => `https://signed.example/${key}`, nowMs: NOW };
  const token = mintReviewToken({ secret: REVIEW_SECRET, orderId: ORDER, round: 1, nowMs: NOW });
  const page = async () => (await handleAssistedApplicationReview({ method: 'GET', query: { t: token } }, reviewDeps)).body;
  const act = (body: Record<string, unknown>) => handleAssistedApplicationReview({ method: 'POST', body: { t: token, ...body } }, reviewDeps);
  return {
    store, files, sent, effects, runEffect, bucket, receive, page, act,
    flow: () => store.read(`${BASE}/automation/flow`)!,
    order: () => store.read(BASE)!,
    record: () => store.read(`${BASE}/automation/received_files`) as any,
    events: () => store.list(`${BASE}/events/`).map((path) => store.read(path)!),
  };
}

let photo: Buffer;
let logo: Buffer;
let banner: Buffer;
let pixel: Buffer;
beforeAll(async () => {
  const sharp = (await import('sharp')).default;
  const noisy = (width: number, height: number) => {
    const raw = Buffer.alloc(width * height * 3);
    for (let index = 0; index < raw.length; index += 1) raw[index] = (index * 73 + (index >> 5) * 31) & 0xff;
    return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  };
  photo = await noisy(900, 1200);
  banner = await noisy(1200, 300);
  logo = await sharp({ create: { width: 220, height: 120, channels: 3, background: '#0a5' } }).png().toBuffer();
  pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
});

describe('which parts of a message are files', () => {
  const read = async (parts: Part[], html = '') => {
    const { files, missed } = await readEmailFiles(parseMimeMessage(mail({ parts, html })));
    return { files: files.map(({ name, type, sure }: any) => `${name} ${type}${sure ? '' : ' ?'}`), missed: missed.map(({ name, reason }: any) => `${name}:${reason}`) };
  };

  it('keeps documents and photos of every format, whatever the mail program declares', async () => {
    expect(await read([
      { name: 'attestato.pdf', content: pdf('a') },
      { name: 'lettera.odt', content: ODT },
      { name: 'IMG_0012.HEIC', type: 'image/heic', content: HEIC },
      { name: 'foto.jpg', type: 'image/jpeg', content: photo },
      { name: 'appunti.xyz', content: Buffer.from('formato sconosciuto') },
    ])).toEqual({ files: ['attestato.pdf pdf', 'lettera.odt odt', 'IMG_0012.HEIC heic', 'foto.jpg jpg', 'appunti.xyz xyz'], missed: [] });
  });

  it('keeps what a phone places inside the text: a PDF, a photo, a file without a name', async () => {
    expect(await read([
      { name: 'Diploma.pdf', type: 'application/pdf', content: pdf('b'), disposition: 'inline' },
      { name: 'IMG_2034.jpeg', type: 'image/jpeg', content: photo, disposition: 'inline', cid: 'A1B2' },
      { type: 'application/pdf', content: pdf('c'), disposition: '' },
    ], '<p>Ecco</p><img src="cid:A1B2">')).toEqual({ files: ['Diploma.pdf pdf', 'IMG_2034.jpeg jpg', '3.pdf pdf'], missed: [] });
  });

  it('leaves out signatures, logos, tracking pixels and the leftovers of mail programs', async () => {
    expect(await read([
      { name: 'image001.png', type: 'image/png', content: logo, disposition: 'inline', cid: 'logo@x' },
      { name: 'logo.png', type: 'image/png', content: logo },
      { name: 'banner.jpg', type: 'image/jpeg', content: banner, disposition: 'inline', cid: 'banner@x' },
      { name: 'open.png', type: 'image/png', content: pixel },
      { name: 'smime.p7s', type: 'application/pkcs7-signature', content: Buffer.from('firma') },
      { name: 'ATT00001.txt', type: 'text/plain', content: Buffer.from('--') },
      { name: 'Anna Prova.vcf', type: 'text/vcard', content: Buffer.from('BEGIN:VCARD') },
    ], '<img src="cid:logo@x"><img src="cid:banner@x">')).toEqual({ files: [], missed: [] });
  });

  it('keeps an image pasted in the text that may be a document, without trusting it', async () => {
    expect(await read([{ name: 'image.jpg', type: 'image/jpeg', content: photo, disposition: 'inline', cid: 'pasted' }], '<img src="cid:pasted">'))
      .toEqual({ files: ['image.jpg jpg ?'], missed: [] });
  });

  it('refuses programs and empty files, and says so', async () => {
    expect(await read([
      { name: 'diploma.pdf.exe', content: Buffer.from('MZ\u0090\u0000', 'latin1') },
      { name: 'vuoto.pdf', content: Buffer.alloc(0) },
    ])).toEqual({ files: [], missed: ['diploma.pdf.exe:program', 'vuoto.pdf:empty'] });
  });

  it('opens a message forwarded as an attachment, and reads names written in raw UTF-8', async () => {
    const inner = mail({ id: 'inner', parts: [{ name: 'Università.pdf', content: pdf('d') }] });
    const outer = Buffer.concat([
      Buffer.from('From: a@b.example\r\nContent-Type: multipart/mixed; boundary="out"\r\n\r\n--out\r\nContent-Type: message/rfc822\r\nContent-Disposition: attachment\r\n\r\n'),
      inner, Buffer.from('\r\n--out--\r\n'),
    ]);
    const { files } = await readEmailFiles(parseMimeMessage(outer));
    expect(files.map(({ name }: any) => name)).toEqual(['Università.pdf']);
  });

  it('says when a message has more parts than are read', async () => {
    const parts = Array.from({ length: 505 }, (_, index) => ({ name: `p${index}.pdf`, content: pdf(String(index)) }));
    const { files, missed } = await read(parts);
    expect(files.length).toBeGreaterThan(450);
    expect(missed).toEqual([':too_many']);
  });
});

describe('what a file is for', () => {
  const fileOf = (name: string, type = 'pdf', extra = {}) => ({ id: name, name, type, sure: true, raster: null, kinds: kindsNamed(name), ...extra });
  const pairs = (names: string[], documents: any[], type = 'pdf') => matchFiles(names.map((name) => fileOf(name, type)), documents)
    .map(({ file, document }: any) => `${file.name} > ${document.id}`);

  it('one document awaited and one file: that document, unless the name says otherwise', () => {
    expect(pairs(['scan.pdf'], [DIPLOMA])).toEqual(['scan.pdf > diploma']);
    expect(pairs(['Diploma_2019.pdf'], [DIPLOMA])).toEqual(['Diploma_2019.pdf > diploma']);
    expect(pairs(['CV Anna Prova.pdf'], [DIPLOMA])).toEqual([]);
    expect(pairs(['Lettera motivazionale.pdf'], [DIPLOMA])).toEqual([]);
    expect(pairs(['Permesso G.pdf'], [DIPLOMA])).toEqual([]);
    expect(pairs(['foto.zip'], [DIPLOMA], 'zip')).toEqual([]);
  });

  it('several files or several documents: only a name that points at one of them', () => {
    expect(pairs(['IMG_1.pdf', 'IMG_2.pdf'], [DIPLOMA])).toEqual([]);
    expect(pairs(['IMG_1.pdf'], [DIPLOMA, PERMIT])).toEqual([]);
    expect(pairs(['diploma.pdf', 'permesso.pdf', 'IMG_3.pdf'], [DIPLOMA, PERMIT])).toEqual(['diploma.pdf > diploma', 'permesso.pdf > permesso']);
    expect(pairs(['Zeugnis.pdf'], [DIPLOMA, asked('pagella', 'Pagella', 'school_report')])).toEqual([]);
  });

  it('a portrait is a picture, and a picture pasted in the text is never used by itself', () => {
    const portrait = asked('photo', 'Foto', 'photo');
    expect(pairs(['IMG_7.jpg'], [portrait], 'jpg')).toEqual(['IMG_7.jpg > photo']);
    expect(pairs(['foto.pdf'], [portrait])).toEqual([]);
    expect(matchFiles([fileOf('image.jpg', 'jpg', { sure: false })], [DIPLOMA])).toEqual([]);
  });

  it('takes as the CV a file that says so, never a diploma or a letter', () => {
    const cvOf = (...files: any[]) => chooseCv(files)?.sources.map(({ name }: any) => name) ?? null;
    expect(cvOf(fileOf('Diploma.pdf'), fileOf('CVAnna.pdf'))).toEqual(['CVAnna.pdf']);
    expect(cvOf(fileOf('Lebenslauf.docx', 'docx'), fileOf('Zeugnis.pdf'))).toEqual(['Lebenslauf.docx']);
    expect(cvOf(fileOf('Anna Prova.pdf'))).toEqual(['Anna Prova.pdf']);
    expect(cvOf(fileOf('Curriculum.odt', 'odt'))).toEqual(['Curriculum.odt']);
    expect(cvOf(fileOf('Diploma.pdf'), fileOf('Lettera.pdf'))).toBeNull();
    expect(cvOf(fileOf('IMG_1.heic', 'heic', { raster: 'heif' }), fileOf('IMG_2.heic', 'heic', { raster: 'heif' }))).toBeNull();
  });
});

describe('a reply to an order that waits for a document', () => {
  it('the one file answers the one document asked for, as an upload on the page would', async () => {
    const order = setup();
    const content = pdf('diploma');
    expect(await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content }] })))
      .toEqual({ ok: true, matched: true, cv: 'none', reply: 'queued', files: { kept: 1, assigned: 1, missed: 0 } });
    const [given] = order.flow().documents.diploma.files;
    expect(given).toMatchObject({ name: 'Diploma.pdf', detectedType: 'pdf', size: content.length });
    expect(order.files.get(given.key)!.content.equals(content)).toBe(true);
    // The hold is gone and the candidate's 12 hours start: nothing leaves now.
    expect(order.flow()).toMatchObject({ state: 'candidate_review', heldBy: [], deadlineAt: NOW + CANDIDATE_REVIEW_MS });
    expect(order.effects.filter(({ type }) => type === 'dispatch')).toEqual([]);
    // They are not on the page: the review's own e-mail says that it starts, with the link.
    expect(order.sent).toEqual([expect.stringMatching(/^auto_candidate_review_r1_mail\d+$/)]);
    expect(order.record().files).toEqual([expect.objectContaining({ name: 'Diploma.pdf', assignedTo: 'diploma' })]);
    // One copy: the document's. The CV stays the one the order had.
    expect([...order.files.keys()]).toEqual([given.key]);
    expect(order.order().cvStorageKey).toBe(`${FOLDER}cv.pdf`);
    expect((await order.page()).receivedFiles).toBeNull();
  });

  it('works for a photo mailed from a phone with nothing written', async () => {
    const order = setup();
    expect(await order.receive(mail({ text: 'Inviato da iPhone', parts: [{ name: 'IMG_2034.jpeg', type: 'image/jpeg', content: photo, disposition: 'inline', cid: 'P1' }], html: '<img src="cid:P1">Inviato da iPhone' })))
      .toEqual({ ok: true, matched: true, cv: 'none', reply: 'empty', files: { kept: 1, assigned: 1, missed: 0 } });
    expect(order.flow().documents.diploma.files).toHaveLength(1);
    // The phone's own line is not something the candidate wrote.
    expect(order.store.list(`${BASE}/candidate_replies/`)).toEqual([]);
  });

  it('is stored once when the same message is read twice, or the same file is mailed again', async () => {
    const order = setup();
    const parts = [{ name: 'Diploma.pdf', content: pdf('diploma') }];
    await order.receive(mail({ parts }));
    expect(await order.receive(mail({ parts }))).toEqual({ ok: true, matched: false, cv: 'none', reply: 'duplicate' });
    expect(await order.receive(mail({ id: 'two', text: 'Lo rimando.', parts }))).toEqual({ ok: true, matched: true, cv: 'none', reply: 'queued' });
    expect(order.flow().documents.diploma.files).toHaveLength(1);
    expect(order.record().files).toHaveLength(1);
    expect(order.files.size).toBe(1);
    expect(order.sent).toHaveLength(1);
  });

  it('finishes on the second reading what a first one left halfway', async () => {
    const order = setup();
    const raw = mail({ parts: [{ name: 'Diploma.pdf', content: pdf('diploma') }] });
    const { runTransaction } = order.store.db;
    let calls = 0;
    // The first reading stops after recording the file, before giving it to the document.
    order.store.db.runTransaction = async (callback: any) => {
      calls += 1;
      if (calls > 1) throw new Error('interrupted');
      return runTransaction.call(order.store.db, callback);
    };
    await order.receive(raw).catch(() => {});
    expect(order.record().files[0].assignedTo).toBeUndefined();
    order.store.db.runTransaction = runTransaction;
    expect(await order.receive(raw)).toMatchObject({ files: { assigned: 1 } });
    expect(order.flow()).toMatchObject({ heldBy: [] });
  });

  it('asks the candidate when the file could be for more than one document, and sends nothing', async () => {
    const order = setup({ documents: [DIPLOMA, PERMIT] });
    expect(await order.receive(mail({ parts: [{ name: 'scan.pdf', content: pdf('x') }] }))).toMatchObject({ files: { kept: 1, assigned: 0, missed: 0 } });
    expect(order.flow()).toMatchObject({ heldBy: ['document:diploma', 'document:permesso'], documents: {} });
    expect(order.sent).toEqual([expect.stringMatching(/^auto_candidate_questions_reminder_\d+_nmail\d+$/)]);
    const { receivedFiles } = await order.page();
    expect(receivedFiles).toMatchObject({
      canUse: true, missed: [],
      documents: [{ id: 'diploma', label: 'Diploma di commercio', missing: true }, { id: 'permesso', missing: true }],
      files: [{ name: 'scan.pdf', detectedType: 'pdf', looksLikeCv: false, url: expect.stringContaining(`${FOLDER}mail-`) }],
    });
    // A second unclear file the same day: kept and shown, no second e-mail.
    await order.receive(mail({ id: 'two', parts: [{ name: 'scan2.pdf', content: pdf('y') }] }));
    expect(order.sent).toHaveLength(1);
    expect((await order.page()).receivedFiles.files).toHaveLength(2);
  });

  it('gives each document the file that names it, and asks about the rest', async () => {
    const order = setup({ documents: [DIPLOMA, PERMIT] });
    await order.receive(mail({ parts: [
      { name: 'Diploma.pdf', content: pdf('1') }, { name: 'permesso B.pdf', content: pdf('2') }, { name: 'IMG_9.pdf', content: pdf('3') },
    ] }));
    expect(Object.keys(order.flow().documents).sort()).toEqual(['diploma', 'permesso']);
    // Nothing is missing any more: the review's e-mail, and the page asks about the third file.
    expect(order.sent).toEqual([expect.stringMatching(/^auto_candidate_review_r1_mail/)]);
    expect((await order.page()).receivedFiles.files.map(({ name }: any) => name)).toEqual(['IMG_9.pdf']);
  });

  it('never sends by itself where the last document would send the application at once', async () => {
    const order = setup({ flow: { state: 'needs_candidate_action' } });
    expect(await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('1') }] }))).toMatchObject({ files: { kept: 1, assigned: 0 } });
    expect(order.flow().state).toBe('needs_candidate_action');
    expect(order.effects.filter(({ type }) => type === 'dispatch')).toEqual([]);
    expect(order.sent).toEqual([expect.stringMatching(/^auto_candidate_questions_reminder_/)]);
    const { receivedFiles } = await order.page();
    // One click of the candidate does it.
    await order.act({ action: 'received_file_use', fileId: receivedFiles.files[0].id, documentId: 'diploma' });
    expect(order.effects.filter(({ type }) => type === 'dispatch')).toHaveLength(1);
  });

  it('keeps a file for a document that is not uploaded here', async () => {
    for (const extra of [{ localOnly: true }, { delivery: 'offline' }]) {
      const order = setup({ documents: [{ ...DIPLOMA, ...extra }] });
      expect(await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('1') }] }))).toMatchObject({ files: { kept: 1, assigned: 0 } });
      expect(order.flow().documents).toEqual({});
      expect((await order.page()).receivedFiles).toMatchObject({ documents: [], canUse: true });
    }
  });
});

describe('the CV', () => {
  it('a new one never replaces the order\'s: it is kept and flagged', async () => {
    const order = setup({ flow: { heldBy: [], deadlineAt: NOW + HOUR, documents: { diploma: { files: [{ key: `${FOLDER}doc-diploma-1-0a1b2c31.pdf`, detectedType: 'pdf', size: 9 }] } } } });
    const content = pdf('cv nuovo');
    expect(await order.receive(mail({ parts: [{ name: 'CV Anna Prova 2027.pdf', content }] })))
      .toEqual({ ok: true, matched: true, cv: 'already_present', reply: 'queued', files: { kept: 1, assigned: 0, missed: 0 } });
    expect(order.order().cvStorageKey).toBe(`${FOLDER}cv.pdf`);
    expect([...order.files.values()][0].content.equals(content)).toBe(true);
    expect((await order.page()).receivedFiles.files).toEqual([expect.objectContaining({ name: 'CV Anna Prova 2027.pdf', looksLikeCv: true })]);
    // Nothing was waiting: the 12 hours go on and no e-mail leaves.
    expect(order.flow().deadlineAt).toBe(NOW + HOUR);
    expect(order.sent).toEqual([]);
  });

  it('with the CV of a new order come its other files, all kept', async () => {
    const order = setup({ flow: null, order: { cvStorageKey: undefined, submissionStatus: 'awaiting_upload' } });
    expect(await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('d') }, { name: 'CV.pdf', content: pdf('cv') }] })))
      .toEqual({ ok: true, matched: true, cv: 'stored', reply: 'queued', files: { kept: 1, assigned: 0, missed: 0 } });
    expect(order.order()).toMatchObject({ cvFileName: 'CV.pdf', submissionStatus: 'in_progress' });
    expect(order.record().files.map(({ name, usedAs }: any) => `${name}${usedAs ? ` ${usedAs}` : ''}`).sort()).toEqual(['CV.pdf cv', 'Diploma.pdf']);
    expect(order.files.size).toBe(2);
    // Read again: no second CV, no second copy.
    await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('d') }, { name: 'CV.pdf', content: pdf('cv') }] }));
    expect(order.files.size).toBe(2);
    expect(order.record().files).toHaveLength(2);
  });

  it('an order without one does not take a diploma for it, and the owner sees the file', async () => {
    const order = setup({ flow: null, order: { cvStorageKey: undefined, submissionStatus: 'awaiting_upload' } });
    expect(await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('d') }] }))).toMatchObject({ cv: 'none', files: { kept: 1 } });
    expect(order.order()).toMatchObject({ submissionStatus: 'awaiting_upload' });
    expect(order.order().cvStorageKey).toBeUndefined();
    expect((await loadAutomationForAdmin(order.store.db, ORDER, { signUrl: async (key: string) => `https://signed.example/${key}` })).receivedFiles)
      .toMatchObject({ files: [{ name: 'Diploma.pdf', status: 'waiting', url: expect.stringContaining('mail-') }], missed: [] });
  });

  it('is taken up to the size of any other upload, photographed pages too', async () => {
    const order = setup({ flow: null, order: { cvStorageKey: undefined, submissionStatus: 'awaiting_upload' } });
    const large = Buffer.concat([pdf('cv'), Buffer.alloc(9 * 1024 * 1024, 1)]);
    expect(await order.receive(mail({ parts: [{ name: 'CV.pdf', content: large }] }))).toMatchObject({ cv: 'stored' });
    expect(order.files.get(order.order().cvStorageKey)!.content.length).toBe(large.length);

    // Pages that do not fit the 5 MB a portal likes (said here, as fabricating them takes half a minute): one PDF
    // all the same, up to the size of any other upload, none left out.
    const pages = setup({ flow: null, order: { cvStorageKey: undefined, submissionStatus: 'awaiting_upload' } });
    const sharp = (await import('sharp')).default;
    const parts = await Promise.all([0, 1, 2].map(async (index) => ({
      name: `IMG_${index}.jpg`, type: 'image/jpeg', content: await sharp(photo).modulate({ brightness: 1 + index / 10 }).jpeg({ quality: 80 }).toBuffer(),
    })));
    conversion.limits = [];
    conversion.fitsPortals = false;
    try { expect(await pages.receive(mail({ parts }))).toMatchObject({ cv: 'stored' }); } finally { conversion.fitsPortals = true; }
    expect(conversion.limits).toEqual([undefined, MAX_UPLOAD_BYTES]);
    const stored = pages.files.get(pages.order().cvStorageKey)!.content;
    const { PDFDocument } = await import('pdf-lib');
    expect((await PDFDocument.load(stored)).getPageCount()).toBe(3);
    expect(pages.record().files.every(({ usedAs }: any) => usedAs === 'cv')).toBe(true);
  });

  it('a format nobody can read is still the candidate\'s CV when it is the only file', async () => {
    const order = setup({ flow: null, order: { cvStorageKey: undefined, submissionStatus: 'awaiting_upload' } });
    expect(await order.receive(mail({ parts: [{ name: 'IMG_1.HEIC', type: 'image/heic', content: HEIC }] }))).toMatchObject({ cv: 'stored' });
    expect(order.files.get(order.order().cvStorageKey)!.content.equals(HEIC)).toBe(true);
  });
});

// Owner decision of 2027-01-01: a mailed CV is a new version only for an order stopped on a CV nobody can read
// (`automationNeedsCv`), and the first one is never deleted.
describe('another version of the CV', () => {
  const FIRST = `${FOLDER}cv.pdf`;
  const waiting = (order: Record<string, unknown> = {}) => {
    const value = setup({
      documents: [], flow: { state: 'owner_takeover', draftFailureKind: 'cv_unreadable', heldBy: [] },
      order: { automationNeedsCv: true, cvFileName: 'CV di prima.pdf', cvFileCheck: { key: FIRST, verdict: 'ok', detectedType: 'pdf', size: 12 }, ...order },
    });
    value.files.set(FIRST, { content: pdf('cv di prima'), options: {} });
    return value;
  };
  const panelOf = async (order: ReturnType<typeof setup>) => (await loadAutomationForAdmin(order.store.db, ORDER, {
    signUrl: async (key: string) => `https://signed.example/${key}`,
  })).receivedFiles.files;

  it('is taken when the order waits for one, and the first stays', async () => {
    const order = waiting();
    const content = pdf('cv nuovo');
    const raw = mail({ parts: [{ name: 'CV Anna Prova.pdf', content }, { name: 'Diploma.pdf', content: pdf('d') }] });
    expect(await order.receive(raw)).toEqual({ ok: true, matched: true, cv: 'stored', reply: 'queued', files: { kept: 1, assigned: 0, missed: 0 } });
    const { cvStorageKey } = order.order();
    expect(cvStorageKey).not.toBe(FIRST);
    expect(order.order()).toMatchObject({ cvFileName: 'CV-Anna-Prova.pdf', cvUploadedBy: 'email_reply', submissionStatus: 'in_progress' });
    expect(order.files.get(cvStorageKey)!.content.equals(content)).toBe(true);
    expect(order.files.get(FIRST)!.content.equals(pdf('cv di prima'))).toBe(true);
    expect(await panelOf(order)).toEqual([
      expect.objectContaining({ name: 'CV di prima.pdf', status: 'previous_cv', url: `https://signed.example/${FIRST}` }),
      expect.objectContaining({ name: 'CV Anna Prova.pdf', status: 'cv' }),
      expect.objectContaining({ name: 'Diploma.pdf', status: 'waiting' }),
    ]);
    expect(order.events()).toContainEqual(expect.objectContaining({ eventType: 'materials_received_by_email', previousCvKept: true }));
    // The same message again: nothing new, in the folder or in the record.
    await order.receive(raw);
    expect(order.order().cvStorageKey).toBe(cvStorageKey);
    expect(order.files.size).toBe(3);
    expect(order.record().files).toHaveLength(3);
  });

  it('starts the application again by itself, once its type is checked', async () => {
    const order = waiting();
    const before = order.order();
    await order.receive(mail({ parts: [{ name: 'CV.pdf', content: pdf('cv nuovo') }] }));
    const { cvStorageKey } = order.order();
    const bucket = { file: (key: string) => ({ async download() { return [order.files.get(key)!.content]; } }) };
    expect(await checkAssistedApplicationCv({ orderId: ORDER, key: cvStorageKey, db: order.store.db, bucket })).toMatchObject({ verdict: 'ok', detectedType: 'pdf' });
    expect(await maybeStartAutomation(before, order.order(), ORDER, { db: order.store.db, runEffect: order.runEffect, enabled: async () => true, nowMs: NOW }))
      .toMatchObject({ started: true });
    expect(order.flow().state).toBe('drafting');
    expect(order.order().automationNeedsCv).toBe(false);
    // From here it has a CV like any other: the next one mailed is kept, and replaces nothing.
    expect(await order.receive(mail({ id: 'two', parts: [{ name: 'CV.pdf', content: pdf('cv ancora') }] }))).toMatchObject({ cv: 'already_present', files: { kept: 1 } });
    expect(order.order().cvStorageKey).toBe(cvStorageKey);
  });

  it.each([[false], [undefined]])('replaces nothing when the order does not wait for one: automationNeedsCv %s', async (automationNeedsCv) => {
    const order = waiting({ automationNeedsCv });
    const content = pdf('cv nuovo');
    expect(await order.receive(mail({ parts: [{ name: 'CV.pdf', content }] }))).toMatchObject({ cv: 'already_present', files: { kept: 1, assigned: 0, missed: 0 } });
    expect(order.order()).toMatchObject({ cvStorageKey: FIRST, cvFileName: 'CV di prima.pdf' });
    expect(order.files.size).toBe(2);
    expect(await panelOf(order)).toEqual([expect.objectContaining({ name: 'CV.pdf', status: 'waiting', looksLikeCv: true, url: expect.stringContaining('mail-') })]);
  });

  it('a diploma or a letter is not one', async () => {
    const order = waiting();
    expect(await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('d') }, { name: 'Lettera.pdf', content: pdf('l') }] })))
      .toMatchObject({ cv: 'none', files: { kept: 2 } });
    expect(order.order()).toMatchObject({ cvStorageKey: FIRST, automationNeedsCv: true });
  });

  it('the same unreadable file is not one, a better photo with it is', async () => {
    const order = waiting();
    const page = { name: 'IMG_1.jpg', type: 'image/jpeg', content: photo };
    await order.receive(mail({ parts: [page] }));
    const second = order.order().cvStorageKey;
    expect(second).not.toBe(FIRST);
    // Still waiting: nothing could be read in this one either.
    expect(await order.receive(mail({ id: 'two', parts: [page] }))).toMatchObject({ cv: 'already_present' });
    expect(order.order().cvStorageKey).toBe(second);
    const sharp = (await import('sharp')).default;
    const sharper = await sharp(photo).modulate({ brightness: 1.1 }).jpeg({ quality: 90 }).toBuffer();
    expect(await order.receive(mail({ id: 'three', parts: [page, { ...page, name: 'IMG_2.jpg', content: sharper }] }))).toMatchObject({ cv: 'stored' });
    expect(order.order().cvStorageKey).not.toBe(second);
    for (const key of [FIRST, second]) expect(order.files.has(key)).toBe(true);
  });

  it('a file that arrived before the order asked is taken when it is mailed again', async () => {
    const order = waiting({ automationNeedsCv: false });
    const part = { name: 'CV.pdf', content: pdf('cv nuovo') };
    await order.receive(mail({ parts: [part] }));
    await order.store.db.collection('assisted_applications').doc(ORDER).set({ automationNeedsCv: true }, { merge: true });
    expect(await order.receive(mail({ id: 'two', parts: [part] }))).toMatchObject({ cv: 'stored' });
    expect((await panelOf(order)).map(({ name, status }: any) => `${name} ${status}`)).toEqual(['CV di prima.pdf previous_cv', 'CV.pdf cv']);
  });

  it('of two open orders, the one that waits for it', async () => {
    const OTHER = 'assisted_applications/order_ATTACH2';
    const order = waiting();
    await order.store.db.collection('assisted_applications').doc('order_ATTACH2')
      .set(orderDoc({ paidAt: new Date(NOW - HOUR).toISOString(), cvStorageKey: 'assisted-application-uploads/order_ATTACH2/cv.pdf' }));
    expect(await order.receive(mail({ parts: [{ name: 'CV.pdf', content: pdf('cv nuovo') }] }))).toMatchObject({ cv: 'stored' });
    expect(order.order().cvStorageKey).not.toBe(FIRST);
    expect(order.store.read(OTHER)!.cvStorageKey).toBe('assisted-application-uploads/order_ATTACH2/cv.pdf');
  });
});

describe('what cannot be kept', () => {
  it('a file over 20 MB is kept as it is, with a notice, and used for nothing by itself', async () => {
    const content = Buffer.concat([pdf('grande'), Buffer.alloc(20 * 1024 * 1024, 97)]);
    // Not in base64, where it would pass the 25 MB of a whole message.
    const [head, tail] = mail({ parts: [{ name: 'Diploma.pdf', content: Buffer.from('QUI') }] }).toString('latin1')
      .replace('Content-Transfer-Encoding: base64', 'Content-Transfer-Encoding: binary').split(Buffer.from('QUI').toString('base64'));
    const order = setup();
    expect(await order.receive(Buffer.concat([Buffer.from(head, 'latin1'), content, Buffer.from(tail, 'latin1')])))
      .toMatchObject({ files: { kept: 1, assigned: 0, missed: 0 } });
    const [stored] = [...order.files.values()];
    expect(stored.content.length).toBeGreaterThanOrEqual(content.length);
    const { files, missed } = (await order.page()).receivedFiles;
    expect(files).toEqual([expect.objectContaining({ name: 'Diploma.pdf', tooLarge: true })]);
    expect(missed).toEqual([]);
    // The order still waits for the diploma, and the candidate is told.
    expect(order.flow().heldBy).toEqual(['document:diploma']);
    expect(order.sent).toHaveLength(1);
    expect(chooseCv([{ name: 'CV.pdf', type: 'pdf', sure: true, size: content.length, kinds: kindsNamed('CV.pdf') }])).toBeNull();
  });

  it('a message too large leaves its trace, and the candidate is asked for the files on the page', async () => {
    const order = setup();
    const start = mail({ parts: [{ name: 'Diploma.pdf', content: pdf('x'.repeat(4000)) }] }).subarray(0, 1200);
    expect(await order.receive(start, { 'x-message-truncated': '31457280' }))
      .toEqual({ ok: true, matched: true, cv: 'none', reply: 'queued', files: { kept: 0, assigned: 0, missed: 1 } });
    expect(order.files.size).toBe(0);
    expect(order.flow().documents).toEqual({});
    expect(order.sent).toHaveLength(1);
    expect((await order.page()).receivedFiles).toMatchObject({ files: [], missed: [{ reason: 'message_too_large', size: 31457280 }] });
    expect(order.events()).toEqual([expect.objectContaining({ eventType: 'materials_received_by_email', filesKept: 0, filesMissed: 1 })]);
    // Once per message.
    await order.receive(start, { 'x-message-truncated': '31457280' });
    expect(order.record().missed).toHaveLength(1);
    expect(order.sent).toHaveLength(1);
  });

  it('a program is refused with a note, and the other files go on', async () => {
    const order = setup();
    expect(await order.receive(mail({ parts: [{ name: 'foto.exe', content: Buffer.from('MZ\u0090\u0000', 'latin1') }, { name: 'Diploma.pdf', content: pdf('1') }] })))
      .toMatchObject({ files: { kept: 1, assigned: 1, missed: 1 } });
    expect([...order.files.keys()].some((key) => key.endsWith('.exe'))).toBe(false);
    expect((await order.page()).receivedFiles.missed).toEqual([expect.objectContaining({ name: 'foto.exe', reason: 'program' })]);
  });

  it('storage that fails once is tried again; when it keeps failing the file is listed as missed', async () => {
    const once = setup({ failing: 1 });
    expect(await once.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('1') }] }))).toMatchObject({ files: { kept: 1, assigned: 1, missed: 0 } });
    const down = setup({ failing: 99 });
    expect(await down.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('1') }] }))).toMatchObject({ files: { kept: 0, missed: 1 } });
    expect((await down.page()).receivedFiles.missed).toEqual([expect.objectContaining({ name: 'Diploma.pdf', reason: 'storage_failed' })]);
    expect(down.sent).toHaveLength(1);
  });

  it('takes a whole message of 20 MB, and refuses only what Cloudflare would not deliver', async () => {
    const order = setup();
    const large = Buffer.concat([pdf('grande'), Buffer.alloc(14 * 1024 * 1024, 1)]);
    const raw = mail({ parts: [{ name: 'Diploma.pdf', content: large }] });
    expect(raw.length).toBeGreaterThan(18 * 1024 * 1024);
    expect(raw.length).toBeLessThan(MAX_RAW_MESSAGE_BYTES);
    expect(await order.receive(raw)).toMatchObject({ files: { kept: 1 } });
  });
});

describe('whose order', () => {
  it('a forged sender, a stranger and a closed order leave nothing anywhere', async () => {
    const parts = [{ name: 'Diploma.pdf', content: pdf('1') }];
    const forged = setup();
    expect(await forged.receive(mail({ parts, auth: 'fail' }))).toMatchObject({ matched: false, reason: 'unauthenticated' });
    const stranger = setup();
    expect(await stranger.receive(mail({ parts, from: 'altro@posta.example' }))).toMatchObject({ matched: false, reason: 'no_open_order' });
    const closed = setup({ order: { submissionStatus: 'submitted' } });
    expect(await closed.receive(mail({ parts }))).toMatchObject({ matched: false, reason: 'no_open_order' });
    for (const order of [forged, stranger, closed]) {
      expect(order.files.size).toBe(0);
      expect(order.record()).toBeUndefined();
    }
  });

  const OTHER = 'assisted_applications/order_ATTACH2';
  const other = (documents: any[], state = 'candidate_review') => ({
    [OTHER]: orderDoc({ paidAt: new Date(NOW - HOUR).toISOString(), cvStorageKey: 'assisted-application-uploads/order_ATTACH2/cv.pdf' }),
    [`${OTHER}/automation/flow`]: { state, round: 1, answers: {}, documents: {}, history: [], heldBy: documents.map(({ id }: any) => `document:${id}`), heldSince: NOW - HOUR },
    [`${OTHER}/ai_drafts/current`]: draftOf(documents),
  });

  it('with two open orders, the file goes to the one that waits for a document', async () => {
    const order = setup({ more: other([], 'owner_review') });
    expect(await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('1') }] }))).toMatchObject({ files: { assigned: 1 } });
    expect(order.flow().documents.diploma.files).toHaveLength(1);
  });

  it('with two orders waiting, it is used only for the one the reply quotes; otherwise the candidate says', async () => {
    const parts = [{ name: 'Diploma.pdf', content: pdf('1') }];
    const quoted = setup({ more: other([DIPLOMA]) });
    await quoted.receive(mail({ parts, text: `Ecco\n\n> Ordine / Order: ${ORDER}` }));
    expect(quoted.flow().documents.diploma.files).toHaveLength(1);
    const unclear = setup({ more: other([DIPLOMA]) });
    expect(await unclear.receive(mail({ parts }))).toMatchObject({ files: { kept: 1, assigned: 0 } });
    expect(unclear.store.read(`${OTHER}/automation/flow`)!.documents).toEqual({});
    expect((unclear.store.read(`${OTHER}/automation/received_files`) as any).files).toHaveLength(1);
  });
});

describe('the candidate\'s choices on the page', () => {
  const unclear = async () => {
    const order = setup({ documents: [DIPLOMA, PERMIT] });
    await order.receive(mail({ parts: [{ name: 'scan.pdf', content: pdf('scan') }] }));
    return { order, id: (await order.page()).receivedFiles.files[0].id };
  };

  it('a file becomes the document they say, and leaves with the application only then', async () => {
    const { order, id } = await unclear();
    expect(await order.act({ action: 'received_file_use', fileId: id, documentId: 'permesso' })).toMatchObject({ status: 200, body: { ok: true } });
    expect(order.flow()).toMatchObject({ heldBy: ['document:diploma'] });
    const [given] = order.flow().documents.permesso.files;
    expect(order.files.get(given.key)!.content.equals(pdf('scan'))).toBe(true);
    expect(order.files.size).toBe(1);
    expect((await order.page()).receivedFiles).toBeNull();
    // Twice: nothing more happens.
    expect(await order.act({ action: 'received_file_use', fileId: id, documentId: 'permesso' })).toMatchObject({ status: 409, body: { error: 'invalid_file' } });
    expect(order.flow().documents.permesso.files).toHaveLength(1);
  });

  it('a file they do not need is deleted, and does not come back with the same message', async () => {
    const { order, id } = await unclear();
    expect(await order.act({ action: 'received_file_remove', fileId: id })).toMatchObject({ status: 200 });
    expect(order.files.size).toBe(0);
    expect((await order.page()).receivedFiles).toBeNull();
    await order.receive(mail({ parts: [{ name: 'scan.pdf', content: pdf('scan') }] }));
    expect(order.files.size).toBe(0);
    // Mailed again on purpose, it is a new file.
    await order.receive(mail({ id: 'two', parts: [{ name: 'scan.pdf', content: pdf('scan') }] }));
    expect((await order.page()).receivedFiles.files).toHaveLength(1);
  });

  it('closes the note of a file that did not arrive', async () => {
    const order = setup();
    await order.receive(mail({ parts: [{ name: 'vuoto.pdf', content: Buffer.alloc(0) }] }));
    const [note] = (await order.page()).receivedFiles.missed;
    expect(await order.act({ action: 'received_file_remove', fileId: note.id })).toMatchObject({ status: 200 });
    expect((await order.page()).receivedFiles).toBeNull();
    expect((await loadAutomationForAdmin(order.store.db, ORDER, {})).receivedFiles.missed).toEqual([expect.objectContaining({ name: 'vuoto.pdf', dismissed: true })]);
  });

  it('refuses a document that is not asked for, and a file of nobody', async () => {
    const { order, id } = await unclear();
    expect(await order.act({ action: 'received_file_use', fileId: id, documentId: 'altro' })).toMatchObject({ status: 409, body: { error: 'invalid_document' } });
    expect(await order.act({ action: 'received_file_use', fileId: 'nessuno', documentId: 'diploma' })).toMatchObject({ status: 409, body: { error: 'invalid_file' } });
    expect(await order.act({ action: 'received_file_remove', fileId: 'nessuno' })).toMatchObject({ status: 409, body: { error: 'invalid_file' } });
  });
});

describe('the owner\'s panel', () => {
  it('shows every file with what became of it', async () => {
    const order = setup({ documents: [DIPLOMA, PERMIT] });
    await order.receive(mail({ parts: [{ name: 'Diploma.pdf', content: pdf('1') }, { name: 'scan.pdf', content: pdf('2') }] }));
    const { receivedFiles } = await loadAutomationForAdmin(order.store.db, ORDER, { signUrl: async (key: string) => `https://signed.example/${key}` });
    expect(receivedFiles.files).toEqual([
      expect.objectContaining({ name: 'Diploma.pdf', status: 'document', documentLabel: 'Diploma di commercio', url: null }),
      expect.objectContaining({ name: 'scan.pdf', status: 'waiting', url: expect.stringContaining('https://signed.example/') }),
    ]);
  });

  it('a file a browser could run is only ever a download', async () => {
    const order = setup({ documents: [DIPLOMA, PERMIT] });
    await order.receive(mail({ parts: [{ name: 'pagina.html', type: 'text/html', content: Buffer.from('<script>1</script>') }] }));
    expect([...order.files.values()][0].options).toMatchObject({ contentType: 'application/octet-stream', contentDisposition: 'attachment' });
  });
});

describe('the text of the reply', () => {
  it('drops the line a phone adds, and only that', () => {
    expect(candidateNotesFrom('Inviato da iPhone')).toBe('');
    expect(candidateNotesFrom('Ho il permesso G.\n\nSent from my iPhone')).toBe('Ho il permesso G.');
    expect(candidateNotesFrom('Von meinem iPhone gesendet')).toBe('');
    expect(candidateNotesFrom('Envoyé de mon iPhone')).toBe('');
    expect(candidateNotesFrom('Il diploma è stato inviato da mia sorella ieri')).toBe('Il diploma è stato inviato da mia sorella ieri');
  });
});
