import { compactExpiredArchiveRowForCrossLocale } from '../build-plugins/shared/expiredArchiveRetention';
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { archiveIdentity, ExpiredArchiveOwnerIndex, ExpiredSliceOverflow, HistoricalArchivePayloads } from '../build-plugins/shared/expiredSliceOverflow';
import { expiredSlugRank } from '../build-plugins/shared/expiredArchiveOwner';
import { withInferredCanton } from '../build-plugins/shared/archivedRecordCanton';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { expiredArchiveRouteSweepTasks } from '../build-plugins/shared/expiredArchiveRoute';
import { buildExpiredEntry } from '../scripts/lib/expired-jobs-archive.mjs';
import { preserveActiveRouteOwnersInExpiredEntry } from '../scripts/lib/published-slug-stability.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const canonicalRoutePath = (locale: typeof LOCALES[number], canton: string, slug: string) =>
  buildCanonicalJobDetailPath(locale, canton, slug).replace(/^\/+|\/+$/g, '');
const allLocaleRoutePaths = (canton: string, slug: string) =>
  LOCALES.map((locale) => canonicalRoutePath(locale, canton, slug)).sort();
const persistActiveRouteOwners = <T extends Record<string, any>>(job: T): T => {
  const expired = buildExpiredEntry(job);
  preserveActiveRouteOwnersInExpiredEntry(expired, job);
  job.routeOwners = expired.routeOwners || [];
  return job;
};

describe('expired slice overflow', () => {
  it('identifies a posting with a 53-bit number built from every field that tells two apart', () => {
    const base = { id: 'x-1', url: 'https://example.test/jobs/1', companyKey: 'acme', company: 'Acme', location: 'Lugano', title: 'Cuoco' };
    const rows = [
      base,
      { ...base, id: 'x-2' },
      { ...base, sourceIdentity: 'url:https://example.test/jobs/2' },
      { ...base, companyKey: 'other' },
      { ...base, location: 'Locarno' },
      { ...base, id: '' },
      { ...base, id: '', title: 'Pasticcere' },
    ];
    expect(new Set(rows.map(archiveIdentity)).size).toBe(rows.length);
    // The title of a row with a stable id may change between two crawls.
    expect(archiveIdentity({ ...base, title: 'Cuoca' })).toBe(archiveIdentity({ ...base }));

    const identities = Array.from({ length: 5_000 }, (_, i) => archiveIdentity({ ...base, id: `x-${i}` }));
    expect(identities.every(Number.isSafeInteger)).toBe(true);
    expect(new Set(identities).size).toBe(identities.length);
    // Both ends of the number carry the hash: fewer bits would tie too often.
    expect(Math.max(...identities)).toBeGreaterThan(2 ** 52);
    expect(new Set(identities.map((identity) => identity % 1024)).size).toBeGreaterThan(1000);
  });

  it('counts disk time, parse time and bytes apart, and only for records read from disk', () => {
    const overflow = new ExpiredSliceOverflow<{ title: string }>();
    // One tick per clock read: read start, parse start, parse end.
    const ticks = [100, 107, 110];
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => ticks.shift() ?? Number.NaN);
    try {
      const job = { title: 'Infermière à Genève' };
      overflow.add(['a', 'b'], job, 1);
      expect([overflow.readMs, overflow.parseMs, overflow.bytesRead]).toEqual([0, 0, 0]);
      expect(overflow.get('a')).toEqual(job);
      // Same record through its alias: served from the one-record cache.
      expect(overflow.get('b')).toEqual(job);
      expect(overflow.get('missing')).toBeUndefined();
      expect([overflow.readMs, overflow.parseMs]).toEqual([7, 3]);
      expect(overflow.bytesRead).toBe(Buffer.byteLength(`${JSON.stringify(job)}\n`));
    } finally {
      clock.mockRestore();
      overflow.close();
    }
  });

  it('streams each crawler slice instead of materializing its JSON array', () => {
    const file = 'build-plugins/jobsSeoPagesPlugin.ts';
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const nodes = (root: ts.Node): ts.Node[] => {
      const found: ts.Node[] = [];
      const visit = (node: ts.Node) => {
        found.push(node);
        ts.forEachChild(node, visit);
      };
      visit(root);
      return found;
    };
    const isNamed = (node: ts.Node | undefined, name: string): boolean =>
      node !== undefined && ts.isIdentifier(node) && node.text === name;
    const calls = (node: ts.Node | undefined, name: string, receiver?: string): node is ts.CallExpression =>
      node !== undefined && ts.isCallExpression(node) && (receiver === undefined
        ? isNamed(node.expression, name)
        : ts.isPropertyAccessExpression(node.expression) &&
          isNamed(node.expression.expression, receiver) && isNamed(node.expression.name, name));

    const reader = nodes(source).filter(ts.isFunctionDeclaration).find(node => node.name?.text === 'expiredSliceJobs');
    expect(reader?.asteriskToken).toBeDefined();
    expect(reader?.body).toBeDefined();
    const readerNodes = nodes(reader!.body!);
    const sliceLoop = readerNodes.filter(ts.isForOfStatement).find(node =>
      calls(node.expression, 'listJobsSeoExpiredSliceFiles') &&
      isNamed(node.expression.arguments[0], 'expiredSlicesDir'));
    expect(sliceLoop).toBeDefined();

    const sliceIterator = (node: ts.Node | undefined): boolean => {
      if (!calls(node, 'iterateJsonArrayFile')) return false;
      const filePath = node.arguments[0];
      return calls(filePath, 'resolve', 'np') &&
        isNamed(filePath.arguments[0], 'expiredSlicesDir') && isNamed(filePath.arguments[1], 'sliceFile');
    };
    const sliceBody = nodes(sliceLoop!.statement);
    const rowLoop = sliceBody.filter(ts.isForOfStatement).find(node => sliceIterator(node.expression));
    const directDelegation = sliceBody.filter(ts.isYieldExpression).some(node =>
      node.asteriskToken && sliceIterator(node.expression));
    if (rowLoop && ts.isVariableDeclarationList(rowLoop.initializer)) {
      const row = rowLoop.initializer.declarations[0]?.name;
      expect(row && ts.isIdentifier(row) && nodes(rowLoop.statement).filter(ts.isYieldExpression).some(node =>
        !node.asteriskToken && isNamed(node.expression, row.text))).toBe(true);
    } else {
      expect(directDelegation).toBe(true);
    }
    expect(readerNodes.filter(ts.isCallExpression).some(({ expression }) => {
      const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
      return isNamed(name, 'readFileSync') || isNamed(name, 'readFile');
    })).toBe(false);
  });
  it('wires overflow into both native consumers and closes it on build failure', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    expect(source).toContain('includeOffensiveRedirectTargets(expiredSliceJobs()), SLICE_AUGMENT_CAP, _jobRecency, isTrackedSlug, observeArchive,');
    expect(source).toContain('crossLocaleAliasPlanForSelectedOwner,');
    expect(source).toContain('if (hasOffensiveTerm(slug) || !mayNeedCrossLocaleAlias(job, slug, registryRoute)) return undefined;');
    expect(source).toContain('const isTrackedSlug = (slug: string): boolean => Object.prototype.hasOwnProperty.call(tracking, slug)');
    expect(source).not.toContain('new Set(Object.keys(tracking))');
    expect(source).toContain('expiredBySlug.get(slug) ?? archiveOverflow.get(slug)');
    expect(source).toContain('new Set(expiredArchiveOwners.keys())');
    expect(source).toContain('expiredArchiveOwners.pathScopedRoutes(slug)');
    expect(source).toContain('expiredArchiveRouteSweepTasks(slug,');
    expect(source).toContain('const routeAwarePaths = sweepTask.routePaths ? { ...sweepTask.routePaths } : { ...trackedPaths };');
    expect(source).toContain('const ejData = expiredRouteOwner;');
    expect(source).toContain('const relPath = paths[locale];');
    expect(source).toContain('if (expiredArchiveOwners.hasRouteClaim(path)) return expiredArchiveOwners.matchesRoute(job, path);');
    expect(source).toContain('&& !expiredArchiveRouteReplacesRegistry(locale, slug, relPath, tracking, nativeJobPrefixByLocaleAndSlug, archiveRoute)');
    expect(source).toContain('archiveOwnedRoutePath({ locale: routeLocale, slug, path: routePath, archive: ejData');
    expect(source).toContain('if ((!sweepTask.pathScoped || canMoveScopedArchiveRoute)');
    expect(source).toContain('expiredArchiveOwners.hasOneScopedOwner(expiredRouteOwner, locale, slug)');
    expect(source).toContain('if (expiredArchiveOwners.pathScopedRoutes(slug).length > 0) expiredSlugs.push(slug);');
    expect(source).toContain('expiredRouteOwnedByAnotherArchive(demandLocale, demandPath, ejData)');
    const recency = source.slice(source.indexOf('const _expiredSlugRecency ='), source.indexOf('expiredSlugs.sort('));
    expect(recency).toContain('expiredSliceOverflow?.recency(s)');
    expect(recency).not.toContain('expiredSliceOverflow.get(');
    expect(source).toMatch(/finally\s*\{\s*try\s*\{\s*\/\/[^\n]*\n\s*expiredSliceOverflow\?\.close\(\);/);
    expect(source).not.toContain('sliceAugmentCapped');
  });
  it('plans the sweep without loading disk-backed payloads', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const planning = source.slice(source.indexOf('const expiredSweepTasks:'), source.indexOf('const historicalArchivePayloads'));
    expect(planning).toContain('const owner = expiredBySlug.get(slug);');
    expect(planning).toContain('blocked: !owner && !archiveOverflow.has(slug) && expiredArchiveOwners.hasClaim(slug)');
    expect(planning).not.toContain('archiveOverflow.get(');

    const dispatch = source.slice(source.indexOf('const sweepTask = expiredSweepTasks[expiredSlugIndex];'));
    expect(dispatch).toContain('const expiredRouteOwner = sweepTask.owner ?? (sweepTask.pathScoped ? undefined : archiveOverflow.get(slug));');
    expect(dispatch).toContain('sweepTask.owner = undefined;');

    const crossLocale = source.slice(
      source.indexOf('for (const oldSlug of expiredArchiveOwners.selectedMetadataKeys())'),
      source.indexOf('expiredArchiveOwners.clearSelectedMetadata()'),
    );
    expect(crossLocale).toContain('selectedMetadataFor<CrossLocaleAliasPlan>(oldSlug)');
    expect(crossLocale).toContain('awaitIndexedAliasTarget(plan.identity, ownerReference, oldSlug, locale, target)');
    expect(crossLocale).not.toContain('archiveOverflow.get(');
    expect(crossLocale).not.toContain('JSON.parse(');
  });

  it.each([0, 1])('keeps cross-locale metadata for the exact selected same-identity, same-rank row (memory limit %i)', (memoryLimit) => {
    const slug = 'shared-role-lausanne';
    const first = {
      id: 'same-posting', url: 'https://example.test/jobs/same-posting', company: 'Example AG',
      companyKey: 'example-ag', location: 'Lausanne', canton: 'VD', slug,
      slugByLocale: { en: 'recycling-worker-lausanne', fr: 'premier-agent-lausanne' }, title: 'Worker',
    };
    const second = { ...first, slugByLocale: { ...first.slugByLocale, fr: 'second-agent-lausanne' } };
    expect(archiveIdentity(first)).toBe(archiveIdentity(second));
    expect(expiredSlugRank(first, slug)).toBe(expiredSlugRank(second, slug));

    const primary = new Map<string, typeof first>();
    const overflow = new ExpiredSliceOverflow<typeof first>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
    try {
      owners.add([first, second], memoryLimit, () => 1, (candidate) => candidate === slug, undefined, (job, candidate) => ({
        identity: owners.identityFor(job), rank: expiredSlugRank(job, candidate), target: job.slugByLocale.fr,
      }));
      expect(primary.has(slug)).toBe(memoryLimit > 0);
      expect(overflow.has(slug)).toBe(memoryLimit === 0);
      expect(owners.selectedMetadataFor(slug)).toEqual({
        identity: owners.identityFor(first), rank: expiredSlugRank(first, slug), target: first.slugByLocale.fr,
      });
      expect(owners.matchesOwnerClaim(owners.identityFor(first), expiredSlugRank(first, slug), slug)).toBe(true);

      const legacyOwner = primary.get(slug) ?? overflow.get(slug);
      expect(legacyOwner?.slugByLocale.fr).toBe(owners.selectedMetadataFor<{ target: string }>(slug)?.target);
      const diskReads = overflow.diskReadCount;
      const readMs = overflow.readMs;
      const parseMs = overflow.parseMs;
      const bytesRead = overflow.bytesRead;
      expect(owners.selectedMetadataFor(slug)?.target).toBe(first.slugByLocale.fr);
      expect(overflow.diskReadCount).toBe(diskReads);
      expect(overflow.readMs).toBe(readMs);
      expect(overflow.parseMs).toBe(parseMs);
      expect(overflow.bytesRead).toBe(bytesRead);
    } finally { overflow.close(); }
  });

  it('transfers selected metadata from an adopted inferred owner without reading its spill', () => {
    const slug = 'metzger-coop-sion';
    const row: {
      id: string; url: string; company: string; companyKey: string; location: string; slug: string;
      slugByLocale: { de: string }; title: string; canton?: string;
    } = {
      id: 'inferred-sion', url: 'https://example.test/jobs/inferred-sion', company: 'Coop',
      companyKey: 'coop', location: 'Sion', slug, slugByLocale: { de: slug }, title: 'Metzger',
    };
    const primary = new Map<string, typeof row>();
    const overflow = new ExpiredSliceOverflow<typeof row>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, () => true, {
      infer: withInferredCanton,
      isPublishedRoute: () => true,
    });
    try {
      owners.add([row], 0, () => 1, () => true, undefined, (job) => ({ id: job.id, canton: job.canton ?? null }));
      expect(owners.selectedMetadataFor(slug)).toBeUndefined();
      owners.adoptOwnSlugs();
      expect(owners.adoptInferred()).toBeGreaterThan(0);
      expect(owners.selectedMetadataFor(slug)).toEqual({ id: row.id, canton: 'VS' });
      expect(owners.matchesIdentity(owners.identityFor(row), slug)).toBe(true);
    } finally { overflow.close(); }
  });

  it('drops selected metadata when a slug becomes path-scoped across routes', () => {
    const slug = 'role-example-buchs';
    const ag = persistActiveRouteOwners({
      id: 'buchs-ag-posting', url: 'https://example.test/jobs/buchs-ag', slug,
      slugByLocale: { it: slug }, title: 'Role in Buchs', location: 'Buchs', canton: 'AG',
    });
    const sg = persistActiveRouteOwners({
      id: 'buchs-sg-posting', url: 'https://example.test/jobs/buchs-sg', slug,
      slugByLocale: { it: slug }, title: 'Role in Buchs', location: 'Buchs', canton: 'SG',
    });
    const overflow = new ExpiredSliceOverflow<typeof ag>();
    const owners = new ExpiredArchiveOwnerIndex(new Map<string, typeof ag>(), overflow, (candidate) => candidate === slug);
    try {
      owners.add([ag, sg], 1, () => 1, (candidate) => candidate === slug, undefined, (job) => ({ id: job.id }));
      expect(owners.pathScopedRoutes(slug).length).toBeGreaterThan(0);
      expect(owners.hasOneScopedOwner(ag, 'it', slug)).toBe(false);
      expect(owners.hasOneScopedOwner(sg, 'it', slug)).toBe(false);
      expect(owners.selectedMetadataFor(slug)).toBeUndefined();
      expect(owners.selectedMetadataCount).toBe(0);
    } finally { overflow.close(); }
  });

  it.each([0, 1])('preserves path-scoped route admission for a same-identity owner (memory limit %i)', (memoryLimit) => {
    const sourceSlug = 'source-role-buchs';
    const targetSlug = 'target-role-buchs';
    const common = {
      id: 'same-posting', url: 'https://example.test/jobs/same-posting', company: 'Example AG',
      companyKey: 'example-ag', title: 'Worker', location: 'Buchs',
    };
    const ag = {
      ...common, slug: sourceSlug, slugByLocale: { it: sourceSlug }, canton: 'AG',
      routeOwners: [{ locale: 'fr', slug: targetSlug, path: canonicalRoutePath('fr', 'AG', targetSlug), canton: 'AG' }],
    };
    const sg = {
      ...common, slug: 'other-role-buchs', slugByLocale: { it: 'other-role-buchs' }, canton: 'SG',
      routeOwners: [{ locale: 'fr', slug: targetSlug, path: canonicalRoutePath('fr', 'SG', targetSlug), canton: 'SG' }],
    };
    expect(archiveIdentity(ag)).toBe(archiveIdentity(sg));

    const primary = new Map<string, typeof ag>();
    const overflow = new ExpiredSliceOverflow<typeof ag>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === sourceSlug || candidate === targetSlug);
    try {
      owners.add([ag, sg], memoryLimit, () => 1, (candidate) => candidate === sourceSlug || candidate === targetSlug,
        undefined, (job, candidate) => candidate === sourceSlug ? ({
          identity: owners.identityFor(job), reference: owners.referenceFor(job), rank: expiredSlugRank(job, candidate),
        }) : undefined);
      expect(owners.pathScopedRoutes(targetSlug).map(({ path }) => path).sort()).toEqual([
        canonicalRoutePath('fr', 'AG', targetSlug), canonicalRoutePath('fr', 'SG', targetSlug),
      ].sort());
      expect(owners.hasOneScopedOwner(ag, 'fr', targetSlug)).toBe(false);
      expect(owners.hasOneScopedOwner(sg, 'fr', targetSlug)).toBe(false);
      const sourcePlan = owners.selectedMetadataFor<{ identity: number; reference: number; rank: number }>(sourceSlug)!;
      const legacyArchive = primary.get(sourceSlug) ?? overflow.get(sourceSlug)!;
      const readsAfterLegacyLookup = overflow.diskReadCount;
      const parsedAfterLegacyLookup = overflow.parseMs;
      const legacyAdmission = (path: string): boolean => {
        const routes = owners.pathScopedRoutes(targetSlug).filter((route) => route.job === legacyArchive
          && route.locale === 'fr' && route.path === path);
        return routes.length === 1 && owners.matchesRoute(legacyArchive, path);
      };
      const indexedSourceReference = primary.has(sourceSlug)
        ? sourcePlan.reference
        : overflow.cachedReferenceFor(sourceSlug, (record) => owners.referenceFor(record));
      const indexedAdmission = (path: string): boolean => {
        const routes = owners.pathScopedRoutes(targetSlug).filter((route) => indexedSourceReference !== undefined
          && owners.referenceFor(route.job) === indexedSourceReference
          && route.locale === 'fr' && route.path === path);
        return routes.length === 1 && indexedSourceReference !== undefined
          && owners.matchesRouteReference(indexedSourceReference, path);
      };

      for (const canton of ['AG', 'SG'] as const) {
        const path = canonicalRoutePath('fr', canton, targetSlug);
        expect(indexedAdmission(path)).toBe(legacyAdmission(path));
      }
      const agPath = canonicalRoutePath('fr', 'AG', targetSlug);
      const sgPath = canonicalRoutePath('fr', 'SG', targetSlug);
      expect(legacyAdmission(agPath)).toBe(false);
      expect(legacyAdmission(sgPath)).toBe(false);
      expect(owners.identityFor(ag)).toBe(owners.identityFor(sg));
      expect(owners.matchesRouteReference(sourcePlan.reference, sgPath)).toBe(false);
      expect(owners.matchesRouteReference(owners.referenceFor(sg), sgPath)).toBe(true);
      expect(overflow.diskReadCount).toBe(readsAfterLegacyLookup);
      expect(overflow.parseMs).toBe(parsedAfterLegacyLookup);
    } finally { overflow.close(); }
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
      owners.add([persistActiveRouteOwners(ag), persistActiveRouteOwners(sg)], 1, () => 1);
      const routes = owners.pathScopedRoutes(slug);
      expect(routes.map(({ path }) => path).sort()).toEqual([
        ...allLocaleRoutePaths('AG', slug),
        ...allLocaleRoutePaths('SG', slug),
      ].sort());
      expect(new Set(routes.map(({ path }) => `/${path}/`)).size).toBe(8);
      expect(routes.map(({ job }) => job.id).sort()).toEqual([
        ...Array<string>(4).fill('buchs-ag-posting'),
        ...Array<string>(4).fill('buchs-sg-posting'),
      ].sort());
      expect(routes.every(({ job, path }) => owners.matchesRoute(job, path))).toBe(true);
      expect(owners.matchesRoute(ag, 'cerca-lavoro-san-gallo/role-example-buchs')).toBe(false);
      const legacyTiPath = canonicalRoutePath('it', 'TI', slug);
      expect(owners.hasRouteClaim(legacyTiPath)).toBe(true);
      expect(owners.matchesRoute(ag, legacyTiPath)).toBe(false);
      expect(owners.matchesRoute(sg, legacyTiPath)).toBe(false);
      expect(owners.exactClaimStats()).toEqual({ claims: 9, resolved: 8, payloadMissing: 0, ambiguous: 1, unverified: 0 });
    } finally { overflow.close(); }
  });

  it('retains fallback and master-bridge routes for spilled expired records', () => {
    const slug = 'role-example-buchs';
    const makeRecord = (id: string, canton: 'AG' | 'SG') => ({
      id,
      url: `https://example.test/jobs/${id}`,
      slug,
      slugByLocale: {
        it: slug,
        en: `${id}-en-buchs`,
        de: '   ',
        fr: `${id}-fr-buchs`,
      },
      title: `Role for ${id}`,
      location: 'Buchs',
      canton,
    });
    const ag = persistActiveRouteOwners(makeRecord('buchs-ag-archive', 'AG'));
    const sg = persistActiveRouteOwners(makeRecord('buchs-sg-archive', 'SG'));
    const primary = new Map<string, typeof ag>();
    const overflow = new ExpiredSliceOverflow<typeof ag>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
    try {
      owners.add([ag, sg], 0, () => 1);
      const routes = owners.pathScopedRoutes(slug);
      const expected = (['it', 'en', 'de', 'fr'] as const).flatMap((locale) => [
        buildCanonicalJobDetailPath(locale, 'AG', slug).replace(/^\/+|\/+$/g, ''),
        buildCanonicalJobDetailPath(locale, 'SG', slug).replace(/^\/+|\/+$/g, ''),
      ]).sort();
      expect(routes.map(({ path }) => path).sort()).toEqual(expected);
      expect(routes.every(({ job, path }) => owners.matchesRoute(job, path))).toBe(true);
      expect(routes.some(({ locale, job }) => locale === 'de' && job.id === ag.id)).toBe(true);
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
      ...allLocaleRoutePaths('AG', slug),
      canonicalRoutePath('it', 'TI', slug),
      canonicalRoutePath('it', 'SG', slug),
    ].sort();

    for (const jobs of [[ag, sg], [sg, ag]]) {
      const primary = new Map<string, typeof ag>();
      const overflow = new ExpiredSliceOverflow<typeof ag>();
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs.map(persistActiveRouteOwners), 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path).sort()).toEqual(expected);
        expect(routes.map(({ job }) => job.id).sort()).toEqual([
          ...Array<string>(5).fill('buchs-ag-posting'),
          'buchs-sg-posting',
        ].sort());
        expect(routes.every(({ job, path }) => owners.matchesRoute(job, path))).toBe(true);
        expect(owners.matches(ag, slug)).toBe(false);
        expect(owners.matches(sg, slug)).toBe(false);
        const sweepTasks = expiredArchiveRouteSweepTasks(slug, routes);
        expect(sweepTasks).toHaveLength(6);
        const ownerByPath = new Map(sweepTasks.map((task) => [task.routePaths.it, task.owner]));
        const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
        const sgPath = buildCanonicalJobDetailPath('it', 'SG', slug).replace(/^\/+|\/+$/g, '');
        expect(ownerByPath.get(`/${agPath}`)).toBe(ag);
        expect(ownerByPath.get(`/${canonicalRoutePath('it', 'TI', slug)}`)).toBe(ag);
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
        owners.add(jobs.map(persistActiveRouteOwners), 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path).sort()).toEqual([
          ...allLocaleRoutePaths('AG', slug), tiPath,
        ].sort());
        expect(new Set(routes.map(({ path }) => path)).size).toBe(5);
        expect(routes.map(({ job }) => job)).toHaveLength(5);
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
      owners.add([persistActiveRouteOwners(record)], Infinity, () => 1);
      const routes = owners.pathScopedRoutes(slug);
      expect(routes.map(({ path }) => path).sort()).toEqual([
        ...allLocaleRoutePaths('AG', slug),
        canonicalRoutePath('it', 'TI', slug),
      ].sort());
      expect(new Set(routes.map(({ job }) => job)).size).toBe(1);
      const tasks = expiredArchiveRouteSweepTasks(slug, routes);
      expect(tasks).toHaveLength(5);
      expect(tasks.flatMap((task) => Object.values(task.routePaths)).map((route) => route!.replace(/^\/+|\/+$/g, '')).sort()).toEqual([
        ...allLocaleRoutePaths('AG', slug),
        canonicalRoutePath('it', 'TI', slug),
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
    const prior = persistActiveRouteOwners(makeRecord('distinct-ag-posting'));
    const incoming = persistActiveRouteOwners(makeRecord(
      'distinct-ag-ti-posting', [{ locale: 'it', slug, path: `/${tiPath}`, canton: 'TI' }],
    ));

    for (const jobs of [[prior, incoming], [incoming, prior]]) {
      const primary = new Map<string, typeof incoming>();
      const overflow = new ExpiredSliceOverflow<typeof incoming>();
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs, 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes).toEqual([]);
        expect(owners.hasRouteClaim(agPath)).toBe(true);
        expect(owners.hasRouteClaim(tiPath)).toBe(true);
        expect(owners.matchesRoute(prior, agPath)).toBe(false);
        expect(owners.matchesRoute(incoming, agPath)).toBe(false);
        expect(owners.matchesRoute(incoming, tiPath)).toBe(false);
        expect(owners.exactClaimStats()).toEqual({ claims: 5, resolved: 0, payloadMissing: 0, ambiguous: 5, unverified: 0 });
      } finally { overflow.close(); }
    }
  });

  it('lets an exact multi-route claim replace a previous-slug owner for the shared path', () => {
    const slug = 'role-example-buchs';
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const prior = persistActiveRouteOwners({
      id: 'previous-ag-posting',
      url: 'https://example.test/jobs/previous-ag-posting',
      slug: 'different-current-role-buchs',
      slugByLocale: { it: 'different-current-role-buchs' },
      previousSlugsByLocale: { it: [slug] },
      title: 'Previous AG posting',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [],
    });
    const incoming = persistActiveRouteOwners({
      id: 'exact-ag-ti-posting',
      url: 'https://example.test/jobs/exact-ag-ti-posting',
      slug,
      slugByLocale: { it: slug },
      title: 'Exact AG posting',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: `/${tiPath}`, canton: 'TI' }],
    });

    for (const jobs of [[prior, incoming], [incoming, prior]]) {
      const primary = new Map<string, typeof incoming>();
      const overflow = new ExpiredSliceOverflow<typeof incoming>();
      const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
      try {
        owners.add(jobs, 1, () => 1);
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path).sort()).toEqual([
          ...allLocaleRoutePaths('AG', slug), tiPath,
        ].sort());
        expect(routes.every(({ job }) => job === incoming)).toBe(true);
        expect(owners.matchesRoute(prior, agPath)).toBe(false);
        expect(owners.matchesRoute(incoming, agPath)).toBe(true);
        expect(owners.matchesRoute(incoming, tiPath)).toBe(true);
        expect(owners.exactClaimStats()).toEqual({ claims: 5, resolved: 5, payloadMissing: 0, ambiguous: 0, unverified: 0 });
      } finally { overflow.close(); }
    }
  });

  it('keeps rank-2 route owners when a lower-rank alias has an unresolved canton', () => {
    const slug = 'role-example-buchs';
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const exact = persistActiveRouteOwners({
      id: 'exact-ag-ti-owner',
      url: 'https://example.test/jobs/exact-ag-ti-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Exact role in Buchs',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: '/' + tiPath, canton: 'TI' }],
    });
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
        expect(routes.map(({ path }) => path).sort()).toEqual(
          [...allLocaleRoutePaths('AG', slug), tiPath].sort(),
        );
        expect(routes.every(({ job, path }) => job === exact && owners.matchesRoute(exact, path))).toBe(true);
        // Una scheda di rango più basso, con cantone ignoto, non toglie il rinvio.
        expect(owners.hasOneScopedOwner(exact, 'it', slug)).toBe(true);
      } finally { overflow.close(); }
    }
  });

  it('keeps same-rank unresolved canton claims fail-closed against exact path owners', () => {
    const slug = 'role-example-buchs';
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const exact = persistActiveRouteOwners({
      id: 'exact-ag-ti-owner',
      url: 'https://example.test/jobs/exact-ag-ti-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Exact role in Buchs',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: '/' + tiPath, canton: 'TI' }],
    });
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
        const routes = owners.pathScopedRoutes(slug);
        expect(routes.map(({ path }) => path).sort()).toEqual(
          (['en', 'de', 'fr'] as const).map((locale) => canonicalRoutePath(locale, 'AG', slug)).sort(),
        );
        expect(owners.hasRouteClaim(agPath)).toBe(true);
        expect(owners.hasRouteClaim(tiPath)).toBe(true);
        expect(owners.matchesRoute(exact, agPath)).toBe(false);
        expect(owners.matchesRoute(exact, tiPath)).toBe(false);
        expect(owners.hasOneScopedOwner(exact, 'it', slug)).toBe(false);
        expect(owners.hasOneScopedOwner(exact, 'de', slug)).toBe(true);
        expect(routes.every(({ job, path }) => job === exact && owners.matchesRoute(exact, path))).toBe(true);
        expect(owners.exactClaimStats()).toEqual({ claims: 5, resolved: 3, payloadMissing: 0, ambiguous: 2, unverified: 0 });
      } finally { overflow.close(); }
    }
  });

  it('keeps later exact owners fail-closed after a same-rank unresolved claim', () => {
    const slug = 'role-example-buchs';
    const agPath = buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, '');
    const tiPath = buildCanonicalJobDetailPath('it', 'TI', slug).replace(/^\/+|\/+$/g, '');
    const sgPath = buildCanonicalJobDetailPath('it', 'SG', slug).replace(/^\/+|\/+$/g, '');
    const initial = persistActiveRouteOwners({
      id: 'initial-ag-ti-owner',
      url: 'https://example.test/jobs/initial-ag-ti-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Initial role in Buchs',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: '/' + tiPath, canton: 'TI' }],
    });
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
    const later = persistActiveRouteOwners({
      id: 'later-sg-owner',
      url: 'https://example.test/jobs/later-sg-owner',
      slug,
      slugByLocale: { it: slug },
      title: 'Later role in Buchs SG',
      location: 'Buchs',
      canton: 'SG',
      routeOwners: [],
    });
    const overflow = new ExpiredSliceOverflow<typeof initial>();
    const owners = new ExpiredArchiveOwnerIndex(new Map<string, typeof initial>(), overflow, (candidate) => candidate === slug);
    try {
      owners.add([initial, unresolved, later], 1, () => 1);
      const routes = owners.pathScopedRoutes(slug);
      expect(routes.map(({ path }) => path).sort()).toEqual(
        (['en', 'de', 'fr'] as const).flatMap((locale) => [
          canonicalRoutePath(locale, 'AG', slug),
          canonicalRoutePath(locale, 'SG', slug),
        ]).sort(),
      );
      expect(owners.hasRouteClaim(agPath)).toBe(true);
      expect(owners.hasRouteClaim(tiPath)).toBe(true);
      expect(owners.hasRouteClaim(sgPath)).toBe(true);
      expect(owners.matchesRoute(later, sgPath)).toBe(false);
      expect(owners.matchesRoute(later, canonicalRoutePath('en', 'SG', slug))).toBe(true);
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
    const ag = persistActiveRouteOwners({ ...common, canton: 'AG' });
    const sg = persistActiveRouteOwners({ ...common, canton: 'SG' });
    const primary = new Map<string, typeof ag>();
    const overflow = new ExpiredSliceOverflow<typeof ag>();
    const owners = new ExpiredArchiveOwnerIndex(primary, overflow, (candidate) => candidate === slug);
    try {
      owners.add([ag, sg], 1, () => 1);
      const routes = owners.pathScopedRoutes(slug);
      expect(routes.map(({ path }) => path).sort()).toEqual([
        ...allLocaleRoutePaths('AG', slug),
        ...allLocaleRoutePaths('SG', slug),
        canonicalRoutePath('it', 'TI', slug),
      ].sort());
      const legacyTiPath = canonicalRoutePath('it', 'TI', slug);
      expect(owners.hasRouteClaim(legacyTiPath)).toBe(true);
      expect(routes.filter(({ path }) => path === legacyTiPath)).toHaveLength(1);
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

  it('gives a path two postings claim to neither, however often they claim it', () => {
    const overflow = new ExpiredSliceOverflow<{ id: string; company: string; title: string; description: string }>();
    const payloads = new HistoricalArchivePayloads(overflow);
    const first = { id: '1', company: 'Acme', title: 'Cuoco', description: 'one' };
    try {
      payloads.retain('first', ['shared', 'own'], first, 1);
      payloads.retain('second', ['shared'], { ...first, id: '2' }, 2);
      payloads.retain('first', ['shared', 'own'], { ...first }, 3);
      payloads.finishRetention();
      expect(payloads.take('shared')).toBeUndefined();
      expect(payloads.take('own')).toEqual(first);
    } finally { overflow.close(); }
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

  it('counts spill cache misses and read calls separately from hits and absent aliases', () => {
    const index = new ExpiredSliceOverflow<{ title: string }>();
    const read = vi.spyOn(fs, 'readSync');
    try {
      const job = { title: 'Spilled' };
      index.add(['first', 'second'], job, 0);
      expect(index.get('missing')).toBeUndefined();
      expect(index.cacheMissCount).toBe(0);
      expect(index.diskReadCount).toBe(0);
      expect(index.get('first')).toEqual(job);
      expect(index.get('second')).toEqual(job);
      expect(index.cacheMissCount).toBe(1);
      expect(index.diskReadCount).toBe(read.mock.calls.length);
      index.delete('first');
      expect(index.get('second')).toEqual(job);
      expect(index.cacheMissCount).toBe(2);
      expect(index.diskReadCount).toBe(read.mock.calls.length);
      expect(index.diskReadCount).toBeGreaterThanOrEqual(2);
    } finally { read.mockRestore(); index.close(); }
  });

  it('parses a record once for all its scattered aliases while a budget is set', () => {
    const index = new ExpiredSliceOverflow<{ title: string }>();
    try {
      index.add(['a1', 'a2', 'a3'], { title: 'A' }, 0);
      index.add(['b1', 'b2'], { title: 'B' }, 0);
      index.keepParsed(1_000);
      // The sweep's own sequence: read the alias, then delete it.
      const titles = ['a1', 'b1', 'a2', 'b2', 'a3'].map((slug) => {
        const title = index.get(slug)?.title;
        index.delete(slug);
        return title;
      });
      expect(titles).toEqual(['A', 'B', 'A', 'B', 'A']);
      expect(index.cacheMissCount).toBe(2);
      expect(index.parsedCacheBytes).toBe(0);
      expect(index.size).toBe(0);
    } finally { index.close(); }
  });

  it('never keeps more parsed JSON than the budget, dropping the least recently read record', () => {
    const index = new ExpiredSliceOverflow<{ title: string }>();
    try {
      const record = Buffer.byteLength(`${JSON.stringify({ title: 'A' })}\n`);
      for (const title of ['A', 'B', 'C']) index.add([`${title}1`, `${title}2`], { title }, 0);
      index.add(['big'], { title: 'x'.repeat(10 * record) }, 0);
      index.keepParsed(2 * record);
      for (const slug of ['A1', 'B1', 'A2', 'C1']) {
        index.get(slug);
        expect(index.parsedCacheBytes).toBeLessThanOrEqual(2 * record);
      }
      expect(index.cacheMissCount).toBe(3);
      index.get('A1'); // read after B: still there
      expect(index.cacheMissCount).toBe(3);
      index.get('B1'); // dropped by C
      expect(index.cacheMissCount).toBe(4);
      // A record above the budget alone replaces the others, as without a budget.
      expect(index.get('big')?.title).toHaveLength(10 * record);
      expect(index.parsedCacheBytes).toBeGreaterThan(10 * record);
      index.get('A1');
      expect(index.parsedCacheBytes).toBe(record);
    } finally { index.close(); }
  });

  it('hands out no earlier row after a budget change, and holds a record a later consumer retained', () => {
    const index = new ExpiredSliceOverflow<{ title: string }>();
    try {
      index.add(['a', 'b'], { title: 'A' }, 0);
      const before = index.get('a');
      index.keepParsed(1_000);
      const during = index.get('a');
      expect(during).not.toBe(before);
      expect(index.retain('a', '\0/path')).toBe(true);
      expect(index.retain('a', '\0/path')).toBe(true);
      index.delete('a');
      index.delete('a');
      index.delete('b');
      // Two aliases gone, one reference left: same record, no second parse.
      expect(index.get('\0/path')).toBe(during);
      index.keepParsed(0);
      expect(index.parsedCacheBytes).toBe(0);
      expect(index.get('\0/path')).toEqual({ title: 'A' });
    } finally { index.close(); }
  });

  it('gives the expired sweep, and only the sweep, a parsed-record budget', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const calls = [...source.matchAll(/archiveOverflow\.keepParsed\(([^;]*)\);/g)];
    expect(calls.map(([, budget]) => budget)).toEqual(["intFromEnv('EXPIRED_SWEEP_PARSED_BYTES', 8_000_000)", '0']);
    const loop = source.indexOf('expiredSlugIndex < expiredSweepTasks.length; expiredSlugIndex++');
    expect(calls[0].index).toBeGreaterThan(source.indexOf('const expiredSweepTasks: ExpiredSweepTask[] = [];'));
    expect(calls[0].index).toBeLessThan(loop);
    expect(calls[1].index).toBeGreaterThan(loop);
    expect(calls[1].index).toBeLessThan(source.indexOf('historicalArchivePayloads.finishRetention();'));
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

  it('answers from the bytes read ahead, once, and reads the rest as before', async () => {
    const index = new ExpiredSliceOverflow<{ title: string }>();
    const read = vi.spyOn(fs, 'readSync');
    try {
      index.keepParsed(1_000_000);
      for (const name of ['a', 'b', 'c']) index.add([name, `${name}-alias`], { title: `Archive ${name}` }, 0);
      await index.readAhead(['a', 'a-alias', 'b', 'unknown']);
      expect(index.diskReadCount).toBe(2);
      expect([index.get('a'), index.get('b')]).toEqual([{ title: 'Archive a' }, { title: 'Archive b' }]);
      expect(index.get('a-alias')).toBe(index.get('a'));
      expect(read).not.toHaveBeenCalled();
      expect(index.get('c')).toEqual({ title: 'Archive c' });
      expect(read).toHaveBeenCalledTimes(1);
      const bytes = index.bytesRead;
      await index.readAhead(['a', 'b', 'c']);
      expect(index.bytesRead).toBe(bytes);
    } finally { vi.restoreAllMocks(); index.close(); }
  });

  it('stops reading ahead at the byte budget and drops the bytes with the last alias', async () => {
    const index = new ExpiredSliceOverflow<{ title: string }>();
    const read = vi.spyOn(fs, 'readSync');
    const held = () => (index as unknown as { ahead: Map<object, Buffer> }).ahead.size;
    try {
      for (const name of ['a', 'b', 'c']) index.add([name, `${name}-alias`], { title: `Archive ${name}` }, 0);
      const recordBytes = Buffer.byteLength(JSON.stringify({ title: 'Archive a' })) + 1;
      await index.readAhead(['a', 'b', 'c'], recordBytes * 2);
      expect(held()).toBe(2);
      index.delete('a');
      expect(held()).toBe(2);
      index.delete('a-alias');
      expect(held()).toBe(1);
      expect(index.get('b')).toEqual({ title: 'Archive b' });
      expect(held()).toBe(0);
      expect(read).not.toHaveBeenCalled();
      expect(index.get('c')).toEqual({ title: 'Archive c' });
      expect(read).toHaveBeenCalledTimes(1);
    } finally { vi.restoreAllMocks(); index.close(); }
  });

  it('serves the surviving alias of a deleted record and fails closed on truncated data', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-overflow-ahead-'));
    const index = new ExpiredSliceOverflow<{ title: string }>(parent);
    try {
      index.add(['gone', 'kept'], { title: 'Archive' }, 0);
      index.add(['late'], { title: 'Late' }, 0);
      await index.readAhead(['gone', 'late']);
      index.delete('gone');
      expect(index.get('gone')).toBeUndefined();
      expect(index.get('kept')).toEqual({ title: 'Archive' });
      const owned = path.join(parent, fs.readdirSync(parent)[0]);
      fs.truncateSync(path.join(owned, 'records.jsonl'), 1);
      await index.readAhead(['late']);
      expect(() => index.get('late')).toThrow('Incomplete expired slice overflow read');
    } finally { index.close(); fs.rmdirSync(parent); }
  });
});
