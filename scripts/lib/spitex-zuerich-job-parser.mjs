#!/usr/bin/env node
/**
 * Spitex Zürich job parser — softgarden onlyfy.jobs.
 *
 * Spitex Zürich is the non-profit home-care provider for the city of Zürich,
 * operating ~10 neighborhood teams (Albisrieden, Affoltern, Höngg, Oerlikon,
 * Schwamendingen, Wiedikon, Wipkingen, Zentrum/D-Mobil, Psychiatrie). One of
 * the largest Swiss spitex services with several hundred nursing and FaGe
 * staff. Funded by the City of Zürich + cantonal Krankenkasse contracts.
 *
 * Public career site:
 *   https://www.spitex-zuerich.ch/jobs    (corporate)
 *   https://spitex-zuerich.onlyfy.jobs/   (onlyfy portal, server-rendered HTML)
 *
 * Listing format: onlyfy.jobs redesigned card markup (shared with Vitrea
 * Gesundheit), parsed by `parseOnlyfyListing` in onlyfy-listing-common.mjs:
 *   <a data-testid="job-card" aria-label="{Title}" href="/{lang}/job/{hash}">
 *     <h3 data-testid="job-title">{Title}</h3>
 *     <div data-testid="job-more-info">{Location} | {Type} | {Date}</div>
 *
 * Detail page: rich `<p>/<li>/<h2-6>` content blocks describing the role.
 */
import { sourcePostingDateFields, mergeSourcePostingDates } from './source-posting-date.mjs';
import { extractJobPostingLd } from './jsonld-jobposting.mjs';
import { createHash } from 'node:crypto';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify } from './crawler-template.mjs';
import { stripPersonalJobContacts } from './strip-contact-pii.mjs';
import {
  fetchHtml,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
  detectHealthcareEmploymentType,
} from './hospital-custom-html-helpers.mjs';
import { parseOnlyfyListing, onlyfyFullAdUrl, extractOnlyfyJobAdText, isOnlyfyJobAdText } from './onlyfy-listing-common.mjs';

export const SPITEX_ZUERICH_KEY = 'spitex-zuerich';
export const SPITEX_ZUERICH_COMPANY_NAME = 'Spitex Zürich';
export const SPITEX_ZUERICH_COMPANY_DOMAIN = 'spitex-zuerich.ch';

const PORTAL_BASE = 'https://spitex-zuerich.onlyfy.jobs';
const LISTING_URL = `${PORTAL_BASE}/`;
const POLITE_DELAY_MS = 250;
const DEFAULT_CITY = 'Zürich';
const DEFAULT_CANTON = 'ZH';
const DEFAULT_POSTAL = '8000';

export function isSpitexZuerichJob(job) {
  const url = String(job?.url || '').toLowerCase();
  const key = String(job?.companyKey || '').toLowerCase();
  const company = String(job?.company || '').toLowerCase();
  return (
    key === SPITEX_ZUERICH_KEY ||
    url.includes('spitex-zuerich.ch') ||
    url.includes('spitex-zuerich.onlyfy.jobs') ||
    (company.includes('spitex') && company.includes('z') && company.includes('rich'))
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'spitex-zuerich.ch'
      || host.endsWith('.spitex-zuerich.ch')
      || host === 'spitex-zuerich.onlyfy.jobs';
  } catch {
    return false;
  }
}

export function parseSpitexZuerichListing(html) {
  // softgarden/onlyfy redesigned the listing markup (2026) — shared parser
  // handles the new `data-testid="job-card"` cards for every onlyfy tenant.
  return parseOnlyfyListing(html, { portalBase: PORTAL_BASE, defaultLocation: DEFAULT_CITY });
}

// The detail URL is a client-rendered shell; the ad itself is the onlyfy
// `/job/show/{handle}/full` document (see onlyfyFullAdUrl). The former
// `<p>/<li>` sweep of the shell (capped at 30 fragments) never reached the
// role text, so every vacancy fell back to a stub the parser wrote itself.
async function fetchDetailContent(url) {
  const adUrl = onlyfyFullAdUrl(url);
  if (!adUrl) return { body: '', ...sourcePostingDateFields('') };
  try {
    const html = await fetchHtml(adUrl);
    return { body: extractOnlyfyJobAdText(html), ...sourcePostingDateFields(extractJobPostingLd(html)?.datePosted) };
  } catch {
    return { body: '', ...sourcePostingDateFields('') };
  }
}

export async function fetchAllSpitexZuerichJobs() {
  console.log(`🏠 Fetching ${SPITEX_ZUERICH_COMPANY_NAME} jobs`);
  console.log(`   Portal: ${LISTING_URL}\n`);
  let html;
  try {
    html = await fetchHtml(LISTING_URL);
  } catch (err) {
    console.warn(`⚠️ Spitex Zürich listing fetch failed: ${err?.message || err}`);
    throw err;
  }
  const items = parseSpitexZuerichListing(html);
  console.log(`  ✓ ${items.length} jobs from softgarden onlyfy listing`);
  if (!items.length) return [];
  console.log(`  📄 Fetching detail pages for rich descriptions...`);

  const jobs = [];
  let detailHits = 0;
  for (const it of items) {
    const detail = await fetchDetailContent(it.url);
    const rawDetail = detail.body;
    // The text comes from this vacancy's own ad document (addressed by its
    // handle, scoped to the ad template), not from a page that could be
    // listing chrome, so the shell-era title-overlap heuristic does not apply:
    // it rejected "Ausbildungsplatz Dipl. Pflegefachfrau/-mann HF 2026/2027"
    // because the ad says "Pflegefachperson" and "Ausbildung".
    // Only the ad itself: a consent, cookie or error page, or a body under the
    // 50-word floor, is not the vacancy's text (isOnlyfyJobAdText).
    const detailContent = isOnlyfyJobAdText(rawDetail) ? String(rawDetail).trim() : '';
    if (detailContent) detailHits++;
    await new Promise((r) => setTimeout(r, POLITE_DELAY_MS));
    // The ad as published, plus the listing's workload.
    // Without the ad the parser used to write a stub of its own ("<Titel> bei
    // Spitex Zürich, <Ort>, Schweiz." with Standort/Bereich/Bewerbung bullets,
    // SPITEX_ZUERICH_FABRICATED_DESCRIPTION_RE); a vacancy without text now gets no
    // description and takes the pipeline's thin-source path.
    const description = detailContent
      ? stripPersonalJobContacts([
        detailContent,
        it.employmentTypeStr ? `• Arbeitszeit: ${it.employmentTypeStr}` : '',
      ].filter(Boolean).join('\n\n'), detectLang(detailContent, 'de'))
      : '';

    const sourceLang = detectLang(description || it.title, 'de');
    const jobSlug = slugify(`${it.title} ${SPITEX_ZUERICH_KEY} ${it.location}`);
    const urlHash = createHash('sha1').update(it.url).digest('hex').slice(0, 12);

    jobs.push({
      id: `${SPITEX_ZUERICH_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: SPITEX_ZUERICH_COMPANY_NAME,
      companyKey: SPITEX_ZUERICH_KEY,
      companyDomain: SPITEX_ZUERICH_COMPANY_DOMAIN,
      title: it.title,
      titleByLocale: { [sourceLang]: it.title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      // Newly-discovered jobs ship source-locale-only; AI step clears this flag
      // once it fills the 3 remaining locales, otherwise translate-pending
      // picks them up.
      needsRetranslation: true,
      location: it.location || DEFAULT_CITY,
      canton: DEFAULT_CANTON,
      url: it.url,
      source: 'Spitex Zürich Dedicated Parser (softgarden onlyfy.jobs)',
      sourceLang,
      crawledAt: new Date().toISOString(),
      addressLocality: it.location || DEFAULT_CITY,
      addressRegion: DEFAULT_CANTON,
      addressCountry: 'CH',
      country: 'CH',
      postalCode: DEFAULT_POSTAL,
      category: detectHealthcareCategory(it.title),
      contract: detectHealthcareEmploymentType(it.employmentTypeStr + ' ' + it.title) === 'PART_TIME'
        ? 'part-time'
        : 'full-time',
      employmentType: detectHealthcareEmploymentType(it.employmentTypeStr + ' ' + it.title),
      experienceLevel: detectHealthcareExperienceLevel(it.title),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates({}, detail),
      applyUrl: it.url,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    });
  }
  console.log(`📋 Total ${SPITEX_ZUERICH_COMPANY_NAME} jobs discovered: ${jobs.length} (${detailHits}/${items.length} with rich detail content)`);
  return jobs;
}

/**
 * The whole stub the parser used to write without the ad: "<Titel> bei Spitex
 * Zürich, <Ort>, Schweiz." and its Arbeitszeit/Standort/Bereich/Bewerbung
 * bullets, and nothing else. Anchored at both ends, so an ad that quotes one
 * of these lines is never taken for it.
 */
export const SPITEX_ZUERICH_FABRICATED_DESCRIPTION_RE =
  /^[^\n]{3,300} bei Spitex Zürich, [^\n]{1,120}, Schweiz\.\n\n(?:• Arbeitszeit: [^\n]{1,120}\n)?• Standort: [^\n]{0,120}\n• Bereich: Ambulante Pflege und Hauswirtschaft\n• Bewerbung über das softgarden onlyfy\.jobs-Karriereportal von Spitex Zürich\s*$/;
