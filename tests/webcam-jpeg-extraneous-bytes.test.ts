/**
 * Igiene og-webcam: un JPEG con byte spuri prima di un marker (come quello della
 * webcam camedo: «Corrupt JPEG data: 608 extraneous bytes before marker 0xfe»)
 * viene ridimensionato; un buffer che non e' un JPEG resta rifiutato (il chiamante
 * lo salta, niente immagine grigia). Fixture inventata, generata qui.
 */
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { resizeToOgJpeg, TARGET_WIDTH, TARGET_HEIGHT } from '../scripts/fetch-webcam-snapshots-for-og.mjs';

async function validJpeg() {
  return sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 40, b: 40 } } })
    .jpeg()
    .toBuffer();
}

/** Inserisce 608 byte spuri (senza 0xFF) subito prima di un segmento COM (marker 0xFE). */
function withExtraneousBytes(jpeg: Buffer) {
  const garbage = Buffer.alloc(608, 0x20);
  const comment = Buffer.from([0xff, 0xfe, 0x00, 0x04, 0x68, 0x69]);
  return Buffer.concat([jpeg.subarray(0, 2), garbage, comment, jpeg.subarray(2)]);
}

describe('resizeToOgJpeg: JPEG con byte spuri', () => {
  it('il fixture e\' davvero rifiutato da libvips col default (failOn: warning)', async () => {
    const broken = withExtraneousBytes(await validJpeg());
    await expect(sharp(broken, { animated: false }).resize(10, 10).toBuffer()).rejects.toThrow();
  });

  it('lo accetta e produce un JPEG 1200x675 non vuoto', async () => {
    const out = await resizeToOgJpeg(withExtraneousBytes(await validJpeg()));
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(TARGET_WIDTH);
    expect(meta.height).toBe(TARGET_HEIGHT);
    const stats = await sharp(out).stats();
    // Rosso dominante: l'immagine non e' grigia ne' vuota.
    expect(stats.channels[0].mean).toBeGreaterThan(stats.channels[2].mean + 50);
  });

  it('un buffer non-JPEG continua a lanciare (quindi resta skipped)', async () => {
    await expect(resizeToOgJpeg(Buffer.from('<html>not an image</html>'))).rejects.toThrow();
  });
});
