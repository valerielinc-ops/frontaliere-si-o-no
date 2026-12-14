import { describe, expect, it } from 'vitest';
import { parseWaveDoc, resolveSiteCommit, resolveWave, shellAssignments, waveNumericId } from '../infra/crawler-runner/wave-state.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const docOf = (sha: string, numericId = '1789000000') => ({
  fields: {
    siteCodeCommit: { stringValue: sha },
    createdAt: { timestampValue: '2026-12-14T21:00:00.000Z' },
    numericId: { stringValue: numericId },
    mode: { stringValue: 'shadow' },
  },
});

describe('stato condiviso dell\'ondata crawler', () => {
  it('lo SHA di override deve essere completo; altrimenti si legge origin/main', () => {
    expect(resolveSiteCommit({ override: SHA_A })).toBe(SHA_A);
    expect(() => resolveSiteCommit({ override: 'abc123' })).toThrow();
    expect(resolveSiteCommit({ run: () => `${SHA_B}\trefs/heads/main\n` as never })).toBe(SHA_B);
    expect(() => resolveSiteCommit({ run: () => '' as never })).toThrow();
  });

  it('un documento malformato non e\' accettato', () => {
    expect(() => parseWaveDoc({ fields: {} })).toThrow();
    expect(() => parseWaveDoc(docOf('xyz'))).toThrow();
    expect(parseWaveDoc(docOf(SHA_A))).toMatchObject({ siteCodeCommit: SHA_A, numericId: '1789000000' });
  });

  it('il primo task crea il documento con precondizione exists:false', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let created = false;
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith(':commit')) { created = true; return json(200, {}); }
      return created ? json(200, docOf(SHA_A)) : json(404, {});
    };
    const wave = await resolveWave({ execution: 'crawler-wave-abc', token: 't', fetchImpl: fetchImpl as never, override: SHA_A, now: () => new Date('2026-12-14T21:00:00Z') });
    expect(wave).toMatchObject({ siteCodeCommit: SHA_A, created: true });
    const commit = calls.find((c) => c.url.endsWith(':commit'))!;
    const body = JSON.parse(String(commit.init!.body));
    expect(body.writes[0].currentDocument).toEqual({ exists: false });
    expect(body.writes[0].update.fields.numericId.stringValue).toBe(waveNumericId(new Date('2026-12-14T21:00:00Z'), 'crawler-wave-abc'));
    expect((commit.init!.headers as Record<string, string>).Authorization).toBe('Bearer t');
  });

  it('gli altri task leggono lo SHA del primo, senza scrivere ne\' risolvere main', async () => {
    const fetchImpl = async () => json(200, docOf(SHA_A));
    const wave = await resolveWave({ execution: 'e', token: 't', fetchImpl: fetchImpl as never, resolveCommit: () => { throw new Error('non deve leggere main'); } });
    expect(wave).toMatchObject({ siteCodeCommit: SHA_A, created: false });
  });

  it('chi perde la corsa rilegge il documento del vincitore', async () => {
    let reads = 0;
    const fetchImpl = async (url: string) => {
      if (url.endsWith(':commit')) return json(409, {});
      reads += 1;
      return reads === 1 ? json(404, {}) : json(200, docOf(SHA_B));
    };
    const wave = await resolveWave({ execution: 'e', token: 't', fetchImpl: fetchImpl as never, override: SHA_A });
    expect(wave).toMatchObject({ siteCodeCommit: SHA_B, created: false });
  });

  it('stampa solo assegnazioni shell sicure', () => {
    const text = shellAssignments({ siteCodeCommit: SHA_A, numericId: '1789000000', createdAt: '2026-12-14T21:00:00.000Z', created: true });
    expect(text.split('\n')).toEqual([
      `WAVE_SITE_COMMIT=${SHA_A}`, 'WAVE_NUMERIC_ID=1789000000', 'WAVE_CREATED_AT=2026-12-14T21:00:00.000Z', 'WAVE_CREATED_BY_THIS_TASK=1',
    ]);
  });

  describe('id dell\'ondata: codifica iniettiva dell\'esecuzione', () => {
    const at = new Date('2026-12-14T21:00:00.123Z');
    const fnv = (text: string) => {
      let hash = 0x811c9dc5;
      for (const byte of Buffer.from(text, 'utf8')) { hash ^= byte; hash = Math.imul(hash, 0x01000193) >>> 0; }
      return hash;
    };
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const suffixOf = (n: number) => Array.from({ length: 5 }, (_, i) => alphabet[Math.floor(n / 36 ** i) % 36]).join('');

    it('due esecuzioni con lo stesso createdAt e suffissi diversi danno token diversi', () => {
      expect(waveNumericId(at, 'crawler-wave-4llxx')).not.toBe(waveNumericId(at, 'crawler-wave-m6twg'));
    });

    it('anche quando il vecchio residuo FNV-1a modulo 1000 coincide (caso costruito)', () => {
      const seen = new Map<number, string>();
      let pair: [string, string] | null = null;
      for (let n = 0; n < 5000 && !pair; n += 1) {
        const name = `crawler-wave-${suffixOf(n)}`;
        const residue = fnv(name) % 1000;
        if (seen.has(residue)) pair = [seen.get(residue)!, name]; else seen.set(residue, name);
      }
      expect(pair).not.toBeNull();
      const [first, second] = pair!;
      expect(fnv(first) % 1000).toBe(fnv(second) % 1000);
      expect(first).not.toBe(second);
      expect(waveNumericId(at, first)).not.toBe(waveNumericId(at, second));
    });

    it('la stessa esecuzione da\' sempre lo stesso token; secondi diversi, token diversi', () => {
      const id = waveNumericId(at, 'crawler-wave-4llxx');
      expect(waveNumericId(new Date(at.getTime()), 'crawler-wave-4llxx')).toBe(id);
      expect(waveNumericId(new Date('2026-12-14T21:00:01.000Z'), 'crawler-wave-4llxx')).not.toBe(id);
    });

    it('forma standard: 18 cifre, grammatica del token e 18 cifre nel limite di 20 della stazione', () => {
      const id = waveNumericId(at, 'crawler-wave-zzzzz');
      expect(id).toMatch(/^[1-9][0-9]{17}$/u);
      expect(`${id}-1`).toMatch(/^[1-9][0-9]*-[1-9][0-9]*$/u);
      expect(waveNumericId(at, 'crawler-wave-00000')).toMatch(/^[1-9][0-9]{17}$/u);
    });

    it('iniettiva su un insieme grande di suffissi (stessi secondi) e sui nomi non standard', () => {
      const ids = new Set<string>();
      const total = 40000;
      for (let n = 0; n < total; n += 1) ids.add(waveNumericId(at, `crawler-wave-${suffixOf(n * 1511)}`));
      expect(ids.size).toBe(total);
      const other = ['local-1797240000', 'crawler-wave-ab', 'crawler-wave-ABCDE', 'altro-job-abcde', 'crawler-wave-abcdef'];
      const otherIds = other.map((name) => waveNumericId(at, name));
      expect(new Set(otherIds).size).toBe(other.length);
      for (const id of otherIds) {
        expect(id).toMatch(/^[1-9][0-9]*$/u);
        expect(id.length).not.toBe(18);   // mai uguale alla lunghezza della forma standard
        expect(ids.has(id)).toBe(false);
      }
    });
  });
});
