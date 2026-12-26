import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { JOB_ALERT_SEND_FIELDS } from '../scripts/lib/job-alert-send-fields.mjs';
import { collectAlertFieldReads } from './helpers/alertFieldReads.mjs';

/**
 * La query del sender proietta JOB_ALERT_SEND_FIELDS. Un campo letto ma non
 * proiettato non dà errore: vale `undefined`, e un alert in pausa, decaduto o senza
 * consenso cambierebbe esito in silenzio. Qui i campi letti si ricavano dal codice.
 */
const ROOT = path.resolve(__dirname, '..');
const SENDER = 'scripts/send-job-alerts.mjs';
const CADENCE = 'scripts/lib/jobAlertCadence.mjs';
// Aggiunti dal sender allo snapshot, non dal documento.
const NOT_IN_DOCUMENT = new Set(['ref', '__loadedUpdateTime', 'effectiveTier', 'cadenceManual', 'cadenceIntervalDays']);

const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const missingFrom = (result: ReturnType<typeof collectAlertFieldReads>) => [...result.reads.keys()]
  .filter((field) => !NOT_IN_DOCUMENT.has(field) && !JOB_ALERT_SEND_FIELDS.includes(field))
  .map((field) => `${field} (${[...result.reads.get(field)!].join(', ')})`);

function withEdit(file: string, from: string, to: string) {
  const source = read(file);
  expect(source.split(from).length, `${from} deve comparire una volta in ${file}`).toBe(2);
  return collectAlertFieldReads(ROOT, SENDER, { overrides: { [file]: source.replace(from, to) } });
}

describe('job alert: la proiezione copre tutti i campi letti dal sender', () => {
  const current = collectAlertFieldReads(ROOT, SENDER);

  it('ogni campo letto è nella select', () => {
    expect(missingFrom(current)).toEqual([]);
  });

  it('nella select non ci sono campi che nessuno legge', () => {
    expect(JOB_ALERT_SEND_FIELDS.filter((field) => !current.reads.has(field))).toEqual([]);
    expect(new Set(JOB_ALERT_SEND_FIELDS).size).toBe(JOB_ALERT_SEND_FIELDS.length);
    expect(JOB_ALERT_SEND_FIELDS).not.toContain('ranking_stats');
  });

  it('gli unici campi non chiesti a Firestore sono quelli che il sender aggiunge', () => {
    expect([...current.assigned].filter((field) => !NOT_IN_DOCUMENT.has(field))).toEqual([]);
  });

  it('nessun accesso resta fuori dalla vista dell’analisi', () => {
    expect([...current.dynamic]).toEqual([]);
    // Le due funzioni ricevute come parametro: `forEachJobAlertPlanBatch(alerts, callback)`
    // e il punto di prova del matcher, che di default è `planAlertMatch` (già seguito).
    expect([...current.unresolved].sort()).toEqual([`${SENDER}: callback`, `${SENDER}: planMatch`]);
    expect(current.files).toEqual(expect.arrayContaining([
      CADENCE, 'services/jobAlertMatching.mjs', 'functions/src/jobAlertBackfillCore.js',
      'functions/src/lib/subscriberPersonalization.js', 'scripts/lib/company-alert-routing.mjs',
    ]));
  });

  it('entrambe le query del sender usano la proiezione', () => {
    const queries = read(SENDER).match(/\.where\('active', '==', true\)[^;]*;/g) || [];
    expect(queries).toHaveLength(2);
    for (const query of queries) expect(query).toContain('.select(...JOB_ALERT_SEND_FIELDS).get()');
  });
});

describe('job alert: il controllo vede davvero un campo nuovo', () => {
  it('letto nel sender', () => {
    const result = withEdit(SENDER, 'alerts = alerts.filter((a) => a.paused !== true);', 'alerts = alerts.filter((a) => a.paused !== true && !a.campo_nuovo);');
    expect(missingFrom(result).join()).toContain('campo_nuovo');
  });

  it('letto in una funzione importata, anche se il parametro si chiama in un altro modo', () => {
    const result = withEdit(CADENCE, "doc?.userId ?? doc?.user_id ?? ''", "doc?.userId ?? doc?.campo_nuovo ?? ''");
    expect(missingFrom(result).join()).toContain('campo_nuovo');
  });

  it('letto per destrutturazione o con un nome calcolato', () => {
    const line = 'export function isManuallyPinned(alert) {\n';
    expect(missingFrom(withEdit(CADENCE, line, `${line}  const { campo_nuovo: x } = alert;\n`)).join()).toContain('campo_nuovo');
    expect([...withEdit(CADENCE, line, `${line}  const x = alert[qualcosa()];\n`).dynamic]).toHaveLength(1);
  });
});

describe('job-alert-sunset: stessa query, stessa regola', () => {
  it('chiede esattamente i campi che legge recipientsWithAllAlertsDecayed', () => {
    const entry = 'scripts/probe-sunset.mjs';
    const { reads, dynamic, unresolved } = collectAlertFieldReads(ROOT, entry, {
      overrides: { [entry]: "import { recipientsWithAllAlertsDecayed } from './lib/jobAlertCadence.mjs';\nrecipientsWithAllAlertsDecayed(alerts);\n" },
    });
    const select = read('scripts/job-alert-sunset.mjs').match(/\.select\(([^)]*)\)/)?.[1] || '';
    expect([...select.matchAll(/'([^']+)'/g)].map((match) => match[1]).sort()).toEqual([...reads.keys()].sort());
    expect([...dynamic, ...unresolved]).toEqual([]);
  });
});
