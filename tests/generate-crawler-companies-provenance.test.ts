/**
 * Il generatore del registro aziende eseguito per intero su una radice finta.
 *
 * Fino al 2026-12-22 `generate-crawler-companies.mjs` scriveva una citta' e un
 * cantone fissi per ogni crawler senza sede nota: 46 voci su 763, fra cui
 * datori di Aigle, Schlieren e Weissbad. Nella PR #22941 la sola rigenerazione
 * aveva anche spostato `fixit-ch` e `medtronic` (la citta' piu' frequente negli
 * annunci del giorno) e tolto il sito a `schindler` (dominio entrato fra le
 * piattaforme candidate).
 *
 * Lo script e' top-level e deduce la radice dalla propria posizione: qui gira
 * da un link simbolico dentro una cartella temporanea, con
 * `--preserve-symlinks`, cosi' legge runner, slice e registro della fixture ma
 * il codice vero di `scripts/lib`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = 'data/crawler-companies-auto.json';
const FIXTURE_DATA = new Set(['jobs', 'prospector', 'crawler-companies-auto.json', 'company-website-resolved.json']);

interface Entry {
  key: string;
  name: string;
  website?: string;
  city?: string;
  canton?: string;
}

interface Fixture {
  /** slug del runner -> nome dichiarato */
  runners: Record<string, string>;
  slices?: Record<string, object[]>;
  platforms?: Record<string, object>;
  /** array -> registro precedente; stringa -> contenuto grezzo del file */
  previous?: object[] | string;
}

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function run(fixture: Fixture) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'registro-')));
  roots.push(root);
  const write = (rel: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content, 'utf8');
  };
  for (const [slug, name] of Object.entries(fixture.runners)) {
    write(`scripts/update-${slug}-jobs.mjs`, `const COMPANY_NAME = '${name}';\n`);
  }
  fs.mkdirSync(path.join(root, 'data/jobs/by-crawler'), { recursive: true });
  for (const [slug, jobs] of Object.entries(fixture.slices ?? {})) {
    write(`data/jobs/by-crawler/${slug}.json`, JSON.stringify(jobs));
  }
  write('data/prospector/platforms.json', JSON.stringify({
    platforms: { 'vendor.example': { domain: 'vendor.example', status: 'confirmed' }, ...fixture.platforms },
  }));
  if (fixture.previous !== undefined) {
    write(REGISTRY, typeof fixture.previous === 'string' ? fixture.previous : JSON.stringify(fixture.previous));
  }
  // I moduli condivisi importano tabelle vere (`canton-municipalities.json`, …):
  // si collegano tutte tranne gli input e l'output che la fixture sostituisce.
  for (const name of fs.readdirSync(path.join(ROOT, 'data'))) {
    if (FIXTURE_DATA.has(name)) continue;
    fs.symlinkSync(path.join(ROOT, 'data', name), path.join(root, 'data', name));
  }
  fs.symlinkSync(path.join(ROOT, 'scripts/lib'), path.join(root, 'scripts/lib'), 'dir');
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const script = path.join(root, 'scripts/generate-crawler-companies.mjs');
  fs.symlinkSync(path.join(ROOT, 'scripts/generate-crawler-companies.mjs'), script);

  const result = spawnSync(
    process.execPath,
    ['--preserve-symlinks', '--preserve-symlinks-main', script],
    { cwd: root, encoding: 'utf8' },
  );
  const registry = path.join(root, REGISTRY);
  const raw = fs.existsSync(registry) ? fs.readFileSync(registry, 'utf8') : '';
  return {
    status: result.status,
    raw,
    entry(key: string): Entry {
      expect(result.status, result.stderr).toBe(0);
      const found = (JSON.parse(raw) as Entry[]).find((e) => e.key === key);
      if (!found) throw new Error(`voce assente: ${key}`);
      return found;
    },
  };
}

const jobs = (n: number, addressLocality: string, canton: string, extra: object = {}) =>
  Array.from({ length: n }, () => ({ company: 'Acme Prova', addressLocality, canton, ...extra }));

describe('generate-crawler-companies — source multi-datore', () => {
  it('non crea una scheda azienda per il Foglio ufficiale', () => {
    const result = run({ runners: { 'foglio-ufficiale-ti': 'Foglio ufficiale del Cantone Ticino' } });
    expect(result.status).toBe(0);
    expect((JSON.parse(result.raw) as Entry[]).some((entry) => entry.key === 'foglio-ufficiale-ti')).toBe(false);
  });
});

describe('generate-crawler-companies — la sede si scrive solo se qualcuno la dice', () => {
  it('senza HQ, senza annunci e senza voce precedente i due campi mancano', () => {
    const entry = run({ runners: { 'acme-prova': 'Acme Prova' } }).entry('acme-prova');
    expect(entry.city).toBeUndefined();
    expect(entry.canton).toBeUndefined();
  });

  it('per un crawler nuovo usa il luogo degli annunci', () => {
    const entry = run({
      runners: { 'acme-prova': 'Acme Prova' },
      slices: { 'acme-prova': jobs(3, 'Neuchâtel', 'NE') },
    }).entry('acme-prova');
    expect([entry.city, entry.canton]).toEqual(['Neuchâtel', 'NE']);
  });

  it('uno slice vuoto non cancella il luogo gia’ registrato', () => {
    const entry = run({
      runners: { 'acme-prova': 'Acme Prova' },
      slices: { 'acme-prova': [] },
      previous: [{ key: 'acme-prova', name: 'Acme Prova', city: 'Aigle', canton: 'VD' }],
    }).entry('acme-prova');
    expect([entry.city, entry.canton]).toEqual(['Aigle', 'VD']);
  });

  it('gli annunci del giorno non spostano il luogo gia’ registrato', () => {
    const entry = run({
      runners: { 'acme-prova': 'Acme Prova' },
      slices: { 'acme-prova': [...jobs(3, 'Bex', 'VD'), ...jobs(1, 'Untervaz', 'GR')] },
      previous: [{ key: 'acme-prova', name: 'Acme Prova', city: 'Untervaz', canton: 'GR' }],
    }).entry('acme-prova');
    expect([entry.city, entry.canton]).toEqual(['Untervaz', 'GR']);
  });

  it('una coppia precedente a meta’ non viene ne’ completata ne’ conservata', () => {
    const entry = run({
      runners: { 'acme-prova': 'Acme Prova' },
      previous: [{ key: 'acme-prova', name: 'Acme Prova', canton: 'BE' }],
    }).entry('acme-prova');
    expect(entry.city).toBeUndefined();
    expect(entry.canton).toBeUndefined();
  });

  it('COMPANY_HQ corregge una voce precedente sbagliata', () => {
    const entry = run({
      runners: { schindler: 'Schindler' },
      previous: [{ key: 'schindler', name: 'Schindler', city: 'Bern', canton: 'BE' }],
    }).entry('schindler');
    expect([entry.city, entry.canton]).toEqual(['Ebikon', 'LU']);
  });
});

describe('generate-crawler-companies — il website non si perde', () => {
  const ownDomain = { 'acme-prova': jobs(2, 'Ebikon', 'LU', { companyDomain: 'acme-prova.example' }) };

  it('resta quello registrato se il dominio finisce fra le piattaforme', () => {
    const entry = run({
      runners: { 'acme-prova': 'Acme Prova' },
      slices: ownDomain,
      platforms: { 'acme-prova.example': { domain: 'acme-prova.example', status: 'candidate' } },
      previous: [{ key: 'acme-prova', name: 'Acme Prova', website: 'https://acme-prova.example' }],
    }).entry('acme-prova');
    expect(entry.website).toBe('https://acme-prova.example');
  });

  it('un crawler nuovo non riceve come sito il dominio di una piattaforma', () => {
    const entry = run({
      runners: { 'acme-prova': 'Acme Prova' },
      slices: { 'acme-prova': jobs(2, 'Ebikon', 'LU', { companyDomain: 'vendor.example' }) },
    }).entry('acme-prova');
    expect(entry.website).toBeUndefined();
  });

  it('un registro precedente illeggibile ferma il giro e resta com’era', () => {
    const result = run({ runners: { 'acme-prova': 'Acme Prova' }, slices: ownDomain, previous: '[{"key":' });
    expect(result.status).not.toBe(0);
    expect(result.raw).toBe('[{"key":');
  });
});
