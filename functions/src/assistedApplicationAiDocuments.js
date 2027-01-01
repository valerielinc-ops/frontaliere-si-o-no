/**
 * Document helpers for the AI draft of an assisted application.
 *
 * Two jobs, both dependency-free beyond `unpdf` (already a functions dep):
 *  - read the text of the customer's CV, so the fact gate
 *    (assistedApplicationAiFactCheck.js) can prove every number in the
 *    generated letter comes from the candidate, not from the model;
 *  - write the generated cover letter as a one-file PDF the operator can
 *    upload to an employer portal or attach to the application email.
 *
 * The PDF writer uses the standard Helvetica font with WinAnsi encoding, so
 * every Italian, German and French letter renders without embedding a font.
 * A letter outside WinAnsi (č, ł, ș) is written with its base letter.
 */

import { inflateRawSync } from 'node:zlib';
import { MAX_UPLOAD_BYTES } from './lib/uploadedFileType.js';

const MAX_CV_TEXT_CHARS = 40_000;
const MAX_DOCX_XML_BYTES = 8 * 1024 * 1024;
export const MAX_CV_SOURCE_BYTES = MAX_UPLOAD_BYTES;
export const MAX_CV_PDF_PAGES = 80;
export const MAX_CV_PDF_TEXT_ITEMS = 50_000;
const MAX_CV_PDF_RAW_TEXT_CHARS = MAX_CV_TEXT_CHARS * 4;
const MAX_CV_PDF_IMAGE_PIXELS = 16_777_216;

function normalizedWhitespace(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeWhitespace(text) {
  return normalizedWhitespace(text).slice(0, MAX_CV_TEXT_CHARS);
}

// ── DOCX (Office Open XML is a ZIP archive) ────────────────────────────────

function findEndOfCentralDirectory(buffer) {
  const min = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  return -1;
}

/**
 * Return the uncompressed bytes of one ZIP entry, or null when absent.
 * Only `stored` (0) and `deflate` (8) are supported — the two methods Word
 * writes. `maxBytes` bounds the inflated size (zip-bomb guard).
 */
export function readZipEntry(input, entryName, maxBytes = MAX_DOCX_XML_BYTES) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  const eocd = findEndOfCentralDirectory(buffer);
  if (eocd < 0) return null;
  const entries = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (name === entryName) {
      if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) return null;
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const data = buffer.subarray(start, start + compressedSize);
      if (method === 0) return data.length <= maxBytes ? Buffer.from(data) : null;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: maxBytes });
      return null;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

function decodeXmlEntities(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Plain text of a Word `document.xml`: paragraphs, tabs and breaks kept. */
export function docxXmlToText(xml) {
  const text = String(xml || '')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:(?:br|cr)\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return normalizeWhitespace(decodeXmlEntities(text));
}

export function extractDocxText(buffer) {
  const xml = readZipEntry(buffer, 'word/document.xml');
  return xml ? docxXmlToText(xml.toString('utf8')) : '';
}

// ── PDF text ───────────────────────────────────────────────────────────────

/**
 * What stands between two text items of a page that pdf.js left unseparated:
 * a line break where the baseline changes, a space where the same line leaves
 * a gap, nothing where one word was only split (a kerning pair, a font change).
 */
function itemSeparator(previous, item) {
  if (![previous.x, previous.y, item.x, item.y].every(Number.isFinite)) return '';
  const size = Math.max(previous.fontSize || 0, item.fontSize || 0, previous.height || 0, item.height || 0) || 1;
  if (Math.abs(item.y - previous.y) > size * 0.5) return '\n';
  const gap = item.x - (previous.x + (previous.width || 0));
  return gap > size * 0.25 || gap < -size * 0.5 ? ' ' : '';
}

/** A text item with its position: unpdf's own (`x`, `y`, `fontSize`), or read from pdf.js' raw `transform`. */
function positioned(item) {
  if (Number.isFinite(item.x) && Number.isFinite(item.y)) return item;
  if (!Array.isArray(item.transform)) return item;
  const [, , c, d, x, y] = item.transform;
  return { ...item, x, y, fontSize: item.fontSize || Math.hypot(Number(c) || 0, Number(d) || 0) };
}

/**
 * The text of one page from its positioned items (unpdf's extractTextItems).
 * pdf.js marks a line break (hasEOL) and a word gap (an item of one space)
 * inside one content stream, never between two form XObjects, and a design
 * tool exports each text box as one: a CV laid out in boxes (a real order,
 * 2026-10-07: the years of three jobs, each in its own box) read
 * «2022 - 202520192018» and «TuristicoIstituto Tecnico», so the fact gate
 * found neither the years nor the school and stopped the draft at the owner.
 * Only items pdf.js left unseparated are told apart, by where they stand.
 * @param {Array<{str:string, x?:number, y?:number, transform?:number[], width:number, height:number, fontSize?:number, hasEOL:boolean}>} items
 */
export function pdfItemsText(items) {
  const state = { parts: [], length: 0, lastCharacter: '', previous: null, itemCount: 0 };
  appendPdfItems(state, items);
  return state.parts.join('');
}

function appendPdfText(state, text) {
  if (!text) return;
  if (state.length + text.length > MAX_CV_PDF_RAW_TEXT_CHARS) throw new Error('eligibility_cv_pdf_text_limit');
  state.parts.push(text);
  state.length += text.length;
  state.lastCharacter = text.at(-1) || state.lastCharacter;
}

function appendPdfItems(state, items, { pageBreak = false } = {}) {
  if (pageBreak) {
    if (state.length) appendPdfText(state, '\n');
    state.previous = null;
  }
  for (const raw of items || []) {
    state.itemCount += 1;
    if (state.itemCount > MAX_CV_PDF_TEXT_ITEMS) throw new Error('eligibility_cv_pdf_item_limit');
    if (typeof raw?.str !== 'string') continue;
    const item = positioned(raw);
    if (item.str.trim() && state.previous && !/\s/.test(state.lastCharacter)) appendPdfText(state, itemSeparator(state.previous, item));
    appendPdfText(state, item.str + (item.hasEOL ? '\n' : ''));
    if (item.str.trim()) state.previous = item;
  }
}

/** Process one page at a time and consume PDF.js chunks without materializing every page. */
export async function extractPdfTextFromDocument(pdf, { signal = null } = {}) {
  const pageCount = Number(pdf?.numPages);
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new Error('eligibility_cv_pdf_unreadable');
  if (pageCount > MAX_CV_PDF_PAGES) throw new Error('eligibility_cv_pdf_page_limit');
  const state = { parts: [], length: 0, lastCharacter: '', previous: null, itemCount: 0 };

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    signal?.throwIfAborted();
    const page = await pdf.getPage(pageNumber);
    let reader;
    let streamDone = false;
    try {
      if (pageNumber > 1) appendPdfItems(state, [], { pageBreak: true });
      reader = page.streamTextContent().getReader();
      while (true) {
        signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }
        appendPdfItems(state, value?.items);
      }
    } finally {
      if (reader) {
        if (!streamDone) {
          try { await reader.cancel(); } catch { /* The PDF document is destroyed below. */ }
        }
        try { reader.releaseLock(); } catch { /* A failed stream can already release its reader. */ }
      }
      page.cleanup?.();
    }
  }

  const text = normalizedWhitespace(state.parts.join(''));
  if (text.length > MAX_CV_TEXT_CHARS) throw new Error('eligibility_cv_pdf_text_limit');
  return text;
}

export async function extractPdfText(buffer, { signal = null } = {}) {
  signal?.throwIfAborted();
  const { getResolvedPDFJS } = await import('unpdf');
  const source = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (source.byteLength > MAX_CV_SOURCE_BYTES) throw new Error('eligibility_cv_file_too_large');
  // PDF.js may transfer and detach the input ArrayBuffer while dispatching
  // work to its worker. Keep the caller's bounded source buffer intact so
  // OCR fallbacks and other checks can safely read it after extraction.
  const data = new Uint8Array(source);
  const { getDocument } = await getResolvedPDFJS();
  let nodeDefaults = {};
  try {
    const base = import.meta.resolve('pdfjs-dist/package.json');
    nodeDefaults = {
      disableFontFace: true,
      standardFontDataUrl: new URL('./standard_fonts/', base).href,
      cMapUrl: new URL('./cmaps/', base).href,
      cMapPacked: true,
    };
  } catch { /* unpdf's bundled serverless PDF.js has no external asset package. */ }
  const loadingTask = getDocument({ data, useSystemFonts: true, ...nodeDefaults,
    isEvalSupported: false, maxImageSize: MAX_CV_PDF_IMAGE_PIXELS });
  let destroyPromise;
  const destroy = () => {
    if (!destroyPromise) destroyPromise = loadingTask.destroy();
    return destroyPromise;
  };
  const abortHandler = () => { void destroy().catch(() => {}); };
  signal?.addEventListener('abort', abortHandler, { once: true });
  try {
    signal?.throwIfAborted();
    const pdf = await loadingTask.promise;
    signal?.throwIfAborted();
    return await extractPdfTextFromDocument(pdf, { signal });
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    try { await destroy(); } catch { /* Preserve the extraction result or original parse error. */ }
  }
}

/**
 * Best-effort CV text. `type` is the server-side magic-byte verdict from
 * assistedApplicationCvCheck.js. A scanned PDF yields '' — the caller then
 * relies on the model reading the PDF itself.
 */
export async function extractCvText(buffer, type, { signal = null } = {}) {
  if (type === 'pdf') return extractPdfText(buffer, { signal });
  if (type === 'docx') return extractDocxText(buffer);
  return '';
}

// ── Minimal PDF writer (cover letter) ─────────────────────────────────────

// Helvetica advance widths (Adobe AFM, 1/1000 em) for ASCII 32..126.
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

// Unicode → WinAnsi (cp1252) for the 0x80–0x9F block; Latin-1 maps 1:1.
const WIN_ANSI_EXTRA = new Map([
  ['€', 0x80], ['‚', 0x82], ['„', 0x84], ['…', 0x85], ['‘', 0x91], ['’', 0x92],
  ['“', 0x93], ['”', 0x94], ['•', 0x95], ['–', 0x96], ['—', 0x97], ['™', 0x99],
  ['Š', 0x8a], ['š', 0x9a], ['Œ', 0x8c], ['œ', 0x9c], ['Ž', 0x8e], ['ž', 0x9e], ['Ÿ', 0x9f],
]);

// Letters NFD does not take apart, written with their base letter.
const BASE_LETTER = new Map([['ł', 'l'], ['Ł', 'L'], ['đ', 'd'], ['Đ', 'D'], ['ı', 'i'], ['ħ', 'h'], ['Ħ', 'H'], ['ŧ', 't'], ['Ŧ', 'T']]);

function representable(char) {
  const code = char.codePointAt(0);
  return WIN_ANSI_EXTRA.has(char) || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff);
}

function winAnsiCode(char) {
  if (WIN_ANSI_EXTRA.has(char)) return WIN_ANSI_EXTRA.get(char);
  const code = char.codePointAt(0);
  if (code === 0x09) return 0x20;
  if (code >= 0x20 && code <= 0x7e) return code;
  if (code >= 0xa0 && code <= 0xff) return code;
  // "Kovačević" was printed "Kova?evi?" (study 2026-10-02): a letter the
  // standard font lacks is written with its base letter, "Kovacevic". Still a
  // fallback; the name belongs in an embedded Unicode font.
  const base = BASE_LETTER.get(char) || char.normalize('NFD')[0];
  if (base && base !== char && representable(base)) return winAnsiCode(base);
  return 0x3f; // '?' for anything else the standard font cannot show
}

function charWidth(char) {
  const code = winAnsiCode(char);
  if (code === 0xa0) return HELVETICA_WIDTHS[0];
  if (code >= 32 && code <= 126) return HELVETICA_WIDTHS[code - 32];
  // Accented Latin-1 letters share their base letter's advance closely enough
  // for line breaking; 556 is the lowercase average.
  return 556;
}

export function textWidth(text, fontSize) {
  let units = 0;
  for (const char of String(text || '')) units += charWidth(char);
  return (units * fontSize) / 1000;
}

/** Greedy word wrap on measured widths; over-long words are hard-split. */
export function wrapText(text, fontSize, maxWidth) {
  const lines = [];
  for (const paragraph of String(text || '').split('\n')) {
    // Only ordinary spaces break a line: a no-break space keeps "81 %" and "CHF 80'000" together.
    const words = paragraph.split(/[ \t\r]+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let line = '';
    for (let word of words) {
      while (textWidth(word, fontSize) > maxWidth) {
        let cut = word.length - 1;
        while (cut > 1 && textWidth(word.slice(0, cut), fontSize) > maxWidth) cut -= 1;
        if (line) {
          lines.push(line);
          line = '';
        }
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      const candidate = line ? `${line} ${word}` : word;
      if (textWidth(candidate, fontSize) <= maxWidth) {
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

function pdfHexString(text) {
  let hex = '';
  for (const char of String(text || '')) hex += winAnsiCode(char).toString(16).padStart(2, '0');
  return `<${hex}>`;
}

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 64;
const BODY_SIZE = 10.5;
const LEADING = 15;

/**
 * Lay out blocks top-to-bottom and return a PDF Buffer.
 * A `bullet` block draws "•" at the margin and hangs every line of its text
 * after it (the tailored CV's experience bullets).
 * @param {Array<{text:string, bold?:boolean, size?:number, gapBefore?:number, align?:'left'|'right', bullet?:boolean}>} blocks
 */
export function renderPdf(blocks, { title = '' } = {}) {
  const maxWidth = PAGE_WIDTH - MARGIN * 2;
  const pages = [[]];
  let y = PAGE_HEIGHT - MARGIN;
  for (const block of blocks) {
    const size = block.size || BODY_SIZE;
    const leading = Math.max(LEADING, size * 1.4);
    const indent = block.bullet ? size * 1.2 : 0;
    y -= block.gapBefore || 0;
    wrapText(block.text, size, maxWidth - indent).forEach((line, index) => {
      if (y - leading < MARGIN) {
        pages.push([]);
        y = PAGE_HEIGHT - MARGIN;
      }
      y -= leading;
      if (!line) return;
      const font = block.bold ? 'F2' : 'F1';
      if (block.bullet && index === 0) {
        pages[pages.length - 1].push(`BT /F1 ${size} Tf ${MARGIN.toFixed(2)} ${y.toFixed(2)} Td ${pdfHexString('•')} Tj ET`);
      }
      const x = block.align === 'right' ? PAGE_WIDTH - MARGIN - textWidth(line, size) : MARGIN + indent;
      pages[pages.length - 1].push(
        `BT /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfHexString(line)} Tj ET`,
      );
    });
  }

  // Object numbers: 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, 5 info,
  // then one (page, content) pair per page.
  const objects = [];
  const pageRefs = pages.map((_, index) => `${6 + index * 2} 0 R`);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[5] = `<< /Title ${pdfHexString(title)} /Producer (frontaliereticino.ch) >>`;
  pages.forEach((commands, index) => {
    const pageId = 6 + index * 2;
    const contentId = pageId + 1;
    const stream = commands.join('\n');
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] `
      + `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });

  let body = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(body, 'latin1');
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/**
 * The cover letter as Swiss business-letter blocks: sender, recipient,
 * place/date, subject in bold, body, signature, then the enclosures
 * (Beilagen/Annexes/Allegati) the official templates list.
 */
export function buildCoverLetterPdf({
  senderLines = [],
  recipientLines = [],
  placeDate = '',
  subject = '',
  salutation = '',
  paragraphs = [],
  closing = '',
  signature = '',
  enclosuresLabel = '',
  enclosures = [],
  title = '',
}) {
  const blocks = [];
  for (const line of senderLines.filter(Boolean)) blocks.push({ text: line, size: 9.5 });
  blocks.push({ text: '', gapBefore: 18 });
  for (const line of recipientLines.filter(Boolean)) blocks.push({ text: line });
  if (placeDate) blocks.push({ text: placeDate, align: 'right', gapBefore: 18 });
  if (subject) blocks.push({ text: subject, bold: true, gapBefore: 18 });
  if (salutation) blocks.push({ text: salutation, gapBefore: 14 });
  paragraphs.filter(Boolean).forEach((paragraph, index) => {
    blocks.push({ text: paragraph, gapBefore: index === 0 ? 8 : 7 });
  });
  if (closing) blocks.push({ text: closing, gapBefore: 12 });
  // About 16 mm above the typed name: room for a handwritten or scanned signature.
  if (signature) blocks.push({ text: signature, gapBefore: 44 });
  const listed = enclosures.filter(Boolean);
  // The label carries its own colon («Annexes :», «Allegato:»).
  if (listed.length) blocks.push({ text: `${enclosuresLabel ? `${enclosuresLabel} ` : ''}${listed.join(', ')}`, size: 9.5, gapBefore: 18 });
  return renderPdf(blocks, { title });
}
