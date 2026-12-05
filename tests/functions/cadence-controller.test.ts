/**
 * tests/functions/cadence-controller.test.ts
 *
 * Copertura di functions/src/cadenceController.js: la logica pura `decide`
 * (modi off/observe/on, stadi, salita, discesa, anti-oscillazione con l'ora
 * legale di Zurigo, default sicuri), gli adattatori con client finti (template
 * RC con etag, stato Firestore, segnali GitHub, issue deduplicata) e il tick che
 * li compone. Nessuna rete, nessuna scrittura reale.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  CADENCE_ACTUATORS,
  CADENCE_ALARM_LABELS,
  CADENCE_ALARM_TITLE,
  CADENCE_PARAMS,
  applyChangesToTemplate,
  applyIssueAction,
  decide,
  defaultState,
  describeVersion,
  fetchPatQuota,
  fetchRunsLastHour,
  loadCadenceState,
  nextZurichMidnightMs,
  normalizeConfig,
  normalizeState,
  publishActuatorChanges,
  readActuatorValues,
  readControllerConfig,
  runCadenceControllerTick,
  saveCadenceState,
} from '../../functions/src/cadenceController.js';

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0); // 13:00 a Zurigo (CET)
const min = (n: number) => n * 60_000;
const hours = (n: number) => n * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const NN = CADENCE_ACTUATORS.NONNEWS;
const HI = CADENCE_ACTUATORS.HIGH;
const PA = CADENCE_ACTUATORS.PARALLEL;

const EMPTY_BASELINE = { [NN]: '', [HI]: '', [PA]: '' };
const rcAt = (stage: number, baseline: Record<string, string> = EMPTY_BASELINE) => ({
  [NN]: stage >= 1 ? 'all' : baseline[NN],
  [HI]: stage >= 2 ? 'all' : baseline[HI],
  [PA]: stage >= 2 ? '24' : '',
});
const pat = (pct: number) => ({ remaining: pct * 50, limit: 5000 });
const healthySamples = [{ t: NOW - min(10), pct: 60 }, { t: NOW - min(5), pct: 60 }];

const CFG = { mode: 'on', maxStage: '2', stepHours: '6', patMinPct: '30' };

function st(over: Record<string, unknown> = {}) {
  return {
    ...defaultState(NOW - hours(7)),
    stage: 0,
    stageSince: NOW - hours(7),
    samples: healthySamples,
    baseline: { ...EMPTY_BASELINE },
    ...over,
  };
}

function run(over: { state?: unknown; config?: unknown; signals?: unknown; now?: number } = {}) {
  return decide({
    now: over.now ?? NOW,
    state: over.state === undefined ? st() : over.state,
    config: over.config === undefined ? CFG : over.config,
    signals: (over.signals ?? { pat: pat(60), rc: rcAt(0) }) as never,
  });
}

describe('normalizeConfig', () => {
  it('usa i default della tabella quando i parametri mancano', () => {
    expect(normalizeConfig({})).toMatchObject({ mode: 'off', maxStage: 1, stepHours: 6, patMinPct: 30, maxRunsPerHour: null });
    expect(normalizeConfig(undefined)).toMatchObject({ mode: 'off', maxStage: 1 });
  });

  it.each([
    ['mode', { mode: 'ON!' }, 'mode', 'off'],
    ['mode vuoto', { mode: '  ' }, 'mode', 'off'],
    ['mode maiuscolo valido', { mode: ' Observe ' }, 'mode', 'observe'],
    ['maxStage fuori range -> 0', { maxStage: '3' }, 'maxStage', 0],
    ['maxStage non numerico -> 0', { maxStage: 'abc' }, 'maxStage', 0],
    ['maxStage negativo -> 0', { maxStage: '-1' }, 'maxStage', 0],
    ['stepHours non valido -> 6', { stepHours: '-2' }, 'stepHours', 6],
    ['stepHours zero -> 6', { stepHours: '0' }, 'stepHours', 6],
    ['stepHours decimale valido', { stepHours: '0.5' }, 'stepHours', 0.5],
    ['patMinPct sopra 90 -> 30', { patMinPct: '95' }, 'patMinPct', 30],
    ['patMinPct non numerico -> 30', { patMinPct: 'x' }, 'patMinPct', 30],
    ['maxRuns zero -> nessun tetto', { maxRunsPerHour: '0' }, 'maxRunsPerHour', null],
    ['maxRuns decimale -> nessun tetto', { maxRunsPerHour: '1.5' }, 'maxRunsPerHour', null],
    ['maxRuns valido', { maxRunsPerHour: '500' }, 'maxRunsPerHour', 500],
    ['maxRuns vuoto -> nessun tetto', { maxRunsPerHour: '' }, 'maxRunsPerHour', null],
    ['blindMinutes assente -> 30', {}, 'blindMinutes', 30],
    ['blindMinutes valido', { blindMinutes: '45' }, 'blindMinutes', 45],
    ['blindMinutes non numerico -> 30', { blindMinutes: 'x' }, 'blindMinutes', 30],
    ['blindMinutes zero -> 30', { blindMinutes: '0' }, 'blindMinutes', 30],
    ['blindMinutes negativo -> 30', { blindMinutes: '-5' }, 'blindMinutes', 30],
    ['blindMinutes oltre un giorno -> 30', { blindMinutes: '1441' }, 'blindMinutes', 30],
  ])('%s', (_name, raw, key, expected) => {
    expect((normalizeConfig(raw) as Record<string, unknown>)[key]).toBe(expected);
  });

  it('segnala i valori non validi nei warning', () => {
    expect(normalizeConfig({ mode: 'zzz', maxStage: 'q' }).warnings).toEqual(
      expect.arrayContaining(['mode_invalid:zzz', 'max_stage_invalid']),
    );
  });
});

describe('normalizeState', () => {
  it('uno stato illeggibile torna al default (stadio 0, nessun baseline)', () => {
    for (const raw of [null, undefined, 'x', 42]) {
      expect(normalizeState(raw, NOW)).toMatchObject({ stage: 0, stageSince: NOW, baseline: null, alarmIssue: null, samples: [] });
    }
  });

  it('scarta campi invalidi e tiene gli ultimi 12 campioni', () => {
    const samples = Array.from({ length: 20 }, (_, i) => ({ t: i + 1, pct: 50 }));
    const state = normalizeState({
      stage: 7, samples: [...samples, { t: 'x' }], trips: [1, 'a', NaN], baseline: { [NN]: 'a' },
      alarmIssue: { number: 'x', fromStage: 9 }, runs: { t: 1, count: -3 },
    }, NOW);
    expect(state.stage).toBe(0);
    expect(state.samples).toHaveLength(12);
    expect(state.trips).toEqual([1]);
    expect(state.baseline).toBeNull();
    expect(state.alarmIssue).toBeNull();
    expect(state.runs).toBeNull();
  });
});

describe('nextZurichMidnightMs (ora legale)', () => {
  it.each([
    ['inverno (UTC+1)', Date.UTC(2026, 11, 5, 10), Date.UTC(2026, 11, 5, 23)],
    ['estate (UTC+2)', Date.UTC(2026, 6, 1, 10), Date.UTC(2026, 6, 1, 22)],
    ['giorno del passaggio a ora legale (23 ore)', Date.UTC(2026, 2, 29, 12), Date.UTC(2026, 2, 29, 22)],
    ['giorno del ritorno a ora solare (25 ore)', Date.UTC(2026, 9, 25, 12), Date.UTC(2026, 9, 25, 23)],
    ['un secondo prima della mezzanotte', Date.UTC(2026, 11, 5, 22, 59, 59), Date.UTC(2026, 11, 5, 23)],
    ['alla mezzanotte esatta e\' la successiva', Date.UTC(2026, 11, 5, 23), Date.UTC(2026, 11, 6, 23)],
  ])('%s', (_name, from, expected) => {
    expect(nextZurichMidnightMs(from)).toBe(expected);
  });
});

describe('decide: modo off', () => {
  it.each([
    ['assente', {}],
    ['non valido', { ...CFG, mode: 'maybe' }],
    ['off esplicito', { ...CFG, mode: 'off' }],
    ['config nulla', null],
  ])('%s: non scrive nulla e non tocca lo stato', (_name, config) => {
    const state = st({ stage: 1 });
    const out = run({ state, config, signals: { pat: pat(5), rc: rcAt(1) } });
    expect(out.rcChanges).toEqual([]);
    expect(out.issueAction).toBeNull();
    expect(out.stage).toBe(1);
    expect(out.nextState.samples).toEqual(healthySamples); // nemmeno i campioni
    expect(out.nextState.trips).toEqual([]);
    expect(out.log.action).toBe('off');
  });
});

describe('decide: modo observe', () => {
  it('con le condizioni di salita logga cosa farebbe ma non cambia stadio ne\' scrive', () => {
    const out = run({ config: { ...CFG, mode: 'observe' } });
    expect(out.log).toMatchObject({ action: 'rise', wouldStage: 1, applied: false, mode: 'observe' });
    expect(out.stage).toBe(0);
    expect(out.nextState.stage).toBe(0);
    expect(out.nextState.stageSince).toBe(NOW - hours(7));
    expect(out.rcChanges).toEqual([]);
    expect(out.issueAction).toBeNull();
    expect(out.nextState.baseline).toEqual(EMPTY_BASELINE); // non ne salva di nuovi
  });

  it('aggiorna i campioni (e la cache delle run) anche senza scrivere', () => {
    const out = run({
      config: { ...CFG, mode: 'observe', maxRunsPerHour: '100' },
      signals: { pat: pat(55), rc: rcAt(0), runs: { t: NOW, count: 40 } },
    });
    expect(out.nextState.samples).toHaveLength(3);
    expect(out.nextState.samples.at(-1)).toEqual({ t: NOW, pct: 55 });
    expect(out.nextState.runs).toEqual({ t: NOW, count: 40 });
  });

  it('con le condizioni di discesa non registra trip ne\' apre issue', () => {
    const state = st({ stage: 1, samples: [{ t: NOW - min(5), pct: 20 }] });
    const out = run({ state, config: { ...CFG, mode: 'observe' }, signals: { pat: pat(18), rc: rcAt(1) } });
    expect(out.log).toMatchObject({ action: 'descend', wouldStage: 0, applied: false });
    expect(out.stage).toBe(1);
    expect(out.nextState.trips).toEqual([]);
    expect(out.nextState.alarmIssue).toBeNull();
    expect(out.issueAction).toBeNull();
    expect(out.rcChanges).toEqual([]);
  });

  it('non salva il baseline alla prima osservazione', () => {
    const out = run({ state: st({ baseline: null }), config: { ...CFG, mode: 'observe' }, signals: { pat: pat(60), rc: rcAt(0, { [NN]: 'ti', [HI]: '', [PA]: '' }) } });
    expect(out.nextState.baseline).toBeNull();
    expect(out.rcChanges).toEqual([]);
  });
});

describe('decide: prima attivazione', () => {
  it('salva i valori di partenza e conta le STEP_HOURS dall\'attivazione', () => {
    const current = { [NN]: 'ti,gr', [HI]: 'ch', [PA]: '' };
    const out = run({ state: st({ baseline: null }), signals: { pat: pat(60), rc: current } });
    expect(out.nextState.baseline).toEqual(current);
    expect(out.nextState.stageSince).toBe(NOW);
    expect(out.log.action).toBe('baseline');
    expect(out.rcChanges).toEqual([]);
    expect(out.stage).toBe(0);
  });

  it('uno stadio > 0 senza baseline non scrive (non si sa a cosa tornare)', () => {
    const out = run({ state: st({ stage: 1, baseline: null }), signals: { pat: pat(10), rc: rcAt(1) } });
    expect(out.log.reason).toBe('baseline_missing');
    expect(out.rcChanges).toEqual([]);
    expect(out.issueAction).toBeNull();
  });
});

describe('decide: salita', () => {
  it('0 -> 1 dopo STEP_HOURS sani: non-news su all', () => {
    const out = run();
    expect(out.stage).toBe(1);
    expect(out.rcChanges).toEqual([{ key: NN, value: 'all', previous: '' }]);
    expect(out.nextState.stageSince).toBe(NOW);
    expect(out.log).toMatchObject({ action: 'rise', from: 0, to: 1 });
    expect(describeVersion(out.log)).toMatch(/^cadence-controller: stadio 0→1, /);
  });

  it('1 -> 2: alta cadenza all e parallelismo 24, il non-news non si ripete', () => {
    const out = run({ state: st({ stage: 1 }), signals: { pat: pat(60), rc: rcAt(1) } });
    expect(out.stage).toBe(2);
    expect(out.rcChanges).toEqual([
      { key: HI, value: 'all', previous: '' },
      { key: PA, value: '24', previous: '' },
    ]);
  });

  it('sale di un solo stadio per volta', () => {
    expect(run({ config: { ...CFG, stepHours: '1' } }).stage).toBe(1);
  });

  it.each([
    ['STEP_HOURS non trascorse', { stageSince: NOW - hours(6) + 1 }, undefined, 'step_not_elapsed'],
    ['trip recente (dentro STEP_HOURS)', { trips: [NOW - hours(5)] }, undefined, 'recent_trip'],
    ['un campione sotto soglia+10', { samples: [{ t: NOW - min(10), pct: 60 }, { t: NOW - min(5), pct: 39.9 }] }, undefined, 'quota_not_healthy'],
    ['solo 2 campioni in tutto', { samples: [{ t: NOW - min(5), pct: 60 }] }, undefined, 'insufficient_samples'],
    ['campioni vecchi di oltre 30 minuti', { samples: [{ t: NOW - hours(2), pct: 60 }, { t: NOW - hours(1), pct: 60 }] }, undefined, 'samples_stale'],
    ['quota non letta in questo tick', {}, { pat: null, rc: rcAt(0) }, 'insufficient_samples'],
  ])('bloccata: %s', (_name, stateOver, signals, reason) => {
    const out = run({ state: st(stateOver), signals });
    expect(out.stage).toBe(0);
    expect(out.rcChanges).toEqual([]);
    expect(out.log.blockedBy).toBe(reason);
  });

  it('esattamente a soglia+10 sale', () => {
    expect(run({ state: st({ samples: [{ t: NOW - min(10), pct: 40 }, { t: NOW - min(5), pct: 40 }] }), signals: { pat: pat(40), rc: rcAt(0) } }).stage).toBe(1);
  });

  it('non supera MAX_STAGE', () => {
    const out = run({ state: st({ stage: 1 }), config: { ...CFG, maxStage: '1' }, signals: { pat: pat(60), rc: rcAt(1) } });
    expect(out.stage).toBe(1);
    expect(out.log.blockedBy).toBe('at_max_stage');
  });

  it('MAX_STAGE non valido: non sale mai', () => {
    const out = run({ config: { ...CFG, maxStage: 'abc' } });
    expect(out.stage).toBe(0);
    expect(out.log.warnings).toContain('max_stage_invalid');
  });

  it('un MAX_STAGE assente vale 1', () => {
    const noMax = { mode: 'on' };
    expect(run({ config: noMax }).stage).toBe(1);
    expect(run({ config: noMax, state: st({ stage: 1 }), signals: { pat: pat(60), rc: rcAt(1) } }).stage).toBe(1);
  });

  it('se il valore e\' gia\' quello voluto avanza lo stadio senza pubblicare', () => {
    const out = run({ signals: { pat: pat(60), rc: { ...rcAt(0), [NN]: 'all' } } });
    expect(out.stage).toBe(1);
    expect(out.rcChanges).toEqual([]);
  });
});

describe('decide: discesa', () => {
  const stage2 = (over = {}) => st({ stage: 2, samples: [{ t: NOW - min(5), pct: 20 }], ...over });

  it('2 campioni consecutivi sotto PAT_MIN_PCT: scende, restaura il baseline, registra il trip e apre la issue', () => {
    const baseline = { [NN]: 'ti', [HI]: 'ch', [PA]: '' };
    const out = run({
      state: stage2({ baseline }),
      signals: { pat: pat(18), rc: rcAt(2, baseline) },
    });
    expect(out.stage).toBe(1);
    expect(out.rcChanges).toEqual([
      { key: HI, value: 'ch', previous: 'all' },
      { key: PA, value: '', previous: '24' },
    ]);
    expect(out.nextState.trips).toEqual([NOW]);
    expect(out.nextState.stageSince).toBe(NOW);
    expect(out.nextState.alarmIssue).toEqual({ number: null, fromStage: 2, closing: false });
    expect(out.issueAction).toMatchObject({ type: 'open', title: CADENCE_ALARM_TITLE, labels: ['automation', 'priority:urgent'] });
    expect(out.issueAction?.body).toContain('2 -> 1');
    expect(describeVersion(out.log)).toMatch(/^cadence-controller: stadio 2→1, quota PAT/);
  });

  it('1 -> 0 riporta il non-news al valore di partenza', () => {
    const baseline = { [NN]: 'ti', [HI]: '', [PA]: '' };
    const out = run({
      state: st({ stage: 1, baseline, samples: [{ t: NOW - min(5), pct: 29 }] }),
      signals: { pat: pat(29.5), rc: rcAt(1, baseline) },
    });
    expect(out.stage).toBe(0);
    expect(out.rcChanges).toEqual([{ key: NN, value: 'ti', previous: 'all' }]);
  });

  it('esattamente a soglia non scende', () => {
    const out = run({ state: stage2({ samples: [{ t: NOW - min(5), pct: 30 }] }), signals: { pat: pat(30), rc: rcAt(2) } });
    expect(out.stage).toBe(2);
  });

  it.each([
    ['un solo campione sotto soglia', { samples: [{ t: NOW - min(5), pct: 80 }] }, undefined],
    ['campioni non consecutivi (alto in mezzo)', { samples: [{ t: NOW - min(10), pct: 10 }, { t: NOW - min(5), pct: 70 }] }, undefined],
    ['precedente di oltre 15 minuti fa', { samples: [{ t: NOW - min(20), pct: 10 }] }, undefined],
    ['campione precedente allo stadio corrente', { samples: [{ t: NOW - min(5), pct: 10 }], stageSince: NOW - min(2) }, undefined],
    ['quota non letta ora', {}, { pat: null, rc: rcAt(2) }],
  ])('non scende: %s', (_name, over, signals) => {
    const out = run({ state: stage2(over), signals: signals ?? { pat: pat(10), rc: rcAt(2) } });
    expect(out.stage).toBe(2);
    expect(out.issueAction).toBeNull();
    expect(out.nextState.trips).toEqual([]);
  });

  it('a stadio 0 con quota bassa non c\'e\' nulla da abbassare: niente trip ne\' issue', () => {
    const out = run({ state: st({ samples: [{ t: NOW - min(5), pct: 5 }] }), signals: { pat: pat(5), rc: rcAt(0) } });
    expect(out.stage).toBe(0);
    expect(out.nextState.trips).toEqual([]);
    expect(out.issueAction).toBeNull();
    expect(out.log.blockedBy).toBe('quota_low_stage0');
  });

  describe('run all\'ora', () => {
    const cfg = { ...CFG, maxStage: '1', maxRunsPerHour: '100' };
    it('oltre MAX_RUNS_PER_HOUR scende anche con la quota sana', () => {
      const out = run({ state: st({ stage: 1 }), config: cfg, signals: { pat: pat(90), rc: rcAt(1), runs: { t: NOW - min(10), count: 101 } } });
      expect(out.stage).toBe(0);
      expect(out.log.reason).toBe('run/h 101 oltre il tetto 100');
      expect(out.nextState.trips).toEqual([NOW]);
    });
    it('al tetto esatto non scende', () => {
      const out = run({ state: st({ stage: 1 }), config: cfg, signals: { pat: pat(90), rc: rcAt(1), runs: { t: NOW - min(10), count: 100 } } });
      expect(out.stage).toBe(1);
    });
    it('senza tetto impostato ignora le run', () => {
      const out = run({ state: st({ stage: 1 }), config: { ...CFG, maxStage: '1' }, signals: { pat: pat(90), rc: rcAt(1), runs: { t: NOW - min(10), count: 9999 } } });
      expect(out.stage).toBe(1);
    });
    it('una lettura precedente al cambio di stadio non conta due volte', () => {
      const out = run({ state: st({ stage: 1, stageSince: NOW - min(3) }), config: cfg, signals: { pat: pat(90), rc: rcAt(1), runs: { t: NOW - min(10), count: 500 } } });
      expect(out.stage).toBe(1);
    });
    it('una cache troppo vecchia non decide', () => {
      const out = run({ state: st({ stage: 1, stageSince: NOW - hours(8) }), config: cfg, signals: { pat: pat(90), rc: rcAt(1), runs: { t: NOW - hours(3), count: 500 } } });
      expect(out.stage).toBe(1);
    });
    it('usa la cache nello stato se il tick non porta una lettura nuova', () => {
      const out = run({ state: st({ stage: 1, runs: { t: NOW - min(30), count: 500 } }), config: cfg, signals: { pat: pat(90), rc: rcAt(1) } });
      expect(out.stage).toBe(0);
    });
  });

  it('il tetto di stadio abbassato fa scendere senza trip ne\' allarme', () => {
    const out = run({ state: st({ stage: 2 }), config: { ...CFG, maxStage: '1' }, signals: { pat: pat(90), rc: rcAt(2) } });
    expect(out.stage).toBe(1);
    expect(out.log.action).toBe('max_stage');
    expect(out.nextState.trips).toEqual([]);
    expect(out.issueAction).toBeNull();
    expect(out.rcChanges.map((c) => c.key)).toEqual([HI, PA]);
  });
});

describe('decide: anti-oscillazione', () => {
  const twoTrips = (t1: number, t2: number, extra = {}) => st({ trips: [t1, t2], samples: healthySamples, ...extra });

  it('con 2 trip in 24 ore non sale fino a mezzanotte di Zurigo, poi riprende', () => {
    const t1 = Date.UTC(2026, 11, 5, 3);
    const t2 = Date.UTC(2026, 11, 5, 4);
    // 22:59Z = 23:59 a Zurigo: ancora bloccato
    const before = Date.UTC(2026, 11, 5, 22, 59);
    const blocked = run({
      now: before,
      state: twoTrips(t1, t2, { stageSince: t2, samples: [{ t: before - min(10), pct: 60 }, { t: before - min(5), pct: 60 }] }),
      signals: { pat: pat(60), rc: rcAt(0) },
    });
    expect(blocked.stage).toBe(0);
    expect(blocked.log.blockedBy).toBe('antiflap_until_midnight');
    // 23:00Z = mezzanotte a Zurigo: sale
    const after = Date.UTC(2026, 11, 5, 23, 0);
    const resumed = run({
      now: after,
      state: twoTrips(t1, t2, { stageSince: t2, samples: [{ t: after - min(10), pct: 60 }, { t: after - min(5), pct: 60 }] }),
      signals: { pat: pat(60), rc: rcAt(0) },
    });
    expect(resumed.stage).toBe(1);
  });

  it('con l\'ora legale la mezzanotte e\' alle 22:00Z', () => {
    const base = Date.UTC(2026, 6, 1, 20);
    const cfg = { ...CFG, stepHours: '1' };
    const mk = (now: number) => run({
      now,
      config: cfg,
      state: twoTrips(base, base + min(30), { stageSince: base, samples: [{ t: now - min(10), pct: 60 }, { t: now - min(5), pct: 60 }] }),
      signals: { pat: pat(60), rc: rcAt(0) },
    });
    expect(mk(Date.UTC(2026, 6, 1, 21, 59)).log.blockedBy).toBe('antiflap_until_midnight');
    expect(mk(Date.UTC(2026, 6, 1, 22, 0)).stage).toBe(1);
  });

  it('un solo trip in 24 ore non fa scattare il blocco', () => {
    const out = run({ state: st({ trips: [NOW - hours(8)] }) });
    expect(out.stage).toBe(1);
  });

  it('i trip piu\' vecchi di 24 ore escono dalla finestra', () => {
    const out = run({ state: st({ trips: [NOW - hours(30), NOW - hours(25)] }) });
    expect(out.stage).toBe(1);
    expect(out.nextState.trips).toEqual([]);
  });

  it('una discesa dopo la finestra non lascia in giro trip vecchi', () => {
    const out = run({ state: st({ stage: 1, trips: [NOW - hours(30)], samples: [{ t: NOW - min(5), pct: 5 }] }), signals: { pat: pat(5), rc: rcAt(1) } });
    expect(out.nextState.trips).toEqual([NOW]);
  });
});

describe('decide: issue d\'allarme', () => {
  const alarm = (over = {}) => ({ number: 77, fromStage: 2, closing: false, ...over });

  it('seconda discesa con issue aperta: commento, non una nuova issue', () => {
    const out = run({
      state: st({ stage: 1, alarmIssue: alarm(), samples: [{ t: NOW - min(5), pct: 10 }] }),
      signals: { pat: pat(10), rc: rcAt(1) },
    });
    expect(out.issueAction?.type).toBe('comment');
    expect(out.nextState.alarmIssue).toEqual(alarm());
  });

  it('risalita sotto lo stadio di prima del trip: commenta', () => {
    const out = run({ state: st({ stage: 0, alarmIssue: alarm() }) });
    expect(out.stage).toBe(1);
    expect(out.issueAction?.type).toBe('comment');
    expect(out.nextState.alarmIssue?.closing).toBe(false);
  });

  it('risalita allo stadio di prima del trip: chiude', () => {
    const out = run({ state: st({ stage: 1, alarmIssue: alarm() }), signals: { pat: pat(60), rc: rcAt(1) } });
    expect(out.stage).toBe(2);
    expect(out.issueAction).toMatchObject({ type: 'close' });
    expect(out.issueAction?.comment).toContain('chiudo');
    expect(out.nextState.alarmIssue).toEqual(alarm({ closing: true }));
  });

  it('un cambio di stadio senza allarme non crea issue', () => {
    expect(run().issueAction).toBeNull();
  });

  it('le etichette non includono mai follow-up ne\' agent:*', () => {
    const out = run({ state: st({ stage: 1, samples: [{ t: NOW - min(5), pct: 10 }] }), signals: { pat: pat(10), rc: rcAt(1) } });
    expect(CADENCE_ALARM_LABELS).toEqual(['automation', 'priority:urgent']);
    for (const label of out.issueAction?.labels ?? []) {
      expect(label).not.toBe('follow-up');
      expect(label.startsWith('agent:')).toBe(false);
    }
  });
});

describe('decide: segnali e input mancanti', () => {
  it('template RC non letto: non scrive', () => {
    const out = run({ signals: { pat: pat(60), rc: null } });
    expect(out.rcChanges).toEqual([]);
    expect(out.log.reason).toBe('rc_unavailable');
    expect(out.stage).toBe(0);
  });

  it('now non valido: nessuna azione', () => {
    const out = decide({ now: 'ieri', state: st(), config: CFG, signals: { pat: pat(60), rc: rcAt(0) } as never });
    expect(out.rcChanges).toEqual([]);
    expect(out.log.reason).toBe('now_invalid');
  });

  it('segnali del tutto assenti: stadio e stato invariati, nessuna scrittura', () => {
    const out = decide({ now: NOW, state: st({ stage: 1 }), config: CFG });
    expect(out.stage).toBe(1);
    expect(out.rcChanges).toEqual([]);
    expect(out.issueAction).toBeNull();
  });

  it('la quota non valida (limit 0, negativa) non produce un campione', () => {
    for (const bad of [{ remaining: 5, limit: 0 }, { remaining: -1, limit: 5000 }, { remaining: 'x', limit: 5000 }]) {
      const out = run({ signals: { pat: bad, rc: rcAt(0) } });
      expect(out.nextState.samples).toHaveLength(2);
    }
  });

  it('conserva al massimo 12 campioni', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ t: NOW - min(70 - i * 5), pct: 60 }));
    const out = run({ state: st({ samples: many }) });
    expect(out.nextState.samples).toHaveLength(12);
    expect(out.nextState.samples.at(-1)).toEqual({ t: NOW, pct: 60 });
  });

  it('non muta lo stato ricevuto', () => {
    const state = st();
    const snapshot = JSON.stringify(state);
    run({ state });
    expect(JSON.stringify(state)).toBe(snapshot);
  });
});

describe('decide: cecita\' prolungata', () => {
  const NO_PAT = { pat: null };
  // Stadio 1, ultimo campione valido `ago` minuti fa.
  const blindState = (ago: number, over: Record<string, unknown> = {}) => st({
    stage: 1,
    samples: [{ t: NOW - min(ago + 5), pct: 60 }, { t: NOW - min(ago), pct: 60 }],
    ...over,
  });
  const blindRun = (state: unknown, over: { now?: number; config?: unknown; rc?: unknown } = {}) => run({
    state,
    now: over.now,
    config: over.config,
    signals: { ...NO_PAT, rc: over.rc ?? rcAt(1) },
  });

  it('sotto soglia (30 minuti esatti o meno) non scende', () => {
    for (const ago of [5, 29, 30]) {
      const out = blindRun(blindState(ago));
      expect(out.stage).toBe(1);
      expect(out.rcChanges).toEqual([]);
      expect(out.issueAction).toBeNull();
      expect(out.log.action).toBe('hold');
    }
  });

  it('sopra soglia scende di un solo stadio con motivo «segnali non leggibili»', () => {
    const out = blindRun(blindState(31));
    expect(out.stage).toBe(0);
    expect(out.log).toMatchObject({ action: 'blind', reason: 'segnali non leggibili', from: 1, to: 0, blindMinutes: 31 });
    expect(out.rcChanges).toEqual([{ key: NN, value: '', previous: 'all' }]);
    expect(out.nextState.stageSince).toBe(NOW);
    expect(describeVersion(out.log)).toBe('cadence-controller: stadio 1→0, segnali non leggibili');
  });

  it('un millisecondo oltre la soglia scende, alla soglia esatta no', () => {
    const exact = blindRun(blindState(0, { samples: [{ t: NOW - min(30), pct: 60 }] }));
    expect(exact.stage).toBe(1);
    const over = blindRun(blindState(0, { samples: [{ t: NOW - min(30) - 1, pct: 60 }] }));
    expect(over.stage).toBe(0);
  });

  it('dallo stadio 2 scende solo a 1 e ripristina i valori di alta cadenza', () => {
    const baseline = { [NN]: 'ti', [HI]: 'ch', [PA]: '' };
    const out = blindRun(blindState(45, { stage: 2, baseline }), { rc: rcAt(2, baseline) });
    expect(out.stage).toBe(1);
    expect(out.rcChanges).toEqual([
      { key: HI, value: 'ch', previous: 'all' },
      { key: PA, value: '', previous: '24' },
    ]);
  });

  it('non e\' un trip: niente trip registrato, niente anti-oscillazione', () => {
    const out = blindRun(blindState(45, { trips: [NOW - hours(3)] }));
    expect(out.nextState.trips).toEqual([NOW - hours(3)]); // invariati, nessun trip aggiunto
    // due discese per cecita' in 24 ore non bloccano la salita successiva
    const first = blindRun(blindState(45, { stage: 2 }), { rc: rcAt(2) });
    const second = blindRun(first.nextState, { now: NOW + min(31), rc: rcAt(1) });
    expect(second.nextState.trips).toEqual([]);
    expect(second.stage).toBe(0);
    const later = NOW + hours(6) + min(31);
    const back = run({
      now: later,
      state: { ...second.nextState, samples: [{ t: later - min(10), pct: 60 }, { t: later - min(5), pct: 60 }] },
      signals: { pat: pat(60), rc: rcAt(0) },
    });
    expect(back.stage).toBe(1);
    expect(back.log.blockedBy).toBeUndefined();
  });

  it('senza allarme apre la issue d\'allarme', () => {
    const out = blindRun(blindState(45));
    expect(out.issueAction).toMatchObject({ type: 'open', title: CADENCE_ALARM_TITLE, labels: ['automation', 'priority:urgent'] });
    expect(out.issueAction?.body).toContain('segnali non leggibili');
    expect(out.nextState.alarmIssue).toEqual({ number: null, fromStage: 1, closing: false });
  });

  it('con l\'allarme gia\' aperto lo commenta', () => {
    const out = blindRun(blindState(45, { stage: 2, alarmIssue: { number: 7, fromStage: 2, closing: false } }), { rc: rcAt(2) });
    expect(out.issueAction?.type).toBe('comment');
    expect(out.issueAction?.body).toContain('segnali non leggibili');
    expect(out.nextState.alarmIssue).toEqual({ number: 7, fromStage: 2, closing: false });
  });

  it('una ulteriore discesa richiede altri 30 minuti di cecita\'', () => {
    const baseline = { ...EMPTY_BASELINE };
    const first = blindRun(blindState(45, { stage: 2, baseline }), { rc: rcAt(2) });
    expect(first.stage).toBe(1);
    // il tick registra il numero della issue appena aperta
    const settled = { ...first.nextState, alarmIssue: { ...first.nextState.alarmIssue, number: 7 } };
    for (const delta of [5, 30]) {
      const waiting = blindRun(settled, { now: NOW + min(delta), rc: rcAt(1) });
      expect(waiting.stage).toBe(1);
      expect(waiting.issueAction).toBeNull();
    }
    const second = blindRun(settled, { now: NOW + min(31), rc: rcAt(1) });
    expect(second.stage).toBe(0);
    expect(second.issueAction?.type).toBe('comment');
    // a stadio 0 non c'e' piu' nulla da abbassare
    const third = blindRun(second.nextState, { now: NOW + min(90), rc: rcAt(0) });
    expect(third.stage).toBe(0);
    expect(third.issueAction).toBeNull();
  });

  it('il cambio di stadio recente azzera il conteggio anche con campioni vecchi', () => {
    const out = blindRun(blindState(300, { stageSince: NOW - min(10) }));
    expect(out.stage).toBe(1);
  });

  it('senza alcun campione conta dall\'ultimo cambio di stadio', () => {
    expect(blindRun(st({ stage: 1, samples: [], stageSince: NOW - hours(2) })).stage).toBe(0);
    expect(blindRun(st({ stage: 1, samples: [], stageSince: NOW - min(20) })).stage).toBe(1);
  });

  it('un campione valido in questo tick non e\' cecita\'', () => {
    const out = run({ state: blindState(300), signals: { pat: pat(60), rc: rcAt(1) }, config: { ...CFG, maxStage: '1' } });
    expect(out.stage).toBe(1);
    expect(out.log.action).not.toBe('blind');
  });

  it('a stadio 0 non c\'e\' nulla da fare', () => {
    const out = blindRun(st({ stage: 0, samples: [{ t: NOW - hours(3), pct: 60 }] }), { rc: rcAt(0) });
    expect(out.stage).toBe(0);
    expect(out.issueAction).toBeNull();
    expect(out.log.action).not.toBe('blind');
  });

  it('la soglia e\' configurabile; un valore non valido torna a 30', () => {
    expect(blindRun(blindState(11), { config: { ...CFG, blindMinutes: '10' } }).stage).toBe(0);
    expect(blindRun(blindState(9), { config: { ...CFG, blindMinutes: '10' } }).stage).toBe(1);
    for (const bad of ['abc', '0', '-3']) {
      const at20 = blindRun(blindState(20), { config: { ...CFG, blindMinutes: bad } });
      expect(at20.stage).toBe(1);
      expect(at20.log.warnings).toContain('blind_minutes_invalid');
      expect(blindRun(blindState(31), { config: { ...CFG, blindMinutes: bad } }).stage).toBe(0);
    }
  });

  it('observe: logga cosa farebbe ma non scende ne\' scrive', () => {
    const out = blindRun(blindState(45), { config: { ...CFG, mode: 'observe' } });
    expect(out.log).toMatchObject({ action: 'blind', wouldStage: 0, applied: false });
    expect(out.stage).toBe(1);
    expect(out.nextState.stage).toBe(1);
    expect(out.nextState.stageSince).toBe(NOW - hours(7));
    expect(out.rcChanges).toEqual([]);
    expect(out.issueAction).toBeNull();
    expect(out.nextState.alarmIssue).toBeNull();
  });

  it('off: nessuna scrittura', () => {
    const out = blindRun(blindState(45), { config: { ...CFG, mode: 'off' } });
    expect(out.stage).toBe(1);
    expect(out.rcChanges).toEqual([]);
    expect(out.issueAction).toBeNull();
  });

  it('il ritorno dei segnali riprende le regole normali: STEP_HOURS sani dall\'ultimo cambio di stadio', () => {
    const blindDescent = blindRun(blindState(45), { rc: rcAt(1) });
    const T = NOW;
    expect(blindDescent.nextState.stageSince).toBe(T);
    const healthyAt = (now: number) => run({
      now,
      state: { ...blindDescent.nextState, samples: [{ t: now - min(10), pct: 60 }, { t: now - min(5), pct: 60 }] },
      signals: { pat: pat(60), rc: rcAt(0) },
    });
    // segnali tornati, ma STEP_HOURS non ancora trascorse
    const early = healthyAt(T + hours(6) - min(1));
    expect(early.stage).toBe(0);
    expect(early.log.blockedBy).toBe('step_not_elapsed');
    // trascorse: sale
    const risen = healthyAt(T + hours(6));
    expect(risen.stage).toBe(1);
    expect(risen.log.action).toBe('rise');
  });

  it('risalita allo stadio di prima dell\'allarme: chiude la issue', () => {
    const blindDescent = blindRun(blindState(45), { rc: rcAt(1) });
    const now = NOW + hours(6);
    const back = run({
      now,
      state: { ...blindDescent.nextState, samples: [{ t: now - min(10), pct: 60 }, { t: now - min(5), pct: 60 }] },
      signals: { pat: pat(60), rc: rcAt(0) },
    });
    expect(back.stage).toBe(1);
    expect(back.issueAction?.type).toBe('close');
  });
});

// ── Adattatori ──────────────────────────────────────────────────────────────

function makeTemplate() {
  return {
    etag: 'etag-1',
    conditions: [{ name: 'ios', expression: 'device.os == \'ios\'' }],
    parameters: {
      KEEP_ME: { defaultValue: { value: 'x' }, description: 'non toccare', valueType: 'STRING' },
      [NN]: {
        defaultValue: { value: 'ti' },
        conditionalValues: { ios: { value: 'ch' } },
        description: 'sezioni non-news',
        valueType: 'STRING',
      },
      [CADENCE_PARAMS.MODE]: { defaultValue: { value: 'on' } },
      [CADENCE_PARAMS.MAX_STAGE]: { defaultValue: { value: '2' } },
      [CADENCE_PARAMS.MAX_RUNS_PER_HOUR]: { defaultValue: { value: '' } },
    },
    parameterGroups: {
      cadenza: { description: 'g', parameters: { [HI]: { defaultValue: { value: 'ch' }, description: 'alta cadenza' } } },
    },
    version: { versionNumber: '41', description: 'vecchia' },
  };
}

describe('template Remote Config', () => {
  it('legge config e attuatori, anche dentro un gruppo', () => {
    const template = makeTemplate();
    expect(readControllerConfig(template)).toEqual({
      mode: 'on', maxStage: '2', stepHours: undefined, patMinPct: undefined, maxRunsPerHour: '',
    });
    expect(readActuatorValues(template)).toEqual({ [NN]: 'ti', [HI]: 'ch', [PA]: '' });
  });

  it('cambia solo i tre attuatori e preserva tutto il resto', () => {
    const template = makeTemplate();
    const before = structuredClone(template);
    const next = applyChangesToTemplate(template, [
      { key: NN, value: 'all' },
      { key: HI, value: 'all' },
      { key: PA, value: '24' },
    ], 'cadence-controller: stadio 1→2, test');
    expect(template).toEqual(before); // input non mutato
    expect(next.etag).toBe('etag-1');
    expect(next.parameters.KEEP_ME).toEqual(before.parameters.KEEP_ME);
    expect(next.parameters[NN]).toEqual({ ...before.parameters[NN], defaultValue: { value: 'all' } }); // conditionalValues e descrizione intatti
    expect(next.parameterGroups.cadenza.parameters[HI]).toEqual({ ...before.parameterGroups.cadenza.parameters[HI], defaultValue: { value: 'all' } });
    expect(next.parameters[HI]).toBeUndefined(); // il parametro del gruppo non si duplica
    expect(next.parameters[PA].defaultValue).toEqual({ value: '24' });
    expect(next.conditions).toEqual(before.conditions);
    expect(next.version).toEqual({ description: 'cadence-controller: stadio 1→2, test' });
    const untouched = ['KEEP_ME', CADENCE_PARAMS.MODE, CADENCE_PARAMS.MAX_STAGE, CADENCE_PARAMS.MAX_RUNS_PER_HOUR];
    for (const key of untouched) expect(next.parameters[key]).toEqual(before.parameters[key]);
  });

  it('rifiuta un parametro che non e\' un attuatore', () => {
    expect(() => applyChangesToTemplate(makeTemplate(), [{ key: CADENCE_PARAMS.MODE, value: 'off' }], 'x')).toThrow(/key_not_allowed/);
    expect(() => applyChangesToTemplate(makeTemplate(), [{ key: 'KEEP_ME', value: 'y' }], 'x')).toThrow(/key_not_allowed/);
  });

  it('pubblica con l\'etag del template letto', async () => {
    const rc = { publishTemplate: vi.fn(async (t) => ({ ...t, etag: 'etag-2' })) };
    const result = await publishActuatorChanges(rc, makeTemplate(), [{ key: NN, value: 'all' }], 'd');
    expect(result).toEqual({ ok: true, published: true, etag: 'etag-2' });
    expect(rc.publishTemplate.mock.calls[0][0].etag).toBe('etag-1');
  });

  it('conflitto di etag: nessun retry nel tick', async () => {
    const error = Object.assign(new Error('Precondition failed: etag mismatch'), { code: 'remote-config/failed-precondition' });
    const rc = { publishTemplate: vi.fn(async () => { throw error; }) };
    const result = await publishActuatorChanges(rc, makeTemplate(), [{ key: NN, value: 'all' }], 'd');
    expect(result).toMatchObject({ ok: false, conflict: true });
    expect(rc.publishTemplate).toHaveBeenCalledTimes(1);
  });

  it('un altro errore di pubblicazione non e\' un conflitto', async () => {
    const rc = { publishTemplate: vi.fn(async () => { throw Object.assign(new Error('boom'), { code: 'remote-config/internal-error' }); }) };
    expect(await publishActuatorChanges(rc, makeTemplate(), [{ key: NN, value: 'all' }], 'd')).toMatchObject({ ok: false, conflict: false });
  });

  it('senza modifiche non pubblica', async () => {
    const rc = { publishTemplate: vi.fn() };
    expect(await publishActuatorChanges(rc, makeTemplate(), [], 'd')).toEqual({ ok: true, published: false });
    expect(rc.publishTemplate).not.toHaveBeenCalled();
  });
});

function makeDb(initial: Record<string, unknown> | null = null) {
  const store = { doc: initial as Record<string, unknown> | null, writes: 0 };
  const ref = {
    path: 'cadenceController/state',
    get: async () => ({ exists: store.doc !== null, data: () => store.doc }),
  };
  const db = {
    collection: (name: string) => ({ doc: (id: string) => { expect(`${name}/${id}`).toBe('cadenceController/state'); return ref; } }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      get: (r: typeof ref) => r.get(),
      set: (_r: typeof ref, data: Record<string, unknown>) => { store.doc = data; store.writes += 1; },
    }),
  };
  return { db, store };
}

describe('stato Firestore', () => {
  it('carica il default se il documento non esiste', async () => {
    const { db } = makeDb(null);
    const { state, rev } = await loadCadenceState(db, NOW);
    expect(state).toMatchObject({ stage: 0, stageSince: NOW });
    expect(rev).toBe(0);
  });

  it('salva in transazione incrementando la revisione', async () => {
    const { db, store } = makeDb({ rev: 3, stage: 1 });
    const out = await saveCadenceState(db, { ...defaultState(NOW), stage: 2 }, 3);
    expect(out).toEqual({ saved: true, rev: 4 });
    expect(store.doc).toMatchObject({ stage: 2, rev: 4 });
  });

  it('non sovrascrive se un altro tick ha scritto nel frattempo', async () => {
    const { db, store } = makeDb({ rev: 5, stage: 1 });
    const out = await saveCadenceState(db, { ...defaultState(NOW), stage: 2 }, 3);
    expect(out).toEqual({ saved: false, reason: 'rev_conflict' });
    expect(store.writes).toBe(0);
  });
});

function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('segnali GitHub', () => {
  it('legge la quota core da /rate_limit con il token del chiamante', async () => {
    const fetch = vi.fn(async () => response({ resources: { core: { limit: 5000, remaining: 1234, reset: 1_800_000_000 } } }));
    const out = await fetchPatQuota({ fetch, token: 'tok' });
    expect(out).toEqual({ remaining: 1234, limit: 5000, resetAt: 1_800_000_000_000 });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(url).toBe('https://api.github.com/rate_limit');
    expect(init.headers.Authorization).toBe('Bearer tok');
  });

  it('errore HTTP o forma inattesa: lancia', async () => {
    await expect(fetchPatQuota({ fetch: async () => response({}, 401), token: 't' })).rejects.toThrow('rate_limit_http_401');
    await expect(fetchPatQuota({ fetch: async () => response({ resources: {} }), token: 't' })).rejects.toThrow('rate_limit_shape');
  });

  it('conta le run dell\'ultima ora con total_count e per_page=1', async () => {
    const fetch = vi.fn(async () => response({ total_count: 321, workflow_runs: [] }));
    const out = await fetchRunsLastHour({ fetch, token: 'tok', owner: 'own', repo: 'rep', nowMs: NOW });
    expect(out).toEqual({ t: NOW, count: 321 });
    const url = new URL((fetch.mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toBe('/repos/own/rep/actions/runs');
    expect(url.searchParams.get('per_page')).toBe('1');
    expect(url.searchParams.get('created')).toBe(`>=${iso(NOW - hours(1)).replace('.000Z', 'Z')}`);
  });

  it('total_count mancante: lancia', async () => {
    await expect(fetchRunsLastHour({ fetch: async () => response({}), token: 't', owner: 'o', repo: 'r', nowMs: NOW })).rejects.toThrow('runs_shape');
  });
});

function makeGithub(initialIssues: Array<Record<string, unknown>> = []) {
  const issues = initialIssues.map((i) => ({ ...i }));
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  let next = 100;
  const fetch = vi.fn(async (url: string, init: { method?: string; body?: string } = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean); // repos o r issues [n] [comments]
    if (parts[3] !== 'issues') return response({ message: 'nf' }, 404);
    if (parts.length === 4 && method === 'GET') return response(issues.filter((i) => i.state === 'open'));
    if (parts.length === 4 && method === 'POST') {
      const created = { number: next += 1, state: 'open', ...body };
      issues.push(created);
      return response(created, 201);
    }
    const issue = issues.find((i) => String(i.number) === parts[4]);
    if (!issue) return response({ message: 'nf' }, 404);
    if (parts.length === 5 && method === 'GET') return response(issue);
    if (parts.length === 5 && method === 'PATCH') { Object.assign(issue, body); return response(issue); }
    if (parts[5] === 'comments' && method === 'POST') { issue.comments = [...((issue.comments as unknown[]) || []), body?.body]; return response({}, 201); }
    return response({}, 404);
  });
  return { fetch, issues, calls };
}

const openAction = { type: 'open', title: CADENCE_ALARM_TITLE, body: 'b', labels: ['automation', 'priority:urgent', 'follow-up', 'agent:fix'] };

describe('issue d\'allarme', () => {
  const base = { token: 't', owner: 'own', repo: 'rep' };

  it('crea con titolo canonico e solo le etichette ammesse', async () => {
    const gh = makeGithub();
    const out = await applyIssueAction({ ...base, fetch: gh.fetch, action: openAction });
    expect(out).toMatchObject({ ok: true, op: 'created' });
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0]).toMatchObject({ title: CADENCE_ALARM_TITLE, labels: ['automation', 'priority:urgent'] });
  });

  it('e\' deduplicata: con la issue gia\' aperta commenta e non ne crea un\'altra', async () => {
    const gh = makeGithub([{ number: 5, state: 'open', title: CADENCE_ALARM_TITLE }]);
    const out = await applyIssueAction({ ...base, fetch: gh.fetch, action: openAction });
    expect(out).toEqual({ ok: true, number: 5, op: 'commented' });
    expect(gh.issues).toHaveLength(1);
    expect(gh.calls.some((c) => c.method === 'POST' && c.url.endsWith('/issues'))).toBe(false);
  });

  it('non confonde pull request o titoli diversi con la issue d\'allarme', async () => {
    const gh = makeGithub([
      { number: 1, state: 'open', title: CADENCE_ALARM_TITLE, pull_request: {} },
      { number: 2, state: 'open', title: 'Altro' },
    ]);
    const out = await applyIssueAction({ ...base, fetch: gh.fetch, action: openAction });
    expect(out.op).toBe('created');
  });

  it('riusa il numero noto se la issue e\' ancora aperta', async () => {
    const gh = makeGithub([{ number: 9, state: 'open', title: CADENCE_ALARM_TITLE }]);
    const out = await applyIssueAction({ ...base, fetch: gh.fetch, action: { ...openAction, type: 'comment' }, knownNumber: 9 });
    expect(out).toEqual({ ok: true, number: 9, op: 'commented' });
  });

  it('un commento senza issue aperta la ricrea (l\'allarme non si perde)', async () => {
    const gh = makeGithub([{ number: 9, state: 'closed', title: CADENCE_ALARM_TITLE }]);
    const out = await applyIssueAction({ ...base, fetch: gh.fetch, action: { ...openAction, type: 'comment' }, knownNumber: 9 });
    expect(out.op).toBe('created');
  });

  it('chiude con un commento finale', async () => {
    const gh = makeGithub([{ number: 5, state: 'open', title: CADENCE_ALARM_TITLE }]);
    const out = await applyIssueAction({ ...base, fetch: gh.fetch, knownNumber: 5, action: { type: 'close', title: CADENCE_ALARM_TITLE, comment: 'fatto', labels: [] } });
    expect(out).toEqual({ ok: true, number: 5, op: 'closed' });
    expect(gh.issues[0]).toMatchObject({ state: 'closed', state_reason: 'completed', comments: ['fatto'] });
  });

  it('chiudere senza issue aperta non fa nulla', async () => {
    const gh = makeGithub();
    const out = await applyIssueAction({ ...base, fetch: gh.fetch, action: { type: 'close', title: CADENCE_ALARM_TITLE, comment: 'x', labels: [] } });
    expect(out.op).toBe('none');
    expect(gh.calls.every((c) => c.method === 'GET')).toBe(true);
  });
});

// ── Tick ────────────────────────────────────────────────────────────────────

function makeTick(opts: {
  mode?: string; extra?: Record<string, string>; state?: Record<string, unknown> | null;
  rcCurrent?: Record<string, string>; pctNow?: number; publishError?: Error; token?: string | null | 'throw';
  issues?: Array<Record<string, unknown>>; issueStatus?: number; runsCount?: number; rateLimitStatus?: number;
} = {}) {
  const template = makeTemplate();
  template.parameters[CADENCE_PARAMS.MODE].defaultValue.value = opts.mode ?? 'on';
  for (const [k, v] of Object.entries(opts.extra ?? {})) (template.parameters as Record<string, unknown>)[k] = { defaultValue: { value: v } };
  for (const [k, v] of Object.entries(opts.rcCurrent ?? {})) {
    if (k === HI) template.parameterGroups.cadenza.parameters[HI].defaultValue.value = v;
    else (template.parameters as Record<string, unknown>)[k] = { defaultValue: { value: v } };
  }
  const rc = {
    getTemplate: vi.fn(async () => structuredClone(template)),
    publishTemplate: vi.fn(async (t: unknown) => {
      if (opts.publishError) throw opts.publishError;
      return { ...(t as object), etag: 'etag-2' };
    }),
  };
  const { db, store } = makeDb(opts.state === undefined ? null : opts.state);
  const gh = makeGithub(opts.issues ?? []);
  const fetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (url.endsWith('/rate_limit') && opts.rateLimitStatus) return response({}, opts.rateLimitStatus);
    if (url.endsWith('/rate_limit')) return response({ resources: { core: { limit: 5000, remaining: (opts.pctNow ?? 60) * 50, reset: 1 } } });
    if (url.includes('/actions/runs')) return response({ total_count: opts.runsCount ?? 0 });
    if (opts.issueStatus) return response({}, opts.issueStatus);
    return gh.fetch(url, init);
  });
  const getToken = vi.fn(async () => {
    if (opts.token === 'throw') throw new Error('rc down');
    return opts.token === undefined ? 'pat' : opts.token;
  });
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return {
    rc, db, store, gh, fetch, getToken, logger,
    deps: { rc, db, fetch, getToken, corpus: { owner: 'own', repo: 'rep' }, now: () => new Date(NOW), logger },
  };
}

const stored = (over: Record<string, unknown> = {}) => ({ ...st(), rev: 4, ...over });

describe('runCadenceControllerTick', () => {
  it('off: non legge segnali, non scrive RC, Firestore ne\' issue', async () => {
    const t = makeTick({ mode: 'off', state: stored() });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ ok: true, mode: 'off' });
    expect(t.fetch).not.toHaveBeenCalled();
    expect(t.getToken).not.toHaveBeenCalled();
    expect(t.rc.publishTemplate).not.toHaveBeenCalled();
    expect(t.store.writes).toBe(0);
  });

  it('parametro MODE assente: come off', async () => {
    const t = makeTick({ state: stored() });
    (t.rc.getTemplate as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      const tpl = makeTemplate();
      delete (tpl.parameters as Record<string, unknown>)[CADENCE_PARAMS.MODE];
      return tpl;
    });
    expect((await runCadenceControllerTick(t.deps)).mode).toBe('off');
    expect(t.rc.publishTemplate).not.toHaveBeenCalled();
    expect(t.store.writes).toBe(0);
  });

  it('observe: aggiorna solo i campioni, nessuna scrittura su RC ne\' issue', async () => {
    const t = makeTick({ mode: 'observe', state: stored({ samples: [{ t: NOW - min(5), pct: 10 }], stage: 1 }), pctNow: 10, rcCurrent: { [NN]: 'all' } });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ ok: true, mode: 'observe', action: 'descend', rcPublished: false, issue: null });
    expect(t.rc.publishTemplate).not.toHaveBeenCalled();
    expect(t.gh.issues).toHaveLength(0);
    expect(t.gh.calls).toHaveLength(0);
    expect(t.store.writes).toBe(1);
    expect(t.store.doc).toMatchObject({ stage: 1, rev: 5, trips: [], alarmIssue: null });
    expect((t.store.doc as { samples: unknown[] }).samples).toHaveLength(2);
  });

  it('on: salita pubblicata con etag e descrizione, stato salvato', async () => {
    const t = makeTick({ state: stored({ baseline: { [NN]: 'ti', [HI]: 'ch', [PA]: '' } }) });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ ok: true, action: 'rise', from: 0, to: 1, rcPublished: true });
    const published = t.rc.publishTemplate.mock.calls[0][0] as ReturnType<typeof makeTemplate>;
    expect(published.etag).toBe('etag-1');
    expect(published.version.description).toMatch(/^cadence-controller: stadio 0→1, /);
    expect(published.parameters[NN].defaultValue.value).toBe('all');
    expect(published.parameters[NN].conditionalValues).toBeDefined();
    expect(t.store.doc).toMatchObject({ stage: 1, rev: 5 });
  });

  it('on: discesa, issue aperta e numero salvato nello stato', async () => {
    const t = makeTick({
      state: stored({ stage: 1, baseline: { [NN]: 'ti', [HI]: 'ch', [PA]: '' }, samples: [{ t: NOW - min(5), pct: 12 }] }),
      pctNow: 11, rcCurrent: { [NN]: 'all' },
    });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ ok: true, action: 'descend', rcPublished: true, issue: 'created' });
    expect(t.gh.issues[0]).toMatchObject({ title: CADENCE_ALARM_TITLE, labels: ['automation', 'priority:urgent'] });
    const doc = t.store.doc as { stage: number; trips: number[]; alarmIssue: { number: number } };
    expect(doc.stage).toBe(0);
    expect(doc.trips).toEqual([NOW]);
    expect(doc.alarmIssue.number).toBe(t.gh.issues[0].number);
    const published = t.rc.publishTemplate.mock.calls[0][0] as ReturnType<typeof makeTemplate>;
    expect(published.parameters[NN].defaultValue.value).toBe('ti');
  });

  it('on: conflitto di etag - nessun retry, stadio invariato, niente issue, i campioni avanzano', async () => {
    const conflict = Object.assign(new Error('etag'), { code: 'remote-config/failed-precondition' });
    const t = makeTick({
      state: stored({ stage: 1, baseline: { ...EMPTY_BASELINE }, samples: [{ t: NOW - min(5), pct: 12 }] }),
      pctNow: 11, rcCurrent: { [NN]: 'all' }, publishError: conflict,
    });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ ok: false, action: 'etag_conflict', rcPublished: false });
    expect(t.rc.publishTemplate).toHaveBeenCalledTimes(1);
    expect(t.gh.calls).toHaveLength(0);
    const doc = t.store.doc as { stage: number; trips: number[]; alarmIssue: unknown; samples: unknown[] };
    expect(doc.stage).toBe(1);
    expect(doc.trips).toEqual([]);
    expect(doc.alarmIssue).toBeNull();
    expect(doc.samples).toHaveLength(2);
  });

  it('on: issue non raggiungibile - l\'allarme resta pendente e il tick successivo lo riapre', async () => {
    const t1 = makeTick({
      state: stored({ stage: 1, baseline: { ...EMPTY_BASELINE }, samples: [{ t: NOW - min(5), pct: 12 }] }),
      pctNow: 11, rcCurrent: { [NN]: 'all' }, issueStatus: 500,
    });
    const first = await runCadenceControllerTick(t1.deps);
    expect(first).toMatchObject({ action: 'descend', issue: 'failed' });
    const saved = t1.store.doc as { stage: number; alarmIssue: { number: number | null } };
    expect(saved.stage).toBe(0);
    expect(saved.alarmIssue).toEqual({ number: null, fromStage: 1, closing: false });

    const t2 = makeTick({ state: saved, pctNow: 11 });
    const second = await runCadenceControllerTick(t2.deps);
    expect(second.issue).toBe('retry_created');
    expect((t2.store.doc as { alarmIssue: { number: number } }).alarmIssue.number).toBe(t2.gh.issues[0].number);
  });

  it('on: chiusura pendente - il tick successivo chiude la issue e azzera l\'allarme', async () => {
    const t = makeTick({
      state: stored({ stage: 1, alarmIssue: { number: 5, fromStage: 1, closing: true } }),
      issues: [{ number: 5, state: 'open', title: CADENCE_ALARM_TITLE }],
      extra: { [CADENCE_PARAMS.MAX_STAGE]: '1' }, rcCurrent: { [NN]: 'all' },
    });
    const out = await runCadenceControllerTick(t.deps);
    expect(out.issue).toBe('retry_closed');
    expect((t.store.doc as { alarmIssue: unknown }).alarmIssue).toBeNull();
    expect(t.gh.issues[0].state).toBe('closed');
  });

  it('token non disponibile: nessun segnale, nessuna scrittura su RC, stato salvato', async () => {
    for (const token of [null, 'throw'] as const) {
      const t = makeTick({ state: stored({ stage: 1 }), token, rcCurrent: { [NN]: 'all' } });
      const out = await runCadenceControllerTick(t.deps);
      expect(out.ok).toBe(true);
      expect(t.rc.publishTemplate).not.toHaveBeenCalled();
      expect(t.fetch).not.toHaveBeenCalled();
      expect((t.store.doc as { stage: number }).stage).toBe(1);
    }
  });

  it('lettura RC fallita: nessuna azione', async () => {
    const t = makeTick({ state: stored() });
    t.rc.getTemplate.mockRejectedValueOnce(new Error('rc'));
    expect(await runCadenceControllerTick(t.deps)).toMatchObject({ ok: false, action: 'rc_read_failed' });
    expect(t.store.writes).toBe(0);
  });

  it('le run all\'ora si leggono solo con il tetto impostato e una volta all\'ora', async () => {
    const without = makeTick({ state: stored() });
    await runCadenceControllerTick(without.deps);
    expect(without.fetch.mock.calls.some(([u]) => String(u).includes('/actions/runs'))).toBe(false);

    const withCap = makeTick({ state: stored({ stage: 1, runs: { t: NOW - min(30), count: 5 } }), extra: { [CADENCE_PARAMS.MAX_RUNS_PER_HOUR]: '100' }, rcCurrent: { [NN]: 'all' } });
    await runCadenceControllerTick(withCap.deps);
    expect(withCap.fetch.mock.calls.some(([u]) => String(u).includes('/actions/runs'))).toBe(false); // cache ancora valida

    const stale = makeTick({ state: stored({ stage: 1, runs: { t: NOW - hours(2), count: 5 } }), extra: { [CADENCE_PARAMS.MAX_RUNS_PER_HOUR]: '100' }, rcCurrent: { [NN]: 'all' }, runsCount: 250 });
    const out = await runCadenceControllerTick(stale.deps);
    expect(stale.fetch.mock.calls.filter(([u]) => String(u).includes('/actions/runs'))).toHaveLength(1);
    expect(out).toMatchObject({ action: 'descend' });
    expect((stale.store.doc as { runs: unknown }).runs).toEqual({ t: NOW, count: 250 });
  });

  it('tick concorrente: lo stato non viene sovrascritto', async () => {
    const t = makeTick({ state: stored() });
    t.getToken.mockImplementationOnce(async () => {
      (t.store.doc as { rev: number }).rev = 99; // un altro tick scrive durante il nostro
      return 'pat';
    });
    const out = await runCadenceControllerTick(t.deps);
    expect(out.stateSaved).toBe(false);
    expect(t.store.writes).toBe(0);
  });

  it('cecita\' con rate_limit in errore: scende, non registra trip e apre la issue', async () => {
    const t = makeTick({
      state: stored({ stage: 1, baseline: { ...EMPTY_BASELINE }, samples: [{ t: NOW - min(40), pct: 60 }] }),
      rcCurrent: { [NN]: 'all' }, rateLimitStatus: 500,
    });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ ok: true, action: 'blind', from: 1, to: 0, rcPublished: true, issue: 'created' });
    const published = t.rc.publishTemplate.mock.calls[0][0] as ReturnType<typeof makeTemplate>;
    expect(published.version.description).toBe('cadence-controller: stadio 1→0, segnali non leggibili');
    const doc = t.store.doc as { stage: number; trips: number[]; alarmIssue: { number: number } };
    expect(doc.stage).toBe(0);
    expect(doc.trips).toEqual([]);
    expect(doc.alarmIssue.number).toBe(t.gh.issues[0].number);
  });

  it('cecita\' con PAT illeggibile: scende subito, l\'issue resta pendente e si apre al ritorno del token', async () => {
    const t1 = makeTick({
      state: stored({ stage: 1, baseline: { ...EMPTY_BASELINE }, samples: [{ t: NOW - min(40), pct: 60 }] }),
      rcCurrent: { [NN]: 'all' }, token: 'throw',
    });
    const first = await runCadenceControllerTick(t1.deps);
    expect(first).toMatchObject({ ok: true, action: 'blind', rcPublished: true, issue: 'no_token' });
    expect(t1.fetch).not.toHaveBeenCalled();
    const saved = t1.store.doc as { stage: number; trips: number[]; alarmIssue: unknown };
    expect(saved.stage).toBe(0);
    expect(saved.trips).toEqual([]);
    expect(saved.alarmIssue).toEqual({ number: null, fromStage: 1, closing: false });

    const t2 = makeTick({ state: saved });
    const second = await runCadenceControllerTick(t2.deps);
    expect(second.issue).toBe('retry_created');
    expect(t2.gh.issues[0]).toMatchObject({ title: CADENCE_ALARM_TITLE });
  });

  it('cecita\' sotto soglia: nessuna scrittura', async () => {
    const t = makeTick({
      state: stored({ stage: 1, baseline: { ...EMPTY_BASELINE }, samples: [{ t: NOW - min(20), pct: 60 }] }),
      rcCurrent: { [NN]: 'all' }, token: null, extra: { [CADENCE_PARAMS.MAX_STAGE]: '1' },
    });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ ok: true, action: 'hold' });
    expect(t.rc.publishTemplate).not.toHaveBeenCalled();
  });

  it('cecita\' in observe: nessuna scrittura su RC ne\' issue', async () => {
    const t = makeTick({
      mode: 'observe',
      state: stored({ stage: 1, baseline: { ...EMPTY_BASELINE }, samples: [{ t: NOW - min(40), pct: 60 }] }),
      rcCurrent: { [NN]: 'all' }, rateLimitStatus: 500,
    });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ action: 'blind', rcPublished: false, issue: null });
    expect(t.rc.publishTemplate).not.toHaveBeenCalled();
    expect(t.gh.calls).toHaveLength(0);
    expect((t.store.doc as { stage: number }).stage).toBe(1);
  });

  it('prima attivazione in on salva il baseline senza pubblicare', async () => {
    const t = makeTick({ state: null });
    const out = await runCadenceControllerTick(t.deps);
    expect(out).toMatchObject({ ok: true, action: 'baseline', rcPublished: false });
    expect(t.rc.publishTemplate).not.toHaveBeenCalled();
    expect((t.store.doc as { baseline: unknown }).baseline).toEqual({ [NN]: 'ti', [HI]: 'ch', [PA]: '' });
  });
});
