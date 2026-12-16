#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStealthBrowser, launchStealthOrChromium, chromeUserAgent } from './lib/stealth-browser.mjs';
import { launchChromium } from './lib/ensure-chromium.mjs';
import {
  AntiBotChallengeError,
  createRequestPacer,
  isAntiBotChallengeError,
  isCloudflareChallenge,
} from './lib/cloudflare-challenge.mjs';
import {
  ResidentialSnapshotError,
  isResidentialSnapshotError,
  readResidentialSnapshot,
} from './lib/residential-snapshot.mjs';
import {
  printPublishedJobUrls,
  writeJobsSummary,
  snapshotJobSlugs,
  computeCrawlDiff,
  printCrawlChangeSummary,
  writeCrawlChangeSummaryToGH,
  setCrawlerStartTime,
  getCrawlerElapsedMs,
} from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  translateMissingJobLocales,
  validateDedicatedLocaleCoverage,
  detectLang,
  isLocationExplicitlyForeign,
  mergeLocaleTextMap,
  captureLostSlugs,
} from './lib/dedicated-crawler-common.mjs';
import {
  parseAltenListingHtml,
  getAltenListingSnapshot,
  isAltenListingPageReady,
  isAltenSwissLocation,
  parseAltenDetailHtml,
  inferAltenCategory,
} from './lib/alten-job-parser.mjs';
import { detectJinaErrorBody, fetchViaJinaWithRetry } from './lib/jina-proxy.mjs';
import { assertSourceRelayReady, fetchSourceViaRelay } from './lib/source-relay-fetch.mjs';
import { inferAnyCanton } from './lib/target-swiss-locations.mjs';
import { getCompanyDefaults } from './lib/crawler-location-config.mjs';
import { extractStableJobId } from './lib/job-match-key.mjs';
import {
  evaluateAuthoritativeSnapshot,
  exitCrawlerOnError,
  fetchWithRetry,
  warnIfListingAtCap,
} from './lib/crawler-template.mjs';
import { writeJsonAtomic as writeJson } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const COMPANY_KEY = 'alten-switzerland';
// Per-crawler-scoped scratch path so sibling background-step crawlers in the
// same CI job never clobber each other by racing to merge into the shared,
// gitignored data/jobs.json (bug class of #3775/#3768, ref #3769/#3770).
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const ADAPTER_PATH = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters', 'alten-switzerland.json');
const DEFAULT_CANTON = getCompanyDefaults(COMPANY_KEY)?.canton || 'TI';
const COMPANY_NAME = 'ALTEN Switzerland';
const COMPANY_DOMAIN = 'alten.ch';
const COMPANY_HOST = 'www.alten.ch';
const LISTING_PAGE_CAP = 100;
export const CAREERS_URL = 'https://www.alten.ch/career/jobs/';
const LOCALES = ['it', 'en', 'de', 'fr'];
const CRAWL_STATE = { lastFetchOutcome: null };
const ALTEN_BROWSER_RETRIES = 1;
// Ritmo verso alten.ch: <= 1 richiesta/s e un tetto per run (1 elenco + i
// dettagli dei soli annunci svizzeri; con 100 righe massime il tetto basta).
export const ALTEN_MIN_REQUEST_INTERVAL_MS = 1100;
export const ALTEN_MAX_PAGE_REQUESTS_PER_RUN = 40;
// Una challenge che non si scioglie entro questo tempo non si scioglie piu':
// misurato il 16-12 (IP residenziale, Chromium con UA Headless) la casella
// Turnstile interattiva resta ferma anche dopo 45 s.
const ALTEN_CHALLENGE_GRACE_MS = Number(process.env.JOBS_ALTEN_CHALLENGE_GRACE_MS) || 20000;
// Gradini di accesso, in ordine. Il primo e' il comportamento storico
// (CloakBrowser se abilitato, altrimenti Chromium); il secondo e' Chromium
// semplice con un UA Chrome coerente con la piattaforma. Si fermano al primo
// che legge l'elenco; `JOBS_ALTEN_ACCESS_TIERS=id1,id2` li restringe.
// `residential-snapshot` e' primo: legge la copia scaricata dal Mac del
// proprietario (IP residenziale) e caricata su GCS, senza toccare alten.ch.
// Se manca, e' stantia o non e' valida si passa ai gradini con browser.
export const RESIDENTIAL_SNAPSHOT_TIER = 'residential-snapshot';
export const RESIDENTIAL_MEMBER = 'alten';
export const ALTEN_ACCESS_TIERS = Object.freeze([RESIDENTIAL_SNAPSHOT_TIER, 'browser-primary', 'chromium-plain']);
export function selectAltenAccessTiers(raw = process.env.JOBS_ALTEN_ACCESS_TIERS) {
  const wanted = String(raw || '').split(',').map((v) => v.trim()).filter(Boolean);
  const picked = wanted.filter((id) => ALTEN_ACCESS_TIERS.includes(id));
  return picked.length > 0 ? picked : [...ALTEN_ACCESS_TIERS];
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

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

function toIsoDate(raw = '') {
  const value = String(raw || '').trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
    const [dd, mm, yyyy] = value.split('/');
    return `${yyyy}-${mm}-${dd}`;
  }
  return sourcePostingDateFields(value).postedDate;
}

function isTargetJob(job = {}) {
  const key = normalizeKey(job.companyKey || job.company || '');
  const company = normalize(job.company || '');
  const url = String(job.url || '').toLowerCase();
  return key === COMPANY_KEY || company.includes('alten switzerland') || url.includes('www.alten.ch/jobs/');
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'www.alten.ch' || host === 'alten.ch';
  } catch {
    return false;
  }
}

function isBrowserExitError(error = {}) {
  const message = String(error?.message || error);
  return /target page,\s*context or browser has been closed/i.test(message);
}

export function isTransientAltenBrowserError(error = {}) {
  const message = String(error?.message || error);
  return isAntiBotChallengeError(error) || isResidentialSnapshotError(error) || isBrowserExitError(error) || /did not become available|net::ERR_|timeout|403/i.test(message);
}

async function readPageSnapshot(page) {
  const title = await page.title().catch(() => '');
  const content = await page.textContent('body').catch(() => '');
  const html = await page.content().catch(() => '');
  return { title, content, html };
}

/**
 * Errore di challenge non sciolta dopo la grazia, oppure null. Lo status HTTP e
 * l'header `cf-mitigated` della navigazione vanno passati: una challenge con un
 * titolo che il rilevatore non conosce e un corpo grande si riconosce solo dal
 * rifiuto (403/429/503), e senza riconoscerla il gradino attende fino al timeout
 * invece di passare al successivo.
 *
 * @param {{ title?: string, html?: string, status?: number, cfMitigated?: string|null }} snapshot
 * @param {{ startedAt: number, now?: number, tier?: string, graceMs?: number }} options
 */
export function altenChallengeError(snapshot, { startedAt, now = Date.now(), tier, graceMs = ALTEN_CHALLENGE_GRACE_MS } = {}) {
  if (!isCloudflareChallenge({
    title: snapshot.title,
    html: snapshot.html,
    status: snapshot.status,
    cfMitigated: snapshot.cfMitigated,
  })) return null;
  const waitedMs = now - startedAt;
  if (waitedMs < graceMs) return null;
  return new AntiBotChallengeError(
    `ALTEN anti-bot challenge not cleared after ${Math.round(waitedMs / 1000)}s (tier ${tier || 'n/a'}, title "${String(snapshot.title).slice(0, 40)}")`,
    { tier, waitedMs, title: snapshot.title },
  );
}

function throwIfChallengeStuck(snapshot, startedAt, tier) {
  const error = altenChallengeError(snapshot, { startedAt, tier });
  if (error) throw error;
}

async function waitForListing(page, { tier } = {}) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 60000;
  const started = Date.now();
  let previousSnapshot = null;
  while (Date.now() - started < timeoutMs) {
    const { title, content, html } = await readPageSnapshot(page);
    const snapshot = getAltenListingSnapshot({ html, title, content });
    if (isAltenListingPageReady({ snapshot, previousSnapshot })) {
      return { ...snapshot, sourceReadComplete: true };
    }
    throwIfChallengeStuck({ title, html, ...(page.altenLastNavigation || {}) }, started, tier);
    previousSnapshot = snapshot;
    await page.waitForTimeout(1000);
  }
  return false;
}

async function waitForDetail(page, { tier } = {}) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 60000;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const { title, content, html } = await readPageSnapshot(page);
    const isAltenPage = /ALTEN/i.test(title) || /ALTEN Switzerland/i.test(content || '');
    const hasJobContent = /APPLY/i.test(content || '')
      || /Job info/i.test(content || '')
      || /Responsibilities/i.test(content || '')
      || /wp-block-jobboard-offer/i.test(html);
    if (isAltenPage && hasJobContent) return true;
    throwIfChallengeStuck({ title, html, ...(page.altenLastNavigation || {}) }, started, tier);
    await page.waitForTimeout(1000);
  }
  return false;
}

async function openAltenBrowser(tier) {
  const headless = process.env.JOBS_ALTEN_HEADLESS === '1';
  // Locale e fuso coerenti con la Svizzera: sono parte dell'impronta.
  const locale = 'de-CH';
  const args = ['--disable-blink-features=AutomationControlled'];
  if (tier === 'chromium-plain') {
    return launchChromium({ headless: true, args });
  }
  return launchStealthOrChromium({
    purpose: 'crawler',
    headless,
    locale,
    args,
    fallbackOptions: { headless, args },
  });
}

// Un solo pacer per processo: il tetto vale per l'intero run, non per sessione.
const RUN_PACER = createRequestPacer({
  minIntervalMs: ALTEN_MIN_REQUEST_INTERVAL_MS,
  maxRequests: ALTEN_MAX_PAGE_REQUESTS_PER_RUN,
});

async function withBrowser(fn, { tier = 'browser-primary', pacer = RUN_PACER } = {}) {
  const browser = await openAltenBrowser(tier);
  // Senza CloakBrowser lo UA e' un Chrome della piattaforma reale: lo UA
  // «HeadlessChrome» e quello Mac su Linux sono entrambi tell. Misurato il
  // 16-12 da IP residenziale: headless con UA di default = challenge,
  // headless con UA Chrome = 200 (4/4).
  const context = await browser.newContext(isStealthBrowser(browser)
    ? { viewport: null }
    : {
        userAgent: process.env.JOBS_CRAWLER_USER_AGENT || chromeUserAgent(browser.version()),
        viewport: { width: 1440, height: 1200 },
        locale: 'de-CH',
        timezoneId: 'Europe/Zurich',
      });
  const page = await context.newPage();
  // Ogni navigazione passa dal pacer: ritmo e tetto per run.
  const originalGoto = page.goto.bind(page);
  page.goto = async (url, options) => {
    await pacer.take(String(url));
    const response = await originalGoto(url, options);
    // Status e `cf-mitigated` dell'ultima navigazione: servono al rilevatore
    // della challenge quando il titolo non basta (vedi altenChallengeError).
    page.altenLastNavigation = {
      status: typeof response?.status === 'function' ? response.status() : 0,
      cfMitigated: typeof response?.headers === 'function' ? (response.headers()['cf-mitigated'] ?? null) : null,
    };
    return response;
  };
  page.altenTier = tier;
  page.altenPacer = pacer;
  try {
    return await fn(page);
  } finally {
    await context.close();
    await browser.close();
  }
}

async function withBrowserRetry(fn, label, { tier } = {}) {
  return fetchWithRetry(() => withBrowser(fn, { tier }), {
    retries: ALTEN_BROWSER_RETRIES,
    retryBaseMs: 1500,
    label: `ALTEN ${label} browser session (${tier || 'browser-primary'})`,
    // Una challenge che non si scioglie non si risolve ritentando lo stesso
    // gradino: si passa al successivo.
    isTransient: (error) => !isAntiBotChallengeError(error) && isTransientAltenBrowserError(error),
  });
}

function isRecognizedAltenSourceLocation(raw = '') {
  const value = String(raw || '').trim();
  return Boolean(value && (inferAnyCanton(value) || isLocationExplicitlyForeign(value)));
}

function copyAltenSourceEvidence(jobs, source) {
  Object.defineProperties(jobs, {
    altenSourceRows: { value: source.altenSourceRows, enumerable: false },
    altenSourceReadComplete: { value: source.altenSourceReadComplete === true, enumerable: false },
    altenSourceTerminationProven: { value: source.altenSourceTerminationProven === true, enumerable: false },
    altenSourceTargetCount: { value: source.altenSourceTargetCount, enumerable: false },
    altenSourceUnrecognizedLocationCount: { value: source.altenSourceUnrecognizedLocationCount, enumerable: false },
  });
  return jobs;
}

function transientFetchOutcome(error = {}) {
  const message = String(error?.message || error).toLowerCase();
  return /403|challenge|just a moment|verify you are human|did not become available|blocked/.test(message)
    ? 'anti_bot_block'
    : 'connection_error';
}

function markTransientFetch(error) {
  CRAWL_STATE.lastFetchOutcome = transientFetchOutcome(error);
}

function buildAltenListings(html, source = 'browser', { stableSourceSnapshot = source === 'jina' } = {}) {
  const sourceRows = parseAltenListingHtml(html);
  const listings = sourceRows.filter((row) => isAltenSwissLocation(row.location));
  const terminationProven = sourceRows.length < LISTING_PAGE_CAP;
  const sourceReadComplete = Boolean(
    stableSourceSnapshot === true
    &&
    terminationProven
    && sourceRows.altenListingSkippedMalformedRows === 0
    && (sourceRows.length > 0 ? sourceRows.altenListingMarkupSeen : sourceRows.altenListingEmptyStateObserved),
  );
  const unrecognizedLocations = sourceRows.filter((row) => !isRecognizedAltenSourceLocation(row.location));
  console.log(`📋 Total ALTEN listing rows (CH + foreign): ${sourceRows.length}`);
  console.log(`📋 Swiss ALTEN jobs discovered (CH-wide): ${listings.length}`);
  warnIfListingAtCap({ label: 'ALTEN listing', count: sourceRows.length, cap: LISTING_PAGE_CAP });
  for (const listing of listings) console.log(`  📄 ${listing.title} (${listing.location})`);
  if (listings.length === 0) {
    console.log('ℹ️  Nessun annuncio trovato per ALTEN Switzerland — non è un errore, il crawler prosegue.');
  }
  Object.defineProperties(listings, {
    altenSourceRows: { value: sourceRows, enumerable: false },
    altenSourceReadComplete: { value: sourceReadComplete, enumerable: false },
    altenSourceTerminationProven: { value: terminationProven, enumerable: false },
    altenSourceTargetCount: { value: listings.length, enumerable: false },
    altenSourceUnrecognizedLocationCount: { value: unrecognizedLocations.length, enumerable: false },
    altenSourceAccess: { value: source, enumerable: false },
  });
  return listings;
}

async function fetchViaAltenEgress(url, label) {
  const timeoutMs = Math.min(Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 30000, 30000);
  let jinaError;
  try {
    const response = await fetchViaJinaWithRetry(url, { timeoutMs, format: 'html' });
    if (!response?.ok) throw new Error(`ALTEN ${label} egress proxy returned HTTP ${response?.status ?? 'unknown'}`);
    const html = await response.text();
    const proxyError = detectJinaErrorBody(html);
    if (proxyError) throw new Error(`ALTEN ${label} egress proxy returned an unusable page (${proxyError})`);
    return html;
  } catch (error) {
    jinaError = error;
  }

  // ALTEN's WAF blocks the GitHub/Jina egress pool by reputation. The
  // authenticated relay provides a separate clean egress while preserving
  // the same raw HTML contract for the existing parser. It is optional for
  // local runs, but the generated CI launch marks this crawler relay-required
  // and main() fails closed if its credentials were not delivered.
  const relayed = await fetchSourceViaRelay(url, { timeoutMs });
  if (relayed?.status >= 200 && relayed.status < 300) {
    const proxyError = detectJinaErrorBody(relayed.text);
    if (!proxyError) return relayed.text;
    throw new Error(`ALTEN ${label} source relay returned an unusable page (${proxyError})`);
  }
  if (relayed) console.warn(`  ⚠️ ALTEN ${label} source relay returned HTTP ${relayed.status}`);
  throw jinaError;
}

function assertCompleteAltenSnapshot(jobs = []) {
  if (!Array.isArray(jobs) || jobs.altenSourceReadComplete !== true || jobs.altenSourceTerminationProven !== true) {
    throw new Error('ALTEN: source listing snapshot was not read to a proven terminal page');
  }
  const rows = jobs.altenSourceRows;
  const actualTargetCount = Array.isArray(rows)
    ? rows.filter((row) => isAltenSwissLocation(row.location)).length
    : -1;
  if (!Array.isArray(rows) || actualTargetCount !== jobs.altenSourceTargetCount) {
    throw new Error('ALTEN: source listing snapshot evidence is inconsistent');
  }
  const unrecognized = rows.filter((row) => !isRecognizedAltenSourceLocation(row.location));
  if (unrecognized.length > 0) {
    throw new Error(`ALTEN: ${unrecognized.length} source listing location(s) were not classifiable`);
  }
  if (jobs.altenSourceTargetCount !== 0 || jobs.length !== 0) {
    throw new Error('ALTEN: empty authority requested for a non-empty filtered result');
  }
  return true;
}

/**
 * Gradino `residential-snapshot`: elenco e annunci dalle pagine della copia,
 * con le STESSE funzioni del percorso browser. Tutto o niente: se manca anche
 * un solo dettaglio svizzero o un annuncio non si costruisce, il gradino
 * fallisce e decide il successivo (la copia non si completa mai a meta').
 */
export function buildAltenFromResidentialSnapshot(snapshot, source = 'residential-snapshot') {
  const listingPage = snapshot.pages.find((page) => page.kind === 'listing');
  if (!listingPage) throw new ResidentialSnapshotError('snapshot_corrupt', 'alten: copia senza pagina elenco');
  // La copia e' una lettura singola e immutabile: la stabilita' richiesta al
  // browser (due poll uguali) l'ha gia' verificata il fetcher, che non carica
  // un elenco parziale. Le guardie del parser (markup, tetto, righe malformate)
  // restano quelle di sempre dentro buildAltenListings.
  const listings = buildAltenListings(listingPage.html, source, { stableSourceSnapshot: true });
  const detailsByUrl = new Map(snapshot.pages.filter((page) => page.kind === 'detail').map((page) => [page.url, page.html]));
  const jobs = [];
  for (const listing of listings) {
    const html = detailsByUrl.get(listing.href);
    if (!html) {
      throw new ResidentialSnapshotError('snapshot_corrupt', `alten: la copia non ha il dettaglio di ${listing.href}`);
    }
    const job = buildAltenJobFromHtml(html, listing);
    if (!job || !job.title) {
      throw new ResidentialSnapshotError('snapshot_corrupt', `alten: dettaglio non utilizzabile nella copia (${listing.href})`);
    }
    jobs.push(job);
  }
  Object.defineProperties(listings, {
    altenAccessTier: { value: RESIDENTIAL_SNAPSHOT_TIER, enumerable: false },
    altenResidentialJobs: { value: jobs, enumerable: false },
    altenResidentialFetchedAt: { value: snapshot.fetchedAt, enumerable: false },
  });
  return listings;
}

async function readListingFromResidentialSnapshot() {
  const snapshot = await readResidentialSnapshot({ member: RESIDENTIAL_MEMBER });
  const listings = buildAltenFromResidentialSnapshot(snapshot);
  console.log(`📦 ALTEN copia residenziale ${snapshot.run} (${Math.round(snapshot.ageMs / 60000)} min fa, ${snapshot.pages.length} pagine, ${snapshot.source})`);
  return listings;
}

async function readListingWithTier(tier) {
  if (tier === RESIDENTIAL_SNAPSHOT_TIER) return readListingFromResidentialSnapshot();
  return withBrowserRetry(async (page) => {
    await page.goto(CAREERS_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const readySnapshot = await waitForListing(page, { tier });
    if (!readySnapshot) throw new Error('ALTEN listing did not become available in browser session');
    const listings = buildAltenListings(readySnapshot.html, 'browser', {
      stableSourceSnapshot: readySnapshot.sourceReadComplete === true,
    });
    Object.defineProperty(listings, 'altenAccessTier', { value: tier, enumerable: false });
    return listings;
  }, 'listing', { tier });
}

/**
 * Sonda per la prova a secco dall'IP del runner: prova ogni gradino una volta,
 * stampa una riga JSON per gradino e non scrive nulla. `JOBS_ALTEN_PROBE=1`.
 */
function recordProbeRow(row, startedAt, tier, results) {
  row.ms = Date.now() - startedAt;
  row.requests = tier === RESIDENTIAL_SNAPSHOT_TIER ? 0 : RUN_PACER.count;
  results.push(row);
  console.log(`ALTEN_PROBE ${JSON.stringify(row)}`);
}

async function probeAccessTiers() {
  const tiers = selectAltenAccessTiers();
  const results = [];
  for (const tier of tiers) {
    const startedAt = Date.now();
    const row = { tier, ok: false, rows: null, swiss: null, outcome: null, ms: null, requests: null };
    try {
      if (tier === RESIDENTIAL_SNAPSHOT_TIER) {
        const snapshot = await readResidentialSnapshot({ member: RESIDENTIAL_MEMBER });
        const fromCopy = buildAltenFromResidentialSnapshot(snapshot);
        row.ok = true;
        row.rows = fromCopy.altenSourceRows.length;
        row.swiss = fromCopy.length;
        row.jobs = fromCopy.altenResidentialJobs.length;
        row.ageMin = Math.round(snapshot.ageMs / 60000);
        row.run = snapshot.run;
        row.outcome = 'listing_read';
        recordProbeRow(row, startedAt, tier, results);
        break;
      }
      const listings = await withBrowser(async (page) => {
        await page.goto(CAREERS_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
        const ready = await waitForListing(page, { tier });
        if (!ready) throw new Error('ALTEN listing did not become available in browser session');
        return buildAltenListings(ready.html, 'browser', { stableSourceSnapshot: ready.sourceReadComplete === true });
      }, { tier });
      row.ok = true;
      row.rows = listings.altenSourceRows.length;
      row.swiss = listings.length;
      row.outcome = 'listing_read';
    } catch (error) {
      row.outcome = isResidentialSnapshotError(error)
        ? error.outcome
        : isAntiBotChallengeError(error) ? 'anti_bot_challenge' : transientFetchOutcome(error);
      row.error = String(error?.message || error).slice(0, 160);
    }
    recordProbeRow(row, startedAt, tier, results);
    if (row.ok) break;
  }
  return results;
}

export async function discoverListings({ tiers = selectAltenAccessTiers(), readTier = readListingWithTier } = {}) {
  console.log('🔍 Fetching ALTEN jobs (residential snapshot first, then browser session)...');
  let err;
  for (const tier of tiers) {
    try {
      const listings = await readTier(tier);
      console.log(`✅ ALTEN listing read with tier ${tier} (${RUN_PACER.count}/${ALTEN_MAX_PAGE_REQUESTS_PER_RUN} page requests so far)`);
      return listings;
    } catch (error) {
      err = error;
      if (tier === RESIDENTIAL_SNAPSHOT_TIER) {
        // Qualunque guasto della copia (assente, stantia, corrotta, challenge,
        // dettagli incompleti) cede il passo ai gradini con browser.
        console.warn(`⚠️  ALTEN tier ${tier}: ${error.outcome || 'snapshot_unusable'} — ${error.message}`);
        continue;
      }
      if (isAntiBotChallengeError(error)) {
        console.warn(`⚠️  ALTEN tier ${tier}: anti-bot challenge not cleared — ${error.message}`);
        continue;
      }
      break;
    }
  }
  try {
    throw err;
  } catch (err) {
    // Treat connectivity / challenge errors as a transient unavailability.
    // Return null so main() preserves the existing jobs.json content rather
    // than wiping ALTEN entries on a bad run.
    if (isTransientAltenBrowserError(err)) {
      console.warn(`⚠️  ALTEN site or listing unavailable: ${err.message}`);
      try {
        console.log('🛰️  Retrying ALTEN listing through clean egress...');
        return buildAltenListings(await fetchViaAltenEgress(CAREERS_URL, 'listing'), 'jina');
      } catch (proxyError) {
        markTransientFetch(proxyError);
        console.warn(`⚠️  ALTEN clean-egress listing fallback failed: ${proxyError.message}`);
        console.log('ℹ️  Keeping existing data — no updates this run.');
        return null;
      }
    }
    throw err;
  }
}

function buildAltenJobFromHtml(html, listing) {
  const parsed = parseAltenDetailHtml(html, listing.href);
  const canton = inferAnyCanton(parsed.location) || inferAnyCanton(listing.location);
  if (!canton) return null;
  return {
    title: parsed.title,
    slug: parsed.slug,
    url: listing.href,
    applyUrl: parsed.applyUrl,
    company: COMPANY_NAME,
    companyKey: COMPANY_KEY,
    companyDomain: COMPANY_DOMAIN,
    location: parsed.location,
    addressLocality: parsed.location,
    addressRegion: canton,
    addressCountry: 'CH',
    canton,
    country: 'CH',
    employmentType: 'full-time',
    contractType: 'full-time',
    category: inferAltenCategory(parsed.title, parsed.description),
    sector: 'IT Consulting & Engineering',
    source: 'alten-dedicated-crawler',
    sourceLang: detectLang(parsed.description || '', 'en'),
    ...sourcePostingDateFields(toIsoDate(parsed.postedDate || listing.postedDate)),
    validThrough: '',
    description: parsed.description,
    titleByLocale: parsed.titleByLocale,
    descriptionByLocale: parsed.descriptionByLocale,
    slugByLocale: parsed.slugByLocale,
  };
}

async function buildJobsViaAltenEgress(listings) {
  const jobs = [];
  let skipped = 0;
  for (const listing of listings) {
    try {
      const job = buildAltenJobFromHtml(
        await fetchViaAltenEgress(listing.href, `detail ${listing.href}`),
        listing,
      );
      if (!job) {
        console.warn(`  ⚠️  No Swiss canton resolved for ${listing.href} via clean egress — skipping`);
        skipped += 1;
        continue;
      }
      jobs.push(job);
    } catch (error) {
      console.warn(`  ⚠️  Failed to fetch detail for ${listing.href} via clean egress: ${error.message}`);
      skipped += 1;
    }
  }
  if (skipped > 0) {
    throw new Error(`Failed to fetch complete ALTEN job details via clean egress (${skipped}/${listings.length} skipped)`);
  }
  return jobs;
}

async function buildJobs(listings) {
  if (listings.altenSourceAccess === 'residential-snapshot') {
    // Gia' costruiti (e validati) insieme all'elenco: nessuna richiesta a alten.ch.
    return listings.altenResidentialJobs;
  }
  if (listings.altenSourceAccess === 'jina') {
    try {
      return await buildJobsViaAltenEgress(listings);
    } catch (error) {
      markTransientFetch(error);
      console.warn(`⚠️  ALTEN clean-egress detail fallback failed: ${error.message}`);
      return null;
    }
  }
  try {
    const tier = listings.altenAccessTier || 'browser-primary';
    return await withBrowser(async (page) => {
    // Warm the browser session on the listing page first so that Cloudflare
    // challenge cookies are established before navigating to detail pages.
    await page.goto(CAREERS_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const sessionOk = await waitForListing(page, { tier });
    if (!sessionOk) throw new Error('ALTEN listing session could not be initialized for detail fetching');

    const jobs = [];
    let skipped = 0;
    for (const listing of listings) {
      // Navigate directly to the detail URL — avoids re-loading the listing page
      // for every job and eliminates fragile anchor-click logic.
      try {
        await page.goto(listing.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
        const detailOk = await waitForDetail(page, { tier });
        if (!detailOk) {
          console.warn(`  ⚠️  Detail page not ready for ${listing.href} — skipping`);
          skipped += 1;
          continue;
        }
        const job = buildAltenJobFromHtml(await page.content(), listing);
        if (!job) {
          console.warn(`  ⚠️  No Swiss canton resolved for ${listing.href} — skipping`);
          skipped += 1;
          continue;
        }
        jobs.push(job);
      } catch (err) {
        // Una challenge sul dettaglio non si aggira richiesta per richiesta:
        // si esce dalla sessione e decide il gestore esterno (egress pulito).
        if (isAntiBotChallengeError(err)) throw err;
        console.warn(`  ⚠️  Failed to fetch detail for ${listing.href}: ${err.message} — skipping`);
        try {
          const job = buildAltenJobFromHtml(
            await fetchViaAltenEgress(listing.href, `detail ${listing.href}`),
            listing,
          );
          if (job) jobs.push(job);
          else skipped += 1;
        } catch (proxyError) {
          console.warn(`  ⚠️  Clean-egress detail fallback failed for ${listing.href}: ${proxyError.message}`);
          skipped += 1;
        }
      }
    }

    if (jobs.length === 0 && listings.length === 0) {
      console.log('ℹ️  Nessun annuncio trovato per ALTEN Switzerland — non è un errore, il crawler prosegue.');
    }
    if (skipped > 0) {
      throw new Error(`Failed to fetch complete ALTEN job details (${skipped}/${listings.length} skipped)`);
    }
    return jobs;
    }, { tier });
  } catch (err) {
    const msg = err?.message || String(err);
    const isTransient = isBrowserExitError(err)
      || /listing session could not be initialized|detail batch incomplete|did not become available|net::ERR_|timeout|TimeoutError|403/i.test(msg);
    if (isTransient) {
      console.warn(`⚠️  ALTEN detail session unavailable: ${msg}`);
      try {
        console.log('🛰️  Retrying ALTEN details through clean egress...');
        return await buildJobsViaAltenEgress(listings);
      } catch (proxyError) {
        markTransientFetch(proxyError);
        console.warn(`⚠️  ALTEN clean-egress detail fallback failed: ${proxyError.message}`);
        console.log('ℹ️  Keeping existing data — no updates this run.');
        return null;
      }
    }
    throw err;
  }
}

function jobMatchKey(job = {}) {
  return extractStableJobId(job.url) || String(job.slug || '').trim().toLowerCase();
}

function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const nonTargetJobs = existing.filter((job) => !isTargetJob(job));
  const targetExisting = existing.filter(isTargetJob);
  const beforeSnapshot = snapshotJobSlugs(targetExisting);
  const existingByKey = new Map(targetExisting.map((job) => [jobMatchKey(job), job]));

  let added = 0;
  let updated = 0;
  const mergedTarget = discoveredJobs.map((job) => {
    const prev = existingByKey.get(jobMatchKey(job));
    if (!prev) {
      added += 1;
      return job;
    }
    updated += 1;
    const merged = {
      ...prev,
      ...job,
      ...mergeSourcePostingDates(prev, job),
      titleByLocale: mergeLocaleTextMap(prev.titleByLocale, job.titleByLocale, 3),
      descriptionByLocale: mergeLocaleTextMap(prev.descriptionByLocale, job.descriptionByLocale, 30, job.sourceLang),
      slugByLocale: mergeLocaleTextMap(prev.slugByLocale, job.slugByLocale, 3),
    };
    captureLostSlugs(merged, prev.slugByLocale, prev.slug, 20);
    return merged;
  });

  const allJobs = [...nonTargetJobs, ...mergedTarget];
  writeJson(DATA_JOBS, allJobs);
  writeJson(PUBLIC_JOBS, allJobs);

  const afterSnapshot = snapshotJobSlugs(mergedTarget);
  const diff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(diff, 'ALTEN Switzerland');
  writeCrawlChangeSummaryToGH(diff, 'ALTEN Switzerland');
  writeJobsSummary(mergedTarget, 'ALTEN Switzerland');
  printPublishedJobUrls(mergedTarget, 'ALTEN Switzerland');
  return { total: mergedTarget.length, added, updated, diff };
}

function updateAdapterConfig(jobs) {
  const seedMetaByUrl = {};
  for (const job of jobs) {
    seedMetaByUrl[job.url] = {
      location: job.location,
      canton: job.canton || DEFAULT_CANTON,
      company: COMPANY_NAME,
      ...mergeSourcePostingDates({}, job),
    };
  }
  writeJson(ADAPTER_PATH, {
    companyKey: COMPANY_KEY,
    companyName: COMPANY_NAME,
    companyHost: COMPANY_HOST,
    enabled: true,
    priority: 16,
    crawlerModes: ['browser', 'html'],
    seedUrls: [CAREERS_URL],
    notes: 'Dedicated ALTEN Switzerland crawler uses a real browser session to bypass Cloudflare challenge and extracts CH-wide jobs (all 26 cantons) from the ALTEN Switzerland job board, keeping only rows whose location resolves to a Swiss canton.',
    updatedAt: new Date().toISOString(),
    seedMetaByUrl,
  });
}

function validateLocales(authoritativeEmptySnapshot = false) {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_ALTEN_STRICT',
    label: 'ALTEN Switzerland',
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_alten_domain',
    failWhenNoJobs: !authoritativeEmptySnapshot,
    noJobsMessage: 'No ALTEN jobs found after dedicated crawl.',
    detectSourceLang: (text) => detectLang(text, 'en'),
  });
}

async function main() {
  if (process.env.JOBS_ALTEN_PROBE === '1') {
    // Prova a secco: nessuna scrittura, nessuna slice, nessun summary guard.
    const results = await probeAccessTiers();
    process.exitCode = results.some((row) => row.ok) ? 0 : 3;
    return;
  }
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'ALTEN Switzerland', CRAWL_STATE);
  // The crawler group marks ALTEN relay-required: a failed Google ID-token
  // step must fail this crawler loudly instead of losing its only clean-IP
  // path to the source and reporting a misleading zero-job soft exit.
  assertSourceRelayReady();
  console.log('═══════════════════════════════════════════════');
  console.log('  ALTEN Switzerland — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════');
  const listings = await discoverListings();
  if (!listings) {
    console.log('⏩ Skipping ALTEN update — site unavailable.');
    printCrawlChangeSummary({ newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0 }, 'ALTEN Switzerland');
    return;
  }
  const jobs = await buildJobs(listings);
  if (!jobs) {
    console.log('⏩ Skipping ALTEN update — detail session unavailable.');
    printCrawlChangeSummary({ newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0 }, 'ALTEN Switzerland');
    return;
  }
  copyAltenSourceEvidence(jobs, listings);
  const {
    authoritativeEmptySnapshot,
    authoritativeSnapshotVerified,
  } = evaluateAuthoritativeSnapshot(jobs, {
    validateAuthoritativeSnapshot: assertCompleteAltenSnapshot,
    allowAuthoritativeEmptySnapshot: true,
    authoritativeSnapshotScope: 'empty-only',
    companyLabel: COMPANY_NAME,
  });
  const result = mergeJobs(jobs);
  const diff = result.diff;
  updateAdapterConfig(jobs);
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });
  const refreshed = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isTargetJob);
  writeJobsSummary(refreshed, 'ALTEN Switzerland');
  printPublishedJobUrls(refreshed, 'ALTEN Switzerland');
  validateLocales(authoritativeEmptySnapshot);
  console.log(`🏢 Total ALTEN jobs: ${result.total}`);

  // Write per-crawler slice and reassemble global dataset
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isTargetJob) : [];
  await writeJobsCrawlerSliceVerified(COMPANY_KEY, _sliceJobs, {
    isTargetJob,
    skipShrinkGuard: authoritativeEmptySnapshot && authoritativeSnapshotVerified,
  });
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: 'ALTEN Switzerland',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    authoritativeEmptySnapshot,
    authoritativeSnapshotVerified,
    newCount: diff.newJobs.length,
    updatedCount: diff.updatedJobs.length,
    removedCount: diff.removedJobs.length,
    unchangedCount: diff.unchangedCount,
    durationMs: _durationMs,
    avgDurationMs: _durationMs,
    durationHistory: [_durationMs],
    newJobs: diff.newJobs.slice(0, 30),
    updatedJobs: diff.updatedJobs.slice(0, 30),
    removedJobs: diff.removedJobs.slice(0, 30),
    unchangedJobs: (diff.unchangedJobs || []).slice(0, 30),
  });
  await assembleJobsDataset();
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((error) => exitCrawlerOnError(error, 'ALTEN'));
}
