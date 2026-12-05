// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildActiveJobBridgePathPlan,
  extendPreviousSlugsForDemand,
  type ActiveJobSlugMapRow,
} from '../build-plugins/shared/jobCanonBridgePaths';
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
