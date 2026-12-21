#!/usr/bin/env node
/**
 * Richemont job parser for the public, server-rendered careers portal.
 *
 * Read documents sequentially and render their HTML offline with Playwright.
 * Navigating to the original page would also request scripts and other
 * resources, which can exhaust the host's rate limit during detail enrichment.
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
// If the source ignores the country and page-size filters, its default
// pages contain 20 worldwide results (1,284 results would take 65 pages).
const MAX_PAGES = 100;
const MIN_REQUEST_INTERVAL_MS = 2_000;
const RATE_LIMIT_COOLDOWN_MS = 600_000;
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
  let nextRequestAt = 0;
  let requests = 0;
  let robots;
  let usedCooldown = false;

  async function requestDocument(url, interval) {
    const wait = nextRequestAt - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    nextRequestAt = Date.now() + interval;
    requests++;
    const response = await context.request.get(url, {
      maxRedirects: 0,
      maxRetries: 0,
      timeout: HTTP_TIMEOUT_MS,
    });
    try {
      const status = response.status();
      if (status === 429 && !usedCooldown) {
        usedCooldown = true;
        nextRequestAt = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        console.warn('   Richemont HTTP 429: pausing requests for 10 minutes.');
        return null;
      }
      return { status, html: status === 200 ? await response.text() : '' };
    } finally {
      await response.dispose();
    }
  }

  async function read(url, interval = MIN_REQUEST_INTERVAL_MS) {
    const response = await requestDocument(url, interval) ?? await requestDocument(url, interval);
    if (response.status === 429) {
      const error = new Error('Richemont HTTP 429 after cooldown; stopping the crawl');
      error.rateLimited = true;
      throw error;
    }
    return response;
  }

  return {
    async read(url) {
      const target = new URL(url, ORIGIN);
      if (target.origin !== ORIGIN || target.username || target.password) return { reason: 'foreign_origin' };
      if (robots === undefined) {
        const response = await read(`${ORIGIN}/robots.txt`);
        if (response.status !== 200) throw new Error(`Richemont robots.txt HTTP ${response.status}`);
        robots = response.html;
      }
      const { allowed, crawlDelayMs } = evaluateRobots(robots, target.pathname + target.search, BOT_TOKEN);
      if (!allowed) return { reason: 'robots_disallowed' };
      const { status, html } = await read(target.href, Math.max(MIN_REQUEST_INTERVAL_MS, crawlDelayMs));
      return status === 200 ? { html } : { reason: `http_${status}` };
    },
    get requests() { return requests; },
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

/** Read one page of the public listing and its pagination evidence. */
async function fetchListingPage(reader, renderedPage, url) {
  const { html, reason } = await reader.read(url);
  if (!html) return { rows: [], total: null, failed: reason || 'empty_document' };
  await renderedPage.setContent(html);
  const data = await renderedPage.evaluate(() => {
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
    const results = document.querySelector('#js-job-search-results')?.getAttribute('data-results');
    const declaredTotal = /^\d+$/.test(results || '') ? Number(results) : null;
    const summaryTotal = summary ? Number(summary[3]) : null;
    const pagination = document.querySelector('.pagination');
    const current = pagination?.querySelector('[aria-current="page"]')?.textContent.trim();
    const numberedPages = [...(pagination?.querySelectorAll('.page-link') ?? [])]
      .map(link => Number(link.textContent.trim()))
      .filter(number => Number.isInteger(number) && number > 0);
    return {
      rows,
      total: declaredTotal ?? summaryTotal,
      start: summary ? Number(summary[1]) : null,
      end: summary ? Number(summary[2]) : null,
      currentPage: /^\d+$/.test(current || '') ? Number(current) : null,
      lastVisiblePage: Math.max(0, ...numberedPages),
      nextHref: pagination?.querySelector('a[rel~="next"]')?.getAttribute('href'),
      failed: declaredTotal !== null && summaryTotal !== null && declaredTotal !== summaryTotal
        ? 'listing_total_mismatch' : null,
    };
  });

  if (!data.rows.length && data.total === null) data.failed = 'listing_selector_missing';
  return data;
}

/** Read only the vacancy's rendered article or its exact JobPosting body. */
async function fetchRichDetailFields(reader, page, url, expectedTitle) {
  try {
    const { html, reason } = await reader.read(url);
    if (!html) return { reason: reason || 'empty_document' };
    await page.setContent(html);
    const records = extractJsonLd(html, url);
    const matched = records.find(record => {
      if (normalizeSpace(record.title || '').toLowerCase() !== normalizeSpace(expectedTitle).toLowerCase()) return false;
      if (!record.urlExplicit) return records.length === 1;
      try { return new URL(record.url, url).href === new URL(url).href; } catch { return false; }
    });
    let renderedText = '';
    try {
      renderedText = await page.evaluate((selectors) => {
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
            const t = (el.innerText || '').trim();
            if (t.length >= 200) return t;
          }
        }
        return '';
      }, DETAIL_SELECTORS);
    } catch (err) {
      // A DOM extraction error does not invalidate the already parsed source
      // record. Keep the structured-data path below subject to the same exact
      // identity and body-floor checks.
      console.warn(`   ⚠️ Detail DOM extraction error on ${url}: ${err?.message || err}`);
    }
    const renderedDescription = normalizeDescriptionSpace(String(renderedText).replace(/\u00a0/g, ' '));
    const structuredDescription = normalizeDescriptionSpace(String(matched?.description || '').replace(/\u00a0/g, ' '));
    if (renderedDescription.length >= MIN_DETAIL_DESCRIPTION_LEN && meetsSourceBodyFloor(renderedDescription)) {
      return { description: renderedDescription, ...mergeSourcePostingDates({}, matched) };
    }
    if (meetsSourceBodyFloor(structuredDescription)) {
      return { description: structuredDescription, ...mergeSourcePostingDates({}, matched) };
    }
    return { reason: renderedDescription || structuredDescription ? 'body_below_floor' : 'vacancy_body_missing' };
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
  for (const row of rows) {
    const site = sites.get(row.location) || { withBody: 0, rejected: 0 };
    sites.set(row.location, site);
    const detail = await fetchRichDetailFields(reader, page, row.url, row.title);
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
  console.log(`   Richemont detail rejections: ${JSON.stringify(reasons)}`);
  console.log(`   Richemont details by site: ${JSON.stringify(Object.fromEntries(sites))}`);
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
    const context = await browser.newContext({ userAgent: USER_AGENT, javaScriptEnabled: false, serviceWorkers: 'block' });
    // Document HTTP uses context.request. Rendering its HTML must issue zero network requests.
    await context.route('**/*', route => route.abort());
    const renderedPage = await context.newPage();
    reader = createDocumentReader(context);
    const seenIds = new Set();
    const rows = [];
    let totalLabel = null;
    let url = LISTING_URL;
    let paginationComplete = false;

    for (let page = 1; page <= MAX_PAGES; page++) {
      let listing;
      try {
        listing = await fetchListingPage(reader, renderedPage, url);
        if (/^http_5\d\d$/.test(listing.failed || '')) {
          listing = await fetchListingPage(reader, renderedPage, url);
        }
      } catch (error) {
        throw listingSnapshotFailure(error.message, rows.length);
      }
      const { rows: pageRows, total, failed, start, end, currentPage, lastVisiblePage, nextHref } = listing;
      if (failed) {
        throw listingSnapshotFailure(`Richemont listing page ${page} failed (${failed})`, rows.length);
      }
      if (total !== null && totalLabel !== null && totalLabel !== total) {
        throw listingSnapshotFailure(`Richemont listing total changed (${totalLabel} → ${total})`, rows.length);
      }
      totalLabel ??= total;

      if ((currentPage != null && currentPage !== page)
        || (pageRows.length && start != null && (start !== seenIds.size + 1 || end !== seenIds.size + pageRows.length))) {
        throw listingSnapshotFailure(`Richemont listing page ${page} did not advance to the requested range`, rows.length);
      }

      // Count every card for completeness. Enrich only cards whose explicit
      // listing country is Switzerland, even if the source ignored its filter.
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
        if (country === 'CH') {
          const detailUrl = href.startsWith('http') ? href : `${ORIGIN}${href.startsWith('/') ? '' : '/'}${href}`;
          rows.push({ ...row, id, url: detailUrl });
        }
      }
      console.log(`   Richemont listing page ${page}: ${seenIds.size}/${totalLabel ?? '?'} cards, ${rows.length} Swiss`);

      if (totalLabel !== null && seenIds.size > totalLabel) {
        throw listingSnapshotFailure(`Richemont listing exceeded its declared total (${seenIds.size} > ${totalLabel})`, rows.length);
      }
      if (!nextHref) {
        const missingPage = lastVisiblePage > page;
        const totalMatches = totalLabel === null ? currentPage === page && pageRows.length > 0 : seenIds.size === totalLabel;
        if (missingPage || !totalMatches) {
          throw listingSnapshotFailure(`Richemont listing ended without complete coverage (${seenIds.size}/${totalLabel ?? '?'})`, rows.length);
        }
        paginationComplete = true;
        break;
      }

      const nextUrl = URL.parse(nextHref, url);
      if (!pageRows.length || seenIds.size === totalLabel || nextUrl?.origin !== ORIGIN
        || nextUrl.pathname !== new URL(CAREER_BASE).pathname || nextUrl.searchParams.get('page') !== String(page + 1)) {
        throw listingSnapshotFailure(`Richemont listing page ${page} has an inconsistent next link`, rows.length);
      }
      nextUrl.hash = '';
      url = nextUrl.href;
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
      let detail;
      try {
        detail = await enrichRowsWithDetail(reader, renderedPage, rows);
      } catch (error) {
        throw listingSnapshotFailure(error.message, rows.length);
      }
      if (detail.dropped > 0) {
        throw detailSnapshotFailure(detail.candidates, detail.dropped);
      }
    }

    return rows;
  } finally {
    if (reader) console.log(`   Richemont HTTP requests (${new URL(ORIGIN).hostname}): ${reader.requests}`);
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
  console.log(`🔍 Fetching Richemont jobs via server-rendered HTML`);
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
