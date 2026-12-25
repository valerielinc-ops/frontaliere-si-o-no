/**
 * Offensive-term guard for machine-translated job titles and slugs.
 *
 * Why this exists (K7, 2026-12-05): the free/AI translators mistranslate rare
 * words into offensive ones ("Aiuto muratore" -> "Murder aid" / "Mordbeihilfe" /
 * "Aide au meurtre", "Coiffeur/euse" -> "Haird-Sperme/euse", "Logopädin" ->
 * "pedophile"). Titles and slugs are derived from those translations and the
 * published slug is then frozen, so the offensive URL stayed live and indexed.
 *
 * Contract:
 *  - Matching is on WHOLE TOKENS after NFC + accent stripping + case folding,
 *    never on substrings: `anal` must not hit `analytics`, `analyst`, `analisi`.
 *    The only prefix matches are the explicit `stems` below (`pedophil`, `sperm`),
 *    which are long enough to be unambiguous.
 *  - The list is deliberately short and per language. A term that is a normal
 *    word in the SAME language stays out (`pute` is a turkey in German, `retard`
 *    is "delay" in French, `ass` is an abbreviation of assistant/associate).
 *    Words that only the employer's own text can legitimately contain
 *    (terrorism, torture, suicide, sexual harassment: faithfully translated
 *    titles) are not on the list at all.
 *  - A term the employer's own title already carries is not "introduced" by a
 *    translation: use `introducesOffensiveTerm`, which compares concepts
 *    across languages (`omicidio` in the source excuses `murder` in the
 *    English title).
 *
 * Pure module: no I/O, safe to import from translation-quality, the dataset
 * writers and published-slug-stability without creating import cycles.
 */

/**
 * @typedef {{ id: string, stems?: string[], forms?: Record<string, string[]> }} OffensiveConcept
 * `stems` apply to every locale (prefix match, stem length >= 5). `forms` are
 * exact normalized tokens per locale.
 */

/** @type {OffensiveConcept[]} */
export const OFFENSIVE_CONCEPTS = [
  { id: 'pedophile', stems: ['pedophil', 'paedophil', 'padophil', 'pedofil'] },
  { id: 'sperm', stems: ['sperm'] },
  {
    id: 'murder',
    forms: {
      en: ['murder', 'murders', 'murderer', 'murderers'],
      de: ['mord', 'morde', 'morder', 'mordbeihilfe'],
      fr: ['meurtre', 'meurtres', 'meurtrier', 'meurtriere'],
      it: ['omicidio', 'omicidi', 'omicida', 'assassinio'],
    },
  },
  {
    id: 'rape',
    forms: {
      en: ['rape', 'raped', 'rapist', 'rapists'],
      de: ['vergewaltigung', 'vergewaltiger'],
      fr: ['viol', 'viols', 'violeur', 'violeurs'],
      it: ['stupro', 'stupri', 'stupratore'],
    },
  },
  {
    id: 'ass',
    forms: {
      de: ['arsch', 'arschloch'],
      it: ['culo', 'stronzo', 'stronza', 'stronzi'],
      fr: ['connard', 'connasse', 'encule'],
      en: ['asshole', 'assholes'],
    },
  },
  {
    id: 'whore',
    forms: {
      en: ['whore', 'whores', 'slut', 'sluts', 'bitch', 'bitches'],
      de: ['hure', 'huren', 'nutte', 'nutten', 'schlampe'],
      fr: ['putain', 'salope', 'salopes'],
      it: ['puttana', 'puttane', 'troia'],
    },
  },
  {
    id: 'shit',
    forms: {
      en: ['shit', 'fuck', 'fucking', 'fucker', 'cunt'],
      de: ['scheisse', 'scheiss', 'ficken'],
      fr: ['merde', 'merdes', 'foutre'],
      it: ['merda', 'cazzo', 'vaffanculo'],
    },
  },
  {
    id: 'slur',
    forms: {
      en: ['nigger', 'niggers'],
      de: ['neger', 'zigeuner'],
      fr: ['negre', 'bougnoul', 'bougnoule'],
    },
  },
  {
    id: 'nazi',
    forms: {
      en: ['nazi', 'nazis'],
      de: ['nazi', 'nazis'],
      fr: ['nazi', 'nazis'],
      it: ['nazi', 'nazista', 'nazisti'],
    },
  },
  {
    id: 'porn',
    forms: {
      en: ['porn', 'porno', 'pornography'],
      de: ['porno', 'pornos', 'pornografie'],
      fr: ['porno', 'pornos', 'pornographie'],
      it: ['porno', 'pornografia'],
    },
  },
  {
    // "Analytics" truncated to a bare `anal` inside a slug is a real artifact
    // (customer-anal-officer-...); the whole word `anal` never belongs in a
    // job title or URL. `analytics`/`analyst`/`analisi` are different tokens.
    id: 'anal',
    forms: { en: ['anal'], de: ['anal'], fr: ['anal'], it: ['anal'] },
  },
];

const LOCALES = ['it', 'en', 'de', 'fr'];
const MIN_STEM_LENGTH = 5;

/**
 * NFC, strip accents, fold case, `ß` -> `ss`; split on anything that is not a
 * letter or digit, so `-` (slugs), `/`, `.` and spaces all separate tokens.
 *
 * @param {unknown} text
 * @returns {string[]}
 */
export function offensiveTermTokens(text) {
  const folded = String(text ?? '')
    .normalize('NFC')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss');
  return folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

const FORMS_BY_LOCALE = (() => {
  const out = {};
  for (const locale of LOCALES) out[locale] = new Map();
  for (const concept of OFFENSIVE_CONCEPTS) {
    for (const [locale, forms] of Object.entries(concept.forms || {})) {
      if (!out[locale]) continue;
      for (const form of forms) out[locale].set(form, concept.id);
    }
  }
  return out;
})();

const STEMS = OFFENSIVE_CONCEPTS.flatMap((concept) => (concept.stems || [])
  .filter((stem) => stem.length >= MIN_STEM_LENGTH)
  .map((stem) => ({ stem, id: concept.id })));

function conceptsInTokens(tokens, locales) {
  const found = new Set();
  for (const token of tokens) {
    for (const locale of locales) {
      const id = FORMS_BY_LOCALE[locale]?.get(token);
      if (id) found.add(id);
    }
    for (const { stem, id } of STEMS) {
      if (token.startsWith(stem)) found.add(id);
    }
  }
  return found;
}

// Slugs and most titles are plain ASCII, where the folding above only lowercases:
// one regular expression then tells that no term can be there, without building
// the tokens. The expired sweep of one build asks this many millions of times.
// Anything else, and every hit, goes through the tokens.
const ASCII_ONLY = /^[\x00-\x7f]*$/;
const asciiTermPatterns = new Map();

function asciiTermPattern(locales) {
  const key = locales.join(',');
  let pattern = asciiTermPatterns.get(key);
  if (!pattern) {
    const forms = locales.flatMap((locale) => [...FORMS_BY_LOCALE[locale].keys()]);
    pattern = new RegExp(`(?:^|[^a-z0-9])(?:(?:${forms.join('|')})(?![a-z0-9])|${STEMS.map(({ stem }) => stem).join('|')})`, 'i');
    asciiTermPatterns.set(key, pattern);
  }
  return pattern;
}

function plainTextWithoutTerms(text, locales) {
  const value = String(text ?? '');
  return ASCII_ONLY.test(value) && !asciiTermPattern(locales).test(value);
}

function localesFor(locale) {
  const key = String(locale || '').trim().toLowerCase().slice(0, 2);
  return LOCALES.includes(key) ? [key] : LOCALES;
}

/**
 * Concept ids of the offensive terms in `text`, judged for `locale` (an
 * unknown locale is checked against every language).
 *
 * @param {unknown} text
 * @param {string} [locale]
 * @returns {string[]}
 */
export function findOffensiveTerms(text, locale) {
  const locales = localesFor(locale);
  if (plainTextWithoutTerms(text, locales)) return [];
  return [...conceptsInTokens(offensiveTermTokens(text), locales)];
}

/**
 * @param {unknown} text a title, or a slug (hyphens separate tokens)
 * @param {string} [locale] it | en | de | fr
 * @returns {boolean}
 */
export function hasOffensiveTerm(text, locale) {
  return findOffensiveTerms(text, locale).length > 0;
}

/**
 * Concept ids that `text` (a translation or a slug derived from one) carries
 * while the employer's `sourceText` does not. Empty when the source itself
 * names the concept in any language: the translation is then faithful.
 *
 * @param {unknown} text
 * @param {string} locale locale of `text`
 * @param {unknown} [sourceText] the employer's title (source language)
 * @returns {string[]}
 */
export function introducedOffensiveTerms(text, locale, sourceText = '') {
  const locales = localesFor(locale);
  if (plainTextWithoutTerms(text, locales)) return [];
  const found = conceptsInTokens(offensiveTermTokens(text), locales);
  if (found.size === 0) return [];
  const inSource = conceptsInTokens(offensiveTermTokens(sourceText), LOCALES);
  return [...found].filter((id) => !inSource.has(id));
}

/**
 * @param {unknown} text
 * @param {string} locale
 * @param {unknown} [sourceText]
 * @returns {boolean}
 */
export function introducesOffensiveTerm(text, locale, sourceText = '') {
  return introducedOffensiveTerms(text, locale, sourceText).length > 0;
}

/** Employer title used as evidence by publication boundaries. */
export function jobOffensiveSourceTitle(job) {
  return [job?.originalTitle, job?.title, job?.titleByLocale?.[job?.sourceLang]]
    .filter(Boolean).join(' ');
}

/** Historic offensive spellings are private redirect inputs, never public listing history. */
export function publicJobSlugHistory(job) {
  const source = jobOffensiveSourceTitle(job);
  const previousSlugs = (Array.isArray(job.previousSlugs) ? job.previousSlugs : undefined)?.filter((slug) => !introducesOffensiveTerm(slug, '', source));
  const previousSlugsByLocale = job.previousSlugsByLocale && Object.fromEntries(
    Object.entries(job.previousSlugsByLocale).map(([locale, slugs]) => [
      locale, Array.isArray(slugs) ? slugs.filter((slug) => !introducesOffensiveTerm(slug, locale, source)) : slugs,
    ]),
  );
  return { previousSlugs, previousSlugsByLocale };
}

/** Use recorded source text when a rendered title introduces a term. */
export function safeJobDisplayTitle(title, locale, job, fallback) {
  const recordedTitle = job?.originalTitle || job?.title;
  return (introducesOffensiveTerm(title, locale, jobOffensiveSourceTitle(job))
    ? recordedTitle
    : title) || fallback;
}
