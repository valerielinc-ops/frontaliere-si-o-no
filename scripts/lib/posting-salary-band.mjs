/**
 * The yearly CHF band a posting states under an explicit pay label, or null.
 *
 * Strict on purpose: a figure shown as the employer's must be the employer's.
 * A CHF amount alone is not read (most are benefits, bonuses or monthly pay):
 * it takes a pay label, two bounds written in full, and one single band in the
 * whole posting.
 */

const LABEL = String.raw`(?:lohnband|salärband|jahreslohn|jahressalär|base\s+salary\s+range)`;
// Words or line breaks between the label and the figures («für diese Funktion liegt … zwischen»): no digit, no sentence end.
const GAP = String.raw`[^0-9.!?]{0,90}?`;
const CURRENCY = String.raw`(?:CHF|SFr\.|Fr\.)`;
const AMOUNT = String.raw`(\d{2,3}['’.,]\d{3})(?:\.[–—-])?(?!\d)`;
const JOIN = String.raw`\s*(?:-|–|—|und|bis|and|to)\s*`;
const BAND = new RegExp(
  `${LABEL}${GAP}(?:${CURRENCY}\\s*${AMOUNT}${JOIN}(?:${CURRENCY}\\s*)?${AMOUNT}|${AMOUNT}${JOIN}${AMOUNT}\\s*${CURRENCY})`,
  'gi',
);
const MONTHLY = /^[^.\n]{0,30}?(?:pro monat|\/\s?monat|monatlich|per month|monthly)/i;

const MIN_YEARLY = 30_000;
const MAX_YEARLY = 400_000;

/**
 * @param {unknown} text the posting in its source language
 * @returns {{ min: number, max: number } | null}
 */
export function statedYearlySalaryBand(text) {
  const source = String(text ?? '').replace(/\u00a0/g, ' ');
  const bands = new Map();
  for (const match of source.matchAll(BAND)) {
    if (MONTHLY.test(source.slice(match.index + match[0].length))) return null;
    const [min, max] = [match[1] ?? match[3], match[2] ?? match[4]].map((value) => Number(value.replace(/\D/g, '')));
    if (!(min >= MIN_YEARLY && max >= min && max <= MAX_YEARLY && max <= min * 2)) return null;
    bands.set(`${min}-${max}`, { min, max });
  }
  return bands.size === 1 ? bands.values().next().value : null;
}
