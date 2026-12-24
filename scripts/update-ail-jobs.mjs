#!/usr/bin/env node
import { readJsonFile } from './lib/read-large-json.mjs';
/**
 * Dedicated AIL SA (Aziende Industriali di Lugano) crawler runner.
 *
 * Source:
 *   https://www.ail.ch/AIL/risorse-umane/offerte-di-lavoro.html
 *
 * The AIL careers page loads job listings via an AJAX endpoint:
 *   /AIL/risorse-umane/offerte-di-lavoro/content/0.html?ajax=true
 *
 * Each job listing has a PDF download link with the full job description.
 * There is no dedicated detail HTML page — all info is in the PDF.
 *
 * Discovery flow:
 *   1. Fetch the AJAX endpoint for job listing HTML
 *   2. Parse job articles: title, dates, PDF UUID, apply URL
 *   3. Download and extract text from each job's PDF
 *   4. Build job objects with PDF-backed descriptions
 *   5. Merge into data/jobs.json (add new, update existing, prune stale)
 *   6. Run the base crawler for AI localization (4 locales)
 *   7. Post-process: fix company name, location, canton
 *   8. Validate locale coverage across IT/EN/DE/FR
 *
 * NOTE: AIL can return an explicit no-openings marker inside a nested
 * `.inner-title` block (no <article class="job-position"> blocks). Only that
 * exact source-owned marker is an authoritative empty snapshot; unknown empty
 * responses remain fail-closed as selector misses.
 */
import { sourcePostingDateFields, mergeSourcePostingDates } from './lib/source-posting-date.mjs';
import { getCompanyDefaults } from './lib/crawler-location-config.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  snapshotJobSlugs,
  computeCrawlDiff,
  printCrawlChangeSummary,
  writeCrawlChangeSummaryToGH,
  setCrawlerStartTime,
  getCrawlerElapsedMs,
} from './jobs-url-helper.mjs';
import {
  writeJobsCrawlerSlice,
  writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard,
  assembleJobsDataset,
  readExistingCrawlerJobs,
} from './assemble-jobs-dataset.mjs';
import {
  runDedicatedBaseCrawler,
  translateMissingJobLocales,
  validateDedicatedLocaleCoverage,
  mergeLocaleTextMap,
} from './lib/dedicated-crawler-common.mjs';
import {
  buildPdfBackedDescription,
  extractPdfJobContentFromUrl,
} from './lib/pdf-job-content.mjs';
import {
  dropFabricatedLocaleText,
  dropTranslationsOfFabricatedSource,
  sourceLocaleDescription,
} from './lib/source-locale-description.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { exitCrawlerOnError } from './lib/crawler-template.mjs';
import { writeJsonAtomic } from './lib/atomic-write-json.mjs';
import { crawlerScratchPathFor } from './lib/crawler-scratch-path.mjs';
import { truncateSlugAtWordBoundary } from './lib/slug-truncate.mjs';
import { rewritePreparedStoredJobs } from './lib/stored-jobs-soft-exit.mjs';

/* ── Constants ─────────────────────────────────────────────── */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const COMPANY_KEY = 'ail-lugano';
const HQ = getCompanyDefaults(COMPANY_KEY);
// Per-crawler-scoped scratch path — matches what runDedicatedBaseCrawler
// defaults to internally for a single-key run, so this script's own
// pre/post-crawl reads see the shared engine's actual output instead of the
// gitignored, CI-absent, cross-process-racy shared data/jobs.json (bug class
// of #3775/#3768).
const DATA_JOBS = crawlerScratchPathFor(COMPANY_KEY);
const PUBLIC_JOBS = `${DATA_JOBS}.public.json`;
const ADAPTERS_DIR = path.resolve(ROOT, 'data', 'jobs-crawler-adapters', 'adapters');
const COMPANY_NAME = 'Aziende Industriali di Lugano (AIL) SA';
const COMPANY_HOST = 'ail.ch';
const CAREERS_URL =
  'https://www.ail.ch/AIL/risorse-umane/offerte-di-lavoro.html';
const AJAX_URL =
  'https://www.ail.ch/AIL/risorse-umane/offerte-di-lavoro/content/0.html?ajax=true';
const BASE_URL = 'https://www.ail.ch';
const LOCALES = ['it', 'en', 'de', 'fr'];
const AIL_EMPTY_SOURCE_RE =
  /^al momento\s+non ci sono\s+posizioni\s+aperte(?:[.!?]|,\s+inoltraci qui il tuo dossier di candidatura spontanea[.!]?)?$/i;
const SUMMARY_COUNTS = {
  discovered: null,
  parsed: null,
  lastFetchOutcome: null,
  abortKind: null,
  authoritativeEmptySnapshot: false,
};

/* ── Helpers ───────────────────────────────────────────────── */
function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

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

function decodeHtmlEntities(value = '') {
  return String(value || '')
    .replace(/&#0*38;|&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&agrave;/gi, 'à')
    .replace(/&egrave;/gi, 'è')
    .replace(/&igrave;/gi, 'ì')
    .replace(/&ograve;/gi, 'ò')
    .replace(/&ugrave;/gi, 'ù')
    .replace(/&rsquo;/gi, '\u2019')
    .replace(/&lsquo;/gi, '\u2018')
    .replace(/&rdquo;/gi, '\u201D')
    .replace(/&ldquo;/gi, '\u201C')
    .replace(/&ndash;/gi, '\u2013')
    .replace(/&mdash;/gi, '\u2014')
    .replace(/&nbsp;/gi, ' ')
    .trim();
}

function isTargetJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = String(job?.url || '').toLowerCase();

  return (
    key === COMPANY_KEY ||
    key === 'aziende-industriali-di-lugano-ail-sa' ||
    key.startsWith('ail-lugano') ||
    (company.includes('industriali') && company.includes('lugano')) ||
    (company.includes('ail') && company.includes('lugano')) ||
    url.includes('ail.ch/downloadJobPosition')
  );
}

function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'ail.ch' || host === 'www.ail.ch';
  } catch {
    return false;
  }
}

/* ── Date parsing ──────────────────────────────────────────── */
const ITALIAN_MONTHS = {
  gennaio: '01', febbraio: '02', marzo: '03', aprile: '04',
  maggio: '05', giugno: '06', luglio: '07', agosto: '08',
  settembre: '09', ottobre: '10', novembre: '11', dicembre: '12',
};

function parseItalianDate(dateStr = '') {
  // Format: "25 febbraio 2026"
  const m = dateStr.match(/(\d{1,2})\s+(\w+)\s+(\d{4})/);
  if (!m) return '';
  const day = m[1].padStart(2, '0');
  const month = ITALIAN_MONTHS[m[2].toLowerCase()];
  const year = m[3];
  if (!month) return '';
  return `${year}-${month}-${day}`;
}

/* ── HTML fetching ─────────────────────────────────────────── */
async function fetchPage(url, timeoutMs = 20_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; FrontaliereBot/1.0; +https://frontaliereticino.ch)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) {
      console.warn(`⚠️ HTTP ${res.status} for ${url}`);
      return {
        html: '',
        fetchOutcome: res.status === 403 || res.status === 429
          ? 'anti_bot_block'
          : 'feed_endpoint_unavailable',
      };
    }
    const html = await res.text();
    return {
      html,
      fetchOutcome: html ? 'ok' : 'feed_endpoint_unavailable',
    };
  } catch (err) {
    console.warn(`⚠️ Fetch failed for ${url}: ${err?.message || err}`);
    return { html: '', fetchOutcome: 'connection_error' };
  } finally {
    clearTimeout(timer);
  }
}

/* ── Listing page parsing ──────────────────────────────────── */

/**
 * Extract the job title from PDF text.
 * AIL PDFs typically contain "per il ruolo di {TITLE}" before the tasks section.
 */
function extractTitleFromPdf(pdfText = '') {
  if (!pdfText) return '';
  // Pattern: "per il ruolo di <TITLE>" followed by tasks/impact section
  const roleMatch = pdfText.match(
    /per il ruolo di\s+(.+?)(?:\s*Cosa farai|\s*Il tuo impatto|\s*Requisiti|\s*Chi cerchiamo|\s*Le tue|$)/i
  );
  if (roleMatch) return normalizeSpace(roleMatch[1]);

  // Fallback: look for "Posizione:" or "Ruolo:" lines
  const posMatch = pdfText.match(/(?:Posizione|Ruolo)\s*:\s*(.+?)(?:\n|$)/i);
  if (posMatch) return normalizeSpace(posMatch[1]);

  return '';
}

/**
 * Compute word-level overlap between two title strings.
 * Returns a value 0..1 representing how many words from `expected` appear in `actual`.
 */
function titleOverlap(expected = '', actual = '') {
  const norm = (s) =>
    s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const expWords = norm(expected).split(' ').filter(Boolean);
  const actWords = new Set(norm(actual).split(' ').filter(Boolean));
  if (expWords.length === 0) return 1;
  const matches = expWords.filter((w) => actWords.has(w)).length;
  return matches / expWords.length;
}

/** Links of one listing block to PDFs, with their text; AIL's old download route counts as one. */
function pdfLinksOf(block) {
  return [...block.matchAll(/<a\b[^>]*\bhref\s*=\s*(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi)].flatMap((match) => {
    try {
      const url = new URL(decodeHtmlEntities(match[2]), BASE_URL);
      const isPdf = /\.pdf$/i.test(url.pathname)
        || (/\/downloadJobPosition$/i.test(url.pathname) && url.searchParams.has('uuid'));
      return isPdf && isTrustedDomain(url.href)
        ? [{ url, label: normalizeSpace(decodeHtmlEntities(match[3].replace(/<[^>]*>/g, ' '))) }]
        : [];
    } catch {
      return [];
    }
  });
}

export function parseListingPage(html) {
  const jobs = [];
  // How many postings link each PDF: a document common to several of them (terms
  // of employment, privacy notice) names none of them.
  const postingsByPdf = new Map();
  for (const [, block] of html.matchAll(/<article\s+class="job-position">([\s\S]*?)<\/article>/gi)) {
    for (const href of new Set(pdfLinksOf(block).map(({ url }) => url.href))) {
      postingsByPdf.set(href, (postingsByPdf.get(href) ?? 0) + 1);
    }
  }

  // Each job is in <article class="job-position">...</article>
  const articleRegex = /<article\s+class="job-position">([\s\S]*?)<\/article>/gi;
  let articleMatch;

  while ((articleMatch = articleRegex.exec(html)) !== null) {
    const block = articleMatch[1];

    // Title from <h4>
    const titleMatch = block.match(/<h4>([\s\S]*?)<\/h4>/i);
    const title = titleMatch
      ? normalizeSpace(decodeHtmlEntities(titleMatch[1]))
      : '';

    if (!title) continue;

    // Dates from <div class="job-dates">
    const pubDateMatch = block.match(
      /Data di pubblicazione\s*<span>([\s\S]*?)<\/span>/i
    );
    const closeDateMatch = block.match(
      /Data di chiusura\s*<span>([\s\S]*?)<\/span>/i
    );
    const publicationLabel = pubDateMatch ? normalizeSpace(pubDateMatch[1]) : '';
    const publication = sourcePostingDateFields(/^\d{1,2}\s+\w+\s+\d{4}$/.test(publicationLabel)
      ? parseItalianDate(publicationLabel)
      : '');
    const validThrough = closeDateMatch
      ? parseItalianDate(normalizeSpace(closeDateMatch[1]))
      : '';

    // AIL used to expose PDFs through /downloadJobPosition?uuid=UUID. The
    // current page serves direct /dam/jcr:...pdf links instead, while the
    // application id lives on the separate candidature link. Resolve both
    // forms from the source page so a markup change cannot silently publish a
    // job without its official PDF or application URL.
    const links = [...block.matchAll(
      /<a\b[^>]*\bhref\s*=\s*(["'])([^"']+)\1[^>]*>/gi,
    )].map((match) => {
      try {
        const url = new URL(decodeHtmlEntities(match[2]), BASE_URL);
        return isTrustedDomain(url.href) ? url : null;
      } catch {
        return null;
      }
    }).filter(Boolean);
    const pdfs = pdfLinksOf(block);
    const ownPdfs = pdfs.filter(({ url }) => postingsByPdf.get(url.href) === 1);
    const isCall = ({ label }) => /\bbando\b/i.test(label);
    // One call for two positions still gives both their text, but no address.
    const pdfUrlObject = (ownPdfs.find(isCall) ?? ownPdfs[0] ?? pdfs.find(isCall))?.url;
    const pdfUrl = pdfUrlObject?.href || '';

    const applyUrlObject = links.find((url) =>
      /\/AIL\/risorse-umane\/concorsi\.html$/i.test(url.pathname) &&
      url.searchParams.has('applicationId'),
    );
    const uuid = pdfUrlObject?.searchParams.get('uuid') ||
      applyUrlObject?.searchParams.get('applicationId') || '';
    const applyUrl = applyUrlObject?.href || (uuid
      ? `${BASE_URL}/AIL/risorse-umane/concorsi.html?applicationId=${encodeURIComponent(uuid)}`
      : CAREERS_URL);

    jobs.push({
      title,
      ...publication,
      validThrough,
      pdfUrl,
      pdfShared: Boolean(pdfUrl) && ownPdfs.length === 0,
      uuid,
      applyUrl,
    });
  }

  return jobs;
}

/**
 * Classify the response after the HTTP boundary has succeeded. An empty list
 * is only publishable when AIL itself rendered its explicit no-openings
 * message; every other zero is a fail-closed selector miss.
 */
export function classifyAilListingHtml(html = '') {
  const listings = parseListingPage(html);
  const emptyStateContents = [];
  const divTokens = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/?div\b[^>]*>/gi;
  const divStack = [];
  let tokenMatch;
  while ((tokenMatch = divTokens.exec(html)) !== null) {
    const token = tokenMatch[0];
    if (token.startsWith('<!--') || tokenMatch[1]) continue;

    if (/^<\//u.test(token)) {
      const openingDiv = divStack.pop();
      if (openingDiv?.isInnerTitle) {
        emptyStateContents.push(html.slice(openingDiv.contentStart, tokenMatch.index));
      }
      continue;
    }

    const classMatch = token.match(/(?:^|\s)class\s*=\s*(["'])([^"']*)\1/i);
    const classTokens = classMatch?.[2].split(/\s+/u) ?? [];
    divStack.push({
      contentStart: divTokens.lastIndex,
      isInnerTitle: classTokens.includes('inner-title'),
    });
  }

  const authoritativeEmptySnapshot = listings.length === 0 && emptyStateContents.some((content) => {
    const visibleMarkup = content
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]*>/g, ' ');
    const visibleText = normalizeSpace(decodeHtmlEntities(visibleMarkup));
    return AIL_EMPTY_SOURCE_RE.test(visibleText);
  });
  return {
    listings,
    authoritativeEmptySnapshot,
    fetchOutcome: listings.length > 0 || authoritativeEmptySnapshot ? 'ok' : 'selector_miss',
  };
}

/* ── Category & experience detection ───────────────────────── */
function detectCategory(title = '') {
  const t = normalize(title);
  if (/elettric|rete|distribuzione|energia/i.test(t)) return 'engineering';
  if (/project\s*manager|responsabile|dirett|coordinat/i.test(t)) return 'management';
  if (/manutenzi|manutentr|impiant/i.test(t)) return 'maintenance';
  if (/ingegner|analista|tecnic/i.test(t)) return 'engineering';
  if (/informatica|software|developer|ict/i.test(t)) return 'it';
  if (/impiegat|amministrat|segretari|audit|revision/i.test(t)) return 'admin';
  if (/apprendist|afc|cfp|tirocin/i.test(t)) return 'apprenticeship';
  return 'general';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(apprendist|afc|cfp|tirocin|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagist|junior)/i.test(t)) return 'ENTRY';
  if (/senior|responsabile|capo|dirett|manager|head/i.test(t)) return 'SENIOR';
  return 'MID';
}

function detectEmploymentType(title = '') {
  const t = normalize(title);
  if (/part[\s-]?time|50%|60%|70%|80%/i.test(t)) return 'PART_TIME';
  if (/tempo determinato|temporane/i.test(t)) return 'TEMPORARY';
  if (/stagional/i.test(t)) return 'TEMPORARY';
  return 'FULL_TIME';
}

/* ── Main discovery ────────────────────────────────────────── */
export async function fetchAilJobs() {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20000;

  Object.assign(SUMMARY_COUNTS, {
    discovered: null,
    parsed: null,
    lastFetchOutcome: null,
    abortKind: null,
    authoritativeEmptySnapshot: false,
  });

  console.log(`🔍 Fetching AIL SA jobs...`);
  console.log(`  📡 AJAX endpoint: ${AJAX_URL}`);

  const fetchResult = await fetchPage(AJAX_URL, timeoutMs);
  const ajaxHtml = fetchResult.html;
  SUMMARY_COUNTS.lastFetchOutcome = fetchResult.fetchOutcome;
  if (!ajaxHtml) {
    console.warn('⚠️ Failed to fetch AJAX listing page.');
    SUMMARY_COUNTS.abortKind = 'connection-level-fetch';
    return [];
  }

  const classified = classifyAilListingHtml(ajaxHtml);
  const { listings } = classified;
  SUMMARY_COUNTS.discovered = listings.length;
  SUMMARY_COUNTS.parsed = 0;
  SUMMARY_COUNTS.lastFetchOutcome = classified.fetchOutcome;
  SUMMARY_COUNTS.authoritativeEmptySnapshot = classified.authoritativeEmptySnapshot;
  console.log(`  📋 Found ${listings.length} job listing(s) on page.`);

  if (listings.length === 0) {
    if (!classified.authoritativeEmptySnapshot) {
      SUMMARY_COUNTS.abortKind = 'no-jobs-parsed';
      console.warn('⚠️ AIL listing page was fetched but no known job or empty-state marker matched.');
    }
    return [];
  }

  // Fetch PDF content for each job
  const jobs = [];
  for (const listing of listings) {
    console.log(`  📄 Extracting PDF: ${listing.title}`);

    const pdfContent = listing.pdfUrl
      ? await extractPdfJobContentFromUrl(listing.pdfUrl)
      : { text: '', error: '' };

    if (listing.pdfUrl && pdfContent.error) {
      console.warn(
        `  ⚠️ PDF extraction failed for "${listing.title}": ${pdfContent.error}`
      );
    }

    // Validate title against PDF content
    let title = listing.title;
    if (pdfContent.text) {
      const pdfTitle = extractTitleFromPdf(pdfContent.text);
      if (pdfTitle) {
        const overlap = titleOverlap(title, pdfTitle);
        if (overlap < 0.7) {
          console.warn(
            `  ⚠️ Title mismatch: listing="${title}" vs PDF="${pdfTitle}" (overlap=${overlap.toFixed(2)})`
          );
          // Prefer the PDF title when overlap is low — it's the official source
          title = pdfTitle;
          console.log(`    → Using PDF title: "${title}"`);
        } else {
          console.log(`    ✅ Title OK (overlap=${overlap.toFixed(2)})`);
        }
      }
    }

    const { description, descriptionByLocale, sourceLang } = buildAilDescriptionFields(pdfContent.text || '');

    const slug = slugify(title, COMPANY_KEY);

    const job = {
      title,
      company: COMPANY_NAME,
      companyKey: COMPANY_KEY,
      location: 'Lugano',
      canton: HQ.canton,
      country: 'CH',
      ...ailPostingUrls(listing),
      description,
      category: detectCategory(title),
      sector: 'Energia / Servizi pubblici',
      employmentType: detectEmploymentType(title),
      experienceLevel: detectExperienceLevel(title),
      source: 'ail-lugano-crawler',
      ...mergeSourcePostingDates({}, listing),
      crawledAt: new Date().toISOString(),
      validThrough: listing.validThrough || undefined,
      titleByLocale: { it: title },
      descriptionByLocale,
      slug,
      slugByLocale: { it: slug },
      sourceLang,
      _targetScope: { canton: HQ.canton, location: 'Lugano' },
    };

    jobs.push(job);
    // Small delay between PDF fetches
    await new Promise((r) => setTimeout(r, 300));
  }

  SUMMARY_COUNTS.parsed = jobs.length;
  return jobs;
}

/**
 * Addresses of one AIL posting. Its own page is the application page, which
 * carries the application id: the shared writer keys slugs, history and dates
 * on `url`, so with the careers page there every new vacancy took over the
 * address of the one before it. From June to November 2026 one address,
 * `project-manager-delle-comunicazione-ail-lugano`, showed in turn nine
 * different vacancies, none of them a project manager in communication
 * (issue 22758). A posting without an application id is identified by the PDF
 * of its call, when no other posting links the same one; only one with neither
 * is left on the careers page.
 *
 * @param {{ applyUrl: string, pdfUrl?: string, pdfShared?: boolean }} listing
 */
export function ailPostingUrls({ applyUrl, pdfUrl, pdfShared }) {
  return { url: applyUrl === CAREERS_URL && pdfUrl && !pdfShared ? pdfUrl : applyUrl, applyUrl };
}

/**
 * Description fields of one AIL posting: the text of its PDF call, in its own
 * language. The runner used to wrap it in lines of its own ("## <title>",
 * "Aziende Industriali di Lugano (AIL) SA — posizione aperta a Lugano/Muzzano
 * (TI).", "**Settore:** Energia / Servizi pubblici", "**Sede:** Via Industria
 * 2…", a link to the PDF) and to substitute "Posizione: <title> presso AIL…
 * Consultare il bando ufficiale (PDF)…" when the PDF had no text; AIL
 * publishes none of it (the deadline stays in `validThrough`, the PDF in
 * `applyUrl`). A call without readable text gets no description and takes the
 * pipeline's thin-source path.
 *
 * @param {string} pdfText
 */
export function buildAilDescriptionFields(pdfText = '') {
  return sourceLocaleDescription(buildPdfBackedDescription({ pdfText }), { defaultLang: 'it' });
}

// Fossils of the former wrapper in stored jobs (header line or substituted
// fallback sentence).
const AIL_WRAPPER_RE = /— posizione aperta a Lugano\/Muzzano \(TI\)\.|Consultare il bando ufficiale \(PDF\) per maggiori dettagli\./;

/**
 * Remove the former wrapper from a stored job: the translations made from the
 * wrapped text, the wrapped source slot and the wrapped description. The merge
 * below keeps existing locale slots and only replaces the description with a
 * LONGER one, so without this the wrapper would outlive the fix.
 *
 * @returns {boolean} true when the job carried the wrapper.
 */
export function dropAilFabricatedText(job) {
  if (!job || typeof job !== 'object') return false;
  const derived = dropTranslationsOfFabricatedSource(job, AIL_WRAPPER_RE);
  const source = dropFabricatedLocaleText(job, job.sourceLang || 'it', AIL_WRAPPER_RE);
  const wrappedDescription = AIL_WRAPPER_RE.test(String(job.description || ''));
  if (wrappedDescription) {
    job.description = '';
    job.needsRetranslation = true;
  }
  return derived || source || wrappedDescription;
}

/* ── Merge ─────────────────────────────────────────────────── */
function canonicalizeUrl(url = '') {
  try {
    return new URL(url).href.replace(/\/$/, '').toLowerCase();
  } catch {
    return normalize(url);
  }
}

/**
 * Identity of one AIL posting: the application id of its page. Rows stored
 * before the posting had an address of its own carry it on `applyUrl`. The slug
 * is the last resort only: two postings without an id and one title are one.
 *
 * @param {{ url?: string, applyUrl?: string, slug?: string }} job
 */
export function ailJobMatchKey(job) {
  for (const value of [job?.url, job?.applyUrl]) {
    const id = String(value || '').match(/[?&](?:applicationId|uuid)=([a-f0-9-]{8,})/i);
    if (id) return `uuid:${id[1].toLowerCase()}`;
  }
  return `slug:${normalize(job?.slug || '')}`;
}

async function mergeJobs(discoveredJobs) {
  const existing = readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS);
  const allJobs = Array.isArray(existing) ? [...existing] : [];

  const nonTargetJobs = allJobs.filter((j) => !isTargetJob(j));
  const existingTargetJobs = allJobs.filter(isTargetJob);
  const fossils = existingTargetJobs.filter((job) => dropAilFabricatedText(job)).length;
  if (fossils > 0) console.log(`  🧹 Dropped the former description wrapper from ${fossils} stored AIL job(s); they will be retranslated`);

  const existingByKey = new Map();
  for (const job of existingTargetJobs) {
    existingByKey.set(ailJobMatchKey(job), job);
  }

  const discoveredByKey = new Map();
  for (const job of discoveredJobs) {
    discoveredByKey.set(ailJobMatchKey(job), job);
  }

  // Intra-run dedup (same class as banca-cler, PR #4056): a source that
  // publishes the same posting under two keys must not write duplicates.
  // Iterate the deduped Map values (last occurrence wins) instead of the
  // raw discovered list.
  const dedupedDiscovered = [...discoveredByKey.values()];
  if (dedupedDiscovered.length !== discoveredJobs.length) {
    console.log(`  ↺ Intra-run dedup: ${discoveredJobs.length} discovered → ${dedupedDiscovered.length} unique (same posting under multiple keys)`);
  }

  let added = 0;
  let updated = 0;
  let removed = 0;
  const merged = [];

  for (const discovered of dedupedDiscovered) {
    const key = ailJobMatchKey(discovered);
    const ex = existingByKey.get(key);

    if (ex) {
      const updatedJob = {
        ...ex,
        ...mergeSourcePostingDates(ex, discovered),
        crawledAt: discovered.crawledAt,
        title: discovered.title || ex.title,
        company: COMPANY_NAME,
        companyKey: COMPANY_KEY,
        location: discovered.location || ex.location,
        canton: HQ.canton,
        country: 'CH',
        url: discovered.url || ex.url,
        applyUrl: discovered.applyUrl || ex.applyUrl,
        category: discovered.category || ex.category,
        sector: discovered.sector || ex.sector,
        source: 'ail-lugano-crawler',
        validThrough: discovered.validThrough || ex.validThrough,
        titleByLocale: mergeLocaleTextMap(ex.titleByLocale, discovered.titleByLocale, 3),
        descriptionByLocale: mergeLocaleTextMap(ex.descriptionByLocale, discovered.descriptionByLocale, 30, discovered.sourceLang),
        slugByLocale: mergeLocaleTextMap(ex.slugByLocale, discovered.slugByLocale, 3),
      };

      if (
        discovered.description &&
        discovered.description.length > (ex.description || '').length
      ) {
        // Sibling of issue #3453 (Coop crawler): this used to reset
        // descriptionByLocale to `filterEmpty(discovered.descriptionByLocale)`
        // (source-locale only) whenever the description grew by >100 chars,
        // discarding the safe merge computed above via mergeLocaleTextMap
        // (which preserves existing translated locales and only fills gaps)
        // and wiping any already-translated en/de/fr entries. The merge above
        // already reflects the fresh source text — no separate reset needed.
        updatedJob.description = discovered.description;
      }

      merged.push(updatedJob);
      updated++;
    } else {
      merged.push(discovered);
      added++;
    }
  }

  for (const [key] of existingByKey) {
    if (!discoveredByKey.has(key)) removed++;
  }

  const final = [...nonTargetJobs, ...merged];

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

/* ── Adapter management ────────────────────────────────────── */
function updateAdapterConfig() {
  const adapterPath = path.join(ADAPTERS_DIR, `${COMPANY_KEY}.json`);

  const adapter = fs.existsSync(adapterPath)
    ? JSON.parse(fs.readFileSync(adapterPath, 'utf-8'))
    : {};

  adapter.companyKey = COMPANY_KEY;
  adapter.companyName = COMPANY_NAME;
  adapter.companyHost = COMPANY_HOST;
  adapter.enabled = true;
  adapter.priority = Math.max(adapter.priority || 0, 10);
  adapter.crawlerModes = ['html', 'pdf'];
  adapter.seedUrls = [CAREERS_URL, AJAX_URL];
  adapter.notes =
    'AIL SA — AJAX endpoint for job listings, PDF download for full descriptions. Job details are only in PDFs (no dedicated HTML detail pages).';
  adapter.updatedAt = new Date().toISOString();

  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, JSON.stringify(adapter, null, 2) + '\n');
  console.log(`📝 Adapter ${COMPANY_KEY} updated.`);
}

/* ── Base crawler (AI localization only) ───────────────────── */
function runBaseCrawler() {
  return runDedicatedBaseCrawler({
    root: ROOT,
    companyKeys: COMPANY_KEY,
    localizeOnlyCompanyKeys: COMPANY_KEY,
    forceLocalizeKeys: COMPANY_KEY,
    disableWorkdayForce: true,
    localizeExistingOnly: true,
    extraEnv: {
      JOBS_CRAWLER_MAX_JOB_LINKS: '100000',
      JOBS_CRAWLER_MAX_GENERIC_DETAIL_PAGES: '100000',
    },
  });
}

/* ── Post-processing ───────────────────────────────────────── */
function postProcessJobs() {
  if (!fs.existsSync(DATA_JOBS)) return;
  const raw = readJsonFile(DATA_JOBS);
  const jobs = Array.isArray(raw) ? raw : [];
  let fixed = 0;

  for (const job of jobs) {
    if (!isTargetJob(job)) continue;

    if (job.company !== COMPANY_NAME) {
      job.company = COMPANY_NAME;
      fixed++;
    }
    if (job.companyKey !== COMPANY_KEY) {
      job.companyKey = COMPANY_KEY;
      fixed++;
    }
    job.canton = HQ.canton;
    job.country = 'CH';
    if (!job.location) {
      job.location = 'Lugano';
      fixed++;
    }
  }

  if (fixed > 0) {
    writeJsonAtomic(DATA_JOBS, jobs);
    writeJsonAtomic(PUBLIC_JOBS, jobs);
    console.log(
      `🔧 Post-processed ${fixed} AIL jobs (fixed company/location/canton).`
    );
  }
}

/* ── Stats & validation ────────────────────────────────────── */
function logStats(beforeSnapshot = new Map()) {
  if (!fs.existsSync(DATA_JOBS)) {
    console.log('ℹ️ jobs.json not found — no stats available.');
    return { total: 0 };
  }
  const raw = readJsonFile(DATA_JOBS);
  const allJobs = Array.isArray(raw) ? raw : [];
  const targetJobs = allJobs.filter(isTargetJob);

  console.log(`\n📊 === AIL SA Job Stats ===`);
  console.log(`  🏢 Total AIL jobs: ${targetJobs.length}`);

  if (targetJobs.length > 0) {
    console.log(`  📋 Jobs:`);
    for (const job of targetJobs) {
      console.log(`     - ${job.title} (${job.location || 'Lugano'})`);
    }
  }

  const afterSnapshot = snapshotJobSlugs(targetJobs);
  const crawlDiff = computeCrawlDiff(beforeSnapshot, afterSnapshot);
  printCrawlChangeSummary(crawlDiff, 'AIL SA');
  writeCrawlChangeSummaryToGH(crawlDiff, 'AIL SA');
  return { total: targetJobs.length, crawlDiff };

}

function writeAilSummary(crawlDiff, { writeSlice = false } = {}) {
  const _durationMs = getCrawlerElapsedMs();
  const _sliceRaw = fs.existsSync(DATA_JOBS) ? readJsonFile(DATA_JOBS) : [];
  const _sliceJobs = Array.isArray(_sliceRaw) ? _sliceRaw.filter(isTargetJob) : [];
  if (writeSlice) writeJobsCrawlerSlice(COMPANY_KEY, _sliceJobs);
  writeSummaryCrawlerSlice({
    key: COMPANY_KEY,
    label: 'AIL SA',
    generatedAt: new Date().toISOString(),
    total: _sliceJobs.length,
    discovered: SUMMARY_COUNTS.discovered,
    parsed: SUMMARY_COUNTS.parsed,
    lastFetchOutcome: SUMMARY_COUNTS.lastFetchOutcome,
    authoritativeEmptySnapshot: SUMMARY_COUNTS.authoritativeEmptySnapshot,
    written: _sliceJobs.length,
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
}

function validateLocales() {
  validateDedicatedLocaleCoverage({
    strictEnvVar: 'JOBS_AIL_STRICT',
    label: 'AIL SA',
    dataJobsPath: DATA_JOBS,
    isTargetJob,
    locales: LOCALES,
    isTrustedDomain,
    untrustedDomainReason: 'url_not_ail_domain',
    failWhenNoJobs: false,
    noJobsMessage:
      'No AIL SA jobs found — the company may not have active openings.',
  });
}

/* ── Main ──────────────────────────────────────────────────── */
// The zero-job exits keep the stored slice: remove from it the text the
// crawler once wrote, as the merge does (stored-jobs-soft-exit.mjs).
function cleanStoredJobsOnSoftExit() {
  return rewritePreparedStoredJobs({
    prepare: (jobs) => { for (const job of jobs) dropAilFabricatedText(job); },
    storedJobs: readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isTargetJob),
    companyKey: COMPANY_KEY,
    companyLabel: COMPANY_NAME,
    write: (jobs, options) => writeJobsCrawlerSliceVerified(COMPANY_KEY, jobs, options),
  });
}

async function main() {
  setCrawlerStartTime();
  registerCrawlerSummaryGuard(COMPANY_KEY, 'AIL SA', SUMMARY_COUNTS);
  let crawlDiff = { newJobs: [], updatedJobs: [], removedJobs: [], unchangedCount: 0, unchangedJobs: [] };
  console.log('═══════════════════════════════════════════════');
  console.log('  AIL SA (Aziende Industriali di Lugano) — Dedicated Crawler');
  console.log('═══════════════════════════════════════════════');
  console.log(`  Careers page: ${CAREERS_URL}\n`);

  // Snapshot before
  const beforeSnapshot = snapshotJobSlugs(readExistingCrawlerJobs(COMPANY_KEY, DATA_JOBS).filter(isTargetJob))

  // Phase 1: Fetch and parse jobs
  const discoveredJobs = await fetchAilJobs();

  if (discoveredJobs.length === 0) {
    console.log('\n⚠️ No AIL jobs discovered.');
    console.log(
      '   The careers page may have changed structure or have no current openings.'
    );
    console.log('   Keeping existing jobs — no changes to data/jobs.json.');
    const _cdResult = logStats(beforeSnapshot);
    crawlDiff = _cdResult.crawlDiff || crawlDiff;
    await cleanStoredJobsOnSoftExit();
    SUMMARY_COUNTS.authoritativeEmptySnapshot && writeAilSummary(crawlDiff);
    return;
  }

  // Phase 2: Update adapter config
  updateAdapterConfig();

  // Phase 3: Merge into data/jobs.json
  await mergeJobs(discoveredJobs);

  // Phase 4: Run base crawler for AI localization (EN/DE/FR translations)
  console.log('\n🌐 Running base crawler for AI localization of AIL jobs...');
  await runBaseCrawler();
  await translateMissingJobLocales({
    dataJobsPath: DATA_JOBS,
    isTargetJob,
  });

  // Phase 5: Post-process
  postProcessJobs();

  // Phase 6: Log stats
  const stats = logStats(beforeSnapshot);
  crawlDiff = stats.crawlDiff || crawlDiff;
  if (stats.total === 0) {
    console.log('ℹ️ No AIL jobs found after crawl. No error — exiting OK.');
    await cleanStoredJobsOnSoftExit();
    return;
  }

  // Phase 7: Validate locale coverage
  validateLocales();

  console.log('\n✅ AIL SA crawler complete.');

  // Write per-crawler slice and reassemble global dataset
  writeAilSummary(crawlDiff, { writeSlice: true });
  await assembleJobsDataset();
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => exitCrawlerOnError(err, 'AIL SA'));
}
