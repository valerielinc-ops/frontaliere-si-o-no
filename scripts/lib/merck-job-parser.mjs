/** Merck (Darmstadt group: Merck Serono, Sigma-Aldrich, Merck & Cie), Swiss vacancies. */
import { fetchPhenomVacancies } from './phenom-board.mjs';
import { publicEmployerMatchers } from './public-employer-source.mjs';

export const MERCK_KEY = 'merck';
export const MERCK_EMPLOYER = Object.freeze({
  key: MERCK_KEY,
  name: 'Merck',
  domain: 'merckgroup.com',
  portal: 'careers.merckgroup.com',
  sector: 'Farmaceutica / Biotecnologia',
  canton: 'VD',
  city: 'Eysins',
  postalCode: '1262',
  streetAddress: '',
  origins: ['https://careers.merckgroup.com'],
  boardUrl: 'https://careers.merckgroup.com/global/en',
  urlPrefixes: ['https://careers.merckgroup.com/global/en/job/'],
});
export const { isCompanyJob: isMerckJob, isTrustedDomain: isMerckTrustedDomain } = publicEmployerMatchers(MERCK_EMPLOYER);
export const fetchAllMerckJobs = (options) => fetchPhenomVacancies(MERCK_EMPLOYER, options);
