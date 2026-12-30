/**
 * Turns one FEDRO notice of the public road-events feed into a sentence for
 * readers. Shared by the Chiasso and the Gotthard panels: the official text is
 * written for control rooms ("Situazione: problemi di traffico cantiere,
 * lunghezza [km] 1.45 Aggiunta 1: …"), and has no English.
 */
export type RoadNoticeLocale = 'it' | 'en' | 'de' | 'fr';
export type RoadNoticeRoad = 'A2' | 'A13';
export type RoadNoticeDirection = 'north' | 'south' | 'both';

/** Keyed by the Italian text. An unknown situation keeps the official wording. */
const SITUATIONS: Record<string, Record<RoadNoticeLocale, string>> = {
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

const MEASURES: Record<RoadNoticeLocale, { tag: string; minutes: (value: string) => string }> = {
  it: { tag: 'it-CH', minutes: (value) => `${value} min di ritardo` },
  en: { tag: 'en-GB', minutes: (value) => `${value} min delay` },
  de: { tag: 'de-CH', minutes: (value) => `${value} Min. Zeitverlust` },
  fr: { tag: 'fr-CH', minutes: (value) => `${value} min de retard` },
};

/**
 * The places FEDRO names as the two ends of a direction, from south to north.
 * "A2 Luzern -> S. Gottardo" goes south and "A2 Chiasso -> S. Gottardo" north:
 * the destination alone does not tell the direction.
 */
const ROAD_ENDS: Record<RoadNoticeRoad, readonly string[]> = {
  A2: ['Chiasso', 'Lugano', 'Bellinzona', 'S\\.\\s*Gottardo|San Gottardo|Gotthard|St-Gothard', 'Luzern|Lucerna|Lucerne'],
  A13: ['Bellinzona', 'S\\.\\s*Bernardino|San Bernardino', 'Chur|Coira|Coire'],
};
const NOTICE_HEADERS = Object.fromEntries((Object.keys(ROAD_ENDS) as RoadNoticeRoad[]).map((road) => [
  road,
  new RegExp(`^A\\s*${road.slice(1)}\\s+(.+?)\\s*(<->|->)\\s*(${ROAD_ENDS[road].join('|')})\\s+(.+)$`, 'u'),
])) as Record<RoadNoticeRoad, RegExp>;

/** compactTitle() in functions/src/astraDatex.js cuts every notice here. */
const SOURCE_TITLE_LIMIT = 240;
const SITUATION_LABEL = /\s*(?:Situazione|Sachlage|Situation):\s*/u;
const FOLLOWING_LABEL = /\s+(?:Limitazione del traffico|Verkehrsführung|Gestion du trafic|Causa|Ursache|Raison|Durata|Dauer|Durée|(?:Aggiunta|Zusatz|Complément) \d+):.*$/u;
const SITUATION_LENGTH = /,?\s*(?:lunghezza|Länge|longueur)?\s*\[km\]\s*[\d.,]*/u;

interface ParsedNotice {
  direction: RoadNoticeDirection;
  place: string;
  situation: string;
  kilometres: number | null;
  minutes: number | null;
}

export interface RoadNotice {
  direction: RoadNoticeDirection;
  /** The stretch in the official Italian text, to select notices by place. */
  sourcePlace: string;
  /** Escaped "stretch: situation (length, delay)". */
  detailHtml: string;
  /** null: the wording does not say whether there is a queue. */
  queue: boolean | null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function endRank(road: RoadNoticeRoad, place: string): number {
  return ROAD_ENDS[road].findIndex((names) => new RegExp(`^(?:${names})$`, 'u').test(place));
}

/** null when an unknown origin leaves both directions possible. */
function readDirection(road: RoadNoticeRoad, origin: string, arrow: string, destination: string): RoadNoticeDirection | null {
  if (arrow === '<->') return 'both';
  const to = endRank(road, destination);
  const from = endRank(road, origin);
  if (to === 0) return 'south';
  if (from < 0 || from === to) return null;
  return to > from ? 'north' : 'south';
}

/** A measure counts only with its number, and only if the cut did not clip it. */
function readMeasure(text: string, unit: 'km' | 'min'): number | null {
  const match = new RegExp(`\\[${unit}\\]\\s*(\\d+(?:[.,]\\d+)?)`, 'u').exec(text);
  if (!match) return null;
  if (text.length >= SOURCE_TITLE_LIMIT && match.index + match[0].length >= text.length) return null;
  const value = Number(match[1].replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function parseNotice(road: RoadNoticeRoad, text: string): ParsedNotice | null {
  const header = NOTICE_HEADERS[road].exec(text.replace(/\s+/gu, ' ').trim());
  if (!header) return null;
  const [, origin, arrow, destination, rest] = header;
  const direction = readDirection(road, origin.trim(), arrow, destination);
  const label = SITUATION_LABEL.exec(rest);
  if (!direction || !label || label.index === 0) return null;
  const details = rest.slice(label.index + label[0].length);
  const situation = details.replace(FOLLOWING_LABEL, '').replace(SITUATION_LENGTH, '').trim();
  if (!situation) return null;
  return {
    direction,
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

/** FEDRO writes the kind of place before its name, even when the name has it. */
function readablePlace(place: string, lang: string, locale: RoadNoticeLocale): string {
  if (lang === 'fr') {
    return place.replace(/Jonction autoroutière/gu, 'jonction').replace(/\bParking\b/gu, 'parking')
      .replace(/\b(?:Tunnel )+/gu, 'tunnel ');
  }
  if (lang === 'de') return place.replace(/\bTunnel (?=\S*[Tt]unnel\b)/gu, '');
  if (lang !== 'it') return place;
  if (locale !== 'en') {
    return place.replace(/Svincolo autostradale/gu, 'svincolo').replace(/Parcheggio/gu, 'parcheggio')
      .replace(/\b(?:Galleria )+/gu, 'galleria ')
      .replace(/ E (?=svincolo|parcheggio|galleria)/gu, ' e ');
  }
  return place.replace(/^tra /u, 'between ').replace(/Svincolo autostradale/gu, 'junction')
    .replace(/Parcheggio Area di dosaggio/gu, 'metering area').replace(/Parcheggio/gu, 'rest area')
    .replace(/-Dogana commerciale/gu, ' commercial customs')
    .replace(/\b(?:Galleria )+(?:del(?:la)? )?(.+?)(?= E |$)/gu, '$1 tunnel')
    .replace(/ E /gu, ' and ');
}

/** Returns null when the road, the direction, the stretch or the situation cannot be read. */
export function readRoadNotice(event: Record<string, unknown>, locale: RoadNoticeLocale): RoadNotice | null {
  const { road } = event;
  if (road !== 'A2' && road !== 'A13') return null;
  const source = noticeText(event, 'it');
  const parsed = source && parseNotice(road, source.text);
  if (!parsed) return null;

  const official = noticeText(event, locale);
  const shown = (official && parseNotice(road, official.text)) ?? parsed;
  const lang = official && shown !== parsed ? official.lang : source.lang;
  const known = Object.hasOwn(SITUATIONS, parsed.situation) ? SITUATIONS[parsed.situation][locale] : null;
  const situation = known !== null
    ? escapeHtml(known)
    : lang === locale ? escapeHtml(shown.situation) : `<span lang="${lang}">${escapeHtml(shown.situation)}</span>`;
  const { tag, minutes } = MEASURES[locale];
  const format = (value: number) => value.toLocaleString(tag, { maximumFractionDigits: 1 });
  const measures = [
    parsed.kilometres === null ? null : `${format(parsed.kilometres)} km`,
    parsed.minutes === null ? null : minutes(format(parsed.minutes)),
  ].filter((value): value is string => value !== null);
  const suffix = measures.length > 0 ? ` (${escapeHtml(measures.join(', '))})` : '';

  return {
    direction: parsed.direction,
    sourcePlace: parsed.place,
    detailHtml: `${escapeHtml(readablePlace(shown.place, lang, locale))}: ${situation}${suffix}`,
    queue: QUEUE_SITUATIONS.has(parsed.situation) ? true : QUEUE_FREE_SITUATIONS.has(parsed.situation) ? false : null,
  };
}
