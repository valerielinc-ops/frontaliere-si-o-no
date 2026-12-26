// Archive lane: after a complete build, the next ones leave the unchanged
// expired-job pages to their published copy. What they write plus what they
// keep must be the site a complete build of the same data writes.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkArchiveUnion } from '../scripts/ci/archive-union-check.mjs';
import { chooseArchivePlan, completeLedgers, jobShards, readShard } from '../scripts/ci/expired-archive-plan.mjs';
import { describeRetainedList } from '../scripts/ci/shard-retained.mjs';
import { EXPIRED_ARCHIVE_REVISION, expiredLedgerArtifactName, parseArchiveSignature, parseExpiredArchivePlan } from '../scripts/lib/expired-archive-lane.mjs';
import { JOBS_PAGE_SIZE } from '../build-plugins/seoHubsData';
import { sweep, type Sweep } from './helpers/expiredSweepSite';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-archive-lane-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Built = Awaited<ReturnType<typeof sweep>>;
const hashes = (tree: Record<string, string>) => new Map(Object.entries(tree).map(([file, text]) => [file, createHash('sha256').update(text).digest('hex')]));
const rowsOf = (built: Built, state: string) => fs.readFileSync(built.list, 'utf8').split('\n').filter((line) => line.startsWith(`${state}\t`)).map((line) => line.slice(2));
const footerOf = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8').trimEnd().split('\n').pop()!);
const complete = (options: Sweep = {}) => sweep(root, { ledger: true, ...options, env: { INCREMENTAL_MANIFEST: '1', EXPIRED_ARCHIVE_RUN: '100', ...options.env } });

function shortBuild(reference: Built, plan: object = {}, options: Sweep = {}) {
  const planFile = path.join(root, 'plan.json');
  const scopes = Object.keys(footerOf(reference.manifest).archive.pages);
  fs.writeFileSync(planFile, JSON.stringify({ version: 1, mode: 'reuse', reason: 'test', run: '100', scopes, rewritten: [], ...plan }));
  return sweep(root, {
    previous: reference.file, previousManifest: reference.manifest, ...options,
    env: { INCREMENTAL_MANIFEST: '1', EXPIRED_ARCHIVE_PLAN: planFile, ...options.env },
  });
}

const union = (today: Built, short: Built, reference: Built, sameData = false) => checkArchiveUnion({
  complete: hashes(today.tree), short: hashes(short.tree), published: hashes(reference.tree), retained: new Set(rowsOf(short, 'R')), sameData,
});

describe('archive lane in the jobs SEO build', () => {
  it('with the same data, writes and keeps exactly the complete site', async () => {
    const reference = await complete();
    expect(footerOf(reference.manifest).archive).toMatchObject({ rendered: true, run: '100' });
    const short = await shortBuild(reference);
    const { counts, problems, ok } = union(reference, short, reference, true);
    expect(problems).toEqual(Object.fromEntries(Object.keys(problems).map((name) => [name, []])));
    expect(ok).toBe(true);
    // Every page of the two postings closed long ago; the recent one is listed.
    const aged = Object.keys(reference.tree).filter((file) => /(alfa|bravo)-bern\/index\.html$/.test(file));
    expect(aged.length).toBeGreaterThan(0);
    expect(rowsOf(short, 'R').sort()).toEqual(aged.sort());
    expect(counts).toMatchObject({ kept: aged.length, keptWithOtherText: 0 });
    expect(rowsOf(short, 'W').length).toBeGreaterThan(0);
    expect(rowsOf(short, 'D')).toEqual([]);
    expect(footerOf(short.manifest)).toMatchObject({ retained: describeRetainedList(short.list) });
    // Pages were kept in every section: it vouches for none.
    expect(footerOf(short.manifest).archive).toEqual({ rendered: false, run: '100', sections: {} });
  }, 600_000);

  it('with new data, renders what closed, reopened or changed', async () => {
    const reference = await complete({ names: ['alfa', 'bravo', 'charlie'] });
    // One address of bravo was seen in Google since: that page is indexable again.
    const bravo = Object.keys(reference.tree).find((file) => /de-sachbearbeitung-bravo-bern\/index\.html$/.test(file))!;
    expect(reference.tree[bravo]).toContain('noindex');
    const now: Sweep = { names: ['alfa', 'bravo', 'charlie', 'delta'], open: ['charlie'], impressed: [`/${path.dirname(bravo)}/`] };
    const today = await complete(now);
    const short = await shortBuild(reference, {}, now);
    const { problems, counts } = union(today, short, reference);
    expect(problems).toEqual(Object.fromEntries(Object.keys(problems).map((name) => [name, []])));
    expect(counts.kept).toBeGreaterThan(0);
    const kept = rowsOf(short, 'R').join(' ');
    expect(kept).toMatch(/alfa/);
    expect(kept).not.toMatch(/charlie|delta/);
    expect(rowsOf(short, 'W')).toContain(bravo);
    expect(short.archive).toMatch(/ demand=[1-9]/);
    expect(short.tree[bravo]).not.toContain('noindex');
    // Known to the ledger, so each has a line that says what became of it.
    expect([...rowsOf(short, 'W'), ...rowsOf(short, 'D')].join(' ')).toMatch(/charlie/);
  }, 600_000);

  it('renders everything when it cannot tell what is online', async () => {
    const reference = await complete();
    const full = Object.keys(reference.tree).length;
    const scope = Object.keys(footerOf(reference.manifest).archive.pages)[0];
    const whole = async (short: Promise<Built>, message: RegExp) => {
      const built = await short;
      expect(built.archive).toMatch(message);
      expect(Object.keys(built.tree)).toHaveLength(full);
      return built;
    };
    // This leg alone goes back to a complete one, and does not sign for it.
    const lost = await whole(shortBuild(reference, {}, { previous: path.join(root, 'missing.jsonl') }), /every page is rendered, the ledger cannot be used/);
    expect(footerOf(lost.manifest).archive).not.toHaveProperty('run');
    expect(fs.existsSync(lost.list)).toBe(false);
    await whole(shortBuild(reference, {}, { previousManifest: undefined }), /every page is rendered/);
    const outside = await sweep(root, { env: { INCREMENTAL_MANIFEST: '1' } });
    await whole(shortBuild(reference, {}, { previousManifest: outside.manifest }), /did not use the archive lane/);
    // A section the plan leaves out is rendered whole, and the build says so.
    const { pages } = footerOf(reference.manifest).archive;
    const left = await whole(shortBuild(reference, { scopes: ['de/another-section'] }), /section=[1-9]/);
    expect(footerOf(left.manifest).archive).toEqual({ rendered: false, run: '100', sections: pages });
    // The incremental post-walk looks for every page of the build before in dist.
    const walked = await whole(shortBuild(reference, {}, { env: { POST_WALK_INCREMENTAL: '1' } }), /every page is rendered: POST_WALK_INCREMENTAL=1/);
    expect(fs.existsSync(walked.list)).toBe(false);
    expect(footerOf(walked.manifest).archive).toMatchObject({ rendered: true, pages });
    // An unreadable archive file: its pages would look like dropped ones.
    const torn = await whole(shortBuild(reference, {}, { broken: true }), /part of the archive could not be read/);
    expect(fs.existsSync(torn.list)).toBe(false);
    expect(footerOf(torn.manifest)).not.toHaveProperty('archive');
    // Nor one that is not in the checkout: the postings did not disappear.
    const bare = await shortBuild(reference, {}, { missing: true });
    expect(bare.archive).toMatch(/part of the archive could not be read/);
    expect(fs.existsSync(bare.list)).toBe(false);
    expect(footerOf(bare.manifest)).not.toHaveProperty('archive');
    // One page replaced since: that one is rendered, the others are not.
    const page = Object.keys(reference.tree).find((file) => /alfa-bern\/index\.html$/.test(file) && file.startsWith(`${scope}/`))!;
    const one = await shortBuild(reference, { rewritten: [path.dirname(page)] });
    expect(one.archive).toMatch(/rewritten=1/);
    expect(one.tree).toHaveProperty([page]);
    expect(rowsOf(one, 'W')).toContain(page);
  }, 900_000);
});

it('does not vouch for a section when more postings disappeared than a night explains', async () => {
  const reference = await complete({ names: ['alfa', 'bravo', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'] });
  const short = await shortBuild(reference, { scopes: [] }, { names: ['alfa', 'bravo'] });
  expect(short.archive).toMatch(/left undeclared, their shards will not publish/);
  expect(rowsOf(short, 'R')).toEqual([]);
  expect(footerOf(short.manifest).archive).toEqual({ rendered: false, run: '100', sections: {} });
}, 600_000);

describe('pages the rest of the build depends on', () => {
  const clean = (problems: Record<string, string[]>) => expect(problems).toEqual(Object.fromEntries(Object.keys(problems).map((name) => [name, []])));
  const pageOf = (built: Built, name: string) => Object.keys(built.tree).find((file) => file.endsWith(`/de-sachbearbeitung-${name}-bern/index.html`))!;

  it('renders the pages copied into another language, wherever the registry has them', async () => {
    const site: Sweep = { names: ['alfa', 'xray', 'yankee'], assembled: ['xray', 'yankee'], registryCanton: { yankee: 'TI' } };
    const reference = await complete(site);
    const copies = Object.keys(reference.tree).filter((file) => /^de\/.*\/(en|fr)-sachbearbeitung-(xray|yankee)-bern\//.test(file));
    expect(copies).toHaveLength(4);
    const short = await shortBuild(reference, {}, site);
    clean(union(reference, short, reference, true).problems);
    expect(rowsOf(short, 'W')).toEqual(expect.arrayContaining([pageOf(reference, 'xray'), pageOf(reference, 'yankee')]));
    expect(rowsOf(short, 'R')).toContain(pageOf(reference, 'alfa'));
    expect(short.archive).toMatch(/ needed=[1-9]/);
  }, 600_000);

  it('renders again what the short build before it replaced', async () => {
    const reference = await complete();
    const alfa = pageOf(reference, 'alfa');
    const between = await shortBuild(reference, {}, { edited: ['alfa'] });
    expect(between.tree[alfa]).toContain('Teilzeit');
    // The text is back to what the ledger has; the page online is not.
    const last = await shortBuild(reference, {}, { previousManifest: between.manifest });
    expect(rowsOf(last, 'W')).toContain(alfa);
    expect(rowsOf(last, 'R')).toContain(pageOf(reference, 'bravo'));
    const online = { ...between, tree: { ...reference.tree, ...between.tree } };
    clean(union(reference, last, online, true).problems);
  }, 600_000);

  it('decides again about an address whose owner is gone', async () => {
    // The registry gives alfa the German address of bravo: refused while bravo is there.
    const site: Sweep = { names: ['alfa', 'bravo', 'charlie'], borrowed: { alfa: 'bravo' } };
    const reference = await complete(site);
    expect(reference.tree[pageOf(reference, 'bravo')]).toContain('im Team bravo');
    const now = { ...site, names: ['alfa', 'charlie'] };
    const short = await shortBuild(reference, {}, now);
    // Neither alfa's record nor its row in the registry changed.
    expect(short.archive).toMatch(/ record=0 routes=[1-9]/);
    clean(union(await complete(now), short, reference).problems);
  }, 600_000);

  it('does not fail when the few pages it renders cannot attest the publication', async () => {
    const reference = await complete();
    const now: Sweep = { names: ['alfa', 'bravo', 'charlie'], undescribed: ['charlie'] };
    const short = await shortBuild(reference, {}, now);
    clean(union(await complete(now), short, reference).problems);
    const evidence = JSON.parse(short.tree['assets/expired-archive-evidence-de.json']);
    expect(evidence).toMatchObject({ partial: true, locale: 'de' });
    expect(evidence.entries.length).toBeGreaterThan(0);
  }, 600_000);
});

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
  ['cfHot404BridgePlugin', 'cfHot404BridgePlugin'],
  ['jobCanonRedirectMapPlugin', 'jobCanonRedirectMapPlugin'],
  ['hubDemandLinksPlugin', 'hubDemandLinksPlugin'],
  ['homeNewJobsPlugin', 'homeNewJobsPlugin'],
  ['llmsTxtPlugin', 'llmsTxtPlugin'],
  ['postWalkCoordinatorPlugin', 'postWalkCoordinatorPlugin', { baseUrl: 'https://frontaliereticino.ch' }],
  ['sitemapAliasPlugin', 'sitemapAliasPlugin'],
];

async function restOfBuild(site: string): Promise<void> {
  const seeded = fs.readFileSync('public/sitemap-pages.xml', 'utf8').match(/<url>[\s\S]*?<\/url>/g)!
    .filter((entry) => entry.includes('<loc>https://frontaliereticino.ch/cerca-lavoro-ticino/</loc>'));
  expect(seeded).toHaveLength(1);
  fs.mkdirSync(path.join(site, 'services', 'seo'), { recursive: true });
  fs.copyFileSync('services/seo/seo-pages.ts', path.join(site, 'services', 'seo', 'seo-pages.ts'));
  fs.writeFileSync(path.join(site, 'public', 'sitemap-pages.xml'), `<urlset>${seeded.join('')}</urlset>`);
  for (const [file, name, ...options] of REST_OF_BUILD) {
    const { closeBundle } = (await import(`../build-plugins/${file}.ts`))[name](site, ...options);
    await (closeBundle.handler ?? closeBundle).call({ warn: console.warn });
  }
}

describe('plugins after the jobs one', () => {
  it.each(['it', 'en'] as const)('writes the same %s site whether the archive pages are in dist or only online', async (locale) => {
    // Enough postings for a second page of the Italian full list, which only
    // the kept ones fill. The other languages show them all on the first.
    const names = Array.from({ length: JOBS_PAGE_SIZE / 2 + 10 }, (_, index) => `n${index}`);
    const site: Sweep = { locale, names, then: restOfBuild };
    const reference = await complete(site);
    if (locale === 'it') {
      expect(reference.tree).toHaveProperty(['cerca-lavoro-ticino/tutti/page-2/index.html']);
      expect(reference.tree['cerca-lavoro-ticino/index.html']).toContain('/cerca-lavoro-ticino/tutti/page-2/');
    } else {
      expect(reference.tree['en/find-jobs-ticino/all/index.html']).toContain('/en-sachbearbeitung-n0-bern/');
    }
    const short = await shortBuild(reference, {}, site);
    expect(rowsOf(short, 'R').length).toBeGreaterThan(JOBS_PAGE_SIZE);
    const { problems } = union(reference, short, reference, true);
    expect(problems).toEqual(Object.fromEntries(Object.keys(problems).map((name) => [name, []])));
  }, 900_000);
});

describe('union check', () => {
  it('names every way a short build can differ from a complete one', () => {
    const tree = (files: string) => new Map(files.split(' ').filter(Boolean).map((file) => [file.split(':')[0], file.split(':')[1] ?? '1']));
    const check = (short: string, kept: string[], { complete: all = 'a b c', published = 'a b c', sameData = false } = {}) => {
      const { problems } = checkArchiveUnion({ complete: tree(all), short: tree(short), published: tree(published), retained: new Set(kept), sameData });
      return Object.entries(problems).filter(([, files]) => (files as string[]).length > 0).map(([name]) => name);
    };
    expect(check('a b', ['c'])).toEqual([]);
    expect(check('a b', [])).toEqual(['missing']);
    expect(check('a b c d', [])).toEqual(['extra']);
    expect(check('a:2 b c', [])).toEqual(['different']);
    expect(check('a b c', ['c'])).toEqual(['both']);
    expect(check('a b', ['c'], { published: 'a b' })).toEqual(['unpublished']);
    expect(check('a b', ['c', 'd'], { published: 'a b c d' })).toEqual(['lingering']);
    expect(check('a b', ['c'], { published: 'a b c:2' })).toEqual([]);
    expect(check('a b', ['c'], { published: 'a b c:2', sameData: true })).toEqual(['stale']);
  });
});

describe('choice of the build', () => {
  const HOUR = 3_600_000;
  const noon = Date.UTC(2026, 11, 26, 11);
  const night = Date.UTC(2026, 11, 26, 22);
  const shards = (runs: string[][]) => runs.map((signed, index) => ({ scope: `de/s${index}`, runs: signed, rewritten: signed.length > 0 && index === 0 ? ['a'] : [] }));
  const ledger = (run: string, now: number, hours: number) => ({ run, createdAt: now - hours * HOUR });

  it('uses the ledger that is online on most shards, never one that is not', () => {
    const plan = chooseArchivePlan({ ledgers: [ledger('100', noon, 9)], shards: shards([['100'], ['100', '90'], ['200', '100'], []]), now: noon });
    expect(plan).toMatchObject({ mode: 'reuse', run: '100', scopes: ['de/s0', 'de/s1', 'de/s2'], rewritten: ['de/s0/a'] });
    expect(parseExpiredArchivePlan(JSON.stringify(plan))).toMatchObject({ mode: 'reuse', run: '100' });
    // One shard behind costs the pages of that shard, not the newer ledger.
    const both = [ledger('200', noon, 10), ledger('100', noon, 34)];
    const behind = (late: number) => shards(Array.from({ length: 20 }, (_, index) => (index < late ? ['100'] : ['200', '100'])));
    const ahead = chooseArchivePlan({ ledgers: both, shards: behind(1), now: noon });
    expect(ahead).toMatchObject({ mode: 'reuse', run: '200' });
    expect(ahead.scopes).toHaveLength(19);
    expect(ahead.scopes).not.toContain('de/s0');
    expect(chooseArchivePlan({ ledgers: both, shards: behind(3), now: noon })).toMatchObject({ mode: 'reuse', run: '100' });
    // Its build ended, its publication did not: the one before still serves.
    expect(chooseArchivePlan({ ledgers: [ledger('200', noon, 2), ledger('100', noon, 26)], shards: shards([['100'], ['100'], ['200', '100']]), now: noon }))
      .toMatchObject({ mode: 'reuse', run: '100' });
    expect(chooseArchivePlan({ ledgers: [ledger('200', noon, 2)], shards: shards([['100'], ['100'], ['200', '100']]), now: noon }))
      .toMatchObject({ mode: 'complete', reason: expect.stringContaining('1 shards of 3') });
  });

  it('has a page rendered that a build or the fast lane replaced since', async () => {
    // Open again, published by the fast lane, closed again with the same data:
    // its row in the ledger still matches, but the open page is online.
    const files: Record<string, string> = {
      '.shard-archive-run': '200 100', '.shard-archive-changed': 'b/index.html\n', '.shard-fast-pages': 'a/index.html\nindex.html\nx.json\n',
    };
    const answer = (served: Record<string, string>) => ({
      attempts: 1, fetchImpl: (async (url: string) => {
        const name = url.split('/').pop()!;
        return name in served ? new Response(served[name]) : new Response('', { status: 404 });
      }) as typeof fetch,
    });
    const shard = { repo: 'owner/shard', scope: 'de/s0' };
    const read = await readShard(shard, answer(files));
    expect(read).toEqual({ scope: 'de/s0', runs: ['200', '100'], rewritten: ['b', 'a'] });
    expect(chooseArchivePlan({ ledgers: [ledger('200', noon, 2)], shards: [read], now: noon })).toMatchObject({ mode: 'reuse', rewritten: ['de/s0/a', 'de/s0/b'] });
    expect(await readShard(shard, answer({ '.shard-fast-pages': 'a/index.html\n' }))).toEqual({ scope: 'de/s0', runs: [], rewritten: [] });
  });

  it('renders everything once a night, and when the ledger is old or missing', () => {
    const online = shards([['100'], ['100']]);
    const mode = (now: number, hours: number) => chooseArchivePlan({ ledgers: [ledger('100', now, hours)], shards: online, now }).mode;
    expect([mode(noon, 20), mode(noon, 35), mode(noon, 37)]).toEqual(['reuse', 'reuse', 'complete']);
    expect([mode(night, 15), mode(night, 17)]).toEqual(['reuse', 'complete']);
    expect(chooseArchivePlan({ ledgers: [], shards: online, now: noon })).toMatchObject({ mode: 'complete', reason: 'no ledger of a complete build' });
  });

  it('counts a ledger only with its four languages, from main', () => {
    const artifact = (run: number, branch = 'main', expired = false) => ({ expired, created_at: '2026-12-25T21:00:00Z', workflow_run: { id: run, head_branch: branch } });
    const all = (artifacts: object[]) => completeLedgers([artifacts, artifacts, artifacts, artifacts] as never).map(({ run }: { run: string }) => run);
    expect(all([artifact(1), artifact(2, 'branch'), artifact(3, 'main', true)])).toEqual(['1']);
    expect(completeLedgers([[artifact(1)], [artifact(1)], [artifact(1)], []] as never)).toEqual([]);
    // The name asked for has the revision in it: raised, there is no ledger yet and every page is rendered.
    expect(expiredLedgerArtifactName('de')).toBe(`expired-archive-ledger-r${EXPIRED_ARCHIVE_REVISION}-de`);
    expect(chooseArchivePlan({ ledgers: [], shards: [], now: new Date() } as never)).toMatchObject({ mode: 'complete' });
  });

  it('knows the job shards and reads only a well-formed signature', () => {
    const slugs = JSON.parse(fs.readFileSync(path.resolve('scripts/lib/section-shard-slugs.json'), 'utf8'));
    const known = jobShards(slugs);
    expect(known.length).toBeGreaterThan(90);
    expect(known.filter(({ scope }: { scope: string }) => scope.includes('articol'))).toEqual([]);
    expect([parseArchiveSignature('200 100'), parseArchiveSignature('100'), parseArchiveSignature('x 100'), parseArchiveSignature('3 2 1'), parseArchiveSignature(null)])
      .toEqual([['200', '100'], ['100'], [], [], []]);
  });
});

describe('a run started again', () => {
  it('leaves no ledger under a number that may be online already', () => {
    const choose = (attempt: string) => {
      const [out, output] = ['plan.json', 'github-output'].map((name) => path.join(root, `${attempt}-${name}`));
      // Without a token there is nothing to choose from: a complete build.
      const env = { PATH: process.env.PATH!, GITHUB_OUTPUT: output, GITHUB_RUN_ATTEMPT: attempt };
      const log = execFileSync('node', ['scripts/ci/expired-archive-plan.mjs', `--out=${out}`], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      expect(log).toContain('[expired-archive] complete');
      return fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
    };
    expect(choose('1')).toMatch(/^mode=complete\nrun=\nledger=expired-archive-ledger-r\d+-\n$/);
    expect(choose('2')).toBe('');
  });
});

describe('deploy workflows', () => {
  type Step = { name?: string; id?: string; if?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> };
  const steps = (file: string): Step[] => {
    const { jobs } = yaml.load(fs.readFileSync(path.resolve('.github/workflows', file), 'utf8')) as { jobs: Record<string, { steps?: Step[] }> };
    return Object.values(jobs).flatMap(({ steps: list }) => list ?? []);
  };
  const deploy = steps('deploy.yml');
  const publish = steps('deploy-publish.yml');
  const run = (script: string, env: Record<string, string>) => {
    const output = path.join(root, 'github-env');
    fs.writeFileSync(output, '');
    execFileSync('bash', ['-c', script], { env: { PATH: process.env.PATH!, RUNNER_TEMP: root, GITHUB_ENV: output, GITHUB_OUTPUT: output, ...env } });
    return fs.readFileSync(output, 'utf8');
  };

  it('chooses nothing unless switched on, on main', () => {
    const choice = deploy.find(({ id }) => id === 'archive_lane')!;
    expect(run(choice.run!, { EXPIRED_ARCHIVE_LANE: 'off', GITHUB_REF: 'refs/heads/main' })).toBe('');
    expect(run(choice.run!, { EXPIRED_ARCHIVE_LANE: 'on', GITHUB_REF: 'refs/heads/other' })).toBe('');
    // Without a choice every variable of the lane is empty, and so is every step.
    const build = deploy.find(({ id }) => id === 'build_step')!;
    const lane = Object.entries(build.env!).filter(([name]) => name.startsWith('EXPIRED_ARCHIVE_'));
    expect(lane.map(([name]) => name).sort()).toEqual(['EXPIRED_ARCHIVE_LEDGER', 'EXPIRED_ARCHIVE_LEDGER_PREVIOUS', 'EXPIRED_ARCHIVE_PLAN', 'EXPIRED_ARCHIVE_RUN']);
    for (const [, value] of lane) expect(value).toMatch(/^\$\{\{ needs\.prep\.outputs\.archive_mode == '(?:complete|reuse)' && .+ \|\| '' \}\}$/);
    const uses = deploy.filter((step) => /expired-archive|archive_ledger/.test(JSON.stringify(step.with ?? {})) && !/publication evidence/.test(step.name ?? ''));
    expect(uses.length).toBe(6);
    for (const step of uses) expect(step.if).toMatch(/archive_mode == '|steps\.archive_lane\.outputs\.mode == 'reuse'|steps\.upload-archive-(?:plan|ledger)\.outcome == 'failure'/);
  });

  it('measures a section with its kept pages, and audits the whole site only', () => {
    expect(deploy.find(({ name }) => name === 'Measure section tree layouts for cross-locale preflight')!.run)
      .toContain('--retained ".cache/expired-archive-lists/$SECTION_TREE_METRICS_LOCALE.txt"');
    const inventory = publish.find(({ id }) => id === 'source-artifacts')!.run!;
    const partial = (...names: string[]) => {
      const page = JSON.stringify([{ artifacts: names.map((name) => ({ name, expired: false })) }]);
      return run(`gh() { echo '${page}'; }\n${inventory}`, { GITHUB_REPOSITORY: 'o/r', SOURCE_RUN_ID: '1' });
    };
    expect(partial('jobs-master-1', 'expired-archive-evidence-it-1', 'expired-archive-ledger-r3-it')).toBe('partial_dist=false\n');
    expect(partial('jobs-master-1', 'expired-archive-plan')).toBe('partial_dist=true\n');
    for (const name of ['Dispatch published dist audit', 'Dispatch exact published dist to Cathedral SEO gates']) {
      expect(publish.find((step) => step.name === name)!.if).toContain("needs.resolve-publish-plan.outputs.partial_dist != 'true'");
    }
    // Who writes a baseline, or compares with one, walks back to a whole build.
    for (const file of ['cathedral-seo-gates-check', 'seed-bfs-depth-baseline', 'seed-orphan-pages-baseline', 'seed-text-html-ratio-baseline', 'seed-title-baselines']) {
      const fetch = steps(`${file}.yml`).find((step) => (step as { uses?: string }).uses?.endsWith('/fetch-pages-artifact'))!;
      expect(fetch.with, file).toHaveProperty('whole-site', 'true');
    }
    const weekly = steps('audit-published-dist-full.yml').find(({ id }) => id === 'identity')!.run!;
    expect(weekly).toMatch(/grep -q '\^expired-archive-plan' <<< "\$source_names"; then\n[^\n]+\n\s+continue\n/);
  });

  it('hands the list of kept pages to both publishers only when there is one', () => {
    const it_ = publish.find(({ name }) => name === 'Restore source-side shard inputs')!.run!;
    const other = publish.find(({ name }) => name === 'Extract non-IT source artifact')!.run!;
    for (const [script, dir] of [[it_, 'it-publish-plan'], [other, 'locale-shard-source']]) {
      const block = /if \[ -d "\$RUNNER_TEMP\/[a-z-]+\/expired-archive-lists" \]; then\n[\s\S]*?\nfi/.exec(script.replace(/^ +/gm, ''))![0];
      expect(run(block, {})).toBe('');
      fs.mkdirSync(path.join(root, dir, 'expired-archive-lists'), { recursive: true });
      expect(run(block, {})).toBe(`SHARD_RETAINED_DIR=${root}/${dir}/expired-archive-lists\n`);
    }
    expect(deploy.find(({ name }) => name === 'Pack non-IT locale shard source artifact')!.run).toContain('cp -R .cache/expired-archive-lists "$out/expired-archive-lists"');
    expect(fs.readFileSync(path.resolve('scripts/ci/package-it-publish-source.sh'), 'utf8')).toContain('cp -R .cache/expired-archive-lists "$plan_dir/expired-archive-lists"');
  });
});
