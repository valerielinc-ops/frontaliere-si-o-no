/**
 * Location-filter URLs of the job board: `localita-lugano`, `location-lugano`,
 * `standort-lugano`, `localite-lugano`.
 *
 * JobBoard links them as a city filter, so Google crawled them; the GSC orphan
 * import then filed them as job slugs and the archive renderer published each
 * one as an unverified, closed job. They name a place, never a posting.
 *
 * The prefix alone proves nothing: "Location Manager/in Basel" and "Standort
 * Maschinist" are real job titles. A slug is a location filter only when what
 * follows the prefix is, in full, a Swiss locality or canton of the official
 * directories (plus its own canton, postal code or country). Anything else —
 * foreign cities, "bern-oder-zurich", scraped sentences — is left alone.
 *
 * Every released URL keeps a live destination: the city hub of the municipality
 * (emitted for every municipality of every canton), else the canton job board,
 * else the Swiss one when the name exists in several cantons.
 */
import localitiesFile from '../../data/swiss-locality-postal-codes.json';
import { KNOWN_CANTON_CODES } from '../../scripts/lib/job-location-display.mjs';
import { canonicalSwissCityName } from '../../scripts/lib/target-swiss-locations.mjs';
import { BASE_URL, buildCanonicalBridgePage } from '../constants';
import { getCantonCities, normalizeCitySlug } from './cantonCities';
import { CANTON_DISPLAY, getCantonDisplayName } from './cantonDisplay';
import {
  AGGREGATE_KEY,
  resolveCantonFromSection,
  resolveCantonGroup,
  resolveCantonSection,
  type CantonLocale,
} from './cantonSection';
import { renderCantonSeoProse } from './cantonSeoProse';
import { buildSeoPageHtml } from './seoPageShell';
import { composePlaceTitle, escapeForBudget as esc } from './titleSuffix';

const LOCALES: readonly CantonLocale[] = ['it', 'en', 'de', 'fr'];
const LOCALE_PREFIX: Record<CantonLocale, string> = { it: '', en: '/en', de: '/de', fr: '/fr' };
const FILTER_SLUG = /^(?:localita|location|standort|localite)-(.+)$/;
const COUNTRY_TAIL = /-(?:ch|schweiz|suisse|svizzera|switzerland)$/;
const POSTAL_CODE = /^\d{4}-|-\d{4}$/;
const CANTON_TAIL_MAX_TOKENS = 3;

type RouteTable = Record<string, Record<string, string>>;

export interface LocationFilterPlace {
  /** Official name, or '' when the slug names a whole canton. */
  display: string;
  /** Canton group -> slug of the municipality's city hub, null when the place is no municipality. */
  cantons: ReadonlyMap<string, string | null>;
}

export interface LocationFilterRoute {
  locale: CantonLocale;
  /** Path of the filter URL, without trailing slash. */
  path: string;
  display: string;
  /** Canton group of the destination, or AGGREGATE_KEY. */
  canton: string;
  citySlug: string | null;
  /** The URL sits on the job board of the place's own canton: its filter finds jobs there. */
  ownSection: boolean;
  /** Path of the live page that lists these jobs, with trailing slash. */
  destination: string;
}

let placeIndex: Map<string, { display: string; cantons: Map<string, string | null> }> | undefined;

function places(): ReadonlyMap<string, LocationFilterPlace> {
  if (placeIndex) return placeIndex;
  const index: NonNullable<typeof placeIndex> = new Map();
  const add = (name: string, canton: string, isMunicipality: boolean): void => {
    const official = name.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const hubSlug = isMunicipality ? normalizeCitySlug(name) : null;
    const group = resolveCantonGroup(canton);
    // "Biel/Bienne" is linked as "Biel" and as "Bienne" too.
    for (const form of new Set([official, ...official.split('/')])) {
      const slug = normalizeCitySlug(form);
      if (!slug) continue;
      const place = index.get(slug) ?? { display: form.trim(), cantons: new Map<string, string | null>() };
      if (!place.cantons.get(group) || hubSlug === slug) place.cantons.set(group, hubSlug);
      index.set(slug, place);
    }
  };
  // Localities first: they keep the official spelling ("Zürich"), while
  // getCantonCities() is ASCII-folded.
  for (const [canton, localities] of Object.entries(localitiesFile.cantons)) {
    for (const name of Object.keys(localities)) add(name, canton, false);
  }
  for (const canton of KNOWN_CANTON_CODES) {
    for (const name of getCantonCities(canton)) add(name, canton, true);
  }
  placeIndex = index;
  return index;
}

// Whole names only: a reader that finds a canton inside a longer text also finds
// "Bern" at the end of a job title.
const HALF_CANTON_SLUGS: Record<string, readonly string[]> = {
  BL: ['basel-landschaft', 'basel-land', 'baselland'],
  BS: ['basel-stadt'],
  AI: ['appenzell-innerrhoden'],
  AR: ['appenzell-ausserrhoden'],
};
const CANTON_BY_SLUG: ReadonlyMap<string, string> = new Map(
  [...KNOWN_CANTON_CODES].flatMap((code) => {
    const names = [code, ...Object.values(CANTON_DISPLAY[code] ?? {}).map(normalizeCitySlug), ...(HALF_CANTON_SLUGS[code] ?? [])];
    return names.map((name) => [name.toLowerCase(), resolveCantonGroup(code)] as const);
  }),
);

function resolvePlace(name: string): LocationFilterPlace | null {
  const exact = places().get(name);
  if (exact) return exact;
  const bare = name.replace(COUNTRY_TAIL, '').replace(POSTAL_CODE, '');
  if (bare !== name) return bare ? resolvePlace(bare) : null;
  const tokens = name.split('-');
  // The place next to its own canton: "aarau-ag", "frauenfeld-thurgau", "ag-aarau".
  const splits = Array.from({ length: Math.min(CANTON_TAIL_MAX_TOKENS, tokens.length - 1) }, (_, i) => (
    [tokens.slice(0, -(i + 1)).join('-'), tokens.slice(-(i + 1)).join('-')]
  ));
  if (tokens.length > 1 && tokens[0].length === 2) splits.push([tokens.slice(1).join('-'), tokens[0]]);
  for (const [rest, cantonSlug] of splits) {
    const canton = CANTON_BY_SLUG.get(cantonSlug);
    const place = canton ? resolvePlace(rest) : null;
    // They must agree: "Reinach AG" is not the Reinach of Basel-Landschaft.
    if (canton && place?.cantons.has(canton)) {
      return { display: place.display, cantons: new Map([[canton, place.cantons.get(canton) ?? null]]) };
    }
  }
  // Names in another language ("geneva"). Last: it drops the canton of "Buchs AG".
  const translated = places().get(normalizeCitySlug(canonicalSwissCityName(name.replace(/-/g, ' '))));
  if (translated) return translated;
  const canton = name.length > 2 ? CANTON_BY_SLUG.get(name) : undefined;
  return canton ? { display: '', cantons: new Map([[canton, null]]) } : null;
}

/** The place a location-filter slug names, or null when the slug does not prove one. */
export function parseLocationFilterSlug(slug: string): LocationFilterPlace | null {
  const match = FILTER_SLUG.exec(slug);
  return match ? resolvePlace(match[1]) : null;
}

/** Where one location-filter URL has to lead. */
export function resolveLocationFilterRoute(
  locale: CantonLocale,
  path: string,
  place: LocationFilterPlace,
): LocationFilterRoute {
  const cleanPath = path.replace(/\/+$/, '');
  const sectionCanton = resolveCantonFromSection(locale, cleanPath.split('/').at(-2) ?? '');
  const ownSection = sectionCanton !== null && place.cantons.has(sectionCanton);
  const canton = ownSection ? sectionCanton : place.cantons.size === 1 ? [...place.cantons.keys()][0] : AGGREGATE_KEY;
  const citySlug = place.cantons.get(canton) ?? null;
  const section = `${LOCALE_PREFIX[locale]}/${resolveCantonSection(locale, canton)}/`;
  return {
    locale,
    path: cleanPath,
    display: place.display || getCantonDisplayName(canton, locale),
    canton,
    citySlug,
    ownSection,
    destination: citySlug ? `${section}${citySlug}/` : section,
  };
}

/**
 * Takes the location filters out of the in-memory job registry and returns the
 * URLs it published for them. `reservedSlugs` keeps the later compat merge from
 * putting them back; `isJobSlug` protects any slug a real posting owns.
 */
export function releaseLocationFilterRoutes(
  tracking: RouteTable,
  reservedSlugs: Set<string>,
  isJobSlug: (slug: string) => boolean,
): LocationFilterRoute[] {
  const routes: LocationFilterRoute[] = [];
  for (const slug of Object.keys(tracking)) {
    const place = parseLocationFilterSlug(slug);
    if (!place || isJobSlug(slug)) continue;
    for (const locale of LOCALES) {
      const path = tracking[slug][locale];
      if (path) routes.push(resolveLocationFilterRoute(locale, path, place));
    }
    delete tracking[slug];
    reservedSlugs.add(slug);
  }
  return routes;
}

const COPY: Record<CantonLocale, {
  title: (place: string) => string;
  lede: (place: string) => string;
  forward: (place: string) => string;
  description: (place: string) => string;
  cta: (place: string) => string;
}> = {
  it: {
    title: (p) => `Offerte di lavoro a ${p}`,
    lede: (p) => `Qui trovi gli annunci di lavoro aperti a ${p}, aggiornati ogni giorno. Filtra per ruolo, contratto o azienda, oppure apri la pagina completa della località.`,
    forward: (p) => `Gli annunci di lavoro per ${p} sono su un'altra pagina, aggiornata ogni giorno: ti ci portiamo subito. Lì puoi filtrare per ruolo, contratto o azienda, vedere le offerte dei comuni vicini e calcolare lo stipendio netto da frontaliere. Se la pagina non si apre da sola, usa il pulsante qui sotto.`,
    description: (p) => `Annunci di lavoro aperti a ${p}, aggiornati ogni giorno: filtra per ruolo, contratto e azienda e calcola lo stipendio netto da frontaliere.`,
    cta: (p) => `Tutte le offerte di lavoro: ${p}`,
  },
  en: {
    title: (p) => `Jobs in ${p}`,
    lede: (p) => `Here are the open jobs in ${p}, updated every day. Filter by role, contract or employer, or open the full page for this place.`,
    forward: (p) => `Job openings for ${p} are on another page, updated every day, and we are taking you there now. You can filter by role, contract or employer, see openings in nearby towns and work out your net salary as a cross-border worker. If the page does not open by itself, use the button below.`,
    description: (p) => `Open jobs in ${p}, updated every day: filter by role, contract and employer, and work out your net salary as a cross-border worker.`,
    cta: (p) => `All job openings: ${p}`,
  },
  de: {
    title: (p) => `Stellenangebote in ${p}`,
    lede: (p) => `Hier finden Sie die offenen Stellen in ${p}, täglich aktualisiert. Filtern Sie nach Beruf, Vertrag oder Arbeitgeber oder öffnen Sie die vollständige Seite des Ortes.`,
    forward: (p) => `Die Stellenangebote für ${p} stehen auf einer anderen Seite, die täglich aktualisiert wird. Wir leiten Sie jetzt dorthin weiter. Dort filtern Sie nach Beruf, Vertrag oder Arbeitgeber, sehen Stellen in den Nachbargemeinden und berechnen Ihren Nettolohn als Grenzgänger. Öffnet sich die Seite nicht von selbst, nutzen Sie die Schaltfläche unten.`,
    description: (p) => `Offene Stellen in ${p}, täglich aktualisiert: Filtern Sie nach Beruf, Vertrag und Arbeitgeber und berechnen Sie Ihren Nettolohn als Grenzgänger.`,
    cta: (p) => `Alle Stellenangebote: ${p}`,
  },
  fr: {
    title: (p) => `Offres d'emploi à ${p}`,
    lede: (p) => `Voici les offres d'emploi ouvertes à ${p}, mises à jour chaque jour. Filtrez par métier, contrat ou employeur, ou ouvrez la page complète du lieu.`,
    forward: (p) => `Les offres d'emploi pour ${p} se trouvent sur une autre page, mise à jour chaque jour : nous vous y conduisons. Vous pouvez y filtrer par métier, contrat ou employeur, voir les offres des communes voisines et calculer votre salaire net de frontalier. Si la page ne s'ouvre pas toute seule, utilisez le bouton ci-dessous.`,
    description: (p) => `Offres d'emploi ouvertes à ${p}, mises à jour chaque jour : filtrez par métier, contrat et employeur et calculez votre salaire net de frontalier.`,
    cta: (p) => `Toutes les offres d'emploi : ${p}`,
  },
};

/**
 * HTML of one location-filter URL. On the place's own canton board the page
 * lists the jobs and the SPA applies the filter; elsewhere (Zürich under the
 * Ticino board) that filter finds nothing, so the page forwards. Both name the
 * destination as canonical: the city hub stays the one indexed page.
 */
export function renderLocationFilterPage(
  route: LocationFilterRoute,
  { jobListHtml, distDir }: { jobListHtml: string; distDir?: string },
): string {
  const { locale, destination } = route;
  const copy = COPY[locale];
  const canonicalUrl = `${BASE_URL}${destination}`;
  const title = copy.title(route.display);
  if (!route.ownSection) {
    return buildCanonicalBridgePage({
      canonicalUrl,
      pathLabel: destination,
      title: esc(title),
      description: esc(copy.description(route.display)),
      body: esc(copy.forward(route.display)),
      ctaLabel: esc(copy.cta(route.display)),
      lang: locale,
    }).replace('</head>', ` <meta http-equiv="refresh" content="0; url=${canonicalUrl}">\n </head>`);
  }
  const cta = `<p class="s-elb1Sb"><a class="s-nF5mos" href="${canonicalUrl}">${esc(copy.cta(route.display))}</a></p>`;
  const prose = renderCantonSeoProse({
    locale,
    cantonDisplay: getCantonDisplayName(route.canton, locale),
    slot: 'city-landing',
    entityName: route.display,
    ctaHref: canonicalUrl,
    ctaLabel: copy.cta(route.display),
  });
  return buildSeoPageHtml({
    locale,
    title: composePlaceTitle([title], undefined, (s) => esc(s).length),
    description: copy.description(route.display),
    canonicalUrl,
    robots: 'index,follow',
    hreflangHtml: '',
    bodyHtml: `<main class="cluster-seo-prose s-zry6VY"><header class="s-v0ohjg"><h1 class="s-hiC5FI">${esc(title)}</h1></header>`
      + `<p class="s-cbFAda">${esc(copy.lede(route.display))}</p>${cta}`
      + `${jobListHtml ? `<ul class="s-0WjlyL">${jobListHtml}</ul>` : ''}${prose}</main>`,
    distDir,
    // Not `seo-static-content`: the SPA must mount the job board on this URL.
    seoMainClass: 'cluster-seo-prose',
  });
}
