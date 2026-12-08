/**
 * cadenceController.js - controllore automatico della cadenza del corpus.
 *
 * Ogni 5 minuti legge i segnali (quota del PAT del corpus, run all'ora del
 * corpus, run in coda del corpus al massimo ogni 10 minuti) e sposta tre parametri attuatori di Remote Config
 * (`CANTON_NONNEWS_SECTIONS`, `CANTON_HIGH_CADENCE_SECTIONS`,
 * `CANTON_GENERATION_MAX_PARALLEL`) lungo gli stadi 0, 1 e 2. Lo stato vive in
 * Firestore (`cadenceController/state`); quando scende apre, commenta e chiude
 * una issue d'allarme sul corpus.
 *
 * Il modulo ha tre strati e NON importa firebase-admin ne' legge segreti: owner
 * e repo del corpus, la chiave del PAT e tutti i client arrivano dal chiamante.
 *
 *   1. `decide()`            logica pura, nessun I/O.
 *   2. adattatori sottili    template RC con etag, stato Firestore, segnali
 *                            GitHub, issue d'allarme; i client sono iniettati.
 *   3. `runCadenceControllerTick()`  li compone.
 *
 * Modi (`CADENCE_CONTROLLER_MODE`): `off` non fa nulla (e il tick non legge
 * nemmeno i segnali); `observe` calcola e logga, aggiorna solo i campioni di
 * quota e non scrive ne' RC ne' issue; `on` scrive. Ogni valore mancante o non
 * valido ricade sul default sicuro: modo `off`, stadio 0, nessuna scrittura.
 *
 * Stadio 2: il parallelismo scritto in `CANTON_GENERATION_MAX_PARALLEL` e' il parametro
 * `CADENCE_CONTROLLER_STAGE2_MAX_PARALLEL` (default 10, tetto 14: il piano Free ha 20 job
 * concorrenti per tutto il corpus, CI e review comprese). Oltre il tetto o non valido
 * torna al default con un warning. Lo stadio 1 non tocca il parallelismo.
 *
 * Coda dei runner: 2 letture consecutive oltre `CADENCE_CONTROLLER_MAX_QUEUED` (default 40)
 * fanno scendere di uno stadio (trip, issue); l'ultima lettura oltre
 * `CADENCE_CONTROLLER_UP_MAX_QUEUED` (default 15) blocca la salita.
 */

import { githubApiHeaders } from './githubApiHeaders.js';

// ── Costanti ────────────────────────────────────────────────────────────────

export const CADENCE_STATE_COLLECTION = 'cadenceController';
export const CADENCE_STATE_DOC = 'state';

export const CADENCE_PARAMS = Object.freeze({
  MODE: 'CADENCE_CONTROLLER_MODE',
  MAX_STAGE: 'CADENCE_CONTROLLER_MAX_STAGE',
  STEP_HOURS: 'CADENCE_CONTROLLER_STEP_HOURS',
  PAT_MIN_PCT: 'CADENCE_CONTROLLER_PAT_MIN_PCT',
  MAX_RUNS_PER_HOUR: 'CADENCE_CONTROLLER_MAX_RUNS_PER_HOUR',
  BLIND_MINUTES: 'CADENCE_CONTROLLER_BLIND_MINUTES',
  STAGE2_MAX_PARALLEL: 'CADENCE_CONTROLLER_STAGE2_MAX_PARALLEL',
  MAX_QUEUED: 'CADENCE_CONTROLLER_MAX_QUEUED',
  UP_MAX_QUEUED: 'CADENCE_CONTROLLER_UP_MAX_QUEUED',
});

/** Gli unici tre parametri che il controllore scrive. */
export const CADENCE_ACTUATORS = Object.freeze({
  NONNEWS: 'CANTON_NONNEWS_SECTIONS',
  HIGH: 'CANTON_HIGH_CADENCE_SECTIONS',
  PARALLEL: 'CANTON_GENERATION_MAX_PARALLEL',
});
export const CADENCE_ACTUATOR_KEYS = Object.freeze(Object.values(CADENCE_ACTUATORS));

export const CADENCE_TOP_STAGE = 2;
// Parallelismo dello stadio 2: parametro RC con default e tetto. Il piano Free ha 20 job
// concorrenti per tutto il corpus (CI e review incluse): oltre il tetto i runner mancano.
export const CADENCE_STAGE2_PARALLEL_DEFAULT = 10;
export const CADENCE_STAGE2_PARALLEL_CAP = 14;

export const CADENCE_ALARM_TITLE = 'Cadenza corpus: il controllore automatico ha abbassato lo stadio';
export const CADENCE_QUEUE_CAUSE = 'coda dei runner satura';
export const CADENCE_ALARM_LABELS = Object.freeze(['automation', 'priority:urgent']);

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SAMPLE_LIMIT = 12;
const TRIP_WINDOW_MS = 24 * HOUR_MS;
const RISE_PCT_MARGIN = 10;
const RISE_SAMPLES = 3;
const DESCENT_SAMPLES = 2;
// Un campione piu' vecchio di questi limiti non e' una misura "consecutiva":
// dopo un'interruzione dei tick non si decide su dati di ore prima.
const DESCENT_MAX_SPAN_MS = 15 * MINUTE_MS;
const RISE_MAX_SPAN_MS = 30 * MINUTE_MS;
const RUNS_MAX_AGE_MS = 2 * HOUR_MS;
const RUNS_REFRESH_MS = HOUR_MS;
// Run in coda del corpus: al massimo una lettura ogni 10 minuti (cache nello stato).
export const CADENCE_QUEUE_REFRESH_MS = 10 * MINUTE_MS;
const QUEUE_SAMPLE_LIMIT = 6;
const QUEUE_DESCENT_SAMPLES = 2;
// Due letture sono "consecutive" se distano al massimo 30 minuti (la cadenza e' 10) e
// l'ultima non e' piu' vecchia di 30 minuti; il blocco della salita guarda fino a 2 ore.
const QUEUE_MAX_SPAN_MS = 30 * MINUTE_MS;
const QUEUE_TRIP_MAX_AGE_MS = 30 * MINUTE_MS;
const GITHUB_TIMEOUT_MS = 10_000;
const GITHUB_API = 'https://api.github.com';
const ISSUE_LOOKUP_MAX_PAGES = 5;
const VERSION_DESCRIPTION_MAX = 250;

export const CADENCE_DEFAULTS = Object.freeze({
  mode: 'off',
  maxStage: 1,
  stepHours: 6,
  patMinPct: 30,
  maxRunsPerHour: null,
  blindMinutes: 30,
  stage2MaxParallel: CADENCE_STAGE2_PARALLEL_DEFAULT,
  maxQueued: 40,
  upMaxQueued: 15,
});

// ── Helpers di tempo (Europe/Zurich, ora legale inclusa) ────────────────────

const zurichFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Zurich',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function zurichParts(ms) {
  const out = {};
  for (const { type, value } of zurichFormat.formatToParts(new Date(ms))) {
    if (type !== 'literal') out[type] = Number(value);
  }
  return out;
}

function zurichLocalAsUtc(ms) {
  const p = zurichParts(ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** Primo istante UTC (ms) che e' mezzanotte a Zurigo, strettamente dopo `ms`. */
export function nextZurichMidnightMs(ms) {
  const p = zurichParts(ms);
  const localMidnight = Date.UTC(p.year, p.month - 1, p.day + 1, 0, 0, 0);
  // Zurigo e' UTC+1 (inverno) o UTC+2 (estate); il cambio d'ora avviene alle
  // 02:00/03:00 locali, quindi la mezzanotte non cade mai in un salto.
  for (const offsetHours of [1, 2]) {
    const candidate = localMidnight - offsetHours * HOUR_MS;
    if (zurichLocalAsUtc(candidate) === localMidnight) return candidate;
  }
  return localMidnight - HOUR_MS; // irraggiungibile; difesa
}

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim()) return new Date(value).getTime();
  return NaN;
}

// ── Normalizzazione di configurazione e stato ───────────────────────────────

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

function parseNumber(value) {
  const text = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return NaN;
  return Number(text);
}

/**
 * Valori grezzi di Remote Config -> configurazione valida.
 * Mancante = default della tabella; presente ma non valido = default sicuro.
 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const warnings = [];
  const config = { ...CADENCE_DEFAULTS };

  const mode = isBlank(source.mode) ? 'off' : String(source.mode).trim().toLowerCase();
  if (mode === 'off' || mode === 'observe' || mode === 'on') config.mode = mode;
  else {
    config.mode = 'off';
    warnings.push(`mode_invalid:${String(source.mode).slice(0, 20)}`);
  }

  if (!isBlank(source.maxStage)) {
    const value = parseNumber(source.maxStage);
    if (Number.isInteger(value) && value >= 0 && value <= CADENCE_TOP_STAGE) config.maxStage = value;
    else {
      config.maxStage = 0; // tetto non leggibile: non si sale
      warnings.push('max_stage_invalid');
    }
  }
  if (!isBlank(source.stepHours)) {
    const value = parseNumber(source.stepHours);
    if (value > 0 && value <= 168) config.stepHours = value;
    else warnings.push('step_hours_invalid');
  }
  if (!isBlank(source.patMinPct)) {
    const value = parseNumber(source.patMinPct);
    if (value > 0 && value <= 90) config.patMinPct = value;
    else warnings.push('pat_min_pct_invalid');
  }
  if (!isBlank(source.maxRunsPerHour)) {
    const value = parseNumber(source.maxRunsPerHour);
    if (Number.isInteger(value) && value > 0) config.maxRunsPerHour = value;
    else warnings.push('max_runs_per_hour_invalid');
  }
  if (!isBlank(source.blindMinutes)) {
    const value = parseNumber(source.blindMinutes);
    if (value > 0 && value <= 1440) config.blindMinutes = value;
    else warnings.push('blind_minutes_invalid');
  }
  if (!isBlank(source.stage2MaxParallel)) {
    const value = parseNumber(source.stage2MaxParallel);
    // Oltre il tetto o non valido: torna al default, mai al tetto.
    if (Number.isInteger(value) && value >= 1 && value <= CADENCE_STAGE2_PARALLEL_CAP) config.stage2MaxParallel = value;
    else warnings.push('stage2_max_parallel_invalid');
  }
  if (!isBlank(source.maxQueued)) {
    const value = parseNumber(source.maxQueued);
    if (Number.isInteger(value) && value > 0) config.maxQueued = value;
    else warnings.push('max_queued_invalid');
  }
  if (!isBlank(source.upMaxQueued)) {
    const value = parseNumber(source.upMaxQueued);
    if (Number.isInteger(value) && value > 0) config.upMaxQueued = value;
    else warnings.push('up_max_queued_invalid');
  }
  return { ...config, warnings };
}

function validBaseline(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const key of CADENCE_ACTUATOR_KEYS) {
    if (typeof raw[key] !== 'string') return null;
    out[key] = raw[key];
  }
  return out;
}

function validAlarm(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const fromStage = Number.isInteger(raw.fromStage) && raw.fromStage >= 1 && raw.fromStage <= CADENCE_TOP_STAGE
    ? raw.fromStage : null;
  if (fromStage === null) return null;
  return {
    number: Number.isInteger(raw.number) && raw.number > 0 ? raw.number : null,
    fromStage,
    closing: raw.closing === true,
  };
}

export function defaultState(nowMs = 0) {
  return {
    version: 1,
    rev: 0,
    stage: 0,
    stageSince: nowMs,
    samples: [],
    trips: [],
    baseline: null,
    alarmIssue: null,
    runs: null,
    queued: [],
    lastDecision: null,
  };
}

/** Stato persistito (qualunque forma) -> stato valido; il resto torna al default. */
export function normalizeState(raw, nowMs = 0) {
  const base = defaultState(nowMs);
  if (!raw || typeof raw !== 'object') return base;
  const finite = (value) => typeof value === 'number' && Number.isFinite(value);
  return {
    version: 1,
    rev: Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0,
    stage: Number.isInteger(raw.stage) && raw.stage >= 0 && raw.stage <= CADENCE_TOP_STAGE ? raw.stage : 0,
    stageSince: finite(raw.stageSince) ? raw.stageSince : nowMs,
    samples: (Array.isArray(raw.samples) ? raw.samples : [])
      .filter((s) => s && finite(s.t) && finite(s.pct))
      .map((s) => ({ t: s.t, pct: s.pct }))
      .slice(-SAMPLE_LIMIT),
    trips: (Array.isArray(raw.trips) ? raw.trips : []).filter(finite),
    baseline: validBaseline(raw.baseline),
    alarmIssue: validAlarm(raw.alarmIssue),
    runs: raw.runs && finite(raw.runs.t) && Number.isInteger(raw.runs.count) && raw.runs.count >= 0
      ? { t: raw.runs.t, count: raw.runs.count } : null,
    queued: (Array.isArray(raw.queued) ? raw.queued : [])
      .filter((q) => q && finite(q.t) && Number.isInteger(q.count) && q.count >= 0)
      .map((q) => ({ t: q.t, count: q.count }))
      .slice(-QUEUE_SAMPLE_LIMIT),
    lastDecision: raw.lastDecision && typeof raw.lastDecision === 'object' ? raw.lastDecision : null,
  };
}

function normalizePat(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { remaining, limit } = raw;
  if (!Number.isFinite(remaining) || !Number.isFinite(limit) || limit <= 0 || remaining < 0) return null;
  return { pct: Math.round((remaining / limit) * 10000) / 100, remaining, limit };
}

function normalizeRuns(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!Number.isFinite(raw.t) || !Number.isInteger(raw.count) || raw.count < 0) return null;
  return { t: raw.t, count: raw.count };
}

function normalizeQueued(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!Number.isFinite(raw.t) || !Number.isInteger(raw.count) || raw.count < 0) return null;
  return { t: raw.t, count: raw.count };
}

function normalizeRc(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const key of CADENCE_ACTUATOR_KEYS) {
    const value = raw[key];
    out[key] = value === undefined || value === null ? '' : String(value).trim();
  }
  return out;
}

// ── Valori per stadio ───────────────────────────────────────────────────────

/** Valori che i tre attuatori devono avere in uno stadio, dato il baseline. */
export function desiredActuatorValues(stage, baseline, stage2MaxParallel = CADENCE_STAGE2_PARALLEL_DEFAULT) {
  return {
    [CADENCE_ACTUATORS.NONNEWS]: stage >= 1 ? 'all' : baseline[CADENCE_ACTUATORS.NONNEWS],
    [CADENCE_ACTUATORS.HIGH]: stage >= 2 ? 'all' : baseline[CADENCE_ACTUATORS.HIGH],
    [CADENCE_ACTUATORS.PARALLEL]: stage >= 2 ? String(stage2MaxParallel) : '',
  };
}

function planChanges(stage, baseline, current, stage2MaxParallel) {
  const desired = desiredActuatorValues(stage, baseline, stage2MaxParallel);
  return CADENCE_ACTUATOR_KEYS
    .filter((key) => desired[key] !== current[key])
    .map((key) => ({ key, value: desired[key], previous: current[key] }));
}

// ── Testi della issue ───────────────────────────────────────────────────────

function pctText(value) {
  return Number.isFinite(value) ? `${Math.round(value * 10) / 10}%` : 'n/d';
}

function issueBody(kind, ctx) {
  const lines = [];
  if (kind === 'open') {
    lines.push('Il controllore automatico della cadenza (`cadenceController`) ha abbassato lo stadio.');
  } else if (kind === 'comment') {
    lines.push('Cambio di stadio del controllore automatico della cadenza.');
  } else {
    lines.push('Lo stadio e\' tornato a quello di prima dell\'allarme: chiudo la issue.');
  }
  lines.push('');
  lines.push(`- Stadio: ${ctx.from} -> ${ctx.to}`);
  lines.push(`- Motivo: ${ctx.reason}`);
  lines.push(`- Residuo quota PAT del corpus: ${pctText(ctx.pct)} (soglia ${ctx.patMinPct}%)`);
  if (ctx.runsPerHour !== null && ctx.runsPerHour !== undefined) {
    lines.push(`- Run del corpus nell'ultima ora: ${ctx.runsPerHour}`);
  }
  if (ctx.queued !== null && ctx.queued !== undefined) {
    lines.push(`- Run in coda del corpus: ${ctx.queued} (tetto di discesa ${ctx.maxQueued}, di salita ${ctx.upMaxQueued})`);
  }
  if (kind === 'open' || kind === 'comment') {
    lines.push('');
    lines.push(`Il controllore risale da solo dopo ${ctx.stepHours} ore sane; con 2 o piu\' discese in 24 ore non sale fino a mezzanotte (Europe/Zurich). La issue si chiude da sola quando lo stadio torna a ${ctx.alarmFromStage}.`);
  }
  return lines.join('\n');
}

function buildIssueAction(type, ctx) {
  const base = { type, title: CADENCE_ALARM_TITLE, labels: [...CADENCE_ALARM_LABELS] };
  if (type === 'close') return { ...base, comment: issueBody('close', ctx) };
  return { ...base, body: issueBody(type, ctx) };
}

// ── decide(): logica pura ───────────────────────────────────────────────────

function lastDecisionRecord(nowMs, mode, log) {
  return {
    t: nowMs,
    mode,
    action: log.action,
    reason: log.reason ?? null,
    from: log.from ?? null,
    to: log.to ?? null,
  };
}

/**
 * Decisione di un tick. Nessun I/O.
 *
 * @param {object} input
 * @param {Date|number|string} input.now
 * @param {object|null} input.state          stato persistito (qualunque forma)
 * @param {object} input.config              valori grezzi: mode, maxStage, stepHours, patMinPct, maxRunsPerHour
 * @param {object} input.signals
 * @param {{remaining:number,limit:number}|null} input.signals.pat   quota core del PAT; null = non letta
 * @param {{t:number,count:number}|null} input.signals.runs          run all'ora e istante della lettura (cache oraria)
 * @param {{t:number,count:number}|null} input.signals.queued        run in coda: lettura NUOVA di questo tick (al massimo una ogni 10 minuti); null = nessuna
 * @param {Record<string,string|null>|null} input.signals.rc         valori correnti dei tre attuatori; null = template non letto
 * @returns {{nextState:object, stage:number, rcChanges:Array<{key:string,value:string,previous:string}>, issueAction:object|null, log:object}}
 */
export function decide({ now, state, config, signals } = {}) {
  const nowMs = toMs(now);
  const cfg = normalizeConfig(config);
  const validNow = Number.isFinite(nowMs);
  const prev = normalizeState(state, validNow ? nowMs : 0);
  const warnings = [...cfg.warnings];

  const idle = (action, reason) => ({
    nextState: prev,
    stage: prev.stage,
    rcChanges: [],
    issueAction: null,
    log: { mode: cfg.mode, action, reason, from: prev.stage, to: prev.stage, warnings },
  });

  if (!validNow) return idle('hold', 'now_invalid');
  if (cfg.mode === 'off') return idle('off', 'mode_off');

  const pat = normalizePat(signals?.pat);
  const rc = normalizeRc(signals?.rc);
  const runs = normalizeRuns(signals?.runs) ?? prev.runs;
  const freshQueued = normalizeQueued(signals?.queued);
  const lastKnownQueued = prev.queued.length ? prev.queued[prev.queued.length - 1] : null;
  const queued = freshQueued && (!lastKnownQueued || freshQueued.t > lastKnownQueued.t)
    ? [...prev.queued, freshQueued].slice(-QUEUE_SAMPLE_LIMIT)
    : prev.queued;
  const samples = pat ? [...prev.samples, { t: nowMs, pct: pat.pct }].slice(-SAMPLE_LIMIT) : prev.samples;
  const trips = prev.trips.filter((t) => t > nowMs - TRIP_WINDOW_MS && t <= nowMs);

  // Cio' che si salva sempre, anche in observe: i campioni e la cache delle run.
  const sampled = { ...prev, samples, runs, queued };

  const finish = (partial, log, extra = {}) => {
    const record = lastDecisionRecord(nowMs, cfg.mode, log);
    if (cfg.mode === 'observe') {
      // observe: mai stadio, trip, baseline, allarme ne' scritture.
      return {
        nextState: { ...sampled, lastDecision: { ...record, observed: true } },
        stage: prev.stage,
        rcChanges: [],
        issueAction: null,
        log: { ...log, mode: 'observe', applied: false, wouldStage: log.to, warnings },
      };
    }
    return {
      nextState: { ...sampled, ...partial, lastDecision: record },
      stage: (partial.stage ?? prev.stage),
      rcChanges: extra.rcChanges ?? [],
      issueAction: extra.issueAction ?? null,
      log: { ...log, mode: 'on', applied: true, warnings },
    };
  };

  const stage = prev.stage;
  const lastQueued = queued.length ? queued[queued.length - 1] : null;
  const logBase = {
    from: stage, to: stage, pct: pat?.pct ?? null, runsPerHour: runs?.count ?? null, queued: lastQueued?.count ?? null,
  };

  if (!rc) return finish({}, { ...logBase, action: 'hold', reason: 'rc_unavailable' });

  // Valori di partenza: prima attivazione (solo `on`, solo a stadio 0).
  let baseline = prev.baseline;
  let stageSince = prev.stageSince;
  let baselineCaptured = false;
  if (!baseline && stage === 0) {
    baseline = { ...rc };
    if (cfg.mode === 'on') {
      baselineCaptured = true;
      stageSince = nowMs; // il periodo sano si conta dall'attivazione
    }
  }
  if (!baseline) {
    // stadio > 0 senza valori di partenza: non si sa a cosa tornare.
    return finish({}, { ...logBase, action: 'hold', reason: 'baseline_missing' });
  }

  // Segnali di discesa.
  const sinceStage = samples.filter((s) => s.t >= stageSince);
  const lastTwo = sinceStage.slice(-DESCENT_SAMPLES);
  const quotaTrip = Boolean(pat)
    && lastTwo.length === DESCENT_SAMPLES
    && lastTwo.every((s) => s.pct < cfg.patMinPct)
    && nowMs - lastTwo[0].t <= DESCENT_MAX_SPAN_MS;
  const runsTrip = cfg.maxRunsPerHour !== null
    && Boolean(runs)
    && runs.t >= stageSince // una lettura precedente alla discesa non conta due volte
    && nowMs - runs.t <= RUNS_MAX_AGE_MS
    && runs.count > cfg.maxRunsPerHour;
  // Coda dei runner: 2 letture consecutive oltre MAX_QUEUED (solo dopo l'ultimo cambio di stadio).
  const queueSinceStage = queued.filter((q) => q.t >= stageSince);
  const lastQueuedTwo = queueSinceStage.slice(-QUEUE_DESCENT_SAMPLES);
  const queueTrip = lastQueuedTwo.length === QUEUE_DESCENT_SAMPLES
    && lastQueuedTwo.every((q) => q.count > cfg.maxQueued)
    && lastQueuedTwo[1].t - lastQueuedTwo[0].t <= QUEUE_MAX_SPAN_MS
    && nowMs - lastQueuedTwo[1].t <= QUEUE_TRIP_MAX_AGE_MS;

  // Cecita' prolungata: stadio > 0 e nessun campione di quota valido da piu' di
  // BLIND_MINUTES (contati dall'ultimo campione o dall'ultimo cambio di stadio:
  // una nuova discesa richiede un'altra finestra intera). Non e' un trip.
  const lastSampleT = prev.samples.length ? prev.samples[prev.samples.length - 1].t : 0;
  const blindForMs = nowMs - Math.max(lastSampleT, stageSince);
  const blind = !pat && stage > 0 && blindForMs > cfg.blindMinutes * MINUTE_MS;

  const stageAfter = (to, extra) => ({
    stage: to,
    stageSince: nowMs,
    baseline,
    ...extra,
  });

  // 1. Tetto abbassato dal proprietario: si scende senza allarme.
  if (stage > cfg.maxStage) {
    return transition(stage - 1, 'max_stage', `tetto di stadio ${cfg.maxStage}`, { trip: false, alarm: false });
  }
  // 2. Discesa immediata.
  if (stage > 0 && (quotaTrip || runsTrip || queueTrip)) {
    const reasons = [];
    if (runsTrip) reasons.push(`run/h ${runs.count} oltre il tetto ${cfg.maxRunsPerHour}`);
    if (quotaTrip && !runsTrip) reasons.push(`quota PAT ${pctText(lastTwo[0].pct)} e ${pctText(lastTwo[1].pct)} sotto ${cfg.patMinPct}%`);
    if (queueTrip) reasons.push(`${CADENCE_QUEUE_CAUSE}: ${lastQueuedTwo[0].count} e ${lastQueuedTwo[1].count} run in coda oltre ${cfg.maxQueued}`);
    return transition(stage - 1, 'descend', reasons.join('; '), { trip: true, alarm: true });
  }
  // 2b. Cecita' prolungata: scende di uno stadio, senza trip (niente anti-oscillazione).
  if (blind) {
    return transition(stage - 1, 'blind', 'segnali non leggibili', { trip: false, alarm: true, blindMinutes: Math.floor(blindForMs / MINUTE_MS) });
  }
  // A stadio 0 non c'e' nulla da abbassare: niente trip ne' issue.
  if (stage === 0 && (quotaTrip || runsTrip)) return hold('quota_low_stage0');
  if (stage === 0 && queueTrip) return hold('queue_saturated_stage0');
  // 3. Salita.
  if (stage < cfg.maxStage) {
    const block = riseBlock();
    if (!block) {
      return transition(
        stage + 1,
        'rise',
        `${cfg.stepHours} ore sane, residuo PAT >= ${cfg.patMinPct + RISE_PCT_MARGIN}% negli ultimi ${RISE_SAMPLES} campioni`,
        { trip: false, alarm: false },
      );
    }
    return hold(block);
  }
  return hold('at_max_stage');

  function riseBlock() {
    if (nowMs - stageSince < cfg.stepHours * HOUR_MS) return 'step_not_elapsed';
    if (trips.some((t) => t >= nowMs - cfg.stepHours * HOUR_MS)) return 'recent_trip';
    if (trips.length >= 2 && nowMs < nextZurichMidnightMs(Math.max(...trips))) return 'antiflap_until_midnight';
    const lastThree = samples.slice(-RISE_SAMPLES);
    if (!pat || lastThree.length < RISE_SAMPLES) return 'insufficient_samples';
    if (nowMs - lastThree[0].t > RISE_MAX_SPAN_MS) return 'samples_stale';
    if (lastThree.some((s) => s.pct < cfg.patMinPct + RISE_PCT_MARGIN)) return 'quota_not_healthy';
    // Coda dei runner: l'ultimo campione sopra UP_MAX_QUEUED blocca la salita. Una lettura
    // piu' vecchia di 2 ore o assente non e' un segnale: non blocca ne' sblocca.
    if (lastQueued && nowMs - lastQueued.t <= RUNS_MAX_AGE_MS && lastQueued.count > cfg.upMaxQueued) return 'queue_high';
    return null;
  }

  function hold(reason) {
    const partial = baselineCaptured ? { baseline, stageSince } : {};
    const action = baselineCaptured ? 'baseline' : 'hold';
    return finish(partial, { ...logBase, action, reason: baselineCaptured ? 'valori_di_partenza_salvati' : reason, blockedBy: reason });
  }

  function transition(to, action, reason, { trip: isTrip, alarm: raisesAlarm, blindMinutes }) {
    const plan = cfg.mode === 'on' ? planChanges(to, baseline, rc, cfg.stage2MaxParallel) : [];
    const log = { ...logBase, to, action, reason, wouldWrite: planChanges(to, baseline, rc, cfg.stage2MaxParallel).map((c) => c.key) };
    if (blindMinutes !== undefined) log.blindMinutes = blindMinutes;

    let alarm = prev.alarmIssue;
    let issueAction = null;
    const ctx = {
      from: stage, to, reason, pct: pat?.pct ?? null, runsPerHour: runs?.count ?? null,
      queued: lastQueued?.count ?? null, maxQueued: cfg.maxQueued, upMaxQueued: cfg.upMaxQueued,
      patMinPct: cfg.patMinPct, stepHours: cfg.stepHours, alarmFromStage: stage,
    };
    if (raisesAlarm) {
      if (!alarm) alarm = { number: null, fromStage: stage, closing: false };
      ctx.alarmFromStage = alarm.fromStage;
      issueAction = buildIssueAction(alarm.number === null ? 'open' : 'comment', ctx);
    } else if (alarm) {
      ctx.alarmFromStage = alarm.fromStage;
      if (to >= alarm.fromStage) {
        alarm = { ...alarm, closing: true };
        issueAction = buildIssueAction('close', ctx);
      } else {
        issueAction = buildIssueAction('comment', ctx);
      }
    }

    const partial = stageAfter(to, {
      trips: isTrip ? [...trips, nowMs] : trips,
      alarmIssue: alarm,
    });
    return finish(partial, log, { rcChanges: plan, issueAction });
  }
}

/**
 * Stato da salvare quando la scrittura su RC non e' riuscita: i campioni e la
 * cache delle run avanzano, la transizione di stadio no (si ritenta al tick
 * successivo, che ricalcola la stessa decisione).
 */
export function samplesOnlyState(previous, next, failure) {
  const prev = normalizeState(previous, next?.stageSince ?? 0);
  return {
    ...prev,
    samples: next.samples,
    runs: next.runs,
    queued: next.queued,
    lastDecision: { ...(next.lastDecision || {}), action: 'publish_failed', reason: failure || 'publish_failed' },
  };
}

/** Descrizione della versione RC: `cadence-controller: stadio A→B, motivo`. */
export function describeVersion(log) {
  const text = `cadence-controller: stadio ${log.from}→${log.to}, ${log.reason}`;
  return text.length > VERSION_DESCRIPTION_MAX ? `${text.slice(0, VERSION_DESCRIPTION_MAX - 1)}…` : text;
}

/** Aggiorna `alarmIssue` dopo l'esito dell'azione sulla issue (puro). */
export function settleIssueResult(state, issueAction, result) {
  if (!issueAction || !result?.ok) return state;
  if (issueAction.type === 'close') return { ...state, alarmIssue: null };
  if (!state.alarmIssue) return state;
  return { ...state, alarmIssue: { ...state.alarmIssue, number: result.number ?? state.alarmIssue.number } };
}

// ── Adattatore Remote Config ────────────────────────────────────────────────

function parameterValue(parameter) {
  const value = parameter?.defaultValue;
  if (value && typeof value === 'object' && typeof value.value === 'string') return value.value;
  return null;
}

function findParameter(template, key) {
  if (template?.parameters && Object.hasOwn(template.parameters, key)) return template.parameters[key];
  for (const group of Object.values(template?.parameterGroups || {})) {
    if (group?.parameters && Object.hasOwn(group.parameters, key)) return group.parameters[key];
  }
  return undefined;
}

/** Valori grezzi dei parametri di controllo (undefined se assenti). */
export function readControllerConfig(template) {
  const read = (key) => {
    const value = parameterValue(findParameter(template, key));
    return value === null ? undefined : value;
  };
  return {
    mode: read(CADENCE_PARAMS.MODE),
    maxStage: read(CADENCE_PARAMS.MAX_STAGE),
    stepHours: read(CADENCE_PARAMS.STEP_HOURS),
    patMinPct: read(CADENCE_PARAMS.PAT_MIN_PCT),
    maxRunsPerHour: read(CADENCE_PARAMS.MAX_RUNS_PER_HOUR),
    blindMinutes: read(CADENCE_PARAMS.BLIND_MINUTES),
    stage2MaxParallel: read(CADENCE_PARAMS.STAGE2_MAX_PARALLEL),
    maxQueued: read(CADENCE_PARAMS.MAX_QUEUED),
    upMaxQueued: read(CADENCE_PARAMS.UP_MAX_QUEUED),
  };
}

/** Valori correnti dei tre attuatori ('' se assenti). */
export function readActuatorValues(template) {
  const out = {};
  for (const key of CADENCE_ACTUATOR_KEYS) out[key] = parameterValue(findParameter(template, key)) ?? '';
  return out;
}

/**
 * Copia del template con SOLO i tre attuatori toccati: gli altri parametri, le
 * condizioni, i gruppi, le descrizioni e i conditionalValues restano uguali.
 */
export function applyChangesToTemplate(template, changes, description) {
  const next = structuredClone(template);
  // Firebase Admin exposes etag on the prototype, which structuredClone drops.
  next.etag = template.etag;
  for (const { key, value } of changes) {
    if (!CADENCE_ACTUATOR_KEYS.includes(key)) throw new Error(`cadence_controller_key_not_allowed:${key}`);
    const existing = findParameter(next, key);
    if (existing) {
      existing.defaultValue = { value };
    } else {
      next.parameters = next.parameters || {};
      next.parameters[key] = {
        defaultValue: { value },
        valueType: 'STRING',
        description: 'Gestito da cadenceController',
      };
    }
  }
  if (description) next.version = { description };
  return next;
}

function isEtagConflict(error) {
  const code = error?.code;
  const status = error?.httpResponse?.status;
  if (status === 412
    || code === 'remote-config/failed-precondition'
    || code === 'remote-config/aborted') return true;
  // Remote Config can also report a version mismatch as HTTP 400 / INVALID_ARGUMENT.
  if (status !== 400 || code !== 'remote-config/invalid-argument' || typeof error.message !== 'string') return false;
  const mismatch = /^(?:(?:the )?(?:provided |remote config template |template )?(?:etag(?: version)?|version)(?: in the request)? (?:mismatch|(?:is )?stale|does not match)|stale (?:etag|version))\b/i;
  return mismatch.test(error.message.trim());
}

/**
 * Pubblica con l'etag del template letto. Un conflitto NON si ritenta nel
 * tick: si ritorna `{ ok:false, conflict:true }` e si riprova al successivo.
 */
export async function publishActuatorChanges(rcClient, template, changes, description) {
  if (!changes.length) return { ok: true, published: false };
  try {
    const next = applyChangesToTemplate(template, changes, description);
    const published = await rcClient.publishTemplate(next);
    return { ok: true, published: true, etag: published?.etag ?? null };
  } catch (error) {
    return {
      ok: false,
      conflict: isEtagConflict(error),
      error: String(error?.code || error?.message || 'publish_failed').slice(0, 200),
    };
  }
}

// ── Adattatore stato Firestore ──────────────────────────────────────────────

function stateRef(db) {
  return db.collection(CADENCE_STATE_COLLECTION).doc(CADENCE_STATE_DOC);
}

export async function loadCadenceState(db, nowMs) {
  const snap = await stateRef(db).get();
  const state = normalizeState(snap.exists ? snap.data() : null, nowMs);
  return { state, rev: state.rev };
}

/**
 * Salva in transazione con controllo ottimistico sulla revisione: se un altro
 * tick ha scritto nel frattempo non si sovrascrive.
 */
export async function saveCadenceState(db, nextState, expectedRev) {
  const ref = stateRef(db);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const currentRev = snap.exists && Number.isInteger(snap.data()?.rev) ? snap.data().rev : 0;
    if (currentRev !== expectedRev) return { saved: false, reason: 'rev_conflict' };
    tx.set(ref, { ...nextState, rev: expectedRev + 1 });
    return { saved: true, rev: expectedRev + 1 };
  });
}

// ── Adattatore GitHub: segnali ──────────────────────────────────────────────

function githubHeaders(token) {
  return githubApiHeaders(token, { 'User-Agent': 'frontaliere-cadence-controller' });
}

/** `GET /rate_limit` (non consuma quota): risorsa `core` del PAT. */
export async function fetchPatQuota({ fetch: fetchImpl, token }) {
  const response = await fetchImpl(`${GITHUB_API}/rate_limit`, {
    headers: githubHeaders(token),
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`rate_limit_http_${response.status}`);
  const body = await response.json();
  const core = body?.resources?.core ?? body?.rate;
  if (!core || !Number.isFinite(core.remaining) || !Number.isFinite(core.limit)) {
    throw new Error('rate_limit_shape');
  }
  return { remaining: core.remaining, limit: core.limit, resetAt: Number.isFinite(core.reset) ? core.reset * 1000 : null };
}

/**
 * Run create nell'ultima ora (`total_count`; GitHub lo limita a 1000 con il
 * filtro `created`).
 */
export async function fetchRunsLastHour({ fetch: fetchImpl, token, owner, repo, nowMs }) {
  const since = new Date(nowMs - HOUR_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const query = new URLSearchParams({ created: `>=${since}`, per_page: '1' });
  const response = await fetchImpl(
    `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?${query}`,
    { headers: githubHeaders(token), signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) },
  );
  if (!response.ok) throw new Error(`runs_http_${response.status}`);
  const body = await response.json();
  if (!Number.isInteger(body?.total_count) || body.total_count < 0) throw new Error('runs_shape');
  return { t: nowMs, count: body.total_count };
}

/** Run in coda del corpus (`status=queued`, `total_count`). Una sola chiamata, `per_page=1`. */
export async function fetchQueuedRuns({ fetch: fetchImpl, token, owner, repo, nowMs }) {
  const query = new URLSearchParams({ status: 'queued', per_page: '1' });
  const response = await fetchImpl(
    `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?${query}`,
    { headers: githubHeaders(token), signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) },
  );
  if (!response.ok) throw new Error(`queued_http_${response.status}`);
  const body = await response.json();
  if (!Number.isInteger(body?.total_count) || body.total_count < 0) throw new Error('queued_shape');
  return { t: nowMs, count: body.total_count };
}

// ── Adattatore GitHub: issue d'allarme ──────────────────────────────────────

async function githubJson(fetchImpl, token, url, init = {}) {
  const response = await fetchImpl(url, {
    ...init,
    headers: githubHeaders(token, { 'Content-Type': 'application/json' }),
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`github_http_${response.status}`);
  return response.json();
}

async function findOpenAlarmIssue({ fetch: fetchImpl, token, owner, repo, title, knownNumber }) {
  const base = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
  if (Number.isInteger(knownNumber) && knownNumber > 0) {
    try {
      const issue = await githubJson(fetchImpl, token, `${base}/${knownNumber}`);
      if (issue?.state === 'open' && !issue.pull_request && issue.title === title) return issue.number;
    } catch {
      // cade sulla ricerca per titolo
    }
  }
  for (let page = 1; page <= ISSUE_LOOKUP_MAX_PAGES; page += 1) {
    const query = new URLSearchParams({ state: 'open', labels: 'automation', per_page: '100', page: String(page) });
    const issues = await githubJson(fetchImpl, token, `${base}?${query}`);
    if (!Array.isArray(issues)) break;
    const found = issues.find((issue) => !issue.pull_request && issue.title === title);
    if (found) return found.number;
    if (issues.length < 100) break;
  }
  return null;
}

function safeLabels(labels) {
  // Mai `follow-up` ne' `agent:*`: farebbero partire il ciclo dei fixer.
  return labels.filter((label) => label !== 'follow-up' && !label.startsWith('agent:'));
}

/**
 * Esegue un'azione sulla issue d'allarme con dedup per titolo canonico:
 * `open` su una issue gia' aperta commenta, `comment` senza issue la crea,
 * `close` commenta e chiude. Ritorna `{ ok, number, op }`.
 */
export async function applyIssueAction({ fetch: fetchImpl, token, owner, repo, action, knownNumber = null }) {
  if (!action) return { ok: true, number: knownNumber, op: 'none' };
  const base = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
  const existing = await findOpenAlarmIssue({
    fetch: fetchImpl, token, owner, repo, title: action.title, knownNumber,
  });

  if (action.type === 'close') {
    if (existing === null) return { ok: true, number: null, op: 'none' };
    await githubJson(fetchImpl, token, `${base}/${existing}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body: action.comment }),
    });
    await githubJson(fetchImpl, token, `${base}/${existing}`, {
      method: 'PATCH',
      body: JSON.stringify({ state: 'closed', state_reason: 'completed' }),
    });
    return { ok: true, number: existing, op: 'closed' };
  }

  if (existing !== null) {
    await githubJson(fetchImpl, token, `${base}/${existing}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body: action.body }),
    });
    return { ok: true, number: existing, op: 'commented' };
  }
  const created = await githubJson(fetchImpl, token, base, {
    method: 'POST',
    body: JSON.stringify({ title: action.title, body: action.body, labels: safeLabels(action.labels) }),
  });
  return { ok: true, number: created?.number ?? null, op: 'created' };
}

// ── Tick ────────────────────────────────────────────────────────────────────

/**
 * Compone lettura -> decisione -> scrittura. Tutte le dipendenze sono iniettate.
 *
 * @param {object} deps
 * @param {{getTemplate:Function, publishTemplate:Function}} deps.rc   client Remote Config (firebase-admin)
 * @param {object} deps.db                      client Firestore (collection().doc(), runTransaction)
 * @param {Function} deps.fetch                 fetch iniettato
 * @param {() => Promise<string>} deps.getToken PAT del corpus (chiave RC passata dal chiamante)
 * @param {{owner:string, repo:string}} deps.corpus
 * @param {() => Date|number} [deps.now]
 * @param {{info?:Function, warn?:Function, error?:Function}} [deps.logger]
 */
export async function runCadenceControllerTick(deps) {
  const {
    rc, db, fetch: fetchImpl, getToken, corpus,
    now = () => new Date(),
    logger = console,
  } = deps || {};
  const emit = (level, payload) => {
    try { (logger?.[level] || logger?.info || (() => {}))('cadence-controller', JSON.stringify(payload)); } catch { /* il log non deve rompere il tick */ }
  };
  const nowMs = toMs(now());

  let template;
  try {
    template = await rc.getTemplate();
  } catch (error) {
    emit('error', { event: 'rc_read_failed', error: String(error?.message || error).slice(0, 200) });
    return { ok: false, mode: 'unknown', action: 'rc_read_failed' };
  }

  const config = readControllerConfig(template);
  const mode = normalizeConfig(config).mode;
  if (mode === 'off') {
    emit('info', { event: 'tick', mode: 'off' });
    return { ok: true, mode: 'off', action: 'off' };
  }

  let loaded;
  try {
    loaded = await loadCadenceState(db, nowMs);
  } catch (error) {
    emit('error', { event: 'state_read_failed', error: String(error?.message || error).slice(0, 200) });
    return { ok: false, mode, action: 'state_read_failed' };
  }
  const { state, rev } = loaded;

  // Segnali: un segnale non leggibile resta null e `decide` non agisce su di lui.
  const normalized = normalizeConfig(config);
  let token = null;
  try { token = await getToken(); } catch { token = null; }
  const signals = { pat: null, runs: state.runs, queued: null, rc: readActuatorValues(template) };
  const signalErrors = [];
  if (token) {
    try {
      signals.pat = await fetchPatQuota({ fetch: fetchImpl, token });
    } catch (error) {
      signalErrors.push(`pat:${String(error?.message || error).slice(0, 80)}`);
    }
    if (normalized.maxRunsPerHour !== null && (!state.runs || nowMs - state.runs.t >= RUNS_REFRESH_MS)) {
      try {
        signals.runs = await fetchRunsLastHour({
          fetch: fetchImpl, token, owner: corpus.owner, repo: corpus.repo, nowMs,
        });
      } catch (error) {
        signalErrors.push(`runs:${String(error?.message || error).slice(0, 80)}`);
      }
    }
    // Run in coda: al massimo una lettura ogni 10 minuti, in cache nello stato (anche in observe).
    const lastQueuedRead = state.queued.length ? state.queued[state.queued.length - 1] : null;
    if (!lastQueuedRead || nowMs - lastQueuedRead.t >= CADENCE_QUEUE_REFRESH_MS) {
      try {
        signals.queued = await fetchQueuedRuns({
          fetch: fetchImpl, token, owner: corpus.owner, repo: corpus.repo, nowMs,
        });
      } catch (error) {
        signalErrors.push(`queued:${String(error?.message || error).slice(0, 80)}`);
      }
    }
  } else {
    signalErrors.push('pat:token_unavailable');
  }

  const decision = decide({ now: nowMs, state, config, signals });
  let { nextState } = decision;
  let { issueAction } = decision;
  const summary = {
    ok: true,
    mode,
    action: decision.log.action,
    from: decision.log.from,
    to: decision.log.to,
    reason: decision.log.reason,
    rcPublished: false,
    issue: null,
  };

  if (mode === 'on' && decision.rcChanges.length) {
    const result = await publishActuatorChanges(rc, template, decision.rcChanges, describeVersion(decision.log));
    if (!result.ok) {
      nextState = samplesOnlyState(state, nextState, result.conflict ? 'etag_conflict' : 'publish_failed');
      issueAction = null;
      summary.ok = false;
      summary.action = result.conflict ? 'etag_conflict' : 'publish_failed';
      summary.error = result.error;
    } else {
      summary.rcPublished = result.published;
    }
  }

  if (mode === 'on' && issueAction && summary.ok && !token) {
    // PAT illeggibile (es. cecita' prolungata): l'allarme resta pendente nello
    // stato e si apre/commenta appena il token torna.
    summary.issue = 'no_token';
  } else if (mode === 'on' && issueAction && summary.ok) {
    try {
      const result = await applyIssueAction({
        fetch: fetchImpl,
        token,
        owner: corpus.owner,
        repo: corpus.repo,
        action: issueAction,
        knownNumber: nextState.alarmIssue?.number ?? null,
      });
      nextState = settleIssueResult(nextState, issueAction, result);
      summary.issue = result.op;
    } catch (error) {
      // L'allarme resta pendente nello stato e si ritenta al prossimo tick.
      summary.issue = 'failed';
      signalErrors.push(`issue:${String(error?.message || error).slice(0, 80)}`);
    }
  } else if (mode === 'on' && !issueAction && summary.ok && token && nextState.alarmIssue && (nextState.alarmIssue.closing || nextState.alarmIssue.number === null)) {
    // Allarme rimasto pendente da un tick precedente (apertura o chiusura fallite).
    const stage = nextState.stage;
    const ctx = {
      from: stage, to: stage, reason: 'riconciliazione dell\'allarme', pct: decision.log.pct,
      runsPerHour: decision.log.runsPerHour, queued: decision.log.queued, maxQueued: normalized.maxQueued,
      upMaxQueued: normalized.upMaxQueued, patMinPct: normalized.patMinPct, stepHours: normalized.stepHours,
      alarmFromStage: nextState.alarmIssue.fromStage,
    };
    const retry = nextState.alarmIssue.closing
      ? buildIssueAction('close', ctx)
      : buildIssueAction('open', ctx);
    try {
      const result = await applyIssueAction({
        fetch: fetchImpl, token, owner: corpus.owner, repo: corpus.repo,
        action: retry, knownNumber: nextState.alarmIssue.number,
      });
      nextState = settleIssueResult(nextState, retry, result);
      summary.issue = `retry_${result.op}`;
    } catch (error) {
      summary.issue = 'retry_failed';
      signalErrors.push(`issue:${String(error?.message || error).slice(0, 80)}`);
    }
  }

  try {
    const saved = await saveCadenceState(db, nextState, rev);
    summary.stateSaved = saved.saved;
    if (!saved.saved) summary.ok = false;
  } catch (error) {
    summary.stateSaved = false;
    summary.ok = false;
    signalErrors.push(`state:${String(error?.message || error).slice(0, 80)}`);
  }

  emit(summary.ok ? 'info' : 'warn', {
    event: 'tick',
    ...summary,
    log: decision.log,
    rcChanges: decision.rcChanges.map(({ key, value, previous }) => ({ key, value, previous })),
    signalErrors,
  });
  return summary;
}
