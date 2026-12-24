/**
 * Profession names as job alerts read them.
 *
 * The shared taxonomy (scripts/lib/profession-taxonomy.mjs) also decides the
 * board search, the membership of the profession pages and the keyword-page
 * counts, so what only the alerts need is added here and nowhere else: the
 * names our pages save that the taxonomy does not know, and the spellings
 * (gender-neutral, accented, hyphenated) that a plain substring match misses.
 */
import {
  LOCALITY_TOKENS,
  matchProfession,
  normalizeText,
  SEARCH_STOP_WORDS,
  taxonomyEntry,
} from '../scripts/lib/profession-taxonomy.mjs';
import { expandKeywordsWithSynonymPhrases } from './professionSynonymsCore.mjs';

/**
 * Compared with the WHOLE keyword, never with one of its words: "worker" must
 * not turn "social worker" into a factory worker.
 */
const EXTRA_NAMES = new Map([
  ['krankenpfleger', 'infermiere'],
  ['krankenpflegerin', 'infermiere'],
  ['krankenschwester', 'infermiere'],
  ['worker', 'operaio'],
  ['factory worker', 'operaio'],
  ['industriearbeiter', 'operaio'],
  ['clerk', 'impiegato'],
  ['employe', 'impiegato'],
  ['employee de bureau', 'impiegato'],
  ['employe de bureau', 'impiegato'],
  ['erzieher', 'educatore'],
  ['erzieherin', 'educatore'],
  // The taxonomy files this one under social worker; our educator page saves it.
  ['sozialpadagoge', 'educatore'],
  ['sozialpadagogin', 'educatore'],
  ['logopaede', 'logopedista'],
  ['logopaedin', 'logopedista'],
  ['healthcare assistant', 'oss'],
  ['fachperson gesundheit', 'oss'],
  ['assistant soins', 'oss'],
  ['ernaehrungsberater', 'dietista'],
  ['ernaehrungsberaterin', 'dietista'],
  ['automation technician', 'automazione'],
  ['technicien en automatisation', 'automazione'],
  ['berufskraftfahrer', 'autista'],
  ['optician', 'ottico-optometrista'],
  ['pasticciere', 'pasticcere'],
]);

/**
 * Matched as substrings of the listing text, which keeps accents and hyphens:
 * the taxonomy's unaccented "logopade" never matches "Logopäde".
 */
const EXTRA_SYNONYMS = new Map([
  ['infermiere', ['krankenpfleger', 'krankenschwester']],
  ['educatore', ['erzieher', 'sozialpädagoge', 'sozialpädagogin', 'éducateur', 'éducatrice']],
  ['logopedista', ['logopäde', 'logopädin', 'logopédiste']],
  ['dietista', ['ernährungsberater', 'diététicien']],
  ['oss', ['fachperson gesundheit']],
  ['assistente-cura', ['aide-soignant']],
  ['ostetrica', ['sage-femme']],
  ['pasticcere', ['pasticciere']],
  // Blue-collar "-mitarbeiter" titles: found before only because "arbeiter"
  // sat inside every "Mitarbeiter".
  ['operaio', [
    'betriebsmitarbeiter', 'lagermitarbeiter', 'logistikmitarbeiter', 'montagemitarbeiter',
    'mitarbeiter logistik', 'mitarbeiter produktion',
  ]],
  ['impiegato', ['employé de commerce', 'employée de commerce']],
  ['muratore', ['maçon']],
  ['elettricista', ['électricien']],
  ['ingegnere', ['ingénieur']],
  ['fisioterapista', ['physiothérapeute']],
  ['meccanico', ['mécanicien']],
]);

/**
 * Words of a trade, not professions, with the spellings listings use. "sanità" shares a prefix with
 * "Sanitärinstallateur", so the typing tolerance of the taxonomy would read it
 * as plumber. "sanitario" (the plumber's word) is left alone.
 */
const SECTOR_WORDS = new Map([
  ['sanita', ['sanità']],
  // A word this short is matched whole, and German writes the building trades
  // as one word. "Aufbau" and "Ausbau" stay out.
  ['bau', [
    'bauarbeit', 'bauführ', 'bauherr', 'bauingenieur', 'baukran', 'bauleit', 'baumanagement', 'baumaschin',
    'baupraktiker', 'bauprojekt', 'bauspengler', 'baustelle', 'bauunternehm', 'bauzeichn', 'fassadenbau',
    'fensterbau', 'gartenbau', 'gerüstbau', 'gleisbau', 'hochbau', 'holzbau', 'ingenieurbau', 'innenausbau',
    'landschaftsbau', 'metallbau', 'neubau', 'rohbau', 'rohrleitungsbau', 'stahlbau', 'strassenbau', 'tiefbau',
    'trockenbau', 'umbau',
  ]],
  ['cad', ['autocad']],
]);

/** The keyword without stop words, places, numbers and gender markers. */
function professionName(keyword) {
  return normalizeText(keyword)
    .split(' ')
    .filter((token) => (
      token.length >= 2
      && !SEARCH_STOP_WORDS.has(token)
      && !LOCALITY_TOKENS.has(token)
      && !/^\d+$/.test(token)
    ))
    .join(' ');
}

/** Whether an alert reads `keyword` as a profession, not as free text or a trade word. */
export function namesAlertProfession(keyword) {
  const name = professionName(keyword);
  return Boolean(name) && !SECTOR_WORDS.has(name)
    && (matchProfession(String(keyword)) !== null || EXTRA_NAMES.has(name));
}

/**
 * The keywords plus every alias phrase of the professions they name.
 * @param {readonly string[]} keywords Lowercased alert keywords.
 * @returns {string[]}
 */
export function expandAlertKeywords(keywords) {
  const expanded = new Set(keywords);
  for (const keyword of keywords) {
    const name = professionName(keyword);
    if (!name) continue;
    const sectorSpellings = SECTOR_WORDS.get(name);
    if (sectorSpellings) {
      for (const spelling of sectorSpellings) expanded.add(spelling);
      continue;
    }
    for (const phrase of expandKeywordsWithSynonymPhrases([keyword])) expanded.add(phrase);
    const known = matchProfession(String(keyword));
    const extra = EXTRA_NAMES.get(name);
    if (extra && extra !== known) {
      for (const alias of taxonomyEntry(extra)?.aliases ?? []) expanded.add(alias);
    }
    for (const id of [known, extra]) {
      for (const synonym of EXTRA_SYNONYMS.get(id) ?? []) expanded.add(synonym);
    }
  }
  return [...expanded];
}
