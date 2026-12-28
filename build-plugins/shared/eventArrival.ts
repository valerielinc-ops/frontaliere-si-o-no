/**
 * «How to get there» for an event page: nearest public transport stop and
 * nearest border crossing, from the event's own coordinates. No network.
 *
 * Stops come from data/swiss-stops.json (scripts/generate-swiss-stops.mjs).
 * Their licence (opendata.swiss, «Open use. Must provide the source») asks for
 * author, title and link, so the stop sentence always carries all three.
 */
import { slugifyCrossingName } from '../../services/borderCrossingSlug';
import { nearestOpenCrossing } from '../../services/nearestBorderCrossing';
import { haversineKm } from '../../scripts/lib/haversine.mjs';
import { BORDER_WAIT_CROSSINGS, buildOggiPath, type BorderCrossingSlug } from '../borderWaitData';
import { CITY_EXONYMS } from './cityExonyms';
import { escHtml } from './htmlEscape';
import { resolveLocalityPostalCode } from './postalCodes';

export type EventArrivalLocale = 'it' | 'en' | 'de' | 'fr';
/** Name, latitude, longitude: one row of data/swiss-stops.json. */
export type SwissStop = readonly [name: string, lat: number, lng: number];
export type SwissStopIndex = ReadonlyMap<string, readonly SwissStop[]>;

export interface EventArrivalEvent {
  geo?: { lat: number; lng: number };
  canton?: string;
  comune?: string;
  placeName?: string;
  venue?: string;
  address?: { street?: string; locality?: string };
}

export interface EventArrival {
  stop?: { name: string; metres: number };
  crossing?: { name: string; km: number; slug?: BorderCrossingSlug };
}

// Wider than MAX_STOP_KM in both directions at Swiss latitudes (2.2 by 1.5 km),
// so the nine cells around a point hold every stop within reach.
const CELL_DEGREES = 0.02;
const MAX_STOP_KM = 1;
const MAX_CROSSING_KM = 30;
const CROSSINGS_WITH_PAGE: ReadonlySet<string> = new Set(BORDER_WAIT_CROSSINGS);

const cell = (degrees: number): number => Math.floor(degrees / CELL_DEGREES);

export function buildSwissStopIndex(stops: readonly SwissStop[]): SwissStopIndex {
  const index = new Map<string, SwissStop[]>();
  for (const stop of stops) {
    const key = `${cell(stop[1])}|${cell(stop[2])}`;
    const list = index.get(key);
    if (list) list.push(stop);
    else index.set(key, [stop]);
  }
  return index;
}

function nearestStop(lat: number, lng: number, index: SwissStopIndex): EventArrival['stop'] {
  let best: { name: string; km: number } | undefined;
  for (let row = cell(lat) - 1; row <= cell(lat) + 1; row += 1) {
    for (let column = cell(lng) - 1; column <= cell(lng) + 1; column += 1) {
      for (const [name, stopLat, stopLng] of index.get(`${row}|${column}`) ?? []) {
        const km = haversineKm(lat, lng, stopLat, stopLng);
        if (km <= MAX_STOP_KM && (!best || km < best.km)) best = { name, km };
      }
    }
  }
  return best && { name: best.name, metres: Math.max(50, Math.round(best.km * 20) * 50) };
}

const placeKey = (value: string | undefined): string =>
  (value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const EXONYM_KEYS: ReadonlySet<string> = new Set(
  Object.values(CITY_EXONYMS).flatMap((names) => Object.values(names).map(placeKey)),
);

/** «Zurigo», «Sion / Sitten», «4915 St. Urban» name a town: their point is its centre, not the venue. */
function namesATown(venue: string, event: EventArrivalEvent): boolean {
  const towns = [event.comune, event.placeName, event.address?.locality].map(placeKey);
  return venue.replace(/^\d{4}\s+/u, '').split('/').some((part) => {
    const key = placeKey(part);
    return towns.includes(key) || EXONYM_KEYS.has(key) || !!resolveLocalityPostalCode(part, event.canton);
  });
}

function hasExactPoint(event: EventArrivalEvent): boolean {
  if (event.address?.street?.trim()) return true;
  return !!event.canton && !!event.venue?.trim() && !namesATown(event.venue, event);
}

export function eventArrival(event: EventArrivalEvent, stops: SwissStopIndex): EventArrival {
  const { lat, lng } = event.geo ?? {};
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return {};
  const arrival: EventArrival = {};
  const stop = hasExactPoint(event) ? nearestStop(lat, lng, stops) : undefined;
  if (stop) arrival.stop = stop;
  const { crossing, distanceKm } = nearestOpenCrossing(lat, lng);
  if (distanceKm <= MAX_CROSSING_KM) {
    const slug = slugifyCrossingName(crossing.name);
    arrival.crossing = {
      name: crossing.name,
      km: Math.round(distanceKm),
      ...(CROSSINGS_WITH_PAGE.has(slug) ? { slug: slug as BorderCrossingSlug } : {}),
    };
  }
  return arrival;
}

const STOP_SENTENCE: Record<EventArrivalLocale, (name: string, metres: number) => string> = {
  it: (name, metres) => `Fermata più vicina: ${name}, a circa ${metres} metri in linea d’aria`,
  en: (name, metres) => `Nearest stop: ${name}, about ${metres} metres away in a straight line`,
  de: (name, metres) => `Nächste Haltestelle: ${name}, rund ${metres} Meter Luftlinie`,
  fr: (name, metres) => `Arrêt le plus proche : ${name}, à environ ${metres} mètres à vol d’oiseau`,
};

const STOP_SOURCE: Record<EventArrivalLocale, { label: string; title: string; author: string }> = {
  it: { label: 'fonte:', title: 'Stazioni per i trasporti pubblici', author: 'Ufficio federale dei trasporti UFT' },
  en: { label: 'source:', title: 'Public transport stops', author: 'Federal Office of Transport FOT' },
  de: { label: 'Quelle:', title: 'Haltestellen des öffentlichen Verkehrs', author: 'Bundesamt für Verkehr BAV' },
  fr: { label: 'source :', title: 'Arrêts des transports publics', author: 'Office fédéral des transports OFT' },
};

function stopSource(locale: EventArrivalLocale): string {
  const { label, title, author } = STOP_SOURCE[locale];
  const href = `https://opendata.swiss/${locale}/dataset/haltestellen-des-offentlichen-verkehrs`;
  return `(${label} <a class="ev-lnk" href="${href}" rel="noopener" target="_blank">${title}</a>, ${author})`;
}

// «that we track»: the list of crossings does not hold every minor one.
const CROSSING_SENTENCE: Record<EventArrivalLocale, (name: string, km: number) => string> = {
  it: (name, km) => `Valico più vicino fra quelli che seguiamo: ${name}, a ${km < 1 ? 'meno di 1' : `circa ${km}`} km in linea d’aria.`,
  en: (name, km) => `Nearest border crossing that we track: ${name}, ${km < 1 ? 'less than 1' : `about ${km}`} km away in a straight line.`,
  de: (name, km) => `Nächster Grenzübergang auf unserer Liste: ${name}, ${km < 1 ? 'weniger als 1' : `rund ${km}`} km Luftlinie.`,
  fr: (name, km) => `Poste-frontière le plus proche parmi ceux que nous suivons : ${name}, à ${km < 1 ? 'moins de 1' : `environ ${km}`} km à vol d’oiseau.`,
};

/** One paragraph per known fact; an empty string when nothing is known. */
export function renderEventArrival({ stop, crossing }: EventArrival, locale: EventArrivalLocale): string {
  const sentences: string[] = [];
  if (stop) sentences.push(`${STOP_SENTENCE[locale](escHtml(stop.name), stop.metres)} ${stopSource(locale)}.`);
  if (crossing) {
    const name = escHtml(crossing.name);
    const link = crossing.slug ? `<a class="ev-lnk" href="${buildOggiPath(locale, crossing.slug)}">${name}</a>` : name;
    sentences.push(CROSSING_SENTENCE[locale](link, crossing.km));
  }
  return sentences.map((sentence) => `<p class="ev-p-sm3">${sentence}</p>`).join('');
}
