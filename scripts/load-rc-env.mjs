#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { fetchWithRefTimeout } from './lib/fetch-with-ref-timeout.mjs';
import { remoteConfigTemplateUrl } from './lib/remote-config-template-url.mjs';


/**
 * Load secrets from Firebase Remote Config → environment variables
 *
 * This script reads API keys and credentials stored in Firebase Remote Config
 * and exports them as environment variables.
 *
 * ─── CI mode (GitHub Actions) ────────────────────────────────────────────
 *   Writes KEY=VALUE lines to $GITHUB_ENV so every subsequent step sees them.
 *   Run AFTER the "Prepare Firebase credentials" step:
 *
 *     - name: Load secrets from Remote Config
 *       run: node scripts/load-rc-env.mjs
 *
 *   Jobs with least-privilege needs can request only specific mapped env vars:
 *
 *     node scripts/load-rc-env.mjs --only-env=FB_PAGE_ID,FB_PAGE_ACCESS_TOKEN
 *
 *   A Places job can request its server key alone with
 *   --only-env=GOOGLE_PLACES_SERVER_API_KEY.
 *
 * ─── Local mode ──────────────────────────────────────────────────────────
 *   Prints export KEY=VALUE lines to stdout.  Use with eval:
 *
 *     eval "$(GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/load-rc-env.mjs)"
 *
 * ─── Behaviour ───────────────────────────────────────────────────────────
 *   • If a variable is ALREADY set in the environment, the RC value is SKIPPED.
 *     This allows workflow env blocks to override RC values when needed.
 *   • Secret values are NEVER logged.
 *   • If Firebase auth fails, the script exits 0 with a warning (non-blocking)
 *     so workflows that don't have Firebase configured still work.
 */

// Parameters owned by the site/callable surface, not by the article corpus.
// Keep these in the site loader when an adapted twin is reconciled: the corpus
// must not receive newsletter credentials or Eventfrog data/configuration.
const OVERTURE_SERVER_RC_KEY = 'PROSPECTOR_OVERTURE_INDEX_ENABLED';

export const SITE_ONLY_RC_KEYS = new Set([
  'ASTRA_ROAD_EVENTS_SHADOW_ENABLED',
  // Non-secret write-path switch; a missing parameter is treated as OFF by
  // the jobs fast-publish runner until the owner enables the lane.
  'JOBS_FAST_PUBLISH_ENABLED',
  // Fast lane, both OFF while missing: record the offers found already live,
  // and start another run while the queue is not empty.
  'JOBS_FAST_ADOPT_LIVE_ENABLED',
  'JOBS_FAST_RELAUNCH_ENABLED',
  // Fresh cross-language job links; missing or unsupported values stay off.
  'JOB_FRESH_LINKS_PERCENT',
  // Canton-hub rotation links; missing or unsupported values stay off.
  'JOB_ROTATION_LINKS_PERCENT',
  // JobPosting HTML description experiment; missing or unsupported values stay off.
  'JOB_POSTING_DESCRIPTION_HTML_PERCENT',
  // Similar offers right after the description; missing or unsupported values stay off.
  'JOB_SIMILAR_TOP_PERCENT',
  OVERTURE_SERVER_RC_KEY,
  'NEWSLETTER_SECRET',
  'NEWSLETTER_FROM',
  'NEWSLETTER_AC_SCHEME',
  'NEWSLETTER_AC_TTL_DAYS',
  'NEWSLETTER_AC_LEGACY_SUNSET',
  'NEWSLETTER_TOKEN_SCHEME',
  'NEWSLETTER_TOKEN_CONFIRM_TTL_DAYS',
  'NEWSLETTER_TOKEN_LEGACY_SUNSET',
  'EVENTFROG_ENABLED',
  'EVENTFROG_PUBLIC_API_KEY',
  'EVENTFROG_PUBLIC_API_KEY_EXPIRES_AT',
  'EXPIRED_JOB_EDGE_SECTIONS',
  // Stealth browser and crawler policy (owner decision 2026-11-09), read only
  // by site scripts: scripts/lib/stealth-browser.mjs, robots-policy.mjs.
  'CLOAKBROWSER_LICENSE_KEY_ASSISTED',
  'STEALTH_BROWSER_ASSISTED',
  'STEALTH_BROWSER_CRAWLER',
  'STEALTH_BROWSER_PROXY',
  'CRAWLER_RESPECT_ROBOTS',
  // Non-secret switches read by the application-intent reminder.
  'APPLICATION_INTENT_FINISH_EMAIL_ENABLED',
  'ASSISTED_APPLICATION_OFFERWALL_FALLBACK',
  'KILL_ASSISTED_APPLICATION_REWARDED_AD',
  // Switch of the /video/ publisher, a site-only workflow.
  'VIDEO_PAGES_MODE',
]);

// ─── RC Param → Env Var Mapping ──────────────────────────────────────────
// Maps Remote Config parameter names to the environment variable names
// that scripts expect.  One RC param may map to multiple env vars.
//
// Exported (not just module-local) so tests/rc-to-env-secrets-coverage.test.ts
// can check it against functions/src/remoteConfigSecrets.js's dual-read RC
// params — the ones that file's own comments say "scripts/load-rc-env.mjs
// bridges into process.env" — instead of only exercising this map at runtime
// against a live Remote Config template, where a missing key surfaces as
// nothing worse than a silently `undefined` env var (see #5737).
export const SOCIAL_SERVER_RC_KEYS = new Set([
  'THREADS_APP_ID',
  'SERVER_THREADS_APP_SECRET',
  'SERVER_THREADS_ACCESS_TOKEN',
  'YOUTUBE_CLIENT_ID',
  'SERVER_YOUTUBE_CLIENT_SECRET',
  'SERVER_YOUTUBE_REFRESH_TOKEN',
  'SERVER_YOUTUBE_UPLOAD_CHECKPOINT_KEY',
  // Reserve model of the explainer scripts when Codex is out of quota (ai-models.mjs).
  'SERVER_GEMINI_API_KEY',
]);

export const SOCIAL_SCOPED_RC_KEYS = new Set([
  'WORKFLOW_API_KEY',
  'TIKTOK_PUBLIC_COUNTERS_APPROVED',
  ...SOCIAL_SERVER_RC_KEYS,
]);

const PLACES_SERVER_RC_KEY = 'GOOGLE_PLACES_SERVER_API_KEY';

export const RC_TO_ENV = {
  [PLACES_SERVER_RC_KEY]: [PLACES_SERVER_RC_KEY],
  [OVERTURE_SERVER_RC_KEY]: [OVERTURE_SERVER_RC_KEY],
  WORKFLOW_API_KEY: ['WORKFLOW_API_KEY'],
  SOCIAL_AI_LABEL_MODE: ['SOCIAL_AI_LABEL_MODE'],
  SOCIAL_EXPLAINER_SEARCH_MODE: ['SOCIAL_EXPLAINER_SEARCH_MODE'],
  SOCIAL_EXPLAINER_THEME: ['SOCIAL_EXPLAINER_THEME'],
  SOCIAL_LONG_CUT_WEEKDAY: ['SOCIAL_LONG_CUT_WEEKDAY'],
  SOCIAL_TOPIC_FEED_WEIGHT: ['SOCIAL_TOPIC_FEED_WEIGHT'],
  TIKTOK_STUDIO_BROWSER_INSIGHTS_APPROVED: ['TIKTOK_STUDIO_BROWSER_INSIGHTS_APPROVED'],
  TIKTOK_PUBLIC_COUNTERS_APPROVED: ['TIKTOK_PUBLIC_COUNTERS_APPROVED'],
  SOCIAL_VIDEO_FACEBOOK_MODE: ['SOCIAL_VIDEO_FACEBOOK_MODE'],
  SOCIAL_VIDEO_LINKEDIN_MODE: ['SOCIAL_VIDEO_LINKEDIN_MODE'],
  SOCIAL_VIDEO_THREADS_MODE: ['SOCIAL_VIDEO_THREADS_MODE'],
  SOCIAL_VIDEO_YOUTUBE_MODE: ['SOCIAL_VIDEO_YOUTUBE_MODE'],
  SOCIAL_TOKEN_REAUTH_MODE: ['SOCIAL_TOKEN_REAUTH_MODE'],
  THREADS_APP_ID: ['THREADS_APP_ID'],
  SERVER_THREADS_APP_SECRET: ['SERVER_THREADS_APP_SECRET'],
  SERVER_THREADS_ACCESS_TOKEN: ['SERVER_THREADS_ACCESS_TOKEN'],
  YOUTUBE_CLIENT_ID: ['YOUTUBE_CLIENT_ID'],
  SERVER_YOUTUBE_CLIENT_SECRET: ['SERVER_YOUTUBE_CLIENT_SECRET'],
  SERVER_YOUTUBE_REFRESH_TOKEN: ['SERVER_YOUTUBE_REFRESH_TOKEN'],
  SERVER_YOUTUBE_UPLOAD_CHECKPOINT_KEY: ['SERVER_YOUTUBE_UPLOAD_CHECKPOINT_KEY'],

  HOUSE_AD_CREATIVE_VARIANT: ['HOUSE_AD_CREATIVE_VARIANT'],
  // Client-visible keys
  // Non-secret feature flag consumed by the static deploy: absent/false keeps
  // direct-employer SEO fail-closed; the owner can enable the next build by
  // setting the same Firebase Remote Config parameter to "true".
  DIRECT_EMPLOYER_CHANNEL_ENABLED: ['DIRECT_EMPLOYER_CHANNEL_ENABLED'],
  JOBS_FAST_PUBLISH_ENABLED:       ['JOBS_FAST_PUBLISH_ENABLED'],
  JOBS_FAST_ADOPT_LIVE_ENABLED:    ['JOBS_FAST_ADOPT_LIVE_ENABLED'],
  JOBS_FAST_RELAUNCH_ENABLED:      ['JOBS_FAST_RELAUNCH_ENABLED'],
  JOB_FRESH_LINKS_PERCENT:         ['JOB_FRESH_LINKS_PERCENT'],
  JOB_ROTATION_LINKS_PERCENT:      ['JOB_ROTATION_LINKS_PERCENT'],
  JOB_POSTING_DESCRIPTION_HTML_PERCENT: ['JOB_POSTING_DESCRIPTION_HTML_PERCENT'],
  JOB_SIMILAR_TOP_PERCENT:         ['JOB_SIMILAR_TOP_PERCENT'],
  // Build-time, comma-separated section allowlist for expired-job edge
  // soft-landings. Missing/invalid input means off and keeps pages static.
  EXPIRED_JOB_EDGE_SECTIONS: ['EXPIRED_JOB_EDGE_SECTIONS'],
  BING_API_KEY:                   ['BING_API_KEY'],
  PAGESPEED_API_KEY:              ['PAGESPEED_API_KEY'],
  FB_PAGE_ID:                     ['FB_PAGE_ID'],
  PHARMACY_FACEBOOK_PAGE_ID:      ['PHARMACY_FACEBOOK_PAGE_ID'],
  GITHUB_PAT:                     ['GITHUB_PAT', 'GH_MODELS_PAT'],
  // The corpus PAT is NOT mapped here: it lives in the server Remote Config namespace and
  // is exported as CORPUS_GITHUB_PAT by scripts/ci/export-corpus-github-pat.mjs
  // (key and namespace in scripts/lib/corpus-identity.json).
  // Extra GitHub Models PATs from additional free accounts. GitHub Models'
  // free-tier rate limit is per-account, so each extra PAT multiplies the free
  // generation quota; ai-models.mjs rotates across them on daily-limit/429.
  // Optional — absent RC params are simply skipped (no-op until added).
  GH_MODELS_PAT_2:                ['GH_MODELS_PAT_2'],
  GH_MODELS_PAT_3:                ['GH_MODELS_PAT_3'],
  GH_MODELS_PAT_4:                ['GH_MODELS_PAT_4'],
  GH_MODELS_PAT_5:                ['GH_MODELS_PAT_5'],
  GH_MODELS_PAT_6:                ['GH_MODELS_PAT_6'],
  GH_MODELS_PAT_7:                ['GH_MODELS_PAT_7'],
  GH_MODELS_PAT_8:                ['GH_MODELS_PAT_8'],
  GH_MODELS_PAT_9:                ['GH_MODELS_PAT_9'],
  // Public Firebase client configuration. It is loaded for runtime/bootstrap
  // tooling, never written as a source or static HTML literal.
  FIREBASE_API_KEY:               ['FIREBASE_API_KEY', 'VITE_FIREBASE_API_KEY'],
  GOOGLE_MAPS_API_KEY:            ['GOOGLE_MAPS_API_KEY'],
  // Optional German fuel overlay. Keep unset until the owner obtains a key
  // through Tankerkönig's manual registration and confirms redistribution
  // terms; the adapter is fail-closed without it.
  TANKERKOENIG_API_KEY:           ['TANKERKOENIG_API_KEY'],
  // Google Routes is the current API surface. Keep the legacy Distance Matrix
  // key separately available so the mesh can fall back when Routes is disabled
  // in the project; the value itself is never exposed to the client here.
  TOMTOM_API_KEY:             ['TOMTOM_API_KEY'],
  HERE_API_KEY:               ['HERE_API_KEY'],
  MAPBOX_PUBLIC_TOKEN:         ['MAPBOX_PUBLIC_TOKEN'],
  MAPBOX_SECRET_TOKEN:         ['MAPBOX_SECRET_TOKEN'],
  GEOAPIFY_API_KEY:            ['GEOAPIFY_API_KEY'],
  GRAPHHOPPER_API_KEY:         ['GRAPHHOPPER_API_KEY'],
  OPENROUTESERVICE_API_KEY:    ['OPENROUTESERVICE_API_KEY'],
  STADIA_API_KEY:              ['STADIA_API_KEY'],
  ASTRA_ROAD_EVENTS_SHADOW_ENABLED:            ['ASTRA_ROAD_EVENTS_SHADOW_ENABLED'],
  // Missing/empty means the existing GitHub collector remains the legacy
  // producer. The scheduled Function is inert until the coordinator enables it.
  ASTRA_ROAD_EVENTS_FUNCTION_ENABLED:           ['ASTRA_ROAD_EVENTS_FUNCTION_ENABLED'],
  // OpenTransportData exposes three separate ASTRA plans. Keep each token and
  // its dashboard-only token hash distinct so the quota ledger cannot mix
  // plans. The LSA token also feeds the legacy collector variable below.
  OPENTRANSPORTDATA_ASTRA_SITUATION_TOKEN:      ['OPENTRANSPORTDATA_ASTRA_SITUATION_TOKEN'],
  OPENTRANSPORTDATA_ASTRA_SITUATION_TOKEN_HASH: ['OPENTRANSPORTDATA_ASTRA_SITUATION_TOKEN_HASH'],
  OPENTRANSPORTDATA_ASTRA_LSA_TOKEN:            ['OPENTRANSPORTDATA_ASTRA_LSA_TOKEN', 'OPENTRANSPORTDATA_API_KEY'],
  OPENTRANSPORTDATA_ASTRA_LSA_TOKEN_HASH:       ['OPENTRANSPORTDATA_ASTRA_LSA_TOKEN_HASH'],
  OPENTRANSPORTDATA_ASTRA_COUNTERS_TOKEN:      ['OPENTRANSPORTDATA_ASTRA_COUNTERS_TOKEN'],
  OPENTRANSPORTDATA_ASTRA_COUNTERS_TOKEN_HASH: ['OPENTRANSPORTDATA_ASTRA_COUNTERS_TOKEN_HASH'],
  // Legacy single-token RC param: retain it as a fallback only when no
  // plan-specific LSA token is provisioned.
  OPENTRANSPORTDATA_API_KEY:   ['OPENTRANSPORTDATA_API_KEY'],
  OPENTRANSPORTDATA_QUOTA:     ['OPENTRANSPORTDATA_QUOTA'],
  // Conservative, server-side quota ceilings. A missing value falls back to
  // the safe defaults in functions/src/trafficProviderMesh.js.
  TOMTOM_DAILY_BUDGET:         ['TOMTOM_DAILY_BUDGET'],
  TOMTOM_ROUTING_MONTHLY_BUDGET: ['TOMTOM_ROUTING_MONTHLY_BUDGET'],
  TOMTOM_FLOW_MONTHLY_BUDGET:  ['TOMTOM_FLOW_MONTHLY_BUDGET'],
  HERE_DAILY_BUDGET:           ['HERE_DAILY_BUDGET'],
  HERE_MONTHLY_BUDGET:         ['HERE_MONTHLY_BUDGET'],
  GOOGLE_MAPS_MONTHLY_BUDGET:  ['GOOGLE_MAPS_MONTHLY_BUDGET'],
  MAPBOX_MONTHLY_BUDGET:       ['MAPBOX_MONTHLY_BUDGET'],
  GEOAPIFY_DAILY_BUDGET:       ['GEOAPIFY_DAILY_BUDGET'],
  GRAPHHOPPER_DAILY_BUDGET:    ['GRAPHHOPPER_DAILY_BUDGET'],
  OPENROUTESERVICE_DAILY_BUDGET: ['OPENROUTESERVICE_DAILY_BUDGET'],
  STADIA_MONTHLY_CREDITS:      ['STADIA_MONTHLY_CREDITS'],
  STADIA_DAILY_BUDGET:         ['STADIA_DAILY_BUDGET'],
  // HERE Cost Management Usage API (OAuth access key) — reconciles the routing
  // budget counter with real billed usage. Server-only, never client-visible.
  HERE_OAUTH_KEY_ID:          ['HERE_OAUTH_KEY_ID'],
  HERE_OAUTH_KEY_SECRET:      ['HERE_OAUTH_KEY_SECRET'],
  HERE_REALM_ID:              ['HERE_REALM_ID'],
  GA_MEASUREMENT_ID:              ['GA_MEASUREMENT_ID'],
  RECAPTCHA_SITE_KEY:             ['RECAPTCHA_SITE_KEY'],
  TWELVEDATA_API_KEY:             ['TWELVEDATA_API_KEY'],
  GOOGLE_OAUTH_CLIENT_ID:         ['GOOGLE_OAUTH_CLIENT_ID', 'GSC_CLIENT_ID'],
  RESEND_API_KEY:                 ['RESEND_API_KEY'],
  // AES-256-GCM key (base64, 32 bytes) of the assisted-application agent's
  // encrypted evidence (scripts/assisted-application/lib/secure-run.mjs).
  ASSISTED_APPLICATION_RUN_KEY:   ['ASSISTED_APPLICATION_RUN_KEY'],
  // Stable key for the short-lived encrypted event-description artifact. It
  // must not be CODEX_AUTH_JSON: that login is rotated independently of the
  // crawl/rewrite hand-off.
  EVENT_DESCRIPTION_ARTIFACT_KEY:  ['EVENT_DESCRIPTION_ARTIFACT_KEY'],
  // "legacy" switches the assisted application's PDFs back to the standard-font writer (default: typst).
  ASSISTED_APPLICATION_PDF_RENDERER: ['ASSISTED_APPLICATION_PDF_RENDERER'],
  // Off on purpose: the verified sources do not support one PDF as the default (docs/assisted-application/decisioni.md §5); the posting's own instruction wins either way (lib/dossier.mjs).
  // "single" merges letter, CV and documents for qualified and first-job e-mails (default: separate).
  ASSISTED_APPLICATION_DOSSIER_MODE: ['ASSISTED_APPLICATION_DOSSIER_MODE'],
  // "on" writes the adapted lines into the candidate's own DOCX as a third CV choice (default: off).
  ASSISTED_APPLICATION_DOCX_INPLACE: ['ASSISTED_APPLICATION_DOCX_INPLACE'],
  // "off" restores the legacy single-page assisted-application fallback (default: on).
  ASSISTED_APPLICATION_AGENT_NAVIGATION: ['ASSISTED_APPLICATION_AGENT_NAVIGATION'],
  // «Chi contattare in azienda» after a sent application: "off" (default) | "shadow" (search and save, show nothing) | "on".
  APPLICATION_CONTACTS: ['APPLICATION_CONTACTS'],
  // "on": the candidate's own address and ONE portal account per candidate and portal, shared by their orders (default: off).
  ASSISTED_APPLICATION_ALIAS_READY_MINUTES: ['ASSISTED_APPLICATION_ALIAS_READY_MINUTES'],
  ASSISTED_APPLICATION_CANDIDATE_IDENTITY: ['ASSISTED_APPLICATION_CANDIDATE_IDENTITY'],
  // "on" reuses the stored plan of a form the order already planned (default: off).
  ASSISTED_APPLICATION_PLAN_REUSE: ['ASSISTED_APPLICATION_PLAN_REUSE'],
  // Notes on how each portal's controls take a value (field-memory.mjs) and the comparison before the final button
  // (presubmit-compare.mjs): "off" (default) | "shadow" (records, changes nothing) | "on".
  ASSISTED_APPLICATION_FIELD_MEMORY: ['ASSISTED_APPLICATION_FIELD_MEMORY'],
  ASSISTED_APPLICATION_PRESUBMIT_COMPARE: ['ASSISTED_APPLICATION_PRESUBMIT_COMPARE'],
  // "shadow" measures the machine-like phrases of the letters and changes nothing, "on" asks for one rewrite (default: off).
  ASSISTED_APPLICATION_STYLE_LINT: ['ASSISTED_APPLICATION_STYLE_LINT'],
  // Decision model (functions/src/lib/decisionModel.js): OpenAI Decisions key, the global switch ("1" allows
  // any call) and one switch per use, "off" (default) | "shadow" | "on". The reserve reads CF_API_TOKEN / CF_ACCOUNT_ID below.
  DECISION_API_KEY:               ['DECISION_API_KEY'],
  DECISION_API_ENABLED:           ['DECISION_API_ENABLED'],
  DECISION_USE_PORTAL_PAGE:       ['DECISION_USE_PORTAL_PAGE'],
  DECISION_USE_INBOX:             ['DECISION_USE_INBOX'],
  DECISION_USE_CRAWLER:           ['DECISION_USE_CRAWLER'],
  // Crawler use: the tasks asked of the model (comma list of spontaneous, closed, language, category, crossborder;
  // default empty) and the calls per process (default 200). scripts/lib/job-classifier.mjs.
  DECISION_CRAWLER_TASKS:         ['DECISION_CRAWLER_TASKS'],
  DECISION_CRAWLER_MAX_CALLS:     ['DECISION_CRAWLER_MAX_CALLS'],
  NEWSLETTER_SECRET:              ['NEWSLETTER_SECRET'],
  NEWSLETTER_FROM:                ['NEWSLETTER_FROM'],
  // Weekly newsletter perf switches (perf-plan email senders). All optional; absent =
  // code defaults.
  //   NEWSLETTER_CAMPAIGN_CONTENT_FREEZE            on (default) | off — `off` is the
  //     kill switch: the AI content is regenerated by every run, as before
  //     (scripts/lib/newsletter-campaign-content.mjs).
  //   NEWSLETTER_CONTENT_FREEZE_RATE_THRESHOLD_PCT  CHF/EUR move (percent) that
  //     invalidates a frozen text; default 0.5.
  //   NEWSLETTER_RESUME_RECEIPT_SCAN                targeted (default) | full — `full`
  //     restores the scan of every receipt of the campaign on resume
  //     (scripts/lib/newsletter-resume-receipts.mjs).
  //   NEWSLETTER_BATCH_BOOKKEEPING                  on (default) | off — `off` is the
  //     kill switch: claim, receipt and subscriber document are written by per-email
  //     transactions, as before (scripts/lib/newsletter-batch-bookkeeping.mjs).
  //   NEWSLETTER_AUDIENCE_SCAN_MODE                 shadow (default) | full | frozen — how
  //     a resume run builds its audience (scripts/lib/newsletter-audience-freeze.mjs):
  //     `full` = scan the whole collection, as before (kill switch); `shadow` = `full`
  //     decides and the frozen-audience result is compared and reported; `frozen` = the
  //     frozen audience plus the delta decides.
  NEWSLETTER_AUDIENCE_SCAN_MODE: ['NEWSLETTER_AUDIENCE_SCAN_MODE'],
  NEWSLETTER_BATCH_BOOKKEEPING: ['NEWSLETTER_BATCH_BOOKKEEPING'],
  NEWSLETTER_CAMPAIGN_CONTENT_FREEZE: ['NEWSLETTER_CAMPAIGN_CONTENT_FREEZE'],
  NEWSLETTER_CONTENT_FREEZE_RATE_THRESHOLD_PCT: ['NEWSLETTER_CONTENT_FREEZE_RATE_THRESHOLD_PCT'],
  NEWSLETTER_RESUME_RECEIPT_SCAN: ['NEWSLETTER_RESUME_RECEIPT_SCAN'],
  // Pending-article scope of scripts/notify-journalist-article-live.mjs (perf-plan email
  // senders, F3): `all` (default) reads every published article and filters in memory, so it
  // also sees an article without `liveVerifiedAt`; `pending` opts in to the narrowed
  // `liveVerifiedAt == null` query.
  JOURNALIST_PENDING_SCOPE: ['JOURNALIST_PENDING_SCOPE'],
  // `ac` autologin credential policy (#5685). The MINTING half of the switch —
  // the verifier reads the same three parameters through
  // functions/src/remoteConfigSecrets.js's getAutologinPolicyConfig(). All
  // three are optional: absent RC params are skipped, and resolveAutologinPolicy
  // reads "absent" as the pre-#5685 behaviour (never-expiring legacy code), so
  // nothing changes until they are created.
  //   NEWSLETTER_AC_SCHEME        'legacy' (default) | 'v1'
  //   NEWSLETTER_AC_TTL_DAYS      integer, 0/absent = no expiry (v1 codes)
  //   NEWSLETTER_AC_LEGACY_SUNSET ISO date after which a legacy code stops
  //                               minting sessions (it never stops opting out)
  NEWSLETTER_AC_SCHEME:           ['NEWSLETTER_AC_SCHEME'],
  NEWSLETTER_AC_TTL_DAYS:         ['NEWSLETTER_AC_TTL_DAYS'],
  NEWSLETTER_AC_LEGACY_SUNSET:    ['NEWSLETTER_AC_LEGACY_SUNSET'],
  // `token` action-credential policy (#5704). Same split as above — this is the
  // MINTING half, read by the scripts/ senders through
  // functions/src/lib/newsletterUrls.js; the verifier reads the same three
  // parameters via functions/src/remoteConfigSecrets.js's
  // getNewsletterTokenPolicyConfig(). All three optional.
  //   NEWSLETTER_TOKEN_SCHEME           unset = per-scope defaults (legacy for
  //                                     the three long-lived scopes, v1 for
  //                                     confirm) | 'legacy' (full rollback) |
  //                                     'v1' (full rollout)
  //   NEWSLETTER_TOKEN_CONFIRM_TTL_DAYS unset = 7 (what the confirmation email
  //                                     promises in four languages), 0 = off
  //   NEWSLETTER_TOKEN_LEGACY_SUNSET    ISO date after which an unscoped legacy
  //                                     token stops working — for everything
  //                                     EXCEPT unsubscribe, which never expires
  NEWSLETTER_TOKEN_SCHEME:            ['NEWSLETTER_TOKEN_SCHEME'],
  NEWSLETTER_TOKEN_CONFIRM_TTL_DAYS:  ['NEWSLETTER_TOKEN_CONFIRM_TTL_DAYS'],
  NEWSLETTER_TOKEN_LEGACY_SUNSET:     ['NEWSLETTER_TOKEN_LEGACY_SUNSET'],

  // Email cascade providers (newsletter + job alerts)
  MAILJET_API_KEY:                ['MAILJET_API_KEY'],
  MAILJET_SECRET_KEY:             ['MAILJET_SECRET_KEY'],
  MAILGUN_API_KEY:                ['MAILGUN_API_KEY'],
  MAILGUN_DOMAIN:                 ['MAILGUN_DOMAIN'],
  MAILTRAP_API_TOKEN:             ['MAILTRAP_API_TOKEN'],
  MAILEROO_API_KEY:               ['MAILEROO_API_KEY'],
  MAILEROO_TRANSACTIONAL_API_KEY: ['MAILEROO_TRANSACTIONAL_API_KEY'],
  MAILEROO_ASSISTED_ALIAS_API_KEY: ['MAILEROO_ASSISTED_ALIAS_API_KEY'],
  MAILEROO_NEWSLETTER_API_KEY:    ['MAILEROO_NEWSLETTER_API_KEY'],
  MAILEROO_WEBHOOK_SECRET:        ['MAILEROO_WEBHOOK_SECRET'],
  // Restricted Maileroo Email Testing API key. It is used only by the
  // maileroo-email-testing workflow to create ephemeral inboxes, wait for
  // captured messages and run assertions; it must not be reused for sending.
  MAILEROO_EMAIL_TESTING_API_KEY: ['MAILEROO_EMAIL_TESTING_API_KEY'],
  // Separate Account API key (Maileroo dashboard "Applications" section) —
  // distinct from MAILEROO_API_KEY (a per-domain Sending Key), needed for
  // account-level endpoints like /v1/account (see fetchMailerooCycleUsage in
  // functions/src/emailCascade.js). Optional, falls back safely when unset.
  MAILEROO_ACCOUNT_API_KEY:       ['MAILEROO_ACCOUNT_API_KEY'],
  // Cloudflare Email Service (newsletter + job alerts). Dedicated token scoped to
  // Email Sending: Edit + Analytics Read; account id reuses CF_ACCOUNT_ID below.
  CLOUDFLARE_EMAIL_API_TOKEN:     ['CLOUDFLARE_EMAIL_API_TOKEN'],


  // Server-only keys (stored with SERVER_ prefix in RC)
  SERVER_FB_PAGE_ACCESS_TOKEN:    ['FB_PAGE_ACCESS_TOKEN'],
  // Meta's Page.instagram_business_account read requires a user token whose
  // user can perform the needed tasks on the Page; keep it server-only and
  // load it only in the readiness probe that compares the linked account ID.
  SERVER_FB_USER_ACCESS_TOKEN:    ['FB_USER_ACCESS_TOKEN'],
  SERVER_PHARMACY_FACEBOOK_PAGE_ACCESS_TOKEN: ['PHARMACY_FACEBOOK_PAGE_ACCESS_TOKEN'],
  SERVER_GA4_PROPERTY_ID:         ['GA4_PROPERTY_ID'],
  SERVER_GSC_CLIENT_SECRET:       ['GSC_CLIENT_SECRET'],
  SERVER_GSC_REFRESH_TOKEN:       ['GSC_REFRESH_TOKEN'],
  SERVER_ADSENSE_CLIENT_ID:       ['ADSENSE_CLIENT_ID'],
  SERVER_ADSENSE_CLIENT_SECRET:   ['ADSENSE_CLIENT_SECRET'],
  SERVER_ADSENSE_REFRESH_TOKEN:   ['ADSENSE_REFRESH_TOKEN'],
  DEEPL_API_KEY:                  ['DEEPL_API_KEY'],
  DEEPL_API_KEY_2:                ['DEEPL_API_KEY_2'],
  SERVER_PIXABAY_API_KEY:         ['PIXABAY_API_KEY'],

  // Microsoft Clarity (UX analytics)
  CLARITY_API_KEY:                ['CLARITY_API_KEY'],

  // PostHog HogQL API (server-side CLS p75 query in revenue-monitor.mjs)
  SERVER_POSTHOG_PERSONAL_API_KEY: ['POSTHOG_PERSONAL_API_KEY'],
  SERVER_POSTHOG_PROJECT_ID:       ['POSTHOG_PROJECT_ID'],
  SERVER_POSTHOG_HOST:             ['POSTHOG_HOST'],

  // Authorised affiliate-network export consumed by the read-only L8
  // reconciliation runner. The URL may be a signed endpoint; otherwise the
  // bearer token or complete Authorization header is supplied separately.
  AFFILIATE_REVENUE_EXPORT_URL:          ['AFFILIATE_REVENUE_EXPORT_URL'],
  AFFILIATE_REVENUE_EXPORT_TOKEN:        ['AFFILIATE_REVENUE_EXPORT_TOKEN'],
  AFFILIATE_REVENUE_EXPORT_AUTH_HEADER:  ['AFFILIATE_REVENUE_EXPORT_AUTH_HEADER'],
  AFFILIATE_REVENUE_EXPORT_SOURCE:       ['AFFILIATE_REVENUE_EXPORT_SOURCE'],
  AFFILIATE_REVENUE_AMOUNT_FORMAT:       ['AFFILIATE_REVENUE_AMOUNT_FORMAT'],

  // LinkedIn auto-posting (Company Page articles)
  LINKEDIN_POST_CLIENT_ID:        ['LINKEDIN_POST_CLIENT_ID'],
  LINKEDIN_POST_CLIENT_SECRET:    ['LINKEDIN_POST_CLIENT_SECRET'],
  LINKEDIN_POST_REFRESH_TOKEN:    ['LINKEDIN_POST_REFRESH_TOKEN'],
  LINKEDIN_POST_ACCESS_TOKEN:     ['LINKEDIN_POST_ACCESS_TOKEN'],
  LINKEDIN_ORGANIZATION_ID:       ['LINKEDIN_ORGANIZATION_ID'],

  // LinkedIn auto-posting (PERSONAL profile — scripts/post-to-linkedin-member.mjs).
  // Distinct from LINKEDIN_POST_* above: that set authors as
  // `urn:li:organization:<id>` with w_organization_social (Community Management
  // API, access denied — appeal CAS-11756532-G7J8T5), this one authors as
  // `urn:li:person:<id>` with w_member_social ("Share on LinkedIn", already
  // provisioned). Sharing one credential set between the two would make the
  // author identity a runtime branch on a token.
  // ALL FOUR are ABSENT in RC until the owner completes the one-time OAuth
  // consent (scripts/linkedin-member-auth.mjs) — the poster fail-soft-skips
  // until then, so the workflow is green with none of them set.
  // _URN stays pinned to the owner's expected member; the reauth flow requests
  // OpenID and compares /v2/userinfo `sub` against it before persisting a token.
  LINKEDIN_MEMBER_CLIENT_ID:      ['LINKEDIN_MEMBER_CLIENT_ID'],
  LINKEDIN_MEMBER_CLIENT_SECRET:  ['LINKEDIN_MEMBER_CLIENT_SECRET'],
  LINKEDIN_MEMBER_ACCESS_TOKEN:   ['LINKEDIN_MEMBER_ACCESS_TOKEN'],
  LINKEDIN_MEMBER_REFRESH_TOKEN:  ['LINKEDIN_MEMBER_REFRESH_TOKEN'],
  LINKEDIN_MEMBER_URN:            ['LINKEDIN_MEMBER_URN'],

  // LinkedIn Sign-In (OAuth2 for user authentication)
  LINKEDIN_SIGNIN_CLIENT_ID:      ['LINKEDIN_SIGNIN_CLIENT_ID'],
  LINKEDIN_SIGNIN_CLIENT_SECRET:  ['LINKEDIN_SIGNIN_CLIENT_SECRET'],
  LINKEDIN_SIGNIN_ACCESS_TOKEN:   ['LINKEDIN_SIGNIN_ACCESS_TOKEN'],
  LINKEDIN_SIGNIN_REFRESH_TOKEN:  ['LINKEDIN_SIGNIN_REFRESH_TOKEN'],

  // Telegram broadcast channel (Bot API — free). TOKEN + CHANNEL_ID are consumed
  // by scripts/post-to-telegram.mjs; the public channel URL doubles as a client-
  // visible VITE var so the footer / community link renders once configured.
  // All three are ABSENT in RC until the owner creates the bot + channel, so
  // they're simply skipped (no-op) — the poster fail-soft-skips and the site
  // link stays hidden until the URL is set.
  TELEGRAM_BOT_TOKEN:             ['TELEGRAM_BOT_TOKEN'],
  TELEGRAM_CHANNEL_ID:            ['TELEGRAM_CHANNEL_ID'],
  TELEGRAM_CHANNEL_URL:           ['TELEGRAM_CHANNEL_URL', 'VITE_TELEGRAM_CHANNEL_URL'],

  // Reddit auto-posting (jobs + articles to communities)
  REDDIT_DATA_API_APPROVED:       ['REDDIT_DATA_API_APPROVED'],
  REDDIT_CLIENT_ID:               ['REDDIT_CLIENT_ID'],
  REDDIT_USERNAME:                ['REDDIT_USERNAME'],
  REDDIT_USER_AGENT:              ['REDDIT_USER_AGENT'],
  SERVER_REDDIT_CLIENT_SECRET:    ['REDDIT_CLIENT_SECRET'],
  SERVER_REDDIT_PASSWORD:         ['REDDIT_PASSWORD'],
  SERVER_REDDIT_REFRESH_TOKEN:    ['REDDIT_REFRESH_TOKEN'],

  // Instagram auto-posting (carousel — scripts/post-to-instagram.mjs). Business
  // account created 2026-08-24, linked to the existing FB_PAGE_ID Page. Public
  // identifiers only until the owner clears Meta App Review for
  // instagram_content_publish — until then the poster fail-soft-skips.
  // NOTE: these RC params already existed (scripts/set-instagram-tiktok-rc.mjs)
  // but were never mapped here — this file is the ONLY Remote Config → env
  // bridge, so TIKTOK_ACCESS_TOKEN/INSTAGRAM_ACCESS_TOKEN stayed `undefined`
  // for the poster scripts no matter what Remote Config held.
  INSTAGRAM_USERNAME:                  ['INSTAGRAM_USERNAME'],
  INSTAGRAM_BUSINESS_ACCOUNT_ID:       ['INSTAGRAM_BUSINESS_ACCOUNT_ID'],
  SERVER_INSTAGRAM_ACCESS_TOKEN:       ['INSTAGRAM_ACCESS_TOKEN'],
  // Direct Instagram Login credentials and route metadata live only in the
  // firebase-server template. load-instagram-login-env.mjs is the deliberately
  // narrow bridge for publisher/readiness jobs; the general loader must never
  // export these values to Codex/content-generation jobs.
  // Four-arm carousel background test. The poster assigns one stable arm per
  // kind/period; absent or invalid values fall back to the navy control.
  INSTAGRAM_CAROUSEL_BACKGROUND_AB_ENABLED: ['INSTAGRAM_CAROUSEL_BACKGROUND_AB_ENABLED'],
  INSTAGRAM_CAROUSEL_BACKGROUND_AB_ROLLOUT_PERCENT: ['INSTAGRAM_CAROUSEL_BACKGROUND_AB_ROLLOUT_PERCENT'],
  INSTAGRAM_CAROUSEL_BACKGROUND_AB_VARIANTS: ['INSTAGRAM_CAROUSEL_BACKGROUND_AB_VARIANTS'],
  // Insights source selector: browser collection remains held unless the
  // separate Meta browser-Insights permission flag is exactly true. Graph is
  // an explicit API selection and is not enabled by this selector alone.
  SOCIAL_ROBOT_INSIGHTS_SOURCE:        ['SOCIAL_ROBOT_INSIGHTS_SOURCE'],
  // The Meta flag records platform permission for the legacy browser route.
  // Owner flags separately record the owner's explicit choice to use the
  // existing private browser publishers.
  META_INSTAGRAM_BROWSER_PUBLISHING_APPROVED: ['META_INSTAGRAM_BROWSER_PUBLISHING_APPROVED'],
  SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED: ['SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED'],
  SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED: ['SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED'],
  META_INSTAGRAM_BROWSER_INSIGHTS_APPROVED: ['META_INSTAGRAM_BROWSER_INSIGHTS_APPROVED'],
  META_INSTAGRAM_BROWSER_COMMUNITY_APPROVED: ['META_INSTAGRAM_BROWSER_COMMUNITY_APPROVED'],
  // Insights collection and descriptive candidate reporting. The browser
  // collector uses diagnostic (24h) and decision (72h) windows by default;
  // the legacy count/lift evaluator cannot promote until the preregistered
  // statistical decision protocol is implemented.
  INSTAGRAM_INSIGHTS_WINDOWS:           ['INSTAGRAM_INSIGHTS_WINDOWS'],
  INSTAGRAM_INSIGHTS_DECISION_WINDOW_HOURS: ['INSTAGRAM_INSIGHTS_DECISION_WINDOW_HOURS'],
  INSTAGRAM_INSIGHTS_AUTONOMOUS_DECISIONS_ENABLED: ['INSTAGRAM_INSIGHTS_AUTONOMOUS_DECISIONS_ENABLED'],
  INSTAGRAM_INSIGHTS_MIN_OBSERVATIONS:  ['INSTAGRAM_INSIGHTS_MIN_OBSERVATIONS'],
  INSTAGRAM_INSIGHTS_MIN_RELATIVE_LIFT: ['INSTAGRAM_INSIGHTS_MIN_RELATIVE_LIFT'],
  INSTAGRAM_INSIGHTS_MIN_ABSOLUTE_LIFT: ['INSTAGRAM_INSIGHTS_MIN_ABSOLUTE_LIFT'],
  INSTAGRAM_AUTONOMOUS_EXPLORATION_PERCENT: ['INSTAGRAM_AUTONOMOUS_EXPLORATION_PERCENT'],
  INSTAGRAM_AUTONOMOUS_CREATIVE_WINNERS: ['INSTAGRAM_AUTONOMOUS_CREATIVE_WINNERS'],
  INSTAGRAM_CAROUSEL_BACKGROUND_AB_EXPLORATION_PERCENT: ['INSTAGRAM_CAROUSEL_BACKGROUND_AB_EXPLORATION_PERCENT'],
  INSTAGRAM_CAROUSEL_BACKGROUND_AB_WINNERS: ['INSTAGRAM_CAROUSEL_BACKGROUND_AB_WINNERS'],
  // Firebase-owned balanced variant assignment for the shared Codex social
  // copy pack. The JSON contains only experiment metadata, never credentials.
  SOCIAL_COPY_EXPERIMENT_CONFIG: ['SOCIAL_COPY_EXPERIMENT_CONFIG'],

  // TikTok auto-posting (carousel — scripts/post-to-tiktok.mjs). Account
  // created 2026-08-24. _CLIENT_KEY/_CLIENT_SECRET are the PRODUCTION app;
  // the _SANDBOX_ pair is for scripts/tiktok-auth.mjs and pre-audit testing
  // (sandbox posts are always SELF_ONLY, capped to ten linked test accounts —
  // see the auth helper's header). _ACCESS_TOKEN/_REFRESH_TOKEN are ABSENT
  // until the owner runs scripts/tiktok-auth.mjs; the poster fail-soft-skips
  // until then. Access tokens are short-lived (24h) — unlike every other
  // channel here, post-to-tiktok.mjs's getAccessToken() MUST refresh, so
  // _REFRESH_TOKEN + the client pair are mapped even though nothing else in
  // this file needs a client id/secret pair just to make one API call.
  TIKTOK_USERNAME:                     ['TIKTOK_USERNAME'],
  // Native TikTok sound experiment: `off` (safe default) or `trend`; the
  // rollout percentage is interpreted deterministically per queue id by the
  // browser robot, so retries stay in the same control/treatment arm.
  TIKTOK_MUSIC_MODE:                   ['TIKTOK_MUSIC_MODE'],
  TIKTOK_MUSIC_ROLLOUT_PERCENT:        ['TIKTOK_MUSIC_ROLLOUT_PERCENT'],
  // TikTok video creative experiment: `off` keeps the existing slide video;
  // `motion` runs the original two-arm test; `experiment` also assigns a
  // configured share of the treatment pool to the new hook/spotlight formats.
  TIKTOK_VIDEO_CREATIVE_MODE:           ['TIKTOK_VIDEO_CREATIVE_MODE'],
  TIKTOK_VIDEO_CREATIVE_ROLLOUT_PERCENT: ['TIKTOK_VIDEO_CREATIVE_ROLLOUT_PERCENT'],
  TIKTOK_VIDEO_CREATIVE_NEW_FORMAT_ROLLOUT_PERCENT: ['TIKTOK_VIDEO_CREATIVE_NEW_FORMAT_ROLLOUT_PERCENT'],
  TIKTOK_ANSWER_FORMAT_ROLLOUT_PERCENT: ['TIKTOK_ANSWER_FORMAT_ROLLOUT_PERCENT'],
  SERVER_TIKTOK_CLIENT_KEY:            ['TIKTOK_CLIENT_KEY'],
  SERVER_TIKTOK_CLIENT_SECRET:         ['TIKTOK_CLIENT_SECRET'],
  SERVER_TIKTOK_ACCESS_TOKEN:          ['TIKTOK_ACCESS_TOKEN'],
  SERVER_TIKTOK_REFRESH_TOKEN:         ['TIKTOK_REFRESH_TOKEN'],
  SERVER_TIKTOK_SANDBOX_CLIENT_KEY:    ['TIKTOK_SANDBOX_CLIENT_KEY'],
  SERVER_TIKTOK_SANDBOX_CLIENT_SECRET: ['TIKTOK_SANDBOX_CLIENT_SECRET'],

  // Instagram/TikTok content publishing switch. Kept separate from
  // SOCIAL_ROBOT_MODE so enabling posts cannot enable Community actions.
  // Absent or unknown values default to dry. Every value is shorter than six
  // characters, so isTrivialSecret() never masks it in CI logs.
  SOCIAL_ROBOT_PUBLISHING_MODE:       ['SOCIAL_ROBOT_PUBLISHING_MODE'],
  // Legacy switch still controls the robot's non-publishing features.
  SOCIAL_ROBOT_MODE:                   ['SOCIAL_ROBOT_MODE'],
  // Explainer-video pipeline switch (off | dry | live, default off): `live`
  // replaces the slide carousels/Reels on their schedules. See
  // scripts/lib/social-explainer-mode.mjs. Values < 6 chars: never masked.
  SOCIAL_EXPLAINER_MODE:               ['SOCIAL_EXPLAINER_MODE'],
  // Voice engine of the explainer videos (e.g. `fixture`, a provider id). A
  // plain word, listed in PLAIN_WORD_RC_KEYS so it is never masked in logs.
  SOCIAL_EXPLAINER_VOICE_PROVIDER:     ['SOCIAL_EXPLAINER_VOICE_PROVIDER'],
  // Every explainer video also as a story (off | dry | live, default off): the
  // queue entry and the slot record carry `story: true`. Values < 6 chars.
  SOCIAL_STORY_MODE:                   ['SOCIAL_STORY_MODE'],
  SOCIAL_THREADS_WEB_MODE:             ['SOCIAL_THREADS_WEB_MODE'],
  // /video/ section publisher (off | dry | live, default off), read by
  // scripts/publish-video-pages.mjs. A plain word, listed in PLAIN_WORD_RC_KEYS.
  VIDEO_PAGES_MODE:                    ['VIDEO_PAGES_MODE'],

  // CODEX_AUTH_JSON lives in Remote Config but is deliberately NOT mapped,
  // the one exception to "every secret in RC is mapped here" (DECISIONS.md
  // 2026-09-24). The RC copy exists only for functions/src/codexFallback.js
  // and is written by codex-auth-rotate.yml WITHOUT refresh_token. CI jobs get
  // the GitHub secret only as a step-level env/action input, so this script's
  // own step never has it set and would NOT skip it: it would append
  // CODEX_AUTH_JSON to $GITHUB_ENV, exposing the login to every later step of
  // the job (the broker design forbids exactly that: setup-claude-haiku-fallback
  // /action.yml, generate-crawler-group-workflows.mjs), and any step without
  // the step-level secret would read the refresh-token-less copy. The GitHub
  // secret stays the only CI source. Pinned by tests/codex-auth-rotate.test.ts.

  // LLM providers (AI model chain for articles + crawlers)
  GROQ_API_KEY:                   ['GROQ_API_KEY'],
  SERVER_GEMINI_API_KEY:          ['SERVER_GEMINI_API_KEY'],
  OPENROUTER_API_KEY:             ['OPENROUTER_API_KEY'],
  // Read by scripts/check-ai-visibility.mjs, which documents it as the
  // primary citation platform. Unmapped until now, so the key could never
  // reach CI no matter what Remote Config held; with the bridge in place the
  // only step left is provisioning the value in Remote Config itself.
  PERPLEXITY_API_KEY:             ['PERPLEXITY_API_KEY'],
  HF_TOKEN:                       ['HF_TOKEN', 'HUGGINGFACE_TOKEN'],
  CEREBRAS_API_KEY:               ['CEREBRAS_API_KEY'],
  FIREWORKS_API_KEY:              ['FIREWORKS_API_KEY'],
  NVIDIA_API_KEY:                 ['NVIDIA_API_KEY', 'NVIDIA_NIM_API_KEY'],
  HUGGINGFACE_API_KEY:            ['HUGGINGFACE_API_KEY'],
  SAMBANOVA_API_KEY:              ['SAMBANOVA_API_KEY'],
  COHERE_API_KEY:                 ['COHERE_API_KEY'],
  CF_API_TOKEN:                   ['CF_API_TOKEN'],
  CF_ACCOUNT_ID:                  ['CF_ACCOUNT_ID'],
  // Also present in RC and also unmapped until now. Same reasoning as
  // GITHUB_PAT_NANAKO above — a credential nobody can read is not a fallback,
  // it is a credential that looks configured.
  CF_GLOBAL_API_KEY:              ['CF_GLOBAL_API_KEY'],
  // Cloudflare R2 S3 deploy credentials for the CDN (CDN_TARGET=r2). Derived
  // from CF_API_TOKEN by scripts/set-r2-rc.mjs (AccessKeyId = token id, Secret
  // = SHA-256 of token value). Consumed by deploy-it-pages-prep.sh _publish_cdn_r2.
  R2_ACCOUNT_ID:                  ['R2_ACCOUNT_ID'],
  R2_BUCKET:                      ['R2_BUCKET'],
  R2_S3_ENDPOINT:                 ['R2_S3_ENDPOINT'],
  R2_ACCESS_KEY_ID:               ['R2_ACCESS_KEY_ID'],
  R2_SECRET_ACCESS_KEY:           ['R2_SECRET_ACCESS_KEY'],
  MISTRAL_API_KEY:                ['MISTRAL_API_KEY'],
  CHUTES_API_KEY:                 ['CHUTES_API_KEY'],
  ZAI_API_KEY:                    ['ZAI_API_KEY', 'ZHIPU_API_KEY'],

  // Image generation providers
  TOGETHER_API_KEY:               ['TOGETHER_API_KEY'],
  FAL_KEY:                        ['FAL_KEY'],
  POLLINATIONS_API_KEY:            ['POLLINATIONS_API_KEY'],
  PEXELS_API_KEY:                 ['PEXELS_API_KEY'],

  // Events crawler (scripts/crawl-openagenda-events.mjs, crawl-events.yml):
  // OpenAgenda public read key (`oa_pk_…`), created by the owner at
  // openagenda.com/settings/apiKey. Absent → the crawl step is a no-op notice.
  OPENAGENDA_PUBLIC_KEY:          ['OPENAGENDA_PUBLIC_KEY'],

  // Resend webhook (newsletter delivery tracking)
  RESEND_WEBHOOK_SECRET:          ['RESEND_WEBHOOK_SECRET'],

  // Feature flags
  ENABLE_JOB_ALERTS:              ['ENABLE_JOB_ALERTS'],
  JOB_ALERT_DAILY_SKIPS_NEWSLETTER_COOLDOWN: ['JOB_ALERT_DAILY_SKIPS_NEWSLETTER_COOLDOWN'],
  // Site-owned static employer-profile ad test. Absent/control keeps the
  // extra unit off; the owner opts into the EOC treatment with `eoc_mid`.
  EMPLOYER_PROFILE_MID_AD_TEST_VARIANT: ['EMPLOYER_PROFILE_MID_AD_TEST_VARIANT'],
  // Site-owned article-detail near-ATF ad test. Absent/control keeps the
  // extra unit off; the deploy workflow freezes the validated arm for both
  // static SSG and the hydrated SPA bundle.
  ARTICLE_DETAIL_ATF_AD_TEST_VARIANT: ['ARTICLE_DETAIL_ATF_AD_TEST_VARIANT', 'VITE_ARTICLE_DETAIL_ATF_AD_TEST_VARIANT'],
  // Eventfrog Public API, Ticino ephemeral event pages (owner decision D5,
  // 2026-10-05). EVENTFROG_ENABLED is the switch of the whole source — the
  // daily sync (crawl-events.yml), the snapshot download (deploy.yml) and the
  // page emission; absent or anything but `true` keeps it off. The key and its
  // expiry date (YYYY-MM-DD, for the renewal warning) are created by the owner
  // on eventfrog.ch. Site-only on purpose: the corpus must never be able to
  // read Eventfrog data (AGB §17(3)/(6)), so its loader does not map them.
  EVENTFROG_ENABLED:              ['EVENTFROG_ENABLED'],
  EVENTFROG_PUBLIC_API_KEY:       ['EVENTFROG_PUBLIC_API_KEY'],
  EVENTFROG_PUBLIC_API_KEY_EXPIRES_AT: ['EVENTFROG_PUBLIC_API_KEY_EXPIRES_AT'],
  // Exact-job application-intent ranking (#9934); absent/false stays control.
  APPLICATION_INTENT_RANKING_ENABLED: ['APPLICATION_INTENT_RANKING_ENABLED'],
  APPLICATION_INTENT_FINISH_EMAIL_ENABLED: ['APPLICATION_INTENT_FINISH_EMAIL_ENABLED'],
  ASSISTED_APPLICATION_OFFERWALL_FALLBACK: ['ASSISTED_APPLICATION_OFFERWALL_FALLBACK'],
  KILL_ASSISTED_APPLICATION_REWARDED_AD: ['KILL_ASSISTED_APPLICATION_REWARDED_AD'],
  // Job-email ranking (#7922): kill switch, treatment share, treatment name,
  // and the legacy affinity weight (functions/src/lib/jobEmailRanking.js).
  // Absent = code defaults.
  JOB_EMAIL_RANKING_ENABLED:      ['JOB_EMAIL_RANKING_ENABLED'],
  JOB_EMAIL_RANKING_ROLLOUT:      ['JOB_EMAIL_RANKING_ROLLOUT'],
  JOB_EMAIL_RANKING_AFFINITY_WEIGHT: ['JOB_EMAIL_RANKING_AFFINITY_WEIGHT'],
  JOB_EMAIL_RANKING_TREATMENT:    ['JOB_EMAIL_RANKING_TREATMENT'],
  // Which ranking impressions the job-alert sender writes: auto | full | manifest
  // (functions/src/lib/jobEmailRankingStore.js resolveImpressionsMode). Absent = `auto`.
  JOB_EMAIL_RANKING_IMPRESSIONS_MODE: ['JOB_EMAIL_RANKING_IMPRESSIONS_MODE'],
  // Job-alert candidate index (perf-plan PR 2, scripts/lib/job-alert-candidate-index.mjs).
  // MODE = off | shadow | on (default `on`; `off` is the kill switch, `shadow`
  // lets the legacy path decide while the index is compared on a sample).
  // SHADOW_SAMPLE = fraction of alerts re-planned with the legacy path to verify
  // the index (default 0.005 live, 0.10 in --dry-run). Absent = code defaults.
  // Plan batch size of the job-alert sender (1-256, default 8): lets a dry-run
  // try a larger group once the candidate index shrinks the per-alert match sets.
  JOB_ALERT_PLAN_BATCH_SIZE: ['JOB_ALERT_PLAN_BATCH_SIZE'],
  // Live-link of the job-alert sender (perf-plan PR 5): `auto` (default) uses the
  // build's manifest of published job pages when it is fresh and covers the open
  // listings, `off` keeps only the per-page HTTP check. MAX_AGE_HOURS defaults to 36.
  JOB_ALERT_LIVE_LINK_MANIFEST: ['JOB_ALERT_LIVE_LINK_MANIFEST'],
  JOB_ALERT_LIVE_LINK_MANIFEST_MAX_AGE_HOURS: ['JOB_ALERT_LIVE_LINK_MANIFEST_MAX_AGE_HOURS'],
  // CompanyAlert sender (perf-plan email senders, point 1). The run starts after the
  // deploy that publishes the pages. LIVE_LINK_FILTER: `on` (default) defers jobs whose
  // page is not published yet (manifest, HTTP fallback on cron/manual); `off` is the kill
  // switch back to no filter. IMMEDIATE_WINDOW_HOURS: novelty window counted from
  // `firstSeenAt` (default 48, clamped to 1..168; the code default applies when absent).
  COMPANY_ALERT_LIVE_LINK_FILTER: ['COMPANY_ALERT_LIVE_LINK_FILTER'],
  COMPANY_ALERT_IMMEDIATE_WINDOW_HOURS: ['COMPANY_ALERT_IMMEDIATE_WINDOW_HOURS'],
  // Batch bookkeeping of the job-alert sender (perf-plan PR 4b): `on` (default)
  // writes the delivery intent and finalize as WriteBatch with a lastUpdateTime
  // precondition, `off` restores the per-email transactions (kill switch).
  JOB_ALERT_BATCH_BOOKKEEPING: ['JOB_ALERT_BATCH_BOOKKEEPING'],
  JOB_ALERT_CANDIDATE_INDEX_MODE: ['JOB_ALERT_CANDIDATE_INDEX_MODE'],
  JOB_ALERT_CANDIDATE_INDEX_SHADOW_SAMPLE: ['JOB_ALERT_CANDIDATE_INDEX_SHADOW_SAMPLE'],
  // Planning fast path of the job-alert sender (scripts/lib/job-alert-planning-fastpath.mjs,
  // perf-plan P1-P5): `on` (default) hands the index's search answers and per-row
  // predicates to the scorer and ranks on typed arrays, with identical output;
  // `off` is the kill switch back to the previous scorer (the index stays on).
  JOB_ALERT_PLANNING_FASTPATH: ['JOB_ALERT_PLANNING_FASTPATH'],
  // Search vocabulary of the candidate index (perf-plan W2): `on` (default)
  // builds the four locales in parallel worker threads on a large inventory,
  // `off` builds them on the main thread (single pass, W1).
  JOB_ALERT_VOCABULARY_WORKERS: ['JOB_ALERT_VOCABULARY_WORKERS'],
  // Daily job-alert subject experiment: all controls are required by the
  // sender, so an incomplete RC edit cannot activate traffic accidentally.
  JOB_ALERT_SUBJECT_AB_ENABLED:   ['JOB_ALERT_SUBJECT_AB_ENABLED'],
  JOB_ALERT_SUBJECT_AB_ROLLOUT:   ['JOB_ALERT_SUBJECT_AB_ROLLOUT'],
  JOB_ALERT_SUBJECT_AB_VARIANTS:  ['JOB_ALERT_SUBJECT_AB_VARIANTS'],
  // Per-user send-time personalization kill switch (issue #3798). Unset in RC
  // by default — send-schedule.mjs treats absent as 'on'. Set to 'off' in RC
  // to roll back to immediate sends without touching code or workflows (env
  // set in a workflow block still wins, per the override rule above).
  PER_USER_SEND_TIME:             ['PER_USER_SEND_TIME'],
  // Near-duplicate embedding cosine override for create-article.mjs (see
  // scripts/lib/scoring/constants.mjs EMBEDDING_NEAR_DUP_COSINE). Unset in RC
  // by default — code falls back to the built-in 0.86 baseline. Lets a single
  // test window relax the threshold without a code change or redeploy.
  NEAR_DUP_COSINE:                ['NEAR_DUP_COSINE'],
  // Historical gate of the article CLI lane. Since 2026-09-24 it has NO
  // effect: the owner disabled the Haiku lane in code ("only Codex"),
  // isClaudeCliFallbackEnabled() in ai-models.mjs is hard-wired to false, and
  // the Codex lane has its own switch (ENABLE_CODEX_ARTICLE_FALLBACK below).
  // Still mapped so an existing RC value keeps loading without a warning.
  ENABLE_HAIKU_ARTICLE_FALLBACK:  ['ENABLE_HAIKU_ARTICLE_FALLBACK'],
  // The Codex Luna Max article lane's own switch (setup-claude-haiku-fallback
  // action + isCodexCliPrimaryEnabled in ai-models.mjs). Unset = ON; only an
  // explicit 0/false/no/off turns the lane off. Since 2026-09-24 it replaces
  // ENABLE_HAIKU_ARTICLE_FALLBACK as the Codex gate, so turning Haiku off can
  // no longer turn Codex off.
  ENABLE_CODEX_ARTICLE_FALLBACK:  ['ENABLE_CODEX_ARTICLE_FALLBACK'],

  // JSON array of {provider, name, apiKey} — decrypted OmniRoute provider
  // connections synced from a local ~/.omniroute/storage.sqlite via
  // scripts/sync-omniroute-providers-rc.mjs. Consumed by
  // scripts/ci/omniroute-poc-register.mjs to register the full provider set
  // into a fresh CI OmniRoute instance instead of the small hardcoded list.
  OMNIROUTE_PROVIDERS_JSON:       ['OMNIROUTE_PROVIDERS_JSON'],

  // Overrides the free-only provider allowlist in
  // scripts/lib/omniroute-free-providers.mjs: a CSV replaces the built-in list
  // outright, an explicit empty string disables filtering altogether. Must be
  // mapped HERE or the override is inert in CI — load-rc-env.mjs is the only
  // Remote Config → env bridge on a runner, and the registrar reads it via
  // process.env, so an unmapped param stays undefined no matter what Remote
  // Config says. Unset in RC by default (the built-in free list applies).
  OMNIROUTE_PROVIDER_ALLOWLIST:   ['OMNIROUTE_PROVIDER_ALLOWLIST'],

  // Global kill-switch for .github/actions/setup-omniroute (default ON —
  // set this RC flag to '0' to disable OmniRoute registration across every
  // workflow that includes the composite action, without editing each one).
  // Unset in RC by default (the action treats unset the same as any value
  // other than '0': proceed).
  ENABLE_OMNIROUTE_FALLBACK:      ['ENABLE_OMNIROUTE_FALLBACK'],

  // Stealth browser (owner decision 2026-11-09, scripts/lib/stealth-browser.mjs):
  // ONE CloakBrowser license key shared by crawler and assisted runner (one
  // concurrent session; the assisted application has the seat first, see
  // scripts/lib/cloakbrowser-seat.mjs), the per-use switches ('1' = on; unset
  // or '0' = the usual Chromium), and an optional upstream proxy for the
  // stealth browser only (may carry credentials, so it stays masked).
  CLOAKBROWSER_LICENSE_KEY_ASSISTED: ['CLOAKBROWSER_LICENSE_KEY_ASSISTED'],
  STEALTH_BROWSER_ASSISTED:       ['STEALTH_BROWSER_ASSISTED'],
  STEALTH_BROWSER_CRAWLER:        ['STEALTH_BROWSER_CRAWLER'],
  STEALTH_BROWSER_PROXY:          ['STEALTH_BROWSER_PROXY'],
  // '0' = crawlers read no robots.txt (scripts/lib/robots-policy.mjs#robotsEnforced);
  // unset or '1' = respected, the safe default.
  CRAWLER_RESPECT_ROBOTS:         ['CRAWLER_RESPECT_ROBOTS'],
};

/**
 * RC keys whose EMPTY value is a real signal, not a missing setting.
 *
 * The load loop skips falsy values, which is right for the ~90 keys where an
 * empty string means "never configured". These are the exceptions: their
 * consumer distinguishes unset (fall back to a built-in default) from
 * explicitly-empty (turn the behaviour off), so collapsing the two would make
 * the "off" position of the switch unreachable from Remote Config.
 */
export const ALLOW_EMPTY_RC_KEYS = new Set([
  // '' disables free-only provider filtering — see
  // scripts/lib/omniroute-free-providers.mjs (resolveOmniRouteAllowlist).
  'OMNIROUTE_PROVIDER_ALLOWLIST',
]);

/**
 * Whether an RC value should be written to the environment.
 *
 * Exported and used by the load loop (rather than inlined there) so the rule
 * can be tested by EXECUTION, like isTrivialSecret already is — a test that
 * greps this file for a variable name keeps passing when the logic inverts.
 * Two review rounds were lost to this rule being subtly wrong, so it earns a
 * real test.
 *
 * @param {string|null} value  as returned by getRcValue(): null when the key is
 *   absent from the template, '' when present but empty.
 * @param {string} rcKey
 */
export function shouldExportRcValue(value, rcKey) {
  if (value) return true;
  return value === '' && ALLOW_EMPTY_RC_KEYS.has(rcKey);
}

/**
 * Claim an environment target once per load pass. Multiple RC parameters can
 * intentionally point to the same legacy variable; the first mapping wins so
 * a more specific value cannot be overwritten by a later fallback mapping.
 */
export function claimEnvKey(queuedEnvKeys, envKey) {
  if (queuedEnvKeys.has(envKey)) return false;
  queuedEnvKeys.add(envKey);
  return true;
}

// ─── Helpers ─────────────────────────────────────────────────────────────

function getRcValue(template, key) {
  return template?.parameters?.[key]?.defaultValue?.value ?? null;
}

/**
 * Whether an RC value is too trivial to be worth masking in CI logs.
 *
 * GitHub Actions redacts EVERY literal occurrence of a masked value, so masking
 * a short/common value poisons unrelated output: a secret of `1` turns ANSI
 * codes (`36;1m`), counts, and `bash -e {0}` into `***`. Values shorter than 6
 * chars (booleans, short ints, short codes) are not sensitive — every real
 * secret (API key, PAT, SA JSON) is longer — so we skip masking them.
 */
export function isTrivialSecret(value) {
  return typeof value !== 'string' || value.length < 6;
}

/**
 * RC keys whose value is, by contract, a plain word and never a secret: the
 * switches of the assisted application (the words each one accepts are in
 * scripts/assisted-application/rc-switches.mjs, the tool that sets them).
 *
 * Their value is never masked, whatever its length: "legacy" and "single" are
 * six characters long, so the length rule of isTrivialSecret would register
 * them, and from then on every "legacy" or "single" in the job's logs reads
 * `***` and GitHub withholds any job output that contains the word.
 *
 * Only for a key whose every possible value may be read in a log: a key that
 * can ever hold a credential stays out of this set.
 */
export const PLAIN_WORD_RC_KEYS = new Set([
  'SOCIAL_AI_LABEL_MODE',
  'SOCIAL_EXPLAINER_SEARCH_MODE',
  'SOCIAL_EXPLAINER_THEME',
  'SOCIAL_LONG_CUT_WEEKDAY',
  'SOCIAL_THREADS_WEB_MODE',
  'SOCIAL_TOPIC_FEED_WEIGHT',
  'TIKTOK_STUDIO_BROWSER_INSIGHTS_APPROVED',
  'SOCIAL_VIDEO_FACEBOOK_MODE',
  'SOCIAL_VIDEO_LINKEDIN_MODE',
  'SOCIAL_VIDEO_THREADS_MODE',
  'SOCIAL_VIDEO_YOUTUBE_MODE',
  'SOCIAL_TOKEN_REAUTH_MODE',
  'ASSISTED_APPLICATION_PDF_RENDERER',
  'ASSISTED_APPLICATION_DOSSIER_MODE',
  'ASSISTED_APPLICATION_DOCX_INPLACE',
  'ASSISTED_APPLICATION_AGENT_NAVIGATION',
  'APPLICATION_CONTACTS',
  'ASSISTED_APPLICATION_PLAN_REUSE',
  'ASSISTED_APPLICATION_FIELD_MEMORY',
  'ASSISTED_APPLICATION_PRESUBMIT_COMPARE',
  'ASSISTED_APPLICATION_STYLE_LINT',
  // "shadow" is six characters: masked, every such word in the job's logs would read `***`.
  'DECISION_USE_PORTAL_PAGE',
  'DECISION_USE_INBOX',
  'DECISION_USE_CRAWLER',
  // A word list («closed,language»): masked, each of those words would read `***` in every log.
  'DECISION_CRAWLER_TASKS',
  'TIKTOK_VIDEO_CREATIVE_MODE',
  'SOCIAL_EXPLAINER_VOICE_PROVIDER',
  'VIDEO_PAGES_MODE',
  // Rollout words of the job-alert perf switches (`shadow`, `manifest`): masking
  // them would turn every such word in the run's log into `***`.
  'JOB_ALERT_CANDIDATE_INDEX_MODE',
  'JOB_ALERT_DAILY_SKIPS_NEWSLETTER_COOLDOWN',
  'JOB_EMAIL_RANKING_IMPRESSIONS_MODE',
]);

/**
 * Whether an RC value is registered as a log mask in CI: never for a key of
 * PLAIN_WORD_RC_KEYS, by length (isTrivialSecret) for every other key.
 *
 * @param {string|null} value
 * @param {string} rcKey
 */
export function shouldMaskRcValue(value, rcKey) {
  return !PLAIN_WORD_RC_KEYS.has(rcKey) && !isTrivialSecret(value);
}

/**
 * Whether an HTTP status from the Remote Config REST fetch is worth retrying.
 *
 * 429 and 5xx are transient — the exact failure mode behind issues #45, #54
 * and #171 ("Agent loop down: GITHUB_PAT failed to load"), all three of which
 * turned out NOT to be a real credential problem but a single unretried 429
 * or 503 from this endpoint. Google also returns quota exhaustion as a 403;
 * only the documented quota reasons are retryable, while a bad JWT or wrong
 * project remains terminal.
 */
const QUOTA_RC_FETCH_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'dailyLimitExceeded',
  'dailyLimitExceededUnreg',
  'quotaExceeded',
  'RESOURCE_EXHAUSTED',
]);

export function isRetryableRcFetchStatus(status, reason = null) {
  return status === 429 || status >= 500 || (status === 403 && QUOTA_RC_FETCH_REASONS.has(reason));
}

/** Extract the Google API quota reason from a non-2xx response body. */
export function extractGoogleErrorReason(bodyText) {
  try {
    const body = JSON.parse(bodyText);
    return body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? null;
  } catch {
    return null;
  }
}

/** Exponential backoff in ms for retry attempt N (1-based), same shape as
 * the transient-retry loop in refresh-events-dataset.mjs. */
export function rcFetchBackoffMs(attempt) {
  return 1000 * 2 ** (attempt - 1);
}

// 4 attempts (1+2+4s of backoff, ~7s total) was enough for the transient
// blips behind #45/#54/#171, but issue #263 measured a `firebaseremoteconfig
// .googleapis.com` "Read requests per minute" quota rejection — the admin
// SDK call and every REST retry landed 429 inside the same ~7s burst,
// because a quota bucket that resets once a minute cannot recover within a
// window shorter than a minute. 7 attempts (backoff 1+2+4+8+16+32s ≈ 63s
// total) guarantees at least one attempt lands in the following quota
// window instead of exhausting the retry budget entirely inside the one
// that is already spent.
export const RC_FETCH_ATTEMPTS = 7;

// Wall-clock cap per attempt (follow-up #199 to #173/#198): this fetch had
// only a status-based retry, no timeout at all — a slow-but-never-erroring
// Remote Config endpoint (no 429/5xx, just no response) hung the awaited
// `fetch()` forever, so RC_FETCH_ATTEMPTS never got a chance to kick in. Same
// value and reasoning as TOKEN_EXCHANGE_TIMEOUT_MS in
// lib/google-service-account-token.mjs, the sibling call one hop upstream.
export const RC_FETCH_TIMEOUT_MS = 30_000;

function isRetryableRcFetchError(error) {
  return error?.name === 'TypeError'
    || error?.name === 'AbortError'
    || error?.name === 'TimeoutError';
}

function normalizeRcFetchError(error) {
  return error?.name === 'AbortError' || error?.name === 'TimeoutError'
    ? new Error(`Remote Config REST fetch timed out after ${RC_FETCH_TIMEOUT_MS}ms`)
    : error;
}

/**
 * Read the Remote Config template with one bounded retry budget for both
 * response statuses and transport failures. Keeping the response-body read in
 * the same attempt is important: a connection can fail after headers arrive,
 * and a timeout must cover json()/text() as well as fetch().
 *
 * @param {{projectId: string, accessToken: string, fetchImpl?: typeof fetch,
 *   sleepImpl?: (ms: number) => Promise<void>}} options
 */
export async function fetchRemoteConfigTemplate({
  projectId,
  accessToken,
  namespace = 'firebase',
  fetchImpl = globalThis.fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let lastErr;
  for (let attempt = 1; attempt <= RC_FETCH_ATTEMPTS; attempt++) {
    try {
      const rcRes = await fetchWithRefTimeout(
        remoteConfigTemplateUrl(projectId, namespace),
        {
          headers: { Authorization: `Bearer ${accessToken}`, 'Accept-Encoding': 'gzip' },
        },
        RC_FETCH_TIMEOUT_MS,
        fetchImpl,
      );
      if (rcRes.ok) return await rcRes.json();

      const bodyText = await rcRes.text();
      const reason = extractGoogleErrorReason(bodyText);
      lastErr = new Error(`Remote Config REST fetch failed: ${rcRes.status}${reason ? ` (${reason})` : ''}`);
      if (!isRetryableRcFetchStatus(rcRes.status, reason)) throw lastErr;
    } catch (err) {
      if (!isRetryableRcFetchError(err)) throw err;
      lastErr = normalizeRcFetchError(err);
    }
    if (attempt < RC_FETCH_ATTEMPTS) {
      await sleepImpl(rcFetchBackoffMs(attempt));
    }
  }
  throw lastErr;
}

/**
 * Fetch the Remote Config template WITHOUT firebase-admin, using the REST API
 * and a service-account-signed JWT (same technique as scripts/lib/indexing-api.mjs,
 * which is likewise dependency-free by design).
 *
 * Why this exists (issue #4837): `await import('firebase-admin/app')` needs an
 * installed node_modules. The fast-publish path deliberately runs with NO
 * `npm ci` — a full dependency install is precisely the cost that workflow
 * exists to avoid — so on that path the admin import throws and, before this
 * fallback, the script gave up and silently loaded no secrets at all. The
 * visible symptom would have been R2 credentials never reaching
 * upload-cdn-file.sh, which then skips (by design, exit 0), leaving every
 * fast-published article with an og:image that 404s for social crawlers until
 * the next full deploy.
 *
 * Returns a template shaped like the admin SDK's ({ parameters }), so
 * getRcValue() works unchanged. Returns null on any failure — callers fall
 * back to plain env vars, exactly as before.
 */
async function fetchTemplateViaRest(namespace = 'firebase') {
  const { readFileSync } = await import('node:fs');
  const { getServiceAccountAccessToken } = await import('./lib/google-service-account-token.mjs');

  const creds = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
  if (!creds.project_id) throw new Error('service account JSON missing project_id');

  const accessToken = await getServiceAccountAccessToken(
    creds,
    'https://www.googleapis.com/auth/firebase.remoteconfig',
  );
  return fetchRemoteConfigTemplate({ projectId: creds.project_id, accessToken, namespace });
}

// ─── Main ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  if (!argv.length) return { onlyEnvKeys: null, emitAstraRemoteConfigReady: false };
  if (argv.length === 1 && argv[0] === '--for-astra-road-events') {
    return { onlyEnvKeys: null, emitAstraRemoteConfigReady: true };
  }
  if (argv.length !== 1 || !argv[0].startsWith('--only-env=')) {
    throw new Error('usage: load-rc-env.mjs [--only-env=ENV_KEY,ENV_KEY | --for-astra-road-events]');
  }
  const raw = argv[0].slice('--only-env='.length);
  const names = raw.split(',').map((name) => name.trim()).filter(Boolean);
  if (names.includes(PLACES_SERVER_RC_KEY) && raw !== PLACES_SERVER_RC_KEY) {
    throw new Error('Places Remote Config scope must be requested alone.');
  }
  if (names.includes(OVERTURE_SERVER_RC_KEY) && raw !== OVERTURE_SERVER_RC_KEY) {
    throw new Error('Overture Remote Config scope must be requested alone.');
  }
  const mappedEnvKeys = new Set(Object.values(RC_TO_ENV).flat());
  if (!names.length || names.some((name) => !/^[A-Z][A-Z0-9_]*$/u.test(name) || !mappedEnvKeys.has(name))) {
    throw new Error('`--only-env` must list known uppercase environment keys');
  }
  return { onlyEnvKeys: new Set(names), emitAstraRemoteConfigReady: false };
}

async function fetchScopedServerTemplate() {
  const accessToken = process.env.REMOTE_CONFIG_ACCESS_TOKEN;
  const projectId = process.env.REMOTE_CONFIG_PROJECT_ID;
  if (accessToken && !projectId) throw new Error('Missing Remote Config project ID.');
  return accessToken
    ? fetchRemoteConfigTemplate({ projectId, accessToken, namespace: 'firebase-server' })
    : fetchTemplateViaRest('firebase-server');
}

async function loadPlacesServerKey() {
  const envFile = process.env.GITHUB_ENV;
  if (process.env.GITHUB_ACTIONS !== 'true' || !envFile) {
    console.warn('Places Remote Config scope requires GitHub Actions and GITHUB_ENV.');
    return;
  }
  if (process.env[PLACES_SERVER_RC_KEY]) return;

  try {
    const template = await fetchScopedServerTemplate();
    const group = Object.values(template?.parameterGroups ?? {}).find(
      (entry) => Object.hasOwn(entry?.parameters ?? {}, PLACES_SERVER_RC_KEY),
    );
    const value = getRcValue(template, PLACES_SERVER_RC_KEY) ?? getRcValue(group, PLACES_SERVER_RC_KEY);
    if (isTrivialSecret(value) || /[\p{Cc}\p{White_Space}]/u.test(value)) {
      console.warn('Places key is missing or invalid in server Remote Config.');
      return;
    }
    process.stdout.write(`::add-mask::${value.replaceAll('%', '%25')}\n`);
    const { appendFileSync } = await import('node:fs');
    appendFileSync(envFile, `${PLACES_SERVER_RC_KEY}=${value}\n`);
  } catch {
    console.warn('Places key could not be loaded from server Remote Config.');
  }
}

async function loadOvertureServerFlag() {
  const envFile = process.env.GITHUB_ENV;
  if (process.env.GITHUB_ACTIONS !== 'true' || !envFile) return;

  let enabled = false;
  try {
    const template = await fetchScopedServerTemplate();
    const group = Object.values(template?.parameterGroups ?? {}).find(
      (entry) => Object.hasOwn(entry?.parameters ?? {}, OVERTURE_SERVER_RC_KEY),
    );
    enabled = (getRcValue(template, OVERTURE_SERVER_RC_KEY) ?? getRcValue(group, OVERTURE_SERVER_RC_KEY)) === 'true';
  } catch {
    console.warn('Overture flag could not be loaded from server Remote Config.');
  }
  const { appendFileSync } = await import('node:fs');
  appendFileSync(envFile, `${OVERTURE_SERVER_RC_KEY}=${enabled}\n`);
}

async function appendAstraRemoteConfigReady(value) {
  const envFile = process.env.GITHUB_ENV;
  if (!envFile) return;
  const { appendFileSync } = await import('node:fs');
  appendFileSync(envFile, `ASTRA_REMOTE_CONFIG_READY=${value}\n`);
}

async function main({ onlyEnvKeys = null, emitAstraRemoteConfigReady = false } = {}) {
  if (onlyEnvKeys?.has(OVERTURE_SERVER_RC_KEY)) return loadOvertureServerFlag();
  if (onlyEnvKeys?.has(PLACES_SERVER_RC_KEY)) return loadPlacesServerKey();
  const isCI = !!process.env.GITHUB_ENV;
  const federatedAccessToken = process.env.REMOTE_CONFIG_ACCESS_TOKEN;
  const federatedProjectId = process.env.REMOTE_CONFIG_PROJECT_ID;

  if (!federatedAccessToken && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    console.warn('⚠️  GOOGLE_APPLICATION_CREDENTIALS not set — skipping RC secret loading.');
    console.warn('   Secrets must come from environment variables or GH Secrets.');
    if (emitAstraRemoteConfigReady) await appendAstraRemoteConfigReady('false');
    else process.exit(0);
    return;
  }

  // 2. Init Firebase Admin (absent on no-install fast paths — see step 3)
  let admin = null;
  if (!federatedAccessToken) {
    try {
      const { applicationDefault, getApps, initializeApp } = await import('firebase-admin/app');
      const { getRemoteConfig } = await import('firebase-admin/remote-config');
      if (!getApps().length) {
        initializeApp({ credential: applicationDefault() });
      }
      admin = { remoteConfig: getRemoteConfig };
    } catch (err) {
      console.warn(`ℹ️  Firebase Admin unavailable (${err.message}) — using the dependency-free REST path.`);
      admin = null;
    }
  }

  // 3. Fetch the Remote Config template: admin SDK when installed, REST
  //    otherwise. The REST path keeps this script working on workflows that
  //    deliberately skip `npm ci` (issue #4837) instead of silently loading
  //    zero secrets there.
  let template;
  try {
    if (federatedAccessToken) {
      if (!federatedProjectId) throw new Error('REMOTE_CONFIG_PROJECT_ID is missing');
      template = await fetchRemoteConfigTemplate({ projectId: federatedProjectId, accessToken: federatedAccessToken });
    } else {
      template = admin ? await admin.remoteConfig().getTemplate() : await fetchTemplateViaRest();
    }
  } catch (err) {
    console.warn(`⚠️  Failed to fetch Remote Config via ${admin ? 'admin SDK' : 'REST'}: ${err.message}`);
    if (admin) {
      // Admin was installed but failed (expired ADC, transient 5xx). REST uses a
      // freshly-signed JWT and a different code path, so it is worth one try.
      try {
        template = await fetchTemplateViaRest();
        console.warn('   Recovered via the REST fallback.');
      } catch (restErr) {
        console.warn(`   REST fallback also failed: ${restErr.message}`);
        console.warn('   Falling back to environment variables / GH Secrets.');
        if (emitAstraRemoteConfigReady) await appendAstraRemoteConfigReady('false');
        else process.exit(0);
        return;
      }
    } else {
      console.warn('   Falling back to environment variables / GH Secrets.');
      if (emitAstraRemoteConfigReady) await appendAstraRemoteConfigReady('false');
      else process.exit(0);
      return;
    }
  }

  let serverTemplate = null;
  if (onlyEnvKeys && [...SOCIAL_SERVER_RC_KEYS].some((key) => onlyEnvKeys.has(key))) {
    try {
      serverTemplate = federatedAccessToken
        ? await fetchRemoteConfigTemplate({ projectId: federatedProjectId, accessToken: federatedAccessToken, namespace: 'firebase-server' })
        : await fetchTemplateViaRest('firebase-server');
    } catch (err) {
      console.warn(`⚠️  Failed to fetch server Remote Config: ${err.message}`);
    }
  }

  const paramCount = Object.keys(template.parameters || {}).length;
  const statusLog = isCI ? console.log : console.error;
  statusLog(`📦 Remote Config: ${paramCount} params available`);

  // 4. Map RC values → env vars
  let loaded = 0;
  let skipped = 0;
  let missing = 0;
  const lines = []; // For GITHUB_ENV or stdout
  const queuedEnvKeys = new Set();

  for (const [rcKey, mappedEnvKeys] of Object.entries(RC_TO_ENV)) {
    if (rcKey === PLACES_SERVER_RC_KEY || rcKey === OVERTURE_SERVER_RC_KEY) continue;
    if (SOCIAL_SCOPED_RC_KEYS.has(rcKey) && !onlyEnvKeys?.has(rcKey)) continue;
    const envKeys = onlyEnvKeys
      ? mappedEnvKeys.filter((envKey) => onlyEnvKeys.has(envKey))
      : mappedEnvKeys;
    if (!envKeys.length) continue;
    const value = getRcValue(SOCIAL_SERVER_RC_KEYS.has(rcKey) ? serverTemplate : template, rcKey);

    // See shouldExportRcValue: getRcValue() already distinguishes "absent" (null)
    // from "present but empty" (''), and collapsing the two hid an RC key whose
    // empty value carries meaning.
    if (!shouldExportRcValue(value, rcKey)) {
      missing++;
      continue;
    }

    for (const envKey of envKeys) {
      if (process.env[envKey] || !claimEnvKey(queuedEnvKeys, envKey)) {
        skipped++;
        continue;
      }

      // For CI: write to $GITHUB_ENV
      // For local: output as export statement
      if (isCI) {
        // Mask the value so GitHub Actions redacts it from all logs, but skip
        // trivial values that would poison unrelated output (see isTrivialSecret)
        // and the plain-word switches: their value is an ordinary word such as
        // "legacy", which a mask would redact from every later log line and job
        // output (see PLAIN_WORD_RC_KEYS).
        if (shouldMaskRcValue(value, rcKey)) {
          process.stdout.write(`::add-mask::${value}\n`);
        }
        // Use delimiter syntax for multi-line safety
        lines.push(`${envKey}=${value}`);
      } else {
        // Shell-safe: single-quote the value, escape internal single quotes
        const escaped = value.replace(/'/g, "'\\''");
        lines.push(`export ${envKey}='${escaped}'`);
      }
      loaded++;
    }
  }

  // 5. Write output
  if (isCI) {
    const { appendFileSync } = await import('node:fs');
    const envFile = process.env.GITHUB_ENV;
    const exported = [...lines];
    if (emitAstraRemoteConfigReady) exported.push('ASTRA_REMOTE_CONFIG_READY=true');
    if (exported.length > 0) appendFileSync(envFile, exported.join('\n') + '\n');
  } else if (!isCI) {
    // Print to stdout for eval
    for (const line of lines) {
      console.log(line);
    }
  }

  statusLog(`✅ RC secrets loaded: ${loaded} set, ${skipped} already in env, ${missing} not in RC`);
}

// Only run when executed directly (not when imported by tests).
const directInvocation = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (directInvocation) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`load-rc-env: ${err?.message || 'invalid arguments'}`);
    process.exitCode = 1;
  }
  if (options) {
    main(options).catch(async (err) => {
      console.warn(`⚠️  load-rc-env failed: ${err?.message || 'Unknown error'}`);
      console.warn('   Falling back to environment variables / GH Secrets.');
      if (options?.emitAstraRemoteConfigReady && process.env.GITHUB_ENV) {
        try {
          await appendAstraRemoteConfigReady('false');
        } catch {
          // The collector treats an absent readiness marker as fail-closed in CI.
        }
      }
      process.exit(0); // Non-blocking — never break the workflow
    });
  }
}
