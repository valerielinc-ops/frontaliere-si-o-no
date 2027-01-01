/**
 * One employer, one identity, in the weekly employer rankings.
 *
 * The rankings group ads by crawler key. Two kinds of source break that:
 *
 *   - Job-Room republishes ads of employers we also read on their own site, so
 *     «Cornèr Banca» and «Cornèr Banca SA» were two rows, the second flagged as
 *     a first appearance, with two pages per city.
 *   - A portal has one crawler key for many employers. In week 53 of 2026 the
 *     Ticino page put the tourist office of Bellinzona first with 26 openings:
 *     they were the ads of the 17 public bodies in the official gazette.
 *
 * Both are settled once, before anything is counted: an ad read on a portal
 * goes to the employer it names, under the name and key of that employer's own
 * crawler when there is one. Weekly snapshots go through the same step, so the
 * comparison with past weeks holds.
 *
 * Plain .mjs: the build plugin and the raw-node scripts share it.
 */
import { companyLogoKeyForJob, EMPLOYER_SCOPED_LOGO_SOURCE_KEYS } from '../../scripts/lib/company-logo-key.mjs';
import { isBrandAlias } from './brandCanonicalMap.mjs';
import { baseCompanySlug, canonicalCompanyProfileSlug, rawCompanySlug } from './companyProfileSlug.mjs';

/**
 * Crawler keys that name a portal, not an employer. A group whose companies
 * publish on one site (Migros, Coop, the Post) is not a portal: its key also
 * holds together the names of one employer in three languages.
 */
export const EMPLOYER_PORTAL_KEYS = Object.freeze([
  ...EMPLOYER_SCOPED_LOGO_SOURCE_KEYS,
  'foglio-ufficiale-ti',
  'ksml',
  'spitex-ch',
]);

const portalKeys = new Set(EMPLOYER_PORTAL_KEYS);
const isPortalKey = (key) => portalKeys.has(String(key || '').trim().toLowerCase());

/**
 * @typedef {{ company?: string, companyKey?: string, companyLogoKey?: string | null }} EmployerFields
 * @typedef {{ company: string, companyKey: string, companyLogoKey?: string }} EmployerIdentity
 * @typedef {ReadonlyMap<string, EmployerIdentity>} EmployerDirectory
 */

/** A name of its own before a declared alias, then the highest count, the name spelled as the address, the alphabet. */
function pickSpelling(entries, identity) {
  const isAlias = (entry) => Number(isBrandAlias(rawCompanySlug(entry.company)));
  return [...entries].sort((a, b) => isAlias(a) - isAlias(b)
    || b.count - a.count
    || Number(rawCompanySlug(b.company) === identity) - Number(rawCompanySlug(a.company) === identity)
    || (a.company < b.company ? -1 : a.company > b.company ? 1 : 0))[0];
}

/**
 * Name, key and logo of every employer in `jobs`, by the address of its page.
 *
 * @param {Iterable<EmployerFields>} jobs
 * @returns {EmployerDirectory}
 */
export function buildEmployerDirectory(jobs) {
  /** identity → crawler key ('' for a portal) → name → {count, company, job} */
  const seen = new Map();
  for (const job of jobs) {
    const company = String(job?.company || '').trim();
    if (!company) continue;
    const identity = canonicalCompanyProfileSlug(company, job.companyKey);
    if (!identity) continue;
    const key = isPortalKey(job.companyKey) ? '' : String(job.companyKey || '').trim();
    if (!seen.has(identity)) seen.set(identity, new Map());
    const byKey = seen.get(identity);
    if (!byKey.has(key)) byKey.set(key, new Map());
    const byName = byKey.get(key);
    const entry = byName.get(company);
    if (entry) entry.count += 1;
    else byName.set(company, { count: 1, company, job });
  }

  const directory = new Map();
  for (const [identity, byKey] of seen) {
    const total = (key) => [...byKey.get(key).values()].reduce((sum, entry) => sum + entry.count, 0);
    const ownKeys = [...byKey.keys()].filter(Boolean).sort((a, b) => total(b) - total(a) || (a < b ? -1 : 1));
    const key = ownKeys[0] ?? '';
    const { company, job } = pickSpelling(byKey.get(key).values(), identity);
    directory.set(identity, {
      company,
      companyKey: key || identity,
      companyLogoKey: companyLogoKeyForJob(job) || undefined,
    });
  }
  return directory;
}

/**
 * The employer an ad belongs to, or null when its own fields already say it.
 *
 * @param {EmployerFields} job
 * @param {EmployerDirectory} directory
 * @returns {EmployerIdentity | null}
 */
export function canonicalEmployer(job, directory) {
  const company = String(job?.company || '').trim();
  if (!company) return null;
  // A crawler of its own keeps its rows, except under a name we declared an alias.
  if (!isPortalKey(job.companyKey) && !isBrandAlias(baseCompanySlug(company, job.companyKey))) return null;
  const identity = canonicalCompanyProfileSlug(company, job.companyKey);
  if (!identity) return null;
  return directory.get(identity) ?? {
    company,
    companyKey: identity,
    companyLogoKey: companyLogoKeyForJob(job) || undefined,
  };
}

/**
 * Ads and route owners with every ad under its employer. Unchanged ads keep
 * their object: route ownership compares ads by identity.
 *
 * @template {EmployerFields} T
 * @param {{ jobs: readonly T[], routeOwners: ReadonlyMap<string, T | null> }} inventory
 * @param {EmployerDirectory} [directory]
 * @returns {{ jobs: T[], routeOwners: Map<string, T | null> }}
 */
export function canonicalEmployerInventory(inventory, directory = buildEmployerDirectory(inventory.jobs)) {
  const replaced = new Map();
  const canonical = (job) => {
    if (!job) return job;
    if (!replaced.has(job)) {
      const employer = canonicalEmployer(job, directory);
      replaced.set(job, employer ? { ...job, ...employer } : job);
    }
    return replaced.get(job);
  };
  return {
    jobs: inventory.jobs.map(canonical),
    routeOwners: new Map([...inventory.routeOwners].map(([route, job]) => [route, canonical(job)])),
  };
}

/**
 * The rows of a weekly snapshot, which spell the same fields `employer` and `employerKey`.
 *
 * @template {{ employer?: string, employerKey?: string, companyLogoKey?: string | null }} R
 * @param {readonly R[]} rows
 * @param {EmployerDirectory} directory
 * @returns {R[]}
 */
export function canonicalSnapshotRows(rows, directory) {
  /** @type {Map<string, EmployerIdentity | null>} */
  const cache = new Map();
  return rows.map((row) => {
    const id = `${row.employerKey || ''}\u0000${row.employer || ''}\u0000${row.companyLogoKey || ''}`;
    if (!cache.has(id)) {
      cache.set(id, canonicalEmployer({ company: row.employer, companyKey: row.employerKey, companyLogoKey: row.companyLogoKey }, directory));
    }
    const employer = cache.get(id);
    return employer
      ? { ...row, employer: employer.company, employerKey: employer.companyKey, companyLogoKey: employer.companyLogoKey }
      : row;
  });
}
