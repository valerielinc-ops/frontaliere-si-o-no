import {
  buildEcariDetailUrl,
  extractEcariTabSection,
  fetchJson,
  fetchHtml,
  fetchPdfText,
  fetchFixedPricePdfVariants,
  FIXED_PRICE_SOURCE_CONFIGS,
  fetchGePlateAuctions,
  GE_PLATE_AUCTION_SOURCE,
  parseAiFixedPricePdfText,
  parseBsFixedPricePdfText,
  parseGlFixedPriceJson,
  parseLuFixedPricePdfText,
  parseEcariAuctionRows,
  parseUrFixedPricePdfText,
  parseZhAuctionCards,
  isExplicitlyEmptyCatalogue,
  SWISSSIGN_RSA_TLS_OV_ICA_2022_1,
  VD_BROWSER_USER_AGENT,
  withEcariEmptyState,
} from './plateAuctionsCore.js';
import { isDeepStrictEqual, promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { ASSISTED_APPLICATION_STORAGE_BUCKET } from './assistedApplicationCvCheck.js';
import { getAdminDb } from './newsletterResendWebhookCore.js';
import {
  PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY,
  resolvePlateAuctionSource,
  resolvePlateAuctionSourceStatus,
} from './plateAuctionSourceRegistry.js';
import { normalizePlateAuctionRedirectUrl } from './plateAuctionUrlNormalization.js';
import { BE_AUCTION_URLS, FR_ECARI_CATALOGUE_URL, GR_ECARI_CATALOGUE_URL, TG_AUCTION_URLS } from './plateAuctionSourceUrls.js';
import { chunkPlateAuctionWrites } from './plateAuctionBatch.js';
import {
  checkPlateAuctionQuality,
  derivePlateAuctionDataConfidence,
  observeCatalogueDisappearance,
  PLATE_AUCTION_MISSING_GRACE_MS,
  recognizeCatalogueSales,
  recognizeTimedCatalogueTurnover,
} from './plateAuctionQualityCore.js';

export const PLATE_AUCTION_COLLECTION = 'plate_auctions_current';
export const PLATE_AUCTION_HISTORY_COLLECTION = 'plate_auctions_history';
export const PLATE_AUCTION_SOURCE_COLLECTION = 'plate_auction_sources';
export const PLATE_AUCTION_API_SCHEMA = 1;
const PLATE_AUCTION_PAGE_SIZE = 1000;
const PLATE_AUCTION_MAX_ROWS = 100000;

function canonicalPlateCode(value) {
  return String(value || '').trim().toUpperCase();
}

export function resolvePublicPlateAuctionSourceKey(value, now = new Date()) {
  if (Array.isArray(value) || typeof value !== 'string') return null;
  const sourceKey = value.trim().toLowerCase();
  const source = PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY[sourceKey];
  return resolvePlateAuctionSourceStatus(source, now) === 'active' ? sourceKey : null;
}

function makeEcariConnector({ canton, plateCode, url, parserVersion = '2.0.0' }) {
  return {
    canton,
    plateCode,
    url,
    parserVersion,
    parse(html, fetchedAt) {
      return parseEcariSource(html, {
        canton,
        plateCode,
        officialAuctionUrl: url,
        fetchedAt,
      });
    },
  };
}

function makeCardConnector({ canton, plateCode, url, detailBaseUrl, fallbackUrls = [], userAgent, parserVersion = '1.1.0' }) {
  const fetchUrls = [...new Set([url, ...fallbackUrls])];
  return {
    canton,
    plateCode,
    url,
    parserVersion,
    ...(userAgent ? { userAgent } : {}),
    parse(html, fetchedAt) {
      return parseCardSource(html, {
        canton,
        plateCode,
        officialAuctionUrl: url,
        detailBaseUrl,
        fetchedAt,
      });
    },
    async fetchSource({ fetchedAt, injectedFetcher } = {}) {
      const fetchPage = injectedFetcher || fetchHtml;
      const errors = [];
      for (const fetchUrl of fetchUrls) {
        try {
          const html = await fetchPage(fetchUrl, {
            timeoutMs: 20000,
            ...(userAgent ? { userAgent } : {}),
          });
          return parseCardSource(html, {
            canton,
            plateCode,
            // Keep both the source identity and public detail links on the
            // canonical registry host when a transport alias wins.
            officialAuctionUrl: url,
            detailBaseUrl,
            fetchedAt,
          });
        } catch (error) {
          errors.push({ fetchUrl, error });
        }
      }
      if (errors.length === 1) throw errors[0].error;
      throw new Error(
        `${plateCode} card endpoints failed: ${errors.map(({ fetchUrl, error }) => `${fetchUrl} (${error instanceof Error ? error.message : String(error)})`).join('; ')}`,
        { cause: errors.at(-1)?.error },
      );
    },
  };
}

function makeFixedPriceConnector({ sourceKey, parse }) {
  const source = FIXED_PRICE_SOURCE_CONFIGS[sourceKey];
  if (!source) throw new Error(`Missing fixed-price source config: ${sourceKey}`);
  return {
    canton: source.canton,
    plateCode: source.plateCode,
    url: source.url || source.pageUrl,
    parserVersion: source.parserVersion,
    async fetchSource({ fetchedAt, injectedFetcher } = {}) {
      if (source.kind === 'json') {
        const payload = injectedFetcher
          ? await injectedFetcher(source.url, { responseType: 'json', timeoutMs: 20000 })
          : await fetchJson(source.url);
        return parse(payload, {
          canton: source.canton,
          plateCode: source.plateCode,
          officialUrl: source.officialUrl,
          officialDetailUrl: source.url,
          fetchedAt,
        });
      }
      const variants = source.pdfVariants || [{
        fallbackPdfUrl: source.fallbackPdfUrl,
        pdfUrlPattern: source.pdfUrlPattern,
      }];
      const pdfs = await fetchFixedPricePdfVariants({
        sourceKey: source.plateCode,
        pageUrl: source.pageUrl,
        variants,
        fetchPage: (url, options) => injectedFetcher
          ? injectedFetcher(url, { responseType: 'html', timeoutMs: 20000, ...options })
          : fetchHtml(url, options),
        fetchPdf: (url) => injectedFetcher
          ? injectedFetcher(url, { responseType: 'pdf-text', timeoutMs: 30000 })
          : fetchPdfText(url),
      });
      const rows = [];
      for (const { variant, pdfUrl, pdf } of pdfs) {
        rows.push(...parse(pdf, {
          canton: source.canton,
          plateCode: source.plateCode,
          officialUrl: source.officialUrl,
          officialDetailUrl: pdfUrl,
          fetchedAt,
          ...(variant.vehicleType ? { vehicleType: variant.vehicleType } : {}),
        }));
      }
      return rows;
    },
  };
}

function parseGrSource(html, fetchedAt) {
  const tabs = [
    ['tabContent1', 'active', 'auction', 'gr'],
    ['tabContent2', 'upcoming', 'future-registration', 'gr-future'],
    ['tabContent3', 'active', 'fixed-price', 'gr-fixed'],
    ['tabContent4', 'upcoming', 'wanted', 'gr-wanted'],
  ];
  return withEcariEmptyState(tabs.flatMap(([tab, auctionStatus, listingType, idPrefix]) => parseEcariAuctionRows(extractEcariTabSection(html, tab), {
    canton: 'Grigioni',
    plateCode: 'GR',
    officialAuctionUrl: GR_ECARI_CATALOGUE_URL,
    fetchedAt,
    auctionStatus,
    listingType,
    idPrefix,
    detailUrlBuilder: (sourceRecordId) => buildEcariDetailUrl(GR_ECARI_CATALOGUE_URL, sourceRecordId),
  })), html, tabs.map(([tab]) => tab));
}

const CONNECTORS = {
  ag: makeCardConnector({
    canton: 'Argovia',
    plateCode: 'AG',
    url: 'https://www.auktion-ag.ch/de/',
    detailBaseUrl: 'https://www.auktion-ag.ch',
  }),
  ai: makeFixedPriceConnector({ sourceKey: 'ai', parse: parseAiFixedPricePdfText }),
  ar: makeEcariConnector({ canton: 'Appenzello Esterno', plateCode: 'AR', url: 'https://eauktion.ar.ch/ecari-auction/ui/app/init' }),
  be: makeCardConnector({
    canton: 'Berna',
    plateCode: 'BE',
    url: BE_AUCTION_URLS[0],
    fallbackUrls: BE_AUCTION_URLS.slice(1),
    detailBaseUrl: 'https://auktion-be.ch',
  }),
  bl: makeEcariConnector({ canton: 'Basilea Campagna', plateCode: 'BL', url: 'https://eauktion.bl.ch/ecari-auction/ui/app/init' }),
  bs: makeFixedPriceConnector({ sourceKey: 'bs', parse: parseBsFixedPricePdfText }),
  fr: makeEcariConnector({ canton: 'Friburgo', plateCode: 'FR', url: FR_ECARI_CATALOGUE_URL }),
  // Ginevra: lista PDF dell'OCV su ge.ch (numeri e date, nessun prezzo);
  // Ricardo è solo un link. Gira solo quando il registry la segna `active`.
  ge: {
    canton: GE_PLATE_AUCTION_SOURCE.canton,
    plateCode: GE_PLATE_AUCTION_SOURCE.plateCode,
    url: GE_PLATE_AUCTION_SOURCE.pageUrl,
    parserVersion: GE_PLATE_AUCTION_SOURCE.parserVersion,
    fetchSource({ fetchedAt, injectedFetcher } = {}) {
      return fetchGePlateAuctions({ fetchedAt, now: new Date(fetchedAt), injectedFetcher });
    },
  },
  gl: makeFixedPriceConnector({ sourceKey: 'gl', parse: parseGlFixedPriceJson }),
  gr: {
    canton: 'Grigioni',
    plateCode: 'GR',
    url: GR_ECARI_CATALOGUE_URL,
    parserVersion: '2.0.0',
    parse: parseGrSource,
    async fetchSource({ fetchedAt, injectedFetcher } = {}) {
      const fetchPage = injectedFetcher || fetchHtml;
      // eCari can answer a transient maintenance shell with HTTP 200. A
      // second semantic read lets the Cloud Function recover before it marks
      // the relay source degraded; an explicit empty catalogue still returns
      // immediately and remains authoritative.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const html = await fetchPage(GR_ECARI_CATALOGUE_URL, { timeoutMs: 20000 });
        const rows = parseGrSource(html, fetchedAt);
        if (rows.length > 0 || isExplicitlyEmptyCatalogue(rows) || attempt === 1) return rows;
      }
      return [];
    },
  },
  nw: makeEcariConnector({ canton: 'Nidvaldo', plateCode: 'NW', url: 'https://ecarinwprod.ilz.info/ecari-auction/ui/app/init?locale=de_CH' }),
  ow: makeEcariConnector({ canton: 'Obvaldo', plateCode: 'OW', url: 'https://ecariowprod.ilz.info/ecari-auction/ui/app/init?locale=de_CH' }),
  so: makeEcariConnector({ canton: 'Soletta', plateCode: 'SO', url: 'https://eauktion.so.ch/ecari-auction/ui/app/init?locale=de_CH' }),
  vs: {
    canton: 'Vallese',
    plateCode: 'VS',
    url: 'https://ecari.vs.ch/ecari-auction/ui/app/init?locale=fr_CH',
    parserVersion: '2.0.0',
    parse(html, fetchedAt) {
      const tabs = [
        ['tabContent1', 'active', 'auction', 'vs'],
        ['tabContent2', 'upcoming', 'future-registration', 'vs-future'],
        ['tabContent4', 'upcoming', 'wanted', 'vs-wanted'],
      ];
      return withEcariEmptyState(tabs.flatMap(([tab, status, listingType, idPrefix]) => parseEcariAuctionRows(extractEcariTabSection(html, tab), {
        canton: 'Vallese',
        plateCode: 'VS',
        officialAuctionUrl: 'https://ecari.vs.ch/ecari-auction/ui/app/init?locale=fr_CH',
        fetchedAt,
        auctionStatus: status,
        listingType,
        idPrefix,
        detailUrlBuilder: (sourceRecordId) => buildEcariDetailUrl('https://ecari.vs.ch/ecari-auction/ui/app/init?locale=fr_CH', sourceRecordId),
      })), html, tabs.map(([tab]) => tab));
    },
  },
  vd: makeCardConnector({
    canton: 'Vaud',
    plateCode: 'VD',
    url: 'https://www.encheres-vd.ch/fr/',
    detailBaseUrl: 'https://www.encheres-vd.ch',
    userAgent: VD_BROWSER_USER_AGENT,
  }),
  ti: {
    canton: 'Ticino',
    plateCode: 'TI',
    url: 'https://www.carieauktion.ti.ch/ecari-auktion/',
    parserVersion: '2.0.0',
    parse(html, fetchedAt) {
      const tabs = [
        ['tabContent1', 'active', 'auction', 'ti'],
        ['tabContent2', 'upcoming', 'future-registration', 'ti-future'],
        ['tabContent3', 'active', 'fixed-price', 'ti-fixed'],
        ['tabContent4', 'upcoming', 'wanted', 'ti-wanted'],
      ];
      return withEcariEmptyState(tabs.flatMap(([tab, auctionStatus, listingType, idPrefix]) => parseEcariAuctionRows(extractEcariTabSection(html, tab), {
        canton: 'Ticino',
        plateCode: 'TI',
        officialAuctionUrl: 'https://www.carieauktion.ti.ch/ecari-auktion/',
        fetchedAt,
        auctionStatus,
        listingType,
        idPrefix,
        detailUrlBuilder: (sourceRecordId) => buildEcariDetailUrl('https://www.carieauktion.ti.ch/ecari-auktion/', sourceRecordId),
      })), html, tabs.map(([tab]) => tab));
    },
  },
  lu: makeFixedPriceConnector({ sourceKey: 'lu', parse: parseLuFixedPricePdfText }),
  ur: makeFixedPriceConnector({ sourceKey: 'ur', parse: parseUrFixedPricePdfText }),
  zh: {
    canton: 'Zurigo',
    plateCode: 'ZH',
    url: 'https://www.auktion.stva.zh.ch/de/?plate_sub_type=&plate_type=car',
    parserVersion: '1.0.0',
    parse(html, fetchedAt) {
      return parseZhAuctionCards(html, {
        fetchedAt,
        officialAuctionUrl: 'https://www.auktion.stva.zh.ch/de/?plate_sub_type=&plate_type=car',
        detailBaseUrl: 'https://www.auktion.stva.zh.ch',
      });
    },
  },
  sg: {
    canton: 'San Gallo',
    plateCode: 'SG',
    url: 'https://egov.stva.sg.ch/ecari-auction/ui/app/init',
    parserVersion: '2.0.0',
    parse(html, fetchedAt) {
      return parseEcariSource(html, {
        canton: 'San Gallo',
        plateCode: 'SG',
        officialAuctionUrl: 'https://egov.stva.sg.ch/ecari-auction/ui/app/init',
        fetchedAt,
      });
    },
  },
  sz: {
    canton: 'Svitto',
    plateCode: 'SZ',
    url: 'https://cariegov.sz.ch/ecari-auction/ui/app/init',
    parserVersion: '2.0.0',
    parse(html, fetchedAt) {
      return parseEcariSource(html, {
        canton: 'Svitto',
        plateCode: 'SZ',
        officialAuctionUrl: 'https://cariegov.sz.ch/ecari-auction/ui/app/init',
        fetchedAt,
      });
    },
  },
  sh: {
    canton: 'Sciaffusa',
    plateCode: 'SH',
    url: 'https://www.auktion-stva.sh.ch/de/',
    parserVersion: '1.1.0',
    parse(html, fetchedAt) {
      return parseCardSource(html, {
        canton: 'Sciaffusa',
        plateCode: 'SH',
        officialAuctionUrl: 'https://www.auktion-stva.sh.ch/de/',
        detailBaseUrl: 'https://www.auktion-stva.sh.ch',
        fetchedAt,
      });
    },
  },
  tg: makeCardConnector({
    canton: 'Turgovia',
    plateCode: 'TG',
    url: TG_AUCTION_URLS[0],
    fallbackUrls: TG_AUCTION_URLS.slice(1),
    detailBaseUrl: 'https://auktion.tg.ch',
  }),
};

const ECARI_TABS = [
  ['tabContent1', 'active', 'auction', 'auction'],
  ['tabContent2', 'upcoming', 'future-registration', 'future'],
  ['tabContent3', 'active', 'fixed-price', 'fixed'],
  ['tabContent4', 'upcoming', 'wanted', 'wanted'],
];

function parseEcariSource(html, { canton, plateCode, officialAuctionUrl, fetchedAt, tabs = ECARI_TABS }) {
  return withEcariEmptyState(tabs.flatMap(([tabContentId, auctionStatus, listingType, idSuffix]) => parseEcariAuctionRows(
    extractEcariTabSection(html, tabContentId),
    {
      canton,
      plateCode,
      officialAuctionUrl,
      fetchedAt,
      auctionStatus,
      listingType,
      idPrefix: idSuffix === 'auction' ? plateCode.toLowerCase() : `${plateCode.toLowerCase()}-${idSuffix}`,
      detailUrlBuilder: (sourceRecordId) => buildEcariDetailUrl(officialAuctionUrl, sourceRecordId),
    },
  )), html, tabs.map(([tabContentId]) => tabContentId));
}

function parseCardSource(html, { canton, plateCode, officialAuctionUrl, detailBaseUrl, fetchedAt }) {
  return parseZhAuctionCards(html, {
    fetchedAt,
    officialAuctionUrl,
    detailBaseUrl,
    sourceKey: plateCode,
    canton,
    platePrefix: plateCode,
  });
}

function timestampValue(value) {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return undefined;
}

function timestampMs(value) {
  const normalized = timestampValue(value);
  if (!normalized) return undefined;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** The stamps a listing receives from every fetch that still finds it. */
const PLATE_AUCTION_LISTING_STAMP_FIELDS = ['sourceFetchedAt', 'lastVerifiedAt', 'lastSeenAt'];

/**
 * The refresh does not rewrite a current row that a fetch found unchanged
 * (~16'700 writes per run just to move three dates, 2026-12-26). The proof
 * that the row was still listed is `rowsListedAt` on its source document: the
 * last fetch whose rows were all written. After that fetch every live row
 * without `missingSince` was in the catalogue, because an absent one is
 * closed, deleted or stamped, so its stamps are read from there. Closed and
 * missing rows keep the stamps of the last fetch that listed them.
 */
function withListingStamps(row, rowsListedAt) {
  const listedAt = timestampValue(rowsListedAt);
  const listedMs = timestampMs(rowsListedAt);
  if (listedMs === undefined || !['active', 'upcoming'].includes(row.auctionStatus) || row.missingSince !== undefined) return row;
  const behind = PLATE_AUCTION_LISTING_STAMP_FIELDS.filter((field) => !(timestampMs(row[field]) >= listedMs));
  return behind.length === 0 ? row : { ...row, ...Object.fromEntries(behind.map((field) => [field, listedAt])) };
}

function closeExpiredObservation(row, now) {
  if (!row || !['active', 'upcoming'].includes(row.auctionStatus)) return null;
  const endsAt = timestampMs(row.endsAt);
  if (endsAt === undefined || endsAt > now.getTime()) return null;
  return {
    ...row,
    auctionStatus: 'closed',
    closedAt: row.closedAt || row.endsAt,
    // A deadline is not a sale result. Keep the record in history without
    // manufacturing a final price or ranking it as a verified sale.
    dataConfidence: row.dataConfidence === 'verified' ? 'partial' : row.dataConfidence,
  };
}

function publicAuction(value) {
  if (!value || typeof value !== 'object') return null;
  const sourceFetchedAt = timestampValue(value.sourceFetchedAt);
  const lastVerifiedAt = timestampValue(value.lastVerifiedAt);
  if (!sourceFetchedAt || !lastVerifiedAt || typeof value.id !== 'string') return null;
  const allowed = [
    'id', 'sourceKey', 'sourceRecordId', 'canton', 'platePrefix', 'plateNumber', 'normalizedPlate',
    'listingType', 'vehicleType', 'auctionStatus', 'currentBidChf', 'startingPriceChf', 'finalPriceChf',
    'bidCount', 'minimumIncrementChf', 'startsAt', 'endsAt', 'closedAt', 'officialAuctionUrl',
    'officialDetailUrl', 'firstSeenAt', 'lastSeenAt', 'finalPriceVerifiedAt', 'sourceCategory',
    'platePattern', 'dataConfidence', 'rawSnapshotHash',
  ];
  const output = {};
  for (const key of allowed) {
    if (value[key] !== undefined && value[key] !== null && (typeof value[key] !== 'object' || typeof value[key].toDate !== 'function')) output[key] = value[key];
  }
  output.sourceFetchedAt = sourceFetchedAt;
  output.lastVerifiedAt = lastVerifiedAt;
  for (const key of ['startsAt', 'endsAt', 'closedAt', 'firstSeenAt', 'lastSeenAt', 'finalPriceVerifiedAt']) {
    const normalized = timestampValue(value[key]);
    if (normalized) output[key] = normalized;
  }
  // Explicitly delete fields that a source may have written by mistake.
  delete output.lastBidder;
  delete output.bidder;
  delete output.winner;
  delete output.winnerName;
  if (typeof output.officialAuctionUrl === 'string') output.officialAuctionUrl = normalizePlateAuctionRedirectUrl(output.officialAuctionUrl);
  if (typeof output.officialDetailUrl === 'string') output.officialDetailUrl = normalizePlateAuctionRedirectUrl(output.officialDetailUrl);
  return output;
}

function publicSource(value) {
  if (!value || typeof value !== 'object') return null;
  const allowed = [
    'canton', 'plateCode', 'officialUrl', 'accessMethod', 'fetchFrequency', 'timezone',
    'parserVersion', 'availableFields', 'rateLimit', 'termsOfUse', 'owner', 'status',
    'rowCount', 'errorCode', 'notes',
  ];
  const output = {};
  for (const key of allowed) {
    if (value[key] !== undefined && value[key] !== null) output[key] = value[key];
  }
  for (const key of ['lastFetchedAt', 'lastSuccessAt', 'lastCheckedAt']) {
    const normalized = timestampValue(value[key]);
    if (normalized) output[key] = normalized;
  }
  delete output.lastBidder;
  delete output.bidder;
  delete output.winner;
  delete output.winnerName;
  if (typeof output.officialUrl === 'string') output.officialUrl = normalizePlateAuctionRedirectUrl(output.officialUrl);
  return output;
}

async function readPaginatedDocuments({ firstQuery, nextQuery, pageSize, maxRows = PLATE_AUCTION_MAX_ROWS, label }) {
  const documents = [];
  let query = firstQuery;
  while (true) {
    const snapshot = await query.get();
    const pageDocuments = Array.isArray(snapshot?.docs) ? snapshot.docs : [];
    if (documents.length + pageDocuments.length > maxRows) {
      throw new Error(`${label} pagination limit`);
    }
    documents.push(...pageDocuments);
    if (pageDocuments.length < pageSize) return documents;
    const lastDocument = pageDocuments[pageDocuments.length - 1];
    if (!lastDocument || typeof nextQuery !== 'function') {
      throw new Error(`${label} pagination unavailable`);
    }
    query = nextQuery(lastDocument);
  }
}

async function readCollection(db, collection, options = {}) {
  // Keep callers using the historical numeric second argument safe while the
  // paginated reader accepts named limits. A number means maxRows, as it did
  // before pagination was introduced.
  const { pageSize = PLATE_AUCTION_PAGE_SIZE, maxRows = PLATE_AUCTION_MAX_ROWS } = typeof options === 'number'
    ? { maxRows: options }
    : (options || {});
  const collectionRef = db.collection(collection);
  if (typeof collectionRef.orderBy !== 'function') {
    const snapshot = await collectionRef.limit(maxRows).get();
    if (Array.isArray(snapshot?.docs) && snapshot.docs.length >= maxRows) {
      throw new Error(`${collection} pagination unavailable`);
    }
    return (snapshot.docs || []).map((doc) => ({ id: doc.id, ...doc.data() }));
  }
  const ordered = collectionRef.orderBy('__name__');
  const documents = await readPaginatedDocuments({
    firstQuery: ordered.limit(pageSize),
    nextQuery: (lastDocument) => ordered.startAfter(lastDocument).limit(pageSize),
    pageSize,
    maxRows,
    label: collection,
  });
  return documents.map((doc) => ({ id: doc.id, ...doc.data() }));
}

async function readSourceRows(db, sourceKey) {
  const collectionRef = db.collection(PLATE_AUCTION_COLLECTION);
  const canonicalSourceKey = canonicalPlateCode(sourceKey);
  // Rows written by the current collector use the canonical uppercase code,
  // while older Firestore documents can still carry the lowercase key. The
  // full snapshot already normalizes both forms at its public boundary; the
  // source-scoped relay must do the same or it can publish source metadata with
  // no matching rows (rowCount > 0, auctions: []).
  const storedKeys = [...new Set([canonicalSourceKey, canonicalSourceKey.toLowerCase()])];
  const pages = await Promise.all(storedKeys.map(async (storedKey) => {
    const filtered = collectionRef.where('sourceKey', '==', storedKey);
    if (typeof filtered.orderBy !== 'function') {
      const snapshot = await filtered.limit(PLATE_AUCTION_MAX_ROWS).get();
      if (Array.isArray(snapshot?.docs) && snapshot.docs.length >= PLATE_AUCTION_MAX_ROWS) {
        throw new Error(`plate-auctions:${sourceKey} pagination unavailable`);
      }
      return snapshot.docs || [];
    }
    const ordered = filtered.orderBy('__name__');
    return readPaginatedDocuments({
      firstQuery: ordered.limit(PLATE_AUCTION_PAGE_SIZE),
      nextQuery: (lastDocument) => ordered.startAfter(lastDocument).limit(PLATE_AUCTION_PAGE_SIZE),
      pageSize: PLATE_AUCTION_PAGE_SIZE,
      maxRows: PLATE_AUCTION_MAX_ROWS,
      label: `plate-auctions:${sourceKey}`,
    });
  }));
  const documents = new Map();
  for (const page of pages) {
    for (const document of page) documents.set(document.id, document);
  }
  if (documents.size > PLATE_AUCTION_MAX_ROWS) {
    throw new Error(`plate-auctions:${sourceKey} pagination limit`);
  }
  return [...documents.values()].sort((left, right) => String(left.id).localeCompare(String(right.id)));
}

/**
 * `currentRows`: the rows of plate_auctions_current when the caller already
 * holds them (the refresh, right after writing them); otherwise they are read.
 */
export async function getPublicPlateAuctionSnapshot(db = getAdminDb(), now = new Date(), { currentRows } = {}) {
  const [auctionRows, sourceRows] = await Promise.all([
    // Basel-Stadt publishes a large official fixed-price catalogue. Read all
    // pages and fail closed above the defensive cap instead of silently
    // truncating the public snapshot.
    currentRows || readCollection(db, PLATE_AUCTION_COLLECTION),
    readCollection(db, PLATE_AUCTION_SOURCE_COLLECTION, { pageSize: 50, maxRows: 50 }),
  ]);
  let historyRows = [];
  try {
    historyRows = await db.collection(PLATE_AUCTION_HISTORY_COLLECTION)
      .orderBy('sourceFetchedAt', 'desc')
      .limit(5000)
      .get()
      .then((snapshot) => snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
  } catch (error) {
    // History is an enhancement over the current feed. A missing index or a
    // first deployment must not take the live catalogue down with it.
    console.warn('[getPublicPlateAuctionSnapshot:history]', error instanceof Error ? error.message : String(error));
  }
  const activeSourceCodes = new Set(Object.values(PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY)
    .filter((source) => resolvePlateAuctionSourceStatus(source, now) === 'active')
    .map((source) => canonicalPlateCode(source.plateCode)));
  const rowsListedAtBySource = new Map(sourceRows.map((source) => [canonicalPlateCode(source.id), source.rowsListedAt]));
  const auctions = auctionRows
    .map((row) => withListingStamps(row, rowsListedAtBySource.get(canonicalPlateCode(row.sourceKey || row.platePrefix))))
    .map(publicAuction).filter(Boolean)
    .filter((auction) => activeSourceCodes.has(canonicalPlateCode(auction.sourceKey || auction.platePrefix)))
    .map((auction) => {
    const closed = closeExpiredObservation(auction, now);
    return closed ? publicAuction(closed) : auction;
  }).filter(Boolean);
  const history = historyRows.map(publicAuction).filter(Boolean)
    .filter((auction) => activeSourceCodes.has(canonicalPlateCode(auction.sourceKey || auction.platePrefix)));
  const sources = Object.fromEntries(Object.entries(PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY)
    .map(([key, source]) => [key, { ...resolvePlateAuctionSource(source, now), rowCount: 0 }]));
  for (const source of sourceRows) {
    const publicValue = publicSource(source);
    if (!publicValue) continue;
    const registrySource = PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY[source.id];
    const effectiveRegistrySource = resolvePlateAuctionSource(registrySource, now);
    if (effectiveRegistrySource && effectiveRegistrySource.status !== 'active') {
      // A stale Firestore document must not resurrect a source that the
      // registry has explicitly blocked or marked as having no public
      // catalogue. Keep the last check timestamp, but publish the registry
      // state and zero current rows immediately after deployment.
      sources[source.id] = {
        ...effectiveRegistrySource,
        rowCount: 0,
        ...(publicValue.lastCheckedAt ? { lastCheckedAt: publicValue.lastCheckedAt } : {}),
      };
    } else {
      sources[source.id] = publicValue;
    }
  }
  return {
    schema: PLATE_AUCTION_API_SCHEMA,
    complete: true,
    generatedAt: now.toISOString(),
    sources,
    auctions,
    history,
    counts: {
      active: auctions.filter((auction) => auction.auctionStatus === 'active').length,
      upcoming: auctions.filter((auction) => auction.auctionStatus === 'upcoming').length,
      closed: auctions.filter((auction) => ['closed', 'sold', 'unsold'].includes(auction.auctionStatus)).length,
      finalsVerified: auctions.filter((auction) => ['closed', 'sold', 'unsold'].includes(auction.auctionStatus)
        && auction.dataConfidence === 'verified'
        && typeof auction.finalPriceChf === 'number'
        && typeof auction.finalPriceVerifiedAt === 'string').length,
      cantonsWithData: new Set(auctions.map((auction) => auction.sourceKey || auction.platePrefix)).size,
    },
  };
}

/**
 * Build only the source requested by the static relay. The full endpoint is
 * intentionally retained for browser/corpus consumers, but a relay fallback
 * must not rebuild the 17k-row catalogue just to recover FR, TI or SZ after a
 * cold start or a missing published object.
 */
export async function getPublicPlateAuctionSourceSnapshot({ db = getAdminDb(), sourceKey, now = new Date() } = {}) {
  const normalizedSourceKey = resolvePublicPlateAuctionSourceKey(sourceKey, now);
  if (!normalizedSourceKey) throw new Error(`Unknown active plate-auction source: ${String(sourceKey || '')}`);
  const registrySource = resolvePlateAuctionSource(PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY[normalizedSourceKey], now);
  const sourceCode = canonicalPlateCode(registrySource.plateCode);
  const [auctionRows, sourceRows] = await Promise.all([
    readSourceRows(db, sourceCode),
    readCollection(db, PLATE_AUCTION_SOURCE_COLLECTION, { pageSize: 50, maxRows: 50 }),
  ]);
  const sourceDocument = sourceRows.find((source) => String(source.id || '').toLowerCase() === normalizedSourceKey);
  const publicValue = publicSource(sourceDocument);
  const source = registrySource.status !== 'active'
    ? {
      ...registrySource,
      rowCount: 0,
      ...(publicValue?.lastCheckedAt ? { lastCheckedAt: publicValue.lastCheckedAt } : {}),
    }
    : publicValue || { ...registrySource, rowCount: 0 };
  const auctions = sourceDocument && registrySource.status === 'active' && sourceDocument.status === 'active'
    ? auctionRows.map((doc) => withListingStamps({ id: doc.id, ...doc.data() }, sourceDocument.rowsListedAt)).map(publicAuction).filter(Boolean).map((auction) => {
      const closed = closeExpiredObservation(auction, now);
      return closed ? publicAuction(closed) : auction;
    }).filter(Boolean)
    : [];
  return {
    schema: PLATE_AUCTION_API_SCHEMA,
    complete: true,
    generatedAt: now.toISOString(),
    sources: { [normalizedSourceKey]: source },
    auctions,
    history: [],
    counts: {
      active: auctions.filter((auction) => auction.auctionStatus === 'active').length,
      upcoming: auctions.filter((auction) => auction.auctionStatus === 'upcoming').length,
      closed: auctions.filter((auction) => ['closed', 'sold', 'unsold'].includes(auction.auctionStatus)).length,
      finalsVerified: auctions.filter((auction) => ['closed', 'sold', 'unsold'].includes(auction.auctionStatus)
        && auction.dataConfidence === 'verified'
        && typeof auction.finalPriceChf === 'number'
        && typeof auction.finalPriceVerifiedAt === 'string').length,
      cantonsWithData: auctions.length > 0 ? 1 : 0,
    },
  };
}

/**
 * How long one instance reuses a built snapshot: the same 5 minutes the
 * response already declares in `Cache-Control: max-age=300`.
 *
 * One build reads the whole current collection (17'613 rows on 2026-10-01)
 * plus 5'000 history rows, about 22'700 billed Firestore reads. Built per
 * request, a crawler from Tencent Cloud (~500 calls/hour every night from
 * 2026-09-29) turned that into 75-90 M reads a day, ~32-38 USD/day on the
 * "Cloud Firestore Read Ops Zurich" SKU, while concurrent builds overran
 * 256 MiB and ~80% of the calls ended 500/503 with their reads still billed.
 *
 * The refresh takes ~2.5 minutes, so a run triggered by
 * scripts/ci/run-plate-auctions-function.mjs is visible here within ~7.5
 * minutes, inside that script's 12-minute polling window.
 */
export const PLATE_AUCTION_SNAPSHOT_CACHE_MS = 5 * 60 * 1000;

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);
let cachedSnapshotBody = null;
let pendingSnapshotBody = null;
const cachedSourceBodies = new Map();
const pendingSourceBodies = new Map();

function hasExpiredFinitePlateAuctionSource(now) {
  return Object.values(PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY)
    .some((source) => source.status === 'active' && resolvePlateAuctionSourceStatus(source, now) !== 'active');
}

/**
 * Where refreshPlateAuctions publishes the built public snapshot, gzip-
 * compressed, in the project's default bucket (same region as the function).
 *
 * The per-instance cache above only helps warm instances. On 2026-10-02,
 * with every page view already on the static CDN file, the calls left (~4 an
 * hour from Googlebot rendering with a cached old bundle, ~3 from the corpus
 * publisher) were minutes apart: most found a cold or expired instance and
 * rebuilt the snapshot from Firestore, ~22'700 reads each, 140-180k reads an
 * hour in total. Reading this object instead costs one storage operation.
 */
export const PLATE_AUCTION_SNAPSHOT_OBJECT = 'plate-auctions/public-snapshot.json.gz';
/**
 * Beyond this age the published object means a stopped refresh (four runs a
 * day, 6 h apart): the function rebuilds from Firestore instead of serving it.
 */
export const PLATE_AUCTION_PUBLISHED_SNAPSHOT_MAX_AGE_MS = 8 * 60 * 60 * 1000;

function snapshotFile(bucket) {
  return (bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET)).file(PLATE_AUCTION_SNAPSHOT_OBJECT);
}

/**
 * Build the public snapshot and publish it for getPlateAuctions. Called at the
 * end of every refresh, when the collection has just changed.
 */
export async function publishPublicPlateAuctionSnapshot({ db, bucket, currentRows } = {}) {
  const snapshot = await getPublicPlateAuctionSnapshot(db, new Date(), { currentRows });
  const compressed = await gzipAsync(Buffer.from(JSON.stringify(snapshot)));
  await snapshotFile(bucket).save(compressed, { resumable: false, contentType: 'application/gzip' });
  return { generatedAt: snapshot.generatedAt, auctions: snapshot.auctions.length, bytes: compressed.length };
}

/**
 * The published snapshot as `{ body, gzip }`, or null when it is missing,
 * unreadable, older than PLATE_AUCTION_PUBLISHED_SNAPSHOT_MAX_AGE_MS or dated
 * in the future: the caller then rebuilds from Firestore, as before.
 */
export async function loadPublishedPlateAuctionSnapshot({ bucket, now = Date.now } = {}) {
  let compressed;
  try {
    [compressed] = await snapshotFile(bucket).download();
  } catch (error) {
    if (error?.code !== 404) console.warn('[plateAuctions:snapshot]', error instanceof Error ? error.message : String(error));
    return null;
  }
  let body;
  try {
    body = await gunzipAsync(compressed);
  } catch {
    return null;
  }
  // generatedAt is the third key JSON.stringify emits: no full parse needed.
  const generatedMs = Date.parse(/"generatedAt":"([^"]+)"/.exec(body.subarray(0, 256).toString('utf8'))?.[1]);
  const nowMs = now();
  if (!Number.isFinite(generatedMs) || generatedMs > nowMs || nowMs - generatedMs > PLATE_AUCTION_PUBLISHED_SNAPSHOT_MAX_AGE_MS) return null;
  return { body, gzip: compressed };
}

/**
 * The serialized public snapshot, refreshed at most once per TTL per instance,
 * as `{ body, gzip }`: from the object refreshPlateAuctions publishes, or, when
 * that is unusable, built from Firestore. Concurrent callers share the load in
 * flight (single-flight), so a burst costs one load instead of one per
 * request. A failed load is not cached: the next request retries.
 *
 * The gzip copy is made once per build. Uncompressed, every answered call was
 * ~16.5 MB of Cloud Run internet egress (25.6 GB on 2026-09-30); JSON rows
 * with repeated keys compress by an order of magnitude.
 *
 * `bucket: null` skips the published object (tests that only exercise the
 * Firestore build).
 */
export function getCachedPublicPlateAuctionSnapshotBody({ db, bucket, now = Date.now, ttlMs = PLATE_AUCTION_SNAPSHOT_CACHE_MS } = {}) {
  const nowMs = now();
  const expiredFiniteSession = hasExpiredFinitePlateAuctionSource(new Date(nowMs));
  if (cachedSnapshotBody
    && cachedSnapshotBody.expiresAt > nowMs
    && cachedSnapshotBody.expiredFiniteSession === expiredFiniteSession) {
    return Promise.resolve(cachedSnapshotBody.bodies);
  }
  if (!pendingSnapshotBody) {
    pendingSnapshotBody = (async () => {
      let bodies = bucket === null || expiredFiniteSession ? null : await loadPublishedPlateAuctionSnapshot({ bucket, now });
      if (!bodies) {
        const body = Buffer.from(JSON.stringify(await getPublicPlateAuctionSnapshot(db, new Date(nowMs))));
        bodies = { body, gzip: await gzipAsync(body) };
      }
      cachedSnapshotBody = { bodies, expiresAt: now() + ttlMs, expiredFiniteSession };
      return bodies;
    })().finally(() => {
      pendingSnapshotBody = null;
    });
  }
  return pendingSnapshotBody;
}

/**
 * True when an Accept-Encoding header names gzip with a non-zero quality.
 * Only the explicit token counts: a missing header or `*` gets the plain body,
 * which every client can read.
 */
export function acceptsGzip(acceptEncoding) {
  for (const part of String(acceptEncoding || '').split(',')) {
    const [coding, ...params] = part.split(';').map((value) => value.trim().toLowerCase());
    if (coding !== 'gzip') continue;
    const quality = params.find((param) => param.startsWith('q='));
    return !quality || Number(quality.slice(2)) > 0;
  }
  return false;
}

/** Test seam: forget the per-instance snapshot cache. */
export function resetPublicPlateAuctionSnapshotCache() {
  cachedSnapshotBody = null;
  pendingSnapshotBody = null;
  cachedSourceBodies.clear();
  pendingSourceBodies.clear();
}

export function getCachedPublicPlateAuctionSourceBody({
  sourceKey,
  db,
  now = Date.now,
  ttlMs = PLATE_AUCTION_SNAPSHOT_CACHE_MS,
  bypassCache = false,
} = {}) {
  const normalizedSourceKey = resolvePublicPlateAuctionSourceKey(sourceKey, new Date(now()));
  if (!normalizedSourceKey) return Promise.reject(new Error(`Unknown active plate-auction source: ${String(sourceKey || '')}`));
  const cached = cachedSourceBodies.get(normalizedSourceKey);
  if (!bypassCache && cached && cached.expiresAt > now()) return Promise.resolve(cached.bodies);
  const pendingEntry = pendingSourceBodies.get(normalizedSourceKey);
  // A normal request may share a forced refresh already in flight. A forced
  // request must not share an older normal build: that build may have started
  // before the collector's source refresh completed.
  if (pendingEntry && (!bypassCache || pendingEntry.bypassCache)) return pendingEntry.promise;

  const entry = { bypassCache, promise: null };
  const pending = (async () => {
    const snapshot = await getPublicPlateAuctionSourceSnapshot({ db, sourceKey: normalizedSourceKey, now: new Date(now()) });
    const body = Buffer.from(JSON.stringify(snapshot));
    const bodies = { body, gzip: await gzipAsync(body) };
    // An older normal build can finish after a forced refresh has started;
    // only the current entry may repopulate the cache with its result.
    if (pendingSourceBodies.get(normalizedSourceKey) === entry) {
      cachedSourceBodies.set(normalizedSourceKey, { bodies, expiresAt: now() + ttlMs });
    }
    return bodies;
  })();
  entry.promise = pending;
  pendingSourceBodies.set(normalizedSourceKey, entry);
  pending.then(
    () => {
      if (pendingSourceBodies.get(normalizedSourceKey) === entry) pendingSourceBodies.delete(normalizedSourceKey);
    },
    () => {
      if (pendingSourceBodies.get(normalizedSourceKey) === entry) pendingSourceBodies.delete(normalizedSourceKey);
    },
  );
  return pending;
}

function sourceDocument(sourceKey, config, fetchedAt, patch = {}) {
  const registrySource = PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY[sourceKey] || {};
  return {
    canton: registrySource.canton || config.canton,
    plateCode: registrySource.plateCode || config.plateCode,
    officialUrl: registrySource.officialUrl || config.url,
    accessMethod: registrySource.accessMethod || 'html-scrape',
    fetchFrequency: registrySource.fetchFrequency || 'PT6H',
    timezone: registrySource.timezone || 'Europe/Zurich',
    parserVersion: registrySource.parserVersion || config.parserVersion,
    availableFields: registrySource.availableFields || [],
    rateLimit: registrySource.rateLimit || 'collector capped at four fetches/day',
    termsOfUse: registrySource.termsOfUse || 'review source terms before increasing frequency',
    owner: registrySource.owner || 'platform',
    ...(registrySource.notes ? { notes: registrySource.notes } : {}),
    lastFetchedAt: fetchedAt,
    lastCheckedAt: fetchedAt,
    ...patch,
  };
}

/**
 * Sources whose fetch and Firestore write dominate the run (BS: ~16'000 rows)
 * go last, so a slow or failing heavy source can never leave the small
 * catalogues after it — SZ, FR and TI among them, which the static collector
 * reads through the API relay — on an old snapshot.
 */
const PLATE_AUCTION_HEAVY_SOURCES = new Set(['bs']);

export function plateAuctionRefreshOrder(keys) {
  return [
    ...keys.filter((key) => !PLATE_AUCTION_HEAVY_SOURCES.has(key)),
    ...keys.filter((key) => PLATE_AUCTION_HEAVY_SOURCES.has(key)),
  ];
}

/**
 * @param {{db?: any, fetcher?: (url: string, options?: Record<string, unknown>) => Promise<any>, now?: Date}} options
 */
/**
 * Fields every fetch rewrites even when nothing about the listing changed.
 * Consecutive history copies of an unchanged plate differ only in these
 * (measured 2026-10-01 on ag-58771 and ai-2952); a new bid also moves
 * `bidCount`, `currentBidChf` and `rawSnapshotHash`.
 */
const PLATE_AUCTION_FETCH_STAMP_FIELDS = new Set(['id', 'sourceFetchedAt', 'lastVerifiedAt', 'lastSeenAt', 'firstSeenAt', 'missingSince']);

/**
 * Provenance links: where a row was read from, not what the auction says.
 * Fixed-price sources read from a PDF put the URL of the current edition in
 * `officialDetailUrl`. When Basilea Citta published a new catalogue
 * (`wuko-pw-35.pdf` -> `wuko-pw-36.pdf`, 2026-10-02 11:47 UTC) it changed on
 * every one of ~16'400 rows and the refresh copied 16'388 of them into
 * plate_auctions_history. In a sample of 40 of those copies, 37 differed from
 * the previous one only by `officialDetailUrl` (all BS); the other 3 were real
 * bids on AG (`bidCount`, `currentBidChf`, `rawSnapshotHash`). The current row
 * is still rewritten when one of these links changes (see
 * `currentRowNeedsWrite`), so the new URL reaches plate_auctions_current.
 */
const PLATE_AUCTION_SOURCE_LINK_FIELDS = new Set(['officialDetailUrl']);

/**
 * True when an observation differs from the stored current row in anything
 * but the fetch stamps, or when there is no stored row. Each refresh used to
 * copy every row into plate_auctions_history, four times a day: ~68'600
 * documents a day, of which 19-26% differed from the previous copy (audit of
 * 2026-10-01), and the collection had grown to 444'412 documents. A value the
 * comparison cannot prove equal counts as a change, so the worst case is the
 * old behaviour, never a lost observation.
 */
export function plateAuctionObservationChanged(record, old) {
  if (!old) return true;
  for (const key of new Set([...Object.keys(record), ...Object.keys(old)])) {
    if (PLATE_AUCTION_FETCH_STAMP_FIELDS.has(key) || PLATE_AUCTION_SOURCE_LINK_FIELDS.has(key)) continue;
    if (!isDeepStrictEqual(record[key], old[key])) return true;
  }
  return false;
}

/**
 * True when plate_auctions_current has to be written for a listed row. A live
 * row equal to the stored one is skipped: only its listing stamps moved, and
 * those come from the source document (`withListingStamps`). Anything that
 * mechanism does not cover is written, as every row was before.
 */
function currentRowNeedsWrite(record, old) {
  if (!old || !old.firstSeenAt || old.missingSince !== undefined || !['active', 'upcoming'].includes(record.auctionStatus)) return true;
  for (const key of PLATE_AUCTION_SOURCE_LINK_FIELDS) {
    if (record[key] !== old[key]) return true;
  }
  return plateAuctionObservationChanged(record, old);
}

/**
 * The current rows of one source after `writes`, with the semantics Firestore
 * applied to them. Only current rows are deleted or merged; a plain set is a
 * history copy.
 */
function applyCurrentWrites(rowsById, writes) {
  const rows = new Map(rowsById);
  for (const write of writes) {
    if (write.delete) rows.delete(write.ref.id);
    else if (write.merge) {
      const merged = { ...rows.get(write.ref.id), ...write.record, id: write.ref.id };
      // The only sentinel these records carry is FieldValue.delete().
      for (const [field, value] of Object.entries(merged)) if (value instanceof FieldValue) delete merged[field];
      rows.set(write.ref.id, merged);
    }
  }
  return rows;
}

/**
 * All the published current rows at the end of a refresh, in document order.
 * A source the run did not finish (failed fetch or write) is read back from
 * Firestore; the others are the rows this run read and wrote.
 */
async function collectCurrentRows(db, rowsBySource, now) {
  const pages = await Promise.all(Object.entries(PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY)
    .filter(([, source]) => resolvePlateAuctionSourceStatus(source, now) === 'active')
    .map(async ([key, source]) => (rowsBySource.has(key)
      ? [...rowsBySource.get(key).values()]
      : (await readSourceRows(db, source.plateCode)).map((doc) => ({ id: doc.id, ...doc.data() })))));
  return pages.flat().sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

export async function refreshPlateAuctions({ db = getAdminDb(), fetcher, now = new Date(), bucket } = {}) {
  const fetchedAt = now.toISOString();
  const summaries = {};
  const rowsBySource = new Map();
  for (const key of plateAuctionRefreshOrder(Object.keys(CONNECTORS))) {
    const config = CONNECTORS[key];
    if (resolvePlateAuctionSourceStatus(PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY[key], now) !== 'active') continue;
    try {
      const parsedRows = typeof config.fetchSource === 'function'
        ? await config.fetchSource({ fetchedAt, injectedFetcher: fetcher })
        : config.parse(await (fetcher || fetchHtml)(config.url, {
          timeoutMs: 20000,
          ...(key === 'fr' ? { ca: SWISSSIGN_RSA_TLS_OV_ICA_2022_1 } : {}),
          ...(config.userAgent ? { userAgent: config.userAgent } : {}),
        }), fetchedAt);
      const sourceRef = db.collection(PLATE_AUCTION_SOURCE_COLLECTION).doc(key);
      const [previousDocs, previousSource] = await Promise.all([readSourceRows(db, config.plateCode), sourceRef.get()]);
      const rowsListedAt = previousSource.data()?.rowsListedAt;
      const previousById = new Map(previousDocs.map((doc) => [doc.id, withListingStamps({ id: doc.id, ...doc.data() }, rowsListedAt)]));
      // eCari's own "no auction running" page is an answered, empty catalogue:
      // it takes the normal path below. Only an empty parse WITHOUT that
      // explicit state is a broken fetch and stays `zero_rows`.
      if (parsedRows.length === 0 && !isExplicitlyEmptyCatalogue(parsedRows)) {
        // An empty upstream response is degraded, but it must not leave a
        // record visibly active after its official deadline. Close expired
        // observations in both current and history collections while keeping
        // unexpired rows untouched for the next successful fetch.
        const writes = [];
        for (const [id, old] of previousById) {
          const record = closeExpiredObservation(old, now);
          if (!record) continue;
          writes.push({ ref: db.collection(PLATE_AUCTION_COLLECTION).doc(id), record, merge: true });
          writes.push({ ref: db.collection(PLATE_AUCTION_HISTORY_COLLECTION).doc(`${id}-${fetchedAt.replace(/[^0-9]/g, '').slice(0, 14)}-closed`), record });
        }
        for (const chunk of chunkPlateAuctionWrites(writes)) {
          const batch = db.batch();
          for (const write of chunk) {
            if (write.merge) batch.set(write.ref, write.record, { merge: true });
            else batch.set(write.ref, write.record);
          }
          await batch.commit();
        }
        rowsBySource.set(key, applyCurrentWrites(previousById, writes));
        await sourceRef.set(sourceDocument(key, config, fetchedAt, { status: 'degraded', rowCount: 0, errorCode: 'zero_rows' }), { merge: true });
        summaries[key] = { status: 'degraded', rowCount: 0, closedExpired: writes.length / 2 };
        continue;
      }

      const qualityIssues = checkPlateAuctionQuality(parsedRows, previousById, now);
      const issuesById = new Map();
      for (const item of qualityIssues) {
        if (item.id === 'batch') continue;
        const group = issuesById.get(item.id) || [];
        group.push(item);
        issuesById.set(item.id, group);
      }
      const rows = parsedRows.map((row) => ({
        ...row,
        dataConfidence: derivePlateAuctionDataConfidence(row.dataConfidence, issuesById.get(row.id) || []),
      }));
      if (qualityIssues.length > 0) {
        console.warn(`[refreshPlateAuctions:${key}] quality issues`, qualityIssues.map((item) => item.code).join(','));
      }
      const sourceDisappeared = qualityIssues.some((item) => item.code === 'source-disappeared');
      const writes = [];
      for (const row of rows) {
        const old = previousById.get(row.id) || {};
        const ref = db.collection(PLATE_AUCTION_COLLECTION).doc(row.id);
        const record = { ...row, firstSeenAt: old.firstSeenAt || row.firstSeenAt || fetchedAt, lastSeenAt: fetchedAt };
        // Listed again, so no longer missing. A merge keeps every field the
        // record does not name, so the stamp has to be deleted explicitly —
        // only on the current document: history is a plain set, where a
        // delete sentinel is rejected.
        const currentRecord = old.missingSince === undefined ? record : { ...record, missingSince: FieldValue.delete() };
        if (currentRowNeedsWrite(record, previousById.get(row.id))) writes.push({ ref, record: currentRecord, merge: true });
        if (plateAuctionObservationChanged(record, previousById.get(row.id))) {
          writes.push({ ref: db.collection(PLATE_AUCTION_HISTORY_COLLECTION).doc(`${row.id}-${fetchedAt.replace(/[^0-9]/g, '').slice(0, 14)}`), record });
        }
      }
      const currentIds = new Set(rows.map((row) => row.id));
      // Same defect class as scripts/plate-auctions/ingest.mjs, in the other
      // pipeline: closeExpiredObservation() returns null without an `endsAt`,
      // which no fixed-price row has, so a sold plate was skipped here and
      // never recorded as closed. The decision and its threshold come from the
      // shared quality core so the two pipelines cannot drift apart.
      const vanished = [...previousById.entries()].filter(([id]) => !currentIds.has(id));
      // Mirrors the ingest predicate: fixed-price AND no usable deadline.
      // Without the type check a malformed timed-auction row would be stamped
      // closed as a sale; every other missing row stays protected.
      const isSaleCandidate = (row) => row.listingType === 'fixed-price'
        && timestampMs(row.endsAt) === undefined
        && ['active', 'upcoming'].includes(row.auctionStatus);
      const isLive = (row) => ['active', 'upcoming'].includes(row?.auctionStatus);
      const isUnexpiredLive = (row) => isLive(row)
        && (timestampMs(row.endsAt) === undefined || timestampMs(row.endsAt) > now.getTime());
      // Same ratchet as scripts/plate-auctions/ingest.mjs: a vanished row this
      // path neither sold nor archived stayed `active` in the collection, came
      // back as `previous` on the next run and was judged again with the same
      // numbers, forever. The run that first misses a row stamps it
      // `missingSince`; a stamped row was already judged, so it leaves the
      // denominator and the vanished count, and is resolved by the grace window.
      const missingSinceOf = (row) => timestampMs(row?.missingSince);
      const stillLive = vanished.filter(([, old]) => isUnexpiredLive(old));
      const newlyMissing = stillLive.filter(([, old]) => missingSinceOf(old) === undefined);
      const knownMissing = stillLive.filter(([, old]) => missingSinceOf(old) !== undefined);
      const saleCandidates = newlyMissing.filter(([, old]) => isSaleCandidate(old));
      // Only unexpired rows: a row past its deadline is archived below, as in
      // ingest, and is not an upstream anomaly.
      const protectedVanished = newlyMissing.filter(([, old]) => !isSaleCandidate(old));
      // Only LIVE observations the LAST fetch still listed may enter the
      // denominator. This same path writes closed records back into
      // PLATE_AUCTION_COLLECTION below, so `previousById.size` grows with every
      // accumulated sale while `rows.length` only ever counts the live feed:
      // the 95% band would tighten run after run until a healthy feed was
      // classified preserve-as-live and sales stopped being recorded
      // altogether. A stamped row is the same trap: the upstream did not list
      // it last time either.
      const previousLiveCount = [...previousById.values()]
        .filter((row) => isLive(row) && missingSinceOf(row) === undefined).length;
      const saleDecision = recognizeCatalogueSales({
        sourceKey: key,
        previousCount: previousLiveCount,
        fetchedCount: rows.length,
        vanishedCount: saleCandidates.length,
      });
      const timedTurnoverDecision = recognizeTimedCatalogueTurnover({
        sourceKey: key,
        previousCount: previousLiveCount,
        fetchedCount: rows.length,
        vanishedCount: newlyMissing.length,
      });
      // The timed-catalogue contract measures the whole turnover;
      // fixed-price sources continue to use saleDecision only.
      const healthyFetchDecision = timedTurnoverDecision || saleDecision;
      // A stamped row still absent after the grace window is recorded, but
      // only by a fetch that is itself healthy (non-empty, band and cap passed
      // on the new losses): a run that may be truncated is no evidence an
      // older absence is final, and an explicitly empty eCari page lists
      // nothing to measure against. Same rule as ingest.
      const expiredMissingIds = new Set(rows.length > 0 && healthyFetchDecision.recognized
        ? knownMissing
          .filter(([, old]) => now.getTime() - missingSinceOf(old) >= PLATE_AUCTION_MISSING_GRACE_MS)
          .map(([id]) => id)
        : []);
      console.log(
        `[refreshPlateAuctions:${key}] sale-recognition previous=${previousLiveCount} `
        + `fetched=${rows.length} vanished=${saleCandidates.length} protected=${protectedVanished.length} cap=${saleDecision.cap} `
        + `known-missing=${knownMissing.length} expired-missing=${expiredMissingIds.size} `
        + (timedTurnoverDecision
          ? (timedTurnoverDecision.recognized
            ? `decision=timed-turnover accepted vanished=${newlyMissing.length}`
            : `decision=timed-turnover preserve-as-live blocked-by=${timedTurnoverDecision.blockedBy.join('+')}`)
          : (saleDecision.recognized ? `decision=sales sold=${saleCandidates.length}` : `decision=preserve-as-live blocked-by=${saleDecision.blockedBy.join('+')}`)),
      );
      const recognizedSaleIds = new Set(saleDecision.recognized ? saleCandidates.map(([id]) => id) : []);
      for (const [id, old] of vanished) {
        // A deadline that has passed archives the row; a catalogue removal in
        // a healthy catalogue is a sale, and so is an absence that outlived
        // the grace window. None of them ever carries a final price.
        const record = recognizedSaleIds.has(id) || expiredMissingIds.has(id)
          ? observeCatalogueDisappearance({ ...old, id }, now)
          : closeExpiredObservation(old, now);
        if (!record) {
          // Preserved as live: stamp the first run that missed it, once. From
          // here on the source document no longer speaks for this row, so the
          // stamps of the last fetch that listed it are written with it.
          if (isUnexpiredLive(old) && missingSinceOf(old) === undefined) {
            const lastListing = Object.fromEntries(PLATE_AUCTION_LISTING_STAMP_FIELDS
              .filter((field) => old[field] !== undefined).map((field) => [field, old[field]]));
            writes.push({ ref: db.collection(PLATE_AUCTION_COLLECTION).doc(id), record: { ...lastListing, missingSince: fetchedAt }, merge: true });
          }
          continue;
        }
        writes.push({ ref: db.collection(PLATE_AUCTION_COLLECTION).doc(id), record, merge: true });
        writes.push({ ref: db.collection(PLATE_AUCTION_HISTORY_COLLECTION).doc(`${id}-${fetchedAt.replace(/[^0-9]/g, '').slice(0, 14)}-closed`), record });
      }
      if (!sourceDisappeared) {
        for (const [id, old] of previousById) {
          // A non-empty successful feed is authoritative for its current
          // catalogue only when quality checks find no source disappearance.
          // A partial catalogue must not erase an unexpired live observation.
          if (currentIds.has(id) || !['active', 'upcoming'].includes(old.auctionStatus)
            || (timestampMs(old.endsAt) !== undefined && timestampMs(old.endsAt) <= now.getTime())) continue;
          writes.push({ ref: db.collection(PLATE_AUCTION_COLLECTION).doc(id), delete: true });
        }
      }
      // Firestore batches are capped at 500 writes. Keep the collector safe
      // when a canton publishes a larger catalogue than today's fixture.
      for (const chunk of chunkPlateAuctionWrites(writes)) {
        const batch = db.batch();
        for (const write of chunk) {
          if (write.delete) batch.delete(write.ref);
          else if (write.merge) batch.set(write.ref, write.record, { merge: true });
          else batch.set(write.ref, write.record);
        }
        await batch.commit();
      }
      rowsBySource.set(key, applyCurrentWrites(previousById, writes));
      // Same rule as ingest's sourceStatus(): recognized fixed-price sales and
      // measured timed-catalogue turnover leave `sourceDisappeared` true, so
      // deriving the patch from that raw flag would keep a healthy source
      // `degraded`. Card rows are still preserved with `missingSince`; the
      // turnover decision only says that the replacement-shaped fetch is
      // healthy. For fixed-price sources, a protected row still means an
      // upstream anomaly and must not be laundered by one recognized sale.
      const healthyDespiteDisappearance = (saleDecision.recognized
        && protectedVanished.length === 0
        && recognizedSaleIds.size > 0)
        || timedTurnoverDecision?.recognized === true;
      // The raw `sourceDisappeared` flag still guards the delete block above;
      // the source's health is judged on the NEW losses only, because a
      // stamped row was reported by the run that first missed it.
      const sourcePatch = newlyMissing.length > 0 && !healthyDespiteDisappearance
        ? { status: 'degraded', rowCount: rows.length, errorCode: 'source_disappeared' }
        : { status: 'active', rowCount: rows.length, lastSuccessAt: fetchedAt, errorCode: null };
      // Last, once every row above is committed: a run that stops midway leaves
      // the previous `rowsListedAt`, never a date the rows cannot back.
      await sourceRef.set(sourceDocument(key, config, fetchedAt, { ...sourcePatch, rowsListedAt: fetchedAt }), { merge: true });
      summaries[key] = { status: sourcePatch.status, rowCount: rows.length, ...(sourcePatch.errorCode ? { errorCode: sourcePatch.errorCode } : {}) };
    } catch (error) {
      await db.collection(PLATE_AUCTION_SOURCE_COLLECTION).doc(key).set(sourceDocument(key, config, fetchedAt, { status: 'degraded', errorCode: 'fetch_failed', errorMessage: error instanceof Error ? error.message.slice(0, 180) : 'unknown_error' }), { merge: true });
      summaries[key] = { status: 'degraded', errorCode: 'fetch_failed' };
      console.error(`[refreshPlateAuctions:${key}]`, error instanceof Error ? error.message : String(error));
    }
  }
  // Keep the complete 26-canton matrix visible in the API, including sources
  // that are known to be blocked or that do not publish a public auction
  // catalogue. This is deliberately explicit: a missing connector is an
  // implementation error, while a blocked/no-public source is a known state.
  for (const [key, rawSource] of Object.entries(PUBLIC_PLATE_AUCTION_SOURCE_REGISTRY)) {
    const source = resolvePlateAuctionSource(rawSource, now);
    if (CONNECTORS[key] && source.status === 'active') continue;
    const patch = source.status === 'active'
      ? { status: 'degraded', errorCode: 'missing_connector' }
      : { status: source.status, errorCode: null };
    if (source.status !== 'active') {
      // Zeroing the source document is not enough: the rows stay in the
      // current collection. getPublicPlateAuctionSnapshot already refuses to
      // serve a row whose source is not active, so nothing leaks today, but a
      // later re-activation would publish those days-old bids before the first
      // successful fetch — the same staleness the SZ relay guard rejects.
      // Retire them here, with the same chunked batching as the active path.
      // ponytail: one indexed query per non-active source per run (6 today);
      // read the rowCount off the source document first if that ever matters.
      const staleRows = await readSourceRows(db, canonicalPlateCode(source.plateCode));
      const retirements = staleRows.map((doc) => ({
        ref: db.collection(PLATE_AUCTION_COLLECTION).doc(doc.id),
        delete: true,
      }));
      for (const chunk of chunkPlateAuctionWrites(retirements)) {
        const batch = db.batch();
        for (const write of chunk) batch.delete(write.ref);
        await batch.commit();
      }
      if (retirements.length > 0) {
        console.warn(`[refreshPlateAuctions:${key}] retired ${retirements.length} row(s) of a ${source.status} source`);
      }
    }
    await db.collection(PLATE_AUCTION_SOURCE_COLLECTION).doc(key).set({
      ...source,
      rowCount: 0,
      lastCheckedAt: fetchedAt,
      ...patch,
    }, { merge: true });
    summaries[key] = { status: patch.status, rowCount: 0, ...(patch.errorCode ? { errorCode: patch.errorCode } : {}) };
  }
  // The collection only changes here: publish the snapshot getPlateAuctions
  // serves. A failure never fails the refresh; the function then rebuilds from
  // Firestore until the next run publishes.
  let publicSnapshot = null;
  if (bucket !== null) {
    try {
      const currentRows = await collectCurrentRows(db, rowsBySource, now);
      publicSnapshot = await publishPublicPlateAuctionSnapshot({ db, bucket, currentRows });
    } catch (error) {
      publicSnapshot = { error: error instanceof Error ? error.message.slice(0, 180) : 'unknown_error' };
      console.warn('[refreshPlateAuctions] snapshot not published:', publicSnapshot.error);
    }
  }
  return { fetchedAt, summaries, publicSnapshot };
}

export function isPlateAuctionPublicRecord(value) {
  return Boolean(publicAuction(value));
}
