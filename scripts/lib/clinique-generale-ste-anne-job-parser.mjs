#!/usr/bin/env node
/**
 * Clinique Générale Ste-Anne (Fribourg, FR) — SMN clinic CDF.
 *
 * Acute private hospital of Swiss Medical Network in Fribourg.
 * The shared parser uses the unfiltered public board and linked JobPosting details.
 */
import { createSmnClinicParser } from './smn-clinic-job-parser.mjs';

export const CLINIQUE_GENERALE_STE_ANNE_KEY = 'clinique-generale-ste-anne';
export const CLINIQUE_GENERALE_STE_ANNE_COMPANY_NAME = 'Clinique Générale Ste-Anne';
export const CLINIQUE_GENERALE_STE_ANNE_COMPANY_DOMAIN = 'swissmedical.net';

const parser = createSmnClinicParser({
  companyKey: CLINIQUE_GENERALE_STE_ANNE_KEY,
  companyName: CLINIQUE_GENERALE_STE_ANNE_COMPANY_NAME,
  clinicCode: 'CDF',
  companyDomain: CLINIQUE_GENERALE_STE_ANNE_COMPANY_DOMAIN,
  defaultCanton: 'FR',
  defaultCity: 'Fribourg',
  defaultSourceLang: 'fr',
});

export const fetchAllCliniqueGeneraleSteAnneJobs = parser.fetchAllJobs;
export const isCliniqueGeneraleSteAnneJob = parser.isCompanyJob;
export const matchesCliniqueGeneraleSteAnnePosting = parser.matchesClinicPosting;
export const isTrustedDomain = parser.isTrustedDomain;
export const CLINIQUE_GENERALE_STE_ANNE_LISTING_URL = parser.LISTING_URL;
