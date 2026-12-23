/**
 * Importi NASpI rivalutati ogni anno dall'INPS: unica sorgente per il
 * calcolatore (`NASPI_2026` in services/calculationService.ts) e per i testi
 * SEO/FAQ nelle quattro lingue. Modulo foglia, senza import: sta nel grafo
 * dell'entry (seo-pages, faq-translations) e il motore di calcolo no.
 *
 * 2026: circolare INPS n. 4 del 28 gennaio 2026, paragrafo 6 (retribuzione di
 * riferimento, D.Lgs. 22/2015 art. 4 c. 2, e importo massimo mensile).
 * Per un anno nuovo si aggiunge una riga con la sua circolare.
 */
export const NASPI_AMOUNTS_BY_YEAR = {
  2026: { referenceWageEUR: 1456.72, maxMonthlyEUR: 1584.7 },
} as const;

type NaspiLocale = 'it' | 'en' | 'de' | 'fr';

// Formato scritto a mano: `Intl` in italiano toglie il separatore alle migliaia
// con quattro cifre, e il testo cambierebbe con la versione di ICU.
const SEPARATORS: Record<NaspiLocale, { thousands: string; decimal: string }> = {
  it: { thousands: '.', decimal: ',' },
  en: { thousands: ',', decimal: '.' },
  de: { thousands: '.', decimal: ',' },
  fr: { thousands: ' ', decimal: ',' },
};

function formatAmount(value: number, locale: NaspiLocale): string {
  const { thousands, decimal } = SEPARATORS[locale];
  const [integer, cents] = value.toFixed(2).split('.');
  return `${integer.replace(/\B(?=(\d{3})+$)/g, thousands)}${decimal}${cents}`;
}

/** Importi NASpI dell'anno gia' formattati per la lingua, senza simbolo di valuta. */
export function naspiAmountsText(
  locale: NaspiLocale,
  year: keyof typeof NASPI_AMOUNTS_BY_YEAR = 2026,
): { referenceWage: string; maxMonthly: string } {
  const { referenceWageEUR, maxMonthlyEUR } = NASPI_AMOUNTS_BY_YEAR[year];
  return { referenceWage: formatAmount(referenceWageEUR, locale), maxMonthly: formatAmount(maxMonthlyEUR, locale) };
}
