/**
 * Which Swiss municipality a job listing is in, for the profession × city
 * landings. Build-only (it reads the postal directory).
 *
 * `addressLocality` is read first, then `location`. Inside each: official name
 * and its spellings, exonyms, city quarters, official localities (frazioni),
 * then a name at the end of the string; then the postal code; then a name at
 * the start. A match must sit in the canton of the listing, or be unique in
 * Switzerland when the listing names none. Regions and cantons are not cities.
 * Whatever stays unresolved gets no city: never a guess.
 */
import localityFile from '../../data/swiss-locality-postal-codes.json';
import postalFile from '../../data/swiss-postal-code-index.json';
import { PROFESSION_CITY_DEFS, type ProfessionCityDef } from '../professionCityData';
import { resolveCantonGroup, resolveKnownJobCanton } from './cantonSection';

export interface LocatedJob {
  readonly addressLocality?: string;
  readonly location?: string;
  readonly canton?: string;
  readonly postalCode?: string | number;
}

type Index = Map<string, ProfessionCityDef[]>;

/** Lower-case, no accents or punctuation; «Sankt»/«Saint» as «St». */
function nameKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(?:sankt|saint)\b/g, 'st')
    .trim();
}

const transliterate = (value: string): string =>
  value.replace(/ä/gi, 'ae').replace(/ö/gi, 'oe').replace(/ü/gi, 'ue');

function add(index: Index, key: string, def: ProfessionCityDef): void {
  if (!key) return;
  const list = index.get(key);
  if (!list) index.set(key, [def]);
  else if (!list.includes(def)) list.push(def);
}

/** «Muri bei Bern» → «Muri», «Affoltern am Albis» → «Affoltern». */
const QUALIFIER_RE = /[\s-]+(?:bei|am|an der|im|in der|ob|sur|pres)[\s-].*$/;

/** Short names that are also a quarter of a larger city: only the postal code tells them apart. */
const AMBIGUOUS_SHORT_NAMES: ReadonlySet<string> = new Set(['ZH affoltern']);

/** German, French, Italian and English names of municipalities, as listings write them. */
const EXONYMS: Readonly<Record<string, readonly string[]>> = {
  'Zürich': ['Zurich', 'Zurigo'],
  'Genève': ['Geneva', 'Genf', 'Ginevra'],
  'Basel': ['Bâle', 'Basilea', 'Basle', 'Basel-Stadt'],
  'Bern': ['Berne', 'Berna'],
  'Luzern': ['Lucerne', 'Lucerna'],
  'Lausanne': ['Losanna'],
  'Fribourg': ['Friburgo', 'Freiburg'],
  'Neuchâtel': ['Neuenburg'],
  'Sion': ['Sitten'],
  'Sierre': ['Siders'],
  'Chur': ['Coira', 'Coire', 'Cuira'],
  'St. Gallen': ['San Gallo', 'St. Gall', 'Saint-Gall'],
  'Schaffhausen': ['Sciaffusa', 'Schaffhouse'],
  'Solothurn': ['Soletta', 'Soleure'],
  'Schwyz': ['Svitto', 'Schwytz'],
  'Zug': ['Zugo', 'Zoug'],
  'Glarus': ['Glarona', 'Glaris'],
  'Winterthur': ['Winterthour'],
  'Thun': ['Thoune'],
  'Delémont': ['Delsberg'],
  'Porrentruy': ['Pruntrut'],
  'Yverdon-les-Bains': ['Yverdon'],
  'Brig-Glis': ['Brig', 'Brigue'],
  'Murten': ['Morat'],
  'Visp': ['Viège'],
  'Bellinzona': ['Bellinzone'],
  'Neuhausen am Rheinfall': ['Neuhausen'],
};

/** Quarters and place names the postal directory does not list. Closed list, keyed by municipality and canton. */
const QUARTERS: ReadonlyArray<readonly [canton: string, municipality: string, names: readonly string[]]> = [
  ['ZH', 'Zürich', ['Oerlikon', 'Altstetten', 'Schwamendingen', 'Seebach', 'Höngg', 'Wipkingen', 'Witikon', 'Wollishofen', 'Wiedikon', 'Albisrieden', 'Aussersihl', 'Enge', 'Fluntern', 'Hottingen', 'Hirslanden', 'Riesbach', 'Oberstrass', 'Unterstrass', 'Zürich-West']],
  ['ZH', 'Kloten', ['Zürich-Flughafen', 'Flughafen Zürich', 'Zurich Airport', 'Zürich Airport']],
  ['ZH', 'Winterthur', ['Oberwinterthur', 'Töss', 'Wülflingen', 'Hegi']],
  ['BE', 'Bern', ['Bümpliz', 'Länggasse', 'Wankdorf', 'Breitenrain']],
  ['BS', 'Basel', ['Kleinbasel', 'Gundeldingen', 'Kleinhüningen']],
  ['LU', 'Luzern', ['Littau']],
  ['SG', 'St. Gallen', ['Winkeln', 'St. Fiden']],
  ['GE', 'Genève', ['Champel', 'Eaux-Vives', 'Plainpalais', 'Servette', 'Petit-Saconnex', 'Fusterie']],
  ['GE', 'Meyrin', ['Cointrin']],
  ['TI', 'Lugano', ['Pregassona', 'Breganzona', 'Viganello', 'Cassarate', 'Molino Nuovo', 'Besso', 'Noranco', 'Pazzallo', 'Barbengo', 'Cadro', 'Carona']],
  ['TI', 'Bellinzona', ['Giubiasco', 'Camorino', 'Sementina', 'Monte Carasso', 'Gorduno', 'Gudo', 'Claro', 'Preonzo', 'Moleno', 'Gnosca']],
  ['TI', 'Mendrisio', ['Arzo', 'Capolago', 'Besazio', 'Ligornetto', 'Meride', 'Rancate', 'Tremona', 'Genestrerio', 'Salorino']],
  ['TI', 'Locarno', ['Solduno']],
  // Localities that are not a municipality and that the postal files cannot place.
  ['AG', 'Erlinsbach (AG)', ['Barmelweid']],
  ['AG', 'Obersiggenthal', ['Kirchdorf']],
  ['BE', 'Ittigen', ['Worblaufen']],
  ['BE', 'Köniz', ['Wabern', 'Liebefeld']],
  ['BE', 'Muri bei Bern', ['Gümligen', 'Muri b', 'Muri b. Bern']],
  ['BE', 'Rüegsau', ['Rüegsauschachen']],
  ['BE', 'Saanen', ['Gstaad']],
  ['BE', 'Sigriswil', ['Gunten']],
  ['BE', 'Urtenen-Schönbühl', ['Schönbühl']],
  ['FR', 'Grolley-Ponthaux', ['Grolley']],
  ['GL', 'Glarus Nord', ['Bilten']],
  ['GL', 'Glarus Süd', ['Braunwald']],
  ['GR', 'Chur', ['Haldenstein']],
  ['GR', 'Scuol', ['Ftan']],
  ['GR', 'Surses', ['Savognin']],
  ['GR', 'Vaz/Obervaz', ['Lenzerheide', 'Lenzerheide/Lai', 'Valbella']],
  ['GR', 'Zernez', ['Susch']],
  ['JU', 'Haute-Sorne', ['Glovelier']],
  ['LU', 'Emmen', ['Emmenbrücke']],
  ['LU', 'Pfaffnau', ['St. Urban']],
  ['LU', 'Root', ['Perlen']],
  ['NE', 'La Chaux-de-Fonds', ['Le Crêt-du-Locle']],
  ['NE', 'Laténa', ['Marin', 'Marin-Epagnier']],
  ['NE', 'Val-de-Travers', ['Buttes', 'Couvet']],
  ['NW', 'Stansstad', ['Obbürgen']],
  ['SG', 'Balgach', ['Heerbrugg']],
  ['SG', 'Pfäfers', ['Valens']],
  ['SG', 'Quarten', ['Unterterzen']],
  ['SG', 'Rapperswil-Jona', ['Rapperswil', 'Jona']],
  ['SG', 'Sennwald', ['Salez']],
  ['SG', 'Uzwil', ['Niederuzwil']],
  ['SG', 'Walenstadt', ['Walenstadtberg']],
  ['SG', 'Wil (SG)', ['Bronschhofen']],
  ['SZ', 'Freienbach', ['Pfäffikon']],
  ['SZ', 'Ingenbohl', ['Brunnen']],
  ['TG', 'Fischingen', ['Dussnang']],
  ['TI', 'Arbedo-Castione', ['Castione']],
  ['TI', 'Gambarogno', ['Quartino']],
  ['TI', 'Mezzovico-Vira', ['Mezzovico']],
  ['TI', 'Monteceneri', ['Rivera', 'Bironico']],
  ['TI', 'Ronco sopra Ascona', ['Porto Ronco']],
  ['TI', 'Tenero-Contra', ['Tenero']],
  ['TI', 'Torricella-Taverne', ['Taverne']],
  ['VD', 'Blonay - Saint-Légier', ['Blonay', 'Saint-Légier', 'Saint-Légier-La Chiésaz']],
  ['VD', 'Le Chenit', ['Le Brassus', 'Le Sentier']],
  ['VD', 'Montreux', ['Clarens']],
  ['VS', 'Bettmeralp', ['Betten']],
  ['VS', 'Brig-Glis', ['Glis']],
  ['VS', 'Collombey-Muraz', ['Collombey']],
  ['VS', 'Crans-Montana', ['Crans']],
  ['VS', 'Leuk', ['Susten']],
  ['VS', 'Turtmann-Unterems', ['Turtmann']],
  ['VS', 'Val de Bagnes', ['Verbier']],
  ['VS', 'Visp', ['Eyholz']],
  ['ZG', 'Risch', ['Rotkreuz', 'Risch-Rotkreuz']],
  ['ZG', 'Zug', ['Oberwil']],
  ['ZH', 'Illnau-Effretikon', ['Effretikon']],
  ['ZH', 'Lindau', ['Kemptthal']],
  ['ZH', 'Opfikon', ['Glattbrugg']],
  ['ZH', 'Zollikon', ['Zollikerberg']],
];

/**
 * Names of an area, never of a city (canton names that are also a municipality
 * are matched before this list is read).
 */
const AREA_NAMES: ReadonlySet<string> = new Set([
  'schweiz', 'svizzera', 'suisse', 'switzerland', 'ch', 'remote', 'home office', 'homeoffice',
  'deutschschweiz', 'westschweiz', 'ostschweiz', 'nordwestschweiz', 'zentralschweiz', 'innerschweiz',
  'romandie', 'suisse romande', 'svizzera italiana', 'mittelland', 'oberland', 'berner oberland',
  'oberwallis', 'unterwallis', 'haut valais', 'bas valais', 'seeland', 'rheintal', 'fricktal', 'limmattal',
  'ticino', 'tessin', 'sopraceneri', 'sottoceneri', 'luganese', 'mendrisiotto', 'locarnese', 'bellinzonese',
  'aargau', 'argovia', 'argovie', 'graubunden', 'grigioni', 'grisons', 'thurgau', 'turgovia', 'thurgovie',
  'vaud', 'waadt', 'valais', 'wallis', 'vallese', 'jura', 'giura', 'uri', 'obwalden', 'nidwalden',
  'baselland', 'basel landschaft', 'bale campagne', 'ausserrhoden', 'innerrhoden',
]);
const AREA_PREFIX_RE = /^(?:region|regione|raum|grossraum|agglomeration|kanton|canton|cantone|bezirk|district|distretto|nahe|naehe|near|vicino|environs|umgebung)\b/;
const COUNTRY_NAMES: ReadonlySet<string> = new Set(['schweiz', 'svizzera', 'suisse', 'switzerland', 'ch']);
/** A listing that names one of these is not in Switzerland, whatever town the rest looks like. */
const FOREIGN_NAMES: ReadonlySet<string> = new Set([
  'deutschland', 'germany', 'germania', 'allemagne', 'osterreich', 'oesterreich', 'austria', 'autriche',
  'italia', 'italy', 'italien', 'italie', 'frankreich', 'france', 'francia', 'liechtenstein',
]);
const FOREIGN_TOWN_RE = /\bim breisgau\b/;
/** Canton names in the four languages, to tell a canton suffix from a second town. */
const CANTON_SUFFIXES: Readonly<Record<string, readonly string[]>> = {
  ZH: ['zurich', 'zuerich', 'zurigo'], BE: ['bern', 'berne', 'berna'], LU: ['luzern', 'lucerne', 'lucerna'],
  UR: ['uri'], SZ: ['schwyz', 'svitto'], OW: ['obwalden'], NW: ['nidwalden'], GL: ['glarus'], ZG: ['zug'],
  FR: ['fribourg', 'freiburg', 'friburgo'], SO: ['solothurn', 'soleure', 'soletta'],
  BS: ['basel', 'basel stadt'], BL: ['basel', 'basel landschaft', 'baselland'], SH: ['schaffhausen', 'sciaffusa'],
  AR: ['appenzell', 'appenzell ausserrhoden'], AI: ['appenzell', 'appenzell innerrhoden'],
  SG: ['st gallen', 'san gallo', 'st gall'], GR: ['graubunden', 'grisons', 'grigioni'], AG: ['aargau', 'argovie', 'argovia'],
  TG: ['thurgau', 'thurgovie', 'turgovia'], TI: ['ticino', 'tessin'], VD: ['vaud', 'waadt'],
  VS: ['valais', 'wallis', 'vallese'], NE: ['neuchatel', 'neuenburg'], GE: ['geneve', 'geneva', 'genf', 'ginevra'], JU: ['jura', 'giura'],
};

interface Indexes {
  official: Index;
  exonyms: Index;
  quarters: Index;
  localities: Index;
  short: Index;
  byBfsName: Map<string, ProfessionCityDef>;
}

let indexes: Indexes | null = null;

function buildIndexes(): Indexes {
  const official: Index = new Map();
  const short: Index = new Map();
  const exonyms: Index = new Map();
  const quarters: Index = new Map();
  const localities: Index = new Map();
  /** «canton name» as the postal index writes it («Wil (SG)», «Zürich»). */
  const byBfsName = new Map<string, ProfessionCityDef>();

  for (const def of PROFESSION_CITY_DEFS) {
    const canton = def.cantonBfs;
    byBfsName.set(`${canton} ${nameKey(def.plainName)}`, def);
    const bare = def.plainName.replace(/\s*\([^)]*\)\s*$/, '');
    const spellings = new Set<string>([def.plainName, bare, `${def.plainName} ${canton}`]);
    // Bilingual names («Biel/Bienne»): either half.
    if (bare.includes('/')) for (const half of bare.split('/')) spellings.add(half);
    for (const spelling of spellings) {
      for (const variant of [spelling, transliterate(spelling)]) {
        add(official, nameKey(variant), def);
        const stripped = nameKey(variant).replace(QUALIFIER_RE, '');
        if (stripped !== nameKey(variant) && !AMBIGUOUS_SHORT_NAMES.has(`${canton} ${stripped}`)) add(short, stripped, def);
      }
    }
    for (const exonym of EXONYMS[def.plainName] ?? []) {
      for (const variant of [exonym, transliterate(exonym)]) add(exonyms, nameKey(variant), def);
    }
  }

  const find = (canton: string, name: string): ProfessionCityDef | undefined =>
    byBfsName.get(`${canton} ${nameKey(name.replace(/\s*\([A-Z]{2}\)\s*$/, ''))}`);

  for (const [canton, municipality, names] of QUARTERS) {
    const def = find(canton, municipality);
    if (!def) throw new Error(`[municipality-resolver] unknown municipality in the quarter list: ${municipality} (${canton})`);
    for (const name of names) for (const variant of [name, transliterate(name)]) add(quarters, nameKey(variant), def);
  }

  const postalCodes = (postalFile as unknown as { postalCodes: Record<string, [string, string]> }).postalCodes;
  const directory = (localityFile as unknown as { cantons: Record<string, Record<string, string>> }).cantons;
  for (const [canton, places] of Object.entries(directory)) {
    for (const [place, code] of Object.entries(places)) {
      const owner = postalCodes[code];
      if (!owner || owner[0] !== canton) continue;
      const def = find(owner[0], owner[1]);
      if (!def) continue;
      for (const variant of [place, place.replace(/\s*\([^)]*\)\s*$/, '')]) add(localities, nameKey(variant), def);
    }
  }
  return { official, exonyms, quarters, localities, short, byBfsName };
}

/** `null` = the listing names no canton; `undefined` = it names one we cannot read. */
function jobCanton(job: LocatedJob): string | null | undefined {
  if (!String(job.canton ?? '').trim()) return null;
  return resolveKnownJobCanton({ canton: job.canton }) ?? undefined;
}

function inCanton(list: readonly ProfessionCityDef[] | undefined, canton: string | null): readonly ProfessionCityDef[] {
  if (!list || !canton) return list ?? [];
  return list.filter((d) => d.cantonUrlKey === resolveCantonGroup(canton));
}

/** The only municipality of `list` in that canton (in Switzerland when the canton is unknown). */
function only(list: readonly ProfessionCityDef[] | undefined, canton: string | null): ProfessionCityDef | null {
  const found = inCanton(list, canton);
  return found.length === 1 ? found[0] : null;
}

/** Without a canton, a name that also is another town, quarter or village says nothing («Muri», «Rapperswil»). */
function isSharedName(key: string, canton: string | null, idx: Indexes): boolean {
  if (canton) return false;
  const places = [idx.official, idx.exonyms, idx.quarters, idx.localities, idx.short].flatMap((index) => index.get(key) ?? []);
  return new Set(places).size > 1;
}

function isAbroad(source: string): boolean {
  return FOREIGN_TOWN_RE.test(nameKey(source)) || source.split(/[,;|()]|\s[-–—/]\s/).some((part) => FOREIGN_NAMES.has(nameKey(part)));
}

function isAreaLabel(key: string): boolean {
  return AREA_NAMES.has(key) || AREA_PREFIX_RE.test(key);
}

/** Drops a postal or canton code in front and a district number behind: «8001 Zürich», «BE Bern», «Lausanne 25». */
function trimPlace(value: string): string {
  return value
    .replace(/^\s*(?:ch[\s-]*)?\d{4}\s+/i, '')
    .replace(/^\s*(?:ZH|BE|LU|UR|SZ|OW|NW|GL|ZG|FR|SO|BS|BL|SH|AR|AI|SG|GR|AG|TG|TI|VD|VS|NE|GE|JU)\s+(?=\p{Lu}\p{Ll})/u, '')
    .replace(/\s+(?:\d{1,4}|[A-Z]{2}\s+\d{1,4})\s*$/, '')
    .trim();
}

/**
 * The parts of a source string that may name the town: the whole, then each
 * segment. A trailing country is dropped, and so is a trailing canton name
 * after something else («Dietikon, Zürich» is Dietikon, never Zürich).
 */
function placeCandidates(source: string, canton: string | null): string[] {
  let segments = source.split(/[,;|]|\s[-–—]\s|[()]|\s\/\s/).map(trimPlace).filter(Boolean);
  while (segments.length > 1 && COUNTRY_NAMES.has(nameKey(segments[segments.length - 1]))) segments = segments.slice(0, -1);
  if (segments.length > 1) {
    const last = nameKey(segments[segments.length - 1]);
    const cantons = canton ? Object.keys(CANTON_SUFFIXES).filter((c) => resolveCantonGroup(c) === resolveCantonGroup(canton)) : Object.keys(CANTON_SUFFIXES);
    if (cantons.some((c) => CANTON_SUFFIXES[c].includes(last))) segments = segments.slice(0, -1);
  }
  const whole = trimPlace(source);
  const out = segments.length > 1 ? [whole, ...segments] : [...segments, whole];
  // «X bei Y» that is no official name is X, never Y.
  for (const part of [...out]) {
    const head = /^(.+?)\s+(?:bei|near|presso|nahe|près de)\s+/i.exec(part)?.[1];
    if (head) out.push(head);
  }
  return [...new Set(out)];
}

function exactMatch(value: string, canton: string | null, idx: Indexes): ProfessionCityDef | null {
  const key = nameKey(value);
  if (!key || isSharedName(key, canton, idx)) return null;
  return only(idx.official.get(key), canton)
    ?? only(idx.exonyms.get(key), canton)
    ?? only(idx.quarters.get(key), canton)
    ?? only(idx.localities.get(key), canton)
    // A bare «Affoltern» that is a quarter too stays unresolved.
    ?? (inCanton(idx.official.get(key), canton).length > 0 ? null : only(idx.short.get(key), canton));
}

/** A name at the end («Kantonsspital Frauenfeld») or at the start («Lugano Centro») of the string. */
function edgeMatch(value: string, canton: string | null, idx: Indexes, edge: 'tail' | 'head'): ProfessionCityDef | null {
  // A full name that is ambiguous stays so: «Martigny-Combe» is not Martigny.
  if (/\s(?:bei|near|presso|nahe|près de)\s/i.test(value) || isSharedName(nameKey(value), canton, idx)) return null;
  const words = nameKey(value).split(' ');
  for (let size = Math.min(4, words.length - 1); size >= 1; size -= 1) {
    const part = (edge === 'tail' ? words.slice(-size) : words.slice(0, size)).join(' ');
    if (isSharedName(part, canton, idx)) return null;
    const hit = only(idx.official.get(part), canton)
      ?? only(idx.exonyms.get(part), canton)
      ?? only(idx.quarters.get(part), canton)
      // Short locality names are common words.
      ?? (edge === 'tail' && part.length >= 5 ? only(idx.localities.get(part), canton) : null);
    if (hit) return hit;
  }
  return null;
}

function postalMatch(job: LocatedJob, sources: readonly string[], canton: string | null, idx: Indexes): ProfessionCityDef | null {
  const codes = [String(job.postalCode ?? '').trim(), ...sources.map((s) => /\b([1-9]\d{3})\b/.exec(s)?.[1] ?? '')];
  const postalCodes = (postalFile as unknown as { postalCodes: Record<string, [string, string]> }).postalCodes;
  for (const code of codes) {
    const owner = /^\d{4}$/.test(code) ? postalCodes[code] : undefined;
    if (!owner) continue;
    if (canton && resolveCantonGroup(owner[0]) !== resolveCantonGroup(canton)) continue;
    // The index names the postal locality, which may be a quarter or a frazione.
    const def = exactMatch(owner[1], owner[0], idx);
    if (def) return def;
  }
  return null;
}

function resolve(job: LocatedJob): ProfessionCityDef | null {
  const canton = jobCanton(job);
  if (canton === undefined) return null;
  const idx = (indexes ??= buildIndexes());
  const sources = [job.addressLocality, job.location]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  if (sources.some(isAbroad)) return null;
  let area = false;
  for (const source of sources) {
    const candidates = placeCandidates(source, canton);
    for (const candidate of candidates) {
      const hit = exactMatch(candidate, canton, idx);
      if (hit) return hit;
    }
    if (candidates.some((c) => isAreaLabel(nameKey(c)))) {
      area = true;
      continue;
    }
    for (const candidate of candidates) {
      const hit = edgeMatch(candidate, canton, idx, 'tail');
      if (hit) return hit;
    }
  }
  // The postal code of an area label is a placeholder of the assembler.
  if (area) return null;
  const byPostalCode = postalMatch(job, sources, canton, idx);
  if (byPostalCode) return byPostalCode;
  for (const source of sources) {
    for (const candidate of placeCandidates(source, canton)) {
      const hit = edgeMatch(candidate, canton, idx, 'head');
      if (hit) return hit;
    }
  }
  return null;
}

const cache = new Map<string, ProfessionCityDef | null>();

export function resolveJobMunicipality(job: LocatedJob): ProfessionCityDef | null {
  const key = `${job.canton ?? ''}\u0000${job.addressLocality ?? ''}\u0000${job.location ?? ''}\u0000${job.postalCode ?? ''}`;
  let hit = cache.get(key);
  if (hit === undefined) {
    hit = resolve(job);
    cache.set(key, hit);
  }
  return hit;
}
