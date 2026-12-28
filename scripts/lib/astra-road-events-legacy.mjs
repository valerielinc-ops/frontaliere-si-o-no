import { parseAstraSituations } from '../../functions/src/astraDatex.js';
import { storeAstraFullSnapshot } from '../../functions/src/astraRoadEvents.js';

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
  try {
    const snapshotDb = typeof getDb === 'function' ? await getDb() : db;
    const stored = await storeSnapshot(snapshotDb, xml, { requestedAt, fetchedAt });
    if (['stored', 'refreshed'].includes(stored?.status)) {
      seedStatus = 'stored';
    } else if (stored?.status === 'input-too-large') {
      seedStatus = 'limit';
    } else {
      throw new Error(`snapshot ${stored?.status ?? 'unknown'}`);
    }
  } catch (error) {
    if (/^snapshot (?:stale|conflicting|invalid)/u.test(error?.message ?? '')) throw error;
  }

  return { publication: parsePublication(xml), seedStatus };
}
