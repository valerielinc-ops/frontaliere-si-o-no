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

  return {
    accountId,
    limits: { min: 3000, max: 90_000 },
    reconcile,
    async create({ mode, bytes, caption, checkpoint }) {
      const start = await apiJson(fetchImpl, 'Apri sessione Reel Facebook', reels, {
        method: 'POST', headers: auth, body: new URLSearchParams({ upload_phase: 'start' }),
      });
      if (!FACEBOOK_ID.test(start.video_id ?? '')) throw new VideoApiError('ID Reel Facebook mancante');
      await checkpoint({ mediaId: start.video_id });
      const uploadUrl = `https://rupload.facebook.com/video-upload/${GRAPH_API_VERSION}/${start.video_id}`;
      if (start.upload_url !== uploadUrl) throw new Error('Endpoint di upload Reel Facebook inatteso');
      const upload = await apiJson(fetchImpl, 'Carica Reel Facebook', uploadUrl, {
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
      const finished = await apiJson(fetchImpl, 'Completa Reel Facebook', reels, {
        method: 'POST',
        headers: auth,
        body: new URLSearchParams({
          upload_phase: 'finish',
          video_id: start.video_id,
          video_state: mode === 'dry' ? 'DRAFT' : 'PUBLISHED',
          description: caption,
        }),
      });
      if (finished.success !== true) throw new VideoApiError('Completamento Reel Facebook non confermato');
      let last;
      for (let attempt = 0; attempt < 6; attempt++) {
        if (attempt > 0) await wait(5000);
        try {
          return await reconcile({ mode, mediaId: start.video_id });
        } catch (error) {
          last = error;
        }
      }
      throw last;
    },
  };
}
