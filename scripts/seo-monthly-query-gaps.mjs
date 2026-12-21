#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { getServiceAccountToken } from './lib/ga4-service-account.mjs';
import { GSC_READONLY_SCOPE } from './lib/gsc-property.mjs';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { collectMonthlyQueryGaps } from './lib/seo-monthly-query-gaps.mjs';

const repo = 'valerielinc-ops/frontaliere-si-o-no';
const issue = '22629';

export function formatMonthlyComment(report) {
  if (report.status !== 'ok') return null;
  const { start, end } = report.window;
  const { presente, candidato_assente: candidate, inconcludente: inconclusive } = report.outcomes;
  const { returnedRows, thresholdRows, thresholdPages, attemptedPages } = report;
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(report.month) ||
      ![start, end].every(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) ||
      ![returnedRows, thresholdRows, thresholdPages, attemptedPages, presente, candidate, inconclusive]
        .every(value => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error('Dati aggregati non validi.');
  }
  return [
    `<!-- seo-monthly-query-gaps:${report.month} -->`,
    '## Audit mensile query → pagina',
    '',
    `Search Console Web, dati finali ${start} → ${end}.`,
    `${returnedRows} righe esposte, ${thresholdRows} sopra soglia su ${thresholdPages} pagine, ${attemptedPages} pagine richieste.`,
    `Dopo deduplica: ${presente} presenti, ${candidate} candidati da verificare, ${inconclusive} inconcludenti.`,
    '',
    'La coda dettagliata è disponibile al coordinatore sul Mac agenti. Verificare intento, fonti e publisher prima di modificare i contenuti.',
  ].join('\n') + '\n';
}

async function privateDirectory(path) {
  if (!isAbsolute(path)) throw new Error('Directory privata non valida.');
  await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) {
    throw new Error('Directory privata non valida.');
  }
}

async function readReport(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600) {
      throw new Error('File privato non valido.');
    }
    return JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}

async function writeReport(path, report) {
  const temp = `${path}.${randomUUID()}.tmp`;
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(report, null, 2) + '\n');
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temp, path);
  } finally {
    await unlink(temp);
  }
}

export async function publishMonthlySummary(report, gh, directory, run = promisify(execFile)) {
  const comment = formatMonthlyComment(report);
  if (!comment) return;
  const identity = await run(gh, ['api', 'user', '--jq', '.login'], { timeout: 60_000 });
  if (identity.stdout.trim() !== 'valerielinc-ops') throw new Error('Identità di consegna non valida.');
  const marker = comment.split('\n')[0];
  const selector = `.[] | select(.user.login == "valerielinc-ops" and (.body | startswith(${JSON.stringify(marker + '\n')}))) | .id`;
  const { stdout } = await run(gh, [
    'api', '--paginate', `repos/${repo}/issues/${issue}/comments?per_page=100`, '--jq', selector,
  ], { timeout: 60_000 });
  if (!stdout.trim()) {
    const bodyFile = join(directory, `comment-${randomUUID()}.md`);
    await writeFile(bodyFile, comment, { flag: 'wx', mode: 0o600 });
    try {
      await run(gh, ['issue', 'comment', issue, '--repo', repo, '--body-file', bodyFile], { timeout: 60_000 });
    } finally {
      await unlink(bodyFile);
    }
  }
}

export async function runMonthly({ directory, createdAt, scheduled = false, collect, publish }) {
  const timestamp = new Date(createdAt).toISOString();
  const month = timestamp.slice(0, 7);
  await privateDirectory(directory);
  const monthly = join(directory, `${month}.json`);
  let report;
  if (scheduled) {
    try { report = await readReport(monthly); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!report) {
    report = await collect(timestamp);
    if (report.month !== month) throw new Error('Mese della raccolta non valido.');
    if (!scheduled || report.status !== 'ok') {
      await writeReport(join(directory, `${month}-${scheduled ? 'diagnosi' : 'dry'}-${randomUUID()}.json`), report);
    } else {
      try { await writeReport(monthly, report); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        report = await readReport(monthly);
      }
    }
  }
  if (report.month !== month) throw new Error('Mese della coda non valido.');
  if (scheduled && report.status === 'ok') await publish(report);
  return report.status === 'ok' ? (scheduled ? 'scheduled' : 'dry') : 'incomplete';
}

async function main() {
  process.umask(0o077);
  const { values } = parseArgs({ options: {
    directory: { type: 'string' }, 'created-at': { type: 'string' }, scheduled: { type: 'boolean' }, gh: { type: 'string' },
  } });
  if (!values.directory || !values['created-at'] || (values.scheduled && !values.gh?.endsWith('/bin/gh-frontaliere'))) {
    throw new Error('Opzioni del runner non valide.');
  }
  const status = await runMonthly({
    directory: values.directory, createdAt: values['created-at'], scheduled: values.scheduled,
    collect: async createdAt => {
      const token = await getServiceAccountToken([GSC_READONLY_SCOPE], { logInfo() {}, logError() {} });
      return collectMonthlyQueryGaps({ token, createdAt });
    },
    publish: report => publishMonthlySummary(report, values.gh, values.directory),
  });
  if (status === 'incomplete') process.exitCode = 2;
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(() => {
    console.error('Audit mensile interrotto. Verificare configurazione e stato del runner locale.');
    process.exitCode = 1;
  });
}
