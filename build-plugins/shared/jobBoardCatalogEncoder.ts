// Writes the browser copy of the slim index (services/jobBoardCatalog.ts reads it).
// Relative imports (no `@/` alias): this is in the vite.config plugin graph.
import { companyLogoKeyForJob } from '../../scripts/lib/company-logo-key.mjs';
import { resolveCompanyWebsiteHost } from '../../services/jobDataNormalization';
import { groupingExcerpt } from '../../services/jobListGrouping';
import {
  JOB_BOARD_CATALOG_VERSION,
  type JobBoardCatalogHeader,
  type JobBoardCatalogRow,
} from '../../services/jobBoardCatalog';

type Fields = Record<string, unknown>;

/** What repeats across jobs. A field listed nowhere travels in the row, as it is. */
const GROUPS = [
  ['company', 'companyKey', 'companyLogoKey', 'companyDomain', 'source'],
  ['location', 'addressLocality', 'addressRegion', 'canton'],
  ['sector', 'category', 'contract', 'department', 'currency', 'salarySource',
    'postingDateSource', 'qualityScore', 'featured', 'listingIdentityReliable'],
  ['salaryMin', 'salaryMax'],
] as const;

/** Epoch ms when that gives the very same string back, otherwise null. */
function exactEpochMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : null;
}

/**
 * `url` is read from a list row only for the employer it points to (logo key,
 * company directory). Keep it where dropping it would change that answer.
 */
function urlNamesEmployer(job: Fields): boolean {
  if (!job.url) return false;
  const bare = { ...job, url: undefined };
  return companyLogoKeyForJob(job) !== companyLogoKeyForJob(bare)
    || resolveCompanyWebsiteHost(job) !== resolveCompanyWebsiteHost(bare);
}

export function encodeJobBoardCatalog(
  slimJobs: ReadonlyArray<Fields>,
): [JobBoardCatalogHeader, ...JobBoardCatalogRow[]] {
  // The preview is not shipped. The list only needs to know which jobs open
  // with the same text (services/jobListGrouping.ts), so those get a number.
  const excerpts = slimJobs.map((job) => groupingExcerpt(job.descriptionPreview));
  const excerptCount = new Map<string, number>();
  for (const excerpt of excerpts) if (excerpt) excerptCount.set(excerpt, (excerptCount.get(excerpt) ?? 0) + 1);
  const excerptNumber = new Map<string, number>();

  const dictionaries = GROUPS.map(() => ({ values: [] as Fields[], positions: new Map<string, number>() }));

  const rows = slimJobs.map((job, index): JobBoardCatalogRow => {
    const rest: Fields = { ...job };
    delete rest.descriptionPreview;
    delete rest.applyUrl;
    if (!urlNamesEmployer(job)) delete rest.url;

    const take = (key: string): string | null => {
      const value = rest[key];
      if (typeof value !== 'string') return null;
      delete rest[key];
      return value;
    };
    const takeTime = (key: string): number | null => {
      const ms = exactEpochMs(rest[key]);
      if (ms !== null) delete rest[key];
      return ms;
    };

    const id = take('id');
    const slug = take('slug');
    const title = take('title');
    const firstSeenAt = takeTime('firstSeenAt');
    const crawledAt = takeTime('crawledAt');
    const posted = typeof rest.datePosted === 'string' && rest.datePosted === rest.postedDate ? take('datePosted') : null;
    if (posted !== null) delete rest.postedDate;

    const [employer, place, facets, salary] = GROUPS.map((keys, g) => {
      const entry: Fields = {};
      for (const key of keys) {
        if (rest[key] === undefined) continue;
        entry[key] = rest[key];
        delete rest[key];
      }
      const serialized = JSON.stringify(entry);
      const { values, positions } = dictionaries[g];
      let position = positions.get(serialized);
      if (position === undefined) {
        position = values.push(entry) - 1;
        positions.set(serialized, position);
      }
      return position;
    });

    const excerpt = excerpts[index];
    if (excerpt && excerptCount.get(excerpt)! > 1) {
      let number = excerptNumber.get(excerpt);
      if (number === undefined) excerptNumber.set(excerpt, number = excerptNumber.size);
      rest.descriptionGroup = number;
    }

    const row: JobBoardCatalogRow = [id, slug, title, employer, place, facets, salary, firstSeenAt, crawledAt, posted];
    if (Object.keys(rest).length > 0) row.push(rest);
    return row;
  });

  const [employers, places, facets, salaries] = dictionaries.map((d) => d.values);
  return [{ v: JOB_BOARD_CATALOG_VERSION, n: rows.length, employers, places, facets, salaries }, ...rows];
}
