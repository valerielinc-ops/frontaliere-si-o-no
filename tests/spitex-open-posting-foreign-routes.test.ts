// @vitest-environment node
//
// Issue #23573: one open Spitex posting in Untersiggenthal had collected the old
// slugs of closed postings in Adliswil, Kilchberg, Thalwil and Bremgarten. The
// build admits such a bridge when the closed page stands in another canton, so
// `…-spitex-zimmerberg-ag-adliswil` redirected to a job in Aargau.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildActiveJobBridgePathPlan } from '../build-plugins/shared/jobCanonBridgePaths';
import { createPreviousJobAliasOwnership } from '../build-plugins/shared/previousJobAliasOwnership';
import { listSliceFileNames } from '../scripts/lib/crawler-slice-files.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';

const DATA = path.resolve(import.meta.dirname, '..', 'data', 'jobs');

type Row = {
  id?: string;
  canton?: string;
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
const locales = ['it', 'en', 'de', 'fr'] as const;

const previousFor = (row: Row, locale: typeof locales[number]): string[] => [
  ...(row.previousSlugs ?? []),
  ...(row.previousSlugsByLocale?.[locale] ?? []),
];

describe('open Spitex postings and the addresses of closed ones', () => {
  it('does not publish a cross-town bridge over a closed posting route', () => {
    const active = rows(path.join(DATA, 'by-crawler'));
    const archived = rows(path.join(DATA, 'expired', 'by-crawler'));
    const activeAliases = new Set(active.flatMap((row) => [
      ...(row.previousSlugs ?? []),
      ...Object.values(row.previousSlugsByLocale ?? {}).flat(),
    ]));
    const ownership = createPreviousJobAliasOwnership(
      activeAliases,
      undefined,
      new Set(active.flatMap(current)),
      new Set<string>(),
      active,
    );
    const closedBySlug = new Map<string, Row[]>();
    for (const row of archived) {
      for (const slug of current(row)) {
        const records = closedBySlug.get(slug) ?? [];
        records.push(row);
        closedBySlug.set(slug, records);
        ownership.observeArchive(row as never, slug);
      }
    }
    const foreignClosedRouteKeys = new Set<string>();
    for (const job of active) {
      const own = townToken(job.location);
      const currentSlugs = new Set(current(job));
      for (const locale of locales) {
        for (const slug of new Set(previousFor(job, locale))) {
          if (currentSlugs.has(slug)) continue;
          for (const closed of closedBySlug.get(slug) ?? []) {
            const town = townToken(closed.location);
            if (!names(slug, town) || names(slug, own)) continue;
            for (const claim of jobDetailOwnershipRouteClaimsFor(closed, { expired: true })) {
              if (claim.slug === slug && claim.resolved && claim.path
                && ownership.ownsObservedArchive(claim.path, closed)) {
                foreignClosedRouteKeys.add(`${claim.locale}:${claim.slug}`);
              }
            }
          }
        }
      }
    }
    const plan = buildActiveJobBridgePathPlan(active as never, {
      winners: {},
      reservedHubSlugs: new Set(),
      admitPreviousJobAlias: ownership.admitRendered,
      admitsHistoricalAlias: (locale, slug, target) => ownership.admitWorkerDestination(locale, slug, target),
    });
    expect(plan.bridgePaths.filter(({ locale, slug }) => foreignClosedRouteKeys.has(`${locale}:${slug}`))).toEqual([]);
  });
});
