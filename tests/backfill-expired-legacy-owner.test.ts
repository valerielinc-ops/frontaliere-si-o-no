import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRouteEvidenceJsonl, summarizeBackfillDryRun } from '../scripts/ci/summarize-backfill-dry-run.mjs';
import { conflictsAlreadyOnDisk, processSlice, writeRouteEvidenceJsonl } from '../scripts/backfill-expired-from-history.mjs';

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** Runs the backfill of one slice whose history is `history` and whose archive on disk is `archive`. */
function backfill(history: object[], archive: object[]) {
  const root = mkdtempSync(path.join(tmpdir(), 'backfill-known-conflict-'));
  const activePath = path.join(root, 'data/jobs/by-crawler/acme.json');
  const expiredPath = path.join(root, 'data/jobs/expired/by-crawler/acme.json');
  const git = (args: string[]) => execFileSync('git', args, {
    cwd: root,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
  try {
    mkdirSync(path.dirname(activePath), { recursive: true });
    mkdirSync(path.dirname(expiredPath), { recursive: true });
    git(['init', '-q', '-b', 'main']);
    writeFileSync(activePath, JSON.stringify(history));
    writeFileSync(expiredPath, '[]');
    git(['add', '-A']);
    git(['commit', '-qm', 'history']);
    writeFileSync(activePath, '[]');
    writeFileSync(expiredPath, JSON.stringify(archive));
    git(['commit', '-qam', 'current']);
    const before = readFileSync(expiredPath, 'utf8');
    const routeFile = path.join(root, 'routes.jsonl');
    const result = processSlice('acme.json', {
      rootDir: root,
      onRouteEvidence: (evidence) => writeRouteEvidenceJsonl(routeFile, evidence),
    });
    const routeEvidence = parseRouteEvidenceJsonl(readFileSync(routeFile, 'utf8'));
    const after = readFileSync(expiredPath, 'utf8');
    return { result, routeEvidence, written: after !== before, slugs: JSON.parse(after).map((job: { slug: string }) => job.slug).sort() };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('expired backfill: routes two postings already share on disk', () => {
  const shared = 'project-manager-acme-chiasso';
  const recent = {
    id: 'acme-9', slug: shared, title: 'Project Manager & Property Manager 100%', companyKey: 'acme',
    location: 'Chiasso', canton: 'TI', firstSeenAt: daysAgo(90), expiredAt: daysAgo(2),
    slugByLocale: { it: shared, en: 'project-manager-acme', de: 'projektleiter-acme', fr: 'chef-de-projet-acme' },
  };
  // An earlier posting of the same employer: no id, no canton, its own title.
  const earlier = {
    slug: 'responsabile-progetto-acme-chiasso', title: 'Project Manager', companyKey: 'acme',
    location: 'Chiasso', expiredAt: daysAgo(200), previousSlugs: [shared],
  };
  const dropped = {
    id: 'acme-5', slug: 'contabile-acme-chiasso', title: 'Contabile', companyKey: 'acme',
    location: 'Chiasso', canton: 'TI', firstSeenAt: daysAgo(40),
  };

  it('calls a conflict known only when the same postings hold it before and after', () => {
    const route = '/cerca-lavoro-ticino/contabile-acme';
    const holders = (...ids: string[]) => new Map([[route, ids.map((id) => ({
      source: 'expired', canton: 'TI', locale: 'it', slug: 'contabile-acme', identities: new Set([`id:${id}`]),
    }))]]);
    const known = (before: string[], candidate: string[], after: string[]) => conflictsAlreadyOnDisk(
      new Set([route]), { before: holders(...before), after: [holders(...candidate), holders(...after)] },
    ).has(route);
    expect(known(['a', 'b', 'c'], ['a', 'b', 'c'], ['c', 'b', 'a'])).toBe(true);
    expect(known(['a', 'b', 'c'], ['a', 'b'], ['a', 'b'])).toBe(false);
    expect(known(['a', 'b', 'c'], ['a', 'b', 'c'], ['a', 'b'])).toBe(false);
    expect(known(['a', 'b'], ['a', 'b', 'c'], ['a', 'b', 'c'])).toBe(false);
  });

  it('recovers the other jobs and leaves both postings as they are', async () => {
    const { result, routeEvidence, written, slugs } = backfill([dropped], [recent, earlier]);
    expect(result).toMatchObject({ refusedRoutes: 0, ambiguousRoutes: 0, lost: 0, ownerChanged: 0, added: 1 });
    expect(result?.preexistingAmbiguousRoutes).toBeGreaterThan(0);
    expect(written).toBe(true);
    expect(slugs).toEqual([dropped.slug, recent.slug, earlier.slug].sort());
    const summary = await summarizeBackfillDryRun({
      schemaVersion: 1, historySince: 'all', complete: true, requestedKeys: ['acme'],
      reports: [result], routeEvidenceRecords: 1, elapsedSeconds: 1,
    }, { routeEvidence });
    expect(summary.errors).toEqual([]);
    expect(summary.complete).toBe(true);
  });

  it('segnala che non c’è lavoro quando l’archivio rimane invariato', () => {
    const { result, written } = backfill([], [recent, earlier]);
    expect(result).toMatchObject({ outcome: 'nothing-to-recover', refusedRoutes: 0, lostJobs: 0 });
    expect(written).toBe(false);
  });

  it('still refuses a conflict that the recovery itself would create', () => {
    const { result, written } = backfill([dropped, { ...earlier, id: 'acme-1', previousSlugs: [shared] }], [recent]);
    expect(result?.ambiguousRoutes).toBeGreaterThan(0);
    expect(result?.refusedRoutes).toBeGreaterThan(0);
    expect(result).toMatchObject({ added: 0, lostJobs: 2, proposed: { added: 2 } });
    expect(written).toBe(false);
  });

  it('still refuses when a known conflict would gain a claimant', () => {
    const { result, written } = backfill([{ ...dropped, previousSlugs: [shared] }], [recent, earlier]);
    expect(result?.ambiguousRoutes).toBeGreaterThan(0);
    expect(written).toBe(false);
  });
});
