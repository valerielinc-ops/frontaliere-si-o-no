import { describe, expect, it } from 'vitest';
import { summarizeBackfillDryRun } from '../scripts/ci/summarize-backfill-dry-run.mjs';

const routes = (owner = 'id:coop-1', canton = 'TI') => [{
  routeKey: 'it:contabile-lugano',
  locale: 'it',
  slug: 'contabile-lugano',
  owners: [owner],
  cantons: [canton],
}];

function report(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    requestedKeys: ['coop-ticino'],
    processedKeys: ['coop-ticino'],
    missing: [],
    complete: true,
    elapsedSeconds: 4_800,
    totals: { lost: 0, ownerChanged: 0, historyCommits: 672, scannedCommits: 672 },
    reports: [{
      crawlerKey: 'coop-ticino',
      historyComplete: true,
      historyCommitCount: 672,
      scannedCommits: 672,
      historyBlobCount: 40,
      historyBlobParseCount: 40,
      lost: 0,
      ownerChanged: 0,
      ambiguousRoutes: 0,
      refusedRoutes: 0,
      ownershipConflicts: [],
      routesBefore: routes(),
      routesAfter: routes(),
    }],
    ...overrides,
  };
}

describe('backfill dry-run summary gate', () => {
  it('accepts a complete same-cutoff route-equivalence report at the elapsed budget', () => {
    const summary = summarizeBackfillDryRun(report(), {
      expectedKeys: ['coop-ticino'],
      expectedCommitsByKey: { 'coop-ticino': 672 },
    });
    expect(summary.complete).toBe(true);
    expect(summary.missing).toEqual([]);
    expect(summary.lost).toBe(0);
    expect(summary.ownerChanged).toBe(0);
    expect(summary.cantonLost).toBe(0);
    expect(summary.historyCommits).toBe(672);
    expect(summary.historyBlobCount).toBe(summary.historyBlobParseCount);
  });

  it('rejects a missing requested crawler even when the runner says complete', () => {
    const summary = summarizeBackfillDryRun(report({ reports: [], processedKeys: [] }), {
      expectedKeys: ['coop-ticino', 'missing-crawler'],
    });
    expect(summary.complete).toBe(false);
    expect(summary.missing).toEqual(['coop-ticino', 'missing-crawler']);
  });

  it('rejects a capped or partially scanned history', () => {
    const partial = report({ reports: [{
      ...report().reports[0],
      historyComplete: false,
      scannedCommits: 200,
    }] });
    const summary = summarizeBackfillDryRun(partial);
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/history walk is incomplete/);
    expect(summary.errors.join('\n')).toMatch(/do not cover the complete discovered history/);
  });

  it('rejects lost, reassigned, or canton-stripped route evidence', () => {
    const before = routes('id:coop-1', 'TI');
    const after = routes('id:coop-2', 'ZH');
    const summary = summarizeBackfillDryRun(report({
      reports: [{
        ...report().reports[0],
        routesBefore: [...before, {
          routeKey: 'de:buchhalter-lugano',
          locale: 'de',
          slug: 'buchhalter-lugano',
          owners: ['id:coop-1'],
          cantons: ['TI'],
        }],
        routesAfter: after,
        lost: 1,
        ownerChanged: 1,
      }],
    }));
    expect(summary.complete).toBe(false);
    expect(summary.lost).toBe(1);
    expect(summary.ownerChanged).toBe(1);
    expect(summary.cantonLost).toBe(2);
  });

  it('rejects duplicate blob parsing and elapsed time beyond the budget', () => {
    const summary = summarizeBackfillDryRun(report({
      elapsedSeconds: 4_801,
      reports: [{ ...report().reports[0], historyBlobParseCount: 41 }],
    }));
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/exceeds 4800/);
    expect(summary.errors.join('\n')).toMatch(/parsed more than once/);
  });
});
