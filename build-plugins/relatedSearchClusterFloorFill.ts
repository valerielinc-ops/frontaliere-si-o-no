import type { CandidateEntry } from './relatedSearchClustersData';
import type { Locale } from '../services/i18n';
import type { SectorHubKey } from './shared/jobSectorPaths';

// Keep this previously searched URL in the build even when the title audit
// produces only other word orders. Live matching and demand still decide SEO.
const CARE_ASSISTANT_SLUG = 'ricerca-assistente-di-cura-offerte-di-lavoro';
export const RELATED_SEARCH_CLUSTER_FLOOR_FILL_SEEDS: readonly CandidateEntry[] = [{
  locale: 'it',
  slug: CARE_ASSISTANT_SLUG,
  sampleTerms: ['Assistente di cura'],
  jobCount: 0,
  editorialCollision: null,
}];

const FLOOR_FILL_SECTOR_BY_CLUSTER: Readonly<Record<string, SectorHubKey>> = {
  'it::ricerca-offerte-lavoro-insegnante-italiano-e-h-d': 'educatori',
  'it::ricerca-segretaria-legale-e-notarile-lugano': 'avvocati',
  'it::ricerca-offerte-lavoro-gioielleria-alta-gioielleria': 'orologeria',
  'it::ricerca-tecnico-biomedico-50': 'farmaceutica',
  'it::ricerca-biblioteche-lugano': 'scuola',
  'it::ricerca-massaggiatrice-medica-massaggiatore-medico': 'fisioterapisti',
  [`it::${CARE_ASSISTANT_SLUG}`]: 'oss',
  'it::ricerca-junior-legale-lugano': 'avvocati',
  'it::ricerca-knx': 'elettricisti',
  'it::ricerca-offerte-lavoro-meccanico-di-mezzi-pesanti': 'meccanici',
  'it::ricerca-offerte-lavoro-tecnico-di-laboratorio-biomedico-in-microbiologia': 'farmaceutica',
  'it::ricerca-educatore-educatrice-per-l-infanzia-come-supplente': 'educatori',
  'it::ricerca-concorso-generale-2026-educatori-lugano': 'educatori',
  'it::ricerca-direttore-amminsitrativo-e-finanziario-cfo-ticino': 'contabili',
  'it::ricerca-offerte-lavoro-medico-oncologo-oncologa-50': 'medici',
  'it::ricerca-group-financial-controller': 'contabili',
  'it::ricerca-insegnante-disegno-e-pittura-f-m-d': 'educatori',
  'it::ricerca-responsabile-acquisti-paese-svizzera': 'logistica',
  'it::ricerca-coordinatore-assistenziale-60': 'oss',
  'it::ricerca-fabbro-saldatore-metalcostruttore': 'edilizia',
  'it::ricerca-fisioterapista-presso-il-settore-anziani': 'fisioterapisti',
  'it::ricerca-terapeuta-della-musica-f-m-d': 'educatori',
  'it::ricerca-offerte-lavoro-progettista-tecnico-rvcs-m-f-x': 'ingegneri',
  'en::search-radiology-specialist-in-breast-imaging': 'medici',
  'it::ricerca-offerte-lavoro-addetto-alla-depurazione-delle-acque': 'industria',
  'it::ricerca-senior-oracle-database-administrator-dba': 'informatica',
  'it::ricerca-visual-merchandiser-trainer-ticino': 'vendite',
  'it::ricerca-offerte-lavoro-tirocinanti-in-centri-diurni': 'oss',
  'it::ricerca-offerte-lavoro-medico-specializzando-in-chirurgia-ortopedica-100': 'medici',
  'it::ricerca-reclutamento-hr-specialist': 'risorse-umane',
  'it::ricerca-offerte-lavoro-formazione-ingegneria-ambientale': 'ingegneri',
  'it::ricerca-tecnico-a-multimediale-100': 'tecnici',
  'it::ricerca-tecnico-audio-video-tutti': 'media',
  'it::ricerca-autista-addetto-alla-distribuzione-lugano': 'autisti',
  'it::ricerca-collaboratore-trice-telemarketing-ticino': 'marketing',
};

export const RELATED_SEARCH_CLUSTER_FLOOR_FILL_MIN_JOBS = 5;

export function getRelatedSearchClusterFloorFillSector(
  locale: Locale,
  slug: string,
): SectorHubKey | null {
  return FLOOR_FILL_SECTOR_BY_CLUSTER[`${locale}::${slug}`] ?? null;
}

export function getRelatedSearchClusterFloorFillEntries(): ReadonlyArray<readonly [string, SectorHubKey]> {
  return Object.entries(FLOOR_FILL_SECTOR_BY_CLUSTER);
}
