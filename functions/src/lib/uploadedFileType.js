/**
 * What an uploaded file is, from its bytes (owner rule of 2027-01-01: a file a person chose is always
 * kept; one we cannot read gives a notice, never a refusal).
 *
 * Every upload of the site goes through these few answers:
 *   refusedUpload()        the only two refusals: an empty file and a program;
 *   classifyUploadedFile() the type for everything else, `bin` when nothing tells;
 *   uploadContentType()    how the file is stored and served: what is not a known document or a raster
 *                          image goes out as application/octet-stream, as a download, so a browser never
 *                          renders an uploaded HTML or SVG;
 *   sentFileExtension()    the extension of the copy that leaves with an application.
 *
 * A leaf module without imports: functions, runner scripts and tests share it, and it costs nothing at
 * start-up (functions/tests/functions-import-weight.test.ts).
 */

/**
 * The size limit of one uploaded file, the same on every page. Measured on the narrowest path, the review
 * page's JSON request: 20 MB are 26.7 MiB in base64, under the 32 MiB Cloud Run takes in one request
 * (24 MB would already be 32 MiB). Mirrored in services/uploadedFile.ts and in storage.rules.
 */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Characters of base64 a file at the limit may take in a request. */
export const MAX_UPLOAD_BASE64_CHARS = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 4;

const startsWith = (bytes, signature, offset = 0) => bytes.length >= offset + signature.length
  && signature.every((value, index) => bytes[offset + index] === value);
const bytesOf = (value) => (value instanceof Uint8Array ? value : new Uint8Array(value || []));
const latin1 = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));

// MZ (Windows), ELF (Linux), Mach-O in both byte orders and its universal container, and a script with `#!`.
const PROGRAMS = [
  [0x4d, 0x5a],
  [0x7f, 0x45, 0x4c, 0x46],
  [0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe],
  [0x23, 0x21],
];

/** A program by its first bytes: the one kind of file no upload keeps. */
export function isProgramFile(head) {
  const bytes = bytesOf(head);
  return PROGRAMS.some((signature) => startsWith(bytes, signature));
}

/** Why an upload is refused: `empty`, `program`, or null (kept). Nothing else refuses a file for what it is. */
export function refusedUpload(content) {
  const bytes = bytesOf(content);
  if (!bytes.length) return 'empty';
  return isProgramFile(bytes) ? 'program' : null;
}

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis']);

/**
 * A raster image by its first bytes.
 * @returns {'jpeg'|'png'|'webp'|'gif'|'tiff'|'heif'|null}
 */
export function detectRasterImage(head) {
  const bytes = bytesOf(head);
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return 'gif';
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return 'tiff';
  if (bytes.length >= 12 && startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)
    && HEIF_BRANDS.has(latin1(bytes, 8, 12).toLowerCase())) return 'heif';
  return null;
}

/** The extension a name ends with, lower case: letters and digits, at most 8. '' when there is none. */
export function cleanExtension(name) {
  return (/\.([a-z0-9]{1,8})$/i.exec(String(name || '').trim())?.[1] || '').toLowerCase();
}

// Extensions a computer runs on a double click: the bytes are kept, under a name that does nothing.
const SCRIPT_EXTENSIONS = new Set([
  'apk', 'app', 'bat', 'cmd', 'com', 'cpl', 'dll', 'exe', 'hta', 'jar', 'js', 'jse', 'lnk', 'mjs', 'msi', 'pif', 'ps1',
  'reg', 'scr', 'sh', 'vb', 'vbe', 'vbs', 'ws', 'wsf',
]);
// Types only their bytes may claim: a name that says PDF over other bytes is no PDF.
const PROVEN_BY_BYTES = new Set(['pdf', 'jpg', 'jpeg', 'jpe', 'png', 'webp', 'gif', 'tif', 'tiff', 'heic', 'heif', 'avif', 'rtf', 'docx', 'doc']);
const ZIP_EXTENSIONS = new Set(['docx', 'dotx', 'docm', 'odt', 'ott', 'xlsx', 'ods', 'pptx', 'odp', 'pages', 'numbers', 'key', 'zip', 'epub']);
const OLE_EXTENSIONS = new Set(['doc', 'dot', 'xls', 'ppt', 'msg', 'wps', 'pub']);

function includesText(bytes, value, encoding = 'latin1') {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(Buffer.from(value, encoding));
}

/** Word, LibreOffice, Excel, Pages… are all ZIP files: the names of the parts inside (never compressed) tell them apart. */
function zipType(bytes, named) {
  if (includesText(bytes, 'application/vnd.oasis.opendocument.text')) return 'odt';
  if (includesText(bytes, 'application/vnd.oasis.opendocument.spreadsheet')) return 'ods';
  if (includesText(bytes, 'application/vnd.oasis.opendocument.presentation')) return 'odp';
  // A template or a file with macros renamed .docx does not open in Word: it keeps its own extension.
  if (includesText(bytes, 'word/document')) return ['dotx', 'docm'].includes(named) ? named : 'docx';
  if (includesText(bytes, 'xl/workbook')) return 'xlsx';
  if (includesText(bytes, 'ppt/presentation')) return 'pptx';
  if (includesText(bytes, 'Index/Document.iwa') || includesText(bytes, 'QuickLook/')) {
    return ['pages', 'numbers', 'key'].includes(named) ? named : 'pages';
  }
  return ZIP_EXTENSIONS.has(named) ? named : 'zip';
}

/** The old Office container: Word, Excel, PowerPoint or an Outlook message, by the name of its main stream. */
function oleType(bytes, named) {
  if (includesText(bytes, 'WordDocument', 'utf16le')) return 'doc';
  if (includesText(bytes, 'Workbook', 'utf16le')) return 'xls';
  if (includesText(bytes, 'PowerPoint Document', 'utf16le')) return 'ppt';
  if (includesText(bytes, '__substg1.0_', 'utf16le')) return 'msg';
  return OLE_EXTENSIONS.has(named) ? named : 'doc';
}

/**
 * The type of a kept file: recognised by its bytes, otherwise the extension its name has (letters and
 * digits only), otherwise `bin`. Never null: the two refusals are refusedUpload()'s.
 * @param {Uint8Array|Buffer} content the whole file (a ZIP is told apart by what it holds)
 * @param {string} [fileName]
 * @returns {string}
 */
export function classifyUploadedFile(content, fileName = '') {
  const bytes = bytesOf(content);
  const named = cleanExtension(fileName);
  const image = detectRasterImage(bytes);
  if (image) return { jpeg: 'jpg', heif: /^avi/i.test(latin1(bytes, 8, 12)) ? 'avif' : 'heic' }[image] || image;
  // A PDF may start with a few stray bytes (mail gateways, old scanners): readers look in the first 1024.
  if (includesText(bytes.subarray(0, 1024), '%PDF-')) return 'pdf';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return zipType(bytes, named);
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return oleType(bytes, named);
  if (startsWith(bytes, [0x7b, 0x5c, 0x72, 0x74, 0x66])) return 'rtf';
  if (!named || SCRIPT_EXTENSIONS.has(named) || PROVEN_BY_BYTES.has(named)) return 'bin';
  return named;
}

/** A type this module may have recorded: what the record of a file holds is checked before it names a path. */
export function isUploadedFileType(type) {
  return typeof type === 'string' && /^[a-z0-9]{1,8}$/.test(type) && !SCRIPT_EXTENSIONS.has(type);
}

// What a browser may be told the file is. Anything else, text and markup included, is only ever a download.
const CONTENT_TYPES = Object.freeze({
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  tiff: 'image/tiff',
  heic: 'image/heic',
  avif: 'image/avif',
});

/** The content type a kept file is stored with: application/octet-stream for whatever is not listed. */
export function uploadContentType(type) {
  return Object.hasOwn(CONTENT_TYPES, type) ? CONTENT_TYPES[type] : 'application/octet-stream';
}

/** The content type a copy keeps from its source: one of the above, or application/octet-stream. */
export function storableContentType(value) {
  const contentType = String(value || '').split(';')[0].trim().toLowerCase();
  return Object.values(CONTENT_TYPES).includes(contentType) ? contentType : 'application/octet-stream';
}

/** Whether a browser may open the file in a tab; the others are downloaded. */
export function opensInBrowser(type) {
  return ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'gif'].includes(type);
}

/** The metadata a kept file is written with: its content type, and «download» for what a browser must not open. */
export function uploadMetadata(type) {
  return {
    contentType: uploadContentType(type),
    ...(opensInBrowser(type) ? {} : { contentDisposition: 'attachment' }),
  };
}

/**
 * The extension of the copy that leaves: the recognised type, or for `bin` the one the person's own file had
 * (a PDF no reader opens still leaves as they gave it). Never a script's.
 */
export function sentFileExtension(type, fileName = '') {
  if (isUploadedFileType(type) && type !== 'bin') return type;
  const named = cleanExtension(fileName);
  return named && !SCRIPT_EXTENSIONS.has(named) ? named : 'bin';
}
