import { jobMatchesSectorFallback, type SectorFallbackJob } from '../jobSectorLanding';
import type { SectorHubKey } from './jobSectorPaths';
import { SECTOR_HUB_SIBLINGS } from './sectorHubClusters';

// URL groups BASILEA and APPENZELLO combine the borders of their members.
const CANTON_NEIGHBORS: Record<string, readonly string[]> = {
  AG: ['BASILEA', 'BE', 'LU', 'SO', 'ZG', 'ZH'],
  APPENZELLO: ['SG'],
  BASILEA: ['AG', 'JU', 'SO'],
  BE: ['AG', 'FR', 'JU', 'LU', 'NE', 'NW', 'OW', 'SO', 'UR', 'VD', 'VS'],
  FR: ['BE', 'NE', 'VD'],
  GE: ['VD'],
  GL: ['GR', 'SG', 'SZ', 'UR'],
  GR: ['GL', 'SG', 'TI', 'UR'],
  JU: ['BASILEA', 'BE', 'NE', 'SO'],
  LU: ['AG', 'BE', 'NW', 'OW', 'SZ', 'ZG'],
  NE: ['BE', 'FR', 'JU', 'VD'],
  NW: ['BE', 'LU', 'OW', 'SZ', 'UR'],
  OW: ['BE', 'LU', 'NW', 'UR'],
  SG: ['APPENZELLO', 'GL', 'GR', 'SZ', 'TG', 'ZH'],
  SH: ['TG', 'ZH'],
  SO: ['AG', 'BASILEA', 'BE', 'JU'],
  SZ: ['GL', 'LU', 'NW', 'SG', 'UR', 'ZG', 'ZH'],
  TG: ['SG', 'SH', 'ZH'],
  TI: ['GR', 'UR', 'VS'],
  UR: ['BE', 'GL', 'GR', 'NW', 'OW', 'SZ', 'TI', 'VS'],
  VD: ['BE', 'FR', 'GE', 'NE', 'VS'],
  VS: ['BE', 'TI', 'UR', 'VD'],
  ZG: ['AG', 'LU', 'SZ', 'ZH'],
  ZH: ['AG', 'SG', 'SH', 'SZ', 'TG', 'ZG'],
};

// Extend the editorial sibling map only for hubs outside its coverage.
const EXTRA_RELATED_SECTORS: Partial<Record<SectorHubKey, readonly SectorHubKey[]>> = {
  apprendistato: ['scuola', 'educatori'],
  avvocati: ['consulenza', 'assicurazioni'],
  chimica: ['farmaceutica', 'industria'],
  commercio: ['vendite', 'marketing'],
  designer: ['marketing', 'media', 'architetti'],
  energia: ['elettricisti', 'ingegneri', 'tecnici'],
  farmaceutica: ['chimica', 'farmacisti'],
  food: ['agricoltura', 'ristorazione'],
  agricoltura: ['food', 'ristorazione'],
  marketing: ['media', 'designer', 'vendite'],
  media: ['marketing', 'designer'],
  orologeria: ['industria', 'meccanici', 'tecnici'],
  pulizie: ['hotel'],
  'risorse-umane': ['consulenza', 'project-manager'],
  sicurezza: ['trasporti'],
  vendite: ['commercio', 'marketing'],
};

export function recoverLocalSectorJobs<T extends SectorFallbackJob>(jobs: readonly T[], sector: SectorHubKey) {
  const title = jobs.filter((job) => jobMatchesSectorFallback(job, sector, 'title'));
  if (title.length) return { jobs: title, signal: 'title' as const };
  return {
    jobs: jobs.filter((job) => jobMatchesSectorFallback(job, sector, 'description')),
    signal: 'description' as const,
  };
}

/** `listed`: jobs already on the page, never suggested a second time. */
export function findSimilarSectorJobs<T>(
  canton: string,
  sector: SectorHubKey,
  ownJobs: (canton: string, sector: SectorHubKey) => readonly T[],
  listed: readonly T[] = [],
) {
  const seen = new Set(listed);
  const unseen = (jobs: readonly T[]) => [...new Set(jobs)].filter((job) => !seen.has(job));
  const neighbors = unseen((CANTON_NEIGHBORS[canton] ?? []).flatMap((neighbor) => ownJobs(neighbor, sector)));
  if (neighbors.length) return { jobs: neighbors, source: 'neighbors' as const };
  const related = SECTOR_HUB_SIBLINGS[sector] ?? EXTRA_RELATED_SECTORS[sector] ?? [];
  return {
    jobs: unseen(related.flatMap((key) => ownJobs(canton, key))),
    source: 'related' as const,
  };
}

const SIMILAR_JOBS_COPY = {
  it: { heading: 'Annunci simili', neighbors: 'Offerte dello stesso settore nei cantoni confinanti.', related: 'Offerte di settori affini in questo cantone.' },
  en: { heading: 'Similar job listings', neighbors: 'Jobs in the same sector in neighboring cantons.', related: 'Jobs in related sectors in this canton.' },
  de: { heading: 'Ähnliche Stellenangebote', neighbors: 'Stellen derselben Branche in Nachbarkantonen.', related: 'Stellen in verwandten Branchen in diesem Kanton.' },
  fr: { heading: 'Offres similaires', neighbors: 'Offres du même secteur dans les cantons voisins.', related: 'Offres de secteurs proches dans ce canton.' },
};

export function renderSimilarSectorJobs(
  locale: keyof typeof SIMILAR_JOBS_COPY,
  source: 'neighbors' | 'related',
  cards: string,
): string {
  if (!cards) return '';
  const copy = SIMILAR_JOBS_COPY[locale];
  return '<section aria-labelledby="similar-sector-jobs"><h2 id="similar-sector-jobs">' + copy.heading
    + '</h2><p>' + copy[source] + '</p><ul class="s-0WjlyL">' + cards + '</ul></section>';
}
