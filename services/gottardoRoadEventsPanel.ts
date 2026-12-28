import { ASTRA_ROAD_EVENTS_PATH } from './publicConfigConstants.mjs';
import type { GottardoTrafficLocale } from './gottardoTrafficPaths';

export const GOTTARDO_ROAD_EVENTS_FLAG = 'GOTTARDO_ROAD_EVENTS_ENABLED';
export const GOTTARDO_ROAD_EVENTS_MAX_AGE_MS = 30 * 60_000;
export const GOTTARDO_ROAD_EVENTS_SOURCE_URL = 'https://opentransportdata.swiss/en/road-traffic/';

interface PublicConfigReader {
  fetchAndActivate(): Promise<boolean>;
  getConfigValue(key: string): Promise<string>;
}

interface PanelDependencies {
  loadConfig?: () => Promise<PublicConfigReader>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  isActive?: () => boolean;
}

interface RoadEventCopy {
  source: string;
  updatedAt: (time: string) => string;
  lastData: (time: string) => string;
  unknownHeading: string;
  unknown: string;
  noNotice: string;
  directionLabel: string;
  directions: Record<Direction, string>;
  routes: Record<Road, string>;
  notice: string;
  routeUncertain: string;
}

type Road = 'A2' | 'A13';
type Direction = 'north' | 'south' | 'both' | 'unknown';

const COPY: Record<GottardoTrafficLocale, RoadEventCopy> = {
  it: {
    source: 'USTRA / FEDRO',
    updatedAt: (time) => `Feed aggiornato: ${time}.`,
    lastData: (time) => `Ultimo dato del feed: ${time}.`,
    unknownHeading: 'Stato non verificabile.',
    unknown: 'Direzione e situazione del traffico non sono verificabili senza dati USTRA recenti e leggibili; questa pagina non può confermare se la tratta sia aperta. Ora del dato: non disponibile.',
    noNotice: 'Nessun avviso attivo corrispondente nel feed USTRA; non c’è una direzione da riportare. Questo non conferma che la strada sia aperta.',
    directionLabel: 'Direzione',
    directions: { north: 'Nord', south: 'Sud', both: 'Entrambe le direzioni', unknown: 'Direzione non leggibile' },
    routes: { A2: 'A2 · asse del Gottardo', A13: 'A13 · asse del San Bernardino' },
    notice: 'Avviso USTRA',
    routeUncertain: 'Il feed contiene un dato non leggibile per questa tratta; stato e direzione restano non confermati.',
  },
  en: {
    source: 'FEDRO / ASTRA',
    updatedAt: (time) => `Feed updated: ${time}.`,
    lastData: (time) => `Last feed data: ${time}.`,
    unknownHeading: 'Status cannot be verified.',
    unknown: 'Direction and traffic conditions cannot be verified without recent, readable FEDRO data; this page cannot confirm whether the route is open. Data time: unavailable.',
    noNotice: 'No matching active FEDRO notice is in the feed, so there is no direction to report. This does not confirm that the road is open.',
    directionLabel: 'Direction',
    directions: { north: 'Northbound', south: 'Southbound', both: 'Both directions', unknown: 'Direction unreadable' },
    routes: { A2: 'A2 · Gotthard corridor', A13: 'A13 · San Bernardino corridor' },
    notice: 'FEDRO notice',
    routeUncertain: 'The feed contains unreadable data for this route; its status and direction remain unconfirmed.',
  },
  de: {
    source: 'ASTRA / FEDRO',
    updatedAt: (time) => `Feed aktualisiert: ${time}.`,
    lastData: (time) => `Letzter Datenstand des Feeds: ${time}.`,
    unknownHeading: 'Status nicht überprüfbar.',
    unknown: 'Richtung und Verkehrslage lassen sich ohne aktuelle, lesbare ASTRA-Daten nicht überprüfen; diese Seite kann nicht bestätigen, ob die Strecke offen ist. Datenzeit: nicht verfügbar.',
    noNotice: 'Im ASTRA-Feed liegt keine passende aktive Meldung vor; daher gibt es keine Richtung zu melden. Das bestätigt nicht, dass die Strasse offen ist.',
    directionLabel: 'Richtung',
    directions: { north: 'Nordwärts', south: 'Südwärts', both: 'Beide Richtungen', unknown: 'Richtung nicht lesbar' },
    routes: { A2: 'A2 · Gotthardachse', A13: 'A13 · San-Bernardino-Achse' },
    notice: 'ASTRA-Meldung',
    routeUncertain: 'Der Feed enthält für diese Strecke unlesbare Daten; Status und Richtung bleiben unbestätigt.',
  },
  fr: {
    source: 'OFROU / FEDRO',
    updatedAt: (time) => `Flux mis à jour : ${time}.`,
    lastData: (time) => `Dernière donnée du flux : ${time}.`,
    unknownHeading: 'État non vérifiable.',
    unknown: 'La direction et la situation ne sont pas vérifiables sans données OFROU récentes et lisibles ; cette page ne peut pas confirmer que l’itinéraire est ouvert. Heure des données : indisponible.',
    noNotice: 'Aucun avis actif correspondant dans le flux OFROU ; il n’y a donc pas de direction à indiquer. Cela ne confirme pas que la route est ouverte.',
    directionLabel: 'Direction',
    directions: { north: 'Vers le nord', south: 'Vers le sud', both: 'Dans les deux sens', unknown: 'Direction illisible' },
    routes: { A2: 'A2 · axe du Gothard', A13: 'A13 · axe du San Bernardino' },
    notice: 'Avis OFROU',
    routeUncertain: 'Le flux contient une donnée illisible pour cet itinéraire ; son état et sa direction restent non confirmés.',
  },
};

const LOCALE_TAG: Record<GottardoTrafficLocale, string> = {
  it: 'it-CH',
  en: 'en-GB',
  de: 'de-CH',
  fr: 'fr-CH',
};

const CLOCK_SKEW_MS = 5 * 60_000;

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

function readFetchedAt(payload: unknown, now: number): number | null {
  const fetchedAt = readTimestamp(asRecord(payload)?.fetchedAt);
  return fetchedAt !== null && fetchedAt <= now + CLOCK_SKEW_MS ? fetchedAt : null;
}

function formatTimestamp(value: number, locale: GottardoTrafficLocale): string {
  return new Intl.DateTimeFormat(LOCALE_TAG[locale], {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/Zurich',
  }).format(value);
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function isRevoked(event: Record<string, unknown>): boolean {
  if (['revoked', 'cancel', 'cancelled', 'canceled', 'suspended'].some((key) => event[key] === true)) return true;
  const status = typeof event.status === 'string' ? event.status.trim().toLowerCase() : '';
  return ['revoked', 'cancelled', 'canceled', 'suspended'].includes(status);
}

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

function readDirection(title: string, road: Road): Direction {
  const match = /^A\s*(2|13)\s+.+?\s*(<->|->)\s*(.+?)(?=\s+(?:tra|fra)\b|$)/iu.exec(title.replace(/\s+/gu, ' ').trim());
  if (!match || `A${match[1]}` !== road) return 'unknown';
  const [, , arrow, destination] = match;
  if (arrow === '<->') return 'both';
  if (road === 'A2') {
    if (/gottard|gotthard|gothard/iu.test(destination)) return 'north';
    if (/chiasso/iu.test(destination)) return 'south';
  } else {
    if (/san\s+bernardino|s\.\s*bernardino/iu.test(destination)) return 'north';
    if (/bellinzona/iu.test(destination)) return 'south';
  }
  return 'unknown';
}

function readTitle(event: Record<string, unknown>, locale: GottardoTrafficLocale): { title: string; lang: string; sourceTitle: string } | null {
  const byLocale = asRecord(event.titleByLocale);
  const sourceTitle = typeof event.title === 'string'
    ? event.title
    : typeof byLocale?.it === 'string' ? byLocale.it : '';
  if (!sourceTitle.trim()) return null;
  for (const lang of [locale, 'it', 'de', 'fr', 'en']) {
    const candidate = byLocale?.[lang];
    if (typeof candidate === 'string' && candidate.trim()) return { title: candidate, lang, sourceTitle };
  }
  return { title: sourceTitle, lang: 'it', sourceTitle };
}

interface Notice {
  direction: Direction;
  title: string;
  lang: string;
}

export function renderGottardoRoadEventsBody(
  payload: unknown,
  locale: GottardoTrafficLocale,
  now = Date.now(),
): string {
  const value = asRecord(payload);
  const fetchedAt = readFetchedAt(payload, now);
  const time = fetchedAt === null ? null : formatTimestamp(fetchedAt, locale);
  const copy = COPY[locale];
  const fresh = value?.schemaVersion === 1 && value.status === 'fresh' && Array.isArray(value.events) && time !== null;
  const stale = fetchedAt !== null && now - fetchedAt > GOTTARDO_ROAD_EVENTS_MAX_AGE_MS;
  const notices: Record<Road, Notice[]> = { A2: [], A13: [] };
  const unreadable = new Set<Road>();

  if (fresh && !stale) {
    for (const entry of value.events as unknown[]) {
      const event = asRecord(entry);
      if (!event || (event.road !== 'A2' && event.road !== 'A13')) continue;
      const road = event.road;
      if (isRevoked(event) || validityNow(event, now) === 'invalid') continue;
      const official = readTitle(event, locale);
      const direction = official ? readDirection(official.sourceTitle, road) : 'unknown';
      if (!official || direction === 'unknown' || validityNow(event, now) === 'unknown') {
        unreadable.add(road);
        continue;
      }
      notices[road].push({ direction, title: official.title, lang: official.lang });
    }
  }

  const routeHtml = (road: Road): string => {
    const title = `<h3 class="mt-3 font-bold">${escapeHtml(copy.routes[road])}</h3>`;
    if (!fresh || stale || time === null) return `${title}<p>${escapeHtml(copy.unknown)}</p>`;
    if (unreadable.has(road)) return `${title}<p>${escapeHtml(copy.routeUncertain)}</p>`;
    const entries = notices[road];
    if (entries.length === 0) return `${title}<p>${escapeHtml(copy.noNotice)}</p>`;
    const list = entries.map((entry) => {
      const titleText = `<span lang="${escapeHtml(entry.lang)}">${escapeHtml(entry.title)}</span>`;
      return `<li><strong>${escapeHtml(copy.directionLabel)} : ${escapeHtml(copy.directions[entry.direction])}</strong> · ${escapeHtml(copy.notice)}: ${titleText}</li>`;
    }).join('');
    return `${title}<ul class="mt-2 list-disc pl-6">${list}</ul>`;
  };

  if (!fresh || stale || time === null) {
    const freshness = fetchedAt === null ? '' : ` ${copy.lastData(formatTimestamp(fetchedAt, locale))}`;
    return `<p><strong>${escapeHtml(copy.unknownHeading)}</strong> ${escapeHtml(copy.unknown + freshness)}</p>${routeHtml('A2')}${routeHtml('A13')}`;
  }

  return `<p>${escapeHtml(copy.updatedAt(time))} <span>${escapeHtml(copy.source)}</span></p>${routeHtml('A2')}${routeHtml('A13')}`;
}

async function loadPanel(
  slot: HTMLElement,
  locale: GottardoTrafficLocale,
  contentSelector: string,
  render: (payload: unknown, locale: GottardoTrafficLocale, now: number) => string,
  dependencies: PanelDependencies,
): Promise<() => void> {
  let active = true;
  const isActive = () => active && (dependencies.isActive?.() ?? true);
  const content = slot.querySelector<HTMLElement>(contentSelector);
  if (!content) return () => { active = false; };
  const loadConfig = dependencies.loadConfig ?? (() => import('./firebase'));
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const now = dependencies.now ?? Date.now;

  try {
    const config = await loadConfig();
    if (!isActive() || !(await config.fetchAndActivate())) return () => { active = false; };
    if (!isActive() || await config.getConfigValue(GOTTARDO_ROAD_EVENTS_FLAG) !== 'true') return () => { active = false; };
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
    // The initial static panel already says unknown; a failed read stays that way.
  }

  if (!isActive()) return () => { active = false; };
  const redraw = () => { content.innerHTML = render(payload, locale, now()); };
  redraw();
  slot.hidden = false;
  const fetchedAt = readFetchedAt(payload, now());
  const remaining = fetchedAt === null ? -1 : fetchedAt + GOTTARDO_ROAD_EVENTS_MAX_AGE_MS - now();
  const timer = remaining >= 0 ? setTimeout(() => { if (isActive()) redraw(); }, remaining + 1) : undefined;
  return () => {
    active = false;
    clearTimeout(timer);
  };
}

export function loadGottardoRoadEventsPanel(
  slot: HTMLElement,
  locale: GottardoTrafficLocale,
  dependencies: PanelDependencies = {},
): Promise<() => void> {
  return loadPanel(
    slot,
    locale,
    '[data-gottardo-road-events-content]',
    renderGottardoRoadEventsBody,
    dependencies,
  );
}
