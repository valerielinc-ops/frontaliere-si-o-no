/**
 * Labels and lookups over the generated BFS wage medians
 * (./lseWages.generated.ts). The BFS publishes medians for the seven
 * Grossregionen, not for single cantons: every page that prints one of these
 * figures names the region and its cantons with regionLabel().
 */
import { LSE_WAGES, type LseCell } from './lseWages.generated';
import { CANTON_TO_GROSSREGION, type Grossregion } from './cantonSalaryIndex';
import { getCantonDisplayName } from './cantonDisplay';

export { LSE_WAGES };
export type LseLocale = 'it' | 'en' | 'de' | 'fr';
export type LseRegionKey = Grossregion | 'switzerland';

/**
 * The two cubes on the BFS portal, in French for French pages. Checked on
 * 24.12.2026: the portal lists them in German and French only, not in it/en.
 */
export function lseSourceUrl(locale: LseLocale): { sectors: string; positions: string } {
  const portal = locale === 'fr'
    ? 'https://www.pxweb.bfs.admin.ch/pxweb/fr' // locale-segment-ok: portale esterno UST, tabella pubblicata in francese
    : 'https://www.pxweb.bfs.admin.ch/pxweb/de'; // locale-segment-ok: portale esterno UST, cubo pubblicato in tedesco
  return { sectors: `${portal}/${LSE_WAGES.sectorCube}/`, positions: `${portal}/${LSE_WAGES.positionCube}/` };
}

const REGION_NAMES: Record<Grossregion, Record<LseLocale, string>> = {
  lemanique: { it: 'Regione del Lemano', en: 'Lake Geneva region', de: 'Genferseeregion', fr: 'Région lémanique' },
  mittelland: { it: 'Espace Mittelland', en: 'Espace Mittelland', de: 'Espace Mittelland', fr: 'Espace Mittelland' },
  nordwest: { it: 'Svizzera nordoccidentale', en: 'Northwestern Switzerland', de: 'Nordwestschweiz', fr: 'Suisse du Nord-Ouest' },
  zurich: { it: 'Zurigo', en: 'Zurich', de: 'Zürich', fr: 'Zurich' },
  ostschweiz: { it: 'Svizzera orientale', en: 'Eastern Switzerland', de: 'Ostschweiz', fr: 'Suisse orientale' },
  zentral: { it: 'Svizzera centrale', en: 'Central Switzerland', de: 'Zentralschweiz', fr: 'Suisse centrale' },
  ticino: { it: 'Ticino', en: 'Ticino', de: 'Tessin', fr: 'Tessin' },
};

/** Half-cantons share one name in this site's URL groups. */
const CANTON_GROUP: Record<string, string> = { AI: 'APPENZELLO', AR: 'APPENZELLO', BS: 'BASILEA', BL: 'BASILEA' };

export function regionName(region: Grossregion, locale: LseLocale): string {
  return REGION_NAMES[region][locale];
}

export function regionCantons(region: Grossregion, locale: LseLocale): string[] {
  const keys = Object.entries(CANTON_TO_GROSSREGION)
    .filter(([, r]) => r === region)
    .map(([code]) => CANTON_GROUP[code] ?? code);
  return [...new Set(keys)].map((key) => getCantonDisplayName(key, locale));
}

/** «Regione del Lemano: Ginevra, Vaud, Vallese». */
export function regionLabel(region: Grossregion, locale: LseLocale): string {
  const colon = locale === 'fr' ? ' : ' : ': ';
  return `${regionName(region, locale)}${colon}${regionCantons(region, locale).join(', ')}`;
}

export function isSingleCantonRegion(region: Grossregion): boolean {
  return regionCantons(region, 'it').length === 1;
}

/** NOGA 2008 divisions shown on the salary pages (cube 201). */
export const DIVISION_LABELS: Record<string, Record<LseLocale, string>> = {
  '10': { it: 'Industria alimentare', en: 'Food manufacturing', de: 'Nahrungsmittelindustrie', fr: 'Industrie alimentaire' },
  '21': { it: 'Industria farmaceutica', en: 'Pharmaceuticals', de: 'Pharmaindustrie', fr: 'Industrie pharmaceutique' },
  '25': { it: 'Prodotti in metallo', en: 'Metal products', de: 'Metallerzeugnisse', fr: 'Produits métalliques' },
  '26': { it: 'Elettronica, ottica e orologi', en: 'Electronics, optics and watches', de: 'Elektronik, Optik, Uhren', fr: 'Électronique, optique, horlogerie' },
  '28': { it: 'Macchinari', en: 'Machinery', de: 'Maschinenbau', fr: 'Machines' },
  '41': { it: 'Costruzione di edifici', en: 'Building construction', de: 'Hochbau', fr: 'Construction de bâtiments' },
  '43': { it: 'Impianti e finiture edili', en: 'Specialised construction', de: 'Ausbaugewerbe', fr: 'Second œuvre' },
  '46': { it: 'Commercio all’ingrosso', en: 'Wholesale trade', de: 'Grosshandel', fr: 'Commerce de gros' },
  '47': { it: 'Commercio al dettaglio', en: 'Retail trade', de: 'Detailhandel', fr: 'Commerce de détail' },
  '49': { it: 'Trasporti terrestri', en: 'Land transport', de: 'Landverkehr', fr: 'Transports terrestres' },
  '55': { it: 'Alberghi e alloggio', en: 'Accommodation', de: 'Beherbergung', fr: 'Hébergement' },
  '56': { it: 'Ristorazione', en: 'Food and beverage service', de: 'Gastronomie', fr: 'Restauration' },
  '62': { it: 'Informatica (servizi IT)', en: 'IT services', de: 'IT-Dienstleistungen', fr: 'Services informatiques' },
  '64': { it: 'Banche e servizi finanziari', en: 'Banking and financial services', de: 'Finanzdienstleistungen', fr: 'Services financiers' },
  '65': { it: 'Assicurazioni', en: 'Insurance', de: 'Versicherungen', fr: 'Assurances' },
  '71': { it: 'Studi di architettura e ingegneria', en: 'Architecture and engineering', de: 'Architektur- und Ingenieurbüros', fr: 'Architecture et ingénierie' },
  '84': { it: 'Amministrazione pubblica', en: 'Public administration', de: 'Öffentliche Verwaltung', fr: 'Administration publique' },
  '85': { it: 'Istruzione', en: 'Education', de: 'Erziehung und Unterricht', fr: 'Enseignement' },
  '86': { it: 'Sanità', en: 'Human health', de: 'Gesundheitswesen', fr: 'Santé' },
  '87': { it: 'Case di cura e per anziani', en: 'Residential care', de: 'Heime', fr: 'Hébergement médico-social' },
};

/** Professional positions of cube 203, highest first. */
export const POSITION_ORDER = ['0', '3', '4', '5'] as const;
export const POSITION_LABELS: Record<(typeof POSITION_ORDER)[number], Record<LseLocale, string>> = {
  '0': { it: 'Quadro superiore e medio', en: 'Upper and middle management', de: 'Oberes und mittleres Kader', fr: 'Cadre supérieur et moyen' },
  '3': { it: 'Quadro inferiore', en: 'Lower management', de: 'Unteres Kader', fr: 'Cadre inférieur' },
  '4': { it: 'Responsabile dell’esecuzione dei lavori', en: 'Supervising the execution of work', de: 'Verantwortlich für die Ausführung der Arbeiten', fr: 'Responsable de l’exécution des travaux' },
  '5': { it: 'Senza funzione di quadro', en: 'No management function', de: 'Ohne Kaderfunktion', fr: 'Sans fonction de cadre' },
};

/** Published sector medians of a region, highest first. */
export function sectorMedians(region: LseRegionKey): Array<[code: string, cell: LseCell]> {
  return Object.entries(LSE_WAGES.regions[region].sectors).sort((a, b) => b[1].chf - a[1].chf);
}

export function positionMedians(region: LseRegionKey): Array<[code: (typeof POSITION_ORDER)[number], cell: LseCell]> {
  const published = LSE_WAGES.regions[region].positions;
  return POSITION_ORDER.filter((code) => published[code]).map((code) => [code, published[code]]);
}
