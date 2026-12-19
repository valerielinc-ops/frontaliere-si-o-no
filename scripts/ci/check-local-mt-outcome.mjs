#!/usr/bin/env node
/**
 * Passo finale dei workflow di traduzione: fallisce se Argos non ha tradotto
 * nulla (o quasi). Va eseguito dopo il commit del lavoro degli altri fornitori,
 * cosi' la run diventa rossa senza perdere nulla e scatta il report dei workflow
 * falliti. Vedi scripts/lib/local-mt-outcome.mjs.
 *
 * Uso: node scripts/ci/check-local-mt-outcome.mjs [percorso-jsonl]
 * Default: $LOCAL_MT_OUTCOME_PATH. Senza file: esce 0 (nessuna passata Argos).
 */
import fs from 'node:fs';
import { evaluateLocalMtOutcome, parseLocalMtOutcome } from '../lib/local-mt-outcome.mjs';

const target = process.argv[2] || process.env.LOCAL_MT_OUTCOME_PATH || '';
if (!target || !fs.existsSync(target)) {
  console.log('ℹ️ [local-mt-outcome] Nessun file di esito: il mop-up Argos non e\' girato, niente da giudicare.');
  process.exit(0);
}
const result = evaluateLocalMtOutcome(parseLocalMtOutcome(fs.readFileSync(target, 'utf-8')));
const line = `${result.message} (esito: ${result.verdict})`;
const summaryPath = String(process.env.GITHUB_STEP_SUMMARY || '').trim();
if (summaryPath) {
  try { fs.appendFileSync(summaryPath, `### Argos translate\n\n${line}\n\n`); } catch { /* facoltativo */ }
}
if (result.verdict === 'fail') {
  console.error(`::error title=Argos non traduce::${line}`);
  process.exit(1);
}
console.log(`✅ [local-mt-outcome] ${line}`);
