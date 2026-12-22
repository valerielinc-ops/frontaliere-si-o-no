// Configurazione unica del kit: config/explainer.json, validata e congelata.
//
// Qui vivono voce (provider, voiceId, parametri di regia), soglie dei controlli bloccanti, durata
// ammessa, livello audio e rubriche (tema, primo piano, oggetto del gancio). Le costanti del kit
// (lib/qa.mjs, lib/audio.mjs, lib/scenery.mjs, lib/script-schema.mjs, lib/tts.mjs) leggono da qui.
//
// Nessun controllo bloccante si salta: il caricatore rifiuta chiavi sconosciute (niente «skip»,
// «disable»…) e ogni soglia ha un limite oltre il quale la configurazione non è valida, così una
// modifica può irrigidire un controllo ma non svuotarlo. Remote Config governa solo gli interruttori
// (SOCIAL_EXPLAINER_MODE, SOCIAL_EXPLAINER_VOICE_PROVIDER), mai le soglie.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveConfig as resolveSupertonic } from './tts-providers/supertonic/config.mjs';
import { DIRECTION_VERSION as SUPERTONIC_DIRECTION } from './tts-providers/supertonic/direction.mjs';

const DIR = new URL('../', import.meta.url);
export const CONFIG_PATH = fileURLToPath(new URL('config/explainer.json', DIR));
export const MOTIF_NAMES = ['clock', 'queue', 'money', 'jobs', 'document', 'question'];
export const FOREGROUNDS = ['road', 'work', 'station'];
export const KIND_NAMES = ['border', 'job', 'article'];

/** Limiti ammessi per ogni soglia: [min, max]. Fuori → configurazione non valida. */
const BOUNDS = {
  'longProfile.words.min': [200, 200], 'longProfile.words.max': [235, 235],
  'longProfile.scenes.min': [8, 8], 'longProfile.scenes.max': [12, 12],
  'longProfile.durationSec.technicalMin': [75, 75], 'longProfile.durationSec.min': [80, 80], 'longProfile.durationSec.max': [88, 88],
  'checks.durationSec.min': [15, 59], 'checks.durationSec.max': [30, 59],
  'checks.lufs.target': [-16, -12], 'checks.lufs.tolerance': [0.1, 1.5],
  'checks.truePeakMaxDb': [-6, -1],
  'checks.storySafeTopPx': [250, 600], 'checks.storySafeBottomPx': [340, 700],
  'checks.uniformFrameMaxSec': [0.05, 0.5], 'checks.cardStaticMaxSec': [0.5, 2.5], 'checks.cardBlankMaxSec': [0.05, 0.5],
  'checks.hookWindowSec': [4, 10], 'checks.hookStaticMaxSec': [0.3, 1.5],
  'checks.asrMinCoverage': [0.85, 1], 'checks.flashesPerSecMax': [1, 3],
  'checks.maxBytes': [1024 * 1024, 12 * 1024 * 1024],
};
const SHAPE = {
  schema: 'number',
  longProfile: { words: { min: 'number', max: 'number' }, scenes: { min: 'number', max: 'number' }, durationSec: { technicalMin: 'number', min: 'number', max: 'number' } },
  voice: {
    provider: 'string',
    voiceId: 'string',
    direction: { version: 'string', style: 'string', params: 'object' },
    'openai-realtime': { model: 'string', voice: 'string', instructions: 'string', direction: { version: 'string', style: 'string' } },
  },
  checks: { durationSec: { min: 'number', max: 'number' }, lufs: { target: 'number', tolerance: 'number' }, truePeakMaxDb: 'number', uniformFrameMaxSec: 'number', cardStaticMaxSec: 'number', cardBlankMaxSec: 'number', storySafeTopPx: 'number', storySafeBottomPx: 'number', hookWindowSec: 'number', hookStaticMaxSec: 'number', asrMinCoverage: 'number', flashesPerSecMax: 'number', maxBytes: 'number' },
  disclosure: { aiVoiceText: 'string' },
  rubrics: 'rubrics',
};

function checkShape(raw, shape, p, errors) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) { errors.push(`${p || 'config'}: oggetto atteso`); return; }
  for (const k of Object.keys(raw)) if (!(k in shape)) errors.push(`${p}${k}: chiave sconosciuta (la configurazione non ammette opzioni per saltare un controllo)`);
  for (const [k, t] of Object.entries(shape)) {
    const v = raw[k]; const q = `${p}${k}`;
    if (v === undefined) { errors.push(`${q}: mancante`); continue; }
    if (t === 'number') { if (!Number.isFinite(v)) errors.push(`${q}: numero atteso`); else if (BOUNDS[q]) { const [lo, hi] = BOUNDS[q]; if (v < lo || v > hi) errors.push(`${q}: ${v} fuori dai limiti ammessi [${lo}, ${hi}]`); } }
    else if (t === 'string') { if (typeof v !== 'string' || !v.trim()) errors.push(`${q}: stringa non vuota attesa`); }
    else if (t === 'object') { if (typeof v !== 'object' || v === null || Array.isArray(v)) errors.push(`${q}: oggetto atteso`); }
    else if (t === 'rubrics') { /* sotto */ }
    else checkShape(v, t, `${q}.`, errors);
  }
}

/** Blocco `voice`: provider noto, e per `supertonic` parametri validi e versione della regia aggiornata. */
function validateVoice(v, errors) {
  if (!v || typeof v !== 'object') return;
  const prov = v.provider;
  if (typeof prov === 'string') {
    if (!/^[a-z][a-z0-9-]{1,30}$/u.test(prov)) errors.push('voice.provider: nome non valido');
    else if (prov !== 'fixture' && !existsSync(fileURLToPath(new URL(`tts-providers/${prov}.mjs`, import.meta.url)))) errors.push(`voice.provider: «${prov}» non installato (manca lib/tts-providers/${prov}.mjs)`);
  }
  const realtime = v['openai-realtime'];
  if (realtime && (realtime.model !== 'gpt-realtime-2.1-mini' || realtime.voice !== 'cedar')) {
    errors.push('voice.openai-realtime: modello gpt-realtime-2.1-mini e voce cedar attesi');
  }
  if (prov === 'supertonic') {
    if (v.direction?.version !== SUPERTONIC_DIRECTION) errors.push(`voice.direction.version: «${v.direction?.version}» ≠ regia installata «${SUPERTONIC_DIRECTION}»`);
    try { resolveSupertonic(v); } catch (e) { errors.push(`voice: ${e.message}`); }
  }
}

export function validateExplainerConfig(raw) {
  const errors = [];
  checkShape(raw, SHAPE, '', errors);
  const r = raw?.rubrics;
  if (r && typeof r === 'object') {
    for (const k of Object.keys(r)) if (!KIND_NAMES.includes(k)) errors.push(`rubrics.${k}: rubrica sconosciuta (${KIND_NAMES.join('|')})`);
    for (const k of KIND_NAMES) {
      const o = r[k]; const q = `rubrics.${k}`;
      if (!o) { errors.push(`${q}: mancante`); continue; }
      for (const key of Object.keys(o)) if (!['theme', 'foreground', 'motif'].includes(key)) errors.push(`${q}.${key}: chiave sconosciuta`);
      if (typeof o.theme !== 'string' || !o.theme.trim()) errors.push(`${q}.theme: stringa non vuota attesa`);
      if (!FOREGROUNDS.includes(o.foreground)) errors.push(`${q}.foreground: ${FOREGROUNDS.join('|')}`);
      if (o.motif !== null && !MOTIF_NAMES.includes(o.motif)) errors.push(`${q}.motif: null (dal testo) o ${MOTIF_NAMES.join('|')}`);
    }
  } else if (raw && !r) errors.push('rubrics: mancante');
  validateVoice(raw?.voice, errors);
  const dt = raw?.disclosure?.aiVoiceText;
  if (typeof dt === 'string' && (dt.length > 40 || !/\bIA\b/u.test(dt))) errors.push('disclosure.aiVoiceText: massimo 40 caratteri e deve nominare l\'IA (parola «IA»)');
  if (raw?.schema !== undefined && raw.schema !== 1) errors.push('schema: versione 1 attesa');
  if (!errors.length && raw.checks.durationSec.min >= raw.checks.durationSec.max) errors.push('checks.durationSec: min < max');
  return { ok: errors.length === 0, errors };
}

function deepFreeze(o) { if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o); } return o; }

/** JSON canonico (chiavi ordinate): lo stesso contenuto dà sempre lo stesso hash. */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export function loadExplainerConfig(raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))) {
  const v = validateExplainerConfig(raw);
  if (!v.ok) throw new Error(`config/explainer.json non valido:\n- ${v.errors.join('\n- ')}`);
  return deepFreeze(JSON.parse(JSON.stringify(raw)));
}

/** «<versione del kit>+<hash breve della configurazione>», per coda e ledger. */
export function kitVersion(cfg = CONFIG) {
  const pkg = JSON.parse(readFileSync(new URL('package.json', DIR), 'utf8'));
  return `${pkg.version}+${createHash('sha256').update(canonicalJson(cfg)).digest('hex').slice(0, 8)}`;
}

export const CONFIG = loadExplainerConfig();
