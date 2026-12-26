#!/usr/bin/env node
/**
 * Center da Sanadad Savognin vacancy reader. The live hospital careers page
 * links to its Dualoo board. The legacy CMS readers below still interpret
 * archived listings on cds-savognin.ch.
 */
import { createHash } from 'node:crypto';
import { extractJobPostingsLd, selectJobPostingLd } from './jsonld-jobposting.mjs';
import { parseDualooDetail } from './dualoo-detail.mjs';
import { extractLinks } from './prospector/careers-trail.mjs';
import { sourcePostingDateFields, mergeSourcePostingDates } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify } from './crawler-template.mjs';
import {
  fetchHtml,
  decodeEntities,
  normalizeSpace,
  htmlToText,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
  detectHealthcareEmploymentType,
} from './hospital-custom-html-helpers.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { readAttr } from './html-attr.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const CDS_SAVOGNIN_KEY = 'cds-savognin';
export const CDS_SAVOGNIN_COMPANY_NAME = 'Center da Sanadad Savognin';

/**
 * A fragment only the crawler's former paragraph wrote (in place of a thin
 * body, or appended under 80 words), for `dropFabricatedDescriptions` on the
 * stored jobs (issue 5253).
 */
export const CDS_SAVOGNIN_FABRICATED_DESCRIPTION_RE = /ist das regionale Gesundheitszentrum für Surses und Umgebung mit Akut-, Reha- und Pflegeabteilung\./;
export const CDS_SAVOGNIN_COMPANY_DOMAIN = 'cds-savognin.ch';

const SITE_ORIGIN = 'https://cds-savognin.ch';
const PORTAL_URL = 'https://jobs.dualoo.com/portal/e14e4fum?lang=DE';
const PORTAL_DETAIL_PATH = /^\/portal\/e14e4fum\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\/detail$/i;
const DEFAULT_CITY = 'Savognin';
const DEFAULT_CANTON = 'GR';

const SPONTANEOUS_RE = /spontanbewerbung|initiativ\s*bewerbung|spontaneous/i;

/* ── Company matchers ──────────────────────────────────────── */

export function isCdsSavogninJob(job) {
  const key = String(job?.companyKey || '').toLowerCase();
  const company = String(job?.company || '').toLowerCase();
  const url = String(job?.url || '').toLowerCase();
  return (
    key === CDS_SAVOGNIN_KEY ||
    key.startsWith('cds-savognin') ||
    company.includes('center da sanadad') ||
    company.includes('cds savognin') ||
    company.includes('spital savognin') ||
    url.includes('cds-savognin.ch') ||
    url.includes('spital-savognin.ch')
  );
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (parsed.origin === 'https://jobs.dualoo.com') return PORTAL_DETAIL_PATH.test(parsed.pathname);
    if (host === 'cds-savognin.ch' || host.endsWith('.cds-savognin.ch')) return true;
    if (host === 'spital-savognin.ch' || host.endsWith('.spital-savognin.ch')) return true;
    return false;
  } catch {
    return false;
  }
}

/* ── Parser ────────────────────────────────────────────────── */

/**
 * Extract job blocks from the DE careers page.
 *
 * Each block matches:
 *   <h3 ... id="subtitle_DE:{id}:..." ...>{title}</h3>
 *   ...up to next <h3 id="subtitle_DE:...> or </section> boundary...
 *
 * We split the page at every `<h3 ... id="subtitle_DE:` opener and take the
 * subsequent slice as the block body. Heading-only sections (e.g. `id=95`
 * is "Jobs" page title, `id=179` is "Offene Stellen") are filtered:
 *   - we only keep blocks that have at least one accompanying `text1_DE:{id}`
 *     or `text2_DE:{id}` div (i.e. real vacancy markup).
 *   - we drop blocks whose title matches SPONTANEOUS_RE.
 */
export function parseCdsSavogninListing(html = '') {
  if (!html || typeof html !== 'string') return [];

  const out = [];
  const seen = new Set();

  // Find all subtitle headings with their position and id.
  const headRe = /<h3[^>]*\bid="subtitle_DE:(\d+):[^"]*"[^>]*>([\s\S]*?)<\/h3>/gi;
  const heads = [];
  let hm;
  while ((hm = headRe.exec(html)) !== null) {
    heads.push({ start: hm.index, end: headRe.lastIndex, id: hm[1], titleRaw: hm[2] });
  }

  for (let i = 0; i < heads.length; i += 1) {
    const head = heads[i];
    const next = heads[i + 1];
    const blockHtml = html.slice(head.end, next ? next.start : Math.min(head.end + 8000, html.length));

    const text1Re = new RegExp(`<div[^>]*\\bid="text1_DE:${head.id}:[^"]*"[^>]*>([\\s\\S]*?)<\\/div>`, 'i');
    const text2Re = new RegExp(`<div[^>]*\\bid="text2_DE:${head.id}:[^"]*"[^>]*>([\\s\\S]*?)<\\/div>`, 'i');
    const text1 = blockHtml.match(text1Re);
    const text2 = blockHtml.match(text2Re);

    // Require at least one accompanying text block — heading-only sections
    // (page title, section header) lack these.
    if (!text1 && !text2) continue;

    const title = normalizeSpace(decodeEntities(String(head.titleRaw).replace(/<[^>]+>/g, '')));
    if (!title || title.length < 3) continue;
    if (SPONTANEOUS_RE.test(title)) continue;
    if (seen.has(head.id)) continue;
    seen.add(head.id);

    const parts = [];
    if (text1) parts.push(htmlToText(text1[1]));
    if (text2) parts.push(htmlToText(text2[1]));

    // Optional PDF link inside the same block (extract first one).
    const pdfMatch = blockHtml.match(/<a[^>]*href="([^"]+\.pdf)"[^>]*>/i);
    const pdfUrl = pdfMatch
      ? (pdfMatch[1].startsWith('http') ? pdfMatch[1] : `https://cds-savognin.ch${pdfMatch[1].startsWith('/') ? '' : '/'}${pdfMatch[1]}`)
      : '';

    out.push({
      id: head.id,
      title,
      body: parts.filter(Boolean).join('\n\n'),
      pdfUrl,
    });
  }

  return out;
}

/**
 * Parse the vacancy "news" widget markup (initial page or AJAX response).
 *
 * Each vacancy is a `<div class="news-item">` containing an `<h4>` title, a
 * short `<div><p>` summary and a `<a class="mehrLesen" href="/DE/aktuelles/
 * {id}.html">` detail link. The numeric id in that href is the canonical
 * (stable) CMS news id.
 *
 * Spontaneous-application teasers are filtered out (no real vacancy).
 */
export function parseCdsSavogninNewsItems(html = '') {
  if (!html || typeof html !== 'string') return [];

  const out = [];
  const seen = new Set();

  const itemRe = /<div[^>]*\bclass="[^"]*\bnews-item\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*\bclass="[^"]*\bnews-item\b|<div[^>]*\bclass="loading\b|$)/gi;
  let m;
  while ((m = itemRe.exec(html)) !== null) {
    const block = m[1];

    const linkTag = (block.match(/<a\b[^>]*>/gi) ?? []).find((tag) => {
      const classes = readAttr(tag, 'class').split(/\s+/);
      return classes.some((value) => value.toLowerCase() === 'mehrlesen') &&
        /\/aktuelles\/\d+\.html/i.test(readAttr(tag, 'href'));
    });
    const detailHref = readAttr(linkTag, 'href');
    const id = detailHref.match(/\/aktuelles\/(\d+)\.html/i)?.[1] ?? '';
    if (!id) continue;
    if (seen.has(id)) continue;

    const titleMatch = block.match(/<h4[^>]*>([\s\S]*?)<\/h4>/i);
    const title = titleMatch
      ? normalizeSpace(decodeEntities(String(titleMatch[1]).replace(/<[^>]+>/g, '')))
      : '';
    if (!title || title.length < 3) continue;
    if (SPONTANEOUS_RE.test(title)) continue;

    seen.add(id);

    const detailUrl = detailHref.startsWith('http')
      ? detailHref
      : `${SITE_ORIGIN}${detailHref.startsWith('/') ? '' : '/'}${detailHref}`;

    // Short summary that follows the <h4> (best-effort fallback body).
    const summaryMatch = block.match(/<\/h4>\s*<div[^>]*>([\s\S]*?)<\/div>/i);
    const summary = summaryMatch ? htmlToText(summaryMatch[1]) : '';

    out.push({ id, title, summary, detailUrl });
  }

  return out;
}

export async function fetchAllCdsSavogninJobs({ fetchPage = fetchHtml } = {}) {
  console.log(`🏥 Fetching ${CDS_SAVOGNIN_COMPANY_NAME} jobs from ${PORTAL_URL}`);
  const listingHtml = await fetchPage(PORTAL_URL);
  const listingsById = new Map();
  for (const link of extractLinks(listingHtml, PORTAL_URL)) {
    const url = new URL(link.url);
    const match = PORTAL_DETAIL_PATH.exec(url.pathname);
    if (url.origin !== 'https://jobs.dualoo.com' || !match || SPONTANEOUS_RE.test(link.text)) continue;
    const id = match[1].toLowerCase();
    url.search = '';
    url.hash = '';
    listingsById.set(id, url.href);
  }

  const listings = [];
  for (const [id, url] of listingsById) {
    const html = await fetchPage(`${url}?lang=DE`);
    const posting = selectJobPostingLd(extractJobPostingsLd(html), { url });
    const title = normalizeSpace(posting?.title || '');
    if (SPONTANEOUS_RE.test(title)) continue;
    const address = posting?.jobLocation?.address;
    if (!title || !/^Center da Sanadad Savognin(?: SA)?$/i.test(normalizeSpace(posting?.hiringOrganization?.name || ''))
      || address?.addressCountry !== 'CH' || address?.addressLocality !== DEFAULT_CITY || !address.postalCode) {
      throw new Error(`CDS Savognin vacancy detail lacks verified identity or location: ${id}`);
    }
    const body = parseDualooDetail(html);
    if (!meetsSourceBodyFloor(body)) {
      throw new Error(`CDS Savognin vacancy detail lacks a complete source description: ${id}`);
    }
    listings.push({ id, url, title, body, address, ...sourcePostingDateFields(posting.datePosted) });
  }

  const jobs = [];

  for (const listing of listings) {
    const title = listing.title;
    const { url, address } = listing;

    const description = listing.body;

    const haystack = `${title} ${description}`;
    const sourceLang = detectLang(description || title, 'de');
    const jobSlug = slugify(`${title} ${CDS_SAVOGNIN_KEY} ${DEFAULT_CITY}`);
    const urlHash = createHash('sha1').update(`${url}|${listing.id}`).digest('hex').slice(0, 12);
    const employmentType = detectHealthcareEmploymentType(haystack);

    jobs.push({
      id: `${CDS_SAVOGNIN_KEY}-${listing.id}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: CDS_SAVOGNIN_COMPANY_NAME,
      companyKey: CDS_SAVOGNIN_KEY,
      companyDomain: CDS_SAVOGNIN_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      // Newly-discovered jobs ship source-locale-only; AI step clears this
      // flag once it fills the 3 remaining locales, otherwise the
      // translate-pending workflow picks them up.
      needsRetranslation: true,
      location: DEFAULT_CITY,
      canton: inferSwissTargetCanton(DEFAULT_CITY) || DEFAULT_CANTON,
      url,
      source: 'CDS Savognin Dedicated Parser (Dualoo)',
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: DEFAULT_CITY,
      addressRegion: DEFAULT_CANTON,
      addressCountry: 'CH',
      country: 'CH',
      postalCode: address.postalCode,
      streetAddress: address.streetAddress,
      category: detectHealthcareCategory(haystack),
      contract: employmentType === 'PART_TIME' ? 'part-time' : 'full-time',
      employmentType,
      experienceLevel: detectHealthcareExperienceLevel(haystack),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...mergeSourcePostingDates({}, listing),
      applyUrl: url,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    });

    console.log(`  ✅ ${title.substring(0, 65)} (${listing.id})`);
  }

  console.log(`\n📋 Total ${CDS_SAVOGNIN_COMPANY_NAME} jobs discovered: ${jobs.length}`);
  return jobs;
}
