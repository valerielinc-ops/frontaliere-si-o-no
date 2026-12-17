// Configurazione della voce: preset di livello + override dal blocco `voice` di config/explainer.json. Tutto validato, nessun default nascosto.
import { LEVELS, PAUSES, ROLES } from './direction.mjs';

export const DEFAULTS = Object.freeze({
  level: 'molto-espressiva', steps: 12, takes: 6, minTakes: 3, takeBudgetAudioSec: 240, asrTakes: 6, threads: 4, noise: 1,
  // ritmo: `targetWpm: null` = automatico, il più lento di `wpmRange` che tiene il video finito sotto `maxVideoSec`
  // (`videoOverheadSec` = ciò che il kit aggiunge alla voce: attacco 0,3 s + coda 1,3 s + bordi della voce + margine); un numero fisso lo disattiva
  targetWpm: null, wpmRange: [163, 172], maxVideoSec: 58, videoOverheadSec: 1.75, wpmWindow: [158, 177], rhythmTolerance: 0.06,
  selection: { f0: 0.6, sim: 0.25, dur: 0.15 }, // pesi della scelta fra le prese: intonazione, trascrizione, vicinanza alla durata target
  accentRoles: ['key'], language: 'it', asrEngine: 'parakeet', seedSalt: 0,
  mergeMinWords: 3, rescalePauses: true, lexicon: {}, keepPreIntonation: false, keepTakes: false, // solo diagnosi: salva anche il parlato prima di Praat
  sceneGapSec: 0.28, leadSec: 0.12, tailSec: 0.35,
});
export const SUPPORTED_VOICES = ['M1', 'M2', 'M3', 'M4', 'M5', 'F1', 'F2', 'F3', 'F4', 'F5'];

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, over) {
  if (!isObj(over)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(base?.[k]) ? merge(base[k], v) : v;
  return out;
}

/**
 * @param {object} voiceBlock  `voice` di explainer.json: { voiceId, direction:{ params:{…} } }  (o direttamente i params)
 * @param {{ voiceId?: string, level?: string }} [over]
 */
export function resolveConfig(voiceBlock = {}, over = {}) {
  const params = voiceBlock.direction?.params ?? voiceBlock.params ?? {};
  const voiceId = over.voiceId ?? (voiceBlock.voiceId && voiceBlock.voiceId !== 'default' ? voiceBlock.voiceId : 'M4');
  const level = over.level ?? params.level ?? DEFAULTS.level;
  if (!SUPPORTED_VOICES.includes(voiceId)) throw new Error(`voce Supertonic sconosciuta: «${voiceId}» (ammesse: ${SUPPORTED_VOICES.join(', ')})`);
  const preset = LEVELS[level];
  if (!preset) throw new Error(`livello voce sconosciuto: «${level}» (ammessi: ${Object.keys(LEVELS).join(', ')})`);
  const mixWeight = params.mixWeight ?? preset.mixWeight;
  const roles = {};
  for (const [r, def] of Object.entries(ROLES)) {
    const scale = r === 'body' ? 1 : preset.roleRateScale;
    roles[r] = { ...def, rate: 1 + (def.rate - 1) * scale };
  }
  let cfg = { ...DEFAULTS, ...preset, voiceId, level, roles, pauses: { ...PAUSES, ...preset.pauses } };
  cfg.styleMix = params.styleMix ?? (mixWeight > 0 && voiceId !== 'M1' ? [{ voice: voiceId, weight: 1 - mixWeight }, { voice: 'M1', weight: mixWeight }] : [{ voice: voiceId, weight: 1 }]);
  cfg.intonation = { ...preset.intonation };
  const { styleMix, selection: _s, roles: roleOver, pauses: pauseOver, intonation: intOver, punctuation: punOver, level: _l, mixWeight: _m, ...flat } = params;
  cfg = { ...cfg, ...flat };
  cfg.roles = merge(cfg.roles, roleOver); cfg.pauses = { ...cfg.pauses, ...(pauseOver ?? {}) };
  cfg.selection = { ...DEFAULTS.selection, ...(params.selection ?? {}) }; delete cfg.flatSelection;
  cfg.intonation = { ...cfg.intonation, ...(intOver ?? {}) }; cfg.punctuation = { ...preset.punctuation, ...(punOver ?? {}) };
  cfg.minTakes = Math.min(cfg.minTakes, cfg.takes);
  cfg.asrTakes = Math.min(cfg.asrTakes, cfg.takes);
  validate(cfg);
  return cfg;
}

function validate(c) {
  const bad = (m) => { throw new Error(`configurazione voce non valida: ${m}`); };
  if (!(c.steps >= 1 && c.steps <= 100)) bad('steps 1–100');
  if (!(Number.isInteger(c.takes) && c.takes >= 1 && c.takes <= 16)) bad('takes intero 1–16');
  if (!(Number.isInteger(c.minTakes) && c.minTakes >= 1 && c.minTakes <= c.takes)) bad('minTakes intero 1–takes');
  if (!(c.takeBudgetAudioSec >= 30)) bad('takeBudgetAudioSec ≥ 30');
  if (!(Number.isInteger(c.asrTakes) && c.asrTakes >= 1 && c.asrTakes <= c.takes)) bad('asrTakes 1–takes');
  if (!Number.isInteger(c.mergeMinWords) || c.mergeMinWords < 0 || c.mergeMinWords > 6) bad('mergeMinWords intero 0–6');
  if (c.targetWpm !== null && !(c.targetWpm >= 120 && c.targetWpm <= 230)) bad('targetWpm null (automatico) oppure 120–230');
  if (!Array.isArray(c.wpmWindow) || !(c.wpmWindow[0] < c.wpmWindow[1])) bad('wpmWindow');
  if (!Array.isArray(c.wpmRange) || !(c.wpmRange[0] >= 120 && c.wpmRange[0] < c.wpmRange[1] && c.wpmRange[1] <= 230)) bad('wpmRange [min,max] fra 120 e 230');
  if (c.targetWpm !== null && !(c.targetWpm >= c.wpmWindow[0] && c.targetWpm <= c.wpmWindow[1])) bad('targetWpm fuori da wpmWindow');
  if (c.targetWpm === null && !(c.wpmRange[0] >= c.wpmWindow[0] && c.wpmRange[1] <= c.wpmWindow[1])) bad('wpmRange fuori da wpmWindow');
  if (!['parakeet', 'whisper'].includes(c.asrEngine)) bad('asrEngine parakeet|whisper (il primo è il motore primario; «auto» non si usa: sceglierebbe Whisper)');
  if (!(c.maxVideoSec >= 30 && c.maxVideoSec <= 59)) bad('maxVideoSec 30–59');
  if (!(c.videoOverheadSec >= 1 && c.videoOverheadSec <= 5)) bad('videoOverheadSec 1–5');
  if (!Array.isArray(c.styleMix) || !c.styleMix.length) bad('styleMix');
  for (const p of c.styleMix) { if (!SUPPORTED_VOICES.includes(p.voice) || !(p.weight > 0)) bad(`styleMix voce/peso: ${JSON.stringify(p)}`); }
  if (!(c.intonation.factor >= 1 && c.intonation.factor <= 1.6)) bad('intonation.factor 1–1,6');
  if (!['praat', 'none'].includes(c.intonation.engine)) bad('intonation.engine praat|none');
  if (!(c.intonation.floor >= 40 && c.intonation.floor < c.intonation.ceil && c.intonation.ceil <= 800)) bad('intonation.floor/ceil (Hz) incoerenti');
  for (const [r, d] of Object.entries(c.roles)) { if (!(d.rate > 0.3 && d.rate < 3) || !(d.speed[0] >= 0.7 && d.speed[1] <= 2 && d.speed[0] < d.speed[1])) bad(`ruolo ${r}`); }
}
