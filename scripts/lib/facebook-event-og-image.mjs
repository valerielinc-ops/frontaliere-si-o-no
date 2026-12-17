import { constants as bufferConstants } from 'node:buffer';
import sharp from 'sharp';
import {
  generatedImageAssetIdFromPath,
  isSha256Hex,
} from '../../packages/articles/engine/shared/generatedImageRegistry.mjs';

const FACEBOOK_OG_JPEG_QUALITY = 84;
const EVENT_OG_WIDTH = 1200;
const EVENT_OG_HEIGHT = 675;
export const FACEBOOK_EVENT_OG_MAX_BYTES = 5 * 1024 * 1024;
const MAX_RETRY_AFTER_DELAY_MS = 30_000;
const IMAGE_FETCH_ATTEMPTS = 3;

/** Build an immutable public JPEG key bound to the exact registered WebP bytes. */
export function facebookEventOgJpegKey(imageUrl, webpSha256) {
  if (typeof imageUrl !== 'string' || typeof webpSha256 !== 'string') return null;
  const assetId = generatedImageAssetIdFromPath(imageUrl);
  if (!imageUrl.startsWith('/images/events/library/')
    || !imageUrl.endsWith('.webp')
    || !assetId
    || !isSha256Hex(webpSha256)) return null;
  return `images/events/library/${assetId}-${webpSha256}.jpg`;
}

/** Fetch the registry's current WebP bytes instead of a stale stable-path cache entry. */
export function facebookEventWebpSourceUrl(origin, imageUrl, webpSha256) {
  if (typeof origin !== 'string' || typeof imageUrl !== 'string' || !isSha256Hex(webpSha256)) return null;
  const assetId = generatedImageAssetIdFromPath(imageUrl);
  if (!assetId || imageUrl !== `/images/events/library/${assetId}.webp`) return null;

  try {
    const base = new URL(origin);
    if (base.protocol !== 'https:' || base.pathname !== '/' || base.search || base.hash
      || base.username || base.password) return null;
    const source = new URL(imageUrl, base);
    source.searchParams.set('sha256', webpSha256);
    return source.href;
  } catch {
    return null;
  }
}

function imageResponseAbortError(label, signal) {
  return signal.reason instanceof Error ? signal.reason : new Error(`${label} response read was aborted`);
}

/** Read an image response without buffering more than its validated allowance. */
export async function readImageResponseWithLimit(response, maxBytes, label, signal) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1
    || maxBytes > bufferConstants.MAX_LENGTH || maxBytes > FACEBOOK_EVENT_OG_MAX_BYTES) {
    throw new TypeError('image response byte limit must fit the Buffer and stay within the 5 MiB image pipeline allowance');
  }

  const contentLengthHeader = response.headers?.get('content-length');
  let bufferLength = maxBytes;
  let declaredLength = null;
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    if (!/^\d+$/.test(contentLengthHeader)) throw new Error(`${label} response has an invalid content-length`);
    declaredLength = Number(contentLengthHeader);
    bufferLength = declaredLength;
    if (bufferLength > maxBytes) throw new Error(`${label} response exceeds its validated byte length`);
  }

  if (!response.body?.getReader) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error(`${label} response does not support bounded streaming`);
  }

  const reader = response.body.getReader();
  // Keep one bounded payload buffer. Retaining one Buffer per stream chunk
  // lets a highly fragmented response create millions of objects under the
  // same byte limit. When Content-Length is present, use that smaller exact
  // capacity; otherwise the registered allowance is the only safe bound.
  const bytes = Buffer.allocUnsafeSlow(bufferLength);
  const cancelOnAbort = signal
    ? () => { void reader.cancel(signal.reason).catch(() => {}); }
    : null;
  if (signal?.aborted) {
    await reader.cancel(signal.reason).catch(() => {});
    throw imageResponseAbortError(label, signal);
  }
  signal?.addEventListener('abort', cancelOnAbort, { once: true });
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw imageResponseAbortError(label, signal);
      if (done) break;
      const chunk = value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : ArrayBuffer.isView(value)
          ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
          : null;
      if (!chunk) throw new Error(`${label} response emitted an invalid byte chunk`);
      if (chunk.byteLength === 0) throw new Error(`${label} response emitted an empty byte chunk`);
      if (byteLength > bufferLength - chunk.byteLength) {
        throw new Error(`${label} response exceeds its validated byte length`);
      }
      bytes.set(chunk, byteLength);
      byteLength += chunk.byteLength;
    }
    if (declaredLength !== null && byteLength !== declaredLength) {
      throw new Error(`${label} response length does not match content-length`);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    if (cancelOnAbort) signal.removeEventListener('abort', cancelOnAbort);
  }
  return bytes.subarray(0, byteLength);
}

function retryDelayMs(response, attempt) {
  const retryAfter = String(response.headers.get('retry-after') || '').trim();
  if (/^\d+$/.test(retryAfter)) {
    const delayMs = Number(retryAfter) * 1000;
    return delayMs <= MAX_RETRY_AFTER_DELAY_MS ? delayMs : null;
  }
  if (retryAfter) return null;
  return 250 * (attempt + 1);
}

/**
 * Retry bounded WebP source reads when the CDN has a transient failure.
 * @param {string} url
 * @param {{ label: string, maxBytes: number, contentType: string, timeoutMs: number }} options
 * @returns {Promise<Buffer>}
 */
export async function fetchImageBytesWithRetry(url, {
  label,
  maxBytes,
  contentType,
  timeoutMs,
} = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError('image fetch timeout must be a positive safe integer');
  }

  let lastError;
  for (let attempt = 0; attempt < IMAGE_FETCH_ATTEMPTS; attempt += 1) {
    let response;
    let signal;
    try {
      signal = AbortSignal.timeout(timeoutMs);
      response = await fetch(url, {
        redirect: 'error',
        signal,
      });
    } catch (error) {
      lastError = error;
      if (attempt + 1 < IMAGE_FETCH_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      // fetch-failure-status: ultimo tentativo fallito, il ciclo esce e l'errore viene rilanciato dopo il loop; non e' un elenco vuoto.
      break;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      lastError = new Error(`${label} source returned HTTP ${response.status}`);
      const delayMs = retryDelayMs(response, attempt);
      if ((response.status === 408 || response.status === 429 || response.status >= 500)
        && attempt + 1 < IMAGE_FETCH_ATTEMPTS && delayMs !== null) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw lastError;
    }

    const actualContentType = String(response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (actualContentType !== contentType) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`${label} source returned an unexpected content type`);
    }

    try {
      return await readImageResponseWithLimit(response, maxBytes, label, signal);
    } catch (error) {
      lastError = error;
      const permanentValidationError = error instanceof Error
        && /invalid content-length|exceeds its validated byte length/.test(error.message);
      const delayMs = retryDelayMs(response, attempt);
      if (permanentValidationError || attempt + 1 >= IMAGE_FETCH_ATTEMPTS || delayMs === null) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${label} source request failed`);
}

/** Verify a remote derivative's actual image type and registered dimensions. */
export async function isFacebookEventOgJpeg(jpegBytes) {
  try {
    const source = Buffer.from(jpegBytes);
    const options = { limitInputPixels: 10_000_000, failOn: 'warning' };
    const metadata = await sharp(source, options).metadata();
    if (metadata.format !== 'jpeg' || metadata.width !== EVENT_OG_WIDTH || metadata.height !== EVENT_OG_HEIGHT) return false;
    await sharp(source, options).raw().toBuffer();
    return true;
  } catch {
    return false;
  }
}

/** Make a Facebook-documented JPEG derivative from a registry-sized event WebP. */
export async function createFacebookEventOgJpeg(webpBytes) {
  const source = Buffer.from(webpBytes);
  const metadata = await sharp(source, { limitInputPixels: 10_000_000 }).metadata();
  if (metadata.format !== 'webp' || metadata.width !== EVENT_OG_WIDTH || metadata.height !== EVENT_OG_HEIGHT) {
    throw new Error(`expected 1200×675 WebP, received ${metadata.format || 'unknown'} ${metadata.width || '?'}×${metadata.height || '?'}`);
  }

  const jpeg = await sharp(source, { limitInputPixels: 10_000_000 })
    .jpeg({ quality: FACEBOOK_OG_JPEG_QUALITY, mozjpeg: true })
    .toBuffer();
  if (!await isFacebookEventOgJpeg(jpeg)) {
    throw new Error('Facebook event OG derivative did not preserve JPEG format and 1200×675 dimensions');
  }
  return jpeg;
}
