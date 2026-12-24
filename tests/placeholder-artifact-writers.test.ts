/**
 * The placeholder guard (`[object Object]`, `undefined` printed where a word
 * should be) on the three writers that reach a crawler slice without going
 * through `writeJobsCrawlerSlice`: translation scatter, slug regeneration and
 * housekeeping.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scatterAssembledIntoSliceEntries, verifyScatterParity } from '../scripts/scatter-jobs-to-slices.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const DESCRIPTION = [
  '## Compiti',
  '- Conduci la linea di produzione e controlli la qualita dei pezzi finiti.',
  '- Registri i dati di produzione e segnali le anomalie al responsabile di turno.',
  '',
  '## Requisiti',
  '- Esperienza in ambiente industriale e buona conoscenza dell italiano.',
].join('\n');

const SLUG = 'operatore-di-linea-esempio-industrie-sa-lugano';

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: 'fixture-linea-1',
    slug: SLUG,
    company: 'Esempio Industrie SA',
    title: 'Operatore di linea',
    location: 'Lugano',
    addressLocality: 'Lugano',
    postalCode: '6900',
    streetAddress: 'Via Esempio 1',
    canton: 'TI',
    url: 'https://example.test/jobs/910001',
    description: DESCRIPTION,
    sourceLang: 'it',
    crawledAt: daysAgo(1),
    firstSeenAt: daysAgo(1),
    titleByLocale: { it: 'Operatore di linea' },
    descriptionByLocale: { it: DESCRIPTION },
    slugByLocale: { it: SLUG },
    ...overrides,
  };
}

function writeSlice(jobs: unknown[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'placeholder-writers-'));
  tempDirs.push(dir);
  const slices = path.join(dir, 'slices');
  fs.mkdirSync(slices);
  const slicePath = path.join(slices, 'esempio-industrie.json');
  fs.writeFileSync(slicePath, JSON.stringify({ crawlerKey: 'esempio-industrie', assembledAt: daysAgo(1), jobs }));
  fs.writeFileSync(path.join(dir, 'slug-registry.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'ledger.json'), '{}\n');
  return { dir, slices, slicePath };
}

function runScript(script: string, env: Record<string, string>) {
  const result = spawnSync(process.execPath, [path.resolve(process.cwd(), script)], {
    env: { ...process.env, RUNNER_TEMP: '', SLUG_REGENERATION_PROOF_PATH: '', ...env },
    encoding: 'utf8',
  });
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
}

const BROKEN_TITLE = 'Operatore di linea [object Object]';
const readJobs = (slicePath: string) => JSON.parse(fs.readFileSync(slicePath, 'utf8')).jobs;

describe('placeholder guard outside the crawler writer', () => {
  it('translation scatter keeps the previous value instead of a program value, and parity holds', () => {
    const good = { it: 'Operatore di linea', en: 'Line operator' };
    const sliceJob = job({ titleByLocale: good, descriptionByLocale: { it: DESCRIPTION, en: 'Line operator duties.' } });
    const assembled = [job({
      titleByLocale: { ...good, en: 'Line [object Object]operator', de: 'Linienführer [object Object]' },
      descriptionByLocale: { it: DESCRIPTION, en: '[object Object]' },
    })];
    const entries = [{ file: 'a.json', filePath: '/unused/a.json', slice: { jobs: [sliceJob] } }];

    const result = scatterAssembledIntoSliceEntries(assembled, entries, { persist: false });

    const [written] = result.entries[0].slice.jobs;
    expect(JSON.stringify([written.titleByLocale, written.descriptionByLocale])).not.toContain('[object');
    expect(written.titleByLocale.en).toBe('Line operator');
    expect(written.titleByLocale.de).toBe('Linienführer');
    expect(written.descriptionByLocale.en).toBe('Line operator duties.');
    expect(verifyScatterParity(assembled, [{ file: 'a.json', jobs: result.entries[0].slice.jobs }]).passed).toBe(true);
  });

  it('translation scatter never copies the languages of a row with no usable title, and writes the other rows', () => {
    const nameless = {
      id: 'fixture-linea-2',
      url: 'https://example.test/jobs/12345',
      slug: 'esempio-industrie-sa-lugano',
      title: '[object Object]',
      titleByLocale: { it: '[object Object]' },
      slugByLocale: { it: 'esempio-industrie-sa-lugano' },
    };
    const goodRow = job();
    const namelessRow = job(nameless);
    const assembled = [
      job({ titleByLocale: { it: 'Operatore di linea', en: 'Line operator' } }),
      job({
        ...nameless,
        titleByLocale: { it: '[object Object]', en: '[object Object]' },
        descriptionByLocale: { it: DESCRIPTION, en: '[object Object]', fr: 'Missions du poste.' },
        slugByLocale: { it: nameless.slug, en: 'object-object-esempio-industrie-sa-lugano' },
      }),
    ];
    const entries = [{ file: 'a.json', filePath: '/unused/a.json', slice: { jobs: [namelessRow, goodRow] } }];

    const result = scatterAssembledIntoSliceEntries(assembled, entries, { persist: false });

    const [kept, written] = result.entries[0].slice.jobs;
    expect(result.entries[0].slice.jobs).toHaveLength(2);
    expect(written.titleByLocale.en).toBe('Line operator');
    expect(kept.titleByLocale).toEqual({ it: '[object Object]' });
    expect(kept.slugByLocale).toEqual({ it: nameless.slug });
    expect(kept.descriptionByLocale).toEqual({ it: DESCRIPTION, fr: 'Missions du poste.' });
    expect(verifyScatterParity(assembled, [{ file: 'a.json', jobs: result.entries[0].slice.jobs }]).passed).toBe(true);
  });

  it('slug regeneration writes no program value and keeps the served address', () => {
    const served = `${SLUG}-object-object`;
    const { dir, slices, slicePath } = writeSlice([
      job({ slug: served, title: BROKEN_TITLE, titleByLocale: { it: BROKEN_TITLE }, slugByLocale: { it: served } }),
    ]);

    runScript('scripts/regenerate-slugs-by-locale.mjs', {
      SLUG_REGENERATION_SLICES_DIR_OVERRIDE: slices,
      SLUG_REGISTRY_PATH_OVERRIDE: path.join(dir, 'slug-registry.json'),
    });

    const [written] = readJobs(slicePath);
    expect(written.title).toBe('Operatore di linea');
    expect(written.titleByLocale.it).toBe('Operatore di linea');
    expect(written.slugByLocale.it).not.toContain('object');
    expect(written.previousSlugsByLocale.it).toContain(served);
  });

  it('housekeeping writes the slice back when a program value is the only change', () => {
    const { dir, slicePath } = writeSlice([job({ title: BROKEN_TITLE, titleByLocale: { it: BROKEN_TITLE } })]);

    runScript('scripts/cleanup-jobs.mjs', {
      JOBS_SLICE_FILE: slicePath,
      JOBS_SKIP_URL_VALIDATION: '1',
      JOBS_SKIP_LOCALE_HARDENING: '1',
      JOBS_STALE_DAYS: '60',
      JOBS_EXPIRED_SLICES_DIR: path.join(dir, 'expired'),
      SLUG_REGISTRY_PATH_OVERRIDE: path.join(dir, 'slug-registry.json'),
      URL_FIRST_SEEN_PATH_OVERRIDE: path.join(dir, 'ledger.json'),
      JOBS_HOUSEKEEPING_SCOPE: '',
      GITHUB_SHA: 'test-housekeeping-sha',
      GITHUB_RUN_ID: 'test-housekeeping-run',
      GITHUB_RUN_ATTEMPT: '1',
    });

    const [written] = readJobs(slicePath);
    expect(written.title).toBe('Operatore di linea');
    expect(written.titleByLocale.it).toBe('Operatore di linea');
    expect(written.slug).toBe(SLUG);
  });
});
