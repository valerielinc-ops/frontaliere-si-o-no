/**
 * Planned closures of the A9 Lainate–Como–Chiasso, read from the public file
 * behind the official "Chiusure previste" page of Autostrade per l'Italia.
 *
 * Facts only: kind, places, direction, times and cause. The operator's wording
 * is read for the exact junction names (the structured field says "Como" for
 * three different junctions) and to tell a continuous closure from a daily time
 * slot. It is never stored.
 */
export const A9_CLOSURES_SCHEMA_VERSION = 1;
export const A9_CLOSURES_DATA_URL = 'https://viabilita.autostrade.it/json/previsioni.json';
export const A9_CLOSURES_PAGE_URL = 'https://www.autostrade.it/it/previsioni';
/** The source publishes about one month ahead. */
export const A9_CLOSURES_HORIZON_DAYS = 30;
/** Past this age a copy says nothing about the motorway any more. */
export const A9_CLOSURES_MAX_AGE_MS = 48 * 3_600_000;

const DAY_MS = 86_400_000;
const ROAD = 'A09';
const CLOSURE_GROUP = 'C';

const KINDS = Object.freeze({
  'Tratto Chiuso': { kind: 'stretch', places: /^Tratto Chiuso tra (.+?) e (.+?) dalle ore /u },
  'Entrata Chiusa': { kind: 'entry', places: /^(.+?) in entrata e' chiuso al traffico /u },
  'Uscita Chiusa': { kind: 'exit', places: /^L'uscita di (.+?) e' chiusa al traffico /u },
  'Allacciamento Chiuso': { kind: 'junction', places: /^Chiuso al traffico (.+?) dalle ore /u },
  Deviazione: { kind: 'diversion', places: /^Deviazione su (.+?) dalle ore /u },
});
const MAX_PLACE_CHARS = 60;
/** Kilometres grow from Lainate to Chiasso: P follows them, N goes back. */
const DIRECTIONS = Object.freeze({ P: 'chiasso', N: 'lainate', B: 'both' });
const CAUSES = Object.freeze({
  lavori: 'works',
  'ripristino incidente': 'accident-repair',
  'transito trasporti eccezionali': 'oversize-transport',
});

const DAILY_SLOT = /dalle ore \d{2}:\d{2} alle ore \d{2}:\d{2} dal giorno/u;
const CONTINUOUS = /dalle ore \d{2}:\d{2} del giorno/u;

function text(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function instant(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** One closure in our own terms, or null when any fact it needs is unclear. */
function readClosure(event) {
  const label = text(event.t_des_fra_it);
  const shape = Object.hasOwn(KINDS, label) ? KINDS[label] : null;
  const direction = Object.hasOwn(DIRECTIONS, event.c_dir) ? DIRECTIONS[event.c_dir] : null;
  const startsAt = instant(event.d_sta);
  const endsAt = instant(event.d_sto);
  if (!shape || !direction || startsAt === null || endsAt === null || endsAt <= startsAt) return null;

  const wording = text(event.t_des_it);
  const places = shape.places.exec(wording)?.slice(1);
  // " e " inside a name would make the two ends of a stretch a guess.
  if (!places || places.some((place) => place.length > MAX_PLACE_CHARS || place.includes(' e '))) return null;

  // Up to a day the two wordings mean the same thing. Beyond it, "from 22:00 to
  // 05:00 from Monday to Friday" is a slot, not four days of closed motorway.
  let window = 'continuous';
  if (endsAt - startsAt > DAY_MS) {
    if (DAILY_SLOT.test(wording)) window = 'daily';
    else if (!CONTINUOUS.test(wording)) return null;
  }
  const cause = text(event.t_des_fra_cau_it).toLowerCase();
  return {
    kind: shape.kind,
    direction,
    from: places[0],
    to: places[1] ?? null,
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(endsAt).toISOString(),
    window,
    cause: Object.hasOwn(CAUSES, cause) ? CAUSES[cause] : null,
  };
}

/**
 * The source lists a closure only until it starts. Without this, a stretch shut
 * at 22:00 would be missing from the copy read at 23:00.
 */
function startedClosures(previous, now) {
  if (previous?.schemaVersion !== A9_CLOSURES_SCHEMA_VERSION || !Array.isArray(previous.closures)) return [];
  return previous.closures.filter((closure) => Date.parse(closure?.startsAt) <= now && Date.parse(closure?.endsAt) > now);
}

/**
 * @param {unknown} payload parsed previsioni.json
 * @param {{ now: Date, previous?: unknown }} options previous = the last copy we wrote
 * @returns {{ schemaVersion: number, fetchedAt: string, closures: object[], unreadable: number }}
 * @throws when the file is not the expected one: the caller keeps the last good copy
 */
export function buildA9Closures(payload, { now, previous = null }) {
  const events = payload?.events;
  // The file covers the whole network: an empty list is a fault, not good news.
  if (!Array.isArray(events) || events.length === 0) throw new Error('A9 closures: no events in the source file');
  if (!events.some((event) => typeof event?.c_str === 'string' && typeof event?.c_grp_tip === 'string')) {
    throw new Error('A9 closures: the source file changed shape');
  }
  const from = now.getTime();
  const until = from + A9_CLOSURES_HORIZON_DAYS * DAY_MS;
  const closures = new Map(startedClosures(previous, from).map((closure) => [JSON.stringify(closure), closure]));
  let unreadable = 0;
  for (const event of events) {
    if (event?.c_str !== ROAD || event.c_grp_tip !== CLOSURE_GROUP) continue;
    const closure = readClosure(event);
    if (!closure) {
      unreadable += 1;
      continue;
    }
    if (Date.parse(closure.endsAt) <= from || Date.parse(closure.startsAt) > until) continue;
    closures.set(JSON.stringify(closure), closure);
  }
  return {
    schemaVersion: A9_CLOSURES_SCHEMA_VERSION,
    fetchedAt: now.toISOString(),
    closures: [...closures.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt)
      || a.endsAt.localeCompare(b.endsAt) || a.from.localeCompare(b.from) || a.kind.localeCompare(b.kind)),
    unreadable,
  };
}
