/**
 * profession x city landing pages (issue #4301 TI cities, #4488 major CH
 * cities, then every Swiss municipality).
 *
 * Emits `/lavoro-{city}-{role}/` (+ /en/jobs-, /de/arbeit-, /fr/travail-)
 * for the municipalities of professionCityData.ts, the 29 professions of the
 * canton family and the city-only ones of professionCityRoles.ts. Which pairs get a page is decided by {@link decideProfessionCityPair}: a
 * pair enters at MIN_JOBS real active jobs (or one job plus 90-day GSC demand)
 * and, once its URL reached a sitemap, stays while at least one job is left.
 * Mined evidence for the TI gap: data/search-location-gaps.json
 * (scripts/mine-search-location-gaps.mjs) — real on-site search terms like
 * "ingegnere lugano" / "autista bellinzona"; the extra-TI demand
 * (e.g. "ergoterapista zurigo") is visible in
 * data/profession-keyword-opportunities.json.
 *
 * Modeled directly on professionCantonLandings.ts: same
 * all-or-nothing 4-locale word-count guard, same below-floor bridge
 * pattern — except the bridge target here is the always-live city hub
 * (cityHubTarget → TI legacy `/cerca-lavoro-ticino/{city}/` or canton-aware
 * `/cerca-lavoro-{canton}/{city}/`), which jobsSeoPagesPlugin.ts emits
 * unconditionally per (canton, city, locale) regardless of that city's own
 * job count (falls back to canton-wide jobs as filler when empty), making it
 * a safe always-live redirect target — the same role salaryStatsBridge.ts's
 * target plays for the canton family.
 */
import type { Plugin } from 'vite';
import fs from 'node:fs';
import np from 'node:path';

import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords, buildCanonicalBridgePage, DRIVEBY_AD_SNIPPET } from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { adSlotHtml, endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { WriteCollector } from './batchWrite';
import { renderHreflangTags, type HreflangPaths } from './shared/hreflang';
import { buildDayStampIso } from './shared/buildDayStamp';
import { cleanSitemapFiles } from './shared/distNamespaceCleanup';
import { CITY_HUB_LOCALE_PREFIX } from './cityJobsHub';
import { frenchTheCanton } from '../services/cantonList';
import { getCantonDisplayName } from './shared/cantonDisplay';
import { resolveCantonSection } from './shared/cantonSection';
import { professionSalaryPresentation } from './shared/professionSalaryPresentation';
import {
  aggregateProfessionJobsByCanton,
  aggregateProfessionJobsByCity,
  countRecentlyExpiredProfessionJobsByCity,
  type ProfessionJobsSnapshot,
  type ProfessionCitySnapshots,
} from './professionJobsAggregate';
import {
  PROFESSION_IDS,
  PROFESSION_LOCALES,
  PROFESSION_LOCALE_PREFIX,
  buildProfessionLandingPath,
  type ProfessionId,
  type ProfessionLocale,
} from './professionLandingsData';
import {
  buildProfessionCityPath,
  PROFESSION_CITY_BASELINE_IDS,
  PROFESSION_CITY_BASELINE_KEYS,
  PROFESSION_CITY_IDS,
  PROFESSION_CITY_KEYS,
  getProfessionCityDef,
  recordProfessionCityPages,
  recordProfessionCityWrittenPaths,
  type ProfessionCityDef,
  type ProfessionCityPageRef,
} from './professionCityData';
import { isCityOnlyProfessionId, type ProfessionCityId } from './professionCityRoles';
import { buildProfessionCantonPath, isProfessionCantonPath } from './professionCantonData';
import {
  BREADCRUMB_CLASS,
  BREADCRUMB_LINK_CLASS,
  CTA_PRIMARY_CLASS,
  renderStatGrid,
  pickStatTileTone,
  differentiateH1FromTitle,
} from './shared/seoContentTokens';
import { resolveProfessionCitiesFlushed } from './shared/buildSignals';
import { shouldEmitLocale } from './shared/localeEmitFilter';
import {
  renderProfessionCityInsights,
  renderProfessionCityOffers,
} from './professionCityInsights';
import {
  fitPlacePrepositions,
  germanRoleOpenings,
  professionCityHeadlineName,
  professionCityName,
  professionCityRoleInSentence,
  professionCityRoleName,
  professionCitySearchRole,
} from './professionCityNames';
import { formatUpdatedSentence } from './shared/humanDate';
import { composePlaceTitle, TITLE_MAX_CHARS } from './shared/titleSuffix';
import { getJobBoardSlugForCanton } from '../services/jobBoardSlugs';
import { getTrafficEvidenceFilter } from './shared/trafficEvidenceFilter';
import { frenchOf } from './shared/roleGrammar';
import {
  buildProfessionJourneyAlertHref,
  buildProfessionJourneyNetHrefForLocale,
  buildProfessionJourneySearchHref,
  PROFESSION_JOURNEY_ANCHORS,
  renderProfessionCompaniesEmptyState,
  renderProfessionJourney,
} from './shared/professionJourney';
import { readAlertPlaceOffer } from '../services/jobAlertPlaceOffer';

/** Real active jobs a (city, profession) pair needs to get a page the first time. */
const MIN_JOBS = 3;
/** Window of expired jobs that still earns an unpublished pair a bridge. */
const EXPIRED_BRIDGE_DAYS = 14;
/**
 * The 11 cities × 24 professions have always had a file (page or bridge).
 * Cities and professions added later get no file for a pair that never had a
 * reason to exist.
 */
const BASELINE_CITY_KEYS: ReadonlySet<string> = new Set(PROFESSION_CITY_BASELINE_KEYS);
const BASELINE_IDS: ReadonlySet<ProfessionCityId> = new Set(PROFESSION_CITY_BASELINE_IDS);
const SITEMAP_FILE = 'sitemap-profession-cities.xml';
/** Below this many offers the page suggests turning on the job alert. */
const SHORT_LIST_BELOW = 5;

export type ProfessionCityDecision = 'page' | 'bridge' | 'none';

/**
 * What one (city, profession) pair gets in this build.
 *
 * 1. MIN_JOBS active jobs, or demand in Search Console with at least one: page.
 * 2. Published before and at least one job left: page (no flapping).
 * 3. Otherwise a bridge, if it was published, or had MIN_JOBS between active
 *    and recently expired jobs (the publication ledger can lag), or belongs to
 *    the cities whose URLs all exist already.
 * 4. Otherwise no file. A pair with zero jobs never gets a page.
 */
export function decideProfessionCityPair(input: {
  liveCount: number;
  demandProtected: boolean;
  /** A non-canton URL of the pair ever reached a sitemap. */
  published: boolean;
  baselineCity: boolean;
  /** Read only when nothing else decides. */
  recentlyExpired: () => number;
}): ProfessionCityDecision {
  const { liveCount, demandProtected, published, baselineCity, recentlyExpired } = input;
  if (liveCount >= MIN_JOBS || (liveCount >= 1 && demandProtected)) return 'page';
  if (liveCount >= 1 && published) return 'page';
  if (published || baselineCity || liveCount + recentlyExpired() >= MIN_JOBS) return 'bridge';
  return 'none';
}

const OG_LOCALE: Record<ProfessionLocale, string> = {
  it: 'it_CH', en: 'en_US', de: 'de_CH', fr: 'fr_CH',
};

/** Canton keys that stand for two half-cantons counted together. */
type MergedCantons = 'BASILEA' | 'APPENZELLO';

function mergedCantonsOf(cantonUrlKey: string): MergedCantons | undefined {
  return cantonUrlKey === 'BASILEA' || cantonUrlKey === 'APPENZELLO' ? cantonUrlKey : undefined;
}

interface Copy {
  eyebrow: string;
  /** `role` is the in-sentence form. */
  h1: (role: string, city: string, count: number) => string;
  tileLive: string;
  tileFresh: string;
  employersHeading: (city: string) => string;
  /** Lead sentence of the employer list, so the names read as prose and not only as pills. */
  employersLead: (role: string, city: string, list: string) => string;
  /**
   * Link under the offer list to the text search of the canton list; `role` is
   * the in-sentence form. No number: the search also finds nearby openings.
   */
  moreOffers: (role: string, city: string) => string;
  cta: (city: string) => string;
  /** Alert link when the sender reads «role city»; `role` is the in-sentence form. */
  alertCta: (role: string, city: string) => string;
  breadcrumbHome: string;
  breadcrumbTicino: string;
  /** `<title>` candidates, longest first; `role` capitalised, `sentenceRole` not. */
  titles: (role: string, sentenceRole: string, city: string, count: number) => string[];
  metaDesc: (count: number, role: string, city: string) => string;
  /**
   * Listings of the profession in the whole canton, reposts counted. Never a
   * difference with the city figure: neighbourhoods fall outside it.
   * `merged` when the count adds up the two half-cantons of that name.
   */
  cantonTotal: (role: string, count: number, merged?: MergedCantons) => string;
  /** How to read the offer list; `role` is the in-sentence form. */
  listNote: (role: string, city: string) => string;
  /** Added under a list of fewer than SHORT_LIST_BELOW offers. */
  fewOffers: string;
  /** Link to the canton page of the profession; `canton` is null for Ticino. */
  cantonLink: (role: string, sentenceRole: string, canton: string | null) => string;
}

const COPY: Record<ProfessionLocale, Copy> = {
  it: {
    eyebrow: 'Offerte di lavoro per professione',
    h1: (r, c, n) => `Lavoro come ${r} a ${c}: ${n === 1 ? '1 offerta' : `${n} offerte`}`,
    tileLive: 'Offerte attive',
    tileFresh: 'Pubblicate (30 gg)',
    employersHeading: (c) => `Chi assume a ${c}`,
    employersLead: (r, c, list) => `Datori di lavoro con più offerte attive per ${r} a ${c}: ${list}.`,
    moreOffers: (r, c) => `Cerca altre offerte da ${r} a ${c}`,
    cta: (c) => `Vedi tutte le offerte a ${c}`,
    alertCta: (r, c) => `Avvisami per ${r} a ${c}`,
    breadcrumbHome: 'Home',
    breadcrumbTicino: 'Ticino',
    titles: (r, _s, c, n) => {
      const count = n === 1 ? '1 offerta' : `${n} offerte`;
      return [`${r} a ${c}: ${count} di lavoro`, `${r} a ${c}: ${count}`, `${r} a ${c}`];
    },
    metaDesc: (n, r, c) => `${n === 1 ? '1 offerta' : `${n} offerte`} per ${r} a ${c}: datori reali, fonti salariali e candidatura diretta. Aggiornato ogni giorno.`,
    cantonTotal: (r, n, merged) => {
      const where = merged ? `Nei due cantoni di ${merged === 'BASILEA' ? 'Basilea' : 'Appenzello'}` : 'Nell’intero cantone';
      return n === 1
        ? `${where} c’è un solo annuncio attivo per ${r}.`
        : `${where} gli annunci attivi per ${r} sono ${n}, comprese le ripubblicazioni.`;
    },
    listNote: (r, c) => `L’elenco raccoglie gli annunci attivi per ${r} a ${c}: data di pubblicazione, contratto e stipendio compaiono solo quando l’annuncio li dichiara, e lo stesso ruolo ripubblicato dallo stesso datore nella stessa località è mostrato una volta sola. Ogni riga apre la scheda con il testo dell’annuncio e il modo per candidarsi.`,
    fewOffers: 'Con poche offerte conviene attivare l’avviso, per sapere quando ne escono di nuove.',
    cantonLink: (_r, s, c) => `Lavoro come ${s} ${c ? `nel Canton ${c}` : 'in Ticino'}`,
  },
  en: {
    eyebrow: 'Jobs by profession',
    h1: (r, c, n) => `${n} ${r} ${n === 1 ? 'job' : 'jobs'} in ${c}`,
    tileLive: 'Active openings',
    tileFresh: 'Posted (30 days)',
    employersHeading: (c) => `Who is hiring in ${c}`,
    employersLead: (r, c, list) => `Employers with the most active ${r} openings in ${c}: ${list}.`,
    moreOffers: (r, c) => `Search more ${r} jobs in ${c}`,
    cta: (c) => `See all openings in ${c}`,
    alertCta: (r, c) => `Alert me about ${r} jobs in ${c}`,
    breadcrumbHome: 'Home',
    breadcrumbTicino: 'Ticino',
    titles: (r, _s, c, n) => {
      const jobs = n === 1 ? 'job' : 'jobs';
      return [`${r} ${jobs} in ${c}: ${n === 1 ? '1 opening' : `${n} openings`}`, `${r} ${jobs} in ${c} (${n})`, `${r} ${jobs} in ${c}`];
    },
    metaDesc: (n, r, c) => `${n} ${r} ${n === 1 ? 'opening' : 'openings'} in ${c}: real employers, salary sources and direct apply. Updated daily.`,
    cantonTotal: (r, n, merged) => {
      const where = merged ? `Across the two ${merged === 'BASILEA' ? 'Basel' : 'Appenzell'} cantons` : 'Across the whole canton';
      return n === 1
        ? `${where} there is only one active ${r} listing.`
        : `${where} there are ${n} active ${r} listings, reposts included.`;
    },
    listNote: (r, c) => `This list gathers the active ${r} listings in ${c}: publication date, contract type and salary appear only when the listing states them, and a role reposted by the same employer in the same place is shown once. Each row opens the full listing with its description and a way to apply.`,
    fewOffers: 'With only a few openings, turn on the new-job alert to hear when others are published.',
    cantonLink: (r, _s, c) => `${r} jobs in ${c ? `Canton ${c}` : 'Ticino'}`,
  },
  de: {
    eyebrow: 'Stellen nach Beruf',
    h1: (r, c, n) => `${n} ${germanRoleOpenings(r, n === 1 ? 'Stelle' : 'Stellen')} in ${c}`,
    tileLive: 'Aktive Stellen',
    tileFresh: 'Veröffentlicht (30 Tage)',
    employersHeading: (c) => `Wer in ${c} einstellt`,
    employersLead: (r, c, list) => `Arbeitgeber mit den meisten aktiven Stellen als ${r} in ${c}: ${list}.`,
    moreOffers: (r, c) => `Weitere Stellen als ${r} in ${c} suchen`,
    cta: (c) => `Alle Stellen in ${c} ansehen`,
    alertCta: (r, c) => `Alert für ${r} in ${c} erhalten`,
    breadcrumbHome: 'Home',
    breadcrumbTicino: 'Tessin',
    titles: (r, _s, c, n) => {
      const jobs = n === 1 ? 'Job' : 'Jobs';
      return [`${r} ${jobs} in ${c}: ${n === 1 ? '1 offene Stelle' : `${n} offene Stellen`}`, `${r} ${jobs} in ${c} (${n})`, `${r} ${jobs} in ${c}`];
    },
    metaDesc: (n, r, c) => `${n} ${germanRoleOpenings(r, n === 1 ? 'Stelle' : 'Stellen')} in ${c}: echte Arbeitgeber, Lohnquellen und Direktbewerbung. Täglich aktualisiert.`,
    cantonTotal: (r, n, merged) => {
      const where = merged ? `In den beiden ${merged === 'BASILEA' ? 'Basler' : 'Appenzeller'} Kantonen` : 'Im ganzen Kanton';
      return n === 1
        ? `${where} gibt es nur ein aktives Inserat als ${r}.`
        : `${where} gibt es ${n} aktive Inserate als ${r}, erneute Ausschreibungen mitgezählt.`;
    },
    listNote: (r, c) => `Die Liste sammelt die aktiven Stellen als ${r} in ${c}: Veröffentlichungsdatum, Vertragsart und Lohn erscheinen nur, wenn das Inserat sie nennt, und eine Stelle, die derselbe Arbeitgeber am selben Ort erneut ausschreibt, wird nur einmal gezeigt. Jede Zeile öffnet das Inserat mit Beschreibung und Bewerbungsmöglichkeit.`,
    fewOffers: 'Bei wenigen Stellen lohnt sich die Benachrichtigung, damit Sie neue Inserate nicht verpassen.',
    cantonLink: (r, _s, c) => `${germanRoleOpenings(r, 'Stellen')} ${c ? `im Kanton ${c}` : 'im Tessin'}`,
  },
  fr: {
    eyebrow: 'Emplois par profession',
    h1: (r, c, n) => `${n} ${n === 1 ? 'offre' : 'offres'} d’emploi ${r} à ${c}`,
    tileLive: 'Offres actives',
    tileFresh: 'Publiées (30 j)',
    employersHeading: (c) => `Qui recrute à ${c}`,
    employersLead: (r, c, list) => `Employeurs avec le plus d'offres actives pour ${r} à ${c} : ${list}.`,
    moreOffers: (r, c) => `Chercher d’autres offres ${frenchOf(r)} à ${c}`,
    cta: (c) => `Voir toutes les offres à ${c}`,
    alertCta: (r, c) => `M’alerter pour ${r} à ${c}`,
    breadcrumbHome: 'Accueil',
    breadcrumbTicino: 'Tessin',
    titles: (_r, s, c, n) => [`Emploi ${s} à ${c} : ${n === 1 ? '1 offre' : `${n} offres`}`, `Emploi ${s} à ${c} (${n})`, `Emploi ${s} à ${c}`],
    metaDesc: (n, r, c) => `${n} ${n === 1 ? 'offre' : 'offres'} ${r} à ${c} : employeurs réels, sources salariales et candidature directe. Mis à jour chaque jour.`,
    cantonTotal: (r, n, merged) => {
      const where = merged ? `Dans les deux cantons ${merged === 'BASILEA' ? 'de Bâle' : 'd’Appenzell'}` : 'Dans l’ensemble du canton';
      return n === 1
        ? `${where}, on compte une seule annonce active pour ${r}.`
        : `${where}, on compte ${n} annonces actives pour ${r}, republications comprises.`;
    },
    listNote: (r, c) => `La liste réunit les offres actives pour ${r} à ${c} : date de publication, contrat et salaire n’apparaissent que si l’annonce les indique, et un poste republié par le même employeur au même endroit n’est affiché qu’une fois. Chaque ligne ouvre l’annonce avec sa description et le moyen de postuler.`,
    fewOffers: 'Quand les offres sont rares, activez l’alerte pour savoir quand de nouvelles paraissent.',
    cantonLink: (_r, s, c) => `Emploi ${s} ${c ? `dans ${frenchTheCanton(c)}` : 'au Tessin'}`,
  },
};

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The shared journey markup is indented and wraps each label in a span that
 * changes nothing on these pills. Both weigh on the text-to-HTML ratio.
 */
function compactJourneyMarkup(html: string): string {
  return html
    .replace(/>\s*<span class="min-w-0">([^<]*)<\/span>\s*<\/a>/g, '>$1</a>')
    .replace(/>\s+</g, '><');
}

function resolveCityDef(cityKey: string): ProfessionCityDef {
  const def = getProfessionCityDef(cityKey);
  if (!def) throw new Error(`[profession-cities] unknown city: ${cityKey}`);
  return def;
}

/**
 * Always-live city hub path — the below-floor bridge + CTA target:
 * `/cerca-lavoro-{canton}/{city}/` (`ticino` for the Ticino municipalities),
 * which jobsSeoPagesPlugin.ts emits for every (municipality, locale) whatever
 * its job count.
 */
export function professionCityHubPath(locale: ProfessionLocale, def: ProfessionCityDef): string {
  return `${CITY_HUB_LOCALE_PREFIX[locale]}/${resolveCantonSection(locale, def.cantonUrlKey)}/${def.hubSlug}/`.replace(
    /\/+/g,
    '/',
  );
}

/**
 * The canton page of a profession, only when it is a full page: the same job
 * floor as the canton family (Ticino uses its own landings, 24 professions).
 */
function cantonProfessionPath(
  locale: ProfessionLocale,
  def: ProfessionCityDef,
  id: ProfessionCityId,
  cantonLiveCount: number,
): string | undefined {
  // City-only professions have no canton page to point at.
  if (cantonLiveCount < MIN_JOBS || isCityOnlyProfessionId(id)) return undefined;
  if (def.cantonUrlKey !== 'TI') return buildProfessionCantonPath(locale, def.cantonUrlKey, id);
  return BASELINE_IDS.has(id) ? buildProfessionLandingPath(locale, id as ProfessionId) : undefined;
}

/** Canton section root (`/cerca-lavoro-{canton}/`) — the non-TI breadcrumb crumb target. */
function cantonSectionRoot(locale: ProfessionLocale, def: ProfessionCityDef): string {
  return `${CITY_HUB_LOCALE_PREFIX[locale]}/${resolveCantonSection(locale, def.cantonUrlKey)}/`.replace(/\/+/g, '/');
}

interface BridgeCopy {
  title: (role: string, city: string) => string;
  body: (role: string, city: string) => string;
  cta: (city: string) => string;
}

const BRIDGE_COPY: Record<ProfessionLocale, BridgeCopy> = {
  it: {
    title: (r, c) => `Lavoro ${r} ${c}`,
    body: (r, c) => `Al momento non ci sono abbastanza offerte attive per ${r} a ${c} da mostrare una pagina dedicata. Consulta tutte le offerte attive a ${c}.`,
    cta: (c) => `Vai alle offerte a ${c}`,
  },
  en: {
    title: (r, c) => `${r} jobs in ${c}`,
    body: (r, c) => `There aren't enough active ${r} openings in ${c} right now for a dedicated page. See all active openings in ${c}.`,
    cta: (c) => `Go to ${c} openings`,
  },
  de: {
    title: (r, c) => `${germanRoleOpenings(r, 'Stellen')} in ${c}`,
    body: (r, c) => `In ${c} gibt es derzeit nicht genug aktive ${germanRoleOpenings(r, 'Stellen')} für eine eigene Seite. Alle aktiven Stellen in ${c} ansehen.`,
    cta: (c) => `Zu den Stellen in ${c}`,
  },
  fr: {
    title: (r, c) => `Emplois ${r} à ${c}`,
    body: (r, c) => `Il n'y a pas assez d'offres actives pour ${r} à ${c} pour une page dédiée actuellement. Consultez toutes les offres actives à ${c}.`,
    cta: (c) => `Voir les offres à ${c}`,
  },
};

/**
 * Below-floor bridge: a (city, profession) pair that doesn't meet MIN_JOBS
 * this build gets a noindex,follow canonical bridge instead of a hard 404 —
 * same rationale as professionCantonLandings.ts's renderBelowFloorBridge.
 * The bridge targets the always-live city hub (professionCityHubPath).
 */
function renderBelowFloorBridge(locale: ProfessionLocale, cityKey: string, id: ProfessionCityId): string {
  const def = resolveCityDef(cityKey);
  const cityDisplay = professionCityName(locale, cityKey, def.display);
  const role = professionCityRoleName(locale, id);
  const copy = BRIDGE_COPY[locale];
  const targetPath = professionCityHubPath(locale, def);
  const targetUrl = `${BASE_URL}${targetPath}`;
  // Every hreflang alternate points at the city hub's OWN localized URL
  // (not the below-floor page's URL) — that hub is the only guaranteed-live
  // target across all 4 locales, same invariant as salaryStatsBridge.ts.
  const hreflangEntries: Array<{ hreflang: string; href: string }> = PROFESSION_LOCALES.map((loc) => ({
    hreflang: loc,
    href: `${BASE_URL}${professionCityHubPath(loc, def)}`,
  }));
  hreflangEntries.push({ hreflang: 'x-default', href: `${BASE_URL}${professionCityHubPath('it', def)}` });
  const html = buildCanonicalBridgePage({
    canonicalUrl: targetUrl,
    pathLabel: targetPath,
    title: copy.title(role, cityDisplay),
    description: copy.body(role, cityDisplay),
    body: copy.body(role, cityDisplay),
    ctaLabel: copy.cta(cityDisplay),
    lang: locale,
    noindex: true,
    hreflangEntries,
  });
  const bridge = html.replace(
    '</head>',
    `    <meta http-equiv="refresh" content="0; url=${targetUrl}">\n  </head>`,
  );
  return fitPlacePrepositions(locale, bridge, cityDisplay);
}

export function renderProfessionCityPage(opts: {
  locale: ProfessionLocale;
  cityKey: string;
  id: ProfessionCityId;
  snapshot: ProfessionJobsSnapshot;
  /**
   * Every (city, profession) snapshot of the build — the two peer axes of the
   * insights block (#11678). Optional so a single-page caller keeps working:
   * the block then shows only this pair's own offers.
   */
  byCity?: ProfessionCitySnapshots;
  /** Which other pairs have a page to link to (default: MIN_JOBS openings). */
  hasPage?: (cityKey: string, id: ProfessionCityId) => boolean;
  /** Active openings of the profession in the whole canton, this city included. */
  cantonCount?: number;
  /** Canton page of the profession, when it has one. */
  cantonPageHref?: string;
  distDir: string;
}): { html: string; words: number } {
  const { locale, cityKey, id, snapshot, byCity, hasPage, cantonCount, cantonPageHref, distDir } = opts;
  const c = COPY[locale];
  const def = resolveCityDef(cityKey);
  const cityDisplay = professionCityName(locale, cityKey, def.display);
  const headlineCity = professionCityHeadlineName(locale, cityKey, def.display);
  const role = professionCityRoleName(locale, id);
  const sentenceRole = professionCityRoleInSentence(locale, id);
  const total = snapshot.liveCount;
  const canonicalPath = buildProfessionCityPath(locale, cityKey, id);
  const homeHref = locale === 'it' ? '/' : `${PROFESSION_LOCALE_PREFIX[locale]}/`;

  // Second breadcrumb crumb = the canton. The 5 first Ticino hubs keep the
  // 'Ticino'/'Tessin' label linked to home (issue #4301); every other city
  // links to its canton section root (`/cerca-lavoro-{canton}/`).
  const cantonCrumbLabel = def.isLegacyTi ? c.breadcrumbTicino : getCantonDisplayName(def.cantonUrlKey, locale);
  const cantonCrumbHref = def.isLegacyTi ? homeHref : cantonSectionRoot(locale, def);

  const salary = professionSalaryPresentation(locale, def.cantonBfs, snapshot.reportedSalary);

  const breadcrumb = `<nav aria-label="breadcrumb" class="${BREADCRUMB_CLASS}">
  <a href="${homeHref}" class="${BREADCRUMB_LINK_CLASS}">${esc(c.breadcrumbHome)}</a>
  <span aria-hidden="true">›</span>
  <a href="${cantonCrumbHref}" class="${BREADCRUMB_LINK_CLASS}">${esc(cantonCrumbLabel)}</a>
  <span aria-hidden="true">›</span>
  <span aria-current="page">${esc(role)} · ${esc(cityDisplay)}</span>
</nav>`;

  const tiles = renderStatGrid([
    { label: c.tileLive, value: String(snapshot.liveCount), tone: pickStatTileTone('openings', snapshot.liveCount) },
    { label: c.tileFresh, value: String(snapshot.fresh30Count), tone: pickStatTileTone('fresh', snapshot.fresh30Count) },
    { label: salary.label, value: salary.value, tone: 'accent' },
  ]);

  const andWord = { it: ' e ', en: ' and ', de: ' und ', fr: ' et ' }[locale];
  const employerNames = snapshot.topEmployers.map((e) => `${e.name} (${e.count})`);
  const employerList = employerNames.length <= 1
    ? employerNames.join('')
    : `${employerNames.slice(0, -1).join(', ')}${andWord}${employerNames[employerNames.length - 1]}`;
  // The canton list consumes q/alert; the city hub is a static overlay and does
  // not. No `location-*` segment: those URLs are served as archived job ads
  // (data/orphan-indexed-job-slugs.json), so the city goes into the search text,
  // spelled as the listings write it.
  const jobBoardPath = `${PROFESSION_LOCALE_PREFIX[locale]}/${getJobBoardSlugForCanton(def.cantonUrlKey, locale)}/`
    .replace(/\/{2,}/g, '/');
  const roleSearchHref = buildProfessionJourneySearchHref(
    jobBoardPath,
    `${professionCitySearchRole(locale, id)} ${def.plainName.toLowerCase()}`,
  );
  // The alert gets «role city»: the sender looks in the town first, then in its
  // canton. Where it cannot read the two back (a town name that is also a word)
  // it would search the whole phrase, so the role stays alone.
  const alertRole = isCityOnlyProfessionId(id) ? professionCitySearchRole(locale, id) : role.toLowerCase();
  const roleAndTown = `${alertRole} ${def.plainName}`.toLowerCase();
  const readsTown = readAlertPlaceOffer(roleAndTown, [def.cantonBfs], locale)?.role.toLowerCase()
    === alertRole.toLowerCase();
  const alertHref = buildProfessionJourneyAlertHref(jobBoardPath, readsTown ? roleAndTown : alertRole);
  const employers = snapshot.topEmployers.length > 0
    ? `<section id="${PROFESSION_JOURNEY_ANCHORS.companies}"><h2 class="s-h2">${esc(c.employersHeading(cityDisplay))}</h2>
<p class="my-2">${esc(c.employersLead(sentenceRole, cityDisplay, employerList))}</p>
<ul class="flex flex-wrap gap-2 my-2">${snapshot.topEmployers
        .map((e) => `<li class="rounded-full bg-surface-alt px-3 py-1 text-sm">${esc(e.name)} <span class="text-subtle">(${e.count})</span></li>`)
        .join('')}</ul></section>`
    : compactJourneyMarkup(renderProfessionCompaniesEmptyState(locale, roleSearchHref, role, cityDisplay));

  // CTA + prose link to the city hub itself — the always-live, broader
  // listing for this city (also the below-floor bridge target).
  const ctaHref = professionCityHubPath(locale, def);

  // Il contenuto che solo questa coppia ha: le sue offerte reali, poi la
  // stessa professione nelle altre città e le altre professioni della città
  // (#11678). Vuoto quando non c'è dato: niente sezione.
  const offers = renderProfessionCityOffers(locale, snapshot.jobs ?? snapshot.featured, def.cantonUrlKey);
  const moreOffers = total > 0
    ? `<p class="my-3"><a href="${esc(roleSearchHref)}" class="inline-block py-3 font-semibold text-accent hover:underline">${esc(c.moreOffers(sentenceRole, cityDisplay))} →</a></p>`
    : '';
  const insights = renderProfessionCityInsights({ locale, cityKey, id, byCity, hasPage, minJobs: MIN_JOBS });
  const cantonLink = cantonPageHref
    ? `<p class="my-3"><a href="${esc(cantonPageHref)}" class="inline-block py-3 text-accent hover:underline">${esc(c.cantonLink(role, sentenceRole, def.cantonUrlKey === 'TI' ? null : getCantonDisplayName(def.cantonUrlKey, locale)))}</a></p>`
    : '';

  const professionCityInlineAd = adSlotHtml('ARTICLE_INLINE_MOBILE');

  const note = [
    cantonCount ? c.cantonTotal(sentenceRole, cantonCount, mergedCantonsOf(def.cantonUrlKey)) : '',
    c.listNote(sentenceRole, cityDisplay),
    total < SHORT_LIST_BELOW ? c.fewOffers : '',
  ].filter(Boolean).join(' ');

  const reportedGrossChf = salary.source === 'sample' ? snapshot.reportedSalary?.medianChf : null;
  const journeyHtml = compactJourneyMarkup(renderProfessionJourney({
    locale,
    professionKey: id,
    roleLabel: `${role} · ${cityDisplay}`,
    hrefs: {
      offers: roleSearchHref,
      requirements: roleSearchHref,
      net: buildProfessionJourneyNetHrefForLocale(locale, reportedGrossChf),
      companies: `#${PROFESSION_JOURNEY_ANCHORS.companies}`,
      alert: alertHref,
    },
    alertLabel: readsTown ? c.alertCta(sentenceRole, cityDisplay) : undefined,
    requirementsInListings: true,
    compactNetScope: true,
    netSalaryPrefilled: salary.source === 'sample',
  }));

  // `audit:h1-title-duplicates` refuses an `<h1>` equal to the `<title>`; the
  // two are worded differently and the differentiator covers the fallbacks.
  // Same budget cascade as professionCantonLandings.ts: a shorter candidate
  // rather than a truncated role or city.
  const pageTitle = composePlaceTitle(
    c.titles(role, sentenceRole, headlineCity, total),
    TITLE_MAX_CHARS,
    (s) => esc(s).length,
  );
  const h1Display = differentiateH1FromTitle(c.h1(sentenceRole, headlineCity, total), pageTitle, locale);

  // `formatUpdatedSentence` takes a calendar day, not the full ISO stamp.
  const updatedDay = buildDayStampIso().slice(0, 10);
  const header = `<header class="sx-hero"><p class="sx-kick text-sm font-semibold text-accent"><span class="lh-emoji" aria-hidden="true">💼</span>${esc(c.eyebrow)} · ${esc(cityDisplay)}</p><h1 class="text-2xl sm:text-3xl font-display font-bold text-heading mt-2">${esc(h1Display)}</h1><p class="text-sm text-muted mt-2"><time datetime="${updatedDay}">${esc(formatUpdatedSentence(updatedDay, locale))}</time></p></header>`;

  const mainContent = `<div class="cl-fun">${breadcrumb}
${header}
${offers}
${moreOffers}
${DRIVEBY_AD_SNIPPET}
${tiles}
${salary.noteHtml}
<p class="my-2 text-sm text-body">${esc(note)}</p>
${employers}
${journeyHtml}
${insights}
${cantonLink}
<p class="my-4"><a href="${esc(ctaHref)}" class="${CTA_PRIMARY_CLASS}">${esc(c.cta(cityDisplay))} →</a></p>
${professionCityInlineAd}</div>`;
  // The end multiplex is gated without the in-feed items, so they never displace
  // it: the shell prunes them from the end when the page cannot carry every unit.
  const gateContent = mainContent.replace(/<li class="ft-infeed-ad\b[\s\S]*?<\/li>/g, '');
  const main = mainContent.replace(
    /<\/div>$/,
    `${endOfContentMultiplexHtml({ indexable: true, contentHtml: gateContent })}</div>`,
  );

  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: c.breadcrumbHome, item: `${BASE_URL}${homeHref}` },
      { '@type': 'ListItem', position: 2, name: cantonCrumbLabel, item: `${BASE_URL}${cantonCrumbHref}` },
      { '@type': 'ListItem', position: 3, name: `${role} · ${cityDisplay}`, item: `${BASE_URL}${canonicalPath}` },
    ],
  };
  const hreflangPaths = {
    it: buildProfessionCityPath('it', cityKey, id),
    en: buildProfessionCityPath('en', cityKey, id),
    de: buildProfessionCityPath('de', cityKey, id),
    fr: buildProfessionCityPath('fr', cityKey, id),
  } as HreflangPaths;

  const rendered = buildSeoPageHtml({
    locale,
    title: pageTitle,
    description: c.metaDesc(total, sentenceRole, cityDisplay),
    canonicalUrl: `${BASE_URL}${canonicalPath}`,
    hreflangHtml: renderHreflangTags(hreflangPaths),
    bodyHtml: main,
    // The shared city FAQ/context belongs to the canonical city hub linked by
    // the CTA. Keeping it on this profession×city leaf made ~45 of its 61
    // information-gain segments identical across the family and duplicated
    // the hub's FAQPage. The leaf's offer/employer/peer payload is the
    // page-specific answer; the hub remains the operational context page.
    jsonLdScripts: [JSON.stringify(breadcrumbLd)],
    ogLocale: OG_LOCALE[locale],
    robots: 'index,follow',
    distDir,
  });
  const html = fitPlacePrepositions(locale, rendered, cityDisplay);

  return { html, words: countHtmlBodyWords(html) };
}

export interface ProfessionCityEmitResult {
  pagesWritten: number;
  pagesSkippedForJobs: number;
  pagesSkippedForWordCount: number;
  /** Pairs published only because an active 90-day GSC impression bypassed the job floor. */
  pagesDemandProtected: number;
  /** Pairs under the job floor kept as pages because their URL was published before. */
  pagesKeptAsPublished: number;
  /** Pairs that get no file at all. */
  pairsWithoutFile: number;
  /** Below-floor pairs bridged to the city hub instead of left to 404. */
  bridgesWritten: number;
  emittedPaths: string[];
}

function buildSitemap(paths: readonly string[], dateStamp: string): string {
  const entries = paths
    .map((p) => `  <url>\n    <loc>${BASE_URL}${p}</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.5</priority>\n  </url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

function patchSitemapIndex(distDir: string, dateStamp: string): void {
  const indexPath = np.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(indexPath)) return;
  try {
    let idx = fs.readFileSync(indexPath, 'utf-8');
    if (!idx.includes(SITEMAP_FILE)) {
      idx = idx.replace('</sitemapindex>', `  <sitemap>\n    <loc>${BASE_URL}/${SITEMAP_FILE}</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`);
    } else {
      idx = idx.replace(
        new RegExp(`(<loc>${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/${SITEMAP_FILE}</loc>\\s*<lastmod>)\\d{4}-\\d{2}-\\d{2}(</lastmod>)`),
        `$1${dateStamp}$2`,
      );
    }
    fs.writeFileSync(indexPath, idx, 'utf-8');
  } catch (err) {
    console.warn('[profession-cities] failed to patch sitemap index', err);
  }
}

/** Drop the <sitemap> entry for this family from the index (zero-emit build). */
function removeSitemapFromIndex(distDir: string): void {
  const indexPath = np.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(indexPath)) return;
  try {
    const idx = fs.readFileSync(indexPath, 'utf-8');
    if (!idx.includes(SITEMAP_FILE)) return;
    const cleaned = idx.replace(
      new RegExp(`\\s*<sitemap>\\s*<loc>[^<]*${SITEMAP_FILE}</loc>\\s*<lastmod>[^<]*</lastmod>\\s*</sitemap>`),
      '',
    );
    fs.writeFileSync(indexPath, cleaned, 'utf-8');
  } catch (err) {
    console.warn('[profession-cities] failed to prune sitemap index', err);
  }
}

/** A pair that gets a file in this build: a page, or a bridge. */
interface PlannedPair {
  readonly id: ProfessionCityId;
  /** Locales this family owns (the canton family owns the rest of the URLs). */
  readonly locales: readonly ProfessionLocale[];
  /** Absent for a bridge. */
  readonly page?: { readonly snapshot: ProfessionJobsSnapshot; readonly demandProtected: boolean };
}

export async function emitProfessionCityPages(opts: { rootDir: string; distDir: string }): Promise<ProfessionCityEmitResult> {
  const result: ProfessionCityEmitResult = { pagesWritten: 0, pagesSkippedForJobs: 0, pagesSkippedForWordCount: 0, pagesDemandProtected: 0, pagesKeptAsPublished: 0, pairsWithoutFile: 0, bridgesWritten: 0, emittedPaths: [] };
  // Everything read from the shared evidence filter is read before the first
  // await: the post-walk barrier releases it.
  const traffic = getTrafficEvidenceFilter(opts.rootDir);
  const demand = traffic.gscDemand();
  let expired: ReturnType<typeof countRecentlyExpiredProfessionJobsByCity> | undefined;
  const recentlyExpiredCount = (cityKey: string, id: ProfessionCityId): number => {
    if (expired === undefined) {
      expired = countRecentlyExpiredProfessionJobsByCity(opts.rootDir, EXPIRED_BRIDGE_DAYS);
      if (expired === null) console.warn('[profession-cities] expired-jobs archive unreadable: no bridge is earned by expired jobs');
    }
    return expired?.[cityKey]?.[id] ?? 0;
  };
  const byCity = aggregateProfessionJobsByCity(opts.rootDir);
  const byCanton = aggregateProfessionJobsByCanton(opts.rootDir);

  // First pass: decide every pair, so that pages link only to pages.
  const plan = new Map<string, PlannedPair[]>();
  const pageCounts = new Map<string, Map<ProfessionCityId, number>>();
  const pageRefs: ProfessionCityPageRef[] = [];
  for (const cityKey of PROFESSION_CITY_KEYS) {
    // No early `continue` on a missing city bucket: a city with zero matched
    // jobs this build must still get bridges for its published pairs, or a
    // previously-live page would 404 with no recovery path.
    const perProfession = byCity[cityKey];
    for (const id of PROFESSION_CITY_IDS) {
      // Collision guard (audit:sitemap-canonicals regression #4593): for some
      // (locale, city) pairs the city slug byte-matches the canton slug at that
      // SAME locale (EN/DE "basel", FR "geneve"), so `buildProfessionCityPath`
      // and `buildProfessionCantonPath` produce the identical URL.
      // professionCantonLandings owns it with a real self-canonical page; this
      // family must never write to it.
      const locales = PROFESSION_LOCALES.filter((locale) => !isProfessionCantonPath(buildProfessionCityPath(locale, cityKey, id)));
      // Every locale collides: nothing left for this family, not even a bridge.
      if (locales.length === 0) continue;
      const groupPaths = locales.map((locale) => buildProfessionCityPath(locale, cityKey, id));
      const demandProtected = demand.active && demand.hasImpressions(groupPaths);
      // Canton-owned URLs are not in `groupPaths`: they never make a city pair published.
      const published = traffic.isPublished(groupPaths);
      const snapshot = perProfession?.[id];
      const liveCount = snapshot?.liveCount ?? 0;
      const decision = decideProfessionCityPair({
        liveCount,
        demandProtected,
        published,
        baselineCity: BASELINE_CITY_KEYS.has(cityKey) && BASELINE_IDS.has(id),
        recentlyExpired: () => recentlyExpiredCount(cityKey, id),
      });
      let pair: PlannedPair | undefined;
      if (snapshot && decision === 'page') {
        pair = { id, locales, page: { snapshot, demandProtected } };
        let counts = pageCounts.get(cityKey);
        if (!counts) pageCounts.set(cityKey, (counts = new Map()));
        counts.set(id, liveCount);
      } else {
        result.pagesSkippedForJobs++;
        if (decision === 'bridge') pair = { id, locales };
        else result.pairsWithoutFile++;
      }
      if (!pair) continue;
      const planned = plan.get(cityKey);
      if (planned) planned.push(pair);
      else plan.set(cityKey, [pair]);
    }
  }

  // Second pass: render one city at a time and hand its files to disk before
  // the next, so the heap never holds the whole family.
  const collector = new WriteCollector({ distDir: opts.distDir, pluginName: 'professionCityLandings' });
  const writtenPaths: string[] = [];
  const fileOf = (urlPath: string): string => np.join(opts.distDir, urlPath.replace(/^\/+/, ''), 'index.html');
  for (const [cityKey, pairs] of plan) {
    const def = resolveCityDef(cityKey);
    for (const { id, locales, page } of pairs) {
      const writeBridges = (): void => {
        for (const locale of locales) {
          const canonicalPath = buildProfessionCityPath(locale, cityKey, id);
          if (shouldEmitLocale(locale)) collector.add(fileOf(canonicalPath), renderBelowFloorBridge(locale, cityKey, id));
          writtenPaths.push(canonicalPath);
          result.bridgesWritten++;
        }
      };
      if (!page) {
        writeBridges();
        continue;
      }
      const { snapshot, demandProtected } = page;
      const cantonLive = isCityOnlyProfessionId(id)
        ? snapshot.cantonLiveCount ?? 0
        : byCanton[def.cantonUrlKey]?.[id]?.liveCount ?? 0;
      // Render this pass's locales first, emit ALL-OR-NOTHING (same rationale
      // as professionCantonLandings.ts): a single locale dropping below the
      // words gate while the others ship would dangle hreflang at a missing
      // target. hreflang itself references all 4 URLs, including a canton-owned
      // one: it is real and live, just served by the canton family.
      const rendered = locales.filter(shouldEmitLocale).map((locale) => ({
        locale,
        ...renderProfessionCityPage({
          locale, cityKey, id, snapshot, byCity, distDir: opts.distDir,
          hasPage: (otherCity, otherId) => (pageCounts.get(otherCity)?.has(otherId) ?? false)
            && !isProfessionCantonPath(buildProfessionCityPath(locale, otherCity, otherId)),
          cantonCount: cantonLive + (snapshot.outsideCantonCount ?? 0),
          cantonPageHref: cantonProfessionPath(locale, def, id, cantonLive),
        }),
      }));
      if (rendered.some((r) => r.words < MIN_INDEXABLE_WORDS)) {
        result.pagesSkippedForWordCount += PROFESSION_LOCALES.length;
        // Same below-floor bridge as the job floor: a bare `continue` would
        // leave this pair's slot empty for a locale-partitioned build to fill
        // with a different verdict per locale.
        writeBridges();
        continue;
      }
      if (snapshot.liveCount < MIN_JOBS) {
        if (demandProtected) result.pagesDemandProtected++;
        else result.pagesKeptAsPublished++;
      }
      for (const r of rendered) collector.add(fileOf(buildProfessionCityPath(r.locale, cityKey, id)), r.html);
      for (const locale of locales) {
        const canonicalPath = buildProfessionCityPath(locale, cityKey, id);
        writtenPaths.push(canonicalPath);
        result.pagesWritten++;
        result.emittedPaths.push(canonicalPath);
      }
      pageRefs.push({ cityKey, id, count: snapshot.liveCount });
    }
    await collector.flush();
  }
  recordProfessionCityWrittenPaths(writtenPaths);
  recordProfessionCityPages(pageRefs);

  cleanSitemapFiles(opts.distDir, [SITEMAP_FILE]);
  const dateStamp = buildDayStampIso();
  if (result.emittedPaths.length > 0) {
    fs.writeFileSync(np.join(opts.distDir, SITEMAP_FILE), buildSitemap(result.emittedPaths, dateStamp), 'utf-8');
    patchSitemapIndex(opts.distDir, dateStamp);
  } else {
    removeSitemapFromIndex(opts.distDir);
  }
  return result;
}

export function professionCityLandings(rootDir: string): Plugin {
  return {
    name: 'profession-city-landings',
    apply: 'build',
    enforce: 'post',
    async closeBundle() {
      if (process.env.SKIP_PROFESSION_CITIES === '1') {
        resolveProfessionCitiesFlushed([]);
        return;
      }
      const distDir = np.resolve(rootDir, 'dist');
      let res: ProfessionCityEmitResult;
      try {
        res = await emitProfessionCityPages({ rootDir, distDir });
      } catch (err) {
        // Never leave professionCityLinksPlugin waiting on a build that is failing.
        resolveProfessionCitiesFlushed([]);
        throw err;
      }
      // eslint-disable-next-line no-console
      console.log(`[profession-cities] emitted ${res.pagesWritten} pages, ${res.bridgesWritten} below-floor bridges (${res.pagesSkippedForJobs} pairs below job floor, ${res.pagesSkippedForWordCount} below word gate, ${res.pagesDemandProtected} demand-protected pairs by GSC 90d, ${res.pagesKeptAsPublished} kept as already published, ${res.pairsWithoutFile} without any file)`);
      // Hand emitted canonical paths to professionCityLinksPlugin so it can
      // de-orphan exactly the pages shipped (CLAUDE.md regola #5: close
      // orphans with real internal links, not by relaxing the gate).
      resolveProfessionCitiesFlushed(res.emittedPaths);
    },
  };
}
