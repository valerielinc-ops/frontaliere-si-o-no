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
const MAX_RESPONSE_BYTES = 3_000_000;
const REVOCATION_RETENTION_MS = 60 * 60_000;
const POLL_DEDUPE_INTERVAL_MS = 10 * 60_000;
const MAX_RETAINED_FEED_WINDOWS = Math.ceil(REVOCATION_RETENTION_MS / POLL_DEDUPE_INTERVAL_MS);
const MAX_NORMALIZED_STATE_BYTES_PER_WINDOW = MAX_RESPONSE_BYTES * 3;
const DECODED_PAYLOAD_BUDGET_BYTES = MAX_RESPONSE_BYTES
  + MAX_NORMALIZED_STATE_BYTES_PER_WINDOW * MAX_RETAINED_FEED_WINDOWS;
const DECODED_PAYLOAD_ROUNDING_BYTES = 8_000_000;
// Current normalized state and each retained revocation window can contain
// three times the accepted XML bytes (four locale titles, with the preferred
// title duplicated by the v1 state shape, plus JSON escaping). Six retained
// state windows at 9 MB each, plus the current 3 MB XML, total 57 MB. Round
// that budget up to 64 MB. The serialized Firestore document stays capped at
// 700 kB; maxOutputLength independently bounds gzip expansion.
const MAX_DECODED_PAYLOAD_BYTES = Math.ceil(DECODED_PAYLOAD_BUDGET_BYTES / DECODED_PAYLOAD_ROUNDING_BYTES)
  * DECODED_PAYLOAD_ROUNDING_BYTES;
const SNAPSHOT_PATH = ['meta', ASTRA_ROAD_EVENTS_DOCUMENT_ID];
const SNAPSHOT_DIAGNOSTICS = Object.freeze({
  MISSING: 'missing',
  FORMAT: 'format',
  LIMIT: 'limit',
  STALE: 'stale',
});

class SnapshotDecodeError extends Error {
  constructor(diagnostic) {
    super(diagnostic);
    this.diagnostic = diagnostic;
  }
}

function snapshotDecodeError(diagnostic) {
  return new SnapshotDecodeError(diagnostic);
}

function reportSnapshotDiagnostic(diagnostic) {
  console.warn('ASTRA road events snapshot read diagnostic', { diagnostic });
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function snapshotRef(db) {
  return db.collection(SNAPSHOT_PATH[0]).doc(SNAPSHOT_PATH[1]);
}

async function readResponseTextWithinLimit(response, maxBytes) {
  const reader = response?.body?.getReader?.();
  if (!reader) throw new Error('response-body-unavailable');

  const decoder = new TextDecoder('utf-8');
  let text = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      try { await reader.cancel(); } catch { /* the size limit already decides the outcome */ }
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

function validState(state, publicationTime) {
  return state && Number.isSafeInteger(state.watermark) && state.watermark > 0
    && state.publicationTime === publicationTime && Array.isArray(state.situations)
    && state.situations.every((entry) => entry && Number.isSafeInteger(entry.observedAt)
      && entry.situation && typeof entry.situation.id === 'string'
      && Array.isArray(entry.situation.records));
}

function encodeSnapshot({ xml, xmlHash, state, requestedAt, fetchedAt }) {
  const rawPayload = Buffer.from(JSON.stringify({ schemaVersion: SCHEMA_VERSION, xml, state }), 'utf8');
  if (rawPayload.byteLength > MAX_DECODED_PAYLOAD_BYTES) throw new Error('snapshot-too-large');
  const payloadGzipBase64 = gzipSync(rawPayload, { level: 9 }).toString('base64');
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
  try {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)
      || typeof doc.payloadGzipBase64 !== 'string') {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
    }
    if (doc.payloadGzipBase64.length > MAX_SERIALIZED_DOCUMENT_BYTES) {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.LIMIT);
    }

    let serializedDocument;
    try {
      serializedDocument = JSON.stringify(doc);
    } catch {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
    }
    if (Buffer.byteLength(serializedDocument ?? '', 'utf8') > MAX_SERIALIZED_DOCUMENT_BYTES) {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.LIMIT);
    }

    if (doc.schemaVersion !== SCHEMA_VERSION
      || doc.source !== ASTRA_ROAD_EVENTS_SOURCE
      || !Number.isSafeInteger(doc.requestedAt) || doc.requestedAt <= 0
      || !Number.isSafeInteger(doc.fetchedAt) || doc.fetchedAt <= 0
      || !Number.isSafeInteger(doc.publicationTime) || doc.publicationTime <= 0
      || typeof doc.xmlSha256 !== 'string'
      || typeof doc.payloadSha256 !== 'string'
      || sha256(doc.payloadGzipBase64) !== doc.payloadSha256) {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
    }

    const compressedPayload = Buffer.from(doc.payloadGzipBase64, 'base64');
    if (compressedPayload.toString('base64') !== doc.payloadGzipBase64) {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
    }
    let rawPayload;
    try {
      rawPayload = gunzipSync(compressedPayload, { maxOutputLength: MAX_DECODED_PAYLOAD_BYTES });
    } catch (error) {
      throw snapshotDecodeError(error?.code === 'ERR_BUFFER_TOO_LARGE'
        ? SNAPSHOT_DIAGNOSTICS.LIMIT
        : SNAPSHOT_DIAGNOSTICS.FORMAT);
    }

    let payload;
    try {
      payload = JSON.parse(rawPayload.toString('utf8'));
    } catch {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
    }
    if (payload?.schemaVersion !== SCHEMA_VERSION || typeof payload.xml !== 'string') {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
    }
    if (Buffer.byteLength(payload.xml, 'utf8') > MAX_RESPONSE_BYTES) {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.LIMIT);
    }
    if (sha256(payload.xml) !== doc.xmlSha256) throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);

    let publication;
    try {
      publication = parseAstraSituations(payload.xml);
    } catch {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
    }
    const state = payload.state;
    if (publication.publicationTime !== doc.publicationTime
      || !validState(state, doc.publicationTime)
      || state.watermark !== doc.requestedAt) {
      throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
    }
    return { ...doc, xml: payload.xml, state };
  } catch (error) {
    if (error instanceof SnapshotDecodeError) throw error;
    throw snapshotDecodeError(SNAPSHOT_DIAGNOSTICS.FORMAT);
  }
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
  const overResponseLimit = Buffer.byteLength(xml, 'utf8') > MAX_RESPONSE_BYTES;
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
      if (overResponseLimit) return { status: 'input-too-large' };
      state = refreshObservationTimes(previous.state, requestedAt);
    } else {
      const applied = applyAstraPublication(previous?.state ?? null, publication, {
        mode: 'full',
        requestedAt,
      });
      if (applied.status !== 'applied') return { status: applied.status };
      if (overResponseLimit) return { status: 'input-too-large' };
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
  if (!current.exists) {
    reportSnapshotDiagnostic(SNAPSHOT_DIAGNOSTICS.MISSING);
    return { status: 'missing', snapshot: null };
  }
  let snapshot;
  try {
    snapshot = decodeSnapshot(current.data());
  } catch (error) {
    reportSnapshotDiagnostic(error instanceof SnapshotDecodeError ? error.diagnostic : SNAPSHOT_DIAGNOSTICS.FORMAT);
    return { status: 'invalid', snapshot: null };
  }
  const ageMs = now - snapshot.fetchedAt;
  if (ageMs < 0) {
    reportSnapshotDiagnostic(SNAPSHOT_DIAGNOSTICS.FORMAT);
    return { status: 'invalid', snapshot: null };
  }
  if (maxAgeMs !== null && ageMs > maxAgeMs) {
    reportSnapshotDiagnostic(SNAPSHOT_DIAGNOSTICS.STALE);
    return { status: 'stale', snapshot: { ...snapshot, ageMs } };
  }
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
    xml = await readResponseTextWithinLimit(response, MAX_RESPONSE_BYTES);
    if (xml === null) return { status: 'invalid-full-snapshot', reason: 'response-too-large' };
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
