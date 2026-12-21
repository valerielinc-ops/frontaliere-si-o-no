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
  const existing = stdout.trim();
  if (existing) {
    const ids = existing.split(/\s+/);
    if (!ids.every(id => /^[1-9][0-9]*$/.test(id))) throw new Error('Riscontro consegna non valido.');
    return ids[0];
  }
  const bodyFile = join(directory, `comment-${randomUUID()}.md`);
  await writeFile(bodyFile, comment, { flag: 'wx', mode: 0o600 });
  try {
    const response = await run(gh, ['issue', 'comment', issue, '--repo', repo, '--body-file', bodyFile], { timeout: 60_000 });
    const prefix = `https://github.com/${repo}/issues/${issue}#issuecomment-`;
    const url = response.stdout.trim();
    const id = url.slice(prefix.length);
    if (!url.startsWith(prefix) || !/^[1-9][0-9]*$/.test(id)) throw new Error('Riscontro consegna non valido.');
    return id;
  } finally {
    await unlink(bodyFile);
  }
}

async function readOptional(path) {
  try { return await readReport(path); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

export function nominalMonthlyDate(day) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])-2[5-8]$/.test(day)) throw new Error('Giorno automatico non valido.');
  return `${day.slice(0, 7)}-25T07:41:00.000Z`;
}

export async function runMonthly({ directory, createdAt, scheduled = false, collect, publish }) {
  const instant = new Date(createdAt ?? (scheduled ? Date.now() : NaN)).toISOString();
  const timestamp = scheduled ? nominalMonthlyDate(instant.slice(0, 7) + '-25') : instant;
  const month = timestamp.slice(0, 7);
  await privateDirectory(directory);
  const monthly = join(directory, `${month}.json`);
  const receiptPath = join(directory, `${month}-ricevuta.json`);
  let report = scheduled ? await readOptional(monthly) : null;
  if (!report) {
    const windowPath = join(directory, `${month}-finestra.json`);
    const anchor = scheduled ? await readOptional(windowPath) : null;
    if (anchor && anchor.timestamp !== timestamp) throw new Error('Data della finestra non valida.');
    report = await collect(timestamp, {
      frozenWindow: anchor?.window,
      saveWindow: scheduled ? window => writeReport(windowPath, { timestamp, window }) : undefined,
    });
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
  if (report.status !== 'ok') return 'incomplete';
  if (!scheduled) return 'dry';
  if (typeof report.runCreatedAt !== 'string' || !report.runCreatedAt.startsWith(month + '-')) {
    throw new Error('Data della coda non valida.');
  }
  const receipt = await readOptional(receiptPath);
  if (receipt) {
    if (receipt.month !== month || receipt.timestamp !== report.runCreatedAt ||
        typeof receipt.commentId !== 'string' || !/^[1-9][0-9]*$/.test(receipt.commentId)) {
      throw new Error('Ricevuta mensile non valida.');
    }
    return 'scheduled';
  }
  let commentId;
  try { commentId = await publish(report); } catch { return 'receipt_pending'; }
  if (typeof commentId !== 'string' || !/^[1-9][0-9]*$/.test(commentId)) return 'receipt_pending';
  await writeReport(receiptPath, { month, timestamp: report.runCreatedAt, commentId });
  return 'scheduled';
}

async function main() {
  process.umask(0o077);
  const { values } = parseArgs({ options: {
    directory: { type: 'string' }, 'created-at': { type: 'string' }, scheduled: { type: 'boolean' }, automatic: { type: 'boolean' }, gh: { type: 'string' },
  } });
  if (!values.directory || ((!values.scheduled || values.automatic) && !values['created-at']) ||
      (values.automatic && !values.scheduled) || (values.scheduled && !values.gh?.endsWith('/bin/gh-frontaliere'))) {
    throw new Error('Opzioni del runner non valide.');
  }
  const status = await runMonthly({
    directory: values.directory, createdAt: values.automatic ? nominalMonthlyDate(values['created-at']) : values['created-at'],
    scheduled: values.scheduled,
    collect: async (createdAt, windowOptions) => {
      const token = await getServiceAccountToken([GSC_READONLY_SCOPE], { logInfo() {}, logError() {} });
      return collectMonthlyQueryGaps({ token, createdAt, ...windowOptions });
    },
    publish: report => publishMonthlySummary(report, values.gh, values.directory),
  });
  if (status === 'incomplete') process.exitCode = 2;
  if (status === 'receipt_pending') process.exitCode = 3;
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(() => {
    console.error('Audit mensile interrotto. Verificare configurazione e stato del runner locale.');
    process.exitCode = 1;
  });
}
