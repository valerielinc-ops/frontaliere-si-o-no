/**
 * Wage figures inside running copy, taken from the BFS earnings survey
 * (./lseWages.generated.ts): no page writes a salary band by hand.
 */
import { LSE_WAGES } from './lseWages.generated';
import { isSingleCantonRegion, regionLabel, regionName, type LseLocale } from './lseWages';
import { CANTON_TO_GROSSREGION } from './cantonSalaryIndex';

const SEPARATOR: Record<LseLocale, string> = { it: '.', en: ',', de: '.', fr: ' ' };

export function groupThousands(value: number, locale: LseLocale): string {
  return String(value).replace(/\B(?=(\d{3})+$)/g, SEPARATOR[locale]);
}

function chf(value: number, locale: LseLocale): string {
  return `CHF ${groupThousands(value, locale)}`;
}

/** Ticino gross monthly full-time median of a NOGA division, or of all industries ('total'). */
export function ticinoSectorMedianChf(division: string): number {
  const ticino = LSE_WAGES.regions.ticino;
  return division === 'total' ? ticino.total : ticino.sectors[division].chf;
}

/** The same median, written for running copy. */
export function ticinoSectorMedian(division: string, locale: LseLocale): string {
  return chf(ticinoSectorMedianChf(division), locale);
}

/** Ticino median by professional position: '0' upper management … '5' no management function. */
export function ticinoPositionMedian(position: string, locale: LseLocale): string {
  return chf(LSE_WAGES.regions.ticino.positions[position].chf, locale);
}

/** URL groups that share one name map to either half-canton: same region. */
const HALF_CANTON: Record<string, string> = { APPENZELLO: 'AR', BASILEA: 'BS' };

/**
 * Medians of the BFS region a canton belongs to, for a company page: the survey
 * publishes seven regions, not single cantons, and nothing per company.
 */
export function regionWageSentence(cantonCode: string, locale: LseLocale): string {
  const region = CANTON_TO_GROSSREGION[HALF_CANTON[cantonCode] ?? cantonCode];
  const data = region ? LSE_WAGES.regions[region] : LSE_WAGES.regions.switzerland;
  const total = chf(data.total, locale);
  const lowest = chf(data.positions['5'].chf, locale);
  const highest = chf(data.positions['0'].chf, locale);
  const year = LSE_WAGES.year;
  const where = !region
    ? { it: 'Svizzera', en: 'Switzerland', de: 'Schweiz', fr: 'Suisse' }[locale]
    : isSingleCantonRegion(region) ? regionName(region, locale) : regionLabel(region, locale);
  return {
    it: `Nella rilevazione ${year} dell'Ufficio federale di statistica la mediana lorda mensile a tempo pieno (tredicesima compresa per un dodicesimo) è di ${total} (${where}). Per funzione va da ${lowest} senza funzione di quadro a ${highest} per i quadri superiori e medi.`,
    en: `In the ${year} Federal Statistical Office survey the full-time gross monthly median (including one twelfth of the 13th salary) is ${total} (${where}). By position it ranges from ${lowest} without a management function to ${highest} for upper and middle management.`,
    de: `In der Erhebung ${year} des Bundesamts für Statistik beträgt der Bruttomedian pro Monat bei Vollzeit (inklusive eines Zwölftels des 13. Monatslohns) ${total} (${where}). Nach Stellung reicht er von ${lowest} ohne Kaderfunktion bis ${highest} im oberen und mittleren Kader.`,
    fr: `Dans l'enquête ${year} de l'Office fédéral de la statistique, la médiane brute mensuelle à plein temps (un douzième du 13e salaire compris) est de ${total} (${where}). Selon la position, elle va de ${lowest} sans fonction de cadre à ${highest} pour les cadres supérieurs et moyens.`,
  }[locale];
}
