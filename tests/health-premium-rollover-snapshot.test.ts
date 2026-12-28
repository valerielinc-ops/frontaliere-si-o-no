import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeHealthPremiumSnapshot } from '../scripts/lib/write-health-premium-snapshot.mjs';

describe('pubblicazione ripetibile dello snapshot premi', () => {
  let tmp: string;
  const year = 2042;
  const previous = { year, fetchedAt: new Date(Date.UTC(year - 1, 9, 1)).toISOString(), data: { premium: 555 } };
  const retry = { ...previous, fetchedAt: new Date(Date.UTC(year, 0, 1)).toISOString() };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'premium-rollover-'));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('promuove l’annuale esistente sui mirror mancanti o vecchi e non genera un nuovo diff al secondo giro', () => {
    const annual = path.join(tmp, 'data', 'health-premiums', `${year}.json`);
    const mirror = path.join(tmp, 'public', 'data', 'health-premiums', `${year}.json`);
    const current = path.join(tmp, 'data', 'health-premiums.json');
    const publicCurrent = path.join(tmp, 'public', 'data', 'health-premiums.json');
    writeHealthPremiumSnapshot([annual], previous);
    writeHealthPremiumSnapshot([current, publicCurrent], { ...previous, year: year - 1 });
    const paths = [annual, mirror, current, publicCurrent];

    writeHealthPremiumSnapshot(paths, retry);
    const promoted = paths.map((file) => fs.readFileSync(file, 'utf8'));
    expect(promoted.map((raw) => JSON.parse(raw))).toEqual(paths.map(() => previous));
    writeHealthPremiumSnapshot(paths, { ...retry, fetchedAt: new Date(Date.UTC(year, 0, 2)).toISOString() });
    expect(paths.map((file) => fs.readFileSync(file, 'utf8'))).toEqual(promoted);
  });

  it('crea i mirror EU quando l’annuale manca e scrive cambiamenti BAG reali', () => {
    const paths = ['data', 'public/data'].map((root) => path.join(tmp, root, 'health-premiums-eu', `${year}.json`));
    writeHealthPremiumSnapshot(paths, previous);
    const changed = { ...retry, data: { premium: 556 } };
    writeHealthPremiumSnapshot(paths, changed);
    expect(paths.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')))).toEqual([changed, changed]);
  });

  it('propaga EACCES senza aggiornare i mirror', () => {
    const annual = path.join(tmp, 'data.json');
    const mirror = path.join(tmp, 'public.json');
    const permission = Object.assign(new Error('Accesso negato'), { code: 'EACCES' });
    const read = vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw permission; });
    try {
      expect(() => writeHealthPremiumSnapshot([annual, mirror], retry)).toThrow(permission);
      expect(fs.existsSync(mirror)).toBe(false);
    } finally {
      read.mockRestore();
    }
  });
});
