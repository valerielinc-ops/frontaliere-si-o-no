import { mergeSourcePostingDates } from './source-posting-date.mjs';
import { PART_TIME_MAX_WORKLOAD, workloadPercent } from './employment-workload.mjs';
import { repairJobTranslationSemanticsInPlace } from './job-title-semantic-repair.mjs';
import { losslessSlugTitle, slugDropsSourceWords } from './job-title-identity.mjs';
import { stripTitleMarkup } from './job-title-normalization.mjs';
import { jobSlugsUnpublished, mayReplacePublishedSlug, slugWasServed } from './published-slug-stability.mjs';
import { activeJobEmittedRouteSlugsForLocale } from './active-job-route-slug.mjs';
import { stripEntityArtifactTokens } from './entity-artifact-slug.mjs';
import { textHasPlaceholderArtifact, stripPlaceholderArtifacts, slugHasPlaceholderArtifact, titleFromPostingUrl } from './placeholder-artifact.mjs';
import { introducesOffensiveTerm, jobOffensiveSourceTitle } from './offensive-term-guard.mjs';
import { decode as decodeHTML } from 'html-entities';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { stripHtmlTags, hasHtmlTags, countHtmlTags } from '../../packages/articles/engine/shared/htmlMarkup.mjs';
import path from 'node:path';

import { detectLanguage, detectLanguageWithConfidence } from './detect-language.mjs';
import { freeTranslateWithRetry, freeTranslateWithRetryDetailed, getCascadeStats } from './free-translate.mjs';
import {
  translateTextWithLocalPipeline,
  localizeJobContentWithPipeline,
} from './job-localization-pipeline.mjs';
import { hardenJobsWithStructuredSalary } from './structured-salary.mjs';
import {
  normalizeCantonCode,
  isTargetSwissLocation,
  isTargetCanton,
  inferAnyCanton,
  sameSwissLocalityLabel,
  isKnownSwissMunicipality,
  isKnownSwissMunicipalityInCanton,
  isKnownSwissCity,
} from './target-swiss-locations.mjs';
import { officialPostalCodeForLocation } from './swiss-locality-directory.mjs';
import { ALL_CANTON_CODES } from './crawler-location-config.mjs';
let _aiModels = null;
try { _aiModels = await import('./ai-models.mjs'); } catch { /* ai-models not available */ }
import {
  DEFAULT_JOB_LOCALES,
  detectJobTitleLang,
  detectJobTitleLocaleDetails,
  detectTextLocale,
  holdSourceLang,
  jobTitleSourceLang,
  jobTitleSourceLangEvidence,
  isDescriptionSourceCopy,
  normalizeJobLocale,
  normalizeLocalizedValue as normalize,
  shouldDropLocalizedValue,
  pinnedTitleSourceLang,
  sourceLocaleTextCandidates,
  sourceLocaleTextForTranslation,
  titleLooksUntranslated,
  titleLooksUntranslatedForRepair,
  titleLooksUntranslatedFromSource,
} from './job-locale-utils.mjs';
import { truncateSlugAtWordBoundary } from './slug-truncate.mjs';
import { MAX_SLUG_LENGTH } from './regenerate-slugs-helpers.mjs';
import {
  extractStableJobId,
  etaRoleDiscriminatorFromJob,
  mergeJobIdentity,
} from './job-match-key.mjs';
import {
  WORKDAY_HOST_RE,
  workdayCanonicalHost,
  workdayReqFromLeaf,
  UMANTIS_HOST_RE,
  UMANTIS_VACANCY_PATH_RE,
  SOZJOBS_HOST_RE,
  sozjobsJobIdFromPath,
  sozjobsWidgetIdFromPath,
  identityUrlKey,
  trailingDigitRunFromLeaf,
} from './job-url-key.mjs';
import { recordSlugMutation, capSlugArray } from './slug-history-journal.mjs';
import { SLUG_REGISTRY_CORRECTIONS, repairSourcePostingSlugOwnership } from './slug-registry-corrections.mjs';
import {
  isAcceptableTranslation,
  hasConcatenatedWords,
  MIN_TITLE_CHARS,
  hasUsableTitle,
  isModelMetaAnswer,
  isStructureFlattenedCopy,
} from './translation-quality.mjs';
import { detectAiReasoningLeak, detectDegenerateRepetition } from './ai-output-fidelity.mjs';
import { writeJsonAtomic as writeJson } from './atomic-write-json.mjs';
import { readJsonFile } from './read-large-json.mjs';
import { normalizeGermanGenderForms } from './translation-glossary.mjs';
import { crawlerScratchPathFor } from './crawler-scratch-path.mjs';
import { intFromEnv } from './int-from-env.mjs';
import { isSystemicRejection } from './source-record-quarantine.mjs';
import { sourceChangedSinceSuppression } from './source-changed-since-suppression.mjs';
import { normalizeCompanyKey, normalizeKey } from './company-key.mjs';
import { buildStableJobIdentity, mcdoExactPostingIdentity } from './job-identity.mjs';
import { mergeHistoricalJobRoutes } from './job-canton-relocation-plan.mjs';
import { MINTED_SUFFIX_TAIL } from './job-slug-dedup.mjs';
import { createAwaitingAdmissionCheck } from './translation-publication-hold.mjs';
import { inferCantonFromJobEvidence } from './canton-evidence.mjs';
import { CRAWLER_GRACE_PERIOD_MAX_MISSES } from './crawler-grace-policy.mjs';
import { runMayCountMisses } from './crawler-fetch-outcome.mjs';
import { chargeMiss } from './crawler-miss-accounting.mjs';
import {
  getRetranslationBaseline,
  getRetranslationBaselineEntry,
  recordRetranslationBaseline,
  retranslationSourceHash,
} from './crawler-retranslation-baseline.mjs';
import { recordPreviousRunSlice } from './crawler-previous-run-slice.mjs';
import { isSpontaneousApplicationTitle } from './spontaneous-application.mjs';
import { recordSpontaneousJob } from './spontaneous-channels.mjs';

const DEFAULT_LOCALES = DEFAULT_JOB_LOCALES;

export function isUnsupportedSourceLang(sourceLang) {
  const normalized = String(sourceLang || '').trim().toLowerCase();
  return Boolean(normalized) && !DEFAULT_LOCALES.includes(normalized);
}

// A source language outside the four published locales cannot be copied into
// an indexed slot when translation is unavailable. Keep the deploy gate green
// with an honest, locale-specific generic label and leave the record flagged
// for the translation queue. These labels are deliberately not the source
// title, so an unmapped Romansh title never becomes a published source-copy.
const UNSUPPORTED_SOURCE_TITLE_FALLBACKS = Object.freeze({
  it: 'Posizione',
  en: 'Job opening',
  de: 'Stellenangebot',
  fr: "Offre d'emploi",
});

export function safeUnsupportedSourceTitle(locale) {
  const normalized = String(locale || '').trim().toLowerCase();
  return UNSUPPORTED_SOURCE_TITLE_FALLBACKS[normalized] || 'Job opening';
}

function sourceLanguageLabel(sourceLang) {
  return String(sourceLang || '').trim().toLowerCase() === 'rm'
    ? 'Romansh (Rumantsch)'
    : String(sourceLang || '').trim();
}

function translationOutcome(ctx) {
  return typeof ctx?.recordTranslationAttribution === 'function'
    ? { onAttribution: ctx.recordTranslationAttribution }
    : null;
}

function freeTranslateObserved(ctx, options) {
  const outcome = translationOutcome(ctx);
  return freeTranslateWithRetry({
    ...options,
    ...(outcome ? { _outcome: outcome } : {}),
  });
}

function freeTranslateObservedDetailed(ctx, options) {
  const outcome = translationOutcome(ctx);
  return freeTranslateWithRetryDetailed({
    ...options,
    ...(outcome ? { _outcome: outcome } : {}),
  });
}

/**
 * A title translation that introduces an offensive term the employer's title
 * does not carry ("Aiuto muratore" -> "Murder aid") is a failed translation,
 * not a title: it is dropped, so the caller falls back to the source-language
 * title instead of publishing an invented one (K7, scripts/lib/offensive-term-guard.mjs).
 */
function dropOffensiveTitleTranslation(translated, sourceText, targetLang) {
  if (!translated || typeof translated !== 'string') return translated;
  return introducesOffensiveTerm(translated, targetLang, sourceText) ? null : translated;
}

async function translateJobFieldWithFallback(args) {
  const result = await translateJobFieldWithFallbackUnguarded(args);
  return args.kind === 'title'
    ? dropOffensiveTitleTranslation(result, args.text, args.targetLang)
    : result;
}

async function translateJobFieldWithFallbackUnguarded({
  text,
  sourceLang,
  targetLang,
  kind,
  context = {},
  minChars = 0,
}) {
  if (isUnsupportedSourceLang(sourceLang)) {
    if (kind === 'title') {
      return aiTranslateJobTitleDCC({ title: text, locale: targetLang, sourceLang }, context);
    }
    return aiTranslateJobDescriptionDCC({
      description: text,
      locale: targetLang,
      sourceLang,
      minChars,
    }, context);
  }

  const local = await translateTextWithLocalPipeline({
    text,
    sourceLang,
    targetLang,
    kind,
    context,
    minChars,
  });
  if (local && (kind !== 'title' || hasUsableTitle(local))) return local;

  const translated = await freeTranslateObserved(context, {
    text,
    sourceLang,
    targetLang,
    // Forward the field kind so the glossary's broad single-word fallbacks
    // (/\borologio\b/→a ciclo, /\bclock\b/→cycle) stay title-only on this
    // cascade-fallback path too — otherwise a description body's legitimate
    // "orologio"/"clock" prose would be rewritten (#2330 item 2).
    fieldType: kind === 'title' ? 'title' : 'description',
    maxRetries: 2,
  });
  if (translated && (kind !== 'title' || hasUsableTitle(translated))) return translated;

  if (kind === 'title') {
    const heuristicTitle = heuristicTranslateJobTitle(String(text || ''), targetLang);
    if (hasUsableTitle(heuristicTitle) && normalize(heuristicTitle) !== normalize(text)) {
      return heuristicTitle;
    }
    // Do NOT fall back to source text — storing wrong-language content is worse than empty.
    return null;
  }
  return null;
}

export { normalize };

/**
 * Sanitize text produced by an AI model before storing it.
 *
 * AI models occasionally output:
 *   - C0 control characters (U+0001–U+001F) — especially ETX (U+0003) which
 *     appears as a garbled Unicode-escape artefact like "\u00034a" where the
 *     model was attempting to write an accented character (e.g. "à" U+00E0).
 *     When a C0 control char is followed by 1–2 hex digits, those trailing
 *     hex chars are the remnants of a broken escape sequence and must also be
 *     removed; keeping them leaves garbage like "contabilit4a" in the output.
 *   - Decomposed Unicode sequences that NFC canonicalisation can fix into their
 *     precomposed forms (e.g. "a" + combining grave → "à").
 *
 * Strategy:
 *   1. NFC-normalise — merges combining characters into precomposed forms.
 *   2. Strip C0 control chars (U+0001–U+001F, excluding \t U+0009, \n U+000A,
 *      \r U+000D) together with up to 2 immediately-following hex digits.
 *   3. Strip NUL (U+0000) and DEL (U+007F).
 *
 * After sanitisation the text may be slightly shorter/incomplete (e.g.
 * "contabilit" instead of "contabilità"), but the quality gate will detect the
 * incompleteness and queue the job for retranslation via the free cascade.
 */
export function sanitizeAiOutput(text) {
  if (!text) return text;
  let s = String(text);
  // Step 1 — NFC: "a\u0300" (a + combining grave) → "à"
  try { s = s.normalize('NFC'); } catch { /* older engines without normalize */ }
  // Step 2 — strip C0 control chars (+ up to 2 trailing hex artifact digits)
  s = s.replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f][0-9a-fA-F]{0,2}/g, '');
  // Step 3 — strip NUL and DEL
  s = s.replace(/[\u0000\u007f]/g, '');
  return s;
}

const GERMAN_SLUG_WORDS =
  /(?:^|-)(?:als|und|fur|oder|frau|mann|fach|stelle|lehrstelle|lehre|mitarbeiter|leiter|stellvertretend|verkauf|lernend|chauffeu|gartencenter|befristet|ablosen|disponentin|disponent|ladenleit|logistiker|projektleiter|elektroinstallateur|elektroplaner|unterhaltsfachmann|servicetechniker|immobilienberater|bauleiter|zeichner|fachrichtung|ingenieurbau|tunnelbau|tiefbau|innendienst|generalagentur|vorsorge|vermogen|wissenschaftlich|detailhandels|bekampfung|japankafer|lager)(?:-|$)/i;
const FRENCH_SLUG_WORDS =
  /(?:^|-)(?:apprentissage|gestionnaire|adjoint|auxiliaire|temporaire|vendeur|vendeuse|postes|vacants|gerante|gerant)(?:-|$)/i;
const FEDERAL_PLACEHOLDER_SLUG_RE =
  /(?:^|-)(?:eidgenossisches-departement|departement-federal|dipartimento-federale)(?:-|$)/i;

const GERMAN_TITLE_WORDS =
  /\b(?:als|und|fur|oder|lehre|lehrstelle|mitarbeiter|leiter|logistiker|projektleiter|elektroinstallateur|elektroplaner|unterhaltsfachmann|servicetechniker|immobilienberater|nachwuchskader|bauleiter|zeichner|fachrichtung|ingenieurbau|tunnelbau|tiefbau|innendienst|generalagentur|vorsorge|verm[öo]gen|wissenschaftlich|detailhandels|bek[äa]mpfung|japank[äa]fer|lager)\b/i;
const FRENCH_TITLE_WORDS =
  /\b(?:apprentissage|gestionnaire|adjoint|auxiliaire|temporaire|vendeur|vendeuse|gerante|gerant)\b/i;

/**
 * Canonicalize all gender-diversity trigraphs (and related bigraphs) to the single
 * form "m/w/d" BEFORE slugification.
 *
 * Swiss/DACH job titles use many interchangeable variants:
 *   (m/w/d)  German: männlich/weiblich/divers
 *   (w/m/d)  reordered German
 *   (m/f/d)  English/mixed
 *   (f/m/d)  reordered English
 *   (h/f/d)  French: homme/femme/divers
 *   (f/h/d)  reordered French
 *   (m/f/x), (f/m/x), (m/w/x)  'x' for non-binary
 *   (m/p/g)  Italian-ish variant occasionally seen in source feeds
 *   (m/w), (w/m), (m/f), (f/m), (h/f), (f/h)  bigraphs w/o 'divers'
 *   (l/w/d)  observed OCR/AI corruption of (m/w/d)
 *
 * The AI-translation pipeline non-deterministically flips between these forms
 * across runs, causing new slugs to be generated every build. Canonicalizing to
 * one form (m/w/d — the most common in CH) makes slugs stable regardless of
 * which variant the translator emits. The slug still retains the gender-inclusive
 * semantic marker, so no information is lost.
 *
 * Also handles parenthesised and bare forms: "(m/w/d)", "m/w/d", "M/W/D".
 * Idempotent — applying twice yields the same output.
 */
export function canonicalizeGenderTrigraph(text = '') {
  const s = String(text || '');
  if (!s) return s;
  // Bracketed trigraph/bigraph with optional spaces around slashes.
  // Matches any permutation of {m,w,f,h,l,p} with optional {d,x,g} suffix.
  const TRIGRAPH_RE = /[([]\s*([mwfhlp])\s*\/\s*([mwfhlp])(?:\s*\/\s*([dxg]))?\s*[)\]]/gi;
  // Bare trigraph/bigraph without brackets (standalone, bounded by non-letter).
  const BARE_RE = /(^|[\s\-–—|,./])([mwfhlp])\s*\/\s*([mwfhlp])(?:\s*\/\s*([dxg]))?(?=$|[\s\-–—|,./])/gi;
  // Canonicalize both forms to "(m/w/d)" (bracketed) or "m/w/d" (bare).
  return s
    .replace(TRIGRAPH_RE, '(m/w/d)')
    .replace(BARE_RE, '$1m/w/d');
}

/**
 * Collapse catastrophic N-gram repetition at the tail of a slug.
 *
 * Dedicated crawlers build slugs as `slugify(title + company + location)`. When
 * the AI-translated title already contains the company name or location (very
 * common for hotels/hospitality/manufacturing), the concatenation produces
 * duplicated segments. If the same job cycles through different title shapes,
 * previousSlugs accumulate forms like:
 *   "chef-de-projet-...-domat-ems-ems-chemie-ag-domat-ems-ems-chemie-ag-domat-ems"
 *
 * This helper detects sequences of tokens that repeat 2+ times CONSECUTIVELY
 * and collapses them to a single occurrence. Repetitions separated by distinct
 * tokens are NOT collapsed — that would be lossy (e.g. "...-ascona-...-sa-ascona"
 * where the same city appears inside the title and in the location suffix is
 * legitimate and informative).
 *
 * Algorithm: scan for n-gram sizes 1..5 and remove `(G-){k}G` (k≥1) where G is
 * the immediately-following n-gram. Run repeatedly until a fixed point.
 * Idempotent.
 */
export function dedupSlugSegmentRepeats(slug = '') {
  let s = String(slug || '').trim();
  if (!s || !s.includes('-')) return s;
  // Split into tokens; operate on token list, then rejoin.
  let tokens = s.split('-').filter(Boolean);
  if (tokens.length < 2) return tokens.join('-');
  let changed = true;
  let guard = 0;
  // Try ever-larger group sizes to catch the catastrophic N-repeat case
  // (e.g. domat-ems-ems-chemie-ag-domat-ems-ems-chemie-ag-domat-ems has
  // a repeating 5-gram of [domat, ems, ems, chemie, ag] followed by the
  // 2-gram [domat, ems]). Processing smaller groups first keeps the
  // collapse conservative.
  while (changed && guard < 12) {
    changed = false;
    guard += 1;
    for (let groupSize = 1; groupSize <= Math.min(5, Math.floor(tokens.length / 2)); groupSize += 1) {
      for (let start = 0; start + 2 * groupSize <= tokens.length; start += 1) {
        const group = tokens.slice(start, start + groupSize);
        let repeatEnd = start + groupSize;
        // Count how many consecutive copies of `group` follow
        while (repeatEnd + groupSize <= tokens.length) {
          const next = tokens.slice(repeatEnd, repeatEnd + groupSize);
          let eq = true;
          for (let k = 0; k < groupSize; k += 1) {
            if (next[k] !== group[k]) { eq = false; break; }
          }
          if (!eq) break;
          repeatEnd += groupSize;
        }
        const repeatCount = (repeatEnd - start) / groupSize;
        if (repeatCount >= 2) {
          tokens = [
            ...tokens.slice(0, start + groupSize),
            ...tokens.slice(repeatEnd),
          ];
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }
  return tokens.join('-');
}

export function slugifyLocalizedLabel(value = '') {
  const canonical = canonicalizeGenderTrigraph(value);
  const base = String(canonical || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 180);
  return dedupSlugSegmentRepeats(base);
}

/** Known company boilerplate fragments that leak into slugs when description text
 *  is accidentally included in the slug source. */
const SLUG_BOILERPLATE_RE = /permette-di-combinare-efficacemente|garantendo-alla-popolaz|visione-d-insieme-garantendo|approccio-locale-e-visione/;
function needsBoilerplateSlugRepair(slug = '') {
  return SLUG_BOILERPLATE_RE.test(String(slug || '').trim());
}

function needsItalianSlugRepair(slug = '') {
  const clean = String(slug || '').trim();
  if (!clean) return false;
  return GERMAN_SLUG_WORDS.test(clean) || FRENCH_SLUG_WORDS.test(clean);
}

function needsCanonicalCompanySlugRepair(slug = '', company = '') {
  const cleanSlug = String(slug || '').trim();
  if (!cleanSlug || !FEDERAL_PLACEHOLDER_SLUG_RE.test(cleanSlug)) return false;
  const companySlug = slugifyLocalizedLabel(company);
  if (!companySlug) return false;
  return !cleanSlug.includes(companySlug);
}

function normalizeRepairText(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function needsItalianTitleRepair(title = '') {
  const clean = normalizeRepairText(title);
  if (!clean) return false;
  return GERMAN_TITLE_WORDS.test(clean) || FRENCH_TITLE_WORDS.test(clean);
}

export function heuristicTranslateJobTitle(title = '', locale = 'it') {
  let out = String(title || '').trim();
  if (!out) return out;

  const dictionaries = {
    it: [
      // Romansh SRG/RTR role titles → Italian. These deterministic entries are
      // a deploy-safe fallback when the unsupported-source LLM rung is empty;
      // unknown Romansh titles remain queued for a real translation.
      [/\bRedactura\s*\/\s*Redactur\b/gi, 'Redattrice / Redattore'],
      [/\bRedactura\b/gi, 'Redattrice'],
      [/\bRedactur\b/gi, 'Redattore'],
      [/\bWissenschaftlich-technische\/r Mitarbeiter\/in\b/gi, 'Collaboratore/trice scientifico-tecnico/a'],
      [/\bDetailhandelsfachfrau\/-mann\b/gi, 'Impiegato/a del commercio al dettaglio'],
      [/\bDetailhandelsfachmann\/-frau\b/gi, 'Addetto/a al commercio al dettaglio'],
      [/\bDetailhandelsassistent\/in\b/gi, 'Assistente del commercio al dettaglio'],
      [/\bDetailhandelsassistent\/-in\b/gi, 'Assistente del commercio al dettaglio'],
      [/\bShift [Ll]eader\b/gi, 'Capo turno'],
      [/\bTeam [Ll]eader\b/gi, 'Capo squadra'],
      [/\bAuxiliaire de vente\b/gi, 'Assistente alle vendite'],
      [/\bVendeur secteur vert\b/gi, 'Venditore settore verde'],
      [/\bICT Developer CRM\b/gi, 'Sviluppatore/trice ICT CRM'],
      [/\bEntwickler(?:\/in|:in)?\s+(?:für|fur)\s+CRM(?:-|\s*)Systeme\b/gi, 'Sviluppatore/trice per sistemi CRM'],
      [/\b[eé]tudiant\/e\b/gi, 'studente/studentessa'],
      [/\bCDD d['']avril à juin\b/gi, 'contratto a termine da aprile a giugno'],
      [/\bEFZ\b/g, 'CFC'],
      [/\bEBA\b/g, 'AFP'],
      [/\bLebensmittel\b/gi, 'alimentari'],
      [/\bLernende(?:r|\/\-?r)?\s+Detailhandel\b/gi, 'Apprendista commercio al dettaglio'],
      [/\bLernende(?:r|\/\-?r)?\b/gi, 'Apprendista'],
      [/\bDetailhandel\b/gi, 'commercio al dettaglio'],
      [/\bNachwuchskader Verkauf\b/gi, 'Responsabile junior vendita'],
      [/\bMitarbeiter(?:\/in|:in)?\s+Verkauf\b/gi, 'Addetto/a alle vendite'],
      [/\bMitarbeiter(?:\/in|:in)?\s+Logistik\b/gi, 'Addetto/a alla logistica'],
      [/\bMitarbeiter(?:\/in|:in)?\s+Produktion\b/gi, 'Addetto/a alla produzione'],
      [/\bMitarbeiter(?:\/in|:in)?\b/gi, 'Collaboratore/trice'],
      [/\bVerkauf\b/gi, 'vendita'],
      [/\bSchichtleiter(?:\/in|:in)?\b/gi, 'Capo turno'],
      [/\bAssemblaggio\b/gi, 'assemblaggio'],
      [/\bImballaggio\b/gi, 'imballaggio'],
      [/\bCollaudo\b/gi, 'collaudo'],
      [/\bStrassentransportfachmann\/-frau\b/gi, 'Specialista in trasporti stradali'],
      [/\bLogistiker\/-in\b/gi, 'Impiegato/a in logistica'],
      [/\bLehre:\s*/gi, 'Apprendistato: '],
      [/\bein Projekt\b/gi, 'un progetto'],
      [/\bzur Bek[äa]mpfung\b/gi, 'per la lotta contro'],
      [/\bdes Japank[äa]fers\b/gi, 'il coleottero giapponese'],
      [/\bLager\b/gi, 'magazzino'],
      [/\bElektroplaner oder Elektroinstallateur(?:\/in|:in|\s+in)? in Zusatzlehre als Elektroplaner \/ Elektroinstallateur EFZ mit planerischer Erfahrung\b/gi, 'Progettista elettrico/a o installatore/trice elettrico/a in formazione complementare come progettista elettrico/a / installatore/trice elettrico/a EFZ con esperienza di pianificazione'],
      [/\bProjektleiter\/in Installationen oder Junior Projektleiter\/in\b/gi, 'Responsabile di progetto installazioni o Junior responsabile di progetto'],
      [/\bUnterhaltsfachmann\/frau,\s*Servicetechniker\/in\b/gi, 'Addetto/a manutenzione, Tecnico/a di servizio'],
      [/\bLehrstelle als\b/gi, 'Apprendistato come'],
      [/\bLehrstelle\b/gi, 'Apprendistato'],
      [/\bLehre als\b/gi, 'Apprendistato come'],
      [/\bLogistiker:in\b/gi, 'impiegata/impiegato in logistica'],
      [/\bDistribution gemischte Zustellung\b/gi, 'Distribuzione recapito misto'],
      [/\bBriefe und Pakete\b/gi, 'lettere e pacchi'],
      [/\bImmobilienberater\/in\b/gi, 'Consulente immobiliare'],
      [/\bg[ée]rante[- ]adjointe\s*\/\s*g[ée]rant[- ]adjoint\b/gi, 'Vicegerente / Gerente aggiunto/a'],
      [/\bvendeuse\s*\/\s*vendeur\b/gi, 'Venditrice / Venditore'],
      [/\bSenior Projektleiter:in Bauherrenunterstützung\b/gi, 'Responsabile di progetto senior supporto alla committenza'],
      [/\bProjektleiter:in Nationalstrassenbau\b/gi, 'Responsabile di progetto costruzione strade nazionali'],
      [/\bProjektleiter:in Bahnbau\b/gi, 'Responsabile di progetto costruzione ferroviaria'],
      [/\bProjektleiter:in Kunstbauten\b/gi, "Responsabile di progetto opere d'arte"],
      [/\bProjektingenieur:in Kunstbauten\b/gi, "Ingegnere/a di progetto opere d'arte"],
      [/\bZeichner:in Tiefbau \/ Kunstbau\b/gi, "Disegnatore/trice ingegneria civile / opere d'arte"],
      [/\bBauleiter:in\b/gi, 'Direttore/trice lavori'],
      [/\bZeichner:in\b/gi, 'Disegnatore/trice'],
      [/\bZeichner\/in\b/gi, 'Disegnatore/trice'],
      [/\bLeiter:in\b/gi, 'Responsabile'],
      [/\bLeiter\/in\b/gi, 'Responsabile'],
      [/\bLeiter\/-in\b/gi, 'Responsabile'],
      [/\bMitarbeiter:in\b/gi, 'Collaboratore/trice'],
      [/\bProjektleiter:in\b/gi, 'Responsabile di progetto'],
      [/\bProjektleiter\/in\b/gi, 'Responsabile di progetto'],
      [/\bJunior Projektleiter\/in\b/gi, 'Junior responsabile di progetto'],
      [/\bBauherrenunterstützung\b/gi, 'supporto alla committenza'],
      [/\bElektroinstallateur\b/gi, 'Installatore/trice elettrico/a'],
      [/\bElektroinstallateur\/in\b/gi, 'Installatore/trice elettrico/a'],
      [/\bElektroplaner\b/gi, 'Progettista elettrico/a'],
      [/\bZusatzlehre\b/gi, 'formazione complementare'],
      [/\bFachrichtung\b/gi, 'specializzazione'],
      [/\bIngenieurbau\b/gi, 'ingegneria civile'],
      [/\bTunnelbau\b/gi, 'costruzione gallerie'],
      [/\bTiefbau\b/gi, 'genio civile'],
      [/\bInnendienst\b/gi, 'servizio interno'],
      [/\bGeneralagentur\b/gi, 'agenzia generale'],
      [/\bVorsorge\b/gi, 'previdenza'],
      [/\bVerm[öo]gen\b/gi, 'patrimonio'],
      [/\bmit planerischer Erfahrung\b/gi, 'con esperienza di pianificazione'],
      [/\bmit Flair für\b/gi, 'con predisposizione per'],
      [/\bTelematik\b/gi, 'telematica'],
      [/\bUnterhaltsfachmann\/frau\b/gi, 'Addetto/a manutenzione'],
      [/\bServicetechniker\/in\b/gi, 'Tecnico/a di servizio'],
      [/\bInstallationen\b/gi, 'installazioni'],
      [/\bVendeuse\/vendeur\b/gi, 'Venditore/Venditrice'],
      [/\bAuxiliaire temporaire de caisse\b/gi, 'Addetto/a cassa temporaneo/a'],
      [/\bCDD d'avril à août\b/gi, 'contratto a termine da aprile ad agosto'],
      [/\bCDD d'avril à mai\b/gi, 'contratto a termine da aprile a maggio'],
      [/\bf\/h\/d\b/gi, 'f/m/d'],
      [/\bh\/f\/d\b/gi, 'f/m/d'],
      [/\bals\b/gi, 'come'],
      [/\boder\b/gi, 'o'],
      [/\bmit\b/gi, 'con'],
      [/\bfür\b/gi, 'per'],
      [/\bdie\b/gi, 'la'],
      [/\bund\b/gi, 'e'],
      // Guard against common mistranslations (loanwords that must NOT be translated literally)
      [/\bTechnical Lead\b/gi, 'Technical Lead'],
      [/\bTech Lead\b/gi, 'Tech Lead'],
      [/\bLead Developer\b/gi, 'Lead Developer'],
      [/\bLead Engineer\b/gi, 'Lead Engineer'],
      [/\bQuereinstieg\b/gi, 'Cambio carriera'],
      [/\bQuereinsteiger(?:\/in|:in)?\b/gi, 'Candidato/a in riqualificazione'],
      // English-source job titles → Italian (merged from shared-jobs-crawler)
      [/\bInternship Program\b/gi, 'Programma di stage'],
      [/\bIntern\b/gi, 'Tirocinante'],
      [/\bCoordinator\b/gi, 'Coordinatore'],
      [/\bSpecialist\b/gi, 'Specialista'],
      [/\bAnalyst\b/gi, 'Analista'],
      [/\bEngineer\b/gi, 'Ingegnere'],
      [/\bMaternity Cover\b/gi, 'Sostituzione maternità'],
      [/\bPaid Media\b/gi, 'Media a pagamento'],
      [/\bFull[\s-]?time\b/gi, 'Tempo pieno'],
      [/\bPart[\s-]?time\b/gi, 'Part-time'],
      [/\bDirector\b/gi, 'Direttore'],
      [/\bDeveloper\b/gi, 'Sviluppatore'],
      [/\bSoftware Developer\b/gi, 'Sviluppatore Software'],
      [/\bConsultant\b/gi, 'Consulente'],
      [/\bAdvisor\b/gi, 'Consulente'],
      [/\bAccountant\b/gi, 'Contabile'],
      [/\bSupervisor\b/gi, 'Supervisore'],
      [/\bOperator\b/gi, 'Operatore'],
      [/\bArchitect\b/gi, 'Architetto'],
      [/\bHead of\b/gi, 'Responsabile'],
      [/\bTeam Lead\b/gi, 'Capo Team'],
      [/\bHuman Resources\b/gi, 'Risorse Umane'],
      [/\bHR\b/g, 'Risorse Umane'],
      [/\bFinance\b/gi, 'Finanza'],
      [/\bSupply Chain\b/gi, 'Supply Chain'],
      [/\bLogistics\b/gi, 'Logistica'],
      [/\bCustomer Service\b/gi, 'Servizio Clienti'],
      [/\bResearch\b/gi, 'Ricerca'],
      [/\bTrainee\b/gi, 'Apprendista'],
      [/\bApprenticeship\b/gi, 'Apprendistato'],
    ],
    de: [
      // Romansh SRG/RTR role titles → German (see the Italian dictionary above).
      [/\bRedactura\s*\/\s*Redactur\b/gi, 'Redaktorin / Redaktor'],
      [/\bRedactura\b/gi, 'Redaktorin'],
      [/\bRedactur\b/gi, 'Redaktor'],
      // Italian job titles → German
      [/\bFresatore\b/gi, 'Fräser'],
      [/\bTornitore\b/gi, 'Dreher'],
      [/\bSmerigliatore\b/gi, 'Schleifer'],
      [/\bAssemblaggio\b/gi, 'Montage'],
      [/\bImballaggio\b/gi, 'Verpackung'],
      [/\bImballo\b/gi, 'Verpackung'],
      [/\bCollaudo\b/gi, 'Prüfung'],
      [/\bCapo turno\b/gi, 'Schichtleiter'],
      [/\bIngegnere\b/gi, 'Ingenieur'],
      [/\bTecnico\b/gi, 'Techniker'],
      [/\bResponsabile\b/gi, 'Verantwortlicher'],
      [/\bImpiegato\/a\b/gi, 'Angestellte/r'],
      [/\bImpiegato\b/gi, 'Angestellter'],
      [/\bAddetto\/a\b/gi, 'Mitarbeiter/in'],
      [/\bAddetto\b/gi, 'Mitarbeiter'],
      [/\bApprendista\b/gi, 'Lernende/r'],
      [/\bMagazzino\b/gi, 'Lager'],
      [/\bManutenzione\b/gi, 'Wartung'],
      [/\bProduzione\b/gi, 'Produktion'],
      [/\bLogistica\b/gi, 'Logistik'],
      [/\bVendita\b/gi, 'Verkauf'],
      [/\bGestione\b/gi, 'Verwaltung'],
      // Guard against common mistranslations
      [/\bTechnical Lead\b/gi, 'Technical Lead'],
      [/\bTech Lead\b/gi, 'Tech Lead'],
      [/\bLead Developer\b/gi, 'Lead Developer'],
      [/\bLead Engineer\b/gi, 'Lead Engineer'],
      // English-source job titles → German
      [/\bInternship Program\b/gi, 'Praktikumsprogramm'],
      [/\bIntern\b/gi, 'Praktikant'],
      [/\bCoordinator\b/gi, 'Koordinator'],
      [/\bSpecialist\b/gi, 'Spezialist'],
      [/\bAnalyst\b/gi, 'Analyst'],
      [/\bEngineer\b/gi, 'Ingenieur'],
      [/\bAssistant\b/gi, 'Assistent'],
      [/\bMaternity Cover\b/gi, 'Mutterschaftsvertretung'],
      [/\bFull[\s-]?time\b/gi, 'Vollzeit'],
      [/\bPart[\s-]?time\b/gi, 'Teilzeit'],
      [/\bDirector\b/gi, 'Direktor'],
      [/\bDeveloper\b/gi, 'Entwickler'],
      [/\bSoftware Developer\b/gi, 'Softwareentwickler'],
      [/\bConsultant\b/gi, 'Berater'],
      [/\bAdvisor\b/gi, 'Berater'],
      [/\bAccountant\b/gi, 'Buchhalter'],
      [/\bSupervisor\b/gi, 'Vorgesetzter'],
      [/\bTechnician\b/gi, 'Techniker'],
      [/\bHead of\b/gi, 'Leiter'],
      [/\bTeam Lead\b/gi, 'Teamleiter'],
      [/\bHuman Resources\b/gi, 'Personalwesen'],
      [/\bHR\b/g, 'Personalwesen'],
      [/\bFinance\b/gi, 'Finanzen'],
      [/\bSupply Chain\b/gi, 'Lieferkette'],
      [/\bLogistics\b/gi, 'Logistik'],
      [/\bCustomer Service\b/gi, 'Kundendienst'],
      [/\bQuality\b/gi, 'Qualität'],
      [/\bResearch\b/gi, 'Forschung'],
      [/\bTrainee\b/gi, 'Auszubildender'],
      [/\bApprenticeship\b/gi, 'Ausbildung'],
    ],
    en: [
      // Romansh SRG/RTR role titles → English (see the Italian dictionary above).
      [/\bRedactura\s*\/\s*Redactur\b/gi, 'Editor'],
      [/\bRedactura\b/gi, 'Editor'],
      [/\bRedactur\b/gi, 'Editor'],
      // Italian job titles → English
      [/\bFresatore\b/gi, 'Milling Operator'],
      [/\bTornitore\b/gi, 'Lathe Operator'],
      [/\bSmerigliatore\b/gi, 'Grinding Operator'],
      [/\bAssemblaggio\b/gi, 'Assembly'],
      [/\bImballaggio\b/gi, 'Packaging'],
      [/\bImballo\b/gi, 'Packaging'],
      [/\bCollaudo\b/gi, 'Testing'],
      [/\bCapo turno\b/gi, 'Shift Leader'],
      [/\bIngegnere\b/gi, 'Engineer'],
      [/\bTecnico\b/gi, 'Technician'],
      [/\bResponsabile\b/gi, 'Manager'],
      [/\bImpiegato\/a\b/gi, 'Employee'],
      [/\bImpiegato\b/gi, 'Employee'],
      [/\bAddetto\/a\b/gi, 'Associate'],
      [/\bAddetto\b/gi, 'Associate'],
      [/\bApprendista\b/gi, 'Apprentice'],
      [/\bMagazzino\b/gi, 'Warehouse'],
      [/\bManutenzione\b/gi, 'Maintenance'],
      [/\bProduzione\b/gi, 'Production'],
      [/\bLogistica\b/gi, 'Logistics'],
      [/\bVendita\b/gi, 'Sales'],
      [/\bGestione\b/gi, 'Management'],
      // German job titles → English
      [/\bLernende(?:r|\/\-?r)?\s+Detailhandel\b/gi, 'Retail Apprentice'],
      [/\bLernende(?:r|\/\-?r)?\b/gi, 'Apprentice'],
      [/\bDetailhandel\b/gi, 'Retail'],
      [/\bMitarbeiter(?:\/in)?\s+Verkauf\b/gi, 'Sales Associate'],
      [/\bSchichtleiter(?:\/in|:in)?\b/gi, 'Shift Leader'],
      [/\bVerkauf\b/gi, 'Sales'],
      [/\bMitarbeiter:in\b/gi, 'Associate'],
      [/\bProjektleiter:in\b/gi, 'Project Manager'],
      [/\bProjektleiter\/in\b/gi, 'Project Manager'],
      [/\bBauherrenunterstützung\b/gi, 'Client Support'],
      [/\bElektroinstallateur\/in\b/gi, 'Electrical Installer'],
      [/\bElektroplaner\b/gi, 'Electrical Planner'],
      [/\bZusatzlehre\b/gi, 'Additional Apprenticeship'],
      [/\bTelematik\b/gi, 'Telematics'],
      [/\bUnterhaltsfachmann\/frau\b/gi, 'Maintenance Specialist'],
      [/\bServicetechniker\/in\b/gi, 'Service Technician'],
      [/\bVendeuse\/vendeur\b/gi, 'Salesperson'],
      [/\bAuxiliaire temporaire de caisse\b/gi, 'Temporary Cashier Assistant'],
      [/\bCDD d'avril à août\b/gi, 'fixed-term contract from April to August'],
      [/\bCDD d'avril à mai\b/gi, 'fixed-term contract from April to May'],
    ],
    fr: [
      // Romansh SRG/RTR role titles → French (see the Italian dictionary above).
      [/\bRedactura\s*\/\s*Redactur\b/gi, 'Rédactrice / Rédacteur'],
      [/\bRedactura\b/gi, 'Rédactrice'],
      [/\bRedactur\b/gi, 'Rédacteur'],
      // Guard against common mistranslations
      [/\bTechnical Lead\b/gi, 'Responsable technique'],
      [/\bTech Lead\b/gi, 'Responsable technique'],
      [/\bLead Developer\b/gi, 'Lead Developer'],
      [/\bLead Engineer\b/gi, 'Lead Engineer'],
      // Italian job titles → French
      [/\bFresatore\b/gi, 'Fraiseur'],
      [/\bTornitore\b/gi, 'Tourneur'],
      [/\bSmerigliatore\b/gi, 'Rectifieur'],
      [/\bAssemblaggio\b/gi, 'Assemblage'],
      [/\bImballaggio\b/gi, 'Emballage'],
      [/\bImballo\b/gi, 'Emballage'],
      [/\bCollaudo\b/gi, 'Essai'],
      [/\bCapo turno\b/gi, "Chef d'équipe"],
      [/\bIngegnere\b/gi, 'Ingénieur'],
      [/\bTecnico\b/gi, 'Technicien'],
      [/\bResponsabile\b/gi, 'Responsable'],
      [/\bImpiegato\/a\b/gi, 'Employé/e'],
      [/\bImpiegato\b/gi, 'Employé'],
      [/\bAddetto\/a\b/gi, 'Préposé/e'],
      [/\bAddetto\b/gi, 'Préposé'],
      [/\bApprendista\b/gi, 'Apprenti/e'],
      [/\bMagazzino\b/gi, 'Entrepôt'],
      [/\bManutenzione\b/gi, 'Maintenance'],
      [/\bProduzione\b/gi, 'Production'],
      [/\bLogistica\b/gi, 'Logistique'],
      [/\bVendita\b/gi, 'Vente'],
      [/\bGestione\b/gi, 'Gestion'],
      // German job titles → French
      [/\bLernende(?:r|\/\-?r)?\s+Detailhandel\b/gi, 'Apprenti/e commerce de détail'],
      [/\bLernende(?:r|\/\-?r)?\b/gi, 'Apprenti/e'],
      [/\bDetailhandel\b/gi, 'commerce de détail'],
      [/\bMitarbeiter(?:\/in)?\s+Verkauf\b/gi, 'Vendeur/se'],
      [/\bSchichtleiter(?:\/in|:in)?\b/gi, "Chef d'équipe"],
      [/\bVerkauf\b/gi, 'Vente'],
      [/\bMitarbeiter:in\b/gi, 'Collaborateur/trice'],
      [/\bProjektleiter:in\b/gi, 'Chef de projet'],
      [/\bProjektleiter\/in\b/gi, 'Chef de projet'],
      [/\bBauherrenunterstützung\b/gi, "assistance à la maîtrise d'ouvrage"],
      [/\bElektroinstallateur\/in\b/gi, 'Installateur/trice électricien/ne'],
      [/\bElektroplaner\b/gi, 'Planificateur/trice électrique'],
      [/\bZusatzlehre\b/gi, 'formation complémentaire'],
      [/\bTelematik\b/gi, 'télématique'],
      [/\bUnterhaltsfachmann\/frau\b/gi, 'Spécialiste maintenance'],
      [/\bServicetechniker\/in\b/gi, 'Technicien/ne de service'],
      [/\bVendeuse\/vendeur\b/gi, 'Vendeur/Vendeuse'],
      [/\bAuxiliaire temporaire de caisse\b/gi, 'Auxiliaire temporaire de caisse'],
      // English-source job titles → French (merged from shared-jobs-crawler)
      [/\bInternship Program\b/gi, 'Programme de stage'],
      [/\bIntern\b/gi, 'Stagiaire'],
      [/\bCoordinator\b/gi, 'Coordinateur'],
      [/\bSpecialist\b/gi, 'Spécialiste'],
      [/\bAnalyst\b/gi, 'Analyste'],
      [/\bEngineer\b/gi, 'Ingénieur'],
      [/\bAssistant\b/gi, 'Assistant'],
      [/\bMaternity Cover\b/gi, 'Remplacement maternité'],
      [/\bPaid Media\b/gi, 'Médias payants'],
      [/\bFull[\s-]?time\b/gi, 'Temps plein'],
      [/\bPart[\s-]?time\b/gi, 'Temps partiel'],
      [/\bDirector\b/gi, 'Directeur'],
      [/\bDeveloper\b/gi, 'Développeur'],
      [/\bSoftware Developer\b/gi, 'Développeur logiciel'],
      [/\bConsultant\b/gi, 'Consultant'],
      [/\bAdvisor\b/gi, 'Conseiller'],
      [/\bAccountant\b/gi, 'Comptable'],
      [/\bSupervisor\b/gi, 'Superviseur'],
      [/\bTechnician\b/gi, 'Technicien'],
      [/\bOperator\b/gi, 'Opérateur'],
      [/\bArchitect\b/gi, 'Architecte'],
      [/\bHead of\b/gi, 'Responsable'],
      [/\bTeam Lead\b/gi, "Chef d'équipe"],
      [/\bHuman Resources\b/gi, 'Ressources Humaines'],
      [/\bHR\b/g, 'Ressources Humaines'],
      [/\bFinance\b/gi, 'Finance'],
      [/\bSupply Chain\b/gi, "Chaîne d'approvisionnement"],
      [/\bLogistics\b/gi, 'Logistique'],
      [/\bCustomer Service\b/gi, 'Service Client'],
      [/\bQuality\b/gi, 'Qualité'],
      [/\bResearch\b/gi, 'Recherche'],
      [/\bTrainee\b/gi, 'Apprenti'],
      [/\bApprenticeship\b/gi, 'Apprentissage'],
    ],
  };

  for (const [pattern, replacement] of (dictionaries[locale] || [])) {
    out = out.replace(pattern, replacement);
  }

  return out
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([-/])/g, ' $1')
    .replace(/([-/])\s+/g, '$1 ')
    .trim();
}

/**
 * Fill missing published title slots when the source language is not one of
 * the four site locales. The local MT lane has no Romansh model, while the
 * title repair lane historically admitted only non-empty slots; a source-only
 * record could therefore pass through both lanes without a writer ever seeing
 * its empty targets.
 *
 * Only explicit, quality-reviewed heuristic mappings are accepted here. An
 * unknown unsupported-source title stays empty and remains blocking rather than
 * receiving a generic or source-language placeholder.
 *
 * @param {object} job mutates the passed job in place
 * @param {string[]} [locales] published locale keys to fill
 * @returns {{ changed: boolean, filled: number }}
 */
export function fillUnsupportedSourceTitleSlots(job, locales = DEFAULT_LOCALES) {
  const sourceLang = normalizeJobLocale(job?.sourceLang);
  if (!isUnsupportedSourceLang(sourceLang)) return { changed: false, filled: 0 };

  const sourceTitle = sourceLocaleTextForTranslation(
    { ...job, sourceLang },
    'title',
    MIN_TITLE_CHARS,
  );
  if (!hasUsableTitle(sourceTitle)) return { changed: false, filled: 0 };

  const titleByLocale = job.titleByLocale && typeof job.titleByLocale === 'object'
    ? job.titleByLocale
    : (job.titleByLocale = {});
  let filled = 0;
  for (const locale of locales) {
    if (locale === sourceLang) continue;
    const existing = String(titleByLocale[locale] || '').trim();
    if (hasUsableTitle(existing)) continue;

    const translated = heuristicTranslateJobTitle(sourceTitle, locale);
    if (!hasUsableTitle(translated)
      || translated.toLowerCase() === sourceTitle.toLowerCase()
      || isLowQualityLocalizedTitle(translated)) continue;

    titleByLocale[locale] = translated;
    filled += 1;
  }
  return { changed: filled > 0, filled };
}

/**
 * Detect if a description contains code/script artifacts instead of real content.
 * Returns { isCode: boolean, reason: string } if code detected.
 */
const CODE_PATTERNS = [
  { re: /\bvar\s+\w+\s*=\s*(?:new\s|['"\[\{])/i, label: 'JavaScript variable declaration' },
  { re: /\bfunction\s*\w*\s*\([^)]*\)\s*\{/i, label: 'JavaScript function' },
  { re: /\bdocument\.(getElementById|querySelector|cookie|write)/i, label: 'DOM API call' },
  { re: /\bwindow\.(location|addEventListener|onload)/i, label: 'window API call' },
  { re: /background-image:\s*url\(/i, label: 'CSS background-image' },
  { re: /\{[\s\S]{0,20}display\s*:\s*(none|block|flex|inline)/i, label: 'CSS display rule' },
  { re: /\bimport\s+\{[^}]+\}\s+from\s+['"]/i, label: 'JS import statement' },
  { re: /\bconsole\.(log|warn|error)\s*\(/i, label: 'console.log' },
  { re: /\$\(\s*['"][#.]/i, label: 'jQuery selector' },
  { re: /\.addEventListener\s*\(\s*['"]/i, label: 'addEventListener' },
  { re: /\bnew\s+(Array|Object|Date|Map|Set)\s*\(/i, label: 'JS constructor' },
  { re: /<\/?(script|style|noscript)[\s>]/i, label: 'HTML script/style tag' },
];

export function detectCodeInDescription(description = '') {
  const text = String(description || '');
  if (text.length < 50) return { isCode: false, reason: '' };

  const matches = [];
  for (const { re, label } of CODE_PATTERNS) {
    if (re.test(text)) matches.push(label);
  }

  // Threshold: 2+ code patterns = definitely code contamination
  if (matches.length >= 2) {
    return { isCode: true, reason: `Code detected: ${matches.join(', ')}` };
  }
  return { isCode: false, reason: '' };
}

export function detectLang(text = '', fallback = 'it') {
  return detectLanguage(text, fallback);
}

// Company paragraphs this module used to append to thin postings — written by
// us, never published by the employer. Nothing adds them any more (issue
// 5253: a posting publishes only its source text; one without text takes the
// thin-source path of validateDedicatedLocaleCoverage). The table stays only
// so that dropCompanyBoilerplateFossils can remove them, with their
// "## title / **company** — place" header, from jobs stored before that.
const COMPANY_BOILERPLATE_IT = {
  'PEMSA': `PEMSA è da oltre 30 anni un punto di riferimento nel mercato svizzero per il reclutamento e la gestione di professionisti qualificati nei settori della costruzione, impiantistica, elettrotecnica e meccanica industriale. Offriamo contratti fissi e temporanei, con la sicurezza di un partner stabile e la flessibilità che cerchi.\n\nVantaggi: consulenza personalizzata, accesso a cantieri di prestigio in tutta la Svizzera, supporto amministrativo completo, retribuzione competitiva e opportunità di formazione continua.`,
  'ReleWant': `ReleWant è una società di consulenza IT con sede in Ticino, specializzata in soluzioni informatiche innovative per il settore bancario e finanziario. Offriamo servizi di consulenza, sviluppo software e gestione di progetti IT complessi per le principali istituzioni finanziarie in Svizzera.\n\nOffriamo un ambiente di lavoro stimolante, progetti sfidanti nel settore fintech, formazione continua, flessibilità lavorativa e condizioni d'impiego competitive.`,
  'Lombardi Group': `Lombardi Group è una società di ingegneria svizzera di primo piano con sede a Minusio (Ticino), attiva nella progettazione di grandi opere infrastrutturali: tunnel, dighe, centrali idroelettriche, ponti e edifici complessi. Con oltre 700 collaboratori e progetti in tutto il mondo, offriamo un ambiente multidisciplinare e internazionale.\n\nVantaggi: progetti di grande scala, team multiculturale, formazione specialistica, condizioni d'impiego competitive e possibilità di crescita professionale.`,
  'MTIC Group': `MTIC Group è un gruppo internazionale attivo nel settore delle certificazioni, ispezioni e prove tecniche. Con sede principale a Lugano Paradiso, operiamo in settori come energia, industria, trasporti e costruzioni, garantendo qualità e sicurezza attraverso standard internazionali.\n\nOffriamo un ambiente professionale stimolante, progetti diversificati, formazione continua e possibilità di carriera in un contesto internazionale.`,
  'Convit Holding GmbH': `Convit Holding GmbH è una società attiva nella consulenza finanziaria e previdenziale in Svizzera. Operiamo nel settore della previdenza professionale (2° pilastro) e previdenza privata (3° pilastro), offrendo consulenza personalizzata ai clienti.\n\nOffriamo formazione completa per nuovi ingressi, un sistema retributivo attrattivo con possibilità di guadagno elevato, flessibilità lavorativa e concrete possibilità di sviluppo professionale.`,
  'Centiel': `Centiel è un'azienda svizzera specializzata nella progettazione e produzione di sistemi di alimentazione ininterrotta (UPS) ad alta efficienza. Con sede in Ticino, sviluppiamo soluzioni tecnologiche all'avanguardia per data center, ospedali, infrastrutture critiche e industria.\n\nOffriamo un ambiente innovativo, progetti tecnologici sfidanti e condizioni d'impiego competitive.`,
  'Boggi Milano': `Boggi Milano è un brand italiano di moda maschile di alta qualità, presente con oltre 200 negozi in tutto il mondo. Proponiamo collezioni che uniscono design italiano, tessuti pregiati e vestibilità contemporanea per l'uomo moderno.\n\nOffriamo un ambiente dinamico nel settore fashion retail, formazione specialistica, sconti dipendenti e concrete opportunità di crescita professionale in un brand in espansione.`,
  'Stollwerck GmbH': `Stollwerck GmbH è un'azienda leader nella produzione di cioccolato e dolciumi, parte del gruppo Baronie. Produciamo marchi iconici come Stollwerck, Sarotti e Alpia, distribuiti in tutta Europa.\n\nOffriamo un ambiente internazionale, progetti stimolanti nel settore FMCG e condizioni d'impiego competitive.`,
  'USI – Università della Svizzera italiana': `L'Università della Svizzera italiana (USI) è un'università pubblica svizzera con campus a Lugano e Mendrisio. Offriamo formazione e ricerca d'eccellenza nelle aree di comunicazione, economia, informatica, scienze biomediche e architettura.\n\nVantaggi: ambiente accademico internazionale, ricerca all'avanguardia, campus moderno e condizioni d'impiego secondo gli standard universitari svizzeri.`,
  'Denner SA': `Denner SA è uno dei principali discount alimentari della Svizzera, con oltre 800 filiali. Parte del gruppo Migros, offriamo prodotti di qualità a prezzi convenienti.\n\nOffriamo un ambiente di lavoro dinamico nel settore retail, formazione continua, sconti dipendenti e concrete opportunità di carriera.`,
  'Amministrazione Cantonale Ticino': `L'Amministrazione Cantonale del Cantone Ticino è il principale datore di lavoro pubblico del cantone. Offriamo posizioni in tutti i settori dell'amministrazione pubblica con condizioni d'impiego stabili e competitive.\n\nVantaggi: stabilità lavorativa, orari regolari, formazione continua, previdenza professionale vantaggiosa e possibilità di crescita all'interno dell'amministrazione.`,
  'AGIE Charmilles SA': `AGIE Charmilles SA, parte di GF Machining Solutions e del gruppo Georg Fischer, sviluppa macchine utensili di alta precisione per elettroerosione, fresatura, laser e additive manufacturing. La sede di Losone rappresenta un polo tecnologico di riferimento per il Ticino industriale.\n\nOffriamo un ambiente internazionale, progetti ad alto contenuto tecnico, collaborazione con team di engineering specializzati e concrete opportunità di crescita professionale.`,
  'AFRY': `AFRY è una multinazionale europea dell'ingegneria, progettazione e consulenza, attiva in infrastrutture, energia, industria, telecomunicazioni e sostenibilità. In Svizzera opera su progetti complessi per mobilità, opere civili, impianti tecnici e transizione energetica.\n\nOffriamo un contesto tecnico multidisciplinare, clienti di primo piano, formazione continua e percorsi di crescita in un'organizzazione internazionale con forte presenza locale.`,
  'Manor AG': `Manor AG è una delle principali catene di grandi magazzini in Svizzera, con attività nei settori moda, beauty, casa, food e ristorazione Manora. Le sedi ticinesi offrono ruoli operativi e commerciali in contesti retail dinamici e orientati al servizio.\n\nOffriamo formazione sul posto, benefit aziendali, opportunità di sviluppo interno e un ambiente di lavoro strutturato a diretto contatto con la clientela.`,
  'VOLG': `VOLG è il marchio di prossimità della cooperativa fenaco, specializzato nei negozi di paese e nei piccoli punti vendita della Svizzera. Il lavoro combina servizio al cliente, gestione della merce, supporto operativo e forte autonomia sul punto vendita.\n\nOffriamo un ambiente familiare, formazione pratica, benefit dipendenti, sostegno ai percorsi di apprendistato e concrete possibilità di crescita nel commercio al dettaglio.`,
  'MKS PAMP': `MKS PAMP è un gruppo internazionale attivo nella raffinazione e trasformazione di metalli preziosi, con una presenza strategica a Castel San Pietro. Le posizioni aperte coprono operation, manutenzione, sicurezza, controllo e ruoli tecnici ad alto contenuto industriale.\n\nOffriamo un contesto produttivo avanzato, standard elevati di qualità e sicurezza, processi strutturati e opportunità di sviluppo in una realtà industriale globale.`,
  'Grand Hotel Kronenhof': `Il Grand Hotel Kronenhof di Pontresina è uno degli hotel di lusso più prestigiosi dell'Engadina, con ruoli in hotellerie, ristorazione, spa e servizi al cliente. La struttura opera in un contesto premium, internazionale e fortemente orientato alla qualità del servizio.\n\nOffriamo un ambiente professionale di alto livello, benefit per il personale, possibilità di crescita stagionale e pluriennale e un'esperienza formativa solida nell'ospitalità svizzera.`,
  'Kulm Hotel St. Moritz': `Il Kulm Hotel St. Moritz è una struttura iconica dell'Engadina, con opportunità in ristorazione, front office, housekeeping, eventi e guest experience. Il lavoro si svolge in un contesto internazionale, premium e ad alta intensità di servizio.\n\nOffriamo formazione continua, benefit per il personale, contatto con una clientela internazionale e concrete opportunità di crescita nel settore alberghiero svizzero di fascia alta.`,
  'Ticino Premium Properties SA': `Ticino Premium Properties SA è la realtà Engel & Völkers attiva nel mercato immobiliare di pregio in Ticino, con consulenza su compravendita, locazione e valorizzazione di proprietà residenziali e d'investimento. Il team opera in un contesto premium, orientato alla relazione con il cliente e alla qualità dell'esperienza consulenziale.\n\nOffriamo un ambiente internazionale, formazione sul brand, strumenti commerciali strutturati e concrete opportunità di crescita nel real estate di fascia alta.`,
  'A++ Group': `A++ Group è uno studio di architettura, design e sostenibilità con sede a Massagno (Ticino), specializzato in progettazione architettonica, pianificazione urbana, consulenza immobiliare e soluzioni sostenibili. Lo studio opera su progetti residenziali, commerciali e di riqualificazione nel contesto svizzero e internazionale.\n\nOffriamo un ambiente creativo e multidisciplinare, progetti di design innovativi, collaborazione con professionisti qualificati e concrete opportunità di crescita professionale nel settore dell'architettura e della sostenibilità.`,
};

/**
 * The legacy IT company paragraph for a company, or null. Used only to
 * recognise the stored fossils (see COMPANY_BOILERPLATE_IT).
 */
export function getCompanyBoilerplateIT(company = '') {
  company = String(company || '').trim();
  // An empty name is contained in every key: it must match none of them.
  if (!company) return null;
  for (const [key, text] of Object.entries(COMPANY_BOILERPLATE_IT)) {
    if (company === key || company.includes(key) || key.includes(company)) return text;
  }
  return null;
}

/**
 * Detect whether a description is a known placeholder (not actual job content).
 * Returns true if the text is a short boilerplate template that should be cleared.
 * Patterns: recruiter portal notices, "full description available at", etc.
 */
/**
 * True if the title/description points to a Swiss compulsory civil-service
 * (Zivildienst / "Zivi") position rather than a regular job opening.
 *
 * Zivi positions are reserved for Swiss conscripts performing alternative
 * service in lieu of military duty — they require Swiss citizenship and a
 * conscription waiver, so they are never accessible to cross-border workers.
 * Their listings are also typically thin (a few lines describing the
 * placement type), which tends to trip the boilerplate guard when present
 * alongside only one or two real openings.
 */
export function isCivilServiceListing(title = '', description = '') {
  const haystack = `${String(title || '')}\n${String(description || '')}`.toLowerCase();
  // German: Zivi / Zivildienst / Zivildienstleistender
  // Italian / French: servizio civile / service civil
  // Be specific enough to avoid false positives on legitimate roles
  // (Civilingenieur, Civicare, etc.).
  return /\b(zivi|zivildienst(?:leistend(?:er|e))?|servizio civile|service civil)\b/i.test(haystack);
}

export function isPlaceholderDescription(text = '') {
  const clean = String(text || '').trim();
  if (!clean || clean.length >= 500) return false; // Long texts likely have real content
  const PLACEHOLDER_PATTERNS = [
    /la descrizione completa[^\n]{0,60}(portale|societ|sito)/i,
    /full (job )?description (is )?available (at|on)/i,
    /vollst[äa]ndige (stellen)?beschreibung[^\n]{0,50}(portal|website|webseite)/i,
    /description complète[^\n]{0,60}(disponible|portail)/i,
    /pubblica questa opportunit[aà] nel suo portale/i,
    /per candidature e informazioni visita(re)? il sito/i,
  ];
  return PLACEHOLDER_PATTERNS.some(re => re.test(clean));
}

// Whitespace of a stored fossil: later passes re-flowed some of them into
// bullets ("…industriale. \n• Offriamo contratti…"), so a run of spaces,
// newlines and bullet markers all count as one gap.
const FOSSIL_GAP_RE_SOURCE = String.raw`(?:[\s•·▪◦]|-(?=\s))+`;

const COMPANY_BOILERPLATE_FOSSIL_RES = Object.values(COMPANY_BOILERPLATE_IT).map((text) => new RegExp(
  text
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]"))
    .join(FOSSIL_GAP_RE_SOURCE),
  'g',
));

// "## <title>\n\n**<company>** — <place> (<canton>)" — the header the same
// enrichment put above the posting text.
const COMPANY_BOILERPLATE_HEADER_RE = /^##[^\n]*\n\s*\*\*([^*\n]+)\*\*[ \t]*—[^\n]*(?:\n+|$)/;

function hasCompanyBoilerplateParagraph(value) {
  if (typeof value !== 'string') return false;
  return COMPANY_BOILERPLATE_FOSSIL_RES.some((re) => {
    re.lastIndex = 0;
    return re.test(value);
  });
}

function stripCompanyBoilerplateFossil(value) {
  let text = String(value);
  let paragraph = false;
  for (const re of COMPANY_BOILERPLATE_FOSSIL_RES) {
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    re.lastIndex = 0;
    text = text.replace(re, '\n\n');
    paragraph = true;
  }
  let header = false;
  const headerMatch = text.trimStart().match(COMPANY_BOILERPLATE_HEADER_RE);
  if (headerMatch && getCompanyBoilerplateIT(headerMatch[1])) {
    text = text.trimStart().slice(headerMatch[0].length);
    header = true;
  }
  if (!paragraph && !header) return null;
  return {
    text: text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
    paragraph,
    header,
  };
}

/**
 * Remove, from a stored job, the company paragraph and the
 * "## title / **company** — place" header that hardenJobLocaleFields (below
 * 300 characters of Italian text) and ensureMinimumDescriptionWordCount
 * (below 50 words) used to add (issue 5253). The
 * locale-preserving merge keeps a stored slot across crawls, so without this
 * the text we wrote would outlive the code that wrote it.
 *
 * Only a job that still carries one of the paragraphs somewhere is touched:
 * a header of the same shape without it is another runner's own format
 * (relewant writes one), not this fossil.
 *
 * - `description` and every slot lose the paragraph and the header; what the
 *   source published stays.
 * - A slot left empty is dropped.
 * - A non-Italian slot that carries the header but not the Italian paragraph
 *   is a translation of the padded text: dropped, the job re-translates.
 * - When the source-language slot itself was padded, every other slot was
 *   translated from the padded text: those are dropped too.
 * - A slot that is only a copy of a source in another language keeps the copy
 *   as a placeholder and flags the job for retranslation (the same rule as
 *   the rest of hardenJobLocaleFields).
 *
 * Mutates the job; returns true when it changed.
 */
export function dropCompanyBoilerplateFossils(job) {
  if (!job || typeof job !== 'object') return false;
  const slots = job.descriptionByLocale && typeof job.descriptionByLocale === 'object'
    ? Object.values(job.descriptionByLocale)
    : [];
  if (![job.description, ...slots].some(hasCompanyBoilerplateParagraph)) return false;
  let changed = false;
  const descriptionFossil = typeof job.description === 'string'
    ? stripCompanyBoilerplateFossil(job.description)
    : null;
  if (descriptionFossil) {
    job.description = descriptionFossil.text;
    changed = true;
  }
  const byLocale = job.descriptionByLocale;
  if (!byLocale || typeof byLocale !== 'object') return changed;

  const sourceLang = String(job.sourceLang || '').trim();
  let sourceSlotPadded = false;
  for (const locale of Object.keys(byLocale)) {
    if (typeof byLocale[locale] !== 'string') continue;
    const fossil = stripCompanyBoilerplateFossil(byLocale[locale]);
    if (!fossil) continue;
    changed = true;
    if (locale === sourceLang && fossil.paragraph) sourceSlotPadded = true;
    const translatedFossil = fossil.header && !fossil.paragraph && locale !== 'it';
    if (translatedFossil || !fossil.text) {
      delete byLocale[locale];
      if (locale !== sourceLang) job.needsRetranslation = true;
      continue;
    }
    byLocale[locale] = fossil.text;
  }

  if (sourceSlotPadded) {
    for (const locale of Object.keys(byLocale)) {
      if (locale === sourceLang) continue;
      delete byLocale[locale];
      job.needsRetranslation = true;
    }
  }

  if (changed && sourceLang) {
    const sourceText = normalizeSpace(byLocale[sourceLang] || job.description || '');
    for (const [locale, value] of Object.entries(byLocale)) {
      if (locale === sourceLang || typeof value !== 'string') continue;
      if (sourceText && isDescriptionSourceCopy(value, sourceText)) job.needsRetranslation = true;
    }
  }
  return changed;
}

/**
 * Copy the Italian slot into the legacy `description` field when it has more
 * words. It no longer pads anything: below `_minWords` it used to append a
 * company paragraph the source never published (issue 5253); a posting
 * without enough text now takes the thin-source path of
 * validateDedicatedLocaleCoverage. Name, signature and return value stay for
 * the runners that still call it: the return value was the number of padded
 * jobs, which gated their write of the stored file, and is now always 0 so
 * that the copy above never becomes a new write path. Mutates in place.
 */
export function ensureMinimumDescriptionWordCount(jobs, _minWords = 50) {
  const wordCount = (str) => String(str || '').replace(/<[^>]*>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  for (const j of jobs) {
    const itDesc = String(j.descriptionByLocale?.it || '').trim();
    if (itDesc && wordCount(itDesc) > wordCount(j.description)) {
      j.description = itDesc;
    }
  }
  return 0;
}

export function deriveLocalizedSlug(job, locale) {
  const explicit = String(job?.slugByLocale?.[locale] || '').trim();
  if (explicit) return explicit;
  return String(job?.slug || '').trim();
}

const COOP_GROUP_APPRENTICESHIP_SLUG_RE =
  /^detailhandelsfachfrau-mann-efz-gestalten-von-einkaufserlebnissen-(coop|jumbo|interdiscount)-grigioni(?:-\d+)?$/i;
const COOP_GROUP_APPRENTICESHIP_IT_TITLE =
  'Specialista del commercio al dettaglio AFC "Creazione di esperienze di acquisto"';

function getCoopGroupItalianApprenticeshipSlug(job = {}) {
  const candidates = [
    String(job?.slugByLocale?.it || '').trim(),
    String(job?.slug || '').trim(),
    String(job?.slugByLocale?.de || '').trim(),
    String(job?.slugByLocale?.en || '').trim(),
  ];
  for (const candidate of candidates) {
    const match = candidate.match(COOP_GROUP_APPRENTICESHIP_SLUG_RE);
    if (match) {
      return `specialista-del-commercio-al-dettaglio-afc-creazione-di-esperienze-di-acquisto-${match[1].toLowerCase()}-grigioni`;
    }
  }
  return '';
}

const THIN_SOURCE_UI_NOISE_RE =
  /(stampa|dillo a un amico|tell a friend|segnalazione|report|you applied to this job|sei iscritto\/a a questo annuncio|verifica la tua compatibilit|verify your compatibility|powered by|invia|envoyer|send)/i;

const THIN_SOURCE_METADATA_LINE_RE =
  /^(luogo di lavoro|work location|settore|sector|ruolo|role|data di scadenza|expiry date|data ultimo aggiornamento|date of last update)\s*:/i;

function classifyThinSource(job, minSourceDescriptionCharsForHardValidation) {
  let source = String(job?.description || '').trim();
  if (!source && job && typeof job.descriptionByLocale === 'object' && job.descriptionByLocale) {
    // The legacy top-level `description` scratch field can be empty by the
    // time this guard runs — AI localization (enrichJobLocalesDCC) writes its
    // output into descriptionByLocale and does not always keep description in
    // sync. Without this fallback, a fully-localized job with real content is
    // indistinguishable from a genuine parser break (empty everywhere), and
    // gets quarantined out of the dataset every run (issue #3797: Bucherer's
    // 3 real jobs were wiped to zero on every crawl because of exactly this).
    const byLocale = job.descriptionByLocale;
    const sourceLangText = job.sourceLang ? String(byLocale[job.sourceLang] || '').trim() : '';
    source = sourceLangText || Object.values(byLocale).map((v) => String(v || '').trim()).find(Boolean) || '';
  }
  const sourceLen = source.length;
  const reasons = [];
  if (sourceLen === 0) reasons.push('empty_source_description');
  if (sourceLen > 0 && THIN_SOURCE_UI_NOISE_RE.test(source)) reasons.push('ui_noise_in_source_description');

  const lines = source
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > 0 && lines.every((line) => THIN_SOURCE_METADATA_LINE_RE.test(line))) {
    reasons.push('metadata_only_source_description');
  }

  const suspicious =
    reasons.length > 0 ||
    (sourceLen > 0 && sourceLen < Math.max(40, Math.floor(minSourceDescriptionCharsForHardValidation * 0.2)));

  return { suspicious, reasons, sourceLen };
}

function toNormalizedKeyList(value) {
  return String(value || '')
    .split(',')
    .map((x) => normalizeKey(x))
    .filter(Boolean);
}

function toNormalizedSet(values) {
  const list = Array.isArray(values) ? values : [values];
  return [...new Set(list.flatMap((x) => toNormalizedKeyList(String(x || ''))))];
}

/**
 * Run the shared crawler pipeline in-process instead of spawning a subprocess.
 * Temporarily injects the env vars that the old subprocess would receive,
 * then restores the original values after the pipeline completes.
 */
async function runSharedCrawlerInProcess({ root, env, detailPageCache, verifiedDetailSnapshot }) {
  // Save original env values we're about to override
  const overrides = {};
  const originals = {};
  for (const [key, value] of Object.entries(env)) {
    if (key in process.env && process.env[key] !== value) {
      originals[key] = process.env[key];
    }
    overrides[key] = value;
  }

  // Apply env overrides
  Object.assign(process.env, overrides);

  try {
    // Dynamic import to avoid loading 7k-line module at parse time
    const { runSharedCrawlerPipeline } = await import('./shared-jobs-crawler.mjs');
    return await runSharedCrawlerPipeline({ detailPageCache, verifiedDetailSnapshot });
  } finally {
    // Restore original env values
    for (const [key, value] of Object.entries(originals)) {
      process.env[key] = value;
    }
    // Remove keys that weren't in the original env
    for (const key of Object.keys(overrides)) {
      if (!(key in originals) && !(key in process.env)) {
        delete process.env[key];
      }
    }
  }
}

function inferPublicJobsPath(dataJobsPath) {
  const dataDir = path.dirname(dataJobsPath);
  const root = path.resolve(dataDir, '..');
  return path.resolve(root, 'public', 'data', 'jobs.json');
}

function maybeRehomeLocalizedValue({
  map,
  locale,
  detectedLocale,
  minChars = 12,
}) {
  const clean = String(map?.[locale] || '').trim();
  if (!clean || !detectedLocale || detectedLocale === locale || clean.length < minChars) {
    return false;
  }

  if (!String(map?.[detectedLocale] || '').trim()) {
    map[detectedLocale] = clean;
    delete map[locale];  // Only delete source when we successfully moved to target
    return true;
  }
  // Target already has content — can't rehome without overwriting. Leave source intact.
  return false;
}

/**
 * Stop words filtered out before computing slug token similarity.
 * Covers IT / EN / DE / FR connectives that carry no role identity.
 */
const SLUG_STOP_WORDS = new Set([
  // IT
  'di', 'e', 'o', 'il', 'la', 'lo', 'un', 'una', 'dei', 'del', 'delle',
  'a', 'in', 'per', 'con', 'da', 'su', 'tra', 'fra', 'al', 'dal',
  // EN
  'of', 'the', 'and', 'or', 'for', 'to', 'at', 'in', 'on', 'an', 'a',
  // DE
  'als', 'und', 'oder', 'fur', 'bei', 'mit', 'an',
  // FR
  'et', 'ou', 'de', 'le', 'les', 'un', 'une', 'en', 'au', 'aux',
]);

/**
 * Tokenise a slug into meaningful words (≥3 chars, not a stop word).
 */
function slugTokenSet(slug) {
  return new Set(
    String(slug || '').split('-').filter((w) => w.length >= 3 && !SLUG_STOP_WORDS.has(w)),
  );
}

/**
 * Jaccard similarity between two slugs based on their meaningful tokens.
 * Returns a value in [0, 1]: 1 = identical token sets, 0 = disjoint.
 */
function slugJaccard(slugA, slugB) {
  const a = slugTokenSet(slugA);
  const b = slugTokenSet(slugB);
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) if (b.has(t)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

/**
 * Normalize a free-form location string into a slug fragment
 * (e.g. "Sant'Antonino" → "sant-antonino", "Cadenazzo " → "cadenazzo").
 * Used both to compare caller-supplied locations and to extract trailing
 * location tails from existing slugs.
 *
 * @param {string} location
 * @returns {string}
 */
function locationToSlugFragment(location) {
  return String(location || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Extract the trailing location segment from a slug, given an optional
 * caller-supplied location hint. The slug format used by dedicated crawlers is:
 *
 *     {title-tokens}-{company-slug}-{location-slug}
 *
 * Where {location-slug} may itself contain hyphens (e.g. "arbedo-castione",
 * "sant-antonino") or include a stable hash suffix appended after the location.
 *
 * Strategy:
 *  1. If a hint is provided, find the slugified hint inside the slug and
 *     return it verbatim. This handles multi-token cities reliably.
 *  2. Otherwise return the last hyphen-separated token as a best-effort tail.
 *     Two-token cities (e.g. "arbedo-castione") fall back to the last token,
 *     but the heuristic is only used to detect *differences* — and for the
 *     Lidl case the trailing tokens "castione" and "antonino" still differ
 *     enough to surface the bug.
 *
 * Returns an empty string when nothing reliable can be extracted.
 *
 * @param {string} slug
 * @param {string} [locationHint]
 * @returns {string}
 */
function extractSlugLocationSegment(slug, locationHint = '') {
  const cleanSlug = String(slug || '').trim();
  if (!cleanSlug) return '';

  const hintFragment = locationToSlugFragment(locationHint);
  if (hintFragment) {
    // Match the hint as a whole hyphen-bounded segment to avoid false positives
    // (e.g. avoid matching "lugano" inside "lugano-istituti-sociali").
    const re = new RegExp(`(?:^|-)${hintFragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:-|$)`);
    if (re.test(cleanSlug)) return hintFragment;
  }

  // Fallback: last hyphen-separated token (best-effort).
  const parts = cleanSlug.split('-').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

/**
 * Returns true when existingSlug still represents the same job as newSlug —
 * i.e. the slug should NOT be updated because the title changed only slightly.
 *
 * Uses Jaccard token similarity (threshold 0.80) rather than a brittle prefix
 * check: two slugs produced by the same job will share ≥80% of their meaningful
 * tokens even if a few words changed wording or capitalisation, while genuinely
 * different roles will have a lower overlap.
 *
 * Fallback to a 4-token prefix check for very short slugs (< 4 tokens) where
 * Jaccard is unreliable.
 *
 * ── Location-aware precondition ───────────────────────────────────────────
 * When the same role is published in multiple cities (e.g. Lidl apprenticeships
 * in Biasca, Locarno, Cadenazzo, …) the title tokens are identical and only the
 * trailing city differs. The Jaccard score on the title-heavy portion easily
 * clears 0.80, so the function used to incorrectly mark the two slugs as the
 * same job — collapsing N distinct openings into one. The precondition below
 * makes the function return `false` whenever both sides expose a non-empty
 * location segment AND those segments differ, regardless of Jaccard score.
 *
 * Callers that have access to the job object SHOULD pass `existingLocation` and
 * `newLocation` for maximum precision; the function falls back to extracting
 * the trailing slug segment when no hint is provided.
 *
 * @param {string} existingSlug
 * @param {string} newSlug
 * @param {number | { threshold?: number, existingLocation?: string, newLocation?: string }} [thresholdOrOpts=0.80]
 *   For backwards compatibility this parameter accepts either a number
 *   (the Jaccard threshold) or an options object.
 */
export function isSlugStable(existingSlug, newSlug, thresholdOrOpts = 0.80) {
  // Normalise the legacy `threshold` numeric parameter to an options object.
  const opts =
    typeof thresholdOrOpts === 'number'
      ? { threshold: thresholdOrOpts }
      : (thresholdOrOpts && typeof thresholdOrOpts === 'object' ? thresholdOrOpts : {});
  const threshold = typeof opts.threshold === 'number' ? opts.threshold : 0.80;

  if (!existingSlug) return false;

  // Caller-supplied location hints take priority and act as a strict guard
  // against collapsing distinct city openings into one slug — applied even
  // for byte-identical strings (defensive: a buggy upstream may already have
  // collapsed two jobs to the same slug and is now asking us to re-validate).
  const hintLocA = locationToSlugFragment(opts.existingLocation);
  const hintLocB = locationToSlugFragment(opts.newLocation);
  if (hintLocA && hintLocB && hintLocA !== hintLocB) return false;

  if (existingSlug === newSlug) return true;

  const tokensA = slugTokenSet(existingSlug);
  const tokensB = slugTokenSet(newSlug);
  // For very short slugs fall back to first-4-token prefix overlap
  if (tokensA.size < 4 || tokensB.size < 4) {
    const prefixA = [...tokensA].slice(0, 4).join('-');
    const prefixB = [...tokensB].slice(0, 4).join('-');
    return prefixA === prefixB && prefixA.length >= 6;
  }
  // Containment check: if the existing slug's tokens are all present in the new slug
  // (or vice versa), the new slug is just an extension of the existing one (e.g. adding
  // company/location suffix). Treat as stable to avoid unnecessary URL churn.
  // The caller-provided location guard above already prevents the multi-city
  // collapse case, so containment is safe to apply here.
  if (tokensA.size >= 4 && [...tokensA].every((t) => tokensB.has(t))) return true;
  if (tokensB.size >= 4 && [...tokensB].every((t) => tokensA.has(t))) return true;

  // ── Auto-extracted location precondition ────────────────────────────────
  // The caller did not (or could not) supply locations, but the slug format
  // used by dedicated crawlers embeds the location as the trailing segment.
  // When both slugs expose a non-empty trailing segment AND those segments
  // differ, treat them as different jobs regardless of Jaccard score. This
  // catches the Lidl regression where the same role is published in 7 cities
  // and the title-heavy Jaccard score clears 0.80.
  const autoLocA = extractSlugLocationSegment(existingSlug);
  const autoLocB = extractSlugLocationSegment(newSlug);
  if (autoLocA && autoLocB && autoLocA !== autoLocB) {
    return false;
  }

  return slugJaccard(existingSlug, newSlug) >= threshold;
}

/** Check if a slug plausibly matches a title (Jaccard-based, or prefix for short titles).
 *  When company/location are provided, they are appended to produce a full slug
 *  for comparison — prevents false negatives when the slug contains company/location
 *  tokens that dilute the Jaccard score against a title-only slugified string. */
function slugMatchesTitle(slug, title, company = '', location = '', disambiguator = '') {
  const parts = [title, company, location].filter(Boolean).join(' ');
  let slugified = parts
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  // When the job has a slugDisambiguator, include it in the expected slug so that
  // disambiguator-suffixed slugs are correctly recognized as matching the title.
  if (disambiguator) {
    slugified = appendSlugDisambiguator(slugified, disambiguator);
  }
  // Both inputs describe the same job, so the location hint is identical on
  // both sides — passing it is a no-op for the location precondition but
  // keeps the call self-documenting and aligned with other call sites.
  return isSlugStable(slug, slugified, {
    existingLocation: location,
    newLocation: location,
  });
}

// File-level cache: track which files have been hardened in this process run.
// Prevents double-processing when called from translateMissingJobLocales + validateDedicatedLocaleCoverage.
const _hardenResultCache = new Map();

/** Clear the harden cache (for testing). */
export function resetHardenCache() {
  _hardenResultCache.clear();
}

/**
 * @param {object} opts
 * @param {string} opts.dataJobsPath
 * @param {boolean} [opts.fillEmptyWithSourceCopy=true] — when false, an empty
 *   non-source title/description slot stays empty (flagged
 *   `needsRetranslation`) instead of receiving a copy of the source text.
 *   The copy only exists to satisfy the publish gate on the BUILD-TIME dataset
 *   (deploy.yml `prep` re-hardens the assembled data/jobs.json); a caller that
 *   writes the per-crawler slices back to git must pass false, otherwise the
 *   committed slot looks filled, the "empty slot = to translate" convention of
 *   the crawlers is lost and the description audit counts the copy as a
 *   stale translation (issue 6109: housekeeping commit of 2026-10-04 turned
 *   161 empty Coop jobs into source copies).
 * @param {boolean} [opts.includeJobs=false] — include the parsed jobs array in
 *   the result so a caller can continue processing without rereading a large file.
 */
export function hardenJobLocaleFields({ dataJobsPath, fillEmptyWithSourceCopy = true, includeJobs = false }) {
  if (!dataJobsPath || !fs.existsSync(dataJobsPath)) {
    return { changed: false, repaired: 0, total: 0 };
  }

  // File-level dedup: if this file was already hardened in this process run,
  // return the cached result. This prevents the 2nd call (from validate) from
  // re-deriving slugs and generating spurious previousSlugs.
  const resolvedPath = path.resolve(dataJobsPath);
  if (_hardenResultCache.has(resolvedPath)) {
    const cached = _hardenResultCache.get(resolvedPath);
    if (!includeJobs || Array.isArray(cached.jobs)) return cached;
    const parsed = readJsonFile(dataJobsPath);
    const jobs = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.jobs) ? parsed.jobs : null);
    const withJobs = { ...cached, ...(Array.isArray(jobs) ? { jobs } : {}) };
    _hardenResultCache.set(resolvedPath, withJobs);
    return withJobs;
  }

  const parsed = readJsonFile(dataJobsPath);
  // Support both flat array format and { jobs: [...] } wrapper format
  const raw = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.jobs) ? parsed.jobs : null);
  if (!raw) {
    const result = { changed: false, repaired: 0, total: 0 };
    if (includeJobs) result.jobs = null;
    return result;
  }

  let changed = false;
  let repaired = 0;
  const slugChangeCount = {};
  // Title-driven re-derivations refused because the slug is already published
  // (scripts/lib/published-slug-stability.mjs). Reported, never applied.
  let publishedSlugsKept = 0;

  // Immutable slug-registry: when a job is registered with a real per-locale
  // translation, that slug wins over anything re-derived from the (possibly
  // re-translated) title below — preventing the AI-translation-drift that
  // strands old job URLs. See registryPinnedLocaleSlug().
  const slugRegistry = loadSlugRegistry();

  // A served slug that two jobs share is a route collision, not a URL to keep:
  // the title re-derivation stays allowed there, exactly as before the
  // published-slug rule, so keeping slugs never adds a colliding route.
  const sharedLocaleSlugs = new Set();
  {
    const seen = new Set();
    for (const job of raw) {
      const sbl = job && job.slugByLocale && typeof job.slugByLocale === 'object' ? job.slugByLocale : {};
      for (const locale of DEFAULT_LOCALES) {
        const slug = String(sbl[locale] || '').trim();
        if (!slug) continue;
        const key = `${locale}|${slug}`;
        if (seen.has(key)) sharedLocaleSlugs.add(key);
        else seen.add(key);
      }
    }
  }
  const keepsServedSlug = (job, locale, slug, identity) => !sharedLocaleSlugs.has(`${locale}|${slug}`)
    && !mayReplacePublishedSlug(slug, identity, { job, locale });
  // Routes already owned by some job of this file (current slug or redirect):
  // an offensive_repair slug must not take another job's route.
  const offensiveRepairClaims = buildLocaleSlugClaims(raw);

  for (const job of raw) {
    let jobChanged = repairSourcePostingSlugOwnership(job);
    const registeredSlug = getRegisteredSlugForWrite(job, slugRegistry);

    // Auto-generate id if missing — use url or slug as seed
    if (!job.id) {
      const seed = job.url || job.slug || job.title || `job-${Math.random()}`;
      job.id = `${(job.companyKey || 'unknown')}-${createHash('sha1').update(seed).digest('hex').slice(0, 12)}`;
      jobChanged = true;
    }

    // Snapshot all current slugs before hardening so we can detect renames.
    // slugsBefore: Set for detecting globally-lost slugs (e.g. job.slug rename).
    // slugsByLocaleBefore: per-locale map for detecting locale-specific slug changes
    // even when the old slug value is still present in a different locale (e.g. EN==IT before).
    const slugsBefore = new Set();
    if (job.slug) slugsBefore.add(String(job.slug).trim());
    const slugsByLocaleBefore = {};
    if (job.slugByLocale && typeof job.slugByLocale === 'object') {
      for (const [locale, s] of Object.entries(job.slugByLocale)) {
        if (s) {
          const trimmed = String(s).trim();
          slugsBefore.add(trimmed);
          slugsByLocaleBefore[locale] = trimmed;
        }
      }
    }

    // Company paragraph + "## title / **company** — place" header we used to
    // pad thin postings with (issue 5253): out of `description` and the slots
    // before anything below reads or copies them.
    if (dropCompanyBoilerplateFossils(job)) jobChanged = true;

    // Decode HTML entities (handles double-encoded cases like &amp;#8211; → – )
    const cleanText = (s) => decodeNumericEntities(decodeHtmlEntities(String(s || '').trim()));
    const baseTitle = decodeUnicodeEscapeLeaks(cleanText(job.title));
    const baseDesc = cleanText(job.description);
    if (baseTitle && baseTitle !== String(job.title || '').trim()) {
      job.title = baseTitle;
      jobChanged = true;
    }
    if (baseDesc && baseDesc !== String(job.description || '').trim()) {
      job.description = baseDesc;
      jobChanged = true;
    }
    const baseSlug = String(job.slug || '').trim();
    const disambiguator = String(job.slugDisambiguator || '').trim();
    // Publisher-authored records pin their declared source language — heuristic
    // detection must never reclassify (and then "repair") the slot the employer
    // wrote (see pinnedTitleSourceLang in job-locale-utils.mjs).
    const pinnedLang = pinnedTitleSourceLang(job);
    const detectedSourceLang = pinnedLang || detectLang(baseDesc || baseTitle, 'it');
    let titleSourceLang = jobTitleSourceLang(
      { ...job, sourceLang: detectedSourceLang, title: baseTitle },
      detectedSourceLang,
    );
    const sourceLang = pinnedLang || holdSourceLang(job, baseDesc || baseTitle, titleSourceLang);
    // Derive the title slot from the SAME held value. detectJobTitleLang falls
    // back to the description detection whenever the title alone is
    // inconclusive (most short job titles are), so without this the held
    // sourceLang would still be paired with an oscillating titleSourceLang and
    // the title would keep hopping between slots in the titleByLocale write
    // below.
    if (!pinnedLang && sourceLang !== detectedSourceLang) {
      titleSourceLang = jobTitleSourceLang(
        { ...job, sourceLang, title: baseTitle },
        sourceLang,
      );
    }
    if (!pinnedLang && baseTitle && titleSourceLang === 'it' && sourceLang !== 'it' && needsItalianTitleRepair(baseTitle)) {
      titleSourceLang = sourceLang;
    }
    const sourceLocaleIsPublished = DEFAULT_LOCALES.includes(sourceLang);

    if (!job.titleByLocale || typeof job.titleByLocale !== 'object') {
      job.titleByLocale = {};
      jobChanged = true;
    }
    if (!job.descriptionByLocale || typeof job.descriptionByLocale !== 'object') {
      job.descriptionByLocale = {};
      jobChanged = true;
    }
    if (!job.slugByLocale || typeof job.slugByLocale !== 'object') {
      job.slugByLocale = {};
      jobChanged = true;
    }

    // Clean HTML entities from existing locale values (titles additionally
    // get literal-\uXXXX leak decoding — see decodeUnicodeEscapeLeaks)
    for (const map of [job.titleByLocale, job.descriptionByLocale]) {
      const isTitleMap = map === job.titleByLocale;
      for (const loc of Object.keys(map)) {
        const raw = map[loc];
        if (typeof raw !== 'string') continue;
        const decoded = isTitleMap ? decodeUnicodeEscapeLeaks(cleanText(raw)) : cleanText(raw);
        if (decoded !== raw) {
          map[loc] = decoded;
          jobChanged = true;
        }
      }
    }

    if (String(job.sourceLang || '').trim() !== sourceLang) {
      job.sourceLang = sourceLang;
      jobChanged = true;
    }

    // A 1-2 char `job.title` never overwrites a usable title already in the
    // source slot: otherwise every pass resets the slot to the short value and
    // the fallback below re-fills it from whichever slot comes first, so the
    // hardening is not idempotent (tests/job-locale-slot-gate-contract.test.ts).
    if (
      baseTitle &&
      normalize(String(job.titleByLocale[titleSourceLang] || '')) !== normalize(baseTitle) &&
      (hasUsableTitle(baseTitle) || !hasUsableTitle(job.titleByLocale[titleSourceLang]))
    ) {
      job.titleByLocale[titleSourceLang] = baseTitle;
      jobChanged = true;
    }
    if (baseDesc && baseDesc.length >= 80 &&
        !/^(Zum Hauptinhalt|Skip to|Aller au|Vai al)/i.test(baseDesc) &&
        !isPlaceholderDescription(baseDesc)) {
      const currentSourceDesc = String(job.descriptionByLocale[sourceLang] || '').trim();
      // Overwrite when empty OR when the locale copy has lost significant content
      // compared to the authoritative base (truncated AI retranslation, stale cache).
      // Threshold: 85% — below this the source locale is considered corrupt.
      // Compare NORMALIZED lengths (collapse whitespace) to avoid false positives
      // when base contains indentation/blank lines that normalizeSpace stripped.
      // Guard: if the base is raw HTML (>10 tags), it's unparsed page chrome — the
      // locale copy is the actual clean content, so never overwrite with HTML garbage.
      const baseHasHtmlGarbage = countHtmlTags(baseDesc) > 10;
      const normBase = normalizeForLengthComparison(baseDesc);
      const normSource = normalizeForLengthComparison(currentSourceDesc);
      const contentRatio = normSource ? normSource.length / Math.max(1, normBase.length) : 0;
      // Structure parity (#3721/#3836): the 85% rule compares whitespace-collapsed
      // lengths, so a locale copy whose newline bullets were flattened into inline
      // prose (the historical mergeLocaleTextMap/free-cascade normalizeSpace defect)
      // scores ~100% and was never repaired — the flattened fossil then persisted
      // forever because the locale-preserving merge keeps byLocale across crawls.
      // When the authoritative base still has its bullets and the same-language
      // locale copy has none, the copy is corrupt: restore the base.
      const sourceCopyLostStructure = !baseHasHtmlGarbage &&
        isStructureFlattenedCopy(baseDesc, currentSourceDesc);
      if (!baseHasHtmlGarbage && (!currentSourceDesc || contentRatio < 0.85 || sourceCopyLostStructure)) {
        job.descriptionByLocale[sourceLang] = baseDesc;
        jobChanged = true;
        // Cascade: other locale translations were derived from the truncated (or
        // structure-flattened) source and are equally damaged. Keep them visible
        // (better partial than nothing) but mark for retranslation so the pipeline
        // regenerates from the restored source.
        if (currentSourceDesc && (contentRatio < 0.85 || sourceCopyLostStructure)) {
          job.needsRetranslation = true;
        }
      }
    }

    // Mark jobs whose base description is a known placeholder so callers can handle them.
    if (baseDesc && isPlaceholderDescription(baseDesc)) {
      if (job.descriptionStatus !== 'placeholder') {
        job.descriptionStatus = 'placeholder';
        jobChanged = true;
      }
    } else if (job.descriptionStatus === 'placeholder') {
      delete job.descriptionStatus;
      jobChanged = true;
    }

    const repairedCoopGroupItSlug = getCoopGroupItalianApprenticeshipSlug(job);
    if (repairedCoopGroupItSlug) {
      if (String(job.titleByLocale.it || '').trim() !== COOP_GROUP_APPRENTICESHIP_IT_TITLE) {
        job.titleByLocale.it = COOP_GROUP_APPRENTICESHIP_IT_TITLE;
        jobChanged = true;
      }
      if (String(job.slugByLocale.it || '').trim() !== repairedCoopGroupItSlug) {
        job.slugByLocale.it = repairedCoopGroupItSlug;
        jobChanged = true;
      }
    }

    // offensive_repair (K7): a translated title or slug that introduces an
    // offensive term the employer's title lacks falls back to the source
    // language, the old slug becomes a 301. Runs before every other slug writer
    // and is NOT subject to published-slug stability or the registry pin: it is
    // the one sanctioned exception to both (see repairOffensiveJobLocales).
    {
      const offensiveRepair = repairOffensiveJobLocales(job, {
        sourceLang: titleSourceLang,
        claims: offensiveRepairClaims,
      });
      if (offensiveRepair.titles + offensiveRepair.slugs > 0) {
        if (offensiveRepair.slugs > 0) {
          slugChangeCount.offensive_repair = (slugChangeCount.offensive_repair || 0) + offensiveRepair.slugs;
          console.log(`  🔄 SLUG offensive_repair: ${job.companyKey || job.company} | ${offensiveRepair.slugs} slug(s), ${offensiveRepair.titles} title(s) reverted to the source language`);
        }
        jobChanged = true;
      }
    }

    for (const locale of DEFAULT_LOCALES) {
      const titleValue = String(job.titleByLocale[locale] || '').trim();
      if (titleValue) {
        const detectedTitleLocale = detectJobTitleLocaleDetails(titleValue, titleSourceLang);
        if (locale !== detectedTitleLocale.lang && detectedTitleLocale.confidence >= 0.55) {
          if (maybeRehomeLocalizedValue({
            map: job.titleByLocale,
            locale,
            detectedLocale: detectedTitleLocale.lang,
            minChars: 24,
          })) {
            jobChanged = true;
          }
        }
      }

      if (
        locale !== sourceLang &&
        shouldDropLocalizedValue({
          value: job.titleByLocale[locale],
          locale,
          sourceLocale: titleSourceLang,
          sourceValue: baseTitle,
          minCharsForDetection: 8,
          minConfidence: 0.55,
          // Titles are short and vocabulary-driven — detectTextLocale (prose/trigram)
          // under-scores them. detectJobTitleLocaleDetails is title-tuned and catches
          // e.g. DE-source titles left untranslated in the IT slot.
          detect: detectJobTitleLocaleDetails,
        })
      ) {
        // Don't delete — keeping wrong-language placeholder is better than empty.
        // Deploy has no AI access; deleting here would leave the locale empty and
        // block the deploy gate. Flag for retranslation; the translate pipeline
        // will delete-and-retranslate when AI is available.
        job.needsRetranslation = true;
        jobChanged = true;
      }
      // Fallback: if title is still empty or too short (< 3 chars) after all
      // hardening, use a known deterministic translation for unsupported source
      // languages. Unknown titles receive a locale-safe generic label for the
      // deploy gate and stay flagged for the LLM queue; never copy an
      // unsupported source verbatim.
      if (String(job.titleByLocale[locale] || '').trim().length < 3) {
        const placeholder = String(job.titleByLocale[titleSourceLang] || baseTitle).trim();
        const deterministicFallback = isUnsupportedSourceLang(titleSourceLang)
          ? heuristicTranslateJobTitle(placeholder, locale)
          : '';
        if (deterministicFallback && hasUsableTitle(deterministicFallback) &&
            deterministicFallback.toLowerCase() !== placeholder.toLowerCase() &&
            !isLowQualityLocalizedTitle(deterministicFallback)) {
          job.titleByLocale[locale] = deterministicFallback;
          job.needsRetranslation = true;
          jobChanged = true;
        } else if (isUnsupportedSourceLang(titleSourceLang)) {
          const safeTitle = safeUnsupportedSourceTitle(locale);
          if (String(job.titleByLocale[locale] || '').trim() !== safeTitle) {
            job.titleByLocale[locale] = safeTitle;
            job.needsRetranslation = true;
            jobChanged = true;
          }
        } else if (DEFAULT_LOCALES.includes(titleSourceLang)) {
          // With no `job.title` and no description there is nothing to detect
          // from: titleSourceLang falls back to 'it' and its slot can be empty
          // while the record's only title sits in another published slot
          // (e.g. `titleByLocale: { de }`). Copy that title instead of leaving
          // the slot blocking the publish gate; the record stays flagged.
          // Prefer the first USABLE candidate: a 1-2 char `job.title` or source
          // slot must not shadow a usable title in another published slot. The
          // short placeholder is copied only when nothing usable exists (the
          // record then stays blocking, as before).
          const sourceCopy = [
            placeholder,
            ...DEFAULT_LOCALES.map((l) => String(job.titleByLocale[l] || '').trim()),
          ].find(hasUsableTitle) || placeholder;
          if (sourceCopy && fillEmptyWithSourceCopy) {
            job.titleByLocale[locale] = sourceCopy;
            job.needsRetranslation = true;
            jobChanged = true;
          } else if (sourceCopy && !job.needsRetranslation) {
            job.needsRetranslation = true;
            jobChanged = true;
          }
        }
      }
      {
        const descValue = String(job.descriptionByLocale[locale] || '').trim();
        // Drop known placeholder descriptions (recruiter portal notices, etc.)
        // Apply source description fallback before continuing so the locale isn't left empty.
        if (isPlaceholderDescription(descValue)) {
          delete job.descriptionByLocale[locale];
          if (baseDesc && baseDesc.length >= 120 && sourceLocaleIsPublished) {
            if (fillEmptyWithSourceCopy) job.descriptionByLocale[locale] = baseDesc;
            job.needsRetranslation = true;
          }
          jobChanged = true;
          continue;
        }
        const isSubstantialTranslation = descValue.length >= 120 &&
          normalize(descValue) !== normalize(baseDesc);
        // Drop descriptions that are in the wrong language.
        // - Short/garbage descriptions: low confidence threshold (0.25) to catch obvious errors.
        // - Substantial descriptions in wrong language (e.g. entire DE text stored under IT):
        //   use higher confidence threshold (0.70) to avoid false positives on multilingual content.
        const dropMinChars = isSubstantialTranslation ? 200 : 80;
        const dropMinConfidence = isSubstantialTranslation ? 0.70 : 0.25;
        if (shouldDropLocalizedValue({
          value: descValue,
          locale,
          sourceLocale: sourceLang,
          sourceValue: baseDesc,
          minCharsForDetection: dropMinChars,
          minConfidence: dropMinConfidence,
          checkScoreRatio: isSubstantialTranslation,
        })) {
          // Don't delete — keeping wrong-language placeholder is better than empty.
          // Deploy has no AI access; deleting here would leave the locale empty and
          // block the deploy gate. Flag for retranslation; the translate pipeline
          // will delete-and-retranslate when AI is available.
          job.needsRetranslation = true;
          jobChanged = true;
        }
        // Fallback: if description is still empty, copy source description as
        // placeholder — build-time only. With fillEmptyWithSourceCopy=false the
        // slot stays empty ("to translate") and only the flag is set.
        if (!String(job.descriptionByLocale[locale] || '').trim() && baseDesc && baseDesc.length >= 120 && sourceLocaleIsPublished
            && (fillEmptyWithSourceCopy || !job.needsRetranslation)) {
          if (fillEmptyWithSourceCopy) job.descriptionByLocale[locale] = baseDesc;
          job.needsRetranslation = true;
          jobChanged = true;
        }
      }
      const currentSlug = String(job.slugByLocale[locale] || '').trim();
      if (!currentSlug && baseSlug) {
        job.slugByLocale[locale] = baseSlug;
        jobChanged = true;
      }
      // Re-derive slug from current title when the existing slug is stale.
      // Covers both source locale (title updated by company) and non-source
      // locales (slug still matches untranslated base or contains foreign words).
      {
        const existingSlug = String(job.slugByLocale[locale] || '').trim();
        const isSourceLocale = locale === titleSourceLang;
        // A truncated translation ("M1, M2" for "Macchinista M1, M2,M3") never
        // feeds a slug: derive from the employer's title instead, the same
        // rule regenerate-slugs-by-locale.mjs applies, so the writers converge.
        const localizedTitle = isSourceLocale
          ? String(job.titleByLocale[locale] || '').trim()
          : losslessSlugTitle(String(job.titleByLocale[locale] || '').trim(), baseTitle).trim();
        // ── Registry pin (root-cause fix for AI-translation slug drift) ──────
        // Evaluated for EVERY registered locale, independent of the stale-slug
        // heuristic below. AI title translation is non-deterministic, so a
        // re-crawl can mint a different — yet self-consistent — slug that the
        // heuristic would never flag as "stale" (it matches its own new title).
        // The immutable registry slug is authoritative: force it whenever it
        // differs from the current slug, and skip the title-based re-derivation
        // entirely for registered locales. The drifted slug is demoted to
        // previousSlugs by captureLostSlugs at the end of the job loop, so the
        // legacy URL keeps resolving via the slug-bridge.
        const pinnedSlug = registryPinnedLocaleSlug(registeredSlug, locale, titleSourceLang, sourceSlugPinContext(job, titleSourceLang));
        if (pinnedSlug) {
          if (pinnedSlug !== existingSlug) {
            slugChangeCount.registry_pin = (slugChangeCount.registry_pin || 0) + 1;
            console.log(`  🔄 SLUG [${locale}] registry_pin: ${job.companyKey || job.company} | ${existingSlug} → ${pinnedSlug}`);
            job.slugByLocale[locale] = pinnedSlug;
            jobChanged = true;
          }
          continue;
        }
        // A double-encoded punctuation entity in a source title (`&amp;#8217;`)
        // reaches a parser's own slugify as the tokens `amp-8217`. The title is
        // decoded above, so the slug a NEW job would get is the entity-free one:
        // use it only while the slug has not been served (the ledger says so,
        // or the job is still held). A served slug, or a checkout without the
        // ledger, keeps what it has (scripts/lib/published-slug-stability.mjs).
        const entityFreeSlug = stripEntityArtifactTokens(existingSlug);
        if (
          entityFreeSlug
          && entityFreeSlug !== existingSlug
          && (jobSlugsUnpublished(job) || slugWasServed(locale, existingSlug, job) === false)
        ) {
          slugChangeCount.entity_artifact = (slugChangeCount.entity_artifact || 0) + 1;
          job.slugByLocale[locale] = entityFreeSlug;
          jobChanged = true;
          continue;
        }
        // FRO-284: Detect foreign words in slug (e.g. German compound words in IT slug)
        // Two checks: (1) long compound words (15+ chars), (2) known German job title words.
        // IMPORTANT: Only flag when the LOCALE doesn't match the word's language.
        const FOREIGN_WORD_PATTERN = /(?:^|-)([a-z]{15,})(?:-|$)/;
        const slugTokens = existingSlug ? existingSlug.split('-').filter(t => t.length > 4) : [];
        const hasKnownGermanWord = slugTokens.some(t => DE_TITLE_WORDS.has(t));
        const hasForeignWord = !isSourceLocale && locale !== 'de' && existingSlug && (FOREIGN_WORD_PATTERN.test(existingSlug) || hasKnownGermanWord);
        const staleCompany = String(job.company || '').trim();
        const staleLocation = String(job.addressLocality || job.location || '').trim();
        const isStaleSlug = isSourceLocale
          // Source locale: re-derive if slug doesn't match a slug-ified version of current title+company+location
          // Pass disambiguator so suffixed slugs are correctly recognized as matching
          ? existingSlug && localizedTitle && !slugMatchesTitle(existingSlug, localizedTitle, staleCompany, staleLocation, disambiguator)
          // Non-source locale: re-derive if slug matches untranslated base OR contains foreign words
          : (existingSlug && existingSlug === baseSlug && localizedTitle && localizedTitle !== baseTitle)
            || (hasForeignWord && localizedTitle);
        if (isStaleSlug) {
          const parts = [localizedTitle, staleCompany, staleLocation].filter(Boolean).join('-');
          const slugified = parts
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
          const derivedBase = truncateSlugAtWordBoundary(slugified, 120);
          // Re-append disambiguator so the rebuilt slug keeps the same suffix
          const derived = disambiguator
            ? appendSlugDisambiguator(derivedBase, disambiguator)
            : derivedBase;
          const wouldRederive = Boolean(derived) && derived !== existingSlug && !isSlugStable(existingSlug, derived, {
            threshold: 0.70,
            existingLocation: staleLocation,
            newLocation: staleLocation,
          });
          if (wouldRederive && keepsServedSlug(job, locale, existingSlug, { company: staleCompany, location: staleLocation })) {
            // A served slug stays canonical when only the TITLE moved
            // (scripts/lib/published-slug-stability.mjs). This pass runs at
            // deploy on data/jobs.json: re-deriving here published a new URL
            // while the slice kept the indexed one. A derived URL that earlier
            // builds did serve stays reachable as a bridge.
            publishedSlugsKept += 1;
            if (slugWasServed(locale, derived, job) === true) {
              addPreviousSlugForLocale(job, locale, derived, 20, 'hardenJobLocaleFields/publishedSlugKept');
              jobChanged = true;
            }
          } else if (wouldRederive) {
            const reason = 'stale_slug';
            slugChangeCount[reason] = (slugChangeCount[reason] || 0) + 1;
            console.log(`  🔄 SLUG [${locale}] ${reason}: ${job.companyKey || job.company} | ${existingSlug} → ${derived}`);
            job.slugByLocale[locale] = derived;
            jobChanged = true;
          }
        }
      }
    }

    const sourceTitleFallback = String(
      job.titleByLocale[titleSourceLang] ||
      baseTitle
    ).trim();
    if (sourceTitleFallback) {
      for (const locale of DEFAULT_LOCALES) {
        if (!String(job.titleByLocale[locale] || '').trim()) {
          // FRO-263: Don't blindly copy foreign-language title as a fallback for
          // a different locale (e.g. DE title → IT field). This was causing
          // Coop Grigioni DE titles to appear under titleByLocale.it.
          // Only copy if the source language matches this locale OR if it's the
          // source language slot itself.
          if (locale === titleSourceLang) {
            job.titleByLocale[locale] = sourceTitleFallback;
            jobChanged = true;
          }
          // Other locales left empty — will be filled by AI translation pipeline
        }
      }
    }

    // This loop MANUFACTURES the reported failure when it fires on a slot that
    // was already correct. `heuristicTranslateJobTitle` is a phrase-map: fed
    // "Lagermitarbeiter mit Fachverantwortung" for `it` it returns
    // "Lagermitarbeiter con Fachverantwortung" — one function word translated,
    // the domain nouns left German. That is byte-for-byte the shape of the four
    // reported pages ("…Stationär con Fachverantwortung…", "Kursleiter /
    // Trainer per Toyota e Lexus").
    //
    // The trigger used to be `detectJobTitleLocaleDetails(currentTitle, …).lang
    // !== locale`, and that detector is measured (300 live titles, 2026-08-10)
    // at a 32.7% false-alarm rate on correct Italian titles — e.g. the correct
    // "Addetto al magazzino con responsabilità tecnica" comes back `fr @ 0.45`,
    // so a good translation was overwritten with a machine-mangled German one.
    // The verdict now comes from the shared primitive (96.6% precision), which
    // is the same instrument every gate downstream uses; a slot it calls clean
    // is left alone. The other three triggers are unchanged.
    for (const locale of DEFAULT_LOCALES) {
      if (!DEFAULT_LOCALES.includes(titleSourceLang)) continue;
      if (locale === titleSourceLang) continue;
      const currentTitle = String(job.titleByLocale[locale] || '').trim();
      const shouldRepairTitle =
        !currentTitle ||
        normalize(currentTitle) === normalize(sourceTitleFallback) ||
        titleLooksUntranslated({
          title: currentTitle,
          sourceTitle: sourceTitleFallback,
          sourceLang: titleSourceLang,
          targetLocale: locale,
          company: job.company || '',
          location: job.addressLocality || job.location || '',
        }).untranslated ||
        (locale === 'it' && needsItalianTitleRepair(currentTitle));
      if (!shouldRepairTitle) continue;

      const heuristicallyLocalized = heuristicTranslateJobTitle(sourceTitleFallback, locale);
      if (heuristicallyLocalized && normalize(heuristicallyLocalized) !== normalize(sourceTitleFallback)
          && !introducesOffensiveTerm(heuristicallyLocalized, locale, sourceTitleFallback)) {
        if (String(job.titleByLocale[locale] || '').trim() !== heuristicallyLocalized) {
          job.titleByLocale[locale] = heuristicallyLocalized;
          jobChanged = true;
        }
      }
    }

    // Quality gate: detect leftover source-language words/phrasing in translated
    // titles (partial translation). Flag for retranslation so the AI pipeline can
    // produce a proper translation. titleHasGermanWords is a DE-vocabulary denylist
    // (retail/food/logistics coverage); titleLooksUntranslatedFromSource is
    // detector-based and generalizes to ANY sourceLang/locale pair (e.g. DE-source
    // health-sector crawlers translating into IT, which the word-list can't cover).
    // S9 (2026-08-10): `locale === 'de'` used to be skipped outright here, so the
    // `de` slot of a NON-German-source job was the one slot in the dataset with
    // no leftover-source-title gate at all. The exemption was a workaround for
    // titleHasGermanWords, which cannot be run against a German slot — but that
    // function already returns false for `de` on its own first line
    // (`if (targetLocale === 'de') return false`), so the skip only ever
    // disabled the second, generic check. Measured added volume: the `de` slot's
    // wrong-language rate over 450 live non-source slots is 0.0%, and a
    // DE-source job still short-circuits on `locale === titleSourceLang`.
    for (const locale of DEFAULT_LOCALES) {
      if (locale === titleSourceLang) continue;
      const currentTitle = String(job.titleByLocale[locale] || '').trim();
      if (!currentTitle || job.needsRetranslation) continue;
      if (titleHasGermanWords(currentTitle, locale) ||
          titleLooksUntranslatedFromSource(currentTitle, titleSourceLang, locale)) {
        job.needsRetranslation = true;
        jobChanged = true;
      }
    }

    for (const locale of DEFAULT_LOCALES) {
      // Registry pin (same authority as the first locale loop above): a locale
      // whose immutable registry slug is a real translation is governed solely
      // by the registry — never quality-repaired toward a title-derived form.
      // Without this guard a registered job whose registry slug is itself
      // low-quality (boilerplate / federal-placeholder / German-word) would be
      // "repaired" here, demoting the indexed registry slug to previousSlugs and
      // churning the canonical away from the indexed URL — exactly the drift
      // this fix exists to prevent. Re-assert the pin defensively in case an
      // earlier pass left it unset.
      const pinnedSlug = registryPinnedLocaleSlug(registeredSlug, locale, titleSourceLang, sourceSlugPinContext(job, titleSourceLang));
      if (pinnedSlug) {
        if (String(job.slugByLocale[locale] || '').trim() !== pinnedSlug) {
          job.slugByLocale[locale] = pinnedSlug;
          jobChanged = true;
        }
        continue;
      }
      // Lossless slug title (see the stale-slug pass above): a truncated
      // translation is replaced by the employer's title before deriving.
      const localizedTitle = locale === titleSourceLang
        ? String(job.titleByLocale[locale] || '').trim()
        : losslessSlugTitle(String(job.titleByLocale[locale] || '').trim(), baseTitle).trim();
      const localizedSlug = String(job.slugByLocale[locale] || '').trim();
      if (!localizedTitle) continue;

      const company = String(job.company || '').trim();
      const location = String(job.addressLocality || job.location || '').trim();
      const nextSlug = slugifyLocalizedLabel([localizedTitle, company, location].filter(Boolean).join(' '));
      const isSlugMeaningful = localizedSlug && localizedSlug.length >= 15;
      // Item #3 (follow-up #4206): registryPinnedLocaleSlug just rejected THIS
      // locale's pin above (fell through instead of `continue`-ing) — check
      // WHY. If the scoped policy confirms it is demonstrably garbled (#4071),
      // none of the repair heuristics below are guaranteed to catch it: they each target a
      // SPECIFIC known corruption shape (Italian mistranslation, boilerplate,
      // company-name collision), not generic garbage sitting in an arbitrary
      // locale slot. Real case: KSA's "logi-hyardfachfrau-…" lives in the `de`
      // slot itself, so the foreign-word heuristic in the first loop (which
      // only flags German words in NON-German locales) never fires for it,
      // and none of these heuristics recognize it either — the same garbage
      // slug would otherwise sit untouched, unhealed and un-bridged, forever.
      const registryPinIsGarbled = garbledPinRepairPolicy(registeredSlug, locale, sourceSlugPinContext(job, titleSourceLang));
      const shouldRefreshSlug =
        !localizedSlug ||
        (!isSlugMeaningful && localizedSlug === baseSlug) ||
        (locale === 'it' && needsItalianSlugRepair(localizedSlug)) ||
        needsCanonicalCompanySlugRepair(localizedSlug, company) ||
        needsBoilerplateSlugRepair(localizedSlug) ||
        registryPinIsGarbled;

      if (shouldRefreshSlug && nextSlug && nextSlug !== localizedSlug) {
        const reason = !localizedSlug ? 'missing'
          : (!isSlugMeaningful && localizedSlug === baseSlug) ? 'short_base_match'
          : (locale === 'it' && needsItalianSlugRepair(localizedSlug)) ? 'italian_repair'
          : needsBoilerplateSlugRepair(localizedSlug) ? 'boilerplate_repair'
          : registryPinIsGarbled ? 'garbled_pin_repair'
          : 'company_repair';
        // Skip replacement if existing slug is semantically equivalent (prevents churn)
        // BUT always allow italian_repair, boilerplate_repair, and garbled_pin_repair —
        // those fix real quality issues. garbled_pin_repair in particular MUST bypass the
        // stability check: a garbage pin often still shares the company/location suffix
        // token with its healthy replacement (that's exactly what makes it look "close
        // enough" to isSlugStable), which would otherwise silently re-suppress the fix.
        const isQualityRepair = reason === 'italian_repair' || reason === 'boilerplate_repair' || reason === 'garbled_pin_repair';
        // Published-slug stability (scripts/lib/published-slug-stability.mjs):
        // the three quality repairs fix a DEFECT of the slug itself (German or
        // French trade words in an Italian URL, boilerplate text, a garbled
        // registry pin) and keep replacing it. A federal placeholder
        // (`company_repair`) or a short base copy lacks the company/location
        // and passes the gate by construction; anything else is a title
        // re-derivation and leaves an already published slug alone.
        if (!isQualityRepair && localizedSlug && isSlugStable(localizedSlug, nextSlug, {
          threshold: 0.70,
          existingLocation: location,
          newLocation: location,
        })) {
          continue; // slug is close enough — don't churn
        }
        if (!isQualityRepair && keepsServedSlug(job, locale, localizedSlug, { company, location })) {
          publishedSlugsKept += 1;
          if (slugWasServed(locale, nextSlug, job) === true) {
            addPreviousSlugForLocale(job, locale, nextSlug, 20, 'hardenJobLocaleFields/publishedSlugKept');
            jobChanged = true;
          }
          continue;
        }
        slugChangeCount[reason] = (slugChangeCount[reason] || 0) + 1;
        console.log(`  🔄 SLUG [${locale}] ${reason}: ${job.companyKey || job.company} | ${localizedSlug || '(empty)'} → ${nextSlug}`);
        job.slugByLocale[locale] = nextSlug;
        jobChanged = true;
      }
    }

    const canonicalItSlug = String(job.slugByLocale.it || '').trim();
    if (canonicalItSlug) {
      const currentCanonicalSlug = String(job.slug || '').trim();
      if (!currentCanonicalSlug || currentCanonicalSlug === baseSlug || needsItalianSlugRepair(currentCanonicalSlug) || needsBoilerplateSlugRepair(currentCanonicalSlug)) {
        if (currentCanonicalSlug !== canonicalItSlug) {
          job.slug = canonicalItSlug;
          jobChanged = true;
        }
      }
    }

    // Preserve old slugs as aliases when slugs change (prevents 404s for renamed jobs)
    if (jobChanged) {
      // First-run guard: for brand-new jobs (all slugsByLocaleBefore empty and no
      // existing previousSlugs), slug derivation is not a "rename" — it's the
      // initial assignment. Capturing these would create spurious bridge pages.
      const hadPreviousSlugs = Array.isArray(job.previousSlugs) && job.previousSlugs.length > 0;
      const allBeforeWereEmpty = !baseSlug && Object.values(slugsByLocaleBefore).every(s => !s);
      if (!allBeforeWereEmpty || hadPreviousSlugs) {
        captureLostSlugs(job, slugsByLocaleBefore, baseSlug);
      }
      changed = true;
      repaired += 1;
    }
  }

  // Log slug change summary
  const totalSlugChanges = Object.values(slugChangeCount).reduce((a, b) => a + b, 0);
  if (totalSlugChanges > 0) {
    console.log(`📊 Slug changes this run: ${totalSlugChanges} total — ${JSON.stringify(slugChangeCount)}`);
  }
  if (publishedSlugsKept > 0) {
    console.log(`🔒 Published slugs kept: ${publishedSlugsKept} title-driven re-derivation(s) refused (company and location unchanged)`);
  }

  // Alert for jobs approaching the previousSlugs cap (20)
  const instableJobs = raw.filter(j => Array.isArray(j.previousSlugs) && j.previousSlugs.length >= 10);
  if (instableJobs.length > 0) {
    console.warn(`⚠️  SLUG INSTABILITY ALERT: ${instableJobs.length} job(s) with 10+ previousSlugs:`);
    for (const job of instableJobs.slice(0, 10)) {
      console.warn(`  - ${job.company}: ${job.slug} (${job.previousSlugs.length} alias)`);
    }
    if (instableJobs.length > 10) {
      console.warn(`  ... and ${instableJobs.length - 10} more`);
    }
  }

  if (!changed) {
    const result = { changed: false, repaired: 0, total: raw.length, ...(includeJobs ? { jobs: raw } : {}) };
    _hardenResultCache.set(resolvedPath, result);
    return includeJobs ? { ...result, jobs: raw } : result;
  }

  // Safety net: per-locale slug cleanup. Only strips a previousSlug if it
  // matches the SAME locale's active slug. Cross-locale matches are preserved
  // (e.g. old FR slug that equals current DE slug → bridge page needed for FR).
  for (const job of raw) {
    cleanPreviousSlugsPerLocale(job);
  }

  writeJson(dataJobsPath, raw);
  const publicJobsPath = inferPublicJobsPath(dataJobsPath);
  if (fs.existsSync(publicJobsPath)) {
    writeJson(publicJobsPath, raw);
  }
  const result = { changed: true, repaired, total: raw.length, ...(includeJobs ? { jobs: raw } : {}) };
  _hardenResultCache.set(resolvedPath, result);
  return includeJobs ? { ...result, jobs: raw } : result;
}

/**
 * Translate missing locale fields (title and description) for all jobs.
 * Uses the free translation cascade (DeepL → MyMemory → Google Translate).
 *
 * Unlike hardenJobLocaleFields (which only copies/heuristic-replaces),
 * this function actually translates content using external APIs.
 *
 * @param {Object} options
 * @param {string} options.dataJobsPath - Path to data/jobs.json
 * @param {function} [options.isTargetJob] - Optional filter to only translate specific jobs
 * @param {number} [options.maxJobs=0] - Max jobs to translate (0 = all)
 * @param {string} [options.companySlug] - Company slug for translation cache file name
 * @returns {Promise<{changed: boolean, translated: number, total: number, details: Array}>}
 */

// ── Translation Cache (FRO-324) ──────────────────────────────────────────
// Avoids re-translating jobs whose title+description haven't changed.
// Cache lives in data/translation-cache/{companySlug}.json at runtime. The
// directory is intentionally ignored by git and hydrated by the GitHub Actions
// cache; a cold cache is safe and only causes the affected jobs to be translated
// again. TTL: 30 days — after that, force re-translation.
const TRANSLATION_CACHE_DIR = path.resolve(import.meta.dirname || path.dirname(new URL(import.meta.url).pathname), '..', '..', 'data', 'translation-cache');
const TRANSLATION_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function computeContentHash(title, description) {
  return createHash('sha256').update(`${title || ''}|${description || ''}`).digest('hex');
}

function loadTranslationCache(companySlug) {
  const filePath = path.join(TRANSLATION_CACHE_DIR, `${companySlug}.json`);
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return {};
  }
}

function saveTranslationCache(companySlug, cache) {
  if (!fs.existsSync(TRANSLATION_CACHE_DIR)) {
    fs.mkdirSync(TRANSLATION_CACHE_DIR, { recursive: true });
  }
  const filePath = path.join(TRANSLATION_CACHE_DIR, `${companySlug}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf-8');
}

/**
 * Nome del file di cache traduzioni quando il chiamante non passa `companySlug`.
 *
 * Si parte da `companyKey`, non da `company`: la chiave e' UNIFORME su tutto lo
 * slice (misurato: 609/609 slice hanno una sola `companyKey`), mentre il nome
 * non lo e' — su uno slice di gruppo (`coop-ticino` copre Fust/Jumbo/
 * Interdiscount) `jobs[0].company` e' il marchio del primo record, e due
 * crawler diversi finivano a condividere lo stesso file di cache. Non e' un
 * difetto di correttezza — le entry sono validate per hash — ma e' una
 * partizione instabile che cambia nome a ogni riordino del crawl.
 */
function deriveCompanySlug(jobs) {
  const company = (jobs[0]?.companyKey || jobs[0]?.company || 'unknown').trim();
  return company.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function isTranslationCacheValid(entry) {
  if (!entry || !entry.hash || !entry.cachedAt) return false;
  return (Date.now() - new Date(entry.cachedAt).getTime()) < TRANSLATION_CACHE_TTL_MS;
}

function applyTranslationCache(job, cacheEntry) {
  const translations = cacheEntry.translations || {};
  let applied = false;
  for (const locale of DEFAULT_LOCALES) {
    if (translations.titles?.[locale] && !String(job.titleByLocale?.[locale] || '').trim()) {
      if (!job.titleByLocale) job.titleByLocale = {};
      job.titleByLocale[locale] = translations.titles[locale];
      applied = true;
    }
    if (translations.descriptions?.[locale] && !String(job.descriptionByLocale?.[locale] || '').trim()) {
      if (!job.descriptionByLocale) job.descriptionByLocale = {};
      job.descriptionByLocale[locale] = translations.descriptions[locale];
      applied = true;
    }
  }
  return repairJobTranslationSemanticsInPlace(job) > 0 || applied;
}

function buildCacheEntry(job, hash) {
  const titles = {};
  const descriptions = {};
  for (const locale of DEFAULT_LOCALES) {
    const t = String(job.titleByLocale?.[locale] || '').trim();
    const d = String(job.descriptionByLocale?.[locale] || '').trim();
    if (t) titles[locale] = t;
    if (d) descriptions[locale] = d;
  }
  return { hash, translations: { titles, descriptions }, cachedAt: new Date().toISOString() };
}

// ────────────────────────────────────────────────────────────────────────────
// FRO-234: Localization pipeline — extracted from shared-jobs-crawler.mjs

/**
 * Gate translation on the effective cloud translation chain, not on the broad
 * availability probe. `isAnyModelAvailable()` also includes last-resort local
 * and Codex CLI entries; that made the gate stay true after the cloud chain was
 * dead, so the free-only fallback branch was silently skipped. The preferred
 * model peek is side-effect free and mirrors the chain that callLLM() will use.
 */
export function hasLiveTranslationModel(ctx = {}) {
  if (typeof ctx.getPreferredModel === 'function') {
    try { return ctx.getPreferredModel() != null; } catch { /* fall back below */ }
  }
  return typeof ctx.isAnyModelAvailable === 'function' && ctx.isAnyModelAvailable();
}
// ────────────────────────────────────────────────────────────────────────────

const MAX_DESC_CHARS = 12000;

/**
 * Strip HTML tags and decode common entities (basic version for localization pipeline).
 */
export function stripHtmlBasic(s) {
  return normalize(
    stripHtmlTags(String(s || '')
      .replace(/<script(?=[\s/>])[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style(?=[\s/>])[\s\S]*?<\/style>/gi, ' '))
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
  );
}

export function stripCodeFenceJson(text = '') {
  return String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

/** Known noise phrases that mark the end of useful job description content. */
const DESCRIPTION_NOISE_PATTERNS = [
  // IT
  /\bCandidati ora\b.*$/is,
  /\bInvia la tua candidatura\b.*$/is,
  /\bAvvia la candidatura con LinkedIn.*$/is,
  /\bInformazioni per le agenzie di reclutamento\b.*$/is,
  /\bRespingiamo ogni responsabilità sia per candidature non richieste.*$/is,
  /\bTrova offerte simili\s*:.*$/is,
  // EN
  /\bApply now\s*[»>].*$/is,
  /\bStart application with LinkedIn.*$/is,
  /\bInformation for recruitment agencies\b.*$/is,
  /\bWe reject all responsibility for unsolicited applications.*$/is,
  /\bFind similar offers\s*:.*$/is,
  // DE
  /\bJetzt bewerben\s*[»>].*$/is,
  /\bBewerbung mit LinkedIn starten.*$/is,
  /\bInformationen für Personalvermittlungsagenturen\b.*$/is,
  /\bWir lehnen jede Verantwortung für unaufgeforderte Bewerbungen.*$/is,
  /\bÄhnliche Angebote finden\s*:.*$/is,
  // FR
  /\bPostuler maintenant\s*[»>].*$/is,
  /\bDémarrer la candidature avec LinkedIn.*$/is,
  /\bInformations pour les agences de recrutement\b.*$/is,
  /\bNous déclinons toute responsabilité pour les candidatures non sollicitées.*$/is,
  /\bTrouver des offres similaires\s*:.*$/is,
  // Generic tail fragments (nav links / legal)
  /\s*-\s*Privacy\s*-\s*Terms of Use\s*-\s*Cookies\s*$/i,
  /\s*-\s*Confidentialité\s*-\s*Conditions d'utilisation\s*-\s*Cookies\s*$/i,
  /\s*-\s*Datenschutz\s*-\s*Nutzungsbedingungen\s*-\s*Cookies\s*$/i,
  /\s*-\s*Privacy\s*-\s*Termini di utilizzo\s*-\s*Cookies\s*$/i,
  // Rexx Systems ATS (concorsi.ti.ch) — footer nav and noise
  /\bIndietro\b\s*\n?\s*\bcandidatura online\s*[»>]?\s*$/is,
  /\bcandidatura online\s*[»>]?\s*$/is,
  /\bIndietro\b\s*$/i,
  /\bStampa\s*$/i,
  /\bJavascript non riconosciuto\b.*$/is,
  /\bFoglio Ufficiale\s*(?:n[.°]?\s*\d+)?.*$/im,
];

function stripDescriptionBoilerplate(text) {
  let cleaned = text;
  for (const re of DESCRIPTION_NOISE_PATTERNS) {
    cleaned = cleaned.replace(re, '').trim();
  }
  cleaned = cleaned.replace(/[\s·•|\-]+$/, '').trim();
  return cleaned;
}

/**
 * Clean a job description: strip HTML, boilerplate, and normalize whitespace.
 */
export function cleanDescriptionDCC(desc) {
  let text = stripHtmlBasic(desc);
  text = text
    .replace(/(privacy policy|cookie policy|all rights reserved|accept all cookies|manage preferences)/gi, ' ')
    .replace(/(apply now|candidati ora|learn more|scopri di più)\s*$/gi, ' ')
    .replace(/\*{2,}([^*]+)\*{2,}/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '')
    .trim();
  text = stripDescriptionBoilerplate(text);
  if (text.length > MAX_DESC_CHARS) text = text.slice(0, MAX_DESC_CHARS).trim();
  return text;
}

/**
 * Extract requirement bullets from a description text.
 */
export function extractRequirementsFromText(description) {
  const text = normalize(description);
  if (!text) return [];
  const lineParts = text.split(/[\n\r•·]+|([.!?;:])\s+/);
  const lines = [];
  for (let index = 0; index < lineParts.length; index += 2) {
    const line = normalize(
      `${lineParts[index] ?? ''}${lineParts[index + 1] ?? ''}`.replace(/^[)\]}\-–—:.,\s]+/, ''),
    );
    if (line) lines.push(line);
  }
  const out = [];
  for (const line of lines) {
    if (line.length < 14 || line.length > 120) continue;
    if (!/[a-zà-öø-ÿ]{3,}/i.test(line)) continue;
    if (/\b(streamlined recruitment process|interview|privacy|cookie|wishlist|newsletter|all rights reserved|hiring manager|recruiter|business case)\b/i.test(line)) continue;
    if (/\b(how you will make a difference|skills that will make you succeed|skills for success|eligibility requirements)\b/i.test(line)) continue;
    if (/^[)\]}\-–—:.,\s]+$/.test(line)) continue;
    if (!/(esperienza|experience|skills?|requirements?|requisiti|laurea|degree|language|lingua|english|italian|tedesco|francese|deutsch|français|python|java|excel|sap|sql|communication|teamwork|problem solving|analytical)/i.test(line)) continue;
    out.push(line);
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * Convert HTML to structured text (markdown-like) for descriptions.
 * @param {string} html
 * @param {function} [cleanFn] - optional cleanDescription function override
 */
export function htmlToStructuredTextDCC(html, cleanFn) {
  if (!html) return '';
  const clean = cleanFn || cleanDescriptionDCC;
  let text = stripHtmlTags(String(html)
    .replace(/<p(?=[\s/>])[^>]*>\s*<strong(?=[\s/>])[^>]*>([\s\S]*?)<\/strong>\s*<\/p>/gi, '\n## $1\n')
    .replace(/<h[1-6](?=[\s/>])[^>]*>/gi, '\n## ')
    .replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<li(?=[\s/>])[^>]*>/gi, '\n- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<p(?=[\s/>])[^>]*>/gi, '\n')
    .replace(/<\/p>/gi, '\n'));
  return clean(text);
}

// ── Localization pipeline context ──
// These functions accept a `ctx` object with SJC's internal state:
//   ctx.buildAiCacheKey(prefix, parts)
//   ctx.getCachedAiResponse(cacheKey)
//   ctx.setCachedAiResponse(cacheKey, value)
//   ctx.AI_CACHE_RAW_SENTINEL
//   ctx.LOCALES
//   ctx.FORCE_LOCALIZE_COMPANY_KEYS  (Set)
//   ctx.FORCE_LOCALIZE_WORKDAY       (boolean)
//   ctx.LOCALIZE_ONLY_COMPANY_KEYS   (Set)
//   ctx.cleanDescription(desc)
//   ctx.stripCodeFenceJson(text)
//   ctx.normalizeSpace(s)
//   ctx.normalizeHost(host)
//   ctx.hostOf(url)
//   ctx.normalizeCompanyKey(input)
//   ctx.isLowQualityLocalizedTitle(value)
//   ctx.mergeRequirements(a, b)
//   ctx.callLLM(messages, opts)
//   ctx.isAnyModelAvailable()
//   ctx.extractRequirements(desc)
//   ctx.structureJobDescription(rawText, sourceLang)
//   ctx.htmlToStructuredText(html)
//   ctx.aiEnrichThinDescription(job, sourceLang)
//   ctx.aiLocalizationCalls (getter/setter via ctx.getAiLocalizationCalls() / ctx.incrAiLocalizationCalls())
//   ctx.deeplFallbackToLlm (getter/setter via ctx.getDeeplFallbackToLlm() / ctx.incrDeeplFallbackToLlm())

export function shouldForceLocalizationForJob(job = {}, ctx = {}) {
  const { FORCE_LOCALIZE_COMPANY_KEYS, FORCE_LOCALIZE_WORKDAY, normalizeCompanyKey: nck, normalizeHost: nh, hostOf: ho } = ctx;
  if (!FORCE_LOCALIZE_COMPANY_KEYS || !nck) return false;
  const key = nck(job.companyKey || job.company || '');
  if (key && FORCE_LOCALIZE_COMPANY_KEYS.has(key)) return true;
  const host = nh(ho(job.url || ''));
  if (FORCE_LOCALIZE_COMPANY_KEYS.has(nck(host))) return true;
  if (FORCE_LOCALIZE_WORKDAY && (/(^|[.-])vfc\.com$/.test(host) || host.includes('myworkdayjobs.com'))) return true;
  return false;
}

/**
 * Decide whether SKIP_AI_TRANSLATION must enqueue a job that reached the
 * localization branch. Complete locale maps are not work by themselves: only
 * a pre-existing flag or changed/new source keeps them queued. Missing
 * baseline evidence deliberately fails closed, as do genuinely incomplete
 * maps, so this never hides new jobs or translation defects.
 */
export function shouldMarkSkipAiRetranslation(job, {
  crawlerKey = job?.companyKey,
  sourceLang = job?.sourceLang || null,
  minDescriptionChars = 120,
} = {}) {
  if (job?.needsRetranslation === true) return true;
  if (!hasCompleteLocaleTextCoverage(job, { sourceLang, minDescriptionChars })) return true;
  const previous = getRetranslationBaselineEntry(crawlerKey, job);
  if (!previous || previous.flagged) return true;
  return previous.hash !== retranslationSourceHash(job);
}

/**
 * A complete map can still translate the previous source text. Keep its
 * retranslation marker through SKIP_AI_TRANSLATION until the central drain
 * has rebuilt the non-source slots from the changed body.
 */
export function hasRetranslationBaselineSourceDrift(job, crawlerKey = job?.companyKey) {
  const previous = getRetranslationBaselineEntry(crawlerKey, job);
  return Boolean(previous && !previous.flagged && previous.hash !== retranslationSourceHash(job));
}

/**
 * FRO-549 may recache only jobs with no outstanding retranslation signal.
 * The pre-localization filter removes spurious signals; every marker still
 * present here is either an older queue entry, an incomplete locale map, or
 * a source change and must survive SKIP_AI_TRANSLATION.
 */
export function shouldKeepSkipAiRetranslation(job, crawlerKey = job?.companyKey) {
  return job?.needsRetranslation === true
    || hasRetranslationBaselineSourceDrift(job, crawlerKey);
}

export function isLocalizationAllowedForJob(job = {}, ctx = {}) {
  const { LOCALIZE_ONLY_COMPANY_KEYS, normalizeCompanyKey: nck, normalizeHost: nh, hostOf: ho } = ctx;
  if (!(LOCALIZE_ONLY_COMPANY_KEYS instanceof Set) || LOCALIZE_ONLY_COMPANY_KEYS.size === 0) return true;
  const key = nck(job.companyKey || job.company || '');
  if (key && LOCALIZE_ONLY_COMPANY_KEYS.has(key)) return true;
  const host = nh(ho(job.url || ''));
  if (LOCALIZE_ONLY_COMPANY_KEYS.has(nck(host))) return true;
  return false;
}

export function hasUntranslatedLocaleDescriptions(job = {}, ctx = {}) {
  const clean = ctx.cleanDescription || cleanDescriptionDCC;
  const LOCALES = ctx.LOCALES || DEFAULT_LOCALES;
  const sourceDescCandidates = sourceLocaleTextCandidates(job, 'description');
  const sourceDescText = sourceLocaleTextForTranslation(job, 'description', 120);
  const sourceDesc = clean(sourceDescText);
  if (!sourceDesc) return false;
  const sourceLang = normalizeJobLocale(job?.sourceLang) || detectLanguage(sourceDesc, 'en');
  // Use the source-locale description as length reference (richer than base after harden)
  const srcLocaleDesc = normalizeForLengthComparison(
    String(job?.descriptionByLocale?.[sourceLang] || sourceDesc)
  );
  const srcLen = srcLocaleDesc.length;
  for (const locale of LOCALES) {
    if (locale === sourceLang) continue;
    const localized = clean(job?.descriptionByLocale?.[locale] || '');
    if (!localized) return true;
    if (sourceDescCandidates.some((source) => isDescriptionSourceCopy(localized, source))) return true;
    // Thin translation check: if source is substantial and locale is <70%, needs work
    if (srcLen >= 500) {
      const normLocale = normalizeForLengthComparison(localized);
      if (normLocale.length > 0 && normLocale.length < srcLen * 0.7) return true;
    }
  }
  // Also flag jobs explicitly marked for retranslation
  if (job.needsRetranslation) return true;
  return false;
}

export function hasUntranslatedLocaleTitles(job = {}, ctx = {}) {
  const LOCALES = ctx.LOCALES || DEFAULT_LOCALES;
  const ns = ctx.normalizeSpace || ((s) => String(s || '').replace(/\s+/g, ' ').trim());
  const sourceLang = jobTitleSourceLang(job, detectLanguage(job?.description || '', 'en'));
  const sourceTitle = ns(job?.titleByLocale?.[sourceLang] || '') || ns(job?.title || '');
  if (!sourceTitle) return false;
  for (const locale of LOCALES) {
    if (locale === sourceLang) continue;
    const localized = ns(job?.titleByLocale?.[locale] || '');
    if (!localized) return true;
    if (localized.toLowerCase() === sourceTitle.toLowerCase()) return true;
  }
  return false;
}

export async function aiTranslateJobDescriptionDCC({ description, locale, sourceLang = 'en', minChars = 120 }, ctx = {}) {
  const {
    cleanDescription: clean, buildAiCacheKey, getCachedAiResponse, setCachedAiResponse,
    AI_CACHE_RAW_SENTINEL, callLLM, stripCodeFenceJson: scfj,
  } = ctx;
  const floor = Math.max(minChars, 40);
  const cleanDesc = (clean || cleanDescriptionDCC)(description || '');
  if (!cleanDesc || cleanDesc.length < floor) return '';
  if (locale === sourceLang) return cleanDesc;
  // Not a translation, whatever its length: an answer carrying the model's
  // reasoning, or one stuck in a repetition loop («Risk-Lights-Lights-…»)
  // compared with this source (ai-output-fidelity.mjs). Applied to every
  // candidate this function can return or cache, and to what the cache returns.
  const unusable = (text) => Boolean(detectAiReasoningLeak(text)
    || detectDegenerateRepetition(text, { references: [cleanDesc] }));
  const acceptableDescription = (text) => typeof text === 'string'
    && text.length >= floor
    && text.toLowerCase() !== cleanDesc.toLowerCase()
    && !unusable(text)
    && isAcceptableTranslation(cleanDesc, text);

  // Argos/Opus/NLLB and the free cascade only support the site's four
  // published locales. Keep an unsupported source (currently Romansh) out of
  // those paths: a passthrough or heuristic result would publish the source
  // text under it/fr/de/en. The cloud LLM is the only translation provider
  // allowed to handle this source; when it is unavailable the empty result
  // deliberately leaves the job queued with needsRetranslation.
  if (isUnsupportedSourceLang(sourceLang)) {
    const cacheKey = buildAiCacheKey
      ? buildAiCacheKey('translate-desc-unsupported-source-v1', [cleanDesc, locale, sourceLang])
      : null;
    if (cacheKey && getCachedAiResponse) {
      const cached = getCachedAiResponse(cacheKey);
      if (acceptableDescription(cached)) return cached;
    }
    if (!hasLiveTranslationModel(ctx) || typeof callLLM !== 'function') return '';
    const prompt = [
      `Translate this job description from ${sourceLanguageLabel(sourceLang)} to ${locale}.`,
      'Rules:',
      '- Keep company names, product names, acronyms, and proper nouns unchanged.',
      '- Do not invent or add facts.',
      '- Preserve every paragraph, section, bullet, and detail without summarizing.',
      '- Return only the translated text, without markdown fences or commentary.',
      '',
      cleanDesc,
    ].join('\n');
    try {
      const text = await callLLM([{ role: 'user', content: prompt }], { temperature: 0.1, maxTokens: 8192, jsonMode: false });
      const translated = (clean || cleanDescriptionDCC)((scfj || stripCodeFenceJson)(sanitizeAiOutput(String(text || ''))));
      if (acceptableDescription(translated)) {
        if (cacheKey && setCachedAiResponse) setCachedAiResponse(cacheKey, translated);
        return translated;
      }
    } catch { /* leave the job queued for the next LLM attempt */ }
    return '';
  }

  // Local pipeline first
  const localPipeline = await translateTextWithLocalPipeline({
    text: cleanDesc, sourceLang, targetLang: locale, kind: 'description', minChars: floor,
  });
  if (acceptableDescription(localPipeline)) return localPipeline;

  // AI cache check
  if (buildAiCacheKey && getCachedAiResponse) {
    const cacheKey = buildAiCacheKey('translate-desc-v2', [cleanDesc, locale, sourceLang]);
    const fromCache = getCachedAiResponse(cacheKey);
    // A stored answer that leaks or loops is dropped and recomputed, never
    // replayed.
    const cachedUnusable = typeof fromCache === 'string' && fromCache !== AI_CACHE_RAW_SENTINEL
      && !acceptableDescription(fromCache);
    if (cachedUnusable && ctx.deleteCachedAiResponse) ctx.deleteCachedAiResponse(cacheKey);
    if (typeof fromCache === 'string' && !cachedUnusable) {
      if (fromCache !== AI_CACHE_RAW_SENTINEL) return fromCache;
      const sentinelFallback = await freeTranslateObserved(ctx, { text: cleanDesc, sourceLang, targetLang: locale, fieldType: 'description' });
      if (acceptableDescription(sentinelFallback)) {
        setCachedAiResponse(cacheKey, sentinelFallback);
        return sentinelFallback;
      }
      return '';
    }
    // DeepL first
    const { text: deepl, passthrough: deeplPassthrough } = await freeTranslateObservedDetailed(ctx, { text: cleanDesc, sourceLang, targetLang: locale, fieldType: 'description' });
    if (acceptableDescription(deepl)) {
      setCachedAiResponse(cacheKey, deepl);
      return deepl;
    }
    // Passthrough rifiutato: due casi opposti sotto lo stesso ''. Da #7750 la
    // cascata rende '' sia coi motori giu' sia quando i motori RISPONDONO
    // rendendo la sorgente verbatim. Ma «i motori hanno reso la sorgente» non
    // dimostra «il testo e' gia' nella lingua target»: la misura che motiva
    // #7750 e' il verso opposto, cioe' body che avevano bisogno di traduzione e
    // che i tier gratuiti hanno echeggiato. Su quegli echi genuini l'LLM
    // traduce davvero e la sua uscita viene pubblicata, quindi il rung resta.
    // Si salta il modello SOLO quando il testo e' verificabilmente gia' nel
    // locale richiesto: li' la chiamata riprodurrebbe cio' che abbiamo gia' e
    // il controllo `translated !== cleanDesc` la scarterebbe comunque.
    // Il gate vuole un PAVIMENTO DI CONFIDENZA, non l'argmax nudo: il fallback
    // a `sourceLang` di `detectLanguageWithConfidence` scatta solo sotto i 50
    // caratteri, mentre qui `cleanDesc` ha gia' passato il floor (>= 120), quindi
    // su un body misto (annuncio bilingue de/en) l'argmax puo' coincidere col
    // locale con una confidenza vicina a zero. Li' saltare l'LLM E memoizzare la
    // sentinella renderebbe PERMANENTE la sorgente pubblicata sotto /de/ (il ramo
    // cache-hit ritenta solo la cascata, che ri-passthrough-a). Soglia 0.65, la
    // stessa di ogni altra decisione locale-mismatch del repo (guard di cache qui
    // sotto, mark-mistranslated-jobs, flag-wrong-locale-descriptions): sotto
    // soglia si cade nell'LLM, cioe' il verso sicuro.
    const descLangDet = detectLanguageWithConfidence(cleanDesc, sourceLang);
    if (deeplPassthrough && descLangDet.confidence >= 0.65 && descLangDet.lang === locale) {
      setCachedAiResponse(cacheKey, AI_CACHE_RAW_SENTINEL);
      return '';
    }
    // LLM fallback
    const prompt = [
      `Translate this job description from ${sourceLang} to ${locale}.`,
      'Rules:',
      '- Keep company names, product names, acronyms unchanged.',
      '- Do not invent or add new facts.',
      '- Preserve the COMPLETE content — translate every paragraph, section, and detail without summarizing or shortening.',
      '- Keep clear paragraphs and preserve meaning.',
      '- Return only translated text, no markdown, no quotes.',
      '',
      cleanDesc,
    ].join('\n');
    if (hasLiveTranslationModel(ctx)) {
      if (ctx.incrDeeplFallbackToLlm) ctx.incrDeeplFallbackToLlm();
      try {
        const text = await callLLM([{ role: 'user', content: prompt }], { temperature: 0.1, maxTokens: 8192, jsonMode: false });
        const translated = (clean || cleanDescriptionDCC)((scfj || stripCodeFenceJson)(sanitizeAiOutput(String(text || ''))));
        if (acceptableDescription(translated)) {
          setCachedAiResponse(cacheKey, translated);
          return translated;
        }
      } catch { /* fallback below */ }
    }
    const fallback = await freeTranslateObserved(ctx, { text: cleanDesc, sourceLang, targetLang: locale, fieldType: 'description' });
    if (acceptableDescription(fallback)) {
      setCachedAiResponse(cacheKey, fallback);
      return fallback;
    }
    setCachedAiResponse(cacheKey, AI_CACHE_RAW_SENTINEL);
    return '';
  }

  // No cache — simple free-translate fallback
  const simple = await freeTranslateObserved(ctx, { text: cleanDesc, sourceLang, targetLang: locale, fieldType: 'description' });
  return acceptableDescription(simple) ? simple : '';
}

// ── Protected brand names ───────────────────────────────────────────────────
// Brand names must NEVER be translated. Sorted longest-first to avoid partial matches.
const PROTECTED_BRAND_NAMES = [
  'THE NORTH FACE', 'BOTTEGA VENETA', 'DOLCE & GABBANA', 'ERMENEGILDO ZEGNA',
  'SALVATORE FERRAGAMO', 'RALPH LAUREN', 'HUGO BOSS', 'LOUIS VUITTON',
  'MICHAEL KORS', 'KATE SPADE', 'NORTH FACE', 'TIMBERLAND', 'NAPAPIJRI',
  'BALENCIAGA', 'BURBERRY', 'GIVENCHY', 'VALENTINO', 'MONCLER', 'VERSACE',
  'DICKIES', 'ARMANI', 'CHANEL', 'FENDI', 'GUCCI', 'PRADA', 'TIFFANY',
  'ADIDAS', 'REEBOK', 'UNIQLO', 'NIKE', 'PUMA', 'VANS', 'ZARA', 'DIOR',
  'IKEA', 'H&M',
].sort((a, b) => b.length - a.length);

const _brandRegexCache = new Map();
function _brandRegex(brand) {
  let re = _brandRegexCache.get(brand);
  if (!re) {
    re = new RegExp(brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    _brandRegexCache.set(brand, re);
  }
  return re;
}

/**
 * Post-process a translated title to restore brand names that were accidentally translated.
 * Compares segment-by-segment (split by dash/en-dash separators) and restores any segment
 * that contained a protected brand in the original but was altered in the translation.
 */
function restoreProtectedBrands(original, translated) {
  if (!translated || !original || translated === original) return translated;
  const SEP_RE = /\s*[-–—]\s*/;
  const origParts = original.split(SEP_RE);
  const transParts = translated.split(SEP_RE);
  if (origParts.length < 2 || origParts.length !== transParts.length) return translated;

  let changed = false;
  for (let i = 0; i < origParts.length; i++) {
    for (const brand of PROTECTED_BRAND_NAMES) {
      const re = _brandRegex(brand);
      if (re.test(origParts[i]) && !re.test(transParts[i])) {
        transParts[i] = origParts[i].trim();
        changed = true;
        break;
      }
    }
  }
  if (!changed) return translated;
  const sepMatch = translated.match(SEP_RE);
  return transParts.join(sepMatch ? sepMatch[0] : ' - ');
}

// Common Italian job-title words that should NOT appear in non-IT translations.
// Used as a post-translation quality gate to catch untranslated fragments.
const IT_TITLE_WORDS = new Set('assemblaggio,imballo,imballaggio,collaudo,edile,cantiere,geometra,impiegato,impiegata,responsabile,tecnico,tecnica,ingegnere,manutenzione,magazzino,produzione,qualita,logistica,vendita,pulizia,operaio,operaia,conduttore,conduttrice,contabile,elettricista,meccanico,meccanica,direttore,direttrice,gestione,amministrazione,segretario,segretaria,cuoco,cuoca,cameriere,cameriera,operatore,operatrice,educatore,educatrice,infermiere,infermiera,fisioterapista,caporeparto,servizio,ricercatore,ricercatrice,architetto,laboratorio,metrologia,saldatore,fresatore,tornitore,verniciatore,carrozziere,falegname,muratore,carpentiere,idraulico,giardiniere,autista,magazziniere,addetto,addetta,apprendista,collaboratore,collaboratrice'.split(','));

function titleHasItalianWords(text, targetLocale) {
  if (targetLocale === 'it') return false;
  const words = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/).filter(w => w.length > 4);
  return words.some(w => IT_TITLE_WORDS.has(w));
}

// Common German job-title words that should NOT appear in non-DE translations.
// Catches partially translated titles (e.g. "Collaboratore/trice Mitarbeiterin Kueche").
const DE_TITLE_WORDS = new Set('mitarbeiter,mitarbeiterin,mitarbeiterinnen,schichtleiter,schichtleiterin,betriebsmechaniker,betriebsmechanikerin,betriebselektriker,betriebselektrikerin,verkaufer,verkauferin,filialleiter,filialleiterin,sicherheitsbeauftragter,fleischfachmann,fleischfachfrau,fleischfachassistent,fleischfachassistentin,ausbildung,ausbildungsverantwortlicher,ausbildungsverantwortliche,instandhaltungstechniker,produktionsmitarbeiter,sachbearbeiter,sachbearbeiterin,kundenberater,kundenberaterin,warenlager,kueche,stall,bezirksleitung,kaufmann,kauffrau,anlagenfuehrer,anlagenfuehrerin,vertriebsinnendienst,betriebskalkulation,lebensmittelpraktiker,lebensmittelpraktikerin,lebensmitteltechnik,reinigung,logistiker,logistikerin'.split(','));

function titleHasGermanWords(text, targetLocale) {
  if (targetLocale === 'de') return false;
  const words = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ue/g, 'ue').split(/[^a-z]+/).filter(w => w.length > 4);
  return words.some(w => DE_TITLE_WORDS.has(w));
}

export async function aiTranslateJobTitleDCC(args, ctx = {}) {
  const translated = await aiTranslateJobTitleUnguardedDCC(args, ctx);
  const dropped = dropOffensiveTitleTranslation(translated, args?.title, args?.locale);
  return dropped === null ? '' : dropped;
}

async function aiTranslateJobTitleUnguardedDCC({ title, locale, sourceLang = 'en' }, ctx = {}) {
  const {
    buildAiCacheKey, getCachedAiResponse, setCachedAiResponse,
    AI_CACHE_RAW_SENTINEL, callLLM,
    isLowQualityLocalizedTitle, normalizeSpace: ns,
  } = ctx;
  // Normalize gender-inclusive colon notation before any translation step.
  // "Lokführer:in" → "Lokführer/in", "Mitarbeiter:innen" → "Mitarbeiter/innen"
  // The colon-before-suffix pattern confuses AI models and causes truncated output.
  const normalizedTitle = (ns || normalize)(title || '');
  const cleanTitle = (sourceLang || '').toLowerCase().startsWith('de')
    ? normalizeGermanGenderForms(normalizedTitle).replace(/(\w):in(nen)?\b/gi, '$1/in$2')
    : normalizedTitle.replace(/(\w):in(nen)?\b/gi, '$1/in$2');
  // A provider title is input, not a safe fallback: the shared quality floor
  // must run before the same-locale passthrough and before any cache/LLM path.
  // Otherwise a one- or two-character source can be persisted verbatim.
  const sourceTitleIsUsable = hasUsableTitle(cleanTitle);
  if (!sourceTitleIsUsable) return '';
  if (locale === sourceLang) return cleanTitle;
  // Brand-name guard: restore any protected brand that a translator accidentally translated.
  const _rb = (t) => restoreProtectedBrands(cleanTitle, t);
  // A model answer ABOUT the request is never a title: «Sorry, I can't help
  // with that.», «I need to see the actual job title you want translated…»
  // (the retry prompt below, answered by an agentic transport), «Let me check
  // the translation cache files…». Rejected on every rung, and on a cache hit
  // too: `translate-title-v2` stored such answers and replayed them.
  const isMetaAnswer = (t) => isModelMetaAnswer(t, cleanTitle);
  const deterministicFallback = () => {
    const fallback = _rb(heuristicTranslateJobTitle(cleanTitle, locale));
    if (hasUsableTitle(fallback) && fallback.toLowerCase() !== cleanTitle.toLowerCase()
        && !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(fallback))) {
      return fallback;
    }
    return '';
  };

  // The local/free translation engines do not support an unsupported source
  // such as Romansh. Use the cloud LLM directly; if it is unavailable, use
  // only a known deterministic role-title translation. Unknown source titles
  // still return empty and remain queued instead of being copied verbatim.
  if (isUnsupportedSourceLang(sourceLang)) {
    const cacheKey = buildAiCacheKey
      ? buildAiCacheKey('translate-title-unsupported-source-v1', [cleanTitle, locale, sourceLang])
      : null;
    if (cacheKey && getCachedAiResponse) {
      const cached = getCachedAiResponse(cacheKey);
      if (cached && cached !== AI_CACHE_RAW_SENTINEL && hasUsableTitle(cached)
          && cached.toLowerCase() !== cleanTitle.toLowerCase() && !isMetaAnswer(cached)) return _rb(cached);
    }
    if (!hasLiveTranslationModel(ctx) || typeof callLLM !== 'function') {
      const fallback = deterministicFallback();
      if (fallback && cacheKey && setCachedAiResponse) setCachedAiResponse(cacheKey, fallback);
      return fallback;
    }
    const prompt = [
      `Translate this job title from ${sourceLanguageLabel(sourceLang)} to ${locale}.`,
      '- Translate the role naturally and completely.',
      '- Keep brand names, company names, acronyms, and proper nouns unchanged.',
      '- Return only the translated title, without quotes or commentary.',
      `Title: ${cleanTitle}`,
    ].join('\n');
    try {
      const text = await callLLM([{ role: 'user', content: prompt }], { temperature: 0.1, maxTokens: 80, jsonMode: false });
      const translated = _rb((ns || normalize)(sanitizeAiOutput(String(text || '')).replace(/^["']|["']$/g, '')));
      if (hasUsableTitle(translated) && translated.toLowerCase() !== cleanTitle.toLowerCase()
          && !isMetaAnswer(translated)
          && !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(translated))) {
        if (cacheKey && setCachedAiResponse) setCachedAiResponse(cacheKey, translated);
        return translated;
      }
    } catch { /* use the deterministic fallback below */ }
    const fallback = deterministicFallback();
    if (fallback && cacheKey && setCachedAiResponse) setCachedAiResponse(cacheKey, fallback);
    return fallback;
  }

  // Local pipeline first
  const localPipeline = await translateTextWithLocalPipeline({
    text: cleanTitle, sourceLang, targetLang: locale, kind: 'title', context: { title: cleanTitle }, minChars: MIN_TITLE_CHARS,
  });
  if (hasUsableTitle(localPipeline) && localPipeline.toLowerCase() !== cleanTitle.toLowerCase()
      && !isMetaAnswer(localPipeline)) return _rb(localPipeline);

  if (buildAiCacheKey && getCachedAiResponse) {
    const cacheKey = buildAiCacheKey('translate-title-v2', [cleanTitle, locale, sourceLang]);
    const fromCache = getCachedAiResponse(cacheKey);
    // A stored meta-answer is a cache MISS, not a sentinel: translate afresh
    // and let the result overwrite the entry.
    if (typeof fromCache === 'string' && !isMetaAnswer(fromCache)) {
      if (fromCache !== AI_CACHE_RAW_SENTINEL && hasUsableTitle(fromCache) &&
          fromCache.toLowerCase() !== cleanTitle.toLowerCase()) return _rb(fromCache);
      const sentinelFallback = await freeTranslateObserved(ctx, { text: cleanTitle, sourceLang, targetLang: locale });
      if (hasUsableTitle(sentinelFallback) && sentinelFallback.toLowerCase() !== cleanTitle.toLowerCase() &&
          !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(sentinelFallback))) {
        setCachedAiResponse(cacheKey, sentinelFallback);
        return _rb(sentinelFallback);
      }
      // A cache sentinel/short response is a failed target translation. Do
      // not turn the source title into a permanent locale copy.
      return '';
    }
    // DeepL / free-translate first
    const deepl = await freeTranslateObserved(ctx, { text: cleanTitle, sourceLang, targetLang: locale });
    if (hasUsableTitle(deepl) &&
        !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(deepl)) &&
        !titleHasItalianWords(deepl, locale) &&
        !titleLooksUntranslatedFromSource(deepl, sourceLang, locale)) {
      setCachedAiResponse(cacheKey, _rb(deepl));
      return _rb(deepl);
    }
    // If DeepL result has Italian remnants (or still reads as sourceLang), fall through to LLM
    // LLM fallback
    if (hasLiveTranslationModel(ctx)) {
      if (ctx.incrDeeplFallbackToLlm) ctx.incrDeeplFallbackToLlm();
      const prompt = [
        `Translate this job title to ${locale}.`,
        'Rules:',
        '- Translate ALL words to the target language — the title may contain words from multiple languages (e.g. Italian + English mix). Every word must be in the target language.',
        '- Keep brand names, company names, and acronyms (e.g. IPU, R&D, SAP) unchanged.',
        '- Translate role/function words naturally for the target locale.',
        '- Return only the translated title, no quotes, no extra text.',
        `Title: ${cleanTitle}`,
      ].join('\n');
      try {
        const text = await callLLM([{ role: 'user', content: prompt }], { temperature: 0.1, maxTokens: 80, jsonMode: false });
        let translated = (ns || normalize)(sanitizeAiOutput(String(text || '')).replace(/^["']|["']$/g, ''));
        if (isMetaAnswer(translated)) translated = '';
        // Post-check: if result still has Italian words in a non-IT locale, or
        // still reads as sourceLang for any other locale pair, retry with explicit instruction
        const stillHasItalianWords = titleHasItalianWords(translated, locale);
        const stillReadsAsSource = titleLooksUntranslatedFromSource(translated, sourceLang, locale);
        if (translated && (stillHasItalianWords || stillReadsAsSource) && callLLM) {
          const retryPrompt = stillHasItalianWords
            ? [
                `The translation still contains Italian words. Translate this job title COMPLETELY to ${locale}.`,
                `Italian words like "${translated.split(/[^a-zA-ZàèéìòùüäöüÄÖÜß]+/).filter(w => IT_TITLE_WORDS.has(w.toLowerCase())).join('", "')}" must be translated.`,
                `Title: ${translated}`,
                'Return ONLY the fully translated title.',
              ].join('\n')
            : [
                `The translation still reads as ${sourceLang}, not ${locale}. Translate this job title COMPLETELY to ${locale}.`,
                `Title: ${translated}`,
                'Return ONLY the fully translated title.',
              ].join('\n');
          try {
            const retry = await callLLM([{ role: 'user', content: retryPrompt }], { temperature: 0.2, maxTokens: 80, jsonMode: false });
            const retryClean = (ns || normalize)(sanitizeAiOutput(String(retry || '')).replace(/^["']|["']$/g, ''));
            if (hasUsableTitle(retryClean) &&
                !isMetaAnswer(retryClean) &&
                !titleHasItalianWords(retryClean, locale) &&
                !titleLooksUntranslatedFromSource(retryClean, sourceLang, locale) &&
                retryClean.toLowerCase() !== cleanTitle.toLowerCase()) {
              translated = retryClean;
            }
          } catch { /* keep first translation */ }
        }
        translated = _rb(translated);
        if (hasUsableTitle(translated) && translated.toLowerCase() !== cleanTitle.toLowerCase() &&
            !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(translated))) {
          setCachedAiResponse(cacheKey, translated);
          return translated;
        }
      } catch { /* fallback below */ }
    }
    const fallback = await freeTranslateObserved(ctx, { text: cleanTitle, sourceLang, targetLang: locale });
    if (hasUsableTitle(fallback) && fallback.toLowerCase() !== cleanTitle.toLowerCase()) {
      const restoredFallback = _rb(fallback);
      setCachedAiResponse(cacheKey, restoredFallback);
      return restoredFallback;
    }
    const heuristic = deterministicFallback();
    if (heuristic) {
      setCachedAiResponse(cacheKey, heuristic);
      return heuristic;
    }
    setCachedAiResponse(cacheKey, AI_CACHE_RAW_SENTINEL);
    return '';
  }

  // No cache — simple fallback
  const simple = await freeTranslateObserved(ctx, { text: cleanTitle, sourceLang, targetLang: locale });
  if (hasUsableTitle(simple) && simple.toLowerCase() !== cleanTitle.toLowerCase()) return _rb(simple);
  return deterministicFallback();
}

export async function aiLocalizeJobContentDCC({ title, company, location, description, requirements, sourceLang, titleSourceLang = sourceLang, maxLocales = 4, minChars = 120, requestedLocales }, ctx = {}) {
  if (!aiLocalizeJobContentDCC._cacheStats) {
    aiLocalizeJobContentDCC._cacheStats = { busted: 0 };
  }
  const {
    cleanDescription: clean, buildAiCacheKey, getCachedAiResponse, setCachedAiResponse,
    AI_CACHE_RAW_SENTINEL, callLLM, stripCodeFenceJson: scfj,
    normalizeSpace: ns, LOCALES,
  } = ctx;
  const cleanFn = clean || cleanDescriptionDCC;
  const nsFn = ns || normalize;
  const scfjFn = scfj || stripCodeFenceJson;
  const locales = LOCALES || DEFAULT_LOCALES;
  const floor = Math.max(minChars, 40);
  if (!description || description.length < Math.max(floor, 180)) return null;
  const descriptionSourceLocale = String(sourceLang || 'en').trim().toLowerCase();
  const titleSourceLocale = String(titleSourceLang || sourceLang || 'en').trim().toLowerCase();
  const canTranslateTitle = titleSourceLocale === descriptionSourceLocale;
  const titleForBodySource = canTranslateTitle ? title : '';
  const targetLocales = (requestedLocales ?? locales.slice(0, maxLocales)).filter((l) => l !== sourceLang);
  if (targetLocales.length === 0) return null;
  const unsupportedSource = isUnsupportedSourceLang(sourceLang);

  // Local pipeline first
  const localPipeline = unsupportedSource
    ? null
    : await localizeJobContentWithPipeline({
        title: titleForBodySource, company, location, description, requirements, sourceLang, targetLocales,
      });
  if (localPipeline) return localPipeline;

  if (!buildAiCacheKey || !getCachedAiResponse) return null;

  const cacheKey = buildAiCacheKey(unsupportedSource ? 'localize-job-unsupported-source-v2' : 'localize-job-v3', [
    nsFn(title || ''), titleSourceLocale, nsFn(company || ''), nsFn(location || ''),
    sourceLang || 'en', targetLocales.join(','),
    JSON.stringify((requirements || []).map((x) => nsFn(String(x))).filter(Boolean).slice(0, 16)),
    cleanFn(description || ''),
  ]);
  const fromCache = getCachedAiResponse(cacheKey);
  if (fromCache === AI_CACHE_RAW_SENTINEL) {
    if (unsupportedSource) return null;
    const cleanedSource = cleanFn(description || '');
    if (cleanedSource.length < floor) return null;
    const sentinelOut = {
      [sourceLang]: {
        title: titleForBodySource,
        description: cleanedSource,
        requirements: Array.isArray(requirements) ? requirements.map((x) => nsFn(String(x))).filter(Boolean).slice(0, 8) : [],
      },
    };
    for (const locale of targetLocales) {
      // eslint-disable-next-line no-await-in-loop
      const desc = await freeTranslateObserved(ctx, { text: cleanedSource, sourceLang: sourceLang || 'en', targetLang: locale, fieldType: 'description' });
      if (desc && desc.length >= floor && isAcceptableTranslation(cleanedSource, desc)) {
        // eslint-disable-next-line no-await-in-loop
        const localizedTitle = canTranslateTitle
          ? await freeTranslateObserved(ctx, { text: title, sourceLang: sourceLang || 'en', targetLang: locale })
          : '';
        sentinelOut[locale] = { title: localizedTitle || titleForBodySource, description: desc, requirements: [] };
      }
    }
    if (Object.keys(sentinelOut).length > 1) {
      setCachedAiResponse(cacheKey, sentinelOut);
      return sentinelOut;
    }
    return null;
  }
  if (fromCache && typeof fromCache === 'object' && !Array.isArray(fromCache)) {
    // Cache quality guard: bust the cache if any target locale contains untranslated
    // content (source-language text in a non-source locale slot), or a
    // structure-flattened list (source had bullets, cached candidate has none —
    // #3721: pre-fix cache entries persisted this indefinitely since only new
    // translations ran through isAcceptableTranslation's structure check).
    // Use language detection + exact-match check to catch both identical copies and
    // slightly reformatted copies that didn't actually get translated.
    const cleanSource = cleanFn(description || '');
    const cleanSourceLower = cleanSource.toLowerCase();
    const hasBadLocale = targetLocales.some((locale) => {
      const localeData = fromCache[locale];
      if (!localeData?.description) return true; // missing = bad
      // A stored refusal/clarification as the title busts the entry too.
      if (canTranslateTitle && isModelMetaAnswer(nsFn(localeData.title || ''), title || '')) return true;
      if (unsupportedSource) {
        const cachedTitle = nsFn(localeData.title || '');
        if (canTranslateTitle && (!hasUsableTitle(cachedTitle) || cachedTitle.toLowerCase() === nsFn(title || '').toLowerCase())) return true;
      }
      const cleanLocale = cleanFn(localeData.description);
      // Exact copy check
      if (cleanLocale.toLowerCase() === cleanSourceLower) return true;
      // Language detection: if a non-source locale is detected as the source language,
      // the "translation" is likely just the source text with minor edits
      if (cleanLocale.length >= 100) {
        const detected = detectLanguage(cleanLocale, locale);
        if (detected === sourceLang && detected !== locale) return true;
      }
      if (!isAcceptableTranslation(cleanSource, cleanLocale)) return true;
      return false;
    });
    if (hasBadLocale) {
      aiLocalizeJobContentDCC._cacheStats.busted++;
      console.log(`   ⚠️ Cache guard busted: "${title?.slice(0,40)}" key=${cacheKey?.slice(0,12)}…`);
      const { deleteCachedAiResponse: delCache } = ctx;
      if (delCache) delCache(cacheKey);
      // Fall through to LLM/free-translate path
    } else {
      return fromCache;
    }
  }

  if (!hasLiveTranslationModel(ctx)) {
    if (unsupportedSource) return null;
    const cleanedSource = cleanFn(description || '');
    if (cleanedSource.length < floor) return null;
    const out = {
      [sourceLang]: {
        title: titleForBodySource,
        description: cleanedSource,
        requirements: Array.isArray(requirements) ? requirements.map((x) => nsFn(String(x))).filter(Boolean).slice(0, 8) : [],
      },
    };
    for (const locale of targetLocales) {
      // eslint-disable-next-line no-await-in-loop
      const desc = await freeTranslateObserved(ctx, { text: cleanedSource, sourceLang: sourceLang || 'en', targetLang: locale, fieldType: 'description' });
      if (desc && desc.length >= floor && isAcceptableTranslation(cleanedSource, desc)) {
        // eslint-disable-next-line no-await-in-loop
        const localizedTitle = canTranslateTitle
          ? await freeTranslateObserved(ctx, { text: title, sourceLang: sourceLang || 'en', targetLang: locale })
          : '';
        out[locale] = { title: localizedTitle || titleForBodySource, description: desc, requirements: [] };
      }
    }
    return Object.keys(out).length > 1 ? out : null;
  }

  const prompt = [
    'You are a multilingual job content editor for SEO.',
    `Translate this job posting into these locales: ${targetLocales.join(', ')}. Do NOT include the source locale (${sourceLanguageLabel(sourceLang)}) — it will be kept as-is.`,
    'CRITICAL: preserve the COMPLETE original content — every section, paragraph, bullet point, and detail MUST appear in each translation. Do NOT omit, condense, or truncate any part of the description.',
    'Keep company, role, location and requirements consistent with source.',
    `Return STRICT JSON only with keys: ${targetLocales.join(',')}.`,
    canTranslateTitle
      ? 'Each locale object must contain:'
      : 'Each locale object must contain description and requirements only:',
    canTranslateTitle
      ? '- title: localized job title in the TARGET locale language (do not keep source language title unless it is only brand/acronym), concise, no embellishments'
      : `Do not translate or return a title; the title source is ${sourceLanguageLabel(titleSourceLocale)} and is localized separately.`,
    '- description: FULL translation of the complete description preserving all paragraphs and sections (use \\n\\n between paragraphs)',
    '- requirements: array of max 8 concise bullet strings',
    '',
    ...(canTranslateTitle ? [`title: ${title}`] : []),
    `company: ${company}`,
    `location: ${location}`,
    `sourceLanguage: ${sourceLanguageLabel(sourceLang)}`,
    `requirements: ${JSON.stringify((requirements || []).slice(0, 8))}`,
    `description: ${description}`,
  ].join('\n');

  try {
    const text = await callLLM([{ role: 'user', content: prompt }], { temperature: 0.2, maxTokens: 16384, jsonMode: true });
    const parsed = JSON.parse(scfjFn(sanitizeAiOutput(text)));
    const out = {};
    const cleanedSource = cleanFn(description || '');
    if (cleanedSource.length >= floor) {
      out[sourceLang] = {
        title: titleForBodySource,
        description: cleanedSource,
        requirements: Array.isArray(requirements) ? requirements.map((x) => nsFn(String(x))).filter(Boolean).slice(0, 8) : [],
      };
    }
    for (const locale of targetLocales) {
      const item = parsed?.[locale];
      if (!item || typeof item !== 'object') continue;
      // A refusal or a request for the input is not a title: dropped here, the
      // source title stands in and the repair selector re-queues the slot.
      const answeredTitle = canTranslateTitle ? nsFn(sanitizeAiOutput(item.title || '')) : '';
      const localizedTitle = isModelMetaAnswer(answeredTitle, title || '') ? '' : answeredTitle;
      const desc = cleanFn(sanitizeAiOutput(item.description || ''));
      const req = Array.isArray(item.requirements)
        ? item.requirements.map((x) => nsFn(String(x))).filter(Boolean).slice(0, 8)
        : [];
      const titleIsUsable = hasUsableTitle(localizedTitle)
        && (!unsupportedSource || localizedTitle.toLowerCase() !== nsFn(title || '').toLowerCase());
      if (desc.length >= floor && isAcceptableTranslation(cleanedSource, desc)
          && (!unsupportedSource || !canTranslateTitle || titleIsUsable)) {
        out[locale] = { title: localizedTitle || titleForBodySource, description: desc, requirements: req };
      }
    }
    const missingLocales = targetLocales.filter((l) => !out[l]);
    if (!unsupportedSource && missingLocales.length > 0 && cleanedSource.length >= floor) {
      for (const locale of missingLocales) {
        // eslint-disable-next-line no-await-in-loop
        const desc = await freeTranslateObserved(ctx, { text: cleanedSource, sourceLang: sourceLang || 'en', targetLang: locale, fieldType: 'description' });
        if (desc && desc.length >= floor && isAcceptableTranslation(cleanedSource, desc)) {
          // eslint-disable-next-line no-await-in-loop
          const localizedTitle = canTranslateTitle
            ? await freeTranslateObserved(ctx, { text: title, sourceLang: sourceLang || 'en', targetLang: locale })
            : '';
          out[locale] = { title: localizedTitle || titleForBodySource, description: desc, requirements: [] };
        }
      }
    }
    if (Object.keys(out).length > 0) {
      setCachedAiResponse(cacheKey, out);
      return out;
    }
  } catch {
    if (unsupportedSource) {
      setCachedAiResponse(cacheKey, AI_CACHE_RAW_SENTINEL);
      return null;
    }
    const cleanedFallback = cleanFn(description || '');
    if (cleanedFallback.length >= floor) {
      const fallbackOut = {
        [sourceLang]: {
          title: titleForBodySource,
          description: cleanedFallback,
          requirements: Array.isArray(requirements) ? requirements.map((x) => nsFn(String(x))).filter(Boolean).slice(0, 8) : [],
        },
      };
      for (const locale of targetLocales) {
        // eslint-disable-next-line no-await-in-loop
        const desc = await freeTranslateObserved(ctx, { text: cleanedFallback, sourceLang: sourceLang || 'en', targetLang: locale, fieldType: 'description' });
        if (desc && desc.length >= floor && isAcceptableTranslation(cleanedFallback, desc)) {
          // eslint-disable-next-line no-await-in-loop
          const localizedTitle = canTranslateTitle
            ? await freeTranslateObserved(ctx, { text: title, sourceLang: sourceLang || 'en', targetLang: locale })
            : '';
          fallbackOut[locale] = { title: localizedTitle || titleForBodySource, description: desc, requirements: [] };
        }
      }
      if (Object.keys(fallbackOut).length > 1) {
        setCachedAiResponse(cacheKey, fallbackOut);
        return fallbackOut;
      }
    }
  }
  setCachedAiResponse(cacheKey, AI_CACHE_RAW_SENTINEL);
  return null;
}

/**
 * Orchestrate full locale enrichment for a single job.
 * This is the main localization entry point.
 * @param {object} job
 * @param {object} crawlerConfig
 * @param {object} ctx - localization pipeline context (see comment above)
 */
export async function enrichJobLocalesDCC(job, crawlerConfig, ctx = {}) {
  const {
    LOCALES, cleanDescription: clean, normalizeSpace: ns, mergeRequirements: mr,
    isLowQualityLocalizedTitle, extractRequirements: exReq,
    htmlToStructuredText: h2st, structureJobDescription: strDesc, aiEnrichThinDescription: enrichThin,
  } = ctx;
  const locales = LOCALES || DEFAULT_LOCALES;
  const cleanFn = clean || cleanDescriptionDCC;
  const nsFn = ns || normalize;
  const mrFn = mr || ((a, b) => [...new Set([...(a || []), ...(b || [])])]);
  const exReqFn = exReq || extractRequirementsFromText;
  const h2stFn = h2st || htmlToStructuredTextDCC;

  const pending = ctx.retranslationLocales;
  const hasScopedRepair = Array.isArray(pending);
  const repairLocales = hasScopedRepair
    ? locales.filter((locale) => pending.includes(locale))
    : locales;
  if (repairLocales.length === 0) return job;

  const out = { ...job, titleByLocale: { ...job.titleByLocale }, descriptionByLocale: { ...job.descriptionByLocale } };
  repairJobTranslationSemanticsInPlace(out);
  const titleByLocale = (out.titleByLocale && typeof out.titleByLocale === 'object') ? { ...out.titleByLocale } : {};
  const currentByLocale = (out.descriptionByLocale && typeof out.descriptionByLocale === 'object') ? { ...out.descriptionByLocale } : {};
  const localeDescFloor = crawlerConfig?.minDescriptionChars || 120;
  const flatSourceDescription = String(out.description || '').trim();
  // Publisher-authored records pin their declared source language (see
  // pinnedTitleSourceLang) — AI localization must never treat the employer's
  // own copy as a "wrong language" slot to overwrite.
  const pinnedLang = pinnedTitleSourceLang(out);
  const declaredSourceLang = normalizeJobLocale(out.sourceLang);
  const sourceLang = normalizeJobLocale(pinnedLang) || declaredSourceLang || detectLanguage(out.description || '', 'en');
  const sourceRecord = { ...out, sourceLang };
  let resolvedSourceDescription = sourceLocaleTextForTranslation(
    sourceRecord,
    'description',
    localeDescFloor,
  );
  if (resolvedSourceDescription) {
    // Keep the crawled flat field intact: the post-translation structure gate
    // needs it to detect a localized slot that flattened away source bullets.
    // Only fill it when the legacy field is genuinely absent.
    if (!flatSourceDescription) out.description = resolvedSourceDescription;
    currentByLocale[sourceLang] = resolvedSourceDescription;
  }
  const forceLocalization = shouldForceLocalizationForJob(out, ctx);
  const titleSourceLang = jobTitleSourceLang({ ...out, sourceLang }, sourceLang);
  const sourceTitle = nsFn(titleByLocale[titleSourceLang] || '') || nsFn(out.title || '');
  if (sourceTitle) titleByLocale[titleSourceLang] = sourceTitle;

  const titleVerdictFor = (locale, text) => (hasScopedRepair
    ? titleLooksUntranslatedForRepair : titleLooksUntranslated)({
    englishTitle: titleByLocale.en,
    title: nsFn(text || ''),
    sourceTitle,
    sourceLang: titleSourceLang,
    targetLocale: locale,
    company: out.company || '',
    location: out.addressLocality || out.location || '',
  });

  /**
   * A slot the repair queue is already paying for. `needsRetranslation` means a
   * flagger (hardenJobLocaleFields, ensureLocaleFields, the post-gate at the
   * bottom of this function) judged this job broken, and relocalize-pending-jobs
   * hands at most ~100 such jobs per run to the translators — so re-translating
   * a partially-translated title here costs bounded quota. Without this the
   * repair could never close: the two title writers below both refuse any slot
   * that is non-empty and not a byte-copy of the source, which is precisely what
   * a partial translation is (the dominant failure, 96.9% of broken slots). The
   * job would be flagged, queued, force-localized, skipped, still flagged, and
   * suppressed after MAX_RETRANSLATION_ATTEMPTS without one repair attempt.
   * On an ordinary (unflagged) crawl the old "leave it alone" rule stands.
   */
  const isQueuedBrokenTitle = (locale, text) => {
    if (!out.needsRetranslation && !hasScopedRepair) return false;
    const value = nsFn(text || '');
    if (!value) return false;
    // Generic labels are deploy-safe placeholders emitted for unmapped
    // unsupported-source titles. Treat the exact placeholder as queued work,
    // otherwise a valid-looking label would permanently bypass title repair.
    if (isUnsupportedSourceLang(titleSourceLang) &&
        value.toLowerCase() === safeUnsupportedSourceTitle(locale).toLowerCase()) {
      return true;
    }
    // A refusal or a request for the input reads as a fine English title to
    // the language verdict below; the repair selector queued it for this.
    if (isModelMetaAnswer(value, sourceTitle)) return true;
    return titleVerdictFor(locale, value).untranslated;
  };

  const titleNeedsLocalization = repairLocales
    .filter((l) => l !== titleSourceLang)
    .some((locale) => {
      const localizedTitle = nsFn(titleByLocale[locale] || '');
      if (!localizedTitle) return true;
      // Glued-together words (e.g. "Direttoredifiliale") never self-correct:
      // the checks below all treat a non-empty, non-source-copy title as
      // "already translated", so a static garbled title stays flagged here
      // on every run until a fresh translation replaces it.
      if (hasConcatenatedWords(localizedTitle, locale)) return true;
      if (isQueuedBrokenTitle(locale, localizedTitle)) return true;
      // S3 (2026-08-10): the source-copy case used to be waved through whenever
      // any OTHER non-source locale differed from the source ("genuinely
      // multilingual title"). That is the reported bug — a DE-source job with
      // translated EN/FR and an untranslated IT slot had the IT check suppressed
      // by EN and FR. The question is asked per slot now, via the shared
      // primitive, which needs no cross-locale corroboration by construction.
      //
      // Deliberately still only the source-COPY reason on the unflagged path:
      // widening this to the full verdict would set titleNeedsLocalization on
      // ~30% of jobs on EVERY ordinary crawl, and this branch is not covered by
      // `hasBudget` (see shouldRunTitleLocalization below) — i.e. it would spend
      // translator quota unbounded. Partial titles reach the translators through
      // the flagged path above instead, at the repair queue's own pace.
      return sourceTitle ? titleVerdictFor(locale, localizedTitle).reason === 'source-copy' : false;
    });

  // Count locale coverage: a locale is "covered" if it has an adequate description
  // that is NOT an untranslated copy of the source. Italian copies in EN/DE/FR slots
  // should NOT count as translated content. Thin translations (AI stubs) also don't count.
  const sourceDescriptionCandidates = sourceLocaleTextCandidates(out, 'description');
  const sourceDescription = resolvedSourceDescription;
  const cleanSourceDesc = cleanFn(sourceDescription);
  const srcDescForThinCheck = nsFn(sourceDescription);
  const coverage = locales.filter((l) => {
    const text = nsFn(currentByLocale[l] || '');
    if (text.length < localeDescFloor) return false;
    // Source-language slot is always considered covered
    if (l === sourceLang) return true;
    // Check if the locale description is just a copy of the source (untranslated)
    const cleanLocale = cleanFn(currentByLocale[l] || '');
    if (sourceDescriptionCandidates.some((source) =>
      source.length >= localeDescFloor && isDescriptionSourceCopy(cleanLocale, source))) return false;
    // Thin translation check: if translation is < 45% of source length, it's likely
    // a boilerplate stub ("Company X is hiring for Y role..."), not a real translation.
    if (srcDescForThinCheck.length >= 500 && text.length < srcDescForThinCheck.length * 0.45) return false;
    // Structure parity (#3721/#3836): a translation that flattened away the
    // source's bulleted list is a fossil from the pre-fix cascade/merge — it
    // must not count as covered, or the flattened copy persists forever.
    if (isStructureFlattenedCopy(cleanSourceDesc, cleanLocale)) return false;
    return true;
  }).length;
  const hasBudget = (ctx.getAiLocalizationCalls ? ctx.getAiLocalizationCalls() : 0) < (crawlerConfig?.aiLocalizationMaxJobsPerRun || 0) || forceLocalization;
  const canUseAi = hasLiveTranslationModel(ctx);
  const localizationEnabled = Boolean(crawlerConfig?.aiLocalizationEnabled) || forceLocalization;

  const shouldRunDescriptionLocalization =
    localizationEnabled && hasBudget && (coverage < locales.length || forceLocalization) &&
    resolvedSourceDescription.length >= Math.max(localeDescFloor, 80) && (canUseAi || forceLocalization);

  const shouldRunTitleLocalization =
    localizationEnabled && sourceTitle.length >= 3 && (titleNeedsLocalization || forceLocalization);

  if (!shouldRunDescriptionLocalization && !shouldRunTitleLocalization) {
    // Only re-flag if the job genuinely has missing locales AND was skipped due to
    // budget/AI exhaustion. Do NOT re-flag jobs that are already complete — this was
    // causing 140+ complete jobs to be re-flagged every run (infinite loop).
    if (coverage < locales.length || titleNeedsLocalization) {
      if (!hasBudget) {
        out.needsRetranslation = true;
      } else if (!canUseAi && !forceLocalization) {
        out.needsRetranslation = true;
      }
    }
    return out;
  }

  // ── SKIP_AI_TRANSLATION: skip AI enrichment, mark for later translation ──
  if (process.env.SKIP_AI_TRANSLATION === '1') {
    out.titleByLocale = titleByLocale;
    out.descriptionByLocale = currentByLocale;
    if (shouldMarkSkipAiRetranslation(out, {
      crawlerKey: crawlerConfig?.crawlerKey || crawlerConfig?.companyKey || out.companyKey,
      sourceLang,
      minDescriptionChars: localeDescFloor,
    })) {
      out.needsRetranslation = true;
    }
    return out;
  }

  // ── Cache bust for needsRetranslation jobs ──────────────────────────────
  // When a job is explicitly flagged for retranslation, the existing cached
  // translations are the ones that failed isIncomplete() checks. Serving them
  // again creates an infinite loop: cache hit → same bad translations →
  // isIncomplete() still true → flag stays → next run hits cache again.
  // Bust the cache entries so fresh AI calls are made.
  if ((out.needsRetranslation || hasScopedRepair) && ctx.buildAiCacheKey && ctx.deleteCachedAiResponse) {
    const { buildAiCacheKey: bck, deleteCachedAiResponse: delCache } = ctx;
    const targetLocales = repairLocales.slice(0, 4).filter((l) => l !== sourceLang);
    // Bust the main multi-locale localization cache
    const titleSourceLocale = String(titleSourceLang || sourceLang || 'en').trim().toLowerCase();
    const mainKey = bck(
      isUnsupportedSourceLang(sourceLang) ? 'localize-job-unsupported-source-v2' : 'localize-job-v3',
      [
        nsFn(sourceTitle || ''), titleSourceLocale, nsFn(out.company || ''), nsFn(out.location || ''),
        sourceLang || 'en', targetLocales.join(','),
        JSON.stringify((out.requirements || []).map((x) => nsFn(String(x))).filter(Boolean).slice(0, 16)),
        cleanFn(resolvedSourceDescription),
      ],
    );
    delCache(mainKey);
    // Bust per-locale description + title caches
    const cleanDesc = cleanFn(resolvedSourceDescription);
    const sourceTitleText = nsFn(sourceTitle || '');
    const cleanTitle = titleSourceLocale.startsWith('de')
      ? normalizeGermanGenderForms(sourceTitleText).replace(/(\w):in(nen)?\b/gi, '$1/in$2')
      : sourceTitleText.replace(/(\w):in(nen)?\b/gi, '$1/in$2');
    for (const locale of repairLocales) {
      if (locale !== sourceLang) delCache(bck('translate-desc-v2', [cleanDesc, locale, sourceLang]));
      if (locale !== titleSourceLang && cleanTitle) {
        delCache(bck('translate-title-v2', [cleanTitle, locale, titleSourceLang]));
      }
    }
  }

  // Structure flat descriptions before AI localization
  const rawDesc = resolvedSourceDescription;
  const hasMarkdownStructure = /^## /m.test(rawDesc) && ((rawDesc.match(/\n/g) || []).length >= 3);
  if (shouldRunDescriptionLocalization && rawDesc.length >= 100 && !hasMarkdownStructure) {
    const hasHtml = hasHtmlTags(rawDesc);
    if (hasHtml) {
      const structuredFromHtml = h2stFn(rawDesc);
      if (structuredFromHtml && structuredFromHtml.length >= 120) {
        resolvedSourceDescription = structuredFromHtml;
        out.description = resolvedSourceDescription;
        currentByLocale[sourceLang] = structuredFromHtml;
      }
    } else if (strDesc) {
      const structured = await strDesc(rawDesc, sourceLang);
      if (structured !== rawDesc) {
        resolvedSourceDescription = structured;
        out.description = resolvedSourceDescription;
        currentByLocale[sourceLang] = structured;
      }
    }
  }

  // Centralized thin-description enrichment
  const currentDesc = nsFn(resolvedSourceDescription);
  const hasExtractedData =
    (Array.isArray(out._migrosResponsibilities) && out._migrosResponsibilities.length > 0) ||
    (Array.isArray(out._migrosBenefits) && out._migrosBenefits.length > 0) ||
    (Array.isArray(out.requirements) && out.requirements.length > 0);
  if (shouldRunDescriptionLocalization && currentDesc.length < 500 && hasExtractedData && canUseAi && enrichThin) {
    const enrichedDesc = await enrichThin({ ...out, description: resolvedSourceDescription }, sourceLang);
    if (enrichedDesc && enrichedDesc !== resolvedSourceDescription && enrichedDesc.length > currentDesc.length) {
      resolvedSourceDescription = enrichedDesc;
      out.description = resolvedSourceDescription;
      currentByLocale[sourceLang] = enrichedDesc;
    }
  }

  const aiLocalized = shouldRunDescriptionLocalization && canUseAi
    ? await aiLocalizeJobContentDCC({
        title: sourceTitle, company: out.company, location: out.location,
        description: resolvedSourceDescription, requirements: out.requirements || [],
        sourceLang, titleSourceLang, minChars: localeDescFloor, requestedLocales: repairLocales,
      }, ctx)
    : null;
  if (shouldRunDescriptionLocalization && ctx.incrAiLocalizationCalls) ctx.incrAiLocalizationCalls();

   const reqByLocale = (out.requirementsByLocale && typeof out.requirementsByLocale === 'object') ? { ...out.requirementsByLocale } : {};
  if (aiLocalized) {
    for (const locale of repairLocales) {
      const localized = aiLocalized[locale];
      if (!localized) continue;
      // CRITICAL: Never overwrite the source-lang title with AI output.
      // The canonical title comes from the crawler (out.title) and must be preserved.
      // AI can hallucinate the source-lang title (e.g. "Console Assicuravo" instead of "Consulente Assicurativo").
      if (localized.title && localized.title.length >= 4 && !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(localized.title))
          && locale !== titleSourceLang) {
        titleByLocale[locale] = localized.title;
      }
      if (localized.description && localized.description.length >= localeDescFloor
          && isAcceptableTranslation(cleanFn(resolvedSourceDescription), cleanFn(localized.description))) {
        currentByLocale[locale] = localized.description;
      }
      const mergedReq = mrFn(reqByLocale[locale] || [], localized.requirements || []);
      if (mergedReq.length > 0) reqByLocale[locale] = mergedReq;
    }
  }
  if (shouldRunTitleLocalization) {
    // Parallelize per-locale title translations (IT→EN + IT→DE + IT→FR concurrently)
    const titleJobs = repairLocales
      .filter((locale) => {
        if (locale === titleSourceLang) return false;
        const localizedTitle = nsFn(titleByLocale[locale] || '');
        // D5: "non-empty and not a byte-copy ⇒ already translated" is what froze
        // partially-translated titles forever. A slot the repair queue is
        // already paying for is re-translated instead of skipped.
        if (isQueuedBrokenTitle(locale, localizedTitle)) return true;
        if (localizedTitle && localizedTitle.toLowerCase() !== sourceTitle.toLowerCase() &&
            !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(localizedTitle))) return false;
        return true;
      })
      .map(async (locale) => {
        const forced = await aiTranslateJobTitleDCC({ title: sourceTitle, locale, sourceLang: titleSourceLang }, ctx);
        if (hasUsableTitle(forced) && forced.toLowerCase() !== sourceTitle.toLowerCase() &&
            !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(forced))) {
          return { locale, title: forced };
        }
        // The heuristic contains only explicit, quality-reviewed title mappings;
        // it is safe for unsupported sources because an unmapped title is
        // returned unchanged and therefore rejected below.
        const fallback = heuristicTranslateJobTitle(sourceTitle, locale);
        if (hasUsableTitle(fallback) && fallback.toLowerCase() !== sourceTitle.toLowerCase() &&
            !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(fallback))) {
          return { locale, title: fallback };
        }
        return null;
      });
    const titleResults = await Promise.allSettled(titleJobs);
    for (const result of titleResults) {
      if (result.status === 'fulfilled' && result.value) {
        titleByLocale[result.value.locale] = result.value.title;
      }
    }
  }

  const currentSourceDescriptionCandidates = [...new Set(
    [currentByLocale[sourceLang], ...sourceLocaleTextCandidates(out, 'description')]
      .map((value) => String(value ?? '').trim())
      .filter((value) => Boolean(value) && !detectAiReasoningLeak(value)),
  )];
  const currentSourceDescription = currentSourceDescriptionCandidates.find(
    (value) => value.length >= localeDescFloor,
  ) || currentSourceDescriptionCandidates[0] || '';

  // Strict fallback for forced companies — parallelize per-locale
  if (forceLocalization) {
    const sourceDesc = cleanFn(currentSourceDescription);
    const forceJobs = repairLocales
      .filter((locale) => locale !== sourceLang)
      .map(async (locale) => {
        const curDesc = cleanFn(currentByLocale[locale] || '');
        // Also retranslate thin stubs (< 45% of source) — these are AI boilerplate, not real translations
        const isThinStub = sourceDesc.length >= 500 && curDesc.length > 0 && curDesc.length < sourceDesc.length * 0.45;
        // An explicit queue request forces the description in the selected
        // locale. Legacy jobs enter this loop for every non-source locale.
        // Structure parity (#3721/#3836): also retranslate fossil translations that
        // flattened away the source's bulleted list (pre-fix cascade/merge output).
        const needsDesc = !curDesc || curDesc.length < localeDescFloor
          || currentSourceDescriptionCandidates.some((source) =>
            source.length >= localeDescFloor && isDescriptionSourceCopy(curDesc, source))
          || isThinStub || out.needsRetranslation || hasScopedRepair ||
          isStructureFlattenedCopy(sourceDesc, curDesc);
        let desc = null;
        if (needsDesc) {
          // Use source locale description as translation input (clean text)
          desc = await aiTranslateJobDescriptionDCC({
            description: currentSourceDescription, locale, sourceLang, minChars: localeDescFloor,
          }, ctx);
        }
        const currentTitle = nsFn(titleByLocale[locale] || '');
        let title = null;
        // Same D5 unfreeze as the titleJobs filter above: the forced path also
        // refused every non-empty, non-byte-copy slot, so the "strict fallback
        // for forced companies" — the path relocalize-pending-jobs drives — could
        // not repair the partial translations it was queued to repair.
        if (locale !== titleSourceLang &&
            (!currentTitle || currentTitle.toLowerCase() === sourceTitle.toLowerCase() ||
             isQueuedBrokenTitle(locale, currentTitle))) {
          const translated = await aiTranslateJobTitleDCC({ title: sourceTitle, locale, sourceLang: titleSourceLang }, ctx);
          if (hasUsableTitle(translated) && translated.toLowerCase() !== sourceTitle.toLowerCase() &&
              !(isLowQualityLocalizedTitle && isLowQualityLocalizedTitle(translated))) {
            title = translated;
          }
        }
        return { locale, desc, title };
      });
    const forceResults = await Promise.allSettled(forceJobs);
    for (const result of forceResults) {
      if (result.status !== 'fulfilled' || !result.value) continue;
      const { locale, desc, title } = result.value;
      if (desc && isAcceptableTranslation(sourceDesc, cleanFn(desc)) && cleanFn(desc).length >= localeDescFloor) {
        currentByLocale[locale] = desc;
        const mergedReq = mrFn(reqByLocale[locale] || [], exReqFn(desc));
        if (mergedReq.length > 0) reqByLocale[locale] = mergedReq;
      }
      if (title) titleByLocale[locale] = title;
    }
  }

  // Inline truncation detection — use source LOCALE description (not raw base description)
  // because base description can contain unparsed HTML boilerplate (e.g. SuccessFactors nav)
  const TRUNCATION_RATIO = 0.40;
  const sourceDescForTrunc = cleanFn(currentSourceDescription);
  const sourceDescLenForTrunc = sourceDescForTrunc.length;
  if (sourceDescLenForTrunc >= 200) {
    for (const locale of repairLocales) {
      if (locale === sourceLang) continue;
      const localized = cleanFn(currentByLocale[locale] || '');
      if (localized.length > 0 && localized.length < sourceDescLenForTrunc * TRUNCATION_RATIO) {
        // eslint-disable-next-line no-await-in-loop
        const retranslated = await aiTranslateJobDescriptionDCC({
          description: currentSourceDescription, locale, sourceLang, minChars: localeDescFloor,
        }, ctx);
        if (retranslated && cleanFn(retranslated).length > localized.length) {
          currentByLocale[locale] = retranslated;
        }
      }
    }
  }

  // Cross-locale copy detection
  const sourceDescNorm = cleanFn(currentSourceDescription);
  if (sourceDescNorm.length >= localeDescFloor) {
    for (const locale of repairLocales) {
      if (locale === sourceLang) continue;
      const localizedNorm = cleanFn(currentByLocale[locale] || '').toLowerCase();
      if (localizedNorm && currentSourceDescriptionCandidates.some((source) =>
        source.length >= localeDescFloor && isDescriptionSourceCopy(localizedNorm, source))) {
        // eslint-disable-next-line no-await-in-loop
        const translated = await aiTranslateJobDescriptionDCC({
          description: currentSourceDescription, locale, sourceLang, minChars: localeDescFloor,
        }, ctx);
        if (translated && !currentSourceDescriptionCandidates.some((source) =>
          source.length >= localeDescFloor && isDescriptionSourceCopy(translated, source))) {
          currentByLocale[locale] = translated;
        }
      }
    }
  }

  out.titleByLocale = titleByLocale;
  out.descriptionByLocale = currentByLocale;
  repairJobTranslationSemanticsInPlace(out);
  out.requirementsByLocale = reqByLocale;

  // Post-translation quality gate: if any translated title still contains leftover
  // source-language words/phrasing, keep needsRetranslation=true so the next
  // pipeline run retries with fresh quotas. Checks against titleSourceLang (not
  // hardcoded 'it') so DE-source (and other non-IT-source) crawlers are covered too.
  for (const locale of locales) {
    if (locale === titleSourceLang) continue;
    if (titleHasItalianWords(titleByLocale[locale], locale) ||
        titleLooksUntranslatedFromSource(titleByLocale[locale], titleSourceLang, locale)) {
      out.needsRetranslation = true;
      break;
    }
  }

  const sourceStructureDesc = cleanFn(out.description) || cleanFn(currentByLocale[sourceLang] || '');
  if (sourceStructureDesc && locales.some((locale) => locale !== sourceLang
      && isStructureFlattenedCopy(sourceStructureDesc, cleanFn(currentByLocale[locale] || '')))) {
    out.needsRetranslation = true;
  }

  return out;
}

export async function enrichJobLocalesWithRetryDCC(job, crawlerConfig, ctx = {}, maxAttempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await enrichJobLocalesDCC(job, crawlerConfig, ctx);
    } catch (error) {
      lastError = error;
      // Shared single source of truth for "whole free-model pool transiently
      // exhausted" (see ai-models.mjs:isQuotaExhaustedError). Falls back to a
      // minimal inline check only if ai-models failed to import (in which case
      // no AI calls ran, so this branch is effectively unreachable).
      const quotaExhausted = _aiModels?.isQuotaExhaustedError
        ? _aiModels.isQuotaExhaustedError(error)
        : String(error?.message || '').toLowerCase().includes('all ai models failed');
      if (quotaExhausted) break;
      if (attempt < maxAttempts) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
  }
  const slug = job?.slug || job?.id || 'unknown';
  const message = lastError?.message || String(lastError || 'unknown error');
  console.warn(`\u26a0\ufe0f  Localization failed for ${slug}: ${message}`);
  return job;
}

// ── End FRO-234: Localization pipeline ──────────────────────────────────

/**
 * Italian-slug repair that runs after the translation pass. Same authority and
 * same derivation as the quality-repair loop of hardenJobLocaleFields: a slug
 * the immutable registry pins is never re-derived from the title. This pass
 * used to skip the registry and undo the pin hardenJobLocaleFields had just
 * restored, so a pinned slug with a German word in it (`…-fachfrau-mann-…`)
 * moved at every crawl and moved back at every regenerate-slugs-by-locale run.
 *
 * @param {object} job mutated in place
 * @param {() => object} getRegistry lazy slug-registry loader
 * @returns {boolean} true when the Italian slug changed
 */
function repairItalianSlugAfterTranslation(job, getRegistry) {
  const itSlug = String(job.slugByLocale?.it || '').trim();
  if (itSlug.length <= 20) return false;
  const company = String(job.company || '').trim();
  // Judge the title portion only: a German word in the employer's name is fine.
  const companySuffix = slugifyLocalizedLabel(company);
  let titlePart = itSlug;
  if (companySuffix.length >= 5) {
    const idx = itSlug.indexOf(companySuffix.substring(0, 10));
    if (idx > 3) titlePart = itSlug.substring(0, idx).replace(/-+$/, '');
  }
  if (!needsItalianSlugRepair(titlePart)) return false;

  const itTitle = String(job.titleByLocale?.it || '').trim();
  if (!itTitle) return false;
  const titleSourceLang = jobTitleSourceLang(job, job.sourceLang || 'it');
  const pinned = registryPinnedLocaleSlug(
    getRegisteredSlugForWrite(job, getRegistry()), 'it', titleSourceLang, sourceSlugPinContext(job, titleSourceLang),
  );
  const slugTitle = titleSourceLang === 'it'
    ? itTitle
    : losslessSlugTitle(itTitle, String(job.title || '').trim()).trim();
  const location = String(job.addressLocality || job.location || '').trim();
  const next = pinned || slugifyLocalizedLabel([slugTitle, company, location].filter(Boolean).join(' '));
  if (!next || next === itSlug) return false;

  const slugsBefore = { ...job.slugByLocale };
  const masterBefore = String(job.slug || '').trim();
  job.slugByLocale.it = next;
  if (masterBefore === itSlug) job.slug = next;
  captureLostSlugs(job, slugsBefore, masterBefore);
  return true;
}

export async function translateMissingJobLocales({
  dataJobsPath,
  isTargetJob = null,
  maxJobs = 0,
  minDescriptionChars = 120,
  companySlug = '',
  retranslationFlagFilter = null,
}) {
  if (!dataJobsPath || !fs.existsSync(dataJobsPath)) {
    return { changed: false, translated: 0, total: 0, details: [] };
  }
  hardenJobLocaleFields({ dataJobsPath });
  const raw = readJsonFile(dataJobsPath);
  if (!Array.isArray(raw)) {
    return { changed: false, translated: 0, total: 0, details: [] };
  }

  let changed = false;
  let translated = 0;
  const details = [];
  const concurrency = Math.max(1, Math.min(6, intFromEnv('JOBS_LOCALE_TRANSLATION_CONCURRENCY', 3)));

  // A crawler may have baseline evidence that a marker hardening just raised
  // is spurious. Run its narrow filter after hardening but before candidates
  // are ordered and their translation-cache entries can be bypassed.
  if (typeof retranslationFlagFilter === 'function') {
    const dropped = Number(retranslationFlagFilter(raw)) || 0;
    if (dropped > 0) changed = true;
  }

  const filtered = isTargetJob ? raw.filter(isTargetJob) : raw;
  // FRO-327: prioritize jobs marked for retranslation (failed in a previous run)
  const candidates = filtered.sort((a, b) => {
    const aNeedsRetranslation = a.needsRetranslation ? 1 : 0;
    const bNeedsRetranslation = b.needsRetranslation ? 1 : 0;
    return bNeedsRetranslation - aNeedsRetranslation;
  });
  const retranslationCount = candidates.filter(j => j.needsRetranslation).length;
  if (retranslationCount > 0) {
    console.log(`  🔁 ${retranslationCount} jobs marked for retranslation — processing first`);
  }
  const limit = maxJobs > 0 ? Math.min(maxJobs, candidates.length) : candidates.length;

  // ── Translation cache (FRO-324) ──
  // Disable cache during tests to avoid cross-run interference
  const cacheEnabled = !process.env.VITEST;
  const slug = companySlug || (candidates.length > 0 ? deriveCompanySlug(candidates) : 'unknown');
  const translationCache = cacheEnabled ? loadTranslationCache(slug) : {};
  let cacheHits = 0;
  let cacheMisses = 0;
  let cacheUpdated = false;

  // ── SKIP_AI_TRANSLATION mode ──
  // When SKIP_AI_TRANSLATION=1 (set by orchestrator), cache hits still apply
  // but cache misses skip AI calls and mark jobs with needsRetranslation.
  // The centralized translate-pending pipeline handles them later.
  const skipAiTranslation = process.env.SKIP_AI_TRANSLATION === '1';
  let skipAiMarkedCount = 0;
  let skipAiSuppressedCount = 0;

  let cursor = 0;

  const worker = async () => {
    while (cursor < limit) {
      const i = cursor;
      cursor += 1;
      const job = candidates[i];
      const baseTitle = String(job.title || '').trim();
      const baseDesc = String(job.description || '').trim();

      // ── Translation cache check (FRO-324) ──
      const jobCacheKey = job.slug || job.id || `job-${i}`;
      const contentHash = computeContentHash(baseTitle, baseDesc);
      const cached = translationCache[jobCacheKey];
      // FRO-327: skip cache for jobs needing retranslation
      if (cached && cached.hash === contentHash && isTranslationCacheValid(cached) && !job.needsRetranslation) {
        // Content unchanged and cache is fresh — apply cached translations
        if (!job.titleByLocale || typeof job.titleByLocale !== 'object') job.titleByLocale = {};
        if (!job.descriptionByLocale || typeof job.descriptionByLocale !== 'object') job.descriptionByLocale = {};
        const cacheApplied = applyTranslationCache(job, cached);
        if (cacheApplied) {
          changed = true;
          translated += 1;
          details.push({ company: job.company, slug: job.slug, sourceLang: 'cache' });
        }
        // Quality gate: even with a valid cache, check for thin translations.
        // The cache may hold old truncated AI output that should be retranslated.
        // IMPORTANT: use baseDesc (authoritative description) as reference, NOT the
        // cached source locale — the cache itself may contain a truncated source.
        const sourceLangForCache = job.sourceLang || detectTextLocale(baseDesc || baseTitle, 'it').lang;
        const normBaseLenForCache = normalizeForLengthComparison(baseDesc).length;
        const hasThinCached = normBaseLenForCache >= 500 && DEFAULT_LOCALES.some((l) => {
          if (l === sourceLangForCache) return false;
          const d = normalizeForLengthComparison(String(job.descriptionByLocale?.[l] || ''));
          return d.length > 0 && d.length < normBaseLenForCache * 0.7;
        });
        if (hasThinCached) {
          // Thin translations in cache — skip cache, fall through to retranslation
          cacheMisses += 1;
        } else {
          cacheHits += 1;
          continue;
        }
      } else {
        cacheMisses += 1;
      }

      // ── SKIP_AI_TRANSLATION: cache miss → mark for retranslation, skip AI ──
      if (skipAiTranslation) {
        if (!job.titleByLocale || typeof job.titleByLocale !== 'object') job.titleByLocale = {};
        if (!job.descriptionByLocale || typeof job.descriptionByLocale !== 'object') job.descriptionByLocale = {};
        // Ensure source locale slots are populated
        const detectedBodyLang = detectLang(baseDesc || baseTitle, 'it');
        const titleLang = jobTitleSourceLang({ ...job, sourceLang: detectedBodyLang, title: baseTitle }, detectedBodyLang);
        const descLang = pinnedTitleSourceLang(job) || detectTextLocale(baseDesc || baseTitle, detectedBodyLang).lang;
        let sourceLocaleFilled = false;
        if (baseTitle && !job.titleByLocale[titleLang]) {
          job.titleByLocale[titleLang] = baseTitle;
          sourceLocaleFilled = true;
        }
        if (baseDesc && !job.descriptionByLocale[descLang]) {
          job.descriptionByLocale[descLang] = baseDesc;
          sourceLocaleFilled = true;
        }
        if (sourceLocaleFilled) changed = true;
        // FRO-549: If all locale titles are already translated, a cache miss (hash
        // mismatch or missing entry) should not force retranslation. Recache the
        // current state with the new hash to prevent infinite flagging loops.
        const srcTitleLower = baseTitle.trim().toLowerCase();
        const titlesComplete = DEFAULT_LOCALES.every(
          (l) => String(job.titleByLocale[l] || '').trim().length >= 3,
        );
        const someNonSourceTranslated = DEFAULT_LOCALES
          .filter((l) => l !== titleLang)
          .some((l) => {
            const t = String(job.titleByLocale[l] || '').trim().toLowerCase();
            return t && t !== srcTitleLower;
          });
        const completeTextCoverage = hasCompleteLocaleTextCoverage(job, {
          sourceLang: descLang || titleLang,
          minDescriptionChars,
        });
        const keepRetranslationMarker = shouldKeepSkipAiRetranslation(job);
        if (titlesComplete && someNonSourceTranslated && completeTextCoverage && !keepRetranslationMarker) {
          // Translations complete — update cache so next run gets a hit
          translationCache[jobCacheKey] = buildCacheEntry(job, contentHash);
          cacheUpdated = true;
          if (job.needsRetranslation) { delete job.needsRetranslation; changed = true; }
        } else {
          if (job.localeMismatchSuppressed && !sourceChangedSinceSuppression(job, baseDesc)) {
            skipAiSuppressedCount += 1;
            continue;
          }
          job.needsRetranslation = true;
          skipAiMarkedCount += 1;
          changed = true;
        }
        continue;
      }

      const pinnedJobLang = pinnedTitleSourceLang(job);
      const detectedJobLang = pinnedJobLang || detectLang(baseDesc || baseTitle, 'it');
      let titleSourceLang = jobTitleSourceLang(
        { ...job, sourceLang: detectedJobLang, title: baseTitle },
        detectedJobLang,
      );
      // Same hold as hardenJobLocaleFields: this path writes titleByLocale and
      // descriptionByLocale from these two values too, so an unheld flip here
      // damages the record identically.
      let sourceLang = pinnedJobLang || holdSourceLang(job, baseDesc || baseTitle, titleSourceLang);
      if (!pinnedJobLang && sourceLang !== detectedJobLang) {
        titleSourceLang = jobTitleSourceLang(
          { ...job, sourceLang, title: baseTitle },
          sourceLang,
        );
      }
      let jobTranslated = false;

      if (!job.titleByLocale || typeof job.titleByLocale !== 'object') job.titleByLocale = {};
      if (!job.descriptionByLocale || typeof job.descriptionByLocale !== 'object') job.descriptionByLocale = {};

      // Same guard as hardenJobLocaleFields: a 1-2 char `job.title` never
      // overwrites a usable title already in the source slot.
      if (
        baseTitle &&
        normalize(String(job.titleByLocale[titleSourceLang] || '')) !== normalize(baseTitle) &&
        (hasUsableTitle(baseTitle) || !hasUsableTitle(job.titleByLocale[titleSourceLang]))
      ) {
        job.titleByLocale[titleSourceLang] = baseTitle;
      }
      const currentSourceDesc = String(job.descriptionByLocale[sourceLang] || '').trim();
      // Restore base as source-locale when the locale copy is empty, too short,
      // or has lost significant content vs the authoritative base (threshold: 85%).
      // Compare NORMALIZED lengths to avoid false positives from whitespace differences.
      // Guard: never overwrite clean locale content with raw HTML garbage base.
      const baseHasHtmlGarbage = countHtmlTags(baseDesc) > 10;
      const normBaseDesc = normalizeForLengthComparison(baseDesc);
      const normCurrentSource = normalizeForLengthComparison(currentSourceDesc);
      const sourceContentRatio = normCurrentSource.length / Math.max(1, normBaseDesc.length);
      // Structure parity (#3721/#3836): a flattened same-language copy keeps ~100%
      // of the collapsed length, so the 85% rule alone never repairs it (see
      // hardenJobLocaleFields for the full rationale).
      const sourceCopyLostStructure = !baseHasHtmlGarbage &&
        isStructureFlattenedCopy(baseDesc, currentSourceDesc);
      const shouldRestoreSourceDesc =
        !!baseDesc &&
        !baseHasHtmlGarbage &&
        baseDesc.length >= minDescriptionChars &&
        (!currentSourceDesc || sourceContentRatio < 0.85 || sourceCopyLostStructure);
      if (shouldRestoreSourceDesc) {
        job.descriptionByLocale[sourceLang] = baseDesc;
        jobTranslated = true;
        // Cascade: if source was truncated (or structure-flattened), derived
        // translations are also bad. Clear them so the loop below retranslates
        // from the restored source.
        if (currentSourceDesc && (sourceContentRatio < 0.85 || sourceCopyLostStructure)) {
          job.needsRetranslation = true;
        }
      }

      const sourceTitle = String(job.titleByLocale[titleSourceLang] || baseTitle).trim();
      let sourceDesc = String(job.descriptionByLocale[sourceLang] || baseDesc).trim();

      // If the detected source description is garbage (same as base which is page chrome),
      // look for the best available translation to use as the actual source for translations.
      const sourceIsGarbage = sourceDesc.length < 120 ||
        normalize(sourceDesc) === normalize(baseDesc) && /^(Zum Hauptinhalt|Skip to|Aller au|Vai al|Springe)/i.test(baseDesc);
      if (sourceIsGarbage) {
        let bestLang = sourceLang;
        let bestLen = 0;
        for (const l of DEFAULT_LOCALES) {
          const d = String(job.descriptionByLocale[l] || '').trim();
          if (d.length > bestLen && normalize(d) !== normalize(baseDesc)) {
            bestLen = d.length;
            bestLang = l;
          }
        }
        if (bestLen >= 120 && bestLang !== sourceLang) {
          const prevSourceLang = sourceLang;
          sourceLang = bestLang;
          sourceDesc = String(job.descriptionByLocale[bestLang]).trim();
          console.log(`  ℹ️ ${baseTitle}: using [${bestLang}] (${bestLen} chars) as translation source instead of garbage [${prevSourceLang}]`);
        }
      }

      for (const locale of DEFAULT_LOCALES) {
        const currentTitle = String(job.titleByLocale[locale] || '').trim();
        const currentDesc = String(job.descriptionByLocale[locale] || '').trim();
        // Title contamination: source-language text sitting in a non-source slot.
        //
        // S3 (2026-08-10): this said "Mirrors isIncomplete() logic: only flag when
        // no other locale was translated (avoids false positives on
        // international/corporate titles)" — the same cross-locale escape hatch,
        // plus `detectJobTitleLocaleDetails(...) >= 0.65`, which is measured at a
        // 55.0% miss rate on broken titles. isIncomplete() no longer works that
        // way, so the comment had stopped being true as well as the code.
        //
        // Gated on `needsRetranslation` on purpose, exactly as in
        // enrichJobLocalesDCC: a flagged job is in the repair queue (≤100
        // jobs/run) and re-translating its title costs bounded quota, whereas
        // applying the full verdict on every ordinary crawl would put ~30% of
        // jobs through the translators every pass. The source-COPY case is
        // already covered unconditionally by the third clause below.
        const isTitleContaminated = locale !== titleSourceLang &&
          currentTitle.length >= 8 &&
          Boolean(job.needsRetranslation) &&
          titleLooksUntranslated({
            title: currentTitle,
            sourceTitle,
            sourceLang: titleSourceLang,
            targetLocale: locale,
            company: job.company || '',
            location: job.addressLocality || job.location || '',
          }).untranslated;
        const titleNeedsWork =
          !currentTitle ||
          isTitleContaminated ||
          (locale !== titleSourceLang && normalize(currentTitle) === normalize(sourceTitle));
        const sourceDescriptionIsRich = sourceDesc.length >= minDescriptionChars;
        const isGarbageCopy = currentDesc && normalize(currentDesc) === normalize(baseDesc) &&
          baseDesc.length < 400 && /^(Zum Hauptinhalt|Skip to|Aller au|Vai al|Springe)/i.test(baseDesc);
        // Quality gate: translation is suspiciously thin compared to source.
        // A faithful translation should be ≥70% of source length. Below that,
        // the AI likely truncated, summarized, or produced a boilerplate fallback.
        // Use normalized lengths to avoid false positives from whitespace differences.
        const normCurrentDesc = normalizeForLengthComparison(currentDesc);
        const normSourceDesc = normalizeForLengthComparison(sourceDesc);
        const isThinTranslation =
          locale !== sourceLang &&
          normCurrentDesc.length > 0 &&
          normSourceDesc.length >= 500 &&
          normCurrentDesc.length < normSourceDesc.length * 0.7;
        // Cross-locale contamination: description detected as wrong language for this slot.
        // Aligned with isIncomplete() threshold (0.65) to prevent stuck jobs where the
        // cache serves contaminated translations that isIncomplete() rejects but
        // descNeedsWork previously accepted because the slot was non-empty.
        const isDescContaminated = locale !== sourceLang && currentDesc.length >= 80 && (() => {
          const det = detectLanguageWithConfidence(currentDesc, locale);
          return det.confidence >= 0.65 && det.lang !== locale && DEFAULT_LOCALES.includes(det.lang);
        })();
        const descNeedsWork =
          !currentDesc ||
          isGarbageCopy ||
          isThinTranslation ||
          isDescContaminated ||
          (sourceDescriptionIsRich && currentDesc.length < minDescriptionChars) ||
          (locale !== sourceLang && normalize(currentDesc) === normalize(sourceDesc)) ||
          // Structure parity (#3721/#3836): the source has a real bulleted list but
          // this stored translation has none — a fossil flattened by the pre-fix
          // free cascade / merge normalizeSpace. Retranslate; isAcceptableTranslation
          // below enforces structure parity on the replacement, so a flat candidate
          // can never re-enter the dataset.
          (locale !== sourceLang && isStructureFlattenedCopy(sourceDesc, currentDesc)) ||
          // When the source description was just restored from a richer base (85% rule),
          // force re-translation of all non-source locales — the old translations were
          // derived from the truncated source and are equally incomplete.
          (locale !== sourceLang && shouldRestoreSourceDesc && !!currentSourceDesc);

        if (locale === titleSourceLang) {
          if (!String(job.titleByLocale[locale] || '').trim() && sourceTitle) {
            job.titleByLocale[locale] = sourceTitle;
            jobTranslated = true;
          }
        } else if (titleNeedsWork && sourceTitle) {
          const translatedTitle = await translateJobFieldWithFallback({
            text: sourceTitle,
            sourceLang: titleSourceLang,
            targetLang: locale,
            kind: 'title',
            context: {
              title: sourceTitle,
              company: job.company || '',
              location: job.location || '',
            },
            minChars: MIN_TITLE_CHARS,
          });
          if (hasUsableTitle(translatedTitle)) {
            job.titleByLocale[locale] = String(translatedTitle).trim();
            jobTranslated = true;
          } else if (!String(job.titleByLocale[locale] || '').trim()) {
            // AI translation failed — leave locale empty (not source copy) so the deploy
            // gate catches it. Mark for retranslation on next run with fresh quota.
            job.titleByLocale[locale] = '';
            job.needsRetranslation = true;
            jobTranslated = true;
          }
        }

        if (locale === sourceLang) {
          if (descNeedsWork && sourceDesc) {
            job.descriptionByLocale[locale] = sourceDesc;
            jobTranslated = true;
          }
        } else if (descNeedsWork && sourceDesc) {
          const translatedDesc = await translateJobFieldWithFallback({
            text: sourceDesc,
            sourceLang,
            targetLang: locale,
            kind: 'description',
            context: {
              title: sourceTitle,
              company: job.company || '',
              location: job.location || '',
            },
            minChars: Math.max(minDescriptionChars, 40),
          });
          // Reject clipped/truncated free-cascade output (length-ratio gate)
          // before writing to the indexed descriptionByLocale dataset. The
          // isThin re-flag only covers >=500-char sources on the NEXT run,
          // so a fresh clip for 120-499 char sources would otherwise persist.
          // isAcceptableTranslation's internal floor is 100; the free-cascade
          // fallback ignores minChars, so also enforce the >=120 floor that
          // validate-translation-completeness.mjs requires as a deploy blocker (#1071).
          if (isAcceptableTranslation(sourceDesc, translatedDesc) && translatedDesc.length >= minDescriptionChars) {
            job.descriptionByLocale[locale] = translatedDesc;
            jobTranslated = true;
          } else if (!String(job.descriptionByLocale[locale] || '').trim() && sourceDesc) {
            // AI translation failed — leave locale empty (not source copy) so the deploy
            // gate catches it. Mark for retranslation on next run with fresh quota.
            job.descriptionByLocale[locale] = '';
            job.needsRetranslation = true;
            jobTranslated = true;
          }
        }
      }

      // A successful title must not drain a job whose descriptions are still
      // missing, source-copied, or below the localization floor. The previous
      // per-title deletion above caused partial Argos/AI runs to erase the
      // queue marker before the description pass had completed.
      const completeTextCoverage = hasCompleteLocaleTextCoverage(job, {
        sourceLang,
        minDescriptionChars,
      });
      if (completeTextCoverage) {
        if (job.needsRetranslation) {
          delete job.needsRetranslation;
          changed = true;
        }
      } else if (!(job.localeMismatchSuppressed && !sourceChangedSinceSuppression(job, baseDesc))) {
        if (!job.needsRetranslation) changed = true;
        job.needsRetranslation = true;
      }

      // ── Update translation cache (FRO-324) ──
      // Always cache the current state (even if no translation happened this run)
      // so future runs can skip the "needs work" checks entirely.
      translationCache[jobCacheKey] = buildCacheEntry(job, contentHash);
      cacheUpdated = true;

      if (jobTranslated) {
        changed = true;
        translated += 1;
        details.push({ company: job.company, slug: job.slug, sourceLang });
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, limit || 1) }, () => worker())
  );

  // Post-translation: re-derive Italian slugs that still contain foreign words.
  // This catches cases where hardenJobLocaleFields ran before translations were
  // available. The registry is parsed only when a candidate needs the repair.
  let repairRegistry = null;
  const registryForRepair = () => (repairRegistry ??= loadSlugRegistry());
  for (const job of candidates) {
    if (repairItalianSlugAfterTranslation(job, registryForRepair)) changed = true;
  }

  // ── Save translation cache (FRO-324) ──
  if (cacheEnabled && cacheUpdated) {
    try {
      saveTranslationCache(slug, translationCache);
    } catch (e) {
      console.warn(`  ⚠️ Failed to save translation cache for [${slug}]:`, e.message);
    }
  }
  if (cacheHits > 0 || cacheMisses > 0) {
    console.log(`  📦 Translation cache [${slug}]: ${cacheHits} hits, ${cacheMisses} misses (${cacheHits + cacheMisses} total)`);
  }
  if (skipAiTranslation && (skipAiMarkedCount > 0 || skipAiSuppressedCount > 0)) {
    console.log(
      `  ℹ️ SKIP_AI_TRANSLATION=1 — using cache only, ${skipAiMarkedCount} jobs need retranslation, ` +
      `${skipAiSuppressedCount} suppressed jobs held`,
    );
  }

  if (!changed) {
    return { changed: false, translated: 0, total: candidates.length, details: [], cacheHits, cacheMisses };
  }

  writeJson(dataJobsPath, raw);
  const publicJobsPath = inferPublicJobsPath(dataJobsPath);
  if (fs.existsSync(publicJobsPath)) {
    writeJson(publicJobsPath, raw);
  }
  return { changed: true, translated, total: candidates.length, details, cacheHits, cacheMisses };
}

// ── Company HQ defaults for streetAddress / postalCode / employmentType ──
// Used by hardenJobsRichResultsData to fill missing location fields on jobs
// whose crawlers don't provide them.  Only fills fields that are absent/empty.
export const COMPANY_DEFAULTS = {
  'coop-ticino':                          { streetAddress: 'Via Laveggio 10',         postalCode: '6855', addressLocality: 'Stabio',            addressRegion: 'TI', addressCountry: 'CH' },
  'eoc-ente-ospedaliero-cantonale':       { streetAddress: 'Viale Officina 3',        postalCode: '6500', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'burkhalter-group':                     { streetAddress: 'Via Cantonale',            postalCode: '6928', addressLocality: 'Manno',             addressRegion: 'TI', addressCountry: 'CH' },
  'volg-fenaco':                          { streetAddress: 'Via Industria 2',          postalCode: '6593', addressLocality: 'Cadenazzo',         addressRegion: 'TI', addressCountry: 'CH' },
  'pemsa':                                { streetAddress: 'Via Industria 20',         postalCode: '6807', addressLocality: 'Taverne',           addressRegion: 'TI', addressCountry: 'CH' },
  'convit-holding':                       { streetAddress: 'Via Balestra 12',          postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'grand-hotel-kronenhof':                { streetAddress: 'Via Maistra',              postalCode: '7504', addressLocality: 'Pontresina',        addressRegion: 'GR', addressCountry: 'CH' },
  'usi-universita-della-svizzera-italiana': { streetAddress: 'Via Giuseppe Buffi 13', postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'vf-international-the-north-face-timberland': { streetAddress: 'Via Laveggio 5',    postalCode: '6855', addressLocality: 'Stabio',            addressRegion: 'TI', addressCountry: 'CH' },
  'hamilton-bonaduz-ag':                  { streetAddress: 'Via Crusch 8',             postalCode: '7402', addressLocality: 'Bonaduz',           addressRegion: 'GR', addressCountry: 'CH' },
  'amministrazione-cantonale-ti':         { streetAddress: 'Piazza Governo',           postalCode: '6501', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'etat-de-fribourg':                     { streetAddress: 'Rue des Chanoines 17',     postalCode: '1701', addressLocality: 'Fribourg',          addressRegion: 'FR', addressCountry: 'CH' },
  'relewant':                             { streetAddress: 'Via Cantonale 2A',         postalCode: '6928', addressLocality: 'Manno',             addressRegion: 'TI', addressCountry: 'CH' },
  'grand-hotel-des-bains-kempinski':      { streetAddress: 'Via Mezdi 27',             postalCode: '7500', addressLocality: 'St. Moritz',        addressRegion: 'GR', addressCountry: 'CH' },
  'abb-svizzera-sede-ticino':             { streetAddress: 'Via Luserte Sud 9',        postalCode: '6572', addressLocality: 'Quartino',          addressRegion: 'TI', addressCountry: 'CH' },
  'confederazione-ticino':                { streetAddress: 'Piazza Governo',           postalCode: '6501', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'grace-la-margna':                      { streetAddress: 'Via Serlas 5',             postalCode: '7500', addressLocality: 'St. Moritz',        addressRegion: 'GR', addressCountry: 'CH' },
  'axa-svizzera':                         { streetAddress: 'Via della Posta 2',        postalCode: '6901', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'avaloq':                               { streetAddress: 'Via Industria 1',          postalCode: '6934', addressLocality: 'Bioggio',           addressRegion: 'TI', addressCountry: 'CH' },
  'lwphr':                                { streetAddress: 'Via Cantonale 18',         postalCode: '6928', addressLocality: 'Manno',             addressRegion: 'TI', addressCountry: 'CH' },
  'afry':                                 { streetAddress: 'Via Besso 23',             postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'galenica':                             { streetAddress: 'Untermattweg 8',           postalCode: '3027', addressLocality: 'Bern',              addressRegion: 'BE', addressCountry: 'CH' },
  'lidl-svizzera':                        { streetAddress: 'Via Industria 7',          postalCode: '6593', addressLocality: 'Cadenazzo',         addressRegion: 'TI', addressCountry: 'CH' },
  'supsi-dti':                            { streetAddress: 'Via Cantonale 2C',         postalCode: '6928', addressLocality: 'Manno',             addressRegion: 'TI', addressCountry: 'CH' },
  'ibsa-institut-biochimique':            { streetAddress: 'Via del Piano 29',         postalCode: '6926', addressLocality: 'Montagnola',        addressRegion: 'TI', addressCountry: 'CH' },
  'board-international':                  { streetAddress: 'Via Campagna 11',          postalCode: '6982', addressLocality: 'Agno',              addressRegion: 'TI', addressCountry: 'CH' },
  'colin-cie':                            { streetAddress: 'Via Nassa 15',             postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'citta-di-mendrisio':                   { streetAddress: 'Via Municipio 13',         postalCode: '6850', addressLocality: 'Mendrisio',         addressRegion: 'TI', addressCountry: 'CH' },
  'fincons-group':                        { streetAddress: 'Via Industria 3',          postalCode: '6934', addressLocality: 'Bioggio',           addressRegion: 'TI', addressCountry: 'CH' },
  'guess-europe':                         { streetAddress: 'Via Industria 5',          postalCode: '6814', addressLocality: 'Cadempino',         addressRegion: 'TI', addressCountry: 'CH' },
  'lombardi-group':                       { streetAddress: 'Via Arch. Frizzi 15',     postalCode: '6648', addressLocality: 'Minusio',           addressRegion: 'TI', addressCountry: 'CH' },
  'agie-charmilles':                      { streetAddress: 'Via Goldau 7',             postalCode: '6616', addressLocality: 'Losone',            addressRegion: 'TI', addressCountry: 'CH' },
  'corner-banca':                         { streetAddress: 'Via Canova 16',            postalCode: '6901', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'lastminute-com':                       { streetAddress: 'Via Balestra 12',          postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'swisscom-sede-ticino':                 { streetAddress: 'Via Ghiringhelli 15A',    postalCode: '6500', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'tsmg':                                 { streetAddress: 'Via Cantonale 1',          postalCode: '6928', addressLocality: 'Manno',             addressRegion: 'TI', addressCountry: 'CH' },
  'ffs-officine-ferrovie-federali':       { streetAddress: 'Via Officina 3',           postalCode: '6500', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'migros-ticino':                        { streetAddress: 'Via Lugano 2',             postalCode: '6500', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'vtg':                                  { streetAddress: 'Via Stazione 31',          postalCode: '6500', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'efg-international':                    { streetAddress: 'Via Pretorio 22',          postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'hitachi-energy':                       { streetAddress: 'Via Lucino 53',            postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'mks-pamp':                             { streetAddress: 'Via delle Fornaci',        postalCode: '6828', addressLocality: 'Balerna',           addressRegion: 'TI', addressCountry: 'CH' },
  'trumpf-schweiz':                       { streetAddress: 'Via Campagna 4',           postalCode: '6982', addressLocality: 'Agno',              addressRegion: 'TI', addressCountry: 'CH' },
  'a-group':                              { streetAddress: 'Via Molinazzo 4',          postalCode: '6942', addressLocality: 'Massagno',          addressRegion: 'TI', addressCountry: 'CH' },
  'artisa-group':                         { streetAddress: 'Via Nassa 5',              postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'centiel':                              { streetAddress: 'Via Luserte 11',           postalCode: '6572', addressLocality: 'Quartino',          addressRegion: 'TI', addressCountry: 'CH' },
  'damiani-group':                        { streetAddress: 'Via Penate 12',            postalCode: '6850', addressLocality: 'Mendrisio',         addressRegion: 'TI', addressCountry: 'CH' },
  'has-healthcare':                       { streetAddress: 'Via Motta 4',              postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'la-fonte':                             { streetAddress: 'Via Lavizzari 2',          postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'manor':                                { streetAddress: 'Piazza Dante',             postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'oscam':                                { streetAddress: 'Nucleo 30',                postalCode: '6980', addressLocality: 'Castelrotto',         addressRegion: 'TI', addressCountry: 'CH' },
  'oscam-castelrotto':                    { streetAddress: 'Nucleo 30',                postalCode: '6980', addressLocality: 'Castelrotto',         addressRegion: 'TI', addressCountry: 'CH' },
  'schindler':                            { streetAddress: 'Via Industria 11',         postalCode: '6934', addressLocality: 'Bioggio',           addressRegion: 'TI', addressCountry: 'CH' },
  'tarchini-group':                       { streetAddress: 'Via Cantonale 12',         postalCode: '6533', addressLocality: 'Lumino',            addressRegion: 'TI', addressCountry: 'CH' },
  'axpo-group':                           { streetAddress: 'Viale Stazione 31',        postalCode: '6500', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'fust':                                 { streetAddress: 'Via Industria 1',          postalCode: '6593', addressLocality: 'Cadenazzo',         addressRegion: 'TI', addressCountry: 'CH' },
  'hoval':                                { streetAddress: 'Via Pasquale Lucchini 4',  postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'knowledge-lab':                        { streetAddress: 'Via Giuseppe Buffi 13',    postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'banca-cler':                           { streetAddress: 'Via Pretorio 13',          postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'bracco':                               { streetAddress: 'Via E. Bracco 6',         postalCode: '6830', addressLocality: 'Chiasso',           addressRegion: 'TI', addressCountry: 'CH' },
  'caseificio-gottardo':                  { streetAddress: 'Zona Industriale',         postalCode: '6780', addressLocality: 'Airolo',            addressRegion: 'TI', addressCountry: 'CH' },
  'engel-voelkers':                       { streetAddress: 'Via Nassa 17',             postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'ermenegildo-zegna-logistica':          { streetAddress: 'Via Lugano 13',            postalCode: '6855', addressLocality: 'Stabio',            addressRegion: 'TI', addressCountry: 'CH' },
  'fart':                                 { streetAddress: 'Via Franzoni 1',           postalCode: '6601', addressLocality: 'Locarno',           addressRegion: 'TI', addressCountry: 'CH' },
  'international-school-of-ticino':       { streetAddress: 'Via Ponteggia 23',         postalCode: '6814', addressLocality: 'Cadempino',         addressRegion: 'TI', addressCountry: 'CH' },
  'posta-svizzera-centro-regionale':      { streetAddress: 'Via la Santa 1',           postalCode: '6500', addressLocality: 'Bellinzona',        addressRegion: 'TI', addressCountry: 'CH' },
  'skyguide-sa':                          { streetAddress: 'Via Aeroporto',            postalCode: '6982', addressLocality: 'Agno',              addressRegion: 'TI', addressCountry: 'CH' },
  'tinext':                               { streetAddress: 'Via Cantonale 18',         postalCode: '6928', addressLocality: 'Manno',             addressRegion: 'TI', addressCountry: 'CH' },
  'agroscope':                            { streetAddress: 'Via Ramon Bentina 16',     postalCode: '6593', addressLocality: 'Cadenazzo',         addressRegion: 'TI', addressCountry: 'CH' },
  'ail-lugano':                           { streetAddress: 'Via della Posta 8',        postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'amag-group':                           { streetAddress: 'Via Industria 1',          postalCode: '6934', addressLocality: 'Bioggio',           addressRegion: 'TI', addressCountry: 'CH' },
  'banca-raiffeisen-vedeggio-cassarate':  { streetAddress: 'Piazza Indipendenza',     postalCode: '6814', addressLocality: 'Cadempino',         addressRegion: 'TI', addressCountry: 'CH' },
  'banca-sempione':                       { streetAddress: 'Via P. Peri 2',            postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'cambiavalute':                         { streetAddress: 'Via Pessina 6',            postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'dxt-commodities':                      { streetAddress: 'Corso Elvezia 14',        postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'fnz':                                  { streetAddress: 'Via Nassa 5',              postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'goline':                               { streetAddress: 'Via Industria 5',          postalCode: '6934', addressLocality: 'Bioggio',           addressRegion: 'TI', addressCountry: 'CH' },
  'linnea':                               { streetAddress: 'Via Cantonale 35',         postalCode: '6595', addressLocality: 'Riazzino',          addressRegion: 'TI', addressCountry: 'CH' },
  'rado':                                 { streetAddress: 'Bielstrasse 45',           postalCode: '2543', addressLocality: 'Lengnau',           addressRegion: 'BE', addressCountry: 'CH' },
  'rittmeyer-ag':                         { streetAddress: 'Inwilerriedstrasse 57',    postalCode: '6340', addressLocality: 'Baar',              addressRegion: 'ZG', addressCountry: 'CH' },
  'ruag-ag':                              { streetAddress: 'Via Campagna',             postalCode: '6517', addressLocality: 'Arbedo',            addressRegion: 'TI', addressCountry: 'CH' },
  'sunrise-sede-ticino':                  { streetAddress: 'Via Industria 7',          postalCode: '6814', addressLocality: 'Cadempino',         addressRegion: 'TI', addressCountry: 'CH' },
  'lis-lugano-istituti-sociali':          { streetAddress: 'Via Trevano 55',           postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'medacta-international':                { streetAddress: 'Strada Regina',            postalCode: '6874', addressLocality: 'Castel San Pietro', addressRegion: 'TI', addressCountry: 'CH' },
  'microsoft':                            { streetAddress: 'The Circle 02',            postalCode: '8058', addressLocality: 'Zürich',            addressRegion: 'ZH', addressCountry: 'CH' },
  'zurich-insurance-sede-ticino':         { streetAddress: 'Via Pretorio 22',          postalCode: '6900', addressLocality: 'Lugano',            addressRegion: 'TI', addressCountry: 'CH' },
  'groupe-e':                             { streetAddress: 'Route de Morat 135',       postalCode: '1763', addressLocality: 'Granges-Paccot',     addressRegion: 'FR', addressCountry: 'CH' },
  'medbase':                              { streetAddress: 'Schützenstrasse 3',        postalCode: '8400', addressLocality: 'Winterthur',        addressRegion: 'ZH', addressCountry: 'CH' },
};

// ── Truncated "St" locality recovery ──────────────────────────────────────────
// Some source boards (hotelcareer/umantis/Workday …) expose a `.location` node
// whose textContent splits "St. Moritz" / "St. Gallen" on the period, leaking a
// bare "St" / "St." token into `location` → `addressLocality` → JSON-LD
// jobLocation. A bare "St"/"St." is NEVER a complete Swiss locality, so it must
// never reach structured data. Recovery is per-record (the truncation is lossy)
// and uses, in priority order: a per-crawler HQ override (for single-site
// employers whose slug carries a misleading company-name city), the full city
// preserved in the slug's `-st-<city>` fragment, or the job URL path — each
// cross-checked against the record's addressRegion so a wrong canton is never
// stamped. Records with no recoverable signal are left untouched (the caller
// reports them) rather than guessed.

/** Bare truncation artifact — never a real locality. */
export const TRUNCATED_ST_LOCALITY_RE = /^st\.?$/i;

/**
 * Per-crawler HQ override for single-site employers whose slug carries a
 * misleading company-name city. Keyed by companyKey (lowercase).
 * e.g. grand-hotel-kronenhof jobs slug as "kulm-hotel-st-moritz-…" but the
 * hotel is physically in Pontresina (PLZ 7504), per issue #1158.
 */
const ST_LOCALITY_HQ_OVERRIDE = {
  'grand-hotel-kronenhof': 'Pontresina',
};

// Multi-site employers whose slug carries the ORG seat (e.g. "…-st-gallen"),
// NOT the per-job city. For these, a recovered "St. Gallen" from the slug would
// mislabel jobs that are physically elsewhere (e.g. Kliniken Valens postings sit
// at PLZ 7317 in Valens, yet slug as "kliniken-valens-st-gallen"). The original
// per-job city is unrecoverable from the truncated token here → defer, never
// guess (issue #1158: a wrong city is worse than a deferred one).
const ST_SLUG_LABEL_UNTRUSTED = new Set([
  'kliniken-valens',
]);

// Per-job recovery for org-seat employers (above): the postal code pins the
// physical village even when the slug only carries the HQ city. PLZ→locality is
// 1:1 in CH, so a job's own postalCode is authoritative. kliniken-valens jobs all
// post under "…-st-gallen" but sit at the rehab campus in Valens (PLZ 7317) —
// recover the real city via PLZ, never via the untrusted slug token (issue #1180).
const ST_LOCALITY_PLZ_OVERRIDE = {
  'kliniken-valens': { '7317': 'Valens' },
  // Multi-site employer whose bare-"St" posting carries no slug/URL city token
  // but a trustworthy per-job postal code (9000 = St. Gallen, 1:1 in CH). #1158.
  'csd-engineers': { '9000': 'St. Gallen' },
  // Bosch (Scintilla AG) production site in St. Niklaus VS posts bare "St" with
  // no usable slug/URL city token (primary slug truncates to "…-ag-st"). Its
  // PLZ is NOT genuine: the upstream enrichment stamped the VS canton-capital
  // fallback "1950" (= Sion) because "St. Niklaus" was missing from
  // swiss-postal-codes.json. So we key recovery on that stamped fallback to
  // restore the real locality, then ST_LOCALITY_CANONICAL_PLZ below heals the
  // postalCode to St. Niklaus' true value (3924) so the PostalAddress is
  // internally consistent. Confirmed via the job's own contact (+41 27 Valais /
  // "Scintilla AG") + slug token "…-bosch-st-niklaus". Supersedes the
  // KNOWN_DEFERRED canary. #1242.
  'bosch-thermotechnik-ag': { '1950': 'St. Niklaus' },
};

// Authoritative PLZ for a recovered St-locality, used to HEAL a postalCode that
// was stamped via the canton-capital fallback when the locality was absent from
// swiss-postal-codes.json. Without this, a job recovered to "St. Niklaus" (VS)
// would keep the wrong fallback PLZ "1950" (Sion) → inconsistent PostalAddress
// on an indexed JobPosting (#1242 review). Scoped to localities whose stamped
// PLZ provably disagrees with the real one; localities whose own postalCode is
// already correct (Valens 7317, St. Gallen 9000) are intentionally absent.
// Keyed by companyKey, NOT bare city: the "wrong fallback PLZ" fact is a
// property of THIS employer's upstream enrichment (bosch's "1950" stamp), not
// of the city name. A non-bosch job recovered to "St. Niklaus" via a different
// path could carry a genuinely-correct different PLZ — scoping on companyKey
// prevents force-overwriting it to 3924 (#1659 review).
const ST_LOCALITY_CANONICAL_PLZ = {
  'bosch-thermotechnik-ag': {
    'St. Niklaus': '3924', // St. Niklaus VS (Mattertal) — Scintilla AG / Bosch site
  },
};

// Single-site employers whose every posting sits at one HQ city, used to recover
// the bare "St" token when slug/URL don't carry the city (issue #1158). Only for
// employers with a genuinely single physical location.
const ST_LOCALITY_SINGLE_SITE = {
  'kispi-sg': 'St. Gallen', // Ostschweizer Kinderspital, PLZ 9006
};

// Known "St. X" localities whose -st-<token> survives in slugs/URLs.
const ST_CITY_TOKENS = new Set([
  'gallen', 'moritz', 'urban', 'margrethen', 'niklausen', 'gallenkappel', 'antoni',
]);

function titleCaseToken(s) {
  return String(s || '')
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function stCityFromSlug(slug) {
  const m = String(slug || '').match(/-st-([a-z]+)\b/i);
  if (m && ST_CITY_TOKENS.has(m[1].toLowerCase())) return `St. ${titleCaseToken(m[1])}`;
  return null;
}

function stCityFromUrl(url) {
  // Workday/umantis paths like /job/St-Gallen-… or /St_-Gallen-…
  const m = String(url || '').match(/\/St[_\-]\s?-?([A-Za-z]+)/);
  if (m && ST_CITY_TOKENS.has(m[1].toLowerCase())) return `St. ${titleCaseToken(m[1])}`;
  return null;
}

/**
 * Recover the full locality for a single job whose location/addressLocality has
 * been truncated to a bare "St"/"St." token. Returns the recovered city string
 * (e.g. "St. Moritz") or null when no signal is confidently recoverable.
 * Pure: does not mutate the job.
 */
export function recoverTruncatedStLocality(job) {
  if (!job) return null;
  const loc = String(job.addressLocality || job.location || '').trim();
  if (!TRUNCATED_ST_LOCALITY_RE.test(loc)) return null;

  const ck = String(job.companyKey || '').toLowerCase();
  const override = ST_LOCALITY_HQ_OVERRIDE[ck];
  if (override) return override;

  // Per-job PLZ override for org-seat multi-site employers: the postal code is
  // the job's own physical site (1:1 with locality in CH), authoritative over the
  // untrusted slug seat city (kliniken-valens "…-st-gallen" → Valens at PLZ 7317).
  const plzMap = ST_LOCALITY_PLZ_OVERRIDE[ck];
  if (plzMap) {
    const byPlz = plzMap[String(job.postalCode || '').trim()];
    if (byPlz) return byPlz;
  }

  // The job URL path is the most authoritative signal: an explicit
  // /job/St-Gallen-… segment is the board's own city for this exact posting, so
  // it overrides even a wrong addressRegion (which may have been HQ-stamped).
  const fromUrl = stCityFromUrl(job.url);
  if (fromUrl) return fromUrl;

  // Slug-derived city from a whitelisted "St. <City>" token is reliable — the
  // crawler wrote the full city into the slug. The record's addressRegion is the
  // unreliable field here (often HQ-stamped to the wrong canton, e.g. efg HQ=TI
  // for a St. Moritz job), so the caller re-derives the region from the recovered
  // city. The one failure mode — a slug carrying the org SEAT, not the per-job
  // city (kliniken-valens "…-st-gallen" for jobs in Valens) — is excluded
  // explicitly via ST_SLUG_LABEL_UNTRUSTED.
  if (!ST_SLUG_LABEL_UNTRUSTED.has(ck)) {
    const fromSlug = stCityFromSlug(job.slug);
    if (fromSlug) return fromSlug;
  }

  // Single-site employer fallback: every posting for this employer is at one
  // physical city, so the bare token is safe to fill from the known HQ city.
  const singleSite = ST_LOCALITY_SINGLE_SITE[ck];
  if (singleSite) return singleSite;

  return null;
}

/**
 * Heal bare "St"/"St." localities across a slice of jobs (issue #1158).
 *
 * Two passes:
 *  1. Per-record recovery via recoverTruncatedStLocality (HQ override / URL path
 *     / whitelisted slug token / single-site fallback).
 *  2. Same-slice consensus: for records still bare, if every already-recovered
 *     truncated record sharing the same (companyKey, postalCode) agrees on one
 *     city, fill it. This recovers postings whose slug lost the city token but
 *     sit at the same physical site as resolved siblings — without guessing.
 *
 * Mutates `location`/`addressLocality`/`addressRegion`/`canton` in place on
 * healed records. Returns { healed, deferred } counts. Deferred records keep the
 * bare token (a wrong city is worse than a deferred one).
 */
export function healTruncatedStLocalities(jobs) {
  if (!Array.isArray(jobs)) return { healed: 0, deferred: 0 };
  const isBare = (j) => TRUNCATED_ST_LOCALITY_RE.test(String(j.addressLocality || j.location || '').trim());

  const applyCity = (job, city) => {
    const sourceLocation = String(job.location || '').trim();
    job.location = city;
    job.addressLocality = city;
    const cant = inferCantonFromJobEvidence({
      cityText: city,
      locationText: sourceLocation || city,
      crawlerCanton: job.canton,
    });
    if (cant) { job.addressRegion = cant; job.canton = cant; }
    // Heal a postalCode that was stamped via the canton-capital fallback (the
    // recovered locality was absent from swiss-postal-codes.json) so it matches
    // the recovered city — keeps the PostalAddress internally consistent (#1242).
    // Scoped to (companyKey, city): only this employer's stamped fallback is the
    // known-wrong one, so a non-bosch job recovered to the same city keeps its
    // own (possibly-correct) postalCode rather than being overwritten (#1659).
    const ck = String(job.companyKey || '').toLowerCase();
    const canonicalPlz = ST_LOCALITY_CANONICAL_PLZ[ck]?.[city];
    if (canonicalPlz) job.postalCode = canonicalPlz;
  };

  let healed = 0;
  const stillBare = [];
  // Pass 1: per-record
  const consensus = new Map(); // "companyKey|postalCode" -> Set<city>
  for (const job of jobs) {
    if (!isBare(job)) continue;
    const city = recoverTruncatedStLocality(job);
    if (city) {
      // Key on the ORIGINAL postalCode (shared with still-bare siblings) before
      // applyCity may rewrite it via ST_LOCALITY_CANONICAL_PLZ — pass-2 consensus
      // matches still-bare records by their un-healed PLZ.
      const key = `${String(job.companyKey || '').toLowerCase()}|${job.postalCode || ''}`;
      applyCity(job, city);
      healed++;
      if (!consensus.has(key)) consensus.set(key, new Set());
      consensus.get(key).add(city);
    } else {
      stillBare.push(job);
    }
  }
  // Pass 2: same-site consensus (only when unambiguous)
  for (const job of stillBare) {
    const key = `${String(job.companyKey || '').toLowerCase()}|${job.postalCode || ''}`;
    const cities = consensus.get(key);
    if (cities && cities.size === 1 && job.postalCode) {
      applyCity(job, [...cities][0]);
      healed++;
    }
  }
  const deferred = jobs.filter(isBare).length;
  return { healed, deferred };
}

/**
 * Apply company HQ defaults to a single job object.
 * Only fills fields that are missing or empty — never overwrites existing data.
 * Also sets employmentType to 'FULL_TIME' when absent.
 */
/**
 * True when the job's city is empty (no signal — HQ is the best guess) or
 * exactly names the HQ's own city (#3513). Canton decorations need the HQ
 * canton as proof; prefixes and nearby-place names are not city matches.
 */
export function sameLocalityAsHq(city, hqLocality, hqRegion = '') {
  return sameSwissLocalityLabel(city, hqLocality, hqRegion);
}

/**
 * Postal code a crawler may fall back to when the source exposes none for a
 * vacancy: the company-HQ one (`hqPostalCode`), which describes the HQ, not
 * the vacancy (#9841: Helsana's 8600 Dübendorf on every Chur or Lausanne
 * job). Kept for a vacancy in the HQ locality or without a city of its own
 * (`sameLocalityAsHq`); '' for a vacancy in another known Swiss city, whose
 * CAP the assembler derives from the city itself. An ambiguous or unknown
 * locality ("Biel", "Wil", a clinic name) keeps it: the assembler's
 * Swiss-municipality whitelist accepts such a locality only with a Swiss CAP
 * on record, and the job pages never print a CAP next to a locality it does
 * not belong to (`postalCodeBelongsToLocality`).
 */
export function hqPostalCodeForLocality(city, hqLocality, hqPostalCode, hqRegion = '') {
  if (!hqPostalCode) return hqPostalCode;
  if (sameLocalityAsHq(city, hqLocality, hqRegion)) return hqPostalCode;
  return isKnownSwissCity(city) ? '' : hqPostalCode;
}

export function applyCompanyDefaults(job, companySlug) {
  const slug = companySlug || job?.companyKey || '';
  const defaults = COMPANY_DEFAULTS[slug];
  if (defaults) {
    // A job outside the company's HQ canton (e.g. a Zurich posting for a
    // Ticino-seat employer) must NOT inherit the HQ street/CAP/region — that
    // stamps a Bellinzona address onto a Zurich job. Detect cross-canton from
    // the real per-job city; in that case derive the region from the city and
    // leave street/CAP empty for the PLZ/city fallback to resolve.
    const cityForCanton = String(job.addressLocality || job.location || '').trim();
    const cityCanton = cityForCanton
      ? inferCantonFromJobEvidence({
        cityText: cityForCanton,
        locationText: job.location,
        crawlerCanton: job.canton,
      })
      : '';
    const sameCanton = !cityCanton || cityCanton === defaults.addressRegion;

    // #3513: street+CAP are CITY-anchored — same canton is not enough. An
    // EOC job in Lugano (canton TI, same as the Bellinzona HQ) must not be
    // stamped with 'Viale Officina 3'/'6500': the emitted PostalAddress
    // would pair a Bellinzona street+CAP with the Lugano locality. Stamp HQ
    // street/CAP only when the job has no own city or sits in the HQ city.
    if (sameCanton && sameLocalityAsHq(cityForCanton, defaults.addressLocality, defaults.addressRegion)) {
      if (!job.streetAddress)  job.streetAddress = defaults.streetAddress;
      if (!job.postalCode)     job.postalCode    = defaults.postalCode;
    }
    // Prefer the per-job location over the company HQ city. The HQ city is
    // the fallback when neither addressLocality nor location is set.
    if (!job.addressLocality) {
      const realLoc = String(job.location || '').trim();
      job.addressLocality = realLoc || defaults.addressLocality;
    } else if (
      job.addressLocality === defaults.addressLocality &&
      job.location &&
      String(job.location).trim() !== defaults.addressLocality
    ) {
      // Heal contamination: previous runs filled addressLocality with HQ.
      // If location is now populated with a real city, restore it.
      job.addressLocality = String(job.location).trim();
    }
    if (!job.addressRegion)    job.addressRegion     = sameCanton ? defaults.addressRegion : cityCanton;
    // Deliberately does NOT default addressCountry from defaults.addressCountry
    // (#5403/#5384): an undeclared country and a company-inferred one are
    // different pieces of evidence, and stamping the former as the latter at
    // persist time destroys that distinction at rest. Known runtime readers
    // already fall back to 'CH' when the field is absent, and the canonical
    // structured-data builder for job postings hardcodes 'CH' without ever
    // reading this field, so emitted structured data is unaffected.
  }
  // Default employmentType for all jobs
  if (!job.employmentType) {
    job.employmentType = 'FULL_TIME';
  }
  return job;
}

export function hardenJobsRichResultsData({ dataJobsPath }) {
  if (!dataJobsPath || !fs.existsSync(dataJobsPath)) {
    return { changed: false, updated: 0, total: 0 };
  }
  const raw = readJsonFile(dataJobsPath);
  if (!Array.isArray(raw)) {
    return { changed: false, updated: 0, total: 0 };
  }

  const { jobs: hardened, changed: salaryChanged, updated: salaryUpdated, total } = hardenJobsWithStructuredSalary(raw);

  // ── Truncated "St" locality guard: recover full city before defaults run ──
  // A bare "St"/"St." in location/addressLocality is a textContent artifact
  // (e.g. "St. Moritz" split on the period) and must never reach JSON-LD
  // (issue #1158). healTruncatedStLocalities recovers the full city per-record
  // (HQ/URL/slug) + same-site consensus; records with no signal keep the bare
  // token and are surfaced as a data-quality warning rather than guessed.
  const { healed: stLocalityHealed, deferred: stLocalityUnrecovered } = healTruncatedStLocalities(hardened);
  if (stLocalityHealed > 0) {
    console.log(`  🏙️  St-locality heal: recovered full city for ${stLocalityHealed} truncated "St"/"St." jobs`);
  }
  if (stLocalityUnrecovered > 0) {
    console.warn(`  ⚠️  St-locality: ${stLocalityUnrecovered} job(s) left with bare "St"/"St." (no recoverable signal — needs manual review)`);
  }

  // ── Company HQ defaults: fill missing streetAddress / postalCode / employmentType ──
  let companyDefaultsFilled = 0;
  let localityHealed = 0;
  for (const job of hardened) {
    const aLBefore = String(job.addressLocality || '');
    const before = `${job.streetAddress || ''}|${job.postalCode || ''}|${aLBefore}|${job.employmentType || ''}`;
    applyCompanyDefaults(job);
    const aLAfter = String(job.addressLocality || '');
    const after = `${job.streetAddress || ''}|${job.postalCode || ''}|${aLAfter}|${job.employmentType || ''}`;
    if (before !== after) companyDefaultsFilled++;
    // If applyCompanyDefaults healed the locality away from the HQ default,
    // re-infer canton from the now-correct locality so it matches reality.
    if (aLBefore !== aLAfter && aLAfter) {
      const inferred = inferCantonFromJobEvidence({
        cityText: aLAfter,
        locationText: job.location,
        crawlerCanton: job.canton,
      });
      if (inferred && inferred !== job.canton) {
        job.canton = inferred;
        job.addressRegion = inferred;
        localityHealed++;
      }
    }
  }
  if (localityHealed > 0) {
    console.log(`  🩺 Locality heal: re-inferred canton for ${localityHealed} jobs after HQ-contamination cleanup`);
  }
  if (companyDefaultsFilled > 0) {
    console.log(`  🏢 Company defaults: enriched ${companyDefaultsFilled}/${total} jobs with HQ address/employmentType.`);
  }

  // ── Cross-canton HQ-address heal ──
  // Some jobs still carry a company HQ address (street/CAP/region) from a
  // different canton than the job's real city — e.g. a Zurich Swisscom posting
  // stamped with the Ticino seat (Via Ghiringhelli, 6500, TI). Strip the fields
  // that still equal the HQ default while the job's canton differs, so the PLZ
  // enrichment + build-time city fallback re-derive a coherent same-canton
  // address instead of showing Bellinzona on an out-of-canton job.
  let crossCantonHealed = 0;
  for (const job of hardened) {
    const hq = COMPANY_DEFAULTS[String(job.companyKey || '').toLowerCase()];
    if (!hq) continue;
    const city = String(job.addressLocality || job.location || '').trim();
    if (!city) continue;
    const cityCanton = normalizeCantonCode(job.canton) || inferAnyCanton(city);
    const crossCanton = !!cityCanton && cityCanton !== hq.addressRegion;
    // #3513: heal also SAME-canton contamination — records stamped with the
    // HQ street/CAP while the job sits in a different city of the same
    // canton (e.g. EOC Lugano jobs carrying 'Viale Officina 3'/'6500'
    // Bellinzona). Strip the HQ pair so the PLZ enrichment below and the
    // build-time city fallback re-derive values coherent with the job's
    // own locality.
    const crossLocality = !sameLocalityAsHq(city, hq.addressLocality, hq.addressRegion);
    if (!crossCanton && !crossLocality) continue;
    let touched = false;
    if (job.postalCode === hq.postalCode) { job.postalCode = ''; touched = true; }
    if (job.streetAddress === hq.streetAddress) { job.streetAddress = ''; touched = true; }
    if (crossCanton && String(job.addressRegion || '').toUpperCase() === String(hq.addressRegion).toUpperCase()) {
      job.addressRegion = cityCanton;
      touched = true;
    }
    if (touched) crossCantonHealed++;
  }
  if (crossCantonHealed > 0) {
    console.log(`  🧭 Cross-canton/locality heal: stripped HQ address from ${crossCantonHealed} jobs outside the HQ city (CAP/street re-derived from city).`);
  }

  // ── PostalCode enrichment ──
  // Resolve a named locality from the official Swiss directory first. The
  // canton-capital fallback remains for legacy/free-text locations, but must
  // never overwrite a known locality with an unrelated town's CAP.
  let postalFilled = 0;
  const plzPath = path.join(path.dirname(dataJobsPath), 'swiss-postal-codes.json');
  const plz = fs.existsSync(plzPath)
    ? JSON.parse(fs.readFileSync(plzPath, 'utf-8'))
    : {};
  const cantonCapitals = { TI: '6500', GR: '7000', VS: '1950', ZH: '8001', BE: '3001', SG: '9000', LU: '6003', AG: '5000', GE: '1204', VD: '1003', BS: '4001', SO: '4500', ZG: '6300', TG: '8500', SH: '8200', FR: '1700', NE: '2000' };
  for (const job of hardened) {
    const loc = (job.addressLocality || job.location || '').trim();
    if (!loc) continue;
    const official = officialPostalCodeForLocation(loc, job.canton);
    if (official.postalCode) {
      if (job.postalCode !== official.postalCode) {
        job.postalCode = official.postalCode;
        postalFilled++;
      }
      continue;
    }
    if (official.known || job.postalCode) continue;
    // Direct match
    if (plz[loc]) { job.postalCode = plz[loc]; postalFilled++; continue; }
    // First segment (e.g. "Chur, Graubünden" → "Chur")
    const parts = loc.split(/[,·\-/]/).map(s => s.trim()).filter(Boolean);
    let found = false;
    for (const part of parts) {
      if (plz[part]) { job.postalCode = plz[part]; postalFilled++; found = true; break; }
    }
    if (found) continue;
    // Extract 4-digit PLZ from location string
    const plzMatch = loc.match(/\b(\d{4})\b/);
    // Skip years (2020-2039) that look like postal codes
    if (plzMatch && Number(plzMatch[1]) >= 2020 && Number(plzMatch[1]) <= 2039) plzMatch[1] = '';
    if (plzMatch) { job.postalCode = plzMatch[1]; postalFilled++; continue; }
    // Canton capital fallback only applies to an unknown free-text locality.
    const canton = (job.canton || '').toUpperCase();
    if (canton && cantonCapitals[canton]) { job.postalCode = cantonCapitals[canton]; postalFilled++; }
  }
  if (postalFilled > 0) {
    console.log(`  📮 PostalCode enrichment: corrected/filled ${postalFilled} jobs from official Swiss locality data and legacy fallbacks`);
  }

  // ── Canton inference: fill missing canton from location/addressLocality ──
  let cantonFilled = 0;
  for (const job of hardened) {
    if (job.canton) continue;
    const locText = [job.location, job.addressLocality, job.addressRegion, job.city].filter(Boolean).join(' ');
    if (!locText) continue;
    const inferred = inferAnyCanton(locText);
    if (inferred) {
      job.canton = inferred;
      if (!job.addressRegion) job.addressRegion = inferred;
      cantonFilled++;
    }
  }
  if (cantonFilled > 0) {
    console.log(`  🗺️  Canton inference: filled ${cantonFilled} jobs from location text`);
  }

  const changed =
    salaryChanged ||
    postalFilled > 0 ||
    companyDefaultsFilled > 0 ||
    cantonFilled > 0 ||
    stLocalityHealed > 0;
  const updated = salaryUpdated + postalFilled + companyDefaultsFilled + cantonFilled + stLocalityHealed;

  if (!changed) {
    return { changed: false, updated: 0, total };
  }

  writeJson(dataJobsPath, hardened);
  const publicJobsPath = inferPublicJobsPath(dataJobsPath);
  if (fs.existsSync(publicJobsPath)) {
    writeJson(publicJobsPath, hardened);
  }
  return { changed: true, updated, total, publicJobsPath };
}

/**
 * Run the shared crawler core with scoped company keys.
 */
export async function runDedicatedBaseCrawler({
  root,
  companyKeys,
  localizeOnlyCompanyKeys,
  forceLocalizeKeys,
  extraEnv = {},
  disableWorkdayForce = false,
  forceLocalizationWhenAiEnabledOnly = false,
  localizeExistingOnly = false,
  dataJobsPath,
  detailPageCache,
  verifiedDetailSnapshot,
}) {
  const scopedCompanyKeys = toNormalizedSet(companyKeys);
  if (scopedCompanyKeys.length === 0) {
    throw new Error('runDedicatedBaseCrawler requires at least one company key');
  }

  // Default to a per-crawler-scoped scratch path when the caller doesn't
  // supply one explicitly, so EVERY dedicated crawler that goes through this
  // function — not just callers that opt in — is immune to the cross-process
  // race on a shared data/jobs.json when run as a sibling `background: true`
  // step alongside ~25+ other crawlers in one crawler-group CI job.
  const resolvedDataJobsPath = dataJobsPath || crawlerScratchPathFor(scopedCompanyKeys.join('_'));

  const localizeOnlyKeys = toNormalizedSet(
    localizeOnlyCompanyKeys === undefined ? scopedCompanyKeys : localizeOnlyCompanyKeys
  );
  const forcedKeys = toNormalizedSet(
    forceLocalizeKeys === undefined ? scopedCompanyKeys : forceLocalizeKeys
  );

  const existingRequested = toNormalizedKeyList(
    process.env.JOBS_CRAWLER_COMPANY_KEYS || process.env.JOBS_CRAWLER_COMPANY_KEY || ''
  );
  const mergedCompanyKeys = [...new Set([...existingRequested, ...scopedCompanyKeys])].join(',');

  const existingForced = toNormalizedKeyList(process.env.JOBS_CRAWLER_FORCE_LOCALIZE_KEYS || '');
  const mergedForcedKeys = [...new Set([...existingForced, ...forcedKeys])].join(',');

  const aiEnabled = String(process.env.JOBS_AI_LOCALIZATION_ENABLED || '1') !== '0';
  const shouldApplyForceLocalization = !forceLocalizationWhenAiEnabledOnly || aiEnabled;

  const env = {
    ...process.env,
    JOBS_CRAWLER_COMPANY_KEYS: mergedCompanyKeys,
    JOBS_AI_LOCALIZATION_ENABLED: process.env.JOBS_AI_LOCALIZATION_ENABLED || '1',
    JOBS_AI_MAX_JOBS_PER_RUN: process.env.JOBS_AI_MAX_JOBS_PER_RUN || '1200',
    // Dedicated crawlers write their own summary — skip the generic one from shared-jobs-crawler
    JOBS_SKIP_CRAWL_CHANGE_SUMMARY: '1',
    ...extraEnv,
  };

  if (disableWorkdayForce) {
    env.JOBS_FORCE_LOCALIZE_WORKDAY = '0';
  }

  if (shouldApplyForceLocalization) {
    if (mergedForcedKeys) {
      env.JOBS_CRAWLER_FORCE_LOCALIZE_KEYS = mergedForcedKeys;
    }
    if (localizeOnlyKeys.length > 0) {
      env.JOBS_CRAWLER_LOCALIZE_ONLY_COMPANY_KEYS = localizeOnlyKeys.join(',');
    }
  }

  if (localizeExistingOnly) {
    env.JOBS_CRAWLER_LOCALIZE_EXISTING_ONLY = '1';
  }

  // Override shared-jobs-crawler.mjs's own DATA_JOBS/PUBLIC_JOBS module-level
  // consts with the (explicit-or-defaulted) per-crawler-scoped scratch path,
  // so the shared crawler reads/writes THIS crawler's own file — no
  // cross-process race with sibling crawlers.
  env.JOBS_CRAWLER_DATA_JOBS_PATH = resolvedDataJobsPath;

  // The standard template has already written this run's merged working set to
  // its explicit scratch path. In localize-only mode the shared crawler reads
  // that path directly, so reseeding the committed slice is redundant. More
  // importantly, a legitimate source-backed shrink would hit the raw slice
  // writer's byte guard here, before the template's final verified writer can
  // corroborate the disappearance against the source. Keep the seed for
  // callers that do not provide an existing working-set file: in that mode the
  // shared crawler still needs the committed slice as its input.
  if (shouldSeedCrawlerSlicesFromDataJobs({ localizeExistingOnly, dataJobsPath, resolvedDataJobsPath })) {
    seedCrawlerSlicesFromDataJobs(root, scopedCompanyKeys, resolvedDataJobsPath);
  } else {
    console.log('⏭️ Slice seed skipped: localize-only run already has an explicit working-set file.');
  }

  return runSharedCrawlerInProcess({ root, env, detailPageCache, verifiedDetailSnapshot });
}

/**
 * Decide whether the raw committed-slice seed is still needed.
 *
 * The standard crawler template supplies an explicit scratch file and invokes
 * the shared crawler with `JOBS_CRAWLER_LOCALIZE_EXISTING_ONLY=1`; the shared
 * crawler consumes that file directly. The committed slice must remain the
 * previous-run baseline until the template's evidence-gated final write.
 */
export function shouldSeedCrawlerSlicesFromDataJobs({
  localizeExistingOnly = false,
  dataJobsPath,
  resolvedDataJobsPath,
} = {}) {
  return !(
    localizeExistingOnly
    && typeof dataJobsPath === 'string'
    && dataJobsPath.trim()
    && typeof resolvedDataJobsPath === 'string'
    && fs.existsSync(resolvedDataJobsPath)
  );
}

/**
 * The jobs of a slice file as committed by the previous run, for the
 * retranslation baseline. A missing slice is a valid empty baseline; an
 * unreadable or wrong-shaped slice has no baseline, so the crawler's flags
 * on those records are then kept as they are.
 */
function readSliceJobsForBaseline(slicePath) {
  try {
    if (!fs.existsSync(slicePath)) return [];
    const data = JSON.parse(fs.readFileSync(slicePath, 'utf-8'));
    if (Array.isArray(data)) return data;
    return Array.isArray(data?.jobs) ? data.jobs : null;
  } catch {
    return null;
  }
}

/**
 * Raw-seed the per-crawler slice files from the merged data/jobs.json for the
 * given company keys. Raw write only — the quality/normalization gates run in
 * the per-crawler `writeJobsCrawlerSlice` final write (and the assemble-time
 * net), so this stays a thin, cycle-free helper (no import of
 * assemble-jobs-dataset, which itself imports this module).
 *
 * Exported (in addition to being called internally by `runDedicatedBaseCrawler`)
 * so #3089 items 2/3 (empty-slice warn, failure rethrow) are directly unit-
 * testable without spinning up a full crawler run.
 */
export function seedCrawlerSlicesFromDataJobs(root, companyKeys, dataJobsPath) {
  try {
    const keySet = new Set((companyKeys || []).map((k) => String(k).toLowerCase()));
    if (keySet.size === 0) return;
    const resolvedDataJobsPath = dataJobsPath || path.join(root, 'data', 'jobs.json');
    if (!fs.existsSync(resolvedDataJobsPath)) return;
    const all = readJsonFile(resolvedDataJobsPath);
    if (!Array.isArray(all)) return;
    const sliceDir = path.join(root, 'data', 'jobs', 'by-crawler');
    fs.mkdirSync(sliceDir, { recursive: true });
    const byKey = new Map();
    for (const job of all) {
      const key = String(job?.companyKey || '').toLowerCase();
      if (!keySet.has(key)) continue;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(job);
    }
    for (const [key, jobs] of byKey) {
      const slicePath = path.join(sliceDir, `${key}.json`);
      // The slice is about to stop being the previous run's: keep its
      // translation baseline first (crawler-retranslation-baseline.mjs), or
      // every source change of this run would compare against itself.
      if (!getRetranslationBaseline(key)) {
        const baselineJobs = readSliceJobsForBaseline(slicePath);
        if (Array.isArray(baselineJobs)) {
          recordRetranslationBaseline(key, baselineJobs);
        }
      }
      // Same for the checks that compare this run with the previous one: the
      // admission threshold and the summary partition (crawler-previous-run-slice.mjs).
      recordPreviousRunSlice(slicePath);
      writeJson(slicePath, { jobs });
    }
    // A scoped key that matches zero jobs in the merged data/jobs.json is NOT
    // reseeded above (it never enters byKey), so its on-disk slice is left
    // untouched. That is fine for a genuinely-empty crawler, but it is the
    // SILENT failure mode of #3089 item 2: if the crawler writes jobs under a
    // companyKey that differs from the scoped key (an alias or a canton suffix),
    // the seed matches nothing, the existing slice is never refreshed, and the
    // pre-#3070 stale-read bug persists for that crawler with no signal. Surface
    // it: a missing key whose slice file already holds jobs is almost certainly
    // a companyKey mismatch (stale slice), so warn loudly; a missing key with no
    // (or empty) slice is the legitimate "nothing to seed yet" case (info only).
    for (const key of keySet) {
      if (byKey.has(key)) continue;
      let existingJobCount = 0;
      try {
        const existing = JSON.parse(fs.readFileSync(path.join(sliceDir, `${key}.json`), 'utf-8'));
        existingJobCount = Array.isArray(existing?.jobs) ? existing.jobs.length : 0;
      } catch {
        existingJobCount = 0; // missing/unreadable slice → treat as nothing to refresh
      }
      if (existingJobCount > 0) {
        console.warn(
          `⚠️  Slice seed: companyKey "${key}" matched 0 jobs in data/jobs.json but its ` +
            `slice holds ${existingJobCount} job(s) → slice NOT refreshed (likely a companyKey ` +
            `alias/canton-suffix mismatch; that slice may be serving stale localizations).`,
        );
      } else {
        console.log(`ℹ️  Slice seed: companyKey "${key}" matched 0 jobs (no slice to refresh).`);
      }
    }
  } catch (err) {
    // A failed seed (corrupt data/jobs.json, writeJson failing mid-loop) leaves
    // the per-crawler slice files stale → silently reintroduces the pre-#3070
    // stale-read bug (collapsed/wrong-lang job pages) with no CI signal. The
    // early returns above are legitimate "nothing to seed" no-ops; reaching this
    // catch is a real failure, so surface it loudly and rethrow rather than
    // proceeding stale.
    console.error(`❌ Slice seed failed (per-crawler slices may be stale): ${err?.message || err}`);
    throw err;
  }
}

/**
 * Decide whether the translation INFRASTRUCTURE (not an individual job's
 * translation) is down, so untranslated descriptions should defer to
 * translate-pending.yml instead of hard-failing the dedicated crawler.
 *
 * Two independent layers can fail:
 *  - LLM model pool (ai-models.mjs): no model available, or ≥3 models exhausted;
 *  - free-translate cascade (Azure/MyMemory/NLLB/Libre/Lingva/...): exercised
 *    this run (`calls > 0`) but produced zero successes ⇒ every provider down.
 *
 * The cascade signal also checks each field type independently. `successes` is
 * cumulative across all field types, so a run that translates short titles fine
 * but has every (long) description rejected by all providers — e.g. providers
 * refusing the description body for length — would still report `successes > 0`
 * and keep `cascadeDown=false`, leaving description-only gaps to fall on the
 * base tolerance and possibly hard-fail (#2590). When the per-field-type split
 * is present, any field type exercised this run (`calls > 0`) with zero
 * successes marks the cascade down for that field — a systematic outage, not a
 * single job's gap — so those issues defer to translate-pending instead.
 *
 * Pure + side-effect-free so the gate behaviour is unit-testable without the
 * ai-models / free-translate module-global singletons.
 *
 * @param {Object} o
 * @param {boolean} [o.aiModelsLoaded=false] whether ai-models.mjs was imported.
 * @param {boolean|null} [o.aiModelsAvailable=null] `isAnyModelAvailable()` (null on error/unknown).
 * @param {number} [o.aiExhaustedCount=0] number of exhausted LLM models.
 * @param {{calls:number,successes:number,byFieldType?:Object.<string,{calls:number,successes:number}>}|null} [o.cascade=null] free-translate cascade stats.
 * @returns {{ llmDown: boolean, cascadeDown: boolean, infraDown: boolean }}
 */
export function isTranslationInfraDown({
  aiModelsLoaded = false,
  aiModelsAvailable = null,
  aiExhaustedCount = 0,
  cascade = null,
} = {}) {
  const llmDown =
    aiModelsLoaded && (aiModelsAvailable === false || (aiExhaustedCount ?? 0) >= 3);
  // A field type fully down even if another (shorter) field type kept the
  // cumulative successes above zero — catches "descriptions systematically
  // rejected while titles translate" that the aggregate counter masks.
  const anyFieldTypeDown = Object.values(cascade?.byFieldType ?? {}).some(
    (f) => (f?.calls ?? 0) > 0 && (f?.successes ?? 0) === 0,
  );
  const cascadeDown =
    Boolean(cascade) &&
    (((cascade.calls ?? 0) > 0 && (cascade.successes ?? 0) === 0) || anyFieldTypeDown);
  return { llmDown, cascadeDown, infraDown: llmDown || cascadeDown };
}

export function validateDedicatedLocaleCoverage({
  strictEnvVar,
  label,
  dataJobsPath,
  jobsPath,
  isTargetJob,
  locales = DEFAULT_LOCALES,
  minTitleChars = 3,
  minDescriptionChars = 120,
  checkSlug = true,
  detectSourceLang = (text) => detectLang(text, 'it'),
  deriveSlug = deriveLocalizedSlug,
  isTrustedDomain,
  untrustedDomainReason,
  failOnMissingJobsFile = false,
  failWhenNoJobs = false,
  noJobsMessage,
  untranslatedCheck = true,
  sampleLimit = 30,
  minSourceDescriptionCharsForHardValidation = minDescriptionChars,
  // null = "caller didn't set one" (distinct from an explicit 0, which means
  // "this source wants zero tolerance" and must be respected verbatim — see
  // FRO-628 below).
  maxToleratedMissingDescriptions = null,
  // Injectable for tests; defaults to the live free-translate cascade metrics.
  getCascadeStatsFn = getCascadeStats,
}) {
  const resolvedDataJobsPath = dataJobsPath || jobsPath;

  // Auto-repair missing locale fields before validation
  const localeHardening = hardenJobLocaleFields({ dataJobsPath: resolvedDataJobsPath });
  if (localeHardening.changed) {
    console.log(`🛡️ Locale hardening: repaired ${localeHardening.repaired}/${localeHardening.total} jobs (filled missing titleByLocale/descriptionByLocale/slugByLocale).`);
  }
  const hardening = hardenJobsRichResultsData({ dataJobsPath: resolvedDataJobsPath });
  if (hardening.changed) {
    console.log(`🛡️ Shared hardening: baseSalary fixed for ${hardening.updated}/${hardening.total} jobs.`);
  }

  const strict = String(process.env[strictEnvVar] || '1') !== '0';
  if (!strict) return;

  if (!resolvedDataJobsPath || !fs.existsSync(resolvedDataJobsPath)) {
    if (failOnMissingJobsFile) {
      throw new Error(`Missing ${resolvedDataJobsPath}`);
    }
    console.log('ℹ️ jobs.json non trovato — skip validazione locale.');
    return;
  }

  // `let` (not `const`): the per-item non-translation quarantine below (#3789)
  // rewrites the dataset mid-validation and must keep the in-memory copies in
  // sync so later paths (thin-source quarantine) don't resurrect removed jobs.
  let raw = readJsonFile(resolvedDataJobsPath);
  let jobs = Array.isArray(raw) ? raw.filter(isTargetJob) : [];
  if (jobs.length === 0) {
    const message = noJobsMessage || `No ${label} jobs found after crawl.`;
    if (failWhenNoJobs) {
      throw new Error(message);
    }
    console.log(`ℹ️ ${message}`);
    return;
  }

  const blockingIssues = [];
  const softIssues = [];
  const thinSourceBySlug = new Map();
  for (const job of jobs) {
    const baseDesc = String(job?.description || '');
    const baseDescTrimmed = baseDesc.trim();
    const baseDescIsThin = baseDescTrimmed.length < minSourceDescriptionCharsForHardValidation;
    const baseTitle = String(job?.title || '').trim();
    const sourceLang = pinnedTitleSourceLang(job) || detectSourceLang(`${job?.title || ''} ${baseDesc}`, job);
    const titleSourceLang = jobTitleSourceLang({ ...job, sourceLang }, sourceLang);
    // A job carrying an active crawlerMissStreak (mergePreserveLocaleData's
    // grace-period retention, dedicated-crawler-common.mjs) was NOT matched
    // by this run's fresh fetch — it's a carry-over already scheduled to be
    // dropped after CRAWLER_GRACE_PERIOD_MAX_MISSES, not new/verified data. Hard-
    // failing on its (possibly now-untrusted) URL creates a deadlock for any
    // crawler that migrates its source ATS to a new domain: the commit step
    // only runs on crawler_exit==0, so a validation failure here means the
    // miss streak painted onto `job` in-memory this run is never persisted,
    // the stale record never ages out, and the crawler fails forever on the
    // exact same retained entry (observed: cham-swiss-properties after its
    // jobs.ch → Dualoo portal migration, issue #6598).
    const isGracePeriodRetained = Number(job?.crawlerMissStreak) > 0;
    if (
      !isGracePeriodRetained
      && typeof isTrustedDomain === 'function'
      && !isTrustedDomain(String(job?.url || ''))
    ) {
      blockingIssues.push({
        slug: job.slug,
        locale: 'all',
        reason: untrustedDomainReason || 'untrusted_domain',
      });
    }

    for (const locale of locales) {
      const title = String(job?.titleByLocale?.[locale] || '');
      const desc = String(job?.descriptionByLocale?.[locale] || '');
      if (title.trim().length < minTitleChars) {
        blockingIssues.push({ slug: job.slug, locale, reason: 'missing_title' });
      }
      if (desc.trim().length < minDescriptionChars) {
        const issue = { slug: job.slug, locale, reason: 'missing_description' };
        if (baseDescIsThin) {
          softIssues.push(issue);
          if (!thinSourceBySlug.has(job.slug)) {
            thinSourceBySlug.set(job.slug, {
              job,
              issueReasons: new Set(),
            });
          }
          thinSourceBySlug.get(job.slug).issueReasons.add(issue.reason);
        } else blockingIssues.push(issue);
      }
      if (checkSlug) {
        const slug = deriveSlug(job, locale);
        if (!slug) {
          blockingIssues.push({ slug: job.slug, locale, reason: 'missing_slug' });
        }
      }
      if (
        untranslatedCheck &&
        locale !== sourceLang &&
        desc.trim() &&
        normalize(desc) === normalize(baseDesc)
      ) {
        const issue = { slug: job.slug, locale, reason: 'untranslated_description' };
        if (baseDescIsThin) {
          softIssues.push(issue);
          if (!thinSourceBySlug.has(job.slug)) {
            thinSourceBySlug.set(job.slug, {
              job,
              issueReasons: new Set(),
            });
          }
          thinSourceBySlug.get(job.slug).issueReasons.add(issue.reason);
        } else blockingIssues.push(issue);
      }
      // S10 (2026-08-10): report a title that does not read as `locale`, not
      // just one that is a byte-copy of the source. Two changes:
      //  - the verdict comes from the shared primitive, so the partial
      //    translations that make up 96.9% of real failures are visible here at
      //    all (a byte-copy is 3.1% of them);
      //  - the "…but the localized slug differs, so never mind" suppression is
      //    gone. Slug and title are produced by different code paths — the slug
      //    is re-derived by the loops above from company/location even when the
      //    title was never translated — so a correctly-localized slug was
      //    hiding an untranslated title. There is no relationship to lean on.
      // This whole branch is observability: `untranslated_title` only ever
      // reaches `softIssues`, which is console output (see the
      // `localeQualityIssues` log below). It cannot block a crawler run.
      if (
        untranslatedCheck &&
        locale !== sourceLang &&
        locale !== titleSourceLang &&
        title.trim() &&
        titleLooksUntranslated({
          title: title.trim(),
          sourceTitle: String(job?.titleByLocale?.[titleSourceLang] || baseTitle || ''),
          sourceLang: titleSourceLang,
          targetLocale: locale,
          company: job?.company || '',
          location: job?.addressLocality || job?.location || '',
        }).untranslated
      ) {
        softIssues.push({ slug: job.slug, locale, reason: 'untranslated_title' });
      }
      // Check for untranslated slugs (slug identical to source-language slug)
      if (
        untranslatedCheck &&
        checkSlug &&
        locale !== sourceLang &&
        locale !== titleSourceLang
      ) {
        const locSlug = String(job?.slugByLocale?.[locale] || '');
        const srcSlug = String(job?.slugByLocale?.[titleSourceLang] || job?.slug || '');
        if (locSlug && srcSlug && normalize(locSlug) === normalize(srcSlug)) {
          softIssues.push({ slug: job.slug, locale, reason: 'untranslated_slug' });
        }
      }
    }
  }

  if (blockingIssues.length > 0) {
    // Detect AI/translation provider quota exhaustion — when ALL providers are
    // 429'd, missing translations are not a content-quality failure: they're an
    // infrastructure transient. Jobs are saved with `needsRetranslation` flag
    // and the dedicated `translate-pending.yml` workflow retries them once
    // quotas reset. The deploy handoff (`translation-deploy-handoff.mjs`)
    // is the authoritative admission boundary for incomplete translations:
    // fresh `pending` holds briefly, while terminal `fallback` or an expired
    // marker lets the existing locale fallback serve production. Gating again
    // at the crawler creates a chicken-and-egg: the crawler exits 1, the
    // `Commit and push` step skips, so the new jobs (with their flag) never
    // reach git, so translate-pending has nothing to recover.
    //
    // FRO-424 (initial scope): when ALL models 429'd, tolerate ALL translation issues.
    // FRO-543 (2026-05-11): also tolerate when 3+ models 429'd OR when
    //   SKIP_AI_TRANSLATION=1 — same root cause (transient infra), same recovery
    //   path (translate-pending + deploy gate). Crawler-level strict mode keeps
    //   blocking on NON-translation issues (parser bugs, missing source data).
    const TRANSLATION_ISSUES = new Set([
      'missing_description', 'untranslated_description',
      'missing_title', 'untranslated_title',
    ]);
    // #3789 (follow-up of #3788/#3783): the gate was still ALL-OR-NOTHING for
    // NON-translation blocking issues. One structurally invalid job (e.g. a
    // missing/bad slug, an untrusted domain) threw at the bottom of this
    // function, the crawler exited non-zero, and — since every generated
    // crawler-group-*.yml only commits when the crawler exits 0 — the ENTIRE
    // batch was silently discarded, valid jobs included. Make this per-item
    // instead: QUARANTINE only the invalid jobs from the persisted dataset
    // (they stay excluded — validation is not weakened) so the valid jobs
    // still commit. Two escape hatches keep the loud failure where it is the
    // safer outcome:
    //   1. SYSTEMIC (>= JOBS_SYSTEMIC_INVALID_RATIO of the batch invalid, and
    //      at least JOBS_SYSTEMIC_MIN_OBSERVED * that ratio invalid — see
    //      `isSystemicRejection`): that pattern is a parser break, not a
    //      per-item glitch — hard-fail so the previous dataset stays intact
    //      and the workflow's issue-creation path fires.
    //   2. EVERY job invalid (incl. a 1-job source): quarantining would wipe
    //      the crawler's whole dataset silently — worse than failing loudly.
    const nonTranslationBlocking = blockingIssues.filter((i) => !TRANSLATION_ISSUES.has(i.reason));
    if (nonTranslationBlocking.length > 0) {
      const invalidSlugs = new Set(nonTranslationBlocking.map((i) => i.slug));
      const invalidJobs = jobs.filter((j) => invalidSlugs.has(j?.slug));
      // Same sample floor as the per-record valve (#7702): on a 3-job source
      // two invalid records read as 67% and hard-fail the batch, discarding
      // the one valid job with them, where the ratio has no sample to speak of.
      const systemic = isSystemicRejection(invalidJobs.length, jobs.length);
      if (!systemic && invalidJobs.length > 0 && invalidJobs.length < jobs.length) {
        const sample = nonTranslationBlocking
          .slice(0, sampleLimit)
          .map((i) => `- ${i.slug} [${i.locale}] ${i.reason}`)
          .join('\n');
        try {
          const kept = raw.filter((j) => !(isTargetJob(j) && invalidSlugs.has(j?.slug)));
          writeJson(resolvedDataJobsPath, kept);
          const publicJobsPath = inferPublicJobsPath(resolvedDataJobsPath);
          if (fs.existsSync(publicJobsPath)) {
            writeJson(publicJobsPath, kept);
          }
          console.warn(
            `⚠️ ${label}: ${invalidJobs.length}/${jobs.length} job(s) failed non-translation validation — quarantined ONLY those from the dataset (${raw.length} → ${kept.length}) so the remaining valid job(s) still commit (per-item gate, #3789; previously the whole batch was discarded).\n${sample}`
          );
          raw = kept;
          jobs = jobs.filter((j) => !invalidSlugs.has(j?.slug));
          // The quarantined jobs are gone from the dataset: drop ALL their
          // issues (translation ones included) so the tolerance math below
          // only sees jobs that can actually commit.
          const remainingBlocking = blockingIssues.filter((i) => !invalidSlugs.has(i.slug));
          blockingIssues.length = 0;
          blockingIssues.push(...remainingBlocking);
          const remainingSoft = softIssues.filter((i) => !invalidSlugs.has(i.slug));
          softIssues.length = 0;
          softIssues.push(...remainingSoft);
          for (const slug of invalidSlugs) thinSourceBySlug.delete(slug);
          if (process.env.GITHUB_STEP_SUMMARY) {
            try {
              fs.appendFileSync(
                process.env.GITHUB_STEP_SUMMARY,
                `\n⚠️ **${label}**: quarantined ${invalidJobs.length} job(s) with non-translation validation failure(s) ` +
                `(kept ${jobs.length} valid job(s) — per-item commit gate, #3789):\n${sample}\n`,
              );
            } catch { /* best-effort only */ }
          }
        } catch (quarantineErr) {
          // Quarantine write failed: leave blockingIssues intact so the final
          // throw below preserves the previous (safe) all-or-nothing behavior.
          console.warn(`⚠️ ${label} invalid-job quarantine failed: ${quarantineErr?.message || quarantineErr} — falling back to hard failure.`);
        }
      }
    }
    if (blockingIssues.length === 0 && softIssues.length === 0) {
      console.log(`✅ ${label} localization validation passed for ${jobs.length} jobs (${locales.length} locales).`);
      return;
    }
    // FRO-628 (2026-07-07): crawlers that never set an explicit tolerance
    // defaulted to 0 — a single untranslated job (one transient 429 mid-run)
    // discarded the ENTIRE batch, including every other successfully
    // translated job (#3783: ALTEN lost 3/3 jobs over 1 bad locale, and
    // ~105 sibling crawlers share the same implicit-0 gap). Give the unset
    // case a size-proportional floor instead — small enough that a genuine
    // systemic translation break (most/all jobs affected) still hard-fails.
    // Callers that DO set an explicit value (including 0, e.g. a source
    // whose content-quality bar demands zero tolerance) keep it verbatim;
    // this floor only fills in when nothing was configured.
    const usedExplicitTolerance = maxToleratedMissingDescriptions !== null;
    const DEFAULT_TRANSLATION_TOLERANCE_RATIO = Number(process.env.JOBS_TRANSLATION_TOLERANCE_RATIO) || 0.2;
    const ratioTolerance = Math.max(1, Math.ceil(jobs.length * DEFAULT_TRANSLATION_TOLERANCE_RATIO));
    let effectiveTolerance = usedExplicitTolerance
      ? maxToleratedMissingDescriptions
      : ratioTolerance;

    // Detect whether the translation INFRASTRUCTURE is down (vs an individual
    // job's translation being absent). Two independent layers can fail: the LLM
    // model pool (ai-models.mjs) and the free-translate cascade (Azure / MyMemory
    // / NLLB / Libre / Lingva / ...). Until #2536/#2570 the gate only inspected
    // the LLM pool, so when every Azure key 401'd and the free tiers were
    // off/empty — `_aiModels` reporting "0 exhausted" because it was never the
    // bottleneck — untranslated descriptions hard-failed the dedicated crawler
    // and discarded successfully-crawled jobs. `isTranslationInfraDown` now ORs
    // in the cascade signal (exercised this run but zero successes ⇒ every
    // provider down). Side-effect-free + injectable so the gate is unit-testable.
    let aiModelStats = null;
    let aiModelsAvailable = null;
    if (_aiModels) {
      try { aiModelStats = _aiModels.getStats(); } catch { /* stats not available */ }
      try { aiModelsAvailable = _aiModels.isAnyModelAvailable(); } catch { /* not available */ }
    }
    let cascade = null;
    try { cascade = getCascadeStatsFn(); } catch { /* cascade stats not available */ }

    const infra = isTranslationInfraDown({
      aiModelsLoaded: Boolean(_aiModels),
      aiModelsAvailable,
      aiExhaustedCount: aiModelStats?.exhaustedModels?.length ?? 0,
      cascade,
    });
    const aiInfrastructureFailure = infra.infraDown;
    if (aiInfrastructureFailure) {
      const translationIssueCount = blockingIssues.filter((i) => TRANSLATION_ISSUES.has(i.reason)).length;
      const detail = infra.cascadeDown && !infra.llmDown
        ? `free-translate cascade exhausted (${cascade.calls} calls, 0 successes — all translation providers down)`
        : `AI quota exhaustion (${aiModelStats?.exhaustedModels?.length || 0} models exhausted)`;
      console.warn(`⚠️  Translation infrastructure failure: ${detail}. ` +
        `${translationIssueCount} jobs have incomplete translations — saved with needsRetranslation flag. ` +
        `Run translate-pending workflow before deploying.`);
    }

    // Treat SKIP_AI_TRANSLATION=1 and confirmed AI quota exhaustion as the same
    // signal: translation issues are deferred to translate-pending.yml. This is
    // the only place the crawler tolerates them — non-translation issues still
    // block.
    const deferToTranslatePending =
      process.env.SKIP_AI_TRANSLATION === '1' || aiInfrastructureFailure;
    if (deferToTranslatePending) {
      const translationIssues = blockingIssues.filter((i) => TRANSLATION_ISSUES.has(i.reason));
      const otherIssues = blockingIssues.filter((i) => !TRANSLATION_ISSUES.has(i.reason));
      if (translationIssues.length > 0 && otherIssues.length === 0) {
        const reason = process.env.SKIP_AI_TRANSLATION === '1'
          ? 'SKIP_AI_TRANSLATION=1'
          : 'AI quota exhaustion';
        console.warn(`⚠️  ${reason} — ${translationIssues.length} translation issue(s) deferred to translate-pending workflow`);
        softIssues.push(...translationIssues);
        blockingIssues.length = 0;
      }
    }

    // Tolerate translation-related issues up to the base tolerance (FRO-317) —
    // applies even when AI infrastructure looks healthy, e.g. a transient
    // single-model 429 that left a couple of jobs untranslated.
    //
    // The tolerance itself (both the ratio floor above and an explicit
    // maxToleratedMissingDescriptions) is dimensioned per-JOB ("a single
    // untranslated job", FRO-628 comment above) — but until now it was
    // compared against the raw per-LOCALE issue count. A crawler with N
    // non-source locales turns ONE untranslated job into N blocking issues
    // (title+description across it/de/fr, say), so the same "one bad job"
    // scenario the floor was built to absorb silently stopped being
    // absorbed as soon as a crawler had more than 2 locales — hard-failing
    // (and discarding the whole successfully-crawled batch) on exactly the
    // single-job gap this tolerance exists for (#6270: grace-la-margna, 4
    // locales, ratio floor 2, one untranslated job → 3 issues > 2, stale
    // 11+ days). Count distinct affected jobs instead, matching the
    // per-job intent of both tolerance sources.
    if (blockingIssues.length > 0 && effectiveTolerance > 0) {
      const translationIssues = blockingIssues.filter((i) => TRANSLATION_ISSUES.has(i.reason));
      const otherIssues = blockingIssues.filter((i) => !TRANSLATION_ISSUES.has(i.reason));
      const affectedJobCount = new Set(translationIssues.map((i) => i.slug)).size;
      if (affectedJobCount <= effectiveTolerance && otherIssues.length === 0) {
        const sample = translationIssues.slice(0, 10).map((i) => `${i.slug} [${i.locale}] ${i.reason}`).join(', ');
        const suffix = translationIssues.length > 10 ? ` ... and ${translationIssues.length - 10} more` : '';
        console.warn(`⚠️  Tolerating ${translationIssues.length} translation issue(s) across ${affectedJobCount} job(s) (tolerance ${effectiveTolerance} jobs): ${sample}${suffix}`);
        softIssues.push(...translationIssues);
        blockingIssues.length = 0;
        // FRO-628 visibility: this specific commit-would-succeed path only
        // exists because of the NEW ratio floor (an explicit tolerance was
        // already silent pre-existing behavior for 26+ crawlers — not
        // touched here). validateDedicatedLocaleCoverage is called
        // synchronously by ~130 crawler scripts, so a GitHub issue (async,
        // requires gh auth that isn't guaranteed outside CI) isn't a safe
        // fire-and-forget here; the run's own Step Summary is — it's
        // synchronous, needs no auth, and is exactly where a human already
        // looks after an anomalous run.
        if (!usedExplicitTolerance && process.env.GITHUB_STEP_SUMMARY) {
          try {
            fs.appendFileSync(
              process.env.GITHUB_STEP_SUMMARY,
              `\n⚠️ **${label}**: tolerated ${translationIssues.length} translation issue(s) ` +
              `(proportional tolerance ${effectiveTolerance}/${jobs.length} jobs): ${sample}${suffix}\n` +
              `Recovered by translate-pending.yml; a fresh pending handoff holds deploy briefly, then fallback prevents an indefinite production hold.\n`,
            );
          } catch { /* best-effort only */ }
        }
      }
    }
  }

  if (blockingIssues.length > 0) {
    const sample = blockingIssues
      .slice(0, sampleLimit)
      .map((i) => `- ${i.slug} [${i.locale}] ${i.reason}`)
      .join('\n');
    throw new Error(
      `${label} localization validation failed (${blockingIssues.length} issues).\n${sample}\nSet ${strictEnvVar}=0 to skip strict validation.`
    );
  }

  if (softIssues.length > 0) {
    const thinDiagnostics = [...thinSourceBySlug.values()].map(({ job, issueReasons }) => {
      const diagnosis = classifyThinSource(job, minSourceDescriptionCharsForHardValidation);
      return {
        slug: job?.slug || 'unknown',
        url: String(job?.url || ''),
        sourceLen: diagnosis.sourceLen,
        suspicious: diagnosis.suspicious,
        diagnosisReasons: diagnosis.reasons,
        issueReasons: [...issueReasons],
      };
    });
    const suspiciousThin = thinDiagnostics.filter((d) => d.suspicious);
    if (suspiciousThin.length > 0) {
      const sample = suspiciousThin
        .slice(0, sampleLimit)
        .map((d) => `- ${d.slug} len=${d.sourceLen} issues=${d.issueReasons.join(',')} diagnosis=${d.diagnosisReasons.join(',') || 'ultra_thin'} url=${d.url}`)
        .join('\n');

      // Ratio-gate the abort. The crawler guard's job is to catch PARSER BREAKS
      // (systemic extraction failure), NOT to act as the thin-content index gate
      // — the build owns that (build-plugins/jobsSeoPagesPlugin.ts noindexes and
      // excludes <50-word jobs from the sitemap; build-plugins/jobBoardSeo.ts
      // gates board inclusion on >=50 words). Many sources (listing-only ATS at
      // hospitals/hotels) legitimately have a couple of ultra-short postings;
      // bricking the whole run on those discards every good job and files a
      // false-positive issue. So: HARD-FAIL only when the suspicious-thin ratio
      // is systemic (>= SYSTEMIC_THIN_RATIO of the crawled jobs) — that signals a
      // genuine parser regression. Below the threshold: WARN and QUARANTINE the
      // suspicious-thin jobs from the persisted dataset so they're never indexed,
      // while the good jobs commit normally.
      const SYSTEMIC_THIN_RATIO = Number(process.env.JOBS_SYSTEMIC_THIN_RATIO) || 0.5;
      const suspiciousRatio = suspiciousThin.length / jobs.length;
      // Require an absolute floor of >=2 thin jobs too: on a tiny listing source
      // (2-4 jobs) a SINGLE naturally-short posting is already >=50% and would
      // otherwise still brick the whole run. A parser break manifests as MANY
      // thin jobs, so one thin job is never "systemic" regardless of ratio.
      //
      // ...AND require a minimum TOTAL job count (>=4 by default). On a micro-
      // source with exactly 2-3 postings all naturally short, ratio hits 1.0 with
      // count >=2 — indistinguishable from a 2-3-job parser break, so the gate
      // would still hard-fail + file a spurious priority:high issue EVERY run.
      // A genuine parser break manifests across MANY jobs; below this floor the
      // signal is too weak to justify bricking the run, so micro-sources are
      // relegated to the (safer) quarantine path: thin jobs are dropped from the
      // dataset (the build noindexes/sitemap-excludes them anyway) and no issue
      // is filed. Only sources with enough jobs to make "majority thin" a
      // reliable parser-break signal hard-fail.
      const SYSTEMIC_MIN_TOTAL = Number(process.env.JOBS_SYSTEMIC_MIN_TOTAL) || 4;
      const systemic =
        suspiciousRatio >= SYSTEMIC_THIN_RATIO &&
        suspiciousThin.length >= 2 &&
        jobs.length >= SYSTEMIC_MIN_TOTAL;

      if (systemic) {
        throw new Error(
          `${label} thin-source investigation failed (${suspiciousThin.length}/${jobs.length} jobs = ${(suspiciousRatio * 100).toFixed(0)}% suspected crawl issues, >= ${(SYSTEMIC_THIN_RATIO * 100).toFixed(0)}% systemic threshold → likely parser break).\n${sample}\nInvestigate crawler extraction for these URLs before disabling strict validation.`
        );
      }

      // Non-systemic: either a few naturally-thin postings among many good ones
      // (ratio below the systemic threshold), or a micro-source below the total-
      // job floor (too few jobs for "majority thin" to be a reliable parser-break
      // signal). Both are quarantined rather than hard-failed.
      const quarantineSlugs = new Set(suspiciousThin.map((d) => d.slug));
      const nonSystemicReason =
        jobs.length < SYSTEMIC_MIN_TOTAL
          ? `micro-source (${jobs.length} job(s) < ${SYSTEMIC_MIN_TOTAL} total floor) — too few to distinguish naturally-short postings from a parser break`
          : `${(suspiciousRatio * 100).toFixed(0)}% < ${(SYSTEMIC_THIN_RATIO * 100).toFixed(0)}% systemic ratio`;
      console.warn(
        `⚠️ ${label} thin-source: ${suspiciousThin.length}/${jobs.length} suspicious job(s), ${nonSystemicReason} — NOT a parser break. Quarantining them from the dataset (the good jobs commit; the build also noindexes/sitemap-excludes <50-word pages).\n${sample}`
      );
      try {
        const removed = raw.filter((j) => isTargetJob(j) && quarantineSlugs.has(j?.slug));
        const kept = raw.filter((j) => !(isTargetJob(j) && quarantineSlugs.has(j?.slug)));
        if (removed.length > 0) {
          writeJson(resolvedDataJobsPath, kept);
          const publicJobsPath = inferPublicJobsPath(resolvedDataJobsPath);
          if (fs.existsSync(publicJobsPath)) {
            writeJson(publicJobsPath, kept);
          }
          console.warn(`🧹 ${label} quarantined ${removed.length} thin job(s) from the dataset (${raw.length} → ${kept.length}).`);
        }
      } catch (quarantineErr) {
        console.warn(`⚠️ ${label} thin-source quarantine write failed: ${quarantineErr?.message || quarantineErr}. Build-level thin-content noindex still applies.`);
      }
    }

    const localeQualityIssues = softIssues.filter((i) => i.reason === 'untranslated_title' || i.reason === 'untranslated_slug');
    const thinSourceIssues = softIssues.filter((i) => i.reason !== 'untranslated_title' && i.reason !== 'untranslated_slug');
    if (thinSourceIssues.length > 0) {
      const sample = thinSourceIssues
        .slice(0, sampleLimit)
        .map((i) => `- ${i.slug} [${i.locale}] ${i.reason}`)
        .join('\n');
      const diagSample = thinDiagnostics
        .slice(0, sampleLimit)
        .map((d) => `- ${d.slug} len=${d.sourceLen} issues=${d.issueReasons.join(',')} url=${d.url}`)
        .join('\n');
      console.log(
        `⚠️ ${label} localization soft issues (${thinSourceIssues.length}) kept as warning: source descriptions are short (<${minSourceDescriptionCharsForHardValidation} chars) but no crawl-bug signal detected.\n${sample}\n🔎 Thin-source diagnostics:\n${diagSample}`
      );
    }
    if (localeQualityIssues.length > 0) {
      const sample = localeQualityIssues
        .slice(0, sampleLimit)
        .map((i) => `- ${i.slug} [${i.locale}] ${i.reason}`)
        .join('\n');
      console.log(
        `⚠️ ${label} locale quality issues (${localeQualityIssues.length}): untranslated titles or slugs detected — re-run crawler with forced re-localization.\n${sample}`
      );
    }
  }

  console.log(`✅ ${label} localization validation passed for ${jobs.length} jobs (${locales.length} locales).`);
}

// ---------------------------------------------------------------------------
// Job classification utilities (migrated from shared-jobs-crawler — FRO-188)
// ---------------------------------------------------------------------------

// A source value is matched against these keys as a WHOLE value: as
// substrings, "intern" hit "internazionale" and "temp" hit "tempo pieno".
const CONTRACT_MAP = {
  full_time: 'full-time',
  fulltime: 'full-time',
  full: 'full-time',
  part_time: 'part-time',
  parttime: 'part-time',
  temporary: 'temporary',
  temp: 'temporary',
  intern: 'internship',
  internship: 'internship',
  contractor: 'contract',
  contract: 'contract',
};

export function guessCategory(title = '', description = '') {
  const t = `${title} ${description}`.toLowerCase();
  if (/(nurse|doctor|clinica|ospedal|healthcare|health\s*care|medical|infermier|farmac|medico|psicologo|psichiatr|sanitari|terapist|chirurg|ostetr|ortoped|salute\s+mentale|curante)\b/.test(t)) return 'health';
  if (/(software|developer|devops|cloud|frontend|backend|full stack|security|informatica|sviluppo\s+software)\b/.test(t)) return 'tech';
  if (/\b(data\s+(?:engineer|scien|analy|warehouse|lake|pipelin|mining|govern)|programm(?:er|ier|ing|ierung))\b/.test(t)) return 'tech';
  if (/(finance|bank|contab|account|audit|tax|wealth|risk|finanz|cred|invest)/.test(t)) return 'finance';
  if (/(engineer|ingegner|mechanic|electrical|automation|industrial|lavori\s+pubblici|edil|costruzion)/.test(t)) return 'engineering';
  if (/(admin|assistant|back office|hr|human resources|segret|amministrativ|servizi\s+generali|operatore\s+socio|collaborat\w+\s+amministrativ)/.test(t)) return 'admin';
  if (/(sales|commercial|business development|account manager|retail|store|vendita|commerciale)/.test(t)) return 'sales';
  return 'other';
}

/**
 * Extract the workload percent from ONE source string: a RANGE
 * ("70% - 100%", "70\u2013100%") classifies by its upper bound \u2014 a job is only
 * genuinely part-time when even its maximum workload stays below the
 * full-time threshold (#3482) \u2014 otherwise the FIRST single percent wins.
 */
export { workloadPercent };

// Whole words only. `\b` is ASCII-only, so it would see a boundary next to
// "é" or "ä"; the Unicode lookarounds do not.
const contractWords = (alternatives) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, 'u');

const PART_TIME_WORDS = contractWords('part[\\s_-]?time|tempo parziale');

// A source label or a job title: the bare word names the contract.
const LABEL_CONTRACT_PATTERNS = [
  ['internship', [
    contractWords('intern|interns|internship|internships|stagiaire|stagiaires|stagista|stagisti|stagiste|tirocinio|tirocini|tirocinante|tirocinanti'),
    // "early stage", "seed-stage", "stage manager" are not internships.
    contractWords('(?<!(?:early|late|growth|seed|concept|multi)[\\s-])stages?(?![\\s-](?:manager|management|gate))'),
    // German compounds: "Hochschulpraktikum", "Praktikumsstelle".
    /praktik(?:um|ant|a(?![\p{L}]))/u,
    // Apprenticeships are deliberately absent: the site prints this type as "Stage".
  ]],
  ['temporary', [
    contractWords('temp|temporary|temporaneo|temporanea|temporaire|temporaires|temporär|temporäre|temporären|temporärer|temporäres|determinato|fixed[\\s-]term'),
    /temporär(?:stelle|einsatz|job|anstellung|mitarbeit)/u,
  ]],
  ['contract', [contractWords('contractor|contractors|freelance|freelancer')]],
];

// A description is noisy ("a concept stage", "tirocinio concluso" as a
// requirement), so only a phrase that describes THIS contract counts.
const DESCRIPTION_CONTRACT_PATTERNS = [
  ['internship', [
    contractWords('(?:lo|questo|il presente) stage (?:è|si|avrà|ha|prevede|dura|offre)|(?:offriamo|proponiamo|offre|cerchiamo|ricerchiamo) (?:uno )?stage|contratto di stage|durata dello stage|stage (?:formativo|retribuito|curriculare|extracurriculare)'),
    // In Ticino "tirocinio" is also an apprenticeship (years): only a length in months counts.
    contractWords('(?:offriamo|proponiamo|offre|cerchiamo|ricerchiamo) (?:un )?tirocinio (?:\\p{L}+ )?di (?:\\d{1,2}|due|tre|quattro|sei|nove|dodici) mesi'),
    contractWords('(?:this|the) internship|internship (?:position|opportunity|program(?:me)?)|as an intern|this is an? (?:\\p{L}+ )?internship'),
    contractWords("(?:we are|we['’]re) (?:looking for|seeking|hiring) an? (?:\\p{L}+ )?intern(?![\\s-](?:coordinator|supervisor|manager|mentor|program(?:me)?))"),
    // Not "ihres": "während ihres Praktikums" is mostly about students a qualified hire supervises.
    contractWords('(?:das|dieses) praktikum (?:dauert|startet|beginnt|bietet|ist|richtet)|praktikum von \\d+|\\d+[\\s-]?monatige[snm]? praktikums?|(?:im rahmen|während) (?:des|deines) praktikums|(?:unser|unserem) (?:\\p{L}+-)?praktikum'),
    contractWords("(?:ce|le) stage (?:dure|débute|est|se|s['’]adresse)|stage de \\d+ mois|convention de stage|durée du stage|(?:rejoignez|rejoins|intégrez) notre programme de stage"),
  ]],
  ['temporary', [
    contractWords('tempo determinato|contratto determinato|fixed[\\s-]term'),
    contractWords('temporary (?:position|contract|role|assignment|employment|job|appointment)|(?:position|role|contract) is temporary'),
    contractWords('(?:contratto|impiego|incarico|posto) temporaneo|(?:assunzione|posizione|mansione) temporanea'),
    contractWords('temporär(?:e|en|er|es)? (?:anstellung|stelle|einsatz|vertrag|basis|arbeitsverhältnis)|temporärstelle|temporäreinsatz'),
    contractWords('(?:die|diese) (?:stelle|position|anstellung) ist temporär'),
    contractWords('(?:contrat|poste|emploi) temporaire|mission temporaire|temporäranstellung|suchen (?:wir )?temporäre (?:mitarbeitende|mitarbeiter|unterstützung|aushilfen?)'),
    // A labelled field: "Vertragsart: Temporär", "Type de contrat : Temporaire".
    contractWords('(?:type de contrat|contract type|contract|employment type|tipo di contratto|anstellungsart|vertragsart)\\s*\\**\\s*:[\\s*]*(?:temporaire|temporary|temporaneo|temporär|fixed[\\s-]term)'),
  ]],
  ['contract', [
    contractWords('freelance (?:contract|position|basis)|contratto (?:da )?freelance|as a (?:contractor|freelancer)|contractor (?:position|role)|contrat (?:en )?freelance'),
  ]],
];

const cleanContractText = (v) => String(v ?? '').normalize('NFC').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

function contractFromText(text, patterns) {
  for (const [contract, regexes] of patterns) {
    if (regexes.some((re) => re.test(text))) return contract;
  }
  return '';
}

export function normalizeContract(raw = '', title = '', description = '') {
  // Workload precedence: rawContract, then title, then description — the
  // description is NOISY (Swiss ads carry marketing percentages like "100%
  // Lohnfortzahlung bei Krankheit"), so a blanket max over every percent in
  // the whole ad would flip an explicit "Verkäufer 60%" title to full-time.
  // Within the first source carrying a percent, a range classifies by its
  // upper bound (#3482), a single value by first match.
  const [rawText, titleText, descriptionText] = [raw, title, description].map(cleanContractText);
  let percent = NaN;
  for (const source of [rawText, titleText, descriptionText]) {
    percent = workloadPercent(source);
    if (Number.isFinite(percent)) break;
  }
  if (Number.isFinite(percent) && percent > 0 && percent < PART_TIME_MAX_WORKLOAD) return 'part-time';

  // The source value: first the whole value (a JSON-LD list arrives joined
  // with commas), then the words of a label such as "Temporär" or "Praktikum".
  // "https://schema.org/PartTimeEmployee" names the same value as "PART_TIME".
  const rawValues = rawText.split(/[,;|]/).map((v) => v.trim()
    .replace(/^https?:\/\/.*[/#]/, '')
    .replace(/[\s-]+/g, '_')
    .replace(/_?(?:employee|employment)$/, ''));
  for (const [key, contract] of Object.entries(CONTRACT_MAP)) {
    if (rawValues.includes(key)) return contract;
  }
  // Part-time by words is deliberately unchanged: any "full" outweighs it.
  const allText = `${rawText} ${titleText} ${descriptionText}`;
  if (!allText.includes('full') && PART_TIME_WORDS.test(allText)) return 'part-time';

  const rawLabel = rawText.replace(/_/g, ' ');
  const fromRaw = contractFromText(rawLabel, LABEL_CONTRACT_PATTERNS);
  if (fromRaw) return fromRaw;

  return contractFromText(titleText, LABEL_CONTRACT_PATTERNS)
    || contractFromText(descriptionText, DESCRIPTION_CONTRACT_PATTERNS)
    || 'full-time';
}

// ─── Job quality scoring ──────────────────────────────────────────────────────

/**
 * Compute a numeric quality score for a job from its structured fields.
 * Title threshold is 5 (not 8) to accommodate short Italian job titles
 * (e.g. "Cuoco"=5, "Gerente"=7, "Autista"=7).
 */
export function qualityScore(job) {
  let score = 0;
  if (job.title && job.title.length >= 5) score += 2;
  if (job.company && job.company.length >= 2) score += 1;
  if (job.location && job.location.length >= 2) score += 1;
  if (job.description && job.description.length >= 120) score += 2;
  if (job.requirements?.length) score += 1;
  if (job.url) score += 1;
  return score;
}

function normalizeForRestatement(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A description that only restates the record's own title — alone or with the
 * company appended — carries no source content whatsoever. It is the
 * placeholder several parser families synthesise when the detail body is
 * missing (`descriptionText || `${title} — ${companyName}``, e.g.
 * `scripts/lib/prospective-ch-job-parser-common.mjs`), and a character floor
 * can never catch it: a long enough title clears any floor. Measured on the
 * published corpus of 2026-09-05 (dataset 44187f6), 14 rows across SIX
 * unrelated crawler families ship one — ikea 5, kantonsspital-uri 3,
 * recruitingapp-2563 3, a-group 1, hopital-du-valais 1, spital-schwyz 1 — and
 * `recruitingapp-2563` proves the point: its placeholder is 148 chars, well
 * over the 120-char floor. So the invariant is provenance, not length, and it
 * lives in this shared gate because every dedicated crawler publishes through
 * it: no single adapter can reintroduce the defect on its own.
 */
export function descriptionRestatesTitle(job) {
  const description = normalizeForRestatement(job?.description);
  const title = normalizeForRestatement(job?.title);
  if (!description || !title) return false;
  const company = normalizeForRestatement(job?.company);
  return description === title || (Boolean(company) && description === `${title} ${company}`);
}

/**
 * Evaluate whether a job meets the minimum quality threshold.
 * Returns { accepted, score, reasons }.
 */
export function evaluateJobQuality(job, { minQualityScore, minDescriptionChars }) {
  const reasons = [];
  const score = qualityScore(job);
  const descLen = (job.description || '').length;
  if (descLen < minDescriptionChars) reasons.push(`thin_description_lt_${minDescriptionChars}`);
  if (descriptionRestatesTitle(job)) reasons.push('description_restates_title');
  if (score < minQualityScore) reasons.push(`quality_score_lt_${minQualityScore}`);
  return { accepted: reasons.length === 0, score, reasons };
}

// ─── Detailed Job Quality Score (FRO-585) ────────────────────────────────────
// Computes a 0–100 quality score across 4 dimensions, each worth 0–25 points.
// Used post-translation to measure crawler output quality.

const HTML_RESIDUE_RE = /<\/?[a-z][\s\S]*?>/i;
const ENCODED_ENTITY_RE = /&(?:amp|lt|gt|quot|#\d{2,5}|#x[0-9a-f]{2,4});/i;
const SCRIPT_TAG_RE = /<script(?=[\s/>])[\s\S]*?<\/script>/i;

/**
 * Compute a detailed quality score for a single job.
 * @param {object} job - A job object (post-translation)
 * @returns {{ total: number, breakdown: { cleanliness: number, richness: number, translation: number, completeness: number } }}
 */
export function computeJobQualityScore(job) {
  let cleanliness = 25;
  let richness = 0;
  let translation = 0;
  let completeness = 0;

  // ── 1. Text cleanliness (0–25): deductions for HTML residue, encoded entities, script tags ──
  const allText = [
    String(job.title || ''),
    String(job.description || ''),
    ...Object.values(job.titleByLocale || {}),
    ...Object.values(job.descriptionByLocale || {}),
  ].join(' ');

  if (SCRIPT_TAG_RE.test(allText)) cleanliness -= 15;
  if (HTML_RESIDUE_RE.test(allText)) cleanliness -= 8;
  if (ENCODED_ENTITY_RE.test(allText)) cleanliness -= 5;
  cleanliness = Math.max(0, cleanliness);

  // ── 2. Content richness (0–25): description length and meaningful detail ──
  const desc = String(job.description || '').trim();
  const descLen = desc.length;
  if (descLen > 500) richness += 10;
  else if (descLen > 200) richness += 6;
  else if (descLen > 100) richness += 3;
  // Not thin content (>50 words)
  const wordCount = desc.split(/\s+/).filter(Boolean).length;
  if (wordCount >= 50) richness += 8;
  else if (wordCount >= 25) richness += 4;
  // Has structured sections (headings, lists)
  if (/^##\s/m.test(desc) || /^[-*]\s/m.test(desc)) richness += 4;
  // Has requirements or meaningful detail
  if (Array.isArray(job.requirements) && job.requirements.length > 0) richness += 3;
  else if (/requisiti|requirements|anforderungen|exigences/i.test(desc)) richness += 2;
  richness = Math.min(25, richness);

  // ── 3. Translation quality (0–25): all 4 locales present, titles differ ──
  const locales = ['it', 'en', 'de', 'fr'];
  const titleByLocale = job.titleByLocale || {};
  const descByLocale = job.descriptionByLocale || {};

  // Count locales with non-empty title
  const titleLocales = locales.filter(l => String(titleByLocale[l] || '').trim().length > 0);
  const descLocales = locales.filter(l => String(descByLocale[l] || '').trim().length > 0);

  // Points for locale coverage
  translation += Math.round((titleLocales.length / 4) * 8);  // 0–8
  translation += Math.round((descLocales.length / 4) * 8);   // 0–8

  // Points for title differentiation (not just Italian copied)
  const uniqueTitles = new Set(titleLocales.map(l => String(titleByLocale[l]).trim().toLowerCase()));
  if (uniqueTitles.size >= 3) translation += 5;
  else if (uniqueTitles.size >= 2) translation += 3;

  // Points for description differentiation
  const uniqueDescs = new Set(descLocales.map(l => String(descByLocale[l]).trim().toLowerCase().slice(0, 200)));
  if (uniqueDescs.size >= 3) translation += 4;
  else if (uniqueDescs.size >= 2) translation += 2;

  translation = Math.min(25, translation);

  // ── 4. Data completeness (0–25): salary, location, postal code, street, domain, URL ──
  const hasSalary = !!(job.baseSalary || job.salaryMin || job.salaryMax);
  const hasLocation = !!(job.addressLocality || job.location);
  const hasPostalCode = !!job.postalCode;
  const hasStreetAddress = !!job.streetAddress;
  const hasDomain = !!job.companyDomain;
  const hasUrl = !!job.url;
  const hasCompany = !!(job.company && String(job.company).trim().length >= 2);
  const hasPostedDate = !!job.postedDate;

  if (hasSalary) completeness += 5;
  if (hasLocation) completeness += 4;
  if (hasPostalCode) completeness += 3;
  if (hasStreetAddress) completeness += 3;
  if (hasDomain) completeness += 3;
  if (hasUrl) completeness += 3;
  if (hasCompany) completeness += 2;
  if (hasPostedDate) completeness += 2;
  completeness = Math.min(25, completeness);

  const total = cleanliness + richness + translation + completeness;
  return { total, breakdown: { cleanliness, richness, translation, completeness } };
}

/**
 * Compute aggregate quality scores for all jobs from a crawler.
 * @param {Array} jobs - Array of job objects
 * @param {string} crawlerSlug - The crawler key/slug
 * @returns {{ slug: string, avgScore: number, breakdown: { cleanliness: number, richness: number, translation: number, completeness: number }, jobCount: number, lastUpdated: string, worstJobs: Array }}
 */
export function computeCrawlerQualityAggregate(jobs, crawlerSlug) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return {
      slug: crawlerSlug,
      avgScore: 0,
      breakdown: { cleanliness: 0, richness: 0, translation: 0, completeness: 0 },
      jobCount: 0,
      lastUpdated: new Date().toISOString(),
      worstJobs: [],
    };
  }

  const scored = jobs.map(job => {
    const score = computeJobQualityScore(job);
    return { job, score };
  });

  const sum = { cleanliness: 0, richness: 0, translation: 0, completeness: 0, total: 0 };
  for (const { score } of scored) {
    sum.total += score.total;
    sum.cleanliness += score.breakdown.cleanliness;
    sum.richness += score.breakdown.richness;
    sum.translation += score.breakdown.translation;
    sum.completeness += score.breakdown.completeness;
  }

  const n = scored.length;
  const avg = (v) => Math.round((v / n) * 10) / 10;

  // Top 5 worst jobs
  scored.sort((a, b) => a.score.total - b.score.total);
  const worstJobs = scored.slice(0, 5).map(({ job, score }) => ({
    slug: job.slug || job.id || 'unknown',
    title: String(job.title || '').slice(0, 80),
    score: score.total,
    breakdown: score.breakdown,
  }));

  return {
    slug: crawlerSlug,
    avgScore: avg(sum.total),
    breakdown: {
      cleanliness: avg(sum.cleanliness),
      richness: avg(sum.richness),
      translation: avg(sum.translation),
      completeness: avg(sum.completeness),
    },
    jobCount: n,
    lastUpdated: new Date().toISOString(),
    worstJobs,
  };
}

// ─── Job/career page classification ──────────────────────────────────────────

const GENERIC_CAREER_TITLES = [
  'your career with us',
  'la vostra carriera con noi',
  'votre parcours professionnel avec nous',
  'sie haben, was es braucht',
  'bereit fur deine berufliche zukunft',
  'bereit für deine berufliche zukunft',
  'careers',
  'career',
  'jobs',
  'stellenangebote',
  'offene stellen',
  'open positions',
  'job opportunities',
  'about us',
  'benefits',
  'equal opportunity employer',
  'applicants with disabilities',
  'professional careers',
  'early careers',
];

/**
 * Returns true if the given title looks like a generic career/listing page
 * rather than a specific job posting.
 */
export function isLikelyGenericCareerTitle(title = '') {
  const lower = String(title || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!lower) return true;
  return GENERIC_CAREER_TITLES.some((t) => lower === t || lower.includes(t));
}

/**
 * Returns true if the URL appears to point to a single job detail page
 * rather than a listing/search/category page.
 */
export function isLikelyJobDetailUrl(rawUrl = '') {
  const url = String(rawUrl || '').toLowerCase();
  if (!url) return false;
  let parsedUrl = null;
  let host = '';
  try {
    parsedUrl = new URL(url);
    host = parsedUrl.hostname.toLowerCase();
  } catch {}
  // The Swiss Timing central board keeps the listing path
  // (`/company/job-offers`) for detail pages and identifies the vacancy with
  // `?company=<id>&job=<id>`. The path alone is still a listing; only the
  // numeric detail query makes it a job page. Company 81 is Swiss Timing LTD
  // in Corgémont; company 138 is the German subsidiary in Leipzig and must
  // not consume the slow detail-fetch budget of this Swiss-only crawler.
  const isSwissTimingDetail =
    (host === 'swisstiming.com' || host.endsWith('.swisstiming.com')) &&
    /^\/company\/job-offers\/?$/.test(parsedUrl?.pathname || '') &&
    parsedUrl?.searchParams.get('company') === '81' &&
    /^\d+$/.test(parsedUrl?.searchParams.get('job') || '');
  if (isSwissTimingDetail) return true;
  // Galenica's Solique SPA keeps the localized listing path and identifies a
  // single vacancy in its hash route. Accept only the exact host, supported
  // /<locale>/jobs path, and numeric job.id fragment; a generic hash or a
  // listing URL is not evidence of a vacancy detail.
  const isGalenicaDetail =
    host === 'jobs.galenica.com' &&
    /^\/(?:it|de|fr|en)\/jobs\/?$/.test(parsedUrl?.pathname || '') &&
    /^#job\.id=\d+(?:\.\d+)?$/i.test(parsedUrl?.hash || '');
  if (isGalenicaDetail) return true;
  // Kudelski/NAGRA keeps its HTML vacancy pages on the listing root and uses
  // the numeric `id` query parameter as the only detail identity. The root
  // without this exact route is the careers homepage/listing and must remain
  // rejected.
  const isKudelskiNagraDetail =
    host === 'careers.nagra.com' &&
    (parsedUrl?.pathname || '/') === '/' &&
    parsedUrl?.searchParams.get('page') === 'advertisement_display' &&
    /^\d+$/.test(parsedUrl?.searchParams.get('id') || '');
  if (isKudelskiNagraDetail) return true;
  // NCore Platform exposes individual vacancies on the shared app host. The
  // tenant-specific parsers still validate the full route and source content;
  // the generic classifier only needs to recognise the stable detail shape so
  // a verified seed is not discarded later by the merge URL gate.
  const isNcoreDetail =
    host === 'app.ncoreplat.com' &&
    /^\/jobposition\/[1-9]\d*(?:\/[^\/?#]+){1,2}\/?$/.test(parsedUrl?.pathname || '');
  if (isNcoreDetail) return true;
  if (/\/job\b/.test(url) && /[?&]id=\d/.test(url)) return true;
  if (/\/vacanc(?:y|ies)\/?(?:[?#]|$)/.test(url)) return false;
  if (/\/(jobs?|careers?|karriere|offene-stellen|open-positions?)\/?(?:[?#]|$)/.test(url)) return false;
  if (/[?&](q|query|search)=/.test(url) && /vacanc|jobs?|careers?/.test(url)) return false;
  if (/\/application-start\/vacancies\/[^/?#]+\.html(?:[?#]|$)/.test(url)) return false;
  if (/\/vacancies\/[^/?#]+\.html(?:[?#]|$)/.test(url)) return false;
  return (
    ((host.endsWith('recruitee.com') || host.endsWith('jobs.corner.ch')) && /\/o\/[^/?#]+(?:[?#]|$)/.test(url)) ||
    /\/job\//.test(url) ||
    /\/details\//.test(url) ||
    /\/jobs\/view\//.test(url) ||
    /\/jobs\/[^/?#]+/.test(url) ||
    /\/vacanc/.test(url) ||
    /\/offene-stellen\/[^/?#]+/.test(url) ||
    /\/stelle\/[^/?#]+/.test(url) ||
    /\/stellenangebote\/[^/?#]+_j_\d+(?:[/?#]|$)/.test(url) ||
    /\/posti-vacanti\/[^/?#]+/.test(url) ||
    /\/open-positions?\/[^/?#]+/.test(url) ||
    /\/offres?-emploi\/[^/?#]+/.test(url) ||
    /\/work\/\d+\/[^/?#]+/.test(url) ||
    /\/careers?\/job/.test(url) ||
    /[?&](jobid|jobid=|gh_jid|lever-source|wdjobid|job_id|yid)=/.test(url) ||
    /\/position\//.test(url)
  );
}

// ══════════════════════════════════════════════════════════════
// FRO-231: Slug utilities extracted from shared-jobs-crawler.mjs
// ══════════════════════════════════════════════════════════════

// ── HTML entity decoders ─────────────────────────────────────

// URL-bearing API fields need one pass over the original string. In
// particular, `&amp;amp;` must become `&amp;`, not `&`, and percent-encoded
// octets must remain untouched for the URL parser to interpret them later.
const HTML_ENTITY_ONCE_RE = /&(?:#(?:x[0-9a-f]+|[0-9]+)|[a-z][a-z0-9]+);/gi;

export function decodeHtmlEntitiesOnce(value = '') {
  return String(value || '').replace(
    HTML_ENTITY_ONCE_RE,
    (entity) => decodeHTML(entity, { scope: 'strict' }),
  );
}

export function decodeHtmlEntities(value = '') {
  return String(value || '')
    .replace(/&[a-z][a-z0-9]+;/gi, (entity) => decodeHTML(entity, { scope: 'strict' }))
    .replaceAll('\u00a0', ' ');
}

export function decodeNumericEntities(value = '') {
  return String(value || '').replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (entity, reference) => {
    const code = /^x/i.test(reference) ? parseInt(reference.slice(1), 16) : Number(reference);
    // Numeric references are Unicode scalar values, not UTF-16 code units.
    if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      return '\ufffd';
    }
    // html-entities supplies the HTML5 C1 mappings (e.g. &#128; → €).
    // Its current release rejects the maximum valid scalar, handled here.
    return code === 0x10ffff ? String.fromCodePoint(code) : decodeHTML(entity, { scope: 'strict' });
  });
}

// Literal JavaScript escape sequences ("für") leak into job TITLES when
// a parser captures text from inside an embedded JSON/script block instead of
// the rendered DOM (Refline JSON-LD incident 2026-07, see
// scripts/lib/refline-common.mjs → extractReflineDetailTitle). Decoding at
// this chokepoint closes the class for every dedicated crawler by
// construction. Scope guards against false positives on legitimate titles:
// only non-ASCII code points (>= 0x80) are decoded — JSON.stringify never
// escapes ASCII, so a real leak is always a diacritic/typographic char, while
// a hypothetical product/document code like "A" stays untouched. NOT
// applied to descriptions: job text may legitimately quote escape syntax
// (e.g. developer postings).
export function decodeUnicodeEscapeLeaks(value = '') {
  return String(value || '').replace(/\\u([0-9a-fA-F]{4})/g, (match, hex) => {
    const code = parseInt(hex, 16);
    return code >= 0x80 ? String.fromCharCode(code) : match;
  });
}

// ── String normalization ─────────────────────────────────────

export function normalizeSpace(s) {
  return String(s || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalize text for length-based comparisons (85% source guard, 70% thin check).
 * Strips HTML entities and collapses whitespace so that "&nbsp;" padding in the base
 * doesn't inflate its length relative to the clean locale copy.
 */
export function normalizeForLengthComparison(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#8211;/g, '-')
    .replace(/&#8212;/g, '-')
    .replace(/&[rln]dquo;/g, '"')
    .replace(/&[rl]squo;/g, "'")
    .replace(/&[nm]dash;/g, '-')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── URL utilities ────────────────────────────────────────────

export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function normalizeHost(host) {
  return String(host || '').toLowerCase().trim().replace(/^www\d?\./, '');
}

export function registrableDomain(host) {
  const h = normalizeHost(host);
  if (!h) return '';
  const parts = h.split('.').filter(Boolean);
  if (parts.length <= 2) return h;
  const secondLevelSet = new Set(['co', 'com', 'org', 'gov', 'ac', 'edu', 'net']);
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  if (tld.length === 2 && secondLevelSet.has(sld) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

const NOISY_JOB_URL_PARAMS = Object.freeze([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'gclid', 'fbclid', 'mc_cid', 'mc_eid', '_ga', '_gl', 'trk', 'tracking',
  'source', 'medium', 'campaign',
]);

export function canonicalizeJobUrl(rawUrl = '') {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return '';
  }
  for (const key of NOISY_JOB_URL_PARAMS) u.searchParams.delete(key);
  u.hash = '';
  const pathClean = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${pathClean}${u.search ? `?${u.searchParams.toString()}` : ''}`.toLowerCase();
}

function extractUuidLikeId(raw = '') {
  const text = String(raw || '');
  const uuidMatch = text.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i);
  return uuidMatch?.[0] ? uuidMatch[0].toLowerCase() : '';
}

/**
 * The start text of the text directive of a URL fragment (`…:~:text=<start>`,
 * with optional `prefix-,` / `,end` / `,-suffix` parts), decoded, lowercased
 * and whitespace-collapsed; '' when the fragment carries none.
 *
 * @param {string} fragment URL fragment without the leading `#`
 * @returns {string}
 */
function textFragmentIdentity(fragment = '') {
  const at = String(fragment || '').indexOf(':~:');
  if (at < 0) return '';
  const textParam = fragment.slice(at + 3).split('&').find((part) => part.startsWith('text='));
  if (!textParam) return '';
  const parts = textParam.slice('text='.length).split(',');
  const first = parts[0] || '';
  // A terminal hyphen is a prefix marker only when the directive actually
  // contains a second component; otherwise it belongs to the text start.
  const hasExplicitPrefix = parts.length > 1 && first.endsWith('-');
  const start = hasExplicitPrefix ? (parts[1] || '') : first;
  let text = '';
  try {
    text = decodeURIComponent(start);
  } catch {
    text = start;
  }
  return normalizeSpace(text).toLowerCase();
}

const OPAQUE_PATH_ID_RE = /\/(?:jobs\/view|job|jobs|positions|vacanc(?:y|ies))\/(\d+[a-z][a-z0-9]*|[0-9a-f]{32})(?=[/?#]|$)/i;

/**
 * @param {string} rawUrl
 * @param {{wholeOpaqueIds?: boolean}} [opts] `false` reproduces the identity of
 *   before opaque ids were read whole; only `legacyFingerprintJob` passes it.
 */
export function extractJobIdentityFromUrl(rawUrl = '', { wholeOpaqueIds = true } = {}) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return '';
  }
  const host = normalizeHost(u.hostname);
  const full = `${host}${u.pathname}${u.search}`.toLowerCase();

  // Prefer explicit query-string identifiers BEFORE generic path heuristics —
  // the path regexes below catch URL shapes like `/job/<company>/<country>/<slug>`
  // (heineken-ch new careers site, 2026-05) where the 2nd segment ("switzerland")
  // is not the actual job identity. When a crawler appends an explicit
  // `jobid=<stable-id>` query param, treat that as authoritative.
  const queryKeys = ['jobid', 'job_id', 'gh_jid', 'jid', 'wdjobid', 'vacancyid'];
  for (const key of queryKeys) {
    const val = normalizeSpace(u.searchParams.get(key));
    if (val) return `${registrableDomain(host)}|${val.toLowerCase()}`;
  }

  // Workday (`*.myworkdayjobs.com`/`*.myworkdaysite.com`): the requisition id — the leaf suffix after
  // the FIRST underscore — is the only rename-stable token; the title text before
  // it is freely re-slugged by the vendor, so the default `/job/<loc>/<leaf>` rule
  // (which captures the whole title-bearing leaf) mints a NEW fingerprint on every
  // title rename and the registry never re-pins the canonical slug across it.
  // Mirrors mergeUrlKey Rule W (job-url-key.mjs) so this PERSISTED identity and the
  // crawl-time merge key derive the SAME req. Key on the canonical tenant host
  // (not registrableDomain): every tenant shares the Workday registrable domain,
  // so a bare req would collide across distinct employers.
  if (WORKDAY_HOST_RE.test(host)) {
    const wdLeaf = u.pathname.split('/').filter(Boolean).pop() || '';
    const req = workdayReqFromLeaf(wdLeaf);
    if (req) return `${workdayCanonicalHost(u)}|${req}`;
  }

  // sozjobs.ch detail urls carry the per-job Jxxx requisition before a
  // publisher-wide widget UUID. Mirrors mergeUrlKey Rule S so the persisted
  // slug-registry fingerprint and crawl-time merge key cannot disagree and
  // sibling postings cannot share one identity.
  if (SOZJOBS_HOST_RE.test(host)) {
    const jobId = sozjobsJobIdFromPath(u.pathname);
    if (jobId) return `sozjobs.ch|${jobId}`;
  }

  // Umantis (`recruitingapp-<tenantId>.umantis.com`): key on the FULL host, not
  // registrableDomain(host). registrableDomain collapses every tenant onto
  // `umantis.com`, so vacancy ids — PER-TENANT sequences — collided across
  // distinct employers (`id|umantis.com|1910` was simultaneously GKB's
  // "Immobilienbewerter" at tenant 2607 and KSA's "Pflegefachfrau Zusatzmodul
  // B/C" at tenant 122706). The shared slug-registry entry then cross-pinned
  // one company's slugs onto the other's job on every relocalize/crawl cycle
  // (50 active cross-tenant collisions censused 2026-07-10; the "poisoned
  // family" root). Mirrors both the Workday full-host rule above and
  // mergeUrlKey Rule U (job-url-key.mjs) — same shared regexes, same id.
  // Existing `id|umantis.com|<vid>` registry entries are migrated to the
  // per-tenant key by scripts/migrate-umantis-registry-fingerprints.mjs.
  if (UMANTIS_HOST_RE.test(host)) {
    const vac = u.pathname.toLowerCase().match(UMANTIS_VACANCY_PATH_RE);
    if (vac) return `${host}|${vac[1]}`;
  }

  // ETA SA (Swatch Group): the four-digit requisition id is stable while the
  // portal may add/remove an `index.php/` ancestor. Mirror mergeUrlKey Rule L
  // so the persisted producer fingerprint does not split those URL variants.
  const leafSeg = u.pathname.split('/').filter(Boolean).pop() || '';
  if (host === 'eta.ch') {
    const etaReq = trailingDigitRunFromLeaf(leafSeg);
    if (etaReq) return `${host}|${etaReq}`;
  }

  // A per-job UUID in the LEAF path segment is the globally-unique id — prefer it
  // BEFORE the numeric/path heuristics below. The `\/jobs\/(\d+)` etc. rules
  // would otherwise latch onto the LEADING DIGITS of a UUID slug
  // (`…/jobs/69b0fccf-bb38-…` → captures `69`), collapsing every prospective.ch
  // UUID job whose id starts with the same digit run onto ONE registry key
  // (`prospective.ch|69`). That cross-job collision force-pins the wrong
  // slugByLocale via registryPinnedLocaleSlug — e.g. a Gesundheitszentrum
  // Dielsdorf "Nachtwache" vacancy adopting an unrelated SRO-Langenthal dietician
  // slug (#2330 item 1).
  //
  // Scope the UUID extraction to the LEAF segment — NOT the whole URL — to match
  // mergeUrlKey Rule B (scripts/lib/job-url-key.mjs). A blind first-UUID scan of
  // the full URL would grab a SHARED ANCESTOR uuid for shapes like cseb's
  // `…/job-advertisement/<board-uuid>/<job-uuid>`, re-introducing the very
  // ancestor-collapse this fix removes (every cseb job → one `cseb.ch|<board-uuid>`
  // key). Vendors put the per-job reference in the rightmost segment; board/site
  // uuids live in ancestor segments.
  const leafUuid = extractUuidLikeId(leafSeg);
  if (leafUuid) return `${registrableDomain(host)}|${leafUuid}`;

  // Anchored to the END of the path (optional trailing slash, then query/hash/
  // string-end only) — this rule is meant for the flat 2-segment
  // `/offene-stellen/{slug}/{id}` shape (coop group Prospective.ch boards,
  // gemeinde-st-moritz `/offene-stellen/detail/{slug}`, …). Without the
  // anchor, `[^/?#]+` matches the FIRST segment after the wildcard even when
  // the real path goes deeper — e.g. Solina's TYPO3 portal
  // `/offene-stellen/{category}/details/{hash}` has a 3rd segment, so the
  // unanchored regex captured the literal constant "details" for every
  // listing/category, collapsing all 23 distinct Solina jobs onto one
  // fingerprint (`solina.ch|details`) and losing 22 of them at merge time
  // (issue #3257). Anchoring makes the match fail for 3+-segment paths so
  // they fall through to the `/details/{id}` rule in `inPath` below, which
  // captures the real per-job id instead.
  const coopPathMatch = full.match(/\/(?:offene-stellen|posti-vacanti)\/[^/?#]+\/([^/?#]+)\/?(?:[?#]|$)/i);
  if (coopPathMatch?.[1]) {
    const coopIdCandidate = normalizeSpace(coopPathMatch[1]);
    const coopUuid = extractUuidLikeId(coopIdCandidate) || extractUuidLikeId(full);
    if (coopUuid) return `${registrableDomain(host)}|${coopUuid}`;
    if (coopIdCandidate) return `${registrableDomain(host)}|${coopIdCandidate.toLowerCase()}`;
  }

  // Guard against the digit-prefix-of-a-UUID collapse for UUIDs the strict
  // RFC4122 leaf check above misses (e.g. a non-conforming version/variant
  // nibble). If the leaf is UUID-SHAPED (loose: 8-4-4-4-12 hex, any
  // version/variant), the numeric `\/jobs\/(\d+)` rules below would capture only
  // its leading digits (`…/jobs/69b0fccf-…` → `69`), re-collapsing distinct jobs
  // onto the digit-prefix key (#2330). Key on the whole UUID-shaped leaf instead.
  // This does NOT touch numeric-then-text ids (teamtailor `7887338-projektleiter`,
  // hilti `17627-fr`) — those are not UUID-shaped, so the numeric rules still
  // capture the real id.
  const LOOSE_UUID_LEAF_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (LOOSE_UUID_LEAF_RE.test(leafSeg)) {
    return `${registrableDomain(host)}|${leafSeg.toLowerCase()}`;
  }

  // An opaque id is read WHOLE. The numeric rules below have no right boundary,
  // so `/job/1af8bea8…` gave `1` and `/job/8XR39963` gave `8`: ads of different
  // employers on one job board shared a fingerprint, hence one slug-registry
  // entry, and the merge dropped all of them but one. A 32-hex hash starting
  // with a letter fell to the title segment after it, which is no more an id.
  // Only a whole segment counts: `7887338-projektleiter` and `17627-fr` keep
  // their number.
  const opaqueMatch = wholeOpaqueIds ? full.match(OPAQUE_PATH_ID_RE) : null;
  if (opaqueMatch) return `${registrableDomain(host)}|${opaqueMatch[1]}`;

  // NOTE: no unanchored `/(?:offene-stellen|posti-vacanti)/…` fallback here —
  // that shape is handled exclusively by the anchored `coopPathMatch` above.
  // An unanchored copy previously sat in this list too; it was fully dead
  // (coopPathMatch, checked earlier, always matched first for any input this
  // one could match) until the anchor was added above, at which point it
  // would have become a live backdoor reintroducing the exact 3+-segment
  // collision bug the anchor fixes (issue #3257) — removed rather than kept
  // as a trap for the next edit.
  const inPath = [
    /\/jobs\/view\/(\d+)/i,
    /\/job\/(\d+)/i,
    /\/details\/([^/?#]+)/i,
    /\/jobs\/(\d+)/i,
    /\/positions\/(\d+)/i,
    /\/vacanc(?:y|ies)\/(\d+)/i,
    /\/career\/jobs\/([^/?#]+)/i,
    /\/job\/[^/?#]*\/([^/?#]+)/i,
  ];
  for (const re of inPath) {
    const m = full.match(re);
    if (m?.[1]) return `${registrableDomain(host)}|${m[1]}`;
  }
  const hashRaw = normalizeSpace(u.hash.replace(/^#/, ''));
  if (hashRaw) {
    // A text fragment (`#:~:text=<title>`) is how a page that lists every ad
    // under its own heading, with no id and no page per ad, addresses one of
    // them (klinik-seeschau since #10334, oscam's concorsi without a PDF).
    // Every other rule below reads `text=…` as nothing, so all the ads of such
    // a page fell back to the hash-stripped canonicalizeJobUrl and shared ONE
    // fingerprint — one slug-registry entry for several postings. The text is
    // the posting's identity there. Tracking parameters do not identify the
    // document, so remove them before deciding whether the query is meaningful;
    // a real query still keeps its current key (la-fonte `?role=…#:~:text=…`,
    // grischapersonal and leukerbad `?jobid=…`).
    const queryWithoutTracking = new URL(u);
    for (const key of NOISY_JOB_URL_PARAMS) queryWithoutTracking.searchParams.delete(key);
    const textDirective = queryWithoutTracking.search ? '' : textFragmentIdentity(hashRaw);
    if (textDirective) {
      const pathKey = (u.pathname.replace(/\/+$/, '') || '/').toLowerCase();
      return `${registrableDomain(host)}|${pathKey}#text=${textDirective}`;
    }
    const keyedMatch = hashRaw.match(/(?:job[._-]?id|id)=(\w+)/i);
    if (keyedMatch?.[1]) return `${registrableDomain(host)}|${keyedMatch[1].toLowerCase()}`;
    if (hashRaw.length > 3 && /^[\w-]+$/.test(hashRaw)) {
      return `${registrableDomain(host)}|#${hashRaw.toLowerCase()}`;
    }
    // Johdi Suite ATS widget (eHnv, H-JU, Daler — johdisuite.ch tenants) uses
    // a hash-router shape `#offer/<numeric-id>/<slug>`. It has slashes, so the
    // flat-token rule above never matches, and the trailing-id rule below only
    // recognizes literal "job"/"jobs" segments — not "offer" — so every job
    // fell through to '' and collapsed onto one identity via the
    // hash-stripped canonicalizeJobUrl fallback (eHnv 15→1). Key on the
    // numeric id (stable across title/slug edits), same precedence tier as
    // the other vendor-specific id rules above.
    const johdiSuiteMatch = hashRaw.match(/^offer\/(\d+)\//i);
    if (johdiSuiteMatch?.[1]) return `${registrableDomain(host)}|offer-${johdiSuiteMatch[1]}`;
    // SPA hash-router URLs nest the real per-job path INSIDE the fragment
    // (Oracle Recruiting Cloud: `#fr/sites/CX_1/job/12345`) — the flat-token
    // rule above requires no slashes, so this shape fell through to '' and
    // every job on the same career site collapsed onto one identity via the
    // hash-stripped canonicalizeJobUrl fallback (état de vaud 28→1, #3468).
    // Mirror the `inPath` trailing-id heuristic above, applied to the hash.
    const hashJobMatch = hashRaw.match(/\/jobs?\/([^/?#]+)\/?$/i);
    if (hashJobMatch?.[1]) return `${registrableDomain(host)}|#${hashJobMatch[1].toLowerCase()}`;
  }
  return '';
}

// ── Slugify ──────────────────────────────────────────────────

export function slugify(input = '', maxLen = 140) {
  // Canonicalize gender-diversity trigraphs BEFORE slugification so runs with
  // different AI-translator outputs produce identical slugs. Without this step,
  // "(m/w/d)", "(w/m/d)", "(m/f/d)", "(h/f/d)", "(m/p/g)" etc. each produce a
  // different slug for the same job — the #1 source of slug instability
  // observed in the production slug-instability alert.
  const canonical = canonicalizeGenderTrigraph(input);
  const base = normalizeSpace(decodeNumericEntities(decodeHtmlEntities(canonical)))
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  // Collapse catastrophic N-gram repetition at the tail (company/location
  // re-appended by both the translator AND the slug-builder). This fixes slugs
  // like "...-domat-ems-ems-chemie-ag-domat-ems-ems-chemie-ag-domat-ems" and
  // preserves "...-ascona-...-sa-ascona" (non-adjacent duplication is kept).
  return dedupSlugSegmentRepeats(base);
}

// ── Slug quality checks ──────────────────────────────────────

/**
 * @param {string} value
 * @param {{ locale?: string, sourceText?: string }} [opts] when `locale` is
 *   given, a title that introduces an offensive term `sourceText` (the
 *   employer's title) lacks is low quality (K7).
 */
export function isLowQualityLocalizedTitle(value = '', opts = {}) {
  const t = normalizeSpace(value || '');
  if (!t) return true;
  if (opts && opts.locale && introducesOffensiveTerm(t, opts.locale, opts.sourceText || '')) return true;
  if (t.length < 3) return true;
  if (/^(h|he|her|here|here is|title|job title)\b/i.test(t)) return true;
  if (/^[\W_]+$/.test(t)) return true;
  // A model's answer about the request («Sorry, I can't help with that.», «I
  // need to see the actual job title…», «<think>…»): every title writer and
  // the "already translated?" filters below ask this predicate.
  if (isModelMetaAnswer(t)) return true;
  return false;
}

const SLUG_BOILERPLATE_PATTERNS = [
  /permette-di-combinare-efficacemente/,
  /garantendo-alla-popolaz/,
  /visione-d-insieme-garantendo/,
  /approccio-locale-e-visione/,
];

export function isLowQualityLocalizedSlug(value = '', opts = {}) {
  const s = normalizeSpace(value || '');
  if (!s) return true;
  if (opts && opts.locale && introducesOffensiveTerm(s, opts.locale, opts.sourceText || '')) return true;
  if (s.length < 12) return true;
  if (/^(h|he|her|here)(-|$)/i.test(s)) return true;
  if (!/^[a-z0-9-]+$/i.test(s)) return true;
  if (SLUG_BOILERPLATE_PATTERNS.some(re => re.test(s))) return true;
  return false;
}

// ── Job fingerprinting & deduplication ───────────────────────

export function fingerprintJob(job, { wholeOpaqueIds = true } = {}) {
  // The fingerprint is the stable requisition identity. ETA role separation
  // is added only by collision-aware merge contexts below; putting a mutable
  // role stem here would make ordinary title/slug rewrites lose registry and
  // locale continuity (issue 8624).
  const mergeKey = mergeJobIdentity(job);
  const eta = typeof mergeKey === 'string'
    ? mergeKey.match(/^req:(eta\.ch):(\d+)$/)
    : null;
  if (eta) {
    return `id|${eta[1]}|${eta[2]}`;
  }

  const identity = extractJobIdentityFromUrl(job.url || '', { wholeOpaqueIds });
  if (identity) return `id|${identity}`;

  // Keep the existing slug registry fingerprint across the KSML host migration.
  const canonicalUrl = canonicalizeJobUrl(
    mergeKey.startsWith('req:ksml:') ? identityUrlKey(job.url) : job.url || '',
  );
  if (canonicalUrl) return `url|${canonicalUrl}`;

  const domain = registrableDomain(hostOf(job.url || '')) || normalizeSpace(job.company).toLowerCase();
  const key = `${normalizeSpace(job.title).toLowerCase()}|${normalizeSpace(job.location).toLowerCase()}|${domain}`;
  return `tl|${key.replace(/\s+/g, ' ')}`;
}

/**
 * The fingerprint as it was while opaque ids were cut at their first letter.
 *
 * Two readers need it: the ambiguity guard in `registerJobSlug`, and
 * `stableSlugHash`, a suffix of published URLs, which must not move. Not an
 * identity: do not merge or deduplicate on it.
 */
export function legacyFingerprintJob(job) {
  return fingerprintJob(job, { wholeOpaqueIds: false });
}

const EOC_UMANTIS_HOST = 'recruitingapp-2761.umantis.com';
const EOC_COMPANY_KEY = 'eoc-ente-ospedaliero-cantonale';

function normalizeContinuityPart(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Continuity key for EOC's Umantis records.
 *
 * Umantis has replaced live vacancy numbers while keeping the source slug,
 * title, and location unchanged (for example 2670 → 2696). The numeric URL
 * identity is still the canonical identity for every other purpose; this
 * key is an opt-in bridge used only when the shared merge sees exactly one
 * old and one fresh EOC record with the same source-facing shape.
 *
 * Empty/ambiguous keys deliberately return an empty string. A semantic bridge
 * must never merge two same-title openings merely because they share a weak
 * heuristic.
 */
export function eocContinuityKey(job = {}) {
  let host = '';
  try {
    host = normalizeHost(hostOf(job?.url || ''));
  } catch {
    host = '';
  }
  const companyKey = normalizeCompanyKey(job?.companyKey || '');
  if (host !== EOC_UMANTIS_HOST || companyKey !== EOC_COMPANY_KEY) return '';

  const sourceLang = normalizeContinuityPart(job?.sourceLang || 'it') || 'it';
  const sourceSlug = job?.slugByLocale?.[sourceLang]
    || job?.slugByLocale?.it
    || job?.slug
    || '';
  const slug = normalizeContinuityPart(sourceSlug);
  const title = normalizeContinuityPart(job?.title || '');
  const location = normalizeContinuityPart(job?.location || '');
  if (slug.length < 12 || !title || !location) return '';

  return `eoc:${slug}|${title}|${location}`;
}

function arca24PostingKey(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!/\/job\/view-job\.php$/i.test(url.pathname)) return '';
    const id = /^\d+(?=-|$)/.exec(url.searchParams.get('id') || '')?.[0];
    return id ? `id|${normalizeHost(url.hostname)}|arca24:${id}` : '';
  } catch {
    return '';
  }
}

export function dedupHeuristicKey(job) {
  const mcdoIdentity = mcdoExactPostingIdentity(job);
  if (mcdoIdentity === null) return `mcdo-conflict|${job.url}|${job.sourceIdentity}`;
  if (mcdoIdentity) return mcdoIdentity;
  // The publisher lists separate vacancy numbers for openings that can share
  // a title, place and date. Key only this dedup pass on the source number:
  // the existing URL fingerprints still own their registered slugs.
  const chrampfcheibePosting = /^https?:\/\/(?:www\.)?chrampfcheibe\.ch\/stellenbeschreibung\/(\d+)\/?(?:[?#].*)?$/i
    .exec(String(job?.url || '').trim());
  if (chrampfcheibePosting) return 'id|chrampfcheibe.ch|posting:' + chrampfcheibePosting[1];

  const identity = extractJobIdentityFromUrl(job?.url || '');
  if (identity) {
    // Keep same-requisition roles distinct in the heuristic pass. The stable
    // fingerprint itself remains URL/requisition-only for continuity; this
    // pass is explicitly collision-oriented and may use the full role
    // discriminator.
    const fp = fingerprintJob(job);
    if (fp && fp.startsWith('id|eta.ch|')) {
      const role = etaRoleDiscriminatorFromJob(job);
      return role ? `${fp}#role:${role}` : fp;
    }
    if (fp && fp.startsWith('id|')) return fp;
    return `id|${identity}`;
  }

  // Arca24 names the posting in `?id=<number>-<slug>`. Two openings with the
  // same title and text are two postings (PKB ids 32 and 33): merging them
  // failed the crawler's source coverage. For this pass only, so the stored
  // fingerprint and its slug stay as they are.
  const arca24Id = arca24PostingKey(job?.url);
  if (arca24Id) return arca24Id;

  const domain = registrableDomain(hostOf(job?.url || '')) || normalizeSpace(job?.company).toLowerCase();
  const company = normalizeSpace(job?.company || '').toLowerCase().replace(/\s+/g, ' ');
  const title = normalizeSpace(job?.title || '').toLowerCase().replace(/\s+/g, ' ');
  const location = normalizeSpace(job?.location || '').toLowerCase().replace(/\s+/g, ' ');
  const canton = normalizeCantonCode(job?.canton || '');
  const contract = normalizeContract(job?.contract || '', job?.title || '', '').toLowerCase();
  const category = normalizeSpace(job?.category || '').toLowerCase();
  const salaryMin = Number.isFinite(Number(job?.salaryMin)) ? Math.round(Number(job.salaryMin)) : '';
  const salaryMax = Number.isFinite(Number(job?.salaryMax)) ? Math.round(Number(job.salaryMax)) : '';

  return `h|${domain}|${company}|${title}|${location}|${canton}|${contract}|${category}|${salaryMin}-${salaryMax}`;
}

// ── Slug registry (persistent slug-to-fingerprint mapping) ───

const SLUG_REGISTRY_PATH = path.resolve(
  import.meta.dirname || path.dirname(new URL(import.meta.url).pathname),
  '..', '..', 'data', 'slug-registry.json',
);

// Resolved at call time so tests can point load/save at a controlled fixture via
// SLUG_REGISTRY_PATH_OVERRIDE. Unset in all prod/CI paths → identical behavior.
function resolveSlugRegistryPath() {
  const override = process.env.SLUG_REGISTRY_PATH_OVERRIDE;
  return override ? path.resolve(override) : SLUG_REGISTRY_PATH;
}

const CORRECTION_LOCALE_ORDER = ['it', 'en', 'de', 'fr'];
const isCorrectionTarget = (slug, slot) => Boolean(slot) && [slot.from].flat().includes(slug);

/**
 * Apply the explicit slug corrections (slug-registry-corrections.mjs) to a
 * loaded registry, in place. Idempotent: a value that is no longer `from` is not
 * touched. It changes pins only: the job records keep the outgoing slug through
 * captureLostSlugs on the next merge.
 *
 * @param {Record<string, any>} registry parsed data/slug-registry.json
 * @param {readonly import('./slug-registry-corrections.mjs').SlugRegistryCorrection[]} [corrections]
 * @returns {number} slots changed (canonicalSlug counts as one)
 */
export function applySlugRegistryCorrections(registry, corrections = SLUG_REGISTRY_CORRECTIONS) {
  let changed = 0;
  for (const { key, locales } of corrections) {
    const entry = registry?.[key];
    if (!entry || typeof entry !== 'object') continue;
    const canonicalLocale = CORRECTION_LOCALE_ORDER.find((l) => isCorrectionTarget(entry.canonicalSlug, locales[l]));
    if (canonicalLocale) {
      // The canonical slug is the Italian route: take the Italian replacement when there is one.
      entry.canonicalSlug = (locales.it || locales[canonicalLocale]).to;
      changed += 1;
    }
    for (const [locale, slot] of Object.entries(locales)) {
      if (!isCorrectionTarget(entry.slugByLocale?.[locale], slot)) continue;
      entry.slugByLocale[locale] = slot.to;
      changed += 1;
    }
  }
  return changed;
}

export function loadSlugRegistry() {
  try {
    const registryPath = resolveSlugRegistryPath();
    if (fs.existsSync(registryPath)) {
      const registry = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
      applySlugRegistryCorrections(registry);
      return registry;
    }
  } catch { /* ignore malformed file */ }
  return {};
}

export function saveSlugRegistry(registry) {
  // Crawler-group jobs run ~25 sibling crawlers concurrently against one
  // shared checkout, each independently loadSlugRegistry() → mutate →
  // saveSlugRegistry() with no coordination between them. A direct
  // writeFileSync to the final path is not atomic for a file this size, so a
  // concurrent readFileSync elsewhere could observe a truncated write mid-
  // flight, fail JSON.parse, and silently fall back to `{}` in
  // loadSlugRegistry's catch — causing that crawler to treat every job as
  // unregistered and mint a fresh (possibly different) slug for one that
  // already has an immutable canonical slug pinned. writeJsonAtomic commits
  // via temp+rename (atomic on the same filesystem), so any concurrent
  // reader always sees either the pre- or post-write snapshot in full.
  writeJson(resolveSlugRegistryPath(), registry);
}

function addSlugEvidence(values, value) {
  const normalized = normalizeSpace(String(value || '')).toLowerCase();
  if (normalized) values.add(normalized);
}

function jobSlugEvidence(job = {}) {
  const values = new Set();
  addSlugEvidence(values, job.slug);
  for (const value of Object.values(job.slugByLocale || {})) addSlugEvidence(values, value);
  for (const value of Array.isArray(job.previousSlugs) ? job.previousSlugs : []) {
    addSlugEvidence(values, value);
  }
  for (const bucket of Object.values(job.previousSlugsByLocale || {})) {
    for (const value of Array.isArray(bucket) ? bucket : []) addSlugEvidence(values, value);
  }
  return values;
}

function registrySlugEvidence(entry = {}) {
  const values = new Set();
  addSlugEvidence(values, entry.canonicalSlug);
  for (const value of Object.values(entry.slugByLocale || {})) addSlugEvidence(values, value);
  for (const value of Array.isArray(entry.previousSlugs) ? entry.previousSlugs : []) {
    addSlugEvidence(values, value);
  }
  for (const bucket of Object.values(entry.previousSlugsByLocale || {})) {
    for (const value of Array.isArray(bucket) ? bucket : []) addSlugEvidence(values, value);
  }
  return values;
}

/**
 * Return the historical registry keys produced when Sozjobs was keyed by its
 * publisher-wide widget token. The current J requisition key is deliberately
 * not included: this helper is only a compatibility path for old snapshots.
 */
function legacySozjobsRegistryKeys(job = {}) {
  let parsed;
  try {
    parsed = new URL(job?.url || '');
  } catch {
    return [];
  }
  if (!SOZJOBS_HOST_RE.test(parsed.hostname)) return [];
  const widgetId = sozjobsWidgetIdFromPath(parsed.pathname);
  if (!widgetId) return [];
  const identity = `sozjobs.ch|${widgetId}`;
  // Both forms have existed in registry snapshots: the normal fingerprint
  // prefix and the raw identity used by an early migration script.
  return [`id|${identity}`, identity];
}

/**
 * Re-key one unambiguous legacy Sozjobs registry entry to the current
 * per-vacancy fingerprint. A shared widget entry cannot be assigned by URL
 * alone because it represents multiple J requisitions, so the incoming job's
 * current or historical slug must witness the mapping. Once that witness is
 * unique, remove the old alias so the next sibling cannot inherit it.
 */
function findLegacySozjobsRegistryEntry(job, registry) {
  const legacyKeys = legacySozjobsRegistryKeys(job);
  if (legacyKeys.length === 0) return null;

  const entries = [];
  const seenValues = new Set();
  for (const key of legacyKeys) {
    const entry = registry[key];
    if (!entry || typeof entry !== 'object') continue;
    const valueKey = JSON.stringify(entry);
    if (seenValues.has(valueKey)) continue;
    seenValues.add(valueKey);
    entries.push({ key, entry });
  }
  if (entries.length === 0) return null;

  const jobSlugs = jobSlugEvidence(job);
  const matches = entries.filter(({ entry }) => {
    const entrySlugs = registrySlugEvidence(entry);
    return [...jobSlugs].some((slug) => entrySlugs.has(slug));
  });
  // No slug witness or more than one candidate means the old shared key is
  // ambiguous. Leaving it untouched is safer than pinning one sibling's URL
  // onto another posting.
  if (matches.length !== 1) return null;

  return { entry: matches[0].entry, legacyKeys };
}

function migrateLegacySozjobsRegistryEntry(job, fp, registry) {
  const match = findLegacySozjobsRegistryEntry(job, registry);
  if (!match) return null;
  const { entry, legacyKeys } = match;
  const legacyPrevious = Array.isArray(entry.previousSlugs) ? entry.previousSlugs : [];
  if (legacyPrevious.length > 0) {
    job.previousSlugs = [...new Set([
      ...(Array.isArray(job.previousSlugs) ? job.previousSlugs : []),
      ...legacyPrevious,
    ])];
  }
  if (entry.previousSlugsByLocale && typeof entry.previousSlugsByLocale === 'object') {
    const mergedByLocale = { ...(job.previousSlugsByLocale || {}) };
    for (const [locale, values] of Object.entries(entry.previousSlugsByLocale)) {
      if (!Array.isArray(values) || values.length === 0) continue;
      mergedByLocale[locale] = [...new Set([
        ...(Array.isArray(mergedByLocale[locale]) ? mergedByLocale[locale] : []),
        ...values,
      ])];
    }
    if (Object.keys(mergedByLocale).length > 0) job.previousSlugsByLocale = mergedByLocale;
  }
  registry[fp] = entry;
  for (const key of legacyKeys) {
    if (registry[key] && JSON.stringify(registry[key]) === JSON.stringify(entry)) {
      delete registry[key];
    }
  }
  return entry;
}

/**
 * An older writer could already have copied a sibling's pin into the stored
 * job. A matching current slug therefore cannot prove posting identity.
 */
function overlapsTruncatedRegistryEntry(job, fp, registry) {
  const legacy = legacyFingerprintJob(job);
  const entry = legacy !== fp ? registry[legacy] : null;
  if (!entry || typeof entry !== 'object') return false;
  const legacySlugs = registrySlugEvidence(entry);
  const currentSlugs = new Set();
  addSlugEvidence(currentSlugs, job.slug);
  for (const value of Object.values(job.slugByLocale || {})) addSlugEvidence(currentSlugs, value);
  // The merge can append a numbered collision suffix before the next crawl.
  // Treat that spelling as the same ambiguous claim, even without locale slugs.
  return [...currentSlugs].some((slug) => {
    let candidate = slug;
    while (candidate) {
      if (legacySlugs.has(candidate)) return true;
      const suffix = /-([2-9]|[1-9][0-9]+)$/.exec(candidate);
      if (!suffix) return false;
      candidate = candidate.slice(0, suffix.index);
    }
    return false;
  });
}

export function getRegisteredSlug(job, registry) {
  const fp = fingerprintJob(job);
  if (!fp) return null;
  // A truncated key has no independent evidence linking it to a full posting.
  return registry[fp] || findLegacySozjobsRegistryEntry(job, registry)?.entry || null;
}

/** Writer boundary for the existing Sozjobs widget migration. */
export function getRegisteredSlugForWrite(job, registry) {
  const fp = fingerprintJob(job);
  if (!fp) return null;
  return registry[fp] || migrateLegacySozjobsRegistryEntry(job, fp, registry);
}

/**
 * Shared decision for "the immutable registry slug beats any slug re-derived
 * from a (possibly re-translated) title", used by both title→slug derivation
 * paths (hardenJobLocaleFields, regenerate-slugs-by-locale.mjs). The same
 * source-copy rule is also applied inline by mergeAndDeduplicate and the post-AI
 * backfill in shared-jobs-crawler.mjs; keep those in sync if this changes.
 *
 * Root cause of slug instability: a job's localized slug is derived from its
 * AI-translated title, and AI translation is non-deterministic (temperature +
 * backend fallback chain) — so the same German posting can yield a different
 * EN/IT/FR title across crawls, hence a different slug. `mergeAndDeduplicate`
 * and the post-AI backfill already re-pin from the immutable slug-registry, but
 * the title→slug derivation in `hardenJobLocaleFields` and
 * `regenerate-slugs-by-locale.mjs` did not consult the registry, so a fresh
 * translation could silently overwrite the registered slug and strand the old
 * URL (no redirect). This helper lets both derivation paths converge on the
 * same locked slug.
 *
 * Returns the registry-pinned slug for `locale`, or null when there is no real
 * translation to pin (no entry, or the per-locale entry is just a byte copy of
 * the source-locale slug — early entries registered before AI localization
 * finished; pinning those would revert a real translation to the source slug).
 *
 * Build the opts bag consumed by registryPinnedLocaleSlug's garbage-source-pin
 * guard (#4071) from a job object. Centralizes the field plumbing so every pin
 * call site (hardenJobLocaleFields ×2, the merge finalize pass, and the post-AI
 * backfill in shared-jobs-crawler.mjs) supplies the source title identically —
 * keeping the guard's blast radius consistent instead of drifting per-site.
 *
 * Carries the FULL `titleByLocale` map (not just the source title): the garbage
 * guard checks each pinned locale against ITS OWN title, because
 * hardenJobLocaleFields re-detects sourceLang and can misclassify a garbled
 * locale as non-source (the KSA German nursing titles detect as `it`), so a
 * source-only guard would never see the corrupt `de` slot.
 *
 * @param {object} job        the job being pinned
 * @param {string|null} [srcLang] retained for call-site compatibility (unused;
 *   the guard resolves the per-locale title from titleByLocale)
 * @returns {{titleByLocale: object, company: string, location: string, disambiguator: string, sourceLang: string}}
 */
export function sourceSlugPinContext(job, srcLang) { // eslint-disable-line no-unused-vars
  return {
    titleByLocale: (job && job.titleByLocale && typeof job.titleByLocale === 'object') ? job.titleByLocale : {},
    company: String(job?.company || '').trim(),
    location: String(job?.addressLocality || job?.location || '').trim(),
    disambiguator: String(job?.slugDisambiguator || '').trim(),
    // Only an explicitly stored source language is authoritative for the
    // repair policy. The caller's detected language can be wrong on short or
    // corrupted titles and must not turn a valid translation into a repair.
    sourceLang: String(job?.sourceLang || '').trim().toLowerCase(),
    // The employer's title: lets the truncation guard below see a pin that
    // dropped the trade (`m1-m2-pemsa-lugano` for "Macchinista M1, M2,M3").
    sourceTitle: String(job?.title || '').trim(),
    italianCollisionSlug: italianCollisionSlug(job),
  };
}

/**
 * The Italian slug of `job` when it carries the suffix the assembler minted
 * because another posting holds the plain route (`disambiguateActiveSlug`).
 *
 * Several postings can be registered with one plain slug (seen on Convit and
 * Pemsa). The assembler gives all but one a suffix and lets each keep it for as
 * long as it exists; a pin back to the plain slug puts the collision back, and
 * the two moved the same posting at every run.
 *
 * Italian only: a shared en/de/fr slug belongs to locale-slug-route-claims.mjs,
 * which settles it after the harden and relies on the pin for the plain slug.
 */
function italianCollisionSlug(job) {
  const slug = normalizeSpace(String(job?.slugByLocale?.it || ''));
  return MINTED_SUFFIX_TAIL.test(slug) ? slug : undefined;
}

// `ä` is `a` in our slugs and `ae` in some employers' own spelling: fold both.
const foldedWordTokens = (value) => [...slugTokenSet(slugify(String(value || '')))]
  .filter((token) => !/^\d+$/.test(token))
  .map((token) => token.replace(/([aou])e/g, '$1'));

/**
 * True when a registry entry was written for a DIFFERENT vacancy.
 *
 * The registry is keyed by source URL, and some employers publish a new posting
 * at the URL of a closed one (burkhalter `…/montage-elektriker-in-efz-1335-9`:
 * an electrician in St. Moritz in June, a photovoltaics team leader in Gwatt in
 * September). The entry then pins the new posting to the old one's slugs, which
 * another active job can own too, and the assembler and the pin move them back
 * and forth.
 *
 * Positive evidence only: the source-locale slug shares no word with any title
 * of the job, with its company or with its location, and does not carry its
 * disambiguator. A retitled, relocated or relabelled posting keeps at least one
 * of them and keeps its pin. There is no verdict without company AND location,
 * nor without a source-locale slug: `canonicalSlug` is Italian, and an Italian
 * slug that shares no word with a German title proves nothing.
 *
 * @param {object|null} registered registry entry from getRegisteredSlug()
 * @param {string|null} sourceLang job source language
 * @param {object} opts sourceSlugPinContext-style context
 * @returns {boolean}
 */
export function registryEntryIsForAnotherVacancy(registered, sourceLang, opts = {}) {
  const sourceTitle = String(opts?.sourceTitle || '').trim();
  const company = String(opts?.company || '').trim();
  const location = String(opts?.location || '').trim();
  if (!sourceLang || !sourceTitle || !company || !location) return false;
  const registeredSlug = normalizeSpace(String(registered?.slugByLocale?.[sourceLang] || ''));
  const disambiguator = slugify(String(opts?.disambiguator || ''));
  if (disambiguator && registeredSlug.includes(disambiguator)) return false;
  const slugTokens = new Set(foldedWordTokens(registeredSlug));
  const jobTokens = [sourceTitle, ...Object.values(opts?.titleByLocale || {}), company, location]
    .flatMap(foldedWordTokens);
  if (slugTokens.size === 0 || jobTokens.length === 0) return false;
  return !jobTokens.some((token) => slugTokens.has(token));
}

/**
 * @param {object|null} registered  registry entry from getRegisteredSlug()
 * @param {string} locale           target locale (it/en/de/fr)
 * @param {string|null} sourceLang  job source language, to detect source copies
 * @param {object} [opts]           optional title context for the garbage-pin
 *   guard (issue #4071). When `opts.titleByLocale` is supplied, a zero-overlap
 *   pin is refused only when `garbledPinRepairPolicy()` has positive evidence
 *   that it is corrupt. Omit to keep prior behavior.
 * @param {object} [opts.titleByLocale] job's per-locale title map
 * @param {string} [opts.company]       company label (noise-subtracted in match)
 * @param {string} [opts.location]      location label (noise-subtracted in match)
 * @param {string} [opts.disambiguator] slug disambiguator suffix, if any
 * @returns {string|null}
 */
export function registryPinnedLocaleSlug(registered, locale, sourceLang, opts = {}) {
  const pin = acceptedRegistryPin(registered, locale, sourceLang, opts);
  const suffixed = locale === 'it' ? opts?.italianCollisionSlug : undefined;
  // The plain registered route is another posting's: the suffixed one is ours.
  // The pin stands when it carries a suffix itself, or when the suffixed slug
  // is an offensive translation (K7).
  if (!pin || !suffixed || MINTED_SUFFIX_TAIL.test(pin)) return pin;
  if (locale !== sourceLang && introducesOffensiveTerm(suffixed, locale, String(opts.sourceTitle || ''))) return pin;
  return suffixed;
}

/** The registry's own slug for `locale` when every guard accepts it, else null. */
function acceptedRegistryPin(registered, locale, sourceLang, opts = {}) {
  if (!registered || !registered.slugByLocale || typeof registered.slugByLocale !== 'object') {
    return null;
  }
  const regLoc = normalizeSpace(String(registered.slugByLocale[locale] || ''));
  if (!regLoc) return null;
  const src = sourceLang || null;
  if (registryEntryIsForAnotherVacancy(registered, src, opts)) return null;
  // A pin frozen with `undefined` / `object-object` in place of a word is not a
  // published name to defend (lib/placeholder-artifact.mjs).
  if (slugHasPlaceholderArtifact(regLoc, { title: opts.sourceTitle, company: opts.company, location: opts.location })) return null;
  // offensive_repair exception (K7): the immutable registry must not re-pin a
  // slug whose translated title carries a term the employer's title lacks. The
  // source locale is never judged: it spells the employer's own words.
  if (locale !== src) {
    const employerTitle = String(opts?.sourceTitle || (src && opts?.titleByLocale?.[src]) || '').trim();
    if (introducesOffensiveTerm(regLoc, locale, employerTitle)) return null;
  }
  if (src && locale !== src) {
    const regSrc = normalizeSpace(String(registered.slugByLocale[src] || ''));
    // Source-copy guard: mirror mergeAndDeduplicate + post-AI backfill. A
    // non-source-locale entry identical to the source slug = no real
    // translation was registered → keep whatever the current crawl has.
    if (regSrc && regLoc === regSrc) return null;
  } else if (!src) {
    // previousSlugs writer regression (#3785/#3794/#3844/#3852/#3874): when the
    // job carries NO sourceLang, the guard above was silently DISABLED — a
    // registry entry frozen pre-translation (every locale a byte-copy of the
    // source slug, e.g. the KSA entries registered raw-across-all-locales on
    // 2026-07-09) would then re-pin the untranslated slug over a real
    // translation for EVERY locale, master included, wiping the whole
    // slugByLocale in one pass. With the source locale unknown, treat a
    // per-locale value that is identical to ANY OTHER locale's registry value
    // as a suspected source-copy and refuse to pin it. Fully-translated
    // entries keep distinct per-locale slugs, so their pins still apply; the
    // rare legitimately-identical cross-locale slug simply stays unpinned —
    // never reverting a live translation is the safe direction.
    for (const [otherLocale, otherValue] of Object.entries(registered.slugByLocale)) {
      if (otherLocale === locale) continue;
      if (normalizeSpace(String(otherValue || '')) === regLoc) return null;
    }
  }

  // Truncation guard: a non-source pin whose title part only DROPS words of
  // the employer's title (the trade) is not a translation — it is the slug of
  // a truncated machine translation ("M1, M2" for "Macchinista M1, M2,M3" →
  // `m1-m2-pemsa-lugano`). Pinning it would freeze the lost trade into the URL
  // forever; refusing it lets the title→slug writers re-derive from the
  // lossless title (scripts/lib/job-title-identity.mjs#losslessSlugTitle), the
  // old slug bridged via previousSlugs. A real translation always introduces
  // a word of its own and is never refused here.
  {
    const srcTitle = String(opts?.sourceTitle || (src && opts?.titleByLocale?.[src]) || '').trim();
    if (src && locale !== src && srcTitle) {
      const pinNoise = new Set(slugify(
        `${opts.company || ''} ${opts.location || ''} ${opts.disambiguator || ''}`,
      ).split('-').filter(Boolean));
      const pinTitlePart = regLoc.split('-').filter((t) => t && !pinNoise.has(t)).join(' ');
      if (slugDropsSourceWords(pinTitlePart, srcTitle)) return null;
    }
  }

  // Garbage-pin guard (issue #4071) — NARROW, per-locale. Zero overlap is only
  // a candidate: `garbledPinRepairPolicy()` must provide positive corruption
  // evidence before the immutable pin is refused. This distinction is needed
  // for valid translated pins whose vocabulary differs from both the current
  // title copy and the source-locale canonical slug. KSA's
  // "logi-hyardfachfrau-…" remains repairable because its malformed suffix
  // matches the role witness in the title/canonical pair.
  //
  // A merely title-mismatched pin is NOT refused: a valid-but-generic slug
  // (e.g. the boilerplate "…-informatico-eoc-bellinzona" whose mutable source
  // title drifted to another language) still carries the job's canonical token
  // ("informatico") and MUST stay pinned, or every crawler would churn indexed
  // URLs (harden-registry-pin-quality-repair guardrail). A zero-overlap
  // translation is likewise kept unless the repair policy proves corruption.
  //
  // Follow-up #4206 hardening (adversarial review of #4071/#4201):
  //  - item #1: a caller that DID opt into validation (passed titleByLocale)
  //    but has NEITHER witness at all for this locale — no title ever
  //    recorded here AND the registry entry carries no canonicalSlug — used to
  //    fall through silently and honor the pin exactly like a caller that
  //    never opted in, so a locale whose title slot is never populated could
  //    freeze a garbled pin forever, immune to the guard. Refuse instead:
  //    "cannot validate" must not mean "assume it's fine". A SINGLE witness
  //    present (either one) still requires BOTH to even attempt judgment —
  //    that "no second witness → no churn" behavior (tested, see
  //    registry-pinned-locale-slug.test.ts) is unchanged.
  //  - item #2: a genuinely short but legitimate title/canonical (1-2 short
  //    words, stripped by slugTokenSet's 3-char/stop-word floor) can tokenize
  //    to an EMPTY set even though real text was supplied — indistinguishable
  //    from "shares nothing" but NOT positive evidence of garbage. Only
  //    refuse when at least one witness produced actual tokens to compare
  //    against; otherwise default to ACCEPT, same "not judgeable → keep"
  //    principle as the pinTokens-empty branch below.
  // Callers that omit opts.titleByLocale entirely keep the prior unconditional
  // pin behavior (hasTitleContext false short-circuits everything below).
  const hasTitleContext = !!(opts && opts.titleByLocale && typeof opts.titleByLocale === 'object');
  const localeTitle = hasTitleContext ? String(opts.titleByLocale[locale] || '').trim() : '';
  const canonical = normalizeSpace(String(registered.canonicalSlug || ''));
  const noise = slugTokenSet(slugify(
    `${opts.company || ''} ${opts.location || ''} ${opts.disambiguator || ''}`,
  ));
  const pinTokens = [...slugTokenSet(regLoc)].filter((t) => !noise.has(t));
  // A pin with no title token of its own (pure company/location) is not
  // judgeable — keep it rather than risk churning a legitimate short slug.
  if (pinTokens.length > 0) {
    if (hasTitleContext && !localeTitle && !canonical) return null; // item #1
    if (localeTitle && canonical) {
      const titleTokens = new Set(
        [...slugTokenSet(slugify(localeTitle))].filter((t) => !noise.has(t)),
      );
      const canonicalTokens = new Set(
        [...slugTokenSet(canonical)].filter((t) => !noise.has(t)),
      );
      if (titleTokens.size > 0 || canonicalTokens.size > 0) { // item #2
        const sharesTitle = pinTokens.some((t) => titleTokens.has(t));
        const sharesCanonical = pinTokens.some((t) => canonicalTokens.has(t));
        if (!sharesTitle && !sharesCanonical) {
          // Zero overlap is only a candidate for the garbled-pin repair. A
          // real translation can legitimately use a completely different
          // vocabulary from both the current title copy and the source-locale
          // canonical slug; preserve that registry pin unless the scoped
          // policy has positive evidence of corruption.
          if (garbledPinRepairPolicy(registered, locale, opts)) return null;
          // Keep the prior fail-closed behavior when only one witness has
          // usable tokens: that shape is still ambiguous, not evidence of a
          // valid translation.
          return titleTokens.size > 0 && canonicalTokens.size > 0 ? regLoc : null;
        }
      }
    }
  }

  return regLoc;
}

/**
 * Build the per-locale witnesses used by the detector and repair policy.
 * Missing title context is represented by `null`, not by a generic fallback.
 *
 * @param {object} registered registry entry from getRegisteredSlug()
 * @param {string} locale target locale
 * @param {object} opts same shape as registryPinnedLocaleSlug's opts
 * @returns {object|null}
 */
function registryPinGarbleEvidence(registered, locale, opts = {}) {
  if (!registered || !registered.slugByLocale || typeof registered.slugByLocale !== 'object') return null;
  const regLoc = normalizeSpace(String(registered.slugByLocale[locale] || ''));
  if (!regLoc) return null;
  const hasTitleContext = !!(opts && opts.titleByLocale && typeof opts.titleByLocale === 'object');
  if (!hasTitleContext) return null;
  const localeTitle = String(opts.titleByLocale[locale] || '').trim();
  const canonical = normalizeSpace(String(registered.canonicalSlug || ''));
  const noise = slugTokenSet(slugify(
    `${opts.company || ''} ${opts.location || ''} ${opts.disambiguator || ''}`,
  ));
  const pinTokens = [...slugTokenSet(regLoc)].filter((t) => !noise.has(t));
  const titleTokens = new Set(
    [...slugTokenSet(slugify(localeTitle))].filter((t) => !noise.has(t)),
  );
  const canonicalTokens = new Set(
    [...slugTokenSet(canonical)].filter((t) => !noise.has(t)),
  );
  return {
    regLoc,
    hasTitleContext,
    localeTitle,
    canonical,
    pinTokens,
    titleTokens,
    canonicalTokens,
    sharesTitle: pinTokens.some((t) => titleTokens.has(t)),
    sharesCanonical: pinTokens.some((t) => canonicalTokens.has(t)),
  };
}

function isRegistryPinGarbled(registered, locale, opts = {}) {
  const evidence = registryPinGarbleEvidence(registered, locale, opts);
  if (!evidence || evidence.pinTokens.length === 0) return false;
  if (!evidence.localeTitle && !evidence.canonical) return true; // item #1: no witness at all
  if (!(evidence.localeTitle && evidence.canonical)) return false; // single witness → not judgeable
  if (evidence.titleTokens.size === 0 && evidence.canonicalTokens.size === 0) return false; // item #2
  return !evidence.sharesTitle && !evidence.sharesCanonical;
}

const GARBLED_PIN_MIN_WITNESS_TOKEN_LENGTH = 6;
const GARBLED_PIN_MIN_SUFFIX_LENGTH = 6;
const GARBLED_PIN_MIN_EXTRA_LENGTH = 3;
const GARBLED_PIN_MIN_DISTINCT_SUFFIXES = 2;

function hasStrongSharedPinWitness(left, right) {
  for (const token of left) {
    if (token.length < GARBLED_PIN_MIN_WITNESS_TOKEN_LENGTH) continue;
    if (right.has(token)) return true;
  }
  return false;
}

function hasMalformedPinSuffix(pinTokens, witnessTokens) {
  const candidates = [];
  for (const pinToken of pinTokens) {
    for (const witnessToken of witnessTokens) {
      if (pinToken === witnessToken) continue;
      let suffixLength = 0;
      while (
        suffixLength < pinToken.length &&
        suffixLength < witnessToken.length &&
        pinToken[pinToken.length - suffixLength - 1] === witnessToken[witnessToken.length - suffixLength - 1]
      ) {
        suffixLength += 1;
      }
      if (
        suffixLength >= GARBLED_PIN_MIN_SUFFIX_LENGTH &&
        pinToken.length - suffixLength >= GARBLED_PIN_MIN_EXTRA_LENGTH &&
        witnessToken.length - suffixLength >= GARBLED_PIN_MIN_EXTRA_LENGTH
      ) {
        const pinPrefix = pinToken.slice(0, -suffixLength);
        const witnessPrefix = witnessToken.slice(0, -suffixLength);
        // A valid parallel compound can have the same two role endings on
        // different prefixes (`versicherungskauffrau/-kaufmann` versus
        // `industriekauffrau/-kaufmann`). The observed KSA garbage instead
        // has a shorter foreign prefix (`hyard` versus `pflege`). Treat that
        // asymmetry as part of the positive witness; an equal or longer pin
        // prefix is ambiguous and must keep the immutable registry pin.
        if (pinPrefix.length >= witnessPrefix.length) continue;
        candidates.push({
          pinPrefix,
          witnessPrefix,
          suffix: pinToken.slice(-suffixLength),
        });
      }
    }
  }

  // One common suffix is normal compounding (`industrie`/`versicherung` +
  // `kaufmann`). The KSA corruption is stronger evidence: the same foreign
  // prefix is attached to two distinct role endings (`hyardfachfrau` and
  // `hyardfachmann`) while the witness uses the corresponding real prefix.
  // Require that repeated shape before allowing the destructive repair.
  for (let i = 0; i < candidates.length; i += 1) {
    const first = candidates[i];
    const suffixes = new Set([first.suffix]);
    for (let j = i + 1; j < candidates.length; j += 1) {
      const next = candidates[j];
      if (next.pinPrefix !== first.pinPrefix || next.witnessPrefix !== first.witnessPrefix) continue;
      suffixes.add(next.suffix);
      if (suffixes.size >= GARBLED_PIN_MIN_DISTINCT_SUFFIXES) return true;
    }
  }
  return false;
}

/**
 * Authorize the destructive side of the garbled-pin heuristic.
 *
 * `isRegistryPinGarbled()` is intentionally only a detector: a valid
 * translation may share no exact title token with the source canonical slug.
 * A repair therefore needs an additional positive witness:
 *
 *  - the locale title and canonical slug agree on a meaningful role token;
 *  - the pin is the source-locale pin, or it contains a malformed suffix
 *    attached to that role (the observed KSA `hyardfachfrau` shape).
 *
 * Missing or ambiguous evidence returns false. The registry pin then remains
 * authoritative instead of manufacturing a bridge from a translation guess.
 *
 * @param {object|null} registered registry entry from getRegisteredSlug()
 * @param {string} locale target locale
 * @param {object} opts sourceSlugPinContext-style title context
 * @returns {boolean}
 */
export function garbledPinRepairPolicy(registered, locale, opts = {}) {
  const evidence = registryPinGarbleEvidence(registered, locale, opts);
  if (!evidence || !isRegistryPinGarbled(registered, locale, opts)) return false;
  if (!evidence.localeTitle || !evidence.canonical) return false;
  if (evidence.titleTokens.size === 0 || evidence.canonicalTokens.size === 0) return false;
  if (!hasStrongSharedPinWitness(evidence.titleTokens, evidence.canonicalTokens)) return false;

  const sourceLang = String(opts?.sourceLang || '').trim().toLowerCase();
  if (sourceLang && sourceLang === String(locale || '').trim().toLowerCase()) return true;

  const witnessTokens = new Set([...evidence.titleTokens, ...evidence.canonicalTokens]);
  return hasMalformedPinSuffix(evidence.pinTokens, witnessTokens);
}

/**
 * Prune `slugByLocale` slots that are unpinnable copies of the canonical
 * slug — shared core of the registry (clean-registry-source-copies.mjs) and
 * expired-slice (clean-expired-slice-source-copies.mjs) bonifica scripts.
 * Both scan a different on-disk shape (registry entry vs. job object) for
 * the SAME frozen-pre-translation pattern, so the removal decision lives
 * here once instead of being copy-pasted.
 *
 * A locale slot is removed only when BOTH hold:
 *   1. registryPinnedLocaleSlug refuses to pin it (suspected cross-locale
 *      copy under the given sourceLang, or unknown-source duplicate rule);
 *   2. its value equals `canonicalValue` — the frozen raw-source-slug
 *      pattern. A duplicate whose value differs from canonical is AMBIGUOUS
 *      (could be a legit source slot, or two real translations that
 *      coincide) and is left untouched, only counted.
 *
 * Mutates `entryLike.slugByLocale` in place (deletes removed slots) and
 * never touches `canonicalValue` itself or any other field.
 *
 * @param {object} entryLike object carrying `.slugByLocale` (registry entry or job)
 * @param {string} canonicalValue immutable/master slug to compare copies against
 * @param {string|null} sourceLang passed through to registryPinnedLocaleSlug
 * @returns {{removedLocales: string[], ambiguousSlots: number}}
 */
export function pruneSourceCopySlots(entryLike, canonicalValue, sourceLang) {
  const byLocale = entryLike?.slugByLocale;
  if (!byLocale || typeof byLocale !== 'object') return { removedLocales: [], ambiguousSlots: 0 };

  const canonical = normalizeSpace(String(canonicalValue || ''));
  const removedLocales = [];
  let ambiguousSlots = 0;

  for (const [locale, rawValue] of Object.entries(byLocale)) {
    const value = normalizeSpace(String(rawValue || ''));
    if (!value) continue;
    if (registryPinnedLocaleSlug(entryLike, locale, sourceLang) !== null) continue;
    if (canonical && value === canonical) {
      removedLocales.push(locale);
    } else {
      ambiguousSlots += 1;
    }
  }

  for (const locale of removedLocales) delete byLocale[locale];
  return { removedLocales, ambiguousSlots };
}

export function registerJobSlug(job, registry) {
  const fp = fingerprintJob(job);
  if (!fp || fp.startsWith('tl|')) return;
  repairSourcePostingSlugOwnership(job);
  const slug = String(job.slug || '').trim();
  if (!slug || slugHasPlaceholderArtifact(slug, job)) return;
  if (registry[fp]) return; // Never overwrite — immutable
  if (overlapsTruncatedRegistryEntry(job, fp, registry)) return;
  // Persist canton at registration time so downstream consumers (and the
  // cathedral-slug-registry-canton-backfill test gate) don't see new
  // entries without canton. Falls back to TI when neither job.canton nor
  // job.location resolves — matches the back-fill migration semantics.
  const canton = String(job.canton || '').toUpperCase().trim() || 'TI';
  // previousSlugs writer regression (#3785/#3794/#3844/#3852/#3874): do NOT
  // freeze non-source locale slots that are still byte-copies of the source
  // slug. A job registered before AI localization finished used to pin its
  // untranslated copies into the immutable entry (e.g. the KSA entries created
  // 2026-07-09 with the raw DE slug across all four locales); any later pin
  // pass whose source-copy guard was weaker (sourceLang missing/misdetected)
  // then reverted the real translations to those frozen copies. Copies are
  // simply left unregistered — backfillRegistryLocaleSlugs adds each locale
  // the first time a REAL translation exists, which was already its contract.
  const src = job.sourceLang || null;
  const rawByLocale = (job.slugByLocale && typeof job.slugByLocale === 'object') ? job.slugByLocale : {};
  const srcSlug = src ? normalizeSpace(String(rawByLocale[src] || '')) : '';
  const slugByLocale = {};
  for (const [locale, value] of Object.entries(rawByLocale)) {
    const cur = normalizeSpace(String(value || ''));
    if (!cur || slugHasPlaceholderArtifact(cur, job)) continue;
    if (src && locale !== src && srcSlug && cur === srcSlug) continue; // untranslated copy — let it settle first
    if (!src) {
      // Source locale unknown: a value identical to another locale's value is a
      // suspected copy (mirrors registryPinnedLocaleSlug's unknown-source rule).
      const dupe = Object.entries(rawByLocale).some(([ol, ov]) =>
        ol !== locale && normalizeSpace(String(ov || '')) === cur);
      if (dupe) continue;
    }
    slugByLocale[locale] = cur;
  }
  registry[fp] = {
    canonicalSlug: slug,
    slugByLocale,
    createdAt: new Date().toISOString().slice(0, 10),
    canton,
  };
}

/**
 * Backfill missing per-locale slugs into an EXISTING registry entry.
 *
 * `registerJobSlug` is immutable per-ENTRY (first write wins) and only captures
 * the locales a job carried when it was FIRST seen. A job first registered
 * before its AI localization finished therefore has only its source-locale slug
 * pinned (real-world: Swiss Life Workday `_R11696`, registered 2026-04-11 with
 * `slugByLocale.en` only). The later-translated locales are then NEVER added to
 * the registry, so they are re-derived from the (non-deterministic) AI title on
 * every crawl → per-locale slug churn → the old per-locale URL is stranded with
 * no redirect (it falls through to the noindex soft-landing).
 *
 * This makes the registry immutable per-LOCALE instead of per-entry: it ADDS a
 * locale the first time a REAL translation for it exists and never overwrites an
 * already-pinned locale (`canonicalSlug` and existing locales stay immutable).
 * The same source-copy guard as `registryPinnedLocaleSlug` is applied — a
 * non-source locale whose slug merely copies the source-locale slug is NOT a
 * real translation yet, so pinning it would lock a copy in permanently; it is
 * skipped and stays free to settle once a genuine translation arrives.
 *
 * Mutates `registered.slugByLocale` in place (a live reference into the loaded
 * registry; the caller persists it via `saveSlugRegistry`). Returns the number
 * of locales added.
 *
 * @param {object|null} registered  registry entry (from getRegisteredSlug)
 * @param {object} job              current job carrying real per-locale slugs
 * @param {string|null} srcLang     job source language
 * @returns {number}
 */
export function backfillRegistryLocaleSlugs(registered, job, srcLang) {
  if (!registered || !job || !job.slugByLocale || typeof job.slugByLocale !== 'object') return 0;
  if (!registered.slugByLocale || typeof registered.slugByLocale !== 'object') {
    registered.slugByLocale = {};
  }
  const src = srcLang || null;
  // The entry of the vacancy that used the URL before stays as it was: its
  // slugs are still the evidence for that vacancy's old routes.
  if (registryEntryIsForAnotherVacancy(registered, src, sourceSlugPinContext(job, src))) return 0;
  const srcSlug = src ? normalizeSpace(String(job.slugByLocale[src] || '')) : '';
  let added = 0;
  for (const locale of LOCALES) {
    // Keep the immutable source-locale slot and any locale already pinned with a
    // REAL translation. A slot that merely COPIES the source slug is NOT a real
    // pin (registryPinnedLocaleSlug returns null for it) and was therefore never
    // served as canonical — so it must NOT mask the source-copy sub-class:
    // overwrite it once a genuine translation exists (nothing is lost). Early
    // entries (KSBL-style) whose later locales were byte-copies of the source
    // would otherwise stay un-pinned forever.
    if (registered.slugByLocale[locale]) {
      if (locale === src) continue;
      if (registryPinnedLocaleSlug(registered, locale, src)) continue;
    }
    const cur = normalizeSpace(String(job.slugByLocale[locale] || ''));
    if (!cur) continue;
    // Don't write a non-source locale that merely copies the source slug — still
    // no real translation yet (mirrors registryPinnedLocaleSlug's source-copy guard).
    if (src && locale !== src && srcSlug && cur === srcSlug) continue;
    registered.slugByLocale[locale] = cur;
    added += 1;
  }
  return added;
}

// ── Slug generation ──────────────────────────────────────────

export function ensureJobSlug(job) {
  const titleSlug = slugify(job.title);
  const fullSlug = slugify(`${job.title}-${job.company}-${job.location}`);
  const base = (fullSlug && fullSlug.length <= 140) ? fullSlug : (titleSlug || job.id || 'job');
  return base;
}

export function stableSlugHash(job) {
  // Legacy on purpose: the hash is part of published slugs.
  const fp = legacyFingerprintJob(job);
  if (!fp || fp.startsWith('tl|')) return null;
  let hash = 0;
  for (const c of fp) hash = ((hash << 5) - hash + c.charCodeAt(0)) | 0;
  return Math.abs(hash).toString(36).padStart(6, '0').slice(-6);
}

/**
 * Append a disambiguator suffix to a slug, respecting max length.
 *
 * Crawlers with duplicate title+company+location jobs (e.g. TSMG, AXA, EOC)
 * store a stable disambiguator on `job.slugDisambiguator`. ALL slug-building
 * code paths (hardenJobLocaleFields, regenerate-slugs-by-locale) re-append it
 * so the suffix survives across pipeline stages.
 *
 * @param {string} slug — Base slug (without disambiguator)
 * @param {string} disambiguator — Suffix string (e.g. from stableSlugHash or UUID prefix)
 * @param {number} [maxLen=MAX_SLUG_LENGTH] — Max total slug length shared with the canonical builder
 * @returns {string} Slug with disambiguator appended, or base slug if no disambiguator
 */
export function appendSlugDisambiguator(slug, disambiguator, maxLen = MAX_SLUG_LENGTH) {
  const base = String(slug || '').trim();
  const d = String(disambiguator || '').trim();
  if (!d) return base;
  if (!base) return d;
  const maxBase = Math.max(0, maxLen - d.length - 1);
  const trimmed = truncateSlugAtWordBoundary(base, maxBase).replace(/-+$/, '');
  return trimmed ? `${trimmed}-${d}` : d;
}

export function buildStableId(job) {
  // The CURRENT fingerprint: the id is a key downstream, and two ads the merge
  // now keeps apart must not get the same one. A stored id wins over this
  // (`raw.id`, `prev.id`), and no stored record hashed a truncated key (24-12).
  const s = fingerprintJob(job);
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = ((hash << 5) - hash) + s.charCodeAt(i);
    hash |= 0;
  }
  return `company-${Math.abs(hash).toString(36)}`;
}

// ─── FRO-232: Merge/dedup utilities ──────────────────────────────────────────

export const LOCALES = DEFAULT_JOB_LOCALES;

// Single source of truth for the previousSlugs cap convention (issue #3630:
// the magic number 20 was duplicated across ~7 call sites in this file with
// no shared constant, so the legacy flat-array cap silently drifted out of
// sync with the per-locale cap it's derived from). DEFAULT_PREV_SLUG_CAP
// bounds a SINGLE bucket (one locale's previousSlugsByLocale[locale], or a
// dedicated-crawler script's own flat array before locale-aware capture
// existed). LEGACY_PREV_SLUGS_CAP bounds the flat legacy `previousSlugs`
// field, which is always a UNION across multiple buckets (either
// LOCALES.length per-locale arrays via syncLegacyPreviousSlugs, or two
// merged job records' flat arrays during dedup) — using the single-bucket
// cap there collapsed the union to 20 the instant any one bucket changed,
// discarding everything beyond the newest 20 regardless of how much
// history the other buckets held.
export const DEFAULT_PREV_SLUG_CAP = 20;
export const LEGACY_PREV_SLUGS_CAP = DEFAULT_PREV_SLUG_CAP * LOCALES.length;

/**
 * Refusal raised by `promotePreviousSlugToLegacy` when preserving one more
 * unattributed legacy route would exceed `LEGACY_PREV_SLUGS_CAP`.
 *
 * It is an EXPECTED outcome, not a defect: a caller that can proceed without
 * the promotion (see `collapseDuplicateRouteEntries`) may absorb it. That
 * caller must recognise it by TYPE — or by `error.code` across a boundary
 * where `instanceof` cannot hold — never by matching the message. The message
 * is a log string: rewording it, or adding a second cap that throws its own
 * text, would silently turn every legitimate refusal into an abort, while a
 * genuine defect whose message happened to match would be swallowed.
 */
export const LEGACY_ROUTE_CAP_ERROR_CODE = 'LEGACY_PREV_SLUGS_CAP';

export class LegacyRouteCapError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LegacyRouteCapError';
    this.code = LEGACY_ROUTE_CAP_ERROR_CODE;
  }
}

/**
 * Single place where "is this the cap refusal?" is decided, so no consumer has
 * to re-derive it — and none can re-derive it from the message. `instanceof`
 * covers the normal case; `code` covers a realm boundary (worker, second copy
 * of this module) where the class identity would not hold.
 */
export function isLegacyRouteCapRefusal(error) {
  return error instanceof LegacyRouteCapError
    || error?.code === LEGACY_ROUTE_CAP_ERROR_CODE;
}

export { normalizeKey, normalizeCompanyKey };

export function dateOnly(input) {
  const d = new Date(input || Date.now());
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function getJobTargetScope(job = {}) {
  const scope = job?._targetScope;
  return scope && typeof scope === 'object' ? scope : null;
}

export function hasSeedMetaTargetScope(job = {}) {
  const scope = getJobTargetScope(job);
  if (!scope) return false;
  const canton = normalizeCantonCode(scope.canton || job?.canton || '');
  if (canton && isTargetCanton(canton)) return true;
  const location = normalizeSpace(scope.location || '');
  if (!location) return false;
  return isTargetSwissLocation(location);
}

export function isJobPortalRelevant(job = {}) {
  const signal = `${job?.title || ''} ${job?.location || ''} ${job?.description || ''}`;
  if (isTargetSwissLocation(signal)) return true;
  return hasSeedMetaTargetScope(job);
}

// Toponym lists are matched as WHOLE WORDS with Unicode boundaries, never as
// substrings: "berlin" sits inside Oberlindach (BE), where a Tertianum home
// was dropped as a Berlin posting (#9846), and "roma" inside Romanshorn. A
// hyphen or a space is a boundary, so "Berlin-Mitte" and "Wien 1010" still
// match. Compiled once per list, on first use.
const wholeWordMarkerReCache = new Map();
function hasWholeWordMarker(lower, cacheKey, markers) {
  let re = wholeWordMarkerReCache.get(cacheKey);
  if (!re) {
    const alternation = markers
      .map((marker) => marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
      .join('|');
    re = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, 'iu');
    wholeWordMarkerReCache.set(cacheKey, re);
  }
  return re.test(lower);
}

// These distinctive Italian localities are returned as bare location fields
// by the Pizzarotti InRecruiting feed. Keep them in the shared foreign-place
// vocabulary so a complete board can prove that its Swiss-filtered slice is
// empty without treating an unknown location as foreign.
const KNOWN_ITALIAN_LOCATION_MARKERS = [
  'parma',
  'ponte taro',
  'baragiano',
  'campomorone',
];

// Overseas territories can arrive as a regional label instead of the parent
// country. Keep their country-like names separate from city markers: the
// former is explicit foreign evidence, while the latter is only a known
// foreign locality. Both lists feed the shared classifiers below so a
// complete filtered board does not mistake a known overseas vacancy for an
// unknown location.
const KNOWN_FRENCH_GUIANA_TERRITORY_MARKERS = [
  'french guiana',
  'guyane française',
  'guyane francaise',
  'guyana francese',
];
const KNOWN_FRENCH_GUIANA_CITY_MARKERS = [
  'cayenne',
  'saint-laurent-du-maroni',
];

export function isExplicitlyOutsideTarget(text) {
  const lower = String(text || '').toLowerCase();
  const outsideMarkers = [
    'österreich', 'austria', 'graz', 'wien', 'vienna',
    'deutschland', 'germany', 'berlin', 'munich', 'münchen', 'hamburg', 'frankfurt',
    'köln', 'koeln', 'cologne',
    'france', 'paris', 'lyon', 'marseille', 'toulouse', 'strasbourg',
    'spain', 'madrid', 'barcelona', 'sevilla', 'valencia',
    'uk', 'united kingdom', 'london', 'manchester', 'birmingham', 'edinburgh',
    'portugal', 'lisbon', 'lisboa', 'porto',
    'netherlands', 'amsterdam', 'rotterdam', 'den haag',
    'belgium', 'brussels', 'bruxelles', 'antwerp',
    'sweden', 'stockholm', 'göteborg',
    'norway', 'oslo',
    'denmark', 'copenhagen', 'københavn',
    'finland', 'helsinki',
    'poland', 'warsaw', 'kraków', 'wroclaw',
    'czech republic', 'prague', 'praha',
    'hungary', 'budapest',
    'romania', 'bucharest', 'bucuresti',
    'greece', 'athens',
    'italia', 'italy',
    'milano', 'milan', 'roma', 'rome', 'firenze', 'florence', 'napoli', 'naples',
    'torino', 'turin', 'bologna', 'genova', 'palermo', 'catania', 'bari',
    'venezia', 'venice', 'verona', 'padova', 'trieste', 'brescia', 'modena',
    'forte dei marmi', 'toscana', 'lazio', 'lombardia', 'piemonte', 'campania',
    'puglia', 'sicilia', 'sardegna', 'calabria', 'emilia-romagna', 'umbria',
    ...KNOWN_ITALIAN_LOCATION_MARKERS,
    ...KNOWN_FRENCH_GUIANA_TERRITORY_MARKERS,
    ...KNOWN_FRENCH_GUIANA_CITY_MARKERS,
    'usa', 'united states', 'new york', 'los angeles', 'san francisco', 'chicago',
    'canada', 'toronto', 'montreal', 'vancouver',
    'brazil', 'brasile', 'são paulo', 'rio de janeiro',
    'mexico', 'messico',
    'malaysia', 'kuala lumpur',
    'singapore', 'singapour',
    'china', 'cina', 'beijing', 'shanghai', 'shenzhen', 'guangzhou', 'hong kong',
    'japan', 'giappone', 'tokyo',
    'south korea', 'seoul',
    'india', 'mumbai', 'bangalore', 'delhi', 'new delhi',
    'thailand', 'bangkok',
    'indonesia', 'jakarta',
    'vietnam', 'hanoi', 'ho chi minh',
    'philippines', 'manila',
    'taiwan', 'taipei',
    'united arab emirates', 'uae', 'dubai', 'abu dhabi',
    'saudi arabia', 'riyadh',
    'qatar', 'doha',
    'australia', 'sydney', 'melbourne',
    'south africa', 'johannesburg', 'cape town',
  ];
  const hitOutside = hasWholeWordMarker(lower, 'outside-target', outsideMarkers);
  if (!hitOutside) return false;
  // Safeguard: if text also mentions any target Swiss location, it's not outside.
  // Word-boundary aware (via isTargetSwissLocation) — NOT a substring scan, which
  // mis-fired on common words containing a tiny municipality name (e.g. "company"
  // → "Pany" (GR), wrongly cancelling a legitimate foreign rejection).
  // includeBorderProximity:false so a foreign border town (Como, Varese, Evian)
  // does NOT count as a Swiss location and cancel an explicit-foreign verdict.
  if (/(svizzera|switzerland|schweiz|suisse)/i.test(lower)) return false;
  if (isTargetSwissLocation(lower, { includeBorderProximity: false })) return false;
  return true;
}

/**
 * Check if a job's LOCATION field explicitly indicates a non-Swiss location.
 */
const EXPLICIT_FOREIGN_COUNTRY_MARKERS = [
  'malaysia', 'italy', 'italia', 'italien', 'italie', 'france', 'germany', 'deutschland',
  'austria', 'österreich', 'spain', 'españa', 'portugal',
  'united kingdom', 'uk', 'usa', 'united states', 'canada',
  'china', 'japan', 'india', 'singapore', 'thailand', 'indonesia',
  'vietnam', 'philippines', 'taiwan', 'south korea', 'hong kong',
  'united arab emirates', 'uae', 'saudi arabia', 'qatar',
  'australia', 'brazil', 'mexico', 'south africa',
  'netherlands', 'belgium', 'sweden', 'norway', 'denmark', 'finland',
  'poland', 'czech republic', 'hungary', 'romania', 'greece',
  'russia', 'ukraine', 'turkey', 'bermuda',
  // #9846: named in location fields of the 2026-09-25 slices and not
  // recognised, so "Santiago de Chile, Chile" reached the Swiss whitelist and
  // was kept on the strength of its Chilean postcode 2206.
  'chile', 'costa rica', 'kazakhstan', 'ireland',
  'argentina', 'colombia', 'peru', 'ecuador', 'uruguay', 'panama', 'guatemala',
  'puerto rico', 'dominican republic', 'israel', 'egypt', 'morocco', 'tunisia',
  'nigeria', 'kenya', 'pakistan', 'new zealand', 'bulgaria', 'croatia',
  'serbia', 'slovakia', 'slovenia', 'estonia', 'latvia', 'lithuania',
  ...KNOWN_FRENCH_GUIANA_TERRITORY_MARKERS,
  // The German state whose name starts with the Aargau town Baden: explicit
  // foreign geography whatever canton the record carries (#9846 review).
  'württemberg', 'wuerttemberg', 'wurttemberg', 'wurtemberg',
];
const EXPLICIT_FOREIGN_COUNTRY_RE = new RegExp(
  `(?:^|[^\\p{L}])(?:${EXPLICIT_FOREIGN_COUNTRY_MARKERS
    .map((marker) => marker.replace(/\s+/g, '\\s+'))
    .join('|')})(?=$|[^\\p{L}])`,
  'iu',
);
const FOREIGN_COUNTRY_CODES = [
  'AT', 'DE', 'IT', 'NL', 'ES', 'PT', 'GB', 'UK', 'US', 'CA', 'AU', 'CN', 'JP',
  'IN', 'SG', 'TH', 'ID', 'VN', 'PH', 'TW', 'AE', 'SA', 'QA', 'IL', 'TR', 'BR',
  'MX', 'ZA', 'SE', 'NO', 'DK', 'FI', 'PL', 'CZ', 'HU', 'RO', 'BG', 'GR', 'HR', 'SI',
  'SK', 'RS', 'UA', 'RU', 'FR', 'BE',
];
const SWISS_LOCATION_CODES = new Set(['CH', ...ALL_CANTON_CODES]);
// ISO-like tokens are accepted only in a labelled country field or after a
// non-empty location component. A final code is Swiss only when the locality
// before it resolves to the same canton; this keeps SG/FR canton suffixes
// valid without allowing a mismatched country signal such as "Zurich, FR".
const FOREIGN_COUNTRY_CODE_PATTERN = `(${FOREIGN_COUNTRY_CODES.join('|')})`;
const EXPLICIT_FOREIGN_COUNTRY_FIELD_CODE_RE = new RegExp(
  `\\b(?:addresscountry|country(?:[_\\s-]+(?:code|iso))?|countrycode|isocountry(?:[_\\s-]+code)?|land|pays|paese|codice[_\\s-]+paese)\\b\\s*[:=_-]\\s*["']?${FOREIGN_COUNTRY_CODE_PATTERN}["']?(?=\\s*(?:[,;)]|$))`,
  'iu',
);
const FINAL_FOREIGN_COUNTRY_CODE_RE = new RegExp(
  `([^;]+?)[,;]\\s*${FOREIGN_COUNTRY_CODE_PATTERN}(?=\\s*(?:\\)|$))`,
  'giu',
);

// A canton-shaped suffix is ambiguous with the ISO country code. Keep an
// unresolved Swiss street address such as `Industriestrasse 10, SG` in the
// ambiguous bucket, but do not let a known foreign city or a
// comma-separated foreign city/postcode such as `Hasselt, 3500, BE` pass
// merely because it contains digits.
const SWISS_STREET_ADDRESS_RE = /^\s*(?:ch[-\s]?\d{4}\s+)?[^,;]+\s+\d+[a-z]?\s*$/iu;

/**
 * Foreign codes that cannot also be read as a Swiss canton suffix.
 *
 * `FOREIGN_COUNTRY_CODES` overlaps the canton codes on BE, FR, GR and SG, and
 * the whole point of `FINAL_FOREIGN_COUNTRY_CODE_RE`'s end-of-field anchor
 * plus its Swiss-agreement rule is to keep `Industriestrasse 10, SG` and
 * `Zurich, FR` in their existing buckets. Those four therefore stay with the
 * final-position rule and are deliberately excluded here.
 */
const FOREIGN_ONLY_COUNTRY_CODES = new Set(
  FOREIGN_COUNTRY_CODES.filter((code) => !SWISS_LOCATION_CODES.has(code)),
);

// Lever's TSMG feed has exposed US locations as `City, ST` while omitting the
// structured country. These are state abbreviations, not ISO country codes;
// keep only the abbreviations that cannot also be Swiss canton codes so a
// genuine `Bern, BE` / `Appenzell, AR` location remains ambiguous and safe.
const US_STATE_CODES = new Set(`
  AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT
  NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY
`.trim().split(/\s+/));
const US_STATE_SUFFIX_RE = /(?:^|[,;])\s*([a-z]{2})\s*$/iu;

function hasExplicitUsStateSuffix(lower) {
  const match = String(lower || '').match(US_STATE_SUFFIX_RE);
  if (!match) return false;
  const code = String(match[1] || '').toUpperCase();
  if (!US_STATE_CODES.has(code) || SWISS_LOCATION_CODES.has(code)) return false;

  const locality = String(lower).slice(0, match.index).replace(/[,;]\s*$/, '').trim();
  if (!locality) return false;
  // A Swiss locality elsewhere in the field wins over an ambiguous suffix.
  // This mirrors the existing country-code guards and prevents a department
  // or free-text label from becoming a foreign verdict.
  if (isTargetSwissLocation(locality, { includeBorderProximity: false })) return false;
  return true;
}

// Region-prefixed ATS location fields put the country code in the MIDDLE,
// where an end-of-field anchor cannot see it. This is not hypothetical: the
// three tenants that reached production with a wrong published city all
// returned `false` from this helper before this branch existed —
// `Americas, US-PA, King of Prussia, CSL Behring` and
// `EMEA, GB, Berkshire, Maidenhead, CSL Behring` (12 of 25 csl-behring records)
// and `IN - Hyderabad` (one lonza record published as Visp/VS). The subdivision
// suffix in `US-PA` keeps the country in the first component.
const LOCATION_SEGMENT_SPLIT_RE = /\s*(?:[,;|/]|\s+-\s+|\s{2,})\s*/;

function segmentNamesForeignCountry(lower) {
  const segments = String(lower)
    .split(LOCATION_SEGMENT_SPLIT_RE)
    .map((segment) => segment.trim())
    .filter(Boolean);
  // A single-segment field carries no region/country prefix to read.
  if (segments.length < 2) return false;
  // A Swiss place named ANYWHERE in the same field makes a mid-field code
  // ambiguous, so this branch declines and lets the function's own Swiss checks
  // below decide. Two-letter codes double as department labels — `IT` is the
  // clearest — and `tests/dedicated-crawler-common.test.ts:1015` already pins
  // `IT, Support in Lugano` as NOT foreign. The check has to run on the whole
  // field, not per segment: the city sits inside `Support in Lugano`, which is
  // not itself a municipality name. Same word-boundary helpers, and the same
  // `includeBorderProximity: false`, the final-position rule further down uses,
  // so `Como, Italy` keeps its verdict.
  if (isTargetSwissLocation(lower, { includeBorderProximity: false })) return false;
  if (isKnownSwissMunicipality(lower)) return false;
  return segments.some(
    (segment) => FOREIGN_ONLY_COUNTRY_CODES.has(segment.split('-')[0].trim().toUpperCase()),
  );
}

function hasExplicitForeignCountryCode(lower) {
  if (hasExplicitUsStateSuffix(lower)) return true;
  // A labelled field is authoritative even when its two-letter value also
  // names a Swiss canton (for example, country: FR).
  if (EXPLICIT_FOREIGN_COUNTRY_FIELD_CODE_RE.test(lower)) return true;

  if (segmentNamesForeignCountry(lower)) return true;

  for (const match of lower.matchAll(FINAL_FOREIGN_COUNTRY_CODE_RE)) {
    const location = String(match[1] || '').trim();
    const code = String(match[2] || '').toUpperCase();
    if (code === 'CH') continue;
    // A final code is Swiss when it agrees with a Swiss municipality in the
    // same field. An unrecognized locality keeps a canton code ambiguous;
    // otherwise a known Swiss locality with a mismatched code remains an
    // explicit negative country signal (e.g. "Zurich, FR").
    if (inferAnyCanton(location) === code) continue;
    // Canton-shaped suffixes remain ambiguous for an unresolved
    // street-plus-house-number address such as "Industriestrasse 10, SG";
    // a city/postcode pair such as "Hasselt, 3500, BE" is an explicit country
    // context, as is a known foreign city such as "Athens, GR".
    if (SWISS_LOCATION_CODES.has(code) && !isTargetSwissLocation(location, { includeBorderProximity: false })) {
      if (isKnownSwissMunicipalityInCanton(location, code)) continue;
      if (isExplicitlyOutsideTarget(location)) return true;
      if (SWISS_STREET_ADDRESS_RE.test(location)) continue;
      return true;
    }
    return true;
  }
  return false;
}

export function isLocationExplicitlyForeign(locationField) {
  const lower = String(locationField || '').toLowerCase();
  const bareCode = lower.trim().toUpperCase();
  // BE/FR/GR (and the other canton codes) are also ISO country codes. In a
  // free-text location field a bare token is ambiguous; leave it for the
  // Swiss-canton resolver instead of proving that the row is foreign.
  if (ALL_CANTON_CODES.includes(bareCode)) return false;
  if (FOREIGN_COUNTRY_CODES.includes(bareCode)) return true;
  if (!lower || lower.length < 3) return false;
  // Some source cards combine a Swiss municipality with an explicit foreign
  // country (e.g. "Zurich, Germany"). The explicit negative country signal
  // must win over the generic Swiss-name safeguard below for every caller of
  // this shared helper.
  const hasExplicitForeignCountry =
    EXPLICIT_FOREIGN_COUNTRY_RE.test(lower)
    || hasExplicitForeignCountryCode(lower);
  if (hasExplicitForeignCountry) {
    return true;
  }
  if (/(\bch\b|swiss|svizzera|switzerland|schweiz|suisse)/i.test(lower)) return false;
  if (/\b(ticino|tessin|ti|graubunden|graubünden|grigioni|grisons|gr)\b/i.test(lower)) return false;
  // Word-boundary aware target-location check (NOT a substring scan, which let
  // "Pany" (GR) match inside "company" and wrongly clear a foreign location).
  // includeBorderProximity:false so an Italian/French border town in the field
  // (e.g. "Como, Italy") is not mistaken for a Swiss location.
  if (isTargetSwissLocation(lower, { includeBorderProximity: false })) return false;
  // Guard against Swiss cities that contain substrings of foreign names
  // (e.g. Münchenstein contains München, Lausanne contains "usa").
  // Uses the full BFS dataset (2,110 municipalities + aliases) instead of
  // a manual list, so every Swiss city is protected.
  if (isKnownSwissMunicipality(lower)) return false;
  const foreignCities = [
    // Italian cities
    'kuala lumpur', 'milano', 'milan', 'roma', 'rome', 'firenze', 'florence',
    'napoli', 'naples', 'torino', 'turin', 'bologna', 'genova', 'palermo',
    'venezia', 'venice', 'forte dei marmi', 'toscana', 'lombardia',
    ...KNOWN_ITALIAN_LOCATION_MARKERS,
    ...KNOWN_FRENCH_GUIANA_CITY_MARKERS,
    // Western Europe
    'paris', 'lyon', 'marseille', 'london', 'birmingham', 'sutton coldfield',
    // French/Italian forms of cities in this list, as translated descriptions
    // write them (#9846: "bureaux à Genève, Zurich, Barcelone, Londres").
    'londres', 'londra', 'parigi', 'barcelone', 'barcellona', 'lisbonne', 'lisbona',
    'varsovie', 'varsavia', 'francoforte', 'monaco di baviera', 'amburgo',
    'berlin', 'munich', 'münchen',
    'frankfurt', 'hamburg', 'köln', 'koeln', 'cologne', 'vienna', 'wien', 'madrid', 'barcelona',
    'amsterdam', 'brussels', 'bruxelles', 'stockholm', 'oslo', 'copenhagen',
    'lisbon', 'dublin', 'helsinki', 'athens',
    'luxembourg', 'jersey',
    'england', 'scotland', 'wales',
    // Eastern Europe
    'warsaw', 'prague', 'budapest', 'bucharest', 'sofia', 'belgrade',
    'tallinn', 'zagreb', 'nicosia', 'yerevan', 'tbilisi',
    // Asia & Middle East
    'tokyo', 'beijing', 'shanghai', 'singapore', 'bangkok', 'mumbai',
    'dubai', 'abu dhabi', 'riyadh', 'tel aviv', 'istanbul', 'istambul',
    'bangalore', 'delhi', 'islamabad', 'osaka', 'cairo', 'lagos',
    // Americas
    'new york', 'los angeles', 'san francisco', 'toronto', 'mexico city',
    'buenos aires', 'sao paulo', 'são paulo', 'rio de janeiro',
    'bogota', 'bogotá', 'medellin', 'medellín', 'montevideo',
    'dallas', 'west hartford', 'durham', 'warren', 'miami',
    // Oceania & Africa
    'sydney', 'melbourne', 'cape town', 'johannesburg',
    'windeck', // German municipality observed in TSMG rows with country=null
    // Liechtenstein & micro-states
    'ruggell', 'barberà del vallès', 'barbera del valles',
    'montecarlo', 'monte carlo', 'monte-carlo', 'monaco-ville',
  ];
  return hasWholeWordMarker(lower, 'foreign-cities', foreignCities);
}

/**
 * Check for an explicit foreign-country signal without treating a known
 * foreign city name as sufficient evidence on its own. Composite office
 * lists need this stricter distinction: a bare city can be an ambiguous
 * unclassified component, while a country label/code proves that component
 * is foreign.
 */
export function hasExplicitForeignCountrySignal(locationField) {
  const lower = String(locationField || '').toLowerCase();
  const bareCode = lower.trim().toUpperCase();
  if (FOREIGN_COUNTRY_CODES.includes(bareCode)) return true;
  return EXPLICIT_FOREIGN_COUNTRY_RE.test(lower) || hasExplicitForeignCountryCode(lower);
}

// A SuccessFactors / SAP "career site" job page (used by Swatch Group, Omega,
// Longines, …) renders a structured address as:
//   "Job location <street> <zip city state> <Country> Company address <HQ block>"
// The trailing country of the JOB-LOCATION block is the authoritative country
// of the role — independent of the employer HQ boilerplate, which routinely
// names Switzerland even for a US/UK/AU store (Swatch "Keyholder" leak,
// 2026-06-17: corporate/Longines roles carried Swiss-HQ prose, so body-level
// country/canton scans could not tell them apart from real Swiss jobs).
//
// Both "Job location" AND "Company address" markers are required (the ATS
// signature), so casual prose like "this job location is flexible" never
// matches. Returns true ONLY for a parseable block that is non-Swiss; no block,
// or a block carrying a Swiss marker, → false (the ~9,800 jobs without this ATS
// format are unaffected). A Swiss block always names "Switzerland", so a foreign
// country name or a foreign metropolis in a Switzerland-free block is decisive —
// this also catches blocks truncated before the country line ("2000 Sydney",
// "75225 Dallas TX" → matched on the city). We deliberately do NOT infer foreign
// from a bare 5-digit number: a Swiss block truncated before "Switzerland" could
// carry a 5-digit reference/salary token and be dropped as a false positive.
const JOB_LOCATION_BLOCK_RE = /\bjob\s*location\b([\s\S]*?)\bcompany\s*address\b/i;
const JOB_LOCATION_BLOCK_SWISS_RE = /\b(switzerland|suisse|svizzera|schweiz)\b/i;
const JOB_LOCATION_BLOCK_FOREIGN_RE = /\b(united states|u\.?s\.?a\.?|united kingdom|u\.?k\.?|england|scotland|wales|ireland|canada|australia|new zealand|singapore|malaysia|thailand|indonesia|vietnam|philippines|taiwan|hong kong|china|japan|south korea|korea|india|united arab emirates|u\.?a\.?e\.?|saudi arabia|qatar|kuwait|bahrain|israel|turkey|greece|italy|italia|france|germany|deutschland|austria|österreich|spain|españa|espana|portugal|netherlands|nederland|belgium|belgi[eë]|luxembourg|sweden|norway|denmark|finland|poland|czech republic|czechia|hungary|romania|bulgaria|croatia|slovenia|slovakia|serbia|ukraine|russia|mexico|méxico|brazil|brasil|argentina|chile|colombia|peru|uruguay|south africa|egypt|morocco|nigeria|kenya)\b/i;
const JOB_LOCATION_BLOCK_FOREIGN_CITY_RE = /\b(sydney|melbourne|perth|brisbane|adelaide|canberra|auckland|wellington|new york|los angeles|san francisco|chicago|dallas|houston|miami|austin|denver|atlanta|boston|seattle|philadelphia|phoenix|orlando|tampa|nashville|charlotte|honolulu|las vegas|san antonio|aventura|paramus|bloomington|mclean|warren|bermuda|toronto|montreal|vancouver|edmonton|calgary|ottawa|london|manchester|birmingham|liverpool|leeds|glasgow|edinburgh|southampton|dublin|paris|madrid|barcelona|lisbon|amsterdam|eindhoven|rotterdam|brussels|berlin|munich|frankfurt|hamburg|vienna|milan|milano|rome|roma|naples|napoli|athens|marousi|kuala lumpur|bangkok|tokyo|osaka|seoul|shanghai|beijing|shenzhen|mumbai|delhi|bangalore|dubai|abu dhabi|riyadh|doha|tel aviv|istanbul)\b/i;

export function jobLocationBlockCountryIsForeign(text = '') {
  const flat = String(text || '').replace(/[•·|]/g, ' ').replace(/\s+/g, ' ');
  const m = flat.match(JOB_LOCATION_BLOCK_RE);
  if (!m) return false;
  const block = (m[1] || '').slice(0, 220);
  if (!block.trim()) return false;
  // An explicit Swiss country marker inside the block wins — keep the job.
  if (JOB_LOCATION_BLOCK_SWISS_RE.test(block)) return false;
  return (
    JOB_LOCATION_BLOCK_FOREIGN_RE.test(block) ||
    JOB_LOCATION_BLOCK_FOREIGN_CITY_RE.test(block)
  );
}

/**
 * Geocode a location string using the free OpenStreetMap Nominatim API.
 * Returns the ISO 3166-1 alpha-2 country code (e.g. 'ch', 'gb', 'lu')
 * or null if the lookup fails or returns no results.
 *
 * Rate limit: max 1 req/s (Nominatim usage policy). Callers should
 * throttle accordingly. No API key required.
 */
export async function geocodeCountry(locationString) {
  const q = String(locationString || '').trim();
  if (!q || q.length < 2) return null;
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=1&addressdetails=1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await globalThis.fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'FrontaliereTicino-JobCrawler/1.0 (https://frontaliereticino.ch)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) return null;
    return (data[0].address?.country_code || '').toLowerCase() || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verify whether a location string refers to a Swiss location.
 * Uses keyword-based detection first (fast, offline), then falls back
 * to Nominatim geocoding API for uncertain cases.
 *
 * Returns: { isSwiss: boolean, country: string|null, method: 'keyword'|'geocode'|'unknown' }
 */
export async function verifyLocationIsSwiss(locationString) {
  const loc = String(locationString || '').trim();
  if (!loc) return { isSwiss: true, country: 'ch', method: 'unknown' };

  // Fast path: keyword-based detection
  if (isLocationExplicitlyForeign(loc)) {
    return { isSwiss: false, country: null, method: 'keyword' };
  }

  // If location contains explicit Swiss indicators, trust it
  const lower = loc.toLowerCase();
  if (/(\bch\b|swiss|svizzera|switzerland|schweiz|suisse)/i.test(lower)) {
    return { isSwiss: true, country: 'ch', method: 'keyword' };
  }

  // For ambiguous locations (no explicit foreign or Swiss markers),
  // fall back to Nominatim geocoding. Word-boundary aware (NOT substring) so a
  // common word containing a tiny municipality name does not short-circuit to
  // Swiss (e.g. "company" → "Pany"). includeBorderProximity:false so a foreign
  // border town (e.g. "Como") is geocoded to its real country, not assumed CH.
  if (isTargetSwissLocation(lower, { includeBorderProximity: false })) {
    return { isSwiss: true, country: 'ch', method: 'keyword' };
  }

  // Geocode uncertain locations
  const countryCode = await geocodeCountry(loc);
  if (countryCode) {
    return { isSwiss: countryCode === 'ch', country: countryCode, method: 'geocode' };
  }

  return { isSwiss: true, country: null, method: 'unknown' };
}

export function isExplicitlyOutsideTargetCantons(text) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return false;
  // Any target-canton signal in the text means it's not "outside target".
  // includeBorderProximity:false so a foreign border town (Como, Varese, Evian)
  // does NOT short-circuit this rejection gate as a Swiss location — same class
  // as the foreign-rejection safeguards above.
  if (isTargetSwissLocation(lower, { includeBorderProximity: false })) return false;
  // PLZ + 2-letter canton code pattern (e.g. "8001 Zürich ZH"): "outside" only
  // if the canton code is not in TARGET_CANTONS. With the cathedral CH-wide
  // expansion this branch never fires, but it stays correct if the scope is
  // ever narrowed again.
  if (/\b(?:ch-?)?\d{4}\s+[a-zà-öø-ÿ'().\-\s]{2,80}\s+(ag|ai|ar|be|bl|bs|fr|ge|gl|gr|ju|lu|ne|nw|ow|sg|sh|so|sz|tg|ur|vd|vs|zg|zh)\b/i.test(lower)) {
    const match = lower.match(/\b(ag|ai|ar|be|bl|bs|fr|ge|gl|gr|ju|lu|ne|nw|ow|sg|sh|so|sz|tg|ur|vd|vs|zg|zh)\b/i);
    if (match && !isTargetCanton(match[1].toUpperCase())) return true;
  }
  return false;
}

export function recencyTs(job) {
  const raw = job?.crawledAt || job?.postedDate || '';
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : 0;
}

/** Hard cap matching cleanup-jobs JOBS_STALE_DAYS and the weekly stale-active audit. */
export const ACTIVE_JOB_RETIREMENT_DAYS = 60;
const ACTIVE_JOB_RETIREMENT_MS = ACTIVE_JOB_RETIREMENT_DAYS * 24 * 60 * 60 * 1000;

/**
 * True when a still-active record's crawledAt heartbeat is older than 60 days.
 * Miss-streak grace absorbs a couple of transient pagination holes; this bound
 * expires a job that was never recrawled (or never had crawledAt refreshed)
 * even when the miss streak never advanced. Missing/unparseable crawledAt
 * fails open here: at merge time a row without a heartbeat has no slice write
 * time to anchor it, and its first-seen date alone would retire, on its first
 * miss, a row last listed yesterday. Such rows are aged by cleanup-jobs
 * instead (`jobLastObservedAtMs`, lib/job-observation-heartbeat.mjs), and the
 * slice writer stamps every active row it observes, so new ones do not arise.
 *
 * @param {object} job
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isActiveJobPastRetirement(job, nowMs = Date.now()) {
  const raw = job?.crawledAt;
  const ts = typeof raw === 'string' || typeof raw === 'number' ? Date.parse(String(raw)) : NaN;
  if (!Number.isFinite(ts) || ts <= 0) return false;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  return now - ts > ACTIVE_JOB_RETIREMENT_MS;
}

export function mergeRequirements(a = [], b = []) {
  const cleanReq = (value = '') =>
    normalizeSpace(String(value || '')
      .replace(/&[A-Za-z]+;/g, ' ')
      .replace(/^[)\]}\-–—:.,\s]+/, '')
      .replace(/\s+/g, ' ')
      .trim());
  const seen = new Set();
  const out = [];
  for (const item of [...a, ...b]) {
    const cleaned = cleanReq(item);
    if (!cleaned) continue;
    if (/\.{2,}\s*$/.test(cleaned)) continue;
    const parts = cleaned.split(/;\s*[-•]\s+/).map((p) => p.replace(/^[-•]\s*/, '').trim()).filter((p) => p.length >= 8);
    const candidates = parts.length > 1 ? parts : [cleaned];
    for (const cand of candidates) {
      const key = cand.toLowerCase();
      if (seen.has(key)) continue;
      if (cand.length < 8 || cand.length > 120) continue;
      if (/\b(streamlined recruitment process|hiring manager|recruiter|business case|how you will make a difference|skills that will make you succeed|skills for success|eligibility requirements)\b/i.test(cand)) continue;
      seen.add(key);
      out.push(cand);
      if (out.length >= 8) break;
    }
    if (out.length >= 8) break;
  }
  return out;
}

export function localeTextCoverage(map = {}, minChars = 1) {
  if (!map || typeof map !== 'object') return 0;
  let c = 0;
  for (const locale of LOCALES) {
    const val = normalizeSpace(String(map[locale] || ''));
    if (val.length >= minChars) c += 1;
  }
  return c;
}

/**
 * Full 4-locale coverage check for title/slug/description — the bar the
 * merge-time "translation stability lock" below uses to decide a job no
 * longer needs (re)translation. Extracted so dedicated-crawler post-processing
 * steps that set `needsRetranslation` OUTSIDE the merge step (i.e. after
 * runDedicatedBaseCrawler already ran, where the stability lock has no
 * chance to fire) can apply the same guard instead of unconditionally
 * re-flagging an already fully-translated job on every re-crawl (issue
 * #3442: unconditional post-merge `needsRetranslation = true` forces the AI
 * pipeline to re-translate the same source title every run, producing
 * non-deterministic slugByLocale variants that churn through the
 * previousSlugs cap and evict still-indexed historical slugs).
 */
export function hasFullLocaleCoverage(job, { minTitleChars = 3, minSlugChars = 3, minDescChars = 120 } = {}) {
  return localeTextCoverage(job?.titleByLocale || {}, minTitleChars) >= LOCALES.length
    && localeTextCoverage(job?.slugByLocale || {}, minSlugChars) >= LOCALES.length
    && localeTextCoverage(job?.descriptionByLocale || {}, minDescChars) >= LOCALES.length;
}

/**
 * Translation coverage for the indexed text fields, independent of slugs.
 *
 * A source-language copy in a non-source slot is not a completed translation:
 * title slots use the effective title language, while descriptions use the
 * body's `sourceLang`. Locale hardening deliberately keeps usable source text
 * visible, but the job remains queued until each slot is translated. This is
 * the shared guard used by crawler merge and the translation writer.
 */
export function hasCompleteLocaleTextCoverage(job, {
  sourceLang = job?.sourceLang || null,
  minTitleChars = 3,
  minDescriptionChars = 120,
} = {}) {
  const titles = job?.titleByLocale || {};
  const descriptions = job?.descriptionByLocale || {};
  if (localeTextCoverage(titles, minTitleChars) < LOCALES.length) return false;
  if (localeTextCoverage(descriptions, minDescriptionChars) < LOCALES.length) return false;

  const bodySourceLang = sourceLang || job?.sourceLang || 'it';
  const normalizedSourceLocale = normalizeJobLocale(bodySourceLang);
  const descriptionSourceLocale = LOCALES.includes(bodySourceLang)
    ? bodySourceLang
    : (LOCALES.includes(normalizedSourceLocale) ? normalizedSourceLocale : null);
  const titleSourceLang = jobTitleSourceLang({ ...job, sourceLang: bodySourceLang }, bodySourceLang);
  const sourceTitle = normalizeSpace(String(titles[titleSourceLang] || job?.title || '')).toLowerCase();
  const sourceDescriptionCandidates = [...new Set(
    [
      descriptionSourceLocale && descriptions[descriptionSourceLocale],
      ...sourceLocaleTextCandidates({ ...job, sourceLang: bodySourceLang }, 'description'),
    ]
      .map((value) => String(value ?? '').trim())
      .filter(Boolean),
  )];
  for (const locale of LOCALES) {
    if (locale !== titleSourceLang && sourceTitle
      && normalizeSpace(String(titles[locale] || '')).toLowerCase() === sourceTitle) return false;
    if (locale !== descriptionSourceLocale && sourceDescriptionCandidates.some((source) =>
      source.length >= minDescriptionChars && isDescriptionSourceCopy(descriptions[locale], source))) return false;
  }
  return true;
}

/**
 * Like hasFullLocaleCoverage, but also rejects locale-MISlabeled content:
 * presence alone (all 4 slots non-empty) says nothing about whether a
 * non-source slot still holds source-language text (issue #4788 — a DE
 * title stuck in the IT slot passed hasFullLocaleCoverage and re-suppressed
 * needsRetranslation on every re-crawl once the source title stopped
 * changing). Reuses titleLooksUntranslatedFromSource (title-tuned, any
 * locale pair) per non-source locale. Falls back to presence-only when
 * srcLang is unknown — titleLooksUntranslatedFromSource itself returns
 * false without a sourceLang, so this is equivalent to hasFullLocaleCoverage
 * in that case, not a silent skip.
 */
export function hasCorrectLocaleCoverage(job, srcLang, opts = {}) {
  if (!hasFullLocaleCoverage(job, opts)) return false;
  const effectiveBodyLang = srcLang || job?.sourceLang || 'it';
  const titleSourceLang = jobTitleSourceLang({ ...job, sourceLang: effectiveBodyLang }, effectiveBodyLang);
  for (const locale of LOCALES) {
    if (locale === titleSourceLang) continue;
    if (titleLooksUntranslatedFromSource(job?.titleByLocale?.[locale], titleSourceLang, locale, {
      sourceTitle: job?.titleByLocale?.[titleSourceLang] || job?.title || '',
      company: job?.company || '',
      location: job?.addressLocality || job?.location || '',
    })) return false;
  }
  return true;
}

/**
 * Whitespace normalizer for locale-map values that PRESERVES newlines.
 *
 * mergeLocaleTextMap used to run every value through `normalizeSpace`, which
 * collapses `\n` to a plain space. Because the merge runs on EVERY crawl, the
 * source-locale description — freshly parsed WITH line-start bullets — was
 * re-flattened into inline `… • item• item` prose each run, and any structured
 * translation was flattened the moment it was carried over. That is the
 * upstream root cause of the audit-parser-quality "no structured content"
 * ratchet criticals (#3721/#3836): the one-shot data repairs kept being undone
 * by the next merge. Collapse runs of spaces/tabs but keep line structure
 * (mirrors free-translate.mjs's normalizeBlock / crawler-template.mjs's
 * normalizeDescriptionSpace, which fixed the same defect in the translation
 * and parse layers respectively).
 */
function normalizeLocaleTextKeepLines(value = '') {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[ ]?\n[ ]?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Below this Jaccard token-similarity score between the OLD and NEW
// source-locale text at merge time, `a` and `b` are treated as describing
// two DIFFERENT underlying job postings rather than the same job re-crawled
// (#4569). Permissive enough to tolerate ordinary wording/grammar edits to
// the same posting (e.g. "per la Ricerca" → "di ricerca"), low enough to
// catch a genuinely unrelated role.
const SOURCE_DRIFT_JACCARD_FLOOR = 0.15;

function sourceTitleForEtaRole(job = {}) {
  const sourceLocale = jobTitleSourceLang(job);
  const localized = sourceLocale ? job?.titleByLocale?.[sourceLocale] : '';
  return normalizeSpace(
    localized
    || job?.title
    || job?.titleByLocale?.it
    || job?.titleByLocale?.de
    || job?.titleByLocale?.en
    || job?.titleByLocale?.fr
    || '',
  );
}

/**
 * Decide whether two records under one ETA requisition are distinct roles.
 *
 * The full discriminator catches roles that share the first three tokens. A
 * title rewrite with a different first-three-token stem is still treated as
 * the same posting when its source titles retain meaningful overlap, keeping
 * the stable requisition continuity path intact.
 */
function etaRolesConflict(a = {}, b = {}) {
  const aRole = etaRoleDiscriminatorFromJob(a);
  const bRole = etaRoleDiscriminatorFromJob(b);
  if (aRole === bRole) return false;
  if (!aRole || !bRole) return true;

  const aStem = aRole.split('-').slice(0, 3).join('-');
  const bStem = bRole.split('-').slice(0, 3).join('-');
  if (aStem === bStem) return true;

  const aTitle = sourceTitleForEtaRole(a);
  const bTitle = sourceTitleForEtaRole(b);
  if (!aTitle || !bTitle) return true;
  return slugJaccard(slugify(aTitle), slugify(bTitle)) < SOURCE_DRIFT_JACCARD_FLOOR;
}

/**
 * Add an ETA role discriminator only for a base key that has genuinely
 * conflicting records across the complete merge input. Counting the union of
 * existing and fresh records is essential: a recycled requisition normally
 * appears once on each side, not twice inside either side alone.
 */
function collisionAwareMatchKey(jobs, baseKey, isEtaBase) {
  const groups = new Map();
  for (const job of jobs) {
    const base = baseKey(job);
    if (!base || !isEtaBase(base)) continue;
    const group = groups.get(base) || [];
    group.push(job);
    groups.set(base, group);
  }

  const collisionBases = new Set();
  for (const [base, group] of groups) {
    if (group.length < 2) continue;
    outer:
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        if (etaRolesConflict(group[i], group[j])) {
          collisionBases.add(base);
          break outer;
        }
      }
    }
  }

  return (job) => {
    const base = baseKey(job);
    if (!collisionBases.has(base)) return base;
    const role = etaRoleDiscriminatorFromJob(job);
    return role ? `${base}#role:${role}` : `${base}#role:`;
  };
}

export function mergeLocaleTextMap(a = {}, b = {}, minChars = 1, sourceLocale = null) {
  const out = {};

  // When sourceLocale is known: only the source locale slot from `b` is
  // authoritative. For every other locale, keep existing `a` (real translation)
  // and never overwrite it with crawler data that is almost certainly a
  // source-language copy or stale text.
  if (sourceLocale) {
    // Some ATS platforms recycle the same stable job ID/URL for a brand-new,
    // unrelated posting once the original is filled/closed (observed: EOC's
    // Umantis vacancy IDs, #4569 — job `company-uil5mc`'s
    // titleByLocale.en/de/fr stayed stuck on "Dipl. Physiotherapist" for
    // dozens of crawls after the vacancy was refilled with a completely
    // different "Cuoco/a in dietetica" (Cook) posting under the same URL).
    // The matcher upstream (mergePreserveLocaleData's matchKey) keeps the
    // stable requisition key for continuity and only adds ETA's role
    // discriminator when that requisition is actually colliding in the same
    // run. A host that still reuses a bare stable ID (EOC Umantis, #4569) can
    // hand us `a` (old, physiotherapist) and `b` (fresh, cook) as if they were
    // the same job. Detect that case here,
    // where we have the only pair of same-locale source texts to compare:
    // if the source-locale text itself changed beyond recognition, the old
    // non-source-locale translations almost certainly belong to a different
    // job entirely and must NOT be carried forward — better to leave the
    // slot empty (the AI/local-MT translation pipeline retranslates it
    // against the new source on this or the next run) than to silently
    // contaminate a fresh job record with stale, unrelated content.
    const aSourceText = normalizeLocaleTextKeepLines(String(a?.[sourceLocale] || ''));
    const bSourceText = normalizeLocaleTextKeepLines(String(b?.[sourceLocale] || ''));
    // Compare the WHOLE source text. `slugify` truncates at 140 characters by
    // default, so for a description only its opening was compared: staffing
    // agencies (sta.jobs, Stellentreff, Stellenpartner, Fachkraft) serve the
    // same paragraphs in a different order on every visit, the opening
    // changed, and every crawl dropped the translations as if the posting
    // were a different job. Measured on the group-10 commit d373228c378
    // (2026-10-13, stellentreff.json): 773 descriptions changed only in
    // paragraph order, 596 of them lost their translations here; 0 with the
    // full-text comparison.
    const sourceDrifted = aSourceText.length >= minChars && bSourceText.length >= minChars
      && slugJaccard(
        slugify(aSourceText, Number.MAX_SAFE_INTEGER),
        slugify(bSourceText, Number.MAX_SAFE_INTEGER),
      ) < SOURCE_DRIFT_JACCARD_FLOOR;

    for (const locale of LOCALES) {
      const av = normalizeLocaleTextKeepLines(String(a?.[locale] || ''));
      const bv = normalizeLocaleTextKeepLines(String(b?.[locale] || ''));
      if (locale === sourceLocale) {
        // Source locale: new data wins (the crawler just fetched it)
        out[locale] = bv.length >= minChars ? bv : (av.length >= minChars ? av : undefined);
      } else if (sourceDrifted) {
        // Source content changed too much to trust `a`'s cross-locale
        // translations — only take `b` if the fresh crawl already produced
        // something for this locale, otherwise leave empty so the
        // translation pipeline fills it in against the NEW source text.
        if (bv.length >= minChars) out[locale] = bv;
      } else {
        // Non-source locale, same underlying job: keep existing translation;
        // only use b if a is empty
        if (av.length >= minChars) {
          out[locale] = av;
        } else if (bv.length >= minChars) {
          out[locale] = bv;
        }
      }
      if (out[locale] === undefined) delete out[locale];
    }
    if (!LOCALES.includes(sourceLocale)) {
      const av = normalizeLocaleTextKeepLines(String(a?.[sourceLocale] || ''));
      const bv = normalizeLocaleTextKeepLines(String(b?.[sourceLocale] || ''));
      const sourceValue = bv.length >= minChars ? bv : (av.length >= minChars ? av : '');
      if (sourceValue) out[sourceLocale] = sourceValue;
    }
    return out;
  }

  // Fallback: no sourceLocale — existing data (a) always wins when both exist.
  // The old "longer wins" heuristic was wrong: it let crawler-generated
  // slugs (English-derived, with hash suffixes) overwrite properly
  // translated slugs. For titles/descriptions, hardenJobLocaleFields
  // will propagate the fresh base title to the source locale anyway,
  // and non-source locales should only update through the translation pipeline.
  for (const locale of LOCALES) {
    const av = normalizeLocaleTextKeepLines(String(a?.[locale] || ''));
    const bv = normalizeLocaleTextKeepLines(String(b?.[locale] || ''));
    if (av.length < minChars && bv.length < minChars) continue;
    if (av.length < minChars) { out[locale] = bv; continue; }
    // Existing value wins (b fills gaps, never overwrites)
    out[locale] = av;
  }
  return out;
}

/**
 * Repair a locale text map after a job's sourceLang was re-derived to a
 * DIFFERENT locale than previously stored. Example: the ferrovia-retica
 * crawler used to hardcode sourceLang 'de' while actually crawling /it/job/
 * pages (issue #3802), so existing slices carry the Italian source text
 * mislabeled as `de: <italian text>` — and a prev-wins merge would keep that
 * mislabel forever.
 *
 * - Drops the OLD source-locale entry only when it is a verbatim copy of the
 *   source text (whitespace/case-insensitive match against any candidate) —
 *   i.e. the mislabeled source copy. A differing value is assumed to be a
 *   genuine translation and is preserved.
 * - Force-stores the freshest source text under the NEW source-locale key:
 *   the source slot must hold the actual crawled source text, not an earlier
 *   AI round-trip produced from the mislabeled source.
 *
 * @param {object}   map        Merged locale→text map (not mutated).
 * @param {object}   opts
 * @param {string}   opts.prevLang     Previously stored sourceLang.
 * @param {string}   opts.nextLang     Newly derived sourceLang.
 * @param {string[]} opts.sourceTexts  Source-text candidates, freshest first
 *                                     (fresh crawl text, then stored text).
 * @returns {{ map: object, removedMislabeledCopy: boolean }}
 */
export function repairRelabeledSourceLocale(map = {}, { prevLang, nextLang, sourceTexts = [] } = {}) {
  const out = { ...(map || {}) };
  if (!prevLang || !nextLang || prevLang === nextLang) {
    return { map: out, removedMislabeledCopy: false };
  }
  // Normalize only for comparison — the stored value keeps its original
  // whitespace (descriptions carry meaningful paragraph breaks).
  const candidates = sourceTexts
    .map((raw) => ({ raw: String(raw || ''), norm: normalizeSpace(String(raw || '')).toLowerCase() }))
    .filter((c) => c.norm.length > 0);
  const prevVal = normalizeSpace(String(out[prevLang] || '')).toLowerCase();
  let removedMislabeledCopy = false;
  if (prevVal && candidates.some((c) => c.norm === prevVal)) {
    delete out[prevLang];
    removedMislabeledCopy = true;
  }
  if (candidates[0]) out[nextLang] = candidates[0].raw;
  return { map: out, removedMislabeledCopy };
}

export function mergeLocaleRequirementsMap(a = {}, b = {}, sourceLocale = null) {
  const out = {};
  for (const locale of LOCALES) {
    const merged = mergeRequirements(
      Array.isArray(a?.[locale]) ? a[locale] : [],
      Array.isArray(b?.[locale]) ? b[locale] : [],
    );
    if (merged.length > 0) out[locale] = merged;
  }
  if (sourceLocale && !LOCALES.includes(sourceLocale)) {
    const merged = mergeRequirements(
      Array.isArray(a?.[sourceLocale]) ? a[sourceLocale] : [],
      Array.isArray(b?.[sourceLocale]) ? b[sourceLocale] : [],
    );
    if (merged.length > 0) out[sourceLocale] = merged;
  }
  return out;
}

function sourceTitleBridgeSignature(job) {
  const title = normalizeSpace(String(job?.title || '')).toLowerCase();
  if (title.length < 3) return '';
  const company = String(job?.companyKey || job?.company || '').trim().toLowerCase();
  const locality = normalizeSpace(String(job?.addressLocality || job?.location || '')).toLowerCase();
  return `${company}|${locality}|${title}`;
}

/**
 * Pairs a fresh job that matches no existing record by key with the existing
 * record that no fresh job matched, when both carry the SAME source title for
 * the same company and locality.
 *
 * Why. `mergePreserveLocaleData` keeps translations only through `matchKey`.
 * When the key changes while the posting does not, the fresh job is treated
 * as new, its non-source locales are source copies, and the translations of
 * the old record are lost (it is retained under the miss grace, or dropped by
 * an authoritative snapshot). Two causes measured on the crawl of 2026-10-01:
 *   · repost under a new source id: abraxas "Abacus Berater:in BPE, REST &
 *     AbaReport 80–100 %", URL suffix -2411 → -4304 (crawler group 13, run
 *     36841309578): it/en/fr went from translations to the German title;
 *   · key scheme change: liebherrMatchKey moved to
 *     `liebherr:source-job:<id>` once the parser stored sourceLocale, so no
 *     stored Liebherr record (URL key) matched its fresh twin.
 * A translation depends only on its source text: with the title unchanged the
 * old title translations are still right, and description translations go
 * through the same source-drift guard as a key match (mergeLocaleTextMap).
 *
 * Only unambiguous pairs: exactly one unmatched existing and one unmatched
 * fresh job per signature, never a job whose key is ambiguous (the collision
 * policy above stays as it is), never across source languages. Identity (id,
 * slugs, previous slugs, dates) is NOT carried: the posting may be new.
 *
 * @returns {Map<object, object>} fresh job → existing job
 */
export function buildSourceTitleBridge(existingJobs, freshJobs, matchKey, ambiguousKeys = new Set()) {
  const existingKeys = new Set();
  for (const job of existingJobs) {
    const k = matchKey(job);
    if (k && !ambiguousKeys.has(k)) existingKeys.add(k);
  }
  const keyMatchedByFresh = new Set();
  for (const job of freshJobs) {
    const k = matchKey(job);
    if (k && !ambiguousKeys.has(k) && existingKeys.has(k)) keyMatchedByFresh.add(k);
  }
  const unambiguousUnmatched = (jobs, isMatched) => {
    const bySignature = new Map();
    for (const job of jobs) {
      const k = matchKey(job);
      if (k && ambiguousKeys.has(k)) continue;
      if (isMatched(k)) continue;
      const signature = sourceTitleBridgeSignature(job);
      if (!signature) continue;
      bySignature.set(signature, bySignature.has(signature) ? null : job);
    }
    return bySignature;
  };
  const existingBySignature = unambiguousUnmatched(existingJobs, (k) => Boolean(k && keyMatchedByFresh.has(k)));
  const freshBySignature = unambiguousUnmatched(freshJobs, (k) => Boolean(k && existingKeys.has(k)));

  const bridge = new Map();
  for (const [signature, fresh] of freshBySignature) {
    const previous = existingBySignature.get(signature);
    if (!fresh || !previous) continue;
    const freshLang = String(fresh.sourceLang || '').trim();
    const previousLang = String(previous.sourceLang || '').trim();
    if (freshLang && previousLang && freshLang !== previousLang) continue;
    bridge.set(fresh, previous);
  }
  return bridge;
}

/**
 * The locale-text half of a key match (same merge calls, same minimum
 * lengths): non-source title/description/requirement slots come from the
 * previous record, the source slot from the fresh crawl.
 */
function carryLocaleTextFromSameSourceTitle(fresh, previous) {
  const srcLang = fresh.sourceLang || previous.sourceLang || null;
  const titleSrcLang = jobTitleSourceLangEvidence({
    ...previous,
    ...fresh,
    sourceLang: srcLang,
    title: fresh.title || previous.title,
    titleByLocale: { ...(previous.titleByLocale || {}), ...(fresh.titleByLocale || {}) },
  }, srcLang || '');
  fresh.titleByLocale = mergeLocaleTextMap(previous.titleByLocale, fresh.titleByLocale || {}, 3, titleSrcLang);
  fresh.descriptionByLocale = mergeLocaleTextMap(previous.descriptionByLocale, fresh.descriptionByLocale || {}, 30, srcLang);
  if (previous.requirementsByLocale && !fresh.requirementsByLocale) {
    fresh.requirementsByLocale = previous.requirementsByLocale;
  } else if (previous.requirementsByLocale && fresh.requirementsByLocale) {
    fresh.requirementsByLocale = mergeLocaleRequirementsMap(previous.requirementsByLocale, fresh.requirementsByLocale, srcLang);
  }
  if (!fresh.sourceLang && previous.sourceLang) fresh.sourceLang = previous.sourceLang;
}

/**
 * Whether the crawl merge keeps the stored slug of a job the registry does not
 * pin, instead of the one its parser proposes on every crawl.
 *
 * A parser derives the source slug its own way (`<title>-<city>-<crawler>-ch`,
 * `<title>-<requisition>`); the deploy serves `<title>-<company>-<city>`, and
 * regenerate-slugs-by-locale.mjs stores that served URL (FU-007). isSlugStable
 * compares the two by text, called them different jobs, and the parser's slug
 * came back at every crawl, to be replaced again at every regeneration: 509 of
 * the 575 German returns of 2026-12-23/24. The parser proposes a slug for a NEW
 * job; an existing one follows the published-slug rule of every other writer
 * (scripts/lib/published-slug-stability.mjs).
 *
 * A posting whose source title drifted beyond recognition is another vacancy on
 * a reused requisition (#4569): its predecessor's slug is not carried over.
 */
function crawlKeepsStoredSlug(old, fresh, locale, storedSlug, titleSrcLang) {
  const titleOf = (job) => slugify(String(job?.titleByLocale?.[titleSrcLang] || job?.title || ''));
  const oldTitle = titleOf(old);
  const freshTitle = titleOf(fresh);
  if (oldTitle && freshTitle && slugJaccard(oldTitle, freshTitle) < SOURCE_DRIFT_JACCARD_FLOOR) return false;
  return !mayReplacePublishedSlug(storedSlug, {
    company: fresh.company || old.company || '',
    location: fresh.addressLocality || fresh.location || old.addressLocality || old.location || '',
  }, { job: { ...old, ...fresh, slug: old.slug }, locale });
}

/**
 * Merge freshly-parsed jobs with existing jobs, preserving locale translations,
 * slugs, previousSlugs, and stable IDs. Used by dedicated crawlers that build
 * fresh job objects on each run and would otherwise lose existing translations.
 *
 * @param {object[]} existingJobs  – Jobs from the current slice/dataset for this company
 * @param {object[]} freshJobs     – Newly parsed jobs (may only have one locale filled)
 * @param {object}   [opts]
 * @param {Function} [opts.matchKey] – (job) => string – key for matching (default: stable URL/requisition key; ETA role discriminator is added only for collisions)
 * @param {boolean}  [opts.retainMissingJobs=true] – Keep unmatched jobs under the grace-period policy
 * @param {boolean}  [opts.sourceProvenEmptySnapshot=false] – A source-specific complete census observed zero jobs; count it under the existing miss grace
 * @param {number}   [opts.nowMs] – Clock for the 60-day crawledAt retirement cap
 * @param {string|null} [opts.fetchOutcome] – The run's self-reported fetch outcome; a failure outcome (see crawler-fetch-outcome.mjs) stops unmatched jobs being charged a miss
 * @param {number}   [opts.fetchFailureCount] – Failed requests this run counted; above 0 stops unmatched jobs being charged a miss
 * @returns {object[]} Merged jobs array (fresh data wins for source fields, existing wins for translations)
 */
export function mergePreserveLocaleData(existingJobs, freshJobs, opts = {}) {
  // Default to the stable-id matchKey so vendor URL renames (slug-portion
  // rewrites with the underlying job ID intact, e.g. PwC's Workday-style
  // UUID URLs) preserve the merge and trigger the previousSlugs capture
  // logic below. ETA reuses a requisition for different roles: keep the
  // stable requisition key when it is injective (so a legitimate role/title
  // edit keeps continuity), and add the role stem only when the same key is
  // present more than once in this run. That discriminator is deliberately
  // not part of the ordinary key: the first three slug tokens are lossy and
  // can change when the vendor rewrites a title.
  const baseMatchKey = opts.matchKey || ((job) => {
    const urlKey = extractStableJobId(job?.url);
    if (urlKey) return urlKey;
    const slug = String(job?.slug || '').trim().toLowerCase();
    return slug ? `slug:${slug}` : '';
  });
  const matchKey = opts.matchKey
    ? baseMatchKey
    : collisionAwareMatchKey(
      [...existingJobs, ...freshJobs],
      baseMatchKey,
      (base) => base.startsWith('req:eta.ch:'),
    );
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  // The assembler stores titles without HTML tags: a fresh «Pflegefachfrau<br/>Medizin» compared with the stored
  // title would look like a new title on every crawl.
  for (const job of freshJobs) {
    if (typeof job?.title === 'string') job.title = stripTitleMarkup(job.title);
    for (const [locale, title] of Object.entries(job?.titleByLocale || {})) {
      if (typeof title === 'string') job.titleByLocale[locale] = stripTitleMarkup(title);
    }
  }

  // Guard against a non-injective matchKey (collisions). A bridge key that is
  // not unique — e.g. a slug bridge where two distinct postings share
  // slugify("<title> …") (Geberit's `…-geberit-ch` + `…-geberit-ch-2` collision
  // pair) — would otherwise map several fresh jobs onto a single old record:
  // the Map below silently keeps only the last existing per key, and every
  // fresh sharing that key inherits the SAME old.id / previousSlugs / locale
  // translations, cross-contaminating them onto the wrong job while the other
  // old record is left unmatched and expired. For any key shared by >1 existing
  // OR >1 fresh job we skip the bridge entirely and let those jobs re-index with
  // their own fresh identity — correctness over equity-preservation for an
  // inherently ambiguous set.
  //
  // DESIGN DECISION — FINAL, not deferred (follow-up #4063 item 2, closing the
  // "eventuale dedup e una decisione di design da issue dedicata" scope-owed
  // item left open by PR #4056): "dedup" is not the applicable fix here. A
  // matchKey collision means two GENUINELY DIFFERENT job postings hash to the
  // same key (an imperfect stable-ID/slug-bridge extraction heuristic, not a
  // repeated posting) — there is no duplicate to collapse. Skipping the bridge
  // does not create duplicate content in the dataset: no job is dropped and
  // none are merged into each other; both colliding jobs simply pass through
  // as their own fresh entries (see the `mergedFresh` map below — an
  // unmatched-because-ambiguous `fresh` is returned as-is). The only cost is
  // that those specific jobs lose cross-run continuity (fresh.id does not
  // inherit old.id, so previousSlugs/firstSeenAt/translation-carryover reset)
  // for as long as their key keeps colliding — an intentional trade because
  // guessing which of N colliding old records belongs to which of M colliding
  // fresh ones would risk exactly the cross-contamination this guard exists
  // to prevent, and would be strictly worse than a clean re-index. Actual
  // same-run duplicate elimination (one job emitted twice by a single crawl,
  // e.g. the Bosch/banca-cler snapshot-diff-vs-Map class, #4063 item 1) is a
  // different, already-established fix pattern applied upstream in the
  // per-crawler layer before jobs ever reach this shared merge helper — not
  // this function's responsibility, and not something to duplicate here.
  // Covered by the "skips the bridge for a colliding (non-injective) matchKey
  // instead of cross-contaminating" test in dedicated-crawler-common.test.ts.
  const ambiguousKeys = new Set();
  const seenExistingKeys = new Set();
  for (const job of existingJobs) {
    const k = matchKey(job);
    if (!k) continue;
    if (seenExistingKeys.has(k)) ambiguousKeys.add(k);
    seenExistingKeys.add(k);
  }
  const seenFreshKeys = new Set();
  for (const job of freshJobs) {
    const k = matchKey(job);
    if (!k) continue;
    if (seenFreshKeys.has(k)) ambiguousKeys.add(k);
    seenFreshKeys.add(k);
  }

  const existingByKey = new Map();
  for (const job of existingJobs) {
    const k = matchKey(job);
    if (k && !ambiguousKeys.has(k)) existingByKey.set(k, job);
  }
  const sourceTitleBridge = buildSourceTitleBridge(existingJobs, freshJobs, matchKey, ambiguousKeys);
  const matchedExistingKeys = new Set();
  const markIncompleteLocaleText = (job, sourceLang) => {
    const hasText = [
      job?.title,
      job?.description,
      ...Object.values(job?.titleByLocale || {}),
      ...Object.values(job?.descriptionByLocale || {}),
    ].some((value) => String(value || '').trim().length > 0);
    if (!hasText) return job;
    if (job.localeMismatchSuppressed && !sourceChangedSinceSuppression(job)) return job;
    if (!hasCompleteLocaleTextCoverage(job, { sourceLang })) {
      job.needsRetranslation = true;
    }
    return job;
  };

  let sourceTitleBridged = 0;
  const mergedFresh = freshJobs.map((fresh) => {
    const k = matchKey(fresh);
    const old = (k && !ambiguousKeys.has(k)) ? existingByKey.get(k) : null;
    Object.assign(fresh, mergeSourcePostingDates(old || {}, fresh));
    const history = mergeHistoricalJobRoutes(old, fresh);
    if (history) fresh.historicalJobRoutes = history;
    else delete fresh.historicalJobRoutes;
    if (!old) {
      const previous = sourceTitleBridge.get(fresh);
      if (previous) {
        carryLocaleTextFromSameSourceTitle(fresh, previous);
        sourceTitleBridged += 1;
      }
      return markIncompleteLocaleText(fresh, fresh.sourceLang || null);
    }
    matchedExistingKeys.add(k);

    // Preserve stable ID from existing job
    if (old.id) fresh.id = old.id;

    // Determine source language for locale-aware merging
    const srcLang = fresh.sourceLang || old.sourceLang || null;
    const titleSrcLang = jobTitleSourceLangEvidence({
      ...old,
      ...fresh,
      sourceLang: srcLang,
      title: fresh.title || old.title,
      titleByLocale: { ...(old.titleByLocale || {}), ...(fresh.titleByLocale || {}) },
    }, srcLang || '');

    // Merge locale maps: keep existing translations, update source-locale slot
    fresh.titleByLocale = mergeLocaleTextMap(
      old.titleByLocale, fresh.titleByLocale || {}, 3, titleSrcLang
    );
    fresh.descriptionByLocale = mergeLocaleTextMap(
      old.descriptionByLocale, fresh.descriptionByLocale || {}, 30, srcLang
    );
    fresh.slugByLocale = mergeLocaleTextMap(
      old.slugByLocale, fresh.slugByLocale || {}, 3, titleSrcLang
    );

    // Same "stable ID reused for an unrelated posting" case mergeLocaleTextMap
    // guards against internally (#4569) — when the source-locale title itself
    // drifted beyond recognition, force retranslation so the locales left
    // empty by that guard get (re)populated against the NEW source text
    // instead of sitting blank until some unrelated future edit happens to
    // trigger it.
    if (titleSrcLang) {
      const oldSrcTitleForDrift = normalizeSpace(String(old?.titleByLocale?.[titleSrcLang] || old?.title || ''));
      const newSrcTitleForDrift = normalizeSpace(String(fresh?.titleByLocale?.[titleSrcLang] || fresh?.title || ''));
      if (
        oldSrcTitleForDrift.length >= 3 && newSrcTitleForDrift.length >= 3
        && slugJaccard(slugify(oldSrcTitleForDrift), slugify(newSrcTitleForDrift)) < SOURCE_DRIFT_JACCARD_FLOOR
      ) {
        fresh.needsRetranslation = true;
      }
    }

    // Apply isSlugStable to each locale in slugByLocale — prevent slug churn
    // from minor title wording changes (e.g. "per la Ricerca" → "di ricerca")
    if (old.slugByLocale && fresh.slugByLocale) {
      const oldDisambiguator = String(old.slugDisambiguator || '').trim();
      const freshDisambiguator = String(fresh.slugDisambiguator || '').trim();
      const disambiguatorChanged = Boolean(
        freshDisambiguator && freshDisambiguator !== oldDisambiguator,
      );
      for (const locale of LOCALES) {
        const oldSlug = old.slugByLocale[locale];
        const newSlug = fresh.slugByLocale[locale];

        // `newSlug` empty while `oldSlug` is live: mergeLocaleTextMap left the
        // slot blank on purpose (its #4569 source-drift guard, or a fresh crawl
        // that produced nothing for this locale) so the translation pipeline
        // refills it against the new source text. That is right for TITLES and
        // wrong for SLUGS: blanking an active slug retires an indexed URL with
        // no redirect target, and the old `oldSlug && newSlug &&` condition
        // skipped the capture below precisely in this case — the slug was
        // dropped with no journal entry at all (issue #5157). Keep serving the
        // existing URL until a real replacement exists; the next regeneration
        // captures it as a bridge in the normal way.
        if (oldSlug && !newSlug) {
          restoreLocaleSlug(fresh, locale, oldSlug, 'mergePreserveLocaleData/empty-replacement');
          continue;
        }

        if (oldSlug && newSlug && oldSlug !== newSlug) {
          // A disambiguator retrofit is an intentional identity migration.
          // The generic token-containment rule would otherwise call
          // `base-slug` and `base-slug-hash` stable and keep the collision.
          // An offensive old slug is never "stable" (offensive_repair, K7):
          // keeping it would undo the repair on the next crawl.
          const stable = !disambiguatorChanged
            && !slugIsOffensiveForJob(oldSlug, locale, fresh)
            && (isSlugStable(oldSlug, newSlug, {
              existingLocation: old.addressLocality || old.location || '',
              newLocation: fresh.addressLocality || fresh.location || '',
            }) || crawlKeepsStoredSlug(old, fresh, locale, oldSlug, titleSrcLang));
          if (stable) {
            fresh.slugByLocale[locale] = oldSlug;
          } else {
            // Slug genuinely changed — capture old one with locale context
            addPreviousSlugForLocale(fresh, locale, oldSlug);
          }
        }
      }
    }

    // Preserve requirement locale maps
    if (old.requirementsByLocale && !fresh.requirementsByLocale) {
      fresh.requirementsByLocale = old.requirementsByLocale;
    } else if (old.requirementsByLocale && fresh.requirementsByLocale) {
      fresh.requirementsByLocale = mergeLocaleRequirementsMap(
        old.requirementsByLocale, fresh.requirementsByLocale, srcLang
      );
    }

    // Preserve previousSlugs and previousSlugsByLocale from old job
    if (old.previousSlugs?.length) {
      fresh.previousSlugs = [...new Set([
        ...(old.previousSlugs || []),
        ...(fresh.previousSlugs || []),
      ])];
    }
    if (old.previousSlugsByLocale && typeof old.previousSlugsByLocale === 'object') {
      if (!fresh.previousSlugsByLocale) fresh.previousSlugsByLocale = {};
      for (const locale of LOCALES) {
        const oldArr = Array.isArray(old.previousSlugsByLocale[locale]) ? old.previousSlugsByLocale[locale] : [];
        const freshArr = Array.isArray(fresh.previousSlugsByLocale?.[locale]) ? fresh.previousSlugsByLocale[locale] : [];
        const merged = [...new Set([...oldArr, ...freshArr])];
        if (merged.length > 0) {
          fresh.previousSlugsByLocale[locale] = capSlugArray(merged, DEFAULT_PREV_SLUG_CAP, {
            jobId: fresh.id, locale,
            source: 'dedicated-crawler-common.mergePreserveLocaleData',
          });
        }
      }
    }
    // Sync flat previousSlugs from locale-aware entries (ensures no desync
    // when old job had previousSlugsByLocale but no flat previousSlugs)
    syncLegacyPreviousSlugs(fresh);

    // Preserve slug (use existing if stable). Pass per-job location hints so
    // that two distinct city openings (e.g. Lidl in Cadenazzo vs Locarno) can
    // never be merged into one slug even when their title-token Jaccard score
    // exceeds the 0.80 threshold.
    if (old.slug && fresh.slug && old.slug !== fresh.slug) {
      const oldDisambiguator = String(old.slugDisambiguator || '').trim();
      const freshDisambiguator = String(fresh.slugDisambiguator || '').trim();
      const disambiguatorChanged = Boolean(
        freshDisambiguator && freshDisambiguator !== oldDisambiguator,
      );
      // A newly persisted disambiguator deliberately changes the active route;
      // capture the old base slug below even when its tokens are contained in
      // the suffixed replacement.
      const stable = !disambiguatorChanged && (isSlugStable(old.slug, fresh.slug, {
        existingLocation: old.addressLocality || old.location || '',
        newLocation: fresh.addressLocality || fresh.location || '',
      }) || crawlKeepsStoredSlug(old, fresh, 'it', old.slug, titleSrcLang));
      if (stable) {
        fresh.slug = old.slug;
      } else {
        // Master slug changed — capture under IT locale (master serves IT path)
        addPreviousSlugForLocale(fresh, 'it', old.slug);
      }
    }

    // Preserve needsRetranslation only if still relevant
    if (old.needsRetranslation && !fresh.needsRetranslation) {
      fresh.needsRetranslation = true;
    }

    // Carry over the retranslation give-up state (relocalize-pending-jobs sets
    // localeMismatchSuppressed after MAX failed attempts). Without this, every
    // re-crawl silently drops the marker, bypassing the >15% source-drift
    // auto-reset gate and reopening the re-flag loop. reconcileRetranslationState
    // still lifts it on the next run if the fresh source actually drifted.
    if (old.localeMismatchSuppressed && !fresh.localeMismatchSuppressed) {
      fresh.localeMismatchSuppressed = true;
      if (typeof old.localeMismatchSuppressedLen === 'number') {
        fresh.localeMismatchSuppressedLen = old.localeMismatchSuppressedLen;
      }
      if (typeof old.retranslationAttempts === 'number') {
        fresh.retranslationAttempts = old.retranslationAttempts;
      }
    }

    // Translation stability lock (Fix 2): when the source-locale title is
    // bytewise unchanged from the previous crawl AND the previous record has
    // full, locale-CORRECT coverage for titles/descriptions/slugs, clear
    // `needsRetranslation`. Many dedicated parsers (KSBL, etc.) set
    // `needsRetranslation: true` unconditionally on every fetch, which forces
    // the AI pipeline to re-translate the same source title and produce
    // non-deterministic IT/EN/FR variants on each run. That title churn
    // cascades into slugByLocale changes — captureLostSlugs then demotes the
    // original (already-indexed) slug to previousSlugs and emits a SEO bridge
    // page at the indexed URL pointing canonical at a fresh slug, splitting
    // SEO equity and confusing users (the address bar shows the old URL but
    // the page renders the new title).
    // hasCorrectLocaleCoverage (not hasFullLocaleCoverage) is deliberate here
    // (issue #4788): presence-only coverage let a job already indexed with a
    // wrong-locale title (e.g. DE text stuck in the IT slot) re-lock this
    // flag to false on every subsequent crawl, silently un-doing a same-run
    // re-flag from the locale hardening step above, for as long as the
    // stable source title never changed — which for stable listings can be
    // forever.
    if (fresh.needsRetranslation && srcLang) {
      const oldSrcTitle = normalizeSpace(String(old?.titleByLocale?.[srcLang] || old?.title || ''));
      const newSrcTitle = normalizeSpace(String(fresh?.titleByLocale?.[srcLang] || fresh?.title || ''));
      const sourceTitleStable = oldSrcTitle.length >= 3 && oldSrcTitle === newSrcTitle;
      if (sourceTitleStable) {
        if (hasCorrectLocaleCoverage(old, srcLang)) {
          fresh.needsRetranslation = false;
        }
      }
    }

    // Preserve sourceLang from existing
    if (old.sourceLang && !fresh.sourceLang) {
      fresh.sourceLang = old.sourceLang;
    }
    if (old.sourceLangOriginal && !fresh.sourceLangOriginal) {
      fresh.sourceLangOriginal = old.sourceLangOriginal;
    }

    // Preserve an authoritative source reference when a later listing row
    // omits it; a missing metadata field must not erase proof already stored
    // for the same stable job identity.
    if (old.sourceReference && !fresh.sourceReference) {
      fresh.sourceReference = old.sourceReference;
    }

    // Preserve slugDisambiguator — crawler sets it once, pipeline carries it forward
    if (old.slugDisambiguator && !fresh.slugDisambiguator) {
      fresh.slugDisambiguator = old.slugDisambiguator;
    }

    // Preserve firstSeenAt — set once when job first discovered, never overwritten
    if (old.firstSeenAt && !fresh.firstSeenAt) {
      fresh.firstSeenAt = old.firstSeenAt;
    }


    return markIncompleteLocaleText(fresh, fresh.sourceLang || srcLang || null);
  });
  if (sourceTitleBridged > 0) {
    console.log(`  🔁 mergePreserveLocaleData: kept the translations of ${sourceTitleBridged} job(s) whose match key changed but whose source title did not.`);
  }

  // A crawler may bypass the miss grace only after its own source-specific
  // completeness validator has proved this run is an authoritative snapshot.
  // The default remains unchanged for every other dedicated crawler.
  if (opts.retainMissingJobs === false) return mergedFresh;

  // Grace period: a job present in `existingJobs` but absent from this
  // run's `freshJobs` isn't necessarily gone — pagination fail-soft
  // (anti-bot block, nav timeout, transient fetch error) on the source
  // site can make one run under-collect, which looks identical to a
  // real removal at this layer. Retain unmatched existing jobs for a
  // few consecutive misses (mirrors crawler-health-monitor's 3-strikes
  // pattern for whole-crawl failures) so a single bad run doesn't
  // silently archive a still-open job; only let it drop — and flow
  // into computeCrawlDiff's removedJobs / archive path — once it has
  // been missing for CRAWLER_GRACE_PERIOD_MAX_MISSES consecutive runs in a row.
  // Independently, crawledAt older than ACTIVE_JOB_RETIREMENT_DAYS leaves
  // the active slice even on miss 1: miss-streak grace never advanced for
  // EOC/JYSK rows that stayed "known" without a recrawl heartbeat.
  //
  // Only a successful, plausible crawl may charge a miss. An ordinary empty
  // batch (the fetch failed, was blocked, timed out or parsed nothing) never
  // observed the source. A source-specific complete census that proves zero
  // jobs counts as one successful observation under the existing miss grace,
  // rather than retiring the slice immediately. Failed fetch evidence still
  // makes either path uncountable.
  const sourceObservedEmpty = opts.sourceProvenEmptySnapshot === true && freshJobs.length === 0;
  const missesCountable = runMayCountMisses({
    observedCount: freshJobs.length,
    sourceProvenEmptySnapshot: sourceObservedEmpty,
    fetchOutcome: opts.fetchOutcome,
    fetchFailureCount: opts.fetchFailureCount,
  });
  const retainedJobs = [];
  for (const [key, old] of existingByKey) {
    if (matchedExistingKeys.has(key)) continue;
    if (opts.preserveUnobservedOnIncompleteDetail === true) {
      retainedJobs.push(old);
      continue;
    }
    if (isActiveJobPastRetirement(old, nowMs)) continue;
    if (!missesCountable) {
      retainedJobs.push({ ...old, ...mergeSourcePostingDates({}, old) });
      continue;
    }
    // The first miss is charged at once; each further one only after
    // CRAWLER_MISS_MIN_INTERVAL_HOURS since the previous charged miss
    // (crawler-miss-accounting.mjs): the ceiling counts real intervals, not
    // crawl waves, so two waves 12 h apart cannot retire a job in 12 h.
    const { counted, streak: missStreak, missAt } = chargeMiss(old, nowMs);
    if (counted && missStreak > CRAWLER_GRACE_PERIOD_MAX_MISSES) continue;
    retainedJobs.push({
      ...old,
      ...mergeSourcePostingDates({}, old),
      ...(missStreak > 0 ? { crawlerMissStreak: missStreak } : {}),
      ...(missAt ? { crawlerMissAt: missAt } : {}),
    });
  }

  return retainedJobs.length ? [...mergedFresh, ...retainedJobs] : mergedFresh;
}

function tokenizeForSimilarity(text = '') {
  return new Set(
    normalizeSpace(String(text || '').toLowerCase())
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 3)
  );
}

export function textSimilarityRatio(a = '', b = '') {
  const aa = normalizeSpace(String(a || ''));
  const bb = normalizeSpace(String(b || ''));
  if (!aa && !bb) return 1;
  if (!aa || !bb) return 0;
  if (aa.toLowerCase() === bb.toLowerCase()) return 1;
  const at = tokenizeForSimilarity(aa);
  const bt = tokenizeForSimilarity(bb);
  if (at.size === 0 || bt.size === 0) return 0;
  let intersection = 0;
  for (const t of at) {
    if (bt.has(t)) intersection += 1;
  }
  const union = at.size + bt.size - intersection;
  if (union <= 0) return 0;
  return intersection / union;
}

export function hasCompleteLocalizedCoverage(job = {}) {
  const descCoverage = localeTextCoverage(job?.descriptionByLocale || {}, 120);
  const titleCoverage = localeTextCoverage(job?.titleByLocale || {}, 3);
  const reqCoverage = Object.keys(job?.requirementsByLocale || {}).length;
  return descCoverage >= LOCALES.length && titleCoverage >= LOCALES.length && reqCoverage >= LOCALES.length;
}

export function shouldReusePreviousLocalization(prev = {}, next = {}, cfg = {}) {
  if (!cfg?.enabled) return false;
  if (!hasCompleteLocalizedCoverage(prev)) return false;

  const prevDesc = normalizeSpace(prev?.description || '');
  const nextDesc = normalizeSpace(next?.description || '');
  if (prevDesc.length < cfg.minSourceChars || nextDesc.length < cfg.minSourceChars) return false;

  const similarity = textSimilarityRatio(prevDesc, nextDesc);
  if (similarity < cfg.similarityThreshold) return false;

  const prevLen = Math.max(1, prevDesc.length);
  const nextLen = Math.max(1, nextDesc.length);
  const deltaRatio = Math.abs(nextLen - prevLen) / prevLen;
  if (deltaRatio > cfg.maxLengthDeltaRatio) return false;

  return true;
}

// ── Offensive machine translations (K7) ──────────────────────────────────────
//
// A translator can turn a harmless employer title into an offensive one
// ("Aiuto muratore" -> "Murder aid"). The title is then shown, the slug is
// derived from it, and the published-slug rule freezes that URL. This is the
// repair for records that already carry such a title or slug.
//
// It is the ONE sanctioned exception to published-slug stability: the slug is
// not merely title-derived, it is offensive, so keeping it "because it was
// served" would keep the offence. The exception lives in three places that
// all call `slugIsOffensiveForJob`: this repair, `mayReplacePublishedSlug`
// (published-slug-stability.mjs) and `registryPinnedLocaleSlug` (the immutable
// registry must not re-pin the offensive slug).
//
// Fallback is the employer's own title and slug (source language): the page
// shows the original title, never an invented one. The offensive slug goes to
// `previousSlugsByLocale`, so it answers with one 301 to the new slug; the new
// slug leaves `previousSlugs` (`cleanPreviousSlugsPerLocale`), so there is
// neither a 404 nor a chain nor a self-redirect.

const offensiveRepairStats = { records: 0, slugs: 0, titles: 0 };

export function getOffensiveRepairStats() {
  return { ...offensiveRepairStats };
}

export function resetOffensiveRepairStats() {
  offensiveRepairStats.records = 0;
  offensiveRepairStats.slugs = 0;
  offensiveRepairStats.titles = 0;
}

/** `offensive_repair: N records, M slugs` (the line assemble-jobs prints). */
export function formatOffensiveRepairLog(stats = offensiveRepairStats) {
  return `offensive_repair: ${stats.records} records, ${stats.slugs} slugs`;
}

function offensiveSourceText(job) {
  const out = [job?.title];
  const sourceLang = job?.sourceLang;
  if (sourceLang && job?.titleByLocale && typeof job.titleByLocale === 'object') {
    out.push(job.titleByLocale[sourceLang]);
  }
  return out.filter(Boolean).join(' ');
}

/**
 * Does `slug` (the slug of `locale`) carry an offensive term the employer's
 * own title does not? Source-locale slugs are never judged: they spell the
 * employer's words.
 *
 * @param {string} slug
 * @param {string} locale
 * @param {object} job
 * @returns {boolean}
 */
export function slugIsOffensiveForJob(slug, locale, job) {
  const value = String(slug || '').trim();
  if (!value || !job || typeof job !== 'object') return false;
  if (locale && job.sourceLang && locale === job.sourceLang) return false;
  return introducesOffensiveTerm(value, locale, offensiveSourceText(job));
}

/**
 * `locale|slug` -> ids of the jobs that own it (current slug or redirect), for
 * the collision check of the repair below.
 *
 * @param {object[]} jobs
 * @returns {Map<string, Set<string>>}
 */
export function buildLocaleSlugClaims(jobs) {
  const claims = new Map();
  const add = (locale, slug, owner) => {
    const value = String(slug || '').trim();
    if (!value) return;
    const key = `${locale}|${value}`;
    if (!claims.has(key)) claims.set(key, new Set());
    claims.get(key).add(owner);
  };
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || typeof job !== 'object') continue;
    const owner = String(job.id || job.slug || '');
    add('it', job.slug, owner);
    for (const locale of DEFAULT_LOCALES) {
      add(locale, job.slugByLocale?.[locale], owner);
      const previous = job.previousSlugsByLocale?.[locale];
      if (Array.isArray(previous)) for (const slug of previous) add(locale, slug, owner);
    }
  }
  return claims;
}

function claimedByAnotherJob(claims, locale, slug, owner) {
  if (!claims) return false;
  const owners = claims.get(`${locale}|${slug}`);
  if (!owners) return false;
  for (const id of owners) if (id !== owner) return true;
  return false;
}

/**
 * First slug of `base`, `base-<sha1(owner)[0:8]>`, `-[0:12]`, `-[0:16]`, then
 * `base-<hash16>-2`, `-3`, ... that no other job owns in `locale`. Deterministic
 * (same inputs, same slug) and it always ends: the claims are finite. It never
 * returns an occupied candidate.
 */
export function firstFreeLocaleSlug(claims, locale, base, owner) {
  const hash = createHash('sha1').update(String(owner)).digest('hex');
  const free = (candidate) => !claimedByAnotherJob(claims, locale, candidate, owner);
  for (const n of [8, 12, 16]) {
    const candidate = appendSlugDisambiguator(base, hash.slice(0, n));
    if (free(candidate)) return candidate;
  }
  for (let counter = 2; ; counter += 1) {
    const candidate = appendSlugDisambiguator(base, `${hash.slice(0, 16)}-${counter}`);
    if (free(candidate)) return candidate;
  }
}

function resolveOffensiveSourceLang(job, hint) {
  const known = (value) => (DEFAULT_LOCALES.includes(value) ? value : '');
  return known(hint) || known(pinnedTitleSourceLang(job)) || known(job?.sourceLang)
    || detectLang(String(job?.title || ''), 'it');
}

/**
 * Repair the offensive machine translations of one job, in place.
 *
 * @param {object} job
 * @param {{ sourceLang?: string, claims?: Map<string, Set<string>>, count?: boolean, preferSourceSlug?: boolean }} [opts]
 *   `claims` (buildLocaleSlugClaims) makes a new slug avoid another job's route
 * @returns {{ titles: number, slugs: number }} locale slots repaired
 */
export function repairOffensiveJobLocales(job, { sourceLang, claims, count = true, preferSourceSlug = false } = {}) {
  const result = { titles: 0, slugs: 0 };
  if (!job || typeof job !== 'object') return result;
  const titles = job.titleByLocale && typeof job.titleByLocale === 'object' ? job.titleByLocale : null;
  const slugs = job.slugByLocale && typeof job.slugByLocale === 'object' ? job.slugByLocale : null;
  if (!titles && !slugs) return result;

  const src = resolveOffensiveSourceLang(job, sourceLang);
  const sourceTitle = String(job.originalTitle || job.title || titles?.[src] || '').trim();
  const sourceText = jobOffensiveSourceTitle({ ...job, sourceLang: src });
  const sourceSlug = String(slugs?.[src] || '').trim();
  const owner = String(job.id || job.slug || '');
  const company = String(job.company || '').trim();
  const location = String(job.addressLocality || job.location || '').trim();
  const disambiguator = String(job.slugDisambiguator || '').trim();

  for (const locale of DEFAULT_LOCALES) {
    const title = String(titles?.[locale] || '').trim();
    const slug = String(slugs?.[locale] || '').trim();
    const titleBad = Boolean(title) && sourceTitle && introducesOffensiveTerm(title, locale, sourceText);
    const slugBad = Boolean(slug) && introducesOffensiveTerm(slug, locale, sourceText);
    if (!titleBad && !slugBad) continue;

    if (titleBad) {
      // Source-language title until a clean translation exists; the retranslation
      // queue retries, and every translation writer drops an offensive result.
      titles[locale] = sourceTitle;
      job.needsRetranslation = true;
      result.titles += 1;
    }
    if (!slugs) continue;

    const currentTitle = String(titles?.[locale] || '').trim();
    const fromTitle = () => {
      const base = slugifyLocalizedLabel([currentTitle, company, location].filter(Boolean).join(' '));
      return disambiguator ? appendSlugDisambiguator(truncateSlugAtWordBoundary(base, 120), disambiguator) : base;
    };
    const clean = (candidate) => Boolean(candidate)
      && !introducesOffensiveTerm(candidate, locale, sourceText);
    let next = '';
    if (!preferSourceSlug && !titleBad && clean(fromTitle())) next = fromTitle();
    else if (clean(sourceSlug)) next = sourceSlug;
    else if (clean(fromTitle())) next = fromTitle();
    if (!next) continue;

    if (claimedByAnotherJob(claims, locale, next, owner)) {
      next = firstFreeLocaleSlug(claims, locale, next, owner);
    }
    if (next === slug) continue;

    addPreviousSlugForLocale(job, locale, slug, DEFAULT_PREV_SLUG_CAP, 'offensive_repair');
    slugs[locale] = next;
    if (locale === 'it' && String(job.slug || '').trim() === slug) job.slug = next;
    if (claims) {
      const key = `${locale}|${next}`;
      if (!claims.has(key)) claims.set(key, new Set());
      claims.get(key).add(owner);
    }
    result.slugs += 1;
  }

  if (result.titles + result.slugs > 0) {
    cleanPreviousSlugsPerLocale(job);
    if (count) {
      offensiveRepairStats.records += 1;
      offensiveRepairStats.slugs += result.slugs;
      offensiveRepairStats.titles += result.titles;
    }
  }
  return result;
}

/**
 * The shared guard against `[object Object]`, `undefined` and `NaN` printed
 * where a word should be (lib/placeholder-artifact.mjs), applied to what a
 * crawler slice is about to persist. A broken text takes the previous good
 * value of the same field, else loses the artifact (a description made of
 * nothing else becomes empty); a broken slug is replaced and stays in
 * previousSlugs (301). A title made of nothing else takes another name the
 * record already has; with none, the posting is left out of this write, or
 * stays as it is online when the previous run already had it.
 *
 * @param {object[]} jobs repaired (and, for a nameless posting, spliced) in place
 * @param {object[]} [previousJobs] the previous run's rows, matched by id or url
 * @returns {{ fields: number, slugs: number, withheld: number }}
 */
export function repairPlaceholderArtifactsInPlace(jobs, previousJobs = []) {
  const total = { fields: 0, slugs: 0, withheld: 0 };
  if (!Array.isArray(jobs)) return total;
  const previousByKey = new Map();
  for (const row of Array.isArray(previousJobs) ? previousJobs : []) {
    for (const key of [row?.url, row?.id]) if (key) previousByKey.set(key, row);
  }
  let claims = null;
  const previousFor = (job) => previousByKey.get(job?.id) || previousByKey.get(job?.url) || null;
  const nameless = new Set();
  // A title must still name something: «(m/w/d)» or «80%» left behind does not.
  const isName = (title) => typeof title === 'string' && /\p{L}{3}/u.test(title)
    && !textHasPlaceholderArtifact(title);

  for (const job of jobs) {
    if (!job || typeof job !== 'object') continue;
    const previous = previousFor(job);
    const fix = (holder, key, fallback, prose = false) => {
      const value = holder?.[key];
      if (!textHasPlaceholderArtifact(value, { prose })) return;
      const usable = typeof fallback === 'string' && fallback && !textHasPlaceholderArtifact(fallback, { prose });
      let next = usable ? fallback : stripPlaceholderArtifacts(value, { prose });
      if (!/[\p{L}\p{N}]/u.test(next)) next = '';
      if (next === value) return;
      holder[key] = next;
      total.fields += 1;
    };
    if (textHasPlaceholderArtifact(job.title)) {
      const title = [
        previous?.title,
        stripPlaceholderArtifacts(job.title),
        job.titleByLocale?.[job.sourceLang],
        previous?.titleByLocale?.[job.sourceLang],
        ...DEFAULT_LOCALES.map((locale) => job.titleByLocale?.[locale]),
        job.sourceTitle,
        titleFromPostingUrl(job.url),
      ].find(isName);
      if (!title) {
        nameless.add(job);
        continue;
      }
      job.title = title;
      total.fields += 1;
    }
    fix(job, 'location', previous?.location);
    fix(job, 'addressLocality', previous?.addressLocality);
    fix(job, 'description', previous?.description, true);
    for (const locale of DEFAULT_LOCALES) {
      const localized = job.titleByLocale?.[locale];
      if (textHasPlaceholderArtifact(localized)) {
        const next = [previous?.titleByLocale?.[locale], stripPlaceholderArtifacts(localized)].find(isName)
          || (locale === job.sourceLang ? job.title : '');
        // Without one the translation step fills the locale again.
        if (next) job.titleByLocale[locale] = next;
        else delete job.titleByLocale[locale];
        total.fields += 1;
      }
      fix(job.descriptionByLocale, locale, previous?.descriptionByLocale?.[locale], true);
    }

    const slugs = job.slugByLocale && typeof job.slugByLocale === 'object' ? job.slugByLocale : {};
    const broken = DEFAULT_LOCALES.filter((locale) => slugHasPlaceholderArtifact(slugs[locale], job));
    const masterBroken = slugHasPlaceholderArtifact(job.slug, job);
    if (broken.length === 0 && !masterBroken) continue;

    claims ||= buildLocaleSlugClaims(jobs);
    const owner = String(job.id || job.slug || '');
    const replacement = (locale, fallback) => {
      if (fallback && !slugHasPlaceholderArtifact(fallback, job)
        && !claimedByAnotherJob(claims, locale, fallback, owner)) return fallback;
      const base = slugifyLocalizedLabel(
        [job.titleByLocale?.[locale] || job.title, job.company, job.addressLocality || job.location]
          .map((part) => stripPlaceholderArtifacts(part)).filter(Boolean).join(' '),
      );
      const disambiguator = String(job.slugDisambiguator || '').trim();
      const next = disambiguator ? appendSlugDisambiguator(truncateSlugAtWordBoundary(base, 120), disambiguator) : base;
      if (!next || slugHasPlaceholderArtifact(next, job)) return '';
      return claimedByAnotherJob(claims, locale, next, owner) ? firstFreeLocaleSlug(claims, locale, next, owner) : next;
    };
    const master = String(job.slug || '');
    for (const locale of broken) {
      const old = slugs[locale];
      const next = replacement(locale, previous?.slugByLocale?.[locale]);
      if (!next) continue;
      addPreviousSlugForLocale(job, locale, old, DEFAULT_PREV_SLUG_CAP, 'placeholder_artifact');
      slugs[locale] = next;
      if (locale === 'it' && master === old) job.slug = next;
      total.slugs += 1;
    }
    if (slugHasPlaceholderArtifact(job.slug, job)) {
      const next = slugs.it && !slugHasPlaceholderArtifact(slugs.it, job) ? slugs.it : replacement('it', previous?.slug);
      if (next) {
        addPreviousSlugForLocale(job, 'it', job.slug, DEFAULT_PREV_SLUG_CAP, 'placeholder_artifact');
        job.slug = next;
        total.slugs += 1;
      }
    }
    cleanPreviousSlugsPerLocale(job);
  }

  for (let index = jobs.length - 1; index >= 0; index -= 1) {
    const job = jobs[index];
    if (!nameless.has(job)) continue;
    const online = previousFor(job);
    if (online) jobs[index] = online;
    else jobs.splice(index, 1);
    total.withheld += 1;
    console.warn(
      `  🚫 no usable title, only a program value: ${online ? 'kept as already online' : 'not published this run'} `
        + `(${job.url || job.id})`,
    );
  }
  return total;
}

/**
 * @param {object[]} jobs
 * @returns {{ records: number, slugs: number, titles: number }}
 */
export function repairOffensiveJobsInPlace(jobs, options = {}) {
  const total = { records: 0, slugs: 0, titles: 0 };
  if (!Array.isArray(jobs) || jobs.length === 0) return total;
  const claims = buildLocaleSlugClaims(jobs);
  for (const job of jobs) {
    const r = repairOffensiveJobLocales(job, { ...options, claims });
    if (r.titles + r.slugs > 0) {
      total.records += 1;
      total.slugs += r.slugs;
      total.titles += r.titles;
    }
  }
  return total;
}

/**
 * Detect slugs that were replaced or removed from a job and capture them into
 * previousSlugsByLocale for SEO redirect/bridge-page continuity.
 *
 * Now locale-aware: each lost slug is stored under the specific locale it
 * belonged to, so bridge pages are generated under the correct locale prefix.
 *
 * @param {Object} job               – The job AFTER changes (mutated in place).
 * @param {Object} prevSlugByLocale  – slugByLocale snapshot BEFORE changes.
 * @param {string} prevSlug          – Canonical slug BEFORE changes.
 * @param {number} cap               – Max previousSlugs entries per locale (default 20).
 * @returns {string[]} Newly captured lost slugs (may be empty).
 */
export function captureLostSlugs(job, prevSlugByLocale = {}, prevSlug = '', cap = DEFAULT_PREV_SLUG_CAP) {
  const lost = [];

  // A renamed master loses its Italian route and can also retire an emitted
  // EN/DE/FR canonical fallback or compatibility bridge. Capture only the
  // locales where the prior master route disappeared from the new descriptor;
  // an explicit locale that still equals the old master keeps that exact URL.
  const previousMasterSlug = normalizeSpace(prevSlug || '');
  const currentMasterSlug = normalizeSpace(job.slug || '');
  if (previousMasterSlug && previousMasterSlug !== currentMasterSlug) {
    lost.push(previousMasterSlug);
    addPreviousSlugForLocale(job, 'it', previousMasterSlug, cap, 'captureLostSlugs/master-rename');

    const previousMasterRoutes = { slug: previousMasterSlug, slugByLocale: prevSlugByLocale || {} };
    for (const locale of ['en', 'de', 'fr']) {
      const wasEmitted = activeJobEmittedRouteSlugsForLocale(previousMasterRoutes, locale)
        .some((route) => route.slug === previousMasterSlug);
      const remainsEmitted = activeJobEmittedRouteSlugsForLocale(job, locale)
        .some((route) => route.slug === previousMasterSlug);
      if (wasEmitted && !remainsEmitted) {
        addPreviousSlugForLocale(job, locale, previousMasterSlug, cap, 'captureLostSlugs/master-rename');
      }
    }
  }

  // Per-locale slug changes
  for (const locale of LOCALES) {
    const oldSlug = normalizeSpace(prevSlugByLocale[locale] || '');
    const newSlug = normalizeSpace((job.slugByLocale || {})[locale] || '');
    if (oldSlug && oldSlug !== newSlug) {
      lost.push(oldSlug);
      addPreviousSlugForLocale(job, locale, oldSlug, cap, 'captureLostSlugs/locale-rename');
    }
  }

  if (lost.length === 0) return [];

  // Per-locale safety: cleanPreviousSlugsPerLocale only removes a previousSlug
  // if it matches the SAME locale's active slug (not cross-locale).
  cleanPreviousSlugsPerLocale(job);

  return lost;
}

/**
 * Replace one active slug through the shared history-preserving boundary.
 *
 * A normal replacement retires an indexed URL, so its former value is
 * captured immediately. Callers handling a known duplicate may opt out only
 * when that old value remains active on the collision keeper and therefore
 * must not become a redirect for both identities.
 */
export function replaceActiveSlug(job, nextSlug, {
  locale = null,
  capturePrevious = true,
} = {}) {
  if (!job) return false;
  const normalizedNext = normalizeSpace(String(nextSlug || ''));
  if (!normalizedNext) return false;

  const beforeSlug = normalizeSpace(String(job.slug || ''));
  const beforeSlugByLocale = { ...(job.slugByLocale || {}) };
  const current = locale
    ? normalizeSpace(String(job.slugByLocale?.[locale] || ''))
    : beforeSlug;
  if (current === normalizedNext) return false;

  if (locale) {
    if (!job.slugByLocale || typeof job.slugByLocale !== 'object') job.slugByLocale = {};
    job.slugByLocale[locale] = normalizedNext;
  } else {
    job.slug = normalizedNext;
  }

  if (capturePrevious) captureLostSlugs(job, beforeSlugByLocale, beforeSlug);
  return true;
}

// ── previousSlugsByLocale helpers ─────────────────────────────────────────
// These helpers abstract locale-aware slug history so bridge pages are
// generated under the correct locale prefix (e.g. /fr/trouver-emploi-tessin/old-slug)
// instead of blindly across all locales.

/** Remove locale-history keys that cannot represent a redirect route. */
export function pruneEmptyPreviousSlugLocaleBuckets(job) {
  const locales = job?.previousSlugsByLocale;
  if (!locales || typeof locales !== 'object') return 0;

  let pruned = 0;
  for (const [locale, slugs] of Object.entries(locales)) {
    if (!Array.isArray(slugs) || slugs.length > 0) continue;
    delete locales[locale];
    pruned++;
  }
  if (Object.keys(locales).length === 0) {
    delete job.previousSlugsByLocale;
    // An already-empty container has no locale key to count, but deleting it
    // is still a material cleanup that the caller must persist.
    if (pruned === 0) pruned = 1;
  }
  return pruned;
}

/**
 * Record a previous slug for a specific locale.
 * Writes to `job.previousSlugsByLocale[locale]` AND keeps legacy
 * `job.previousSlugs` in sync (union of all locale entries) for
 * backward compatibility with consumers not yet migrated. Callers merging
 * already locale-attributed archive evidence may opt out of that flattening;
 * the locale buckets remain authoritative for those routes.
 */
export function addPreviousSlugForLocale(
  job,
  locale,
  slug,
  cap = DEFAULT_PREV_SLUG_CAP,
  _source = 'addPreviousSlugForLocale',
  { syncLegacy = true, legacyCap } = {},
) {
  if (!slug || !locale) return;
  const norm = normalizeSpace(String(slug));
  if (!norm) return;

  // Write to locale-aware field
  if (!job.previousSlugsByLocale || typeof job.previousSlugsByLocale !== 'object') {
    job.previousSlugsByLocale = {};
  }
  if (!Array.isArray(job.previousSlugsByLocale[locale])) {
    job.previousSlugsByLocale[locale] = [];
  }
  let captured = false;
  if (!job.previousSlugsByLocale[locale].includes(norm)) {
    job.previousSlugsByLocale[locale].push(norm);
    captured = true;
  }
  // Cap per-locale
  let trimmed = 0;
  if (job.previousSlugsByLocale[locale].length > cap) {
    trimmed = job.previousSlugsByLocale[locale].length - cap;
    job.previousSlugsByLocale[locale] = job.previousSlugsByLocale[locale].slice(-cap);
  }

  if (captured) {
    recordSlugMutation({
      jobId: job.id, locale, slug: norm, action: 'capture',
      source: `dedicated-crawler-common.${_source}`,
    });
  }
  if (trimmed > 0) {
    recordSlugMutation({
      jobId: job.id, locale, slug: '<oldest>', action: 'cap-trim',
      source: `dedicated-crawler-common.${_source}`,
      reason: `cap=${cap}, trimmed=${trimmed}`,
    });
  }

  // Sync legacy flat array unless the caller is carrying evidence whose
  // locale provenance must remain precise.
  if (syncLegacy) syncLegacyPreviousSlugs(job, cap, legacyCap);
}

/**
 * Assign a title-derived slug to `job.slugByLocale[locale]` through the
 * published-slug stability gate (scripts/lib/published-slug-stability.mjs).
 *
 * For the per-source writers (`update-*-jobs.mjs`, repair scripts) that derive
 * a slug from the current title: a slug that was already served stays
 * canonical, so a re-translated or rewritten title no longer moves the URL.
 * An empty slot, a never-served slug, or a slug that lost the job's company
 * and location can still be replaced; the replaced slug is then journaled in
 * `previousSlugsByLocale` so its redirect survives.
 *
 * `identity` defaults to the job's own company and location. An empty slot
 * served the master slug (`opts.emptySlotServed`): that slug is then the one
 * the guard protects and journals.
 *
 * @param {object} job
 * @param {string} locale
 * @param {string} nextSlug - the title-derived candidate
 * @param {{ company?: string, location?: string }} [identity]
 * @param {{ cap?: number, source?: string, justReleased?: boolean, emptySlotServed?: string }} [opts]
 * @returns {boolean} true when the slot now holds a different slug than before
 */
export function assignTitleSlugGuarded(
  job,
  locale,
  nextSlug,
  identity,
  { cap = DEFAULT_PREV_SLUG_CAP, source = 'assignTitleSlugGuarded', justReleased = false, emptySlotServed = '' } = {},
) {
  const next = String(nextSlug ?? '').trim();
  if (!job || typeof job !== 'object' || !locale || !next) return false;
  if (!job.slugByLocale || typeof job.slugByLocale !== 'object') job.slugByLocale = {};
  const current = String(job.slugByLocale[locale] ?? '').trim() || String(emptySlotServed ?? '').trim();
  if (current === next) return false;
  const who = identity || {
    company: job.company || '',
    location: job.addressLocality || job.location || '',
  };
  if (current && !mayReplacePublishedSlug(current, who, { job, locale, justReleased })) return false;
  if (current) addPreviousSlugForLocale(job, locale, current, cap, source);
  job.slugByLocale[locale] = next;
  return true;
}

/**
 * Preserve a previous slug whose locale provenance is unknown.
 *
 * Locale-aware bridge generation intentionally treats a flat-only slug as a
 * route under every locale prefix. Remove the value from locale buckets first
 * (locale-aware entries take precedence) and keep it in the wider legacy
 * union without silently evicting another indexed route.
 */
export function promotePreviousSlugToLegacy(
  job,
  slug,
  cap = LEGACY_PREV_SLUGS_CAP,
  _source = 'promotePreviousSlugToLegacy',
) {
  if (!job || !slug) return false;
  const norm = normalizeSpace(String(slug));
  if (!norm) return false;

  if (job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object') {
    for (const locale of LOCALES) {
      const bucket = job.previousSlugsByLocale[locale];
      if (!Array.isArray(bucket)) continue;
      job.previousSlugsByLocale[locale] = bucket.filter((entry) => entry !== norm);
      if (job.previousSlugsByLocale[locale].length === 0) delete job.previousSlugsByLocale[locale];
    }
  }

  const flat = new Set(Array.isArray(job.previousSlugs) ? job.previousSlugs : []);
  const added = !flat.has(norm);
  flat.add(norm);
  if (flat.size > cap) {
    throw new LegacyRouteCapError(`Cannot preserve ${flat.size} legacy routes for ${job.id}; cap is ${cap}`);
  }
  job.previousSlugs = [...flat];
  if (added) {
    recordSlugMutation({
      jobId: job.id,
      locale: 'legacy',
      slug: norm,
      action: 'capture',
      source: `dedicated-crawler-common.${_source}`,
      reason: 'locale-provenance-unknown',
    });
  }
  return added;
}

/**
 * Put `slug` back in the flat-only form, which serves it under every locale
 * (`getPreviousSlugsForLocale`): out of every locale bucket, into the flat
 * array. For a writer that holds proof the route was served that way. Unlike
 * `promotePreviousSlugToLegacy` it has no cap: it can neither throw nor evict
 * another served route.
 *
 * @param {object} job mutated in place
 * @param {string} slug
 * @param {string} [source] caller tag for the journal
 */
export function restoreFlatOnlyRoute(job, slug, source = 'restoreFlatOnlyRoute') {
  if (!job || !slug) return;
  for (const locale of LOCALES) {
    const bucket = job.previousSlugsByLocale?.[locale];
    if (!Array.isArray(bucket) || !bucket.includes(slug)) continue;
    job.previousSlugsByLocale[locale] = bucket.filter((entry) => entry !== slug);
  }
  pruneEmptyPreviousSlugLocaleBuckets(job);
  if (!Array.isArray(job.previousSlugs)) job.previousSlugs = [];
  if (!job.previousSlugs.includes(slug)) job.previousSlugs.push(slug);
  recordSlugMutation({
    jobId: job.id || '<unkeyed>', locale: null, slug, action: 'restore',
    source: `dedicated-crawler-common.${source}`,
    reason: 'flat-only-route-served-on-every-locale',
  });
}

/**
 * Re-instate `slug` as the ACTIVE slug for `locale`, journaling the move.
 *
 * The authorized way to write `job.slugByLocale[locale]` from outside this
 * module. It exists for one specific, recurring situation (issue #5157): a
 * merge or crawl left the locale slot EMPTY while a perfectly good slug was
 * serving it a moment ago. Blanking an active slug is never the right answer
 * — it retires an URL Google has already indexed and gives the redirect
 * machinery no target to point at — so the correct repair is to keep serving
 * the slug that was there.
 *
 * Unlike `addPreviousSlugForLocale` (which banks a RETIRED slug into history)
 * this puts a slug back on the LIVE field, so it is journaled as `restore`
 * rather than `capture`. Callers get attribution for free instead of writing
 * the field directly and leaving no trace.
 *
 * @param {object} job     mutated in place
 * @param {string} locale
 * @param {string} slug    the slug to re-instate
 * @param {string} [source] caller tag for the journal
 * @returns {boolean} true when the active slug actually changed
 */
export function restoreLocaleSlug(job, locale, slug, source = 'restoreLocaleSlug') {
  if (!job || !locale) return false;
  const norm = normalizeSpace(String(slug || ''));
  if (!norm) return false;

  if (!job.slugByLocale || typeof job.slugByLocale !== 'object') job.slugByLocale = {};
  if (normalizeSpace(String(job.slugByLocale[locale] || '')) === norm) return false;

  job.slugByLocale[locale] = norm;
  recordSlugMutation({
    jobId: job.id, locale, slug: norm, action: 'restore',
    source: `dedicated-crawler-common.${source}`,
    reason: 'active-slug-would-have-been-blanked',
  });
  return true;
}

/**
 * Replace a known active locale slug after source-backed ownership checks.
 *
 * Unlike `restoreLocaleSlug`, this operation intentionally replaces a
 * non-empty active value. Callers must prove that `expectedSlug` still owns
 * the slot, choose the exact locale, and provide the source that authorized
 * the replacement. This boundary archives the outgoing value in that locale
 * before writing the active field and journals the synchronization. It is
 * owned by dedicated-crawler-common so slice writers cannot grow unjournaled
 * direct writes when they align to an already-served URL.
 *
 * @param {object} job mutated in place
 * @param {string} locale one of the supported job locales
 * @param {string} expectedSlug exact active value observed by the caller
 * @param {string} slug source-backed replacement
 * @param {string} source explicit caller and evidence tag
 * @param {string} rendererFallbackSlug active renderer route observed by the
 *   caller when the locale has no stored slug; used to validate and archive
 *   master/title fallback routes before replacing the locale slot
 * @returns {boolean} true only when the expected slot was replaced
 */
export function replaceActiveLocaleSlug(job, locale, expectedSlug, slug, source, rendererFallbackSlug = '') {
  const sourceTag = String(source || '').trim();
  if (!job || typeof job !== 'object' || !job.id || !DEFAULT_LOCALES.includes(locale) || !sourceTag) return false;
  const expected = normalizeSpace(String(expectedSlug || ''));
  const next = normalizeSpace(String(slug || ''));
  if (!next) return false;

  const active = normalizeSpace(String(
    job.slugByLocale?.[locale] || (locale === 'it' ? job.slug : '') || rendererFallbackSlug || '',
  ));
  if (active !== expected || active === next) return false;

  if (!job.slugByLocale || typeof job.slugByLocale !== 'object') job.slugByLocale = {};
  // The exact locale serves this bridge. Leave flat-only aliases intact.
  if (active) addPreviousSlugForLocale(job, locale, active, 20, sourceTag, { syncLegacy: false });
  job.slugByLocale[locale] = next;
  recordSlugMutation({
    jobId: job.id,
    locale,
    slug: next,
    action: 'sync',
    source: `dedicated-crawler-common.${sourceTag}`,
    reason: 'source-backed-active-slug-replacement',
  });
  return true;
}

/**
 * Keep the master Italian route in step with an Italian locale replacement.
 * The outgoing master is already captured by the active-locale helper when
 * it equals that slot; a divergent master is captured here before it moves.
 */
export function replaceItalianMasterSlug(job, previousItalianSlug, nextItalianSlug, source = 'replaceItalianMasterSlug') {
  if (!job || typeof job !== 'object') return false;
  const masterSlug = normalizeSpace(String(job.slug || ''));
  const nextSlug = normalizeSpace(String(nextItalianSlug || ''));
  const previousSlug = normalizeSpace(String(previousItalianSlug || ''));
  const sourceTag = String(source || '').trim();
  if (!nextSlug || masterSlug === nextSlug || !sourceTag) return false;

  if (masterSlug && masterSlug !== previousSlug) {
    addPreviousSlugForLocale(job, 'it', masterSlug, 20, sourceTag, { syncLegacy: false });
  }
  job.slug = nextSlug;
  recordSlugMutation({
    jobId: job.id,
    locale: 'it',
    slug: nextSlug,
    action: 'sync',
    source: `dedicated-crawler-common.${sourceTag}`,
    reason: 'italian-master-follows-locale',
  });
  return true;
}

/**
 * Get previous slugs for a specific locale, merging locale-aware and legacy data.
 * Legacy `previousSlugs` entries (without locale context) are included as a
 * fallback — they could belong to any locale.
 */
export function getPreviousSlugsForLocale(job, locale) {
  const perLocale = (job.previousSlugsByLocale && Array.isArray(job.previousSlugsByLocale[locale]))
    ? job.previousSlugsByLocale[locale]
    : [];
  // Legacy: include flat previousSlugs that are NOT in any locale-specific bucket
  // (once migrated, these are entries we couldn't attribute to a locale). Only a
  // supported locale attributes: a stray key (e.g. `es`) serves no route, so it
  // must not take the flat entry away from the four that exist.
  const localeAwareAll = new Set();
  for (const supported of LOCALES) {
    const arr = job.previousSlugsByLocale?.[supported];
    if (Array.isArray(arr)) for (const s of arr) localeAwareAll.add(s);
  }
  const legacy = Array.isArray(job.previousSlugs)
    ? job.previousSlugs.filter(s => !localeAwareAll.has(s))
    : [];

  return [...new Set([...perLocale, ...legacy])];
}

/**
 * Get ALL previous slugs across all locales + legacy. Useful for sitemap
 * generation and bridge slug exclusion sets.
 */
export function getAllPreviousSlugs(job) {
  const all = new Set(Array.isArray(job.previousSlugs) ? job.previousSlugs : []);
  if (job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object') {
    for (const arr of Object.values(job.previousSlugsByLocale)) {
      if (Array.isArray(arr)) for (const s of arr) all.add(s);
    }
  }
  return [...all];
}

/**
 * Is `slug` the master of a record that still serves it as an Italian route?
 * On a live record the renderer bridges a master that differs from the Italian
 * slug. An expired record in that shape has only its history to serve it.
 */
function isLiveItalianMaster(job, slug) {
  if (slug !== normalizeSpace(job.slug || '')) return false;
  const italian = normalizeSpace(job.slugByLocale?.it || '');
  return !job.expiredAt || !italian || italian === slug;
}

/**
 * Would `cleanPreviousSlugsPerLocale()` drop this previous slug from `job`?
 *
 * A locale-attributed entry is redundant when it equals that locale's
 * effective active slug, including the master fallback for a live listing.
 * The master can also already be served under the Italian prefix. A flat
 * candidate can overlap any active locale and is handled separately by the
 * cleaner, which preserves its non-overlapping routes. Writers that carry
 * bridges forward must ask this before adding
 * one: a bridge the cleaner removes on the next pass can never be persisted,
 * so treating it as missing makes the writer non-idempotent (translate-pending
 * run 37723588903: 1065 such bridges kept the scatter parity gate red).
 *
 * @param {object} job job whose ACTIVE slugs decide the verdict
 * @param {string|null} locale bucket the slug is attributed to, null = flat
 * @param {string} slug candidate previous slug
 * @returns {boolean}
 */
export function isSelfCanonicalPreviousSlug(job, locale, slug) {
  const norm = normalizeSpace(String(slug || ''));
  if (!norm || !job || typeof job !== 'object') return false;
  const active = job.slugByLocale && typeof job.slugByLocale === 'object' ? job.slugByLocale : {};
  if (locale === null) {
    return isLiveItalianMaster(job, norm)
      || Object.values(active).some((value) => value && norm === normalizeSpace(String(value)));
  }
  if (!LOCALES.includes(locale)) return false;
  const activeLocale = normalizeSpace(active[locale] || '');
  if (activeLocale === norm) return true;
  // Live job pages use the master when a locale has no explicit slug. The
  // expired archive has no equivalent fallback outside Italian.
  return (locale === 'it' || (!activeLocale && !job.expiredAt))
    && isLiveItalianMaster(job, norm);
}

/**
 * Positions of `locale` bucket entries that can leave the bucket without
 * losing their route, oldest first.
 *
 * An entry may leave only when the flat `previousSlugs` array still carries it
 * and no bucket of any supported locale does: `getPreviousSlugsForLocale` then
 * serves it from the flat fallback under every locale, so the route it had in
 * `locale` is still served. It must also not be the master or an active slug of
 * any locale (it would become a flat-only self bridge) nor self-canonical here.
 */
function evictableBucketPositions(job, locale) {
  const bucket = job.previousSlugsByLocale?.[locale];
  if (!Array.isArray(bucket) || !Array.isArray(job.previousSlugs)) return [];
  const flat = new Set(job.previousSlugs);
  const elsewhere = new Set();
  for (const other of LOCALES) {
    if (other === locale) continue;
    const arr = job.previousSlugsByLocale?.[other];
    if (Array.isArray(arr)) for (const value of arr) elsewhere.add(value);
  }
  const active = new Set();
  const master = normalizeSpace(job.slug || '');
  if (master) active.add(master);
  if (job.slugByLocale && typeof job.slugByLocale === 'object') {
    for (const value of Object.values(job.slugByLocale)) {
      if (value) active.add(normalizeSpace(String(value)));
    }
  }
  const positions = [];
  bucket.forEach((value, index) => {
    if (!flat.has(value) || elsewhere.has(value)) return;
    const norm = normalizeSpace(String(value));
    if (!norm || active.has(norm) || isSelfCanonicalPreviousSlug(job, locale, norm)) return;
    positions.push(index);
  });
  return positions;
}

/**
 * Give a flat-only previous slug a bucket in every locale where it is not the
 * live route. Returns false, writing nothing, when one of them has no room and
 * cannot make any: a single bucket entry ends the flat fallback for all the
 * other locales.
 *
 * A full bucket frees its oldest entries that the flat array still serves (see
 * `evictableBucketPositions`): they stay served from the flat fallback, so no
 * route is lost and the flat array does not grow. Without such an entry the
 * bucket is left untouched. The plan is built before anything is written, so
 * the move is all or nothing.
 */
function materializeFlatOnlyRoute(job, slug) {
  const targets = LOCALES.filter((locale) => !isSelfCanonicalPreviousSlug(job, locale, slug));
  const evictions = [];
  for (const locale of targets) {
    const bucket = job.previousSlugsByLocale?.[locale];
    if (!Array.isArray(bucket) || bucket.includes(slug) || bucket.length < DEFAULT_PREV_SLUG_CAP) continue;
    // Leave exactly one free place, also for a bucket that overflowed the cap.
    const needed = bucket.length - (DEFAULT_PREV_SLUG_CAP - 1);
    const positions = evictableBucketPositions(job, locale);
    if (positions.length < needed) return false;
    evictions.push({ locale, positions: positions.slice(0, needed) });
  }
  for (const { locale, positions } of evictions) {
    const bucket = job.previousSlugsByLocale[locale];
    const drop = new Set(positions);
    for (const index of positions) {
      recordSlugMutation({
        jobId: job.id, locale, slug: normalizeSpace(String(bucket[index])), action: 'drop',
        source: 'dedicated-crawler-common.cleanPreviousSlugsPerLocale/materialize-flat',
        reason: 'full-bucket-entry-kept-by-flat-fallback',
      });
    }
    job.previousSlugsByLocale[locale] = bucket.filter((_, index) => !drop.has(index));
  }
  for (const locale of targets) {
    addPreviousSlugForLocale(job, locale, slug, DEFAULT_PREV_SLUG_CAP,
      'cleanPreviousSlugsPerLocale/materialize-flat', { syncLegacy: false });
  }
  return true;
}

/**
 * Per-locale safety net: for each locale, strip previousSlugsByLocale entries
 * that match that locale's effective active slug. Cross-locale matches are
 * preserved (e.g. old FR slug that matches current DE slug → keep for FR bridge).
 * A master fallback becomes a historical en/de/fr route when that locale
 * gets its own slug. Also cleans legacy flat
 * previousSlugs by removing entries that match the master slug or any locale
 * slug that has no locale-aware bucket.
 *
 * Such a flat-only entry is served under all four locales, while being the
 * active slug makes it a self-redirect only where it IS active. Before it
 * leaves the flat array it is written into the buckets of the other locales.
 * When one of those buckets is full, it frees a place only with an entry the
 * flat fallback keeps serving; with none the entry stays flat, untouched. The
 * move is all or nothing and never loses a served route.
 */
export function cleanPreviousSlugsPerLocale(job) {
  // Read before the bucket pass: a flat value that mirrors a bucket is served
  // by that bucket alone, even if the pass below empties it. Membership is on
  // the stored value, as in getPreviousSlugsForLocale: a bucket value that only
  // looks alike once normalized leaves the flat entry flat-only. With an
  // identical bucket value the reader gives the slug to that locale alone, so
  // materializing it when that bucket empties would create routes never served
  // (fleet measure: 383 on 116 records, none served before the cleanup).
  const bucketedOnEntry = new Set(
    Object.values(job.previousSlugsByLocale || {})
      .flatMap((arr) => (Array.isArray(arr) ? arr : [])),
  );

  // Clean locale-aware entries: per-locale comparison only
  if (job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object') {
    for (const locale of LOCALES) {
      const arr = job.previousSlugsByLocale[locale];
      if (!Array.isArray(arr) || arr.length === 0) continue;
      const activeSlug = normalizeSpace((job.slugByLocale || {})[locale] || '');
      const cleaned = arr.filter(s => {
        const norm = normalizeSpace(String(s));
        if (!isSelfCanonicalPreviousSlug(job, locale, norm)) return true;
        recordSlugMutation({
          jobId: job.id, locale, slug: norm, action: 'drop',
          source: 'dedicated-crawler-common.cleanPreviousSlugsPerLocale',
          reason: norm === activeSlug ? 'matches-active-locale' : 'matches-master',
        });
        return false;
      });
      if (cleaned.length === 0) {
        delete job.previousSlugsByLocale[locale];
      } else {
        job.previousSlugsByLocale[locale] = cleaned;
      }
    }
    // Remove empty object
    if (Object.keys(job.previousSlugsByLocale).length === 0) {
      delete job.previousSlugsByLocale;
    }
  }

  // Also clean legacy flat array: remove entries that match master slug
  // or any active locale slug (the old behavior for unattributed entries)
  if (Array.isArray(job.previousSlugs)) {
    const masterSlug = normalizeSpace(job.slug || '');
    const activeSet = new Set();
    if (masterSlug) activeSet.add(masterSlug);
    if (job.slugByLocale && typeof job.slugByLocale === 'object') {
      for (const s of Object.values(job.slugByLocale)) {
        if (s) activeSet.add(normalizeSpace(String(s)));
      }
    }
    // Keep entries that are in a locale-aware bucket (they're managed per-locale)
    // or that don't match any active slug
    const localeAwareAll = new Set();
    if (job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object') {
      for (const arr of Object.values(job.previousSlugsByLocale)) {
        if (Array.isArray(arr)) for (const s of arr) localeAwareAll.add(s);
      }
    }
    job.previousSlugs = job.previousSlugs.filter(s => {
      const norm = normalizeSpace(String(s));
      // If it's in a locale bucket, keep it (locale cleaning already handled it)
      if (localeAwareAll.has(s)) return true;
      // Otherwise apply the old global cleanup: remove if matches any active slug
      if (activeSet.has(norm)) {
        if (!bucketedOnEntry.has(s) && !materializeFlatOnlyRoute(job, norm)) return true;
        recordSlugMutation({
          jobId: job.id, locale: null, slug: norm, action: 'drop',
          source: 'dedicated-crawler-common.cleanPreviousSlugsPerLocale/flat',
          reason: 'matches-active-any-locale',
        });
        return false;
      }
      return true;
    });
    if (job.previousSlugs.length === 0) delete job.previousSlugs;
  }
}

/**
 * Rebuild the legacy flat `previousSlugs` array as the union of all
 * `previousSlugsByLocale` entries PLUS any existing legacy entries
 * that haven't been attributed to a locale yet.
 * This keeps backward compatibility for consumers that still read the flat array.
 *
 * Cap sizing (issue #3630, recidiva of #3587): `cap` here is the PER-LOCALE
 * cap (default 20) passed through from addPreviousSlugForLocale, but `union`
 * above is a union across up to LOCALES.length independent per-locale
 * buckets PLUS pre-existing legacy entries — not a single bucket. Capping
 * that union at the single-locale value meant the flat array collapsed to
 * `cap` entries the instant ANY per-locale capture fired, discarding
 * everything beyond the newest 20 in one shot regardless of how many
 * distinct locale buckets or legacy entries were actually behind it
 * (observed: coop-ticino job company-de3q6m dropped previousSlugs from 240
 * to 20 in a single "Regenerate locale slugs" commit even though
 * previousSlugsByLocale only grew by 1-2 entries). The flat array's own cap
 * must scale with the number of locale buckets it unions, so it only trims
 * once genuinely stale beyond what any single locale could account for.
 */
function syncLegacyPreviousSlugs(job, cap = DEFAULT_PREV_SLUG_CAP, legacyCapOverride) {
  const legacyCap = Number.isSafeInteger(legacyCapOverride) && legacyCapOverride >= 1
    ? legacyCapOverride
    : cap * LOCALES.length;
  const all = new Set();
  // Preserve existing legacy entries FIRST (pre-migration or unattributed) so
  // they occupy the front of the union. Locale-aware entries are added
  // SECOND, below — that's where a slug freshly captured by THIS call lands
  // (addPreviousSlugForLocale pushes to the end of the per-locale array
  // before calling this function). capSlugArray below caps by keeping the
  // TAIL of the union (newest), so this ordering matters: swapping it (as an
  // earlier version of this fix did) put freshly-captured slugs at the
  // FRONT and the cap dropped them instead of the stale legacy entries —
  // the exact inversion issue #3377 was filed against, just relocated.
  if (Array.isArray(job.previousSlugs)) {
    for (const s of job.previousSlugs) all.add(s);
  }
  // Include locale-aware entries (may re-add slugs already present above;
  // Set dedup keeps the FIRST-seen position, so a slug already counted from
  // the legacy array above is not moved to the tail by this pass).
  if (job.previousSlugsByLocale && typeof job.previousSlugsByLocale === 'object') {
    for (const arr of Object.values(job.previousSlugsByLocale)) {
      if (Array.isArray(arr)) for (const s of arr) all.add(s);
    }
  }
  if (all.size === 0) {
    delete job.previousSlugs;
  } else {
    const union = [...all];
    job.previousSlugs = capSlugArray(union, legacyCap, {
      jobId: job.id, source: 'dedicated-crawler-common.syncLegacyPreviousSlugs',
    });
  }
}

/**
 * Merge two previousSlugsByLocale objects. Used by preferJob and dedup merges.
 */
function mergePreviousSlugsByLocale(a, b, jobId = null, source = 'mergePreviousSlugsByLocale') {
  if (!a && !b) return undefined;
  const result = {};
  for (const locale of LOCALES) {
    const aArr = (a && Array.isArray(a[locale])) ? a[locale] : [];
    const bArr = (b && Array.isArray(b[locale])) ? b[locale] : [];
    const union = [...new Set([...aArr, ...bArr])];
    const merged = capSlugArray(union, DEFAULT_PREV_SLUG_CAP, {
      jobId, locale, source: `dedicated-crawler-common.${source}`,
    });
    if (merged.length > 0) result[locale] = merged;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function preferJob(a, b) {
  const aScore = qualityScore(a) + (a.featured ? 2 : 0) + ((a.source === 'Company Careers Crawler') ? 1 : 0);
  const bScore = qualityScore(b) + (b.featured ? 2 : 0) + ((b.source === 'Company Careers Crawler') ? 1 : 0);
  if (aScore !== bScore) return aScore > bScore ? a : b;
  const aRecency = recencyTs(a);
  const bRecency = recencyTs(b);
  if (aRecency !== bRecency) return aRecency > bRecency ? a : b;
  const aDesc = (a.description || '').length;
  const bDesc = (b.description || '').length;
  if (aDesc !== bDesc) return aDesc > bDesc ? a : b;
  return a;
}

/**
 * Merge two job records that collided on the same dedup key (fingerprint or
 * heuristic key) before letting preferJob() pick the winner.
 *
 * preferJob() returns ONE of the two objects wholesale — the loser's own
 * previousSlugs / previousSlugsByLocale history (and, if its active slug
 * differs from the winner's, its active slug too) would otherwise be
 * silently discarded with no journal entry (issue #3284: previousSlugs
 * writer regression, 6136 losses/24h — root cause was these bare
 * preferJob() calls inside mergeAndDeduplicate's existing-vs-existing and
 * post-registry dedup passes never merging slug history before dropping
 * the loser).
 *
 * Reuses the existing journal-backed helpers (mergePreviousSlugsByLocale,
 * captureLostSlugs) — no new mechanism.
 */
function mergeDuplicateJobPreservingSlugHistory(a, b) {
  const jobId = a.id || b.id;
  const previousSlugsUnion = [
    ...new Set([
      ...(Array.isArray(a.previousSlugs) ? a.previousSlugs : []),
      ...(Array.isArray(b.previousSlugs) ? b.previousSlugs : []),
    ]),
  ];
  // Flat previousSlugs is the union of TWO colliding records' own flat arrays
  // (each already ~LEGACY_PREV_SLUGS_CAP-bounded), not a single bucket —
  // same class of bug as syncLegacyPreviousSlugs (issue #3630): capping a
  // multi-source union at the single-bucket value discards history the
  // instant two records merge.
  const mergedPreviousSlugs = capSlugArray(previousSlugsUnion, LEGACY_PREV_SLUGS_CAP, {
    jobId, source: 'dedicated-crawler-common.mergeDuplicateJobPreservingSlugHistory',
  });
  const mergedPreviousSlugsByLocale = mergePreviousSlugsByLocale(
    a.previousSlugsByLocale, b.previousSlugsByLocale, jobId, 'mergeDuplicateJobPreservingSlugHistory',
  );

  const chosen = preferJob(a, b);
  if (mergedPreviousSlugs.length > 0) chosen.previousSlugs = mergedPreviousSlugs;
  else delete chosen.previousSlugs;
  if (mergedPreviousSlugsByLocale) chosen.previousSlugsByLocale = mergedPreviousSlugsByLocale;
  else delete chosen.previousSlugsByLocale;
  // A duplicate cannot turn an unverified legacy date into employer evidence.
  // Keep the oldest validated reported tuple independently of quality scoring.
  Object.assign(chosen, mergeSourcePostingDates(a, b));
  // crawledAt = last-seen-live (newest-wins, see pickMergedCrawledAt below):
  // the two colliding records are the SAME posting, so whichever side loses
  // preferJob() must not take the fresher "seen live" proof down with it —
  // quality outranks recency in preferJob, so the winner can carry the
  // STALER timestamp.
  const mergedCrawledAt = pickMergedCrawledAt(a, b);
  if (mergedCrawledAt) chosen.crawledAt = mergedCrawledAt;

  // Whichever side didn't win, its currently-active slug/slugByLocale must
  // not vanish untracked — journal it via the shared capture helper.
  captureLostSlugs(chosen, a.slugByLocale || {}, a.slug || '');
  captureLostSlugs(chosen, b.slugByLocale || {}, b.slug || '');
  return chosen;
}

export function getMergeExclusionReasons(job, qualityCfg) {
  const reasons = [];
  if (!(job?.title && job?.company && job?.location && job?.description)) {
    reasons.push('missing_required_fields');
    return reasons;
  }
  if (isLikelyGenericCareerTitle(job.title)) reasons.push('generic_title');
  // An application container is not an opening (two went online as vacancies
  // in October). Kept out of the jobs here; mergeAndDeduplicate hands the entry
  // to the separate spontaneous-channels data.
  if (isSpontaneousApplicationTitle(job.title, { company: job.company })) reasons.push('spontaneous_application');
  if (!isLikelyJobDetailUrl(job.url || '') && !hasSeedMetaTargetScope(job)) reasons.push('non_detail_url');
  if (/linkedin\.com/i.test(String(job.url || ''))) reasons.push('linkedin_url');
  // #4587: hasSeedMetaTargetScope means the SEED URL was reached via a
  // Switzerland-targeting search term/canton scope — it says nothing about
  // any individual job the seed happens to return. It used to
  // unconditionally suppress the three explicit-foreign checks below, so a
  // country-name-seeded crawler (zurich-insurance-sede-ticino, seeded by
  // locationsearch=Switzerland/Schweiz/Suisse/Svizzera) merged explicitly
  // foreign postings (Köln, Wien, Vorarlberg, Barcelona) into the dataset.
  // isLocationExplicitlyForeign / isExplicitlyOutsideTarget already no-op
  // when the same text also mentions Switzerland, so an EXPLICIT foreign
  // signal is strong enough to exclude regardless of seed trust. Seed scope
  // still rescues the URL-shape check and the ambiguous "no explicit signal
  // either way" cases (non_detail_url, not_target_relevant) below.
  // Some ATS pages expose a useless/blank location field and the crawler then
  // falls back to the Swiss seed location. Their canonical URL still contains
  // the actual posting location (e.g. Zurich's `.../job/Birmingham-...`).
  // Inspect only the pathname: the employer hostname may itself contain a
  // place name (e.g. careers.zurich.com).
  if (isLocationExplicitlyForeign(job.location) || isForeignAtsUrlLocation(job.url)) {
    reasons.push('location_explicitly_foreign');
  }
  // Structured ATS job-location block names a non-Swiss country: authoritative
  // (overrides Swiss-HQ boilerplate and any seed scope) — see
  // jobLocationBlockCountryIsForeign.
  if (jobLocationBlockCountryIsForeign(job.description)) reasons.push('job_location_block_foreign');
  if (!isJobPortalRelevant(job)) reasons.push('not_target_relevant');
  {
    const signal = `${job.title} ${job.location} ${job.description}`;
    const hasLocalPrimaryScope = isTargetSwissLocation(job.location || '');
    if (!hasLocalPrimaryScope) {
      if (isExplicitlyOutsideTarget(signal)) reasons.push('explicitly_outside_target');
      if (isExplicitlyOutsideTargetCantons(signal)) reasons.push('outside_target_cantons');
    }
  }
  const quality = evaluateJobQuality(job, qualityCfg);
  if (!quality.accepted) {
    reasons.push(...quality.reasons);
  }
  return reasons;
}

// Zurich's career URLs put the posting location at the start of the slug,
// before the job title. Inspect that location prefix only: checking the full
// slug can mistake title/company words for Swiss municipalities and cancel a
// genuine foreign-location signal.
export function isForeignAtsUrlLocation(rawUrl = '') {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    return false;
  }
  // This is the location-prefixed SuccessFactors shape used by Zurich. Do
  // not apply it to the shared ATS pipeline indiscriminately: other vendors
  // commonly put only the title in the same path segment.
  if (!/^(?:www\.)?careers\.zurich\.com$/i.test(parsed.hostname)) return false;
  const match = parsed.pathname.match(/^\/job\/([^/]+)\/[^/]+\/?$/i);
  const slug = match?.[1] || '';
  if (!slug) return false;
  const decoded = decodeURIComponent(slug).replace(/[-_]+/g, ' ');
  const locationPrefix = decoded.split(/\s+/).slice(0, 8).join(' ');
  return isLocationExplicitlyForeign(locationPrefix);
}

// Only explicitly reported, validated publication evidence survives a merge.
// A legacy timestamp or a crawl heartbeat does not establish publication.
export function pickMergedPostedDate(prev = {}, next = {}) {
  return mergeSourcePostingDates(prev, next).postedDate;
}

// Pick the merged crawledAt for a duplicate pair. Semantics contract:
// crawledAt = the LAST time the posting was seen live on the source site —
// NEWEST wins, the mirror image of pickMergedPostedDate's older-wins rule
// above (postedDate is immutable history; crawledAt is a liveness heartbeat).
// Every consumer reads it that way: send-job-alerts' 24h MATCH_WINDOW_MS,
// jobsSeoPagesPlugin's validThrough = crawledAt+60d ("verified active at
// crawl time") and sitemap lastmod, cleanup-jobs' STALE_DAYS age-out,
// backfill-expired-from-history ("when we last saw it alive"), recencyTs
// ranking. mergePreserveLocaleData (the dedicated-crawler merge) already
// behaves this way because the fresh job wins wholesale; mergeAndDeduplicate
// below historically kept prev's (oldest) crawledAt forever, so shared-
// pipeline jobs aged out of every freshness window a day after first crawl
// even though each run re-verified them live (~7k of 25.7k jobs stale).
export function pickMergedCrawledAt(prev = {}, next = {}) {
  const prevVal = prev.crawledAt || '';
  const nextVal = next.crawledAt || '';
  if (!prevVal) return nextVal;
  if (!nextVal) return prevVal;
  const prevT = new Date(prevVal).getTime();
  const nextT = new Date(nextVal).getTime();
  if (!Number.isNaN(prevT) && (Number.isNaN(nextT) || prevT > nextT)) {
    return prevVal;
  }
  return nextVal;
}

export function mergeAndDeduplicate(existingJobs, incomingJobs, qualityCfg, options = {}) {
  const nowIsoTs = new Date().toISOString();
  const map = new Map();
  const resolveCompanyKey = typeof options.resolveCompanyKey === 'function'
    ? options.resolveCompanyKey
    : normalizeCompanyKey;
  const resolveJobCompanyKey = typeof options.resolveJobCompanyKey === 'function'
    ? options.resolveJobCompanyKey
    : (job) => resolveCompanyKey(String(job?.companyKey || job?.company || ''));
  const scopeCompanyKeys = new Set(
    (Array.isArray(options.scopeCompanyKeys) ? options.scopeCompanyKeys : [])
      .map((k) => resolveCompanyKey(k))
      .filter(Boolean)
  );
  const hasScopedCompanyKeys = scopeCompanyKeys.size > 0;
  // This merge-stage scope only partitions records that already expose an
  // explicit companyKey/company value. It has no legacy-alias reassignment
  // fallback, so the single-key ambiguity guarded in pruneStaleCrawlerJobs
  // does not apply here.
  const mergeFingerprint = collisionAwareMatchKey(
    [...existingJobs, ...incomingJobs],
    (job) => fingerprintJob(job),
    (base) => base.startsWith('id|eta.ch|'),
  );
  const continuityKey = typeof options.continuityKey === 'function'
    ? options.continuityKey
    : null;
  let duplicateExisting = 0;

  for (const job of existingJobs) {
    if (
      job?.source === 'Company Careers Crawler' &&
      !normalizeSpace(job?.crawledAt || '')
    ) {
      continue;
    }
    const fp = mergeFingerprint(job);
    if (!fp) continue;
    const normalized = {
      ...job,
      ...mergeSourcePostingDates({}, job),
      ...(job?.companyKey ? { companyKey: resolveJobCompanyKey(job) } : {}),
      crawledAt: normalizeSpace(job.crawledAt || ''),
    };
    const prev = map.get(fp);
    if (!prev) {
      map.set(fp, normalized);
      continue;
    }
    duplicateExisting += 1;
    map.set(fp, mergeDuplicateJobPreservingSlugHistory(prev, normalized));
  }

  // A source may rotate a vacancy URL while leaving the source-facing job
  // unchanged. Build a bridge only for an injective one-to-one pair: any
  // collision on either side is left alone so distinct openings cannot inherit
  // one another's id, translations, or firstSeenAt.
  const continuityBridgeByIncomingFingerprint = new Map();
  if (continuityKey) {
    const existingByContinuity = new Map();
    const incomingByContinuity = new Map();
    const collect = (index, jobs) => {
      for (const job of jobs) {
        const key = continuityKey(job);
        if (!key) continue;
        const group = index.get(key) || [];
        group.push(job);
        index.set(key, group);
      }
    };
    collect(existingByContinuity, existingJobs);
    collect(incomingByContinuity, incomingJobs);

    for (const [key, existingGroup] of existingByContinuity) {
      const incomingGroup = incomingByContinuity.get(key) || [];
      if (existingGroup.length !== 1 || incomingGroup.length !== 1) continue;

      const oldFingerprint = mergeFingerprint(existingGroup[0]);
      const incomingFingerprint = mergeFingerprint(incomingGroup[0]);
      if (!oldFingerprint || !incomingFingerprint || oldFingerprint === incomingFingerprint) continue;
      if (!map.has(oldFingerprint) || map.has(incomingFingerprint)) continue;

      continuityBridgeByIncomingFingerprint.set(incomingFingerprint, oldFingerprint);
    }
  }

  let inserted = 0;
  let refreshed = 0;
  let duplicateIncoming = 0;
  let reusedLocalizationFromPrevious = 0;
  const insertedByCompany = {};
  const refreshedByCompany = {};
  const duplicateByCompany = {};
  const seenIncoming = new Set();

  for (const raw of incomingJobs) {
    const fp = mergeFingerprint(raw);
    if (!fp) continue;
    if (seenIncoming.has(fp)) {
      duplicateIncoming += 1;
      duplicateByCompany[raw.company] = (duplicateByCompany[raw.company] || 0) + 1;
      const retained = map.get(fp);
      if (retained) Object.assign(retained, mergeSourcePostingDates(retained, raw));
      continue;
    }
    seenIncoming.add(fp);
    const next = {
      ...raw,
      ...mergeSourcePostingDates({}, raw),
      ...(raw?.companyKey ? { companyKey: resolveJobCompanyKey(raw) } : {}),
      id: raw.id || buildStableId(raw),
      crawledAt: nowIsoTs,
    };
    let bridgedFromFingerprint = null;
    let prev = map.get(fp);
    if (!prev) {
      const bridgeFingerprint = continuityBridgeByIncomingFingerprint.get(fp);
      if (bridgeFingerprint && map.has(bridgeFingerprint)) {
        bridgedFromFingerprint = bridgeFingerprint;
        prev = map.get(bridgeFingerprint);
        map.delete(bridgeFingerprint);
      }
    }
    if (!prev) {
      map.set(fp, { ...next, firstSeenAt: next.firstSeenAt || nowIsoTs });
      inserted += 1;
      insertedByCompany[next.company] = (insertedByCompany[next.company] || 0) + 1;
      continue;
    }
    const mergeJobId = prev.id || next.id;
    const previousSlugsUnion = [
      ...new Set([
        ...(Array.isArray(prev.previousSlugs) ? prev.previousSlugs : []),
        ...(Array.isArray(next.previousSlugs) ? next.previousSlugs : []),
      ])
    ];
    // Same union-across-multiple-sources construct as
    // mergeDuplicateJobPreservingSlugHistory / syncLegacyPreviousSlugs above
    // (issue #3630) — use the scaled legacy cap, not the single-bucket one.
    const mergedPreviousSlugsCapped = capSlugArray(previousSlugsUnion, LEGACY_PREV_SLUGS_CAP, {
      jobId: mergeJobId, source: 'dedicated-crawler-common.mergeAndDeduplicate',
    });
    const mergedBodySourceLang = next.sourceLang || prev.sourceLang || null;
    const mergedTitleSourceLang = jobTitleSourceLangEvidence({
      ...prev,
      ...next,
      sourceLang: mergedBodySourceLang,
      title: next.title || prev.title,
      titleByLocale: { ...(prev.titleByLocale || {}), ...(next.titleByLocale || {}) },
    }, mergedBodySourceLang || '');
    const best = {
      ...prev,
      ...next,
      id: prev.id || next.id,
      ...mergeSourcePostingDates(prev, next),
      // crawledAt = last-seen-live (newest-wins, see pickMergedCrawledAt):
      // `next` was scraped THIS run (stamped nowIsoTs above), which proves
      // the posting is still up. The old `prev.crawledAt || …` order froze
      // the FIRST crawl's timestamp forever, silently aging re-verified jobs
      // out of send-job-alerts' 24h window and validThrough refresh.
      crawledAt: pickMergedCrawledAt(prev, next) || nowIsoTs,
      firstSeenAt: prev.firstSeenAt || next.firstSeenAt || nowIsoTs,
      description: (next.description?.length || 0) >= (prev.description?.length || 0) ? next.description : prev.description,
      requirements: (next.requirements?.length || 0) >= (prev.requirements?.length || 0) ? next.requirements : prev.requirements,
      source: (next.source === 'Company Careers Crawler' || prev.source !== 'Company Careers Crawler')
        ? next.source
        : prev.source,
      titleByLocale: mergeLocaleTextMap(prev.titleByLocale || {}, next.titleByLocale || {}, 3, mergedTitleSourceLang),
      descriptionByLocale: mergeLocaleTextMap(prev.descriptionByLocale || {}, next.descriptionByLocale || {}, 120, next.sourceLang || prev.sourceLang || null),
      requirementsByLocale: mergeLocaleRequirementsMap(
        prev.requirementsByLocale || {}, next.requirementsByLocale || {},
        next.sourceLang || prev.sourceLang || null,
      ),
      slugByLocale: mergeLocaleTextMap(prev.slugByLocale || {}, next.slugByLocale || {}, 3, mergedTitleSourceLang),
      previousSlugs: mergedPreviousSlugsCapped,
      previousSlugsByLocale: mergePreviousSlugsByLocale(prev.previousSlugsByLocale, next.previousSlugsByLocale, mergeJobId, 'mergeAndDeduplicate'),
    };
    if (bridgedFromFingerprint) {
      const currentIdentity = buildStableJobIdentity(next) || next.sourceIdentity || '';
      if (currentIdentity) {
        const historyByIdentity = new Map();
        const addHistory = (identity, firstSeenAt, title) => {
          if (!identity || identity === currentIdentity || historyByIdentity.has(identity)) return;
          historyByIdentity.set(identity, {
            sourceIdentity: identity,
            ...(firstSeenAt ? { firstSeenAt } : {}),
            ...(title ? { title } : {}),
          });
        };
        for (const record of [prev, next]) {
          addHistory(
            record?.sourceIdentity || buildStableJobIdentity(record),
            record?.firstSeenAt,
            record?.title,
          );
          for (const history of Array.isArray(record?.sourceIdentityHistory)
            ? record.sourceIdentityHistory
            : []) {
            addHistory(
              history?.sourceIdentity,
              history?.firstSeenAt || record?.firstSeenAt,
              history?.title || record?.title,
            );
          }
        }
        best.sourceIdentity = currentIdentity;
        const sourceIdentityHistory = [...historyByIdentity.values()]
          .sort((a, b) => a.sourceIdentity.localeCompare(b.sourceIdentity));
        if (sourceIdentityHistory.length > 0) {
          best.sourceIdentityHistory = sourceIdentityHistory;
        } else {
          delete best.sourceIdentityHistory;
        }
      }
    }
    if (shouldReusePreviousLocalization(prev, next, options.contentReuse || {})) {
      best.titleByLocale = { ...(prev.titleByLocale || {}) };
      best.descriptionByLocale = { ...(prev.descriptionByLocale || {}) };
      best.requirementsByLocale = { ...(prev.requirementsByLocale || {}) };
      best.slugByLocale = { ...(prev.slugByLocale || {}) };
      reusedLocalizationFromPrevious += 1;
    }
    // Source-copy protection: mergeLocaleTextMap picks the longer text, which can cause
    // a source-language copy to overwrite a shorter real translation in another locale.
    // Language-agnostic: works for EN, IT, DE, or FR source. The source locale is naturally
    // skipped because prev's value for that locale equals the source text.
    // Locale-map keys are canonical even when a source declares a regional
    // language tag such as it-CH.
    const mergeSourceLang = normalizeJobLocale(next.sourceLang)
      || normalizeJobLocale(prev.sourceLang)
      || null;
    const sourceDescCandidates = [...new Set(
      [
        mergeSourceLang && best.descriptionByLocale?.[mergeSourceLang],
        mergeSourceLang && next.descriptionByLocale?.[mergeSourceLang],
        mergeSourceLang && prev.descriptionByLocale?.[mergeSourceLang],
        best.description,
        next.description,
        prev.description,
      ]
        .map((value) => String(value ?? '').trim())
        .filter(Boolean),
    )];
    const sourceDescText = sourceDescCandidates.find((value) => value.length >= 120)
      || sourceDescCandidates[0] || '';
    const sourceDescNorm = normalizeSpace(sourceDescText);
    if (sourceDescNorm.length >= 120) {
      for (const locale of LOCALES) {
        const mergedDesc = normalizeSpace(best.descriptionByLocale?.[locale] || '');
        const prevLocaleDesc = (prev.descriptionByLocale || {})[locale] || '';
        const prevDescNorm = normalizeSpace(prevLocaleDesc);
        if (sourceDescCandidates.some((source) => isDescriptionSourceCopy(mergedDesc, source))
            && prevDescNorm.length >= 120
            && !sourceDescCandidates.some((source) => isDescriptionSourceCopy(prevLocaleDesc, source))) {
          best.descriptionByLocale[locale] = prevLocaleDesc;
        }
      }
    }
    const sourceTitleNorm = normalizeSpace(next.title || prev.title || '');
    if (sourceTitleNorm.length >= 3) {
      for (const locale of LOCALES) {
        const mergedTitle = normalizeSpace(best.titleByLocale?.[locale] || '');
        const prevLocaleTitle = (prev.titleByLocale || {})[locale] || '';
        const prevTitleNorm = normalizeSpace(prevLocaleTitle);
        if (mergedTitle === sourceTitleNorm && prevTitleNorm.length >= 3 && prevTitleNorm !== sourceTitleNorm) {
          best.titleByLocale[locale] = prevLocaleTitle;
        }
      }
    }
    // Source-copy protection for slugByLocale is no longer needed:
    // mergeLocaleTextMap now uses "existing wins" when sourceLocale is unknown,
    // and "source only updates source locale" when sourceLocale is known.
    // Both prevent the old "longer-wins" overwrite of translated slugs.

    if (localeTextCoverage(best.descriptionByLocale, 120) === 0 && (best.description || '').length >= 120) {
      const fallbackDesc = {};
      const descSourceLang = pinnedTitleSourceLang(best) || detectLang(best.description || '', 'en');
      fallbackDesc[descSourceLang] = best.description;
      best.descriptionByLocale = fallbackDesc;
    }
    if (localeTextCoverage(best.titleByLocale, 3) === 0 && best.title) {
      const fallbackTitle = {};
      const titleSourceLang = jobTitleSourceLang(best, detectLang(best.description || '', 'en'));
      fallbackTitle[titleSourceLang] = best.title;
      best.titleByLocale = fallbackTitle;
    }
    const chosen = preferJob(prev, best);
    if (best._targetScope && !chosen._targetScope) {
      chosen._targetScope = best._targetScope;
    }
    // preferJob() may return `prev` wholesale (e.g. quality/recency tie) even
    // though `best` holds the properly-unioned, cap-trimmed, journaled
    // previousSlugs/previousSlugsByLocale — same bare-preferJob() pattern
    // #3284 fixed for mergeDuplicateJobPreservingSlugHistory. Without this,
    // whichever side preferJob discards takes its slug history down with it,
    // untracked. Force the merged history onto whichever side won.
    chosen.previousSlugs = mergedPreviousSlugsCapped;
    if (best.previousSlugsByLocale) chosen.previousSlugsByLocale = best.previousSlugsByLocale;
    else delete chosen.previousSlugsByLocale;
    // Quality selection must not resurrect a legacy date or split its marker.
    Object.assign(chosen, mergeSourcePostingDates({}, best));
    // Same bare-preferJob() discard pattern for crawledAt: `best.crawledAt`
    // already holds the newest-wins last-seen-live timestamp; if preferJob
    // returned `prev` wholesale (e.g. higher quality score), prev's stale
    // crawledAt would win and the freshly re-verified job would drop out of
    // every crawledAt-based freshness window — force the merged timestamp
    // onto whichever side was picked.
    chosen.crawledAt = best.crawledAt;
    if (bridgedFromFingerprint && best.sourceIdentity) {
      chosen.sourceIdentity = best.sourceIdentity;
      if (best.sourceIdentityHistory?.length) {
        chosen.sourceIdentityHistory = best.sourceIdentityHistory;
      } else {
        delete chosen.sourceIdentityHistory;
      }
    }
    // Preserve lost slugs: applied after preferJob so it works regardless of which
    // object was picked. Uses shared captureLostSlugs function.
    captureLostSlugs(chosen, prev.slugByLocale || {}, prev.slug || '');
    map.set(fp, chosen);
    refreshed += 1;
    refreshedByCompany[best.company] = (refreshedByCompany[best.company] || 0) + 1;
  }

  const allMerged = [...map.values()];
  const mergeNowMs = Date.parse(nowIsoTs) || Date.now();
  const inScopeJobs = (hasScopedCompanyKeys
    ? allMerged.filter((j) => {
      const key = resolveJobCompanyKey(j);
      return scopeCompanyKeys.has(key);
    })
    : allMerged
  ).filter((job) => !isActiveJobPastRetirement(job, mergeNowMs));
  const outOfScopeJobs = hasScopedCompanyKeys
    ? allMerged.filter((j) => {
      const key = resolveJobCompanyKey(j);
      return !scopeCompanyKeys.has(key);
    })
    : [];

  const mergeExclusionByReason = {};
  const mergeExclusionSamples = [];
  let mergeExcludedJobs = 0;
  const acceptedInScopeJobs = [];
  // In localizeExistingOnly mode, skip the quality-gate exclusion for existing jobs.
  // Existing jobs already passed the admission gate on a previous crawl run — re-applying
  // it here would block localization for jobs whose URL patterns are not in our allow-list
  // (e.g. job portals with non-standard URL structures like jobs.amag-group.ch).
  const skipExclusionForExisting = options.localizeExistingOnly === true;
  for (const job of inScopeJobs) {
    if (skipExclusionForExisting) {
      acceptedInScopeJobs.push(job);
      continue;
    }
    const reasons = getMergeExclusionReasons(job, qualityCfg);
    if (reasons.length === 0) {
      acceptedInScopeJobs.push(job);
      continue;
    }
    mergeExcludedJobs += 1;
    if (reasons.includes('spontaneous_application')) {
      recordSpontaneousJob(job, {
        sourceCrawler: resolveJobCompanyKey(job),
        // An entry already in the stored slice that this run's feed did not carry is
        // still a channel, but it was not seen in the feed: lastSeenAt stays empty.
        seenInFeed: seenIncoming.has(mergeFingerprint(job)) || job?.crawledAt === nowIsoTs,
      });
    }
    for (const reason of new Set(reasons)) {
      mergeExclusionByReason[reason] = (mergeExclusionByReason[reason] || 0) + 1;
    }
    if (mergeExclusionSamples.length < 30) {
      mergeExclusionSamples.push({
        reason: reasons[0],
        title: normalizeSpace(job?.title || ''),
        company: normalizeSpace(job?.company || ''),
        location: normalizeSpace(job?.location || ''),
        url: normalizeSpace(job?.url || ''),
      });
    }
  }

  const merged = acceptedInScopeJobs
    .sort((a, b) => {
      const recencyDiff = recencyTs(b) - recencyTs(a);
      if (recencyDiff !== 0) return recencyDiff;
      return String(b.postedDate).localeCompare(String(a.postedDate));
    });

  let heuristicDupes = 0;
  const seenHeuristic = new Map();
  for (const job of merged) {
    const dedupKey = dedupHeuristicKey(job);
    const prev = seenHeuristic.get(dedupKey);
    if (prev) {
      heuristicDupes += 1;
      seenHeuristic.set(dedupKey, mergeDuplicateJobPreservingSlugHistory(prev, job));
    } else {
      seenHeuristic.set(dedupKey, job);
    }
  }
  const deduped = [...seenHeuristic.values()].sort((a, b) => {
    const recencyDiff = recencyTs(b) - recencyTs(a);
    if (recencyDiff !== 0) return recencyDiff;
    return String(b.postedDate).localeCompare(String(a.postedDate));
  });

  const withPreservedOutOfScope = hasScopedCompanyKeys
    ? [...outOfScopeJobs, ...deduped]
    : deduped;
  const dedupedByFp = new Map();
  for (const job of withPreservedOutOfScope) {
    const fp = mergeFingerprint(job);
    if (!fp) continue;
    const prev = dedupedByFp.get(fp);
    dedupedByFp.set(fp, prev ? mergeDuplicateJobPreservingSlugHistory(prev, job) : job);
  }
  const finalJobs = [...dedupedByFp.values()].sort((a, b) => {
    const recencyDiff = recencyTs(b) - recencyTs(a);
    if (recencyDiff !== 0) return recencyDiff;
    return String(b.postedDate).localeCompare(String(a.postedDate));
  });
  if (heuristicDupes > 0) {
    console.log(`\n🔄 Heuristic dedup: removed ${heuristicDupes} duplicate(s) using identity + multi-field signature`);
  }

  const slugRegistry = loadSlugRegistry();
  // Agency admission threshold: the registry holds only admitted jobs. Judged
  // against the agency slice on disk, not against this merge's inputs: in the
  // crawler's localization pass (crawler-template Step 5) `existingJobs` is a
  // scratch copy and a new arrival is not stamped until writeJobsCrawlerSlice.
  const awaitingAdmission = createAwaitingAdmissionCheck(
    options.translationHoldSlicesDir ? { slicesDir: options.translationHoldSlicesDir } : {},
  );
  let registryHits = 0;
  let registryNewEntries = 0;
  let registryDemotions = 0;
  let registryBackfills = 0;
  const usedSlugs = new Set();
  for (const job of deduped) {
    repairSourcePostingSlugOwnership(job);
    const registered = getRegisteredSlugForWrite(job, slugRegistry);
    if (registered && registered.canonicalSlug) {
      // Registry is the immutable canonical slug. When the current job carries
      // a diverging slug (typically because AI re-translated the source title
      // into a different IT/EN/FR form and isSlugStable demoted the original),
      // demote the diverging form into previousSlugsByLocale[locale] and
      // restore the registry-pinned slug. Without this destructive override,
      // bridge pages would be emitted at the registry URL while the listing
      // page resolves to the AI-derived slug — splitting SEO equity.
      //
      // BUT: skip enforcing a per-locale registry value when it is bytewise
      // identical to the source-locale registry slug. Early KSBL entries were
      // registered before the AI localization step finished, so every locale
      // slot was a copy of the source-locale slug. Pinning those copies would
      // revert real translations (e.g. AI-derived IT slug) back to the source
      // (DE) slug — worse than the drift we're fixing.
      const srcLang = job.sourceLang || null;
      const prevSlugByLocale = job.slugByLocale ? { ...job.slugByLocale } : {};
      const prevSlug = job.slug || '';
      if (!job.slugByLocale || typeof job.slugByLocale !== 'object') job.slugByLocale = {};
      if (registered.slugByLocale && typeof registered.slugByLocale === 'object') {
        // Per-locale source-copy rule lives in registryPinnedLocaleSlug (single
        // definition shared with hardenJobLocaleFields, the post-AI backfill, and
        // regenerate-slugs-by-locale). Returns null for an empty entry or a
        // non-source-locale entry that merely copies the source slug.
        const pinCtx = sourceSlugPinContext(job, srcLang);
        for (const loc of Object.keys(registered.slugByLocale)) {
          const pinned = registryPinnedLocaleSlug(registered, loc, srcLang, pinCtx);
          if (pinned) job.slugByLocale[loc] = pinned;
        }
      }
      // Master slug is used by the IT path on canton sections
      // (regenerate-slugs-by-locale.mjs keeps job.slug in sync with
      // slugByLocale.it), so pin it through the SAME registryPinnedLocaleSlug
      // source-copy guard used for every other locale above instead of
      // comparing raw registered.canonicalSlug against
      // registered.slugByLocale[srcLang] — those two registry fields can
      // legitimately differ (e.g. a disambiguator hash present on one but not
      // the other) even when both were frozen pre-translation, which silently
      // defeated the old equality check and re-pinned an untranslated master
      // slug over a real IT translation on every subsequent run (issues
      // #3785 / #3794).
      const pinnedMasterSlug = registryPinnedLocaleSlug(registered, 'it', srcLang, sourceSlugPinContext(job, srcLang));
      if (pinnedMasterSlug) {
        job.slug = pinnedMasterSlug;
      }
      // Backfill any locale the registry is still missing a REAL translation
      // for. Early entries (registered before AI localization finished) hold
      // only the source-locale slug, so the other locales never get pinned and
      // churn every crawl → old per-locale URL stranded. Persisting the current
      // real translation makes the registry immutable per-locale going forward.
      if (!awaitingAdmission(job)) registryBackfills += backfillRegistryLocaleSlugs(registered, job, srcLang);
      const lost = captureLostSlugs(job, prevSlugByLocale, prevSlug);
      if (lost.length > 0) registryDemotions += lost.length;
      usedSlugs.add(job.slug);
      registryHits += 1;
      continue;
    }
    const ambiguousBeforeSuffix = overlapsTruncatedRegistryEntry(job, fingerprintJob(job), slugRegistry);
    let slug = normalizeSpace(job.slug || ensureJobSlug(job));
    if (!slug) slug = `job-${job.id}`;
    let candidate = slug;
    let suffix = 2;
    while (usedSlugs.has(candidate)) {
      candidate = `${slug}-${suffix}`;
      suffix += 1;
    }
    job.slug = candidate;
    usedSlugs.add(candidate);
    // A job held out of publication for translation, or a new agency arrival
    // the slice writer is about to hold, has no public URL yet: pinning its
    // source-language slug would freeze it before the translated title exists,
    // and mine-all-job-slugs would turn the registry entry into an expired
    // soft-landing for a route nobody was ever served — even after the job has
    // left its slice. It is registered on the first pass after release.
    if (ambiguousBeforeSuffix || awaitingAdmission(job)) continue;
    const sizeBefore = Object.keys(slugRegistry).length;
    registerJobSlug(job, slugRegistry);
    if (Object.keys(slugRegistry).length > sizeBefore) registryNewEntries += 1;
  }
  saveSlugRegistry(slugRegistry);
  if (registryHits > 0 || registryNewEntries > 0 || registryDemotions > 0 || registryBackfills > 0) {
    console.log(`🔒 Slug registry: ${registryHits} locked from registry (${registryDemotions} drift slugs demoted to previousSlugs), ${registryNewEntries} new entries added, ${registryBackfills} locale slugs backfilled (${Object.keys(slugRegistry).length} total)`);
  }

  return {
    merged: finalJobs,
    inserted,
    refreshed,
    duplicateIncoming,
    duplicateExisting,
    insertedByCompany,
    refreshedByCompany,
    duplicateByCompany,
    reusedLocalizationFromPrevious,
    mergeExcludedJobs,
    mergeExclusionByReason,
    mergeExclusionSamples,
  };
}
