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
  return result.body;
}

async function fetchJobs() {
  const listings = new Map();
  const pages = new Set();
  let next = origin + listingPath;
  while (next) {
    if (pages.has(next) || pages.size >= 30) throw new Error('Incomplete Umantis pagination');
    pages.add(next);
    const html = await fetchPage(next);
    const { jobs } = adapter.parseListingPage(html, next);
    if (jobs.length && jobs.every((job) => listings.has(job.vacancyId))) break;
    if (!jobs.length) throw new Error('Empty Umantis listing page');
    const rows = new Map(parseUmantisListing(html).entries.map((row) => [row.id, row]));
    for (const job of jobs) listings.set(job.vacancyId, { ...job, row: rows.get(job.vacancyId) });
    const query = extractUmantisNextPageQuery(html);
    next = query ? origin + listingPath + (listingPath.includes('?') ? '&' : '?') + query : '';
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

async function parseVacancy({ title, url, vacancyId, crawledAt, row }) {
  url = decodeEntities(url);
  const html = await fetchPage(url);
  const generic = extractDetailFields(html, url);
  const detail = extractUmantisDetailFields(html, { vacancyId });
  const description = generic.description || detail.description || extractUmantisDetailContent(html);
  const candidates = [...(generic.locationCandidates || []), ...(detail.locationCandidates || [])];
  if (!candidates.length) {
    const workplaceCell = html.match(/<td\b[^>]*>\s*(?:Lieu de travail|Arbeitsort|Dienstort)\s*:?\s*<\/td>\s*<td\b[^>]*>([^<]+)<\/td>/iu)?.[1];
    const schoolLocality = companyKey === SCHAFFHAUSEN_SCHULEN_KEY
      ? /^Schule\s+(.+)$/u.exec(row?.companyValue || '')?.[1] : '';
    const locality = decodeEntities(workplaceCell || schoolLocality || '').trim();
    if (locality) candidates.push({ addressLocality: locality, addressRegion: canton });
  }
  const { geography, candidate, explicitlyForeign } = evaluateSourceBackedSwissGeography(candidates);
  if (explicitlyForeign) return null;
  if (generic.authoritativeLocationConflict || !geography?.location) {
    throw new VacancyLocationError(vacancyId, candidates.length ? 'unverifiable' : 'missing');
  }
  if (geography.canton !== canton) return null;
  if (!description) throw new Error(`Missing Umantis description for vacancy ${vacancyId}`);
  const sourceLang = detectLang(description, defaultSourceLang);
  const id = `${companyKey}-${vacancyId}`;
  return {
    id, company, companyKey, companyDomain: host, source: company, sourceLang, crawledAt,
    slug: slugify(`${title} ${company} ${vacancyId}`),
    title: decodeEntities(title), titleByLocale: { [sourceLang]: decodeEntities(title) },
    description, descriptionByLocale: { [sourceLang]: description },
    canton, location: geography.location, addressLocality: candidate.addressLocality || geography.location,
    postalCode: candidate.postalCode, streetAddress: candidate.streetAddress,
    addressCountry: 'CH', addressRegion: canton,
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
