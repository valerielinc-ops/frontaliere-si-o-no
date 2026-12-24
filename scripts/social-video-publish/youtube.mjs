import { createHash } from 'node:crypto';
import { decryptJson, encryptJson, runKeyFrom } from '../../functions/src/lib/evidenceCrypto.js';
import { apiJson, sleep } from './http.mjs';

const API = 'https://www.googleapis.com/youtube/v3';
const INSERT = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const VIDEO_ID = /^[-\w]{11}$/u;
export const YOUTUBE_CHANNEL = 'UCdc575Hw8rXXkm8K_lsIwCw';

function keywordFor(manifest) {
  const raw = manifest.trace?.searchKeyword;
  const keyword = typeof raw === 'string' ? raw.trim() : '';
  return keyword && !/[<>\p{Cc}\p{Zl}\p{Zp}]/u.test(keyword) && Array.from(keyword).length <= 100 ? keyword : null;
}

export function youtubeMetadata(manifest, aiLabelMode) {
  const keyword = keywordFor(manifest);
  if (!keyword) {
    throw new Error('Parola chiave YouTube mancante o non valida');
  }
  const link = new URL(manifest.ledgerItems[0].url);
  if (link.origin !== 'https://frontaliereticino.ch' || link.username || link.password) {
    throw new Error('Fonte editoriale YouTube fuori dal sito');
  }
  return {
    snippet: { title: keyword, description: `${keyword}\n\n${link.href}`, categoryId: '22' },
    status: { privacyStatus: 'public', containsSyntheticMedia: String(aiLabelMode ?? '').trim().toLowerCase() === 'on' },
  };
}

async function send(fetchImpl, url, options) {
  try {
    return await fetchImpl(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(60_000) });
  } catch { return null; }
}

function sessionUrl(location) {
  let url;
  try { url = new URL(location); } catch { throw new Error('Sessione YouTube non valida'); }
  if (url.origin !== 'https://www.googleapis.com' || url.username || url.password || url.hash
      || url.pathname !== '/upload/youtube/v3/videos' || url.searchParams.getAll('upload_id').length !== 1
      || !url.searchParams.get('upload_id')) {
    throw new Error('Sessione YouTube non valida');
  }
  return url;
}

function receivedOffset(response, size) {
  const range = response.headers.get('range');
  if (range === null) return 0;
  const match = /^bytes=0-(\d+)$/u.exec(range);
  const offset = match ? Number(match[1]) + 1 : NaN;
  if (!Number.isSafeInteger(offset) || offset >= size) throw new Error('Intervallo YouTube non valido');
  return offset;
}

const metadataHash = (snippet) => createHash('sha256')
  .update(JSON.stringify([snippet.title, snippet.description])).digest('hex');

export function youtubeShorts({ token, checkpointKey, fetchImpl = fetch, wait = sleep }) {
  const auth = { Authorization: `Bearer ${token}` };
  const key = checkpointKey ? runKeyFrom(checkpointKey) : null;

  async function verifyChannel() {
    const channels = await apiJson(fetchImpl, 'Verifica canale YouTube', `${API}/channels?part=id&mine=true`, { headers: auth });
    if (channels.items?.length !== 1 || channels.items[0].id !== YOUTUBE_CHANNEL) {
      throw new Error('Canale YouTube diverso da quello atteso');
    }
  }

  async function reconcile({ nativePostId, disclosureVerified, youtubeMetadataHash }) {
    if (!token || !VIDEO_ID.test(nativePostId ?? '') || disclosureVerified !== true) {
      throw new Error('Ricevuta YouTube da verificare in Studio');
    }
    const url = new URL(`${API}/videos`);
    url.search = new URLSearchParams({ part: 'snippet,status', id: nativePostId }).toString();
    const result = await apiJson(fetchImpl, 'Leggi Short YouTube', url, { headers: auth });
    const video = result.items?.find((item) => item.id === nativePostId);
    const publishedAt = video?.snippet?.publishedAt;
    if (video?.snippet?.channelId !== YOUTUBE_CHANNEL || video?.status?.privacyStatus !== 'public'
        || video.status.uploadStatus !== 'processed' || !Number.isFinite(Date.parse(publishedAt))
        || metadataHash(video.snippet) !== youtubeMetadataHash) {
      throw new Error('Pubblicazione YouTube da riconciliare');
    }
    return { nativePostId, publishedAt, evidence: 'api-read' };
  }

  async function transfer({ location, bytes, caption, checkpoint, stage, resume }) {
    if (stage === 'youtube-upload-prepared') {
      await checkpoint({ stage: 'publication-started' }, { stage });
    }
    let offset = 0;
    let probe = resume;
    // Riprendi la sola sessione corrente. Un processo successivo può verificare
    // un ID noto, ma non può allocare un'altra sessione per lo stesso intento.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const body = probe ? undefined : bytes.subarray(offset);
      const result = await send(fetchImpl, location, { method: 'PUT', headers: {
        ...auth, 'Content-Type': 'video/mp4', 'Content-Length': String(body?.length ?? 0),
        'Content-Range': probe ? `bytes */${bytes.length}` : `bytes ${offset}-${bytes.length - 1}/${bytes.length}`,
      }, body });
      if (result?.status === 308) {
        const updated = result.headers.get('location');
        if (updated !== null && sessionUrl(updated).searchParams.get('upload_id') !== location.searchParams.get('upload_id')) {
          throw new Error('Sessione YouTube diversa nel probe');
        }
        offset = receivedOffset(result, bytes.length);
        probe = false;
        continue;
      }
      if (!result || result.status === 429 || result.status >= 500) {
        probe = true;
        if (attempt < 7) await wait(Math.min(8000, 1000 * 2 ** attempt));
        continue;
      }
      if (![200, 201].includes(result.status)) break;
      const video = await result.json().catch(() => null);
      if (!VIDEO_ID.test(video?.id ?? '')) break;
      // The API leaves the field out when it is false (seen on 2026-12-24): absent means «not synthetic», but only
      // inside a status block — a response without it confirms nothing.
      const disclosureVerified = typeof video.status === 'object' && video.status !== null
        && (video.status.containsSyntheticMedia ?? false) === caption.status.containsSyntheticMedia;
      const proof = { nativePostId: video.id, disclosureVerified, youtubeMetadataHash: metadataHash(caption.snippet) };
      await checkpoint({ ...proof, youtubeSession: null }, { stage: 'publication-started' });
      return reconcile(proof);
    }
    throw new Error('Esito upload YouTube incerto');
  }

  return {
    accountId: YOUTUBE_CHANNEL,
    limits: {
      min: 1000, max: 180_000,
      dimensions: ({ width, height }) => Number.isSafeInteger(width) && Number.isSafeInteger(height)
        && width > 0 && height >= width,
      eligibility: (manifest) => keywordFor(manifest) !== null,
    },
    caption: youtubeMetadata,
    reconcile,
    async resumePending({ youtubeSession, sha256, stage, checkpoint, download }) {
      if (!token || !key || !youtubeSession || !['youtube-upload-prepared', 'publication-started'].includes(stage)) {
        throw new Error('Checkpoint YouTube non riprendibile');
      }
      const sealed = decryptJson(youtubeSession, key);
      if (sealed.accountId !== YOUTUBE_CHANNEL || sealed.video?.sha256 !== sha256 || !/^[a-f0-9]{64}$/u.test(sha256)) {
        throw new Error('Checkpoint YouTube diverso dalla prenotazione');
      }
      const location = sessionUrl(sealed.location);
      await verifyChannel();
      const bytes = await download(sealed.video);
      return transfer({ location, bytes, caption: sealed.caption, checkpoint, stage, resume: true });
    },
    async create({ mode, bytes, caption, checkpoint, video }) {
      if (mode === 'dry') return { evidence: 'metadata-validated' };
      if (!token) throw new Error('Token YouTube assente');
      if (!key) throw new Error('Chiave checkpoint YouTube assente');
      await verifyChannel();
      const opened = await send(fetchImpl, INSERT, {
        method: 'POST',
        headers: {
          ...auth, 'Content-Type': 'application/json', 'X-Upload-Content-Type': 'video/mp4',
          'X-Upload-Content-Length': String(bytes.length),
        },
        body: JSON.stringify(caption),
      });
      if (!opened?.ok) throw new Error('Inizializzazione YouTube non confermata');
      const location = sessionUrl(opened.headers.get('location'));
      const youtubeSession = encryptJson({ accountId: YOUTUBE_CHANNEL, video, location: location.href, caption }, key);
      await checkpoint({ stage: 'youtube-upload-prepared', youtubeSession }, { stage: undefined });
      return transfer({ location, bytes, caption, checkpoint, stage: 'youtube-upload-prepared', resume: false });
    },
  };
}
