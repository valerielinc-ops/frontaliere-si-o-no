import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Cloud Scheduler counts an `every N ...` interval from the job's last update and
// every Cloud Functions deploy re-upserts the job. With deploys more frequent than N
// (60 runs in 7 days, median gap 47 min) the six daily purge/reminder/sweep jobs did
// not fire for 114 h (2026-12-14 -> 2026-12-19). A fixed-time cron does not move.
const source = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');

interface ScheduledExport {
  name: string;
  schedule: string | null;
  timeZone: string | null;
}

function scheduledExports(): ScheduledExport[] {
  const out: ScheduledExport[] = [];
  const starts = [...source.matchAll(/export const (\w+) = onSchedule\(/g)];
  for (const match of starts) {
    const from = (match.index ?? 0) + match[0].length;
    // The options object ends where the handler begins.
    const options = source.slice(from, source.indexOf('async', from));
    out.push({
      name: match[1],
      schedule: options.match(/schedule: '([^']+)'/)?.[1] ?? null,
      timeZone: options.match(/timeZone: '([^']+)'/)?.[1] ?? null,
    });
  }
  return out;
}

const DAILY_AT_NIGHT: Record<string, string> = {
  sweepApplicationConciergeServices: '45 0 * * *',
  purgePublisherApplications: '50 0 * * *',
  purgeApplicationIntents: '55 0 * * *',
  purgeAssistedApplicationFiles: '0 1 * * *',
  sendPublisherRenewalReminders: '5 1 * * *',
  reapPublisherPendingPayments: '10 1 * * *',
  sweepApplicationConciergeEligibility: '52 23 * * *',
};

const HOURLY: Record<string, string> = {
  sweepApplicationConciergePaymentReminders: '58 * * * *',
  purgeExpiredApplicationConciergeMetaAttribution: '41 * * * *',
  sweepAssistedApplicationNotifications: '54 * * * *',
  sweepAssistedApplicationPaymentRecovery: '51 * * * *',
  sweepConsultingPaidNotices: '46 * * * *',
};

describe('functions/index.js scheduled exports use fixed-time cron', () => {
  const exportsFound = scheduledExports();
  const byName = new Map(exportsFound.map((entry) => [entry.name, entry]));

  it('finds the scheduled exports', () => {
    expect(exportsFound.length).toBeGreaterThanOrEqual(20);
  });

  it.each(Object.entries(DAILY_AT_NIGHT))('%s runs once a day at a fixed time, Europe/Zurich', (name, cron) => {
    expect(byName.get(name)).toEqual({ name, schedule: cron, timeZone: 'Europe/Zurich' });
  });

  it.each(Object.entries(HOURLY))('%s runs once an hour at a fixed minute, Europe/Zurich', (name, cron) => {
    expect(byName.get(name)).toEqual({ name, schedule: cron, timeZone: 'Europe/Zurich' });
  });

  it('keeps every `every N hours` and `every 60+ minutes` interval out of the scheduled exports', () => {
    const offenders = exportsFound.filter(({ schedule }) => {
      const hours = schedule?.match(/^every (\d+) hours?$/i);
      if (hours) return true;
      const minutes = schedule?.match(/^every (\d+) minutes?$/i);
      return Boolean(minutes && Number(minutes[1]) >= 60);
    });
    expect(offenders).toEqual([]);
  });

  it('gives every fixed-time cron an explicit time zone', () => {
    const missing = exportsFound.filter(
      ({ schedule, timeZone }) => schedule && /^[\d*,/-]+ [\d*,/-]+ /.test(schedule) && !timeZone,
    );
    expect(missing).toEqual([]);
  });

  it('gives the daily jobs distinct minutes', () => {
    const crons = Object.keys(DAILY_AT_NIGHT).map((name) => byName.get(name)?.schedule);
    expect(new Set(crons).size).toBe(crons.length);
  });
});
