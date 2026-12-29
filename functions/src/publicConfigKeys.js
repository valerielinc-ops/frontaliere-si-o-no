/**
 * publicConfigKeys.js — the ONLY Remote Config params exposed to the browser.
 *
 * Pure data (no imports) so it can be unit-tested without the firebase-admin
 * graph. The browser fetches exactly these via `getPublicConfig`; everything
 * else in Remote Config (ESP keys, AdSense/GSC tokens, AI provider keys…) stays
 * server-only. Default-deny: a new RC secret cannot leak unless added here, and
 * `tests/public-config-allowlist.test.ts` fails if an obvious secret is.
 */
export const PUBLIC_CONFIG_KEYS = [
  // The Chiasso road-notices panel is hidden until its public feed is verified.
  'CHIASSO_ROAD_EVENTS_ENABLED',
  // Gotthard / San Bernardino notices have a separate, default-off browser rollout.
  'GOTTARDO_ROAD_EVENTS_ENABLED',
  'DIRECT_EMPLOYER_CHANNEL_ENABLED',
  'ADBLOCK_GATE_EXPERIMENT_ENABLED',
  'ADBLOCK_GATE_TEST_SHARE',
  // Consent message shown again after a refusal: `on` switches it on, with its two intervals in hours. Off by default.
  'ADS_CONSENT_REPROMPT',
  'ADS_CONSENT_REPROMPT_FIRST_HOURS',
  'ADS_CONSENT_REPROMPT_REPEAT_HOURS',
  // listend-v1: which ad unit closes a job list (services/jobListEndExperiment.ts). Off by default.
  'ADS_JOBLIST_END_EXPERIMENT_ARMS',
  'ADS_JOBLIST_END_EXPERIMENT_ENABLED',
  'ADS_JOBLIST_END_EXPERIMENT_FORCE',
  // nav-v1: phone test of how a job ad opens (services/navExperiment.ts). Off by default.
  'ADS_NAV_EXPERIMENT_ARMS',
  'ADS_NAV_EXPERIMENT_ENABLED',
  'ADS_NAV_EXPERIMENT_FORCE',
  'APPLICATION_INTENT_RANKING_ENABLED',
  // «Chi contattare in azienda»: `on` shows the promise line in the offers. Off by default; the page follows APPLICATION_CONTACTS.
  'APPLICATION_CONTACTS_PROMISE',
  'ASSISTED_APPLICATION_ANSWER_AI_ENABLED',
  'ASSISTED_APPLICATION_AFTER_SEND',
  'ASSISTED_APPLICATION_COPY_VARIANT',
  'ASSISTED_APPLICATION_EXPERIMENT_VARIANT',
  'ASSISTED_APPLICATION_EXIT_QUESTION',
  'ASSISTED_APPLICATION_LAYOUT_VARIANT',
  // Nonsecret routing hint lets the client preload only the active provider.
  'ASSISTED_APPLICATION_PAYMENT_PROVIDER',
  // «Paga dopo»: `on` shows the pay-when-sent choice; the server reads the same key. Off by default.
  'ASSISTED_APPLICATION_PAY_ON_SUBMISSION',
  'ASSISTED_APPLICATION_PRICE_VARIANT',
  // «Incolla link»: `on` opens the page and its endpoints; the server reads the same key. Off by default.
  'PASTE_LINK_APPLICATION',
  'ASSISTED_APPLICATION_BOARD_SINGLE_SCREEN',
  'ASSISTED_APPLICATION_OFFERWALL_FALLBACK',
  'ARTICLE_DETAIL_ATF_AD_TEST_VARIANT',
  'ARTICLE_DETAIL_LAYOUT_ENABLED',
  'AUTHGATE_HEADLINE_VARIANT',
  'admin_shell_v2',
  'CLARITY_PROJECT_ID',
  'ENABLE_CALCULATOR_CONSULTING_CTA',
  'ENABLE_CALCULATOR_PAYWALL',
  // «Quanto mettere da parte» nel calcolatore: `true` lo mostra. Off by default.
  'CALCULATOR_SET_ASIDE_ENABLED',
  // `on` limits our own invites to one per visit. Off by default.
  'PROMPT_ONE_PER_VISIT',
  // `on` puts the newsletter window back in front of the mobile full analysis. Off by default.
  'CALC_ANALYSIS_GATE',
  'ENABLE_JOB_ALERTS',
  'ENABLE_JOB_PERSONALIZATION',
  // `true` shows workload, languages and experience next to a job's data. Off by default.
  'JOB_GATE_FACTS',
  // Firebase Web API key: public client configuration, never a server secret.
  // It is delivered at runtime so it is not embedded in source or static HTML.
  'FIREBASE_API_KEY',
  'GITHUB_REPO_NAME',
  'GITHUB_REPO_OWNER',
  'GOOGLE_OAUTH_CLIENT_ID',
  // Google-issued public merchant identifier required by the SumUp widget's
  // Google Pay button; unlike a payment/API secret it must reach the browser.
  'SUMUP_GOOGLE_PAY_MERCHANT_ID',
  // Candidatura spontanea: `on` shows the channels and opens the order; the server reads the same key. Off by default.
  'SPONTANEOUS_APPLICATIONS',
  // Legacy jobgate-v4 controls are retained for cached clients; Remote Config
  // pins these clients to Spotlight after v5 ships.
  'JOBGATE_EXPERIMENT_ARMS',
  'JOBGATE_EXPERIMENT_ENABLED',
  'JOBGATE_EXPERIMENT_FORCE',
  // Cached v5 clients remain pinned to the promoted tinted treatment.
  'JOBGATE_V5_EXPERIMENT_ARMS',
  'JOBGATE_V5_EXPERIMENT_ENABLED',
  'JOBGATE_V5_EXPERIMENT_FORCE',
  // v6 controls remain available for cached clients.
  'JOBGATE_V6_EXPERIMENT_ARMS',
  'JOBGATE_V6_EXPERIMENT_ENABLED',
  'JOBGATE_V6_EXPERIMENT_FORCE',
  // V7 toggles only the viewers activity popup on the otherwise identical gate.
  'JOBGATE_V7_EXPERIMENT_ARMS',
  'JOBGATE_V7_EXPERIMENT_ENABLED',
  'JOBGATE_V7_EXPERIMENT_FORCE',
  'KILL_ASSISTED_APPLICATION_REWARDED_AD',
  'KILL_FUEL_DAILY_LINKS',
  'KILL_HEALTH_PREMIUMS_LINKS',
  'KILL_JOB_MARKET_LINKS',
  'KILL_JOBLIST_INFEED_EXPERIMENT',
  'KILL_ORPHAN_LANDINGS_LINKS',
  'KILL_WEEKLY_EMPLOYERS_LINKS',
  'LINKEDIN_SIGNIN_CLIENT_ID',
  'LEGAL_TERMS_DATA_USE_COPY',
  'RECAPTCHA_SITE_KEY',
  'SEO_SERP_EXPERIMENT_ENABLED',
  'SEO_SERP_EXPERIMENT_TARGETS',
  'SEO_SERP_EXPERIMENT_VARIANT',
  'SEO_SERP_EXPERIMENT_YEAR',
];
