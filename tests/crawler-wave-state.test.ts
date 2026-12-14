import { describe, expect, it } from 'vitest';
import { parseWaveDoc, resolveSiteCommit, resolveWave, shellAssignments } from '../infra/crawler-runner/wave-state.mjs';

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
    expect(body.writes[0].update.fields.numericId.stringValue).toBe(String(Math.floor(Date.parse('2026-12-14T21:00:00Z') / 1000)));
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
});
