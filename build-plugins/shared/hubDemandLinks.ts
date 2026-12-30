/**
 * Links of a canton job hub, chosen by measured demand.
 *
 * Every hub (`/cerca-lavoro-<canton>/` and its en/de/fr mirrors) used to pick
 * its links by inventory or, for the saved searches, alphabetically: the Ticino
 * hub gave 530 of its 1,461 links to search pages without one impression. The
 * demand is already in the repo, refreshed daily: `data/evidence-index.json`
 * (`gsc.pages` impressions, `gsc.pageClicks` clicks, 90 days). Here the hub's
 * own pages are ranked on it, and a target is kept only when the HTML this build
 * wrote for it is a listing page, indexable, self-canonical and not empty.
 *
 * No usable evidence → no ranked links; the hub keeps its inventory navigators.
 */
import fs from 'node:fs';
import np from 'node:path';
import cantonSlugFile from '../../data/canton-url-slugs.json';
import { getSearchSlugPrefix } from '../../services/relatedSearchClusters';
import { COPY } from '../relatedSearchClustersData';
import { HUB_SLUG_BY_LOCALE } from '../seoHubsData';
import {
  AGGREGATE_KEY,
  ALL_CANTON_CODES,
  resolveCantonFromSection,
  resolveCantonGroup,
  resolveCantonSection,
  resolveKnownJobCanton,
  type CantonLocale,
} from './cantonSection';
import { escHtml } from './htmlEscape';
import { buildGscDemandEvidence } from './trafficEvidenceFilter';

/** Left by the hub renderers, filled or removed by hubDemandLinksPlugin. */
export const HUB_DEMAND_LINKS_SLOT = '<section data-hub-demand-links-slot hidden></section>';
export const HUB_DEMAND_LINKS_MARKER = 'data-hub-demand-links';
/** Left directly after the national canton list; the same plugin fills it. */
export const SWISS_CANTON_DETAIL_NAV_SLOT_MARKER = 'data-swiss-canton-detail-nav-slot';
export const SWISS_CANTON_DETAIL_NAV_SLOT = `<section ${SWISS_CANTON_DETAIL_NAV_SLOT_MARKER} hidden></section>`;
/** A longer list stops being a choice. */
export const HUB_DEMAND_LINKS_LIMIT = 24;
/** Below this a page has been shown by chance, not searched for. */
const MIN_IMPRESSIONS = 10;
const PAGINATION_SLUG = /^(?:pagina|page|seite)-\d+$/;

export interface HubDemandPage {
  readonly path: string;
  readonly clicks: number;
  readonly impressions: number;
}

export interface HubDemand {
  /** Pages of each hub, best first, keyed by {@link hubDemandKey}. */
  readonly byHub: ReadonlyMap<string, readonly HubDemandPage[]>;
  /** Why there is no ranking (build log); empty when there is one. */
  readonly dormantReason: string;
}

/** Every section with a hub page: the canton URL groups and the national one. */
export const HUB_CANTONS: readonly string[] = [...ALL_CANTON_CODES, AGGREGATE_KEY];

export const hubDemandKey = (locale: CantonLocale, canton: string): string => `${locale}|${canton}`;

export function hubPath(locale: CantonLocale, canton: string): string {
  return `${locale === 'it' ? '' : `/${locale}`}/${resolveCantonSection(locale, canton)}/`;
}

/** «zurigo», «zurich», «zuerich» → ZH. */
const CANTON_BY_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries(cantonSlugFile.cantons as Record<string, Record<CantonLocale, string>>)
    .flatMap(([canton, names]) => (['it', 'en', 'de', 'fr'] as const).map((locale) => [names[locale], canton] as const)),
);

/** `resolveKnownJobCanton` scans every known place: ask once per place. */
const cantonByPlace = new Map<string, string | null>();
function cantonOfPlace(place: string): string | null {
  const known = cantonByPlace.get(place);
  if (known !== undefined) return known;
  const canton = CANTON_BY_NAME.get(place) ?? resolveKnownJobCanton({ location: place.replace(/-/g, ' ') });
  const group = canton ? resolveCantonGroup(canton) : null;
  cantonByPlace.set(place, group);
  return group;
}

/** Canton a saved search is about, read from the place that closes its slug. */
export function cantonOfSearchSlug(locale: CantonLocale, slug: string): string | null {
  const prefix = `${getSearchSlugPrefix(locale)}-`;
  if (!slug.startsWith(prefix)) return null;
  const words = slug.slice(prefix.length).split('-');
  for (let size = Math.min(3, words.length); size > 0; size--) {
    const canton = cantonOfPlace(words.slice(-size).join('-'));
    if (canton) return canton;
  }
  return null;
}

interface EvidenceFile {
  windowDays?: number;
  gsc?: { pages?: Record<string, number>; pageClicks?: Record<string, number>; error?: string };
}

/** Rank the pages of every hub. Pure: the evidence is the parsed JSON file. */
export function buildHubDemand(evidence: EvidenceFile | null): HubDemand {
  // Same trust rules as the noindex gate: 90-day window, complete page pass.
  const gate = buildGscDemandEvidence(evidence as Parameters<typeof buildGscDemandEvidence>[0]);
  if (!gate.active) return { byHub: new Map(), dormantReason: gate.dormantReason };
  gate.release();

  const sections = new Map<string, string | null>();
  const pages = new Map<string, { path: string; clicks: number; impressions: number; hubs: string[] }>();
  const collect = (rawPath: string, field: 'clicks' | 'impressions', value: number): void => {
    const segments = rawPath.split('/').filter(Boolean);
    const locale = (['en', 'de', 'fr'] as const).find((candidate) => candidate === segments[0]) ?? 'it';
    if (segments.length !== (locale === 'it' ? 2 : 3)) return;
    const [section, slug] = segments.slice(-2);
    const sectionKey = hubDemandKey(locale, section);
    let canton = sections.get(sectionKey);
    if (canton === undefined) {
      canton = resolveCantonFromSection(locale, section) ?? null;
      sections.set(sectionKey, canton);
    }
    if (!canton || PAGINATION_SLUG.test(slug) || slug === getSearchSlugPrefix(locale)
      || Object.values(HUB_SLUG_BY_LOCALE[locale]).includes(slug)) return;
    const path = `/${segments.join('/')}/`;
    let page = pages.get(path);
    if (!page) {
      // Saved searches live under the national section: each also serves the
      // hub of the canton it names.
      const searchCanton = canton === AGGREGATE_KEY ? cantonOfSearchSlug(locale, slug) : null;
      page = {
        path,
        clicks: 0,
        impressions: 0,
        hubs: [canton, ...(searchCanton ? [searchCanton] : [])].map((key) => hubDemandKey(locale, key)),
      };
      pages.set(path, page);
    }
    page[field] += Number(value) || 0;
  };
  for (const [path, impressions] of Object.entries(evidence?.gsc?.pages ?? {})) collect(path, 'impressions', impressions);
  for (const [path, clicks] of Object.entries(evidence?.gsc?.pageClicks ?? {})) collect(path, 'clicks', clicks);

  const byHub = new Map<string, HubDemandPage[]>();
  for (const { hubs, ...page } of pages.values()) {
    if (page.clicks === 0 && page.impressions < MIN_IMPRESSIONS) continue;
    for (const hub of hubs) {
      const list = byHub.get(hub);
      if (list) list.push(page);
      else byHub.set(hub, [page]);
    }
  }
  for (const list of byHub.values()) {
    list.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.path.localeCompare(b.path));
  }
  return { byHub, dormantReason: '' };
}

export function readHubDemand(rootDir: string): HubDemand {
  try {
    return buildHubDemand(JSON.parse(fs.readFileSync(np.join(rootDir, 'data', 'evidence-index.json'), 'utf-8')));
  } catch (error) {
    return { byHub: new Map(), dormantReason: `evidence-index.json unreadable: ${(error as Error).message}` };
  }
}

/** The page's own H1 without the figures that change every day. */
export function labelFromHeading(heading: string): string {
  const text = heading
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s*\([^()]*\d[^()]*\)/g, '')
    .replace(/\s*(?:[—–:]|\s-)\s*\d[^—–:]*$/, '')
    .replace(/^\d[\d.,'’\s]*\s+(?=\D)/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The H1 of `html` as anchor text, or `null` when the page is out of the index or canonical elsewhere. */
export function indexablePageLabel(html: string, path: string): string | null {
  if (/<meta\s+name="?robots"?\s+content="?[^">]*noindex/i.test(html)) return null;
  const canonical = html.match(/<link\s+rel="?canonical"?\s+href="?([^">\s]+)/i)?.[1];
  if (!canonical || new URL(canonical, 'https://frontaliereticino.ch').pathname !== path) return null;
  const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '';
  if (/^\s*0\s/.test(heading)) return null;
  return labelFromHeading(heading) || null;
}

/**
 * Anchor text for `html` as a hub link, or `null` when it must not be linked:
 * a single ad, a page out of the index or canonical elsewhere, an empty list.
 */
export function hubLinkLabel(html: string, path: string): string | null {
  if (/"@type":\s*"JobPosting"/.test(html)) return null;
  const isSearch = /\/(?:ricerca|search|suche|recherche)-[^/]+\/$/.test(path);
  if (!isSearch && !/"@type":\s*"(?:CollectionPage|ItemList)"/.test(html)) return null;
  if (/"numberOfItems":\s*0\b/.test(html)) return null;
  return indexablePageLabel(html, path);
}

const HEADING: Record<CantonLocale, string> = {
  it: 'Le pagine di lavoro più cercate',
  en: 'Most searched job pages',
  de: 'Meistgesuchte Stellenseiten',
  fr: "Pages d'emploi les plus recherchées",
};

export function renderHubDemandLinks({ locale, links, searchIndexPath }: {
  locale: CantonLocale;
  links: readonly { path: string; label: string }[];
  /** The one link to the index of saved searches; omitted when not emitted. */
  searchIndexPath?: string;
}): string {
  if (links.length === 0 && !searchIndexPath) return '';
  const heading = escHtml(HEADING[locale]);
  const ranked = links.length > 0
    ? `<h2 class="s-iEVPhz">${heading}</h2><nav class="s-6_t7LY" aria-label="${heading}">`
      + links.map(({ path, label }) => `<a href="${escHtml(path)}" class="jbx-l">${escHtml(label)}</a>`).join('')
      + '</nav>'
    : '';
  const searches = searchIndexPath
    ? `<nav class="s-4FS1gg" data-related-search-hub-link="1" aria-label="${escHtml(COPY[locale].searchBreadcrumb)}">`
      + `<a class="s-chub" href="${escHtml(searchIndexPath)}">${escHtml(COPY[locale].hubH1)}</a></nav>`
    : '';
  return `<section ${HUB_DEMAND_LINKS_MARKER}>${ranked}${searches}</section>`;
}
