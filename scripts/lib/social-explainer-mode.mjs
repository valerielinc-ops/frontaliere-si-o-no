/**
 * social-explainer-mode.mjs — the ONE switch of the explainer-video pipeline.
 *
 * Remote Config parameter `SOCIAL_EXPLAINER_MODE` (mapped in
 * scripts/load-rc-env.mjs, default `off` when absent, empty or unknown):
 *
 *   off   nothing changes: the slide carousels and Reels run as before and the
 *         explainer workflow exits without building anything.
 *   dry   the explainer workflow builds the video on its schedule but only as
 *         an artifact (no R2 upload, no queue entry, no commit); the slide
 *         posters keep publishing.
 *   live  the explainer workflow builds the video once per content and queues
 *         it on Instagram AND TikTok; on their SCHEDULES the three legacy
 *         workflows (instagram-daily-broadcast, tiktok-daily-broadcast,
 *         instagram-reel-experiment) exit without queueing anything. Manual
 *         dispatches of the legacy workflows are not affected.
 *
 * The three values are shorter than six characters: the Remote Config loader
 * never masks them in CI logs (see isTrivialSecret in scripts/load-rc-env.mjs).
 * Rollback = set the parameter back to `off` (or `dry`): one change, no deploy.
 */
import { appendFileSync } from 'node:fs';

import { isInvokedDirectly } from './is-invoked-directly.mjs';

export const SOCIAL_EXPLAINER_MODES = Object.freeze(['off', 'dry', 'live']);
export const DEFAULT_SOCIAL_EXPLAINER_MODE = 'off';
export const SOCIAL_EXPLAINER_MODE_ENV = 'SOCIAL_EXPLAINER_MODE';
/** Written to GITHUB_ENV by the legacy workflows' gate step. */
export const SOCIAL_EXPLAINER_REPLACES_LEGACY_ENV = 'SOCIAL_EXPLAINER_REPLACES_LEGACY';

/**
 * @param {Record<string, string|undefined>} [env]
 * @returns {'off'|'dry'|'live'}
 */
export function resolveSocialExplainerMode(env = process.env) {
  const raw = String(env?.[SOCIAL_EXPLAINER_MODE_ENV] ?? '').trim().toLowerCase();
  return SOCIAL_EXPLAINER_MODES.includes(raw) ? /** @type {any} */ (raw) : DEFAULT_SOCIAL_EXPLAINER_MODE;
}

/**
 * SOCIAL_STORY_MODE (Remote Config, off | dry | live, default off): every explainer video also goes out as a story
 * (60 s at most). The queue entry and the slot record of the video carry `story: true`. The story itself is posted by
 * the browser robot (`scripts/social-robot/lib/instagram-story.mjs`, Meta Business Suite), which reads the SAME switch
 * on its own (it cannot import from here: the launchd snapshot carries only the robot folder).
 *
 *   off   nothing changes: no `story` field anywhere, the robot does nothing for stories.
 *   dry   the slot record says `story: true` and the video must fit in a story (duration check); the queue entry
 *         stays as it is, so nothing can reach a story: the robot only rehearses kit videos up to Share and discards.
 *   live  as dry, and the queue entry carries `story: true` too: only such an entry is pressed as a story.
 */
export const SOCIAL_STORY_MODES = Object.freeze(['off', 'dry', 'live']);
export const DEFAULT_SOCIAL_STORY_MODE = 'off';
export const SOCIAL_STORY_MODE_ENV = 'SOCIAL_STORY_MODE';

/** @returns {'off'|'dry'|'live'} */
export function resolveSocialStoryMode(env = process.env) {
  const raw = String(env?.[SOCIAL_STORY_MODE_ENV] ?? '').trim().toLowerCase();
  return SOCIAL_STORY_MODES.includes(raw) ? /** @type {any} */ (raw) : DEFAULT_SOCIAL_STORY_MODE;
}

/**
 * Whether a legacy slide workflow must stand down. Only scheduled runs defer:
 * a manual dispatch stays a deliberate owner action and is never silenced.
 *
 * @param {{ env?: Record<string, string|undefined>, eventName?: string }} [opts]
 */
export function explainerReplacesLegacy({ env = process.env, eventName = env?.GITHUB_EVENT_NAME } = {}) {
  return resolveSocialExplainerMode(env) === 'live' && String(eventName ?? '') === 'schedule';
}

/**
 * Entry point of the legacy workflows' gate step:
 *   node scripts/lib/social-explainer-mode.mjs --gate-legacy
 * Prints the decision and appends `SOCIAL_EXPLAINER_REPLACES_LEGACY=true|false`
 * to GITHUB_ENV, so every later `if:` reads one flag instead of re-deriving it.
 */
export function gateLegacy({ env = process.env, log = console.log } = {}) {
  const replaced = explainerReplacesLegacy({ env });
  const line = `${SOCIAL_EXPLAINER_REPLACES_LEGACY_ENV}=${replaced ? 'true' : 'false'}`;
  if (env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `${line}\n`);
  log(replaced
    ? `⏭️  ${SOCIAL_EXPLAINER_MODE_ENV}=live: the explainer-video workflow owns this slot — the slide poster stands down (nothing is queued).`
    : `▶️  ${SOCIAL_EXPLAINER_MODE_ENV}=${resolveSocialExplainerMode(env)}: the slide poster runs as before.`);
  return replaced;
}

export function isScheduledTrigger(env = process.env) {
  return env.GITHUB_EVENT_NAME === 'schedule'
    || (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && String(env.LOOP_CLOCK ?? '').trim() !== '');
}

/**
 * Entry point of the explainer workflow's own gate step:
 *   node scripts/lib/social-explainer-mode.mjs --gate-run
 * Writes to GITHUB_ENV
 *   SOCIAL_EXPLAINER_RUN   `true` when anything has to be built: a manual run
 *                          always (it is a proof unless it asks for live), a
 *                          scheduled run unless the mode is `off`;
 *   SOCIAL_EXPLAINER_LIVE  `true` only for mode `live` AND not a dry run, i.e.
 *                          when the run uploads and queues.
 * A loop-clock dispatch counts as scheduled: `off` exits at the gate and
 * `dry` builds only an artifact.
 * `DISPATCH_DRY_RUN` carries the dispatch `dry_run` input (empty on native schedules).
 */
export function gateRun({ env = process.env, log = console.log } = {}) {
  const mode = resolveSocialExplainerMode(env);
  const scheduled = isScheduledTrigger(env);
  const dryRequested = String(env.DISPATCH_DRY_RUN ?? '').trim().toLowerCase() === 'true';
  const run = !(scheduled && mode === 'off');
  const live = run && mode === 'live' && !dryRequested;
  if (env.GITHUB_ENV) {
    appendFileSync(env.GITHUB_ENV, `SOCIAL_EXPLAINER_RUN=${run}\nSOCIAL_EXPLAINER_LIVE=${live}\n`);
  }
  log(!run
    ? `⏹️  ${SOCIAL_EXPLAINER_MODE_ENV}=off: i video explainer sono spenti, nessun passo successivo gira.`
    : live
      ? `▶️  ${SOCIAL_EXPLAINER_MODE_ENV}=live: il video viene costruito e messo in coda su Instagram e TikTok.`
      : `🧪 ${SOCIAL_EXPLAINER_MODE_ENV}=${mode}${dryRequested ? ' (dry_run richiesto)' : ''}: il video viene costruito solo come artifact, niente coda.`);
  return { run, live, mode };
}

if (isInvokedDirectly(import.meta.url)) {
  if (process.argv.includes('--gate-legacy')) gateLegacy();
  else if (process.argv.includes('--gate-run')) gateRun();
}
