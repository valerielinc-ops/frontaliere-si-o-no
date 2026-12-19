#!/usr/bin/env node
/**
 * Klinik Schloss Mammern (TG) job parser — WordPress + Elementor on `ksm-jobs.ch`.
 *
 * Public career site: https://ksm-jobs.ch/
 *   → individual jobs at /job/{slug}/
 *
 * The WP REST API for the `job` CPT is locked down (401); however, the
 * AIOSEO `/jobs-sitemap.xml` exposes the full list of canonical job URLs.
 * Detail pages are rendered with Elementor — the job body lives between the
 * "Das Aufgabengebiet:" / "Aufgabengebiet:" intro and the in-page benefits
 * block ("Deine Benefits"), which we use as the stop marker.
 *
 * Klinik Schloss Mammern AG is a 440-employee 5-discipline rehabilitation
 * clinic on Lake Constance (Mammern, 8265, canton TG). Family-owned since
 * 1889. ~14 open positions at parser creation, all German-language.
 */
import { createHash } from 'node:crypto';
import { extractJobPostingLd } from './jsonld-jobposting.mjs';
import { sourcePostingDateFields, mergeSourcePostingDates, withLegacyPostingDay } from './source-posting-date.mjs';
import { detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripScriptsAndStyles } from './crawler-template.mjs';
import {
  fetchHtml,
  decodeEntities,
  normalizeSpace,
  locateTagByAttribute,
  extractBalancedTagBlock,
  detectHealthcareCategory,
  detectHealthcareExperienceLevel,
  detectHealthcareEmploymentType,
} from './hospital-custom-html-helpers.mjs';
import { htmlToTextLines } from './html-to-text-lines.mjs';

export const KLINIK_SCHLOSS_MAMMERN_KEY = 'klinik-schloss-mammern';
export const KLINIK_SCHLOSS_MAMMERN_COMPANY_NAME = 'Klinik Schloss Mammern';
export const KLINIK_SCHLOSS_MAMMERN_COMPANY_DOMAIN = 'klinik-schloss-mammern.ch';

const SITEMAP_URL = 'https://ksm-jobs.ch/jobs-sitemap.xml';
const PUBLIC_CAREER_URL = 'https://ksm-jobs.ch/';
const KSM_ORIGIN = 'https://ksm-jobs.ch';

export function isKlinikSchlossMammernJob(job) {
  if (job?.companyKey === KLINIK_SCHLOSS_MAMMERN_KEY) return true;
  const url = String(job?.url || '').toLowerCase();
  return url.includes('ksm-jobs.ch') || url.includes('klinik-schloss-mammern.ch');
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'ksm-jobs.ch'
      || host.endsWith('.ksm-jobs.ch')
      || host === 'klinik-schloss-mammern.ch'
      || host.endsWith('.klinik-schloss-mammern.ch');
  } catch {
    return false;
  }
}

/**
 * Slugs of evergreen marketing pages exposed in the jobs sitemap that are not
 * real openings (talent pool teaser, generic apprenticeship landing pages…).
 */
const EVERGREEN_SLUGS = new Set([
  'talentierte-fachkraefte',
]);

/**
 * Fail-closed gate for KSM job URLs: HTTPS, exact `ksm-jobs.ch` origin, exact
 * `/job/<slug>/` route. A relative path resolves against the public career
 * site. Anything else (off-domain, non-HTTPS, wrong route) returns `null`.
 */
export function normalizeKsmJobUrl(rawUrl = '') {
  try {
    const url = new URL(String(rawUrl || '').trim(), PUBLIC_CAREER_URL);
    const isJobPath = /^\/job\/[^/]+\/?$/i.test(url.pathname);
    if (url.protocol !== 'https:' || url.origin !== KSM_ORIGIN || url.username || url.password || !isJobPath) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

function decodeSitemapLoc(value = '') {
  const cdata = String(value).match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/i);
  if (cdata) return cdata[1].trim();
  const text = String(value);
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .trim();
}

/** Parse the AIOSEO sitemap → array of canonical job URLs. */
export function parseJobsSitemap(xml = '') {
  const source = String(xml || '').replace(/^\uFEFF/, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  const urlsetOpen = [...source.matchAll(/<urlset\b[^>]*>/gi)];
  const urlsetClose = [...source.matchAll(/<\/urlset\s*>/gi)];
  if (urlsetOpen.length !== 1 || urlsetClose.length !== 1 || /<!DOCTYPE/i.test(source)) {
    throw new Error('Klinik Schloss Mammern sitemap has no single valid urlset envelope.');
  }
  const beforeRoot = source.slice(0, urlsetOpen[0].index)
    .replace(/<\?xml-stylesheet\b[^?]*\?>/gi, '')
    .replace(/<\?xml\b[^?]*\?>/i, '')
    .trim();
  const afterRoot = source.slice(urlsetClose[0].index + urlsetClose[0][0].length).trim();
  if (beforeRoot || afterRoot) throw new Error('Klinik Schloss Mammern sitemap has content outside its urlset envelope.');
  const bodyStart = urlsetOpen[0].index + urlsetOpen[0][0].length;
  const bodyEnd = urlsetClose[0].index;
  if (bodyEnd < bodyStart) throw new Error('Klinik Schloss Mammern sitemap urlset is malformed.');
  const body = source.slice(bodyStart, bodyEnd);
  const urlTags = [...body.matchAll(/<\/?url\b[^>]*>/gi)];
  const urlBlocks = [...body.matchAll(/<url\b[^>]*>([\s\S]*?)<\/url\s*>/gi)];
  const locTags = [...body.matchAll(/<\/?loc\b[^>]*>/gi)];
  if (urlTags.length !== urlBlocks.length * 2 || locTags.length !== urlBlocks.length * 2) {
    throw new Error('Klinik Schloss Mammern sitemap contains an incomplete url record.');
  }

  const out = [];
  const seen = new Set();
  for (const [index, urlMatch] of urlBlocks.entries()) {
    const locMatches = [...urlMatch[1].matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc\s*>/gi)];
    if (locMatches.length !== 1) {
      throw new Error(`Klinik Schloss Mammern sitemap url record ${index + 1} has ${locMatches.length} loc elements.`);
    }
    const rawUrl = decodeSitemapLoc(locMatches[0][1]);
    if (!rawUrl) throw new Error(`Klinik Schloss Mammern sitemap url record ${index + 1} has an empty loc.`);
    const safeUrl = normalizeKsmJobUrl(rawUrl);
    if (!safeUrl) throw new Error(`Klinik Schloss Mammern sitemap contains an unsupported job URL: ${rawUrl}`);
    // Keep the source spelling for absolute URLs: it is part of the existing
    // ID/output contract (the SHA-1 below hashes this exact value). The
    // normalized form is the trust gate and supplies an absolute value only
    // for relative sitemap entries that had no usable output URL before.
    const url = /^[a-z][a-z\d+.-]*:/i.test(rawUrl) ? rawUrl : safeUrl;
    if (seen.has(safeUrl)) throw new Error(`Klinik Schloss Mammern sitemap repeats job URL ${safeUrl}.`);
    seen.add(safeUrl);
    const slug = new URL(safeUrl).pathname.replace(/\/$/, '').split('/').pop();
    if (EVERGREEN_SLUGS.has(slug)) continue;
    out.push(url);
  }
  return out;
}

/**
 * The posting's own text: the text-editor widgets of the Elementor post
 * content (clinic paragraph, tasks, profile, offer, application documents),
 * lists kept. The benefit icons, the contact person and the apply button of
 * the same template are other widgets and stay out.
 *
 * @param {string} html
 * @returns {string}
 */
function extractKsmPostContent(html = '') {
  const widget = locateTagByAttribute(html, 'class="[^"]*elementor-widget-theme-post-content[^"]*"', { skipVoidTags: true });
  if (!widget) return '';
  const block = extractBalancedTagBlock(widget.rest, widget.tagName, 200000);
  const parts = [];
  const editorRe = /<div[^>]*class="[^"]*elementor-widget-text-editor[^"]*"[^>]*>/g;
  let m;
  while ((m = editorRe.exec(block))) {
    const text = htmlToTextLines(extractBalancedTagBlock(block.slice(m.index + m[0].length), 'div', 100000));
    if (text) parts.push(text);
  }
  return parts.join('\n\n').trim();
}

/**
 * Extract title + description from a KSM detail page.
 * Title = first `<h1 class="elementor-heading-title">…</h1>`.
 * Description = the text of the Elementor post content
 * (`extractKsmPostContent`). Pages without it fall back to the text between
 * the "Aufgabengebiet" intro and the benefits/footer sections; a page with
 * neither gives no description. The crawler used to take the first 30 lines
 * of the page then — the site menu, published as a column of empty bullets
 * on the apprenticeship pages.
 */
export function extractKsmDetail(html = '') {
  if (!html) return { title: '', description: '' };

  const cleanHtml = stripScriptsAndStyles(html);
  // Title from the first elementor heading
  const h1 = cleanHtml.match(/<h1\s+class="elementor-heading-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/);
  const title = h1 ? normalizeSpace(decodeEntities(h1[1].replace(/<[^>]+>/g, ' '))) : '';

  const postContent = extractKsmPostContent(cleanHtml);
  if (postContent) return { title, description: postContent };

  // Convert body to lines
  const txt = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/li>/gi, '')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ');
  const lines = decodeEntities(txt)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const startMarkers = /^(?:Das\s+)?Aufgabengebiet|^Deine Aufgaben|^Ihre Aufgaben|^Aufgaben\s*:/i;
  const stopMarkers = /^Deine Benefits$|^Unser Job-Newsletter|^Impressum\s*\||^Datenschutz\s*\||^Bewerbungsschluss|^Jetzt bewerben$|^Du hast Fragen/i;

  const startIdx = lines.findIndex((l) => startMarkers.test(l));
  if (startIdx < 0) return { title, description: '' };
  const stopIdx = lines.findIndex((l, i) => i > startIdx && stopMarkers.test(l));
  const slice = lines.slice(startIdx, stopIdx > 0 ? stopIdx : Math.min(lines.length, startIdx + 80));
  const description = slice.join('\n')
    // Collapse the bullet character that the line splitter leaves behind.
    .replace(/^•\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, description };
}

/**
 * Fetch and parse a single KSM detail page. Fails closed (never calls
 * `fetchHtml`) for any URL outside `https://ksm-jobs.ch/job/<slug>/`.
 */
export async function fetchKsmDetailPage(detailUrl) {
  const safeUrl = normalizeKsmJobUrl(detailUrl);
  if (!safeUrl) return null;
  // `new URL()` has already encoded raw Unicode. Encode literal `+` as path
  // data too; otherwise the KSM origin can interpret it differently.
  const fetchUrl = safeUrl.replace(/\+/g, '%2B');
  const detailHtml = await fetchHtml(fetchUrl);
  const posting = extractJobPostingLd(detailHtml);
  const identities = [posting?.url, posting?.sameAs].flat().filter((value) => value != null);
  const sameVacancy = identities.length > 0 && identities.every((value) => {
    if (typeof value !== 'string' || !value.trim()) return false;
    return normalizeKsmJobUrl(value) === normalizeKsmJobUrl(detailUrl);
  });
  return {
    ...extractKsmDetail(detailHtml),
    ...sourcePostingDateFields(sameVacancy ? posting?.datePosted : ''),
  };
}

export async function fetchAllKlinikSchlossMammernJobs() {
  console.log(`🏥 Fetching ${KLINIK_SCHLOSS_MAMMERN_COMPANY_NAME} jobs`);
  console.log(`   Sitemap: ${SITEMAP_URL}`);
  console.log(`   Public:  ${PUBLIC_CAREER_URL}\n`);

  const xml = await fetchHtml(SITEMAP_URL);
  const urls = parseJobsSitemap(xml);
  console.log(`  ✓ ${urls.length} job URLs in sitemap`);
  if (!urls.length) return [];

  const jobs = [];
  let detailHits = 0;

  for (const detailUrl of urls) {
    let title = '';
    let description = '';
    let publication = sourcePostingDateFields('');
    try {
      const d = await fetchKsmDetailPage(detailUrl);
      if (d) {
        title = d.title;
        description = d.description;
        publication = mergeSourcePostingDates({}, d);
        if (description) detailHits++;
      }
    } catch (err) {
      console.log(`     ⚠ detail fetch failed for ${detailUrl}: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 200));

    if (!title) {
      // Derive a title from the slug as a last resort.
      const slugFromUrl = detailUrl.replace(/\/$/, '').split('/').pop() || '';
      title = slugFromUrl.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    }
    // A page without text gives no description (thin-source path). The
    // crawler used to write "<Titel> — Klinik Schloss Mammern, Mammern (TG).
    // Privatklinik für Rehabilitation…" instead.

    const sourceLang = detectLang(description || title, 'de');
    const jobSlug = slugify(`${title} ${KLINIK_SCHLOSS_MAMMERN_KEY} mammern`);
    const urlHash = createHash('sha1').update(detailUrl).digest('hex').slice(0, 12);

    jobs.push({
      id: `${KLINIK_SCHLOSS_MAMMERN_KEY}-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: KLINIK_SCHLOSS_MAMMERN_COMPANY_NAME,
      companyKey: KLINIK_SCHLOSS_MAMMERN_KEY,
      companyDomain: KLINIK_SCHLOSS_MAMMERN_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      // Newly-discovered jobs ship with source-locale-only fields. The shared
      // AI-localization step clears this flag when it fills the remaining 3
      // locales; if it can't (cache miss + AI quota), the flag stays and
      // `translate-pending.yml` picks the job up out-of-band. Without this
      // flag the locale-completeness gate trips before translation can run.
      needsRetranslation: true,
      location: 'Mammern',
      canton: 'TG',
      url: detailUrl,
      source: `${KLINIK_SCHLOSS_MAMMERN_COMPANY_NAME} Dedicated Parser (WordPress sitemap + Elementor detail)`,
      sourceLang,
      crawledAt: new Date().toISOString(),

      addressLocality: 'Mammern',
      addressRegion: 'TG',
      addressCountry: 'CH',
      country: 'CH',
      postalCode: '8265',
      category: detectHealthcareCategory(title),
      contract: 'full-time',
      employmentType: detectHealthcareEmploymentType(title),
      experienceLevel: detectHealthcareExperienceLevel(title),
      sector: 'Sanità / Ospedali',
      currency: 'CHF',
      featured: false,
      ...withLegacyPostingDay(publication),
      applyUrl: detailUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    });
  }

  console.log(`\n📋 Total ${KLINIK_SCHLOSS_MAMMERN_COMPANY_NAME} jobs discovered: ${jobs.length} (${detailHits}/${urls.length} with rich detail content)`);
  return jobs;
}

export { PUBLIC_CAREER_URL, SITEMAP_URL };

/**
 * Fragments only the crawler once wrote: its substitute sentence, and the
 * column of empty bullets it took from the site menu when a page had no
 * "Aufgabengebiet" marker.
 */
export const KLINIK_SCHLOSS_MAMMERN_FABRICATED_DESCRIPTION_RE =
  /— Klinik Schloss Mammern, Mammern \(TG\)\. Privatklinik für Rehabilitation|(?:^|\n)•\n•\n•\n•\n•/;
