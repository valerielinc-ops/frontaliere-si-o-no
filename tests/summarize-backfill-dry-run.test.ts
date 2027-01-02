import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRouteEvidenceJsonl, summarizeBackfillDryRun } from '../scripts/ci/summarize-backfill-dry-run.mjs';
import { writeRouteEvidenceJsonl } from '../scripts/backfill-expired-from-history.mjs';

const routes = (owner = 'id:coop-1', canton = 'TI') => [{
  routeKey: '/cerca-lavoro-ticino/contabile-lugano',
  locale: 'it',
  slug: 'contabile-lugano',
  resolved: true,
  owners: [owner],
  ownerGroups: [{
    identities: owner === 'unknown' ? [] : [owner],
    proven: owner === 'unknown' ? [] : [owner],
    declared: [],
  }],
  cantons: [canton],
}];

function report(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    historySince: '2026-11-15T00:00:00Z',
    maxCommits: 0,
    requestedKeys: ['coop-ticino'],
    processedKeys: ['coop-ticino'],
    missing: [],
    complete: true,
    elapsedSeconds: 4_800,
    totals: { lost: 0, ownerChanged: 0, unresolvedRoutes: 0, historyCommits: 672, scannedCommits: 672 },
    reports: [{
      crawlerKey: 'coop-ticino',
      historyComplete: true,
      historyCommitCount: 672,
      scannedCommits: 672,
      historyBlobCount: 40,
      historyBlobParseCount: 40,
      lost: 0,
      ownerChanged: 0,
      cantonLost: 0,
      unresolvedRoutes: 0,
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
  it('accepts a complete same-cutoff route-equivalence report at the elapsed budget', async () => {
    const summary = await summarizeBackfillDryRun(report(), {
      expectedKeys: ['coop-ticino'],
      expectedCommitsByKey: { 'coop-ticino': 672 },
      expectedHistorySince: '2026-11-15T00:00:00Z',
    });
    expect(summary.complete).toBe(true);
    expect(summary.missing).toEqual([]);
    expect(summary.lost).toBe(0);
    expect(summary.ownerChanged).toBe(0);
    expect(summary.cantonLost).toBe(0);
    expect(summary.historyCommits).toBe(672);
    expect(summary.historySince).toBe('2026-11-15T00:00:00Z');
    expect(summary.historyBlobCount).toBe(summary.historyBlobParseCount);
  });

  it('reads streamed route evidence and uses the full measured workflow duration', async () => {
    const input = report({
      elapsedSeconds: 2,
      reports: [{
        ...report().reports[0],
        routesBefore: undefined,
        routesAfter: undefined,
      }],
      routeEvidenceRecords: 1,
    });
    const routeEvidence = parseRouteEvidenceJsonl(JSON.stringify({
      crawlerKey: 'coop-ticino',
      routesBefore: routes(),
      routesAfter: routes(),
    }));
    const summary = await summarizeBackfillDryRun(input, {
      routeEvidence,
      measuredElapsedSeconds: 4_800,
    });
    expect(summary.complete).toBe(true);
    expect(summary.elapsedSeconds).toBe(4_800);
  });

  it('writes route-equivalence evidence as bounded per-route JSONL records', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-route-evidence-'));
    const routeFile = path.join(tempDir, 'routes.jsonl');
    const before = new Map();
    const after = new Map();
    const added = new Set<string>();
    for (let index = 0; index < 2_500; index += 1) {
      const slug = `coop-route-${index}-${'x'.repeat(180)}`;
      const routeKey = `/cerca-lavoro-ticino/${slug}`;
      const holder = {
        record: { id: `coop-${index}`, slug },
        identities: new Set([`id:coop-${index}`]),
        locale: 'it',
        source: 'active',
        slug,
        canton: 'TI',
        routeResolved: true,
      };
      if (index === 0) before.set(routeKey, [holder]);
      else added.add(routeKey);
      after.set(routeKey, [holder]);
    }
    try {
      writeRouteEvidenceJsonl(routeFile, {
        crawlerKey: 'coop-ticino', beforeByKey: before, candidateByKey: after, afterByKey: after,
        isAmbiguousIdentity: () => false, reasons: { added },
      });
      const lines = fs.readFileSync(routeFile, 'utf8').trimEnd().split('\n');
      expect(lines).toHaveLength(2_002);
      expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(1_048_576);

      const input = report({
        routeEvidenceRecords: 1,
        reports: [{
          ...report().reports[0],
          routesAdded: 2_499, ambiguousRoutes: 0, preexistingAmbiguousRoutes: 0,
          duplicateArchiveRoutes: 0, collapseLostRoutes: 0,
          routesBefore: undefined,
          routesAfter: undefined,
        }],
      });
      const summary = await summarizeBackfillDryRun(input, {
        routeEvidence: parseRouteEvidenceJsonl(fs.readFileSync(routeFile, 'utf8')),
        expectedCommitsByKey: { 'coop-ticino': 672 },
        expectedHistorySince: input.historySince,
      });
      expect(summary.complete).toBe(false);
      expect(summary.perCrawler[0]).toMatchObject({ added: 2_499, unchanged: 1, truncated: true });
      expect(summary.errors).toEqual(['coop-ticino: route evidence is truncated']);
      expect(summary.lost).toBe(0);
      expect(summary.ownerChanged).toBe(0);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('riconta un titolare ignoto perso nel candidato e un nuovo titolare di una rotta già non risolta', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-route-delta-'));
    const file = path.join(directory, 'routes.jsonl');
    const resolved = '/cerca-lavoro-ticino/contabile';
    const unresolved = 'unresolved:["it","venditore"]';
    const holder = (slug: string, id?: string) => ({
      record: { slug, ...(id ? { id } : {}) },
      source: 'active',
      identities: new Set(id ? [`id:${id}`] : []),
      locale: 'it', slug, canton: slug === 'contabile' ? 'TI' : '',
      routeResolved: slug === 'contabile',
    });
    const old = holder('venditore', 'venditore-1');
    const before = new Map([[resolved, [holder('contabile')]], [unresolved, [old]]]);
    const candidate = new Map([
      [resolved, [holder('contabile', 'contabile-1')]],
      [unresolved, [holder('venditore', 'venditore-2')]],
    ]);
    try {
      writeRouteEvidenceJsonl(file, {
        crawlerKey: 'coop-ticino', beforeByKey: before, candidateByKey: candidate, afterByKey: before,
        isAmbiguousIdentity: () => false,
        reasons: { ownerChanged: new Set([resolved, unresolved]), unresolved: new Set([unresolved]) },
      });
      const input = report({
        routeEvidenceRecords: 1, reports: [{
          ...report().reports[0], routesAdded: 0, ownerChanged: 2, unresolvedRoutes: 1,
          ambiguousRoutes: 0, preexistingAmbiguousRoutes: 0, duplicateArchiveRoutes: 0, collapseLostRoutes: 0,
          refusedRoutes: 2,
        }],
      });
      const routeEvidence = parseRouteEvidenceJsonl(fs.readFileSync(file, 'utf8'));
      const summary = await summarizeBackfillDryRun(input, { routeEvidence });
      expect(summary).toMatchObject({ complete: false, ownerChanged: 2, unresolvedRoutes: 1 });
      expect(summary.errors).not.toEqual(expect.arrayContaining([expect.stringMatching(/does not match|inconsistent/)]));
      routeEvidence[1].sampledFor = ['lost'];
      const inconsistent = await summarizeBackfillDryRun(input, { routeEvidence });
      expect(inconsistent.errors.join(' ')).toContain('sample reasons do not match route evidence');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('counts owner changes, lost routes, canton loss, and new unresolved routes in streamed evidence', async () => {
    const before = routes('id:coop-1', 'TI')[0];
    const changed = routes('id:coop-2', 'ZH')[0];
    const lost = {
      ...routes('id:coop-lost', 'BE')[0],
      routeKey: '/cerca-lavoro-berna/consulente-coop',
      slug: 'consulente-coop',
    };
    const unresolved = {
      ...routes('id:coop-unresolved', 'TI')[0],
      routeKey: 'unresolved:["it","coop-senza-cantone"]',
      slug: 'coop-senza-cantone',
      resolved: false,
      cantons: [],
    };
    const input = report({
      routeEvidenceRecords: 1,
      reports: [{
        ...report().reports[0],
        lost: 1,
        ownerChanged: 1,
        cantonLost: 2,
        unresolvedRoutes: 1,
        refusedRoutes: 1,
        routesBefore: undefined,
        routesAfter: undefined,
      }],
    });
    const routeEvidence = [
      { type: 'snapshot-start', schemaVersion: 2, crawlerKey: 'coop-ticino', beforeCount: 2, afterCount: 2 },
      { type: 'route-pair', crawlerKey: 'coop-ticino', routeKey: before.routeKey, before, after: changed },
      { type: 'route-pair', crawlerKey: 'coop-ticino', routeKey: lost.routeKey, before: lost, after: null },
      { type: 'route-pair', crawlerKey: 'coop-ticino', routeKey: unresolved.routeKey, before: null, after: unresolved },
      { type: 'snapshot-end', crawlerKey: 'coop-ticino', routeCount: 3, beforeCount: 2, afterCount: 2 },
    ];

    const summary = await summarizeBackfillDryRun(input, { routeEvidence });

    expect(summary.complete).toBe(false);
    expect(summary.lost).toBe(1);
    expect(summary.ownerChanged).toBe(1);
    expect(summary.cantonLost).toBe(2);
    expect(summary.unresolvedRoutes).toBe(1);
  });

  it('fails closed when streamed route evidence has no end marker', async () => {
    const input = report({ routeEvidenceRecords: 1 });
    const summary = await summarizeBackfillDryRun(input, {
      routeEvidence: [
        { type: 'snapshot-start', schemaVersion: 2, crawlerKey: 'coop-ticino', beforeCount: 0, afterCount: 0 },
      ],
    });
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/end is missing/);
  });

  it('rejects a missing requested crawler even when the runner says complete', async () => {
    const summary = await summarizeBackfillDryRun(report({ reports: [], processedKeys: [] }), {
      expectedKeys: ['coop-ticino', 'missing-crawler'],
    });
    expect(summary.complete).toBe(false);
    expect(summary.missing).toEqual(['coop-ticino', 'missing-crawler']);
  });

  it('rejects evidence collected with a different resolved history cutoff', async () => {
    const summary = await summarizeBackfillDryRun(report(), {
      expectedHistorySince: '2026-11-16T00:00:00Z',
    });
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/does not match/);
  });

  it('rejects expected commit counts for crawler keys outside the dry-run workset', async () => {
    const summary = await summarizeBackfillDryRun(report(), {
      expectedCommitsByKey: { 'coop-ticnio': 672 },
    });
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/outside the workset: coop-ticnio/);
  });

  it('rejects a capped or partially scanned history', async () => {
    const partial = report({ reports: [{
      ...report().reports[0],
      historyComplete: false,
      scannedCommits: 200,
    }] });
    const summary = await summarizeBackfillDryRun(partial);
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/history walk is incomplete/);
    expect(summary.errors.join('\n')).toMatch(/do not cover the complete discovered history/);
  });

  it('rejects lost, reassigned, or canton-stripped route evidence', async () => {
    const before = routes('id:coop-1', 'TI');
    const after = routes('id:coop-2', 'ZH');
    const summary = await summarizeBackfillDryRun(report({
      reports: [{
        ...report().reports[0],
        routesBefore: [...before, {
          routeKey: '/de/jobs-im-tessin/buchhalter-lugano',
          locale: 'de',
          slug: 'buchhalter-lugano',
          resolved: true,
          owners: ['id:coop-1'],
          ownerGroups: [{ identities: ['id:coop-1'], proven: ['id:coop-1'], declared: [] }],
          cantons: ['TI'],
        }],
        routesAfter: after,
        lost: 1,
        ownerChanged: 1,
        cantonLost: 2,
      }],
    }));
    expect(summary.complete).toBe(false);
    expect(summary.lost).toBe(1);
    expect(summary.ownerChanged).toBe(1);
    expect(summary.cantonLost).toBe(2);
  });

  it('keeps the same locale and slug distinct when their emitted canton paths differ', async () => {
    const routesForTwoCantons = [
      { ...routes('id:posting-ti', 'TI')[0] },
      {
        ...routes('id:posting-zh', 'ZH')[0],
        routeKey: '/cerca-lavoro-zurigo/contabile-lugano',
      },
    ];
    const summary = await summarizeBackfillDryRun(report({
      reports: [{
        ...report().reports[0],
        routesBefore: routesForTwoCantons,
        routesAfter: routesForTwoCantons,
      }],
    }));
    expect(summary.complete).toBe(true);
    expect(summary.lost).toBe(0);
    expect(summary.ownerChanged).toBe(0);
  });

  it('rejects unresolved explicit or alias canton ownership', async () => {
    const unresolved = {
      ...routes()[0],
      routeKey: 'unresolved:["it","contabile-lugano"]',
      resolved: false,
      cantons: [],
    };
    const summary = await summarizeBackfillDryRun(report({
      reports: [{
        ...report().reports[0],
        routesAfter: [unresolved],
        unresolvedRoutes: 1,
        refusedRoutes: 1,
      }],
    }));
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/route ownership is unresolved/);
  });

  it('rejects known-to-unknown ownership and ambiguous shared URL overlap', async () => {
    const before = routes('id:posting-a');
    const ownerLost = routes('unknown');
    const summary = await summarizeBackfillDryRun(report({
      reports: [{
        ...report().reports[0],
        routesBefore: before,
        routesAfter: ownerLost,
        ownerChanged: 1,
      }],
    }));
    expect(summary.complete).toBe(false);
    expect(summary.ownerChanged).toBe(1);

    const sharedUrl = 'url:https://jobs.example/listing';
    const sharedUrlOnlyAfter = [{
      ...routes(sharedUrl)[0],
      owners: [sharedUrl, 'id:posting-b'],
      ownerGroups: [{
        identities: [sharedUrl, 'id:posting-b'],
        proven: ['id:posting-b'],
        declared: [],
      }],
    }];
    const changedPosting = await summarizeBackfillDryRun(report({
      reports: [{
        ...report().reports[0],
        routesBefore: [{
          ...routes(sharedUrl)[0],
          owners: [sharedUrl, 'id:posting-a'],
          ownerGroups: [{
            identities: [sharedUrl, 'id:posting-a'],
            proven: ['id:posting-a'],
            declared: [],
          }],
        }],
        routesAfter: sharedUrlOnlyAfter,
        ownerChanged: 1,
      }],
    }));
    expect(changedPosting.complete).toBe(false);
    expect(changedPosting.ownerChanged).toBe(1);
  });

  it('rejects duplicate blob parsing and elapsed time beyond the budget', async () => {
    const summary = await summarizeBackfillDryRun(report({
      elapsedSeconds: 4_801,
      reports: [{ ...report().reports[0], historyBlobParseCount: 41 }],
    }));
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/exceeds 4800/);
    expect(summary.errors.join('\n')).toMatch(/parsed more than once/);
  });

  it('rejects route evidence that is missing for an expected crawler', async () => {
    const summary = await summarizeBackfillDryRun(report(), { routeEvidence: [] });
    expect(summary.complete).toBe(false);
    expect(summary.errors.join('\n')).toMatch(/route evidence is missing/);
  });
});
