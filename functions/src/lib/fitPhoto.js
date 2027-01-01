/**
 * A photo within the limits of the field it is for (format and size), instead of a refusal: the browser
 * already does it (services/uploadedFile.ts), and this covers the browsers that could not.
 *
 * sharp is loaded on first use (functions/tests/functions-import-weight.test.ts). It reads JPG, PNG, WEBP,
 * GIF, TIFF and AVIF; the HEIC of an iPhone is not decoded here (its codec is not in the library), so the
 * caller keeps that file as it is and says what is needed.
 */

// libvips reads a JPG already reduced: even a 108 megapixel phone photo stays within the function's memory.
const MAX_INPUT_PIXELS = 150_000_000;
const STEPS = [
  { side: 2000, quality: 88 },
  { side: 1600, quality: 82 },
  { side: 1200, quality: 78 },
  { side: 900, quality: 72 },
  { side: 600, quality: 68 },
  { side: 400, quality: 60 },
];

/**
 * @param {Buffer} buffer an image, of any size
 * @param {{maxBytes:number, types?:string[]}} limits types: what the field takes, `jpg` first when it takes both
 * @returns {Promise<{buffer:Buffer, type:'jpg'|'png'}|null>} null: not an image that can be read, or a limit no
 *   version fits
 */
export async function fitPhoto(buffer, { maxBytes, types = ['jpg', 'png'] }) {
  const type = ['jpg', 'png'].find((candidate) => types.includes(candidate));
  if (!type) return null;
  try {
    const sharp = (await import('sharp')).default;
    for (const { side, quality } of STEPS) {
      const image = sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, sequentialRead: true })
        .rotate()
        .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true });
      const fitted = type === 'jpg'
        ? await image.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer()
        : await image.png({ compressionLevel: 9, palette: true, quality }).toBuffer();
      if (fitted.length <= maxBytes) return { buffer: fitted, type };
    }
  } catch {
    // Not an image the library reads (or a damaged one): the caller decides what to say.
  }
  return null;
}
