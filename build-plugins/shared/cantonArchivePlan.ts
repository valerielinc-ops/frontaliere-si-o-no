/** Snapshot source and pagination plan shared by canton landings and archives. */
import type fsT from 'node:fs';
import type npT from 'node:path';
import { resolveKnownJobCanton } from './cantonSection';
import { JOBS_PAGE_SIZE } from '../seoHubsData';
import { rankEmployers, type RankedEmployer } from './employerCounts';

function slugifyEmployer(value: string): string {
  return String(value || '').toLowerCase().normalize('NFD')
    .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Reads the latest jobs snapshot and returns:
 * - `counts`: employerKey → active job count (for "N offerte attive" labels)
 * - `urlToKey`: company URL slug → employerKey (for logo lookup)
 *
 * The company URL slug is derived by slugifying `job.employer` (full name),
 * which mirrors how `jobsSeoPagesPlugin` builds `companyMap` keys. The reverse
 * map lets us resolve logos from `company-logos-manifest.json` (keyed by short
 * `employerKey`) when given the long URL slug from `known-company-slugs.json`.
 * - `cantonEmployers`: canton → its employers, most ads first
 */
export interface CantonJobEntry {
  readonly slug: string;
  readonly role: string;
  readonly employer: string;
  readonly employerKey: string;
  readonly city: string;
  /** ISO YYYY-MM-DD when the job was first posted by the source ATS — drives
   *  the recency landings ("offerte da ieri", "ultimi 3 giorni", "ultima
   *  settimana"). Optional because pre-2026-04 snapshots omit it. */
  readonly postedAt?: string;
}

export function readJobsData(
  fs: typeof fsT,
  np: typeof npT,
  rootDir: string,
): {
  counts: Map<string, number>;
  urlToKey: Map<string, string>;
  cantonJobCounts: Map<string, number>;
  cantonJobs: Map<string, CantonJobEntry[]>;
  cantonEmployers: Map<string, RankedEmployer[]>;
} {
  const counts = new Map<string, number>();
  const urlToKey = new Map<string, string>();
  const cantonJobCounts = new Map<string, number>();
  const cantonJobs = new Map<string, CantonJobEntry[]>();
  const cantonEmployers = new Map<string, RankedEmployer[]>();
  const cantonAds = new Map<string, Array<{ company: string; companyKey: string }>>();
  const historyDir = np.resolve(rootDir, 'data', 'jobs-snapshots-history');
  try {
    if (!fs.existsSync(historyDir)) {
      return { counts, urlToKey, cantonJobCounts, cantonJobs, cantonEmployers };
    }
    const files = fs.readdirSync(historyDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    if (files.length === 0) {
      return { counts, urlToKey, cantonJobCounts, cantonJobs, cantonEmployers };
    }
    // large-dataset-read-ok: one weekly snapshot shard (≤14 MB, 40x under the limit) through the injected fs
    const raw = JSON.parse(fs.readFileSync(np.join(historyDir, files[0]), 'utf-8'));
    for (const job of Array.isArray(raw?.jobs) ? raw.jobs : []) {
      if (typeof job?.employerKey === 'string' && job.employerKey) {
        counts.set(job.employerKey, (counts.get(job.employerKey) ?? 0) + 1);
        if (typeof job.employer === 'string' && job.employer) {
          const urlSlug = slugifyEmployer(job.employer);
          if (urlSlug && !urlToKey.has(urlSlug)) urlToKey.set(urlSlug, job.employerKey);
        }
      }
      // Canton resolution: explicit `job.canton` when present, else the city →
      // canton mapping. A row that stays unknown joins no canton: filing it
      // under Ticino listed Biel and Emmenbrücke among the Ticino ads.
      // Some crawlers write the canton in words: then the town decides.
      const location = typeof job?.city === 'string' ? job.city : undefined;
      const canton = (typeof job?.canton === 'string' && resolveKnownJobCanton({ canton: job.canton, location }))
        || resolveKnownJobCanton({ location });
      if (!canton) continue;
      cantonJobCounts.set(canton, (cantonJobCounts.get(canton) ?? 0) + 1);
      if (typeof job?.slug === 'string' && job.slug) {
        // BFS-depth closure (2026-05-12): removed the prior 200-job cap. The
        // cathedral expansion added per-canton `tutti/page-N/` archive
        // pagination, which needs every job slug in the canton so the
        // archive ladder reaches every leaf at depth ≤ 4 from `/`. Max
        // canton (GR/VS/ZH) carries ~1800 jobs; aggregate across 26 cantons
        // is ~15k entries × ~200 bytes ≈ 3 MB — well within build memory.
        const arr = cantonJobs.get(canton) ?? [];
        arr.push({
          slug: job.slug,
          role: typeof job?.role === 'string' ? job.role : job.slug,
          employer: typeof job?.employer === 'string' ? job.employer : '',
          employerKey: typeof job?.employerKey === 'string' ? job.employerKey : '',
          city: typeof job?.city === 'string' ? job.city : '',
          postedAt: typeof job?.postedAt === 'string' ? job.postedAt : undefined,
        });
        cantonJobs.set(canton, arr);
      }
      if (typeof job?.employer === 'string' && job.employer) {
        const ads = cantonAds.get(canton) ?? [];
        ads.push({ company: job.employer, companyKey: typeof job?.employerKey === 'string' ? job.employerKey : '' });
        cantonAds.set(canton, ads);
      }
    }
    // By employer name, not by `employerKey`: the key names the source of the
    // ad, so a job board (`seco-jobroom`) or a group feed (`coop-ticino`) would
    // rank as one employer with the ads of everybody it carries.
    for (const [canton, ads] of cantonAds) cantonEmployers.set(canton, rankEmployers(ads));
  } catch (err) {
    console.warn('[seo-hubs] failed to read job snapshot', err);
  }
  return { counts, urlToKey, cantonJobCounts, cantonJobs, cantonEmployers };
}

/**
 * Return the archive pages for a complete canton hub.
 *
 * Canton roots and their `tutti/settori/aziende` children are valid landing
 * pages even when the current snapshot is small or empty: the renderer carries
 * the geographic context, navigation and fallback copy in that case. The
 * caller may still pass `parentIndexable = false` for a genuinely disabled
 * parent, but job-count and deduplication floors must not turn a live URL into
 * a noindex bridge.
 */
export function cantonArchivePageCount(
  total: number,
  jobs: readonly CantonJobEntry[],
  parentIndexable: boolean,
): number {
  if (!parentIndexable) return 0;
  // `total` is the live visible count, while `jobs` is the snapshot that is
  // actually rendered into archive cards. Keep pagination tied to the latter
  // so a stale count cannot create empty page-N URLs; one complete page still
  // exists when the snapshot is empty.
  void total;
  const itemCount = Math.max(0, jobs.length);
  return Math.max(1, Math.ceil(itemCount / JOBS_PAGE_SIZE));
}
