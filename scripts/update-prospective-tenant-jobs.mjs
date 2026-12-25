#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { runStandardCrawlerPipeline, slugify } from './lib/crawler-template.mjs';
import { extractProspectiveDetailText } from './lib/prospective-ch-job-parser-common.mjs';
import { extractLinks } from './lib/prospector/careers-trail.mjs';
import { extractDetailFields } from './lib/prospector/extract.mjs';
import { evaluateSourceBackedSwissGeography } from './lib/prospector/location-evidence.mjs';
import { prospectivePlatformFetch } from './lib/prospective-platform-fetch.mjs';
import { politeFetch } from './lib/prospector/polite-fetch.mjs';
import { createSpecUrlPolicy } from './lib/prospector/public-fetch-policy.mjs';
import { sourcePostingDateFields } from './lib/source-posting-date.mjs';
import { resolveVacancyCanton } from './lib/vacancy-canton.mjs';
import { normalizeSwissCantonCode, swissMunicipalityCantons } from './lib/target-swiss-locations.mjs';
import { settleVacancyLocations, VacancyLocationError } from './lib/vacancy-location-exclusion.mjs';

const ZUG_KEY = 'prospective-kanton-zug';
const SCHWYZ_KEY = 'prospective-kanton-schwyz';
const tenants = new Map([
  [ZUG_KEY, {
    company: 'Kanton Zug', canton: 'ZG', careercenter: '1002390',
    listing: 'https://zg.prospective.ch/', detailOrigin: 'https://zg.prospective.ch',
    listedOrigins: ['https://www.zg.ch', 'https://zg.ch', 'https://zg.prospective.ch'],
    detailPath: '/jobs/offene-stellen/',
  }],
  [SCHWYZ_KEY, {
    company: 'Kanton Schwyz', canton: 'SZ', careercenter: '1677',
    listing: 'https://sz.prospective.ch/', detailOrigin: 'https://jobs.sz.ch',
    listedOrigins: ['https://jobs.sz.ch'], detailPath: '/offene-stellen/',
  }],
]);

function vacancyId(pathname, prefix) {
  return pathname.startsWith(prefix)
    ? /^[^/]+\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/?$/iu.exec(pathname.slice(prefix.length))?.[1]?.toLowerCase()
    : undefined;
}

async function readPage(url, urlPolicy, fetchImpl) {
  const result = await politeFetch(url, {
    hostDelayMs: 0, retryRateLimits: false, fetchHandlesTimeout: true, urlPolicy, dispatcher: urlPolicy.dispatcher, fetchImpl,
  });
  if (!result.ok) {
    throw Object.assign(new Error(`Prospective page unavailable (${result.status}): ${url} ${result.error || ''}`), {
      status: result.status,
    });
  }
  return result;
}

// The canton of Zug writes its Rotkreuz campus «Risch-Rotkreuz»
// (municipality-village): taken only when every part is a locality of the same
// single canton.
function localityCantons(locality) {
  const lookup = (name) => swissMunicipalityCantons(name, { includeOfficialLocalities: true });
  const whole = lookup(locality);
  if (whole.length || !locality.includes('-')) return whole;
  const parts = locality.split('-').map(lookup);
  return parts.every((part) => part.length === 1 && part[0] === parts[0][0]) ? parts[0] : [];
}

async function parseVacancy({ id, url, text, tenant, companyKey, urlPolicy, fetchImpl, crawledAt }) {
  const { company, canton, detailOrigin, detailPath } = tenant;
  const detail = await readPage(url, urlPolicy, fetchImpl).catch((error) => {
    if (error.status === 429) throw new VacancyLocationError(id, 'unverifiable');
    throw error;
  });
  if (new URL(detail.url).origin !== detailOrigin || vacancyId(new URL(detail.url).pathname, detailPath) !== id) {
    throw new Error(`Prospective detail changed vacancy: ${id}`);
  }
  const fields = extractDetailFields(detail.body, detail.url, { recordUrl: detail.url });
  const candidates = fields.locationCandidates || [];
  if (fields.authoritativeLocationConflict) throw new VacancyLocationError(id, 'unverifiable');
  const workplaces = new Map();
  let hasForeignLocation = false;
  for (const candidate of candidates) {
    // This source region spans several cantons and provides no canton evidence.
    const broadRegion = candidate.addressCountry === 'Schweiz' && candidate.addressRegion === 'Region Zentralschweiz';
    const source = broadRegion
      ? { ...candidate, addressRegion: '', location: candidate.addressLocality }
      : candidate;
    const { explicitlyForeign } = evaluateSourceBackedSwissGeography([source]);
    if (explicitlyForeign) {
      hasForeignLocation = true;
      continue;
    }
    const locality = (source.addressLocality || source.location || '').trim();
    const matches = localityCantons(locality);
    if (matches.length !== 1) continue;
    const resolved = resolveVacancyCanton(locality, { fallbackCanton: null });
    const declaredCanton = normalizeSwissCantonCode(source.addressRegion);
    if (declaredCanton && declaredCanton !== resolved) throw new VacancyLocationError(id, 'unverifiable');
    if (resolved === matches[0]) workplaces.set(locality, { locality, resolved, source });
  }
  if (hasForeignLocation && !workplaces.size) return null;
  if (hasForeignLocation || workplaces.size !== 1) {
    throw new VacancyLocationError(id, candidates.length ? 'unverifiable' : 'missing');
  }
  const [{ locality, resolved, source }] = workplaces.values();
  if (resolved !== canton) return null;
  const title = fields.title || text;
  const description = extractProspectiveDetailText(detail.body, { title: text }) || fields.description;
  if (!title || !description) throw new Error(`Invalid Prospective vacancy content: ${id}`);
  return {
    id: `${companyKey}-${id}`, slug: slugify(`${title} ${company} ${id}`),
    company, companyKey, companyDomain: new URL(detailOrigin).hostname, source: company,
    title, titleByLocale: { de: title }, description, descriptionByLocale: { de: description },
    sourceLang: 'de', crawledAt, url: detail.url, applyUrl: detail.url,
    location: source.location || locality, canton: resolved,
    addressLocality: locality,
    addressCountry: 'CH', addressRegion: resolved,
    postalCode: source.postalCode, streetAddress: source.streetAddress,
    employmentType: fields.employmentType || 'OTHER',
    ...sourcePostingDateFields(fields.datePosted || fields.postedDate),
  };
}

export async function fetchProspectiveTenantJobs(companyKey, { fetchImpl, transport = prospectivePlatformFetch(fetchImpl) } = {}) {
  const tenant = tenants.get(companyKey);
  if (!tenant) throw new Error('Specify a registered Prospective tenant');
  const { careercenter, listing, detailOrigin, listedOrigins, detailPath } = tenant;
  const urlPolicy = createSpecUrlPolicy({ seedUrls: [listing, detailOrigin] });
  try {
    const page = await readPage(listing, urlPolicy, transport);
    if (!page.body.includes(`/careercenter/${careercenter}/`)) {
      throw new Error(`Wrong Prospective careercenter: ${listing}`);
    }
    const vacancies = new Map();
    for (const { url, text } of extractLinks(page.body, page.url, { sameOriginOnly: false })) {
      const link = new URL(url);
      const id = vacancyId(link.pathname, detailPath);
      if (!id || !listedOrigins.includes(link.origin) || vacancies.has(id)) continue;
      // Zug's public employer aliases redirect to this same Prospective vacancy.
      vacancies.set(id, { url: new URL(link.pathname, detailOrigin).href, text });
    }

    const results = [];
    const crawledAt = new Date().toISOString();
    for (const [id, { url, text }] of vacancies) {
      const [result] = await Promise.allSettled([
        parseVacancy({ id, url, text, tenant, companyKey, urlPolicy, fetchImpl: transport, crawledAt }),
      ]);
      results.push(result);
    }
    const { values, locationExclusions } = settleVacancyLocations(companyKey, results);
    const jobs = values.filter(Boolean);
    if (!jobs.length) throw new Error('No eligible Prospective vacancies');
    return Object.assign(jobs, { discoveredCount: vacancies.size, locationExclusions });
  } finally {
    await urlPolicy.dispatcher.close();
  }
}

if (isInvokedDirectly(import.meta.url)) {
  const companyKey = process.argv[2];
  const tenant = tenants.get(companyKey);
  if (!tenant) throw new Error('Specify a registered Prospective tenant');
  if (process.argv.includes('--dry-run')) {
    const jobs = await fetchProspectiveTenantJobs(companyKey);
    console.log(JSON.stringify({
      companyKey, count: jobs.length, discovered: jobs.discoveredCount, locationExclusions: jobs.locationExclusions,
      vacancies: jobs.map(({ url, addressLocality, canton }) => ({ url, comune: addressLocality, canton })),
    }, null, 2));
  } else {
    await runStandardCrawlerPipeline({
      companyKey, companyLabel: tenant.company, root: fileURLToPath(new URL('..', import.meta.url)),
      fetchJobs: () => fetchProspectiveTenantJobs(companyKey),
      isCompanyJob: (job) => job.companyKey === companyKey,
      isTrustedDomain: (url) => URL.canParse(url) && new URL(url).origin === tenant.detailOrigin,
      defaultSourceLang: 'de', preserveExistingSlugs: true,
    });
  }
}
