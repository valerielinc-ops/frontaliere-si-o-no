import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { freshManifest } from '../scripts/social-video-publish/manifest.mjs';
import { publishVideo } from '../scripts/social-video-publish/publish.mjs';
import { exchangeYoutubeConsent, youtubeAccessToken, youtubeConsent } from '../scripts/social-video-publish/youtube-oauth.mjs';
import { youtubeMetadata, youtubeShorts, YOUTUBE_CHANNEL } from '../scripts/social-video-publish/youtube.mjs';

const now = new Date();
const videoId = 'exampleID01';
const manifest = {
  version: 1, kind: 'article', slotDay: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(now),
  builtAt: now.toISOString(), script: { kind: 'article', scenes: [{}] }, lines: [],
  trace: { searchKeyword: 'Tasse dei frontalieri', voiceProvider: 'openai-realtime' },
  ledgerItems: [{ url: 'https://frontaliereticino.ch/articoli-frontaliere/tasse/' }], aiDisclosureInVideo: false,
};
const bytes = Buffer.from('video');
const checkpointKey = Buffer.alloc(32, 1).toString('base64');
const video = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
const caption = youtubeMetadata(manifest, 'off');
const location = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=fixture';
const channel = () => Response.json({ items: [{ id: YOUTUBE_CHANNEL }] });
const insert = () => new Response(null, { headers: { location } });
const uploaded = () => Response.json({ id: videoId, status: { containsSyntheticMedia: false } }, { status: 201 });
const listed = (uploadStatus = 'processed') => Response.json({ items: [{ id: videoId, status: { privacyStatus: 'public', uploadStatus },
  snippet: { ...caption.snippet, channelId: YOUTUBE_CHANNEL, publishedAt: now.toISOString() } }] });

function fetchSequence(...results: Response[]) {
  return vi.fn<typeof fetch>().mockImplementation(async () => {
    const result = results.shift();
    if (!result) throw new Error('Chiamata inattesa');
    return result;
  });
}

describe('Shorts', () => {
  it('accetta quadrati e verticali fino a 180s solo per YouTube', () => {
    const name = `article-${manifest.slotDay}`;
    const raw = {
      ...manifest,
      video: { bytes: bytes.length, sha256: 'a'.repeat(64), durationMs: 180_000, width: 720, height: 720 },
      urls: { instagram: { video: `https://cdn.frontaliereticino.ch/images/social/instagram/${name}.mp4` } },
    };
    const { limits } = youtubeShorts({});
    const select = (record: typeof raw) => freshManifest(`${name}.json`, record, now, limits, 'off');
    expect(select(raw)).not.toBeNull();
    expect(select({ ...raw, video: { ...raw.video, height: 1280 } })).not.toBeNull();
    expect(select({ ...raw, video: { ...raw.video, durationMs: 180_001 } })).toBeNull();
    expect(select({ ...raw, video: { ...raw.video, height: 500 } })).toBeNull();
    expect(freshManifest(`${name}.json`, raw, now, { min: 3000, max: 90_000 }, 'off')).toBeNull();
    for (const searchKeyword of ['', 'attese\nvalico', 'lavoro<', 'a'.repeat(101), 42]) {
      expect(select({ ...raw, trace: { ...raw.trace, searchKeyword } } as typeof raw)).toBeNull();
    }
  });

  it('usa la keyword in testa e rispetta la disclosure esplicita', async () => {
    const fetchImpl = fetchSequence();
    const caption = youtubeMetadata(manifest, 'on');
    expect(caption.snippet.title).toBe(manifest.trace.searchKeyword);
    expect(caption.snippet.description.split('\n')[0]).toBe(caption.snippet.title);
    expect(caption.status.containsSyntheticMedia).toBe(true);
    expect(youtubeMetadata(manifest, 'off').status.containsSyntheticMedia).toBe(false);
    const checkpoint = vi.fn();
    await expect(youtubeShorts({ fetchImpl }).create({ mode: 'dry', bytes, caption, checkpoint }))
      .resolves.toEqual({ evidence: 'metadata-validated' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it('dopo un 503 interroga la stessa sessione, riprende il 308 e riconcilia l’ID', async () => {
    const fetchImpl = fetchSequence(channel(), insert(), new Response(null, { status: 503 }),
      new Response(null, { status: 308, headers: { range: 'bytes=0-1', location } }), uploaded(), listed());
    const checkpoint = vi.fn();
    const adapter = youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl, wait: async () => {} });
    await expect(adapter.create({ mode: 'live', bytes, caption, checkpoint, video }))
      .resolves.toMatchObject({ nativePostId: videoId, evidence: 'api-read' });
    expect(fetchImpl.mock.calls.slice(2, 5).map(([url, init]) => [
      String(url), (init?.headers as Record<string, string>)['Content-Range'],
    ])).toEqual([[location, 'bytes 0-4/5'], [location, 'bytes */5'], [location, 'bytes 2-4/5']]);
    const saved = checkpoint.mock.calls[0][0];
    expect(saved).toMatchObject({ stage: 'youtube-upload-prepared', youtubeSession: { alg: 'aes-256-gcm' } });
    expect(JSON.stringify(saved)).not.toContain(location);
    expect(checkpoint.mock.calls[1]).toEqual([{ stage: 'publication-started' }, { stage: 'youtube-upload-prepared' }]);
    expect(checkpoint.mock.calls[2][0]).toMatchObject({ nativePostId: videoId, disclosureVerified: true, youtubeSession: null });
    expect(fetchImpl.mock.calls[3][1]?.redirect).toBe('manual');
  });

  it('accetta la ricevuta anche quando l’API omette il campo sintetico falso', async () => {
    const fetchImpl = fetchSequence(channel(), insert(), new Response(null, { status: 503 }),
      new Response(null, { status: 308, headers: { range: 'bytes=0-1', location } }), Response.json({ id: videoId, status: {} }, { status: 201 }), listed());
    const checkpoint = vi.fn();
    const adapter = youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl, wait: async () => {} });
    await expect(adapter.create({ mode: 'live', bytes, caption, checkpoint, video }))
      .resolves.toMatchObject({ nativePostId: videoId, evidence: 'api-read' });
    expect(fetchImpl.mock.calls.slice(2, 5).map(([url, init]) => [
      String(url), (init?.headers as Record<string, string>)['Content-Range'],
    ])).toEqual([[location, 'bytes 0-4/5'], [location, 'bytes */5'], [location, 'bytes 2-4/5']]);
    const saved = checkpoint.mock.calls[0][0];
    expect(saved).toMatchObject({ stage: 'youtube-upload-prepared', youtubeSession: { alg: 'aes-256-gcm' } });
    expect(JSON.stringify(saved)).not.toContain(location);
    expect(checkpoint.mock.calls[1]).toEqual([{ stage: 'publication-started' }, { stage: 'youtube-upload-prepared' }]);
    expect(checkpoint.mock.calls[2][0]).toMatchObject({ nativePostId: videoId, disclosureVerified: true, youtubeSession: null });
    expect(fetchImpl.mock.calls[3][1]?.redirect).toBe('manual');
  });

  it('non dà per verificata la disclosure se la risposta non ha il blocco status', async () => {
    const fetchImpl = fetchSequence(channel(), insert(), new Response(null, { status: 503 }),
      new Response(null, { status: 308, headers: { range: 'bytes=0-1', location } }), Response.json({ id: videoId }, { status: 201 }), listed());
    const checkpoint = vi.fn();
    const adapter = youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl, wait: async () => {} });
    await expect(adapter.create({ mode: 'live', bytes, caption, checkpoint, video }))
      .rejects.toThrow('da verificare in Studio');
    expect(fetchImpl.mock.calls.slice(2, 5).map(([url, init]) => [
      String(url), (init?.headers as Record<string, string>)['Content-Range'],
    ])).toEqual([[location, 'bytes 0-4/5'], [location, 'bytes */5'], [location, 'bytes 2-4/5']]);
    const saved = checkpoint.mock.calls[0][0];
    expect(saved).toMatchObject({ stage: 'youtube-upload-prepared', youtubeSession: { alg: 'aes-256-gcm' } });
    expect(JSON.stringify(saved)).not.toContain(location);
    expect(checkpoint.mock.calls[1]).toEqual([{ stage: 'publication-started' }, { stage: 'youtube-upload-prepared' }]);
    expect(checkpoint.mock.calls[2][0]).toMatchObject({ nativePostId: videoId, disclosureVerified: false, youtubeSession: null });
    expect(fetchImpl.mock.calls[3][1]?.redirect).toBe('manual');
  });

  it('se perde la sessione, il tentativo successivo non apre un altro insert', async () => {
    const fetchImpl = fetchSequence(channel(), insert(), new Response(null, { status: 404 }), channel(), new Response(null, { status: 404 }));
    const adapter = youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl });
    let state: Record<string, unknown> | null = null;
    const progress = {
      read: async () => state, begin: async (fields: object) => { state = fields as Record<string, unknown>; },
      update: async (fields: object) => { state = { ...state, ...fields }; }, remove: vi.fn(),
    };
    const record = { ...manifest, video };
    const options = {
      platform: 'youtube', mode: 'live', adapter, progress, now, aiLabelMode: 'off',
      previousDry: { read: async () => null }, readLedger: async () => [], appendLedger: vi.fn(),
      reservations: { claim: async () => ({ allowed: true }), mark: vi.fn(), release: vi.fn() },
      select: async () => record, download: async () => bytes,
    };
    await expect(publishVideo(options)).rejects.toThrow('Esito upload YouTube incerto');
    await expect(publishVideo(options)).rejects.toThrow('Esito upload YouTube incerto');
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual([undefined, 'POST', 'PUT', undefined, 'PUT']);
    expect(progress.remove).not.toHaveBeenCalled();
    expect(options.reservations.release).not.toHaveBeenCalled();
  });

  it('dopo un arresto tra envelope e primo PUT riprende solo il ticket salvato e aspetta processed', async () => {
    const initial = fetchSequence(channel(), insert());
    const first = youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl: initial });
    let persisted: Record<string, unknown> = {};
    const checkpoint = vi.fn(async (fields: object) => {
      if ('youtubeSession' in fields) persisted = { ...persisted, ...fields };
      else throw new Error('arresto simulato');
    });
    await expect(first.create({ mode: 'live', bytes, caption, checkpoint, video })).rejects.toThrow('arresto simulato');
    expect(initial.mock.calls.map(([, req]) => req?.method)).toEqual([undefined, 'POST']);
    expect(persisted.stage).toBe('youtube-upload-prepared');
    expect(JSON.stringify(persisted)).not.toContain(location);

    const later = fetchSequence(channel(), new Response(null, { status: 308, headers: { location } }), uploaded(), listed('uploaded'), listed());
    const resumed = youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl: later });
    const save = vi.fn(async (fields: object) => { persisted = { ...persisted, ...fields }; });
    const recover = { ...persisted, sha256: video.sha256, checkpoint: save, download: async () => bytes };
    await expect(resumed.resumePending({ ...recover, sha256: 'b'.repeat(64) })).rejects.toThrow('Checkpoint YouTube diverso');
    expect(later).not.toHaveBeenCalled();
    await expect(resumed.resumePending(recover)).rejects.toThrow('Pubblicazione YouTube da riconciliare');
    expect(later.mock.calls.slice(1, 3).map(([url, req]) => [String(url), req?.method, req?.redirect]))
      .toEqual([[location, 'PUT', 'manual'], [location, 'PUT', 'manual']]);
    expect(persisted).toMatchObject({ nativePostId: videoId, youtubeSession: null });
    await expect(resumed.reconcile(persisted)).resolves.toMatchObject({ nativePostId: videoId });
  });

  it('chiave assente, record legacy e 308 di altro ticket non consentono una nuova sessione', async () => {
    const emptyFetch = fetchSequence();
    const checkpoint = vi.fn();
    await expect(youtubeShorts({ token: 'fixture', fetchImpl: emptyFetch }).create({ mode: 'live', bytes, caption, checkpoint, video }))
      .rejects.toThrow();
    await expect(youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl: emptyFetch })
      .resumePending({ stage: 'publication-started', sha256: video.sha256, checkpoint, download: async () => bytes }))
      .rejects.toThrow('Checkpoint YouTube non riprendibile');
    expect(emptyFetch).not.toHaveBeenCalled();
    const other = fetchSequence(channel(), insert(), new Response(null, {
      status: 308, headers: { location: location.replace('fixture', 'altro') },
    }));
    await expect(youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl: other })
      .create({ mode: 'live', bytes, caption, checkpoint, video })).rejects.toThrow('Sessione YouTube diversa');
    expect(other.mock.calls.map(([, req]) => req?.method)).toEqual([undefined, 'POST', 'PUT']);
  });

  it('rifiuta la sessione fuori host e l’identità Google sbagliata', async () => {
    const caption = youtubeMetadata(manifest, 'off');
    const checkpoint = vi.fn();
    const badLocation = fetchSequence(channel(), new Response(null, { headers: { location: 'https://example.com/' } }));
    await expect(youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl: badLocation }).create({ mode: 'live', bytes, caption, checkpoint, video }))
      .rejects.toThrow('Sessione YouTube non valida');
    const wrongChannel = fetchSequence(Response.json({ items: [{ id: 'altro' }] }));
    await expect(youtubeShorts({ token: 'fixture', checkpointKey, fetchImpl: wrongChannel }).create({ mode: 'live', bytes, caption, checkpoint, video }))
      .rejects.toThrow('Canale YouTube diverso');
    expect(badLocation).toHaveBeenCalledTimes(2);
    expect(wrongChannel).toHaveBeenCalledTimes(1);
    expect(checkpoint).not.toHaveBeenCalled();
  });
});

describe('OAuth YouTube', () => {
  it('lega state e PKCE alla callback loopback e scambia un solo codice valido', async () => {
    const flow = youtubeConsent({ clientId: 'fixture', port: 49152 });
    const fetchImpl = fetchSequence(Response.json({ access_token: 'fixture', refresh_token: 'refresh' }));
    expect(flow.url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(flow.verifier).digest('base64url'));
    await expect(exchangeYoutubeConsent({ flow, callbackUrl: flow.redirectUri + '?code=x&state=other', clientSecret: 'fixture', fetchImpl }))
      .rejects.toThrow('Callback OAuth');
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(exchangeYoutubeConsent({ flow, callbackUrl: flow.redirectUri + '?code=x&state=' + flow.state, clientSecret: 'fixture', fetchImpl }))
      .resolves.toBe('refresh');
    expect((fetchImpl.mock.calls[0][1]?.body as URLSearchParams).get('code_verifier')).toBe(flow.verifier);
  });

  it('scambia un refresh token senza persistere o restituire altre credenziali', async () => {
    const fetchImpl = fetchSequence(Response.json({ access_token: 'fixture' }));
    await expect(youtubeAccessToken({
      YOUTUBE_CLIENT_ID: 'fixture', SERVER_YOUTUBE_CLIENT_SECRET: 'fixture', SERVER_YOUTUBE_REFRESH_TOKEN: 'fixture',
    }, fetchImpl)).resolves.toBe('fixture');
    expect((fetchImpl.mock.calls[0][1]?.body as URLSearchParams).get('grant_type')).toBe('refresh_token');
  });
});
