import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import {
  LICENSED_PHOTO_RESTRICTIONS,
  validateEventImageRegistryForPublishedEvents,
  validateGeneratedImageRecordWithRegistry,
} from '../packages/articles/engine/shared/generatedImageRegistry.mjs';
import {
  createFacebookEventOgJpeg,
  facebookEventWebpSourceUrl,
  fetchImageBytesWithRetry,
  facebookEventOgJpegKey,
  isFacebookEventOgJpeg,
  readImageResponseWithLimit,
} from '../scripts/lib/facebook-event-og-image.mjs';

const ROOT = resolve(__dirname, '..');
const UPLOADER = resolve(ROOT, 'scripts/upload-event-image-library-cdn.mjs');
const BASE_FIXTURE = resolve(ROOT, 'tests/__fixtures__/license-audit/event-image-library.json');

describe('event image library CDN uploader', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('versions Facebook JPEG keys with the SHA-256 of the source WebP', () => {
    const firstSha = 'a'.repeat(64);
    const nextSha = 'b'.repeat(64);

    expect(facebookEventOgJpegKey('/images/events/library/event-test-image.webp', firstSha))
      .toBe(`images/events/library/event-test-image-${firstSha}.jpg`);
    expect(facebookEventOgJpegKey('/images/events/library/event-test-image.webp', nextSha))
      .not.toBe(facebookEventOgJpegKey('/images/events/library/event-test-image.webp', firstSha));
    expect(facebookEventOgJpegKey('/images/events/library/../event-test-image.webp', firstSha)).toBeNull();
    expect(facebookEventOgJpegKey('/images/events/library/event-test-image.webp', 'invalid')).toBeNull();
  });

  it('cache-busts the stable WebP URL with the registered SHA-256', () => {
    const sha = 'a'.repeat(64);

    expect(facebookEventWebpSourceUrl(
      'https://cdn.example/',
      '/images/events/library/event-test-image.webp',
      sha,
    )).toBe(`https://cdn.example/images/events/library/event-test-image.webp?sha256=${sha}`);
    expect(facebookEventWebpSourceUrl(
      'https://cdn.example/',
      '/images/events/library/../event-test-image.webp',
      sha,
    )).toBeNull();
    expect(facebookEventWebpSourceUrl(
      'http://cdn.example/',
      '/images/events/library/event-test-image.webp',
      sha,
    )).toBeNull();
    expect(facebookEventWebpSourceUrl(
      'https://cdn.example/',
      '/images/events/library/event-test-image.webp',
      'invalid',
    )).toBeNull();
  });

  it('creates a Facebook-compatible 1200×675 JPEG from a library WebP', async () => {
    const webp = await sharp({
      create: { width: 1200, height: 675, channels: 3, background: { r: 48, g: 96, b: 128 } },
    }).webp().toBuffer();

    const jpeg = await createFacebookEventOgJpeg(webp);

    await expect(sharp(jpeg).metadata()).resolves.toMatchObject({ format: 'jpeg', width: 1200, height: 675 });
  });

  it('rejects non-WebP or unregistered dimensions instead of labelling them as a preview JPEG', async () => {
    const wrongSize = await sharp({
      create: { width: 640, height: 360, channels: 3, background: { r: 48, g: 96, b: 128 } },
    }).webp().toBuffer();
    const png = await sharp({
      create: { width: 1200, height: 675, channels: 3, background: { r: 48, g: 96, b: 128 } },
    }).png().toBuffer();

    await expect(createFacebookEventOgJpeg(wrongSize)).rejects.toThrow('expected 1200×675 WebP');
    await expect(createFacebookEventOgJpeg(png)).rejects.toThrow('expected 1200×675 WebP');
  });

  it('validates existing derivatives as actual 1200×675 JPEGs', async () => {
    const jpeg = await sharp({
      create: { width: 1200, height: 675, channels: 3, background: { r: 48, g: 96, b: 128 } },
    }).jpeg().toBuffer();
    const webp = await sharp({
      create: { width: 1200, height: 675, channels: 3, background: { r: 48, g: 96, b: 128 } },
    }).webp().toBuffer();

    await expect(isFacebookEventOgJpeg(jpeg)).resolves.toBe(true);
    await expect(isFacebookEventOgJpeg(webp)).resolves.toBe(false);
    await expect(isFacebookEventOgJpeg(Buffer.from('not an image'))).resolves.toBe(false);
    await expect(isFacebookEventOgJpeg(jpeg.subarray(0, jpeg.byteLength - 64))).resolves.toBe(false);
  });

  it('bounds streamed image responses by the validated registry size', async () => {
    const unusableLimitResponse = { headers: new Headers(), body: {} };
    await expect(readImageResponseWithLimit(unusableLimitResponse, 5 * 1024 * 1024 + 1, 'WebP source'))
      .rejects.toThrow('5 MiB image pipeline allowance');

    const overlongHeaderResponse = new Response(Buffer.from('12345'), {
      headers: { 'content-length': '5' },
    });
    await expect(readImageResponseWithLimit(overlongHeaderResponse, 4, 'WebP source'))
      .rejects.toThrow('exceeds its validated byte length');

    const streamedResponse = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(1, 2, 3));
        controller.enqueue(Uint8Array.of(4, 5));
        controller.close();
      },
    }));
    await expect(readImageResponseWithLimit(streamedResponse, 4, 'WebP source'))
      .rejects.toThrow('exceeds its validated byte length');

    const declaredBytes = Buffer.alloc(10 * 1024, 0x31);
    const declaredLengthResponse = new Response(declaredBytes, {
      headers: { 'content-length': String(declaredBytes.byteLength) },
    });
    const boundedToDeclaredLength = await readImageResponseWithLimit(declaredLengthResponse, 5 * 1024 * 1024, 'WebP source');
    expect(boundedToDeclaredLength).toEqual(declaredBytes);
    expect(boundedToDeclaredLength.buffer.byteLength).toBe(declaredBytes.byteLength);

    const shortDeclaredResponse = new Response(Buffer.from('1234'), {
      headers: { 'content-length': '5' },
    });
    await expect(readImageResponseWithLimit(shortDeclaredResponse, 5 * 1024 * 1024, 'WebP source'))
      .rejects.toThrow('does not match content-length');

    const emptyChunkResponse = {
      headers: new Headers(),
      body: {
        getReader: () => ({
          read: () => ({ done: false, value: new Uint8Array(0) }),
          cancel: vi.fn().mockResolvedValue(undefined),
        }),
      },
    };
    await expect(readImageResponseWithLimit(emptyChunkResponse, 4, 'WebP source'))
      .rejects.toThrow('emitted an empty byte chunk');

    const unstreamableResponse = {
      headers: new Headers(),
      body: {},
      arrayBuffer: vi.fn().mockResolvedValue(Buffer.from('12345')),
    };
    await expect(readImageResponseWithLimit(unstreamableResponse, 4, 'WebP source'))
      .rejects.toThrow('does not support bounded streaming');
    expect(unstreamableResponse.arrayBuffer).not.toHaveBeenCalled();
  });

  it('cancels an open body reader when its publisher timeout signal aborts', async () => {
    const controller = new AbortController();
    let resolvePendingRead;
    const reader = {
      read: () => new Promise((resolveRead) => { resolvePendingRead = resolveRead; }),
      cancel: vi.fn(() => {
        resolvePendingRead?.({ done: true, value: undefined });
        return Promise.resolve();
      }),
    };
    const response = {
      headers: new Headers(),
      body: { getReader: () => reader },
    };

    const pendingRead = readImageResponseWithLimit(response, 10, 'WebP source', controller.signal);
    controller.abort(new Error('publisher timeout'));

    await expect(pendingRead).rejects.toThrow('publisher timeout');
    expect(reader.cancel).toHaveBeenCalled();
  });

  it('keeps a 5 MiB one-byte stream in one bounded payload buffer', { timeout: 60_000 }, async () => {
    const byteLength = 5 * 1024 * 1024;
    const expected = Buffer.allocUnsafe(byteLength);
    for (let index = 0; index < byteLength; index += 1) expected[index] = index & 0xff;

    const reusedChunk = new Uint8Array(1);
    let offset = 0;
    const response = {
      headers: new Headers(),
      body: {
        getReader: () => ({
          read() {
            if (offset >= byteLength) return { done: true, value: undefined };
            reusedChunk[0] = expected[offset];
            offset += 1;
            return { done: false, value: reusedChunk };
          },
          cancel: vi.fn().mockResolvedValue(undefined),
        }),
      },
    };

    const result = await readImageResponseWithLimit(response, byteLength, 'WebP source');

    expect(result).toEqual(expected);
    expect(result.byteOffset).toBe(0);
    expect(result.buffer.byteLength).toBe(byteLength);
  }, 30_000);

  it('retries a transient CDN response before rejecting the registered WebP source', async () => {
    const webp = await sharp({
      create: { width: 1200, height: 675, channels: 3, background: { r: 48, g: 96, b: 128 } },
    }).webp().toBuffer();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('temporary CDN timeout', { status: 408 }))
      .mockResolvedValueOnce(new Response('temporary CDN rate limit', {
        status: 429,
        headers: { 'retry-after': '0' },
      }))
      .mockResolvedValueOnce(new Response(webp, { headers: { 'content-type': 'image/webp' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchImageBytesWithRetry('https://cdn.example/events/test.webp', {
      label: 'WebP',
      maxBytes: webp.byteLength,
      contentType: 'image/webp',
      attempts: Number.MAX_SAFE_INTEGER,
      timeoutMs: 1000,
    })).resolves.toEqual(webp);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('fails closed for HTTP-date Retry-After rather than depending on clock synchronization', async () => {
    const retryAt = new Date(Date.now() + 60 * 60_000).toUTCString();
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('temporary CDN rate limit', {
      status: 429,
      headers: { 'retry-after': retryAt, date: new Date(Date.now() - 60 * 60_000).toUTCString() },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchImageBytesWithRetry('https://cdn.example/events/test.webp', {
      label: 'WebP',
      maxBytes: 10,
      contentType: 'image/webp',
      timeoutMs: 1000,
    })).rejects.toThrow('WebP source returned HTTP 429');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('honours Retry-After on a transient streamed body failure', async () => {
    const webp = await sharp({
      create: { width: 1200, height: 675, channels: 3, background: { r: 48, g: 96, b: 128 } },
    }).webp().toBuffer();
    const brokenStream = new Response(new ReadableStream({
      start(controller) {
        controller.error(new Error('temporary stream interruption'));
      },
    }), {
      headers: { 'content-type': 'image/webp', 'retry-after': '0' },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(brokenStream)
      .mockResolvedValueOnce(new Response(webp, { headers: { 'content-type': 'image/webp' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchImageBytesWithRetry('https://cdn.example/events/test.webp', {
      label: 'WebP',
      maxBytes: webp.byteLength,
      contentType: 'image/webp',
      timeoutMs: 1000,
    })).resolves.toEqual(webp);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('tolerates an unreferenced legacy photo but keeps its upload validation strict', () => {
    const registry = JSON.parse(readFileSync(BASE_FIXTURE, 'utf8'));
    const generated = registry.assets[0];
    const legacyPhoto = {
      ...generated,
      assetId: 'legacy-event-photo',
      kind: 'photo',
      provider: 'wikimedia',
      model: 'Wikimedia Commons file mirror',
      license: 'CC BY-SA 4.0',
      licenseFamily: 'cc-by-sa',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      credit: 'Ada Wikimedia · CC BY-SA 4.0',
      author: { name: 'Ada Wikimedia', url: 'https://commons.wikimedia.org/wiki/User:Ada' },
      sourcePageUrl: 'https://commons.wikimedia.org/wiki/File:Lago.jpg',
      sourceImageUrl: 'https://upload.wikimedia.org/lago.jpg',
      sourceWidth: 2400,
      sourceHeight: 1600,
      copyrightNotice: '© Ada Wikimedia',
      acquireLicensePage: 'https://commons.wikimedia.org/wiki/File:Lago.jpg',
      modifications: ['cropped', 'resized', 'converted-to-webp'],
      restrictions: [...LICENSED_PHOTO_RESTRICTIONS],
      sha256: '2'.repeat(64),
      imageUrl: '/images/events/library/legacy-event-photo.webp',
      vision: {
        ...generated.vision,
        contains_text: false,
        is_photograph: true,
      },
    };
    delete legacyPhoto.vision.contains_recognizable_foreground_person;

    const testRegistry = {
      ...registry,
      assetCount: 2,
      assets: [generated, legacyPhoto],
    };

    expect(validateEventImageRegistryForPublishedEvents([], testRegistry)).toEqual({ valid: true, errors: [] });
    expect(validateGeneratedImageRecordWithRegistry(legacyPhoto, testRegistry).errors)
      .toContain('licensed-photo vision gate verdict is missing or rejected');

    const uploaderSource = readFileSync(UPLOADER, 'utf8');
    const deployPublishWorkflow = readFileSync(resolve(ROOT, '.github/workflows/deploy-publish.yml'), 'utf8');
    const cfPurgeSource = readFileSync(resolve(ROOT, 'scripts/cf-purge-cache.mjs'), 'utf8');
    expect(uploaderSource).toContain('validateEventImageRegistryForPublishedEvents([], registry)');
    expect(uploaderSource).toContain('validateGeneratedImageRecordWithRegistry(record, registry)');
    expect(uploaderSource).toContain('fetchImageBytesWithRetry(sourceUrl,');
    expect(uploaderSource).toContain('facebookEventWebpSourceUrl(CDN_ASSET_ORIGIN, record.imageUrl, record.sha256)');
    expect(uploaderSource).toContain('timeout: R2_CHECK_TIMEOUT_MS');
    expect(uploaderSource).toContain('timeout: R2_UPLOAD_TIMEOUT_MS');
    expect(uploaderSource).toContain('await waitForFacebookJpeg(record)');
    expect(uploaderSource).toContain('MAX_TARGETED_FILES');
    expect(uploaderSource).toContain('MAX_PURGE_PROPAGATION_MS');
    expect(uploaderSource).toContain('CF_API_TOKEN is required to purge cached 404s');
    expect(uploaderSource).toContain('scripts/cf-purge-cache.mjs');
    expect(uploaderSource.indexOf('await purgeUploadedFacebookJpegs(uploadedRecords)'))
      .toBeLessThan(uploaderSource.indexOf('await waitForFacebookJpeg(record)'));
    expect(deployPublishWorkflow).toContain('--only-env=CF_API_TOKEN,R2_ACCESS_KEY_ID,R2_SECRET_ACCESS_KEY,R2_S3_ENDPOINT,R2_BUCKET');
    expect(cfPurgeSource).toContain('Math.min(PURGE_SETTLE_MS, MAX_PURGE_PROPAGATION_MS)');
    expect(uploaderSource).toContain('reason: `HTTP ${response.status}`');
    expect(uploaderSource).toContain('reason: `request failed:');
    expect(uploaderSource).toContain('image is not a 1200×675 JPEG');
    expect(uploaderSource).toContain('invalid/unavailable');
    expect(uploaderSource).toContain('its ephemeral OS temp directory is discarded with the runner instance');
    expect(uploaderSource).toContain('await ensureFacebookOgJpegs(assets, registry, assetDir)');
  });
});
