import type { Firestore } from 'firebase/firestore';
import { deriveAnalyticsPageContext } from './analyticsPageContext';
import { isNewsletterOptOutBinding } from './newsletterOptOut.mjs';
import {
 CONFIRMATION_METHODS,
 hasConfirmationProof,
 hasSubscriberCreationStamp,
} from './subscriberConsent.mjs';
import {
 GLOBAL_EMAIL_OPT_OUT_FIELDS,
 isAddressSuppressed,
 isGlobalEmailOptOut,
} from './emailSuppression.mjs';
import {
 consentLocale as toConsentLocale,
 consentSurfaceFor,
 registrationTermsProof,
 REGISTRATION_TERMS_CONSENT_BASIS,
 UNIFIED_EMAIL_CONSENT_PURPOSE,
} from './consentTexts';
import { reportCaughtError } from '@/services/errorReporter';
import { NEWSLETTER_SUBSCRIBED_KEY as LOCAL_SUBSCRIBED_KEY } from '@/services/newsletterCtaState';
import { FUNCTIONS_BASE } from './functionsBase';

// Canonical key shared via services/newsletterCtaState (#3529 dedup).

const GEO_CACHE_KEY = 'newsletter_geo_snapshot_v1';
const GEO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export type NewsletterPreferences = {
 exchangeRate?: boolean;
 traffic?: boolean;
 taxUpdates?: boolean;
 tips?: boolean;
 jobs?: boolean;
 tax?: boolean;
 general?: boolean;
 sanita?: boolean;
 finanza?: boolean;
 apprendistato?: boolean;
 stage?: boolean;
 lugano?: boolean;
 bellinzona?: boolean;
 mendrisio?: boolean;
 chiasso?: boolean;
};

export type NewsletterSubscriberStatus =
 | 'pending'
 | 'confirmed'
 /**
  * Explicit reactivation from a preferences surface. This is not double
  * opt-in confirmation: the HMAC/preferences-link writer records only the
  * reactivation stamp, while the authenticated SPA also records confirmation
  * stamps. Senders keep applying channel/opt-out suppression; proof remains
  * audit and confirmation-request data, not an ordinary-delivery gate.
  */
 | 'subscribed'
 | 'unsubscribed'
 | 'bounced'
 | 'complained'
 | 'suppressed'
 /**
  * The double opt-in was asked for three times, one day apart, and never
  * answered (#5692). Terminal and KEPT: the record is the proof of having
  * asked and stopped, and it is what makes the backlog measurable without
  * calling itself `pending` forever. Written by
  * scripts/newsletter-confirmation-followups.mjs, never by a browser.
  */
 | 'expired';

export type NewsletterSourceChannel =
 | 'popup'
 | 'job_gate'
 | 'lead_magnet'
 | 'tax_calendar'
 | 'auth_google'
 | 'auth_facebook'
 | 'chatbot'
 | 'newsletter_page'
 | 'weekly_digest'
 | 'post_calc_cta'
 | 'newsletter_email_link'
 | 'resubscribe_link'
 | 'unsubscribe_link'
 | 'offerwall'
 | 'web_app'
 | string;

export type NewsletterGeoSource = 'profile_municipality' | 'ip_lookup' | 'manual' | 'none';

export type NewsletterUtm = {
 // Fields must be string | null (never undefined) — Firestore rejects
 // undefined values inside nested maps with "Unsupported field value:
 // undefined (found in field source_utm.medium ...)".
 source?: string | null;
 medium?: string | null;
 campaign?: string | null;
 content?: string | null;
 term?: string | null;
};

export type NewsletterJobContext = {
 slug?: string | null;
 company?: string | null;
 title?: string | null;
 location?: string | null;
 category?: string | null;
 searchQuery?: string | null;
};

export type NewsletterGeoContext = {
 country?: string | null;
 region?: string | null;
 city?: string | null;
 source?: NewsletterGeoSource | null;
 capturedAt?: string | null;
};

export type NewsletterEventType =
 | 'subscribe_started'
 | 'subscribe_completed'
 | 'subscription_resubscribed'
 | 'confirm'
 | 'send'
 | 'delivered'
 | 'open'
 | 'click'
 | 'unsubscribe'
 | 'all_email_unsubscribe'
 | 'bounce'
 | 'complaint'
 | 'suppressed'
 /**
  * A sign-in whose registration write firestore.rules refused, recorded with
  * the same audit block as an accepted one instead of being retried with
  * other facts. Since the rules accept a verified owner's terms registration
  * whether or not the notice was on screen (owner decision of 2026-09-25),
  * what remains here is a login the rules cannot attribute to a verified
  * owner (a shell account, an unverified address). Between the deploys of
  * #9837 and of that rule it also recorded every login without a displayed
  * notice, with reason `firestore_rules_require_displayed_notice`.
  */
 | 'registration_refused';

export type NewsletterUpsertInput = {
 email: string;
 userId?: string | null;
 name?: string | null;
 source?: string | null;
 sourceChannel?: NewsletterSourceChannel | null;
 sourcePage?: string | null;
 sourceCta?: string | null;
 sourceComponent?: string | null;
 sourceRouteFamily?: string | null;
 locale?: string | null;
 signupLocale?: string | null;
 preferredLocale?: string | null;
 lastSeenLocale?: string | null;
 type?: string | null;
 leadMagnet?: string | null;
 preferences?: NewsletterPreferences | null;
 interests?: string[] | null;
 locationInterest?: string | null;
 sectorInterest?: string | null;
 sourceUtm?: NewsletterUtm | null;
 jobContext?: NewsletterJobContext | null;
 geo?: NewsletterGeoContext | null;
 isActive?: boolean;
 status?: NewsletterSubscriberStatus;
 metadata?: Record<string, any> | null;
 /**
  * Experiment arm of the capture (currently `jobgate-v7:<arm>`). Stored only
  * when this write creates the relationship; an existing value is never replaced.
  */
 variant?: string | null;
 /** GDPR consent proof fields (Art. 7 + Mailjet policy 1d) */
 consentGiven?: boolean;
 consentText?: string | null;
 consentMethod?: 'email_checkbox' | 'google_oauth' | 'linkedin_oauth' | 'facebook_oauth' | string;
 consentUserAgent?: string | null;
 /**
  * Version of the `consentText` formula (`services/consentTexts.ts`). The text
  * itself is stored verbatim; this only says WHICH revision it is, so a later
  * rewording is distinguishable instead of silently retroactive.
  */
 consentTextVersion?: string | null;
 /**
  * Was `consentText` actually rendered to the person at this gate? `false`
  * everywhere today — see the header of `services/consentTexts.ts`. Recorded
  * rather than assumed: a stored formula nobody saw must not read like one
  * they did.
  */
 consentTextDisplayed?: boolean;
 /** What the person physically did: authentication / typed_email_submit / email_link_click. */
 consentAct?: string | null;
 /** Purpose of the act; kept separate from the existing consent phrase. */
 consentPurpose?: string | null;
 /** The product basis recorded for the base relationship. */
 consentBasis?: string | null;
 /**
  * The surface the act happened on (`consent_origin`): `job_gate`,
  * `newsletter_popup`, `auth_one_tap`, … — see `consentSurfaceFor` in
  * services/consentTexts.ts. Omitted, it is derived from `sourceComponent`
  * and then from the source channel, so every registration names one.
  */
 consentOrigin?: string | null;
 /**
  * Locale of the notice the person read. Omitted, the stored sentence follows
  * the site locale — the one `<ConsentNotice>` renders in — and only then the
  * `locale` field, which several gates fill from `navigator.language`.
  */
 consentLocale?: string | null;
 /**
  * How this write confirms the address, when it does (`confirmation_method`,
  * see CONFIRMATION_METHODS in services/subscriberConsent.mjs), and where
  * (`confirmed_via_surface`). Written only by the write that stamps
  * `confirmed_at`, so a later login can never rewrite how an earlier
  * relationship was confirmed; the same pair goes into the audit event.
  * firestore.rules treat both as subscription state.
  */
 confirmationMethod?: string | null;
 confirmedViaSurface?: string | null;
 /**
  * Extra facts for the audit event of this act (for example One Tap's
  * `select_by`). Flat, primitive values only; never personal data.
  */
 consentAudit?: Record<string, string | number | boolean | null> | null;
 /** Whether this write is the automatic terms-based registration. */
 registrationTermsAccepted?: boolean;
 /** How the address was registered: typed email needs DOI; auth is verified. */
 registrationMethod?: 'email' | 'authenticated';
 /**
  * Network provenance of the consent, ALREADY TRUNCATED (/24 IPv4, /48 IPv6).
  *
  * The browser cannot see its own address, so this is normally absent on the
  * client write and stamped afterwards by the Cloud Function the signup path
  * already calls (`functions/index.js` → `newsletterSendConfirmation` /
  * `newsletterSendWelcome`), which reads `cf-connecting-ip` — the one header
  * an external caller cannot forge. The field is accepted here so there is a
  * single owner for the name and a server-side caller can write it inline.
  */
 consentIp?: string | null;
 /**
  * The caller asserts this write carries a DELIBERATE re-opt-in act by the
  * recipient — the only thing that may lift a recorded opt-out (see
  * `inferNewsletterSubscriptionState`). Never set it from an authentication
  * event: signing in is not consent to receive mail you already refused.
  */
  reconsent?: boolean;
 /**
  * The person completed a visible, terms-bearing subscription action. An
  * authenticated owner may reactivate immediately; an email-only action
  * starts a fresh DOI cycle instead of silently overriding the opt-out.
  */
 explicitConsentAction?: boolean;
 /** Clear a stop-all marker only with the same explicit email choice. */
 clearGlobalEmailStop?: boolean;
 /**
  * Skip the legacy double-opt-in request for a terms-based registration. A
  * deliberate `reconsent` keeps the DOI flow and is never skipped.
  */
 skipConfirmationEmail?: boolean;
 /**
  * This is an access-link request, not a request to rewrite an existing
  * relationship. When the address already has an active subscription, the
  * anonymous prompt must read its state and leave the consent/state record
  * untouched; Firestore rules deliberately reject that rewrite.
  */
 accessOnly?: boolean;
 /**
  * How the last-touch attribution fields (`source_page`, `source_cta`,
  * `source_component`, `source_route_family`) merge with an existing row.
  * `overwrite` (default) is a real touch: the input replaces them. `fill`
  * is a background reconciliation (session restore, login without a
  * surface context): it only fills fields the row does not have yet, so a
  * login never erases the box that actually produced the signup. First-touch
  * `source` / `source_channel` are unaffected by either mode.
  */
 attributionMode?: 'overwrite' | 'fill';
};

/**
 * True for a stored row that no subscription write has ever touched: no
 * creation stamp and no source channel (e.g. only the auth profile fields).
 * The first capture on it is its real creation.
 *
 * `status` is NOT evidence of a capture, which is why it is not read here:
 * the unsubscribe writers (SPA link and Cloud Function), the bounce/complaint
 * webhooks and the account-deletion tombstone all write one on rows that were
 * never captured. Measured 2026-09-25: a profile row from May, reached by the
 * weekly of 17/09 and unsubscribed from it (`status: 'unsubscribed'`, no
 * channel), was first captured from the job gate on 25/09 and got no
 * `created_at`. Every capture writes `source_channel` (normalizeSourceChannel
 * never returns an empty channel), so the channel is the marker.
 */
export function isUncapturedSubscriberRow(existing: Record<string, any> | undefined): boolean {
 if (!existing) return false;
 if (hasSubscriberCreationStamp(existing)) return false;
 return !sanitizeString(existing.source_channel);
}

export type SourceAttributionFields = {
 source_page: string | null;
 source_cta: string | null;
 source_component: string | null;
 source_route_family: string | null;
};

/**
 * Merge the last-touch attribution of an upsert with the stored row.
 *
 * Overwrite: the page and its route family travel together — a new page
 * without an explicit family takes the family derived from that page
 * (`resolved`), not the stale family of an earlier touch.
 */
export function mergeSourceAttribution(
 input: Pick<NewsletterUpsertInput, 'sourcePage' | 'sourceCta' | 'sourceComponent' | 'sourceRouteFamily' | 'attributionMode'>,
 existing: Record<string, any> | undefined,
 resolved: { sourcePage: string | null; sourceRouteFamily: string | null },
): SourceAttributionFields {
 const inputPage = sanitizeString(input.sourcePage);
 const inputCta = sanitizeString(input.sourceCta);
 const inputComponent = sanitizeString(input.sourceComponent);
 const inputRouteFamily = sanitizeString(input.sourceRouteFamily);
 const existingPage = sanitizeString(existing?.source_page);
 const existingCta = sanitizeString(existing?.source_cta);
 const existingComponent = sanitizeString(existing?.source_component);
 const existingRouteFamily = sanitizeString(existing?.source_route_family);
 const resolvedPage = sanitizeString(resolved.sourcePage);
 const resolvedRouteFamily = sanitizeString(resolved.sourceRouteFamily);
 if (input.attributionMode === 'fill') {
  return {
   source_page: existingPage || inputPage || resolvedPage,
   source_cta: existingCta || inputCta,
   source_component: existingComponent || inputComponent,
   source_route_family: existingRouteFamily || inputRouteFamily || resolvedRouteFamily,
  };
 }
 return {
  source_page: inputPage || existingPage || resolvedPage,
  source_cta: inputCta || existingCta,
  source_component: inputComponent || existingComponent,
  source_route_family: inputRouteFamily
   || (inputPage ? resolvedRouteFamily : null)
   || existingRouteFamily
   || resolvedRouteFamily,
 };
}

/**
 * The shared registration write used by alert and feature gates.
 *
 * A job/company/saved-item action may be the visible trigger, but it must still
 * create the same email relationship as the newsletter form. Keeping this
 * input small prevents alert services from inventing their own consent fields;
 * `upsertUnifiedEmailSubscriber` supplies the canonical terms-based relationship.
 */
export type UnifiedEmailConsentInput = {
  email: string;
  userId?: string | null;
  name?: string | null;
  source?: string | null;
  sourceChannel?: NewsletterSourceChannel | null;
  sourcePage?: string | null;
  sourceCta?: string | null;
  sourceComponent?: string | null;
  sourceRouteFamily?: string | null;
  locale?: string | null;
  jobContext?: NewsletterJobContext | null;
  /** Experiment arm of a visible auth-gate capture. */
  variant?: string | null;
  /** Typed email starts pending; an authenticated provider can confirm now. */
  registrationMethod?: 'email' | 'authenticated';
  /** This wrapper is used by visible feature/subscription actions. */
  explicitConsentAction?: boolean;
  /** The caller only needs an access link when an active relationship exists. */
  accessOnly?: boolean;
};

export type NewsletterEventInput = {
 email: string;
 userId?: string | null;
 eventType: NewsletterEventType;
 campaignId?: string | null;
 messageId?: string | null;
 variant?: string | null;
 sectionId?: string | null;
 sourceLocale?: string | null;
 sourcePage?: string | null;
 sourceCta?: string | null;
 sourceChannel?: NewsletterSourceChannel | null;
 linkUrl?: string | null;
 linkLabel?: string | null;
 targetUrl?: string | null;
 jobSlug?: string | null;
 jobSearchQuery?: string | null;
 geoCountry?: string | null;
 metadata?: Record<string, any> | null;
 /**
  * WHICH credential authorised the act, for the `unsubscribe` event only
  * (#5719's field, extended to this writer — see
  * `unsubscribeNewsletterSubscriber`). `'autologin_code'` | `'email_token'` |
  * `'legacy_auth_token'`; anything else is read as "no opinion" by
  * scripts/lib/unsubscribeCredentialMetrics.mjs.
  */
 credential?: string | null;
};

export type NewsletterDeliveryInput = {
 email: string;
 campaignId: string;
 messageId?: string | null;
 variant?: string | null;
 locale?: string | null;
 status?: NewsletterEventType | null;
 sectionId?: string | null;
 clickedLink?: string | null;
 clickedLabel?: string | null;
};

const DEFAULT_PREFERENCES: NewsletterPreferences = {
 exchangeRate: true,
 traffic: true,
 taxUpdates: true,
 tips: false,
};

/**
 * Build the one canonical subscription write for an email-related feature.
 *
 * The alert itself is not the registration record. This payload creates/updates
 * the central communications document under the registration terms, enables
 * both the newsletter and jobs categories, and lets the source channel provide
 * the initial alert criteria. Third-party advertising is part of this same
 * terms-based activation; the preference centre can turn that category off.
 */
export function unifiedEmailConsentInput(input: UnifiedEmailConsentInput): NewsletterUpsertInput {
  const locale = input.locale || 'it';
  const registrationMethod = input.registrationMethod || (input.userId ? 'authenticated' : 'email');
  const authenticated = registrationMethod === 'authenticated';
  // Every caller of this wrapper is an explicit feature/subscription action.
  // Keep an opt-out safe by default for any future background caller: it must
  // opt out of this behavior deliberately rather than inheriting it silently.
  const explicitConsentAction = input.explicitConsentAction !== false;
  return {
    email: input.email,
    userId: input.userId || null,
    name: input.name || null,
    source: input.source || 'unified_email_gate',
    sourceChannel: input.sourceChannel || 'web_app',
    sourcePage: input.sourcePage || null,
    sourceCta: input.sourceCta || null,
    sourceComponent: input.sourceComponent || null,
    sourceRouteFamily: input.sourceRouteFamily || null,
    locale,
    preferences: { ...DEFAULT_PREFERENCES, jobs: true },
    status: authenticated ? 'confirmed' : 'pending',
    isActive: authenticated,
    jobContext: input.jobContext || null,
    ...(input.variant ? { variant: input.variant } : {}),
    // This is the base relationship created by registering for a site
    // feature. It is governed by the registration terms, not a second
    // checkbox. Typed email still needs the link that proves possession of
    // the address; a verified authentication provider can confirm directly.
    registrationTermsAccepted: true,
    skipConfirmationEmail: authenticated,
    consentGiven: true,
    consentBasis: REGISTRATION_TERMS_CONSENT_BASIS,
    consentPurpose: UNIFIED_EMAIL_CONSENT_PURPOSE,
    explicitConsentAction,
    ...registrationTermsProof(locale, true),
    ...(input.accessOnly ? { accessOnly: true } : {}),
  };
}

const COMPANY_FOLLOW_ONLY_PREFERENCES: NewsletterPreferences = {
 exchangeRate: false,
 traffic: false,
 taxUpdates: false,
 tips: false,
 jobs: false,
 tax: false,
 general: false,
 sanita: false,
 finanza: false,
 apprendistato: false,
 stage: false,
 lugano: false,
 bellinzona: false,
 mendrisio: false,
 chiasso: false,
};

// The exact `company_follow_button` channel remains a compatibility boundary
// for historical company-only captures. Live CompanyFollow UI uses the
// unified channel, but it still needs the pending-follow bookkeeping so the
// DOI confirmation can replay the parked intent into a CompanyAlert.
const COMPANY_FOLLOW_SOURCE_CHANNELS = new Set([
 'company_follow_button',
 'company_follow_unified',
]);

const CONFIRMED_NEWSLETTER_SOURCES = new Set([
 'signup',
 'auth_google',
 'auth_facebook',
 'auth_linkedin',
 'chatbot_google',
 'chatbot_facebook',
 'job_board_auth',
 'job_gate',
 'tax_calendar_google',
 'tax_calendar_facebook',
 'resubscribe_link',
 'newsletter_email_link',
]);
const ACTIVE_STATUS_EVENT_MAP: Partial<Record<NewsletterEventType, NewsletterSubscriberStatus>> = {
 delivered: 'confirmed',
 open: 'confirmed',
 click: 'confirmed',
 unsubscribe: 'unsubscribed',
 bounce: 'bounced',
 complaint: 'complained',
 suppressed: 'suppressed',
};

function nowIso(): string {
 return new Date().toISOString();
}

function sanitizeString(value: unknown): string | null {
 const normalized = String(value || '').trim();
 return normalized || null;
}

const AUDIT_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * Caller-supplied audit facts: flat primitives under token keys, strings
 * capped. Anything else is dropped rather than stored, because this block is
 * written into an append-only log that nobody can correct afterwards.
 */
function sanitizeConsentAudit(
 raw: NewsletterUpsertInput['consentAudit'],
): Record<string, string | number | boolean | null> {
 const out: Record<string, string | number | boolean | null> = {};
 if (!raw || typeof raw !== 'object') return out;
 for (const [key, value] of Object.entries(raw)) {
  if (!AUDIT_KEY_RE.test(key)) continue;
  if (value === null || typeof value === 'boolean') out[key] = value;
  else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  else if (typeof value === 'string') out[key] = value.slice(0, 80);
 }
 return out;
}

/** Pathname only: a query string can carry an address or an autologin code. */
function consentPagePath(value: unknown): string | null {
 const raw = sanitizeString(value);
 if (!raw) return null;
 try {
  return new URL(raw, 'https://frontaliereticino.ch').pathname || null;
 } catch {
  return null;
 }
}

function isPermissionDenied(err: unknown): boolean {
 return (err as { code?: unknown } | null)?.code === 'permission-denied';
}

function dedupeStrings(values: Array<string | null | undefined>): string[] {
 const seen = new Set<string>();
 const out: string[] = [];
 for (const value of values) {
 const normalized = sanitizeString(value);
 if (!normalized) continue;
 if (seen.has(normalized)) continue;
 seen.add(normalized);
 out.push(normalized);
 }
 return out;
}

function defaultPreferences(prefs?: NewsletterPreferences | null): NewsletterPreferences {
 return {
 ...DEFAULT_PREFERENCES,
 ...(prefs || {}),
 };
}

function normalizeSourceChannel(input: NewsletterUpsertInput): NewsletterSourceChannel {
 const explicit = sanitizeString(input.sourceChannel)?.toLowerCase();
 if (explicit) return explicit;

 const source = sanitizeString(input.source)?.toLowerCase() || 'web_app';
 if (source.includes('google')) return 'auth_google';
 if (source.includes('facebook')) return 'auth_facebook';
 if (source.startsWith('tax_calendar')) return 'tax_calendar';
 if (source.startsWith('lead_magnet')) return 'lead_magnet';
 if (source.startsWith('chatbot')) return 'chatbot';
 if (source.includes('job')) return 'job_gate';
 if (source.includes('popup')) return 'popup';
 if (source.includes('weekly_digest')) return 'weekly_digest';
 if (source.includes('post_calc')) return 'post_calc_cta';
 if (source.includes('newsletter_email_link')) return 'newsletter_email_link';
 if (source.includes('resubscribe')) return 'resubscribe_link';
 if (source.includes('unsubscribe')) return 'unsubscribe_link';
 return source;
}

const AUTHENTICATED_REGISTRATION_CHANNELS = new Set([
 'auth_google',
 'auth_facebook',
 'auth_linkedin',
]);

/**
 * A verified provider session can confirm the base relationship immediately;
 * a bare address cannot. Keep this decision explicit so a source label alone
 * never accidentally turns an email-only form into a confirmed subscriber.
 */
function isAuthenticatedRegistration(input: NewsletterUpsertInput): boolean {
 if (input.registrationMethod !== undefined) return input.registrationMethod === 'authenticated';
 if (input.userId) return true;
 const channel = normalizeSourceChannel(input);
 return AUTHENTICATED_REGISTRATION_CHANNELS.has(channel)
  || channel.startsWith('auth_');
}

/**
 * The explicit event that ends the company-follow-only purpose.
 *
 * A company-follow capture may carry a preference-shaped payload because it
 * shares the capture contract with newsletter forms, but that payload is not
 * a newsletter opt-in. A non-follow capture that selects at least one
 * newsletter preference, asserts affirmative consent, or carries an explicit
 * re-consent is the writer that changes the purpose; every other write
 * preserves the prior purpose.
 */
function isExplicitNewsletterOptInCapture(
 input: NewsletterUpsertInput,
 sourceChannel: NewsletterSourceChannel,
): boolean {
 // The current registration model is unified even when an older caller still
 // uses the historical button channel. Keep the legacy company-only behavior
 // only for writes that do not carry the new registration basis.
 if (input.registrationTermsAccepted === true) return true;
 if (sourceChannel === 'company_follow_button') return false;
 return (
  (input.preferences !== undefined
   && input.preferences !== null
   && Object.values(input.preferences).some((value) => value === true))
  || input.consentGiven === true
  || input.reconsent === true
 );
}

function resolveCompanyFollowOnlyPurpose(
 input: NewsletterUpsertInput,
 sourceChannel: NewsletterSourceChannel,
 hasExistingSubscriber: boolean,
 existingCompanyFollowOnly: boolean,
): boolean {
 if (sourceChannel === 'company_follow_button') {
  return input.registrationTermsAccepted === true
   ? false
   : (!hasExistingSubscriber || existingCompanyFollowOnly);
 }
 if (isExplicitNewsletterOptInCapture(input, sourceChannel)) return false;
 return existingCompanyFollowOnly;
}

function carriesDisplayedNewsletterConsent(input: NewsletterUpsertInput): boolean {
 return input.consentTextDisplayed === true
  && Boolean(sanitizeString(input.consentText))
  && Boolean(sanitizeString(input.consentAct))
  && Boolean(sanitizeString(input.consentMethod));
}

function hasStoredVisibleNewsletterConsent(input: Record<string, any> | undefined): boolean {
 if (!input) return false;
 return input.registration_terms_accepted === true
  && input.consent_basis === REGISTRATION_TERMS_CONSENT_BASIS
  && typeof input.consent_text === 'string'
  && input.consent_text.trim() !== ''
  && input.consent_text_displayed === true
  && typeof input.consent_act === 'string'
  && input.consent_act.trim() !== ''
  && typeof input.consent_method === 'string'
  && input.consent_method.trim() !== '';
}

function parseUtmFromWindow(): NewsletterUtm | null {
 if (typeof window === 'undefined') return null;
 try {
 const url = new URL(window.location.href);
 const params = url.searchParams;
 const source = sanitizeString(params.get('utm_source'));
 const medium = sanitizeString(params.get('utm_medium'));
 const campaign = sanitizeString(params.get('utm_campaign'));
 const content = sanitizeString(params.get('utm_content'));
 const term = sanitizeString(params.get('utm_term'));
 if (!source && !medium && !campaign && !content && !term) return null;
 // Firestore rejects `undefined` field values inside nested maps with
 // `setDoc() called with invalid data. Unsupported field value: undefined
 // (found in field source_utm.medium ...)`. When a URL ships only a subset
 // of UTM parameters (common — e.g. perplexity referrals send just
 // `?utm_source=perplexity`), the missing dimensions MUST be `null`, not
 // `undefined`, or every One Tap subscriber write fails after sign-in.
 // 2026-05-18 PostHog triage: ranked as the highest-volume actionable error
 // in `auth.persistOneTapSubscriber`.
 return {
 source: source ?? null,
 medium: medium ?? null,
 campaign: campaign ?? null,
 content: content ?? null,
 term: term ?? null,
 };
 } catch {
 return null;
 }
}

function inferPageContext(sourcePage?: string | null, routeFamily?: string | null): { page: string | null; routeFamily: string | null } {
 const explicitPage = sanitizeString(sourcePage);
 const explicitRouteFamily = sanitizeString(routeFamily);
 if (typeof window === 'undefined') {
 return { page: explicitPage, routeFamily: explicitRouteFamily };
 }
 const path = explicitPage || `${window.location.pathname}${window.location.search}${window.location.hash}`;
 const derived = deriveAnalyticsPageContext(path);
 return {
 page: path,
 routeFamily: explicitRouteFamily || sanitizeString(derived.routeFamily),
 };
}

async function getNewsletterGeoSnapshot(): Promise<NewsletterGeoContext | null> {
 if (typeof window === 'undefined') return null;
 try {
 const cached = window.localStorage.getItem(GEO_CACHE_KEY);
 if (cached) {
 const parsed = JSON.parse(cached);
 if (parsed?.timestamp && Date.now() - Number(parsed.timestamp) < GEO_CACHE_TTL_MS && parsed?.data) {
 return parsed.data as NewsletterGeoContext;
 }
 }
 } catch {
 // ignore cache read issues
 }

 // Client-side IP lookup is disabled to avoid shipping third-party API keys.
 return null;
}

/** The site's active locale (it/en/de/fr), or null when i18n is unavailable. */
async function readSiteLocale(): Promise<string | null> {
 try {
 const { getLocale } = await import('@/services/i18n');
 return getLocale(); // 'it' | 'en' | 'de' | 'fr'
 } catch {
 return null;
 }
}

async function resolveCaptureDefaults(input: NewsletterUpsertInput) {
 const { page, routeFamily } = inferPageContext(input.sourcePage, input.sourceRouteFamily);

 // Use the site's active locale (it/en/de/fr) rather than navigator.language
 const siteLocale = await readSiteLocale();

 const locale = sanitizeString(input.locale || input.signupLocale || input.preferredLocale)
 || siteLocale || 'it';
 const sourceUtm = input.sourceUtm || parseUtmFromWindow();
 const geo = input.geo || (await getNewsletterGeoSnapshot());
 return {
 sourceChannel: normalizeSourceChannel(input),
 sourcePage: page,
 sourceRouteFamily: routeFamily,
 locale,
 signupLocale: sanitizeString(input.signupLocale) || locale,
 preferredLocale: sanitizeString(input.preferredLocale) || locale,
 lastSeenLocale: sanitizeString(input.lastSeenLocale) || locale,
 sourceUtm,
 geo,
 };
}

export function normalizeNewsletterEmail(raw: string): string {
 return String(raw || '').trim().toLowerCase();
}

/**
 * Is a recorded opt-out still binding on this document?
 *
 * Re-exported rather than defined here since #5711: the same question is asked
 * by the Node senders (scripts/send-newsletter.mjs, scripts/send-onboarding-drip.mjs)
 * and by the Cloud Function's `get_full_status`, and the answer changed shape —
 * an opt-out stamp is no longer deleted by a re-subscription, so "stamp present"
 * stopped being the whole rule. Three copies of a rule that just changed is how
 * the two spellings of #5673 drifted apart in the first place.
 *
 * The definition, the supersession rule and the reasoning live in
 * services/newsletterOptOut.mjs.
 */
export { isNewsletterOptOutBinding };

/**
 * The ONLY signals that may lift an ordinary recorded opt-out.
 *
 * `resubscribe_link` is the win-back / "riattiva" click — the recipient
 * deliberately asked to come back. `reconsent` is the explicit DOI escape
 * hatch for an email-only caller. An `explicitConsentAction` from a verified
 * authenticated owner is the in-app equivalent: the owner pressed a visible
 * terms-bearing subscription control. Everything else, INCLUDING every
 * `CONFIRMED_NEWSLETTER_SOURCES` entry, is an authentication or access link:
 * neither is consent to resume mail the recipient refused.
 * An `account_deleted_at` marker is different: it records account cleanup, not
 * a newsletter opt-out, and a new signup is allowed to start a new account
 * cycle through any supported channel.
 */
function isExplicitNewsletterReOptIn(input: NewsletterUpsertInput): boolean {
 if (input.reconsent === true) return true;
 if (input.explicitConsentAction === true && isAuthenticatedRegistration(input)) return true;
 return normalizeSourceChannel(input) === 'resubscribe_link';
}

/**
 * The single tombstone predicate shared by inference, preflight reads and the
 * authenticated preferences surface. Keeping the two persisted spellings
 * here prevents one reader from treating a deleted Auth lifecycle as an
 * opt-out while another reader offers the re-registration toggle.
 */
export function isAccountDeletedSubscriber(existing: Record<string, any> | undefined): boolean {
 const doc = existing || {};
 return Boolean(
 doc.account_deleted_at
 || String(doc.status || '').trim().toLowerCase() === 'account_deleted',
 );
}

/**
 * A new registration may reuse an address whose former Auth account was
 * deleted. This deliberately covers every signup shape: typed email, OAuth,
 * One Tap, job gates, confirmation links and autologin. Suppression statuses
 * remain excluded because they are delivery signals, not registration input.
 */
function isAccountDeletionReRegistration(
 input: NewsletterUpsertInput,
 existing: Record<string, any> | undefined,
): boolean {
 const requestedStatus = String(input.status || '').trim().toLowerCase();
 return Boolean(
 isAccountDeletedSubscriber(existing)
 && !['unsubscribed', 'bounced', 'complained', 'suppressed', 'expired', 'inactive'].includes(requestedStatus),
 );
}

/**
 * Which half of the status vocabulary a write belongs to.
 *
 * `subscription` — states on the subscription side of the post-filter. They
 * are the only statuses that a (re)subscription write may land on. This
 * classification does not itself suppress mail: senders apply their channel
 * status and opt-out rules, while DOI proof remains confirmation/audit data.
 * `subscribed` is an activity state, not a second delivery gate.
 *
 * `suppression` — an opt-out, or an address-level signal a webhook reports
 * (hard bounce / spam complaint / provider blocklist). Every one of them is at
 * least as restrictive as the opt-out itself, which is why they pass through
 * the post-filter byte-identically: `functions/src/lib/emailSuppression.js`
 * holds exactly this half in `NEWSLETTER_EXCLUDED_STATUSES` (plus `inactive`,
 * a sunset state no writer on this path can produce), and the correspondence
 * is asserted in tests/newsletter-unsubscribe-integrity.test.ts rather than
 * duplicated here — the client bundle has no reason to import a Cloud
 * Functions module.
 *
 * Typed as a total `Record` on purpose: adding a status to
 * `NewsletterSubscriberStatus` fails the build until it is classified, so the
 * post-filter can never silently acquire a blind spot the way it had one for
 * `pending`.
 */
export type NewsletterSubscriberStatusKind = 'subscription' | 'suppression';

export const NEWSLETTER_STATUS_KIND: Record<NewsletterSubscriberStatus, NewsletterSubscriberStatusKind> = {
 pending: 'subscription',
 confirmed: 'subscription',
 // Explicit reactivation is not a suppression, but its status alone is not
 // double-opt-in proof and must not be promoted to `confirmed` here.
 subscribed: 'subscription',
 unsubscribed: 'suppression',
 bounced: 'suppression',
 complained: 'suppression',
 suppressed: 'suppression',
 // Not "we may mail this person" — the opposite: we asked three times and
 // stopped (#5692). Classified here so an explicit `expired` write passes the
 // post-filter byte-identically, the way every other suppression does; a fresh
 // signup on such a document still infers `pending` and starts a new cycle,
 // because that path never passes `status` explicitly.
 expired: 'suppression',
};

export function inferNewsletterSubscriptionState(
 input: NewsletterUpsertInput,
 existing: Record<string, any> | undefined,
): { status: NewsletterSubscriberStatus; isActive: boolean } {
 // An account-deletion tombstone starts a new Auth lifecycle. Ignore stale
 // subscription fields on that document before inferring the new registration;
 // otherwise `status: subscribed`/`active: true` can win over the new channel.
 if (isAccountDeletionReRegistration(input, existing)) {
 return inferSubscriptionStateIgnoringOptOut(input, undefined);
 }

 const inferred = inferSubscriptionStateIgnoringOptOut(input, existing);

 // ── The opt-out is binding against EVERY write path (#5672) ───────────────
 //
 // Applied as a post-filter, and deliberately so: it never invents a state,
 // it declines a SUBSCRIPTION. A suppression write — the opt-out itself, or
 // the `bounced`/`complained`/`suppressed` a webhook reports about the
 // mailbox — passes through byte-identically, so no webhook or suppression
 // path changes.
 //
 // The gate used to be `if (!inferred.isActive) return inferred`, and that is
 // the defect #5734 measured: it guards on ACTIVITY while the protection
 // lives in the STATUS. An anonymous signup against an opt-out infers
 // `{ status: 'pending', isActive: false }` — inactive, so it returned there
 // and the preservation below was unreachable — and `pending` protects LESS
 // than `unsubscribed`: it is absent from NEWSLETTER_EXCLUDED_STATUSES, so
 // scripts/send-daily-brief.mjs stops excluding the recipient and used to fall
 // back to `hasConfirmationProof`, which an old `confirmed_at` satisfies. The
 // post-filter must never hand back a status less protective than the one on
 // the document; keying on the status vocabulary instead of on `isActive` is
 // what makes that true by construction.
 //
 // The ring it closes: unsubscribe → click any link in any old email → the
 // never-expiring `ac` autologin code signs the reader in → App.tsx's
 // auto-subscribe effect fires → `upsertNewsletterSubscriber(..., 'signup')`
 // → `confirmed`/active again. Measured 2026-08-12: 186 opt-outs resurrected
 // with no action by the recipient, 49 of whom received that day's brief.
 //
 // NOTE for anyone tempted to add `confirmed_at > unsubscribed_at`
 // supersession here, the way scripts/lib/suppressionDecay.mjs has it: those
 // 186 documents ALL carry a `confirmed_at` newer than their opt-out, because
 // the resurrection wrote one (`status === 'confirmed' && !wasConfirmed`
 // below). Such a rule would exempt exactly the cohort this guard exists for.
 // Only `resubscribe_link`, `reconsent`, or a verified owner's explicit
 // subscription action lift an ordinary opt-out. An account-deletion tombstone
 // is a separate lifecycle marker and is lifted by the new registration
 // itself, regardless of its channel.
 //
 // Fail-closed on an unrecognised status: only a KNOWN suppression status is
 // waved through, so a caller passing something outside the union is treated
 // as a subscription attempt and declined.
 // Keep the newly-added member explicit in the total-map lookup: the full
 // typecheck must resolve `NEWSLETTER_STATUS_KIND['subscribed']`, not just
 // accept an unexamined indexed access over the union.
 const inferredKind = inferred.status === 'subscribed'
  ? NEWSLETTER_STATUS_KIND['subscribed']
  : NEWSLETTER_STATUS_KIND[inferred.status];
 if (inferredKind === 'suppression') return inferred;
 const optOutBinding = isNewsletterOptOutBinding(existing);
 if (!optOutBinding) return inferred;

 // A visible action by the verified owner is the one new opt-in signal that
 // may lift a recorded unsubscribe. The status becomes `subscribed` so the
 // Firestore rule can distinguish this transition from the old silent-auth
 // `confirmed` resurrection ring. Hard provider/address suppressions remain
 // untouched because this branch is reached only for a human opt-out.
 if (
  input.explicitConsentAction === true
  && isAuthenticatedRegistration(input)
  && !isAddressSuppressed(existing?.status)
 ) {
  return { status: 'subscribed', isActive: true };
 }

 // An email-only click is explicit intent, but it does not prove possession
 // of the address. It is promoted to a fresh DOI cycle by the capture writer.
 if (input.explicitConsentAction === true && input.reconsent !== true) {
  return { status: 'pending', isActive: false };
 }

 // A public form may express a new wish to come back, but it cannot prove
 // possession of the address. Keep the record pending and make the server send
 // a fresh DOI link; only that link may lift the old opt-out. Previously this
 // branch returned `confirmed` immediately for `reconsent: true`, which made a
 // typed address sufficient to resume marketing mail on a document that had
 // explicitly opted out.
 if (input.reconsent === true) return { status: 'pending', isActive: false };

 if (isExplicitNewsletterReOptIn(input)) return inferred;

 // Preserve what the document already says rather than inventing a state.
 // The one correction made is on `isActive`, and only in the direction the
 // opt-out demands: the 281 documents measured as `status: 'unsubscribed'`
 // yet still active are repaired on their next write instead of being
 // carried forward.
 //
 // `isActive: false` UNCONDITIONALLY, which is the other half of #5733. The
 // correction used to be spelled `existingStatus === 'unsubscribed' ? false
 // : existingActive`, and that test is strictly narrower than the one that
 // got us here: `isNewsletterOptOutBinding` also binds on a stamp under
 // either spelling, so `{ status: 'confirmed', isActive: true,
 // unsubscribedAt: X }` — the shape the pre-#5673 SPA unsubscribe left on 458
 // documents — reached this line and was handed back ACTIVE. Two predicates
 // that answer the same question must not disagree; the divergence, not
 // either side of it, was the defect.
 const existingStatus = typeof existing?.status === 'string'
 ? (existing.status as NewsletterSubscriberStatus)
 : 'unsubscribed';
 return { status: existingStatus, isActive: false };
}

function inferSubscriptionStateIgnoringOptOut(
 input: NewsletterUpsertInput,
 existing: Record<string, any> | undefined,
): { status: NewsletterSubscriberStatus; isActive: boolean } {
 const explicitStatus = input.status;
 const explicitIsActive = input.isActive;

 // A fresh DOI request must not downgrade a subscriber who already has valid
 // confirmation proof. Legacy active rows are also preserved: they predate
 // the terms marker, so a later feature gate must not turn an already-active
 // relationship into a new pending cycle merely because the caller supplies
 // the old `status: 'pending'` shape. Only a current terms-based row that is
 // already known to need proof can be returned to DOI here.
 const existingIsConfirmed = existing?.status === 'confirmed'
  || existing?.isActive === true
  || existing?.active === true
  || hasConfirmationProof(existing);
 const requestsPendingDoi = input.reconsent === true
  || (explicitStatus === 'pending' && explicitIsActive === false);
 if (existingIsConfirmed && requestsPendingDoi) {
  if (
   hasConfirmationProof(existing)
   || (existing?.registration_terms_accepted !== true && input.registrationMethod !== 'email')
   || !carriesDisplayedNewsletterConsent(input)
  ) {
   return { status: 'confirmed', isActive: true };
  }
  return { status: 'pending', isActive: false };
 }

 // `subscribed` is written by the reactivation paths with active flags, but
 // those flags answer activity, not double-opt-in proof. Preserve the named
 // reactivation state unless a caller explicitly supplies another status.
 if (existing?.status === 'subscribed' && !explicitStatus) {
 return {
 status: 'subscribed',
 isActive: explicitIsActive ?? (existing?.isActive === true || existing?.active === true),
 };
 }
 if (explicitStatus || explicitIsActive !== undefined) {
 return {
 status: explicitStatus || (explicitIsActive ? 'confirmed' : 'pending'),
 isActive: explicitIsActive ?? (explicitStatus === 'confirmed' || explicitStatus === 'subscribed'),
 };
 }

 if (existing?.status === 'confirmed' || existing?.isActive === true || existing?.active === true) {
 return { status: 'confirmed', isActive: true };
 }

 // Acquisition provenance is not confirmation proof. A caller must state an
 // explicit status/activity transition when it needs to distinguish a new
 // relationship from a reactivation. A new address may remain `pending` for
 // DOI/audit purposes, but ordinary delivery does not wait for that proof.
 return { status: 'pending', isActive: false };
}

/**
 * Reads the recipient's REAL state to answer "may we (re)subscribe them?".
 *
 * Exists because the auto-subscribe-on-sign-in effect was guarded by a
 * localStorage flag alone — client-side, clearable, and cleared by the
 * unsubscribe handler itself, so the guard was always open for exactly the
 * people it had to protect.
 *
 * FAIL-CLOSED on a read error: the same `getDoc` runs inside
 * `captureNewsletterSubscriber`, so a failure here means the upsert would
 * fail too. The cost of a false positive is one missed auto-subscribe; the
 * cost of a false negative is mailing someone who opted out.
 */
export async function isNewsletterOptedOut(db: Firestore, email: string): Promise<boolean> {
 const normalized = normalizeNewsletterEmail(email);
 if (!normalized || !normalized.includes('@')) return false;
 try {
 const { collection, doc, getDoc } = await import('firebase/firestore');
 const snap = await getDoc(doc(collection(db, 'newsletter_subscribers'), normalized));
 if (!snap.exists()) return false;
 const data = snap.data() || {};
 // Account deletion is a lifecycle tombstone, not a permanent newsletter
 // opt-out. A subsequent registration is allowed to clear it through the
 // normal upsert path, including OAuth and autologin callers.
 if (isAccountDeletedSubscriber(data)) {
 return false;
 }
 return isNewsletterOptOutBinding(data);
 } catch (err) {
 // Reported, not swallowed. `true` here and `true` for a real opt-out are
 // the same value and the same silence, so without this line a Firestore
 // outage or a rules change would suppress every auto-subscribe on the
 // site and look exactly like a quiet week — the failure mode of a
 // fail-closed default is that it is invisible while it is wrong. The
 // decision stays fail-closed; only its cause becomes visible.
 reportCaughtError(err, 'newsletter.optOutCheckUnavailable');
 return true;
 }
}

/**
 * True only for the account-lifecycle tombstone left by Auth deletion.
 *
 * Auth sign-in effects may have a stale local `newsletter_subscribed` flag
 * from a previous lifecycle (for example after the account was deleted on a
 * different device). They must still perform one server check so that a
 * tombstoned address can start a new registration cycle. Read failures return
 * false deliberately: callers use this predicate only to decide whether to
 * bypass that local fast path, and a failed read must never cause a write.
 */
export async function isNewsletterAccountDeleted(db: Firestore, email: string): Promise<boolean> {
 const normalized = normalizeNewsletterEmail(email);
 if (!normalized || !normalized.includes('@')) return false;
 try {
 const { collection, doc, getDoc } = await import('firebase/firestore');
 const snap = await getDoc(doc(collection(db, 'newsletter_subscribers'), normalized));
 if (!snap.exists()) return false;
 const data = snap.data() || {};
 return isAccountDeletedSubscriber(data);
 } catch (err) {
 reportCaughtError(err, 'newsletter.accountDeletionCheckUnavailable');
 return false;
 }
}

/**
 * The canonical field set an unsubscribe leaves on the subscriber document.
 *
 * Single definition on purpose: the SPA footer link and the RFC 8058 one-click
 * Cloud Function are two writers of the same fact, and until #5673 they wrote
 * different things — the SPA `unsubscribedAt` and no event, the function
 * `unsubscribed_at` plus an `unsubscribe` event. Everything that has to
 * RESPECT an opt-out (scripts/lib/suppressionDecay.mjs,
 * scripts/lib/mailtrapSuspensionClassify.mjs, scripts/send-newsletter.mjs)
 * reads the snake_case stamp, so the SPA path was invisible to all of them and
 * `restore-mailtrap-suspension-suppressions.mjs` put those people back to
 * `confirmed`.
 *
 * BOTH spellings are written: snake_case is what the scripts read, camelCase
 * keeps the 458 historic documents and every existing camelCase reader working
 * without a data migration.
 */
function buildNewsletterUnsubscribeFields(
 email: string,
 occurredAtIso: string,
 sourceChannel = 'unsubscribe_link',
): Record<string, any> {
 return {
 email,
 status: 'unsubscribed' as NewsletterSubscriberStatus,
 isActive: false,
 active: false,
 source: sourceChannel,
 unsubscribed_at: occurredAtIso,
 unsubscribedAt: occurredAtIso,
 updated_at: occurredAtIso,
 updatedAt: occurredAtIso,
 };
}

/**
 * SPA unsubscribe writer (the "Disiscriviti" link in the email body).
 *
 * Extracted out of App.tsx so the client half of the client↔scripts contract
 * finally HAS an import form: it was a contract nothing could reference, which
 * is why no guard noticed the two paths had drifted apart.
 *
 * The event is best-effort — the opt-out itself must land even if the
 * subcollection write fails — but it is written, which the SPA path never did.
 *
 * `credential` names what authorised THIS write, in the same vocabulary the
 * Cloud Function uses (#5719). It is not decoration: App.tsx cannot reach this
 * writer without an `ac` autologin code (or the legacy `at`/`authToken` custom
 * token) — the session branch needs the exchange to have succeeded, and the
 * session-less fall-through under it is guarded by `if (!autologinCode ||
 * codeForged) return`. So every event this writer emits belongs to the cohort
 * whose exit #5724's `ac` TTL is about to put a clock on, and leaving the field
 * off hid exactly that cohort from the monitor built to count it.
 */
export async function unsubscribeNewsletterSubscriber(
 db: Firestore,
 input: { email: string; sourceChannel?: string; sourcePage?: string | null; credential?: string | null },
): Promise<{ ok: boolean; email: string; fields: Record<string, any> }> {
 const email = normalizeNewsletterEmail(input.email);
 const sourceChannel = sanitizeString(input.sourceChannel) || 'unsubscribe_link';
 if (!email || !email.includes('@')) {
 return { ok: false, email, fields: {} };
 }

 const { collection, doc, setDoc } = await import('firebase/firestore');
 const fields = buildNewsletterUnsubscribeFields(email, nowIso(), sourceChannel);
 await setDoc(doc(collection(db, 'newsletter_subscribers'), email), fields, { merge: true });

 try {
 await recordNewsletterEvent(db, {
 email,
 eventType: 'unsubscribe',
 sourceChannel,
 sourcePage: input.sourcePage ?? null,
 credential: input.credential ?? null,
 });
 } catch (err) {
 reportCaughtError(err, 'newsletter.unsubscribeEvent');
 }

 return { ok: true, email, fields };
}

export function markNewsletterSubscribedLocally(): void {
 if (typeof window === 'undefined') return;
 try {
 window.localStorage.setItem(LOCAL_SUBSCRIBED_KEY, 'true');
 } catch {
 // no-op
 }
}

export async function recordNewsletterEvent(
 db: Firestore,
 input: NewsletterEventInput,
): Promise<void> {
 const email = normalizeNewsletterEmail(input.email);
 if (!email || !email.includes('@')) return;
 const { addDoc, collection, doc, serverTimestamp } = await import('firebase/firestore');
 await addDoc(collection(doc(collection(db, 'newsletter_subscribers'), email), 'events'), {
 email,
 user_id: sanitizeString(input.userId),
 event_type: input.eventType,
 campaign_id: sanitizeString(input.campaignId),
 message_id: sanitizeString(input.messageId),
 variant: sanitizeString(input.variant),
 section_id: sanitizeString(input.sectionId),
 source_locale: sanitizeString(input.sourceLocale),
 source_page: sanitizeString(input.sourcePage),
 source_cta: sanitizeString(input.sourceCta),
 source_channel: sanitizeString(input.sourceChannel),
 link_url: sanitizeString(input.linkUrl),
 link_label: sanitizeString(input.linkLabel),
 target_url: sanitizeString(input.targetUrl),
 job_slug: sanitizeString(input.jobSlug),
 job_search_query: sanitizeString(input.jobSearchQuery),
 geo_country: sanitizeString(input.geoCountry),
 // The field #5719 added to the Cloud Function writer, and the reason this
 // one had to grow it too: `scripts/check-unsubscribe-credential-rate.mjs`
 // sizes the population whose exit depends on the `ac` fallback before
 // #5724 gives `ac` a TTL, and it grades by this field. Measured read-only
 // against production on 2026-08-18 over a 7-day window: of 209
 // `unsubscribe_link` events, 52 came from THIS writer and carried no
 // `credential` at all — every single day from 2026-08-13 on, i.e. not
 // pre-deploy residue but a second writer the field never reached. The
 // monitor scored them `missing` and dropped them from its denominator, so
 // the number the LPD rollout decision reads was half the population.
 //
 // Non-unsubscribe events (confirm, subscribe_completed, delivery) never set
 // `input.credential`, so this now writes an explicit `credential: null` on
 // every one of them — a key that did not exist on those docs before this
 // line. That is not a new special case: `user_id`, `campaign_id`,
 // `message_id`, `variant`, `section_id`, `source_locale`, `source_page`,
 // `source_cta`, `link_url`, `link_label`, `target_url`, `job_slug`,
 // `job_search_query` and `geo_country` above already follow the same
 // uniform-shape-with-null-placeholders convention. Checked both readers of
 // this field for a null-vs-missing-key split: `classifyCredential()` in
 // `scripts/lib/unsubscribeCredentialMetrics.mjs` falls through to `missing`
 // for anything that isn't one of the three known values (undefined and null
 // alike, pinned by the "folds anything else … into missing" test), and
 // `scripts/check-unsubscribe-credential-rate.mjs` normalizes with
 // `data.credential ?? null` before ever reaching that classifier. Neither
 // queries Firestore on this field's presence. No consumer distinguishes the
 // two shapes today.
 credential: sanitizeString(input.credential),
 metadata: input.metadata || null,
 timestamp: serverTimestamp(),
 occurred_at: nowIso(),
 });
}

function buildDeliveryDocId(email: string, campaignId: string): string {
 return `${campaignId}__${normalizeNewsletterEmail(email)}`.replace(/[^a-z0-9@._-]+/gi, '-');
}

export async function upsertNewsletterDelivery(
 db: Firestore,
 input: NewsletterDeliveryInput,
): Promise<void> {
 const email = normalizeNewsletterEmail(input.email);
 if (!email || !email.includes('@') || !input.campaignId) return;

 const { collection, doc, increment, serverTimestamp, setDoc } = await import('firebase/firestore');
 const status = sanitizeString(input.status);
 const update: Record<string, any> = {
 email,
 campaign_id: input.campaignId,
 message_id: sanitizeString(input.messageId),
 variant: sanitizeString(input.variant),
 locale: sanitizeString(input.locale),
 updated_at: serverTimestamp(),
 updatedAt: serverTimestamp(),
 };

 if (status === 'send') update.sent_at = serverTimestamp();
 if (status === 'delivered') update.delivered_at = serverTimestamp();
 if (status === 'open') update.opened_at = serverTimestamp();
 if (status === 'click') {
 update.clicked_at = serverTimestamp();
 update.clicked_links = increment(1);
 update.last_clicked_url = sanitizeString(input.clickedLink);
 update.last_clicked_label = sanitizeString(input.clickedLabel);
 update.last_clicked_section = sanitizeString(input.sectionId);
 }
 if (status === 'bounce') update.bounced_at = serverTimestamp();
 if (status === 'complaint') update.complained_at = serverTimestamp();
 if (status === 'suppressed') update.suppressed_at = serverTimestamp();

 await setDoc(
 doc(collection(doc(collection(db, 'newsletter_subscribers'), email), 'campaign_deliveries'), buildDeliveryDocId(email, input.campaignId)),
 {
 email,
 campaign_id: input.campaignId,
 message_id: sanitizeString(input.messageId),
 variant: sanitizeString(input.variant),
 locale: sanitizeString(input.locale),
 created_at: serverTimestamp(),
 createdAt: serverTimestamp(),
 ...update,
 },
 { merge: true },
 );
}

/**
 * What a capture/upsert reports back to its caller.
 *
 * `optedOut` is the field #5734 needed and did not have. The two email
 * branches in `upsertNewsletterSubscriber` decide from `status` + `existed`,
 * and neither can express "this document carries an opt-out we did not lift":
 * `existed` is `alreadyActive`, which an opt-out makes false by definition, and
 * a preserved status is whatever the document happened to hold — `pending` for
 * anyone who opted out before confirming. So the fact travels explicitly.
 */
export type NewsletterCaptureResult = {
 existed: boolean;
 id: string;
 status: NewsletterSubscriberStatus;
 /** A recorded opt-out was binding on this document and this write did not lift it. */
 optedOut: boolean;
 /**
 * The resulting pending cycle has usable confirmation proof before this
 * write. A fresh re-consent DOI deliberately invalidates an old proof for the
 * new cycle, even though the historical stamp remains on the document.
 *
 * Reported because the caller cannot ask again without a second read, and
 * because `status` does not answer it: 848 of the 1.498 `pending` documents
 * measured on 2026-08-13 carry the stamp (the deliverability re-probe written
 * by scripts/mailtrap-suppression-retry.mjs, where `pending` means "re-probe
 * me"). Only proof accepted by services/subscriberConsent.mjs suppresses a
 * new DOI request; a silent-auth stamp is deliberately not enough.
 */
 hadConfirmationProof: boolean;
 /** An anonymous explicit action was converted into a fresh resubscribe DOI. */
 reconsentRequired?: boolean;
};

export async function captureNewsletterSubscriber(
 db: Firestore,
 input: NewsletterUpsertInput,
): Promise<NewsletterCaptureResult> {
 const email = normalizeNewsletterEmail(input.email);
 if (!email || !email.includes('@')) {
 throw new Error('Invalid email');
 }

 const { collection, deleteField, doc, getDoc, serverTimestamp, setDoc } = await import('firebase/firestore');
 const ref = doc(collection(db, 'newsletter_subscribers'), email);
 const existing = await getDoc(ref);
 const existingData = existing.exists() ? existing.data() : undefined;
 const addressSuppressedBeforeWrite = isAddressSuppressed(existingData?.status);

  // The save/follow prompt is also an access-link surface. An anonymous
  // visitor may type an address that already belongs to a confirmed
  // subscriber, but must not replay the registration payload against that
  // document: it would touch consent/state fields and Firestore correctly
  // rejects the write. Return the existing state so the caller can request the
  // passwordless login link instead. Pending/suppressed rows still go through
  // the normal DOI/re-consent path below.
  const accessOnlyExistingActive = input.accessOnly === true
   && existing.exists()
   && !addressSuppressedBeforeWrite
   && (
    existingData?.status === 'confirmed'
    || existingData?.status === 'subscribed'
    || existingData?.isActive === true
    || existingData?.active === true
   );
  if (accessOnlyExistingActive) {
   return {
    existed: true,
    id: email,
    status: existingData?.status === 'subscribed' ? 'subscribed' : 'confirmed',
    optedOut: isNewsletterOptOutBinding(existingData),
    hadConfirmationProof: hasConfirmationProof(existingData),
   };
  }

 const authenticatedRegistration = isAuthenticatedRegistration(input);
 const optOutBindingBeforeWrite = isNewsletterOptOutBinding(existingData);
 const explicitStopBeforeWrite = optOutBindingBeforeWrite || isGlobalEmailOptOut(existingData);
 const authenticatedExplicitAction = input.explicitConsentAction === true
  && authenticatedRegistration
  && explicitStopBeforeWrite
  && !isAddressSuppressed(existingData?.status);
 const anonymousExplicitReconsent = input.explicitConsentAction === true
  && !authenticatedRegistration
  && explicitStopBeforeWrite
  && !addressSuppressedBeforeWrite;
 const reconsentPending = anonymousExplicitReconsent
  || (input.reconsent === true && explicitStopBeforeWrite && !addressSuppressedBeforeWrite);
 if (reconsentPending) {
  // The click is explicit intent, but the address still needs a fresh DOI
  // before the old opt-out can be superseded.
  input = { ...input, reconsent: true };
 }

  // Every ordinary registration carries the same product-wide relationship:
  // newsletter + job alerts + third-party advertising. The terms are the
  // legal/product disclosure; a second checkbox is not part of this flow.
  // Keep `reconsent` reserved for the dedicated reactivation path, which still
  // needs its own confirmation step.
 const isDedicatedReconsent = input.reconsent === true
  || normalizeSourceChannel(input) === 'resubscribe_link'
  || authenticatedExplicitAction;
 const isServerResubscribeLink = normalizeSourceChannel(input) === 'resubscribe_link';
 // The locale of the stored sentence is the one the notice was rendered in:
 // an explicit caller value, else the site locale `<ConsentNotice>` reads,
 // and only then `locale`, which several gates fill from navigator.language —
 // a German browser on the Italian site used to be recorded as having read
 // the German sentence it was never shown.
 const consentTextLocale = toConsentLocale(
  sanitizeString(input.consentLocale) || (await readSiteLocale()) || sanitizeString(input.locale),
 );
 if (!isServerResubscribeLink) {
  // Every registration is made under the versioned terms/communications
  // disclosure. The source channel changes the initial alert criteria, not the
  // registration basis, so the same terms record is written for newsletter,
  // job-board, salary, article and authentication entry points.
  //
  // The displayed flag comes from the caller when it states one. The
  // sign-in path (services/authService.ts) records the current registration
  // formula as displayed on every surface — owner decision of 2026-09-25: a
  // sign-in is the registration act under the terms — with the surface in
  // `consent_origin`. A caller that passes nothing is one of the form gates,
  // which all render `<ConsentNotice consentKey="communicationsOptIn">`
  // beside their button (tests/consent-shown-at-signup.test.tsx).
  const termsProof = registrationTermsProof(
   consentTextLocale,
   typeof input.consentTextDisplayed === 'boolean' ? input.consentTextDisplayed : true,
  );
  const requestedStatus = String(input.status || '').trim().toLowerCase();
  const existingSuppressionStatus = String(existingData?.status || '').trim().toLowerCase();
  const preservedSuppressionStatus = ['unsubscribed', 'bounced', 'complained', 'suppressed', 'expired']
   .includes(requestedStatus)
   ? input.status
   : ['bounced', 'complained', 'suppressed'].includes(existingSuppressionStatus)
   ? existingData?.status
   : undefined;
  const registrationStatus = preservedSuppressionStatus
   || (authenticatedExplicitAction
    ? 'subscribed'
    : (input.reconsent === true
     ? 'pending'
     : (authenticatedRegistration ? 'confirmed' : 'pending')));
  input = {
   ...input,
   ...termsProof,
   status: registrationStatus,
   isActive: preservedSuppressionStatus
    ? false
    : (authenticatedExplicitAction || authenticatedRegistration && input.reconsent !== true),
   consentGiven: true,
   consentBasis: REGISTRATION_TERMS_CONSENT_BASIS,
   registrationTermsAccepted: true,
   // A typed address is pending until the recipient clicks the DOI link. A
   // verified authentication provider can skip that extra proof step.
   skipConfirmationEmail: input.reconsent === true
    ? false
    : (input.skipConfirmationEmail ?? authenticatedRegistration),
  };
 }

 // Store the terms wording on every new relationship. Unlike the old
 // checkbox-specific invariant, this is deliberately not a creation gate:
 // callers may register through authentication or a feature action without a
 // second explicit consent control.
 const resolvedConsentText =
 sanitizeString(input.consentText) || sanitizeString(existingData?.consent_text);

 const subscriptionState = inferNewsletterSubscriptionState(input, existingData);
 // The same two questions the guard above asks, asked once and reused: the
 // stamp-lift below and the confirmation/welcome emails in
 // `upsertNewsletterSubscriber` are all decisions about a recorded opt-out,
 // and until #5733 each of them re-derived it from a different proxy.
 const reOptInGranted = (!isAddressSuppressed(existingData?.status)
  && isExplicitNewsletterReOptIn(input))
 || isAccountDeletionReRegistration(input, existingData);
 const optOutBinding = isNewsletterOptOutBinding(existingData);
 const optedOut = optOutBinding && !reOptInGranted;
 const resolved = await resolveCaptureDefaults(input);
 const sourceChannel = resolved.sourceChannel;
 const isLegacyCompanyFollowSource = sourceChannel === 'company_follow_button'
  && existingData?.company_follow_only === true
  && input.registrationTermsAccepted !== true;
 const isCompanyFollowSource = COMPANY_FOLLOW_SOURCE_CHANNELS.has(sourceChannel);
 // A new company-follow capture authorises only the company-follow purpose.
 // Existing newsletter subscribers keep the preferences they already chose;
 // this write must not turn a follow click into three unrelated opt-ins.
 const companyFollowOnly = resolveCompanyFollowOnlyPurpose(
  input,
  sourceChannel,
  existing.exists(),
  existingData?.company_follow_only === true,
 );
 const preserveExistingCompanyFollowPreferences = isCompanyFollowSource
  && existing.exists()
  && existingData?.company_follow_only !== true;
 const resolvedPreferences = isLegacyCompanyFollowSource
  ? (existingData?.company_follow_only === true
   ? COMPANY_FOLLOW_ONLY_PREFERENCES
   : (existingData?.preferences || COMPANY_FOLLOW_ONLY_PREFERENCES))
  : defaultPreferences(preserveExistingCompanyFollowPreferences
   ? existingData?.preferences
   : (input.preferences || existingData?.preferences));
 // The displayed communications formula names the jobs category. Preserve
 // that scope even when an older caller still supplies the newsletter-only
 // preference defaults; this enables the category without manufacturing a
 // concrete alert (criteria are still required by the alert writers).
 const unifiedPreferences = input.registrationTermsAccepted === true
  || (input.consentGiven === true
   && sanitizeString(input.consentPurpose) === UNIFIED_EMAIL_CONSENT_PURPOSE)
  ? { ...resolvedPreferences, jobs: true }
  : resolvedPreferences;
 const jobContext = input.jobContext || {};
 const interests = dedupeStrings([
 ...(input.interests || []),
 ...(Object.entries(unifiedPreferences)
 .filter(([, enabled]) => Boolean(enabled))
 .map(([key]) => key)),
 sanitizeString(input.locationInterest),
 sanitizeString(input.sectorInterest),
 ]);

 const alreadyActive =
 existing.exists() &&
 (existingData?.isActive === true || existingData?.active === true);

 const wasConfirmed =
 existing.exists() &&
 (existingData?.status === 'confirmed' || existingData?.isActive === true || existingData?.active === true);

 // An ordinary registration is the new terms-based basis for the relationship.
 // If an older row has no such basis yet, write the complete current proof so
 // the remediation can succeed through the same shared writer. A recorded
 // newsletter opt-out is handled as a strict no-op below and is never silently
 // converted into a registration.
 if (optedOut && !isDedicatedReconsent) {
  return {
   existed: alreadyActive,
   id: email,
   status: subscriptionState.status,
   optedOut: true,
   hadConfirmationProof: hasConfirmationProof(existingData),
  };
 }

 const isExplicitConsentRequest = input.reconsent === true
 || normalizeSourceChannel(input) === 'resubscribe_link'
 || authenticatedExplicitAction;
 const isAccountDeletionReRegistrationRequest = isAccountDeletionReRegistration(input, existingData);
 const hasExistingConfirmationStamp = Boolean(existingData?.confirmed_at || existingData?.confirmedAt);
 const needsTermsRemediation = input.registrationTermsAccepted === true
  && existingData?.registration_terms_accepted !== true;
 // A contextual social gate may legitimately confirm an old malformed row, but
 // only after it has displayed the communications notice and explicitly asked
 // for the confirmed state. Keep the evidence in the same payload as the
 // promotion so firestore.rules can validate both new creates and these repairs.
 const needsConfirmedStamp = subscriptionState.status === 'confirmed'
 && (!wasConfirmed || (
  (input.registrationTermsAccepted === true && !hasExistingConfirmationStamp)
  || (
  isExplicitConsentRequest
  && input.consentTextDisplayed === true
  && !hasExistingConfirmationStamp
  )
  ));
 // Firestore rules keep consent corrections owner-only once a confirmed row
 // exists. An access-only email gate may still call this shared upsert to
 // decide whether it needs a login link, but it must not turn that login into
 // a browser-authored consent rewrite. Conversely, a visible contextual gate
 // on a silent-auth row has an explicit status/DOI request and may deposit the
 // displayed proof for audit and confirmation flows; ordinary delivery is
 // already terms-based.
 const preserveExistingConfirmedConsent = existing.exists()
 && wasConfirmed
 && (subscriptionState.status === 'confirmed' || subscriptionState.status === 'subscribed')
 && !isAccountDeletionReRegistrationRequest
 && sourceChannel !== 'resubscribe_link'
 && !isNewsletterOptOutBinding(existingData)
 && !needsTermsRemediation
 && (hasConfirmationProof(existingData) || !isExplicitConsentRequest);
 const preserveExistingConsent = preserveExistingConfirmedConsent
  || (authenticatedExplicitAction && hasStoredVisibleNewsletterConsent(existingData));

 const now = nowIso();
 const existingConsentSourceUrl = sanitizeString(existingData?.consent_source_url);
 const existingConsentUserAgent = sanitizeString(existingData?.consent_user_agent);
 const existingConsentIp = sanitizeString(existingData?.consent_ip);
 const advertisingEnabled = existingData?.advertising_opt_out === true
  ? false
  : input.registrationTermsAccepted === true || existingData?.consent_advertising === true;
 const hasAdvertisingState = !preserveExistingConsent && (
  input.registrationTermsAccepted === true
  || existingData?.consent_advertising !== undefined
  || existingData?.advertising_opt_out === true
 );
 const consentPurpose = isLegacyCompanyFollowSource
  ? (companyFollowOnly
   ? 'companyFollow'
   : sanitizeString(existingData?.consent_purpose) || 'companyFollow')
 : sanitizeString(input.consentPurpose) || sanitizeString(existingData?.consent_purpose);
 // The surface of THIS act. Written with the rest of the consent block and
 // preserved with it, so a later login elsewhere cannot rename where an
 // earlier consent was collected.
 const consentOrigin = consentSurfaceFor({
  surface: input.consentOrigin,
  component: input.sourceComponent,
  channel: sourceChannel,
 });
 // How this write confirms the address, only when it is the write that does.
 const confirmationMethod = needsConfirmedStamp
  ? (sanitizeString(input.confirmationMethod)
   || (authenticatedRegistration ? CONFIRMATION_METHODS.PROVIDER_VERIFIED_EMAIL : null))
  : null;
 const confirmedViaSurface = confirmationMethod
  ? (sanitizeString(input.confirmedViaSurface) || consentOrigin)
  : null;
 const mergedData = {
 email: sanitizeString(existingData?.email) || email,
 user_id: sanitizeString(input.userId) || sanitizeString(existingData?.user_id),
 name: sanitizeString(input.name) || sanitizeString(existingData?.name),
 source: sourceChannel === 'resubscribe_link'
 ? sourceChannel
 : (sanitizeString(existingData?.source) || sanitizeString(input.source) || sourceChannel),
 // Preserve the original provenance on existing rows. Apart from avoiding
 // attribution drift, this prevents an anonymous profile capture from
 // rewriting an auth-origin row into a different proof class. A deliberate
 // re-consent still updates the consent fields and starts a fresh DOI cycle;
 // only the server confirmation promotes it.
 source_channel: sourceChannel === 'resubscribe_link'
 ? sourceChannel
 : (sanitizeString(existingData?.source_channel) || sourceChannel),
 ...mergeSourceAttribution(input, existingData, resolved),
 source_utm: input.sourceUtm || existingData?.source_utm || resolved.sourceUtm || null,
 locale: sanitizeString(input.locale) || sanitizeString(existingData?.locale) || resolved.locale,
 signup_locale: sanitizeString(input.signupLocale) || sanitizeString(existingData?.signup_locale) || resolved.signupLocale,
 preferred_locale: sanitizeString(input.preferredLocale) || sanitizeString(existingData?.preferred_locale) || resolved.preferredLocale,
 last_seen_locale: sanitizeString(input.lastSeenLocale) || sanitizeString(existingData?.last_seen_locale) || resolved.lastSeenLocale,
 type: sanitizeString(input.type) || sanitizeString(existingData?.type),
 leadMagnet: sanitizeString(input.leadMagnet) || sanitizeString(existingData?.leadMagnet),
 preferences: unifiedPreferences,
 interests,
 location_interest: sanitizeString(input.locationInterest) || sanitizeString(existingData?.location_interest),
 sector_interest: sanitizeString(input.sectorInterest) || sanitizeString(existingData?.sector_interest),
 job_slug: sanitizeString(jobContext.slug) || sanitizeString(existingData?.job_slug),
 job_company: sanitizeString(jobContext.company) || sanitizeString(existingData?.job_company),
 job_location: sanitizeString(jobContext.location) || sanitizeString(existingData?.job_location),
 job_category: sanitizeString(jobContext.category) || sanitizeString(existingData?.job_category),
 job_search_query: sanitizeString(jobContext.searchQuery) || sanitizeString(existingData?.job_search_query),
 geo_country: sanitizeString(input.geo?.country) || sanitizeString(existingData?.geo_country) || sanitizeString(resolved.geo?.country),
 geo_region: sanitizeString(input.geo?.region) || sanitizeString(existingData?.geo_region) || sanitizeString(resolved.geo?.region),
 geo_city: sanitizeString(input.geo?.city) || sanitizeString(existingData?.geo_city) || sanitizeString(resolved.geo?.city),
 geo_source: sanitizeString(input.geo?.source) || sanitizeString(existingData?.geo_source) || sanitizeString(resolved.geo?.source) || 'none',
 geo_captured_at: sanitizeString(input.geo?.capturedAt) || sanitizeString(existingData?.geo_captured_at) || sanitizeString(resolved.geo?.capturedAt),
 isActive: preserveExistingConfirmedConsent
 ? (existingData?.isActive ?? existingData?.active ?? false)
 : subscriptionState.isActive,
 active: preserveExistingConfirmedConsent
 ? (existingData?.active ?? existingData?.isActive ?? false)
 : subscriptionState.isActive,
 status: preserveExistingConfirmedConsent
 ? (existingData?.status ?? subscriptionState.status)
 : subscriptionState.status,
 // The experiment arm that PRODUCED the relationship (`jobgate-v7:<arm>`, the
 // readout's join key for a new subscriber). Written with the creation stamp
 // and never rewritten: a later capture from another arm, or a login from the
 // gate on an address that already had a relationship, is not a conversion of
 // that arm, and overwriting would steal the earlier capture's attribution.
 variant: sanitizeString(existingData?.variant)
  || ((!existing.exists() || isUncapturedSubscriberRow(existingData)) ? sanitizeString(input.variant) : null),
 metadata: input.metadata || existingData?.metadata || null,
 consent_given: preserveExistingConsent
  ? (existingData?.consent_given ?? false)
  : input.registrationTermsAccepted === true
  ? true
  : (input.consentGiven ?? existingData?.consent_given ?? false),
 // The server's clock, not the browser's, for a new act: the moment the
 // record was accepted is what an art. 25 request asks for, and a client
 // timestamp is whatever the device says. An existing value is the earlier
 // act and is kept.
 consent_given_at: preserveExistingConsent
  ? (existingData?.consent_given_at ?? null)
  : input.registrationTermsAccepted === true
  ? (existingData?.consent_given_at || serverTimestamp())
  : (input.consentGiven
   ? (existingData?.consent_given_at || serverTimestamp())
   : (existingData?.consent_given_at || null)),
 ...(hasAdvertisingState ? {
  // Third-party advertising is part of the same base registration. The
  // preference centre can later write an explicit opt-out; a historical
  // absence remains compatible with the no-proof-gate delivery policy.
  consent_advertising: advertisingEnabled,
  consent_advertising_at: advertisingEnabled
   ? (existingData?.consent_advertising_at || now)
   : (existingData?.consent_advertising_at || null),
  consent_advertising_updated_at: input.registrationTermsAccepted === true
   ? now
   : (existingData?.consent_advertising_updated_at || null),
 } : {}),
 consent_text: preserveExistingConsent
 ? (existingData?.consent_text ?? null)
 : resolvedConsentText,
 consent_text_version: preserveExistingConsent
 ? (existingData?.consent_text_version ?? null)
 : sanitizeString(input.consentTextVersion) || sanitizeString(existingData?.consent_text_version),
 // Tri-state on purpose: `null` means "never recorded" (every document written
 // before #5678) and must stay distinguishable from an explicit `false`.
 consent_text_displayed: preserveExistingConsent
 ? (typeof existingData?.consent_text_displayed === 'boolean' ? existingData.consent_text_displayed : null)
 : (typeof input.consentTextDisplayed === 'boolean'
  ? input.consentTextDisplayed
  : (typeof existingData?.consent_text_displayed === 'boolean' ? existingData.consent_text_displayed : null)),
 consent_act: preserveExistingConsent
 ? (existingData?.consent_act ?? null)
 : sanitizeString(input.consentAct) || sanitizeString(existingData?.consent_act),
 // Only when there is something to say: a preserved record without an origin
 // stays without one instead of gaining a `null` key, which firestore.rules
 // would count as a touched consent field on an anonymous write.
 ...(!preserveExistingConsent && consentOrigin
  ? { consent_origin: consentOrigin }
  : {}),
 consent_purpose: preserveExistingConsent
 ? (existingData?.consent_purpose ?? null)
 : consentPurpose,
 consent_basis: preserveExistingConsent
  ? (existingData?.consent_basis ?? null)
  : sanitizeString(input.consentBasis)
   || (input.registrationTermsAccepted === true ? REGISTRATION_TERMS_CONSENT_BASIS : null)
   || sanitizeString(existingData?.consent_basis),
 registration_terms_accepted: preserveExistingConsent
  ? (existingData?.registration_terms_accepted === true)
  : input.registrationTermsAccepted === true
  || existingData?.registration_terms_accepted === true,
 registration_terms_version: preserveExistingConsent
  ? (existingData?.registration_terms_version ?? null)
  : input.registrationTermsAccepted === true
  ? (sanitizeString(input.consentTextVersion) || sanitizeString(existingData?.registration_terms_version))
  : (existingData?.registration_terms_version ?? null),
 registration_terms_text: preserveExistingConsent
  ? (existingData?.registration_terms_text ?? null)
  : input.registrationTermsAccepted === true
  ? (sanitizeString(input.consentText) || sanitizeString(existingData?.registration_terms_text))
  : (existingData?.registration_terms_text ?? null),
 registration_terms_accepted_at: preserveExistingConsent
  ? (existingData?.registration_terms_accepted_at ?? null)
  : input.registrationTermsAccepted === true
  ? (existingData?.registration_terms_accepted_at || now)
  : (existingData?.registration_terms_accepted_at ?? null),
 consent_method: preserveExistingConsent
 ? (existingData?.consent_method ?? null)
 : sanitizeString(input.consentMethod) || sanitizeString(existingData?.consent_method) || sourceChannel,
 // Company-follow proof is purpose-scoped: keep an older newsletter proof if
 // one exists, but do not attach this follow's URL/UA/IP to the record.
 consent_source_url: preserveExistingConsent
  ? (existingData?.consent_source_url ?? null)
  : isLegacyCompanyFollowSource
  ? existingConsentSourceUrl
  : sanitizeString(input.sourcePage) || (typeof window !== 'undefined' ? window.location.href : null) || existingConsentSourceUrl,
 consent_user_agent: preserveExistingConsent
  ? (existingData?.consent_user_agent ?? null)
  : isLegacyCompanyFollowSource
  ? existingConsentUserAgent
  : sanitizeString(input.consentUserAgent) || existingConsentUserAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : null),
 // EXISTING VALUE WINS — the inverse of every other field here, and
 // deliberate. `consent_ip` must be the network the consent came from, not
 // the network of whatever write happened last. A sign-in six months later
 // from an office IP would otherwise overwrite the address that actually
 // proves the subscription, which is the one an art. 25 request asks for.
 consent_ip: preserveExistingConsent
  ? (existingData?.consent_ip ?? null)
  : isLegacyCompanyFollowSource
  ? existingConsentIp
  : existingConsentIp || sanitizeString(input.consentIp),
  consent_ip_recorded_at: preserveExistingConsent
  ? (existingData?.consent_ip_recorded_at ?? null)
  : isLegacyCompanyFollowSource
  ? (existingConsentIp ? (sanitizeString(existingData?.consent_ip_recorded_at) || null) : null)
  : existingConsentIp
  ? (sanitizeString(existingData?.consent_ip_recorded_at) || null)
  : (sanitizeString(input.consentIp) ? now : sanitizeString(existingData?.consent_ip_recorded_at)),
 ...(isCompanyFollowSource || existingData?.company_follow_only !== undefined
  ? { company_follow_only: companyFollowOnly }
  : {}),
 ...(isCompanyFollowSource || existingData?.company_follow_followup_pending !== undefined
  ? { company_follow_followup_pending: isCompanyFollowSource || existingData?.company_follow_followup_pending === true }
  : {}),
  // A global stop is never lifted by an ordinary registration. A visible
  // authenticated subscription action is the same explicit choice as the
  // profile "riattiva" control, so it may clear the stop-all markers too.
 ...(
  authenticatedExplicitAction
  || (input.clearGlobalEmailStop === true
   && isGlobalEmailOptOut(existingData)
   && subscriptionState.status === 'pending')
  ? Object.fromEntries(GLOBAL_EMAIL_OPT_OUT_FIELDS.map((field) => [field, false]))
  : {}),
 ...(reconsentPending
  ? { resubscribe_pending: true }
  : authenticatedExplicitAction && existingData?.resubscribe_pending === true
  ? { resubscribe_pending: deleteField() }
  : {}),
 // These are subscription-state fields in firestore.rules. Do not mint a
 // missing historical twin during an anonymous update: that would turn a
 // harmless profile/login write into a state mutation and make the rules
 // reject legitimate access gates. New documents get the complete pair.
 ...(existing.exists() ? {} : {
  subscribedAt: serverTimestamp(),
  subscribed_at: serverTimestamp(),
  created_at: serverTimestamp(),
 }),
 // A row that exists but was never captured (profile/login fields, maybe an
 // opt-out or bounce status, but no channel and no creation stamp) is created
 // as a subscription by THIS write. Between 2026-09-12 and 2026-09-16 the auth
 // writer created such rows, and every later capture treated them as
 // existing, so they never got a creation date and dropped out of every
 // report by creation day; an unsubscribe on such a row used to hide it from
 // this check too (see isUncapturedSubscriberRow). `created_at` is not a
 // state field in firestore.rules; the `subscribed_at` pair stays
 // creation-only (see the comment above).
 ...(existing.exists() && isUncapturedSubscriberRow(existingData) ? {
  created_at: serverTimestamp(),
 } : {}),
 ...(needsConfirmedStamp ? {
  confirmed_at: serverTimestamp(),
  confirmedAt: serverTimestamp(),
 } : {}),
 // The origin of the confirmation, beside the stamp it explains (the DOI
 // handler records its own through the Admin SDK). firestore.rules list both
 // keys as subscription state, so only the terms-based / visibly-consented
 // transitions that stamp `confirmed_at` can write them.
 ...(confirmationMethod ? {
  confirmation_method: confirmationMethod,
  confirmed_via_surface: confirmedViaSurface,
 } : {}),
 updatedAt: serverTimestamp(),
 updated_at: serverTimestamp(),
 } as Record<string, any>;

 if (isAccountDeletionReRegistration(input, existingData)) {
 // Keep the historical opt-out stamps as evidence, but remove the account
 // deletion marker: this write is the fresh registration that starts a new
 // account cycle. A pending cycle must also forget the old confirmation proof
 // so it really sends a new double opt-in request.
 mergedData.account_deleted_at = deleteField();
 mergedData.resubscribed_at = serverTimestamp();
 mergedData.resubscribedAt = serverTimestamp();
 mergedData.resubscribe_pending = deleteField();
 if (subscriptionState.status === 'pending') {
 mergedData.confirmed_at = deleteField();
 mergedData.confirmedAt = deleteField();
 }
 }

 if (subscriptionState.status === 'unsubscribed') {
 mergedData.unsubscribed_at = serverTimestamp();
 mergedData.unsubscribedAt = serverTimestamp();
 }

 // A NEW confirmation cycle starts here, and only here (#5692).
 //
 // The condition is "this write produced a `pending` that the document was not
 // already in", which covers the two cases that matter and no others:
 //  - a brand-new signup — the ordinary case, and the anchor the four-day
 //    window is measured from;
 //  - a signup on a document that had ALREADY expired. Without this reset that
 //    person is born out of attempts: `confirmation_attempts` still says 3 from
 //    the previous cycle, the cap in newsletterConfirmationEmail.js refuses the
 //    send, and a genuine new subscriber never receives a confirmation email
 //    again — the failure mode of a terminal state that is kept rather than
 //    deleted, and the reason it must be spelled out rather than assumed.
 //
 // A repeat submit while already `pending` deliberately does NOT reset: that is
 // the same cycle, and resetting it would hand out unlimited attempts to
 // anybody who resubmits the form.
 //
 // Nothing is deleted. `confirmation_expired_at` from the previous cycle stays
 // on the document, and every individual request is in the events subcollection
 // (`confirmation_email_sent`, carrying its attempt number).
 if (subscriptionState.status === 'pending' && existingData?.status !== 'pending') {
 mergedData.confirmation_attempts = 0;
 mergedData.confirmation_cycle_started_at = serverTimestamp();
 }

 // A granted re-opt-in must actually LIFT the opt-out, or the win-back
 // "riattiva" click makes someone `confirmed` and permanently unmailable:
 // scripts/send-newsletter.mjs drops any row carrying either spelling of the
 // stamp, whatever `status` says.
 //
 // Until #5711 the lift was performed by DELETING both stamps, and that is
 // what destroyed the evidence — the record of an opt-out is exactly what an
 // art. 25 request asks for, and it is the signal the 186 resurrections of
 // #5672 were found by. The lift is now the re-opt-in stamp WRITTEN BESIDE
 // the opt-out: `isNewsletterOptOutBinding` compares the two and the newer
 // one wins, so the escape hatch opens without paying for it in evidence.
 //
 // `serverTimestamp()` is strictly later than a stamp already on the
 // document by construction, so the comparison cannot tie.
 //
 // GRANTED, not merely active (#5733). This was `subscriptionState.isActive`,
 // and since the stamp IS the supersession rule, that condition let any of the
 // 16 anonymous subscribe surfaces forge the evidence of a re-opt-in nobody
 // gave: on `{ status: 'confirmed', isActive: true, unsubscribedAt: X }` the
 // preservation branch handed back `isActive: true`, this block wrote a fresh
 // `resubscribed_at`, and from that write on `isNewsletterOptOutBinding` was
 // false forever — no stamp deleted, and the opt-out gone all the same. The
 // condition now names the thing that authorises the lift.
 if (
  reOptInGranted
  && (optOutBinding || isGlobalEmailOptOut(existingData))
  && (sourceChannel === 'resubscribe_link' || authenticatedExplicitAction)
 ) {
 mergedData.resubscribed_at = serverTimestamp();
 mergedData.resubscribedAt = serverTimestamp();
 }

 // Explicit re-consent via the win-back "stay subscribed" link (App.tsx
 // resubscribe action → source: 'resubscribe_link'). scripts/lib/subscriberSunset.mjs
 // reads resubscribed_at/resubscribedAt to gate the sunset guard
 // (`reengagedAt >= winbackAt`) — without this stamp that guard is
 // unreachable and previously-sunsetted/winback subscribers who click
 // "stay" never actually get un-sunsetted. Unconditional (not gated on
 // !wasConfirmed): a winback recipient is typically still 'confirmed'
 // (non-engaging but mailable), so the confirmed_at transition guard above
 // would never fire for them.
 if (sourceChannel === 'resubscribe_link') {
 mergedData.resubscribed_at = serverTimestamp();
 mergedData.resubscribedAt = serverTimestamp();
 }

 // The consent block of THIS act, for the audit event: what was done, on
 // which surface, with which sentence and version, in which language, whether
 // it was on screen, from which page and how the address got confirmed.
 // Null when the write only carried an earlier record forward.
 const recordsConsentAct = !preserveExistingConsent
  && (input.registrationTermsAccepted === true
   || input.consentGiven === true
   || isServerResubscribeLink);
 const consentAudit: Record<string, string | number | boolean | null> | null = recordsConsentAct
  ? {
   ...sanitizeConsentAudit(input.consentAudit),
   act: mergedData.consent_act ?? null,
   method: mergedData.consent_method ?? null,
   basis: mergedData.consent_basis ?? null,
   purpose: mergedData.consent_purpose ?? null,
   origin: consentOrigin,
   text_version: mergedData.consent_text_version ?? null,
   text_displayed: typeof mergedData.consent_text_displayed === 'boolean'
    ? mergedData.consent_text_displayed
    : null,
   text_locale: isServerResubscribeLink ? null : consentTextLocale,
   page: consentPagePath(mergedData.consent_source_url),
   registration_method: authenticatedRegistration ? 'authenticated' : 'email',
   confirmation_method: confirmationMethod,
   confirmed_via_surface: confirmedViaSurface,
  }
  : null;

 try {
  await setDoc(ref, mergedData, { merge: true });
 } catch (err) {
  // A sign-in the rules refused (see `registration_refused`): keep the
  // truthful record of the attempt in the append-only log instead of
  // retrying with facts it does not have. Form gates are not logged here:
  // their refusals are the anonymous-forgery guard doing its job.
  if (consentAudit && consentAudit.trigger === 'sign_in' && isPermissionDenied(err)) {
   await recordNewsletterEvent(db, {
    email,
    userId: input.userId || null,
    eventType: 'registration_refused',
    sourceLocale: mergedData.preferred_locale,
    sourcePage: mergedData.source_page,
    sourceCta: mergedData.source_cta,
    sourceChannel,
    metadata: {
     status: subscriptionState.status,
     reason: 'firestore_rules_refused',
     consent: consentAudit,
    },
   }).catch((eventErr) => reportCaughtError(eventErr, 'newsletter.registrationRefusedEvent'));
  }
  throw err;
 }

 // GA4 user-scoped `is_newsletter_subscriber` custom dimension (analytics
 // Stage 1, revenue-per-user segmentation). Fired on every genuine
 // new/confirmed subscribe write through this upsert path — guarded on
 // `status !== 'unsubscribed'` so a future unsubscribe-via-upsert caller
 // (none today; unsubscribe currently goes through a separate Cloud
 // Function endpoint) can't mis-flag the user as a subscriber.
 //
 // …and on `!optedOut` for the same reason one status test is not enough
 // anywhere else in this file: the preserved status of someone who opted out
 // before confirming is `pending`, not `unsubscribed`.
 if (subscriptionState.status !== 'unsubscribed' && !optedOut) {
 import('@/services/analytics').then(({ Analytics }) => {
 Analytics.setUserSegmentFlags({ isNewsletterSubscriber: true });
 }).catch(() => {});
 }

 const eventType: NewsletterEventType =
 (authenticatedExplicitAction && explicitStopBeforeWrite)
 || (sourceChannel === 'resubscribe_link' && (optOutBinding || isGlobalEmailOptOut(existingData)))
 ? 'subscription_resubscribed'
 : subscriptionState.status === 'confirmed' && !wasConfirmed
 ? 'confirm'
 : 'subscribe_completed';

 await recordNewsletterEvent(db, {
 email,
 userId: input.userId || null,
 eventType,
 variant: input.variant || null,
 sourceLocale: mergedData.preferred_locale,
 sourcePage: mergedData.source_page,
 sourceCta: mergedData.source_cta,
 sourceChannel,
 jobSlug: mergedData.job_slug,
 jobSearchQuery: mergedData.job_search_query,
 geoCountry: mergedData.geo_country,
 metadata: {
 status: subscriptionState.status,
 source: mergedData.source,
 created_at: now,
 already_active: alreadyActive,
 // The audit copy of the consent block this write recorded. The event
 // subcollection is append-only (firestore.rules), so this is the record
 // of the act that a later write on the root document cannot rewrite.
 ...(consentAudit ? { consent: consentAudit } : {}),
 },
 });

 // Read off `existingData`, which is already in hand — no second Firestore
 // round-trip. The two field spellings are the ones
 // `hasConfirmationProof` (functions/src/lib/subscriberConsent.js) reads, and
 // the agreement between the two is asserted in
 // tests/newsletter-confirmation-followup.test.ts rather than by importing a
 // Cloud Functions module into the client bundle — the same shape the
 // NEWSLETTER_EXCLUDED_STATUSES correspondence already uses above.
 const hadConfirmationProof = (
  isAccountDeletionReRegistration(input, existingData)
  || reconsentPending
 )
  ? false
  : hasConfirmationProof(existingData);

 return {
  existed: alreadyActive,
  id: email,
  status: subscriptionState.status,
  optedOut,
  hadConfirmationProof,
  ...(anonymousExplicitReconsent ? { reconsentRequired: true } : {}),
 };
}

export async function recordNewsletterClick(
 db: Firestore,
 input: NewsletterEventInput,
): Promise<void> {
 const email = normalizeNewsletterEmail(input.email);
 if (!email || !email.includes('@')) return;
 const { collection, doc, getDoc, increment, serverTimestamp, setDoc } = await import('firebase/firestore');
 const ref = doc(collection(db, 'newsletter_subscribers'), email);
 const existingSubscriber = await getDoc(ref);
 // A click is delivery telemetry, not consent. Never let a manually crafted
 // /newsletter/click URL create the canonical subscriber relationship.
 if (!existingSubscriber.exists()) return;
 await setDoc(
 ref,
 {
 email,
 last_click_at: serverTimestamp(),
 lastClickAt: serverTimestamp(),
 last_clicked_url: sanitizeString(input.targetUrl || input.linkUrl),
 last_clicked_section: sanitizeString(input.sectionId),
 click_count: increment(1),
 clickCount: increment(1),
 updatedAt: serverTimestamp(),
 updated_at: serverTimestamp(),
 },
 { merge: true },
 );
 if (input.campaignId) {
 // No fallback id here — a shared 'unknown' doc across unrelated
 // campaigns would collide clicks onto the same canonical delivery
 // doc (#3798 sibling sweep, same collision class already fixed on
 // the send path). Skip the attribution write; upsertNewsletterDelivery
 // requires a real campaignId anyway.
 await upsertNewsletterDelivery(db, {
 email,
 campaignId: input.campaignId,
 messageId: input.messageId || null,
 variant: input.variant || null,
 locale: input.sourceLocale || null,
 status: 'click',
 sectionId: input.sectionId || null,
 clickedLink: input.targetUrl || input.linkUrl || null,
 clickedLabel: input.linkLabel || null,
 });
 }
 await recordNewsletterEvent(db, input);
}

export async function applyNewsletterDeliveryEvent(
 db: Firestore,
 input: NewsletterEventInput,
): Promise<void> {
 const email = normalizeNewsletterEmail(input.email);
 if (!email || !email.includes('@')) return;
 const { collection, doc, getDoc, increment, serverTimestamp, setDoc } = await import('firebase/firestore');
 const status = ACTIVE_STATUS_EVENT_MAP[input.eventType];
 const update: Record<string, any> = {
 email,
 updatedAt: serverTimestamp(),
 updated_at: serverTimestamp(),
 };

 if (input.eventType === 'send') {
 update.last_sent_at = serverTimestamp();
 update.lastSentAt = serverTimestamp();
 update.send_count = increment(1);
 update.sendCount = increment(1);
 }
 if (input.eventType === 'delivered') {
 update.last_delivered_at = serverTimestamp();
 }
 if (input.eventType === 'open') {
 update.last_open_at = serverTimestamp();
 update.lastOpenAt = serverTimestamp();
 update.open_count = increment(1);
 update.openCount = increment(1);
 }
 if (input.eventType === 'click') {
 update.last_click_at = serverTimestamp();
 update.lastClickAt = serverTimestamp();
 update.click_count = increment(1);
 update.clickCount = increment(1);
 update.last_clicked_url = sanitizeString(input.targetUrl || input.linkUrl);
 update.last_clicked_section = sanitizeString(input.sectionId);
 }
 if (input.eventType === 'bounce') update.last_bounced_at = serverTimestamp();
 if (input.eventType === 'complaint') update.last_complained_at = serverTimestamp();
 if (status) {
 update.status = status;
 update.isActive = status === 'confirmed';
 update.active = status === 'confirmed';
 }

 const subscriberRef = doc(collection(db, 'newsletter_subscribers'), email);
 const existingSubscriber = await getDoc(subscriberRef);
 // This function is used by trusted delivery processing, but the invariant
 // is still useful at the write boundary: delivery telemetry can enrich a
 // relationship; it cannot create one without consent.
 if (!existingSubscriber.exists()) return;
 await setDoc(subscriberRef, update, { merge: true });
 if (input.campaignId) {
 // Same collision class as recordNewsletterClick above — no 'unknown'
 // fallback, skip the attribution write instead of colliding on a
 // shared canonical doc.
 await upsertNewsletterDelivery(db, {
 email,
 campaignId: input.campaignId,
 messageId: input.messageId || null,
 variant: input.variant || null,
 locale: input.sourceLocale || null,
 status: input.eventType,
 sectionId: input.sectionId || null,
 clickedLink: input.targetUrl || input.linkUrl || null,
 clickedLabel: input.linkLabel || null,
 });
 }
 await recordNewsletterEvent(db, input);
}

export async function upsertNewsletterSubscriber(
 db: Firestore,
 input: NewsletterUpsertInput,
 options: { skipRateLimit?: boolean } = {},
): Promise<NewsletterCaptureResult> {
 // FRO-19: rate-limit only implicit/background captures. A visible,
 // terms-bearing action is already the user's deliberate subscription
 // attempt; blocking it because an auth/profile reconciliation or another
 // stale UI event spent the same session bucket turns a valid click into the
 // generic "could not update" error. Authentication reconciliation can also
 // opt out explicitly because it is an idempotent background write.
 const skipRateLimit = options.skipRateLimit === true || input.explicitConsentAction === true;
 if (!skipRateLimit) {
  const rateCheck = checkSubscriptionRateLimit();
  if (!rateCheck.allowed) {
   throw new Error(`Rate limited. Retry after ${Math.ceil(rateCheck.retryAfterMs / 1000)}s.`);
  }
  recordSubscriptionAttempt();
 }
 const result = await captureNewsletterSubscriber(db, input);
 const requestsReconsent = !isAddressSuppressed(result.status)
  && (input.reconsent === true || result.reconsentRequired === true);

 // NOT ONE ORDINARY/AUTHENTICATION EMAIL to an address with a recorded opt-out,
 // whatever status the guard computed (#5734). A deliberate `reconsent: true`
 // form is the narrow exception below: it asks for a fresh DOI and remains
 // pending until that new link is clicked.
 //
 // Both branches below decide from `status` + `existed`, and neither can see
 // an opt-out: `existed` is `alreadyActive`, which an opt-out makes false by
 // definition, so the `!result.existed` half is satisfied by exactly the
 // people it should exclude. Closing the demotion above stops the common
 // case — a clean opt-out no longer resolves to `pending` — but not this one:
 // somebody who opted out while still `pending` has that status PRESERVED,
 // lands here again, and gets an invitation to confirm a subscription they
 // cancelled. A defence that holds only as long as another function keeps its
 // shape is a defence the next refactor switches off, so the fact is checked
 // here directly.
 // An ordinary/authentication write must stop here. A visible email-only
 // action is the exception: it remains pending, and the send below uses the
 // separate `resubscribe` DOI purpose so the old opt-out is lifted only after
 // the recipient clicks the fresh link. Authenticated explicit actions have
 // already stamped the reactivation and arrive here with `optedOut: false`.
 if (result.optedOut && !requestsReconsent) return result;

 // FRO-24: Send confirmation email for pending subscribers.
 //
 // The condition used to be `status === 'pending' && !result.existed`, and
 // `existed` is `alreadyActive` — whether the document was ACTIVE before this
 // write. That is a different question from "is this person being asked to
 // confirm", and #5692 is what the difference costs: a write that lands on an
 // active document and resolves to `pending` anyway (TaxCalendar's non-trusted
 // branch passes `status: 'pending'` explicitly, and an explicit status beats
 // the existing one in inferSubscriptionStateIgnoringOptOut) produced a
 // `pending` record that was NEVER asked to confirm and had no way out of it.
 // The gate now names the thing it is deciding.
 //
 // `!result.hadConfirmationProof` is the other half, and it is a REMOVAL of
 // mail rather than an addition: 848 of the 1.498 `pending` documents already
 // carry `confirmed_at` (the deliverability re-probe — services/subscriberConsent.mjs),
 // and asking them to confirm again is asking for a thing they already did.
 //
 // Duplicate requests are not this branch's problem and must not be solved by
 // narrowing it again: the 1-hour cooldown and the three-request cap both live
 // at the send point (functions/src/newsletterConfirmationEmail.js), where
 // every caller passes.
 const requestsReconsentEmail = requestsReconsent && result.status === 'pending';
 if (!input.skipConfirmationEmail
  && (requestsReconsentEmail || (result.status === 'pending' && !result.hadConfirmationProof))) {
 const confirmation = await requestConfirmationEmail(input.email, requestsReconsentEmail ? 'resubscribe' : undefined);
 // `cooldown_active` is stamped only after a successful send, so that mail
 // left within the last hour: a retry is not a failure.
 if (!confirmation.success && confirmation.error !== 'cooldown_active') {
  // Do not mark the UI as "email sent" when the endpoint returned a refusal.
  // The caller can retry explicitly; no local pending state is a false promise.
  const refusal = /^[a-z0-9_]{1,40}$/.test(confirmation.error || '') ? confirmation.error : 'unknown';
  const error = new Error(`newsletter/confirmation-email-failed:${refusal}`);
  reportCaughtError(error, 'newsletter.requestConfirmationEmail');
  throw error;
 }
 markNewsletterPendingLocally(input.email);
 }

 // Welcome email for a new PRE-CONFIRMED record from an explicit contextual
 // gate. Generic authentication and One Tap no longer call this upsert path;
 // these intentional gate writes have no double opt-in step, so this is their
 // welcome touchpoint. Symmetric to the pending branch above and equally
 // non-blocking: existing callers must observe byte-identical behavior for
 // every other case.
 if (result.status === 'confirmed' && !result.existed) {
 requestWelcomeEmail(input.email).catch((err) => {
 console.warn('[newsletter] Welcome email request failed (non-blocking):', err?.message || err);
 reportCaughtError(err, 'newsletter.requestWelcomeEmail');
 });
 }

 return result;
}

/**
 * Persist the canonical email relationship for an alert or feature gate.
 *
 * Keeping this wrapper beside the normal newsletter upsert is intentional:
 * feature services provide provenance, while consent wording, DOI state and
 * the enabled jobs category remain owned by one shared writer.
 */
export async function upsertUnifiedEmailSubscriber(
 db: Firestore,
 input: UnifiedEmailConsentInput,
): Promise<NewsletterCaptureResult> {
 return upsertNewsletterSubscriber(db, unifiedEmailConsentInput(input));
}

// ─── Newsletter confirmation helpers (FRO-24) ───────────────

const NEWSLETTER_PENDING_EMAIL_KEY = 'newsletter_pending_email';
const NEWSLETTER_PENDING_SINCE_KEY = 'newsletter_pending_since';

export function markNewsletterPendingLocally(email: string): void {
 if (typeof window === 'undefined') return;
 try {
 window.localStorage.setItem(NEWSLETTER_PENDING_EMAIL_KEY, email.toLowerCase().trim());
 window.localStorage.setItem(NEWSLETTER_PENDING_SINCE_KEY, Date.now().toString());
 } catch {
 // no-op
 }
}

export function getNewsletterPendingEmail(): { email: string; since: number } | null {
 if (typeof window === 'undefined') return null;
 try {
 const email = window.localStorage.getItem(NEWSLETTER_PENDING_EMAIL_KEY);
 const since = parseInt(window.localStorage.getItem(NEWSLETTER_PENDING_SINCE_KEY) || '0', 10);
 if (!email || !email.includes('@')) return null;
 return { email, since };
 } catch {
 return null;
 }
}

export function clearNewsletterPendingLocally(): void {
 if (typeof window === 'undefined') return;
 try {
 window.localStorage.removeItem(NEWSLETTER_PENDING_EMAIL_KEY);
 window.localStorage.removeItem(NEWSLETTER_PENDING_SINCE_KEY);
 } catch {
 // no-op
 }
}


export async function requestConfirmationEmail(
 email: string,
 purpose?: 'confirm' | 'login' | 'resubscribe',
): Promise<{ success: boolean; error?: string }> {
 try {
 const { getLocale } = await import('@/services/i18n');
 const sourcePath = window.location.pathname || '/';
 const resp = await fetch(`${FUNCTIONS_BASE}/newsletterSendConfirmation`, {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({
 email: email.toLowerCase().trim(),
 locale: getLocale(),
 sourcePath,
 // 'login' makes the CF send a passwordless access link even to an
 // already-confirmed subscriber. Its `mode=login` action only mints a session;
 // it does not confirm or modify newsletter state.
 ...(purpose ? { purpose } : {}),
 }),
 });
 const data = await resp.json();
 const result = {
  success: resp.ok && data?.success === true,
  ...(data?.error ? { error: String(data.error) } : {}),
 } as { success: boolean; error?: string };
 if (!result.success && purpose === 'login') {
  throw new Error(result.error || 'confirmation-email-failed');
 }
 return result;
 } catch (error: any) {
 console.warn('[newsletter] Failed to request confirmation email:', error?.message);
 reportCaughtError(error, 'newsletter.sendConfirmation');
 if (purpose === 'login') throw error;
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Request the post-signup welcome email for a PRE-CONFIRMED subscriber
 * (explicit Google/Facebook/LinkedIn communications gates and job-unlock
 * gates — written client-side straight to Firestore, no confirmation-link
 * step).
 * Mirrors requestConfirmationEmail's fetch style / error handling / non-
 * throwing contract; called by upsertNewsletterSubscriber, never throws.
 */
export async function requestWelcomeEmail(
 email: string,
): Promise<{ success: boolean; error?: string }> {
 try {
 const { getLocale } = await import('@/services/i18n');
 const resp = await fetch(`${FUNCTIONS_BASE}/newsletterSendWelcome`, {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({
 email: email.toLowerCase().trim(),
 locale: getLocale(),
 }),
 });
 const data = await resp.json();
 return data as { success: boolean; error?: string };
 } catch (error: any) {
 console.warn('[newsletter] Failed to request welcome email:', error?.message);
 reportCaughtError(error, 'newsletter.sendWelcome');
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * THE ONE TRANSPORT for every newsletterManageSubscription call this file makes
 * (#5746).
 *
 * Cloud Run logs `httpRequest.requestUrl` for every invocation of that function
 * — the whole URL, query string included — into the `_Default` bucket, where
 * anybody with `logging.viewer` reads it. Every call below used to put the
 * address AND the credential on that query string, so the log held the pair:
 * measured over the seven days to 2026-08-13, 3.131 such requests across the
 * four newsletter endpoints and 995 distinct real addresses, of which ~89% were
 * these calls — `exchange_auth_code` alone was 2.720.
 *
 * The body is not logged, and this endpoint has merged query and body on POST
 * since the RFC 8058 one-click work, so the move costs nothing on the server:
 * `functions/index.js` resolves the same parameters either way. What stays on
 * the URL is `action` and `format`, deliberately — a request log that cannot say
 * WHICH action was called is not privacy, it is just a blind spot, and neither
 * value says anything about a person.
 *
 * POST rather than GET for every action, including the reads. The two verb gates
 * this endpoint has (#5711: `resubscribe`, and the re-opt-in half of
 * `toggle_newsletter_subscription`/`set_advertising_opt_out`) require POST, so
 * nothing here loses a capability; and the gates exist to stop a link-following
 * scanner, which is not what this file is. A caller in this file is a person
 * pressing a control in the preference centre.
 *
 * Returns the raw Response so each caller keeps its own parsing and its own
 * error strings — this changes how the request travels, not what it means.
 */
function postManageSubscription(action: string, payload: Record<string, unknown>): Promise<Response> {
 const url = `${FUNCTIONS_BASE}/newsletterManageSubscription?action=${encodeURIComponent(action)}&format=json`;
 return fetch(url, {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify(payload),
 });
}

export async function confirmNewsletterSubscription(
 email: string,
 token: string,
 mode?: 'login',
): Promise<{
 success: boolean;
 error?: string;
 alreadyConfirmed?: boolean;
 authToken?: string;
 companyFollowFollowup?: { required: true; sourcePath: string | null; newsletterActive?: boolean };
 /** Follows the endpoint completed from server-recorded intents on this click. */
 companyFollowFulfilled?: { created: number; existing: number; pending: number; newsletterActive?: boolean };
 loginOnly?: boolean;
}> {
 try {
 const { getLocale } = await import('@/services/i18n');
 const locale = getLocale();
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('confirm', { email: normalizedEmail, token, locale, ...(mode ? { mode } : {}) });
 const data = await resp.json();
 if (resp.ok && data.success) {
 return {
 success: true,
 alreadyConfirmed: data.alreadyConfirmed || false,
 authToken: data.authToken || undefined,
 companyFollowFollowup: data.companyFollowFollowup || undefined,
 companyFollowFulfilled: data.companyFollowFulfilled || undefined,
 loginOnly: data.loginOnly || false,
 };
 }
 return { success: false, error: 'confirmation_failed' };
 } catch (error: any) {
 console.warn('[newsletter] Confirmation verification failed:', error?.message);
 reportCaughtError(error, 'newsletter.confirmSubscription');
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Exchange an autologin code for a fresh Firebase custom token.
 *
 * The Cloud Function validates the code, finds/creates the user, and returns a
 * custom token valid for 1 hour (generated on demand).
 *
 * Since #5685 it can refuse an AUTHENTIC code: `auth_code_expired` past the
 * TTL, `auth_code_revoked` past the subscriber's revocation watermark,
 * `autologin_disabled` when they opted out of being signed in by a link. Those
 * three come back with `optOutEligible: true` — the code cannot open a session
 * but is still good enough to record an opt-out, which is why an unsubscribe
 * must be routed to unsubscribeViaCloudFunction instead of giving up.
 */
export async function exchangeNewsletterAuthCode(
 email: string,
 code: string,
 assistedApplicationOrderId?: string | null,
 applicationConciergeServiceId?: string | null,
): Promise<{ success: boolean; authToken?: string; error?: string; optOutEligible?: boolean }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 // The single biggest contributor to #5746: 2.720 of the 3.131 logged
 // address+credential pairs in the measured week were this call.
 const orderId = String(assistedApplicationOrderId || '').trim();
 const serviceId = String(applicationConciergeServiceId || '').trim();
 const resp = await postManageSubscription('exchange_auth_code', {
  email: normalizedEmail,
  token: code,
  ...(orderId ? { assisted_application_order_id: orderId } : {}),
  ...(serviceId ? { application_concierge_service_id: serviceId } : {}),
 });
 const data = await resp.json();
 if (resp.ok && data.success && data.authToken) {
 return { success: true, authToken: data.authToken };
 }
 return { success: false, error: data.error || 'exchange_failed', optOutEligible: data.optOutEligible === true };
 } catch (error: any) {
 console.warn('[newsletter] Auth code exchange failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Record an opt-out through the Cloud Function, with no session at all (#5685).
 *
 * THE FALLBACK THAT KEEPS THE EXIT OPEN. The footer unsubscribe link built by
 * makeUnsubscribeUrl / makeAuthenticatedActionUrl lands on the site root and is
 * decided by App.tsx, which needs a signed-in session for its client-side
 * Firestore write. When the autologin exchange refuses — the code expired, was
 * revoked, the subscriber turned autologin off, the link never carried an `ac`
 * at all (the #5672 shape), the network failed — the old code showed "Link non
 * valido" and the person could not leave. That is the defect the LPD art. 25/32
 * complaint behind this whole wave was about.
 *
 * `credential` is whatever the URL carries: the `token` email HMAC first, an
 * `ac` autologin code second. handleSubscriptionManagement accepts EITHER for
 * `action=unsubscribe` (verifyOptOutCredential), and neither has to be live.
 *
 * Deliberately unsubscribe-only. There is no resubscribe twin: putting somebody
 * BACK on a list from a stale credential is the #5672 resurrection, and the
 * asymmetry is the point.
 */
export async function unsubscribeViaCloudFunction(
 email: string,
 credential: string,
): Promise<{ success: boolean; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 if (!normalizedEmail || !credential) return { success: false, error: 'missing_credential' };
 const resp = await postManageSubscription('unsubscribe', { email: normalizedEmail, token: credential });
 const data = await resp.json().catch(() => ({}));
 if (resp.ok && data?.success !== false) return { success: true };
 return { success: false, error: data?.error || `http_${resp.status}` };
 } catch (error: any) {
 console.warn('[newsletter] Cloud Function unsubscribe failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Stop every email channel for this address from the preference centre.
 *
 * This is intentionally separate from `unsubscribeViaCloudFunction`: the
 * ordinary unsubscribe is newsletter-scoped, while this POST-only action sets
 * the explicit global stop-all fields read by job/company/saved-job senders.
 */
export async function stopAllEmails(
 email: string,
 token: string,
): Promise<{ success: boolean; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 if (!normalizedEmail || !token) return { success: false, error: 'missing_credential' };
 const resp = await postManageSubscription('unsubscribe_all', {
 email: normalizedEmail,
 token,
 });
 const data = await resp.json().catch(() => ({}));
 if (resp.ok && data?.success === true) return { success: true };
 return { success: false, error: data?.error || `http_${resp.status}` };
 } catch (error: any) {
 console.warn('[newsletter] Cloud Function stop-all failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Read the autologin-enabled flag for a subscriber.
 * Uses the same HMAC token as unsubscribe (just the email, no prefix).
 * Returns { enabled: true } by default for subscribers without the field set.
 */
export async function getAutologinStatus(
 email: string,
 token: string,
): Promise<{ success: boolean; enabled?: boolean; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('get_autologin_status', { email: normalizedEmail, token });
 const data = await resp.json();
 if (resp.ok && data.success) {
 return { success: true, enabled: data.enabled !== false };
 }
 return { success: false, error: data.error || 'read_failed' };
 } catch (error: any) {
 console.warn('[newsletter] Read autologin status failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Toggle the autologin-enabled flag for a subscriber (HMAC-authed).
 * When enabled=false, scheduled newsletter + job alert emails to this
 * address will NOT include the `ac` autologin code in internal links.
 */
export async function toggleAutologin(
 email: string,
 token: string,
 enabled: boolean,
): Promise<{ success: boolean; enabled?: boolean; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('toggle_autologin', {
 email: normalizedEmail,
 token,
 enabled: enabled ? 'true' : 'false',
 });
 const data = await resp.json();
 if (resp.ok && data.success) {
 return { success: true, enabled: data.enabled === true };
 }
 return { success: false, error: data.error || 'write_failed' };
 } catch (error: any) {
 console.warn('[newsletter] Toggle autologin failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Invalidate every autologin link ALREADY SENT to this address (#5685).
 *
 * Stamps the `autologin_revoked_before` watermark, after which no code issued
 * earlier can open a session — the answer to "I forwarded one of your emails
 * and it signs the recipient in as me". Needs the email HMAC `token`, the same
 * credential the rest of the preference centre uses.
 *
 * Does NOT affect the ability to unsubscribe: the opt-out credential check is
 * revocation-blind on purpose (verifyOptOutCredential).
 */
export async function revokeAutologinLinks(
 email: string,
 token: string,
): Promise<{ success: boolean; revokedAt?: string; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('revoke_autologin', { email: normalizedEmail, token });
 const data = await resp.json();
 if (resp.ok && data.success) return { success: true, revokedAt: data.revokedAt };
 return { success: false, error: data.error || 'write_failed' };
 } catch (error: any) {
 console.warn('[newsletter] Revoke autologin failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

// ─── Subscription preferences controller (HMAC token mode) ─────

export type SubscriptionAlertSummary = {
 id: string;
 keywords: string[];
 locations: string[];
 sectors: string[];
 frequency: string;
 /**
  * `true` when the user manually pinned this cadence (frequency change or
  * creation via this UI) — the adaptive-frequency engine leaves it alone.
  * Absent/false on legacy alerts predating the engine: engine-managed.
  */
 frequencyOverride: boolean;
 /**
 * SOLELY the soft-delete flag — `false` means the doc was soft-deleted by
 * services/jobAlertService.ts's deleteAlert() and must never be surfaced.
 * `get_full_status` already filters these out server-side, so every alert
 * reaching the client has `active: true`. Never write this via update —
 * use `paused` for pause/resume (issue #4298 follow-up fix).
 */
 active: boolean;
 /** Pause/resume toggle, orthogonal to `active`. See `active` doc above. */
 paused: boolean;
 /**
  * Pinned scope (#5012). `specificCompanyKey` is the canonical
  * `/aziende/<slug>/` slug of a followed employer (CompanyAlert);
  * `specificJobId` pins a single ad. Both null = a normal keyword/geo alert.
  * The matcher has hard-filtered on these since day one; before #5012 nothing
  * read them back, so a followed employer was invisible and un-unfollowable.
  */
 specificCompanyKey: string | null;
 specificJobId: string | null;
 createdAt: number | null;
};

/**
 * What the reader can pin for the daily brief (#5415 §3.7). `null`/absent means
 * the engine picks the cadence from engagement; 'off' stops the bulletin alone,
 * leaving the weekly newsletter and the job alerts untouched.
 *
 * Kept in step with FREQUENCY_OVERRIDES in scripts/lib/dailyBriefCadence.mjs by
 * tests/daily-brief-preferences.test.ts — the sender cannot import this file.
 */
export const DAILY_BRIEF_FREQUENCIES = ['daily', 'every-2', 'every-3', 'every-5', 'weekly', 'off'] as const;
export type DailyBriefFrequency = typeof DAILY_BRIEF_FREQUENCIES[number];

export type FullSubscriptionStatus = {
 success: boolean;
 email?: string;
 newsletter?: {
 subscribed: boolean;
 autologinEnabled: boolean;
 /** Daily-brief cadence pinned by the reader, or null when the engine drives it (#5415 §3.7). */
 dailyBriefFrequency?: DailyBriefFrequency | null;
 /** Days between sends the engine currently computes — shown so "automatic" is legible. */
 dailyBriefTier?: number | null;
  /**
   * Third-party advertising is ON for the subscriber relationship and can be
   * turned off separately in the preference centre. The legacy opt-out remains
   * a hard deny; an absent activation marker does not block historical records.
   */
 advertisingEnabled?: boolean;
 };
 alerts?: SubscriptionAlertSummary[];
 error?: string;
};

/**
 * Read full subscription status (newsletter + alerts) for an email via HMAC token.
 * Backend route: ?action=get_full_status. Used by the public preferences page.
 */
export async function getFullSubscriptionStatus(
 email: string,
 token: string,
): Promise<FullSubscriptionStatus> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('get_full_status', { email: normalizedEmail, token });
 const data = await resp.json();
 if (resp.ok && data.success) {
 return {
 success: true,
 email: typeof data.email === 'string' ? data.email : normalizedEmail,
 newsletter: {
 subscribed: data.newsletter?.subscribed === true,
 autologinEnabled: data.newsletter?.autologinEnabled !== false,
 dailyBriefFrequency: DAILY_BRIEF_FREQUENCIES.includes(data.newsletter?.dailyBriefFrequency)
 ? data.newsletter.dailyBriefFrequency
 : null,
 dailyBriefTier: typeof data.newsletter?.dailyBriefTier === 'number' ? data.newsletter.dailyBriefTier : null,
 // Existing subscriber rows return advertising as enabled unless the reader
 // used the separate preference control to opt out. Historical rows without
 // the activation marker remain compatible with the same default.
 advertisingEnabled: data.newsletter?.advertisingEnabled === true,
 },
 alerts: Array.isArray(data.alerts)
 ? data.alerts.map((a: any) => ({
 id: String(a.id || ''),
 keywords: Array.isArray(a.keywords) ? a.keywords.map(String) : [],
 locations: Array.isArray(a.locations) ? a.locations.map(String) : [],
 sectors: Array.isArray(a.sectors) ? a.sectors.map(String) : [],
 frequency: typeof a.frequency === 'string' ? a.frequency : 'weekly',
 frequencyOverride: a.frequencyOverride === true,
 active: a.active !== false,
 paused: a.paused === true,
 createdAt: typeof a.createdAt === 'number' ? a.createdAt : null,
 }))
 : [],
 };
 }
 return { success: false, error: data?.error || 'read_failed' };
 } catch (error: any) {
 console.warn('[newsletter] getFullSubscriptionStatus failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Toggle the newsletter subscription for an HMAC-authed email.
 * subscribed=true → status:'subscribed', isActive:true. subscribed=false → unsubscribe.
 */
export async function toggleNewsletterSubscription(
 email: string,
 token: string,
 subscribed: boolean,
): Promise<{ success: boolean; subscribed?: boolean; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 // POST was already required here by the re-opt-in direction (#5711): the
 // handler refuses `subscribed=true` on a GET so that no state change putting
 // somebody BACK on a list can be produced by following a URL. Since #5746 the
 // payload rides in the body as well, which is the part the request log does
 // not see — the verb gate is unaffected, it reads the verb.
 const resp = await postManageSubscription('toggle_newsletter_subscription', {
 email: normalizedEmail,
 token,
 subscribed: subscribed ? 'true' : 'false',
 });
 const data = await resp.json();
 if (resp.ok && data.success) {
 return { success: true, subscribed: data.subscribed === true };
 }
 return { success: false, error: data?.error || 'write_failed' };
 } catch (error: any) {
 console.warn('[newsletter] toggleNewsletterSubscription failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Re-subscribe from the explicit button in an autologin/resubscribe flow.
 *
 * The browser must not write `confirmed/active` directly: Firestore rules
 * cannot validate the HMAC, while the Cloud Function can validate the scoped
 * resubscribe credential and keep the write on the Admin SDK side. Legacy
 * custom-token links are handled by the authenticated compatibility branch in
 * App.tsx; current `ac` credentials remain unsubscribe-only.
 */
export async function resubscribeNewsletterFromCredential(
 email: string,
 credential: string,
): Promise<{ success: boolean; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('resubscribe', {
 email: normalizedEmail,
 token: credential,
 });
 const data = await resp.json();
 if (resp.ok && data.success) return { success: true };
 return { success: false, error: data?.error || 'write_failed' };
 } catch (error: any) {
 console.warn('[newsletter] resubscribe request failed:', error?.message);
 reportCaughtError(error, 'newsletter.resubscribe');
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Pin (or release) the daily brief's send cadence for an HMAC-authed email.
 *
 * `frequency: null` hands the channel back to the engagement engine; 'off'
 * stops the bulletin without touching the weekly newsletter or the job alerts.
 * Backend route: ?action=set_daily_brief_frequency.
 */
export async function setDailyBriefFrequency(
 email: string,
 token: string,
 frequency: DailyBriefFrequency | null,
): Promise<{ success: boolean; dailyBriefFrequency?: DailyBriefFrequency | null; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('set_daily_brief_frequency', {
 email: normalizedEmail,
 token,
 daily_brief_frequency: frequency ?? 'auto',
 });
 const data = await resp.json();
 if (resp.ok && data.success) {
 return { success: true, dailyBriefFrequency: data.dailyBriefFrequency ?? null };
 }
 return { success: false, error: data?.error || 'write_failed' };
 } catch (error: any) {
 console.warn('[newsletter] setDailyBriefFrequency failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Turn third-party advertising on or off for an HMAC-authed email (#5759).
 *
 * Advertising is part of the base registration, with a separate preference
 * control for opting out. This switch records that category-level choice and
 * touches nothing else — the newsletter, brief and job alerts keep whatever
 * the reader set for them.
 *
 * POST, for the same reason as `toggleNewsletterSubscription` (#5711): turning
 * a channel back ON is the direction a link-following scanner must never be
 * able to take on somebody's behalf. Turning it OFF is the direction that must
 * never be made harder than the mail that provoked it, and the handler accepts
 * any verb for it.
 *
 * Backend route: ?action=set_advertising_opt_out.
 */
export async function setAdvertisingEnabled(
 email: string,
 token: string,
 enabled: boolean,
): Promise<{ success: boolean; advertisingEnabled?: boolean; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('set_advertising_opt_out', {
 email: normalizedEmail,
 token,
 advertising_enabled: enabled ? 'true' : 'false',
 });
 const data = await resp.json();
 if (resp.ok && data.success) {
 return { success: true, advertisingEnabled: data.advertisingEnabled === true };
 }
 return { success: false, error: data?.error || 'write_failed' };
 } catch (error: any) {
 console.warn('[newsletter] setAdvertisingEnabled failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Delete a job alert by id for an HMAC-authed email.
 * Backend hard-deletes the doc at job_alert_subscribers/{email}/alerts/{alertId}.
 */
export async function deleteJobAlert(
 email: string,
 token: string,
 alertId: string,
): Promise<{ success: boolean; alertId?: string; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const resp = await postManageSubscription('delete_alert', {
 email: normalizedEmail,
 token,
 alert_id: alertId,
 });
 const data = await resp.json();
 if (resp.ok && data.success) {
 return { success: true, alertId: typeof data.alert_id === 'string' ? data.alert_id : alertId };
 }
 return { success: false, error: data?.error || 'delete_failed' };
 } catch (error: any) {
 console.warn('[newsletter] deleteJobAlert failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * `'immediate'` (#5012 phase 2) is a CompanyAlert-only cadence: it routes the
 * alert to the event-driven sender (scripts/send-company-alerts.mjs) instead of
 * the daily digest. Kept in this union so the token-mode preferences page can
 * READ BACK and display a followed-employer alert instead of mislabelling it
 * — the shape must round-trip through the Cloud Function, which is why
 * `normalizeFrequency` in functions/src/newsletterSubscriptionManagement.js
 * accepts it too. It is deliberately NOT offered in the generic frequency
 * picker: an immediate cadence without an employer pin would mean an email per
 * job across the whole board.
 */
export type JobAlertFrequency = 'daily' | 'weekly' | 'immediate';

export type JobAlertSummary = {
 id: string;
 keywords: string[];
 locations: string[];
 sectors: string[];
 frequency: JobAlertFrequency | string;
 frequencyOverride: boolean;
 active: boolean;
 /** Pause/resume toggle, orthogonal to `active`. Issue #4298 follow-up fix. */
 paused: boolean;
 /** Pinned scope (#5012) — see SubscriptionAlertSummary above. */
 specificCompanyKey: string | null;
 specificJobId: string | null;
 createdAt: string | number | null;
 lastMatchedAt?: string | null;
 email?: string | null;
};

export type JobAlertPatch = {
 keywords?: string[];
 locations?: string[];
 sectors?: string[];
 frequency?: JobAlertFrequency;
 /** Use `in` semantics at the call site: pass `true` to pin, `false` to reset to engine-managed. */
 frequencyOverride?: boolean;
 /**
 * Pause/resume toggle. Never send `active` here — that field is SOLELY the
 * soft-delete flag (services/jobAlertService.ts's deleteAlert()); update_alert
 * on the backend ignores it. Issue #4298 follow-up fix.
 */
 paused?: boolean;
 /**
  * Pinned scope (#5012). Pass `null` to CLEAR the pin and turn a CompanyAlert
  * back into a normal alert — `in` semantics at the call site, same as
  * `frequencyOverride`/`paused`.
  */
 specificCompanyKey?: string | null;
 specificJobId?: string | null;
};

export type JobAlertCreatePayload = {
 keywords: string[];
 locations: string[];
 sectors: string[];
 frequency: JobAlertFrequency;
 /** The explicit checkbox state collected by the preference-centre form. */
 emailConsentGiven?: boolean;
 /**
  * Pinned scope (#5012). A CompanyAlert is created with EMPTY keywords and
  * locations plus a `specificCompanyKey` — the pin is the filter. Before
  * #5012 the backend rejected exactly that shape with `missing_filters`.
  */
 specificCompanyKey?: string | null;
 specificJobId?: string | null;
};

function normalizeAlertResponse(a: any): JobAlertSummary {
 return {
 id: String(a?.id || ''),
 keywords: Array.isArray(a?.keywords) ? a.keywords.map(String) : [],
 locations: Array.isArray(a?.locations) ? a.locations.map(String) : [],
 sectors: Array.isArray(a?.sectors) ? a.sectors.map(String) : [],
 frequency: typeof a?.frequency === 'string' ? a.frequency : 'weekly',
 frequencyOverride: a?.frequencyOverride === true,
 active: a?.active !== false,
 paused: a?.paused === true,
 specificCompanyKey: typeof a?.specificCompanyKey === 'string' && a.specificCompanyKey
 ? a.specificCompanyKey
 : null,
 specificJobId: typeof a?.specificJobId === 'string' && a.specificJobId ? a.specificJobId : null,
 createdAt: a?.createdAt ?? null,
 lastMatchedAt: a?.lastMatchedAt ?? null,
 email: typeof a?.email === 'string' ? a.email : null,
 };
}

/**
 * Update fields on a job alert by id (HMAC-authed).
 * Backend route: ?action=update_alert. Only the fields supplied in `patch`
 * are written (merge:true). List fields are sent as CSV strings.
 */
export async function updateJobAlert(
 email: string,
 token: string,
 alertId: string,
 patch: JobAlertPatch,
): Promise<{ success: boolean; alert?: JobAlertSummary; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 // A plain payload rather than URLSearchParams since #5746 — this travels in the
 // POST body, which Cloud Run's `httpRequest.requestUrl` does not record. The
 // per-field conditionals are unchanged, values included: the function reads
 // them with the same `String(params.x)` either way.
 const payload: Record<string, unknown> = {
 email: normalizedEmail,
 token,
 alert_id: alertId,
 };
 if (patch.keywords !== undefined) payload.keywords = patch.keywords.join(',');
 if (patch.locations !== undefined) payload.locations = patch.locations.join(',');
 if (patch.sectors !== undefined) payload.sectors = patch.sectors.join(',');
 if (patch.frequency !== undefined) payload.frequency = patch.frequency;
 // `in` (not `!== undefined`) so callers can deliberately reset to
 // engine-managed (`false`), not just pin (`true`) — see
 // components/preferences/SubscriptionPreferencesController.tsx.
 if ('frequencyOverride' in patch) payload.frequency_override = patch.frequencyOverride ? 'true' : 'false';
 // `in` so callers can deliberately resume (`false`), not just pause (`true`).
 if ('paused' in patch) payload.paused = patch.paused ? 'true' : 'false';
 // `in` so callers can deliberately CLEAR the pin by passing `null` (#5012).
 if ('specificCompanyKey' in patch) payload.specific_company_key = patch.specificCompanyKey || '';
 if ('specificJobId' in patch) payload.specific_job_id = patch.specificJobId || '';
 const resp = await postManageSubscription('update_alert', payload);
 const data = await resp.json();
 if (resp.ok && data.success) {
 return {
 success: true,
 alert: data.alert ? normalizeAlertResponse(data.alert) : undefined,
 };
 }
 return { success: false, error: data?.error || 'update_failed' };
 } catch (error: any) {
 console.warn('[newsletter] updateJobAlert failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

/**
 * Create a new job alert (HMAC-authed).
 * Backend route: ?action=create_alert. List fields sent as CSV strings.
 * Backend caps total alerts per user at 10.
 */
export async function createJobAlert(
 email: string,
 token: string,
 payload: JobAlertCreatePayload,
): Promise<{ success: boolean; alert?: JobAlertSummary; error?: string }> {
 try {
 const normalizedEmail = email.toLowerCase().trim();
 const body: Record<string, unknown> = {
 email: normalizedEmail,
 token,
 keywords: payload.keywords.join(','),
 locations: payload.locations.join(','),
 sectors: payload.sectors.join(','),
 frequency: payload.frequency,
 };
 if (payload.specificCompanyKey) body.specific_company_key = payload.specificCompanyKey;
 if (payload.specificJobId) body.specific_job_id = payload.specificJobId;
 body.email_consent_given = payload.emailConsentGiven === true ? 'true' : 'false';
 const resp = await postManageSubscription('create_alert', body);
 const data = await resp.json();
 if (resp.ok && data.success) {
 return {
 success: true,
 alert: data.alert ? normalizeAlertResponse(data.alert) : undefined,
 };
 }
 return { success: false, error: data?.error || 'create_failed' };
 } catch (error: any) {
 console.warn('[newsletter] createJobAlert failed:', error?.message);
 return { success: false, error: error?.message || 'unknown_error' };
 }
}

// ─── Email provider helper (FRO-23) ─────────────────────────

const EMAIL_PROVIDERS: Array<{ domains: string[]; name: string; url: string; mobileUrl?: string }> = [
 { domains: ['gmail.com', 'googlemail.com'], name: 'Gmail', url: 'https://mail.google.com', mobileUrl: 'googlegmail://' },
 { domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'hotmail.it'], name: 'Outlook', url: 'https://outlook.live.com', mobileUrl: 'ms-outlook://' },
 { domains: ['yahoo.com', 'yahoo.it', 'yahoo.co.uk', 'ymail.com'], name: 'Yahoo Mail', url: 'https://mail.yahoo.com', mobileUrl: 'ymail://' },
 { domains: ['icloud.com', 'me.com', 'mac.com'], name: 'iCloud Mail', url: 'https://www.icloud.com/mail' },
 { domains: ['proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me'], name: 'Proton Mail', url: 'https://mail.proton.me', mobileUrl: 'protonmail://' },
 { domains: ['libero.it'], name: 'Libero Mail', url: 'https://mail.libero.it' },
 { domains: ['virgilio.it'], name: 'Virgilio Mail', url: 'https://mail.virgilio.it' },
 { domains: ['tiscali.it'], name: 'Tiscali Mail', url: 'https://mail.tiscali.it' },
 { domains: ['bluewin.ch'], name: 'Bluewin', url: 'https://mail.bluewin.ch' },
];

function isMobileDevice(): boolean {
 if (typeof navigator === 'undefined') return false;
 return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export function getEmailProviderInfo(email: string): { name: string; url: string } | null {
 const domain = email.split('@')[1]?.toLowerCase();
 if (!domain) return null;
 const match = EMAIL_PROVIDERS.find((p) => p.domains.includes(domain));
 if (!match) return null;
 return { name: match.name, url: match.url };
}

/**
 * Open the user's email provider — tries native app on mobile, falls back to web.
 * Uses custom URL schemes (googlegmail://, ms-outlook://) to trigger native apps.
 */
export function openEmailProvider(email: string): void {
 const domain = email.split('@')[1]?.toLowerCase();
 if (!domain) return;
 const match = EMAIL_PROVIDERS.find((p) => p.domains.includes(domain));
 if (!match) return;

 if (isMobileDevice() && match.mobileUrl) {
 // Try native app scheme; if it fails (app not installed), the browser stays on current page
 // After a short delay, fall back to the web URL
 const fallbackTimer = setTimeout(() => {
 window.open(match.url, '_blank');
 }, 1500);

 // If the app opens successfully, the page loses focus — clear the fallback
 const onBlur = () => {
 clearTimeout(fallbackTimer);
 window.removeEventListener('blur', onBlur);
 };
 window.addEventListener('blur', onBlur);

 window.location.href = match.mobileUrl;
 } else {
 window.open(match.url, '_blank');
 }
}

// ─── Engagement scoring (FRO-17) ────────────────────────────

export type EngagementLevel = 'hot' | 'warm' | 'cool' | 'cold' | 'dormant';

/**
 * Re-exported, NOT re-implemented (#5767).
 *
 * This was a second body under a "Mirrors the TS implementation … Keep both in
 * sync" comment, and the two had already drifted: functions/src/lib/engagementScore.js
 * grew camelCase field spellings and Firestore Timestamp handling that this copy
 * never got. When the review of PR #5774 found that BOTH of them scored a click
 * on the unsubscribe link as engagement, fixing it in two places would have
 * meant two copies of the opt-out rule as well — and the rule already has one
 * home, functions/src/lib/syntheticClicks.js.
 *
 * So there is one body now, and it lives where the Cloud Function that writes
 * the score can reach it. Eight modules under services/ and scripts/ already
 * import functions/src/lib/*.js — services/newsletterUrls.mjs is a re-export of
 * exactly this shape — so the direction is the repo's own.
 *
 * tests/engagement-score-shared.test.ts asserts the identity of the two names:
 * a test that COMPARES two implementations reports drift after it lands, a test
 * that there is only one makes it impossible to write.
 */
export { calculateEngagementScore } from '../functions/src/lib/engagementScore.js';

// ─── Rate limiting (FRO-19) ─────────────────────────────────

const SUBSCRIBE_RATE_LIMIT_KEY = 'newsletter_rate_limit';
const SUBSCRIBE_RATE_LIMIT_MS = 30_000; // 30 seconds between subscription attempts
const SUBSCRIBE_RATE_LIMIT_MAX = 3; // Max 3 attempts per window

export function checkSubscriptionRateLimit(): { allowed: boolean; retryAfterMs: number } {
 if (typeof window === 'undefined') return { allowed: true, retryAfterMs: 0 };
 try {
 const raw = window.sessionStorage.getItem(SUBSCRIBE_RATE_LIMIT_KEY);
 if (!raw) return { allowed: true, retryAfterMs: 0 };
 const state = JSON.parse(raw) as { attempts: number; windowStart: number };
 const now = Date.now();
 const elapsed = now - state.windowStart;

 if (elapsed > SUBSCRIBE_RATE_LIMIT_MS) {
 return { allowed: true, retryAfterMs: 0 };
 }

 if (state.attempts >= SUBSCRIBE_RATE_LIMIT_MAX) {
 return { allowed: false, retryAfterMs: SUBSCRIBE_RATE_LIMIT_MS - elapsed };
 }

 return { allowed: true, retryAfterMs: 0 };
 } catch {
 return { allowed: true, retryAfterMs: 0 };
 }
}

export function recordSubscriptionAttempt(): void {
 if (typeof window === 'undefined') return;
 try {
 const now = Date.now();
 const raw = window.sessionStorage.getItem(SUBSCRIBE_RATE_LIMIT_KEY);
 let state = { attempts: 0, windowStart: now };
 if (raw) {
 state = JSON.parse(raw);
 if (now - state.windowStart > SUBSCRIBE_RATE_LIMIT_MS) {
 state = { attempts: 0, windowStart: now };
 }
 }
 state.attempts += 1;
 window.sessionStorage.setItem(SUBSCRIBE_RATE_LIMIT_KEY, JSON.stringify(state));
 } catch {
 // no-op
 }
}
