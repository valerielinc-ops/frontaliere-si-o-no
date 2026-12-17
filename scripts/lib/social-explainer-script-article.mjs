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
import { stripThousandsSeparators } from './social-explainer-speech.mjs';
import { foldText, validateScriptFacts } from './social-explainer-facts.mjs';
import {
  buildMeaningMessages,
  extractClaims,
  loadMeaningPrompt,
  parseMeaningResponse,
  rankHooks,
  ruleOnMeaning,
} from './social-explainer-meaning-check.mjs';
import {
  ARTICLE_EDITORIAL,
  ARTICLE_MIN_DISTINCT_TYPES,
  ARTICLE_WORDS,
  VIDEO_LIMITS,
  scriptEnvelope,
  validateScriptStructure,
} from './social-explainer-script.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ARTICLE_PROMPT_PATH = path.join(__dirname, 'social-explainer-article-prompt.md');

export const MAX_ARTICLES = 3;
export const MAX_CORRECTION_ROUNDS = 2;
/** A reviewer reply that is not valid JSON is asked for once more, then the video is not produced. */
export const MAX_REVIEW_RETRIES = 1;
/**
 * Hard ceiling on model calls (writing AND reviewing) for one run: three
 * articles × three drafts, each followed by one review. A retry of an invalid
 * review reply counts too.
 */
export const MAX_MODEL_CALLS = MAX_ARTICLES * (MAX_CORRECTION_ROUNDS + 1) * 2;
/** The model sees at most this many characters of the article (the router refuses prompts above ~8000 tokens). */
export const SOURCE_MAX_CHARS = 11_000;
const SITE_URL = 'https://frontaliereticino.ch';

export class ExplainerScriptError extends Error {
  /** @param {string} message @param {{ attempts?: object[] }} [detail] */
  constructor(message, { attempts = [] } = {}) {
    super(message);
    this.name = 'ExplainerScriptError';
    this.attempts = attempts;
  }
}

/** The prompt file, read once. */
export function loadArticlePrompt(file = ARTICLE_PROMPT_PATH) {
  return readFileSync(file, 'utf8').trim()
    .replaceAll('{{MIN_WORDS}}', String(ARTICLE_WORDS.min))
    .replaceAll('{{MAX_WORDS}}', String(ARTICLE_WORDS.max))
    .replaceAll('{{STORY_SECONDS}}', String(VIDEO_LIMITS.storyMaxSeconds));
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

export function buildArticleMessages({ prompt, source, previous = null, errors = [] }) {
  const messages = [
    { role: 'system', content: prompt },
    { role: 'user', content: `FONTE (articolo di frontaliereticino.ch):\n\n${source.text}\n\nScrivi il copione.` },
  ];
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

/** Parse the model's answer; returns { value } or { error }. */
export function parseModelScript(raw) {
  const cleaned = stripCodeFences(String(raw ?? ''));
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return { error: 'la risposta non contiene un oggetto JSON' };
  try {
    const value = JSON.parse(cleaned.slice(start, end + 1));
    if (!value || typeof value !== 'object' || !Array.isArray(value.scenes)) return { error: 'il JSON non ha l\'elenco «scenes»' };
    return { value };
  } catch (error) {
    return { error: `JSON non valido (${String(error.message).slice(0, 80)})` };
  }
}

/** `say` is read aloud: thousands separators out (1.250 → 1250) so a voice does not stumble. */
function tidyForVoice(scenes) {
  return scenes.map((scene) => ({
    ...scene,
    type: String(scene?.type ?? '').trim(),
    say: stripThousandsSeparators(String(scene?.say ?? '').replace(/\s+/g, ' ').trim()),
  }));
}

function shortLabel(title) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return 'frontaliereticino.ch';
  const cut = t.length > 70 ? `${t.slice(0, 70).replace(/\s+\S*$/, '')}…` : t;
  return `frontaliereticino.ch · ${cut}`;
}

const normalizeSentence = (text) => foldText(String(text ?? '')).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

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
    if (question.trim().split(/\s+/u).length > 9) errors.push('la domanda finale è troppo lunga: al massimo 9 parole');
  }
  return errors;
}

/** Everything a candidate script must satisfy, structure first, then the facts. */
export function checkArticleScript(script, source, { hooks, hookChoice } = {}) {
  const structure = validateScriptStructure(script, { words: ARTICLE_WORDS, minDistinctTypes: ARTICLE_MIN_DISTINCT_TYPES, editorial: ARTICLE_EDITORIAL });
  const facts = validateScriptFacts(script, source.text);
  const hookErrors = checkHooks(hooks, hookChoice, script);
  const editorial = checkArticleEditorial(script, source);
  const errors = [...hookErrors, ...structure.errors, ...editorial, ...facts.errors];
  return {
    ok: errors.length === 0,
    errors,
    words: structure.words,
    checkedClaims: facts.checked,
  };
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
  const text = String(hooks[index] ?? '').trim();
  const first = script.scenes[0];
  if (!text || text.length > 64 || first?.type !== 'hook') return null;
  return { ...script, scenes: [{ ...first, say: text, show: { ...first.show, title: text } }, ...script.scenes.slice(1)] };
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
export async function reviewMeaning({ script, source, hooks, hookChoice, slug, round, verify, prompt, budget, log = () => {} }) {
  if (typeof verify !== 'function') throw new ExplainerScriptError('controllo del senso non configurato: il video non si produce senza');
  const claims = extractClaims(script);
  const messages = buildMeaningMessages({ prompt, source, claims, hooks, script });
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
    parsed = parseMeaningResponse(raw, { claims, hooks });
    if (!parsed.error) break;
    reason = parsed.error;
    log(`⚠️  ${slug} giro ${round}: ${parsed.error}${attempt < MAX_REVIEW_RETRIES ? ', richiedo' : ''}`);
  }
  if (parsed.error) throw new ExplainerScriptError(`controllo del senso non riuscito: ${reason}`);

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
    const check = checkArticleScript(candidate, source, { hooks, hookChoice: index });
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
  };
  return { errors, script: finalScript, hooks: { options: hooks, choice, swapped }, meaning };
}

/**
 * Write and validate the script of ONE article: first draft plus up to
 * `maxCorrections` corrections. Never throws for a rejected script.
 *
 * @returns {Promise<{ ok: true, script: object, attempts: object[] }|{ ok: false, attempts: object[] }>}
 */
export async function writeScriptForArticle({ pick, source, day, prompt, generate, verify, meaningPrompt = loadMeaningPrompt(), budget = createCallBudget(), maxCorrections = MAX_CORRECTION_ROUNDS, attempts = [], log = () => {} }) {
  let previous = null;
  let errors = [];
  for (let round = 0; round <= maxCorrections; round += 1) {
    const messages = buildArticleMessages({ prompt, source, previous, errors });
    let raw;
    budget.take(`copione di ${pick.slug}`);
    try {
      raw = await generate(messages, { slug: pick.slug, round, purpose: 'write' });
    } catch (error) {
      attempts.push({ slug: pick.slug, round, ok: false, errors: [`modello non disponibile: ${String(error.message).slice(0, 160)}`] });
      log(`⚠️  ${pick.slug} giro ${round}: modello non disponibile (${String(error.message).slice(0, 120)})`);
      return { ok: false, attempts, unavailable: true };
    }
    const parsed = parseModelScript(raw);
    if (parsed.error) {
      errors = [parsed.error];
      previous = String(raw ?? '').slice(0, 6000);
      attempts.push({ slug: pick.slug, round, ok: false, errors });
      log(`↩️  ${pick.slug} giro ${round}: ${parsed.error}`);
      continue;
    }
    const script = {
      ...scriptEnvelope({
        kind: 'article',
        day,
        sourceUrl: `${SITE_URL}${pick.path}/`,
        sourceLabel: shortLabel(source.title || pick.title),
      }),
      scenes: tidyForVoice(parsed.value.scenes),
      summary: String(parsed.value.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
    };
    const verdict = checkArticleScript(script, source, { hooks: parsed.value.hooks, hookChoice: parsed.value.hookChoice });
    const attempt = { slug: pick.slug, round, ok: verdict.ok, errors: verdict.errors, words: verdict.words, checkedClaims: verdict.checkedClaims };
    attempts.push(attempt);
    if (verdict.ok) {
      // the fact validator passed: now the meaning (a number in the right place, with its condition)
      const review = await reviewMeaning({
        script, source, hooks: parsed.value.hooks, hookChoice: parsed.value.hookChoice, slug: pick.slug, round, verify, prompt: meaningPrompt, budget, log,
      });
      attempt.meaning = review.meaning;
      if (review.errors.length === 0) {
        log(`✅ ${pick.slug} giro ${round}: copione valido (${verdict.words} parole, ${verdict.checkedClaims} dati verificati, ${review.meaning.claims.length} affermazioni sostenute dalla fonte${review.hooks.swapped ? `, gancio ${review.hooks.choice} al posto del ${parsed.value.hookChoice}` : ''})`);
        return { ok: true, script: review.script, attempts, hooks: review.hooks, meaning: review.meaning };
      }
      attempt.ok = false;
      attempt.errors = review.errors;
      log(`↩️  ${pick.slug} giro ${round}: il senso non regge in ${review.errors.length} punti (${review.errors[0].slice(0, 140)})`);
      previous = JSON.stringify({ hooks: parsed.value.hooks, hookChoice: parsed.value.hookChoice, summary: script.summary, scenes: parsed.value.scenes });
      errors = review.errors;
      continue;
    }
    log(`↩️  ${pick.slug} giro ${round}: ${verdict.errors.length} errori (${verdict.errors[0]})`);
    previous = JSON.stringify({ hooks: parsed.value.hooks, hookChoice: parsed.value.hookChoice, summary: script.summary, scenes: parsed.value.scenes });
    errors = verdict.errors;
  }
  return { ok: false, attempts };
}

/**
 * Walk the ranking: the first unused article whose script passes wins.
 *
 * @param {{ candidates: object[], recent: Set<string>, day: string,
 *   fetchSource: (pick: object) => Promise<{title:string,text:string}|null>,
 *   generate: (messages: object[], meta: object) => Promise<string>,
 *   prompt?: string, maxArticles?: number, maxCorrections?: number, log?: Function }} opts
 */
export async function buildArticleScript({ candidates, recent, day, fetchSource, generate, verify, prompt = loadArticlePrompt(), meaningPrompt = loadMeaningPrompt(), maxArticles = MAX_ARTICLES, maxCorrections = MAX_CORRECTION_ROUNDS, maxModelCalls = MAX_MODEL_CALLS, log = () => {} }) {
  const allAttempts = [];
  const budget = createCallBudget(maxModelCalls);
  let tried = 0;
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
    tried += 1;
    const articleAttempts = [];
    let result;
    try {
      result = await writeScriptForArticle({ pick, source, day, prompt, generate, verify, meaningPrompt, budget, maxCorrections, attempts: articleAttempts, log });
    } catch (error) {
      // a reviewer that is down or incoherent stops the run: keep what was tried for the artifact
      if (error instanceof ExplainerScriptError) error.attempts = [...allAttempts, ...articleAttempts];
      throw error;
    }
    allAttempts.push(...result.attempts);
    if (result.ok) return { script: result.script, pick, source, attempts: allAttempts, hooks: result.hooks, meaning: { ...result.meaning, modelCalls: budget.used } };
    if (result.unavailable) {
      throw new ExplainerScriptError('nessun modello di testo disponibile per scrivere il copione', { attempts: allAttempts });
    }
  }
  const slugs = [...new Set(allAttempts.map((a) => a.slug))];
  throw new ExplainerScriptError(
    tried === 0
      ? 'nessun articolo candidato non ancora usato con testo leggibile'
      : `nessun copione ha superato il controllo sui fatti (articoli provati: ${slugs.join(', ')})`,
    { attempts: allAttempts },
  );
}
