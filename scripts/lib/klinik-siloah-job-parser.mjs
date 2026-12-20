#!/usr/bin/env node
/**
 * Privatklinik Siloah (Gümligen, BE) — SMN clinic PKS.
 *
 * Acute private hospital + birth centre of Swiss Medical Network in
 * Gümligen near Bern.
 *
 * The unfiltered public board's `.hospital` label identifies
 * "Privatklinik Siloah". The BE sister units (Ärztezentrum Siloah
 * Liebefeld, Ärztezentrum Siloah Murten) are distinct departments and
 * remain out of scope — this parser is Siloah-Gümligen only.
 *
 * Zero jobs are stamped only after the complete unfiltered board census
 * confirms no exact Siloah hospital label.
 */
import { createSmnClinicParser } from './smn-clinic-job-parser.mjs';

export const KLINIK_SILOAH_KEY = 'klinik-siloah';
export const KLINIK_SILOAH_COMPANY_NAME = 'Privatklinik Siloah';
export const KLINIK_SILOAH_COMPANY_DOMAIN = 'swissmedical.net';

const parser = createSmnClinicParser({
  companyKey: KLINIK_SILOAH_KEY,
  companyName: KLINIK_SILOAH_COMPANY_NAME,
  clinicCode: 'PKS',
  companyDomain: KLINIK_SILOAH_COMPANY_DOMAIN,
  defaultCanton: 'BE',
  defaultCity: 'Gümligen',
  defaultSourceLang: 'de',
});

export const fetchAllKlinikSiloahJobs = parser.fetchAllJobs;
export const isKlinikSiloahJob = parser.isCompanyJob;
export const matchesKlinikSiloahPosting = parser.matchesClinicPosting;
export const isTrustedDomain = parser.isTrustedDomain;
export const KLINIK_SILOAH_LISTING_URL = parser.LISTING_URL;
