// Forma, lunghezze e tipi scena del copione «explainer-v1».
// Valida SOLO la forma (il contratto: CONTRATTO.md → «Copione (JSON)»); le
// conseguenze grafiche (auto-fit, proporzioni) stanno in compose.mjs.
import { isKnownPlace } from './places.mjs';
import { CONFIG } from './config.mjs';

export const SCRIPT_VERSION = 1;
export const KINDS = ['article', 'job', 'border'];
export const SCENE_TYPES = [
  'hook', 'number', 'compare', 'percent', 'date', 'steps',
  'document', 'map', 'ranking', 'follow', 'recap', 'outro',
];
export const MONTHS_IT = [
  'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
];
export const TONES = ['ok', 'warn', 'bad'];
/** Oggetto animato del gancio (show.motif). Se manca si sceglie dal `kind` (vedi defaultMotif). */
export const MOTIFS = ['clock', 'queue', 'money', 'jobs', 'document', 'question'];
export function defaultMotif(kind, show = {}) {
  const fixed = CONFIG.rubrics[kind]?.motif;
  if (fixed) return fixed;
  // articoli: se il gancio parla di soldi, monete; se è una domanda, il punto interrogativo; altrimenti il documento col timbro
  const t = `${show.kicker ?? ''} ${show.title ?? ''}`.toLowerCase();
  if (/stipend|tredicesima|netto|franch|chf|imposta|tass|irpef|premi|costo|soldi|cassa|pension/u.test(t)) return 'money';
  if (/\?\s*$/u.test(show.title ?? '')) return 'question';
  return 'document';
}

/** Lunghezze massime (caratteri). Scelte perché l'auto-fit regga a ≥ 34 px. */
export const LIMITS = Object.freeze({
  words: { min: 110, max: 135 },
  scenes: { min: 6, max: 10 },
  say: { minWords: 3, maxWords: 48, rankingMaxWords: 80, rankingMaxChars: 640 },
  id: 64,
  sourceLabel: 80,
  sceneSource: 80,
  caption: 2200,
  hashtags: { max: 12, len: 40 },
  hook: { kicker: 40, title: 64, option: 22, options: { min: 2, max: 3 } },
  number: { label: 44, unit: 16, note: 60, text: 26 },
  compare: { title: 48, label: 24, unit: 16, note: 36 },
  percent: { label: 40, restLabel: 32 },
  date: { label: 40 },
  steps: { title: 40, item: 60, items: { min: 2, max: 4 } },
  document: { title: 40, line: 64, lines: { min: 1, max: 3 }, stamp: 16 },
  map: { title: 40, value: 14, pins: { min: 1, max: 6 } },
  ranking: { title: 44, itemTitle: 56, subtitle: 48, value: 24, items: { min: 1, max: 5 }, total: { min: 2, max: 5 } },
  follow: { text: 70 },
  recap: { title: 40, badge: 12, text: 60, rows: { min: 2, max: 4 } },
  outro: { question: 60, cta: 40, next: { max: 3, len: 24 } },
  emphasis: { max: 4, len: 24 },
});

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function countWords(text) {
  return String(text ?? '').trim().split(/\s+/u).filter(Boolean).length;
}

function checkStr(errors, path, v, { max, min = 1, optional = false } = {}) {
  if (v === undefined || v === null) {
    if (!optional) errors.push(`${path}: obbligatorio`);
    return;
  }
  if (!isStr(v)) return void errors.push(`${path}: deve essere una stringa`);
  const t = v.trim();
  if (t.length < min) return void errors.push(`${path}: vuoto`);
  if (CONTROL.test(v)) return void errors.push(`${path}: caratteri di controllo non ammessi`);
  if (/[<>]/u.test(v) && /<\s*\/?\s*[a-z!]/iu.test(v)) errors.push(`${path}: niente markup nel testo`);
  const len = [...t].length;
  if (len > max) errors.push(`${path}: troppo lungo (${len} > ${max})`);
}

function checkArr(errors, path, v, { min, max }) {
  if (!Array.isArray(v)) { errors.push(`${path}: deve essere un array`); return false; }
  if (v.length < min || v.length > max) errors.push(`${path}: servono da ${min} a ${max} elementi (${v.length})`);
  return true;
}

function checkNum(errors, path, v, { min = -1e9, max = 1e9, int = false, optional = false } = {}) {
  if (v === undefined || v === null) {
    if (!optional) errors.push(`${path}: obbligatorio`);
    return;
  }
  if (!isNum(v)) return void errors.push(`${path}: deve essere un numero finito`);
  if (int && !Number.isInteger(v)) errors.push(`${path}: deve essere intero`);
  if (v < min || v > max) errors.push(`${path}: fuori intervallo (${v} non in ${min}..${max})`);
}

const SHOW_VALIDATORS = {
  hook(e, p, s) {
    const L = LIMITS.hook;
    checkStr(e, `${p}.kicker`, s.kicker, { max: L.kicker, optional: true });
    checkStr(e, `${p}.title`, s.title, { max: L.title });
    if (s.motif !== undefined && !MOTIFS.includes(s.motif)) e.push(`${p}.motif: ${MOTIFS.join('|')}`);
    if (s.options !== undefined) {
      if (checkArr(e, `${p}.options`, s.options, L.options)) {
        s.options.forEach((o, i) => checkStr(e, `${p}.options[${i}]`, o, { max: L.option }));
      }
    }
    if (s.wrong !== undefined) {
      const n = Array.isArray(s.options) ? s.options.length : 0;
      if (!Array.isArray(s.wrong)) e.push(`${p}.wrong: deve essere un array di indici`);
      else {
        if (!n) e.push(`${p}.wrong: richiede options`);
        const seen = new Set();
        for (const w of s.wrong) {
          if (!Number.isInteger(w) || w < 0 || w >= n) e.push(`${p}.wrong: indice non valido (${w})`);
          else if (seen.has(w)) e.push(`${p}.wrong: indice ripetuto (${w})`);
          seen.add(w);
        }
        if (n && seen.size >= n) e.push(`${p}.wrong: deve restare almeno un'opzione giusta`);
      }
    }
  },
  number(e, p, s) {
    const L = LIMITS.number;
    checkStr(e, `${p}.label`, s.label, { max: L.label });
    if (isStr(s.value)) checkStr(e, `${p}.value`, s.value, { max: L.text });
    else checkNum(e, `${p}.value`, s.value);
    checkStr(e, `${p}.unit`, s.unit, { max: L.unit, optional: isStr(s.value) });
    checkNum(e, `${p}.decimals`, s.decimals, { min: 0, max: 3, int: true, optional: true });
    checkStr(e, `${p}.note`, s.note, { max: L.note, optional: true });
    if (s.spokenValue !== undefined) {
      checkStr(e, `${p}.spokenValue`, s.spokenValue, { max: 80 });
      if (!isNum(s.value)) e.push(`${p}.spokenValue: serve un valore numerico`);
    }
  },
  compare(e, p, s) {
    const L = LIMITS.compare;
    checkStr(e, `${p}.title`, s.title, { max: L.title, optional: true });
    for (const side of ['left', 'right']) {
      const o = s[side];
      if (!isObj(o)) { e.push(`${p}.${side}: obbligatorio`); continue; }
      checkStr(e, `${p}.${side}.label`, o.label, { max: L.label });
      checkNum(e, `${p}.${side}.value`, o.value, { min: 0 });
      checkStr(e, `${p}.${side}.unit`, o.unit, { max: L.unit });
      checkStr(e, `${p}.${side}.note`, o.note, { max: L.note, optional: true });
    }
  },
  percent(e, p, s) {
    const L = LIMITS.percent;
    checkNum(e, `${p}.value`, s.value, { min: 0, max: 100 });
    checkStr(e, `${p}.label`, s.label, { max: L.label });
    checkStr(e, `${p}.restLabel`, s.restLabel, { max: L.restLabel, optional: true });
  },
  date(e, p, s) {
    checkNum(e, `${p}.day`, typeof s.day === 'string' && /^\d{1,2}$/u.test(s.day) ? Number(s.day) : s.day, { min: 1, max: 31, int: true });
    if (!isStr(s.month) || !MONTHS_IT.includes(s.month.trim().toLowerCase())) {
      e.push(`${p}.month: nome di mese italiano (${MONTHS_IT.join(', ')})`);
    }
    checkNum(e, `${p}.year`, typeof s.year === 'string' && /^\d{4}$/u.test(s.year) ? Number(s.year) : s.year, { min: 1900, max: 2100, int: true });
    checkStr(e, `${p}.label`, s.label, { max: LIMITS.date.label, optional: true });
  },
  steps(e, p, s) {
    const L = LIMITS.steps;
    checkStr(e, `${p}.title`, s.title, { max: L.title });
    if (checkArr(e, `${p}.items`, s.items, L.items)) s.items.forEach((it, i) => checkStr(e, `${p}.items[${i}]`, it, { max: L.item }));
  },
  document(e, p, s) {
    const L = LIMITS.document;
    checkStr(e, `${p}.title`, s.title, { max: L.title });
    if (checkArr(e, `${p}.lines`, s.lines, L.lines)) s.lines.forEach((it, i) => checkStr(e, `${p}.lines[${i}]`, it, { max: L.line }));
    checkStr(e, `${p}.stamp`, s.stamp, { max: L.stamp, optional: true });
  },
  map(e, p, s) {
    const L = LIMITS.map;
    checkStr(e, `${p}.title`, s.title, { max: L.title });
    if (checkArr(e, `${p}.pins`, s.pins, L.pins)) {
      const seen = new Set();
      s.pins.forEach((pin, i) => {
        if (!isObj(pin)) return void e.push(`${p}.pins[${i}]: deve essere un oggetto`);
        checkStr(e, `${p}.pins[${i}].place`, pin.place, { max: 40 });
        if (isStr(pin.place)) {
          if (!isKnownPlace(pin.place)) e.push(`${p}.pins[${i}].place: luogo non nel dizionario (${pin.place})`);
          const k = pin.place.trim().toLowerCase();
          if (seen.has(k)) e.push(`${p}.pins[${i}].place: ripetuto (${pin.place})`);
          seen.add(k);
        }
        checkStr(e, `${p}.pins[${i}].value`, pin.value, { max: L.value, optional: true });
        if (pin.tone !== undefined && !TONES.includes(pin.tone)) e.push(`${p}.pins[${i}].tone: ${TONES.join('|')}`);
      });
    }
  },
  ranking(e, p, s) {
    const L = LIMITS.ranking;
    checkStr(e, `${p}.title`, s.title, { max: L.title });
    if (checkArr(e, `${p}.items`, s.items, L.items)) {
      const ranks = [];
      s.items.forEach((it, i) => {
        if (!isObj(it)) return void e.push(`${p}.items[${i}]: deve essere un oggetto`);
        checkNum(e, `${p}.items[${i}].rank`, it.rank, { min: 1, max: L.items.max, int: true });
        checkStr(e, `${p}.items[${i}].title`, it.title, { max: L.itemTitle });
        checkStr(e, `${p}.items[${i}].subtitle`, it.subtitle, { max: L.subtitle, optional: true });
        checkStr(e, `${p}.items[${i}].value`, it.value, { max: L.value, optional: true });
        ranks.push(it.rank);
      });
      if (new Set(ranks).size !== ranks.length) e.push(`${p}.items: rank ripetuti`);
    }
  },
  follow(e, p, s) { checkStr(e, `${p}.text`, s.text, { max: LIMITS.follow.text }); },
  recap(e, p, s) {
    const L = LIMITS.recap;
    checkStr(e, `${p}.title`, s.title, { max: L.title });
    if (checkArr(e, `${p}.rows`, s.rows, L.rows)) {
      s.rows.forEach((r, i) => {
        if (!isObj(r)) return void e.push(`${p}.rows[${i}]: deve essere un oggetto`);
        checkStr(e, `${p}.rows[${i}].badge`, r.badge, { max: L.badge });
        checkStr(e, `${p}.rows[${i}].text`, r.text, { max: L.text });
      });
    }
  },
  outro(e, p, s) {
    const L = LIMITS.outro;
    checkStr(e, `${p}.question`, s.question, { max: L.question });
    checkStr(e, `${p}.cta`, s.cta, { max: L.cta });
    if (s.next !== undefined) {
      if (checkArr(e, `${p}.next`, s.next, { min: 0, max: L.next.max })) s.next.forEach((n, i) => checkStr(e, `${p}.next[${i}]`, n, { max: L.next.len }));
    }
  },
};

/** Gruppi di indici di scene `ranking` consecutive (una classifica può essere raccontata in più scene). */
export function rankingGroups(scenes) {
  const out = [];
  let cur = null;
  (scenes ?? []).forEach((sc, i) => {
    if (sc?.type === 'ranking' && Array.isArray(sc.show?.items)) { if (!cur) { cur = []; out.push(cur); } cur.push(i); } else cur = null;
  });
  return out;
}

/**
 * @param {unknown} script
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateExplainerScript(script, { longWordRange } = {}) {
  const errors = [];
  if (!isObj(script)) return { ok: false, errors: ['copione: deve essere un oggetto'] };
  if (script.language !== undefined && !['it', 'en', 'de', 'fr'].includes(script.language)) errors.push('language: it|en|de|fr');
  if (script.version !== SCRIPT_VERSION) errors.push(`version: deve essere ${SCRIPT_VERSION}`);
  if (!isStr(script.id) || !/^[a-z0-9][a-z0-9-]{2,63}$/u.test(script.id)) errors.push(`id: minuscole, cifre e trattini (3-${LIMITS.id} caratteri)`);
  if (!KINDS.includes(script.kind)) errors.push(`kind: ${KINDS.join('|')}`);
  if (script.profile !== undefined && !['standard', 'long'].includes(script.profile)) errors.push('profile: standard|long');
  if (script.profile === 'long' && script.kind !== 'article') errors.push('profile: long solo per article');
  const profileLimits = script.profile === 'long' ? CONFIG.longProfile : LIMITS;
  if (!isStr(script.day) || !/^\d{4}-\d{2}-\d{2}$/u.test(script.day) || Number.isNaN(Date.parse(`${script.day}T00:00:00Z`))) errors.push('day: YYYY-MM-DD');
  if (!isStr(script.sourceUrl) || !/^https:\/\/(www\.)?frontaliereticino\.ch(\/|$)/u.test(script.sourceUrl) || CONTROL.test(script.sourceUrl)) errors.push('sourceUrl: URL https://frontaliereticino.ch/...');
  checkStr(errors, 'sourceLabel', script.sourceLabel, { max: LIMITS.sourceLabel });
  checkStr(errors, 'caption', script.caption, { max: LIMITS.caption, optional: true });
  checkStr(errors, 'summary', script.summary, { max: 600, optional: true });
  if (script.hashtags !== undefined) {
    if (!Array.isArray(script.hashtags) || script.hashtags.length > LIMITS.hashtags.max) errors.push(`hashtags: array di al massimo ${LIMITS.hashtags.max}`);
    else script.hashtags.forEach((h, i) => { if (!isStr(h) || !/^#?[\p{L}\p{N}_]{2,40}$/u.test(h)) errors.push(`hashtags[${i}]: non valido`); });
  }

  if (!Array.isArray(script.scenes)) {
    errors.push('scenes: deve essere un array');
    return { ok: false, errors };
  }
  const n = script.scenes.length;
  const { scenes: sceneLimits, words: defaultWordLimits } = profileLimits;
  const adaptive = script.profile === 'long' && longWordRange
    && Number.isInteger(longWordRange.min) && Number.isInteger(longWordRange.max)
    && longWordRange.min >= LIMITS.words.min && longWordRange.max <= defaultWordLimits.max
    && longWordRange.min <= longWordRange.max;
  const wordLimits = adaptive ? longWordRange : defaultWordLimits;
  if (n < sceneLimits.min || n > sceneLimits.max) errors.push(`scenes: servono da ${sceneLimits.min} a ${sceneLimits.max} scene (${n})`);

  let words = 0;
  script.scenes.forEach((scene, i) => {
    const p = `scenes[${i}]`;
    if (!isObj(scene)) return void errors.push(`${p}: deve essere un oggetto`);
    if (!SCENE_TYPES.includes(scene.type)) return void errors.push(`${p}.type: tipo sconosciuto (${String(scene.type)})`);
    if (i === 0 && scene.type !== 'hook') errors.push(`${p}.type: la prima scena deve essere hook`);
    if (i === n - 1 && scene.type !== 'outro') errors.push(`${p}.type: l'ultima scena deve essere outro`);
    if (i > 0 && scene.type === 'hook') errors.push(`${p}.type: hook solo come prima scena`);
    if (i < n - 1 && scene.type === 'outro') errors.push(`${p}.type: outro solo come ultima scena`);
    if (scene.type === 'follow' && script.scenes.findIndex((s) => s?.type === 'follow') !== i) errors.push(`${p}.type: una sola scena follow`);
    checkStr(errors, `${p}.say`, scene.say, { max: scene.type === 'ranking' ? LIMITS.say.rankingMaxChars : 420 });
    if (isStr(scene.say)) {
      const w = countWords(scene.say);
      words += w;
      const maxW = scene.type === 'ranking' ? LIMITS.say.rankingMaxWords : LIMITS.say.maxWords;
      if (w < LIMITS.say.minWords || w > maxW) errors.push(`${p}.say: ${w} parole (servono ${LIMITS.say.minWords}-${maxW})`);
    }
    checkStr(errors, `${p}.source`, scene.source, { max: LIMITS.sceneSource, optional: true });
    if (scene.emphasis !== undefined) {
      if (checkArr(errors, `${p}.emphasis`, scene.emphasis, { min: 0, max: LIMITS.emphasis.max })) {
        scene.emphasis.forEach((w, k) => checkStr(errors, `${p}.emphasis[${k}]`, w, { max: LIMITS.emphasis.len }));
      }
    }
    if (!isObj(scene.show)) errors.push(`${p}.show: obbligatorio (oggetto)`);
    else {
      SHOW_VALIDATORS[scene.type](errors, `${p}.show`, scene.show);
      if (scene.type === 'number' && scene.show.spokenValue && !scene.say?.includes?.(scene.show.spokenValue)) {
        errors.push(`${p}.say: deve contenere il valore parlato`);
      }
    }
  });
  // classifica spezzata su più scene consecutive (5-4 | 3-2 | 1): i rank di tutto il gruppo sono 1..N, dal più alto al più basso
  for (const g of rankingGroups(script.scenes)) {
    const all = g.flatMap((i) => (script.scenes[i].show?.items ?? []).map((it) => it?.rank));
    const sorted = [...all].sort((a, b) => a - b);
    const p = `scenes[${g[0]}].show.items`;
    if (all.length < LIMITS.ranking.total.min || all.length > LIMITS.ranking.total.max) errors.push(`${p}: la classifica deve avere da ${LIMITS.ranking.total.min} a ${LIMITS.ranking.total.max} posizioni in tutto (${all.length})`);
    else if (!sorted.every((r, i) => r === i + 1)) errors.push(`${p}: i rank della classifica (anche su più scene) devono essere 1..${all.length} senza ripetizioni`);
    else {
      let prevMin = Infinity;
      for (const i of g) {
        const rs = (script.scenes[i].show.items ?? []).map((it) => it.rank);
        if (Math.max(...rs) >= prevMin) errors.push(`scenes[${i}].show.items: nelle scene consecutive i rank scendono (dal più basso in classifica al primo)`);
        prevMin = Math.min(...rs);
      }
    }
  }
  if (words < wordLimits.min || words > wordLimits.max) errors.push(`parole totali: ${words} (servono ${wordLimits.min}-${wordLimits.max})`);
  return { ok: errors.length === 0, errors };
}

/** Normalizza campi tollerati (day/year stringa, #hashtag) senza mutare l'input. */
export function normalizeScript(script) {
  const out = JSON.parse(JSON.stringify(script));
  for (const s of out.scenes) {
    if (s.type === 'date') {
      s.show.day = Number(s.show.day);
      s.show.year = Number(s.show.year);
      s.show.month = String(s.show.month).trim().toLowerCase();
    }
    if (s.type === 'map') s.show.pins = s.show.pins.map((p) => ({ tone: 'ok', ...p }));
    s.say = s.say.replace(/\s+/gu, ' ').trim();
    if (out.language) s.say = s.say.replace(/ (?=[,.;:!?…])/gu, '');
  }
  out.hashtags = (out.hashtags ?? []).map((h) => String(h).replace(/^#/u, ''));
  return out;
}
