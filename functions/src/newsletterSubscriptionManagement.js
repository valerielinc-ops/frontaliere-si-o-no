/**
 * newsletterSubscriptionManagement.js — HMAC-verified unsubscribe/resubscribe handler
 *
 * Provides a Cloud Function endpoint that:
 * 1. Verifies HMAC tokens for unsubscribe/resubscribe URLs — since #5704 each
 *    token is scoped to ONE action (lib/newsletterActionToken.js), so the string
 *    that confirms a subscription is no longer the string that ends it
 * 2. Updates subscriber status in Firestore
 * 3. Returns a branded HTML confirmation page
 *
 * URLs are generated in send-newsletter.mjs with the NEWSLETTER_SECRET env var.
 *
 * Every write that sets `unsubscribed_at` here also records forensics
 * (`unsubscribe_method` / `_user_agent` / `_ip`), built by the caller via
 * `lib/requestForensics.js` and threaded in as an option so this handler stays
 * pure. Attribution only — nothing reads them back, so a GET still unsubscribes
 * immediately and the RFC 8058 one-click POST is unchanged.
 *
 * THE ASYMMETRY (#5711): OPT-OUT IS ONE-CLICK, OPT-IN IS NOT
 * ----------------------------------------------------------
 * RFC 8058 requires the unsubscribe to happen on a single unattended request,
 * and it still does. The INVERSE action does not get that treatment, because
 * the population that presses an unattended link is not the population that
 * meant to. Measured in production on 2026-08-12, with #5672 already merged:
 * one address unsubscribed at 12:40:53 and was back at `confirmed`/active at
 * 12:40:55 with `source_channel: resubscribe_link` — 1,5 seconds, the same
 * signature as the antiphishing scanner of #5674 (25 fetches in 7 seconds from
 * a Microsoft range). The re-subscribe was a `GET` on a link rendered onto the
 * unsubscribe confirmation page, i.e. the one door #5672 left open, and a
 * crawler walks through it exactly as it walks through every other link.
 *
 * So `action=resubscribe` now needs a `POST`. A `GET` renders the confirmation
 * form and WRITES NOTHING AT ALL — not even an event, so a scanner sweeping the
 * page cannot amplify itself into the database. The exception in
 * `isExplicitNewsletterReOptIn` (services/newsletterSubscribers.ts) is
 * untouched: a human who changes their mind still gets back in, in two clicks
 * instead of one.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { ensureAdminApp, getAdminDb } from './newsletterResendWebhookCore.js';
import { t, htmlLang, normalizeLocale } from './emailI18n.js';
import { resolveSubscriberLocale } from './lib/subscriberLocale.js';
import { forensicsFields } from './lib/requestForensics.js';
import { isNewsletterOptOutBinding, newsletterOptOutMillis, toEpochMillis } from './lib/newsletterOptOut.js';
import {
 isAddressSuppressed,
 isCrossChannelStop,
 isGlobalEmailOptOut,
 isTransactionalHardBlock,
} from './lib/emailSuppression.js';
import {
 CONFIRMATION_LINK_PROOF,
 CONFIRMATION_METHODS,
 hasConfirmationProof,
 hasSubscriberCreationStamp,
 hasSubscriptionBasis,
} from './lib/subscriberConsent.js';
import { REGISTRATION_TERMS_TEXT, REGISTRATION_TERMS_VERSION } from './lib/registrationTermsText.js';
import { isAccountDeletedTombstone } from './authAccountCleanup.js';
import { fulfillCompanyFollowIntents } from './companyFollowIntents.js';
import { eraseJobEmailAffinityProfile } from './lib/jobEmailAffinityStore.js';
import {
 verifyAutologinCode,
 resolveAutologinPolicy,
 revokedBeforeMs,
 isAutologinRevoked,
 revocationWatermarkFor,
} from './lib/autologinCode.js';
import {
 verifyNewsletterActionToken,
 mintNewsletterActionToken,
 resolveNewsletterTokenPolicy,
 legacyEmailToken,
 scopeForAction,
 TOKEN_SCOPES,
} from './lib/newsletterActionToken.js';

const BASE_URL = 'https://frontaliereticino.ch';
const ADVERTISING_OPT_OUT_FIELD = 'advertising_opt_out';
const ADVERTISING_REACTIVATED_AT_FIELD = 'advertising_reactivated_at';
// The registration sentence and its version live in ONE Functions module,
// pinned to services/consentTexts.ts by a test (the copy that used to sit here
// had stopped at 2026-09-15.1 while the site moved on).
// Where the preference-centre activations below happen, as `consent_origin`.
const PREFERENCE_CENTER_SURFACE = 'preference_center';

/**
 * `created_at` for a row that this activation turns into a relationship and
 * that has none — the dashboard and the signup monitors count by it. Only
 * when the row is KNOWN to lack every creation stamp: a merge write would
 * otherwise overwrite the real creation date with today.
 */
function creationStampIfMissing(data) {
 return data && !hasSubscriberCreationStamp(data)
  ? { created_at: FieldValue.serverTimestamp() }
  : {};
}
// Proxied by the CF Worker straight to this function (see UNSUB_PROXIES in
// infra/cloudflare-worker/locale-router.js) — bypasses the SPA/index.html
// catch-all so the confirmation page's own resubscribe link doesn't loop
// back into the `ac`-autologin dead end (App.tsx rejects a plain token link).
const ONE_CLICK_BASE_URL = `${BASE_URL}/disiscrivi-newsletter/`;
const BRAND_BLUE = '#2563EB';
const BRAND_DARK = '#0f172a';
const LIGHT_BG = '#f3f4f6';
const CARD_BG = '#ffffff';
const TEXT_COLOR = '#1f2937';
const MUTED_COLOR = '#6b7280';
const BORDER_COLOR = '#dbe2ea';

const ASSISTED_APPLICATION_ORDER_ID = /^[A-Za-z0-9_-]{1,200}$/;

function assistedApplicationOrderEmail(order) {
 const candidates = [order?.applicantEmail, order?.customerEmail];
 for (const candidate of candidates) {
 const value = String(candidate || '').trim().toLowerCase();
 if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320) return value;
 }
 return '';
}

/**
 * A signed confirmation link is a real possession check, so it may verify an
 * existing passwordless account (LinkedIn/Facebook without a provider-verified
 * address, subscriber shells). A password account is excluded: whoever set that
 * password never proved this address and must not inherit the owner's click.
 */
export function shouldVerifyEmailOnLinkClick(userRecord) {
 if (!userRecord || userRecord.emailVerified === true) return false;
 return !(userRecord.providerData || []).some((provider) => provider?.providerId === 'password');
}

async function markEmailVerifiedAfterLinkClick(userRecord) {
 if (!shouldVerifyEmailOnLinkClick(userRecord)) return;
 try {
 await getAuth().updateUser(userRecord.uid, { emailVerified: true });
 } catch (verifyErr) {
 // The session stays valid; only gates requiring a verified address stay closed.
 console.warn('[newsletterManage] Failed to mark email verified:', verifyErr?.message);
 }
}

async function mintNewsletterAuthSession(normalizedEmail) {
 let uid = null;
 try {
 ensureAdminApp();
 try {
 const userRecord = await getAuth().getUserByEmail(normalizedEmail);
 uid = userRecord.uid;
 await markEmailVerifiedAfterLinkClick(userRecord);
 } catch {
 const newUser = await getAuth().createUser({ email: normalizedEmail, emailVerified: true });
 uid = newUser.uid;
 }
 return { uid, authToken: uid ? await getAuth().createCustomToken(uid) : null };
 } catch (authErr) {
 console.warn('[newsletterManage] Failed to generate auth token:', authErr?.message);
 return { uid, authToken: null };
 }
}

/**
 * The link click is the moment a server-recorded follow intent may become a
 * CompanyAlert (functions/src/companyFollowIntents.js). Best-effort: the
 * confirmation/login response never changes because of it, and a failure
 * leaves the intents pending for the next click (or the browser replay).
 */
async function fulfillFollowIntentsOnClick(db, normalizedEmail, uid, via) {
 if (!uid) return null;
 try {
  return await fulfillCompanyFollowIntents({
   db,
   email: normalizedEmail,
   uid,
   normalizeKey: normalizeCompanyAlertKey,
   groupKey: companyFollowGroupKey,
   via,
  });
 } catch (err) {
  console.warn('[newsletterManage] company follow fulfilment failed (non-fatal):', err?.message || err);
  return null;
 }
}

function companyFollowFulfilledSummary(outcome) {
 if (!outcome || outcome.created + outcome.existing === 0) return null;
 return { created: outcome.created, existing: outcome.existing, pending: outcome.pending };
}

function normalizeEmail(value) {
 return String(value || '').trim().toLowerCase();
}

/**
 * Keep the preference-centre response aligned with the publisher sender. An
 * existing stop is still binding unless the reader explicitly reactivated
 * advertising after it; the marker is purpose-specific and cannot lift hard
 * address suppression or any other channel's stop.
 */
function hasAdvertisingReactivation(data) {
 if (!data || typeof data !== 'object') return false;
 if (isAddressSuppressed(data.status) || data[ADVERTISING_OPT_OUT_FIELD] !== false) return false;
 if (!isCrossChannelStop(data)) return false;
 const optOutAt = newsletterOptOutMillis(data);
 const explicitReactivationAt = toEpochMillis(data[ADVERTISING_REACTIVATED_AT_FIELD]);
 if (explicitReactivationAt != null) {
  return optOutAt == null || explicitReactivationAt > optOutAt;
 }
 const advertisingChoiceAt = toEpochMillis(data.advertising_opt_out_updated_at);
 return optOutAt != null && advertisingChoiceAt != null && advertisingChoiceAt > optOutAt;
}

function isAdvertisingPreferenceEnabled(data) {
 if (!data || typeof data !== 'object') return false;
 // Same floor as the advertising sender (services/publisherBlastMatch.mjs):
 // a row with no relationship — a profile-only sign-in row, the saved-jobs
 // digest record — receives no advertising, so the page must not say it does.
 if (!hasSubscriptionBasis(data)) return false;
 if (isAddressSuppressed(data.status)
  || data.consent_advertising === false
  || data[ADVERTISING_OPT_OUT_FIELD] === true) return false;
 if (!isCrossChannelStop(data)) return true;
 return hasAdvertisingReactivation(data);
}

/**
 * A successful CompanyAlert is the explicit completion act for the
 * double-opt-in follow-up. Keep the marker authoritative: a later confirm
 * must not re-open the action just because the historical source channel is
 * still `company_follow_button`.
 */
async function clearCompanyFollowFollowupPending(db, email) {
 const ref = db.collection('newsletter_subscribers').doc(email);
 const snapshot = await ref.get();
 if (!snapshot.exists) return;
 if (snapshot.data()?.company_follow_followup_pending !== false) {
  await ref.set({ company_follow_followup_pending: false }, { merge: true });
 }
}

/**
 * The LEGACY credential check: `HMAC(secret, <email>)`, unscoped and undated.
 *
 * Kept, exported and still true, because every email ever sent carries one of
 * these and the compatibility phase is open (lib/newsletterActionToken.js). It
 * is no longer the gate, though — `verifyNewsletterActionToken` is, and it
 * applies this same derivation as one of two accepted shapes plus the sunset
 * that ends it. The derivation itself now lives in that module so the three
 * places that used to compute it (here, newsletterUrls.js,
 * newsletterConfirmationEmail.js — with two different normalisations between
 * them) cannot drift apart again.
 */
export function verifyHmacToken(email, token, secret) {
 if (!secret || !email || !token) return false;
 const expected = legacyEmailToken(email, secret);
 try {
 return timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(expected, 'hex'));
 } catch {
 return false;
 }
}

function escapeHtmlAttr(value) {
 return String(value == null ? '' : value)
 .replace(/&/g, '&amp;')
 .replace(/</g, '&lt;')
 .replace(/>/g, '&gt;')
 .replace(/"/g, '&quot;')
 .replace(/'/g, '&#39;');
}

/**
 * Is this credential good enough to record an OPT-OUT? (#5685)
 *
 * Two shapes are accepted, and only for leaving:
 *  - the plain email HMAC (`token`), which is what the RFC 8058 one-click link
 *    and every /disiscrivi-newsletter/ URL carry;
 *  - an AUTHENTIC autologin code (`ac`) of ANY age and ANY revocation state,
 *    including one belonging to a subscriber with `autologin_enabled:false`.
 *
 * The second is the separation of powers. Once `ac` can expire, the footer
 * unsubscribe link of every email already sitting in every inbox would stop
 * working at the moment of expiry — the SPA rejects a bare email+token link, so
 * `ac` is the only credential most of those links have. Expiring the exit is
 * the one outcome this wave must not produce: it exists because of an LPD art.
 * 25/32 complaint about an unsubscribe link that did not work.
 *
 * Accepting a stale code here costs nothing. The only thing its holder can do
 * is remove that address from our lists — which the eternal one-click token has
 * always allowed anyone holding the link to do. Refusing is the actual harm.
 *
 * NOT symmetric: `resubscribe` never takes this path. An authentic-but-stale
 * code must not be able to put somebody back on a list (that is the #5672
 * resurrection loop). Opt-out only, forever; opt-in only with a live session.
 *
 * Since #5704 the first shape is `unsubscribe`-SCOPED — a confirm or preferences
 * token no longer opts anybody out, and vice versa. What did not change, and
 * must not: an authentic unsubscribe credential of EITHER shape, of any age,
 * gets its holder out. `verifyNewsletterActionToken` decides the unsubscribe
 * scope before it reads a single policy value, so neither the legacy sunset nor
 * any TTL can close the exit; a legacy token from an archive of any age still
 * works here. That is the same guarantee `canOptOut` gives on the `ac` side.
 *
 * @param {string} email
 * @param {string} token
 * @param {string} secret
 * @param {{policy?: object}} [opts] resolved token policy; omitted means "read
 *   process.env", which is right for tests and for the scripts/ side. It cannot
 *   change the verdict for an authentic token — see above — only the reason
 *   string a forged one comes back with.
 * @returns {{ok: boolean, viaEmailToken: boolean, viaAutologin: boolean,
 *   verdict: object, autologinVerdict?: object}} both graded verdicts ride
 *   along, and they are the point of the refusal log in the handler: the exit is
 *   the action the LPD complaint was about, so "why exactly did this one get
 *   refused" has to be answerable HERE too. Without them every unsubscribe
 *   refusal — bad signature, malformed token, wrong address, an `ac` past its
 *   TTL — logs as the same generic `no_credential`, which is the one shape that
 *   tells an operator nothing.
 */
export function verifyOptOutCredential(email, token, secret, { policy } = {}) {
 const verdict = verifyNewsletterActionToken(email, token, TOKEN_SCOPES.UNSUBSCRIBE, { secret, policy });
 if (verdict.canPerform) return { ok: true, viaEmailToken: true, viaAutologin: false, verdict };
 // No policy argument, deliberately: nothing configurable may reach this
 // decision. verifyAutologinCode's `canOptOut` is `authentic` and nothing else.
 const acVerdict = verifyAutologinCode(email, token, { secret });
 return {
 ok: acVerdict.canOptOut,
 viaEmailToken: false,
 viaAutologin: acVerdict.canOptOut,
 verdict,
 autologinVerdict: acVerdict,
 };
}

/**
 * The re-subscribe control, and it is a FORM, never an `<a href>` (#5711).
 *
 * A link is something a crawler follows; a form is something a person submits.
 * That is the entire mechanism — no bot detection, no UA allowlist, nothing that
 * has to be kept up to date against whoever is scanning this month. The
 * mail-security scanners that produced the 1,5-second reactivation issue
 * requests, they do not fill in and post forms.
 *
 * `method="POST"` and no `formaction`/`target` games: the browser sends the
 * hidden fields as a body, the Worker
 * (infra/cloudflare-worker/locale-router.js) forwards method+body verbatim via
 * `new Request(upstream, request)`, and functions/index.js merges body over
 * query — so the same handler sees the same params it always did.
 */
function buildResponseHtml({ title, message, showResubscribe, email, token, locale }) {
 const lang = normalizeLocale(locale);
 const resubscribeBlock = showResubscribe
 ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;">
 <tr><td align="center">
 <form method="POST" action="${ONE_CLICK_BASE_URL}" style="margin:0;">
 <input type="hidden" name="action" value="resubscribe">
 <input type="hidden" name="email" value="${escapeHtmlAttr(email)}">
 <input type="hidden" name="token" value="${escapeHtmlAttr(token)}">
 <input type="hidden" name="lang" value="${escapeHtmlAttr(lang)}">
 <button type="submit" style="display:inline-block;background:${BRAND_BLUE};color:#ffffff;border:0;text-decoration:none;padding:14px 28px;border-radius:12px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;">
 ${t(lang, 'manageResubscribeLink')}
 </button>
 </form>
 </td></tr>
 </table>`
 : '';

 return `<!DOCTYPE html>
<html lang="${htmlLang(lang)}">
<head>
 <meta charset="UTF-8">
 <meta name="viewport" content="width=device-width, initial-scale=1.0">
 <title>${title} – ${t(lang, 'brandName')}</title>
 <style>body { margin:0; padding:0; background:${LIGHT_BG}; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; }</style>
</head>
<body>
 <table width="100%" cellpadding="0" cellspacing="0" style="background:${LIGHT_BG};padding:48px 16px;">
 <tr><td align="center">
 <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
 <tr><td style="text-align:center;padding-bottom:24px;">
 <a href="${BASE_URL}" style="text-decoration:none;">
 <div style="font-size:22px;font-weight:800;color:${BRAND_BLUE};">${t(lang, 'brandName')}</div>
 <div style="font-size:12px;color:${MUTED_COLOR};letter-spacing:.04em;">${t(lang, 'brandTagline')}</div>
 </a>
 </td></tr>
 <tr><td style="background:${CARD_BG};border:1px solid ${BORDER_COLOR};border-radius:16px;padding:32px 28px;text-align:center;">
 <div style="font-size:24px;font-weight:800;color:${BRAND_DARK};padding-bottom:12px;">${title}</div>
 <div style="font-size:15px;line-height:1.6;color:${TEXT_COLOR};">${message}</div>
 ${resubscribeBlock}
 </td></tr>
 <tr><td style="text-align:center;padding:20px 0;">
 <a href="${BASE_URL}" style="font-size:14px;color:${BRAND_BLUE};text-decoration:none;font-weight:600;">${t(lang, 'manageBackToSite')} →</a>
 </td></tr>
 </table>
 </td></tr>
 </table>
</body>
</html>`;
}

const MAX_ALERTS_PER_USER = 10;
// Company-pinned alerts get their own budget — see MAX_COMPANY_ALERTS_PER_USER
// in services/jobAlertService.ts for the reasoning. Mirrored here because the
// functions bundle cannot import outside `functions/`; parity is pinned by
// tests/company-alert.test.ts.
//
// Raised 10 → 20 with the per-recipient grouping in
// scripts/send-company-alerts.mjs (residuo #5283): the old 10 was standing in
// for grouping that did not exist, not for a real limit on how many employers
// someone may follow. It is pinned to COMPANY_ALERT_MAX_TOTAL_CARDS so a
// recipient's entire follow set always fits in one email.
const MAX_COMPANY_ALERTS_PER_USER = 20;
const ALERT_LIST_FIELDS = ['keywords', 'locations', 'sectors'];

function parseCsvList(value) {
 if (value === undefined || value === null) return undefined;
 if (Array.isArray(value)) {
 const items = value.map((v) => String(v || '').trim()).filter(Boolean);
 return items.slice(0, 20).map((v) => v.slice(0, 60));
 }
 const raw = String(value);
 const items = raw.split(',').map((v) => v.trim()).filter(Boolean);
 return items.slice(0, 20).map((v) => v.slice(0, 60));
}

function normalizeFrequency(value) {
 if (value === undefined || value === null) return undefined;
 const v = String(value).trim().toLowerCase();
 // 'immediate' (#5012 phase 2) is the CompanyAlert cadence: it routes the alert
 // to scripts/send-company-alerts.mjs (event-driven on a new job) instead of the
 // daily digest. Accepted here so an alert created or edited through the
 // /preferenze-newsletter/ token link round-trips the same shape the in-app
 // path writes — rejecting it would have made the token path silently rewrite a
 // followed employer back onto the digest, the "same field, two writers,
 // different values" failure #5151 was extracted to prevent.
 if (v === 'daily' || v === 'weekly' || v === 'immediate') return v;
 return null; // explicit invalid sentinel
}

function normalizeBool(value) {
 if (value === undefined || value === null) return undefined;
 if (value === true || value === 'true' || value === '1' || value === 1) return true;
 if (value === false || value === 'false' || value === '0' || value === 0) return false;
 return undefined;
}

/**
 * Canonical CompanyAlert key (#5012).
 *
 * MUST stay byte-equivalent to `baseCompanySlug`
 * (build-plugins/shared/companyProfileSlug.mjs) — the Cloud Functions bundle
 * cannot import anything outside `functions/`, so this is a deliberate,
 * pinned deployment-boundary mirror rather than a second policy. Parity is
 * asserted by tests/company-alert.test.ts, including the brand aliases.
 */
// The Functions bundle is deployed from `functions/` and cannot import the
// build-plugin tree. Keep the deployment-boundary mirror explicit and parity
// tested against build-plugins/shared/brandCanonicalMap.mjs; this is the same
// canonical map, not a second policy.
const BRAND_ALIAS_TO_CANONICAL = Object.freeze({
 guess: 'guess-europe-sagl',
 'guess-europe': 'guess-europe-sagl',
 'guess-sagl': 'guess-europe-sagl',
 'guess-europe-switzerland': 'guess-europe-sagl',
 'guess-ticino': 'guess-europe-sagl',
 'migros-ticino': 'migros',
 'gruppo-migros': 'migros',
 medacta: 'medacta-international-sa',
 'medacta-international': 'medacta-international-sa',
 'medacta-sa': 'medacta-international-sa',
 'medacta-italia': 'medacta-international-sa',
 'medacta-rancate': 'medacta-international-sa',
 casale: 'casale-sa',
 'casale-lugano': 'casale-sa',
 'casale-chemical': 'casale-sa',
 'casale-group': 'casale-sa',
 'solothurner-spitaeler': 'soh-solothurner-spitaeler',
 kssg: 'hoch-health',
 spz: 'paraplegie',
 stgag: 'spital-thurgau',
 'bewerbermanagement-stellen': 'tschuggen',
 'burgenstock-collection': 'buergenstock-hotels',
 'gkb-jobservice': 'gkb',
 'bewerbungsmanagement-spital-davos': 'spital-davos',
 'kzu-recruiting': 'kzu',
 'diakoniewerk-neumuenster': 'spital-zollikerberg',
 'capri-holdings-michael-kors-versace': 'michael-kors',
 usi: 'usi-universita-della-svizzera-italiana',
 'ospedale-malcantonese-oscam-fondazione-giuseppe-rossi': 'oscam-ospedale-e-casa-anziani-malcantonese',
 'dein-neuer-job-erfassen-modellieren-und-verarbeiten-von-strukturierten-sowie-unstrukturierten-daten-durchfuhren-von-ad-hoc-analysen-und-a': 'banca-cler',
 'zurich-insurance-sede-ticino': 'zurich-insurance',
 'ente-ospedaliero-cantonale-eoc': 'eoc-ente-ospedaliero-cantonale',
 'corner-banca-sa': 'corner-banca',
 yellowshark: 'yellowshark-ag',
 'pemsa-sa': 'pemsa',
 'lonza-group': 'lonza',
 'lonza-ag': 'lonza',
 'denner-ag': 'denner',
 'denner-sa': 'denner',
 ipersonal: 'ipersonal-ag',
 'die-schweizerische-post-ag': 'die-schweizerische-post',
 'post-ch-ag': 'die-schweizerische-post',
 'raiffeisen-schweiz': 'raiffeisen',
 'equans-switzerland-ag': 'equans-switzerland',
 'pwc-schweiz': 'pwc-switzerland',
 'nestle-sa': 'nestle',
 'emil-frey-schweiz': 'emil-frey',
 'implenia-schweiz-ag': 'implenia',
 'emmi-group': 'emmi',
 'siegfried-ag': 'siegfried',
 'amag-group-ag': 'amag-group',
 'hirslanden-ag': 'hirslanden-klinik',
 swica: 'swica-gesundheitsorganisation',
 helvetia: 'helvetia-versicherungen',
 sunrise: 'sunrise-communications-ag',
 'hopital-du-jura': 'hopital-du-jura-h-ju',
 'hopital-riviera-chablais': 'hopital-riviera-chablais-hrc',
 'reseau-hospitalier-neuchatelois': 'reseau-hospitalier-neuchatelois-rhne',
 etavis: 'etavis-ag',
 'tschuggen-collection-ag': 'tschuggen-collection',
 'bucherer-sa': 'bucherer',
 'honegger-sa': 'honegger-ag',
});

// Deployment-boundary mirror of build-plugins/shared/companyFollowGroups.mjs
// (member slug → group key), parity-tested by tests/company-alert.test.ts.
// Following one member follows the whole group, so a second pin on another
// member of the same group returns the existing follow instead of a duplicate.
const COMPANY_FOLLOW_GROUP_KEY = Object.freeze({
 coop: 'coop',
 'coop-genossenschaft': 'coop',
});

export function companyFollowGroupKey(slug) {
 const s = String(slug || '');
 return COMPANY_FOLLOW_GROUP_KEY[s] || s;
}

export function normalizeCompanyAlertKey(value) {
 const norm = (x) => String(x || '')
 .toLowerCase()
 .normalize('NFD')
 .replace(/[\u0300-\u036f]/g, '')
 .replace(/[^a-z0-9]+/g, ' ')
 .trim();
 const n = norm(value);
 if (!n) return '';
 if (n.includes('lidl')) return 'lidl';
 const slug = n.replace(/\s+/g, '-');
 return BRAND_ALIAS_TO_CANONICAL[slug] || slug;
}

function alertIdempotencyKey({ email, keywords, locations, sectors, frequency, companyPin, jobPin }) {
 const material = JSON.stringify({
  version: 1,
  email,
  keywords: [...keywords].sort(),
  locations: [...locations].sort(),
  sectors: [...sectors].sort(),
  frequency,
  companyPin: companyPin || null,
  jobPin: jobPin || null,
 });
 return `v1_${createHash('sha256').update(material).digest('hex').slice(0, 32)}`;
}

function safeFollowupPath(value) {
 const raw = String(value || '').trim();
 if (!raw.startsWith('/') || raw.startsWith('//')) return null;
 try {
  const parsed = new URL(raw, BASE_URL);
  return parsed.origin === BASE_URL ? parsed.pathname || '/' : null;
 } catch {
  return null;
 }
}

function serializeAlertDoc(id, data) {
 const created = data?.createdAt;
 const lastMatched = data?.lastMatchedAt;
 return {
 id,
 keywords: Array.isArray(data?.keywords) ? data.keywords : [],
 locations: Array.isArray(data?.locations) ? data.locations : [],
 sectors: Array.isArray(data?.sectors) ? data.sectors : [],
 frequency: typeof data?.frequency === 'string' ? data.frequency : 'weekly',
 frequencyOverride: data?.frequencyOverride === true,
 // `active` is SOLELY the soft-delete flag written by
 // services/jobAlertService.ts's deleteAlert() — never a pause signal.
 // `paused` is the dedicated, orthogonal pause/resume flag written by
 // update_alert below. Issue #4298 follow-up fix.
 active: data?.active !== false,
 paused: data?.paused === true,
 // Pinned scope (#5012). Omitting these made a company/job alert look like an
 // unfiltered alert to /preferenze-newsletter/, so the user could not see or
 // manage what they had followed.
 specificCompanyKey: typeof data?.specificCompanyKey === 'string' && data.specificCompanyKey
 ? data.specificCompanyKey
 : null,
 specificJobId: typeof data?.specificJobId === 'string' && data.specificJobId
 ? data.specificJobId
 : null,
 email: typeof data?.email === 'string' ? data.email : null,
 createdAt: created && typeof created.toMillis === 'function'
 ? new Date(created.toMillis()).toISOString()
 : (typeof created === 'string' ? created : null),
 lastMatchedAt: lastMatched && typeof lastMatched.toMillis === 'function'
 ? new Date(lastMatched.toMillis()).toISOString()
 : (typeof lastMatched === 'string' ? lastMatched : null),
 };
}

/**
 * How close to the opt-out a re-subscribe has to land, from the SAME user
 * agent, before it is read as a scan rather than a change of mind (#5711).
 *
 * 10 seconds, and deliberately short. The POST requirement is what actually
 * stops the scanners; this is the second layer, aimed at the one that does
 * submit forms. A window measured in minutes would start refusing real
 * misclicks — somebody who opts out, reads the confirmation, and immediately
 * realises they meant the other list — and the production signature being
 * defended against is 1,5 seconds, not 5 minutes. A refusal is recoverable
 * anyway: the page comes back with the form on it, and the next press lands
 * outside the window.
 */
const RESUBSCRIBE_BURST_WINDOW_MS = 10_000;

export async function handleSubscriptionManagement({ action, email, token, locale, secret, method = 'GET', mode = undefined, autologinPolicy = undefined, tokenPolicy = undefined, mintAuthSession = mintNewsletterAuthSession, enabled = undefined, subscribed = undefined, alertId = undefined, keywords = undefined, locations = undefined, sectors = undefined, frequency = undefined, frequencyOverride = undefined, active = undefined, paused = undefined, specificCompanyKey = undefined, specificJobId = undefined, emailConsentGiven = undefined, dailyBriefFrequency = undefined, advertisingEnabled = undefined, assistedApplicationOrderId = undefined, applicationConciergeServiceId = undefined, forensics = undefined, db: injectedDb }) {
 const db = injectedDb || getAdminDb();
 // Defaults to GET, i.e. FAIL-CLOSED. A caller that forgets to thread the verb
 // through cannot re-subscribe anybody; the opposite default would make the
 // #5711 guard silently vacuous the first time this function grows a second
 // entrypoint, which is the failure mode the EDGE_PUSHED_FILES gate had.
 const httpMethod = String(method || 'GET').trim().toUpperCase();
 // Allowlist-copied and error-swallowing by construction (see forensicsFields):
 // a hostile or broken forensics object contributes {} and every action below
 // behaves exactly as it did before.
 const forensicFields = forensicsFields(forensics);
 const normalizedEmail = normalizeEmail(email);
 // One policy read for the whole call: exchange_auth_code grades against it and
 // revoke_autologin refuses under `legacy` (see there).
 const acPolicy = autologinPolicy || resolveAutologinPolicy();
 // The `token` policy (#5704), same shape and same reasoning: the caller
 // (functions/index.js) resolves it from Remote Config so the window can be
 // widened, narrowed or switched off without a deploy. Omitted — tests, and the
 // scripts/ side — it falls back to process.env.
 const tokenPol = tokenPolicy || resolveNewsletterTokenPolicy();

 // The ONLY observable signal that the expiry is refusing anybody (#5685).
 //
 // Without it the first symptom of a mis-set TTL is a complaint: every refusal
 // is an HTTP 403 indistinguishable in Cloud Logging from the `invalid_auth_code`
 // that anti-phishing scanners generate all day (35 hits, 25 inside 7 seconds,
 // measured on this domain), so "are 0 or 3.000 people locked out?" has no
 // answer and the rollback has no trigger. One structured line per refusal makes
 // it a log-based metric — refused-by-reason over exchanges — which is the
 // number the rollback decision needs.
 //
 // Deliberately NOT logged: the address and the code. The reason and the scheme
 // are the whole diagnostic, and this is a public repo's production log.
 //
 // `legacy_sunset` was missing from the first version of this line and is not a
 // nicety: with `mintScheme: legacy` and `ttlDays: 0` — today's state — setting
 // NEWSLETTER_AC_LEGACY_SUNSET alone expires EVERY code in circulation on one
 // date, and it is the only one of the three parameters that can do that. A
 // monitor reading `mint_scheme` and `ttl_days` would have watched the whole
 // population get locked out while reporting the policy unchanged.
 const acPolicyFields = () => ({
 mint_scheme: acPolicy.mintScheme,
 ttl_days: acPolicy.ttlDays,
 legacy_sunset: Number.isFinite(acPolicy.legacySunsetMs)
 ? new Date(acPolicy.legacySunsetMs).toISOString().slice(0, 10)
 : null,
 });
 const refuseAutologin = (reason, scheme) => {
 console.warn('[exchange_auth_code] refused', JSON.stringify({
 reason,
 scheme: scheme || 'unparsed',
 ...acPolicyFields(),
 }));
 };

 // The DENOMINATOR, and #5724's reason for existing.
 //
 // `refuseAutologin` above counts the codes turned away. On its own that count
 // answers nothing: measured over the seven days before this line existed, this
 // endpoint served 335-502 exchanges a day against 0-10 refusals, and the
 // refusals are dominated by anti-phishing scanners rather than by policy. Only
 // the RATIO says whether a policy change is locking people out, and a ratio
 // needs both halves emitted by the same code path.
 //
 // The alternative denominator — Cloud Run's own request log — was rejected on
 // purpose: it keys on a URL that carries the address AND the `ac` code in the
 // clear, so the metric would be built on the one record this feature is trying
 // to stop depending on.
 //
 // `scheme` is the second reason this line exists. It is the ONLY place the
 // legacy → v1 migration is observable: on the day of the flip, "what share of
 // the codes still in circulation is legacy?" decides whether a sunset date is
 // safe to set, and nothing else in the system can answer it.
 //
 // `age_days` is the third. It is null for legacy by construction (a legacy code
 // carries no issue date — see parseAutologinCode), and once v1 is minting it
 // becomes the evidence for the TTL itself: the age distribution of ACCEPTED
 // codes is exactly the population a given NEWSLETTER_AC_TTL_DAYS would have
 // refused, measurable BEFORE the value is set.
 //
 // `console.log`, not `warn`: a success is INFO. Same redaction rule as the
 // refusal — never the address, never the code.
 const acceptAutologin = (verdict) => {
 console.log('[exchange_auth_code] accepted', JSON.stringify({
 scheme: verdict?.scheme || 'unparsed',
 ...acPolicyFields(),
 age_days: Number.isFinite(verdict?.issuedAtMs)
 ? Math.floor((Date.now() - verdict.issuedAtMs) / 86_400_000)
 : null,
 }));
 };

 // Try to get locale from subscriber record
 let lang = normalizeLocale(locale);
 if (!locale && normalizedEmail && normalizedEmail.includes('@')) {
 try {
 const subDoc = await db.collection('newsletter_subscribers').doc(normalizedEmail).get();
 if (subDoc.exists) {
 const subData = subDoc.data();
 lang = resolveSubscriberLocale(subData);
 }
 } catch { /* fallback to 'it' */ }
 }

 const validActions = ['unsubscribe', 'unsubscribe_all', 'resubscribe', 'confirm', 'exchange_auth_code', 'get_autologin_status', 'toggle_autologin', 'revoke_autologin', 'get_full_status', 'toggle_newsletter_subscription', 'delete_alert', 'update_alert', 'create_alert', 'set_daily_brief_frequency', 'set_advertising_opt_out'];
 if (!validActions.includes(action)) {
 return { status: 400, html: buildResponseHtml({ title: t(lang, 'manageErrorTitle'), message: t(lang, 'manageErrorInvalidAction'), showResubscribe: false, email: '', token: '', locale: lang }) };
 }

 if (!normalizedEmail || !normalizedEmail.includes('@')) {
 return { status: 400, html: buildResponseHtml({ title: t(lang, 'manageErrorTitle'), message: t(lang, 'manageErrorMissingParams'), showResubscribe: false, email: '', token: '', locale: lang }) };
 }

 // ── exchange_auth_code: grade the autologin code, return a fresh custom token ──
 //
 // This is the ONLY place an `ac` string becomes a Firebase session, so it is
 // the only place the credential's lifetime can be enforced (#5685). The
 // grading itself lives in lib/autologinCode.js; what happens here is the
 // policy read, the per-subscriber state read, and the refusal.
 if (action === 'exchange_auth_code') {
 const policy = acPolicy;

 // Signature first, WITHOUT touching Firestore: a forged code must cost a
 // hash and nothing else, or this endpoint becomes a free read amplifier for
 // anyone who can guess an address.
 const verdict = verifyAutologinCode(normalizedEmail, token, { secret, policy });
 if (!verdict.authentic) {
 refuseAutologin('invalid_auth_code', verdict.scheme);
 return { status: 403, json: { success: false, error: 'invalid_auth_code' } };
 }

 // ONE read of the subscriber document serves both per-subscriber gates — the
 // pre-existing `autologin_enabled` opt-out and the new
 // `autologin_revoked_before` watermark — so revocation costs no extra read.
 let optedOut = false;
 let revokedBefore = null;
 try {
 const subDoc = await db.collection('newsletter_subscribers').doc(normalizedEmail).get();
 if (subDoc.exists) {
 const data = subDoc.data() || {};
 optedOut = data.autologin_enabled === false;
 revokedBefore = revokedBeforeMs(data.autologin_revoked_before);
 }
 } catch (readErr) {
 console.error('[exchange_auth_code] subscriber state read failed:', readErr?.message || readErr);
 refuseAutologin('account_state_unavailable', verdict.scheme);
 return { status: 503, json: { success: false, error: 'account_state_unavailable' } };
 }

 // Same rule the module applies, from the same function — this branch grades
 // the signature BEFORE the Firestore read, so the watermark has to be applied
 // here rather than inside verifyAutologinCode. Two call sites, one rule.
 const revoked = isAutologinRevoked(verdict, revokedBefore, policy);

 // Enforce opt-out: even with an authentic code, refuse to mint a custom token
 // when the subscriber has disabled autologin. This invalidates previously
 // sent links (forwarded/archived) the moment the flag flips.
 //
 // `optOutEligible: true` on every refusal below is the contract the SPA
 // needs: the code cannot open a session, but it is still good enough to
 // record an opt-out (verifyOptOutCredential), so App.tsx must offer the exit
 // instead of "Link non valido".
 if (optedOut) {
 refuseAutologin('autologin_disabled', verdict.scheme);
 return { status: 403, json: { success: false, error: 'autologin_disabled', optOutEligible: true } };
 }
 if (revoked) {
 refuseAutologin('auth_code_revoked', verdict.scheme);
 return { status: 403, json: { success: false, error: 'auth_code_revoked', optOutEligible: true } };
 }
 if (verdict.expired) {
 refuseAutologin('auth_code_expired', verdict.scheme);
 return { status: 403, json: { success: false, error: 'auth_code_expired', optOutEligible: true } };
 }
 // Stamped in the future: authentic, but immune to both gates above, so it is
 // refused on its own terms rather than silently trusted (see the futureDated
 // note in lib/autologinCode.js). Named distinctly because the operator
 // response is different — this one says a MINTER has a wrong clock.
 if (verdict.futureDated) {
 refuseAutologin('auth_code_not_yet_valid', verdict.scheme);
 return { status: 403, json: { success: false, error: 'auth_code_not_yet_valid', optOutEligible: true } };
 }

 try {
 ensureAdminApp();
 let uid = null;
 const orderId = String(assistedApplicationOrderId || '').trim();
 const conciergeId = String(applicationConciergeServiceId || '').trim();
 if (orderId && conciergeId) return { status: 400, json: { success: false, error: 'ambiguous_payment_recovery' } };
 if (orderId) {
  if (!ASSISTED_APPLICATION_ORDER_ID.test(orderId)) {
   return { status: 400, json: { success: false, error: 'invalid_assisted_application_order' } };
  }
  const orderSnapshot = await db.collection('assisted_applications').doc(orderId).get();
  const order = orderSnapshot.exists ? orderSnapshot.data() || {} : null;
  if (!order || assistedApplicationOrderEmail(order) !== normalizedEmail || !String(order.userId || '').trim()) {
   return { status: 403, json: { success: false, error: 'invalid_assisted_application_order' } };
  }
  // The signed email code proves the recipient. Reusing the order's owner UID
  // keeps the session attached to anonymous checkouts as well as registered
  // accounts, which is required by the Firestore ownership and payment APIs.
  const ownerRecord = await getAuth().getUser(String(order.userId).trim());
  uid = ownerRecord.uid;
 } else if (conciergeId) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(conciergeId)) {
   return { status: 400, json: { success: false, error: 'invalid_application_concierge_service' } };
  }
  const snapshot = await db.collection('application_concierge_services').doc(conciergeId).get();
  const service = snapshot.exists ? snapshot.data() || {} : null;
  const recipientEmail = String(service?.customerEmail || service?.applicantEmail || '').trim().toLowerCase();
  if (!service || recipientEmail !== normalizedEmail || !String(service.userId || '').trim()) {
   return { status: 403, json: { success: false, error: 'invalid_application_concierge_service' } };
  }
  // A signed recipient credential proves access; a bare service ID never does.
  const owner = await getAuth().getUser(String(service.userId).trim());
  const ownerEmail = String(owner.email || '').trim().toLowerCase();
  const anonymousOwner = !owner.email && !owner.phoneNumber && !(owner.providerData || []).length;
  if (owner.disabled || (!anonymousOwner && ownerEmail !== normalizedEmail)) {
   return { status: 403, json: { success: false, error: 'invalid_application_concierge_service' } };
  }
  uid = owner.uid;
 } else {
  // A dated code under a TTL is a current possession check of the address, so it
  // verifies an existing account. Without a TTL, or with a legacy code, an old
  // link would verify too: those leave the account as it is.
  const provesAddress = verdict.scheme === 'v1' && policy.ttlDays > 0;
  try {
   const userRecord = await getAuth().getUserByEmail(normalizedEmail);
   uid = userRecord.uid;
   if (provesAddress) await markEmailVerifiedAfterLinkClick(userRecord);
  } catch {
   const newUser = await getAuth().createUser({ email: normalizedEmail, emailVerified: true });
   uid = newUser.uid;
  }
 }
 if (uid) {
 // Autologin authenticates the session; it does not witness a newsletter
 // consent action. Account-deletion tombstones stay in place until the
 // authenticated app reaches its ordinary, explicit registration path.
 const authToken = await getAuth().createCustomToken(uid);
 // AFTER the token is actually minted, not before: the metric counts sessions
 // that were really handed out, so a `createCustomToken` failure lands in the
 // catch below and inflates neither half of the ratio.
 acceptAutologin(verdict);
 return { status: 200, json: { success: true, authToken } };
 }
 return { status: 500, json: { success: false, error: 'uid_not_found' } };
 } catch (authErr) {
 console.error('[exchange_auth_code] Failed:', authErr?.message);
 return { status: 500, json: { success: false, error: 'token_generation_failed' } };
 }
 }

 // ── The credential gate, now READ AGAINST THE ACTION (#5704) ──────────────
 //
 // Every action below used to accept the same string: one HMAC over the bare
 // address, minted identically by the confirmation email, the unsubscribe link,
 // the re-subscribe link and the preferences link, and never expiring. Confirming
 // a subscription and ending one were separated by nothing but the `action`
 // parameter the holder of the link types for themselves.
 //
 // `scopeForAction` is a closed table: an action that ever gets added to
 // `validActions` without an entry there arrives here with a null scope and is
 // refused, rather than silently inheriting the universal credential.
 //
 // The opt-out keeps the WIDER check it got in #5685 — an authentic autologin
 // code of any age also gets somebody out — and keeps it unconditionally: the
 // unsubscribe scope is graded before any policy value is read, so no sunset and
 // no TTL can reach it.
 const requiredScope = scopeForAction(action);
 if (action === 'unsubscribe_all' && httpMethod !== 'POST') {
 return { status: 405, json: { success: false, error: 'method_not_allowed' } };
 }
 const optOut = action === 'unsubscribe'
 ? verifyOptOutCredential(normalizedEmail, token, secret, { policy: tokenPol })
 : (() => {
   const verdict = verifyNewsletterActionToken(normalizedEmail, token, requiredScope, { secret, policy: tokenPol });
   return { ok: verdict.canPerform, viaEmailToken: true, viaAutologin: false, verdict };
 })();

 if (!optOut.ok) {
 // The ONLY observable signal that the scoping or the expiry is refusing
 // anybody, and the same reasoning as refuseAutologin above: without it, a
 // mis-set TTL or a sunset date set a year early is an HTTP 403 that looks
 // exactly like the ones anti-phishing scanners generate all day, so "is this
 // refusing 0 people or 3.000?" has no answer and the rollback has no trigger.
 // Deliberately NOT logged: the address and the token. This is a public repo's
 // production log, and the reason plus the shape is the whole diagnostic.
 console.warn('[newsletterManage] token refused', JSON.stringify({
   action,
   required_scope: requiredScope,
   reason: optOut.verdict?.reason || 'no_credential',
   scheme: optOut.verdict?.scheme || 'unparsed',
   // Only `unsubscribe` has a second credential to fall back on, so this key
   // appears only there — and it is the half that matters, because it is the
   // one that says whether somebody holding a real but stale `ac` was turned
   // away from the exit.
   ac_reason: optOut.autologinVerdict?.reason,
   mint_scheme: tokenPol.scheme,
   confirm_ttl_days: tokenPol.confirmTtlDays,
 }));
 // JSON-returning actions (called from SPA) report invalid_token as JSON.
 const jsonActions = new Set([
 'get_autologin_status',
 'toggle_autologin',
 'revoke_autologin',
 'get_full_status',
 'toggle_newsletter_subscription',
 'unsubscribe_all',
 'resubscribe',
 'delete_alert',
 'update_alert',
 'create_alert',
 ]);
 if (jsonActions.has(action)) {
 return { status: 403, json: { success: false, error: 'invalid_token' } };
 }
 return { status: 403, html: buildResponseHtml({ title: t(lang, 'manageErrorTitle'), message: t(lang, 'manageErrorInvalidToken'), showResubscribe: false, email: '', token: '', locale: lang }) };
 }

 // The re-subscribe control on the pages below is a FORM (#5711), and the token
 // it posts must be a RESUBSCRIBE token. The one that just arrived is scoped to
 // `unsubscribe` on the opt-out page, so echoing it back — which is what this
 // code did when there was only one token — would render a button that answers
 // "Link non valido" one click later: the same defect #5685 removed from this
 // page, in a new shape. Minted fresh instead.
 //
 // Handing a resubscribe token to whoever presented a valid unsubscribe one is
 // not a widening: it is exactly what the single pre-#5704 token already did,
 // and the misclick path this control exists for (opt out, read the page,
 // realise it was the wrong list) is #5711's own design. What gates it is
 // untouched — a POST, the 10-second burst window, and `showResubscribe:
 // optOut.viaEmailToken`, which keeps the form off the page entirely when the
 // opt-out came from an autologin code.
 const resubscribeFormToken = () => (
 mintNewsletterActionToken(normalizedEmail, TOKEN_SCOPES.RESUBSCRIBE, { secret, policy: tokenPol }) || token
 );

 // A confirmed link, a deliberate resubscribe POST, and the preferences
 // centre's explicit "on" action are all valid re-registration methods after
 // account deletion. Their writes clear the lifecycle marker below.

 if (action === 'get_autologin_status') {
 try {
 const subDoc = await db.collection('newsletter_subscribers').doc(normalizedEmail).get();
 // Default: enabled (field absent = true for backward compat)
 const isEnabled = subDoc.exists ? subDoc.data()?.autologin_enabled !== false : true;
 return { status: 200, json: { success: true, enabled: isEnabled } };
 } catch (err) {
 console.error('[get_autologin_status] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'read_failed' } };
 }
 }

 if (action === 'toggle_autologin') {
 const desired = enabled === true || enabled === 'true' || enabled === '1';
 try {
 const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
 const existingSubscriber = await subscriberRef.get();
 if (!existingSubscriber.exists) {
  return { status: 404, json: { success: false, error: 'subscriber_not_found' } };
 }
 await subscriberRef.set({
 email: normalizedEmail,
 autologin_enabled: desired,
 updated_at: FieldValue.serverTimestamp(),
 updatedAt: FieldValue.serverTimestamp(),
 }, { merge: true });

 await subscriberRef.collection('events').add({
 email: normalizedEmail,
 event_type: desired ? 'autologin_enabled' : 'autologin_disabled',
 source_channel: 'preferences_link',
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 });

 return { status: 200, json: { success: true, enabled: desired } };
 } catch (err) {
 console.error('[toggle_autologin] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'write_failed' } };
 }
 }

 // ── revoke_autologin: kill every autologin link ALREADY SENT (#5685) ──
 //
 // The second half of the credential fix. Expiry bounds how long a leaked `ac`
 // stays useful; this ends it now, for one subscriber, without waiting for the
 // TTL and without rotating NEWSLETTER_SECRET — which is shared by every
 // recipient AND by the unsubscribe tokens, so rotating it would invalidate
 // everybody's exit at once, the one thing this wave must not do.
 //
 // A watermark, not the counter #5685 proposed: a counter would have to be read
 // by all EIGHT senders that mint a code before minting it, and any sender that
 // did not would emit permanently-dead codes for that recipient. A watermark
 // repairs itself with no sender knowing anything — but with a DELAY worth
 // stating: the v1 stamp is day-granular, so the repair arrives with the first
 // email of the following UTC day, not with the next email. See
 // revocationWatermarkFor.
 //
 // REFUSED under the legacy scheme, by construction rather than by comment.
 // A legacy code carries no issue date, so it can never be newer than a
 // watermark: revoking while `legacy` is minted would be an IRREVERSIBLE
 // lockout of that subscriber's own autologin — no future email can repair it
 // and there is no un-revoke API. Refusing here is what makes "revocation and
 // the v1 scheme are one rollout step" true instead of aspirational, and it is
 // also why a rollback is clean: the watermark cannot exist before v1, and
 // isAutologinRevoked stops applying it to legacy codes the moment the policy
 // goes back to `legacy` (lib/autologinCode.js). The permanent, user-reversible
 // kill switch under either scheme is `autologin_enabled:false`.
 if (action === 'revoke_autologin') {
 if (acPolicy.mintScheme !== 'v1') {
 return { status: 409, json: { success: false, error: 'revocation_requires_v1' } };
 }
 try {
 const now = new Date();
 const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
 const existingSubscriber = await subscriberRef.get();
 if (!existingSubscriber.exists) {
  return { status: 404, json: { success: false, error: 'subscriber_not_found' } };
 }
 // Start of the next UTC day, not this instant. The stamp being revoked is
 // day-granular, so an instant mid-day is being compared against a midnight
 // and the boundary was emergent; this states it. Consequence, and it is the
 // honest one: the codes minted LATER on the day of the revocation die too,
 // and autologin returns with the first email of the following UTC day.
 const watermarkMs = revocationWatermarkFor(now.getTime());
 await subscriberRef.set({
 email: normalizedEmail,
 autologin_revoked_before: Timestamp.fromMillis(watermarkMs),
 autologin_revoked_at: FieldValue.serverTimestamp(),
 updated_at: FieldValue.serverTimestamp(),
 updatedAt: FieldValue.serverTimestamp(),
 }, { merge: true });

 await subscriberRef.collection('events').add({
 email: normalizedEmail,
 event_type: 'autologin_revoked',
 source_channel: 'preferences_link',
 effective_from: new Date(watermarkMs).toISOString(),
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: now.toISOString(),
 });

 return {
 status: 200,
 json: {
 success: true,
 revokedAt: now.toISOString(),
 // What the caller has to be told, because it is not "immediately, and
 // then the next email works".
 effectiveFrom: new Date(watermarkMs).toISOString(),
 },
 };
 } catch (err) {
 console.error('[revoke_autologin] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'write_failed' } };
 }
 }

 if (action === 'get_full_status') {
 try {
 const subDoc = await db.collection('newsletter_subscribers').doc(normalizedEmail).get();
 // No document means no base registration. An existing subscriber is eligible
 // for third-party advertising unless the category was explicitly disabled;
 // a missing activation marker is not a delivery gate for legacy records.
 let newsletter = { subscribed: false, autologinEnabled: true, advertisingEnabled: false };
 if (subDoc.exists) {
 const data = subDoc.data() || {};
 const status = data.status;
 // Both spellings (#5673): 458 documents carry only the camelCase stamp
 // the SPA path used to write, and reading one name told those people the
 // preferences page still had them subscribed.
 //
 // Shared predicate since #5711, and it has to be: the opt-out stamp is no
 // longer deleted by a re-subscription, so `stamp present` on its own would
 // now tell everyone who ever came back that they are unsubscribed — on the
 // page whose entire job is to say whether they are.
 const optOutBinding = isNewsletterOptOutBinding(data);
 const isActive = data.isActive === true || data.active === true;
 // Subscribed unless explicitly unsubscribed — and only when the row is a
 // relationship at all: the saved-jobs digest record stays unsubscribed
 // whatever status a webhook or the suppression decay wrote on it.
 const subscribed = !optOutBinding && hasSubscriptionBasis(data)
  && (isActive || status === 'confirmed' || status === 'pending');
 newsletter = {
 subscribed,
 autologinEnabled: data.autologin_enabled !== false,
 // Daily brief cadence (#5415 §3.7). `dailyBriefFrequency` is null when the
 // engine is driving; a string when the reader pinned one. `dailyBriefTier`
 // is what the engine currently computes, shown so "automatic" is not an
 // opaque promise — the reader can see the frequency it produced.
 dailyBriefFrequency: typeof data.daily_brief_frequency_override === 'string'
 ? data.daily_brief_frequency_override
 : null,
 dailyBriefTier: Number.isFinite(data.daily_brief_tier) ? data.daily_brief_tier : null,
 // Third-party advertising (#5759) is part of the base registration. The
 // preference centre writes `advertising_opt_out` (and the false marker) as a
 // hard deny, matching the audience matcher; absence means enabled.
 // Reported positively so the page never has to invert it.
 // The UI must expose the same effective state the advertising sender uses.
 // A global stop stays visible as OFF until this category is explicitly
 // reactivated; that marker does not alter any other channel.
 advertisingEnabled: isAdvertisingPreferenceEnabled(data),
 };
 }

 const alertsSnap = await db.collection('job_alert_subscribers').doc(normalizedEmail).collection('alerts').get();
 const alerts = [];
 alertsSnap.forEach((d) => {
 const a = d.data() || {};
 // Issue #4298 follow-up fix: `active` is SOLELY the soft-delete flag written
 // by services/jobAlertService.ts's deleteAlert() (updateDoc active:false +
 // unsubscribed_at) — a soft-deleted doc must never reappear here. Pause is
 // tracked by the dedicated, orthogonal `paused` field written by update_alert
 // / authUpdateAlert; a paused-but-not-deleted alert (active:true, paused:true)
 // stays visible so the user can resume it.
 if (a.active === false) return;
 const created = a.createdAt;
 alerts.push({
 id: d.id,
 keywords: Array.isArray(a.keywords) ? a.keywords : [],
 locations: Array.isArray(a.locations) ? a.locations : [],
 sectors: Array.isArray(a.sectors) ? a.sectors : [],
 frequency: typeof a.frequency === 'string' ? a.frequency : 'weekly',
   frequencyOverride: a.frequencyOverride === true,
   specificCompanyKey: typeof a.specificCompanyKey === 'string' && a.specificCompanyKey
   ? a.specificCompanyKey
   : null,
   specificJobId: typeof a.specificJobId === 'string' && a.specificJobId
   ? a.specificJobId
   : null,
   active: true,
 paused: a.paused === true,
 createdAt: created && typeof created.toMillis === 'function' ? created.toMillis() : null,
 });
 });

 return { status: 200, json: { success: true, email: normalizedEmail, newsletter, alerts } };
 } catch (err) {
 console.error('[get_full_status] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'read_failed' } };
 }
 }

 if (action === 'toggle_newsletter_subscription') {
 const desired = subscribed === true || subscribed === 'true' || subscribed === '1';
 // Same asymmetry as `resubscribe` (#5711): turning the newsletter back ON
 // is a state change in the direction a scanner must never be able to make,
 // so it needs a POST. Turning it OFF stays reachable by any verb — an
 // opt-out must never be harder than the mail that provoked it.
 // /preferenze-newsletter/ posts it (see toggleNewsletterSubscription in
 // services/newsletterSubscribers.ts); this endpoint is not linked from any
 // page, so no crawler constructs the URL today — the gate is here so that
 // stays true by construction rather than by nobody having tried.
 if (desired && httpMethod !== 'POST') {
 return { status: 405, json: { success: false, error: 'method_not_allowed' } };
 }
 try {
 const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
 const existingSubscriber = await subscriberRef.get();
 if (!existingSubscriber.exists) {
  return { status: 404, json: { success: false, error: 'subscriber_not_found' } };
 }
 if (desired && isAddressSuppressed(existingSubscriber.data()?.status)) {
  return { status: 409, json: { success: false, error: 'email_suppressed' } };
 }
 const termsText = REGISTRATION_TERMS_TEXT[lang] || REGISTRATION_TERMS_TEXT.it;
 if (desired) {
 await subscriberRef.set({
  email: normalizedEmail,
  status: 'subscribed',
  isActive: true,
  active: true,
  // A row that was never captured (for example an opt-out written on a
  // profile-only document) becomes a relationship here: date it.
  ...creationStampIfMissing(existingSubscriber.data() || {}),
  // An explicit newsletter reactivation lifts the global stop for this
  // address. Other channels remain in their own off/paused state, so this
  // does not silently re-enable them.
  all_email_opted_out: false,
  all_emails_opted_out: false,
  global_email_opt_out: false,
  global_email_opted_out: false,
  account_deleted_at: FieldValue.delete(),
  ...(!existingSubscriber.data()?.registration_terms_accepted ? {
   consent_given: true,
   consent_given_at: FieldValue.serverTimestamp(),
   consent_basis: 'registration_terms',
   registration_terms_accepted: true,
   registration_terms_version: REGISTRATION_TERMS_VERSION,
   registration_terms_text: termsText,
   registration_terms_accepted_at: FieldValue.serverTimestamp(),
   consent_text: termsText,
   consent_text_version: REGISTRATION_TERMS_VERSION,
   consent_text_displayed: true,
   consent_act: 'registration_terms_acceptance',
   consent_method: 'terms_and_conditions',
   consent_purpose: 'unified_email_channels',
   consent_origin: PREFERENCE_CENTER_SURFACE,
  } : {}),
 // Both spellings, and NEITHER opt-out stamp is deleted (#5711). The
 // re-opt-in stamp is what lifts the opt-out for every sender now —
 // `isNewsletterOptOutBinding` compares the two — so the lift is no
 // longer paid for with the evidence that the opt-out happened.
 resubscribed_at: FieldValue.serverTimestamp(),
 resubscribedAt: FieldValue.serverTimestamp(),
 updated_at: FieldValue.serverTimestamp(),
 updatedAt: FieldValue.serverTimestamp(),
 }, { merge: true });
 } else {
 await subscriberRef.set({
 email: normalizedEmail,
 status: 'unsubscribed',
 isActive: false,
 active: false,
 unsubscribed_at: FieldValue.serverTimestamp(),
 // Both spellings, so every opt-out writer leaves the SAME observable
 // state whichever path the recipient used (#5673). The camelCase twin
 // is what 458 historic documents and scripts/send-newsletter.mjs's
 // belt-and-suspenders filter read.
 unsubscribedAt: FieldValue.serverTimestamp(),
 updated_at: FieldValue.serverTimestamp(),
 updatedAt: FieldValue.serverTimestamp(),
 ...forensicFields,
 }, { merge: true });
 }

 // The `unsubscribe_*`-named fields stay opt-OUT-only — they would be a lie
 // on a resubscribe write. But `subscription_resubscribed` is itself an
 // affirmative action (#5681) and today drops IP/UA on the floor entirely;
 // `metadata.ip`/`metadata.user_agent` are direction-neutral (same shape the
 // ESP webhook event writes already use, e.g. newsletterMailtrapWebhookCore.js),
 // so they are recorded on both directions.
 await subscriberRef.collection('events').add({
 email: normalizedEmail,
 event_type: desired ? 'subscription_resubscribed' : 'subscription_unsubscribed',
 source_channel: 'preferences_link',
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 metadata: {
 ip: forensicFields.unsubscribe_ip || null,
 user_agent: forensicFields.unsubscribe_user_agent || null,
 },
 ...(desired ? {} : forensicFields),
 });

 // `unsubscribed` ferma ogni canale (emailSuppression.js): e' la
 // disiscrizione da tutto che cancella subito il profilo di affinita'.
 if (!desired) await eraseJobEmailAffinityProfile(db, normalizedEmail, { secret });

 return { status: 200, json: { success: true, subscribed: desired } };
 } catch (err) {
 console.error('[toggle_newsletter_subscription] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'write_failed' } };
 }
 }

 // Daily-brief cadence, pinned by the reader (#5415 §3.7). The engine adapts
 // frequency from per-recipient click history; that is only acceptable with an
 // opt-out the reader can actually reach, and this is it. Writing `null` hands
 // the channel back to the engine; 'off' stops the brief WITHOUT touching the
 // weekly newsletter or the job alerts, which are separate subscriptions.
 if (action === 'set_daily_brief_frequency') {
 const requested = dailyBriefFrequency == null || dailyBriefFrequency === 'auto'
 ? null
 : String(dailyBriefFrequency).trim();
 const ALLOWED = ['daily', 'every-2', 'every-3', 'every-5', 'weekly', 'off'];
 if (requested !== null && !ALLOWED.includes(requested)) {
 return { status: 400, json: { success: false, error: 'invalid_frequency' } };
 }
 try {
 const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
 const existingSubscriber = await subscriberRef.get();
 if (!existingSubscriber.exists) {
  return { status: 404, json: { success: false, error: 'subscriber_not_found' } };
 }
 await subscriberRef.set({
 email: normalizedEmail,
 daily_brief_frequency_override: requested === null
 ? FieldValue.delete()
 : requested,
 daily_brief_override_updated_at: FieldValue.serverTimestamp(),
 }, { merge: true });

 await subscriberRef.collection('events').add({
 email: normalizedEmail,
 event_type: 'daily_brief_frequency_set',
 frequency: requested,
 source_channel: 'preferences_link',
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 // #5681 — an affirmative preference change, same metadata.ip/user_agent
 // shape already used by the ESP webhook event writes (e.g.
 // newsletterMailtrapWebhookCore.js), not the `unsubscribe_*`-named fields.
 metadata: {
 ip: forensicFields.unsubscribe_ip || null,
 user_agent: forensicFields.unsubscribe_user_agent || null,
 },
 });

 return { status: 200, json: { success: true, dailyBriefFrequency: requested } };
 } catch (err) {
 console.error('[set_daily_brief_frequency] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'write_failed' } };
 }
 }

 // Third-party advertising, on or off (#5759).
 //
 // Advertising is part of the base registration, but the preference-centre
 // opt-out is stored explicitly here as well as in the authenticated profile,
 // because a reader who arrived from a footer link has an address and no
 // session.
 //
 // Scoped to this channel alone, like every other control in the centre:
 // `advertising_opt_out` stops the paid-ad blast and touches neither the
 // newsletter nor the brief nor the alerts. When turned back on after a
 // stop-all, `status: 'unsubscribed'` and the global stop fields stay in place;
 // only the advertising sender may consume the explicit reactivation marker
 // below, so the other channels remain stopped.
 if (action === 'set_advertising_opt_out') {
 const desired = advertisingEnabled === true || advertisingEnabled === 'true' || advertisingEnabled === '1';
 // Same asymmetry as `toggle_newsletter_subscription` (#5711): switching a
 // channel back ON is the direction a link-following scanner must never be
 // able to take for somebody, so it needs a POST. Switching it OFF stays
 // reachable by any verb — an opt-out must never be harder than the mail
 // that provoked it.
 if (desired && httpMethod !== 'POST') {
 return { status: 405, json: { success: false, error: 'method_not_allowed' } };
 }
 try {
 const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
 const existingSubscriber = await subscriberRef.get();
 if (!existingSubscriber.exists) {
  return { status: 404, json: { success: false, error: 'subscriber_not_found' } };
 }
 await subscriberRef.set({
 email: normalizedEmail,
 consent_advertising: desired,
 consent_advertising_at: desired ? FieldValue.serverTimestamp() : null,
 consent_advertising_updated_at: FieldValue.serverTimestamp(),
 // Written, never deleted, in BOTH directions. `false` is not the same
 // record as an absent field: it says this person was asked and said
 // yes, which is the only evidence that survives a later complaint —
 // the same reason #5711 stopped erasing the opt-out stamps.
 advertising_opt_out: !desired,
 advertising_opt_out_updated_at: FieldValue.serverTimestamp(),
  ...(desired ? {
   advertising_reactivated_at: FieldValue.serverTimestamp(),
   // Keep the stop-all fields untouched. Enabling this category is an explicit
   // choice after a global stop, but it must not reactivate any other channel.
  } : {}),
 }, { merge: true });

 await subscriberRef.collection('events').add({
 email: normalizedEmail,
 event_type: desired ? 'advertising_opted_in' : 'advertising_opted_out',
 source_channel: 'preferences_link',
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 // Only the opt-OUT direction carries forensics: the fields are named
 // `unsubscribe_*` and would be a lie on the way back in.
 ...(desired ? {} : forensicFields),
 });

 return { status: 200, json: { success: true, advertisingEnabled: desired } };
 } catch (err) {
 console.error('[set_advertising_opt_out] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'write_failed' } };
 }
 }

 if (action === 'delete_alert') {
 const id = String(alertId || '').trim();
 // Defensive validation: Firestore IDs are typically alphanumeric (addDoc uses 20-char base57).
 // Allow letters, digits, dash, underscore. Reject anything else to prevent path traversal.
 if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
 return { status: 400, json: { success: false, error: 'invalid_alert_id' } };
 }
 try {
 const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
 const existingSubscriber = await subscriberRef.get();
 if (!existingSubscriber.exists) {
  return { status: 404, json: { success: false, error: 'subscriber_not_found' } };
 }
 const alertRef = db.collection('job_alert_subscribers').doc(normalizedEmail).collection('alerts').doc(id);
 const existingAlert = await alertRef.get();
 if (!existingAlert.exists) {
  return { status: 404, json: { success: false, error: 'alert_not_found' } };
 }
 // Disiscrizione = stato, non rimozione: keep the child as the suppression and
 // audit record so sender/cap queries cannot resurrect a deleted follow and an
 // audit can still prove when/why the user left.
 await alertRef.set({
  active: false,
  unsubscribed_at: FieldValue.serverTimestamp(),
  unsubscribe_source: 'preferences_link',
  updatedAt: FieldValue.serverTimestamp(),
  updated_at: FieldValue.serverTimestamp(),
 }, { merge: true });
 await subscriberRef.collection('events').add({
 email: normalizedEmail,
 event_type: 'job_alert_deleted',
 source_channel: 'preferences_link',
 meta: { alert_id: id },
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 });
 return { status: 200, json: { success: true, alert_id: id } };
 } catch (err) {
 console.error('[delete_alert] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'delete_failed' } };
 }
 }

 if (action === 'update_alert') {
 const id = String(alertId || '').trim();
 if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
 return { status: 400, json: { success: false, error: 'invalid_alert_id' } };
 }
 const patch = {};
 const fields = [];

 const kw = parseCsvList(keywords);
 if (kw !== undefined) { patch.keywords = kw; fields.push('keywords'); }
 const loc = parseCsvList(locations);
 if (loc !== undefined) { patch.locations = loc; fields.push('locations'); }
 const sec = parseCsvList(sectors);
 if (sec !== undefined) { patch.sectors = sec; fields.push('sectors'); }

 if (frequency !== undefined && frequency !== null && frequency !== '') {
 const freq = normalizeFrequency(frequency);
 if (freq === null) {
 return { status: 400, json: { success: false, error: 'invalid_frequency' } };
 }
 patch.frequency = freq;
 if (freq === 'immediate') patch.hasDeferredCompanyAlertWork = true;
 fields.push('frequency');
 }

 // Explicit only — caller decides both directions: `true` pins the alert
 // to the frequency just set (manual pick), `false` resets it back to
 // engine-managed (see components/community/JobAlertForm.tsx's
 // handleResetToAuto and services/jobAlertService.ts's updateAlert).
 const frequencyOverrideBool = normalizeBool(frequencyOverride);
 if (frequencyOverrideBool !== undefined) { patch.frequencyOverride = frequencyOverrideBool; fields.push('frequencyOverride'); }

 // Issue #4298 follow-up fix: update_alert never writes `active` — that field
 // is SOLELY the soft-delete flag (services/jobAlertService.ts's deleteAlert()).
 // Pause/resume goes through the dedicated `paused` field instead, so it can
 // never collide with a real delete. `active` param is intentionally ignored here.
 void active;
 const pausedBool = normalizeBool(paused);
 if (pausedBool !== undefined) { patch.paused = pausedBool; fields.push('paused'); }

 // Pinned scope (#5012). `''`/null clears the pin and turns a CompanyAlert
 // back into a normal alert — the token-mode counterpart of updateAlert() in
 // services/jobAlertService.ts.
 if (specificCompanyKey !== undefined) {
 patch.specificCompanyKey = normalizeCompanyAlertKey(specificCompanyKey) || null;
 fields.push('specificCompanyKey');
 }
 if (specificJobId !== undefined) {
 patch.specificJobId = String(specificJobId || '').trim().slice(0, 120) || null;
 fields.push('specificJobId');
 }

 if (fields.length === 0) {
 return { status: 400, json: { success: false, error: 'no_fields_to_update' } };
 }

 try {
 const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
 const existingSubscriber = await subscriberRef.get();
 if (!existingSubscriber.exists) {
  return { status: 404, json: { success: false, error: 'subscriber_not_found' } };
 }
 const ref = db.collection('job_alert_subscribers').doc(normalizedEmail).collection('alerts').doc(id);
 const existingAlert = await ref.get();
 if (!existingAlert.exists) {
  return { status: 404, json: { success: false, error: 'alert_not_found' } };
 }
 await ref.set({
 ...patch,
 email: normalizedEmail,
 updatedAt: FieldValue.serverTimestamp(),
 }, { merge: true });

 await subscriberRef.collection('events').add({
 email: normalizedEmail,
 event_type: 'job_alert_updated',
 source_channel: 'preferences_link',
 meta: { alert_id: id, fields },
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 });

 const fresh = await ref.get();
 const alert = serializeAlertDoc(id, fresh.exists ? fresh.data() : patch);
 return { status: 200, json: { success: true, alert_id: id, alert } };
 } catch (err) {
 console.error('[update_alert] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'update_failed' } };
 }
 }

 if (action === 'create_alert') {
 if (httpMethod !== 'POST') {
  return { status: 405, json: { success: false, error: 'method_not_allowed' } };
 }
 const kw = parseCsvList(keywords) || [];
 const loc = parseCsvList(locations) || [];
 const sec = parseCsvList(sectors) || [];

 // A pinned alert IS its own filter (#5012): the matcher
 // (services/jobAlertMatching.mjs) hard-filters on specificCompanyKey /
 // specificJobId and bypasses keyword/geo scoring entirely, so requiring a
 // keyword or a location here rejected every "follow this employer"
 // subscription with `missing_filters` — the one shape CompanyAlert needs.
 const companyPin = normalizeCompanyAlertKey(specificCompanyKey);
 const jobPin = String(specificJobId || '').trim().slice(0, 120);
 if (kw.length === 0 && loc.length === 0 && !companyPin && !jobPin) {
 return { status: 400, json: { success: false, error: 'missing_filters' } };
 }

 let freq = 'weekly';
 if (frequency !== undefined && frequency !== null && frequency !== '') {
 const normalized = normalizeFrequency(frequency);
 if (normalized === null) {
 return { status: 400, json: { success: false, error: 'invalid_frequency' } };
 }
 freq = normalized;
 }

 try {
 const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
 const subscriberSnap = await subscriberRef.get();
 let subscriberData = subscriberSnap.exists ? subscriberSnap.data() || {} : null;
  const termsText = REGISTRATION_TERMS_TEXT[lang] || REGISTRATION_TERMS_TEXT.it;
  // The action itself is the activation of this concrete alert. It does not
  // require a second checkbox or a historical DOI stamp. If an old token-mode
  // user has no central row yet, create the same terms-based base relationship
  // used by the browser registration paths.
  if (!subscriberData) {
   await subscriberRef.set({
    email: normalizedEmail,
    status: 'confirmed',
    isActive: true,
    active: true,
    preferences: { exchangeRate: true, traffic: true, taxUpdates: true, tips: false, jobs: true },
    interests: ['jobs'],
    source: 'job_alert',
    source_channel: 'job_gate',
    source_page: '/preferenze-newsletter/',
    consent_given: true,
    consent_given_at: FieldValue.serverTimestamp(),
    consent_advertising: true,
    consent_advertising_at: FieldValue.serverTimestamp(),
    consent_advertising_updated_at: FieldValue.serverTimestamp(),
    consent_basis: 'registration_terms',
    registration_terms_accepted: true,
    registration_terms_version: REGISTRATION_TERMS_VERSION,
    registration_terms_text: termsText,
    registration_terms_accepted_at: FieldValue.serverTimestamp(),
    consent_text: termsText,
    consent_text_version: REGISTRATION_TERMS_VERSION,
    consent_text_displayed: true,
    consent_act: 'registration_terms_acceptance',
    consent_method: 'terms_and_conditions',
    consent_purpose: 'unified_email_channels',
    consent_origin: PREFERENCE_CENTER_SURFACE,
    confirmed_at: FieldValue.serverTimestamp(),
    confirmedAt: FieldValue.serverTimestamp(),
    subscribed_at: FieldValue.serverTimestamp(),
    created_at: FieldValue.serverTimestamp(),
    updated_at: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
   });
   subscriberData = (await subscriberRef.get()).data() || {};
  }
  // A valid preferences POST is itself an explicit activation click. Lift a
  // human unsubscribe/stop-all before creating the concrete alert, but never
  // override a provider/address suppression.
  if (isAddressSuppressed(subscriberData?.status)) {
   return { status: 409, json: { success: false, error: 'email_suppressed' } };
  }
  if (isCrossChannelStop(subscriberData)) {
   await subscriberRef.set({
    email: normalizedEmail,
    status: 'subscribed',
    isActive: true,
    active: true,
    ...creationStampIfMissing(subscriberData),
    all_email_opted_out: false,
    all_emails_opted_out: false,
    global_email_opt_out: false,
    global_email_opted_out: false,
    resubscribed_at: FieldValue.serverTimestamp(),
    resubscribedAt: FieldValue.serverTimestamp(),
    resubscribe_pending: FieldValue.delete(),
    ...(!subscriberData.registration_terms_accepted ? {
     consent_given: true,
     consent_given_at: FieldValue.serverTimestamp(),
     consent_basis: 'registration_terms',
     registration_terms_accepted: true,
     registration_terms_version: REGISTRATION_TERMS_VERSION,
     registration_terms_text: termsText,
     registration_terms_accepted_at: FieldValue.serverTimestamp(),
     consent_text: termsText,
     consent_text_version: REGISTRATION_TERMS_VERSION,
     consent_text_displayed: true,
     consent_act: 'registration_terms_acceptance',
     consent_method: 'terms_and_conditions',
     consent_purpose: 'unified_email_channels',
     consent_origin: PREFERENCE_CENTER_SURFACE,
    } : {}),
    updated_at: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
   }, { merge: true });
   subscriberData = (await subscriberRef.get()).data() || {};
  }
  if (isCrossChannelStop(subscriberData)) {
   return { status: 409, json: { success: false, error: 'email_suppressed' } };
  }

  const alertsCol = db.collection('job_alert_subscribers').doc(normalizedEmail).collection('alerts');
  const idempotencyKey = alertIdempotencyKey({
   email: normalizedEmail,
   keywords: kw,
   locations: loc,
   sectors: sec,
   frequency: freq,
   companyPin,
   jobPin,
  });
  const deterministicRef = alertsCol.doc(`intent_${idempotencyKey}`);
  const deterministicSnap = await deterministicRef.get();
  if (deterministicSnap.exists && deterministicSnap.data()?.active !== false) {
   if (companyPin) await clearCompanyFollowFollowupPending(db, normalizedEmail);
   return {
    status: 200,
    json: { success: true, alert: serializeAlertDoc(deterministicRef.id, deterministicSnap.data() || {}) },
   };
  }
  // Enforce the cap of the KIND being created (count active docs). Two budgets:
 // following employers must not consume the keyword-alert allowance, or the
 // feature that asks users to follow ten companies breaks the next saved search
 // with a message that names neither cause nor fix.
 const creatingCompanyPin = Boolean(companyPin);
  const existing = await alertsCol.get();
  const existingIdempotent = [];
  existing.forEach((d) => {
   const data = d.data() || {};
   if (data.idempotency_key === idempotencyKey && data.active !== false) existingIdempotent.push(d);
  });
  if (existingIdempotent.length > 0) {
   const existingDoc = existingIdempotent[0];
   if (companyPin) await clearCompanyFollowFollowupPending(db, normalizedEmail);
   return {
    status: 200,
    json: { success: true, alert: serializeAlertDoc(existingDoc.id, existingDoc.data() || {}) },
   };
  }
  // Same follow group, different member (`coop` vs `coop-genossenschaft`):
  // one follow per group, like services/jobAlertService.ts createAlert.
  if (companyPin) {
   let groupFollow = null;
   existing.forEach((d) => {
    const data = d.data() || {};
    if (groupFollow || data.active === false || !data.specificCompanyKey) return;
    const stored = normalizeCompanyAlertKey(data.specificCompanyKey);
    if (stored !== companyPin && companyFollowGroupKey(stored) === companyFollowGroupKey(companyPin)) groupFollow = d;
   });
   if (groupFollow) {
    await clearCompanyFollowFollowupPending(db, normalizedEmail);
    return {
     status: 200,
     json: { success: true, alert: serializeAlertDoc(groupFollow.id, groupFollow.data() || {}) },
    };
   }
  }
  let activeCount = 0;
 existing.forEach((d) => {
 const data = d.data() || {};
 if (data.active === false) return;
 if (Boolean(data.specificCompanyKey) === creatingCompanyPin) activeCount += 1;
 });
 if (activeCount >= (creatingCompanyPin ? MAX_COMPANY_ALERTS_PER_USER : MAX_ALERTS_PER_USER)) {
 return { status: 400, json: { success: false, error: 'alert_limit_reached' } };
 }

 // Creating an alert is an explicit new job-alert registration. Lift only the
 // account-deletion lifecycle marker on the parent; historical delivery and
 // opt-out evidence remains untouched. The sender checks this parent before it
 // delivers any child alert.
 await db.collection('job_alert_subscribers').doc(normalizedEmail).set({
 email: normalizedEmail,
 status: 'active',
 isActive: true,
 active: true,
 account_deleted_at: FieldValue.delete(),
 updated_at: FieldValue.serverTimestamp(),
 updatedAt: FieldValue.serverTimestamp(),
 }, { merge: true });

 const docData = {
 keywords: kw,
 locations: loc,
 sectors: sec,
 // Pinned scope — null when absent, never `undefined` (Firestore rejects it).
 specificCompanyKey: companyPin || null,
 specificJobId: jobPin || null,
 frequency: freq,
 // Creation always shows an explicit frequency picker (see
 // FrequencyToggle in the preferences UI) — the pick is a manual pin
 // from the start, same as components/community/JobAlertForm.tsx.
 frequencyOverride: true,
  active: true,
  email: normalizedEmail,
  idempotency_key: idempotencyKey,
  ...(companyPin ? {
   consent_purpose: 'companyFollow',
   consent_act: 'company_follow_activation',
   consent_recorded_at: FieldValue.serverTimestamp(),
  } : {}),
  createdAt: FieldValue.serverTimestamp(),
 };
 let newRef;
 if (deterministicSnap.exists) {
  // The deterministic id is a soft-deleted tombstone. A fresh explicit follow
  // gets a new child; the old suppression remains untouched.
  newRef = await alertsCol.add(docData);
 } else {
  await deterministicRef.set(docData);
  newRef = deterministicRef;
 }

 await db.collection('newsletter_subscribers').doc(normalizedEmail).collection('events').add({
 email: normalizedEmail,
 event_type: 'job_alert_created',
 source_channel: 'preferences_link',
 meta: { alert_id: newRef.id, fields: ALERT_LIST_FIELDS.concat(['frequency', 'frequencyOverride']) },
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 });

 // Read back to capture server timestamp; if read fails, return data we wrote.
 let alertOut;
 try {
 const fresh = await newRef.get();
 alertOut = serializeAlertDoc(newRef.id, fresh.exists ? fresh.data() : docData);
 } catch {
 alertOut = serializeAlertDoc(newRef.id, docData);
 }
 if (companyPin) await clearCompanyFollowFollowupPending(db, normalizedEmail);
 return { status: 200, json: { success: true, alert: alertOut } };
 } catch (err) {
 console.error('[create_alert] Failed:', err?.message);
 return { status: 500, json: { success: false, error: 'create_failed' } };
 }
 }

 if (action === 'unsubscribe') {
 await db.collection('newsletter_subscribers').doc(normalizedEmail).set({
 email: normalizedEmail,
 status: 'unsubscribed',
 isActive: false,
 active: false,
 unsubscribed_at: FieldValue.serverTimestamp(),
 // Both spellings, so every opt-out writer leaves the SAME observable
 // state whichever path the recipient used (#5673). The camelCase twin
 // is what 458 historic documents and scripts/send-newsletter.mjs's
 // belt-and-suspenders filter read.
 unsubscribedAt: FieldValue.serverTimestamp(),
 updated_at: FieldValue.serverTimestamp(),
 updatedAt: FieldValue.serverTimestamp(),
 ...forensicFields,
 }, { merge: true });

 // The subscriber doc keeps only the LAST unsubscribe (a later opt-out
 // overwrites it — a re-subscription no longer does, since #5711); the event
 // doc is the append-only trail, so the forensics go on both — that is where
 // the scanner-vs-human analysis will run.
 await db.collection('newsletter_subscribers').doc(normalizedEmail).collection('events').add({
 email: normalizedEmail,
 event_type: 'unsubscribe',
 source_channel: 'unsubscribe_link',
 // Which of the two credentials got them out (#5685). Attribution only —
 // nothing reads it back — but it is the measurement that says how many
 // people would have hit "Link non valido" without the fallback.
 credential: optOut.viaAutologin ? 'autologin_code' : 'email_token',
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 ...forensicFields,
 });

 // Same cross-channel stop as above: the click-affinity profile goes now.
 await eraseJobEmailAffinityProfile(db, normalizedEmail, { secret });

 return {
 status: 200,
 html: buildResponseHtml({
 title: `${t(lang, 'manageUnsubscribeTitle')} ✅`,
 message: `${t(lang, 'manageUnsubscribeBody')} <strong>${normalizedEmail}</strong>. ${t(lang, 'manageUnsubscribeNote')}.`,
 // The confirmation page's resubscribe button re-enters this function with
 // a `resubscribe`-scoped token, which is minted above and never accepts an
 // autologin code. Rendering it after an autologin-code opt-out would offer
 // a button that answers "Link non valido" — the same defect, one click later.
 showResubscribe: optOut.viaEmailToken,
 email: normalizedEmail,
 token: resubscribeFormToken(),
 locale: lang,
 }),
 };
 }

 // `unsubscribe` above is deliberately newsletter-only. Stop-all is a
 // separate, POST-only preference-centre action so a mail scanner cannot turn
 // a normal newsletter unsubscribe into a global block. The explicit fields
 // are the cross-channel contract read by every sender; the newsletter state
 // and the advertising/daily-brief fields keep the preference centre honest
 // when the reader returns to it later.
 if (action === 'unsubscribe_all') {
  const subscriberRef = db.collection('newsletter_subscribers').doc(normalizedEmail);
  const existing = await subscriberRef.get();
  if (!existing.exists) {
   return { status: 404, json: { success: false, error: 'subscriber_not_found' } };
  }
  try {
   await subscriberRef.set({
    email: normalizedEmail,
    status: 'unsubscribed',
    isActive: false,
    active: false,
    unsubscribed_at: FieldValue.serverTimestamp(),
    unsubscribedAt: FieldValue.serverTimestamp(),
    all_email_opted_out: true,
    all_emails_opted_out: true,
    global_email_opt_out: true,
    global_email_opted_out: true,
    all_email_opted_out_at: FieldValue.serverTimestamp(),
    global_email_opt_out_at: FieldValue.serverTimestamp(),
    daily_brief_frequency_override: 'off',
    consent_advertising: false,
    consent_advertising_updated_at: FieldValue.serverTimestamp(),
    advertising_opt_out: true,
    advertising_opt_out_updated_at: FieldValue.serverTimestamp(),
    updated_at: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    ...forensicFields,
   }, { merge: true });

   await subscriberRef.collection('events').add({
    email: normalizedEmail,
    event_type: 'all_email_unsubscribed',
    source_channel: 'preferences_link',
    timestamp: FieldValue.serverTimestamp(),
    occurred_at: new Date().toISOString(),
    ...forensicFields,
   });

   await eraseJobEmailAffinityProfile(db, normalizedEmail, { secret });

   return {
    status: 200,
    json: { success: true, allEmailsOptedOut: true },
   };
  } catch (err) {
   console.error('[unsubscribe_all] Failed:', err?.message);
   return { status: 500, json: { success: false, error: 'write_failed' } };
  }
 }

 if (action === 'confirm') {
  const subscriberDoc = await db.collection('newsletter_subscribers').doc(normalizedEmail).get();
  const subscriberData = subscriberDoc.exists ? (subscriberDoc.data() || {}) : {};
  const loginOnly = String(mode || '').trim().toLowerCase() === 'login';
  const accountDeleted = isAccountDeletedTombstone(subscriberData);
  const pendingReconsent = subscriberData.resubscribe_pending === true
   && String(subscriberData.status || '').trim().toLowerCase() === 'pending';

  // Login links authenticate the visitor but never change newsletter state.
  // Keeping this lower-privilege path separate prevents an old access link
  // from resurrecting an opted-out address.
  if (loginOnly) {
   if (accountDeleted) {
    return {
     status: 409,
     html: buildResponseHtml({
      title: t(lang, 'manageErrorTitle'),
      message: t(lang, 'manageErrorInvalidAction'),
      showResubscribe: false,
      email: normalizedEmail,
      token,
      locale: lang,
     }),
    };
   }
   if (!subscriberDoc.exists) {
    return {
     status: 404,
     html: buildResponseHtml({
      title: t(lang, 'manageErrorTitle'),
      message: t(lang, 'manageErrorInvalidToken'),
      showResubscribe: false,
      email: '',
      token: '',
      locale: lang,
     }),
    };
   }
   const { uid: loginUid, authToken } = await mintAuthSession(normalizedEmail);
   if (!authToken) {
    return {
     status: 500,
     html: buildResponseHtml({
      title: t(lang, 'manageErrorTitle'),
      message: t(lang, 'manageErrorTitle'),
      showResubscribe: false,
      email: normalizedEmail,
      token,
      locale: lang,
     }),
    };
   }
   // A login link requested by the follow prompt for an address that already
   // has confirmation proof is the same explicit completion act as the DOI.
   const loginFollowOutcome = await fulfillFollowIntentsOnClick(db, normalizedEmail, loginUid, 'login_link');
   const loginFollowFulfilled = companyFollowFulfilledSummary(loginFollowOutcome);
   return {
    status: 200,
    authToken,
    alreadyConfirmed: true,
    loginOnly: true,
    ...(loginFollowFulfilled ? { companyFollowFulfilled: loginFollowFulfilled } : {}),
    html: buildResponseHtml({
     title: t(lang, 'loginSuccessTitle'),
     message: t(lang, 'loginSuccessBody'),
     showResubscribe: false,
     email: '',
     token: '',
     locale: lang,
    }),
   };
  }

  // A stale confirmation token must not be a second subscription mechanism.
  // A fresh re-consent token is the only exception: it arrives while the
  // document is pending and is processed below.
  if (
   subscriberData
   && !accountDeleted
   && (isTransactionalHardBlock({ status: subscriberData.status, bounceSeverity: subscriberData.bounce_severity })
    || ((isNewsletterOptOutBinding(subscriberData) || isGlobalEmailOptOut(subscriberData))
     && !pendingReconsent))
  ) {
   return {
    status: 409,
    html: buildResponseHtml({
     title: t(lang, 'manageErrorTitle'),
     message: t(lang, 'manageErrorInvalidAction'),
     showResubscribe: false,
     email: normalizedEmail,
     token,
     locale: lang,
    }),
   };
  }

  const companyFollowSource = new Set(['company_follow_button', 'company_follow_unified']);
  const companyFollowPending = subscriberData.company_follow_followup_pending === true
   || (subscriberData.company_follow_followup_pending === undefined
    && companyFollowSource.has(String(subscriberData.source_channel || '').trim().toLowerCase()));
  const companyFollowOnly = subscriberData.company_follow_only === true;
  const confirmationProofRecorded = hasConfirmationProof(subscriberData);
  let alreadyConfirmed = false;

  if (subscriberDoc.exists && (
   subscriberData.status === 'confirmed'
   // This proof is purpose-scoped: a later newsletter opt-in clears
   // `company_follow_only` but keeps the historical follow-confirmation stamp.
   || (subscriberData.company_follow_confirmed_at && companyFollowOnly)
  )) {
   alreadyConfirmed = true;
  }

  // A valid DOI click is still meaningful when an old silent-auth writer has
  // already set `status: 'confirmed'`: the status is not proof, and the bulk
  // senders deliberately do not read every `events` subcollection. Persist
  // the server-owned provenance on the root so the click becomes durable for
  // every sender, while keeping the already-confirmed state unchanged.
  if (!alreadyConfirmed || !confirmationProofRecorded) {
  const applyCompanyFollowState = companyFollowOnly && !alreadyConfirmed;
  const confirmationFields = applyCompanyFollowState
   ? {
    email: normalizedEmail,
    // A company-follow address has not opted into the other newsletter
    // purposes. Keep the proof of the email click, but suppress broadcast
    // delivery until the explicit company action creates the CompanyAlert.
    status: 'suppressed',
    isActive: false,
    active: false,
    company_follow_confirmed_at: FieldValue.serverTimestamp(),
    confirmed_at: FieldValue.serverTimestamp(),
    confirmedAt: FieldValue.serverTimestamp(),
    confirmed_via: CONFIRMATION_LINK_PROOF,
    confirmedVia: CONFIRMATION_LINK_PROOF,
    confirmation_method: CONFIRMATION_METHODS.DOI_CLICK,
    confirmed_via_surface: 'confirmation_email',
    company_follow_followup_pending: true,
    account_deleted_at: FieldValue.delete(),
    updated_at: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
   }
   : {
    email: normalizedEmail,
    ...(alreadyConfirmed ? {} : {
     status: 'confirmed',
     isActive: true,
     active: true,
    }),
    confirmed_at: FieldValue.serverTimestamp(),
    confirmedAt: FieldValue.serverTimestamp(),
    confirmed_via: CONFIRMATION_LINK_PROOF,
    confirmedVia: CONFIRMATION_LINK_PROOF,
    // The same fact in the vocabulary every confirming writer shares
    // (CONFIRMATION_METHODS): how the address was confirmed, and where.
    confirmation_method: CONFIRMATION_METHODS.DOI_CLICK,
    confirmed_via_surface: 'confirmation_email',
    ...(alreadyConfirmed ? {} : {
     account_deleted_at: FieldValue.delete(),
    }),
    // A unified CompanyFollow capture is an all-email consent plus a parked
    // employer-follow intent. Keep the central row active after DOI and leave
    // the follow marker for App.tsx to flush into the alert collection. The
    // legacy company-only branch above has its own suppressed state.
    ...(companyFollowPending ? {
     company_follow_confirmed_at: FieldValue.serverTimestamp(),
     company_follow_followup_pending: true,
    } : {}),
    // A double opt-in confirmation click IS the explicit act that lifts an
    // earlier opt-out. The original opt-out stamps remain as evidence; the
    // newer re-opt-in stamp is what the shared predicate compares.
    ...(alreadyConfirmed ? {} : {
     resubscribed_at: FieldValue.serverTimestamp(),
     resubscribedAt: FieldValue.serverTimestamp(),
    }),
    ...(pendingReconsent ? {
     all_email_opted_out: false,
     all_emails_opted_out: false,
     global_email_opt_out: false,
     global_email_opted_out: false,
     resubscribe_pending: FieldValue.delete(),
    } : {}),
    updated_at: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
   };
  await db.collection('newsletter_subscribers').doc(normalizedEmail).set(confirmationFields, { merge: true });

 await db.collection('newsletter_subscribers').doc(normalizedEmail).collection('events').add({
 email: normalizedEmail,
 event_type: pendingReconsent ? 'subscription_resubscribed' : 'confirm',
 source_channel: 'confirmation_link',
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 // #5681 — the double opt-in confirmation click is an affirmative action
 // that was recording no attribution at all. Same metadata.ip/user_agent
 // shape already used by the ESP webhook event writes (e.g.
 // newsletterMailtrapWebhookCore.js), not the `unsubscribe_*`-named fields.
 metadata: {
 ip: forensicFields.unsubscribe_ip || null,
 user_agent: forensicFields.unsubscribe_user_agent || null,
 },
 });

 // Fire the welcome email within seconds of confirmation instead of
 // waiting for the nightly cron fallback (up to 24h late). Best-effort and
 // non-blocking: this action's HTTP status/HTML response must never change
 // because of a welcome-email failure — the subscriber is confirmed either
 // way, and the nightly cron / presigned-link endpoint remain as fallback
 // sends. Lazy import to keep this action's cold-start path unchanged when
 // the subscriber was already confirmed (the common re-click case).
 if (!companyFollowOnly && !alreadyConfirmed && !companyFollowPending) {
  try {
   const { sendNewsletterWelcomeEmail } = await import('./newsletterWelcomeEmail.js');
   await sendNewsletterWelcomeEmail({ email: normalizedEmail, locale: lang, db, trigger: 'confirm' });
  } catch (welcomeErr) {
   console.warn('[newsletterManage] Welcome email dispatch failed (non-fatal):', welcomeErr?.message || welcomeErr);
  }
 }
 }

 // Generate a custom auth token for auto-login after confirmation.
 const { uid: confirmedUid, authToken } = await mintAuthSession(normalizedEmail);

 // The DOI click is the consent boundary the follow was parked for: turn the
 // server-recorded intents into CompanyAlerts now, whatever device opened the
 // link. Only an intent set that is entirely satisfied closes the follow-up
 // action; anything still pending keeps the existing "return to the company"
 // marker (legacy clients that recorded no server intent included).
 const followOutcome = await fulfillFollowIntentsOnClick(db, normalizedEmail, confirmedUid, 'confirmation_link');
 const followFulfilled = companyFollowFulfilledSummary(followOutcome);
 const followupStillRequired = companyFollowPending && !(followFulfilled && followOutcome.pending === 0);

 const confirmTitle = alreadyConfirmed
 ? `${t(lang, 'manageResubscribeTitle')}`
 : `${t(lang, 'manageResubscribeTitle')}`;
 const confirmMessage = alreadyConfirmed
 ? `<strong>${normalizedEmail}</strong> ${t(lang, 'manageAlreadyUnsubscribed') === t('it', 'manageAlreadyUnsubscribed') ? 'è già confermato.' : 'is already confirmed.'}`
 : `<strong>${normalizedEmail}</strong> — ${t(lang, 'manageResubscribeNote')}`;

 return {
  status: 200,
  authToken,
  alreadyConfirmed,
  ...(followFulfilled ? { companyFollowFulfilled: { ...followFulfilled, newsletterActive: !companyFollowOnly } } : {}),
  ...(followupStillRequired ? {
   companyFollowFollowup: {
    required: true,
    sourcePath: safeFollowupPath(subscriberData.source_page),
    newsletterActive: !companyFollowOnly,
   },
  } : {}),
  html: buildResponseHtml({
 title: confirmTitle,
 message: confirmMessage,
 showResubscribe: false,
 email: normalizedEmail,
 token,
 locale: lang,
 }),
 };
 }

 if (action === 'resubscribe') {
 // ── A GET renders the form and writes NOTHING (#5711) ──────────────────
 //
 // Not a 405, and not an error page: the recipient may legitimately arrive
 // here by GET — an archived confirmation page, a forwarded link, a browser
 // that turned the POST into a GET on a redirect — and telling a human
 // "method not allowed" for wanting back on a list is absurd. They get the
 // same branded page with the same button; pressing it POSTs.
 //
 // Zero writes on this path is a property, not an omission. A scanner that
 // sweeps every URL in a message hits this branch once per link it invented;
 // if it left an event behind, the sweep would write to Firestore under the
 // recipient's document and pollute exactly the event trail #5711's
 // measurement reads.
 if (httpMethod !== 'POST') {
 return {
 status: 200,
 resubscribeApplied: false,
 html: buildResponseHtml({
 title: t(lang, 'manageResubscribeConfirmTitle'),
 message: `<strong>${normalizedEmail}</strong> — ${t(lang, 'manageResubscribeConfirmBody')}`,
 showResubscribe: true,
 email: normalizedEmail,
 token: resubscribeFormToken(),
 locale: lang,
 }),
 };
 }

 // ── Second layer: a re-subscribe inside the burst window, from the same
 // user agent that opted out, is a scan and is refused — AND RECORDED.
 // Provider suppressions are checked before this explicit reactivation path.
 //
 // Readable only because `unsubscribed_at` and `unsubscribe_user_agent`
 // now survive a re-subscription (see below): the previous behaviour
 // deleted the stamp, so this comparison had nothing to compare against.
 // Fail-open on a read error — the POST gate is the primary defence, and a
 // Firestore blip must not cost somebody their re-subscription.
 let burst = null;
 // Does the document ALREADY carry the consent stamp? (#5717 item 2.)
 //
 // Default `false` = "write it", i.e. exactly today's behaviour, because the
 // read below is fail-open: a Firestore blip must not cost a first-time
 // re-subscriber the only record of their consent. The flag can therefore only
 // ever SUPPRESS a redundant bump, never suppress a first write.
 let priorHasStamp = false;
 let priorAddressSuppressed = false;
 // Known only after a successful read: a failed read never writes a
 // creation date, which on a merge would overwrite the real one.
 let priorCreationStamp = {};
 try {
 const priorSnap = await db.collection('newsletter_subscribers').doc(normalizedEmail).get();
 const prior = priorSnap.exists ? (priorSnap.data() || {}) : {};
 priorAddressSuppressed = isAddressSuppressed(prior.status);
 priorHasStamp = !!(prior.confirmed_at || prior.confirmedAt);
 priorCreationStamp = creationStampIfMissing(prior);
 const optOutMs = toEpochMillis(prior.unsubscribed_at) ?? toEpochMillis(prior.unsubscribedAt);
 const priorAgent = typeof prior.unsubscribe_user_agent === 'string' ? prior.unsubscribe_user_agent : null;
 const currentAgent = typeof forensicFields.unsubscribe_user_agent === 'string'
 ? forensicFields.unsubscribe_user_agent
 : null;
 const gapMs = optOutMs == null ? null : Date.now() - optOutMs;
 if (
 gapMs != null
 && gapMs >= 0
 && gapMs < RESUBSCRIBE_BURST_WINDOW_MS
 && priorAgent
 && currentAgent
 && priorAgent === currentAgent
 ) {
 burst = { gapMs, agent: currentAgent };
 }
 } catch (readErr) {
 console.warn('[resubscribe] burst pre-check unavailable (fail-open):', readErr?.message || readErr);
 }

 if (priorAddressSuppressed) {
 return {
  status: 409,
  resubscribeApplied: false,
  resubscribeRefusedReason: 'email_suppressed',
  html: buildResponseHtml({
   title: t(lang, 'manageErrorTitle'),
   message: `<strong>${normalizedEmail}</strong> — ${t(lang, 'manageErrorInvalidAction')}`,
   showResubscribe: false,
   email: normalizedEmail,
   token,
   locale: lang,
  }),
 };
 }

 if (burst) {
 // Recorded, never silently dropped: a refusal nobody can count is
 // indistinguishable from a defence that never fires. The UA goes on the
 // event under a NEUTRAL name — the `unsubscribe_*` fields would be a lie
 // on a re-subscribe write (same reason as the
 // toggle_newsletter_subscription branch above).
 try {
 await db.collection('newsletter_subscribers').doc(normalizedEmail).collection('events').add({
 email: normalizedEmail,
 event_type: 'resubscribe_refused',
 source_channel: 'resubscribe_link',
 refusal_reason: 'burst_same_user_agent',
 gap_ms: burst.gapMs,
 request_method: httpMethod,
 request_user_agent: burst.agent,
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 });
 } catch (eventErr) {
 console.warn('[resubscribe] refusal event write failed:', eventErr?.message || eventErr);
 }

 return {
 status: 200,
 resubscribeApplied: false,
 resubscribeRefusedReason: 'burst_same_user_agent',
 html: buildResponseHtml({
 title: t(lang, 'manageResubscribeRefusedTitle'),
 message: `<strong>${normalizedEmail}</strong> — ${t(lang, 'manageResubscribeRefusedBody')}`,
 showResubscribe: true,
 email: normalizedEmail,
 token: resubscribeFormToken(),
 locale: lang,
 }),
 };
 }

 await db.collection('newsletter_subscribers').doc(normalizedEmail).set({
 email: normalizedEmail,
 status: 'confirmed',
 isActive: true,
 active: true,
 // A "riattiva" on a row that was never captured (an opt-out on a
 // profile-only document) is its first relationship: date it.
 ...priorCreationStamp,
 account_deleted_at: FieldValue.delete(),
 resubscribed_at: FieldValue.serverTimestamp(),
 // The proof of consent, written HERE too and not only in the `confirm`
 // branch (#5677). This branch wrote `confirmed` with no stamp, and the
 // token that reaches it is an HMAC(email) checked without ever looking
 // at the previous status — so a subscriber who had NEVER confirmed
 // could unsubscribe (the link rides every transactional email, not
 // just post-confirmation ones), then click "riattiva" on the response
 // page, and land on `confirmed` with nothing backing it: the exact
 // fabricated consent #5677 exists to stop, through a live path.
 //
 // Writing the stamp is the right repair rather than refusing the
 // promotion, because a "riattiva" click IS an explicit act by the
 // recipient — which is why #5690 made `resubscribe_link` one of only
 // two signals allowed to lift a recorded opt-out
 // (isExplicitNewsletterReOptIn in services/newsletterSubscribers.ts).
 // This records the evidence for that act; it does not widen who may
 // perform it, and the opt-out guard there is untouched.
 //
 // It never went noticed because the `unsubscribe` branch above does NOT
 // delete `confirmed_at`: anyone who HAD confirmed once kept an old
 // stamp across the cycle, so only the never-confirmed were affected.
 //
 // WRITTEN ONCE, never bumped (#5717 item 2). Every click used to move
 // the stamp forward even on a document that already had one, and the
 // stamp is not only a boolean to its readers: `classifySuppressionDecay`
 // (scripts/lib/suppressionDecay.mjs) compares its RECENCY against
 // `unsubscribed_at` to decide whether an opt-out has been superseded. A
 // repeated "riattiva" could therefore keep re-superseding an opt-out on
 // demand. Nothing is lost by not bumping: that same comparison reads
 // `resubscribed_at` alongside it — written unconditionally two lines
 // above, by the explicit re-opt-in paths only — so the re-subscription
 // is still recorded, in the NARROWER field that means exactly it. What
 // this field means is "the consent happened", and the answer to when is
 // the first time, not the latest.
 //
 // Audited for this change (2026-08-13): no sunset or win-back window
 // reads `confirmed_at` at all — scripts/lib/subscriberSunset.mjs and
 // scripts/lib/dormantWinback.mjs key on send/engagement history — so the
 // supersession comparison above is its only recency consumer.
 ...(priorHasStamp ? {} : {
 confirmed_at: FieldValue.serverTimestamp(),
 confirmedAt: FieldValue.serverTimestamp(),
 }),
 // `unsubscribed_at` / `unsubscribedAt` are NOT cleared here, and this is
 // the second half of #5711. Deleting them made the re-subscription
 // destroy the record that the person had opted out — the very evidence a
 // supervisory authority asks for, and the signal the 186 resurrected
 // opt-outs of #5672 were found by. The production case that opened
 // #5711 read back `unsubscribed_at: null` afterwards, so the fastest
 // reactivation ever recorded left the tidiest-looking document.
 //
 // The stamp is append-only from here on. What lifts it for the senders is
 // this pair of fields, which they compare AGAINST the opt-out stamp —
 // see isNewsletterOptOutBinding in lib/newsletterOptOut.js and its
 // canonical twin services/newsletterOptOut.mjs. Both spellings, because
 // scripts/send-newsletter.mjs and the SPA read different ones (#5673).
 resubscribedAt: FieldValue.serverTimestamp(),
 updated_at: FieldValue.serverTimestamp(),
 updatedAt: FieldValue.serverTimestamp(),
 }, { merge: true });

 await db.collection('newsletter_subscribers').doc(normalizedEmail).collection('events').add({
 email: normalizedEmail,
 event_type: 'subscribe_completed',
 source_channel: 'resubscribe_link',
 // The verb, on the event trail, so the #5711 measurement can tell a
 // deliberate submission from whatever the previous GET link was
 // collecting. Every row written from here on says POST by construction.
 request_method: httpMethod,
 timestamp: FieldValue.serverTimestamp(),
 occurred_at: new Date().toISOString(),
 });

 return {
 status: 200,
 resubscribeApplied: true,
 html: buildResponseHtml({
 title: `${t(lang, 'manageResubscribeTitle')}`,
 message: `<strong>${normalizedEmail}</strong> — ${t(lang, 'manageResubscribeBody')} ${t(lang, 'manageResubscribeNote')}`,
 showResubscribe: false,
 email: normalizedEmail,
 token,
 locale: lang,
 }),
 };
 }
}
