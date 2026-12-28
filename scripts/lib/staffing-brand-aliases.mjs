/**
 * Shared, curated staffing-brand aliases. Keep this file dependency-free: the
 * prospector classifier and the indexing planner both need the same names.
 */
export const KNOWN_STAFFING_BRAND_ALIASES = Object.freeze([
  'agat', 'albedis', 'anker swiss', 'avenir emplois', 'baumont', 'bellini personal',
  'careerplus', 'carejob', 'das team', 'experis', 'fed group', 'ficoba',
  'flexsis', 'g and l partner', 'gi group', 'gi life sciences', 'hays',
  'hotelis', 'il team', 'job ticino', 'le job', 'leteam', 'medicalis',
  'michael page', 'mito personal', 'moreno placements', 'north south', 'opus emploi',
  'opus personale', 'pemsa', 'prime international jobs', 'proactif personnel',
  'provia personal', 'sago personal', 'sigma talent', 'sigma valais', 'sorgeco',
  'swag swiss work', 'swiss link interim', 'team personnel', 'uniman',
  'valjob', 'wio personal', 'work management', 'work selection',
]);

const LEGAL_FORM_TOKENS = new Set([
  'ag', 'gmbh', 'inc', 'llc', 'ltd', 'sa', 'sagl', 'sarl', 'sasu', 'spa', 'srl',
  'limited', 'societa', 'societe', 'company', 'co', 'cie',
]);
const GEOGRAPHY_TOKENS = new Set([
  'ch', 'schweiz', 'swiss', 'switzerland', 'suisse', 'svizzera', 'ticino',
]);

function tokenize(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function staffingAliasMatchesEmployer(alias, employerTokens) {
  const aliasTokens = alias.split(' ').filter(Boolean);
  if (!aliasTokens.length || aliasTokens.length > employerTokens.length) return false;
  for (let start = 0; start <= employerTokens.length - aliasTokens.length; start += 1) {
    if (aliasTokens.every((token, index) => employerTokens[start + index] === token)) return true;
  }
  return false;
}

/** Return a known brand when its complete token sequence appears in the name. */
export function knownStaffingBrandAlias(employerName, employerTokens = null) {
  const rawTokens = tokenize(employerName);
  const meaningful = Array.isArray(employerTokens)
    ? employerTokens
    : rawTokens.filter((token) => !LEGAL_FORM_TOKENS.has(token) && !GEOGRAPHY_TOKENS.has(token));
  return KNOWN_STAFFING_BRAND_ALIASES.find((alias) =>
    staffingAliasMatchesEmployer(alias, meaningful) || staffingAliasMatchesEmployer(alias, rawTokens)) || null;
}

export function hasKnownStaffingBrandAlias(employerName) {
  return Boolean(knownStaffingBrandAlias(employerName));
}
