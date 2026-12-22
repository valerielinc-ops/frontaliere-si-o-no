import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { isEdgeServedPath, resetEdgeServedPaths } from '../build-plugins/shared/edgeServedPaths';

afterEach(() => resetEdgeServedPaths());

describe('paths served from the edge dataset', () => {
  it('recognizes a path in either slash form and forgets the previous build', () => {
    resetEdgeServedPaths(['/en/find-jobs-zurich/expired-engineer/']);
    expect(isEdgeServedPath('/en/find-jobs-zurich/expired-engineer')).toBe(true);
    expect(isEdgeServedPath('en/find-jobs-zurich/expired-engineer/')).toBe(true);
    expect(isEdgeServedPath('/en/find-jobs-zurich/other/')).toBe(false);
    resetEdgeServedPaths();
    expect(isEdgeServedPath('/en/find-jobs-zurich/expired-engineer/')).toBe(false);
  });

  it('is consulted by every later writer that fills missing job paths', () => {
    const read = (name: string) => fs.readFileSync(new URL(`../build-plugins/${name}`, import.meta.url), 'utf8');
    expect(read('cfHot404BridgePlugin.ts')).toMatch(/if \(isEdgeServedPath\(from\)/);
    expect(read('jobOrphanBridgePlugin.ts')).toMatch(/if \(isEdgeServedPath\(orphanPath\)/);
    const jobs = read('jobsSeoPagesPlugin.ts');
    expect(jobs).toContain('resetEdgeServedPaths(expiredJobEdgeStaticSkipPaths)');
    const selfHeal = jobs.indexOf('const html = buildHistoricalArchiveHtml(slug, relPath, locale, archive, hreflangLinks);');
    expect(jobs.lastIndexOf('if (expiredJobEdgeStaticSkipPaths.has(withSlash(relPath))) continue;', selfHeal)).toBeGreaterThan(0);
  });
});
