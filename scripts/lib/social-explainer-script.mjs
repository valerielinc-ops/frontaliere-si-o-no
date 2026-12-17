/**
 * social-explainer-script.mjs — the shape of an explainer script and the
 * structural checks every script (LLM-written or deterministic) must pass
 * before the video kit is asked to build it.
 *
 * The contract lives in the video kit (scripts/social-video/lib/script-schema.mjs,
 * a separate PR); this module re-checks the part that THIS pipeline depends on
 * so that it can fail early, with errors a model can act on, and so its tests
 * need no kit on disk. The kit validates again at build time.
 */
import { countWords } from './social-explainer-speech.mjs';

export const EXPLAINER_SCRIPT_VERSION = 1;
export const EXPLAINER_VARIANT = 'explainer-v1';
export const EXPLAINER_KINDS = Object.freeze(['article', 'job', 'border']);
export const SCENE_TYPES = Object.freeze([
  'hook', 'number', 'compare', 'percent', 'date', 'steps', 'document', 'map', 'ranking', 'follow', 'recap', 'outro',
]);
/** Words pronounced in the whole video (contract: 110–200). */
export const SCRIPT_WORDS = Object.freeze({ min: 110, max: 200 });
export const SCENES_RANGE = Object.freeze({ min: 6, max: 10 });
/** Article scripts are written to a tighter target than the contract allows. */
export const ARTICLE_WORDS = Object.freeze({ min: 120, max: 190 });
export const ARTICLE_MIN_DISTINCT_TYPES = 5;
export const MAX_SENTENCE_WORDS = 24;

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const list = (value, min, max) => Array.isArray(value) && value.length >= min && value.length <= max;
const side = (s) => s && typeof s === 'object' && text(s.label) && (finite(s.value) || text(s.value)) && text(s.unit);

/** Per-type check of `show`: returns an error string or null. */
const SHOW_CHECKS = Object.freeze({
  hook: (s) => (text(s.title) ? (s.options === undefined || list(s.options, 2, 3) ? null : 'hook.options deve avere 2 o 3 voci') : 'hook.title mancante'),
  number: (s) => (text(s.label) && finite(s.value) && text(s.unit) ? null : 'number richiede label, value (numero) e unit'),
  compare: (s) => (side(s.left) && side(s.right) ? null : 'compare richiede left e right con label, value, unit'),
  percent: (s) => (finite(s.value) && s.value >= 0 && s.value <= 100 && text(s.label) ? null : 'percent richiede value tra 0 e 100 e label'),
  date: (s) => (finite(s.day) && text(s.month) && finite(s.year) ? null : 'date richiede day, month (nome del mese) e year'),
  steps: (s) => (text(s.title) && list(s.items, 2, 4) && s.items.every(text) ? null : 'steps richiede title e 2-4 items'),
  document: (s) => (text(s.title) && list(s.lines, 1, 3) && s.lines.every(text) ? null : 'document richiede title e 1-3 lines'),
  map: (s) => (text(s.title) && list(s.pins, 1, 8) && s.pins.every((p) => text(p?.place)) ? null : 'map richiede title e pins con place'),
  ranking: (s) => (text(s.title) && list(s.items, 1, 5) && s.items.every((i) => Number.isInteger(i?.rank) && text(i?.title)) ? null : 'ranking richiede title e items con rank intero e title'),
  follow: (s) => (text(s.text) ? null : 'follow.text mancante'),
  recap: (s) => (text(s.title) && list(s.rows, 1, 5) && s.rows.every((r) => text(r?.badge) && text(r?.text)) ? null : 'recap richiede title e rows con badge e text'),
  outro: (s) => (text(s.question) && text(s.cta) ? null : 'outro richiede question e cta'),
});

/** Sentences of a spoken text (full stop, question or exclamation mark). */
export function spokenSentences(say) {
  return String(say ?? '').split(/(?<=[.!?…])\s+/u).map((s) => s.trim()).filter(Boolean);
}

export function scriptWordCount(script) {
  return (script?.scenes ?? []).reduce((sum, scene) => sum + countWords(scene?.say), 0);
}

const HOOK_QUESTION_OR_MYTH = /\?|\b(falso|falsa|mito|smentit\w*|non è vero|non è così|sbagliat\w*|errore|errori|davvero|credi|pensi)\b/iu;

/**
 * Structural validation of a script.
 *
 * @param {object} script
 * @param {{ words?: {min:number,max:number}, minDistinctTypes?: number, requireMidFollow?: boolean, editorial?: boolean }} [opts]
 *   `editorial` adds the article-only rules (hook with a question or a myth in
 *   few words, short sentences, a `follow` scene in the middle).
 * @returns {{ ok: boolean, errors: string[], words: number }}
 */
export function validateScriptStructure(script, { words = SCRIPT_WORDS, minDistinctTypes = 0, editorial = false } = {}) {
  const errors = [];
  if (!script || typeof script !== 'object') return { ok: false, errors: ['il copione non è un oggetto'], words: 0 };
  if (script.version !== EXPLAINER_SCRIPT_VERSION) errors.push(`version deve essere ${EXPLAINER_SCRIPT_VERSION}`);
  if (!text(script.id)) errors.push('id mancante');
  if (!EXPLAINER_KINDS.includes(script.kind)) errors.push(`kind deve essere uno tra ${EXPLAINER_KINDS.join(', ')}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(script.day ?? ''))) errors.push('day deve essere YYYY-MM-DD');
  if (!/^https:\/\/frontaliereticino\.ch\//.test(String(script.sourceUrl ?? ''))) errors.push('sourceUrl deve essere un URL di frontaliereticino.ch');
  if (!text(script.sourceLabel)) errors.push('sourceLabel mancante');
  const scenes = Array.isArray(script.scenes) ? script.scenes : [];
  if (scenes.length < SCENES_RANGE.min || scenes.length > SCENES_RANGE.max) {
    errors.push(`servono da ${SCENES_RANGE.min} a ${SCENES_RANGE.max} scene (ora ${scenes.length})`);
  }
  scenes.forEach((scene, index) => {
    const label = `scena ${index + 1}`;
    if (!scene || typeof scene !== 'object') { errors.push(`${label}: non è un oggetto`); return; }
    if (!SCENE_TYPES.includes(scene.type)) { errors.push(`${label}: tipo «${scene.type}» sconosciuto (ammessi: ${SCENE_TYPES.join(', ')})`); return; }
    if (!text(scene.say)) errors.push(`${label} (${scene.type}): manca il testo parlato «say»`);
    if (!scene.show || typeof scene.show !== 'object') errors.push(`${label} (${scene.type}): manca «show»`);
    else {
      const problem = SHOW_CHECKS[scene.type](scene.show);
      if (problem) errors.push(`${label} (${scene.type}): ${problem}`);
    }
  });
  if (scenes[0] && scenes[0].type !== 'hook') errors.push('la prima scena deve essere di tipo hook');
  if (scenes.length && scenes[scenes.length - 1].type !== 'outro') errors.push("l'ultima scena deve essere di tipo outro");
  if (scenes.slice(1, -1).some((s) => s?.type === 'hook' || s?.type === 'outro')) errors.push('hook e outro compaiono una sola volta, all\'inizio e alla fine');

  const total = scriptWordCount(script);
  if (total < words.min || total > words.max) errors.push(`il parlato deve avere da ${words.min} a ${words.max} parole (ora ${total})`);
  const distinct = new Set(scenes.map((s) => s?.type)).size;
  if (distinct < minDistinctTypes) errors.push(`servono almeno ${minDistinctTypes} tipi di scena diversi (ora ${distinct})`);

  if (editorial) {
    const hook = scenes[0];
    if (hook?.type === 'hook') {
      if (!HOOK_QUESTION_OR_MYTH.test(String(hook.say))) errors.push('il gancio (prima scena) deve aprire con una domanda o una smentita');
      if (countWords(hook.say) > 18) errors.push('il gancio deve stare nei primi 5 secondi: al massimo 18 parole');
    }
    const followAt = scenes.findIndex((s) => s?.type === 'follow');
    if (followAt < 0) errors.push('manca la scena follow («segui» con un motivo) a metà video');
    else if (followAt < 2 || followAt > scenes.length - 3) errors.push('la scena follow va a metà video, non in apertura o in chiusura');
    const outro = scenes[scenes.length - 1];
    if (outro?.type === 'outro' && !/\?\s*$/.test(String(outro.show?.question ?? ''))) errors.push('outro.question deve essere una domanda (finisce con «?»)');
    scenes.forEach((scene, index) => {
      for (const sentence of spokenSentences(scene?.say)) {
        if (countWords(sentence) > MAX_SENTENCE_WORDS) errors.push(`scena ${index + 1}: frase troppo lunga per essere parlata (${countWords(sentence)} parole): «${sentence.slice(0, 60)}…»`);
      }
    });
  }
  return { ok: errors.length === 0, errors, words: total };
}

/** The envelope shared by every kind of script (the scenes are added by the caller). */
export function scriptEnvelope({ kind, day, sourceUrl, sourceLabel, id = `${kind}-${day}` }) {
  return { version: EXPLAINER_SCRIPT_VERSION, id, kind, day, sourceUrl, sourceLabel };
}
