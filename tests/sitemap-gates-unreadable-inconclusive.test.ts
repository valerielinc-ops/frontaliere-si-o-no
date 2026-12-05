/**
 * BFS-2: a sitemap listed in the sitemap index but absent, unreadable or
 * malformed must make the BFS-depth audit and the dist-completeness check
 * INCONCLUSIVE (exit 2, naming the file) instead of being skipped. A sitemap
 * the index does not list stays skippable. Fixtures live in os.tmpdir().
 */
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeSitemapProblem as bfsProblem, SitemapInconclusiveError } from '../scripts/audit-bfs-depth.mjs';
import { describeSitemapProblem as distProblem } from '../scripts/ci/assert-dist-complete.mjs';
import { __test as orphan } from '../scripts/audit-orphan-pages-in-sitemaps.mjs';

const HOST = 'https://frontaliereticino.ch';
const urlset = (paths: string[]) =>
  `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths
    .map((p) => `<url><loc>${HOST}${p}</loc></url>`)
    .join('')}</urlset>`;
const index = (names: string[]) =>
  `<?xml version="1.0"?><sitemapindex>${names.map((n) => `<sitemap><loc>${HOST}/${n}</loc></sitemap>`).join('')}</sitemapindex>`;

const roots: string[] = [];
// Audit reports go to a tmp dir: by default writeAuditReport writes under
// <repo>/dist/audit-reports and so CREATES dist/, which flips every
// dist-guarded suite from "skipped" to "asserting on an almost-empty dist".
const reportsDir = mkdtempSync(join(tmpdir(), 'bfs2-reports-'));
roots.push(reportsDir);
function makeDist(files: Record<string, string>): string {
  const dist = mkdtempSync(join(tmpdir(), 'bfs2-dist-'));
  roots.push(dist);
  writeFileSync(join(dist, 'index.html'), '<html><body><a href="/a/">a</a></body></html>');
  mkdirSync(join(dist, 'a'));
  writeFileSync(join(dist, 'a', 'index.html'), '<html><body>a</body></html>');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dist, name), body);
  return dist;
}
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const run = (script: string, args: string[]) =>
  spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, AUDIT_REPORTS_DIR: reportsDir },
  });
const bfs = (dist: string) => run('scripts/audit-bfs-depth.mjs', [`--dist=${dist}`, '--json']);
const complete = (dist: string) => run('scripts/ci/assert-dist-complete.mjs', [`--dist=${dist}`]);

describe('describeSitemapProblem', () => {
  it.each([
    ['audit-bfs-depth', bfsProblem],
    ['assert-dist-complete', distProblem],
    ['audit-orphan-pages', orphan.describeSitemapProblem],
  ])('%s accepts a closed urlset and rejects the rest', (_name, fn) => {
    expect(fn(urlset(['/a/']))).toBeNull();
    expect(fn(index(['sitemap-x.xml']))).toBeNull();
    expect(fn('<urlset xmlns="x"/>')).toBeNull();
    expect(fn('')).toMatch(/empty/);
    expect(fn('<html>not a sitemap</html>')).toMatch(/malformed/);
    expect(fn(urlset(['/a/']).replace('</urlset>', ''))).toMatch(/truncated/);
  });
  it('names the file and the cause', () => {
    const e = new SitemapInconclusiveError([{ name: 'sitemap-jobs-expired.xml', cause: 'boom' }]);
    expect(e.message).toContain('sitemap-jobs-expired.xml: boom');
  });
});

describe('audit-bfs-depth: sitemap listed in the index', () => {
  it('exits 2 INCONCLUSIVE naming a listed but absent sitemap', () => {
    const dist = makeDist({
      'sitemap.xml': index(['sitemap-ok.xml', 'sitemap-jobs-expired.xml']),
      'sitemap-ok.xml': urlset(['/a/']),
    });
    const r = bfs(dist);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('INCONCLUSIVE');
    expect(r.stderr).toContain('sitemap-jobs-expired.xml');
  });
  it('exits 2 INCONCLUSIVE on a malformed listed sitemap', () => {
    const dist = makeDist({
      'sitemap.xml': index(['sitemap-ok.xml', 'sitemap-bad.xml']),
      'sitemap-ok.xml': urlset(['/a/']),
      'sitemap-bad.xml': `<urlset><url><loc>${HOST}/a/</loc></url>`,
    });
    const r = bfs(dist);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/sitemap-bad\.xml: malformed XML/);
  });
  it('ignores a sitemap file the index does not list', () => {
    const dist = makeDist({
      'sitemap.xml': index(['sitemap-ok.xml']),
      'sitemap-ok.xml': urlset(['/a/']),
      'sitemap-unlisted.xml': '<broken',
    });
    const r = bfs(dist);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain('INCONCLUSIVE');
    expect(JSON.parse(r.stdout).perSitemap).toHaveProperty('sitemap-ok.xml');
  });
});

describe('assert-dist-complete: sitemap listed in the index', () => {
  it('exits 2 INCONCLUSIVE naming a listed but absent sitemap', () => {
    const dist = makeDist({
      'sitemap.xml': index(['sitemap-ok.xml', 'sitemap-jobs-expired-001.xml']),
      'sitemap-ok.xml': urlset(['/a/']),
    });
    const r = complete(dist);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('INCONCLUSIVE');
    expect(r.stderr).toContain('sitemap-jobs-expired-001.xml');
  });
  it('exits 2 INCONCLUSIVE on a malformed listed sitemap', () => {
    const dist = makeDist({
      'sitemap.xml': index(['sitemap-bad.xml']),
      'sitemap-bad.xml': 'not xml at all',
    });
    const r = complete(dist);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/sitemap-bad\.xml: malformed XML/);
  });
  it('exits 2 when the index itself is unreadable', () => {
    const dist = makeDist({ 'sitemap-ok.xml': urlset(['/a/']) });
    const r = complete(dist);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('sitemap.xml');
  });
  it('skips an unlisted malformed sitemap and passes on a complete dist', () => {
    const dist = makeDist({
      'sitemap.xml': index(['sitemap-ok.xml']),
      'sitemap-ok.xml': urlset(['/a/']),
      'sitemap-unlisted.xml': '<broken',
    });
    const r = complete(dist);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('looks complete');
  });
});
