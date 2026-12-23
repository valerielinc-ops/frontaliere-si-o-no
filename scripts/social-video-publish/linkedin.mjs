import { LINKEDIN_REST_VERSION } from '../lib/linkedin-links.mjs';
import { verifyExactSocialPublishedPost } from '../lib/social-publish-reconciliation.mjs';
import { apiJson, apiRequest, markRefusal, sleep, urlShape, VideoApiError } from './http.mjs';

const REST = 'https://api.linkedin.com/rest';
const MEMBER = /^urn:li:person:[-\w]+$/u;
const VIDEO = /^urn:li:video:[-\w]+$/u;
const POST = /^urn:li:(share|ugcPost):\d+$/u;
const WARNING_MS = 14 * 24 * 60 * 60 * 1000;

export async function linkedinTokenStatus({ token, clientId, clientSecret, now, fetchImpl = fetch }) {
  if (!token || !clientId || !clientSecret) throw new Error('Credenziali per introspezione LinkedIn incomplete');
  const result = await apiJson(fetchImpl, 'Introspezione token LinkedIn', 'https://www.linkedin.com/oauth/v2/introspectToken', {
    method: 'POST',
    body: new URLSearchParams({ token, client_id: clientId, client_secret: clientSecret }),
  });
  const expiry = Number(result.expires_at) * 1000;
  const scopes = new Set(String(result.scope ?? '').split(/[ ,]+/u));
  if (result.active !== true || !scopes.has('w_member_social') || !Number.isFinite(expiry) || expiry <= now.getTime()) {
    throw new Error('Token LinkedIn non attivo, scaduto o privo di w_member_social');
  }
  return { expiring: expiry - now.getTime() <= WARNING_MS, daysLeft: Math.floor((expiry - now.getTime()) / 86_400_000) };
}

/**
 * `commentary` di /rest/posts è in «little text format»: i caratteri riservati
 * vanno preceduti da backslash, altrimenti il testo può uscire troncato (un
 * ruolo con «(m/f/d)»). Un `#parola` resta un hashtag.
 */
export function linkedinLittleText(text) {
  return String(text).replace(/(#[\p{L}\p{N}_]+)|([\\|{}@[\]()<>#*_~])/gu, (match, hashtag, reserved) => hashtag ?? `\\${reserved}`);
}

export function linkedinUploadParts(instructions, byteLength) {
  if (!Array.isArray(instructions) || !instructions.length) throw new VideoApiError('Intervalli LinkedIn mancanti');
  let next = 0;
  const parts = instructions.map(({ firstByte, lastByte, uploadUrl }, index) => {
    if (firstByte !== next || firstByte >= byteLength || !Number.isSafeInteger(lastByte) || lastByte < firstByte
        || (lastByte >= byteLength && index !== instructions.length - 1)) {
      throw new VideoApiError('Intervalli LinkedIn discontinui o fuori dal file');
    }
    let url;
    try {
      url = new URL(uploadUrl);
    } catch {
      throw new VideoApiError('Endpoint di upload LinkedIn inatteso');
    }
    if (url.origin !== 'https://www.linkedin.com' || url.username || url.password || url.hash
        // Seen on 2026-12-23: /dms-uploads/mp/v2/<id>/uploadedVideo/<id>. The host is what keeps the upload at LinkedIn.
        || !/^\/dms-uploads(?:\/[^/]+)+\/uploadedVideo(?:\/[^/]+)*$/u.test(url.pathname)) {
      throw Object.assign(new VideoApiError('Endpoint di upload LinkedIn inatteso'), { detail: urlShape(uploadUrl) });
    }
    // LinkedIn può indicare la fine del blocco da 4 MiB anche quando
    // l'ultima parte contiene meno byte (esempio ufficiale a parte unica).
    next = Math.min(lastByte + 1, byteLength);
    return { url, start: firstByte, end: next };
  });
  if (next !== byteLength) throw new VideoApiError('Intervalli LinkedIn incompleti');
  return parts;
}

export function linkedinMemberVideo({ accountId, token, fetchImpl = fetch, wait = sleep }) {
  if (!MEMBER.test(accountId ?? '') || !token) throw new Error('Credenziale LinkedIn personale assente');
  const auth = {
    Authorization: `Bearer ${token}`,
    'LinkedIn-Version': LINKEDIN_REST_VERSION,
    'X-Restli-Protocol-Version': '2.0.0',
  };
  const json = { ...auth, 'Content-Type': 'application/json' };

  async function readMediaStatus(mediaId) {
    const value = await apiJson(fetchImpl, 'Leggi video LinkedIn', `${REST}/videos/${encodeURIComponent(mediaId)}`, { headers: auth });
    if (value.id !== mediaId || value.owner !== accountId) throw new Error('Video LinkedIn non associato al membro atteso');
    return value.status;
  }

  // Un media che LinkedIn ha scartato non diventerà mai disponibile: nessun post è partito.
  async function availability(mediaId) {
    const status = await readMediaStatus(mediaId);
    if (status === 'PROCESSING_FAILED') {
      throw Object.assign(new VideoApiError('LinkedIn non ha confermato il completamento del media'), { refused: 'content' });
    }
    return status === 'AVAILABLE';
  }

  async function reconcile({ mode, mediaId, nativePostId, createdAt }) {
    if (!VIDEO.test(mediaId ?? '')) throw new Error('Manca l’URN media LinkedIn');
    if (mode === 'dry') {
      if ((await readMediaStatus(mediaId)) !== 'AVAILABLE') throw new Error('Video LinkedIn non disponibile');
      return { evidence: 'available' };
    }
    if (!POST.test(nativePostId ?? '')) throw new Error('Serve l’ID del post LinkedIn per riconciliare il media');
    try {
      const proof = await verifyExactSocialPublishedPost({
        platform: 'linkedinMember', capGroup: 'video', accountId, nativePostId, expectedMediaId: mediaId,
        accessToken: token, fetchImpl,
      });
      return { nativePostId, publishedAt: proof.publishedAt, evidence: 'api-read' };
    } catch (error) {
      // 201 + ID nativo prova la creazione. Una 403 in lettura, comune con
      // il solo w_member_social, resta distinguibile da una verifica API.
      if (createdAt && error?.status === 403) {
        return { nativePostId, publishedAt: createdAt, evidence: 'create-response' };
      }
      throw error;
    }
  }

  // I ticket prefirmati restano in memoria. Un 503 durante il solo
  // upload o finalize può essere ritentato sullo stesso media qui;
  // questa funzione non viene mai usata per il POST pubblico.
  async function prepareMedia(mode, operation) {
    try {
      return await operation();
    } catch (error) {
      if (mode !== 'live' || error?.status !== 503) throw error;
      await wait(1000);
      return operation();
    }
  }

  async function publishPost({ mediaId, caption, checkpoint, now }) {
    await checkpoint(
      { stage: 'publication-started', pendingCaption: null },
      { stage: 'media-preparation', mediaId },
    );
    const posted = await apiRequest(fetchImpl, 'Pubblica post video LinkedIn', `${REST}/posts`, {
      method: 'POST', headers: json, body: JSON.stringify({
        author: accountId,
        commentary: linkedinLittleText(caption),
        visibility: 'PUBLIC',
        distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
        content: { media: { id: mediaId } },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
      }),
    }).catch((error) => { throw markRefusal(error); });
    const nativePostId = posted.headers.get('x-restli-id');
    if (!POST.test(nativePostId ?? '')) throw new VideoApiError('ID del post LinkedIn mancante', posted);
    const createdAt = posted.status === 201 ? now.toISOString() : null;
    await checkpoint({ nativePostId, createdAt });
    return reconcile({ mediaId, nativePostId, mode: 'live', createdAt });
  }

  return {
    accountId,
    limits: { min: 3000, max: 90_000 },
    reconcile,
    async inspectDryRecovery({ mediaId }) {
      if (!VIDEO.test(mediaId ?? '')) throw new Error('Manca l’URN media LinkedIn');
      const status = await readMediaStatus(mediaId);
      if (status === 'AVAILABLE') return { proof: { evidence: 'available' } };
      return { archivable: status === 'WAITING_UPLOAD' || status === 'PROCESSING_FAILED' };
    },
    async resumeMediaPreparation({ mediaId, pendingCaption, checkpoint, now }) {
      if (!VIDEO.test(mediaId ?? '') || typeof pendingCaption !== 'string') {
        throw new Error('Checkpoint video LinkedIn incompleto');
      }
      if (!(await availability(mediaId))) throw new Error('Video LinkedIn non disponibile');
      return publishPost({ mediaId, caption: pendingCaption, checkpoint, now });
    },
    async create({ mode, bytes, caption, checkpoint, now }) {
      const initialized = await apiJson(fetchImpl, 'Apri sessione video LinkedIn', `${REST}/videos?action=initializeUpload`, {
        method: 'POST', headers: json, body: JSON.stringify({
          initializeUploadRequest: { owner: accountId, fileSizeBytes: bytes.length, uploadCaptions: false, uploadThumbnail: false },
        }),
      });
      const upload = initialized.value;
      if (!VIDEO.test(upload?.video ?? '')) throw new VideoApiError('URN video LinkedIn mancante');
      await checkpoint(mode === 'live'
        ? { mediaId: upload.video, stage: 'media-preparation', pendingCaption: caption }
        : { mediaId: upload.video });
      const parts = linkedinUploadParts(upload.uploadInstructions, bytes.length);
      const uploadedPartIds = [];
      for (const part of parts) {
        // La URL è prefirmata da LinkedIn. Il bearer resta sulle API REST.
        const response = await prepareMedia(mode, () => apiRequest(fetchImpl, 'Carica parte video LinkedIn', part.url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: bytes.subarray(part.start, part.end),
        }));
        const etag = response.headers.get('etag')?.trim().replace(/^"|"$/gu, '');
        if (!etag) throw new VideoApiError('ETag della parte LinkedIn mancante');
        uploadedPartIds.push(etag);
      }
      await prepareMedia(mode, () => apiRequest(fetchImpl, 'Completa upload LinkedIn', `${REST}/videos?action=finalizeUpload`, {
        method: 'POST', headers: json, body: JSON.stringify({
          finalizeUploadRequest: { video: upload.video, uploadToken: upload.uploadToken ?? '', uploadedPartIds },
        }),
      }));
      let available = false;
      for (let attempt = 0; attempt < 6 && !available; attempt++) {
        if (attempt > 0) await wait(5000);
        available = await availability(upload.video);
      }
      if (!available) throw new VideoApiError('LinkedIn non ha confermato il completamento del media');
      if (mode === 'dry') return { evidence: 'available' };

      return publishPost({ mediaId: upload.video, caption, checkpoint, now });
    },
  };
}
