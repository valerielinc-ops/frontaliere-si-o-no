/**
 * A candidate's file in a format an employer opens and a portal takes.
 *
 * The site keeps every file a person gives it (owner rule of 2027-01-01, functions/src/lib/uploadedFileType.js).
 * Here, on the way out, what is no PDF, Word, JPG or PNG becomes one when it can:
 *   photos and scans  WEBP, GIF, AVIF, TIFF with sharp, an iPhone's HEIC with libheif (sips on a Mac): a JPG,
 *                     or a PDF with every page of a scanned TIFF;
 *   text documents    ODT, RTF, TXT, the Word templates and the old Works ones with LibreOffice: a PDF.
 * What cannot be converted stays as the person gave it: an e-mail carries it as it is, a portal that refuses
 * it stops the run for the owner (portal/upload-files.mjs). Nothing is dropped here, and nothing is shortened:
 * a converter that might leave out a part (Apple Pages, spreadsheets, slides) is not used.
 */

import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { convertCvImagesToPdf } from '../../../functions/src/lib/imageCvToPdf.js';
import { classifyUploadedFile } from '../../../functions/src/lib/uploadedFileType.js';
import { converterEnv, ensurePackages } from './cv-text.mjs';
import { convertWithLibreOffice } from './docx-inplace.mjs';

const execFile = promisify(execFileCallback);

/** What leaves as it is: every employer opens these, and the portals name them. */
export const COMMON_TYPES = new Set(['pdf', 'jpg', 'png', 'docx', 'doc']);
const CV_TYPES = new Set(['pdf', 'docx', 'doc']);
const SHARP_TYPES = new Set(['jpg', 'png', 'webp', 'gif', 'tiff', 'avif']);
const WRITER_TYPES = new Set(['docx', 'doc', 'odt', 'ott', 'rtf', 'txt', 'dotx', 'docm', 'wps']);
// A page at 300 dpi: text stays sharp, and a JPG of it stays around one megabyte.
const PAGE_PIXELS = 3508;
const MAX_INPUT_PIXELS = 120_000_000;
// One converted document: larger than an ordinary scan, still one file a portal can take.
const MAX_CONVERTED_BYTES = 10 * 1024 * 1024;

/**
 * The largest message that leaves, whole: common mailboxes refuse one past 25 MB. Past it nothing is sent
 * (`attachments_too_large`): a message the employer's server bounces would leave the person believing they applied.
 */
export const EMAIL_MESSAGE_MAX_BYTES = 25_000_000;
// What travels around the content: the headers a provider and the relays add (Received, DKIM…) and the multipart frame.
const ENVELOPE_BYTES = 16 * 1024;
const PART_HEADER_BYTES = 512;

/** `size` bytes in base64, in lines of 76 characters ended by CRLF. */
function base64Bytes(size) {
  const characters = Math.ceil(size / 3) * 4;
  return characters + Math.ceil(characters / 76) * 2;
}

/**
 * The size of an e-mail as the employer's server receives it, never less: the files in base64 (a third larger,
 * plus the line ends), the two bodies and the headers, each counted at the longest encoding it may get.
 * @param {{subject?:string, text?:string, html?:string, attachments?:Array<{name:string, size:number}>}} message
 */
export function emailMessageBytes({ subject = '', text = '', html = '', attachments = [] }) {
  // Quoted-printable takes at most three characters per byte, and a soft line end every 72.
  const encodedText = (value) => Math.ceil(Buffer.byteLength(String(value || ''), 'utf8') * 3 * (76 / 72));
  return ENVELOPE_BYTES + encodedText(subject) + encodedText(text) + encodedText(html) + 2 * PART_HEADER_BYTES
    // The name is written twice, as the type's and as the disposition's.
    + attachments.reduce((sum, { name, size }) => sum + base64Bytes(size) + PART_HEADER_BYTES + 2 * encodedText(name), 0);
}

async function asJpg(buffer, { maxSide = PAGE_PIXELS, quality = 88 } = {}) {
  const sharp = (await import('sharp')).default;
  return sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}

async function tiffPages(buffer) {
  const sharp = (await import('sharp')).default;
  return Number((await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()).pages) || 1;
}

/** The pictures of an iPhone's HEIC, upright, as JPG. libheif writes one file per picture; its depth maps are not pictures. */
async function heicPictures(buffer, run, platform) {
  const dir = await mkdtemp(path.join(tmpdir(), 'aa-heic-'));
  try {
    const input = path.join(dir, 'photo.heic');
    const output = path.join(dir, 'page.jpg');
    await writeFile(input, buffer);
    const env = converterEnv(dir);
    if (platform === 'darwin') {
      await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '90', input, '--out', output], { timeout: 60_000, env });
    } else {
      // The decoder is a package of its own since Ubuntu 24.04 and part of the library before.
      await ensurePackages(['heif-convert'], ['libheif-examples', 'libheif-plugin-libde265'], run)
        .catch(() => ensurePackages(['heif-convert'], ['libheif-examples'], run));
      await run('heif-convert', ['-q', '90', input, output], { timeout: 60_000, env });
    }
    const names = (await readdir(dir)).filter((name) => /^page(?:-\d+)?\.jpg$/.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    return await Promise.all(names.map((name) => readFile(path.join(dir, name))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A text file as UTF-8 with its mark: older Windows editors write another alphabet, and the accents would be lost. */
function utf8Text(buffer) {
  let text;
  try {
    text = new TextDecoder(buffer[0] === 0xff && buffer[1] === 0xfe ? 'utf-16le' : 'utf-8', { fatal: true }).decode(buffer);
  } catch {
    text = new TextDecoder('windows-1252').decode(buffer);
  }
  return Buffer.from(`\ufeff${text.replace(/^\ufeff/, '')}`, 'utf8');
}

/**
 * One file as a PDF: a picture, a scan or a text document.
 * @returns {Promise<Buffer|null>} null when it cannot be one (the caller keeps the file as it is)
 */
export async function asPdf(buffer, type, { run = execFile, platform = process.platform } = {}) {
  if (type === 'pdf') return buffer;
  try {
    if (SHARP_TYPES.has(type)) return (await convertCvImagesToPdf([buffer], { maxOutputBytes: MAX_CONVERTED_BYTES }))?.pdf || null;
    if (type === 'heic') {
      const pictures = await heicPictures(buffer, run, platform);
      return pictures.length ? (await convertCvImagesToPdf(pictures, { maxOutputBytes: MAX_CONVERTED_BYTES }))?.pdf || null : null;
    }
    if (!WRITER_TYPES.has(type)) return null;
    await ensurePackages(['soffice'], ['libreoffice-writer-nogui'], run);
    const pdf = await convertWithLibreOffice(type === 'txt' ? utf8Text(buffer) : buffer, type, 'pdf', run);
    return classifyUploadedFile(pdf) === 'pdf' ? pdf : null;
  } catch (error) {
    console.warn('[assisted-application] conversion failed:', type, error instanceof Error ? error.name : 'error');
    return null;
  }
}

/**
 * The candidate's own CV as the runner reads and sends it.
 * @param {Buffer} buffer
 * @param {string} [fileName] its extension tells apart what the bytes do not
 * @returns {Promise<{buffer:Buffer, type:'pdf'|'docx'|'doc'|null, sourceType:string, convertedFrom:string|null}>}
 *   type null: no text and no PDF can be had from it, the person is asked for another version and this one stays
 */
export async function readableCv(buffer, fileName = '', options = {}) {
  const sourceType = classifyUploadedFile(buffer, fileName);
  if (CV_TYPES.has(sourceType)) return { buffer, type: sourceType, sourceType, convertedFrom: null };
  const pdf = await asPdf(buffer, sourceType, options);
  return pdf ? { buffer: pdf, type: 'pdf', sourceType, convertedFrom: sourceType } : { buffer, type: null, sourceType, convertedFrom: null };
}

/**
 * A requested document as it leaves.
 * @param {Buffer} buffer
 * @param {string} type as recorded at the upload (classifyUploadedFile)
 * @returns {Promise<{buffer:Buffer, type:string, convertedFrom:string|null}>} unchanged when it is common or cannot be converted
 */
export async function sendableDocument(buffer, type, options = {}) {
  const same = { buffer, type, convertedFrom: null };
  if (COMMON_TYPES.has(type)) return same;
  try {
    if (type === 'heic') {
      const pictures = await heicPictures(buffer, options.run || execFile, options.platform || process.platform);
      if (pictures.length === 1) return { buffer: pictures[0], type: 'jpg', convertedFrom: type };
    } else if (SHARP_TYPES.has(type) && (type !== 'tiff' || await tiffPages(buffer) === 1)) {
      return { buffer: await asJpg(buffer), type: 'jpg', convertedFrom: type };
    }
  } catch {
    return same;
  }
  const pdf = await asPdf(buffer, type, options);
  return pdf ? { buffer: pdf, type: 'pdf', convertedFrom: type } : same;
}

/**
 * The same documents with their photos lighter, for an e-mail that would be too large. Text stays readable
 * (240 dpi on an A4 page); PDFs and Word files are never touched.
 * @param {Array<{files:Array<{fileName:string, buffer:Buffer, type:string}>}>} documents
 */
export async function withLighterPictures(documents) {
  const lighter = async (file) => {
    if (file.type !== 'jpg' && file.type !== 'png') return file;
    const buffer = await asJpg(file.buffer, { maxSide: 2800, quality: 76 }).catch(() => null);
    if (!buffer || buffer.length >= file.buffer.length) return file;
    return { ...file, buffer, type: 'jpg', fileName: file.fileName.replace(/\.png$/i, '.jpg'), convertedFrom: file.convertedFrom || file.type };
  };
  const out = [];
  for (const document of documents) {
    const files = [];
    for (const file of document.files) files.push(await lighter(file));
    out.push({ ...document, files });
  }
  return out;
}
