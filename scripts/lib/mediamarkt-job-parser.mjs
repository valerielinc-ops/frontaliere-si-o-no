#!/usr/bin/env node
/** Offerte svizzere dal portale SuccessFactors di MediaMarkt. */
import { createCrawlerDetailSnapshotFailure, slugify } from './crawler-template.mjs';
import { fetchHtml } from './hospital-custom-html-helpers.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';
import { parseCsbSearchResults, parseCsbDetailPage } from './successfactors-shared-job-parser-common.mjs';
import { looksLikeAntiBotChallenge } from './jina-proxy.mjs';
import { successFactorsPostingDateFields } from './ats-clients/successfactors-client.mjs';
import { meetsSourceBodyFloor } from './source-body-floor.mjs';
import { resolveSwissPostalCodePlace } from './swiss-locality-directory.mjs';
import { inferSwissTargetCanton } from './target-swiss-locations.mjs';

/* ── Constants ─────────────────────────────────────────────── */

export const MEDIAMARKT_KEY = 'mediamarkt';
export const MEDIAMARKT_COMPANY_NAME = 'MediaMarkt';
export const MEDIAMARKT_COMPANY_DOMAIN = 'mediamarkt.ch';

const CAREER_HOST = 'careers.mediamarktsaturn.com';
const CAREER_ORIGIN = `https://${CAREER_HOST}`;
const CAREER_URL = `${CAREER_ORIGIN}/search/?locationsearch=CH&locale=de_CH`;
const JOB_PATH = /^\/MediaMarktCH\/job\/[^/]+\/(\d+)\/$/u;
const SECTOR = 'Commercio al dettaglio / Elettronica';

/* ── Helpers ───────────────────────────────────────────────── */

function normalize(value = '') {
  return String(value || '').trim().toLowerCase();
}

function normalizeSpace(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function localeToLang(locale = '') {
  const lang = String(locale || '').slice(0, 2).toLowerCase();
  return ['de', 'fr', 'it', 'en'].includes(lang) ? lang : 'de';
}

function detectCategory(title = '', businessArea = '') {
  const t = normalize(`${title} ${businessArea}`);
  if (/\b(logist|lager|warehouse|logistics|warenannahme)/.test(t)) return 'Logistica';
  if (/\b(vendita|verkauf|sales|commerce|retail|kasse|kundendienst|store|markt)/.test(t)) return 'Commerciale';
  if (/\b(techni|tecnic|mecanic|elektr|install)/.test(t)) return 'Tecnica';
  if (/\b(ingegner|engineer|entwickl)/.test(t)) return 'Ingegneria';
  if (/\b(admin|segret|contab|buchhalt|account)/.test(t)) return 'Amministrazione';
  if (/\b(it|software|develop|programm)/.test(t)) return 'IT';
  if (/\b(hr|human|risorse|personal)/.test(t)) return 'Risorse Umane';
  if (/\b(market|kommunik|comunicaz)/.test(t)) return 'Marketing';
  return 'Altro';
}

function detectExperienceLevel(title = '', careerLevel = '') {
  const t = normalize(`${title} ${careerLevel}`);
  if (/\b(praktik|praktikum|stage|stagiair|intern|apprendist|lehrling|lernend|apprenti)/.test(t)) return 'intern';
  if (/\b(junior|jr)/.test(t)) return 'junior';
  if (/\b(senior|sr|lead|head|director|dirett|chef|verantwort|responsab)/.test(t)) return 'senior';
  return 'mid';
}

function detectEmploymentType(value = '') {
  const t = normalize(value);
  if (/\b(part[ -]?time|teilzeit|tempo parziale|temps partiel)/.test(t)) return 'PART_TIME';
  if (/\b(full[ -]?time|vollzeit|tempo pieno|temps plein)/.test(t)) return 'FULL_TIME';
  return 'OTHER';
}

/* ── Company matchers ──────────────────────────────────────── */

export function isMediamarktJob(job) {
  const key = normalize(job?.companyKey || job?.company || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const company = normalize(job?.company || '');
  const url = normalize(job?.url || '');

  return key === MEDIAMARKT_KEY
    || key.startsWith('mediamarkt-')
    || company.includes('mediamarkt')
    || url.includes('mediamarkt.ch')
    || url.includes('mediamarktsaturn.com');
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === MEDIAMARKT_COMPANY_DOMAIN
      || host.endsWith(`.${MEDIAMARKT_COMPANY_DOMAIN}`)
      || host === CAREER_HOST
      || host.endsWith('.mediamarktsaturn.com');
  } catch {
    return false;
  }
}

export function parseMediamarktListing(html) {
  const resultTables = scanMarkupStartTags(html, 'table').filter(({ raw }) =>
    readAttr(raw, 'id') === 'searchresults');
  const label = resultTables.length === 1 ? readAttr(resultTables[0].raw, 'aria-label') : '';
  // L'etichetta segue la lingua della risposta: «Results 1 to 20 of 20», «Ergebnisse 1 bis 20 von 20».
  const range = /\b(\d+)\s+\p{L}+\s+(\d+)\s+\p{L}+\s+(\d+)$/u.exec(label);
  if (!range || looksLikeAntiBotChallenge(html)) {
    throw new Error('MediaMarkt: conteggio dei risultati assente o ambiguo');
  }
  const [first, last, total] = range.slice(1).map(Number);
  const rows = parseCsbSearchResults(html, { includeUntitled: true });
  if (first < 1 || last < first || last > total || rows.length !== last - first + 1) {
    throw new Error('MediaMarkt: pagina risultati incompleta');
  }
  return { first, last, total, rows };
}

export async function fetchAllMediamarktJobs({
  existingJobs = [],
  fetchPage = fetchHtml,
  detailDelayMs = 1000,
} = {}) {
  const waitBetweenRequests = () => new Promise((resolve) => setTimeout(resolve, detailDelayMs));
  const seenIds = new Set();
  const records = [];
  let offset = 0;
  let total;
  for (let page = 0; page < 50 && (total === undefined || offset < total); page += 1) {
    const url = new URL(CAREER_URL);
    if (offset) url.searchParams.set('startrow', String(offset));
    if (page > 0 && detailDelayMs > 0) await waitBetweenRequests();
    const listing = parseMediamarktListing(await fetchPage(url.href));
    total ??= listing.total;
    if (listing.first !== offset + 1 || listing.total !== total) {
      throw new Error('MediaMarkt: paginazione incoerente');
    }
    offset = listing.last;
    for (const record of listing.rows) {
      if (seenIds.has(record.jobId)) throw new Error('MediaMarkt: offerta ripetuta nella ricerca');
      seenIds.add(record.jobId);
      if (JOB_PATH.test(record.relUrl)) records.push(record);
    }
  }
  if (offset !== total || records.length === 0) throw new Error('MediaMarkt: ricerca CH incompleta');

  const jobs = [];
  let rejected = 0;
  for (const { title, relUrl, jobId } of records) {
    if (detailDelayMs > 0) await waitBetweenRequests();
    const url = new URL(relUrl, CAREER_ORIGIN).href;
    const html = await fetchPage(url);
    const posting = scanMarkupStartTags(html).some(({ raw }) =>
      /^https?:\/\/schema\.org\/JobPosting$/u.test(readAttr(raw, ['itemtype']) || ''));
    const detail = parseCsbDetailPage(html);
    const streetField = scanMarkupStartTags(html, 'meta').find(({ raw }) =>
      readAttr(raw, ['itemprop']) === 'streetAddress');
    const composite = /^([^,]+),\s*CH,\s*(\d{4})$/u.exec(
      normalizeSpace(streetField && readAttr(streetField.raw, ['content'])),
    );
    const location = composite?.[1].trim();
    const postalCode = composite?.[2];
    const postalPlace = postalCode && resolveSwissPostalCodePlace(postalCode);
    const canton = postalPlace?.canton || (location && inferSwissTargetCanton(location));
    const description = detail?.descriptionText || '';
    if (looksLikeAntiBotChallenge(html)) throw new Error(`MediaMarkt: accesso bloccato alla scheda ${jobId}`);
    const missing = [
      ...(title.length < 3 ? ['titolo'] : []),
      ...(!location || !canton ? ['sede'] : []),
      ...(!posting || !meetsSourceBodyFloor(description) ? ['corpo'] : []),
    ];
    if (missing.length) {
      console.warn(`MediaMarkt: scheda ${jobId}, campi mancanti: ${missing.join(', ')}`);
      rejected += 1;
      continue;
    }

    const sourceLang = localeToLang(detail.language);
    const jobSlug = slugify(`${title} mediamarkt ${location} ch`);
    const employmentType = detectEmploymentType(title);
    jobs.push({
      id: `mediamarkt-${jobId}`,
      slug: jobSlug,
      slugByLocale: { [sourceLang]: jobSlug },
      company: MEDIAMARKT_COMPANY_NAME,
      companyKey: MEDIAMARKT_KEY,
      companyDomain: MEDIAMARKT_COMPANY_DOMAIN,
      title,
      titleByLocale: { [sourceLang]: title },
      description,
      descriptionByLocale: { [sourceLang]: description },
      location,
      canton,
      url,
      source: 'MediaMarkt SuccessFactors',
      sourceLang,
      crawledAt: new Date().toISOString(),
      addressLocality: location,
      postalCode,
      addressRegion: canton,
      addressCountry: 'CH',
      country: 'CH',
      category: detectCategory(title),
      employmentType,
      contract: employmentType === 'PART_TIME' ? 'part-time'
        : employmentType === 'FULL_TIME' ? 'full-time' : 'other',
      experienceLevel: detectExperienceLevel(title),
      sector: SECTOR,
      currency: 'CHF',
      featured: false,
      ...successFactorsPostingDateFields(detail.postedDate),
      applyUrl: url,
      requirements: [],
      requirementsByLocale: { [sourceLang]: [] },
    });
  }
  const detailDrop = { candidates: records.length, gone: 0, rejected };
  if (rejected / records.length > 0.20) {
    throw createCrawlerDetailSnapshotFailure(
      `MediaMarkt: schede incomplete ${rejected}/${records.length}, oltre il 20%`, records.length, rejected,
    );
  }
  const partialDetails = rejected ? {
    fetchOutcome: 'source_extraction_failed',
    incompleteDetailSnapshot: true,
    discoveredCount: records.length,
    detailDrop,
  } : {};
  const currentIds = new Set(records.map(({ jobId }) => `mediamarkt-${jobId}`));
  const retiredSourceProof = existingJobs.flatMap((job) => {
    if (job.companyKey !== MEDIAMARKT_KEY || !isTrustedDomain(job.url)) return [];
    const { hostname, pathname } = new URL(job.url);
    if (hostname !== CAREER_HOST) return [];
    const sourceId = (JOB_PATH.exec(pathname) || /^\/job-invite\/(\d+)\/$/u.exec(pathname))?.[1];
    if (!sourceId || currentIds.has(`mediamarkt-${sourceId}`)) return [];
    return [{ job, definitive: true, reason: 'Ricerca MediaMarkt CH completa: offerta assente' }];
  });
  return Object.assign(jobs, {
    retiredSourceProof: rejected ? [] : retiredSourceProof,
    ...partialDetails,
  });
}
