import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { digest, PREFIX } from '../scripts/lib/prospector/sources/overture.mjs';
import { OVERTURE_DISCOVER_QUERIES, observeOvertureDiscover, openOvertureIndex, prepareOvertureIndex } from '../scripts/lib/prospector/sources/overture-index.mjs';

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

function generation(release: string, id: string, body = payload, rows = 1) {
  const sha256 = digest(body);
  const payloadKey = PREFIX + release + '/places-' + sha256 + '.jsonl.gz';
  const manifest = json({
    version: 1, release, schema: '2.1.0', sha256, payload: payloadKey, payloadGeneration: id,
    bytes: body.length, rows, counts: { CH: rows, IT: 0 },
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

describe('osservazione Discover Overture', () => {
  const inputs = {
    store: {
      candidates: { candidate: { domain: 'candidato.invalid' } },
      employerRegistry: { records: { employer: { positive: { result: { domain: 'registro.invalid' } } } } },
    },
    coverage: { domains: new Set(['crawler.invalid']), hosts: new Set<string>() },
    platforms: { 'ats.invalid': { status: 'confirmed' } },
    webDomains: new Set(['web.invalid']),
    webOutcome: 'complete',
  };

  it('limita per categoria e deduplica due sedi senza esporre domini', async () => {
    await withOutput(async (output) => {
      const row = (host: string, category = 'hotel', postcode = '6900', locality = 'Lugano', region = 'CH-TI') => ({
        ...entry, id: host, category, websites: ['https://' + host + '/'],
        addresses: [{ ...entry.addresses[0], postcode, locality, region }],
      });
      const rows = [
        ...['candidato', 'registro', 'crawler', 'web', 'ats'].map(name => row(name + '.invalid')),
        row('errore.invalid', 'hotel', '6500'),
        row('estraneo.invalid', 'hotel', '6900', 'Lugano', 'GE'),
        row('sottotipo.invalid', 'boutique_hotel'),
        row('uno.invalid'), row('uno.invalid', 'hotel', '6500', 'Bellinzona'), row('uno.invalid', 'hospital'),
        ...Array.from({ length: 120 }, (_, i) => row('hotel-' + i + '.invalid')),
      ];
      const sample = generation('2026-12-16.0', '101', gzipSync(rows.map(row => JSON.stringify(row)).join('\n') + '\n'), rows.length);
      const { store, streams } = fakeStore({ entries: [sample] });
      await expect(prepareOvertureIndex(store, output)).resolves.toMatchObject({ outcome: 'ready' });
      const result = observeOvertureDiscover(output, inputs);
      expect(result).toMatchObject({
        state: 'ready', generation: '101', confirmed: 0, filed: 0,
        coverage: { p6CachedDomains: true, web: 'complete' },
        categories: {
          hotel: { scanned: 17, invalidGeography: 1, excludedDomain: 1, alreadyKnown: 5, potentiallyNew: 10, capReached: true },
          hospital: { scanned: 1, alreadyKnown: 1, potentiallyNew: 0, capReached: false },
        },
      });
      expect(JSON.stringify(result)).not.toContain('.invalid');
      expect(streams).toEqual(['101']);
      const db = new DatabaseSync(output, { readOnly: true });
      try {
        for (const category of ['hotel', 'hospital']) {
          const plan = db.prepare('EXPLAIN QUERY PLAN ' + OVERTURE_DISCOVER_QUERIES[category]).all('CH-TI', 100);
          expect(plan.map(row => row.detail)).toEqual([
            expect.stringContaining('SEARCH places USING INDEX place_discover_' + category),
          ]);
        }
      } finally {
        db.close();
      }
    });
  });

  it('conta i record scartati nel tetto di 100 per categoria', async () => {
    await withOutput(async (output) => {
      const rows = Array.from({ length: 101 }, (_, i) => ({
        ...entry, id: 'sede-' + i, category: 'hotel',
        addresses: [{ ...entry.addresses[0], postcode: i < 100 ? '6500' : '6900' }],
      }));
      const sample = generation('2026-12-16.0', '101', gzipSync(rows.map(row => JSON.stringify(row)).join('\n') + '\n'), rows.length);
      await expect(prepareOvertureIndex(fakeStore({ entries: [sample] }).store, output)).resolves.toMatchObject({ outcome: 'ready' });
      expect(observeOvertureDiscover(output, inputs).categories).toMatchObject({
        hotel: { scanned: 100, invalidGeography: 100, potentiallyNew: 0, capReached: true },
        hospital: { scanned: 0, potentiallyNew: 0, capReached: false },
      });
    });
  });

  it('segnala l’indice precedente e mantiene operativo il lookup TRACE', async () => {
    await withOutput(async (output) => {
      expect(observeOvertureDiscover('', inputs).state).toBe('index_absent');
      expect(observeOvertureDiscover(output, inputs).state).toBe('index_unavailable');
      await expect(prepareOvertureIndex(fakeStore().store, output)).resolves.toMatchObject({ outcome: 'ready' });
      const db = new DatabaseSync(output);
      try { db.exec('DROP INDEX place_discover_hotel'); } finally { db.close(); }
      expect(observeOvertureDiscover(output, inputs).state).toBe('index_incompatible');
      const index = openOvertureIndex(output);
      try {
        expect(index.findByIdentity({ name: entry.name, postcode: '6900', locality: 'Lugano' })).toHaveLength(1);
      } finally { index.close(); }
    });
  });
});
