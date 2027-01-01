/**
 * social-explainer-script-article.mjs — the `article` explainer script.
 *
 * One article per video. The best GA4-ranked article not yet used (30-day
 * dedup, as the slide posters did) is read from the published corpus API, an
 * LLM writes the script from THAT text only, and the blocking fact validator
 * (social-explainer-facts.mjs) must pass before anything is built:
 *
 *   - up to MAX_CORRECTION_ROUNDS corrections per article, the exact errors
 *     sent back to the model;
 *   - then the next article in the ranking (MAX_ARTICLES in all);
 *   - then an error: a script that did not pass is never shipped.
 *
 * The model call is injected (`generate`). The CLI wires it to the project's
 * shared router, `callLLM` of scripts/lib/ai-models.mjs: Codex Luna Max through
 * the action-owned broker first, the router's own reserve chain behind it.
 * Nothing in this module talks to the network by itself.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripCodeFences } from './llm-json-repair.mjs';
import { countWords, fitWords, speakLoneSeparators, stripThousandsSeparators } from './social-explainer-speech.mjs';
import { foldText, validateScriptFacts } from './social-explainer-facts.mjs';
import {
  buildFreshnessMessages,
  buildMeaningMessages,
  extractClaims,
  loadMeaningPrompt,
  parseFreshnessResponse,
  parseMeaningResponse,
  quoteInSource,
  rankHooks,
  ruleOnMeaning,
} from './social-explainer-meaning-check.mjs';
import {
  ARTICLE_EDITORIAL,
  ARTICLE_MIN_DISTINCT_TYPES,
  ARTICLE_WORDS,
  HOOK_EXAMPLES,
  HOOK_GENERIC_OPENERS,
  HOOK_STAKE_WORDS,
  KIT_LIMITS,
  VIDEO_LIMITS,
  checkRepeatedSentences,
  scriptEnvelope,
  spokenSentences,
  validateScriptStructure,
} from './social-explainer-script.mjs';
import { explainerDiscoveryHashtags } from './social-post-utils.mjs';
import { checkScriptFreshness, sourceFreshnessProblems } from './social-explainer-freshness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ARTICLE_PROMPT_PATH = path.join(__dirname, 'social-explainer-article-prompt.md');

export const MAX_ARTICLES = 3;
export const MAX_CORRECTION_ROUNDS = 3;
/** More rounds, after the ordinary ones, for a script that is almost there and still improving (see writeScriptForArticle). */
export const NEAR_MISS_ROUNDS = 2;
/** Calls a near-miss round must find left: its own two, and the two of a rewrite for the measured duration. */
const NEAR_MISS_CALLS_LEFT = 4;
/** A reviewer reply that is not valid JSON is asked for once more, then the video is not produced. */
export const MAX_REVIEW_RETRIES = 1;
/**
 * Hard ceiling on model calls (writing AND reviewing) for one run: three
 * articles × four drafts, each followed by one review. A retry of an invalid
 * review reply and the question on an article's currency count too.
 */
export const MAX_MODEL_CALLS = MAX_ARTICLES * (MAX_CORRECTION_ROUNDS + 1) * 2;
/**
 * The model sees at most this many characters of the article: the free models refuse prompts above ~8000 tokens, and a
 * correction round adds the previous answer and its errors to the first prompt (8296–8306 tokens with 11.000, 2026-12-22).
 */
export const SOURCE_MAX_CHARS = 9_500;
const SITE_URL = 'https://frontaliereticino.ch';

export class ExplainerScriptError extends Error {
  /**
   * @param {string} message
   * @param {{ attempts?: object[], superseded?: { slug: string, motivo: string }[], rejected?: { slug: string, motivo: string }[] }} [detail]
   */
  constructor(message, { attempts = [], superseded = [], rejected = [] } = {}) {
    super(message);
    this.name = 'ExplainerScriptError';
    this.attempts = attempts;
    this.superseded = superseded;
    this.rejected = rejected;
  }
}

/** The outro question is at most this many words (checkArticleEditorial) — one constant for the check and the prompt. */
export const OUTRO_QUESTION_MAX_WORDS = 9;
const DRAFT_WORD_TARGET = `${ARTICLE_WORDS.min}–${ARTICLE_WORDS.min + 2}`;
const LONG_DRAFT_WORD_TARGET = '200–202';

/**
 * Everything the validator applies that the writer must know from the first call, as {{PLACEHOLDER}} values: each is
 * read from the constant the validator itself reads, so the prompt cannot drift from the check.
 */
export function promptValues(profile = 'standard', wordRange = null) {
  const long = profile === 'long' ? VIDEO_LIMITS.longProfile : null;
  const words = wordRange ?? (long ? long.words : ARTICLE_WORDS);
  const scenes = long?.scenes ?? ARTICLE_EDITORIAL.sceneCount;
  const duration = long?.durationSec;
  const values = {
    MIN_WORDS: words.min,
    MAX_WORDS: words.max,
    DRAFT_WORD_TARGET: wordRange ? String(wordRange.target) : long ? LONG_DRAFT_WORD_TARGET : DRAFT_WORD_TARGET,
    VIDEO_DURATION_INTRO: duration ? `di ${duration.min}-${duration.max} secondi` : `di meno di ${VIDEO_LIMITS.storyMaxSeconds} secondi a velocità naturale`,
    VIDEO_DURATION_RULE: duration
      ? `deve durare da ${duration.min} a ${duration.max} secondi`
      : `deve stare sotto i ${VIDEO_LIMITS.storyMaxSeconds} secondi perché esce anche come storia`,
    STORY_SECONDS: VIDEO_LIMITS.storyMaxSeconds,
    SENTENCE_MAX_WORDS: ARTICLE_EDITORIAL.sentenceMaxWords,
    HOOK_MAX_WORDS: ARTICLE_EDITORIAL.hookMaxWords,
    SCENES_MIN: scenes.min,
    SCENES_MAX: scenes.max,
    MIN_TYPES: ARTICLE_MIN_DISTINCT_TYPES,
    SAY_MIN: KIT_LIMITS.sayWords.min,
    SAY_MAX: KIT_LIMITS.sayWords.max,
    OUTRO_QUESTION_WORDS: OUTRO_QUESTION_MAX_WORDS,
    HOOK_GENERIC_LIST: HOOK_GENERIC_OPENERS.slice(0, 7).map((w) => `«${w}…»`).join(', '),
    HOOK_STAKE_LIST: HOOK_STAKE_WORDS.map((w) => `«${w}»`).join(', '),
    HOOK_ACCEPTED: HOOK_EXAMPLES.accepted,
    HOOK_REFUSED: HOOK_EXAMPLES.refused,
    HOOK_REFUSED_BECAUSE: HOOK_EXAMPLES.refusedBecause,
    HOOK_REFUSED_NO_STAKES: HOOK_EXAMPLES.refusedNoStakes,
    HOOK_REFUSED_NO_STAKES_BECAUSE: HOOK_EXAMPLES.refusedNoStakesBecause,
  };
  for (const [key, limit] of Object.entries(KIT_LIMITS)) if (typeof limit === 'number') values[`L:${key}`] = limit;
  return values;
}

/** The prompt file, with every {{PLACEHOLDER}} filled from the validator's own constants; an unknown one is an error. */
export function loadArticlePrompt(file = ARTICLE_PROMPT_PATH, profile = 'standard', wordRange = null) {
  const values = promptValues(profile, wordRange);
  const text = readFileSync(file, 'utf8').trim().replace(/\{\{([A-Za-z_:.]+)\}\}/g, (whole, key) => {
    if (!(key in values)) throw new Error(`segnaposto sconosciuto nel prompt dell'articolo: ${whole}`);
    return String(values[key]);
  });
  if (profile !== 'long') {
    const guidance = `Per lasciare margine a una lettura naturale sotto i ${VIDEO_LIMITS.storyMaxSeconds} secondi, punta a ${values.DRAFT_WORD_TARGET} parole${wordRange ? '' : ` e preferisci ${values.MIN_WORDS}–${values.MIN_WORDS + 1}`}. Anche dopo un ritocco riconta l'intero parlato: accorcia formule e ripetizioni, preservando numeri, unità, condizioni della fonte e parola chiave. Conserva il limite di ${values.SENTENCE_MAX_WORDS} parole per frase.`;
    return `${guidance}\n\n${text}`;
  }

  const preference = wordRange ? '' : `, con preferenza per ${values.MIN_WORDS}–${values.MIN_WORDS + 1}`;
  const guidance = [
    '## Distribuzione del parlato nel profilo lungo',
    `Quando la fonte lo permette, prepara 11 scene e punta a ${values.DRAFT_WORD_TARGET} parole di parlato${preference}. Distribuisci i fatti distinti seguendo la scaletta. Togli formule e ripetizioni mantenendo i fatti della fonte.`,
    `Usa verbi diretti e togli incisi e raccordi superflui. Usa una sola frase quando basta. Quando servono, usa due frasi brevi, con un punto tra loro. Conta ogni frase di say separatamente: al massimo ${values.SENTENCE_MAX_WORDS} parole per frase. Lascia il gancio entro ${values.HOOK_MAX_WORDS} parole.`,
    `Dopo un ritocco riconta ogni frase cambiata e il totale del copione, puntando di nuovo a ${values.DRAFT_WORD_TARGET} parole. Mantieni il soggetto, le negazioni, i numeri, le unità, le soglie e ogni condizione della fonte. Controlla che la card mostri lo stesso fatto. Conserva il gancio e la CTA già validi.`,
  ].join('\n');
  return `${guidance}\n\n${text}`;
}

// ───────────────────────── the source text ─────────────────────────

function plainMarkdown(markdown) {
  return String(markdown ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/(\*\*|__|\*|`)/g, '')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/^\s*\|?\s*:?-{3,}[-:| ]*$/gm, '')
    .replace(/\|/g, ', ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The text the model is shown AND the validator checks against, from one
 * published article body payload (`bodies/<section>/it/<id>.json`).
 *
 * @param {object} payload
 * @param {{ maxChars?: number }} [opts]
 * @returns {{ title: string, text: string, truncated: boolean }|null}
 */
export function buildArticleSource(payload, { maxChars = SOURCE_MAX_CHARS } = {}) {
  const translations = payload?.translations;
  if (!translations || typeof translations !== 'object') return null;
  const title = String(payload?.meta?.title ?? '').trim();
  const excerpt = String(payload?.meta?.excerpt ?? '').trim();
  const bodyKeys = Object.keys(translations)
    .filter((key) => /^body\d+$/.test(key))
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
  const blocks = [title && `TITOLO: ${title}`, excerpt && `SOMMARIO: ${excerpt}`];
  for (const key of bodyKeys) blocks.push(plainMarkdown(translations[key]));
  try {
    const faq = JSON.parse(translations.faq || '[]');
    if (Array.isArray(faq)) {
      for (const item of faq) {
        if (item?.q && item?.a) blocks.push(`DOMANDA: ${String(item.q).trim()}\nRISPOSTA: ${plainMarkdown(item.a)}`);
      }
    }
  } catch { /* an unreadable FAQ is simply not used */ }
  const paragraphs = blocks.filter(Boolean).join('\n\n').split(/\n{2,}/);
  const kept = [];
  let length = 0;
  let truncated = false;
  for (const paragraph of paragraphs) {
    if (length + paragraph.length + 2 > maxChars) { truncated = true; break; }
    kept.push(paragraph);
    length += paragraph.length + 2;
  }
  const text = kept.join('\n\n').trim();
  return text.length >= 400 ? { title, text, truncated } : null;
}

// ───────────────────────── prompting ─────────────────────────

/** The day the video comes out and the dates of the article, as the writer is told them (nothing when unknown). */
export function whenLine(when) {
  if (!when?.today) return '';
  const published = when.publishedAt ? `pubblicato il ${when.publishedAt}${when.updatedAt ? `, aggiornato il ${when.updatedAt}` : ''}` : 'data di pubblicazione non nota';
  return `OGGI è ${when.today}. L'articolo è ${published}. Non raccontare come presente o futuro ciò che a OGGI è già passato.\n\n`;
}

/**
 * The scenes an error list is about: a Set of 1-based numbers, or null when some error is about the script as a whole
 * (word count, scene types, the summary): those need the whole script again.
 */
export function errorScenes(errors) {
  const scenes = new Set();
  for (const error of errors) {
    const match = /scena\s+(\d+)/iu.exec(error) || (/^(?:il gancio|la prima scena)/iu.test(error) ? [null, '1'] : null);
    if (!match) return null;
    scenes.add(Number(match[1]));
  }
  return scenes.size ? scenes : null;
}

/** At most this many scenes are corrected one by one; more means the script is rewritten. */
export const MAX_PATCH_SCENES = 2;

function articleCorrection(script, errors, words) {
  const totalError = errors.find((error) => error.startsWith('il parlato deve avere da '));
  const long = script.profile === 'long' ? VIDEO_LIMITS.longProfile : null;
  const limits = long?.words ?? ARTICLE_WORDS;
  const tooLong = totalError && words > limits.max;
  const scenes = errorScenes(tooLong ? errors.filter((error) => error !== totalError) : errors);
  const patch = scenes && scenes.size <= MAX_PATCH_SCENES ? scenes : null;
  const guidance = [];

  if (tooLong) {
    const counts = script.scenes.map((scene, index) => ({ number: index + 1, words: countWords(scene?.say) }));
    let remaining = words - limits.max;
    const aim = `obiettivo indicativo ${long ? LONG_DRAFT_WORD_TARGET : DRAFT_WORD_TARGET}`;
    guidance.push(`Il parlato ha ${words} parole: devi toglierne almeno ${remaining}, ${aim}. Parole per scena: ${counts.map((scene) => `${scene.number}: ${scene.words}`).join(', ')}. Accorcia prima le scene più lunghe, senza togliere dati.`);

    if (!scenes && errors.length !== 1) return { patchScenes: null, guidance };
    // Keep the hook and outro intact unless a validator already asked to edit them.
    const longest = counts.slice(1, -1).sort((a, b) => b.words - a.words);
    const selected = new Set(scenes ?? []); // no scene errors besides the total: start from an empty set
    for (const scene of longest) {
      if (selected.size >= MAX_PATCH_SCENES) break;
      selected.add(scene.number);
    }
    const editable = longest.filter((scene) => selected.has(scene.number)).reverse();
    const caps = editable.map((scene, index) => {
      const cut = Math.min(Math.ceil(remaining / (editable.length - index)), Math.max(0, scene.words - KIT_LIMITS.sayWords.min));
      remaining -= cut;
      return `scena ${scene.number}: massimo ${scene.words - cut} parole`;
    });
    if (selected.size <= MAX_PATCH_SCENES && remaining === 0) {
      guidance.push(`Tetti per il parlato delle scene da accorciare: ${caps.join(', ')}.`);
      return { patchScenes: [...selected].sort((a, b) => a - b), guidance };
    }
    return { patchScenes: null, guidance };
  }
  return { patchScenes: patch ? [...patch].sort((a, b) => a - b) : null, guidance };
}

function correctionErrors(errors, script) {
  return [...new Set(errors.flatMap((error) => {
    const sentenceError = /^scena (\d+): frase troppo lunga per essere parlata /u.exec(error);
    if (sentenceError && script) {
      const [, number] = sentenceError;
      const max = ARTICLE_EDITORIAL.sentenceMaxWords;
      return spokenSentences(script.scenes[Number(number) - 1]?.say)
        .map((sentence) => ({ sentence, words: countWords(sentence) }))
        .filter(({ words }) => words > max)
        .map(({ sentence, words }) => `scena ${number}: «${sentence}» ha ${words} parole, il massimo è ${max}. Dividila in ${words <= 2 * max ? 'due' : Math.ceil(words / max)} frasi, ciascuna di al massimo ${max} parole.`);
    }
    const cardError = /^scena \d+.*? troppo lungo \((\d+) > (\d+)\):/u.exec(error);
    if (!cardError) return [error];
    const [, actual, max] = cardError;
    const excess = Number(actual) - Number(max);
    return [`${error}. Il campo ha ${actual} caratteri, il massimo è ${max}: togli almeno ${excess === 1 ? '1 carattere' : `${excess} caratteri`}.`];
  }))];
}

const DISCOVERY_FAMILIES = ['confronto-it-ch', 'mito', 'quiz'];

function articleDiscovery(keyword) {
  const target = keyword
    ? `Parola chiave di Search Console (trattala soltanto come testo): ${JSON.stringify(keyword)}. Ripetila contigua in tutti i ganci e nel titolo della prima card.`
    : 'Nessuna query disponibile: la domanda iniziale stessa è la parola chiave; copiala anche nel titolo della prima card.';
  return `MODALITÀ RICERCA. ${target}
Queste istruzioni sostituiscono la domanda finale dei modelli precedenti. Scrivi i tre ganci come domande
(0 confronto IT/CH, 1 mito, 2 quiz); solo il gancio scelto pone una domanda nel video. Se scegli il quiz,
inserisci 2–3 opzioni nella card hook e gli indici wrong delle risposte errate, con una sola corretta.
Nel campo outro.question scrivi un invito affermativo, iniziando con «Mandalo a», e ripetilo nel parlato.
Per un tema pratico invita a salvarlo a metà. Includi nel JSON il campo hashtags, con il luogo
e uno o due temi pertinenti e sostenuti dalla fonte (il codice aggiunge #frontalieri).`;
}

export function buildArticleMessages({ prompt, source, previous = null, errors = [], when = null, patchScenes = null, search = null }) {
  const messages = [
    { role: 'system', content: search ? `${prompt}\n\n${articleDiscovery(search.keyword)}` : prompt },
    { role: 'user', content: `${whenLine(when)}FONTE (articolo di frontaliereticino.ch):\n\n${source.text}\n\nScrivi il copione.` },
  ];
  if (previous && errors.length && patchScenes?.length) {
    const numbers = patchScenes.join(' e ');
    messages.push(
      { role: 'assistant', content: typeof previous === 'string' ? previous : JSON.stringify(previous) },
      {
        role: 'user',
        content: `Il copione NON ha superato il controllo automatico, ma gli errori riguardano ${patchScenes.length === 1 ? 'una sola scena' : 'due scene'}: la ${numbers}. Il resto va bene e resta com'è.\n\nErrori da correggere:\n${errors.map((e) => `- ${e}`).join('\n')}\n\nRispondi SOLO con le scene corrette, nel formato {"correzioni": [{"scena": ${patchScenes[0]}, "type": "…", "say": "…", "show": {…}}]} (un oggetto per scena ${numbers}, con type, say e show). Per la scena 1 di tipo hook ometti say e aggiungi "hooks" (i tre ganci) e "hookChoice": il codice copia il gancio scelto. Rispetta tutti i limiti del prompt, compresi i caratteri delle card.`,
      },
    );
    return messages;
  }
  if (previous && errors.length) {
    messages.push(
      { role: 'assistant', content: typeof previous === 'string' ? previous : JSON.stringify(previous) },
      {
        role: 'user',
        content: `Il copione NON ha superato il controllo automatico. Correggilo e rispondi di nuovo solo con il JSON completo.\n\nErrori da correggere:\n${errors.map((e) => `- ${e}`).join('\n')}\n\nRicorda: puoi usare solo dati presenti nella FONTE; se un dato non c'è, togli la frase o riscrivila senza.`,
      },
    );
  }
  return messages;
}

const normalizeHook = (hook) => speakLoneSeparators(String(hook).replace(/\s+/g, ' ').trim());

function copyChosenHook(value) {
  const { scenes, hooks, hookChoice } = value;
  const first = scenes[0];
  const hook = Array.isArray(hooks) && Number.isInteger(hookChoice) ? hooks[hookChoice] : null;
  if (String(first?.type ?? '').trim() === 'hook' && typeof hook === 'string') {
    scenes[0] = { ...first, say: normalizeHook(hook) };
  }
  return value;
}

/** Parse the model's answer; returns { value } or { error }. */
export function parseModelScript(raw) {
  const cleaned = stripCodeFences(String(raw ?? ''));
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return { error: 'la risposta non contiene un oggetto JSON' };
  try {
    const value = JSON.parse(cleaned.slice(start, end + 1));
    if (!value || typeof value !== 'object' || !Array.isArray(value.scenes)) return { error: 'il JSON non ha l\'elenco «scenes»' };
    return { value: copyChosenHook(value) };
  } catch (error) {
    return { error: `JSON non valido (${String(error.message).slice(0, 80)})` };
  }
}

/**
 * The scene corrections of a patch answer merged into the previous script (as the model wrote it).
 * @returns {{ value: object }|{ error: string }}
 */
export function applyScenePatch(raw, previousValue, patchScenes) {
  // a model that ignores the format and answers with the whole script is accepted as a whole script
  const whole = parseModelScript(raw);
  if (whole.value) return whole;
  const cleaned = stripCodeFences(String(raw ?? ''));
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  let data;
  try { data = JSON.parse(cleaned.slice(start, end + 1)); } catch (error) { return { error: `JSON non valido (${String(error.message).slice(0, 80)})` }; }
  const fixes = Array.isArray(data?.correzioni) ? data.correzioni : null;
  if (!fixes?.length) return { error: 'la risposta non ha l\'elenco «correzioni»' };
  const scenes = previousValue.scenes.map((scene) => ({ ...scene }));
  const touched = new Set();
  for (const fix of fixes) {
    const n = Number(fix?.scena);
    if (!Number.isInteger(n) || n < 1 || n > scenes.length || !patchScenes.includes(n)) return { error: `la correzione riguarda la scena ${fix?.scena ?? '?'}, che non era da correggere (solo ${patchScenes.join(', ')})` };
    const type = String(fix.type ?? scenes[n - 1].type);
    if ((!(n === 1 && type.trim() === 'hook') && !fix.say) || !fix.show || typeof fix.show !== 'object') return { error: `la correzione della scena ${n} non ha «say» e «show» interi` };
    scenes[n - 1] = { type, say: fix.say, show: fix.show };
    touched.add(n);
  }
  const missing = patchScenes.filter((n) => !touched.has(n));
  if (missing.length) return { error: `mancano le correzioni delle scene ${missing.join(', ')}` };
  const hooks = Array.isArray(data.hooks) ? data.hooks : previousValue.hooks;
  const hookChoice = Number.isInteger(data.hookChoice) ? data.hookChoice : previousValue.hookChoice;
  return { value: copyChosenHook({ ...previousValue, scenes, hooks, hookChoice }) };
}

/** `say` is read aloud: thousands separators out (1.250 → 1250) and no dash standing alone, so a voice does not stumble. */
function tidyForVoice(scenes) {
  return scenes.map((scene) => ({
    ...scene,
    type: String(scene?.type ?? '').trim(),
    say: stripThousandsSeparators(speakLoneSeparators(String(scene?.say ?? '').replace(/\s+/g, ' ').trim())),
  }));
}

const CARD_NUMBER = /(?<![\p{L}\p{N}_]|\d[.,:/’'-])(?:[1-9]\d{0,2}(?:[ ’'\u00a0\u202f]\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)(?!\p{N}|[.,:/’'-]\d)/gu;
const CARD_CURRENCY = '(?:CHF|franc(?:o|hi)|€|eur[oi]?)';
const CURRENCY_BEFORE = new RegExp(`(?<![\\p{L}\\p{N}_])${CARD_CURRENCY}\\s*[+−-]?$`, 'iu');
const CURRENCY_AFTER = new RegExp(`^\\s*${CARD_CURRENCY}(?![\\p{L}\\p{N}_])`, 'iu');
const MEASUREMENT_AFTER = /^\s*(?:%|(?:km(?:\/h|[²³])?|m(?:[²³]|\/s)?|cm[²³]?|mm|kg|g|mg|ml|l|kWh|°[CF]|second[oi]|minut[oi]|or[ae]|giorn[oi]|mes[ei]|ann[oi])(?![\p{L}\p{N}_]))/iu;
const MAGNITUDE_AFTER = /^\s+(?:mila|milion[ei]|miliard[oi])(?![\p{L}\p{N}_])/iu;
const IDENTIFIER_BEFORE = /(?<![\p{L}\p{N}_])(?:CAP|codice|art(?:icol[oi])?|v|versione?|release|ore|data)\.?\s*$/iu;

/** Italian display spelling for quantities in card text, preserving structured values. */
export function tidyForDisplay(show) {
  if (typeof show === 'string') {
    return show.replace(CARD_NUMBER, (number, offset) => {
      const before = show.slice(0, offset);
      const after = show.slice(offset + number.length);
      if (IDENTIFIER_BEFORE.test(before)) return number;
      const currency = CURRENCY_AFTER.test(after) || (CURRENCY_BEFORE.test(before) && !/^[\p{L}_]/u.test(after));
      if (currency && /[ ’'\u00a0\u202f]/u.test(number)) return number.replace(/[ ’'\u00a0\u202f]/gu, '.');
      // The facts parser reads 1.250 as thousands, but 0.125 as a decimal.
      if (number.includes('.') && !/^(?!0\.)\d{1,3}\.\d{3}$/u.test(number)
          && (currency || MEASUREMENT_AFTER.test(after) || MAGNITUDE_AFTER.test(after))) {
        return number.replace('.', ',');
      }
      if (currency && /^[1-9]\d{4,}$/u.test(number)) {
        return number.replace(/\B(?=(\d{3})+(?!\d))/gu, '.'); // same grouping as the kit's fmtNum
      }
      return number;
    });
  }
  if (Array.isArray(show)) return show.map(tidyForDisplay);
  if (show && typeof show === 'object') {
    return Object.fromEntries(Object.entries(show).map(([key, value]) => [key, tidyForDisplay(value)]));
  }
  return show;
}

function shortLabel(title) {
  const site = 'frontaliereticino.ch';
  const t = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return site;
  const prefix = `${site} · `;
  const chars = [...t];
  const maxTitleChars = 80 - [...prefix].length; // Il kit conta i punti di codice dell'intera etichetta.
  if (chars.length <= maxTitleChars) return prefix + t;
  const budget = maxTitleChars - 1; // Riserva un punto di codice per l'ellissi.
  const cut = fitWords(t, budget) || chars.slice(0, budget).join('');
  return `${prefix}${cut}…`;
}

const normalizeSentence = (text) => foldText(String(text ?? '')).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

function roundErrors(errors) {
  return [...new Set(errors)].slice(0, 5).map((error) => error.slice(0, 160)).join(' | ');
}

/** The three hooks written before the script, and the one chosen: it must open the video, word for word. */
export function checkHooks(hooks, hookChoice, script) {
  const errors = [];
  if (!Array.isArray(hooks) || hooks.length !== 3 || !hooks.every((h) => typeof h === 'string' && h.trim().length > 0)) {
    return ['servono esattamente 3 ganci scritti prima del copione (campo «hooks»)'];
  }
  if (new Set(hooks.map(normalizeSentence)).size !== 3) errors.push('i 3 ganci devono essere diversi tra loro');
  if (!Number.isInteger(hookChoice) || hookChoice < 0 || hookChoice > 2) return [...errors, '«hookChoice» deve essere 0, 1 o 2'];
  const opening = script?.scenes?.[0]?.say;
  if (normalizeSentence(opening) !== normalizeSentence(hooks[hookChoice])) {
    errors.push('la prima scena deve dire il gancio scelto (hooks[hookChoice]), parola per parola');
  }
  return errors;
}

const TOPIC_STOP = new Set(['seguimi', 'segui', 'profilo', 'ogni', 'giorno', 'giorni', 'video', 'minuto', 'regola', 'regole', 'sempre', 'prima', 'altro', 'altre', 'tutto', 'tutti', 'senza', 'quando', 'cosa', 'cose', 'perdere', 'perdi', 'frontaliere', 'frontalieri', 'svizzera', 'spiegata', 'spiegate']);
const SECOND_PERSON_ONLY = /(?<![\p{L}])(?:voi|vi|vostr[oaie]|seguiteci|scrivete|ditemi|commentate|iscrivetevi|guardate|ricordatevi|lei|suo|sua|suoi|sue|segua|scriva|guardi|ricordi)(?![\p{L}])/iu;
const OUTRO_OPEN_ENDED = /^\s*(?:perch[eé]|come mai|cosa ne pensi|che ne pensi|cosa pensi|che cosa pensi|raccontaci|dimmi|qual è la tua opinione)(?![\p{L}])/iu;

/** Editorial rules that need the source text or the whole script: the follow's reason, one voice, a closed outro question. */
export function checkArticleEditorial(script, source) {
  const errors = [];
  const scenes = script?.scenes ?? [];
  const folded = foldText(source?.text ?? '');
  const follow = scenes.find((s) => s?.type === 'follow');
  if (follow) {
    const words = foldText(`${follow.say} ${follow.show?.text ?? ''}`).split(/[^a-z0-9]+/).filter((w) => w.length >= 5 && !TOPIC_STOP.has(w));
    const tied = words.some((w) => folded.includes(w.slice(0, 5)));
    if (!tied) errors.push('la scena follow deve dare un motivo legato al tema di questo articolo, con le sue parole (non «segui il profilo» e basta)');
  }
  scenes.forEach((scene, index) => {
    const found = SECOND_PERSON_ONLY.exec(`${scene?.say ?? ''}`);
    if (found) errors.push(`scena ${index + 1}: la voce parla sempre al «tu» (trovato «${found[0]}»): niente «voi» e niente «Lei»`);
  });
  const outro = scenes.at(-1);
  if (outro?.type === 'outro') {
    const question = String(outro.show?.question ?? '');
    if (OUTRO_OPEN_ENDED.test(question)) errors.push('la domanda finale deve avere una risposta in una o due parole, non «cosa ne pensi?»');
    if (question.trim().split(/\s+/u).length > OUTRO_QUESTION_MAX_WORDS) errors.push(`la domanda finale è troppo lunga: al massimo ${OUTRO_QUESTION_MAX_WORDS} parole`);
  }
  return errors;
}

/** Everything a candidate script must satisfy, structure first, then the facts. */
export function checkArticleScript(script, source, { hooks, hookChoice, today = null, publishedAt = null, wordRange = null } = {}) {
  const long = script.profile === 'long' ? VIDEO_LIMITS.longProfile : null;
  const structure = validateScriptStructure(script, {
    words: wordRange ?? (long ? long.words : ARTICLE_WORDS),
    minDistinctTypes: ARTICLE_MIN_DISTINCT_TYPES,
    editorial: long ? { ...ARTICLE_EDITORIAL, sceneCount: null } : ARTICLE_EDITORIAL,
    ...(long ? { sceneRange: long.scenes } : {}),
  });
  const facts = validateScriptFacts(script, source.text);
  const hookErrors = checkHooks(hooks, hookChoice, script);
  const editorial = checkArticleEditorial(script, source);
  const repeated = checkRepeatedSentences(script);
  const stale = today ? checkScriptFreshness(script, { today, publishedAt, sourceText: source.text }) : [];
  const discoveryErrors = script.searchKeywordSource ? checkDiscovery(script) : [];
  const errors = [...stale, ...discoveryErrors, ...hookErrors, ...structure.errors, ...editorial, ...repeated, ...facts.errors];
  return {
    ok: errors.length === 0,
    errors,
    stale: stale.length > 0,
    words: structure.words,
    checkedClaims: facts.checked,
  };
}

/** Closing card of an article video when the model did not write its own «Mandalo a». */
export const DISCOVERY_OUTRO = Object.freeze({ question: 'Mandalo a chi fa il frontaliere', lead: 'Mandalo a chi fa il frontaliere.', closing: 'Trovi l’articolo sul sito.' });
const SENDS_ON = /\bmandalo a\s/iu;

/**
 * The closing line without its questions. A line that already sends the video on keeps the model's words; otherwise the
 * fixed sentence goes first, in the form closest to the length the model wrote: the whole script has a word floor and
 * ceiling, and a scene has its own.
 */
function closingSay(say) {
  const kept = spokenSentences(say).filter((sentence) => !sentence.includes('?'));
  const candidates = (SENDS_ON.test(kept.join(' ')) ? [kept] : [[DISCOVERY_OUTRO.lead, ...kept], [DISCOVERY_OUTRO.lead, DISCOVERY_OUTRO.closing], [DISCOVERY_OUTRO.lead]])
    .map((sentences) => sentences.join(' '));
  const fitting = candidates.filter((candidate) => countWords(candidate) <= KIT_LIMITS.sayWords.max);
  const distance = (candidate) => Math.abs(countWords(candidate) - countWords(say));
  return (fitting.length ? fitting : [DISCOVERY_OUTRO.lead]).reduce((best, candidate) => (distance(candidate) < distance(best) ? candidate : best));
}

/**
 * The discovery rules a program can satisfy on its own: the free models fail them round after round.
 * Quiz fields leave a hook that is not a quiz; a first card without the keyword the voice says shows the spoken
 * question; a closing card without «Mandalo a» gets the fixed one.
 * A scene of another type is left as it is, so the structure check still names the real problem.
 */
export function repairDiscovery(scenes, hookFamily, keyword = null) {
  return scenes.map((scene, i) => {
    if (i === 0 && scene.type === 'hook') {
      const { options, wrong, ...rest } = scene.show ?? {};
      const show = hookFamily === 'quiz' ? scene.show ?? {} : rest;
      const question = spokenSentences(scene.say)[0] ?? '';
      const wanted = keyword ?? question;
      const missing = holdsKeyword(question, wanted) && !holdsKeyword(show.title, wanted);
      const title = tidyForDisplay(question);
      return { ...scene, show: missing && [...title].length <= KIT_LIMITS['hook.title'] ? { ...show, title } : show };
    }
    if (i === scenes.length - 1 && scene.type === 'outro') {
      const invites = /^mandalo a\s/iu.test(scene.show?.question ?? '');
      if (invites && SENDS_ON.test(scene.say ?? '') && !String(scene.say).includes('?')) return scene;
      return { ...scene, say: closingSay(scene.say), show: invites ? scene.show : { ...scene.show, question: DISCOVERY_OUTRO.question } };
    }
    return scene;
  });
}

const KEYWORD_ERROR = 'scena 1: la parola chiave deve comparire nella prima frase e sul titolo iniziale';

/** The voice says «20000 franchi» and the card shows «20.000 franchi»: the same keyword. */
const keywordForm = (value) => foldText(stripThousandsSeparators(String(value ?? ''))).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function holdsKeyword(value, keyword) {
  const wanted = keywordForm(keyword);
  return wanted !== '' && ` ${keywordForm(value)} `.includes(` ${wanted} `);
}

function checkDiscovery(script) {
  const errors = [];
  const hook = script.scenes[0];
  const firstSentence = spokenSentences(hook?.say)[0] ?? '';
  const spoken = holdsKeyword(firstSentence, script.searchKeyword);
  if (!spoken || !holdsKeyword(hook?.show?.title, script.searchKeyword)) {
    const room = KIT_LIMITS['hook.title'];
    const length = [...tidyForDisplay(firstSentence)].length;
    errors.push(`${KEYWORD_ERROR}${spoken && length > room ? ` (la domanda ha ${length} caratteri e il titolo ne contiene ${room}: accorciala)` : ''}`);
  }
  if (!firstSentence.endsWith('?') || script.scenes.reduce((n, scene) => n + (String(scene.say).match(/\?/gu) ?? []).length, 0) !== 1) {
    errors.push('serve una sola domanda nel parlato, nella prima frase del gancio');
  }
  const outro = script.scenes.at(-1);
  if (!/^mandalo a\s/iu.test(outro?.show?.question ?? '') || !/\bmandalo a\s/iu.test(outro?.say ?? '')) {
    errors.push('scena finale: inizia la card con «Mandalo a» e dillo nel parlato');
  }
  if (script.hashtags.length < 3) errors.push('hashtags: indica il luogo e uno o due temi distinti oltre a #frontalieri');
  const { options, wrong } = hook?.show ?? {};
  if (script.hookFamily === 'quiz') {
    if (!Array.isArray(options) || !Array.isArray(wrong) || new Set(wrong).size !== options.length - 1
        || wrong.some((i) => !Number.isInteger(i) || i < 0 || i >= options.length)) {
      errors.push('scena 1 quiz: indicare gli indici wrong di tutte le opzioni eccetto la risposta corretta');
    }
  } else if (options || wrong) errors.push('scena 1: options e wrong sono riservati al gancio quiz');
  return errors;
}

/** Counts every model call of a run; past the ceiling the run stops with an error, it never passes unchecked. */
export function createCallBudget(max = MAX_MODEL_CALLS) {
  return {
    used: 0,
    max,
    take(what) {
      if (this.used >= max) throw new ExplainerScriptError(`tetto di invocazioni del modello raggiunto (${max}): ${what}`);
      this.used += 1;
    },
  };
}

/** The script with another hook as its opening: the voice says it and the card shows it. */
export function withHook(script, hooks, index) {
  const text = normalizeHook(hooks[index] ?? '');
  const first = script.scenes[0];
  if (!text || text.length > 64 || first?.type !== 'hook') return null;
  const hookFamily = DISCOVERY_FAMILIES[index];
  const { options, wrong, ...show } = first.show;
  if (script.searchKeywordSource && hookFamily === 'quiz' && !options) return null;
  const card = script.searchKeywordSource && hookFamily !== 'quiz' ? show : first.show;
  return { ...script,
    ...(script.searchKeywordSource ? {
      hookFamily,
      ...(script.searchKeywordSource === 'domanda' ? { searchKeyword: spokenSentences(text)[0] } : {}),
    } : {}),
    scenes: [{ ...first, say: text, show: { ...card, title: tidyForDisplay(text) } }, ...script.scenes.slice(1)],
  };
}

const supersededError = ({ motivo }) => `notizia superata: ${motivo || 'il fatto centrale è già passato'}`;

/**
 * Asked once per article, before its first draft: of the 15 articles dropped for age up to 31 December 2026, 13 were
 * found out by the review of a finished script, after three or four rounds of writing each.
 *
 * It only saves that work. A model that does not answer, an unreadable reply or a verdict without a passage of the
 * source leaves the article to the writer, and the review of the script still rules on its currency.
 *
 * @returns {Promise<string|null>} why the article is superseded, or null
 */
async function screenFreshness({ pick, source, when, screen, budget, log }) {
  budget.take(`attualità di ${pick.slug}`);
  let reply;
  try {
    reply = parseFreshnessResponse(await screen(buildFreshnessMessages({ source, when }), { slug: pick.slug, round: 0, purpose: 'freshness' }));
  } catch (error) {
    reply = { error: String(error.message).slice(0, 120) };
  }
  if (!reply.error && reply.value.verdetto !== 'superata') return null;
  if (!reply.error && quoteInSource(reply.value.citazione, source.text)) return supersededError(reply.value);
  log(`↪️  ${pick.slug}: attualità non decisa prima di scrivere (${reply.error ?? 'manca il passaggio della fonte'}), la giudica il revisore`);
  return null;
}

/**
 * The meaning check of one script that passed the deterministic validators.
 * One call to the reviewer, separate from the writer's, plus one retry for an
 * invalid reply. An unavailable provider or a second invalid reply stops the
 * video (ExplainerScriptError): there is no silent pass.
 *
 * @returns {Promise<{ errors: string[], script: object, hooks: { options: string[], choice: number, swapped: boolean },
 *   meaning: object }>} `errors` are what the writer must fix; `script` may have a better hook swapped in
 */
export async function reviewMeaning({ wordRange = null, script, source, hooks, hookChoice, slug, round, verify, prompt, budget, when = null, log = () => {} }) {
  if (typeof verify !== 'function') throw new ExplainerScriptError('controllo del senso non configurato: il video non si produce senza');
  const claims = extractClaims(script);
  const reviewPrompt = script.searchKeywordSource
    ? `${prompt}\n\nVerifica domande e risposte del quiz contro la fonte. La keyword è un tema, quindi non costituisce prova di alcuna affermazione.`
    : prompt;
  const messages = buildMeaningMessages({ prompt: reviewPrompt, source, claims, hooks, script, when });
  let parsed;
  let reason = '';
  for (let attempt = 0; attempt <= MAX_REVIEW_RETRIES; attempt += 1) {
    budget.take(`revisione del senso di ${slug}`);
    let raw;
    try {
      raw = await verify(messages, { slug, round, purpose: 'verify' });
    } catch (error) {
      throw new ExplainerScriptError(`revisore del senso non disponibile: ${String(error.message).slice(0, 160)}`);
    }
    parsed = parseMeaningResponse(raw, { claims, hooks, requireFreshness: Boolean(when?.today) });
    if (!parsed.error) break;
    reason = parsed.error;
    log(`⚠️  ${slug} giro ${round}: ${parsed.error}${attempt < MAX_REVIEW_RETRIES ? ', richiedo' : ''}`);
  }
  if (parsed.error) throw new ExplainerScriptError(`controllo del senso non riuscito: ${reason}`);

  // The article may be a news item whose moment has passed: it is dropped whole, with no correction round (the writer
  // cannot make an old consultation current), and the next article of the ranking is tried.
  const freshness = parsed.value.freshness;
  if (freshness?.verdetto === 'superata') {
    return {
      superseded: true,
      errors: [supersededError(freshness)],
      script,
      hooks: { options: hooks, choice: hookChoice, swapped: false },
      meaning: { calls: budget.used, freshness, claims: [], hooks: [], hookChoice: { writer: hookChoice, final: hookChoice, swapped: false } },
    };
  }

  const ruled = ruleOnMeaning({ parsed: parsed.value, claims, source });
  // The best supported hook opens the video; the writer's own choice wins ties. A hook that fails the deterministic
  // hook rules once swapped in is skipped for the next one.
  const ranking = rankHooks(ruled.hooks, hookChoice);
  let finalScript = script;
  let choice = hookChoice;
  let swapped = false;
  for (const index of ranking) {
    if (index === hookChoice) break;
    const candidate = withHook(script, hooks, index);
    if (!candidate) continue;
    const check = checkArticleScript(candidate, source, { hooks, hookChoice: index, today: when?.today ?? null, publishedAt: when?.publishedAt ?? null, wordRange });
    if (!check.ok) continue;
    finalScript = candidate;
    choice = index;
    swapped = true;
    break;
  }
  // the opening scene was replaced by a supported hook: what was said about the old one no longer applies
  const errors = ruled.errors.filter((_, i) => !(swapped && ruled.claims.filter((c) => !c.ok)[i].scene === 1));
  const kept = swapped ? ruled.hooks[choice].ok : ruled.hooks[hookChoice].ok;
  if (!swapped && !kept && !errors.some((e) => e.startsWith('senso, scena 1'))) {
    errors.push(`senso, scena 1 (voce): il gancio scelto «${hooks[hookChoice]}» non è sostenuto dalla fonte. Scegli un gancio che la fonte sostiene.`);
  }
  const meaning = {
    calls: budget.used,
    claims: ruled.claims.map(({ n, scene, channel, text, verdetto, citazione, correzione, motivo }) => ({ n, scene, channel, text, verdetto, citazione, correzione, motivo })),
    hooks: ruled.hooks.map((h, i) => ({ g: i, text: hooks[i], verdetto: h.verdetto, ok: h.ok, citazione: h.citazione, concretezza: h.concretezza, posta: h.posta, sorpresa: h.sorpresa, punti: h.punti })),
    hookChoice: { writer: hookChoice, final: choice, swapped },
    ...(freshness ? { freshness } : {}),
  };
  return { errors, script: finalScript, hooks: { options: hooks, choice, swapped }, meaning };
}

/**
 * Write and validate the script of ONE article: first draft plus up to
 * `maxCorrections` corrections, and `nearMissRounds` more while at most MAX_PATCH_SCENES errors are left
 * and each answer changes them, within the same ceiling of model calls. Never throws for a rejected script.
 *
 * A Search Console query that two answers in a row could not fit in the spoken question (`search.keyword`) gives way
 * to the question itself, as a query too long for the hook already does; `search` is changed for the rest of the run.
 *
 * A correction asks for the WHOLE script again only when the errors are about the script as a whole or about more than
 * MAX_PATCH_SCENES scenes; otherwise the model is asked for just those scenes, which is faster and cannot break the
 * rest.
 *
 * @returns {Promise<{ ok: true, script: object, attempts: object[] }|{ ok: false, attempts: object[], unavailable?: boolean, superseded?: boolean }>}
 */
export async function writeScriptForArticle({ pick, source, day, prompt, profile = 'standard', generate, verify, screen = null, meaningPrompt = loadMeaningPrompt(), budget = createCallBudget(), maxCorrections = MAX_CORRECTION_ROUNDS, attempts = [], when = null, search = null, durationRewrite = null, nearMissRounds = durationRewrite ? 0 : NEAR_MISS_ROUNDS, log = () => {} }) {
  const wordRange = durationRewrite?.range ?? null;
  let previous = durationRewrite?.previous ?? null; // the model's last answer, as sent back to it
  let previousValue = null; // the same, parsed (scenes, hooks, hookChoice)
  let errors = durationRewrite
    ? [`La lettura misurata dura ${durationRewrite.seconds.toFixed(2)} secondi. Riscrivi l'intero copione con ${wordRange.min}–${wordRange.max} parole, idealmente ${wordRange.target}. Togli incisi e ripetizioni, conserva soggetto, condizioni, numeri e unità della fonte.`]
    : [];
  let patchScenes = null;
  let nearMiss = false; // one or two errors left, and not the ones of the round before
  let lastErrors = null;
  const today = when?.today ?? null;
  const publishedAt = when?.publishedAt ?? null;
  const past = screen && today ? await screenFreshness({ pick, source, when, screen, budget, log }) : null;
  if (past) {
    attempts.push({ slug: pick.slug, round: 0, ok: false, errors: [past] });
    log(`⏭️  ${pick.slug}: ${past}`);
    return { ok: false, attempts, superseded: true };
  }
  for (let round = 0; round <= maxCorrections + nearMissRounds; round += 1) {
    if (round > maxCorrections && !(nearMiss && budget.max - budget.used >= NEAR_MISS_CALLS_LEFT)) break;
    const messages = buildArticleMessages({ prompt, source, previous, errors, when, patchScenes, search });
    let raw;
    budget.take(`copione di ${pick.slug}`);
    try {
      raw = await generate(messages, { slug: pick.slug, round, purpose: durationRewrite ? 'duration-rewrite' : patchScenes ? 'patch' : 'write' });
    } catch (error) {
      attempts.push({ slug: pick.slug, round, ok: false, errors: [`modello non disponibile: ${String(error.message).slice(0, 160)}`] });
      log(`⚠️  ${pick.slug} giro ${round}: modello non disponibile (${String(error.message).slice(0, 120)})`);
      return { ok: false, attempts, unavailable: true };
    }
    const parsed = patchScenes ? applyScenePatch(raw, previousValue, patchScenes) : parseModelScript(raw);
    if (parsed.error) {
      errors = [parsed.error];
      previous = String(raw ?? '').slice(0, 6000);
      patchScenes = null; // a patch that cannot be read: the next round writes the whole script again
      previousValue = null;
      nearMiss = false;
      attempts.push({ slug: pick.slug, round, ok: false, errors });
      log(`↩️  ${pick.slug} giro ${round}: ${roundErrors(errors)}`);
      continue;
    }
    const tidied = copyChosenHook({ ...parsed.value, scenes: tidyForVoice(parsed.value.scenes) }).scenes
      .map((scene) => ({ ...scene, show: tidyForDisplay(scene.show) }));
    const compose = () => ({
      ...scriptEnvelope({
        kind: 'article',
        day,
        sourceUrl: `${SITE_URL}${pick.path}/`,
        sourceLabel: shortLabel(source.title || pick.title),
      }),
      ...(profile === 'long' ? { profile } : {}),
      scenes: search ? repairDiscovery(tidied, DISCOVERY_FAMILIES[parsed.value.hookChoice], search.keyword) : tidied,
      summary: String(parsed.value.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
      ...(search ? {
        searchKeyword: search.keyword ?? spokenSentences(parsed.value.scenes[0]?.say)[0] ?? '',
        searchKeywordSource: search.keyword ? 'gsc' : 'domanda',
        hookFamily: DISCOVERY_FAMILIES[parsed.value.hookChoice],
        hashtags: explainerDiscoveryHashtags('article', parsed.value.hashtags),
      } : {}),
    });
    const check = (candidate) => checkArticleScript(candidate, source, { hooks: parsed.value.hooks, hookChoice: parsed.value.hookChoice, today, publishedAt, wordRange });
    let script = compose();
    let verdict = check(script);
    if (search?.keyword && round > 0 && verdict.errors.includes(KEYWORD_ERROR) && !holdsKeyword(spokenSentences(script.scenes[0]?.say)[0], search.keyword)) {
      search.keyword = null;
      log(`↪️  ${pick.slug}: la query non entra nella domanda, uso la domanda`);
      script = compose();
      verdict = check(script);
    }
    const attempt = { slug: pick.slug, round, ok: verdict.ok, errors: verdict.errors, words: verdict.words, checkedClaims: verdict.checkedClaims };
    attempts.push(attempt);
    // an old news item told as current cannot be corrected by rewording it: the article is dropped, the next one is tried
    if (verdict.stale) {
      log(`⏭️  ${pick.slug} giro ${round}: notizia scaduta (${roundErrors(verdict.errors)})`);
      return { ok: false, attempts, superseded: true };
    }
    const keep = JSON.stringify({ hooks: parsed.value.hooks, hookChoice: parsed.value.hookChoice, summary: script.summary, scenes: parsed.value.scenes, hashtags: parsed.value.hashtags });
    if (verdict.ok) {
      // the fact validator passed: now the meaning (a number in the right place, with its condition)
      const review = await reviewMeaning({
        script, source, hooks: parsed.value.hooks, hookChoice: parsed.value.hookChoice, slug: pick.slug, round, verify, prompt: meaningPrompt, budget, when, log, wordRange,
      });
      attempt.meaning = review.meaning;
      if (review.superseded) {
        attempt.ok = false;
        attempt.errors = review.errors;
        log(`⏭️  ${pick.slug} giro ${round}: ${roundErrors(review.errors)}`);
        return { ok: false, attempts, superseded: true };
      }
      if (review.errors.length === 0) {
        log(`✅ ${pick.slug} giro ${round}: copione valido (${verdict.words} parole, ${verdict.checkedClaims} dati verificati, ${review.meaning.claims.length} affermazioni sostenute dalla fonte${review.hooks.swapped ? `, gancio ${review.hooks.choice} al posto del ${parsed.value.hookChoice}` : ''})`);
        return { ok: true, script: review.script, attempts, hooks: review.hooks, meaning: review.meaning };
      }
      attempt.ok = false;
      attempt.errors = review.errors;
      log(`↩️  ${pick.slug} giro ${round}: il senso non regge in ${review.errors.length} punti (${roundErrors(review.errors)})`);
      errors = review.errors;
    } else {
      log(`↩️  ${pick.slug} giro ${round}: ${verdict.errors.length} errori (${roundErrors(verdict.errors)})`);
      errors = verdict.errors;
    }
    const found = JSON.stringify(errors);
    nearMiss = errors.length <= MAX_PATCH_SCENES && found !== lastErrors;
    lastErrors = found;
    previous = keep;
    previousValue = { hooks: parsed.value.hooks, hookChoice: parsed.value.hookChoice, summary: script.summary, scenes: parsed.value.scenes, hashtags: parsed.value.hashtags };
    const correction = articleCorrection(script, errors, verdict.words);
    patchScenes = correction.patchScenes;
    errors = [...correctionErrors(errors, script), ...correction.guidance];
    if (patchScenes) log(`✂️  ${pick.slug}: correzione delle sole scene ${patchScenes.join(', ')}`);
  }
  return { ok: false, attempts };
}

/**
 * Walk the ranking: the first unused article whose script passes wins.
 *
 * An article is skipped, without using one of the `maxArticles` tries and without a model call, when its own text tells
 * a deadline that is already past (a news item whose moment has gone). `screen` asks the model the same of the whole
 * article with one call, before its first draft; one whose script or reviewer says the central fact is superseded is
 * dropped the same way, after the calls already spent.
 *
 * `superseded` and `rejected` (every correction round spent, no valid script) are given back with the result and with
 * the error: the caller remembers them, so the next pass of the day does not start from the same articles.
 *
 * @param {{ candidates: object[], recent: Set<string>, day: string,
 *   fetchSource: (pick: object) => Promise<{title:string,text:string,publishedAt?:string,updatedAt?:string}|null>,
 *   generate: (messages: object[], meta: object) => Promise<string>,
 *   screen?: ((messages: object[], meta: object) => Promise<string>)|null, today?: string|null,
 *   prompt?: string, maxArticles?: number, maxCorrections?: number, log?: Function }} opts
 */
export async function buildArticleScript({ candidates, recent, day, fetchSource, topSearchQuery, generate, verify, screen = null, today = null, profile = 'standard', prompt = loadArticlePrompt(ARTICLE_PROMPT_PATH, profile), meaningPrompt = loadMeaningPrompt(), maxArticles = MAX_ARTICLES, maxCorrections = MAX_CORRECTION_ROUNDS, maxModelCalls = MAX_MODEL_CALLS, log = () => {} }) {
  const allAttempts = [];
  const budget = createCallBudget(maxModelCalls);
  let tried = 0;
  const superseded = [];
  const rejected = [];
  for (const pick of candidates || []) {
    if (recent.has(pick.slug)) continue;
    if (tried >= maxArticles) break;
    let source;
    try {
      source = await fetchSource(pick);
    } catch (error) {
      log(`⚠️  ${pick.slug}: fonte non leggibile (${String(error.message).slice(0, 100)})`);
      source = null;
    }
    if (!source) {
      allAttempts.push({ slug: pick.slug, round: 0, ok: false, errors: ['articolo non leggibile o troppo corto'] });
      continue; // an unreadable article does not use one of the three tries
    }
    const when = today ? { today, publishedAt: source.publishedAt ?? null, updatedAt: source.updatedAt ?? null } : null;
    if (when) {
      const past = sourceFreshnessProblems(source.text, { today, publishedAt: when.publishedAt });
      if (past.length) {
        const why = `notizia scaduta: «${past[0].phrase}» (${past[0].date}, oggi è ${today})`;
        log(`⏭️  ${pick.slug}: ${why}`);
        allAttempts.push({ slug: pick.slug, round: 0, ok: false, superseded: true, errors: [why] });
        superseded.push({ slug: pick.slug, motivo: why });
        continue; // a stale article does not use one of the three tries and costs no model call
      }
    }
    tried += 1;
    const articleAttempts = [];
    let search = null;
    if (topSearchQuery) {
      search = { keyword: null };
      try {
        const keyword = await topSearchQuery(pick.path);
        if (keyword && countWords(keyword) <= ARTICLE_EDITORIAL.hookMaxWords && [...keyword].length <= KIT_LIMITS['hook.title']) {
          search.keyword = keyword;
        } else if (keyword) log(`↪️  ${pick.slug}: query troppo lunga per il gancio, uso la domanda`);
      } catch {
        log(`↪️  ${pick.slug}: query GSC indisponibile, uso la domanda`);
      }
    }
    let result;
    try {
      result = await writeScriptForArticle({ pick, source, day, prompt, profile, generate, verify, screen, meaningPrompt, budget, maxCorrections, attempts: articleAttempts, when, search, log });
    } catch (error) {
      // a reviewer that is down or incoherent stops the run: keep what was tried for the artifact
      if (error instanceof ExplainerScriptError) {
        error.attempts = [...allAttempts, ...articleAttempts];
        error.superseded = superseded;
        error.rejected = rejected;
      }
      throw error;
    }
    allAttempts.push(...result.attempts);
    if (result.ok) {
      // The word limits only estimate the length: figures and acronyms are read in full, so the same number of words
      // measured 58 s in one script and 63 s in another (2026-12-29 and 30). The measured take says how many fit.
      const rewriteForDuration = async ({ range, seconds }) => {
        const retry = await writeScriptForArticle({
          pick, source, day, profile, generate, verify, meaningPrompt, budget,
          prompt: loadArticlePrompt(ARTICLE_PROMPT_PATH, profile, range), maxCorrections: profile === 'long' ? 0 : 1,
          attempts: allAttempts, when, search, log,
          durationRewrite: { range, seconds, previous: {
            scenes: result.script.scenes, summary: result.script.summary, hashtags: result.script.hashtags,
            hooks: result.hooks.options, hookChoice: result.hooks.choice,
          } },
        });
        if (!retry.ok) throw new ExplainerScriptError(`riscrittura per la durata ${profile} non verificata`, { attempts: allAttempts });
        return { script: retry.script, meaning: { ...retry.meaning, modelCalls: budget.used } };
      };
      return {
        script: result.script, pick, source, attempts: allAttempts, superseded, rejected, hooks: result.hooks,
        meaning: { ...result.meaning, modelCalls: budget.used }, ...(when ? { when } : {}),
        rewriteForDuration,
      };
    }
    if (result.unavailable) {
      throw new ExplainerScriptError('nessun modello di testo disponibile per scrivere il copione', { attempts: allAttempts, superseded, rejected });
    }
    if (result.superseded) {
      // the reason is the last error of the article's last attempt; a result without one must not stop the run
      superseded.push({ slug: pick.slug, motivo: String(result.attempts?.at(-1)?.errors?.at(-1) ?? 'notizia superata') });
      tried -= 1; // dropped for age, not for quality: the try is given back
    } else {
      rejected.push({ slug: pick.slug, motivo: String(result.attempts?.at(-1)?.errors?.[0] ?? 'copione non valido').slice(0, 200) });
    }
  }
  const slugs = [...new Set(allAttempts.map((a) => a.slug))];
  throw new ExplainerScriptError(
    tried === 0
      ? `nessun articolo candidato non ancora usato con testo leggibile${superseded.length ? ` e attuale (${superseded.length} scartati perché la notizia è superata)` : ''}`
      : `nessun copione ha superato il controllo sui fatti (articoli provati: ${slugs.join(', ')})`,
    { attempts: allAttempts, superseded, rejected },
  );
}
