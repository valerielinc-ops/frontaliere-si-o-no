// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import {
  extractFalImageData,
  extractPexelsPhoto,
  extractOpenversePhotos,
  extractPixabayPhoto,
  extractTogetherImageData,
  articleHeroPhotoSearchQueries,
  formatProviderHttpError,
  generateImageFromSpec,
  imageVisionRejectionError,
  imageProviderSequence,
  imageVisionRejected,
  isVisionProviderUnavailable,
  isCompleteArticleHeroVisionVerdict,
  isPhotoCandidateRelevantToSpec,
  isPhotographicMetadata,
  isSuitableArticlePhotoCandidate,
  isSuitablePhotoCandidate,
  photoQuery,
  photoRecordCollision,
  photoSearchQueries,
  pixabayAuthorProfileUrl,
  selectDeterministicPhotoCandidate,
  providerConfiguration,
  verifyGeneratedImage,
  verifyWikimediaExtmetadata,
  verifyWordPressPhotoOrigin,
} from '../packages/articles/engine/shared/generatedImageEngine.mjs';
import {
  imageVisionRejectionError as pureImageVisionRejectionError,
  imageVisionRejected as pureImageVisionRejected,
  isCompleteArticleHeroVisionVerdict as pureIsCompleteArticleHeroVisionVerdict,
  VISION_SCHEMA,
} from '../packages/articles/engine/shared/generatedImageVision.mjs';
import {
  LICENSED_PHOTO_KIND,
  validateGeneratedImageRecord,
} from '../packages/articles/engine/shared/generatedImageRegistry.mjs';

const ENGINE = readFileSync(
  new URL('../packages/articles/engine/shared/generatedImageEngine.mjs', import.meta.url),
  'utf8',
);

describe('generated image provider contracts', () => {
  it('re-exports the shared pure article-hero vision contract', () => {
    expect(imageVisionRejectionError).toBe(pureImageVisionRejectionError);
    expect(imageVisionRejected).toBe(pureImageVisionRejected);
    expect(isCompleteArticleHeroVisionVerdict).toBe(pureIsCompleteArticleHeroVisionVerdict);
  });

  it('keeps the shared vision policy immutable', () => {
    expect(Object.isFrozen(VISION_SCHEMA)).toBe(true);
    expect(Object.isFrozen(VISION_SCHEMA.required)).toBe(true);
    expect(Object.isFrozen(VISION_SCHEMA.properties)).toBe(true);
    expect(Object.isFrozen(VISION_SCHEMA.properties.ok)).toBe(true);
    expect(() => { VISION_SCHEMA.required.length = 0; }).toThrow(TypeError);
    expect(isCompleteArticleHeroVisionVerdict({})).toBe(false);
  });

  it('classifies nested vision timeouts while keeping candidate-file errors local', () => {
    const transportCause = Object.assign(new Error('connection timed out'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    });
    const fetchError = Object.assign(new TypeError('fetch failed'), { cause: transportCause });
    expect(isVisionProviderUnavailable(fetchError)).toBe(true);

    const timeout = new Error('vision request exceeded its deadline');
    timeout.name = 'TimeoutError';
    expect(isVisionProviderUnavailable(timeout)).toBe(true);

    const sharedMarker = Object.assign(new Error('shared vision pool is unavailable'), {
      sharedProviderUnavailable: true,
    });
    expect(isVisionProviderUnavailable(new Error('wrapped verifier error', { cause: sharedMarker }))).toBe(true);

    const localFileFailure = Object.assign(new Error('candidate image could not be opened'), {
      imageCandidateFileFailure: true,
      cause: transportCause,
    });
    expect(isVisionProviderUnavailable(localFileFailure)).toBe(false);
  });

  it('does not defer permanently invalid vision credentials as a shared outage', () => {
    const unauthorized = Object.assign(new Error('HTTP 401: Unauthorized'), { status: 401 });
    const forbidden = Object.assign(new Error('authentication failed'), { statusCode: 403 });
    const mixed = new AggregateError([
      Object.assign(new Error('rate limit exceeded'), { status: 429 }),
      unauthorized,
    ], 'verifier requests failed');

    expect(isVisionProviderUnavailable(unauthorized)).toBe(false);
    expect(isVisionProviderUnavailable(forbidden)).toBe(false);
    expect(isVisionProviderUnavailable(mixed)).toBe(false);
  });

  it('recognizes Codex broker timeout and no-response errors as transient outages', () => {
    expect(isVisionProviderUnavailable(new Error('Codex broker timed out after 120000ms'))).toBe(true);
    expect(isVisionProviderUnavailable(new Error('Codex broker closed without a response'))).toBe(true);
    expect(isVisionProviderUnavailable(new AggregateError([
      'Codex broker closed without a response',
    ], 'vision verifier unavailable'))).toBe(true);
    expect(ENGINE).toContain("error.code = 'ETIMEDOUT';");
    expect(ENGINE).toContain("error.code = 'ECONNRESET';");
  });

  it('requires a complete article-hero vision verdict for both generated and licensed photos', () => {
    const verdict = {
      ok: true,
      contains_text: false,
      contains_logo: false,
      contains_recognizable_face: false,
      contains_recognizable_foreground_person: false,
      looks_like_specific_real_event: false,
      is_photograph: false,
      is_topic_relevant: true,
      notes: 'Complete safe generated-image verdict.',
    };
    expect(imageVisionRejected(verdict, { scope: 'article-hero' })).toBe(false);
    expect(isCompleteArticleHeroVisionVerdict(verdict)).toBe(true);
    expect(imageVisionRejected({ ...verdict, is_topic_relevant: false }, { scope: 'article-hero' })).toBe(true);
    expect(imageVisionRejected({ ok: true }, { scope: 'article-hero' })).toBe(true);
    expect(imageVisionRejected({ ...verdict, looks_like_specific_real_event: true }, { scope: 'article-hero' })).toBe(true);
    expect(imageVisionRejected(null, { scope: 'article-hero' })).toBe(true);

    for (const field of [
      'ok',
      'contains_text',
      'contains_logo',
      'contains_recognizable_face',
      'contains_recognizable_foreground_person',
      'looks_like_specific_real_event',
      'is_photograph',
      'is_topic_relevant',
      'notes',
    ]) {
      const partial = { ...verdict };
      delete partial[field];
      expect(isCompleteArticleHeroVisionVerdict(partial), `missing ${field}`).toBe(false);
      expect(imageVisionRejected(partial, { scope: 'article-hero' }), `missing ${field}`).toBe(true);
    }

    const licensedPhoto = {
      ...verdict,
      is_photograph: true,
      looks_like_specific_real_event: true,
      notes: 'The image is a licensed documentary photograph of the relevant real event.',
    };
    expect(imageVisionRejected(licensedPhoto, {
      kind: LICENSED_PHOTO_KIND,
      scope: 'article-hero',
    }), 'an authorized photo may truthfully show a specific real event').toBe(false);
    const incompleteLicensedPhoto = { ...licensedPhoto };
    delete incompleteLicensedPhoto.contains_text;
    expect(imageVisionRejected(incompleteLicensedPhoto, {
      kind: LICENSED_PHOTO_KIND,
      scope: 'article-hero',
    }), 'a partial photo verdict cannot bypass the text safety rule').toBe(true);
  });
  it('classifies a missing safety field from the verifier as retryable, not as an image rejection', async () => {
    const tempDir = mkdtempSync(path.join(process.cwd(), '.tmp-incomplete-image-verdict-'));
    const imagePath = path.join(tempDir, 'candidate.webp');
    const socketPath = path.join(os.tmpdir(), `frontaliere-vision-verdict-${process.pid}-${Date.now()}.sock`);
    const originalSocket = process.env.CODEX_AUTH_BROKER_SOCKET;
    const partialVerdict = {
      ok: true,
      // Missing contains_logo is a missing safety signal, not proof that the image itself is unsafe.
      contains_text: false,
      contains_recognizable_face: false,
      contains_recognizable_foreground_person: false,
      looks_like_specific_real_event: false,
      is_photograph: false,
      is_topic_relevant: true,
      notes: 'Verifier response omitted a required safety field.',
    };
    const rejectedVerdict = {
      ok: true,
      contains_text: false,
      contains_logo: true,
      contains_recognizable_face: false,
      contains_recognizable_foreground_person: false,
      looks_like_specific_real_event: false,
      is_photograph: false,
      is_topic_relevant: true,
      notes: 'The image contains a logo.',
    };
    let responseVerdict = partialVerdict;
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.once('data', () => {
        socket.end(`${JSON.stringify({ ok: true, result: JSON.stringify(responseVerdict) })}\n`);
      });
    });

    try {
      writeFileSync(imagePath, 'fixture image bytes');
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });
      process.env.CODEX_AUTH_BROKER_SOCKET = socketPath;

      const error = await verifyGeneratedImage(imagePath, {
        scope: 'article-hero',
        subject: 'test article',
      }).then(() => null, (caught: unknown) => caught as Error & { code?: string; retryable?: boolean });

      expect(error?.code).toBe('IMAGE_VISION_VERDICT_INCOMPLETE');
      expect(error?.retryable).toBe(true);
      expect(error?.message).toContain('incomplete article-hero verdict');

      responseVerdict = rejectedVerdict;
      const rejected = await verifyGeneratedImage(imagePath, {
        scope: 'article-hero',
        subject: 'test article',
      }).then(() => null, (caught: unknown) => caught as Error & { code?: string; vision?: Record<string, unknown> });
      expect(rejected?.code).toBe('IMAGE_VISION_REJECTED');
      expect(rejected?.vision?.contains_logo).toBe(true);
      expect(rejected?.vision?.ok).toBeUndefined();
      expect(rejected?.vision?.notes).toBeUndefined();
    } finally {
      if (originalSocket === undefined) delete process.env.CODEX_AUTH_BROKER_SOCKET;
      else process.env.CODEX_AUTH_BROKER_SOCKET = originalSocket;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
  it('recognizes nested transport causes and request aborts as vision-provider outages', async () => {
    const tempDir = mkdtempSync(path.join(process.cwd(), '.tmp-vision-provider-outage-'));
    const imagePath = path.join(tempDir, 'candidate.webp');
    const socketPath = path.join(os.tmpdir(), `frontaliere-vision-outage-${process.pid}-${Date.now()}.sock`);
    const originalSocket = process.env.CODEX_AUTH_BROKER_SOCKET;
    const originalFetch = globalThis.fetch;
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.once('data', () => socket.end(`${JSON.stringify({ ok: false, error: 'service unavailable' })}\n`));
    });

    try {
      writeFileSync(imagePath, 'fixture image bytes');
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });
      process.env.CODEX_AUTH_BROKER_SOCKET = socketPath;

      const verifyWithFetchFailure = async (fetchFailure: Error) => {
        vi.stubGlobal('fetch', async () => { throw fetchFailure; });
        return verifyGeneratedImage(imagePath, {
          scope: 'article-hero',
          subject: 'test article',
        }).then(() => null, (caught: unknown) => caught as Error & {
          code?: string;
          sharedProviderUnavailable?: boolean;
          cause?: unknown;
        });
      };

      const socketFailure = Object.assign(new Error('connection timed out'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
      const nestedTransport = await verifyWithFetchFailure(new TypeError('fetch failed', { cause: socketFailure }));
      expect(nestedTransport?.code).toBe('AI_PROVIDER_UNAVAILABLE');
      expect(nestedTransport?.sharedProviderUnavailable).toBe(true);

      const abort = new Error('The operation was aborted');
      abort.name = 'AbortError';
      const abortedRequest = await verifyWithFetchFailure(abort);
      expect(abortedRequest?.code).toBe('AI_PROVIDER_UNAVAILABLE');
      expect(abortedRequest?.sharedProviderUnavailable).toBe(true);
    } finally {
      if (originalSocket === undefined) delete process.env.CODEX_AUTH_BROKER_SOCKET;
      else process.env.CODEX_AUTH_BROKER_SOCKET = originalSocket;
      vi.unstubAllGlobals();
      globalThis.fetch = originalFetch;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
  it('does not classify a malformed vision response as provider unavailability', async () => {
    const tempDir = mkdtempSync(path.join(process.cwd(), '.tmp-malformed-vision-response-'));
    const imagePath = path.join(tempDir, 'candidate.webp');
    const socketPath = path.join(os.tmpdir(), `frontaliere-malformed-vision-${process.pid}-${Date.now()}.sock`);
    const originalSocket = process.env.CODEX_AUTH_BROKER_SOCKET;
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.once('data', () => socket.end(`${JSON.stringify({ ok: true, result: 'not a JSON verdict' })}\n`));
    });

    try {
      writeFileSync(imagePath, 'fixture image bytes');
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });
      process.env.CODEX_AUTH_BROKER_SOCKET = socketPath;

      const error = await verifyGeneratedImage(imagePath, {
        scope: 'article-hero',
        subject: 'test article',
      }).then(() => null, (caught: unknown) => caught as Error & {
        code?: string;
        sharedProviderUnavailable?: boolean;
      });

      expect(error?.code).toBe('IMAGE_VISION_VERDICT_INCOMPLETE');
      expect(error?.sharedProviderUnavailable).not.toBe(true);
    } finally {
      if (originalSocket === undefined) delete process.env.CODEX_AUTH_BROKER_SOCKET;
      else process.env.CODEX_AUTH_BROKER_SOCKET = originalSocket;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
  it('stops the image-provider chain and preserves a shared vision outage marker', async () => {
    const outputDir = mkdtempSync(path.join(os.tmpdir(), 'generated-image-vision-outage-'));
    const imageBytes = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 25, g: 80, b: 120 } },
    }).jpeg().toBuffer();
    const originalFalKey = process.env.FAL_KEY;
    const originalFetch = globalThis.fetch;
    const providerAttempts: Array<{ provider: string; status: string }> = [];
    process.env.FAL_KEY = 'fixture-provider-key';
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      json: async () => ({
        images: [{ b64_json: imageBytes.toString('base64') }],
      }),
      text: async () => '',
    }));
    const verifierFailure = new Error('all shared image-vision providers are unavailable');
    Object.assign(verifierFailure, { code: 'AI_PROVIDER_UNAVAILABLE', sharedProviderUnavailable: true });

    try {
      const error = await generateImageFromSpec({
        scope: 'article-hero',
        subject: 'a contemporary workplace',
        assetId: 'vision-provider-outage-test',
      }, {
        outputDir,
        chain: ['fal'],
        onProviderAttempt: ({ provider, status }) => providerAttempts.push({ provider, status }),
        verifyImage: async () => { throw verifierFailure; },
      }).then(() => null, (caught: unknown) => caught as Error & {
        sharedProviderUnavailable?: boolean;
        imageProviderLedger?: { complete: boolean; expectedProviders: string[]; attemptedProviders: string[] };
      });

      expect(error?.sharedProviderUnavailable).toBe(true);
      expect(error?.imageProviderLedger).toEqual({
        schema: 1,
        complete: true,
        expectedProviders: ['fal'],
        attemptedProviders: ['fal'],
      });
      expect(providerAttempts.filter(({ status }) => status === 'started')).toEqual([
        { provider: 'fal', status: 'started' },
      ]);
    } finally {
      if (originalFalKey === undefined) delete process.env.FAL_KEY;
      else process.env.FAL_KEY = originalFalKey;
      vi.unstubAllGlobals();
      globalThis.fetch = originalFetch;
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
  it('records whether the full selected provider chain was actually attempted', async () => {
    const outputDir = mkdtempSync(path.join(os.tmpdir(), 'generated-image-provider-ledger-'));
    const previousFalKey = process.env.FAL_KEY;
    const previousTogetherKey = process.env.TOGETHER_API_KEY;
    const previousFetch = globalThis.fetch;
    process.env.FAL_KEY = 'fixture-provider-key';
    process.env.TOGETHER_API_KEY = 'fixture-provider-key';
    vi.stubGlobal('fetch', async () => { throw new Error('provider unavailable'); });

    const request = (maxAttempts?: number) => generateImageFromSpec({
      scope: 'article-hero',
      subject: 'a contemporary workplace',
      assetId: 'provider-ledger-test',
    }, {
      outputDir,
      chain: ['fal', 'together'],
      maxAttempts,
    }).then(() => null, (error: unknown) => error as Error & {
      imageProviderLedger?: {
        complete: boolean;
        expectedProviders: string[];
        attemptedProviders: string[];
      };
    });

    try {
      const exhausted = await request();
      expect(exhausted?.imageProviderLedger).toEqual({
        schema: 1,
        complete: true,
        expectedProviders: ['fal', 'together'],
        attemptedProviders: ['fal', 'together'],
      });

      const capped = await request(1);
      expect(capped?.imageProviderLedger).toEqual({
        schema: 1,
        complete: false,
        expectedProviders: ['fal', 'together'],
        attemptedProviders: ['fal'],
      });
    } finally {
      if (previousFalKey === undefined) delete process.env.FAL_KEY;
      else process.env.FAL_KEY = previousFalKey;
      if (previousTogetherKey === undefined) delete process.env.TOGETHER_API_KEY;
      else process.env.TOGETHER_API_KEY = previousTogetherKey;
      vi.unstubAllGlobals();
      globalThis.fetch = previousFetch;
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
  it('keeps structured vision evidence in a failed provider ledger entry', async () => {
    const outputDir = mkdtempSync(path.join(os.tmpdir(), 'generated-image-vision-ledger-'));
    const imageBytes = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 25, g: 80, b: 120 } },
    }).jpeg().toBuffer();
    const previousFalKey = process.env.FAL_KEY;
    const previousFetch = globalThis.fetch;
    process.env.FAL_KEY = 'fixture-provider-key';
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      json: async () => ({
        images: [{ b64_json: imageBytes.toString('base64') }],
      }),
      text: async () => '',
    }));
    const vision = {
      ok: true,
      contains_text: false,
      contains_logo: true,
      contains_recognizable_face: false,
      contains_recognizable_foreground_person: false,
      looks_like_specific_real_event: false,
      is_photograph: false,
      is_topic_relevant: true,
      notes: 'The image contains a logo.',
    };

    try {
      const error = await generateImageFromSpec({
        scope: 'article-hero',
        subject: 'a contemporary workplace',
        assetId: 'vision-provider-ledger-test',
      }, {
        outputDir,
        chain: ['fal'],
        verifyImage: async () => { throw imageVisionRejectionError(vision); },
      }).then(() => null, (caught: unknown) => caught as Error & {
        failures?: Array<{ provider: string; vision?: Record<string, unknown> }>;
        imageProviderLedger?: { complete: boolean; attemptedProviders: string[] };
      });

      expect(error?.imageProviderLedger).toEqual({
        schema: 1,
        complete: true,
        expectedProviders: ['fal'],
        attemptedProviders: ['fal'],
      });
      expect(error?.failures?.[0]).toMatchObject({
        provider: 'fal',
        vision: {
          contains_text: false,
          contains_logo: true,
          contains_recognizable_face: false,
          contains_recognizable_foreground_person: false,
          looks_like_specific_real_event: false,
          is_photograph: false,
          is_topic_relevant: true,
        },
      });
      expect(error?.failures?.[0]?.vision).not.toHaveProperty('notes');
    } finally {
      if (previousFalKey === undefined) delete process.env.FAL_KEY;
      else process.env.FAL_KEY = previousFalKey;
      vi.unstubAllGlobals();
      globalThis.fetch = previousFetch;
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
  it('includes a bounded, redacted provider body in HTTP diagnostics', () => {
    const message = formatProviderHttpError(
      'Fal',
      400,
      '{"error":{"message":"image/png is not supported","api_key":"AIza-secret-value"}}',
    );

    expect(message).toContain('Fal image request failed with HTTP 400');
    expect(message).toContain('image/png is not supported');
    expect(message).not.toContain('AIza-secret-value');
    expect(message.length).toBeLessThanOrEqual(650);
  });

  it('uses the governed generation chain with Codex first', () => {
    expect(imageProviderSequence()).toEqual(['openai-codex', 'fal', 'together', 'pollinations']);
    expect(imageProviderSequence({ scope: 'event-library' })).toEqual([
      'openai-codex', 'fal', 'together', 'pollinations', 'wikimedia', 'pexels', 'pixabay',
    ]);
    expect(imageProviderSequence({ scope: 'article-hero' })).toEqual([
      'openai-codex', 'fal', 'together', 'pollinations', 'wikimedia', 'pexels', 'pixabay',
    ]);
    expect(imageProviderSequence({ scope: 'editorial-profile' })).toEqual([
      'openai-codex', 'fal', 'together', 'pollinations',
    ]);
    expect(imageProviderSequence({ kind: 'photo' })).toEqual([
      'wikimedia', 'pexels', 'pixabay', 'openai-codex', 'fal', 'together', 'pollinations',
    ]);
    expect(imageProviderSequence({ chain: 'together, pollinations' })).toEqual(['together', 'pollinations']);
  });

  it('adapts the legacy article provider response shapes', () => {
    const encoded = Buffer.from('fake-image').toString('base64');
    expect(extractTogetherImageData({ data: [{ b64_json: encoded }] })).toBe(encoded);
    expect(extractFalImageData({ images: [{ url: 'https://fal.example/image.png' }] })).toBe('https://fal.example/image.png');
    expect(extractFalImageData({ images: [{ url: `data:image/png;base64,${encoded}` }] })).toBe(encoded);
    expect(extractPexelsPhoto({
      photos: [{
        photographer: 'Ada Foto',
        photographer_url: 'https://pexels.com/@ada',
        url: 'https://www.pexels.com/photo/lake-123/',
        width: 1600,
        height: 900,
        src: { large2x: 'https://images.pexels.com/photo.jpg' },
      }],
    })?.license).toBe('Pexels License');
    const pixabayPhoto = extractPixabayPhoto({
      hits: [{
        user: 'Ada Pixabay',
        user_id: 42,
        userImageURL: 'https://cdn.pixabay.com/user/avatar.jpeg',
        pageURL: 'https://pixabay.com/photos/lake-123/',
        imageWidth: 1600,
        imageHeight: 900,
        largeImageURL: 'https://cdn.pixabay.com/photo.jpg',
      }],
    });
    expect(pixabayPhoto?.license).toBe('Pixabay Content License');
    expect(pixabayPhoto?.author).toEqual({
      name: 'Ada Pixabay',
      url: 'https://pixabay.com/users/Ada%20Pixabay-42/',
    });
  });

  it('builds a Pixabay profile URL only when both API identity fields exist', () => {
    expect(pixabayAuthorProfileUrl({ user: 'GPhotography', user_id: 19753942 })).toBe(
      'https://pixabay.com/users/GPhotography-19753942/',
    );
    expect(pixabayAuthorProfileUrl({ user: 'GPhotography' })).toBeUndefined();
    expect(pixabayAuthorProfileUrl({ user_id: 19753942 })).toBeUndefined();
  });

  it('accepts only a Wikimedia file with verified allowed extmetadata', () => {
    const page = {
      fullurl: 'https://commons.wikimedia.org/wiki/File:Lago.jpg',
      imageinfo: [{
        mime: 'image/jpeg',
        width: 1600,
        height: 900,
        thumburl: 'https://upload.wikimedia.org/lake.jpg',
        extmetadata: {
          LicenseShortName: { value: 'CC BY-SA 4.0' },
          LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
          Artist: { value: 'Ada Wikimedia' },
        },
      }],
    };
    expect(verifyWikimediaExtmetadata(page)?.licenseFamily).toBe('cc-by-sa');
    expect(verifyWikimediaExtmetadata({ ...page, imageinfo: [{ ...page.imageinfo[0], extmetadata: {} }] })).toBeNull();
    expect(verifyWikimediaExtmetadata({ ...page, imageinfo: [{ ...page.imageinfo[0], extmetadata: { LicenseShortName: { value: 'CC BY-NC' }, Artist: { value: 'Ada' } } }] })).toBeNull();
  });

  it('composes category, Swiss place and season queries from the slot taxonomy', () => {
    const queries = photoSearchQueries({
      category: 'musica',
      area: 'svizzera-urbana',
      season: 'autunno-inverno',
    });

    expect(queries[0]).toContain('live music concert');
    expect(queries[0]).toContain('Zurich Switzerland');
    expect(queries[0]).toContain('autumn winter');
    expect(queries.some((query) => query.includes('Bern Switzerland'))).toBe(true);
    expect(queries).not.toContain('Lugano city view');
    expect(photoQuery({ category: 'musica', area: 'svizzera-urbana', season: 'autunno-inverno' })).toBe(queries[0]);
  });

  it('builds article-hero queries from topic, place and keywords in English', () => {
    const spec = {
      scope: 'article-hero',
      title: 'Tasse e lavoro a Zurigo',
      topic: 'tassazione e occupazione',
      place: 'Zurigo, Svizzera',
      keywords: ['credito fiscale'],
    };
    const queries = articleHeroPhotoSearchQueries(spec);
    expect(queries[0]).toContain('taxation');
    expect(queries[0]).toContain('Zurich');
    expect(queries[0]).toContain('Switzerland');
    expect(queries.some((query) => query.includes('employment'))).toBe(true);
    expect(photoSearchQueries(spec)).toEqual(queries);
  });

  it('selects a stable candidate while excluding used source pages and hashes', () => {
    const spec = {
      scope: 'event-library',
      assetId: 'event-musica-laghi-primavera-estate-v02',
      category: 'musica',
      area: 'laghi',
      season: 'primavera-estate',
      variant: '02',
    };
    const candidates = [
      { type: 'photo', title: 'Lake Zurich', sourcePageUrl: 'https://photos.example/used-hash', width: 2400, height: 1600, sha256: 'a'.repeat(64) },
      { type: 'photo', title: 'Lake Zurich', sourcePageUrl: 'https://photos.example/used-page', width: 2400, height: 1600, sha256: 'b'.repeat(64) },
      { type: 'photo', title: 'Lake Zurich', sourcePageUrl: 'https://photos.example/keep-a', width: 2400, height: 1600, sha256: 'c'.repeat(64) },
      { type: 'photo', title: 'Lake Zurich', sourcePageUrl: 'https://photos.example/keep-b', width: 2400, height: 1600, sha256: 'd'.repeat(64) },
    ];
    const usedRecords = [{
      scope: 'event-library',
      sourcePageUrl: 'https://photos.example/used-page',
      sha256: 'a'.repeat(64),
      assetId: 'event-used',
    }];

    const first = selectDeterministicPhotoCandidate(spec, candidates, { usedRecords });
    const second = selectDeterministicPhotoCandidate(spec, [...candidates].reverse(), { usedRecords });
    expect(first).toEqual(second);
    expect(['https://photos.example/keep-a', 'https://photos.example/keep-b']).toContain(first?.sourcePageUrl);
    expect(isSuitablePhotoCandidate(first)).toBe(true);
  });

  it('rejects non-photographs and unsuitable source dimensions before download', () => {
    expect(isPhotographicMetadata('William Callow painting of Lake Lugano')).toBe(false);
    expect(isSuitablePhotoCandidate({ type: 'illustration', sourcePageUrl: 'https://example/illustration', width: 3000, height: 2000 })).toBe(false);
    expect(isSuitablePhotoCandidate({ type: 'photo', sourcePageUrl: 'https://example/small', width: 1599, height: 1200 })).toBe(false);
    expect(isSuitablePhotoCandidate({ type: 'photo', sourcePageUrl: 'https://example/portrait', width: 1600, height: 2000 })).toBe(false);
    expect(isSuitablePhotoCandidate({ type: 'photo', sourcePageUrl: 'https://example/painting', title: 'oil painting', width: 2400, height: 1600 })).toBe(false);
    expect(isSuitablePhotoCandidate({ type: 'photo', sourcePageUrl: 'https://example/photo', width: 2400, height: 1600 })).toBe(true);
  });

  it('keeps photo candidates geographically relevant to the slot area', () => {
    expect(isPhotoCandidateRelevantToSpec(
      { area: 'svizzera-urbana' },
      { title: 'Zurich live concert, Switzerland', width: 2400, height: 1600 },
    )).toBe(true);
    expect(isPhotoCandidateRelevantToSpec(
      { area: 'svizzera-urbana' },
      { title: 'Mykonos finale live set, Greece', width: 6240, height: 4160 },
    )).toBe(false);
    expect(isPhotoCandidateRelevantToSpec(
      { area: 'laghi' },
      { title: 'Lake Tahoe', width: 2400, height: 1600 },
    )).toBe(false);
    expect(isPhotoCandidateRelevantToSpec(
      { area: 'laghi' },
      { title: '', width: 2400, height: 1600 },
    )).toBe(false);
  });

  it('requires article photos to match the topic and rejects branded or written candidates', () => {
    const spec = {
      scope: 'article-hero',
      title: 'Tasse e lavoro a Zurigo',
      topic: 'tassazione e occupazione',
      place: 'Zurigo, Svizzera',
    };
    expect(isPhotoCandidateRelevantToSpec(spec, {
      title: 'Tax and employment office in Zurich Switzerland',
      width: 2400,
      height: 1600,
    })).toBe(true);
    expect(isPhotoCandidateRelevantToSpec(spec, {
      title: 'Swiss Alps landscape',
      width: 6240,
      height: 4160,
    })).toBe(false);
    expect(isPhotoCandidateRelevantToSpec({
      scope: 'article-hero',
      title: 'Guida per frontalieri in Ticino',
      place: 'Ticino, Svizzera',
      keywords: ['Ticino', 'Svizzera'],
    }, {
      title: 'Ticino mountain landscape Switzerland',
      width: 6240,
      height: 4160,
    })).toBe(false);
    expect(isPhotoCandidateRelevantToSpec({
      scope: 'article-hero',
      title: 'Turismo in Valposchiavo',
      topic: 'turismo',
      place: 'Valposchiavo, Svizzera',
    }, {
      title: 'Cevio village in Ticino Switzerland',
      width: 6240,
      height: 4160,
    })).toBe(false);
    expect(isSuitableArticlePhotoCandidate(spec, {
      type: 'photo',
      title: 'Zurich employment brand logo with text overlay',
      width: 2400,
      height: 1600,
    })).toBe(false);
  });

  it('exposes the persistence collision guard for an existing photo scope', () => {
    const record = { kind: 'photo', scope: 'event-library', sourcePageUrl: 'https://example/photo', sha256: 'c'.repeat(64) };
    expect(photoRecordCollision(record, [{ ...record, assetId: 'already-used' }])).toMatchObject({
      type: 'sourcePageUrl',
      assetId: 'already-used',
    });
    expect(photoRecordCollision({ ...record, sourcePageUrl: 'https://example/other' }, [{ ...record, assetId: 'already-used' }])).toMatchObject({
      type: 'sha256',
      assetId: 'already-used',
    });
  });

  it('rejects Wikimedia paintings and source images below the landscape floor', () => {
    const base = {
      fullurl: 'https://commons.wikimedia.org/wiki/File:Lago.jpg',
      imageinfo: [{
        mime: 'image/jpeg',
        width: 2400,
        height: 1600,
        thumburl: 'https://upload.wikimedia.org/lake.jpg',
        extmetadata: {
          LicenseShortName: { value: 'CC BY-SA 4.0' },
          LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
          Artist: { value: 'Ada Wikimedia' },
        },
      }],
    };
    expect(verifyWikimediaExtmetadata({ ...base, title: 'File:Lake painting.jpg' })).toBeNull();
    expect(verifyWikimediaExtmetadata({
      ...base,
      imageinfo: [{ ...base.imageinfo[0], width: 1200, height: 900 }],
    })).toBeNull();
  });

  it('derives the Commons file page URL when the search response omits fullurl', () => {
    const page = {
      title: 'File:Lugano panorama.jpg',
      imageinfo: [{
        width: 1600,
        height: 900,
        mime: 'image/jpeg',
        thumburl: 'https://upload.wikimedia.org/lugano.jpg',
        extmetadata: {
          LicenseShortName: { value: 'CC BY-SA 4.0' },
          Artist: { value: 'Ada Wikimedia' },
        },
      }],
    };

    expect(verifyWikimediaExtmetadata(page)?.sourcePageUrl).toBe(
      'https://commons.wikimedia.org/wiki/File:Lugano_panorama.jpg',
    );
  });

  it('reports missing credentials without exposing values', () => {
    expect(providerConfiguration('fal', {})).toEqual({ configured: false, reason: 'missing-key:FAL_KEY' });
    expect(providerConfiguration('pollinations', {})).toEqual({ configured: false, reason: 'missing-key:POLLINATIONS_API_KEY' });
  });
});

describe('Openverse as a CC0-only catalogue (WordPress Photo Directory)', () => {
  const CC0_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';
  const PAGE_URL = 'https://wordpress.org/photos/photo/0a1b2c3d4e/';
  const IMAGE_URL = 'https://pd.w.org/2025/03/0a1b2c3d4e00000.00000000-2048x1365.jpeg';
  const hit = (overrides: Record<string, unknown> = {}) => ({
    id: '11111111-2222-3333-4444-555555555555',
    title: 'Quiet museum hall with wooden benches',
    foreign_landing_url: PAGE_URL,
    url: IMAGE_URL,
    creator: 'Test Creator',
    creator_url: 'https://creator.example/me',
    license: 'cc0',
    license_version: '1.0',
    license_url: CC0_URL,
    provider: 'wordpress',
    source: 'wordpress',
    mature: false,
    width: 2048,
    height: 1365,
    tags: [{ name: 'museum' }, { name: 'hall' }],
    ...overrides,
  });
  const originHtml = (overrides: { license?: string; canonical?: string; creator?: string } = {}) => `<html><head>
    <link rel="canonical" href="${overrides.canonical ?? PAGE_URL}" />
    <script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'ImageObject',
      contentUrl: IMAGE_URL,
      license: overrides.license ?? CC0_URL,
      creator: { '@type': 'Person', name: overrides.creator ?? 'Test Creator' },
    })}</script></head><body></body></html>`;
  const passingVision = {
    ok: true,
    is_photograph: true,
    is_topic_relevant: true,
    contains_logo: false,
    contains_recognizable_face: false,
    contains_recognizable_foreground_person: false,
    contains_text: false,
    looks_like_specific_real_event: false,
    notes: 'Fixture verdict.',
  };
  const heroSpec = {
    scope: 'article-hero',
    subject: 'museum hall',
    title: 'Museum hall',
    topic: 'museum',
    keywords: ['museum'],
  };

  it('keeps Openverse out of every default chain', () => {
    for (const chain of [
      imageProviderSequence({ scope: 'article-hero' }),
      imageProviderSequence({ scope: 'event-library' }),
      imageProviderSequence({ scope: 'place' }),
      imageProviderSequence({ kind: 'photo' }),
    ]) {
      expect(chain).not.toContain('openverse');
    }
    expect(imageProviderSequence({ chain: 'wikimedia, openverse, pexels' })).toEqual([
      'wikimedia', 'openverse', 'pexels',
    ]);
    expect(providerConfiguration('openverse', {})).toEqual({ configured: true, reason: '' });
  });

  it('maps a WordPress CC0 hit and never keeps the creator URL', () => {
    const [photo] = extractOpenversePhotos({ results: [hit()] });
    expect(photo).toMatchObject({
      type: 'photo',
      license: 'CC0',
      licenseFamily: 'cc0',
      licenseUrl: CC0_URL,
      author: { name: 'Test Creator' },
      sourcePageUrl: PAGE_URL,
      sourceImageUrl: IMAGE_URL,
      tags: 'museum hall',
    });
    expect(photo.author).not.toHaveProperty('url');
  });

  it.each([
    ['another catalogue (flickr)', { source: 'flickr', provider: 'flickr' }],
    ['a stock catalogue (stocksnap)', { source: 'stocksnap', provider: 'stocksnap' }],
    ['a Commons duplicate', { source: 'wikimedia', provider: 'wikimedia' }],
    ['CC BY', { license: 'by', license_url: 'https://creativecommons.org/licenses/by/4.0/' }],
    ['CC BY-NC', { license: 'by-nc', license_url: 'https://creativecommons.org/licenses/by-nc/4.0/' }],
    ['public domain mark', { license: 'pdm', license_url: 'https://creativecommons.org/publicdomain/mark/1.0/' }],
    ['a CC0 label with a non-CC0 URL', { license_url: 'https://example.org/license' }],
    ['a CC0 label with an http URL', { license_url: 'http://creativecommons.org/publicdomain/zero/1.0/' }],
    ['a different licence version', { license_version: '2.0' }],
    ['mature content', { mature: true }],
    ['a missing creator', { creator: '  ' }],
    ['a non-photo landing page', { foreign_landing_url: 'https://wordpress.org/photos/author/someone/' }],
    ['a look-alike landing host', { foreign_landing_url: 'https://wordpress.org.example/photos/photo/0a1b2c3d4e/' }],
    ['an image outside pd.w.org', { url: 'https://cdn.example.org/photo.jpg' }],
    ['a non-https image', { url: 'http://pd.w.org/photo.jpg' }],
  ])('rejects %s before any download', (_label, overrides) => {
    expect(extractOpenversePhotos({ results: [hit(overrides)] })).toEqual([]);
  });

  it('confirms the licence only from the origin page', () => {
    expect(verifyWordPressPhotoOrigin(originHtml(), PAGE_URL)).toEqual({ author: 'Test Creator' });
    expect(verifyWordPressPhotoOrigin(originHtml({ license: 'https://creativecommons.org/licenses/by/4.0/' }), PAGE_URL)).toBeNull();
    expect(verifyWordPressPhotoOrigin(originHtml({ canonical: 'https://wordpress.org/photos/photo/ffffffffff/' }), PAGE_URL)).toBeNull();
    expect(verifyWordPressPhotoOrigin(originHtml({ creator: ' ' }), PAGE_URL)).toBeNull();
    expect(verifyWordPressPhotoOrigin('<html></html>', PAGE_URL)).toBeNull();
  });

  async function runOpenverse({
    originStatus = 200,
    origin = originHtml(),
    apiResults = [hit()],
    image = { width: 2000, height: 1200 },
    spec = heroSpec,
  }: {
    originStatus?: number;
    origin?: string;
    apiResults?: unknown[];
    image?: { width: number; height: number };
    spec?: Record<string, unknown>;
  } = {}) {
    const outputDir = mkdtempSync(path.join(os.tmpdir(), 'openverse-engine-test-'));
    const bytes = await sharp({
      create: { width: image.width, height: image.height, channels: 3, background: { r: 90, g: 120, b: 150 } },
    }).jpeg().toBuffer();
    const requested: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.startsWith('https://api.openverse.org/v1/images/')) {
        return { ok: true, status: 200, json: async () => ({ results: apiResults }), text: async () => '' };
      }
      if (url === PAGE_URL) {
        return { ok: originStatus === 200, status: originStatus, text: async () => origin };
      }
      if (url === IMAGE_URL) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/jpeg' },
          arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        };
      }
      return { ok: false, status: 404, text: async () => 'unexpected URL' };
    });
    try {
      const result = await generateImageFromSpec({ ...spec, assetId: 'openverse-engine-test' }, {
        outputDir,
        chain: ['openverse'],
        verifyImage: async () => passingVision,
      }).then((value) => ({ value, error: null as Error | null }), (error: Error) => ({ value: null, error }));
      return { ...result, requested };
    } finally {
      vi.unstubAllGlobals();
      rmSync(outputDir, { recursive: true, force: true });
    }
  }

  it('builds a valid CC0 record from verified origin data and measured dimensions', async () => {
    const { value, error, requested } = await runOpenverse();
    expect(error).toBeNull();
    const record = value!.record as Record<string, any>;
    expect(record).toMatchObject({
      kind: 'photo',
      provider: 'openverse',
      license: 'CC0',
      licenseFamily: 'cc0',
      licenseUrl: CC0_URL,
      sourcePageUrl: PAGE_URL,
      sourceImageUrl: IMAGE_URL,
      sourceWidth: 2000,
      sourceHeight: 1200,
      author: { name: 'Test Creator' },
      scope: 'article-hero',
    });
    expect(record.author).not.toHaveProperty('url');
    expect(validateGeneratedImageRecord(record).errors).toEqual([]);
    const apiCall = requested.find((url) => url.startsWith('https://api.openverse.org/'))!;
    const params = new URL(apiCall).searchParams;
    expect(params.get('license')).toBe('cc0');
    expect(params.get('source')).toBe('wordpress');
    expect(params.get('mature')).toBe('false');
    expect(requested.indexOf(PAGE_URL)).toBeGreaterThan(-1);
    expect(requested.indexOf(PAGE_URL)).toBeLessThan(requested.indexOf(IMAGE_URL));
  });

  it('records the real downloaded size, not the size Openverse claims', async () => {
    const { value, error } = await runOpenverse({ apiResults: [hit({ width: 4460, height: 2973 })], image: { width: 960, height: 640 } });
    expect(value).toBeNull();
    expect(error?.message).toContain('too small or not landscape (960x640)');
  });

  it('fails closed when the origin page is unreachable', async () => {
    const { value, error, requested } = await runOpenverse({ originStatus: 403 });
    expect(value).toBeNull();
    expect(error?.message).toContain('HTTP 403');
    expect(requested).not.toContain(IMAGE_URL);
  });

  it('fails closed when the origin page does not say CC0 even if Openverse does', async () => {
    const { value, error, requested } = await runOpenverse({
      origin: originHtml({ license: 'https://creativecommons.org/licenses/by-nc/4.0/' }),
    });
    expect(value).toBeNull();
    expect(error?.message).toContain('does not confirm the CC0 licence');
    expect(requested).not.toContain(IMAGE_URL);
  });

  it('fails when Openverse only returns candidates outside the policy', async () => {
    const { value, error, requested } = await runOpenverse({
      apiResults: [hit({ source: 'flickr', provider: 'flickr' }), hit({ license: 'by', license_url: 'https://creativecommons.org/licenses/by/4.0/' })],
    });
    expect(value).toBeNull();
    expect(error?.message).toContain('Openverse');
    expect(requested).not.toContain(PAGE_URL);
    expect(requested).not.toContain(IMAGE_URL);
  });

  it('never serves a scope other than article-hero', async () => {
    const { value, error, requested } = await runOpenverse({
      spec: { scope: 'place', subject: 'museum hall', topic: 'museum', area: 'ticino-confine' },
    });
    expect(value).toBeNull();
    expect(error?.message).toMatch(/openverse photos are not allowed for scope place|All image providers failed/);
    expect(requested.filter((url) => url.startsWith('https://api.openverse.org/'))).toEqual([]);
  });
});
