/**
 * Location, date window and sort order of the job list, kept in the query string
 * so a filtered list can be reloaded or shared. The canonical URL does not
 * change: these are not pages of their own.
 */
export type JobListDateRange = 'all' | '24h' | '3d' | '7d' | '30d' | '90d';
export type JobListSort = 'relevance' | 'date' | 'salary';

export interface JobListUrlState {
  readonly location: string;
  readonly dateRange: JobListDateRange;
  readonly sort: JobListSort;
}

const DATE_RANGES: ReadonlySet<string> = new Set(['24h', '3d', '7d', '30d', '90d']);
const SORT_PARAMS = { date: 'data', salary: 'stipendio' } as const;

export function parseJobListSearchQuery(params: URLSearchParams): string {
  return (params.get('q') ?? '').trim();
}

export function parseJobListUrlState(search: string): JobListUrlState {
  const params = new URLSearchParams(search);
  const location = (params.get('localita') || '').trim().slice(0, 80);
  const period = params.get('periodo') || '';
  const sort = params.get('ordina');
  return {
    location: location || 'all',
    dateRange: DATE_RANGES.has(period) ? period as JobListDateRange : 'all',
    sort: sort === SORT_PARAMS.date ? 'date' : sort === SORT_PARAMS.salary ? 'salary' : 'relevance',
  };
}

export function readJobListUrlState(): JobListUrlState {
  return parseJobListUrlState(typeof window === 'undefined' ? '' : window.location.search);
}

/** Query parameters for a state; null removes the parameter. */
export function jobListUrlParams({ location, dateRange, sort }: JobListUrlState): Record<string, string | null> {
  return {
    localita: location === 'all' ? null : location,
    periodo: dateRange === 'all' ? null : dateRange,
    ordina: sort === 'relevance' ? null : SORT_PARAMS[sort],
  };
}

/** Newest or best paid first; offers without the value go last, ties keep their order. */
export function sortJobList<T>(jobs: T[], sort: JobListSort, valueOf: (job: T, sort: 'date' | 'salary') => number): T[] {
  if (sort === 'relevance') return jobs;
  return jobs
    .map((job) => ({ job, value: valueOf(job, sort) || 0 }))
    .sort((a, b) => b.value - a.value)
    .map(({ job }) => job);
}
