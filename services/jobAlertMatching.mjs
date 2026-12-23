/**
 * Job-alert targeted matching heuristic.
 *
 * Upgrades the legacy binary substring matcher (scripts/send-job-alerts.mjs)
 * into a multi-signal relevance score that combines EVERY piece of intent we
 * already store about a subscriber — not just the keywords they typed:
 *
 *   1. Explicit alert keywords      → HARD filter (legacy contract preserved).
 *      A keyword is also allowed to match an exact structured category/sector
 *      value, because board sector filters are persisted in this same field.
 *   2. Source-job intent            → tokens from `sourceJobTitle` / `sourceJobSlug`,
 *                                      i.e. the job the user was viewing when they
 *                                      one-tap-subscribed. Stored since FRO-333 but
 *                                      previously UNUSED for matching.
 *   3. Newsletter subscriber profile → `job_company`, `job_category`,
 *                                      `job_search_query`, `sector_interest`,
 *                                      `location_interest`, `job_location`,
 *                                      `geo_city`, and the city `preferences`
 *                                      flags (lugano/bellinzona/mendrisio/chiasso).
 *   4. Progressive-enrichment profile → `workPosition` (soft tokens, same
 *                                      treatment as `sourceJobTitle`) and
 *                                      `municipality` (resolved to its
 *                                      commute-canton affinity — soft
 *                                      `preferredCantons` signal only).
 *
 * Why this matters: a "one-tap" subscriber (no typed keywords, just a
 * `sourceJobSlug`) used to match EVERY recent job — keywords were the only
 * filter, and an empty keyword list disabled it. Their daily email was a random
 * dump. By deriving soft keywords + company + sector from the job they engaged
 * with (and from their newsletter profile), we now require at least one targeted
 * signal before a job surfaces, and we rank the closest matches to the top.
 *
 * The functions here are PURE (no Firestore / IO) so they can be unit-tested
 * directly — see tests/job-alert-matching.test.ts.
 */

import { extractKeywords } from './newsletter-content.mjs';
import { normalizeJobCategory } from './jobCategoryNormalization.mjs';
import { buildStemmedHaystack, normalizeSearchText, stemSearchToken } from './textUtils.ts';
import { cantonSearchTokens } from './cantonList.ts';
import { STOPWORDS } from '../scripts/lib/query-tokenizer.mjs';
import { professionSynonymText } from './professionSynonymsCore.mjs';
import { expandAlertKeywords } from './jobAlertProfessionNames.mjs';
import { readKeywordPlaces, splitAlertKeyword, townCantons } from './jobAlertKeywordParts.mjs';
import {
  canonicalCompanyProfileSlug,
  companyDisplayIdentityKeys,
} from '../build-plugins/shared/companyProfileSlug.mjs';
import { companyFollowGroupKey } from '../build-plugins/shared/companyFollowGroups.mjs';
import { locationTokenVariants, normalizeLocToken } from './locToken.mjs';
import { municipalityToCantons } from './provinceCantonAffinity.ts';
import {
 activeApplicationIntentJobKeys,
 buildApplicationIntentJobKey,
 ALERT_APPLICATION_INTENT_BOOST,
} from './applicationIntentRanking.mjs';

/** @typedef {Set<string>} TokenSet */

/**
 * The 26 Swiss canton codes (lowercased). Used to recognize a 2-letter canton
 * token among the profile's preferred-location signals (a source/clicked job's
 * geography is stored as `[location, canton]`, so "ti" arrives as a raw signal
 * and must resolve to itself, not be looked up as a city).
 *
 * Deliberately a small local copy, not an import of the canonical
 * `TARGET_CANTONS` (scripts/lib/crawler-location-config.mjs): that 600-line
 * crawler-config module would pull a cross-layer (services → scripts/lib)
 * dependency into the matcher for one fixed fact. The set of cantons is
 * constant (zero drift risk), so duplication is safe here.
 */
const SWISS_CANTONS = new Set([
  'zh', 'be', 'lu', 'ur', 'sz', 'ow', 'nw', 'gl', 'zg', 'fr', 'so', 'bs', 'bl',
  'sh', 'ar', 'ai', 'sg', 'gr', 'ag', 'tg', 'ti', 'vd', 'vs', 'ne', 'ge', 'ju',
]);

const SOFT_SEARCH_STOP_WORDS = new Set([...STOPWORDS].map(normalizeSearchText));

function hasSearchIntent(query) {
  return normalizeSearchText(query).split(' ')
    .some((token) => token.length >= 2 && !SOFT_SEARCH_STOP_WORDS.has(token));
}

/**
 * One-tap board/category alerts predate a structured category field and store
 * the localized board label in `keywords` (for example, "Tecnologia"). Keep
 * recognizing those persisted labels instead of treating them as literal job
 * text. The keys are deliberately limited to the labels emitted by the four
 * supported board locales. Raw sector labels are handled separately by the
 * exact structured-value fallback in the scorer.
 */
const ALERT_CATEGORY_LABELS = new Map([
  ['technology', 'tech'],
  ['tecnologia', 'tech'],
  ['technologie', 'tech'],
  ['tech', 'tech'],
  ['it', 'tech'],
  ['software', 'tech'],
  ['informatik', 'tech'],
  ['informatique', 'tech'],
  ['finance', 'finance'],
  ['finanza', 'finance'],
  ['finanzen', 'finance'],
  ['healthcare', 'health'],
  ['health', 'health'],
  ['sanita', 'health'],
  ['gesundheit', 'health'],
  ['sante', 'health'],
  ['medical', 'health'],
  ['engineering', 'engineering'],
  ['production', 'engineering'],
  ['manufacturing', 'engineering'],
  ['maintenance', 'engineering'],
  ['ingegneria', 'engineering'],
  ['ingenieurwesen', 'engineering'],
  ['ingenierie', 'engineering'],
  ['administration', 'admin'],
  ['admin', 'admin'],
  ['amministrazione', 'admin'],
  ['verwaltung', 'admin'],
  ['hospitality', 'hospitality'],
  ['ristorazione', 'hospitality'],
  ['gastronomie', 'hospitality'],
  ['ospitalita', 'hospitality'],
  ['gastgewerbe', 'hospitality'],
  ['hotellerie', 'hospitality'],
  ['sales marketing', 'sales'],
  ['sales', 'sales'],
  ['marketing', 'sales'],
  ['vendite marketing', 'sales'],
  ['vertrieb marketing', 'sales'],
  ['ventes marketing', 'sales'],
  ['other', 'other'],
  ['altro', 'other'],
  ['sonstiges', 'other'],
  ['autre', 'other'],
]);

/**
 * The crawler corpus carries both canonical categories and publisher/source
 * labels. These aliases are only used on the structured `category`/`sector`
 * side of the comparison; they never turn a free-form alert keyword into a
 * category intent.
 */
const JOB_CATEGORY_VALUES = new Map([
  ['tech', 'tech'],
  ['it', 'tech'],
  ['software', 'tech'],
  ['technology', 'tech'],
  ['tecnologia', 'tech'],
  ['technologie', 'tech'],
  ['informatica', 'tech'],
  ['informatik', 'tech'],
  ['informatique', 'tech'],
  ['information technology', 'tech'],
  ['finance', 'finance'],
  ['finanza', 'finance'],
  ['finanzen', 'finance'],
  ['financial', 'finance'],
  ['banking', 'finance'],
  ['bank', 'finance'],
  ['contabilita', 'finance'],
  ['health', 'health'],
  ['healthcare', 'health'],
  ['sanita', 'health'],
  ['gesundheit', 'health'],
  ['sante', 'health'],
  ['medical', 'health'],
  ['medical affairs', 'health'],
  ['regulatory', 'health'],
  ['care', 'health'],
  ['cura', 'health'],
  ['soins', 'health'],
  ['pflege', 'health'],
  ['fisioterapia', 'health'],
  ['nursing', 'health'],
  ['infermieristica', 'health'],
  ['pharma', 'health'],
  ['pharmacy', 'health'],
  ['engineering', 'engineering'],
  ['ingegneria', 'engineering'],
  ['ingenieurwesen', 'engineering'],
  ['ingenierie', 'engineering'],
  ['quality assurance', 'engineering'],
  ['quality', 'engineering'],
  ['operations', 'engineering'],
  ['production', 'engineering'],
  ['produzione', 'engineering'],
  ['manufacturing', 'engineering'],
  ['maintenance', 'engineering'],
  ['admin', 'admin'],
  ['administration', 'admin'],
  ['amministrazione', 'admin'],
  ['verwaltung', 'admin'],
  ['hr', 'admin'],
  ['human resources', 'admin'],
  ['general services', 'admin'],
  ['servizi generali', 'admin'],
  ['office', 'admin'],
  ['hospitality', 'hospitality'],
  ['ospitalita', 'hospitality'],
  ['gastgewerbe', 'hospitality'],
  ['hotellerie', 'hospitality'],
  ['ristorazione', 'hospitality'],
  ['restaurant', 'hospitality'],
  ['hotel', 'hospitality'],
  ['tourism', 'hospitality'],
  ['gastronomie', 'hospitality'],
  ['sales', 'sales'],
  ['marketing', 'sales'],
  ['sales marketing', 'sales'],
  ['vendite marketing', 'sales'],
  ['vertrieb marketing', 'sales'],
  ['ventes marketing', 'sales'],
  ['commercial', 'sales'],
  ['commerce', 'sales'],
  ['other', 'other'],
  ['altro', 'other'],
  ['sonstiges', 'other'],
  ['autre', 'other'],
]);

function normalizeCategoryValue(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function alertCategoryKey(value) {
  return ALERT_CATEGORY_LABELS.get(normalizeCategoryValue(value)) || null;
}

function jobCategoryKey(value) {
  return JOB_CATEGORY_VALUES.get(normalizeCategoryValue(value)) || null;
}

function jobCategoryKeys(job) {
  const keys = new Set(
    [job?.category, job?.sector]
      .map(jobCategoryKey)
      .filter(Boolean),
  );
  // The board presents canonical categories inferred from category + title /
  // department. Alerts persist those board values, while the sender receives
  // the raw crawler row. Use the board's exact normalizer as well as the
  // existing structured aliases (never classify from an email's translation).
  if (typeof job?.title === 'string' && job.title.trim()) {
    keys.add(normalizeJobCategory(job.category, `${job.title} ${String(job.department || '')}`));
  }
  return keys;
}

function jobTaxonomyValues(job) {
  return new Set(
    [job?.category, job?.sector]
      .map(normalizeCategoryValue)
      .filter(Boolean),
  );
}

/**
 * Minimum number of in-area matches required before {@link partitionByGeoPreference}
 * drops out-of-area jobs entirely. Below this floor the email is padded with
 * out-of-area matches so a subscriber with few local jobs is never starved.
 */
export const GEO_PREFERENCE_MIN_LOCAL = 5;

/**
 * The first-seen instant the alert planner ranks on: the exact expression the
 * send loop used inline — `0` without a `firstSeenAt`, otherwise whatever
 * `new Date(firstSeenAt).getTime()` returns, `NaN` for a malformed value.
 * Defined once so the per-row copy of the candidate index cannot drift.
 *
 * @param {object} job
 * @returns {number}
 */
export function jobFirstSeenMs(job) {
  return job.firstSeenAt ? new Date(job.firstSeenAt).getTime() : 0;
}

/**
 * Freshness-boost windows for {@link freshnessBoost}. The 48h outer window
 * deliberately matches the "✨ NUOVA" badge window in the alert email
 * (send-job-alerts.mjs) so a boosted job and a badged job are the same thing.
 */
export const FRESHNESS_BOOST_24H_MS = 24 * 60 * 60 * 1000;
export const FRESHNESS_BOOST_48H_MS = 48 * 60 * 60 * 1000;

/**
 * Relevance bonus for GENUINELY new jobs, keyed on `firstSeenAt` — the only
 * recency field the crawlers set once and never refresh (`crawledAt` updates on
 * every re-crawl, `postedDate` is employer-declared and often missing/stale).
 *
 * Why: the alert sender's candidate pool is a rolling `crawledAt` window, which
 * re-admits the ENTIRE re-crawled inventory every day (~16k jobs vs ~400
 * actually new). Score ties were previously broken by `firstSeenAt` recency,
 * but a stale job with a marginally higher relevance score still headlined the
 * email over a just-published equally-relevant one. This graduated boost
 * (+2 within 24h, +1 within 48h) lets truly fresh listings win those near-ties
 * without letting an irrelevant-but-new job outrank a strong old match.
 *
 * Pure: caller supplies `nowMs`. Returns 0 for jobs with no parseable
 * `firstSeenAt` (never resurrects a 0-score job — callers must only add the
 * boost to already-positive scores).
 *
 * @param {object} job    Job from data/jobs.json.
 * @param {number} nowMs  Current epoch ms.
 * @returns {0|1|2}
 */
export function freshnessBoost(job, nowMs) {
  const ts = Date.parse(String(job?.firstSeenAt || ''));
  if (!Number.isFinite(ts)) return 0;
  const age = nowMs - ts;
  if (age < 0) return 0; // malformed future timestamp — no boost
  if (age <= FRESHNESS_BOOST_24H_MS) return 2;
  if (age <= FRESHNESS_BOOST_48H_MS) return 1;
  return 0;
}

/**
 * @typedef {object} AlertProfile
 * @property {TokenSet}  hardKeywords  Explicit user keywords (hard filter when non-empty).
 * @property {string[]} hardSearchQueries Untouched backfill searches, matched as board search tokens.
 * @property {string[]} softSearchQueries Existing profile/browsing searches, used only as fallback intent.
 * @property {Set<string>} hardCategoryKeys  Board taxonomy labels persisted as
 *                                           keywords, matched against structured
 *                                           job category/sector fields.
 * @property {Set<string>} hardTaxonomyValues  Normalized explicit values checked
 *                                             for exact equality against raw
 *                                             structured job category/sector fields.
 * @property {TokenSet}  softTokens    Intent tokens from source job + newsletter profile.
 * @property {string}    company       Normalized company affinity token ('' when none).
 * @property {string[]}  companyKeys   Exact display identities, including declared aliases and legal forms.
 * @property {string[]}  locations     Lowercased location signals (soft — ranking only).
 * @property {string[]}  alertLocations Lowercased locations the user explicitly set ON THE ALERT.
 *                                       HARD filter when non-empty: a job outside these (and the
 *                                       cantons) is dropped even if keywords match.
 * @property {string[]}  cantons       Lowercased canton codes (cantonFilter) — HARD geo filter too.
 * @property {string[]}  geoCantons    The `cantons` that let a job in on their own (no town chosen there).
 * @property {{name: string, label: string}[]} preferredTowns Towns read from the keywords: their jobs go first.
 * @property {string[]}  sectors       Lowercased sector / category signals.
 * @property {string[]}  contractTypes Lowercased contract-type signals.
 * @property {string[]}  specificJobIds    Exact job ids this alert is pinned to (hard scope).
 * @property {string}    specificCompanyKey Canonical employer profile key this alert is pinned to ('' when none).
 * @property {string[]}  preferredLocations High-confidence geo signals (home city + explicit
 *                                       on-site filters + clicked/source job) for the graduated
 *                                       geo PREFERENCE — see {@link partitionByGeoPreference}.
 * @property {string[]}  preferredCantons  Cantons resolved from preferredLocations (graduated preference).
 */

const uniq = (arr) => [...new Set(arr.filter(Boolean))];

function normalizedCriteria(values) {
  return (values || []).map((value) => String(value || '').trim().toLowerCase());
}

function sameCriteriaOrder(left, right) {
  const a = normalizedCriteria(left);
  const b = normalizedCriteria(right);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Remove only the source-context criteria that the newsletter backfill writer
 * generated before it learned to keep a recovered offer title soft. Explicit
 * or edited alert criteria remain hard: an extra, removed, or reordered value
 * means the array no longer matches one of the writer's exact legacy forms.
 *
 * `backfill-newsletter-job-context.mjs` uses `job_search_query` for a recovered
 * offer title. When that marker is present, even that one value is source-job
 * intent rather than a typed query. The writer's earlier forms are retained
 * here so existing alerts self-heal at read time without a destructive data
 * migration.
 */
function hardCriteriaForAlert(alert, subscriber) {
  const values = Array.isArray(alert?.keywords) ? alert.keywords : [];
  const literal = { keywords: values, searchQueries: [] };
  const marker = String(alert?.backfilled_from || alert?.backfilledFrom || '').trim();
  if (!marker.startsWith('newsletter_subscribers:') || values.length === 0) return literal;

  const sub = subscriber || {};
  const query = String(sub.job_search_query || '').trim();
  const category = String(sub.job_category || '').trim();
  const title = String(sub.job_title || alert?.sourceJobTitle || '').trim();
  const recoveredSourceJobContext = Boolean(
    String(sub.job_context_backfill_source || '').trim()
      || String(sub.job_context_backfill_slug || '').trim(),
  );
  const legacyContext = uniq([query, category, title]);
  const legacyWriterContext = legacyContext.filter((value) => {
    const normalized = value.toLowerCase();
    return normalized !== category.toLowerCase()
      || normalized === query.toLowerCase()
      || normalized === title.toLowerCase();
  });
  const generatedForms = [legacyContext, legacyWriterContext, uniq([query])]
    .filter((form) => form.length > 0);
  if (!generatedForms.some((form) => sameCriteriaOrder(values, form))) return literal;

  const generatedValues = new Set(normalizedCriteria([query, category, title]));
  const explicitQuery = recoveredSourceJobContext ? '' : query.toLowerCase();
  const keywords = values.filter((value) => {
    const normalized = String(value || '').trim().toLowerCase();
    return normalized === explicitQuery || !generatedValues.has(normalized);
  });
  return {
    keywords,
    // A search captured from the board is an AND of normalized tokens over
    // listing fields, not a quoted, contiguous phrase in its description.
    // Only untouched generated arrays get this treatment; edited criteria
    // retain the explicit alert's literal keyword contract.
    searchQueries: explicitQuery ? [query] : [],
  };
}

/**
 * Remove only the source-offer location that the newsletter backfill writer
 * placed in the alert before it learned to keep that context soft. Explicit
 * or edited alert locations remain hard: the raw array must be exactly the
 * single value generated from `job_location`, including casing and whitespace.
 * This mirrors buildAlertPayload's write-time migration for existing alerts
 * that have not received another subscriber write yet.
 */
function hardLocationValuesForAlert(alert, subscriber) {
  const values = Array.isArray(alert?.locations) ? alert.locations : [];
  const marker = String(alert?.backfilled_from || alert?.backfilledFrom || '').trim();
  if (!marker.startsWith('newsletter_subscribers:') || values.length === 0) return values;

  const sourceLocation = String(subscriber?.job_location || '').trim();
  if (!sourceLocation) return values;
  const generated = [sourceLocation];
  return JSON.stringify(values) === JSON.stringify(generated) ? [] : values;
}

/**
 * Normalize a company display name / key into a compact, canonical token:
 * lowercased, accent-stripped, alphanumerics only, with declared brand aliases
 * folded by the shared company profile slug. This reconciles the newsletter
 * `job_company` display name ("Board International") with the canonical
 * employer key stored on the alert. The job-side pinned comparison deliberately
 * uses the display name only: a crawler key can cover several employer labels.
 * Returns '' for values too short to be a reliable signal (avoids matching on
 * stray 1-2 char fragments like legal-form suffixes).
 * @param {string} value
 * @returns {string}
 */
function normalizeCompanyToken(value) {
  const t = canonicalCompanyProfileSlug(value, value).replace(/-/g, '');
  return t.length >= 3 ? t : '';
}

/**
 * Company token for the PINNED-employer comparison, with declared brand aliases
 * folded onto their canonical employer key and follow-group members
 * (build-plugins/shared/companyFollowGroups.mjs: «Coop» and «Coop
 * Genossenschaft») folded onto their group key. Both sides are compared by
 * exact equality; crawler keys are intentionally not an identity fallback.
 *
 * @param {string} value
 * @returns {string}
 */
function canonicalCompanyToken(value) {
  const t = companyFollowGroupKey(canonicalCompanyProfileSlug(value, value)).replace(/-/g, '');
  return t.length >= 3 ? t : '';
}

/**
 * Resolve the exact canonical display identities accepted by a company pin.
 * The shared crawler key is intentionally absent: one key can cover several
 * employer labels, while legal-form and declared-brand variants are resolved
 * by the shared display-identity helper.
 *
 * @param {object|null|undefined} job
 * @returns {string[]}
 */
export function pinnedCompanyIdentityKeys(job) {
  return companyDisplayIdentityKeys(job?.company).map(canonicalCompanyToken);
}

/**
 * Explain why a job cannot safely enter a company-pinned comparison.
 *
 * A job-specific pin may rely on its stable job id alone. A company pin,
 * however, needs a resolvable canonical company identity; an absent/garbled
 * key is quarantined by the sender rather than guessed from display text.
 *
 * @param {object|null|undefined} job
 * @param {AlertProfile|null|undefined} profile
 * @returns {string|null}
 */
export function jobCompanyIdentityQuarantineReason(job, profile) {
  if (!profile?.specificCompanyKey) return null;
  return pinnedCompanyIdentityKeys(job).length > 0
    ? null
    : 'unresolved-job-company-key';
}

/**
 * Map the newsletter city-preference booleans to lowercase city tokens.
 * @param {Record<string, unknown> | null | undefined} preferences
 * @returns {string[]}
 */
function preferenceCities(preferences) {
  if (!preferences || typeof preferences !== 'object') return [];
  const cities = ['lugano', 'bellinzona', 'mendrisio', 'chiasso'];
  return cities.filter((c) => preferences[c] === true);
}

/**
 * @typedef {object} AlertProfileExtras
 * @property {string[]} [behaviorLocations] Locations the subscriber actually
 *   browsed — `filterUsage.location` keys + `viewedJobs[].location` from the
 *   `newsletter_subscribers/{email}/private/personalization` subdoc. Folded into
 *   the SOFT location set (ranking only): the precise location signal the issue
 *   #2993 asks us to use, which the matcher previously never read (it lives in a
 *   sibling subcollection, not the flat subscriber doc).
 * @property {string[]} [behaviorTokens]   Free-text intent from browsing —
 *   `searches[].query` + `viewedJobs[].category`. Folded into SOFT tokens.
 * @property {string[]} [cvSkills] Skill and language terms from the owner's
 *   private CV profile, included only after the owner enables CV-based job-alert
 *   ranking. They are ranking signals and never become hard filters.
 * @property {string[]} [sourceJobLocations] Location + canton of the job the
 *   user one-tap-subscribed from. A one-tap alert carries no explicit
 *   location/canton, so a "nurse in Ticino" subscription used to match nurse
 *   jobs across all of Switzerland. Folding the source job's geography into the
 *   SOFT location set ranks same-area jobs to the top without hard-dropping the
 *   rest (which could zero out a sparse match set).
 * @property {string[]} [strongLocations] HIGH-CONFIDENCE geo signals that drive
 *   the in-area / out-area split in {@link partitionByGeoPreference}: the
 *   locations the user EXPLICITLY filtered by on-site (`filterUsage.location`
 *   keys) plus the geography of the job they clicked / one-tap-subscribed from.
 *   Unlike `behaviorLocations` these exclude passive viewed-job cities, so a
 *   single curiosity click on a far-away role can't widen the preference.
 * @property {Record<string,string>|Map<string,string>} [cityToCanton] Lowercased
 *   city → canton index (built from the full jobs dataset) used to resolve the
 *   preferred cities to their cantons for the geo-preference split.
 * @property {Record<string,unknown>|null} [applicationIntent] Bounded private
 *   exact-job intent projection; opted-out or expired entries score zero.
 * @property {number} [now] Fixed epoch for deterministic retention checks/tests.
 */

/** Fill missing targeting signals from the subscriber’s own alert channel. */
export function mergeAlertSubscriberSignals(subscriber = null, channelSubscriber = null) {
  const merged = { ...(subscriber || {}) };
  // Only targeting fields cross this boundary. Consent, suppression, cadence
  // and delivery state continue to be evaluated on their original documents.
  for (const key of [
    'job_search_query', 'job_category', 'sector_interest', 'job_title', 'job_slug',
    'workPosition', 'headline', 'job_company', 'location_interest', 'job_location', 'geo_city',
    'municipality',
  ]) {
    const value = merged[key];
    const fallback = channelSubscriber?.[key];
    if ((value == null || (typeof value === 'string' && !value.trim()))
      && typeof fallback === 'string' && fallback.trim()) merged[key] = fallback;
  }
  merged.preferences = { ...(channelSubscriber?.preferences || {}), ...(subscriber?.preferences || {}) };
  return merged;
}

/**
 * Build the matching profile for one alert, enriched with the subscriber's
 * newsletter document (may be null when the user has no newsletter record) and
 * optional behaviour/source-job signals.
 *
 * @param {object} alert       job_alert_subscribers/{email}/alerts/{id} document.
 * @param {object|null} [subscriber] newsletter_subscribers/{email} document.
 * @param {AlertProfileExtras} [extras] Behaviour + source-job soft signals.
 * @returns {AlertProfile}
 */
export function buildAlertProfile(alert, subscriber = null, extras = {}) {
  const a = alert || {};
  const sub = subscriber || {};
  const ex = extras || {};

  // 1. Explicit user keywords — hard requirement when present (legacy contract).
  const hardKeywordInputs = [];
  const hardCriteria = hardCriteriaForAlert(a, sub);
  for (const kw of hardCriteria.keywords) {
    const t = String(kw || '').toLowerCase().trim();
    if (t) hardKeywordInputs.push(t);
  }
  // «infermiere lugano»: the town is read out of the keyword, so the role is
  // matched as usual and the town drives geography (see below). A pinned alert
  // ignores keywords altogether.
  const explicitCantons = uniq((a.cantonFilter || []).map((c) => String(c || '').toLowerCase()));
  const pinned = [a.specificJobId, a.specificJobIds, a.specificCompanyKey].flat().some(Boolean);
  const places = pinned ? null : readKeywordPlaces(hardKeywordInputs, explicitCantons);
  const roleInputs = places ? places.roles : hardKeywordInputs;
  const hardSearchQueries = places
    ? uniq(hardCriteria.searchQueries.map((query) => splitAlertKeyword(query).role))
    : hardCriteria.searchQueries;

  // The alert's hard-filter contract stays intact (at least one profession
  // keyword must match), but cross-locale aliases now count as the same
  // profession. Without this, an English "nurse" alert could never match an
  // Italian "infermiere" listing even though the shared job-search taxonomy
  // already knows both terms.
  const hardKeywords = new Set(expandAlertKeywords(roleInputs));
  const hardCategoryKeys = new Set(
    roleInputs.map(alertCategoryKey).filter(Boolean),
  );
  const hardTaxonomyValues = new Set(
    roleInputs.map(normalizeCategoryValue).filter(Boolean),
  );

  // 2. Soft intent tokens — boost relevance and, for keyword-less alerts, act as
  //    the matching filter. Sourced from the job the user engaged with plus the
  //    newsletter onboarding context.
  const softTokens = new Set();
  const addTokens = (text) => {
    if (!text) return;
    for (const t of extractKeywords(text)) softTokens.add(t);
    // Source-job titles and profile queries are also cross-locale intent. Add
    // the aliases for the complete phrase so multi-word professions (for
    // example "chef de partie") expand before token scoring.
    const aliases = professionSynonymText(text);
    for (const t of extractKeywords(aliases)) softTokens.add(t);
  };
  addTokens(a.sourceJobTitle);
  addTokens(a.sourceJobSlug);
  addTokens(sub.job_search_query);
  addTokens(sub.job_category);
  addTokens(sub.sector_interest);
  addTokens(sub.job_slug);
  // Profile-enrichment signal (services/profileEnrichmentGating.ts):
  // the job title/role the subscriber entered on their profile — same
  // token treatment as sourceJobTitle above.
  addTokens(sub.workPosition);
  // OAuth professional headlines are already stored on the subscriber. Treat
  // them like the self-described role, never as an explicit hard criterion.
  // Placeholder headlines such as "--" yield no tokens.
  if (typeof sub.headline === 'string') addTokens(sub.headline);
  // Browsing-derived intent (searches + viewed-job categories) from the
  // personalization subdoc.
  for (const t of ex.behaviorTokens || []) addTokens(t);
  for (const skill of (Array.isArray(ex.cvSkills) ? ex.cvSkills : []).slice(0, 40)) {
    if (typeof skill === 'string') addTokens(skill);
  }
  const softSearchQueries = uniq([sub.job_search_query, ...(ex.behaviorTokens || [])]
    .filter((query) => typeof query === 'string' && query.trim())
    .map((query) => query.trim()))
    .filter(hasSearchIntent);

  // 3. Company affinity — same employer the user already engaged with.
  const company = normalizeCompanyToken(sub.job_company);
  const companyKeys = companyDisplayIdentityKeys(sub.job_company).map(canonicalCompanyToken).filter(Boolean);

  // 4. Location signals.
  //    `alertLocations` = the locations the user explicitly picked ON THE ALERT
  //    → HARD geo filter (see scoreJobForAlert). `locations` = that set PLUS
  //    soft profile-derived signals (newsletter geo/interest + pref cities),
  //    used only for the +2 ranking boost so a profile city never silently
  //    constrains an alert the user scoped differently.
  const alertLocations = uniq(hardLocationValuesForAlert(a, sub)
    .map((l) => String(l || '').toLowerCase()));
  const locations = uniq([
    ...alertLocations,
    String(sub.location_interest || '').toLowerCase(),
    String(sub.job_location || '').toLowerCase(),
    String(sub.geo_city || '').toLowerCase(),
    ...preferenceCities(sub.preferences),
    // Browsing-derived locations (filter usage + viewed-job cities) and the
    // one-tap source job's geography. SOFT only — they rank same-area jobs up
    // but never hard-drop, so a sparse alert is never starved.
    ...(ex.behaviorLocations || []).map((l) => String(l || '').toLowerCase()),
    ...(ex.sourceJobLocations || []).map((l) => String(l || '').toLowerCase()),
  ]);

  // A town in the keyword scopes an alert with no explicit geography to its
  // canton; it never widens one that has it.
  const cantons = places && explicitCantons.length === 0 && alertLocations.length === 0
    ? places.cantons
    : explicitCantons;
  // Town and canton chosen together: the town narrows its own canton, so only
  // the other cantons still let a job in by themselves.
  const townScoped = new Set(alertLocations.flatMap(townCantons));
  const geoCantons = cantons.filter((code) => !townScoped.has(code));
  // Jobs in these towns go first in the email (rankEmailJobs `preferred`). Not
  // when the alert also asks for places the towns are not part of.
  const preferredTowns = places && alertLocations.length === 0
    && explicitCantons.every((code) => places.cantons.includes(code))
    ? places.towns
    : [];

  // 5. Sector signals.
  const sectors = uniq([
    ...(a.sectors || []).map((s) => String(s || '').toLowerCase()),
    String(sub.sector_interest || '').toLowerCase(),
    String(sub.job_category || '').toLowerCase(),
  ]);

  const contractTypes = uniq((a.contractTypes || []).map((c) => String(c || '').toLowerCase()));

  // 6. Job-specific scope — "notify me about THIS job/company". When set, it is a
  //    HARD filter (only the pinned job(s)/company surface); used for the
  //    per-job alert and to verify the canary loop. Accepts a single id/string
  //    or an array.
  const specificJobIds = uniq(
    [].concat(a.specificJobId || [], a.specificJobIds || []).map((v) => String(v || '').trim()),
  );
  // Folded, not merely normalised — see canonicalCompanyToken.
  const specificCompanyKey = canonicalCompanyToken(a.specificCompanyKey);

  // 7. Profile-derived geo PREFERENCE (issue #2993). When the alert carries no
  //    explicit location/canton scope, these HIGH-CONFIDENCE signals — the
  //    subscriber's resolved home city (location_interest / geo_city /
  //    job_location), the locations they EXPLICITLY filtered by on-site, and the
  //    geography of the job they clicked / one-tap-subscribed from — let the
  //    send loop prefer same-area jobs (partitionByGeoPreference). Kept distinct
  //    from the soft `locations` set above on purpose: that one also folds in
  //    PASSIVE viewed-job cities (noisier, e.g. a single curiosity click on a
  //    German-CH role) and only nudges ranking; the preference drives an actual
  //    in-area / out-area split, so we restrict it to the strong signals.
  const preferredLocations = uniq([
    String(sub.location_interest || '').toLowerCase(),
    String(sub.geo_city || '').toLowerCase(),
    String(sub.job_location || '').toLowerCase(),
    ...preferenceCities(sub.preferences),
    ...(ex.strongLocations || []).map((l) => String(l || '').toLowerCase()),
  ]);
  const cityToCanton = ex.cityToCanton && typeof ex.cityToCanton === 'object' ? ex.cityToCanton : {};
  const lookupCanton = (loc) => {
    const t = String(loc || '').trim().toLowerCase();
    if (!t) return '';
    // A raw 2-letter canton code (from a source/clicked job's geography) resolves
    // to itself; a city is mapped through the jobs-derived city→canton index.
    if (t.length === 2 && SWISS_CANTONS.has(t)) return t;
    for (const candidate of [t, ...locationTokenVariants(t)]) {
      const mapped = cityToCanton instanceof Map ? cityToCanton.get(candidate) : cityToCanton[candidate];
      const mappedCode = String(mapped ?? '').trim().toLowerCase();
      if (SWISS_CANTONS.has(mappedCode)) return mappedCode;
    }
    return '';
  };
  const preferredCantons = uniq([
    ...preferredLocations.map(lookupCanton),
    // Profile-enrichment signal (services/profileEnrichmentGating.ts): the
    // subscriber's Italian residence municipality, resolved to its
    // cross-border-commute canton(s) (services/provinceCantonAffinity.ts) —
    // soft-only, same graduated preference as the other preferredCantons signals.
    ...municipalityToCantons(sub.municipality).map((c) => c.toLowerCase()),
  ]);

  // A raw 2-letter canton code (from a clicked/source job's geography) is
  // already fully captured by preferredCantons above via lookupCanton.
  // Leaving it in preferredLocations too would make partitionByGeoPreference's
  // locTokenHit() treat the bare code as a city name — a redundant surface
  // that could theoretically collide with an unrelated 2-letter token in a
  // job's location text. Canton-level matching already covers this signal,
  // so drop bare codes here instead of reasoning about token collisions
  // downstream (review nit on PR #3146, issue #3155).
  const preferredLocationNames = preferredLocations.filter(
    (l) => !(l.length === 2 && SWISS_CANTONS.has(l)),
  );

  return {
    hardKeywords, hardCategoryKeys, hardTaxonomyValues, hardSearchQueries,
    softTokens, softSearchQueries, company, companyKeys, locations, alertLocations, cantons, geoCantons,
    preferredTowns, sectors, contractTypes,
    specificJobIds, specificCompanyKey, preferredLocations: preferredLocationNames, preferredCantons,
    applicationIntentJobKeys: activeApplicationIntentJobKeys(ex.applicationIntent, ex.now),
  };
}

/** Job-side values of {@link partitionByGeoPreference}, derived from the job itself. */
export function defaultPartitionCanton(job) {
  const canton = String(job?.canton || '').trim().toLowerCase();
  return SWISS_CANTONS.has(canton) ? canton : '';
}

export function defaultPartitionPaddedLoc(job) {
  return paddedLocHaystack(`${job?.location || ''} ${job?.addressLocality || ''} ${job?.addressRegion || ''} ${defaultPartitionCanton(job)}`);
}

/**
 * Apply the profile-derived geo PREFERENCE to a ranked job list (issue #2993).
 *
 * The matcher hard-filters geography ONLY on the locations/cantons the user set
 * ON THE ALERT. A keyword-only alert ("infermiere", no location) therefore
 * surfaced matching jobs across ALL of Switzerland even when the subscriber's
 * profile clearly pointed at one area (Bellinzona / Chiasso / Mendrisio) — the
 * "use the location fields for precise alerts" the issue asks for. This adds a
 * GRADUATED preference (deliberately NOT a hard filter, so a sparse alert is
 * never starved):
 *
 *   • no-op when the alert already has an explicit geo scope (the hard filter
 *     in scoreJobForAlert already ran — never second-guess an explicit choice);
 *   • no-op when the profile carries no preferred location/canton signal;
 *   • otherwise split the ranked jobs into in-area (canton ∈ preferredCantons OR
 *     location hits a preferredLocation) and the rest, returning in-area FIRST.
 *     The rest is appended ONLY when fewer than `minLocal` in-area jobs exist,
 *     so a user with plenty of local matches gets a local-only email while a
 *     user with few never ends up with an empty / too-thin one.
 *
 * Pure (no IO); order WITHIN each partition is preserved (the caller already
 * sorted by score then recency).
 *
 * `jobCanton` / `jobPaddedLoc` are the job-side values this split compares
 * (lowercased canton; {@link paddedLocHaystack} of `location addressLocality
 * addressRegion canton`). A caller that has them per row already (the candidate
 * index computes them once per run, perf-plan P2) passes accessors that return
 * the very same strings; the defaults derive them from the job as before.
 *
 * @param {object[]} jobs        Ranked jobs (best first).
 * @param {AlertProfile} profile Output of {@link buildAlertProfile}.
 * @param {{minLocal?: number, jobCanton?: (job: any) => string, jobPaddedLoc?: (job: any) => string}} [opts]
 * @returns {object[]}
 */
export function partitionByGeoPreference(jobs, profile, {
  minLocal = GEO_PREFERENCE_MIN_LOCAL,
  jobCanton: jobCantonOf = defaultPartitionCanton,
  jobPaddedLoc: jobPaddedLocOf = defaultPartitionPaddedLoc,
} = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (!profile) return list;
  // An explicit alert geo scope is already a HARD filter upstream.
  if ((profile.alertLocations?.length || 0) > 0 || (profile.cantons?.length || 0) > 0) return list;
  const prefLoc = profile.preferredLocations || [];
  const prefCanton = profile.preferredCantons || [];
  if (prefLoc.length === 0 && prefCanton.length === 0) return list;

  // `locTokenHit(jobLoc, l)` for every preferred location, with the needles
  // normalized once per call and the job side once per job (#9314).
  const prefLocNeedles = paddedLocNeedles(prefLoc);
  const inArea = [];
  const rest = [];
  for (const job of list) {
    const jobCanton = jobCantonOf(job);
    const hit = (prefCanton.length > 0 && jobCanton && prefCanton.includes(jobCanton))
      || (prefLocNeedles.length > 0 && includesAny(jobPaddedLocOf(job), prefLocNeedles));
    (hit ? inArea : rest).push(job);
  }
  return inArea.length >= minLocal ? inArea : inArea.concat(rest);
}

/** Small locale-independent values retained between alert batches. */
function jobMatchBaseFeatures(job, geo = null) {
  const canton = defaultPartitionCanton(job);
  const location = geo || {
    jobLoc: `${job.location || ''} ${job.addressLocality || ''} ${job.addressRegion || ''} ${canton}`.toLowerCase(),
    jobCanton: canton,
  };
  return {
    // Descriptions are identical across recipient locales. Keep the normalized
    // copy once per job; the full locale-specific text is assembled lazily.
    descriptionText: (job.description || '').toLowerCase(),
    // These compact locale-specific features are reused across alert batches;
    // never retain a locale's concatenated description here.
    localeFeatures: new Map(),
    jobCompany: normalizeCompanyToken(job.company),
    jobLoc: location.jobLoc,
    jobCanton: location.jobCanton,
    jobSector: `${job.sector || ''} ${job.category || ''}`.toLowerCase(),
    jobCategoryKeys: jobCategoryKeys(job),
    jobTaxonomyValues: jobTaxonomyValues(job),
    jobContract: String(job.contract || '').toLowerCase(),
  };
}

function jobMatchFeaturesWithBase(job, locale, shared) {
  const localeKey = locale || '';
  let localeFeatures = shared.localeFeatures.get(localeKey);
  if (!localeFeatures) {
    const localizedTitles = locale
      ? String((job.titleByLocale || {})[locale] || '')
      : Object.values(job.titleByLocale || {}).join(' ');
    localeFeatures = {
      titleText: `${job.title || ''} ${localizedTitles}`.toLowerCase(),
      jobTokens: extractKeywords(
        `${job.title || ''} ${localizedTitles} ${job.category || ''} ${job.sector || ''}`,
      ),
    };
    shared.localeFeatures.set(localeKey, localeFeatures);
  }
  return {
    titleText: localeFeatures.titleText,
    get fullText() { return `${localeFeatures.titleText} ${shared.descriptionText}`; },
    descriptionText: shared.descriptionText,
    jobTokens: localeFeatures.jobTokens,
    jobCompany: shared.jobCompany,
    jobLoc: shared.jobLoc,
    jobCanton: shared.jobCanton,
    jobSector: shared.jobSector,
    jobCategoryKeys: shared.jobCategoryKeys,
    jobTaxonomyValues: shared.jobTaxonomyValues,
    jobContract: shared.jobContract,
  };
}

/**
 * {@link jobMatchFeatures} for several locales of one job, sharing the
 * locale-independent base: the same objects `jobMatchFeatures(job, locale)`
 * returns, without rebuilding the base once per locale (perf-plan W1).
 *
 * @param {object} job
 * @param {string[]} locales
 */
export function jobMatchFeaturesByLocale(job, locales) {
  const shared = jobMatchBaseFeatures(job);
  return locales.map((locale) => jobMatchFeaturesWithBase(job, locale, shared));
}

/**
 * The job-side half of {@link scoreJobForAlert}: values that depend only on
 * the job and recipient locale, never on the alert.
 *
 * @param {object} job
 * @param {string} [locale]
 */
export function jobMatchFeatures(job, locale) {
  return jobMatchFeaturesWithBase(job, locale, jobMatchBaseFeatures(job));
}

/**
 * Location haystack in the exact shape `locTokenHit` compares against:
 * normalized and space-padded, so `padded.includes(' needle ')` answers
 * `locTokenHit(jobLoc, needle)` without normalizing the job side again.
 * An empty normalization pads to two spaces, which no padded needle (at least
 * three characters) can be found in — the same `false` locTokenHit returns.
 *
 * @param {string} jobLoc
 * @returns {string}
 */
export function paddedLocHaystack(jobLoc) {
  return ` ${normalizeLocToken(jobLoc)} `;
}

/**
 * The profile side of `locTokenHit`, normalized once per alert instead of once
 * per job: empty normalizations are dropped (locTokenHit answers `false` for
 * them), the rest are space-padded for {@link paddedLocHaystack}.
 *
 * @param {string[]} needles
 * @returns {string[]}
 */
export function paddedLocNeedles(needles) {
  const out = [];
  const seen = new Set();
  for (const needle of needles || []) {
    for (const variant of locationTokenVariants(needle)) {
      const padded = ` ${variant} `;
      if (!seen.has(padded)) {
        seen.add(padded);
        out.push(padded);
      }
    }
  }
  return out;
}

/**
 * Whether `haystack` contains any of the padded `needles`
 * ({@link paddedLocHaystack} / {@link paddedLocNeedles}).
 *
 * @param {string} haystack
 * @param {string[]} needles
 * @returns {boolean}
 */
export function includesAny(haystack, needles) {
  for (let i = 0; i < needles.length; i++) if (haystack.includes(needles[i])) return true;
  return false;
}

/** Whether bit `index` of a Uint32Array bitset is set. */
export function bitTest(bitset, index) {
  return (bitset[index >>> 5] & (1 << (index & 31))) !== 0;
}

/** A word this short sits inside too many others ("oss" in "possibile"). */
const SHORT_WORD_MAX = 3;
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
const keywordEdges = new Map();

/** Whether the character at `i` continues a word. ASCII first: this runs per hit. */
function isWordCharAt(text, i) {
  const code = text.charCodeAt(i);
  if (code >= 128) return WORD_CHAR.test(text[i]);
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || (code >= 65 && code <= 90);
}

/** Which ends of `keyword` are short words, which the text must not continue. */
function shortEdges(keyword) {
  let edges = keywordEdges.get(keyword);
  if (edges === undefined) {
    const first = keyword.match(/^[\p{L}\p{M}\p{N}]*/u)[0].length;
    const last = keyword.match(/[\p{L}\p{M}\p{N}]*$/u)[0].length;
    edges = {
      start: first > 0 && first <= SHORT_WORD_MAX,
      end: last > 0 && last <= SHORT_WORD_MAX,
      // "Mitarbeiter" (employee) and "Bearbeitung" are not compounds of "Arbeit".
      work: keyword.startsWith('arbeit'),
    };
    keywordEdges.set(keyword, edges);
  }
  return edges;
}

/**
 * Whether `text` carries `keyword`, both lowercased. Longer words match as a
 * piece of text, so German compounds keep working ("pfleger" in
 * "Krankenpfleger", "koch" in "Jungkoch"); a word of up to three characters,
 * on its own or at an end of a phrase, must be a whole word there. Unicode
 * letters, not `\b`, which does not see accents ("è possibile").
 */
export function textHasKeyword(text, keyword, from = 0, to = text.length) {
  if (!text.includes(keyword, from)) return false;
  let at = text.indexOf(keyword, from);
  const { start, end, work } = shortEdges(keyword);
  if (!start && !end && !work) return at <= to;
  for (; at !== -1 && at <= to; at = text.indexOf(keyword, at + 1)) {
    if (start && at > 0 && isWordCharAt(text, at - 1)) continue;
    if (end && at + keyword.length < text.length && isWordCharAt(text, at + keyword.length)) continue;
    if (work && (text.startsWith('mit', at - 3) || text.startsWith('be', at - 2))) continue;
    return true;
  }
  return false;
}

/** The only possible hit not fully inside one text segment. */
export function keywordAcrossTextJoin(titleText, descriptionText, keyword) {
  // Wider than the overlap: the word rule reads up to three characters before.
  const titleTail = titleText.slice(Math.max(0, titleText.length - keyword.length - 2));
  const joined = `${titleTail} ${descriptionText.slice(0, keyword.length)}`;
  // Only a hit over the joining space: the others touch a cut edge, and were
  // answered on the whole segments.
  return textHasKeyword(joined, keyword, Math.max(0, titleTail.length - keyword.length + 1), titleTail.length);
}

/** `titleText + ' ' + descriptionText` without building that large string. */
export function keywordInTextParts(titleText, descriptionText, keyword) {
  return textHasKeyword(titleText, keyword)
    || textHasKeyword(descriptionText, keyword)
    || keywordAcrossTextJoin(titleText, descriptionText, keyword);
}

/**
 * The locale-independent inputs of {@link searchHaystack}: they depend on the
 * job only, so a caller building the haystack of every locale for one job
 * computes them once (perf-plan W1).
 *
 * @param {object} job
 * @returns {{category: string, cantonNames: string}}
 */
export function searchHaystackShared(job) {
  return {
    category: normalizeJobCategory(job.category, `${job.title || ''} ${String(job.department || '')}`),
    cantonNames: cantonSearchTokens(job.canton),
  };
}

/**
 * Every text {@link searchHaystack} concatenates, resolved for `locale`. Plain
 * values only, so a worker thread can receive them (structured clone) and build
 * the haystack with {@link searchHaystackText} — the same composition.
 */
export function searchHaystackInputs(job, features, locale, shared = searchHaystackShared(job)) {
  return {
    titleText: features.titleText,
    description: job.descriptionByLocale?.[locale] ?? job.description ?? '',
    company: job.company || '',
    jobLoc: features.jobLoc,
    contract: job.contract || '',
    category: shared.category,
    jobSector: features.jobSector,
    cantonNames: shared.cantonNames,
    title: job.titleByLocale?.[locale] || job.title,
  };
}

/** The composition of the stemmed search haystack, from {@link searchHaystackInputs}. */
export function searchHaystackText(inputs) {
  return buildStemmedHaystack(`${inputs.titleText} ${inputs.description} ${inputs.company} ${inputs.jobLoc} ${inputs.contract} ${inputs.category} ${inputs.jobSector} ${inputs.cantonNames} ${professionSynonymText(inputs.title)}`);
}

export function searchHaystack(job, features, locale) {
  return searchHaystackText(searchHaystackInputs(job, features, locale));
}

export function compileSearchQuery(query) {
  const words = normalizeSearchText(query).split(' ').filter(Boolean);
  const tokens = words.map(stemSearchToken);
  // Same rule as the keywords: a short word is not the start of a longer one.
  const whole = words.map((word) => word.length <= SHORT_WORD_MAX);
  return { query: String(query).toLowerCase(), tokens, whole };
}

export function matchesSearchQuery(compiled, job, features, locale, cached = null) {
  // Unknown/unsupported script is never an empty AND matching everything.
  if (compiled.tokens.length === 0) {
    return keywordInTextParts(features.titleText, features.descriptionText, compiled.query);
  }
  const haystack = cached
    ? (cached.searchHaystack ??= searchHaystack(job, features, locale))
    : searchHaystack(job, features, locale);
  return compiled.tokens.every((token, i) => haystack.includes(compiled.whole[i] ? ` ${token} ` : ` ${token}`));
}

/**
 * Two bitmaps over an index space: `known` says the answer was computed, `hit`
 * holds it. Grown on demand, so the memo never needs to know the pool size up
 * front.
 */
function createSubstringMemo() {
  return { known: new Uint32Array(64), hit: new Uint32Array(64) };
}

const MAX_SHARED_DESCRIPTION_MEMOS = 2048;
const MAX_SHARED_SEARCH_MEMOS = 256;
const MAX_SHARED_DESCRIPTION_MEMO_JOBS = 65_536;
export const DESCRIPTION_TRIGRAM_BLOOM_WORDS = 128;
const DESCRIPTION_TRIGRAM_BLOOM_MASK = DESCRIPTION_TRIGRAM_BLOOM_WORDS * 32 - 1;

/** Build a 4,096-bit negative filter for substrings of one normalized description. */
export function buildDescriptionTrigramBloom(text) {
  const bloom = new Uint32Array(DESCRIPTION_TRIGRAM_BLOOM_WORDS);
  for (let index = 0; index + 2 < text.length; index++) {
    const first = text.charCodeAt(index) + 1;
    const second = text.charCodeAt(index + 1) + 1;
    const third = text.charCodeAt(index + 2) + 1;
    const hashA = (
      Math.imul(first, 0x9e3779b1)
      ^ Math.imul(second, 0x85ebca6b)
      ^ Math.imul(third, 0xc2b2ae35)
    ) >>> 0;
    const hashB = Math.imul(hashA ^ 0x27d4eb2d, 0x165667b1) >>> 0;
    let bit = hashA & DESCRIPTION_TRIGRAM_BLOOM_MASK;
    bloom[bit >>> 5] |= 1 << (bit & 31);
    bit = hashB & DESCRIPTION_TRIGRAM_BLOOM_MASK;
    bloom[bit >>> 5] |= 1 << (bit & 31);
    bit = (hashA + hashB) & DESCRIPTION_TRIGRAM_BLOOM_MASK;
    bloom[bit >>> 5] |= 1 << (bit & 31);
  }
  return bloom;
}

/** Compile up to five distributed query trigrams once per keyword. */
export function descriptionTrigramBloomQueryBits(keyword) {
  const gramCount = keyword.length - 2;
  if (gramCount <= 0) return [];
  const sampleCount = Math.min(5, gramCount);
  const bits = [];
  const seen = new Set();
  for (let sample = 0; sample < sampleCount; sample++) {
    const index = sampleCount === 1
      ? 0
      : Math.floor(sample * (gramCount - 1) / (sampleCount - 1));
    const first = keyword.charCodeAt(index) + 1;
    const second = keyword.charCodeAt(index + 1) + 1;
    const third = keyword.charCodeAt(index + 2) + 1;
    const hashA = (
      Math.imul(first, 0x9e3779b1)
      ^ Math.imul(second, 0x85ebca6b)
      ^ Math.imul(third, 0xc2b2ae35)
    ) >>> 0;
    const hashB = Math.imul(hashA ^ 0x27d4eb2d, 0x165667b1) >>> 0;
    for (const bit of [
      hashA & DESCRIPTION_TRIGRAM_BLOOM_MASK,
      hashB & DESCRIPTION_TRIGRAM_BLOOM_MASK,
      (hashA + hashB) & DESCRIPTION_TRIGRAM_BLOOM_MASK,
    ]) {
      if (seen.has(bit)) continue;
      seen.add(bit);
      bits.push(bit);
    }
  }
  return bits;
}

/** A false result is conclusive; a true result still needs the exact includes check. */
export function descriptionTrigramBloomMayContain(bloom, queryBits) {
  for (const bit of queryBits) {
    if ((bloom[bit >>> 5] & (1 << (bit & 31))) === 0) return false;
  }
  return true;
}

/** @returns {-1|0|1} unknown, miss, hit */
function memoRead(memo, index) {
  const word = index >>> 5;
  if (word >= memo.known.length) return -1;
  const bit = 1 << (index & 31);
  if ((memo.known[word] & bit) === 0) return -1;
  return (memo.hit[word] & bit) !== 0 ? 1 : 0;
}

function memoWrite(memo, index, found) {
  const word = index >>> 5;
  if (word >= memo.known.length) {
    let size = memo.known.length;
    while (size <= word) size *= 2;
    const known = new Uint32Array(size);
    known.set(memo.known);
    const hit = new Uint32Array(size);
    hit.set(memo.hit);
    memo.known = known;
    memo.hit = hit;
  }
  const bit = 1 << (index & 31);
  memo.known[word] |= bit;
  if (found) memo.hit[word] |= bit;
}

/**
 * `textHasKeyword(features.fullText, keyword)` for one cache entry, answered at most
 * once per (locale, keyword, job) — and the description scan at most once per
 * (keyword, job) across locales.
 *
 * `fullText` is `titleText + ' ' + description`, and only `titleText` depends
 * on the locale. An occurrence of the keyword therefore lies inside the title,
 * inside the description, or across the joining space; the three checks below
 * cover exactly those cases, so the answer is the one over the joined text.
 *
 * @param {{features: {titleText: string, descriptionText: string}, sharedFeatures: object, index: number, jobIndex: number}} entry
 * @param {ReturnType<typeof createSubstringMemo>} localeMemo (locale, keyword) memo over entry indexes
 * @param {ReturnType<typeof createJobFeatureStore>} featureStore
 * @param {string} keyword
 * @returns {boolean}
 */
function memoKeywordInFullText(entry, localeMemo, featureStore, keyword) {
  const known = memoRead(localeMemo, entry.index);
  if (known !== -1) return known === 1;
  const { titleText, descriptionText } = entry.features;
  let found = textHasKeyword(titleText, keyword);
  if (!found) {
    found = featureStore.descriptionContains(
      keyword,
      entry.jobIndex,
      descriptionText,
      entry.sharedFeatures,
    );
  }
  if (!found) found = keywordAcrossTextJoin(titleText, descriptionText, keyword);
  memoWrite(localeMemo, entry.index, found);
  return found;
}

/**
 * Run-scoped compact job data. Locale-independent base features, compact
 * per-locale title/token features, and a capped set of description keyword
 * bitmaps are shared. Search haystacks and per-batch bitmaps stay in the
 * shorter-lived cache returned by {@link createJobFeatureCache}. A hard-geo
 * miss can be rejected from the smaller geo record before the base builds the
 * description, taxonomy sets, or locale tokens.
 *
 * A caller that mutates a job between scores must not reuse this store. The
 * default (no cache) recomputes exactly as before.
 */
export function createJobFeatureStore() {
  const byJob = new WeakMap();
  const pinnedKeysByJob = new WeakMap();
  const jobIndexByJob = new WeakMap();
  const geoByJob = new WeakMap();
  let jobCount = 0;
  const descriptionMemos = new Map();
  const searchMemos = new Map();
  // Only built below the existing 65,536-job ceiling: at 512 bytes each,
  // description Bloom payload is capped at 32 MiB per run-scoped store.
  const descriptionBloomsByFeatures = new WeakMap();
  const geo = (job) => {
    let found = geoByJob.get(job);
    if (!found) {
      const canton = defaultPartitionCanton(job);
      found = {
        jobLoc: `${job.location || ''} ${job.addressLocality || ''} ${job.addressRegion || ''} ${canton}`.toLowerCase(),
        jobCanton: canton,
      };
      geoByJob.set(job, found);
    }
    return found;
  };
  const base = (job) => {
    let found = byJob.get(job);
    if (!found) {
      found = jobMatchBaseFeatures(job, geo(job));
      byJob.set(job, found);
    }
    return found;
  };
  const jobIndex = (job) => {
    let index = jobIndexByJob.get(job);
    if (index === undefined) {
      index = jobCount++;
      jobIndexByJob.set(job, index);
    }
    return index;
  };
  // Run-scoped half of a cache entry: the (job, locale) feature object, the
  // base it shares and the job's index in the substring memos. None of the
  // three depends on the alert or on the batch, so a batch only copies the
  // pointers instead of rebuilding the feature object (perf-plan P3).
  const runEntriesByJob = new WeakMap();
  const runEntry = (job, locale) => {
    let byLocale = runEntriesByJob.get(job);
    if (!byLocale) {
      byLocale = new Map();
      runEntriesByJob.set(job, byLocale);
    }
    const key = locale || '';
    let found = byLocale.get(key);
    if (!found) {
      const sharedFeatures = store.base(job);
      found = {
        features: jobMatchFeaturesWithBase(job, locale, sharedFeatures),
        sharedFeatures,
        jobIndex: store.jobIndex(job),
      };
      byLocale.set(key, found);
    }
    return found;
  };
  const descriptionMemo = (keyword, touch = true) => {
    let memo = descriptionMemos.get(keyword);
    if (memo) {
      if (touch) {
        descriptionMemos.delete(keyword);
        descriptionMemos.set(keyword, memo);
      }
      return memo;
    }
    memo = {
      ...createSubstringMemo(),
      bloomQueryBits: descriptionTrigramBloomQueryBits(keyword),
    };
    descriptionMemos.set(keyword, memo);
    if (descriptionMemos.size > MAX_SHARED_DESCRIPTION_MEMOS) {
      descriptionMemos.delete(descriptionMemos.keys().next().value);
    }
    return memo;
  };
  const sharedSearchMemo = (key, touch = true) => {
    let memo = searchMemos.get(key);
    if (memo) {
      if (touch) {
        searchMemos.delete(key);
        searchMemos.set(key, memo);
      }
      return memo;
    }
    memo = createSubstringMemo();
    searchMemos.set(key, memo);
    if (searchMemos.size > MAX_SHARED_SEARCH_MEMOS) {
      searchMemos.delete(searchMemos.keys().next().value);
    }
    return memo;
  };
  const searchContains = (key, index, compute) => {
    // Keep cross-batch search results bounded: 256 memos × two 65,536-bit
    // bitmaps use at most 4 MiB. Later jobs are still cached within the batch.
    if (index >= MAX_SHARED_DESCRIPTION_MEMO_JOBS) return compute();
    const memo = sharedSearchMemo(key, false);
    const known = memoRead(memo, index);
    if (known !== -1) return known === 1;
    const found = compute();
    memoWrite(memo, index, found);
    return found;
  };
  const descriptionContains = (keyword, index, text, sharedFeatures = null) => {
    // Bound bitmap growth as well as memo count: 2,048 memos × two bitmaps ×
    // 65,536 bits stays at 32 MiB. Later jobs are scanned without memoizing.
    if (index >= MAX_SHARED_DESCRIPTION_MEMO_JOBS) return textHasKeyword(text, keyword);
    const memo = descriptionMemo(keyword, false);
    const known = memoRead(memo, index);
    if (known !== -1) return known === 1;
    if (sharedFeatures && keyword.length >= 3 && keyword.length <= text.length) {
      let bloom = descriptionBloomsByFeatures.get(sharedFeatures);
      if (!bloom) {
        bloom = buildDescriptionTrigramBloom(text);
        descriptionBloomsByFeatures.set(sharedFeatures, bloom);
      }
      if (!descriptionTrigramBloomMayContain(bloom, memo.bloomQueryBits)) {
        memoWrite(memo, index, false);
        return false;
      }
    }
    const found = textHasKeyword(text, keyword);
    memoWrite(memo, index, found);
    return found;
  };
  const store = {
    get(job, locale) {
      return jobMatchFeaturesWithBase(job, locale, base(job));
    },
    base,
    geo,
    jobIndex,
    runEntry,
    touchDescriptionMemo(keyword) {
      descriptionMemo(keyword);
    },
    touchSearchMemo(key) {
      sharedSearchMemo(key);
    },
    descriptionContains,
    searchContains,
    pinnedKeys(job) {
      let keys = pinnedKeysByJob.get(job);
      if (!keys) {
        keys = pinnedCompanyIdentityKeys(job);
        pinnedKeysByJob.set(job, keys);
      }
      return keys;
    },
  };
  return store;
}

/**
 * Batch-bounded memo around a {@link createJobFeatureStore}. Compact
 * locale-independent and per-locale title/token features are shared across
 * plan batches; search haystacks and keyword/search bitmaps are released with
 * each batch.
 */
export function createJobFeatureCache(featureStore = createJobFeatureStore()) {
  const byJob = new WeakMap();
  const paddedLocByJob = new WeakMap();
  /** @type {Map<string, {size: number, keywordMemos: Map<string, ReturnType<typeof createSubstringMemo>>, searchMemos: Map<string, ReturnType<typeof createSubstringMemo>>}>} */
  const spaces = new Map();
  const spaceFor = (key) => {
    let space = spaces.get(key);
    if (!space) {
      space = { size: 0, keywordMemos: new Map(), searchMemos: new Map() };
      spaces.set(key, space);
    }
    return space;
  };
  const entry = (job, locale) => {
    let byLocale = byJob.get(job);
    if (!byLocale) {
      byLocale = new Map();
      byJob.set(job, byLocale);
    }
    const key = locale || '';
    let found = byLocale.get(key);
    if (!found) {
      const space = spaceFor(key);
      // The immutable half lives at run level (see `runEntry` in the store);
      // only the batch-scoped memo index and the haystacks are per batch.
      const run = featureStore.runEntry(job, locale);
      found = {
        features: run.features,
        sharedFeatures: run.sharedFeatures,
        index: space.size++,
        jobIndex: run.jobIndex,
        locHaystack: null,
        searchHaystack: null,
      };
      byLocale.set(key, found);
    }
    return found;
  };
  const paddedLoc = (job) => {
    let found = paddedLocByJob.get(job);
    if (found === undefined) {
      found = paddedLocHaystack(featureStore.geo(job).jobLoc);
      paddedLocByJob.set(job, found);
    }
    return found;
  };
  return {
    get(job, locale) {
      return entry(job, locale).features;
    },
    geo(job) {
      return featureStore.geo(job);
    },
    paddedLoc,
    /**
     * Internal to {@link createAlertScorer}: the cache entry of `job` in
     * `locale` — its features, its index in that locale's keyword bitmaps and
     * its lazily normalized location haystack.
     */
    entry,
    /**
     * Internal to {@link createAlertScorer}: `(entry) => textHasKeyword(fullText, keyword)`
     * for `locale`, memoised as described on {@link memoKeywordInFullText}.
     */
    keywordTest(locale, keyword) {
      const space = spaceFor(locale || '');
      let localeMemo = space.keywordMemos.get(keyword);
      if (!localeMemo) {
        localeMemo = createSubstringMemo();
        space.keywordMemos.set(keyword, localeMemo);
      }
      let touched = false;
      // Keep bitmap ownership inside the feature store's capped LRU: alert
      // scorer closures must not retain memo objects after LRU eviction.
      return (entry) => {
        if (!touched) {
          featureStore.touchDescriptionMemo(keyword);
          touched = true;
        }
        return memoKeywordInFullText(entry, localeMemo, featureStore, keyword);
      };
    },
    searchTest(locale, query) {
      const space = spaceFor(locale || '');
      let memo = space.searchMemos.get(query);
      if (!memo) {
        memo = createSubstringMemo();
        space.searchMemos.set(query, memo);
      }
      const compiled = compileSearchQuery(query);
      const sharedKey = `${locale || ''}\u0000${query}`;
      let touched = false;
      return (job, cached) => {
        if (!touched) {
          featureStore.touchSearchMemo(sharedKey);
          touched = true;
        }
        const known = memoRead(memo, cached.index);
        if (known !== -1) return known === 1;
        const hit = featureStore.searchContains(
          sharedKey,
          cached.jobIndex,
          () => matchesSearchQuery(compiled, job, cached.features, locale, cached),
        );
        memoWrite(memo, cached.index, hit);
        return hit;
      };
    },
    /** Internal to {@link createAlertScorer}: {@link pinnedCompanyIdentityKeys}, once per job. */
    pinnedKeys(job) {
      return featureStore.pinnedKeys(job);
    },
  };
}

/**
 * Compile the per-alert half of {@link scoreJobForAlert} once, so the send
 * loop can score a whole candidate window with it (#9314). Returns
 * `(job) => score` with exactly the result of
 * `scoreJobForAlert(job, profile, locale, featureCache)`; the latter is now a
 * one-shot call of this function, so there is one implementation only.
 *
 * What moves out of the per-job path, without changing any answer:
 *   - the profile's location needles are normalized once per alert, the job's
 *     location once per job/locale (cache) — `locTokenHit` normalized both
 *     sides on every call;
 *   - with a cache, each hard-keyword text test is answered at most
 *     once per (locale, keyword, job) for the whole run;
 *   - the hard geo filter runs before the hard keyword filter. Both are
 *     necessary conditions that return 0, the checks are pure, so the order
 *     changes only how cheaply a non-matching job is rejected (a location
 *     string of ~30 chars instead of a ~2.4 KB description).
 *
 * @param {AlertProfile|null|undefined} profile Output of {@link buildAlertProfile}.
 * @param {string} [locale] See {@link scoreJobForAlert}.
 * @param {ReturnType<typeof createJobFeatureCache>|null} [featureCache] See {@link scoreJobForAlert}.
 * @returns {(job: object) => number}
 */
export function createAlertScorer(profile, locale, featureCache = null, options = {}) {
  if (!profile) return () => 0;
  const applicationIntentEnabled = options.applicationIntentRankingEnabled === true;
  const applicationIntentJobKeys = applicationIntentEnabled
    ? profile.applicationIntentJobKeys || new Set()
    : new Set();
  const applicationIntentBoost = (job) => (
    applicationIntentJobKeys.size > 0
      && applicationIntentJobKeys.has(buildApplicationIntentJobKey(job))
      ? ALERT_APPLICATION_INTENT_BOOST
      : 0
  );

  // Job-specific scope: a pinned alert ("notify me about THIS job/company")
  // surfaces ONLY the pinned job(s) / company, bypassing keyword/intent scoring.
  const pinnedJobs = profile.specificJobIds || [];
  const pinnedCompany = profile.specificCompanyKey || '';
  if (pinnedJobs.length > 0 || pinnedCompany) {
    return (job) => {
      if (!job) return 0;
      // `companyKey` identifies the crawler and can cover several employer labels
      // (the Migros crawler also publishes Galaxus jobs). The display name is the
      // employer identity used by the public profile and the writer. Use the
      // shared canonical resolver on that display name only; never let a crawler
      // key, substring, or missing display name broaden a company follow.
      const jobCompanyKeys = featureCache ? featureCache.pinnedKeys(job) : pinnedCompanyIdentityKeys(job);
      const idHit = pinnedJobs.includes(String(job.id || ''))
        || pinnedJobs.includes(String(job.publisherJobId || ''));
      const companyHit = Boolean(pinnedCompany && jobCompanyKeys.includes(pinnedCompany));
      return (idHit || companyHit) ? 10 + applicationIntentBoost(job) : 0;
    };
  }

  const {
    hardKeywords,
    hardCategoryKeys = new Set(),
    hardTaxonomyValues = new Set(),
    softTokens,
    cantons,
    sectors,
    contractTypes,
  } = profile;
  const geoCantons = profile.geoCantons || cantons;
  const hardList = [...hardKeywords];
  // Run-level answers computed by the candidate index (perf-plan P1). They are
  // honoured only when they were built for this very locale, and only for a
  // caller that also passes the row's index; every other query is computed as
  // before. Never passed by the independent legacy verification path.
  const searchAnswers = options.searchAnswers && options.searchAnswers.locale === locale
    && options.searchAnswers.byQuery instanceof Map
    ? options.searchAnswers.byQuery
    : null;
  const compileComputedTest = (query) => {
    if (featureCache) return featureCache.searchTest(locale, query);
    const compiled = compileSearchQuery(query);
    return (job, cached, features) => matchesSearchQuery(compiled, job, features, locale);
  };
  const compileQueryTest = (query) => {
    const answer = searchAnswers ? searchAnswers.get(query) : undefined;
    if (!answer) return compileComputedTest(query);
    // The row-level fallback (a caller without row indexes) is built on first use.
    let computed = null;
    const test = (job, cached, features, rowIndex) => {
      if (rowIndex !== undefined) return (answer[rowIndex >>> 5] & (1 << (rowIndex & 31))) !== 0;
      computed ??= compileComputedTest(query);
      return computed(job, cached, features);
    };
    // Marks a test that needs no job features when the row index is known.
    test.answered = true;
    return test;
  };
  const searchTests = (profile.hardSearchQueries || []).map(compileQueryTest);
  const softSearchTests = hardList.length === 0
    ? (profile.softSearchQueries || []).map(compileQueryTest)
    : [];
  const companyKeys = profile.companyKeys || [profile.company].filter(Boolean);
  const keywordTests = featureCache ? hardList.map((kw) => featureCache.keywordTest(locale, kw)) : null;
  const alertLocationNeedles = paddedLocNeedles(profile.alertLocations);
  const locationNeedles = paddedLocNeedles(profile.locations);
  const needsLocation = alertLocationNeedles.length > 0 || locationNeedles.length > 0;
  const hasGeoScope = profile.alertLocations.length > 0 || cantons.length > 0;
  const hasLegacyIntentProfile = softTokens.size > 0 || Boolean(profile.company);
  // A profile without a single signal scores every job 0 (nothing can add to
  // the score, and the no-keyword/no-intent policy then drops score 0): answer
  // that without touching the job — 588 of 5.157 alerts in run 36097910375.
  const neverMatches = hardList.length === 0 && !hasGeoScope && !hasLegacyIntentProfile
    && softSearchTests.length === 0
    && locationNeedles.length === 0 && sectors.length === 0 && contractTypes.length === 0;

  // Per-row predicates prepared by the candidate index for the soft-legacy
  // branch (perf-plan P4). The score formula below is the same code for both
  // sources of the six facts it needs; only where each fact is read from
  // changes, and only for a caller that passes the row's index.
  const predicates = options.predicates && options.predicates.profile === profile
    && hardList.length === 0 && hasLegacyIntentProfile && !neverMatches
    ? options.predicates
    : null;

  return (job, rowIndex) => {
    if (!job || neverMatches) return 0;
    const fromIndex = predicates !== null && rowIndex !== undefined;
    let geoMatched = false;
    if (fromIndex) {
      if (predicates.geo !== null && !bitTest(predicates.geo, rowIndex)) return 0;
    } else if (hasGeoScope && featureCache) {
      // Decide a hard-geo miss before entry() materializes description/token features.
      const geo = featureCache.geo(job);
      const geoHaystack = alertLocationNeedles.length > 0 ? featureCache.paddedLoc(job) : '';
      geoMatched = includesAny(geoHaystack, alertLocationNeedles)
        || (geo.jobCanton && geoCantons.includes(geo.jobCanton));
      if (!geoMatched) return 0;
    }
    let cached = null;
    let features = null;
    let titleText; let descriptionText; let jobTokens; let jobCategories;
    let jobTaxonomy; let jobLoc; let jobCanton; let jobSector; let jobContract;
    let locHaystack = '';
    if (!fromIndex) {
      cached = featureCache ? featureCache.entry(job, locale) : null;
      features = cached ? cached.features : jobMatchFeatures(job, locale);
      ({
        titleText, descriptionText, jobTokens, jobCategoryKeys: jobCategories,
        jobTaxonomyValues: jobTaxonomy = new Set(),
        jobLoc, jobCanton, jobSector, jobContract,
      } = features);
      if (needsLocation) {
        if (cached) {
          if (cached.locHaystack === null) cached.locHaystack = featureCache.paddedLoc(job);
          locHaystack = cached.locHaystack;
        } else {
          locHaystack = paddedLocHaystack(jobLoc);
        }
      }

      // HARD geo filter: when the user scoped the alert to explicit locations and/or
      // cantons, a job OUTSIDE that geography is dropped — even when keywords or
      // company/sector match. Without this the location was only a +2 ranking nudge,
      // so a "Lugano, Mendrisio, Bellinzona" alert still surfaced Basel/Lausanne jobs
      // whose title matched the keyword. Only the alert's OWN locations/cantons are
      // hard; soft profile-derived locations (geo_city, pref cities) still only rank.
      if (hasGeoScope && !geoMatched) {
        const geoHit = includesAny(locHaystack, alertLocationNeedles)
          || (jobCanton && geoCantons.includes(jobCanton));
        if (!geoHit) return 0;
      }
    }

    let score = 0;

    // 1. HARD keyword filter — preserve the legacy contract: when the user typed
    //    keywords, at least one MUST appear in the job text or exactly equal a
    //    structured category/sector value. Board sector filters are persisted in
    //    this same field, so an exact taxonomy comparison is necessary; never use
    //    a substring match against structured values.
    if (hardList.length > 0) {
      let hit = searchTests.length > 0
        && searchTests.every((test) => test(job, cached, features, rowIndex));
      for (let k = 0; searchTests.length === 0 && k < hardList.length; k++) {
        const found = keywordTests
          ? keywordTests[k](cached)
          : keywordInTextParts(titleText, descriptionText, hardList[k]);
        if (found) { hit = true; break; }
      }
      if (!hit && searchTests.length === 0 && hardCategoryKeys.size > 0) {
        for (const category of hardCategoryKeys) {
          if (jobCategories.has(category)) {
            hit = true;
            break;
          }
        }
      }
      if (!hit && searchTests.length === 0 && hardTaxonomyValues.size > 0) {
        for (const taxonomyValue of hardTaxonomyValues) {
          if (jobTaxonomy.has(taxonomyValue)) {
            hit = true;
            break;
          }
        }
      }
      if (!hit) return 0;
      score += 3;
      // Tokenized overlap bonus: jobs matching MORE keyword tokens rank higher.
      let overlap = 0;
      for (const kw of hardList) if (jobTokens.has(kw)) overlap++;
      score += Math.min(3, overlap);
    }

    // Company affinity (strong signal — same employer).
    // A crawler key may cover unrelated employers. Match display identities,
    // including their declared aliases/legal forms, exactly as company pins do.
    let companyMatch;
    let softOverlap = 0;
    let locationMatch;
    let cantonMatch;
    let sectorMatch;
    let contractMatch;
    if (fromIndex) {
      // Same six facts, read from the index's per-alert predicates.
      companyMatch = predicates.company !== null && bitTest(predicates.company, rowIndex);
      softOverlap = predicates.softOverlap === null ? 0 : predicates.softOverlap[rowIndex];
      locationMatch = predicates.location !== null && bitTest(predicates.location, rowIndex);
      cantonMatch = predicates.canton !== null && bitTest(predicates.canton, rowIndex);
      sectorMatch = predicates.sector !== null && bitTest(predicates.sector, rowIndex);
      contractMatch = predicates.contract !== null && bitTest(predicates.contract, rowIndex);
    } else {
      const jobCompanyKeys = profile.company
        ? (featureCache ? featureCache.pinnedKeys(job) : pinnedCompanyIdentityKeys(job))
        : [];
      companyMatch = Boolean(profile.company && companyKeys.some((key) => jobCompanyKeys.includes(key)));
      // Soft keyword overlap (tokenized, proportional, capped).
      for (const t of softTokens) if (jobTokens.has(t)) softOverlap++;
      locationMatch = includesAny(locHaystack, locationNeedles);
      cantonMatch = cantons.length > 0 && cantons.includes(jobCanton);
      // Sector (match against sector/category AND title — sectors often surface in titles).
      sectorMatch = sectors.some((s) => textHasKeyword(jobSector, s) || textHasKeyword(titleText, s));
      contractMatch = contractTypes.some((c) => jobContract.includes(c));
    }
    if (companyMatch) score += 4;
    if (softOverlap > 0) score += Math.min(5, softOverlap * 2);

    // Location (jobLoc: see jobMatchFeatures).
    if (locationMatch) score += 2;
    if (cantonMatch) score += 1;

    if (sectorMatch) score += 2;

    // Contract type.
    if (contractMatch) score += 1;

    // 2. Filtering policy when there are NO explicit keywords.
    if (hardList.length === 0) {
      // Preserve the pre-existing policy, including geo/contract-only matches.
      // A newly readable short search is a fallback, never a new hard filter.
      const needsFallback = hasLegacyIntentProfile
        ? softOverlap === 0 && !companyMatch && !sectorMatch && !locationMatch
        : score === 0;
      if (needsFallback) {
        // A searched employer/locality need not occur in the role's title.
        // Every query token must match, and the hard scope above still holds.
        if (fromIndex && features === null && softSearchTests.some((test) => test.answered !== true)) {
          // A query the index did not answer (never for a row it selected on
          // this branch, but not assumed): computed from the row's features.
          cached = featureCache ? featureCache.entry(job, locale) : null;
          features = cached ? cached.features : jobMatchFeatures(job, locale);
        }
        if (!softSearchTests.some((test) => test(job, cached, features, rowIndex))) return 0;
        score += 2;
      }
    }

    return Math.max(score, 1) + applicationIntentBoost(job);
  };
}

/**
 * Score one job against a pre-built alert profile.
 * Returns 0 when the job should NOT be surfaced; a positive integer otherwise
 * (higher = more relevant). The send loop sorts by this score, then recency.
 * A caller scoring many jobs against the same alert should compile it once
 * with {@link createAlertScorer} (same answer, per-alert work done once).
 *
 * @param {object} job          Job from data/jobs.json.
 * @param {AlertProfile} profile Output of {@link buildAlertProfile}.
 * @param {string} [locale]     Recipient's alert locale. When passed, only that
 *   locale's `titleByLocale` slot feeds keyword matching instead of every
 *   locale's translation at once — a mistranslation in one locale's title
 *   (e.g. a French MT error inserting an unrelated word) must not cause a
 *   job to wrongly match and get emailed to a subscriber in a DIFFERENT
 *   locale. Omitted keeps the prior locale-agnostic behavior. See #4715.
 * @param {ReturnType<typeof createJobFeatureCache>|null} [featureCache] Memo of
 *   the job-side features, for a caller scoring the same immutable pool against
 *   many alerts. Omitted: computed per call, as before.
 * @returns {number}
 */
export function scoreJobForAlert(job, profile, locale, featureCache = null, options = {}) {
  if (!job || !profile) return 0;
  return createAlertScorer(profile, locale, featureCache, options)(job);
}
