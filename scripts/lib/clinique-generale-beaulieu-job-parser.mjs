#!/usr/bin/env node
/**
 * Clinique Générale-Beaulieu (Genève, GE) — SMN clinic CGB.
 *
 * Acute private hospital of Swiss Medical Network in Geneva.
 * The shared parser uses the unfiltered public board and linked JobPosting details.
 */
import { createSmnClinicParser } from './smn-clinic-job-parser.mjs';

export const CLINIQUE_GENERALE_BEAULIEU_KEY = 'clinique-generale-beaulieu';
export const CLINIQUE_GENERALE_BEAULIEU_COMPANY_NAME = 'Clinique Générale-Beaulieu';
export const CLINIQUE_GENERALE_BEAULIEU_COMPANY_DOMAIN = 'swissmedical.net';

const parser = createSmnClinicParser({
  companyKey: CLINIQUE_GENERALE_BEAULIEU_KEY,
  companyName: CLINIQUE_GENERALE_BEAULIEU_COMPANY_NAME,
  clinicCode: 'CGB',
  companyDomain: CLINIQUE_GENERALE_BEAULIEU_COMPANY_DOMAIN,
  defaultCanton: 'GE',
  defaultCity: 'Genève',
  defaultSourceLang: 'fr',
});

export const fetchAllCliniqueGeneraleBeaulieuJobs = parser.fetchAllJobs;
export const isCliniqueGeneraleBeaulieuJob = parser.isCompanyJob;
export const matchesCliniqueGeneraleBeaulieuPosting = parser.matchesClinicPosting;
export const isTrustedDomain = parser.isTrustedDomain;
export const CLINIQUE_GENERALE_BEAULIEU_LISTING_URL = parser.LISTING_URL;
