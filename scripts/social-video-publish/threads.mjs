import { buildExplainerCaption, SYNTHETIC_VOICE_NOTE } from '../lib/social-explainer-publish.mjs';
import { apiJson, sleep, VideoApiError } from './http.mjs';
import { THREADS_GRAPH, THREADS_USERNAME, threadsProfile } from './threads-oauth.mjs';

const ID = /^\d{5,32}$/u;
const VIDEO_URL = /^https:\/\/cdn\.frontaliereticino\.ch\/images\/social\/(instagram|tiktok)\/(article|job|border)-\d{4}-\d{2}-\d{2}\.mp4$/u;
const MAX_TEXT = 500;
const BIO = '🔎 Per dettagli e fonti: link in bio.';

function threadsCaption(manifest) {
  const lines = buildExplainerCaption({
    channel: 'instagram', script: manifest.script, lines: manifest.lines,
    aiDisclosureInVideo: manifest.aiDisclosureInVideo,
  }).split('\n');
  const footer = manifest.aiDisclosureInVideo ? [BIO, SYNTHETIC_VOICE_NOTE] : [BIO];
  const suffix = '\n\n' + footer.join('\n');
  const text = lines.filter((line) => line !== SYNTHETIC_VOICE_NOTE && line !== BIO).join('\n').trim();
  let caption = '';
  for (const character of text) {
    if (caption.length + character.length + suffix.length > MAX_TEXT) break;
    caption += character;
  }
  return caption.trimEnd() + suffix;
}

function publishedPermalink(post) {
  let url;
  try { url = new URL(post.permalink); } catch { return false; }
  if (!/^[-\w]+$/u.test(post.shortcode ?? '') || url.protocol !== 'https:'
      || !['threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'].includes(url.host)
      || url.search || url.hash || url.username || url.password) return false;
  return url.pathname === `/@${THREADS_USERNAME}/post/${post.shortcode}`
    || url.pathname === `/@${THREADS_USERNAME}/post/${post.shortcode}/`;
}

export function threadsVideo({ accountId, token, fetchImpl = fetch, wait = sleep }) {
  if (!ID.test(accountId ?? '') || !token) throw new Error('Credenziali Threads assenti o non valide');
  const headers = { Authorization: 'Bearer ' + token };

  function request(operation, path, body) {
    return apiJson(fetchImpl, operation, THREADS_GRAPH + path,
      body ? { method: 'POST', headers, body: new URLSearchParams(body) } : { headers });
  }

  async function ready(mediaId, poll) {
    if (!ID.test(mediaId ?? '')) throw new Error('ID container Threads assente o non valido');
    for (let attempt = 0; attempt < (poll ? 12 : 1); attempt += 1) {
      const container = await request('Stato container Threads', `/${mediaId}?fields=id,status`);
      if (container.id !== mediaId) throw new Error('ID container Threads inatteso');
      if (container.status === 'FINISHED') return { evidence: 'unpublished-container' };
      if (container.status !== 'IN_PROGRESS' || !poll) break;
      if (attempt < 11) await wait(5000);
    }
    throw new Error('Container Threads senza prova di preparazione');
  }

  async function readPublished({ nativePostId, startedAt }) {
    if (!ID.test(nativePostId ?? '')) throw new Error('ID post Threads non disponibile: riconciliazione necessaria');
    const post = await request('Lettura post Threads', `/${nativePostId}?fields=id,media_type,owner,username,permalink,shortcode,timestamp`);
    const timestamp = Date.parse(post.timestamp);
    const started = Date.parse(startedAt);
    if (post.id !== nativePostId || post.media_type !== 'VIDEO' || post.username !== THREADS_USERNAME
        || (post.owner != null && post.owner.id !== accountId) || !publishedPermalink(post)
        || !Number.isFinite(timestamp) || !Number.isFinite(started) || timestamp < started - 1000) {
      throw new Error('Post Threads non riconciliato con l’identità attesa');
    }
    return { nativePostId, publishedAt: new Date(timestamp).toISOString(), evidence: 'exact-thread' };
  }

  async function publish({ mediaId, startedAt, checkpoint }) {
    await ready(mediaId, true);
    await checkpoint({ stage: 'publish-requested' }, { stage: 'media-preparation', mediaId });
    const post = await request('Pubblicazione Threads', `/${accountId}/threads_publish`, { creation_id: mediaId });
    if (!ID.test(post.id ?? '')) throw new VideoApiError('Ricevuta pubblicazione Threads');
    await checkpoint({ nativePostId: post.id }, { stage: 'publish-requested', mediaId });
    return readPublished({ nativePostId: post.id, startedAt });
  }

  return {
    accountId,
    limits: { min: 3000, max: 90_000 },
    caption: threadsCaption,
    async create({ mode, caption, video, checkpoint, now }) {
      if (!VIDEO_URL.test(video?.url ?? '') || typeof caption !== 'string' || !caption.trim()
          || caption.length > MAX_TEXT) throw new Error('Video o testo Threads non valido');
      await threadsProfile(token, accountId, fetchImpl);
      const container = await request('Creazione container Threads', `/${accountId}/threads`, {
        media_type: 'VIDEO', video_url: video.url, text: caption,
      });
      const mediaId = container.id;
      if (!ID.test(mediaId ?? '')) throw new VideoApiError('Ricevuta container Threads');
      await checkpoint(mode === 'dry' ? { mediaId } : { mediaId, stage: 'media-preparation' });
      if (mode === 'dry') return ready(mediaId, true);
      return publish({ mediaId, startedAt: now.toISOString(), checkpoint });
    },
    async reconcile(state) {
      await threadsProfile(token, accountId, fetchImpl);
      return state.mode === 'dry' ? ready(state.mediaId, true) : readPublished(state);
    },
    async resumeMediaPreparation(state) {
      await threadsProfile(token, accountId, fetchImpl);
      return publish(state);
    },
  };
}
