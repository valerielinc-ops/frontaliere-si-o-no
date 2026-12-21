/**
 * Google One Tap under FedCM: when the prompt is a browser request, and how
 * long to leave a browser alone after it refused one.
 *
 * With `use_fedcm_for_prompt`, Google Identity Services turns `prompt()` into a
 * `navigator.credentials.get()` call. The browser rejects it when no Google
 * account is signed in, when the user closed the dialog, while its own
 * dismissal cooldown runs, or when federated sign-in is turned off. GIS logs
 * every rejection as `console.error("[GSI_LOGGER]: FedCM get() rejects with
 * NetworkError: Error retrieving a token.")` and reports a skipped moment to
 * the prompt listener. Before this module the site asked again on the next
 * surface and the next session, so the same browser repeated the same refusal
 * (PostHog replay console, 30 days to 2026-12-21: 401 rejections, 113 of them
 * repeats on a browser that had already refused).
 *
 * The cooldown mirrors the escalating suppression that GIS applies itself in
 * the legacy (iframe) flow and that Chrome applies to closed FedCM dialogs:
 * one day, then a week, then four weeks. A One Tap sign-in clears it.
 */
import { readBestEffortLocalStorage, writeBestEffortLocalStorage } from './storageAvailability';

export const ONE_TAP_COOLDOWN_KEY = 'onetap_fedcm_cooldown_v1';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Cooldown length by consecutive refusal (the last step repeats). */
export const ONE_TAP_COOLDOWN_STEPS_MS: readonly number[] = [DAY_MS, 7 * DAY_MS, 28 * DAY_MS];

interface OneTapCooldownState {
  /** Consecutive refusals recorded, 1-based. */
  level: number;
  /** Epoch ms until which One Tap is not prompted. */
  until: number;
}

/**
 * True when GIS will serve the One Tap prompt through FedCM in this browser.
 * GIS needs the FedCM API (`IdentityCredential`) and a supported Chromium;
 * Safari and Firefox keep the legacy iframe prompt. The check stays on the
 * public API presence: a Chromium build that has the API but gets the legacy
 * prompt from GIS (Opera, Samsung Internet) only loses tap-outside dismissal
 * and keeps its own close button.
 */
export function isFedCmPromptContext(): boolean {
  return typeof window !== 'undefined' && 'IdentityCredential' in window;
}

function readCooldownState(): OneTapCooldownState | null {
  const raw = readBestEffortLocalStorage(ONE_TAP_COOLDOWN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OneTapCooldownState> | null;
    const level = Number(parsed?.level);
    const until = Number(parsed?.until);
    if (!Number.isInteger(level) || level < 1 || !Number.isFinite(until)) return null;
    return { level: Math.min(level, ONE_TAP_COOLDOWN_STEPS_MS.length), until };
  } catch {
    return null;
  }
}

/** True while a recorded refusal still suppresses the One Tap prompt. */
export function isOneTapCoolingDown(now: number = Date.now()): boolean {
  const state = readCooldownState();
  return state !== null && now < state.until;
}

/**
 * Record that the browser refused a FedCM One Tap prompt. A second refusal
 * inside the same window (two surfaces of one page) does not escalate.
 */
export function recordOneTapRefusal(now: number = Date.now()): void {
  const previous = readCooldownState();
  if (previous && now < previous.until) return;
  const level = Math.min((previous?.level ?? 0) + 1, ONE_TAP_COOLDOWN_STEPS_MS.length);
  const state: OneTapCooldownState = { level, until: now + ONE_TAP_COOLDOWN_STEPS_MS[level - 1] };
  writeBestEffortLocalStorage(ONE_TAP_COOLDOWN_KEY, JSON.stringify(state));
}

/** Forget every recorded refusal: the browser just completed a One Tap sign-in. */
export function clearOneTapCooldown(): void {
  writeBestEffortLocalStorage(ONE_TAP_COOLDOWN_KEY, '');
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(ONE_TAP_COOLDOWN_KEY);
  } catch {
    // The empty in-memory value already reads as "no cooldown".
  }
}
