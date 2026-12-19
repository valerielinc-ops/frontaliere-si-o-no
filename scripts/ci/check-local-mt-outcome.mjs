#!/usr/bin/env node
/**
 * Passo finale dei workflow di traduzione: fallisce se Argos non ha tradotto
 * nulla (o quasi) O se la prova dell'esito non si puo' leggere. Va eseguito dopo
 * il commit del lavoro degli altri fornitori, cosi' la run diventa rossa senza
 * perdere nulla e scatta il report dei workflow falliti.
 * Vedi scripts/lib/local-mt-outcome.mjs.
 *
 * Uso: node scripts/ci/check-local-mt-outcome.mjs [percorso-jsonl]
 * Default percorso: $LOCAL_MT_OUTCOME_PATH.
 * Passi eseguiti: $LOCAL_MT_BULK_OUTCOME e $LOCAL_MT_MOPUP_OUTCOME sono gli
 * `steps.<id>.outcome` dei due passi mop-up; un valore `skipped` o vuoto = il
 * passo non e' girato. Se nessuna delle due variabili e' definita (uso a mano) si
 * attende una passata. Con tutti i passi saltati Argos e' legittimamente spento.
 */
import fs from 'node:fs';
import { judgeLocalMtOutcome } from '../lib/local-mt-outcome.mjs';

const target = process.argv[2] || process.env.LOCAL_MT_OUTCOME_PATH || '';
const passVars = [process.env.LOCAL_MT_BULK_OUTCOME, process.env.LOCAL_MT_MOPUP_OUTCOME].filter((value) => value !== undefined);
const expectedPasses = passVars.length === 0 ? 1 : passVars.filter((value) => value && value !== 'skipped').length;

let text = null;
if (target) {
  try { text = fs.readFileSync(target, 'utf-8'); } catch { text = null; }
}
const result = judgeLocalMtOutcome({ text, expectedPasses });
const line = `${result.message} (esito: ${result.status})`;
const summaryPath = String(process.env.GITHUB_STEP_SUMMARY || '').trim();
if (summaryPath) {
  try { fs.appendFileSync(summaryPath, `### Argos translate\n\n${line}\n\n`); } catch { /* facoltativo */ }
}
if (result.exitCode !== 0) {
  console.error(`::error title=Argos non traduce::${line}`);
  process.exit(result.exitCode);
}
console.log(`✅ [local-mt-outcome] ${line}`);
