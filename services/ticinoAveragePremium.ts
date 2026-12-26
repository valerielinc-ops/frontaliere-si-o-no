/**
 * Premio medio mensile UFSP di chi abita in Ticino, in CHF: adulti (da 26 anni)
 * e minorenni (0-18), franchigie e modelli compresi. Tabella «Kantonale
 * monatliche mittlere Prämien 2026/2027», riga TI.
 *
 * Vale per chi risiede in Svizzera (permesso B o C). I frontalieri che abitano
 * in Italia pagano altri premi, fissati da ogni cassa per paese di residenza.
 */
export const TICINO_ADULT_AVERAGE_PREMIUM_CHF = { 2026: 582.3, 2027: 603.6 } as const;

export const TICINO_CHILD_AVERAGE_PREMIUM_CHF = { 2026: 148.2, 2027: 153.2 } as const;

export const TICINO_AVERAGE_PREMIUM_SOURCE_URL =
  'https://cms.news.admin.ch/fileservice/sdweb-docs-prod-nsbcch-files/files/2026/09/29/f21880a8-516b-414a-8044-15f6e1c84c18.pdf';

/** I premi del 2027 valgono dal 1° gennaio 2027. */
const premiumYear = (now: Date): 2026 | 2027 => (now.getFullYear() >= 2027 ? 2027 : 2026);

/** Il premio di un adulto in vigore alla data data. */
export function ticinoAdultAveragePremium(now: Date = new Date()): { year: 2026 | 2027; chf: number } {
  const year = premiumYear(now);
  return { year, chf: TICINO_ADULT_AVERAGE_PREMIUM_CHF[year] };
}

/** Il premio di un minorenne in vigore alla data data. */
export function ticinoChildAveragePremium(now: Date = new Date()): { year: 2026 | 2027; chf: number } {
  const year = premiumYear(now);
  return { year, chf: TICINO_CHILD_AVERAGE_PREMIUM_CHF[year] };
}
