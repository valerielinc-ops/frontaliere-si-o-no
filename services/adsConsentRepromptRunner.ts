/**
 * Shows Google's consent message again to a visitor who refused, when
 * services/adsConsentReprompt.ts allows it. Same message, same choices, no copy
 * of ours; until an answer the refusal stands. Attempts only on entering a
 * page, and gives the page up as soon as a step it must not cover may open.
 *
 * GA4 event `ads_consent_reprompt`: shown, accepted, refused, dismissed.
 */
import {
  ADS_CONSENT_DENIED,
  ADS_CONSENT_GRANTED,
  getAdsConsent,
  isAdsConsentMessageOnScreen,
  onAdsConsentChange,
  reopenAdsConsentMessage,
} from './adsConsent';
import {
  claimAdsReprompt,
  isAdsRepromptAddress,
  isAdsRepromptDue,
  isAdsRepromptPageLoading,
  isAdsRepromptRoute,
  isAdsRepromptScreenBusy,
  isAdsRepromptStepTarget,
  markAdsRepromptAsked,
  parseAdsRepromptConfig,
  readAdsRepromptState,
  recordAdsRepromptVisit,
  touchAdsRepromptVisit,
  ADS_REPROMPT_FIRST_HOURS_KEY,
  ADS_REPROMPT_FLAG_KEY,
  ADS_REPROMPT_REPEAT_HOURS_KEY,
  type AdsRepromptConfig,
  type AdsRepromptStorage,
} from './adsConsentReprompt';
import { Analytics } from './analytics';
import { isLikelyBot } from './botPatterns';
import { fetchAndActivate, getPublicConfigValue } from './firebase';
import { markPromotionalPromptShown, releaseSlot, requestSlot, POPUP_PRIORITY } from './popupQueue';
import { READER_NOADS_ACTIVE_KEY } from './readerEntitlementKey';
import { parsePath } from './router';

export const ADS_REPROMPT_SLOT_ID = 'ads-consent-reprompt';
/** Time on the page before the message may open: autologin, returns and gates show up first. */
export const ADS_REPROMPT_SETTLE_MS = 3000;
export const ADS_REPROMPT_READY_TIMEOUT_MS = 20_000;
export const ADS_REPROMPT_APPEAR_TIMEOUT_MS = 8000;
export const ADS_REPROMPT_CLOSED_GRACE_MS = 1500;
const POLL_MS = 200;
const ACTIVITY_THROTTLE_MS = 30_000;

export type AdsRepromptOutcome = 'shown' | 'accepted' | 'refused' | 'dismissed';

interface TcData {
  eventStatus?: string;
  gdprApplies?: boolean;
  purpose?: { consents?: Record<string, boolean> };
}
type RepromptWindow = Window & {
  googlefc?: { showRevocationMessage?: () => void };
  __tcfapi?: (command: string, version: number, callback: (data?: TcData, ok?: boolean) => void) => void;
};

async function loadConfig(): Promise<AdsRepromptConfig> {
  await fetchAndActivate();
  const [flag, first, repeat] = await Promise.all(
    [ADS_REPROMPT_FLAG_KEY, ADS_REPROMPT_FIRST_HOURS_KEY, ADS_REPROMPT_REPEAT_HOURS_KEY].map(getPublicConfigValue),
  );
  return parseAdsRepromptConfig(flag, first, repeat);
}

function browserStorage(): AdsRepromptStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function hasNoAdsEntitlement(): boolean {
  try {
    return window.localStorage.getItem(READER_NOADS_ACTIVE_KEY) === 'true';
  } catch {
    return false;
  }
}

export interface AdsRepromptRunner {
  /** A document load or an in-app navigation to another page. */
  enterPage(): void;
  stop(): void;
}

/** A public browsing page whose address carries no code, payment return or email link. */
function isAdmitted(href: string): boolean {
  return isAdsRepromptAddress(href) && isAdsRepromptRoute(parsePath(new URL(href).pathname).route);
}

/** `landingHref`: the address the document was loaded with, before any clean-up of its parameters. */
export function startAdsConsentReprompt(landingHref: string): AdsRepromptRunner {
  const storage = browserStorage();
  if (!storage) return { enterPage: () => {}, stop: () => {} };

  const cleanups: Array<() => void> = [];
  let attempt: AbortController | null = null;
  let stopped = false;
  let watchingAnswers = false;
  let listening = false;
  let prompting = false;
  // The consent value when the message opened: a "no" over a "no" is a new refusal.
  let openedOver: string | null = null;
  let onAnswer: ((outcome: 'accepted' | 'refused') => void) | null = null;
  let lastActivityWrite = 0;

  const sleep = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });

  const activity = () => {
    const now = Date.now();
    if (now - lastActivityWrite < ACTIVITY_THROTTLE_MS) return;
    lastActivityWrite = now;
    if (getAdsConsent() === ADS_CONSENT_DENIED) touchAdsRepromptVisit(storage, now);
  };
  const leaving = () => {
    if (getAdsConsent() === ADS_CONSENT_DENIED) touchAdsRepromptVisit(storage, Date.now(), false);
  };
  const onVisibility = () => { if (document.visibilityState === 'hidden') leaving(); };
  for (const type of ['pointerdown', 'keydown', 'scroll'] as const) {
    window.addEventListener(type, activity, { capture: true, passive: true });
    cleanups.push(() => window.removeEventListener(type, activity, { capture: true }));
  }
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', leaving);
  cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility));
  cleanups.push(() => window.removeEventListener('pagehide', leaving));
  cleanups.push(onAdsConsentChange((value) => { recordAdsRepromptVisit(storage, value, Date.now()); }));

  // Answers given in any surface (this re-ask, the privacy page, the rewarded
  // offer): a second refusal changes no stored value, only the TCF signal tells.
  const watchAnswers = async () => {
    if (watchingAnswers) return;
    watchingAnswers = true;
    const w = window as RepromptWindow;
    for (let waited = 0; typeof w.__tcfapi !== 'function'; waited += POLL_MS) {
      if (stopped || waited >= ADS_REPROMPT_READY_TIMEOUT_MS) { watchingAnswers = false; return; }
      await sleep(POLL_MS);
    }
    try {
      w.__tcfapi('addEventListener', 2, (data, ok) => {
        if (stopped || !ok || !data) return;
        if (data.eventStatus === 'cmpuishown') { openedOver = getAdsConsent(); return; }
        // A replayed state has no message before it.
        if (data.eventStatus !== 'useractioncomplete' || openedOver === null) return;
        const accepted = data.gdprApplies === false || data.purpose?.consents?.[1] === true;
        if (!accepted && openedOver === ADS_CONSENT_DENIED) markAdsRepromptAsked(storage, Date.now());
        openedOver = null;
        onAnswer?.(accepted ? 'accepted' : 'refused');
      });
      listening = true;
    } catch {
      watchingAnswers = false;
    }
  };

  // Arrived from an email, a payment or with a code: nothing until the next load.
  const landingAdmitted = isAdmitted(landingHref);
  // One job's page is left out whole: its sign-in section arrives after the content.
  const pageAllows = (): boolean => landingAdmitted
    && isAdmitted(window.location.href)
    && !parsePath(window.location.pathname).route.jobSlug;

  const track = (outcome: AdsRepromptOutcome) => {
    try {
      Analytics.trackAdsConsentReprompt(outcome, getAdsConsent() === ADS_CONSENT_GRANTED ? 'granted' : 'denied');
    } catch { /* measurement never owns consent */ }
  };

  /** Calls Google and follows the message until it is answered or closed. */
  const show = async () => {
    prompting = true;
    let answer: 'accepted' | 'refused' | null = null;
    let shown = false;
    let reported = false;
    const report = (outcome: AdsRepromptOutcome) => {
      if (reported || !shown || stopped) return;
      reported = true;
      track(outcome);
    };
    onAnswer = (outcome) => { answer = outcome; report(outcome); };
    const unsubscribe = onAdsConsentChange((value) => {
      if (value === ADS_CONSENT_GRANTED) onAnswer?.('accepted');
    });
    try {
      openedOver = ADS_CONSENT_DENIED;
      reopenAdsConsentMessage();
      for (let waited = 0; !isAdsConsentMessageOnScreen(); waited += POLL_MS) {
        // Ad blocker or no message for this visitor: nothing happens.
        if (stopped || waited >= ADS_REPROMPT_APPEAR_TIMEOUT_MS) return;
        await sleep(POLL_MS);
      }
      shown = true;
      markAdsRepromptAsked(storage, Date.now());
      track('shown');
      if (answer) report(answer);
      for (let closedFor = 0; closedFor < ADS_REPROMPT_CLOSED_GRACE_MS && !stopped;) {
        await sleep(POLL_MS);
        closedFor = isAdsConsentMessageOnScreen() ? 0 : closedFor + POLL_MS;
      }
      if (!stopped) report('dismissed');
      markPromotionalPromptShown();
    } finally {
      unsubscribe();
      if (!shown) openedOver = null;
      onAnswer = null;
      prompting = false;
      releaseSlot(ADS_REPROMPT_SLOT_ID);
    }
  };

  const run = async (signal: AbortSignal) => {
    const state = recordAdsRepromptVisit(storage, getAdsConsent(), Date.now());
    if (!state) return;
    const config = await loadConfig();
    if (!config.enabled || signal.aborted) return;
    void watchAnswers();
    const due = () => {
      const current = readAdsRepromptState(storage);
      return !!current && getAdsConsent() === ADS_CONSENT_DENIED && isAdsRepromptDue(current, config, Date.now());
    };
    if (!due() || !pageAllows() || isLikelyBot() || hasNoAdsEntitlement()) return;

    // Wait, visible, for Funding Choices: calling before it has loaded would
    // queue the message, and it could then open over a later step.
    for (let onPage = 0, total = 0; ; total += POLL_MS) {
      if (signal.aborted || isAdsRepromptScreenBusy(document)) return;
      const ready = typeof (window as RepromptWindow).googlefc?.showRevocationMessage === 'function';
      if (ready && listening && onPage >= ADS_REPROMPT_SETTLE_MS) break;
      if (total >= ADS_REPROMPT_READY_TIMEOUT_MS) return;
      await sleep(POLL_MS);
      // The wait starts over while a skeleton is up: the gate comes with the content.
      onPage = document.visibilityState === 'visible' && !isAdsRepromptPageLoading(document) ? onPage + POLL_MS : 0;
    }
    if (prompting || !due() || !pageAllows() || isAdsConsentMessageOnScreen()) return;
    // Below sign-in gates and the rewarded offer, above promotional popups.
    if (!requestSlot(ADS_REPROMPT_SLOT_ID, POPUP_PRIORITY.ADS_CONSENT_REPROMPT)) {
      releaseSlot(ADS_REPROMPT_SLOT_ID);
      return;
    }
    if (!claimAdsReprompt(storage, Date.now())) {
      releaseSlot(ADS_REPROMPT_SLOT_ID);
      return;
    }
    await show();
  };

  return {
    enterPage() {
      attempt?.abort();
      const current = new AbortController();
      attempt = current;
      const give = (event: Event) => {
        if (event.type === 'keydown' && !['Enter', ' '].includes((event as KeyboardEvent).key)) return;
        const type = event.type === 'focusin' ? 'focusin' : 'click';
        if (isAdsRepromptStepTarget(event.target, type)) current.abort();
      };
      const types = ['click', 'keydown', 'focusin'] as const;
      for (const type of types) window.addEventListener(type, give, true);
      const release = () => { for (const type of types) window.removeEventListener(type, give, true); };
      current.signal.addEventListener('abort', release, { once: true });
      void run(current.signal).catch(() => {}).finally(release);
    },
    stop() {
      stopped = true;
      attempt?.abort();
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}
