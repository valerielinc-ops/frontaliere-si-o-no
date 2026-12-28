import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  applyAstraPublication,
  DATEX_SITUATIONS_URL,
  DATEX_SOAP_ACTION,
  datexPullRequestBody,
  parseAstraSituations,
  projectAstraRoadNotices,
} from './astraDatex.js';

export const ASTRA_ROAD_EVENTS_FLAG = 'ASTRA_ROAD_EVENTS_FUNCTION_ENABLED';
export const ASTRA_ROAD_EVENTS_SOURCE = 'Federal Roads Office (FEDRO) Traffic Data Platform (TDP)';
export const ASTRA_ROAD_EVENTS_SOURCE_URL = 'https://opentransportdata.swiss/en/road-traffic/';
export const ASTRA_ROAD_EVENTS_DOCUMENT_ID = 'astraRoadEventsCurrent';
export const ASTRA_ROAD_EVENTS_MAX_AGE_MS = 30 * 60_000;
export const ASTRA_ROAD_EVENTS_CACHE_SECONDS = 300;

const SCHEMA_VERSION = 1;
const MAX_SERIALIZED_DOCUMENT_BYTES = 700_000;
const MAX_DECODED_PAYLOAD_BYTES = 3_000_000;
const MAX_RESPONSE_BYTES = 3_000_000;
const SNAPSHOT_PATH = ['meta', ASTRA_ROAD_EVENTS_DOCUMENT_ID];

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function snapshotRef(db) {
  return db.collection(SNAPSHOT_PATH[0]).doc(SNAPSHOT_PATH[1]);
}

function validState(state, publicationTime) {
  return state && Number.isSafeInteger(state.watermark) && state.watermark > 0
    && state.publicationTime === publicationTime && Array.isArray(state.situations)
    && state.situations.every((entry) => entry && Number.isSafeInteger(entry.observedAt)
      && entry.situation && typeof entry.situation.id === 'string'
      && Array.isArray(entry.situation.records));
}

function encodeSnapshot({ xml, xmlHash, state, requestedAt, fetchedAt }) {
  const payloadGzipBase64 = gzipSync(Buffer.from(JSON.stringify({ schemaVersion: SCHEMA_VERSION, xml, state })), {
    level: 9,
  }).toString('base64');
  const doc = {
    schemaVersion: SCHEMA_VERSION,
    source: ASTRA_ROAD_EVENTS_SOURCE,
    publicationTime: state.publicationTime,
    requestedAt,
    fetchedAt,
    xmlSha256: xmlHash,
    payloadSha256: sha256(payloadGzipBase64),
    payloadGzipBase64,
  };
  if (Buffer.byteLength(JSON.stringify(doc), 'utf8') > MAX_SERIALIZED_DOCUMENT_BYTES) {
    throw new Error('snapshot-too-large');
  }
  return doc;
}

function decodeSnapshot(doc) {
  if (!doc || doc.schemaVersion !== SCHEMA_VERSION
    || doc.source !== ASTRA_ROAD_EVENTS_SOURCE
    || !Number.isSafeInteger(doc.requestedAt) || doc.requestedAt <= 0
    || !Number.isSafeInteger(doc.fetchedAt) || doc.fetchedAt <= 0
    || !Number.isSafeInteger(doc.publicationTime) || doc.publicationTime <= 0
    || typeof doc.xmlSha256 !== 'string'
    || typeof doc.payloadSha256 !== 'string'
    || typeof doc.payloadGzipBase64 !== 'string'
    || Buffer.byteLength(JSON.stringify(doc), 'utf8') > MAX_SERIALIZED_DOCUMENT_BYTES
    || sha256(doc.payloadGzipBase64) !== doc.payloadSha256) {
    throw new Error('invalid-snapshot-document');
  }
  const rawPayload = gunzipSync(Buffer.from(doc.payloadGzipBase64, 'base64'), {
    maxOutputLength: MAX_DECODED_PAYLOAD_BYTES,
  });
  const payload = JSON.parse(rawPayload.toString('utf8'));
  if (payload?.schemaVersion !== SCHEMA_VERSION || typeof payload.xml !== 'string'
    || sha256(payload.xml) !== doc.xmlSha256) {
    throw new Error('invalid-snapshot-payload');
  }
  const publication = parseAstraSituations(payload.xml);
  const state = payload.state;
  if (publication.publicationTime !== doc.publicationTime
    || !validState(state, doc.publicationTime)
    || state.watermark !== doc.requestedAt) {
    throw new Error('invalid-snapshot-watermark');
  }
  return { ...doc, xml: payload.xml, state };
}

function refreshObservationTimes(state, requestedAt) {
  return {
    ...state,
    watermark: requestedAt,
    situations: state.situations.map((entry) => entry.situation.revoked
      ? entry
      : { ...entry, observedAt: requestedAt }),
  };
}

/**
 * Persist one complete SOAP full snapshot in a single private Firestore doc.
 * Parsing precedes the transaction; malformed, stale, conflicting, or oversized
 * payloads never replace the last good snapshot.
 */
export async function storeAstraFullSnapshot(db, xml, {
  requestedAt = Date.now(),
  fetchedAt = Date.now(),
} = {}) {
  if (typeof xml !== 'string' || !Number.isSafeInteger(requestedAt) || requestedAt <= 0
    || !Number.isSafeInteger(fetchedAt) || fetchedAt <= 0 || fetchedAt < requestedAt) {
    return { status: 'invalid-input' };
  }
  const publication = parseAstraSituations(xml);
  const xmlHash = sha256(xml);
  const ref = snapshotRef(db);
  return db.runTransaction(async (transaction) => {
    const current = await transaction.get(ref);
    let previous = null;
    if (current.exists) {
      try {
        previous = decodeSnapshot(current.data());
      } catch {
        // A valid, complete full pull can repair a corrupt private snapshot.
        previous = null;
      }
    }
    if (previous && requestedAt <= previous.requestedAt) return { status: 'stale-request' };

    let state;
    if (previous && publication.publicationTime === previous.publicationTime) {
      if (xmlHash !== previous.xmlSha256) return { status: 'conflicting-publication' };
      state = refreshObservationTimes(previous.state, requestedAt);
    } else {
      const applied = applyAstraPublication(previous?.state ?? null, publication, {
        mode: 'full',
        requestedAt,
      });
      if (applied.status !== 'applied') return { status: applied.status };
      state = applied.state;
    }

    const next = encodeSnapshot({ xml, xmlHash, state, requestedAt, fetchedAt });
    transaction.set(ref, next);
    return {
      status: previous && previous.xmlSha256 === xmlHash ? 'refreshed' : 'stored',
      situations: state.situations.length,
      publicationTime: state.publicationTime,
    };
  });
}

export async function readAstraFullSnapshot(db, { now = Date.now(), maxAgeMs = null } = {}) {
  const current = await snapshotRef(db).get();
  if (!current.exists) return { status: 'missing', snapshot: null };
  let snapshot;
  try {
    snapshot = decodeSnapshot(current.data());
  } catch {
    return { status: 'invalid', snapshot: null };
  }
  const ageMs = now - snapshot.fetchedAt;
  if (ageMs < 0) return { status: 'invalid', snapshot: null };
  if (maxAgeMs !== null && ageMs > maxAgeMs) return { status: 'stale', snapshot: { ...snapshot, ageMs } };
  return { status: 'ok', snapshot: { ...snapshot, ageMs } };
}

/** One quota-guarded unconditional full pull. Dependencies are injectable so
 *  tests use synthetic SOAP and a fake reservation without any provider call.
 */
export async function runAstraRoadEventsPoll({
  enabled,
  token,
  db,
  reserve,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  if (enabled !== true) return { status: 'disabled' };
  if (typeof token !== 'string' || token.trim() === '') return { status: 'missing-token' };
  if (typeof reserve !== 'function' || typeof fetchImpl !== 'function' || !db) {
    return { status: 'invalid-dependencies' };
  }
  let reservation;
  try {
    reservation = await reserve('opentransportdata', 'traffic-situations');
  } catch {
    return { status: 'reservation-failed' };
  }
  if (!reservation?.allowed) return { status: 'quota-denied', reason: reservation?.reason ?? 'blocked' };

  const requestedAt = now();
  let xml;
  try {
    const response = await fetchImpl(DATEX_SITUATIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: DATEX_SOAP_ACTION,
        'User-Agent': 'data-check/1.0',
      },
      body: datexPullRequestBody(),
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) return { status: 'upstream-failed', reason: `http-${response.status}` };
    xml = await response.text();
    if (Buffer.byteLength(xml, 'utf8') > MAX_RESPONSE_BYTES) return { status: 'invalid-full-snapshot', reason: 'response-too-large' };
    parseAstraSituations(xml);
  } catch {
    return { status: 'invalid-full-snapshot', reason: 'fetch-or-parse-failed' };
  }

  try {
    const stored = await storeAstraFullSnapshot(db, xml, { requestedAt, fetchedAt: now() });
    if (!['stored', 'refreshed'].includes(stored.status)) {
      return { status: 'snapshot-not-advanced', reason: stored.status };
    }
    return { status: stored.status, situations: stored.situations, publicationTime: stored.publicationTime };
  } catch {
    return { status: 'snapshot-write-failed' };
  }
}

export async function buildAstraRoadEventsResponse(db, { now = Date.now() } = {}) {
  const result = await readAstraFullSnapshot(db, { now, maxAgeMs: ASTRA_ROAD_EVENTS_MAX_AGE_MS });
  const snapshot = result.snapshot;
  if (result.status !== 'ok' || !snapshot) {
    return {
      schemaVersion: SCHEMA_VERSION,
      status: 'unknown',
      source: ASTRA_ROAD_EVENTS_SOURCE,
      sourceUrl: ASTRA_ROAD_EVENTS_SOURCE_URL,
      fetchedAt: snapshot ? new Date(snapshot.fetchedAt).toISOString() : null,
      events: null,
    };
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    status: 'fresh',
    source: ASTRA_ROAD_EVENTS_SOURCE,
    sourceUrl: ASTRA_ROAD_EVENTS_SOURCE_URL,
    fetchedAt: new Date(snapshot.fetchedAt).toISOString(),
    publicationTime: new Date(snapshot.publicationTime).toISOString(),
    events: projectAstraRoadNotices(snapshot.state, { now }),
  };
}

export async function serveAstraRoadEvents(req, res, { db, now = Date.now() } = {}) {
  if (req.method !== 'GET') {
    res.set('Cache-Control', 'no-store');
    res.set('Allow', 'GET');
    res.status(405).json({ schemaVersion: SCHEMA_VERSION, status: 'unknown', events: null });
    return;
  }
  try {
    const response = await buildAstraRoadEventsResponse(db, { now });
    const cacheControl = ['fresh', 'unknown'].includes(response.status)
      ? `public, max-age=0, s-maxage=${ASTRA_ROAD_EVENTS_CACHE_SECONDS}, must-revalidate`
      : 'no-store';
    res.set('Cache-Control', cacheControl);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.status(200).json(response);
  } catch {
    res.set('Cache-Control', 'no-store');
    res.status(503).json({ schemaVersion: SCHEMA_VERSION, status: 'unknown', events: null });
  }
}
