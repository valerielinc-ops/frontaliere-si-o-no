import { describe, expect, it } from 'vitest';
import { summarizeBackfillDryRun } from '../scripts/ci/summarize-backfill-dry-run.mjs';

type OwnerMap = Record<string, string[]>;

function evidence(beforeOwners: OwnerMap, afterOwners: OwnerMap, unknownBefore: string[] = [], unknownAfter: string[] = []) {
  const beforeRoutes = new Set([...Object.keys(beforeOwners), ...unknownBefore]);
  const afterRoutes = new Set([...Object.keys(afterOwners), ...unknownAfter]);
  const restoredRoutes = [...afterRoutes].filter((route) => !beforeRoutes.has(route)).sort();
  const lost = [...beforeRoutes].filter((route) => !afterRoutes.has(route)).sort();
  const ownerChanged = [...Object.keys(beforeOwners)]
    .filter((route) => afterOwners[route]
      && !unknownBefore.includes(route)
      && !unknownAfter.includes(route)
      && JSON.stringify([...beforeOwners[route]].sort()) !== JSON.stringify([...afterOwners[route]].sort()))
    .sort();
  const collisionsBefore = Object.entries(beforeOwners)
    .filter(([, owners]) => owners.length > 1).map(([route]) => route).sort();
  const collisionsAfter = Object.entries(afterOwners)
    .filter(([, owners]) => owners.length > 1).map(([route]) => route).sort();
  const collisionsBeforeSet = new Set(collisionsBefore);
  const introducedCollisions = collisionsAfter.filter((route) => !collisionsBeforeSet.has(route));

  return {
    complete: unknownBefore.length === 0 && unknownAfter.length === 0,
    routesBefore: Object.entries(beforeOwners).map(([route, owners]) => ({ route, owners })),
    routesAfter: Object.entries(afterOwners).map(([route, owners]) => ({ route, owners })),
    restoredRoutes,
    lost,
    ownerChanged,
    collisionsBefore,
    collisionsAfter,
    introducedCollisions,
    unknownOwnerRoutesBefore: unknownBefore,
    unknownOwnerRoutesAfter: unknownAfter,
  };
}

function report(crawlerKey: string, before: OwnerMap, after: OwnerMap, options: {
  unknownBefore?: string[];
  unknownAfter?: string[];
  peakRssBytes?: number;
} = {}) {
  const routeEvidence = evidence(before, after, options.unknownBefore, options.unknownAfter);
  return {
    schemaVersion: 1,
    crawlerKey,
    complete: routeEvidence.complete,
    elapsedMs: 125,
    peakRssBytes: options.peakRssBytes ?? 1024,
    result: { routeEvidence },
  };
}

describe('summarize expired-backfill dry-run evidence', () => {
  it('accepts a complete workset when every route retains its owner', () => {
    const summary = summarizeBackfillDryRun({
      expectedKeys: ['coop-ticino', 'acme'],
      reports: [
        report('coop-ticino', { 'it:old-route': ['coop:posting-1'] }, {
          'it:old-route': ['coop:posting-1'],
          'de:restored-route': ['coop:posting-1'],
        }),
        report('acme', { 'it:acme-route': ['acme:posting-1'] }, {
          'it:acme-route': ['acme:posting-1'],
        }),
      ],
    });

    expect(summary.complete).toBe(true);
    expect(summary.missing).toEqual([]);
    expect(summary.restored).toBe(1);
    expect(summary.lost).toBe(0);
    expect(summary.ownerChanged).toBe(0);
  });

  it('reports introduced route collisions and aggregates peak RSS', () => {
    const summary = summarizeBackfillDryRun({
      expectedKeys: ['coop-ticino', 'acme'],
      reports: [
        report('coop-ticino', { 'it:old-route': ['coop:posting-1'] }, {
          'it:old-route': ['coop:posting-1'],
          'de:restored-route': ['coop:posting-1'],
        }, { peakRssBytes: 4096 }),
        report('acme', { 'it:shared': ['acme:posting-1'] }, {
          'it:shared': ['acme:posting-1', 'acme:posting-2'],
        }, { peakRssBytes: 8192 }),
      ],
    });

    expect(summary.complete).toBe(false);
    expect(summary.missing).toEqual([]);
    expect(summary.restored).toBe(1);
    expect(summary.restoredRoutes).toContainEqual({ crawlerKey: 'coop-ticino', route: 'de:restored-route' });
    expect(summary.collisions).toEqual({ before: 0, after: 1, introduced: 1 });
    expect(summary.lost).toBe(0);
    expect(summary.ownerChanged).toBe(1);
    expect(summary.peakRssBytes).toBe(8192);
  });

  it('rejects a missing crawler report and an interrupted workset', () => {
    const summary = summarizeBackfillDryRun({
      expectedKeys: ['coop-ticino'],
      reports: [],
      runComplete: false,
    });

    expect(summary.complete).toBe(false);
    expect(summary.runComplete).toBe(false);
    expect(summary.missing).toEqual(['coop-ticino']);
    expect(summary.errors).toContain('missing crawler reports: coop-ticino');
  });

  it('rejects an empty expected workset instead of treating zero reports as complete', () => {
    const summary = summarizeBackfillDryRun({ expectedKeys: [], reports: [] });

    expect(summary.complete).toBe(false);
    expect(summary.errors).toContain('expected workset is empty');
  });

  it('rejects a route that would be lost from the active plus expired route set', () => {
    const summary = summarizeBackfillDryRun({
      expectedKeys: ['coop-ticino'],
      reports: [report('coop-ticino', { 'it:kept-route': ['coop:posting-1'] }, {})],
    });

    expect(summary.complete).toBe(false);
    expect(summary.lost).toBe(1);
    expect(summary.lostRoutes).toEqual([{ crawlerKey: 'coop-ticino', route: 'it:kept-route' }]);
  });

  it('rejects a route whose stable owner changes between snapshots', () => {
    const summary = summarizeBackfillDryRun({
      expectedKeys: ['coop-ticino'],
      reports: [report('coop-ticino', { 'it:shared-route': ['coop:posting-old'] }, {
        'it:shared-route': ['coop:posting-new'],
      })],
    });

    expect(summary.complete).toBe(false);
    expect(summary.ownerChanged).toBe(1);
    expect(summary.ownerChangedRoutes).toEqual([{ crawlerKey: 'coop-ticino', route: 'it:shared-route' }]);
  });

  it('keeps route evidence incomplete when a served route has no stable owner', () => {
    const summary = summarizeBackfillDryRun({
      expectedKeys: ['coop-ticino'],
      reports: [report('coop-ticino', {}, {}, { unknownBefore: ['it:ambiguous-route'] })],
    });

    expect(summary.complete).toBe(false);
    expect(summary.unknownOwnerRoutes).toEqual([
      { crawlerKey: 'coop-ticino', phase: 'before', route: 'it:ambiguous-route' },
    ]);
  });

  it('rejects route metrics that do not match the full before/after snapshots', () => {
    const incomplete = report('coop-ticino', { 'it:kept-route': ['coop:posting-1'] }, {});
    incomplete.result.routeEvidence.lost = [];
    const summary = summarizeBackfillDryRun({
      expectedKeys: ['coop-ticino'],
      reports: [incomplete],
    });

    expect(summary.complete).toBe(false);
    expect(summary.errors).toContain('coop-ticino.lost does not match the route snapshots');
    expect(summary.lostRoutes).toEqual([{ crawlerKey: 'coop-ticino', route: 'it:kept-route' }]);
  });
});
