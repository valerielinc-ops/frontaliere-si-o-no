// Due margini ipotetici per illustrare lo spread.
const EXAMPLE_FIRST_SPREAD = 0.0266;
const EXAMPLE_SECOND_SPREAD = 0.0025;

/** Cifre dell'esempio sullo spread, ricavate dal tasso mostrato in pagina. */
export function buildSpreadExample(rate: number, locale: string): Record<string, string> {
 const firstQuote = rate * (1 - EXAMPLE_FIRST_SPREAD);
 const secondQuote = rate * (1 - EXAMPLE_SECOND_SPREAD);
 const format = (value: number, digits: number) => value.toLocaleString(locale, {
  minimumFractionDigits: digits,
  maximumFractionDigits: digits,
 });
 return {
  real: format(rate, 4),
  firstQuote: format(firstQuote, 4),
  diff: format(rate - firstQuote, 4),
  spread: format(EXAMPLE_FIRST_SPREAD * 100, 2),
  secondQuote: format(secondQuote, 4),
  difference: format((secondQuote - firstQuote) * 1000, 2),
 };
}
