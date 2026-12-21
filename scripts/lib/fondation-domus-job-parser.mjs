#!/usr/bin/env node
/**
 * Fondation Domus job parser — Fetcher and job builder.
 *
 * Source: https://www.fondation-domus.ch/emploi-formation/offres-d-emploi
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllFondationDomusJobs()  — Fetch and parse all jobs
 *   - isFondationDomusJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { fetchHtml, slugify, stripHtml } from './crawler-template.mjs';
import { createVacancyLocationBatch, resolveVacancyCanton } from './vacancy-canton.mjs';
import { readAttr } from './html-attr.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { FeedEndpointUnavailableError } from './feed-endpoint-guard.mjs';
import { extractJobPostingNodesFromJson } from './jobposting-jsonld.mjs';
import {
  filterJobupCardsByEmployer,
  parseJobupSearchCards,
} from './jobup-ch-feed-common.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const FONDATION_DOMUS_KEY = 'fondation-domus';
export const FONDATION_DOMUS_COMPANY_NAME = 'Fondation Domus';
export const FONDATION_DOMUS_COMPANY_DOMAIN = 'fondation-domus.ch';

const CAREER_URL = 'https://www.fondation-domus.ch/emploi-formation/offres-d-emploi';
const JOBUP_SEARCH_URL = 'https://www.jobup.ch/fr/emplois/?term=Fondation%20Domus';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Fondation Domus.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isFondationDomusJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === FONDATION_DOMUS_KEY ||
    key.startsWith('fondation-domus') ||
    company.includes('fondation domus') ||
    url.includes('fondation-domus.ch')
  );
}

/**
 * Validate that a URL belongs to Fondation Domus's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'fondation-domus.ch' ||
      host.endsWith('.fondation-domus.ch') ||
      host === 'www.jobup.ch' ||
      host === 'jobup.ch'
    );
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(vendita|sales|verkauf|commerce)/.test(t)) return 'Commerciale';
  if (/\b(logist|magazz|lager|warehouse)/.test(t)) return 'Logistica';
  if (/\b(produz|operat|operator|manufactur)/.test(t)) return 'Produzione';
  if (/\b(qualit|qa|qc|quality)/.test(t)) return 'Qualità';
  if (/\b(it|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  if (/\b(finanz|finance|financ)/.test(t)) return 'Finanza';
  if (/\b(legal|giurid|recht)/.test(t)) return 'Legale';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(praktik|stages?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|stagiair|intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\b(part.?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full.?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── HTML Scraping ────────────────────────────────────────── */

const USER_AGENT = process.env.JOBS_CRAWLER_USER_AGENT
  || 'Mozilla/5.0 (compatible; FrontaliereTicinoBot/1.0; +https://frontaliereticino.ch/)';

/**
 * Fondation Domus cities and their postal codes in Valais.
 */
const DOMUS_POSTAL_CODES = {
  ardon: '1957',
  'la tzoumaz': '1918',
  sion: '1950',
  sierre: '3960',
  riddes: '1908',
};

function inferPostalCode(location = '') {
  const loc = String(location || '').toLowerCase();
  const explicit = loc.match(/\b(\d{4})\b/);
  if (explicit) return explicit[1];
  for (const [city, code] of Object.entries(DOMUS_POSTAL_CODES)) {
    if (loc.includes(city)) return code;
  }
  return '1950'; // Sion default
}

function inferCity(location = '') {
  const loc = String(location || '').toLowerCase();
  if (loc.includes('tzoumaz')) return 'La Tzoumaz';
  if (loc.includes('ardon')) return 'Ardon';
  if (loc.includes('sierre')) return 'Sierre';
  if (loc.includes('riddes')) return 'Riddes';
  return 'Sion';
}

/**
 * Parse employment percentage from text like "60% à 80%" or "100%".
 * Returns { min, max, formatted }.
 */
function parseEmploymentPct(text = '') {
  const t = String(text || '');
  // "60% à 80%" or "60-80%"
  const rangeMatch = t.match(/(\d+)\s*%?\s*(?:à|[-–])\s*(\d+)\s*%/);
  if (rangeMatch) {
    return {
      min: parseInt(rangeMatch[1]),
      max: parseInt(rangeMatch[2]),
      formatted: `${rangeMatch[1]} - ${rangeMatch[2]}%`,
    };
  }
  // "100%"
  const singleMatch = t.match(/(\d+)\s*%/);
  if (singleMatch) {
    const pct = parseInt(singleMatch[1]);
    return { min: pct, max: pct, formatted: `${pct}%` };
  }
  return { min: 100, max: 100, formatted: '100%' };
}

/**
 * Parse French date "17 mars 2026" → "2026-03-17".
 */
function parseFrenchDate(raw = '') {
  const months = {
    janvier: '01', février: '02', mars: '03', avril: '04',
    mai: '05', juin: '06', juillet: '07', août: '08',
    septembre: '09', octobre: '10', novembre: '11', décembre: '12',
  };
  const m = String(raw || '').trim().match(/^(\d{1,2})\s+(\w+)\s+(\d{4})$/);
  if (!m) return '';
  const day = m[1].padStart(2, '0');
  const month = months[m[2].toLowerCase()];
  if (!month) return '';
  return `${m[3]}-${month}-${day}`;
}

/**
 * Fetch the career page HTML and extract job listings.
 * Fondation Domus renders jobs as HTML sections with h3 titles and
 * links to JobUp.ch for applications.
 *
 * Page structure:
 *   <h3>Job Title (percentage)</h3>
 *   <h5>Lieu de travail</h5> text
 *   <h5>Taux d'activité</h5> text
 *   <h5>Date de début</h5> text
 *   <a href="https://www.jobup.ch/...">Postuler</a>
 */
async function fetchCareerPage() {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20_000;
  return fetchHtml(CAREER_URL, {
    timeoutMs,
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': USER_AGENT,
      'Accept-Language': 'fr-CH,fr;q=0.9',
    },
  });
}

async function fetchJobupSearchPage() {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 40_000;
  return fetchHtml(JOBUP_SEARCH_URL, {
    timeoutMs,
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': USER_AGENT,
      'Accept-Language': 'fr-CH,fr;q=0.9',
    },
  });
}

/**
 * Parse job listings from the career page HTML.
 * Returns array of { title, location, percentage, contractType, date, applyUrl }.
 */
/**
 * Headings that live on the vacancy board but are not vacancies: the standing
 * "Postulation spontanée" card and the page's own section titles.
 *
 * Single definition on purpose — `parseJobsFromHtml` skips them and
 * `parseVacancyBoardEvidence` needs the exact same predicate to state "every
 * rendered card is a non-vacancy". Two copies would drift and the empty proof
 * would stop matching what the parser actually publishes.
 *
 * @param {string} title
 */
export function isNonVacancyHeading(title = '') {
  const t = String(title || '').trim();
  if (!t || t.length < 5) return true;
  return /postulation spontan/i.test(t)
    || /^postes?\s+ouverts?$/i.test(t)
    || /^offres?\s+d['’]emploi$/i.test(t)
    || /^emploi\s+(?:et\s+)?formation$/i.test(t)
    || /^nos\s+offres$/i.test(t)
    || /^rejoignez/i.test(t);
}

/**
 * Evidence that the vacancy board itself rendered, and what it rendered.
 *
 * The board is a Joomla XML-feed module: `<div id="mod-xml-loader" class="jobs">`
 * wrapping one `<div class="job">` per card. That container is the difference
 * between "the source says there is nothing open" and "we never saw the source":
 * a WAF shell, a 200 on a moved URL or a dead feed loader all lose it, while a
 * genuinely empty board still renders it around the standing spontaneous-
 * application card.
 *
 * Measured on the live page 2026-09-05: container present, exactly one card,
 * titled "Postulation spontanée".
 *
 * @param {string} html
 * @returns {{ boardRendered: boolean, cardTitles: string[] }}
 */
export function parseVacancyBoardEvidence(html = '') {
  const source = String(html || '');
  const board = /<div\b[^>]*\bid=["']mod-xml-loader["'][^>]*>/i.exec(source);
  if (!board) return { boardRendered: false, cardTitles: [] };
  const cards = source.slice(board.index + board[0].length).split(/<div\b[^>]*\bclass=["'][^"']*\bjob\b[^"']*["'][^>]*>/i);
  const cardTitles = cards.slice(1).map((card) => {
    const heading = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(card);
    return heading ? normalizeSpace(stripHtml(heading[1])) : '';
  });
  return { boardRendered: true, cardTitles };
}

export function parseJobsFromHtml(html = '') {
  const listings = [];

  // Split by <h3> tags to get individual job blocks
  // Each job starts with an <h3> containing the title
  const h3Regex = /<h3[^>]*>([\s\S]*?)<\/h3>/gi;
  const h3Positions = [];
  let h3Match;
  while ((h3Match = h3Regex.exec(html)) !== null) {
    h3Positions.push({
      title: stripHtml(h3Match[1]),
      index: h3Match.index,
    });
  }

  for (let i = 0; i < h3Positions.length; i++) {
    const startIdx = h3Positions[i].index;
    const endIdx = i + 1 < h3Positions.length ? h3Positions[i + 1].index : html.length;
    const block = html.substring(startIdx, endIdx);
    const title = normalizeSpace(h3Positions[i].title);

    if (isNonVacancyHeading(title)) continue;

    // Extract location: look for "Lieu de travail" followed by text
    let location = '';
    const lieuMatch = block.match(/lieu\s+de\s+travail\s*:?\s*<\/h[45]>\s*([\s\S]*?)(?:<h[45]|<a\s)/i)
      || block.match(/lieu\s*(?:de\s+travail)?\s*:?\s*<\/[^>]+>\s*([^<]+)/i);
    if (lieuMatch) location = normalizeSpace(stripHtml(lieuMatch[1]));

    // Extract percentage: look for "Taux d'activité" or percentage in title
    let percentage = '';
    const tauxMatch = block.match(/taux\s+d['']activit[eé]\s*:?\s*<\/h[45]>\s*([\s\S]*?)(?:<h[45]|<a\s)/i)
      || block.match(/taux\s*(?:d['']activit[eé])?\s*:?\s*<\/[^>]+>\s*([^<]+)/i);
    if (tauxMatch) percentage = normalizeSpace(stripHtml(tauxMatch[1]));
    if (!percentage) {
      const titlePct = title.match(/(\d+\s*%?\s*(?:à|[-–])\s*\d+\s*%|\d+\s*%)/);
      if (titlePct) percentage = titlePct[1];
    }

    // Extract contract type
    let contractType = '';
    const contratMatch = block.match(/type\s+de\s+contrat\s*:?\s*<\/h[45]>\s*([\s\S]*?)(?:<h[45]|<a\s)/i)
      || block.match(/contrat\s*:?\s*<\/[^>]+>\s*([^<]+)/i);
    if (contratMatch) contractType = normalizeSpace(stripHtml(contratMatch[1]));

    // Only an explicit publication label has publication semantics.
    let dateStr = '';
    const dateMatch = block.match(/date\s+de\s+publication\s*:?\s*<\/h[45]>\s*([\s\S]*?)(?:<h[45]|<a\s)/i);
    if (dateMatch) dateStr = normalizeSpace(stripHtml(dateMatch[1]));

    // Extract apply URL (JobUp or fondation-domus.ch link)
    let applyUrl = '';
    const anchors = [...block.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)];
    const linkMatch = anchors.find((match) => /(?:jobup\.ch|fondation-domus\.ch)/i.test(readAttr(match[1], 'href')))
      || anchors.find((match) => /(?:postuler|candidature|apply)/i.test(stripHtml(match[2])));
    if (linkMatch) applyUrl = readAttr(linkMatch[1], 'href');

    listings.push({ title, location, percentage, contractType, dateStr, applyUrl });
  }

  return listings;
}

/**
 * Parse the JobUp employer search used when the Domus vacancy module is
 * unavailable or no longer carries the actual openings.
 *
 * Search results are relevance-ranked and may contain nearby employers, so the
 * exact employer filter is mandatory. A matching spontaneous-application card
 * is source evidence for an empty vacancy set; no matching card is deliberately
 * left unproven so a SERP/parser drift cannot retire indexed jobs.
 */
function parseJobupFallbackListings(html = '') {
  const allCards = parseJobupSearchCards(html);
  const employerCards = filterJobupCardsByEmployer(allCards, FONDATION_DOMUS_COMPANY_NAME);
  const vacancyCards = employerCards.filter((card) => !isNonVacancyHeading(card.title));
  return {
    allCards,
    employerCards,
    vacancyCards,
    listings: vacancyCards.map((card) => ({
      title: card.title,
      location: card.location,
      percentage: card.workRate,
      contractType: card.contract,
      dateStr: '',
      applyUrl: card.url,
      source: 'jobup-search',
    })),
  };
}

/**
 * Fetch the JobUp.ch detail page and extract the description from
 * JSON-LD JobPosting schema or HTML fallback.
 */
async function fetchJobUpDescription(jobUpUrl, title) {
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 20_000;

  try {
    const html = await fetchHtml(jobUpUrl, {
      timeoutMs,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': USER_AGENT,
        'Accept-Language': 'fr-CH,fr;q=0.9',
      },
    });

    // Try JSON-LD JobPosting first (most reliable).
    // JobUp wraps JSON-LD in an array: [{...}]
    const ldMatch = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    if (ldMatch) {
      for (const block of ldMatch) {
        const jsonStr = block.replace(/<\/?script[^>]*>/gi, '').trim();
        try {
          const raw = JSON.parse(jsonStr);
          for (const ld of extractJobPostingNodesFromJson(raw)) {
            if (ld.description) {
              let sameUrl = !ld.url;
              if (ld.url) {
                try { sameUrl = new URL(ld.url, jobUpUrl).href === new URL(jobUpUrl).href; }
                catch { sameUrl = false; }
              }
              const sameTitle = normalizeSpace(ld.title || '').toLowerCase() === normalizeSpace(title).toLowerCase();
              return { description: stripHtml(ld.description).trim(), ...sourcePostingDateFields(sameTitle && sameUrl ? ld.datePosted : '') };
            }
          }
        } catch { /* not valid JSON-LD, skip */ }
      }
    }

    // HTML fallback: C_PBODYHTML container
    const bodyMatch = html.match(/<div[^>]*class="[^"]*C_PBODYHTML[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    if (bodyMatch) return { description: stripHtml(bodyMatch[1]).trim(), ...sourcePostingDateFields() };

    return null;
  } catch {
    return null;
  }
}

/**
 * Fetch all Fondation Domus jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * Flow:
 *   1. Fetch career page HTML
 *   2. Parse job listings from HTML structure
 *   3. For each listing with a JobUp URL, fetch the detail description
 *   4. Build ParsedJob objects
 */
export async function fetchAllFondationDomusJobs({
  fetchPage = fetchCareerPage,
  fetchJobupPage = null,
  fetchJobupDetail = fetchJobUpDescription,
} = {}) {
  console.log(`🔍 Fetching Fondation Domus jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  let html = '';
  let careerPageError = null;
  try {
    html = await fetchPage();
  } catch (err) {
    careerPageError = err;
    console.warn(`⚠️ Fondation Domus career page fetch failed: ${err?.message || err}`);
  }

  let listings = html ? parseJobsFromHtml(html) : [];
  const canUseJobupFallback = fetchPage === fetchCareerPage || typeof fetchJobupPage === 'function';
  if (!listings.length && canUseJobupFallback) {
    let jobupHtml = '';
    try {
      jobupHtml = await (fetchJobupPage || fetchJobupSearchPage)();
    } catch (err) {
      console.warn(`⚠️ Fondation Domus JobUp fallback failed: ${err?.message || err}`);
    }

    if (jobupHtml) {
      const fallback = parseJobupFallbackListings(jobupHtml);
      console.log(
        `  ✓ JobUp fallback: ${fallback.allCards.length} card(s) parsed → `
          + `${fallback.employerCards.length} exact Fondation Domus card(s) `
          + `→ ${fallback.vacancyCards.length} vacancy card(s)`,
      );
      if (fallback.listings.length) {
        listings = fallback.listings;
        console.log(`  📋 Listings recovered from JobUp search: ${listings.length}`);
      } else if (fallback.employerCards.length > 0) {
        console.log(
          `  🧩 JobUp source-proven zero: only non-vacancy Fondation Domus card(s) `
            + `(${fallback.employerCards.map((card) => card.title).join(' | ')})`,
        );
        return markAuthoritativeEmptySnapshot(
          [],
          `fondation-domus JobUp search rendered no vacancy card (only: ${fallback.employerCards.map((card) => card.title).join(' | ')})`,
        );
      }
    }
  }

  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings found on career page.');
    // If the corporate page was unreachable and the independent JobUp source
    // did not recover a listing, keep the original transport failure visible to
    // crawler-health instead of converting it into an unproven empty snapshot.
    if (careerPageError) throw careerPageError;
    const { boardRendered, cardTitles } = parseVacancyBoardEvidence(html);
    // A rendered board with zero cards is NOT proof: a dead XML feed loader
    // renders the same empty container. The standing spontaneous-application
    // card is what shows the feed itself came through.
    const provenEmpty = boardRendered
      && cardTitles.length > 0
      && cardTitles.every((title) => isNonVacancyHeading(title));
    // Board container rendered but the XML loader filled it with nothing, not
    // even the standing spontaneous-application card: the vendor feed behind
    // the module did not come through (2026-09-23 23:5x: `cards=0`; the same
    // page served the card before and after). That is the feed-unavailable
    // class, not a source verdict: soft-exit and keep the slice, and let the
    // crawler-health streak surface it if it persists. Still never a zero.
    if (boardRendered && cardTitles.length === 0) {
      throw new FeedEndpointUnavailableError(
        '[Fondation Domus] vacancy board rendered with no card at all (not even the standing '
          + 'spontaneous-application card) — the XML feed loader is unavailable, keeping the indexed slice',
      );
    }
    if (!provenEmpty) {
      console.warn(
        `  ⚠️ Vacancy board did not prove an empty state`
        + ` (rendered=${boardRendered}, cards=${cardTitles.length}). Keeping existing jobs.`,
      );
      return [];
    }
    console.log(`  🧩 Source-proven zero: board rendered ${cardTitles.length} non-vacancy card(s) only`);
    return markAuthoritativeEmptySnapshot(
      [],
      `fondation-domus vacancy board rendered with no vacancy card (only: ${cardTitles.join(' | ')})`,
    );
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const locations = createVacancyLocationBatch('fondation-domus');
  const jobs = [];
  for (const listing of listings) {
    const title = listing.title;
    if (!title || title.length < 3) continue;
    const isJobupSearchListing = listing.source === 'jobup-search';

    const city = inferCity(listing.location);
    const canton = locations.resolve(listing.applyUrl, () => resolveVacancyCanton(city, { fallbackCanton: 'VS' }));
    if (canton === undefined) continue;
    const pct = parseEmploymentPct(listing.percentage || title);
    let publication = sourcePostingDateFields(parseFrenchDate(listing.dateStr));

    // Use the career page URL as primary; applyUrl for application link
    const publicUrl = listing.applyUrl || CAREER_URL;
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);
    const jobSlug = slugify(`${title} fondation-domus ch`);

    // Fetch rich description from JobUp detail page
    let descriptionText = '';
    if (listing.applyUrl && listing.applyUrl.includes('jobup.ch')) {
      console.log(`  📄 Fetching detail from JobUp: ${listing.applyUrl.substring(0, 60)}...`);
      const detail = await fetchJobupDetail(listing.applyUrl, title);
      descriptionText = detail?.description || '';
      if (detail?.postingDateSource === 'reported') publication = sourcePostingDateFields(detail.datePosted);
      await new Promise((r) => setTimeout(r, 300));
    }

    // JobUp search rows must never be padded with parser-authored metadata: the
    // source body floor is the only safe basis for an indexable posting. Keep
    // the historical metadata fallback for the corporate-page parser, whose
    // existing contract predates the shared thin-source gate.
    if (isJobupSearchListing) {
      if (!meetsSourceBodyFloor(descriptionText)) {
        console.warn(`  ⚠️ JobUp detail body rejected for ${title}: missing or thin source description`);
        descriptionText = '';
      }
    } else if (!descriptionText || descriptionText.length < 50) {
      const descParts = [`${title} — Fondation Domus`];
      if (city) descParts.push(`Lieu: ${city} (VS)`);
      if (pct.formatted) descParts.push(`Taux d'activité: ${pct.formatted}`);
      if (listing.contractType) descParts.push(`Contrat: ${listing.contractType}`);
      descriptionText = descParts.join('. ');
    }

    const sourceLang = 'fr';
    const empType = pct.max < 80 ? 'PART_TIME' : 'FULL_TIME';

    const job = {
      // ── Required fields ──
      id: `fondation-domus-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: FONDATION_DOMUS_COMPANY_NAME,
      companyKey: FONDATION_DOMUS_KEY,
      companyDomain: FONDATION_DOMUS_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location: city,
      canton,
      url: publicUrl,
      source: isJobupSearchListing
        ? 'Fondation Domus Dedicated Parser (jobup.ch search SERP + exact employer filter)'
        : 'Fondation Domus Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      addressLocality: city,
      postalCode: inferPostalCode(listing.location || city),
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      contract: pct.max >= 80 ? 'full-time' : 'part-time',
      employmentType: empType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Social / Fondation',
      currency: 'CHF',
      featured: false,
      ...publication,
      applyUrl: listing.applyUrl || CAREER_URL,
      ...(isJobupSearchListing ? { careerSiteUrl: JOBUP_SEARCH_URL } : {}),
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
    console.log(`  ✅ ${title.substring(0, 60)} — ${city} (${descriptionText.length} chars)`);
  }

  console.log(`\n📋 Total Fondation Domus jobs discovered: ${jobs.length}`);
  return locations.finish(jobs);
}
