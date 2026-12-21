#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { getServiceAccountToken } from './lib/ga4-service-account.mjs';
import { GSC_READONLY_SCOPE } from './lib/gsc-property.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { collectMonthlyQueryGaps } from './lib/seo-monthly-query-gaps.mjs';

export function formatMonthlyComment(report, runUrl) {
  if (report.status !== 'ok') return null;
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(report.month) ||
      !/^https:\/\/github\.com\/valerielinc-ops\/frontaliere-si-o-no\/actions\/runs\/\d+$/.test(runUrl)) {
    throw new Error('Expected scheduled run metadata');
  }
  const { presente, candidato_assente: candidate, inconcludente: inconclusive } = report.outcomes;
  return [
    `<!-- seo-monthly-query-gaps:${report.month} -->`,
    '## Audit mensile query → pagina',
    '',
    `Search Console Web, dati finali ${report.window.start} → ${report.window.end}.`,
    `${report.returnedRows} righe esposte, ${report.thresholdRows} sopra soglia su ${report.thresholdPages} URL, ${report.attemptedPages} URL richiesti.`,
    `Dopo deduplica: ${presente} presenti, ${candidate} candidati da verificare, ${inconclusive} inconcludenti.`,
    '',
    'L’artefatto riporta i motivi. Verificare intento, fonti e publisher prima di modificare i contenuti.',
    `[Run e artefatto JSON](${runUrl})`,
    '',
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({ options: {
    'created-at': { type: 'string' }, out: { type: 'string' }, 'dry-run': { type: 'boolean' },
    'comment-out': { type: 'string' }, 'run-url': { type: 'string' },
  } });
  if (!values.out || !values['created-at'] || !Number.isFinite(Date.parse(values['created-at']))) {
    throw new Error('Expected run creation timestamp and report destination');
  }
  const token = await getServiceAccountToken([GSC_READONLY_SCOPE], { logInfo() {}, logError() {} });
  const report = await collectMonthlyQueryGaps({ token, createdAt: values['created-at'] });
  await writeFile(values.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (process.env.GITHUB_EVENT_NAME === 'schedule' && !values['dry-run'] && values['comment-out']) {
    const comment = formatMonthlyComment(report, values['run-url']);
    if (comment) await writeFile(values['comment-out'], comment, { flag: 'wx', mode: 0o600 });
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(() => {
    console.error('Raccolta SEO mensile interrotta. Verificare input, credenziali readonly e destinazione.');
    process.exitCode = 1;
  });
}
