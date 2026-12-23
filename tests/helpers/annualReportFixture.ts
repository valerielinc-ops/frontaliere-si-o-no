/** Smallest data tree the three series of /report/frontalieri-2026/ can be built from. */
import fs from 'node:fs';
import path from 'node:path';
import { borderCrossings } from '../../data/borderCrossings';
import { slugifyCrossingName } from '../../services/borderCrossingSlug';

export const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

export const ticinoCrossings = borderCrossings.filter((c) => c.canton === 'TI' && c.country === 'IT');

const write = (root: string, file: string, value: unknown): void => {
  fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), JSON.stringify(value));
};

const ad = (i: number) => ({ slug: `ad-${i}`, employer: `Employer ${i % 5}`, city: 'Lugano', role: `Role ${i}` });

/** Two weekly readings: 40 ads, then 40 with two closed and three new. */
export function writeSnapshots(root: string): void {
  const weeks: Array<[string, number[]]> = [
    [daysAgo(8), Array.from({ length: 40 }, (_, i) => i)],
    [daysAgo(1), Array.from({ length: 41 }, (_, i) => i + 2)],
  ];
  weeks.forEach(([day, ids], i) => write(root, `data/jobs-snapshots-history/2026-0${i + 1}.json`, {
    week: `2026-0${i + 1}`, generatedAt: `${day}T06:00:00.000Z`, jobs: ids.map(ad),
  }));
}

/** One day of certified readings on the first Ticino crossing: 9 in the morning, 2 in the evening. */
export function writeBorderHistory(root: string, morningReadings = 9): void {
  const cells = Array.from({ length: 24 }, () => ({ avg: 0, samples: 0 }) as Record<string, unknown>);
  // 05:00 UTC is 06:00 or 07:00 in Switzerland, 15:00 UTC is 16:00 or 17:00.
  cells[5] = { avg: 12, samples: morningReadings, waitQuality: 'live' };
  cells[15] = { avg: 20, samples: 2, waitQuality: 'live' };
  // Not certified: it must not count.
  cells[6] = { avg: 90, samples: 50 };
  write(root, `data/border-wait-history/${daysAgo(1)}.json`, {
    perCrossing: { [slugifyCrossingName(ticinoCrossings[0].name)]: cells },
  });
}

export function writeOfficialWages(root: string): void {
  write(root, 'data/ustat-rss-ticino.json', {
    year: 2024,
    source: 'Rilevazione della struttura dei salari (RSS), UST; Elaborazione Ustat',
    sourceUrl: 'https://www3.ti.ch/DFE/DR/USTAT/',
    total: { label: 'Totale', medianMonthlyChf: 5393, reliability: 'ok', employees: 153987 },
    divisions: {
      62: { label: 'Informatica', medianMonthlyChf: 7083, reliability: 'ok' },
      63: { label: 'Servizi di informazione', medianMonthlyChf: null, reliability: 'not-published' },
    },
  });
}

export const estimatedItAds = Array.from({ length: 12 }, (_, i) => ({
  id: `it-${i}`, slug: `it-${i}`, canton: 'TI', location: 'Lugano', category: 'IT', title: 'Developer',
  salaryMin: 70_000 + i * 1000, salaryMax: 90_000 + i * 1000, currency: 'CHF',
  salarySource: 'estimated', salaryPeriod: 'YEAR',
}));

export function writeReportData(root: string, jobs: unknown = estimatedItAds): void {
  writeSnapshots(root);
  writeBorderHistory(root);
  writeOfficialWages(root);
  write(root, 'data/jobs.json', jobs);
}
