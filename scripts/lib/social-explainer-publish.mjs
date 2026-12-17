/**
 * social-explainer-publish.mjs — what a built explainer video turns into on
 * each platform: caption and hashtags, ledger rows and the queue entry the
 * social robot already understands (an Instagram Reel / a TikTok MP4).
 *
 * The queue `kind` and `id` stay the ones the slide posters used
 * (`article-<day>`, `job-<day>`, `border-<monday>`), so the robot, its daily
 * cap, the confirmation workflow and the ledger dedup treat the explainer as
 * the post it replaces. The creative is told apart by `creativeVariant:
 * "explainer-v1"` in the ledger rows and in the queue video metadata.
 *
 * Pure module: no filesystem, no network.
 */
import {
  CAROUSEL_HASHTAGS,
  SITE_URL,
  TIKTOK_CAPTION_MAX_CHARS,
  tiktokHashtags,
} from './social-post-utils.mjs';
import {
  INSTAGRAM_CAMPAIGN_ARTICLE,
  INSTAGRAM_CAMPAIGN_BORDER,
  INSTAGRAM_CAMPAIGN_JOB,
  instagramUrl,
} from './instagram-links.mjs';
import {
  TIKTOK_CAMPAIGN_ARTICLE,
  TIKTOK_CAMPAIGN_BORDER,
  TIKTOK_CAMPAIGN_JOB,
  tiktokContentId,
  tiktokUrl,
} from './tiktok-links.mjs';
import {
  buildQueueEntry,
  isConfirmedInLedger,
  isPublishedForKindDay,
  parseQueue,
} from './social-publish-queue.mjs';
import { EXPLAINER_VARIANT } from './social-explainer-script.mjs';

export { EXPLAINER_VARIANT };
export const EXPLAINER_LABEL = 'Video explainer con voce';
export const SYNTHETIC_VOICE_NOTE = 'Voce sintetica.';
export const INSTAGRAM_CAPTION_MAX_CHARS = 2_200;

const CAMPAIGNS = Object.freeze({
  instagram: { article: INSTAGRAM_CAMPAIGN_ARTICLE, job: INSTAGRAM_CAMPAIGN_JOB, border: INSTAGRAM_CAMPAIGN_BORDER },
  tiktok: { article: TIKTOK_CAMPAIGN_ARTICLE, job: TIKTOK_CAMPAIGN_JOB, border: TIKTOK_CAMPAIGN_BORDER },
});

/** Creative metadata copied into every ledger row, per channel. */
export function explainerLedgerFields(channel) {
  const common = {
    creativeId: EXPLAINER_VARIANT,
    creativeBaseId: 'explainer',
    creativeVariant: EXPLAINER_VARIANT,
    creativeLabel: EXPLAINER_LABEL,
  };
  if (channel === 'instagram') {
    return {
      ...common,
      creativeObjective: 'follow',
      primaryMetric: 'follows',
      engagementMechanic: 'profile-follow',
      hookType: 'question-or-myth',
      attentionMechanic: 'animated-explainer',
      engagementLoop: 'follow-then-comment',
      followUpFormat: 'none',
      creativeFormat: 'reel',
    };
  }
  return { ...common, creativeObjective: 'attention-retention', creativeFormat: 'video' };
}

/** `explainer-v1--<id>`: the utm_content slot every GA4 reader can split on. */
export function explainerContent(id) {
  return tiktokContentId(id, EXPLAINER_VARIANT);
}

function taggedUrl(channel, url, kind, id) {
  const campaign = CAMPAIGNS[channel][kind];
  return channel === 'instagram'
    ? instagramUrl(url, campaign, explainerContent(id))
    : tiktokUrl(url, campaign, explainerContent(id));
}

/**
 * Ledger rows of one post — the same rows the slide post would have written
 * (one per ranked item for a job carousel, one for an article or a week of
 * border waits), plus the explainer creative fields.
 *
 * @param {{ channel: 'instagram'|'tiktok', kind: 'article'|'job'|'border', day: string,
 *   items: Array<{ id: string, url: string, views?: number }> }} input
 */
export function buildExplainerLedgerEntries({ channel, kind, day, items }) {
  return items.map((item) => ({
    id: item.id,
    kind,
    url: taggedUrl(channel, item.url, kind, item.id),
    day,
    ...(Number.isFinite(item.views) ? { views: item.views } : {}),
    ...explainerLedgerFields(channel),
  }));
}

function sentence(text) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return /[.!?…]$/u.test(t) ? t : `${t}.`;
}

/**
 * Platform caption: the question that opens the video, what it is about, the
 * ranked lines when the video is a list, the question for the comments, the
 * link-in-bio line of each channel, the synthetic-voice note and the hashtags.
 *
 * @param {{ channel: 'instagram'|'tiktok', script: object, lines?: string[] }} input
 */
export function buildExplainerCaption({ channel, script, lines = [] }) {
  const hook = script.scenes?.[0]?.show?.title || script.scenes?.[0]?.say || '';
  const outro = script.scenes?.[script.scenes.length - 1]?.show?.question || '';
  const kind = script.kind;
  const bio = channel === 'instagram'
    ? '🔎 Per dettagli e fonti: link in bio.'
    : '👉 Link in bio: frontaliereticino.ch';
  const hashtags = channel === 'instagram'
    ? CAROUSEL_HASHTAGS[kind] || CAROUSEL_HASHTAGS.article
    : tiktokHashtags(kind).join(' ');
  const limit = channel === 'instagram' ? INSTAGRAM_CAPTION_MAX_CHARS : TIKTOK_CAPTION_MAX_CHARS;
  const head = [String(hook).trim(), '', sentence(script.summary)].filter((part, i) => i === 1 || part);
  const footer = [outro && `💬 ${String(outro).trim()}`, bio, SYNTHETIC_VOICE_NOTE, '', hashtags].filter((part) => part !== '' ? Boolean(part) : true);
  const base = [...head, '', ...footer].join('\n');
  const room = limit - base.length - 2;
  let listBlock = '';
  if (lines.length && room > 40) {
    const kept = [];
    let used = 0;
    for (const line of lines) {
      if (used + line.length + 1 > room) break;
      kept.push(line);
      used += line.length + 1;
    }
    listBlock = kept.join('\n');
  }
  const caption = listBlock ? [...head, '', listBlock, '', ...footer].join('\n') : base;
  return caption.slice(0, limit);
}

/**
 * The queue entry for one platform: a vertical MP4 plus its cover, in the
 * shape `buildQueueEntry` validates (CDN origin, SHA-256, 1080×1920).
 *
 * @param {{ channel: 'instagram'|'tiktok', kind: string, day: string, caption: string,
 *   coverUrl: string, video: { url: string, bytes: number, sha256: string, durationMs: number, width: number, height: number },
 *   ledgerEntries: object[], now?: number|Date }} input
 */
export function buildExplainerQueueEntry({ channel, kind, day, caption, coverUrl, video, ledgerEntries, now }) {
  return buildQueueEntry({
    channel,
    kind,
    day,
    caption,
    imageUrls: [coverUrl],
    video: { ...video, creativeVariant: EXPLAINER_VARIANT },
    ledgerEntries,
    ...(now === undefined ? {} : { now }),
  });
}

/**
 * Whether a channel already has this slot: confirmed in its ledger, or waiting
 * in its queue. The recovery pass relies on this to stay idempotent.
 *
 * @returns {'published'|'queued'|null}
 */
export function slotStatus({ ledger, queue, kind, day }) {
  const queueId = `${kind}-${day}`;
  if (isConfirmedInLedger(ledger, queueId) || isPublishedForKindDay(ledger, { kind, day })) return 'published';
  if (parseQueue(queue).pending.some((entry) => entry.id === queueId)) return 'queued';
  return null;
}

const DEDUP_WINDOW_DAYS = 30;

/**
 * Source ids of `kind` used in the last 30 days on either channel, plus the
 * ones waiting in a queue (published but not yet confirmed): a content used on
 * one platform is used on both, since both get the same video. A Reel of the
 * same source counts too — the explainer replaces the Reel as well.
 *
 * @param {{ ledgers: object[], queues: object[], kind: string, now?: number }} input
 */
export function recentSourceIds({ ledgers, queues, kind, now = Date.now(), exceptDay = null }) {
  const cutoff = now - DEDUP_WINDOW_DAYS * 86400000;
  const used = new Set();
  for (const ledger of ledgers) {
    for (const entry of ledger?.posted ?? []) {
      const matches = entry?.kind === kind || (entry?.kind === 'reel' && entry?.sourceKind === kind);
      if (!matches) continue;
      // A partial slot is refilled on the missing platform: its own rows must not exclude its own picks.
      if (exceptDay && entry?.kind === kind && entry?.day === exceptDay) continue;
      const ts = Date.parse(entry?.ts ?? '');
      if (Number.isFinite(ts) && ts < cutoff) continue;
      const id = entry.kind === 'reel' ? entry.sourceId : entry.id;
      if (id) used.add(id);
    }
  }
  for (const queue of queues) {
    for (const pending of parseQueue(queue).pending) {
      const expires = Date.parse(pending?.expiresAt ?? '');
      if (Number.isFinite(expires) && expires <= now) continue;
      for (const row of pending.ledgerEntries ?? []) {
        if (exceptDay && row?.day === exceptDay) continue;
        if (row?.kind === kind && row?.id) used.add(row.id);
      }
    }
  }
  return used;
}

export { SITE_URL };
