import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  GA4_EXCLUDED_TRAFFIC,
  achievedPower,
  aggregateSubscribers,
  attributionCoverage,
  armFromVariantTag,
  buildBaseline,
  buildExperimentReadout,
  chiSquareSf,
  classifySubscriber,
  funnelUsersByArm,
  ga4And,
  ga4ExcludeTraffic,
  ga4Exact,
  ga4OnlyTraffic,
  holmAdjust,
  logGamma,
  metricBlock,
  normalCdf,
  normalQuantile,
  parseArmWeights,
  parseGa4Rows,
  relativeUplift,
  renderBaselineMarkdown,
  renderExcludedTraffic,
  renderExperimentMarkdown,
  sampleSizePerArm,
  srmCheck,
  sumGa4Metric,
  twoProportionZTest,
  wilsonInterval,
} from '../scripts/lib/experiment-stats.mjs';
import { resolveJobGateReadoutWindow } from '../scripts/lib/jobgate-readout-window.mjs';

// Valori di riferimento da R (stats) / statsmodels, non dal codice sotto test.
describe('normale standard', () => {
  it('Φ e Φ⁻¹ combaciano con i quantili noti', () => {
    expect(normalCdf(1.96)).toBeCloseTo(0.9750021, 6);
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(-2.5758293)).toBeCloseTo(0.005, 6);
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalQuantile(0.8)).toBeCloseTo(0.8416212, 6);
    expect(normalQuantile(0.001)).toBeCloseTo(-3.090232, 5);
  });
});

describe('wilsonInterval', () => {
  it('1/10 → prop.test(1, 10, correct = FALSE)$conf.int (0.017876, 0.404150)', () => {
    const ci = wilsonInterval(1, 10)!;
    expect(ci.p).toBeCloseTo(0.1, 12);
    expect(ci.lo).toBeCloseTo(0.01787621, 6);
    expect(ci.hi).toBeCloseTo(0.40415003, 6);
  });

  it('estremi 0/n e n/n restano in [0,1]', () => {
    const zero = wilsonInterval(0, 20)!;
    expect(zero.lo).toBe(0);
    expect(zero.hi).toBeCloseTo(0.1611252, 6);
    const all = wilsonInterval(20, 20)!;
    expect(all.hi).toBe(1);
    expect(all.lo).toBeCloseTo(0.8388748, 6);
  });

  it('null su input non definiti', () => {
    expect(wilsonInterval(0, 0)).toBeNull();
    expect(wilsonInterval(5, 3)).toBeNull();
  });
});

describe('twoProportionZTest', () => {
  it('50/1000 vs 70/1000 → X² = 3.5461, p = 0.0597 (prop.test senza correzione)', () => {
    const t = twoProportionZTest(50, 1000, 70, 1000)!;
    expect(t.z * t.z).toBeCloseTo(3.5461, 3);
    expect(t.pValue).toBeCloseTo(0.05969, 4);
    expect(t.diff).toBeCloseTo(0.02, 12);
  });

  it('segno di z segue il challenger (B − A)', () => {
    expect(twoProportionZTest(70, 1000, 50, 1000)!.z).toBeLessThan(0);
  });

  it('varianza nulla → p = 1, denominatore 0 → null', () => {
    expect(twoProportionZTest(0, 100, 0, 100)!.pValue).toBe(1);
    expect(twoProportionZTest(1, 0, 1, 10)).toBeNull();
  });

  it('uplift relativo', () => {
    expect(relativeUplift(0.05, 0.07)).toBeCloseTo(0.4, 12);
    expect(relativeUplift(0, 0.07)).toBeNull();
  });
});

describe('holmAdjust', () => {
  it('step-down monotono, nell\'ordine di input (p.adjust(method = "holm"))', () => {
    const adj = holmAdjust([0.01, 0.04, 0.03, 0.005]);
    expect(adj[0]).toBeCloseTo(0.03, 12);
    expect(adj[1]).toBeCloseTo(0.06, 12);
    expect(adj[2]).toBeCloseTo(0.06, 12);
    expect(adj[3]).toBeCloseTo(0.02, 12);
  });

  it('tronca a 1 e ignora i null nel conteggio delle ipotesi', () => {
    const adj = holmAdjust([0.6, null, 0.02]);
    expect(adj).toEqual([0.6, null, 0.04]);
    expect(holmAdjust([0.7, 0.8])).toEqual([1, 1]);
  });
});

describe('chi-quadro', () => {
  it('logGamma su valori noti', () => {
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 10);
    expect(logGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 10);
  });

  it('coda superiore = pchisq(x, df, lower.tail = FALSE)', () => {
    expect(chiSquareSf(3.841459, 1)).toBeCloseTo(0.05, 6);
    expect(chiSquareSf(5.991465, 2)).toBeCloseTo(0.05, 6);
    expect(chiSquareSf(10, 3)).toBeCloseTo(0.01856614, 7);
    expect(chiSquareSf(0.5, 4)).toBeCloseTo(0.9735010, 6);
    expect(chiSquareSf(0, 2)).toBe(1);
  });

  it('SRM: 5100/4900 su 50/50 non scatta (p≈0.0455), 5300/4700 sì', () => {
    const ok = srmCheck({ control: 5100, b: 4900 }, { control: 50, b: 50 })!;
    expect(ok.chi2).toBeCloseTo(4, 10);
    expect(ok.pValue).toBeCloseTo(0.0455003, 6);
    expect(ok.mismatch).toBe(false);
    const bad = srmCheck({ control: 5300, b: 4700 }, { control: 50, b: 50 })!;
    expect(bad.chi2).toBeCloseTo(36, 10);
    expect(bad.mismatch).toBe(true);
  });

  it('SRM con pesi non uniformi e braccio osservato senza peso', () => {
    const r = srmCheck({ control: 2000, x: 1000 }, { control: 2, x: 1 })!;
    expect(r.expected.control).toBeCloseTo(2000, 10);
    expect(r.pValue).toBeCloseTo(1, 10);
    const orphan = srmCheck({ control: 1000, x: 1000, ghost: 7 }, { control: 1, x: 1 })!;
    expect(orphan.missingWeights).toEqual(['ghost']);
    expect(orphan.mismatch).toBe(true);
    expect(srmCheck({ control: 10 }, { control: 1 })).toBeNull();
  });
});

describe('potenza', () => {
  it('0.10 → 0.12, α 0.05, potenza 0.8 → 3841 per braccio (Fleiss senza correzione)', () => {
    expect(sampleSizePerArm(0.1, 0.12)).toBe(3841);
  });

  it('la potenza raggiunta alla numerosità calcolata è ~0.8', () => {
    expect(achievedPower(3841, 3841, 0.1, 0.12)).toBeCloseTo(0.8, 2);
    expect(achievedPower(500, 500, 0.1, 0.12)!).toBeLessThan(0.2);
  });

  it('null su effetto nullo o tasso degenere', () => {
    expect(sampleSizePerArm(0, 0.1)).toBeNull();
    expect(sampleSizePerArm(0.1, 0.1)).toBeNull();
  });
});

// Fixture sintetiche con la forma della risposta GA4 Data API v1beta runReport.
const funnelFixture = {
  dimensionHeaders: [{ name: 'customEvent:variant' }, { name: 'customEvent:step' }],
  metricHeaders: [{ name: 'totalUsers', type: 'TYPE_INTEGER' }],
  rows: [
    { dimensionValues: [{ value: 'control' }, { value: 'gate_view' }], metricValues: [{ value: '1000' }] },
    { dimensionValues: [{ value: 'control' }, { value: 'auth_success' }], metricValues: [{ value: '90' }] },
    { dimensionValues: [{ value: 'benefit_first' }, { value: 'gate_view' }], metricValues: [{ value: '980' }] },
    { dimensionValues: [{ value: 'benefit_first' }, { value: 'auth_success' }], metricValues: [{ value: '120' }] },
    { dimensionValues: [{ value: '(not set)' }, { value: 'gate_view' }], metricValues: [{ value: '17' }] },
  ],
  rowCount: 5,
};

describe('parsing GA4', () => {
  it('indicizza per nome di header, non per posizione', () => {
    const swapped = {
      dimensionHeaders: [{ name: 'customEvent:step' }, { name: 'customEvent:variant' }],
      metricHeaders: [{ name: 'eventCount' }, { name: 'totalUsers' }],
      rows: [{ dimensionValues: [{ value: 'gate_view' }, { value: 'control' }], metricValues: [{ value: '55' }, { value: '44' }] }],
    };
    const [row] = parseGa4Rows(swapped);
    expect(row.dims['customEvent:variant']).toBe('control');
    expect(row.metrics.totalUsers).toBe(44);
    expect(funnelUsersByArm(swapped).byArm).toEqual({ control: { gate_view: 44 } });
  });

  it('funnel per braccio × step, (not set) a parte', () => {
    const { byArm, unattributed } = funnelUsersByArm(funnelFixture);
    expect(byArm).toEqual({
      control: { gate_view: 1000, auth_success: 90 },
      benefit_first: { gate_view: 980, auth_success: 120 },
    });
    expect(unattributed).toBe(17);
  });

  it('risposta vuota (nessuna riga) → zero, non eccezione', () => {
    expect(parseGa4Rows({ dimensionHeaders: [], metricHeaders: [] })).toEqual([]);
    expect(sumGa4Metric([], { keyDims: ['customEvent:variant'] })).toEqual({ byKey: {}, unattributed: 0 });
  });
});

describe('iscritti Firestore', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.UTC(2026, 8, 24, 12);

  it('accetta Timestamp admin, {_seconds}, ISO string; non espone l\'email', () => {
    const a = classifySubscriber({ created_at: { toMillis: () => 1000 }, status: 'confirmed', isActive: true, email: 'x@example.test' });
    expect(a.createdMs).toBe(1000);
    expect(a.confirmed).toBe(true);
    expect(a.active).toBe(true);
    expect(JSON.stringify(a)).not.toContain('example.test');
    const b = classifySubscriber({ subscribedAt: { _seconds: 2 }, confirmedAt: '1970-01-01T00:00:05.000Z' });
    expect(b.createdMs).toBe(2000);
    expect(b.confirmedWithin72h).toBe(true);
    expect(b.createdFromConsent).toBe(false);
  });

  it('senza campi di creazione ripiega sul timestamp del consenso, e lo dichiara', () => {
    const c = classifySubscriber({ consent_given_at: null, consent_ip_recorded_at: '2026-09-20T08:00:00.000Z', confirmed_at: { toMillis: () => Date.parse('2026-09-20T08:00:30.000Z') } });
    expect(c.createdMs).toBe(Date.parse('2026-09-20T08:00:00.000Z'));
    expect(c.createdFromConsent).toBe(true);
    expect(c.confirmedWithin72h).toBe(true);
  });

  it('status di soppressione batte isActive', () => {
    expect(classifySubscriber({ status: 'unsubscribed', isActive: true }).active).toBe(false);
  });

  it('aggrega nella finestra e conta i maturi per la conferma a 72h', () => {
    const subs = [
      { createdMs: now - 10 * DAY, confirmed: true, confirmedWithin72h: true, active: true, variant: 'jobgate-v3:control' },
      { createdMs: now - 5 * DAY, confirmed: true, confirmedWithin72h: false, active: false, variant: 'jobgate-v3:control' },
      { createdMs: now - 1 * DAY, confirmed: false, confirmedWithin72h: false, active: false, variant: 'jobgate-v3:benefit_first' },
      { createdMs: now - 40 * DAY, confirmed: true, confirmedWithin72h: true, active: true, variant: 'jobgate-v3:control' },
      { createdMs: null, confirmed: false, confirmedWithin72h: false, active: false, variant: 'jobgate-v3:control' },
      { createdMs: now - 2 * DAY, confirmed: true, confirmedWithin72h: true, active: true, variant: 'other-exp:control' },
    ].map((s) => ({ createdFromConsent: false, sourceCta: '', sourceChannel: '', ...s }));
    const agg = aggregateSubscribers(subs, {
      keyOf: (s: { variant: string }) => armFromVariantTag(s.variant, 'jobgate-v3'),
      startMs: now - 30 * DAY,
      endMs: now,
      nowMs: now,
    });
    expect(agg.outsideWindow).toBe(1);
    expect(agg.missingCreated).toBe(1);
    expect(agg.byKey).toEqual({
      control: { newSubscribers: 2, confirmed: 2, matured: 2, confirmedWithin72hMatured: 1, active: 1 },
      benefit_first: { newSubscribers: 1, confirmed: 0, matured: 0, confirmedWithin72hMatured: 0, active: 0 },
    });
  });

  it('armFromVariantTag', () => {
    expect(armFromVariantTag('jobgate-v3:control', 'jobgate-v3')).toBe('control');
    expect(armFromVariantTag('jobgate-v3:', 'jobgate-v3')).toBeNull();
    expect(armFromVariantTag('jobgate-v30:control', 'jobgate-v3')).toBeNull();
    expect(armFromVariantTag(null, 'jobgate-v3')).toBeNull();
  });
});

describe('buildExperimentReadout', () => {
  const ga = {
    control: { assigned: 5000, gateView: 4000, authSuccess: 360 },
    a: { assigned: 5050, gateView: 4050, authSuccess: 450 },
    b: { assigned: 4950, gateView: 3950, authSuccess: 350 },
  };
  const subs = {
    control: { newSubscribers: 80, confirmed: 40, matured: 70, confirmedWithin72hMatured: 35, active: 38 },
    a: { newSubscribers: 120, confirmed: 66, matured: 100, confirmedWithin72hMatured: 60, active: 60 },
    b: { newSubscribers: 82, confirmed: 41, matured: 75, confirmedWithin72hMatured: 36, active: 40 },
  };

  it('Holm applicato per famiglia sui confronti vs control', () => {
    const r = buildExperimentReadout({ arms: ['control', 'a', 'b'], ga, subs, weights: { control: 1, a: 1, b: 1 }, windowDays: 14 });
    expect(r.challengers).toEqual(['a', 'b']);
    const prim = r.comparisons.primary;
    const raw = [
      twoProportionZTest(80, 4000, 120, 4050)!.pValue,
      twoProportionZTest(80, 4000, 82, 3950)!.pValue,
    ];
    const adj = holmAdjust(raw);
    expect(prim[0].pValue).toBeCloseTo(raw[0], 12);
    expect(prim[0].pHolm).toBeCloseTo(adj[0]!, 12);
    expect(prim[1].pHolm).toBeCloseTo(adj[1]!, 12);
    expect(prim[0].uplift).toBeCloseTo((120 / 4050 - 0.02) / 0.02, 10);
    expect(prim[0].significant).toBe(adj[0]! < 0.05);
    expect(r.perArm.control.primary.ci95).not.toBeNull();
    expect(r.srm!.mismatch).toBe(false);
    expect(r.srmWeightsAssumed).toBe(false);
  });

  it('riporta le persone a cui è stato effettivamente mostrato il popup, solo nel readout V7', () => {
    const r = buildExperimentReadout({
      arms: ['control', 'popup_off'],
      ga: {
        control: { assigned: 50, gateView: 48, authSuccess: 8, popupViewers: 42 },
        popup_off: { assigned: 50, gateView: 49, authSuccess: 7, popupViewers: 0 },
      },
      subs: {},
      weights: { control: 50, popup_off: 50 },
    });
    expect(r.perArm.control.popupViewers).toBe(42);
    expect(r.perArm.popup_off.popupViewers).toBe(0);
    const markdown = renderExperimentMarkdown(r, {
      experimentId: 'jobgate-v7',
      since: '2026-12-08',
      until: '2026-12-14',
      includePopupViewers: true,
    });
    expect(markdown).toContain('Persone con popup visto');
    expect(markdown).toMatch(/\| `control` \| 50 \| 48 \| 8 \| 0 \|[^\n]*\| 42 \|/);
  });

  it('potenza: numerosità per +20% su CR control con α Bonferroni e stima dei giorni mancanti', () => {
    const r = buildExperimentReadout({ arms: ['control', 'a', 'b'], ga, subs, windowDays: 14 });
    expect(r.power.baselineRate).toBeCloseTo(0.02, 12);
    expect(r.power.requiredPerArm).toBe(sampleSizePerArm(0.02, 0.024, { alpha: 0.025, power: 0.8 }));
    expect(r.power.underpowered).toBe(true);
    const rowB = r.power.rows.find((x: { arm: string }) => x.arm === 'b')!;
    expect(rowB.nPerArmObserved).toBe(3950);
    expect(rowB.extraDaysEstimate).toBe(Math.ceil((r.power.requiredPerArm! - 3950) / (3950 / 14)));
    expect(r.srmWeightsAssumed).toBe(true);
  });

  it('iscritti Firestore > gate_view GA4: segnalato e troncato, non NaN', () => {
    const r = buildExperimentReadout({
      arms: ['control', 'a'],
      ga: { control: { gateView: 10, authSuccess: 1 }, a: { gateView: 10, authSuccess: 1 } },
      subs: { control: { newSubscribers: 12, confirmed: 0, matured: 0, confirmedWithin72hMatured: 0, active: 0 }, a: { newSubscribers: 3, confirmed: 0, matured: 0, confirmedWithin72hMatured: 0, active: 0 } },
    });
    expect(r.perArm.control.primary.overflow).toBe(true);
    expect(r.perArm.control.primary.x).toBe(12);
    expect(r.perArm.control.primary.rate).toBe(1);
    expect(r.perArm.control.primary.ci95![1]).toBeLessThanOrEqual(1);
    // La potenza usa lo stesso tasso limitato: 1 non ha un +20% sotto 100%.
    expect(r.power.baselineRate).toBe(1);
    expect(r.power.requiredPerArm).toBeNull();
    expect(r.comparisons.primary[0].pValue).not.toBeNaN();
    const md = renderExperimentMarkdown(r, { experimentId: 'jobgate-v3', since: '2026-09-25', until: '2026-10-08' });
    expect(md).toContain('superano le persone gate_view');
    // Nessun tasso sopra 100% (100,00% è il massimo legittimo).
    expect(md).not.toMatch(/(?:10[1-9]|1[1-9]\d|[2-9]\d\d|\d{4,}),\d{2}%/);
  });

  it('metricBlock: tasso e IC coerenti col numeratore limitato', () => {
    const over = metricBlock(15, 10);
    expect(over).toMatchObject({ x: 15, n: 10, rate: 1, overflow: true });
    expect(over.ci95).toEqual(metricBlock(10, 10).ci95);
    const normal = metricBlock(3, 10);
    expect(normal.rate).toBeCloseTo(0.3, 12);
    expect(normal.overflow).toBe(false);
    expect(metricBlock(5, 0)).toMatchObject({ rate: null, ci95: null, overflow: false });
  });

  it('potenza su CR limitata: overflow nel control non gonfia il tasso di base', () => {
    const r = buildExperimentReadout({
      arms: ['control', 'a'],
      ga: { control: { gateView: 100, authSuccess: 0 }, a: { gateView: 100, authSuccess: 0 } },
      subs: { control: { newSubscribers: 150, confirmed: 0, matured: 0, confirmedWithin72hMatured: 0, active: 0 }, a: { newSubscribers: 10, confirmed: 0, matured: 0, confirmedWithin72hMatured: 0, active: 0 } },
    });
    expect(r.perArm.control.primary.rate).toBe(1);
    expect(r.power.baselineRate).toBeLessThanOrEqual(1);
  });

  it('senza control: niente confronti, markdown lo dice', () => {
    const r = buildExperimentReadout({ arms: ['a'], ga: { a: ga.a }, subs: { a: subs.a } });
    expect(r.comparisons.primary[0].pValue).toBeNull();
    const md = renderExperimentMarkdown(r, { experimentId: 'jobgate-v3', since: '2026-09-25', until: '2026-10-08' });
    expect(md).toContain('nessun dato per il braccio di controllo');
  });

  it('markdown in italiano con tutte le sezioni', () => {
    const r = buildExperimentReadout({ arms: ['control', 'a', 'b'], ga, subs, weights: { control: 34, a: 33, b: 33 } });
    const md = renderExperimentMarkdown(r, { experimentId: 'jobgate-v3', since: '2026-09-25', until: '2026-10-08', notes: ['nota di prova'] });
    for (const heading of ['## Metriche per braccio', '## Confronti vs control', '## Controllo SRM', '## Potenza', '## Note']) {
      expect(md).toContain(heading);
    }
    expect(md).toContain('`a`');
    expect(md).toContain('nota di prova');
  });
});

describe('buildBaseline', () => {
  it('somma le CTA e calcola CR primaria e conferma', () => {
    const b = buildBaseline({
      gateView: 1000,
      authSuccess: 90,
      ctas: [
        'job_board_email_unlock',
        'job_board_social_unlock',
        'job_expired_email_unlock',
        'job_orphan_email_unlock',
        'job_bridge_email_unlock',
      ],
      ctaSubs: {
        job_board_email_unlock: { newSubscribers: 10, confirmed: 3, matured: 9, confirmedWithin72hMatured: 3, active: 3 },
        job_board_social_unlock: { newSubscribers: 15, confirmed: 12, matured: 15, confirmedWithin72hMatured: 12, active: 11 },
      },
    });
    expect(b.total.newSubscribers).toBe(25);
    expect(b.primary.rate).toBeCloseTo(0.025, 12);
    expect(b.total.confirmRate.rate).toBeCloseTo(0.6, 12);
    expect(b.perCta.job_expired_email_unlock.newSubscribers).toBe(0);
    expect(b.perCta.job_orphan_email_unlock.newSubscribers).toBe(0);
    expect(b.perCta.job_bridge_email_unlock.newSubscribers).toBe(0);
    const md = renderBaselineMarkdown(b, { since: '2026-09-09', until: '2026-09-22' });
    expect(md).toContain('Persone gate_view');
    expect(md).toContain('`job_board_social_unlock`');
  });
});

describe('parseArmWeights', () => {
  it('oggetto, oggetto con weight e array', () => {
    expect(parseArmWeights('{"control":50,"b":50}')).toEqual({ control: 50, b: 50 });
    expect(parseArmWeights('{"control":{"weight":2},"b":{"weight":1}}')).toEqual({ control: 2, b: 1 });
    expect(parseArmWeights('[{"arm":"control","weight":1},{"name":"b","weight":3}]')).toEqual({ control: 1, b: 3 });
  });

  it('peso 0 su un braccio è ammesso (braccio spento)', () => {
    expect(parseArmWeights('{"control":1,"b":0}')).toEqual({ control: 1, b: 0 });
  });

  it('rifiuta pesi mancanti, negativi o non interi', () => {
    expect(() => parseArmWeights('{"control":null,"b":1}')).toThrow(/peso non valido per `control`/);
    expect(() => parseArmWeights('{"control":-1,"b":1}')).toThrow(/intero >= 0/);
    expect(() => parseArmWeights('{"control":0.5,"b":1}')).toThrow(/intero >= 0/);
    expect(() => parseArmWeights('{"control":"50","b":1}')).toThrow(/intero >= 0/);
    expect(() => parseArmWeights('[{"arm":"control"}]')).toThrow(/peso non valido/);
  });

  it('tutti a 0, vuoto, non JSON o forma sbagliata → errore chiaro', () => {
    expect(() => parseArmWeights('{"control":0,"b":0}')).toThrow(/tutti i bracci hanno peso 0/);
    expect(() => parseArmWeights('{}')).toThrow(/nessun braccio/);
    expect(() => parseArmWeights('not json')).toThrow(/pesi non JSON/);
    expect(() => parseArmWeights('42')).toThrow(/atteso un oggetto/);
    expect(() => parseArmWeights('[{"weight":1}]')).toThrow(/senza nome di braccio/);
  });
});

/** Nomi di campo usati da un'espressione di filtro GA4 (ricorsivo). */
function filterFields(expr: unknown, out = new Set<string>()): Set<string> {
  if (!expr || typeof expr !== 'object') return out;
  const e = expr as Record<string, unknown>;
  if (e.filter && typeof e.filter === 'object') out.add((e.filter as { fieldName: string }).fieldName);
  for (const key of ['andGroup', 'orGroup']) {
    const group = e[key] as { expressions?: unknown[] } | undefined;
    for (const child of group?.expressions || []) filterFields(child, out);
  }
  if (e.notExpression) filterFields(e.notExpression, out);
  return out;
}

describe('traffico automatico escluso (GA4)', () => {
  const funnelFilter = ga4And(ga4Exact('eventName', 'job_auth_funnel'), ga4Exact('customEvent:experiment_id', 'jobgate-v3'));

  it('esclusione = filtro AND NOT(OR delle firme); nessuna firma = filtro invariato', () => {
    const f = ga4ExcludeTraffic(funnelFilter) as { andGroup: { expressions: unknown[] } };
    expect(f.andGroup.expressions[0]).toEqual(funnelFilter);
    expect(f.andGroup.expressions[1]).toEqual({ notExpression: { orGroup: { expressions: GA4_EXCLUDED_TRAFFIC.map((s) => s.filter) } } });
    expect(ga4ExcludeTraffic(funnelFilter, [])).toBe(funnelFilter);
    expect(ga4OnlyTraffic(funnelFilter, GA4_EXCLUDED_TRAFFIC[0])).toEqual({ andGroup: { expressions: [funnelFilter, GA4_EXCLUDED_TRAFFIC[0].filter] } });
  });

  it('la query per braccio × step resta entro il limite GA4 di 9 dimensioni', () => {
    // Misurato il 2026-09-25: con anche `browser` nella firma la Data API
    // rispondeva 400 «limited to 9 dimensions in a nested request».
    const fields = filterFields(ga4ExcludeTraffic(funnelFilter));
    for (const dim of ['customEvent:variant', 'customEvent:step']) fields.add(dim);
    expect(fields.size).toBeLessThanOrEqual(9);
    for (const sig of GA4_EXCLUDED_TRAFFIC) {
      const one = filterFields(ga4OnlyTraffic(funnelFilter, sig));
      expect(one.size + 2).toBeLessThanOrEqual(9);
    }
  });

  it('firma del robot 1280x1200: schermo, Windows, lingua inglese E Singapore', () => {
    const sig = GA4_EXCLUDED_TRAFFIC.find((s) => s.id === 'automation-1280x1200')!;
    expect(sig.filter).toEqual({
      andGroup: {
        expressions: [
          ga4Exact('screenResolution', '1280x1200'),
          ga4Exact('operatingSystem', 'Windows'),
          { filter: { fieldName: 'languageCode', stringFilter: { value: 'en', matchType: 'BEGINS_WITH' } } },
          ga4Exact('country', 'Singapore'),
        ],
      },
    });
  });

  it('firma Meta: la regex (match intero, come FULL_REGEXP) prende solo le sorgenti Facebook', () => {
    const sig = GA4_EXCLUDED_TRAFFIC.find((s) => s.id === 'meta-link-preview')!;
    const [sourceFilter, countryFilter] = (sig.filter as { andGroup: { expressions: Array<{ filter: Record<string, any> }> } }).andGroup.expressions;
    expect(sourceFilter.filter.stringFilter.matchType).toBe('FULL_REGEXP');
    const re = new RegExp(`^(?:${sourceFilter.filter.stringFilter.value})$`);
    for (const ok of ['facebook', 'facebook.com', 'm.facebook.com', 'l.facebook.com', 'lm.facebook.com', 'www.facebook.com']) expect(re.test(ok)).toBe(true);
    for (const no of ['google', 'notfacebook.com', 'facebook.com.evil.test', 'instagram.com', '(direct)']) expect(re.test(no)).toBe(false);
    expect(countryFilter.filter.inListFilter.values).toEqual(['United States', 'Sweden', 'Ireland']);
  });

  it('sezione del report: conteggi per firma e per braccio, o filtro disattivato', () => {
    const excluded = {
      applied: true,
      signatures: [{ id: 'automation-1280x1200', label: 'robot', assigned: { control: 3, a: 2 }, gateView: { control: 5, a: 4 } }],
    };
    const lines = renderExcludedTraffic(excluded, { arms: ['control', 'a'] }).join('\n');
    expect(lines).toContain('## Traffico automatico escluso');
    expect(lines).toContain('| robot (`automation-1280x1200`) | 5 | 9 | `control` 5, `a` 4 |');
    expect(renderExcludedTraffic({ applied: false, signatures: [] }).join('\n')).toContain('--include-bots');
    expect(renderExcludedTraffic(null)).toEqual([]);
    const baseline = renderExcludedTraffic({ applied: true, signatures: [{ id: 'x', label: 'robot', gateView: 1989 }] }).join('\n');
    expect(baseline).toMatch(/\| robot \(`x`\) \| 1\D?989 \|/);
    const r = buildExperimentReadout({ arms: ['control', 'a'], ga: { control: { gateView: 100, authSuccess: 10 }, a: { gateView: 100, authSuccess: 10 } }, subs: {} });
    const md = renderExperimentMarkdown(r, { experimentId: 'jobgate-v3', since: '2026-09-26', until: '2026-10-02', excluded });
    expect(md.indexOf('## Traffico automatico escluso')).toBeGreaterThan(md.indexOf('## Potenza'));
  });
});

describe('attributionCoverage', () => {
  it('conta tutte le superfici auth-gate con e senza braccio; esclude altre superfici e altre pagine', () => {
    const job = '/cerca-lavoro-ticino/impiegato-lugano-abc123/';
    const res = attributionCoverage([
      { variant: 'jobgate-v3:email_first', sourcePage: job, sourceComponent: 'JobBoard' },
      { variant: 'jobgate-v3:control', sourcePage: '/', sourceComponent: 'NewsletterPopup' },
      { variant: '', sourcePage: job, sourceComponent: 'authService' },
      { variant: '', sourcePage: `/en${job.replace('cerca-lavoro-ticino', 'find-jobs-ticino')}`, sourceComponent: 'authService' },
      { variant: '', sourcePage: job, sourceComponent: 'JobBoard' },
      { variant: '', sourcePage: job, sourceComponent: 'JobExpiredView' },
      { variant: '', sourcePage: job, sourceComponent: 'JobOrphanView' },
      { variant: '', sourcePage: job, sourceComponent: 'JobBridgeView' },
      { variant: '', sourcePage: '/calcolatore/', sourceComponent: 'authService' },
      { variant: 'authgate-model-v1:value_first', sourcePage: job, sourceComponent: 'CompanyFollowButton' },
    ], { experimentId: 'jobgate-v3' });
    expect(res).toEqual({
      tagged: 2,
      untaggedFromGate: 6,
      coverage: 2 / 8,
      untaggedByComponent: {
        authService: 2,
        JobBoard: 1,
        JobExpiredView: 1,
        JobOrphanView: 1,
        JobBridgeView: 1,
      },
    });
    expect(attributionCoverage([], { experimentId: 'jobgate-v3' }).coverage).toBeNull();
  });
});

describe('readout: finestra vincolata alla data effettiva di jobgate-v7', () => {
  const script = path.resolve(__dirname, '../scripts/analytics/job-gate-experiment-readout.mjs');
  const env = { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: '', FIREBASE_SERVICE_ACCOUNT_JSON: '' };

  it('parte dal giorno dopo il marker Remote Config e non accetta un intervallo precedente', () => {
    expect(resolveJobGateReadoutWindow({ until: '2026-10-22' }, {
      experimentStart: '2026-10-19',
    })).toEqual({ since: '2026-10-20', until: '2026-10-22' });
    expect(() => resolveJobGateReadoutWindow({ since: '2026-10-19', until: '2026-10-22' }, {
      experimentStart: '2026-10-19',
    })).toThrow(/precedes the experiment analysis start 2026-10-20/);
    expect(() => resolveJobGateReadoutWindow({ until: '2026-10-22' }, {
      defaultSince: null,
    })).toThrow(/serve --since/);
  });

  it('clippa --days alla data di attivazione effettiva', () => {
    expect(resolveJobGateReadoutWindow({ days: '14' }, {
      experimentStart: '2026-10-19',
      now: new Date('2026-10-30T12:00:00Z'),
    })).toEqual({ since: '2026-10-20', until: '2026-10-28' });
  });

  it('rifiuta --since e --days insieme invece di ignorare la data esplicita', () => {
    expect(() => resolveJobGateReadoutWindow({ since: '2026-10-22', days: '14' }, {
      experimentStart: '2026-10-19',
    })).toThrow(/--since and --days are mutually exclusive/);
  });

  it('keeps --baseline --days independent from the experiment launch floor', () => {
    expect(resolveJobGateReadoutWindow({ days: '14', baseline: true }, {
      defaultSince: '2026-10-20',
      now: new Date('2026-11-20T12:00:00Z'),
    })).toEqual({ since: '2026-11-05', until: '2026-11-18' });
  });

  it('con una finestra valida arriva al controllo delle credenziali (nessuna rete)', () => {
    const res = spawnSync(process.execPath, [script, '--until', '2026-10-13', '--include-bots'], { encoding: 'utf8', env });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('credenziali mancanti');
  });

  it('un esperimento diverso senza --since resta un errore esplicito', () => {
    const res = spawnSync(process.execPath, [script, '--experiment', 'altro-test', '--until', '2026-10-02'], { encoding: 'utf8', env });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('serve --since');
  });
});
