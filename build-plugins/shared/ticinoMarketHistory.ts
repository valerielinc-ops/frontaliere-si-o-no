/**
 * The only series the Ticino job-market reports may quote.
 *
 * The daily job-board history (`data/jobs-stats-history`) counts the whole of
 * Switzerland and drops the per-employer detail after 30 days: read as "Ticino"
 * it published 32,248 new ads in November 2026 and "0 employers" for every week
 * older than a month. The weekly snapshots (`data/jobs-snapshots-history`) keep
 * place, employer and title of every ad, so a period is measured by comparing
 * the ads present in the reading at its start with those at its end.
 *
 * A period with no usable pair of readings has NO flow numbers. The type makes
 * the renderer say so in words: a missing measure is never printed as a zero.
 */
import fs from 'node:fs';
import np from 'node:path';

import { resolveKnownJobCanton } from './cantonSection';

const DAY_MS = 86_400_000;

/** One row of `data/jobs-snapshots-history/{YYYY-WW}.json`. */
export interface SnapshotRow {
  readonly slug?: string;
  readonly employer?: string;
  readonly employerKey?: string;
  readonly city?: string;
  /** Written since January 2027; older rows are placed by their town. */
  readonly canton?: string;
  readonly role?: string;
}

export interface WeeklySnapshot {
  readonly week: string;
  readonly generatedAt: string;
  readonly jobs: ReadonlyArray<SnapshotRow>;
}

export interface Posting {
  readonly slug: string;
  readonly employer: string;
  readonly city: string;
  readonly role: string;
}

/** Ticino ads present on one day, keyed by an id that survives a slug change. */
export interface TicinoReading {
  /** YYYY-MM-DD */
  readonly takenOn: string;
  readonly postings: ReadonlyMap<string, Posting>;
  readonly employers: number;
  /** The set of sources changed since the previous reading: do not compare across it. */
  readonly breakBefore: boolean;
}

export type TicinoMarketHistory = ReadonlyArray<TicinoReading>;

export interface MarketTally {
  readonly name: string;
  readonly count: number;
}

export interface MarketLevel {
  /** Ads online at the reading that closes the period. */
  readonly active: number;
  readonly employers: number;
  /** Titles, employers and places of the ads the page is about. */
  readonly postings: ReadonlyArray<Posting>;
  /** YYYY-MM-DD of that reading. */
  readonly takenOn: string;
}

export type MarketPeriod =
  | (MarketLevel & {
      readonly status: 'measured';
      readonly from: string;
      readonly readings: number;
      readonly activeStart: number;
      readonly newJobs: number;
      readonly closedJobs: number;
      /** One employer alone moves the balance: the reader must know it. */
      readonly concentratedIn: { readonly employer: string; readonly net: number } | null;
    })
  | (MarketLevel & {
      readonly status: 'level';
      readonly reason: 'single-reading' | 'sources-changed';
    })
  | { readonly status: 'missing' };

/**
 * Until the reading of 31 August 2026 an ad without a place took the default
 * city of its crawler, often Lugano. On 24 August 2026 that put 2,927 ads of
 * fachkraft.ch and 539 of Zurich Insurance in Ticino (one was for a trial lawyer
 * in Texas). From 7 September the same employers show their real cantons, so
 * the readings between that day and the end of October are the evidence used to
 * take those ads out of the older ones. The window is closed on purpose: the
 * past must not change when an employer opens a branch in Ticino next year.
 */
const PLACES_FIXED_ON = '2026-09-07';
const PLACES_EVIDENCE_END = '2026-10-31';
const MISPLACED_MIN_LATER_ADS = 3;
const MISPLACED_MAX_LATER_SHARE = 0.05;
const MISPLACED_MIN_EARLIER_SHARE = 0.4;

/**
 * Week to week the Ticino total moves by 10% at most, 21% once (July 2026).
 * +35% on 2 November 2026 is the day the federal Job-Room became a source.
 */
const SOURCES_CHANGED_ABOVE = 0.3;

/** A single employer that moves at least this many ads, and most of the balance. */
const CONCENTRATION_MIN_ADS = 50;

/** The federal Job-Room carries many employers under one key. */
const MULTI_EMPLOYER_KEY = 'seco-jobroom';

const fold = (value: unknown): string => String(value ?? '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const dayNumber = (iso: string): number => Math.round(Date.parse(`${iso}T00:00:00.000Z`) / DAY_MS);

const relativeChange = (from: number, to: number): number =>
  from > 0 ? Math.abs(to - from) / from : Number.POSITIVE_INFINITY;

/**
 * Only a town counts. "Ticino" written as the place is mostly the default of a
 * national employer: on 23 November 2026 it covered 177 ads of the federal
 * railways for the whole country.
 */
function createTicinoTest(): (city: string) => boolean {
  const known = new Map<string, boolean>();
  return (city) => {
    let inTicino = known.get(city);
    if (inTicino === undefined) {
      inTicino = resolveKnownJobCanton({ location: city }) === 'TI';
      known.set(city, inTicino);
    }
    return inTicino;
  };
}

interface RawReading {
  readonly takenOn: string;
  readonly ticino: ReadonlyArray<Posting & { readonly key: string }>;
  /** Ads per employer key in the whole country. */
  readonly totals: ReadonlyMap<string, number>;
  /** Slugs outside Ticino, kept only for the readings used as evidence. */
  readonly elsewhere: ReadonlySet<string>;
}

function toRawReading(
  snapshot: Pick<WeeklySnapshot, 'jobs'> & { readonly generatedAt?: string },
  inTicino: (city: string, canton?: string) => boolean,
): RawReading | null {
  const takenOn = String(snapshot?.generatedAt ?? '').slice(0, 10);
  if (!Array.isArray(snapshot?.jobs)) return null;
  const isEvidence = takenOn >= PLACES_FIXED_ON && takenOn <= PLACES_EVIDENCE_END;
  const seen = new Set<string>();
  const ticino: Array<Posting & { key: string }> = [];
  const totals = new Map<string, number>();
  const elsewhere = new Set<string>();
  for (const row of snapshot.jobs) {
    const slug = String(row?.slug ?? '');
    const employer = String(row?.employer ?? '').trim();
    if (!slug || !employer || seen.has(slug)) continue;
    seen.add(slug);
    const key = String(row.employerKey || fold(employer));
    totals.set(key, (totals.get(key) ?? 0) + 1);
    const city = String(row.city ?? '').trim();
    if (inTicino(city, row.canton)) ticino.push({ slug, employer, city, role: String(row.role ?? '').trim(), key });
    else if (isEvidence) elsewhere.add(slug);
  }
  return { takenOn, ticino, totals, elsewhere };
}

const countByKey = (reading: RawReading): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const posting of reading.ticino) counts.set(posting.key, (counts.get(posting.key) ?? 0) + 1);
  return counts;
};

/** Take out of the older readings the ads that the crawler default had put in Ticino. */
function withoutMisplacedAds(readings: ReadonlyArray<RawReading>): RawReading[] {
  const evidence = readings.filter((r) => r.takenOn >= PLACES_FIXED_ON && r.takenOn <= PLACES_EVIDENCE_END);
  const later = new Map<string, { total: number; ticino: number }>();
  for (const reading of evidence) {
    const ticino = countByKey(reading);
    for (const [key, total] of reading.totals) {
      const known = later.get(key) ?? { total: 0, ticino: 0 };
      later.set(key, { total: known.total + total, ticino: known.ticino + (ticino.get(key) ?? 0) });
    }
  }
  return readings.map((reading) => {
    if (reading.takenOn >= PLACES_FIXED_ON) return reading;
    const here = countByKey(reading);
    const misplaced = new Set<string>();
    for (const [key, count] of here) {
      const after = key === MULTI_EMPLOYER_KEY ? undefined : later.get(key);
      if (after
        && after.total >= MISPLACED_MIN_LATER_ADS
        && after.ticino / after.total < MISPLACED_MAX_LATER_SHARE
        && count / (reading.totals.get(key) ?? count) >= MISPLACED_MIN_EARLIER_SHARE) misplaced.add(key);
    }
    return {
      ...reading,
      ticino: reading.ticino.filter((posting) =>
        !misplaced.has(posting.key) && !evidence.some((later) => later.elsewhere.has(posting.slug))),
    };
  });
}

/**
 * Drop the readings that agree with neither neighbour (a source that failed or
 * exploded that day). The last one has no later reading to confirm it, so a jump
 * there waits a week instead of being published.
 */
function withoutIsolatedReadings(readings: ReadonlyArray<RawReading>): RawReading[] {
  return readings.filter((reading, i) => {
    const size = reading.ticino.length;
    if (size === 0) return false;
    const previous = readings[i - 1];
    const next = readings[i + 1];
    if (!previous && !next) return true;
    return [previous, next].some((other) =>
      other !== undefined && relativeChange(other.ticino.length, size) <= SOURCES_CHANGED_ABOVE);
  });
}

/**
 * Give every ad an id that survives a new slug for the same title, employer and
 * place. The same title in another town is another job: it counts as new there
 * and closed here.
 */
function toReadings(readings: ReadonlyArray<RawReading>): TicinoReading[] {
  const idBySlug = new Map<string, string>();
  const signature = (p: Posting): string => `${fold(p.employer)}|${fold(p.role)}|${fold(p.city)}`;
  let previous: { postings: ReadonlyMap<string, Posting> } | null = null;
  return readings.map((reading) => {
    const slugs = new Set(reading.ticino.map((p) => p.slug));
    const gone = new Map<string, string[]>();
    for (const [id, posting] of previous?.postings ?? []) {
      if (slugs.has(posting.slug)) continue;
      const key = signature(posting);
      gone.set(key, [...(gone.get(key) ?? []), id]);
    }
    const postings = new Map<string, Posting>();
    for (const { slug, employer, city, role } of reading.ticino) {
      const posting: Posting = { slug, employer, city, role };
      let id = idBySlug.get(slug);
      if (id === undefined || postings.has(id)) {
        id = role ? gone.get(signature(posting))?.shift() ?? slug : slug;
        if (postings.has(id)) id = slug;
        idBySlug.set(slug, id);
      }
      postings.set(id, posting);
    }
    const breakBefore: boolean = previous !== null
      && relativeChange(previous.postings.size, postings.size) > SOURCES_CHANGED_ABOVE;
    const result: TicinoReading = {
      takenOn: reading.takenOn,
      postings,
      employers: countEmployers(postings.values()),
      breakBefore,
    };
    previous = result;
    return result;
  });
}

export function countEmployers(postings: Iterable<Posting>): number {
  const names = new Set<string>();
  for (const posting of postings) names.add(fold(posting.employer));
  return names.size;
}

export function buildTicinoMarketHistory(snapshots: Iterable<WeeklySnapshot>): TicinoMarketHistory {
  const isTown = createTicinoTest();
  const inTicino = (city: string): boolean => isTown(city);
  const raw: RawReading[] = [];
  for (const snapshot of snapshots) {
    const reading = toRawReading(snapshot, inTicino);
    if (reading && /^\d{4}-\d{2}-\d{2}$/.test(reading.takenOn)) raw.push(reading);
  }
  raw.sort((a, b) => a.takenOn.localeCompare(b.takenOn));
  return toReadings(withoutIsolatedReadings(withoutMisplacedAds(raw)));
}

/**
 * The same weekly snapshots with only the ads in Ticino: each ad once, and
 * without the ones a crawler default had put there.
 *
 * A row says its canton since January 2027. Older rows have a town only: the
 * hamlets missing from the municipality list are placed like the ads that name
 * them today, so an employer in Bironico does not look new every week.
 */
export function ticinoSnapshots<S extends { readonly generatedAt?: string; readonly jobs: ReadonlyArray<SnapshotRow> }>(
  snapshots: ReadonlyArray<S>,
  jobsToday: ReadonlyArray<{ canton?: string; addressLocality?: string; location?: string }>,
): S[] {
  const hamlets = new Map<string, string | null>();
  for (const job of jobsToday) {
    const town = String(job.addressLocality || job.location || '').trim();
    const canton = job.canton ? resolveKnownJobCanton({ canton: job.canton }) : null;
    if (!town || !canton || /\b(ticino|tessin)\b/i.test(town)) continue;
    const known = hamlets.get(town);
    hamlets.set(town, known === undefined || known === canton ? canton : null);
  }
  const isTown = createTicinoTest();
  const inTicino = (city: string, canton?: string): boolean =>
    canton ? resolveKnownJobCanton({ canton }) === 'TI' : isTown(city) || hamlets.get(city) === 'TI';
  const readings = withoutMisplacedAds(snapshots.map((snapshot) =>
    toRawReading(snapshot, inTicino) ?? { takenOn: '', ticino: [], totals: new Map(), elsewhere: new Set() }));
  return snapshots.map((snapshot, i) => {
    const kept = new Set(readings[i].ticino.map((posting) => posting.slug));
    // `delete` keeps the first row of a repeated slug, as the reading does.
    return { ...snapshot, jobs: snapshot.jobs.filter((row) => kept.delete(String(row?.slug ?? ''))) };
  });
}

/** Weekly snapshots of the repository, one parsed file at a time (13 MB each). */
export function* readWeeklySnapshots(rootDir: string): Generator<WeeklySnapshot> {
  const dir = np.join(rootDir, 'data', 'jobs-snapshots-history');
  if (!fs.existsSync(dir)) return;
  for (const file of fs.readdirSync(dir).filter((name) => /^\d{4}-\d{2}\.json$/.test(name)).sort()) {
    let snapshot: WeeklySnapshot;
    try {
      // large-dataset-read-ok: one weekly snapshot shard (≤14 MB, 40x under the V8 string limit)
      snapshot = JSON.parse(fs.readFileSync(np.join(dir, file), 'utf-8')) as WeeklySnapshot;
    } catch (err) {
      // An unreadable week is a week without a reading, and the pages say so.
      console.warn(`[job-market-snapshot] weekly snapshot ${file} unreadable, treated as missing:`, err);
      continue;
    }
    yield snapshot;
  }
}

/** The ads online today, in the shape of a weekly snapshot. */
export function snapshotOfToday(
  jobs: ReadonlyArray<{
    slug?: unknown; id?: unknown; company?: string; companyKey?: string;
    addressLocality?: string; location?: string; title?: string; expired?: boolean;
  }>,
  todayIso: string,
): WeeklySnapshot {
  return {
    week: 'today',
    generatedAt: `${todayIso}T00:00:00.000Z`,
    jobs: jobs.filter((job) => job && !job.expired).map((job) => ({
      slug: String(job.slug || job.id || ''),
      employer: String(job.company ?? '').trim(),
      employerKey: job.companyKey,
      city: String(job.addressLocality || job.location || '').trim(),
      role: String(job.title ?? '').trim(),
    })),
  };
}

/** Add today's ads when the last weekly snapshot is old enough for them to close a week. */
export function* withToday(
  snapshots: Iterable<WeeklySnapshot>,
  today: WeeklySnapshot,
): Generator<WeeklySnapshot> {
  let last = '';
  for (const snapshot of snapshots) {
    last = String(snapshot.generatedAt ?? '').slice(0, 10) > last ? String(snapshot.generatedAt).slice(0, 10) : last;
    yield snapshot;
  }
  const todayIso = today.generatedAt.slice(0, 10);
  if (today.jobs.length > 0 && (last === '' || dayNumber(todayIso) - dayNumber(last) >= 5)) yield today;
}

// ── Periods ────────────────────────────────────────────────────

const WEEK_TOLERANCE_DAYS = 2;
const MONTH_TOLERANCE_DAYS = 7;

function hasBreakBetween(history: TicinoMarketHistory, open: number, close: number): boolean {
  for (let i = open + 1; i <= close; i++) if (history[i].breakBefore) return true;
  return false;
}

function levelOf(reading: TicinoReading): MarketLevel {
  return {
    active: reading.postings.size,
    employers: reading.employers,
    postings: [...reading.postings.values()],
    takenOn: reading.takenOn,
  };
}

function measure(history: TicinoMarketHistory, open: number, close: number): MarketPeriod {
  const start = history[open].postings;
  const end = history[close].postings;
  // An ad seen in the middle of the month counts even when it is gone by the end.
  const appeared = new Map<string, Posting>();
  for (let i = open + 1; i <= close; i++) {
    for (const [id, posting] of history[i].postings) if (!start.has(id)) appeared.set(id, posting);
  }
  const net = new Map<string, { employer: string; net: number }>();
  const move = (posting: Posting, by: number): void => {
    const key = fold(posting.employer);
    net.set(key, { employer: posting.employer, net: (net.get(key)?.net ?? 0) + by });
  };
  for (const [id, posting] of end) if (!start.has(id)) move(posting, 1);
  let closedJobs = 0;
  for (const [id, posting] of start) if (!end.has(id)) { closedJobs++; move(posting, -1); }
  for (const id of appeared.keys()) if (!end.has(id)) closedJobs++;
  const largest = [...net.values()].sort((a, b) => Math.abs(b.net) - Math.abs(a.net))[0];
  const balance = Math.abs(end.size - start.size);
  return {
    ...levelOf(history[close]),
    status: 'measured',
    from: history[open].takenOn,
    readings: close - open + 1,
    activeStart: start.size,
    newJobs: appeared.size,
    closedJobs,
    postings: [...appeared.values()],
    concentratedIn: largest && Math.abs(largest.net) >= CONCENTRATION_MIN_ADS && Math.abs(largest.net) >= balance / 2
      ? largest
      : null,
  };
}

function comparePeriod(
  history: TicinoMarketHistory,
  startIso: string,
  endExclusiveIso: string,
  toleranceDays: number,
): MarketPeriod {
  const start = dayNumber(startIso);
  const end = dayNumber(endExclusiveIso);
  let best: { open: number; close: number; distance: number } | null = null;
  let onlyAcrossBreak = false;
  for (let open = 0; open < history.length; open++) {
    const fromStart = Math.abs(dayNumber(history[open].takenOn) - start);
    if (fromStart > toleranceDays) continue;
    for (let close = open + 1; close < history.length; close++) {
      const fromEnd = Math.abs(dayNumber(history[close].takenOn) - end);
      if (fromEnd > toleranceDays) continue;
      if (hasBreakBetween(history, open, close)) { onlyAcrossBreak = true; continue; }
      const distance = fromStart + fromEnd;
      if (!best || distance < best.distance) best = { open, close, distance };
    }
  }
  if (best) return measure(history, best.open, best.close);

  const inside = history.filter((r) => dayNumber(r.takenOn) >= start && dayNumber(r.takenOn) < end);
  const last = inside[inside.length - 1];
  if (!last) return { status: 'missing' };
  return { ...levelOf(last), status: 'level', reason: onlyAcrossBreak ? 'sources-changed' : 'single-reading' };
}

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

export function marketWeek(history: TicinoMarketHistory, monday: Date): MarketPeriod {
  const nextMonday = new Date(monday.getTime() + 7 * DAY_MS);
  return comparePeriod(history, isoDay(monday), isoDay(nextMonday), WEEK_TOLERANCE_DAYS);
}

/** `month` is 1-indexed. */
export function marketMonth(history: TicinoMarketHistory, year: number, month: number): MarketPeriod {
  return comparePeriod(
    history,
    isoDay(new Date(Date.UTC(year, month - 1, 1))),
    isoDay(new Date(Date.UTC(year, month, 1))),
    MONTH_TOLERANCE_DAYS,
  );
}

/** Latest reading as a level, for the hub when no week can be measured yet. */
export function latestLevel(history: TicinoMarketHistory): MarketPeriod {
  const last = history[history.length - 1];
  return last ? { ...levelOf(last), status: 'level', reason: 'single-reading' } : { status: 'missing' };
}

/**
 * The gate: a report with zero employers, or whose new and closed ads do not
 * lead from the opening total to the closing one, must not reach a page.
 */
export function assertPublishablePeriod(period: MarketPeriod, label: string): void {
  if (period.status === 'missing') return;
  const fail = (why: string): never => {
    throw new Error(`[job-market-snapshot] ${label}: ${why}`);
  };
  const counts = period.status === 'measured'
    ? [period.active, period.employers, period.activeStart, period.newJobs, period.closedJobs]
    : [period.active, period.employers];
  if (counts.some((n) => !Number.isInteger(n) || n < 0)) fail(`not a count among ${counts.join(', ')}`);
  if (period.active === 0) fail('0 active ads: say that the figure is missing');
  if (period.employers === 0) fail(`0 employers with ${period.active} active ads`);
  if (period.employers > period.active) fail(`${period.employers} employers with ${period.active} active ads`);
  if (period.status !== 'measured') return;
  if (period.activeStart + period.newJobs - period.closedJobs !== period.active) {
    fail(`${period.activeStart} + ${period.newJobs} new - ${period.closedJobs} closed is not ${period.active}`);
  }
  if (period.from >= period.takenOn) fail(`the reading of ${period.from} cannot open a period closed on ${period.takenOn}`);
}

// ── Aggregates ─────────────────────────────────────────────────

/** Most frequent values, written as their most frequent spelling. Singles are not a ranking. */
export function rankPostings(
  postings: ReadonlyArray<Posting>,
  field: 'role' | 'employer',
  limit = 5,
): MarketTally[] {
  const groups = new Map<string, Map<string, number>>();
  for (const posting of postings) {
    const key = fold(posting[field]);
    if (!key) continue;
    const spellings = groups.get(key) ?? new Map<string, number>();
    spellings.set(posting[field], (spellings.get(posting[field]) ?? 0) + 1);
    groups.set(key, spellings);
  }
  return [...groups.values()]
    .map((spellings) => {
      const byUse = [...spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      return { name: byUse[0][0], count: byUse.reduce((total, [, n]) => total + n, 0) };
    })
    .filter((tally) => tally.count > 1)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

export function countByCity<City extends { readonly key: string; readonly name: string }>(
  postings: ReadonlyArray<Posting>,
  cities: ReadonlyArray<City>,
): Array<{ readonly key: string; readonly name: string; readonly count: number; readonly percentage: number }> {
  const counts = new Map<string, number>();
  for (const posting of postings) {
    const city = fold(posting.city);
    counts.set(city, (counts.get(city) ?? 0) + 1);
  }
  const rows = cities.map(({ key, name }) => ({ key, name, count: counts.get(fold(name)) ?? 0 }));
  return rows
    .map((row) => ({
      ...row,
      percentage: postings.length > 0 ? Math.round((row.count / postings.length) * 1000) / 10 : 0,
    }))
    .filter((row) => row.count > 0)
    .sort((a, b) => b.count - a.count);
}

export interface TrendPoint {
  readonly periodLabel: string;
  readonly value: number;
}

export interface MarketTrend {
  readonly series: ReadonlyArray<TrendPoint>;
  /** Dates of the readings after which the set of sources changed. */
  readonly breaks: ReadonlyArray<string>;
}

export function marketTrend(
  history: TicinoMarketHistory,
  labelOf: (date: Date) => string,
  matches: (posting: Posting) => boolean = () => true,
  limit = 12,
): MarketTrend {
  const last = history.slice(-limit);
  return {
    series: last.map((reading) => {
      let value = 0;
      for (const posting of reading.postings.values()) if (matches(posting)) value++;
      return { periodLabel: labelOf(new Date(`${reading.takenOn}T00:00:00.000Z`)), value };
    }),
    breaks: last.slice(1).filter((reading) => reading.breakBefore).map((reading) => reading.takenOn),
  };
}

/** Change in the matching ads since about `days` ago; null when the two readings cannot be compared. */
export function changeOver(
  history: TicinoMarketHistory,
  days: number,
  toleranceDays: number,
  matches: (posting: Posting) => boolean,
): number | null {
  const close = history.length - 1;
  if (close < 1) return null;
  const target = dayNumber(history[close].takenOn) - days;
  let open = -1;
  for (let i = 0; i < close; i++) {
    const distance = Math.abs(dayNumber(history[i].takenOn) - target);
    if (distance <= toleranceDays && (open < 0 || distance < Math.abs(dayNumber(history[open].takenOn) - target))) open = i;
  }
  if (open < 0 || hasBreakBetween(history, open, close)) return null;
  const count = (reading: TicinoReading): number => [...reading.postings.values()].filter(matches).length;
  return count(history[close]) - count(history[open]);
}
