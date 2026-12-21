#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { extractJobs2WebDeclaredTotal, successFactorsPostingDateFields } from './lib/ats-clients/successfactors-client.mjs';
import { runStandardCrawlerPipeline, slugify, stripHtml } from './lib/crawler-template.mjs';
import { detectLang } from './lib/dedicated-crawler-common.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { extractLinks } from './lib/prospector/careers-trail.mjs';
import { extractDetailFields } from './lib/prospector/extract.mjs';
import { evaluateSourceBackedSwissGeography } from './lib/prospector/location-evidence.mjs';
import { politeFetch } from './lib/prospector/polite-fetch.mjs';
import { createSpecUrlPolicy } from './lib/prospector/public-fetch-policy.mjs';
import { isKnownSwissMunicipalityInCanton } from './lib/target-swiss-locations.mjs';
import { settleVacancyLocations, VacancyLocationError } from './lib/vacancy-location-exclusion.mjs';

const DAETWYLER_KEY = 'daetwyler';
const COMPANY = 'Dätwyler';
const HOST = 'careers.datwyler.com';
const ORIGIN = `https://${HOST}`;
const LISTING = `${ORIGIN}/search/?q=&locationsearch=Switzerland`;
const PAGE_SIZE = 10;
const MAX_PAGES = 10;

function isTrustedDomain(rawUrl) {
  return URL.canParse(rawUrl) && new URL(rawUrl).origin === ORIGIN;
}

function vacancyId(pathname) {
  return /^\/job\/[^/]+\/(\d+)\/?$/u.exec(pathname)?.[1];
}

async function readPage(url, urlPolicy, fetchImpl) {
  const page = await politeFetch(url, {
    hostDelayMs: 1100, urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl,
  });
  if (!page.ok) throw new Error(`Dätwyler page unavailable (${page.status}): ${url} ${page.error || ''}`);
  return page;
}

async function parseVacancy({ id, url, urlPolicy, fetchImpl, crawledAt }) {
  const page = await readPage(url, urlPolicy, fetchImpl);
  if (vacancyId(new URL(page.url).pathname) !== id) throw new Error(`Dätwyler detail changed vacancy: ${id}`);
  const fields = extractDetailFields(page.body, page.url, { recordUrl: page.url });
  if (fields.authoritativeLocationConflict) throw new VacancyLocationError(id, 'unverifiable');

  // Jobs2Web can expose just one location in microdata while the vacancy's
  // visible location field lists all selectable workplaces.
  const { window } = new JSDOM(page.body);
  let rendered;
  try {
    rendered = [...window.document.querySelectorAll('.jobLocation .jobGeoLocation')]
      .map((node) => node.textContent.replace(/\s+/gu, ' ').trim())
      .map((label) => /^(.*),\s*([A-Z]{2})$/u.exec(label))
      .filter(Boolean)
      .map(([, location, addressCountry]) => ({ location: location.trim(), addressCountry }));
  } finally {
    window.close();
  }
  const candidates = rendered.length ? rendered : fields.locationCandidates || [];
  const decisions = candidates.map((candidate) => evaluateSourceBackedSwissGeography([candidate]));
  const verified = decisions.filter(({ geography, candidate }) =>
    geography && isKnownSwissMunicipalityInCanton(candidate.addressLocality || geography.location, geography.canton));
  const ur = verified.filter(({ geography }) => geography.canton === 'UR');
  if (!ur.length && decisions.length
    && decisions.every(({ geography, explicitlyForeign }) => explicitlyForeign
      || (geography && geography.canton !== 'UR'))) return null;
  const places = new Set(ur.map(({ geography, candidate }) => candidate.addressLocality || geography.location));
  if (places.size !== 1) throw new VacancyLocationError(id, candidates.length ? 'unverifiable' : 'missing');
  const { geography, candidate } = ur[0];
  const { title, description } = fields;
  if (!title || !description) throw new Error(`Invalid Dätwyler vacancy content: ${id}`);
  const sourceLang = detectLang(description, 'de');
  const dateLabel = page.body.match(/<span\b[^>]*\bid=["']job-date["'][^>]*>([\s\S]*?)<\/span>/iu)?.[1] || '';
  const date = fields.datePosted || fields.postedDate || stripHtml(dateLabel).replace(/^(?:Date|Datum):\s*/iu, '');
  return {
    id: `${DAETWYLER_KEY}-${id}`, slug: slugify(`${title} ${COMPANY} ${id}`),
    company: COMPANY, companyKey: DAETWYLER_KEY, companyDomain: HOST, source: COMPANY,
    title, titleByLocale: { [sourceLang]: title }, description, descriptionByLocale: { [sourceLang]: description },
    sourceLang, crawledAt, url: page.url, applyUrl: page.url,
    canton: geography.canton, location: geography.location, addressLocality: candidate.addressLocality || geography.location,
    addressCountry: 'CH', addressRegion: geography.canton, postalCode: candidate.postalCode, streetAddress: candidate.streetAddress,
    employmentType: fields.employmentType || 'OTHER',
    ...successFactorsPostingDateFields(date),
  };
}

export async function fetchDaetwylerJobs({ fetchImpl } = {}) {
  const urlPolicy = createSpecUrlPolicy({ seedUrls: [LISTING] });
  try {
    const vacancies = new Map();
    let declaredTotal;
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = new URL(LISTING);
      if (page) url.searchParams.set('startrow', String(page * PAGE_SIZE));
      const listing = await readPage(url.href, urlPolicy, fetchImpl);
      declaredTotal ??= extractJobs2WebDeclaredTotal(listing.body);
      if (!declaredTotal) throw new Error('Dätwyler listing has no positive results count');
      for (const { url: rawUrl } of extractLinks(listing.body, listing.url)) {
        const detailUrl = new URL(rawUrl);
        const id = vacancyId(detailUrl.pathname);
        if (id && isTrustedDomain(rawUrl) && !vacancies.has(id)) {
          vacancies.set(id, new URL(detailUrl.pathname, ORIGIN).href);
        }
      }
      if (vacancies.size >= declaredTotal) break;
    }
    if (vacancies.size !== declaredTotal) throw new Error('Incomplete Dätwyler listing');

    const results = [];
    const crawledAt = new Date().toISOString();
    for (const [id, url] of vacancies) {
      const [result] = await Promise.allSettled([parseVacancy({ id, url, urlPolicy, fetchImpl, crawledAt })]);
      results.push(result);
    }
    const { values, locationExclusions } = settleVacancyLocations(DAETWYLER_KEY, results);
    const jobs = values.filter(Boolean);
    if (!jobs.length) throw new Error('No eligible Dätwyler vacancies in Uri');
    const filteredOut = values.length - jobs.length;
    return Object.assign(jobs, { discoveredCount: vacancies.size, locationExclusions, filteredOut });
  } finally {
    await urlPolicy.dispatcher.close();
  }
}

if (isInvokedDirectly(import.meta.url)) {
  if (process.argv.includes('--dry-run')) {
    const jobs = await fetchDaetwylerJobs();
    console.log(JSON.stringify({
      count: jobs.length, discovered: jobs.discoveredCount,
      filteredOut: jobs.filteredOut, locationExclusions: jobs.locationExclusions,
      vacancies: jobs.map(({ url, addressLocality, canton }) => ({ url, comune: addressLocality, canton })),
    }, null, 2));
  } else {
    await runStandardCrawlerPipeline({
      companyKey: DAETWYLER_KEY, companyLabel: COMPANY, root: fileURLToPath(new URL('..', import.meta.url)),
      fetchJobs: fetchDaetwylerJobs, isCompanyJob: (job) => job.companyKey === DAETWYLER_KEY,
      isTrustedDomain, defaultSourceLang: 'de', preserveExistingSlugs: true,
    });
  }
}
