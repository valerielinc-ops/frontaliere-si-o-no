import { detectCvFileType } from '../assistedApplicationCvCheck.js';
import { detectRasterImage } from './uploadedFileType.js';

// sharp and pdf-lib are loaded on first use: static imports put ~20 MB resident in every function of the
// codebase, the 256 MiB assisted-application functions among them (functions/tests/functions-import-weight.test.ts).
async function loadSharp() {
  return (await import('sharp')).default;
}

export const MAX_CV_OUTPUT_BYTES = 5 * 1024 * 1024;
export const MAX_CV_IMAGE_INPUT_BYTES = 8 * 1024 * 1024;
// A phone at full resolution (48 and 50 megapixels) is an ordinary way to photograph a page.
const MAX_INPUT_PIXELS = 120_000_000;
const MIN_EMAIL_IMAGE_DIMENSION_PX = 200;
const MIN_SMALL_SIGNATURE_BYTES = 25 * 1024;
const SMALL_SIGNATURE_DIMENSION_PX = 500;
// A scanner writes a whole document as one TIFF: every page is one of the PDF. Past this the file is not
// converted at all (it stays as it is) rather than shortened.
const MAX_TIFF_PAGES = 60;
const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;

const IMAGE_COMPRESSION_LADDER = [
  { maxWidth: 2480, maxHeight: 3508, quality: 88 },
  { maxWidth: 2000, maxHeight: 2828, quality: 78 },
  { maxWidth: 1654, maxHeight: 2339, quality: 68 },
  { maxWidth: 1240, maxHeight: 1754, quality: 58 },
];

/** A raster image by its first bytes, never by its MIME header or extension (lib/uploadedFileType.js). */
export const detectCvImageType = detectRasterImage;

/** The pages an image file holds: one, or those of a scanned TIFF. A GIF's frames are not pages. */
async function pagesOfImage(sharp, input) {
  if (detectRasterImage(input.subarray(0, 16)) !== 'tiff') return [{ input, page: 0 }];
  const { pages = 1 } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  return Array.from({ length: Math.max(1, pages) }, (_, page) => ({ input, page }));
}

/**
 * Converts one or more raster CV images into a single A4-proportioned PDF
 * bounded cleanly below `maxOutputBytes`. A TIFF of several pages gives all of them.
 * @param {Array<Buffer|Uint8Array>} buffers
 * @param {{ maxOutputBytes?: number }} [options]
 * @returns {Promise<{ pdf: Buffer, pageCount: number }|null>}
 */
export async function convertCvImagesToPdf(buffers, { maxOutputBytes = MAX_CV_OUTPUT_BYTES } = {}) {
  const inputs = (Array.isArray(buffers) ? buffers : [buffers])
    .filter((item) => item && item.length > 0)
    .map((item) => (Buffer.isBuffer(item) ? item : Buffer.from(item)));
  if (!inputs.length) return null;

  const sharp = await loadSharp();
  const { PDFDocument } = await import('pdf-lib');
  const pages = [];
  for (const input of inputs) pages.push(...await pagesOfImage(sharp, input));
  if (pages.length > MAX_TIFF_PAGES) return null;
  for (const step of IMAGE_COMPRESSION_LADDER) {
    const doc = await PDFDocument.create();
    for (const { input, page: index } of pages) {
      const { data, info } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, page: index })
        .rotate()
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .resize({
          width: step.maxWidth,
          height: step.maxHeight,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: step.quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });

      const embedded = await doc.embedJpg(data);
      const scale = Math.min(A4_WIDTH_PT / info.width, A4_HEIGHT_PT / info.height);
      const pageWidth = info.width * scale;
      const pageHeight = info.height * scale;
      const page = doc.addPage([pageWidth, pageHeight]);
      page.drawImage(embedded, { x: 0, y: 0, width: pageWidth, height: pageHeight });
    }
    const pdf = Buffer.from(await doc.save());
    if (pdf.length <= maxOutputBytes) {
      return { pdf, pageCount: pages.length };
    }
  }
  return null;
}

async function isQualifyingCvImage(buffer) {
  try {
    const sharp = await loadSharp();
    const meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    const width = Number(meta?.width) || 0;
    const height = Number(meta?.height) || 0;
    if (width < MIN_EMAIL_IMAGE_DIMENSION_PX || height < MIN_EMAIL_IMAGE_DIMENSION_PX) return false;
    if (buffer.length < MIN_SMALL_SIGNATURE_BYTES && Math.max(width, height) < SMALL_SIGNATURE_DIMENSION_PX) return false;
    return true;
  } catch {
    return false;
  }
}

function pdfFileNameFrom(name) {
  const base = String(name || 'cv').replace(/\.[A-Za-z0-9]{1,5}$/, '').trim() || 'cv';
  return `${base}.pdf`;
}

function isInlineEmailImage(item) {
  const disposition = String(item?.contentDisposition ?? item?.disposition ?? '').trim().toLowerCase();
  if (disposition.startsWith('inline') || item?.isInline === true) return true;
  return Boolean(String(item?.contentId || '').trim());
}

/**
 * Selects the CV from inbound email attachments: prefers verified document
 * formats (PDF/DOC/DOCX) and otherwise converts qualifying raster CV images
 * into a single multi-page PDF.
 * @param {Array<{filename?: string, contentDisposition?: string, contentId?: string, content: Buffer}>} attachments
 * @param {{ maxDocumentBytes?: number, maxImageInputBytes?: number }} [options]
 * @returns {Promise<{filename: string, type: 'pdf'|'doc'|'docx', content: Buffer, convertedFrom?: string, pageCount?: number}|null>}
 */
export async function resolveCvAttachmentFromEmail(
  attachments,
  { maxDocumentBytes = MAX_CV_OUTPUT_BYTES, maxImageInputBytes = MAX_CV_IMAGE_INPUT_BYTES } = {},
) {
  const list = Array.isArray(attachments) ? attachments : [];
  for (const item of list) {
    if (!Buffer.isBuffer(item?.content) || item.content.length === 0 || item.content.length > maxDocumentBytes) continue;
    const docType = detectCvFileType(item.content.subarray(0, 8));
    if (docType) return { ...item, type: docType };
  }

  const imageCandidates = [];
  for (const item of list) {
    if (!Buffer.isBuffer(item?.content) || item.content.length === 0 || item.content.length > maxImageInputBytes) continue;
    if (isInlineEmailImage(item)) continue;
    const imageType = detectCvImageType(item.content.subarray(0, 16));
    if (!imageType) continue;
    if (await isQualifyingCvImage(item.content)) {
      imageCandidates.push({ ...item, imageType });
    }
  }
  if (!imageCandidates.length) return null;

  const converted = await convertCvImagesToPdf(
    imageCandidates.map((item) => item.content),
    { maxOutputBytes: maxDocumentBytes },
  );
  if (!converted) return null;

  return {
    filename: pdfFileNameFrom(imageCandidates[0].filename),
    type: 'pdf',
    content: converted.pdf,
    convertedFrom: imageCandidates[0].imageType,
    pageCount: converted.pageCount,
  };
}

/**
 * Validates an uploaded CV buffer (document or raster image) and normalizes
 * raster images into a `%PDF-` buffer bounded within `maxDocumentBytes`.
 * @param {Buffer} buffer
 * @param {{ maxDocumentBytes?: number, maxImageInputBytes?: number }} [options]
 * @returns {Promise<{ buffer: Buffer, type: 'pdf'|'doc'|'docx', convertedFrom?: string }|null>}
 */
export async function normalizeUploadedCvBuffer(
  buffer,
  { maxDocumentBytes = MAX_CV_OUTPUT_BYTES, maxImageInputBytes = MAX_CV_IMAGE_INPUT_BYTES } = {},
) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  const docType = detectCvFileType(buffer.subarray(0, 8));
  if (docType) {
    return buffer.length <= maxDocumentBytes ? { buffer, type: docType } : null;
  }
  const imageType = detectCvImageType(buffer.subarray(0, 16));
  if (!imageType || buffer.length > maxImageInputBytes) return null;
  try {
    const converted = await convertCvImagesToPdf([buffer], { maxOutputBytes: maxDocumentBytes });
    if (!converted) return null;
    return { buffer: converted.pdf, type: 'pdf', convertedFrom: imageType };
  } catch {
    return null;
  }
}
