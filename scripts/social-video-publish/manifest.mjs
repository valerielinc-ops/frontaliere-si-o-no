import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { buildExplainerCaption, SYNTHETIC_VOICE_NOTE } from '../lib/social-explainer-publish.mjs';
import { facebookUrl } from '../lib/facebook-links.mjs';
import { linkedinUrl } from '../lib/linkedin-links.mjs';
import { requiresExplainerAiDisclosure } from '../social-video/lib/ai-disclosure.mjs';
import { socialPublishLocalDay } from '../lib/social-publish-reservations.mjs';

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SLOT = /^(article|job|border)-(\d{4}-\d{2}-\d{2})\.json$/u;

export function videoMode(value) {
  return ['off', 'dry', 'live'].includes(value) ? value : 'off';
}

function manifestDisclosure(record, mode) {
  const provider = typeof record.trace?.voiceProvider === 'string' ? record.trace.voiceProvider.trim().toLowerCase() : '';
  const env = { SOCIAL_AI_LABEL_MODE: String(mode ?? '').trim().toLowerCase() };
  // I manifest precedenti a B non attestano il provider. Accettiamo
  // soltanto la disclosure positiva verificabile, anche con RC off.
  return requiresExplainerAiDisclosure(provider, env);
}

export function freshManifest(name, record, now, limits, aiLabelMode) {
  const slot = SLOT.exec(name);
  const video = record?.video;
  if (!slot || record?.version !== 1 || record.kind !== slot[1] || record.slotDay !== slot[2]
      || record.script?.kind !== record.kind || !Array.isArray(record.script.scenes)
      || !record.script.scenes.length || !Array.isArray(record.lines)
      || !record.lines.every((line) => typeof line === 'string') || !record.ledgerItems?.length
      || record.aiDisclosureInVideo !== manifestDisclosure(record, aiLabelMode)) return null;
  const builtAt = Date.parse(record.builtAt);
  const age = now.getTime() - builtAt;
  const today = socialPublishLocalDay(now);
  const yesterday = new Date(`${today}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (!Number.isFinite(age) || age < 0 || age > MAX_AGE_MS || socialPublishLocalDay(builtAt) !== today
      || ![today, yesterday.toISOString().slice(0, 10)].includes(record.slotDay)) return null;

  if (!Number.isSafeInteger(video?.bytes) || video.bytes <= 0 || video.bytes > MAX_BYTES
      || !/^[a-f0-9]{64}$/u.test(video.sha256) || !Number.isSafeInteger(video.durationMs)
      || video.durationMs < limits.min || video.durationMs > limits.max
      || !(limits.dimensions ? limits.dimensions(video) : video.width === 1080 && video.height === 1920)
      || (limits.eligibility && !limits.eligibility(record))) return null;

  for (const channel of ['instagram', 'tiktok']) {
    const url = record.urls?.[channel]?.video;
    if (url === `https://cdn.frontaliereticino.ch/images/social/${channel}/${record.kind}-${record.slotDay}.mp4`) {
      return { ...record, video: { ...video, url } };
    }
  }
  return null;
}

export async function selectManifest(directory, now, limits, seen, aiLabelMode) {
  const candidates = [];
  for (const name of await readdir(directory)) {
    if (!SLOT.test(name)) continue;
    const raw = JSON.parse(await readFile(join(directory, name), 'utf8'));
    const manifest = freshManifest(name, raw, now, limits, aiLabelMode);
    if (manifest && !seen.has(manifest.video.sha256)) candidates.push(manifest);
  }
  return candidates.sort((a, b) => Date.parse(b.builtAt) - Date.parse(a.builtAt)
    || a.kind.localeCompare(b.kind))[0] ?? null;
}

export async function readVerifiedVideo(video, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(video.url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new Error('Download video CDN fallito');
  }
  if (!response.ok || !response.body) throw new Error(`Download video CDN fallito (HTTP ${response.status})`);
  const output = Buffer.alloc(video.bytes);
  const hash = createHash('sha256');
  let length = 0;
  for await (const chunk of response.body) {
    if (length + chunk.byteLength > video.bytes) throw new Error('Video CDN più grande del manifest');
    output.set(chunk, length);
    length += chunk.byteLength;
    hash.update(chunk);
  }
  if (length !== video.bytes || hash.digest('hex') !== video.sha256) throw new Error('Video CDN diverso dal manifest');
  return output;
}

export function videoCaption(platform, manifest) {
  const link = new URL(manifest.ledgerItems[0].url);
  if (link.origin !== 'https://frontaliereticino.ch' || link.username || link.password) {
    throw new Error('Link editoriale fuori dal sito');
  }
  const tag = platform === 'facebook' ? facebookUrl : linkedinUrl;
  const target = tag(link.href, `${platform === 'facebook' ? 'facebook' : 'linkedin_member'}_video_${manifest.kind}`,
    `${manifest.kind}-${manifest.slotDay}`);
  const bio = '🔎 Per dettagli e fonti: link in bio.';
  const caption = buildExplainerCaption({
    channel: 'instagram', script: manifest.script, lines: manifest.lines,
    aiDisclosureInVideo: manifest.aiDisclosureInVideo,
  });
  return caption.split('\n').flatMap((line) => {
    if (line === bio) return [`🔎 Per dettagli e fonti: ${target}`];
    if (line === SYNTHETIC_VOICE_NOTE) return manifest.aiDisclosureInVideo ? [SYNTHETIC_VOICE_NOTE] : [];
    return [line];
  }).join('\n');
}
