import { gzipSync } from 'node:zlib';
import { applyAstraPublication, parseAstraSituations } from '../../functions/src/astraDatex.js';
import { storeAstraFullSnapshot } from '../../functions/src/astraRoadEvents.js';

const XML_BANDS_MB = [3, 4, 6, 8, 12, 16, 24];
const DOCUMENT_BANDS_KB = [350, 700, 1000];

function sizeBand(bytes, limits, unitBytes, unit) {
  const limit = limits.find((candidate) => bytes <= candidate * unitBytes);
  return limit ? `up to ${limit} ${unit}` : `over ${limits.at(-1)} ${unit}`;
}

/**
 * Size bands of a publication that the private snapshot refuses: the XML, and
 * the compressed document it would need. Public logs get a band, never the
 * payload, an identifier or an exact size.
 */
export function describeSnapshotCapacity(xml, { requestedAt }) {
  const { state } = applyAstraPublication(null, parseAstraSituations(xml), { mode: 'full', requestedAt });
  const document = gzipSync(JSON.stringify({ schemaVersion: 1, xml, state }), { level: 9 }).toString('base64');
  return {
    xml: sizeBand(Buffer.byteLength(xml, 'utf8'), XML_BANDS_MB, 1_000_000, 'MB'),
    document: sizeBand(document.length, DOCUMENT_BANDS_KB, 1_000, 'kB'),
  };
}

export async function collectLegacyAstraPublication({
  db,
  getDb,
  xml,
  requestedAt,
  fetchedAt,
  storeSnapshot = storeAstraFullSnapshot,
  parsePublication = parseAstraSituations,
}) {
  let seedStatus = 'unavailable';
  let capacity = null;
  try {
    const snapshotDb = typeof getDb === 'function' ? await getDb() : db;
    const stored = await storeSnapshot(snapshotDb, xml, { requestedAt, fetchedAt });
    if (['stored', 'refreshed'].includes(stored?.status)) {
      seedStatus = 'stored';
    } else if (stored?.status === 'input-too-large') {
      seedStatus = 'limit';
      capacity = describeSnapshotCapacity(xml, { requestedAt });
    } else {
      throw new Error(`snapshot ${stored?.status ?? 'unknown'}`);
    }
  } catch (error) {
    if (/^snapshot (?:stale|conflicting|invalid)/u.test(error?.message ?? '')) throw error;
  }

  return { publication: parsePublication(xml), seedStatus, capacity };
}
