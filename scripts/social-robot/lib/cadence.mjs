/**
 * cadence.mjs — how often the social robot may act, and its local journal.
 *
 * The journal is NOT a record of what was posted: that is the ledger on
 * origin/main (data/<channel>-posted.json), written only by confirm.mjs. The
 * journal lives in the robot's state folder on the Mac host and answers three
 * local questions that the ledger alone cannot answer in time:
 *   - which local presses are still pending in the shared daily cap;
 *   - which queue entries did it press and is the confirm commit still on its
 *     way (never press them twice);
 *   - which platforms are paused after a login wall or a challenge, or held
 *     after a press that showed no confirmation.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ledgerKey, SOCIAL_CHANNELS } from '../../lib/social-publish-queue.mjs';

/** Posts pressed per platform per calendar day (Europe/Zurich). */
export const MAX_POSTS_PER_DAY_PER_PLATFORM = 2;
/** Posts pressed per platform per robot run: two launchd windows → two a day at most. */
export const MAX_POSTS_PER_RUN_PER_PLATFORM = 1;
/** Pause between two UI actions, like a person reading the dialog. */
export const HUMAN_DELAY_MS = Object.freeze({ min: 1_200, max: 4_500 });
/** Per-character typing delay of the caption. */
export const TYPING_DELAY_MS = Object.freeze({ min: 25, max: 90 });
/** Pause between the Instagram and the TikTok session of one run. */
export const BETWEEN_PLATFORMS_MS = Object.freeze({ min: 90_000, max: 360_000 });
/** Random delay at the start of a scheduled run, so launchd's fixed minute never shows. */
export const START_JITTER_MAX_MS = 20 * 60_000;
/** A login wall, challenge, or account mismatch pauses the platform this long: the robot does not insist. */
export const PAUSE_AFTER_BLOCK_HOURS = 12;
/** Error classes that need the owner, not another attempt. */
export const BLOCKING_ERROR_CLASSES = Object.freeze(['login-required', 'challenge', 'account-mismatch']);
export const JOURNAL_LIMIT = 300;
/** The Instagram Story of a video is its own journal and ledger channel: a failed story never touches the post's outcome. */
export const STORY_CHANNEL = 'instagram-story';
/** Pause between the confirmed post and its story, like a person switching tab. */
export const BETWEEN_POST_AND_STORY_MS = Object.freeze({ min: 20_000, max: 75_000 });
/** A story whose post was confirmed is retried in the next windows for this long, then it expires. */
export const STORY_RECOVERY_WINDOW_HOURS = 24;
/** Non-pressed failures of one story before the robot stops trying. */
export const MAX_STORY_ATTEMPTS = 3;
/** Stories pressed per local day by the robot; inside the shared Instagram story cap of 6 in Firestore. */
export const MAX_STORIES_PER_DAY = 2;
export const ROBOT_TIME_ZONE = 'Europe/Zurich';

export function randomBetween(rng, { min, max }) {
  const r = typeof rng === 'function' ? rng() : Math.random();
  return Math.round(min + Math.max(0, Math.min(1, r)) * (max - min));
}

/** YYYY-MM-DD of `at` in the robot's time zone. */
export function localDay(at, timeZone = ROBOT_TIME_ZONE) {
  const d = new Date(at);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function emptyJournal() {
  return { schemaVersion: 1, attempts: [], pausedUntil: {} };
}

const JOURNAL_OUTCOMES = new Set(['published', 'dry-run', 'unconfirmed', 'error']);
const JOURNAL_CHANNELS = new Set([...SOCIAL_CHANNELS, STORY_CHANNEL]);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validJournalTimestamp(value) {
  if (typeof value !== 'string') return false;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value;
}

export function parseJournal(raw) {
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new Error('Malformed social robot journal JSON');
  }
  const pausedUntil = parsed?.pausedUntil;
  const validAttempt = (attempt) => isRecord(attempt)
    && JOURNAL_CHANNELS.has(attempt.channel)
    && typeof attempt.queueId === 'string' && Boolean(attempt.queueId.trim())
    && validJournalTimestamp(attempt.at)
    && JOURNAL_OUTCOMES.has(attempt.outcome)
    && (attempt.confirmDispatched === undefined || typeof attempt.confirmDispatched === 'boolean')
    && (attempt.confirmDispatchedAt === undefined || validJournalTimestamp(attempt.confirmDispatchedAt))
    && (attempt.resolvedAt === undefined || validJournalTimestamp(attempt.resolvedAt))
    && (attempt.ledgerEntries === undefined || (Array.isArray(attempt.ledgerEntries)
      && attempt.ledgerEntries.every((entry) => isRecord(entry)
        && typeof entry.id === 'string' && Boolean(entry.id.trim())
        && typeof entry.kind === 'string' && Boolean(entry.kind.trim()))));
  if (!isRecord(parsed) || (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1)
    || !Array.isArray(parsed.attempts) || !parsed.attempts.every(validAttempt)
    || (pausedUntil !== undefined && (!isRecord(pausedUntil)
      || !Object.values(pausedUntil).every(validJournalTimestamp)))) {
    throw new Error('Invalid social robot journal shape');
  }
  return {
    schemaVersion: 1,
    attempts: parsed.attempts,
    pausedUntil: pausedUntil ? { ...pausedUntil } : {},
  };
}

/** A journal stored as JSON in `dir`, written atomically. */
export function fileJournalStore(dir) {
  const file = path.join(dir, 'journal.json');
  return {
    file,
    load() {
      let raw;
      try {
        raw = readFileSync(file, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') return emptyJournal();
        throw new Error(`Cannot read social robot journal at ${file}`, { cause: error });
      }
      return parseJournal(raw);
    },
    save(journal) {
      mkdirSync(dir, { recursive: true });
      const trimmed = { ...journal, attempts: journal.attempts.slice(-JOURNAL_LIMIT) };
      parseJournal(trimmed);
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(trimmed, null, 2)}\n`, 'utf8');
      renameSync(tmp, file);
    },
  };
}

/** Outcomes after which the button was pressed: they count and they block the id. */
const PRESSED = new Set(['published', 'unconfirmed']);

/**
 * Confirmed posts in the remote ledger plus local presses missing from it on
 * the local day of `now`. Carousel rows collapse to one native media ID,
 * TikTok publish-operation ID, or queue ID, and a local press already present
 * in the ledger is counted once. A press whose time cannot be read counts as
 * today's (fail closed).
 */
export function pressedToday(journal, channel, now, timeZone = ROBOT_TIME_ZONE, ledger = null) {
  const today = localDay(now, timeZone);
  const sameDay = (at) => (Number.isFinite(new Date(at ?? '').getTime()) ? localDay(at, timeZone) === today : true);
  const ledgerPostIds = new Set();
  const ledgerQueueIds = new Set();
  const postedRows = Array.isArray(ledger) ? ledger : Array.isArray(ledger?.posted) ? ledger.posted : [];
  for (const [index, row] of postedRows.entries()) {
    if (!isRecord(row)) continue;
    const at = row.ts || row.postedAt || row.confirmedAt;
    const timestamp = new Date(at ?? '').getTime();
    const queueId = typeof row.queueId === 'string' ? row.queueId.trim() : '';
    const platformPostId = channel === 'instagram'
      ? row.instagramMediaId || row.mediaId
      : row.tiktokPostId || row.videoId || row.mediaId || row.tiktokPublishId;
    const nativeId = typeof platformPostId === 'string' ? platformPostId.trim() : '';
    if (Number.isFinite(timestamp) && localDay(timestamp, timeZone) !== today) continue;
    ledgerPostIds.add(queueId || nativeId || `unidentified:${index}`);
    if (queueId) ledgerQueueIds.add(queueId);
  }

  const journalQueueIds = new Set(journal.attempts
    .filter((attempt) => attempt.channel === channel && PRESSED.has(attempt.outcome) && sameDay(attempt.at))
    .map((attempt) => attempt.queueId));
  for (const queueId of journalQueueIds) {
    if (!ledgerQueueIds.has(queueId)) ledgerPostIds.add(`journal:${queueId}`);
  }
  return ledgerPostIds.size;
}

/**
 * Queue ids this machine must not press on `channel`: every id it already
 * pressed, plus — when `skipDryRun` — every id it already took to the button
 * in a dry run (an unattended dry run proves nothing new the second time and
 * only adds automation signals on the accounts).
 */
export function blockedQueueIds(journal, channel, { skipDryRun = false } = {}) {
  return new Set(journal.attempts
    .filter((a) => a.channel === channel && (PRESSED.has(a.outcome) || (skipDryRun && a.outcome === 'dry-run')))
    .map((a) => a.queueId));
}

/**
 * Ledger keys of the posts this machine pressed on `channel` that the ledger
 * on origin/main does not hold yet (confirm still on its way, dropped, or the
 * press was never confirmed). The posters dedup only against the ledger, so
 * the next day's queue entry may carry the same articles under a new id: the
 * robot must not press those either.
 *
 * @param {(queueId: string) => boolean} isConfirmed  queue id already in the ledger
 */
export function unsettledLedgerKeys(journal, channel, isConfirmed = () => false) {
  const keys = new Set();
  for (const a of journal.attempts) {
    // `resolvedAt`: a human checked the press and found the post NOT online.
    if (a.channel !== channel || !PRESSED.has(a.outcome) || a.resolvedAt || isConfirmed(a.queueId)) continue;
    for (const e of a.ledgerEntries || []) keys.add(ledgerKey(e));
  }
  return keys;
}

/**
 * Presses on `channel` that showed no confirmation and that no human has
 * settled yet. While one exists the robot stops on that platform: if the
 * confirmation detection is wrong, every new press would be a duplicate. A
 * human settles it by registering the post (the ledger then holds its queue
 * id), by adding `resolvedAt` to the journal line, or by deleting the line.
 */
export function openUnconfirmed(journal, channel, isConfirmed = () => false) {
  return journal.attempts.filter((a) => a.channel === channel && a.outcome === 'unconfirmed' && !a.resolvedAt && !isConfirmed(a.queueId));
}

export function pausedUntil(journal, channel, now) {
  const until = Date.parse(journal.pausedUntil?.[channel] ?? '');
  return Number.isFinite(until) && until > new Date(now).getTime() ? new Date(until).toISOString() : null;
}

export function pauseChannel(journal, channel, now, hours = PAUSE_AFTER_BLOCK_HOURS) {
  journal.pausedUntil = { ...journal.pausedUntil, [channel]: new Date(new Date(now).getTime() + hours * 3600_000).toISOString() };
}

/**
 * A dispatched confirm that has not reached the ledger after this long is sent
 * again: GitHub keeps one pending run per concurrency group, so a confirm
 * queued behind the poster can be dropped, and a confirm run can fail.
 */
export const CONFIRM_REDISPATCH_AFTER_HOURS = 2;
/** Older published presses are left to the human the confirm workflow's issue alerted. */
export const CONFIRM_REDISPATCH_MAX_DAYS = 7;

/**
 * Published posts whose confirmation has not reached the ledger: never
 * dispatched successfully, or dispatched more than
 * CONFIRM_REDISPATCH_AFTER_HOURS ago and still missing from the ledger.
 *
 * @param {{ now?: number, isConfirmed?: (channel: string, queueId: string) => boolean }} [opts]
 */
export function pendingConfirmations(journal, { now = Date.now(), isConfirmed = () => false } = {}) {
  const nowMs = new Date(now).getTime();
  return journal.attempts.filter((a) => {
    if (a.outcome !== 'published' || isConfirmed(a.channel, a.queueId)) return false;
    if (a.confirmDispatched !== true) return true;
    const pressedAt = Date.parse(a.at ?? '');
    if (!Number.isFinite(pressedAt) || nowMs - pressedAt > CONFIRM_REDISPATCH_MAX_DAYS * 24 * 3600_000) return false;
    const sentAt = Date.parse(a.confirmDispatchedAt ?? a.at ?? '');
    return Number.isFinite(sentAt) && nowMs - sentAt >= CONFIRM_REDISPATCH_AFTER_HOURS * 3600_000;
  });
}

/**
 * The stories still owed: confirmed posts whose journal line carries a
 * `storyPlan` (the verified video of the entry, kept because the queue entry
 * leaves the queue when the post is confirmed) and that have no story line that
 * pressed (`published`/`unconfirmed`) or ended (`final`). A plan older than
 * STORY_RECOVERY_WINDOW_HOURS, or with MAX_STORY_ATTEMPTS failures, is
 * `expired`: the robot writes one `final` line and never looks at it again.
 *
 * @param {{ now?: number, isConfirmed?: (queueId: string) => boolean }} [opts]
 * @returns {{ due: object[], expired: object[] }}
 */
export function pendingStoryPlans(journal, { now = Date.now(), isConfirmed = () => false } = {}) {
  const nowMs = new Date(now).getTime();
  const due = [];
  const expired = [];
  const seen = new Set();
  for (const post of journal.attempts) {
    if (post.channel !== 'instagram' || post.outcome !== 'published' || !post.storyPlan || seen.has(post.queueId)) continue;
    seen.add(post.queueId);
    const rows = journal.attempts.filter((a) => a.channel === STORY_CHANNEL && a.queueId === post.queueId);
    if (rows.some((a) => a.outcome === 'published' || a.outcome === 'unconfirmed' || a.final === true)) continue;
    if (isConfirmed(post.queueId)) continue;
    const postedAt = Date.parse(post.at ?? '');
    const age = nowMs - postedAt;
    const failures = rows.filter((a) => a.outcome === 'error').length;
    if (!Number.isFinite(postedAt) || age > STORY_RECOVERY_WINDOW_HOURS * 3600_000 || failures >= MAX_STORY_ATTEMPTS) {
      expired.push(post);
    } else {
      due.push(post);
    }
  }
  return { due, expired };
}
