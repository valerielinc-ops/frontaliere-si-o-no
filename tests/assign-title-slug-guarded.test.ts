/**
 * The per-source writers that derive `slugByLocale[locale]` from the current
 * title go through `assignTitleSlugGuarded` (published-slug stability): a slug
 * already served stays, an empty or never-served one can be assigned, and a
 * replaced slug always lands in `previousSlugsByLocale`. Fixtures are
 * synthetic; the served-URL ledger is a temp file.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath.ts';
import { assignTitleSlugGuarded } from '../scripts/lib/dedicated-crawler-common.mjs';
import { normalizeSupsiRow } from '../scripts/update-supsi-jobs.mjs';

const COMPANY = 'Synthetic Employer';
const LOCATION = 'Sampletown';
const SERVED = 'synthetic-role-synthetic-employer-sampletown';
const NEXT = 'synthetic-support-specialist-synthetic-employer-sampletown';

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: 'synthetic-job-0001',
    slug: SERVED,
    slugByLocale: { it: SERVED, en: SERVED },
    company: COMPANY,
    location: LOCATION,
    addressLocality: LOCATION,
    canton: 'TI',
    ...overrides,
  };
}

const tmpFiles: string[] = [];
const previousLedger = process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
let seq = 0;
afterEach(() => {
  for (const f of tmpFiles.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  if (previousLedger === undefined) delete process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
  else process.env.URL_FIRST_SEEN_PATH_OVERRIDE = previousLedger;
});

function useLedger(entries: Record<string, string>) {
  const file = path.join(os.tmpdir(), `assign-title-slug-ledger-${process.pid}-${seq++}.json`);
  fs.writeFileSync(file, JSON.stringify(entries), 'utf8');
  tmpFiles.push(file);
  process.env.URL_FIRST_SEEN_PATH_OVERRIDE = file;
}

function servedPath(locale: string, j: object, slug: string) {
  return buildCanonicalJobDetailPath(locale, j, slug).replace(/\/$/, '');
}

const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('assignTitleSlugGuarded', () => {
  it('keeps a served slug when the title-derived slug differs', () => {
    const j = job();
    useLedger({ [servedPath('it', j, SERVED)]: day(60) });
    expect(assignTitleSlugGuarded(j, 'it', NEXT)).toBe(false);
    expect(j.slugByLocale.it).toBe(SERVED);
    expect((j as any).previousSlugsByLocale).toBeUndefined();
  });

  it('assigns a never-served slug and journals the replaced one', () => {
    const j = job();
    useLedger({ [servedPath('it', j, 'some-other-synthetic-slug')]: day(60) });
    expect(assignTitleSlugGuarded(j, 'it', NEXT)).toBe(true);
    expect(j.slugByLocale.it).toBe(NEXT);
    expect((j as any).previousSlugsByLocale.it).toEqual([SERVED]);
    expect((j as any).previousSlugs).toContain(SERVED);
  });

  it('assigns into an empty or missing slot without journaling anything', () => {
    const j = job({ slugByLocale: { it: '' } });
    useLedger({ [servedPath('it', j, SERVED)]: day(60) });
    expect(assignTitleSlugGuarded(j, 'it', NEXT)).toBe(true);
    expect(assignTitleSlugGuarded(j, 'fr', NEXT)).toBe(true);
    expect(j.slugByLocale).toMatchObject({ it: NEXT, fr: NEXT });
    expect((j as any).previousSlugsByLocale).toBeUndefined();
  });

  it('replaces a served slug that lost the employer and location, journaling it', () => {
    const legacy = 'synthetic-role-only';
    const j = job({ slug: legacy, slugByLocale: { it: legacy } });
    useLedger({ [servedPath('it', j, legacy)]: day(60) });
    expect(assignTitleSlugGuarded(j, 'it', NEXT)).toBe(true);
    expect((j as any).previousSlugsByLocale.it).toEqual([legacy]);
  });

  it('does nothing for an identical or empty candidate', () => {
    const j = job();
    useLedger({});
    expect(assignTitleSlugGuarded(j, 'it', SERVED)).toBe(false);
    expect(assignTitleSlugGuarded(j, 'it', '  ')).toBe(false);
    expect(j.slugByLocale.it).toBe(SERVED);
  });

  it('is keyed by locale: a slug served only in it does not protect en', () => {
    const j = job();
    useLedger({ [servedPath('it', j, SERVED)]: day(60) });
    expect(assignTitleSlugGuarded(j, 'en', NEXT)).toBe(true);
    expect(j.slugByLocale).toMatchObject({ it: SERVED, en: NEXT });
  });
});

describe('SUPSI normalizeSupsiRow', () => {
  const served = 'synthetic-role-supsi-sampletown';
  const row = (title: string) => ({
    url: 'https://example.invalid/supsi/0001',
    title,
    description: 'Synthetic description for a synthetic role.',
    location: 'Sampletown',
    canton: 'TI',
    slug: served,
    slugByLocale: { it: served, en: served, de: served, fr: served },
    titleByLocale: { it: title, en: title, de: title, fr: title },
  });

  it('keeps the served slug after a title rewrite and never-served one is replaced with a journal', () => {
    const probe = { company: 'SUPSI', location: 'Sampletown', canton: 'TI' };
    useLedger({ [servedPath('it', probe, served)]: day(40) });
    const kept = normalizeSupsiRow(row('Totally different synthetic position name'));
    expect(kept.slugByLocale.it).toBe(served);

    useLedger({});
    const moved = normalizeSupsiRow(row('Totally different synthetic position name')) as any;
    expect(moved.slugByLocale.it).not.toBe(served);
    expect(moved.previousSlugsByLocale.it).toContain(served);
  });
});
