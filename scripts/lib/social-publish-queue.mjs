/**
 * social-publish-queue.mjs — the ONE queue of ready Instagram/TikTok posts.
 *
 * The daily posters (scripts/post-to-instagram.mjs, scripts/post-to-tiktok.mjs)
 * pick the carousel, render its slides, upload them to the CDN and, for a
 * queued TikTok post, attach a video made from those slides; then either call
 * the platform API or — when the Playwright robot is the transport — put the
 * finished post here. The robot (scripts/social-robot/) reads this queue
 * from origin/main, publishes from the owner's browser profile on the agents'
 * Mac host, and only after it has SEEN the platform's confirmation does
 * scripts/social-robot/confirm.mjs (run by social-robot-confirm.yml) move the
 * entry into the same ledger the API path writes (data/<channel>-posted.json).
 * So there is one picker, one queue and one ledger; the robot never decides
 * what to post and never writes the ledger itself.
 *
 * Dependency-free on purpose (node builtins only): the robot runs from a
 * snapshot of scripts/ on the Mac host, without build-plugins/ or data/.
 *
 * The switch between the API pipeline and the robot is the Remote Config
 * parameter SOCIAL_ROBOT_PUBLISHING_MODE (mapped in scripts/load-rc-env.mjs).
 * It defaults to dry independently of SOCIAL_ROBOT_MODE:
 *   off   the API pipeline only, as before the robot existed
 *   dry   default (absent, empty or unknown value): the posters still use the
 *         API when it has credentials, and otherwise queue only when that
 *         channel's browser route is approved; the robot never presses it
 *   live  the posters normally queue for the robot; a channel can instead
 *         fail closed to its official API when browser delivery is not approved
 * Each poster requires its explicit owner browser-publishing flag before
 * queueing (Instagram also retains the legacy Meta route-approval flag).
 * Other channel policy is applied by the delivery policy.
 * Every value is shorter than six characters on purpose: the loader masks any
 * longer RC value in CI logs (isTrivialSecret), and a masked "publish" would
 * turn every log line containing that word into `***`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { instagramEngagementMechanic } from './instagram-engagement.mjs';
import { TIKTOK_VIDEO_HEIGHT, TIKTOK_VIDEO_WIDTH } from './social-carousel-video.mjs';

export const SOCIAL_CHANNELS = Object.freeze(['instagram', 'tiktok']);
export const SOCIAL_ROBOT_MODES = Object.freeze(['off', 'dry', 'live']);
export const DEFAULT_SOCIAL_ROBOT_MODE = 'dry';
export const SOCIAL_ROBOT_MODE_ENV = 'SOCIAL_ROBOT_MODE';
export const SOCIAL_ROBOT_PUBLISHING_MODE_ENV = 'SOCIAL_ROBOT_PUBLISHING_MODE';
export const QUEUE_SCHEMA_VERSION = 1;

/** Social assets the robot downloads come only from the site's own CDN. */
export const SOCIAL_IMAGE_ORIGIN = 'https://cdn.frontaliereticino.ch';

/**
 * How long a queued post stays worth publishing. A daily "most read of
 * yesterday" carousel is stale after a day and a half; the weekly border
 * ranking after a week. The posters replace an entry of the same kind every
 * run, so in normal operation an entry is younger than a day anyway: the TTL
 * only matters when the poster stops and the robot keeps running.
 */
export const QUEUE_TTL_HOURS = Object.freeze({ article: 36, job: 36, border: 7 * 24, reel: 48 });

/** Marker the confirm step writes on every ledger entry it adds. */
export const ROBOT_LEDGER_VIA = 'playwright-robot';

// Reel queues created before the CTA-mechanic field was introduced can still
// be confirmed later. Keep the migration local and free of external
// dependencies because this module is part of the Mac robot snapshot. Never
// infer this field for a carousel: comments/shares/saves alone do not identify
// its CTA.
const REEL_PRIMARY_METRIC_BY_CREATIVE = new Map([
  ['reel-question', 'comments'],
  ['reel-number', 'shares'],
  ['reel-follow', 'follows'],
  ['reel-save', 'saves'],
]);

function enrichLegacyReelLedgerEntry(entry) {
  if (!entry || typeof entry !== 'object' || entry.kind !== 'reel') return entry;
  if (String(entry.engagementMechanic ?? entry.engagement_mechanic ?? '').trim()) return entry;
  const creativeId = String(
    entry.creativeId ?? entry.creative_id ?? entry.creativeVariant ?? entry.creative_variant ?? '',
  ).trim();
  const primaryMetric = REEL_PRIMARY_METRIC_BY_CREATIVE.get(creativeId);
  const engagementMechanic = instagramEngagementMechanic(primaryMetric);
  return engagementMechanic === 'unknown' ? entry : { ...entry, engagementMechanic };
}

/**
 * @param {Record<string, string|undefined>} [env]
 * @returns {'off'|'dry'|'live'}
 */
export function resolveSocialRobotMode(env = process.env) {
  const raw = String(env?.[SOCIAL_ROBOT_MODE_ENV] ?? '').trim().toLowerCase();
  return SOCIAL_ROBOT_MODES.includes(raw) ? /** @type {any} */ (raw) : DEFAULT_SOCIAL_ROBOT_MODE;
}

/**
 * Publishing has its own switch so scheduled posts cannot enable Instagram
 * Community actions tied to SOCIAL_ROBOT_MODE. Missing or invalid scoped
 * settings fail closed to dry.
 * @param {Record<string, string|undefined>} [env]
 * @returns {'off'|'dry'|'live'}
 */
export function resolveSocialPublishingMode(env = process.env) {
  const raw = String(env?.[SOCIAL_ROBOT_PUBLISHING_MODE_ENV] ?? '').trim().toLowerCase();
  return SOCIAL_ROBOT_MODES.includes(raw) ? /** @type {any} */ (raw) : DEFAULT_SOCIAL_ROBOT_MODE;
}

/**
 * What a poster does with a finished carousel.
 *   api      call the platform API when credentials exist and that mode allows it
 *   enqueue  put the post in the robot's queue when the API did not publish it
 *   render   whether rendering + uploading the slides is worth doing at all
 *
 * @param {{ mode: string, apiReady: boolean, apiOnly?: boolean, browserDeliveryAllowed?: boolean }} opts
 */
export function socialPublishRoute({ mode, apiReady, apiOnly = false, browserDeliveryAllowed = false }) {
  const ready = Boolean(apiReady);
  if (apiOnly) return { api: ready, enqueue: false, render: ready };
  if (mode === 'off') return { api: ready, enqueue: false, render: ready };
  if (mode === 'live' && browserDeliveryAllowed) return { api: false, enqueue: true, render: true };
  if (mode === 'live') return { api: ready, enqueue: false, render: ready };
  return { api: ready, enqueue: Boolean(browserDeliveryAllowed), render: ready || Boolean(browserDeliveryAllowed) };
}

/** @typedef {{ ok: true, mediaId: string, postId?: never, publishId?: never, uncertain?: false } | { ok: true, postId: string, mediaId?: never, publishId?: string, uncertain?: false } | { ok: true, publishId: string, mediaId?: never, postId?: never, uncertain?: false }} AcceptedSocialPublishResult */
/** @typedef {AcceptedSocialPublishResult | { ok: false, reason?: string, uncertain?: boolean }} SocialPublishResult */

/**
 * The last step of a poster, shared by both channels and every carousel kind:
 * API first when the route allows it, the queue when the API did not publish.
 *
 * `dequeue` is mandatory and runs after every successful API publish: it must
 * drop the pending queue entry of the same channel and kind (dequeuePosts), or
 * a post queued by an earlier token-less run stays there for the robot to
 * press after the API already covered the slot.
 *
 * @param {{ route: { api: boolean, enqueue: boolean }, label: string,
 *   publish: () => Promise<SocialPublishResult>,
 *   recordPublished: (res: AcceptedSocialPublishResult) => void|Promise<void>, enqueue: () => void,
 *   dequeue: () => void, log?: Pick<Console, 'log'|'error'> }} opts
 * @returns {Promise<'api'|'api-uncertain'|'queued'|'api-failed'|'skipped'>}
 */
export async function deliverSocialPost({ route, label, publish, recordPublished, enqueue, dequeue, log = console }) {
  if (typeof dequeue !== 'function') {
    throw new TypeError(`${label}: deliverSocialPost needs a dequeue step for the API path`);
  }
  if (route.api) {
    const res = await publish();
    if (res?.ok) {
      await recordPublished(res);
      dequeue();
      return 'api';
    }
    log.error(`⚠️  ${label} publish failed: ${res?.reason || 'unknown reason'}`);
    if (res?.uncertain === true) {
      log.error(`✋ ${label}: delivery outcome is uncertain; do not enqueue a second transport automatically`);
      return 'api-uncertain';
    }
  }
  if (route.enqueue) {
    enqueue();
    log.log(`🗂️  ${label}: queued for the Playwright robot (scripts/social-robot/)`);
    return 'queued';
  }
  return route.api ? 'api-failed' : 'skipped';
}

export function queuePathFor(root, channel) {
  assertChannel(channel);
  return path.join(root, 'data', `${channel}-queue.json`);
}

export function ledgerPathFor(root, channel) {
  assertChannel(channel);
  return path.join(root, 'data', `${channel}-posted.json`);
}

function assertChannel(channel) {
  if (!SOCIAL_CHANNELS.includes(channel)) throw new Error(`unknown social channel: ${channel}`);
}

export function emptyQueue() {
  return { schemaVersion: QUEUE_SCHEMA_VERSION, pending: [] };
}

/** Parse queue JSON text. Invalid data throws so queued posts cannot be lost on the next write. */
export function parseQueue(raw) {
  if (raw === null || raw === undefined) return emptyQueue();
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new Error('Malformed social publish queue JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || (parsed.schemaVersion !== undefined && parsed.schemaVersion !== QUEUE_SCHEMA_VERSION)
    || !Array.isArray(parsed.pending)
    || parsed.pending.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.id !== 'string' || !entry.id.trim())) {
    throw new Error('Invalid social publish queue shape');
  }
  return { schemaVersion: QUEUE_SCHEMA_VERSION, pending: parsed.pending };
}

/**
 * Parse ledger JSON text (data/<channel>-posted.json). Invalid data throws:
 * a false-empty ledger would erase deduplication state and can repost content.
 */
export function parseLedger(raw) {
  if (raw === null || raw === undefined) return { schemaVersion: 1, posted: [] };
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new Error('Malformed social posted ledger JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1)
    || !Array.isArray(parsed.posted)
    || parsed.posted.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.id !== 'string' || !entry.id.trim())) {
    throw new Error('Invalid social posted ledger shape');
  }
  return { schemaVersion: 1, posted: parsed.posted };
}

export function loadQueue(filePath) {
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyQueue();
    throw new Error(`Cannot read social publish queue at ${filePath}`, { cause: error });
  }
  return parseQueue(raw);
}

export function saveQueue(filePath, queue) {
  const out = { schemaVersion: QUEUE_SCHEMA_VERSION, pending: queue.pending };
  writeFileSync(filePath, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
}

function toIso(now) {
  return new Date(now instanceof Date ? now.getTime() : now ?? Date.now()).toISOString();
}

/**
 * The queue entry for one finished social post. `id` is `<kind>-<day>`, the
 * same key the assets were uploaded under, so a re-run of the same day
 * replaces the entry instead of adding a twin. A Reel still carries one cover
 * image because the queue's asset-origin guard requires an image URL; the
 * verified `video` is what the Instagram Reel flow uploads.
 *
 * @param {{ channel: string, kind: string, day: string, caption: string,
 *   imageUrls: string[], video?: object, ledgerEntries: object[], now?: number|Date }} opts
 */
export function buildQueueEntry({ channel, kind, day, caption, imageUrls, video, ledgerEntries, now = Date.now() }) {
  assertChannel(channel);
  const ttlHours = QUEUE_TTL_HOURS[kind];
  if (!ttlHours) throw new Error(`unknown carousel kind: ${kind}`);
  if (!Array.isArray(imageUrls) || imageUrls.length === 0) throw new Error('a queued post needs at least one image');
  for (const url of imageUrls) {
    if (!isAllowedImageUrl(url)) throw new Error(`image outside ${SOCIAL_IMAGE_ORIGIN}: ${url}`);
  }
  if (!String(caption || '').trim()) throw new Error('a queued post needs a caption');
  const videoMetadata = video === undefined ? null : validateVideoMetadata(video);
  const createdMs = new Date(toIso(now)).getTime();
  return {
    id: `${kind}-${day}`,
    channel,
    kind,
    day,
    caption,
    imageUrls: [...imageUrls],
    ...(videoMetadata ? { video: videoMetadata } : {}),
    ledgerEntries: (ledgerEntries || []).map((e) => ({ ...e })),
    createdAt: new Date(createdMs).toISOString(),
    expiresAt: new Date(createdMs + ttlHours * 3600_000).toISOString(),
  };
}

export function isAllowedImageUrl(url) {
  try {
    const u = new URL(String(url));
    return `${u.protocol}//${u.host}` === SOCIAL_IMAGE_ORIGIN && u.pathname.startsWith('/images/social/');
  } catch {
    return false;
  }
}

export function isAllowedVideoUrl(url) {
  try {
    const u = new URL(String(url));
    return `${u.protocol}//${u.host}` === SOCIAL_IMAGE_ORIGIN
      && u.pathname.startsWith('/images/social/')
      && u.pathname.toLowerCase().endsWith('.mp4');
  } catch {
    return false;
  }
}

function validateVideoMetadata(video) {
  if (!video || typeof video !== 'object') throw new Error('queued video metadata must be an object');
  if (!isAllowedVideoUrl(video.url)) throw new Error(`video outside ${SOCIAL_IMAGE_ORIGIN}: ${video.url}`);
  if (!Number.isSafeInteger(video.bytes) || video.bytes <= 0) throw new Error('queued video bytes must be a positive integer');
  if (!/^[a-f0-9]{64}$/.test(String(video.sha256))) throw new Error('queued video sha256 must be a lowercase SHA-256 digest');
  if (!Number.isSafeInteger(video.durationMs) || video.durationMs <= 0) throw new Error('queued video durationMs must be a positive integer');
  if (video.width !== TIKTOK_VIDEO_WIDTH || video.height !== TIKTOK_VIDEO_HEIGHT) {
    throw new Error(`queued video must be ${TIKTOK_VIDEO_WIDTH}x${TIKTOK_VIDEO_HEIGHT}`);
  }
  const creativeVariant = String(video.creativeVariant || '').trim();
  if (creativeVariant && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(creativeVariant)) {
    throw new Error('queued video creativeVariant must be a short lowercase id');
  }
  const explainer = sanitizeExplainerTrace(video.explainer);
  return {
    url: String(video.url),
    bytes: video.bytes,
    sha256: String(video.sha256),
    durationMs: video.durationMs,
    width: video.width,
    height: video.height,
    ...(creativeVariant ? { creativeVariant } : {}),
    ...(explainer ? { explainer } : {}),
  };
}

/** The keys an explainer video carries for later comparison: always these, each a short string or null. */
export const OPTIONAL_EXPLAINER_TRACE_KEYS = Object.freeze(['searchKeyword', 'searchKeywordSource', 'hookFamily', 'theme']);
export const EXPLAINER_TRACE_KEYS = Object.freeze(['kitVersion', 'voiceId', 'voiceDirection', 'hookMotif', 'hookType', 'qaOutcome', 'aiDisclosureInVideo', ...OPTIONAL_EXPLAINER_TRACE_KEYS]);

/**
 * Traceability of an explainer video (kit version, voice and its direction, hook motif and type, a short outcome of
 * the checks, and whether the AI disclosure is in the picture: the only boolean). Nothing else is copied; a missing or
 * odd value is `null`, never a guess. Readers that do not know the object ignore it.
 *
 * @returns {Record<string, string|boolean|null>|null} null when `trace` is not an object
 */
export function sanitizeExplainerTrace(trace) {
  if (!trace || typeof trace !== 'object' || Array.isArray(trace)) return null;
  const clean = (value) => {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const text = String(value).replace(/\s+/g, ' ').trim();
    return text && text.length <= 120 ? text : null;
  };
  const fields = Object.fromEntries(EXPLAINER_TRACE_KEYS.map((key) => [key, clean(trace[key])]));
  fields.aiDisclosureInVideo = typeof trace.aiDisclosureInVideo === 'boolean' ? trace.aiDisclosureInVideo : null;
  if (fields.theme !== 'attuale' && fields.theme !== 'collage') fields.theme = null;
  for (const key of OPTIONAL_EXPLAINER_TRACE_KEYS) {
    if (!fields[key]) delete fields[key];
  }
  return fields;
}

export function isExpired(entry, now = Date.now()) {
  const exp = Date.parse(entry?.expiresAt ?? '');
  return !Number.isFinite(exp) || exp <= new Date(toIso(now)).getTime();
}

/**
 * Add `entry`, replacing any pending entry of the same kind (a newer daily
 * ranking supersedes yesterday's unpublished one) and dropping expired ones.
 */
export function upsertPending(queue, entry, now = Date.now()) {
  const kept = parseQueue(queue).pending.filter((e) => e.kind !== entry.kind && !isExpired(e, now));
  return { schemaVersion: QUEUE_SCHEMA_VERSION, pending: [...kept, entry] };
}

/** Read the queue file, upsert, write it back. */
export function enqueuePost(filePath, entry, now = Date.now()) {
  const next = upsertPending(loadQueue(filePath), entry, now);
  saveQueue(filePath, next);
  return next;
}

/**
 * Drop every pending entry of `channel` and `kind` — what a successful API
 * publish of that kind supersedes, whatever day it was queued for.
 */
export function dropPending(queue, { channel, kind }) {
  return {
    schemaVersion: QUEUE_SCHEMA_VERSION,
    pending: parseQueue(queue).pending.filter((e) => !(e.channel === channel && e.kind === kind)),
  };
}

/**
 * Read the queue file and drop either one exact queue id or every pending
 * entry of a channel/kind. The exact-id form lets a poster clean up a stale
 * rerun without deleting a newer pending item of the same kind.
 */
export function dequeuePosts(filePath, { channel, kind, queueId = null }) {
  assertChannel(channel);
  const current = loadQueue(filePath);
  const next = queueId
    ? {
      schemaVersion: QUEUE_SCHEMA_VERSION,
      pending: parseQueue(current).pending.filter((e) => !(e.channel === channel && e.id === queueId)),
    }
    : dropPending(current, { channel, kind });
  if (next.pending.length !== current.pending.length) saveQueue(filePath, next);
  return next;
}

/** The dedup key of a ledger entry: `<kind>:<id>`, what the posters skip for 30 days. */
export function ledgerKey(e) {
  return `${e?.kind ?? ''}:${e?.id ?? ''}`;
}

/** Whether the ledger already holds the robot's confirmation for `queueId`. */
export function isConfirmedInLedger(ledger, queueId) {
  return parseLedger(ledger).posted.some((e) => e?.queueId === queueId);
}

/**
 * Whether a content kind already has a published ledger row for the report
 * day. A carousel contributes one row per card, so any matching row is enough
 * to guard the post-level cadence for both API and robot transports.
 */
export function isPublishedForKindDay(ledger, { kind, day } = {}) {
  const wantedKind = String(kind ?? '').trim();
  const wantedDay = String(day ?? '').trim();
  if (!wantedKind || !wantedDay) return false;
  return parseLedger(ledger).posted.some((entry) => (
    String(entry?.kind ?? '').trim() === wantedKind
    && String(entry?.day ?? '').trim() === wantedDay
  ));
}

/**
 * The next post the robot may attempt on `channel`, or null.
 *
 * Skips: entries of another channel, expired entries, entries the ledger
 * already confirms, entries the local journal says were published (waiting
 * for the confirm commit to land) or left unconfirmed (a human must look),
 * entries carrying any ledger key (`<kind>:<id>`) already present in the
 * ledger or belonging to such a press — the next day's entry may repeat the
 * same articles under a new id — and entries whose images are not on the
 * site's CDN. Oldest first.
 *
 * @param {{ pending: object[] }} queue
 * @param {{ channel: string, now?: number|Date,
 *   ledger?: string|null|{ schemaVersion?: number, posted: object[] },
 *   blockedIds?: Set<string>, blockedLedgerKeys?: Set<string> }} opts
 */
export function selectNextPending(queue, { channel, now = Date.now(), ledger = null, blockedIds = new Set(), blockedLedgerKeys = new Set() }) {
  const ledgerKeys = new Set(parseLedger(ledger).posted.map(ledgerKey));
  const candidates = parseQueue(queue).pending
    .filter((e) => e.channel === channel)
    .filter((e) => !isExpired(e, now))
    .filter((e) => !(ledger && isConfirmedInLedger(ledger, e.id)))
    .filter((e) => !blockedIds.has(e.id))
    .filter((e) => !(e.ledgerEntries || []).some((l) => ledgerKeys.has(ledgerKey(l))))
    .filter((e) => !(e.ledgerEntries || []).some((l) => blockedLedgerKeys.has(ledgerKey(l))))
    .filter((e) => Array.isArray(e.imageUrls) && e.imageUrls.length > 0 && e.imageUrls.every(isAllowedImageUrl))
    .filter((e) => String(e.caption || '').trim());
  candidates.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return candidates[0] || null;
}

/**
 * Move a confirmed post from the queue into the ledger.
 *
 * Returns the queue without the entry and the ledger entries to append. The
 * ledger entries sent along with the confirmation, when there are any, are
 * authoritative: they are what the robot actually published, while the queue
 * entry under the same id may be a same-day re-run's replacement with other
 * items. The queue entry's own entries are used only when the confirmation
 * carries none. A second confirmation of the same id adds nothing.
 *
 * @param {{ queue: object, ledger: object, queueId: string, confirmedAt: string,
 *   evidence?: string, fallbackLedgerEntries?: object[] }} opts
 */
export function confirmQueueEntry({ queue, ledger, queueId, confirmedAt, evidence = '', fallbackLedgerEntries = [] }) {
  const q = parseQueue(queue);
  const entry = q.pending.find((e) => e.id === queueId) || null;
  const remaining = { schemaVersion: QUEUE_SCHEMA_VERSION, pending: q.pending.filter((e) => e.id !== queueId) };
  if (isConfirmedInLedger(ledger, queueId)) {
    return { queue: remaining, ledgerEntries: [], alreadyConfirmed: true, source: 'ledger' };
  }
  const sent = Array.isArray(fallbackLedgerEntries) && fallbackLedgerEntries.length > 0;
  const base = sent ? fallbackLedgerEntries : entry?.ledgerEntries;
  if (!Array.isArray(base) || base.length === 0) {
    throw new Error(`no ledger entries for ${queueId}: not in the queue and none sent with the confirmation`);
  }
  const ts = new Date(confirmedAt).toISOString();
  const storyImageUrl = entry?.channel === 'instagram' && Array.isArray(entry.imageUrls)
    ? String(entry.imageUrls[0] || '').trim()
    : '';
  const ledgerEntries = base.map((e) => ({
    ...enrichLegacyReelLedgerEntry(e),
    ts,
    queueId,
    via: ROBOT_LEDGER_VIA,
    ...(storyImageUrl ? { instagramStoryImageUrl: storyImageUrl } : {}),
    ...(evidence ? { robotEvidence: String(evidence).slice(0, 200) } : {}),
  }));
  return { queue: remaining, ledgerEntries, alreadyConfirmed: false, source: sent ? 'confirmation' : 'queue' };
}
