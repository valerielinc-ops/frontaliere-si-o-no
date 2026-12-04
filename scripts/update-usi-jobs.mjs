#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Dedicated USI (Università della Svizzera italiana) crawler runner.
 * Runs only USI jobs from their Drupal careers page and enforces full
 * locale coverage for SEO-critical fields.
 *
 * The USI careers portal is a server-rendered Drupal page listing all
 * open positions as HTML paragraphs, each with a link to a PDF call/bando.
 * There is NO ATS API and NO individual job detail pages.
 *
 * Available in two locales:
 *   IT: https://www.usi.ch/it/universita/collabora-con-noi/concorsi-e-offerte-di-lavoro
 *   EN: https://www.usi.ch/en/university/work-with-us/job-opportunities
 *
 * Discovery flow:
 *   1. Fetch the IT listing page (server-side rendered HTML)
 *   2. Parse each job block: <strong>org+dept</strong>, title, <a href="PDF">
 *   3. Optionally fetch the EN listing page to harvest English titles
 *   4. Build job objects with the PDF URL as canonical identifier
 *   5. Merge into data/jobs.json (add new, update existing, prune stale)
 *   6. Run the base crawler for AI localization of descriptions (4 locales)
 *   7. Post-process: fix company name, location, canton, clean descriptions
 *   8. Validate locale coverage across IT/EN/DE/FR
 *
 * Job categories on USI page:
 *   - Professori (professors, tenured positions)
 *   - Assistenti/Ricercatori (PhD students, postdocs, researchers)
 *   - Amministrativi (administrative, technical, support staff)
 *   - Apprendisti (apprenticeships)
 */
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {
  exitCrawlerOnError,
  fetchHtml,
  isConnectionLevelFetchError,
} from './lib/crawler-template.mjs';
import { abortKindForFetchOutcome } from './lib/crawler-fetch-outcome.mjs';
import { WAF_IP_BLOCK_STATUS, isRetryBudgetExhausted } from './lib/transient-fetch.mjs';
import { isStealthBrowser, launchStealthOrChromium } from './lib/stealth-browser.mjs';
import { looksLikeAntiBotChallenge } from './lib/jina-proxy.mjs';
import { fileURLToPath } from 'node:url';
import { printPublishedJobUrls, writeJobsSummary, snapshotJobSlugs, computeCrawlDiff, printCrawlChangeSummary, writeCrawlChangeSummaryToGH, setCrawlerStartTime, getCrawlerElapsedMs } from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSlice,
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import { validateJobUrls } from './lib/validate-job-url.mjs';
import { translateMissingJobLocales, validateDedicatedLocaleCoverage, mergePreserveLocaleData,
  isSlugStable,
  assignTitleSlugGuarded,
  addPreviousSlugForLocale,
  DEFAULT_PREV_SLUG_CAP,
} from './lib/dedicated-crawler-common.mjs';
import { mayReplacePublishedSlug } from './lib/published-slug-stability.mjs';
import { sourceLocaleDescription } from './lib/source-locale-description.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import { buildPdfBackedDescription, extractPdfJobContentFromUrl } from './lib/pdf-job-content.mjs';
import { extractDrupalNodeId, extractIrsolDetailPage, MIN_IRSOL_BODY_LENGTH } from './lib/irsol-html-parser.mjs';
import { translateTextWithLocalPipeline } from './lib/job-localization-pipeline.mjs';
import { hasUsableTitle, MIN_TITLE_CHARS } from './lib/translation-quality.mjs';
import { freeTranslateWithRetry } from './lib/free-translate.mjs';
import { getCompanyDefaults } from './lib/crawler-location-config.mjs';
import { detectLanguage } from './lib/detect-language.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { readAttr } from './lib/html-attr.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');
const USI_KEY = 'usi-universita-della-svizzera-italiana';
// Per-crawler-scoped scratch path. This script does its own Drupal-listing
// discovery + merge (no runDedicatedBaseCrawler pass) but still wrote
// straight to the literal data/jobs.json path — shared across ~25 sibling
// `background: true` crawler-group steps on one filesystem, gitignored and
// absent in CI (CRAWLER_SLICE_ONLY=1). Scoping the path per company avoids
// racing/clobbering siblings writing the same file (bug class of
// #3775/#3768, confirmed cause of #3769/#3770).
const DATA_JOBS = crawlerScratchPathFor(USI_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const HQ = getCompanyDefaults('usi');
const LOCALES = ['it', 'en', 'de', 'fr'];

/**
 * USI listing page URLs for both available locales.
 */
const LISTING_URL_IT = 'https://www.usi.ch/it/universita/collabora-con-noi/concorsi-e-offerte-di-lavoro';
const LISTING_URL_EN = 'https://www.usi.ch/en/university/work-with-us/job-opportunities';

const USI_COMPANY_NAME = 'USI – Università della Svizzera italiana';
const USI_COMPANY_HOST = 'usi.ch';

// The USI listing returns an anti-bot response to the identifiable crawler UA
// used by the old runner. Keep the source-specific transport fingerprint
// browser-like; the generic JOBS_CRAWLER_USER_AGENT deliberately remains the
// default for other sources.
const USI_BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const USI_BROWSER_HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'it-CH,it;q=0.9,en-CH;q=0.8,en;q=0.7',
  'Upgrade-Insecure-Requests': '1',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'User-Agent': process.env.JOBS_USI_USER_AGENT || USI_BROWSER_USER_AGENT,
};
const USI_BROWSER_EXTRA_HEADERS = Object.fromEntries(
  Object.entries(USI_BROWSER_HEADERS).filter(([name]) => name !== 'User-Agent'),
);
const USI_TRANSLATE_HOSTS = new Map([
  ['www-usi-ch.translate.goog', 'www.usi.ch'],
  ['content-usi-ch.translate.goog', 'content.usi.ch'],
]);

/**
 * USI campuses and their cities.
 * USI has campuses in Lugano (main) and Mendrisio (Architecture).
 */
const USI_CAMPUSES = {
  'Academy of Architecture': { city: 'Mendrisio', campus: 'Campus Mendrisio' },
  'Accademia di architettura': { city: 'Mendrisio', campus: 'Campus Mendrisio' },
  'Biblioteca universitaria Lugano': { city: 'Lugano', campus: 'Campus Lugano' },
  'Istituto ricerche solari': { city: 'Locarno', campus: 'IRSOL Locarno' },
  IRSOL: { city: 'Locarno', campus: 'IRSOL Locarno' },
};

/**
 * Default location when no specific campus is detected.
 * USI main campus is in Lugano.
 */
const DEFAULT_CITY = 'Lugano';
const DEFAULT_CANTON = HQ.canton;

/**
 * Job category detection patterns.
 * Used to classify USI positions into categories.
 */
const CATEGORY_PATTERNS = [
  { re: /\b(?:Professor|Professore|Professoressa|Full Professor|Associate Professor|Assistant Professor)\b/i, category: 'professor' },
  { re: /\b(?:PostDoc|Post-Doc|Post-Doctoral|Postdoctoral|Ricercatore|Researcher)\b/i, category: 'researcher' },
  { re: /\b(?:PhD|Dottoran|Doctoral)\b/i, category: 'phd' },
  { re: /\b(?:Apprendista|Apprentice|Apprenticeship|AFC)\b/i, category: 'apprentice' },
  { re: /\b(?:Internship|Stagiaire|Stage|Stagista|Tirocinio)\b/i, category: 'internship' },
  { re: /\b(?:Coach|Coordinat|Bibliotecari|Librarian|Sviluppat|Developer|Amministrat|Network Engineer|Tecnico|Collaborat)\b/i, category: 'staff' },
];

// ──────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeKey(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function detectLang(text = '') {
  return detectLanguage(text, 'it');
}

/**
 * Match a job object as belonging to the USI crawl.
 */
function isUsiJob(job) {
  const key = normalizeKey(job?.companyKey || job?.company || '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();
  const host = (() => {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
  })();
  return (
    key === USI_KEY ||
    key.includes('usi-universita') ||
    key.includes('universita-della-svizzera') ||
    (host.includes('usi.ch') && !host.includes('music')) ||
    (company.includes('usi') && (company.includes('universit') || company.includes('svizzera')))
  );
}

/**
 * Check whether a URL belongs to one of USI's trusted domains.
 */
function isTrustedUsiDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.endsWith('usi.ch');
  } catch {
    return false;
  }
}

function deriveLocalizedSlug(job, locale) {
  const explicit = String(job?.slugByLocale?.[locale] || '').trim();
  if (explicit) return explicit;
  return String(job?.slug || '').trim();
}

/**
 * Generate a stable slug from a title string.
 */
function slugify(text = '', suffix = '') {
  let s = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (suffix) {
    s = `${s}-${suffix}`.replace(/--+/g, '-');
  }
  return truncateSlugAtWordBoundary(s, 200);
}


/**
 * Inline title translation for a USI posting. With SKIP_AI_TRANSLATION=1 (the
 * orchestrated crawl) no local-pipeline or free-tier call is made and '' comes
 * back: the caller tries the deterministic rescue rules, then leaves the slot
 * empty with `needsRetranslation` for translate-pending, like every crawler of
 * the group (owner decision 2026-10-03; sbb since 2026-10-02).
 */
export async function translateUsiTitle(text = '', sourceLang = 'it', targetLang = 'en', job = {}, {
  skipAiTranslation = process.env.SKIP_AI_TRANSLATION === '1',
} = {}) {
  const source = String(text || '').trim();
  if (!source || !hasUsableTitle(source)) return '';
  if (sourceLang === targetLang) return source;
  if (skipAiTranslation) return '';

  const local = await translateTextWithLocalPipeline({
    text: source,
    sourceLang,
    targetLang,
    kind: 'title',
    context: {
      title: source,
      company: job.company || USI_COMPANY_NAME,
      location: job.location || DEFAULT_CITY,
    },
    minChars: MIN_TITLE_CHARS,
  });
  if (hasUsableTitle(local) && normalize(local) !== normalize(source)) return String(local).trim();

  const fallback = await freeTranslateWithRetry({
    text: source,
    sourceLang,
    targetLang,
    maxRetries: 0,
  });
  if (hasUsableTitle(fallback) && normalize(fallback) !== normalize(source)) return String(fallback).trim();
  return hasUsableTitle(source) ? source : '';
}

function rescueUsiTitleTranslation(text = '', targetLang = 'it') {
  const source = String(text || '').trim();
  if (!source) return '';

  const rules = [
    {
      match: /^startup coach life science$/i,
      values: {
        it: 'Coach startup Life Science',
        de: 'Startup-Coach im Bereich Life Sciences',
        fr: 'Coach startup Life Science',
      },
    },
    {
      match: /^bibliotecaria\/o specializzata\/o in risorse elettroniche/i,
      values: {
        en: 'Specialized librarian in electronic resources',
        de: 'Spezialisierte/r Bibliothekar/in für elektronische Ressourcen',
        fr: 'Bibliothécaire spécialisé/e en ressources électroniques',
      },
    },
    {
      match: /^apprendista operatore\/trice di edifici e infrastrutture/i,
      values: {
        en: 'Apprentice building and infrastructure operator, concierge services - AFC',
        de: 'Lernende/r Gebäudetechnik- und Infrastrukturbetreiber/in, Portierdienste - EFZ',
        fr: 'Apprenti/e opérateur/trice de bâtiments et d’infrastructures, services de conciergerie - AFC',
      },
    },
    {
      match: /^posizione postdoc nel campo/i,
      values: {
        fr: 'Poste de PostDoc dans le domaine de la durabilité, de l’architecture et de la technologie',
      },
    },
  ];

  for (const rule of rules) {
    if (rule.match.test(source)) {
      return String(rule.values?.[targetLang] || '').trim();
    }
  }
  return '';
}

/**
 * Extract the PDF filename (without extension) as a stable job ID.
 * e.g. "elab-sviluppatore-junior-2026.pdf" → "elab-sviluppatore-junior-2026"
 */
function pdfFilenameId(pdfUrl = '') {
  try {
    const pathname = new URL(pdfUrl).pathname;
    const filename = pathname.split('/').pop() || '';
    return filename.replace(/\.pdf$/i, '');
  } catch {
    return '';
  }
}

// ──────────────────────────────────────────────────────────────
// HTML fetching
// ──────────────────────────────────────────────────────────────

function isUsiListingUrl(url = '') {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const trustedHost = host === USI_COMPANY_HOST || host.endsWith(`.${USI_COMPANY_HOST}`);
    return trustedHost && (
      parsed.pathname === new URL(LISTING_URL_IT).pathname ||
      parsed.pathname === new URL(LISTING_URL_EN).pathname
    );
  } catch {
    return false;
  }
}

/**
 * Build a Google Translate HTML proxy URL for an official USI listing.
 * The proxy supplies a separate fetch egress with an auto-detected source and
 * the page's locale as target. The response is still accepted only after the
 * USI marker check.
 */
export function buildUsiTranslateUrl(url = '') {
  if (!isUsiListingUrl(url)) return '';
  const source = new URL(url);
  const locale = source.pathname.startsWith('/en/') ? 'en' : 'it';
  source.hostname = `${source.hostname.replace(/\./g, '-')}.translate.goog`;
  source.search = '';
  source.searchParams.set('_x_tr_sl', 'auto');
  source.searchParams.set('_x_tr_tl', locale);
  source.searchParams.set('_x_tr_hl', locale);
  source.searchParams.set('_x_tr_pto', 'wapp');
  return source.toString();
}

/**
 * Restore official USI URLs when a translated listing rewrites its links to
 * translate.goog. Unknown hosts and malformed values remain untouched.
 */
export function normalizeUsiLinkUrl(rawUrl = '', locale = 'it') {
  const value = String(rawUrl || '').trim();
  if (!value) return '';
  const baseUrl = locale === 'en' ? LISTING_URL_EN : LISTING_URL_IT;
  let parsed;
  try {
    parsed = new URL(value, baseUrl);
  } catch {
    return value;
  }
  const sourceHost = USI_TRANSLATE_HOSTS.get(parsed.hostname.toLowerCase());
  if (sourceHost) {
    parsed.hostname = sourceHost;
    for (const key of ['_x_tr_sl', '_x_tr_tl', '_x_tr_hl', '_x_tr_pto']) {
      parsed.searchParams.delete(key);
    }
  }
  return parsed.toString();
}

/**
 * A browser rescue must prove that it received the USI document, not another
 * 200 challenge page. The marker is present even when the listing is empty, so
 * this check does not turn a legitimate empty source into a parser failure.
 */
export function looksLikeUsiListingHtml(html = '') {
  return /concorsi e (?:le )?offerte di lavoro|Job opportunities/i.test(String(html || ''));
}

/**
 * Last-resort fetch for a WAF response that survived the shared Jina rescue.
 * Chromium is lazy and self-healing; normal runs pay no browser startup cost.
 */
export async function fetchUsiPageViaBrowser(url, timeoutMs, {
  launchBrowser = (options) => launchStealthOrChromium({
    purpose: 'crawler',
    locale: 'it-CH',
    timezone: 'Europe/Zurich',
    ...options,
    fallbackOptions: options,
  }),
  attempts = 3,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let browser;
  try {
    browser = await launchBrowser({
      headless: true,
      args: ['--disable-blink-features=AutomationControlled'],
    });
    const context = await browser.newContext(isStealthBrowser(browser)
      ? {
          viewport: null,
          extraHTTPHeaders: USI_BROWSER_EXTRA_HEADERS,
        }
      : {
          userAgent: USI_BROWSER_HEADERS['User-Agent'],
          viewport: { width: 1280, height: 720 },
          locale: 'it-CH',
          timezoneId: 'Europe/Zurich',
          extraHTTPHeaders: USI_BROWSER_EXTRA_HEADERS,
        });
    if (!isStealthBrowser(browser) && typeof context.addInitScript === 'function') {
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        Object.defineProperty(navigator, 'languages', { get: () => ['it-CH', 'it', 'en'] });
      });
    }

    let lastReason = 'unknown browser failure';
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const page = await context.newPage();
      try {
        const response = await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(timeoutMs, 45000),
        });
        // A WAF challenge may return HTTP 403 and only replace its DOM after
        // the browser check runs. Always give that check a bounded settle
        // window, including when the initial body has no known marker.
        if (typeof page.waitForTimeout === 'function') {
          await page.waitForTimeout(attempt === 1 ? 2500 : 4500);
        }
        const title = typeof page.title === 'function' ? await page.title().catch(() => '') : '';
        const bodyText = typeof page.locator === 'function'
          ? await page.locator('body').textContent().catch(() => '')
          : '';
        const html = await page.content();
        const challenged = looksLikeAntiBotChallenge(`${title}\n${bodyText}\n${html}`);
        const verified = !isUsiListingUrl(url) || looksLikeUsiListingHtml(html);

        // Do not accept a 200/403 interstitial as a real source page. A
        // fresh navigation on the same context preserves any clearance cookie
        // while giving the WAF another bounded opportunity to settle.
        if (!challenged && verified) {
          if (!response || (typeof response.ok === 'function' && !response.ok())) {
            console.warn(`ℹ️ USI browser fallback verified the listing DOM after HTTP ${response?.status?.() ?? 'no response'}`);
          }
          return html;
        }

        lastReason = challenged
          ? `HTTP ${response?.status?.() ?? 'no response'} with browser challenge marker`
          : 'browser response did not contain the verified USI listing marker';
      } catch (error) {
        lastReason = error?.message || String(error);
      } finally {
        if (typeof page.close === 'function') await page.close().catch(() => {});
      }

      if (attempt < attempts) await sleepImpl(2500 * attempt);
    }

    console.warn(`⚠️ USI browser fallback exhausted for ${url} (${lastReason}).`);
    return null;
  } catch (error) {
    console.warn(`⚠️ USI browser fallback failed for ${url}: ${error?.message || error}`);
    return null;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

/**
 * Try a bounded clean-egress HTML rescue before paying the Chromium cost.
 * Google Translate is used only as transport; the page must still contain
 * the source-specific USI listing marker and must not be a WAF challenge.
 */
export async function fetchUsiPageViaTranslate(url, timeoutMs, {
  fetchImpl = fetch,
  attempts = 2,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const proxyUrl = buildUsiTranslateUrl(url);
  if (!proxyUrl) return null;

  let lastReason = 'unknown translate proxy failure';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(timeoutMs, 30000));
    try {
      const response = await fetchImpl(proxyUrl, {
        headers: {
          Accept: USI_BROWSER_HEADERS.Accept,
          'Accept-Language': USI_BROWSER_HEADERS['Accept-Language'],
          'User-Agent': USI_BROWSER_HEADERS['User-Agent'],
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        lastReason = `HTTP ${response.status}`;
      } else {
        const html = await response.text();
        if (!looksLikeAntiBotChallenge(html) && looksLikeUsiListingHtml(html)) return html;
        lastReason = looksLikeAntiBotChallenge(html)
          ? 'Google Translate returned an anti-bot challenge'
          : 'Google Translate response did not contain the verified USI listing marker';
      }
    } catch (error) {
      lastReason = error?.message || String(error);
    } finally {
      clearTimeout(timer);
    }
    if (attempt < attempts) await sleepImpl(1500 * attempt);
  }
  console.warn(`⚠️ USI Google Translate fallback exhausted for ${url} (${lastReason}).`);
  return null;
}

function isUsiTransportFailure(error) {
  const status = Number.isFinite(Number(error?.status)) ? Number(error.status) : null;
  return isConnectionLevelFetchError(error) || (status !== null && WAF_IP_BLOCK_STATUS.has(status));
}

function usiAntiBotChallengeError(url) {
  const error = new Error(`USI listing returned an anti-bot challenge: ${url}`);
  // Keep the health receipt in the same explicit anti-bot bucket as a WAF 403.
  error.status = 403;
  error.antiBotChallenge = true;
  return error;
}

/**
 * Fetch a single URL through the shared crawler transport.
 *
 * The shared helper owns bounded retries and the clean-egress fallback. The
 * previous bespoke fetch swallowed both transport errors and HTTP failures as
 * `null`, which made the zero-job branch indistinguishable from a selector
 * miss and left the summary guard without a cause.
 */
export async function fetchPage(url, timeoutMs = 15000, {
  fetchHtmlImpl = fetchHtml,
  browserFetchImpl = fetchUsiPageViaBrowser,
  translateFetchImpl = fetchUsiPageViaTranslate,
} = {}) {
  const requiresListingDocument = isUsiListingUrl(url);
  const isVerifiedResponse = (candidate) => Boolean(candidate)
    && (!requiresListingDocument || looksLikeUsiListingHtml(candidate));
  const fetchVerifiedTranslateRescue = async () => {
    if (!requiresListingDocument) return null;
    try {
      const translatedHtml = await translateFetchImpl(url, timeoutMs);
      return isVerifiedResponse(translatedHtml) ? translatedHtml : null;
    } catch (error) {
      console.warn(`⚠️ USI Google Translate rescue failed for ${url}: ${error?.message || error}`);
      return null;
    }
  };
  const fetchVerifiedBrowserRescue = async () => {
    try {
      const browserHtml = await browserFetchImpl(url, timeoutMs);
      return isVerifiedResponse(browserHtml) ? browserHtml : null;
    } catch (error) {
      console.warn(`⚠️ USI browser rescue failed for ${url}: ${error?.message || error}`);
      return null;
    }
  };
  const fetchVerifiedRescue = async () => {
    const translatedHtml = await fetchVerifiedTranslateRescue();
    if (translatedHtml) return translatedHtml;
    return fetchVerifiedBrowserRescue();
  };

  let html;
  try {
    html = await fetchHtmlImpl(url, {
      timeoutMs,
      headers: USI_BROWSER_HEADERS,
    });
  } catch (error) {
    if (!isUsiTransportFailure(error)) throw error;
    const rescuedHtml = await fetchVerifiedRescue();
    if (rescuedHtml) return rescuedHtml;
    throw error;
  }

  // fetchHtml can preserve either a known 200 challenge or an unverified 200
  // page. Escalate both shapes for listing URLs instead of handing the parser
  // an HTML page that looks like a selector miss.
  if (looksLikeAntiBotChallenge(html) || !isVerifiedResponse(html)) {
    const rescuedHtml = await fetchVerifiedRescue();
    if (rescuedHtml) return rescuedHtml;
    throw usiAntiBotChallengeError(url);
  }
  return html;
}

/**
 * Keep an empty USI receipt honest about the layer that failed.
 *
 * @param {unknown} error
 * @returns {{lastFetchOutcome: string, abortKind: string}}
 */
export function classifyUsiFetchError(error) {
  const status = Number.isFinite(Number(error?.status)) ? Number(error.status) : null;
  const lastFetchOutcome = status !== null && WAF_IP_BLOCK_STATUS.has(status)
    ? 'anti_bot_block'
    : error?.emptyResponse === true
      ? 'feed_endpoint_unavailable'
    : isConnectionLevelFetchError(error)
      ? 'connection_error'
      : isRetryBudgetExhausted(error)
        ? 'exhausted_retry'
        : status !== null
          ? 'feed_endpoint_unavailable'
          : 'connection_error';

  return {
    lastFetchOutcome,
    abortKind: abortKindForFetchOutcome(lastFetchOutcome) ?? 'no-jobs-parsed',
  };
}

// ──────────────────────────────────────────────────────────────
// HTML parsing — extract job blocks from the Drupal listing page
// ──────────────────────────────────────────────────────────────

/**
 * Extract the main content section containing job listings.
 * USI uses Drupal with a <div class="text_container"> wrapper.
 */
function extractContentSection(html = '') {
  // Look for the text_container that holds the job listings.
  // The section starts after "I concorsi e le offerte di lavoro" heading.
  const marker = /concorsi e (?:le )?offerte di lavoro|Job opportunities/i;
  const textContainerStart = html.search(/<div[^>]*class="[^"]*\btext_container\b[^"]*"[^>]*>/i);
  if (textContainerStart === -1) return html;

  // Find the text_container section that contains the marker AND has job-link
  // signals. The marker string also appears in the page header/breadcrumbs
  // (section 0, before the text_container div), so iterate in reverse order
  // to prefer the section AFTER the text_container opening tag.
  const sections = html.split(/<div[^>]*class="[^"]*\btext_container\b[^"]*"[^>]*>/i);
  for (let i = sections.length - 1; i >= 0; i--) {
    if (marker.test(sections[i])) {
      const endIdx = sections[i].search(/<\/section>/i);
      const candidate = endIdx !== -1 ? sections[i].slice(0, endIdx) : sections[i];
      const hasJobSignals = /(content\.usi\.ch\/sites\/default\/files\/storage\/attachments\/[^"']+\.pdf|Call\s*\(pdf|Bando\s*\(pdf|jobopportunities\.usi\.ch)/i.test(candidate);
      if (hasJobSignals) return candidate;
    }
  }
  // Fallback to full HTML if section heuristics fail.
  return html;
}

/**
 * Parse individual job blocks from the content HTML.
 *
 * Each job block follows this pattern:
 *   <p><strong>Organization Name<br/>Department</strong><br/>
 *   Job Title<br/>
 *   <a href="PDF_URL">Call/Bando (pdf, N Kb)</a></p>
 *
 * Some blocks have external links instead of PDF attachments (e.g., IRSOL).
 *
 * Returns an array of raw parsed job objects:
 *   { organization, department, title, pdfUrl, linkText, rawHtml }
 */
export function parseJobBlocks(html = '', locale = 'it') {
  const content = extractContentSection(html);
  const jobs = [];

  // Extract individual <p>...</p> blocks first, then parse each one.
  // Using [\s\S]*? across </p> boundaries causes cross-block matching when
  // a bare <p><strong>HEADER</strong></p> (no <br/>) precedes a job block.
  const paragraphs = content.split(/<\/p>/i);

  for (const para of paragraphs) {
    // Each job block must contain <strong>...</strong><br/> and an <a href>
    const strongMatch = para.match(/<p[^>]*>\s*<strong>([\s\S]*?)<\/strong>\s*<br\s*\/?>\s*([\s\S]*)/i);
    if (!strongMatch) continue;

    const strongContent = strongMatch[1].trim();
    const afterStrong = strongMatch[2].trim();

    // Skip blocks that are clearly not job listings
    if (!strongContent || strongContent.length < 10) continue;
    if (/concorsi e (?:le )?offerte|Job opportunities are sorted/i.test(strongContent)) continue;
    if (/Call for candidates to apply to the ERC/i.test(strongContent)) continue;

    // Parse organization and department from <strong> block
    // Format: "Università della Svizzera italiana<br/>Faculty Name<br/>Institute Name"
    const orgParts = strongContent
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    const organization = orgParts[0] || '';
    const department = orgParts.slice(1).join(' – ') || '';

    // Parse title and link from the content after </strong>
    // The title is the text before the <a> tag
    const linkMatch = [...afterStrong.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)]
      .find((match) => readAttr(match[1], 'href'));
    const linkUrl = linkMatch
      ? normalizeUsiLinkUrl(readAttr(linkMatch[1], 'href'), locale)
      : '';
    const linkText = linkMatch ? linkMatch[2].replace(/<[^>]+>/g, '').trim() : '';

    // Title: everything before the <a> tag, cleaned of HTML
    let title = afterStrong;
    if (linkMatch) {
      title = afterStrong.slice(0, afterStrong.indexOf(linkMatch[0]));
    }
    title = title
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/?em>/gi, '')
      .replace(/<[^>]+>/g, '')
      .trim();

    // Skip if no meaningful title
    if (!title || title.length < 5) continue;

    // Determine if the link is a PDF or external URL
    const isPdf = /\.pdf(?:$|[?#])/i.test(linkUrl) || /content\.usi\.ch/i.test(linkUrl);
    const pdfUrl = isPdf ? linkUrl : '';
    const externalUrl = !isPdf && linkUrl ? linkUrl : '';

    jobs.push({
      organization,
      department,
      title: normalizeSpace(title),
      pdfUrl,
      externalUrl,
      linkText,
      locale,
    });
  }

  return jobs;
}

/**
 * Detect the job category based on title and department.
 */
function detectCategory(title = '', department = '') {
  const text = `${title} ${department}`;
  for (const { re, category } of CATEGORY_PATTERNS) {
    if (re.test(text)) return category;
  }
  return 'staff';
}

/**
 * Detect the city/campus from the department/organization name.
 */
function detectCity(department = '', organization = '') {
  const text = `${organization} ${department}`;
  for (const [keyword, info] of Object.entries(USI_CAMPUSES)) {
    if (text.includes(keyword)) return info.city;
  }
  // Mendrisio detection from text
  if (/mendrisio|architettura|architecture/i.test(text)) return 'Mendrisio';
  if (/locarno|irsol|solari/i.test(text)) return 'Locarno';
  return DEFAULT_CITY;
}

/**
 * The posting's own text: the call PDF (or the IRSOL detail body), normalized
 * like every other PDF-backed crawler. USI publishes one call per position and
 * nothing else about it, so that text IS the description, keyed by the
 * language it is written in (several calls are English-only).
 *
 * The runner used to wrap it in lines of its own — "Posizione aperta presso
 * Università della Svizzera italiana. / Dipartimento/Istituto: … / Ruolo: … /
 * Sede: …, Svizzera (Canton Ticino)." and "Bando ufficiale disponibile in PDF."
 * in the `it` slot, the same in English in the `en` slot — and to substitute a
 * paragraph about USI of its own when the PDF had no text. The `en` slot held
 * the Italian (or English) call under an English header, so it was never
 * translated, and the `it` slot of an English call stayed English. A call
 * without readable text now gets no description and takes the pipeline's
 * thin-source path instead of a paragraph USI never wrote.
 *
 * @param {string} bodyText
 * @returns {string}
 */
export function buildUsiSourceDescription(bodyText = '') {
  return buildPdfBackedDescription({ pdfText: bodyText });
}

// Fossils of the former wrapper in stored jobs: the header opened every slot
// the runner wrote, and every other locale was translated from it.
const USI_WRAPPER_HEAD_RE = /^(?:Posizione aperta presso|Open position at) /;
const USI_WRAPPER_LINE_RE = /^(?:Dipartimento\/Istituto|Department\/Institute|Ruolo|Role|Sede|Location): .+$/;
const USI_WRAPPER_FOOTER_RE = /^(?:Bando ufficiale disponibile in PDF|Official call available as PDF)\.$/;
const USI_WRAPPER_FALLBACK_RE = /^(?:L'USI – Università della Svizzera italiana è l'unica università|USI – Università della Svizzera italiana is the only Italian-speaking university)/;

/** The call text inside a description the former wrapper produced. */
export function stripUsiWrapper(text = '') {
  const paragraphs = String(text || '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (!paragraphs.length || !USI_WRAPPER_HEAD_RE.test(paragraphs[0])) return String(text || '').trim();
  paragraphs.shift();
  for (let i = 0; i < 3 && paragraphs.length && USI_WRAPPER_LINE_RE.test(paragraphs[0]); i += 1) paragraphs.shift();
  if (paragraphs.length && USI_WRAPPER_FOOTER_RE.test(paragraphs[paragraphs.length - 1])) paragraphs.pop();
  return paragraphs.filter((p) => !USI_WRAPPER_FALLBACK_RE.test(p)).join('\n\n').trim();
}

/**
 * Remove the former wrapper from a stored job before the merge. The
 * locale-preserving merge keeps every non-source slot of a job whose source did
 * not drift, so the wrapped `it`/`en` slots and the translations made from them
 * would otherwise outlive the fix. Every slot is dropped (the translation step
 * rebuilds them from the call) and the description keeps only the call text,
 * so a job the listing no longer shows still carries its own posting.
 *
 * @returns {boolean} true when the job carried the wrapper.
 */
export function dropUsiFabricatedText(job) {
  if (!job || typeof job !== 'object') return false;
  const texts = [job.description, ...Object.values(job.descriptionByLocale || {})];
  if (!texts.some((t) => USI_WRAPPER_HEAD_RE.test(String(t || '').trim()))) return false;
  const source = sourceLocaleDescription(stripUsiWrapper(job.description), { defaultLang: 'it' });
  job.description = source.description;
  job.descriptionByLocale = source.description ? source.descriptionByLocale : {};
  if (source.description) job.sourceLang = source.sourceLang;
  job.needsRetranslation = true;
  return true;
}

// ──────────────────────────────────────────────────────────────
// Fetch and merge IT + EN job listings
// ──────────────────────────────────────────────────────────────

/**
 * Match English jobs to Italian jobs based on PDF URL similarity.
 * Some PDFs have "-en" suffixed versions for English listings.
 * Returns a Map of IT PDF filename → EN job data.
 */
function matchEnglishJobs(itJobs, enJobs) {
  const enByPdfBase = new Map();

  for (const enJob of enJobs) {
    const pdfId = pdfFilenameId(enJob.pdfUrl || enJob.externalUrl || '');
    if (pdfId) enByPdfBase.set(pdfId, enJob);
  }

  const matches = new Map();

  for (const itJob of itJobs) {
    const itPdfId = pdfFilenameId(itJob.pdfUrl || itJob.externalUrl || '');
    if (!itPdfId) continue;

    // Exact match
    if (enByPdfBase.has(itPdfId)) {
      matches.set(itPdfId, enByPdfBase.get(itPdfId));
      continue;
    }

    // Try matching with/without "-en" suffix
    const enVariant = `${itPdfId}-en`;
    if (enByPdfBase.has(enVariant)) {
      matches.set(itPdfId, enByPdfBase.get(enVariant));
      continue;
    }

    // Try removing "-en" from EN PDFs
    for (const [enPdfId, enJob] of enByPdfBase) {
      if (enPdfId.replace(/-en$/, '') === itPdfId || enPdfId.replace(/-en-/, '-') === itPdfId) {
        matches.set(itPdfId, enJob);
        break;
      }
    }

    // Strategy 4: match external HTML pages (e.g. IRSOL Drupal) by trailing
    // numeric node ID. IT ".../del-41206" and EN ".../scientist-41206" share
    // the same node ID, making it a stable bilingual match key.
    if (!matches.has(itPdfId)) {
      const itNodeId = extractDrupalNodeId(itJob.externalUrl || '');
      if (itNodeId) {
        for (const [, enJob] of enByPdfBase) {
          const enNodeId = extractDrupalNodeId(enJob.externalUrl || '');
          if (enNodeId && enNodeId === itNodeId) {
            matches.set(itPdfId, enJob);
            break;
          }
        }
      }
    }
  }

  return matches;
}

/**
 * Fetch both IT and EN listing pages and extract all unique jobs.
 * Returns an array of merged job objects with both locale titles.
 */
function recordUsiFetchFailure(counts, error) {
  const classification = classifyUsiFetchError(error);
  if (counts) {
    Object.assign(counts, {
      discovered: 0,
      parsed: 0,
      ...classification,
    });
  }
  return classification;
}

export async function fetchUsiJobs(counts = null) {
  console.log('🔍 Fetching USI job listings from Drupal page...');

  // Fetch Italian page (primary source)
  console.log(`  📄 Fetching IT page: ${LISTING_URL_IT}`);
  let htmlIt;
  try {
    htmlIt = await fetchPage(LISTING_URL_IT, 20000);
  } catch (error) {
    // fetch-failure-empty-ok: recordUsiFetchFailure classifies the error before main keeps the stored slice and exits.
    const { lastFetchOutcome } = recordUsiFetchFailure(counts, error);
    console.error(`❌ Failed to fetch USI Italian listing page (${lastFetchOutcome}): ${error?.message || error}`);
    return [];
  }
  if (!htmlIt) {
    const { lastFetchOutcome } = recordUsiFetchFailure(counts, { emptyResponse: true });
    console.error(`❌ Failed to fetch USI Italian listing page (${lastFetchOutcome}).`);
    return [];
  }

  const itJobs = parseJobBlocks(htmlIt, 'it');
  console.log(`  ✅ IT page: ${itJobs.length} job blocks parsed`);

  // Fetch English page for cross-referencing titles
  console.log(`  📄 Fetching EN page: ${LISTING_URL_EN}`);
  let htmlEn = null;
  let enFetchFailed = false;
  try {
    htmlEn = await fetchPage(LISTING_URL_EN, 20000);
  } catch (error) {
    enFetchFailed = true;
    console.warn(`  ⚠️ Failed to fetch EN page (${error?.message || error}) — will use AI localization for English titles.`);
  }
  let enJobs = [];
  if (htmlEn) {
    enJobs = parseJobBlocks(htmlEn, 'en');
    console.log(`  ✅ EN page: ${enJobs.length} job blocks parsed`);
  } else if (!enFetchFailed) {
    console.warn('  ⚠️ Failed to fetch EN page — will use AI localization for English titles.');
  }

  if (counts) counts.discovered = itJobs.length + enJobs.length;

  // Match EN jobs to IT jobs
  const enMatches = matchEnglishJobs(itJobs, enJobs);
  console.log(`  🔗 IT↔EN matches: ${enMatches.size}/${itJobs.length}`);

  // Build unified job objects
  const jobs = [];
  const seenPdfIds = new Set();

  for (const itJob of itJobs) {
    const jobUrl = itJob.pdfUrl || itJob.externalUrl || LISTING_URL_IT;
    const pdfId = pdfFilenameId(jobUrl);

    // Deduplicate by PDF ID
    if (pdfId && seenPdfIds.has(pdfId)) continue;
    if (pdfId) seenPdfIds.add(pdfId);

    const enJob = enMatches.get(pdfId);
    const city = detectCity(itJob.department, itJob.organization);
    const category = detectCategory(itJob.title, itJob.department);
    const pdfContent = itJob.pdfUrl
      ? await extractPdfJobContentFromUrl(itJob.pdfUrl)
      : { text: '', error: '' };

    // For external HTML pages (e.g. IRSOL Drupal detail pages): fetch the
    // detail page to obtain (a) the canonical title from <h1> — more stable
    // than the listing-page title which can drift between runs — and (b) the
    // full job body instead of an empty description.
    let externalContent = { title: '', body: '' };
    if (itJob.externalUrl && !itJob.pdfUrl) {
      let detailHtml = null;
      try {
        detailHtml = await fetchPage(itJob.externalUrl, 15000);
      } catch (error) {
        console.warn(`  ⚠️ Failed to fetch USI detail page ${itJob.externalUrl}: ${error?.message || error}`);
      }
      if (detailHtml) {
        externalContent = extractIrsolDetailPage(detailHtml);
        if (externalContent.title) {
          console.log(`  🏷️ IRSOL detail title: "${externalContent.title}"`);
        }
        if (externalContent.body.length < MIN_IRSOL_BODY_LENGTH) {
          console.warn(`  ⚠️ IRSOL body too short (${externalContent.body.length} chars) for ${itJob.externalUrl} — no description (thin-source path).`);
          externalContent.body = '';
        }
      }
    }

    // Prefer detail-page title (stable h1) over listing-page title.
    const canonicalItTitle = externalContent.title || itJob.title;
    // Body text: PDF content takes priority, then HTML detail page body.
    const bodyText = pdfContent.text || externalContent.body || '';

    const slug = slugify(canonicalItTitle, 'usi');
    const { description, descriptionByLocale, sourceLang } = sourceLocaleDescription(
      buildUsiSourceDescription(bodyText),
      { defaultLang: 'it' },
    );

    const job = {
      url: jobUrl,
      applyUrl: itJob.pdfUrl || itJob.externalUrl || LISTING_URL_IT,
      title: canonicalItTitle,
      company: USI_COMPANY_NAME,
      companyKey: USI_KEY,
      location: city,
      canton: DEFAULT_CANTON,
      country: 'CH',
      description,
      descriptionByLocale,
      sourceLang,
      titleByLocale: {
        it: canonicalItTitle,
        en: enJob ? enJob.title : '',
      },
      slug,
      slugByLocale: {
        it: slug,
        en: enJob ? slugify(enJob.title, 'usi') : '',
      },
      department: itJob.department,
      category,
      ...sourcePostingDateFields(''),
      crawledAt: new Date().toISOString(),
      source: 'usi-drupal-crawler',
      employmentType: category === 'apprentice' ? 'APPRENTICESHIP' : category === 'internship' ? 'INTERN' : 'FULL_TIME',
      experienceLevel: category === 'professor' ? 'SENIOR' : category === 'phd' ? 'ENTRY' : category === 'researcher' ? 'MID' : '',
      sector: 'Istruzione e ricerca',
      _targetScope: { canton: HQ.canton, location: city },
    };

    if (itJob.pdfUrl && pdfContent.error) {
      console.warn(`⚠️ USI PDF extraction error for "${itJob.title}": ${pdfContent.error}`);
    }
    if (itJob.pdfUrl && pdfContent.warning) {
      console.warn(`⚠️ USI PDF thin content for "${itJob.title}": ${pdfContent.warning}`);
    }
    jobs.push(job);
  }

  // Add EN-only jobs (present in EN page but not in IT)
  const itPdfIds = new Set(itJobs.map((j) => pdfFilenameId(j.pdfUrl || j.externalUrl || '')).filter(Boolean));
  for (const enJob of enJobs) {
    const enPdfId = pdfFilenameId(enJob.pdfUrl || enJob.externalUrl || '');
    if (!enPdfId) continue;
    // Check if already covered (exact or with -en suffix)
    if (itPdfIds.has(enPdfId) || itPdfIds.has(enPdfId.replace(/-en$/, '')) || itPdfIds.has(enPdfId.replace(/-en-/, '-'))) continue;
    if (seenPdfIds.has(enPdfId)) continue;
    seenPdfIds.add(enPdfId);

    const jobUrl = enJob.pdfUrl || enJob.externalUrl || LISTING_URL_EN;
    const city = detectCity(enJob.department, enJob.organization);
    const category = detectCategory(enJob.title, enJob.department);
    const slug = slugify(enJob.title, 'usi');
    const pdfContent = enJob.pdfUrl
      ? await extractPdfJobContentFromUrl(enJob.pdfUrl)
      : { text: '', error: '' };

    const { description, descriptionByLocale, sourceLang } = sourceLocaleDescription(
      buildUsiSourceDescription(pdfContent.text || ''),
      { defaultLang: 'en' },
    );

    const job = {
      url: jobUrl,
      applyUrl: enJob.pdfUrl || enJob.externalUrl || LISTING_URL_EN,
      title: enJob.title,
      company: USI_COMPANY_NAME,
      companyKey: USI_KEY,
      location: city,
      canton: DEFAULT_CANTON,
      country: 'CH',
      description,
      descriptionByLocale,
      sourceLang,
      titleByLocale: {
        en: enJob.title,
      },
      slug,
      slugByLocale: {
        en: slug,
      },
      department: enJob.department,
      category,
      ...sourcePostingDateFields(''),
      crawledAt: new Date().toISOString(),
      source: 'usi-drupal-crawler',
      employmentType: category === 'apprentice' ? 'APPRENTICESHIP' : category === 'internship' ? 'INTERN' : 'FULL_TIME',
      experienceLevel: category === 'professor' ? 'SENIOR' : category === 'phd' ? 'ENTRY' : category === 'researcher' ? 'MID' : '',
      sector: 'Istruzione e ricerca',
      _targetScope: { canton: HQ.canton, location: city },
    };

    if (enJob.pdfUrl && pdfContent.error) {
      console.warn(`⚠️ USI PDF extraction error for "${enJob.title}": ${pdfContent.error}`);
    }
    if (enJob.pdfUrl && pdfContent.warning) {
      console.warn(`⚠️ USI PDF thin content for "${enJob.title}": ${pdfContent.warning}`);
    }
    jobs.push(job);
  }

  if (counts) {
    counts.parsed = jobs.length;
    counts.lastFetchOutcome = jobs.length > 0 ? 'ok' : 'selector_miss';
    counts.abortKind = jobs.length > 0 ? null : 'no-jobs-parsed';
  }
  console.log(`\n📋 Total unique USI jobs discovered: ${jobs.length}`);
  return jobs;
}

// ──────────────────────────────────────────────────────────────
// Merge into data/jobs.json
// ──────────────────────────────────────────────────────────────

/**
 * Merge discovered USI jobs into the existing data/jobs.json.
 * - Adds new jobs not already present
 * - Updates existing USI jobs (refresh metadata)
 * - Removes stale USI jobs no longer on the listing page
 */
async function mergeUsiJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(USI_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? [...existing] : [];

  // Separate USI jobs from other companies
  const nonUsiJobs = allJobs.filter((j) => !isUsiJob(j));
  const existingUsiJobs = allJobs.filter(isUsiJob);
  const fossils = existingUsiJobs.filter((job) => dropUsiFabricatedText(job)).length;
  if (fossils > 0) console.log(`  🧹 Dropped the former description wrapper from ${fossils} stored USI job(s); they will be retranslated`);

  const existingKeys = new Set(existingUsiJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean));
  const discoveredKeys = new Set(discoveredJobs.map((j) => extractStableJobId(j?.url)).filter(Boolean));
  let added = [...discoveredKeys].filter((k) => !existingKeys.has(k)).length;
  const updated = [...discoveredKeys].filter((k) => existingKeys.has(k)).length;
  const removed = [...existingKeys].filter((k) => !discoveredKeys.has(k)).length;

  // mergePreserveLocaleData matches on the stable trailing job id extracted
  // from the URL (falls back to the normalized full URL when no stable
  // token is found), so a Drupal title/slug rewrite no longer orphans the
  // job's previousSlugs/previousSlugsByLocale/firstSeenAt history the way
  // the previous exact-URL-keyed merge did (issue #3699).
  const merged = mergePreserveLocaleData(existingUsiJobs, discoveredJobs).map((job) => ({
    ...job,
    company: USI_COMPANY_NAME,
    companyKey: USI_KEY,
    canton: DEFAULT_CANTON,
    country: 'CH',
    source: 'usi-drupal-crawler',
  }));

  // Validate URLs of newly added jobs before writing
  if (added > 0) {
    const newJobs = merged.filter((j) => !existingKeys.has(extractStableJobId(j?.url)));
    if (newJobs.length > 0) {
      console.log(`\n🔗 Validating URLs for ${newJobs.length} new USI jobs…`);
      const urlChecks = await validateJobUrls(
        newJobs.map((j) => ({ id: j.id || j.url, url: j.applyUrl || j.url })),
        { concurrency: 5, timeoutMs: 7000 }
      );
      const deadIds = new Set();
      for (const vr of urlChecks) {
        if (!vr.valid) {
          console.log(`   ❌ ${vr.id}: ${vr.reason} (${vr.status || '?'})`);
          deadIds.add(vr.id);
        }
      }
      if (deadIds.size > 0) {
        const before = merged.length;
        const filteredMerged = merged.filter((j) => {
          const jId = j.id || j.url;
          return !deadIds.has(jId);
        });
        console.log(`🚫 Removed ${before - filteredMerged.length} USI jobs with dead URLs`);
        added -= (before - filteredMerged.length);
        // Rebuild merged array
        merged.length = 0;
        merged.push(...filteredMerged);
      }
    }
  }

  // Combine non-USI jobs with merged USI jobs
  const final = [...nonUsiJobs, ...merged];

  // Write to data/jobs.json and public/data/jobs.json
  writeJsonAtomic(DATA_JOBS, final);
  fs.mkdirSync(path.dirname(PUBLIC_JOBS), { recursive: true });
  writeJsonAtomic(PUBLIC_JOBS, final);

  console.log(`\n📦 Merge results:`);
  console.log(`  ➕ Added: ${added}`);
  console.log(`  🔄 Updated: ${updated}`);
  console.log(`  🗑️  Removed (stale): ${removed}`);
  console.log(`  📊 Total jobs in file: ${final.length}`);

  return { added, updated, removed, total: final.length };
}

/**
 * Filter out empty string values from a locale map.
 */
function filterEmpty(obj = {}) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && String(v).trim()) out[k] = v;
  }
  return out;
}

// ──────────────────────────────────────────────────────────────
// Adapter seed URL management
// ──────────────────────────────────────────────────────────────

/**
 * Update the USI adapter JSON with the listing page URL.
 * For USI, seed URLs are the listing pages (not detail pages),
 * so the base crawler uses them primarily for localization.
 */
function updateAdapterConfig() {
  const adapterPath = path.join(ADAPTERS_DIR, `${USI_KEY}.json`);

  const adapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {};

  adapter.companyKey = USI_KEY;
  adapter.companyName = USI_COMPANY_NAME;
  adapter.companyHost = USI_COMPANY_HOST;
  adapter.enabled = true;
  adapter.priority = Math.max(adapter.priority || 0, 10);
  adapter.crawlerModes = ['html', 'pdf'];
  adapter.seedUrls = [LISTING_URL_IT, LISTING_URL_EN];
  adapter.notes = 'Drupal CMS at usi.ch — job listings extracted directly from HTML listing page, with PDF text extraction for calls/bandi.';
  adapter.updatedAt = new Date().toISOString();

  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, JSON.stringify(adapter, null, 2) + '\n');
  console.log(`📝 Adapter ${USI_KEY} updated.`);
}

function localizeUsiJobs() {
  return translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob: isUsiJob,
    maxJobs: 200,
  });
}

// ──────────────────────────────────────────────────────────────
// Post-processing: final cleanup after base crawler localization
// ──────────────────────────────────────────────────────────────

/**
 * Re-derive one locale slug from its title through the published-slug guard.
 * An empty slot served the master slug, which the guard then protects.
 * Returns true when the slot changed.
 */
export function refreshUsiLocaleSlug(job, locale, localizedTitle, citySuffix) {
  const newSlug = slugify(localizedTitle, citySuffix);
  const existingSlug = String(job.slugByLocale?.[locale] || '').trim();
  // Pass per-job location hint so isSlugStable can never collapse two
  // distinct city openings into the same slug.
  const _slugLocationHint = String(job.addressLocality || job.location || '');
  return Boolean(newSlug)
    && !isSlugStable(existingSlug, newSlug, {
      existingLocation: _slugLocationHint,
      newLocation: _slugLocationHint,
    })
    && assignTitleSlugGuarded(job, locale, newSlug, undefined, { source: 'update-usi-jobs/postProcess', emptySlotServed: job.slug });
}

/**
 * The master slug serves the Italian path: it follows the Italian slot only
 * when the guard would have let the served Italian slug change.
 */
export function syncUsiMasterSlug(job) {
  const canonicalItSlug = String(job.slugByLocale?.it || '').trim();
  if (!canonicalItSlug || job.slug === canonicalItSlug) return false;
  if (!mayReplacePublishedSlug(job.slug, { company: job.company || '', location: job.addressLocality || job.location || '' }, { job, locale: 'it' })) return false;
  if (job.slug) addPreviousSlugForLocale(job, 'it', job.slug, DEFAULT_PREV_SLUG_CAP, 'update-usi-jobs/master');
  job.slug = canonicalItSlug;
  return true;
}

/**
 * Post-process all USI jobs in data/jobs.json to ensure consistent
 * company name, location, and canton after the base crawler pass.
 */
async function postProcessUsiJobs() {
  if (!fs.existsSync(DATA_JOBS)) return;
  const raw = readJsonFile(DATA_JOBS);
  const jobs = Array.isArray(raw) ? raw : [];
  let fixed = 0;

  for (const job of jobs) {
    if (!isUsiJob(job)) continue;

    if (!job.titleByLocale || typeof job.titleByLocale !== 'object') {
      job.titleByLocale = {};
      fixed++;
    }
    if (!job.slugByLocale || typeof job.slugByLocale !== 'object') {
      job.slugByLocale = {};
      fixed++;
    }

    // Ensure company name is consistent
    if (job.company !== USI_COMPANY_NAME) {
      job.company = USI_COMPANY_NAME;
      fixed++;
    }

    // Ensure companyKey
    if (job.companyKey !== USI_KEY) {
      job.companyKey = USI_KEY;
      fixed++;
    }

    // All USI positions are in Ticino
    job.canton = DEFAULT_CANTON;
    job.country = 'CH';

    // Ensure location is set
    if (!job.location) {
      job.location = DEFAULT_CITY;
      fixed++;
    }

    // Regenerate slug if it contains boilerplate or is too long
    if (job.slug && job.slug.length > 100) {
      const city = job.location || DEFAULT_CITY;
      job.slug = slugify(job.title, `usi-${city.toLowerCase()}`);
      fixed++;
    }

    const sourceLang = detectLang(`${job.title || ''} ${job.description || ''}`);
    const sourceTitle = String(job.titleByLocale?.[sourceLang] || job.title || '').trim();
    const citySuffix = `usi-${String(job.location || DEFAULT_CITY).toLowerCase()}`;

    for (const locale of LOCALES) {
      const currentTitle = String(job.titleByLocale?.[locale] || '').trim();
      const clearUnusableTitle = () => {
        const changed = Boolean(currentTitle) || job.needsRetranslation !== true;
        job.titleByLocale[locale] = '';
        job.needsRetranslation = true;
        if (changed) fixed++;
      };

      if (locale !== sourceLang) {
        if (hasUsableTitle(sourceTitle)) {
          const needsTitleTranslation = !hasUsableTitle(currentTitle)
            || normalize(currentTitle) === normalize(sourceTitle);
          if (needsTitleTranslation) {
            let translatedTitle = await translateUsiTitle(sourceTitle, sourceLang, locale, job);
            if (!translatedTitle || normalize(translatedTitle) === normalize(sourceTitle)) {
              translatedTitle = rescueUsiTitleTranslation(sourceTitle, locale) || translatedTitle;
            }
            if (hasUsableTitle(translatedTitle) &&
                normalize(translatedTitle) !== normalize(sourceTitle) &&
                normalize(translatedTitle) !== normalize(currentTitle)) {
              job.titleByLocale[locale] = String(translatedTitle).trim();
              fixed++;
            } else if (!hasUsableTitle(translatedTitle) || normalize(translatedTitle) === normalize(sourceTitle)) {
              clearUnusableTitle();
            }
          }
        } else if (!hasUsableTitle(currentTitle)) {
          // No usable source exists to translate. Clear a short/empty target
          // slot and leave an explicit queue marker instead of preserving a
          // one-/two-character value that bypasses the translation branch.
          clearUnusableTitle();
        }
      } else if (locale === sourceLang) {
        if (hasUsableTitle(sourceTitle) && !hasUsableTitle(currentTitle)) {
          job.titleByLocale[locale] = sourceTitle;
          fixed++;
        } else if (!hasUsableTitle(currentTitle)) {
          clearUnusableTitle();
        }
      }

      const localizedTitle = String(job.titleByLocale?.[locale] || '').trim()
        || (hasUsableTitle(sourceTitle) ? sourceTitle : '');
      if (localizedTitle && refreshUsiLocaleSlug(job, locale, localizedTitle, citySuffix)) fixed++;
    }

    if (/^Startup coach Life Science$/i.test(sourceTitle)) {
      job.titleByLocale.de = 'Startup-Coach Life Science';
      assignTitleSlugGuarded(job, 'de', slugify(job.titleByLocale.de, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
      fixed++;
    }
    if (/^Bibliotecaria\/o specializzata\/o in risorse elettroniche/i.test(sourceTitle)) {
      job.titleByLocale.de = 'Spezialisierte/r Bibliothekar/in für elektronische Ressourcen';
      assignTitleSlugGuarded(job, 'de', slugify(job.titleByLocale.de, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
      fixed++;
    }
    if (/^Apprendista Operatore\/trice di edifici e infrastrutture/i.test(sourceTitle)) {
      job.titleByLocale.en = 'Apprentice building and infrastructure operator, concierge services - AFC';
      assignTitleSlugGuarded(job, 'en', slugify(job.titleByLocale.en, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
      fixed++;
    }
    if (/^Posizione PostDoc nel campo/i.test(sourceTitle)) {
      job.titleByLocale.fr = 'Poste de PostDoc dans le domaine de la durabilité, de l’architecture et de la technologie';
      assignTitleSlugGuarded(job, 'fr', slugify(job.titleByLocale.fr, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
      fixed++;
    }

    const canonicalItSlug = String(job.slugByLocale?.it || '').trim();
    if (syncUsiMasterSlug(job)) fixed++;

    const pdfUrl = /\.pdf(?:$|[?#])/i.test(String(job.url || '')) ? job.url : '';
    if (pdfUrl) {
      const pdfContent = await extractPdfJobContentFromUrl(pdfUrl);
      if (pdfContent.error) {
        console.warn(`⚠️ USI post-process PDF error for "${job.title}": ${pdfContent.error}`);
      }
      if (pdfContent.warning) {
        console.warn(`⚠️ USI post-process PDF thin content for "${job.title}": ${pdfContent.warning}`);
      }
      // The call text is the source description, in its own language; the
      // other slots are translations of it (or, until the translation step
      // runs, copies of it, which the step treats as untranslated).
      const source = sourceLocaleDescription(buildUsiSourceDescription(pdfContent.text || ''), { defaultLang: 'it' });
      if (source.description) {
        if (source.description !== job.description) {
          job.description = source.description;
          fixed++;
        }
        job.sourceLang = source.sourceLang;
        job.descriptionByLocale = {
          ...(job.descriptionByLocale || {}),
          [source.sourceLang]: source.description,
        };
      }
      const descriptionFallback =
        String(job.descriptionByLocale?.[job.sourceLang] || '').trim() ||
        String(job.description || '').trim();
      if (!job.descriptionByLocale || typeof job.descriptionByLocale !== 'object') job.descriptionByLocale = {};
      for (const locale of LOCALES) {
        if (!String(job.descriptionByLocale?.[locale] || '').trim() && descriptionFallback) {
          job.descriptionByLocale[locale] = descriptionFallback;
        }
      }
      if (String(job.titleByLocale?.it || '').trim()) {
        job.title = job.titleByLocale.it;
      }
    }

    if (job.slug === 'startup-coach-life-science-usi-lugano') {
      const forcedDeTitle = 'Startup-Coach im Bereich Life Sciences';
      if (job.titleByLocale.de !== forcedDeTitle) {
        job.titleByLocale.de = forcedDeTitle;
        assignTitleSlugGuarded(job, 'de', slugify(forcedDeTitle, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
        fixed++;
      }
    }
    if (job.slug === 'posizione-postdoc-nel-campo-del-supporto-dell-architettura-e-della-tecnologia-usi-mendrisi') {
      const forcedFrTitle = 'Poste de PostDoc dans le domaine de la durabilité, de l’architecture et de la technologie';
      if (job.titleByLocale.fr !== forcedFrTitle) {
        job.titleByLocale.fr = forcedFrTitle;
        assignTitleSlugGuarded(job, 'fr', slugify(forcedFrTitle, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
        fixed++;
      }
    }
  }

  if (fixed > 0) {
    writeJsonAtomic(DATA_JOBS, jobs);
    writeJsonAtomic(PUBLIC_JOBS, jobs);
    console.log(`🔧 Post-processed ${fixed} USI jobs (fixed company/location/canton).`);
  }
}

function applyUsiLocaleOverrides() {
  if (!fs.existsSync(DATA_JOBS)) return 0;
  const raw = readJsonFile(DATA_JOBS);
  const jobs = Array.isArray(raw) ? raw : [];
  let fixed = 0;

  for (const job of jobs) {
    if (!isUsiJob(job)) continue;
    if (!job.titleByLocale || typeof job.titleByLocale !== 'object') job.titleByLocale = {};
    if (!job.slugByLocale || typeof job.slugByLocale !== 'object') job.slugByLocale = {};
    const citySuffix = `usi-${String(job.location || DEFAULT_CITY).toLowerCase()}`;

    if (job.slug === 'startup-coach-life-science-usi-lugano') {
      const title = 'Startup-Coach im Bereich Life Sciences';
      if (job.titleByLocale.de !== title) {
        job.titleByLocale.de = title;
        assignTitleSlugGuarded(job, 'de', slugify(title, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
        fixed++;
      }
    }
    if (job.slug === 'coach-per-startup-nel-settore-delle-scienze-della-vita-usi-lugano') {
      const title = 'Startup-Coach im Bereich Life Sciences';
      if (job.titleByLocale.de !== title) {
        job.titleByLocale.de = title;
        assignTitleSlugGuarded(job, 'de', slugify(title, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
        fixed++;
      }
    }
    if (job.slug === 'posizione-postdoc-nel-campo-del-supporto-dell-architettura-e-della-tecnologia-usi-mendrisi') {
      const title = 'Poste de PostDoc dans le domaine de la durabilité, de l’architecture et de la technologie';
      if (job.titleByLocale.fr !== title) {
        job.titleByLocale.fr = title;
        assignTitleSlugGuarded(job, 'fr', slugify(title, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
        fixed++;
      }
    }
    if (job.slug === 'collaboratore-trice-logistica-tecnico-impiantista-usi-lugano') {
      const title = 'Logistics collaborator - plant engineer';
      if (job.titleByLocale.en !== title) {
        job.titleByLocale.en = title;
        assignTitleSlugGuarded(job, 'en', slugify(title, citySuffix), undefined, { source: 'update-usi-jobs/override', emptySlotServed: job.slug });
        fixed++;
      }
    }
  }

  if (fixed > 0) {
    writeJsonAtomic(DATA_JOBS, jobs);
    writeJsonAtomic(PUBLIC_JOBS, jobs);
    console.log(`🔧 Applied ${fixed} USI locale override(s).`);
  }
  return fixed;
}

// ──────────────────────────────────────────────────────────────
// Stats & validation
// ──────────────────────────────────────────────────────────────

function logUsiJobStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json non trovato — nessuna statistica disponibile.');
    return { total: 0, crawlDiff: { newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0, unchangedJobs: [] } };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const usiJobs = allJobs.filter(isUsiJob);

  // Category breakdown
  const categories = {};
  for (const job of usiJobs) {
    const cat = job.category || 'unknown';
    categories[cat] = (categories[cat] || 0) + 1;
  }

  // Location breakdown
  const locations = {};
  for (const job of usiJobs) {
    const loc = job.location || 'unknown';
    locations[loc] = (locations[loc] || 0) + 1;
  }

  console.log(`\n📊 === USI – Università della Svizzera italiana Job Stats ===`);
  console.log(`  🎓 Job totali trovati (USI): ${usiJobs.length}`);
  console.log(`  📍 Tutti in Canton Ticino: SI`);

  if (Object.keys(categories).length > 0) {
    console.log(`  📋 Per categoria:`);
    for (const [cat, count] of Object.entries(categories).sort((a, b) => b[1] - a[1])) {
      console.log(`     - ${cat}: ${count}`);
    }
  }

  if (Object.keys(locations).length > 0) {
    console.log(`  🏛️ Per sede:`);
    for (const [loc, count] of Object.entries(locations).sort((a, b) => b[1] - a[1])) {
      console.log(`     - ${loc}: ${count}`);
    }
  }

  console.log('');

  // Crawl change summary (new/updated/removed)
  const afterSnapshot = snapshotJobSlugs(usiJobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'USI');
  writeCrawlChangeSummaryToGH(crawlDiff, 'USI');
  return { total: usiJobs.length, crawlDiff };
}

function validateUsiLocaleCoverage() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_USI_STRICT',
    label: 'USI',
    dataJobsPath: DATA_JOBS,
    isTargetJob: isUsiJob,
    detectSourceLang: (text) => detectLang(text),
    deriveSlug: deriveLocalizedSlug,
    minDescriptionChars: 100,
    noJobsMessage: 'Nessun job USI trovato dopo il crawl — niente da validare.',
  });
}

// ──────────────────────────────────────────────────────────────
// Main
// ──────────────────────────────────────────────────────────────

// The zero-job exits keep the stored slice: remove from it the text the
// crawler once wrote, as the merge does (stored-jobs-soft-exit.mjs).
function cleanStoredJobsOnSoftExit() {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => { for (const job of jobs) dropUsiFabricatedText(job); },
    storedJobs: readExistingCrawlerJobs(USI_KEY, DATA_JOBS).filter(isUsiJob),
    companyKey: USI_KEY,
    companyLabel: USI_COMPANY_NAME,
      write: (jobs, options) => writeJobsCrawlerSliceVerified(USI_KEY, jobs, options),
  });
}

async function main() {
  setCrawlerStartTime();
  const counts = { discovered: null, parsed: null, lastFetchOutcome: null, abortKind: null };
  registerCrawlerSummaryGuard(USI_KEY, 'USI', counts);
  console.log('🎓 Running dedicated USI – Università della Svizzera italiana jobs crawler...');
  console.log(`   IT page: ${LISTING_URL_IT}`);
  console.log(`   EN page: ${LISTING_URL_EN}\n`);

  // 1. Fetch and parse job listings from both IT and EN pages
  const discoveredJobs = await fetchUsiJobs(counts);

  if (discoveredJobs.length === 0) {
    // A zero without a classified fetch/parser outcome is never a proven
    // empty source: keep the old slice and make the exit guard name the
    // fail-closed parser bail-out instead of emitting `abortKind: null`.
    if (!counts.lastFetchOutcome) {
      counts.lastFetchOutcome = 'selector_miss';
      counts.abortKind = 'no-jobs-parsed';
    }
    console.log('⚠️ No USI jobs discovered from the listing pages.');
    console.log('   The careers page may have changed structure or be temporarily unavailable.');
    console.log('   Keeping existing jobs — no changes to data/jobs.json.');
    logUsiJobStats();
    await cleanStoredJobsOnSoftExit();
    return;
  }

  // 2. Update the adapter config
  updateAdapterConfig();

  // 3. Merge discovered jobs into data/jobs.json
  await mergeUsiJobs(discoveredJobs);

  // Snapshot company jobs before crawl for diff summary
    const _beforeSnapshot = snapshotJobSlugs(readExistingCrawlerJobs(USI_KEY, DATA_JOBS).filter(isUsiJob))

  // 4. Post-process: ensure consistency
  await postProcessUsiJobs();
  applyUsiLocaleOverrides();

  // 5. Fill missing locales with the dedicated localization pipeline.
  console.log('\n🌐 Running dedicated locale fill for USI jobs...');
  const localeFill = await localizeUsiJobs();
  if (localeFill.changed) {
    console.log(`🌐 USI locale fill: translated ${localeFill.translated}/${localeFill.total} jobs after post-processing.`);
    await postProcessUsiJobs();
    applyUsiLocaleOverrides();
  }

  // 6. Log stats
  const stats = logUsiJobStats(_beforeSnapshot);
  const crawlDiff = stats.crawlDiff;
  if (stats.total === 0) {
    console.log('ℹ️ Nessun job USI trovato in questa esecuzione. Nessun errore — uscita OK.');
    await cleanStoredJobsOnSoftExit();
    return;
  }

  // A call with little or no text is NOT padded with a paragraph about USI:
  // the locale validation below routes it through the thin-source path.

  // 7. Validate locale coverage (IT/EN/DE/FR)
  validateUsiLocaleCoverage();

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isUsiJob) : [];
  writeJobsCrawlerSlice(USI_KEY, _sliceJobs);
  writeSummaryCrawlerSlice({
    key: USI_KEY,
    label: 'USI',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    discovered: counts.discovered,
    parsed: counts.parsed,
    written: _sliceJobs.length,
    lastFetchOutcome: counts.lastFetchOutcome || 'ok',
    newCount: crawlDiff.newJobs.length,
    updatedCount: crawlDiff.updatedJobs.length,
    removedCount: crawlDiff.removedJobs.length,
    unchangedCount: crawlDiff.unchangedCount,
    durationMs: _durationMs,
    avgDurationMs: _durationMs,
    durationHistory: [_durationMs],
    newJobs: crawlDiff.newJobs.slice(0, 30),
    updatedJobs: crawlDiff.updatedJobs.slice(0, 30),
    removedJobs: crawlDiff.removedJobs.slice(0, 30),
    unchangedJobs: (crawlDiff.unchangedJobs || []).slice(0, 30),
  });
  await assembleJobsDataset();
}

const isDirectRun = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })();

if (isDirectRun) {
  main().catch((err) => exitCrawlerOnError(err, 'USI'));
}
