import { GRAPH_API, GRAPH_API_VERSION } from '../lib/instagram-graph-constants.mjs';
import { verifyExactSocialPublishedPost } from '../lib/social-publish-reconciliation.mjs';
import { apiJson, markRefusal, sleep, urlShape, VideoApiError } from './http.mjs';

const FACEBOOK_ID = /^\d{5,32}$/u;

// L'upload va sempre sull'URL costruito qui sotto: quello della risposta serve
// solo da controllo, quindi conta che sia l'host giusto e lo stesso media, non
// la versione Graph nel percorso.
function isReelUploadUrl(value, mediaId) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.origin === 'https://rupload.facebook.com' && !url.username && !url.password && !url.hash
    && new RegExp(`^/video-upload/v\\d+\\.\\d+/${mediaId}$`, 'u').test(url.pathname);
}

export function facebookReels({ accountId, token, fetchImpl = fetch, wait = sleep }) {
  if (!FACEBOOK_ID.test(accountId ?? '') || !token) throw new Error('Credenziale Facebook Page assente');
  const reels = `${GRAPH_API}/${accountId}/video_reels`;
  const auth = { Authorization: `Bearer ${token}` };

  async function reconcile({ mediaId, mode }) {
    if (!FACEBOOK_ID.test(mediaId ?? '')) throw new Error('Manca l’ID della sessione Reel Facebook');
    if (mode === 'live') {
      const proof = await verifyExactSocialPublishedPost({
        platform: 'facebook', capGroup: 'video', accountId, nativePostId: mediaId, accessToken: token, fetchImpl,
      });
      return { nativePostId: mediaId, publishedAt: proof.publishedAt, evidence: 'api-read' };
    }
    const url = `${GRAPH_API}/${mediaId}?fields=id,from,published,status`;
    const result = await apiJson(fetchImpl, 'Leggi bozza Facebook', url, { headers: auth });
    if (result.id !== mediaId || String(result.from?.id) !== accountId || result.published !== false
        || result.status?.uploading_phase?.status !== 'complete'
        || result.status?.processing_phase?.status !== 'complete') {
      throw new Error('Facebook non ha ancora confermato la bozza');
    }
    return { evidence: 'draft' };
  }

  async function uploadMedia(mediaId, bytes) {
    const url = `https://rupload.facebook.com/video-upload/${GRAPH_API_VERSION}/${mediaId}`;
    const upload = await apiJson(fetchImpl, 'Carica Reel Facebook', url, {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${token}`,
        offset: '0',
        file_size: String(bytes.length),
        'Content-Type': 'application/octet-stream',
      },
      body: bytes,
    });
    if (upload.success !== true) throw new VideoApiError('Upload Reel Facebook non confermato');
  }

  // Un 4xx sul `finish` vale come rifiuto solo se la risorsa dice che la pubblicazione non è mai partita.
  async function confirmRefusal(error, mediaId) {
    if (!markRefusal(error).refused) return error;
    try {
      const draft = await apiJson(fetchImpl, 'Leggi bozza Facebook', `${GRAPH_API}/${mediaId}?fields=id,published,status`, { headers: auth });
      if (draft.id === mediaId && draft.published === false && draft.status?.publishing_phase?.status === 'not_started') return error;
    } catch {
      // Senza risposta l'esito resta incerto.
    }
    delete error.refused;
    return error;
  }

  async function finish({ mode, mediaId, caption, checkpoint }) {
    if (mode === 'live') {
      await checkpoint(
        { stage: 'publication-started', pendingCaption: null, pendingVideo: null },
        { stage: 'media-preparation', mediaId },
      );
    }
    const finished = await apiJson(fetchImpl, 'Completa Reel Facebook', reels, {
      method: 'POST',
      headers: auth,
      body: new URLSearchParams({
        upload_phase: 'finish',
        video_id: mediaId,
        video_state: mode === 'dry' ? 'DRAFT' : 'PUBLISHED',
        description: caption,
      }),
    }).catch(async (error) => { throw mode === 'live' ? await confirmRefusal(error, mediaId) : error; });
    if (finished.success !== true) throw new VideoApiError('Completamento Reel Facebook non confermato');
    let last;
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) await wait(5000);
      try {
        return await reconcile({ mode, mediaId });
      } catch (error) {
        last = error;
      }
    }
    throw last;
  }

  return {
    accountId,
    limits: { min: 3000, max: 90_000 },
    reconcile,
    async inspectDryRecovery(state) {
      if (state.mediaId === undefined) return { archivable: true };
      try {
        return { proof: await reconcile(state) };
      } catch (error) {
        if (!FACEBOOK_ID.test(state.mediaId ?? '')) throw error;
        // Una bozza il cui upload non è mai finito non diventerà una prova né un
        // post: si archivia, come il media LinkedIn rimasto in attesa.
        const draft = await apiJson(fetchImpl, 'Leggi bozza Facebook', `${GRAPH_API}/${state.mediaId}?fields=id,from,published,status`, { headers: auth });
        const uploading = draft.status?.uploading_phase?.status;
        if (draft.id === state.mediaId && draft.published === false && String(draft.from?.id) === accountId
            && typeof uploading === 'string' && uploading !== 'complete') {
          return { archivable: true };
        }
        throw error;
      }
    },
    async resumeMediaPreparation({ mediaId, pendingVideo, pendingCaption, uploadConfirmed, checkpoint, download }) {
      if (!FACEBOOK_ID.test(mediaId ?? '') || !pendingVideo || typeof pendingCaption !== 'string') {
        throw new Error('Checkpoint Reel Facebook incompleto');
      }
      if (!uploadConfirmed) {
        const status = await apiJson(fetchImpl, 'Leggi upload Reel Facebook', `${GRAPH_API}/${mediaId}?fields=status`, { headers: auth });
        if (status.status?.uploading_phase?.status !== 'complete') await uploadMedia(mediaId, await download(pendingVideo));
        await checkpoint({ uploadConfirmed: true }, { stage: 'media-preparation', mediaId });
      }
      return finish({ mode: 'live', mediaId, caption: pendingCaption, checkpoint });
    },
    async create({ mode, bytes, caption, checkpoint, video }) {
      const start = await apiJson(fetchImpl, 'Apri sessione Reel Facebook', reels, {
        method: 'POST', headers: auth, body: new URLSearchParams({ upload_phase: 'start' }),
      });
      const mediaId = start.video_id;
      if (!FACEBOOK_ID.test(mediaId ?? '')) throw new VideoApiError('ID Reel Facebook mancante');
      await checkpoint({ mediaId });
      if (!isReelUploadUrl(start.upload_url, mediaId)) {
        throw Object.assign(new VideoApiError('Endpoint di upload Reel Facebook inatteso'), { detail: urlShape(start.upload_url) });
      }
      if (mode === 'live') {
        await checkpoint(
          { stage: 'media-preparation', pendingCaption: caption, pendingVideo: video },
          { mediaId },
        );
      }
      await uploadMedia(mediaId, bytes);
      if (mode === 'live') await checkpoint({ uploadConfirmed: true }, { stage: 'media-preparation', mediaId });
      return finish({ mode, mediaId, caption, checkpoint });
    },
  };
}
