import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { facebookReels } from '../scripts/social-video-publish/facebook.mjs';
import { urlShape, VideoApiError, markRefusal } from '../scripts/social-video-publish/http.mjs';
import { appendVideoLedger, dryFingerprint, readVideoLedger, videoProgress } from '../scripts/social-video-publish/ledger.mjs';
import { linkedinLittleText, linkedinMemberVideo, linkedinTokenStatus, linkedinUploadParts } from '../scripts/social-video-publish/linkedin.mjs';
import { freshManifest, readVerifiedVideo, videoCaption, videoMode } from '../scripts/social-video-publish/manifest.mjs';
import { publishVideo, recoverDryVideo } from '../scripts/social-video-publish/publish.mjs';
import { GRAPH_API_VERSION } from '../scripts/lib/instagram-graph-constants.mjs';

const now = new Date('2026-12-21T14:00:00Z');
const file = 'article-2026-12-20.json';
const bytes = Buffer.from('video-fixture');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const videoPath = 'https://cdn.frontaliereticino.ch/images/social/instagram/article-2026-12-20.mp4';
const rawManifest = {
  version: 1,
  kind: 'article',
  slotDay: '2026-12-20',
  builtAt: '2026-12-21T13:55:00Z',
  aiDisclosureInVideo: true,
  video: { bytes: bytes.length, sha256, durationMs: 60_000, width: 1080, height: 1920 },
  urls: { instagram: { video: videoPath } },
  script: { kind: 'article', summary: 'Sommario.', scenes: [{ say: 'Prima frase.' }] },
  lines: [],
  ledgerItems: [{ id: 'articolo', url: 'https://frontaliereticino.ch/articoli-frontaliere/articolo/' }],
};
const limits = { min: 3000, max: 90_000 };
const manifest = { ...rawManifest, video: { ...rawManifest.video, url: videoPath } };
const fbId = '12345678';
const fbPage = '87654321';
const liMedia = 'urn:li:video:test';
const liMember = 'urn:li:person:member';
const liPost = 'urn:li:share:12345';
const uploadUrl = 'https://www.linkedin.com/dms-uploads/test/uploadedVideo?sau=synthetic';

function request(...responses: Response[]) {
  return vi.fn<typeof fetch>().mockImplementation(async () => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected request');
    return response;
  });
}

function publisher(mode: string) {
  let state: Record<string, unknown> | null = null;
  const rows: Record<string, unknown>[] = [];
  const create = vi.fn(async ({ checkpoint }: { checkpoint: (fields: object) => Promise<void> }) => {
    await checkpoint({ mediaId: fbId });
    return { evidence: 'api-read', nativePostId: fbId, publishedAt: now.toISOString() };
  });
  const adapter = {
    create,
    reconcile: vi.fn(async () => ({ evidence: 'api-read', nativePostId: fbId, publishedAt: now.toISOString() })),
  };
  const progress = {
    read: vi.fn(async () => state),
    begin: vi.fn(async (value: Record<string, unknown>) => { state = value; }),
    update: vi.fn(async (value: Record<string, unknown>, expected?: Record<string, unknown>) => {
      if (expected && Object.entries(expected).some(([key, value]) => state?.[key] !== value)) throw new Error('Checkpoint cambiato');
      state = { ...state, ...value };
    }),
    remove: vi.fn(async () => { state = null; }),
  };
  return {
    rows,
    options: {
      platform: 'facebook', mode, adapter, progress,
      previousDry: { read: vi.fn(async () => null) },
      reservations: {
        claim: vi.fn(async () => ({ allowed: true, reason: '' })),
        mark: vi.fn(async () => true),
        release: vi.fn(async () => true),
      },
      readLedger: vi.fn(async () => [...rows]),
      appendLedger: vi.fn(async (_current: object[], row: Record<string, unknown>) => { rows.push(row); }),
      select: vi.fn(async (seen: Set<string>) => seen.has(sha256) ? null : manifest),
      download: vi.fn(async () => bytes),
      now, aiLabelMode: 'off',
    },
  };
}

describe('gate del tentativo upstream', () => {
  const workflow = readFileSync(new URL('../.github/workflows/social-video-publish.yml', import.meta.url), 'utf8');
  const block = /id: queue[\s\S]*?run: \|\n([\s\S]*?)\n\n  publish:/u.exec(workflow)?.[1];
  const gate = block?.replace(/^ {10}/gmu, '');
  const queue = (conclusion: string) => ({ name: 'Commit the queue entries', status: 'completed', conclusion });
  const stub = `gh() {
    [ "$*" = "api --method GET --paginate --slurp repos/example/site/actions/runs/123/attempts/2/jobs?per_page=100" ] || return 2
    [ "$API_FAIL" = "false" ] || return 1
    printf '%s' "$API_PAGES"
  }`;
  async function evaluate(pages: unknown, apiFail = false, conclusion = 'success', hour = '09') {
    if (!gate) throw new Error('Gate upstream assente');
    // Actions usa un file reale. Con spawnSync, /dev/stdout può puntare
    // a un socket che Bash su Linux non può riaprire in append.
    const directory = await mkdtemp(join(tmpdir(), 'social-video-upstream-'));
    try {
      const output = join(directory, 'github-output');
      await writeFile(output, '');
      const result = spawnSync('bash', ['-c', `${stub}\ndate() { printf '%s' "$HOUR"; }\n${gate}`], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH, GH_REPO: 'example/site', UPSTREAM_RUN_ID: '123', UPSTREAM_ATTEMPT: '2',
          GITHUB_OUTPUT: output, API_PAGES: JSON.stringify(pages), API_FAIL: String(apiFail),
          SOCIAL_VIDEO_FACEBOOK_MODE: 'live', UPSTREAM_CONCLUSION: conclusion, HOUR: hour,
        },
      });
      return { ...result, output: await readFile(output, 'utf8') };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  it.each([
    ['rosso al primo giro', 'failure', '09', 'success', false],
    ['rosso all’ultimo recupero', 'failure', '13', 'success', true],
    ['rosso senza coda', 'failure', '13', 'skipped', false],
    ['verde al mattino', 'success', '09', 'success', true],
  ])('builder %s', async (_name, conclusion, hour, step, live) => {
    expect(workflow).toContain("github.event.workflow_run.conclusion == 'success' || github.event.workflow_run.conclusion == 'failure'");
    const result = await evaluate([{ jobs: [{ steps: [queue(step)] }] }], false, conclusion, hour);
    expect(result.status).toBe(0);
    expect(result.output).toContain(`live=${live}`);
  });

  it.each([
    ['dry con RC live', [{ jobs: [{ steps: [queue('skipped')] }] }], false],
    ['passo assente', [{ jobs: [{ steps: [] }] }], false],
    ['cron live', [{ jobs: [{ steps: [queue('success')] }] }], true],
    ['loop-clock live sulla seconda pagina', [{ jobs: [] }, { jobs: [{ steps: [queue('success')] }] }], true],
  ])('decide sul passo del tentativo esatto per %s', async (_name, pages, live) => {
    const result = await evaluate(pages);
    expect(result.status, result.stderr).toBe(0);
    expect(result.output).toBe(`live=${live}\n`);
  });

  it('distingue errori API e payload illeggibili da un tentativo dry', async () => {
    for (const result of [await evaluate([{ jobs: [] }], true), await evaluate([{ malformed: true }])]) {
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('::error::');
      expect(result.output).toBe('');
    }
    expect(workflow).toContain("github.event_name == 'workflow_run' && needs.upstream.result == 'success' && needs.upstream.outputs.live == 'true'");
    expect(workflow).toContain("github.event_name == 'workflow_dispatch' && inputs.execute == true");
  });
});

describe('disclosure coerente con la voce renderizzata', () => {
  it.each([
    ['supertonic', 'on', true], ['supertonic', 'off', true], ['supertonic', undefined, true],
    ['openai', 'on', true], ['openai', 'off', false], ['openai', undefined, true],
    [undefined, 'on', true], [undefined, 'off', true], [undefined, undefined, true],
  ])('verifica il manifest %s con RC %s e mantiene la nota del render', (provider, mode, expected) => {
    const record = { ...rawManifest, trace: { voiceProvider: provider }, aiDisclosureInVideo: expected };
    const accepted = freshManifest(file, record, now, limits, mode);
    expect(accepted).not.toBeNull();
    expect(videoCaption('facebook', accepted).includes('Voce sintetica.')).toBe(expected);
    expect(freshManifest(file, { ...record, aiDisclosureInVideo: !expected }, now, limits, mode)).toBeNull();
    expect(freshManifest(file, { ...record, aiDisclosureInVideo: undefined }, now, limits, mode)).toBeNull();
  });
});

describe('API video social', () => {
  it('usa solo manifest nuovi e URL CDN esatti, verifica dimensione e impronta', async () => {
    expect(videoMode(undefined)).toBe('off');
    expect(videoMode('true')).toBe('off');
    expect(freshManifest(file, rawManifest, now, limits)?.video.url).toBe(videoPath);
    expect(freshManifest(file, { ...rawManifest, aiDisclosureInVideo: false }, now, limits)).toBeNull();
    expect(freshManifest(file, { ...rawManifest, builtAt: '2026-12-20T14:01:00Z' }, now, limits)).toBeNull();
    expect(freshManifest(file, { ...rawManifest, urls: { instagram: { video: `${videoPath}?other` } } }, now, limits)).toBeNull();
    expect(freshManifest(file, rawManifest, now, { min: 1000, max: 50_000 })).toBeNull();
    await expect(readVerifiedVideo(manifest.video, request(new Response(bytes)))).resolves.toEqual(bytes);
    await expect(readVerifiedVideo(manifest.video, request(new Response('wrong')))).rejects.toThrow('diverso');
  });

  it('in off non legge progressi o manifest, in dry evita la prenotazione live', async () => {
    const { options } = publisher('off');
    await expect(publishVideo(options)).resolves.toEqual({ outcome: 'off' });
    expect(options.progress.read).not.toHaveBeenCalled();
    expect(options.select).not.toHaveBeenCalled();
    options.mode = 'dry';
    await expect(publishVideo(options)).resolves.toMatchObject({ outcome: 'dry', mediaId: fbId });
    expect(options.reservations.claim).not.toHaveBeenCalled();
    expect(options.appendLedger).not.toHaveBeenCalled();
    await expect(publishVideo(options)).resolves.toMatchObject({ outcome: 'dry-already-done' });
    expect(options.adapter.create).toHaveBeenCalledTimes(1);
  });

  it('rispetta il tetto e ricostruisce il ledger da una ricevuta senza ripetere la chiamata', async () => {
    const { options, rows } = publisher('live');
    options.reservations.claim.mockResolvedValueOnce({ allowed: false, reason: 'daily-cap' });
    await expect(publishVideo(options)).resolves.toEqual({ outcome: 'daily-cap' });
    expect(options.adapter.create).not.toHaveBeenCalled();
    options.appendLedger.mockRejectedValueOnce(new Error('disk'));
    await expect(publishVideo(options)).rejects.toThrow('disk');
    await expect(publishVideo(options)).resolves.toMatchObject({ outcome: 'live', nativePostId: fbId });
    await expect(publishVideo(options)).resolves.toMatchObject({ outcome: 'no-fresh-video' });
    expect(options.adapter.create).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
  });

  it('riconcilia l’ID provvisorio prima di qualunque nuovo tentativo', async () => {
    const { options } = publisher('live');
    options.adapter.create.mockImplementationOnce(async ({ checkpoint }) => {
      await checkpoint({ mediaId: fbId });
      throw new VideoApiError('risposta persa');
    });
    await expect(publishVideo(options)).rejects.toThrow('risposta persa');
    const pending = await options.progress.read();
    expect(pending).toMatchObject({ mediaId: fbId });
    expect(options.reservations.release).not.toHaveBeenCalled();
    await expect(publishVideo(options)).resolves.toMatchObject({ outcome: 'live' });
    expect(options.adapter.reconcile).toHaveBeenCalledWith(pending);
    expect(options.adapter.create).toHaveBeenCalledTimes(1);
  });

  it('rilascia una prenotazione se il primo invio è respinto in modo conclusivo', async () => {
    const { options } = publisher('live');
    options.adapter.create.mockRejectedValueOnce(new VideoApiError('respinto', new Response(null, { status: 400 })));
    await expect(publishVideo(options)).rejects.toThrow('respinto');
    expect(options.reservations.release).toHaveBeenCalledTimes(1);
    expect(await options.progress.read()).toBeNull();
  });

  it.each([
    [400, 'access', 0, 1],
    [422, 'content', 1, 0],
    [403, 'access', 0, 1],
    [429, 'access', 0, 1],
  ])('sul POST pubblico un %i libera la prenotazione (%s)', async (status, refused, rejected, removed) => {
    const { options } = publisher('live');
    const reject = vi.fn(async () => {});
    options.adapter.create.mockImplementationOnce(async ({ checkpoint }) => {
      await checkpoint({ mediaId: fbId });
      throw markRefusal(new VideoApiError('Completa Reel Facebook', new Response(null, { status }), 'status'));
    });
    await expect(publishVideo({ ...options, progress: { ...options.progress, reject } })).rejects.toMatchObject({ refused });
    expect(options.reservations.release).toHaveBeenCalledTimes(1);
    expect(reject).toHaveBeenCalledTimes(rejected);
    expect(options.progress.remove).toHaveBeenCalledTimes(removed);
  });

  it.each([
    ['la pubblicazione non è partita', { publishing_phase: { status: 'not_started' } }, false, 1],
    ['la pubblicazione risulta partita', { publishing_phase: { status: 'complete' } }, true, 0],
  ])('Facebook: dopo un 422 sul finish, se %s', async (_name, status, published, released) => {
    const fetchImpl = request(
      Response.json({ video_id: fbId, upload_url: `https://rupload.facebook.com/video-upload/v24.0/${fbId}` }),
      Response.json({ success: true }),
      new Response(null, { status: 422 }),
      Response.json({ id: fbId, published, status }),
    );
    const { options } = publisher('live');
    const adapter = facebookReels({ accountId: fbPage, token: 'synthetic', fetchImpl });
    await expect(publishVideo({ ...options, adapter })).rejects.toMatchObject({ status: 422 });
    expect(options.reservations.release).toHaveBeenCalledTimes(released);
  });

  it('un guasto a metà del rilascio si chiude al giro dopo senza ripubblicare', async () => {
    const { options } = publisher('live');
    options.adapter.create.mockImplementationOnce(async ({ checkpoint }) => {
      await checkpoint({ mediaId: fbId });
      throw markRefusal(new VideoApiError('Completa Reel Facebook', new Response(null, { status: 422 }), 'status'));
    });
    const reject = vi.fn(async () => {});
    reject.mockRejectedValueOnce(new Error('firestore'));
    const progress = { ...options.progress, reject: vi.fn(async (value: string) => { await reject(); await options.progress.remove(); return value; }) };
    options.select.mockImplementation(async () => null);
    options.select.mockImplementationOnce(async () => manifest);
    await expect(publishVideo({ ...options, progress })).rejects.toMatchObject({ refused: 'content' });
    expect(await options.progress.read()).toMatchObject({ refused: 'content' });
    options.reservations.release.mockRejectedValueOnce(Object.assign(new Error('entry'), { code: 'SOCIAL_PUBLISH_RESERVATION_ENTRY_MISSING' }));
    await expect(publishVideo({ ...options, progress })).resolves.toEqual({ outcome: 'no-fresh-video' });
    expect(await options.progress.read()).toBeNull();
    expect(options.adapter.create).toHaveBeenCalledTimes(1);
    expect(options.adapter.reconcile).not.toHaveBeenCalled();
  });

  it('un 503 sul POST pubblico non libera niente', async () => {
    const { options } = publisher('live');
    options.adapter.create.mockImplementationOnce(async ({ checkpoint }) => {
      await checkpoint({ mediaId: fbId });
      throw markRefusal(new VideoApiError('Completa Reel Facebook', new Response(null, { status: 503 }), 'status'));
    });
    await expect(publishVideo(options)).rejects.toMatchObject({ ambiguous: true });
    expect(options.reservations.release).not.toHaveBeenCalled();
    expect(options.progress.remove).not.toHaveBeenCalled();
  });

  it.each([
    ['il POST /posts risponde 422', [new Response(null, { status: 204 }), Response.json({ id: liMedia, owner: liMember, status: 'AVAILABLE' }), new Response(null, { status: 422 })]],
    ['il media è scartato', [new Response(null, { status: 204 }), Response.json({ id: liMedia, owner: liMember, status: 'PROCESSING_FAILED' })]],
  ])('LinkedIn: se %s lo SHA è escluso', async (_name, tail) => {
    const fetchImpl = request(
      Response.json({ value: { video: liMedia, uploadInstructions: [{ firstByte: 0, lastByte: bytes.length - 1, uploadUrl }] } }),
      new Response(null, { headers: { ETag: 'part' } }),
      ...tail,
    );
    const { options } = publisher('live');
    const reject = vi.fn(async () => {});
    const adapter = linkedinMemberVideo({ accountId: liMember, token: 'synthetic', fetchImpl });
    await expect(publishVideo({ ...options, platform: 'linkedinMember', adapter, progress: { ...options.progress, reject } }))
      .rejects.toMatchObject({ refused: 'content' });
    expect(options.reservations.release).toHaveBeenCalledTimes(1);
    expect(reject).toHaveBeenCalledWith(sha256);
  });

  it('scrive il ledger nel formato schemaVersion e rifiuta ID in conflitto', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'social-video-publish-'));
    try {
      const path = join(dir, 'ledger.json');
      const row = { sha256, nativePostId: fbId, publishedAt: now.toISOString() };
      expect(await readVideoLedger(path)).toEqual([]);
      expect(await appendVideoLedger(path, [], row)).toBe(true);
      const rows = await readVideoLedger(path);
      expect(rows).toEqual([row]);
      expect(await appendVideoLedger(path, rows, row)).toBe(false);
      await expect(appendVideoLedger(path, rows, { ...row, nativePostId: 'different' })).rejects.toThrow('conflitto');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('invia DRAFT a Facebook e verifica che il Reel resti privato', async () => {
    const fetchImpl = request(
      Response.json({ video_id: fbId, upload_url: `https://rupload.facebook.com/video-upload/${GRAPH_API_VERSION}/${fbId}` }),
      Response.json({ success: true }),
      Response.json({ success: true }),
      Response.json({
        id: fbId, from: { id: fbPage }, published: false,
        status: { uploading_phase: { status: 'complete' }, processing_phase: { status: 'complete' } },
      }),
    );
    const adapter = facebookReels({ accountId: fbPage, token: 'synthetic', fetchImpl });
    const checkpoint = vi.fn(async () => {});
    await expect(adapter.create({ mode: 'dry', bytes, caption: 'Fixture', checkpoint })).resolves.toEqual({ evidence: 'draft' });
    expect(checkpoint).toHaveBeenCalledWith({ mediaId: fbId });
    expect((fetchImpl.mock.calls[2][1]?.body as URLSearchParams).get('video_state')).toBe('DRAFT');
    expect(fetchImpl.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
  });

  it('LinkedIn verifica intervalli e host, finalizza in ordine e in dry non pubblica', async () => {
    const instructions = [
      { firstByte: 0, lastByte: 1, uploadUrl },
      { firstByte: 2, lastByte: bytes.length - 1, uploadUrl },
    ];
    expect(linkedinUploadParts([{ firstByte: 0, lastByte: 4_194_303, uploadUrl }], bytes.length)[0].end).toBe(bytes.length);
    expect(() => linkedinUploadParts([{ ...instructions[0], firstByte: 1 }], bytes.length)).toThrow('discontinui');
    expect(() => linkedinUploadParts([{ ...instructions[0], uploadUrl: uploadUrl.replace('www.linkedin.com', 'example.test') }], bytes.length)).toThrow('Endpoint');
    const fetchImpl = request(
      Response.json({ value: { video: liMedia, uploadInstructions: instructions, uploadToken: '' } }),
      new Response(null, { headers: { ETag: '"a"' } }),
      new Response(null, { headers: { ETag: '"b"' } }),
      new Response(null, { status: 204 }),
      Response.json({ id: liMedia, owner: liMember, status: 'AVAILABLE' }),
    );
    const adapter = linkedinMemberVideo({ accountId: liMember, token: 'synthetic', fetchImpl });
    const checkpoint = vi.fn(async () => {});
    await expect(adapter.create({ mode: 'dry', bytes, caption: 'Fixture', checkpoint, now })).resolves.toEqual({ evidence: 'available' });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(fetchImpl.mock.calls[1][1]?.headers).toEqual({ 'Content-Type': 'application/octet-stream' });
    expect(fetchImpl.mock.calls[1][1]?.body).toEqual(bytes.subarray(0, 2));
    expect(JSON.parse(String(fetchImpl.mock.calls[3][1]?.body)).finalizeUploadRequest.uploadedPartIds).toEqual(['a', 'b']);
    expect(checkpoint).toHaveBeenCalledWith({ mediaId: liMedia });
  });

  it('distingue un ID LinkedIn certo con lettura 403 da un POST ambiguo', async () => {
    const fetchImpl = request(
      Response.json({ value: { video: liMedia, uploadInstructions: [{ firstByte: 0, lastByte: bytes.length - 1, uploadUrl }] } }),
      new Response(null, { headers: { ETag: 'part' } }),
      new Response(null, { status: 204 }),
      Response.json({ id: liMedia, owner: liMember, status: 'AVAILABLE' }),
      new Response(null, { status: 201, headers: { 'x-restli-id': liPost } }),
      Response.json({ error: 'Forbidden' }, { status: 403 }),
      Response.json({ error: 'Forbidden' }, { status: 403 }),
    );
    const adapter = linkedinMemberVideo({ accountId: liMember, token: 'synthetic', fetchImpl });
    const checkpoint = vi.fn(async () => {});
    await expect(adapter.create({ mode: 'live', bytes, caption: 'Operaio (m/f/d) #tag a_b', checkpoint, now })).resolves.toMatchObject({
      nativePostId: liPost, evidence: 'create-response',
    });
    const post = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/posts'));
    expect(JSON.parse(String(post?.[1]?.body)).commentary).toBe('Operaio \\(m/f/d\\) #tag a\\_b');
    expect(checkpoint).toHaveBeenLastCalledWith({ nativePostId: liPost, createdAt: now.toISOString() });
    await expect(adapter.reconcile({ mediaId: liMedia, nativePostId: liPost, mode: 'live', createdAt: null })).rejects.toMatchObject({ status: 403 });
  });

  it('riprende un Reel Facebook con lo stesso ID dopo un 503 in upload e chiude la prenotazione', async () => {
    const fetchImpl = request(
      Response.json({ video_id: fbId, upload_url: `https://rupload.facebook.com/video-upload/${GRAPH_API_VERSION}/${fbId}` }),
      new Response(null, { status: 503 }),
      Response.json({ status: { uploading_phase: { status: 'not_started' } } }),
      Response.json({ success: true }),
      Response.json({ success: true }),
      Response.json({
        id: fbId, from: { id: fbPage }, created_time: now.toISOString(), published: true, description: 'Fixture',
        status: { publishing_phase: { status: 'complete' } },
      }),
    );
    const { options, rows } = publisher('live');
    const adapter = facebookReels({ accountId: fbPage, token: 'synthetic', fetchImpl });
    const resume = vi.spyOn(adapter, 'resumeMediaPreparation');
    const reconcile = vi.spyOn(adapter, 'reconcile');
    const input = { ...options, adapter };
    await expect(publishVideo(input)).rejects.toMatchObject({ status: 503 });
    expect(await options.progress.read()).toMatchObject({ mediaId: fbId, stage: 'media-preparation' });
    await expect(publishVideo(input)).resolves.toMatchObject({ outcome: 'live', nativePostId: fbId });
    const finishes = fetchImpl.mock.calls.filter(([, init]) => (init?.body as URLSearchParams)?.get?.('upload_phase') === 'finish');
    expect(finishes).toHaveLength(1);
    expect(fetchImpl.mock.calls.filter(([, init]) => (init?.body as URLSearchParams)?.get?.('upload_phase') === 'start')).toHaveLength(1);
    expect((finishes[0][1]?.body as URLSearchParams).get('video_id')).toBe(fbId);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ mediaId: fbId, stage: 'media-preparation' }));
    expect(reconcile).not.toHaveBeenCalled();
    expect(options.select).toHaveBeenCalledTimes(1);
    expect(options.reservations.claim).toHaveBeenCalledTimes(1);
    expect(options.reservations.mark).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
  });

  it('dopo un finish ambiguo, Facebook legge lo stesso ID e non esegue un nuovo finish', async () => {
    const fetchImpl = request(
      Response.json({ video_id: fbId, upload_url: `https://rupload.facebook.com/video-upload/${GRAPH_API_VERSION}/${fbId}` }),
      Response.json({ success: true }),
      new Response(null, { status: 503 }),
      Response.json({
        id: fbId, from: { id: fbPage }, created_time: now.toISOString(), published: true, description: 'Fixture',
        status: { publishing_phase: { status: 'complete' } },
      }),
    );
    const { options } = publisher('live');
    const input = { ...options, adapter: facebookReels({ accountId: fbPage, token: 'synthetic', fetchImpl }) };
    await expect(publishVideo(input)).rejects.toMatchObject({ status: 503, ambiguous: true });
    expect(await options.progress.read()).toMatchObject({ mediaId: fbId, stage: 'publication-started' });
    await expect(publishVideo(input)).resolves.toMatchObject({ outcome: 'live', nativePostId: fbId });
    expect(fetchImpl.mock.calls.filter(([, init]) => (init?.body as URLSearchParams)?.get?.('upload_phase') === 'finish')).toHaveLength(1);
    expect(options.reservations.mark).toHaveBeenCalledTimes(1);
  });

  it('dopo un 503 pre-pubblicazione riusa il media LinkedIn e crea un solo post', async () => {
    const fetchImpl = request(
      Response.json({ value: { video: liMedia, uploadInstructions: [{ firstByte: 0, lastByte: bytes.length - 1, uploadUrl }] } }),
      new Response(null, { headers: { ETag: 'part' } }),
      new Response(null, { status: 204 }),
      new Response(null, { status: 503 }),
      Response.json({ id: liMedia, owner: liMember, status: 'AVAILABLE' }),
      new Response(null, { status: 201, headers: { 'x-restli-id': liPost } }),
      Response.json({ error: 'Forbidden' }, { status: 403 }),
    );
    const { options, rows } = publisher('live');
    const adapter = linkedinMemberVideo({ accountId: liMember, token: 'synthetic', fetchImpl });
    const resume = vi.spyOn(adapter, 'resumeMediaPreparation');
    const reconcile = vi.spyOn(adapter, 'reconcile');
    const input = { ...options, platform: 'linkedinMember', adapter };
    await expect(publishVideo(input)).rejects.toMatchObject({ status: 503 });
    expect(await options.progress.read()).toMatchObject({ mediaId: liMedia, stage: 'media-preparation' });
    await expect(publishVideo(input)).resolves.toMatchObject({ outcome: 'live', nativePostId: liPost });
    const posts = fetchImpl.mock.calls.filter(([url, init]) => String(url).endsWith('/posts') && init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes('action=initializeUpload'))).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body)).content.media.id).toBe(liMedia);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ mediaId: liMedia, stage: 'media-preparation' }));
    expect(reconcile).not.toHaveBeenCalled();
    expect(options.select).toHaveBeenCalledTimes(1);
    expect(options.reservations.claim).toHaveBeenCalledTimes(1);
    expect(options.reservations.mark).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
  });

  it('ferma un checkpoint pre-pubblicazione quando il canale non offre la ripresa', async () => {
    const { options } = publisher('live');
    await options.progress.begin({ mode: 'live', stage: 'media-preparation', mediaId: fbId, sha256 });
    await expect(publishVideo(options)).rejects.toThrow('Checkpoint pre-pubblicazione video non riprendibile');
    expect(options.adapter.reconcile).not.toHaveBeenCalled();
    expect(options.adapter.create).not.toHaveBeenCalled();
    expect(options.reservations.release).not.toHaveBeenCalled();
  });

  it('non replica il POST LinkedIn dopo la perdita della risposta e non sblocca i record legacy', async () => {
    const fetchImpl = request();
    const { options } = publisher('live');
    let checkpointAtSend: unknown;
    fetchImpl.mockImplementationOnce(async () => Response.json({ value: {
      video: liMedia, uploadInstructions: [{ firstByte: 0, lastByte: bytes.length - 1, uploadUrl }],
    } })).mockImplementationOnce(async () => new Response(null, { headers: { ETag: 'part' } }))
      .mockImplementationOnce(async () => new Response(null, { status: 204 }))
      .mockImplementationOnce(async () => Response.json({ id: liMedia, owner: liMember, status: 'AVAILABLE' }))
      .mockImplementationOnce(async () => {
        checkpointAtSend = await options.progress.read();
        throw new Error('Risposta persa dopo l’invio');
      });
    const adapter = linkedinMemberVideo({ accountId: liMember, token: 'synthetic', fetchImpl });
    const resume = vi.spyOn(adapter, 'resumeMediaPreparation');
    const input = { ...options, platform: 'linkedinMember', adapter };
    await expect(publishVideo(input)).rejects.toMatchObject({ ambiguous: true });
    expect(checkpointAtSend).toMatchObject({ mediaId: liMedia, stage: 'publication-started' });
    await expect(publishVideo(input)).rejects.toThrow('ID del post');
    await options.progress.begin({ mode: 'live', mediaId: liMedia, sha256 });
    await expect(publishVideo(input)).rejects.toThrow('ID del post');
    expect(fetchImpl.mock.calls.filter(([url, init]) => String(url).endsWith('/posts') && init?.method === 'POST')).toHaveLength(1);
    expect(resume).not.toHaveBeenCalled();
    expect(options.reservations.mark).not.toHaveBeenCalled();
    expect(options.reservations.release).not.toHaveBeenCalled();
  });

  it('avvisa nei 14 giorni precedenti la scadenza del token LinkedIn', async () => {
    const fetchImpl = request(Response.json({
      active: true,
      scope: 'w_member_social',
      expires_at: now.getTime() / 1000 + 14 * 86_400,
    }));
    await expect(linkedinTokenStatus({
      token: 'synthetic', clientId: 'id', clientSecret: 'secret', now, fetchImpl,
    })).resolves.toEqual({ expiring: true, daysLeft: 14 });
  });
});


describe('recupero conservativo dei dry K', () => {
  // Una coda serializza le transazioni come un commit Firestore senza conflitti.
  function firestore() {
    const records = new Map<string, unknown>();
    let tail = Promise.resolve();
    const collection = (prefix: string) => ({
      doc(id: string) {
        const path = `${prefix}/${id}`;
        return { path, get: async () => snapshot(path), collection: (next: string) => collection(`${path}/${next}`) };
      },
      async get() {
        return { docs: Array.from(records.keys()).filter((key) => key.startsWith(`${prefix}/`)).map((key) => ({ id: key.split('/').at(-1) })) };
      },
    });
    const snapshot = (path: string) => ({ exists: records.has(path), data: () => records.get(path) });
    type Ref = { path: string };
    const transaction = {
      get: async (ref: Ref) => snapshot(ref.path),
      create: (ref: Ref, value: unknown) => {
        if (records.has(ref.path)) throw new Error('Documento già presente');
        records.set(ref.path, value);
      },
      delete: (ref: Ref) => records.delete(ref.path),
      set: (ref: Ref, value: unknown) => records.set(ref.path, value),
    };
    return {
      records,
      collection,
      runTransaction<T>(operation: (tx: typeof transaction) => Promise<T>) {
        const result = tail.then(() => operation(transaction));
        tail = result.then(() => {}, () => {});
        return result;
      },
    };
  }

  const state = { mode: 'dry', sha256, kind: 'article', day: '2026-12-20', startedAt: now.toISOString() };
  const key = { sha256, fingerprint: dryFingerprint(state) };

  it('archivia una volta anche con due recovery e respinge lo SHA in dry e live', async () => {
    const db = firestore();
    const dry = videoProgress(db, 'facebook', fbPage, 'dry');
    const live = videoProgress(db, 'facebook', fbPage, 'live');
    const network = vi.fn<typeof fetch>();
    const adapter = facebookReels({ accountId: fbPage, token: 'synthetic', fetchImpl: network });
    await dry.begin(state);
    const result = await Promise.all([
      recoverDryVideo({ adapter, progress: dry, ...key }),
      recoverDryVideo({ adapter, progress: dry, ...key }),
    ]);
    expect(result.every(({ outcome }) => ['dry-archived', 'dry-already-archived'].includes(outcome))).toBe(true);
    expect(network).not.toHaveBeenCalled();
    expect(db.records.size).toBe(2);
    expect(await dry.read()).toBeNull();
    expect(await live.excluded()).toEqual([sha256]);
    await expect(dry.begin(state)).rejects.toThrow('Video escluso');
    await expect(live.begin({ ...state, mode: 'live' })).rejects.toThrow('Video escluso');
    expect(await recoverDryVideo({ adapter, progress: dry, ...key })).toEqual({ outcome: 'dry-already-archived' });
  });

  it('un media LinkedIn scartato si archivia anche dal recupero dry', async () => {
    const fetchImpl = request(Response.json({ id: liMedia, owner: liMember, status: 'PROCESSING_FAILED' }));
    const adapter = linkedinMemberVideo({ accountId: liMember, token: 'synthetic', fetchImpl });
    await expect(adapter.inspectDryRecovery({ mediaId: liMedia })).resolves.toEqual({ archivable: true });
  });

  it('uno SHA rifiutato in live chiude il checkpoint e non si riprova, né in live né in dry', async () => {
    const db = firestore();
    const live = videoProgress(db, 'facebook', fbPage, 'live');
    await live.begin({ ...state, mode: 'live' });
    await expect(live.reject('f'.repeat(64))).rejects.toThrow('già cambiato');
    await live.reject(sha256);
    expect(await live.read()).toBeNull();
    expect(await live.excluded()).toEqual([sha256]);
    await expect(videoProgress(db, 'facebook', fbPage, 'dry').begin(state)).rejects.toThrow('Video escluso');
  });

  it('respinge la rilettura di uno stato cambiato durante la riconciliazione', async () => {
    const db = firestore();
    const dry = videoProgress(db, 'facebook', fbPage, 'dry');
    await dry.begin(state);
    const adapter = {
      async inspectDryRecovery() {
        const [path] = db.records.keys();
        db.records.set(path, { ...state, mediaId: fbId });
        return { archivable: true };
      },
    };
    await expect(recoverDryVideo({ adapter, progress: dry, ...key })).rejects.toThrow('Checkpoint dry cambiato');
    expect(db.records.size).toBe(1);
    expect(await dry.read()).toMatchObject({ mediaId: fbId });
  });

  it('LinkedIn archivia solo dopo GET sul media in attesa e con owner esatto', async () => {
    const db = firestore();
    const dry = videoProgress(db, 'linkedinMember', liMember, 'dry');
    const pending = { ...state, mediaId: liMedia };
    await dry.begin(pending);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ id: liMedia, owner: liMember, status: 'WAITING_UPLOAD' }));
    const adapter = linkedinMemberVideo({ accountId: liMember, token: 'synthetic', fetchImpl });
    await expect(recoverDryVideo({ adapter, progress: dry, sha256, fingerprint: dryFingerprint(pending) }))
      .resolves.toEqual({ outcome: 'dry-archived' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
    expect(String(fetchImpl.mock.calls[0][0])).toContain(encodeURIComponent(liMedia));
  });

  it('blocca live senza nuova prova e non sceglie né lo SHA archiviato né il dry provato', async () => {
    const { options } = publisher('live');
    const input = { ...options, requireDryProof: true };
    await expect(publishVideo(input)).rejects.toThrow('attesa di riconciliazione');
    const previousDry = { read: async () => ({ proof: { evidence: 'draft' }, sha256 }) };
    const progress = { ...input.progress, excluded: async () => ['a'.repeat(64)] };
    await expect(publishVideo({ ...input, progress, previousDry })).resolves.toEqual({ outcome: 'no-fresh-video' });
    expect(input.select).toHaveBeenCalledWith(new Set(['a'.repeat(64), sha256]));
    expect(input.adapter.create).not.toHaveBeenCalled();
    await expect(publishVideo({
      ...input, progress, previousDry,
      select: async () => ({ ...manifest, video: { ...manifest.video, sha256: 'a'.repeat(64) } }),
    })).resolves.toEqual({ outcome: 'no-fresh-video' });
    expect(input.adapter.create).not.toHaveBeenCalled();
  });

  it('salva il checkpoint Facebook ma non carica quando il provider restituisce un URL inatteso', async () => {
    const checkpoint = vi.fn(async () => {});
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ video_id: fbId, upload_url: 'https://example.test' }));
    const adapter = facebookReels({ accountId: fbPage, token: 'synthetic', fetchImpl });
    await expect(adapter.create({ mode: 'live', bytes, checkpoint, caption: '', video: manifest.video }))
      .rejects.toMatchObject({ phase: 'fb-upload-endpoint', reason: 'validation' });
    expect(checkpoint.mock.calls).toEqual([[{ mediaId: fbId }]]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('accetta le forme di percorso di upload LinkedIn viste, solo su www.linkedin.com', () => {
    const part = (url: string) => linkedinUploadParts([{ firstByte: 0, lastByte: 9, uploadUrl: url }], 10);
    expect(part('https://www.linkedin.com/dms-uploads/mp/v2/D4E05AQHabc/uploadedVideo/B56Zabc123?sau=x')).toHaveLength(1);
    for (const refused of [
      'https://example.test/dms-uploads/mp/v2/D4E05AQHabc/uploadedVideo/B56Zabc123',
      'https://www.linkedin.com/dms-uploads/uploadedVideo',
      'https://www.linkedin.com/dms-uploads/mp/v2/D4E05AQHabc/altro',
      'https://www.linkedin.com/dms-uploads/mp/uploadedVideo/../../../oauth/v2/token',
    ]) expect(() => part(refused), refused).toThrow('Endpoint');
  });

  it('scrive il commentary LinkedIn nel little text format, lasciando gli hashtag', () => {
    expect(linkedinLittleText('Operaio (m/f/d) [50%] #frontalieri_ticino https://x.test/a?utm_source=li'))
      .toBe('Operaio \\(m/f/d\\) \\[50%\\] #frontalieri_ticino https://x.test/a?utm\\_source=li');
    expect(linkedinLittleText('e-mail@x # solo \\')).toBe('e-mail\\@x \\# solo \\\\');
  });

  it('descrive un URL di upload senza query né identificativi', () => {
    expect(urlShape('https://www.linkedin.com/dms-uploads/sp/D5605AQHabc123/uploadedVideo?sau=segreto'))
      .toBe('https://www.linkedin.com/dms-uploads/sp/…/uploadedVideo');
    expect(urlShape('https://www.linkedin.com/dms-uploads/AbCdEfGhIjKl/uploadedVideo'))
      .toBe('https://www.linkedin.com/dms-uploads/…/uploadedVideo');
    expect(urlShape(undefined)).toBe('assente o non è un URL');
  });

  it('accetta l’URL di upload Facebook dello stesso media anche con un’altra versione Graph', async () => {
    const fetchImpl = request(
      Response.json({ video_id: fbId, upload_url: `https://rupload.facebook.com/video-upload/v99.0/${fbId}` }),
      Response.json({ success: true }),
      Response.json({ success: true }),
      Response.json({
        id: fbId, from: { id: fbPage }, published: false,
        status: { uploading_phase: { status: 'complete' }, processing_phase: { status: 'complete' } },
      }),
    );
    const adapter = facebookReels({ accountId: fbPage, token: 'synthetic', fetchImpl });
    await expect(adapter.create({ mode: 'dry', bytes, caption: 'Fixture', checkpoint: vi.fn(async () => {}) })).resolves.toEqual({ evidence: 'draft' });
    // il token va solo sull'URL costruito da noi, mai su quello della risposta
    expect(String(fetchImpl.mock.calls[1][0])).toBe(`https://rupload.facebook.com/video-upload/${GRAPH_API_VERSION}/${fbId}`);
  });

  it('archivia una bozza Facebook il cui upload non è finito e tiene quella altrui', async () => {
    const draft = (from: string, status: string) => () => Response.json({ id: fbId, from: { id: from }, published: false, status: { uploading_phase: { status } } });
    const inspect = (body: () => Response) => facebookReels({
      accountId: fbPage, token: 'synthetic', fetchImpl: vi.fn<typeof fetch>().mockImplementation(async () => body()),
    }).inspectDryRecovery({ mode: 'dry', mediaId: fbId });
    await expect(inspect(draft(fbPage, 'not_started'))).resolves.toEqual({ archivable: true });
    await expect(inspect(draft('11111111', 'not_started'))).rejects.toThrow('bozza');
    await expect(inspect(draft(fbPage, 'complete'))).rejects.toThrow('bozza');
  });
});
