import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { digest, PREFIX } from '../scripts/lib/prospector/sources/overture.mjs';
import { openOvertureIndex, prepareOvertureIndex } from '../scripts/lib/prospector/sources/overture-index.mjs';

const entry = {
  id: 'synthetic-place-one',
  name: 'Impianti Esempio SA',
  category: 'manufacturer',
  websites: ['https://impianti-esempio.invalid'],
  latitude: 46.1,
  longitude: 8.9,
  addresses: [{ country: 'CH', region: 'CH-TI', locality: 'Lugano', postcode: '6900' }],
};
const json = (object: object) => Buffer.from(JSON.stringify(object));
const payload = gzipSync(JSON.stringify(entry) + '\n');

function generation(release: string, id: string, body = payload) {
  const sha256 = digest(body);
  const payloadKey = PREFIX + release + '/places-' + sha256 + '.jsonl.gz';
  const manifest = json({
    version: 1, release, schema: '2.1.0', sha256, payload: payloadKey, payloadGeneration: id,
    bytes: body.length, rows: 1, counts: { CH: 1, IT: 0 },
  });
  return { manifest, payloadKey, id, body, key: PREFIX + release + '/manifest-' + digest(manifest) + '.json' };
}

const current = generation('2026-12-16.0', '101');
const previous = generation('2026-11-19.0', '77');

function fakeStore({
  entries = [current, previous], invalidCurrent = false, beforeChecksum, unavailable = false,
}: {
  entries?: (typeof current)[]; invalidCurrent?: boolean; beforeChecksum?: () => Promise<void>; unavailable?: boolean;
} = {}) {
  const reads: string[] = [];
  const streams: string[] = [];
  const store = {
    async read(key: string, _limit: number) {
      reads.push(key);
      if (unavailable) throw new Error('simulated 403');
      if (key === PREFIX + 'latest.json') {
        return json({ version: 1, current: entries[0].key, previous: entries[1]?.key ?? null });
      }
      return entries.find(item => item.key === key)?.manifest ?? null;
    },
    async stream(key: string, id: string, _size: number) {
      streams.push(id);
      const item = entries.find(candidate => key === candidate.payloadKey && candidate.id === id);
      if (!item) return null;
      const body = invalidCurrent && id === current.id ? item.body.subarray(0, -3) : item.body;
      return (async function* () {
        yield body.subarray(0, -8);
        if (beforeChecksum) await beforeChecksum();
        yield body.subarray(-8);
      })();
    },
  };
  return { store, reads, streams };
}

async function withOutput(run: (output: string, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'p10-index-test-'));
  try {
    await run(join(dir, 'ready.sqlite'), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('indice Overture fissato a una generazione', () => {
  it('verifica l’intero stream prima di aprire l’indice readonly e scarica una sola volta', async () => {
    await withOutput(async (output, dir) => {
      const { store, reads, streams } = fakeStore({
        beforeChecksum: async () => {
          await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
          expect(() => openOvertureIndex(output)).toThrow();
        },
      });
      const result = await prepareOvertureIndex(store, output);
      expect(result).toMatchObject({
        outcome: 'ready', generation: '101', slot: 'current', rows: 1, indexed: 1,
        transferred: payload.length, sha256: digest(payload),
      });
      expect(reads).toEqual([PREFIX + 'latest.json', current.key]);
      expect(streams).toEqual(['101']);
      const index = openOvertureIndex(output);
      try {
        expect(index.source.generation).toBe('101');
        expect(index.findByIdentity({ name: 'IMPIANTI ESEMPIO', postcode: '6900', locality: 'Lugano', category: 'manufacturer' }))
          .toMatchObject([{ domain: 'impianti-esempio.invalid', id: entry.id }]);
        expect(index.findByIdentity({ name: entry.name, postcode: '6900', locality: 'Lugano', category: 'hospital' })).toEqual([]);
      } finally {
        index.close();
      }
      const readonly = new DatabaseSync(output, { readOnly: true });
      try {
        expect(() => readonly.exec('DELETE FROM places')).toThrow(/readonly/i);
      } finally {
        readonly.close();
      }
      await expect(prepareOvertureIndex(store, output)).resolves.toMatchObject({ reason: 'output_exists' });
      expect(streams).toEqual(['101']);
      expect(await readdir(dir)).toEqual(['ready.sqlite']);
    });
  });

  it('segue solo previous validato quando current è troncato', async () => {
    await withOutput(async (output, dir) => {
      const { store, reads, streams } = fakeStore({ invalidCurrent: true });
      await expect(prepareOvertureIndex(store, output)).resolves.toMatchObject({
        outcome: 'ready', generation: '77', slot: 'previous', transferred: payload.length * 2 - 3,
      });
      expect(reads).toEqual([PREFIX + 'latest.json', current.key, previous.key]);
      expect(streams).toEqual(['101', '77']);
      expect(await readdir(dir)).toEqual(['ready.sqlite']);
    });
  });

  it('conta i byte falliti e rifiuta previous prima dello stream quando supera il residuo', async () => {
    await withOutput(async (output, dir) => {
      const { store, streams } = fakeStore({ invalidCurrent: true });
      const result = await prepareOvertureIndex(store, output, { totalPayloadBytes: payload.length * 2 - 4 });
      expect(result).toMatchObject({ outcome: 'unavailable', transferred: payload.length - 3 });
      expect(streams).toEqual(['101']);
      expect(await readdir(dir)).toEqual([]);
    });
  });

  it('consente il fallback entro il limite cumulativo', async () => {
    await withOutput(async (output) => {
      const { store, streams } = fakeStore({ invalidCurrent: true });
      const result = await prepareOvertureIndex(store, output, { totalPayloadBytes: payload.length * 2 - 3 });
      expect(result).toMatchObject({ outcome: 'ready', slot: 'previous', transferred: payload.length * 2 - 3 });
      expect(streams).toEqual(['101', '77']);
    });
  });

  it('scarta un gzip valido con lo stesso numero di byte ma checksum diverso', async () => {
    await withOutput(async (output, dir) => {
      const different = Buffer.from(payload);
      different[4] = 1; // Campo mtime dell’header gzip, a parità di dati e lunghezza.
      const tampered = { ...current, body: different };
      const { store, streams } = fakeStore({ entries: [tampered] });
      await expect(prepareOvertureIndex(store, output)).resolves.toMatchObject({
        outcome: 'unavailable', reason: 'no_valid_generation', transferred: payload.length,
      });
      expect(streams).toEqual(['101']);
      expect(await readdir(dir)).toEqual([]);
    });
  });

  it('lascia il giro senza match su GCS indisponibile e ripulisce gli errori di cap', async () => {
    await withOutput(async (output, dir) => {
      const down = fakeStore({ unavailable: true });
      await expect(prepareOvertureIndex(down.store, output)).resolves.toMatchObject({
        outcome: 'unavailable', reason: 'pointer_read_failed', transferred: 0,
      });
      expect(down.streams).toEqual([]);
      const source = fakeStore({ entries: [current] });
      for (const limits of [{ databaseBytes: 4096 }, { unpackedBytes: 32 }]) {
        await expect(prepareOvertureIndex(source.store, output, limits)).resolves.toMatchObject({
          outcome: 'unavailable', reason: 'no_valid_generation',
        });
        expect(await readdir(dir)).toEqual([]);
      }
    });
  });
});
