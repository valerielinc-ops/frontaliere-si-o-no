/**
 * Browser copy of the locale slim index, `jobs-<locale>-board.json`: the same
 * jobs at a quarter of the bytes. The index is still published unchanged for
 * its other readers. Written by build-plugins/shared/jobBoardCatalogEncoder.ts.
 *
 * One array, header first and then one array per job, so the JSON worker hands
 * it back in batches instead of cloning a single object of the whole catalogue.
 */

export const JOB_BOARD_CATALOG_VERSION = 1;

export function jobBoardCatalogFileName(locale: string): string {
  return `jobs-${locale}-board.json`;
}

type Fields = Record<string, unknown>;

/** Fields that repeat across jobs, stored once and referred to by position. */
export interface JobBoardCatalogHeader {
  readonly v: number;
  readonly n: number;
  readonly employers: readonly Fields[];
  readonly places: readonly Fields[];
  readonly facets: readonly Fields[];
  readonly salaries: readonly Fields[];
}

/** `null` in a column means the value is absent, or travels as it is in `rest`. */
export type JobBoardCatalogRow = [
  id: string | null,
  slug: string | null,
  title: string | null,
  employer: number,
  place: number,
  facets: number,
  salary: number,
  firstSeenAtMs: number | null,
  crawledAtMs: number | null,
  /** `datePosted`, when `postedDate` is the same string. */
  posted: string | null,
  rest?: Fields,
];

const ROW_MIN_LENGTH = 10;
const ROWS_PER_SLICE = 2000;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Jobs of the catalogue, or a throw when the payload is not a complete one of
 * this version. `addressInDetail` marks a record that carries no application
 * address of its own: `url` and `applyUrl` come with job-detail.
 */
export async function decodeJobBoardCatalog(raw: unknown): Promise<Fields[]> {
  const header = Array.isArray(raw) ? raw[0] as Partial<JobBoardCatalogHeader> | undefined : undefined;
  if (!Array.isArray(raw) || header?.v !== JOB_BOARD_CATALOG_VERSION || header.n !== raw.length - 1) {
    throw new Error('[jobBoardCatalog] unsupported or incomplete catalogue');
  }
  const dictionaries = [header.employers, header.places, header.facets, header.salaries];
  const jobs: Fields[] = new Array(header.n);
  for (let i = 0; i < header.n; i++) {
    // Give the thread back between slices: the whole catalogue is one long task.
    if (i > 0 && i % ROWS_PER_SLICE === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    const row = raw[i + 1] as JobBoardCatalogRow;
    if (!Array.isArray(row) || row.length < ROW_MIN_LENGTH) throw new Error(`[jobBoardCatalog] bad row ${i}`);
    const job: Fields = { addressInDetail: true };
    for (let d = 0; d < dictionaries.length; d++) {
      const entry = dictionaries[d]?.[row[3 + d] as number];
      if (!isFields(entry)) throw new Error(`[jobBoardCatalog] bad reference in row ${i}`);
      Object.assign(job, entry);
    }
    const [id, slug, title, , , , , firstSeenAt, crawledAt, posted, rest] = row;
    if (id !== null) job.id = id;
    if (slug !== null) job.slug = slug;
    if (title !== null) job.title = title;
    if (firstSeenAt !== null) job.firstSeenAt = new Date(firstSeenAt).toISOString();
    if (crawledAt !== null) job.crawledAt = new Date(crawledAt).toISOString();
    if (posted !== null) { job.datePosted = posted; job.postedDate = posted; }
    if (rest) Object.assign(job, rest);
    jobs[i] = job;
  }
  return jobs;
}
