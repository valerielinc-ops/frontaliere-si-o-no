/**
 * Shared rule for building <title> + " | Frontaliere Ticino" brand suffix.
 *
 * Universal policy across blog, jobs, soft-landings, static pages, expired
 * pages, and the SPA shell:
 *
 *   1. The final <title> targets {@link TITLE_TARGET_CHARS} (60 — Google's
 *      SERP-display budget on most queries) with a 10 % tolerance, hard-cap
 *      at {@link TITLE_MAX_CHARS} (66). Past this, Google rewrites or
 *      truncates the title at SERP-render time.
 *
 *   2. The brand suffix " | Frontaliere Ticino" is appended only when the
 *      total stays within the cap. When the headline alone already fills
 *      (or exceeds) the cap, the brand is DROPPED to preserve the keyword
 *      content of the headline. The brand is a "nice-to-have", not a
 *      ranking signal.
 *
 *   3. When the headline itself exceeds the cap, it is RETURNED VERBATIM
 *      (no `…` truncation). Word-aware truncation with `…` mid-headline
 *      reads as broken in the SERP and collapses CTR (`/calcola-stipendio/`
 *      4.8 % → 0.99 % over the 87a807975 → 2026-04-30 window when the cap
 *      was 70 and `…` fired on 49-68 char headlines). Callers that
 *      genuinely need a hard truncation (e.g. job-detail with a tail city
 *      to preserve) must call {@link truncateHeadline} explicitly.
 */

import { dedupeAdjacentTitleWords, stripReferenceCodes } from '../../scripts/lib/job-title-identity.mjs';
import { truncateCodeUnits } from './safeTruncate';
import {
  TRAILING_STOPWORDS,
  CLAUSE_SEPARATOR_TAIL_RE,
  peelDanglingClauseTail as peelDanglingClauseTailImpl,
  truncateToClauseNonEmpty as truncateToClauseNonEmptyImpl,
} from './clauseTail.mjs';

export const TITLE_BRAND_SUFFIX = ' | Frontaliere Ticino';
/**
 * Target SERP-display length. 60 char ≈ ~600 px on desktop SERP, the budget
 * past which Google starts rewriting / truncating titles. Soft target —
 * generators should aim here but the hard cap is {@link TITLE_MAX_CHARS}.
 */
export const TITLE_TARGET_CHARS = 60;
/**
 * Hard cap on the final <title> length: 60 (target) + 10 % tolerance = 66.
 * The tolerance exists so generators don't have to amputate the last word
 * of a headline that lands at 61-66 char — the 10 % slack absorbs natural
 * sentence variance without mid-word cuts.
 *
 * The deploy-blocking `audit:title-length` ratchet uses this same cap. Past
 * this threshold the audit fails (subject to baseline ratchet during
 * migration). Headlines that exceed 66 char on their own (no brand to drop)
 * are flagged but emitted verbatim — fix at source by editing the headline,
 * never with mid-headline `…` truncation.
 */
export const TITLE_MAX_CHARS = 66;

/**
 * Stable short token for metadata-only title disambiguation. Route and
 * registry identifiers are not page copy, so the token can be appended to a
 * capped `<title>` without changing the historical H1/body/schema content.
 */
export function stableTitleToken(value: string): string {
  let hash = 0x811c9dc5;
  for (const char of String(value || '')) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // Keep the full 32-bit value: a six-digit token would make collisions
  // needlessly likely across the large static-page tree.
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Peel a truncated string back to the last COMPLETE clause: strip trailing
 * clause separators, then any dangling {@link TRAILING_STOPWORDS} function
 * word, repeating until the string ends on a content word.
 *
 *   "Stipendio netto frontaliere 2026: come"  → "Stipendio netto frontaliere 2026"
 *   "…requisiti e costi con B, C e"           → "…requisiti e costi con B, C"
 *   "…franchigie su alcol. Dati aggiornati 2026 per" → "…Dati aggiornati 2026"
 *
 * WHY this is a CTR lever and not cosmetics: a snippet that stops on a
 * preposition reads as a broken/incomplete record in the SERP, and Google is
 * markedly more likely to discard the supplied description and synthesise its
 * own — which loses control of the message the description was written to
 * deliver. Measured incidence at the time of extraction: 2 936 blog-article
 * descriptions in `packages/articles/content/seo/**` end on a dangling
 * function word (1 844 of them on the literal tail "Dati aggiornati 2026 per"),
 * plus 11 `services/seo/seo-pages.ts` entries that only acquire the dangling
 * tail downstream, when {@link clampMetaDescription} cuts them to the 150-char
 * budget.
 *
 * Single source of truth for the peel: {@link truncateHeadline} (→
 * {@link clampMetaDescription}, every template family),
 * {@link truncateTitleAtClauseBoundary} (SERP A/B titles) and
 * {@link repairSerpSnippet} (already-stored text) all call it. Never inline
 * the loop again.
 */
export const peelDanglingClauseTail: (s: string) => string = peelDanglingClauseTailImpl;

/**
 * Truncate to `maxLen` on a complete clause, guaranteeing a NON-EMPTY result.
 *
 * The `<title>`-safe half of the clause-truncation pair. `truncateToClause`
 * (clauseTail.mjs) refuses — returns `''` — when the first token alone
 * overflows the budget, because no prefix of it is both within `maxLen` and on
 * a word boundary. That refusal is correct for a droppable field and wrong for
 * a title: the result is interpolated into {@link TITLE_BRAND_SUFFIX}, so `''`
 * ships `" | Frontaliere Ticino"` as the whole title tag.
 *
 * Exposed here as well as from clauseTail.mjs so the TypeScript render layer
 * gets the type, exactly like {@link peelDanglingClauseTail} above. See the
 * implementation's doc comment for the full three-rung ladder and the measured
 * incidence.
 */
export const truncateToClauseNonEmpty: (text: string, maxLen: number) => string =
  truncateToClauseNonEmptyImpl;

/**
 * Repair a SERP string that was ALREADY truncated mid-clause upstream, before
 * it reached this render layer.
 *
 * {@link truncateHeadline} keeps *new* cuts clean, but it only fires when the
 * text exceeds the budget — a value that a generator already amputated to
 * 155 chars arrives *under* budget and passes through untouched. That is the
 * state of the shipped article corpus: `scripts/create-article.mjs` cut
 * descriptions to a fixed budget without peeling the tail, so the stored
 * strings themselves end on "… Dati aggiornati 2026 per". Re-generating 14 k
 * corpus files to fix that would be a huge diff against a mirrored tree; a
 * render-layer repair heals every page at the next build with none.
 *
 * No-ops (returns the input, whitespace-normalised) when the text already ends
 * on terminal punctuation or an ellipsis — i.e. when it reads as complete.
 * Only a string that ends mid-clause is touched, and then only by REMOVING the
 * dangling tail: this never invents words and never rewrites author copy.
 *
 * @param text      The stored title or description.
 * @param terminal  Punctuation appended after a successful repair (default
 *                  `'.'`, matching description prose). Pass `''` for titles,
 *                  which do not take a terminal stop in the SERP.
 */
export { repairSerpSnippet } from './clauseTail.mjs';

/**
 * Does `candidate` (a prefix of `source`) stop at a real word boundary?
 *
 * The rule lives here, not at a call site, because "ends cleanly" is TWO independent
 * properties and checking only one is the bug this file keeps re-learning: a cut can end on
 * a dangling function word, OR it can end mid-word. {@link peelDanglingClauseTail} answers
 * the first and is a NO-OP on the second — a partial word is neither a separator nor a
 * stopword, so it passes untouched.
 *
 * Boundary = the next code point is not a letter or digit. Punctuation counts as a boundary,
 * so testing for whitespace alone would reject valid cuts.
 *
 * Reads a CODE POINT, not `charAt`: on an astral character (emoji, some CJK) `charAt`
 * returns a lone surrogate, which matches neither `\p{L}` nor `\p{N}`, so a cut landing
 * inside one would be misreported as a clean boundary. A candidate that ends between the
 * two halves of a surrogate pair is likewise not a boundary.
 */
export function endsOnWordBoundary(source: string, candidate: string): boolean {
  if (!source.startsWith(candidate)) return false;
  if (candidate.length >= source.length) return true;
  const cp = source.codePointAt(candidate.length);
  if (cp === undefined) return true;
  // Low surrogate at the cut index -> the candidate split a surrogate pair.
  if (cp >= 0xdc00 && cp <= 0xdfff) return false;
  return !/[\p{L}\p{N}]/u.test(String.fromCodePoint(cp));
}

/**
 * Clause-aware truncation to `max` code units, WITHOUT an ellipsis.
 *
 * The degradation ladder shared by {@link truncateHeadline} (which appends `…`) and by
 * SERP-title callers, which must not (see the module header's no-ellipsis contract).
 * Extracted so the two cannot drift: the ladder is the interesting part, the ellipsis is
 * a suffix.
 *
 * Unlike {@link truncateTitleAtClauseBoundary} this NEVER over-amputates — it falls back
 * through word boundary and then separator-only strip — so it is the right fallback for a
 * caller that has to produce something usable inside a fixed budget.
 *
 * @param requireWordBoundary  When true, a result that stops mid-word is refused and `''`
 *   is returned instead, leaving the caller to apply its own fallback. Default false, which
 *   is what {@link truncateHeadline} needs: it appends `…`, and an ellipsis is exactly the
 *   signal that the text was cut — "Amministraz…" is legible, while for a `<title>` (no
 *   ellipsis allowed) the same string reads as a typo. Same ladder, different contract.
 */
export function truncateClauseAware(
  s: string,
  max: number,
  halfwayBudget: number = max,
  requireWordBoundary: boolean = false,
): string {
  const sliced = truncateCodeUnits(s, max);
  const lastSpace = sliced.lastIndexOf(' ');
  // `halfwayBudget` defaults to `max` and exists only for truncateHeadline, which slices at
  // `max - 1` to reserve room for its ellipsis but measures the halfway mark against the
  // FULL budget. Folding the two into one number would shift the threshold by one character
  // for every headline — a silent behaviour change dressed up as a refactor.
  const half = Math.floor(halfwayBudget / 2);
  // Only use the word boundary if it sits past the halfway mark — otherwise
  // we'd amputate too much content and the truncation looks worse than a hard cut.
  const cut = lastSpace > half
    ? sliced.slice(0, lastSpace)
    : sliced;
  // Never leave a dangling delimiter or function word: a cut that lands right after a
  // separator produces "Role —" in the SERP (live offender: "…Produzione PPS — · rif.
  // zell"), and one that lands after a preposition produces "…con B, C e" — both read as
  // broken markup and tank CTR.
  const peeled = peelDanglingClauseTail(cut);
  // Guard against over-amputation: a tail of consecutive function words could
  // peel away most of the snippet. Below half the budget the separator-only
  // strip is the better trade (same rationale as the halfway-mark check above).
  const result = peeled.length >= half
    ? peeled
    : cut.replace(CLAUSE_SEPARATOR_TAIL_RE, '').trimEnd();
  // The low-budget branch above returns a RAW slice when no space sits before half the
  // budget, and that slice can stop mid-word. Callers that cannot signal truncation with an
  // ellipsis must be able to refuse it rather than re-deriving the check themselves.
  if (requireWordBoundary && !endsOnWordBoundary(s, result)) return '';
  return result;
}

/**
 * Word-aware truncation: cut on the last whitespace boundary inside `max`,
 * append "…". Falls back to a hard cut when no usable boundary exists
 * (single very long token, no spaces in the first half of the budget).
 *
 * The cut is then peeled back to a whole clause by
 * {@link peelDanglingClauseTail} so the snippet never ends on a preposition
 * or article ("…requisiti e costi con B, C e…" — live offender on
 * `/guida-frontaliere/permessi-di-lavoro/`). See that helper for why a
 * dangling function word is a CTR defect and not a cosmetic one.
 *
 * The ladder itself lives in {@link truncateClauseAware}; this is that plus the ellipsis.
 */
export function truncateHeadline(headline: string, max: number): string {
  const safe = String(headline || '');
  if (safe.length <= max) return safe;
  // Reserve 1 char for the trailing ellipsis. Surrogate-safe (via truncateCodeUnits inside
  // truncateClauseAware) so the hard-cut fallback can never leave a lone surrogate (split
  // emoji) in a meta tag.
  return truncateClauseAware(safe, max - 1, max) + '…';
}

/**
 * Truncate a headline against the length of the string that will actually be
 * emitted, rather than its raw source length. This matters for HTML titles:
 * `&`, `<`, `>` and `"` expand when escaped, so a raw 66-character headline
 * can still produce a crawler-visible `<title>` longer than the 66-character
 * budget.
 *
 * `measure` may include a stable suffix/token in its calculation. The caller
 * therefore keeps the suffix intact while this helper backs off only the
 * headline. The search is deliberately bounded by the title budget and uses
 * the canonical word-aware truncator at every step.
 */
export function truncateHeadlineToMeasuredBudget(
  headline: string,
  max: number,
  measure: (value: string) => number,
): string {
  const safe = String(headline || '');
  if (measure(safe) <= max) return safe;
  for (let rawBudget = Math.min(safe.length, max); rawBudget >= 1; rawBudget -= 1) {
    const candidate = truncateHeadline(safe, rawBudget);
    if (measure(candidate) <= max) return candidate;
  }
  return '…';
}

/**
 * Length a peeled title should reach to be preferred.
 *
 * Part of {@link truncateTitleAtClauseBoundary}'s CONTRACT, not a caller's local
 * preference — which is why it lives here rather than being restated at each call
 * site. It used to be an unexported literal `10` inside the SERP-experiment caller,
 * while the other caller checked only for emptiness and its comment claimed to
 * honour "the same fallback contract". A threshold every caller must respect but
 * that no caller can import is a rule that drifts by construction (AGENTS.md #6).
 *
 * Below this a peel is technically non-empty but carries little information: the budget
 * fitted only stopwords/separators and peeling them off left a fragment.
 *
 * A PREFERENCE, NOT AN ABSOLUTE FLOOR. For a title made almost entirely of function
 * words there is no prefix that is both this long and ends on a content word, and in
 * that conflict the clean ending wins — see {@link peelDanglingClauseTail} for why a
 * dangling function word makes Google discard the title outright, which costs more than
 * a terse one. A caller must never let this threshold force a broken ending.
 */
export const MIN_PEELED_TITLE_CHARS = 10;

/**
 * Truncate a title segment to `maxLen` code units ending on a whole clause:
 * backs off to a word boundary, strips any dangling ` | <partial>` pipe
 * segment, then peels trailing clause separators (`:,;.!?—–·-`) and dangling
 * stopwords (see {@link TRAILING_STOPWORDS}) that a mid-clause cut leaves
 * behind — "Stipendio netto frontaliere 2026: come" → "Stipendio netto
 * frontaliere 2026" (issue #3510).
 *
 * Never appends an ellipsis (SERP-title contract, see module header). May
 * return a SHORT OR EMPTY string when the budget only fits stopwords — callers
 * must reject any result under {@link MIN_PEELED_TITLE_CHARS}, not merely an
 * empty one, and fall back to the untruncated title (or, where a caller must
 * converge inside a budget, to a hard cut).
 */
export function truncateTitleAtClauseBoundary(s: string, maxLen: number): string {
  let truncated = truncateCodeUnits(s, maxLen);
  // Cut landed mid-word → drop the partial word.
  if (truncated.length < s.length && /\S/.test(s.charAt(truncated.length))) {
    truncated = truncated.replace(/\S+$/, '');
  }
  truncated = truncated.trimEnd();
  // Strip any trailing incomplete ` | <partial>` segment (e.g. "| A" or "| Ag")
  // that would read as a malformed extra pipe part next to a suffix.
  truncated = truncated.replace(/\s*\|\s*[^|]*$/, '').trimEnd();
  // Peel trailing clause separators and dangling stopwords until the title
  // ends on a content word: "…2026: come" → "…2026:" → "…2026".
  // Shared with truncateHeadline/repairSerpSnippet — see peelDanglingClauseTail.
  return peelDanglingClauseTail(truncated);
}

/**
 * SERP meta-description budget. The audit flags descriptions near Google's
 * ~155-160 char desktop display limit, so keep a 10-char buffer to reduce
 * truncation. Generators should aim under this; the render-layer clamp
 * ({@link clampMetaDescription}) is the safety net.
 */
export const META_DESCRIPTION_MAX_CHARS = 150;

/**
 * Minimum useful description length used by the full-tree Bing-compatible
 * crawler. Short source copy is enriched at render time so old pages do not
 * need a destructive corpus rewrite just to acquire a complete SERP snippet.
 */
export const META_DESCRIPTION_MIN_CHARS = 120;

export type MetaDescriptionLocale = 'it' | 'en' | 'de' | 'fr';

const META_DESCRIPTION_CONTEXT: Record<MetaDescriptionLocale, string> = {
  it: 'Scopri guide pratiche, dati aggiornati e strumenti utili per vivere e lavorare tra Italia e Svizzera, con informazioni chiare per i lavoratori frontalieri.',
  en: 'Explore practical guides, current data and useful tools for living and working between Italy and Switzerland, with clear information for cross-border workers.',
  de: 'Entdecke praktische Ratgeber, aktuelle Daten und nützliche Tools für das Leben und Arbeiten zwischen Italien und der Schweiz, mit klaren Informationen für Grenzgänger.',
  fr: 'Découvrez des guides pratiques, des données à jour et des outils utiles pour vivre et travailler entre l’Italie et la Suisse, avec des informations claires pour les frontaliers.',
};

const META_DESCRIPTION_LOCALE_MARKERS: Record<Exclude<MetaDescriptionLocale, 'it'>, RegExp> = {
  en: /\b(the|and|with|for|find|guide|jobs?|cross-border|switzerland|italy)\b/i,
  de: /\b(der|die|das|und|mit|für|fuer|finden|ratgeber|stellen|schweiz|italien|grenzgänger|grenzgaenger)\b/i,
  fr: /\b(les|des|avec|pour|trouvez?|guide|offres?|frontaliers?|suisse|italie)\b/i,
};

function inferMetaDescriptionLocale(description: string): MetaDescriptionLocale {
  const matches = (Object.entries(META_DESCRIPTION_LOCALE_MARKERS) as Array<[Exclude<MetaDescriptionLocale, 'it'>, RegExp]>)
    .filter(([, marker]) => marker.test(description));
  if (matches.length === 1) return matches[0][0];
  if (matches.length > 1) {
    // Prefer the language with the highest number of marker hits when a
    // bilingual title or company name happens to contain one foreign word.
    const ranked = matches
      .map(([locale, marker]) => [locale, description.match(new RegExp(marker.source, `${marker.flags}g`))?.length ?? 0] as const)
      .sort((a, b) => b[1] - a[1]);
    return ranked[0][0];
  }
  return 'it';
}

function enrichShortMetaDescription(
  description: string,
  locale: MetaDescriptionLocale,
  minimum: number,
  max: number,
): string {
  if (description.length >= minimum) return description;
  let enriched = description;
  // The first clause boundary (`,` `;` `.`) reached at or past the minimum.
  // Stopping on the first non-stopword instead ended snippets on a bare verb —
  // "…budget mensile reale 2026. Scopri" — which reads as a broken result.
  let clauseEnd: string | null = null;
  let wordLevel: string | null = null;
  for (const word of META_DESCRIPTION_CONTEXT[locale].split(/\s+/)) {
    const candidate = `${enriched} ${word}`;
    if (candidate.length > max) break;
    enriched = candidate;
    const lastWord = /(\S+)$/.exec(enriched)?.[1]?.toLowerCase() ?? '';
    if (wordLevel === null && enriched.length >= minimum && !TRAILING_STOPWORDS.has(lastWord.replace(/[,;.]$/, ''))) {
      wordLevel = enriched;
    }
    if (enriched.length >= minimum && /[,;.]$/.test(word)) {
      clauseEnd = enriched.replace(/[,;]$/, '.');
      break;
    }
  }
  return clauseEnd ?? wordLevel ?? enriched;
}

/**
 * Clamp a `<meta name="description">` / `og:description` string to the SERP
 * snippet budget. Collapses internal whitespace, enriches non-empty copy below
 * {@link META_DESCRIPTION_MIN_CHARS} with an evergreen locale-aware context,
 * then word-aware truncates with "…" via {@link truncateHeadline}. Applied at
 * BOTH render layers (static SSG emit in `htmlTemplate.ts` and the runtime head
 * update in `seoService.ts`) so a crawler — whether it reads the static HTML
 * or the JS-rendered DOM — sees a complete snippet. Only the META TAGS are
 * enriched/clamped: JSON-LD `description` keeps the full source text (schema
 * has no length cap), and the visible page copy is never rewritten.
 *
 * Closes the SearchAtlas audit 141162 `meta_desc_invalid_length` gap (487 SSG
 * pages, e.g. career landings emitting 253-char descriptions).
 */
export function clampMetaDescription(
  description: string,
  max = META_DESCRIPTION_MAX_CHARS,
  locale?: MetaDescriptionLocale | string,
): string {
  const normalized = String(description || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (max <= 0) return '';
  const minimum = Math.min(META_DESCRIPTION_MIN_CHARS, max);
  const resolvedLocale = locale === 'en' || locale === 'de' || locale === 'fr' || locale === 'it'
    ? locale
    : inferMetaDescriptionLocale(normalized);
  const enriched = enrichShortMetaDescription(normalized, resolvedLocale, minimum, max);
  const truncated = truncateHeadline(enriched, max);
  if (enriched.length <= max || truncated.length >= minimum) return truncated;

  // The shared clause truncator may peel a stopword tail after the last
  // in-budget word. That is normally the right SERP trade-off, but it can
  // push an otherwise valid description below Bing's minimum (for example
  // when the next word is a long hyphenated proper name). Keep the explicit
  // ellipsis and the hard budget in that irreducible case: a marked cut at
  // the floor is preferable to shipping a short description that remains a
  // crawler finding. Strip only delimiters here; peeling words would undo
  // the floor guarantee.
  const hardCut = truncateCodeUnits(enriched, max - 1).trimEnd();
  const delimiterSafeCut = hardCut.replace(CLAUSE_SEPARATOR_TAIL_RE, '').trimEnd();
  const floorFallback = `${delimiterSafeCut}…`;
  return floorFallback.length >= minimum ? floorFallback : `${hardCut}…`;
}

/**
 * Build the final <title> string per the universal policy.
 *
 * Order of preference:
 *   1. headline + brand fits within `maxChars` → append brand
 *   2. headline alone fits within `maxChars` → DROP the brand
 *   3. headline alone exceeds `maxChars` → return VERBATIM (no truncation,
 *      no `…`). This is a data-quality signal that the headline must be
 *      shortened at source. The `audit:title-length` gate will catch it.
 *
 * Why never truncate here: mid-headline `…` reads as broken in the SERP
 * and collapsed CTR (`/calcola-stipendio/` 4.8 % → 0.99 % during the
 * cap=70 era when `…` fired on 49-68 char headlines).
 *
 * Brand drop is safe because <title> ≠ <h1> uniqueness is enforced
 * separately (`audit:h1-title-duplicates`) and the target headlines are
 * already keyword-rich.
 *
 * @param headline    The page headline. Returned verbatim — never
 *                    truncated by this helper.
 * @param brand       Brand suffix appended only when there is room.
 *                    Default {@link TITLE_BRAND_SUFFIX}.
 * @param maxChars    Hard cap. Default {@link TITLE_MAX_CHARS} (66).
 * @param measureLength  Length function used for the budget check. Default
 *                    is raw `.length`. Callers whose headline is emitted
 *                    through a render layer that HTML-escapes the title
 *                    exactly once (e.g. `htmlTemplate.ts`'s `esc(title)`)
 *                    must pass `(s) => esc(s).length` so the budget is
 *                    computed on the string that actually ships — a raw
 *                    `&`/`<`/`>`/`"` in the headline (e.g. a company name
 *                    like "C&A Schweiz") expands on escape, and checking
 *                    the pre-escape length can let an over-budget title
 *                    through undetected by `audit-title-length.mjs`, which
 *                    measures the raw HTML source.
 */
export function buildTitleWithBrand(
  headline: string,
  brand: string = TITLE_BRAND_SUFFIX,
  maxChars: number = TITLE_MAX_CHARS,
  measureLength: (s: string) => number = (s) => s.length,
): string {
  const safeHeadline = String(headline || '').trim();
  if (!safeHeadline) return safeHeadline;
  if (measureLength(safeHeadline) + brand.length <= maxChars) {
    return safeHeadline + brand;
  }
  return safeHeadline;
}

/**
 * Regex del suffisso brand riconosciuto da {@link normalizeShellTitle}.
 *
 * Esportata perche' il round-trip h1/title (vedi sotto) e' verificabile solo
 * se chi confronta e chi emette usano LA STESSA definizione di «suffisso».
 */
export const SHELL_BRAND_SUFFIX_RX = /\s*\|\s*Frontaliere Ticino\s*$/i;

/**
 * Escape HTML per il solo BUDGET di lunghezza di {@link normalizeShellTitle}.
 *
 * Deliberatamente inline e NON importato da `./htmlEscape`: questo file e'
 * `mode: identical` in `scripts/ci/loop-sync-manifest.json` e il suo gemello
 * `host/shared/titleSuffix.ts` sul corpus sta FUORI dall'allowlist del mirror
 * dell'engine, quindi va copiato a mano. `host/shared/htmlEscape.ts` non
 * esiste sul corpus (verificato su origin), e un import verso un file che
 * dall'altro lato non c'e' romperebbe il gemello a import time — la classe
 * «un contratto che non ha forma di import» che il manifest stesso cita.
 * Quattro sostituzioni duplicate costano meno di una dipendenza non
 * trasportabile; sono identiche a `esc` di htmlTemplate.ts e a `escHtml` di
 * shared/htmlEscape.ts, e `tests/seo/h1-title-brand-roundtrip.test.ts` pinna
 * che restino tali.
 */
export function escapeForBudget(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Finalize a job-board title at the HTML-emitter boundary.
 *
 * `normalizeShellTitle` deliberately preserves an overlong headline so its
 * H1/title round-trip remains lossless for generic static pages. Job-board
 * emitters have a stricter Bing contract: the crawler measures the escaped
 * `<title>` source, so a raw headline that fits before `&`/`<` expansion can
 * still exceed {@link TITLE_MAX_CHARS} after rendering. Keep that policy
 * explicit at the job-board boundary instead of weakening the shared shell
 * rule or duplicating ad-hoc truncation in each emitter.
 *
 * The input is raw text and callers escape the returned value exactly once.
 */
export function finalizeJobBoardTitle(
  rawTitle: string,
  maxChars: number = TITLE_MAX_CHARS,
  measureLength: (value: string) => number = (value) => escapeForBudget(value).length,
): string {
  const normalized = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  return truncateHeadlineToMeasuredBudget(normalized, maxChars, measureLength);
}

/**
 * Normalizza il `<title>` fornito da un callsite nella forma finale emessa
 * da `buildSeoPageHtml`: strip del brand pre-esistente, `trim`, e ri-applica
 * il brand via {@link buildTitleWithBrand} (che garantisce il cap SERP a 66).
 *
 * Molti plugin spediscono bundle di copy col brand gia' cotto dentro il
 * titolo. Senza questo strip+re-apply quei titoli scavalcano il cap e fanno
 * scattare `audit:title-length` sulle headline lunghe.
 *
 * ─── Perche' vive QUI e non piu' dentro seoPageShell.ts (#5831 item 4) ───
 *
 * Il reviewer di #5816 ha chiesto se `buildSeoPageHtml` applichi al `<title>`
 * trasformazioni ULTERIORI al solo suffisso brand: se lo facesse,
 * `differentiateH1FromTitle` — che riceve il titolo PRE-brand — confronterebbe
 * una stringa diversa da quella che finisce davvero in pagina, e le
 * duplicazioni `<title>`===`<h1>` tornerebbero senza che il gate le veda.
 *
 * La risposta tracciata e' NO: le uniche trasformazioni sono (1) strip del
 * brand, (2) `trim`, (3) ri-append condizionale del brand — nessun troncamento
 * (vedi il punto 3 del docblock di modulo: la headline oltre il cap e'
 * restituita VERBATIM). Quindi il confronto pre-brand e quello post-brand
 * coincidono.
 *
 * Ma quella era una garanzia scritta solo in prosa, e la prosa non fallisce.
 * Spostata qui — modulo foglia, senza la superficie di asset SSG di
 * seoPageShell — l'invariante e' finalmente ESEGUIBILE, ed e' pinnata da
 * `tests/seo/h1-title-brand-roundtrip.test.ts`. Se qualcuno aggiunge un
 * troncamento a questa funzione o a `buildTitleWithBrand`, quel test diventa
 * rosso invece di lasciar rientrare il difetto in silenzio.
 *
 * @param measureLength budget di lunghezza. Il default misura sulla stringa
 *   ESCAPED: `htmlTemplate.ts` rende questo titolo attraverso `esc(title)`
 *   esattamente una volta, quindi un `&`/`<`/`>`/`"` grezzo in una headline
 *   fornita dal callsite (nome azienda/citta' interpolato a monte) non deve
 *   poter sforare il cap DOPO che la decisione e' gia' stata presa.
 */
export function normalizeShellTitle(
  rawTitle: string,
  measureLength: (s: string) => number = (s) => escapeForBudget(s).length,
): string {
  const stripped = String(rawTitle || '').replace(SHELL_BRAND_SUFFIX_RX, '').trim();
  return buildTitleWithBrand(stripped, TITLE_BRAND_SUFFIX, undefined, measureLength);
}

/**
 * Compose a <title> around a variable-length local-SEO token (comune/city
 * name) that must never be truncated — same "never drop the place, shrink
 * the boilerplate around it" policy as {@link composeSerpJobTitle}'s city
 * handling, but for callers whose variable token sits mid-string rather
 * than in a fixed tail.
 *
 * `candidates` must be supplied longest/most-descriptive first, each one
 * embedding the same token so word count degrades but the place name
 * never does. The first candidate that fits `maxChars` wins.
 *
 * Guards against unbounded place names outgrowing a fixed boilerplate
 * budget (#3772: nationwide comune expansion pulled in longer FR/DE
 * municipality names than the curated Ticino set the copy was tuned for,
 * regressing audit:title-length). If even the shortest candidate
 * overflows — an implausibly long place name — falls back to
 * {@link truncateHeadline} on it as a last resort so the cap always holds.
 *
 * @param measureLength  Length function used for the fit check on each
 *                    candidate. Default raw `.length`. Callers whose token
 *                    is crawler-derived free text rather than a curated
 *                    gazetteer name (e.g. a company `displayName`, which can
 *                    contain `&`/`<`/`>`/`"` — "Rossi & Figli Sagl") and
 *                    whose composed title is emitted through a render layer
 *                    that HTML-escapes it exactly once must pass
 *                    `(s) => esc(s).length`, mirroring
 *                    {@link buildTitleWithBrand}'s `measureLength` param —
 *                    otherwise a candidate that fits pre-escape can still
 *                    overflow the cap post-escape.
 */
export function composePlaceTitle(
  candidates: string[],
  maxChars: number = TITLE_MAX_CHARS,
  measureLength: (s: string) => number = (s) => s.length,
): string {
  const fitting = candidates.find((c) => measureLength(c) <= maxChars);
  if (fitting) return fitting;
  const shortest = candidates[candidates.length - 1] ?? '';
  return truncateHeadline(shortest, maxChars);
}

/**
 * Connector that places the offer's city in the SERP <title> tail, per locale.
 * Mirrors `CITY_CONNECTOR` in build-plugins/jobsSeoPagesPlugin.ts so the static
 * SSG job pages and the SPA runtime emit the SAME city-bearing title.
 */
export const JOB_TITLE_CITY_CONNECTOR: Record<string, string> = {
  it: 'a',
  en: 'in',
  de: 'in',
  fr: 'à',
};

const LEGAL_FORM_TAIL = /[,\s]+(?:S\.?A\.?|SAGL|Sagl|S\u00c0RL|S\u00e0rl|Sarl|AG|GmbH|KG|Ltd\.?|LLC|Inc\.?)$/;

/**
 * The name people use for an employer, for titles that cannot hold the full
 * one: the leading acronym («LIS – Lugano Istituti Sociali» → «LIS»), otherwise
 * the name without brackets and legal form («Swisscom (Schweiz) AG» → «Swisscom»).
 */
/**
 * The expired sweep composes a few million titles from the same employers, towns
 * and roles. Each helper below is pure, so its result is kept: without this the
 * composer cost 0.09 ms a call and the Italian build leg hit its 360 minute limit
 * (run 51454681554). The bound is small on purpose: the repeats come from the
 * same advert, and the build has no memory to spare. A cleared cache recomputes.
 */
function cached<T>(compute: (key: string) => T, limit = 20_000): (key: string) => T {
  const kept = new Map<string, T>();
  return (key) => {
    let value = kept.get(key);
    if (value === undefined) {
      value = compute(key);
      if (kept.size >= limit) kept.clear();
      kept.set(key, value);
    }
    return value;
  };
}

export const shortEmployerName: (company: string) => string = cached((company: string): string => shortEmployerNameUncached(company));

function shortEmployerNameUncached(company: string): string {
  const name = String(company || '').replace(/\s+/g, ' ').trim();
  const acronym = /^(\p{Lu}[\p{Lu}\d&]{1,7}) [–—-] \S/u.exec(name)?.[1];
  if (acronym) return acronym;
  const bare = name.replace(/\s*\([^()]*\)/g, '').replace(LEGAL_FORM_TAIL, '').trim();
  return bare.length >= 2 ? bare : name;
}

const plainWords: (text: string) => readonly string[] = cached((text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean));

/** Does `text` already name the employer, whatever the case, accents, spaces or legal form: «Physioswiss» for «Physio Swiss»? */
export function namesEmployer(text: string, company: string): boolean {
  const words = plainWords(text);
  return [company, shortEmployerName(company)].some((name) => {
    const wanted = plainWords(name).join('');
    return wanted !== '' && words.some((_, start) => {
      let joined = '';
      for (let end = start; end < words.length && joined.length < wanted.length; end += 1) joined += words[end];
      return joined === wanted;
    });
  });
}

/** Words that announce a number, a date or a role: without it they say something else («fino a Zofingen»). */
const AWAITS_MORE = new Set([
  'as', 'oppure', 'incluso', 'inclusa', 'inklusive', 'including', 'incluant', 'dipl', 'presso', 'vicino', 'près', 'near', 'nahe',
  'tant', 'tempo', 'resp', 'specializing', 'region', 'regione', 'région', 'e/o', 'and/or', 'und/oder', 'et/ou',
  "un'ottima", "un'interessante", 'fino', 'circa', 'ca', 'max', 'min', 'entro', 'partire', 'decorrere', 'ogni',
  'bis', 'ab', 'am', 'etwa', 'rund', 'inkl', 'bzw', 'sowie',
  'until', 'up', 'about', 'approx', 'starting', 'incl',
  'jusqu', 'environ', 'env', 'dès', 'partir', 'compter',
]);

/** These close a title as they are: «Data & AI», «ETA SA», «Sekundarstufe I», «BIEL REGION», «Neuchâtel region». */
const CLOSES_A_TITLE = /^(?:AI|SA|AG|I|REGION|region)$/;
/** Two letters that are always a connector when a title ends on them. */
const CONNECTOR_IN_CAPITALS = /^(?:OR|OU|OF|ET|IM|ZU)$/;

/**
 * A word a title cannot end on, in capitals too: «DEI PROCESSI PER». Up to two
 * capital letters may be a name («Kat. C und E», «Payroll DE», «MO + DI»), so
 * they count only after a word in capitals or, one letter, after a dash or «60%».
 */
function leavesOpen(word: string, previous = ''): boolean {
  const bare = word.replace(/[.,:;]+$/, '');
  if (CLOSES_A_TITLE.test(bare)) return false;
  if (/^[A-Z]+$/.test(bare)) {
    if (bare.length <= 2 && !CONNECTOR_IN_CAPITALS.test(bare) && !/\p{Lu}{3,}/u.test(previous)
      && !(bare.length === 1 && /^[-–—]$|%$/.test(previous)) && !(previous && leavesOpen(previous))) return false;
  }
  const plain = bare.toLowerCase().replace('’', "'");
  return plain.endsWith("'") || AWAITS_MORE.has(plain) || TRAILING_STOPWORDS.has(plain);
}

/**
 * A whole-word prefix without what it leaves open («reti di», «diplomato/», «-
 * fino a», one lone quote) and without a word said twice in a row («EFZ EFZ»).
 * Every wording of the role passes from here: whole, lean, cut.
 */
const closedPhrase: (text: string) => string = cached((text: string): string => closedPhraseUncached(text));

function closedPhraseUncached(text: string): string {
  let out = (text.match(/"/g) ?? []).length % 2 ? text.replace(/"(?=[^"]*$)/, '') : text;
  for (;;) {
    const bare = out.replace(/(?:\s+[/+&*]+|\/+)$/, '').replace(CLAUSE_SEPARATOR_TAIL_RE, '');
    const [previous, last] = lastTwoWords(bare);
    // «à temps partiel/à»: the word before the slash stays.
    const next = last && leavesOpen(last, previous) ? bare.slice(0, -last.length) : bare.replace(/\/(?:à|au|aux|zu|to)$/i, '');
    if (next === out) return dedupeAdjacentTitleWords(out);
    out = next;
  }
}

/**
 * The word before the last one and the last one, empty when `text` ends in a
 * space. Same pair as /(?:(\S+)\s+)?(\S+)$/, which retried from every character.
 */
function lastTwoWords(text: string): [string, string] {
  if (!text || /\s$/.test(text)) return ['', ''];
  const words = text.split(/\s+/);
  return [words.length > 1 ? words[words.length - 2] : '', words[words.length - 1]];
}

/** Swiss qualifications people search by, in the four languages. */
const CREDENTIALS = new Set([
  'AFC', 'CFC', 'EFZ', 'EBA', 'CFP', 'AFP', 'HF', 'FH', 'HES', 'SSS', 'OSS', 'SRK', 'CRS', 'FMH', 'DNII', 'DN1', 'BSc', 'MSc', 'HES-SO',
]);
/** «HF / FH»: one qualification or the other for one job, not two jobs. */
const QUALIFICATION_PAIR = new RegExp(`\\b(${[...CREDENTIALS].join('|')}) ?/ ?(?=(?:${[...CREDENTIALS, 'ETH', 'EPF'].join('|')})\\b)`, 'g');
const bareWord = (word: string): string => word.replace(/[.,;:/]+$/, '');
/** «EFZ», «HF/FH», and a pair with an abbreviation this list does not know: «FH/ETH», «FH/D». */
const isCredential = (word: string): boolean => {
  const parts = bareWord(word).split('/');
  return parts.some((part) => CREDENTIALS.has(part)) && parts.every((part) => CREDENTIALS.has(part) || /^(?:[A-Z]{1,5}|Uni)$/.test(part));
};
const isPartTime = (word: string): boolean => /^\d{1,3}(?:[.,]\d{1,2})?(?:-\d{1,3}(?:[.,]\d{1,2})?)?%$/.test(bareWord(word));
const LEVEL = /^(?:senior|junior|vice)-?$/i;
const GRADE = /^(?:stv\.?|[A-C][12]|I{1,3}|IV|V)$/;

/** What a bracket adds to `before` about grade, qualification or part time: «(Senior)», «HF/FH 60%» of «(HF/FH, 60%)», or ''. */
function factsInBrackets(content: string, before: string): string {
  const words = content.split(/[\s,;]+/).filter(Boolean);
  if (words.length === 1 && GRADE.test(words[0])) return ` (${words[0]})`;
  const level = words.find((word) => LEVEL.test(word));
  // «HF (OT HF/TOA)»: the half this list knows is already there.
  const said = (fact: string): boolean => says(before, fact)
    || (fact.includes('/') && fact.split('/').every((part) => !CREDENTIALS.has(part) || says(before, part)));
  const facts = words.filter((word) => isCredential(word) || isPartTime(word)).map(bareWord).filter((fact) => !said(fact));
  return `${level ? ` (${level})` : ''}${facts.map((fact) => ` ${fact}`).join('')}`;
}

const BRACKETS = /(\s*)[([]([^()[\]]*)[)\]](?=(.?))/gu;
/** «in (micro)biologia»: the space before the bracket still divides two words. */
const bracketFacts = (_whole: string, space: string, content: string, next: string, at: number, all: string): string => (
  factsInBrackets(content, all.slice(0, at)) + (space && /[\p{L}\d]/u.test(next) ? ' ' : ''));

const WORKLOAD = /[\s,;–—-]*(?:\s(?:ca\.?|circa(?: il)?|about|environ|env\.?|etwa|rund|al|dal|à|au|zu|at|of|de|du|von|zwischen|tra|entre|between|from)\s+|\s(?:all|dall)['’])?\b(\d{1,3}(?:[.,]\d{1,2})?)\s*%?(?:\s*(?:[-–/]|und|bis|e|al|et|à|and|to)\s*(\d{1,3}(?:[.,]\d{1,2})?))?(?:\s*%)+/gi;
/** A part-time workload in short («60-80%»); nothing for full time and 80-100%, true of most listings. */
function shortWorkload(whole: string, low: string, high: string | undefined): string {
  const from = Number(low.replace(',', '.'));
  const to = high === undefined ? from : Number(high.replace(',', '.'));
  if (to > 100 || from > to) return whole;
  return from >= 80 && to >= 100 ? '' : ` ${high === undefined ? low : `${low}-${high}`}%`;
}

const fold = (word: string): string => word.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
const GENDER_ENDING = /^(?:[aeinors]?|in|er|en|es|ne|se|fe|te|ore|eur|rice|euse|esse|mann|frau|person|kraft)$/;
/** «Praxisassistent» and «Praxisassistentin», «venditore» and «venditrice», «Kaufmann» and «Kauffrau». */
function sameWord(a: string, b: string): boolean {
  const [x, y] = [fold(a), fold(b)];
  if (x === y) return true;
  let common = 0;
  while (common < x.length && x[common] === y[common]) common += 1;
  return common >= 3 && GENDER_ENDING.test(x.slice(common)) && GENDER_ENDING.test(y.slice(common));
}

/** «Installatore/installatrice» → «Installatore/trice», «Pflegefachfrau/Pflegefachmann» → «Pflegefachfrau/mann». */
function shortTwin(whole: string, a: string, b: string): string {
  if (!sameWord(a, b)) return whole;
  let common = 0;
  while (common < a.length && a[common].toLowerCase() === b[common]?.toLowerCase()) common += 1;
  if (common >= b.length) return common === a.length ? a : `${a.slice(0, common)}/${a.slice(common)}`;
  const feminine = { in: 'in', rice: 'trice' }[a.slice(common)];
  if (feminine) return `${a.slice(0, common)}${b.slice(common)}/${feminine}`;
  const ending = b.slice(b.slice(common) === 'rice' ? common - 1 : common);
  return common >= 3 ? `${a}/${ending}` : whole;
}

/**
 * «Medizinische Praxisassistentin / Medizinischer Praxisassistent EFZ» names one
 * job twice: the second form goes, what follows it stays.
 */
function withoutSecondGender(role: string): string {
  const [first, second, ...others] = role.split(' / ');
  if (!second) return role;
  const a = first.split(' ');
  const b = second.split(' ');
  for (let n = Math.min(a.length, b.length); n > 0; n -= 1) {
    if (!a.slice(-n).every((word, i) => sameWord(word, b[i]))) continue;
    return [[...a, ...b.slice(n)].join(' '), ...others].join(' / ');
  }
  return role;
}

/**
 * The role without what tells no job from another: the gender marker («m/w/d»),
 * full time, the second gender, and brackets, unless they hold a grade, a
 * qualification or a part-time workload.
 */
const leanRole: (role: string) => string = cached((role: string): string => leanRoleUncached(role));

function leanRoleUncached(role: string): string {
  const lean = withoutSecondGender(role
    .replace(/^posto di apprendistato/i, 'Apprendistato')
    .replace(/^place d['’]apprentissage/i, 'Apprentissage')
    .replace(/(^|[^\p{L}/])(\p{L}{4,})\/(\p{L}{4,})(?![\p{L}/])/gu, (whole, lead: string, a: string, b: string) => lead + shortTwin(whole.slice(lead.length), a, b))
    .replace(QUALIFICATION_PAIR, '$1/')
    .replace(/(\p{L})\/ (?=\p{L})/gu, '$1 / ')
    .replace(WORKLOAD, shortWorkload)
    .replace(BRACKETS, bracketFacts)
    // Again for what held a bracket: «(fonction de (co-)titulaire)».
    .replace(BRACKETS, bracketFacts)
    .replace(/[\s,]+[mwfh][/|][mwfhd](?:[/|][dxian*])?(?=$|[\s,])/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/ (\d{1,3}(?:-\d{1,3})?%)(?: \1)+/g, ' $1')
    .replace(/(?:\s+[-–—|])+(?=\s+[-–—|])/g, '')
    .replace(/\s+(?=[,;])/g, '')
    .trim());
  return closedPhrase(lean).replace(/^[\s,;:–—|/-]+/, '') || role;
}

/** An adjective that comes first: the noun is still missing. */
const ADJECTIVE_BEFORE_NOUN = /^(?:nuov[oaie]|grand[ei]|divers[ie]|vari[ae]?|piccol[oaie]|alt[oaie]|prim[oaie]|propri[oaie]?|ottim[oaie]|nouve(?:au|aux|lle|lles)|petite?s?|différente?s?|hautes?)$/u;
/** In German every lowercase word with an ending is one, or a verb. */
const GERMAN_ADJECTIVE = /^\p{Ll}+(?:e|en|er|es|em)$/u;
const PHRASE_OPENER = /^(?:[^\p{L}\p{N}°º]|(?:dell|nell|all|dall|sull|d|l)['’])/iu;
const CONJUNCTION = /^(?:e|ed|o|od|oppure|and|or|und|oder|sowie|et|ou)$/i;
const NEEDS_OBJECT = /^(?:dans|per|für|zur|zum|pour|for|con|mit|avec|with)$/i;
/**
 * «per la riduzione» before «dell'inquinamento», «con interesse» before «per la
 * formazione»: without what follows they say another job, or nothing.
 */
function dropsObject(kept: readonly string[], next: string): boolean {
  if (!/['’]/.test(next) && (!leavesOpen(next) || CONJUNCTION.test(next))) return false;
  let at = kept.length - 1;
  while (at > 0 && !leavesOpen(kept[at], kept[at - 1])) at -= 1;
  while (at > 0 && leavesOpen(kept[at - 1], kept[at - 2])) at -= 1;
  // «is looking for a teacher | for …»: the object is there.
  if (/^looking$/i.test(kept[at - 1] ?? '')) return false;
  return NEEDS_OBJECT.test(kept[at] ?? '');
}

/** A quotation that does not close: «EFZ "Gestalten von». */
const OPEN_QUOTE = /^[^"]*"(?:[^"]*"[^"]*")*[^"]*$|«[^»]*$/;
/** «A / B», «A oder B»: two jobs, or two names of one. */
const SECOND_JOB = /^(?:\/|o|od|oppure|or|oder|ou)$/;
/** Shorter than this, the first of two jobs says too little on its own («Senior / Junior Project Manager»). */
const ROLE_MIN_CHARS = 12;
/**
 * The longest beginning of the role that fits and reads as a role on its own:
 * it stops before a preposition, a conjunction or a separator, never between an
 * adjective and its noun («Elettricista di montaggio per nuove»). When that
 * loses most of what a plain whole-word cut keeps («Apprendistato 2027» of
 * «Apprendistato 2027 come Mediamatico…»), the whole-word cut wins. The words
 * `keep` accepts are said even when they come after the cut: «… EFZ 60%». Of
 * two jobs in one title («Magazziniere / Addetto alle casse») the second is
 * whole or absent. Returns the beginning without and with those words; '' when
 * not even the first word fits.
 */
function roleBeginning(role: string, locale: string, fits: (beginning: string) => boolean, keep: (word: string) => boolean): [string, string] {
  const words = role.split(' ');
  // English and German say the noun last: after «with» or «und» a cut loses it.
  const nounLast = locale === 'de' || locale === 'en';
  const inPhrase = (kept: readonly string[]): boolean => kept.some((word, i) => i > 0 && leavesOpen(word, kept[i - 1]) && !kept[i - 1].endsWith('-'));
  let wholeWords: [string, string] = ['', ''];
  let anyWords: [string, string] = ['', ''];
  for (let end = words.length; end > 0; end -= 1) {
    const last = words[end - 1];
    const next = words[end] ?? '-';
    const before = words.slice(0, end);
    // «Neu- und Umbauten»: half a compound is not a word.
    if (/\p{L}[-–]$/u.test(last) || /^[°º]/.test(next) || leavesOpen(last, words[end - 2]) || dropsObject(before, next)) continue;
    const secondJob = before.map((word) => SECOND_JOB.test(word)).lastIndexOf(true);
    if (secondJob > 0 && end < words.length && !SECOND_JOB.test(next)
      && before.slice(0, secondJob).join(' ').replace(/^dipl\. /i, '').length >= ROLE_MIN_CHARS) continue;
    if (OPEN_QUOTE.test(before.join(' '))) continue;
    const start = closedPhrase(before.join(' '));
    if (!start) continue;
    // A second qualification belongs to a second job: «Sozialpädagoge HF oder Fachperson Betreuung EFZ».
    const qualified = before.some(isCredential);
    const kept = [...new Set(words.slice(end).filter((word) => keep(word) && !(qualified && isCredential(word))).map(bareWord))]
      .filter((word) => !before.some((said) => bareWord(said) === word));
    const beginning = closedPhrase([start, ...kept].join(' '));
    if (!fits(beginning)) continue;
    if (start.length < Math.max(wholeWords[0].length * (2 / 3), Math.min(anyWords[0].length * 0.4, 16))) break;
    if (PHRASE_OPENER.test(next) || leavesOpen(next, last) || /[,;:/]$/.test(last) || isCredential(last) || isPartTime(last)) return [start, beginning];
    if (end > 1 && (ADJECTIVE_BEFORE_NOUN.test(last) || (locale === 'de' && GERMAN_ADJECTIVE.test(last)))) continue;
    if (!anyWords[0]) anyWords = [start, beginning];
    if (!wholeWords[0] && !(nounLast && inPhrase(before))) wholeWords = [start, beginning];
  }
  return wholeWords[0] ? wholeWords : anyWords;
}

/**
 * «Lehrstelle als», «Apprendistato come», «Apprenticeship as a»: the trade reads
 * the same without the filler. «en tant qu'» goes whole or stays as it is
 * written: «en tant que infirmier» is not French.
 */
const TRAINEE_FILLER = /^((?:\S+ ){0,3}?\S*(?:lehr|ausbildung|apprendist|tirocini|orientamento|seconda formazione|apprenti|découverte)\S*(?: professionale)?(?: \d{4})?) (?:(?:als|come|as an?|as|en tant que|comme) |en tant qu['’](?=\p{L}))/iu;

/** «Career change / second apprenticeship as …»: the first name does not say the trade. */
const TRAINING_ENTRY = /^(?:career change|quereinstieg|inserimento professionale|ingresso laterale|riconversione professionale|reconversion professionnelle) ?\/ ?/iu;

/** The role cut to size, without the filler when that saves its qualification or the words of the trade before it. */
function cutRole(role: string, locale: string, fits: (role: string) => boolean): string {
  const cut = cutWords(role, locale, fits);
  // «en tant qu'» counts as said: dropping it alone is no gain («Apprentissage assistant de détail/dans EBA»).
  const trade = (name: string): number => name
    .replace(TRAINEE_FILLER, (filler: string, start: string) => (/['’]$/.test(filler) ? filler : `${start} `)).split(' ').findIndex(isCredential);
  if (cut === role || trade(role) < 0) return cut;
  const training = role.replace(TRAINING_ENTRY, '');
  const terse = cutWords((training.charAt(0).toUpperCase() + training.slice(1)).replace(TRAINEE_FILLER, '$1 '), locale, fits);
  return trade(terse) > trade(cut) ? terse : cut;
}

/**
 * Qualification and part time stay as long as the words before them do not
 * shrink by more than a third.
 */
function cutWords(role: string, locale: string, fits: (role: string) => boolean): string {
  const [plain] = roleBeginning(role, locale, fits, () => false);
  for (const keep of [(word: string) => isCredential(word) || isPartTime(word), isCredential, isPartTime]) {
    const [start, full] = roleBeginning(role, locale, fits, keep);
    if (start.length >= plain.length * (2 / 3)) return full;
  }
  return plain;
}

/** Does `text` say `word` as a word of its own? Case-insensitive. */
function says(text: string, word: string): boolean {
  return word !== '' && mayHold(text, word) && saidAsWord(word).test(text);
}

/** Letters whose case the two sides of the check below treat alike. */
const PLAIN_LETTERS = /^[\u0000-\u012F\u0132-\u017E\u2010-\u201F]*$/;
const lowered: (text: string) => string = cached((text: string) => text.toLowerCase());

/**
 * False only when `text` cannot contain `word` in any case. It spares the
 * Unicode expressions, the slowest step of the composer, when there is nothing
 * to find; outside plain letters it always lets them decide.
 */
function mayHold(text: string, word: string): boolean {
  return lowered(text).includes(lowered(word)) || !PLAIN_LETTERS.test(text) || !PLAIN_LETTERS.test(word);
}

// No `g` or `y` flag: `test` keeps no position, so one instance serves every call.
const saidAsWord: (word: string) => RegExp = cached((word: string): RegExp => {
  const whole = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Any occurrence: «hf» is inside «Fachfrau» before it stands on its own.
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${whole}(?![\\p{L}\\p{N}])`, 'iu');
});

/**
 * An invitation in front of the role: «Wir suchen Sie: Eine Klassenhilfe …»,
 * «We are looking for a deputy», «Luxushotel sucht Director of Brand», «Cercasi
 * fisioterapista». With it go the person it speaks to («dich als», «te come»)
 * and the article. The verb is a whole word: «Chercheur» and «Suchtberater» are roles.
 * A slogan goes the same way: «Start your career now: …», «Profi am Bagger gesucht – …».
 */
const INVITATION = new RegExp([
  '^(?:.{0,170}?\\b(?:wir suchen|suchen wir|we are looking for|we[\'’]re looking for|we look for|(?:ri)?cerchiamo|(?:ti )?stiamo cercando|nous (?:vous |te )?(?:re)?cherchons|nous sommes à votre recherche)',
  '|(?:[^:!?–—]{0,60} )?(?:sucht|(?:is|are) looking for|hotel looking for|seeks|(?:sta )?cerca(?:ndo)?|cherche|recherche(?= une? ))',
  '|(?=[^:]* (?:now|ora|maintenant|machen)[ :]|jetzt )[^:]{0,20}(?:career|carriera|carrière|karriere)[^:]{0,20}(?= ?:)|profis? [^–—:]{0,25} gesucht(?= [–—] )',
  '|(?:.{0,130}?[.!?] |\\p{Lu}[\\p{L}-]+: )?(?:(?:dringend )?gesucht(?: wird| werden)?|cercasi(?: urgentemente)?|si cercan?o?|(?:urgently )?sought|seeking|looking for))(?!\\p{L})',
  '(?:, [^,]{3,45},)?(?: genau| proprio)?(?: (?:dich|sie|euch|you|te/voi|te|lei|voi)(?!\\p{L}))?(?: ?[!:–-])?(?: rinforzo(?= come ))?(?: (?:ab|per) sofort(?: möglich)?(?= ))?(?: (?:als|as|come|comme|en tant que)(?= ))?',
  '(?: (?:ein(?:e[nr]?)?(?:\\(n\\))?|un/una|un/a|un\\(e\\)|un·e|une?|una|degli|dei|delle|des|an?)(?= )| (?:un|en tant qu)[\'’])? ?',
].join(''), 'iu');
/** What follows an invitation when the title names no role at all: «Wir suchen DICH zur Verstärkung …». */
const NO_ROLE = /^(?:(?:zur|zum|to|pour|per|di|nach|folgende|(?:the )?following|la seguente|le chiffre|verstärkung|rinforz\w*|reinforcement|le renforcement|renfort|team ?players?)(?![\p{L}-])|[^\p{L}\d]|.{0,6}$)/iu;

/** The title without an invitation in front; '' when it invites and names no role. */
function invitedRole(title: string): string {
  const invitation = INVITATION.exec(title)?.[0] ?? '';
  // «Fachspezialist Sucht» is about addiction.
  if (!invitation || / Sucht(?!\p{L})/u.test(invitation)) return title;
  const role = title.slice(invitation.length);
  return NO_ROLE.test(role) ? '' : role.charAt(0).toUpperCase() + role.slice(1);
}

/**
 * The title a page is named after: `title`, or the first of `others` (the
 * employer's own, the other languages) that names the role when `title` only
 * invites. When none does, `title` as it is.
 */
export function titleNamingRole(title: string, others: readonly unknown[]): string {
  if (!title || invitedRole(title)) return title;
  return others.find((other): other is string => typeof other === 'string' && invitedRole(other) !== '') ?? title;
}

/** The role as the employer wrote it, without codes, an invitation in front, zero-width break hints and loose separators at the ends. */
export const cleanRole: (title: string) => string = cached((title: string): string => cleanRoleUncached(title));

function cleanRoleUncached(title: string): string {
  const text = String(title || '').replace(/[\u00AD\u200B\u2060\uFEFF]/g, '').replace(/<!\[CDATA\[|\]\]>|<[^<>]*>|\\?u(?:00a0|202f)/gi, ' ').replace(/\s+/g, ' ').trim();
  const role = closedPhrase(stripReferenceCodes(invitedRole(text) || text))
    // A source cut inside a bracket: «open rank (Prof. Ass».
    .replace(/(.{12})\s+[([][^()[\]]*$/u, '$1')
    // An invitation at the end: «Per un prestigioso Family Office internazionale cerchiamo:».
    .replace(/(.{12}?),?\s+(?:we look|(?:ri)?cerchiamo|suchen wir|(?:que )?nous (?:re)?cherchons)$/iu, '$1')
    .replace(/^[\s,;:–—|/-]+/, '');
  return /\p{L}{2}/u.test(role.replace(/[([][^()[\]]*[)\]]/g, '')) ? role : '';
}

/** The role in the fullest wording that fits: whole, lean, or its longest readable beginning. */
export function fittingRole(title: string, locale: string, fits: (role: string) => boolean): string {
  const role = cleanRole(title);
  if (fits(role)) return role;
  const lean = leanRole(role);
  return fits(lean) ? lean : cutRole(lean, locale, fits);
}

/**
 * «Physiotherapeut/in 50-100% in Liestal – Genug Zeit für deine Patienten»: once
 * the title has said the place, what follows a dash is no longer the role. It
 * stays whole or not at all.
 */
function withoutSlogan(role: string, city: string, connector: string): string {
  if (!city) return role;
  // The expression needs a spaced dash after the town.
  if (!/ [–—-] ./.test(role) || !mayHold(role, city)) return role;
  return sloganAfter(`${connector}\u0000${city}`).exec(role)?.[1] ?? role;
}

const sloganAfter: (key: string) => RegExp = cached((key: string): RegExp => {
  const at = key.indexOf('\u0000'); // the town is crawled text and may hold one
  const connector = key.slice(0, at);
  const city = key.slice(at + 1);
  const place = city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^(.{8,}? (?:${connector}|[–—-]) ${place}(?![\\p{L}\\p{N}])[^–—-]{0,20}?) [–—-] .+$`, 'iu');
});

/** The role without the hours the appended token says: «Assistente medico (80% - 100%)» before «· 80-100%». */
function withoutHours(role: string, token: string): string {
  const said = token.split(' · ');
  const rest = role.replace(WORKLOAD, (whole: string, low: string, high?: string) => (
    said.includes(`${high === undefined ? low : `${low}-${high}`}%`) ? '' : whole));
  return rest === role ? role : closedPhrase(rest.replace(/\s*[([]\s*[)\]]/g, '')) || role;
}

const UNNAMED_JOB: Record<string, string> = { it: 'Offerta di lavoro', en: 'Job', de: 'Stelle', fr: 'Offre d’emploi' };

/** Options for {@link composeSerpJobTitle}. */
export interface SerpJobTitleOptions {
  /**
   * Human-readable uniqueness token (e.g. "80%", "CHF 60-75k", "12 dic 2026").
   * Rendered as ` · ${token}` and ALWAYS kept inside the
   * cap — the headline shrinks around it, never the other way round.
   */
  disambiguator?: string;
  brand?: string;
  maxChars?: number;
  /**
   * Length function used for the FINAL brand-decision (mirrors
   * {@link buildTitleWithBrand}'s `measureLength` param). Default raw
   * `.length`. Callers whose composed title is emitted through a render
   * layer that HTML-escapes it exactly once (e.g. `<title>${esc(title)}</title>`
   * in `jobsSeoPagesPlugin.ts`) must pass `(s) => esc(s).length` so the
   * brand-append decision is budgeted on the string that actually ships —
   * see {@link buildTitleWithBrand} for the "C&A Schweiz" rationale. The same
   * measurement is also used when a disambiguator is present, so the cascade
   * reserves space for the token before the final emitter boundary.
   */
  measureLength?: (s: string) => number;
}

/**
 * Compose the SERP <title> of a job page: role, employer, city.
 *
 * About 60 characters show in the results: the FIRST candidate that fits wins.
 * Reference codes never get here ({@link cleanRole}).
 *
 *   1. "{role} — {company} {conn} {city}", then with the short company
 *   2. the same with the lean role (no gender marker, no full time)
 *   3. "{role} {conn} {city}", then the lean role: the employer goes before
 *      any word of the role, its qualification or its part-time workload
 *   4. "{role cut to size} {conn} {city}", with the employer when it fits after
 *      all; see cutRole
 *   5. the same without the city, when the city leaves no room for the role
 *
 * The city goes last: it carries the local query ("<role> <città>") and keeps a
 * role open in N towns from collapsing into N equal titles. It is not repeated
 * when the role or the employer already says it («agenzia generale Zug»).
 *
 * Never an ellipsis: a cut title ends on a whole word. Never the exact heading
 * of the page, which is "{role} — {company}" (audit:h1-title-duplicates): the
 * next candidate is used. That case used to be patched with a hash, and it was
 * the most seen one: the title of every job whose city did not fit after a long
 * employer name. A title without words («(m/w/d)») gives way to the employer.
 *
 * The brand suffix is appended only when the final headline still fits
 * (buildTitleWithBrand policy). The optional disambiguator is budgeted
 * BEFORE the cascade so it always lands inside the cap.
 *
 * Pure string logic (no Node deps) shared by the SSG plugin path and the
 * SPA runtime. Callers must apply their own multi-location guard before
 * passing `city` (the blob "ganz Schweiz" etc. must not become a city token).
 */
export function composeSerpJobTitle(
  jobTitle: string,
  company: string,
  city: string,
  locale: string,
  options: SerpJobTitleOptions = {},
): string {
  const brand = options.brand ?? TITLE_BRAND_SUFFIX;
  const maxChars = options.maxChars ?? TITLE_MAX_CHARS;
  // «Galenica AG (Galenica)» says one name twice.
  const cleanCompany = String(company || '').trim().replace(/^(.+?)\s*\(([^()]+)\)$/, (whole, name: string, again: string) => (
    namesEmployer(name, again) ? name : whole));
  const disambToken = String(options.disambiguator || '').trim().replace(/\s+/g, ' ');
  const role = withoutHours(cleanRole(jobTitle), disambToken);
  const shortCompany = shortEmployerName(cleanCompany);
  const cleanCity = String(city || '').trim();
  const connector = JOB_TITLE_CITY_CONNECTOR[locale] || JOB_TITLE_CITY_CONNECTOR.it;
  const disamb = disambToken ? ` · ${disambToken}` : '';
  const measureLength = options.measureLength || ((value: string) => value.length);
  // The disambiguator is part of the emitted title, so candidates are measured
  // with it, and with the caller's escaping: checking raw length alone lets an
  // `&`/`<` expansion consume the reserved suffix budget.
  const fits = (headline: string): boolean => measureLength(`${headline}${disamb}`) <= maxChars;
  // «tra il 70% e l'80%»: a shortened workload brings its own space.
  const finish = (headline: string): string => buildTitleWithBrand(headline.replace(/(\p{L}['’]) (?=\d)/gu, '$1') + disamb, brand, maxChars, measureLength);
  const heading = cleanCompany ? `${String(jobTitle || '').trim().replace(/\s+/g, ' ')} — ${cleanCompany}`.toLowerCase() : '';
  const lean = leanRole(role);
  const cityTail = cleanCity ? ` ${connector} ${cleanCity}` : '';
  const placed = (name: string): string => (says(name, cleanCity) ? name : `${name}${cityTail}`);
  const usable = (headline: string): boolean => fits(headline) && finish(headline).toLowerCase() !== heading;
  const employers = cleanCompany ? [...new Set([cleanCompany, shortCompany])] : [];
  // «Sales Consultant - Decathlon Schaffhausen» has said it: no «— Decathlon» after it.
  const withEmployer = (name: string): string[] => (
    namesEmployer(name, cleanCompany) ? [] : employers.map((employer) => placed(`${name} — ${employer}`)));
  const unnamed = UNNAMED_JOB[locale] || UNNAMED_JOB.it;
  let candidates = [...withEmployer(role), ...withEmployer(lean), placed(role), placed(lean)];
  // Neither role nor employer: the title says it is a job, never the town alone.
  if (!role) candidates = [placed(cleanCompany || unnamed), cleanCompany || unnamed];
  // «Physiotherapie in Salmsach sucht Verstärkung»: an invitation stays whole or not at all, a cut one says nothing.
  else if (!invitedRole(String(jobTitle).trim())) candidates = [...withEmployer(role), placed(role), ...withEmployer(unnamed)];
  const chosen = candidates.find(usable);
  if (chosen) return finish(chosen);
  // A malformed city (crawler body text leaked into the field) leaves nothing to
  // the role: the second pass drops it.
  const roleOnly = withoutSlogan(lean, cleanCity, connector);
  for (const withTail of [placed, (name: string): string => name]) {
    const beginning = cutRole(roleOnly, locale, (name) => usable(withTail(name)));
    if (beginning) return finish([...withEmployer(beginning), withTail(beginning)].find(usable) as string);
  }
  // One word too long for the space: «Installateur-électricien/installatrice-électricienne».
  const firstForm = placed(lean.split(/[/ ]/)[0]);
  if (role && usable(firstForm)) return finish(firstForm);
  return finish(truncateHeadlineToMeasuredBudget(role || cleanCompany, maxChars, (value) => measureLength(`${value}${disamb}`)));
}

/**
 * Build a job-detail <title> headline that PREFERS the offer location over the
 * brand suffix. Thin wrapper over {@link composeSerpJobTitle} (no
 * disambiguator) kept for the SPA call sites (services/seoService.ts,
 * components/community/JobBoard.tsx): SPA and static titles match, except for
 * the ` · token` the static page adds when another job has the same title. The
 * indexed <title> is the static SSG HTML.
 * Callers must apply their own multi-location guard before passing
 * `city` (the blob "ganz Schweiz" etc. must not become a city token).
 */
export function buildJobTitleWithLocation(
  jobTitle: string,
  company: string,
  city: string,
  locale: string,
  brand: string = TITLE_BRAND_SUFFIX,
  maxChars: number = TITLE_MAX_CHARS,
): string {
  return composeSerpJobTitle(jobTitle, company, city, locale, { brand, maxChars });
}
