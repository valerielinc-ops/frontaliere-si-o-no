/**
 * A file a person chose, on its way to us (owner rule of 2027-01-01: it is always taken and kept, a notice at
 * most). The one client-side door of every upload of the site:
 *   - only an empty file and a program are turned down, each with its own words;
 *   - a large picture becomes a smaller JPG here, still sharp enough to read a certificate on;
 *   - everything else goes as it is, up to the size one request can carry.
 *
 * No library: the browser's own canvas does the pictures. It reads the HEIC of an iPhone in Safari; where it
 * cannot, the file goes as it is and the server keeps it.
 */

/** Mirrors MAX_UPLOAD_BYTES in functions/src/lib/uploadedFileType.js, where the limit is measured. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** Why a file is not with us yet. All but the first three can be tried again with the same file. */
export type UploadProblem = 'empty' | 'program' | 'tooLarge' | 'notOpened' | 'noRoom' | 'notReady' | 'failed';

export const RETRYABLE_PROBLEMS: readonly UploadProblem[] = ['failed', 'notOpened', 'noRoom', 'notReady'];

// Above this a picture is reduced: a page photographed by a phone stays readable at 3000 pixels.
const PICTURE_KEEP_BYTES = 3 * 1024 * 1024;
const PICTURE_MAX_SIDE = 3000;
const PICTURE_QUALITY = 0.86;
const PHOTO_STEPS = [[2000, 0.88], [1600, 0.82], [1200, 0.78], [900, 0.72], [600, 0.68], [400, 0.6]] as const;

// The programs of functions/src/lib/uploadedFileType.js: Windows, Linux, macOS, and a script with `#!`.
const PROGRAMS = ['4d5a', '7f454c46', 'feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', '2321'];

function readBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

async function problemOf(file: File): Promise<UploadProblem | null> {
  if (!file.size) return 'empty';
  try {
    const head = [...await readBytes(file.slice(0, 8))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return PROGRAMS.some((signature) => head.startsWith(signature)) ? 'program' : null;
  } catch {
    // A file still in the cloud (iCloud, Google Drive) that the device could not fetch.
    return 'notOpened';
  }
}

/** Whether the file is a picture, by its type or, where the browser gives none (HEIC on Windows), by its name. */
export function isPicture(file: File): boolean {
  return /^image\/(?!svg)/i.test(file.type) || /\.(?:jpe?g|png|webp|gif|heic|heif|avif|tiff?|bmp)$/i.test(file.name);
}

const jpgName = (name: string) => `${name.replace(/\.[a-z0-9]{1,5}$/i, '') || 'foto'}.jpg`;

/** The picture as a JPG no larger than `maxSide`, upright. Null when this browser cannot read it. */
export async function imageAsJpeg(file: File, maxSide = PICTURE_MAX_SIDE, quality = PICTURE_QUALITY): Promise<File | null> {
  if (typeof Image === 'undefined' || typeof Image.prototype.decode !== 'function' || !isPicture(file)) return null;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context || !image.naturalWidth) return null;
    // A transparent picture on white, as it would be printed.
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/jpeg', quality); });
    return blob?.size ? new File([blob], jpgName(file.name), { type: 'image/jpeg' }) : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface PreparedUpload {
  file: File;
  /** Null: ready to go. */
  problem: UploadProblem | null;
}

/**
 * The file ready to be sent. Any format: what cannot be read is sent as it is. A large picture is reduced, and one
 * in a format few programs open (HEIC, TIFF, BMP) is converted when the browser can.
 */
export async function prepareUpload(file: File, maxBytes = MAX_UPLOAD_BYTES): Promise<PreparedUpload> {
  const problem = await problemOf(file);
  if (problem) return { file, problem };
  const rare = /heic|heif|tiff?|bmp/i.test(`${file.type} ${file.name.split('.').pop()}`);
  if (isPicture(file) && (rare || file.size > Math.min(PICTURE_KEEP_BYTES, maxBytes))) {
    const reduced = await imageAsJpeg(file);
    if (reduced && (rare || reduced.size < file.size)) return { file: reduced, problem: reduced.size > maxBytes ? 'tooLarge' : null };
  }
  return { file, problem: file.size > maxBytes ? 'tooLarge' : null };
}

/**
 * A portrait within a small limit (a CV photo, a portal's photo field): a JPG or PNG that fits goes as it is,
 * anything else is converted and reduced until it does. The server does the same for what this browser cannot read.
 */
export async function preparePhoto(file: File, maxBytes: number): Promise<PreparedUpload> {
  const problem = await problemOf(file);
  if (problem) return { file, problem };
  if (file.size <= maxBytes && /^image\/(?:jpeg|png)$/i.test(file.type)) return { file, problem: null };
  for (const [side, quality] of PHOTO_STEPS) {
    const fitted = await imageAsJpeg(file, side, quality);
    if (!fitted) break;
    if (fitted.size <= maxBytes) return { file: fitted, problem: null };
  }
  return { file, problem: file.size > MAX_UPLOAD_BYTES ? 'tooLarge' : null };
}

const PROBLEM_KEYS: Record<UploadProblem, string> = {
  empty: 'upload.problem.empty',
  program: 'upload.problem.program',
  tooLarge: 'upload.problem.tooLarge',
  notOpened: 'upload.problem.notOpened',
  noRoom: 'upload.problem.noRoom',
  notReady: 'upload.problem.notReady',
  failed: 'upload.problem.failed',
};

/** What to tell the person about one file, by its name: why it is not with us, and what to do. */
export function uploadProblemText(
  t: (key: string, params?: Record<string, string | number>) => string,
  problem: UploadProblem,
  name: string,
  { maxBytes = MAX_UPLOAD_BYTES, maxFiles = 1 }: { maxBytes?: number; maxFiles?: number } = {},
): string {
  return t(PROBLEM_KEYS[problem], { name, mb: Math.round(maxBytes / (1024 * 1024)), max: maxFiles });
}

/** A file that did not get through, as the exception a service throws: `problem` says which words to show. */
export class UploadProblemError extends Error {
  readonly problem: UploadProblem;

  constructor(problem: UploadProblem) {
    super(`upload_${problem}`);
    this.name = 'UploadProblemError';
    this.problem = problem;
  }
}

/** The problem behind a caught error. Whatever is not a refusal of the file itself can be tried again. */
export function problemOfError(error: unknown): UploadProblem {
  return error instanceof UploadProblemError ? error.problem : 'failed';
}

// The content types storage.rules take, by extension. The server looks at the bytes: this is only how it travels.
const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
};

/** How a file is stored: anything we do not know is plain bytes, so it can never be opened as a web page. */
export function uploadContentType(file: File): string {
  const extension = file.name.split('.').pop()?.trim().toLowerCase() || '';
  return CONTENT_TYPES[extension] || (Object.values(CONTENT_TYPES).includes(file.type) ? file.type : 'application/octet-stream');
}

/** A name that is safe in a storage path, with the extension of the file whatever its length. */
export function safeUploadName(name: string, fallback = 'file'): string {
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '.');
  const extension = /\.[a-zA-Z0-9]{1,8}$/.exec(safe)?.[0] || '';
  return `${safe.slice(0, safe.length - extension.length).slice(0, 100 - extension.length) || fallback}${extension}`;
}

/**
 * Write a prepared file (prepareUpload) to Firebase Storage and return its path there. The SDK tries again by itself
 * when the connection drops; the time it may take grows with the file, for a slow phone, and then it gives up.
 */
export async function sendToStorage(path: string, file: File): Promise<string> {
  const [{ getApp }, { getStorage, ref, uploadBytes }] = await Promise.all([
    import('@/services/firebase'),
    import('firebase/storage'),
  ]);
  const storage = getStorage(await getApp());
  // One minute, plus the time the file takes at 60 KB a second.
  storage.maxUploadRetryTime = 60_000 + Math.round(file.size / 60);
  const snapshot = await uploadBytes(ref(storage, path), file, { contentType: uploadContentType(file) });
  return snapshot?.metadata?.fullPath || path;
}
