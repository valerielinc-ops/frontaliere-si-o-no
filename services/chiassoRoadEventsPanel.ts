import { ASTRA_ROAD_EVENTS_PATH } from './publicConfigConstants.mjs';
import { asRecord, escapeHtml, readRoadNotice } from './roadNoticeText';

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
}

type Direction = 'south' | 'north' | 'both';

const COPY: Record<ChiassoRoadEventsLocale, RoadEventsCopy> = {
  it: {
    queue: 'Code o rallentamenti segnalati sull’A2 tra Lugano e Chiasso.',
    notices: 'Avvisi attivi sull’A2 tra Lugano e Chiasso.',
    noQueue: 'L’USTRA non segnala code sull’A2 tra Lugano e Chiasso.',
    uncertain: 'Stato del traffico non verificabile al momento.',
    dataTime: (time) => `Dato aggiornato: ${time}.`,
    lastData: (time) => `Ultimo dato: ${time}.`,
    scope: 'Gli avvisi riguardano l’autostrada in Svizzera, non l’attesa in dogana.',
    towards: { south: 'Direzione Chiasso', north: 'Direzione Gottardo', both: 'Nelle due direzioni' },
  },
  en: {
    queue: 'Queues or slow traffic reported on the A2 between Lugano and Chiasso.',
    notices: 'Active notices on the A2 between Lugano and Chiasso.',
    noQueue: 'FEDRO reports no queues on the A2 between Lugano and Chiasso.',
    uncertain: 'The traffic situation cannot be verified right now.',
    dataTime: (time) => `Updated: ${time}.`,
    lastData: (time) => `Last data: ${time}.`,
    scope: 'These notices cover the motorway in Switzerland, not the wait at customs.',
    towards: { south: 'Towards Chiasso', north: 'Towards the Gotthard', both: 'Both directions' },
  },
  de: {
    queue: 'Stau oder stockender Verkehr auf der A2 zwischen Lugano und Chiasso gemeldet.',
    notices: 'Aktive Meldungen auf der A2 zwischen Lugano und Chiasso.',
    noQueue: 'Das ASTRA meldet keinen Stau auf der A2 zwischen Lugano und Chiasso.',
    uncertain: 'Die Verkehrslage lässt sich derzeit nicht überprüfen.',
    dataTime: (time) => `Aktualisiert: ${time}.`,
    lastData: (time) => `Letzter Datenstand: ${time}.`,
    scope: 'Die Meldungen betreffen die Autobahn in der Schweiz, nicht die Wartezeit am Zoll.',
    towards: { south: 'Richtung Chiasso', north: 'Richtung Gotthard', both: 'Beide Richtungen' },
  },
  fr: {
    queue: 'Bouchons ou ralentissements signalés sur l’A2 entre Lugano et Chiasso.',
    notices: 'Avis en cours sur l’A2 entre Lugano et Chiasso.',
    noQueue: 'L’OFROU ne signale aucun bouchon sur l’A2 entre Lugano et Chiasso.',
    uncertain: 'La situation du trafic n’est pas vérifiable pour le moment.',
    dataTime: (time) => `Mise à jour : ${time}.`,
    lastData: (time) => `Dernière donnée : ${time}.`,
    scope: 'Ces avis concernent l’autoroute en Suisse, pas l’attente à la douane.',
    towards: { south: 'Direction Chiasso', north: 'Direction Gothard', both: 'Dans les deux sens' },
  },
};

const LOCALE_TAG: Record<ChiassoRoadEventsLocale, string> = {
  it: 'it-CH',
  en: 'en-GB',
  de: 'de-CH',
  fr: 'fr-CH',
};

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

/** Places on the A2 between Lugano and the border, without accents. */
const LUGANO_CHIASSO_PLACES = /(?:chiasso|brogeda|balerna|mendrisio|coldrerio|capolago|melano|maroggia|bissone|melide|paradiso|grancia|lugano[\s-]*sud)/u;

function withoutAccents(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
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
  const notice = readRoadNotice(event, locale);
  if (!notice) return 'unreadable';
  if (!LUGANO_CHIASSO_PLACES.test(withoutAccents(notice.sourcePlace))) return null;

  return {
    markup: `<li class="mt-2 text-body"><strong>${escapeHtml(COPY[locale].towards[notice.direction])}</strong>, ${notice.detailHtml}</li>`,
    queue: notice.queue,
  };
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
  const list = ordered.length > 0 ? `<ul class="mt-2">${[...new Set(ordered.map((notice) => notice.markup))].join('')}</ul>` : '';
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
