#!/usr/bin/env node
/**
 * Richemont job parser for the public careers portal. Load the Swiss listing
 * in Playwright and prefer a document GET for each vacancy's own body.
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllRichemontJobs()  — Fetch and parse all jobs
 *   - isRichemontJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()        — Validate URLs belong to this company
 *   - slugify() / stripHtml()  — Re-exported from crawler-template.mjs
 */
import { extractJsonLd } from './prospector/extract.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, normalizeDescriptionSpace, normalizeDescriptionBullets } from './crawler-template.mjs';
import { inferSwissTargetCanton, inferAnyCanton } from './target-swiss-locations.mjs';
import { createVacancyLocationBatch, resolveVacancyCanton } from './vacancy-canton.mjs';
import { createBrowser, closeAll } from './ats-clients/playwright-runtime.mjs';
import { evaluateRobots } from './antibot-fetch.mjs';
import { VacancyLocationError } from './vacancy-location-exclusion.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const RICHEMONT_KEY = 'richemont';
export const RICHEMONT_COMPANY_NAME = 'Richemont';
export const RICHEMONT_COMPANY_DOMAIN = 'richemont.com';

const CAREER_BASE = 'https://careers.richemont.com/en/jobs/';
const LISTING_URL = `${CAREER_BASE}?country=Switzerland&pagesize=50`;

const ORIGIN = new URL(CAREER_BASE).origin;
const BOT_TOKEN = 'FrontaliereTicino-Bot';
const USER_AGENT = `${BOT_TOKEN}/1.0 (+https://frontaliereticino.ch/bot)`;
// The listing's country and page filters require the browser profile used by
// the original crawler. Keep the descriptive agent on document GETs.
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const PAGE_SIZE = 50;
const MAX_PAGES = 20;
const MIN_REQUEST_INTERVAL_MS = 2_000;
const HTTP_TIMEOUT_MS = 30_000;
const MIN_DETAIL_DESCRIPTION_LEN = 200;
// `.job-detail .cms-content` is the vacancy article. `.job-detail` itself
// also wraps the "Similar Jobs" sidebar (`aside.sidebar` / `.related-jobs`):
// reading it whole published other postings' titles, "Save" buttons and
// locations at the end of 170/174 descriptions (audit run 36528331656).
// The article fallback is still scoped to the detail wrapper. A whole
// layout container can contain enough unrelated text to pass the body floor.
const DETAIL_SELECTORS = ['.job-detail .cms-content', '.job-detail article'];

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Richemont's brand portfolio — used to match jobs whose `company` field
 * carries the Maison name rather than "Richemont". Keep in sync with
 * https://www.richemont.com/en/home/our-maisons/.
 */
const RICHEMONT_MAISONS = [
  'cartier', 'van cleef', 'iwc', 'jaeger-lecoultre', 'jaeger lecoultre',
  'panerai', 'piaget', 'vacheron constantin', 'a. lange', 'a.lange',
  'baume & mercier', 'baume mercier', 'montblanc', 'roger dubuis',
  'chloé', 'chloe', 'alaia', 'alaïa', 'dunhill', 'peter millar', 'purdey',
  'delvaux', 'serapian', 'gianvito rossi', 'donzé baume', 'donze baume',
  'time vallée', 'time vallee', 'watchfinder', 'net-a-porter',
];

/**
 * Check if a job belongs to Richemont or one of its Maisons.
 */
export function isRichemontJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  if (
    key === RICHEMONT_KEY ||
    key.startsWith('richemont') ||
    company.includes('richemont')
  ) return true;

  if (url.includes('richemont.com')) return true;

  return RICHEMONT_MAISONS.some((m) => company.includes(m));
}

/**
 * Validate that a URL belongs to Richemont's careers surface or the
 * Workday tenant that backs some Maisons.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'richemont.com' ||
      host.endsWith('.richemont.com') ||
      host.endsWith('.myworkdayjobs.com') // richemont.wd3.myworkdayjobs.com
    );
  } catch {
    return false;
  }
}

/* ── Category / Experience / Employment detection ──────────── */

function detectCategory(title = '', department = '') {
  const t = `${normalize(title)} ${normalize(department)}`;
  if (/\b(ingegner|engineer|engineering|entwickl)\b/.test(t)) return 'Ingegneria';
  if (/\b(qualit|qa|qc|quality)\b/.test(t)) return 'Qualità';
  if (/\b(manufactur|production|atelier|polissage|emaill|reglag|reglage|regleur|controleur|emailleur)\b/.test(t)) return 'Produzione';
  if (/\b(supply.?chain|logist|magazz|warehouse|procurement|sourcing)\b/.test(t)) return 'Logistica';
  if (/\b(commercial|sales|vendita|retail|store|boutique)\b/.test(t)) return 'Commerciale';
  if (/\b(market|kommunik|comunicaz|communication|brand|pr)\b/.test(t)) return 'Marketing';
  if (/\b(hr|human|risorse|personal|talent|recruit)\b/.test(t)) return 'Risorse Umane';
  if (/\b(it|software|develop|programm|data|cyber|cloud|devops|technology)\b/.test(t)) return 'IT';
  if (/\b(finance|financ|tax|account|comptab)\b/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht|juridique|compliance|regulatory)\b/.test(t)) return 'Legale';
  if (/\b(design|creative|visual|merch)\b/.test(t)) return 'Design';
  return 'Lusso / Orologeria';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stage|stagiair|intern|apprendist|lehrling|lernend|apprenti|trainee|graduate)\b/.test(t)) return 'intern';
  if (/\b(junior|jr)\b/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|directrice|chef|verantwort|responsab|manager|principal|chief)\b/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(title = '', department = '') {
  const t = `${normalize(title)} ${normalize(department)}`;
  if (/\b(intern|stage|stagiair|praktik|trainee)\b/.test(t)) return 'INTERN';
  if (/\b(temporary|tempor|befristet|fixed.?term|cdd|contract|interim)\b/.test(t)) return 'CONTRACTOR';
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)\b/.test(t)) return 'PART_TIME';
  return 'FULL_TIME';
}

/* ── Playwright DOM extraction ─────────────────────────────── */

function createDocumentReader(context) {
  const requests = {};
  const blocked = {};
  const uselessResources = new Set(['image', 'font', 'media']);
  let lastRequestAt = -Infinity;
  let requestSlots = Promise.resolve();
  let rateLimits = 0;
  let robots;

  function count(bucket, url) {
    const host = new URL(url).hostname;
    bucket[host] = (bucket[host] || 0) + 1;
  }

  function recordRateLimit(status) {
    if (status !== 429) return;
    rateLimits++;
  }

  function reserveRequestSlot(interval, isOpen = () => true) {
    // Serialize starts without holding the slot for the full HTTP response.
    const reserved = requestSlots.then(async () => {
      while (isOpen() && rateLimits === 0) {
        const wait = lastRequestAt + interval - performance.now();
        if (wait <= 0) {
          lastRequestAt = performance.now();
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, Math.ceil(wait)));
      }
      return false;
    });
    requestSlots = reserved.then(() => {});
    return reserved;
  }

  function rateLimitFailure() {
    const error = new Error('Richemont HTTP 429; stopping the crawl');
    error.rateLimited = true;
    return error;
  }

  async function get(url, interval = MIN_REQUEST_INTERVAL_MS) {
    if (!await reserveRequestSlot(interval)) throw rateLimitFailure();
    count(requests, url);
    const response = await context.request.get(url, {
      headers: { 'User-Agent': USER_AGENT },
      maxRedirects: 0,
      maxRetries: 0,
      timeout: HTTP_TIMEOUT_MS,
    });
    try {
      const status = response.status();
      recordRateLimit(status);
      if (rateLimits > 0) throw rateLimitFailure();
      return status === 200 ? { html: await response.text() } : { reason: `http_${status}` };
    } finally {
      await response.dispose();
    }
  }

  async function policy(url) {
    const target = new URL(url, ORIGIN);
    if (target.origin !== ORIGIN || target.username || target.password) return { reason: 'foreign_origin' };
    if (robots === undefined) {
      const { html, reason } = await get(`${ORIGIN}/robots.txt`);
      if (html === undefined) throw new Error(`Richemont robots.txt ${reason}`);
      robots = html;
    }
    const { allowed, crawlDelayMs } = evaluateRobots(robots, target.pathname + target.search, BOT_TOKEN);
    if (!allowed) return { reason: 'robots_disallowed' };
    return { target, interval: Math.max(MIN_REQUEST_INTERVAL_MS, crawlDelayMs) };
  }

  return {
    async read(url) {
      const { reason, target, interval } = await policy(url);
      return reason ? { reason } : get(target.href, interval);
    },

    async render(url, extract) {
      const { reason, target, interval } = await policy(url);
      if (reason) return { reason };
      const page = await context.newPage();
      let pageOpen = true;
      try {
        page.on('response', response => {
          if (new URL(response.url()).origin === ORIGIN) recordRateLimit(response.status());
        });
        await page.route('**/*', async route => {
          const request = route.request();
          const resource = new URL(request.url());
          if (resource.origin !== ORIGIN || uselessResources.has(request.resourceType())
            || !evaluateRobots(robots, resource.pathname + resource.search, BOT_TOKEN).allowed
            || !await reserveRequestSlot(interval, () => pageOpen)) {
            count(blocked, request.url());
            if (pageOpen) await route.abort();
            return;
          }
          if (!pageOpen) return;
          count(requests, request.url());
          await route.continue();
        });
        const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: HTTP_TIMEOUT_MS });
        const status = response?.status();
        if (rateLimits > 0) throw rateLimitFailure();
        if (status !== 200) return { reason: `http_${status ?? 'unknown'}` };
        return { data: await extract(page) };
      } finally {
        pageOpen = false;
        await page.close();
        if (rateLimits > 0) throw rateLimitFailure();
      }
    },

    summary() {
      return { requests, blocked, rateLimits };
    },
  };
}

/**
 * Build the source-extraction error understood by the standard crawler
 * pipeline. A listing page is the source's authoritative snapshot boundary:
 * publishing the pages collected before a failed page would retire live jobs
 * simply because one pagination request was unavailable.
 */
function listingSnapshotFailure(message, discoveredCount = 0) {
  const error = new Error(message);
  error.specListingFailure = true;
  if (Number.isInteger(discoveredCount)) error.specDiscoveredCount = discoveredCount;
  return error;
}

/**
 * Build the standard detail-snapshot error for an incomplete enrichment pass.
 * A listing row without its own readable body is not proof that the vacancy
 * disappeared; returning the other rows would make the shared merge retire it.
 */
function detailSnapshotFailure(candidates, dropped) {
  const parsed = Math.max(0, candidates - dropped);
  const error = new Error(
    `Richemont detail snapshot incomplete: parsed ${parsed}/${candidates}; refusing partial publication.`,
  );
  error.specDetailDrop = { candidates, gone: 0, rejected: dropped };
  error.specDiscoveredCount = candidates;
  return error;
}

/** Read one rendered page of the public Swiss listing. */
async function fetchListingPage(reader, url) {
  const { data, reason } = await reader.render(url, async page => {
    await page.waitForSelector('div.card.card-job', { timeout: HTTP_TIMEOUT_MS, state: 'attached' });
    // The initial HTML can show worldwide cards while the listing renders.
    // Give the browser a chance to apply the filter before validating coverage.
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('div.card.card-job')];
      return cards.length > 0 && cards.every(card => /,\s*CH$/i.test(
        card.querySelector('.job-meta li:last-child')?.textContent.trim() || '',
      ));
    }, null, { timeout: HTTP_TIMEOUT_MS }).catch(() => {});
    return page.evaluate(() => {
      const cards = [...document.querySelectorAll('div.card.card-job')];
      const rows = cards.map((card) => {
        const id = card.getAttribute('data-id') || '';
        const a = card.querySelector('a.stretched-link, .card-title a');
        const titleEl = card.querySelector('.card-title');
        const metas = [...card.querySelectorAll('ul.job-meta li, .job-meta li')]
          .map((li) => (li.textContent || '').trim());
        return {
          id,
          title: (titleEl?.textContent || a?.textContent || '').trim(),
          href: a?.getAttribute('href') || '',
          brand: card.querySelector('[data-brand]')?.getAttribute('data-brand') || metas[0] || '',
          maison: metas[0] || '',
          department: metas[1] || '',
          location: metas[2] || '',
        };
      });
      const summary = document.body.innerText.match(/Displaying\s+(\d+)\s+to\s+(\d+)\s+of\s+(\d+)\s+matching\s+jobs/i);
      return {
        rows,
        total: summary ? Number(summary[3]) : null,
        start: summary ? Number(summary[1]) : null,
        end: summary ? Number(summary[2]) : null,
      };
    });
  });
  return data ?? { rows: [], total: null, failed: reason };
}

async function extractDetailBody(page, html, url, expectedTitle) {
  const records = extractJsonLd(html, url);
  const matched = records.find(record => {
    if (normalizeSpace(record.title || '').toLowerCase() !== normalizeSpace(expectedTitle).toLowerCase()) return false;
    if (!record.urlExplicit) return records.length === 1;
    try { return new URL(record.url, url).href === new URL(url).href; } catch { return false; }
  });
  let renderedText = null;
  try {
    renderedText = await page.evaluate((selectors) => {
      let articleText = null;
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el) {
          // Page chrome that sits inside the job container: the related-jobs
          // sidebar and its "Save" buttons. The page is discarded after this
          // read, so editing its live DOM is safe.
          el.querySelectorAll('aside, .related-jobs, .sidebar, button, form, script, style')
            .forEach((node) => node.remove());
          // innerText keeps the line structure but not list markers: mark
          // each item so the lists survive as "• " lines.
          el.querySelectorAll('li').forEach((li) => {
            li.insertBefore(document.createTextNode('• '), li.firstChild);
          });
          articleText = (el.innerText || '').trim();
          if (articleText.length >= 200) return articleText;
        }
      }
      return articleText;
    }, DETAIL_SELECTORS);
  } catch (err) {
    // A DOM extraction error does not invalidate the already parsed source
    // record. Keep the structured-data path below subject to the same exact
    // identity and body-floor checks.
    console.warn(`   ⚠️ Detail DOM extraction error on ${url}: ${err?.message || err}`);
  }
  const renderedDescription = normalizeDescriptionSpace(String(renderedText ?? '').replace(/\u00a0/g, ' '));
  const structuredDescription = normalizeDescriptionSpace(String(matched?.description || '').replace(/\u00a0/g, ' '));
  if (renderedDescription.length >= MIN_DETAIL_DESCRIPTION_LEN && meetsSourceBodyFloor(renderedDescription)) {
    return { description: renderedDescription, ...mergeSourcePostingDates({}, matched) };
  }
  if (meetsSourceBodyFloor(structuredDescription)) {
    return { description: structuredDescription, ...mergeSourcePostingDates({}, matched) };
  }
  return { reason: renderedText !== null || matched ? 'body_below_floor' : 'vacancy_body_missing' };
}

/** Prefer the document GET, then use the browser if the GET body fails the source floor. */
async function fetchRichDetailFields(reader, offlinePage, url, expectedTitle) {
  try {
    const document = await reader.read(url);
    if (document.html) {
      await offlinePage.setContent(document.html);
      const detail = await extractDetailBody(offlinePage, document.html, url, expectedTitle);
      if (detail.reason !== 'vacancy_body_missing' && detail.reason !== 'body_below_floor') return detail;
    } else if (!['http_403', 'http_301', 'http_302', 'http_307', 'http_308'].includes(document.reason)) {
      return { reason: document.reason || 'empty_document' };
    }

    const rendered = await reader.render(url, async page => {
      await page.waitForSelector(`${DETAIL_SELECTORS.join(', ')}, script[type="application/ld+json"]`, {
        timeout: HTTP_TIMEOUT_MS, state: 'attached',
      }).catch(() => {});
      return extractDetailBody(page, await page.content(), url, expectedTitle);
    });
    return rendered.data ?? { reason: rendered.reason };
  } catch (err) {
    if (err.rateLimited) throw err;
    console.warn(`   ⚠️ Detail fetch error on ${url}: ${err?.message || err}`);
    return { reason: 'detail_read_error' };
  }
}

/**
 * Second-pass enrichment: walk each listing row and attach the actual
 * job description scraped from its detail page. Fail-soft per row.
 *
 * Mutates rows in place: sets `row.detailText` (string, may be empty).
 */
async function enrichRowsWithDetail(reader, page, rows) {
  const reasons = {};
  const sites = new Map();
  let dropped = 0;
  let requested = 0;
  try {
    for (const row of rows) {
      const site = sites.get(row.location) || { withBody: 0, rejected: 0 };
      sites.set(row.location, site);
      requested++;
      let detail;
      try {
        detail = await fetchRichDetailFields(reader, page, row.url, row.title);
      } catch (error) {
        if (error.rateLimited) {
          site.rejected++;
          reasons.http_429 = (reasons.http_429 || 0) + 1;
        }
        throw error;
      }
      if (detail.reason) {
        dropped++;
        site.rejected++;
        reasons[detail.reason] = (reasons[detail.reason] || 0) + 1;
      } else {
        site.withBody++;
        row.detailText = detail.description;
        Object.assign(row, mergeSourcePostingDates({}, detail));
      }
    }
  } finally {
    console.log(`   Richemont details requested: ${requested}/${rows.length}`);
    console.log(`   Richemont detail rejections: ${JSON.stringify(reasons)}`);
    console.log(`   Richemont details by site: ${JSON.stringify(Object.fromEntries(sites))}`);
  }
  return { candidates: rows.length, dropped };
}

/**
 * Build the job description body. Pure function — exported so unit
 * tests can verify the rich-vs-template choice without spinning up
 * Playwright.
 *
 * When detail-page scraping yielded a body that meets the shared 50-word
 * floor (source-body-floor.mjs), return that; otherwise return ''. Only the posting's own text is
 * published (issue 5253): the card-field template ("{title} Maison: …
 * Open position at Compagnie Financière Richemont …") that used to stand in
 * for a missing body is gone, and the caller does not publish such a row.
 */
export function buildJobDescription({
  detailText = '',
  title = '',
  maison = '',
  department = '',
  locationText = '',
} = {}) {
  // Keep the vacancy's line structure (paragraphs, "• " list items): the
  // former whole-body space collapse published 144/174 postings as one
  // run-on paragraph (audit: no-structured-content).
  const rich = normalizeDescriptionBullets(normalizeDescriptionSpace(String(detailText || '').replace(/\u00a0/g, ' ')));
  return meetsSourceBodyFloor(rich) ? rich : '';
}

/**
 * Source language of a posting: detected on the detail body when one was
 * read (≥ MIN_DETAIL_DESCRIPTION_LEN), on the title otherwise.
 *
 * @param {{ detailText?: string, title?: string }} input
 * @returns {string}
 */
export function detectRichemontSourceLang({ detailText = '', title = '' } = {}) {
  const body = normalizeSpace(detailText);
  return detectLang(body.length >= MIN_DETAIL_DESCRIPTION_LEN ? body : title, 'en');
}

/**
 * Prove complete coverage of the Swiss listing before reading its details.
 */
async function discoverAllRows() {
  let browser;
  let reader;
  try {
    browser = await createBrowser();
    const context = await browser.newContext({
      userAgent: BROWSER_USER_AGENT,
      locale: 'it-CH',
      timezoneId: 'Europe/Zurich',
      serviceWorkers: 'block',
    });
    reader = createDocumentReader(context);
    const seenIds = new Set();
    const rows = [];
    let totalLabel = null;
    let paginationComplete = false;

    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = page === 1 ? LISTING_URL : `${LISTING_URL}&page=${page}`;
      let listing;
      try {
        listing = await fetchListingPage(reader, url);
        if (/^http_5\d\d$/.test(listing.failed || '')) {
          listing = await fetchListingPage(reader, url);
        }
      } catch (error) {
        throw listingSnapshotFailure(error.message, rows.length);
      }
      const { rows: pageRows, total, failed, start, end } = listing;
      if (failed) {
        throw listingSnapshotFailure(`Richemont listing page ${page} failed (${failed})`, rows.length);
      }
      if (total !== null && totalLabel !== null && totalLabel !== total) {
        throw listingSnapshotFailure(`Richemont listing total changed (${totalLabel} → ${total})`, rows.length);
      }
      totalLabel ??= total;

      if (pageRows.length && start != null && (start !== seenIds.size + 1 || end !== seenIds.size + pageRows.length)) {
        throw listingSnapshotFailure(`Richemont listing page ${page} did not advance to the requested range`, rows.length);
      }

      const swissCards = pageRows.filter(row => /,\s*CH$/i.test(row.location)).length;
      console.log(`   Richemont browser page ${page}: ${swissCards}/${pageRows.length} cards marked CH; declared total ${total ?? 'unknown'}`);

      // The declared total must apply to the Swiss listing itself.
      for (const row of pageRows) {
        const href = String(row.href || '');
        const id = row.id || (href.match(/jobs\/(jr\d+)/i) || [])[1];
        const country = row.location?.match(/,\s*([A-Z]{2})$/i)?.[1]?.toUpperCase();
        if (!id || !href || !String(row.title || '').trim() || !country) {
          throw listingSnapshotFailure(`Richemont listing page ${page} has a card without ID, URL, title or country`, rows.length);
        }
        if (seenIds.has(id)) {
          throw listingSnapshotFailure(`Richemont listing page ${page} repeated a vacancy before coverage was complete`, rows.length);
        }
        seenIds.add(id);
        if (country !== 'CH') {
          throw listingSnapshotFailure(`Richemont browser listing page ${page} did not honour the Switzerland filter`, rows.length);
        }
        const detailUrl = href.startsWith('http') ? href : `${ORIGIN}${href.startsWith('/') ? '' : '/'}${href}`;
        rows.push({ ...row, id, url: detailUrl });
      }
      console.log(`   Richemont listing page ${page}: ${seenIds.size}/${totalLabel ?? '?'} cards, ${rows.length} Swiss`);

      if (totalLabel !== null && seenIds.size > totalLabel) {
        throw listingSnapshotFailure(`Richemont listing exceeded its declared total (${seenIds.size} > ${totalLabel})`, rows.length);
      }
      if (seenIds.size === totalLabel || pageRows.length < PAGE_SIZE) {
        if (totalLabel !== null && seenIds.size !== totalLabel) {
          throw listingSnapshotFailure(`Richemont listing ended without complete coverage (${seenIds.size}/${totalLabel})`, rows.length);
        }
        if (!pageRows.length && totalLabel === null) {
          throw listingSnapshotFailure(`Richemont listing page ${page} has no verifiable results`, rows.length);
        }
        paginationComplete = true;
        break;
      }
    }

    if (!paginationComplete) {
      throw listingSnapshotFailure(
        `Richemont listing pagination reached the ${MAX_PAGES}-page safety cap without verified completion`,
        rows.length,
      );
    }
    console.log(`   Richemont complete listing: ${rows.length} Swiss vacancies from ${seenIds.size} cards`);

    // Enrich the proven Swiss snapshot in the same sequential request stream.
    if (rows.length) {
      const offline = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
      const offlinePage = await offline.newPage();
      await offlinePage.route('**/*', route => route.abort());
      let detail;
      try {
        detail = await enrichRowsWithDetail(reader, offlinePage, rows);
      } catch (error) {
        throw listingSnapshotFailure(error.message, rows.length);
      }
      if (detail.dropped > 0) {
        throw detailSnapshotFailure(detail.candidates, detail.dropped);
      }
    }

    return rows;
  } finally {
    if (reader) console.log(`   Richemont HTTP by host: ${JSON.stringify(reader.summary())}`);
    await closeAll(browser);
  }
}

/* ── Fetch + Parse ─────────────────────────────────────────── */

/**
 * Fetch all Richemont jobs from the public careers portal.
 *
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllRichemontJobs() {
  console.log(`🔍 Fetching Richemont jobs via browser listing and document details`);
  console.log(`   Source: ${LISTING_URL}\n`);

  let rows;
  try {
    rows = await discoverAllRows();
  } catch (err) {
    console.error(`❌ Richemont Playwright discovery failed: ${err?.message || err}`);
    throw err;
  }

  console.log(`  📋 Total Swiss-located rows discovered: ${rows.length}`);

  if (rows.length === 0) {
    console.warn('⚠️ No Richemont job rows found.');
    return [];
  }

  const locations = createVacancyLocationBatch('richemont');
  const jobs = [];
  let withoutBody = 0;
  for (const row of rows) {
    const title = normalizeSpace(row.title);
    if (!title || title.length < 3) continue;

    const maison = normalizeSpace(row.maison || row.brand || 'Richemont');
    const department = normalizeSpace(row.department || '');
    const locationText = normalizeSpace(row.location || '');
    // Location format observed: "Le Sentier, CH" or "Genève, CH"
    const city = (locationText.split(',')[0] || '').trim();
    const canton = locations.resolve(row.id || row.href, () => {
      const resolved = resolveVacancyCanton(city, {
        inferCanton: value => inferSwissTargetCanton(value) || inferAnyCanton(value),
      });
      if (!resolved) throw new VacancyLocationError(row.id, 'unverifiable', { sourceLocation: locationText });
      return resolved;
    });
    if (canton === undefined) continue;

    const path = row.url;
    const description = buildJobDescription({
      detailText: row.detailText || '',
      title,
      maison,
      department,
      locationText,
    });
    if (!description) {
      withoutBody += 1;
      continue;
    }
    // Language of the vacancy body, not of its title: Richemont titles are
    // often English on French/German postings. The title decides only when
    // no detail body was read.
    const sourceLang = detectRichemontSourceLang({ detailText: row.detailText || '', title });
    const jobSlug = slugify(`${title} richemont ${city || 'switzerland'}`);
    const urlHash = createHash('sha1').update(path).digest('hex').slice(0, 12);

    const job = {
      id: `richemont-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: maison && maison !== 'Richemont' ? maison : RICHEMONT_COMPANY_NAME,
      companyKey: RICHEMONT_KEY,
      companyDomain: RICHEMONT_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location: city,
      canton,
      url: path,
      source: 'Richemont Dedicated Parser (Playwright)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: city,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title, department),
      contract: detectEmploymentType(title, department) === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType: detectEmploymentType(title, department),
      experienceLevel: detectExperienceLevel(title),
      sector: 'Lusso / Orologeria',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates({}, row),
      applyUrl: path,
      jobReqId: row.id || null,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  if (withoutBody > 0) {
    console.log(`  ⏭️ ${withoutBody} row(s) without a readable vacancy body — not published.`);
  }
  console.log(`\n📋 Total Richemont jobs discovered: ${jobs.length}`);
  return locations.finish(jobs);
}
