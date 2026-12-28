#!/usr/bin/env node
/**
 * @outsourced-ats-needs-verification: CMS Vaud lists FSL vacancies and links
 * to their original Jobup requisitions; the employer's direct career channel
 * has not yet been checked.
 */
import { createHash } from 'node:crypto';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify } from './crawler-template.mjs';
import { getCompanyDefaults } from './crawler-location-config.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { createSourceRecordQuarantine } from './source-record-quarantine.mjs';
import {
  fetchJobupDetailDescription,
  isJobupDetailNotFoundError,
  detectEmploymentTypeFromOccupation,
} from './jobup-ch-feed-common.mjs';
import {
  decodeEntities,
  normalizeSpace,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
  detectHealthcareEmploymentType,
} from './hospital-custom-html-helpers.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const FONDATION_SOINS_LAUSANNE_KEY = 'fondation-soins-lausanne';
export const FONDATION_SOINS_LAUSANNE_COMPANY_NAME = 'Fondation Soins Lausanne';
export const FONDATION_SOINS_LAUSANNE_COMPANY_DOMAIN = 'fondationsoinslausanne.ch';

const LISTING_URL = 'https://www.cms-vaud.ch/offres-d-emploi/?job&employer=fondation%20soins%20lausanne';
const MAX_LISTING_PAGES = 10;

const HQ = getCompanyDefaults(FONDATION_SOINS_LAUSANNE_KEY) || {
  city: 'Lausanne',
  canton: 'VD',
  postalCode: '1010',
  addressRegion: 'VD',
};

function visibleText(html) {
  return normalizeSpace(decodeEntities(html.replace(/<[^>]*>/g, ' ')));
}

function parseListingPage(html) {
  const summary = html.match(/class="filters-result-info"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '';
  const count = visibleText(summary).match(/^(\d+) r[ée]sultat\(s\) pour\s*:\s*CMS de Lausanne - FSL$/i);
  if (!count) throw new Error('CMS Vaud listing missing the Fondation Soins Lausanne result count');

  const cards = [];
  for (const [, article] of html.matchAll(/<article class="job-item"[^>]*>([\s\S]*?)<\/article>/gi)) {
    const [, detailUrl, rawTitle] = article.match(
      /<a\b[^>]*href="(https:\/\/www\.jobup\.ch\/fr\/emplois\/detail\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/)"[^>]*>([\s\S]*?)<\/a>/i,
    ) || [];
    const [location, employer] = [...article.matchAll(/<span>([\s\S]*?)<\/span>/gi)]
      .map(([, field]) => visibleText(field));
    const title = visibleText(rawTitle || '').replace(/\s+-\s+Fondation Soins Lausanne$/i, '');
    if (!detailUrl || !title || !location || employer?.toLowerCase() !== FONDATION_SOINS_LAUSANNE_COMPANY_NAME.toLowerCase()) {
      throw new Error('CMS Vaud listing contains a job card without verifiable FSL identity');
    }
    cards.push({ url: detailUrl.toLowerCase(), title, location });
  }

  const pagination = html.match(/<nav class="pagination"[^>]*>([\s\S]*?)<\/nav>/i)?.[1] || '';
  const nextPath = pagination.match(/<a class="next page-numbers" href="https:\/\/www\.cms-vaud\.ch(\/offres-d-emploi\/page\/\d+\/)(?:\?[^"]*)?"/i)?.[1];
  const next = nextPath ? new URL(LISTING_URL) : null;
  if (next) next.pathname = nextPath;
  return { total: Number(count[1]), cards, next };
}

async function fetchOfficialListingCards() {
  const cardsByUrl = new Map();
  const visited = new Set();
  const timeoutMs = Number(process.env.JOBS_CRAWLER_TIMEOUT_MS) || 40000;
  let next = new URL(LISTING_URL);
  let total;
  while (next) {
    if (visited.has(next.href) || visited.size >= MAX_LISTING_PAGES) {
      throw new Error('CMS Vaud listing pagination did not finish');
    }
    visited.add(next.href);
    const response = await fetch(next.href, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      throw Object.assign(new Error('CMS Vaud listing returned HTTP ' + response.status), { status: response.status });
    }
    const page = parseListingPage(await response.text());
    if (total !== undefined && page.total !== total) throw new Error('CMS Vaud listing count changed during collection');
    total = page.total;
    for (const card of page.cards) cardsByUrl.set(card.url, card);
    next = page.next;
  }
  if (cardsByUrl.size !== total) {
    throw new Error('CMS Vaud listing incomplete: ' + cardsByUrl.size + '/' + total + ' unique FSL requisitions');
  }
  return [...cardsByUrl.values()];
}

function parseCityFromCard(location) {
  const city = location.replace(/^\d{4}\s+/, '').replace(/\s+Région lausannoise$/i, '').replace(/\s+\d+$/, '');
  return normalizeSpace(city) || HQ.city;
}

function employmentTypeFromCard(workRate = '', title = '') {
  // Card work rate is a range like "60 – 80%"; the max percent drives the
  // FULL_TIME/PART_TIME classification (shared jobup helper).
  const nums = String(workRate || '').match(/\d{1,3}/g);
  if (nums && nums.length) {
    const max = Math.max(...nums.map(Number));
    return detectEmploymentTypeFromOccupation('', String(max));
  }
  return detectHealthcareEmploymentType(title);
}

function contractFromCard(contract = '') {
  // "Durée indéterminée" → permanent. Guard against the "indéterminée"
  // substring falsely matching a "déterminée" (fixed-term) test.
  if (/ind[ée]termin/i.test(contract)) return 'full-time';
  if (/d[ée]termin[ée]e|temporaire|cdd|int[ée]rim|fixed/i.test(contract)) return 'temporary';
  return 'full-time';
}

/* ── Company matchers ──────────────────────────────────────── */

export function isFondationSoinsLausanneJob(job) {
  const key = String(job?.companyKey || '').toLowerCase();
  const company = String(job?.company || '').trim().toLowerCase();
  const url = String(job?.url || '').toLowerCase();
  if (key === FONDATION_SOINS_LAUSANNE_KEY) return true;
  // Exact employer name only — never fuzzy-match sibling foundations
  // (e.g. "Fondation de Vernand") that share the jobup search results.
  if (company === FONDATION_SOINS_LAUSANNE_COMPANY_NAME.toLowerCase()) return true;
  return false;
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'jobup.ch' || host === 'www.jobup.ch') return true;
    if (host === FONDATION_SOINS_LAUSANNE_COMPANY_DOMAIN || host.endsWith(`.${FONDATION_SOINS_LAUSANNE_COMPANY_DOMAIN}`)) return true;
    return false;
  } catch {
    return false;
  }
}

/* ── Fetch helpers ─────────────────────────────────────────── */

export async function fetchAllFondationSoinsLausanneJobs() {
  console.log('Fetching ' + FONDATION_SOINS_LAUSANNE_COMPANY_NAME + ' jobs from ' + LISTING_URL);
  const cards = await fetchOfficialListingCards();
  if (!cards.length) return [];

  const jobs = [];
  const quarantine = createSourceRecordQuarantine({
    label: FONDATION_SOINS_LAUSANNE_COMPANY_NAME,
    total: cards.length,
  });
  let detailHits = 0;

  for (const card of cards) {
    quarantine.observe();
    const city = parseCityFromCard(card.location);
    const canton = inferSwissTargetCanton(city) || HQ.canton;
    const postalCode = HQ.postalCode;

    // Description from the jobup detail JSON-LD (shared helper), and only that
    // (issue 5253): no French text of the crawler's own in its place.
    let detailDescription = '';
    let title = card.title;
    let rawPostedDate = '';
    let officiallyUnavailable = false;
    try {
      const detail = await fetchJobupDetailDescription(card.url, { includePostingDate: true, includeTitle: true });
      if (detail && typeof detail === 'object') {
        detailDescription = detail.description;
        title = detail.title || title;
        rawPostedDate = detail.rawPostedDate;
      }
    } catch (err) {
      if (isJobupDetailNotFoundError(err)) {
        quarantine.reject(card.url, 'JobUp detail page returned its official not-found page');
        officiallyUnavailable = true;
      } else {
        detailDescription = '';
      }
    }
    await new Promise((r) => setTimeout(r, 250));
    if (officiallyUnavailable) continue;
    if (detailDescription) detailHits += 1;

    // A body under the common 50-word floor gives no description (the shared
    // pipeline's thin-source path).
    const description = meetsSourceBodyFloor(detailDescription) ? detailDescription : '';

    // Without a body, the language of the FSL postings (French), not a guess
    // from the title alone ("Infirmier terrain (H/F)" reads as German): the
    // stored body the merge keeps, and the slug, sit in the `fr` slot.
    const sourceLang = description ? detectLang(description, 'fr') : 'fr';
    const slug = slugify(`${title} ${FONDATION_SOINS_LAUSANNE_KEY} ${city}`);
    const urlHash = createHash('sha1').update(card.url).digest('hex').slice(0, 12);
    const workRate = card.title.match(/\d{1,3}(?:\s*[–-]\s*\d{1,3})?\s*%/)?.[0] || '';
    const employmentType = employmentTypeFromCard(workRate, title);
    const contract = contractFromCard(card.title);

    jobs.push({
      id: `${FONDATION_SOINS_LAUSANNE_KEY}-${urlHash}`,
      slug,
      slugByLocale: { [sourceLang]: slug },
      company: FONDATION_SOINS_LAUSANNE_COMPANY_NAME,
      companyKey: FONDATION_SOINS_LAUSANNE_KEY,
      companyDomain: FONDATION_SOINS_LAUSANNE_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      // Newly-discovered jobs ship with source-locale-only fields. The shared
      // AI-localization step clears this flag when it fills the remaining 3
      // locales; if it can't (cache miss + AI quota), the flag stays and
      // `translate-pending.yml` picks the job up out-of-band.
      needsRetranslation: true,
      location: city,
      canton,
      url: card.url,
      source: 'Fondation Soins Lausanne Dedicated Parser (CMS Vaud employer listing)',
      sourceLang,
      crawledAt: new Date().toISOString(),
      addressLocality: city,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      postalCode,
      category: detectHealthcareCategory(`${title} ${description}`),
      contract,
      employmentType,
      experienceLevel: detectHealthcareExperienceLevel(title),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...sourcePostingDateFields(rawPostedDate),
      applyUrl: card.url,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
      careerSiteUrl: LISTING_URL,
    });
  }

  const publishableJobs = quarantine.settle(jobs);
  console.log(
    `\n📋 Total ${FONDATION_SOINS_LAUSANNE_COMPANY_NAME} jobs discovered: ${publishableJobs.length} (${detailHits}/${cards.length} with rich jobup.ch detail content)`,
  );
  return publishableJobs;
}
