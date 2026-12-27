/**
 * Copy of the per-canton plate-auction pages, shared by the static first paint
 * (build-plugins/plateAuctionsPagesPlugin.ts) and the hydrated page
 * (components/pages/PlateAuctionsPage.tsx). The hydrated page replaces the
 * static one as soon as the feed answers: whatever is written only in the
 * plugin disappears for the reader.
 */
import { buildPlateAuctionPath, PLATE_AUCTION_INDEX_PAGE_SIZE } from './paths';
import type { PlateVehicleType } from './types';
import { ticinoSchedule } from './ticinoSchedule';
import { cantonPlacePhrase } from '../cantonList';
import { escapeForBudget, normalizeShellTitle, TITLE_MAX_CHARS } from '../../build-plugins/shared/titleSuffix';

export type PlateCantonLocale = 'it' | 'en' | 'de' | 'fr';

/** French typography: the typographic apostrophe also costs one character in a `<title>`, not five. */
const typographic = (value: string): string => value.replace(/'/g, '’');

/** «au Tessin», «dans le canton de Vaud», «im Tessin»: the rule lives in cantonList. */
const place = (canton: string, locale: PlateCantonLocale): string => typographic(cantonPlacePhrase(canton, locale));

/** First candidate within the title budget, measured as the shell measures it. */
function fitTitle(candidates: string[]): string {
  return candidates.find((candidate) => escapeForBudget(candidate).length <= TITLE_MAX_CHARS) ?? candidates[candidates.length - 1];
}

const PAGE_LABEL: Record<PlateCantonLocale, string> = { it: 'Pagina', en: 'Page', de: 'Seite', fr: 'Page' };

export function plateCantonTitle(locale: PlateCantonLocale, canton: string): string {
  if (locale === 'en') return `${canton} plate auction`;
  if (locale === 'de') return fitTitle([`Kontrollschildauktion ${place(canton, 'de')}`, `Kontrollschildauktion ${canton}`]);
  if (locale === 'fr') return fitTitle([`Enchères de plaques ${place(canton, 'fr')}`, `Enchères de plaques : ${canton}`]);
  return `Asta targhe ${canton}`;
}

export function plateCantonPagedTitle(locale: PlateCantonLocale, canton: string, page: number): string {
  const title = plateCantonTitle(locale, canton);
  const suffix = ` — ${PAGE_LABEL[locale]} ${page}`;
  // The longest names drop the preposition rather than the page number, so two pages never share a title.
  const compact = locale === 'de' ? `Kontrollschildauktion ${canton}` : locale === 'fr' ? `Enchères de plaques : ${canton}` : title;
  return fitTitle([`${title}${suffix}`, `${compact}${suffix}`, title]);
}

const HEADING_TAIL: Record<PlateCantonLocale, string> = {
  it: 'stato e sito ufficiale',
  en: 'status and official site',
  de: 'Stand und offizielle Seite',
  fr: 'état et site officiel',
};

/** Visible H1 of a canton page, distinct from its `<title>`; same text before and after the app loads. */
export function plateCantonHeading(locale: PlateCantonLocale, canton: string, page?: number): string {
  const heading = `${plateCantonTitle(locale, canton)} — ${HEADING_TAIL[locale]}`;
  return page ? `${heading} — ${PAGE_LABEL[locale]} ${page}` : heading;
}

export const PLATE_HUB_HEADING: Record<PlateCantonLocale, string> = {
  it: 'Aste targhe svizzere per cantone',
  en: 'Swiss plate auctions by canton',
  de: 'Schweizer Kontrollschildauktionen nach Kanton',
  fr: 'Ventes aux enchères de plaques suisses par canton',
};

const RANKINGS_HEADING: Record<PlateCantonLocale, string> = {
  it: 'Classifiche delle aste targhe: risultati verificati',
  en: 'Plate auction rankings: verified results',
  de: 'Ranglisten der Kontrollschildauktionen: verifizierte Ergebnisse',
  fr: 'Classements des enchères de plaques : résultats vérifiés',
};

const DIRECTORY_HEADING: Record<PlateCantonLocale, (canton: string) => string> = {
  it: (canton) => `Aste targhe svizzere: ${canton} — Altre aste pubblicate`,
  en: (canton) => `Swiss plate auctions: ${canton} — More published auctions`,
  de: (canton) => `Schweizer Kontrollschildauktionen: ${canton} — Weitere veröffentlichte Auktionen`,
  fr: (canton) => `Ventes aux enchères de plaques suisses: ${canton} — Autres enchères publiées`,
};

const DETAIL_HEADING: Record<PlateCantonLocale, (plate: string, canton: string) => string> = {
  it: (plate, canton) => `Targa ${plate} — ${canton}: prezzo e scadenza d’asta`,
  en: (plate, canton) => `${plate} plate — ${canton}: auction price and closing time`,
  de: (plate, canton) => `Kontrollschild ${plate} — ${canton}: Preis und Auktionsende`,
  fr: (plate, canton) => `Plaque ${plate} — ${canton} : prix et fin d’enchère`,
};

/** Visible H1 of the rankings, catalogue and single-plate pages: one string for both renders. */
export const plateRankingsHeading = (locale: PlateCantonLocale): string => RANKINGS_HEADING[locale];
export const plateDirectoryHeading = (locale: PlateCantonLocale, canton: string): string => DIRECTORY_HEADING[locale](canton);
export const plateDetailHeading = (locale: PlateCantonLocale, plate: string, canton: string): string => DETAIL_HEADING[locale](plate, canton);

/** `document.title` of the app: the same brand rule the static `<title>` goes through. */
export const plateDocumentTitle = (title: string): string => normalizeShellTitle(title);

/** First candidate of 120-150 characters; long canton names take a shorter sentence. */
function fitDescription(candidates: string[]): string {
  return candidates.find((candidate) => candidate.length >= 120 && candidate.length <= 150) ?? candidates[candidates.length - 1];
}

/**
 * Meta description, 120-150 characters for every canton name. A canton without
 * a verified public source must not promise prices.
 */
export function plateCantonDescription(locale: PlateCantonLocale, canton: string, hasRows: boolean, page?: number): string {
  const title = plateCantonTitle(locale, canton);
  if (page) {
    return fitDescription({
      it: [
        `${title}, pagina ${page}: le targhe del catalogo rilevato, ognuna con la sua scheda per stato, ultimo prezzo letto e scadenza.`,
        `${title}, pagina ${page}: targhe del catalogo rilevato, con scheda per stato, ultimo prezzo letto e scadenza.`,
      ],
      en: [
        `${title}, page ${page}: plates from the recorded catalogue, each with a page for status, last price read and closing date.`,
        `${title}, page ${page}: recorded plates, each with status, last price read and closing date.`,
      ],
      de: [
        `${title}, Seite ${page}: Schilder aus dem erfassten Katalog, je mit Seite zu Status, letztem Preis und Frist.`,
        `${title}, Seite ${page}: erfasste Schilder, jeweils mit Status, zuletzt gelesenem Preis und Frist.`,
        `${title}, Seite ${page}: erfasste Schilder mit Status, Preis und Frist.`,
      ],
      fr: [
        `${title}, page ${page} : les plaques du catalogue relevé, chacune avec sa fiche (statut, dernier prix lu, échéance).`,
        `${title}, page ${page} : les plaques relevées, avec statut, dernier prix lu et échéance.`,
        `${title}, page ${page} : plaques relevées, statut, prix et échéance.`,
      ],
    }[locale]);
  }
  if (!hasRows) {
    return fitDescription({
      it: [`${title}: che cosa sappiamo della fonte d’asta del cantone, lo stato della copertura e il collegamento al sito ufficiale.`],
      en: [`${title}: what we know about the canton’s auction source, the coverage status and the link to the official website.`],
      de: [
        `${title}: was wir über die Auktionsquelle des Kantons wissen, Stand der Abdeckung und Link zur offiziellen Seite.`,
        `${title}: was wir über die Auktionsquelle des Kantons wissen, mit Link zur offiziellen Seite.`,
        `${title}: Stand der Auktionsquelle des Kantons und Link zur offiziellen Seite.`,
      ],
      fr: [
        `${title} : ce que nous savons de la source du canton, l’état de la couverture et le lien vers le site officiel.`,
        `${title} : la source du canton, l’état de la couverture et le lien vers le site officiel.`,
        `${title} : état de la source du canton et lien vers le site officiel.`,
      ],
    }[locale]);
  }
  return fitDescription({
    it: [`${title}: prezzi delle offerte, scadenze e catalogo delle targhe rilevate, con il link al sito d’asta ufficiale del cantone.`],
    en: [`${title}: bid prices, closing dates and the catalogue of plates we recorded, with a link to the official cantonal site.`],
    de: [
      `${title}: Gebote, Fristen und der Katalog der erfassten Schilder, mit Link zur offiziellen Auktionsseite.`,
      `${title}: Gebote, Fristen, erfasste Schilder und Link zur offiziellen Seite.`,
    ],
    fr: [
      `${title} : offres, échéances et catalogue des plaques relevées, avec le lien vers le site officiel du canton.`,
      `${title} : offres, échéances, catalogue des plaques relevées et lien vers le site officiel.`,
      `${title} : offres, échéances, plaques relevées et site officiel.`,
    ],
  }[locale]);
}

export interface PlatePriceRow {
  currentBidChf?: number;
  startingPriceChf?: number;
  finalPriceChf?: number;
  bidCount?: number;
}

export interface PlateSnapshotRow extends PlatePriceRow {
  sourceKey?: string;
  platePrefix?: string;
  normalizedPlate: string;
  vehicleType?: PlateVehicleType;
  dataConfidence?: string;
  auctionStatus: string;
  endsAt?: string;
  closedAt?: string;
  listingType?: string;
  sourceFetchedAt?: string;
}

const isOpen = (row: PlateSnapshotRow, now: number): boolean => ['active', 'upcoming'].includes(row.auctionStatus)
  && (!row.endsAt || !Number.isFinite(Date.parse(row.endsAt)) || Date.parse(row.endsAt) > now);

/**
 * The auctions of a canton, one per plate and vehicle, split into open and
 * closed. The static page and the app summarise exactly these rows.
 */
export function plateCantonRows<Row extends PlateSnapshotRow>(auctions: readonly Row[], history: readonly Row[], code: string, now = Date.now()): { current: Row[]; past: Row[] } {
  const byPlate = new Map<string, Row>();
  const newestFirst = [...history].sort((left, right) => String(right.sourceFetchedAt || '').localeCompare(String(left.sourceFetchedAt || '')));
  for (const row of [...auctions, ...newestFirst]) {
    if (row.dataConfidence === 'conflicting' || (row.sourceKey !== code && row.platePrefix !== code)) continue;
    const key = `${row.vehicleType || 'car'}:${row.normalizedPlate}`;
    if (!byPlate.has(key)) byPlate.set(key, row);
  }
  const rows = [...byPlate.values()];
  return { current: rows.filter((row) => isOpen(row, now)), past: rows.filter((row) => !isOpen(row, now)) };
}

export interface PlatePriceRange {
  count: number;
  min: number;
  max: number;
  median: number;
}

const positive = (...values: Array<number | undefined>): number | undefined =>
  values.find((value) => typeof value === 'number' && Number.isFinite(value) && value > 0);

/** The offer (or final price) read; with no bid, the site's current figure is not an offer. */
const offerOf = (row: PlatePriceRow): number | undefined =>
  positive(row.finalPriceChf, row.bidCount === 0 ? undefined : row.currentBidChf);

/** The starting price of a row nobody has bid on. */
const startOf = (row: PlatePriceRow): number | undefined =>
  offerOf(row) === undefined ? positive(row.startingPriceChf, row.currentBidChf) : undefined;

function rangeOf(values: Array<number | undefined>): PlatePriceRange | null {
  const prices = values.filter((price): price is number => price !== undefined).sort((left, right) => left - right);
  if (prices.length === 0) return null;
  const middle = Math.floor(prices.length / 2);
  const median = prices.length % 2 ? prices[middle] : Math.round((prices[middle - 1] + prices[middle]) / 2);
  return { count: prices.length, min: prices[0], max: prices[prices.length - 1], median };
}

/** Range of the offers actually read; rows without one are left out. */
export function platePriceRange(rows: readonly PlatePriceRow[]): PlatePriceRange | null {
  return rangeOf(rows.map(offerOf));
}

export interface PlateSummaryInput {
  locale: PlateCantonLocale;
  /** Auctions still open. */
  current: readonly PlatePriceRow[];
  /** Rows of the canton that are no longer open. */
  past: readonly PlatePriceRow[];
  /** Source state of the snapshot: a source that stopped answering is said so. */
  source?: { status?: string; lastSuccessAt?: string };
}

const INTL_LOCALE: Record<PlateCantonLocale, string> = { it: 'it-CH', en: 'en-CH', de: 'de-CH', fr: 'fr-CH' };

function chf(value: number, locale: PlateCantonLocale): string {
  return new Intl.NumberFormat(INTL_LOCALE[locale], { style: 'currency', currency: 'CHF', maximumFractionDigits: 0 }).format(value);
}

function day(value: string, locale: PlateCantonLocale): string {
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], { dateStyle: 'medium', timeZone: 'Europe/Zurich' }).format(new Date(value));
}

export const PLATE_READING_COPY = {
  it: { other: 'Altre aste pubblicate', price: 'Ultimo prezzo letto', closed: 'Chiusura', next: 'Prossima asta', pending: 'non ancora annunciata', checked: 'Verifica del' },
  en: { other: 'More published auctions', price: 'Last price read', closed: 'Closing date', next: 'Next auction', pending: 'not yet announced', checked: 'Checked on' },
  de: { other: 'Weitere veröffentlichte Auktionen', price: 'Zuletzt erfasster Preis', closed: 'Auktionsende', next: 'Nächste Auktion', pending: 'noch nicht angekündigt', checked: 'Geprüft am' },
  fr: { other: 'Autres enchères publiées', price: 'Dernier prix relevé', closed: 'Clôture', next: 'Prochaine enchère', pending: 'pas encore annoncée', checked: 'Vérifié le' },
};

export const CANTON_INDEX_MAX_ROWS = 24;

export function otherPlateAuctions(
  rows: readonly PlateSnapshotRow[], listedRows: readonly PlateSnapshotRow[], locale: PlateCantonLocale,
) {
  const path = (row: PlateSnapshotRow) => buildPlateAuctionPath({
    locale, view: 'detail', canton: row.sourceKey || row.platePrefix, plate: row.normalizedPlate, vehicleType: row.vehicleType,
  });
  const seen = new Set(listedRows.map(path));
  const result = [];
  for (const row of rows) {
    if (result.length >= PLATE_AUCTION_INDEX_PAGE_SIZE) break;
    if (row.dataConfidence === 'conflicting' || !row.normalizedPlate) continue;
    const href = path(row);
    if (seen.has(href)) continue;
    seen.add(href);
    result.push({ href, plate: row.normalizedPlate, reading: plateAuctionReading(row, locale) });
  }
  return result;
}

export function plateAuctionReading(row: PlateSnapshotRow, locale: PlateCantonLocale): string {
  if ((row.listingType && row.listingType !== 'auction') || !['closed', 'sold', 'unsold'].includes(row.auctionStatus)) return '';
  const copy = PLATE_READING_COPY[locale];
  const price = offerOf(row);
  const closing = [row.closedAt, row.endsAt].find((value) => value && Number.isFinite(Date.parse(value)));
  return [
    price === undefined ? '' : `${copy.price} ${chf(price, locale)}`,
    closing ? `${copy.closed} ${day(closing, locale)}` : '',
  ].filter(Boolean).join(' · ');
}

const swissDay = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Europe/Zurich' });

export function ticinoNextAuction(locale: PlateCantonLocale, now = new Date(), schedule = ticinoSchedule) {
  const copy = PLATE_READING_COPY[locale];
  const { date, url, verifiedOn } = schedule;
  return {
    label: `${copy.next}: `,
    status: date && Number.isFinite(Date.parse(date)) && date >= swissDay.format(now) ? day(date, locale) : copy.pending,
    url,
    checked: `${copy.checked} ${day(verifiedOn, locale)}`,
  };
}

/** Sentences of the price summary; empty when nothing was read for the canton. */
export function platePriceSummary({ locale, current, past, source }: PlateSummaryInput): string[] {
  const sentences: string[] = [];
  const range = (from: number, to: number) => ({ from: chf(from, locale), to: chf(to, locale) });
  const offers = platePriceRange(current);
  if (offers) {
    const { from, to } = range(offers.min, offers.max);
    sentences.push({
      it: `Aste in corso con un prezzo: ${offers.count}. Offerte da ${from} a ${to}, valore mediano ${chf(offers.median, locale)}.`,
      en: `Open auctions with a price: ${offers.count}. Bids from ${from} to ${to}, median ${chf(offers.median, locale)}.`,
      de: `Laufende Auktionen mit Preis: ${offers.count}. Gebote von ${from} bis ${to}, Median ${chf(offers.median, locale)}.`,
      fr: `Enchères en cours avec un prix : ${offers.count}. Offres de ${from} à ${to}, médiane ${chf(offers.median, locale)}.`,
    }[locale]);
  }
  const starts = rangeOf(current.map(startOf));
  if (starts) {
    const { from, to } = range(starts.min, starts.max);
    sentences.push({
      it: `Aste in corso ancora senza offerte: ${starts.count}, con prezzo di partenza da ${from} a ${to}.`,
      en: `Open auctions with no bid yet: ${starts.count}, with a starting price from ${from} to ${to}.`,
      de: `Laufende Auktionen noch ohne Gebot: ${starts.count}, mit Startpreis von ${from} bis ${to}.`,
      fr: `Enchères en cours encore sans offre : ${starts.count}, avec une mise à prix de ${from} à ${to}.`,
    }[locale]);
  }
  const unpriced = current.length - (offers?.count ?? 0) - (starts?.count ?? 0);
  if (unpriced > 0) {
    sentences.push({
      it: `Aste in corso di cui non abbiamo il prezzo: ${unpriced}.`,
      en: `Open auctions for which we have no price: ${unpriced}.`,
      de: `Laufende Auktionen, deren Preis uns fehlt: ${unpriced}.`,
      fr: `Enchères en cours dont le prix nous manque : ${unpriced}.`,
    }[locale]);
  }
  const closed = current.length === 0 ? platePriceRange(past) : null;
  if (closed) {
    const { from, to } = range(closed.min, closed.max);
    sentences.push({
      it: `Non abbiamo aste in corso rilevate. Targhe delle aste passate con un prezzo: ${closed.count}, da ${from} a ${to}, valore mediano ${chf(closed.median, locale)}. È l’ultimo prezzo letto, non per forza quello di aggiudicazione.`,
      en: `We have no open auction on record. Plates from past auctions with a price: ${closed.count}, from ${from} to ${to}, median ${chf(closed.median, locale)}. This is the last price read, not necessarily the final sale price.`,
      de: `Wir haben keine laufende Auktion erfasst. Schilder aus früheren Auktionen mit Preis: ${closed.count}, von ${from} bis ${to}, Median ${chf(closed.median, locale)}. Das ist der zuletzt gelesene Preis, nicht zwingend der Zuschlagspreis.`,
      fr: `Aucune enchère en cours dans nos relevés. Plaques d’enchères passées avec un prix : ${closed.count}, de ${from} à ${to}, médiane ${chf(closed.median, locale)}. Il s’agit du dernier prix lu, pas forcément du prix d’adjudication.`,
    }[locale]);
  }
  // Only a verified source that stopped answering has a last reading to date.
  if (source?.status === 'degraded') {
    const read = source.lastSuccessAt && !Number.isNaN(Date.parse(source.lastSuccessAt)) ? day(source.lastSuccessAt, locale) : '';
    sentences.push(read ? {
      it: `L’ultima lettura riuscita del sito d’asta è del ${read}: per le aste di oggi controlla il sito ufficiale.`,
      en: `The auction website was last read successfully on ${read}: check the official site for today’s auctions.`,
      de: `Die Auktionsseite wurde zuletzt am ${read} erfolgreich gelesen: Die heutigen Auktionen finden Sie auf der offiziellen Seite.`,
      fr: `La dernière lecture réussie du site d’enchères date du ${read} : pour les enchères du jour, consultez le site officiel.`,
    }[locale] : {
      it: 'La data dell’ultima lettura riuscita del sito d’asta non è nota: per le aste di oggi controlla il sito ufficiale.',
      en: 'The date of the last successful reading of the auction website is not known: check the official site for today’s auctions.',
      de: 'Wann die Auktionsseite zuletzt erfolgreich gelesen wurde, ist nicht bekannt: Die heutigen Auktionen finden Sie auf der offiziellen Seite.',
      fr: 'La date de la dernière lecture réussie du site d’enchères n’est pas connue : pour les enchères du jour, consultez le site officiel.',
    }[locale]);
  }
  return sentences;
}

export const TICINO_PLATE_COPY: Record<PlateCantonLocale, { heading: string; cantonName: string; official: string }> = {
  it: { heading: 'Targhe Ticino: l’asta ufficiale del cantone', cantonName: 'Ticino', official: 'Sito d’asta ufficiale del Cantone Ticino' },
  en: { heading: 'Ticino plates: the official cantonal auction', cantonName: 'Ticino', official: 'Official auction website of the Canton of Ticino' },
  de: { heading: 'Kontrollschilder Tessin: die offizielle Auktion des Kantons', cantonName: 'Tessin', official: 'Offizielle Auktionsseite des Kantons Tessin' },
  fr: { heading: 'Plaques du Tessin : l’enchère officielle du canton', cantonName: 'Tessin', official: 'Site d’enchères officiel du canton du Tessin' },
};
