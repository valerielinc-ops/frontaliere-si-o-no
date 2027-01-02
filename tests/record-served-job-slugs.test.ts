import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { main, readServedSlugs, recordServedSlugs } from '../scripts/record-served-job-slugs.mjs';

type Job = Record<string, any>;
const LOCALES = ['it', 'en', 'de', 'fr'];

const job = (id: string, town: string, extra: Job = {}): Job => ({
  id,
  slug: `meccanico-esempio-sa-${town}`,
  slugByLocale: {
    it: `meccanico-esempio-sa-${town}`,
    en: `mechanic-esempio-sa-${town}`,
    de: `mechaniker-esempio-sa-${town}`,
    fr: `mecanicien-esempio-sa-${town}`,
  },
  ...extra,
});

const index = (rows: Record<string, Array<{ id: string; slug: string }>>) => (async (url: string | URL | Request) => {
  const locale = /jobs-(\w\w)-index\.json$/.exec(String(url))?.[1] ?? '';
  return rows[locale] ? Response.json(rows[locale]) : new Response('no', { status: 503 });
}) as typeof fetch;

describe('recordServedSlugs', () => {
  it('keeps the slug the site serves when the slice has another one', () => {
    const zurich = job('a', 'zurich');
    const changed = recordServedSlugs([zurich], new Map([['a', { it: ['meccanico-esempio-sa-bassins'] }]]));
    expect([...changed]).toEqual([zurich]);
    expect(zurich.previousSlugsByLocale).toEqual({ it: ['meccanico-esempio-sa-bassins'] });
    expect(zurich.slug).toBe('meccanico-esempio-sa-zurich');
  });

  it('leaves a job alone when the slug is its active one or already in the history', () => {
    const jobs = [
      job('a', 'zurich'),
      job('b', 'bern', { previousSlugsByLocale: { it: ['meccanico-esempio-sa-basel'] }, previousSlugs: ['meccanico-esempio-sa-basel'] }),
    ];
    const before = structuredClone(jobs);
    const changed = recordServedSlugs(jobs, new Map([
      ['a', { it: ['meccanico-esempio-sa-zurich'], de: ['mechaniker-esempio-sa-zurich'] }],
      ['b', { it: ['meccanico-esempio-sa-basel'] }],
    ]));
    expect(changed.size).toBe(0);
    expect(jobs).toEqual(before);
  });

  it('never takes the address of another active job', () => {
    const jobs = [job('a', 'zurich'), job('b', 'bern')];
    const changed = recordServedSlugs(jobs, new Map([['a', { it: ['meccanico-esempio-sa-bern'] }]]));
    expect(changed.size).toBe(0);
    // The same words in another language are another address.
    expect(recordServedSlugs(jobs, new Map([['a', { fr: ['meccanico-esempio-sa-bern'] }]])).size).toBe(1);
  });

  it('never pushes an old redirect out of a full history', () => {
    const full = Array.from({ length: 20 }, (_, n) => `meccanico-esempio-sa-comune-${n}`);
    const jobs = [job('a', 'zurich', { previousSlugsByLocale: { it: [...full] }, previousSlugs: [...full] })];
    expect(recordServedSlugs(jobs, new Map([['a', { it: ['meccanico-esempio-sa-bassins'] }]])).size).toBe(0);
    expect(jobs[0].previousSlugsByLocale.it).toEqual(full);
  });
});

describe('readServedSlugs', () => {
  it('skips an unreadable locale and refuses values that are not a slug', async () => {
    const lines: string[] = [];
    const served = await readServedSlugs({
      fetchImpl: index({ it: [{ id: 'a', slug: 'meccanico-bassins' }, { id: 'b', slug: '../x' }, { id: '', slug: 'y' }], de: [], fr: [] }),
      recovery: { jobs: { a: { it: 'meccanico-nyon', en: 'mechanic-nyon' } } },
      log: (line: string) => lines.push(line),
    });
    expect([...served]).toEqual([['a', { it: ['meccanico-nyon', 'meccanico-bassins'], en: ['mechanic-nyon'] }]]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('jobs-en-index.json');
  });
});

describe('main', () => {
  let dir = '';
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'served-slugs-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('writes only the slices that changed and keeps their envelope', async () => {
    const write = (name: string, jobs: Job[]) => fs.writeFileSync(path.join(dir, name), JSON.stringify({ assembledAt: 'stamp', jobs }));
    write('uno.json', [job('a', 'zurich')]);
    write('due.json', [job('b', 'bern')]);
    const untouched = fs.readFileSync(path.join(dir, 'due.json'), 'utf8');
    const rows = Object.fromEntries(LOCALES.map((locale) => [locale, [{ id: 'a', slug: 'served-bassins' }, { id: 'gone', slug: 'served-gone' }]]));

    await expect(main({ dir, dryRun: true, fetchImpl: index(rows) })).resolves.toMatchObject({ changed: 1, slices: 1 });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'uno.json'), 'utf8')).jobs[0].previousSlugsByLocale).toBeUndefined();

    await main({ dir, fetchImpl: index(rows) });
    const slice = JSON.parse(fs.readFileSync(path.join(dir, 'uno.json'), 'utf8'));
    expect(slice.assembledAt).toBe('stamp');
    expect(Object.keys(slice.jobs[0].previousSlugsByLocale).sort()).toEqual([...LOCALES].sort());
    expect(fs.readFileSync(path.join(dir, 'due.json'), 'utf8')).toBe(untouched);
    await expect(main({ dir, fetchImpl: index(rows) })).resolves.toMatchObject({ changed: 0, slices: 0 });
  });
});

describe('translate-pending-site.yml', () => {
  it('regenerates no slug when the served ones could not be recorded', () => {
    const workflow = parse(fs.readFileSync('.github/workflows/translate-pending-site.yml', 'utf8'));
    const steps: Job[] = Object.values<Job>(workflow.jobs).flatMap((entry) => entry.steps ?? []);
    const recorded = steps.findIndex((step) => step.run === 'node scripts/record-served-job-slugs.mjs');
    const regenerated = steps.findIndex((step) => step.run === 'node scripts/regenerate-slugs-by-locale.mjs');
    expect(regenerated).toBe(recorded + 1);
    expect(steps[recorded]['continue-on-error']).toBeUndefined();
    expect(steps[regenerated].if).toContain(`steps.${steps[recorded].id}.outcome == 'success'`);
  });
});
