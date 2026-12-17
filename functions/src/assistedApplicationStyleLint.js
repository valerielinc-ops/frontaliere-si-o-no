/**
 * Check of the "machine" phrases in the texts that leave in the candidate's name (the letter, the e-mail to the
 * employer, the short portal texts, the follow-ups), in the four languages of the product.
 *
 * Deterministic and advisory: it never blocks anything. A text with findings is written once more with the list
 * of the points; if the second version is not better, the better of the two stays and the application goes on
 * (styleLintPass). The fact gate (assistedApplicationAiDraftCore.js checkDraftTexts) stays the only gate.
 *
 * Switch: ASSISTED_APPLICATION_STYLE_LINT, "off" (default) | "shadow" (measures, changes nothing) | "on".
 * The word lists are short on purpose: a phrase here is one a reader recognises at once, not a style opinion.
 *
 * Pure JavaScript: imported by the functions and by the runner scripts.
 */

export const STYLE_LINT_KEY = 'ASSISTED_APPLICATION_STYLE_LINT';
export const STYLE_LINT_MODES = Object.freeze(['off', 'shadow', 'on']);
export const STYLE_LINT_KINDS = Object.freeze(['empty_phrase', 'repeated_across', 'dash_chain', 'adjective_triplet', 'same_opening']);
const MAX_FINDINGS = 12;
const SHINGLE_WORDS = 7;
const CONTEXT_CHARS = 90;

/** "off" unless the value is exactly one of the other two words. */
export function styleLintMode(env = process.env) {
  const value = String(env?.[STYLE_LINT_KEY] ?? 'off').trim().toLowerCase();
  return value === 'on' || value === 'shadow' ? value : 'off';
}

/** Lowercase, no accents, "ß" as "ss", apostrophes and hyphens unified: how the lists below are written. */
export function fold(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[’‘`´]/g, "'")
    .replace(/[\u2010\u2011\u2012]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const wordsOf = (text) => fold(text).replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(' ').filter(Boolean);

// ── The lists (folded: no accents; hyphens kept, so "fast-paced" is written so) ─────────────────────────────

const EMPTY_PHRASES = {
  it: ['con la presente', 'mi pregio di', 'mi permetto di', 'team player', 'persona dinamica', 'persona motivata',
    'il candidato ideale', 'la persona giusta per', 'valore aggiunto', 'ambiente stimolante', 'ambiente dinamico',
    'nuove sfide', 'grande passione', 'con grande entusiasmo', 'perfettamente in linea', 'spirito di squadra',
    'ottime capacita relazionali', 'crescere professionalmente'],
  en: ['i am writing to express', 'i am writing to apply', 'i am excited to apply', 'team player', 'perfect fit',
    'perfect candidate', 'ideal candidate', 'passionate about', 'fast-paced', 'dynamic environment', 'dynamic team',
    'results-driven', 'detail-oriented', 'think outside the box', 'hit the ground running', 'proven track record',
    'value add', 'synergy', 'go-getter', 'self-starter', 'new challenges'],
  de: ['hiermit bewerbe ich mich', 'mit grossem interesse', 'mit grosser freude', 'teamplayer', 'team player',
    'dynamisches umfeld', 'dynamisches team', 'neue herausforderung', 'hochmotiviert', 'ideale kandidat',
    'mehrwert fur ihr', 'leidenschaft fur', 'ich bin ein teamplayer', 'stets zuverlassig'],
  fr: ['je me permets de', 'par la presente', 'personne dynamique', 'personne motivee', "esprit d'equipe",
    'candidat ideal', 'profil ideal', 'valeur ajoutee', 'environnement stimulant', 'environnement dynamique',
    'nouveaux defis', 'grande passion', "c'est avec un vif interet", "c'est avec un grand interet", 'team player'],
};

// Soft-skill adjectives as regex fragments (folded text, endings included): three of them in a row is the pattern.
const ADJECTIVES = {
  it: ['motivat\\w*', 'dinamic\\w*', 'flessibil\\w*', 'affidabil\\w*', 'precis\\w*', 'puntual\\w*', 'determinat\\w*',
    'entusiast\\w*', 'proattiv\\w*', 'organizzat\\w*', 'autonom\\w*', 'responsabil\\w*', 'curios\\w*', 'creativ\\w*',
    'collaborativ\\w*', 'ambizios\\w*', 'appassionat\\w*', 'intraprendent\\w*', 'volenteros\\w*', 'socievol\\w*',
    'costruttiv\\w*', 'positiv\\w*'],
  en: ['motivated', 'dynamic', 'flexible', 'reliable', 'precise', 'punctual', 'determined', 'enthusiastic',
    'proactive', 'organi[sz]ed', 'independent', 'responsible', 'curious', 'creative', 'collaborative', 'ambitious',
    'dedicated', 'committed', 'versatile', 'adaptable', 'resourceful', 'diligent', 'sociable', 'positive'],
  de: ['motiviert\\w*', 'dynamisch\\w*', 'flexibel\\w*', 'zuverlassig\\w*', 'punktlich\\w*', 'engagiert\\w*',
    'begeistert\\w*', 'proaktiv\\w*', 'organisiert\\w*', 'selbststandig\\w*', 'verantwortungsbewusst\\w*', 'neugierig\\w*',
    'kreativ\\w*', 'teamfahig\\w*', 'belastbar\\w*', 'lernbereit\\w*', 'ehrgeizig\\w*', 'aufgeschlossen\\w*',
    'sorgfaltig\\w*', 'gewissenhaft\\w*', 'hilfsbereit\\w*', 'zielstrebig\\w*'],
  fr: ['motive\\w*', 'dynamique\\w*', 'flexible\\w*', 'fiable\\w*', 'precis\\w*', 'ponctuel\\w*', 'determine\\w*',
    'enthousiaste\\w*', 'proactif\\w*', 'proactive\\w*', 'organise\\w*', 'autonome\\w*', 'responsable\\w*', 'curieu\\w*',
    'rigoureu\\w*', 'creatif\\w*', 'creative\\w*', 'serieu\\w*', 'polyvalent\\w*', 'sociable\\w*', 'ambitieu\\w*',
    'engage\\w*', 'adaptable\\w*', 'consciencieu\\w*'],
};
const CONJUNCTION = { it: '(?:e|ed)', en: '(?:and|&)', de: '(?:und)', fr: '(?:et)' };

const languageOf = (language) => (Object.hasOwn(EMPTY_PHRASES, language) ? language : 'it');
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const tripletRegexCache = new Map();
function tripletRegex(language) {
  const key = languageOf(language);
  if (!tripletRegexCache.has(key)) {
    const adjective = `(?:${ADJECTIVES[key].join('|')})`;
    const separator = `(?:\\s*,\\s*(?:${CONJUNCTION[key]}\\s+)?|\\s+${CONJUNCTION[key]}\\s+)`;
    tripletRegexCache.set(key, new RegExp(`(?<![\\p{L}])(${adjective})${separator}(${adjective})${separator}(${adjective})(?![\\p{L}])`, 'u'));
  }
  return tripletRegexCache.get(key);
}

// ── The sentences of a text ────────────────────────────────────────────────────────────────────────────────

/** Sentences of a text without its salutation and closing lines (short lines that end with a comma). */
export function sentencesOf(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n').map((line) => line.trim()).filter(Boolean)
    .filter((line) => !(line.endsWith(',') && line.split(/\s+/).length <= 8));
  return lines.flatMap((line) => line.split(/(?<=[.!?…])\s+/)).map((sentence) => sentence.trim()).filter(Boolean);
}

const snippet = (text, index = 0) => String(text).slice(Math.max(0, index - 20), Math.max(0, index - 20) + CONTEXT_CHARS).replace(/\s+/g, ' ').trim();

// ── The findings ──────────────────────────────────────────────────────────────────────────────────────────

function emptyPhrases(field, text, language) {
  const folded = fold(text);
  const found = [];
  for (const phrase of EMPTY_PHRASES[languageOf(language)]) {
    const at = folded.indexOf(phrase);
    if (at < 0) continue;
    const before = folded[at - 1];
    if (before && /[\p{L}\p{N}]/u.test(before)) continue;
    found.push({ field, kind: 'empty_phrase', token: phrase, context: snippet(folded, at) });
  }
  return found;
}

function dashChains(field, text) {
  const dashes = (value) => (value.match(/—|\s–\s|\s--\s/g) || []).length;
  const crowded = sentencesOf(text).find((sentence) => dashes(sentence) >= 2);
  if (crowded) return [{ field, kind: 'dash_chain', token: '—', context: snippet(crowded) }];
  if (dashes(String(text ?? '')) >= 3) return [{ field, kind: 'dash_chain', token: '—', context: `${dashes(String(text))} long dashes in one text` }];
  return [];
}

function adjectiveTriplets(field, text, language) {
  const regex = tripletRegex(language);
  return sentencesOf(text).flatMap((sentence) => {
    const match = regex.exec(fold(sentence));
    return match ? [{ field, kind: 'adjective_triplet', token: `${match[1]}, ${match[2]}, ${match[3]}`, context: snippet(sentence) }] : [];
  });
}

function sameOpenings(field, text, previousOpenings) {
  const sentences = sentencesOf(text).filter((sentence) => wordsOf(sentence).length >= 3);
  const found = [];
  const byPair = new Map();
  const byWord = new Map();
  for (const sentence of sentences) {
    const words = wordsOf(sentence);
    byPair.set(words.slice(0, 2).join(' '), (byPair.get(words.slice(0, 2).join(' ')) || 0) + 1);
    byWord.set(words[0], (byWord.get(words[0]) || 0) + 1);
  }
  const pair = [...byPair].find(([, count]) => count >= 3);
  const word = [...byWord].find(([, count]) => count >= 4);
  if (pair) found.push({ field, kind: 'same_opening', token: pair[0], context: `${pair[1]} sentences start with the same words` });
  else if (word) found.push({ field, kind: 'same_opening', token: word[0], context: `${word[1]} sentences start with the same word` });
  const first = sentences[0] ? wordsOf(sentences[0]) : [];
  if (first.length >= 5 && previousOpenings.has(first.slice(0, 4).join(' '))) {
    found.push({ field, kind: 'same_opening', token: first.slice(0, 4).join(' '), context: 'opens like an earlier text of the same candidate' });
  }
  return found;
}

function repeatedAcross(field, text, previousShingles) {
  if (!previousShingles.size) return [];
  for (const sentence of sentencesOf(text)) {
    const words = wordsOf(sentence);
    for (let i = 0; i + SHINGLE_WORDS <= words.length; i += 1) {
      if (previousShingles.has(words.slice(i, i + SHINGLE_WORDS).join(' '))) {
        return [{ field, kind: 'repeated_across', token: words.slice(i, i + SHINGLE_WORDS).join(' '), context: snippet(sentence) }];
      }
    }
  }
  return [];
}

/**
 * @param {{texts: Record<string,string>, language?: string, previous?: string[]}} input `texts`: field → text;
 *   `previous`: the candidate's earlier letters and messages (never the texts of this application).
 * @returns {{ok: boolean, issues: Array<{field:string, kind:string, token:string, context:string}>}}
 *   at most MAX_FINDINGS; `context` quotes the text, so it goes to the model for the rewrite and nowhere else.
 */
export function lintStyle({ texts = {}, language = 'it', previous = [] } = {}) {
  const shingles = new Set();
  const openings = new Set();
  for (const earlier of Array.isArray(previous) ? previous : []) {
    const sentences = sentencesOf(earlier);
    const firstWords = sentences.length ? wordsOf(sentences[0]) : [];
    if (firstWords.length >= 5) openings.add(firstWords.slice(0, 4).join(' '));
    for (const sentence of sentences) {
      const words = wordsOf(sentence);
      for (let i = 0; i + SHINGLE_WORDS <= words.length; i += 1) shingles.add(words.slice(i, i + SHINGLE_WORDS).join(' '));
    }
  }
  const issues = Object.entries(texts).flatMap(([field, text]) => {
    if (!String(text ?? '').trim()) return [];
    return [
      ...emptyPhrases(field, text, language),
      ...repeatedAcross(field, text, shingles),
      ...dashChains(field, text),
      ...adjectiveTriplets(field, text, language),
      ...sameOpenings(field, text, openings),
    ];
  }).slice(0, MAX_FINDINGS);
  return { ok: issues.length === 0, issues };
}

/** The counts per kind that a draft keeps about a check: no text, no token. */
export function styleLintSummary(issues) {
  const kinds = {};
  for (const { kind } of issues) kinds[kind] = (kinds[kind] || 0) + 1;
  return { found: issues.length, kinds };
}

/**
 * The one rewrite: `rewrite(issues)` returns the second version (or throws, or returns null); the better of the
 * two stays. Never throws and never blocks: on any failure the first version is kept.
 *
 * @param {object} input
 * @param {'off'|'shadow'|'on'} input.mode
 * @param {*} input.current the first version (whatever shape the caller uses)
 * @param {(version:*)=>Array} input.issuesOf the findings of a version
 * @param {(issues:Array)=>Promise<*>} input.rewrite writes the second version from the findings
 * @param {(version:*)=>boolean} [input.acceptable] a second version that fails this is dropped (the fact gate)
 * @returns {Promise<{version:*, report: null | {mode:string, found:number, kinds:object, rewritten:boolean, after:number|null}}>}
 */
export async function styleLintPass({ mode = 'off', current, issuesOf, rewrite, acceptable = () => true }) {
  if (mode !== 'on' && mode !== 'shadow') return { version: current, report: null };
  let first;
  try {
    first = issuesOf(current);
  } catch {
    return { version: current, report: null };
  }
  const report = { mode, ...styleLintSummary(first), rewritten: false, after: null };
  if (mode === 'shadow' || !first.length) return { version: current, report };
  try {
    const second = await rewrite(first);
    if (second) {
      const after = issuesOf(second);
      report.after = after.length;
      if (after.length < first.length && acceptable(second)) return { version: second, report: { ...report, rewritten: true } };
    }
  } catch {
    // The second writing did not come: the first stays.
  }
  return { version: current, report };
}
