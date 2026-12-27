/**
 * Static first-paint pages for the plate-auction vertical.
 *
 * The data table is still hydrated from the public function/static snapshot,
 * but these pages give crawlers a useful, truthful body before JavaScript:
 * source coverage, current listings when available, and an explicit note when
 * a canton has not yet exposed a verified public catalogue.
 */
import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import { BASE_URL } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { differentiateH1FromTitle, esc, H1_STYLE, H2_STYLE, LEDE_STYLE, LINK_ACCENT_STYLE } from './shared/seoContentTokens';
import { composePlaceTitle, TITLE_MAX_CHARS } from './shared/titleSuffix';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { adSlotHtml } from './lib/adSlotHtml';
import { buildSitemapIndexXml, discoverSitemapIndexEntries } from './sitemapAliasPlugin';
import { cleanNamespaces } from './shared/distNamespaceCleanup';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import { getTrafficEvidenceFilter } from './shared/trafficEvidenceFilter';
import { SITEMAP_SHARD_CAP, padShardIndex } from '../scripts/lib/sitemap-limits.mjs';
import { buildPlateAuctionPath, allPlateAuctionCantonCodes, PLATE_AUCTION_INDEX_PAGE_SIZE } from '../services/plateAuctions/paths';
import { paginationRobots } from './shared/paginationIndexPolicy';
import { PLATE_AUCTION_NOINDEX_TARGET_MARKER } from './shared/plateAuctionNoindexTargetMarker.mjs';
import {
  PLATE_HUB_HEADING,
  plateCantonRows,
  plateCantonHeading,
  plateDetailHeading,
  plateDirectoryHeading,
  plateRankingsHeading,
  plateCantonDescription,
  plateCantonPagedTitle,
  plateCantonTitle,
  platePriceSummary,
  otherPlateAuctions,
  CANTON_INDEX_MAX_ROWS,
  ticinoNextAuction,
  TICINO_PLATE_COPY,
} from '../services/plateAuctions/cantonPage';
import { isPublishedPlateSource, plateSourceStates, publishedSourceRows } from '../services/plateAuctions/sourceStatus';
import { readPlateAuctionArchive, publicArchivedPlateAuction } from '../scripts/lib/plate-auction-archive.mjs';
import { isRecoveredPlateObservation, recoveredPlateObservationNotice, PLATE_AUCTION_DETAIL_SEED_ID } from '../scripts/lib/plateAuctionSections.mjs';
import { validatePlateAuctionSourcesRegistry } from '../services/plateAuctions/types';
import type {
  PlateAuctionSourceStatus,
  PlateAuctionSourcesRegistry,
  PlateVehicleType,
} from '../services/plateAuctions/types';

type PlateLocale = 'it' | 'en' | 'de' | 'fr';
const LOCALES: readonly PlateLocale[] = ['it', 'en', 'de', 'fr'];
// A canton feed can contain a large historical/current catalogue (BS crossed
// 16k rows). Keep the static index useful to crawlers without serialising the
// whole data set into one HTML document; every detail page remains emitted and
// listed in the plate-auction sitemap below.
// A directory is only an entry point to the paginated canton catalogue. Keep
// its visible links and ItemList projection bounded: the sitemap and the
// canton pages still expose every published detail URL without turning one
// HTML document into a multi-megabyte link dump.
const DIRECTORY_PAGE_LINK_LIMIT = PLATE_AUCTION_INDEX_PAGE_SIZE;
const OG_LOCALE: Record<PlateLocale, string> = { it: 'it_CH', en: 'en_US', de: 'de_CH', fr: 'fr_CH' };
const CANTON_NAMES: Record<string, Record<PlateLocale, string>> = {
  AG: { it: 'Argovia', en: 'Aargau', de: 'Aargau', fr: 'Argovie' }, AI: { it: 'Appenzello Interno', en: 'Appenzell Innerrhoden', de: 'Appenzell Innerrhoden', fr: 'Appenzell Rhodes-Intérieures' }, AR: { it: 'Appenzello Esterno', en: 'Appenzell Ausserrhoden', de: 'Appenzell Ausserrhoden', fr: 'Appenzell Rhodes-Extérieures' }, BE: { it: 'Berna', en: 'Bern', de: 'Bern', fr: 'Berne' }, BL: { it: 'Basilea Campagna', en: 'Basel-Landschaft', de: 'Basel-Landschaft', fr: 'Bâle-Campagne' }, BS: { it: 'Basilea Città', en: 'Basel-Stadt', de: 'Basel-Stadt', fr: 'Bâle-Ville' }, FR: { it: 'Friburgo', en: 'Fribourg', de: 'Freiburg', fr: 'Fribourg' }, GE: { it: 'Ginevra', en: 'Geneva', de: 'Genf', fr: 'Genève' }, GL: { it: 'Glarona', en: 'Glarus', de: 'Glarus', fr: 'Glaris' }, GR: { it: 'Grigioni', en: 'Graubünden', de: 'Graubünden', fr: 'Grisons' }, JU: { it: 'Giura', en: 'Jura', de: 'Jura', fr: 'Jura' }, LU: { it: 'Lucerna', en: 'Lucerne', de: 'Luzern', fr: 'Lucerne' }, NE: { it: 'Neuchâtel', en: 'Neuchâtel', de: 'Neuenburg', fr: 'Neuchâtel' }, NW: { it: 'Nidvaldo', en: 'Nidwalden', de: 'Nidwalden', fr: 'Nidwald' }, OW: { it: 'Obvaldo', en: 'Obwalden', de: 'Obwalden', fr: 'Obwald' }, SG: { it: 'San Gallo', en: 'St. Gallen', de: 'St. Gallen', fr: 'Saint-Gall' }, SH: { it: 'Sciaffusa', en: 'Schaffhausen', de: 'Schaffhausen', fr: 'Schaffhouse' }, SO: { it: 'Soletta', en: 'Solothurn', de: 'Solothurn', fr: 'Soleure' }, SZ: { it: 'Svitto', en: 'Schwyz', de: 'Schwyz', fr: 'Schwytz' }, TG: { it: 'Turgovia', en: 'Thurgau', de: 'Thurgau', fr: 'Thurgovie' }, TI: { it: 'Ticino', en: 'Ticino', de: 'Tessin', fr: 'Tessin' }, UR: { it: 'Uri', en: 'Uri', de: 'Uri', fr: 'Uri' }, VD: { it: 'Vaud', en: 'Vaud', de: 'Waadt', fr: 'Vaud' }, VS: { it: 'Vallese', en: 'Valais', de: 'Wallis', fr: 'Valais' }, ZG: { it: 'Zugo', en: 'Zug', de: 'Zug', fr: 'Zoug' }, ZH: { it: 'Zurigo', en: 'Zurich', de: 'Zürich', fr: 'Zurich' },
};
const COPY: Record<PlateLocale, { title: string; shortTitle: string; directoryTitle: (canton: string) => string; intro: string; context: string; sources: string; current: string; rankings: string; allListings: string; page: string; noData: string; notDiscovered: string; method: string; detail: string; coverage: string; coverageInProgress: string; coverageIntro: string; coverageInProgressIntro: string; status: string; lastUpdated: string; official: string; registryUpdated: string; coverageUnavailable: string }> = {
  it: { title: 'Aste targhe svizzere', shortTitle: 'Aste targhe', directoryTitle: (canton) => `Catalogo targhe svizzere: ${canton}`, intro: 'Aste pubbliche di targhe svizzere: prezzi correnti, scadenze e risultati finali verificati.', context: 'Questa pagina raccoglie i cataloghi cantonali esposti pubblicamente. Un prezzo corrente indica l’ultima offerta visibile, non una vendita conclusa. I risultati finali entrano nello storico soltanto quando una fonte ufficiale li rende verificabili. I nomi degli offerenti non vengono raccolti né pubblicati.', sources: 'Fonti cantonali', current: 'Aste in corso', rankings: 'Classifiche', allListings: 'Altre aste pubblicate', page: 'Pagina', noData: 'Nessuna riga pubblica disponibile in questo momento.', notDiscovered: 'La fonte d’asta pubblica di questo cantone non è ancora stata verificata: la pagina resta visibile per documentare la copertura, senza inventare valori.', method: 'Metodo e limiti dei dati', detail: 'Dettaglio', coverage: 'Copertura per cantone', coverageInProgress: 'Copertura in corso', coverageIntro: 'Il registro mostra, cantone per cantone, quale fonte ufficiale è stata verificata e quale stato ha il connettore. Le aste vengono mostrate solo per le fonti attive o degradate (ultima lettura non riuscita).', coverageInProgressIntro: 'Nessun cantone ha ancora una fonte con stato attivo. Mostriamo quindi soltanto lo stato di verifica e i link ufficiali: non pubblichiamo prezzi, offerte o nuove aste non verificati.', status: 'Stato', lastUpdated: 'Ultimo aggiornamento', official: 'Sito ufficiale', registryUpdated: 'Registro aggiornato', coverageUnavailable: 'Il registro delle fonti cantonali non è disponibile: la copertura resta esplicitamente non verificata e i dati d’asta non vengono mostrati.', },
  en: { title: 'Swiss plate auctions', shortTitle: 'Swiss plate auctions', directoryTitle: (canton) => `Swiss plate catalogue: ${canton}`, intro: 'Public Swiss plate auctions: current prices, closing times and verified final results.', context: 'This page collects cantonal catalogues that are publicly exposed. A current price is the latest visible bid, not a completed sale. Final results enter the history only when an official source makes them verifiable. Bidder names are not collected or published.', sources: 'Cantonal sources', current: 'Live auctions', rankings: 'Rankings', allListings: 'More published auctions', page: 'Page', noData: 'No public row is available right now.', notDiscovered: 'The public auction source for this canton has not been verified yet. We keep the coverage page visible without inventing values.', method: 'Data method and limits', detail: 'Details', coverage: 'Coverage by canton', coverageInProgress: 'Coverage in progress', coverageIntro: 'The registry shows which official source is verified for each canton and the current connector status. Auction rows are shown only for active or degraded sources (last reading failed).', coverageInProgressIntro: 'No canton has an active source yet. We therefore show only verification status and official links, without publishing unverified prices, bids or new auctions.', status: 'Status', lastUpdated: 'Last updated', official: 'Official website', registryUpdated: 'Registry updated', coverageUnavailable: 'The cantonal source registry is unavailable: coverage remains explicitly unverified and auction data is hidden.', },
  de: { title: 'Schweizer Kontrollschildauktionen', shortTitle: 'Kontrollschildauktionen', directoryTitle: (canton) => `Schweizer Kontrollschildkatalog: ${canton}`, intro: 'Öffentliche Schweizer Kontrollschildauktionen: aktuelle Preise und verifizierte Ergebnisse.', context: 'Diese Seite sammelt öffentlich zugängliche kantonale Kataloge. Ein aktueller Preis ist das letzte sichtbare Gebot und kein abgeschlossener Verkauf. Ergebnisse werden erst in die Historie übernommen, wenn eine offizielle Quelle sie überprüfbar macht. Bieternamen werden weder gesammelt noch veröffentlicht.', sources: 'Kantonale Quellen', current: 'Laufende Auktionen', rankings: 'Ranglisten', allListings: 'Weitere veröffentlichte Auktionen', page: 'Seite', noData: 'Zurzeit ist keine öffentliche Zeile verfügbar.', notDiscovered: 'Die öffentliche Auktionsquelle dieses Kantons ist noch nicht verifiziert. Die Abdeckungsseite bleibt sichtbar, ohne Werte zu erfinden.', method: 'Methode und Grenzen', detail: 'Details', coverage: 'Abdeckung nach Kanton', coverageInProgress: 'Abdeckung im Aufbau', coverageIntro: 'Das Register zeigt für jeden Kanton die geprüfte offizielle Quelle und den Status des Konnektors. Auktionen werden nur für aktive oder eingeschränkte Quellen (letzter Abruf fehlgeschlagen) angezeigt.', coverageInProgressIntro: 'Noch kein Kanton hat eine aktive Quelle. Deshalb zeigen wir nur Prüfstatus und offizielle Links und veröffentlichen keine ungeprüften Preise, Gebote oder neuen Auktionen.', status: 'Status', lastUpdated: 'Letzte Aktualisierung', official: 'Offizielle Website', registryUpdated: 'Register aktualisiert', coverageUnavailable: 'Das Register der kantonalen Quellen ist nicht verfügbar: Die Abdeckung bleibt ausdrücklich ungeprüft und Auktionsdaten werden ausgeblendet.', },
  fr: { title: 'Ventes aux enchères de plaques suisses', shortTitle: 'Enchères de plaques', directoryTitle: (canton) => `Catalogue de plaques suisses : ${canton}`, intro: 'Enchères publiques de plaques suisses: prix actuels et résultats finaux vérifiés.', context: 'Cette page rassemble les catalogues cantonaux publics. Un prix actuel est la dernière offre visible, pas une vente conclue. Les résultats finaux ne sont ajoutés à l’historique que lorsqu’une source officielle les rend vérifiables. Les noms des enchérisseurs ne sont ni collectés ni publiés.', sources: 'Sources cantonales', current: 'Enchères en cours', rankings: 'Classements', allListings: 'Autres enchères publiées', page: 'Page', noData: 'Aucune ligne publique n’est disponible pour le moment.', notDiscovered: 'La source publique d’enchères de ce canton n’est pas encore vérifiée. La page de couverture reste visible sans inventer de valeurs.', method: 'Méthode et limites', detail: 'Détails', coverage: 'Couverture par canton', coverageInProgress: 'Couverture en cours', coverageIntro: 'Le registre indique, pour chaque canton, la source officielle vérifiée et le statut du connecteur. Les enchères ne sont affichées que pour les sources actives ou dégradées (dernière lecture échouée).', coverageInProgressIntro: 'Aucun canton ne dispose encore d’une source active. Nous affichons donc uniquement le statut de vérification et les liens officiels, sans publier de prix, d’offres ou de nouvelles enchères non vérifiés.', status: 'Statut', lastUpdated: 'Dernière mise à jour', official: 'Site officiel', registryUpdated: 'Registre mis à jour', coverageUnavailable: 'Le registre des sources cantonales est indisponible : la couverture reste explicitement non vérifiée et les données d’enchères sont masquées.', },
};

// Index pages need enough factual context to remain useful when the data
// table is bounded. This copy explains the snapshot, pagination and source
// policy; it is not a threshold-specific filler string.
const CATALOGUE_GUIDE: Record<PlateLocale, string> = {
  it: 'Il catalogo riunisce le targhe presenti nell’ultimo elenco verificato del cantone. Le pagine numerate dividono l’elenco in gruppi leggibili: apri una scheda per vedere stato, prezzo e scadenza disponibili, poi controlla sempre il collegamento ufficiale prima di fare affidamento su un dato. Le righe storiche restano pubblicate solo quando la fonte le rende verificabili e gli elementi in conflitto vengono esclusi. Il numero totale indica le voci presenti nell’elenco letto, non una previsione di nuove aste; il catalogo non raccoglie dati personali e non sostituisce la fonte cantonale. Una scheda storica può restare raggiungibile anche quando non compare più nel catalogo corrente: questo indice mostra le voci dell’elenco senza rimuovere le pagine già pubblicate.',
  en: 'This catalogue groups the plate records in the canton’s latest verified list. Numbered pages keep the list readable: open a listing to see the available status, price and deadline, then check the official source before relying on a value. Historical rows remain visible only when an official publication makes them verifiable, and conflicting records are left out rather than presented as facts. The total count describes the records in this list, not a promise of future auctions; the catalogue does not collect personal data and never replaces the canton’s official publication. Prices and deadlines can change after the list was read, so the source link is the authority for the latest status. A historical listing can remain reachable after leaving the current catalogue: this index shows the listed entries without removing previously published pages.',
  de: 'Dieser Katalog bündelt die Kontrollschilder aus der zuletzt geprüften Liste des Kantons. Nummerierte Seiten halten die Liste lesbar: Öffnen Sie einen Eintrag, um verfügbaren Status, Preis und Frist zu sehen, und prüfen Sie die offizielle Quelle, bevor Sie einen Wert verwenden. Historische Zeilen bleiben nur sichtbar, wenn eine offizielle Veröffentlichung sie überprüfbar macht; widersprüchliche Datensätze werden nicht als Tatsachen ausgegeben. Die Gesamtzahl beschreibt die Einträge dieser Liste und keine Zusage für künftige Auktionen; der Katalog sammelt keine Personendaten und ersetzt die offizielle kantonale Veröffentlichung nicht. Preise und Fristen können sich nach dem Abruf der Liste ändern. Ein historischer Eintrag kann auch nach dem aktuellen Katalog erreichbar bleiben: Dieser Index zeigt die Einträge der Liste, ohne bereits veröffentlichte Seiten zu entfernen.',
  fr: 'Ce catalogue rassemble les plaques publiées dans le relevé cantonal vérifié. Les pages numérotées gardent la liste lisible : ouvrez une fiche pour voir le statut, le prix et l’échéance disponibles, puis vérifiez toujours la source officielle avant de vous fier à une valeur. Les lignes historiques restent visibles uniquement lorsqu’une publication officielle les rend vérifiables, et les données contradictoires sont écartées. Le nombre total décrit les fiches publiées dans ce relevé, pas une promesse de nouvelles enchères ; le catalogue ne recueille aucune donnée personnelle et ne remplace pas la publication officielle du canton. Les prix et les échéances peuvent changer après le relevé. Une fiche historique peut rester accessible après sa sortie du catalogue courant : cet index montre les lignes du relevé sans supprimer les URL déjà publiées.',
};

const STATUS_LABELS: Record<PlateLocale, Record<PlateAuctionSourceStatus, string>> = {
  it: { active: 'Attivo', blocked: 'Bloccato', degraded: 'Degradato', unverified: 'Da verificare', 'not-discovered': 'Fonte non individuata', 'no-public-auction': 'Nessuna asta pubblica' },
  en: { active: 'Active', blocked: 'Blocked', degraded: 'Degraded', unverified: 'Unverified', 'not-discovered': 'Source not discovered', 'no-public-auction': 'No public auction' },
  de: { active: 'Aktiv', blocked: 'Blockiert', degraded: 'Eingeschränkt', unverified: 'Ungeprüft', 'not-discovered': 'Quelle nicht gefunden', 'no-public-auction': 'Keine öffentliche Auktion' },
  fr: { active: 'Actif', blocked: 'Bloqué', degraded: 'Dégradé', unverified: 'Non vérifié', 'not-discovered': 'Source non trouvée', 'no-public-auction': 'Aucune enchère publique' },
};

interface SnapshotRow { id: string; sourceKey?: string; canton?: string; platePrefix: string; normalizedPlate: string; listingType?: string; vehicleType?: PlateVehicleType; currentBidChf?: number; startingPriceChf?: number; finalPriceChf?: number; finalPriceVerifiedAt?: string; bidCount?: number; endsAt?: string; closedAt?: string; sourceFetchedAt?: string; auctionStatus: string; dataConfidence: string; officialDetailUrl?: string; officialAuctionUrl: string; }
interface Snapshot { generatedAt?: string; sources?: Record<string, { canton: string; plateCode: string; officialUrl: string; status: string; rowCount?: number; lastFetchedAt?: string; lastSuccessAt?: string }>; auctions?: SnapshotRow[]; history?: SnapshotRow[]; }
interface SourceCoverageEntry {
  canton: string;
  plateCode: string;
  officialUrl: string;
  /** State of registry and snapshot together (services/plateAuctions/sourceStatus.ts). */
  status: PlateAuctionSourceStatus;
  lastUpdatedAt?: string;
  lastSuccessAt?: string;
}

function readSnapshot(rootDir: string): Snapshot {
  const dataDir = np.join(rootDir, 'public', 'data');
  let snapshot: Snapshot = {};
  try { snapshot = JSON.parse(fs.readFileSync(np.join(dataDir, 'plate-auctions.json'), 'utf8')) as Snapshot; } catch { /* archive can still provide historical records */ }
  const recoveryFile = np.join(dataDir, 'plate-auctions-recovery.json');
  const recovery = fs.existsSync(recoveryFile) ? JSON.parse(fs.readFileSync(recoveryFile, 'utf8')) : { history: [] };
  if (!Array.isArray(recovery.history)) throw new Error('Invalid plate-auction recovery history');
  return { ...snapshot, history: [...(snapshot.history || []), ...readPlateAuctionArchive(np.join(dataDir, 'plate-auctions-archive')), ...recovery.history] };
}
function readSourceRegistry(rootDir: string): PlateAuctionSourcesRegistry | null {
  try {
    const registry: unknown = JSON.parse(fs.readFileSync(np.join(rootDir, 'data', 'plate-auction-sources-registry.json'), 'utf8'));
    return validatePlateAuctionSourcesRegistry(registry).length === 0 ? registry as PlateAuctionSourcesRegistry : null;
  } catch {
    return null;
  }
}
function readSourceCoverage(rootDir: string, snapshot: Snapshot): { registry: PlateAuctionSourcesRegistry | null; entries: SourceCoverageEntry[] } {
  const registry = readSourceRegistry(rootDir);
  if (!registry) return { registry: null, entries: [] };
  const snapshotSources = Object.values(snapshot.sources || {});
  const entries = plateSourceStates(Object.values(registry.sources), snapshotSources)
    .map((entry) => {
      const snapshotSource = snapshotSources.find((source) => source.plateCode.toUpperCase() === entry.plateCode.toUpperCase());
      return {
        canton: entry.canton,
        plateCode: entry.plateCode,
        officialUrl: entry.officialUrl,
        status: entry.status,
        lastSuccessAt: entry.lastSuccessAt,
        lastUpdatedAt: entry.lastVerifiedAt || entry.sourceFetchedAt || snapshotSource?.lastFetchedAt,
      };
    })
    .sort((a, b) => a.canton.localeCompare(b.canton, 'it'));
  return { registry, entries };
}
function formatMoney(value: number | undefined, locale: PlateLocale): string { return typeof value === 'number' ? new Intl.NumberFormat(locale === 'it' ? 'it-CH' : locale === 'de' ? 'de-CH' : locale === 'fr' ? 'fr-CH' : 'en-CH', { style: 'currency', currency: 'CHF', maximumFractionDigits: 0 }).format(value) : '—'; }
function formatDate(value: string | undefined, locale: PlateLocale): string { if (!value) return '—'; const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(locale === 'it' ? 'it-CH' : locale === 'de' ? 'de-CH' : locale === 'fr' ? 'fr-CH' : 'en-CH', { dateStyle: 'medium', timeZone: 'Europe/Zurich' }).format(date); }
function sourceStatusLabel(status: PlateAuctionSourceStatus, locale: PlateLocale): string { return STATUS_LABELS[locale][status] || status; }
function renderCoverageSection(registry: PlateAuctionSourcesRegistry | null, entries: SourceCoverageEntry[], locale: PlateLocale, copy: typeof COPY.it): string {
  const hasActiveSource = entries.some((entry) => isPublishedPlateSource(entry.status));
  const title = hasActiveSource ? copy.coverage : copy.coverageInProgress;
  const intro = hasActiveSource ? copy.coverageIntro : copy.coverageInProgressIntro;
  const registryStamp = registry?.generatedAt ? `<p>${esc(copy.registryUpdated)}: ${esc(formatDate(registry.generatedAt, locale))}</p>` : '';
  const rows = entries.map((entry) => {
    const updated = entry.lastUpdatedAt ? ` <span>${esc(copy.lastUpdated)}: ${esc(formatDate(entry.lastUpdatedAt, locale))}</span>` : '';
    const cantonName = CANTON_NAMES[entry.plateCode.toUpperCase()]?.[locale] || entry.canton;
    return `<li data-canton-status="${esc(entry.status)}"><strong>${esc(cantonName)} (${esc(entry.plateCode)})</strong> — ${esc(copy.status)}: ${esc(sourceStatusLabel(entry.status, locale))}.${updated} <a href="${esc(entry.officialUrl)}" style="${LINK_ACCENT_STYLE}" rel="noopener noreferrer" target="_blank">${esc(copy.official)}</a></li>`;
  }).join('');
  const content = entries.length > 0
    ? `<ul>${rows}</ul>`
    : `<p>${esc(copy.coverageUnavailable)}</p>`;
  return `<section aria-labelledby="plate-auction-coverage-title"><h2 id="plate-auction-coverage-title" style="${H2_STYLE}">${esc(title)}</h2><p>${esc(intro)}</p>${registryStamp}${content}</section>`;
}
function listingTypeLabel(value: string | undefined, locale: PlateLocale): string { if (value === 'fixed-price') return locale === 'it' ? 'Prezzo fisso' : locale === 'de' ? 'Festpreis' : locale === 'fr' ? 'Prix fixe' : 'Fixed price'; if (value === 'wanted') return locale === 'it' ? 'Ricerca' : locale === 'de' ? 'Gesucht' : locale === 'fr' ? 'Recherche' : 'Wanted'; return locale === 'it' ? 'Asta' : locale === 'de' ? 'Auktion' : locale === 'fr' ? 'Enchère' : 'Auction'; }
function vehicleTypeLabel(value: PlateVehicleType | undefined, locale: PlateLocale): string { if (value === 'motorcycle') return locale === 'it' ? 'Moto' : locale === 'de' ? 'Motorrad' : locale === 'fr' ? 'Moto' : 'Motorcycle'; if (value === 'trailer') return locale === 'it' ? 'Rimorchio' : locale === 'de' ? 'Anhänger' : locale === 'fr' ? 'Remorque' : 'Trailer'; if (value === 'other') return locale === 'it' ? 'Altro' : locale === 'de' ? 'Andere' : locale === 'fr' ? 'Autre' : 'Other'; return locale === 'it' ? 'Auto' : locale === 'de' ? 'Auto' : locale === 'fr' ? 'Auto' : 'Car'; }
function pathFor(locale: PlateLocale, view: 'hub' | 'rankings' | 'canton' | 'directory' | 'detail', canton?: string, plate?: string, vehicleType?: PlateVehicleType, page?: number): string { return buildPlateAuctionPath({ locale, view, canton, plate, vehicleType, page }); }
function detailPathForRow(row: SnapshotRow, locale: PlateLocale): string { return pathFor(locale, 'detail', row.sourceKey || row.platePrefix, row.normalizedPlate, row.vehicleType); }
function alternates(view: 'hub' | 'rankings' | 'canton' | 'directory' | 'detail', canton?: string, plate?: string, vehicleType?: PlateVehicleType, page?: number): string { return LOCALES.map((locale) => `<link rel="alternate" hreflang="${locale}" href="${BASE_URL}${pathFor(locale, view, canton, plate, vehicleType, page)}">`).concat(`<link rel="alternate" hreflang="x-default" href="${BASE_URL}${pathFor('it', view, canton, plate, vehicleType, page)}">`).join('\n'); }
function normalizeExpiredRow(row: SnapshotRow): SnapshotRow {
  const endsAt = row.endsAt ? Date.parse(row.endsAt) : Number.NaN;
  if (!['active', 'upcoming'].includes(row.auctionStatus) || !Number.isFinite(endsAt) || endsAt > Date.now()) return row;
  return { ...row, auctionStatus: 'closed', closedAt: row.closedAt || row.endsAt, dataConfidence: row.dataConfidence === 'verified' ? 'partial' : row.dataConfidence };
}
function isCurrentRow(row: SnapshotRow): boolean {
  return ['active', 'upcoming'].includes(row.auctionStatus)
    && (!row.endsAt || !Number.isFinite(Date.parse(row.endsAt)) || Date.parse(row.endsAt) > Date.now());
}
function latestVerifiedFinalRows(rows: SnapshotRow[]): SnapshotRow[] {
  const latest = new Map<string, SnapshotRow>();
  for (const row of rows) {
    if (!['closed', 'sold', 'unsold'].includes(row.auctionStatus) || row.dataConfidence !== 'verified' || typeof row.finalPriceChf !== 'number' || !row.finalPriceVerifiedAt) continue;
    const previous = latest.get(row.id);
    if (!previous || Date.parse(row.finalPriceVerifiedAt || row.sourceFetchedAt || '') >= Date.parse(previous.finalPriceVerifiedAt || previous.sourceFetchedAt || '')) latest.set(row.id, row);
  }
  return [...latest.values()];
}
function detailRowsForSnapshot(snapshot: Snapshot, currentRows: SnapshotRow[]): SnapshotRow[] {
  const rowsByPath = new Map<string, SnapshotRow>();
  for (const row of [...currentRows, ...(snapshot.history || []).map(normalizeExpiredRow)]) {
    if (row.dataConfidence === 'conflicting' || !row.normalizedPlate) continue;
    const path = detailPathForRow(row, 'it');
    if (!rowsByPath.has(path)) rowsByPath.set(path, row);
  }
  return [...rowsByPath.values()];
}
// Plate-auction catalogues are factual tables, not job-list card feeds. Reusing
// the JOBLIST in-feed cadence put up to 12 manual slots beside a short table;
// keep the single top banner below and let Auto Ads handle the remaining
// placements without changing the site-wide Auto Ads loader.
function tableRows(rows: SnapshotRow[], locale: PlateLocale, copy: typeof COPY.it): string {
  if (rows.length === 0) return `<p>${esc(copy.noData)}</p>`;
  const headers = {
    plate: locale === 'it' ? 'Targa' : locale === 'de' ? 'Kontrollschild' : locale === 'fr' ? 'Plaque' : 'Plate',
    vehicle: locale === 'it' ? 'Veicolo' : locale === 'de' ? 'Fahrzeug' : locale === 'fr' ? 'Véhicule' : 'Vehicle',
    type: locale === 'it' ? 'Tipo' : locale === 'de' ? 'Typ' : locale === 'fr' ? 'Type' : 'Type',
    price: locale === 'it' ? 'Prezzo' : locale === 'de' ? 'Preis' : locale === 'fr' ? 'Prix' : 'Price',
    bids: locale === 'it' ? 'Offerte' : locale === 'de' ? 'Gebote' : locale === 'fr' ? 'Offres' : 'Bids',
    ends: locale === 'it' ? 'Scadenza' : locale === 'de' ? 'Ende' : locale === 'fr' ? 'Fin' : 'Ends',
  };
  const body = rows.map((row) => {
    const href = detailPathForRow(row, locale);
    return `<tr><td><a href="${esc(href)}" style="${LINK_ACCENT_STYLE}">${esc(row.normalizedPlate)}</a></td><td>${esc(vehicleTypeLabel(row.vehicleType, locale))}</td><td>${esc(listingTypeLabel(row.listingType, locale))}</td><td>${esc(formatMoney(row.finalPriceChf ?? row.currentBidChf ?? row.startingPriceChf, locale))}</td><td>${row.bidCount ?? '—'}</td><td>${esc(formatDate(row.endsAt || row.closedAt, locale))}</td></tr>`;
  }).join('');
  return `<div class="plate-auction-table-wrap"><table class="plate-auction-table"><thead><tr><th>${esc(headers.plate)}</th><th>${esc(headers.vehicle)}</th><th>${esc(headers.type)}</th><th>${esc(headers.price)}</th><th>${esc(headers.bids)}</th><th>${esc(headers.ends)}</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
function publishedDetailRows(rows: SnapshotRow[], locale: PlateLocale): SnapshotRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (row.dataConfidence === 'conflicting') return false;
    const href = detailPathForRow(row, locale);
    if (seen.has(href)) return false;
    seen.add(href);
    return true;
  });
}
function detailLinksForPublishedRows(rows: SnapshotRow[], locale: PlateLocale, limit = DIRECTORY_PAGE_LINK_LIMIT): string {
  return rows.slice(0, limit).map((row) => {
    const href = detailPathForRow(row, locale);
    return `<li><a href="${esc(href)}" style="${LINK_ACCENT_STYLE}">${esc(row.normalizedPlate)}</a></li>`;
  }).join('');
}

function cantonPaginationLinks(locale: PlateLocale, canton: string, currentPage: number | undefined, pageCount: number, copy: typeof COPY.it, includeAllPages = false): string {
  if (pageCount <= 1) return '';
  // The directory is the shallow crawl spine: hundreds of page anchors are
  // still bounded, while every numbered page can expose its own 48 details.
  const pages = includeAllPages
    ? Array.from({ length: pageCount - 1 }, (_, index) => index + 2)
    : (() => {
      const selectedPages = new Set<number>([2, Math.min(pageCount, 3), Math.max(2, pageCount - 1), pageCount]);
      if (currentPage !== undefined) {
        selectedPages.add(Math.max(2, currentPage - 1));
        selectedPages.add(currentPage);
        selectedPages.add(Math.min(pageCount, currentPage + 1));
      }
      return [...selectedPages].filter((page) => page >= 2 && page <= pageCount).sort((a, b) => a - b);
    })();
  const cantonName = CANTON_NAMES[canton.toUpperCase()]?.[locale] || canton;
  const links: string[] = [`<li><a href="${esc(pathFor(locale, 'canton', canton))}" style="${LINK_ACCENT_STYLE}">${esc(plateCantonTitle(locale, cantonName))}</a></li>`];
  let previousPage: number | undefined;
  for (const page of pages) {
    if (!includeAllPages && previousPage !== undefined && page > previousPage + 1) links.push('<li aria-hidden="true">…</li>');
    const href = pathFor(locale, 'canton', canton, undefined, undefined, page);
    const active = currentPage === page ? ' aria-current="page"' : '';
    links.push(`<li><a href="${esc(href)}" style="${LINK_ACCENT_STYLE}"${active}>${esc(copy.page)} ${page}</a></li>`);
    previousPage = page;
  }
  return `<nav aria-label="${esc(copy.allListings)}"><h3 style="${H2_STYLE}">${esc(copy.allListings)}</h3><ul>${links.join('')}</ul></nav>`;
}

export type PlateAuctionContext = {
  snapshot: Snapshot;
  coverage: ReturnType<typeof readSourceCoverage>;
  auctionRows: SnapshotRow[];
  activeHistoryRows: SnapshotRow[];
  detailRows: SnapshotRow[];
  detailRowsByPlate: Map<string, SnapshotRow[]>;
  detailRowsByCanton: Map<string, SnapshotRow[]>;
  publishedDetailRowsByLocaleAndCanton: Map<PlateLocale, Map<string, SnapshotRow[]>>;
  rankingRows: SnapshotRow[];
};

// Calcolato UNA volta per build e passato a ogni render. Prima #8753 ogni
// pagina di dettaglio rileggeva e riparsava i 20 MB di snapshot e rifaceva
// normalizzazione, dedup e ranking su ~22k righe: 4 locali × 22k pagine =
// 227 min di closeBundle (run 34972736506) contro 0,4 min (run 34956104680),
// abbastanza da far scadere il timeout di 360 min di ogni leg del deploy.
export function loadPlateAuctionContext(rootDir: string): PlateAuctionContext {
  const snapshot = readSnapshot(rootDir);
  const coverage = readSourceCoverage(rootDir, snapshot);
  const auctionRows = publishedSourceRows((snapshot.auctions || []).map(normalizeExpiredRow), coverage.entries);
  const activeHistoryRows = publishedSourceRows(snapshot.history || [], coverage.entries);
  const detailRows = detailRowsForSnapshot({ ...snapshot, history: activeHistoryRows }, auctionRows);
  const detailRowsByPlate = new Map<string, SnapshotRow[]>();
  const detailRowsByCanton = new Map<string, SnapshotRow[]>();
  for (const row of detailRows) {
    const key = row.normalizedPlate.toLowerCase();
    const bucket = detailRowsByPlate.get(key);
    if (bucket) bucket.push(row); else detailRowsByPlate.set(key, [row]);
    const cantonKey = String(row.sourceKey || row.platePrefix).toUpperCase();
    const cantonBucket = detailRowsByCanton.get(cantonKey);
    if (cantonBucket) cantonBucket.push(row); else detailRowsByCanton.set(cantonKey, [row]);
  }
  const publishedDetailRowsByLocaleAndCanton = new Map<PlateLocale, Map<string, SnapshotRow[]>>();
  for (const locale of LOCALES) {
    const rowsByCanton = new Map<string, SnapshotRow[]>();
    for (const [canton, rows] of detailRowsByCanton) {
      rowsByCanton.set(canton, publishedDetailRows(rows, locale));
    }
    publishedDetailRowsByLocaleAndCanton.set(locale, rowsByCanton);
  }
  const rankingRows = latestVerifiedFinalRows(activeHistoryRows.length ? activeHistoryRows : auctionRows);
  return { snapshot, coverage, auctionRows, activeHistoryRows, detailRows, detailRowsByPlate, detailRowsByCanton, publishedDetailRowsByLocaleAndCanton, rankingRows };
}

/**
 * Per-lot explanatory copy for DETAIL pages only.
 *
 * A detail page carries one auction row, so the shared intro plus a single
 * table left it at 126 words in German and 137 in English against the 140-word
 * floor that `scripts/adsense-prereview-audit.mjs` enforces for any indexed
 * page serving ads (`ads_on_thin_content_page`). The identical template reads
 * 146 words in Italian and 143 in French purely because German and English
 * compound the same sentences into fewer tokens — so the fix is substance on
 * the page, never a lower floor. Measured on run 35339314162: of 19 sampled
 * plate-auction pages, 0 passed, 10 failed and 9 warned, which makes this a
 * property of the template and not of ten unlucky lots.
 *
 * Everything here restates what the published fields mean, how to verify them
 * at the cantonal source, and what is deliberately never collected. No claim
 * about Swiss registration law is made, because the snapshot cannot support one.
 */
const DETAIL_GUIDE: Record<PlateLocale, { heading: string; fields: string; verify: string; privacy: string }> = {
  it: {
    heading: 'Come leggere questa scheda',
    fields: 'La scheda descrive un singolo lotto: la targa nella forma pubblicata dal cantone, il tipo di veicolo a cui è abbinata, lo stato dell’asta e, quando la fonte li espone, il prezzo di partenza, l’offerta corrente, il numero di offerte e la scadenza. Il prezzo corrente è l’ultima offerta visibile al momento della rilevazione e non indica una vendita conclusa.',
    verify: 'Il riferimento resta quanto pubblicato dal cantone: il collegamento alla fonte ufficiale permette di controllare la riga prima di agire. Un prezzo finale entra nello storico soltanto quando una fonte ufficiale lo rende verificabile, quindi una scheda può restare senza prezzo finale anche dopo la chiusura, e le righe in conflitto tra due rilevazioni non vengono pubblicate.',
    privacy: 'I nomi degli offerenti non vengono raccolti né pubblicati e dai cataloghi non viene ricavato alcun dato personale.',
  },
  en: {
    heading: 'How to read this listing',
    fields: 'This listing describes a single lot: the plate as the canton publishes it, the vehicle type it is paired with, the auction status and, when the source exposes them, the starting price, the current bid, the number of bids and the deadline. The current price is the last bid visible when the list was read and does not indicate a completed sale.',
    verify: 'The canton’s own publication remains the reference: the link to the official source lets you check the row before acting on it. A final price enters the history only once an official source makes it verifiable, so a listing can stay without a final price even after closing, and rows that conflict between two readings are not published at all.',
    privacy: 'Bidder names are neither collected nor published, and no personal data is derived from the catalogues.',
  },
  de: {
    heading: 'So lesen Sie diesen Eintrag',
    fields: 'Dieser Eintrag beschreibt ein einzelnes Los: das Kontrollschild in der vom Kanton veröffentlichten Form, den zugeordneten Fahrzeugtyp, den Status der Auktion sowie, sofern die Quelle sie ausweist, den Startpreis, das aktuelle Gebot, die Anzahl der Gebote und die Frist. Der aktuelle Preis ist das letzte zum Zeitpunkt der Erhebung sichtbare Gebot und bedeutet keinen abgeschlossenen Verkauf.',
    verify: 'Verbindlich bleibt die Veröffentlichung des Kantons: über den Link zur offiziellen Quelle lässt sich die Zeile vor jeder Handlung überprüfen. Ein Endpreis wird erst dann in die Historie übernommen, wenn eine offizielle Quelle ihn überprüfbar macht — ein Eintrag kann deshalb auch nach dem Abschluss ohne Endpreis bleiben, und Zeilen, die sich zwischen zwei Erhebungen widersprechen, werden gar nicht veröffentlicht.',
    privacy: 'Namen von Bietern werden weder gesammelt noch veröffentlicht, und aus den Katalogen werden keine Personendaten abgeleitet.',
  },
  fr: {
    heading: 'Comment lire cette fiche',
    fields: 'Cette fiche décrit un seul lot : la plaque telle que le canton la publie, le type de véhicule auquel elle est associée, le statut de l’enchère et, lorsque la source les expose, le prix de départ, l’offre actuelle, le nombre d’offres et l’échéance. Le prix actuel est la dernière offre visible au moment du relevé et n’indique pas une vente conclue.',
    verify: 'La publication du canton reste la référence : le lien vers la source officielle permet de vérifier la ligne avant d’agir. Un prix final n’entre dans l’historique que lorsqu’une source officielle le rend vérifiable, une fiche peut donc rester sans prix final même après la clôture, et les lignes contradictoires entre deux relevés ne sont pas publiées.',
    privacy: 'Les noms des enchérisseurs ne sont ni collectés ni publiés, et aucune donnée personnelle n’est déduite des catalogues.',
  },
};

export function renderPlateAuctionPage({ locale, view, canton, page, plate, vehicleType, rootDir, distDir, context, detailIndexable = true }: { locale: PlateLocale; view: 'hub' | 'rankings' | 'canton' | 'directory' | 'detail'; canton?: string; page?: number; plate?: string; vehicleType?: PlateVehicleType; rootDir: string; distDir?: string; context?: PlateAuctionContext; /** P1 noindex plan: false ships a single-plate page as `noindex,follow` (200, links unchanged). Ignored for every other view. */ detailIndexable?: boolean }): { urlPath: string; html: string } {
  const copy = COPY[locale];
  const { snapshot, coverage, auctionRows, activeHistoryRows, detailRows, detailRowsByPlate, publishedDetailRowsByLocaleAndCanton, rankingRows } = context ?? loadPlateAuctionContext(rootDir);
  const pageNumber = Number.isSafeInteger(page) && page >= 2 ? page : undefined;
  const publishedRowsByCanton = publishedDetailRowsByLocaleAndCanton.get(locale) || new Map<string, SnapshotRow[]>();
  const publishedCantonDetailRows = canton ? (publishedRowsByCanton.get(canton.toUpperCase()) || []) : [];
  const detailRow = view === 'detail'
    ? (detailRowsByPlate.get(String(plate || '').toLowerCase()) || []).find((row) => (!canton || row.sourceKey === canton || row.platePrefix === canton) && (vehicleType ? (row.vehicleType || 'car') === vehicleType : (row.vehicleType || 'car') === 'car'))
    : undefined;
  // Le liste servono solo alle pagine indice: su un dettaglio filtrare e
  // ordinare 17k righe per pagina è lo stesso O(n²) appena tolto.
  const candidateRows = view === 'detail' || view === 'directory' ? [] : (view === 'rankings' ? rankingRows : auctionRows)
    .filter((row) => (view === 'rankings'
      ? ['closed', 'sold', 'unsold'].includes(row.auctionStatus) && row.dataConfidence === 'verified' && typeof row.finalPriceChf === 'number' && Boolean(row.finalPriceVerifiedAt)
      : isCurrentRow(row))
      && row.dataConfidence !== 'conflicting'
      && (!canton || row.sourceKey === canton || row.platePrefix === canton))
    .sort((a, b) => (view === 'rankings' ? (b.finalPriceChf || 0) - (a.finalPriceChf || 0) : (b.currentBidChf ?? b.startingPriceChf ?? 0) - (a.currentBidChf ?? a.startingPriceChf ?? 0)));
  const pagedRows = pageNumber ? publishedCantonDetailRows.slice((pageNumber - 1) * PLATE_AUCTION_INDEX_PAGE_SIZE, pageNumber * PLATE_AUCTION_INDEX_PAGE_SIZE) : [];
  const rows = detailRow
    ? [detailRow]
    : view === 'detail' || view === 'directory'
      ? []
      : view === 'canton' && pageNumber
        ? pagedRows
        : view === 'canton'
          ? candidateRows.slice(0, CANTON_INDEX_MAX_ROWS)
          : candidateRows.slice(0, 24);
  const name = canton ? (CANTON_NAMES[canton]?.[locale] || canton) : undefined;
  const directoryRows = view === 'directory' ? publishedCantonDetailRows : [];
  const directoryPageRows = directoryRows.slice(0, DIRECTORY_PAGE_LINK_LIMIT);
  const title = (() => {
    const titleForCanton = name || canton || copy.title;
    const detailIdentity = detailRow?.normalizedPlate || plate || copy.detail;
    const bounded = (candidates: string[]) => composePlaceTitle(
      candidates,
      TITLE_MAX_CHARS,
      (value) => esc(value).length,
    );
    if (view === 'detail') {
      return bounded([
        `${detailIdentity} — ${name || detailRow?.canton || copy.title}`,
        `${detailIdentity} — ${copy.shortTitle}`,
        detailIdentity,
      ]);
    }
    if (view === 'rankings') {
      return bounded([
        `${copy.title} — ${copy.rankings}`,
        `${copy.shortTitle} — ${copy.rankings}`,
        copy.shortTitle,
      ]);
    }
    if (view === 'directory') {
      return bounded([
        copy.directoryTitle(titleForCanton),
        `${copy.shortTitle}: ${titleForCanton}`,
        copy.shortTitle,
      ]);
    }
    if (name) {
      return bounded(pageNumber
        ? [plateCantonPagedTitle(locale, name, pageNumber), plateCantonTitle(locale, name), name]
        : [plateCantonTitle(locale, name), name]);
    }
    return bounded([copy.title, copy.shortTitle]);
  })();
  const description = view === 'detail' ? `${copy.intro} ${detailRow?.normalizedPlate || plate || copy.detail}, ${name || detailRow?.canton || copy.title}.` : view === 'canton' && name ? plateCantonDescription(locale, name, Object.values(plateCantonRows(auctionRows, activeHistoryRows, canton!.toUpperCase())).some((list) => list.length > 0), pageNumber) : name ? `${copy.intro} ${name}.` : copy.intro;
  const urlPath = pathFor(locale, view, canton, detailRow?.normalizedPlate || plate, detailRow?.vehicleType || vehicleType, pageNumber);
  const canonicalUrl = `${BASE_URL}${urlPath}`;
  const links = allPlateAuctionCantonCodes().map((code) => {
    const cantonPath = pathFor(locale, 'canton', code);
    const hasDirectory = (publishedRowsByCanton.get(code)?.length || 0) > 0;
    const directoryLink = hasDirectory
      ? ` · <a href="${esc(pathFor(locale, 'directory', code))}" style="${LINK_ACCENT_STYLE}">${esc(copy.allListings)}</a>`
      : '';
    return `<li><a href="${esc(cantonPath)}" style="${LINK_ACCENT_STYLE}">${esc(code)} — ${esc(CANTON_NAMES[code]?.[locale] || code)}</a>${directoryLink}</li>`;
  }).join('');
  const detailLinks = view === 'canton' && !pageNumber
    ? otherPlateAuctions(publishedCantonDetailRows, rows, locale).map(({ href, plate, reading }) =>
      `<li><a href="${esc(href)}" style="${LINK_ACCENT_STYLE}">${esc(plate)}</a>${reading ? ` · ${esc(reading)}` : ''}</li>`).join('')
    : '';
  const paginationLinks = view === 'canton' && canton
    ? cantonPaginationLinks(locale, canton, pageNumber, Math.ceil(publishedCantonDetailRows.length / PLATE_AUCTION_INDEX_PAGE_SIZE), copy)
    : '';
  const directoryLinks = view === 'directory' ? detailLinksForPublishedRows(directoryRows, locale) : '';
  const directoryPaginationLinks = view === 'directory' && canton
    ? cantonPaginationLinks(locale, canton, undefined, Math.ceil(publishedCantonDetailRows.length / PLATE_AUCTION_INDEX_PAGE_SIZE), copy, true)
    : '';
  const catalogueGuide = view === 'canton' || view === 'directory' ? `<p>${esc(CATALOGUE_GUIDE[locale])}</p>` : '';
  const directoryIndexLink = view === 'canton' && canton && publishedCantonDetailRows.length > 0
    ? `<p><a href="${esc(pathFor(locale, 'directory', canton))}" style="${LINK_ACCENT_STYLE}">${esc(copy.allListings)}</a></p>`
    : '';
  // Keep the visible heading distinct from the shell title. The audit compares
  // the emitted `<title>` with the first `<h1>` after removing the optional
  // brand suffix; using the shared helper here fixes every generated auction
  // page without changing the canonical title or structured-data name. The
  // directory keeps its fuller descriptive heading even though its SERP title
  // is intentionally compact: this preserves visible context for large
  // catalogues without putting the redundant listing suffix back in `<title>`.
  // Every view takes its heading from the module the app renders from, so it
  // does not change when the feed arrives.
  const h1Source = view === 'directory'
    ? plateDirectoryHeading(locale, name || canton || copy.title)
    : view === 'hub'
      ? PLATE_HUB_HEADING[locale]
      : view === 'rankings'
        ? plateRankingsHeading(locale)
        : view === 'detail'
          ? plateDetailHeading(locale, detailRow?.normalizedPlate || plate || copy.detail, name || detailRow?.canton || copy.title)
          : name
            ? plateCantonHeading(locale, name, pageNumber)
            : title;
  const h1 = differentiateH1FromTitle(h1Source, title, locale);
  // Home is the site home, not the auction hub. Every level above the current
  // page is listed once, in the visible trail and in the BreadcrumbList.
  const homePath = locale === 'it' ? '/' : `/${locale}/`;
  const crumbParents: Array<{ name: string; path: string }> = [];
  if (view !== 'hub') crumbParents.push({ name: copy.title, path: pathFor(locale, 'hub') });
  if (canton && (view === 'detail' || view === 'directory' || pageNumber)) {
    crumbParents.push({ name: plateCantonTitle(locale, name || canton), path: pathFor(locale, 'canton', canton) });
  }
  const breadcrumbTrail = [{ name: 'Home', path: homePath }, ...crumbParents]
    .map((crumb) => `<a href="${esc(crumb.path)}" style="${LINK_ACCENT_STYLE}">${esc(crumb.name)}</a>`)
    .join(' / ');
  const topAdHtml = `<section class="ft-plate-auction-top-ad" aria-label="advertisement">${adSlotHtml('JOBDETAIL_TOP_BANNER')}</section>`;
  const coverageSection = view === 'hub' ? renderCoverageSection(coverage.registry, coverage.entries, locale, copy) : '';
  const summaryFor = (code: string): string => {
    const source = coverage.entries.find((entry) => entry.plateCode.toUpperCase() === code.toUpperCase());
    const sentences = platePriceSummary({ locale, ...plateCantonRows(auctionRows, activeHistoryRows, code.toUpperCase()), source });
    return sentences.length > 0 ? `<p data-plate-price-summary>${esc(sentences.join(' '))}</p>` : '';
  };
  const cantonSummary = view === 'canton' && canton && !pageNumber ? summaryFor(canton) : '';
  const showTicinoSchedule = view === 'canton' && canton?.toUpperCase() === 'TI' && !pageNumber;
  const nextAuction = showTicinoSchedule || view === 'hub' ? ticinoNextAuction(locale) : undefined;
  const nextAuctionHtml = nextAuction
    ? `<p data-plate-next-auction>${esc(nextAuction.label)}<a href="${esc(nextAuction.url)}" style="${LINK_ACCENT_STYLE}">${esc(nextAuction.status)}</a> · ${esc(nextAuction.checked)}</p>`
    : '';
  const ticinoEntry = view === 'hub' ? coverage.entries.find((entry) => entry.plateCode.toUpperCase() === 'TI') : undefined;
  const ticinoSection = ticinoEntry
    ? `<section data-plate-ticino><h2 style="${H2_STYLE}">${esc(TICINO_PLATE_COPY[locale].heading)}</h2>${summaryFor('TI')}${nextAuctionHtml}<ul><li><a href="${esc(pathFor(locale, 'canton', 'TI'))}" style="${LINK_ACCENT_STYLE}">${esc(plateCantonTitle(locale, TICINO_PLATE_COPY[locale].cantonName))}</a></li><li><a href="${esc(ticinoEntry.officialUrl)}" style="${LINK_ACCENT_STYLE}" rel="noopener noreferrer" target="_blank">${esc(TICINO_PLATE_COPY[locale].official)}</a></li></ul></section>`
    : '';
  const hasActiveSource = coverage.entries.some((entry) => isPublishedPlateSource(entry.status));
  const listingHeading = view === 'rankings' ? copy.rankings : view === 'detail' ? copy.detail : pageNumber ? copy.allListings : copy.current;
  const listingSection = view === 'hub' && !hasActiveSource
    ? ''
    : view === 'directory'
      ? `<section><h2 style="${H2_STYLE}">${esc(copy.allListings)}</h2><ul>${directoryLinks || `<li>${esc(copy.noData)}</li>`}</ul>${directoryPaginationLinks}<p>${esc(copy.context)}</p>${catalogueGuide}</section>`
      : `<section><h2 style="${H2_STYLE}">${esc(listingHeading)}</h2>${tableRows(rows, locale, copy)}${directoryIndexLink}${detailLinks ? `<h3 style="${H2_STYLE}">${esc(copy.allListings)}</h3><ul>${detailLinks}</ul>` : ''}${paginationLinks}${catalogueGuide}</section>`;
  const coverageSource = coverage.entries.find((source) => source.plateCode.toUpperCase() === String(canton || '').toUpperCase());
  const sourceSection = `<section><h2 style="${H2_STYLE}">${esc(canton ? copy.method : copy.sources)}</h2><p>${esc(canton && !isPublishedPlateSource(coverageSource?.status) ? copy.notDiscovered : copy.context)}</p>${canton || view === 'detail' ? '' : `<ul>${links}</ul>`}</section>`;
  // Detail pages only: index pages already carry a table of many rows plus the
  // coverage registry, and are not thin.
  const detailGuide = DETAIL_GUIDE[locale];
  const detailGuideSection = view === 'detail'
    ? `<section><h2 style="${H2_STYLE}">${esc(detailGuide.heading)}</h2><p>${esc(detailGuide.fields)}</p><p>${esc(detailGuide.verify)}</p><p>${esc(detailGuide.privacy)}</p></section>`
    : '';
  const editorialContext = `<p>${esc(copy.context)}</p>`;
  const primaryLinks = `<nav class="plate-auction-static-nav" aria-label="${esc(copy.title)}"><a href="${esc(pathFor(locale, 'hub'))}">${esc(copy.current)}</a><a href="${esc(pathFor(locale, 'rankings'))}">${esc(copy.rankings)}</a></nav>`;
  const body = `<main><nav aria-label="breadcrumb">${breadcrumbTrail} / <span>${esc(title)}</span></nav><div data-plate-auctions-static="true" data-generated-at="${esc(snapshot.generatedAt || '')}"><h1 style="${H1_STYLE}">${esc(h1)}</h1><p style="${LEDE_STYLE}">${esc(description)}</p>${cantonSummary}${showTicinoSchedule ? nextAuctionHtml : ''}${primaryLinks}${ticinoSection}${coverageSection}${listingSection}${editorialContext}${detailGuideSection}${topAdHtml}${sourceSection}</div></main>`;
  // buildSeoPageHtml owns the single outer <main> in outside-root mode. Keep
  // this page-specific string as inner content so React mounts only its lite
  // chrome in #root and cannot replace the crawler-facing table.
  const historicalSeed = view === 'detail' && detailRow && (['closed', 'sold', 'unsold'].includes(detailRow.auctionStatus) || isRecoveredPlateObservation(detailRow))
    ? `<script type="application/json" id="${PLATE_AUCTION_DETAIL_SEED_ID}">${inlineScriptJson({ schema: 1, path: new URL(canonicalUrl).pathname, row: publicArchivedPlateAuction(detailRow) })}</script>`
    : '';
  const observationNotice = view === 'detail' && detailRow ? recoveredPlateObservationNotice(detailRow, locale) : '';
  const staticBody = body.replace(/^<main>/, '').replace(/<\/main>$/, '')
    .replace('</h1>', `</h1>${observationNotice ? `<p class="text-base leading-relaxed text-body" data-plate-observation-notice>${esc(observationNotice)}</p>` : ''}`) + historicalSeed;
  const itemListRows = view === 'directory' ? directoryPageRows : rows;
  const itemList = itemListRows.map((row, index) => ({ '@type': 'ListItem', position: index + 1, name: row.normalizedPlate, url: `${BASE_URL}${detailPathForRow(row, locale)}` }));
  const itemListTotal = view === 'directory' ? directoryRows.length : rows.length;
  const jsonLd = inlineScriptJson({ '@context': 'https://schema.org', '@type': view === 'detail' ? 'WebPage' : 'CollectionPage', name: title, url: canonicalUrl, description, inLanguage: locale, ...(snapshot.generatedAt ? { dateModified: snapshot.generatedAt } : {}), ...(view === 'detail' ? { about: { '@type': 'Thing', name: detailRow?.normalizedPlate || plate } } : { mainEntity: { '@type': 'ItemList', numberOfItems: itemListTotal, itemListElement: itemList } }) });
  const breadcrumbItems = [{ name: 'Home', path: homePath }, ...crumbParents]
    .map((crumb) => ({ name: crumb.name, item: `${BASE_URL}${crumb.path}` }))
    .concat({ name: title, item: canonicalUrl })
    .map((crumb, index) => ({ '@type': 'ListItem', position: index + 1, ...crumb }));
  const breadcrumbJsonLd = inlineScriptJson({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: breadcrumbItems });
  // P1 noindex plan (2026-10-24): a single plate shares ~100% of its text
  // with its locale siblings and with every other plate of the canton. The
  // hub, rankings, canton and directory pages stay indexable; a detail page
  // only while Search Console has shown it (see plateDetailIndexability()).
  // P1 noindex plan: deep pages of a canton listing (page 11+) stay 200 and
  // crawlable but leave the index; see shared/paginationIndexPolicy.ts.
  const robots = view === 'detail'
    ? (detailIndexable ? 'index,follow' : 'noindex,follow')
    : view === 'canton' && pageNumber
      ? paginationRobots(pageNumber)
      : 'index,follow';
  return { urlPath: urlPath.replace(/^\//, '').replace(/\/$/, ''), html: buildSeoPageHtml({ locale, title, description, canonicalUrl, hreflangHtml: alternates(view, canton, detailRow?.normalizedPlate || plate, detailRow?.vehicleType || vehicleType, pageNumber), bodyHtml: staticBody, jsonLdScripts: [jsonLd, breadcrumbJsonLd], robots, extraHeadHtml: view === 'detail' && !detailIndexable ? PLATE_AUCTION_NOINDEX_TARGET_MARKER : undefined, distDir, seoContentOutsideRoot: true, seoMainClass: 'seo-static-content plate-auction-static' }) };
}

/**
 * Which single-plate pages stay indexable (P1 noindex plan, 2026-10-24).
 *
 * A plate is decided ONCE for its four locale URLs: if Search Console showed
 * any of them in the last 90 days (`gsc.pages` in data/evidence-index.json,
 * read through TrafficEvidenceFilter.gscDemand()) the whole hreflang group
 * stays `index,follow`; otherwise every locale ships `noindex,follow` and
 * leaves the sitemap. Deciding per group keeps the alternates of an indexable
 * page pointing at indexable pages.
 *
 * Fail-safe: with the demand gate dormant (evidence missing, truncated or not
 * a 90-day window) every plate keeps its pre-P1 `index,follow`.
 *
 * Measured on the live sitemaps of 2026-10-23: 73 762 detail URLs, 162 with
 * an impression in 90 days, 0 clicks on the rest.
 */
function plateDetailIndexability(rootDir: string): (row: SnapshotRow) => boolean {
  const demand = getTrafficEvidenceFilter(rootDir).gscDemand();
  if (!demand.active) return () => true;
  return (row) => demand.hasImpressions(LOCALES.map((locale) => detailPathForRow(row, locale)));
}

export function plateAuctionsPagesPlugin(rootDir: string): Plugin {
  return { name: 'plate-auction-pages', apply: 'build', enforce: 'post', async closeBundle() {
    const distDir = np.join(rootDir, 'dist');
    if (!fs.existsSync(distDir)) return;

    // Incremental Vite builds preserve dist/ between runs. A source can move
    // from active to blocked (or a large catalogue can shrink), so rewriting
    // only the current rows leaves old detail HTML and old numbered sitemap
    // shards published. That was the source of stale GL plate URLs returning
    // 404 while still advertised by sitemap-plate-auctions-002.xml.
    cleanNamespaces(distDir, LOCALES.map((locale) => pathFor(locale, 'hub').replace(/^\/+|\/+$/g, '')));
    for (const file of fs.readdirSync(distDir)) {
      if (!/^sitemap-plate-auctions(?:-\d+)?\.xml$/.test(file)) continue;
      try {
        fs.rmSync(np.join(distDir, file), { force: true });
      } catch (err) {
        console.warn(`[plate-auction-pages] failed to remove stale ${file}`, err);
      }
    }

    // A skipped generation still has to remove artefacts from a previous
    // incremental build. Otherwise blocked or deleted rows remain published.
    if (process.env.SKIP_PLATE_AUCTION_PAGES === '1') return;

    const context = loadPlateAuctionContext(rootDir);
    const { detailRows, publishedDetailRowsByLocaleAndCanton } = context;
    const directoryCantons = new Set(detailRows.map((row) => String(row.sourceKey || row.platePrefix).toUpperCase()));
    const publishedRowsFor = (canton: string, locale: PlateLocale) =>
      publishedDetailRowsByLocaleAndCanton.get(locale)?.get(canton) || [];
    const detailIndexable = plateDetailIndexability(rootDir);
    let written = 0;
    // These pages are written straight to disk, so WriteCollector's locale
    // filter never saw them: every leg rendered all four languages (82,340
    // pages, 132 s, run 51710809723) and the locale prune then deleted three of
    // them. A leg now renders its own language in full. The leg that owns `it`
    // also ships the sitemap, whose <lastmod> is read from the HTML of every
    // listed page (sitemapDerivedLastmod.ts): there the other languages keep
    // the listed pages and lose only the unlisted ones.
    for (const locale of LOCALES) {
      const owned = shouldEmitLocale(locale);
      if (!owned && !shouldEmitLocale('it')) continue;
      for (const view of ['hub', 'rankings'] as const) {
        const rendered = renderPlateAuctionPage({ locale, view, rootDir, distDir, context });
        const out = np.join(distDir, rendered.urlPath, 'index.html'); fs.mkdirSync(np.dirname(out), { recursive: true }); fs.writeFileSync(out, rendered.html, 'utf8'); written++;
      }
      for (const canton of allPlateAuctionCantonCodes()) {
        const rendered = renderPlateAuctionPage({ locale, view: 'canton', canton, rootDir, distDir, context });
        const out = np.join(distDir, rendered.urlPath, 'index.html'); fs.mkdirSync(np.dirname(out), { recursive: true }); fs.writeFileSync(out, rendered.html, 'utf8'); written++;
        if (directoryCantons.has(canton)) {
          const directory = renderPlateAuctionPage({ locale, view: 'directory', canton, rootDir, distDir, context });
          const directoryOut = np.join(distDir, directory.urlPath, 'index.html'); fs.mkdirSync(np.dirname(directoryOut), { recursive: true }); fs.writeFileSync(directoryOut, directory.html, 'utf8'); written++;
        }
        if (!owned) continue;
        const pageCount = Math.ceil(publishedRowsFor(canton, locale).length / PLATE_AUCTION_INDEX_PAGE_SIZE);
        for (let page = 2; page <= pageCount; page++) {
          const paged = renderPlateAuctionPage({ locale, view: 'canton', canton, page, rootDir, distDir, context });
          const pagedOut = np.join(distDir, paged.urlPath, 'index.html'); fs.mkdirSync(np.dirname(pagedOut), { recursive: true }); fs.writeFileSync(pagedOut, paged.html, 'utf8'); written++;
        }
      }
      for (const row of owned ? detailRows : detailRows.filter(detailIndexable)) {
        const rendered = renderPlateAuctionPage({ locale, view: 'detail', canton: row.sourceKey || row.platePrefix, plate: row.normalizedPlate, vehicleType: row.vehicleType, rootDir, distDir, context, detailIndexable: detailIndexable(row) });
        const out = np.join(distDir, rendered.urlPath, 'index.html'); fs.mkdirSync(np.dirname(out), { recursive: true }); fs.writeFileSync(out, rendered.html, 'utf8'); written++;
      }
    }
    const sitemapUrls = LOCALES.flatMap((locale) => {
      const cantonPaths = allPlateAuctionCantonCodes().flatMap((code) => {
        // Page 2+ of a canton listing is never advertised (paginationIndexPolicy):
        // it stays reachable through the canton page's own pager.
        return [pathFor(locale, 'canton', code), ...(directoryCantons.has(code) ? [pathFor(locale, 'directory', code)] : [])];
      });
      // A noindex detail stays 200 and linked from its directory page, but is
      // not advertised: a sitemap must only list indexable URLs.
      return [pathFor(locale, 'hub'), pathFor(locale, 'rankings'), ...cantonPaths, ...detailRows.filter(detailIndexable).map((row) => detailPathForRow(row, locale))];
    });
    const sitemapShardCount = Math.max(1, Math.ceil(sitemapUrls.length / SITEMAP_SHARD_CAP));
    for (let shardIndex = 0; shardIndex < sitemapShardCount; shardIndex++) {
      const shardUrls = sitemapUrls.slice(shardIndex * SITEMAP_SHARD_CAP, (shardIndex + 1) * SITEMAP_SHARD_CAP);
      const shardBody = shardUrls.map((url) => `<url><loc>${BASE_URL}${esc(url)}</loc><changefreq>daily</changefreq></url>`).join('');
      const fileName = sitemapShardCount === 1 ? 'sitemap-plate-auctions.xml' : `sitemap-plate-auctions-${padShardIndex(shardIndex + 1)}.xml`;
      fs.writeFileSync(np.join(distDir, fileName), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${shardBody}</urlset>\n`, 'utf8');
    }
    // sitemapAliasPlugin is a core post-hook and this emitter lives in the
    // later SEO list. Refresh the index here as well so the new shard is not
    // omitted when Rollup orders two post closeBundle hooks by declaration.
    // Same entries as the alias plugin, corpus-published article sitemaps
    // included, so whichever hook writes last produces the same index.
    const discovered = await discoverSitemapIndexEntries(distDir);
    fs.writeFileSync(np.join(distDir, 'sitemap.xml'), buildSitemapIndexXml(discovered, BASE_URL), 'utf8');
    console.log(`[plate-auction-pages] Generated ${written} pages (${detailRows.filter(detailIndexable).length}/${detailRows.length} plate details indexable)`);
  } };
}
