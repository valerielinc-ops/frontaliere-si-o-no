import { GRAPH_API, GRAPH_API_VERSION } from '../lib/instagram-graph-constants.mjs';
import { verifyExactSocialPublishedPost } from '../lib/social-publish-reconciliation.mjs';
import { apiJson, sleep, VideoApiError } from './http.mjs';

const FACEBOOK_ID = /^\d{5,32}$/u;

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
    });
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
      return { proof: await reconcile(state) };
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
      const uploadUrl = `https://rupload.facebook.com/video-upload/${GRAPH_API_VERSION}/${mediaId}`;
      await checkpoint({ mediaId });
      if (start.upload_url !== uploadUrl) throw new VideoApiError('Endpoint di upload Reel Facebook inatteso');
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
