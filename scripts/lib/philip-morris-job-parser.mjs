/** Philip Morris International, Swiss vacancies (Lausanne, Neuchâtel, Zurich). */
import { fetchPhenomVacancies } from './phenom-board.mjs';
import { publicEmployerMatchers } from './public-employer-source.mjs';

export const PHILIP_MORRIS_KEY = 'philip-morris';
export const PHILIP_MORRIS_EMPLOYER = Object.freeze({
  key: PHILIP_MORRIS_KEY,
  name: 'Philip Morris International',
  domain: 'pmi.com',
  portal: 'join.pmicareers.com',
  sector: 'Industria / Manifattura',
  canton: 'VD',
  city: 'Lausanne',
  postalCode: '1007',
  streetAddress: '',
  origins: ['https://join.pmicareers.com'],
  boardUrl: 'https://join.pmicareers.com/gb/en',
  urlPrefixes: ['https://join.pmicareers.com/gb/en/job/'],
});
export const {
  isCompanyJob: isPhilipMorrisJob,
  isTrustedDomain: isPhilipMorrisTrustedDomain,
} = publicEmployerMatchers(PHILIP_MORRIS_EMPLOYER);
export const fetchAllPhilipMorrisJobs = (options) => fetchPhenomVacancies(PHILIP_MORRIS_EMPLOYER, options);
