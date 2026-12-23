// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { filterNewForeignClaims, releaseSiblingOwnedRoutes } from '../scripts/lib/crawler-commit-ownership.mjs';
import { loadSourceHostOwnership } from '../scripts/lib/crawler-source-hosts.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import { buildActiveJobBridgePathPlan, planActiveJobCanonAliases } from '../build-plugins/shared/jobCanonBridgePaths';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { jobCanonTarget } from '../infra/cloudflare-worker/locale-router.js';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT_PATH = resolve(ROOT, 'scripts/lib/git-commit-data.sh');
const BASH_BIN = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash'].find(existsSync) ?? 'bash';

function initClonePair() {
  const originDir = mkdtempSync(join(tmpdir(), 'gcd-decontam-origin-'));
  const repoDir = mkdtempSync(join(tmpdir(), 'gcd-decontam-repo-'));
  execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
  execFileSync('git', ['clone', '-q', originDir, repoDir]);
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
  return { originDir, repoDir };
}

function runScript(repoDir: string, sliceFile: string) {
  execFileSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'test commit'], {
    cwd: repoDir,
    env: {
      ...process.env,
      JOBS_SLICE_FILE: sliceFile,
      SKIP_AI_TRANSLATION: '1',
      SLUG_HISTORY_SUMMARY_FILE: join(repoDir, 'no-such-slug-history-summary.txt'),
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      GITHUB_RUN_ID: '',
      GITHUB_REPOSITORY: '',
      GITHUB_OUTPUT: '',
    },
  });
}

function writeSlice(repoDir: string, key: string, jobs: unknown[]) {
  const file = join(repoDir, 'data/jobs/by-crawler', `${key}.json`);
  writeFileSync(file, `${JSON.stringify({ crawlerKey: key, jobs }, null, 2)}\n`);
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

describe('git-commit-data.sh cross-job decontamination preservation', () => {
  it('filters only a route absent from the claimant and uniquely owned elsewhere', () => {
    const root = mkdtempSync(join(tmpdir(), 'gcd-decontam-index-'));
    try {
      const sliceDir = join(root, 'data/jobs/by-crawler');
      mkdirSync(sliceDir, { recursive: true });
      const transferredRoute = 'legacy-role-owner-hash';
      writeFileSync(join(sliceDir, 'owner.json'), JSON.stringify({
        crawlerKey: 'owner',
        jobs: [{ url: 'https://jobs.example.test/owner', canton: 'TI', slug: 'owner-route', previousSlugs: [transferredRoute] }],
      }));
      writeFileSync(join(sliceDir, 'claimant.json'), JSON.stringify({
        crawlerKey: 'claimant',
        jobs: [{ url: 'https://jobs.example.test/claimant', canton: 'TI', slug: 'claimant-route', previousSlugs: [] }],
      }));

      const ownership = loadSourceHostOwnership(root, { urls: true, routes: true });
      const stale = {
        crawlerKey: 'claimant',
        jobs: [{
          url: 'https://jobs.example.test/claimant',
          canton: 'TI',
          slug: 'claimant-route',
          previousSlugs: [transferredRoute],
          previousSlugsByLocale: { it: [transferredRoute] },
        }],
      };
      const remote = {
        crawlerKey: 'claimant',
        jobs: [{ url: 'https://jobs.example.test/claimant', canton: 'TI', slug: 'claimant-route', previousSlugs: [] }],
      };
      const result = filterNewForeignClaims('claimant', stale, stale, ownership, remote);

      expect(result.droppedHistorical).toEqual([{ slug: transferredRoute, owner: 'owner' }]);
      expect(result.payload).toEqual({
        crawlerKey: 'claimant',
        jobs: [{ url: 'https://jobs.example.test/claimant', canton: 'TI', slug: 'claimant-route' }],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps a fleet-proven transfer out of a stale claimant merge', () => {
    const { originDir, repoDir } = initClonePair();
    const otherDir = mkdtempSync(join(tmpdir(), 'gcd-decontam-other-'));
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      const transferredRoute = 'legacy-role-owner-hash';
      writeSlice(repoDir, 'owner', [{
        url: 'https://jobs.example.test/owner',
        canton: 'TI',
        slug: 'owner-current-route',
        previousSlugs: [transferredRoute],
      }]);
      writeSlice(repoDir, 'claimant', [{
        url: 'https://jobs.example.test/claimant',
        canton: 'TI',
        slug: 'claimant-current-route',
        previousSlugs: [transferredRoute],
        previousSlugsByLocale: { it: [transferredRoute] },
      }]);
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'seed duplicate history'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      const otherClone = join(otherDir, 'clone');
      execFileSync('git', ['clone', '-q', originDir, otherClone]);
      execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: otherClone });
      execFileSync('git', ['config', 'user.name', 'Other'], { cwd: otherClone });
      const remoteClaimant = JSON.parse(readFileSync(
        join(otherClone, 'data/jobs/by-crawler/claimant.json'),
        'utf8',
      ));
      remoteClaimant.jobs[0].previousSlugs = [];
      remoteClaimant.jobs[0].previousSlugsByLocale = {};
      writeFileSync(
        join(otherClone, 'data/jobs/by-crawler/claimant.json'),
        `${JSON.stringify(remoteClaimant, null, 2)}\n`,
      );
      execFileSync('git', ['add', '.'], { cwd: otherClone });
      execFileSync('git', ['commit', '-q', '-m', 'decontaminate claimant history'], { cwd: otherClone });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: otherClone });

      // This writer started from the duplicate-history base and changed an
      // unrelated field. It must not re-add the route the remote fleet has
      // already moved to the unique owner.
      const staleClaimant = JSON.parse(readFileSync(
        join(repoDir, 'data/jobs/by-crawler/claimant.json'),
        'utf8',
      ));
      staleClaimant.jobs[0].titleByLocale = { en: 'Stale writer translation' };
      writeFileSync(
        join(repoDir, 'data/jobs/by-crawler/claimant.json'),
        `${JSON.stringify(staleClaimant, null, 2)}\n`,
      );

      runScript(repoDir, 'data/jobs/by-crawler/claimant.json');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const ownerGitPath = relative(repoDir, join(repoDir, 'data/jobs/by-crawler/owner.json'));
      const claimantGitPath = relative(repoDir, join(repoDir, 'data/jobs/by-crawler/claimant.json'));
      const publishedOwner = JSON.parse(execFileSync(
        'git', ['show', `origin/main:${ownerGitPath}`],
        { cwd: repoDir, encoding: 'utf8' },
      ));
      const publishedClaimant = JSON.parse(execFileSync(
        'git', ['show', `origin/main:${claimantGitPath}`],
        { cwd: repoDir, encoding: 'utf8' },
      ));

      expect(publishedOwner.jobs[0].previousSlugs).toContain(transferredRoute);
      expect(publishedClaimant.jobs[0].previousSlugs).not.toContain(transferredRoute);
      expect(publishedClaimant.jobs[0].previousSlugsByLocale).not.toHaveProperty('it');
      expect(publishedClaimant.jobs[0].titleByLocale).toEqual({ en: 'Stale writer translation' });
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('keeps same locale and slug history when the other owner emits a different canton URL', () => {
    const root = mkdtempSync(join(tmpdir(), 'gcd-decontam-cross-canton-'));
    try {
      const sliceDir = join(root, 'data/jobs/by-crawler');
      mkdirSync(sliceDir, { recursive: true });
      const sharedSlug = 'same-locale-slug';
      writeFileSync(join(sliceDir, 'zurich-owner.json'), JSON.stringify({
        jobs: [{
          url: 'https://jobs.example.test/zurich',
          canton: 'ZH',
          slug: 'zurich-current-route',
          previousSlugsByLocale: { it: [sharedSlug] },
        }],
      }));

      const ownership = loadSourceHostOwnership(root, { routes: true });
      const ownerRoute = jobDetailOwnershipRouteClaimsFor({
        canton: 'ZH',
        slug: 'zurich-current-route',
        previousSlugsByLocale: { it: [sharedSlug] },
      }, { expired: false }).find((claim) => claim.locale === 'it' && claim.slug === sharedSlug);
      const claimantRoute = jobDetailOwnershipRouteClaimsFor({
        canton: 'TI',
        slug: 'ticino-current-route',
        previousSlugsByLocale: { it: [sharedSlug] },
      }, { expired: false }).find((claim) => claim.locale === 'it' && claim.slug === sharedSlug);
      expect(ownerRoute?.routeKey).not.toBe(claimantRoute?.routeKey);
      expect(ownership.routeOwners.get(ownerRoute?.routeKey || '')).toEqual(new Set(['zurich-owner']));
      expect(ownership.routeOwners.has(claimantRoute?.routeKey || '')).toBe(false);
      const stale = {
        jobs: [{
          url: 'https://jobs.example.test/ticino',
          canton: 'TI',
          slug: 'ticino-current-route',
          previousSlugsByLocale: { it: [sharedSlug] },
        }],
      };
      const remote = {
        jobs: [{
          url: 'https://jobs.example.test/ticino',
          canton: 'TI',
          slug: 'ticino-current-route',
        }],
      };

      const result = filterNewForeignClaims('ticino-owner', stale, stale, ownership, remote);

      expect(result.droppedHistorical).toEqual([]);
      expect(result.payload.jobs[0].previousSlugsByLocale).toEqual({ it: [sharedSlug] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps history when the apparent foreign owner has no explicit canton', () => {
    const root = mkdtempSync(join(tmpdir(), 'gcd-decontam-unknown-canton-'));
    try {
      const sliceDir = join(root, 'data/jobs/by-crawler');
      mkdirSync(sliceDir, { recursive: true });
      const transferredRoute = 'uncertain-route';
      writeFileSync(join(sliceDir, 'owner.json'), JSON.stringify({
        jobs: [{
          url: 'https://jobs.example.test/owner',
          slug: 'owner-current-route',
          previousSlugsByLocale: { it: [transferredRoute] },
        }],
      }));
      const ownership = loadSourceHostOwnership(root, { routes: true });
      const stale = {
        jobs: [{
          url: 'https://jobs.example.test/claimant',
          canton: 'TI',
          slug: 'claimant-current-route',
          previousSlugsByLocale: { it: [transferredRoute] },
        }],
      };
      const remote = {
        jobs: [{ url: 'https://jobs.example.test/claimant', canton: 'TI', slug: 'claimant-current-route' }],
      };

      const result = filterNewForeignClaims('claimant', stale, stale, ownership, remote);

      expect(result.droppedHistorical).toEqual([]);
      expect(result.payload.jobs[0].previousSlugsByLocale).toEqual({ it: [transferredRoute] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// Issue 22758: a vacancy republished under a second id is collapsed into the
// record already published, which absorbs its routes. When the second id comes
// back as a live posting the crawler hands the routes back, and the commit merge
// used to bank them on the first record again at every crawl.
describe('git-commit-data.sh same-slice route hand-over', () => {
  const COPY_ROUTE = 'verkaufer-in-coop-musterdorf-k3x9q1';
  const FRENCH_ROUTE = 'vente-coop-musterdorf-k3x9q1';
  const LOCALES = ['it', 'en', 'de', 'fr'] as const;
  const everyLocale = (slug: string) => Object.fromEntries(LOCALES.map((locale) => [locale, slug]));

  type Job = Record<string, any>;
  const keeper = (extra: Job = {}): Job => ({
    url: 'https://jobs.example.test/posting/first',
    title: 'Verkäufer:in',
    company: 'Coop',
    canton: 'GR',
    slug: 'verkaufer-in-coop-musterdorf',
    slugByLocale: everyLocale('verkaufer-in-coop-musterdorf'),
    ...extra,
  });
  const absorbed = {
    previousSlugs: ['verkaufer-in-coop-musterdorf-2', COPY_ROUTE, FRENCH_ROUTE],
    previousSlugsByLocale: {
      it: ['verkaufer-in-coop-musterdorf-2', COPY_ROUTE],
      en: [COPY_ROUTE],
      de: [COPY_ROUTE],
      fr: [FRENCH_ROUTE, COPY_ROUTE],
    },
  };
  const handedBack = {
    previousSlugs: ['verkaufer-in-coop-musterdorf-2'],
    previousSlugsByLocale: { it: ['verkaufer-in-coop-musterdorf-2'] },
  };
  const returnedCopy = (extra: Job = {}): Job => ({
    url: 'https://jobs.example.test/posting/second',
    title: 'Verkäufer:in',
    company: 'Coop',
    canton: 'GR',
    slug: COPY_ROUTE,
    slugByLocale: everyLocale(COPY_ROUTE),
    previousSlugs: [FRENCH_ROUTE],
    previousSlugsByLocale: { fr: [FRENCH_ROUTE] },
    ...extra,
  });
  const slice = (...jobs: Job[]) => ({ crawlerKey: 'retail', jobs: structuredClone(jobs) });
  const routesOf = (job: Job) => new Set([
    ...(job.previousSlugs || []),
    ...Object.values(job.previousSlugsByLocale || {}).flat() as string[],
  ]);

  it('publishes the routes only on the posting that owns them', () => {
    const { originDir, repoDir } = initClonePair();
    try {
      mkdirSync(join(repoDir, 'data/jobs/by-crawler'), { recursive: true });
      writeSlice(repoDir, 'retail', [keeper(absorbed)]);
      execFileSync('git', ['add', '.'], { cwd: repoDir });
      execFileSync('git', ['commit', '-q', '-m', 'collapsed copy'], { cwd: repoDir });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: repoDir });

      writeSlice(repoDir, 'retail', [keeper(handedBack), returnedCopy()]);
      runScript(repoDir, 'data/jobs/by-crawler/retail.json');

      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: repoDir });
      const published = JSON.parse(execFileSync(
        'git', ['show', 'origin/main:data/jobs/by-crawler/retail.json'],
        { cwd: repoDir, encoding: 'utf8' },
      ));
      expect(published.jobs).toHaveLength(2);
      expect(routesOf(published.jobs[0])).toEqual(new Set(['verkaufer-in-coop-musterdorf-2']));
      expect(published.jobs[1].slugByLocale).toEqual(everyLocale(COPY_ROUTE));
      expect(routesOf(published.jobs[1])).toEqual(new Set([FRENCH_ROUTE]));
    } finally {
      rmSync(originDir, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('gives the same answer for every order of the postings, and settles', () => {
    const before = slice(keeper(absorbed));
    const local = slice(keeper(handedBack), returnedCopy());
    const union = () => [keeper(absorbed), returnedCopy()];
    const answers = [union(), union().reverse()].map((jobs) => {
      const merged = slice(...jobs);
      releaseSiblingOwnedRoutes(merged, { base: before, remote: before, local });
      expect(releaseSiblingOwnedRoutes(merged, { base: before, remote: before, local })).toEqual([]);
      return Object.fromEntries(merged.jobs.map((job) => [job.url, [...routesOf(job)].sort()]));
    });
    expect(answers[0]).toEqual({
      'https://jobs.example.test/posting/first': ['verkaufer-in-coop-musterdorf-2'],
      'https://jobs.example.test/posting/second': [FRENCH_ROUTE],
    });
    expect(answers[1]).toEqual(answers[0]);
  });

  it('releases a route of another canton only when the writer moved it', () => {
    const local = slice(keeper(handedBack), returnedCopy({ canton: 'VS' }));
    const moved = slice(keeper(absorbed), returnedCopy({ canton: 'VS' }));
    releaseSiblingOwnedRoutes(moved, { base: slice(keeper(absorbed)), remote: slice(keeper(absorbed)), local });
    expect(routesOf(moved.jobs[0])).toEqual(new Set(['verkaufer-in-coop-musterdorf-2']));

    // The writer never had the route on the first posting: nothing shows it
    // decided anything, and the two URLs differ.
    const unknown = slice(keeper(absorbed), returnedCopy({ canton: 'VS' }));
    expect(releaseSiblingOwnedRoutes(unknown, {
      base: slice(keeper(handedBack)), remote: slice(keeper(absorbed)), local,
    })).toEqual([]);
  });

  it('keeps every copy it cannot attribute, and never drops both', () => {
    const before = slice(keeper(absorbed));
    // The other posting does not serve the French address.
    const partial = returnedCopy({ previousSlugs: [], previousSlugsByLocale: {} });
    const missing = slice(keeper(absorbed), partial);
    releaseSiblingOwnedRoutes(missing, { base: before, remote: before, local: slice(keeper(handedBack), partial) });
    expect(routesOf(missing.jobs[0]).has(FRENCH_ROUTE)).toBe(true);

    // Two postings behind one URL: the URL names neither.
    const shared = slice(keeper(absorbed), keeper(handedBack), returnedCopy());
    expect(releaseSiblingOwnedRoutes(shared, {
      base: before, remote: before, local: slice(keeper(handedBack), returnedCopy()),
    })).toEqual([]);

  });

  // Without a canton the other posting has no page and no /job-canon entry:
  // releasing the route would turn a live address into a 404.
  it.each([undefined, 'XX'])('releases nothing to a posting without a known canton (%s)', (canton) => {
    const nowhere = returnedCopy({ canton, location: '', addressLocality: '', postalCode: '' });
    expect(jobDetailOwnershipRouteClaimsFor(nowhere, { expired: false }).every(({ resolved }: Job) => !resolved)).toBe(true);
    const merged = slice(keeper(absorbed), nowhere);
    const before = structuredClone(merged);
    expect(releaseSiblingOwnedRoutes(merged, {
      base: slice(keeper(absorbed)), remote: slice(keeper(absorbed)), local: slice(keeper(handedBack), nowhere),
    })).toEqual([]);
    expect(merged).toEqual(before);
  });

  it('releases nothing to a posting of another employer', () => {
    const release = (first: string, second: string) => {
      const [kept, copy] = [{ company: first }, returnedCopy({ company: second })];
      return releaseSiblingOwnedRoutes(slice(keeper({ ...absorbed, ...kept }), copy), {
        base: slice(keeper({ ...absorbed, ...kept })),
        remote: slice(keeper({ ...absorbed, ...kept })),
        local: slice(keeper({ ...handedBack, ...kept }), copy),
      }).length;
    };
    expect(release('Muster Elektro AG', 'Beispiel Solar AG')).toBe(0);
    expect(release('Muster', 'Muster Pronto')).toBe(0);
    expect(release('Muster', 'MUSTER  Genossenschaft')).toBe(2);
    // Nobody named on either side is no proof of the same employer.
    expect(release('', '')).toBe(0);
    expect(release('Confidential', 'Confidential')).toBe(0);
    expect(release('Non specificato', 'non specificato')).toBe(0);
  });

  // Two writers moved one route in opposite directions. The slice order must
  // not decide who keeps it: the next crawl would rewrite the other answer.
  it.each([
    ['the older posting', { first: 20, second: 40 }, 'second'],
    ['the older posting', { first: 40, second: 20 }, 'first'],
    ['the lower URL when both are as old', { first: 30, second: 30 }, 'first'],
    ['the lower URL when no date is known', {}, 'first'],
  ] as const)('leaves a route moved both ways with %s, in every order', (_rule, age: Job, keeps) => {
    const seen = (name: string) => (age[name] ? { firstSeenAt: daysAgo(age[name]) } : {});
    const holding = { previousSlugs: [FRENCH_ROUTE], previousSlugsByLocale: { fr: [FRENCH_ROUTE] } };
    const without = { previousSlugs: [], previousSlugsByLocale: {} };
    const first = (extra: Job) => keeper({ ...seen('first'), ...extra });
    const second = (extra: Job) => returnedCopy({ ...seen('second'), ...extra });
    for (const order of [(jobs: Job[]) => jobs, (jobs: Job[]) => jobs.reverse()]) {
      const merged = slice(...order([first(holding), second(holding)]));
      releaseSiblingOwnedRoutes(merged, {
        base: slice(first(holding), second(holding)),
        remote: slice(first(without), second(holding)),
        local: slice(first(holding), second(without)),
      });
      expect(merged.jobs.filter((job) => routesOf(job).has(FRENCH_ROUTE)).map((job) => job.url))
        .toEqual([`https://jobs.example.test/posting/${keeps}`]);
    }
  });

  // An address changes canton when the posting that owns its slug sits in
  // another one. The page left behind is answered by the /job-canon redirect.
  it('leaves no address of another canton without an answer', () => {
    const samePath = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
    const answer = (jobs: Job[], { locale, slug, path }: Job) => {
      const plan = buildActiveJobBridgePathPlan(jobs, { winners: {}, reservedHubSlugs: new Set() });
      const bridge = plan.bridgePaths.find((planned) => samePath(planned.path, path));
      if (bridge) return bridge.targetPath;
      const entry: Job = {};
      for (const job of jobs) {
        if (job.slugByLocale[locale] !== slug) continue;
        entry[locale] = buildCanonicalJobDetailPath(locale, job, slug).replace(/\/[^/]+\/?$/, '');
      }
      const alias = planActiveJobCanonAliases(plan, () => undefined).aliases
        .find((planned) => planned.slug === slug && planned.locale === locale);
      if (alias) entry.alias = { [locale]: alias.targetPath };
      return jobCanonTarget(entry, slug, locale);
    };
    const first = keeper(absorbed);
    const second = returnedCopy({ canton: 'VS' });
    const merged = slice(first, second);
    const kept = structuredClone(merged.jobs);
    releaseSiblingOwnedRoutes(merged, {
      base: slice(first), remote: slice(first), local: slice(keeper(handedBack), second),
    });

    const moved = jobDetailOwnershipRouteClaimsFor(first, { expired: false })
      .filter(({ slug }: Job) => [COPY_ROUTE, FRENCH_ROUTE].includes(slug));
    expect(moved).toHaveLength(5);
    for (const claim of moved) {
      const page = (job: Job) => buildCanonicalJobDetailPath(claim.locale, job, job.slugByLocale[claim.locale]);
      expect(samePath(String(answer(kept, claim)), page(first))).toBe(true);
      expect(samePath(String(answer(merged.jobs, claim)), page(second))).toBe(true);
    }
  });
});
