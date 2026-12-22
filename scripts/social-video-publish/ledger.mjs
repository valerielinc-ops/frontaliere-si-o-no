import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';

const COLLECTION = 'social_video_publish_progress';
const SHA = /^[a-f0-9]{64}$/u;
const DRY_FIELDS = new Set(['mode', 'sha256', 'day', 'kind', 'startedAt', 'mediaId']);

export function dryFingerprint(state) {
  return createHash('sha256').update(JSON.stringify(Object.entries(state).sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
}

export function dryCanArchive(state, sha256) {
  return state?.mode === 'dry' && state.sha256 === sha256
    && Object.entries(state).every(([key, value]) => DRY_FIELDS.has(key) && typeof value === 'string');
}

function progressRef(db, platform, accountId, mode) {
  const scope = createHash('sha256').update(`${platform}\0${accountId}\0${mode}`).digest('hex');
  return db.collection(COLLECTION).doc(scope);
}

export function videoProgress(db, platform, accountId, mode) {
  const ref = progressRef(db, platform, accountId, mode);
  const supportsRecovery = ['facebook', 'linkedinMember'].includes(platform);
  const dry = mode === 'dry' ? ref : progressRef(db, platform, accountId, 'dry');
  const exclusions = dry.collection('excluded_sha');
  const archives = dry.collection('dry_archive');

  return {
    async read() {
      const snapshot = await ref.get();
      return snapshot.exists ? snapshot.data() : null;
    },
    async begin(value) {
      if (!supportsRecovery) return ref.create(value);
      if (!SHA.test(value.sha256 ?? '')) throw new Error('SHA video non valido');
      await db.runTransaction(async (transaction) => {
        const marker = await transaction.get(exclusions.doc(value.sha256));
        if (marker.exists) throw new Error('Video escluso dal recupero dry');
        transaction.create(ref, value);
      });
    },
    async excluded() {
      if (!supportsRecovery) return [];
      const snapshot = await exclusions.get();
      return snapshot.docs.map((document) => document.id);
    },
    /** Rifiuto certo del contenuto: lo SHA entra fra gli esclusi e il checkpoint si chiude. */
    async reject(sha256) {
      if (!supportsRecovery) return ref.delete();
      if (!SHA.test(sha256 ?? '')) throw new Error('SHA video non valido');
      await db.runTransaction(async (transaction) => {
        const marker = exclusions.doc(sha256);
        const [current, prior] = await Promise.all([transaction.get(ref), transaction.get(marker)]);
        if (current.data()?.sha256 !== sha256) throw new Error('Il checkpoint di pubblicazione video è già cambiato');
        if (!prior.exists) transaction.create(marker, { rejected: mode });
        transaction.delete(ref);
      });
    },
    async archived({ sha256, fingerprint }) {
      if (!supportsRecovery || mode !== 'dry' || !SHA.test(sha256 ?? '') || !SHA.test(fingerprint ?? '')) {
        throw new Error('Richiesta di recupero dry non valida');
      }
      return db.runTransaction(async (transaction) => {
        const marker = await transaction.get(exclusions.doc(sha256));
        if (!marker.exists) return false;
        const [archive, current] = await Promise.all([
          transaction.get(archives.doc(fingerprint)), transaction.get(ref),
        ]);
        const state = archive.data();
        if (marker.data()?.fingerprint !== fingerprint || !dryCanArchive(state, sha256)
            || dryFingerprint(state) !== fingerprint || current.data()?.sha256 === sha256) {
          throw new Error('Archivio dry in conflitto');
        }
        return true;
      });
    },
    async archive({ sha256, fingerprint }) {
      if (!supportsRecovery || mode !== 'dry' || !SHA.test(sha256 ?? '') || !SHA.test(fingerprint ?? '')) {
        throw new Error('Richiesta di recupero dry non valida');
      }
      const marker = exclusions.doc(sha256);
      const archive = archives.doc(fingerprint);
      const live = progressRef(db, platform, accountId, 'live');
      await db.runTransaction(async (transaction) => {
        const [current, priorMarker, priorArchive, liveState] = await Promise.all([
          transaction.get(ref), transaction.get(marker), transaction.get(archive), transaction.get(live),
        ]);
        const stored = priorArchive.data();
        if (priorMarker.exists || priorArchive.exists) {
          if (priorMarker.data()?.fingerprint === fingerprint && dryCanArchive(stored, sha256)
              && dryFingerprint(stored) === fingerprint && current.data()?.sha256 !== sha256) return;
          throw new Error('Archivio dry in conflitto');
        }
        const state = current.data();
        if (!dryCanArchive(state, sha256) || dryFingerprint(state) !== fingerprint
            || liveState.data()?.sha256 === sha256) throw new Error('Checkpoint dry cambiato o non archiviabile');
        transaction.create(archive, state);
        transaction.create(marker, { fingerprint });
        transaction.delete(ref);
      });
    },
    async update(fields, expected) {
      if (!expected) return ref.update(fields);
      return db.runTransaction(async (transaction) => {
        const current = (await transaction.get(ref)).data();
        if (!current || Object.entries(expected).some(([key, value]) => current[key] !== value)) {
          throw new Error('Il checkpoint di pubblicazione video è già cambiato');
        }
        transaction.update(ref, fields);
      });
    },
    async remove() {
      await ref.delete();
    },
  };
}

export async function readVideoLedger(path) {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    const rows = data?.posted;
    if (data?.schemaVersion !== 1 || !Array.isArray(rows) || rows.some((row) => !/^[a-f0-9]{64}$/u.test(row?.sha256 ?? '')
        || !row.nativePostId || !Number.isFinite(Date.parse(row.publishedAt)))) {
      throw new Error('Registro video non valido');
    }
    return rows;
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

export async function appendVideoLedger(path, rows, row) {
  const existing = rows.find((item) => item.sha256 === row.sha256);
  if (existing) {
    if (existing.nativePostId !== row.nativePostId) throw new Error('ID nativi in conflitto per lo stesso video');
    return false;
  }
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, posted: [...rows, row] }, null, 2)}\n`);
  await rename(temporary, path);
  return true;
}
