/**
 * video-library.mjs — which explainer videos get a page under /video/, and the durable record of them.
 *
 * Input: the manifests `data/social-explainer/{article,border}-<day>.json`. They are deleted after 60 days, so the
 * library (`data/video-library.json`) keeps everything a page needs. `job` videos never enter: the ads they name
 * expire and the names are burnt into the video.
 *
 * Rules: one video per source page (the newest one replaces text and media, the slug stays); unique titles and
 * descriptions; the «follow me / link in bio» lines of the social cut are dropped from the transcript; a video with
 * fewer than MIN_TRANSCRIPT_WORDS words, or whose source page does not answer 200, is not published.
 */
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';

export const VIDEO_KINDS = Object.freeze(['article', 'border']);
export const MANIFEST_NAME_RE = /^(?:article|border)-\d{4}-\d{2}-\d{2}\.json$/u;
export const MIN_TRANSCRIPT_WORDS = 50;
export const LIBRARY_SCHEMA_VERSION = 1;
export const SITE_ORIGIN = 'https://frontaliereticino.ch';
export const MEDIA_ORIGIN = 'https://cdn.frontaliereticino.ch';
/** Stable web copies: the social keys (images/social/**) are overwritten by every re-run. */
export const VIDEO_MEDIA_PREFIX = 'videos/web';
// Production answers 403 to a Node default User-Agent.
export const VIDEO_USER_AGENT = 'FrontaliereTicino-VideoPages/1.0 (+https://frontaliereticino.ch)';

const SLUG_BASE_MAX = 70;
const SOCIAL_ONLY_SCENES = new Set(['follow', 'outro']);
/** A sentence that only makes sense on a social feed. */
const SOCIAL_CTA_RE = /\bsegui(?:mi|ci)\b|\bsegu(?:i|ite)\s+(?:(?:il|la)\s+)?(?:(?:mio|nostro|nostra)\s+)?(?:profilo|pagina|canale)\b|\bin\s+bio\b|\bnei\s+commenti\b|\biscriviti\b/iu;

/**
 * The key carries the video's content hash: a newer video of the same source never overwrites the one a live page
 * still describes, even if the upload of its page fails.
 */
export const videoMediaKey = (slug, sha256, extension) => `${VIDEO_MEDIA_PREFIX}/${slug}-${sha256.slice(0, 8)}.${extension}`;

export function withoutSocialCalls(text) {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+(?=[\p{Lu}«"])/u)
    .filter((sentence) => !SOCIAL_CTA_RE.test(sentence))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function transcriptSections(scenes) {
  return (Array.isArray(scenes) ? scenes : [])
    .filter((scene) => scene && !SOCIAL_ONLY_SCENES.has(scene.type))
    .map((scene) => {
      const text = withoutSocialCalls(scene.say);
      // The hook's on-screen title repeats the sentence right under it.
      const heading = scene.type === 'hook' ? '' : String(scene.show?.title ?? scene.show?.label ?? '').trim();
      return heading ? { heading, text } : { text };
    })
    .filter((section) => section.text);
}

export function countWords(sections) {
  return sections.reduce(
    (total, { text }) => total + text.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length,
    0,
  );
}

export function slugify(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const dayLabel = (day) => new Intl.DateTimeFormat('it-CH', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
}).format(new Date(`${day}T00:00:00Z`));

const capitalize = (value) => value.charAt(0).toLocaleUpperCase('it') + value.slice(1);

const isUnder = (url, origin) => typeof url === 'string' && url.startsWith(`${origin}/`);

/**
 * What one manifest offers to the library: `{ candidate }`, or `{ reason }` when it must not get a page.
 */
export function candidateFromManifest(manifest) {
  const kind = manifest?.kind;
  if (!VIDEO_KINDS.includes(kind)) return { reason: `tipo «${kind}» escluso dalla sezione` };
  const script = manifest.script ?? {};
  const video = manifest.video ?? {};
  const slotDay = String(manifest.slotDay ?? '');
  const sourceUrl = String(script.sourceUrl ?? '');
  const platforms = [manifest.urls?.instagram, manifest.urls?.tiktok];
  const videoSources = platforms.map((entry) => entry?.video).filter((url) => isUnder(url, MEDIA_ORIGIN));
  const posterSources = platforms.map((entry) => entry?.cover).filter((url) => isUnder(url, MEDIA_ORIGIN));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(slotDay) || !Number.isFinite(Date.parse(manifest.builtAt))) return { reason: 'data mancante' };
  if (!isUnder(sourceUrl, SITE_ORIGIN)) return { reason: 'pagina fonte mancante o esterna' };
  if (!videoSources.length || !posterSources.length) return { reason: 'video o copertina mancanti' };
  if (!(video.durationMs > 0) || !(video.width > 0) || !(video.height > 0) || !/^[a-f0-9]{64}$/.test(video.sha256 ?? '')) {
    return { reason: 'metadati del video incompleti' };
  }

  const sections = transcriptSections(script.scenes);
  const words = countWords(sections);
  if (words < MIN_TRANSCRIPT_WORDS) return { reason: `testo di ${words} parole, ne servono ${MIN_TRANSCRIPT_WORDS}` };

  const label = String(script.sourceLabel ?? '').replace(/^frontaliereticino\.ch\s*·\s*/iu, '').trim();
  const hook = String(script.scenes?.find((scene) => scene?.type === 'hook')?.show?.title ?? '').trim();
  // Border videos all share one generic source label: their subject is the question in the hook.
  const topic = kind === 'border' ? hook : (label || hook);
  if (!topic) return { reason: 'titolo mancante' };

  return {
    candidate: {
      kind,
      slotDay,
      topic,
      summary: withoutSocialCalls(script.summary) || sections[0].text,
      sourceUrl,
      sourceLabel: capitalize(label || topic),
      publishedAt: manifest.builtAt,
      durationMs: video.durationMs,
      width: video.width,
      height: video.height,
      sha256: video.sha256,
      sources: { video: videoSources, poster: posterSources },
      sections,
    },
  };
}

function uniqueValue(wanted, taken, alternatives) {
  if (!taken.has(wanted)) return wanted;
  for (const alternative of alternatives) if (!taken.has(alternative)) return alternative;
  return alternatives.at(-1);
}

function buildEntry(candidate, previous, others) {
  const { topic, summary, ...record } = candidate;
  const day = dayLabel(candidate.slotDay);
  const title = candidate.kind === 'border' ? `${topic} (settimana del ${day})` : topic;
  const takenTitles = new Set(others.map((entry) => entry.title));
  const takenDescriptions = new Set(others.map((entry) => entry.description));
  let slug = previous?.slug;
  if (!slug) {
    // «… 2026» + «2026-12-17» would repeat the year.
    const stem = slugify(topic).replace(new RegExp(`-${candidate.slotDay.slice(0, 4)}$`), '');
    const base = `${truncateSlugAtWordBoundary(stem, SLUG_BASE_MAX).replace(/-+$/, '')}-${candidate.slotDay}`;
    const takenSlugs = new Set(others.map((entry) => entry.slug));
    slug = base;
    for (let n = 2; takenSlugs.has(slug); n += 1) slug = `${base}-${n}`;
  }
  return {
    ...record,
    slug,
    title: uniqueValue(title, takenTitles, [`${topic} (video del ${day})`, `${topic} (video del ${day}, ${slug})`]),
    description: uniqueValue(summary, takenDescriptions, [`${summary} Video del ${day}.`, `${summary} Video del ${day}: ${slug}.`]),
    videoUrl: `${MEDIA_ORIGIN}/${videoMediaKey(slug, candidate.sha256, 'mp4')}`,
    posterUrl: `${MEDIA_ORIGIN}/${videoMediaKey(slug, candidate.sha256, 'jpg')}`,
    ...(previous?.socialImageSha256 === candidate.sha256
      ? { socialImageUrl: previous.socialImageUrl, socialImageSha256: previous.socialImageSha256 }
      : {}),
    // What is already on R2 for this slug: the publisher moves these forward after each upload.
    ...(previous?.mediaSha256 ? { mediaSha256: previous.mediaSha256 } : {}),
    ...(previous?.pageSha256 ? { pageSha256: previous.pageSha256 } : {}),
  };
}

const isNewer = (candidate, entry) => candidate.sha256 !== entry.sha256
  && (candidate.slotDay > entry.slotDay
    || (candidate.slotDay === entry.slotDay && Date.parse(candidate.publishedAt) > Date.parse(entry.publishedAt)));

const byAge = (a, b) => a.slotDay.localeCompare(b.slotDay) || a.publishedAt.localeCompare(b.publishedAt)
  || a.sourceUrl.localeCompare(b.sourceUrl);

/** Oldest first: the order pages are rendered in, so that «other videos» of a page never changes afterwards. */
export const sortOldestFirst = (videos) => [...videos].sort(byAge);

/**
 * Merge the manifests into the recorded videos.
 *
 * @param {{ videos?: object[] }} library
 * @param {object[]} manifests
 * @param {{ checkSource: (url: string) => Promise<boolean> }} deps
 * @returns {Promise<{ videos: object[], skipped: Array<{ id: string, reason: string }> }>}
 */
export async function mergeLibrary(library, manifests, { checkSource }) {
  const skipped = [];
  const newest = new Map();
  const candidates = [];
  for (const manifest of manifests) {
    const { candidate, reason } = candidateFromManifest(manifest);
    if (candidate) candidates.push(candidate);
    else skipped.push({ id: `${manifest?.kind}-${manifest?.slotDay}`, reason });
  }
  for (const candidate of candidates.sort(byAge)) newest.set(candidate.sourceUrl, candidate);

  // Entries stored before the titles lost their « (video)» suffix.
  const videos = new Map((library?.videos ?? []).map((entry) => [
    entry.sourceUrl,
    { ...entry, title: entry.title.replace(/ \(video\)$/u, '') },
  ]));
  for (const candidate of [...newest.values()].sort(byAge)) {
    const previous = videos.get(candidate.sourceUrl);
    if (previous && !isNewer(candidate, previous)) continue;
    if (!(await checkSource(candidate.sourceUrl))) {
      skipped.push({ id: `${candidate.kind}-${candidate.slotDay}`, reason: `la pagina fonte non risponde 200: ${candidate.sourceUrl}` });
      continue;
    }
    const others = [...videos.values()].filter((entry) => entry.sourceUrl !== candidate.sourceUrl);
    videos.set(candidate.sourceUrl, buildEntry(candidate, previous, others));
  }
  return { videos: sortOldestFirst(videos.values()), skipped };
}

/** 200 and nothing else: a redirect or an error page is not a source to send a reader to. */
export async function sourceIsLive(url, { fetchImpl = fetch } = {}) {
  try {
    const response = await fetchImpl(url, {
      redirect: 'manual',
      headers: { 'User-Agent': VIDEO_USER_AGENT, Accept: 'text/html' },
      signal: AbortSignal.timeout(20_000),
    });
    await response.body?.cancel();
    return response.status === 200;
  } catch {
    return false;
  }
}

const escapeXml = (value) => String(value).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
}[c]));

/** Google video sitemap. Title, description, thumbnail and URLs are the ones the page and its VideoObject carry. */
export function videoSitemapXml(videos, pagePath) {
  const urls = videos.map((video) => `  <url>
    <loc>${escapeXml(`${SITE_ORIGIN}${pagePath(video.slug)}`)}</loc>
    <video:video>
      <video:thumbnail_loc>${escapeXml(video.posterUrl)}</video:thumbnail_loc>
      <video:title>${escapeXml(video.title)}</video:title>
      <video:description>${escapeXml(video.description.slice(0, 2048))}</video:description>
      <video:content_loc>${escapeXml(video.videoUrl)}</video:content_loc>
      <video:duration>${Math.max(1, Math.round(video.durationMs / 1000))}</video:duration>
      <video:publication_date>${escapeXml(video.publishedAt)}</video:publication_date>
    </video:video>
  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">
${urls.join('\n')}
</urlset>
`;
}
