import { useEffect, useState } from 'react';
import { Analytics } from './analytics';
import { getConfigValue, getPublicConfigValue } from './firebase';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS as SHARED_ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '@/functions/src/assistedApplicationConstants.js';
import { isCrawlerVisitorAgent } from '@/functions/src/lib/returnVisit.js';
import { isLikelyBot } from './botPatterns';
import { useAssistedApplicationPriceDisclosure } from './assistedApplicationPriceDisclosure';
import {
  ASSISTED_APPLICATION_COPY_EXPERIMENT_ID,
  ASSISTED_APPLICATION_COPY_VARIANTS as COPY_VARIANTS,
  assistedApplicationCopyEventName,
} from './assistedApplicationCopyAnalyticsContract.mjs';
import {
  ASSISTED_APPLICATION_LAYOUT_EXPERIMENT_ID,
  ASSISTED_APPLICATION_LAYOUT_VARIANTS as LAYOUT_VARIANTS,
  assistedApplicationLayoutEventName,
} from './assistedApplicationLayoutAnalyticsContract.mjs';
import {
  ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID,
  ASSISTED_APPLICATION_PRICE_VARIANTS as PRICE_VARIANTS,
  assistedApplicationPriceEventName,
} from './assistedApplicationPriceAnalyticsContract.mjs';

export {
  ASSISTED_APPLICATION_COPY_EXPERIMENT_ID,
  ASSISTED_APPLICATION_LAYOUT_EXPERIMENT_ID,
  ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID,
};

export const ASSISTED_APPLICATION_PRICE_EUR_CENTS = SHARED_ASSISTED_APPLICATION_PRICE_EUR_CENTS;

/** Stable identifiers shared by the SPA funnel and its analytics queries. */
export const ASSISTED_APPLICATION_EXPERIMENT_ID = 'assisted-application-v2';
export const ASSISTED_APPLICATION_EXPERIMENT_RC_KEY = 'ASSISTED_APPLICATION_EXPERIMENT_VARIANT';
/**
 * Copy-only experiment for the paid assisted-application offer. The product
 * arm, price, CTA, steps and legal copy stay unchanged; only the title and
 * description use one of these four message angles.
 */
export const ASSISTED_APPLICATION_COPY_VARIANT_RC_KEY = 'ASSISTED_APPLICATION_COPY_VARIANT';
export const ASSISTED_APPLICATION_COPY_VARIANTS = COPY_VARIANTS as readonly [
  'control',
  'time_saved',
  'portal_relief',
  'handled_for_you',
];
export type AssistedApplicationCopyVariant = (typeof ASSISTED_APPLICATION_COPY_VARIANTS)[number];
/** Layout-only test: message, price, service and CTA stay fixed across arms. */
export const ASSISTED_APPLICATION_LAYOUT_VARIANT_RC_KEY = 'ASSISTED_APPLICATION_LAYOUT_VARIANT';
export const ASSISTED_APPLICATION_PAYMENT_PROVIDER_RC_KEY = 'ASSISTED_APPLICATION_PAYMENT_PROVIDER';
export const ASSISTED_APPLICATION_LAYOUT_VARIANTS = LAYOUT_VARIANTS as readonly [
  'control',
  'variant_7',
  'proposal_5',
  'proposal_b',
];
export type AssistedApplicationLayoutVariant = (typeof ASSISTED_APPLICATION_LAYOUT_VARIANTS)[number];

export interface AssistedApplicationPaymentProviderResult {
  provider: 'sumup' | 'stripe';
  ready: boolean;
}

/** Fail closed to the legacy flow until public Remote Config confirms SumUp. */
export function useAssistedApplicationPaymentProvider(enabled = true): AssistedApplicationPaymentProviderResult {
  const [provider, setProvider] = useState<'sumup' | 'stripe'>('stripe');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setProvider('stripe');
      setReady(true);
      return undefined;
    }
    let cancelled = false;
    getPublicConfigValue(ASSISTED_APPLICATION_PAYMENT_PROVIDER_RC_KEY)
      .then((value) => {
        if (cancelled) return;
        setProvider(String(value ?? '').trim().toLowerCase() === 'sumup' ? 'sumup' : 'stripe');
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setProvider('stripe');
        setReady(true);
      });
    return () => { cancelled = true; };
  }, [enabled]);

  return { provider, ready };
}
/** Price presentation test; the charged amount is the same in every arm. */
export const ASSISTED_APPLICATION_PRICE_VARIANT_RC_KEY = 'ASSISTED_APPLICATION_PRICE_VARIANT';
export const ASSISTED_APPLICATION_PRICE_VARIANTS = PRICE_VARIANTS as readonly [
  'control',
  'discount_reference',
  'discount_percent',
  'discount_savings',
];
export type AssistedApplicationPriceVariant = (typeof ASSISTED_APPLICATION_PRICE_VARIANTS)[number];

export interface AssistedApplicationJobDetails {
  location: string | null;
  salary: string | null;
  contract: string | null;
  /** «3 giorni fa», only while the ad is recent. */
  posted?: string | null;
  /** The posting's text: the offer reads facts from it and never shows it. */
  description: string;
}
// v2 (2026-09-30): the mandate names the employer's terms accepted on the candidate's behalf.
// v3 (2026-11-11, owner decision): the candidate also asks for the service to start at once and acknowledges
// that once the preparation started the amount is not refundable (Terms 6.5). The functions read it
// (functions/src/assistedApplicationConstants.js refundEndsAtStart); the rules accept v1, v2 and v3.
export const ASSISTED_APPLICATION_CONSENT_VERSION = 'assisted-application-v3';

/**
 * Owner decision 2026-09-29: on the rewarded job-board arm, when the Offerwall
 * and its GPT fallback cannot be LOADED, offer the paid assisted
 * application (with the free external path next to it) instead of silently
 * redirecting. Remote Config flag, local default OFF (services/firebase.ts).
 */
export const ASSISTED_APPLICATION_OFFERWALL_FALLBACK_RC_KEY = 'ASSISTED_APPLICATION_OFFERWALL_FALLBACK';

/**
 * `onUnavailable` reasons of RewardedApplicationOffer that mean "no ad could be
 * loaded or shown". Deliberate user choices are NOT here: closing the
 * Offerwall (`offerwall_closed_without_reward`), declining the ad consent card
 * (`ad_consent_missing`) or having refused ads in the CMP (`consent_denied`);
 * nor non-production / ineligible runs.
 */
export const OFFERWALL_LOAD_FAILURE_REASONS: ReadonlySet<string> = new Set([
  'offerwall_not_shown',
  'no_fill',
  'ready_timeout',
  'gpt_ready_timeout',
  'gpt_unavailable',
  'slot_init_error',
  'display_error',
  'slot_not_ready',
]);

export function isOfferwallLoadFailure(reason: unknown): boolean {
  return typeof reason === 'string' && OFFERWALL_LOAD_FAILURE_REASONS.has(reason);
}

/**
 * `onUnavailable` reasons of a visitor who refused the ad (owner decision
 * 2026-09-29: they get the paid offer too): ads refused in the CMP, the
 * consent card declined, or the Offerwall closed without its reward.
 */
export const OFFERWALL_AD_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  'consent_denied',
  'ad_consent_missing',
  'offerwall_closed_without_reward',
]);

/**
 * The paid offer replaces the direct hand-off when no ad could be loaded or
 * the visitor refused it. Ineligible and non-production runs (bots, dev
 * hosts) keep the direct hand-off.
 */
export function shouldOfferPaidFallback(reason: unknown): boolean {
  return isOfferwallLoadFailure(reason)
    || (typeof reason === 'string' && OFFERWALL_AD_REFUSAL_REASONS.has(reason));
}

export function parseOfferwallFallbackFlag(value: unknown): boolean {
  return String(value ?? '').trim().toLowerCase() === 'true';
}

/** Read once per mount; any failure keeps the fallback off. */
export function useOfferwallPaidFallback(enabled = true): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setActive(false);
      return undefined;
    }
    let cancelled = false;
    getConfigValue(ASSISTED_APPLICATION_OFFERWALL_FALLBACK_RC_KEY)
      .then((value) => { if (!cancelled) setActive(parseOfferwallFallbackFlag(value)); })
      .catch(() => { if (!cancelled) setActive(false); });
    return () => { cancelled = true; };
  }, [enabled]);
  return active;
}
export const OFFERWALL_FIRST_UNIFIED_TRIGGER = 'offerwall_first_unified';

/** Only the public Remote Config opt-in enables checkout within the board choice; null while it is read. */
export function useAssistedApplicationBoardSingleScreen(): boolean | null {
  const [active, setActive] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    getPublicConfigValue('ASSISTED_APPLICATION_BOARD_SINGLE_SCREEN')
      .then((value) => { if (!cancelled) setActive(String(value ?? '').trim().toLowerCase() === 'on'); })
      .catch(() => { if (!cancelled) setActive(false); });
    return () => { cancelled = true; };
  }, []);
  return active;
}

export const ASSISTED_APPLICATION_VARIANTS = ['control', 'assisted_application', 'rewarded_ad'] as const;
export type AssistedApplicationVariant = (typeof ASSISTED_APPLICATION_VARIANTS)[number];

export const ASSISTED_APPLICATION_EVENT_NAMES = [
  'experiment_assigned',
  'job_apply_click',
  'assisted_application_offer_viewed',
  'rewarded_application_offer_requested',
  'assisted_application_choose_external',
  'assisted_application_choose_paid',
  // The paid choice shown at "Candidati" closed with neither path taken.
  'assisted_application_choice_dismissed',
  'assisted_application_exit_question_view',
  'assisted_application_exit_reason',
  'rewarded_application_offer_viewed',
  'rewarded_ad_opt_in',
  'rewarded_ad_granted',
  'rewarded_ad_unavailable',
  'rewarded_gpt_ready_timeout',
  'rewarded_application_access_granted',
  'rewarded_application_access_used',
  'rewarded_offerwall_released',
  'rewarded_offerwall_shown',
  'rewarded_offerwall_completed',
  'rewarded_offerwall_closed_without_reward',
  'rewarded_offerwall_not_shown',
  'rewarded_offerwall_timed_out',
  // GPT rewarded fallback of a released Offerwall that is late or never shows.
  'rewarded_offerwall_gpt_fallback_started',
  'rewarded_offerwall_gpt_fallback_shown',
  'rewarded_offerwall_gpt_fallback_granted',
  'rewarded_offerwall_gpt_fallback_aborted',
  // Offerwall recovery (services/offerwallRecovery.ts): the reload that resumes
  // the click, the resumed click, and the consent card.
  'rewarded_offerwall_reload',
  'rewarded_application_offer_resumed',
  'rewarded_offerwall_consent_reopened',
  'rewarded_offerwall_consent_decided',
  'rewarded_offerwall_consent_declined',
  'rewarded_offerwall_staged',
  // Why the gate was absent at the click, and its status a little later
  // (services/offerwallGateDiag.ts).
  'rewarded_offerwall_gate_absent',
  'rewarded_offerwall_gate_late',
  'external_apply_redirected',
  // New-tab hand-off after the reward (RewardedApplicationOffer). Distinct
  // names instead of a parameter: GA4 reads them without a custom dimension.
  // `auto`: opened at once inside the click's activation; `shown`: the "open"
  // card; `clicked`: its button; `unconfirmed`: no new tab took the foreground
  // (blocked popup), so the card came back.
  'rewarded_application_handoff_auto',
  'rewarded_application_handoff_shown',
  'rewarded_application_handoff_clicked',
  'rewarded_application_handoff_unconfirmed',
  // The direct hand-off (no ad for the click) whose new tab never took the
  // foreground: its own name, so it no longer mixes with the reward's.
  'rewarded_application_direct_unconfirmed',
  // Delivery-safe receipt of each grant (services/rewardedHandoffLedger.ts),
  // sent later from a visible page: route (auto/card/blocked/none) × result.
  'rewarded_receipt_auto_opened',
  'rewarded_receipt_auto_left',
  'rewarded_receipt_card_opened',
  'rewarded_receipt_card_left',
  'rewarded_receipt_blocked_opened',
  'rewarded_receipt_blocked_left',
  'rewarded_receipt_none',
  // Snapshots of the page's ads (services/adVisibilitySnapshot.ts): at the
  // click, 1.5 s after Google's Offerwall is on screen, and when the visitor
  // comes back to the tab after the employer's page opened. Metrics
  // ads_total / ads_visible / anchor_visible.
  'rewarded_offer_ads_open',
  'rewarded_offer_ads_offerwall',
  'rewarded_offer_ads_return',
  // The Offerwall/GPT chain failed to load and the paid offer opened instead.
  'offerwall_paid_fallback_offered',
  'checkout_started',
  'checkout_resumed',
  'checkout_completed',
  'checkout_failed',
  'checkout_invalid',
  // Milliseconds from the open offer to the payment widget ready (`ready_ms`), of the checkout function alone
  // (`function_ms`) and from the checkout start (`checkout_ms`).
  'assisted_application_checkout_ready',
  // «Paga subito» / «solo a candidatura inviata»: the choice shown, the option picked (`payment_option`), and the
  // order confirmed through the option (card paid, or card registered).
  'assisted_application_payment_options_shown',
  'assisted_application_payment_option_selected',
  'assisted_application_order_confirmed',
  'consent_confirmed',
  'cv_upload_started',
  'cv_upload_completed',
  'cv_upload_failed',
  'manual_submission_queued',
  'manual_submission_completed',
  'manual_submission_blocked',
  'refund_issued',
  // «Incolla link»: the link pasted, the preview accepted or refused (`reason`), the page's payment step.
  'paste_link_submitted',
  'paste_link_preview_accepted',
  'paste_link_preview_rejected',
  // A link to the page was clicked; `placement` says from where (offer card, footer menu, concierge page, job list).
  'paste_link_entry_clicked',
] as const;

export type AssistedApplicationSumUpResponseReason = 'payment_cancelled' | 'no_payment_method' | 'unknown';

/** Reduce SumUp's callback body to a small reason enum; never forward its free-form message to analytics. */
export function getAssistedApplicationSumUpResponseReason(body: unknown): AssistedApplicationSumUpResponseReason {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'unknown';
  const response = body as { error_code?: unknown; message?: unknown };
  const errorCode = typeof response.error_code === 'string' ? response.error_code.trim().toUpperCase() : '';
  if (['CANCELLED', 'CANCELED', 'PAYMENT_CANCELLED', 'USER_CANCELLED'].includes(errorCode)) {
    return 'payment_cancelled';
  }
  const message = typeof response.message === 'string' ? response.message : '';
  if (/\bno payment method\b|\b(?:choose|select) (?:a )?payment method\b/i.test(message)) {
    return 'no_payment_method';
  }
  return 'unknown';
}

const ANONYMOUS_DISTINCT_ID_KEY = 'frontaliere_assisted_application_distinct_id';
const LAYOUT_SESSION_DISTINCT_ID_KEY = 'frontaliere_assisted_application_layout_session_id';
let inMemoryLayoutDistinctId: string | null = null;

/** FNV-1a gives a small, dependency-free, stable bucket for a distinct id. */
function hashDistinctId(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Resolve the fallback assignment for surfaces outside the job-board
 * sections. Those pages run only the requested subscription-vs-original A/B
 * test; the rewarded arm is reserved for the job-board sections (every
 * canton, the Switzerland aggregator, every locale: owner decision
 * 2026-09-26, which ended this A/B there) and is forced there by JobBoard
 * instead of being assigned here.
 */
export function resolveAssistedApplicationVariant(distinctId: string): AssistedApplicationVariant {
  const normalized = String(distinctId || '').trim();
  if (!normalized) return 'control';
  const bucket = hashDistinctId(normalized) % 100;
  return bucket < 50 ? 'control' : 'assisted_application';
}

export function normalizeAssistedApplicationVariant(value: unknown): AssistedApplicationVariant | null {
  return value === 'control' || value === 'assisted_application' || value === 'rewarded_ad' ? value : null;
}

/** Resolve one of the four copy arms with the same sticky, non-PII id. */
export function resolveAssistedApplicationCopyVariant(distinctId: string): AssistedApplicationCopyVariant {
  const normalized = String(distinctId || '').trim();
  if (!normalized) return 'control';
  return ASSISTED_APPLICATION_COPY_VARIANTS[hashDistinctId(normalized) % ASSISTED_APPLICATION_COPY_VARIANTS.length];
}

export function normalizeAssistedApplicationCopyVariant(value: unknown): AssistedApplicationCopyVariant | null {
  return ASSISTED_APPLICATION_COPY_VARIANTS.includes(value as AssistedApplicationCopyVariant)
    ? value as AssistedApplicationCopyVariant
    : null;
}

/** Resolve one of the four layout arms with the same sticky, non-PII id. */
export function resolveAssistedApplicationLayoutVariant(distinctId: string): AssistedApplicationLayoutVariant {
  const normalized = String(distinctId || '').trim();
  if (!normalized) return 'control';
  // Salt this experiment so returning visitors keep a stable but independent
  // assignment from the former copy test, which used the same anonymous id.
  const bucketKey = `${ASSISTED_APPLICATION_LAYOUT_EXPERIMENT_ID}:${normalized}`;
  return ASSISTED_APPLICATION_LAYOUT_VARIANTS[hashDistinctId(bucketKey) % ASSISTED_APPLICATION_LAYOUT_VARIANTS.length];
}

export function normalizeAssistedApplicationLayoutVariant(value: unknown): AssistedApplicationLayoutVariant | null {
  return ASSISTED_APPLICATION_LAYOUT_VARIANTS.includes(value as AssistedApplicationLayoutVariant)
    ? value as AssistedApplicationLayoutVariant
    : null;
}

function createAnonymousDistinctId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `anon-${crypto.randomUUID()}`;
    }
  } catch {
    // Fall through to the older-browser-safe value below.
  }
  return `anon-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Return a non-PII browser id used to keep the assignment sticky. */
export function getAssistedApplicationDistinctId(): string | null {
  if (typeof window === 'undefined') return null;

  try {
    const existing = window.localStorage.getItem(ANONYMOUS_DISTINCT_ID_KEY);
    if (existing) return existing;
    const created = createAnonymousDistinctId();
    window.localStorage.setItem(ANONYMOUS_DISTINCT_ID_KEY, created);
    return created;
  } catch {
    return null;
  }
}

/** Preserve four-arm assignment for this tab when persistent storage is unavailable. */
function getLayoutAssignmentDistinctId(): string | null {
  const persistent = getAssistedApplicationDistinctId();
  if (persistent) return persistent;
  if (typeof window === 'undefined') return null;
  try {
    const existing = window.sessionStorage.getItem(LAYOUT_SESSION_DISTINCT_ID_KEY);
    if (existing) return existing;
    const created = createAnonymousDistinctId();
    window.sessionStorage.setItem(LAYOUT_SESSION_DISTINCT_ID_KEY, created);
    return created;
  } catch {
    inMemoryLayoutDistinctId ??= createAnonymousDistinctId();
    return inMemoryLayoutDistinctId;
  }
}

export interface AssistedApplicationVariantResult {
  experimentId: string;
  variant: AssistedApplicationVariant;
  ready: boolean;
}

/**
 * Resolve the sticky assignment once Remote Config is available. Initial
 * render stays control, preserving the no-flash contract.
 */
export function useAssistedApplicationVariant(enabled = true): AssistedApplicationVariantResult {
  const [variant, setVariant] = useState<AssistedApplicationVariant>(enabled ? 'control' : 'rewarded_ad');
  const [ready, setReady] = useState(!enabled);
  const [assignmentEnabled, setAssignmentEnabled] = useState(enabled);

  useEffect(() => {
    if (!enabled) {
      setVariant('rewarded_ad');
      setReady(true);
      setAssignmentEnabled(false);
      return undefined;
    }

    // A route transition can leave the previous route-only rewarded arm in
    // state for one render. Reset before Remote Config resolves so a surface
    // outside the job-board sections never exposes a stale rewarded treatment.
    setVariant('control');
    setReady(false);
    setAssignmentEnabled(true);

    let lastAssignment = '';
    let cancelled = false;

    const assign = async () => {
      const distinctId = getAssistedApplicationDistinctId();
      const configured = await getConfigValue(ASSISTED_APPLICATION_EXPERIMENT_RC_KEY).catch(() => '');
      if (cancelled) return;
      const flagged = normalizeAssistedApplicationVariant(configured.trim().toLowerCase());
      // `rewarded_ad` remains a route-level variant for the job-board sections;
      // a stale global value must fall back to the other-surface A/B split,
      // never turn every non-job-board visitor into the original arm.
      const resolved = flagged === 'rewarded_ad'
        ? resolveAssistedApplicationVariant(distinctId || '')
        : flagged ?? resolveAssistedApplicationVariant(distinctId || '');
      const assignmentKey = `${distinctId || 'unknown'}:${resolved}`;
      setVariant(resolved);
      setReady(true);

      if (assignmentKey === lastAssignment) return;
      lastAssignment = assignmentKey;
      // Exposure is emitted by JobBoard once a real external job detail is in
      // view, because only that surface has the required job/company context.
    };

    void assign();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  // Render the safe transition state immediately, before the effect above has
  // committed its reset after an enabled/disabled route change.
  const effectiveVariant = assignmentEnabled === enabled
    ? variant
    : enabled
      ? 'control'
      : 'rewarded_ad';
  const effectiveReady = assignmentEnabled === enabled ? ready : !enabled;

  return { experimentId: ASSISTED_APPLICATION_EXPERIMENT_ID, variant: effectiveVariant, ready: effectiveReady };
}

export interface AssistedApplicationCopyVariantResult {
  experimentId: string;
  variant: AssistedApplicationCopyVariant;
  ready: boolean;
}

/**
 * Resolve the copy arm only after the public Remote Config value is available.
 * `auto` enables the deterministic 25/25/25/25 split; a named arm is useful
 * for QA or a controlled rollout. Any missing/invalid value fails closed to
 * the current copy.
 */
export function useAssistedApplicationCopyVariant(enabled = true): AssistedApplicationCopyVariantResult {
  const [variant, setVariant] = useState<AssistedApplicationCopyVariant>('control');
  const [ready, setReady] = useState(!enabled);
  const [assignmentEnabled, setAssignmentEnabled] = useState(enabled);

  useEffect(() => {
    if (!enabled) {
      setVariant('control');
      setReady(true);
      setAssignmentEnabled(false);
      return undefined;
    }

    setVariant('control');
    setReady(false);
    setAssignmentEnabled(true);

    let cancelled = false;
    const assign = async () => {
      const distinctId = getAssistedApplicationDistinctId();
      const configured = await getConfigValue(ASSISTED_APPLICATION_COPY_VARIANT_RC_KEY).catch(() => 'control');
      if (cancelled) return;
      const normalized = configured.trim().toLowerCase();
      const forced = normalizeAssistedApplicationCopyVariant(normalized);
      const resolved = normalized === 'auto'
        ? resolveAssistedApplicationCopyVariant(distinctId || '')
        : forced ?? 'control';
      setVariant(resolved);
      setReady(true);
    };

    void assign();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const effectiveVariant = assignmentEnabled === enabled ? variant : 'control';
  const effectiveReady = assignmentEnabled === enabled ? ready : !enabled;

  return {
    experimentId: ASSISTED_APPLICATION_COPY_EXPERIMENT_ID,
    variant: effectiveVariant,
    ready: effectiveReady,
  };
}

export interface AssistedApplicationLayoutVariantResult {
  experimentId: string;
  variant: AssistedApplicationLayoutVariant;
  ready: boolean;
  active: boolean;
}

/** Resolve the sticky layout assignment; variant 7 is the promoted fallback. */
export function useAssistedApplicationLayoutVariant(enabled = true): AssistedApplicationLayoutVariantResult {
  const [variant, setVariant] = useState<AssistedApplicationLayoutVariant>('variant_7');
  const [ready, setReady] = useState(!enabled);
  const [active, setActive] = useState(false);
  const [assignmentEnabled, setAssignmentEnabled] = useState(enabled);

  useEffect(() => {
    if (!enabled) {
      setVariant('variant_7');
      setReady(true);
      setActive(false);
      setAssignmentEnabled(false);
      return undefined;
    }

    setVariant('variant_7');
    setReady(false);
    setActive(false);
    setAssignmentEnabled(true);

    let cancelled = false;
    const assign = async () => {
      const distinctId = getLayoutAssignmentDistinctId();
      const configured = await getPublicConfigValue(ASSISTED_APPLICATION_LAYOUT_VARIANT_RC_KEY).catch(() => null);
      if (cancelled) return;
      const normalized = String(configured ?? '').trim().toLowerCase();
      const forced = normalizeAssistedApplicationLayoutVariant(normalized);
      const resolved = normalized === 'auto'
        ? resolveAssistedApplicationLayoutVariant(distinctId || '')
        : forced ?? 'variant_7';
      setVariant(resolved);
      setActive(configured !== null && normalized === 'auto');
      setReady(true);
    };

    void assign();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const effectiveVariant = assignmentEnabled === enabled ? variant : 'variant_7';
  const effectiveReady = assignmentEnabled === enabled ? ready : !enabled;
  const effectiveActive = assignmentEnabled === enabled ? active : false;

  return {
    experimentId: ASSISTED_APPLICATION_LAYOUT_EXPERIMENT_ID,
    variant: effectiveVariant,
    ready: effectiveReady,
    active: effectiveActive,
  };
}

export interface AssistedApplicationPriceVariantResult {
  experimentId: string;
  variant: AssistedApplicationPriceVariant;
  ready: boolean;
  active: boolean;
}

/** Resolve a sticky 25/25/25/25 price-message arm after public RC activation. */
export function useAssistedApplicationPriceVariant(enabled = true): AssistedApplicationPriceVariantResult {
  const canAssign = useAssistedApplicationPriceDisclosure() !== null && enabled;
  const [variant, setVariant] = useState<AssistedApplicationPriceVariant>('control');
  const [ready, setReady] = useState(!canAssign);
  const [active, setActive] = useState(false);
  const [assignmentEnabled, setAssignmentEnabled] = useState(canAssign);

  useEffect(() => {
    if (!canAssign) {
      setVariant('control');
      setReady(true);
      setActive(false);
      setAssignmentEnabled(false);
      return undefined;
    }

    setVariant('control');
    setReady(false);
    setActive(false);
    setAssignmentEnabled(true);

    let cancelled = false;
    const assign = async () => {
      const distinctId = getLayoutAssignmentDistinctId();
      const configured = await getPublicConfigValue(ASSISTED_APPLICATION_PRICE_VARIANT_RC_KEY).catch(() => null);
      if (cancelled) return;
      const normalized = String(configured ?? '').trim().toLowerCase();
      const forced = normalizeAssistedApplicationPriceVariant(normalized);
      const resolved = normalized === 'auto'
        ? resolveAssistedApplicationPriceVariant(distinctId || '')
        : forced ?? 'control';
      setVariant(resolved);
      setActive(configured !== null && normalized === 'auto');
      setReady(true);
    };

    void assign();
    return () => { cancelled = true; };
  }, [canAssign]);

  return {
    experimentId: ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID,
    variant: canAssign && assignmentEnabled ? variant : 'control',
    ready: !canAssign || (assignmentEnabled && ready),
    active: canAssign && assignmentEnabled && active,
  };
}

export function resolveAssistedApplicationPriceVariant(distinctId: string): AssistedApplicationPriceVariant {
  const normalized = String(distinctId || '').trim();
  if (!normalized) return 'control';
  // The salt stays on v2: a new report id must not move devices to another arm.
  const bucketKey = `assisted-application-price-v2:${normalized}`;
  return ASSISTED_APPLICATION_PRICE_VARIANTS[hashDistinctId(bucketKey) % ASSISTED_APPLICATION_PRICE_VARIANTS.length];
}

export function normalizeAssistedApplicationPriceVariant(value: unknown): AssistedApplicationPriceVariant | null {
  return ASSISTED_APPLICATION_PRICE_VARIANTS.includes(value as AssistedApplicationPriceVariant)
    ? value as AssistedApplicationPriceVariant
    : null;
}

export interface AssistedApplicationEventContext {
  variant: AssistedApplicationVariant;
  jobId: string;
  companyId: string;
  copy_variant?: AssistedApplicationCopyVariant;
  layout_variant?: AssistedApplicationLayoutVariant;
  price_variant?: AssistedApplicationPriceVariant;
  [key: string]: unknown;
}

/**
 * Keep automated traffic out of the assisted-application funnel even if a
 * caller reaches an event path without going through JobBoard's UI gate.
 * Server-side rendering has no visitor identity, so it must not suppress
 * events from non-browser callers used by the admin/test surfaces.
 */
export function shouldSuppressAssistedApplicationEvent(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const userAgent = navigator.userAgent || '';
  return isCrawlerVisitorAgent(userAgent) || isLikelyBot();
}

/** The exit question sends only its fixed response, with origin-only page context. */
export function trackAssistedApplicationExitQuestion(reason?: 'price' | 'trust' | 'self' | 'unclear' | 'skip'): void {
  if (shouldSuppressAssistedApplicationEvent()) return;
  Analytics.trackExperimentEvent(
    reason ? 'assisted_application_exit_reason' : 'assisted_application_exit_question_view',
    {
      ...(reason ? { reason } : {}),
      page_location: window.location.origin + '/',
      page_referrer: '',
    },
  );
}

/** Emit the shared funnel shape without sending PII or free-form job text. */
export function trackAssistedApplicationEvent(
  eventName: (typeof ASSISTED_APPLICATION_EVENT_NAMES)[number],
  context: AssistedApplicationEventContext,
): void {
  if (shouldSuppressAssistedApplicationEvent()) return;
  // `details` is the registered GA4 dimension: error_code alone is not queryable, and the server's code
  // must not disappear behind the shape of its answer.
  const details = [...new Set([context.error_code, context.details].filter(Boolean).map(String))].join(';');
  Analytics.trackExperimentEvent(eventName, {
    ...context,
    ...(details ? { details: details.slice(0, 100) } : {}),
    ...(context.copy_variant ? { copy_experiment_id: ASSISTED_APPLICATION_COPY_EXPERIMENT_ID } : {}),
    ...(context.layout_variant ? { layout_experiment_id: ASSISTED_APPLICATION_LAYOUT_EXPERIMENT_ID } : {}),
    ...(context.price_variant ? { price_experiment_id: ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID } : {}),
    experiment_id: ASSISTED_APPLICATION_EXPERIMENT_ID,
    variant: context.variant,
    job_id: String(context.jobId),
    company_id: String(context.companyId),
  });
  // An order the offer opened by itself is not a choice: the arm mirrors count only the ones asked for.
  if (eventName === 'checkout_started' && context.details === 'auto') return;
  // Keep the existing funnel event intact and emit a second, low-cardinality
  // event only for copy-test measurement. Its event name carries the copy arm,
  // so attribution cannot race across asynchronous user-property updates and
  // needs no GA4 custom dimension.
  const copyEventName = context.copy_variant
    ? assistedApplicationCopyEventName(eventName, context.copy_variant)
    : null;
  if (copyEventName && context.copy_variant) {
    Analytics.trackExperimentEvent(copyEventName, {
      experiment_id: ASSISTED_APPLICATION_COPY_EXPERIMENT_ID,
      variant: context.copy_variant,
    });
  }
  const layoutEventName = context.layout_variant
    ? assistedApplicationLayoutEventName(eventName, context.layout_variant)
    : null;
  if (layoutEventName && context.layout_variant) {
    Analytics.trackExperimentEvent(layoutEventName, {
      experiment_id: ASSISTED_APPLICATION_LAYOUT_EXPERIMENT_ID,
      variant: context.layout_variant,
    });
  }
  const priceEventName = context.price_variant
    ? assistedApplicationPriceEventName(eventName, context.price_variant)
    : null;
  if (priceEventName && context.price_variant) {
    Analytics.trackExperimentEvent(priceEventName, {
      experiment_id: ASSISTED_APPLICATION_PRICE_EXPERIMENT_ID,
      variant: context.price_variant,
      ...(typeof context.payment_option === 'string' ? { payment_option: context.payment_option } : {}),
    });
  }
}
