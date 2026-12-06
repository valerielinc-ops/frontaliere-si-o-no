/**
 * K3-3b: slice-mode `cleanup-jobs` re-ran the locale hardening on every slice
 * but wrote the slice back only when something was removed. A repaired slug
 * (stale_slug / italian_repair / registry_pin) therefore never reached git and
 * the deploy re-derived the same change on every run. A slug change alone must
 * now be written, behind the published-slug guard the hardening already uses.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { jobDetailPathsFor, mayReplacePublishedSlug } from '../scripts/lib/published-slug-stability.mjs';
import { sliceSlugFieldsChanged } from '../scripts/lib/slice-slug-fields-changed.mjs';

const SCRIPT_PATH = path.resolve(process.cwd(), 'scripts/cleanup-jobs.mjs');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-slice-slug-write-'));
  tempDirs.push(dir);
  return dir;
}

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString();
}

const DESCRIPTION = [
  '## Operatore di linea',
  '',
  '## Compiti',
  '- Conduci la linea di produzione e controlli la qualita dei pezzi finiti.',
  '- Registri i dati di produzione e segnali le anomalie al responsabile di turno.',
  '',
  '## Requisiti',
  '- Esperienza in ambiente industriale e buona conoscenza dell italiano.',
].join('\n');

function itJob(slug: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 'fixture-linea-1',
    slug,
    company: 'Esempio Industrie SA',
    title: 'Operatore di linea',
    location: 'Lugano',
    addressLocality: 'Lugano',
    postalCode: '6900',
    streetAddress: 'Via Esempio 1',
    url: 'https://example.test/jobs/910001',
    description: DESCRIPTION,
    sourceLang: 'it',
    crawledAt: daysAgo(1),
    firstSeenAt: daysAgo(1),
    titleByLocale: { it: 'Operatore di linea' },
    descriptionByLocale: { it: DESCRIPTION },
    slugByLocale: { it: slug },
    ...overrides,
  };
}

async function runSlice(slicePath: string, dir: string, ledger: Record<string, string>) {
  const ledgerPath = path.join(dir, 'ledger.json');
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
  fs.writeFileSync(path.join(dir, 'slug-registry.json'), '{}\n');
  return await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT_PATH], {
      env: {
        ...process.env,
        JOBS_SLICE_FILE: slicePath,
        JOBS_SKIP_URL_VALIDATION: '1',
        JOBS_STALE_DAYS: '60',
        JOBS_EXPIRED_SLICES_DIR: path.join(dir, 'expired'),
        SLUG_REGISTRY_PATH_OVERRIDE: path.join(dir, 'slug-registry.json'),
        URL_FIRST_SEEN_PATH_OVERRIDE: ledgerPath,
        JOBS_SKIP_LOCALE_HARDENING: '',
        JOBS_HOUSEKEEPING_SCOPE: '',
        GITHUB_SHA: 'test-housekeeping-sha',
        GITHUB_RUN_ID: 'test-housekeeping-run',
        GITHUB_RUN_ATTEMPT: '1',
      },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

describe('slice-mode cleanup-jobs writes a slug-only change', () => {
  it('persists a never-served slug repaired by hardening when nothing is removed', async () => {
    const dir = makeTempDir();
    const slicePath = path.join(dir, 'fixture-linea.json');
    // No company, no location, never served: hardening derives a new slug.
    const oldSlug = 'operatore-di-linea';
    fs.writeFileSync(slicePath, JSON.stringify({ crawlerKey: 'fixture-linea', jobs: [itJob(oldSlug)] }, null, 2));

    const { code, output } = await runSlice(slicePath, dir, {});
    expect(code, output).toBe(0);
    expect(output).not.toContain('no jobs removed');

    const [job] = JSON.parse(fs.readFileSync(slicePath, 'utf8')).jobs;
    const next = job.slugByLocale.it;
    expect(next).not.toBe(oldSlug);
    expect(next).toContain('esempio-industrie');
    expect(next).toContain('lugano');
    expect(job.slug).toBe(next);
    // The old route survives as a single bridge; the live slug is never its own bridge (no chain).
    expect(job.previousSlugsByLocale.it).toContain(oldSlug);
    expect(job.previousSlugsByLocale.it).not.toContain(next);
    expect(job.previousSlugs || []).not.toContain(next);
  });

  it('leaves a published slug untouched: no write, no 404, no chain', async () => {
    const dir = makeTempDir();
    const slicePath = path.join(dir, 'fixture-linea.json');
    const servedSlug = 'operatore-di-linea-esempio-industrie-sa-lugano';
    // The title moved on, but the served slug still carries company + location.
    const job = itJob(servedSlug, {
      title: 'Operatore di linea senior',
      titleByLocale: { it: 'Operatore di linea senior' },
    });
    const ledger = Object.fromEntries(
      jobDetailPathsFor('it', servedSlug, job).map((route: string) => [route, '2026-11-01']),
    );
    const raw = JSON.stringify({ crawlerKey: 'fixture-linea', jobs: [job] }, null, 2);
    fs.writeFileSync(slicePath, raw);

    const { code, output } = await runSlice(slicePath, dir, ledger);
    expect(code, output).toBe(0);
    expect(output).toContain('no jobs removed');
    expect(fs.readFileSync(slicePath, 'utf8')).toBe(raw);
  });
});

describe('mayReplacePublishedSlug (non-regression for K3-3b)', () => {
  it('still blocks a served slug that keeps company and location', () => {
    const slug = 'operatore-di-linea-esempio-industrie-sa-lugano';
    const job = itJob(slug);
    const ledgerDir = makeTempDir();
    const ledgerPath = path.join(ledgerDir, 'ledger.json');
    fs.writeFileSync(
      ledgerPath,
      JSON.stringify(Object.fromEntries(jobDetailPathsFor('it', slug, job).map((r: string) => [r, '2026-11-01']))),
    );
    const prev = process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = ledgerPath;
    try {
      expect(
        mayReplacePublishedSlug(slug, { company: job.company, location: job.location }, { job, locale: 'it' }),
      ).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
      else process.env.URL_FIRST_SEEN_PATH_OVERRIDE = prev;
    }
  });
});

describe('sliceSlugFieldsChanged', () => {
  it('flags a moved slug field and ignores identical or non-slug changes', () => {
    const before = [itJob('operatore-di-linea')];
    expect(sliceSlugFieldsChanged(before, JSON.parse(JSON.stringify(before)))).toBe(false);
    expect(sliceSlugFieldsChanged(before, [{ ...before[0], needsRetranslation: true }])).toBe(false);
    expect(sliceSlugFieldsChanged(before, [{ ...before[0], slugByLocale: { it: 'altro-slug' } }])).toBe(true);
    expect(sliceSlugFieldsChanged(before, [{ ...before[0], slug: 'altro-master' }])).toBe(true);
    // A previously empty locale slot that gets filled is not a replaced slug.
    expect(sliceSlugFieldsChanged(before, [{
      ...before[0],
      slugByLocale: { ...before[0].slugByLocale, en: 'operatore-di-linea' },
    }])).toBe(false);
    expect(sliceSlugFieldsChanged(before, [])).toBe(false);
  });
});
