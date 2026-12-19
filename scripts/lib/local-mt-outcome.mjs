/**
 * local-mt-outcome — esito delle richieste di traduzione Argos, per far
 * fallire la run quando il motore locale non traduce nulla.
 *
 * PERCHE'. Il 2026-12-18 torch 2.16.0 ha rotto il caricamento dei modelli stanza
 * di Argos: `🏁 Argos translate: 0 ok, 8638 failed` e `0 ok, 12080 failed` su due
 * run chiuse `success`, perche' i passi del mop-up sono `continue-on-error` e
 * `local-mt-mopup.mjs` con zero riuscite esce 0 per non toccare le slice. Nessun
 * allarme e coda di traduzione in crescita per due giorni.
 *
 * CONTRATTO. Ogni processo `local-mt-mopup.mjs` (identificato da `proc`) aggiunge
 * a `LOCAL_MT_OUTCOME_PATH` una o piu' righe di risultato JSONL (anche con zero
 * richieste, a secco o dopo un'eccezione) e, SOLO quando ha finito tutto compresa
 * la scrittura delle slice, una riga di chiusura `event: "done"`. Un processo
 * senza chiusura (eccezione dopo la riga del worker, riga di chiusura non
 * scrivibile, processo ucciso) non ha una prova valida: rosso. Un passo finale del
 * job, eseguito DOPO il commit del lavoro degli altri fornitori, legge il file con
 * `scripts/ci/check-local-mt-outcome.mjs`. La prova e' obbligatoria: file mancante,
 * illeggibile, con righe malformate o con meno passate dei passi mop-up eseguiti =
 * giudizio impossibile = rosso. Un Argos legittimamente saltato (tutti i passi
 * mop-up `skipped`) e' l'unico caso senza prova richiesta, e lo decide il
 * workflow, non il file.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

/** Sotto questo numero di richieste totali l'esito e' troppo piccolo per un giudizio. */
export const MIN_JUDGED_REQUESTS = 20;
/** Quota di richieste fallite oltre la quale la run e' rossa (0-1). */
export const MAX_FAILED_SHARE = 0.5;

/** Passate chiuse senza lavoro da giudicare: niente in coda, a secco, budget esaurito. */
export const SKIP_REASONS = Object.freeze(['dry-run', 'no-batch']);

/** Il worker non e' partito, e' uscito con errore o il processo e' andato in eccezione. */
export function isWorkerErrorReason(reason) {
  const text = String(reason || '');
  return text === 'spawn-error' || text === 'crashed' || text.startsWith('worker-exit');
}

/** Identifica questo processo nel registro: ogni processo deve chiudere con `done`. */
export const OUTCOME_PROCESS_ID = crypto.randomUUID();

export function recordLocalMtOutcome({ requests, ok, failed, reason = 'completed', event = 'result' }, env = process.env) {
  const target = String(env?.LOCAL_MT_OUTCOME_PATH || '').trim();
  if (!target) return false;
  try {
    fs.appendFileSync(target, `${JSON.stringify({
      at: new Date().toISOString(),
      requests: Math.max(0, Number(requests) || 0),
      ok: Math.max(0, Number(ok) || 0),
      failed: Math.max(0, Number(failed) || 0),
      reason,
      event,
      proc: OUTCOME_PROCESS_ID,
    })}\n`);
    return true;
  } catch (err) {
    // Never break a mop-up for the ledger, but never hide it either: the final
    // CI step fails when the proof of the pass is missing.
    console.error(`::warning::[local-mt-outcome] impossibile scrivere ${target}: ${err?.message || err}`);
    return false;
  }
}

/** Chiusura del processo: scritta solo dopo che TUTTO il lavoro, slice comprese, e' finito. */
export function recordLocalMtDone(env = process.env) {
  return recordLocalMtOutcome({ requests: 0, ok: 0, failed: 0, reason: 'done', event: 'done' }, env);
}

/**
 * @returns {{entries: object[], malformed: number}} righe valide e numero di righe scartate
 */
export function parseLocalMtOutcome(text) {
  const entries = [];
  let malformed = 0;
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed);
      const valid = row && typeof row === 'object' && !Array.isArray(row)
        && ['requests', 'ok', 'failed'].every((key) => Number.isFinite(Number(row[key])));
      if (valid) entries.push(row);
      else malformed++;
    } catch { malformed++; }
  }
  return { entries, malformed };
}

/**
 * @param {Array<{requests:number, ok:number, failed:number, reason?:string}>} entries
 * @returns {{verdict:'pass'|'fail'|'skip', requests:number, ok:number, failed:number, failedShare:number, message:string}}
 */
export function evaluateLocalMtOutcome(entries, {
  minRequests = MIN_JUDGED_REQUESTS,
  maxFailedShare = MAX_FAILED_SHARE,
} = {}) {
  let requests = 0;
  let ok = 0;
  let failed = 0;
  let workerError = null;
  for (const entry of entries || []) {
    const entryRequests = Math.max(0, Number(entry?.requests) || 0);
    const entryOk = Math.max(0, Number(entry?.ok) || 0);
    let entryFailed = Math.max(0, Number(entry?.failed) || 0);
    if (isWorkerErrorReason(entry?.reason)) {
      // A worker that did not start or died answered nothing: every request of the
      // pass failed, whatever the ledger line says. Counting it as zero failures
      // let a healthy pass 2a hide a broken pass 2c of thousands of requests.
      entryFailed = Math.max(entryFailed, entryRequests - entryOk);
      if (!workerError || entryRequests > workerError.requests) workerError = { reason: entry.reason, requests: entryRequests };
    }
    requests += entryRequests;
    ok += entryOk;
    failed += entryFailed;
  }
  // Le richieste senza risposta (worker fermato dal budget di tempo) NON contano
  // come fallite: un mop-up lungo viene interrotto di proposito e consegna i
  // risultati parziali. La quota si misura sulle richieste con una risposta.
  const answered = ok + failed;
  const failedShare = answered > 0 ? failed / answered : 0;
  const summary = `${ok} ok, ${failed} failed su ${requests} richieste`;
  const result = (verdict, message) => ({ verdict, requests, ok, failed, failedShare, message });
  if (workerError && (workerError.reason === 'crashed' || workerError.requests >= minRequests)) {
    return result('fail', `Il worker Argos non ha concluso la passata (${workerError.reason}, ${workerError.requests} richieste; ${summary}).`);
  }
  if (requests === 0) return result('skip', 'Argos: nessuna richiesta in coda, niente da giudicare.');
  if (requests < minRequests) return result('skip', `Argos: ${summary}, sotto la soglia di ${minRequests} richieste per un giudizio.`);
  if (ok === 0) return result('fail', `Argos non ha tradotto nulla (${summary}).`);
  if (failedShare > maxFailedShare) {
    return result('fail', `Argos ha fallito il ${Math.round(failedShare * 100)}% delle richieste con risposta (${summary}), oltre il ${Math.round(maxFailedShare * 100)}%.`);
  }
  return result('pass', `Argos: ${summary}.`);
}

/**
 * Giudizio completo del passo finale: prova obbligatoria, poi verdetto.
 *
 * @param {{text: string|null, expectedPasses: number}} input
 *   `text` = contenuto del registro (null se mancante o illeggibile);
 *   `expectedPasses` = quanti passi mop-up sono girati (0 = Argos saltato).
 * @returns {{exitCode:0|1, status:'skipped'|'invalid-proof'|'pass'|'fail', message:string}}
 */
export function judgeLocalMtOutcome({ text, expectedPasses }) {
  if (expectedPasses <= 0 && text == null) {
    return { exitCode: 0, status: 'skipped', message: 'Argos non e\' girato (tutti i passi mop-up saltati): niente da giudicare.' };
  }
  if (text == null) {
    return { exitCode: 1, status: 'invalid-proof', message: `Prova dell'esito Argos non disponibile: registro mancante o illeggibile con ${expectedPasses || 1} passo/i mop-up eseguito/i.` };
  }
  const { entries, malformed } = parseLocalMtOutcome(text);
  if (malformed > 0) {
    return { exitCode: 1, status: 'invalid-proof', message: `Prova dell'esito Argos non valida: ${malformed} riga/he malformata/e nel registro (${entries.length} valida/e).` };
  }
  const byProc = new Map();
  let anonymousResults = 0;
  for (const entry of entries) {
    if (!entry.proc) { if (entry.event !== 'done') anonymousResults++; continue; }
    if (!byProc.has(entry.proc)) byProc.set(entry.proc, []);
    byProc.get(entry.proc).push(entry);
  }
  // A process that never wrote its closing line did not finish its work (exception
  // after the worker line, closing line unwritable, process killed): its worker
  // line alone proves nothing about what was persisted.
  const unclosed = [...byProc.values()].filter((rows) => !rows.some((row) => row.event === 'done') || !rows.some((row) => row.event !== 'done'));
  if (unclosed.length > 0) {
    return { exitCode: 1, status: 'invalid-proof', message: `Prova dell'esito Argos incompleta: ${unclosed.length} passata/e senza riga di chiusura (eccezione dopo il worker o registro non scrivibile).` };
  }
  const passes = byProc.size + anonymousResults;
  const needed = Math.max(1, expectedPasses);
  if (passes < needed) {
    return { exitCode: 1, status: 'invalid-proof', message: `Prova dell'esito Argos incompleta: ${passes} passata/e registrata/e per ${needed} passo/i mop-up eseguito/i.` };
  }
  const verdict = evaluateLocalMtOutcome(entries.filter((entry) => entry.event !== 'done'));
  return { exitCode: verdict.verdict === 'fail' ? 1 : 0, status: verdict.verdict === 'fail' ? 'fail' : 'pass', message: verdict.message };
}
