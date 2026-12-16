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

/** Read an image response without buffering more than its validated allowance. */
export async function readImageResponseWithLimit(response, maxBytes, label) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError('image response byte limit must be a positive safe integer');
  }

  const contentLengthHeader = response.headers?.get('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    if (!/^\d+$/.test(contentLengthHeader)) throw new Error(`${label} response has an invalid content-length`);
    if (Number(contentLengthHeader) > maxBytes) throw new Error(`${label} response exceeds its validated byte length`);
  }

  if (!response.body?.getReader) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error(`${label} response does not support bounded streaming`);
  }

  const reader = response.body.getReader();
  const chunks = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      byteLength += chunk.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`${label} response exceeds its validated byte length`);
      }
      chunks.push(chunk);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  return Buffer.concat(chunks, byteLength);
}

function retryDelayMs(response, attempt) {
  const retryAfter = String(response.headers.get('retry-after') || '').trim();
  if (/^\d+$/.test(retryAfter)) {
    const delayMs = Number(retryAfter) * 1000;
    return delayMs <= MAX_RETRY_AFTER_DELAY_MS ? delayMs : null;
  }
  if (retryAfter) {
    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) {
      const serverDate = Date.parse(String(response.headers.get('date') || ''));
      if (!Number.isFinite(serverDate)) return null;
      const delayMs = Math.max(0, retryAt - serverDate);
      return delayMs <= MAX_RETRY_AFTER_DELAY_MS ? delayMs : null;
    }
  }
  return 250 * (attempt + 1);
}

/**
 * Retry bounded WebP source reads when the CDN has a transient failure.
 * @param {string} url
 * @param {{ label: string, maxBytes: number, contentType: string, attempts?: number, timeoutMs: number }} options
 * @returns {Promise<Buffer>}
 */
export async function fetchImageBytesWithRetry(url, {
  label,
  maxBytes,
  contentType,
  attempts = 3,
  timeoutMs,
} = {}) {
  if (!Number.isSafeInteger(attempts) || attempts < 1 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError('image fetch retry count and timeout must be positive safe integers');
  }

  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response;
    try {
      response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      break;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      lastError = new Error(`${label} source returned HTTP ${response.status}`);
      const delayMs = retryDelayMs(response, attempt);
      if ((response.status === 408 || response.status === 429 || response.status >= 500)
        && attempt + 1 < attempts && delayMs !== null) {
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
      return await readImageResponseWithLimit(response, maxBytes, label);
    } catch (error) {
      lastError = error;
      const permanentValidationError = error instanceof Error
        && /invalid content-length|exceeds its validated byte length/.test(error.message);
      const delayMs = retryDelayMs(response, attempt);
      if (permanentValidationError || attempt + 1 >= attempts || delayMs === null) throw error;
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
