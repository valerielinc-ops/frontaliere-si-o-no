/**
 * EQE's vacancy cards append this call-to-action to the linked job title.
 * Keep the suffix contract shared by publication and detail-title matching.
 */
export const EQE_CH_TRAILING_CTA_RX = /\s+mehr\s+erfahren\s*$/iu;

/**
 * Remove EQE's trailing card CTA while preserving the vacancy's title casing.
 * The match is scoped to EQE titles and to the complete final phrase.
 *
 * @param {string} value
 * @returns {string}
 */
export function normalizeEqeChJobTitle(value = '') {
  return String(value || '')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(EQE_CH_TRAILING_CTA_RX, '')
    .trim();
}
