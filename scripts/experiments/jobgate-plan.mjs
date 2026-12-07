/**
 * jobgate-plan.mjs — piano statistico del test A/B in corso sul job gate,
 * fissato PRIMA di guardare i risultati. Lo leggono il readout
 * (scripts/analytics/job-gate-experiment-readout.mjs, per `--since`) e il
 * monitor (scripts/experiments/jobgate-monitor.mjs, per durata minima,
 * campione pianificato, guardrail e promozione). Ogni valore è
 * sovrascrivibile dalla CLI del monitor; cambiarlo QUI è una decisione di
 * piano, non un'ottimizzazione a risultati visti.
 *
 * Round 7 — `jobgate-v7`: control = popup viewers attivo, challenger = lo
 * stesso gate con il popup disattivato. Copy e stile del gate restano identici.
 *
 * Riferimento storico da superare: jobgate-v4 = 165/986, 16,73% (stima
 * operativa con campione limitato). Baseline attesa per il control popup-on:
 * jobgate-v6, finestra assestata 2026-11-15..2026-12-05 = 454/3054, 14,87%.
 *
 * Effetto minimo +20% relativo sulla baseline corrente (→ 17,84%), che supera
 * il riferimento v4 del 16,73%. Potenza 80%, α 0,05 per l'unico confronto.
 * Il volume osservato nella baseline V6 è 3.054 gate view in 21 giorni,
 * circa 145 persone al giorno. La funzione condivisa ricalcola il campione;
 * il target è circa 34 giorni di raccolta (35 al checkpoint settimanale), con
 * durata minima assoluta di 28 giorni. La finestra
 * parte dal giorno successivo al marker di
 * lancio server-only in Remote Config, così un ritardo fra merge e attivazione
 * non anticipa l'analisi.
 *
 * Round 4 (`jobgate-v4`) è stato chiuso anticipatamente su decisione del
 * proprietario: Spotlight aveva un segnale favorevole ma campione e potenza
 * insufficienti per una conclusione statistica.
 */

export const JOBGATE_PLAN = Object.freeze({
  experimentId: 'jobgate-v7',
  control: 'control',
  /** Remote Config supplies the exact launch date; this is a pre-launch fallback. */
  launchedAt: null,
  analysisStart: '2026-12-08',
  /** CR primaria del control attesa (iscritti job gate / persone gate_view, senza robot). */
  baselineRate: 0.1487,
  baselineWindow: 'jobgate-v6 control (popup on), 2026-11-15..2026-12-05 settled; 454/3054',
  /** Persone gate_view uniche al giorno (senza robot), tutte le braccia insieme. */
  dailyGatePersons: 145,
  /** Effetto minimo rilevabile relativo sulla CR primaria. */
  relativeMde: 0.2,
  alpha: 0.05,
  power: 0.8,
  /** Le decisioni si prendono solo su settimane intere (effetto giorno-della-settimana, meno sbirciate). */
  checkpointDays: 7,
  /** Durata minima in ogni caso (quattro settimane intere). */
  minDaysFloor: 28,
  /** Oltre questa durata senza vincente: nessun cambio automatico, decide il proprietario. */
  maxDays: 70,
  /** SRM: chi-quadro sulle persone con `experiment_assigned`. */
  srmAlpha: 0.001,
  guardrail: Object.freeze({
    /** p aggiustato Holm sotto cui un peggioramento è «significativo». */
    alpha: 0.05,
    /** Peggioramento relativo minimo per l'allarme (−10% rispetto al control). */
    minRelativeDrop: 0.1,
    /** Famiglie del readout controllate: CR primaria, auth/gate, conferma. */
    families: Object.freeze(['primary', 'authRate', 'confirmRate']),
  }),
  /**
   * Copertura minima dell'attribuzione: quota degli iscritti partiti dal job
   * gate che portano il tag `jobgate-v7:<braccio>`. Sotto soglia il
   * numeratore della CR primaria è parziale (e non in modo uguale fra i
   * bracci), quindi niente promozione automatica.
   */
  minAttributionCoverage: 0.8,
});
