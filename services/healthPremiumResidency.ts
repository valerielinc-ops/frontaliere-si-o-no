import { assertDomesticHealthQuotes } from '../scripts/lib/domestic-health-premiums.mjs';

/** Premium selection for people resident outside Switzerland: never use canton prices. */
export type HealthPremiumAgeGroup = '0-18' | '19-25' | '26+';
export type HealthResidence = 'IT' | 'CH';
export interface EuHealthInsurer {
  id: string;
  name: string;
  website: string;
  premiums: Record<HealthPremiumAgeGroup, Record<'withAccident' | 'withoutAccident', Record<string, number>>>;
}
export interface EuHealthPremiums {
  schemaVersion: 1;
  year: number;
  fetchedAt: string;
  sourceUrl: string;
  residenceBasis: 'country';
  countries: Record<string, { insurers: Record<string, EuHealthInsurer> }>;
}
export function statutoryEuFranchise(age: HealthPremiumAgeGroup): number {
  return age === '0-18' ? 0 : 300;
}
export function euMonthlyPremium(insurer: EuHealthInsurer | undefined, age: HealthPremiumAgeGroup, withAccident: boolean): number | null {
  // K3 discounts depend on family composition; never silently apply them to every child.
  const amount = insurer?.premiums?.[age]?.[withAccident ? 'withAccident' : 'withoutAccident']?.[age === '0-18' ? 'K1' : 'ordinary'];
  return typeof amount === 'number' && Number.isFinite(amount) && amount > 0 ? amount : null;
}
export function isCurrentEuPremiumSnapshot(value: unknown, year: number): value is EuHealthPremiums {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<EuHealthPremiums>;
  if (data.schemaVersion !== 1 || data.year !== year || data.residenceBasis !== 'country'
    || typeof data.sourceUrl !== 'string' || typeof data.fetchedAt !== 'string'
    || !Number.isFinite(Date.parse(data.fetchedAt))) return false;
  const insurers = data.countries?.IT?.insurers;
  if (!insurers || typeof insurers !== 'object' || Array.isArray(insurers)) return false;
  const values = Object.values(insurers);
  return values.length > 0 && values.every(insurer => insurer && typeof insurer === 'object'
    && typeof insurer.id === 'string' && typeof insurer.name === 'string' && typeof insurer.website === 'string'
    && (['0-18', '19-25', '26+'] as const).every(age =>
      euMonthlyPremium(insurer, age, true) !== null && euMonthlyPremium(insurer, age, false) !== null));
}

export type DomesticAgeClass = 'KIN' | 'JUG' | 'ERW';
export type DomesticModelPremiums = Partial<Record<string, number>>;
export type DomesticProfileQuotes = Partial<Record<DomesticAgeClass,
  Partial<Record<'withAccident' | 'withoutAccident', Record<string, DomesticModelPremiums>>>>>;
export type DomesticHealthQuotes = Record<string, Record<string, Record<string, DomesticProfileQuotes>>>;
export const domesticAgeClass = (age: HealthPremiumAgeGroup): DomesticAgeClass =>
  age === '0-18' ? 'KIN' : age === '19-25' ? 'JUG' : 'ERW';

export function domesticMonthlyPremium(profile: DomesticProfileQuotes | undefined, age: HealthPremiumAgeGroup,
  withAccident: boolean, franchise: number, model: string): number | null {
  const premium = profile?.[domesticAgeClass(age)]?.[withAccident ? 'withAccident' : 'withoutAccident']?.[franchise]?.[model];
  return typeof premium === 'number' && Number.isFinite(premium) && premium > 0 ? premium : null;
}

export interface DomesticHealthPremiumsData {
 quotes?: DomesticHealthQuotes;
 sourceUrl?: string;
 fetchedAt: string;
 year: number;
 insurers: { id: string; name: string; website: string }[];
 communes: Record<string, { name: string; bfsNr: number; plz: string; region: number }[]>;
 premiums: Record<string, {
 type?: 'canton';
 canton: string;
 region: number | null;
 bfsNr?: number;
 insurers: Record<string, Record<string, number>>;
 }>;
 rankings: {
 cheapest: { municipality: string; canton: string; avgPremium: number; numInsurers: number }[];
 mostExpensive: { municipality: string; canton: string; avgPremium: number; numInsurers: number }[];
 };
}


/** Validate all domestic fields dereferenced by the UI before accepting a response. */
export function isCurrentDomesticPremiumSnapshot(value: unknown, year: number): value is DomesticHealthPremiumsData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Partial<DomesticHealthPremiumsData>;
  if (data.year !== year || typeof data.fetchedAt !== 'string' || !Number.isFinite(Date.parse(data.fetchedAt))) return false;
  if (!Array.isArray(data.insurers) || !data.insurers.length || !data.insurers.every(insurer => insurer
    && typeof insurer.id === 'string' && typeof insurer.name === 'string' && typeof insurer.website === 'string')) return false;
  if (!data.communes || typeof data.communes !== 'object' || Array.isArray(data.communes)
    || !Object.values(data.communes).every(communes => Array.isArray(communes) && communes.every(commune => commune
      && typeof commune.name === 'string' && typeof commune.plz === 'string'
      && Number.isInteger(commune.bfsNr) && Number.isInteger(commune.region)))) return false;
  if (!data.rankings || ![data.rankings.cheapest, data.rankings.mostExpensive].every(ranking => Array.isArray(ranking)
    && ranking.every(entry => entry && typeof entry.municipality === 'string' && typeof entry.canton === 'string'
      && Number.isFinite(entry.avgPremium) && Number.isInteger(entry.numInsurers)))) return false;
  try { assertDomesticHealthQuotes(data.quotes); } catch { return false; }
  return true;
}

export const EU_PREMIUM_YEAR_META = 'ft-eu-premium-year';
export const EU_PREMIUM_SOURCE = 'https://www.priminfo.admin.ch/it/versicherungen/eu_efta';
export const HEALTH_OPTION_SOURCE = 'https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera';

export function euComparisonYears(currentYear: number, pageYear?: number): number[] {
  return pageYear === undefined ? [currentYear, currentYear - 1] : [pageYear];
}

export function summarizeItalianAdultPremiums(snapshot: EuHealthPremiums) {
  const rows = [false, true].map(withAccident => {
    const premiums = Object.values(snapshot.countries.IT.insurers)
      .map(insurer => euMonthlyPremium(insurer, '26+', withAccident))
      .filter((amount): amount is number => amount !== null);
    return { withAccident, min: Math.min(...premiums), max: Math.max(...premiums) };
  });
  return { year: snapshot.year, rows };
}

export type ItalianAdultPremiumSummary = ReturnType<typeof summarizeItalianAdultPremiums>;

const EU_COMPARISON_COPY = {
  it: {
    seoTitle: 'Premi LAMal per frontalieri in Ticino',
    description: 'Confronta i premi LAMal ufficiali per residenti in Italia o Svizzera per anno, età e copertura infortuni. Vedi premi mensili e annui.',
    title: 'Assicurazione di base · residenti in Italia da 26 anni · franchigia CHF 300',
    accident: 'Infortuni', without: 'Senza', with: 'Con', monthly: 'CHF/mese', annual: 'CHF/anno',
    historical: 'Dati storici', unavailable: 'Premi interattivi non disponibili per questo anno.',
    breakevenPending: 'Il confronto LAMal–SSN per l’anno corrente sarà disponibile con i premi di quest’anno.',
    option: 'Chi ha diritto all’opzione può chiedere l’esenzione al Cantone di lavoro entro tre mesi dall’inizio dell’attività. L’iscrizione al SSN da sola non vale come opzione.',
    source: 'Dati UFSP / Priminfo', optionLink: 'Diritto di opzione (UFSP)',
  },
  en: {
    seoTitle: 'LAMal premiums for cross-border workers in Ticino',
    description: 'Compare official LAMal premiums for residents of Italy or Switzerland by year, age group and accident cover. See monthly and annual costs.',
    title: 'Basic insurance · residents of Italy aged 26+ · CHF 300 deductible',
    accident: 'Accident cover', without: 'Without', with: 'With', monthly: 'CHF/month', annual: 'CHF/year',
    historical: 'Historical data', unavailable: 'Interactive premiums are unavailable for this year.',
    breakevenPending: 'The current-year LAMal–SSN comparison will be available when this year’s premiums are available.',
    option: 'Eligible workers can apply for exemption in their canton of employment within three months of starting work. Italian health service enrolment alone does not exercise this right.',
    source: 'FOPH / Priminfo data', optionLink: 'Right of option (FOPH)',
  },
  de: {
    seoTitle: 'KVG-Prämien für Grenzgänger im Tessin',
    description: 'Vergleiche die amtlichen KVG-Prämien für Wohnsitz in Italien oder der Schweiz nach Jahr, Alter und Unfalldeckung. Mit Monats- und Jahresbeträgen.',
    title: 'Grundversicherung · Wohnsitz in Italien, ab 26 Jahren · CHF 300 Franchise',
    accident: 'Unfalldeckung', without: 'Ohne', with: 'Mit', monthly: 'CHF/Monat', annual: 'CHF/Jahr',
    historical: 'Historische Daten', unavailable: 'Interaktive Prämien sind für dieses Jahr nicht verfügbar.',
    breakevenPending: 'Der KVG–SSN-Vergleich für das laufende Jahr ist verfügbar, sobald die diesjährigen Prämien vorliegen.',
    option: 'Berechtigte können beim Arbeitskanton innert drei Monaten nach Arbeitsbeginn ein Befreiungsgesuch stellen. Die Anmeldung beim italienischen Gesundheitsdienst allein gilt nicht als Ausübung des Optionsrechts.',
    source: 'Daten BAG / Priminfo', optionLink: 'Optionsrecht (BAG)',
  },
  fr: {
    seoTitle: 'Primes LAMal pour les frontaliers au Tessin',
    description: 'Comparez les primes LAMal officielles pour les résidents en Italie ou en Suisse, par année, âge et couverture accidents. Montants mensuels et annuels.',
    title: 'Assurance de base · résidence en Italie, dès 26 ans · franchise CHF 300',
    accident: 'Couverture accidents', without: 'Sans', with: 'Avec', monthly: 'CHF/mois', annual: 'CHF/an',
    historical: 'Données historiques', unavailable: 'Les primes interactives sont indisponibles pour cette année.',
    breakevenPending: 'La comparaison LAMal–SSN pour l’année en cours sera disponible avec les primes de cette année.',
    option: 'Les personnes éligibles peuvent demander une exemption au canton de travail dans les trois mois suivant le début du contrat. L’inscription au service de santé italien ne suffit pas à exercer ce droit.',
    source: 'Données OFSP / Priminfo', optionLink: 'Droit d’option (OFSP)',
  },
};

export function italianPremiumCopy(locale: string) {
  return locale === 'en' || locale === 'de' || locale === 'fr' ? EU_COMPARISON_COPY[locale] : EU_COMPARISON_COPY.it;
}

export function italianPremiumRange(min: number, max: number, locale: string, months = 1): string {
  const format = new Intl.NumberFormat(locale || 'it', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${format.format(min * months)}–${format.format(max * months)}`;
}
