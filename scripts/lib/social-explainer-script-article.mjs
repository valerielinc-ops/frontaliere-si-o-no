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
import { validateScriptFacts } from './social-explainer-facts.mjs';
import {
  ARTICLE_MIN_DISTINCT_TYPES,
  ARTICLE_WORDS,
  scriptEnvelope,
  validateScriptStructure,
} from './social-explainer-script.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ARTICLE_PROMPT_PATH = path.join(__dirname, 'social-explainer-article-prompt.md');

export const MAX_ARTICLES = 3;
export const MAX_CORRECTION_ROUNDS = 2;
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
  return readFileSync(file, 'utf8').trim();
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

/** Everything a candidate script must satisfy, structure first, then the facts. */
export function checkArticleScript(script, source) {
  const structure = validateScriptStructure(script, { words: ARTICLE_WORDS, minDistinctTypes: ARTICLE_MIN_DISTINCT_TYPES, editorial: true });
  const facts = validateScriptFacts(script, source.text);
  return {
    ok: structure.ok && facts.ok,
    errors: [...structure.errors, ...facts.errors],
    words: structure.words,
    checkedClaims: facts.checked,
  };
}

/**
 * Write and validate the script of ONE article: first draft plus up to
 * `maxCorrections` corrections. Never throws for a rejected script.
 *
 * @returns {Promise<{ ok: true, script: object, attempts: object[] }|{ ok: false, attempts: object[] }>}
 */
export async function writeScriptForArticle({ pick, source, day, prompt, generate, maxCorrections = MAX_CORRECTION_ROUNDS, log = () => {} }) {
  const attempts = [];
  let previous = null;
  let errors = [];
  for (let round = 0; round <= maxCorrections; round += 1) {
    const messages = buildArticleMessages({ prompt, source, previous, errors });
    let raw;
    try {
      raw = await generate(messages, { slug: pick.slug, round });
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
    const verdict = checkArticleScript(script, source);
    attempts.push({ slug: pick.slug, round, ok: verdict.ok, errors: verdict.errors, words: verdict.words, checkedClaims: verdict.checkedClaims });
    if (verdict.ok) {
      log(`✅ ${pick.slug} giro ${round}: copione valido (${verdict.words} parole, ${verdict.checkedClaims} dati verificati)`);
      return { ok: true, script, attempts };
    }
    log(`↩️  ${pick.slug} giro ${round}: ${verdict.errors.length} errori (${verdict.errors[0]})`);
    previous = JSON.stringify({ summary: script.summary, scenes: parsed.value.scenes });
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
export async function buildArticleScript({ candidates, recent, day, fetchSource, generate, prompt = loadArticlePrompt(), maxArticles = MAX_ARTICLES, maxCorrections = MAX_CORRECTION_ROUNDS, log = () => {} }) {
  const allAttempts = [];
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
    const result = await writeScriptForArticle({ pick, source, day, prompt, generate, maxCorrections, log });
    allAttempts.push(...result.attempts);
    if (result.ok) return { script: result.script, pick, source, attempts: allAttempts };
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
