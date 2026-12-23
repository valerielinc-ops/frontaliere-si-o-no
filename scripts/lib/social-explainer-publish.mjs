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
  EXPLAINER_TRACE_KEYS,
  OPTIONAL_EXPLAINER_TRACE_KEYS,
  buildQueueEntry,
  isConfirmedInLedger,
  isPublishedForKindDay,
  ledgerKey,
  parseLedger,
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

const text = (value) => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const clean = String(value).replace(/\s+/g, ' ').trim();
  return clean && clean.length <= 120 ? clean : null;
};

/**
 * One line on how the checks of a built video went: `ok · 14/14 bloccanti` plus
 * the advisory checks that did not pass. `null` when the kit gave no report.
 */
export function summarizeChecks(qa) {
  if (!qa || !Array.isArray(qa.checks) || qa.checks.length === 0) return null;
  const blocking = qa.checks.filter((c) => !c?.advisory);
  const passed = blocking.filter((c) => c?.ok).length;
  const advisoryFailed = qa.checks.filter((c) => c?.advisory && c?.ok === false).length;
  return `${qa.ok === false || passed < blocking.length ? 'non ok' : 'ok'} · ${passed}/${blocking.length} bloccanti${advisoryFailed ? ` · ${advisoryFailed} avvisi` : ''}`;
}

/** The kit's voice direction is {version, style}: «versione/stile». */
function directionText(value) {
  if (value && typeof value === 'object') return text([value.version, value.style].filter(Boolean).join('/'));
  return text(value);
}

/** The kit's own summary of the checks ({ ok, total, blockingFailed, advisoryFailed }) as one line. */
function summarizeChecksSummary(summary) {
  if (!summary || typeof summary !== 'object' || !Number.isFinite(summary.total)) return null;
  const failed = Array.isArray(summary.blockingFailed) ? summary.blockingFailed.length : 0;
  const advisory = Array.isArray(summary.advisoryFailed) ? summary.advisoryFailed.length : 0;
  return `${summary.ok === false || failed ? 'non ok' : 'ok'} · ${summary.total - failed - advisory}/${summary.total} superati${advisory ? ` · ${advisory} avvisi` : ''}`;
}

/**
 * What identifies HOW a video was made, read from what `buildExplainer` returned
 * (the kit fills what it knows; whatever is absent is `null`): kit version, voice
 * and its direction, the hook's motif and type, and the outcome of the checks.
 * Written to the queue, the ledger and the slot record to compare videos later.
 *
 * @param {{ video?: object, script?: object }} input
 * @returns {Record<string, string|null>}
 */
export function explainerTrace({ video = {}, script = null } = {}) {
  const voice = video?.voice;
  const theme = video?.theme ?? video?.qa?.theme;
  const trace = {
    kitVersion: text(video?.kitVersion ?? video?.kit?.version ?? video?.qa?.kitVersion),
    voiceId: text(video?.voiceId ?? (typeof voice === 'string' ? voice : voice?.id) ?? video?.qa?.voice),
    voiceDirection: directionText(video?.voiceDirection ?? voice?.direction ?? voice?.directionVersion ?? video?.qa?.voiceDirection),
    hookMotif: text(video?.hookMotif ?? video?.qa?.hookMotif ?? script?.scenes?.[0]?.show?.motif),
    hookType: text(video?.hookType ?? video?.qa?.hookType),
    theme: theme === 'attuale' || theme === 'collage' ? theme : null,
    qaOutcome: text(video?.qaOutcome ?? summarizeChecksSummary(video?.checksSummary) ?? summarizeChecks(video?.qa)),
    searchKeyword: text(script?.searchKeyword),
    searchKeywordSource: text(script?.searchKeywordSource),
    hookFamily: text(script?.hookFamily),
    aiDisclosureInVideo: typeof video?.aiDisclosureInVideo === 'boolean' ? video.aiDisclosureInVideo : null,
  };
  const voiceProvider = (typeof voice === 'object' ? text(voice?.provider) : null) ?? text(video?.qa?.provider);
  return Object.fromEntries([
    ...EXPLAINER_TRACE_KEYS.filter((key) => !OPTIONAL_EXPLAINER_TRACE_KEYS.includes(key) || trace[key]).map((key) => [key, trace[key] ?? null]),
    ...(voiceProvider ? [['voiceProvider', voiceProvider.toLowerCase()]] : []),
  ]);
}

/** Creative metadata copied into every ledger row, per channel. */
export function explainerLedgerFields(channel, trace = null) {
  const common = {
    creativeId: EXPLAINER_VARIANT,
    creativeBaseId: 'explainer',
    creativeVariant: EXPLAINER_VARIANT,
    creativeLabel: EXPLAINER_LABEL,
    ...Object.fromEntries(EXPLAINER_TRACE_KEYS.filter((key) => !OPTIONAL_EXPLAINER_TRACE_KEYS.includes(key) || trace?.[key]).map((key) => [key, trace?.[key] ?? null])),
  };
  if (channel === 'instagram') {
    return {
      ...common,
      creativeObjective: 'follow',
      primaryMetric: 'follows',
      engagementMechanic: 'profile-follow',
      // the Instagram cohorts already group on hookType: until the kit reports the real one, keep the legacy value
      hookType: trace?.hookType ?? 'question-or-myth',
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
export function buildExplainerLedgerEntries({ channel, kind, day, items, trace = null }) {
  return items.map((item) => ({
    id: item.id,
    kind,
    url: taggedUrl(channel, item.url, kind, item.id),
    day,
    ...(Number.isFinite(item.views) ? { views: item.views } : {}),
    ...explainerLedgerFields(channel, trace),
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
 * @param {{ channel: 'instagram'|'tiktok', script: object, lines?: string[], aiDisclosureInVideo?: boolean|null }} input
 */
export function buildExplainerCaption({ channel, script, lines = [], aiDisclosureInVideo = null }) {
  const hook = script.scenes?.[0]?.show?.title || script.scenes?.[0]?.say || '';
  const outro = script.scenes?.[script.scenes.length - 1]?.show?.question || '';
  const kind = script.kind;
  const bio = channel === 'instagram'
    ? '🔎 Per dettagli e fonti: link in bio.'
    : '👉 Link in bio: frontaliereticino.ch';
  const searchKeyword = text(script.searchKeyword);
  const hashtags = searchKeyword && Array.isArray(script.hashtags)
    ? tiktokHashtags(kind, script.hashtags).join(' ')
    : channel === 'instagram'
    ? CAROUSEL_HASHTAGS[kind] || CAROUSEL_HASHTAGS.article
    : tiktokHashtags(kind).join(' ');
  const limit = channel === 'instagram' ? INSTAGRAM_CAPTION_MAX_CHARS : TIKTOK_CAPTION_MAX_CHARS;
  const head = [searchKeyword || String(hook).trim(), '', sentence(script.summary)].filter((part, i) => i === 1 || part);
  const voiceNote = aiDisclosureInVideo === false ? [] : [SYNTHETIC_VOICE_NOTE];
  const footer = [outro && `💬 ${String(outro).trim()}`, bio, ...voiceNote, '', hashtags].filter((part) => part !== '' ? Boolean(part) : true);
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
export function buildExplainerQueueEntry({ channel, kind, day, caption, coverUrl, video, ledgerEntries, trace = null, story = false, now }) {
  const entry = buildQueueEntry({
    channel,
    kind,
    day,
    caption,
    imageUrls: [coverUrl],
    video: { ...video, creativeVariant: EXPLAINER_VARIANT, ...(trace ? { explainer: trace } : {}) },
    ledgerEntries,
    ...(now === undefined ? {} : { now }),
  });
  // `story: true` marks the video as also meant for a story (SOCIAL_STORY_MODE=live); a reader that does not know it ignores it
  const withStory = story ? { ...entry, story: true } : entry;
  // the story flow needs to know the AI disclosure is in the picture; null when the kit did not say
  return typeof trace?.aiDisclosureInVideo === 'boolean' ? { ...withStory, aiDisclosureInVideo: trace.aiDisclosureInVideo } : withStory;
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
  // An entry the publisher will never post must not hold the slot: the next run builds another one in its place.
  if (parseQueue(queue).pending.some((entry) => entry.id === queueId && !alreadyPosted(ledger, entry.ledgerEntries))) return 'queued';
  return null;
}

const DEDUP_WINDOW_DAYS = 30;

/** Whether the publisher would refuse these rows: it never posts twice a `<kind>:<id>` the ledger already holds. */
export function alreadyPosted(ledger, rows) {
  const posted = new Set(parseLedger(ledger).posted.map(ledgerKey));
  return (rows ?? []).some((row) => posted.has(ledgerKey(row)));
}

/**
 * Source ids of `kind` already posted on either channel (however long ago: the
 * publisher never posts them again), Reels of the last 30 days, plus the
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
      // Only a Reel ages out: it sits in the ledger under another key, so the publisher does not refuse the source.
      if (entry.kind === 'reel' && Number.isFinite(ts) && ts < cutoff) continue;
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
