import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { jsPDF } from 'jspdf';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { createMemoryFirestore } from './helpers/memoryFirestore';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { EMAIL_MESSAGE_MAX_BYTES, asPdf, emailMessageBytes, readableCv, sendableDocument, withLighterPictures } = await import('../scripts/assisted-application/lib/sendable-files.mjs');
const { fieldAccepts, mergedFileName, slotUploadNames, uploadNames, uploadPathsFor, withCompanions } = await import('../scripts/assisted-application/lib/portal/upload-files.mjs');
const { downloadExtraDocuments, submitApplication } = await import('../scripts/assisted-application/lib/submit.mjs');
const { convertCvImagesToPdf } = await import('../functions/src/lib/imageCvToPdf.js');
const { submissionGuard } = await import('../functions/src/assistedApplicationSubmissionGuard.js');
const { checkDraftTexts } = await import('../functions/src/assistedApplicationAiDraftCore.js');

// Owner rule of 2027-01-01: a file the candidate gave leaves with the application, converted when the other
// side needs it, or the owner is told. Nothing is left behind in silence.
const pagesOf = async (pdf: Buffer) => (await PDFDocument.load(pdf, { updateMetadata: false })).getPageCount();
const pdfOf = (text: string, pages = 1) => {
  const doc = new jsPDF();
  for (let page = 0; page < pages; page += 1) { if (page) doc.addPage(); doc.text(text, 20, 20); }
  return Buffer.from(doc.output('arraybuffer'));
};
const noise = (length: number, seed = '') => {
  const out = Buffer.alloc(length);
  for (let offset = 0, counter = 0; offset < length; counter += 1) offset += createHash('sha256').update(`${seed}${counter}`).digest().copy(out, offset);
  return out;
};
const page = (width: number, height: number, seed: number) => sharp({ create: { width, height, channels: 3, background: { r: seed, g: 200, b: 240 } } });
const scannedTiff = async (pages: number) => sharp(
  await Promise.all(Array.from({ length: pages }, (_, index) => page(600, 800, 40 * index).png().toBuffer())), { join: { animated: true } },
).tiff().toBuffer();
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(64)]);
const odt = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('mimetypeapplication/vnd.oasis.opendocument.text')]);

/** The programs of the runner, as a stand-in: every command is there, each writes the file it was asked for. */
function programs(outputs: Record<string, Array<[string, Buffer]>> = {}) {
  const inputs: Record<string, Buffer> = {};
  const run = vi.fn(async (command: string, args: string[], options: any = {}) => {
    if (command === 'bash') return { stdout: '' };
    const files = outputs[command];
    if (!files) throw new Error(`no ${command}`);
    const dir = options.env.HOME;
    const input = args.find((arg) => arg.startsWith(dir) && /\.(?:heic|odt|rtf|txt|docx|doc)$/.test(arg))!;
    inputs[command] = await readFile(input);
    for (const [name, content] of files) await writeFile(path.join(dir, name), content);
    return { stdout: '' };
  });
  return { run, inputs };
}

describe('a CV in any format', () => {
  it('leaves PDF, DOCX and DOC untouched', async () => {
    const pdf = pdfOf('Curriculum');
    expect(await readableCv(pdf, 'cv.pdf')).toEqual({ buffer: pdf, type: 'pdf', sourceType: 'pdf', convertedFrom: null });
  });

  it('reads a photo and every page of a scanned TIFF as a PDF', async () => {
    const photo = await readableCv(await page(900, 1200, 10).webp().toBuffer(), 'cv.webp');
    expect(photo).toMatchObject({ type: 'pdf', sourceType: 'webp', convertedFrom: 'webp' });
    expect(await pagesOf(photo.buffer)).toBe(1);
    const scan = await readableCv(await scannedTiff(3), 'cv.tiff');
    expect(scan).toMatchObject({ type: 'pdf', convertedFrom: 'tiff' });
    expect(await pagesOf(scan.buffer)).toBe(3);
    expect((await convertCvImagesToPdf([await scannedTiff(2), await page(600, 800, 1).jpeg().toBuffer()]))?.pageCount).toBe(3);
  });

  it('reads an iPhone photo with the converter of the machine', async () => {
    const jpg = await page(900, 1200, 90).jpeg().toBuffer();
    for (const [platform, command] of [['linux', 'heif-convert'], ['darwin', 'sips']]) {
      const { run } = programs({ [command]: [['page.jpg', jpg], ['page-depth.jpg', jpg]] });
      const cv = await readableCv(HEIC, 'IMG_0001.HEIC', { run, platform });
      expect(cv).toMatchObject({ type: 'pdf', sourceType: 'heic', convertedFrom: 'heic' });
      // The depth map libheif writes next to the picture is no page.
      expect(await pagesOf(cv.buffer)).toBe(1);
    }
  });

  it('reads a text document through LibreOffice, without the secrets of the job', async () => {
    const { run } = programs({ soffice: [['cv.pdf', pdfOf('Curriculum da ODT')]] });
    vi.stubEnv('ASSISTED_APPLICATION_TEST_SECRET', 'x');
    expect(await readableCv(odt, 'cv.odt', { run })).toMatchObject({ type: 'pdf', convertedFrom: 'odt' });
    const office = run.mock.calls.find(([command]) => command === 'soffice')!;
    expect(Object.keys(office[2].env).sort()).toEqual(['HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR']);
    vi.unstubAllEnvs();
  });

  it('keeps the accents of a text written by an old editor', async () => {
    const { run, inputs } = programs({ soffice: [['cv.pdf', pdfOf('testo')]] });
    await asPdf(Buffer.from('Perché è così', 'latin1'), 'txt', { run });
    expect(inputs.soffice.toString('utf8')).toBe('\ufeffPerché è così');
  });

  it('says it cannot be read, and hands back the same file, when nothing opens it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sheet = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('xl/workbook.xml')]);
    expect(await readableCv(sheet, 'cv.xlsx')).toEqual({ buffer: sheet, type: null, sourceType: 'xlsx', convertedFrom: null });
    // No converter on the machine, or one that fails: the same answer, never a throw.
    expect(await readableCv(HEIC, 'cv.heic', { run: programs().run, platform: 'linux' })).toMatchObject({ type: null, sourceType: 'heic' });
    vi.restoreAllMocks();
  });
});

describe('a requested document on its way out', () => {
  it('turns a picture of an unusual format into a JPG, a scanned TIFF into a PDF', async () => {
    for (const type of ['webp', 'gif', 'avif'] as const) {
      const sent = await sendableDocument(await page(500, 700, 30).toFormat(type).toBuffer(), type);
      expect(sent).toMatchObject({ type: 'jpg', convertedFrom: type });
      expect((await sharp(sent.buffer).metadata()).format).toBe('jpeg');
    }
    expect(await sendableDocument(await page(600, 800, 5).tiff().toBuffer(), 'tiff')).toMatchObject({ type: 'jpg', convertedFrom: 'tiff' });
    const scan = await sendableDocument(await scannedTiff(4), 'tiff');
    expect(scan).toMatchObject({ type: 'pdf', convertedFrom: 'tiff' });
    expect(await pagesOf(scan.buffer)).toBe(4);
  });

  it('leaves the common formats, and what it cannot convert, exactly as they are', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const type of ['pdf', 'jpg', 'png', 'docx', 'doc', 'xlsx', 'pages', 'zip', 'bin']) {
      const buffer = Buffer.from(`contenuto ${type}`);
      expect(await sendableDocument(buffer, type, { run: programs().run })).toEqual({ buffer, type, convertedFrom: null });
    }
    // A broken picture stays what it was.
    expect(await sendableDocument(Buffer.from('rotto'), 'webp')).toMatchObject({ type: 'webp', convertedFrom: null });
    vi.restoreAllMocks();
  });

  it('makes the photos lighter, never the other files', async () => {
    const photo = await sharp(noise(3600 * 2700 * 3), { raw: { width: 3600, height: 2700, channels: 3 } }).png().toBuffer();
    const pdf = pdfOf('Diploma');
    const [document] = await withLighterPictures([{ slot: 'extra_1', files: [
      { fileName: 'Diploma_1_Mario_Rossi.png', buffer: photo, type: 'png' }, { fileName: 'Diploma_2_Mario_Rossi.pdf', buffer: pdf, type: 'pdf' },
    ] }] as any) as any;
    expect(document.slot).toBe('extra_1');
    expect(document.files[0]).toMatchObject({ fileName: 'Diploma_1_Mario_Rossi.jpg', type: 'jpg', convertedFrom: 'png' });
    expect(document.files[0].buffer.length).toBeLessThan(photo.length / 2);
    expect(document.files[1]).toEqual({ fileName: 'Diploma_2_Mario_Rossi.pdf', buffer: pdf, type: 'pdf' });
  }, 60_000);
});

describe('the files of a portal field', () => {
  let dir = '';
  const at = (name: string) => path.join(dir, name);
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'aa-upload-'));
    await writeFile(at('Pagelle_1_Mario_Rossi.pdf'), pdfOf('Pagella', 2));
    await writeFile(at('Pagelle_2_Mario_Rossi.jpg'), await page(600, 800, 20).jpeg().toBuffer());
    await writeFile(at('Diploma_Mario_Rossi.pdf'), pdfOf('Diploma'));
    await writeFile(at('Lettera_Mario_Rossi.docx'), 'PK');
    await writeFile(at('Foglio_Mario_Rossi.xlsx'), 'PK');
  });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it('reads what a field lists, and takes a list it does not understand as no limit', () => {
    expect(fieldAccepts('', 'heic')).toBe(true);
    expect(fieldAccepts('*/*', 'odt')).toBe(true);
    expect(fieldAccepts('.pdf, .DOCX', 'docx')).toBe(true);
    expect(fieldAccepts('pdf,jpeg', 'jpg')).toBe(true);
    expect(fieldAccepts('image/*', 'png')).toBe(true);
    expect(fieldAccepts('image/*', 'pdf')).toBe(false);
    expect(fieldAccepts('application/pdf', 'docx')).toBe(false);
    expect(fieldAccepts('application/x-pdf', 'pdf')).toBe(true);
  });

  it('gives a field of one file the whole document as one PDF', async () => {
    const files = [at('Pagelle_1_Mario_Rossi.pdf'), at('Pagelle_2_Mario_Rossi.jpg')];
    expect(await uploadPathsFor(files, { multiple: true })).toEqual(files);
    const [merged, ...others] = await uploadPathsFor(files, { multiple: false, accept: '.pdf' });
    expect(others).toEqual([]);
    expect(merged).toBe(at('Pagelle_Mario_Rossi.pdf'));
    const pdf = await PDFDocument.load(await readFile(merged), { updateMetadata: false });
    expect(pdf.getPageCount()).toBe(3);
    expect(pdf.getTitle()).toBe('Pagelle Mario Rossi');
    // A second look at the same field does not make it again.
    expect(await uploadPathsFor(files, { multiple: false })).toEqual([merged]);
  });

  it('puts a Word file into a field for PDFs as a PDF, or tries it as it is', async () => {
    const convert = vi.fn(async () => pdfOf('Lettera'));
    expect(await uploadPathsFor([at('Lettera_Mario_Rossi.docx')], { accept: '.pdf,.docx', convert })).toEqual([at('Lettera_Mario_Rossi.docx')]);
    expect(convert).not.toHaveBeenCalled();
    expect(await uploadPathsFor([at('Lettera_Mario_Rossi.docx')], { accept: 'image/*', convert })).toEqual([at('Lettera_Mario_Rossi.docx')]);
    expect(await uploadPathsFor([at('Lettera_Mario_Rossi.docx')], { accept: '.pdf', convert })).toEqual([at('Lettera_Mario_Rossi.pdf')]);
  });

  it('stops when a file cannot go in, instead of leaving it out', async () => {
    const convert = async () => null;
    await expect(uploadPathsFor([at('Foglio_Mario_Rossi.xlsx')], { accept: '.pdf', convert })).rejects.toThrow('document_not_accepted');
    await expect(uploadPathsFor([at('Diploma_Mario_Rossi.pdf'), at('Foglio_Mario_Rossi.xlsx')], { convert })).rejects.toThrow('document_not_accepted');
    await expect(uploadPathsFor([at('Pagelle_1_Mario_Rossi.pdf'), at('Diploma_Mario_Rossi.pdf')], { accept: 'image/*' })).rejects.toThrow('document_not_accepted');
    // No list, no limit: the portal's own answer decides.
    expect(await uploadPathsFor([at('Foglio_Mario_Rossi.xlsx')], { convert })).toEqual([at('Foglio_Mario_Rossi.xlsx')]);
  });

  it('names the PDF of several files after them, never like one of them', () => {
    expect(mergedFileName(['Pagelle_1_Mario_Rossi.pdf', 'Pagelle_2_Mario_Rossi.jpg'])).toBe('Pagelle_Mario_Rossi.pdf');
    expect(mergedFileName(['Diploma_Mario_Rossi.pdf', 'Pagelle_1_Mario_Rossi.pdf', 'Pagelle_2_Mario_Rossi.pdf'])).toBe('Diploma_Pagelle_Mario_Rossi.pdf');
    for (const names of [['A_Mario.pdf', 'A_2_Mario.pdf'], ['A.pdf', 'A_2.pdf'], ['Diploma.pdf', 'Diploma_Mario.pdf']]) {
      expect(names).not.toContain(mergedFileName(names));
    }
    expect(uploadNames(['/x/CV_Mario_Rossi.docx'])).toEqual(['CV_Mario_Rossi.docx', 'CV_Mario_Rossi.pdf']);
    const files = { cv: '/x/CV.pdf', extra_1: ['/x/Diploma_Mario.pdf'], extra_2: ['/x/Pagelle_Mario.pdf'] };
    // The shared PDF is one file on the page: it belongs to the first document only.
    expect(slotUploadNames(files, 'extra_1')).toEqual(['Diploma_Mario.pdf', 'Diploma_Pagelle_Mario.pdf']);
    expect(slotUploadNames(files, 'extra_2')).toEqual(['Pagelle_Mario.pdf']);
  });

  it('sends every requested document through the one generic field of a form', () => {
    const files = { cv: '/x/CV.pdf', extra_1: ['/x/a.pdf'], extra_2: ['/x/b.pdf'], extra_3: ['/x/c.pdf'], photo: ['/x/p.jpg'] };
    const fields = [{ id: 'f1', label: 'Weitere Unterlagen' }, { id: 'f2', label: 'Diplom' }];
    const upload = (fieldId: string, document: string) => ({ fieldId, action: 'upload', document });
    expect(withCompanions([upload('f1', 'extra_1')], fields, files)).toEqual([{ ...upload('f1', 'extra_1'), companions: ['extra_2', 'extra_3'] }]);
    // What has its own field, or went in already, is not sent twice.
    expect(withCompanions([upload('f1', 'extra_1'), upload('f2', 'extra_2')], fields, files, (slot) => slot === 'extra_3'))
      .toEqual([upload('f1', 'extra_1'), upload('f2', 'extra_2')]);
    // A field for one kind of document takes no other.
    expect(withCompanions([upload('f2', 'extra_2')], fields, files)).toEqual([upload('f2', 'extra_2')]);
  });
});

describe('the application that leaves', () => {
  const ORDER = 'order_FILES1';
  const UPLOADS = `assisted-application-uploads/${ORDER}`;
  const NOW = Date.UTC(2027, 0, 4, 9);
  const CV_TEXT = 'Mario Rossi\nImpiegato di magazzino\nMagazzino Esempio, Lugano, 2018 – 2023';
  const order = {
    jobId: 'magazzino-esempio-1', jobUrl: 'https://jobs.example.ch/magazzino/1', jobTitle: 'Impiegato di magazzino', companyName: 'Magazzino Esempio SA',
    locale: 'it', applicantName: 'Mario Rossi', applicantEmail: 'mario.rossi@example.com', applicantPhone: '+41 79 000 00 00', cvStorageKey: `${UPLOADS}/1-cv.odt`,
  };
  const draftFor = (over: Record<string, any> = {}) => {
    const draft: Record<string, any> = {
      status: 'ready', round: 1, language: 'it', candidateType: { type: 'qualified', sector: 'other' },
      profile: { fullName: 'Mario Rossi', experience: [], education: [], languages: [], skills: [], certifications: [] },
      job: { title: 'Impiegato di magazzino', applyUrl: '' }, channel: { type: 'email', email: 'hr@esempio.ch', applyUrl: '' },
      coverLetter: { text: 'Gentili Signore e Signori\n\nLavoro in magazzino dal 2018.\n\nCordiali saluti' },
      applicationEmail: { to: 'hr@esempio.ch', subject: 'Candidatura – Mario Rossi', body: 'Gentili Signore e Signori\n\nin allegato il mio CV.\n\nCordiali saluti' },
      // A letter kept on the draft leaves as it is: no renderer is needed here.
      coverLetterPdfKey: `${UPLOADS}/ai-cover-letter-r1-1.pdf`, coverLetterRenderer: 'typst', questions: [], formAnswers: [],
      factSources: { text: CV_TEXT, posting: 'Cerchiamo un impiegato di magazzino.', order: '' }, tailoredCv: null,
      requiredDocuments: [{ id: 'attestati', label: 'Attestati', kind: 'reference', required: true }, { id: 'diploma', label: 'Diploma', kind: 'diploma', required: false }],
      ...over,
    };
    const factCheck = checkDraftTexts({ coverLetter: draft.coverLetter.text, emailSubject: draft.applicationEmail.subject, emailBody: draft.applicationEmail.body }, draft.factSources, { language: 'it' });
    return { ...draft, factCheck: { ...factCheck, basis: 'pdf_text' }, factCheckAcknowledgedAt: 1 };
  };
  const documentKey = (id: string, index: number, type: string) => `${UPLOADS}/doc-${id}-${index}-abcd1234.${type}`;
  const flowWith = (documents: Record<string, Array<[string, Buffer]>>, stored: Map<string, Buffer>) => ({
    round: 1, answers: {},
    documents: Object.fromEntries(Object.entries(documents).map(([id, files]) => [id, { files: files.map(([name, content], index) => {
      const detectedType = name.split('.').pop()!;
      const key = documentKey(id, index, detectedType);
      stored.set(key, content);
      return { key, name, detectedType, size: content.length };
    }) }])),
  });
  function bucketWith(stored: Map<string, Buffer>) {
    stored.set(`${UPLOADS}/ai-cover-letter-r1-1.pdf`, pdfOf('Lettera'));
    return {
      stored,
      saved: new Map<string, any>(),
      file(key: string) {
        return {
          save: async (content: Buffer | string, options: any) => { stored.set(key, Buffer.from(content)); this.saved.set(key, options); },
          download: async () => { if (!stored.has(key)) throw Object.assign(new Error('missing'), { code: 404 }); return [stored.get(key)]; },
          delete: async () => { stored.delete(key); },
        };
      },
    };
  }
  const fetchImpl = async (url: string, init: any = {}) => (url.startsWith('https://cdn.frontaliereticino.ch/data/job-detail/')
    ? new Response(init.method === 'HEAD' ? null : '{}', { status: 200 })
    : new Response(`<main><p>${'Impiegato di magazzino. '.repeat(30)}</p><a>Candidati</a></main>`, { status: 200, headers: { 'content-type': 'text/html' } }));
  async function submit({ documents = {}, draft = draftFor(), ...extra }: Record<string, any>) {
    const stored = new Map<string, Buffer>();
    const flow = flowWith(documents, stored);
    const bucket = bucketWith(stored);
    const store = createMemoryFirestore({ [`assisted_applications/${ORDER}`]: order });
    const sendCascade = vi.fn(async () => ({ failed: [], sent: [{ provider: 'resend', messageId: 'm1' }] }));
    const event: any = await submitApplication({
      order, orderId: ORDER, flow, draft, bucket, runKey: Buffer.alloc(32, 7), nowMs: NOW, sendCascade, cvBuffer: pdfOf('Curriculum'), cvType: 'pdf',
      resolve: async () => [{ address: '93.184.216.34', family: 4 }], fetchImpl, log: () => {}, submissionGuard: submissionGuard(store.db, ORDER, 1), ...extra,
    } as any);
    const attachments = ((sendCascade.mock.calls as any)[0]?.[0]?.[0]?.payload.attachments || []) as Array<{ filename: string; content: string }>;
    return { event, bucket, store, sendCascade, attachments };
  }

  it('attaches every file by e-mail: converted when it can be, else as the candidate gave it, and keeps what left', async () => {
    const table = Buffer.from('PK foglio');
    const { event, bucket, attachments } = await submit({
      cvConvertedFrom: 'odt',
      documents: { attestati: [['uno.webp', await page(500, 700, 30).webp().toBuffer()], ['ore.xlsx', table]] },
    });
    expect(event).toMatchObject({ type: 'submit_succeeded', channel: 'email' });
    expect(attachments.map((item) => item.filename)).toEqual(['CV_Mario_Rossi.pdf', expect.stringContaining('Mario_Rossi.pdf'), 'Attestati_1_Mario_Rossi.jpg', 'Attestati_2_Mario_Rossi.xlsx']);
    expect(Buffer.from(attachments[3].content, 'base64')).toEqual(table);
    const keys = event.sent.files.map((file: any) => file.key);
    // The CV and the picture left in another format than the stored one: the copy that left is kept next to the order.
    expect(keys[0]).toBe(`${UPLOADS}/sent-r1-${NOW}-cv-1.pdf`);
    expect(keys[2]).toBe(`${UPLOADS}/sent-r1-${NOW}-document-3.jpg`);
    expect(bucket.saved.get(keys[2]).contentType).toBe('image/jpeg');
    expect(bucket.stored.get(keys[2])!.toString('base64')).toBe(attachments[2].content);
    expect(keys[3]).toBe(documentKey('attestati', 1, 'xlsx'));
    expect(event.sent.notSent).toEqual([]);
  }, 60_000);

  it('makes photos lighter to fit an e-mail, and sends nothing when the files are still too many', async () => {
    // 18 MiB of files, under 25 MB as files and over it as a message (review of #24390).
    const half = 9 * 1024 * 1024;
    expect(half * 2).toBeLessThan(EMAIL_MESSAGE_MAX_BYTES);
    const { event, sendCascade, store, bucket } = await submit({ documents: { attestati: [['a.zip', noise(half, 'a')], ['b.zip', noise(half, 'b')]] } });
    expect(event).toEqual({ type: 'submit_failed', error: 'attachments_too_large' });
    expect(sendCascade).not.toHaveBeenCalled();
    // Nothing claimed and nothing recorded as sent: the candidate's files are where they were.
    expect(store.read(`assisted_applications/${ORDER}/automation/submission`)).toBeUndefined();
    expect([...bucket.stored.keys()].some((key) => key.includes('/sent-'))).toBe(false);
    expect(bucket.stored.has(documentKey('attestati', 0, 'zip'))).toBe(true);

    const photo = await sharp(noise(2600 * 2000 * 3), { raw: { width: 2600, height: 2000, channels: 3 } }).png().toBuffer();
    const messageOf = (sizes: number[]) => emailMessageBytes({ attachments: sizes.map((size) => ({ name: 'x.png', size })) });
    expect(messageOf([photo.length, photo.length])).toBeGreaterThan(EMAIL_MESSAGE_MAX_BYTES);
    const lighter = await submit({ documents: { attestati: [['a.png', photo], ['b.png', photo]] } });
    expect(lighter.event).toMatchObject({ type: 'submit_succeeded' });
    expect(messageOf(lighter.attachments.map((item) => Buffer.from(item.content, 'base64').length))).toBeLessThan(EMAIL_MESSAGE_MAX_BYTES);
  }, 90_000);

  it('weighs an e-mail as the employer receives it, never less than the message written out', () => {
    const lines = (content: Buffer) => content.toString('base64').replace(/.{1,76}/g, '$&\r\n');
    const attachments = [['CV_Mario_Rossi.pdf', 7_000_001], ['Attestati_è_Mario_Rossi.jpg', 10_500_000], ['nota.txt', 1]].map(([name, size]) => ({ name: String(name), content: noise(Number(size), String(name)) }));
    const text = 'Gentili signore, egregi signori, in allegato trovate la mia candidatura perché è completa.\n'.repeat(20);
    const html = `<p>${text}</p>`;
    const subject = 'Candidatura – addetto al magazzino';
    const part = (type: string, name: string, body: Buffer) => `--frontiera\r\nContent-Type: ${type}; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(body)}\r\n`;
    const written = Buffer.byteLength(`From: candidature@example.test\r\nTo: lavoro@example.test\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="frontiera"\r\n\r\n`
      + part('text/plain', '', Buffer.from(text)) + part('text/html', '', Buffer.from(html))
      + attachments.map(({ name, content }) => part('application/octet-stream', name, content)).join('') + '--frontiera--\r\n');
    const estimate = emailMessageBytes({ subject, text, html, attachments: attachments.map(({ name, content }) => ({ name, size: content.length })) });
    expect(estimate).toBeGreaterThanOrEqual(written);
    expect(estimate - written).toBeLessThan(64 * 1024);
    // The same files are 17.5 MB before the encoding.
    expect(written).toBeGreaterThan(23_000_000);
  });

  it('tells the owner which files the form had no field for', async () => {
    const uploads = [{ document: 'cv' }, { document: 'extra_1', files: 1 }];
    const portalRunner = vi.fn(async (ctx: any) => {
      const finalUrl = 'https://jobs.lever.co/esempio/1/confirmation';
      await ctx.onBeforeSubmit({ uploads, formBinding: 'f'.repeat(64) });
      await ctx.onReceipt({ finalUrl });
      return { event: { type: 'submit_succeeded', channel: 'portal' }, evidence: { steps: [], uploads, finalUrl } };
    });
    const { event } = await submit({
      draft: draftFor({ channel: { type: 'lever', applyUrl: 'https://jobs.lever.co/esempio/1/apply' } }), codex: vi.fn(), portalRunner,
      documents: { attestati: [['uno.pdf', pdfOf('Attestato')]], diploma: [['diploma.pdf', pdfOf('Diploma')]] },
    });
    expect(event).toMatchObject({ type: 'submit_succeeded', channel: 'lever', documentsLeft: 1 });
    expect(event.sent.files.map((file: any) => file.name)).toEqual(['CV_Mario_Rossi.pdf', 'Attestati_Mario_Rossi.pdf']);
    expect(event.sent.notSent).toEqual([{ kind: 'document', name: 'Diploma_Mario_Rossi.pdf', key: documentKey('diploma', 0, 'pdf') }]);
  }, 60_000);

  it('gives every file its own name, also when two documents are called the same or like the CV', async () => {
    const stored = new Map<string, Buffer>();
    const documents = ['cv', 'attestato', 'altro'].map((id) => ({ id, label: id === 'cv' ? 'CV' : 'Attestato', kind: 'other', required: false }));
    const flow = flowWith({ cv: [['x.pdf', pdfOf('a')]], attestato: [['y.jpg', Buffer.from('b')]], altro: [['z.pdf', pdfOf('c')]] }, stored);
    const extras = await downloadExtraDocuments({ bucket: bucketWith(stored), draft: { language: 'it', requiredDocuments: documents }, flow, orderId: ORDER, name: 'Mario Rossi' });
    const names = extras.flatMap((document: any) => document.files.map((file: any) => file.fileName));
    expect(names).toHaveLength(3);
    // The run writes them side by side, and may turn each into a PDF of the same name.
    expect(new Set([...names.map((name: string) => name.replace(/\.[^.]*$/, '')), 'CV_Mario_Rossi']).size).toBe(4);
  });
});
