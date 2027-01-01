/**
 * social-explainer-meaning-check.mjs — the blocking check of MEANING for the
 * `article` explainer script.
 *
 * The fact validator (social-explainer-facts.mjs) proves that every number,
 * date and acronym of a script is in the source. It cannot prove that a
 * sentence still MEANS what the source says: the right number can sit in a
 * false sentence, or lose the condition that makes it true (a maximum valid
 * only with the minimum deductible, a rule for «new» frontier workers only).
 * Nobody approves these videos by hand, so a second model call, separate from
 * the one that wrote the script, reads the source and the numbered claims of
 * the script (never the writer's reasoning) and rules on each one.
 *
 *   - the verdict is `sostenuta` | `non sostenuta` | `condizione mancante`;
 *   - a `sostenuta` verdict needs a LITERAL quotation, and the code checks it
 *     is really in the source (normalised); if it is not, the claim counts as
 *     `non sostenuta`;
 *   - a reply that is not valid, or an unavailable provider, is an error: the
 *     video is not produced, never passed silently;
 *   - the same call scores the three hooks (concreteness, stakes, surprise)
 *     and the best hook that the source supports opens the video.
 *
 * The model call is injected (`verify`). Nothing here touches the network.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripCodeFences } from './llm-json-repair.mjs';
import { foldText } from './social-explainer-facts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MEANING_PROMPT_PATH = path.join(__dirname, 'social-explainer-meaning-prompt.md');

export const VERDICT_OK = 'sostenuta';
export const VERDICTS = Object.freeze([VERDICT_OK, 'non sostenuta', 'condizione mancante']);
/** A quotation shorter than this (normalised) proves nothing: «3 mesi» would match half of the articles. */
export const MIN_QUOTE_CHARS = 14;
const MAX_QUOTE_CHARS = 400;

/** What makes an article still worth telling today: one text for the reviewer and for the question asked before writing. */
export const FRESHNESS_RULES_PATH = path.join(__dirname, 'social-explainer-freshness-rules.md');
const loadFreshnessRules = () => readFileSync(FRESHNESS_RULES_PATH, 'utf8').trim();

export function loadMeaningPrompt(file = MEANING_PROMPT_PATH) {
  return readFileSync(file, 'utf8').trim().replace('{{ATTUALITA}}', loadFreshnessRules);
}

// ───────────────────────── the claims ─────────────────────────

/** Scenes whose words carry no claim about the article: an invitation to follow and the closing question. */
const NON_FACTUAL_SCENES = new Set(['follow', 'outro']);
/** Sentences that only invite: follow, read the article, comment. */
const INVITATION = /^(?:seguimi|segui(?:ci)?|iscriviti|leggi|trovi|trovate|scrivilo|scrivimi|dimmelo|commenta|salva|condividi|mandagli|mandalo|vai sul sito|link in bio)(?![\p{L}])|(?<![\p{L}])link in bio(?![\p{L}])|articolo completo/iu;

/** Sentence boundaries that are not «art. 9» or «n. 3»: the next sentence starts with a capital or a guillemet. */
export function splitSentences(text) {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+(?=[A-ZÀ-ÖØ-Ý«"“])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** True when a sentence can be true or false about the article. */
export function isFactualSentence(sentence) {
  const text = String(sentence ?? '').trim();
  if (!text || /\?\s*$/u.test(text)) return false; // a question asserts nothing
  if (INVITATION.test(text)) return false;
  return text.split(/\s+/u).length >= 3;
}

const joinParts = (parts) => parts.filter((p) => p !== undefined && p !== null && String(p).trim() !== '').join(' ');
const measure = (m) => joinParts([m?.label, m?.value, m?.unit]);

/** What a card says, as plain sentences-to-check: one per item that carries a statement. */
export function cardClaims(scene) {
  const show = scene?.show ?? {};
  switch (scene?.type) {
    case 'hook': return [joinParts([show.title])];
    case 'number': return [joinParts([`${show.label ?? ''}:`, show.value, show.unit, show.note ? `(${show.note})` : ''])];
    case 'percent': return [joinParts([`${show.value} per cento`, `— ${show.label ?? ''}`, show.restLabel ? `(il resto: ${show.restLabel})` : ''])];
    case 'compare': return [joinParts([show.title ? `${show.title}:` : '', measure(show.left), 'contro', measure(show.right)])];
    case 'date': return [joinParts([show.label ? `${show.label}:` : '', show.day, show.month, show.year])];
    case 'steps': return [...(show.items ?? [])];
    case 'document': return [joinParts([`${show.title ?? ''}:`, ...(show.lines ?? [])])];
    case 'recap': return (show.rows ?? []).map((r) => joinParts([r.badge ? `${r.badge}:` : '', r.text]));
    default: return [];
  }
}

/**
 * The numbered claims of an article script: every factual sentence of the
 * voice and every statement drawn on a card. Questions, invitations to follow
 * and the closing scene are left out, deterministically.
 *
 * @returns {Array<{ n: number, scene: number, channel: 'voce'|'card', text: string }>}
 */
export function extractClaims(script) {
  const claims = [];
  (script?.scenes ?? []).forEach((scene, index) => {
    if (NON_FACTUAL_SCENES.has(scene?.type)) return;
    for (const sentence of splitSentences(scene?.say)) {
      if (isFactualSentence(sentence)) claims.push({ scene: index + 1, channel: 'voce', text: sentence });
    }
    for (const text of cardClaims(scene)) {
      if (text && text.trim().length > 2) claims.push({ scene: index + 1, channel: 'card', text: text.replace(/\s+/g, ' ').trim() });
    }
  });
  return claims.map((claim, i) => ({ n: i + 1, ...claim }));
}

// ───────────────────────── asking the model ─────────────────────────

/** «OGGI» and the dates of the article, in the words the reviewer is told to read them in; nothing when unknown. */
export function whenBlock(when) {
  if (!when?.today) return '';
  const lines = [`OGGI (giorno in cui il video esce): ${when.today}`];
  lines.push(`PUBBLICAZIONE DELL'ARTICOLO: ${when.publishedAt || 'non nota'}`);
  if (when.updatedAt) lines.push(`ULTIMO AGGIORNAMENTO DELL'ARTICOLO: ${when.updatedAt}`);
  return `${lines.join('\n')}\n\n`;
}

/** The reviewer's answer about how current the article is. */
export const FRESHNESS_VERDICTS = Object.freeze(['attuale', 'superata']);

/**
 * The reviewer sees the source, the three hooks and the numbered claims grouped by scene, each scene with what a
 * viewer hears and reads together: nothing of the writer's work beyond that. A condition said in the same scene
 * counts as said; a condition said in another scene does not.
 */
export function buildMeaningMessages({ prompt, source, claims, hooks, script = null, when = null }) {
  const scenes = [...new Set(claims.map((c) => c.scene))];
  const blocks = scenes.map((sceneNo) => {
    const scene = script?.scenes?.[sceneNo - 1];
    const context = scene
      ? `  CONTESTO (voce): ${scene.say}\n  CONTESTO (card): ${cardClaims(scene).join(' | ') || '—'}\n`
      : '';
    const lines = claims.filter((c) => c.scene === sceneNo).map((c) => `  [${c.n}] (${c.channel}) ${c.text}`).join('\n');
    return `SCENA ${sceneNo}\n${context}${lines}`;
  });
  const hookList = hooks.map((h, i) => `[G${i}] ${h}`).join('\n');
  return [
    { role: 'system', content: prompt },
    { role: 'user', content: `${whenBlock(when)}FONTE:\n${source.text}\n\nAFFERMAZIONI DA CONTROLLARE, PER SCENA:\n${blocks.join('\n\n')}\n\nGANCI:\n${hookList}\n\nRispondi con il JSON richiesto.` },
  ];
}

/** The one question asked before a script is written: is the central fact of this article still current? */
export function buildFreshnessMessages({ source, when }) {
  const system = `Decidi se un articolo sul lavoro frontaliero tra Italia e Svizzera si può ancora raccontare oggi in un video. Non scrivere il video.

${loadFreshnessRules()}

Rispondi SOLO con un oggetto JSON valido, senza testo prima o dopo:
{"attualita": {"verdetto": "attuale", "motivo": "una frase", "citazione": "passaggio LETTERALE della FONTE con la data o il fatto che decide"}}
Per "superata" la citazione è obbligatoria: se non riesci a copiare dalla FONTE il passaggio che lo dimostra, il verdetto è "attuale".
Nei valori stringa non usare il carattere " : per le citazioni interne usa «guillemet».`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: `${whenBlock(when)}FONTE:\n${source.text}\n\nRispondi con il JSON richiesto.` },
  ];
}

/** Lowercase, no accents, no punctuation, single spaces: what a quotation is compared on. */
export function normalizeForQuote(text) {
  return foldText(String(text ?? '')).replace(/[^a-z0-9%]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The quotation must be a real, long enough passage of the source. */
export function quoteInSource(quote, sourceText) {
  const needle = normalizeForQuote(quote);
  if (needle.length < MIN_QUOTE_CHARS) return false;
  return normalizeForQuote(sourceText).includes(needle);
}

const INVALID_JSON = 'la risposta del revisore non è un JSON valido';

/** The JSON object of a reply, or null. */
function parseReply(raw) {
  try {
    const text = stripCodeFences(String(raw ?? '')).trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    return JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
  } catch {
    return null;
  }
}

/** The «attualita» field: its value, null when absent, or an error when its verdict is not one of the two. */
function readFreshness(data) {
  const fresh = data?.attualita;
  if (!fresh || typeof fresh !== 'object') return { value: null };
  const verdict = String(fresh.verdetto ?? '').trim().toLowerCase();
  if (!FRESHNESS_VERDICTS.includes(verdict)) return { error: 'verdetto non valido per l\'attualità dell\'articolo' };
  return { value: { verdetto: verdict, motivo: String(fresh.motivo ?? '').slice(0, 300), citazione: String(fresh.citazione ?? '').slice(0, MAX_QUOTE_CHARS) } };
}

const NO_FRESHNESS = 'la risposta del revisore non ha il campo «attualita»';

/** @returns {{ value: { verdetto: string, motivo: string, citazione: string } }|{ error: string }} */
export function parseFreshnessResponse(raw) {
  const data = parseReply(raw);
  if (!data) return { error: INVALID_JSON };
  const fresh = readFreshness(data);
  return fresh.error || fresh.value ? fresh : { error: NO_FRESHNESS };
}

/**
 * @returns {{ value: { claims: object[], hooks: object[] } }|{ error: string }}
 */
export function parseMeaningResponse(raw, { claims, hooks, requireFreshness = false }) {
  const data = parseReply(raw);
  if (!data) return { error: INVALID_JSON };
  const verdictOf = (v) => (VERDICTS.includes(String(v ?? '').trim().toLowerCase()) ? String(v).trim().toLowerCase() : null);
  const answers = Array.isArray(data?.affermazioni) ? data.affermazioni : null;
  if (!answers) return { error: 'la risposta del revisore non ha il campo «affermazioni»' };
  const byN = new Map();
  for (const a of answers) {
    const verdict = verdictOf(a?.verdetto);
    if (!Number.isInteger(a?.n) || !verdict) return { error: `verdetto non valido per l'affermazione ${a?.n ?? '?'}` };
    byN.set(a.n, { n: a.n, verdetto: verdict, citazione: String(a.citazione ?? '').slice(0, MAX_QUOTE_CHARS), correzione: String(a.correzione ?? '').slice(0, 300) });
  }
  const missing = claims.filter((c) => !byN.has(c.n)).map((c) => c.n);
  if (missing.length) return { error: `il revisore non ha risposto alle affermazioni ${missing.join(', ')}` };

  const hookAnswers = Array.isArray(data?.ganci) ? data.ganci : [];
  const byG = new Map();
  const score = (x) => (Number.isInteger(x) && x >= 0 && x <= 3 ? x : null);
  for (const g of hookAnswers) {
    const verdict = verdictOf(g?.verdetto);
    const parts = [score(g?.concretezza), score(g?.posta), score(g?.sorpresa)];
    if (!Number.isInteger(g?.g) || !verdict || parts.includes(null)) return { error: `valutazione non valida per il gancio ${g?.g ?? '?'}` };
    byG.set(g.g, { g: g.g, verdetto: verdict, citazione: String(g.citazione ?? '').slice(0, MAX_QUOTE_CHARS), concretezza: parts[0], posta: parts[1], sorpresa: parts[2] });
  }
  const missingHooks = hooks.map((_, i) => i).filter((i) => !byG.has(i));
  if (missingHooks.length) return { error: `il revisore non ha valutato i ganci ${missingHooks.join(', ')}` };
  // how current the article is, when the reviewer was told today's date: the answer is then mandatory
  const fresh = readFreshness(data);
  if (fresh.error) return { error: fresh.error };
  const freshness = fresh.value;
  if (!freshness && requireFreshness) return { error: NO_FRESHNESS };
  return { value: { claims: claims.map((c) => byN.get(c.n)), hooks: hooks.map((_, i) => byG.get(i)), freshness } };
}

// ───────────────────────── ruling ─────────────────────────

/** The claim counts as supported only with a verdict `sostenuta` AND a quotation found in the source. */
export function rule(answer, sourceText) {
  if (answer.verdetto !== VERDICT_OK) return { ...answer, ok: false, motivo: answer.verdetto };
  if (!quoteInSource(answer.citazione, sourceText)) {
    return { ...answer, verdetto: 'non sostenuta', ok: false, motivo: 'la citazione non esiste nella fonte' };
  }
  return { ...answer, ok: true, motivo: VERDICT_OK };
}

/**
 * @returns {{ claims: object[], hooks: object[], errors: string[] }} every claim and hook with its ruling;
 *   `errors` are the claims that are not supported, worded for the correction round.
 */
export function ruleOnMeaning({ parsed, claims, source }) {
  const ruledClaims = claims.map((claim, i) => ({ ...claim, ...rule(parsed.claims[i], source.text), n: claim.n }));
  const ruledHooks = parsed.hooks.map((hook) => {
    const ruled = rule(hook, source.text);
    return { ...ruled, punti: hook.concretezza + hook.posta + hook.sorpresa };
  });
  const errors = ruledClaims.filter((c) => !c.ok).map((c) => {
    const why = c.motivo === 'la citazione non esiste nella fonte'
      ? 'non sostenuta (la citazione data non è nella fonte)'
      : c.verdetto;
    const fix = c.correzione ? ` Correzione: ${c.correzione}` : '';
    const where = c.citazione && c.motivo !== 'la citazione non esiste nella fonte' ? ` La fonte dice: «${c.citazione}».` : '';
    return `senso, scena ${c.scene} (${c.channel}): «${c.text}» è ${why}.${where}${fix}`;
  });
  return { claims: ruledClaims, hooks: ruledHooks, errors };
}

/**
 * The best hook that the source supports, by concreteness + stakes + surprise.
 * A tie keeps the writer's own choice, then the lowest index.
 *
 * @returns {number[]} hook indexes, best first (only supported hooks)
 */
export function rankHooks(ruledHooks, currentChoice) {
  return ruledHooks
    .map((hook, index) => ({ hook, index }))
    .filter(({ hook }) => hook.ok)
    .sort((a, b) => (b.hook.punti - a.hook.punti) || ((b.index === currentChoice) - (a.index === currentChoice)) || (a.index - b.index))
    .map(({ index }) => index);
}
