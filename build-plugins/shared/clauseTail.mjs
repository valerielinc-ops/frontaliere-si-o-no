/**
 * Clause-tail peeling — runtime logic in plain .mjs so BOTH the TypeScript
 * render layer (via `titleSuffix.ts`, which re-exports these with types) AND
 * raw-node scripts (`scripts/create-article.mjs`, `services/newsletter-template.mjs`)
 * share ONE source of truth. A .ts module cannot be imported by a node script,
 * so the data lives here and the .ts is a typed thin re-export — same pattern as
 * `brandCanonicalMap.mjs` / `brandCanonicalMap.ts`.
 *
 * WHY this exists (issues #4356/#4357/#4358 — CTR under target on the
 * `/articoli-frontaliere/`, `/guida-frontaliere/` and `/tasse-e-pensione/`
 * template families): every truncation site in the codebase had grown its own
 * "strip the trailing junk" rule, and they had all drifted:
 *
 *   - `titleSuffix.ts::truncateHeadline`      stripped separators, no stopwords
 *   - `titleSuffix.ts::truncateTitleAtClauseBoundary` stripped both (the correct one)
 *   - `jobsSeoPagesPlugin.ts::truncMetaDesc`  had its OWN inline preposition list,
 *                                             missing tra/fra/sul/che/come/und/zu/et/qui/…
 *   - `create-article.mjs::truncateAtWordBoundary` stripped punctuation only
 *   - `newsletter-template.mjs::truncateAtWordBoundary` stripped punctuation only
 *
 * The measurable consequence: 2 936 shipped article descriptions end on a
 * dangling function word (1 844 on the literal "Dati aggiornati <year> per"),
 * and the article render path cut meta descriptions mid-WORD at 152 code units
 * ("…impatto su perme…"). A snippet that stops on a preposition reads as a
 * broken record in the SERP and makes Google likelier to discard the supplied
 * description and synthesise its own, losing control of the message.
 *
 * AGENTS.md Non-Negotiable #6: a literal duplicated in ≥2 files drifts by
 * construction — keep the list here and import it. Never copy it again.
 */

/**
 * Function words that must never dangle at the end of a truncated title or
 * snippet — conjunctions, prepositions, articles and interrogatives across the
 * 4 site locales (it/en/de/fr).
 */
export const TRAILING_STOPWORDS = new Set([
  // it
  'e', 'ed', 'o', 'od', 'a', 'ad', 'i', 'il', 'lo', 'la', 'le', 'gli', 'un', 'una',
  'uno', 'di', 'del', 'dello', 'della', 'dei', 'degli', 'delle', 'da', 'dal',
  'dalla', 'dallo', 'dai', 'dagli', 'dalle', 'in', 'nel', 'nella', 'nei', 'nelle',
  'nello', 'negli', 'con', 'coi', 'per', 'tra', 'fra',
  'su', 'sul', 'sulla', 'sullo', 'sui', 'sugli', 'sulle', 'al', 'allo', 'alla', 'ai', 'agli', 'alle', 'che',
  'come', 'quanto', 'quando', 'dove', 'cosa', 'se', 'non', 'senza', 'verso',
  // en
  'and', 'or', 'the', 'an', 'of', 'to', 'on', 'at', 'for', 'with', 'by',
  'from', 'between', 'how', 'what', 'which', 'when', 'where', 'why', 'is', 'are',
  'your', 'without',
  // de
  'und', 'oder', 'der', 'die', 'das', 'ein', 'eine', 'einem', 'einen',
  'einer', 'eines', 'von', 'vom', 'zu', 'zum', 'zur', 'im', 'mit', 'für',
  'auf', 'aus', 'bei', 'beim', 'nach', 'wie', 'was', 'wann', 'wo', 'als',
  'den', 'dem', 'des', 'ohne', 'über', 'aber',
  // fr
  'et', 'ou', 'le', 'les', 'une', 'des', 'de', 'du', 'en', 'dans', 'pour',
  'avec', 'par', 'sur', 'sous', 'comme', 'comment', 'que', 'qui', 'quand',
  'où', 'au', 'aux', 'à', 'sans', 'chez', 'avant', 'mais',
]);

// `col` is the Italian contraction of "con il", but also an ordinary English
// noun (a mountain pass). The shared helper has no locale argument, so keeping
// it in this union would silently remove valid English snippets ending in
// `... mountain col`; leave the ambiguous token intact rather than corrupting
// one locale to improve another.

/**
 * Trailing clause separators/delimiters that must never end a SERP title or
 * snippet. Union of the two sets that used to be maintained separately in
 * `truncateHeadline` (`[\s—–\-·|,;:&(]`) and `truncateTitleAtClauseBoundary`
 * (`[\s:,;.!?—–·-]`).
 */
export const CLAUSE_SEPARATOR_TAIL_RE = /[\s:,;.!?…—–·\-|&(]+$/u;

/**
 * Peel a truncated string back to the last COMPLETE clause: strip trailing
 * clause separators, then any dangling {@link TRAILING_STOPWORDS} function
 * word, repeating until the string ends on a content word.
 *
 *   "Stipendio netto frontaliere 2026: come"  → "Stipendio netto frontaliere 2026"
 *   "…requisiti e costi con B, C e"           → "…requisiti e costi con B, C"
 *   "…alcol e sigarette. Dati aggiornati 2026 per" → "…Dati aggiornati 2026"
 *
 * @param {string} s
 * @returns {string}
 */
export function peelDanglingClauseTail(s) {
  let out = String(s || '').trimEnd();
  for (;;) {
    const sepStripped = out.replace(CLAUSE_SEPARATOR_TAIL_RE, '');
    if (sepStripped !== out) {
      out = sepStripped;
      continue;
    }
    const lastWord = /(\S+)$/.exec(out)?.[1]?.toLowerCase() ?? '';
    if (lastWord && TRAILING_STOPWORDS.has(lastWord)) {
      out = out.slice(0, out.length - lastWord.length).trimEnd();
      continue;
    }
    return out;
  }
}

/**
 * Truncate to `maxLen` ending on a COMPLETE clause, never mid-word and never
 * on a function word. No ellipsis is appended — callers that want a truncation
 * marker add their own.
 *
 * Returns `''` in the one case where "never mid-word" and "never over
 * `maxLen`" cannot both hold on a non-empty string: the very first token
 * alone is already longer than `maxLen` and there is nothing else in the
 * budget (space or otherwise) to cut on (#5452). Callers must tolerate an
 * empty result the same way they already tolerate an empty/unset field.
 *
 * A caller that CANNOT tolerate it — anything interpolating the result into a
 * `<title>` — must call {@link truncateToClauseNonEmpty} instead. Reaching for
 * this function at such a site is how PR #5515's review found
 * `" | Frontaliere Ticino"` shipping as an entire title tag.
 *
 * @param {string} text
 * @param {number} maxLen
 * @returns {string}
 */
export function truncateToClause(text, maxLen) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  // Always cut on a real word boundary — never mid-word — by looking one
  // char past `maxLen` so a space landing exactly at maxLen still counts.
  const cut = s.slice(0, maxLen + 1);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > 0) {
    return peelDanglingClauseTail(cut.slice(0, lastSpace).trim());
  }
  // No space within the budget — the first token alone is at least
  // `maxLen + 1` chars, so there is NO clause boundary reachable within the
  // budget at all (#5452). Two constraints this function must never trade
  // off against each other:
  //   - never overshoot `maxLen` (the defect #5474 closed: slicing the
  //     `maxLen + 1` lookahead and returning it whole);
  //   - never end mid-word (the defect THIS fix closes: #5474 swapped the
  //     overshooting slice for `s.slice(0, maxLen)`, which is still a plain
  //     character cut — one char earlier, still inside the token, e.g.
  //     "…vorlage" -> "…vorlag").
  // A single token longer than the budget has no non-empty prefix that
  // satisfies both at once: any prefix that fits stops inside the token BY
  // CONSTRUCTION, because nothing else (space, punctuation) exists in the
  // budget to cut on instead. Returning '' is the only value that is
  // simultaneously <= maxLen and never mid-word — the same contract
  // `truncateClauseAware`'s `requireWordBoundary: true` already uses in
  // titleSuffix.ts for the identical dilemma (see
  // tests/seo-serp-clause-truncation.test.ts, "refuses the same slice when
  // the caller cannot signal truncation"). This module appends no ellipsis
  // (see the header), so there is no way to mark a mid-word cut as
  // intentional the way `truncateHeadline`'s trailing "…" does — which is
  // exactly why that function is allowed to keep the raw slice and this one
  // is not.
  // Measured (issue #5452): 0 of 27 764 stored SEO fields hit this branch
  // today, so no shipped title/description changes; callers that DO hit it
  // in the future get an empty string back rather than a broken snippet —
  // same as an unset field, which callers already have to tolerate.
  return '';
}

/**
 * {@link truncateToClause} for the callers that MUST return something.
 *
 * `truncateToClause` resolves the "never mid-word, never over budget" dilemma
 * by REFUSING: it returns `''` and hands the choice back to the caller — the
 * same contract as `truncateClauseAware`'s `requireWordBoundary: true`. That is
 * right for a field that may simply be unset, and WRONG for a `<title>`.
 *
 * Every `<title>` generator here interpolates the result into a brand suffix,
 * so `''` does not mean "no title", it means the page ships
 * `" | Frontaliere Ticino"` as its entire title plus an empty `ogTitle` and an
 * empty JSON-LD `headline` — strictly worse than the ugly cut the refusal was
 * meant to prevent. Measured while closing PR #5515's review: 62 of the 3 166
 * published article ids are longer than 57 chars, 450 are longer than 42, and
 * NONE of the 3 166 contains a space, so on the slug-fallback path the refusal
 * is not a rare edge case at all.
 *
 * So for those callers the ladder gets one more rung, in order:
 *   1. the clean clause cut, whenever one is reachable;
 *   2. the word-boundary cut, when a clause survives nothing (a budget holding
 *      only function words peels to `''` — "per il di" is poor, but a blank
 *      title tag is worse);
 *   3. the hard cut, only when the first token alone overflows the budget. It
 *      stops mid-word unavoidably — such a token has NO prefix that does not —
 *      but it stays within `maxLen` and it is not empty.
 *
 * Callers that append `…` (`truncateHeadline`, `jobOgImagesPlugin`,
 * `publisherBlastEmail`, `social-post-utils`) need neither this nor the
 * refusal: the ellipsis already marks the cut as intentional.
 *
 * AGENTS.md Non-Negotiable #6 — three `<title>` plugins had each inlined this
 * ladder by hand (`relatedSearchClustersPlugin`, `orphanQueryLandingPlugin`,
 * `borderWaitPagesPlugin`) and all three had already drifted from the shared
 * one: they sliced at `maxLen` instead of `maxLen + 1`, losing a whole word
 * whenever a space sat exactly at the budget ("Guida pratica frontalieri
 * Ticino" @13 → "Guida", not "Guida pratica"). Never inline it again.
 *
 * @param {string} text
 * @param {number} maxLen
 * @returns {string} Never longer than `maxLen`; empty only if `text` is.
 */
export function truncateToClauseNonEmpty(text, maxLen) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const clause = truncateToClause(s, maxLen);
  if (clause) return clause;
  const cut = s.slice(0, maxLen + 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : s.slice(0, maxLen)).trim();
}

/**
 * Ripara una stringa SEO GIA' MEMORIZZATA che si e' fermata a meta' clausola.
 *
 * Vive qui, e non piu' solo in `titleSuffix.ts`, per la ragione che l'header di
 * questo file dichiara: la logica runtime sta in un `.mjs` cosi' che il layer
 * TypeScript E gli script node puri condividano UNA sorgente. Fino a oggi
 * `repairSerpSnippet` esisteva solo nel `.ts`, quindi `scripts/build-api.mjs` —
 * che e' `.mjs` e non ha nessun precedente di import da un `.ts` — non poteva
 * raggiungerla, ed e' esattamente il motivo per cui i dieci feed RSS
 * spedivano il testo non riparato (issue valerielinc-ops#5453).
 *
 * No-op su un testo che gia' legge come completo. Non inventa parole: ripara
 * solo TOGLIENDO la coda penzolante.
 *
 * @param {string} text
 * @param {string} [terminal] Punteggiatura aggiunta dopo una riparazione
 *   riuscita (default `'.'`). Passare `''` per i titoli, che nella SERP non
 *   prendono il punto finale.
 * @returns {string}
 */
export function repairSerpSnippet(text, terminal = '.') {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return normalized;
  // Legge gia' come frase completa -> niente da riparare.
  if (/[.!?\u2026\u00bb"')\]]$/u.test(normalized)) return normalized;
  const peeled = peelDanglingClauseTail(normalized);
  // Niente di penzolante: un titolo come "Permesso G Svizzera 2026" finisce
  // legittimamente senza punteggiatura, su una parola di contenuto.
  if (peeled === normalized) return normalized;
  // Rifiuta la riparazione se sventrerebbe la stringa (coda di parole
  // funzionali impilate): spedire l'originale e' meglio che spedire un moncone.
  if (!peeled || peeled.length < normalized.length / 2) return normalized;
  return terminal && !/[.!?\u2026]$/u.test(peeled) ? peeled + terminal : peeled;
}

/**
 * Codes an employer writes in a job title: «- ref. 1159», «(Ref. : 2026-245)»,
 * «[Ref:2554]», «- ID: 16147», «REF 271176 Q», «REF303629G».
 */
const LABELLED_CODE_RE = /[\s,;–—-]*[([]?\b(?:(?:rif|ref|r\u00e9f|referenz|reference|r\u00e9f\u00e9rence|riferimento)(?:[.-]?\s?n(?:r|o|\u00b0)?)?(?:[.:\s]+|(?=\d{3}))|(?:job[- ]?)?id\s?:\s*)[a-z]{0,4}\d[\w./-]*(?: [A-Z]\b)?(?:\s?\(\d\))?[)\]]?/gi;

/** One bare code: «1140», «724-27», «GC2371», «EP-DT-DC-2026-268-GRAE». Not a year, a date, «80-100» or «F/A-18». */
const BARE_CODE_RE = /^(?!20[2-4]\d$)(?:\d{4,}|\d{3}-\d{2}|[A-Z]{1,4}-?\d{4,}|[A-Z]{2,}(?:-[A-Z\d]+)*-\d{3,}(?:-[A-Z\d]+)*)$/;
const BRACKET_RE = /\s*[([]([^()[\]]+)[)\]]/g;

/** «…, specifiche 101138», «… - Requisiti 101139», «… * 1105» at the end. Four digits may be a name: «Hotel Bernina 1865». */
const TRAILING_NUMBER_RE = /(?:(?:\s*[,–—-]\s+(?:\p{L}+\.?\s+){1,3}|\s+(?:(?:duty\s+)?(?:specifi\p{L}+|pflichtenheft)\s+)?)\d{5,}|\s*\*\s*\d{3,})$/iu;

/**
 * A job title without its reference codes, which say nothing to who searches.
 * Years, dates, workloads, contract lengths and grades stay. Shared by the title
 * composer (titleSuffix.ts) and by scripts/audit-title-no-disambig-hash.mjs.
 *
 * @param {string} title
 * @returns {string}
 */
export function stripReferenceCodes(title) {
  return String(title || '')
    .replace(LABELLED_CODE_RE, '')
    .replace(BRACKET_RE, (whole, content) => (
      content.split(/[\s,;/]+/).filter(Boolean).every((item) => BARE_CODE_RE.test(item)) ? '' : whole))
    .replace(/(20[2-4]\d)_[A-Z]{2,}\b/g, '$1')
    .replace(TRAILING_NUMBER_RE, '')
    .trim();
}
