import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * L'orario della prossima ondata ha UNA sola fonte: `infra/crawler-runner/vm/schedule.json`, la stessa che
 * `provision.sh` passa a Cloud Scheduler (`crawler-vm-start`). Nessuna variabile d'ambiente puo' farlo divergere.
 */
export const SCHEDULE_RELATIVE = 'infra/crawler-runner/vm/schedule.json';
export const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Legge `schedule.json` e ne ricava ore e minuto UTC dell'avvio. Ammette solo la forma `M H[,H...] * * *` (ogni giorno) in UTC.
 * @returns {{ timeZone: string, start: string, retry: string, startHoursUtc: number[], startMinuteUtc: number }}
 */
export function loadWaveSchedule({ root = SITE_ROOT, file = path.join(root, SCHEDULE_RELATIVE) } = {}) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data?.timeZone !== 'UTC') throw new Error(`${file}: timeZone "${data?.timeZone}" non supportato (solo UTC)`);
  const match = /^(\d{1,2}) (\d{1,2}(?:,\d{1,2})*) \* \* \*$/u.exec(String(data.start ?? ''));
  const minute = match ? Number(match[1]) : NaN;
  const hours = match ? match[2].split(',').map(Number).sort((a, b) => a - b) : [];
  if (!match || !(minute >= 0 && minute < 60) || hours.some((hour) => hour >= 24) || new Set(hours).size !== hours.length) {
    throw new Error(`${file}: start "${data?.start}" non e' nella forma "M H[,H...] * * *"`);
  }
  return { ...data, startHoursUtc: hours, startMinuteUtc: minute };
}

export function baseWaveIntervalHours(schedule = loadWaveSchedule()) {
  return 24 / schedule.startHoursUtc.length;
}
