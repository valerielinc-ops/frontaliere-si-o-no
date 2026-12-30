// Offline ASTRA SituationPublication adapter. The transport owns the request
// clock; the provider's publicationTime orders snapshots, not polling windows.
import { XMLParser, XMLValidator } from 'fast-xml-parser';

export const DATEX_SITUATIONS_URL =
  'https://api.opentransportdata.swiss/TDP/Soap_Datex2/TrafficSituations/Pull';
export const DATEX_SOAP_ACTION =
  'http://opentransportdata.swiss/TDP/Soap_Datex2/Pull/v1/pullTrafficMessages';

/** Complete, unconditional ASTRA full pull; no If-Modified-Since delta. */
export function datexPullRequestBody() {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <d2LogicalModel xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" modelBaseVersion="2" xmlns="http://datex2.eu/schema/2/2_0">
      <exchange>
        <supplierIdentification><country>ch</country><nationalIdentifier>frontaliereticino</nationalIdentifier></supplierIdentification>
        <subscription>
          <operatingMode>operatingMode1</operatingMode>
          <subscriptionStartTime>2025-01-01T00:00:00+00:00</subscriptionStartTime>
          <subscriptionState>active</subscriptionState>
          <updateMethod>singleElementUpdate</updateMethod>
          <target><address></address><protocol>http</protocol></target>
        </subscription>
      </exchange>
    </d2LogicalModel>
  </soap:Body>
</soap:Envelope>`;
}

const SOAP = 'http://schemas.xmlsoap.org/soap/envelope/';
const DATEX = 'http://datex2.eu/schema/2/2_0';
const XSI = 'http://www.w3.org/2001/XMLSchema-instance';
const MAX_DELTA_AGE_MS = 5 * 60_000;
const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  processEntities: false,
});
const revocationPrefix = /^\s*(?:aufgehoben|révoqué|revocato)\s*:/iu;
const releasePrefix = /^\s*(?:freigegeben|libéré|approvato)\s*:\s*/iu;
const TITLE_LIMIT = 240;

function nodes(entries, inherited = {}) {
  return entries.flatMap((entry) => {
    const name = Object.keys(entry).find((key) => !key.startsWith('#') && !key.startsWith('?') && key !== ':@');
    if (!name) return [];
    const attrs = entry[':@'] ?? {};
    const namespaces = { ...inherited };
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'xmlns') namespaces[''] = value;
      else if (key.startsWith('xmlns:')) namespaces[key.slice(6)] = value;
    }
    const separator = name.indexOf(':');
    const prefix = separator === -1 ? '' : name.slice(0, separator);
    return [{ name: name.slice(separator + 1), ns: namespaces[prefix], attrs, namespaces, entries: entry[name] }];
  });
}

function children(parent, name, ns = DATEX) {
  return nodes(parent.entries, parent.namespaces).filter((child) => child.name === name && child.ns === ns);
}

function child(parent, name, ns = DATEX) {
  if (!parent) return undefined;
  const matches = children(parent, name, ns);
  if (matches.length > 1) throw new Error('Ambiguous DATEX II element: ' + name);
  return matches[0];
}

function content(node) {
  return node?.entries.map((entry) => entry['#text'] ?? '').join('').trim() || null;
}

function compactTitle(raw) {
  return String(raw ?? '')
    .replace(/&(amp|lt|gt|quot|apos);/gu, (_entity, name) => ({
      amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    })[name])
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, TITLE_LIMIT);
}

/**
 * The notice as readers get it: "Approvato: A2 Chiasso -> …" only says that the
 * office released it, and the panels expect the road first. Applied to the
 * public feed and not to the parser: the stored state compares the titles of
 * two pulls, and a rewritten one would look like a conflicting revision.
 * A clipped title also loses its last word, which could be half a number.
 */
function publicTitle(title) {
  const released = title.replace(releasePrefix, '');
  return released !== title && title.length >= TITLE_LIMIT ? released.replace(/\s+\S*$/u, '') : released;
}

const announcedStartPattern = /\b(?:Dauer|Durée|Durata):(?:(?!\b(?:bis|fino|jusqu))\D)*(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}:\d{2}))?/u;
const swissClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Zurich', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/**
 * Works are announced weeks ahead with a validity that already runs: only the
 * text says when they begin ("Durata: probabile 19.01.2027 09:00 fino …"), in
 * Swiss time. True when any language says they have not begun; a text without
 * a readable start stays in the feed.
 */
function announcedForLater(titles, now) {
  const part = Object.fromEntries(swissClock.formatToParts(now).map(({ type, value: text }) => [type, text]));
  const clock = `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
  return titles.some((title) => {
    const [, day, month, year, time = '00:00'] = announcedStartPattern.exec(title) ?? [];
    return year !== undefined && `${year}-${month}-${day} ${time}` > clock;
  });
}

function value(parent, name) {
  return content(child(parent, name));
}

function xsiType(node) {
  const key = Object.keys(node.attrs).find((name) => name.endsWith(':type')
    && node.namespaces[name.slice(0, -5)] === XSI);
  const type = node.attrs[key];
  if (!type) return null;
  const parts = type.split(':');
  return parts.length === 1 || node.namespaces[parts[0]] === DATEX ? parts.at(-1) : null;
}

function timestamp(raw) {
  if (!raw || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u.test(raw)) {
    throw new Error('Invalid DATEX II timestamp');
  }
  const time = Date.parse(raw);
  if (!Number.isFinite(time)) throw new Error('Invalid DATEX II timestamp');
  return time;
}

function version(node) {
  const raw = node.attrs.version;
  if (!/^\d+$/u.test(raw ?? '') || !Number.isSafeInteger(Number(raw))) {
    throw new Error('Invalid DATEX II version');
  }
  return Number(raw);
}

function parseLocation(record) {
  const group = child(record, 'groupOfLocations');
  const alert = child(group, 'alertCLinear') ?? child(group, 'alertCPoint');
  if (!alert) return null;
  const country = value(alert, 'alertCLocationCountryCode');
  const table = value(alert, 'alertCLocationTableNumber');
  const tableVersion = value(alert, 'alertCLocationTableVersion');
  const direction = value(child(alert, 'alertCDirection'), 'alertCDirectionCoded');
  const endpoint = (end) => {
    const point = child(alert, 'alertCMethod4' + end + 'PointLocation')
      ?? child(alert, 'alertCMethod2' + end + 'PointLocation');
    return point ? {
      code: value(child(point, 'alertCLocation'), 'specificLocation'),
      offset: value(child(point, 'offsetDistance'), 'offsetDistance') ?? value(point, 'offsetDistance'),
    } : null;
  };
  const primary = endpoint('Primary') ?? endpoint('');
  const secondary = endpoint('Secondary');
  if (!country || !table || !tableVersion || !primary?.code || (secondary && !secondary.code)
    || !['positive', 'negative', 'both'].includes(direction)) return null;
  return { country, table, tableVersion, direction, primary, secondary };
}

function parseRecord(record) {
  const id = record.attrs.id?.trim();
  if (!id) throw new Error('Missing DATEX II record id');
  const kind = xsiType(record);
  if (!kind) throw new Error('Missing DATEX II record type');
  const validity = child(record, 'validity');
  const dates = child(validity, 'validityTimeSpecification');
  const from = value(dates, 'overallStartTime');
  const to = value(dates, 'overallEndTime');
  const lifeCycle = child(child(record, 'management'), 'lifeCycleManagement');
  const titleByLocale = {};
  for (const item of children(record, 'generalPublicComment').flatMap((entry) => {
    const values = child(child(entry, 'comment'), 'values');
    if (!values) return [];
    return children(values, 'value');
  })) {
    const locale = String(item.attrs.lang ?? '').toLowerCase().split('-')[0];
    if (['de', 'en', 'fr', 'it'].includes(locale) && !titleByLocale[locale]) {
      const title = compactTitle(content(item));
      if (title) titleByLocale[locale] = title;
    }
  }
  const laneManagement = value(record, 'roadOrCarriagewayOrLaneManagementType');
  const type = kind === 'MaintenanceWorks' || kind === 'ConstructionWorks' ? 'works'
    : kind === 'RoadOrCarriagewayOrLaneManagement' && /^roadClosed$/iu.test(laneManagement ?? '') ? 'closure'
      : 'traffic';
  return {
    id, version: version(record), versionAt: timestamp(value(record, 'situationRecordVersionTime')),
    cancel: /^(?:true|1)$/u.test(value(lifeCycle, 'cancel') ?? ''),
    revokedComment: Object.values(titleByLocale).some((title) => revocationPrefix.test(title)),
    suspended: value(validity, 'validityStatus') === 'suspended',
    validFrom: from ? timestamp(from) : null,
    validTo: to ? timestamp(to) : null,
    title: titleByLocale.it ?? titleByLocale.de ?? titleByLocale.fr ?? titleByLocale.en ?? null,
    titleByLocale,
    type,
    location: parseLocation(record),
  };
}

export function parseAstraSituations(xml) {
  if (typeof xml !== 'string' || /<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(xml) || XMLValidator.validate(xml) !== true) {
    throw new Error('Invalid or unsupported ASTRA XML');
  }
  const [envelope, ...rest] = nodes(parser.parse(xml));
  const body = envelope?.name === 'Envelope' && envelope.ns === SOAP && !rest.length
    ? child(envelope, 'Body', SOAP) : undefined;
  const model = child(body, 'd2LogicalModel');
  const publication = child(model, 'payloadPublication');
  if (!model || model.attrs.modelBaseVersion !== '2' || child(body, 'Fault', SOAP)
    || !publication || xsiType(publication) !== 'SituationPublication') {
    throw new Error('Missing ASTRA DATEX II SituationPublication');
  }

  const situations = children(publication, 'situation').map((situation) => {
    const id = situation.attrs.id?.trim();
    const records = children(situation, 'situationRecord').map(parseRecord).sort((a, b) => a.id.localeCompare(b.id));
    if (!id || !records.length || new Set(records.map((record) => record.id)).size !== records.length) {
      throw new Error('Invalid ASTRA situation identity');
    }
    return {
      id, version: version(situation), versionAt: Math.max(...records.map((record) => record.versionAt)),
      revoked: records.every((record) => record.cancel || record.revokedComment),
      records,
    };
  });
  return { publicationTime: timestamp(value(publication, 'publicationTime')), situations };
}

/**
 * mode "full" replaces the snapshot. An incremental is admissible only if
 * since is exactly the committed request watermark and inside ASTRA's window.
 * The caller keeps the returned state unchanged on every non-applied status.
 */
export function applyAstraPublication(previous, publication, { mode, requestedAt, since } = {}) {
  if (!Number.isFinite(requestedAt) || !['full', 'delta'].includes(mode)) throw new Error('Invalid ASTRA poll');
  if (previous && requestedAt <= previous.watermark) return { status: 'stale', state: previous };
  if (mode === 'delta' && (!previous || since !== previous.watermark || requestedAt - since > MAX_DELTA_AGE_MS)) {
    return { status: 'needs-full', state: previous };
  }
  if (previous && (publication.publicationTime < previous.publicationTime
    || (mode === 'full' && publication.publicationTime === previous.publicationTime))) {
    return { status: 'stale', state: previous };
  }

  const compare = (a, b) => a.versionAt - b.versionAt || a.version - b.version;
  const conflicts = (a, b) => compare(a, b) === 0 && JSON.stringify(a) !== JSON.stringify(b);
  const newest = new Map();
  for (const incoming of publication.situations) {
    const known = newest.get(incoming.id);
    if (known && conflicts(incoming, known)) return { status: 'conflicting-revision', state: previous };
    if (!known || compare(incoming, known) > 0) newest.set(incoming.id, incoming);
  }
  const prior = new Map(previous?.situations.map((entry) => [entry.situation.id, entry]));
  const next = mode === 'delta' ? new Map(prior) : new Map();
  for (const [id, incoming] of newest) {
    const known = prior.get(id);
    const order = known ? compare(incoming, known.situation) : 1;
    if (known && conflicts(incoming, known.situation)) return { status: 'conflicting-revision', state: previous };
    if (mode === 'full' && order < 0) return { status: 'stale', state: previous };
    next.set(id, order > 0 ? { situation: incoming, observedAt: requestedAt } : known);
  }

  // Full snapshots discard absent active events. Keep earlier revocation
  // evidence for the 60-minute provider window to reject delayed revisions.
  for (const [id, known] of prior) {
    if (known.situation.revoked && !next.has(id) && requestedAt - known.observedAt < 60 * 60_000) {
      next.set(id, known);
    }
  }
  return {
    status: 'applied',
    state: { watermark: requestedAt, publicationTime: publication.publicationTime, situations: [...next.values()] },
  };
}

/** A resolver must attest one versioned AlertC location and its direction. */
export function projectAstraCrossingNotices(state, { now, resolveLocation }) {
  return state.situations.flatMap(({ situation, observedAt }) => situation.revoked ? [] : situation.records.flatMap((record) => {
    if (record.cancel || record.revokedComment || record.suspended || !record.location
      || (record.validFrom !== null && now < record.validFrom)
      || (record.validTo !== null && now >= record.validTo)) return [];
    const match = resolveLocation(record.location);
    if (!match?.crossing || !match.direction) return [];
    return [{
      crossing: match.crossing, direction: match.direction, type: record.type, title: record.title,
      source: 'astra-datex2', observedAt, validTo: record.validTo,
      situationId: situation.id, recordId: record.id,
    }];
  }));
}

const ROAD_PLACE_ALIASES = Object.freeze({
  LU: ['Dagmersellen', 'Emmen', 'Kriens', 'Lucerne', 'Luzern', 'Sempach', 'Sursee'],
  NW: ['Beckenried', 'Buochs', 'Hergiswil', 'Stans'],
  UR: ['Altdorf', 'Göschenen', 'Gotthard', 'Gotthardpass', 'Gottardo', 'Wassen'],
  TI: ['Airolo', 'Bellinzona', 'Biasca', 'Brogeda', 'Chiasso', 'Ceneri', 'Lugano', 'Mendrisio', 'Quinto', 'Rivera'],
  GR: ['Chur', 'Grono', 'Lostallo', 'Mesocco', 'Roveredo', 'San Bernardino', 'Soazza', 'Splügen', 'Thusis'],
});

const ASTRA_ROADS = Object.freeze([
  Object.freeze({
    road: 'A2',
    includedPlaces: ['Airolo', 'Altdorf', 'Beckenried', 'Bellinzona', 'Biasca', 'Brogeda', 'Buochs', 'Ceneri', 'Chiasso', 'Emmen', 'Gotthard', 'Gotthardpass', 'Göschenen', 'Hergiswil', 'Kriens', 'Lugano', 'Lucerne', 'Luzern', 'Mendrisio', 'Quinto', 'Rivera', 'Stans', 'Wassen'],
    excludedPlaces: ['Ascona', 'Augst', 'Basel', 'Egerkingen', 'Hagnau', 'Liestal', 'Locarno', 'Pratteln'],
  }),
  Object.freeze({
    road: 'A13',
    includedPlaces: ['Chur', 'Grono', 'Lostallo', 'Mesocco', 'Roveredo', 'San Bernardino', 'Soazza', 'Splügen', 'Thusis'],
    excludedPlaces: ['Ascona', 'Locarno'],
  }),
]);

function normalizePlaceText(value) {
  return ` ${String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de').replace(/[^a-z0-9]+/gu, ' ').trim()} `;
}

function containsPlace(text, place) {
  return text.includes(normalizePlaceText(place));
}

function roadMarkerPresent(text, road) {
  const number = road.slice(1);
  return new RegExp(`(?:^|[^a-z0-9])a\\s*${number}(?:$|[^0-9])`, 'iu').test(text);
}

function verifiedCantons(titles) {
  const normalized = normalizePlaceText(titles.join(' '));
  return Object.entries(ROAD_PLACE_ALIASES)
    .filter(([, places]) => places.some((place) => containsPlace(normalized, place)))
    .map(([canton]) => canton)
    .sort();
}

/** Project only explicitly named notices on the A2 Lucerne–Chiasso corridor
 *  or the San Bernardino stretch of the A13. Roads are selected from the
 *  source text; cantons are returned only when an exact, known place appears.
 */
export function projectAstraRoadNotices(state, { now } = {}) {
  if (!Number.isFinite(now)) throw new Error('Invalid ASTRA projection clock');
  const result = [];
  for (const { situation, observedAt } of state?.situations ?? []) {
    if (situation.revoked) continue;
    for (const record of situation.records) {
      if (record.cancel || record.revokedComment || record.suspended
        || (record.validFrom !== null && now < record.validFrom)
        || (record.validTo !== null && now >= record.validTo)) continue;
      const titleByLocale = record.titleByLocale ?? {};
      const titles = Object.values(titleByLocale).filter((title) => typeof title === 'string' && title.trim());
      if (titles.length === 0 && typeof record.title === 'string' && record.title.trim()) titles.push(record.title);
      if (announcedForLater(titles, now)) continue;
      const normalized = normalizePlaceText(titles.join(' '));
      const cantons = verifiedCantons(titles);
      for (const route of ASTRA_ROADS) {
        if (!roadMarkerPresent(normalized, route.road)
          || !route.includedPlaces.some((place) => containsPlace(normalized, place))
          || route.excludedPlaces.some((place) => containsPlace(normalized, place))) continue;
        result.push({
          id: `${situation.id}:${record.id}:${route.road}`,
          situationId: situation.id,
          recordId: record.id,
          road: route.road,
          cantons,
          type: record.type,
          title: typeof record.title === 'string' ? publicTitle(record.title) : record.title,
          titleByLocale: Object.fromEntries(Object.entries(titleByLocale)
            .map(([locale, title]) => [locale, typeof title === 'string' ? publicTitle(title) : title])),
          validFrom: record.validFrom,
          validTo: record.validTo,
          source: 'Federal Roads Office (FEDRO) Traffic Data Platform (TDP)',
          sourceUrl: 'https://opentransportdata.swiss/en/road-traffic/',
          observedAt: new Date(observedAt).toISOString(),
        });
      }
    }
  }
  return result.sort((a, b) => a.road.localeCompare(b.road) || a.id.localeCompare(b.id));
}

/** Compare one existing full response with the canonically parsed canton events.
 *  Only counts leave this function, and no border projection is performed.
 */
export function summarizeAstraShadow(xml, canonical, requestedAt, now) {
  const publication = parseAstraSituations(xml);
  const { state } = applyAstraPublication(null, publication, { mode: 'full', requestedAt });
  const canonicalById = new Map(canonical.events.map((event) => [event.id, event.type]));
  const types = { works: 0, closure: 0, traffic: 0 };
  const records = { valid: 0, revoked: 0, suspended: 0, expired: 0, future: 0 };
  const canonicalType = { works: 'cantiere', closure: 'chiusura', traffic: 'traffico' };
  let sharedSituations = 0;
  let sharedTypeMatches = 0;
  let revokedSituations = 0;
  for (const { situation } of state.situations) {
    const legacyType = canonicalById.get('astra-datex2:' + situation.id);
    if (legacyType) sharedSituations++;
    if (situation.revoked) revokedSituations++;
    const activeTypes = new Set();
    for (const record of situation.records) {
      if (record.cancel || record.revokedComment) records.revoked++;
      else if (record.suspended) records.suspended++;
      else if (record.validTo !== null && now >= record.validTo) records.expired++;
      else if (record.validFrom !== null && now < record.validFrom) records.future++;
      else {
        records.valid++;
        types[record.type]++;
        activeTypes.add(canonicalType[record.type]);
      }
    }
    if (activeTypes.has(legacyType)) sharedTypeMatches++;
  }
  return {
    source: 'astra-datex2',
    publicationAgeSeconds: Math.floor((requestedAt - publication.publicationTime) / 1000),
    situations: state.situations.length, revokedSituations, records, types,
    canonicalSituations: canonical.stats.situations,
    canonicalUniqueIds: canonicalById.size,
    canonicalLocated: canonical.stats.kept,
    canonicalUnresolved: canonical.stats.unresolved,
    canonicalOutsideWindow: canonical.stats.expired,
    sharedSituations,
    sharedTypeMatches,
  };
}
