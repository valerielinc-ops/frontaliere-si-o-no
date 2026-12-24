/**
 * Public administrations among the crawled employers, by `companyKey`.
 *
 * Administrations only: Confederation, cantons, communes, police and public
 * schools. Hospitals, utilities, transport, cantonal banks and universities are
 * left out on purpose, and so are the job boards that mix public and private
 * employers under one key (`ksml`, `seco-jobroom`).
 *
 * A name differs by language only where the body itself works in more than one
 * (Confederation, bilingual and trilingual cantons); elsewhere it is the name
 * the source uses, in every locale. Names are display text: no URL derives from
 * them.
 */

import { ticinoComuneEmployerKey } from '../../scripts/lib/ticino-comune-employer-identity.mjs';

export type PublicEmployerKind = 'confederation' | 'canton' | 'municipality' | 'police' | 'school';
export type PublicEmployerLocale = 'it' | 'en' | 'de' | 'fr';

export interface PublicEmployer {
  readonly kind: PublicEmployerKind;
  /** Canton the body belongs to; `null` for the Confederation, which has none. */
  readonly canton: string | null;
  readonly names: Readonly<Record<PublicEmployerLocale, string>>;
  /** Shorter form people search for, when it is not the name itself. */
  readonly headlineNames?: Readonly<Record<PublicEmployerLocale, string>>;
}

const names = (it: string, en: string, de: string, fr: string) => ({ it, en, de, fr });

function single(kind: PublicEmployerKind, canton: string | null, name: string): PublicEmployer {
  return { kind, canton, names: names(name, name, name, name) };
}

export const PUBLIC_EMPLOYERS: Readonly<Record<string, PublicEmployer>> = {
  'confederazione-ticino': {
    kind: 'confederation',
    canton: null,
    names: names('Confederazione Svizzera', 'Swiss Confederation', 'Schweizerische Eidgenossenschaft', 'Confédération suisse'),
    headlineNames: names('Confederazione', 'Swiss Confederation', 'Bund', 'Confédération'),
  },
  'swiss-armed-forces-vtg': {
    kind: 'confederation',
    canton: null,
    names: names('Esercito svizzero', 'Swiss Armed Forces', 'Schweizer Armee', 'Armée suisse'),
  },
  agroscope: single('confederation', null, 'Agroscope'),

  'amministrazione-cantonale-ti': single('canton', 'TI', 'Amministrazione Cantonale Ticino'),
  'canton-du-jura': single('canton', 'JU', 'Canton du Jura'),
  'canton-valais': {
    kind: 'canton',
    canton: 'VS',
    names: names('Canton Vallese', 'Canton of Valais', 'Staat Wallis', 'État du Valais'),
  },
  'etat-de-fribourg': {
    kind: 'canton',
    canton: 'FR',
    names: names('Canton Friburgo', 'Canton of Fribourg', 'Staat Freiburg', 'État de Fribourg'),
  },
  'etat-de-geneve': single('canton', 'GE', 'État de Genève'),
  'etat-de-vaud': single('canton', 'VD', 'État de Vaud'),
  'kanton-aargau': single('canton', 'AG', 'Kanton Aargau'),
  'kanton-appenzell-ausserrhoden': single('canton', 'AR', 'Kanton Appenzell Ausserrhoden'),
  'kanton-basel-landschaft': single('canton', 'BL', 'Kanton Basel-Landschaft'),
  'kanton-bern': {
    kind: 'canton',
    canton: 'BE',
    names: names('Canton Berna', 'Canton of Bern', 'Kanton Bern', 'Canton de Berne'),
  },
  'kanton-gr': {
    kind: 'canton',
    canton: 'GR',
    names: names('Cantone dei Grigioni', 'Canton of Graubünden', 'Kanton Graubünden', 'Canton des Grisons'),
  },
  'kanton-luzern': single('canton', 'LU', 'Kanton Luzern'),
  'kanton-nidwalden': single('canton', 'NW', 'Kanton Nidwalden'),
  'kanton-solothurn': single('canton', 'SO', 'Kanton Solothurn'),
  'kanton-st-gallen': single('canton', 'SG', 'Kanton St. Gallen'),
  'kanton-uri': single('canton', 'UR', 'Kanton Uri'),
  'kanton-zuerich': single('canton', 'ZH', 'Kanton Zürich'),
  'prospective-kanton-schwyz': single('canton', 'SZ', 'Kanton Schwyz'),
  'prospective-kanton-zug': single('canton', 'ZG', 'Kanton Zug'),

  'citta-di-bellinzona': single('municipality', 'TI', 'Città di Bellinzona'),
  'citta-di-locarno': single('municipality', 'TI', 'Città di Locarno'),
  'citta-di-lugano': single('municipality', 'TI', 'Città di Lugano'),
  'citta-di-mendrisio': single('municipality', 'TI', 'Città di Mendrisio'),
  'gemeinde-st-moritz': single('municipality', 'GR', 'Gemeinde St. Moritz'),
  'stadt-bern': single('municipality', 'BE', 'Stadt Bern'),
  'stadt-chur': single('municipality', 'GR', 'Stadt Chur'),
  'stadt-luzern': single('municipality', 'LU', 'Stadt Luzern'),
  'stadt-schaffhausen': single('municipality', 'SH', 'Stadt Schaffhausen'),
  'stadt-thun': single('municipality', 'BE', 'Stadt Thun'),
  'stadt-winterthur': single('municipality', 'ZH', 'Stadt Winterthur'),
  'stadt-zug': single('municipality', 'ZG', 'Stadt Zug'),
  'stadt-zuerich': single('municipality', 'ZH', 'Stadt Zürich'),
  'ville-de-geneve': single('municipality', 'GE', 'Ville de Genève'),

  'policelavaux-ch': single('police', 'VD', 'Police Lavaux'),

  'umantis-schaffhausen-schulen': single('school', 'SH', 'Schulen Kanton Schaffhausen'),
  'volksschule-luzern': single('school', 'LU', 'Volksschule Stadt Luzern'),
};

/** The city utility advertises through the city's own job portal. */
const UTILITY_UNDER_PUBLIC_KEY = /^sh ?power$/i;

export function publicEmployerOf(job: { company?: string; companyKey?: string }): PublicEmployer | null {
  const key = job.companyKey ?? '';
  const company = (job.company ?? '').trim();
  if (UTILITY_UNDER_PUBLIC_KEY.test(company)) return null;
  if (Object.hasOwn(PUBLIC_EMPLOYERS, key)) return PUBLIC_EMPLOYERS[key];
  // One key per Ticino commune, written only by the communes crawler.
  if (ticinoComuneEmployerKey(key) && company) return single('municipality', 'TI', company);
  return null;
}

/** For one employer hub: its jobs share the employer name its URL comes from. */
export function publicEmployerOfJobs(
  jobs: ReadonlyArray<{ company?: string; companyKey?: string }>,
): PublicEmployer | null {
  for (const job of jobs) {
    const employer = publicEmployerOf(job);
    if (employer) return employer;
  }
  return null;
}
