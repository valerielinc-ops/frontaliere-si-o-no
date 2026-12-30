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
import { readFileSync } from 'node:fs';

import { countWords } from './social-explainer-speech.mjs';

export const EXPLAINER_SCRIPT_VERSION = 1;
export const EXPLAINER_VARIANT = 'explainer-v1';
export const EXPLAINER_KINDS = Object.freeze(['article', 'job', 'border']);
export const SCENE_TYPES = Object.freeze([
  'hook', 'number', 'compare', 'percent', 'date', 'steps', 'document', 'map', 'ranking', 'follow', 'recap', 'outro',
]);
/**
 * The length of a video lives in ONE file (social-explainer-limits.json): every video is also a story, 60 s at most.
 * The kit's contract allows more (110–200 words); this is the stricter limit of the pipeline.
 */
export const VIDEO_LIMITS = Object.freeze(JSON.parse(readFileSync(new URL('./social-explainer-limits.json', import.meta.url), 'utf8')));
/** Words pronounced in the whole video. */
export const SCRIPT_WORDS = Object.freeze({ min: VIDEO_LIMITS.spokenWords.min, max: VIDEO_LIMITS.spokenWords.max });
export const SCENES_RANGE = Object.freeze({ min: 6, max: 10 });
/** Article scripts are written to a tighter target than the contract allows. */
export const ARTICLE_WORDS = Object.freeze({ min: VIDEO_LIMITS.articleMinSpokenWords, max: VIDEO_LIMITS.spokenWords.max });
export const ARTICLE_MIN_DISTINCT_TYPES = 5;
export const MAX_SENTENCE_WORDS = 24;
/** What an article video must be: a hook of at most 10 words, sentences of at most 14, 8–9 scenes, a big number. */
export const ARTICLE_EDITORIAL = Object.freeze({
  hookMaxWords: 10,
  sentenceMaxWords: 14,
  sceneCount: Object.freeze({ min: 8, max: 9 }),
  requireBigNumber: true,
});

/** Longest strings the video kit lays out (scripts/social-video/lib/script-schema.mjs, LIMITS). */
export const KIT_LIMITS = Object.freeze({
  sayWords: { min: 3, max: 48 },
  'hook.title': 64, 'hook.kicker': 28,
  'steps.title': 40, 'steps.items': 60,
  'compare.label': 20, 'compare.unit': 8, 'compare.title': 40,
  'ranking.title': 40, 'ranking.itemTitle': 34, 'ranking.subtitle': 34, 'ranking.value': 14,
  'map.title': 40, 'map.value': 14,
  'recap.title': 40, 'recap.badge': 12, 'recap.text': 52,
  'follow.text': 70, 'outro.question': 60, 'outro.cta': 40,
  'number.label': 40, 'number.unit': 8, 'number.note': 60,
  'percent.label': 40, 'percent.restLabel': 32, 'date.label': 40,
  'document.title': 40, 'document.line': 64, 'document.stamp': 16, 'hook.option': 22,
});

/** Length errors against the kit's limits, so a too-long label fails here and not at render time. */
export function kitLimitErrors(scene, label) {
  const errors = [];
  const check = (value, key, what) => {
    if (typeof value === 'string' && [...value.trim()].length > KIT_LIMITS[key]) errors.push(`${label}: ${what} troppo lungo (${[...value.trim()].length} > ${KIT_LIMITS[key]}): «${value}»; riscrivilo in al più ${KIT_LIMITS[key]} caratteri (un nome lungo si abbrevia: «Villa Principe Leopoldo» → «Villa Leopoldo»)`);
  };
  const show = scene.show ?? {};
  const words = countWords(scene.say);
  if (words < KIT_LIMITS.sayWords.min || words > KIT_LIMITS.sayWords.max) errors.push(`${label}: il parlato di una scena ha da ${KIT_LIMITS.sayWords.min} a ${KIT_LIMITS.sayWords.max} parole (ora ${words})`);
  switch (scene.type) {
    case 'hook': check(show.title, 'hook.title', 'title'); check(show.kicker, 'hook.kicker', 'kicker'); (show.options ?? []).forEach((o) => check(o, 'hook.option', 'option')); break;
    case 'steps': check(show.title, 'steps.title', 'title'); (show.items ?? []).forEach((i) => check(i, 'steps.items', 'item')); break;
    case 'compare':
      check(show.title, 'compare.title', 'title');
      for (const side of [show.left, show.right]) { check(side?.label, 'compare.label', 'label'); check(side?.unit, 'compare.unit', 'unit'); }
      break;
    case 'ranking':
      check(show.title, 'ranking.title', 'title');
      (show.items ?? []).forEach((i) => { check(i.title, 'ranking.itemTitle', 'title'); check(i.subtitle, 'ranking.subtitle', 'subtitle'); check(i.value, 'ranking.value', 'value'); });
      break;
    case 'map': check(show.title, 'map.title', 'title'); (show.pins ?? []).forEach((p) => check(p.value, 'map.value', 'value')); break;
    case 'recap': check(show.title, 'recap.title', 'title'); (show.rows ?? []).forEach((r) => { check(r.badge, 'recap.badge', 'badge'); check(r.text, 'recap.text', 'text'); }); break;
    case 'follow': check(show.text, 'follow.text', 'text'); break;
    case 'outro': check(show.question, 'outro.question', 'question'); check(show.cta, 'outro.cta', 'cta'); break;
    case 'percent': check(show.label, 'percent.label', 'label'); check(show.restLabel, 'percent.restLabel', 'restLabel'); break;
    case 'date': check(show.label, 'date.label', 'label'); break;
    case 'document': check(show.title, 'document.title', 'title'); (show.lines ?? []).forEach((l) => check(l, 'document.line', 'line')); check(show.stamp, 'document.stamp', 'stamp'); break;
    case 'number': check(show.label, 'number.label', 'label'); check(show.unit, 'number.unit', 'unit'); check(show.note, 'number.note', 'note'); break;
    default: break;
  }
  return errors;
}

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const list = (value, min, max) => Array.isArray(value) && value.length >= min && value.length <= max;
// the kit draws the two bars from the figures: a text here passed the writer's check and stopped the build afterwards
const side = (s) => s && typeof s === 'object' && text(s.label) && finite(s.value) && s.value >= 0 && text(s.unit);

/** Per-type check of `show`: returns an error string or null. */
const SHOW_CHECKS = Object.freeze({
  hook: (s) => (text(s.title) ? (s.options === undefined || list(s.options, 2, 3) ? null : 'hook.options deve avere 2 o 3 voci') : 'hook.title mancante'),
  number: (s) => (text(s.label) && finite(s.value) && text(s.unit) ? null : 'number richiede label, value (numero) e unit'),
  compare: (s) => (side(s.left) && side(s.right) ? null : 'compare richiede left e right con label, value (numero da 0 in su, senza testo) e unit'),
  percent: (s) => (finite(s.value) && s.value >= 0 && s.value <= 100 && text(s.label) ? null : 'percent richiede value tra 0 e 100 e label'),
  date: (s) => (finite(s.day) && text(s.month) && finite(s.year) ? null : 'date richiede day, month (nome del mese) e year'),
  steps: (s) => (text(s.title) && list(s.items, 2, 4) && s.items.every(text) ? null : 'steps richiede title e 2-4 items'),
  document: (s) => (text(s.title) && list(s.lines, 1, 3) && s.lines.every(text) ? null : 'document richiede title e 1-3 lines'),
  map: (s) => (text(s.title) && list(s.pins, 1, 6) && s.pins.every((p) => text(p?.place)) ? null : 'map richiede title e da 1 a 6 pins con place'),
  ranking: (s) => {
    if (!(text(s.title) && list(s.items, 2, 5) && s.items.every((i) => Number.isInteger(i?.rank) && text(i?.title)))) return 'ranking richiede title e da 2 a 5 items con rank intero e title';
    const ranks = s.items.map((i) => i.rank).sort((a, b) => a - b);
    return ranks.every((r, i) => r === i + 1) ? null : `ranking: i rank di una scena sono 1..${s.items.length} senza salti (una classifica intera per scena)`;
  },
  follow: (s) => (text(s.text) ? null : 'follow.text mancante'),
  recap: (s) => (text(s.title) && list(s.rows, 2, 4) && s.rows.every((r) => text(r?.badge) && text(r?.text)) ? null : 'recap richiede title e rows con badge e text'),
  outro: (s) => (text(s.question) && text(s.cta) ? null : 'outro richiede question e cta'),
});

/** Sentences of a spoken text (full stop, question or exclamation mark). */
export function spokenSentences(say) {
  return String(say ?? '').split(/(?<=[.!?…])\s+/u).map((s) => s.trim()).filter(Boolean);
}

export function scriptWordCount(script) {
  return (script?.scenes ?? []).reduce((sum, scene) => sum + countWords(scene?.say), 0);
}

/**
 * A hook that works. The check is a vocabulary check, so the vocabulary is data: the validator and the writer's prompt
 * both read these lists (the prompt shows them, the validator builds its patterns from them), never a copy.
 */
export const HOOK_STAKE_WORDS = Object.freeze([
  'franchi', 'franco', 'chf', 'euro', 'soldi', 'stipendio', 'stipendi', 'tasse', 'imposta', 'imposte', 'multa', 'perdi', 'perdere',
  'rischi', 'rischio', 'pagare', 'paghi', 'costa', 'costo', 'scadenza', 'scade', 'scadono', 'entro', 'giorni', 'mesi', 'anni', 'ore',
  'falso', 'falsa', 'mito', 'non è vero', 'non è così', 'non serve', 'non devi', 'non basta', 'sbagli', 'sbagliato', 'sbagliata',
  'errore', 'errori', 'in realtà', 'invece', 'davvero', 'nessuno', 'nessuna', 'mai',
]);
/** Openers that say nothing: they are the questions every video starts with. */
export const HOOK_GENERIC_OPENERS = Object.freeze([
  'sai', 'sapevi', 'ti sei mai chiesto', 'ti sei mai chiesta', 'hai mai', 'vuoi sapere', 'vuoi scoprire', 'scopri', 'oggi parliamo',
  'in questo video', 'ciao', 'benvenuti', 'ecco', 'parliamo',
]);
/** One example the validator accepts and one it refuses (the tests run both through the validator: they cannot drift). */
export const HOOK_EXAMPLES = Object.freeze({
  accepted: 'Perdi 450 franchi se aspetti il 31 ottobre.',
  refused: 'Sai che il bonus bici ha una scadenza?',
  refusedBecause: 'apre con una formula generica («Sai che…?»)',
  refusedNoStakes: 'Il bonus bici non è per tutti.',
  refusedNoStakesBecause: 'non contiene né una cifra né una parola della lista: il controllo non la riconosce come posta in gioco',
});
const wordsPattern = (words) => words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const HOOK_STAKES = new RegExp(`\\d|(?<![\\p{L}])(?:${wordsPattern(HOOK_STAKE_WORDS)})(?![\\p{L}])`, 'iu');
const HOOK_GENERIC = new RegExp(`^\\s*(?:${wordsPattern(HOOK_GENERIC_OPENERS)})(?![\\p{L}])`, 'iu');

/** The hook rules in the words of the validator: the error messages and the prompt both use them. */
export const HOOK_STAKES_RULE = `il gancio (prima scena) deve smentire una convinzione o mettere in gioco soldi o una scadenza: contiene una cifra oppure una di queste parole: ${HOOK_STAKE_WORDS.join(', ')}`;
export const hookMatchesStakes = (say) => HOOK_STAKES.test(String(say ?? ''));
export const hookIsGeneric = (say) => HOOK_GENERIC.test(String(say ?? ''));

/**
 * Structural validation of a script.
 *
 * @param {object} script
 * @param {{ words?: {min:number,max:number}, minDistinctTypes?: number, requireMidFollow?: boolean, editorial?: boolean }} [opts]
 *   `editorial` adds the article-only rules (hook with a question or a myth in
 *   few words, short sentences, a `follow` scene in the middle).
 * @returns {{ ok: boolean, errors: string[], words: number }}
 */
export function validateScriptStructure(script, { words = SCRIPT_WORDS, minDistinctTypes = 0, editorial = false, sceneRange = SCENES_RANGE } = {}) {
  const errors = [];
  if (!script || typeof script !== 'object') return { ok: false, errors: ['il copione non è un oggetto'], words: 0 };
  if (script.version !== EXPLAINER_SCRIPT_VERSION) errors.push(`version deve essere ${EXPLAINER_SCRIPT_VERSION}`);
  if (!text(script.id)) errors.push('id mancante');
  if (!EXPLAINER_KINDS.includes(script.kind)) errors.push(`kind deve essere uno tra ${EXPLAINER_KINDS.join(', ')}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(script.day ?? ''))) errors.push('day deve essere YYYY-MM-DD');
  if (!/^https:\/\/frontaliereticino\.ch\//.test(String(script.sourceUrl ?? ''))) errors.push('sourceUrl deve essere un URL di frontaliereticino.ch');
  if (!text(script.sourceLabel)) errors.push('sourceLabel mancante');
  const scenes = Array.isArray(script.scenes) ? script.scenes : [];
  if (scenes.length < sceneRange.min || scenes.length > sceneRange.max) {
    errors.push(`servono da ${sceneRange.min} a ${sceneRange.max} scene (ora ${scenes.length})`);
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
    errors.push(...kitLimitErrors(scene, `${label} (${scene.type})`));
  });
  if (scenes[0] && scenes[0].type !== 'hook') errors.push('la prima scena deve essere di tipo hook');
  if (scenes.length && scenes[scenes.length - 1].type !== 'outro') errors.push("l'ultima scena deve essere di tipo outro");
  if (scenes.slice(1, -1).some((s) => s?.type === 'hook' || s?.type === 'outro')) errors.push('hook e outro compaiono una sola volta, all\'inizio e alla fine');

  const total = scriptWordCount(script);
  if (total < words.min || total > words.max) {
    errors.push(`il parlato deve avere da ${words.min} a ${words.max} parole (ora ${total})${total > words.max && script.profile !== 'long' ? `: oltre ${words.max} il video supera i ${VIDEO_LIMITS.storyMaxSeconds} secondi e non entra in una storia` : ''}`);
  }
  const distinct = new Set(scenes.map((s) => s?.type)).size;
  if (distinct < minDistinctTypes) errors.push(`servono almeno ${minDistinctTypes} tipi di scena diversi (ora ${distinct})`);

  if (editorial) {
    const rules = typeof editorial === 'object' ? editorial : {};
    const hookMax = rules.hookMaxWords ?? 18;
    const sentenceMax = rules.sentenceMaxWords ?? MAX_SENTENCE_WORDS;
    const hook = scenes[0];
    if (hook?.type === 'hook') {
      if (!hookMatchesStakes(hook.say)) errors.push(`scena 1: ${HOOK_STAKES_RULE} (una domanda generica non basta)`);
      if (hookIsGeneric(hook.say)) errors.push(`scena 1: il gancio non può aprire con una formula generica (${HOOK_GENERIC_OPENERS.slice(0, 6).map((w) => `«${w}…»`).join(', ')}): parti dal fatto`);
      if (countWords(hook.say) > hookMax) errors.push(`il gancio deve stare nei primi 4 secondi: al massimo ${hookMax} parole (ora ${countWords(hook.say)})`);
    }
    if (rules.sceneCount && (scenes.length < rules.sceneCount.min || scenes.length > rules.sceneCount.max)) {
      errors.push(`servono da ${rules.sceneCount.min} a ${rules.sceneCount.max} scene (ora ${scenes.length})`);
    }
    if (rules.requireBigNumber && !scenes.some((s) => s?.type === 'number' || s?.type === 'percent')) {
      errors.push('manca un numero grande: serve almeno una scena «number» o «percent» con il dato principale della fonte');
    }
    const followAt = scenes.findIndex((s) => s?.type === 'follow');
    if (followAt < 0) errors.push('manca la scena follow («segui» con un motivo) a metà video');
    else if (followAt < 2 || followAt > scenes.length - 3) errors.push('la scena follow va a metà video, non in apertura o in chiusura');
    const outro = scenes[scenes.length - 1];
    if (outro?.type === 'outro' && !script.searchKeywordSource && !/\?\s*$/.test(String(outro.show?.question ?? ''))) errors.push('outro.question deve essere una domanda (finisce con «?»)');
    scenes.forEach((scene, index) => {
      for (const sentence of spokenSentences(scene?.say)) {
        if (countWords(sentence) > sentenceMax) errors.push(`scena ${index + 1}: frase troppo lunga per essere parlata (${countWords(sentence)} parole, al massimo ${sentenceMax}): «${sentence.slice(0, 60)}…»`);
      }
    });
  }
  return { ok: errors.length === 0, errors, words: total };
}

// ───────────────────────── the same thing said twice ─────────────────────────

/** Words that carry no content when two sentences are compared. */
const REPEAT_STOP = new Set(['il', 'lo', 'la', 'le', 'gli', 'un', 'una', 'uno', 'di', 'del', 'dei', 'della', 'delle', 'dello', 'degli', 'a', 'al', 'ai', 'alla', 'alle', 'allo', 'agli', 'da', 'dal', 'dai', 'dalla', 'dalle', 'in', 'nel', 'nei', 'nella', 'nelle', 'per', 'con', 'su', 'sul', 'sui', 'sulla', 'sulle', 'tra', 'fra', 'e', 'o', 'ma', 'che', 'non', 'si', 'ti', 'tu', 'è', 'sono', 'ha', 'hanno', 'durante', 'anche', 'poi', 'come', 'se', 'più', 'solo']);
export const REPEAT_RULE = Object.freeze({
  /** Scenes this far apart (or closer) must not say the same thing. */
  sceneDistance: 2,
  /** Shared content words, at least, for two sentences to count as the same sentence. */
  minShared: 4,
  /** Share of the shorter sentence's content words that the other one repeats. */
  minOverlap: 0.6,
  /** Scenes that may take the data up again: the summary and the closing invitation. */
  exemptTypes: Object.freeze(['recap', 'outro', 'follow']),
});

const contentWords = (sentence) => new Set(
  foldForCompare(sentence).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !REPEAT_STOP.has(w)),
);
function foldForCompare(text) {
  return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/**
 * Near-identical sentences in near scenes («Circa 140 dipendenti senza lavoro per quattro mesi.» then «Circa 140
 * dipendenti restano senza lavoro durante la chiusura.»): the video would say the same thing twice. The recap may take
 * the data up again, so it, the follow and the outro are not compared. Returns the errors, one per pair.
 */
export function checkRepeatedSentences(script) {
  const scenes = script?.scenes ?? [];
  const errors = [];
  const sentences = scenes.map((scene, index) => (REPEAT_RULE.exemptTypes.includes(scene?.type)
    ? []
    : spokenSentences(scene?.say).map((text) => ({ index, text, words: contentWords(text) }))));
  for (let i = 0; i < scenes.length; i += 1) {
    for (let j = i + 1; j < scenes.length && j - i <= REPEAT_RULE.sceneDistance; j += 1) {
      for (const a of sentences[i]) {
        for (const b of sentences[j]) {
          const shared = [...a.words].filter((w) => b.words.has(w));
          const smaller = Math.min(a.words.size, b.words.size);
          if (shared.length >= REPEAT_RULE.minShared && smaller > 0 && shared.length / smaller >= REPEAT_RULE.minOverlap) {
            errors.push(`scena ${j + 1}: ripete quasi parola per parola la scena ${i + 1} («${a.text}» / «${b.text}»): ogni scena dice una cosa nuova, riscrivi la scena ${j + 1} con un altro fatto della fonte`);
          }
        }
      }
    }
  }
  return errors;
}

/** The envelope shared by every kind of script (the scenes are added by the caller). */
export function scriptEnvelope({ kind, day, sourceUrl, sourceLabel, id = `${kind}-${day}` }) {
  return { version: EXPLAINER_SCRIPT_VERSION, id, kind, day, sourceUrl, sourceLabel };
}
