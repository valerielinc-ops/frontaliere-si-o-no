#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createGithubIssue } from '../lib/github-issue-creator.mjs';

const MIN_NEW_JOBS = 300;
const HOLIDAYS = new Set(['01-01', '01-06', '12-25', '12-26']);
const JOB_ROOM_KEY = 'seco-jobroom';
const JOB_ROOM_PATH = 'data/jobs/by-crawler/seco-jobroom.json';

export function previousBusinessDay(now = new Date()) {
  const day = new Date(now);
  // Inspect yesterday only. On Mondays, do not reuse Friday's snapshot.
  day.setUTCDate(day.getUTCDate() - 1);
  const date = day.toISOString().slice(0, 10);
  return day.getUTCDay() % 6 === 0 || HOLIDAYS.has(date.slice(5)) ? null : date;
}

export function countNewJobs(history, date) {
  if (!Array.isArray(history?.entries)) return null;
  const entries = history.entries.filter((entry) => entry?.date === date);
  if (entries.length !== 1) return null;
  const { added } = entries[0];
  return Number.isInteger(added) && added >= 0 ? added : null;
}

export function countJobRoom(snapshot) {
  if (snapshot?.crawlerKey !== JOB_ROOM_KEY || !Array.isArray(snapshot.jobs)) return null;
  if (snapshot.jobs.some((job) => typeof job?.companyKey !== 'string' || !job.companyKey)) return null;
  return snapshot.jobs.filter(({ companyKey }) => companyKey === JOB_ROOM_KEY).length;
}

function readTrackedJson(path) {
  try {
    // The watchdog checkout excludes data/jobs/ from the worktree.
    return JSON.parse(execFileSync('git', ['show', `HEAD:${path}`], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
  } catch {
    return null;
  }
}

export async function checkJobSupply({
  now = new Date(),
  dryRun = false,
  read = readTrackedJson,
  report = createGithubIssue,
  log = console.log,
} = {}) {
  const date = previousBusinessDay(now);
  if (!date) {
    log('[job-supply] Giorno precedente festivo o nel fine settimana: controllo saltato.');
    return 0;
  }

  const historyPath = `data/jobs-stats-history/${date}.json`;
  const checks = [
    {
      path: historyPath,
      count: countNewJobs(read(historyPath), date),
      minimum: MIN_NEW_JOBS,
      title: 'Annunci nuovi sotto la soglia feriale',
      description: `Il campo aggiunti dello storico giornaliero di ${date} è sotto la soglia di ${MIN_NEW_JOBS}. Controllare i log di raccolta e la persistenza dello storico.`,
    },
    {
      path: JOB_ROOM_PATH,
      count: countJobRoom(read(JOB_ROOM_PATH)),
      minimum: 1,
      title: 'Job-Room senza annunci nel catalogo',
      description: 'La fonte Job-Room non contiene annunci con la chiave datore attesa. Controllare la raccolta e il dataset attivo.',
    },
  ];

  let exitCode = 0;
  for (const { path, count, minimum, title, description } of checks) {
    if (count === null) {
      log(`::warning::[job-supply] ${path}: dato assente o non valido.`);
      continue;
    }
    if (count >= minimum) {
      log(`[job-supply] ${path}: OK (${count}).`);
      continue;
    }
    if (dryRun) {
      log(`[job-supply] (dry-run) Segnalerei «${title}» (${count}).`);
      continue;
    }
    const result = await report({
      title,
      description: `${description}\n\nFonte: \`${path}\`.`,
      priority: 1,
      labels: ['bug', 'crawler-fleet'],
      workflow: 'Crawler fleet stall watchdog',
    });
    if (result === null || result?.persisted === false) {
      log(`::error::[job-supply] Segnalazione non consegnata: ${title}`);
      exitCode = 1;
    }
  }
  return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dryRun = process.argv.includes('--dry-run');
  const dateArg = process.argv.find((arg) => arg.startsWith('--as-of='));
  if (dateArg && !dryRun) throw new Error('--as-of richiede --dry-run');
  const now = dateArg ? new Date(dateArg.slice('--as-of='.length)) : new Date();
  process.exitCode = await checkJobSupply({ dryRun, now });
}
