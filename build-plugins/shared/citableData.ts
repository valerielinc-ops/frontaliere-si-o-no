/**
 * The three series of the data page (/report/frontalieri-2026/) and their CSV
 * files. Every number comes from a file the site already collects; a measure
 * that does not exist stays `null` and is written as an empty cell, never 0.
 *
 *  - ads: the weekly Ticino readings of `ticinoMarketHistory`;
 *  - border waits: the certified readings of the last 30 days
 *    (`data/border-wait-history`), Swiss clock;
 *  - salaries: the official Ustat median by economic division
 *    (`data/ustat-rss-ticino.json`) next to the site estimate on the ads.
 */
import fs from 'node:fs';
import { dataLicenceUrl } from '../../services/legal/types';
import np from 'node:path';

import { borderCrossings } from '../../data/borderCrossings';
import { slugifyCrossingName } from '../../services/borderCrossingSlug';
import { zurichHour } from '../../scripts/lib/border-wait-local-hour.mjs';
import { isAttestedWaitCell } from '../../scripts/lib/border-wait-ranking.mjs';
import { namedSalarySector, SECTOR_NOGA_DIVISIONS } from '../../scripts/lib/salary-estimation.mjs';
import { isTrainingJob } from '../../scripts/lib/training-role.mjs';
import { readJsonFile } from '../../scripts/lib/read-large-json.mjs';
import { selectLiveListingInventory } from '../../scripts/lib/active-job-liveness.mjs';
import { resolveJobCanton } from './cantonSection';
import { jobSalaryMidpoint, type SalaryCarrier } from './realSalaryMedian';
import { buildTicinoMarketHistory, readWeeklySnapshots, type TicinoMarketHistory } from './ticinoMarketHistory';

// ── Job ads ────────────────────────────────────────────────────

export interface AdReadingRow {
  readonly date: string;
  readonly active: number;
  readonly employers: number;
  /** Against the previous reading; null when the two cannot be compared. */
  readonly newAds: number | null;
  readonly closedAds: number | null;
  readonly sourcesChanged: boolean;
}

const histories = new Map<string, TicinoMarketHistory>();

/** The weekly snapshots are ~13 MB each: one pass per build, shared by the reports. */
export function loadTicinoHistory(rootDir: string): TicinoMarketHistory {
  let history = histories.get(rootDir);
  if (!history) {
    history = buildTicinoMarketHistory(readWeeklySnapshots(rootDir));
    histories.set(rootDir, history);
  }
  return history;
}

export function adReadingRows(history: TicinoMarketHistory): AdReadingRow[] {
  return history.map((reading, index) => {
    const previous = history[index - 1];
    const comparable = previous !== undefined && !reading.breakBefore;
    const missingFrom = (from: ReadonlyMap<string, unknown>, other: ReadonlyMap<string, unknown>): number =>
      [...from.keys()].filter((id) => !other.has(id)).length;
    return {
      date: reading.takenOn,
      active: reading.postings.size,
      employers: reading.employers,
      newAds: comparable ? missingFrom(reading.postings, previous.postings) : null,
      closedAds: comparable ? missingFrom(previous.postings, reading.postings) : null,
      sourcesChanged: reading.breakBefore,
    };
  });
}

/**
 * New ads of the last week: the latest reading against the one of seven days
 * before. null when there is no such pair, or it is too old to be «last week».
 */
export function newAdsLastWeek(rows: readonly AdReadingRow[], todayIso: string): { count: number; date: string } | null {
  const [previous, latest] = rows.slice(-2);
  if (!latest || latest.newAds === null) return null;
  const days = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;
  const gap = days(previous.date, latest.date);
  return gap >= 5 && gap <= 9 && days(latest.date, todayIso) <= 9 ? { count: latest.newAds, date: latest.date } : null;
}

// ── Border waits ───────────────────────────────────────────────

export const BORDER_WINDOW_DAYS = 30;
/** Same minimum the crossing pages ask before they publish a typical wait. */
export const BORDER_MIN_READINGS = 8;

export type BorderWindow = 'morning' | 'evening';
const BORDER_HOURS: Record<BorderWindow, ReadonlySet<number>> = {
  morning: new Set([6, 7, 8]),
  evening: new Set([16, 17, 18]),
};

export interface BorderWaitRow {
  readonly slug: string;
  readonly name: string;
  readonly window: BorderWindow;
  readonly meanMinutes: number;
  readonly readings: number;
  readonly from: string;
  readonly to: string;
}

/** Ticino–Italy crossings, one row per crossing and time window with a reading. */
export function borderWaitRows(rootDir: string, todayIso: string): BorderWaitRow[] {
  const dir = np.join(rootDir, 'data', 'border-wait-history');
  if (!fs.existsSync(dir)) return [];
  const names = new Map(
    borderCrossings
      .filter((crossing) => crossing.canton === 'TI' && crossing.country === 'IT')
      .map((crossing) => [slugifyCrossingName(crossing.name), crossing.name]),
  );
  const oldest = new Date(Date.parse(`${todayIso}T00:00:00Z`) - (BORDER_WINDOW_DAYS - 1) * 86_400_000)
    .toISOString().slice(0, 10);
  const sums = new Map<string, { sum: number; readings: number; from: string; to: string }>();
  for (const file of fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()) {
    const day = file.slice(0, 10);
    if (day < oldest || day > todayIso) continue;
    const perCrossing = (JSON.parse(fs.readFileSync(np.join(dir, file), 'utf-8')) as {
      perCrossing?: Record<string, unknown>;
    }).perCrossing ?? {};
    for (const [slug, hours] of Object.entries(perCrossing)) {
      if (!names.has(slug) || !Array.isArray(hours) || hours.length !== 24) continue;
      hours.forEach((cell: { avg: number; samples: number }, utcHour: number) => {
        if (!isAttestedWaitCell(cell)) return;
        const { hour } = zurichHour(day, utcHour);
        for (const window of ['morning', 'evening'] as const) {
          if (!BORDER_HOURS[window].has(hour)) continue;
          const key = `${slug}|${window}`;
          const acc = sums.get(key) ?? { sum: 0, readings: 0, from: day, to: day };
          // A cell is the mean of its readings: it weighs as many as they are.
          sums.set(key, { sum: acc.sum + cell.avg * cell.samples, readings: acc.readings + cell.samples, from: acc.from, to: day });
        }
      });
    }
  }
  return [...sums.entries()]
    .map(([key, acc]) => {
      const [slug, window] = key.split('|') as [string, BorderWindow];
      return {
        slug,
        name: names.get(slug) as string,
        window,
        meanMinutes: Math.round((acc.sum / acc.readings) * 10) / 10,
        readings: acc.readings,
        from: acc.from,
        to: acc.to,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'it') || (a.window === 'morning' ? -1 : 1));
}

// ── Salaries ───────────────────────────────────────────────────

/**
 * Economic divisions (NOGA 2008) behind each sector of the salary estimator.
 * A sector with several divisions lists the official median of each: medians
 * cannot be merged.
 */
/** Fewer ads than this describe single offers, not a sector. */
export const ESTIMATE_MIN_ADS = 10;

export interface OfficialDivision {
  readonly label: string;
  readonly medianMonthlyChf: number | null;
  /** `fso-public-and-private`: withheld by Ustat, taken from the federal office for Ticino. */
  readonly reliability: 'ok' | 'limited' | 'not-published' | 'fso-public-and-private';
}

export interface OfficialWages {
  readonly year: number;
  readonly source: string;
  readonly sourceUrl: string;
  /** `employees`: people the survey figure stands for. */
  readonly total: OfficialDivision & { readonly employees?: number };
  readonly divisions: Readonly<Record<string, OfficialDivision>>;
  readonly federal?: {
    readonly source: string;
    readonly sourceUrl: string;
    readonly divisions: Readonly<Record<string, { readonly medianMonthlyChf: number }>>;
  };
}

export function loadOfficialWages(rootDir: string): OfficialWages | null {
  const file = np.join(rootDir, 'data', 'ustat-rss-ticino.json');
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf-8')) as OfficialWages) : null;
}

type AdJob = SalaryCarrier & { canton?: string; category?: string; salaryPeriod?: string };

/** Live Ticino ads of the assembled dataset; [] when it is not there. */
export function loadTicinoAds(rootDir: string): AdJob[] {
  const file = np.join(rootDir, 'data', 'jobs.json');
  if (!fs.existsSync(file)) return [];
  const raw = readJsonFile(file) as AdJob[];
  return (selectLiveListingInventory(raw) as AdJob[]).filter((job) => resolveJobCanton(job) === 'TI');
}

/**
 * The published medians of a sector's divisions; when none is published, its
 * divisions as «not published», so that the page says so instead of going quiet.
 */
function officialOfSector(sector: string, wages: OfficialWages): SectorSalaryRow['official'] {
  const all = SECTOR_NOGA_DIVISIONS[sector].divisions
    .filter((division) => wages.divisions[division])
    .map((division) => {
      const { label, medianMonthlyChf, reliability } = wages.divisions[division];
      const federal = wages.federal?.divisions[division];
      return medianMonthlyChf === null && federal
        ? { division, label, medianMonthlyChf: federal.medianMonthlyChf, reliability: 'fso-public-and-private' as const }
        : { division, label, medianMonthlyChf, reliability };
    });
  const published = all.filter((d) => d.medianMonthlyChf !== null);
  return published.length ? published : all;
}

export interface SectorSalaryRow {
  readonly sector: string;
  /** Official median of each division of the sector, gross monthly. */
  readonly official: ReadonlyArray<OfficialDivision & { readonly division: string }>;
  /** Site estimate: median of the midpoints of the estimated annual ranges. */
  readonly estimateAnnualChf: number;
  readonly estimateAds: number;
}

export function sectorSalaryRows(jobs: readonly AdJob[], wages: OfficialWages | null): SectorSalaryRow[] {
  if (!wages) return [];
  const bySector = new Map<string, number[]>();
  for (const job of jobs) {
    if (job.salarySource !== 'estimated' || isTrainingJob(job)) continue;
    const sector = namedSalarySector(job.category);
    const mid = jobSalaryMidpoint(job);
    if (!sector || mid === null || mid < 20_000 || mid > 300_000) continue;
    bySector.set(sector, [...(bySector.get(sector) ?? []), mid]);
  }
  return [...bySector.entries()]
    .filter(([sector, mids]) => mids.length >= ESTIMATE_MIN_ADS && SECTOR_NOGA_DIVISIONS[sector])
    .map(([sector, mids]) => {
      const sorted = mids.sort((a, b) => a - b);
      const half = Math.floor(sorted.length / 2);
      return {
        sector,
        official: officialOfSector(sector, wages),
        estimateAnnualChf: sorted.length % 2 ? sorted[half] : Math.round((sorted[half - 1] + sorted[half]) / 2),
        estimateAds: sorted.length,
      };
    })
    .sort((a, b) => b.estimateAds - a.estimateAds || a.sector.localeCompare(b.sector));
}

// ── CSV ────────────────────────────────────────────────────────

export const DATA_CSV = {
  ads: 'ticino-job-ads-weekly.csv',
  border: 'ticino-border-waits-30d.csv',
  salaries: 'jobs-salary-aggregate.csv',
} as const;

/** One file beside each CSV: source, method, licence and columns. */
export const DATA_CSV_METADATA = {
  ads: 'ticino-job-ads-weekly-metadata.json',
  border: 'ticino-border-waits-30d-metadata.json',
  salaries: 'jobs-salary-aggregate-metadata.json',
} as const;

type Column = readonly [name: string, datatype: 'date' | 'integer' | 'number' | 'string', description: string];

const ADS_COLUMNS: readonly Column[] = [
  ['reading_date', 'date', 'Day of the weekly reading'],
  ['ads_online', 'integer', 'Ads located in Ticino that were online'],
  ['employers', 'integer', 'Employers behind those ads'],
  ['new_ads', 'integer', 'Ads not in the previous reading; empty = not comparable'],
  ['closed_ads', 'integer', 'Ads of the previous reading that are gone; empty = not comparable'],
  ['sources_changed', 'string', 'yes = the sources changed since the previous reading'],
];

const BORDER_COLUMNS: readonly Column[] = [
  ['crossing', 'string', 'Name of the crossing'],
  ['window', 'string', 'morning = 06-09, evening = 16-19, Swiss time'],
  ['mean_minutes', 'number', 'Mean waiting minutes, approach and checkpoint queue together'],
  ['readings', 'integer', 'Certified readings behind the mean'],
  ['first_day', 'date', 'First day with a reading'],
  ['last_day', 'date', 'Last day with a reading'],
  ['provisional', 'string', `yes = fewer than ${BORDER_MIN_READINGS} readings`],
];

const SALARY_COLUMNS: readonly Column[] = [
  ['sector', 'string', 'Sector as the site groups the ads'],
  ['noga_division', 'string', 'NOGA 2008 division'],
  ['official_label_it', 'string', 'Name of the division in the official source (Italian)'],
  ['official_median_monthly_chf', 'integer', 'Official median: gross monthly wage, full-time standardised, private sector (public and private sector where official_reliability is fso-public-and-private)'],
  ['official_reliability', 'string', 'ok, limited, not-published, or fso-public-and-private (federal figure for Ticino, public and private sector)'],
  ['official_year', 'integer', 'Survey year of the official median'],
  ['site_estimate_median_annual_chf', 'integer', 'Site estimate, gross annual: median of the midpoints of the ranges estimated for the ads of the sector'],
  ['site_estimate_ads', 'integer', 'Ads behind the site estimate'],
];

export interface CsvMeta {
  readonly generatedAt: string;
  readonly pageUrl: string;
}

const cell = (value: string | number | null): string => {
  if (value === null) return '';
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/**
 * The header is the first line: pandas, R and Excel read the file as it is.
 * A file with a header and no rows is what this page used to publish.
 */
function toCsv(file: string, columns: readonly Column[], rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
  if (rows.length === 0) {
    throw new Error(`[citable-data] ${file} has no rows: refusing to publish an empty download`);
  }
  return `${[
    columns.map(([name]) => name).join(','),
    ...rows.map((row) => row.map(cell).join(',')),
  ].join('\n')}\n`;
}

export function adsCsv(rows: readonly AdReadingRow[]): string {
  return toCsv(DATA_CSV.ads, ADS_COLUMNS,
    rows.map((r) => [r.date, r.active, r.employers, r.newAds, r.closedAds, r.sourcesChanged ? 'yes' : 'no']));
}

export function borderCsv(rows: readonly BorderWaitRow[]): string {
  return toCsv(DATA_CSV.border, BORDER_COLUMNS,
    rows.map((r) => [r.name, r.window, r.meanMinutes, r.readings, r.from, r.to, r.readings < BORDER_MIN_READINGS ? 'yes' : 'no']));
}

export function salariesCsv(rows: readonly SectorSalaryRow[], wages: OfficialWages | null): string {
  return toCsv(DATA_CSV.salaries, SALARY_COLUMNS,
    rows.flatMap((r) => r.official.map((d) => [r.sector, d.division, d.label, d.medianMonthlyChf, d.reliability, wages?.year ?? null, r.estimateAnnualChf, r.estimateAds])));
}

/** CSV on the Web (https://www.w3.org/TR/tabular-metadata/) description of one file. */
export function csvMetadata(series: keyof typeof DATA_CSV, meta: CsvMeta, wages: OfficialWages | null): string {
  const described = {
    ads: {
      title: 'Job ads located in Ticino, weekly readings',
      columns: ADS_COLUMNS,
      notes: ['One reading a week of the ads located in Ticino that the site lists.'],
    },
    border: {
      title: 'Waiting time at the Ticino-Italy crossings',
      columns: BORDER_COLUMNS,
      notes: [
        `Certified routing readings of the last ${BORDER_WINDOW_DAYS} days.`,
        'Computed from third-party routing services: not covered by the CC BY 4.0 licence of the site.',
      ],
    },
    salaries: {
      title: 'Wages in Ticino by sector: official median and site estimate',
      columns: SALARY_COLUMNS,
      notes: [
        'The CC BY 4.0 licence covers the site estimate.',
        wages
          ? `official_* columns: ${wages.source}, survey year ${wages.year}, ${wages.sourceUrl}. Quote that source.${wages.federal ? ` Rows marked fso-public-and-private: ${wages.federal.source}, ${wages.federal.sourceUrl}.` : ''}`
          : 'official_* columns: not available.',
      ],
    },
  }[series];
  return `${JSON.stringify({
    '@context': 'http://www.w3.org/ns/csvw',
    url: DATA_CSV[series],
    'dc:title': described.title,
    'dc:creator': 'Frontaliere Ticino',
    'dc:source': meta.pageUrl,
    // Only the ads file holds nothing but the site's own figures.
    'dc:license': series === 'ads'
      ? 'https://creativecommons.org/licenses/by/4.0/'
      : dataLicenceUrl('en'),
    'dc:modified': meta.generatedAt,
    notes: described.notes,
    tableSchema: {
      columns: described.columns.map(([name, datatype, description]) => ({ name, datatype, 'dc:description': description })),
    },
  }, null, 2)}\n`;
}
