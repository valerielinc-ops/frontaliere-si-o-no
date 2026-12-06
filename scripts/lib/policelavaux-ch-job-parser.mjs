#!/usr/bin/env node
/**
 * Police Lavaux job parser — Fetcher and job builder.
 *
 * Source: https://www.policelavaux.ch/emplois/offres-demploi/
 *
 * Exports the 4 required functions for the crawler template:
 *   - fetchAllPolicelavauxChJobs()  — Fetch and parse all jobs
 *   - isPolicelavauxChJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()           — Validate URLs belong to this company
 *   - slugify() / stripHtml()     — Re-exported from crawler-template.mjs
 */
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { canonicalizeJobUrl, detectLang } from './dedicated-crawler-common.mjs';
import { slugify, stripHtml } from './crawler-template.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';
import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { copySpecFetchMetadata, loadSpec, runSpecInProduction } from './prospector/spec-crawler.mjs';
import {
  resolveSourceBackedSwissGeography,
  sourceBackedSwissJobAddressFields,
} from './prospector/location-evidence.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const POLICELAVAUX_CH_KEY = 'policelavaux-ch';
export const POLICELAVAUX_CH_COMPANY_NAME = 'Police Lavaux';
export const POLICELAVAUX_CH_COMPANY_DOMAIN = 'policelavaux.ch';

const CAREER_URL = 'https://www.policelavaux.ch/emplois/offres-demploi/';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(s = '') {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

/* ── Company Matchers ──────────────────────────────────────── */

/**
 * Check if a job belongs to Police Lavaux.
 * Used by the template to filter this company's jobs from the global dataset.
 */
export function isPolicelavauxChJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return (
    key === POLICELAVAUX_CH_KEY ||
    key.startsWith('policelavaux-ch-') ||
    company.includes('police lavaux') ||
    url.includes('policelavaux.ch')
  );
}

/**
 * Validate that a URL belongs to Police Lavaux's domain.
 */
export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'policelavaux.ch' || host.endsWith('.policelavaux.ch');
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

/* ── Fetcher guidato dalla spec ───────────────────────────────
 * Spec: data/prospector/crawlers/{key}.json — seed, modalita' di estrazione e
 * template degli URL di dettaglio, appresi dalla pagina reale.
 */
export function hasVerifiedEmptyPoliceLavauxListing(html) {
  if (typeof html !== 'string' || !/^\s*<!doctype\s+html/i.test(html)
      || !/<\/body\s*>\s*<\/html\s*>\s*$/i.test(html)) return false;
  const document = parse(html, { sourceCodeLocationInfo: true });
  const nodes = [];
  const visit = (node) => { nodes.push(node); for (const child of node.childNodes || []) visit(child); };
  visit(document);
  const attr = (node, name) => node.attrs?.find((item) => item.name === name)?.value || '';
  const classes = (node) => attr(node, 'class').split(/\s+/);
  const text = (node) => node.nodeName === '#text' ? node.value : (node.childNodes || []).map(text).join('');
  const headings = nodes.filter((node) => node.tagName === 'h4'
    && /découvrez nos offres emplois ci-dessous\s*:/i.test(text(node).replace(/\s+/g, ' ')));
  if (headings.length !== 1) return false;
  const siblings = headings[0].parentNode?.childNodes || [];
  const sections = siblings.slice(siblings.indexOf(headings[0]) + 1)
    .filter((node) => node.tagName === 'section' && classes(node).includes('news-home-section'));
  if (sections.length !== 1 || !sections[0].sourceCodeLocation?.endTag) return false;
  const descendants = [];
  const collect = (node) => { descendants.push(node); for (const child of node.childNodes || []) collect(child); };
  collect(sections[0]);
  const accordions = descendants.filter((node) => node.tagName === 'div' && classes(node).includes('accordion'));
  if (accordions.length !== 1 || !accordions[0].sourceCodeLocation?.endTag) return false;
  // Another populated accordion can contain offers outside the expected section.
  // Empty unrelated accordions do not contradict the empty listing evidence.
  if (nodes.some((node) => node !== accordions[0] && node.tagName
    && classes(node).includes('accordion')
    && (node.childNodes || []).some((child) => child.nodeName === '#text' ? child.value.trim() : child.tagName))) return false;
  if (descendants.some((node) => node.nodeName === '#text' ? node.value.trim() :
    node.tagName && !['section', 'div', 'h4'].includes(node.tagName))) return false;
  return accordions[0].childNodes.every((node) => node.nodeName === '#text' && !node.value.trim());
}

async function fetchJobListings() {
  const spec = loadSpec(POLICELAVAUX_CH_KEY);
  let listingPage = null;
  const listings = await runSpecInProduction(spec, {
    onPageFetched(page, requestedUrl) {
      if (requestedUrl === CAREER_URL && page?.url === CAREER_URL && page?.status === 200) listingPage = page.body;
    },
  });
  if (listings.length === 0 && listings.listingCompletion === 'incomplete'
      && (listings.fetchOutcome == null || listings.fetchOutcome === 'ok')
      && listings.fetchReceipt?.listingTerminalStatus === 200
      && hasVerifiedEmptyPoliceLavauxListing(listingPage)) {
    const evidence = `Police Lavaux: empty official offers accordion at ${CAREER_URL}`;
    const result = copySpecFetchMetadata([], listings);
    copySpecFetchMetadata(result, {
      fetchOutcome: 'ok', listingCompletion: 'complete',
      fetchReceipt: { ...listings.fetchReceipt, listingCompletion: 'complete', fetchOutcome: 'ok' },
    });
    return markAuthoritativeEmptySnapshot(result, evidence);
  }
  return listings;
}

/**
 * Fetch all Police Lavaux jobs.
 * Returns an array of ParsedJob objects (source-locale only).
 *
 * IMPORTANT: Only set source-locale fields. Other locales are filled
 * by the AI localization step and translate-pending pipeline.
 */
export async function fetchAllPolicelavauxChJobs() {
  console.log(`🔍 Fetching Police Lavaux jobs`);
  console.log(`   Source: ${CAREER_URL}\n`);

  const listings = await fetchJobListings();
  if (!listings || listings.length === 0) {
    console.warn('⚠️ No job listings returned.');
    return listings || [];
  }

  console.log(`  📋 Listings found: ${listings.length}`);

  const jobs = [];
  for (const listing of listings) {
    // TODO: Extract fields from each listing.
    // Adapt these field names to match the actual API response.
    const title = normalizeSpace(listing.title || '');
    if (!title || title.length < 3) continue;

    const sourceGeographyEvidence = {
      location: listing.location,
      addressLocality: listing.addressLocality,
      addressRegion: listing.addressRegion,
      addressCountry: listing.addressCountry,
      country: listing.country,
      postalCode: listing.postalCode,
      streetAddress: listing.streetAddress,
    };
    const resolvedGeography = resolveSourceBackedSwissGeography(listing);
    const geography = resolvedGeography
      && sourceBackedSwissJobAddressFields(sourceGeographyEvidence, resolvedGeography);
    // Required structured-data geography must come from the vacancy source.
    // Missing, foreign or non-specific values are not replaced with an HQ.
    if (!geography) continue;
    const {
      location,
      canton,
      addressLocality,
      addressRegion,
      addressCountry,
      postalCode,
      streetAddress,
    } = geography;
    const descriptionHtml = listing.description || '';
    const descriptionText = stripHtml(descriptionHtml);
    if (!descriptionText) continue;
    // The detail URL is the vacancy identity: falling back to the listing page
    // would give every posting the same `url`, `applyUrl` and `id` hash.
    if (!listing.url) continue;
    const rawUrl = String(listing.url || '').trim();
    const publicUrl = canonicalizeJobUrl(rawUrl) || rawUrl;
    const employmentType = detectEmploymentType(listing.timeType || title);

    const sourceLang = detectLang(descriptionText || title, 'fr');
    const jobSlug = slugify(`${title} ${location} policelavaux-ch ch`);
    const urlHash = createHash('sha1').update(publicUrl).digest('hex').slice(0, 12);

    const job = {
      // ── Required fields ──
      id: `policelavaux-ch-${urlHash}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: POLICELAVAUX_CH_COMPANY_NAME,
      companyKey: POLICELAVAUX_CH_KEY,
      companyDomain: POLICELAVAUX_CH_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description: descriptionText,
      descriptionByLocale: { [sourceLang]: descriptionText },
      location,
      canton,
      url: publicUrl,
      source: 'Police Lavaux Dedicated Parser',
      sourceLang,
      crawledAt: new Date().toISOString(),

      // ── Recommended fields ──
      // Prospected runtime rows retain the selected structured candidate;
      // other ATS tiers use the same fields when their client exposes them.
      addressLocality: normalizeSpace(addressLocality),
      addressRegion: normalizeSpace(addressRegion),
      addressCountry: normalizeSpace(addressCountry || 'CH'),
      country: normalizeSpace(addressCountry || 'CH'),
      postalCode: normalizeSpace(postalCode),
      streetAddress: normalizeSpace(streetAddress),
      category: detectCategory(title),
      contract: employmentType === 'PART_TIME'
        ? 'part-time'
        : employmentType === 'FULL_TIME' ? 'full-time' : 'other',
      employmentType,
      experienceLevel: detectExperienceLevel(title),
      sector: 'Altro', // TODO: Set appropriate sector
      currency: 'CHF',
      featured: false,
      // Keep publication evidence separate from observation/creation aliases.
      ...mergeSourcePostingDates({}, listing),
      applyUrl: publicUrl,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    };

    jobs.push(job);
  }

  console.log(`\n📋 Total Police Lavaux jobs discovered: ${jobs.length}`);
  return copySpecFetchMetadata(jobs, listings || []);
}
