import { compactExpiredArchiveRowForCrossLocale } from '../build-plugins/shared/expiredArchiveRetention';
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ExpiredArchiveOwnerIndex, ExpiredSliceOverflow, HistoricalArchivePayloads } from '../build-plugins/shared/expiredSliceOverflow';
import type { ExpiredArchiveRecordWithIdentity } from '../build-plugins/shared/expiredArchiveOwner';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { expiredArchiveRouteSweepTasks } from '../build-plugins/shared/expiredArchiveRoute';
import { planExpiredSweepTasks } from '../build-plugins/jobsSeoPagesPlugin';

describe('expired slice overflow', () => {
  it('streams each crawler slice instead of materializing its JSON array', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const sliceReader = source.slice(source.indexOf('function* expiredSliceJobs()'), source.indexOf('const sliceAugmented'));
    expect(sliceReader).toMatch(/for\s*\(const sliceFile of listJobsSeoExpiredSliceFiles\(expiredSlicesDir\)\)/);
    const sliceIterator = String.raw`iterateJsonArrayFile\(np\.resolve\(expiredSlicesDir, sliceFile\)\)`;
    // A row filter needs its own loop. Both forms consume the file iterator directly.
    expect(sliceReader).toMatch(new RegExp(
      String.raw`^[ 	]*(?:yield\*\s*${sliceIterator}|for\s*\(const (\w+) of ${sliceIterator}\)\s*\{[^{}]*\byield\s+\1\b)`,
      'm',
    ));
    expect(sliceReader).not.toMatch(/\b(?:readFileSync|readFile)\s*\(/);
  });
  it('wires overflow into both native consumers and closes it on build failure', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    expect(source).toContain('expiredArchiveOwners.add(includeOffensiveRedirectTargets(expiredSliceJobs()), SLICE_AUGMENT_CAP, _jobRecency, isTrackedSlug, observeArchive)');
    expect(source).toContain('const isTrackedSlug = (slug: string): boolean => Object.prototype.hasOwnProperty.call(tracking, slug)');
    expect(source).not.toContain('new Set(Object.keys(tracking))');
    expect(source).toContain('expiredBySlug.get(slug) ?? archiveOverflow.get(slug)');
    expect(source).toContain('new Set(expiredArchiveOwners.keys())');
    expect(source).toContain('expiredArchiveOwners.pathScopedRoutes(slug)');
    expect(source).toContain('expiredArchiveRouteSweepTasks(slug,');
    const consumer = source.slice(source.indexOf('const sweepTask = expiredSweepTasks[expiredSlugIndex];'));
    expect(consumer).toContain('const expiredRouteOwner = sweepTask.owner ?? archiveOverflow.get(slug);');
    expect(source).toContain('const routeAwarePaths = sweepTask.routePaths ? { ...sweepTask.routePaths } : { ...trackedPaths };');
    expect(source).toContain('const ejData = expiredRouteOwner;');
    expect(source).toContain('const relPath = paths[locale];');
    expect(source).toContain('if (expiredArchiveOwners.hasRouteClaim(path)) return expiredArchiveOwners.matchesRoute(job, path);');
    expect(source).toContain('&& !expiredArchiveRouteReplacesRegistry(locale, slug, relPath, tracking, nativeJobPrefixByLocaleAndSlug, archiveRoute)');
    expect(source).toContain('archiveOwnedRoutePath({ locale: routeLocale, slug, path: routePath, archive: ejData');
    expect(source).toContain('if (!sweepTask.pathScoped');
    expect(source).toContain('if (expiredArchiveOwners.pathScopedRoutes(slug).length > 0) expiredSlugs.push(slug);');
    expect(source).toContain('expiredRouteOwnedByAnotherArchive(demandLocale, demandPath, ejData)');
    const recency = source.slice(source.indexOf('const _expiredSlugRecency ='), source.indexOf('expiredSlugs.sort('));
    expect(recency).toContain('expiredSliceOverflow?.recency(s)');
    expect(recency).not.toContain('expiredSliceOverflow.get(');
    expect(source).toMatch(/finally\s*\{\s*try\s*\{\s*\/\/[^\n]*\n\s*expiredSliceOverflow\?\.close\(\);/);
    expect(source).not.toContain('sliceAugmentCapped');
  });
  it('plans ordinary archive tasks without reading spilled payloads', () => {
    const resident = {
      slug: 'resident-lugano', title: 'Resident role', location: 'Lugano', canton: 'TI',
      previousSlugsByLocale: { it: ['resident-legacy-lugano'] },
    };
    const spilled = {
      slug: 'spilled-lugano', title: 'Long-tail role', location: 'Lugano', canton: 'TI',
      previousSlugsByLocale: { it: ['spilled-legacy-lugano'] },
      description: 'Original long-tail vacancy.',
    };
    const second = { slug: 'second-lugano', title: 'Second long-tail role', location: 'Lugano', canton: 'TI' };
    const exactSlug = 'role-example-buchs';
    const exact = {
      slug: exactSlug, title: 'Role in Buchs', location: 'Buchs', canton: 'AG',
      routeOwners: [{ locale: 'it', slug: exactSlug, path: buildCanonicalJobDetailPath('it', 'TI', exactSlug), canton: 'TI' }],
    };
    const blocked = 'unverified-lugano';
    const orphan = 'orphan-lugano';
    const orderedSlugs = [spilled.slug, resident.slug, exactSlug, second.slug, 'spilled-legacy-lugano', 'resident-legacy-lugano', blocked, orphan];
    const primary = new Map<string, ExpiredArchiveRecordWithIdentity>();
    const overflow = new ExpiredSliceOverflow<ExpiredArchiveRecordWithIdentity>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, () => true);
    try {
      owners.add([resident, exact], Infinity, () => 1);
      owners.add([spilled, second, { slug: blocked }], 0, () => 2);
      const read = vi.spyOn(fs, 'readSync');
      const tasks = planExpiredSweepTasks(orderedSlugs, primary, overflow, owners);
      expect(read).not.toHaveBeenCalled();
      expect(tasks.map(({ slug }) => slug)).toEqual([
        spilled.slug, resident.slug, exactSlug, exactSlug, second.slug,
        'spilled-legacy-lugano', 'resident-legacy-lugano', blocked, orphan,
      ]);
      expect(tasks[1].owner).toBe(resident);
      expect(tasks[6].owner).toBe(resident);
      const exactTasks = tasks.filter(({ pathScoped }) => pathScoped);
      for (const { owner, routePaths } of exactTasks) {
        expect(owner).toBe(exact);
        expect(owners.matchesRoute(exact, routePaths?.it ?? '')).toBe(true);
      }
      expect(exactTasks.map(({ routePaths }) => routePaths?.it).sort()).toEqual(
        ['AG', 'TI'].map((canton) => buildCanonicalJobDetailPath('it', canton, exactSlug).replace(/\/+$/, '')).sort(),
      );
      expect(tasks.find(({ slug }) => slug === blocked)?.blocked).toBe(true);
      expect(tasks.find(({ slug }) => slug === orphan)?.blocked).toBe(false);
      for (const [slug, payload] of [[spilled.slug, spilled], [second.slug, second], ['spilled-legacy-lugano', spilled]] as const) {
        const task = tasks.find((candidate) => candidate.slug === slug);
        expect(task).toMatchObject({ owner: undefined, pathScoped: false, blocked: false });
        const loaded = overflow.get(slug);
        expect(loaded).toEqual(payload);
        expect(loaded && owners.matches(loaded, slug)).toBe(true);
        overflow.delete(slug);
      }
      expect(read).toHaveBeenCalledTimes(3);
      expect(overflow.size).toBe(0);
    } finally { vi.restoreAllMocks(); overflow.close(); }
  });

  it('releases in-memory and slice-backed aliases after their last tracked reader', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const aliasesByRow = source.indexOf('const progressiveExpiredAliasesByRow =');
    const readersByRow = source.indexOf('const progressiveExpiredReadersByRow =', aliasesByRow);
    const lastReaderRelease = source.indexOf(
      'if (remainingReaders <= 0) releaseExpiredSweepArchiveRow(archiveRow);',
      readersByRow,
    );
    const edgeSkipRelease = source.indexOf(
      'releaseExpiredSweepSlug(slug, expiredSlugIndex, expiredRouteOwner, sweepTask);',
      lastReaderRelease,
    );
    const normalRelease = source.indexOf(
      'releaseExpiredSweepSlug(slug, expiredSlugIndex, expiredRouteOwner, sweepTask);',
      edgeSkipRelease + 1,
    );
    const crossLocalePass = source.indexOf('/* ── Cross-locale reconciliation for expired jobs');

    expect(aliasesByRow).toBeGreaterThan(-1);
    expect(readersByRow).toBeGreaterThan(aliasesByRow);
    expect(source).toContain('expiredBySlug.delete(alias)');
    expect(source).toContain('const row = task.owner;');
    const release = source.slice(source.indexOf('const releaseExpiredSweepSlug ='), lastReaderRelease);
    expect(release).toContain('const archiveRow = task.owner;\n  task.owner = undefined;');
    expect(release.indexOf('retainUnclaimedArchiveRoutes(slug, owner, task.routePaths)'))
      .toBeLessThan(release.indexOf('archiveOverflow.delete(slug)'));
    expect(lastReaderRelease).toBeGreaterThan(readersByRow);
    expect(edgeSkipRelease).toBeGreaterThan(lastReaderRelease);
    expect(normalRelease).toBeGreaterThan(edgeSkipRelease);
    expect(normalRelease).toBeLessThan(crossLocalePass);
  });
  it.each([0, 1])('lets a late exact route replace a newer alias across tiers (RAM cap %s)', (cap) => {
    const slug = 'original-zurich';
    const alias = { slug: 'replacement-zurich', title: 'Recent unrelated posting', location: 'Zürich', canton: 'ZH', previousSlugs: [slug] };
    const exact = { slug, title: 'Original posting', location: 'Zürich', canton: 'ZH' };
    const primary = new Map<string, typeof exact>();
    const overflow = new ExpiredSliceOverflow<typeof exact>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
    try {
      expect(owners.add([alias], cap, () => 99)).toBe(cap);
      expect((primary.get(slug) ?? overflow.get(slug))?.title).toBe(alias.title);
      owners.add([exact], cap, () => 1);
      expect(primary.get(slug) ?? overflow.get(slug)).toEqual(exact);
      expect(owners.matches(alias, slug)).toBe(false);
      expect(owners.exactClaimStats()).toEqual({ claims: 1, resolved: 1, payloadMissing: 0, ambiguous: 0, unverified: 0 });
    } finally { overflow.close(); }
  });

  it('does not disclose a historical payload when aliases collide or the exact city conflicts', () => {
    const slug = 'care-lugano';
    const alias = { slug: 'other-care-lugano', title: 'First posting', location: 'Lugano', canton: 'TI', previousSlugs: [slug] };
    const primary = new Map<string, typeof alias>();
    const overflow = new ExpiredSliceOverflow<typeof alias>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
    try {
      owners.add([alias], Infinity, () => 1);
      owners.add([{ ...alias, title: 'Second posting' }], 0, () => 2);
      expect(owners.hasClaim(slug)).toBe(true);
      expect(primary.get(slug) ?? overflow.get(slug)).toBeUndefined();
      owners.add([{ ...alias, slug, location: 'Bellinzona', title: 'Discordant exact posting' }], 0, () => 3);
      expect(primary.get(slug) ?? overflow.get(slug)).toBeUndefined();
    } finally { overflow.close(); }
  });

  it('accounts for resolved, ambiguous, unverifiable and missing exact claims without reading the spill', () => {
    const record = (slug: string, title = 'Archived role', location = 'Lugano') => ({ slug, title, location, canton: 'TI' });
    const primary = new Map<string, ReturnType<typeof record> & { previousSlugs?: string[] }>();
    const overflow = new ExpiredSliceOverflow<ReturnType<typeof record> & { previousSlugs?: string[] }>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (slug) => slug !== 'unrequested-lugano');
    try {
      owners.add([
        record('resolved-lugano'),
        record('spilled-lugano'),
        record('missing-lugano'),
        record('shared-lugano', 'First posting'),
        record('shared-lugano', 'Different posting'),
        record('invalid-lugano', 'Discordant posting', 'Bellinzona'),
        { ...record('alias-source-lugano'), previousSlugs: ['historical-only-lugano'] },
        record('unrequested-lugano'),
      ], 1, () => 1, () => true);
      overflow.delete('missing-lugano');
      const read = vi.spyOn(fs, 'readSync');
      expect(owners.exactClaimStats()).toEqual({ claims: 6, resolved: 3, payloadMissing: 1, ambiguous: 1, unverified: 1 });
      expect(read).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); overflow.close(); }
  });

  it('lets a coherent exact owner disambiguate a same-slug record in another city', () => {
    const slug = 'care-lugano';
    const valid = { slug, title: 'Archived Lugano listing', location: 'Lugano', canton: 'TI' };
    const conflict = { ...valid, title: 'Other posting', location: 'Bellinzona' };
    for (const jobs of [[valid, conflict], [conflict, valid]]) {
      const primary = new Map<string, typeof valid>();
      const overflow = new ExpiredSliceOverflow<typeof valid>();
      try {
        const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
        owners.add(jobs, 0, () => 1);
        expect(overflow.get(slug)).toEqual(valid);
      } finally { overflow.close(); }
    }
  });

  it('preserves Buchs AG and Buchs SG under their distinct canonical routes', () => {
    const slug = 'role-example-buchs';
    const ag = {
      id: 'buchs-ag-posting',
      url: 'https://example.test/jobs/buchs-ag',
      slug,
      slugByLocale: { it: slug },
      title: 'Role in Buchs AG',
      location: 'Buchs',
      canton: 'AG',
    };
    const sg = {
      id: 'buchs-sg-posting',
      url: 'https://example.test/jobs/buchs-sg',
      slug,
      slugByLocale: { it: slug },
      title: 'Role in Buchs SG',
      location: 'Buchs',
      canton: 'SG',
    };
    const primary = new Map<string, typeof ag>();
    const overflow = new ExpiredSliceOverflow<typeof ag>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
    try {
      owners.add([ag, sg], 1, () => 1);
      const routes = owners.pathScopedRoutes(slug);
      expect(routes.map(({ path }) => path).sort()).toEqual([
        buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, ''),
        buildCanonicalJobDetailPath('it', 'SG', slug).replace(/^\/+|\/+$/g, ''),
      ]);
      expect(new Set(routes.map(({ path }) => `/${path}/`)).size).toBe(2);
      expect(routes.map(({ job }) => job.id).sort()).toEqual(['buchs-ag-posting', 'buchs-sg-posting']);
      expect(routes.every(({ job, path }) => owners.matchesRoute(job, path))).toBe(true);
      expect(owners.matchesRoute(ag, 'cerca-lavoro-san-gallo/role-example-buchs')).toBe(false);
      expect(owners.exactClaimStats()).toEqual({ claims: 2, resolved: 2, payloadMissing: 0, ambiguous: 0, unverified: 0 });
    } finally { overflow.close(); }
  });

  it('preserves an exact Buchs AG owner and a previous-slug Buchs SG owner at different ranks', () => {
    const slug = 'role-example-buchs';
    const ag = {
      id: 'buchs-ag-posting',
      url: 'https://example.test/jobs/buchs-ag',
      slug,
      slugByLocale: { it: slug },
      title: 'Role in Buchs AG',
      location: 'Buchs',
      canton: 'AG',
    };
    const sg = {
      id: 'buchs-sg-posting',
      url: 'https://example.test/jobs/buchs-sg',
      slug: 'other-role-buchs',
      slugByLocale: { it: 'other-role-buchs' },
      previousSlugsByLocale: { it: [slug] },
      title: 'Role in Buchs SG',
      location: 'Buchs',
      canton: 'SG',
    };
    const expected = [
      buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, ''),
      buildCanonicalJobDetailPath('it', 'SG', slug).replace(/^\/+|\/+$/g, ''),
    ].sort();

    for (const jobs of [[ag, sg], [sg, ag]]) {
      const primary = new Map<string, typeof ag>();
      const overflow = new ExpiredSliceOverflow<typeof ag>();
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs, 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path).sort()).toEqual(expected);
        expect(routes.map(({ job }) => job.id).sort()).toEqual(['buchs-ag-posting', 'buchs-sg-posting']);
        expect(routes.every(({ job, path }) => owners.matchesRoute(job, path))).toBe(true);
        expect(owners.matches(ag, slug)).toBe(false);
        expect(owners.matches(sg, slug)).toBe(false);
        const sweepTasks = expiredArchiveRouteSweepTasks(slug, routes);
        expect(sweepTasks).toHaveLength(2);
        const ownerByPath = new Map(sweepTasks.map((task) => [task.routePaths.it, task.owner]));
        const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
        const sgPath = buildCanonicalJobDetailPath('it', 'SG', slug).replace(/^\/+|\/+$/g, '');
        expect(ownerByPath.get(`/${agPath}`)).toBe(ag);
        expect(ownerByPath.get(`/${sgPath}`)).toBe(sg);
      } finally { overflow.close(); }
    }
  });

  it('keeps exact and previous-slug Buchs AG/TI route owners distinct in either order', () => {
    const slug = 'role-example-buchs';
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const identity = {
      id: 'buchs-ag-ti-posting',
      url: 'https://example.test/jobs/buchs-ag-ti',
      sourceIdentity: 'url:https://example.test/jobs/buchs-ag-ti',
      title: 'Role in Buchs',
      location: 'Buchs',
      canton: 'AG',
    };
    const agExact = { ...identity, slug, slugByLocale: { it: slug } };
    const tiExact = {
      ...identity,
      slug,
      slugByLocale: { it: slug },
      routeOwners: [{ locale: 'it', slug, path: `/${tiPath}`, canton: 'TI' }],
    };
    const tiPrevious = {
      ...identity,
      slug: 'other-current-role-buchs',
      slugByLocale: { it: 'other-current-role-buchs' },
      previousSlugsByLocale: { it: [slug] },
      routeOwners: [{ locale: 'it', slug, path: `/${tiPath}`, canton: 'TI' }],
    };
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');

    for (const jobs of [[agExact, tiExact], [tiExact, agExact], [agExact, tiPrevious], [tiPrevious, agExact]]) {
      const primary = new Map<string, typeof agExact>();
      const overflow = new ExpiredSliceOverflow<typeof agExact>();
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs, 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path).sort()).toEqual([agPath, tiPath].sort());
        expect(new Set(routes.map(({ path }) => path)).size).toBe(2);
        expect(routes.map(({ job }) => job)).toHaveLength(2);
        expect(routes.every(({ job, path }) => owners.matchesRoute(job, path))).toBe(true);
        expect(owners.matches(agExact, slug)).toBe(false);
      } finally { overflow.close(); }
    }
  });

  it('emits two exact route tasks from one path-keyed owner record without duplicating the posting', () => {
    const slug = 'role-example-buchs';
    const record = {
      id: 'one-buchs-posting',
      url: 'https://example.test/jobs/one-buchs-posting',
      slug,
      slugByLocale: { it: slug },
      title: 'Role in Buchs',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{
        locale: 'it', slug,
        path: buildCanonicalJobDetailPath('it', 'TI', slug).replace(/\/+$/, ''),
        canton: 'TI',
      }],
    };
    const overflow = new ExpiredSliceOverflow<typeof record>();
    try {
      const owners = new ExpiredArchiveOwnerIndex(new Map<string, typeof record>(), overflow, (value) => value === slug);
      owners.add([record], Infinity, () => 1);
      const routes = owners.pathScopedRoutes(slug);
      expect(routes.map(({ path }) => path).sort()).toEqual([
        buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, ''),
        buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, ''),
      ].sort());
      expect(new Set(routes.map(({ job }) => job)).size).toBe(1);
      const tasks = expiredArchiveRouteSweepTasks(slug, routes);
      expect(tasks).toHaveLength(2);
      expect(tasks.map((task) => task.routePaths.it).sort()).toEqual([
        buildCanonicalJobDetailPath('it', 'AG', slug).replace(/\/+$/, ''),
        buildCanonicalJobDetailPath('it', 'TI', slug).replace(/\/+$/, ''),
      ].sort());
      expect(tasks.every((task) => task.owner === record && task.pathScoped)).toBe(true);
    } finally { overflow.close(); }
  });

  it('keeps a shared route ambiguous when a multi-route posting collides with a distinct owner', () => {
    const slug = 'role-example-buchs';
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const makeRecord = (
      id: string,
      routeOwners?: Array<{ locale: string; slug: string; path: string; canton: string }>,
    ) => ({
      id,
      url: `https://example.test/jobs/${id}`,
      slug,
      slugByLocale: { it: slug },
      title: `Role for ${id}`,
      location: 'Buchs',
      canton: 'AG',
      routeOwners: routeOwners ?? [],
    });
    const prior = makeRecord('distinct-ag-posting');
    const incoming = makeRecord('distinct-ag-ti-posting', [{ locale: 'it', slug, path: `/${tiPath}`, canton: 'TI' }]);

    for (const jobs of [[prior, incoming], [incoming, prior]]) {
      const primary = new Map<string, typeof incoming>();
      const overflow = new ExpiredSliceOverflow<typeof incoming>();
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs, 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path)).toEqual([tiPath]);
        const typedOwner: ExpiredArchiveRecordWithIdentity = routes[0].job;
        expect(typedOwner).toBe(incoming);
        expect(owners.hasRouteClaim(agPath)).toBe(true);
        expect(owners.matchesRoute(prior, agPath)).toBe(false);
        expect(owners.matchesRoute(incoming, agPath)).toBe(false);
        expect(owners.matchesRoute(incoming, tiPath)).toBe(true);
        expect(owners.exactClaimStats()).toEqual({ claims: 2, resolved: 1, payloadMissing: 0, ambiguous: 1, unverified: 0 });
      } finally { overflow.close(); }
    }
  });

  it('lets an exact multi-route claim replace a previous-slug owner for the shared path', () => {
    const slug = 'role-example-buchs';
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const prior = {
      id: 'previous-ag-posting',
      url: 'https://example.test/jobs/previous-ag-posting',
      slug: 'different-current-role-buchs',
      slugByLocale: { it: 'different-current-role-buchs' },
      previousSlugsByLocale: { it: [slug] },
      title: 'Previous AG posting',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [],
    };
    const incoming = {
      id: 'exact-ag-ti-posting',
      url: 'https://example.test/jobs/exact-ag-ti-posting',
      slug,
      slugByLocale: { it: slug },
      title: 'Exact AG posting',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: `/${tiPath}`, canton: 'TI' }],
    };

    for (const jobs of [[prior, incoming], [incoming, prior]]) {
      const primary = new Map<string, typeof incoming>();
      const overflow = new ExpiredSliceOverflow<typeof incoming>();
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs, 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path).sort()).toEqual([agPath, tiPath].sort());
        expect(routes.every(({ job }) => job === incoming)).toBe(true);
        expect(owners.matchesRoute(prior, agPath)).toBe(false);
        expect(owners.matchesRoute(incoming, agPath)).toBe(true);
        expect(owners.matchesRoute(incoming, tiPath)).toBe(true);
        expect(owners.exactClaimStats()).toEqual({ claims: 2, resolved: 2, payloadMissing: 0, ambiguous: 0, unverified: 0 });
      } finally { overflow.close(); }
    }
  });

  it('keeps rank-2 route owners when a lower-rank alias has an unresolved canton', () => {
    const slug = 'role-example-buchs';
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const exact = {
      id: 'exact-ag-ti-owner',
      url: 'https://example.test/jobs/exact-ag-ti-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Exact role in Buchs',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: '/' + tiPath, canton: 'TI' }],
    };
    const unresolvedAlias = {
      id: 'unresolved-historical-owner',
      url: 'https://example.test/jobs/unresolved-historical-owner',
      slug: 'other-current-role-buchs',
      slugByLocale: { it: 'other-current-role-buchs' },
      previousSlugsByLocale: { it: [slug] },
      previousSlugCantonByLocale: { it: { [slug]: 'ZZ' } },
      title: 'Historical role in Buchs',
      location: 'Buchs',
      canton: 'SG',
      routeOwners: [],
    };

    for (const jobs of [[exact, unresolvedAlias], [unresolvedAlias, exact]]) {
      const overflow = new ExpiredSliceOverflow<typeof exact>();
      const owners = new ExpiredArchiveOwnerIndex(new Map<string, typeof exact>(), overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs, 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path).sort()).toEqual([agPath, tiPath].sort());
        expect(routes.every(({ job, path }) => job === exact && owners.matchesRoute(exact, path))).toBe(true);
      } finally { overflow.close(); }
    }
  });

  it('keeps same-rank unresolved canton claims fail-closed against exact path owners', () => {
    const slug = 'role-example-buchs';
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const exact = {
      id: 'exact-ag-ti-owner',
      url: 'https://example.test/jobs/exact-ag-ti-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Exact role in Buchs',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: '/' + tiPath, canton: 'TI' }],
    };
    const unresolvedExact = {
      id: 'unresolved-exact-owner',
      url: 'https://example.test/jobs/unresolved-exact-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Unresolved exact role in Buchs',
      location: 'Buchs',
      canton: 'ZZ',
      routeOwners: [],
    };

    for (const jobs of [[exact, unresolvedExact], [unresolvedExact, exact]]) {
      const overflow = new ExpiredSliceOverflow<typeof exact>();
      const owners = new ExpiredArchiveOwnerIndex(new Map<string, typeof exact>(), overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs, 1, () => 1);
        expect(owners.pathScopedRoutes(slug)).toEqual([]);
        expect(owners.hasRouteClaim(agPath)).toBe(true);
        expect(owners.hasRouteClaim(tiPath)).toBe(true);
        expect(owners.matchesRoute(exact, agPath)).toBe(false);
        expect(owners.matchesRoute(exact, tiPath)).toBe(false);
        expect(owners.exactClaimStats()).toEqual({ claims: 2, resolved: 0, payloadMissing: 0, ambiguous: 2, unverified: 0 });
      } finally { overflow.close(); }
    }
  });

  it('keeps later exact owners fail-closed after a same-rank unresolved claim', () => {
    const slug = 'role-example-buchs';
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const sgPath = buildCanonicalJobDetailPath('it', 'SG', slug).replace(/^\/+|\/+$/g, '');
    const initial = {
      id: 'initial-ag-ti-owner',
      url: 'https://example.test/jobs/initial-ag-ti-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Initial role in Buchs',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: '/' + tiPath, canton: 'TI' }],
    };
    const unresolved = {
      id: 'unresolved-exact-owner',
      url: 'https://example.test/jobs/unresolved-exact-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Unresolved exact role in Buchs',
      location: 'Buchs',
      canton: 'ZZ',
      routeOwners: [],
    };
    const later = {
      id: 'later-sg-owner',
      url: 'https://example.test/jobs/later-sg-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Later role in Buchs SG',
      location: 'Buchs',
      canton: 'SG',
      routeOwners: [],
    };
    const overflow = new ExpiredSliceOverflow<typeof initial>();
    const owners = new ExpiredArchiveOwnerIndex(new Map<string, typeof initial>(), overflow, (candidate) => candidate === slug);
    try {
      owners.add([initial, unresolved, later], 1, () => 1);
      expect(owners.pathScopedRoutes(slug)).toEqual([]);
      expect(owners.hasRouteClaim(agPath)).toBe(true);
      expect(owners.hasRouteClaim(tiPath)).toBe(true);
      expect(owners.hasRouteClaim(sgPath)).toBe(true);
      expect(owners.matchesRoute(later, sgPath)).toBe(false);
      expect(owners.exactClaimStats()).toEqual({ claims: 3, resolved: 0, payloadMissing: 0, ambiguous: 3, unverified: 0 });
    } finally { overflow.close(); }
  });

  it('does not admit a route whose explicit owner canton is unknown', () => {
    const slug = 'role-example-buchs';
    const record = {
      id: 'unknown-route-owner',
      url: 'https://example.test/jobs/unknown-route-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Role in Buchs',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{
        locale: 'it', slug,
        path: buildCanonicalJobDetailPath('it', 'TI', slug).replace(/\/$/, ''),
        canton: 'ZZ',
      }],
    };
    const overflow = new ExpiredSliceOverflow<typeof record>();
    try {
      const primary = new Map<string, typeof record>();
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (value) => value === slug);
      owners.add([record], Infinity, () => 1);
      expect(owners.matches(record, slug)).toBe(false);
      expect(owners.pathScopedRoutes(slug)).toEqual([]);
      expect(owners.exactClaimStats()).toMatchObject({ claims: 1, resolved: 0, unverified: 1 });
    } finally { overflow.close(); }
  });

  it('keeps path owners distinct even when a repeated posting identity claims two cantons', () => {
    const slug = 'role-example-buchs';
    const common = {
      id: 'repeated-posting-id',
      url: 'https://example.test/jobs/repeated-posting',
      slug,
      slugByLocale: { it: slug },
      title: 'Role in Buchs',
      location: 'Buchs',
    };
    const ag = { ...common, canton: 'AG' };
    const sg = { ...common, canton: 'SG' };
    const primary = new Map<string, typeof ag>();
    const overflow = new ExpiredSliceOverflow<typeof ag>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
    try {
      owners.add([ag, sg], 1, () => 1);
      const routes = owners.pathScopedRoutes(slug);
      expect(routes.map(({ path }) => path).sort()).toEqual([
        'cerca-lavoro-argovia/role-example-buchs',
        'cerca-lavoro-san-gallo/role-example-buchs',
      ]);
      expect(routes.every(({ job, path }) => owners.matchesRoute(job, path))).toBe(true);
      expect(owners.matchesRoute(ag, 'cerca-lavoro-san-gallo/role-example-buchs')).toBe(false);
    } finally { overflow.close(); }
  });

  it('keeps the selected identity available after releasing fields used only by the expired renderer', () => {
    const job = { slug: 'care-lugano', title: 'Archived role', company: 'Original practice', location: 'Lugano', canton: 'TI' };
    const primary = new Map<string, typeof job>();
    const overflow = new ExpiredSliceOverflow<typeof job>();
    try {
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, () => true);
      owners.add([job], 1, () => 1);
      compactExpiredArchiveRowForCrossLocale(job);
      expect(job).not.toHaveProperty('title');
      expect(owners.matches(job, job.slug)).toBe(true);
    } finally { overflow.close(); }
  });

  it.each([false, true])('hands a verified payload to a later path reader without retaining a RAM row (already spilled: %s)', (spilled) => {
    const sourceSlug = 'original-zurich';
    const archive = { slug: sourceSlug, title: 'Verified original', location: 'Zürich', canton: 'ZH', description: 'Original archived vacancy.' };
    const fallbackPath = 'de/jobs-im-zurich/original-zurich';
    const primary = new Map<string, typeof archive>();
    const overflow = new ExpiredSliceOverflow<typeof archive>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (slug) => slug === sourceSlug);
    const fallback = new HistoricalArchivePayloads(overflow);
    try {
      owners.add([archive], spilled ? 0 : 1, () => 42);
      const verified = primary.get(sourceSlug) ?? overflow.get(sourceSlug);
      expect(verified).toEqual(archive);
      const read = vi.spyOn(fs, 'readSync');
      fallback.retain(sourceSlug, [fallbackPath], verified!, 42);
      expect(read).not.toHaveBeenCalled();
      fallback.finishRetention();
      primary.clear();
      overflow.delete(sourceSlug);
      expect(overflow.get(sourceSlug)).toBeUndefined();
      expect(fallback.take(fallbackPath)).toEqual(archive);
      expect(read).toHaveBeenCalledTimes(1);
      expect(fallback.take(fallbackPath)).toBeUndefined();
      expect(overflow.size).toBe(0);
    } finally { vi.restoreAllMocks(); overflow.close(); }
  });

  it('recovers every late alias with original Unicode content and first-owner identity', () => {
    const index = new ExpiredSliceOverflow<{ title: string; descriptionByLocale: { en: string } }>();
    const job = { title: 'Leitende Ärztin — Onkologie', descriptionByLocale: { en: 'Original archived vacancy' } };
    try {
      index.add(['late-en', 'late-de', 'late-en'], job, 17);
      index.add(['late-en', 'another'], { ...job, title: 'Different posting' }, 99);
      expect(index.size).toBe(3);
      expect(index.get('late-en')).toEqual(job);
      expect(index.get('late-de')).toEqual(job);
      expect(index.get('another')?.title).toBe('Different posting');
      expect(index.get('missing')).toBeUndefined();
      expect(index.recency('late-en')).toBe(17);
    } finally { index.close(); }
  });
  it('enumerates spilled aliases without reading their records', () => {
    const index = new ExpiredSliceOverflow();
    const read = vi.spyOn(fs, 'readSync');
    try {
      index.add(['late-only'], { title: 'Spilled' }, 0);
      expect([...index.keys()]).toEqual(['late-only']);
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); index.close(); }
  });

  it('sorts using metadata without any record IO', () => {
    const index = new ExpiredSliceOverflow();
    try {
      index.add(['old'], { title: 'Older' }, 1);
      index.add(['new'], { title: 'Newer' }, 2);
      const read = vi.spyOn(fs, 'readSync');
      expect(['old', 'new'].sort((a, b) => index.recency(b)! - index.recency(a)!)).toEqual(['new', 'old']);
      expect(read).not.toHaveBeenCalled();
      read.mockRestore();
    } finally { vi.restoreAllMocks(); index.close(); }
  });

  it('fails closed on truncated data and removes only its private temporary directory', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-overflow-test-'));
    const index = new ExpiredSliceOverflow(parent);
    try {
      index.add(['late'], { title: 'Archive' }, 0);
      const owned = path.join(parent, fs.readdirSync(parent)[0]);
      fs.truncateSync(path.join(owned, 'records.jsonl'), 1);
      expect(() => index.get('late')).toThrow('Incomplete expired slice overflow read');
      index.close();
      index.close();
      expect(fs.readdirSync(parent)).toEqual([]);
      expect(() => index.add(['new'], {}, 0)).toThrow('closed');
    } finally { index.close(); fs.rmdirSync(parent); }
  });

  it('never creates a temporary file for empty or already-owned aliases', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-overflow-empty-'));
    const index = new ExpiredSliceOverflow(parent);
    try {
      index.add([], {}, 0);
      expect(fs.readdirSync(parent)).toEqual([]);
    } finally { index.close(); fs.rmdirSync(parent); }
  });
});
