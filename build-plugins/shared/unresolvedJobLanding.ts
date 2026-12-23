/**
 * Page of a job URL whose posting cannot be proven from any record.
 *
 * Until 23/12/2026 those URLs answered with an «unverified» notice and a list of
 * references guessed from the link: nothing to read, nothing to open. The owner
 * asked that no page says that any more. The URL still proves something, though:
 * the role when a taxonomy name is written in it, and the place when it ends in
 * an official Swiss locality. This module turns those two facts into the page a
 * visitor can use, a list of vacancies that are open now.
 *
 * Two rules keep it honest:
 *  - a fact comes from the shared taxonomy or the official locality list, never
 *    from re-capitalised slug words; an employer appears only as the heading of
 *    its own open vacancies;
 *  - the heading names only what the list below it contains. When no open cashier
 *    job exists in Lugano the page is about cashiers in Ticino, or jobs in
 *    Lugano, whichever list is not empty.
 *
 * The page never speaks about the original listing (owner's rule: an expired
 * listing is not announced as expired before access).
 *
 * Memory: the index keeps rendered `<li>` strings of the emitted locales, at
 * most LIST_SIZE per pool, and no job row, so the active corpus can be released
 * before the last page. The page of a URL without a recognised employer is cached,
 * one per list, language and length: no more of them than the lists above. A page
 * that also lists an employer's own vacancies is written again for each URL.
 */
import municipalitiesFile from '../../data/canton-municipalities.json';
import localitiesFile from '../../data/swiss-locality-postal-codes.json';
import { splitJobLocation } from '../../scripts/lib/job-location-display.mjs';
import { PROFESSION_TAXONOMY, normalizeText, stemToken } from '../../scripts/lib/profession-taxonomy.mjs';
import { TEXT_RESCUE_AMBIGUOUS_TOKENS } from '../../scripts/lib/target-swiss-locations.mjs';
import { CANTON_CODES, frenchCantonOfPhrase, getCantonLabel, resolveCantonGroup } from '../../services/cantonList';
import { cantonsOfName } from './archivedRecordCanton';
import { normalizeCitySlug } from './cantonResolvers.mjs';
import { JOB_ROLE_LABELS } from './jobRoleLabels';

export type LandingLocale = 'it' | 'en' | 'de' | 'fr';

/** Links on a page someone has reached from search; also the most a pool keeps. */
const LIST_SIZE = 10;
/** Links on a page without any recorded visit: there are over a million of them. */
const LEAN_LIST_SIZE = 4;
/** Fewer open vacancies than this do not carry a heading of their own. */
export const LANDING_MIN_JOBS = 3;

// ── Facts written in the URL ─────────────────────────────────────────

/**
 * Aliases that find demand but do not name one role: «consulente» is also a
 * sales consultant, «concierge» a hotel desk, «Wagner» a surname. A page titled
 * after them would list other jobs.
 */
const IMPRECISE_ALIASES = new Set([
  'consulente', 'wagner', 'wagnerin', 'mason', 'facility', 'portier', 'portiere', 'concierge',
  'logistica', 'magazzino', 'guardia', 'security officer', 'security guard', 'nachtwachter', 'nachtwachterin',
  'komplementartherapeut', 'komplementartherapeutin', 'terapista in medicina complementare',
  'medizinproduktetechnologe', 'medizinproduktetechnologin', 'technologue en dispositifs medicaux',
  'maschineningenieur', 'maschineningenieurin', 'landschaftsarchitekt', 'landschaftsarchitektin', 'allrounder tiefbau',
]);

type RoleAlias = { id: string; stems: string[]; length: number };
const roleAliasesByFirstStem = new Map<string, RoleAlias[]>();
for (const entry of PROFESSION_TAXONOMY) {
  for (const alias of entry.aliases) {
    if (IMPRECISE_ALIASES.has(alias)) continue;
    const stems = alias.split(' ').map(stemToken);
    const bucket = roleAliasesByFirstStem.get(stems[0]) ?? [];
    bucket.push({ id: entry.id, stems, length: alias.length });
    roleAliasesByFirstStem.set(stems[0], bucket);
  }
}

/**
 * The one taxonomy role named by a title or a slug, or `null`. Unlike the search
 * matcher, the words of an alias must stand next to each other in their order.
 */
export function roleNamedBy(text: string): string | null {
  const stems = normalizeText(text).split(' ').map(stemToken);
  let best: RoleAlias | null = null;
  for (let start = 0; start < stems.length; start++) {
    for (const alias of roleAliasesByFirstStem.get(stems[start]) ?? []) {
      if (best && alias.length <= best.length) continue;
      if (alias.stems.every((stem, offset) => stems[start + offset] === stem)) best = alias;
    }
  }
  return best?.id ?? null;
}

/** Names of the larger towns that differ between the site languages. */
const CITY_EXONYMS: Record<string, Record<LandingLocale, string>> = {
  zurich: { it: 'Zurigo', en: 'Zurich', de: 'Zürich', fr: 'Zurich' },
  geneve: { it: 'Ginevra', en: 'Geneva', de: 'Genf', fr: 'Genève' },
  bern: { it: 'Berna', en: 'Bern', de: 'Bern', fr: 'Berne' },
  basel: { it: 'Basilea', en: 'Basel', de: 'Basel', fr: 'Bâle' },
  lausanne: { it: 'Losanna', en: 'Lausanne', de: 'Lausanne', fr: 'Lausanne' },
  luzern: { it: 'Lucerna', en: 'Lucerne', de: 'Luzern', fr: 'Lucerne' },
  'st-gallen': { it: 'San Gallo', en: 'St. Gallen', de: 'St. Gallen', fr: 'Saint-Gall' },
  chur: { it: 'Coira', en: 'Chur', de: 'Chur', fr: 'Coire' },
  fribourg: { it: 'Friburgo', en: 'Fribourg', de: 'Freiburg', fr: 'Fribourg' },
  neuchatel: { it: 'Neuchâtel', en: 'Neuchâtel', de: 'Neuenburg', fr: 'Neuchâtel' },
  'biel-bienne': { it: 'Bienne', en: 'Biel', de: 'Biel', fr: 'Bienne' },
  schaffhausen: { it: 'Sciaffusa', en: 'Schaffhausen', de: 'Schaffhausen', fr: 'Schaffhouse' },
  solothurn: { it: 'Soletta', en: 'Solothurn', de: 'Solothurn', fr: 'Soleure' },
  zug: { it: 'Zugo', en: 'Zug', de: 'Zug', fr: 'Zoug' },
  thun: { it: 'Thun', en: 'Thun', de: 'Thun', fr: 'Thoune' },
  sion: { it: 'Sion', en: 'Sion', de: 'Sitten', fr: 'Sion' },
  sierre: { it: 'Sierre', en: 'Sierre', de: 'Siders', fr: 'Sierre' },
  glarus: { it: 'Glarona', en: 'Glarus', de: 'Glarus', fr: 'Glaris' },
};
/** Spellings a slug or a crawled location uses for one of the towns above. */
const CITY_SLUG_VARIANTS: Record<string, string> = {
  geneva: 'geneve', biel: 'biel-bienne', bienne: 'biel-bienne', 'sankt-gallen': 'st-gallen', zuerich: 'zurich',
  neuenburg: 'neuchatel', freiburg: '', koblenz: '', lindau: '', carona: '', rheinfelden: '', laufenburg: '', neuhausen: '',
};
for (const [key, names] of Object.entries(CITY_EXONYMS)) {
  for (const name of Object.values(names)) {
    const slug = normalizeCitySlug(name);
    if (slug !== key && !(slug in CITY_SLUG_VARIANTS)) CITY_SLUG_VARIANTS[slug] = key;
  }
}

/** Everyday words that are also villages: a slug ending in one proves nothing. */
const WORD_LIKE_PLACES = new Set([
  ...[...TEXT_RESCUE_AMBIGUOUS_TOKENS].map((token) => normalizeCitySlug(token)),
  'au', 'egg', 'horn', 'wald', 'berg', 'stein', 'rue', 'arch', 'gy', 'orient', 'les-bois', 'sales', 'plan', 'mex', 'grub', 'bever',
]);

/** `canton` is null for a name that several `cantons` share. */
export type LandingPlace = { slug: string; name: string; canton: string | null; cantons: readonly string[] };

type PlaceNames = {
  /** The place a slug names for certain. */
  places: Map<string, LandingPlace>;
  /** Cantons with a place of that name, everyday words, hamlets and short forms included. */
  cantons: Map<string, Set<string>>;
};
let placeNames: PlaceNames | undefined;
function officialNames(): PlaceNames {
  if (placeNames) return placeNames;
  const places: PlaceNames['places'] = new Map();
  const cantons: PlaceNames['cantons'] = new Map();
  const bareName = (name: string): string => name.replace(/\s*\([^)]*\)$/, '');
  const note = (name: string, canton: string): void => {
    const slug = normalizeCitySlug(name);
    cantons.set(slug, (cantons.get(slug) ?? new Set<string>()).add(canton));
  };
  const add = (name: string, canton: string): void => {
    const slug = normalizeCitySlug(name);
    if (slug.length < 2 || WORD_LIKE_PLACES.has(slug)) return;
    const known = places.get(slug);
    if (!known) places.set(slug, { slug, name, canton, cantons: [canton] });
    else if (!known.cantons.includes(canton)) places.set(slug, { ...known, canton: null, cantons: [...known.cantons, canton] });
  };
  // Half-cantons share one job section: AI/AR and BL/BS are one canton here.
  // A municipality outranks a hamlet of the same name in another canton.
  const municipalities = Object.entries(municipalitiesFile.cantons)
    .flatMap(([canton, info]) => info.municipalities.map((name) => [bareName(name), canton] as const));
  const localities = Object.entries(localitiesFile.cantons)
    .flatMap(([canton, names]) => Object.keys(names).map((name) => [bareName(name), canton] as const));
  for (const [name, canton] of municipalities) add(name, resolveCantonGroup(canton));
  const municipal = new Set(places.keys());
  for (const [name, canton] of localities) if (!municipal.has(normalizeCitySlug(name))) add(name, resolveCantonGroup(canton));
  for (const [name, canton] of [...municipalities, ...localities]) {
    note(name, resolveCantonGroup(canton));
    // «Langnau» for «Langnau am Albis».
    for (const gap of name.matchAll(/[\s/-]+/g)) {
      const start = name.slice(0, gap.index);
      if (cantonsOfName(start).has(canton)) note(start, resolveCantonGroup(canton));
    }
  }
  return placeNames = { places, cantons };
}

function placeOfSlug(citySlug: string): LandingPlace | null {
  const variant = CITY_SLUG_VARIANTS[citySlug];
  if (variant === '') return null;
  return officialNames().places.get(variant ?? citySlug) ?? null;
}

/** The longest official place name the words end in, with the words before it. */
function placeEnding(words: string[]): { place: LandingPlace; before: string[] } | null {
  for (let size = Math.min(5, words.length); size >= 1; size--) {
    const place = placeOfSlug(words.slice(-size).join('-'));
    if (place) return { place, before: words.slice(0, -size) };
  }
  return null;
}

/**
 * «affoltern-am-albis-zurich», «wil-zurich», «wil-sg-st-gallen»: after a town of the
 * same canton, the name of the canton's main town is the canton. When the words
 * before it are only an everyday word or a short form there («wald», «langnau»), the
 * canton is certain and the town is not. `null`: the name is the town. A place of
 * another canton changes nothing: «roche-basel» is Basel, not Roche (VD).
 */
function townBeforeCanton(canton: string, words: string[]): { place: LandingPlace | null; before: string[] } | null {
  const before = CANTON_BY_CODE.get(words[words.length - 1]) === canton ? words.slice(0, -1) : words;
  const ending = placeEnding(before);
  const place = ending && settled(ending.place, canton);
  if (place) return { place, before: ending.before };
  for (let size = Math.min(5, before.length); size >= 1; size--) {
    if (officialNames().cantons.get(before.slice(-size).join('-'))?.has(canton)) return { place: null, before };
  }
  return null;
}

const COUNTRY_WORDS = new Set(['ch', 'svizzera', 'switzerland', 'schweiz', 'suisse']);
/** Canton names in the four languages, and the official codes. */
const CANTON_BY_NAME = new Map<string, string>();
const CANTON_BY_CODE = new Map<string, string>();
for (const code of CANTON_CODES) {
  const canton = resolveCantonGroup(code);
  CANTON_BY_CODE.set(code.toLowerCase(), canton);
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
    CANTON_BY_NAME.set(normalizeCitySlug(getCantonLabel(code, locale)), canton);
    CANTON_BY_NAME.set(normalizeCitySlug(getCantonLabel(canton, locale)), canton);
  }
}
/** What the writers append to a taken slug: «-3e787204», «-33s7y6», «-40395». */
const COLLISION_SUFFIX = /^(?:[0-9a-f]{6,12}|[0-9a-z]{6}|\d{1,8})$/;

/**
 * Where a job slug says the work is: the official place it ends in, else the
 * canton it names, with the words before them. Only a canton, a country or a
 * collision suffix may follow the place.
 */
export function placeNamedBy(slug: string): { place: LandingPlace | null; canton: string | null; rest: string } | null {
  let words = slug.toLowerCase().split('-').filter(Boolean);
  let written: string | null = null;
  let named: { canton: string; rest: string } | null = null;
  let suffixes = 0;
  while (words.length > 0) {
    const ending = placeEnding(words);
    if (ending) {
      const { place, before } = ending;
      // The canton written after it is not its own, or the whole slug is one word,
      // which may be a name («roche-ch-85»).
      if (written ? !place.cantons.includes(written) : words.length === 1) break;
      const canton = written ?? place.canton;
      const inner = canton && CANTON_BY_NAME.get(place.slug) === canton ? townBeforeCanton(canton, before) : null;
      if (inner) return { place: inner.place, canton, rest: inner.before.join('-') };
      return { place: settled(place, written) ?? place, canton, rest: before.join('-') };
    }
    const last = words[words.length - 1];
    const [cantonSize, canton] = [3, 2, 1].map((size) => [size, CANTON_BY_NAME.get(words.slice(-size).join('-'))] as const)
      .find(([, code]) => code) ?? [0, undefined];
    if (canton && !written) {
      written = canton;
      words = words.slice(0, -cantonSize);
      named = { canton, rest: words.join('-') };
    } else if (CANTON_BY_CODE.has(last) && !written) {
      // Two letters are too little to prove a canton without a place before them.
      written = CANTON_BY_CODE.get(last)!;
      words = words.slice(0, -1);
    } else if (COUNTRY_WORDS.has(last)) words = words.slice(0, -1);
    else if (suffixes++ === 0 && words.length > 2 && COLLISION_SUFFIX.test(last)) words = words.slice(0, -1);
    else break;
  }
  return named ? { place: null, ...named } : null;
}

// ── Copy ─────────────────────────────────────────────────────────────

/** «à Lugano», «au Locle», «aux Breuleux». */
const frenchAt = (city: string): string => city.replace(/^(Le |Les )?/, (article) => (
  article === 'Le ' ? 'au ' : article === 'Les ' ? 'aux ' : 'à '));

type Scope = { role: string | null; place: LandingPlace | null; canton: string | null };

function whereText(locale: LandingLocale, scope: Scope): string {
  if (scope.place) {
    const city = CITY_EXONYMS[scope.place.slug]?.[locale] ?? scope.place.name;
    return { it: `a ${city}`, en: `in ${city}`, de: `in ${city}`, fr: frenchAt(city) }[locale];
  }
  if (scope.canton) {
    const name = getCantonLabel(scope.canton, locale);
    return { it: `nel Canton ${name}`, en: `in the canton of ${name}`, de: `im Kanton ${name}`, fr: frenchCantonOfPhrase(name) }[locale];
  }
  return { it: 'in Svizzera', en: 'in Switzerland', de: 'in der Schweiz', fr: 'en Suisse' }[locale];
}

function headingText(locale: LandingLocale, scope: Scope): string {
  const where = whereText(locale, scope);
  const role = scope.role ? JOB_ROLE_LABELS[scope.role]?.[locale] : undefined;
  if (locale === 'it') return `Lavoro ${role ? `${role} ` : ''}${where}: offerte attive`;
  if (locale === 'en') return `${role ? `${role} jobs` : 'Jobs'} ${where}: open positions`;
  if (locale === 'de') return `Stellen ${role ? `${role} ` : ''}${where}: offene Angebote`;
  return `Emploi ${role ? `${role} ` : ''}${where} : offres ouvertes`;
}

const COPY: Record<LandingLocale, {
  intro: (where: string) => string;
  employers: (where: string, names: string) => string;
  open: string;
  atEmployer: (name: string) => string;
  search: string;
  searchBody: (board: string) => string;
}> = {
  it: {
    intro: (where) => `Qui sotto trovi annunci di lavoro ${where} ancora aperti, pubblicati da aziende ed enti. Apri quello che ti interessa per leggere mansioni, requisiti e condizioni, poi invia la tua candidatura.`,
    employers: (where, names) => `Tra chi assume adesso ${where}: ${names}.`,
    open: 'Annunci aperti',
    atEmployer: (name) => `Annunci aperti di ${name}`,
    search: 'Cerca un annuncio preciso',
    searchBody: (board) => `Se hai in mente un’azienda o un titolo, scrivilo nella <a href="${board}">bacheca degli annunci</a>: puoi filtrare per luogo, settore e tipo di contratto e ricevere per email le nuove offerte.`,
  },
  en: {
    intro: (where) => `Below you will find job ads ${where} that are still open, published by companies and public bodies. Open the one that interests you to read the duties, requirements and conditions, then send your application.`,
    employers: (where, names) => `Hiring now ${where}: ${names}.`,
    open: 'Open job ads',
    atEmployer: (name) => `Open job ads at ${name}`,
    search: 'Look for a specific ad',
    searchBody: (board) => `If you have an employer or a job title in mind, type it in the <a href="${board}">job board</a>: you can filter by place, sector and type of contract and receive new openings by email.`,
  },
  de: {
    intro: (where) => `Hier finden Sie offene Stellenanzeigen ${where}, veröffentlicht von Unternehmen und Institutionen. Öffnen Sie die passende Anzeige, um Aufgaben, Anforderungen und Bedingungen zu lesen, und senden Sie dann Ihre Bewerbung.`,
    employers: (where, names) => `Aktuell stellen ${where} ein: ${names}.`,
    open: 'Offene Anzeigen',
    atEmployer: (name) => `Offene Anzeigen bei ${name}`,
    search: 'Eine bestimmte Anzeige suchen',
    searchBody: (board) => `Wenn Sie ein Unternehmen oder eine Stellenbezeichnung im Kopf haben, geben Sie sie in der <a href="${board}">Stellenbörse</a> ein: Sie können nach Ort, Branche und Vertragsart filtern und neue Angebote per E-Mail erhalten.`,
  },
  fr: {
    intro: (where) => `Vous trouverez ci-dessous des annonces d’emploi ${where} encore ouvertes, publiées par des entreprises et des institutions. Ouvrez celle qui vous intéresse pour lire les tâches, les exigences et les conditions, puis envoyez votre candidature.`,
    employers: (where, names) => `Ils recrutent actuellement ${where} : ${names}.`,
    open: 'Annonces ouvertes',
    atEmployer: (name) => `Annonces ouvertes chez ${name}`,
    search: 'Chercher une annonce précise',
    searchBody: (board) => `Si vous pensez à une entreprise ou à un intitulé, saisissez-le dans la <a href="${board}">bourse d’emploi</a> : vous pouvez filtrer par lieu, secteur et type de contrat et recevoir les nouvelles offres par e-mail.`,
  },
};

// ── Index of open vacancies ──────────────────────────────────────────

/** `full` also carries the attributes the hydrated view saves a job with. */
type Item = { full: string; lean: string };
type Pool = { items: Partial<Record<LandingLocale, Item[]>>; employers: string[]; seen: Set<string> };

export interface LandingJobSource<T> {
  /** Languages this build emits: only their links are rendered. */
  locales: readonly LandingLocale[];
  jobs: Iterable<T>;
  titleFor: (job: T, locale: LandingLocale) => string;
  /** Null when the vacancy has no indexed page in that locale. */
  hrefFor: (job: T, locale: LandingLocale) => string | null;
  linkAttrsFor: (job: T) => string;
  cantonFor: (job: T) => string | null;
  /** Job-board path of a canton, or of all of Switzerland for null. */
  boardPathFor: (locale: LandingLocale, canton: string | null) => string;
  esc: (value: string) => string;
}

export interface LandingRequest {
  /** Canton of the URL's section; null when the section once held every canton. */
  routeCanton: string | null;
  /** Employer recognised in the slug: shown only through its open vacancies. */
  employer?: string;
  /** Someone reached this URL from search: print the long list. */
  hasDemand: boolean;
}

export interface UnresolvedJobLanding {
  heading: string;
  description: string;
  /** The page below its `<h1>`. */
  sectionsHtml: string;
  canton: string | null;
  boardPath: string;
}

type LandingJobFields = { title?: string; company?: string; location?: string; expired?: boolean };

export class UnresolvedJobLandings<T extends LandingJobFields> {
  private readonly pools = new Map<string, Pool>();
  private readonly employerPools = new Map<string, Pool>();
  private readonly pages = new Map<string, UnresolvedJobLanding>();
  /** Pages asked for, by what their URL let them name. */
  readonly pagesByScope: Record<string, number> = {};

  constructor(private readonly source: LandingJobSource<T>) {
    for (const job of source.jobs) this.addJob(job);
    for (const pool of [...this.pools.values(), ...this.employerPools.values()]) pool.seen.clear();
  }

  private addJob(job: T): void {
    if (job.expired) return;
    const recordedCanton = this.source.cantonFor(job);
    const canton = recordedCanton ? resolveCantonGroup(recordedCanton) : null;
    const city = normalizeCitySlug(splitJobLocation(job.location || '', recordedCanton ?? undefined).city || '');
    const town = settled(placeOfSlug(city), canton);
    const role = roleNamedBy(this.source.titleFor(job, 'it')) ?? roleNamedBy(String(job.title || ''));
    const pools = [poolOf(this.pools, poolKey(null, null, null))];
    if (canton) pools.push(poolOf(this.pools, poolKey(null, null, canton)));
    if (town) pools.push(poolOf(this.pools, poolKey(null, town, null)));
    if (role) {
      pools.push(poolOf(this.pools, poolKey(role, null, null)));
      if (canton) pools.push(poolOf(this.pools, poolKey(role, null, canton)));
      if (town) pools.push(poolOf(this.pools, poolKey(role, town, null)));
    }
    const company = String(job.company || '').trim();
    if (company) pools.push(poolOf(this.employerPools, company.toLowerCase()));
    // The same vacancy is often posted once per branch: one line is enough.
    const identity = `${normalizeText(String(job.title || ''))}|${company.toLowerCase()}`;
    let items: Array<[LandingLocale, Item]> | undefined;
    for (const pool of pools) {
      if (company && pool.employers.length < 5 && !pool.employers.includes(company)) pool.employers.push(company);
      if (pool.seen.has(identity)) continue;
      if (this.source.locales.every((locale) => (pool.items[locale]?.length ?? 0) >= LIST_SIZE)) continue;
      items ??= this.renderItems(job, company);
      if (items.length === 0) continue;
      pool.seen.add(identity);
      for (const [locale, item] of items) {
        const list = pool.items[locale] ??= [];
        if (list.length < LIST_SIZE) list.push(item);
      }
    }
  }

  private renderItems(job: T, company: string): Array<[LandingLocale, Item]> {
    const { esc, titleFor, hrefFor, linkAttrsFor, locales } = this.source;
    return locales.flatMap((locale): Array<[LandingLocale, Item]> => {
      const href = hrefFor(job, locale);
      const title = titleFor(job, locale);
      if (!href || !title) return [];
      const about = [company, String(job.location || '')].filter(Boolean).map(esc).join(', ');
      // The shape extractActiveJobLinks (JobOrphanView.tsx) turns into cards.
      const item = (attrs: string): string => `<li><a href="${href}"${attrs}>${esc(title)}</a>${about ? ` — ${about}` : ''}</li>`;
      return [[locale, { full: item(linkAttrsFor(job)), lean: item('') }]];
    });
  }

  /** The page for one URL. Never empty: the last resort lists all of Switzerland. */
  page(locale: LandingLocale, slug: string, request: LandingRequest): UnresolvedJobLanding {
    const named = placeNamedBy(slug);
    const role = roleNamedBy(named ? named.rest : slug);
    const sectionCanton = named?.canton ?? (request.routeCanton ? resolveCantonGroup(request.routeCanton) : null);
    const place = settled(named?.place ?? null, sectionCanton);
    const canton = place?.canton ?? sectionCanton;
    const candidates: Scope[] = [
      ...(role && place ? [{ role, place, canton }] : []),
      ...(role && canton ? [{ role, place: null, canton }] : []),
      ...(place ? [{ role: null, place, canton }] : []),
      ...(canton ? [{ role: null, place: null, canton }] : []),
      ...(role ? [{ role, place: null, canton: null }] : []),
    ];
    const scope = candidates.find((candidate) => (
      (this.pools.get(poolKey(candidate.role, candidate.place, candidate.canton))?.items[locale]?.length ?? 0) >= LANDING_MIN_JOBS
    )) ?? { role: null, place: null, canton: null };
    const kind = `${scope.role ? 'role' : 'any'}-${scope.place ? 'town' : scope.canton ? 'canton' : 'country'}`;
    this.pagesByScope[kind] = (this.pagesByScope[kind] ?? 0) + 1;
    const employer = String(request.employer || '').trim().toLowerCase();
    const employerPool = employer ? this.employerPools.get(employer) : undefined;
    // Not cached: every employer would add a copy of every list.
    if (employerPool) return this.render(locale, scope, employerPool, request.hasDemand);
    const key = `${locale}|${request.hasDemand ? 'full' : 'lean'}|${poolKey(scope.role, scope.place, scope.canton)}`;
    let page = this.pages.get(key);
    if (!page) this.pages.set(key, page = this.render(locale, scope, undefined, request.hasDemand));
    return page;
  }

  private render(locale: LandingLocale, scope: Scope, employerPool: Pool | undefined, hasDemand: boolean): UnresolvedJobLanding {
    const { esc, boardPathFor } = this.source;
    const pool = this.pools.get(poolKey(scope.role, scope.place, scope.canton));
    const copy = COPY[locale];
    const where = whereText(locale, scope);
    const boardPath = boardPathFor(locale, scope.canton);
    const listOf = (from: Pool | undefined, taken: readonly string[] = []): string[] => (from?.items[locale] ?? [])
      .map((item) => (hasDemand ? item.full : item.lean))
      .filter((html) => !taken.includes(html))
      .slice(0, hasDemand ? LIST_SIZE : LEAN_LIST_SIZE);
    const main = listOf(pool);
    const atEmployer = listOf(employerPool, main);
    const employers = pool?.employers ?? [];
    const section = (heading: string, items: readonly string[]): string => (
      items.length > 0 ? `<section><h2>${esc(heading)}</h2><ul>${items.join('')}</ul></section>` : '');
    return {
      heading: headingText(locale, scope),
      description: copy.intro(where),
      sectionsHtml: [
        `<p>${esc(copy.intro(where))}</p>`,
        employers.length > 1 ? `<p>${esc(copy.employers(where, employers.join(', ')))}</p>` : '',
        section(copy.open, main),
        section(copy.atEmployer(employerPool?.employers[0] ?? ''), atEmployer),
        `<section><h2>${esc(copy.search)}</h2><p>${copy.searchBody(boardPath)}</p></section>`,
      ].filter(Boolean).join('\n'),
      canton: scope.canton,
      boardPath,
    };
  }
}

function poolOf(pools: Map<string, Pool>, key: string): Pool {
  let pool = pools.get(key);
  if (!pool) pools.set(key, pool = { items: {}, employers: [], seen: new Set() });
  return pool;
}

/** The place inside a canton that has it: «Wil» and «Buchs» are a town only next to theirs. */
function settled(place: LandingPlace | null, canton: string | null): LandingPlace | null {
  if (!place) return null;
  if (!canton) return place.canton ? place : null;
  if (!place.cantons.includes(canton)) return null;
  return place.canton ? place : { ...place, slug: `${place.slug}@${canton}`, canton };
}

function poolKey(role: string | null, place: LandingPlace | null, canton: string | null): string {
  return `${role ?? ''}|${place ? place.slug : canton ? `@${canton}` : ''}`;
}
