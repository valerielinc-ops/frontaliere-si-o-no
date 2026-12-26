/**
 * Premio medio mensile UFSP di un adulto che abita in Ticino, in CHF.
 *
 * Vale per chi risiede in Svizzera (permesso B o C). I frontalieri che abitano
 * in Italia pagano altri premi, fissati da ogni cassa per paese di residenza.
 */
export const TICINO_ADULT_AVERAGE_PREMIUM_CHF = { 2026: 582.3, 2027: 603.6 } as const;

export const TICINO_AVERAGE_PREMIUM_SOURCE_URL =
  'https://cms.news.admin.ch/fileservice/sdweb-docs-prod-nsbcch-files/files/2026/09/29/f21880a8-516b-414a-8044-15f6e1c84c18.pdf';

/** Il premio in vigore alla data data: quello del 2027 vale dal 1° gennaio 2027. */
export function ticinoAdultAveragePremium(now: Date = new Date()): { year: 2026 | 2027; chf: number } {
  const year = now.getFullYear() >= 2027 ? 2027 : 2026;
  return { year, chf: TICINO_ADULT_AVERAGE_PREMIUM_CHF[year] };
}
