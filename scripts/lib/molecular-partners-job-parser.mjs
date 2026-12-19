#!/usr/bin/env node
/**
 * Molecular Partners job parser — Talentsoft (Cegid) ATS.
 *
 * Public career page: https://www.molecularpartners.com/careers/ (embeds a
 * Talentsoft iframe: `talentsoft-frame` → molecularpartners-career.talent-soft.com).
 * All-jobs listing:   /Pages/Offre/ListeOffre.aspx?lcid=2057
 *
 * Same ATS family as aarReha Schinznach (scripts/lib/aarreha-schinznach-job-parser.mjs).
 * The list page renders each offer as a server-rendered
 * `<li class="ts-offer-list-item">` with a `data-reference="YYYY-NNN"` id and
 * a `<ul class="ts-offer-list-item__description">` carrying `Ref. : ...` and
 * the posted date (dd/mm/yyyy) — no location/department in the listing.
 * Detail page content lives under `id="contenu-ficheoffre"` and includes a
 * dedicated "Position location" section (`#fldlocation_location_geographicalareacollection`).
 *
 * Molecular Partners is a single-site biotech (DARPin therapeutics) based in
 * Zürich-Schlieren — all vacancies observed so far are at the Wagistrasse 14
 * HQ, so location/canton default to Schlieren/ZH unless the detail page
 * states otherwise.
 */
import { sourcePostingDateFields, withLegacyPostingDay } from './source-posting-date.mjs';
import { extractJobPostingsLd } from './jsonld-jobposting.mjs';
import { createHash } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml, fetchHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { extractTalentsoftOfferHtml } from './talentsoft-offer-detail.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const MOLECULAR_PARTNERS_KEY = 'molecular-partners';
export const MOLECULAR_PARTNERS_COMPANY_NAME = 'Molecular Partners';
export const MOLECULAR_PARTNERS_COMPANY_DOMAIN = 'molecularpartners.com';

const PORTAL_BASE = 'https://molecularpartners-career.talent-soft.com';
const LISTING_URL = `${PORTAL_BASE}/Pages/Offre/ListeOffre.aspx?lcid=2057`;
const DETAIL_DELAY_MS = 300;
const EMPTY_RESULT_HEADING_RE = /^no results$/i;
const EMPTY_RESULT_MESSAGE_RE = /^no vacancies match your search criteria(?:\.|\. we suggest changing your criteria or viewing all the vacancies by clicking the "view all vacancies" link\.)?$/i;
const TALENTSOFT_LISTING_CONTAINER_SELECTOR = [
  '.ts-offer-list',
  '.ts-ol-container-list-results-no-result',
].join(', ');

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function decodeEntities(s = '') {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Molecular Partners.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isMolecularPartnersJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === MOLECULAR_PARTNERS_KEY ||
    key.startsWith('molecular-partners') ||
    company.includes('molecular partners') ||
    url.includes('molecularpartners.com') ||
    url.includes('molecularpartners-career.talent-soft.com')
  );
}

/**
 * Validate that a URL belongs to Molecular Partners's domain (public site or
 * the Talentsoft-hosted portal).
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'molecularpartners.com' ||
      host.endsWith('.molecularpartners.com') ||
      host === 'molecularpartners-career.talent-soft.com'
    );
  } catch {
    return false;
  }
}

/* ── Category Detection ────────────────────────────────────── */

function detectCategory(title = '') {
  const t = normalize(title);
  if (/\b(process development|manufactur|cmc|upstream|downstream|gmp|production|technical operations|tech ops)/.test(t)) return 'Produzione';
  if (/\b(research|scientist|biolog|chemist|pharmacolog|preclinical|discovery)/.test(t)) return 'Ricerca';
  if (/\b(clinical|regulatory|pharmacovigilance|medical affairs|drug safety)/.test(t)) return 'Sanità';
  if (/\b(quality|qa|qc)/.test(t)) return 'Qualità';
  if (/\b(it|software|develop|programm|data)/.test(t)) return 'IT';
  if (/\b(hr|human resources|talent|people)/.test(t)) return 'Risorse Umane';
  if (/\b(market|communicat|investor relations)/.test(t)) return 'Marketing';
  if (/\b(finance|accounting|controll)/.test(t)) return 'Finanza';
  if (/\b(legal|patent|intellectual property)/.test(t)) return 'Legale';
  if (/\b(admin|assistant|office)/.test(t)) return 'Amministrazione';
  return 'Altro';
}

function detectExperienceLevel(title = '') {
  const t = normalize(title);
  if (/\b(intern(?:ship)?s?(?![a-zA-Z0-9_À-ÖØ-öø-ÿ])|internship|trainee|apprentice|phd student)/.test(t)) return 'intern';
  if (/\b(junior|jr\.?)/.test(t)) return 'junior';
  if (/\b(senior|sr\.?|lead|head|director|principal|manager|vp|vice president|chief)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(text = '') {
  const t = normalize(text);
  if (/\bpart.?time\b/.test(t)) return 'PART_TIME';
  if (/\bfull.?time\b/.test(t)) return 'FULL_TIME';
  // Swiss job ads express workload as a percentage range, e.g. "80-100%".
  // Treat ranges whose upper bound is >= 90% as full-time (the "100%"
  // ceiling with lower-bound flexibility is the Swiss convention for a
  // full-time role open to slight reductions), else part-time.
  const rangeMatch = t.match(/\b(\d{1,3})\s*-\s*(\d{1,3})\s*%/);
  if (rangeMatch) {
    const upper = Number(rangeMatch[2]);
    return upper >= 90 ? 'FULL_TIME' : 'PART_TIME';
  }
  const singleMatch = t.match(/\b(\d{1,3})\s*%/);
  if (singleMatch) {
    return Number(singleMatch[1]) >= 90 ? 'FULL_TIME' : 'PART_TIME';
  }
  return 'OTHER';
}

/* ── Fetch + Parse ─────────────────────────────────────────── */

/**
 * Parse the Talentsoft listing into `{ detailUrl, title, ref, postedDate }`.
 * Format:
 *
 *   <li class="ts-offer-list-item ..." onclick="location.href='{REL_URL}';">
 *     <h3><a class="ts-offer-list-item__title-link" href="{REL_URL}">{TITLE}</a></h3>
 *     <span ... data-reference="{YYYY-NNN}" ...></span>
 *     <ul class="ts-offer-list-item__description">
 *       <li>Ref. : {YYYY-NNN}</li><li>{dd/mm/yyyy}</li>
 *     </ul>
 *   </li>
 */
export function parseMolecularPartnersListing(html) {
  const out = [];
  const seen = new Set();
  const itemRe = /<li class="ts-offer-list-item[^"]*"[^>]*onclick="location\.href='([^']+)';"[^>]*>([\s\S]*?)<\/ul>\s*<\/li>/g;
  let m;
  while ((m = itemRe.exec(html))) {
    const rel = m[1];
    const block = m[2];
    const detailUrl = rel.startsWith('http') ? rel : `${PORTAL_BASE}${rel}`;

    const titleMatch = block.match(/<a\s+class="ts-offer-list-item__title-link[^"]*"[\s\S]*?>([\s\S]*?)<\/a>/);
    const title = titleMatch
      ? normalizeSpace(decodeEntities(titleMatch[1].replace(/<[^>]+>/g, '')))
      : '';
    if (!title || title.length < 3) throw new Error(`Molecular Partners Talentsoft row ${detailUrl} is missing a usable title`);

    const refMatch = block.match(/data-reference="([0-9-]+)"/) || block.match(/Ref\.\s*:\s*([0-9-]+)/);
    const ref = refMatch ? refMatch[1] : '';

    const descLis = [];
    const ulMatch = block.match(/<ul class="ts-offer-list-item__description[^"]*">([\s\S]*)$/);
    if (ulMatch) {
      const liRe = /<li[^>]*>([\s\S]*?)<\/li>/g;
      let lm;
      while ((lm = liRe.exec(ulMatch[1]))) {
        descLis.push(normalizeSpace(decodeEntities(lm[1].replace(/<[^>]+>/g, ''))));
      }
    }
    const dateEntry = descLis.find((d) => /^\d{2}\/\d{2}\/\d{4}$/.test(d));
    let postedDate = '';
    if (dateEntry) {
      const [dd, mm, yyyy] = dateEntry.split('/');
      postedDate = `${yyyy}-${mm}-${dd}`;
    }

    const key = ref || detailUrl;
    if (seen.has(key)) throw new Error(`Molecular Partners Talentsoft page repeated offer ${key}`);
    seen.add(key);
    out.push({ detailUrl, title, ref, postedDate });
  }
  return out;
}

/**
 * Confirm Talentsoft's explicit empty-board state without treating a parser
 * miss as proof that the source is empty. The markers must be visible and
 * appear together inside Talentsoft's recognized listing container;
 * hidden/template/script copies and page chrome are ignored.
 */
export function isMolecularPartnersEmptyListingPage(
  html = '',
  listings = parseMolecularPartnersListing(html),
) {
  if (!Array.isArray(listings) || listings.length > 0) return false;

  const document = new JSDOM(String(html || '')).window.document;
  const isHidden = (element) => {
    if (!element || element.closest('script, style, noscript, template')) return true;
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.hasAttribute('hidden') || ancestor.getAttribute('aria-hidden') === 'true') return true;
      if (ancestor.classList.contains('hidden')) return true;
      const inlineStyle = ancestor.getAttribute('style') || '';
      if (/\bdisplay\s*:\s*none\b|\bvisibility\s*:\s*hidden\b/i.test(inlineStyle)) return true;
    }
    return false;
  };
  const listingContainers = [...document.querySelectorAll(TALENTSOFT_LISTING_CONTAINER_SELECTOR)]
    .filter((element) => !isHidden(element));

  return listingContainers.some((container) => {
    const visibleElements = [
      container,
      ...container.querySelectorAll('h1, h2, h3, h4, h5, h6, p, div, span, li'),
    ].filter((element) => !isHidden(element));
    const hasVisibleMarker = (pattern) => visibleElements.some((element) => (
      pattern.test(normalizeSpace(element.textContent || ''))
    ));

    return hasVisibleMarker(EMPTY_RESULT_HEADING_RE)
      && hasVisibleMarker(EMPTY_RESULT_MESSAGE_RE);
  });
}

/**
 * Vacancy text of a Talentsoft detail page: the whole `#contenu-ficheoffre`
 * container (these pages have no `<footer>`/`</main>` marker after it).
 */
export function extractMolecularPartnersDetailDescription(html = '') {
  return normalizeSpace(stripHtml(extractTalentsoftOfferHtml(html)));
}

async function fetchDetail(detailUrl, expectedTitle) {
  try {
    const html = await fetchHtml(detailUrl);
    if (!html) throw new Error('detail page returned an empty body');

    const description = extractMolecularPartnersDetailDescription(html);
    const postings = extractJobPostingsLd(html);
    const matching = postings.filter((posting) => {
      if (normalizeSpace(posting.title || '').toLowerCase() !== normalizeSpace(expectedTitle).toLowerCase()) return false;
      const urls = [posting.url, posting.sameAs].filter(Boolean);
      if (!urls.length) return postings.length === 1;
      try { return urls.every((value) => new URL(value, detailUrl).href === new URL(detailUrl).href); }
      catch { return false; }
    });
    const publication = sourcePostingDateFields(matching.length === 1 ? matching[0].datePosted : '');

    const locMatch = html.match(/id="fldlocation_location_geographicalareacollection"[^>]*>([\s\S]*?)<\/p>/);
    const location = locMatch
      ? normalizeSpace(decodeEntities(locMatch[1].replace(/<[^>]+>/g, '')))
      : '';

    return { description, location, ...publication };
  } catch (err) {
    console.warn(`  ⚠️ Molecular Partners detail fetch failed (${detailUrl}): ${err?.message || err}`);
    throw new Error(`Molecular Partners detail fetch failed for ${detailUrl}`, { cause: err });
  }
}

/**
 * Fetch all Molecular Partners jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 */
export async function fetchAllMolecularPartnersJobs() {
  console.log(`🔍 Fetching ${MOLECULAR_PARTNERS_COMPANY_NAME} jobs (Talentsoft)`);
  console.log(`   Source: ${LISTING_URL}\n`);

  // Talentsoft's last page must expose its recognized visible no-results
  // state. Empty parses and repeated pages without that signal are malformed
  // snapshots, not proof that pagination ended.
  const MAX_PAGES = 20;
  const rows = [];
  const seenKeys = new Set();
  let complete = false;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = page === 1 ? LISTING_URL : `${LISTING_URL}&page=${page}`;
    const html = await fetchHtml(url);
    const pageRows = parseMolecularPartnersListing(html);
    if (page === 1 && !pageRows.length && isMolecularPartnersEmptyListingPage(html, pageRows)) {
      const evidence = `Molecular Partners Talentsoft listing ${LISTING_URL} rendered the visible "No results" empty state`;
      console.log(`  🧩 ${evidence}; publishing a verified empty snapshot.`);
      return markAuthoritativeEmptySnapshot([], evidence);
    }
    if (!pageRows.length) {
      if (page > 1 && isMolecularPartnersEmptyListingPage(html, pageRows)) {
        complete = true;
        break;
      }
      throw new Error(`Molecular Partners Talentsoft page ${page} has no offers and no recognized empty-state proof`);
    }
    for (const r of pageRows) {
      const key = r.ref || r.detailUrl;
      if (seenKeys.has(key)) throw new Error(`Molecular Partners Talentsoft pagination repeated offer ${key}`);
      seenKeys.add(key);
      rows.push(r);
    }
    console.log(`  · page ${page}: ${pageRows.length} parsed (${rows.length} unique)`);
  }
  if (!complete) throw new Error(`Molecular Partners Talentsoft pagination exceeded its ${MAX_PAGES}-page safety cap`);
  console.log(`  ✓ ${rows.length} Talentsoft offers (deduped across pages)`);
  if (!rows.length) throw new Error('Molecular Partners Talentsoft has no offers without authoritative empty-state proof');

  const jobs = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (i > 0) await new Promise((res) => setTimeout(res, DETAIL_DELAY_MS));
    const detail = await fetchDetail(r.detailUrl, r.title);
    const { description: detailText, location: detailLocation } = detail;

    const location = detailLocation || 'Zürich, Schlieren';
    const canton = inferSwissTargetCanton(location) || 'ZH';

    // Only the vacancy's own text (issue 5253): no summary of labelled
    // listing fields (Referenza/Sede) plus a company sentence in place of a
    // thin body. A body under the common 50-word floor gives no description
    // (the shared pipeline's thin-source path).
    const description = meetsSourceBodyFloor(detailText) ? detailText : '';

    const sourceLang = detectLang(description || r.title, 'en');
    const jobSlug = slugify(`${r.title} molecular-partners schlieren`);
    const urlHash = createHash('sha1').update(r.detailUrl).digest('hex').slice(0, 12);

    jobs.push({
      id: `${MOLECULAR_PARTNERS_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: MOLECULAR_PARTNERS_COMPANY_NAME,
      companyKey: MOLECULAR_PARTNERS_KEY,
      companyDomain: MOLECULAR_PARTNERS_COMPANY_DOMAIN,
      title: r.title,
      titleByLocale: { [sourceLang]: r.title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location,
      canton,
      url: r.detailUrl,
      source: `${MOLECULAR_PARTNERS_COMPANY_NAME} Dedicated Parser (Talentsoft)`,
      sourceLang,
      crawledAt: new Date().toISOString(),
      addressLocality: 'Schlieren',
      addressRegion: 'ZH',
      addressCountry: 'CH',
      country: 'CH',
      postalCode: '8952',
      category: detectCategory(r.title),
      contract: 'full-time',
      employmentType: detectEmploymentType(`${r.title} ${description}`),
      experienceLevel: detectExperienceLevel(r.title),
      sector: 'Biotecnologie / Farmaceutica',
      currency: 'CHF',
      featured: false,
      ...withLegacyPostingDay(sourcePostingDateFields(detail.datePosted)),
      applyUrl: r.detailUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    });
  }

  console.log(`\n📋 Total ${MOLECULAR_PARTNERS_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}

export { LISTING_URL };
