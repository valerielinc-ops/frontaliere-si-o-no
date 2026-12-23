/**
 * Variazione ufficiale del premio medio, dalla tabella dell'UFSP «kantonale
 * monatliche mittlere Prämie pro Altersklasse».
 *
 * Perché serve accanto ai nostri numeri: le pagine mostrano la MEDIANA delle
 * variazioni fra le casse, l'UFSP la MEDIA di tutti gli assicurati. Sono vicine
 * ma non uguali (a Zugo −8,4 % contro −12,9 %), e chi confronta le due cifre
 * deve sapere che misurano due cose diverse.
 *
 * Le percentuali si copiano dalla tabella, non si ricalcolano incrociando due
 * edizioni: l'UFSP rivede i valori dell'anno prima (Ticino 2026, adulti: 582.60
 * nell'edizione 2025, 582.30 in quella 2026).
 *
 * Fonti (lette il 23.12.2026):
 * - 2026: https://www.bag.admin.ch/dam/de/sd-web/A6f1lR0Ue5yX/kantonale%20monatliche%20mittlere%20Pr%C3%A4mie%20pro%20Altersklasse_PG2026.pdf
 * - 2027: https://cms.news.admin.ch/fileservice/sdweb-docs-prod-nsbcch-files/files/2026/09/29/f21880a8-516b-414a-8044-15f6e1c84c18.pdf
 */
import type { HealthPremiumLocale, HealthPremiumRiskClass } from './healthPremiumsPaths';

type OfficialChange = Partial<Record<HealthPremiumRiskClass, Readonly<Record<string, number>>>>;

/** Anno del premio nuovo → classe d'età → cantone → variazione in percento. */
export const OFFICIAL_MEAN_PREMIUM_CHANGE_PCT: Readonly<Record<number, OfficialChange>> = {
  2026: {
    KIN: {
      AG: 5.3, AI: 5.5, AR: 5.0, BE: 4.9, BL: 5.7, BS: 5.0, FR: 3.9, GE: 4.1, GL: 5.5,
      GR: 5.3, JU: 5.6, LU: 4.0, NE: 3.6, NW: 4.4, OW: 3.8, SG: 4.2, SH: 5.3, SO: 5.5,
      SZ: 4.3, TG: 4.6, TI: 7.7, UR: 5.1, VD: 5.2, VS: 6.5, ZG: -12.9, ZH: 5.9,
    },
    JUG: { TI: 7.3 },
    ERW: { TI: 6.9 },
  },
  2027: {
    KIN: {
      AG: 5.4, AI: 6.2, AR: 3.8, BE: 4.5, BL: 3.9, BS: 4.2, FR: 4.4, GE: 4.2, GL: 4.9,
      GR: 3.5, JU: 6.2, LU: 4.4, NE: 4.5, NW: 4.6, OW: 4.0, SG: 4.9, SH: 5.3, SO: 5.4,
      SZ: 4.5, TG: 4.6, TI: 3.4, UR: 4.6, VD: 3.1, VS: 4.7, ZG: 4.3, ZH: 5.7,
    },
    JUG: { TI: 3.5 },
    ERW: { TI: 3.7 },
  },
};

const INTL: Record<HealthPremiumLocale, string> = { it: 'it-IT', en: 'en-GB', de: 'de-CH', fr: 'fr-CH' };

const COPY: Record<HealthPremiumLocale, {
  withFigure: (change: string) => string;
  withoutFigure: string;
}> = {
  it: {
    withFigure: (change) => `L’UFSP pubblica invece la media di tutti gli assicurati: per questo cantone e questa fascia d’età ${change}.`,
    withoutFigure: 'L’UFSP pubblica invece la media di tutti gli assicurati, quindi le sue percentuali possono essere un po’ diverse.',
  },
  en: {
    withFigure: (change) => `The FOPH publishes the average across all insured people instead: ${change} for this canton and age group.`,
    withoutFigure: 'The FOPH publishes the average across all insured people instead, so its percentages can differ slightly.',
  },
  de: {
    withFigure: (change) => `Das BAG veröffentlicht dagegen den Durchschnitt aller Versicherten: ${change} für diesen Kanton und diese Altersgruppe.`,
    withoutFigure: 'Das BAG veröffentlicht dagegen den Durchschnitt aller Versicherten; seine Prozentsätze können deshalb leicht abweichen.',
  },
  fr: {
    withFigure: (change) => `L’OFSP publie de son côté la moyenne de tous les assurés : ${change} pour ce canton et cette classe d’âge.`,
    withoutFigure: 'L’OFSP publie de son côté la moyenne de tous les assurés ; ses pourcentages peuvent donc différer légèrement.',
  },
};

/** Dice che le nostre variazioni sono mediane e, quando la tabella c'è, accosta la media ufficiale. */
export function officialMeanNote(
  locale: HealthPremiumLocale,
  year: number,
  cantonCode: string | null,
  riskClass: HealthPremiumRiskClass | null,
): string {
  const value = cantonCode && riskClass
    ? OFFICIAL_MEAN_PREMIUM_CHANGE_PCT[year]?.[riskClass]?.[cantonCode]
    : undefined;
  if (value === undefined) return COPY[locale].withoutFigure;
  const number = new Intl.NumberFormat(INTL[locale], { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(value));
  const sign = value < 0 ? '−' : '+';
  return COPY[locale].withFigure(`${sign}${number}${locale === 'en' ? '%' : ' %'}`);
}
