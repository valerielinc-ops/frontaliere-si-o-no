import { ASTRA_ROAD_EVENTS_PATH } from './publicConfigConstants.mjs';

export const CHIASSO_ROAD_EVENTS_FLAG = 'CHIASSO_ROAD_EVENTS_ENABLED';
export const CHIASSO_ROAD_EVENTS_MAX_AGE_MS = 30 * 60_000;
export const FEDRO_TDP_SOURCE_URL = 'https://opentransportdata.swiss/en/road-traffic/';
export const FEDRO_TDP_SOURCE_CITATION =
  'Data source: Federal Roads Office (FEDRO) Traffic Data Platform (TDP)';

export type ChiassoRoadEventsLocale = 'it' | 'en' | 'de' | 'fr';

interface PublicConfigReader {
  fetchAndActivate(): Promise<boolean>;
  getConfigValue(key: string): Promise<string>;
}

interface RoadEventsPanelDependencies {
  loadConfig?: () => Promise<PublicConfigReader>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  isActive?: () => boolean;
}

interface RoadEventsCopy {
  queue: string;
  notices: string;
  noQueue: string;
  uncertain: string;
  dataTime: (time: string) => string;
  lastData: (time: string) => string;
  scope: string;
  towards: Record<Direction, string>;
  minutes: (value: string) => string;
  kilometres: (value: string) => string;
}

type Direction = 'chiasso' | 'north' | 'both';

const COPY: Record<ChiassoRoadEventsLocale, RoadEventsCopy> = {
  it: {
    queue: 'Code o rallentamenti segnalati sull’A2 tra Lugano e Chiasso.',
    notices: 'Avvisi attivi sull’A2 tra Lugano e Chiasso.',
    noQueue: 'L’USTRA non segnala code sull’A2 tra Lugano e Chiasso.',
    uncertain: 'Stato del traffico non verificabile al momento.',
    dataTime: (time) => `Dato aggiornato: ${time}.`,
    lastData: (time) => `Ultimo dato: ${time}.`,
    scope: 'Gli avvisi riguardano l’autostrada in Svizzera, non l’attesa in dogana.',
    towards: { chiasso: 'Direzione Chiasso', north: 'Direzione Gottardo', both: 'Nelle due direzioni' },
    minutes: (value) => `${value} min di ritardo`,
    kilometres: (value) => `${value} km`,
  },
  en: {
    queue: 'Queues or slow traffic reported on the A2 between Lugano and Chiasso.',
    notices: 'Active notices on the A2 between Lugano and Chiasso.',
    noQueue: 'FEDRO reports no queues on the A2 between Lugano and Chiasso.',
    uncertain: 'The traffic situation cannot be verified right now.',
    dataTime: (time) => `Updated: ${time}.`,
    lastData: (time) => `Last data: ${time}.`,
    scope: 'These notices cover the motorway in Switzerland, not the wait at customs.',
    towards: { chiasso: 'Towards Chiasso', north: 'Towards the Gotthard', both: 'Both directions' },
    minutes: (value) => `${value} min delay`,
    kilometres: (value) => `${value} km`,
  },
  de: {
    queue: 'Stau oder stockender Verkehr auf der A2 zwischen Lugano und Chiasso gemeldet.',
    notices: 'Aktive Meldungen auf der A2 zwischen Lugano und Chiasso.',
    noQueue: 'Das ASTRA meldet keinen Stau auf der A2 zwischen Lugano und Chiasso.',
    uncertain: 'Die Verkehrslage lässt sich derzeit nicht überprüfen.',
    dataTime: (time) => `Aktualisiert: ${time}.`,
    lastData: (time) => `Letzter Datenstand: ${time}.`,
    scope: 'Die Meldungen betreffen die Autobahn in der Schweiz, nicht die Wartezeit am Zoll.',
    towards: { chiasso: 'Richtung Chiasso', north: 'Richtung Gotthard', both: 'Beide Richtungen' },
    minutes: (value) => `${value} Min. Zeitverlust`,
    kilometres: (value) => `${value} km`,
  },
  fr: {
    queue: 'Bouchons ou ralentissements signalés sur l’A2 entre Lugano et Chiasso.',
    notices: 'Avis en cours sur l’A2 entre Lugano et Chiasso.',
    noQueue: 'L’OFROU ne signale aucun bouchon sur l’A2 entre Lugano et Chiasso.',
    uncertain: 'La situation du trafic n’est pas vérifiable pour le moment.',
    dataTime: (time) => `Mise à jour : ${time}.`,
    lastData: (time) => `Dernière donnée : ${time}.`,
    scope: 'Ces avis concernent l’autoroute en Suisse, pas l’attente à la douane.',
    towards: { chiasso: 'Direction Chiasso', north: 'Direction Gothard', both: 'Dans les deux sens' },
    minutes: (value) => `${value} min de retard`,
    kilometres: (value) => `${value} km`,
  },
};

/**
 * Wording for the situations FEDRO actually publishes, keyed by its Italian
 * text. The feed carries no English, and "problemi di traffico cantiere" is not
 * a sentence for readers. An unknown situation keeps the official wording.
 */
const SITUATIONS: Record<string, Record<ChiassoRoadEventsLocale, string>> = {
  colonna: { it: 'coda', en: 'queue', de: 'Stau', fr: 'bouchon' },
  'traffico fortemente rallentato': {
    it: 'traffico fortemente rallentato', en: 'very slow traffic', de: 'stark stockender Verkehr', fr: 'trafic fortement ralenti',
  },
  'problemi di traffico cantiere': {
    it: 'cantiere, possibili disagi', en: 'roadworks, possible delays', de: 'Baustelle, Behinderungen möglich', fr: 'travaux, perturbations possibles',
  },
  'problemi di traffico': {
    it: 'traffico disturbato', en: 'traffic disruption', de: 'Verkehrsbehinderung', fr: 'trafic perturbé',
  },
  chiusa: { it: 'tratto chiuso', en: 'road closed', de: 'gesperrt', fr: 'tronçon fermé' },
  'chiusa cantiere': {
    it: 'tratto chiuso per cantiere', en: 'road closed for works', de: 'wegen Bauarbeiten gesperrt', fr: 'tronçon fermé pour travaux',
  },
  'raccordo autostradale chiuso in entrata': {
    it: 'svincolo chiuso in entrata', en: 'entry slip road closed', de: 'Einfahrt gesperrt', fr: 'entrée fermée',
  },
};
const QUEUE_SITUATIONS = new Set(['colonna', 'traffico fortemente rallentato']);
/** Only these leave "no queues reported" true: a closed road or a generic
 *  disruption must not sit under a reassuring headline. */
const QUEUE_FREE_SITUATIONS = new Set(['problemi di traffico cantiere', 'raccordo autostradale chiuso in entrata']);

const LOCALE_TAG: Record<ChiassoRoadEventsLocale, string> = {
  it: 'it-CH',
  en: 'en-GB',
  de: 'de-CH',
  fr: 'fr-CH',
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatTimestamp(value: number, locale: ChiassoRoadEventsLocale): string {
  return new Intl.DateTimeFormat(LOCALE_TAG[locale], {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/Zurich',
  }).format(value);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isRevokedOrUnavailable(event: Record<string, unknown>): boolean {
  if (['revoked', 'cancel', 'cancelled', 'canceled', 'suspended'].some((key) => event[key] === true)) {
    return true;
  }
  const status = typeof event.status === 'string' ? event.status.trim().toLowerCase() : '';
  return ['revoked', 'cancelled', 'canceled', 'suspended'].includes(status);
}

/** 'unknown': a boundary is present but unreadable, and no other one excludes the notice. */
function validityNow(event: Record<string, unknown>, now: number): 'valid' | 'invalid' | 'unknown' {
  let unreadable = false;
  for (const [field, boundary] of [['validFrom', 'start'], ['validTo', 'end']] as const) {
    const raw = event[field];
    if (raw === null || raw === undefined) continue;
    const timestamp = readTimestamp(raw);
    if (timestamp === null) unreadable = true;
    else if (boundary === 'start' ? timestamp > now : timestamp <= now) return 'invalid';
  }
  return unreadable ? 'unknown' : 'valid';
}

/** compactTitle() in functions/src/astraDatex.js cuts every notice here. */
const SOURCE_TITLE_LIMIT = 240;
const NOTICE_HEADER = /^A\s*2\s+.+?\s*(<->|->)\s*(Chiasso|S\.\s*Gottardo|Gotthard|St-Gothard|Luzern|Lucerna|Lucerne)\s+(.+)$/u;
const SITUATION_LABEL = /\s*(?:Situazione|Sachlage|Situation):\s*/u;
const FOLLOWING_LABEL = /\s+(?:Limitazione del traffico|Verkehrsführung|Gestion du trafic|Causa|Ursache|Raison|(?:Aggiunta|Zusatz|Complément) \d+):.*$/u;
const SITUATION_LENGTH = /,?\s*(?:lunghezza|Länge|longueur)?\s*\[km\]\s*[\d.,]*/u;
/** Places on the A2 between Lugano and the border, without accents. */
const LUGANO_CHIASSO_PLACES = /(?:chiasso|brogeda|balerna|mendrisio|coldrerio|capolago|melano|maroggia|bissone|melide|paradiso|grancia|lugano[\s-]*sud)/u;

interface ParsedNotice {
  direction: Direction;
  place: string;
  situation: string;
  kilometres: number | null;
  minutes: number | null;
}

function withoutAccents(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** A measure counts only with its number, and only if the cut did not clip it. */
function readMeasure(text: string, unit: 'km' | 'min'): number | null {
  const match = new RegExp(`\\[${unit}\\]\\s*(\\d+(?:[.,]\\d+)?)`, 'u').exec(text);
  if (!match) return null;
  if (text.length >= SOURCE_TITLE_LIMIT && match.index + match[0].length >= text.length) return null;
  const value = Number(match[1].replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function parseNotice(text: string): ParsedNotice | null {
  const header = NOTICE_HEADER.exec(text.replace(/\s+/gu, ' ').trim());
  if (!header) return null;
  const [, arrow, destination, rest] = header;
  const label = SITUATION_LABEL.exec(rest);
  if (!label || label.index === 0) return null;
  const details = rest.slice(label.index + label[0].length);
  const situation = details.replace(FOLLOWING_LABEL, '').replace(SITUATION_LENGTH, '').trim();
  if (!situation) return null;
  return {
    direction: arrow === '<->' ? 'both' : destination === 'Chiasso' ? 'chiasso' : 'north',
    place: rest.slice(0, label.index).trim(),
    situation,
    kilometres: readMeasure(text, 'km'),
    minutes: readMeasure(text, 'min'),
  };
}

/** Official text for one language, then any language the notice carries. */
function noticeText(event: Record<string, unknown>, locale: string): { text: string; lang: string } | null {
  const translations = asRecord(event.titleByLocale) ?? {};
  for (const lang of [locale, 'it', 'de', 'fr', 'en']) {
    const value = translations[lang];
    if (typeof value === 'string' && value.trim() !== '') return { text: value, lang };
  }
  return typeof event.title === 'string' && event.title.trim() !== '' ? { text: event.title, lang: 'it' } : null;
}

function readablePlace(place: string, lang: string, locale: ChiassoRoadEventsLocale): string {
  if (lang === 'fr') return place.replace(/Jonction autoroutière/gu, 'jonction').replace(/\bParking\b/gu, 'parking');
  if (lang !== 'it') return place;
  if (locale !== 'en') {
    return place.replace(/Svincolo autostradale/gu, 'svincolo').replace(/Parcheggio/gu, 'parcheggio')
      .replace(/ E (?=svincolo|parcheggio)/gu, ' e ');
  }
  return place.replace(/^tra /u, 'between ').replace(/Svincolo autostradale/gu, 'junction')
    .replace(/Parcheggio/gu, 'rest area').replace(/ E (?=junction|rest area)/gu, ' and ');
}

interface PanelNotice {
  markup: string;
  /** null: the wording does not say whether there is a queue. */
  queue: boolean | null;
}

/**
 * The public feed covers the whole A2 from Lucerne and the A13. This page is
 * about one crossing, so a notice counts only when its own stretch, not its
 * direction ("Chiasso -> S. Gottardo"), lies between Lugano and the border.
 * Returns null for another stretch and 'unreadable' when it cannot be placed.
 */
function readNotice(event: Record<string, unknown>, locale: ChiassoRoadEventsLocale): PanelNotice | 'unreadable' | null {
  if (event.road !== 'A2') return null;
  const source = noticeText(event, 'it');
  const parsed = source && parseNotice(source.text);
  if (!parsed) return 'unreadable';
  if (!LUGANO_CHIASSO_PLACES.test(withoutAccents(parsed.place))) return null;

  const copy = COPY[locale];
  const official = noticeText(event, locale);
  const shown = (official && parseNotice(official.text)) ?? parsed;
  const lang = official && shown !== parsed ? official.lang : source.lang;
  const known = Object.hasOwn(SITUATIONS, parsed.situation) ? SITUATIONS[parsed.situation][locale] : null;
  const situation = known !== null
    ? escapeHtml(known)
    : lang === locale ? escapeHtml(shown.situation) : `<span lang="${lang}">${escapeHtml(shown.situation)}</span>`;
  const measures = [
    parsed.kilometres === null ? null : copy.kilometres(formatNumber(parsed.kilometres, locale)),
    parsed.minutes === null ? null : copy.minutes(formatNumber(parsed.minutes, locale)),
  ].filter((value): value is string => value !== null);
  const suffix = measures.length > 0 ? ` (${escapeHtml(measures.join(', '))})` : '';
  const place = escapeHtml(readablePlace(shown.place, lang, locale));

  return {
    markup: `<li class="mt-2 text-body"><strong>${escapeHtml(copy.towards[parsed.direction])}</strong>, ${place}: ${situation}${suffix}</li>`,
    queue: QUEUE_SITUATIONS.has(parsed.situation) ? true : QUEUE_FREE_SITUATIONS.has(parsed.situation) ? false : null,
  };
}

function formatNumber(value: number, locale: ChiassoRoadEventsLocale): string {
  return value.toLocaleString(LOCALE_TAG[locale], { maximumFractionDigits: 1 });
}

function sourceCitationHtml(): string {
  return `<p class="mt-3 text-sm text-body"><a href="${FEDRO_TDP_SOURCE_URL}" target="_blank" rel="noopener noreferrer">${FEDRO_TDP_SOURCE_CITATION}</a></p>`;
}

function paragraph(text: string): string {
  return `<p class="mt-2 text-sm text-body">${escapeHtml(text)}</p>`;
}

/** Visitors' clocks run a little slow or fast: a few minutes are not an error. */
const CLOCK_SKEW_MS = 5 * 60_000;

function readFetchedAt(payload: unknown, now: number): number | null {
  const fetchedAt = readTimestamp(asRecord(payload)?.fetchedAt);
  return fetchedAt !== null && fetchedAt <= now + CLOCK_SKEW_MS ? fetchedAt : null;
}

/** Render the public feed without turning missing or old data into a traffic claim. */
export function renderChiassoRoadEventsBody(
  payload: unknown,
  locale: ChiassoRoadEventsLocale,
  now = Date.now(),
): string {
  const value = asRecord(payload);
  const fetchedAt = readFetchedAt(payload, now);
  const copy = COPY[locale];
  const time = fetchedAt === null ? null : formatTimestamp(fetchedAt, locale);

  if (fetchedAt !== null && time !== null && now - fetchedAt > CHIASSO_ROAD_EVENTS_MAX_AGE_MS) {
    return `${paragraph(copy.lastData(time))}${sourceCitationHtml()}`;
  }
  const uncertain = `${paragraph([copy.uncertain, time === null ? '' : copy.lastData(time)].filter(Boolean).join(' '))}${sourceCitationHtml()}`;
  if (value?.schemaVersion !== 1 || value.status !== 'fresh' || !Array.isArray(value.events) || time === null) return uncertain;

  const notices: PanelNotice[] = [];
  let unreadable = 0;
  for (const entry of value.events) {
    const event = asRecord(entry);
    const validity = event ? validityNow(event, now) : 'unknown';
    if (event && (isRevokedOrUnavailable(event) || validity === 'invalid')) continue;
    const notice = event ? readNotice(event, locale) : 'unreadable';
    if (!notice) continue;
    if (notice === 'unreadable' || validity === 'unknown') unreadable += 1;
    else notices.push(notice);
  }

  // "No queues" needs every notice understood; otherwise say only what is known.
  const queue = notices.some((notice) => notice.queue === true);
  const clear = unreadable === 0 && notices.every((notice) => notice.queue === false);
  if (!queue && !clear && notices.length === 0) return uncertain;
  const headline = queue ? copy.queue : clear ? copy.noQueue : copy.notices;
  const ordered = [...notices].sort((a, b) => Number(b.queue === true) - Number(a.queue === true));
  const list = ordered.length > 0 ? `<ul class="mt-2">${ordered.map((notice) => notice.markup).join('')}</ul>` : '';
  return `<p class="mt-2 text-body"><strong>${escapeHtml(headline)}</strong> ${escapeHtml(copy.dataTime(time))}</p>${list}${paragraph(copy.scope)}${sourceCitationHtml()}`;
}

/** Load the browser-safe flag first, then the read-only public feed if enabled. */
export async function loadChiassoRoadEventsPanel(
  slot: HTMLElement,
  locale: ChiassoRoadEventsLocale,
  dependencies: RoadEventsPanelDependencies = {},
): Promise<() => void> {
  let active = true;
  const isActive = () => active && (dependencies.isActive?.() ?? true);
  const content = slot.querySelector<HTMLElement>('[data-chiasso-road-events-content]');
  if (!content) return () => { active = false; };
  const loadConfig = dependencies.loadConfig ?? (() => import('./firebase'));
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const now = dependencies.now ?? Date.now;

  try {
    const config = await loadConfig();
    if (!isActive() || !(await config.fetchAndActivate())) return () => { active = false; };
    if (!isActive() || await config.getConfigValue(CHIASSO_ROAD_EVENTS_FLAG) !== 'true') {
      return () => { active = false; };
    }
  } catch {
    return () => { active = false; };
  }

  if (!isActive()) return () => { active = false; };
  let payload: unknown = null;
  try {
    const response = await fetchImpl(ASTRA_ROAD_EVENTS_PATH, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'omit',
    });
    if (response.ok) payload = await response.json();
  } catch {
    // The enabled panel shows an uncertain state if its public feed is missing.
  }

  if (!isActive()) return () => { active = false; };
  const render = () => {
    content.innerHTML = renderChiassoRoadEventsBody(payload, locale, now());
  };
  render();
  slot.hidden = false;

  // A tab left open must stop claiming a traffic state once the data is old.
  const fetchedAt = readFetchedAt(payload, now());
  const remaining = fetchedAt === null ? 0 : fetchedAt + CHIASSO_ROAD_EVENTS_MAX_AGE_MS - now();
  const timer = remaining > 0 ? setTimeout(() => { if (isActive()) render(); }, remaining + 1_000) : undefined;
  return () => {
    active = false;
    clearTimeout(timer);
  };
}
