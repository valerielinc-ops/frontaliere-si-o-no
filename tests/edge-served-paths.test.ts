import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cfHot404BridgePlugin } from '../build-plugins/cfHot404BridgePlugin';
import { jobOrphanBridgePlugin } from '../build-plugins/jobOrphanBridgePlugin';
import { registerJobsSeoPagesProducer, resolveJobsSeoPagesFlushed } from '../build-plugins/shared/buildSignals';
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
    const selfHeal = jobs.indexOf('buildHistoricalArchiveHtml(slug, relPath, locale, archive, hreflangLinks)');
    expect(selfHeal).toBeGreaterThan(0);
    expect(jobs.lastIndexOf('if (expiredJobEdgeStaticSkipPaths.has(withSlash(relPath))) continue;', selfHeal)).toBeGreaterThan(0);
  });

  it('keeps both bridges waiting for the served paths, then leaves those paths empty', async () => {
    // FAST_BUILD omits the jobs plugin, so nobody waits for it there.
    const previousFastBuild = process.env.FAST_BUILD;
    delete process.env.FAST_BUILD;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-served-bridges-'));
    try {
      const page = (urlPath: string) => path.join(root, 'dist', urlPath, 'index.html');
      fs.mkdirSync(path.join(root, 'data'), { recursive: true });
      for (const section of ['cerca-lavoro-argovia', 'cerca-lavoro-basilea']) {
        fs.mkdirSync(path.dirname(page(section)), { recursive: true });
        fs.writeFileSync(page(section), '<html>section</html>');
      }
      fs.writeFileSync(path.join(root, 'data', 'cf-hot-404s.json'), JSON.stringify({
        paths: ['edge-hot-role-acme-aarau', 'free-hot-role-acme-aarau'].map((slug) => ({ path: `/cerca-lavoro-argovia/${slug}`, hits: 5 })),
      }));
      fs.writeFileSync(path.join(root, 'data', 'gsc-job-orphans.json'), JSON.stringify({
        orphans: ['edge-orphan-role-nordklinik', 'free-orphan-role-nordklinik'].map((slug) => ({
          locale: 'it', slug, kind: 'matched', currentSlug: `current-${slug}`,
          url: `https://frontaliereticino.ch/cerca-lavoro-basilea/${slug}/`,
        })),
      }));

      registerJobsSeoPagesProducer();
      const settled: string[] = [];
      const run = [
        cfHot404BridgePlugin(root, { legacyClusterPaths: [] }),
        jobOrphanBridgePlugin(root, { resolveCantonForSlug: () => 'BL' }),
      ].map(async (plugin) => {
        const hook = plugin.closeBundle as unknown as { handler: () => Promise<void> };
        await hook.handler.call({});
        settled.push(plugin.name);
      });
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(settled).toEqual([]);
      expect(fs.existsSync(page('cerca-lavoro-argovia/free-hot-role-acme-aarau'))).toBe(false);

      resetEdgeServedPaths([
        '/cerca-lavoro-argovia/edge-hot-role-acme-aarau/',
        '/cerca-lavoro-basilea/edge-orphan-role-nordklinik/',
      ]);
      resolveJobsSeoPagesFlushed();
      await Promise.all(run);

      expect(fs.existsSync(page('cerca-lavoro-argovia/edge-hot-role-acme-aarau'))).toBe(false);
      expect(fs.existsSync(page('cerca-lavoro-basilea/edge-orphan-role-nordklinik'))).toBe(false);
      expect(fs.existsSync(page('cerca-lavoro-argovia/free-hot-role-acme-aarau'))).toBe(true);
      expect(fs.existsSync(page('cerca-lavoro-basilea/free-orphan-role-nordklinik'))).toBe(true);
    } finally {
      if (previousFastBuild !== undefined) process.env.FAST_BUILD = previousFastBuild;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
