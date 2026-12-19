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
 * CONTRATTO. `local-mt-mopup.mjs` aggiunge una riga JSONL per ogni passata a
 * `LOCAL_MT_OUTCOME_PATH` (se la variabile e' impostata); un passo finale del job,
 * eseguito DOPO il commit del lavoro degli altri fornitori, legge il file con
 * `scripts/ci/check-local-mt-outcome.mjs` e fallisce se `evaluateLocalMtOutcome`
 * dice `fail`. Senza file (passo saltato, Argos spento) non c'e' nulla da giudicare.
 */
import fs from 'node:fs';

/** Sotto questo numero di richieste totali l'esito e' troppo piccolo per un giudizio. */
export const MIN_JUDGED_REQUESTS = 20;
/** Quota di richieste fallite oltre la quale la run e' rossa (0-1). */
export const MAX_FAILED_SHARE = 0.5;

export function recordLocalMtOutcome({ requests, ok, failed, reason = 'completed' }, env = process.env) {
  const target = String(env?.LOCAL_MT_OUTCOME_PATH || '').trim();
  if (!target) return false;
  try {
    fs.appendFileSync(target, `${JSON.stringify({
      at: new Date().toISOString(),
      requests: Math.max(0, Number(requests) || 0),
      ok: Math.max(0, Number(ok) || 0),
      failed: Math.max(0, Number(failed) || 0),
      reason,
    })}\n`);
    return true;
  } catch {
    // The ledger is a convenience for the CI guard; it must never break a mop-up.
    return false;
  }
}

export function parseLocalMtOutcome(text) {
  const entries = [];
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed);
      if (row && typeof row === 'object') entries.push(row);
    } catch { /* riga illeggibile: ignorata */ }
  }
  return entries;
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
  for (const entry of entries || []) {
    requests += Math.max(0, Number(entry?.requests) || 0);
    ok += Math.max(0, Number(entry?.ok) || 0);
    failed += Math.max(0, Number(entry?.failed) || 0);
  }
  // Le richieste senza risposta (worker fermato dal budget di tempo) NON contano
  // come fallite: un mop-up lungo viene interrotto di proposito e consegna i
  // risultati parziali. La quota si misura sulle richieste con una risposta; un
  // worker che non ne ha data nessuna (ok === 0) e' coperto dalla regola sotto.
  const answered = ok + failed;
  const failedShare = answered > 0 ? failed / answered : 0;
  const summary = `${ok} ok, ${failed} failed su ${requests} richieste`;
  if (requests === 0) {
    return { verdict: 'skip', requests, ok, failed, failedShare, message: 'Argos: nessuna richiesta in coda, niente da giudicare.' };
  }
  if (requests < minRequests) {
    return { verdict: 'skip', requests, ok, failed, failedShare, message: `Argos: ${summary}, sotto la soglia di ${minRequests} richieste per un giudizio.` };
  }
  if (ok === 0) {
    return { verdict: 'fail', requests, ok, failed, failedShare, message: `Argos non ha tradotto nulla (${summary}).` };
  }
  if (failedShare > maxFailedShare) {
    return { verdict: 'fail', requests, ok, failed, failedShare, message: `Argos ha fallito il ${Math.round(failedShare * 100)}% delle richieste con risposta (${summary}), oltre il ${Math.round(maxFailedShare * 100)}%.` };
  }
  return { verdict: 'pass', requests, ok, failed, failedShare, message: `Argos: ${summary}.` };
}
