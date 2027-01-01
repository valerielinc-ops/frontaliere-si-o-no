#!/usr/bin/env node
/**
 * data-integrity-report.mjs — testo della issue urgente aperta da
 * `guard-data-integrity.yml` quando un file di dati su main si è troncato.
 *
 * Il testo dipende dall'esito del ripristino: se il push è stato respinto fino
 * all'ultimo tentativo il file è ancora rotto, e la issue deve dirlo (#24237).
 *
 * I due titoli stanno nel workflow, scritti per intero: la dedup li confronta.
 *
 * Uso: node scripts/ci/data-integrity-report.mjs
 * Env: VIOLATIONS, BEFORE, AFTER, RESTORE_OUTCOME (`outcome` del passo di
 * ripristino: solo `success` vale come ripristinato), RUN_URL.
 */
import { execFileSync } from 'node:child_process';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';

/**
 * @param {{
 *   violations: Array<{file: string, prevBytes: number, newBytes: number, shrinkPct?: number, reason?: string, restoreRef?: string, culprit?: string}>,
 *   before: string, after: string, restored: boolean, runUrl?: string,
 *   describeCommit?: (sha: string) => string,
 * }} options
 */
export function buildDataIntegrityReport({ violations, before, after, restored, runUrl = '', describeCommit = (sha) => sha }) {
  const rows = violations.map((violation) => {
    const size = `${violation.prevBytes} B -> ${violation.newBytes} B${violation.shrinkPct === undefined ? '' : ` (-${violation.shrinkPct}%)`}`;
    return [
      `- \`${violation.file}\`: ${size}${violation.reason ? `, ${violation.reason}` : ''}`,
      `  - ultimo contenuto buono: \`${violation.restoreRef ?? before}\``,
      `  - push da controllare: ${describeCommit(violation.culprit ?? after)}`,
    ].join('\n');
  });
  const outcome = restored
    ? 'Il guard ha **ripristinato** i file all\'ultimo contenuto buono.'
    : '**I file NON sono stati ripristinati**: il push del ripristino è fallito e su `main` ci sono ancora i dati troncati. Le prossime esecuzioni del guard ritentano, ma il ripristino va controllato a mano.';
  return [
    `## 🚨 File di dati troncato su main — ${restored ? 'ripristinato' : 'NON ripristinato'}`,
    '',
    `Tra \`${before}\` e \`${after}\` uno o più file di dati sono scesi oltre la soglia di sanità (>70% su file >1MB).`,
    outcome,
    '',
    `### File troncati${restored ? ' (ripristinati)' : ' (NON ripristinati)'}`,
    ...rows,
    '',
    '### Azione',
    ...(restored ? [] : ['0. Riporta subito i file al commit indicato come ultimo contenuto buono.']),
    '1. Trova chi ha scritto il file (workflow o script dietro il push indicato).',
    '2. Aggiungi un limite minimo alla scrittura: mai sovrascrivere un accumulatore con un ripiego vuoto (vedi `SANITY_FLOOR` in `scripts/discover-404s-via-inspection.mjs`).',
    '3. Chiudi questa issue quando la scrittura è protetta.',
    '',
    ...(runUrl ? [`Run: ${runUrl}`] : []),
    '_Filed automatically by Guard data integrity._',
  ].join('\n');
}

function describeCommitInGit(sha) {
  try {
    const [author, subject] = execFileSync('git', ['show', '-s', '--format=%an%x00%s', sha], { encoding: 'utf8' }).trim().split('\0');
    return `\`${sha}\` («${subject}», ${author})`;
  } catch {
    return `\`${sha}\``;
  }
}

if (isInvokedDirectly(import.meta.url)) {
  process.stdout.write(buildDataIntegrityReport({
    violations: JSON.parse(process.env.VIOLATIONS || '[]'),
    before: process.env.BEFORE || '?',
    after: process.env.AFTER || '?',
    restored: process.env.RESTORE_OUTCOME === 'success',
    runUrl: process.env.RUN_URL || '',
    describeCommit: describeCommitInGit,
  }));
}
