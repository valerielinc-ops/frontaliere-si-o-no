// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { archiveRemovedJobsToSlice, readExpiredSlice, releasePublishedFromArchive } from '../scripts/lib/expired-jobs-archive.mjs';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const archiveWith = (rows: object[]) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-published-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'beispiel.json'), JSON.stringify(rows));
  return dir;
};
const slugs = (suffix: string) => ({
  it: `vendita-beispiel-berna-${suffix}`,
  en: `sales-beispiel-bern-${suffix}`,
  de: `verkauf-beispiel-bern-${suffix}`,
  fr: `vente-beispiel-berne-${suffix}`,
});
const job = (suffix: string) => ({
  id: `company-${suffix}`,
  slug: slugs(suffix).it,
  slugByLocale: slugs(suffix),
  title: 'Verkauf 40%',
  company: 'Beispiel',
  companyKey: 'beispiel',
  location: 'Bern',
  canton: 'BE',
  url: `https://jobs.beispiel.ch/offene-stellen/${suffix}`,
});

describe('expired archive and ads that are still published', () => {
  it('gives a record without an id the one of the posting it stands for', () => {
    const closed = job('a1');
    const dir = archiveWith([]);
    archiveRemovedJobsToSlice([closed], 'beispiel', { dir });
    // The same posting as an older run left it: another address, no id.
    const [{ id: _id, ...legacy }] = readExpiredSlice('beispiel', { dir });
    const before = { de: 'alt-verkauf-a1', it: 'alt-vendita-a1', en: 'alt-sales-a1', fr: 'alt-vente-a1' };
    fs.writeFileSync(path.join(dir, 'beispiel.json'), JSON.stringify([{ ...legacy, slug: before.it, slugByLocale: before }]));
    archiveRemovedJobsToSlice([closed], 'beispiel', { dir });
    expect(readExpiredSlice('beispiel', { dir }).map((row: { id?: string }) => row.id)).toEqual(['company-a1']);
  });

  it('folds the record of a published ad back into it, keeping every address', () => {
    const published = job('b2') as ReturnType<typeof job> & { previousSlugsByLocale?: Record<string, string[]> };
    const old = { ...job('b2'), id: undefined, slugByLocale: { ...slugs('b2'), de: 'alter-verkauf-beispiel-b2' }, expiredAt: '2020-01-01T00:00:00.000Z' };
    delete (old as { canton?: string }).canton;
    const other = { ...job('c3'), expiredAt: '2020-01-01T00:00:00.000Z' };
    const dir = archiveWith([old, other]);
    const release = releasePublishedFromArchive([published], 'beispiel', { dir });
    expect(release.released).toBe(1);
    expect(readExpiredSlice('beispiel', { dir })).toHaveLength(2);
    release.commit();
    expect(readExpiredSlice('beispiel', { dir }).map((row: { id?: string }) => row.id)).toEqual(['company-c3']);
    expect(published.previousSlugsByLocale?.de).toContain('alter-verkauf-beispiel-b2');
    expect(published.slugByLocale).toEqual(slugs('b2'));
  });
});
