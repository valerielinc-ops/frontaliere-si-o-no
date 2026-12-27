/**
 * An archive record must not replay onto an open posting the address of a third
 * town (#23573). All fixtures are invented.
 */
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reconcileGhostExpired } from '../scripts/assemble-jobs-dataset.mjs';
import { reconcileExpiredSlugs } from '../scripts/reconcile-job-slugs.mjs';
import { namesTownOfNeither, townAtEndOfAddress } from '../scripts/lib/other-town-addresses.mjs';

const sliceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'other-town-slices-'));
afterAll(() => fs.rmSync(sliceDir, { recursive: true, force: true }));

const POSTING = 'https://careers.example-glass.test/jobs/glazier/7f3c9a2e-5b41-4d8e-9c02-6a1b2c3d4e5f';
const CURRENT = 'vetraio-esempio-vetri-ag';
const OWN_OLD = 'glazier-esempio-vetri-ag-dietikon';
const FOREIGN = 'vetraio-esempio-vetri-ag-interlaken';

type Job = Record<string, any>;

const posting = (patch: Job = {}): Job => ({
  title: 'Vetraio AFC',
  company: 'Esempio Vetri AG',
  location: 'Dietikon',
  canton: 'ZH',
  url: POSTING,
  slug: CURRENT,
  slugByLocale: { it: CURRENT },
  ...patch,
});

const archived = (patch: Job = {}): Job => posting({
  url: undefined,
  sourceIdentity: `url:${POSTING}`,
  expiredAt: '2026-01-10T00:00:00.000Z',
  previousSlugs: [OWN_OLD, FOREIGN],
  previousSlugsByLocale: { it: [OWN_OLD, FOREIGN] },
  ...patch,
});

const oldOf = (job: Job) => new Set<string>([
  ...(job.previousSlugs ?? []),
  ...Object.values(job.previousSlugsByLocale ?? {}).flat() as string[],
]);

describe('the town an address ends with', () => {
  it.each([
    [FOREIGN, 'interlaken'],
    [`${FOREIGN}-ab12cd`, 'interlaken'],
    ['vetraio-esempio-vetri-ag-buchs-ag', 'buchs'],
    ['vetraio-esempio-vetri-ag-2', ''],
  ])('%s → «%s»', (slug, town) => {
    expect(townAtEndOfAddress(slug)).toBe(town);
  });

  it('accepts a town named by a place or by a current address of either record', () => {
    expect(namesTownOfNeither(FOREIGN, posting())).toBe(true);
    expect(namesTownOfNeither(FOREIGN, posting(), posting({ location: 'Interlaken Ost' }))).toBe(false);
    expect(namesTownOfNeither(FOREIGN, posting({ slugByLocale: { it: `${CURRENT}-interlaken` } }))).toBe(false);
    expect(namesTownOfNeither('vetraio-esempio-vetri-ag', posting())).toBe(false);
  });
});

describe('reconcileGhostExpired', () => {
  it('keeps the address of a third town on the archive record', () => {
    const active = posting();
    const record = archived();
    const { cleanedExpired } = reconcileGhostExpired([active], [record], { sliceDir });

    expect(oldOf(active).has(FOREIGN)).toBe(false);
    expect(oldOf(active).has(OWN_OLD)).toBe(true);
    // The record stays, so the address keeps its page.
    expect(cleanedExpired).toEqual([record]);
  });
});

describe('reconcileExpiredSlugs', () => {
  it('leaves the address of a third town, and the entry, in the archive', () => {
    const active = posting({ slug: 'vetraio-rotazione-esempio-vetri-ag', slugByLocale: { it: 'vetraio-rotazione-esempio-vetri-ag' } });
    const record = archived({ previousSlugs: [OWN_OLD, FOREIGN], previousSlugsByLocale: undefined });
    const { updatedExpired } = reconcileExpiredSlugs([active], [record]);

    expect(oldOf(active).has(FOREIGN)).toBe(false);
    expect(updatedExpired).toEqual([record]);
  });
});

describe('namesTownOfNeither on towns that share a word or a name', () => {
  const at = (location: string, canton: string) => ({ location, canton, slug: 'verkauf-beispiel-ag' });

  it('does not take one «Bad …» town for another', () => {
    expect(namesTownOfNeither('verkauf-beispiel-ag-bad-zurzach', at('Bad Ragaz', 'SG'))).toBe(true);
    expect(namesTownOfNeither('verkauf-beispiel-ag-bad-ragaz', at('Bad Ragaz', 'SG'))).toBe(false);
  });

  it('tells apart two towns of the same name by the canton in the address', () => {
    expect(namesTownOfNeither('verkauf-beispiel-ag-buchs-ag', at('Buchs', 'SG'))).toBe(true);
    expect(namesTownOfNeither('verkauf-beispiel-ag-buchs-sg', at('Buchs', 'SG'))).toBe(false);
  });

  it('still reads a longer spelling of the same town', () => {
    expect(namesTownOfNeither('verkauf-beispiel-ag-bern', at('Bern Bümpliz', 'BE'))).toBe(false);
    expect(namesTownOfNeither('verkauf-beispiel-ag-st-gallen', at('Sankt Gallen und Umgebung', 'SG'))).toBe(false);
  });
});

describe('a saint town written in full', () => {
  it.each([
    ['verkauf-beispiel-ag-sankt-gallen', 'sankt-gallen'],
    ['verkauf-beispiel-ag-st-gallen', 'st-gallen'],
    ['verkauf-beispiel-ag-saint-imier', 'saint-imier'],
    ['verkauf-beispiel-ag-saint-moritz', 'saint-moritz'],
    ['verkauf-beispiel-ag-sankt-margrethen-sg', 'sankt-margrethen'],
  ])('%s → «%s»', (slug, town) => {
    expect(townAtEndOfAddress(slug)).toBe(town);
  });

  it('compares it with the short spelling of the same town', () => {
    const inGallen = { location: 'St. Gallen', canton: 'SG', slug: 'verkauf-beispiel-ag' };
    expect(namesTownOfNeither('verkauf-beispiel-ag-sankt-gallen', inGallen)).toBe(false);
    expect(namesTownOfNeither('verkauf-beispiel-ag-sankt-gallen', posting())).toBe(true);
    expect(namesTownOfNeither('verkauf-beispiel-ag-saint-imier', { location: 'Saint-Imier', canton: 'BE' })).toBe(false);
  });
});
