/**
 * Copy of the per-canton plate-auction pages, shared by the static first paint
 * (build-plugins/plateAuctionsPagesPlugin.ts) and the hydrated page
 * (components/pages/PlateAuctionsPage.tsx). The hydrated page replaces the
 * static one as soon as the feed answers: whatever is written only in the
 * plugin disappears for the reader.
 */

export type PlateCantonLocale = 'it' | 'en' | 'de' | 'fr';

export function plateCantonTitle(locale: PlateCantonLocale, canton: string): string {
  if (locale === 'en') return `${canton} plate auction`;
  if (locale === 'de') return `Kontrollschildauktion ${canton}`;
  if (locale === 'fr') return `Enchères de plaques ${canton}`;
  return `Asta targhe ${canton}`;
}

export function plateCantonPagedTitle(locale: PlateCantonLocale, canton: string, page: number): string {
  const label = locale === 'it' ? 'Pagina' : locale === 'de' ? 'Seite' : 'Page';
  return `${plateCantonTitle(locale, canton)} — ${label} ${page}`;
}

/**
 * Meta description, 120-150 characters for every canton name. A canton without
 * a verified public source must not promise prices.
 */
export function plateCantonDescription(locale: PlateCantonLocale, canton: string, hasRows: boolean, page?: number): string {
  if (page) {
    return {
      it: `Asta targhe ${canton}, pagina ${page}: le targhe del catalogo rilevato, ognuna con la sua scheda per stato, ultimo prezzo letto e scadenza.`,
      en: `${canton} plate auction, page ${page}: plates from the recorded catalogue, each with a page for status, last price read and closing date.`,
      de: `Kontrollschildauktion ${canton}, Seite ${page}: Schilder aus dem erfassten Katalog, je mit Seite zu Status, letztem Preis und Frist.`,
      fr: `Enchères de plaques ${canton}, page ${page} : les plaques du catalogue relevé, chacune avec sa fiche (statut, dernier prix lu, échéance).`,
    }[locale];
  }
  if (!hasRows) {
    return {
      it: `Asta targhe ${canton}: che cosa sappiamo della fonte d’asta del cantone, lo stato della copertura e il collegamento al sito ufficiale.`,
      en: `${canton} plate auction: what we know about the canton’s auction source, the coverage status and the link to the official website.`,
      de: `Kontrollschildauktion ${canton}: was wir über die Auktionsquelle des Kantons wissen, Stand der Abdeckung und Link zur offiziellen Seite.`,
      fr: `Enchères de plaques ${canton} : ce que nous savons de la source du canton, l’état de la couverture et le lien vers le site officiel.`,
    }[locale];
  }
  return {
    it: `Asta targhe ${canton}: prezzi delle offerte, scadenze e catalogo delle targhe rilevate, con il link al sito d’asta ufficiale del cantone.`,
    en: `${canton} plate auction: bid prices, closing dates and the catalogue of plates we recorded, with a link to the official cantonal site.`,
    de: `Kontrollschildauktion ${canton}: Gebote, Fristen und der Katalog der erfassten Schilder, mit Link zur offiziellen Auktionsseite.`,
    fr: `Enchères de plaques ${canton} : offres, échéances et catalogue des plaques relevées, avec le lien vers le site officiel du canton.`,
  }[locale];
}

export interface PlatePriceRow {
  currentBidChf?: number;
  startingPriceChf?: number;
  finalPriceChf?: number;
}

export interface PlatePriceRange {
  count: number;
  min: number;
  max: number;
  median: number;
}

/** Range of the prices actually read; rows without a positive price are left out. */
export function platePriceRange(rows: readonly PlatePriceRow[]): PlatePriceRange | null {
  const prices = rows
    .map((row) => row.finalPriceChf ?? row.currentBidChf ?? row.startingPriceChf)
    .filter((price): price is number => typeof price === 'number' && Number.isFinite(price) && price > 0)
    .sort((left, right) => left - right);
  if (prices.length === 0) return null;
  const middle = Math.floor(prices.length / 2);
  const median = prices.length % 2 ? prices[middle] : Math.round((prices[middle - 1] + prices[middle]) / 2);
  return { count: prices.length, min: prices[0], max: prices[prices.length - 1], median };
}

export interface PlateSummaryInput {
  locale: PlateCantonLocale;
  /** Auctions still open. */
  current: readonly PlatePriceRow[];
  /** Published rows of the canton that are no longer open. */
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

/** Sentences of the price summary; empty when nothing was read for the canton. */
export function platePriceSummary({ locale, current, past, source }: PlateSummaryInput): string[] {
  const sentences: string[] = [];
  const open = platePriceRange(current);
  const closed = open ? null : platePriceRange(past);
  if (open) {
    sentences.push({
      it: `Aste in corso con un prezzo: ${open.count}. Offerte da ${chf(open.min, locale)} a ${chf(open.max, locale)}, valore mediano ${chf(open.median, locale)}.`,
      en: `Open auctions with a price: ${open.count}. Bids from ${chf(open.min, locale)} to ${chf(open.max, locale)}, median ${chf(open.median, locale)}.`,
      de: `Laufende Auktionen mit Preis: ${open.count}. Gebote von ${chf(open.min, locale)} bis ${chf(open.max, locale)}, Median ${chf(open.median, locale)}.`,
      fr: `Enchères en cours avec un prix : ${open.count}. Offres de ${chf(open.min, locale)} à ${chf(open.max, locale)}, médiane ${chf(open.median, locale)}.`,
    }[locale]);
  } else if (closed) {
    sentences.push({
      it: `Non abbiamo aste in corso rilevate. Targhe delle aste passate con un prezzo: ${closed.count}, da ${chf(closed.min, locale)} a ${chf(closed.max, locale)}, valore mediano ${chf(closed.median, locale)}. È l’ultimo prezzo letto, non per forza quello di aggiudicazione.`,
      en: `We have no open auction on record. Plates from past auctions with a price: ${closed.count}, from ${chf(closed.min, locale)} to ${chf(closed.max, locale)}, median ${chf(closed.median, locale)}. This is the last price read, not necessarily the final sale price.`,
      de: `Wir haben keine laufende Auktion erfasst. Schilder aus früheren Auktionen mit Preis: ${closed.count}, von ${chf(closed.min, locale)} bis ${chf(closed.max, locale)}, Median ${chf(closed.median, locale)}. Das ist der zuletzt gelesene Preis, nicht zwingend der Zuschlagspreis.`,
      fr: `Aucune enchère en cours dans nos relevés. Plaques d’enchères passées avec un prix : ${closed.count}, de ${chf(closed.min, locale)} à ${chf(closed.max, locale)}, médiane ${chf(closed.median, locale)}. Il s’agit du dernier prix lu, pas forcément du prix d’adjudication.`,
    }[locale]);
  }
  if (source?.status && source.status !== 'active' && source.lastSuccessAt && !Number.isNaN(Date.parse(source.lastSuccessAt))) {
    const date = day(source.lastSuccessAt, locale);
    sentences.push({
      it: `L’ultima lettura riuscita del sito d’asta è del ${date}: per le aste di oggi controlla il sito ufficiale.`,
      en: `The auction website was last read successfully on ${date}: check the official site for today’s auctions.`,
      de: `Die Auktionsseite wurde zuletzt am ${date} erfolgreich gelesen: Die heutigen Auktionen finden Sie auf der offiziellen Seite.`,
      fr: `La dernière lecture réussie du site d’enchères date du ${date} : pour les enchères du jour, consultez le site officiel.`,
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
