/**
 * Static SEO pages for events, nationwide (#3125), grouped by canton then comune.
 *
 * Emits:
 *   - Swiss-wide index →  /eventi/                            (+ /en|/de|/fr)
 *   - canton hub       →  /eventi/ticino/                     (+ /en|/de|/fr, one per canton with events)
 *   - per comune       →  /eventi/ticino/{comune}/             (+ /en|/de|/fr)
 *   - weekend/week digest, per canton, and per-event detail pages (see below)
 *
 * Data source: data/events.json (assembled from per-source crawler slices by
 * scripts/assemble-events-dataset.mjs; MVP source = scripts/crawl-tio-agenda.mjs,
 * canton-scoped to TI; nationwide sources — guidle, myswitzerland, ge-agenda —
 * carry their own resolved canton). Each event carries a comune resolved by
 * scripts/lib/events-utils.mjs; events without a confident comune still appear
 * on their canton hub but never invent a comune page (see the "other events"
 * bucket page below).
 *
 * SEO contract (mirrors borderMunicipalityPagesPlugin + docs/SEO-GATES.md):
 *   - buildSeoPageHtml shell, hubKey 'vita' chrome, seoContentOutsideRoot
 *   - schema.org/Event JSON-LD on indexable event-detail pages; archived pages
 *     retain the source's actual past dates and eventStatus beside the visible
 *     archival notice — image and organizer use source-backed values or
 *     deterministic defaults, while performer exists only when the source
 *     names one. Incomplete recommended facts suppress Event markup.
 *     Aggregate pages expose an ItemList of event URLs,
 *     not partial nested Event objects.
 *   - BreadcrumbList + FAQPage JSON-LD, full hreflang (it/en/de/fr + x-default)
 *   - upcoming sitemap-eventi*.xml and separate sitemap-eventi-storici.xml
 *     (picked up automatically by sitemapAliasPlugin) — single un-sharded
 *     files; see the size-evaluation comment on buildSitemap
 *   - BFS reachability: inbound links injected into the /vivere-in-ticino/ and
 *     /vivere-in-ticino/comuni-di-frontiera/ hubs (TI, always present) point
 *     to the TI canton hub (unchanged, pre-#3645 link) — every OTHER canton
 *     hub is one further hop from there via the (always-rendered, #3645)
 *     `cantonSwitcher` pills, so hub depth stays 1, comune depth 2, same as
 *     before this change. The Swiss-wide index itself is reached the other
 *     way — every canton hub's `cantonSwitcher` now also links UP to it —
 *     so it sits at depth 2 (one hop past the TI hub), well inside budget.
 *   - MIN_INDEXABLE_WORDS gate → thin detail pages get noindex,follow (never
 *     dropped); historical detail pages stay indexable as the permanent event
 *     archive when they clear the same content floor
 *
 * Default-on. Escape hatch: SKIP_EVENTS_PAGES=1.
 */

import { localeHomeUrl } from './shared/breadcrumbHome';
import fs from 'node:fs';
import { SLUG_TABLES } from '../services/routeSlugs.data';
import { eventArchivePath } from '../services/eventsArchivePaths';
import { replaceEmittedEventArchivePaths } from './shared/eventArchiveCompat';
import path from 'node:path';
import type { Plugin } from 'vite';
import { WriteCollector } from './batchWrite';
import { shouldEmitLocale, EMIT_ALL_LOCALES } from './shared/localeEmitFilter';
import { BASE_URL, BUILD_DATE_STAMP, buildCanonicalBridgePage, countHtmlBodyWords, MIN_INDEXABLE_WORDS } from './constants';
import { TICINO_FESTIVAL_LANDINGS, type TicinoFestivalLanding } from './ticinoFestivalLandingsData';
import { CARNIVAL_LINK_LABEL, CARNIVAL_PAGE_IDS, buildCarnivalLandingPath } from './carnivalLandingsData';
import { buildLocaleAlternateBlock } from './shared/localeAlternateBlock';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { CDN_ASSET_ORIGIN } from './shared/cdnAssetOffloadRx.mjs';
import { adSlotHtml, endOfContentMultiplexHtml, eventsInfeedAdGridBlockHtml } from './lib/adSlotHtml';
import {
  normalizeShellTitle,
  stableTitleToken,
  truncateHeadline,
  TITLE_MAX_CHARS,
  TITLE_TARGET_CHARS,
  composePlaceTitle,
} from './shared/titleSuffix';
import { staticPagesFlushed } from './shared/buildSignals';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { SITEMAP_SHARD_CAP } from '../scripts/lib/sitemap-limits.mjs';
import { dedupeUrlsetXmlByLoc } from './shared/sitemapUrlsetDedupe';
import { getTrafficEvidenceFilter } from './shared/trafficEvidenceFilter';
import { writeLowYieldLeftOutReceipts } from './shared/lowYieldLeftOutReceipt';
import {
  EVENT_DEMAND_RETAINED_FILE,
  makeEventDemandGate,
  readEventDemandRetained,
} from '../scripts/lib/event-demand-retained.mjs';
import {
  SITEMAP_DEMAND_NOINDEX_DECISION_REASON,
  SITEMAP_DEMAND_NOINDEX_RECEIPT_FAMILIES,
  SITEMAP_NOINDEX_HUB_RECEIPT_FAMILIES,
} from '../scripts/lib/sitemap-family-coverage.mjs';
import {
  LOW_YIELD_SITEMAP_EVENT_ENDED_DAYS,
  createLowYieldSitemapRule,
  lowYieldEventEndedMs,
  lowYieldSitemapAlternates,
  lowYieldSitemapEvidenceFrom,
  lowYieldSitemapLocales,
  lowYieldSitemapNowMs,
  type LowYieldSitemapRule,
} from './shared/lowYieldSitemapPolicy';
import { isPaginationNoindex, isPaginationSitemapEligible } from './shared/paginationIndexPolicy';
import { retainPublishedPastEvents } from '../scripts/assemble-events-dataset.mjs';
import { applyEditorialOverride, loadEditorialOverrides } from '../scripts/lib/event-editorial-overrides.mjs';
// Shared with the crawler + assembler + tests (AGENTS.md §6 — one source of truth).
import {
  loadEventsDataset,
  upcomingEvents,
  groupByComune,
  slugifyComune,
  slugifyEvent,
  slugifyLegacyEvent,
  disambiguateEventSlug,
  reserveLadderShape,
  EVENT_SOURCES,
  eventsBasePathForCanton,
  EVENTS_INDEX_PATH,
  germanCantonPreposition,
  EVENTS_DIGEST_SLUGS,
  weekendWindow,
  weekWindow,
  overlapsWindow,
  hasConfidentPrice,
  isFromEventPrice,
  OTHER_EVENTS_SEGMENT,
  OTHER_EVENTS_COMUNE_KEY,
  eventReferralUrl,
  eventSourceUrl,
  resolveCantonUrlKey,
  UNRESOLVED_CANTON_KEY,
  UNRESOLVED_CANTON_LABEL,
  normalizeText,
  cleanEventText,
  EVENT_IMAGE_LICENSES,
  isEventImageSourceAllowed,
} from '../scripts/lib/events-utils.mjs';
import { allEndedEvents, assignEventSlugsForHistory } from '../scripts/lib/events-retention.mjs';
// Eventfrog (owner decision D5, AGB §17): ephemeral pages from a private
// snapshot, never part of data/events.json, never archived, never in digests.
import { PRIVATE_EVENT_SOURCES, withoutPrivateEvents } from '../scripts/lib/private-event-sources.mjs';
import { loadEphemeralEvents } from '../scripts/lib/private-event-snapshots.mjs';
export { cleanEventText } from '../scripts/lib/events-utils.mjs';
import { cityAtPhrase } from './shared/cityPhrases';
import { CANTON_CODES, cantonPlacePhrase, frenchCantonNoun, getCantonLabel, type CantonLocale } from '../services/cantonList';
import { imageObjectLd, type ImageObjectLd } from '../services/seo/imageObjectLd';
import { differentiateH1FromTitle, osmEmbedSrc, CTA_PRIMARY_CLASS } from './shared/seoContentTokens';
import { normalizeEventPeople, withoutPlaceholderEventPeople } from '../scripts/lib/event-metadata.mjs';
import { isMinimalRewriteDescription } from '../scripts/lib/event-description-fallback.mjs';
import { isDescriptionSupportedByEventFacts } from '../scripts/lib/event-description-policy.mjs';
import { validateEventStructuredData } from '../scripts/lib/event-structured-data-validation.mjs';
import { normalizeSchemaOrgDateTime, normalizeSchemaOrgItemAvailability } from '../scripts/lib/schema-org-values.mjs';
import { assignEventImageAsset, prepareEventImageLibrary } from '../packages/articles/engine/shared/eventImageLibrary.mjs';
import { facebookEventOgJpegKey } from '../scripts/lib/facebook-event-og-image.mjs';
import { generatedImageAssetIdFromPath, LICENSED_PHOTO_PROVIDERS } from '../packages/articles/engine/shared/generatedImageRegistry.mjs';
import { LIECHTENSTEIN_ABOVE_FLOOR, LIECHTENSTEIN_BELOW_FLOOR } from './liechtensteinBorderMunicipalityData';
import { EVENT_ARCHIVE_NOINDEX_TARGET_MARKER } from './shared/eventArchiveNoindexTargetMarker.mjs';
import { EVENT_DETAIL_NOINDEX_TARGET_MARKER } from './shared/eventDetailNoindexTargetMarker.mjs';
import { EVENT_SLUG_MIGRATION_BRIDGE_MARKER } from './shared/eventSlugMigrationMarker.mjs';
import {
  buildEventFactIndex,
  buildEventFactMetaDescription,
  countEventFacts,
  eventFacts,
  renderEventFacts,
  type EventFactEvent,
  type EventFactIndex,
} from './shared/eventFacts';
import { buildSwissStopIndex, eventArrival, renderEventArrival, type SwissStopIndex } from './shared/eventArrival';

type Locale = 'it' | 'en' | 'de' | 'fr';
type EventEntity = { '@type'?: string; name: string; url?: string };
type EventPrice = {
  amount: number | null;
  currency: string;
  isFree: boolean;
  availability?: string;
  validFrom?: string;
  url?: string;
  evidence?: 'structured-zero' | 'structured-free-access' | 'label-free' | 'numeric' | 'unknown';
  // Provenance (owner decision 2026-10-04): which admitted source and which of
  // its fields produced the value. hasConfidentPrice() decides whether this
  // source value can be asserted as a numeric price in JSON-LD.
  priceSource?: string;
  priceField?: string;
  // Upper bound of a minimum price («from CHF X», AggregateOffer.highPrice).
  highPrice?: number;
  priceConflicts?: Array<{ eventId: string; amount: number; currency: string; isFree: boolean; priceSource?: string; priceField?: string }>;
};

interface SiteEvent {
  id: string;
  title: string;
  /** Day the visible content last changed (scripts/lib/event-content-changed.mjs). */
  contentChangedAt?: string;
  startDate: string;
  endDate?: string;
  startTime?: string;
  /** `HH:MM`, only when the source states it; the end day is `endDate`. */
  endTime?: string;
  /** Real days of a repeated event (`YYYY-MM-DD`, Europe/Zurich, ascending, unique). */
  occurrenceDates?: string[];
  /** The source states the event on every day from `startDate` to `endDate`. */
  everyDay?: boolean;
  /** Ticketing page stated by the source: an offer URL only next to a confident price. */
  ticketUrl?: string;
  category?: string;
  region?: string;
  venue?: string;
  comune?: string;
  placeName?: string;
  comuneMatch?: string;
  canton: string;
  url: string;
  imageUrl?: string;
  imageAssetId?: string;
  /** Registry SHA-256 for the exact WebP selected for this event. */
  imageAssetSha256?: string;
  imageLicense?: string;
  imageLicenseUrl?: string;
  imageProvider?: string;
  imageAuthor?: { name: string; url?: string };
  imageSourcePageUrl?: string;
  imageCopyrightNotice?: string;
  imageAcquireLicensePage?: string;
  imageModifications?: string[];
  sourceKey: string;
  sourceName: string;
  // Nationwide sources (guidle, myswitzerland — issue #3125) carry richer
  // fields the original tio-agenda MVP never had. Input slices may omit them;
  // eventLd() emits optional metadata only when the source provides it and
  // omits Event markup when required location facts are missing.
  description?: string;
  price?: EventPrice;
  organizer?: EventEntity | EventEntity[];
  performer?: EventEntity | EventEntity[];
  address?: { street?: string; postalCode?: string; locality?: string; region?: string };
  geo?: { lat: number; lng: number };
  recurring?: boolean;
  // Nearby Italian border comuni (haversine geo-link, see
  // resolveItalianFrontierComuni in events-utils.mjs) — attached at assemble
  // time so a frontaliere on the Italian side can find "eventi vicino a te".
  italianFrontierComuni?: string[];
  // The assembler exposes per-locale text only after an exact validated
  // rewrite-cache hit. Optional and partial input still falls back to the
  // factual title/description helpers below.
  titleByLocale?: Partial<Record<Locale, string>>;
  descriptionByLocale?: Partial<Record<Locale, string>>;
  programmeByLocale?: Partial<Record<Locale, string>>;
  programmeSourceUrl?: string;
  /** SHA-256 of the private source description used to select a rewrite. */
  sourceDescriptionHash?: string;
  /** True only when the assembler applied an exact, structurally valid rewrite-cache entry. */
  descriptionRewriteValidated?: boolean;
  /** True only when a current-prompt rewrite verified its names against the matching source description. */
  descriptionNamesVerified?: boolean;
  /** Routes emitted by an earlier crawl/build for this stable event id. */
  previousRoutes?: Array<{ canton?: string; comune?: string; slug: string }>;
  // OpenAgenda (Licence Ouverte 2.0): the agenda the record was read from and
  // the source's last update, both required by the licence on the page.
  sourceAgenda?: string;
  sourceUpdatedAt?: string;
  /** Credit of a mirrored image, when the source states one. */
  imageCredit?: string;
  /** Source-stated status other than scheduled. */
  eventStatus?: 'cancelled' | 'postponed';
  /** Eventfrog snapshot records are live-only and never enter the archive. */
  ephemeral?: boolean;
}

function isEphemeralEvent(event: SiteEvent): boolean {
  return event.ephemeral === true;
}

type EventImageAsset = {
  assetId: string;
  imageUrl: string;
  sha256?: string;
  scope: string;
  license: string;
  [key: string]: unknown;
};

type EventImageRegistry = {
  assets: EventImageAsset[];
  legacyVision?: {
    schema: number;
    scope?: string;
    scopes?: string[];
    promptVersion?: string;
    restrictions?: string[];
    assetIds: string[];
  };
};

function loadEventImageLibraryForBuild(): EventImageRegistry {
  const filePath = path.resolve(process.cwd(), 'data/event-image-library.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as EventImageRegistry;
    return Array.isArray(parsed.assets) ? parsed : { ...parsed, assets: [] };
  } catch {
    return { assets: [] };
  }
}

function hasLicensedSourceEventImage(event: SiteEvent): boolean {
  const openAgendaEvidence = event.sourceKey === 'openagenda'
    && typeof event.imageUrl === 'string'
    && event.imageUrl.startsWith('/images/events/openagenda-')
    && typeof event.imageCredit === 'string'
    && event.imageCredit.trim()
    && typeof event.imageLicense === 'string'
    && event.imageLicense.trim()
    && typeof event.imageLicenseUrl === 'string'
    && /^https:\/\//i.test(event.imageLicenseUrl);
  const allowlistedSourceEvidence = isEventImageSourceAllowed(event.sourceKey)
    && typeof event.imageUrl === 'string'
    && event.imageUrl.startsWith(`/images/events/${event.sourceKey}-`)
    && typeof event.imageCredit === 'string'
    && event.imageCredit.trim()
    && typeof event.imageLicense === 'string'
    && event.imageLicense.trim()
    && typeof event.imageLicenseUrl === 'string'
    && /^https:\/\//i.test(event.imageLicenseUrl);
  return Boolean(
    (openAgendaEvidence || allowlistedSourceEvidence)
    && typeof event.imageUrl === 'string'
    && event.imageUrl.startsWith('/')
    && (openAgendaEvidence || allowlistedSourceEvidence),
  );
}

/**
 * Keep outbound licence links on their canonical URL. Creative Commons
 * licence pages without the trailing slash redirect, which is avoidable in
 * both visible image credits and Event JSON-LD.
 */
function canonicalEventExternalUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value.trim())) return undefined;
  const raw = value.trim();
  try {
    const url = new URL(raw);
    const isCreativeCommons = /^(?:www\.)?creativecommons\.org$/i.test(url.hostname);
    if (!isCreativeCommons) return raw;
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url.href;
  } catch {
    return raw;
  }
}

function eventImageLicenseUrl(event: SiteEvent): string | undefined {
  const sourceLicense = canonicalEventExternalUrl(event.imageLicenseUrl);
  if (sourceLicense) return sourceLicense;
  return event.sourceKey === 'openagenda'
    ? canonicalEventExternalUrl(EVENT_IMAGE_LICENSES.openagenda.termsUrl)
    : undefined;
}

function isGeneratedEventImage(event: SiteEvent): boolean {
  return Boolean(
    event.imageLicense === 'generated-provider'
    && event.imageAssetId
    && typeof event.imageUrl === 'string'
    && event.imageUrl.startsWith('/images/events/library/')
    && event.imageUrl.endsWith('.webp')
    && typeof event.imageLicenseUrl === 'string'
    && /^https:\/\//i.test(event.imageLicenseUrl)
    && typeof event.imageCredit === 'string'
    && event.imageCredit.trim().length > 0
    && typeof event.imageProvider === 'string'
    && event.imageProvider.trim().length > 0,
  );
}

function isLicensedEventLibraryPhoto(event: SiteEvent): boolean {
  return Boolean(
    event.imageLicense !== 'generated-provider'
    && typeof event.imageProvider === 'string'
    && LICENSED_PHOTO_PROVIDERS.includes(event.imageProvider)
    && event.imageAssetId
    && typeof event.imageUrl === 'string'
    && event.imageUrl.startsWith('/images/events/library/')
    && event.imageUrl.endsWith('.webp')
    && typeof event.imageLicense === 'string'
    && event.imageLicense.trim().length > 0
    && typeof event.imageLicenseUrl === 'string'
    && /^https:\/\//i.test(event.imageLicenseUrl)
    && typeof event.imageCredit === 'string'
    && event.imageCredit.trim().length > 0
    && typeof event.imageAuthor?.name === 'string'
    && event.imageAuthor.name.trim().length > 0
    && typeof event.imageSourcePageUrl === 'string'
    && /^https:\/\//i.test(event.imageSourcePageUrl)
    && typeof event.imageCopyrightNotice === 'string'
    && event.imageCopyrightNotice.trim().length > 0
    && typeof event.imageAcquireLicensePage === 'string'
    && /^https:\/\//i.test(event.imageAcquireLicensePage),
  );
}

function hasPublishedEventImage(event: SiteEvent): boolean {
  return isGeneratedEventImage(event) || isLicensedEventLibraryPhoto(event) || hasLicensedSourceEventImage(event);
}

/**
 * Facebook's documented `og:image:type` formats are JPEG, GIF and PNG. Event
 * library assets are deliberately stored as WebP for page weight, so the image
 * library uploader publishes a registry-verified JPEG sibling for social
 * previews. Accept only the exact library path bound to the validated asset id;
 * stale, raw and externally hosted image URLs never become social metadata.
 */
function eventFacebookPreviewMeta(events: readonly SiteEvent[], locale: Locale): {
  ogImage: string;
  ogImageWidth: number;
  ogImageHeight: number;
  ogImageType: string;
  ogImageAlt: string;
} | undefined {
  for (const event of events) {
    if (!hasPublishedEventImage(event) || !event.imageAssetId || typeof event.imageUrl !== 'string') continue;
    if (generatedImageAssetIdFromPath(event.imageUrl) !== event.imageAssetId) continue;
    if (!isGeneratedEventImage(event) && !isLicensedEventLibraryPhoto(event)) continue;
    const jpegKey = facebookEventOgJpegKey(event.imageUrl, event.imageAssetSha256);
    if (!jpegKey) continue;

    const title = localizedTitle(event, locale);
    return {
      ogImage: `${CDN_ASSET_ORIGIN}/${jpegKey}`,
      ogImageWidth: 1200,
      ogImageHeight: 675,
      ogImageType: 'image/jpeg',
      ogImageAlt: isGeneratedEventImage(event) ? `${title} — ${COPY[locale].generatedImageLabel}` : title,
    };
  }
  return undefined;
}

function renderLicensedEventImageCredit(event: SiteEvent, locale: Locale): string {
  if (!isLicensedEventLibraryPhoto(event)) return '';
  const licenseUrl = eventImageLicenseUrl(event);
  const author = event.imageAuthor?.name || event.imageCredit || '';
  const authorLink = event.imageSourcePageUrl
    ? `<a href="${esc(event.imageSourcePageUrl)}" rel="noopener" target="_blank">${esc(author)}</a>`
    : esc(author);
  const licenseLabel = esc(event.imageLicense!);
  const licenseLink = licenseUrl
    ? `<a href="${esc(licenseUrl)}" rel="license noopener" target="_blank">${licenseLabel}</a>`
    : licenseLabel;
  const modification = Array.isArray(event.imageModifications) && event.imageModifications.length
    ? ` · ${esc(COPY[locale].modifiedImageLabel)}`
    : '';
  return `<span class="ev-img-credit" data-event-image-credit="licensed">${esc(COPY[locale].licensedImageLabel)}: ${authorLink} · ${licenseLink}${modification}</span>`;
}

/** Materialize the shared assignment for both fresh and pre-library snapshots. */
export function materializeEventImageLibrary(events: SiteEvent[], registry = loadEventImageLibraryForBuild()): SiteEvent[] {
  const assetsById = new Map(registry.assets.map((asset) => [asset.assetId, asset]));
  const library = prepareEventImageLibrary(registry);
  return events.map((event) => {
    const assigned = assignEventImageAsset(event, library, {
      sourceImageAllowed: hasLicensedSourceEventImage,
    }) as SiteEvent;
    const asset = assigned.imageAssetId ? assetsById.get(assigned.imageAssetId) : undefined;
    const hashMatchesImage = asset
      && asset.imageUrl === assigned.imageUrl
      && facebookEventOgJpegKey(assigned.imageUrl, asset.sha256);
    const { imageAssetSha256: _staleSha256, ...withoutStaleSha256 } = assigned;
    return hashMatchesImage
      ? { ...withoutStaleSha256, imageAssetSha256: asset.sha256 }
      : withoutStaleSha256;
  });
}

/** Attribution record of an event's source (public registry, then private). */
function eventSourceRecord(sourceKey: string): { key: string; label: string; homepage: string } {
  return EVENT_SOURCES[sourceKey] || (PRIVATE_EVENT_SOURCES as Record<string, { key: string; label: string; homepage: string }>)[sourceKey] || SOURCE;
}

/** Resolve the current official landing pages for the source links rendered
 * in event attribution. The old Guidle root and Stadt Luzern Termine URL both
 * redirect or return an invalid-address page; link directly to their live
 * canonical destinations. */
function canonicalEventSourceHomepage(homepage: string): string {
  try {
    const url = new URL(homepage);
    const host = url.hostname.toLowerCase();
    if (host === 'www.guidle.com' && url.pathname === '/') return 'https://www.guidle.com/de';
    if (host === 'www.stadtluzern.ch' && url.pathname === '/aktuelles/termine') {
      return 'https://www.stadtluzern.ch/aktuelles/terminliste';
    }
  } catch {
    // Keep the declared source URL when it is not a parseable absolute URL.
  }
  return homepage;
}

/**
 * Detail slugs of one live (canton, comune) list. Public events are slugged
 * exactly as if no ephemeral event existed, so a public URL never moves when
 * the private snapshot changes; ephemeral events are slugged after them,
 * around every slug the public events took.
 */
export function assignLiveEventSlugs(list: SiteEvent[]): Map<string, string> {
  const publicList = list.filter((ev) => !isEphemeralEvent(ev));
  const slugs = assignEventSlugs(publicList);
  const ephemeralList = list.filter(isEphemeralEvent);
  if (ephemeralList.length > 0) {
    const ephemeralSlugs = assignEventSlugs(ephemeralList, new Set(slugs.values()));
    for (const [id, slug] of ephemeralSlugs) slugs.set(id, slug);
  }
  return slugs;
}

/**
 * The three event sets of one build. Ephemeral events join the live listing
 * and their own detail page; the archive (`past`) and the digests read the
 * public dataset only.
 */
export function partitionEventsForBuild(
  datasetEvents: SiteEvent[],
  ephemeralEvents: SiteEvent[],
  dateStamp: string,
): { all: SiteEvent[]; pastEvents: SiteEvent[] } {
  const publicEvents = materializeEventImageLibrary(withoutPrivateEvents(datasetEvents) as SiteEvent[]);
  const ephemeral = materializeEventImageLibrary(ephemeralEvents.filter(isEphemeralEvent));
  return {
    all: upcomingEvents([...publicEvents, ...ephemeral], dateStamp) as SiteEvent[],
    pastEvents: allEndedEvents(publicEvents, dateStamp) as SiteEvent[],
  };
}

/** Events a time-window digest may list: never an ephemeral one (AGB §17(6)). */
export function digestEligibleEvents(events: SiteEvent[]): SiteEvent[] {
  return events.filter((ev) => !isEphemeralEvent(ev));
}

const EVENT_STATUS_LD: Record<NonNullable<SiteEvent['eventStatus']>, string> = {
  cancelled: 'https://schema.org/EventCancelled',
  postponed: 'https://schema.org/EventPostponed',
};

const UPCOMING_DATES_LABEL: Record<Locale, string> = {
  it: 'Prossime date', en: 'Upcoming dates', de: 'Nächste Termine', fr: 'Prochaines dates',
};

const EVENT_STATUS_LABEL: Record<NonNullable<SiteEvent['eventStatus']>, Record<Locale, string>> = {
  cancelled: { it: 'Annullato', en: 'Cancelled', de: 'Abgesagt', fr: 'Annulé' },
  postponed: { it: 'Rinviato', en: 'Postponed', de: 'Verschoben', fr: 'Reporté' },
};

const OPENAGENDA_ATTRIBUTION: Record<Locale, { source: string; updated: string; image: string }> = {
  it: { source: 'Fonte', updated: 'aggiornato il', image: 'Immagine' },
  en: { source: 'Source', updated: 'updated on', image: 'Image' },
  de: { source: 'Quelle', updated: 'aktualisiert am', image: 'Bild' },
  fr: { source: 'Source', updated: 'mis à jour le', image: 'Image' },
};

/**
 * Licence Ouverte 2.0 attribution for an OpenAgenda record: source, agenda
 * and date of the last update, linked to the event's OpenAgenda page — and
 * nothing that suggests an endorsement (no logo, no wording of the agenda's
 * owner). Empty for every other source and for a record missing either field.
 */
export function renderOpenAgendaAttribution(event: SiteEvent, locale: Locale): string {
  if (event.sourceKey !== 'openagenda' || !event.sourceAgenda || !event.sourceUpdatedAt) return '';
  const updated = new Date(event.sourceUpdatedAt);
  if (Number.isNaN(updated.getTime())) return '';
  const copy = OPENAGENDA_ATTRIBUTION[locale];
  const day = new Intl.DateTimeFormat(INTL_LANG[locale], {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Zurich',
  }).format(updated);
  const label = `OpenAgenda — ${event.sourceAgenda}`;
  const link = event.url
    ? `<a class="ev-lnk" href="${esc(event.url)}" rel="noopener" target="_blank">${esc(label)}</a>`
    : esc(label);
  const credit = isEventImageSourceAllowed(event.sourceKey) && event.imageCredit && event.imageUrl?.startsWith('/')
    ? ` · ${esc(copy.image)}: ${esc(event.imageCredit)}`
    : '';
  return `<p class="ev-p-sm" data-event-attribution="openagenda">${esc(copy.source)}: ${link}, ${esc(copy.updated)} <time datetime="${esc(updated.toISOString())}">${esc(day)}</time>${credit}</p>`;
}

function localizedTitle(event: SiteEvent, locale: Locale): string {
  return cleanRenderableEventText(event.titleByLocale?.[locale] || event.title) || cleanRenderableEventText(event.title);
}

function localizedDescription(event: SiteEvent, locale: Locale): string | undefined {
  if (event.descriptionRewriteValidated !== true) return undefined;
  for (const candidate of [event.descriptionByLocale?.[locale], event.description]) {
    const description = cleanRenderableEventText(candidate);
    if (description && !isMinimalRewriteDescription(description) && isDescriptionSupportedByEventFacts(description, event)) return description;
  }
  return undefined;
}

/** `credited` records how the name was read; schema.org has no such property. */
function withoutCreditMarker(people: unknown): unknown {
  const strip = (entry: Record<string, unknown>) => {
    const { credited: _credited, ...entity } = entry;
    return entity;
  };
  if (Array.isArray(people)) return people.map(strip);
  return people && typeof people === 'object' ? strip(people as Record<string, unknown>) : people;
}

function publicEventPeople(event: SiteEvent, title: string, venue: string): {
  sourceUrl: string;
  organizer: unknown;
  performer: unknown;
} {
  const sourceUrl = eventSourceUrl(event.url, event);
  const eventSource = eventSourceRecord(event.sourceKey);
  const peopleCanton = (event.canton || UNRESOLVED_CANTON_KEY).toUpperCase();
  const eventWithPeople = withoutPlaceholderEventPeople({ ...event, title, venue }, eventSource,
    LOCALES.map((language) => cantonDisplayLabel(peopleCanton, language))) as SiteEvent;
  return {
    sourceUrl,
    organizer: normalizeEventPeople(eventWithPeople.organizer, sourceUrl, event.url),
    performer: withoutCreditMarker(normalizeEventPeople(eventWithPeople.performer, sourceUrl, event.url)),
  };
}

const REPLACEMENT_CHARACTER = '\uFFFD';

/** Text fields from public agendas must never expose a replacement glyph.
 * A bad venue/address is omitted or replaced by a source-backed locality so a
 * mojibake record cannot become visible copy or structured data. */
function cleanRenderableEventText(value: unknown): string {
  const text = cleanEventText(value);
  return text.includes(REPLACEMENT_CHARACTER) ? '' : text;
}

function eventVenue(event: SiteEvent): string {
  return cleanRenderableEventText(event.venue)
    || cleanRenderableEventText(event.address?.locality);
}

function eventPracticalAddress(event: SiteEvent): string {
  const venue = cleanRenderableEventText(event.venue);
  const street = cleanRenderableEventText(event.address?.street);
  const postalCode = cleanRenderableEventText(event.address?.postalCode);
  const locality = cleanRenderableEventText(event.address?.locality) || cleanRenderableEventText(event.comune) || cleanRenderableEventText(event.placeName);
  const distinctVenue = venue && normalizeText(venue) !== normalizeText(locality) ? venue : '';
  const postalLocality = [postalCode, locality].filter(Boolean).join(' ');
  return [distinctVenue, street, postalLocality].filter(Boolean).join(', ');
}

const LOCALES: readonly Locale[] = ['it', 'en', 'de', 'fr'] as const;
const SWISS_CANTON_CODES: ReadonlySet<string> = new Set(CANTON_CODES);
const LIECHTENSTEIN_LOCALITIES: ReadonlySet<string> = new Set(
  [...LIECHTENSTEIN_ABOVE_FLOOR, ...LIECHTENSTEIN_BELOW_FLOOR].map(({ name }) => normalizeText(name)),
);
const EVENT_DETAIL_TEXT_CHANGED_AT = '2026-12-28';
/** Day the Event markup came back to the repeated events still to come. */
const EVENT_DETAIL_SCHEMA_CHANGED_AT = '2026-12-31';
const EVENT_SITEMAP_STEM = 'sitemap-eventi';
const BORDER_EVENT_CANTONS: ReadonlySet<string> = new Set(['TI', 'GR', 'VS']);
const HISTORICAL_SITEMAP_NAME = 'sitemap-eventi-storici.xml';
const SOURCE = EVENT_SOURCES['tio-agenda'];

function isIndexableWordCount(wordCount: number): boolean {
  return wordCount >= MIN_INDEXABLE_WORDS;
}

/**
 * Ladder page numbers that may be listed in `sitemap-eventi.xml`: the ones
 * whose rendered bodies pass the same gate used by `robots`, AND that the
 * pagination policy allows in a sitemap. Since the P1 noindex plan
 * (paginationIndexPolicy, 2026-10-24) no page 2+ of a listing is advertised,
 * so a ladder — which starts at page 2 — contributes nothing; its pages stay
 * reachable through the bucket page's pills.
 */
export function indexableLadderPages(
  renderedPages: ReadonlyArray<{ page: number; wordCount: number }>,
): number[] {
  return renderedPages
    .filter(({ page, wordCount }) => page >= 2 && isIndexableWordCount(wordCount) && isPaginationSitemapEligible(page))
    .map(({ page }) => page);
}

// Localized base segment per canton+locale — shared with the FB poster and
// the weekend-digest article generator (AGENTS.md §6, one source of truth).
// `eventsBasePathForCanton('TI')` is byte-identical to the legacy TI-only
// constant it replaces (see tests/events-nationwide-sources.test.ts).
const basePathCache = new Map<string, Record<Locale, string>>();
function basePathFor(canton: string): Record<Locale, string> {
  // #3739: internal callers already resolve `canton` before reaching here
  // (never blank) — this default only fires if that ever regresses, so it
  // must degrade to the canton-neutral bucket, not silently mislabel Ticino.
  const code = String(canton || UNRESOLVED_CANTON_KEY).toUpperCase();
  let cached = basePathCache.get(code);
  if (!cached) {
    cached = eventsBasePathForCanton(code) as Record<Locale, string>;
    basePathCache.set(code, cached);
  }
  return cached;
}

const LOCALE_OG: Record<Locale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

const INTL_LANG: Record<Locale, string> = {
  it: 'it-IT',
  en: 'en-GB',
  de: 'de-DE',
  fr: 'fr-FR',
};

const HOME_LABEL: Record<Locale, string> = {
  it: 'Home',
  en: 'Home',
  de: 'Startseite',
  fr: 'Accueil',
};

// Notice banner for the permanent archive page kept for events that already
// ended (see `allEndedEvents` in scripts/lib/events-retention.mjs). Historical
// pages stay indexable and appear in their own sitemap; Event JSON-LD retains
// the original event dates and known source status.
const PAST_EVENT_NOTICE: Record<Locale, string> = {
  it: 'Questo evento si è già svolto: le informazioni restano visibili solo per consultazione.',
  en: 'This event has already taken place — the details below are kept for reference only.',
  de: 'Diese Veranstaltung hat bereits stattgefunden — die Angaben dienen nur noch zur Information.',
  fr: 'Cet événement a déjà eu lieu — les informations ci-dessous ne sont conservées qu\'à titre de référence.',
};

/** Lead of the notice above, and the way out it offers to the upcoming events. */
const PAST_EVENT_LABELS: Record<Locale, { ended: string; upcoming: string }> = {
  it: { ended: 'Evento concluso.', upcoming: 'Vedi i prossimi eventi' },
  en: { ended: 'Event ended.', upcoming: 'See upcoming events' },
  de: { ended: 'Veranstaltung beendet.', upcoming: 'Kommende Veranstaltungen ansehen' },
  fr: { ended: 'Événement terminé.', upcoming: 'Voir les prochains événements' },
};

function renderPastEventNotice(locale: Locale, upcomingPath: string): string {
  const { ended, upcoming } = PAST_EVENT_LABELS[locale];
  // `s-01ocQJ` is the amber callout atom of seo-static.css; `ev-past` has no rule of its own.
  return `<p class="ev-past s-01ocQJ"><strong>${esc(ended)}</strong> ${esc(PAST_EVENT_NOTICE[locale])} <a class="ev-lnk" href="${upcomingPath}">${esc(upcoming)} →</a></p>`;
}

const EVENT_LIST_INFEED_AFTER = 12;
const EVENT_LIST_INFEED_MARKER = '<!-- EVENTS_LIST_INFEED -->';
const EVENT_AD_LABEL: Record<Locale, string> = {
  it: 'Pubblicità',
  en: 'Advertisement',
  de: 'Werbung',
  fr: 'Publicité',
};

// Inbound crosslinks the issue asks for: tie event pages into the existing
// border-municipality, salary, blog and job surfaces.
export function eventCrosslinkPaths(section: 'blog' | 'calcolatore' | 'jobBoard'): Record<Locale, string> {
  return Object.fromEntries((['it', 'en', 'de', 'fr'] as const).map(locale => [
    locale, `${locale === 'it' ? '' : `/${locale}`}/${SLUG_TABLES[locale][section]}/`,
  ])) as Record<Locale, string>;
}

const CROSSLINKS: Array<{ href: Record<Locale, string>; label: Record<Locale, string> }> = [
  {
    href: {
      it: '/vivere-in-ticino/comuni-di-frontiera/',
      en: '/en/living-in-ticino/border-municipalities/',
      de: '/de/leben-im-tessin/grenzgemeinden/',
      fr: '/fr/vivre-au-tessin/communes-frontiere/',
    },
    label: {
      it: 'Comuni di frontiera',
      en: 'Border municipalities',
      de: 'Grenzgemeinden',
      fr: 'Communes frontalières',
    },
  },
  {
    href: eventCrosslinkPaths('blog'),
    label: { it: 'Articoli frontalieri', en: 'Cross-border articles', de: 'Grenzgänger-Artikel', fr: 'Articles frontaliers' },
  },
  {
    href: eventCrosslinkPaths('jobBoard'),
    label: { it: 'Lavoro in Ticino', en: 'Jobs in Ticino', de: 'Stellen im Tessin', fr: 'Emplois au Tessin' },
  },
  {
    href: eventCrosslinkPaths('calcolatore'),
    label: { it: 'Calcola stipendio netto', en: 'Net salary calculator', de: 'Nettolohn berechnen', fr: 'Salaire net' },
  },
];

interface Copy {
  hubTitle: string;
  hubH1: string;
  hubLede: string;
  comuneTitle: (c: string) => string;
  comuneH1: (c: string) => string;
  comuneLede: (c: string) => string;
  hubDesc: string;
  comuneDesc: (c: string) => string;
  updated: string;
  source: string;
  statEvents: string;
  statComuni: string;
  statWeekend: string;
  statCategories: string;
  upcoming: string;
  byComune: string;
  byComuneText: string;
  eventsIn: (c: string) => string;
  noEventsSoon: string;
  at: string;
  generatedImageLabel: string;
  licensedImageLabel: string;
  modifiedImageLabel: string;
  exploreMore: string;
  methodologyTitle: string;
  methodology: string;
  faqTitle: string;
  faqHubQ1: string;
  faqHubA1: string;
  faqHubQ2: string;
  faqHubA2: string;
  faqComuneQ1: (c: string) => string;
  faqComuneA1: (c: string) => string;
  faqComuneQ2: string;
  faqComuneA2: string;
  hubLabel: string;
  allEvents: string;
  eventsCount: (n: number) => string;
  // #4414: data-driven 3rd FAQ pair (hub = canton-scoped, comune = per-comune)
  // — real weekly event count + soonest upcoming event, computed at render
  // time from already-available data, instead of reusing generic boilerplate
  // on every page. Hub fields mention the canton name so they go through the
  // same `sub()` substitution as faqHubQ1/faqHubA2 above; comune fields take
  // the comune name as a parameter and never mention "Ticino", so they need
  // no substitution (same split as faqComuneQ1/A1 vs faqComuneQ2/A2).
  faqHubDynamicQ: string;
  faqHubDynamicAHasEvents: (weekCount: number, title: string, date: string) => string;
  faqHubDynamicAEmpty: string;
  faqComuneDynamicQ: (c: string) => string;
  faqComuneDynamicAHasEvents: (c: string, weekCount: number, title: string, date: string) => string;
  faqComuneDynamicAEmpty: (c: string) => string;
}

const COPY: Record<Locale, Copy> = {
  it: {
    hubTitle: 'Eventi in Ticino: agenda aggiornata',
    hubH1: 'Eventi in Ticino, comune per comune',
    hubLede: 'Concerti, mostre, feste e appuntamenti in Ticino raccolti dalle agende ufficiali e raggruppati per comune.',
    comuneTitle: (c) => composePlaceTitle([
      `Eventi a ${c}: agenda aggiornata`,
      `Eventi a ${c}`,
    ], TITLE_MAX_CHARS, (s) => esc(s).length),
    comuneH1: (c) => `Eventi a ${c} e dintorni`,
    comuneLede: (c) => `Tutti i prossimi eventi a ${c} e nella sua regione: concerti, mostre, feste e appuntamenti dall'agenda del Ticino.`,
    hubDesc: 'Agenda eventi del Canton Ticino aggiornata e divisa per comune: concerti, mostre, feste, teatro e appuntamenti utili anche per i frontalieri.',
    comuneDesc: (c) => `Prossimi eventi a ${c} (Ticino): concerti, mostre, feste e appuntamenti dall'agenda ufficiale, con data, orario e luogo.`,
    updated: 'Aggiornato',
    source: 'Fonte',
    statEvents: 'Eventi in arrivo',
    statComuni: 'Comuni coperti',
    statWeekend: 'Questo weekend',
    statCategories: 'Categorie',
    upcoming: 'Prossimi eventi',
    byComune: 'Eventi per comune',
    byComuneText: 'Scegli il tuo comune per vedere gli appuntamenti più vicini a te.',
    eventsIn: (c) => `Prossimi eventi a ${c}`,
    noEventsSoon: 'Nessun evento in agenda nei prossimi giorni. Torna a trovarci: l\'agenda si aggiorna ogni giorno.',
    at: 'presso',
    generatedImageLabel: 'Immagine illustrativa generata con IA',
    licensedImageLabel: 'Foto',
    modifiedImageLabel: 'ritagliata, ridimensionata e convertita in WebP',
    exploreMore: 'Esplora anche',
    methodologyTitle: 'Come raccogliamo gli eventi',
    methodology: 'Gli eventi sono raccolti automaticamente dalle agende pubbliche del Ticino e aggiornati ogni giorno. Ogni evento è attribuito al comune in base al luogo o alla regione indicata dalla fonte. Verifica sempre data, orario e luogo sulla pagina originale dell\'organizzatore prima di metterti in viaggio: orari e disponibilità possono cambiare.',
    faqTitle: 'Domande frequenti',
    faqHubQ1: 'Ogni quanto si aggiorna l\'agenda eventi del Ticino?',
    faqHubA1: 'L\'agenda viene aggiornata automaticamente ogni giorno raccogliendo i nuovi appuntamenti pubblicati dalle fonti ufficiali del cantone.',
    faqHubQ2: 'Gli eventi sono utili anche per i frontalieri?',
    faqHubA2: 'Sì. Molti eventi si svolgono nei comuni vicini al confine e nelle principali città del Ticino, facilmente raggiungibili da chi vive in Italia e lavora in Svizzera.',
    faqComuneQ1: (c) => `Quali eventi ci sono a ${c}?`,
    faqComuneA1: (c) => `In questa pagina trovi i prossimi eventi a ${c} e nella sua regione, con data, orario e luogo. L'elenco si aggiorna ogni giorno dalle agende ufficiali del Ticino.`,
    faqComuneQ2: 'Le informazioni sugli eventi sono ufficiali?',
    faqComuneA2: 'Riprendiamo i dati dalle agende pubbliche. Per orari definitivi, biglietti e dettagli consulta sempre la pagina dell\'organizzatore collegata a ogni evento.',
    hubLabel: 'Eventi Ticino',
    allEvents: 'Vedi tutti gli eventi del Ticino',
    eventsCount: (n) => `${n} ${n === 1 ? 'evento' : 'eventi'}`,
    faqHubDynamicQ: 'Quanti eventi ci sono in Ticino questa settimana?',
    faqHubDynamicAHasEvents: (weekCount, title, date) =>
      `${weekCount} event${weekCount === 1 ? 'o' : 'i'} in programma in Ticino nei prossimi 7 giorni: il prossimo è "${title}" il ${date}${sentenceEndAfterDate(date)}`,
    faqHubDynamicAEmpty: 'Al momento non risultano eventi in programma in Ticino: l\'agenda si aggiorna ogni giorno, torna a controllare presto.',
    faqComuneDynamicQ: (c) => `Quanti eventi ci sono a ${c} questa settimana?`,
    faqComuneDynamicAHasEvents: (c, weekCount, title, date) =>
      `${weekCount} event${weekCount === 1 ? 'o' : 'i'} in programma a ${c} nei prossimi 7 giorni: il prossimo è "${title}" il ${date}${sentenceEndAfterDate(date)}`,
    faqComuneDynamicAEmpty: (c) => `Al momento non risultano eventi in programma a ${c}: l'agenda si aggiorna ogni giorno, torna a controllare presto.`,
  },
  en: {
    hubTitle: 'Events in Ticino: an agenda by municipality',
    hubH1: 'Events in Ticino, municipality by municipality',
    hubLede: 'Concerts, exhibitions, festivals and happenings across Ticino, collected from official agendas and grouped by municipality.',
    comuneTitle: (c) => composePlaceTitle([
      `Events in ${c}: what to do and the latest agenda`,
      `Events in ${c}: latest agenda`,
      `Events in ${c}`,
    ], TITLE_MAX_CHARS, (s) => esc(s).length),
    comuneH1: (c) => `Events in ${c} and around`,
    comuneLede: (c) => `All upcoming events in ${c} and its region: concerts, exhibitions, festivals and happenings from the Ticino agenda.`,
    hubDesc: 'Up-to-date events agenda for the canton of Ticino, grouped by municipality: concerts, exhibitions, festivals, theatre and useful happenings for cross-border commuters too.',
    comuneDesc: (c) => `Upcoming events in ${c} (Ticino): concerts, exhibitions, festivals and happenings from the official agenda, with date, time and venue.`,
    updated: 'Updated',
    source: 'Source',
    statEvents: 'Upcoming events',
    statComuni: 'Municipalities',
    statWeekend: 'This weekend',
    statCategories: 'Categories',
    upcoming: 'Upcoming events',
    byComune: 'Events by municipality',
    byComuneText: 'Pick your municipality to see the happenings closest to you.',
    eventsIn: (c) => `Upcoming events in ${c}`,
    noEventsSoon: 'No events in the agenda for the coming days. Check back soon: the agenda refreshes daily.',
    at: 'at',
    generatedImageLabel: 'Illustrative image generated with AI',
    licensedImageLabel: 'Photo',
    modifiedImageLabel: 'cropped, resized and converted to WebP',
    exploreMore: 'Explore also',
    methodologyTitle: 'How we collect events',
    methodology: 'Events are gathered automatically from public Ticino agendas and refreshed every day. Each event is attributed to a municipality based on the venue or the region given by the source. Always verify date, time and venue on the organiser\'s original page before travelling: times and availability can change.',
    faqTitle: 'FAQ',
    faqHubQ1: 'How often is the Ticino events agenda updated?',
    faqHubA1: 'The agenda is refreshed automatically every day, collecting new happenings published by the canton\'s official sources.',
    faqHubQ2: 'Are these events useful for cross-border commuters?',
    faqHubA2: 'Yes. Many events take place in municipalities near the border and in Ticino\'s main towns, easy to reach for those who live in Italy and work in Switzerland.',
    faqComuneQ1: (c) => `What events are on in ${c}?`,
    faqComuneA1: (c) => `This page lists the upcoming events in ${c} and its region, with date, time and venue. The list refreshes daily from the official Ticino agendas.`,
    faqComuneQ2: 'Is the event information official?',
    faqComuneA2: 'We mirror data from public agendas. For final times, tickets and details always check the organiser\'s page linked on each event.',
    hubLabel: 'Ticino Events',
    allEvents: 'See all Ticino events',
    eventsCount: (n) => `${n} ${n === 1 ? 'event' : 'events'}`,
    faqHubDynamicQ: 'How many events are on in Ticino this week?',
    faqHubDynamicAHasEvents: (weekCount, title, date) =>
      `${weekCount} event${weekCount === 1 ? '' : 's'} coming up in Ticino in the next 7 days: the next one is "${title}" on ${date}${sentenceEndAfterDate(date)}`,
    faqHubDynamicAEmpty: 'There are currently no events scheduled in Ticino: the agenda refreshes daily, check back soon.',
    faqComuneDynamicQ: (c) => `How many events are on in ${c} this week?`,
    faqComuneDynamicAHasEvents: (c, weekCount, title, date) =>
      `${weekCount} event${weekCount === 1 ? '' : 's'} coming up in ${c} in the next 7 days: the next one is "${title}" on ${date}${sentenceEndAfterDate(date)}`,
    faqComuneDynamicAEmpty: (c) => `There are currently no events scheduled in ${c}: the agenda refreshes daily, check back soon.`,
  },
  de: {
    hubTitle: 'Veranstaltungen im Tessin: Agenda nach Gemeinde',
    hubH1: 'Veranstaltungen im Tessin, Gemeinde für Gemeinde',
    hubLede: 'Konzerte, Ausstellungen, Feste und Anlässe im Tessin, aus offiziellen Agenden gesammelt und nach Gemeinde gruppiert.',
    comuneTitle: (c) => composePlaceTitle([
      `Veranstaltungen in ${c}: Programm und aktuelle Agenda`,
      `Veranstaltungen in ${c}: aktuelle Agenda`,
      `Veranstaltungen in ${c}`,
    ], TITLE_MAX_CHARS, (s) => esc(s).length),
    comuneH1: (c) => `Veranstaltungen in ${c} und Umgebung`,
    comuneLede: (c) => `Alle kommenden Veranstaltungen in ${c} und der Region: Konzerte, Ausstellungen, Feste und Anlässe aus der Tessiner Agenda.`,
    hubDesc: 'Aktuelle Veranstaltungsagenda für den Kanton Tessin, nach Gemeinde gegliedert: Konzerte, Ausstellungen, Feste, Theater und nützliche Anlässe auch für Grenzgänger.',
    comuneDesc: (c) => `Kommende Veranstaltungen in ${c} (Tessin): Konzerte, Ausstellungen, Feste und Anlässe aus der offiziellen Agenda, mit Datum, Zeit und Ort.`,
    updated: 'Aktualisiert',
    source: 'Quelle',
    statEvents: 'Kommende Anlässe',
    statComuni: 'Gemeinden',
    statWeekend: 'Dieses Wochenende',
    statCategories: 'Kategorien',
    upcoming: 'Kommende Veranstaltungen',
    byComune: 'Veranstaltungen nach Gemeinde',
    byComuneText: 'Wähle deine Gemeinde, um die Anlässe in deiner Nähe zu sehen.',
    eventsIn: (c) => `Kommende Veranstaltungen in ${c}`,
    noEventsSoon: 'Keine Veranstaltungen in den nächsten Tagen. Schau bald wieder vorbei: Die Agenda wird täglich aktualisiert.',
    at: 'im',
    generatedImageLabel: 'Illustrative KI-generierte Abbildung',
    licensedImageLabel: 'Foto',
    modifiedImageLabel: 'zugeschnitten, skaliert und in WebP konvertiert',
    exploreMore: 'Ebenfalls entdecken',
    methodologyTitle: 'Wie wir Veranstaltungen sammeln',
    methodology: 'Die Veranstaltungen werden automatisch aus öffentlichen Tessiner Agenden gesammelt und täglich aktualisiert. Jeder Anlass wird anhand des Veranstaltungsorts oder der angegebenen Region einer Gemeinde zugeordnet. Prüfe Datum, Zeit und Ort immer auf der Originalseite des Veranstalters: Zeiten und Verfügbarkeit können sich ändern.',
    faqTitle: 'FAQ',
    faqHubQ1: 'Wie oft wird die Tessiner Veranstaltungsagenda aktualisiert?',
    faqHubA1: 'Die Agenda wird automatisch täglich aktualisiert und sammelt neue Anlässe aus den offiziellen Quellen des Kantons.',
    faqHubQ2: 'Sind diese Veranstaltungen auch für Grenzgänger nützlich?',
    faqHubA2: 'Ja. Viele Anlässe finden in grenznahen Gemeinden und in den grösseren Städten des Tessins statt, gut erreichbar für alle, die in Italien wohnen und in der Schweiz arbeiten.',
    faqComuneQ1: (c) => `Welche Veranstaltungen gibt es in ${c}?`,
    faqComuneA1: (c) => `Diese Seite listet die kommenden Veranstaltungen in ${c} und der Region mit Datum, Zeit und Ort. Die Liste wird täglich aus den offiziellen Tessiner Agenden aktualisiert.`,
    faqComuneQ2: 'Sind die Veranstaltungsinfos offiziell?',
    faqComuneA2: 'Wir spiegeln Daten aus öffentlichen Agenden. Für endgültige Zeiten, Tickets und Details prüfe immer die verlinkte Veranstalterseite.',
    hubLabel: 'Tessin Events',
    allEvents: 'Alle Tessiner Veranstaltungen ansehen',
    eventsCount: (n) => `${n} ${n === 1 ? 'Anlass' : 'Anlässe'}`,
    faqHubDynamicQ: 'Wie viele Veranstaltungen gibt es diese Woche im Tessin?',
    faqHubDynamicAHasEvents: (weekCount, title, date) =>
      `${weekCount} Veranstaltung${weekCount === 1 ? '' : 'en'} in den nächsten 7 Tagen im Tessin: die nächste ist „${title}" am ${date}${sentenceEndAfterDate(date)}`,
    faqHubDynamicAEmpty: 'Aktuell sind im Tessin keine Veranstaltungen geplant: Die Agenda wird täglich aktualisiert, schau bald wieder vorbei.',
    faqComuneDynamicQ: (c) => `Wie viele Veranstaltungen gibt es diese Woche in ${c}?`,
    faqComuneDynamicAHasEvents: (c, weekCount, title, date) =>
      `${weekCount} Veranstaltung${weekCount === 1 ? '' : 'en'} in den nächsten 7 Tagen in ${c}: die nächste ist „${title}" am ${date}${sentenceEndAfterDate(date)}`,
    faqComuneDynamicAEmpty: (c) => `Aktuell sind in ${c} keine Veranstaltungen geplant: Die Agenda wird täglich aktualisiert, schau bald wieder vorbei.`,
  },
  fr: {
    hubTitle: 'Événements au Tessin: agenda par commune',
    hubH1: 'Événements au Tessin, commune par commune',
    hubLede: 'Concerts, expositions, fêtes et rendez-vous au Tessin, recueillis dans les agendas officiels et regroupés par commune.',
    comuneTitle: (c) => composePlaceTitle([
      `Événements à ${c}: que faire et agenda à jour`,
      `Événements à ${c}: agenda à jour`,
      `Événements à ${c}`,
    ], TITLE_MAX_CHARS, (s) => esc(s).length),
    comuneH1: (c) => `Événements à ${c} et alentours`,
    comuneLede: (c) => `Tous les prochains événements à ${c} et dans sa région: concerts, expositions, fêtes et rendez-vous de l'agenda du Tessin.`,
    hubDesc: 'Agenda des événements du canton du Tessin à jour, classé par commune: concerts, expositions, fêtes, théâtre et rendez-vous utiles aussi pour les frontaliers.',
    comuneDesc: (c) => `Prochains événements à ${c} (Tessin): concerts, expositions, fêtes et rendez-vous de l'agenda officiel, avec date, horaire et lieu.`,
    updated: 'Mis à jour',
    source: 'Source',
    statEvents: 'Événements à venir',
    statComuni: 'Communes',
    statWeekend: 'Ce week-end',
    statCategories: 'Catégories',
    upcoming: 'Prochains événements',
    byComune: 'Événements par commune',
    byComuneText: 'Choisissez votre commune pour voir les rendez-vous les plus proches.',
    eventsIn: (c) => `Prochains événements à ${c}`,
    noEventsSoon: 'Aucun événement à l\'agenda dans les prochains jours. Revenez bientôt: l\'agenda se met à jour chaque jour.',
    at: 'à',
    generatedImageLabel: 'Image illustrative générée par IA',
    licensedImageLabel: 'Photo',
    modifiedImageLabel: 'recadrée, redimensionnée et convertie en WebP',
    exploreMore: 'À explorer aussi',
    methodologyTitle: 'Comment nous recueillons les événements',
    methodology: 'Les événements sont recueillis automatiquement dans les agendas publics du Tessin et actualisés chaque jour. Chaque événement est attribué à une commune selon le lieu ou la région indiquée par la source. Vérifiez toujours date, horaire et lieu sur la page d\'origine de l\'organisateur avant de vous déplacer: horaires et disponibilités peuvent changer.',
    faqTitle: 'FAQ',
    faqHubQ1: 'À quelle fréquence l\'agenda des événements du Tessin est-il mis à jour?',
    faqHubA1: 'L\'agenda est actualisé automatiquement chaque jour en recueillant les nouveaux rendez-vous publiés par les sources officielles du canton.',
    faqHubQ2: 'Ces événements sont-ils utiles pour les frontaliers?',
    faqHubA2: 'Oui. De nombreux événements se déroulent dans les communes proches de la frontière et dans les principales villes du Tessin, faciles d\'accès pour qui vit en Italie et travaille en Suisse.',
    faqComuneQ1: (c) => `Quels événements ont lieu à ${c}?`,
    faqComuneA1: (c) => `Cette page liste les prochains événements à ${c} et dans sa région, avec date, horaire et lieu. La liste se met à jour chaque jour depuis les agendas officiels du Tessin.`,
    faqComuneQ2: 'Les informations sur les événements sont-elles officielles?',
    faqComuneA2: 'Nous reprenons les données des agendas publics. Pour les horaires définitifs, billets et détails, consultez toujours la page de l\'organisateur liée à chaque événement.',
    hubLabel: 'Événements Tessin',
    allEvents: 'Voir tous les événements du Tessin',
    eventsCount: (n) => `${n} ${n === 1 ? 'événement' : 'événements'}`,
    faqHubDynamicQ: 'Combien d\'événements y a-t-il au Tessin cette semaine?',
    faqHubDynamicAHasEvents: (weekCount, title, date) =>
      `${weekCount} événement${weekCount === 1 ? '' : 's'} prévu${weekCount === 1 ? '' : 's'} au Tessin dans les 7 prochains jours: le prochain est « ${title} » le ${date}${sentenceEndAfterDate(date)}`,
    faqHubDynamicAEmpty: 'Aucun événement n\'est actuellement prévu au Tessin: l\'agenda se met à jour chaque jour, revenez bientôt.',
    faqComuneDynamicQ: (c) => `Combien d'événements y a-t-il à ${c} cette semaine?`,
    faqComuneDynamicAHasEvents: (c, weekCount, title, date) =>
      `${weekCount} événement${weekCount === 1 ? '' : 's'} prévu${weekCount === 1 ? '' : 's'} à ${c} dans les 7 prochains jours: le prochain est « ${title} » le ${date}${sentenceEndAfterDate(date)}`,
    faqComuneDynamicAEmpty: (c) => `Aucun événement n'est actuellement prévu à ${c}: l'agenda se met à jour chaque jour, revenez bientôt.`,
  },
};

// ── Canton-agnostic copy (any canton other than TI) ─────────────────────────
// TI keeps the COPY/DETAIL_COPY/DIGESTS objects above completely untouched —
// verbatim, hand-tuned Italian/German/French idiom (contracted articles like
// "del Ticino", the "im Tessin" preposition, "au/du Tessin") that does NOT
// generalize safely to an arbitrary canton name (see cantonHubEditorial.ts for
// the same documented tradeoff). For every other canton we derive equivalent,
// grammatically-safe copy by substituting the small set of Ticino/Tessin
// phrases with the canton's localized display name, trading a little
// idiomatic polish (irregular per-canton demonyms/genitives, e.g. German
// "Zürcher"/"Walliser", are out of scope — a full 26-canton declension table
// is not worth building) for text that is always correct.
// #3739: display copy for the canton-neutral bucket (`UNRESOLVED_CANTON_KEY`)
// — `getCantonLabel` only knows the 26 real BFS codes, so it would otherwise
// echo the raw sentinel string back into rendered HTML/copy. Label copy
// itself lives in events-utils.mjs (`UNRESOLVED_CANTON_LABEL`), shared with
// the FB events poster (AGENTS.md §6 — single source, no copy-paste).

/** `getCantonLabel`, but canton-neutral-bucket-aware (see `UNRESOLVED_CANTON_KEY`). */
function cantonDisplayLabel(canton: string, locale: Locale): string {
  if (canton.toUpperCase() === UNRESOLVED_CANTON_KEY) return UNRESOLVED_CANTON_LABEL[locale];
  return getCantonLabel(canton, locale as CantonLocale);
}

/**
 * The canton after «in» and after «of», in the forms of `services/cantonList.ts`.
 * A canton page never takes the town form («a Zurigo», «à Zurich»): the city of
 * the same name has its own events page.
 */
function cantonPhrases(canton: string, locale: Locale): { display: string; inCanton: string; ofCanton: string } {
  const display = cantonDisplayLabel(canton, locale);
  const unresolved = canton.toUpperCase() === UNRESOLVED_CANTON_KEY;
  switch (locale) {
    case 'it': {
      const place = unresolved ? `in ${display}` : cantonPlacePhrase(display, locale);
      return {
        display,
        inCanton: place.startsWith('a ') ? `nel Canton ${display}` : place,
        ofCanton: unresolved ? `di ${display}` : place.startsWith('nei ') ? `dei ${display}` : `del Canton ${display}`,
      };
    }
    case 'fr':
      return unresolved
        ? { display, inCanton: `dans d’${display}`, ofCanton: `d’${display}` }
        : { display, inCanton: cantonPlacePhrase(display, locale), ofCanton: `du ${frenchCantonNoun(display)}` };
    case 'de':
      return { display, inCanton: `${germanCantonPreposition(canton)} ${display}`, ofCanton: `von ${display}` };
    case 'en':
      return { display, inCanton: `in ${display}`, ofCanton: `of ${display}` };
  }
}

function cantonSubstitutionRules(canton: string, locale: Locale): Array<[RegExp, string]> {
  const { display, inCanton, ofCanton } = cantonPhrases(canton, locale);
  switch (locale) {
    case 'it':
      return [
        [/\bin tutto il Ticino\b/g, inCanton],
        [/\bdel (?:Canton )?Ticino\b/g, ofCanton],
        [/\(Ticino\)/g, `(${display})`],
        [/\bin Ticino\b/g, inCanton],
        [/\bticinesi\b/g, 'locali'],
        [/\bTicino\b/g, display],
      ];
    case 'en':
      return [[/\bTicino\b/g, display]];
    case 'de':
      return [
        [/Tessiner öffentlichen Verkehr\b/g, 'öffentlichen Verkehrsmitteln'],
        [/\bim ganzen Tessin\b/g, inCanton],
        [/\bim Tessin\b/g, inCanton],
        [/\bdes Tessins\b/g, ofCanton],
        [/Tessiner /g, `${display}-`],
        [/\(Tessin\)/g, `(${display})`],
        [/\bTessin\b/g, display],
      ];
    case 'fr':
      return [
        [/\bdans tout le Tessin\b/g, inCanton],
        [/\bau Tessin\b/g, inCanton],
        [/\bdu (?:canton du )?Tessin\b/g, ofCanton],
        [/\btessinois\b/g, 'locaux'],
        [/\(Tessin\)/g, `(${display})`],
        [/\bTessin\b/g, display],
      ];
  }
}

function applyCantonSubstitution(text: string, rules: Array<[RegExp, string]>): string {
  return rules.reduce((acc, [re, repl]) => acc.replace(re, repl), text);
}

/** Short, budget-safe fallback `hubTitle` per locale — `sub(base.hubTitle)`
 * substitutes the real canton name into a title budgeted for TI's short
 * "Ticino"/"Tessin" with no re-check, so a long canton name (e.g. German
 * "Appenzell Ausserrhoden") can push it past TITLE_MAX_CHARS. Composed via
 * {@link composePlaceTitle} like `comuneTitle`, never emitted verbatim. */
const HUB_TITLE_FALLBACK: Record<Locale, (inCanton: string) => string[]> = {
  it: (place) => [`Eventi ${place}: agenda aggiornata`],
  en: (place) => [`Events ${place}: an updated agenda`],
  de: (place) => [`Veranstaltungen ${place}: aktuelle Agenda`],
  fr: (place) => [`Événements ${place} : agenda à jour`, `Événements ${place}`],
};

const copyCache = new Map<string, Copy>();
/** TI → the literal, hand-tuned `COPY[locale]` object (byte-identical, zero
 * risk). Any other canton → a derived copy with the safe substitution rules
 * above applied to every field that mentions the canton name. */
function copyFor(canton: string, locale: Locale): Copy {
  if (canton.toUpperCase() === 'TI') return COPY[locale];
  const cacheKey = `${canton}|${locale}`;
  const cached = copyCache.get(cacheKey);
  if (cached) return cached;
  const rules = cantonSubstitutionRules(canton, locale);
  const base = COPY[locale];
  const sub = (s: string) => applyCantonSubstitution(s, rules);
  const { inCanton } = cantonPhrases(canton, locale);
  const out: Copy = {
    ...base,
    hubTitle: composePlaceTitle(
      [sub(base.hubTitle), ...HUB_TITLE_FALLBACK[locale](inCanton)],
      TITLE_MAX_CHARS,
      (s) => esc(s).length,
    ),
    hubH1: sub(base.hubH1),
    hubLede: sub(base.hubLede),
    comuneLede: (c: string) => sub(base.comuneLede(c)),
    hubDesc: sub(base.hubDesc),
    comuneDesc: (c: string) => sub(base.comuneDesc(c)),
    methodology: sub(base.methodology),
    faqHubQ1: sub(base.faqHubQ1),
    faqHubA2: sub(base.faqHubA2),
    faqComuneA1: (c: string) => sub(base.faqComuneA1(c)),
    hubLabel: sub(base.hubLabel),
    allEvents: sub(base.allEvents),
    // #4414: hub-scoped dynamic FAQ pair mentions the canton name (base text
    // is TI-hardcoded, e.g. "in Ticino"/"im Tessin") — same sub() treatment
    // as faqHubQ1/faqHubA2 above. Comune-scoped dynamic fields need no
    // substitution (no canton name in their template) so they pass through
    // via the `...base` spread untouched.
    faqHubDynamicQ: sub(base.faqHubDynamicQ),
    faqHubDynamicAHasEvents: (weekCount: number, title: string, date: string) =>
      sub(base.faqHubDynamicAHasEvents(weekCount, title, date)),
    faqHubDynamicAEmpty: sub(base.faqHubDynamicAEmpty),
  };
  copyCache.set(cacheKey, out);
  return out;
}

// ── Swiss-wide events index hub (issue #3645, F3) ───────────────────────────
// Canton-less landing page one level above every canton hub above
// (`/eventi/` + locale variants, from EVENTS_INDEX_PATH — §6, no second copy
// of the segment strings). Own copy object (own literal per-locale text, no
// canton to substitute) — same pattern as OTHER_EVENTS_COPY below rather than
// COPY/copyFor, since there is no single canton name to plug into it.
interface NationalCopy {
  metaTitle: string;
  metaDesc: string;
  h1: string;
  lede: string;
  breadcrumbLabel: string;
  statEvents: string;
  statCantons: string;
  statComuni: string;
  statWeekend: string;
  upcoming: string;
  byCanton: string;
  byCantonText: string;
  faqTitle: string;
  faqQ1: string;
  faqA1: string;
  faqQ2: string;
  faqA2: string;
  methodologyTitle: string;
  methodology: string;
  otherLanguages: string;
  // Pill label on every per-canton hub linking back up to this index page.
  allCantonsLabel: string;
}

const NATIONAL_COPY: Record<Locale, NationalCopy> = {
  it: {
    metaTitle: 'Eventi in Svizzera: agenda per cantone aggiornata',
    metaDesc:
      'Tutti gli eventi in Svizzera raccolti dalle agende ufficiali e divisi per cantone: concerti, mostre, feste e appuntamenti, aggiornati ogni giorno.',
    h1: 'Eventi in Svizzera, cantone per cantone',
    lede: 'Concerti, mostre, feste e appuntamenti in tutta la Svizzera, raccolti dalle agende ufficiali e raggruppati per cantone.',
    breadcrumbLabel: 'Eventi Svizzera',
    statEvents: 'Eventi in arrivo',
    statCantons: 'Cantoni coperti',
    statComuni: 'Comuni coperti',
    statWeekend: 'Questo weekend',
    upcoming: 'Prossimi eventi in Svizzera',
    byCanton: 'Eventi per cantone',
    byCantonText: 'Scegli il tuo cantone per vedere gli eventi più vicini a te.',
    faqTitle: 'FAQ',
    faqQ1: "Con che frequenza si aggiorna l'agenda eventi Svizzera?",
    faqA1: "L'agenda si aggiorna automaticamente ogni giorno, raccogliendo i nuovi appuntamenti pubblicati dalle fonti ufficiali di ogni cantone.",
    faqQ2: 'Posso vedere gli eventi di un singolo cantone?',
    faqA2: "Sì. Scegli il cantone dalla lista qui sopra per vedere l'agenda completa di quella regione, comune per comune.",
    methodologyTitle: 'Come raccogliamo gli eventi',
    methodology:
      "Gli eventi sono raccolti automaticamente dalle agende pubbliche di ogni cantone e aggiornati ogni giorno. Ogni evento è attribuito a un cantone e, quando possibile, a un comune preciso. Verifica sempre data, orario e luogo sulla pagina originale dell'organizzatore prima di spostarti: orari e disponibilità possono cambiare.",
    otherLanguages: 'Altre lingue:',
    allCantonsLabel: 'Tutta la Svizzera',
  },
  en: {
    metaTitle: 'Events in Switzerland: agenda by canton',
    metaDesc:
      "Every event in Switzerland, collected from official agendas and grouped by canton: concerts, exhibitions, festivals and happenings, refreshed daily.",
    h1: 'Events in Switzerland, canton by canton',
    lede: 'Concerts, exhibitions, festivals and happenings across Switzerland, collected from official agendas and grouped by canton.',
    breadcrumbLabel: 'Switzerland Events',
    statEvents: 'Upcoming events',
    statCantons: 'Cantons covered',
    statComuni: 'Municipalities covered',
    statWeekend: 'This weekend',
    upcoming: 'Upcoming events in Switzerland',
    byCanton: 'Events by canton',
    byCantonText: 'Choose your canton to see the events closest to you.',
    faqTitle: 'FAQ',
    faqQ1: 'How often is the Switzerland events agenda updated?',
    faqA1: "The agenda refreshes automatically every day, collecting new happenings published by each canton's official sources.",
    faqQ2: 'Can I see events for a single canton?',
    faqA2: "Yes. Pick a canton from the list above to see that region's full agenda, municipality by municipality.",
    methodologyTitle: 'How we collect events',
    methodology:
      "Events are collected automatically from each canton's public agendas and refreshed every day. Every event is attributed to a canton and, where possible, to a specific municipality. Always check date, time and venue on the organiser's original page before travelling: times and availability can change.",
    otherLanguages: 'Other languages:',
    allCantonsLabel: 'All of Switzerland',
  },
  de: {
    metaTitle: 'Veranstaltungen in der Schweiz: Agenda nach Kanton',
    metaDesc:
      'Alle Veranstaltungen in der Schweiz, gesammelt aus offiziellen Agenden und nach Kanton gruppiert: Konzerte, Ausstellungen, Feste und Anlässe, täglich aktualisiert.',
    h1: 'Veranstaltungen in der Schweiz, Kanton für Kanton',
    lede: 'Konzerte, Ausstellungen, Feste und Anlässe in der ganzen Schweiz, aus offiziellen Agenden gesammelt und nach Kanton gruppiert.',
    breadcrumbLabel: 'Veranstaltungen Schweiz',
    statEvents: 'Kommende Veranstaltungen',
    statCantons: 'Abgedeckte Kantone',
    statComuni: 'Abgedeckte Gemeinden',
    statWeekend: 'Dieses Wochenende',
    upcoming: 'Kommende Veranstaltungen in der Schweiz',
    byCanton: 'Veranstaltungen nach Kanton',
    byCantonText: 'Wähle deinen Kanton, um die Anlässe in deiner Nähe zu sehen.',
    faqTitle: 'FAQ',
    faqQ1: 'Wie oft wird die Schweizer Veranstaltungsagenda aktualisiert?',
    faqA1: 'Die Agenda wird automatisch täglich aktualisiert und sammelt neue Anlässe aus den offiziellen Quellen jedes Kantons.',
    faqQ2: 'Kann ich die Veranstaltungen eines einzelnen Kantons sehen?',
    faqA2: 'Ja. Wähle einen Kanton aus der Liste oben, um die vollständige Agenda dieser Region zu sehen, Gemeinde für Gemeinde.',
    methodologyTitle: 'Wie wir Veranstaltungen sammeln',
    methodology:
      'Die Veranstaltungen werden automatisch aus den öffentlichen Agenden jedes Kantons gesammelt und täglich aktualisiert. Jeder Anlass wird einem Kanton und, wenn möglich, einer genauen Gemeinde zugeordnet. Prüfe Datum, Zeit und Ort immer auf der Originalseite des Veranstalters, bevor du losfährst: Zeiten und Verfügbarkeit können sich ändern.',
    otherLanguages: 'Weitere Sprachen:',
    allCantonsLabel: 'Ganze Schweiz',
  },
  fr: {
    metaTitle: 'Événements en Suisse: agenda par canton',
    metaDesc:
      'Tous les événements en Suisse, recueillis dans les agendas officiels et regroupés par canton: concerts, expositions, fêtes et rendez-vous, mis à jour chaque jour.',
    h1: 'Événements en Suisse, canton par canton',
    lede: 'Concerts, expositions, fêtes et rendez-vous dans toute la Suisse, recueillis dans les agendas officiels et regroupés par canton.',
    breadcrumbLabel: 'Événements Suisse',
    statEvents: 'Événements à venir',
    statCantons: 'Cantons couverts',
    statComuni: 'Communes couvertes',
    statWeekend: 'Ce week-end',
    upcoming: 'Prochains événements en Suisse',
    byCanton: 'Événements par canton',
    byCantonText: 'Choisissez votre canton pour voir les événements les plus proches de vous.',
    faqTitle: 'FAQ',
    faqQ1: "À quelle fréquence l'agenda des événements Suisse est-il mis à jour?",
    faqA1: "L'agenda est actualisé automatiquement chaque jour, en recueillant les nouveaux rendez-vous publiés par les sources officielles de chaque canton.",
    faqQ2: "Puis-je voir les événements d'un seul canton?",
    faqA2: "Oui. Choisissez un canton dans la liste ci-dessus pour voir l'agenda complet de cette région, commune par commune.",
    methodologyTitle: 'Comment nous recueillons les événements',
    methodology:
      "Les événements sont recueillis automatiquement dans les agendas publics de chaque canton et actualisés chaque jour. Chaque événement est attribué à un canton et, si possible, à une commune précise. Vérifiez toujours la date, l'horaire et le lieu sur la page d'origine de l'organisateur avant de vous déplacer: horaires et disponibilités peuvent changer.",
    otherLanguages: 'Autres langues :',
    allCantonsLabel: 'Toute la Suisse',
  },
};

const EVENT_LOCALE_LABEL: Record<Locale, string> = {
  it: 'Italiano',
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
};

function renderEventsIndexLocaleLinks(locale: Locale, copy: NationalCopy): string {
  const links = LOCALES.filter((target) => target !== locale)
    .map(
      (target) =>
        `<a class="rounded-full border border-edge bg-surface px-3 py-1 text-xs font-semibold text-link hover:border-accent-border" href="${nationalIndexPath(target)}" hreflang="${target}" lang="${target}">${EVENT_LOCALE_LABEL[target]}</a>`,
    )
    .join('');

  return `<nav class="mb-4 flex flex-wrap items-center gap-2" aria-label="${esc(copy.otherLanguages)}"><span class="mr-1 text-xs font-semibold text-muted">${esc(copy.otherLanguages)}</span>${links}</nav>`;
}

/** Canonical path for the Swiss-wide index hub (`EVENTS_INDEX_PATH` + trailing slash). */
function nationalIndexPath(locale: Locale): string {
  return `${EVENTS_INDEX_PATH[locale]}/`;
}

const HISTORICAL_ARCHIVE_COPY: Record<Locale, {
  title: string;
  description: string;
  intro: string;
  pageLabel: string;
  navLabel: string;
}> = {
  it: {
    title: 'Archivio degli eventi passati',
    description: 'Archivio degli eventi passati in Ticino e in Svizzera, con collegamenti alle schede e alle informazioni pubblicate dagli organizzatori.',
    intro: 'Questo archivio raccoglie le schede degli eventi che si sono già svolti e ne conserva date, luoghi e informazioni utili. Consulta una scheda per i dettagli pubblicati dall’organizzatore; i programmi passati restano disponibili come riferimento e possono non essere più attuali. L’elenco è ordinato per data e diviso in pagine. Per gli appuntamenti futuri, visita l’agenda aggiornata del Ticino e degli altri cantoni.',
    pageLabel: 'Pagina',
    navLabel: 'Pagine dell’archivio eventi',
  },
  en: {
    title: 'Past events archive',
    description: 'Past event archive for Ticino and Switzerland, with links to event pages and information published by organizers.',
    intro: 'This archive collects pages for events that have already taken place and keeps their dates, venues, and published details available. Open an entry to review the information supplied by its organizer; past programs remain as a reference and may no longer be current. Entries are ordered by event date and split across pages. For upcoming events, return to the updated Ticino and Swiss cantons agenda.',
    pageLabel: 'Page',
    navLabel: 'Past events archive pages',
  },
  de: {
    title: 'Archiv vergangener Veranstaltungen',
    description: 'Archiv vergangener Veranstaltungen im Tessin und in der Schweiz, mit Links zu Veranstaltungsseiten und Angaben der Veranstalter.',
    intro: 'Dieses Archiv sammelt Seiten zu bereits stattgefundenen Veranstaltungen und bewahrt Datum, Ort und veröffentlichte Informationen. Öffnen Sie einen Eintrag, um die Angaben des Veranstalters nachzulesen; vergangene Programme dienen als Referenz und können inzwischen überholt sein. Die Einträge sind nach Veranstaltungsdatum sortiert und auf mehrere Seiten verteilt. Aktuelle Termine finden Sie in der laufend aktualisierten Agenda für das Tessin und die übrigen Kantone.',
    pageLabel: 'Seite',
    navLabel: 'Seiten des Veranstaltungsarchivs',
  },
  fr: {
    title: 'Archives des événements passés',
    description: 'Archives des événements passés au Tessin et en Suisse, avec des liens vers les fiches et les informations publiées par les organisateurs.',
    intro: 'Ces archives rassemblent les fiches des événements qui ont déjà eu lieu et conservent leurs dates, leurs lieux et les informations publiées. Consultez une fiche pour retrouver les détails fournis par l’organisateur; les programmes passés restent disponibles comme référence et peuvent ne plus être à jour. La liste suit la date des événements et se répartit sur plusieurs pages. Pour les prochains rendez-vous, consultez l’agenda actualisé du Tessin et des autres cantons.',
    pageLabel: 'Page',
    navLabel: 'Pages des archives d’événements',
  },
};

const MUNICIPAL_ARCHIVE_COPY: Record<Locale, { intro: string; shortTitle: string }> = {
  it: { intro: 'Date e programmi passati pubblicati dagli organizzatori. Non è un calendario di appuntamenti futuri.', shortTitle: 'Archivio eventi' },
  en: { intro: 'Past dates and programmes published by organisers. This is not a calendar of upcoming events.', shortTitle: 'Event archive' },
  de: { intro: 'Vergangene Termine und Programme laut Veranstalter. Dies ist kein Kalender für kommende Veranstaltungen.', shortTitle: 'Veranstaltungsarchiv' },
  fr: { intro: 'Dates et programmes passés publiés par les organisateurs. Ceci n’est pas un agenda de prochains événements.', shortTitle: 'Archives des événements' },
};

export function historicalEventsArchivePath(locale: Locale, page = 1): string {
  return eventArchivePath(pathFor(locale, 'TI'), locale, page);
}

export function historicalComuneArchivePath(locale: Locale, canton: string, comune: string, page = 1): string {
  return eventArchivePath(pathFor(locale, canton, comune), locale, page);
}

function historicalEventsArchiveAlternates(page: number): string {
  return LOCALES.map((locale) => `  <link rel="alternate" hreflang="${locale}" href="${BASE_URL}${historicalEventsArchivePath(locale, page)}">`)
    .concat(`  <link rel="alternate" hreflang="x-default" href="${BASE_URL}${historicalEventsArchivePath('it', page)}">`)
    .join('\n');
}

function buildNationalAlternates(): string {
  return LOCALES.map((locale) => `  <link rel="alternate" hreflang="${locale}" href="${BASE_URL}${nationalIndexPath(locale)}">`)
    .concat(`  <link rel="alternate" hreflang="x-default" href="${BASE_URL}${nationalIndexPath('it')}">`)
    .join('\n');
}

type DigestCopy = { title: string; h1: string; lede: string; desc: string; faqQ: string; faqA: string };
const digestCopyCache = new Map<string, DigestCopy>();

/** Short, budget-safe fallback `title` per digest key + locale — same
 * overflow risk as `HUB_TITLE_FALLBACK` (canton substituted into a title
 * budgeted for TI's short name, no re-check). Keeps the weekend/week
 * distinction so the two digest pages for one canton never end up with an
 * identical (or near-identical) truncated `<title>`. */
const DIGEST_TITLE_FALLBACK: Record<string, Record<Locale, (inCanton: string, display: string) => string>> = {
  weekend: {
    it: (place) => `Eventi nel weekend ${place}`,
    en: (place) => `Events this weekend ${place}`,
    de: (_place, display) => `Veranstaltungen am Wochenende: ${display}`,
    fr: (_place, display) => `Événements ce week-end : ${display}`,
  },
  week: {
    it: (place) => `Eventi questa settimana ${place}`,
    en: (place) => `Events this week ${place}`,
    de: (_place, display) => `Veranstaltungen diese Woche: ${display}`,
    fr: (_place, display) => `Événements cette semaine : ${display}`,
  },
};

/** Same TI-verbatim / non-TI-substituted split as `copyFor`, applied to a
 * single `DigestDef.copy[locale]` entry. */
function digestCopyFor(def: { key: string; copy: Record<Locale, DigestCopy> }, canton: string, locale: Locale): DigestCopy {
  const base = def.copy[locale];
  if (canton.toUpperCase() === 'TI') return base;
  const cacheKey = `${def.key}|${canton}|${locale}`;
  const cached = digestCopyCache.get(cacheKey);
  if (cached) return cached;
  const rules = cantonSubstitutionRules(canton, locale);
  const sub = (s: string) => applyCantonSubstitution(s, rules);
  const { inCanton, display } = cantonPhrases(canton, locale);
  const fallbackTitle = DIGEST_TITLE_FALLBACK[def.key]?.[locale];
  const out: DigestCopy = {
    title: fallbackTitle
      ? composePlaceTitle([sub(base.title), fallbackTitle(inCanton, display)], TITLE_MAX_CHARS, (s) => esc(s).length)
      : sub(base.title),
    h1: sub(base.h1),
    lede: sub(base.lede),
    desc: sub(base.desc),
    faqQ: sub(base.faqQ),
    faqA: sub(base.faqA),
  };
  digestCopyCache.set(cacheKey, out);
  return out;
}

const CATEGORY_LABEL: Record<string, Record<Locale, string>> = {
  arte: { it: 'Arte', en: 'Art', de: 'Kunst', fr: 'Art' },
  musica: { it: 'Musica', en: 'Music', de: 'Musik', fr: 'Musique' },
  teatro: { it: 'Teatro', en: 'Theatre', de: 'Theater', fr: 'Théâtre' },
  cinema: { it: 'Cinema', en: 'Cinema', de: 'Kino', fr: 'Cinéma' },
  feste: { it: 'Feste', en: 'Festivals', de: 'Feste', fr: 'Fêtes' },
  musei: { it: 'Musei', en: 'Museums', de: 'Museen', fr: 'Musées' },
  conferenze: { it: 'Conferenze', en: 'Talks', de: 'Vorträge', fr: 'Conférences' },
  sport: { it: 'Sport', en: 'Sport', de: 'Sport', fr: 'Sport' },
  appuntamenti: { it: 'Appuntamenti', en: 'Happenings', de: 'Anlässe', fr: 'Rendez-vous' },
  sociale: { it: 'Sociale', en: 'Social', de: 'Soziales', fr: 'Social' },
  altro: { it: 'Eventi', en: 'Events', de: 'Anlässe', fr: 'Événements' },
};

// Source→taxonomy normalization (issue #3742): tio-agenda's own categories
// already ARE the taxonomy keys above (verified live: every tio-agenda
// event.category is one of arte/musica/teatro/cinema/feste/musei/conferenze/
// sport/appuntamenti/sociale/altro), so the lookup below is a no-op for that
// source. The two nationwide sources are not: myswitzerland derives its
// category from a humanized schema.org Event `@type` (English — "Music",
// "Sports", "Theater", "Food", "Exhibition", "Festival", or the generic
// "Event" for 77% of its events), and guidle scrapes a free-text German/
// Italian sub-genre from its "Kategorie" accordion (e.g. "Rock generalmente",
// "Teatro: improvisazione", "Ambient / Electronica" — 47 distinct values,
// none of them a taxonomy key). Left as-is, BOTH fell through to the raw
// title-cased passthrough below, showing the wrong language on non-source
// locales and, for the "Event" default alone, misclassifying 667/1084 (61.5%)
// of ALL crawled events into the generic bucket under the literal English
// word "Event". Normalizing HERE (at label-lookup time, not crawl time) fixes
// every already-crawled event retroactively, not just future crawls.
const SOURCE_CATEGORY_ALIASES: Record<string, string> = {
  // myswitzerland: `humanizeCategory()` output (scripts/crawl-myswitzerland-events.mjs)
  // — one entry per schema.org Event `@type` actually seen live in
  // data/events/by-source/myswitzerland.json (verified 2026-07-07: Event 778,
  // Music 98, Sports 50, Theater 43, Food 22, Exhibition 8, Festival 7).
  event: 'altro',
  music: 'musica',
  sports: 'sport',
  theater: 'teatro',
  food: 'feste',
  exhibition: 'musei',
  festival: 'feste',
};

// guidle: free-text sub-genre keyword rules, checked in order (most specific
// first) so an overlapping word (e.g. "Musical" containing "music") resolves
// to the intended bucket. Matched against the accent-stripped/lowercased
// category (see `normalizeCategoryKey`), so accented variants need no
// duplicate entry. Deliberately conservative: a handful of genuinely
// ambiguous long-tail categories (e.g. "Contemplazione / Meditazione",
// "Salute / Medicina", "Danza libera", "Assistanza nella vita quotidiana")
// are NOT covered here: detail pages leave them out, cards use the generic
// label (see `categoryLabel`).
const CATEGORY_KEYWORD_RULES: Array<[RegExp, string]> = [
  [/teatro|theater|theatre|comm?edia|improvisazion|musical/, 'teatro'],
  [/cinema|\bfilm\b|kino/, 'cinema'],
  [
    /\brock\b|\bpop\b|jazz|classica|klassik|\bfolk\b|\bmusic\w*|musik|ambient|electronica|elettronica|barocco|cantautore|sperimentale|hip.?hop|\blatin\b|metal|hardcore|salsa|reggae|dancehall|industrial|\bnoise\b/,
    'musica',
  ],
  [/festa|festival|\bparty\b|\bcibo\b|sagra/, 'feste'],
  [/\barte\b|kunst|mostra|esposizione|ausstellung/, 'arte'],
  [/museo|museum/, 'musei'],
  [/\bsport\w*|escursionismo|equestre|nautic/, 'sport'],
  [/conferenza|vortrag|\btalk\b/, 'conferenze'],
];

/**
 * Resolve a raw source category to one of `CATEGORY_LABEL`'s taxonomy keys,
 * or `undefined` when nothing matches (caller falls back to the raw
 * passthrough, same as before this normalization existed). Pure, no i18n —
 * exported for direct unit testing.
 */
export function normalizeCategoryKey(category: string | undefined): string | undefined {
  if (!category) return undefined;
  const trimmed = category.trim();
  if (!trimmed) return undefined;
  if (CATEGORY_LABEL[trimmed]) return trimmed; // already a valid taxonomy key
  const normalized = normalizeText(trimmed);
  if (SOURCE_CATEGORY_ALIASES[normalized]) return SOURCE_CATEGORY_ALIASES[normalized];
  for (const [rx, key] of CATEGORY_KEYWORD_RULES) {
    if (rx.test(normalized)) return key;
  }
  return undefined;
}

/**
 * Category shown on agenda and municipality cards. Source labels are machine
 * Italian or French whatever the page language ("Altri musica", "Balade –
 * Excursion"), so a card never prints one: it uses the exact detail groups,
 * then the card-only rules below, then the generic label.
 */
export function categoryLabel(category: string | undefined, locale: Locale): string {
  const key = category?.trim()
    ? normalizeCategoryKey(category) ?? DETAIL_CATEGORY_KEYS.get(detailCategoryKey(category)) ?? cardCategoryKey(category)
    : undefined;
  return CATEGORY_LABEL[key ?? 'altro'][locale];
}

// Long tail of the source feeds, checked in order. Card-only: a detail page
// counts a mapped category as a fact about the event, and these are too coarse.
const CARD_CATEGORY_RULES: Array<[RegExp, string]> = [
  [/\bsci\b|bici|ciclis|\bvelo\b|\bbmx\b|calcio|hockey|pattinaggio|tennis|badminton|ginnastica|atletica|racchette|nuoto|canottaggio|snowboard|skateboard|telemark|trailrunning|alpinismo|arrampicata|bocce|autodifesa|balade|excursion|corsa|fitness|freestyle/, 'sport'],
  [/congress|conference|poesia|seance d'information|\blecture\b|informazion|discussione|filosofi|scienz|\bcorso\b|podcast|expose|storia|stoira|tecnologia|intelligenza artificiale|psicologia/, 'conferenze'],
  [/tango|\bball|dance|danza|flamenco|lindy|cha cha|breakdance/, 'appuntamenti'],
  [/blues|klezmer|fisarmonica|new wave|\bcanto\b|jodel|boogie|swing|\bhouse\b|techno|percussion|steelband|rockabilly|schlager|partytunes|trance|\bdub\b|\bska\b|\borgano\b|\bpiano\b|\bdisco\b|alphorn|\barpa\b|tamburo|italopop|\bacid\b|minimal|tribal|folkmusic|karaoke|concert/, 'musica'],
  [/spettacol|\bcirco\b|acrob|poetry slam|\bmagia\b|varieta|performance|operetta/, 'teatro'],
  [/clubbing|\bclub\b|degustazione|carnevale|folclore|enologia/, 'feste'],
  [/mercat|marche|fiera|\basta\b|inauguration|portes ouvertes|visita/, 'appuntamenti'],
  [/pittura|scultura|design|fumetti|artista visivo|arti visive/, 'arte'],
  [/fede |devozione|servizio|cristianesimo|ecumen|sostegno|associazion|comunita|assemblea|samaritani|pompieri|donazione/, 'sociale'],
];
const cardCategoryKey = (category: string): string | undefined => {
  const normalized = normalizeText(category);
  return CARD_CATEGORY_RULES.find(([rx]) => rx.test(normalized))?.[1];
};

// Exact labels from the source feeds. Detail pages stop here.
const DETAIL_CATEGORY_GROUPS: Record<string, string[]> = {
  musica: [
    'Altri musica', 'Concert', 'Musica chorale', 'Canzone', 'Banda di ottoni', 'Soul', 'A cappella',
    'Gospel', 'Rap', 'Canzonetta', 'Chanson / Musette', "Rock’n’Roll", 'Hardrock', 'Country', 'Funk',
    'Arte vocale', "Musica per piano / organo", 'Musica da Camera', 'Brass Band', 'Big Band', "R’n’B",
    'Punk', 'Opera', 'African Music', 'Electro',
  ],
  musei: ['Visita guidata ulteriore museo', 'Oltre museo / monumento'],
  arte: [
    'Exposition', 'Altra esposizione (importata)', 'Pittura / Disegno', 'Architettura / Design',
    'Altra arte', 'Artigianato', 'Artigianato / Cucito', 'Foto', 'Creatività',
  ],
  teatro: ['Spectacle - Théâtre', 'Cabaret', 'Show', 'Genere drammativo', 'Commedia', 'Altro teatro'],
  cinema: ['Projection', 'Proiezione cinematografica'],
  conferenze: [
    'Conférence - Rencontre', 'Informatica per i amatori', 'Lezione', 'Altri corsi', 'Informatica / Internet',
    'Lettura', 'Lezione / Workshop', 'Favola / Storie', 'Storia', "Riunione d’informazione", 'Astronomia',
    'Domande di società', 'Salute / Medicina', 'Natura / Ambiente', 'Altre parola / letteratura',
    'Altra conoscenza / ambiente', 'Libro / Letterature',
  ],
  feste: ['Animation', 'Divertimento popolare', 'Altri party', 'Après-Ski', 'Open Air', 'Cibo con divertimento'],
  sport: ['Escursione', 'Basket'],
  appuntamenti: [
    'Atelier', 'Visite commentée', 'Danse', 'Giochi da tavolo', 'Danza te stesso', 'Bricolage',
    "Altre offerte di Giochi / sport d’immaginazione", 'Avvento / Natale', 'Visita guidata della città',
    'Fiera commerciale', 'Avvento / Babbo Natale / Natale', 'Stili di danza di più', 'Lotto', 'Mercato',
    'Oltre tour / visite turistiche',
  ],
  sociale: [
    'Comunione', 'Servizio evangelico riformato', 'Altre società', 'Sostegno per i genitori',
    'Incontro dei giovani', 'Servizio catolica romana', 'Aiuto volontari',
    'Assistanza nella vita quotidiana', 'Meeting / Assemblea', 'Altra vita sociale',
  ],
};
const detailCategoryKey = (category: string) => normalizeText(category).replace(/’/g, "'");
const DETAIL_CATEGORY_KEYS = new Map(Object.entries(DETAIL_CATEGORY_GROUPS).flatMap(([key, labels]) =>
  labels.map((label) => [detailCategoryKey(label), key] as const)));

function isGenericDetailCategory(category: string | undefined): boolean {
  const normalizedCategory = normalizeCategoryKey(category)
    ?? DETAIL_CATEGORY_KEYS.get(detailCategoryKey(category ?? ''));
  return !category?.trim() || normalizedCategory === 'altro'
    || ['altri eventi', 'eventi', 'events'].includes(normalizeText(category));
}

function meaningfulDetailCategory(category: string | undefined, locale: Locale): string {
  if (!category?.trim() || isGenericDetailCategory(category)) return '';
  const normalizedCategory = normalizeCategoryKey(category)
    ?? DETAIL_CATEGORY_KEYS.get(detailCategoryKey(category));
  return normalizedCategory ? CATEGORY_LABEL[normalizedCategory][locale]
    : locale === 'it' ? category.trim() : '';
}

export function hasMeaningfulDetailCategoryInEveryLocale(category: string | undefined): boolean {
  return LOCALES.every((locale) => !!meaningfulDetailCategory(category, locale));
}

type CategoryTone = 'accent' | 'info' | 'success' | 'warning' | 'neutral';

/** Emoji + color tone per category — decorative only, drives the card media
 * placeholder and the category chip. `warning`/`success`/etc. here are just
 * the semantic token names reused for variety, no alert meaning implied. */
const CATEGORY_VISUAL: Record<string, { emoji: string; tone: CategoryTone }> = {
  arte: { emoji: '🎨', tone: 'accent' },
  musica: { emoji: '🎵', tone: 'info' },
  teatro: { emoji: '🎭', tone: 'warning' },
  cinema: { emoji: '🎬', tone: 'neutral' },
  feste: { emoji: '🎉', tone: 'warning' },
  musei: { emoji: '🖼️', tone: 'accent' },
  conferenze: { emoji: '🎤', tone: 'info' },
  sport: { emoji: '⚽', tone: 'success' },
  appuntamenti: { emoji: '📅', tone: 'neutral' },
  sociale: { emoji: '🤝', tone: 'success' },
  altro: { emoji: '✨', tone: 'neutral' },
};

function categoryVisual(category: string | undefined): { emoji: string; tone: CategoryTone } {
  return CATEGORY_VISUAL[category ?? ''] ?? CATEGORY_VISUAL.altro;
}

/**
 * Category-tone chip classes, one `.ev-tone-*` atom per tone (index.css,
 * `@layer components`). Each atom expands — via `@apply`, at CSS build time —
 * to exactly the border/background/text triple it replaced
 * (`border-accent-border bg-accent-subtle text-accent`, and so on), so the
 * chip renders identically while ~55 B of repeated utility string per chip
 * leaves the HTML. Kept as an explicit map rather than a template on the key
 * so both halves are greppable; the pairing is pinned by
 * tests/events-card-atoms.test.ts.
 */
const TONE_CHIP_ATOM: Record<CategoryTone, string> = {
  accent: 'ev-tone-accent',
  info: 'ev-tone-info',
  success: 'ev-tone-success',
  warning: 'ev-tone-warning',
  neutral: 'ev-tone-neutral',
};

const TONE_GRADIENT_CLASSES: Record<CategoryTone, string> = {
  accent: 'from-accent-subtle to-surface-raised',
  info: 'from-info-subtle to-surface-raised',
  success: 'from-success-subtle to-surface-raised',
  warning: 'from-warning-subtle to-surface-raised',
  neutral: 'from-neutral-subtle to-surface-raised',
};

// ── Per-category "catalog" fallback image ───────────────────────
// Real event photos only exist once mirrorEventImage() succeeds (source
// had a usable image AND the download/CDN-mirror step worked). Many sources
// 403 hotlinks or carry no image at all — those events use a deterministic,
// site-owned SVG in the visible card/hero. The generic illustration is not
// emitted as Event.image because it does not depict the specific event.
const CATALOG_TONE_HEX: Record<CategoryTone, string> = {
  accent: '#f5f3ff', // --_accent-subtle
  info: '#f0fdfa', // --_info-subtle
  success: '#ecfdf5', // --_success-subtle
  warning: '#fffbeb', // --_warning-subtle
  neutral: '#fafaf9', // --_neutral-subtle
};
const CATALOG_SURFACE_RAISED_HEX = '#f1f5f9'; // --_surface-raised, gradient end (light mode)
const CATALOG_IMAGE_WIDTH = 1200;
const CATALOG_IMAGE_HEIGHT = 675; // 16:9, matches detail-page hero + Google Images min-width guidance

/** Category key used for the catalog image, defaulting unknown/missing
 * categories to `altro` same fallback categoryVisual()/categoryLabel() use. */
function catalogCategorySlug(category: string | undefined): string {
  return category && CATEGORY_VISUAL[category] ? category : 'altro';
}

function catalogImagePath(category: string | undefined): string {
  return `/images/events/catalog/${catalogCategorySlug(category)}.svg`;
}

function catalogImageObjectLd(category: string | undefined, locale: Locale): ImageObjectLd {
  return imageObjectLd({
    contentUrl: `${BASE_URL}${catalogImagePath(category)}`,
    caption: categoryLabel(category, locale),
    width: CATALOG_IMAGE_WIDTH,
    height: CATALOG_IMAGE_HEIGHT,
  });
}

/** Deterministic SVG markup for one category's catalog image. Locale-free
 * by design (only the emoji is drawn) so a single file per category is
 * reused across it/en/de/fr — the translated label lives in the calling
 * page's own `alt` attribute, not baked into the asset. */
function catalogImageSvgMarkup(category: string): string {
  const visual = CATEGORY_VISUAL[category];
  const bg = CATALOG_TONE_HEX[visual.tone];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CATALOG_IMAGE_WIDTH} ${CATALOG_IMAGE_HEIGHT}" width="${CATALOG_IMAGE_WIDTH}" height="${CATALOG_IMAGE_HEIGHT}" role="img">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${bg}"/>
      <stop offset="100%" stop-color="${CATALOG_SURFACE_RAISED_HEX}"/>
    </linearGradient>
  </defs>
  <rect width="${CATALOG_IMAGE_WIDTH}" height="${CATALOG_IMAGE_HEIGHT}" fill="url(#g)"/>
  <text x="${CATALOG_IMAGE_WIDTH / 2}" y="${CATALOG_IMAGE_HEIGHT / 2}" font-size="220" text-anchor="middle" dominant-baseline="central">${visual.emoji}</text>
</svg>
`;
}

/** Writes the fixed set of per-category catalog SVGs once per build
 * (content is deterministic — no need to scan the dataset for which
 * categories are actually used, the whole set is tiny). */
function writeCatalogImages(writeFile: (relPath: string, contents: string) => void): void {
  for (const category of Object.keys(CATEGORY_VISUAL)) {
    writeFile(`images/events/catalog/${category}.svg`, catalogImageSvgMarkup(category));
  }
}

/**
 * Shared presentation-only CSS for every events page (hub, comune, "other
 * events", detail, digest). Pure visual layer — no data/JSON-LD impact:
 *   - `.ev-grid` — breakpoint-free responsive card grid.
 *   - `.ev-card` / `.ev-in` — a single tasteful entrance rise on load,
 *     staggered per grid position; fully disabled under
 *     prefers-reduced-motion (both the animation itself and its resting
 *     opacity/transform are reset so content is never stuck hidden).
 *   - `.ev-featured` — opt-in wrapper (hub/comune/other-events/digest only,
 *     never the detail page's secondary "more events" list) that gives the
 *     soonest event (always `events[0]`, see `upcomingEvents()` sort order
 *     in scripts/lib/events-utils.mjs) a wider, image-forward treatment
 *     from `sm:` up.
 * Detail-page art direction and ad-slot spacing live in the global event atom
 * block in `index.css`; keeping them out of this per-page style string avoids
 * repeating a large CSS payload in every generated detail document.
 * Emitted once per page body; safe to duplicate across independently
 * generated static HTML documents.
 */
const EVENTS_STYLE_BLOCK = `<style>.ev-grid{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}.ev-card,.ev-in{animation:ev-rise .5s cubic-bezier(.16,1,.3,1) both}.ev-grid>.ev-card:nth-child(2){animation-delay:70ms}.ev-grid>.ev-card:nth-child(3){animation-delay:140ms}.ev-grid>.ev-card:nth-child(4){animation-delay:210ms}.ev-grid>.ev-card:nth-child(5){animation-delay:280ms}.ev-grid>.ev-card:nth-child(n+6){animation-delay:350ms}.ev-featured .ev-grid>.ev-card:first-child{grid-column:1/-1}@media(min-width:640px){.ev-featured .ev-grid>.ev-card:first-child{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);align-items:stretch}.ev-featured .ev-grid>.ev-card:first-child .ev-media{aspect-ratio:auto;height:100%;min-height:220px}.ev-featured .ev-grid>.ev-card:first-child h3{font-size:1.375rem;line-height:1.3}}@keyframes ev-rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:translateY(0)}}@media (prefers-reduced-motion:reduce){.ev-card,.ev-in{animation:none;opacity:1;transform:none}}</style>`;

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Nationwide sources (guidle, myswitzerland — #3125) may mix with tio-agenda
 * on the same hub/comune/digest page. The "source" attribution footer must
 * list every DISTINCT source actually present among the events shown, not
 * just the single hardcoded tio-agenda constant — each linking to its own
 * EVENT_SOURCES homepage. For a page that (still) only has one source this
 * renders byte-identical to the previous single-link markup.
 */
function distinctEventSources(events: SiteEvent[]): Array<{ key: string; label: string; homepage: string }> {
  const seen = new Map<string, { key: string; label: string; homepage: string }>();
  for (const e of events) {
    const src = eventSourceRecord(e.sourceKey);
    if (!seen.has(src.key)) {
      seen.set(src.key, { key: src.key, label: src.label, homepage: canonicalEventSourceHomepage(src.homepage) });
    }
  }
  if (seen.size === 0) {
    seen.set(SOURCE.key, { key: SOURCE.key, label: SOURCE.label, homepage: canonicalEventSourceHomepage(SOURCE.homepage) });
  }
  return [...seen.values()];
}

function renderSourceAttribution(events: SiteEvent[], copy: Copy, dateStamp: string): string {
  const links = distinctEventSources(events)
    .map(
      (s) =>
        `<a class="text-link hover:text-link-hover" href="${esc(s.homepage)}" rel="noopener" target="_blank">${esc(s.label)}</a>`,
    )
    .join(', ');
  return `${esc(copy.updated)}: <time datetime="${dateStamp}">${dateStamp}</time> · ${esc(copy.source)}: ${links}`;
}

/** Canonical path of a bucket page: `<canton-base>/<comune>/` (or the canton
 *  base itself for the comune-less bucket). Exported so the ladder test can
 *  assert the two path families never collide (#7743). */
export function pathFor(locale: Locale, canton: string, comune?: string): string {
  const base = basePathFor(canton)[locale];
  if (!comune) return `${base}/`;
  const segment = comune === OTHER_EVENTS_COMUNE_KEY ? OTHER_EVENTS_SEGMENT[locale] : slugifyComune(comune);
  return `${base}/${segment}/`;
}

/** Building an `Intl.DateTimeFormat` costs far more than formatting with it. */
const HUMAN_DATE_FORMATTERS = new Map<Locale, Intl.DateTimeFormat>();

function humanDate(iso: string, locale: Locale): string {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  let formatter = HUMAN_DATE_FORMATTERS.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(INTL_LANG[locale], {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
    HUMAN_DATE_FORMATTERS.set(locale, formatter);
  }
  return formatter.format(d);
}

function dateAtUtcNoon(iso: string): Date | null {
  const normalized = iso.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return null;
  const date = new Date(normalized + 'T12:00:00Z');
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== normalized ? null : date;
}

function localizedEventDateRange(
  startIso: string,
  endIso: string,
  locale: Locale,
  options: Intl.DateTimeFormatOptions,
): string | null {
  const start = dateAtUtcNoon(startIso);
  const end = dateAtUtcNoon(endIso);
  if (!start || !end || end.getTime() <= start.getTime()) return null;
  return new Intl.DateTimeFormat(INTL_LANG[locale], {
    ...options,
    timeZone: 'UTC',
  }).formatRange(start, end);
}

const detailDateFormats = new Map<Locale, Intl.DateTimeFormat>();

function humanDateRange(startIso: string, endIso: string | undefined, locale: Locale, includeYear = false): string {
  if (!endIso || endIso.trim() === startIso.trim()) {
    const date = includeYear ? dateAtUtcNoon(startIso) : null;
    if (!date) return humanDate(startIso, locale);
    let formatter = detailDateFormats.get(locale);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(INTL_LANG[locale], {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
      });
      detailDateFormats.set(locale, formatter);
    }
    return formatter.format(date);
  }
  return localizedEventDateRange(startIso, endIso, locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }) || humanDate(startIso, locale);
}

function isWeekend(iso: string, weekendDays: Set<string>): boolean {
  return weekendDays.has(iso);
}

/** Next Saturday+Sunday ISO days, relative to the build day. */
function weekendSet(todayIso: string): Set<string> {
  const today = new Date(`${todayIso}T00:00:00Z`);
  const out = new Set<string>();
  for (let i = 0; i < 8; i += 1) {
    const d = new Date(today.getTime() + i * 86400000);
    const dow = d.getUTCDay();
    if (dow === 6 || dow === 0) out.add(d.toISOString().slice(0, 10));
  }
  return out;
}

function buildAlternates(canton: string, comune?: string): string {
  return LOCALES.map((locale) => ` <link rel="alternate" hreflang="${locale}" href="${BASE_URL}${pathFor(locale, canton, comune)}">`)
    .concat(` <link rel="alternate" hreflang="x-default" href="${BASE_URL}${pathFor('it', canton, comune)}">`)
    .join('\n');
}

/** Canonical path of a per-event detail page: `<base>/<comune>/<event-slug>/`.
 * `canton` defaults to 'TI' so existing 3-arg callers (tests, the FB poster)
 * keep resolving the legacy Ticino path untouched. */
export function pathForEventDetail(locale: Locale, comune: string, eventSlug: string, canton: string = 'TI'): string {
  const segment = comune === OTHER_EVENTS_COMUNE_KEY ? OTHER_EVENTS_SEGMENT[locale] : slugifyComune(comune);
  return `${basePathFor(canton)[locale]}/${segment}/${eventSlug}/`;
}

function buildEventAlternates(canton: string, comune: string, eventSlug: string): string {
  return LOCALES.map(
    (locale) => ` <link rel="alternate" hreflang="${locale}" href="${BASE_URL}${pathForEventDetail(locale, comune, eventSlug, canton)}">`,
  )
    .concat(` <link rel="alternate" hreflang="x-default" href="${BASE_URL}${pathForEventDetail('it', comune, eventSlug, canton)}">`)
    .join('\n');
}

function renderMetric(label: string, value: string, detail?: string): string {
  return `<div class="ev-metric">
    <dt class="ev-metric-t">${esc(label)}</dt>
    <dd class="ev-metric-v">${esc(value)}</dd>
    ${detail ? `<p class="ev-metric-d">${esc(detail)}</p>` : ''}
  </div>`;
}

/** ICU-independent Central-European offset for a UTC instant — `+02:00` in CEST,
 * `+01:00` in CET. EU DST runs from 01:00 UTC on the last Sunday of March to
 * 01:00 UTC on the last Sunday of October. Deterministic fallback for when ICU
 * timezone data is unavailable (a `small-icu` Node build, where formatting
 * `Europe/Zurich` throws) — without it the offset would collapse to a fixed
 * `+01:00`, shifting every summer event in the indexed JSON-LD by an hour. */
function centralEuropeanOffset(d: Date): '+01:00' | '+02:00' {
  const year = d.getUTCFullYear();
  // Day-of-month of the last Sunday of a 0-based `month` (UTC): start from the
  // month's last day and step back by its weekday index.
  const lastSunday = (month: number): number => {
    const lastDay = new Date(Date.UTC(year, month + 1, 0));
    return lastDay.getUTCDate() - lastDay.getUTCDay();
  };
  const dstStart = Date.UTC(year, 2, lastSunday(2), 1); // last Sun March 01:00 UTC
  const dstEnd = Date.UTC(year, 9, lastSunday(9), 1); // last Sun October 01:00 UTC
  const t = d.getTime();
  return t >= dstStart && t < dstEnd ? '+02:00' : '+01:00';
}

/** Europe/Zurich UTC offset at a local date and time — `+02:00` in CEST (summer),
 * `+01:00` in CET (winter). Hardcoding one of them shifts the JSON-LD time by
 * an hour for half the year, and the offset of noon is wrong for a night that
 * ends before the clocks change. Prefers ICU `longOffset` (authoritative on the
 * historical/future rule); falls back to a computed CET/CEST when the build
 * Node ships `small-icu` and `Intl.DateTimeFormat` either throws on the unknown
 * `Europe/Zurich` zone or yields no `longOffset` — never a fixed `+01:00`. */
export function zurichOffset(isoDate: string, time = '12:00'): string {
  for (const offset of ['+02:00', '+01:00']) {
    const instant = new Date(`${isoDate}T${time}:00${offset}`);
    if (!Number.isNaN(instant.getTime()) && zurichOffsetAt(instant) === offset) return offset;
  }
  return '+01:00';
}

let zurichOffsetFormatter: Intl.DateTimeFormat | undefined;

function zurichOffsetAt(d: Date): string {
  try {
    // Kept only while it comes from the current `Intl`, so an `Intl` without the zone reaches the fallback.
    if (!(zurichOffsetFormatter instanceof Intl.DateTimeFormat)) {
      zurichOffsetFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Zurich', timeZoneName: 'longOffset' });
    }
    const parts = zurichOffsetFormatter.formatToParts(d);
    const tz = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
    const m = /([+-]\d{2}:\d{2})/.exec(tz);
    if (m) return m[1];
  } catch {
    // small-icu build: `Europe/Zurich` is unavailable and throws RangeError —
    // fall through to the deterministic CET/CEST computation below.
  }
  return centralEuropeanOffset(d);
}

/** Google shows a few dates at most; more nodes only make the page heavier. */
const MAX_EVENT_OCCURRENCES = 10;
/**
 * Sources whose `startDate` is the first real date of a repeated event
 * (`summarizeOccurrences`, `eventDatesFromTimings`). Elsewhere, e.g.
 * myswitzerland, it can be the opening of a window in which nothing happens.
 */
const FIRST_DATE_SOURCES: ReadonlySet<string> = new Set(['guidle', 'openagenda']);

type EventDates = Pick<SiteEvent, 'startDate' | 'endDate' | 'startTime' | 'endTime'>;

function clockTime(value: unknown): string | undefined {
  const [, hour, minute] = /^(\d{1,2}):([0-5]\d)$/.exec(typeof value === 'string' ? value.trim() : '') ?? [];
  return hour && Number(hour) < 24 ? `${hour.padStart(2, '0')}:${minute}` : undefined;
}

/** Every day from `start` to `end` is in `days`. */
function coversEveryDay(days: ReadonlySet<string>, start: string, end: string): boolean {
  const last = dateAtUtcNoon(end);
  const day = dateAtUtcNoon(start);
  if (!day || !last || day > last) return false;
  for (; day <= last; day.setUTCDate(day.getUTCDate() + 1)) {
    if (!days.has(day.toISOString().slice(0, 10))) return false;
  }
  return true;
}

/**
 * The dates an event page may mark up, following Google's Event guidelines:
 * consecutive days are one Event with a start and an end, separate dates are one
 * Event each. Repeated events without their real dates get none.
 */
export function eventMarkupDates(event: SiteEvent, todayIso: string): EventDates[] {
  const { startDate, endDate, startTime, endTime } = event;
  const days = new Set((Array.isArray(event.occurrenceDates) ? event.occurrenceDates : [])
    .filter((day) => typeof day === 'string' && dateAtUtcNoon(day) !== null));
  if (event.recurring !== true && days.size < 2) return [{ startDate, endDate, startTime, endTime }];

  // The source gives one time, the one of the first date: it is not repeated on
  // the others, and it is not the length of a run of days.
  const singleDay = (day: string): EventDates => (day === startDate
    ? { startDate: day, endDate: day, startTime, endTime }
    : { startDate: day, endDate: day });
  const lastDay = endDate || startDate;
  const run = [startDate === lastDay ? singleDay(startDate) : { startDate, endDate: lastDay }];
  if (event.everyDay === true) return run;
  if (days.size === 0) {
    return FIRST_DATE_SOURCES.has(event.sourceKey) && startDate >= todayIso ? [singleDay(startDate)] : [];
  }
  if (coversEveryDay(days, startDate, lastDay)) {
    return run;
  }
  return [...days].filter((day) => day >= todayIso).sort().slice(0, MAX_EVENT_OCCURRENCES).map(singleDay);
}

/**
 * Event nodes of one detail page, ended or still to come. A node needs what
 * Google requires (name, start, place with an address) and valid values in
 * every optional field it carries; a missing optional field stays missing.
 */
export function eventDetailLd(
  event: SiteEvent,
  locale: Locale,
  canonicalUrl: string,
  todayIso: string,
): Record<string, unknown>[] {
  // Tickets of an ended event are no longer for sale, whatever the last crawl read.
  const ended = (event.endDate || event.startDate) < todayIso;
  const price = ended && event.price ? { ...event.price, availability: undefined } : event.price;
  return eventMarkupDates(event, todayIso)
    .map((dates) => eventLd(
      { ...event, startTime: undefined, endTime: undefined, ...dates, price, recurring: false },
      locale,
      canonicalUrl,
    ))
    .filter((schema): schema is Record<string, unknown> => schema !== null
      && validateEventStructuredData(schema, canonicalUrl, { allowUnknownAddressCountry: true }).length === 0)
    .map((schema, index) => {
      if (index === 0) return schema;
      // Same place, source and picture on every date: the coordinates, the source
      // link and the picture's licence are stated once, or the markup of ten dates
      // would outweigh the text of the page.
      const { sameAs: _sameAs, image, location, ...rest } = schema;
      const { geo: _geo, ...place } = location as Record<string, unknown>;
      return { ...rest, location: place, image: (image as ImageObjectLd | undefined)?.contentUrl ?? image };
    });
}

/** Bytes later build steps add to every page (CDN rewrite: 651), rounded up. */
const LATER_BUILD_BYTES = 1024;

/**
 * The page with as many of its separate dates marked up as its text can carry:
 * the site keeps visible text above a tenth of the HTML (`audit:text-html-ratio`),
 * and a short page with ten Event nodes falls below. The last dates go first; the
 * reader still sees them all in the list.
 */
function withDatesTheTextCarries(html: string, schemas: Record<string, unknown>[], script: string): string {
  if (schemas.length < 2) return html;
  const text = html
    .replace(/<!--[\s\S]*?-->|<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>|<[^>]+>|&[#\w]+;/gi, ' ')
    .replace(/\s+/g, ' ');
  const room = Buffer.byteLength(text) * 10 - LATER_BUILD_BYTES - (Buffer.byteLength(html) - Buffer.byteLength(script));
  let kept = schemas.length;
  let fitting = script;
  while (kept > 1 && Buffer.byteLength(fitting) >= room) {
    kept -= 1;
    fitting = inlineScriptJson(kept === 1 ? schemas[0] : schemas.slice(0, kept));
  }
  return kept === schemas.length ? html : html.replace(script, () => fitting);
}

/**
 * `<lastmod>` day of the page of an event still to come: its last recorded change,
 * or the day a release changed its text or gave it back the Event markup. Ended
 * events got the markup back too, but keep their own date: renewing their many
 * pages would take Google's crawl away from the upcoming ones it does not know yet.
 */
export function eventPageChangedAt(event: SiteEvent, hasNewText: boolean, todayIso: string): string | undefined {
  const regainedMarkup = event.recurring === true
    && (event.endDate || event.startDate) >= todayIso
    && eventDetailLd(event, 'it', BASE_URL, todayIso).length > 0;
  return [
    event.contentChangedAt,
    hasNewText ? EVENT_DETAIL_TEXT_CHANGED_AT : undefined,
    regainedMarkup ? EVENT_DETAIL_SCHEMA_CHANGED_AT : undefined,
  ].filter((day): day is string => /^\d{4}-\d{2}-\d{2}$/.test(day ?? '')).sort().at(-1);
}

/**
 * schema.org/Event object for one agenda entry.
 *
 * A validated rewrite is used only while its facts still agree with the
 * structured event record. Unknown location, country, price and organizer facts
 * stay absent, for ended events too. The object describes one specific
 * occurrence: `eventDetailLd()` picks the dates of a repeated event.
 */
export function eventLd(
  event: SiteEvent,
  locale: Locale,
  canonicalUrl?: string,
): Record<string, unknown> | null {
  if (event.recurring === true) return null;

  // Real location only (#3508): nationwide sources (guidle, myswitzerland)
  // can ship events with an unresolved canton (''). Never stamp Ticino/TI
  // on those — addressLocality falls back to the crawled venue (a town
  // name for those sources) and addressRegion is omitted when unknown.
  const rawCantonCode = cleanRenderableEventText(event.canton).toUpperCase();
  const cantonCode = SWISS_CANTON_CODES.has(rawCantonCode) ? rawCantonCode : '';
  const cantonName = cantonCode ? getCantonLabel(cantonCode, locale as CantonLocale) : '';
  const addressLocality = cleanRenderableEventText(event.address?.locality);
  const addressStreet = cleanRenderableEventText(event.address?.street);
  const addressPostalCode = cleanRenderableEventText(event.address?.postalCode);
  const addressRegion = cleanRenderableEventText(event.address?.region);
  const comune = cleanRenderableEventText(event.comune);
  const placeName = cleanRenderableEventText(event.placeName);
  // A municipality is a valid representative location when the event has no
  // more specific venue. A canton or country is not a venue/locality.
  const locality = addressLocality || comune || placeName;
  const venueName = cleanRenderableEventText(event.venue) || locality;
  const title = localizedTitle(event, locale);
  const startDate = cleanRenderableEventText(event.startDate);
  const hasLocationAddress = Boolean(locality || addressStreet || addressPostalCode);
  if (!title || isNonPublicEventTitle(event.title) || isNonPublicEventTitle(title)
    || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !venueName || !hasLocationAddress) return null;

  const startTime = clockTime(event.startTime);
  const endTime = clockTime(event.endTime);
  const endDay = event.endDate || startDate;
  const startIso = startTime ? `${startDate}T${startTime}:00${zurichOffset(startDate, startTime)}` : startDate;
  const timedEnd = startTime && endTime ? `${endDay}T${endTime}:00${zurichOffset(endDay, endTime)}` : undefined;
  // Without an end time a date-only same-day end would compare as midnight,
  // before a known start time: omit that optional end date rather than
  // inventing an end instant.
  const endIso = timedEnd && Date.parse(timedEnd) > Date.parse(startIso)
    ? timedEnd
    : !startTime || event.endDate !== event.startDate ? event.endDate : undefined;
  const cat = categoryLabel(event.category, locale);
  const when = humanDateRange(event.startDate, event.endDate, locale);
  const factualDescription = `${title} — ${cat} ${COPY[locale].at} ${venueName}${locality && venueName !== locality ? ` (${locality}${cantonName ? `, ${cantonName}` : ''})` : ''}, ${when}`
    + `${startTime ? ` ${startTime}` : ''}.`;
  const rewriteDescription = event.descriptionRewriteValidated === true
    ? localizedDescription(event, locale)?.trim()
    : undefined;
  const description = rewriteDescription && rewriteDescription.length >= 30
    && !isMinimalRewriteDescription(rewriteDescription)
    ? rewriteDescription
    : factualDescription;
  const addressCountry = cantonCode ? 'CH' : LIECHTENSTEIN_LOCALITIES.has(normalizeText(locality)) ? 'LI' : undefined;
  const { sourceUrl, organizer, performer } = publicEventPeople(event, title, venueName);
  const eventImage = mirroredEventImageObject(event) ?? catalogImageObjectLd(event.category, locale);
  const confidentPrice = hasConfidentPrice(event.price);
  const confidentlyFree = confidentPrice && (
    event.price?.amount === 0
    || (event.price?.isFree === true && event.price?.amount === null)
  );
  // A minimum price (AggregateOffer.lowPrice, including Eventfrog's
  // lowestTicketPrice) is a floor, not THE price; preserve a valid upper bound
  // when the source supplies one.
  const fromPrice = isFromEventPrice(event.price);
  const currency = typeof event.price?.currency === 'string' ? event.price.currency.trim().toUpperCase() : '';
  let hasValidCurrency = false;
  if (/^[A-Z]{3}$/.test(currency)) {
    try {
      hasValidCurrency = currency !== 'XXX'
        && new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().currency === currency;
    } catch {
      hasValidCurrency = false;
    }
  }
  const highPrice = fromPrice && typeof event.price?.highPrice === 'number' && event.price.highPrice > (event.price.amount ?? 0)
    ? event.price.highPrice
    : undefined;
  const validFrom = normalizeSchemaOrgDateTime(event.price?.validFrom);
  const availability = normalizeSchemaOrgItemAvailability(event.price?.availability);
  const offerUrl = event.price?.url || (/^https?:\/\//i.test(event.ticketUrl ?? '') ? event.ticketUrl : undefined);
  const offer = confidentPrice && hasValidCurrency
    ? {
      '@type': fromPrice ? 'AggregateOffer' : 'Offer',
      ...(fromPrice
        ? { lowPrice: event.price!.amount, ...(highPrice !== undefined ? { highPrice } : {}) }
      : { price: confidentlyFree ? 0 : event.price!.amount }),
      priceCurrency: currency,
      ...(availability ? { availability } : {}),
      ...(validFrom ? { validFrom } : {}),
      ...(offerUrl ? { url: offerUrl } : {}),
    }
    : undefined;
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: title,
    startDate: startIso,
    ...(endIso ? { endDate: endIso } : {}),
    eventStatus: event.eventStatus ? EVENT_STATUS_LD[event.eventStatus] : 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: {
      '@type': 'Place',
      name: venueName,
      address: {
        '@type': 'PostalAddress',
        ...(addressStreet ? { streetAddress: addressStreet } : {}),
        ...(addressPostalCode ? { postalCode: addressPostalCode } : {}),
        ...(locality ? { addressLocality: locality } : {}),
        ...(addressRegion || cantonCode ? { addressRegion: addressRegion || cantonCode } : {}),
        ...(addressCountry ? { addressCountry } : {}),
      },
      ...(event.geo
        ? { geo: { '@type': 'GeoCoordinates', latitude: event.geo.lat, longitude: event.geo.lng } }
        : {}),
    },
    ...(description ? { description } : {}),
    image: eventImage,
    ...(organizer ? { organizer } : {}),
    ...(performer ? { performer } : {}),
    // On a detail page `url` is OUR canonical page (the page about the event);
    // the original source is then surfaced as `sameAs`. On aggregate pages
    // (no canonicalUrl) we keep the source URL.
    url: canonicalUrl || sourceUrl,
    ...(canonicalUrl && sourceUrl ? { sameAs: [sourceUrl] } : {}),
    // Only a confident source field may assert free admission.
    ...(confidentlyFree && offer ? { isAccessibleForFree: true } : {}),
    ...(offer ? { offers: offer } : {}),
  };
}

/**
 * Event or generated-library image → schema.org ImageObject with the GSC licensable-image
 * quintet (services/seo/imageObjectLd.ts — acquireLicensePage, copyrightNotice,
 * license, creator, creditText), or `null` when there is no image to show.
 *
 * No-hotlink guard (issue #3036 item 3): every crawler (mirrorEventImage,
 * scripts/lib/events-utils.mjs) is contracted to store `imageUrl` as EITHER a
 * site-relative `/images/events/...` mirrored path OR leave it unset — never
 * the raw third-party flyer URL. This guard is defense-in-depth against stale
 * pre-mirroring data (e.g. a `data/events.json` snapshot committed before a
 * given source crawler mirrored its images): an `imageUrl` that is NOT
 * site-relative is treated exactly like "no image at all" rather than ever
 * being embedded as a hotlink in production JSON-LD. Event.image falls back
 * to the site-owned category catalog illustration when mirroring failed.
 *
 * License honesty: a generated-library record or an allowlisted source with
 * an explicit open-image policy can reach this function. The current source
 * allowlist is OpenAgenda's Licence Ouverte 2.0, and the crawler separately
 * rejects image records with a rights-reserved credit. Every other source is
 * treated as no image even if stale data still carries a site-relative URL.
 */
function mirroredEventImageObject(event: SiteEvent): ImageObjectLd | null {
  const raw = event.imageUrl;
  if (!raw || !raw.startsWith('/') || !hasPublishedEventImage(event)) return null;
  const generated = isGeneratedEventImage(event);
  const licensedPhoto = isLicensedEventLibraryPhoto(event);
  const licenseUrl = eventImageLicenseUrl(event);
  const creator = licensedPhoto && event.imageAuthor
    ? {
      '@type': 'Person' as const,
      name: event.imageAuthor.name,
      ...(event.imageAuthor.url ? { url: event.imageAuthor.url } : {}),
    }
    // A picture that came with the event belongs to whoever credits it, not to the site.
    : !generated && (event.imageCredit || event.sourceName)
      ? { '@type': 'Organization' as const, name: String(event.imageCredit || event.sourceName) }
      : undefined;
  return imageObjectLd({
    contentUrl: `${BASE_URL}${raw}`,
    caption: cleanEventText(event.title),
    creditText: [
      event.imageCredit || event.sourceName,
      ...(Array.isArray(event.imageModifications) && event.imageModifications.length
        ? ['cropped, resized and converted to WebP']
        : []),
    ].join(' · '),
    width: 1200,
    height: 675,
    ...(creator ? { creator } : {}),
    ...(licenseUrl
      ? {
        license: licenseUrl,
        // Generated and OpenAgenda images point to their terms. A real
        // licensed photo keeps the per-image acquisition page from its
        // verified registry record.
        acquireLicensePage: licensedPhoto
          ? event.imageAcquireLicensePage || event.imageSourcePageUrl || licenseUrl
          : licenseUrl,
        copyrightNotice: licensedPhoto
          ? event.imageCopyrightNotice || event.imageCredit || event.sourceName
          : generated
            ? `Generated by ${event.imageProvider || 'the image provider'}; provider terms apply.`
            : `${event.imageCredit || event.sourceName}; provider licence applies.`,
      }
      : {}),
  });
}

/**
 * Character cap for {@link cardExcerpt}. 160 is above the dataset's p50
 * description length (104 chars) and just under its p90 (187), so the typical
 * event shows its whole summary and only the long tail is cut — a cap that
 * mostly does nothing is what keeps the excerpt a real summary rather than a
 * uniform stub. Word-aware via `truncateHeadline` (never a mid-word cut), and
 * `.ev-x`'s `line-clamp-3` bounds the card height regardless of what a source
 * ships.
 */
const CARD_EXCERPT_CHARS = 160;

/**
 * How many events a comune hub (and the comune-less `altri-eventi` sentinel)
 * renders as full CARDS. Was an inline `80` literal duplicated at both render
 * sites; named here because `renderOverflowIndex()` has to slice at exactly the
 * same offset — an overflow index computed against a different cap would either
 * skip events (re-orphaning them, the #5434 bug) or repeat carded ones.
 *
 * Every event past the cap is still linked, just as a text row.
 */
const EVENT_CARD_CAP = 80;
const HISTORICAL_ARCHIVE_PAGE_SIZE = 100;

/**
 * Number of full cards on the comune-less `altri-eventi` sentinel. It is the
 * largest, heterogeneous event list, so the first cards provide the main
 * discovery surface while the rest continue in linked `<bucket>/page-N/`
 * windows as text rows. No event is discarded; only its presentation changes.
 * Comune hubs keep the larger `EVENT_CARD_CAP` because their cards introduce a
 * short, coherent local list.
 *
 * The card slice and `renderOverflowIndex()` MUST use this same value so every
 * event appears exactly once across the card list and overflow pages.
 */
const OTHER_EVENTS_CARD_CAP = 24;

/**
 * How many overflow ROWS one page carries before the remainder continues on
 * `<bucket>/page-N/` (issue #7329). The number of ladder pages is what the
 * canton hub has to link (see `renderHubLadderIndex`), so the window size also
 * controls the width of that navigation — 1155 rows is 4 pages at 300, 12 at
 * 100.
 *
 * NOT a reachability cap. Every row still exists, just on a numbered page that
 * the hub links directly; changing this number changes only how the same rows
 * are split, never how many are rendered.
 */
const OVERFLOW_ROWS_PER_PAGE = 300;

/**
 * The event's own summary, shown on every card in every listing (canton hub,
 * comune page, digest, and the "more events" grid on a detail page).
 *
 * Why the card carries prose at all. Before this, a card showed title + date +
 * venue + comune — ~90 B of text inside 1 423 B of markup. A reader scanning
 * "altri eventi a Lugano" had no way to tell a chamber concert from a
 * children's workshop without opening each one; a validated rewrite, when
 * available, provides that summary without exposing acquired source prose.
 * Same correction shape as the FAQ-hub
 * per-question pages, where each sibling link grew the opening of its own
 * answer.
 *
 * Returns '' while an event has no validated rewrite, and the card degrades
 * to exactly its factual-only shape.
 */
function cardExcerpt(event: SiteEvent, locale: Locale): string {
  const raw = localizedDescription(event, locale);
  if (!raw) return '';
  // Cached rewrites may still contain line breaks; collapse before measuring so
  // the cap counts real characters, not layout whitespace.
  const flat = String(raw).replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  return truncateHeadline(flat, CARD_EXCERPT_CHARS);
}

/**
 * One event card. When `detailHref` is provided the title links to OUR internal
 * event detail page (indexable); otherwise it falls back to the external
 * event URL — used for events without a comune that have no
 * detail page.
 */
function renderEventCard(event: SiteEvent, locale: Locale, detailHref?: string | null): string {
  const cat = categoryLabel(event.category, locale);
  const visual = categoryVisual(event.category);
  const when = humanDate(event.startDate, locale);
  const time = event.startTime ? ` · ${esc(event.startTime)}` : '';
  const place = eventVenue(event);
  const cardTitle = localizedTitle(event, locale);
  const excerpt = cardExcerpt(event, locale);
  const comune = cleanRenderableEventText(event.comune);
  // `after:absolute after:inset-0` (`.ev-a`) makes the whole card clickable
  // (stretched link) while the visible accessible name/href/rel/target stay
  // exactly the same as before — `article.relative` (`.ev-card`) below is its
  // positioning context.
  const titleLink = detailHref
    ? `<a class="ev-a" href="${esc(detailHref)}">${esc(cardTitle)}</a>`
    : `<a class="ev-a" href="${esc(eventReferralUrl(event.url, event))}" rel="noopener" target="_blank">${esc(cardTitle)}</a>`;
  // `imageUrl` only ever holds a mirrored site-relative path (see
  // `mirrorEventImage()`); a raw third-party URL is never rendered here
  // (defense-in-depth, mirrors the same guard in `mirroredEventImageObject`).
  // No direct photo → per-category catalog SVG (real, site-owned, same-origin
  // <img> with width/height/alt) instead of a decorative div with no <img> at
  // all — see writeCatalogImages()/catalogImagePath() above.
  const hasImage = hasPublishedEventImage(event);
  const generated = isGeneratedEventImage(event);
  const imageAlt = generated ? `${cardTitle} — ${COPY[locale].generatedImageLabel}` : cardTitle;
  const media = hasImage && event.imageUrl
    ? `<img class="ev-img ev-imgz" src="${esc(event.imageUrl)}" width="480" height="270" loading="lazy" alt="${esc(imageAlt)}">`
    : `<img class="ev-img" src="${esc(catalogImagePath(event.category))}" width="480" height="270" loading="lazy" alt="${esc(cat)}">`;
  // `group` stays inline: it is a variant MARKER with no declarations of its
  // own (`@apply group` is not expressible), and `.ev-imgz`'s
  // `group-hover:scale-105` needs it on the ancestor.
  return `<article class="ev-card group">
    <div class="ev-media">
      ${media}
      <span class="ev-chip ${TONE_CHIP_ATOM[visual.tone]}">${visual.emoji} ${esc(cat)}</span>
      ${generated ? `<span class="ev-img-note">${esc(COPY[locale].generatedImageLabel)}</span>` : ''}
      ${renderLicensedEventImageCredit(event, locale)}
    </div>
    <div class="p-4">
      <h3 class="ev-t">
        ${titleLink}
      </h3>
      <p class="ev-meta">
        <span class="ev-mi ev-when"><span aria-hidden="true">🕒</span>${esc(when)}${time}</span>
        ${place ? `<span class="ev-mi"><span aria-hidden="true">📍</span>${esc(COPY[locale].at)} ${esc(place)}</span>` : ''}
      </p>
      ${excerpt ? `<p class="ev-x">${esc(excerpt)}</p>` : ''}
      ${comune ? `<p class="ev-com">${esc(comune)}</p>` : ''}
    </div>
  </article>`;
}

/** `detailHref` maps an event to its internal detail-page URL (or null → external). */
type DetailHref = (event: SiteEvent) => string | null;

type HistoricalDetailEntry = {
  event: SiteEvent;
  canton: string;
  comune: string;
  slug: string;
  imageUrl?: string;
};

/**
 * Aggregate pages link each `ListItem` to the event URL without embedding a
 * second, partial `Event` entity. Google recommends Event markup on pages
 * focused on one event; the detail page owns the full Event JSON-LD.
 */
function eventListItemLd(event: SiteEvent, locale: Locale, position: number, detailHref?: DetailHref): Record<string, unknown> {
  const href = detailHref?.(event) || eventSourceUrl(event.url, event);
  const itemUrl = /^https?:\/\//i.test(href) ? href : `${BASE_URL}${href.startsWith('/') ? href : `/${href}`}`;
  return {
    '@type': 'ListItem',
    position,
    name: localizedTitle(event, locale),
    item: itemUrl,
  };
}

function renderEventList(
  events: SiteEvent[],
  locale: Locale,
  detailHref?: DetailHref,
  opts?: { infeedAd?: boolean },
): string {
  if (events.length === 0) {
    return `<p class="rounded-md border border-edge bg-surface p-4 text-sm text-body">${esc(COPY[locale].noEventsSoon)}</p>`;
  }
  const cards = events.map((e) => renderEventCard(e, locale, detailHref ? detailHref(e) : null));
  if (opts?.infeedAd && cards.length > EVENT_LIST_INFEED_AFTER) {
    cards.splice(EVENT_LIST_INFEED_AFTER, 0, EVENT_LIST_INFEED_MARKER);
  }
  return `<div class="ev-grid">${cards.join('')}</div>`;
}

function injectEventListingAd(body: string, locale: Locale, indexable: boolean): string {
  return body.replace(
    EVENT_LIST_INFEED_MARKER,
    indexable ? eventsInfeedAdGridBlockHtml(EVENT_AD_LABEL[locale]) : '',
  );
}

/**
 * Copy for `renderOverflowIndex()`. Standalone `Record<Locale, …>` rather than a
 * field on `Copy`/`OtherEventsCopy`: there is no canton name to substitute, so
 * it would only ever ride `copyFor()`'s `...base` spread untouched — same
 * reasoning as `OTHER_EVENTS_TITLE_FALLBACK` above.
 */
const OVERFLOW_INDEX_COPY: Record<
  Locale,
  {
    title: string;
    text: (n: number) => string;
    /** "Pagina 2 di 4" — appended to `text` only when the ladder exists. */
    pageOf: (page: number, total: number) => string;
    /** Label of a single ladder pill; the number is appended by the caller. */
    pageLabel: string;
    /** `aria-label` of the ladder `<nav>`. */
    navLabel: string;
    /** `<title>`/H1 of a ladder page, `label` = comune or bucket name. */
    ladderTitle: (label: string, page: number, total: number) => string;
    ladderDesc: (label: string, page: number, total: number) => string;
    ladderLede: (label: string, n: number) => string;
    backTo: (label: string) => string;
  }
> = {
  it: {
    title: 'Tutti gli altri eventi',
    text: (n) => `Altri ${n} eventi in programma, in ordine di data.`,
    pageOf: (page, total) => `Pagina ${page} di ${total}.`,
    pageLabel: 'Pagina',
    navLabel: 'Pagine dell\u2019indice eventi',
    ladderTitle: (label, page, total) => `${label}: tutti gli eventi (pagina ${page} di ${total})`,
    ladderDesc: (label, page, total) => `Indice completo degli eventi in programma a ${label}, pagina ${page} di ${total}, in ordine di data.`,
    ladderLede: (label, n) => `Continuazione dell\u2019indice degli eventi a ${label}: ${n} eventi in programma, in ordine di data.`,
    backTo: (label) => `Torna a ${label}`,
  },
  en: {
    title: 'All the other events',
    text: (n) => `${n} more scheduled events, in date order.`,
    pageOf: (page, total) => `Page ${page} of ${total}.`,
    pageLabel: 'Page',
    navLabel: 'Event index pages',
    ladderTitle: (label, page, total) => `${label}: all events (page ${page} of ${total})`,
    ladderDesc: (label, page, total) => `Full index of scheduled events in ${label}, page ${page} of ${total}, in date order.`,
    ladderLede: (label, n) => `Continuation of the event index for ${label}: ${n} scheduled events, in date order.`,
    backTo: (label) => `Back to ${label}`,
  },
  de: {
    title: 'Alle weiteren Veranstaltungen',
    text: (n) => `${n} weitere geplante Veranstaltungen, nach Datum.`,
    pageOf: (page, total) => `Seite ${page} von ${total}.`,
    pageLabel: 'Seite',
    navLabel: 'Seiten des Veranstaltungsindex',
    ladderTitle: (label, page, total) => `${label}: alle Veranstaltungen (Seite ${page} von ${total})`,
    ladderDesc: (label, page, total) => `Vollst\u00e4ndiger Index der geplanten Veranstaltungen in ${label}, Seite ${page} von ${total}, nach Datum.`,
    ladderLede: (label, n) => `Fortsetzung des Veranstaltungsindex f\u00fcr ${label}: ${n} geplante Veranstaltungen, nach Datum.`,
    backTo: (label) => `Zur\u00fcck zu ${label}`,
  },
  fr: {
    title: 'Tous les autres événements',
    text: (n) => `${n} autres événements programmés, par date.`,
    pageOf: (page, total) => `Page ${page} sur ${total}.`,
    pageLabel: 'Page',
    navLabel: 'Pages de l\u2019index des \u00e9v\u00e9nements',
    ladderTitle: (label, page, total) => `${label}\u00a0: tous les \u00e9v\u00e9nements (page ${page} sur ${total})`,
    ladderDesc: (label, page, total) => `Index complet des \u00e9v\u00e9nements programm\u00e9s \u00e0 ${label}, page ${page} sur ${total}, par date.`,
    ladderLede: (label, n) => `Suite de l\u2019index des \u00e9v\u00e9nements de ${label}\u00a0: ${n} \u00e9v\u00e9nements programm\u00e9s, par date.`,
    backTo: (label) => `Retour \u00e0 ${label}`,
  },
};

/**
 * Text index of the events the card grid's `slice(0, cap)` left out — the hub's
 * crawl surface for its own overflow (issue #5434, Causa B).
 *
 * WHY IT EXISTS. An event whose only inbound link is its comune hub's card
 * grid has no inbound link at all once it falls past the cap, so
 * `audit:max-bfs-depth` counted it as unreachable. Measured on the live graph:
 * 689 of the 819 `sitemap-eventi.xml` offenders were exactly this, and only in
 * the two buckets that exceed the cap.
 *
 * The index keeps visible cards distinct from the linked overflow rows. A page
 * carries at most `OVERFLOW_ROWS_PER_PAGE` rows and the rest continue on
 * `<bucket>/page-N/` (`renderOverflowLadderPage`). Rows are never DROPPED —
 * that would silently re-orphan them, which is the #5434 bug this block exists
 * to prevent.
 *
 * Only events WITH a detail page are listed: `detailHref` returns null for an
 * event that has none, and linking its external source URL instead would add
 * an external destination without making our own event detail discoverable.
 */
type OverflowRow = { event: SiteEvent; href: string };

/** The linkable overflow rows of a bucket after the same full markup-priority
 * order used by its cards. Single source of truth for the ladder — page count,
 * emission loop and hub nav all count rows through here, so they cannot drift. */
function overflowRows(events: SiteEvent[], cap: number, dateStamp: string, detailHref?: DetailHref): OverflowRow[] {
  if (!detailHref || events.length <= cap) return [];
  return eventsWithMarkupPriority(events, dateStamp)
    .slice(cap)
    .map((event) => ({ event, href: detailHref(event) }))
    .filter((row): row is OverflowRow => Boolean(row.href));
}

/**
 * How many pages the overflow index of a bucket spans, base page included
 * (so `1` = no ladder at all). Exported because the emit loop and the tests
 * both need the exact same number the renderers slice against.
 */
export function overflowLadderPageCount(events: SiteEvent[], cap: number, dateStamp: string, detailHref?: DetailHref): number {
  const n = overflowRows(events, cap, dateStamp, detailHref).length;
  return n === 0 ? 1 : Math.ceil(n / OVERFLOW_ROWS_PER_PAGE);
}

/** A bucket of a canton whose overflow index spans more than one page.
 * `comune` is the bucket key (`OTHER_EVENTS_COMUNE_KEY` for the comune-less
 * sentinel), `pageCount` includes page 1 (the bucket page itself). */
export type LadderBucket = { comune: string | undefined; pageCount: number };

/**
 * THE ladder of a canton: every bucket with more than one overflow page, in a
 * stable (comune-sorted) order.
 *
 * Single source of truth, and that is the whole point (issue #7742). The hub
 * pills (`renderHubLadderIndex`), the emit loop that actually writes the pages
 * and the sitemap used to call `overflowLadderPageCount()` themselves, from
 * three different `detailHref`s — two per-locale and one pinned to `it`. The
 * three populations coincided only because `detailHref` happens to return
 * `null` on a locale-independent property (the event has no detail page at
 * all). The day it stops being locale-independent, the hub draws N pills while
 * the loop emits M ≠ N pages and the extra pills are internal 404s. Counting
 * once per (canton, locale) and passing the list around makes that divergence
 * unrepresentable instead of merely unlikely.
 */
export function cantonLadders(byComune: Map<string, SiteEvent[]>, otherEvents: SiteEvent[], dateStamp: string, detailHref?: DetailHref): LadderBucket[] {
  // One list of buckets, one count each: the comune-less sentinel is a bucket
  // like any other here (`overflowLadderPageCount` returns 1 on an empty one,
  // so it needs no separate "does it exist" guard).
  const buckets = [
    ...[...byComune.keys()]
      .sort((a, b) => a.localeCompare(b))
      .map((comune) => ({ comune: comune as string | undefined, events: byComune.get(comune)!, cap: EVENT_CARD_CAP })),
    { comune: OTHER_EVENTS_COMUNE_KEY as string | undefined, events: otherEvents, cap: OTHER_EVENTS_CARD_CAP },
  ];
  return buckets
    .map(({ comune, events, cap }) => ({ comune, pageCount: overflowLadderPageCount(events, cap, dateStamp, detailHref) }))
    .filter(({ pageCount }) => pageCount > 1);
}

/**
 * The ladder pages safe to list in `sitemap-eventi.xml`.
 *
 * Every `<loc>` there carries an `xhtml:link` alternate for EVERY locale
 * (`ladderSitemapUrl`), so a page that only some locales emit would advertise
 * a 404 to the others. The intersection — the page exists in the sitemap only
 * if every locale emits it — is the only set that keeps that promise. While
 * `detailHref` stays locale-independent this is identical to any single
 * locale's list, which is exactly today's output.
 */
export function sitemapLadders(laddersByLocale: Map<Locale, LadderBucket[]>): LadderBucket[] {
  const perLocale = [...laddersByLocale.values()];
  const [first, ...rest] = perLocale;
  if (!first) return [];
  const out: LadderBucket[] = [];
  for (const { comune, pageCount } of first) {
    const shared = rest.reduce((min, ladders) => Math.min(min, ladders.find((l) => l.comune === comune)?.pageCount ?? 1), pageCount);
    if (shared > 1) out.push({ comune, pageCount: shared });
  }
  return out;
}

/**
 * URL of ladder page `page` (≥2) of a bucket: `<bucket-path>page-N/`.
 *
 * No collision with any sibling segment, and the reason is not the ISO date the
 * previous version of this note claimed. `comune` is optional here, so with a
 * comune-less bucket the ladder is `<canton-base>/page-N/` — the same shape
 * `pathFor()` mints for a comune bucket, where the date plays no part at all.
 * Both segments (and the event detail slug, whose date part is empty when the
 * event has no `startDate`) are minted through `slugifyComune()` /
 * `slugifyEvent()`, which reserve `RESERVED_EVENTS_SEGMENT_RE` (`^page-\d+$`)
 * and disambiguate any input that normalizes to it; `assignEventSlugs()`
 * applies the same reservation to its post-dedup `-N` tie-breaker, which is a
 * finished segment as well. That is what makes the collision unrepresentable
 * (issue #7743).
 */
export function overflowLadderPath(locale: Locale, canton: string, comune: string | undefined, page: number): string {
  return `${pathFor(locale, canton, comune)}page-${page}/`;
}

/** Ladder pills, rendered on the base page AND on every ladder page so the
 * whole ladder is one hop from any of them (BFS: a chain of prev/next links
 * would push the last pages past `maxDepth`). */
function renderOverflowLadderNav(
  locale: Locale,
  canton: string,
  comune: string | undefined,
  pageCount: number,
  current: number,
): string {
  if (pageCount <= 1) return '';
  const copy = OVERFLOW_INDEX_COPY[locale];
  const pills = Array.from({ length: pageCount }, (_, i) => i + 1)
    .map((n) => {
      const label = `${copy.pageLabel} ${n}`;
      if (n === current) {
        return `<span aria-current="page" class="rounded-full border border-accent-border bg-accent-subtle px-3 py-1 text-xs font-semibold text-heading">${esc(label)}</span>`;
      }
      const href = n === 1 ? pathFor(locale, canton, comune) : overflowLadderPath(locale, canton, comune, n);
      return `<a class="rounded-full border border-edge bg-surface-raised px-3 py-1 text-xs font-semibold text-heading hover:border-accent-border" href="${href}">${esc(label)}</a>`;
    })
    .join('');
  return `<nav data-events-overflow-ladder="1" class="mt-4 flex flex-wrap gap-2" aria-label="${esc(copy.navLabel)}">${pills}</nav>`;
}

function renderOverflowIndex(
  events: SiteEvent[],
  cap: number,
  locale: Locale,
  dateStamp: string,
  detailHref?: DetailHref,
  ladder?: { canton: string; comune?: string; page?: number },
  opts?: { infeedAd?: boolean },
): string {
  const rows = overflowRows(events, cap, dateStamp, detailHref);
  if (rows.length === 0) return '';
  const pageCount = Math.ceil(rows.length / OVERFLOW_ROWS_PER_PAGE);
  const page = ladder?.page ?? 1;
  const pageRows = rows.slice((page - 1) * OVERFLOW_ROWS_PER_PAGE, page * OVERFLOW_ROWS_PER_PAGE);
  if (pageRows.length === 0) return '';
  const copy = OVERFLOW_INDEX_COPY[locale];
  const items = pageRows
    .map(({ event, href }) => `<li><a class="ev-lnk" href="${esc(href)}">${esc(localizedTitle(event, locale))}</a></li>`);
  const infeedAt = opts?.infeedAd && items.length > EVENT_LIST_INFEED_AFTER
    ? EVENT_LIST_INFEED_AFTER
    : -1;
  const firstItems = items.slice(0, infeedAt === -1 ? items.length : infeedAt).join('');
  const remainingItems = infeedAt === -1 ? '' : items.slice(infeedAt).join('');
  const itemList = [
    `<ul class="mt-3 columns-1 gap-6 text-sm leading-7 sm:columns-2 lg:columns-3">${firstItems}</ul>`,
    infeedAt === -1 ? '' : EVENT_LIST_INFEED_MARKER,
    remainingItems ? `<ul class="mt-3 columns-1 gap-6 text-sm leading-7 sm:columns-2 lg:columns-3">${remainingItems}</ul>` : '',
  ].join('');
  const nav = ladder ? renderOverflowLadderNav(locale, ladder.canton, ladder.comune, pageCount, page) : '';
  const intro = pageCount > 1 ? `${copy.text(rows.length)} ${copy.pageOf(page, pageCount)}` : copy.text(rows.length);
  return `<section data-events-overflow-index="1" class="ev-panel">
      <h2 class="ev-h2">${esc(copy.title)}</h2>
      <p class="mt-2 text-sm leading-6 text-body">${esc(intro)}</p>
      ${itemList}
      ${nav}
    </section>`;
}

function renderCrosslinks(locale: Locale): string {
  const copy = COPY[locale];
  return `<section class="ev-panel">
    <h2 class="ev-h2">${esc(copy.exploreMore)}</h2>
    <div class="ev-xgrid">
      ${CROSSLINKS.map((l) => `<a class="ev-xlink" href="${l.href[locale]}">${esc(l.label[locale])}</a>`).join('')}
    </div>
  </section>`;
}

const EVENTS_JOURNEY_COPY: Record<
  Locale,
  { title: string; lede: string; national: string; weekend: string; week: string; municipality: (name: string) => string }
> = {
  it: {
    title: 'Esplora l’agenda eventi',
    lede: 'Dall’agenda generale agli eventi del cantone, con selezioni aggiornate per questa settimana e per il weekend.',
    national: 'Tutti gli eventi in Svizzera',
    weekend: 'Eventi questo weekend',
    week: 'Eventi questa settimana',
    municipality: (name) => `Eventi a ${name}`,
  },
  en: {
    title: 'Explore the events agenda',
    lede: 'Move from the national agenda to your canton, then browse the latest weekly and weekend selections.',
    national: 'All events in Switzerland',
    weekend: 'Events this weekend',
    week: 'Events this week',
    municipality: (name) => `Events in ${name}`,
  },
  de: {
    title: 'Veranstaltungsagenda entdecken',
    lede: 'Von der Schweizer Agenda zu deinem Kanton und den aktuellen Übersichten für diese Woche und das Wochenende.',
    national: 'Alle Veranstaltungen in der Schweiz',
    weekend: 'Veranstaltungen dieses Wochenende',
    week: 'Veranstaltungen diese Woche',
    municipality: (name) => `Veranstaltungen in ${name}`,
  },
  fr: {
    title: 'Explorer l’agenda des événements',
    lede: 'De l’agenda suisse à votre canton, puis vers les sélections de la semaine et du week-end.',
    national: 'Tous les événements en Suisse',
    weekend: 'Événements ce week-end',
    week: 'Événements cette semaine',
    municipality: (name) => `Événements à ${name}`,
  },
};

/** Purposeful, localized links between the high-volume detail pages and the
 * lower-volume hubs/digests. `currentPath` prevents self-links while keeping
 * the same compact navigation block reusable on every event template. */
function renderEventsJourney(
  locale: Locale,
  canton: string,
  currentPath: string,
  currentComune?: string,
  siblingComuni?: readonly string[],
): string {
  const copy = EVENTS_JOURNEY_COPY[locale];
  const links: Array<{ href: string; label: string }> = [];
  const add = (href: string, label: string) => {
    if (href !== currentPath) links.push({ href, label });
  };

  add(nationalIndexPath(locale), copy.national);
  add(pathFor(locale, canton), copyFor(canton, locale).hubLabel);
  add(pathForDigest(locale, canton, EVENTS_DIGEST_SLUGS.weekend), copy.weekend);
  add(pathForDigest(locale, canton, EVENTS_DIGEST_SLUGS.week), copy.week);

  // The municipal pages form a sorted set. Link each page to the five nearest
  // neighbours on each side. Using a symmetric radius (rather than a capped
  // slice of the closest offsets) gives even the alphabetic edge pages five
  // distinct incoming paths, while keeping the block bounded at ten
  // municipality links instead of turning it into a full directory.
  if (currentComune && siblingComuni?.length) {
    const currentIndex = siblingComuni.indexOf(currentComune);
    if (currentIndex >= 0) {
      const nearby = Array.from({ length: 11 }, (_, index) => index - 5)
        .filter((offset) => offset !== 0)
        .map((offset) => siblingComuni[currentIndex + offset])
        .filter((comune): comune is string => Boolean(comune));
      for (const comune of nearby) add(pathFor(locale, canton, comune), copy.municipality(comune));
    }
  }

  return `<section class="ev-panel" data-events-navigation="1">
    <h2 class="ev-h2">${esc(copy.title)}</h2>
    <p class="mt-2 max-w-3xl text-sm leading-6 text-body">${esc(copy.lede)}</p>
    <div class="ev-xgrid">${links.map((link) => `<a class="ev-xlink" href="${esc(link.href)}">${esc(link.label)}</a>`).join('')}</div>
  </section>`;
}

function renderFaq(items: Array<{ q: string; a: string }>, title: string): string {
  return `<section class="ev-panel">
    <h2 class="ev-h2">${esc(title)}</h2>
    <div class="ev-faq">
      ${items
        .map(
          (it, i) =>
            `<details class="py-3"${i === 0 ? ' open' : ''}><summary class="ev-faq-q">${esc(it.q)}</summary><p class="ev-faq-a">${esc(it.a)}</p></details>`,
        )
        .join('')}
    </div>
  </section>`;
}

function distinctCategories(events: SiteEvent[]): number {
  return new Set(events.map((e) => e.category).filter(Boolean)).size;
}

/** Count of `events` overlapping the [today, today+7) window — same window
 * as the `week` DIGESTS entry above (weekWindow/overlapsWindow, §6 shared
 * date math), reused here for issue #4414's data-driven FAQ pair. */
function weekEventCount(events: SiteEvent[], dateStamp: string): number {
  const { start, end } = weekWindow(dateStamp);
  return events.filter((e) => overlapsWindow(e, start, end)).length;
}

/**
 * Sentence-ending period to append right after a `humanDate()` string,
 * skipped when the date itself already ends in one — `fr-CH` abbreviated
 * months ("juil.", "déc.") already carry a trailing period, so a template
 * that naively appended "." produced a visible/JSON-LD-visible ".." in the
 * French dynamic-FAQ answer below (issue #4414 review fix).
 */
function sentenceEndAfterDate(date: string): string {
  return date.endsWith('.') ? '' : '.';
}

/**
 * Issue #4414: a 3rd FAQ pair, generated from real per-page data instead of
 * reused boilerplate — real weekly event count + the soonest upcoming event
 * (always `events[0]`, see `upcomingEvents()` sort order). `events` must
 * already be scoped to the page (comune list or canton list) and sorted
 * ascending by startDate, exactly as `renderHubPage`/`renderComunePage`
 * already receive it. Falls back to the `aEmpty` answer when the page has
 * zero upcoming events at all.
 */
function dynamicFaqPair(
  locale: Locale,
  events: SiteEvent[],
  dateStamp: string,
  q: string,
  aHasEvents: (weekCount: number, title: string, date: string) => string,
  aEmpty: string,
): { q: string; a: string } {
  if (events.length === 0) return { q, a: aEmpty };
  const next = events[0];
  const weekCount = weekEventCount(events, dateStamp);
  return { q, a: aHasEvents(weekCount, localizedTitle(next, locale), humanDate(next.startDate, locale)) };
}

// Cap on ItemList entries per aggregate page (canton/national/comune/digest
// hubs) — deliberately SMALLER than the visible card-list caps (80/100 items,
// see the `upcoming`/`list` comments above each render* function). Those caps
// were raised 40/60→80/100 to fix audit:max-bfs-depth (every event needs a real
// <a href> within crawl depth ≤2); this cap is unrelated to that and stays
// independent. ItemList entries are URL-only so aggregate pages do not assert
// incomplete Event entities; the cap keeps the JSON-LD payload bounded while
// every event still keeps its real visible <a href> card.
const EVENT_JSONLD_ITEM_CAP = 50;

/**
 * Events eligible for aggregate ItemList links (#3508): keeping the same
 * eligibility filter as the former nested Event markup avoids surfacing
 * already-started/expired event URLs in the structured-data list, while some crawler
 * sources ship stale startDates (e.g. a recurring series stored as one
 * year-long start→end span). The visible card slice prioritizes events whose
 * startDate is today or later, with a 1-day grace window for timezone skew;
 * stale rows remain available after the eligible rows.
 * ISO yyyy-mm-dd strings compare lexicographically. Also caps the result at
 * {@link EVENT_JSONLD_ITEM_CAP} — see that constant for why.
 */
function markupEligibleEvents(events: SiteEvent[], dateStamp: string): SiteEvent[] {
  const cutoffIso = markupEligibilityCutoff(dateStamp);
  return events.filter((e) => e.startDate >= cutoffIso).slice(0, EVENT_JSONLD_ITEM_CAP);
}

function markupEligibilityCutoff(dateStamp: string): string {
  const cutoff = new Date(`${dateStamp}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - 1);
  return cutoff.toISOString().slice(0, 10);
}

/**
 * Keep current events in the visible slice before stale long-running rows.
 * Structured data must describe content that is actually present on the page;
 * this ordering prevents a stale source row in the first 100 records from
 * hiding every eligible event from both the cards and the ItemList.
 */
/**
 * Full stable order shared by the visible cards and their overflow links.
 * Keeping this as one partition is load-bearing for the event-link graph: if
 * cards move current events ahead of stale rows, the overflow tail must move
 * those same rows too or a stale event can disappear from both surfaces.
 * Events without a usable start date remain in the second partition instead
 * of being dropped when at least one current event exists.
 */
function eventsWithMarkupPriority(events: SiteEvent[], dateStamp: string): SiteEvent[] {
  const cutoffIso = markupEligibilityCutoff(dateStamp);
  const eligible = events.filter((event) => event.startDate >= cutoffIso);
  if (eligible.length === 0) return events;
  return [...eligible, ...events.filter((event) => !(event.startDate >= cutoffIso))];
}

function visibleEventsWithMarkupPriority(events: SiteEvent[], dateStamp: string, cap: number): SiteEvent[] {
  return eventsWithMarkupPriority(events, dateStamp).slice(0, cap);
}

/**
 * The canton hub's index of overflow LADDER pages (issue #7329).
 *
 * Load-bearing for `audit:max-bfs-depth`, not decoration: page 1 of a bucket's
 * overflow index lives on the bucket page itself, which the comune grid above
 * already links, but pages 2..N are new URLs. Hanging them off the bucket page
 * alone would put them one hop deeper and their rows one hop deeper still —
 * exactly the orphan-tail regression (#5434) the overflow index exists to
 * prevent. Linked from here they sit
 * at the same depth as the bucket pages, so the rows keep the depth they had
 * when they were all on one page.
 *
 * Renders nothing in the common case: only buckets past
 * `OVERFLOW_ROWS_PER_PAGE` rows contribute, which today is one bucket in the
 * whole corpus (4 pills).
 *
 * Takes the ladder as DATA (`cantonLadders`, one computation per locale) and
 * never counts pages itself: drawing a pill the emit loop does not back with a
 * page is the #7742 bug this shape makes unrepresentable.
 */
function renderHubLadderIndex(locale: Locale, canton: string, ladders: LadderBucket[]): string {
  const copy = OVERFLOW_INDEX_COPY[locale];
  if (ladders.length === 0) return '';
  const rows = ladders
    .map(({ comune, pageCount }) => {
      const label = comune === OTHER_EVENTS_COMUNE_KEY ? bucketLabel(locale, canton, OTHER_EVENTS_COMUNE_KEY) : (comune ?? '');
      const pills = Array.from({ length: pageCount - 1 }, (_, i) => i + 2)
        .map(
          (n) =>
            `<a class="rounded-full border border-edge bg-surface-raised px-3 py-1 text-xs font-semibold text-heading hover:border-accent-border" href="${overflowLadderPath(locale, canton, comune, n)}">${esc(`${copy.pageLabel} ${n}`)}</a>`,
        )
        .join('');
      return `<div class="flex flex-wrap items-center gap-2"><span class="text-sm font-semibold text-heading">${esc(label)}</span>${pills}</div>`;
    })
    .join('');
  return `<section data-events-overflow-ladder-index="1" class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <h2 class="font-display text-xl font-bold text-heading">${esc(copy.title)}</h2>
      <div class="mt-3 grid gap-2">${rows}</div>
    </section>`;
}

const FESTIVAL_COPY = {
  it: {
    heading: 'Feste e tradizioni del Ticino',
    datePending: 'Le date per il 2027 non sono ancora note.',
    officialSource: 'Informazioni ufficiali',
    breadcrumb: 'Percorso di navigazione',
  },
  de: {
    heading: 'Feste und Traditionen im Tessin',
    datePending: 'Die Termine für 2027 stehen noch aus.',
    officialSource: 'Offizielle Informationen',
    breadcrumb: 'Brotkrümelnavigation',
  },
  fr: {
    heading: 'Fêtes et traditions du Tessin',
    datePending: 'Les dates de 2027 restent à annoncer.',
    officialSource: 'Informations officielles',
    breadcrumb: 'Fil d’Ariane',
  },
  en: {
    heading: 'Festivals and traditions in Ticino',
    datePending: 'The 2027 dates are still to be announced.',
    officialSource: 'Official information',
    breadcrumb: 'Breadcrumb',
  },
} satisfies Record<Locale, { heading: string; datePending: string; officialSource: string; breadcrumb: string }>;

export function ticinoFestivalPath(locale: Locale, festival: TicinoFestivalLanding): string {
  return `${pathFor(locale, 'TI')}${festival.copy[locale].slug}/`;
}

/** Pages listed under «Feste e tradizioni» on the Ticino events hub: the dated carnivals first. */
export function ticinoFestivalLinkItems(locale: Locale): { href: string; label: string }[] {
  return [
    ...CARNIVAL_PAGE_IDS.map((page) => ({ href: buildCarnivalLandingPath(locale, page), label: CARNIVAL_LINK_LABEL[page][locale] })),
    ...TICINO_FESTIVAL_LANDINGS.map((festival) => ({ href: ticinoFestivalPath(locale, festival), label: festival.copy[locale].title })),
  ];
}

function renderTicinoFestivalLinks(locale: Locale): string {
  const items = ticinoFestivalLinkItems(locale).map(({ href, label }) =>
    `<li><a class="block rounded-md border border-edge bg-surface px-4 py-3 text-link hover:text-link-hover" href="${href}">${esc(label)}</a></li>`,
  );
  return `<section class="mt-8">
    <h2 class="font-display text-2xl font-bold text-heading">${FESTIVAL_COPY[locale].heading}</h2>
    <ul class="mt-4 grid gap-3 sm:grid-cols-2">${items.join('')}</ul>
  </section>`;
}

export function renderTicinoFestivalPage(locale: Locale, festival: TicinoFestivalLanding, distDir: string) {
  const { title, description, paragraphs } = festival.copy[locale];
  const { datePending, officialSource, breadcrumb } = FESTIVAL_COPY[locale];
  const urlPath = ticinoFestivalPath(locale, festival);
  const canonicalUrl = BASE_URL + urlPath;
  const cantonPath = pathFor(locale, 'TI');
  const cantonLabel = copyFor('TI', locale).hubLabel;
  const date = festival.confirmedDates?.[locale] ?? datePending;
  const editorialHtml = paragraphs.map((paragraph) => `<p class="mt-4">${esc(paragraph)}</p>`).join('');
  const wordCount = countHtmlBodyWords(editorialHtml);
  if (wordCount < MIN_INDEXABLE_WORDS) throw new Error(`Festival landing lacks editorial content: ${urlPath}`);

  const bodyHtml = `<div class="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:px-8">
    <nav class="mb-4 text-sm text-muted" aria-label="${breadcrumb}">
      <a class="text-link hover:text-link-hover" href="${cantonPath}">${esc(cantonLabel)}</a>
      <span class="mx-2" aria-hidden="true">/</span>
      <span aria-current="page">${esc(title)}</span>
    </nav>
    <header class="rounded-lg border border-edge bg-surface p-5 sm:p-8">
      <h1 class="font-display text-3xl font-bold text-heading sm:text-4xl">${esc(title)}</h1>
      <p class="mt-3 text-body">${esc(description)}</p>
      <p class="mt-4 font-semibold text-heading">${esc(date)}</p>
      <a class="mt-2 inline-flex items-center py-2 text-link underline hover:text-link-hover" href="${esc(festival.source)}">${officialSource}</a>
    </header>
    <div class="mt-6 max-w-3xl leading-7 text-body">${editorialHtml}</div>
  </div>`;

  const html = buildSeoPageHtml({
    locale, title, description, canonicalUrl, bodyHtml, distDir,
    robots: 'index,follow',
    ogLocale: LOCALE_OG[locale],
    includeTwitterCard: true,
    hreflangHtml: buildLocaleAlternateBlock({
      eligibleLocales: LOCALES,
      hrefFor: (alternate) => BASE_URL + ticinoFestivalPath(alternate, festival),
    }),
    jsonLdScripts: [inlineScriptJson({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
        { '@type': 'ListItem', position: 2, name: NATIONAL_COPY[locale].breadcrumbLabel, item: BASE_URL + nationalIndexPath(locale) },
        { '@type': 'ListItem', position: 3, name: cantonLabel, item: BASE_URL + cantonPath },
        { '@type': 'ListItem', position: 4, name: title, item: canonicalUrl },
      ],
    })],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
  });
  return { urlPath, html, wordCount };
}

export function renderHubPage(params: {
  locale: Locale;
  canton: string;
  events: SiteEvent[];
  byComune: Map<string, SiteEvent[]>;
  dateStamp: string;
  weekendDays: Set<string>;
  distDir: string;
  detailHref?: DetailHref;
  /** Other cantons that also have a hub this build (BFS cross-link, so a
   * non-TI hub stays reachable beyond the sitemap/hreflang alternates). */
  otherCantons?: string[];
  /** Events for this canton with no `comune` (see the "other events" bucket
   * page above) — adds one extra tile to the comune grid so that page stays
   * BFS-reachable from the hub, same as every real comune tile. */
  otherEvents?: SiteEvent[];
  /** This canton's ladder FOR THIS LOCALE (`cantonLadders`). Passed in by the
   * build so the pills and the pages the emit loop writes come from the very
   * same list (#7742); defaults to computing it here for the callers that
   * render a hub standalone. */
  ladders?: LadderBucket[];
}): { urlPath: string; html: string; wordCount: number } {
  const { locale, canton, events, byComune, dateStamp, weekendDays, distDir, detailHref, otherCantons = [], otherEvents = [] } = params;
  const ladders = params.ladders ?? cantonLadders(byComune, otherEvents, params.dateStamp, detailHref);
  const copy = copyFor(canton, locale);
  const canonicalPath = pathFor(locale, canton);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  const weekendCount = events.filter((e) => isWeekend(e.startDate, weekendDays)).length;
  // Was 60 — the date-sorted tail beyond the cap never got a link anywhere,
  // contributing to sitemap-eventi.xml's 14.99% BFS-depth orphan rate
  // (audit:max-bfs-depth). Raised so canton/digest hubs surface more of the
  // family within depth budget; see build-plugins/eventsSeoPagesPlugin.ts
  // header for the depth ≤2 hub design this caps still nest under.
  const upcoming = visibleEventsWithMarkupPriority(events, dateStamp, 100);

  const comuneEntries = [...byComune.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const comuneGrid =
    comuneEntries
      .map(
        ([comune, list]) =>
          `<a class="group flex items-center justify-between gap-2 rounded-lg border border-edge bg-surface p-4 shadow-stripe-sm transition-all hover:-translate-y-0.5 hover:border-accent-border hover:shadow-stripe-md" href="${pathFor(locale, canton, comune)}">
          <span class="min-w-0">
            <span class="block truncate text-sm font-semibold text-heading">${esc(comune)}</span>
            <span class="mt-1 block text-xs text-muted">${esc(copy.eventsCount(list.length))}</span>
          </span>
          <span class="shrink-0 text-lg text-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden="true">→</span>
        </a>`,
      )
      .join('') +
    (otherEvents.length > 0
      ? `<a class="group flex items-center justify-between gap-2 rounded-lg border border-edge bg-surface p-4 shadow-stripe-sm transition-all hover:-translate-y-0.5 hover:border-accent-border hover:shadow-stripe-md" href="${pathFor(locale, canton, OTHER_EVENTS_COMUNE_KEY)}">
          <span class="min-w-0">
            <span class="block truncate text-sm font-semibold text-heading">${esc(otherEventsCopyFor(canton, locale).tileLabel)}</span>
            <span class="mt-1 block text-xs text-muted">${esc(copy.eventsCount(otherEvents.length))}</span>
          </span>
          <span class="shrink-0 text-lg text-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden="true">→</span>
        </a>`
      : '');

  // Issue #3645 (F3): always render, with a first pill back up to the
  // Swiss-wide index hub — previously this section was skipped entirely
  // when no other canton had hubbed yet, leaving the canton hub with no
  // upward link. Now it's never empty, since the national index always
  // exists once this plugin runs at all.
  const cantonSwitcher = `<section class="mt-6 flex flex-wrap gap-2">
      <a class="rounded-full border border-accent-border bg-accent-subtle px-3 py-1 text-xs font-semibold text-heading hover:border-accent-border" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].allCantonsLabel)}</a>
      ${otherCantons
        .map(
          (c) =>
            `<a class="rounded-full border border-edge bg-surface-raised px-3 py-1 text-xs font-semibold text-heading hover:border-accent-border" href="${pathFor(locale, c)}">${esc(cantonDisplayLabel(c, locale))}</a>`,
        )
        .join('')}
    </section>`;

  // #4414: real weekly count + soonest upcoming event, computed once and
  // reused for both the visible <details> markup and the FAQPage JSON-LD
  // below so the two never drift.
  const dynamicFaq = dynamicFaqPair(locale, events, dateStamp, copy.faqHubDynamicQ, copy.faqHubDynamicAHasEvents, copy.faqHubDynamicAEmpty);

  const body = `${EVENTS_STYLE_BLOCK}<div class="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8" data-events-page="events_hub" data-events-path="${esc(canonicalPath)}" data-events-lifecycle="active">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(HOME_LABEL[locale])}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].breadcrumbLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(copy.hubLabel)}</span>
    </nav>

    <header class="ev-in relative overflow-hidden rounded-lg border border-edge bg-gradient-to-br from-accent-subtle via-surface to-info-subtle p-5 shadow-stripe-sm sm:p-8" data-speakable>
      <div class="pointer-events-none absolute -right-4 -top-4 select-none text-8xl opacity-20 sm:text-9xl" aria-hidden="true">🎉</div>
      <h1 class="relative max-w-4xl font-display text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(copy.hubH1)}</h1>
      <p class="relative mt-3 max-w-3xl text-base leading-7 text-body">${esc(copy.hubLede)}</p>
      <p class="relative mt-3 text-sm text-muted">${renderSourceAttribution(events, copy, dateStamp)}</p>
    </header>

    ${cantonSwitcher}

    <dl class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      ${renderMetric(copy.statEvents, String(events.length))}
      ${renderMetric(copy.statComuni, String(byComune.size))}
      ${renderMetric(copy.statWeekend, String(weekendCount))}
      ${renderMetric(copy.statCategories, String(distinctCategories(events)))}
    </dl>

    ${renderDigestNav(locale, canton)}

    ${canton === 'TI' ? renderTicinoFestivalLinks(locale) : ''}

    <section class="mt-8 ev-featured">
      <h2 class="font-display text-2xl font-bold text-heading">${esc(copy.upcoming)}</h2>
      <div class="mt-4">${renderEventList(upcoming, locale, detailHref, { infeedAd: true })}</div>
    </section>

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <h2 class="font-display text-2xl font-bold text-heading">${esc(copy.byComune)}</h2>
      <p class="mt-2 max-w-3xl text-sm leading-6 text-body">${esc(copy.byComuneText)}</p>
      <div class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">${comuneGrid}</div>
    </section>

    ${renderHubLadderIndex(locale, canton, ladders)}

    ${renderCrosslinks(locale)}

    ${renderFaq(
      [
        { q: copy.faqHubQ1, a: copy.faqHubA1 },
        { q: copy.faqHubQ2, a: copy.faqHubA2 },
        dynamicFaq,
      ],
      copy.faqTitle,
    )}

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <h2 class="font-display text-xl font-bold text-heading">${esc(copy.methodologyTitle)}</h2>
      <p class="mt-3 max-w-3xl text-sm leading-6 text-body">${esc(copy.methodology)}</p>
    </section>
  </div>`;

  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: copy.hubTitle,
    numberOfItems: events.length,
    itemListElement: markupEligibleEvents(upcoming, dateStamp).map((event, i) => eventListItemLd(event, locale, i + 1, detailHref)),
  });
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: NATIONAL_COPY[locale].breadcrumbLabel, item: `${BASE_URL}${nationalIndexPath(locale)}` },
      { '@type': 'ListItem', position: 3, name: copy.hubLabel, item: canonicalUrl },
    ],
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      { '@type': 'Question', name: copy.faqHubQ1, acceptedAnswer: { '@type': 'Answer', text: copy.faqHubA1 } },
      { '@type': 'Question', name: copy.faqHubQ2, acceptedAnswer: { '@type': 'Answer', text: copy.faqHubA2 } },
      { '@type': 'Question', name: dynamicFaq.q, acceptedAnswer: { '@type': 'Answer', text: dynamicFaq.a } },
    ],
  });

  const wordCount = countHtmlBodyWords(body);
  const indexable = wordCount >= MIN_INDEXABLE_WORDS;
  const contentHtml = injectEventListingAd(body, locale, indexable);
  const bodyHtml = `${contentHtml}${endOfContentMultiplexHtml({ indexable, contentHtml })}`;
  const html = buildSeoPageHtml({
    includeTwitterCard: true,
    locale,
    title: copy.hubTitle,
    description: copy.hubDesc,
    canonicalUrl,
    hreflangHtml: buildAlternates(canton),
    robots: indexable ? 'index,follow' : 'noindex,follow',
    ogLocale: LOCALE_OG[locale],
    ...(eventFacebookPreviewMeta(upcoming, locale) ?? {}),
    bodyHtml,
    jsonLdScripts: [itemListLd, breadcrumbLd, faqLd],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
    distDir,
  });
  return { urlPath: canonicalPath, html, wordCount };
}

// ── Swiss-wide events index hub (issue #3645, F3) ───────────────────────────
// Canton-less landing page, one level above every `renderHubPage()` above —
// same structural template (breadcrumb / header / stat tiles / grid /
// upcoming list / crosslinks / FAQ / methodology) but the grid links out to
// cantons instead of comuni, and stats are aggregated across the whole
// dataset. Kept as its own function (not a `canton: 'CH'` special-case of
// `renderHubPage`) since the grid tile shape differs (canton label + count,
// no comune drill-down) and NATIONAL_COPY has no per-canton substitution.
export function renderEventsIndexPage(params: {
  locale: Locale;
  cantonStats: Array<{ canton: string; eventCount: number; comuneCount: number }>;
  events: SiteEvent[];
  dateStamp: string;
  weekendDays: Set<string>;
  distDir: string;
  detailHref?: DetailHref;
}): { urlPath: string; html: string; wordCount: number } {
  const { locale, cantonStats, events, dateStamp, weekendDays, distDir, detailHref } = params;
  const copy = NATIONAL_COPY[locale];
  const canonicalPath = nationalIndexPath(locale);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  const weekendCount = events.filter((e) => isWeekend(e.startDate, weekendDays)).length;
  const totalComuni = cantonStats.reduce((sum, c) => sum + c.comuneCount, 0);
  // Was 60 — the date-sorted tail beyond the cap never got a link anywhere,
  // contributing to sitemap-eventi.xml's 14.99% BFS-depth orphan rate
  // (audit:max-bfs-depth). Raised so canton/digest hubs surface more of the
  // family within depth budget; see build-plugins/eventsSeoPagesPlugin.ts
  // header for the depth ≤2 hub design this caps still nest under.
  const upcoming = visibleEventsWithMarkupPriority(events, dateStamp, 100);

  const cantonGrid = cantonStats
    .map(
      ({ canton, eventCount }) =>
        `<a class="group flex items-center justify-between gap-2 rounded-lg border border-edge bg-surface p-4 shadow-stripe-sm transition-all hover:-translate-y-0.5 hover:border-accent-border hover:shadow-stripe-md" href="${pathFor(locale, canton)}">
          <span class="min-w-0">
            <span class="block truncate text-sm font-semibold text-heading">${esc(cantonDisplayLabel(canton, locale))}</span>
            <span class="mt-1 block text-xs text-muted">${esc(COPY[locale].eventsCount(eventCount))}</span>
          </span>
          <span class="shrink-0 text-lg text-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden="true">→</span>
        </a>`,
    )
    .join('');

  const body = `${EVENTS_STYLE_BLOCK}<div class="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8" data-events-page="events_index" data-events-path="${esc(canonicalPath)}" data-events-lifecycle="active">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(HOME_LABEL[locale])}</a>
      <span class="mx-2">/</span>
      <span>${esc(copy.breadcrumbLabel)}</span>
    </nav>

    ${renderEventsIndexLocaleLinks(locale, copy)}

    <header class="ev-in relative overflow-hidden rounded-lg border border-edge bg-gradient-to-br from-accent-subtle via-surface to-info-subtle p-5 shadow-stripe-sm sm:p-8" data-speakable>
      <div class="pointer-events-none absolute -right-4 -top-4 select-none text-8xl opacity-20 sm:text-9xl" aria-hidden="true">🇨🇭</div>
      <h1 class="relative max-w-4xl font-display text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(copy.h1)}</h1>
      <p class="relative mt-3 max-w-3xl text-base leading-7 text-body">${esc(copy.lede)}</p>
      <p class="relative mt-3 text-sm text-muted">${renderSourceAttribution(events, COPY[locale], dateStamp)}</p>
    </header>

    <dl class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      ${renderMetric(copy.statEvents, String(events.length))}
      ${renderMetric(copy.statCantons, String(cantonStats.length))}
      ${renderMetric(copy.statComuni, String(totalComuni))}
      ${renderMetric(copy.statWeekend, String(weekendCount))}
    </dl>

    <section class="mt-8 ev-featured">
      <h2 class="font-display text-2xl font-bold text-heading">${esc(copy.upcoming)}</h2>
      <div class="mt-4">${renderEventList(upcoming, locale, detailHref, { infeedAd: true })}</div>
    </section>

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <h2 class="font-display text-2xl font-bold text-heading">${esc(copy.byCanton)}</h2>
      <p class="mt-2 max-w-3xl text-sm leading-6 text-body">${esc(copy.byCantonText)}</p>
      <div class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">${cantonGrid}</div>
    </section>

    ${renderCrosslinks(locale)}

    ${renderFaq(
      [
        { q: copy.faqQ1, a: copy.faqA1 },
        { q: copy.faqQ2, a: copy.faqA2 },
      ],
      copy.faqTitle,
    )}

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <h2 class="font-display text-xl font-bold text-heading">${esc(copy.methodologyTitle)}</h2>
      <p class="mt-3 max-w-3xl text-sm leading-6 text-body">${esc(copy.methodology)}</p>
    </section>
  </div>`;

  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: copy.metaTitle,
    numberOfItems: events.length,
    itemListElement: markupEligibleEvents(upcoming, dateStamp).map((event, i) => eventListItemLd(event, locale, i + 1, detailHref)),
  });
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) }, { '@type': 'ListItem', position: 2, name: copy.breadcrumbLabel, item: canonicalUrl }],
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      { '@type': 'Question', name: copy.faqQ1, acceptedAnswer: { '@type': 'Answer', text: copy.faqA1 } },
      { '@type': 'Question', name: copy.faqQ2, acceptedAnswer: { '@type': 'Answer', text: copy.faqA2 } },
    ],
  });

  const wordCount = countHtmlBodyWords(body);
  const indexable = wordCount >= MIN_INDEXABLE_WORDS;
  const contentHtml = injectEventListingAd(body, locale, indexable);
  const bodyHtml = `${contentHtml}${endOfContentMultiplexHtml({ indexable, contentHtml })}`;
  const html = buildSeoPageHtml({
    includeTwitterCard: true,
    locale,
    title: copy.metaTitle,
    description: copy.metaDesc,
    canonicalUrl,
    hreflangHtml: buildNationalAlternates(),
    robots: indexable ? 'index,follow' : 'noindex,follow',
    ogLocale: LOCALE_OG[locale],
    ...(eventFacebookPreviewMeta(upcoming, locale) ?? {}),
    bodyHtml,
    jsonLdScripts: [itemListLd, breadcrumbLd, faqLd],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
    distDir,
  });
  return { urlPath: canonicalPath, html, wordCount };
}

export function renderHistoricalEventsArchivePage(params: {
  locale: Locale;
  entries: readonly HistoricalDetailEntry[];
  page: number;
  pageCount: number;
  distDir: string;
  municipality?: { canton: string; comune: string };
  municipalHub?: boolean;
}): { urlPath: string; html: string; wordCount: number } {
  const { locale, entries, page, pageCount, distDir, municipality, municipalHub = false } = params;
  const copy = HISTORICAL_ARCHIVE_COPY[locale];
  const archivePath = (loc: Locale, number = page): string => municipality
    ? historicalComuneArchivePath(loc, municipality.canton, municipality.comune, number)
    : historicalEventsArchivePath(loc, number);
  const canonicalFor = (loc: Locale): string => municipality && municipalHub && page === 1
    ? pathFor(loc, municipality.canton, municipality.comune) : archivePath(loc);
  const canonicalPath = canonicalFor(locale);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  const pageEntries = entries.slice(
    (page - 1) * HISTORICAL_ARCHIVE_PAGE_SIZE,
    page * HISTORICAL_ARCHIVE_PAGE_SIZE,
  );
  const scopedTitle = municipality
    ? `${copy.title} — ${municipality.comune} (${cantonDisplayLabel(municipality.canton, locale)})`
    : copy.title;
  const pageTitle = pageCount > 1 ? `${scopedTitle} — ${copy.pageLabel} ${page}` : scopedTitle;
  const metaTitle = municipality ? composePlaceTitle([
    pageTitle,
    `${MUNICIPAL_ARCHIVE_COPY[locale].shortTitle} — ${municipality.comune} — ${copy.pageLabel} ${page}`,
  ], TITLE_MAX_CHARS, (s) => esc(s).length) : pageTitle;
  const intro = municipality ? MUNICIPAL_ARCHIVE_COPY[locale].intro : copy.intro;
  const parentPath = municipality ? nationalIndexPath(locale) : pathFor(locale, 'TI');
  const parentLabel = municipality ? NATIONAL_COPY[locale].breadcrumbLabel : COPY[locale].hubLabel;
  const historicalEntryHref = ({ canton, comune, slug }: HistoricalDetailEntry): string =>
    pathForEventDetail(locale, comune, slug, canton);
  const pageNumbers = municipality
    ? [...new Set([1, pageCount, page - 2, page - 1, page, page + 1, page + 2])].filter((n) => n >= 1 && n <= pageCount).sort((a, b) => a - b)
    : Array.from({ length: pageCount }, (_, index) => index + 1);
  const pageNav = pageCount > 1
    ? `<nav class="mt-6 flex flex-wrap gap-2" aria-label="${esc(copy.navLabel)}">${pageNumbers
      .map((number) => number === page
        ? `<span aria-current="page" class="rounded-full border border-accent-border bg-accent-subtle px-3 py-1 text-xs font-semibold text-heading">${esc(copy.pageLabel)} ${number}</span>`
        : `<a class="${municipality ? 'inline-flex min-h-11 items-center ' : ''}rounded-full border border-edge bg-surface-raised px-3 py-1 text-xs font-semibold text-heading" href="${archivePath(locale, number)}">${esc(copy.pageLabel)} ${number}</a>`)
      .join('')}</nav>`
    : '';
  const eventLinks = pageEntries
    .map((entry) => `<li class="border-b border-edge py-3"><a class="${municipality ? 'inline-block min-h-11 max-w-full break-words py-2 leading-7 align-middle ' : ''}font-semibold text-link hover:text-link-hover" href="${historicalEntryHref(entry)}">${esc(localizedTitle(entry.event, locale))}</a> <time class="ml-2 text-sm text-muted" datetime="${esc(entry.event.startDate)}">${esc(entry.event.startDate)}</time></li>`)
    .join('');
  const body = `${EVENTS_STYLE_BLOCK}<div class="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8" data-events-page="historical_archive" data-events-path="${esc(canonicalPath)}"${municipality ? ' data-events-lifecycle="past"' : ''}>
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(HOME_LABEL[locale])}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${parentPath}">${esc(parentLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(copy.title)}</span>
    </nav>
    <header class="rounded-lg border border-edge bg-surface p-5 shadow-stripe-sm sm:p-8">
      <h1 class="font-display text-3xl font-bold leading-tight text-heading">${esc(pageTitle)}</h1>
      <p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(intro)}</p>
    </header>
    ${municipality ? '' : pageNav}
    <ol class="mt-6 divide-y divide-edge">${eventLinks}</ol>
    ${pageNav}
    <p class="mt-6 text-sm"><a class="${municipality ? 'inline-flex min-h-11 items-center ' : ''}font-semibold text-link hover:text-link-hover" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].breadcrumbLabel)}</a></p>
  </div>`;
  const wordCount = countHtmlBodyWords(body);
  // Municipal navigation archives are historical, not current availability;
  // keep them out of search and sitemaps, even when a large listing clears floor.
  const indexable = !municipality && isIndexableWordCount(wordCount);
  const bodyHtml = `${body}${endOfContentMultiplexHtml({ indexable, contentHtml: body })}`;
  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: scopedTitle,
    numberOfItems: pageEntries.length,
    itemListElement: pageEntries.map((entry, index) => eventListItemLd(
      entry.event,
      locale,
      index + 1,
      () => historicalEntryHref(entry),
    )),
  });
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: HOME_LABEL[locale], item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: parentLabel, item: `${BASE_URL}${parentPath}` },
      { '@type': 'ListItem', position: 3, name: scopedTitle, item: canonicalUrl },
    ],
  });
  const html = buildSeoPageHtml({
    includeTwitterCard: true,
    locale,
    title: metaTitle,
    description: municipality ? `${municipality.comune}: ${intro}` : copy.description,
    canonicalUrl,
    hreflangHtml: municipality ? LOCALES.map((loc) => `  <link rel="alternate" hreflang="${loc}" href="${BASE_URL}${canonicalFor(loc)}">`)
      .concat(`  <link rel="alternate" hreflang="x-default" href="${BASE_URL}${canonicalFor('it')}">`).join('\n') : historicalEventsArchiveAlternates(page),
    // P1 noindex plan (paginationIndexPolicy): page 11+ of the archive stays
    // 200 and linked but leaves the index.
    robots: indexable && !isPaginationNoindex(page) ? 'index,follow' : 'noindex,follow',
    ogLocale: LOCALE_OG[locale],
    ...(eventFacebookPreviewMeta(pageEntries.map((entry) => entry.event), locale) ?? {}),
    bodyHtml,
    jsonLdScripts: [itemListLd, breadcrumbLd],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
    distDir,
  });
  // Declare the deliberate municipal noindex (see the marker module).
  const declaredHtml = municipality && !indexable
    ? html.replace('</head>', ` ${EVENT_ARCHIVE_NOINDEX_TARGET_MARKER}\n </head>`)
    : html;
  return { urlPath: canonicalPath, html: declaredHtml, wordCount };
}

export function renderComunePage(params: {
  locale: Locale;
  canton: string;
  comune: string;
  events: SiteEvent[];
  dateStamp: string;
  weekendDays: Set<string>;
  distDir: string;
  detailHref?: DetailHref;
  archivePath?: string;
  siblingComuni?: readonly string[];
}): { urlPath: string; html: string; wordCount: number } {
  const { locale, canton, comune, events, dateStamp, weekendDays, distDir, detailHref } = params;
  const copy = copyFor(canton, locale);
  const canonicalPath = pathFor(locale, canton, comune);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  // Was 40 — see the `upcoming` cap above for why this was raised (same
  // audit:max-bfs-depth orphan-tail fix). The tail past the cap is NOT dropped
  // any more: `renderOverflowIndex()` below links it as text rows (#5434).
  const list = visibleEventsWithMarkupPriority(events, dateStamp, EVENT_CARD_CAP);
  const weekendCount = events.filter((e) => isWeekend(e.startDate, weekendDays)).length;
  // #4414: real weekly count + soonest upcoming event for this comune —
  // scoped to the FULL comune `events` list (not the 40-item display slice)
  // so weekCount/next stay accurate even on comuni with >40 upcoming events.
  const dynamicFaq = dynamicFaqPair(locale, events, dateStamp, copy.faqComuneDynamicQ(comune), (weekCount, title, date) => copy.faqComuneDynamicAHasEvents(comune, weekCount, title, date), copy.faqComuneDynamicAEmpty(comune));

  const body = `${EVENTS_STYLE_BLOCK}<div class="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8" data-events-page="events_comune" data-events-path="${esc(canonicalPath)}" data-events-lifecycle="active">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(HOME_LABEL[locale])}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].breadcrumbLabel)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${pathFor(locale, canton)}">${esc(copy.hubLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(comune)}</span>
    </nav>

    <header class="ev-in relative overflow-hidden rounded-lg border border-edge bg-gradient-to-br from-accent-subtle via-surface to-success-subtle p-5 shadow-stripe-sm sm:p-8" data-speakable>
      <div class="pointer-events-none absolute -right-4 -top-4 select-none text-8xl opacity-20 sm:text-9xl" aria-hidden="true">📍</div>
      <h1 class="relative max-w-4xl font-display text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(copy.comuneH1(comune))}</h1>
      <p class="relative mt-3 max-w-3xl text-base leading-7 text-body">${esc(copy.comuneLede(comune))}</p>
      <p class="relative mt-3 text-sm text-muted">${renderSourceAttribution(events, copy, dateStamp)}</p>
    </header>

    ${renderEventsJourney(locale, canton, canonicalPath, comune, params.siblingComuni)}

    <dl class="mt-5 grid gap-3 sm:grid-cols-3">
      ${renderMetric(copy.statEvents, String(events.length))}
      ${renderMetric(copy.statWeekend, String(weekendCount))}
      ${renderMetric(copy.statCategories, String(distinctCategories(events)))}
    </dl>

    <section class="mt-8 ev-featured">
      <h2 class="font-display text-2xl font-bold text-heading">${esc(copy.eventsIn(comune))}</h2>
      <div class="mt-4">${renderEventList(list, locale, detailHref, { infeedAd: true })}</div>
    </section>

    ${renderOverflowIndex(events, EVENT_CARD_CAP, locale, dateStamp, detailHref, { canton, comune })}
    ${params.archivePath ? `<p class="mt-6"><a class="inline-flex min-h-11 items-center font-semibold text-link hover:text-link-hover" href="${params.archivePath}">${esc(HISTORICAL_ARCHIVE_COPY[locale].title)}</a></p>` : ''}

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <a class="inline-flex items-center gap-2 text-sm font-semibold text-link hover:text-link-hover" href="${pathFor(locale, canton)}">${esc(copy.allEvents)} →</a>
    </section>

    ${renderCrosslinks(locale)}

    ${renderFaq(
      [
        { q: copy.faqComuneQ1(comune), a: copy.faqComuneA1(comune) },
        { q: copy.faqComuneQ2, a: copy.faqComuneA2 },
        dynamicFaq,
      ],
      copy.faqTitle,
    )}

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <h2 class="font-display text-xl font-bold text-heading">${esc(copy.methodologyTitle)}</h2>
      <p class="mt-3 max-w-3xl text-sm leading-6 text-body">${esc(copy.methodology)}</p>
    </section>
  </div>`;

  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: copy.comuneTitle(comune),
    numberOfItems: events.length,
    itemListElement: markupEligibleEvents(list, dateStamp).map((event, i) => eventListItemLd(event, locale, i + 1, detailHref)),
  });
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: NATIONAL_COPY[locale].breadcrumbLabel, item: `${BASE_URL}${nationalIndexPath(locale)}` },
      { '@type': 'ListItem', position: 3, name: copy.hubLabel, item: `${BASE_URL}${pathFor(locale, canton)}` },
      { '@type': 'ListItem', position: 4, name: comune, item: canonicalUrl },
    ],
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      { '@type': 'Question', name: copy.faqComuneQ1(comune), acceptedAnswer: { '@type': 'Answer', text: copy.faqComuneA1(comune) } },
      { '@type': 'Question', name: copy.faqComuneQ2, acceptedAnswer: { '@type': 'Answer', text: copy.faqComuneA2 } },
      { '@type': 'Question', name: dynamicFaq.q, acceptedAnswer: { '@type': 'Answer', text: dynamicFaq.a } },
    ],
  });

  const wordCount = countHtmlBodyWords(body);
  const indexable = wordCount >= MIN_INDEXABLE_WORDS;
  const contentHtml = injectEventListingAd(body, locale, indexable);
  const bodyHtml = `${contentHtml}${endOfContentMultiplexHtml({ indexable, contentHtml })}`;
  const html = buildSeoPageHtml({
    includeTwitterCard: true,
    locale,
    title: copy.comuneTitle(comune),
    description: copy.comuneDesc(comune),
    canonicalUrl,
    hreflangHtml: buildAlternates(canton, comune),
    robots: indexable ? 'index,follow' : 'noindex,follow',
    ogLocale: LOCALE_OG[locale],
    ...(eventFacebookPreviewMeta(list, locale) ?? {}),
    bodyHtml,
    jsonLdScripts: [itemListLd, breadcrumbLd, faqLd],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
    distDir,
  });
  return { urlPath: canonicalPath, html, wordCount };
}

// ── "Other events" bucket page (comune-less events) ─────────────────────────
// `groupByComune()` (scripts/lib/events-utils.mjs) intentionally DROPS events
// with `comune == null` — that contract is protected by
// tests/events-pipeline.test.ts and untouched here. Without this bucket page
// those events had no internal detail page to link to, so their card fell
// back to the raw crawled URL instead of our SEO detail page. This page
// collects them under the `OTHER_EVENTS_COMUNE_KEY` sentinel (routing only,
// see events-utils.mjs) so they get exactly the same detail-page treatment as
// every other event.
//
// Copy is its own literal TI text run through the SAME
// cantonSubstitutionRules/applyCantonSubstitution pass every other copy
// object in this file uses for non-TI cantons (copyFor/digestCopyFor/
// detailCopyFor) — deliberately NOT `copy.comuneH1`/`copy.comuneLede`/etc.,
// which interpolate a *comune* name with hardcoded prepositions that don't
// apply here (this bucket is per-canton, not per-comune, so plugging a
// canton name or the raw sentinel into those templates would read wrong).
interface OtherEventsCopy {
  metaTitle: string;
  metaDesc: string;
  h1: string;
  lede: string;
  tileLabel: string;
  breadcrumbLabel: string;
  faqQ1: string;
  faqA1: string;
  faqQ2: string;
  faqA2: string;
}

const OTHER_EVENTS_COPY: Record<Locale, OtherEventsCopy> = {
  it: {
    metaTitle: 'Altri eventi in Ticino | Eventi',
    metaDesc:
      "Eventi in Ticino per cui non abbiamo ancora identificato con certezza il comune: data, luogo (quando disponibile) e link al sito ufficiale.",
    h1: 'Altri eventi in Ticino',
    lede:
      "Eventi dall'agenda del Ticino per cui non abbiamo ancora identificato con certezza il comune. Li trovi comunque con data, luogo (quando disponibile) e link ufficiale.",
    tileLabel: 'Altri eventi',
    breadcrumbLabel: 'Altri eventi',
    faqQ1: 'Perché questi eventi non hanno un comune?',
    faqA1:
      'La fonte non indica un comune preciso per questi eventi in Ticino. Restano comunque raggiungibili con data, orario (quando noto) e link al sito ufficiale.',
    faqQ2: 'Le informazioni sugli eventi sono ufficiali?',
    faqA2:
      "Riprendiamo i dati dalle agende pubbliche. Per orari definitivi, biglietti e dettagli consulta sempre la pagina dell'organizzatore collegata a ogni evento.",
  },
  en: {
    metaTitle: 'Other events in Ticino | Events',
    metaDesc:
      'Events in Ticino we could not yet confidently attribute to a municipality: date, venue (when available) and a link to the official site.',
    h1: 'Other events in Ticino',
    lede:
      'Events from the Ticino agenda we could not yet confidently attribute to a municipality. You can still find them here with date, venue (when available) and the official link.',
    tileLabel: 'Other events',
    breadcrumbLabel: 'Other events',
    faqQ1: "Why don't these events have a municipality?",
    faqA1:
      'The source does not give a precise municipality for these events in Ticino. They stay reachable here with date, time (when known) and a link to the official site.',
    faqQ2: 'Is the event information official?',
    faqA2:
      "We mirror data from public agendas. For final times, tickets and details always check the organiser's page linked on each event.",
  },
  de: {
    metaTitle: 'Weitere Veranstaltungen im Tessin | Veranstaltungen',
    metaDesc:
      'Veranstaltungen im Tessin, denen wir noch keine Gemeinde sicher zuordnen konnten: Datum, Ort (falls bekannt) und Link zur offiziellen Website.',
    h1: 'Weitere Veranstaltungen im Tessin',
    lede:
      'Veranstaltungen aus der Tessiner Agenda, die wir noch keiner Gemeinde sicher zuordnen konnten. Du findest sie hier trotzdem mit Datum, Ort (falls bekannt) und offiziellem Link.',
    tileLabel: 'Weitere Veranstaltungen',
    breadcrumbLabel: 'Weitere Veranstaltungen',
    faqQ1: 'Warum haben diese Veranstaltungen keine Gemeinde?',
    faqA1:
      'Die Quelle nennt für diese Veranstaltungen im Tessin keine genaue Gemeinde. Sie bleiben trotzdem hier auffindbar, mit Datum, Uhrzeit (falls bekannt) und Link zur offiziellen Website.',
    faqQ2: 'Sind die Veranstaltungsinfos offiziell?',
    faqA2:
      'Wir spiegeln Daten aus öffentlichen Agenden. Für endgültige Zeiten, Tickets und Details prüfe immer die verlinkte Veranstalterseite.',
  },
  fr: {
    metaTitle: 'Autres événements au Tessin | Événements',
    metaDesc:
      "Événements au Tessin que nous n'avons pas encore pu attribuer avec certitude à une commune : date, lieu (si disponible) et lien vers le site officiel.",
    h1: 'Autres événements au Tessin',
    lede:
      "Événements de l'agenda du Tessin que nous n'avons pas encore pu attribuer avec certitude à une commune. Vous les trouvez ici avec date, lieu (si disponible) et lien officiel.",
    tileLabel: 'Autres événements',
    breadcrumbLabel: 'Autres événements',
    faqQ1: "Pourquoi ces événements n'ont-ils pas de commune ?",
    faqA1:
      "La source n'indique pas de commune précise pour ces événements au Tessin. Ils restent accessibles ici avec date, heure (si connue) et lien vers le site officiel.",
    faqQ2: 'Les informations sur les événements sont-elles officielles ?',
    faqA2:
      "Nous reprenons les données des agendas publics. Pour les horaires définitifs, billets et détails, consultez toujours la page de l'organisateur liée à chaque événement.",
  },
};

/** Short, budget-safe fallback `metaTitle` per locale — same overflow risk
 * as `HUB_TITLE_FALLBACK`/`DIGEST_TITLE_FALLBACK`. */
const OTHER_EVENTS_TITLE_FALLBACK: Record<Locale, (inCanton: string) => string> = {
  it: (place) => `Altri eventi ${place}`,
  en: (place) => `Other events ${place}`,
  de: (place) => `Weitere Veranstaltungen ${place}`,
  fr: (place) => `Autres événements ${place}`,
};

const otherEventsCopyCache = new Map<string, OtherEventsCopy>();
/** Same TI-verbatim / non-TI-substituted split as `copyFor`/`detailCopyFor`. */
function otherEventsCopyFor(canton: string, locale: Locale): OtherEventsCopy {
  if (canton.toUpperCase() === 'TI') return OTHER_EVENTS_COPY[locale];
  const cacheKey = `${canton}|${locale}`;
  const cached = otherEventsCopyCache.get(cacheKey);
  if (cached) return cached;
  const rules = cantonSubstitutionRules(canton, locale);
  const base = OTHER_EVENTS_COPY[locale];
  const sub = (s: string) => applyCantonSubstitution(s, rules);
  const { inCanton } = cantonPhrases(canton, locale);
  const out: OtherEventsCopy = {
    ...base,
    metaTitle: composePlaceTitle(
      [sub(base.metaTitle), OTHER_EVENTS_TITLE_FALLBACK[locale](inCanton)],
      TITLE_MAX_CHARS,
      (s) => esc(s).length,
    ),
    metaDesc: sub(base.metaDesc),
    h1: sub(base.h1),
    lede: sub(base.lede),
    faqQ1: sub(base.faqQ1),
    faqA1: sub(base.faqA1),
  };
  otherEventsCopyCache.set(cacheKey, out);
  return out;
}

/** Bucket page for events whose source gave no `comune` — see the block
 * comment above. Same SEO contract as `renderComunePage` (ItemList +
 * BreadcrumbList + FAQPage JSON-LD, hreflang, MIN_INDEXABLE_WORDS gate), own
 * copy (`otherEventsCopyFor`), canonical path via
 * `pathFor(locale, canton, OTHER_EVENTS_COMUNE_KEY)` (routes through
 * `OTHER_EVENTS_SEGMENT`, never the raw sentinel). */
export function renderOtherEventsPage(params: {
  locale: Locale;
  canton: string;
  events: SiteEvent[];
  dateStamp: string;
  weekendDays: Set<string>;
  distDir: string;
  detailHref?: DetailHref;
}): { urlPath: string; html: string; wordCount: number } {
  const { locale, canton, events, dateStamp, weekendDays, distDir, detailHref } = params;
  const copy = copyFor(canton, locale);
  const oeCopy = otherEventsCopyFor(canton, locale);
  const canonicalPath = pathFor(locale, canton, OTHER_EVENTS_COMUNE_KEY);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  // Was 40 — see the `upcoming` cap above for why this was raised (same
  // audit:max-bfs-depth orphan-tail fix). The tail past the cap is NOT dropped
  // any more: `renderOverflowIndex()` below links it as text rows (#5434). This
  // sentinel bucket is the LARGEST one in the dataset (683 upcoming events
  // measured 2026-08-09), so it is also the page that block weighs most on —
  // hence its own, lower `OTHER_EVENTS_CARD_CAP` rather than the hub number.
  const list = visibleEventsWithMarkupPriority(events, dateStamp, OTHER_EVENTS_CARD_CAP);
  const weekendCount = events.filter((e) => isWeekend(e.startDate, weekendDays)).length;

  const body = `${EVENTS_STYLE_BLOCK}<div class="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8" data-events-page="events_other" data-events-path="${esc(canonicalPath)}" data-events-lifecycle="active">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(HOME_LABEL[locale])}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].breadcrumbLabel)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${pathFor(locale, canton)}">${esc(copy.hubLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(oeCopy.breadcrumbLabel)}</span>
    </nav>

    <header class="ev-in relative overflow-hidden rounded-lg border border-edge bg-gradient-to-br from-accent-subtle via-surface to-success-subtle p-5 shadow-stripe-sm sm:p-8" data-speakable>
      <div class="pointer-events-none absolute -right-4 -top-4 select-none text-8xl opacity-20 sm:text-9xl" aria-hidden="true">📍</div>
      <h1 class="relative max-w-4xl font-display text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(oeCopy.h1)}</h1>
      <p class="relative mt-3 max-w-3xl text-base leading-7 text-body">${esc(oeCopy.lede)}</p>
      <p class="relative mt-3 text-sm text-muted">${renderSourceAttribution(events, copy, dateStamp)}</p>
    </header>

    ${renderEventsJourney(locale, canton, canonicalPath)}

    <dl class="mt-5 grid gap-3 sm:grid-cols-3">
      ${renderMetric(copy.statEvents, String(events.length))}
      ${renderMetric(copy.statWeekend, String(weekendCount))}
      ${renderMetric(copy.statCategories, String(distinctCategories(events)))}
    </dl>

    <section class="mt-8 ev-featured">
      <h2 class="font-display text-2xl font-bold text-heading">${esc(oeCopy.h1)}</h2>
      <div class="mt-4">${renderEventList(list, locale, detailHref, { infeedAd: true })}</div>
    </section>

    ${renderOverflowIndex(events, OTHER_EVENTS_CARD_CAP, locale, dateStamp, detailHref, { canton, comune: OTHER_EVENTS_COMUNE_KEY })}

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <a class="inline-flex items-center gap-2 text-sm font-semibold text-link hover:text-link-hover" href="${pathFor(locale, canton)}">${esc(copy.allEvents)} →</a>
    </section>

    ${renderCrosslinks(locale)}

    ${renderFaq(
      [
        { q: oeCopy.faqQ1, a: oeCopy.faqA1 },
        { q: oeCopy.faqQ2, a: oeCopy.faqA2 },
      ],
      copy.faqTitle,
    )}

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <h2 class="font-display text-xl font-bold text-heading">${esc(copy.methodologyTitle)}</h2>
      <p class="mt-3 max-w-3xl text-sm leading-6 text-body">${esc(copy.methodology)}</p>
    </section>
  </div>`;

  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: oeCopy.h1,
    numberOfItems: events.length,
    itemListElement: markupEligibleEvents(list, dateStamp).map((event, i) => eventListItemLd(event, locale, i + 1, detailHref)),
  });
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: NATIONAL_COPY[locale].breadcrumbLabel, item: `${BASE_URL}${nationalIndexPath(locale)}` },
      { '@type': 'ListItem', position: 3, name: copy.hubLabel, item: `${BASE_URL}${pathFor(locale, canton)}` },
      { '@type': 'ListItem', position: 4, name: oeCopy.breadcrumbLabel, item: canonicalUrl },
    ],
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      { '@type': 'Question', name: oeCopy.faqQ1, acceptedAnswer: { '@type': 'Answer', text: oeCopy.faqA1 } },
      { '@type': 'Question', name: oeCopy.faqQ2, acceptedAnswer: { '@type': 'Answer', text: oeCopy.faqA2 } },
    ],
  });

  const wordCount = countHtmlBodyWords(body);
  const indexable = wordCount >= MIN_INDEXABLE_WORDS;
  const contentHtml = injectEventListingAd(body, locale, indexable);
  const bodyHtml = `${contentHtml}${endOfContentMultiplexHtml({ indexable, contentHtml })}`;
  const html = buildSeoPageHtml({
    includeTwitterCard: true,
    locale,
    title: oeCopy.metaTitle,
    description: oeCopy.metaDesc,
    canonicalUrl,
    hreflangHtml: buildAlternates(canton, OTHER_EVENTS_COMUNE_KEY),
    robots: indexable ? 'index,follow' : 'noindex,follow',
    ogLocale: LOCALE_OG[locale],
    ...(eventFacebookPreviewMeta(list, locale) ?? {}),
    bodyHtml,
    jsonLdScripts: [itemListLd, breadcrumbLd, faqLd],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
    distDir,
  });
  return { urlPath: canonicalPath, html, wordCount };
}

/** Human label of a bucket (comune name, or the canton's "other events"
 * wording for the comune-less sentinel) — shared by the ladder pages and the
 * hub's ladder index so the two never name the same bucket differently. */
function bucketLabel(locale: Locale, canton: string, comune: string | undefined): string {
  return comune && comune !== OTHER_EVENTS_COMUNE_KEY ? comune : otherEventsCopyFor(canton, locale).breadcrumbLabel;
}

function buildLadderAlternates(canton: string, comune: string | undefined, page: number): string {
  return LOCALES.map(
    (locale) => ` <link rel="alternate" hreflang="${locale}" href="${BASE_URL}${overflowLadderPath(locale, canton, comune, page)}">`,
  )
    .concat(` <link rel="alternate" hreflang="x-default" href="${BASE_URL}${overflowLadderPath('it', canton, comune, page)}">`)
    .join('\n');
}

/**
 * Page `page` (≥2) of a bucket's overflow index — the ladder that bounds page
 * weight (issue #7329). Carries ONLY the index rows for its slice plus the
 * ladder nav; the cards, stats, FAQ and methodology stay on the base page.
 *
 * Indexability follows the ordinary `MIN_INDEXABLE_WORDS` gate, exactly like
 * the bucket/hub/digest siblings. A ladder page is the ONLY inbound link of
 * the rows it carries (rows past
 * `OVERFLOW_ROWS_PER_PAGE` moved off the base page), and both reachability
 * auditors treat a noindex page as a bridge that stops the walk:
 * Both reachability auditors follow `noindex,follow` pages and stop only at an
 * explicit `nofollow` barrier, so a crawlable noindex ladder keeps every row it
 * transports reachable. Only indexable ladder URLs are listed in
 * `sitemap-eventi.xml` (see `buildSitemap`); indexability and crawlability are
 * deliberately separate contracts.
 *
 * BFS: linked from the CANTON HUB (`renderHubLadderIndex`), not only from the
 * base page, so a ladder page sits at the same depth as the base page and its
 * rows at the same depth as the base page's rows — `audit:max-bfs-depth`
 * measures the identical graph it did before the ladder existed.
 */
export function renderOverflowLadderPage(params: {
  locale: Locale;
  canton: string;
  /** `undefined`/`OTHER_EVENTS_COMUNE_KEY` = the comune-less sentinel bucket. */
  comune?: string;
  events: SiteEvent[];
  cap: number;
  page: number;
  dateStamp: string;
  distDir: string;
  detailHref?: DetailHref;
}): { urlPath: string; html: string; wordCount: number } {
  const { locale, canton, comune, events, cap, page, dateStamp, distDir, detailHref } = params;
  const copy = copyFor(canton, locale);
  const oCopy = OVERFLOW_INDEX_COPY[locale];
  const label = bucketLabel(locale, canton, comune);
  const basePath = pathFor(locale, canton, comune);
  const canonicalPath = overflowLadderPath(locale, canton, comune, page);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  const pageCount = overflowLadderPageCount(events, cap, dateStamp, detailHref);
  const rowCount = overflowRows(events, cap, dateStamp, detailHref).length;
  const ladderTitle = oCopy.ladderTitle(label, page, pageCount);
  const ladderH1 = differentiateH1FromTitle(ladderTitle, ladderTitle, locale);

  const body = `${EVENTS_STYLE_BLOCK}<div class="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8" data-events-page="events_overflow" data-events-path="${esc(canonicalPath)}" data-events-lifecycle="overflow">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(HOME_LABEL[locale])}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].breadcrumbLabel)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${pathFor(locale, canton)}">${esc(copy.hubLabel)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${basePath}">${esc(label)}</a>
      <span class="mx-2">/</span>
      <span>${esc(`${oCopy.pageLabel} ${page}`)}</span>
    </nav>

    <header class="ev-in rounded-lg border border-edge bg-surface p-5 shadow-stripe-sm sm:p-8">
      <h1 class="max-w-4xl font-display text-2xl font-bold leading-tight text-heading sm:text-3xl">${esc(ladderH1)}</h1>
      <p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(oCopy.ladderLede(label, rowCount))}</p>
      <p class="mt-3 text-sm text-muted">${renderSourceAttribution(events, copy, dateStamp)}</p>
    </header>

    ${renderEventsJourney(locale, canton, canonicalPath)}

    ${renderOverflowIndex(events, cap, locale, dateStamp, detailHref, { canton, comune, page }, { infeedAd: true })}

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <a class="inline-flex items-center gap-2 text-sm font-semibold text-link hover:text-link-hover" href="${basePath}">${esc(oCopy.backTo(label))} \u2192</a>
    </section>

    ${renderCrosslinks(locale)}
  </div>`;

  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: NATIONAL_COPY[locale].breadcrumbLabel, item: `${BASE_URL}${nationalIndexPath(locale)}` },
      { '@type': 'ListItem', position: 3, name: copy.hubLabel, item: `${BASE_URL}${pathFor(locale, canton)}` },
      { '@type': 'ListItem', position: 4, name: label, item: `${BASE_URL}${basePath}` },
      { '@type': 'ListItem', position: 5, name: `${oCopy.pageLabel} ${page}`, item: canonicalUrl },
    ],
  });

  const wordCount = countHtmlBodyWords(body);
  const indexable = isIndexableWordCount(wordCount);
  const contentHtml = injectEventListingAd(body, locale, indexable);
  const bodyHtml = `${contentHtml}${endOfContentMultiplexHtml({ indexable, contentHtml })}`;
  const html = buildSeoPageHtml({
    includeTwitterCard: true,
    locale,
    title: ladderTitle,
    description: oCopy.ladderDesc(label, page, pageCount),
    canonicalUrl,
    hreflangHtml: buildLadderAlternates(canton, comune, page),
    // P1 noindex plan (paginationIndexPolicy): page 11+ of a ladder stays 200
    // and linked but leaves the index. Ads follow content quality (`indexable`).
    robots: indexable && !isPaginationNoindex(page) ? 'index,follow' : 'noindex,follow',
    ogLocale: LOCALE_OG[locale],
    ...(eventFacebookPreviewMeta(
      overflowRows(events, cap, dateStamp, detailHref)
        .slice((page - 1) * OVERFLOW_ROWS_PER_PAGE, page * OVERFLOW_ROWS_PER_PAGE)
        .map((row) => row.event),
      locale,
    ) ?? {}),
    bodyHtml,
    jsonLdScripts: [breadcrumbLd],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
    distDir,
  });
  return { urlPath: canonicalPath, html, wordCount };
}

// ── Per-event detail pages ──────────────────────────────────────────────────
// One indexable page per event under its comune (/eventi/ticino/<comune>/<slug>/).
// The comune/hub/digest listings link here (internal) instead of straight to the
// external source, turning the agenda into a crawlable graph; the source is kept
// as an outbound "official site" CTA + JSON-LD `sameAs`.

interface DetailCopy {
  metaTitle: (title: string, comune: string, dateToken?: string, disambiguator?: string) => string;
  metaDesc: (title: string, comune: string, when: string) => string;
  whenLabel: string;
  whereLabel: string;
  catLabel: string;
  comuneLabel: string;
  lede: (when: string, time: string, venue: string, comune: string) => string;
  officialSite: string;
  aboutTitle: string;
  // `venue` (item 2 of #3141): the tio-agenda MVP source never carries a real
  // per-event description (verified: 0/136 live events have one — tio.ch's
  // detail markup only exposes it behind a client-rendered widget, not in the
  // static HTML a plain fetch sees), so the "about" paragraph is otherwise
  // templated boilerplate shared by every event in the same comune+category.
  // `venue` is present on ~98% of events (133/136) and highly distinct even
  // within one comune (44 distinct venues among Lugano's 63 events) — folding
  // it into the sentence gives near-duplicate detection a real, data-backed
  // per-page differentiator without inventing content. Optional: falls back
  // to the pre-existing wording when a source ever omits venue.
  about: (title: string, comune: string, when: string, cat: string, venue?: string) => string;
  practicalTitle: string;
  practical: (comune: string) => string;
  moreTitle: (comune: string) => string;
  allInComune: (comune: string) => string;
  faqQ1: (title: string) => string;
  faqA1: (comune: string, when: string) => string;
  faqQ2: (comune: string) => string;
  faqA2: (comune: string) => string;
  // #3125 Task C: price / address / map / recurring / real description — all
  // canton-agnostic labels (no "Ticino"/"Tessin" literal), so unlike the rest
  // of DetailCopy these need no cantonSubstitutionRules pass.
  priceLabel: string;
  freeLabel: string;
  // A minimum price (AggregateOffer.lowPrice, Eventfrog lowestTicketPrice):
  // «da CHF 40», never a bare amount that would read as the only tariff.
  priceFrom: (amount: string) => string;
  recurringLabel: string;
  addressLabel: string;
  mapLinkLabel: (place: string) => string;
  descriptionTitle: string;
  adLabel: string;
}

/**
 * Minimum escaped-char budget the chosen suffix candidate must leave for the
 * event title before {@link eventDetailMetaTitle} degrades to a shorter
 * suffix. 12 mirrors `composeSerpJobTitle`'s "meaningful role fragment"
 * floor (`roleBudget >= 12`, build-plugins/shared/titleSuffix.ts) — below
 * it the title collapses to a useless `…`/2-3 word stub while 20+ chars of
 * region boilerplate squat in the SERP. Under the tighter 60-char event cap,
 * if its first meaningful suffix leaves only the minimum title fragment, a
 * shorter suffix may preserve the full title. Otherwise it keeps the most
 * descriptive meaningful suffix and truncates the title. Date, region and
 * brand remain optional under budget pressure.
 */
const MIN_DETAIL_TITLE_BUDGET = 12;

/**
 * Event-detail <title>: "{event title} {suffix}" where suffix carries
 * comune + region + brand (` — Lugano (Ticino) | Eventi`). Event titles are
 * crawled third-party text (tio.ch agenda) of uncontrolled length — fixing
 * "at source" isn't actionable the way it is for owned-copy headlines, so
 * (like {@link composeSerpJobTitle}'s role/city cascade) the title itself is
 * the truncatable token: word-aware {@link truncateHeadline}, never a naive
 * mid-string cut. The comune is always preserved — it's the local-SEO
 * signal, analogous to city in job titles; region/brand are droppable
 * boilerplate under budget pressure (#3799, cascade below).
 *
 * Budget and overflow check are computed on the ESCAPED length, not the raw
 * length: `audit-title-length.mjs` measures the raw HTML source of `<title>`,
 * which `htmlTemplate.ts` renders as `esc(title)` (one escape pass) — mirrors
 * the `measureLength` pattern in {@link buildTitleWithBrand} /
 * {@link composeSerpJobTitle} (`titleSuffix.ts`). A raw `&`/`<`/`>`/`"` in a
 * crawled title (e.g. "Rock & Blues Night") expands on escape, so a title
 * that looks in-budget pre-escape can still overflow the 60-char event cap
 * post-escape. `truncateHeadline` itself truncates on RAW code units, so an
 * already-in-raw-budget title can still escape-overflow (a retained `&`
 * survives truncation) — shrink the raw ceiling and retry until the escaped
 * result fits; bounded by `budget` iterations (`truncateHeadline` degrades to
 * `'…'` once `max` hits 0, which always measures within any budget >= 1).
 * `Math.max(1, …)` guards a comune suffix long enough to push the budget
 * negative, which would otherwise make `truncateHeadline` emit an empty/
 * broken title.
 *
 * #3799 (deferred from PR #3796): the suffix is now a CASCADE of candidates,
 * longest/most-descriptive first (full comune+region+brand → comune+brand →
 * comune only, see {@link DETAIL_TITLE_SUFFIXES}) — same "never drop the
 * place, shrink the boilerplate around it" policy as
 * {@link composePlaceTitle} / {@link composeSerpJobTitle}. A degenerate
 * comune+canton combo (worst dataset case: the comune-less "other events"
 * bucket, where the comune IS the canton display label — fr/AR ` — Appenzell
 * Rhodes-Extérieures (Appenzell Rhodes-Extérieures) | Événements` is 75
 * chars, 15 past the new event cap on its own) previously clamped the budget
 * to 1 and emitted `'…' + suffix`, pushing the output beyond the old
 * 66-character cap. A candidate that preserves the complete event title wins
 * when the best meaningful suffix leaves only the minimum title fragment and
 * the locale allows that candidate's brand status. Otherwise, the first candidate
 * leaving at least {@link MIN_DETAIL_TITLE_BUDGET} escaped chars is the
 * fallback. Region and brand are boilerplate (brand is
 * droppable per the `buildTitleWithBrand` policy, region is recoverable from
 * breadcrumb/H1/JSON-LD), the comune is the local-SEO signal and is always
 * kept. The final whole-string shrink loop is a last-resort cap guarantee
 * (mirrors `composePlaceTitle`'s `truncateHeadline` fallback) for a
 * pathological place name that overflows the cap even bare — the emitted
 * <title> can never exceed the event-detail cap, which is deliberately tighter
 * than the site-wide character cap so these date-and-place suffixes fit the
 * audit's narrower SERP pixel budget.
 */
const EVENT_DETAIL_META_TITLE_MAX_CHARS = 60;

interface EventDetailTitleSuffixCandidate {
  suffix: string;
  brandless?: string;
}

const EVENT_TITLE_LANGUAGE_QUALIFIER = /(\s+[—–-]\s+(?:en anglais|in english|auf englisch|en allemand|in german|auf deutsch|en français|in french|auf französisch|in italiano|in italian|auf italienisch))$/iu;

function splitEventTitleLanguageQualifier(rawTitle: string): { title: string; qualifier: string } {
  const title = String(rawTitle || '');
  const match = EVENT_TITLE_LANGUAGE_QUALIFIER.exec(title);
  if (!match || match.index === undefined) return { title, qualifier: '' };
  return { title: title.slice(0, match.index).trimEnd(), qualifier: match[1] };
}

function eventDetailMetaTitle(
  rawTitle: string,
  suffixes: readonly string[],
  dateToken = '',
  preferBrandSuffix = false,
  disambiguator = '',
): string {
  const { title: completeTitle, qualifier } = splitEventTitleLanguageQualifier(rawTitle);
  const metadataQualifier = disambiguator.trim() ? ` · ${disambiguator.trim()}` : '';
  const qualifiedSuffixes = suffixes.map((suffix) => `${qualifier}${metadataQualifier}${suffix}`);
  const suffixCandidates: EventDetailTitleSuffixCandidate[] = dateToken
    ? qualifiedSuffixes.flatMap((suffix) => {
      const candidates: Array<{ suffix: string; brandless?: string }> = [
        { suffix: `${suffix} · ${dateToken}` },
      ];
      // Once the scheduled date is present, the brand label is less useful
      // than the place/canton token. Keep the latter as a separate candidate
      // so long canton names do not force the event title down to a stub.
      const brandless = suffix.replace(/\s+\|\s+[^|]+$/, '');
      if (brandless !== suffix) {
        candidates[0].brandless = `${brandless} · ${dateToken}`;
        candidates.push({ suffix: `${brandless} · ${dateToken}` });
      }
      // Preserve the full comune/canton before dropping it to keep the date.
      // A location can itself use almost the entire title budget, so its
      // undated form is a better fallback than a truncated place name.
      candidates.push({ suffix, brandless: brandless !== suffix ? brandless : undefined });
      if (brandless !== suffix) candidates.push({ suffix: brandless });
      return candidates;
    })
    : qualifiedSuffixes.map((suffix) => ({ suffix }));
  // Keep the most descriptive suffix unless it leaves only the minimum
  // title fragment. In that near-zero case, prefer a later candidate that fits the
  // complete event title; the cascade reaches a place-only fallback first.
  const rawTitleBudget = esc(completeTitle).length;
  const firstMeaningful = suffixCandidates.find(
    ({ suffix }) => EVENT_DETAIL_META_TITLE_MAX_CHARS - esc(suffix).length >= MIN_DETAIL_TITLE_BUDGET,
  );
  const firstMeaningfulBudget = firstMeaningful
    ? EVENT_DETAIL_META_TITLE_MAX_CHARS - esc(firstMeaningful.suffix).length
    : 0;
  const completeTitleCandidate = suffixCandidates.find(
    ({ suffix }) => (!preferBrandSuffix || /\s\|\s/.test(suffix))
      && EVENT_DETAIL_META_TITLE_MAX_CHARS - esc(suffix).length >= rawTitleBudget,
  );
  const preserveCompleteTitle = !firstMeaningful || firstMeaningfulBudget <= MIN_DETAIL_TITLE_BUDGET;
  let suffix = (preserveCompleteTitle ? completeTitleCandidate?.suffix : undefined)
    ?? firstMeaningful?.suffix
    ?? suffixCandidates[suffixCandidates.length - 1]?.suffix
    ?? '';
  // If a brand-bearing candidate is meaningful but crowds out the complete
  // event title, use its brandless form when that preserves the title.
  if (!preferBrandSuffix && firstMeaningful?.brandless) {
    if (EVENT_DETAIL_META_TITLE_MAX_CHARS - esc(firstMeaningful.brandless).length >= rawTitleBudget) {
      suffix = firstMeaningful.brandless;
    }
  }
  const budget = Math.max(1, EVENT_DETAIL_META_TITLE_MAX_CHARS - esc(suffix).length);
  let title = completeTitle;
  for (let max = budget; esc(title).length > budget && max > 0; max -= 1) {
    title = truncateHeadline(completeTitle, max);
  }
  let composed = `${title}${suffix}`;
  // `buildSeoPageHtml` runs the result through `normalizeShellTitle`, which
  // appends the site-wide brand when the event title leaves enough room. A
  // short event title with the brandless place/date suffix can therefore grow
  // from <=60 to 61–66 characters after this function returns. Prefer the
  // already-built event suffix ("| Eventi"/localized equivalent) whenever it
  // keeps the complete title inside the 60-character target; this avoids
  // turning a valid event title into a 66-character shell-branded title.
  // The returned value is still fed through the shell, so this check must use
  // the same escaped-length measurement as `normalizeShellTitle`.
  if (esc(normalizeShellTitle(composed, (value) => esc(value).length)).length > TITLE_TARGET_CHARS) {
    const richSuffix = firstMeaningful?.suffix;
    if (richSuffix && richSuffix !== suffix) {
      const richBudget = Math.max(1, EVENT_DETAIL_META_TITLE_MAX_CHARS - esc(richSuffix).length);
      let richTitle = completeTitle;
      for (let max = richBudget; esc(richTitle).length > richBudget && max > 0; max -= 1) {
        richTitle = truncateHeadline(completeTitle, max);
      }
      const richComposed = `${richTitle}${richSuffix}`;
      const richShellTitle = normalizeShellTitle(richComposed, (value) => esc(value).length);
      if (
        esc(richComposed).length <= EVENT_DETAIL_META_TITLE_MAX_CHARS
        && esc(richShellTitle).length <= TITLE_TARGET_CHARS
      ) {
        composed = richComposed;
      }
    }
  }
  if (esc(composed).length <= EVENT_DETAIL_META_TITLE_MAX_CHARS) return composed;
  // Preserve the disambiguator in overflow cases. Truncating the complete
  // composition from the right can erase an ordinal while probing long
  // place/date suffixes, causing distinct candidates to normalize alike.
  // Keep a locality token and date when they fit, then verify the shell's
  // actual output too because it may add the site brand.
  if (metadataQualifier) {
    const barePlaceSuffix = suffixes[suffixes.length - 1] || '';
    const locality = barePlaceSuffix.replace(/^\s*[—–-]\s*/u, '').trim();
    const localityWords = locality.split(/\s+/u).filter(Boolean);
    const localityVariants = [
      locality,
      localityWords.slice(-2).join(' '),
      localityWords.slice(-1).join(' '),
      '',
    ].filter((value, index, all) => all.indexOf(value) === index);
    const dateVariants = dateToken ? [dateToken, ''] : [''];
    const qualifierVariants = qualifier ? [qualifier, ''] : [''];
    const fallbackSuffixes: string[] = suffixCandidates.map(({ suffix }) => suffix);
    for (const date of dateVariants) {
      for (const place of localityVariants) {
        for (const titleQualifier of qualifierVariants) {
          fallbackSuffixes.push(
            `${metadataQualifier}${titleQualifier}${place ? ` — ${place}` : ''}${date ? ` · ${date}` : ''}`,
          );
        }
      }
    }

    for (const fallbackSuffix of fallbackSuffixes.filter((value, index, all) => all.indexOf(value) === index)) {
      const titleBudget = EVENT_DETAIL_META_TITLE_MAX_CHARS - esc(fallbackSuffix).length;
      if (titleBudget < 0) continue;
      const titleCandidates: string[] = [];
      if (esc(completeTitle).length <= titleBudget) {
        titleCandidates.push(completeTitle);
      } else {
        for (let max = titleBudget; max > 0; max -= 1) {
          const candidate = truncateHeadline(completeTitle, max);
          if (!titleCandidates.includes(candidate)) titleCandidates.push(candidate);
        }
      }
      titleCandidates.push('');

      for (const fallbackTitle of titleCandidates) {
        const fallback = `${fallbackTitle}${fallbackSuffix}`;
        if (esc(fallback).length > EVENT_DETAIL_META_TITLE_MAX_CHARS) continue;
        const shellFallback = normalizeShellTitle(fallback, (value) => esc(value).length);
        if (esc(shellFallback).length <= TITLE_TARGET_CHARS) return fallback;
      }
    }
  }
  // Unreachable for gazetteer/canton-label comuni (the bare ` — ${comune}`
  // candidate always leaves budget); guards pathological place names so the
  // deploy-blocking audit:title-length gate can never trip on this page type.
  let out = composed;
  for (let max = EVENT_DETAIL_META_TITLE_MAX_CHARS; esc(out).length > EVENT_DETAIL_META_TITLE_MAX_CHARS && max > 0; max -= 1) {
    out = truncateHeadline(composed, max);
  }
  if (esc(normalizeShellTitle(out, (value) => esc(value).length)).length <= TITLE_TARGET_CHARS) return out;
  for (let max = EVENT_DETAIL_META_TITLE_MAX_CHARS - 1; max > 0; max -= 1) {
    const candidate = truncateHeadline(out, max);
    if (esc(normalizeShellTitle(candidate, (value) => esc(value).length)).length <= TITLE_TARGET_CHARS) {
      return candidate;
    }
  }
  throw new Error('Unable to fit an event detail title within the 60-character shell-normalized limit');
}

/** Compact, locale-aware date token for event headings and SERP titles.
 * Single-day events retain their established ISO token; a source-provided
 * endDate is rendered as a readable range without changing the URL slug. */
function eventDateToken(startDate: string, endDate: string | undefined, locale: Locale): string {
  const normalizedStart = /^(\d{4}-\d{2}-\d{2})$/.exec(startDate.trim())?.[1];
  if (!normalizedStart) return '';
  if (!endDate || endDate.trim() === normalizedStart) return normalizedStart;
  return localizedEventDateRange(normalizedStart, endDate, locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }) || normalizedStart;
}

const EVENT_H1_MAX_CHARS = 70;

/** The visible heading carries the two facts that distinguish same-titled
 * events in the crawl: scheduled date and municipality. Keep both within the
 * audit's 70-character H1 budget, shortening the source title when needed. */
function eventDetailHeading(rawTitle: string, dateToken: string, comune: string): string {
  const suffix = ` — ${comune}${dateToken ? ` · ${dateToken}` : ''}`;
  const { title, qualifier } = splitEventTitleLanguageQualifier(rawTitle);
  const titleBudget = Math.max(1, EVENT_H1_MAX_CHARS - suffix.length - qualifier.length);
  const visibleTitle = title.length > titleBudget ? truncateHeadline(title, titleBudget) : title;
  return `${visibleTitle}${qualifier}${suffix}`;
}

/** Per-locale event-detail `<title>` suffix templates (comune + region +
 * brand), extracted out of `DETAIL_COPY[locale].metaTitle` so
 * `detailCopyFor` can canton-substitute the suffix itself and re-run it
 * through {@link eventDetailMetaTitle} for non-TI cantons. The pre-#3796
 * code substituted the canton name into the ALREADY-budgeted/truncated
 * string `eventDetailMetaTitle` returned (assuming TI's short
 * "Ticino"/"Tessin"), with no re-check — a long canton display name (e.g.
 * "Appenzell Rhodes-Extérieures", 28 chars vs "Tessin"'s 6) silently pushed
 * the final `<title>` past the old 66-character cap for every affected
 * event-detail page.
 *
 * #3799: each locale now returns a candidate CASCADE, longest first —
 * full (comune + region + brand) → drop the region parenthetical → bare
 * comune — consumed by {@link eventDetailMetaTitle}, which prefers the first
 * candidate that preserves the complete event title if its first meaningful
 * option leaves only the minimum title fragment, then falls back to the first
 * candidate leaving at least {@link MIN_DETAIL_TITLE_BUDGET} chars. Every
 * candidate embeds the comune (the never-dropped
 * local-SEO token), mirroring the `composePlaceTitle` candidate contract. */
const DETAIL_TITLE_SUFFIXES: Record<Locale, (comune: string) => string[]> = {
  it: (c) => [` — ${c} (Ticino) | Eventi`, ` — ${c} | Eventi`, ` — ${c}`],
  en: (c) => [` — ${c} (Ticino) | Events`, ` — ${c} | Events`, ` — ${c}`],
  de: (c) => [` — ${c} (Tessin) | Veranstaltung`, ` — ${c} | Veranstaltung`, ` — ${c}`],
  fr: (c) => [` — ${c} (Tessin) | Événements`, ` — ${c} | Événements`, ` — ${c}`],
};

const DETAIL_COPY: Record<Locale, DetailCopy> = {
  it: {
    metaTitle: (t, c, d, disambiguator) => eventDetailMetaTitle(t, DETAIL_TITLE_SUFFIXES.it(c), d, false, disambiguator),
    metaDesc: (t, c, w) => `${t}: ${w} a ${c}, in Ticino. Per date e dettagli aggiornati, consulta il sito ufficiale dell'evento.`,
    whenLabel: 'Quando',
    whereLabel: 'Dove',
    catLabel: 'Categoria',
    comuneLabel: 'Comune',
    lede: (w, ti, v, c) => `${w}${ti} — ${v ? `${v}, ` : ''}${c}, in Ticino.`,
    officialSite: 'Sito ufficiale dell’evento',
    aboutTitle: 'Informazioni sull’evento',
    about: (t, c, w, cat, venue) =>
      `${t}${cat ? ` è un evento di tipo ${cat}` : ' è'} in programma ${w} a ${c}${venue ? ` – ${venue}` : ''}, in Ticino. In questa pagina trovi le informazioni essenziali — data, orario e luogo — raccolte dall’agenda del territorio. Per i dettagli completi, l’eventuale biglietteria e gli aggiornamenti dell’ultimo minuto, fai riferimento al sito ufficiale dell’evento.`,
    practicalTitle: 'Informazioni pratiche',
    practical: (c) =>
      `${c} è raggiungibile in auto e con i trasporti pubblici ticinesi. Pianifica l’arrivo con un po’ di anticipo, soprattutto per gli eventi serali e di fine settimana. Verifica sempre eventuali variazioni sul sito ufficiale prima di metterti in viaggio.`,
    moreTitle: (c) => `Altri eventi a ${c}`,
    allInComune: (c) => `Tutti gli eventi a ${c}`,
    faqQ1: (t) => `Quando si svolge ${t}?`,
    faqA1: (c, w) => `L’evento è in programma ${w} a ${c}, in Ticino. Controlla data e orario aggiornati sul sito ufficiale.`,
    faqQ2: (c) => `Dove trovo gli altri eventi a ${c}?`,
    faqA2: (c) => `Nella pagina dedicata a ${c} trovi l’agenda completa degli eventi del comune, aggiornata ogni giorno.`,
    priceLabel: 'Prezzo',
    freeLabel: 'Gratis',
    priceFrom: (amount: string) => `da ${amount}`,
    recurringLabel: 'Evento ricorrente',
    addressLabel: 'Indirizzo',
    mapLinkLabel: (place: string) => `Apri ${place} su OpenStreetMap`,
    descriptionTitle: 'Descrizione',
    adLabel: 'Pubblicità',
  },
  en: {
    metaTitle: (t, c, d, disambiguator) => eventDetailMetaTitle(t, DETAIL_TITLE_SUFFIXES.en(c), d, false, disambiguator),
    metaDesc: (t, c, w) => `${t}: ${w} in ${c}, Ticino. For current dates and details, visit the event’s official website.`,
    whenLabel: 'When',
    whereLabel: 'Where',
    catLabel: 'Category',
    comuneLabel: 'Municipality',
    lede: (w, ti, v, c) => `${w}${ti} — ${v ? `${v}, ` : ''}${c}, Ticino.`,
    officialSite: 'Event’s official website',
    aboutTitle: 'About this event',
    about: (t, c, w, cat, venue) =>
      `${t}${cat ? ` is a ${cat} event taking place` : ' takes place'} ${w} in ${c}${venue ? ` – ${venue}` : ''}, Ticino. This page gathers the essentials — date, time and venue — collected from the local agenda. For full details, ticketing and last-minute updates, refer to the event’s official website.`,
    practicalTitle: 'Practical information',
    practical: (c) =>
      `${c} is reachable by car and by Ticino public transport. Plan to arrive a little early, especially for evening and weekend events, and always check for changes on the official site before setting off.`,
    moreTitle: (c) => `More events in ${c}`,
    allInComune: (c) => `All events in ${c}`,
    faqQ1: (t) => `When does ${t} take place?`,
    faqA1: (c, w) => `The event takes place ${w} in ${c}, Ticino. Check the current date and time on the official site.`,
    faqQ2: (c) => `Where can I find other events in ${c}?`,
    faqA2: (c) => `The ${c} page lists the full agenda of events in the municipality, refreshed daily.`,
    priceLabel: 'Price',
    freeLabel: 'Free',
    priceFrom: (amount: string) => `from ${amount}`,
    recurringLabel: 'Recurring event',
    addressLabel: 'Address',
    mapLinkLabel: (place: string) => `Open ${place} on OpenStreetMap`,
    descriptionTitle: 'Description',
    adLabel: 'Advertisement',
  },
  de: {
    metaTitle: (t, c, d, disambiguator) => eventDetailMetaTitle(t, DETAIL_TITLE_SUFFIXES.de(c), d, true, disambiguator),
    metaDesc: (t, c, w) => `${t}: ${w} in ${c}, Tessin. Aktuelle Termine und Details stehen auf der offiziellen Veranstaltungsseite.`,
    whenLabel: 'Wann',
    whereLabel: 'Wo',
    catLabel: 'Kategorie',
    comuneLabel: 'Gemeinde',
    lede: (w, ti, v, c) => `${w}${ti} — ${v ? `${v}, ` : ''}${c}, Tessin.`,
    officialSite: 'Offizielle Website der Veranstaltung',
    aboutTitle: 'Über diese Veranstaltung',
    about: (t, c, w, cat, venue) =>
      `${t}${cat ? ` ist eine ${cat}-Veranstaltung am ` : ' findet statt am '}${w} in ${c}${venue ? ` – ${venue}` : ''}, Tessin. Diese Seite fasst das Wesentliche zusammen — Datum, Uhrzeit und Ort — aus der regionalen Agenda. Für vollständige Details, Tickets und kurzfristige Änderungen konsultieren Sie die offizielle Website der Veranstaltung.`,
    practicalTitle: 'Praktische Informationen',
    practical: (c) =>
      `${c} ist mit dem Auto und mit dem Tessiner öffentlichen Verkehr erreichbar. Planen Sie etwas Vorlauf ein, besonders bei Abend- und Wochenendveranstaltungen, und prüfen Sie vor der Abreise mögliche Änderungen auf der offiziellen Website.`,
    moreTitle: (c) => `Weitere Veranstaltungen in ${c}`,
    allInComune: (c) => `Alle Veranstaltungen in ${c}`,
    faqQ1: (t) => `Wann findet ${t} statt?`,
    faqA1: (c, w) => `Die Veranstaltung findet ${w} in ${c}, Tessin, statt. Prüfen Sie Datum und Uhrzeit auf der offiziellen Website.`,
    faqQ2: (c) => `Wo finde ich weitere Veranstaltungen in ${c}?`,
    faqA2: (c) => `Auf der Seite zu ${c} finden Sie die vollständige, täglich aktualisierte Veranstaltungsagenda der Gemeinde.`,
    priceLabel: 'Preis',
    freeLabel: 'Gratis',
    priceFrom: (amount: string) => `ab ${amount}`,
    recurringLabel: 'Wiederkehrende Veranstaltung',
    addressLabel: 'Adresse',
    mapLinkLabel: (place: string) => `${place} auf OpenStreetMap öffnen`,
    descriptionTitle: 'Beschreibung',
    adLabel: 'Werbung',
  },
  fr: {
    metaTitle: (t, c, d, disambiguator) => eventDetailMetaTitle(t, DETAIL_TITLE_SUFFIXES.fr(c), d, false, disambiguator),
    metaDesc: (t, c, w) => `${t} : ${w} à ${c}, au Tessin. Dates et détails à jour sur le site officiel de l’événement.`,
    whenLabel: 'Quand',
    whereLabel: 'Où',
    catLabel: 'Catégorie',
    comuneLabel: 'Commune',
    lede: (w, ti, v, c) => `${w}${ti} — ${v ? `${v}, ` : ''}${c}, au Tessin.`,
    officialSite: 'Site officiel de l’événement',
    aboutTitle: 'À propos de cet événement',
    about: (t, c, w, cat, venue) =>
      `${t}${cat ? ` est un événement de type ${cat} prévu` : ' est prévu'} ${w} à ${c}${venue ? ` – ${venue}` : ''}, au Tessin. Cette page rassemble l’essentiel — date, heure et lieu — à partir de l’agenda régional. Pour tous les détails, la billetterie et les mises à jour de dernière minute, référez-vous au site officiel de l’événement.`,
    practicalTitle: 'Informations pratiques',
    practical: (c) =>
      `${c} est accessible en voiture et par les transports publics tessinois. Prévoyez d’arriver un peu en avance, surtout pour les événements en soirée et le week-end, et vérifiez toujours les changements sur le site officiel avant de partir.`,
    moreTitle: (c) => `Autres événements à ${c}`,
    allInComune: (c) => `Tous les événements à ${c}`,
    faqQ1: (t) => `Quand a lieu ${t} ?`,
    faqA1: (c, w) => `L’événement a lieu ${w} à ${c}, au Tessin. Vérifiez la date et l’heure sur le site officiel.`,
    faqQ2: (c) => `Où trouver d’autres événements à ${c} ?`,
    faqA2: (c) => `La page dédiée à ${c} liste l’agenda complet des événements de la commune, mis à jour chaque jour.`,
    priceLabel: 'Prix',
    freeLabel: 'Gratuit',
    priceFrom: (amount: string) => `dès ${amount}`,
    recurringLabel: 'Événement récurrent',
    addressLabel: 'Adresse',
    mapLinkLabel: (place: string) => `Ouvrir ${place} sur OpenStreetMap`,
    descriptionTitle: 'Description',
    adLabel: 'Publicité',
  },
};

const detailCopyCache = new Map<string, DetailCopy>();
/** Same TI-verbatim / non-TI-substituted split as `copyFor`, for the
 * per-event detail page copy. The new Task C fields (priceLabel, freeLabel,
 * recurringLabel, addressLabel, mapLinkLabel, descriptionTitle) never
 * mention the canton, so they pass through unchanged for every canton. */
function detailCopyFor(canton: string, locale: Locale): DetailCopy {
  if (canton.toUpperCase() === 'TI') return DETAIL_COPY[locale];
  const cacheKey = `${canton}|${locale}`;
  const cached = detailCopyCache.get(cacheKey);
  if (cached) return cached;
  const rules = cantonSubstitutionRules(canton, locale);
  const base = DETAIL_COPY[locale];
  const sub = (s: string) => applyCantonSubstitution(s, rules);
  const out: DetailCopy = {
    ...base,
    // Root-cause fix (recurrence of #3772): re-run the escape/budget-aware
    // truncation against the REAL (canton-substituted) suffix, instead of
    // substituting into `base.metaTitle`'s already-truncated output — see
    // `DETAIL_TITLE_SUFFIXES` doc comment above. #3799: every candidate in
    // the cascade is substituted, so the min-budget check runs against the
    // real canton name at each degradation step too.
    metaTitle: (t: string, c: string, d?: string, disambiguator?: string) => eventDetailMetaTitle(
      t,
      DETAIL_TITLE_SUFFIXES[locale](c).map(sub),
      d,
      locale === 'de',
      disambiguator,
    ),

  };
  detailCopyCache.set(cacheKey, out);
  return out;
}

const EVENT_TITLE_STATUS_MARKER = /\s+\*+\s*(COMPLET|COMPLETA|ANNUL(?:É|E)|ANNULLAT[OA]|CANCEL(?:LED|ED)|ABGESAGT|AUSVERKAUFT|SOLD\s+OUT|FULL)\s*\*+\s*$/iu;
const MAX_EVENT_TITLE_ORDINAL = 64;

function eventDetailDisplayComune(event: SiteEvent, comune: string, locale: Locale): string {
  const canton = (event.canton || UNRESOLVED_CANTON_KEY).toUpperCase();
  return comune === OTHER_EVENTS_COMUNE_KEY
    ? cantonDisplayLabel(canton, locale)
    : cleanRenderableEventText(comune) || cantonDisplayLabel(canton, locale);
}

function eventDetailTitleProbe(
  event: SiteEvent,
  locale: Locale,
  comune: string,
  disambiguator = '',
): string {
  const canton = (event.canton || UNRESOLVED_CANTON_KEY).toUpperCase();
  const title = localizedTitle(event, locale);
  const displayComune = eventDetailDisplayComune(event, comune, locale);
  return detailCopyFor(canton, locale).metaTitle(
    title,
    displayComune,
    eventDateToken(event.startDate, event.endDate, locale),
    disambiguator,
  );
}

function compactEventTextToken(value: string): string {
  const words = cleanRenderableEventText(value)
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  return words.slice(-2).join(' ');
}

function pickEventDetailTitleDisambiguator(event: SiteEvent, locale: Locale): string {
  const localized = localizedTitle(event, locale);
  const { title } = splitEventTitleLanguageQualifier(localized);
  const status = EVENT_TITLE_STATUS_MARKER.exec(title)?.[1]?.trim();
  if (status) return status;

  const titleToken = compactEventTextToken(title);
  if (titleToken && titleToken.length < title.length) return titleToken;

  const venueToken = compactEventTextToken(eventVenue(event));
  if (venueToken && venueToken.toLocaleLowerCase() !== title.toLocaleLowerCase()) return venueToken;

  const statusToken = event.eventStatus === 'cancelled'
    ? { it: 'Annullato', en: 'Cancelled', de: 'Abgesagt', fr: 'Annulé' }[locale]
    : event.eventStatus === 'postponed'
      ? { it: 'Posticipato', en: 'Postponed', de: 'Verschoben', fr: 'Reporté' }[locale]
      : '';
  if (statusToken) return statusToken;

  // A repeated title with no factual tail still needs a deterministic escape
  // hatch. This is used only for the residual collision, never for ordinary
  // event pages, so the route-derived token does not become page copy.
  return `rif. ${stableTitleToken(event.id)}`;
}

/**
 * Build metadata-only disambiguators for the event pages whose capped
 * `<title>` would otherwise collide. The visible H1/body/schema keep the
 * source title; only the SERP title receives a short factual token (venue,
 * status or title tail). A stable route token is the final fallback when two
 * records expose exactly the same usable facts.
 */
export function buildEventDetailTitleDisambiguators(events: readonly SiteEvent[]): Map<string, string> {
  const out = new Map<string, string>();

  for (const locale of LOCALES) {
    const records = events.map((event) => ({
      event,
      comune: event.comune || OTHER_EVENTS_COMUNE_KEY,
      baseTitle: eventDetailTitleProbe(event, locale, event.comune || OTHER_EVENTS_COMUNE_KEY),
    }));
    const groups = new Map<string, typeof records>();
    for (const record of records) {
      const key = record.baseTitle.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
      const group = groups.get(key) ?? [];
      group.push(record);
      groups.set(key, group);
    }

    const claimed = new Set<string>();
    for (const [key, group] of groups) if (group.length === 1) claimed.add(key);

    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const record of group) {
        const humanToken = pickEventDetailTitleDisambiguator(record.event, locale);
        const candidates = [humanToken, `rif. ${stableTitleToken(record.event.id)}`]
          .filter((candidate, index, all) => candidate && all.indexOf(candidate) === index);
        let chosen = candidates[candidates.length - 1] || `rif. ${stableTitleToken(record.event.id)}`;
        let finalKey = '';
        for (const candidate of candidates) {
          const candidateTitle = eventDetailTitleProbe(record.event, locale, record.comune, candidate);
          const candidateKey = candidateTitle.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
          if (!claimed.has(candidateKey)) {
            chosen = candidate;
            finalKey = candidateKey;
            break;
          }
        }
        if (!finalKey) {
          // Both the factual token and the first route token can already be
          // claimed by unrelated singleton pages. Keep probing deterministic
          // ordinal variants until the complete title key is free; accepting
          // the last rejected candidate here would reintroduce the collision
          // this pass is meant to remove.
          const token = stableTitleToken(record.event.id);
          let resolved = false;
          const maxOrdinal = Math.max(MAX_EVENT_TITLE_ORDINAL, claimed.size + 2);
          for (let ordinal = 2; ordinal <= maxOrdinal; ordinal += 1) {
            const candidate = `rif. ${token}-${ordinal}`;
            const candidateTitle = eventDetailTitleProbe(record.event, locale, record.comune, candidate);
            const candidateKey = candidateTitle.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
            if (claimed.has(candidateKey)) continue;
            chosen = candidate;
            finalKey = candidateKey;
            resolved = true;
            break;
          }
          if (!resolved) {
            throw new Error(
              `Unable to disambiguate event detail title within ${EVENT_DETAIL_META_TITLE_MAX_CHARS} characters: ${locale}|${record.event.id}`,
            );
          }
        }
        out.set(`${locale}|${record.event.id}`, chosen);
        claimed.add(finalKey);
      }
    }
  }

  // A locale-specific suffix can disappear when the shell enforces its title
  // budget. Check every event/locale pair together after that normalization:
  // grouping only by locale misses collisions between different events in
  // different locales.
  const localeLabels: Record<Locale, string> = {
    it: 'Italiano',
    en: 'English',
    de: 'Deutsch',
    fr: 'Français',
  };
  const titleKey = (title: string) => title.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  const emittedTitle = (event: SiteEvent, locale: Locale, disambiguator: string) => {
    const comune = event.comune || OTHER_EVENTS_COMUNE_KEY;
    const rawTitle = eventDetailTitleProbe(event, locale, comune, disambiguator);
    return normalizeShellTitle(rawTitle, (value) => esc(value).length);
  };
  const claimedTitles = new Set<string>();
  // Locale-major order keeps the Italian title as the stable primary when a
  // title from any locale collides after shell normalization. Compute this
  // over all locales even in a single-locale shard build so each shard emits
  // the same deterministic disambiguators.
  for (const locale of LOCALES) {
    for (const event of events) {
      const key = `${locale}|${event.id}`;
      const existing = out.get(key) || '';
      let chosenTitle = emittedTitle(event, locale, existing);
      let chosenKey = titleKey(chosenTitle);
      if (claimedTitles.has(chosenKey)) {
        const factualToken = pickEventDetailTitleDisambiguator(event, locale);
        const routeToken = `rif. ${stableTitleToken(event.id)}`;
        const candidates = [
          [localeLabels[locale], existing].filter(Boolean).join(' · '),
          [localeLabels[locale], factualToken].filter(Boolean).join(' · '),
          existing,
          factualToken,
          routeToken,
          `${localeLabels[locale]} · ${routeToken}`,
        ].filter((candidate, index, all) => candidate && all.indexOf(candidate) === index);

        let resolved = false;
        for (const candidate of candidates) {
          const candidateTitle = emittedTitle(event, locale, candidate);
          const candidateKey = titleKey(candidateTitle);
          if (claimedTitles.has(candidateKey)) continue;
          out.set(key, candidate);
          chosenTitle = candidateTitle;
          chosenKey = candidateKey;
          resolved = true;
          break;
        }

        if (!resolved) {
          const token = stableTitleToken(event.id);
          const maxOrdinal = Math.max(MAX_EVENT_TITLE_ORDINAL, claimedTitles.size + 2);
          for (let ordinal = 2; ordinal <= maxOrdinal; ordinal += 1) {
            const candidate = `${localeLabels[locale]} · rif. ${token}-${ordinal}`;
            const candidateTitle = emittedTitle(event, locale, candidate);
            const candidateKey = titleKey(candidateTitle);
            if (claimedTitles.has(candidateKey)) continue;
            out.set(key, candidate);
            chosenTitle = candidateTitle;
            chosenKey = candidateKey;
            resolved = true;
            break;
          }
          if (!resolved) {
            throw new Error(
              `Unable to disambiguate event detail title within ${EVENT_DETAIL_META_TITLE_MAX_CHARS} characters: ${locale}|${event.id}`,
            );
          }
        }
      }
      claimedTitles.add(chosenKey);
    }
  }

  return out;
}

/** Plain OpenStreetMap link — precise pin when the event has coordinates,
 * else a text search fallback from address/venue/comune. No embed script, no
 * third-party tracker/iframe: a plain link to OpenStreetMap, the established
 * map source used for the event location. */
function osmLink(event: SiteEvent, comune: string): { href: string; place: string } {
  const venue = eventVenue(event);
  const street = cleanRenderableEventText(event.address?.street);
  const postalCode = cleanRenderableEventText(event.address?.postalCode);
  const displayComune = cleanRenderableEventText(comune);
  const place = venue || street || displayComune;
  if (event.geo) {
    return { href: `https://www.openstreetmap.org/?mlat=${event.geo.lat}&mlon=${event.geo.lng}#map=16/${event.geo.lat}/${event.geo.lng}`, place };
  }
  const query = [street, postalCode, displayComune].filter(Boolean).join(', ') || `${place}, ${displayComune}`;
  return { href: `https://www.openstreetmap.org/search?query=${encodeURIComponent(query)}`, place };
}

function priceLine(event: SiteEvent, dc: DetailCopy): string {
  // Keep the visible price confidence gate separate from the detail-page
  // structured-data fallback: an ambiguous price renders nothing rather than
  // a bare "CHF" with no amount.
  if (!hasConfidentPrice(event.price)) return '';
  const amount = `${event.price!.currency || 'CHF'} ${event.price!.amount}`.trim();
  const value = event.price!.isFree ? dc.freeLabel : isFromEventPrice(event.price) ? dc.priceFrom(amount) : amount;
  return renderMetric(dc.priceLabel, esc(value));
}

function addressLine(event: SiteEvent, dc: DetailCopy): string {
  const street = cleanRenderableEventText(event.address?.street);
  const postalCode = cleanRenderableEventText(event.address?.postalCode);
  if (!street && !postalCode) return '';
  const value = [street, postalCode].filter(Boolean).join(', ');
  return renderMetric(dc.addressLabel, esc(value));
}

/** Combined address + map card ("visualizza direttamente l'indirizzo e la
 * mappa nella pagina" ask): always shows venue/address text, embeds a plain
 * OpenStreetMap iframe only when the event has real coordinates — never a
 * fabricated pin from a text search. Google Maps is never embedded (same
 * outbound-link policy as `osmLink`). */
function renderLocationCard(event: SiteEvent, comune: string, dc: DetailCopy, map: { href: string; place: string }, displayPlace?: string): string {
  const street = cleanRenderableEventText(event.address?.street);
  const postalCode = cleanRenderableEventText(event.address?.postalCode);
  const addressText = street || postalCode ? [street, postalCode].filter(Boolean).join(', ') : '';
  const venueOrComune = displayPlace || eventVenue(event) || cleanRenderableEventText(comune);
  const embed = event.geo
    ? `<div class="ev-locmap"><iframe src="${esc(osmEmbedSrc(event.geo.lat, event.geo.lng))}" width="100%" height="100%" style="border:0;display:block;width:100%;height:100%" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="${esc(dc.mapLinkLabel(map.place))}" aria-label="${esc(dc.mapLinkLabel(map.place))}"></iframe></div>`
    : '';
  return `<section class="ev-loc">
    ${embed}
    <div class="p-5">
      <h2 class="ev-loc-h"><span aria-hidden="true">📍</span> ${esc(dc.whereLabel)}</h2>
      <p class="ev-p-sm">${esc(venueOrComune)}${addressText ? ` · ${esc(addressText)}` : ''}</p>
      <a class="ev-btn" href="${esc(map.href)}" rel="noopener" target="_blank" aria-label="${esc(dc.mapLinkLabel(map.place))}">${esc(dc.mapLinkLabel(map.place))} →</a>
    </div>
  </section>`;
}

function renderEventHero(event: SiteEvent, locale: Locale, title: string, category: string, when: string, place: string, generatedImageLabel: string): string {
  const hasEventImage = hasPublishedEventImage(event);
  const generated = isGeneratedEventImage(event);
  const imageSrc = hasEventImage ? event.imageUrl! : catalogImagePath(event.category);
  const imageAlt = generated ? `${title} — ${generatedImageLabel}` : hasEventImage ? title : category || title;
  const venueOrPlace = eventVenue(event) || place;
  const eventMeta = `${when}${event.startTime ? ` · ${event.startTime}` : ''} · ${venueOrPlace}`;
  const foreground = `<img class="ev-heroimg" src="${esc(imageSrc)}" width="1200" height="675" loading="eager" fetchpriority="high" decoding="async" alt="${esc(imageAlt)}">`;
  return `<figure class="ev-in ev-hero">
    <div class="ev-hero-stage" data-hero-mode="image">
      <div class="ev-hero-backdrop" style="background-image:url('${esc(imageSrc)}')" aria-hidden="true"></div>
      <div class="ev-hero-surface">
        ${foreground}
      </div>
      <figcaption class="ev-hero-caption">
        ${category ? `<span class="ev-hero-caption-kicker">${esc(category)}</span>` : ''}
        <span>${esc(eventMeta)}</span>
        ${generated ? `<span class="ev-hero-image-note">${esc(generatedImageLabel)}</span>` : ''}
        ${renderLicensedEventImageCredit(event, locale)}
      </figcaption>
    </div>
  </figure>`;
}

const PROGRAMME_LABEL: Record<Locale, string> = { it: 'Programma', en: 'Programme', de: 'Programm', fr: 'Programme' };

/** Dates and programme as published by the organiser (data/event-editorial-overrides.json). */
function renderEventProgramme(event: SiteEvent, locale: Locale): string {
  const text = event.programmeByLocale?.[locale];
  if (!text || !event.programmeSourceUrl) return '';
  const source = new URL(event.programmeSourceUrl).hostname.replace(/^www\./, '');
  return `<p class="ev-p" data-event-programme><strong>${esc(PROGRAMME_LABEL[locale])}:</strong> ${esc(text)} <a class="ev-lnk" href="${esc(event.programmeSourceUrl)}" rel="noopener" target="_blank">${esc(source)}</a></p>`;
}

function nonTicinoDetailText(locale: Locale, title: string, when: string, time: string, place: string, location: string, category: string) {
  const at = location ? ` ${location}` : '';
  const lede = place ? `${when}${time} — ${place}.` : `${when}${time}.`;
  const kind = category ? {
    it: ` è un evento di tipo ${category} in programma`,
    en: ` is a ${category} event scheduled for`,
    de: ` – Kategorie ${category} – findet statt am`,
    fr: ` est un événement de type ${category} prévu`,
  }[locale] : { it: ' è in programma', en: ' is scheduled for', de: ' findet statt am', fr: ' est prévu le' }[locale];
  return {
    lede,
    ...({
      it: {
        metaDesc: `${title}: ${when}${at}. Consulta il sito ufficiale per date e dettagli aggiornati.`,
        about: `${title}${kind} ${when}${at}. Qui trovi le informazioni sull’appuntamento raccolte dall’agenda del territorio, con la data, il luogo e l’orario quando pubblicato. Per i dettagli completi, l’eventuale biglietteria e gli aggiornamenti dell’ultimo minuto, fai riferimento al sito ufficiale dell’evento.`,
        practical: `Prima di partire${at ? ` per l’appuntamento${at}` : ''}, controlla l’indirizzo della sede e l’orario indicato dall’organizzatore. Per gli eventi serali o nel fine settimana, verifica anche gli orari del viaggio di ritorno. Il sito ufficiale segnala eventuali variazioni.`,
        faq: `L’evento è in programma ${when}${at}. Controlla data e orario aggiornati sul sito ufficiale.`,
      },
      en: {
        metaDesc: `${title}: ${when}${at}. Check the official event website for current dates and details.`,
        about: `${title}${kind} ${when}${at}. This page brings together the date, venue and start time when published by the local agenda. For full details, any ticketing arrangements and last-minute updates, visit the event’s official website before you set off.`,
        practical: `Check the venue address and the organiser’s schedule before travelling${at}. If you are attending an evening or weekend event, check your return journey as well. The official website has information about any changes to the programme.`,
        faq: `The event takes place ${when}${at}. Check the current date and time on the official website.`,
      },
      de: {
        metaDesc: `${title}: ${when}${at}. Aktuelle Termine und Details stehen auf der offiziellen Veranstaltungsseite.`,
        about: `${title}${kind} ${when}${at}. Diese Seite bündelt die Angaben aus dem regionalen Veranstaltungskalender, darunter Datum, Veranstaltungsort und die veröffentlichte Uhrzeit. Ausführliche Informationen, Hinweise zu Tickets und kurzfristige Änderungen finden Sie auf der offiziellen Seite der Veranstaltung.`,
        practical: `Prüfen Sie vor der Anreise${at} die Adresse und die Angaben zur Uhrzeit. Bei Veranstaltungen am Abend oder am Wochenende lohnt es sich auch, den Rückweg zu planen. Kurzfristige Programmänderungen finden Sie auf der offiziellen Veranstaltungsseite.`,
        faq: `Die Veranstaltung findet am ${when}${at} statt. Prüfen Sie Datum und Uhrzeit auf der offiziellen Website.`,
      },
      fr: {
        metaDesc: `${title} : ${when}${at}. Consultez le site officiel pour les dates et les détails à jour.`,
        about: `${title}${kind} ${when}${at}. Cette page réunit les informations de l’agenda local, dont la date, le lieu et l’heure de début lorsqu’elle est publiée. Pour les détails, la billetterie éventuelle et les changements de dernière minute, consultez le site officiel de l’événement.`,
        practical: `Avant votre déplacement${at}, vérifiez l’adresse du lieu et l’horaire indiqué. Pour une sortie en soirée ou le week-end, pensez aussi à vérifier les horaires du retour. Le site officiel de l’événement indique les éventuels changements de programme.`,
        faq: `L’événement a lieu ${when}${at}. Vérifiez la date et l’heure sur le site officiel.`,
      },
    })[locale],
  };
}

function detailPlace(...parts: string[]): string {
  const normalized = (part: string) => ` ${normalizeText(part).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  const result: string[] = [];
  for (const part of parts) {
    if (part && !result.some((previous) => normalized(previous).includes(normalized(part)))) result.push(part);
  }
  return result.join(', ');
}

function sortRelatedEvents(events: SiteEvent[]): SiteEvent[] {
  return [...events].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
}

export function relatedEvents(events: SiteEvent[], position: number): SiteEvent[] {
  if (position < 0) return events.slice(0, 10);
  const following = events.slice(position + 1, position + 11);
  return following.concat(events.slice(0, Math.min(position, 10 - following.length)));
}

export function renderEventDetailPage(params: {
  locale: Locale;
  event: SiteEvent;
  eventFactIndex?: EventFactIndex;
  /** Only for events still to come: nobody travels to a past one. */
  swissStops?: SwissStopIndex;
  comune: string;
  eventSlug: string;
  sameComuneEvents: SiteEvent[];
  relatedPosition?: number;
  dateStamp: string;
  distDir: string;
  detailHref: DetailHref;
  /** Metadata-only token used when the capped event title collides. */
  metaTitleDisambiguator?: string;
  /** Set for a permanent archive page; Event JSON-LD keeps the source dates and status. */
  isPast?: boolean;
  /**
   * Upcoming source test records outside the border cantons are noindex.
   * When enabled, the legacy Search Console demand gate also applies to
   * upcoming details. Every detail must still clear MIN_INDEXABLE_WORDS.
   * Details excluded here stay linked and keep their content-based ad slots.
   */
  demandIndexable?: boolean;
}): { urlPath: string; html: string; wordCount: number } {
  const {
    locale,
    event,
    eventFactIndex,
    swissStops,
    comune,
    eventSlug,
    sameComuneEvents,
    relatedPosition,
    dateStamp,
    distDir,
    detailHref,
    metaTitleDisambiguator = '',
    isPast = false,
    demandIndexable = true,
  } = params;
  // #3739: an unresolved canton must route to the canton-neutral bucket, not
  // silently mislabel the event as Ticino.
  const canton = (event.canton || UNRESOLVED_CANTON_KEY).toUpperCase();
  const title = localizedTitle(event, locale);
  const copy = copyFor(canton, locale);
  const dc = detailCopyFor(canton, locale);
  const canonicalPath = pathForEventDetail(locale, comune, eventSlug, canton);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  const comunePath = pathFor(locale, canton, comune);
  const routeLabel = eventDetailDisplayComune(event, comune, locale);
  const cantonLabel = cantonDisplayLabel(canton, locale);
  const locality = (comune === OTHER_EVENTS_COMUNE_KEY ? '' : cleanRenderableEventText(comune))
    || cleanRenderableEventText(event.placeName) || cleanRenderableEventText(event.address?.locality);
  const displayComune = locality || cantonLabel;
  const venue = eventVenue(event);
  const sameLocalityAsCanton = !!locality && LOCALES.some((language) =>
    normalizeText(locality) === normalizeText(cantonDisplayLabel(canton, language)));
  const distinctCanton = canton !== UNRESOLVED_CANTON_KEY && !sameLocalityAsCanton ? cantonLabel : '';
  const place = detailPlace(venue, locality, distinctCanton);
  const localityPhrase = locality ? cityAtPhrase(locality, locale) : '';
  const cantonPhrase = distinctCanton ? cantonPlacePhrase(distinctCanton, locale) : '';
  const locationPhrase = [localityPhrase, cantonPhrase].filter(Boolean).join(', ');
  const navigationPlace = comune === OTHER_EVENTS_COMUNE_KEY ? cantonLabel : displayComune;
  const navigationPhrase = comune === OTHER_EVENTS_COMUNE_KEY
    ? canton === UNRESOLVED_CANTON_KEY ? '' : cantonPlacePhrase(cantonLabel, locale)
    : cityAtPhrase(navigationPlace, locale);
  const navigationSuffix = navigationPhrase ? ` ${navigationPhrase}` : '';
  const navigationCopy = {
    it: ['Tutti gli eventi', 'Altri eventi', 'Dove trovo gli altri eventi?', 'Il calendario a cui rimanda questa pagina raccoglie gli altri appuntamenti della zona.'],
    en: ['All events', 'More events', 'Where can I find other events?', 'Follow the link to the calendar for other events in the area.'],
    de: ['Alle Veranstaltungen', 'Weitere Veranstaltungen', 'Wo finde ich weitere Veranstaltungen?', 'Im verlinkten Kalender finden Sie weitere Veranstaltungen aus der Umgebung.'],
    fr: ['Tous les événements', 'Autres événements', 'Où trouver d’autres événements ?', 'Le lien vers l’agenda permet de consulter les autres événements dans la région.'],
  }[locale];
  const allEventsLabel = canton === 'TI' ? dc.allInComune(navigationPlace) : navigationCopy[0] + navigationSuffix;
  const moreEventsLabel = canton === 'TI' ? dc.moreTitle(displayComune) : navigationCopy[1] + navigationSuffix;
  const faqQ2 = canton === 'TI' ? dc.faqQ2(navigationPlace) : navigationCopy[2];
  const faqA2 = canton === 'TI' ? dc.faqA2(navigationPlace) : navigationCopy[3];
  const when = humanDateRange(event.startDate, event.endDate, locale, true);
  const dateToken = eventDateToken(event.startDate, event.endDate, locale);
  const heading = eventDetailHeading(title, dateToken, displayComune);
  const time = event.startTime ? ` · ${esc(event.startTime)}` : '';
  const meaningfulCategory = meaningfulDetailCategory(event.category, locale);
  const visibleCategory = meaningfulCategory
    || (isGenericDetailCategory(event.category) ? CATEGORY_LABEL.altro[locale] : '');
  const detailText = canton === 'TI' ? undefined
    : nonTicinoDetailText(locale, title, when, event.startTime ? ` · ${event.startTime}` : '', place, locationPhrase, meaningfulCategory);
  const faqA1 = detailText?.faq ?? dc.faqA1(displayComune, when);
  const related = relatedPosition === undefined ? sortRelatedEvents(sameComuneEvents) : sameComuneEvents;
  const others = relatedEvents(related, isPast ? -1 : relatedPosition ?? related.findIndex((candidate) => candidate.id === event.id));
  const map = osmLink(event, routeLabel);
  const description = localizedDescription(event, locale);
  const facts = eventFactIndex
    ? eventFacts(event, eventFactIndex, { locale, detailHref: (candidate) => detailHref({ id: candidate.id } as SiteEvent) })
    : [];
  const factsHtml = renderEventFacts(facts, locale, displayComune);
  const practicalAddress = eventPracticalAddress(event);
  const visual = categoryVisual(event.category);
  // `imageUrl` only ever holds a mirrored site-relative path from the image
  // allowlist — see the same guard in `renderEventCard`/`mirroredEventImageObject`.
  // Non-allowlisted sources use the existing site-owned category placeholder.
  const heroImage = renderEventHero(event, locale, title, visibleCategory, when, displayComune, copy.generatedImageLabel);
  const inlineAdMarker = '<!-- EVENT_INLINE_AD -->';
  const eventSchemas = eventDetailLd(event, locale, canonicalUrl, dateStamp);
  // Markup may only state what the reader sees: separate dates are listed.
  const upcomingDates = eventSchemas.length > 1
    ? eventSchemas.map((schema) => humanDate(String(schema.startDate).slice(0, 10), locale)).join(' · ')
    : '';

  const body = `${EVENTS_STYLE_BLOCK}<div class="ev-wrap3" data-events-page="event_detail" data-events-path="${esc(canonicalPath)}" data-events-lifecycle="${isPast ? 'past' : 'active'}">
    <nav class="ev-crumb" aria-label="Breadcrumb">
      <a class="ev-lnk" href="/">${esc(HOME_LABEL[locale])}</a>
      <span class="mx-2">/</span>
      <a class="ev-lnk" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].breadcrumbLabel)}</a>
      <span class="mx-2">/</span>
      <a class="ev-lnk" href="${pathFor(locale, canton)}">${esc(copy.hubLabel)}</a>
      <span class="mx-2">/</span>
      <a class="ev-lnk" href="${comunePath}">${esc(displayComune)}</a>
      <span class="mx-2">/</span>
      <span>${esc(title)}</span>
    </nav>

    ${heroImage}

    <header class="ev-in ev-head" data-speakable>
      <div class="ev-head-top">
        ${visibleCategory ? `<span class="ev-tag ${TONE_CHIP_ATOM[visual.tone]}">${visual.emoji} ${esc(visibleCategory)}</span>` : ''}
        ${event.recurring ? `<span class="ev-tag2">${esc(dc.recurringLabel)}</span>` : ''}
        ${event.eventStatus ? `<span class="ev-tag2">${esc(EVENT_STATUS_LABEL[event.eventStatus][locale])}</span>` : ''}
      </div>
      <h1 class="ev-h1">${esc(heading)}</h1>
      <p class="ev-lede">${esc(detailText?.lede ?? dc.lede(when, time, venue, displayComune))}</p>
      ${renderEventProgramme(event, locale)}
      ${description ? `<p class="ev-p-sm3">${esc(description)}</p>` : ''}
    </header>

    ${isPast ? renderPastEventNotice(locale, sameComuneEvents.length > 0 ? comunePath : nationalIndexPath(locale)) : ''}

    ${renderEventsJourney(locale, canton, canonicalPath)}

    <dl class="ev-dl">
      ${renderMetric(dc.whenLabel, `${esc(when)}${time}`)}
      ${upcomingDates ? renderMetric(UPCOMING_DATES_LABEL[locale], upcomingDates) : ''}
      ${renderMetric(dc.whereLabel, esc(canton === 'TI' ? venue || displayComune : place || displayComune))}
      ${visibleCategory ? renderMetric(dc.catLabel, esc(visibleCategory)) : ''}
      ${renderMetric(dc.comuneLabel, esc(displayComune))}
      ${priceLine(event, dc)}
      ${addressLine(event, dc)}
    </dl>

    ${renderLocationCard(event, displayComune, dc, map, canton === 'TI' ? undefined : place)}

    <section class="ev-cta">
      <a class="${CTA_PRIMARY_CLASS}" href="${esc(eventReferralUrl(event.url, event))}" rel="noopener" target="_blank">${esc(dc.officialSite)} →</a>
      <a class="ev-btn2" href="${comunePath}">${esc(allEventsLabel)} →</a>
    </section>
    ${renderOpenAgendaAttribution(event, locale)}
    ${isEphemeralEvent(event) ? `<p class="ev-p-sm">${esc(copy.source)}: <a class="ev-lnk" href="${esc(eventReferralUrl(event.url, event))}" rel="noopener" target="_blank">${esc(eventSourceRecord(event.sourceKey).label)}</a></p>` : ''}

    <section class="ev-copy">
      <h2 class="ev-h2b">${esc(dc.aboutTitle)}</h2>
      <p class="ev-lede">${esc(detailText?.about ?? dc.about(title, displayComune, `${when}${event.startTime ? ` (${event.startTime})` : ''}`, meaningfulCategory, venue))}</p>
    ${factsHtml}
    </section>

    ${inlineAdMarker}

    <section class="ev-panel">
      <h2 class="ev-h2">${esc(dc.practicalTitle)}</h2>
      ${practicalAddress ? `<p class="ev-p-sm3">${esc(practicalAddress)}</p>` : ''}
      ${swissStops ? renderEventArrival(eventArrival(event, swissStops), locale) : ''}
      <p class="ev-p-sm3">${esc(detailText?.practical ?? dc.practical(displayComune))}</p>
    </section>

    ${renderCrosslinks(locale)}

    ${renderFaq(
      [
        { q: dc.faqQ1(title), a: faqA1 },
        { q: faqQ2, a: faqA2 },
      ],
      copy.faqTitle,
    )}
    ${
      others.length > 0
        ? `<section class="mt-8">
      <h2 class="ev-h2b">${esc(moreEventsLabel)}</h2>
      <div class="mt-4">${renderEventList(others, locale, detailHref)}</div>
    </section>`
        : ''
    }

  </div>`;

  const eventLdScript = eventSchemas.length > 0
    ? inlineScriptJson(eventSchemas.length === 1 ? eventSchemas[0] : eventSchemas)
    : '';
  // Image licensing metadata belongs to each page occurrence independently of
  // Event rich-result eligibility. Keep it as a standalone ImageObject when
  // the Event node is suppressed.
  const imageSchema = eventSchemas.length > 0
    ? null
    : mirroredEventImageObject(event) ?? catalogImageObjectLd(event.category, locale);
  const imageLdScript = imageSchema
    ? inlineScriptJson({ '@context': 'https://schema.org', ...imageSchema })
    : '';
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: NATIONAL_COPY[locale].breadcrumbLabel, item: `${BASE_URL}${nationalIndexPath(locale)}` },
      { '@type': 'ListItem', position: 3, name: copy.hubLabel, item: `${BASE_URL}${pathFor(locale, canton)}` },
      { '@type': 'ListItem', position: 4, name: displayComune, item: `${BASE_URL}${comunePath}` },
      { '@type': 'ListItem', position: 5, name: title, item: canonicalUrl },
    ],
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      { '@type': 'Question', name: dc.faqQ1(title), acceptedAnswer: { '@type': 'Answer', text: faqA1 } },
      { '@type': 'Question', name: faqQ2, acceptedAnswer: { '@type': 'Answer', text: faqA2 } },
    ],
  });

  const wordCount = countHtmlBodyWords(body);
  // Historical details are intentionally recoverable even when their source
  // description is short: the archive template still carries the event's
  // date, place, source link, practical context and related navigation. It
  // must still clear the global content floor, just like a live detail, so a
  // genuinely thin archive record never enters the index.
  const indexable = wordCount >= MIN_INDEXABLE_WORDS;
  const inlineAd = indexable
    ? `<section class="ev-ad" aria-label="${esc(dc.adLabel)}" data-ad-placement="event-detail-inline">
      <p class="ev-ad-label">${esc(dc.adLabel)}</p>
      ${adSlotHtml('ARTICLE_INLINE_MOBILE')}
    </section>`
    : '';
  const bodyWithAds = body.replace(inlineAdMarker, inlineAd);
  const bodyHtml = `${bodyWithAds}${endOfContentMultiplexHtml({ indexable, contentHtml: bodyWithAds })}`;
  const html = withDatesTheTextCarries(buildSeoPageHtml({
    includeTwitterCard: true,
    locale,
    title: dc.metaTitle(title, routeLabel, dateToken, metaTitleDisambiguator),
    description: eventFactIndex
      ? buildEventFactMetaDescription({
        locale,
        title,
        startDate: event.startDate,
        endDate: event.endDate,
        comune: displayComune,
        place: [place, displayComune].filter(Boolean).join(', '),
        description,
        fallback: detailText?.metaDesc ?? dc.metaDesc(title, displayComune, when),
      }, facts)
      : detailText?.metaDesc ?? dc.metaDesc(title, displayComune, when),
    canonicalUrl,
    hreflangHtml: buildEventAlternates(canton, comune, eventSlug),
    robots: indexable && demandIndexable ? 'index,follow' : 'noindex,follow',
    ogLocale: LOCALE_OG[locale],
    ...(eventFacebookPreviewMeta([event], locale) ?? {}),
    bodyHtml,
    jsonLdScripts: [
      ...(eventLdScript ? [eventLdScript] : []),
      ...(imageLdScript ? [imageLdScript] : []),
      breadcrumbLd,
      faqLd,
    ],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
    distDir,
  }), eventSchemas, eventLdScript);
  const declaredHtml = indexable && demandIndexable
    ? html
    : html.replace('</head>', ` ${EVENT_DETAIL_NOINDEX_TARGET_MARKER}\n </head>`);
  return { urlPath: canonicalPath, html: declaredHtml, wordCount };
}

// ── Time-window digests (weekend / this week) ───────────────────────────────
// Lightweight "what's on" roundup pages, refreshed daily with the crawler. They
// satisfy the issue's "eventi nel weekend" digest ask as fully-controlled SEO
// surfaces (no blog-monolith dependency) and feed the same Event JSON-LD.

interface DigestDef {
  key: string;
  slug: Record<Locale, string>;
  filter: (events: SiteEvent[], ctx: { todayIso: string }) => SiteEvent[];
  copy: Record<Locale, { title: string; h1: string; lede: string; desc: string; faqQ: string; faqA: string }>;
}

// `overlapsWindow` + `weekendWindow` now live in scripts/lib/events-utils.mjs so
// the SSG plugin, the FB digest poster and the weekly digest article generator
// share one definition (AGENTS.md §6 — duplicated date math caused the prior
// Sat/Sun weekend regression; one source of truth makes that drift impossible).

export const DIGESTS: DigestDef[] = [
  {
    key: 'weekend',
    slug: EVENTS_DIGEST_SLUGS.weekend,
    filter: (events, { todayIso }) => {
      const { start, end } = weekendWindow(todayIso);
      return events.filter((e) => overlapsWindow(e, start, end));
    },
    copy: {
      it: {
        title: 'Cosa fare questo weekend in Ticino: eventi sabato e domenica',
        h1: 'Eventi questo weekend in Ticino',
        lede: 'Concerti, mostre, feste e appuntamenti di sabato e domenica in tutto il Ticino, aggiornati ogni giorno.',
        desc: 'Cosa fare questo weekend in Ticino: tutti gli eventi di sabato e domenica (concerti, mostre, feste) con data, orario, luogo e comune.',
        faqQ: 'Quali eventi ci sono questo weekend in Ticino?',
        faqA: 'Questa pagina raccoglie gli eventi di sabato e domenica in tutto il Ticino, aggiornati ogni giorno dalle agende ufficiali. Filtra per comune dalle schede collegate.',
      },
      en: {
        title: 'What to do this weekend in Ticino: Saturday & Sunday events',
        h1: 'Events this weekend in Ticino',
        lede: 'Concerts, exhibitions, festivals and happenings across Ticino this Saturday and Sunday, refreshed daily.',
        desc: 'What to do this weekend in Ticino: every Saturday and Sunday event (concerts, exhibitions, festivals) with date, time, venue and municipality.',
        faqQ: 'What events are on this weekend in Ticino?',
        faqA: 'This page gathers Saturday and Sunday events across Ticino, refreshed daily from the official agendas. Filter by municipality via the linked profiles.',
      },
      de: {
        title: 'Was am Wochenende im Tessin los ist: Veranstaltungen Sa & So',
        h1: 'Veranstaltungen am Wochenende im Tessin',
        lede: 'Konzerte, Ausstellungen, Feste und Anlässe am Samstag und Sonntag im ganzen Tessin, täglich aktualisiert.',
        desc: 'Was am Wochenende im Tessin los ist: alle Anlässe von Samstag und Sonntag (Konzerte, Ausstellungen, Feste) mit Datum, Zeit, Ort und Gemeinde.',
        faqQ: 'Welche Veranstaltungen gibt es am Wochenende im Tessin?',
        faqA: 'Diese Seite sammelt die Anlässe von Samstag und Sonntag im Tessin, täglich aus den offiziellen Agenden aktualisiert. Nach Gemeinde über die verlinkten Profile filtern.',
      },
      fr: {
        title: 'Que faire ce week-end au Tessin: événements samedi & dimanche',
        h1: 'Événements ce week-end au Tessin',
        lede: 'Concerts, expositions, fêtes et rendez-vous du samedi et dimanche dans tout le Tessin, mis à jour chaque jour.',
        desc: 'Que faire ce week-end au Tessin: tous les événements du samedi et dimanche (concerts, expositions, fêtes) avec date, horaire, lieu et commune.',
        faqQ: 'Quels événements ont lieu ce week-end au Tessin?',
        faqA: 'Cette page rassemble les événements du samedi et dimanche au Tessin, mis à jour chaque jour depuis les agendas officiels. Filtrez par commune via les fiches liées.',
      },
    },
  },
  {
    key: 'week',
    slug: EVENTS_DIGEST_SLUGS.week,
    filter: (events, { todayIso }) => {
      const { start, end } = weekWindow(todayIso);
      return events.filter((e) => overlapsWindow(e, start, end));
    },
    copy: {
      it: {
        title: 'Eventi questa settimana in Ticino: agenda dei prossimi 7 giorni',
        h1: 'Eventi questa settimana in Ticino',
        lede: 'Tutti gli appuntamenti dei prossimi 7 giorni in Ticino: concerti, mostre, feste e incontri, aggiornati ogni giorno.',
        desc: 'Eventi questa settimana in Ticino: agenda dei prossimi 7 giorni con concerti, mostre, feste e appuntamenti per comune.',
        faqQ: 'Quali eventi ci sono questa settimana in Ticino?',
        faqA: 'Questa pagina elenca gli eventi dei prossimi 7 giorni in tutto il Ticino, aggiornati ogni giorno dalle agende ufficiali.',
      },
      en: {
        title: 'Events this week in Ticino: the next 7 days agenda',
        h1: 'Events this week in Ticino',
        lede: 'Everything on over the next 7 days in Ticino: concerts, exhibitions, festivals and meet-ups, refreshed daily.',
        desc: 'Events this week in Ticino: the next 7 days agenda with concerts, exhibitions, festivals and happenings by municipality.',
        faqQ: 'What events are on this week in Ticino?',
        faqA: 'This page lists events over the next 7 days across Ticino, refreshed daily from the official agendas.',
      },
      de: {
        title: 'Veranstaltungen diese Woche im Tessin: Agenda der nächsten 7 Tage',
        h1: 'Veranstaltungen diese Woche im Tessin',
        lede: 'Alle Anlässe der nächsten 7 Tage im Tessin: Konzerte, Ausstellungen, Feste und Treffen, täglich aktualisiert.',
        desc: 'Veranstaltungen diese Woche im Tessin: Agenda der nächsten 7 Tage mit Konzerten, Ausstellungen, Festen und Anlässen nach Gemeinde.',
        faqQ: 'Welche Veranstaltungen gibt es diese Woche im Tessin?',
        faqA: 'Diese Seite listet die Anlässe der nächsten 7 Tage im Tessin, täglich aus den offiziellen Agenden aktualisiert.',
      },
      fr: {
        title: 'Événements cette semaine au Tessin: agenda des 7 prochains jours',
        h1: 'Événements cette semaine au Tessin',
        lede: 'Tous les rendez-vous des 7 prochains jours au Tessin: concerts, expositions, fêtes et rencontres, mis à jour chaque jour.',
        desc: 'Événements cette semaine au Tessin: agenda des 7 prochains jours avec concerts, expositions, fêtes et rendez-vous par commune.',
        faqQ: 'Quels événements ont lieu cette semaine au Tessin?',
        faqA: 'Cette page liste les événements des 7 prochains jours au Tessin, mis à jour chaque jour depuis les agendas officiels.',
      },
    },
  },
];

function pathForDigest(locale: Locale, canton: string, slug: Record<Locale, string>): string {
  return `${basePathFor(canton)[locale]}/${slug[locale]}/`;
}

function buildDigestAlternates(canton: string, slug: Record<Locale, string>): string {
  return LOCALES.map((locale) => ` <link rel="alternate" hreflang="${locale}" href="${BASE_URL}${pathForDigest(locale, canton, slug)}">`)
    .concat(` <link rel="alternate" hreflang="x-default" href="${BASE_URL}${pathForDigest('it', canton, slug)}">`)
    .join('\n');
}

/** Hub nav linking the digest pages — keeps them BFS-reachable (hub → digest). */
function renderDigestNav(locale: Locale, canton: string): string {
  const links = DIGESTS.map(
    (d) =>
      `<a class="rounded-md border border-edge bg-surface-raised p-4 text-sm font-semibold text-heading shadow-stripe-sm transition-colors hover:border-accent-border hover:text-accent" href="${pathForDigest(locale, canton, d.slug)}">${esc(digestCopyFor(d, canton, locale).h1)}</a>`,
  ).join('');
  return `<section class="mt-6 grid gap-3 sm:grid-cols-2">${links}</section>`;
}

export function renderDigestPage(params: {
  def: DigestDef;
  locale: Locale;
  canton: string;
  events: SiteEvent[];
  dateStamp: string;
  distDir: string;
  detailHref?: DetailHref;
}): { urlPath: string; html: string; wordCount: number } {
  const { def, locale, canton, events, dateStamp, distDir, detailHref } = params;
  const copy = copyFor(canton, locale);
  const dc = digestCopyFor(def, canton, locale);
  const canonicalPath = pathForDigest(locale, canton, def.slug);
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  // Was 60 — see the `upcoming` cap above for why this was raised (same
  // audit:max-bfs-depth orphan-tail fix).
  const list = visibleEventsWithMarkupPriority(events, dateStamp, 100);
  const byComune = groupByComune(events) as Map<string, SiteEvent[]>;

  const comuneGrid = [...byComune.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(
      ([comune, l]) =>
        `<a class="rounded-md border border-edge bg-surface p-4 shadow-stripe-sm transition-colors hover:border-accent-border" href="${pathFor(locale, canton, comune)}"><span class="block text-sm font-semibold text-heading">${esc(comune)}</span><span class="mt-1 block text-xs text-muted">${esc(copy.eventsCount(l.length))}</span></a>`,
    )
    .join('');

  const body = `${EVENTS_STYLE_BLOCK}<div class="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8" data-events-page="events_digest" data-events-path="${esc(canonicalPath)}" data-events-lifecycle="active">
    <nav class="mb-4 text-sm text-muted" aria-label="Breadcrumb">
      <a class="text-link hover:text-link-hover" href="/">${esc(HOME_LABEL[locale])}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].breadcrumbLabel)}</a>
      <span class="mx-2">/</span>
      <a class="text-link hover:text-link-hover" href="${pathFor(locale, canton)}">${esc(copy.hubLabel)}</a>
      <span class="mx-2">/</span>
      <span>${esc(dc.h1)}</span>
    </nav>

    <header class="ev-in rounded-md border border-edge bg-surface p-5 shadow-stripe-sm sm:p-7" data-speakable>
      <h1 class="max-w-4xl font-display text-3xl font-bold leading-tight text-heading sm:text-4xl">${esc(dc.h1)}</h1>
      <p class="mt-3 max-w-3xl text-base leading-7 text-body">${esc(dc.lede)}</p>
      <p class="mt-3 text-sm text-muted">${renderSourceAttribution(events, copy, dateStamp)}</p>
    </header>

    ${renderEventsJourney(locale, canton, canonicalPath)}

    <dl class="mt-5 grid gap-3 sm:grid-cols-3">
      ${renderMetric(copy.statEvents, String(events.length))}
      ${renderMetric(copy.statComuni, String(byComune.size))}
      ${renderMetric(copy.statCategories, String(distinctCategories(events)))}
    </dl>

    <section class="mt-8 ev-featured">
      <h2 class="font-display text-2xl font-bold text-heading">${esc(dc.h1)}</h2>
      <div class="mt-4">${renderEventList(list, locale, detailHref, { infeedAd: true })}</div>
    </section>

    ${
      comuneGrid
        ? `<section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm"><h2 class="font-display text-2xl font-bold text-heading">${esc(copy.byComune)}</h2><div class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">${comuneGrid}</div></section>`
        : ''
    }

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <a class="inline-flex items-center gap-2 text-sm font-semibold text-link hover:text-link-hover" href="${pathFor(locale, canton)}">${esc(copy.allEvents)} →</a>
    </section>

    ${renderCrosslinks(locale)}

    ${renderFaq([{ q: dc.faqQ, a: dc.faqA }], copy.faqTitle)}

    <section class="mt-8 rounded-md border border-edge bg-surface p-5 shadow-stripe-sm">
      <h2 class="font-display text-xl font-bold text-heading">${esc(copy.methodologyTitle)}</h2>
      <p class="mt-3 max-w-3xl text-sm leading-6 text-body">${esc(copy.methodology)}</p>
    </section>
  </div>`;

  const itemListLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: dc.title,
    numberOfItems: events.length,
    itemListElement: markupEligibleEvents(list, dateStamp).map((event, i) => eventListItemLd(event, locale, i + 1, detailHref)),
  });
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: localeHomeUrl(locale, BASE_URL) },
      { '@type': 'ListItem', position: 2, name: NATIONAL_COPY[locale].breadcrumbLabel, item: `${BASE_URL}${nationalIndexPath(locale)}` },
      { '@type': 'ListItem', position: 3, name: copy.hubLabel, item: `${BASE_URL}${pathFor(locale, canton)}` },
      { '@type': 'ListItem', position: 4, name: dc.h1, item: canonicalUrl },
    ],
  });
  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [{ '@type': 'Question', name: dc.faqQ, acceptedAnswer: { '@type': 'Answer', text: dc.faqA } }],
  });

  const wordCount = countHtmlBodyWords(body);
  const indexable = events.length > 0 && wordCount >= MIN_INDEXABLE_WORDS;
  const contentHtml = injectEventListingAd(body, locale, indexable);
  const bodyHtml = `${contentHtml}${endOfContentMultiplexHtml({ indexable, contentHtml })}`;
  const html = buildSeoPageHtml({
    includeTwitterCard: true,
    locale,
    title: dc.title,
    description: dc.desc,
    canonicalUrl,
    hreflangHtml: buildDigestAlternates(canton, def.slug),
    // A digest is only worth indexing when it actually lists events: the static
    // chrome (lede + methodology + FAQ) alone always clears MIN_INDEXABLE_WORDS,
    // so an EMPTY window must be gated on events.length, not the body word count
    // (else a "no events this weekend" page gets indexed + sitemapped).
    robots: indexable ? 'index,follow' : 'noindex,follow',
    ogLocale: LOCALE_OG[locale],
    ...(eventFacebookPreviewMeta(list, locale) ?? {}),
    bodyHtml,
    jsonLdScripts: [itemListLd, breadcrumbLd, faqLd],
    hubChrome: { hubKey: 'vita', activeSubTab: 'places' },
    distDir,
  });
  return { urlPath: canonicalPath, html, wordCount };
}

type EventSitemapCanton = {
  canton: string;
  comuni: string[];
  digests: DigestDef[];
  hasOtherEvents?: boolean;
  ladders?: Array<{ comune: string | undefined; pages: number[] }>;
};

type EventSitemapDetail = EventDetailKey & { imageUrl?: string; contentChangedAt?: string };

function eventSitemapHubGroups(perCanton: readonly EventSitemapCanton[]): string[] {
  // National index hub (issue #3645, F3) — always included: this function
  // only runs when the plugin's own `all.length === 0` early-return in
  // `closeBundle()` already let execution through, at which point the
  // Swiss-wide index page is always emitted too (see the `renderEventsIndexPage`
  // loop there), so it always belongs in the sitemap.
  const entries: string[] = [nationalIndexSitemapUrl()];
  if (perCanton.some(({ canton }) => canton === 'TI')) {
    for (const festival of TICINO_FESTIVAL_LANDINGS) {
      entries.push(localeUrlBlocks((locale) => ticinoFestivalPath(locale, festival), '    <changefreq>monthly</changefreq>'));
    }
  }
  for (const { canton, comuni, digests, hasOtherEvents, ladders } of perCanton) {
    // Hub
    entries.push(sitemapUrl(canton, undefined, '0.7'));
    // Time-window digests (only the indexable ones)
    for (const d of digests) entries.push(digestSitemapUrl(canton, d.slug));
    for (const comune of comuni) entries.push(sitemapUrl(canton, comune, '0.5'));
    // "Other events" bucket page (comune-less events, see renderOtherEventsPage)
    if (hasOtherEvents) entries.push(sitemapUrl(canton, OTHER_EVENTS_COMUNE_KEY, '0.5'));
    // Overflow ladder pages of the buckets that have one (page 1 IS the bucket
    // page already pushed above, so the ladder starts at 2).
    for (const { comune, pages } of ladders ?? []) {
      for (const page of pages) entries.push(ladderSitemapUrl(canton, comune, page));
    }
  }
  return entries;
}

function eventSitemapDetailGroup(entry: EventSitemapDetail): string {
  return eventDetailSitemapUrl(entry.canton, entry.comune, entry.slug, entry.imageUrl, undefined, entry.contentChangedAt);
}

function eventUrlset(entries: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${entries.join('\n')}\n</urlset>\n`;
}

/** Unsharded reference for the event sitemap's URL and metadata coverage. */
export function buildSitemap(
  perCanton: readonly EventSitemapCanton[],
  detailEntries: readonly EventSitemapDetail[] = [],
): string {
  return dedupeUrlsetXmlByLoc(eventUrlset([...eventSitemapHubGroups(perCanton), ...detailEntries.map(eventSitemapDetailGroup)]));
}

/**
 * The December 2026 live sitemap already listed more than 33,000 URLs. Each
 * locale has its own <url> entry. Reserve the main cohort for hubs, ladders
 * and border-canton details, and cap each continuation at 39,000 URLs.
 */
export function buildEventSitemaps(
  perCanton: readonly EventSitemapCanton[],
  detailEntries: readonly EventSitemapDetail[] = [],
): Map<string, string> {
  const cohorts = new Map([[EVENT_SITEMAP_STEM, eventSitemapHubGroups(perCanton)]]);
  for (const detail of detailEntries) {
    // URL aliases (e.g. BS and BL) share the same cohort by construction.
    const cantonSlug = basePathFor(detail.canton).it.split('/').at(-1);
    const stem = BORDER_EVENT_CANTONS.has(detail.canton.toUpperCase()) || !cantonSlug
      ? EVENT_SITEMAP_STEM
      : `${EVENT_SITEMAP_STEM}-${cantonSlug}`;
    let groups = cohorts.get(stem);
    if (!groups) {
      groups = [];
      cohorts.set(stem, groups);
    }
    groups.push(eventSitemapDetailGroup(detail));
  }

  const files = new Map<string, string>();
  const seenLocs = new Set<string>();
  const envelopeBytes = Buffer.byteLength(eventUrlset([]));
  const maxXmlBytes = 50 * 1024 * 1024;
  for (const [stem, groups] of cohorts) {
    let part = 1;
    let shard: string[] = [];
    let count = 0;
    let bytes = envelopeBytes;
    const flush = () => {
      files.set(`${stem}${part === 1 ? '' : `-${part}`}.xml`, eventUrlset(shard));
      part += 1;
      shard = [];
      count = 0;
      bytes = envelopeBytes;
    };

    for (const group of groups) {
      const before = seenLocs.size;
      const uniqueGroup = dedupeUrlsetXmlByLoc(group, seenLocs).trimEnd();
      const groupCount = seenLocs.size - before;
      if (groupCount === 0) continue;
      const groupBytes = Buffer.byteLength(uniqueGroup) + 1;
      if (count + groupCount > SITEMAP_SHARD_CAP || bytes + groupBytes > maxXmlBytes) flush();
      shard.push(uniqueGroup);
      count += groupCount;
      bytes += groupBytes;
    }
    if (shard.length > 0) flush();
  }
  return files;
}

/**
 * Sitemap for indexable archived event details and the first archive page.
 * An event date is not the page's modification date: lastmod is emitted only
 * from the recorded change of the content (`contentChangedAt`).
 */
export function buildHistoricalSitemap(
  historicalEntries: ReadonlyArray<{ canton: string; comune: string; slug: string; imageUrl?: string; event?: Pick<SiteEvent, 'endDate' | 'startDate' | 'contentChangedAt'> }>,
  historicalArchivePageCount = 0,
  /**
   * Low-yield rule (F8b). Absent = every detail is listed in all four locales
   * (the pre-F8b output, used by the unit tests). Present = a detail is listed
   * only in the languages whose own URL has a GSC impression, a first listing
   * < 30 days ago, or an event that ended < 7 days ago. The archive pages
   * (page 1 of the hub) are structural entry points and are always listed.
   */
  lowYield?: {
    readonly rule: LowYieldSitemapRule;
    readonly nowMs: number;
    /**
     * Known former URLs of a detail page, keyed by its current path (the
     * slug-migration and `previousRoutes` bridges the build already emits). An
     * impression on one of them keeps the current URL listed.
     */
    readonly legacyPaths?: ReadonlyMap<string, readonly string[]>;
  },
): string {
  const entries: string[] = [];
  // Only page 1 of the archive is advertised (P1 noindex plan,
  // paginationIndexPolicy); page 2+ is reached through its pager.
  for (let page = 1; page <= historicalArchivePageCount; page += 1) {
    if (isPaginationSitemapEligible(page)) entries.push(historicalEventsArchiveSitemapUrl(page));
  }
  for (const entry of historicalEntries) {
    if (!lowYield) {
      entries.push(eventDetailSitemapUrl(entry.canton, entry.comune, entry.slug, entry.imageUrl, undefined, entry.event?.contentChangedAt));
      continue;
    }
    const kept = lowYieldSitemapLocales(
      LOCALES,
      (locale) => {
        const current = pathForEventDetail(locale, entry.comune, entry.slug, entry.canton);
        return [current, ...(lowYield.legacyPaths?.get(current) ?? [])];
      },
      lowYield.rule,
      { changedAtMs: lowYieldEventEndedMs(entry.event), windowDays: LOW_YIELD_SITEMAP_EVENT_ENDED_DAYS },
    );
    if (kept.length > 0) entries.push(eventDetailSitemapUrl(entry.canton, entry.comune, entry.slug, entry.imageUrl, kept, entry.event?.contentChangedAt));
  }
  return dedupeUrlsetXmlByLoc(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${entries.join('\n')}\n</urlset>\n`);
}

/**
 * One `<url>` per locale, each annotated with the whole group.
 *
 * Google only honours sitemap hreflang when every alternate is itself a listed
 * `<loc>` pointing back, so `sanitizeSitemapHreflangReciprocity` stripped the
 * annotations of the IT-only blocks this file used to hold. Nothing announced
 * the EN/DE/FR URLs at all: 698 upcoming events with Search Console impressions
 * were in no sitemap (SEO audit 2026-10-31). Listing the four locales is the
 * pattern of the other multilingual families (#3499, #5110).
 */
function localeUrlBlocks(pathOf: (locale: Locale) => string, tags: string, keptLocales: readonly Locale[] = LOCALES): string {
  // A group that lost languages (low-yield rule) annotates only the kept ones,
  // so it stays reciprocal; the full group is byte-identical to before.
  const alternates = keptLocales.length === LOCALES.length
    ? LOCALES.map((locale) => `    <xhtml:link rel="alternate" hreflang="${locale}" href="${BASE_URL}${pathOf(locale)}" />`)
      .concat(`    <xhtml:link rel="alternate" hreflang="x-default" href="${BASE_URL}${pathOf('it')}" />`)
      .join('\n')
    : lowYieldSitemapAlternates(keptLocales, (locale) => `${BASE_URL}${pathOf(locale)}`, { xDefaultLocale: 'it' })
      .replace(/"\/>/g, '" />');
  return keptLocales
    .map((locale) => `  <url>\n    <loc>${BASE_URL}${pathOf(locale)}</loc>\n${alternates ? `${alternates}\n` : ''}${tags}\n  </url>`)
    .join('\n');
}

function historicalEventsArchiveSitemapUrl(page: number): string {
  return localeUrlBlocks((locale) => historicalEventsArchivePath(locale, page), '    <changefreq>weekly</changefreq>\n    <priority>0.5</priority>');
}

function eventDetailSitemapUrl(canton: string, comune: string, slug: string, imageUrl?: string, keptLocales?: readonly Locale[], contentChangedAt?: string): string {
  // Only a recorded change of the page is a lastmod; without one the tag stays absent.
  const lastmod = /^\d{4}-\d{2}-\d{2}$/.test(contentChangedAt ?? '') ? `    <lastmod>${contentChangedAt}</lastmod>\n` : '';
  const image = imageUrl && (imageUrl.startsWith('/images/events/library/') || imageUrl.startsWith('/images/events/openagenda-'))
    ? `    <image:image><image:loc>${BASE_URL}${imageUrl}</image:loc></image:image>\n`
    : '';
  return localeUrlBlocks((locale) => pathForEventDetail(locale, comune, slug, canton), `${lastmod}${image}    <changefreq>weekly</changefreq>\n    <priority>0.4</priority>`, keptLocales);
}

function digestSitemapUrl(canton: string, slug: Record<Locale, string>): string {
  return localeUrlBlocks((locale) => pathForDigest(locale, canton, slug), '    <changefreq>daily</changefreq>\n    <priority>0.6</priority>');
}

// Overflow ladder page (`<bucket>/page-N/`, issue #7329). Sitemapped like any
// other indexable surface: it is the only inbound link of the rows past
// `OVERFLOW_ROWS_PER_PAGE`, so leaving it out would hide exactly the rows it
// exists to carry. Priority 0.4: below the 0.5 bucket page it continues.
function ladderSitemapUrl(canton: string, comune: string | undefined, page: number): string {
  return localeUrlBlocks((locale) => overflowLadderPath(locale, canton, comune, page), '    <changefreq>daily</changefreq>\n    <priority>0.4</priority>');
}

function sitemapUrl(canton: string, comune: string | undefined, priority: string): string {
  return localeUrlBlocks((locale) => pathFor(locale, canton, comune), `    <changefreq>daily</changefreq>\n    <priority>${priority}</priority>`);
}

// Priority 0.8: higher than a per-canton hub (0.7) — this is the single
// entry point one hop above all of them (issue #3645, F3).
function nationalIndexSitemapUrl(): string {
  return localeUrlBlocks((locale) => nationalIndexPath(locale), '    <changefreq>daily</changefreq>\n    <priority>0.8</priority>');
}

// Per-locale hub index files to patch with an inbound link to the events hub,
// so every locale's events hub is BFS-reachable from `/` (not only IT). Each
// locale gets its section landing + its border-municipality hub.
const INBOUND_HUBS: Record<Locale, string[]> = {
  it: ['vivere-in-ticino/index.html', 'vivere-in-ticino/comuni-di-frontiera/index.html'],
  en: ['en/living-in-ticino/index.html', 'en/living-in-ticino/border-municipalities/index.html'],
  de: ['de/leben-im-tessin/index.html', 'de/leben-im-tessin/grenzgemeinden/index.html'],
  fr: ['fr/vivre-au-tessin/index.html', 'fr/vivre-au-tessin/communes-frontiere/index.html'],
};

// Archive links start at each localized home as well as the existing event
// hubs. Keeping the hub list separate avoids adding a second events-hub link
// to the homepages while still bringing archived details within four BFS hops.
const HISTORICAL_ARCHIVE_INBOUND_PAGES: Record<Locale, string[]> = {
  it: ['index.html', ...INBOUND_HUBS.it],
  en: ['en/index.html', ...INBOUND_HUBS.en],
  de: ['de/index.html', ...INBOUND_HUBS.de],
  fr: ['fr/index.html', ...INBOUND_HUBS.fr],
};

/** Inject a localized "Eventi in Ticino" inbound link into an existing hub page
 * so the events hub for `locale` is reachable by BFS from `/` (depth ≤ 2).
 * Idempotent; silently skips a hub that doesn't exist or lacks an injection
 * point. Returns true when the link was injected. */
function patchInboundLink(distDir: string, relIndex: string, locale: Locale): boolean {
  const file = path.join(distDir, relIndex);
  if (!fs.existsSync(file)) return false;
  let html = fs.readFileSync(file, 'utf-8');
  if (html.includes('data-events-hub-link="1"')) return true;
  const copy = COPY[locale];
  const block = `<section data-events-hub-link="1" class="my-8 rounded-md border border-edge bg-surface p-5">
    <h2 class="text-2xl font-bold text-heading">${esc(copy.hubH1)}</h2>
    <p class="mt-2 max-w-3xl text-sm leading-6 text-body">${esc(copy.hubLede)}</p>
    <a class="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-link hover:text-link-hover" href="${pathFor(locale, 'TI')}">${esc(copy.allEvents)} →</a>
    <a class="mt-3 ml-4 inline-flex items-center gap-2 text-sm font-semibold text-link hover:text-link-hover" href="${nationalIndexPath(locale)}">${esc(NATIONAL_COPY[locale].breadcrumbLabel)} →</a>
  </section>`;
  if (html.includes('</main>')) {
    html = html.replace('</main>', `${block}</main>`);
  } else if (html.includes('</article>')) {
    html = html.replace('</article>', `${block}</article>`);
  } else {
    return false;
  }
  fs.writeFileSync(file, html, 'utf-8');
  return true;
}

/** Add a direct, localized entry to the historical event archive on an
 * already reachable page, including each localized homepage. The archive
 * pages then link directly to historical details, keeping those details
 * within four BFS hops of `/`. */
export function patchHistoricalEventsArchiveLink(
  distDir: string,
  relIndex: string,
  locale: Locale,
  archivePath: string | null,
): boolean {
  const file = path.join(distDir, relIndex);
  if (!fs.existsSync(file)) return false;
  const original = fs.readFileSync(file, 'utf-8');
  const marker = 'data-events-history-archive-link="1"';
  const archiveBlockRe = /<section\b[^>]*data-events-history-archive-link="1"[\s\S]*?<\/section>/g;
  if (!archivePath) {
    const withoutArchive = original.replace(archiveBlockRe, '');
    if (withoutArchive === original) return false;
    fs.writeFileSync(file, withoutArchive, 'utf-8');
    return true;
  }
  const existingBlock = original.match(archiveBlockRe)?.[0];
  if (existingBlock?.includes(`href="${archivePath}"`)) return true;

  const copy = HISTORICAL_ARCHIVE_COPY[locale];
  const block = `<section data-events-history-archive-link="1" class="my-8 rounded-md border border-edge bg-surface p-5">
    <h2 class="text-xl font-bold text-heading">${esc(copy.title)}</h2>
    <p class="mt-2 max-w-3xl text-sm leading-6 text-body">${esc(copy.description)}</p>
    <a class="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-link hover:text-link-hover" href="${archivePath}">${esc(copy.title)} →</a>
  </section>`;
  const withoutOldArchive = original.replace(archiveBlockRe, '');
  let updated: string;
  if (withoutOldArchive.includes('</main>')) {
    updated = withoutOldArchive.replace('</main>', `${block}</main>`);
  } else if (withoutOldArchive.includes('</article>')) {
    updated = withoutOldArchive.replace('</article>', `${block}</article>`);
  } else {
    return false;
  }
  fs.writeFileSync(file, updated, 'utf-8');
  return true;
}

/**
 * Assign a stable, collision-free detail slug to every event in `list`
 * (already scoped to one canton+comune peer group). `slugifyEvent(ev)` is
 * the base; ties (same title+date) are broken with an incrementing suffix
 * (`-2`, `-3`, ...), passed through `reserveLadderShape()` so the tie-breaker
 * cannot land on the reserved `page-N` ladder shape, in list order. `list` must already be
 * deterministically ordered on ties — both `upcomingEvents` and
 * `allEndedEvents` (scripts/lib/events-retention.mjs) sort ties on
 * `.title` then `.id`, so two colliding events always land in the same
 * relative order regardless of crawl/dataset insertion order or which of
 * the two functions produced `list`.
 *
 * `reservedBaseSlugs` marks base slugs already claimed by a sibling OUTSIDE
 * `list` — used so a "recently ended" bridge-page slug can never silently
 * reuse a base slug that is still the CURRENT live/indexed slug for a
 * same-title+date sibling in the same comune (issue #3700: a multi-day
 * event sharing the exact title+startDate as one that already ended keeps
 * its live bare slug; the ending one gets the decorated fallback instead of
 * fighting over the same URL).
 */
export function assignEventSlugs(list: SiteEvent[], reservedBaseSlugs: ReadonlySet<string> = new Set()): Map<string, string> {
  return assignEventSlugsForHistory(list, reservedBaseSlugs);
}

function assignLegacyEventSlugs(list: SiteEvent[], reservedBaseSlugs: ReadonlySet<string> = new Set()): Map<string, string> {
  const used = new Set<string>([...reservedBaseSlugs].map((slug) => reserveLadderShape(slug, 'evento')));
  const rawBaseFor = new Map(list.map((ev) => [ev.id, slugifyLegacyEvent(ev)]));
  const rawBaseOwners = new Map<string, string>();
  for (const [eventId, base] of rawBaseFor) if (!rawBaseOwners.has(base)) rawBaseOwners.set(base, eventId);
  const slugFor = new Map<string, string>();
  for (const ev of list) {
    const base = rawBaseFor.get(ev.id)!;
    let slug = base;
    let n = 2;
    let collidesWithRawBase = false;
    while (used.has(slug)) {
      const candidate = disambiguateEventSlug(base, n++);
      const rawOwner = rawBaseOwners.get(candidate);
      if (rawOwner && rawOwner !== ev.id) {
        console.warn(`[events-pages] skip legacy slug bridge for ${ev.id}: ${candidate} collides with ${rawOwner}`);
        collidesWithRawBase = true;
        break;
      }
      slug = candidate;
    }
    if (collidesWithRawBase) continue;
    used.add(slug);
    slugFor.set(ev.id, slug);
  }
  return slugFor;
}
interface EventSlugMigration {
  canton: string;
  comune: string;
  eventId: string;
  fromSlug: string;
  toSlug: string;
  fromCanton?: string;
  fromComune?: string;
}

export function eventSlugRedirectKey(locale: Locale, fromPath: string): string {
  return `${locale}|${fromPath}`;
}

export function changedEventSlugMigrations(
  list: readonly SiteEvent[],
  canton: string,
  comune: string,
  assigned: ReadonlyMap<string, string>,
  reservedBaseSlugs: ReadonlySet<string> = new Set(),
): EventSlugMigration[] {
  const legacy = assignLegacyEventSlugs(list as SiteEvent[], reservedBaseSlugs);
  const emittedFromSlugs = new Map<string, string>();
  return list.flatMap((ev) => {
    const fromSlug = legacy.get(ev.id);
    const toSlug = assigned.get(ev.id)!;
    if (!fromSlug) return [];
    const priorOwner = emittedFromSlugs.get(fromSlug);
    if (priorOwner && priorOwner !== ev.id) {
      console.warn(`[events-pages] skip legacy slug bridge for ${ev.id}: ${fromSlug} already belongs to ${priorOwner}`);
      return [];
    }
    emittedFromSlugs.set(fromSlug, ev.id);
    return fromSlug === toSlug ? [] : [{ canton, comune, eventId: ev.id, fromSlug, toSlug }];
  });
}

/**
 * Emit bridges for routes persisted by the crawler before an event changed
 * date, title, canton, or comune. Unlike the legacy-slug migration above,
 * these routes are real published paths and must survive indefinitely.
 */
export function historicalEventSlugMigrations(
  list: readonly SiteEvent[],
  canton: string,
  comune: string,
  assigned: ReadonlyMap<string, string>,
): EventSlugMigration[] {
  return list.flatMap((ev) => {
    const toSlug = assigned.get(ev.id);
    if (!toSlug || !Array.isArray(ev.previousRoutes)) return [];
    return ev.previousRoutes.flatMap((route) => {
      const fromSlug = typeof route?.slug === 'string' ? route.slug.trim() : '';
      if (!fromSlug) return [];
      const fromCanton = route.canton || UNRESOLVED_CANTON_KEY;
      const fromComune = route.comune || OTHER_EVENTS_COMUNE_KEY;
      if (fromCanton === canton && fromComune === comune && fromSlug === toSlug) return [];
      return [{
        canton,
        comune,
        eventId: ev.id,
        fromSlug,
        toSlug,
        fromCanton,
        fromComune,
      }];
    });
  });
}
const EVENT_SLUG_REDIRECT_COPY: Record<Locale, { title: string; body: string; cta: string }> = {
  it: { title: 'Pagina evento aggiornata | Frontaliere Ticino', body: 'L’indirizzo di questo evento è cambiato, ma la pagina resta disponibile per chi arriva da un vecchio link, da una ricerca o da un calendario salvato. Apri la scheda canonica qui sotto: trovi data, luogo, programma, modalità di partecipazione, fonti pubbliche e gli eventuali aggiornamenti pubblicati dagli organizzatori. Il nuovo indirizzo sostituisce quello precedente nei preferiti e conserva il riferimento alla stessa iniziativa.', cta: 'Apri la pagina evento' },
  en: { title: 'Event page updated | Frontaliere Ticino', body: 'This event address has changed, but the page remains available for visitors arriving from an old link, a search result or a saved calendar. Open the canonical listing below for the date, venue, programme, participation details, public sources and any updates published by the organisers. The new address replaces the previous one in bookmarks while preserving the reference to the same event.', cta: 'Open the event page' },
  de: { title: 'Veranstaltungsseite aktualisiert | Frontaliere Ticino', body: 'Die Adresse dieser Veranstaltung hat sich geändert, die Seite bleibt jedoch für Besucher mit einem alten Link, einem Suchergebnis oder einem gespeicherten Kalender erreichbar. Öffnen Sie unten die kanonische Veranstaltung mit Datum, Ort, Programm, Teilnahmehinweisen, öffentlichen Quellen und allfälligen Aktualisierungen der Veranstalter. Die neue Adresse ersetzt den alten Link in Ihren Lesezeichen und verweist weiterhin auf dieselbe Veranstaltung.', cta: 'Veranstaltungsseite öffnen' },
  fr: { title: 'Page événement mise à jour | Frontaliere Ticino', body: 'L’adresse de cet événement a changé, mais la page reste accessible aux visiteurs qui arrivent depuis un ancien lien, un résultat de recherche ou un calendrier enregistré. Ouvrez ci-dessous la fiche canonique, qui présente la date, le lieu, le programme, les informations pratiques, les sources publiques et les éventuelles mises à jour des organisateurs. La nouvelle adresse remplace l’ancienne dans vos favoris tout en conservant le même événement.', cta: 'Ouvrir la page événement' },
};
function eventSlugRedirectFacts(locale: Locale, event?: Pick<SiteEvent, 'title' | 'startDate' | 'venue' | 'comune' | 'sourceName'>): string {
  if (!event) return '';
  const title = event.title || '';
  const date = event.startDate || '';
  const place = event.venue || event.comune || '';
  const source = event.sourceName || '';
  const facts: Record<Locale, string> = {
    it: ` Evento recuperato: ${title}. Data: ${date}. Luogo: ${place}. Fonte pubblica: ${source}.`,
    en: `Recovered event: ${title}. Date: ${date}. Venue: ${place}. Public source: ${source}.`,
    de: `Wiederhergestellte Veranstaltung: ${title}. Datum: ${date}. Ort: ${place}. Öffentliche Quelle: ${source}.`,
    fr: `Événement récupéré : ${title}. Date : ${date}. Lieu : ${place}. Source publique : ${source}.`,
  };
  return facts[locale];
}

export function renderEventSlugRedirectPage(
  locale: Locale,
  canonicalPath: string,
  event?: Pick<SiteEvent, 'title' | 'startDate' | 'venue' | 'comune' | 'sourceName'>,
  sourcePath?: string,
): string {
  const copy = EVENT_SLUG_REDIRECT_COPY[locale];
  const canonicalUrl = `${BASE_URL}${canonicalPath}`;
  // Escape the complete visible/metadata body once. The same escaped value is
  // reused in <p>, meta description and og:description, avoiding both raw
  // attribute delimiters and the double-escaping of entities emitted by facts.
  const body = esc(`${copy.body}${eventSlugRedirectFacts(locale, event)}`);
  // Historical event bridges are permanent indexable entry points. Their
  // generic copy used to make every bridge share one <title>/<h1>, so the
  // duplicate-title gate saw the whole migration archive as one page. Keep
  // the visible recovery heading stable for readers, but give the document
  // title a deterministic source-route token. The source path is required:
  // multiple old slugs can converge on the same canonical event page.
  const titleBase = copy.title.replace(/\s*\|\s*Frontaliere Ticino\s*$/i, '').trim();
  const bridgeTitle = normalizeShellTitle(`${titleBase} · rif. ${stableTitleToken(sourcePath || canonicalPath)}`);
  const bridge = buildCanonicalBridgePage({
    canonicalUrl,
    pathLabel: canonicalPath,
    title: bridgeTitle,
    description: body,
    body,
    ctaLabel: copy.cta,
    lang: locale,
    // Changed/moved event URLs are deliberately recoverable entry points. The
    // canonical target remains authoritative, while the old URL stays
    // indexable so a saved link or an existing search result can be recovered.
    noindex: false,
  });
  // A canonical bridge is still a real indexable document for historical
  // event URLs. Keep its social preview aligned with the document title and
  // canonical target; the generic bridge helper deliberately leaves OG tags
  // out because most noindex bridges must not advertise cross-page signals.
  const bridgeOpenGraph = `
 <meta property="og:type" content="website">
 <meta property="og:url" content="${esc(canonicalUrl)}">
 <meta property="og:title" content="${esc(bridgeTitle)}">
 <meta property="og:description" content="${body}">`;
  // Keep the bridge as a canonical, indexable recovery page. A meta-refresh
  // adds no information beyond the canonical link and CTA, and SE Ranking
  // reports every such bridge as a redirect error; static hosting cannot turn
  // this dynamic migration into an HTTP 301 here.
  // buildCanonicalBridgePage intentionally uses one title for both surfaces;
  // this bridge is the exception because its H1 is intentionally generic
  // while its SERP title must identify the historical source URL.
  return bridge
    .replace('<head>', `<head>${EVENT_SLUG_MIGRATION_BRIDGE_MARKER}`)
    .replace('</head>', `${bridgeOpenGraph}
 </head>`)
    .replace(`<h1>${bridgeTitle}</h1>`, `<h1>${copy.title}</h1>`);
}

/**
 * Compatibility shim kept for callers/tests from the old short-grace design.
 * Event redirect bridges are part of the permanent URL archive: deleting a
 * bridge because the current crawl no longer mentions it would recreate the
 * SEO loss this pipeline is explicitly designed to prevent.
 */
export function pruneStaleEventSlugRedirects(
  distDir: string,
  expectedPaths: ReadonlySet<string> | readonly string[],
): string[] {
  void distDir;
  void expectedPaths;
  return [];
}

/**
 * Build the `reservedBaseSlugs` set for a past-bridge `assignEventSlugs` call:
 * the ACTUAL assigned slug (post-dedup, e.g. `base-2` for a second
 * same-title+date sibling) for every still-live event in the same comune —
 * never the raw `slugifyEvent(ev)` base. Two live siblings sharing
 * title+date collapse to the same raw base, so reserving the raw base only
 * ever protects the FIRST one and leaves the disambiguated sibling's real
 * URL unprotected against a past-bridge page landing on it (issue #3715).
 */
export function reserveLiveSiblingSlugs(
  liveSameComune: readonly SiteEvent[],
  detailSlugs: ReadonlyMap<string, { slug: string }>,
): Set<string> {
  return new Set(liveSameComune.map((ev) => detailSlugs.get(ev.id)!.slug));
}

// The owner decision of 2026-12-27 supersedes the demand plan of 2026-10-24.
const UPCOMING_EVENTS_NEED_DEMAND = false;

type EventDetailKey = { canton: string; comune: string; slug: string };

function eventDetailKey({ canton, comune, slug }: EventDetailKey): string {
  return `${canton}|${comune}|${slug}`;
}

function isSourceTestRecord(title: string): boolean {
  return /^TEST\s*-/.test(title) || title === 'Test Event' || title === 'Test Veranstaltung';
}

function isNonPublicEventTitle(title: string): boolean {
  // Recognize mixed-case test markers for Event schema without expanding the source indexing gate.
  return isSourceTestRecord(title) || /^test\s*-|\(intern\)/iu.test(title);
}

/**
 * The indexability of an event detail, decided ONCE for its four hreflang
 * URLs so the alternates of an indexable page are indexable too. Historical
 * details are permanent archive entries and always pass this demand gate;
 * only upcoming details are demand-qualified.
 *
 * Fail-safe: with the demand gate dormant (evidence missing, truncated or not
 * a 90-day window) every detail keeps its pre-P1 behaviour.
 *
 * Hysteresis (owner decision 2026-12-15, after #21708 de-indexed 8 events at once):
 * an upcoming detail that already had an impression or was listed in
 * sitemap-eventi.xml stays indexable (scripts/lib/event-demand-retained.mjs).
 *
 */
export function eventDetailDemandGate(
  rootDir: string,
  needDemand = UPCOMING_EVENTS_NEED_DEMAND,
): (entry: EventDetailKey, isPast: boolean) => boolean {
  if (!needDemand) return () => true;
  const demand = getTrafficEvidenceFilter(rootDir).gscDemand();
  if (!demand.active) return () => true;
  // Hysteresis: an upcoming detail Google already indexed (data/event-demand-retained.json,
  // accumulated by the evidence refresh, never written by the build) stays indexable
  // when its impressions age out of the 90-day window. An ABSENT file is the empty set
  // (before the seed); a PRESENT but unreadable one throws and fails the build, because
  // reading it as empty would silently take retained events out of the sitemap.
  const retained = new Set(Object.keys(readEventDemandRetained(path.join(rootDir, EVENT_DEMAND_RETAINED_FILE))));
  return makeEventDemandGate({
    demand,
    retained,
    exemptCantons: BORDER_EVENT_CANTONS,
    pathsFor: ({ canton, comune, slug }: { canton: string; comune: string; slug: string }) =>
      LOCALES.map((locale) => pathForEventDetail(locale, comune, slug, canton)),
  });
}

/**
 * Receipt of the upcoming details the P1 demand gate set `demandIndexable=false`
 * in this build (the gate answers false only when it is active, the canton is
 * not a border canton and none of the four language URLs had an impression in
 * the 90-day window, so the impressions read are 0 by construction). Every
 * language URL of such a detail is listed with the decision, because the four
 * hreflang URLs share one verdict. Details the gate did not decide on are never
 * listed. Feeds the coverage gate's `event-demand-noindex-follow` retention.
 */
export function writeDemandNoindexReceipts(
  distDir: string,
  entries: Iterable<{ canton: string; comune: string; slug: string }>,
  demandIndexable: (entry: { canton: string; comune: string; slug: string }, isPast: boolean) => boolean,
): number {
  const paths: string[] = [];
  const decisions = new Map<string, Record<string, string | number>>();
  for (const entry of entries) {
    if (demandIndexable(entry, false)) continue;
    for (const locale of LOCALES) {
      const urlPath = pathForEventDetail(locale, entry.comune, entry.slug, entry.canton);
      paths.push(urlPath);
      decisions.set(urlPath, { reason: SITEMAP_DEMAND_NOINDEX_DECISION_REASON, impressions: 0, windowDays: 90 });
    }
  }
  return writeLowYieldLeftOutReceipts({
    distDir,
    family: SITEMAP_DEMAND_NOINDEX_RECEIPT_FAMILIES.events,
    leftOutPaths: paths,
    decisions,
  });
}

export function eventsSeoPagesPlugin(rootDir: string): Plugin {
  return {
    name: 'events-seo-pages',
    apply: 'build',
    enforce: 'post',
    // Issue #4263 item 4: this plugin is a pure PRODUCER (its closeBundle body has
    // no fs.existsSync gap-fill check against any sibling plugin's output). The
    // CONSUMERS that gap-fill against ITS dist output (legacyRedirectsPlugin,
    // cantonOrphanRedirectsPlugin, jobOrphanBridgePlugin, locationHubBridgePlugin,
    // companyHubBridgePlugin, legacyAliasPlugin, cfHot404BridgePlugin) are the ones
    // that need `order:'post'` + `sequential:true` to await this handler before
    // running theirs. Adding the same wrapper here too was tried and reverted:
    // Rollup's getSortedValidatedPlugins buckets closeBundle hooks by hook-level
    // `order`, independently of Vite's plugin-level `enforce` — giving BOTH this
    // producer and its consumers the identical `order:'post'` moves them into the
    // SAME hook bucket, where relative position is inherited from the incoming
    // (Vite enforce-sorted) plugin array, i.e. unchanged from today — so it adds a
    // spurious `sequential:true` wait here (nothing depends on this plugin running
    // LATE) without fixing anything. Verified via an isolated reproduction against
    // the installed rollup package. Left as a plain closeBundle.
    async closeBundle() {
      const pluginStartedAt = performance.now();
      replaceEmittedEventArchivePaths([]);
      if (process.env.SKIP_EVENTS_PAGES === '1') {
        console.log('\x1b[36m[events-pages]\x1b[0m skipped (SKIP_EVENTS_PAGES=1)');
        return;
      }

      const distDir = path.resolve(rootDir, 'dist');
      // #5911: BUILD_DATE_STAMP (derived from the deploy-wide BUILD_ID), NOT a
      // fresh `new Date()` — this "today" gates which comuni get event pages
      // (upcomingEvents/digest/allEndedEvents below), and on the matrix
      // deploy the it/en/de/fr shards are 4 independent multi-hour processes.
      // A per-shard `new Date()` could cross a UTC-midnight boundary between
      // shards, so the same event flips upcoming/past differently per shard —
      // the comune page exists on one shard but not its siblings, while the
      // (locale-filter-blind-by-design) hreflang alternates below still point
      // at all 4. See build-plugins/constants.ts BUILD_DATE_STAMP doc.
      const dateStamp = BUILD_DATE_STAMP;
      const dataset = loadEventsDataset();
      // The next crawl also persists these records. Read the same recovery
      // archive here so the first deploy can restore the historical URLs
      // without waiting for a crawler refresh to reach main.
      const recovery = loadEventsDataset(path.join(rootDir, 'data/events-recovery-archive.json'));
      dataset.events = retainPublishedPastEvents(dataset.events, recovery.events, dateStamp);
      // Editorial corrections apply at build too, so they do not wait for the
      // next assembly of data/events.json.
      const overrides = loadEditorialOverrides(path.join(rootDir, 'data/event-editorial-overrides.json'));
      dataset.events = dataset.events.map((event: SiteEvent) => applyEditorialOverride(event, overrides) as SiteEvent);
      dataset.totalEvents = dataset.events.length;
      const ephemeralEvents = loadEphemeralEvents({
        publicEvents: withoutPrivateEvents(dataset.events),
        dateStamp,
        log: (msg: string) => console.log(`\x1b[36m[events-pages]\x1b[0m ${msg}`),
      }) as SiteEvent[];
      const { all, pastEvents } = partitionEventsForBuild(dataset.events as SiteEvent[], ephemeralEvents, dateStamp);
      const eventFactIndex = buildEventFactIndex(
        all,
        pastEvents,
        (record) => {
          const event = record as SiteEvent;
          return publicEventPeople(event, localizedTitle(event, 'it'), eventVenue(event)).organizer;
        },
      );
      const swissStops = buildSwissStopIndex(
        JSON.parse(fs.readFileSync(path.join(rootDir, 'data/swiss-stops.json'), 'utf-8')).stops,
      );
      const eventFactCounts = new Map<string, number>();
      const factCountsBySource = new Map<string, { descriptive: number; total: number }>();
      const factChangedEventIds = new Set<string>();
      for (const events of [all, pastEvents]) {
        for (const event of events) {
          const arrival = events === all ? eventArrival(event, swissStops) : {};
          const generatedFactCount = eventFacts(event, eventFactIndex).length + Object.keys(arrival).length;
          const factCount = countEventFacts(event, eventFactIndex, {
            generatedFactCount,
            meaningfulCategory: hasMeaningfulDetailCategoryInEveryLocale(event.category),
          });
          eventFactCounts.set(event.id, factCount);
          if (events === all && generatedFactCount > 0) factChangedEventIds.add(event.id);
          const sourceKey = event.sourceKey || 'unknown';
          const counts = factCountsBySource.get(sourceKey) ?? { descriptive: 0, total: 0 };
          counts.total += 1;
          if (factCount >= 5) counts.descriptive += 1;
          factCountsBySource.set(sourceKey, counts);
        }
      }
      const localePageCount = LOCALES.filter((locale) => shouldEmitLocale(locale)).length;
      const factPageTotal = [...factCountsBySource.values()].reduce((sum, counts) => sum + counts.total, 0) * localePageCount;
      const factPageDescriptive = [...factCountsBySource.values()].reduce((sum, counts) => sum + counts.descriptive, 0) * localePageCount;
      const factSourceCounts = [...factCountsBySource.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([source, counts]) => `${source} ${counts.descriptive * localePageCount}/${counts.total * localePageCount}`)
        .join(', ');
      console.log(`\x1b[36m[events-seo]\x1b[0m pagine descrittive: ${factPageDescriptive}/${factPageTotal} (>=5 fatti); per fonte: ${factSourceCounts || 'nessuna'}`);

      const pageChangedAt = (event: SiteEvent): string | undefined => eventPageChangedAt(event, factChangedEventIds.has(event.id), dateStamp);
      const pastEventsByCanton = new Map<string, SiteEvent[]>();
      const pastComuniByCanton = new Map<string, Set<string>>();
      for (const ev of pastEvents) {
        const canton = ev.canton ? resolveCantonUrlKey(ev.canton) : UNRESOLVED_CANTON_KEY;
        const cantonEvents = pastEventsByCanton.get(canton) ?? [];
        cantonEvents.push(ev);
        pastEventsByCanton.set(canton, cantonEvents);
        if (ev.comune) {
          const comuni = pastComuniByCanton.get(canton) ?? new Set<string>();
          comuni.add(ev.comune);
          pastComuniByCanton.set(canton, comuni);
        }
      }

      if (all.length === 0 && pastEvents.length === 0) {
        console.log('\x1b[36m[events-pages]\x1b[0m no retained events in data/events.json — skipped (run scripts/crawl-tio-agenda.mjs)');
        return;
      }

      const weekendDays = weekendSet(dateStamp);

      // #3125 nationwide rollout: group events per canton FIRST (derived from
      // the actual dataset, defaulting to TI when the field is missing — so a
      // build before any non-TI crawler has run still yields exactly today's
      // TI-only pages, zero regression), then per comune within each canton.
      // Every downstream loop iterates `cantons`, not a hardcoded 'TI'.
      const byCanton = new Map<string, SiteEvent[]>();
      for (const ev of all) {
        // #3715: resolve to the shared URL group key (BL/BS -> BASILEA,
        // AI/AR -> APPENZELLO) BEFORE grouping — otherwise both halves of a
        // half-canton pair render at the identical hub URL and the second
        // one silently clobbers the first via WriteCollector's last-write-
        // wins dedup (raw canton codes differ, but their emitted path does
        // not).
        // #3739: an unresolved canton must route to the canton-neutral
        // bucket, not silently mislabel the event as Ticino.
        const canton = ev.canton ? resolveCantonUrlKey(ev.canton) : UNRESOLVED_CANTON_KEY;
        const arr = byCanton.get(canton) ?? [];
        arr.push(ev);
        byCanton.set(canton, arr);
      }
      // #3739: keep the canton-neutral bucket last regardless of locale
      // collation of its sentinel string (deterministic sitemap/hub order).
      const cantons = [...byCanton.keys()].sort((a, b) =>
        a === 'TI' ? -1 : b === 'TI' ? 1 : a === UNRESOLVED_CANTON_KEY ? 1 : b === UNRESOLVED_CANTON_KEY ? -1 : a.localeCompare(b),
      );

      // Stable, collision-free detail slug per event, scoped to (canton, comune)
      // so two different cantons sharing a comune name never share a dedup
      // bucket. Built once (locale-independent), then resolved per locale into
      // a full href for the event cards.
      const detailSlugs = new Map<string, { canton: string; comune: string; slug: string; imageUrl?: string; contentChangedAt?: string }>();
      const testKeys = new Set<string>();
      const gate = eventDetailDemandGate(rootDir);
      const demandIndexable = (entry: EventDetailKey, isPast: boolean) =>
        (isPast || !testKeys.has(eventDetailKey(entry))) && gate(entry, isPast);
      const recordDetailSlug = (event: SiteEvent, canton: string, comune: string, slug: string) => {
        const entry = { canton, comune, slug, imageUrl: event.imageUrl, contentChangedAt: pageChangedAt(event) };
        detailSlugs.set(event.id, entry);
        if (!BORDER_EVENT_CANTONS.has(canton) && isSourceTestRecord(event.title)) {
          testKeys.add(eventDetailKey(entry));
        }
      };
      const liveSlugMigrations: EventSlugMigration[] = [];
      const byCantonComune = new Map<string, Map<string, SiteEvent[]>>();
      // `groupByComune()` drops events with `comune == null` (intentional,
      // protected by tests/events-pipeline.test.ts) — collect them separately
      // per canton and dedup-slug them the same way as real comuni, under the
      // OTHER_EVENTS_COMUNE_KEY sentinel, so they still get a working detail
      // page instead of falling back to the raw crawled URL (see the "other
      // events" bucket page above).
      const otherEventsByCanton = new Map<string, SiteEvent[]>();
      for (const canton of cantons) {
        const byComune = groupByComune(byCanton.get(canton)!) as Map<string, SiteEvent[]>;
        byCantonComune.set(canton, byComune);
        for (const [comune, list] of byComune) {
          const slugs = assignLiveEventSlugs(list);
          // Ephemeral pages leave no bridge behind: migrations are public-only.
          const publicList = list.filter((ev) => !isEphemeralEvent(ev));
          liveSlugMigrations.push(...changedEventSlugMigrations(publicList, canton, comune, slugs));
          liveSlugMigrations.push(...historicalEventSlugMigrations(publicList, canton, comune, slugs));
          for (const ev of list) {
            recordDetailSlug(ev, canton, comune, slugs.get(ev.id)!);
          }
        }

        const otherEvents = byCanton.get(canton)!.filter((e) => !e.comune);
        if (otherEvents.length > 0) {
          otherEventsByCanton.set(canton, otherEvents);
          const slugs = assignLiveEventSlugs(otherEvents);
          const publicOther = otherEvents.filter((ev) => !isEphemeralEvent(ev));
          liveSlugMigrations.push(...changedEventSlugMigrations(publicOther, canton, OTHER_EVENTS_COMUNE_KEY, slugs));
          liveSlugMigrations.push(...historicalEventSlugMigrations(publicOther, canton, OTHER_EVENTS_COMUNE_KEY, slugs));
          for (const ev of otherEvents) {
            recordDetailSlug(ev, canton, OTHER_EVENTS_COMUNE_KEY, slugs.get(ev.id)!);
          }
        }
      }
      const detailHrefFor =
        (locale: Locale): DetailHref =>
        (e: SiteEvent) => {
          const m = detailSlugs.get(e.id);
          return m ? pathForEventDetail(locale, m.comune, m.slug, m.canton) : null;
        };
      const eventTitleDisambiguators = buildEventDetailTitleDisambiguators([...all, ...pastEvents]);
      const eventTitleDisambiguatorFor = (event: SiteEvent, locale: Locale): string | undefined =>
        eventTitleDisambiguators.get(`${locale}|${event.id}`);

      // Keep the event-page producer bounded while it renders each page. The
      // default 5,000-entry buffer can retain several batches of full HTML if
      // this synchronous loop outruns the writer pool.
      const collector = new WriteCollector({
        distDir,
        pluginName: 'eventsSeoPagesPlugin',
        autoFlushThreshold: 1024,
      });
      writeCatalogImages((relPath, contents) => collector.add(path.join(distDir, relPath), contents));
      let pagesWritten = 0;
      let thinPages = 0;
      let totalComuni = 0;
      let skippedLocaleRenders = 0;
      const canonicalDetailPaths = new Set<string>();
      for (const entry of detailSlugs.values()) for (const locale of LOCALES) canonicalDetailPaths.add(pathForEventDetail(locale, entry.comune, entry.slug, entry.canton));
      const eventById = new Map<string, SiteEvent>(
        (dataset.events as SiteEvent[]).map((event): [string, SiteEvent] => [event.id, event]),
      );
      const emittedSlugRedirects = new Set<string>();
      const expectedSlugRedirectPaths = new Set<string>();
      const municipalArchivePaths = new Set<string>();
      // Municipal hubs (`/<section>/<canton>/<comune>/`) whose comune has no live
      // event left: rendered as noindex,follow archive pages (municipalHub) and
      // absent from sitemap-eventi.xml. Recorded for EVERY language, ahead of the
      // locale shard gate, like the sitemap, so each leg's receipt is complete.
      const noindexHubPaths = new Set<string>();
      // A detail's robots directive and the sitemap must share the same
      // content-floor verdict. Track the minimum rendered word count across
      // owned locales: a thin alternate must not make the hreflang group look
      // indexable in sitemap-eventi.xml. Locale shards that do not render a
      // given detail leave the key absent; their merged sitemap is reconciled
      // by the shard that owns the rendered locale.
      const detailMinWordCounts = new Map<string, number>();
      const detailKey = (canton: string, comune: string, slug: string): string => `${canton}\u0000${comune}\u0000${slug}`;
      const recordDetailWordCount = (canton: string, comune: string, slug: string, wordCount: number): void => {
        const key = detailKey(canton, comune, slug);
        const previous = detailMinWordCounts.get(key);
        detailMinWordCounts.set(key, previous === undefined ? wordCount : Math.min(previous, wordCount));
      };

      const emit = async (renderPage: () => { urlPath: string; html: string; wordCount: number }) => {
        await collector.awaitDrainSlot(2);
        const rendered = renderPage();
        if (rendered.wordCount < MIN_INDEXABLE_WORDS) thinPages += 1;
        const indexPath = path.join(distDir, rendered.urlPath, 'index.html');
        const flatPath = path.join(distDir, rendered.urlPath.replace(/\/+$/, '') + '.html');
        collector.add(indexPath, rendered.html);
        collector.add(flatPath, rendered.html);
        pagesWritten += 1;
        return rendered;
      };
      const emitSlugRedirect = async (locale: Locale, migration: EventSlugMigration) => {
        if (!shouldEmitLocale(locale)) return;
        const fromPath = pathForEventDetail(
          locale,
          migration.fromComune || migration.comune,
          migration.fromSlug,
          migration.fromCanton || migration.canton,
        );
        const toPath = pathForEventDetail(locale, migration.comune, migration.toSlug, migration.canton);
        const key = eventSlugRedirectKey(locale, fromPath);
        if (fromPath === toPath || canonicalDetailPaths.has(fromPath) || emittedSlugRedirects.has(key)) return;
        await collector.awaitDrainSlot(2);
        const html = renderEventSlugRedirectPage(locale, toPath, eventById.get(migration.eventId), fromPath);
        const indexPath = path.join(distDir, fromPath, 'index.html');
        const flatPath = path.join(distDir, fromPath.replace(/\/+$/, '') + '.html');
        expectedSlugRedirectPaths.add(indexPath);
        expectedSlugRedirectPaths.add(flatPath);
        collector.add(indexPath, html);
        collector.add(flatPath, html);
        emittedSlugRedirects.add(key);
      };

      const perCantonSitemap: Array<{
        canton: string;
        comuni: string[];
        digests: DigestDef[];
        hasOtherEvents: boolean;
        ladders: Array<{ comune: string | undefined; pages: number[] }>;
      }> = [];
      // Per-canton aggregates for the Swiss-wide index hub (issue #3645, F3)
      // — filled alongside `perCantonSitemap` in the same loop below so both
      // stay derived from the identical per-canton data, never a second pass
      // that could drift.
      const cantonStats: Array<{ canton: string; eventCount: number; comuneCount: number }> = [];

      const relatedByCanton = new Map<string, Map<string, SiteEvent[]>>();
      for (const canton of cantons) {
        const events = byCanton.get(canton)!;
        const byComune = byCantonComune.get(canton)!;
        const comuni = [...byComune.keys()].sort((a, b) => a.localeCompare(b));
        totalComuni += comuni.length;
        const otherCantons = cantons.filter((c) => c !== canton);
        const otherEvents = otherEventsByCanton.get(canton) ?? [];
        const relatedByComune = new Map([...byComune].map(([comune, list]) => [comune, sortRelatedEvents(list)]));
        relatedByComune.set(OTHER_EVENTS_COMUNE_KEY, sortRelatedEvents(otherEvents));
        const relatedPositions = new Map([...relatedByComune.values()].flatMap((list) =>
          list.map((event, index) => [event.id, index] as const)));
        relatedByCanton.set(canton, relatedByComune);


        // The digest filter is locale-independent (it only reads the date), so
        // compute each window's events ONCE per canton. A digest is indexed +
        // sitemapped ONLY when it actually lists events — an empty window
        // renders noindex,follow and is left out of the sitemap (gated on
        // events.length, since the static chrome alone always clears
        // MIN_INDEXABLE_WORDS). Shared across locales, so all 4 hreflang
        // alternates stay consistent (no noindex straddle).
        const digestEvents = new Map(DIGESTS.map((d) => [d.key, d.filter(digestEligibleEvents(events), { todayIso: dateStamp })]));

        // The ladder of this canton, counted ONCE per locale (#7742). Everything
        // downstream — the hub pills and the emit loop — reads this map instead
        // of re-deriving page counts from its own `detailHref`.
        const laddersByLocale = new Map<Locale, LadderBucket[]>(LOCALES.map((locale) => [locale, cantonLadders(byComune, otherEvents, dateStamp, detailHrefFor(locale))]));
        const sharedLadderPageCounts = new Map<string | undefined, number>(
          sitemapLadders(laddersByLocale).map(({ comune, pageCount }): [string | undefined, number] => [comune, pageCount]),
        );
        // The sitemap's canonical <loc> is always the IT path. Record the actual
        // IT render result, so its membership reads the page's own robots gate;
        // non-IT pages remain hreflang alternates, not sitemap <loc>s.
        const renderedItLadderPages = new Map<string | undefined, Array<{ page: number; wordCount: number }>>();
        const recordItLadderPage = (comune: string | undefined, page: number, rendered: { wordCount: number }) => {
          const pages = renderedItLadderPages.get(comune) ?? [];
          pages.push({ page, wordCount: rendered.wordCount });
          renderedItLadderPages.set(comune, pages);
        };
        const renderItLadderForSitemap = (
          comune: string | undefined,
          events: SiteEvent[],
          cap: number,
          detailHref: DetailHref,
        ) => {
          for (let page = 2; page <= (sharedLadderPageCounts.get(comune) ?? 1); page += 1) {
            recordItLadderPage(comune, page, renderOverflowLadderPage({ locale: 'it', canton, comune, events, cap, page, dateStamp, distDir, detailHref }));
          }
        };

        // Shared sitemaps are owned by the IT/main shard. On a non-IT matrix
        // shard the normal locale loop is intentionally skipped before it can
        // render IT, so collect the same IT render results here for the
        // complete sitemap metadata without emitting those pages twice.
        if (!shouldEmitLocale('it')) {
          const itDetailHref = detailHrefFor('it');
          for (const comune of comuni) renderItLadderForSitemap(comune, byComune.get(comune)!, EVENT_CARD_CAP, itDetailHref);
          if (otherEvents.length > 0) renderItLadderForSitemap(OTHER_EVENTS_COMUNE_KEY, otherEvents, OTHER_EVENTS_CARD_CAP, itDetailHref);
        }

        for (const locale of LOCALES) {
          // Per-locale matrix shard (BUILD_LOCALE): render nothing for a locale
          // this shard does not own. `WriteCollector.add()` already DISCARDS
          // those writes as its very first action (batchWrite.ts:196
          // `_skippedByLocale++; return;`), so the HTML was being built and
          // thrown away — on the `it` shard, 3 of every 4 rendered pages.
          // Skipping the render therefore cannot change a single byte that
          // ships: the chokepoint that decides what ships already rejects them.
          //
          // This is the documented purpose of shouldEmitLocale ("Hot emit loops
          // call shouldEmitLocale to `continue` past the expensive render/minify
          // work for non-target locales — the CPU win", localeEmitFilter.ts).
          //
          // MEMORY, which is why this is urgent (#5130 follow-up): this plugin
          // is the largest single memory event in the build. Run 31062047677
          // (`it`) went 10,145 → 12,281 MB RSS across it and was OOM-killed;
          // the same spike in run 31036546298 was 9,891 → 11,839 and survived,
          // then fell back to 11,496 — so it is ~2 GB of TRANSIENT allocation,
          // three quarters of which is rendered-then-discarded HTML. heapUsed
          // moved +10 MB across the spike, which is why no --max-old-space-size
          // ever helped: the bulk is outside V8.
          //
          // The sitemap and the cross-locale hreflang alternates are built
          // OUTSIDE these loops (perCantonSitemap / detailSlugs / buildSitemap),
          // so they stay complete for all four locales — the shard still
          // publishes correct alternates pointing at the other shards' URLs.
          // No-op on the default all-locale build (EMIT_ALL_LOCALES).
          if (!shouldEmitLocale(locale)) { skippedLocaleRenders += 1; continue; }
          const detailHref = detailHrefFor(locale);
          const ladders = laddersByLocale.get(locale)!;
          const ladderPages = new Map(ladders.map((l) => [l.comune, l.pageCount]));
          await emit(() => renderHubPage({ locale, canton, events, byComune, dateStamp, weekendDays, distDir, detailHref, otherCantons, otherEvents, ladders }));
          if (canton === 'TI') {
            for (const festival of TICINO_FESTIVAL_LANDINGS) {
              await emit(() => renderTicinoFestivalPage(locale, festival, distDir));
            }
          }
          for (const comune of comuni) {
            const list = byComune.get(comune)!;
            const archivePath = pastComuniByCanton.get(canton)?.has(comune)
              ? historicalComuneArchivePath(locale, canton, comune) : undefined;
            await emit(() => renderComunePage({ locale, canton, comune, events: list, dateStamp, weekendDays, distDir, detailHref, archivePath, siblingComuni: comuni }));
            // Overflow index past page 1 (issue #7329) — same rows, bounded
            // pages. Sitemapped alongside the bucket (see `perCantonSitemap`
            // below): the ladder is the only inbound of the rows it carries.
            for (let page = 2; page <= (ladderPages.get(comune) ?? 1); page += 1) {
              const rendered = await emit(() => renderOverflowLadderPage({ locale, canton, comune, events: list, cap: EVENT_CARD_CAP, page, dateStamp, distDir, detailHref }));
              if (locale === 'it' && page <= (sharedLadderPageCounts.get(comune) ?? 1)) recordItLadderPage(comune, page, rendered);
            }
            // One indexable detail page per event under its comune.
            for (const ev of list) {
              const eventSlug = detailSlugs.get(ev.id)!.slug;
              const rendered = await emit(() => renderEventDetailPage({
                locale,
                event: ev,
                eventFactIndex,
                swissStops,
                comune,
                eventSlug,
                sameComuneEvents: relatedByComune.get(comune)!,
                relatedPosition: relatedPositions.get(ev.id),
                dateStamp,
                distDir,
                detailHref,
                metaTitleDisambiguator: eventTitleDisambiguatorFor(ev, locale),
                demandIndexable: demandIndexable({ canton, comune, slug: eventSlug }, false),
              }));
              recordDetailWordCount(canton, comune, eventSlug, rendered.wordCount);
            }
          }
          // Comune-less events: one bucket listing page + one detail page per
          // event, same treatment as a real comune (see the "other events"
          // bucket page above / detailSlugs population above).
          if (otherEvents.length > 0) {
            await emit(() => renderOtherEventsPage({ locale, canton, events: otherEvents, dateStamp, weekendDays, distDir, detailHref }));
            for (let page = 2; page <= (ladderPages.get(OTHER_EVENTS_COMUNE_KEY) ?? 1); page += 1) {
              const rendered = await emit(() => renderOverflowLadderPage({
                locale,
                canton,
                comune: OTHER_EVENTS_COMUNE_KEY,
                events: otherEvents,
                cap: OTHER_EVENTS_CARD_CAP,
                page,
                dateStamp,
                distDir,
                detailHref,
              }));
              if (locale === 'it' && page <= (sharedLadderPageCounts.get(OTHER_EVENTS_COMUNE_KEY) ?? 1)) recordItLadderPage(OTHER_EVENTS_COMUNE_KEY, page, rendered);
            }
            for (const ev of otherEvents) {
              const eventSlug = detailSlugs.get(ev.id)!.slug;
              const rendered = await emit(() => renderEventDetailPage({
                locale,
                event: ev,
                eventFactIndex,
                swissStops,
                comune: OTHER_EVENTS_COMUNE_KEY,
                eventSlug,
                sameComuneEvents: relatedByComune.get(OTHER_EVENTS_COMUNE_KEY)!,
                relatedPosition: relatedPositions.get(ev.id),
                dateStamp,
                distDir,
                detailHref,
                metaTitleDisambiguator: eventTitleDisambiguatorFor(ev, locale),
                demandIndexable: demandIndexable({ canton, comune: OTHER_EVENTS_COMUNE_KEY, slug: eventSlug }, false),
              }));
              recordDetailWordCount(canton, OTHER_EVENTS_COMUNE_KEY, eventSlug, rendered.wordCount);
            }
          }
          // Emitted even when empty (the page degrades to a "no events" notice +
          // comune links) so the URL is stable for FB linking, but noindex.
          for (const def of DIGESTS) {
            await emit(() => renderDigestPage({ def, locale, canton, events: digestEvents.get(def.key)!, dateStamp, distDir, detailHref }));
          }
        }

        const ladders = [...renderedItLadderPages.entries()]
          .map(([comune, renderedPages]) => ({ comune, pages: indexableLadderPages(renderedPages) }))
          .filter(({ pages }) => pages.length > 0);

        perCantonSitemap.push({
          canton,
          comuni,
          digests: DIGESTS.filter((d) => (digestEvents.get(d.key)?.length ?? 0) > 0),
          hasOtherEvents: otherEvents.length > 0,
          // The list is derived from the rendered IT ladder pages and the same
          // word-count predicate as their `robots` value (#7741).
          ladders,
        });
        cantonStats.push({ canton, eventCount: events.length, comuneCount: byComune.size });
      }
      // Historical events (issue #3646, retained indexable archive). The
      // `upcomingEvents` pass drops a past event from the live listing — without
      // this permanent archive pass the URL would 404 on a later rebuild.
      // These pages use their own slug namespace and comune grouping, kept
      // separate from `detailSlugs`/`cantonStats`; their routes are added to the
      // historical archive index below and retain their source dates/status in
      // Event JSON-LD. The archive index supplies the inbound links that the
      // live listings cannot provide after these events expire.
      const historicalDetailEntries: HistoricalDetailEntry[] = [];
      const historicalLegacyPaths = new Map<string, string[]>();
      for (const [canton, events] of pastEventsByCanton) {
        const byComune = groupByComune(events) as Map<string, SiteEvent[]>;
        const otherEvents = events.filter((event) => !event.comune);
        if (otherEvents.length > 0) byComune.set(OTHER_EVENTS_COMUNE_KEY, otherEvents);
        const liveByComune = byCantonComune.get(canton);
        for (const [comune, list] of byComune) {
          const liveSameComune =
            comune === OTHER_EVENTS_COMUNE_KEY
              ? otherEventsByCanton.get(canton) ?? []
              : liveByComune?.get(comune) ?? [];
          // #3700/#3715: reserve base slugs already claimed by a still-live
          // sibling in this comune (e.g. a multi-day event sharing the
          // exact same title+startDate as a now-past one, still "upcoming"
          // via a later endDate). Without this, the past-bridge slug is
          // assigned from `list` alone and can collide with — or even
          // reuse — the slug that is still the CURRENT live/indexed URL
          // for that sibling. See reserveLiveSiblingSlugs() doc for why this
          // must use the actual assigned slug, not the raw base.
          // Public siblings only: an archive slug must not depend on the
          // private snapshot (selectEphemeralEvents already drops any
          // ephemeral event whose slug equals a public one, past included).
          const reservedBaseSlugs = reserveLiveSiblingSlugs(liveSameComune.filter((ev) => !isEphemeralEvent(ev)), detailSlugs);
          const pastSlugFor = assignEventSlugs(list, reservedBaseSlugs);
          const municipalEntries: HistoricalDetailEntry[] = [];
          for (const ev of list) {
            const slug = pastSlugFor.get(ev.id)!;
            const entry = { event: ev, canton, comune, slug, imageUrl: ev.imageUrl };
            historicalDetailEntries.push(entry);
            municipalEntries.push(entry);
            for (const locale of LOCALES) canonicalDetailPaths.add(pathForEventDetail(locale, comune, slug, canton));
          }
          const pastSlugMigrations = changedEventSlugMigrations(list, canton, comune, pastSlugFor, reservedBaseSlugs);
          const pastHistoricalMigrations = historicalEventSlugMigrations(list, canton, comune, pastSlugFor);
          // Former URLs of these archived pages (low-yield rule probes). Built
          // for every language, before the shard gate below, like the sitemap.
          for (const migration of [...pastSlugMigrations, ...pastHistoricalMigrations]) {
            for (const locale of LOCALES) {
              const fromPath = pathForEventDetail(locale, migration.fromComune || migration.comune, migration.fromSlug, migration.fromCanton || migration.canton);
              const toPath = pathForEventDetail(locale, migration.comune, migration.toSlug, migration.canton);
              if (fromPath === toPath) continue;
              const known = historicalLegacyPaths.get(toPath);
              if (!known) historicalLegacyPaths.set(toPath, [fromPath]);
              else if (!known.includes(fromPath)) known.push(fromPath);
            }
          }
          if (comune !== OTHER_EVENTS_COMUNE_KEY && liveSameComune.length === 0) {
            for (const hubLocale of LOCALES) noindexHubPaths.add(pathFor(hubLocale, canton, comune));
          }
          for (const locale of LOCALES) {
            // Same shard gate as the main render loop above.
            if (!shouldEmitLocale(locale)) { skippedLocaleRenders += 1; continue; }
            const detailHref = detailHrefFor(locale);
            for (const migration of pastSlugMigrations) await emitSlugRedirect(locale, migration);
            for (const migration of pastHistoricalMigrations) await emitSlugRedirect(locale, migration);
            if (comune !== OTHER_EVENTS_COMUNE_KEY) {
              const pageCount = Math.ceil(municipalEntries.length / HISTORICAL_ARCHIVE_PAGE_SIZE);
              const emitArchive = async (page: number, municipalHub = false) => {
                const rendered = await emit(() => renderHistoricalEventsArchivePage({ locale, entries: municipalEntries, page, pageCount,
                  distDir, municipality: { canton, comune }, municipalHub }));
                municipalArchivePaths.add(rendered.urlPath);
              };
              for (let page = 1; page <= pageCount; page += 1) await emitArchive(page);
              if (liveSameComune.length === 0) await emitArchive(1, true);
            }
            for (const ev of list) {
              const eventSlug = pastSlugFor.get(ev.id)!;
              const rendered = await emit(() => renderEventDetailPage({
                locale,
                event: ev,
                eventFactIndex,
                comune,
                eventSlug,
                sameComuneEvents: relatedByCanton.get(canton)?.get(comune) ?? [],
                relatedPosition: -1,
                dateStamp,
                distDir,
                detailHref,
                metaTitleDisambiguator: eventTitleDisambiguatorFor(ev, locale),
                isPast: true,
                demandIndexable: demandIndexable({ canton, comune, slug: eventSlug }, true),
              }));
              recordDetailWordCount(canton, comune, eventSlug, rendered.wordCount);
            }
          }
        }
      }
      for (const migration of liveSlugMigrations) for (const locale of LOCALES) await emitSlugRedirect(locale, migration);

      // Swiss-wide index hub (issue #3645, F3) — one per locale, always
      // emitted alongside the per-canton hubs above: the `all.length === 0`
      // early return near the top of this function already guards the whole
      // plugin, so once we're here the national hub always belongs too.
      for (const locale of LOCALES) {
        // Same shard gate as the render loops above.
        if (!shouldEmitLocale(locale)) { skippedLocaleRenders += 1; continue; }
        const detailHref = detailHrefFor(locale);
        await emit(() => renderEventsIndexPage({ locale, cantonStats, events: all, dateStamp, weekendDays, distDir, detailHref }));
      }

      const historicalArchivePageCount = Math.ceil(historicalDetailEntries.length / HISTORICAL_ARCHIVE_PAGE_SIZE);
      for (const locale of LOCALES) {
        if (!shouldEmitLocale(locale)) {
          skippedLocaleRenders += historicalArchivePageCount;
          continue;
        }
        for (let page = 1; page <= historicalArchivePageCount; page += 1) {
          await emit(() => renderHistoricalEventsArchivePage({
            locale,
            entries: historicalDetailEntries,
            page,
            pageCount: historicalArchivePageCount,
            distDir,
          }));
        }
      }

      // Upcoming and ended detail URLs are kept in separate sitemaps. Each
      // family lists only URLs that cleared the rendered-content floor; ended
      // details remain in the archive sitemap after their endDate. Lastmod is the
      // recorded content change, never the event date.
      const detailContentIndexable = (entry: { canton: string; comune: string; slug: string }): boolean => {
        const wordCount = detailMinWordCounts.get(detailKey(entry.canton, entry.comune, entry.slug));
        // A locale shard that did not render this URL cannot contribute a
        // verdict. The owning shard records it; preserve the existing
        // cross-shard sitemap assembly until that shard's output is merged.
        return wordCount === undefined || wordCount >= MIN_INDEXABLE_WORDS;
      };
      const detailEntries = [...detailSlugs.values()].filter((entry) => demandIndexable(entry, false) && detailContentIndexable(entry));
      const historicalSitemapEntries = historicalDetailEntries.filter((entry) => demandIndexable(entry, true) && detailContentIndexable(entry));
      console.log(`[events-seo] upcoming detail pages in sitemap: ${detailEntries.length}/${detailSlugs.size}; historical detail pages in archive sitemap: ${historicalSitemapEntries.length}/${historicalDetailEntries.length}`);
      const eventSitemaps = buildEventSitemaps(perCantonSitemap, detailEntries);
      // Low-yield family (9.8 % of its URLs ever get an impression, F8b).
      // SITEMAP MEMBERSHIP ONLY: every archived detail above is rendered,
      // linked from the archive pages and published as before.
      const lowYieldRule = createLowYieldSitemapRule(
        'eventi-storici',
        lowYieldSitemapEvidenceFrom(getTrafficEvidenceFilter(rootDir), lowYieldSitemapNowMs(BUILD_DATE_STAMP)),
      );
      const lowYieldHistorical = { rule: lowYieldRule, nowMs: lowYieldSitemapNowMs(BUILD_DATE_STAMP), legacyPaths: historicalLegacyPaths };
      const historicalSitemapXml = buildHistoricalSitemap(historicalSitemapEntries, historicalArchivePageCount, lowYieldHistorical);
      console.log(`\x1b[36m[events-pages]\x1b[0m ${lowYieldRule.summary()}`);
      fs.mkdirSync(distDir, { recursive: true });
      // Receipt of the rule's `left-out` decisions for the coverage ratchet.
      writeLowYieldLeftOutReceipts({ distDir, family: 'events', leftOutPaths: lowYieldRule.leftOutPaths });
      // Same schema and folder, own family key: only hub URLs, never event details.
      writeLowYieldLeftOutReceipts({ distDir, family: SITEMAP_NOINDEX_HUB_RECEIPT_FAMILIES.events, leftOutPaths: [...noindexHubPaths] });
      // Upcoming details the demand gate set noindex,follow in this build.
      writeDemandNoindexReceipts(distDir, detailSlugs.values(), demandIndexable);
      for (const [file, xml] of eventSitemaps) fs.writeFileSync(path.join(distDir, file), xml, 'utf-8');
      if (historicalArchivePageCount > 0) {
        fs.writeFileSync(path.join(distDir, HISTORICAL_SITEMAP_NAME), historicalSitemapXml, 'utf-8');
      } else {
        fs.rmSync(path.join(distDir, HISTORICAL_SITEMAP_NAME), { force: true });
      }

      const staleSlugRedirects = pruneStaleEventSlugRedirects(distDir, expectedSlugRedirectPaths);
      if (staleSlugRedirects.length) {
        console.log(`\x1b[36m[events-pages]\x1b[0m Removed ${staleSlugRedirects.length} stale event slug bridge file(s)`);
      }

      const t0 = Date.now();
      const flushed = await collector.flush();
      replaceEmittedEventArchivePaths(municipalArchivePaths);

      // Inbound BFS links must be injected AFTER staticPagesPlugin has emitted
      // the hub index.html files (enforce:'post' + this await). Patch every
      // locale's hubs so en/de/fr event hubs are reachable by internal link,
      // not only via sitemap/hreflang.
      await staticPagesFlushed;
      const reached: Locale[] = [];
      const archiveReached: Locale[] = [];
      for (const locale of LOCALES) {
        const archivePath = historicalArchivePageCount > 0 ? historicalEventsArchivePath(locale) : null;
        const archiveOk = HISTORICAL_ARCHIVE_INBOUND_PAGES[locale]
          .map((rel) => patchHistoricalEventsArchiveLink(distDir, rel, locale, archivePath))
          .some(Boolean);
        if (archiveOk && archivePath) archiveReached.push(locale);
        const ok = INBOUND_HUBS[locale].map((rel) => patchInboundLink(distDir, rel, locale)).some(Boolean);
        if (ok) reached.push(locale);
      }
      const missing = LOCALES.filter((l) => !reached.includes(l));
      if (missing.length) {
        console.log(`\x1b[33m[events-pages]\x1b[0m WARNING: no inbound hub link injected for locale(s) ${missing.join(',')} — events hub reachable only via sitemap`);
      }
      const missingArchive = historicalArchivePageCount > 0 ? LOCALES.filter((locale) => !archiveReached.includes(locale)) : [];
      if (missingArchive.length) {
        console.log(`\x1b[33m[events-pages]\x1b[0m WARNING: no historical archive link injected for locale(s) ${missingArchive.join(',')} — historical details may be unreachable`);
      }

      console.log(
        `\x1b[36m[events-pages]\x1b[0m Generated ${pagesWritten} pages (${totalComuni} comuni × ${cantons.length} canton(s) × ${LOCALES.length} locales + hubs, ${historicalArchivePageCount} historical archive page(s)) from ${all.length} events — flushed ${flushed} files in ${((Date.now() - t0) / 1000).toFixed(1)}s${thinPages ? ` (${thinPages} thin → noindex)` : ''} — inbound link locales: ${reached.join(',') || 'none'}${historicalArchivePageCount ? `, historical archive link locales: ${archiveReached.join(',') || 'none'}` : ''}${EMIT_ALL_LOCALES ? '' : `, ${skippedLocaleRenders} non-owned-locale renders skipped`} — closeBundle ${((performance.now() - pluginStartedAt) / 1000).toFixed(1)}s`,
      );
    },
  };
}
