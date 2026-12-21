import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';

const COLLECTION = 'social_video_publish_progress';

export function videoProgress(db, platform, accountId, mode) {
  const scope = createHash('sha256').update(`${platform}\0${accountId}\0${mode}`).digest('hex');
  const ref = db.collection(COLLECTION).doc(scope);
  return {
    async read() {
      const snapshot = await ref.get();
      return snapshot.exists ? snapshot.data() : null;
    },
    async begin(value) {
      await ref.create(value);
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
