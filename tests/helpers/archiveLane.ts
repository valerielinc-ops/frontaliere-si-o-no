// Builds of the archive lane over the made-up site: a complete one, then short
// ones that leave the unchanged expired-job pages to their published copy.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect } from 'vitest';

import { collectPageFacts } from '../../scripts/ci/archive-page-facts.mjs';
import { checkArchiveUnion } from '../../scripts/ci/archive-union-check.mjs';
import { sweep, type Sweep } from './expiredSweepSite';

export type { Sweep };
export type Built = Awaited<ReturnType<typeof sweep>>;
const hashes = (tree: Record<string, string>) => new Map(Object.entries(tree).map(([file, text]) => [file, createHash('sha256').update(text).digest('hex')]));
export const rowsOf = (built: Built, state: string) => fs.readFileSync(built.list, 'utf8').split('\n').filter((line) => line.startsWith(`${state}\t`)).map((line) => line.slice(2));
export const footerOf = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8').trimEnd().split('\n').pop()!);

let root: string;
export const laneRoot = () => root;
/** A folder per test, emptied after it. */
export function useLaneRoot(): void {
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-archive-lane-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); }, 60_000);
}

export const complete = (options: Sweep = {}) => sweep(root, { ledger: true, lean: true, ...options, env: { INCREMENTAL_MANIFEST: '1', EXPIRED_ARCHIVE_RUN: '100', ...options.env } });

export function shortBuild(reference: Built, plan: object = {}, options: Sweep = {}) {
  const planFile = path.join(root, 'plan.json');
  const scopes = Object.keys(footerOf(reference.manifest).archive.pages);
  fs.writeFileSync(planFile, JSON.stringify({ version: 1, mode: 'reuse', reason: 'test', run: '100', scopes, rewritten: [], ...plan }));
  return sweep(root, {
    previous: reference.file, previousManifest: reference.manifest, lean: true, ...options,
    env: { INCREMENTAL_MANIFEST: '1', EXPIRED_ARCHIVE_PLAN: planFile, ...options.env },
  });
}

export const union = (today: Built, short: Built, reference: Built, sameData = false) => checkArchiveUnion({
  complete: hashes(today.tree), short: hashes(short.tree), published: hashes(reference.tree), retained: new Set(rowsOf(short, 'R')), sameData,
  completeFacts: collectPageFacts(Object.entries(today.tree)), publishedFacts: collectPageFacts(Object.entries(reference.tree)),
});
export const clean = (problems: Record<string, string[]>) => expect(problems).toEqual(Object.fromEntries(Object.keys(problems).map((name) => [name, []])));

// Everything below the jobs plugin sees a dist without the kept pages. In the
// order of vite.config.ts, those that list, link, copy or bridge job pages.
const REST_OF_BUILD: Array<[file: string, plugin: string, ...options: unknown[]]> = [
  ['jobRecencyPagesPlugin', 'jobRecencyPagesPlugin'],
  ['expiredArchiveIndexPlugin', 'expiredArchiveIndexPlugin'],
  ['jobSectorPagesPlugin', 'jobSectorPagesPlugin'],
  ['staticPagesPlugin', 'staticPagesPlugin'],
  ['relatedSearchClustersPlugin', 'relatedSearchClustersPlugin'],
  ['legacyRedirectsPlugin', 'legacyRedirectsPlugin'],
  ['cantonOrphanRedirectsPlugin', 'cantonOrphanRedirectsPlugin'],
  ['jobOrphanBridgePlugin', 'jobOrphanBridgePlugin'],
  ['locationHubBridgePlugin', 'locationHubBridgePlugin'],
  ['companyHubBridgePlugin', 'companyHubBridgePlugin'],
  ['legacyAliasPlugin', 'legacyAliasPlugin'],
  ['cfHot404BridgePlugin', 'cfHot404BridgePlugin', { legacyClusterPaths: ['/cerca-lavoro-ticino/infermiere-lugano', '/en/find-jobs-ticino/nurse-lugano'] }],
  ['jobCanonRedirectMapPlugin', 'jobCanonRedirectMapPlugin'],
  ['hubDemandLinksPlugin', 'hubDemandLinksPlugin'],
  ['homeNewJobsPlugin', 'homeNewJobsPlugin'],
  ['llmsTxtPlugin', 'llmsTxtPlugin'],
  ['postWalkCoordinatorPlugin', 'postWalkCoordinatorPlugin', { baseUrl: 'https://frontaliereticino.ch' }],
  ['sitemapAliasPlugin', 'sitemapAliasPlugin'],
];

export async function restOfBuild(site: string): Promise<void> {
  const seeded = fs.readFileSync('public/sitemap-pages.xml', 'utf8').match(/<url>[\s\S]*?<\/url>/g)!
    .filter((entry) => entry.includes('<loc>https://frontaliereticino.ch/cerca-lavoro-ticino/</loc>'));
  expect(seeded).toHaveLength(1);
  fs.mkdirSync(path.join(site, 'services', 'seo'), { recursive: true });
  fs.copyFileSync('services/seo/seo-pages.ts', path.join(site, 'services', 'seo', 'seo-pages.ts'));
  fs.writeFileSync(path.join(site, 'public', 'sitemap-pages.xml'), `<urlset>${seeded.join('')}</urlset>`);
  // The last one waits for the fuel pages, which this site does not have.
  (await import('../../build-plugins/shared/buildSignals')).resolveFuelDailyPagesFlushed();
  for (const [file, name, ...options] of REST_OF_BUILD) {
    const { configResolved, closeBundle } = (await import(`../../build-plugins/${file}.ts`))[name](site, ...options);
    // Where a plugin without the site argument learns its folder: without it, it writes in the dist of the repo.
    configResolved?.({ root: site, build: { outDir: 'dist' } });
    await (closeBundle.handler ?? closeBundle).call({ warn: console.warn });
  }
  const { enumerateCantonOrphanRedirects } = await import('../../build-plugins/cantonOrphanRedirectsPlugin');
  const redirects = enumerateCantonOrphanRedirects().map(({ from }) => path.join(site, 'dist', from, 'index.html'));
  expect(redirects.length).toBeGreaterThan(0);
  expect(redirects.filter((file) => !fs.existsSync(file)), 'the canton redirects are in this site, not in the repo').toEqual([]);
}
