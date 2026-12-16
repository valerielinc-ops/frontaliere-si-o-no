import sharp from 'sharp';

const FACEBOOK_OG_JPEG_QUALITY = 84;
const EVENT_OG_WIDTH = 1200;
const EVENT_OG_HEIGHT = 675;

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
  const output = await sharp(jpeg).metadata();
  if (output.format !== 'jpeg' || output.width !== EVENT_OG_WIDTH || output.height !== EVENT_OG_HEIGHT) {
    throw new Error('Facebook event OG derivative did not preserve JPEG format and 1200×675 dimensions');
  }
  return jpeg;
}
