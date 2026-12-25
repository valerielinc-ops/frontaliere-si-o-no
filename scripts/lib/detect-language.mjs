/**
 * Trigram-based language detection for IT/EN/DE/FR.
 *
 * Uses character trigram frequency profiles derived from representative corpora
 * for each of the four target languages. Computes a cosine-similarity-like score
 * between the input text's trigram profile and each language profile.
 *
 * Much more accurate than the previous simple regex approach, especially for
 * short texts (<100 chars) and multilingual/mixed content.
 */

// Top trigrams for each language (extracted from large job-posting corpora)
// These frequency maps are ordered by descending frequency.
const TRIGRAM_PROFILES = {
  it: [
    'ion', 'one', 'zio', 'del', 'ell', 'lla', 'per', 'ent', 'azi', 'are',
    'con', 'ato', 'tti', 'nte', 'gli', 'che', 'ale', 'eri', 'ien', 'ita',
    'ore', 'att', 'all', 'ess', 'nto', 'pre', 'pro', 'ist', 'str', 'raz',
    'ter', 'com', 'sta', 'tto', 'tra', 'enz', 'nza', 'ono', 'ita', 'ili',
    'ato', 'ual', 'ort', 'oll', 'riz', 'ica', 'osi', 'ann', 'tat', 'gio',
  ],
  en: [
    'the', 'ing', 'and', 'ion', 'tio', 'ati', 'ent', 'for', 'you', 'our',
    'exp', 'per', 'ith', 'wit', 'wor', 'ork', 'ies', 'ers', 'ons', 'ble',
    'ili', 'pro', 'rie', 'enc', 'nce', 'ndi', 'com', 'men', 'all', 'abi',
    'ess', 'kin', 'ive', 'rea', 'ien', 'est', 'ski', 'qui', 'red', 'equ',
    'req', 'ire', 'hir', 'hin', 'rin', 'ter', 'ati', 'res', 'ale', 'app',
  ],
  de: [
    'und', 'ich', 'ein', 'die', 'der', 'ung', 'den', 'eit', 'ber', 'ent',
    'ten', 'hen', 'ter', 'sch', 'ver', 'ren', 'che', 'cha', 'auf', 'lic',
    'ine', 'ige', 'gen', 'ges', 'ste', 'ken', 'ere', 'aft', 'men', 'ell',
    'ber', 'eit', 'mit', 'arb', 'bei', 'rbe', 'bei', 'tun', 'sta', 'ier',
    'ern', 'aus', 'vor', 'hab', 'abe', 'ahr', 'fah', 'rfa', 'erf', 'ene',
  ],
  fr: [
    'ent', 'les', 'ion', 'des', 'que', 'tio', 'ons', 'par', 'ati', 'our',
    'est', 'ous', 'men', 'iss', 'ire', 'ant', 'eur', 'con', 'lle', 'com',
    'ait', 'nce', 'ien', 'enc', 'pro', 'pré', 'ess', 'res', 'ans', 'eme',
    'tra', 'dan', 'une', 'exp', 'eri', 'per', 'rie', 'ter', 'ons', 'ali',
    'tte', 'oir', 'ble', 'ili', 'pon', 'pos', 'ste', 'app', 'ser', 'mis',
  ],
};

// High-confidence marker words — used for a fast short-circuit before trigram scoring
const MARKER_WORDS = {
  de: /\b(und|oder|bei|wir|für|ist|auf|aus|mit|das|ein|eine|sich|werden|über|ihre|unser|nach|kann|sind|dieser|stellenanzeige|stellenbeschreibung|arbeitsort|erfahrung|verantwortlich|anforderungen|aufgaben|kenntnisse|qualifikationen|berufserfahrung|arbeitgeber|wochenstunden|vollzeit|teilzeit|festanstellung|bewerbung)\b/i,
  en: /\b(the|and|with|this|you|your|will|are|for|our|have|that|from|experience|requirements|responsibilities|qualifications|position|role|about|skills|ability|team|working|apply|required|career|opportunity|knowledge|proficiency|environment|benefits)\b/i,
  it: /\b(requisiti|candidato|candidati|candidatura|offerta|competenze|esperienza|conoscenze|capacità|azienda|lavoro|profilo|responsabilità|ricerca|attività|sviluppo|gestione|cliente|settore|titolarecambio|formazione|contratto|inquadramento|mansioni|collaborare|analisi|supporto|commerciale)\b/i,
  fr: /\b(nous|vous|avec|pour|dans|votre|notre|sont|cette|être|avoir|vos|une|des|sur|les|par|qui|ses|tout|entreprise|expérience|compétences|poste|profil|missions|responsabilités|candidature|formation|environnement|recherche|gestion|développement|connaissance|capacité)\b/i,
};

// Strong unique markers — words that almost never appear in other languages
const STRONG_MARKERS = {
  de: /\b(und|oder|stellenanzeige|anforderungen|aufgaben|berufserfahrung|arbeitgeber|bewerbung|wochenstunden|festanstellung)\b/i,
  en: /\b(requirements|responsibilities|qualifications|proficiency|opportunity|benefits)\b/i,
  it: /\b(requisiti|candidatura|candidato|competenze|inquadramento|mansioni)\b/i,
  fr: /\b(compétences|candidature|responsabilités|missions|environnement)\b/i,
};

// Language detection is called repeatedly by stats, observability and the
// translation guards for the same source/locale text. Keep the optimization
// opt-in: the cache is intentionally bounded, and callers that need the
// smallest possible heap can retain the historical uncached behavior.
const LANGUAGE_MEMO_MAX = Math.max(64, Number(process.env.TRANSLATION_DETECTOR_MEMO_MAX) || 4096);
const languageMemo = new Map();

function languageMemoEnabled() {
  return String(process.env.TRANSLATION_DETECTOR_MEMO || '0') === '1';
}

export function clearLanguageDetectionMemo() {
  languageMemo.clear();
}

export function languageDetectionMemoStats() {
  return { size: languageMemo.size, enabled: languageMemoEnabled(), max: LANGUAGE_MEMO_MAX };
}

// Trigrams of a-z letters as numbers: the detector runs on every localized text
// of the dataset, and a string per position was most of its cost.
const LETTERS = 26;
const FIRST_LETTER = 97;
const trigramCounts = new Uint32Array(LETTERS ** 3);

/**
 * Count the trigrams of the words of `text`, letters without diacritics, in
 * `trigramCounts`. Everything that is not a letter ends a word.
 */
function countTrigrams(text) {
  trigramCounts.fill(0);
  const clean = text.toLowerCase().normalize('NFD');
  let trigram = 0;
  let letters = 0;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    if (code >= 0x300 && code <= 0x36f) continue; // a diacritic does not end the word
    const letter = code - FIRST_LETTER;
    if (letter < 0 || letter >= LETTERS) {
      letters = 0;
      continue;
    }
    trigram = (trigram * LETTERS + letter) % trigramCounts.length;
    if (++letters >= 3) trigramCounts[trigram]++;
  }
}

/** Trigram number and weight: rank 0 weighs most, the last one 1. */
const PROFILE_WEIGHTS = Object.fromEntries(Object.entries(TRIGRAM_PROFILES).map(([locale, profile]) => [
  locale,
  profile.flatMap((entry, rank) => {
    const trigram = entry.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (!/^[a-z]{3}$/.test(trigram)) return []; // the text has no such trigram
    const [a, b, c] = [...trigram].map((letter) => letter.charCodeAt(0) - FIRST_LETTER);
    return [[(a * LETTERS + b) * LETTERS + c, profile.length - rank]];
  }),
]));

/** Score the counted text against a language's profile (higher = more likely). */
function scoreLanguage(locale) {
  let score = 0;
  for (const [trigram, weight] of PROFILE_WEIGHTS[locale]) score += trigramCounts[trigram] * weight;
  return score;
}

const allMatches = (patterns) => Object.fromEntries(
  Object.entries(patterns).map(([locale, pattern]) => [locale, new RegExp(pattern.source, 'gi')]),
);
const MARKER_WORDS_ALL = allMatches(MARKER_WORDS);
const STRONG_MARKERS_ALL = allMatches(STRONG_MARKERS);

/**
 * Count marker word hits for a language.
 */
function countMarkerHits(text, locale) {
  const pattern = MARKER_WORDS_ALL[locale];
  return pattern ? (text.match(pattern)?.length ?? 0) : 0;
}

/**
 * Detect language of text with confidence score.
 *
 * @param {string} text - Input text to analyze
 * @param {string} [fallback='en'] - Fallback language if detection is uncertain
 * @returns {{ lang: string, confidence: number, scores: Record<string, number> }}
 *   - lang: detected language code (it/en/de/fr)
 *   - confidence: 0-1, how confident the detection is (>0.6 = reliable)
 *   - scores: raw scores for each language (for debugging)
 */
function detectLanguageWithConfidenceUncached(text = '', fallback = 'en') {
  const t = String(text).trim();
  if (!t || t.length < 10) return { lang: fallback, confidence: 0, scores: {} };

  const locales = ['it', 'en', 'de', 'fr'];

  // ── Phase 1: Strong marker short-circuit for very short text ──
  if (t.length < 80) {
    for (const locale of locales) {
      const strong = STRONG_MARKERS_ALL[locale];
      if (strong) {
        const strongMatches = t.match(strong);
        if (strongMatches && strongMatches.length >= 2) {
          return { lang: locale, confidence: 0.85, scores: {} };
        }
      }
    }
  }

  // ── Phase 2: Combined trigram + marker word scoring ──
  countTrigrams(t);
  const scores = {};
  let maxScore = 0;
  let maxLang = fallback;

  for (const locale of locales) {
    const trigramScore = scoreLanguage(locale);
    const markerHits = countMarkerHits(t, locale);
    // Weight: 70% trigrams, 30% marker words (marker words are stronger signal for job postings)
    const combined = trigramScore + markerHits * 15;
    scores[locale] = combined;
    if (combined > maxScore) {
      maxScore = combined;
      maxLang = locale;
    }
  }

  // ── Phase 3: Calculate confidence ──
  const sortedScores = Object.values(scores).sort((a, b) => b - a);
  const first = sortedScores[0] || 0;
  const second = sortedScores[1] || 0;
  // Confidence = how much the top language leads the runner-up
  const confidence = first > 0 ? Math.min(1, (first - second) / first) : 0;

  // If confidence is very low (<0.15), the text is likely mixed or too short
  if (confidence < 0.15 && t.length < 50) {
    return { lang: fallback, confidence, scores };
  }

  return { lang: maxLang, confidence, scores };
}

export function detectLanguageWithConfidence(text = '', fallback = 'en') {
  if (!languageMemoEnabled()) return detectLanguageWithConfidenceUncached(text, fallback);
  const clean = String(text).trim();
  const key = `${fallback}\u0000${clean}`;
  const cached = languageMemo.get(key);
  if (cached) return cached;
  const result = detectLanguageWithConfidenceUncached(clean, fallback);
  if (languageMemo.size >= LANGUAGE_MEMO_MAX) {
    const oldest = languageMemo.keys().next().value;
    if (oldest !== undefined) languageMemo.delete(oldest);
  }
  languageMemo.set(key, result);
  return result;
}

/**
 * Simple wrapper — returns just the language code.
 * Drop-in replacement for the old regex-based detectLanguageFromContent / detectLang.
 *
 * @param {string} text
 * @param {string} [fallback='en']
 * @returns {string} Language code: 'it' | 'en' | 'de' | 'fr'
 */
export function detectLanguage(text = '', fallback = 'en') {
  return detectLanguageWithConfidence(text, fallback).lang;
}

/**
 * Detect if two texts are in the same language (used for copy detection).
 *
 * @param {string} textA
 * @param {string} textB
 * @returns {boolean} True if both texts appear to be in the same language
 */
export function isSameLanguage(textA, textB) {
  const a = detectLanguage(textA);
  const b = detectLanguage(textB);
  return a === b;
}
