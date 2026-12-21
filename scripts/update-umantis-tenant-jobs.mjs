#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { UmantisAdapter } from './lib/ats-adapters/umantis-adapter.mjs';
import { runStandardCrawlerPipeline, slugify } from './lib/crawler-template.mjs';
import { detectLang } from './lib/dedicated-crawler-common.mjs';
import { extractUmantisNextPageQuery, decodeEntities, parseUmantisListing, extractUmantisDetailContent } from './lib/umantis-listing-common.mjs';
import { createSpecUrlPolicy } from './lib/prospector/public-fetch-policy.mjs';
import { politeFetch } from './lib/prospector/polite-fetch.mjs';
import { extractDetailFields } from './lib/prospector/extract.mjs';
import { extractUmantisDetailFields } from './lib/prospector/umantis-detail.mjs';
import { evaluateSourceBackedSwissGeography } from './lib/prospector/location-evidence.mjs';
import { resolveVacancyCanton } from './lib/vacancy-canton.mjs';
import { isKnownSwissMunicipalityInCanton, normalizeSwissCantonCode } from './lib/target-swiss-locations.mjs';
import { settleVacancyLocations, VacancyLocationError } from './lib/vacancy-location-exclusion.mjs';

const SCHAFFHAUSEN_SCHULEN_KEY = 'umantis-schaffhausen-schulen';
const tenants = {
  [SCHAFFHAUSEN_SCHULEN_KEY]: ['recruitingapp-2929.umantis.com', '/Jobs/All', 'Schulen Kanton Schaffhausen', 'SH', 'de'],
};

const companyKey = process.argv[2];
const tenant = tenants[companyKey];
if (!tenant) throw new Error('Specify a registered Umantis tenant');
const [host, listingPath, company, canton, defaultSourceLang] = tenant;
const origin = `https://${host}`;
const isTrustedDomain = (rawUrl) => {
  try { return new URL(rawUrl).origin === origin; } catch { return false; }
};
const adapter = new UmantisAdapter();

async function fetchPage(url) {
  if (!isTrustedDomain(url)) throw new Error(`Unexpected Umantis origin: ${url}`);
  const policy = createSpecUrlPolicy({ seedUrls: [origin] });
  const urlPolicy = (hop) => {
    if (!isTrustedDomain(hop)) throw new Error(`Unexpected Umantis redirect: ${hop}`);
    return policy(hop);
  };
  let result;
  try {
    result = await politeFetch(url, { hostDelayMs: 1100, urlPolicy, dispatcher: policy.dispatcher });
  } finally {
    await policy.dispatcher.close();
  }
  if (!result.ok) throw new Error(`Umantis fetch failed (${result.status}): ${url} ${result.error || ''}`);
  return result;
}

async function fetchJobs() {
  const listings = new Map();
  const requestedPages = new Set();
  const visitedPages = new Set();
  let next = origin + listingPath;
  while (next) {
    if (requestedPages.has(next) || requestedPages.size >= 30) throw new Error('Incomplete Umantis pagination');
    requestedPages.add(next);
    const { body: html, url } = await fetchPage(next);
    const query = extractUmantisNextPageQuery(html);
    const nextPage = query ? origin + listingPath + (listingPath.includes('?') ? '&' : '?') + query : '';
    // Beyond the last page Umantis redirects to page one, sometimes with an
    // explicit p1 cursor absent from the initial URL.
    if (url !== next && (visitedPages.has(url) || requestedPages.has(nextPage))) break;
    visitedPages.add(url);
    const { jobs } = adapter.parseListingPage(html, url);
    if (!jobs.length) throw new Error('Empty Umantis listing page');
    const rows = new Map(parseUmantisListing(html).entries.map((row) => [row.id, row]));
    for (const job of jobs) listings.set(job.vacancyId, { ...job, row: rows.get(job.vacancyId) });
    next = nextPage;
  }

  const crawledAt = new Date().toISOString();
  const results = [];
  for (const { title, applicationUrl: url, vacancyId, row } of listings.values()) {
    const result = await Promise.allSettled([parseVacancy({ title, url, vacancyId, crawledAt, row })]);
    results.push(result[0]);
  }
  const { values, locationExclusions } = settleVacancyLocations(companyKey, results);
  const jobs = values.filter(Boolean);
  if (!jobs.length) throw new Error('No eligible Umantis vacancies');
  return Object.assign(jobs, { locationExclusions, discoveredCount: listings.size });
}

function workplaceLabels(html) {
  const plain = (text) => decodeEntities(text.replace(/<[^>]*>/gu, ' ')).replace(/\s+/gu, ' ').trim();
  const workplaces = new Set();
  for (const [, row] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)) {
    const cells = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/giu)].map((cell) => plain(cell[1]));
    const label = cells.findIndex((cell) => /^(?:Arbeitsort|Dienstort|Lieu de travail)\s*:?$/iu.test(cell));
    if (label >= 0 && cells[label + 1]) workplaces.add(cells[label + 1]);
  }
  for (const [, item] of html.matchAll(/<li\b[^>]*>((?:(?!<\/li>)[\s\S])*)<\/li>/giu)) {
    const location = /^(?:Arbeitsort|Dienstort|Lieu de travail)\s*:\s*(.+)$/iu.exec(plain(item))?.[1];
    if (location) workplaces.add(location);
  }
  return [...workplaces].filter(Boolean);
}

function schoolRecruitmentLocality(description) {
  // The placement is in the recruitment paragraph, ahead of the job duties.
  // The introductory department name describes the employer, not the workplace.
  const intro = description.split(/\n\s*Ihre Aufgaben\b/u, 1)[0];
  const placement = /\bWir suchen\b[^\n]*?\bfür die (?:Schule(?:inheit)?|Primarschule und den Kindergarten)\b([^\n]+)/u.exec(intro)?.[1] || '';
  return /\bin (?:der Stadt )?([\p{Lu}][\p{L} -]*?)(?=\s*(?:\(|\beine(?:\/einen)?\b|$))/u.exec(placement)?.[1]?.trim()
    || /^\s+([\p{Lu}][\p{L} -]*?)\s+im Schulhaus\b/u.exec(placement)?.[1]?.trim()
    || '';
}

async function parseVacancy({ title, url, vacancyId, crawledAt, row }) {
  url = decodeEntities(url);
  const { body: html } = await fetchPage(url);
  const generic = extractDetailFields(html, url);
  const detail = extractUmantisDetailFields(html, { vacancyId });
  const tenantBody = extractUmantisDetailContent(html);
  const description = generic.description || detail.description || tenantBody;
  const explicitWorkplaces = workplaceLabels(html);
  const schoolWorkplace = companyKey === SCHAFFHAUSEN_SCHULEN_KEY
    ? schoolRecruitmentLocality(tenantBody) : '';
  const detailPlaces = explicitWorkplaces.length ? explicitWorkplaces : [schoolWorkplace].filter(Boolean);
  if (detailPlaces.length > 1) throw new VacancyLocationError(vacancyId, 'unverifiable');
  const schoolFromListing = companyKey === SCHAFFHAUSEN_SCHULEN_KEY
    ? /^Schule\s+(.+)$/u.exec(row?.companyValue || '')?.[1] : '';
  const genericCandidates = [...(generic.locationCandidates || []), ...(detail.locationCandidates || [])];
  const place = (detailPlaces[0] || (!genericCandidates.length && schoolFromListing) || '')
    .replace(/^Stadt\s+/u, '');
  const candidates = place ? [{ location: place }] : genericCandidates;
  if (generic.authoritativeLocationConflict) throw new VacancyLocationError(vacancyId, 'unverifiable');
  const workplaces = new Map();
  let hasForeignLocation = false;
  for (const candidate of candidates) {
    const { explicitlyForeign } = evaluateSourceBackedSwissGeography([candidate]);
    if (explicitlyForeign) {
      hasForeignLocation = true;
      continue;
    }
    const rawLocality = (candidate.addressLocality || candidate.location || '').replace(/^Stadt\s+/u, '').trim();
    const postalMatch = /^(\d{4})\s+(.+)$/.exec(rawLocality);
    const locality = postalMatch?.[2] || rawLocality;
    const postalCode = candidate.postalCode || postalMatch?.[1];
    let resolved;
    try {
      resolved = resolveVacancyCanton(rawLocality, {
        fallbackCanton: null,
        inferCanton: () => null,
        postalCode,
      });
    } catch (error) {
      if (!(error instanceof VacancyLocationError) || error.code !== 'unverifiable') throw error;
      continue;
    }
    if (!resolved) continue;
    const declaredCanton = normalizeSwissCantonCode(candidate.addressRegion);
    if (declaredCanton && declaredCanton !== resolved) throw new VacancyLocationError(vacancyId, 'unverifiable');
    if (isKnownSwissMunicipalityInCanton(locality, resolved, { allowOfficialLocality: true })) {
      workplaces.set(`${locality}|${resolved}`, { locality, resolved, candidate, postalCode });
    }
  }
  if (hasForeignLocation && !workplaces.size) return null;
  if (hasForeignLocation || workplaces.size !== 1) {
    throw new VacancyLocationError(vacancyId, candidates.length ? 'unverifiable' : 'missing');
  }
  const [{ locality: addressLocality, resolved, candidate, postalCode }] = workplaces.values();
  if (resolved !== canton) return null;
  if (!description) throw new Error(`Missing Umantis description for vacancy ${vacancyId}`);
  const sourceLang = detectLang(description, defaultSourceLang);
  const id = `${companyKey}-${vacancyId}`;
  return {
    id, company, companyKey, companyDomain: host, source: company, sourceLang, crawledAt,
    slug: slugify(`${title} ${company} ${vacancyId}`),
    title: decodeEntities(title), titleByLocale: { [sourceLang]: decodeEntities(title) },
    description, descriptionByLocale: { [sourceLang]: description },
    canton: resolved, location: candidate.location || addressLocality, addressLocality,
    postalCode, streetAddress: candidate.streetAddress,
    addressCountry: 'CH', addressRegion: resolved,
    employmentType: generic.employmentType || 'OTHER',
    postedDate: generic.postedDate, url, applyUrl: url,
  };
}

if (process.argv.includes('--dry-run')) {
  const jobs = await fetchJobs();
  console.log(JSON.stringify({
    companyKey, discovered: jobs.discoveredCount, count: jobs.length, locationExclusions: jobs.locationExclusions,
    vacancies: jobs.map(({ url, addressLocality, canton }) => ({ url, comune: addressLocality, canton })),
  }, null, 2));
} else {
  await runStandardCrawlerPipeline({
    companyKey, companyLabel: company, root: fileURLToPath(new URL('..', import.meta.url)),
    fetchJobs, isCompanyJob: (job) => job.companyKey === companyKey,
    isTrustedDomain, defaultSourceLang, preserveExistingSlugs: true,
  });
}
