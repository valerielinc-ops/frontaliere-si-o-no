/**
 * BFS-2: a sitemap listed in the sitemap index but absent, unreadable or
 * malformed must make the BFS-depth audit and the dist-completeness check
 * INCONCLUSIVE (exit 2, naming the file) instead of being skipped. A sitemap
 * the index does not list stays skippable. Fixtures live in os.tmpdir().
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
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

// Acceptance input of the review: a <loc> cut inside a document that still
// ends with the closing root. extractLocs would drop it silently.
const TRUNCATED_LOC =
  `<urlset><url><loc>${HOST}/valid/</loc></url><url><loc>${HOST}/truncated/</urlset>`;
const URL_WITHOUT_LOC = `<urlset><url><loc>${HOST}/valid/</loc></url><url></url></urlset>`;
const BAD_INDEX = `<sitemapindex><sitemap><loc>${HOST}/sitemap-ok.xml</loc></sitemap><sitemap><loc>${HOST}/sitemap-cut.xml</sitemapindex>`;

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
const orphanCli = (dist: string) => run('scripts/audit-orphan-pages-in-sitemaps.mjs', [`--dist=${dist}`]);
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
  it.each([
    ['audit-bfs-depth', bfsProblem],
    ['assert-dist-complete', distProblem],
    ['audit-orphan-pages', orphan.describeSitemapProblem],
  ])('%s rejects a truncated <loc>, a <url> without <loc>, a <loc> holding a tag, an unbalanced tree', (_n, fn) => {
    expect(fn(TRUNCATED_LOC)).toMatch(/malformed/);
    expect(fn(URL_WITHOUT_LOC)).toMatch(/0 <loc>/);
    expect(fn(`<urlset><url><loc>${HOST}/a<b/></loc></url></urlset>`)).toMatch(/malformed/);
    expect(fn(`<urlset><url><loc></loc></url></urlset>`)).toMatch(/empty <loc>/);
    expect(fn(`<urlset><url><loc>${HOST}/a/</loc><loc>${HOST}/b/</loc></url></urlset>`)).toMatch(/2 <loc>/);
    expect(fn(`<urlset><url><loc>${HOST}/a/</loc></url>`)).toMatch(/never closed/);
    expect(fn(BAD_INDEX)).toMatch(/malformed/);
    // real-world extras stay valid: prolog, comments, hreflang links, lastmod
    expect(
      fn(`<?xml version="1.0"?><!-- c --><urlset xmlns:xhtml="x"><url><loc>${HOST}/a/</loc><lastmod>2026-01-01</lastmod><xhtml:link rel="alternate" href="${HOST}/b/"/></url></urlset>`),
    ).toBeNull();
  });
  it('the three copies give the same verdict on the same inputs and have identical source', () => {
    const inputs = [
      urlset(['/a/']), index(['sitemap-x.xml']), '<urlset/>', '', 'x', TRUNCATED_LOC, URL_WITHOUT_LOC, BAD_INDEX,
      urlset(['/a/']).replace('</urlset>', ''), `<urlset><url><loc>${HOST}/a<b/></loc></url></urlset>`,
    ];
    for (const input of inputs) {
      const v = bfsProblem(input);
      expect(distProblem(input)).toBe(v);
      expect(orphan.describeSitemapProblem(input)).toBe(v);
    }
    const body = (file: string) => {
      const src = readFileSync(file, 'utf8');
      const a = src.indexOf('export function describeSitemapProblem');
      return src.slice(a, src.indexOf('/** Thrown when a sitemap listed'));
    };
    const ref = body('scripts/audit-bfs-depth.mjs');
    expect(body('scripts/ci/assert-dist-complete.mjs')).toBe(ref);
    expect(body('scripts/audit-orphan-pages-in-sitemaps.mjs')).toBe(ref);
  });
  it('stays linear: a 40k-URL sitemap is validated in well under a second', () => {
    const big = urlset(Array.from({ length: 40_000 }, (_, i) => `/p/${i}/`));
    const t = performance.now();
    expect(bfsProblem(big)).toBeNull();
    expect(performance.now() - t).toBeLessThan(1000);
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
  it('exits 2 INCONCLUSIVE on a truncated <loc> inside a closed urlset', () => {
    const dist = makeDist({
      'sitemap.xml': index(['sitemap-cut.xml']),
      'sitemap-cut.xml': TRUNCATED_LOC,
    });
    const r = bfs(dist);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/sitemap-cut\.xml: malformed XML/);
  });
  it('exits 2 INCONCLUSIVE on a <url> without <loc> and on a malformed index', () => {
    const noLoc = bfs(makeDist({ 'sitemap.xml': index(['sitemap-x.xml']), 'sitemap-x.xml': URL_WITHOUT_LOC }));
    expect(noLoc.status).toBe(2);
    expect(noLoc.stderr).toMatch(/sitemap-x\.xml: malformed XML/);
    const badIndex = bfs(makeDist({ 'sitemap.xml': BAD_INDEX, 'sitemap-ok.xml': urlset(['/a/']) }));
    expect(badIndex.status).toBe(2);
    expect(badIndex.stderr).toMatch(/sitemap\.xml: sitemap index malformed/);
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
  it('exits 2 INCONCLUSIVE on a truncated <loc> inside a closed urlset', () => {
    const dist = makeDist({ 'sitemap.xml': index(['sitemap-cut.xml']), 'sitemap-cut.xml': TRUNCATED_LOC });
    const r = complete(dist);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/sitemap-cut\.xml: malformed XML/);
  });
  it('exits 2 on a <url> without <loc> and on a malformed index', () => {
    const noLoc = complete(makeDist({ 'sitemap.xml': index(['sitemap-x.xml']), 'sitemap-x.xml': URL_WITHOUT_LOC }));
    expect(noLoc.status).toBe(2);
    const badIndex = complete(makeDist({ 'sitemap.xml': BAD_INDEX, 'sitemap-ok.xml': urlset(['/a/']) }));
    expect(badIndex.status).toBe(2);
    expect(badIndex.stderr).toContain('sitemap.xml');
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

describe('audit-orphan-pages-in-sitemaps: sitemap listed in the index', () => {
  const cases: Array<[string, Record<string, string>, RegExp]> = [
    ['listed but absent', { 'sitemap.xml': index(['sitemap-ok.xml', 'sitemap-gone.xml']), 'sitemap-ok.xml': urlset(['/a/']) }, /sitemap-gone\.xml/],
    ['truncated <loc> in a closed urlset', { 'sitemap.xml': index(['sitemap-cut.xml']), 'sitemap-cut.xml': TRUNCATED_LOC }, /sitemap-cut\.xml: malformed XML/],
    ['<url> without <loc>', { 'sitemap.xml': index(['sitemap-x.xml']), 'sitemap-x.xml': URL_WITHOUT_LOC }, /sitemap-x\.xml: malformed XML/],
    ['malformed index', { 'sitemap.xml': BAD_INDEX, 'sitemap-ok.xml': urlset(['/a/']) }, /sitemap\.xml: sitemap index malformed/],
  ];
  it.each(cases)('exits 2 INCONCLUSIVE: %s', (_n, files, re) => {
    const r = orphanCli(makeDist(files));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('INCONCLUSIVE');
    expect(r.stderr).toMatch(re);
  });
});
