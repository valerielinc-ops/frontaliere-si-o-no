import sharp from 'sharp';

const FACEBOOK_OG_JPEG_QUALITY = 84;
const EVENT_OG_WIDTH = 1200;
const EVENT_OG_HEIGHT = 675;
export const FACEBOOK_EVENT_OG_MAX_BYTES = 5 * 1024 * 1024;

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
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error(`${label} response exceeds its validated byte length`);
    return bytes;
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

/** Verify a remote derivative's actual image type and registered dimensions. */
export async function isFacebookEventOgJpeg(jpegBytes) {
  try {
    const metadata = await sharp(Buffer.from(jpegBytes), { limitInputPixels: 10_000_000 }).metadata();
    return metadata.format === 'jpeg' && metadata.width === EVENT_OG_WIDTH && metadata.height === EVENT_OG_HEIGHT;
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
