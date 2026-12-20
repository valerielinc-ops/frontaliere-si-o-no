import fs from 'node:fs';
import np from 'node:path';
import { iterateJsonArrayFile } from '../../scripts/lib/read-large-json.mjs';
import type {
  SectorHubJobLike,
  SectorHubPublication,
  SectorHubPublicationRegistry,
  SectorPublicationLocale,
} from '../../data/sector-hub-publications';
import {
  isIndexableSectorHubPublication,
  normalizeSectorHubLabel,
  sectorHubMatchesJob,
} from '../../data/sector-hub-publications';
import { buildAutoSectorHubPath } from './autoSectorHubPaths';
import {
  isListingInventoryJob,
  type ListingInventoryJob,
} from '../../services/jobBoardInventory';
import {
  isActiveJobDetailLocaleRouteOwner,
  selectActiveJobDetailInventoryWithRouteOwners,
} from './activeJobDetailInventory.mjs';
import { resolveJobCanton } from './cantonSection';

const AUTO_SECTOR_HUB_LOCALES: readonly SectorPublicationLocale[] = ['it', 'en', 'de', 'fr'];

export type AutoSectorJob = SectorHubJobLike & ListingInventoryJob & {
  needsRetranslation?: boolean | Partial<Record<SectorPublicationLocale, boolean>>;
};

function isLocaleRecord(value: unknown, isValidEntry: (entry: unknown) => boolean): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([locale, entry]) => (
    AUTO_SECTOR_HUB_LOCALES.some((supported) => supported === locale) && isValidEntry(entry)
  ));
}

function isAutoSectorJob(value: unknown): value is AutoSectorJob & ListingInventoryJob {
  if (!isListingInventoryJob(value) || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const sourceLang = Reflect.get(value, 'sourceLang');
  const needsRetranslation = Reflect.get(value, 'needsRetranslation');
  return (sourceLang === undefined
      || (typeof sourceLang === 'string'
        && AUTO_SECTOR_HUB_LOCALES.some((locale) => locale === sourceLang)))
    && (needsRetranslation === undefined || typeof needsRetranslation === 'boolean'
      || isLocaleRecord(needsRetranslation, (entry) => typeof entry === 'boolean'))
    && isLocaleRecord(Reflect.get(value, 'descriptionByLocale'), (entry) => typeof entry === 'string');
}

function resolveAutoSectorJobCanton(job: AutoSectorJob): string {
  return resolveJobCanton({
    canton: typeof job.canton === 'string' ? job.canton : undefined,
    location: typeof job.location === 'string' ? job.location : undefined,
  });
}

const EMPTY_REGISTRY: SectorHubPublicationRegistry = {
  schemaVersion: 1,
  generatedAt: '',
  sourceWeek: '',
  hubs: [],
};

function isPublication(value: unknown): value is SectorHubPublication {
  if (!value || typeof value !== 'object') return false;
  const hub = value as Partial<SectorHubPublication>;
  return typeof hub.slug === 'string'
    && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(hub.slug)
    && (hub.routeKind === 'dynamic' || hub.routeKind === 'static-category')
    && typeof hub.label === 'string'
    && Boolean(hub.labelByLocale && typeof hub.labelByLocale === 'object'
      && Object.entries(hub.labelByLocale).every(([locale, label]) =>
        ['it', 'en', 'de', 'fr'].includes(locale) && typeof label === 'string' && Boolean(label.trim())))
    && Array.isArray(hub.sourceFields)
    && hub.sourceFields.every((field) => field === 'category' || field === 'sector')
    && Array.isArray(hub.matchLabels)
    && hub.matchLabels.every((label) => typeof label === 'string')
    && typeof hub.firstPublishedAt === 'string'
    && (hub.status === 'active' || hub.status === 'cooling-off' || hub.status === 'retired')
    && (hub.retirementReason === undefined
      || (hub.status === 'retired' && typeof hub.retirementReason === 'string'
        && Boolean(hub.retirementReason.trim())));
}

export function readSectorHubPublicationRegistry(rootDir: string): SectorHubPublicationRegistry {
  const file = np.join(rootDir, 'data', 'sector-hub-publications.json');
  if (!fs.existsSync(file)) return EMPTY_REGISTRY;
  const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
  if (!raw || typeof raw !== 'object') throw new Error('data/sector-hub-publications.json must contain an object.');
  const registry = raw as Partial<SectorHubPublicationRegistry>;
  if (registry.schemaVersion !== 1 || !Array.isArray(registry.hubs) || !registry.hubs.every(isPublication)) {
    throw new Error('data/sector-hub-publications.json has an unsupported schema or invalid hub entry.');
  }
  return registry as SectorHubPublicationRegistry;
}

function isActiveTicinoJob(job: AutoSectorJob, locale: SectorPublicationLocale): boolean {
  if (resolveAutoSectorJobCanton(job) !== 'TI') return false;
  const needsRetranslation = job.needsRetranslation;
  if (needsRetranslation === true && locale !== (job.sourceLang || 'it')) return false;
  if (needsRetranslation && typeof needsRetranslation === 'object' && !Array.isArray(needsRetranslation)
    && needsRetranslation[locale] === true) return false;
  const localizedDescription = job.descriptionByLocale?.[locale];
  const description = typeof localizedDescription === 'string' && localizedDescription.trim().length > 0
    ? localizedDescription
    : (typeof job.description === 'string' ? job.description : '');
  return description.trim().split(/\s+/).filter(Boolean).length >= 50;
}

export interface AutoSectorHubInventory {
  registry: SectorHubPublicationRegistry;
  jobsBySlug: Map<string, Map<SectorPublicationLocale, AutoSectorJob[]>>;
}

export interface AutoSectorHubIndexLink {
  slug: string;
  href: string;
  label: string;
}

/** Shared eligibility for the generated sector directory and its build links. */
export function listIndexableAutoSectorHubLinks(
  inventory: AutoSectorHubInventory,
  locale: SectorPublicationLocale,
): AutoSectorHubIndexLink[] {
  const links: AutoSectorHubIndexLink[] = [];
  for (const publication of inventory.registry.hubs) {
    const jobs = inventory.jobsBySlug.get(publication.slug)?.get(locale) || [];
    const label = publication.labelByLocale[locale]?.trim();
    if (!label || !isIndexableSectorHubPublication(
      publication,
      jobs.length,
      countAutoSectorHubEmployers(jobs),
      locale,
    )) continue;
    links.push({
      slug: publication.slug,
      href: buildAutoSectorHubPath(locale, publication.slug, publication.routeKind),
      label,
    });
  }
  return links;
}

/** Read the exact active TI inventory that candidate discovery measures. */
export function readAutoSectorHubInventory(rootDir: string): AutoSectorHubInventory {
  const registry = readSectorHubPublicationRegistry(rootDir);
  const jobsFile = np.join(rootDir, 'data', 'jobs.json');
  const jobsBySlug = new Map<string, Map<SectorPublicationLocale, AutoSectorJob[]>>();
  for (const publication of registry.hubs) {
    jobsBySlug.set(publication.slug, new Map(
      AUTO_SECTOR_HUB_LOCALES.map((locale) => [locale, []]),
    ));
  }

  if (fs.existsSync(jobsFile)) {
    const publishableJobs: Array<AutoSectorJob & ListingInventoryJob> = [];
    for (const value of iterateJsonArrayFile(jobsFile)) {
      if (!isAutoSectorJob(value)) continue;
      publishableJobs.push(value);
    }

    // The detail renderer picks one stable-ID winner, then one owner per
    // (canton, locale, slug). Apply both decisions before sector matching so a
    // localized route collision cannot inflate cards, counts, ItemList or the
    // sitemap for the losing locale row.
    const activeInventory = selectActiveJobDetailInventoryWithRouteOwners(
      publishableJobs,
      resolveAutoSectorJobCanton,
    );
    for (const locale of AUTO_SECTOR_HUB_LOCALES) {
      for (const job of activeInventory.jobs) {
        if (!isActiveJobDetailLocaleRouteOwner(
          job,
          locale,
          resolveAutoSectorJobCanton,
          activeInventory.routeOwners,
        ) || !isActiveTicinoJob(job, locale)) continue;

        for (const publication of registry.hubs) {
          if (!sectorHubMatchesJob(publication, job)) continue;
          jobsBySlug.get(publication.slug)?.get(locale)?.push(job);
        }
      }
    }
  }
  return { registry, jobsBySlug };
}

export function countAutoSectorHubEmployers(jobs: readonly AutoSectorJob[]): number {
  return new Set(jobs.map((job) => normalizeSectorHubLabel(job.companyKey || job.companyDomain || job.company))
    .filter(Boolean)).size;
}
