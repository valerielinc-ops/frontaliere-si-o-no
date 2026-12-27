// @vitest-environment node
//
// Issue #23573: one open Spitex posting in Untersiggenthal had collected the old
// slugs of closed postings in Adliswil, Kilchberg, Thalwil and Bremgarten. The
// build admits such a bridge when the closed page stands in another canton, so
// `…-spitex-zimmerberg-ag-adliswil` redirected to a job in Aargau.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { listSliceFileNames } from '../scripts/lib/crawler-slice-files.mjs';

const DATA = path.resolve(import.meta.dirname, '..', 'data', 'jobs');

type Row = {
  id?: string;
  location?: string;
  slug?: string;
  slugByLocale?: Record<string, string>;
  previousSlugs?: string[];
  previousSlugsByLocale?: Record<string, string[]>;
};

const rows = (dir: string): Row[] => listSliceFileNames(dir)
  .filter((name: string) => /^spitex-ch(\.shard-\d+)?\.json$/.test(name))
  .flatMap((name: string) => {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    return Array.isArray(parsed) ? parsed : parsed.jobs;
  });

const current = (row: Row): string[] => [row.slug, ...Object.values(row.slugByLocale ?? {})]
  .filter(Boolean) as string[];

const townToken = (town = ''): string => town.normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const names = (slug: string, town: string): boolean => town !== '' && `-${slug}-`.includes(`-${town}-`);

describe('open Spitex postings and the addresses of closed ones', () => {
  it('does not claim an address a closed posting of another town stands at', () => {
    const closed = new Map<string, string>();
    for (const row of rows(path.join(DATA, 'expired', 'by-crawler'))) {
      for (const slug of current(row)) closed.set(slug, townToken(row.location));
    }
    const claims: string[] = [];
    for (const job of rows(path.join(DATA, 'by-crawler'))) {
      const own = townToken(job.location);
      const active = new Set(current(job));
      const previous = [...(job.previousSlugs ?? []), ...Object.values(job.previousSlugsByLocale ?? {}).flat()];
      for (const slug of new Set(previous)) {
        const town = closed.get(slug);
        if (active.has(slug) || town === undefined) continue;
        if (names(slug, town) && !names(slug, own)) claims.push(`${job.id} ${slug}`);
      }
    }
    expect(claims).toEqual([]);
  });
});
