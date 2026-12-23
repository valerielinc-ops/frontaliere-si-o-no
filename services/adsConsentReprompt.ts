/**
 * Decides whether a visitor who refused ad cookies may see Google's consent
 * message again. services/adsConsentRepromptRunner.ts opens it.
 *
 * Only a stored `denied` is concerned. A visit ends after 30 minutes without
 * activity on the site, in any tab. The first re-ask comes in a visit after the
 * refusal; after a re-ask, a new refusal or a closed message, the next one
 * waits for the repeat interval. At most one attempt per visit, in one tab.
 *
 * The state lives in its own localStorage key: the decision timestamp in
 * adsConsent.ts does not move on a second refusal. It does move on a "no" given
 * after a "yes", which is how such a refusal is recognised. The key stays after
 * an acceptance. Unusable storage means no re-ask.
 */
import { ADS_CONSENT_DECISION_AT_STORAGE_KEY, ADS_CONSENT_DENIED, type AdsConsentValue } from './adsConsent';

export const ADS_REPROMPT_STATE_KEY = 'frontaliere_ads_reprompt';
export const ADS_REPROMPT_VISIT_IDLE_MS = 30 * 60 * 1000;

/** Remote Config keys, listed in functions/src/publicConfigKeys.js. */
export const ADS_REPROMPT_FLAG_KEY = 'ADS_CONSENT_REPROMPT';
export const ADS_REPROMPT_FIRST_HOURS_KEY = 'ADS_CONSENT_REPROMPT_FIRST_HOURS';
export const ADS_REPROMPT_REPEAT_HOURS_KEY = 'ADS_CONSENT_REPROMPT_REPEAT_HOURS';

export const ADS_REPROMPT_DEFAULT_FIRST_HOURS = 0;
export const ADS_REPROMPT_DEFAULT_REPEAT_HOURS = 7 * 24;
export const ADS_REPROMPT_MAX_HOURS = 365 * 24;

const HOUR_MS = 60 * 60 * 1000;
// One decision is re-stamped by every listener of adsConsent.ts, milliseconds apart.
const SAME_DECISION_MS = 1000;

export interface AdsRepromptConfig {
  enabled: boolean;
  /** Minimum time from the refusal to the first re-ask. */
  firstMs: number;
  /** Minimum time between a re-ask (or a later refusal) and the next one. */
  repeatMs: number;
}

function hoursToMs(raw: unknown, fallback: number): number {
  const text = String(raw ?? '').trim();
  const hours = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(hours)) return fallback * HOUR_MS;
  return Math.min(Math.max(hours, 0), ADS_REPROMPT_MAX_HOURS) * HOUR_MS;
}

export function parseAdsRepromptConfig(flag: unknown, firstHours: unknown, repeatHours: unknown): AdsRepromptConfig {
  return {
    enabled: String(flag ?? '').trim().toLowerCase() === 'on',
    firstMs: hoursToMs(firstHours, ADS_REPROMPT_DEFAULT_FIRST_HOURS),
    repeatMs: hoursToMs(repeatHours, ADS_REPROMPT_DEFAULT_REPEAT_HOURS),
  };
}

export interface AdsRepromptState {
  /** Last activity on the site, any tab. */
  activeAt: number;
  /** Start of the current visit. */
  visitAt: number;
  refusedAt?: number;
  /** Last time the message was shown again, or refused again. */
  askedAt?: number;
  /** Last attempt: one per visit. */
  claimedAt?: number;
  /** Decision timestamp of the refusal; kept after an acceptance. */
  decidedAt?: number;
}

export type AdsRepromptStorage = Pick<Storage, 'getItem' | 'setItem'>;

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** `null` = nothing stored; `undefined` = storage unusable. */
export function readAdsRepromptState(storage: AdsRepromptStorage): AdsRepromptState | null | undefined {
  let raw: string | null;
  try {
    raw = storage.getItem(ADS_REPROMPT_STATE_KEY);
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw ?? 'null') as Partial<AdsRepromptState> | null;
    if (!parsed || !isTime(parsed.activeAt) || !isTime(parsed.visitAt)) return null;
    return {
      activeAt: parsed.activeAt,
      visitAt: parsed.visitAt,
      ...(isTime(parsed.refusedAt) ? { refusedAt: parsed.refusedAt } : {}),
      ...(isTime(parsed.askedAt) ? { askedAt: parsed.askedAt } : {}),
      ...(isTime(parsed.claimedAt) ? { claimedAt: parsed.claimedAt } : {}),
      ...(isTime(parsed.decidedAt) ? { decidedAt: parsed.decidedAt } : {}),
    };
  } catch {
    return null;
  }
}

function writeState(storage: AdsRepromptStorage, state: AdsRepromptState): boolean {
  try {
    storage.setItem(ADS_REPROMPT_STATE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function touched(state: AdsRepromptState | null, now: number): AdsRepromptState {
  if (state && now - state.activeAt < ADS_REPROMPT_VISIT_IDLE_MS) return { ...state, activeAt: now };
  return { ...state, activeAt: now, visitAt: now };
}

function storedDecisionAt(storage: AdsRepromptStorage, now: number): number | undefined {
  try {
    const at = Number(storage.getItem(ADS_CONSENT_DECISION_AT_STORAGE_KEY));
    return isTime(at) && at <= now ? at : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Page view (or consent change). For a refusal: records the activity and when
 * the visitor refused. Otherwise forgets the refusal and returns null.
 */
export function recordAdsRepromptVisit(
  storage: AdsRepromptStorage,
  consent: AdsConsentValue | null,
  now: number,
): AdsRepromptState | null {
  const stored = readAdsRepromptState(storage);
  if (stored === undefined) return null;
  if (consent !== ADS_CONSENT_DENIED) {
    if (stored?.refusedAt !== undefined) {
      const { refusedAt, askedAt: _forgotten, ...rest } = stored;
      writeState(storage, { ...rest, decidedAt: rest.decidedAt ?? refusedAt });
    }
    return null;
  }
  const next = touched(stored, now);
  const decidedAt = storedDecisionAt(storage, now);
  if (decidedAt !== undefined && stored?.decidedAt !== undefined && decidedAt - stored.decidedAt > SAME_DECISION_MS) {
    // A "no" after the choice had changed: the repeat interval runs from it.
    next.refusedAt = decidedAt;
    next.askedAt = decidedAt;
  } else {
    next.refusedAt ??= decidedAt ?? now;
  }
  if (decidedAt !== undefined) next.decidedAt = decidedAt;
  return writeState(storage, next) ? next : null;
}

/**
 * Activity inside a page. `startsVisit: false` (the page is being hidden) only
 * prolongs a visit that is still running.
 */
export function touchAdsRepromptVisit(storage: AdsRepromptStorage, now: number, startsVisit = true): void {
  const stored = readAdsRepromptState(storage);
  if (!stored) return;
  if (!startsVisit && now - stored.activeAt >= ADS_REPROMPT_VISIT_IDLE_MS) return;
  writeState(storage, touched(stored, now));
}

export function isAdsRepromptDue(state: AdsRepromptState, config: AdsRepromptConfig, now: number): boolean {
  const { refusedAt, askedAt, claimedAt, visitAt } = state;
  if (!config.enabled || refusedAt === undefined) return false;
  if (claimedAt !== undefined && claimedAt >= visitAt) return false;
  // A visit that started less than 30 minutes after the refusal is the same one.
  if (visitAt - refusedAt < ADS_REPROMPT_VISIT_IDLE_MS) return false;
  if (askedAt === undefined) return now - refusedAt >= config.firstMs;
  return visitAt - askedAt >= ADS_REPROMPT_VISIT_IDLE_MS && now - askedAt >= config.repeatMs;
}

/** Takes this visit's only attempt; false when it cannot be written. */
export function claimAdsReprompt(storage: AdsRepromptStorage, now: number): boolean {
  const stored = readAdsRepromptState(storage);
  return !!stored && writeState(storage, { ...stored, claimedAt: now });
}

/** The message was shown again, or the visitor refused again. */
export function markAdsRepromptAsked(storage: AdsRepromptStorage, now: number): void {
  const stored = readAdsRepromptState(storage);
  if (stored) writeState(storage, { ...stored, askedAt: now });
}

// ── Where the message must not open ──────────────────────────────────────

/** Public browsing sections. Anything else (forms, account, privacy, new tabs) is left out. */
const BROWSING_TABS: ReadonlySet<string> = new Set([
  'calculator', 'confronti', 'fisco', 'guida', 'vita', 'stats', 'plate-auctions', 'job-board', 'blog', 'morning',
  'glossario', 'faq', 'sitemap', 'dialetto', 'contracts', 'tfr-calculator', 'tredicesima', 'weekly-digest',
  'tool-of-week', 'sindacati', 'chi-siamo', 'correzioni', 'metodologia', 'tassazione-hub', 'autore', 'terms',
  'press-kit', 'social-hub',
]);

export function isAdsRepromptRoute(route: {
  activeTab: string;
  applicationConciergeLocale?: string;
  pasteLinkApplicationLocale?: string;
}): boolean {
  return BROWSING_TABS.has(route.activeTab) && !route.applicationConciergeLocale && !route.pasteLinkApplicationLocale;
}

// Campaign tags and job-board filters. Any other parameter may be an access
// code, a payment return or an email link.
const PLAIN_PARAM = /^(?:utm_\w+|gclid|gbraid|wbraid|gad_source|gad_campaignid|fbclid|msclkid|ttclid|srsltid|q|page|salarioMin|salarioMax|lang)$/i;

export function isAdsRepromptAddress(href: string): boolean {
  try {
    const url = new URL(href);
    if (url.username || url.password || /[=?&]/.test(url.hash)) return false;
    return [...url.searchParams.keys()].every((key) => PLAIN_PARAM.test(key));
  } catch {
    return false;
  }
}

const BUSY_SELECTOR = [
  // Any modal: sign-in, application, checkout, rewarded video, search, menus.
  '[aria-modal="true"]',
  // The sign-in section inside a job page (not a modal), even below the fold.
  '#job-auth-gate',
  'dialog[open]',
  '[role="dialog"] input',
  '[role="dialog"] textarea',
  '[role="dialog"] select',
  'input[type="password"]',
  'input[type="file"]',
  'iframe[src*="sumup"]',
  'iframe[src*="stripe.com"]',
  // Google One Tap and Funding Choices' offerwall / ad-block messages.
  '#credential_picker_container',
  '#credential_picker_iframe',
  '.fc-monetization-dialog-container',
  '.fc-message-root:not(:empty)',
].join(',');

const FIELD_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const CONTROL_SELECTOR = `a, button, summary, label, [role="button"], [role="tab"], [role="menuitem"], ${FIELD_SELECTOR}`;

function isShown(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = element.ownerDocument.defaultView?.getComputedStyle(node);
    if (style?.display === 'none' || style?.visibility === 'hidden' || node.hasAttribute('hidden')) return false;
  }
  return true;
}

/** A step the message must not cover is on screen, or the visitor is typing. */
export function isAdsRepromptScreenBusy(doc: Document): boolean {
  if (doc.activeElement?.matches(FIELD_SELECTOR)) return true;
  const gate = (doc.defaultView as (Window & { __ftOfferwallGate?: { state?: string } }) | null)?.__ftOfferwallGate;
  if (gate?.state === 'released') return true;
  return Array.from(doc.querySelectorAll(BUSY_SELECTOR)).some((el) => !el.closest('.fc-consent-root') && isShown(el));
}

/** A skeleton is still on screen: a sign-in section may be about to appear. */
export function isAdsRepromptPageLoading(doc: Document): boolean {
  return doc.querySelector('[data-page-loading]') !== null;
}

/** A click or focus that may open one of those steps: the page gives up its attempt. */
export function isAdsRepromptStepTarget(target: EventTarget | null, type: 'click' | 'focusin'): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(type === 'focusin' ? FIELD_SELECTOR : CONTROL_SELECTOR) !== null;
}
