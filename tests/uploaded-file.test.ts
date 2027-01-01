import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_UPLOAD_BYTES, classifyUploadedFile, isProgramFile, isUploadedFileType, refusedUpload, sentFileExtension, uploadContentType, uploadMetadata,
} from '../functions/src/lib/uploadedFileType.js';
import { fitPhoto } from '../functions/src/lib/fitPhoto.js';
import { MAX_UPLOAD_BYTES as CLIENT_MAX_UPLOAD_BYTES, uploadProblemText, type UploadProblem } from '../services/uploadedFile';
import { ReviewRequestError, sendReviewAction } from '../services/assistedApplicationReviewService';
import itCore from '../services/locales/it-core';
import enCore from '../services/locales/en-core';
import deCore from '../services/locales/de-core';
import frCore from '../services/locales/fr-core';

const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const zip = (part: string) => Buffer.concat([ZIP, Buffer.from(part)]);
const ole = (stream: string) => Buffer.concat([OLE, Buffer.from(stream, 'utf16le')]);

describe('what an uploaded file is', () => {
  it.each([
    ['a PDF', Buffer.from('%PDF-1.7'), 'x.pdf', 'pdf'],
    ['a PDF after a few stray bytes', Buffer.from('\r\n\r\n%PDF-1.4'), 'x', 'pdf'],
    ['a Word file', zip('word/document.xml'), 'cv.docx', 'docx'],
    ['a LibreOffice text under a Word name', zip('mimetypeapplication/vnd.oasis.opendocument.text'), 'cv.docx', 'odt'],
    ['an Excel sheet', zip('xl/workbook.xml'), 'x', 'xlsx'],
    ['a Pages document', zip('Index/Document.iwa'), 'x', 'pages'],
    ['an archive', zip('foto1.jpg'), 'foto.zip', 'zip'],
    ['an old Word file', ole('WordDocument'), 'cv', 'doc'],
    ['an Outlook message', ole('__substg1.0_0037001F'), 'mail', 'msg'],
    ['a rich text', Buffer.from('{\\rtf1'), 'x', 'rtf'],
    ['a plain text, by its name', Buffer.from('Ciao'), 'Nota.TXT', 'txt'],
    ['text that only claims to be a PDF', Buffer.from('Ciao'), 'cv.pdf', 'bin'],
    ['a script, without its extension', Buffer.from('echo'), 'installa.sh', 'bin'],
    ['no name and unknown bytes', Buffer.from([1, 2, 3]), '', 'bin'],
  ])('recognises %s', (_, content, name, type) => {
    expect(classifyUploadedFile(content, name)).toBe(type);
    expect(isUploadedFileType(type)).toBe(true);
    expect(refusedUpload(content)).toBeNull();
  });

  it('refuses only an empty file and a program', () => {
    expect(refusedUpload(Buffer.alloc(0))).toBe('empty');
    for (const head of [[0x4d, 0x5a], [0x7f, 0x45, 0x4c, 0x46], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe], [0x23, 0x21]]) {
      expect(isProgramFile(Buffer.from([...head, 0, 0]))).toBe(true);
      expect(refusedUpload(Buffer.from([...head, 0, 0]))).toBe('program');
    }
  });

  it('serves what a browser must not open as a download', () => {
    for (const type of ['html', 'svg', 'xml', 'txt', 'bin', 'zip']) {
      expect(uploadContentType(type)).toBe('application/octet-stream');
      expect(uploadMetadata(type)).toEqual({ contentType: 'application/octet-stream', contentDisposition: 'attachment' });
    }
    expect(uploadMetadata('pdf')).toEqual({ contentType: 'application/pdf' });
    expect(uploadMetadata('docx').contentDisposition).toBe('attachment');
    for (const type of ['../x', 'PDF', '', 'exe', 'sh', 'averylongone']) expect(isUploadedFileType(type)).toBe(false);
  });

  it('names the copy that leaves by what it is, never as a PDF it is not', () => {
    expect(sentFileExtension('heic', 'foto.jpg')).toBe('heic');
    expect(sentFileExtension('bin', 'cifrato.p7m')).toBe('p7m');
    expect(sentFileExtension('bin', 'installa.sh')).toBe('bin');
    expect(sentFileExtension('bin')).toBe('bin');
  });

  it('has one limit in the browser and on the server, and it fits one request in base64', () => {
    expect(CLIENT_MAX_UPLOAD_BYTES).toBe(MAX_UPLOAD_BYTES);
    expect((MAX_UPLOAD_BYTES * 4) / 3 + 64 * 1024).toBeLessThan(32 * 1024 * 1024);
  });

  it('says in the four languages why a file is not saved yet, naming it', () => {
    const problems: UploadProblem[] = ['empty', 'program', 'tooLarge', 'notOpened', 'noRoom', 'failed'];
    for (const strings of [itCore, enCore, deCore, frCore] as Array<Record<string, string>>) {
      const t = (key: string, params: Record<string, string | number> = {}) => Object.entries(params)
        .reduce((value, [name, replacement]) => value.replaceAll(`{${name}}`, String(replacement)), strings[key] || '');
      const words = problems.map((problem) => uploadProblemText(t, problem, 'attestato.pdf', { maxFiles: 15 }));
      for (const message of words) expect(message).toContain('attestato.pdf');
      for (const message of words) expect(message).not.toMatch(/[{}–—]/);
      expect(new Set(words).size).toBe(problems.length);
    }
  });
});

describe('a photo within a field’s limits', () => {
  it('is converted and reduced, and null when it cannot be read or does not fit', async () => {
    const { default: sharp } = await import('sharp');
    const picture = sharp({ create: { width: 1500, height: 1500, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 40 } } });
    const webp = await picture.webp({ quality: 95 }).toBuffer();
    const fitted = await fitPhoto(webp, { maxBytes: 150 * 1024 });
    expect(fitted?.type).toBe('jpg');
    expect(fitted!.buffer.length).toBeLessThanOrEqual(150 * 1024);
    expect((await fitPhoto(webp, { maxBytes: 5 * 1024 * 1024, types: ['png'] }))?.type).toBe('png');
    expect(await fitPhoto(webp, { maxBytes: 100 })).toBeNull();
    expect(await fitPhoto(webp, { maxBytes: 5 * 1024 * 1024, types: [] })).toBeNull();
    expect(await fitPhoto(Buffer.from('not a picture'), { maxBytes: 1024 })).toBeNull();
  }, 60_000);
});

describe('an upload whose connection drops', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const send = async (fetch: ReturnType<typeof vi.fn>, action: any = 'document_upload') => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetch);
    const outcome = sendReviewAction('token', action, { documentId: 'degree', contentBase64: 'AAAA' }).then((value) => ({ value }), (error) => ({ error }));
    await vi.runAllTimersAsync();
    return outcome as Promise<{ value?: unknown; error?: any }>;
  };

  it('is sent again by itself with the same id, so it is stored once', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('upstream', { status: 503 }))
      .mockResolvedValueOnce(json(200, { ok: true, state: 'candidate_review' }));
    expect(await send(fetch)).toEqual({ value: { ok: true, state: 'candidate_review' } });
    const ids = fetch.mock.calls.map(([, init]) => JSON.parse(init.body).uploadId);
    expect(ids).toHaveLength(3);
    expect(ids[0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(new Set(ids).size).toBe(1);
  });

  it('stops after two more attempts, and never repeats a refusal or another action', async () => {
    const down = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    expect((await send(down)).error).toBeInstanceOf(TypeError);
    expect(down).toHaveBeenCalledTimes(3);
    const refused = vi.fn(async () => json(400, { error: 'file_empty' }));
    expect((await send(refused)).error).toBeInstanceOf(ReviewRequestError);
    expect(refused).toHaveBeenCalledOnce();
    const approve = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await send(approve, 'approve');
    expect(approve).toHaveBeenCalledOnce();
  });
});
