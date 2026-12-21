#!/usr/bin/env node
/**
 * Privatklinik Villa im Park (Rothrist, AG) board-owned job mapping.
 *
 * Listing ownership comes only from the official unfiltered board's
 * `.hospital` card field. A zero is stamped only after the shared complete
 * board census is repeated identically; a positive card is published only
 * after its linked public JobPosting page passes the full source contract.
 */
import { markAuthoritativeEmptySnapshot } from './authoritative-empty-snapshot.mjs';
import { sourcePostingDateFields } from './source-posting-date.mjs';
import { sourceLocaleDescription } from './source-locale-description.mjs';
import { normalizeAnyCantonCode } from './crawler-location-config.mjs';
import { inferAnyCanton } from './target-swiss-locations.mjs';
import {
  fetchCompleteSwissMedicalNetworkBoardCensus,
  fetchSwissMedicalNetworkPublicDetails,
  normalizeSwissMedicalNetworkIdentity,
  SwissMedicalNetworkPublicDetailError,
  SWISS_MEDICAL_NETWORK_BOARD_URL,
} from './swiss-medical-network-public-board.mjs';

export const VILLA_IM_PARK_KEY = 'villa-im-park';
export const VILLA_IM_PARK_COMPANY_NAME = 'Privatklinik Villa im Park';
export const VILLA_IM_PARK_COMPANY_DOMAIN = 'swissmedical.net';

const TARGET_HOSPITAL_LABEL = normalizeSwissMedicalNetworkIdentity(VILLA_IM_PARK_COMPANY_NAME);

export function matchesVillaImParkPosting(card) {
  return normalizeSwissMedicalNetworkIdentity(card?.hospital || '') === TARGET_HOSPITAL_LABEL;
}

export function isVillaImParkJob(job) {
  const key = normalizeSwissMedicalNetworkIdentity(job?.companyKey || '');
  const company = normalizeSwissMedicalNetworkIdentity(job?.company || '');
  const keyMatches = key === VILLA_IM_PARK_KEY;
  const companyMatches = company === TARGET_HOSPITAL_LABEL;

  // Conflicting explicit ownership stays unknown. A shared ATS URL, title or
  // location never establishes clinic ownership.
  if (key && !keyMatches) return false;
  if (company && !companyMatches) return false;
  return keyMatches || companyMatches;
}

export function isTrustedDomain(rawUrl = '') {
  try {
    const { hostname, protocol, port, username, password } = new URL(rawUrl);
    if (protocol !== 'https:' || port || username || password) return false;
    const host = hostname.toLowerCase();
    return host === 'swissmedical.net'
      || host === 'www.swissmedical.net'
      || host === 'jobs.smartrecruiters.com';
  } catch {
    return false;
  }
}

function buildVillaImParkJob(detail) {
  const dateFields = sourcePostingDateFields(detail.datePosted);
  if (dateFields.postingDateSource !== 'reported') {
    throw new SwissMedicalNetworkPublicDetailError(
      'invalid-date-posted',
      `Official public detail ${detail.id} has no valid employer-reported datePosted`,
    );
  }
  const { description, descriptionByLocale, sourceLang } = sourceLocaleDescription(detail.description);
  const canton = detail.resolvedCanton || normalizeAnyCantonCode(detail.addressRegion)
    || inferAnyCanton(detail.addressLocality)
    || '';

  return {
    url: detail.publicUrl,
    applyUrl: detail.publicUrl,
    title: detail.title,
    titleByLocale: { [sourceLang]: detail.title },
    company: VILLA_IM_PARK_COMPANY_NAME,
    companyKey: VILLA_IM_PARK_KEY,
    companyDomain: VILLA_IM_PARK_COMPANY_DOMAIN,
    hiringOrganizationName: detail.hiringOrganizationName,
    location: detail.addressLocality,
    addressLocality: detail.addressLocality,
    addressRegion: detail.addressRegion,
    addressCountry: detail.addressCountry,
    country: 'CH',
    canton,
    postalCode: detail.postalCode,
    streetAddress: detail.streetAddress,
    description,
    descriptionByLocale,
    ...dateFields,
    source: 'swiss-medical-public-board-crawler',
    sourceLang,
    employmentType: detail.employmentType,
    category: 'healthcare',
    experienceLevel: 'MID',
    sector: 'Sanità / Ospedali',
    crawledAt: new Date().toISOString(),
    _targetScope: { canton, location: detail.addressLocality },
  };
}

export async function fetchAllVillaImParkJobs() {
  console.log('🔍 Fetching the official Swiss Medical Network unfiltered careers board');
  console.log(`   Source: ${SWISS_MEDICAL_NETWORK_BOARD_URL}`);

  const census = await fetchCompleteSwissMedicalNetworkBoardCensus();
  const villaCards = census.cards.filter(matchesVillaImParkPosting);

  if (villaCards.length === 0) {
    const evidence = `Official unfiltered Swiss Medical Network board: two complete identical censuses, ${census.total} cards across ${census.pageCount} sequential page(s), unique posting ids, no exact ${VILLA_IM_PARK_COMPANY_NAME} hospital label.`;
    console.log(`   Stable source-proven zero: ${census.total} cards across ${census.pageCount} pages; no Villa im Park hospital label`);
    return markAuthoritativeEmptySnapshot([], evidence);
  }

  const jobs = [];
  const { values, locationExclusions, vacancyExclusions, excludedVacancyUrls } = await fetchSwissMedicalNetworkPublicDetails(villaCards, VILLA_IM_PARK_KEY);
  for (const detail of values) {
    if (normalizeSwissMedicalNetworkIdentity(detail.hospital) !== TARGET_HOSPITAL_LABEL) {
      throw new SwissMedicalNetworkPublicDetailError(
        'clinic-identity-drift',
        `Official public detail ${detail.id} lost Villa im Park board ownership`,
      );
    }
    jobs.push(buildVillaImParkJob(detail));
  }
  return vacancyExclusions?.count ? Object.assign(jobs, { locationExclusions, vacancyExclusions, excludedVacancyUrls }) : jobs;
}
