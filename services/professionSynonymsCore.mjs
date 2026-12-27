/**
 * Runtime-safe core for the profession synonym bridge.
 *
 * Keep the taxonomy expansion in an .mjs module so both browser-bundled
 * TypeScript consumers and the Node job-alert sender use the same aliases.
 * The TypeScript facade preserves the existing import surface for UI code.
 */
import {
  LOCALITY_TOKENS,
  matchProfession,
  matchProfessionTitle,
  normalizeText,
  PROFESSION_TAXONOMY,
  SEARCH_STOP_WORDS,
} from '../scripts/lib/profession-taxonomy.mjs';

const ALIAS_TEXT_BY_PROFESSION_ID = new Map(
  PROFESSION_TAXONOMY.map((entry) => [entry.id, entry.aliases.join(' ')]),
);
const ALIAS_PHRASES_BY_PROFESSION_ID = new Map(
  PROFESSION_TAXONOMY.map((entry) => [entry.id, entry.aliases]),
);

/**
 * Trades the taxonomy has no entry for. They only add searchable text to a
 * matching title: a taxonomy entry would also create SEO targets and keywords.
 */
const SEARCH_ONLY_TRADES = [
  ['elettromeccanico', 'elettromeccanica', 'elektromechaniker', 'elektromechanikerin', 'electromecanicien', 'electromecanicienne', 'electromechanic'],
  ['fabbro', 'schlosser', 'schlosserin', 'serrurier', 'serruriere', 'locksmith'],
  ['carrozziere', 'carrosseriespengler', 'carrosseriespenglerin', 'carrossier', 'carrossiere', 'panel beater'],
];

/**
 * Title words that name a trade without being one of its aliases. A title used
 * to reach these through the typing prefix of the query matcher, which also read
 * «account» as «accountant» and listed account managers under «contabile».
 */
const TITLE_WORDS = [
  ['venditore', ['vendita', 'vendite']],
  ['receptionist', ['reception']],
  ['cassiere', ['alla cassa', 'a cassa', 'addetto cassa', 'addetta cassa']],
  ['elettricista', ['installatore elettrico', 'installatrice elettrica', 'trice elettrico', 'montatore elettrico', 'quadri elettrici']],
  ['responsabile-negozio', ['direttore di filiale', 'direttrice di filiale', 'responsabile di filiale']],
  ['idraulico', ['impianti sanitari']],
  ['risorse-umane', ['responsabile del personale', 'amministrazione del personale']],
  ['agente-sicurezza', ['guardia', 'security officer', 'security guard']],
];

const TITLE_ID_CACHE = new Map();
const PROFESSION_ID_CACHE = new Map();
const PROFESSION_ID_CACHE_MAX = 2048;

function cachedMatchProfession(text) {
  let id = PROFESSION_ID_CACHE.get(text);
  if (id === undefined) {
    id = matchProfession(text);
    if (PROFESSION_ID_CACHE.size >= PROFESSION_ID_CACHE_MAX) PROFESSION_ID_CACHE.clear();
    PROFESSION_ID_CACHE.set(text, id);
  }
  return id;
}

/** The profession a job title names: whole words only, no typing prefix. */
function cachedTitleProfession(title) {
  let id = TITLE_ID_CACHE.get(title);
  if (id === undefined) {
    const words = ` ${normalizeText(title)} `;
    id = matchProfessionTitle(title)
      ?? TITLE_WORDS.find(([, list]) => list.some((word) => words.includes(` ${word} `)))?.[0]
      ?? null;
    if (TITLE_ID_CACHE.size >= PROFESSION_ID_CACHE_MAX) TITLE_ID_CACHE.clear();
    TITLE_ID_CACHE.set(title, id);
  }
  return id;
}

/**
 * Return every locale/gender alias for the profession recognized in a title.
 * A job titled "Infermiera" therefore gains "nurse", "infirmier" and
 * "pflegefachfrau" as searchable text.
 */
export function professionSynonymText(title) {
  const id = cachedTitleProfession(String(title || ''));
  if (id) return ALIAS_TEXT_BY_PROFESSION_ID.get(id) ?? '';
  const words = ` ${normalizeText(String(title || ''))} `;
  const group = SEARCH_ONLY_TRADES.find((aliases) => aliases.some((alias) => words.includes(` ${alias} `)));
  return group ? group.join(' ') : '';
}

function isPlausibleProfessionToken(keyword) {
  const tokens = normalizeText(keyword)
    .split(' ')
    .filter((token) => (
      token.length >= 2
      && !SEARCH_STOP_WORDS.has(token)
      && !LOCALITY_TOKENS.has(token)
      && !/^\d+$/.test(token)
    ));
  return tokens.length > 0;
}

/**
 * Expand query keywords with sibling-profession aliases from the shared
 * taxonomy. Non-profession keywords are returned unchanged.
 * @param {readonly string[]} [keywords=[]] Query keywords; the input is only
 *   iterated and copied into the returned expansion set.
 * @returns {string[]}
 */
export function expandKeywordsWithSynonyms(keywords = []) {
  const source = Array.isArray(keywords) ? keywords : [];
  const expanded = new Set(source);
  for (const keyword of source) {
    if (!isPlausibleProfessionToken(keyword)) continue;
    const id = cachedMatchProfession(keyword);
    const aliasText = id ? ALIAS_TEXT_BY_PROFESSION_ID.get(id) : undefined;
    if (!aliasText) continue;
    for (const alias of aliasText.split(' ')) {
      if (alias) expanded.add(alias);
    }
  }
  return Array.from(expanded);
}

/**
 * Expand hard-filter keywords with sibling-profession aliases while keeping
 * every alias phrase intact. This is deliberately separate from the
 * token-oriented search expansion above: a phrase such as "health care
 * assistant" must not turn "health" or "assistant" into independent hard
 * filters for an alert that asked for OSS.
 * @param {readonly string[]} [keywords=[]] Query keywords.
 * @returns {string[]}
 */
export function expandKeywordsWithSynonymPhrases(keywords = []) {
  const source = Array.isArray(keywords) ? keywords : [];
  const expanded = new Set(source);
  for (const keyword of source) {
    if (!isPlausibleProfessionToken(keyword)) continue;
    const id = cachedMatchProfession(keyword);
    const aliases = id ? ALIAS_PHRASES_BY_PROFESSION_ID.get(id) : undefined;
    if (!aliases) continue;
    for (const alias of aliases) expanded.add(alias);
  }
  return Array.from(expanded);
}
