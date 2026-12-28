import latest from '../data/pension-parameters/latest.json' with { type: 'json' };
import annual2026 from '../data/pension-parameters/2026.json' with { type: 'json' };
import annual2027 from '../data/pension-parameters/2027.json' with { type: 'json' };
import { formatPensionCopy, pensionEditionForDate } from './pensionYear.mjs';

/** @param {string} copy @param {Date} [now] */
export function pensionCopyForDate(copy, now) {
  return formatPensionCopy(copy, pensionEditionForDate([latest, annual2027, annual2026], now));
}
