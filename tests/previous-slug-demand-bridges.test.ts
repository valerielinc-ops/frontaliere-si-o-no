// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildActiveJobBridgePathPlan,
  collectActiveCurrentJobSlugLeaves,
  extendPreviousSlugsForDemand,
  emitActiveJobCanonAliases,
  planActiveJobCanonAliases,
  classifyBridgePathsFromFinalWorkerMap,
  type ActiveJobSlugMapRow,
} from '../build-plugins/shared/jobCanonBridgePaths';
import { createPreviousJobAliasOwnership } from '../build-plugins/shared/previousJobAliasOwnership';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { buildGscDemandEvidence } from '../build-plugins/shared/trafficEvidenceFilter';

const OLD = 'farmacista-affoltern-medbase';

function zhJob(id: string, overrides: Partial<ActiveJobSlugMapRow> = {}): ActiveJobSlugMapRow {
  return {
    id,
    slug: `current-it-${id}`,
    canton: 'ZH',
    slugByLocale: {
      it: `current-it-${id}`, en: `current-en-${id}`, de: `current-de-${id}`, fr: `current-fr-${id}`,
    },
    previousSlugsByLocale: { it: [OLD] },
    ...overrides,
  };
}

function demandFor(paths: string[], active = true) {
  const set = new Set(paths.map((p) => p.replace(/\/+$/, '')));
  return {
    active,
    hasImpressions: (candidates: readonly string[]) => candidates.some((c) => set.has(c.replace(/\/+$/, ''))),
  };
}

function plan(jobs: ActiveJobSlugMapRow[]) {
  return buildActiveJobBridgePathPlan(jobs, { winners: {}, reservedHubSlugs: new Set() });
}

function bridgeAt(jobs: ActiveJobSlugMapRow[], locale: string, bridgePath: string) {
  const key = bridgePath.replace(/^\/+|\/+$/g, '');
  return plan(jobs).bridgePaths.find((b) => b.locale === locale && b.path.replace(/^\/+|\/+$/g, '') === key);
}

describe('previousSlug demand bridges (G1-S5, option C)', () => {
  const sample = zhJob('a');
  const dePath = buildCanonicalJobDetailPath('de', sample, OLD, 'ZH');

  it('has no bridge today at the canton path of a locale that does not list the slug', () => {
    expect(bridgeAt([zhJob('a')], 'de', dePath)).toBeUndefined();
    expect(bridgeAt([zhJob('a')], 'it', buildCanonicalJobDetailPath('it', sample, OLD, 'ZH'))?.kind).toBe('previousSlug');
  });

  it('adds a bridge to the active canonical page for a demanded path only', () => {
    const jobs = [zhJob('a')];
    const result = extendPreviousSlugsForDemand(jobs, {
      demand: demandFor([dePath]),
      reservedHubSlugs: new Set(),
    });
    expect(result.added).toBe(1);
    expect(jobs[0].previousSlugsByLocale).toEqual({ it: [OLD], de: [OLD] });

    const bridge = bridgeAt(jobs, 'de', dePath);
    expect(bridge).toMatchObject({
      kind: 'previousSlug',
      locale: 'de',
      slug: OLD,
      canton: 'ZH',
      targetPath: buildCanonicalJobDetailPath('de', jobs[0], 'current-de-a', 'ZH'),
      sourceJobIdentifier: 'a',
    });
    // No chain: the target is the final active page, not another bridge.
    const bridgePaths = new Set(plan(jobs).bridgePaths.map((b) => b.path.replace(/^\/+|\/+$/g, '')));
    expect(bridgePaths.has(bridge!.targetPath.replace(/^\/+|\/+$/g, ''))).toBe(false);
    // en/fr paths have no demand: still no bridge there.
    expect(bridgeAt(jobs, 'en', buildCanonicalJobDetailPath('en', jobs[0], OLD, 'ZH'))).toBeUndefined();
    expect(bridgeAt(jobs, 'fr', buildCanonicalJobDetailPath('fr', jobs[0], OLD, 'ZH'))).toBeUndefined();
  });

  it('leaves the stub path untouched without demand', () => {
    const jobs = [zhJob('a')];
    const before = JSON.stringify(jobs);
    const result = extendPreviousSlugsForDemand(jobs, {
      demand: demandFor(['/de/jobs-in-zurich/unrelated-slug']),
      reservedHubSlugs: new Set(),
    });
    expect(result.added).toBe(0);
    expect(JSON.stringify(jobs)).toBe(before);
    expect(bridgeAt(jobs, 'de', dePath)).toBeUndefined();
  });

  it('adds nothing when the evidence is dormant, even for a path that would otherwise qualify', () => {
    const jobs = [zhJob('a')];
    const before = JSON.stringify(jobs);
    expect(extendPreviousSlugsForDemand(jobs, {
      demand: demandFor([dePath], false),
      reservedHubSlugs: new Set(),
    }).added).toBe(0);
    expect(JSON.stringify(jobs)).toBe(before);
    // The real dormant evidence object (missing evidence-index) behaves the same.
    const dormant = buildGscDemandEvidence(null);
    expect(dormant.active).toBe(false);
    expect(extendPreviousSlugsForDemand(jobs, { demand: dormant, reservedHubSlugs: new Set() }).added).toBe(0);
  });

  it('does not touch TI jobs, the current slug, reserved hubs or a locale that already lists the slug', () => {
    const ti = zhJob('t', { canton: 'TI' });
    const listed = zhJob('l', { previousSlugsByLocale: { it: [OLD], de: [OLD] } });
    const current = zhJob('c', { previousSlugsByLocale: { it: ['current-de-c'] } });
    const hub = zhJob('h', { previousSlugsByLocale: { it: ['infermieri'] } });
    const jobs = [ti, listed, current, hub];
    const demand = demandFor([
      buildCanonicalJobDetailPath('de', ti, OLD, 'TI'),
      buildCanonicalJobDetailPath('de', listed, OLD, 'ZH'),
      buildCanonicalJobDetailPath('de', current, 'current-de-c', 'ZH'),
      buildCanonicalJobDetailPath('de', hub, 'infermieri', 'ZH'),
    ]);
    const before = JSON.stringify(jobs);
    expect(extendPreviousSlugsForDemand(jobs, { demand, reservedHubSlugs: new Set(['infermieri']) }).added).toBe(0);
    expect(JSON.stringify(jobs)).toBe(before);
  });

  it('keeps one deterministic winner when several jobs of the canton claim the slug, whatever the input order', () => {
    const build = () => [zhJob('a'), zhJob('b'), zhJob('c')];
    const demand = demandFor([dePath]);
    const run = (jobs: ActiveJobSlugMapRow[]) => {
      extendPreviousSlugsForDemand(jobs, { demand, reservedHubSlugs: new Set() });
      return bridgeAt(jobs, 'de', dePath);
    };
    const first = run(build());
    const again = run(build());
    const reversed = run(build().reverse());
    expect(first?.sourceJobIdentifier).toBeTruthy();
    expect(again?.sourceJobIdentifier).toBe(first?.sourceJobIdentifier);
    expect(reversed?.sourceJobIdentifier).toBe(first?.sourceJobIdentifier);
    expect(reversed?.targetPath).toBe(first?.targetPath);
    // Existing rule: equal Jaccard scores break on the lexicographically smallest job identifier.
    expect(first?.sourceJobIdentifier).toBe('a');
  });

  it('keeps jobs of another canton on their own section path', () => {
    const ge = zhJob('g', { canton: 'GE' });
    const jobs = [zhJob('a'), ge];
    const geDePath = buildCanonicalJobDetailPath('de', ge, OLD, 'GE');
    extendPreviousSlugsForDemand(jobs, { demand: demandFor([dePath, geDePath]), reservedHubSlugs: new Set() });
    expect(bridgeAt(jobs, 'de', dePath)?.sourceJobIdentifier).toBe('a');
    expect(bridgeAt(jobs, 'de', geDePath)?.sourceJobIdentifier).toBe('g');
    expect(geDePath).not.toBe(dePath);
  });

  it('is wired into the jobs SEO plugin before the Worker-map reconciliation and logs the count', () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '../build-plugins/jobsSeoPagesPlugin.ts'), 'utf8');
    const extend = source.indexOf('extendPreviousSlugsForDemand(activeBridgeJobs');
    const reconcile = source.indexOf('reconcileFinalWorkerSlugMapRows(\n');
    const planCall = source.indexOf('buildActiveJobBridgePathPlan(activeBridgeJobs');
    expect(extend).toBeGreaterThan(0);
    expect(extend).toBeLessThan(reconcile);
    expect(reconcile).toBeLessThan(planCall);
    expect(source).toContain('previousSlug demand bridges: ${demandPreviousSlugBridgesPlanned}');
    expect(source).toContain("evidence: ${gscDemand.active ? 'active' : 'dormant'}");
  });
});

describe('previous-slug ownership at an exact archived route', () => {
  const crew = 'crew-member-mcdonald-s-switzerland-bern';
  const nations = 'nazioni-unite-mcdonald-s-switzerland-bern';
  const exactPaths = [['de', crew], ['de', nations], ['en', nations], ['fr', crew], ['fr', nations]] as const;
  const activeUrl = 'https://jobs.mcdonalds.ch/fr-ch/crew/job/P8-317314-1';
  const archiveUrl = 'https://jobs.mcdonalds.ch/fr-ch/crew/job/p8-317315-1';
  const archive = {
    id: 'mcdonald-s-switzerland-98e045590fab',
    slug: crew,
    sourceIdentity: `url:${archiveUrl}`,
    sourceIdentityHistory: [{ sourceIdentity: `url:${activeUrl.toLowerCase()}` }],
    title: 'Crew', company: 'McDonald’s Switzerland', location: 'Bern', canton: 'BE',
    previousSlugsByLocale: { de: [crew, nations], en: [nations], fr: [crew, nations] },
  };
  const active = zhJob('mcdonald-s-switzerland-898ad0ee39bb', {
    url: activeUrl, canton: 'BE',
    previousSlugsByLocale: { de: [crew, nations], en: [nations], fr: [crew, nations] },
  });

  function compare(
    jobs: ActiveJobSlugMapRow[],
    records: typeof archive[] = [archive],
    registry?: Parameters<typeof createPreviousJobAliasOwnership>[1],
  ) {
    const guard = createPreviousJobAliasOwnership(new Set([crew, nations]), registry);
    for (const row of records) for (const leaf of [crew, nations]) guard.observeArchive(row, leaf);
    const unguarded = plan(jobs);
    const rendered = buildActiveJobBridgePathPlan(jobs, {
      winners: {}, reservedHubSlugs: new Set(), admitPreviousJobAlias: guard.admitRendered,
    });
    const aliases = new Map<string, string>();
    emitActiveJobCanonAliases(jobs.map(({ url: _url, ...serialized }) => serialized), {
      winners: {}, reservedHubSlugs: new Set(), entryForSlug: () => undefined,
      admitPreviousJobAlias: guard.admitWorker,
      admitDestination: guard.admitWorkerDestination,
      emitAlias: (slug, locale, target) => aliases.set(`${locale}:${slug}`, target),
    });
    return { unguarded, rendered, aliases, guard };
  }

  it('rejects all five rival postings even when archive merge history names the active URL', () => {
    const { unguarded, rendered, aliases, guard } = compare([active]);
    for (const [locale, leaf] of exactPaths) {
      const route = buildCanonicalJobDetailPath(locale, 'BE', leaf);
      expect(unguarded.bridgePaths.some(({ path }) => path === route)).toBe(true);
      expect(rendered.bridgePaths.some(({ path }) => path === route)).toBe(false);
      expect(aliases.has(`${locale}:${leaf}`)).toBe(false);
      expect(guard.canRestoreArchive(leaf, route, archive)).toBe(true);
      expect(guard.canRestoreArchive(leaf, route, active)).toBe(false);
    }
    expect(rendered.activeCanonicalPaths).toEqual(unguarded.activeCanonicalPaths);
  });

  it('keeps the same posting across trailing-slash normalization and an exact active canonical winner', () => {
    const matching = { ...active, id: archive.id, url: `${archiveUrl}/` };
    const same = compare([matching]);
    expect(same.rendered.bridgePaths).toEqual(same.unguarded.bridgePaths);
    expect(same.aliases.has(`de:${crew}`)).toBe(true);
    const canonical = { ...active, slugByLocale: { ...active.slugByLocale, de: crew } };
    const direct = compare([canonical]);
    const route = buildCanonicalJobDetailPath('de', 'BE', crew);
    expect(direct.rendered.activeCanonicalPaths.has(route.replace(/^\/+|\/+$/g, ''))).toBe(true);
    expect(direct.aliases.has(`de:${crew}`)).toBe(false);
  });

  it('requires exact locale and canton registry proof for an unlocalized master archive slug', () => {
    const legacyArchive = { ...archive, previousSlugsByLocale: { de: [], en: [], fr: [] } };
    const frRoute = buildCanonicalJobDetailPath('fr', 'BE', crew);
    const deOtherCanton = buildCanonicalJobDetailPath('de', 'ZH', crew);
    const { rendered, guard } = compare([active], [legacyArchive], (locale, leaf) => {
      if (leaf !== crew) return undefined;
      if (locale === 'fr') return frRoute;
      if (locale === 'de') return deOtherCanton;
      return undefined;
    });
    expect(guard.canRestoreArchive(crew, frRoute, legacyArchive)).toBe(true);
    expect(rendered.bridgePaths.some(({ path }) => path === frRoute)).toBe(false);
    expect(rendered.bridgePaths.some(({ path }) => path === buildCanonicalJobDetailPath('de', 'BE', crew))).toBe(true);
  });

  it('keeps case-sensitive path and query tokens distinct even when the coarse job ID collides', () => {
    const differentCase = { ...active, id: archive.id, url: archiveUrl.replace('p8-', 'P8-') };
    const caseResult = compare([differentCase]);
    expect(caseResult.aliases.has(`de:${crew}`)).toBe(false);
    const provider = 'https://careers.example.com/jobs?jobId=PostingAbc12345';
    const queryArchive = { ...archive, sourceIdentity: `url:${provider}` };
    const queryResult = compare([{ ...active, id: archive.id, url: provider.replace('Abc', 'abc') }], [queryArchive]);
    expect(queryResult.aliases.has(`de:${crew}`)).toBe(false);
  });

  it('preserves an unrelated scoped alias and holds conflicting exact archive claims', () => {
    const rival = { ...archive, id: 'cc-other', sourceIdentity: `url:${activeUrl}` };
    const otherCanton = { ...active, canton: 'ZH' };
    const { rendered, aliases, guard } = compare([otherCanton], [archive, rival]);
    expect(rendered.bridgePaths.find(({ path }) => path === buildCanonicalJobDetailPath('de', 'ZH', crew))).toBeDefined();
    expect(aliases.has(`de:${crew}`)).toBe(true);
    const held = compare([active], [archive, rival]);
    const route = buildCanonicalJobDetailPath('de', 'BE', crew);
    expect(held.aliases.has(`de:${crew}`)).toBe(false);
    expect(held.guard.canRestoreArchive(crew, route, archive)).toBe(false);
    expect(guard.rejected.size).toBe(0);
  });
});


describe('cross-locale aliases at verified archive paths', () => {
  const oldSlug = 'crew-mcdonald-s-switzerland-bern';
  const claimedUrl = 'https://careers.mcdonalds.ch/jobs/P8-317315-1';
  const archive = {
    id: 'archived-crew',
    slug: oldSlug,
    sourceIdentity: `url:${claimedUrl}`,
    title: 'Crew', company: 'McDonald’s Switzerland', location: 'Bern', canton: 'BE',
    slugByLocale: { en: oldSlug },
  };
  const active = zhJob('active-job', {
    url: 'https://careers.mcdonalds.ch/jobs/P8-317314-1',
    canton: 'BE',
    slugByLocale: { en: 'current-bern-en', fr: oldSlug, de: 'current-bern-de' },
    previousSlugsByLocale: {},
  });

  function run(jobs: ActiveJobSlugMapRow[], records: typeof archive[], emitsPage = true) {
    const leaves = collectActiveCurrentJobSlugLeaves(jobs);
    for (const record of records) expect(leaves.has(record.slug)).toBe(true);
    const guard = createPreviousJobAliasOwnership(new Set(), undefined, leaves);
    for (const record of records) guard.observeArchive(record, record.slug);
    guard.observeCrossLocaleTargets(jobs, (route) => emitsPage && route === '/en/find-jobs-bern/current-bern-en/');
    const common = {
      winners: {}, reservedHubSlugs: new Set<string>(),
      admitCrossLocaleDestination: guard.admitCrossLocaleDestination,
    };
    const rendered = buildActiveJobBridgePathPlan(jobs, common);
    const plan = planActiveJobCanonAliases(rendered, () => undefined, undefined, undefined, guard.admitCrossLocaleDestination);
    const aliases = new Map<string, string>();
    emitActiveJobCanonAliases(jobs.map(({ url: _url, ...serialized }) => serialized), {
      ...common, entryForSlug: () => undefined,
      emitAlias: (slug, locale, target) => aliases.set(`${locale}:${slug}`, target),
    });
    return { aliases, rendered, plan };
  }

  it('rejects a rival from a foreign canonical and preserves unrelated locales and unowned leaves', () => {
    const noArchive = run([active], []);
    expect(noArchive.aliases.get(`en:${oldSlug}`)).toBe('/en/find-jobs-bern/current-bern-en');
    const guarded = run([active], [archive]);
    expect(guarded.aliases.has(`en:${oldSlug}`)).toBe(false);
    const tiPath = buildCanonicalJobDetailPath('en', 'TI', oldSlug);
    expect(guarded.rendered.bridgePaths.some(row => row.path === tiPath)).toBe(true);
    expect(guarded.plan.aliases.some(row => row.locale === 'en' && row.slug === oldSlug)).toBe(false);
    const classification = classifyBridgePathsFromFinalWorkerMap(
      guarded.rendered.bridgePaths, new Map(), new Set([String(active.id)]),
      guarded.plan.ambiguousCantonKeys, guarded.rendered.activeRouteSlugKeys,
    );
    expect(classification.keepBridge.has(tiPath)).toBe(true);
    expect(guarded.aliases.get(`de:${oldSlug}`)).toBe(noArchive.aliases.get(`de:${oldSlug}`));
    expect(guarded.aliases.get(`de:${oldSlug}`)).toBeDefined();
    expect(guarded.rendered.activeCanonicalPaths).toEqual(noArchive.rendered.activeCanonicalPaths);
  });

  it('preserves a proven same-owner destination and holds unsettled canonical or archive ownership', () => {
    const matching = { ...active, url: claimedUrl };
    const same = run([matching], [archive]);
    expect(same.aliases.get(`en:${oldSlug}`)).toBe('/en/find-jobs-bern/current-bern-en');
    expect(run([matching], [archive], false).aliases.has(`en:${oldSlug}`)).toBe(false);
    const competing = { ...active, id: 'rival-at-same-path', slugByLocale: { ...active.slugByLocale, fr: 'rival-fr' } };
    expect(run([matching, competing], [archive]).aliases.has(`en:${oldSlug}`)).toBe(false);
    const otherArchive = { ...archive, id: 'other-archive', sourceIdentity: `url:${active.url}` };
    expect(run([matching], [archive, otherArchive]).aliases.has(`en:${oldSlug}`)).toBe(false);
  });
});

describe('path-keyed archived owners with a shared locale+slug', () => {
  it('keeps both exact archive paths and refuses a slug-only Worker destination', () => {
    const slug = 'role-buchs-shared';
    const archived = {
      id: 'same-buchs-posting',
      url: 'https://example.test/jobs/same-buchs-posting',
      sourceIdentity: 'url:https://example.test/jobs/same-buchs-posting',
      slug,
      slugByLocale: { it: slug },
      title: 'Role in Buchs',
      company: 'Example AG',
      location: 'Buchs',
      canton: 'AG',
      routeOwners: [{
        locale: 'it',
        slug,
        path: buildCanonicalJobDetailPath('it', 'TI', slug).replace(/\/+$/, ''),
        canton: 'TI',
      }],
    };
    const guard = createPreviousJobAliasOwnership(new Set([slug]));
    guard.observeArchive(archived, slug);

    expect(guard.archiveLeaves.has(slug)).toBe(true);
    expect(guard.admitWorkerDestination('it', slug, buildCanonicalJobDetailPath('it', 'AG', 'another-job'))).toBe(false);
    expect(guard.admitWorkerDestination('it', slug, buildCanonicalJobDetailPath('it', 'TI', 'another-job'))).toBe(false);
    expect(guard.admitCrossLocaleDestination('it', slug, buildCanonicalJobDetailPath('en', 'AG', 'another-job'))).toBe(false);
  });
});
