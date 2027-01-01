/**
 * audit-spa-bundle-injection — walk/read semantics.
 *
 * WHY THIS SUITE EXISTS (issue #5432, point 6b)
 * --------------------------------------------
 * `scripts/audit-spa-bundle-injection.mjs` was the single critical path of
 * `validate-dist-postbuild` (1735-1880 s, 99.6-99.7 % of its step's wall on
 * runs 31283409340 / 31287634802 / 31296098323). Its synchronous
 * `readdirSync`/`readFileSync` generator was replaced by a bounded-concurrency
 * streaming walk. That change is only legitimate if it is an I/O-SCHEDULING
 * change and nothing else: this gate ratchets on an ABSOLUTE COUNT with zero
 * tolerance (`data/spa-bundle-injection-baseline.json`), so any drift in which
 * files get scanned moves the ratchet silently in one direction or the other.
 *
 * Deliberately NOT sampled, unlike most of the pool — the arithmetic is in the
 * script's own header. That makes the file SET the only thing that can change,
 * which is exactly what these tests pin:
 *
 *   • `assets/` `data/` `images/` subtrees stay excluded (they were excluded
 *     by the old walk as an I/O optimisation; including them would ADD
 *     offenders and fire the ratchet);
 *   • dot-directories stay INCLUDED (the old sync walk descended into them;
 *     `scripts/lib/audit-runner.mjs`'s walkHtmlFiles does not, which is why
 *     this script keeps a private walker rather than reusing it);
 *   • only entries literally named `index.html` are read, without an isFile()
 *     test, so a symlinked index.html is still scanned;
 *   • SKIP_PATHS and redirect-shape pages are counted in their own buckets;
 *   • a read error still aborts the run instead of quietly skipping a file —
 *     the async pump must REJECT, not deadlock (an earlier draft exited 13
 *     with "unsettled top-level await" on exactly this path);
 *   • the walker's OVERFLOW path (> DIR_STACK_HIGH_WATER = 4096 pending
 *     directories, where a worker stops queueing and descends inline) visits
 *     exactly the same pages as the queued path. That branch replaced the old
 *     FIFO's prefix-release: releasing consumed entries bounded nothing, the
 *     frontier was still O(corpus), and run 33998018692 OOMed at 4 GB
 *     (exit 134) on a 4.44M-file dist/. A walker that skipped pages past the
 *     high-water mark would move this zero-tolerance ratchet silently.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'audit-spa-bundle-injection.mjs');
// Writing a report would CREATE dist/ at the repo root and flip the suites that
// guard on fs.existsSync(dist) — see scripts/lib/auditReport.mjs's own note.
const REPORTS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spa-bundle-reports-'));
// The baseline is a PINNED copy in tmpdir, passed via SPA_BUNDLE_INJECTION_BASELINE.
// The suite used to run against data/spa-bundle-injection-baseline.json itself:
// it rewrote that tracked file (the folded-baseline case, restored in a
// `finally`), created it in sparse worktrees, and took the pass or regression
// branch depending on whatever the ratchet held that day. The pinned value is
// the shape these cases assume: total=5 (well under every fixture below), an
// unfolded, empty `groups`.
const BASELINE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spa-bundle-baseline-'));
const BASELINE = path.join(BASELINE_DIR, 'spa-bundle-injection-baseline.json');
const PINNED_BASELINE = JSON.stringify({ total: 5, groups: {} });
fs.writeFileSync(BASELINE, PINNED_BASELINE, 'utf8');

const BUNDLE = '<script type="module" crossorigin src="/assets/index-abc123XY.js"></script>';

let workdir: string;
let dist: string;

function page(relDir: string, body: string): void {
  const dir = path.join(dist, relDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), `<html><body>${body}</body></html>`, 'utf8');
}

// The ratchet's regression branch (`current > baselineTotal`) prints its
// offender-count line via console.error, not console.log — so it lands on
// stderr, not stdout. Capturing only stdout once made these tests silently
// depend on the repo's real baseline staying above the fixture's 7 synthetic
// offenders (issue #5451); the baseline is now pinned (see BASELINE above), and
// both streams stay merged so the offender-count assertion holds on either
// branch.
function run(cwd: string = workdir): { stdout: string; status: number } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, AUDIT_REPORTS_DIR: REPORTS_DIR, SPA_BUNDLE_INJECTION_BASELINE: BASELINE },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { stdout, status: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { stdout: `${e.stdout ?? ''}${e.stderr ?? ''}`, status: e.status ?? -1 };
  }
}

/** `scanned N index.html files (skipped A via SKIP_PATHS, B as redirect-shape)` */
function counters(stdout: string): { scanned: number; skipped: number; redirect: number } {
  const m = stdout.match(/scanned (\d+) index\.html files \(skipped (\d+) via SKIP_PATHS, (\d+) as redirect-shape\)/);
  if (!m) throw new Error(`no counter line in output:\n${stdout}`);
  return { scanned: Number(m[1]), skipped: Number(m[2]), redirect: Number(m[3]) };
}

/**
 * The violation total, whichever of the three exit paths the run took:
 *   `✅ 7 file(s) missing the bundle (baseline=…)`     — ratchet pass
 *   `❌ regression: 128 files missing the SPA bundle`  — ratchet fail
 *   `wrote initial baseline (total=7)`                 — no data/ (sparse tree)
 */
function offenders(stdout: string): number {
  const m =
    stdout.match(/(\d+) files?(?:\(s\))? missing the (?:SPA )?bundle/) ??
    stdout.match(/wrote initial baseline \(total=(\d+)\)/);
  if (!m) throw new Error(`no offender line in output:\n${stdout}`);
  return Number(m[1]);
}

beforeAll(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'spa-bundle-dist-'));
  dist = path.join(workdir, 'dist');

  // 12 pages that carry the bundle — never offenders.
  for (let i = 0; i < 12; i++) page(`ok/deep/a/b/page-${i}`, BUNDLE);

  // 5 genuine offenders: no bundle, no redirect shape.
  for (let i = 0; i < 5; i++) page(`bad/section/p-${i}`, '<h1>no bundle</h1>');

  // Subtrees the walk must NOT descend into. Each holds a page that would be
  // an offender if it were visited, so a regression shows up as a count change.
  page('assets/nested/thing', '<h1>never scanned</h1>');
  page('data/blob', '<h1>never scanned</h1>');
  page('images/hero', '<h1>never scanned</h1>');
  page('ok/deep/assets/x', '<h1>never scanned (nested)</h1>');

  // Dot-directory: the sync walk DID descend here. +1 offender.
  page('.well-known/portal', '<h1>dot-dir offender</h1>');

  // Redirect-shape pages — own bucket, not offenders.
  page('bridge/meta', '<meta http-equiv="refresh" content="0;url=/x/">');
  page('bridge/js', '<script>location.replace("/y/")</script>');

  // A held vacancy, declared by its producer: own bucket, not an offender.
  page('hold/declared', '<meta name=robots content=noindex,follow><main data-workplace-hold-owner=fixture-1><h1>hold</h1></main>');

  // SKIP_PATHS — own bucket, not offenders, not counted as scanned.
  page('contact', '<h1>contact</h1>');
  page('about', '<h1>about</h1>');

  // Non-index.html files are ignored entirely.
  fs.writeFileSync(path.join(dist, 'bad', '404.html'), '<h1>not an index</h1>', 'utf8');

  // Symlinked index.html: readdir reports a symlink, not a file — the walk has
  // no isFile() test, so it is still read. +1 offender.
  fs.mkdirSync(path.join(dist, 'symlinked'), { recursive: true });
  fs.symlinkSync(path.join(dist, 'bad', 'section', 'p-0', 'index.html'), path.join(dist, 'symlinked', 'index.html'));

  // >4096 directories so the walker's overflow branch actually runs.
  for (let i = 0; i < 4200; i++) fs.mkdirSync(path.join(dist, 'wide', `n-${i}`), { recursive: true });
});

afterAll(() => {
  fs.rmSync(workdir, { recursive: true, force: true });
  fs.rmSync(REPORTS_DIR, { recursive: true, force: true });
  fs.rmSync(BASELINE_DIR, { recursive: true, force: true });
});

describe('audit-spa-bundle-injection — which files the walk visits', () => {
  it('scans every index.html outside assets/data/images and counts each bucket separately', () => {
    const { stdout, status } = run();
    const c = counters(stdout);

    // 12 with bundle + 5 offenders + 1 dot-dir + 1 symlink + 2 redirect-shape + 1 hold = 22.
    // The four pages under assets/ data/ images/ are NOT in this number, and
    // neither are the two SKIP_PATHS pages (skipped before `scanned++`).
    expect(c.scanned).toBe(22);
    expect(c.skipped).toBe(2);
    expect(c.redirect).toBe(2);
    expect(stdout).toContain('; 1 declared workplace-hold page(s)');
    // status is 0 or 1 depending on the ratchet branch; the counters are the
    // assertion here. `-1` would mean the process died.
    expect([0, 1]).toContain(status);
  });

  it('flags exactly the bundle-less pages — dot-directory and symlink included, assets/data/images excluded', () => {
    const { stdout } = run();
    // 5 under bad/section + .well-known/portal + symlinked = 7. If the walk
    // started descending into assets/data/images this would be 11; if it
    // stopped descending into dot-directories it would be 6.
    expect(offenders(stdout)).toBe(7);
  });

  it('fails closed when a file cannot be read, instead of skipping it', () => {
    // A dangling symlink named index.html: readdir yields it, readFile raises
    // ENOENT. readFileSync used to throw and kill the run; the async pump must
    // reject with the same effect — and must SETTLE (exit 13 = "unsettled
    // top-level await" means the pump deadlocked instead).
    const broken = path.join(dist, 'dangling');
    fs.mkdirSync(broken, { recursive: true });
    fs.symlinkSync(path.join(dist, 'does-not-exist', 'index.html'), path.join(broken, 'index.html'));
    try {
      const { status } = run();
      expect(status).toBe(1);
    } finally {
      fs.rmSync(broken, { recursive: true, force: true });
    }
  });
});

/**
 * The overflow branch, on its own fixture: a single directory with more
 * children than DIR_STACK_HIGH_WATER (4096), each holding a real page. Past the
 * high-water mark the worker stops queueing and descends inline; every page
 * must still be scanned and classified identically, or the ratchet's absolute
 * count drifts with nothing but the size of dist/.
 */
describe('audit-spa-bundle-injection — directories past the walker high-water mark', () => {
  const WIDE = 4200;
  let wideWorkdir: string;

  beforeAll(() => {
    wideWorkdir = fs.mkdtempSync(path.join(os.tmpdir(), 'spa-bundle-wide-'));
    const wideDist = path.join(wideWorkdir, 'dist');
    for (let i = 0; i < WIDE; i++) {
      const dir = path.join(wideDist, 'wide', `n-${i}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'index.html'),
        `<html><body>${i % 2 === 0 ? BUNDLE : '<h1>no bundle</h1>'}</body></html>`,
        'utf8',
      );
    }
  });

  afterAll(() => {
    fs.rmSync(wideWorkdir, { recursive: true, force: true });
  });

  it('scans every page and flags exactly the bundle-less half', () => {
    const { stdout } = run(wideWorkdir);
    expect(counters(stdout).scanned).toBe(WIDE);
    expect(offenders(stdout)).toBe(WIDE / 2);
  });
});

/**
 * The POST-WALK phase has to stay bounded too, or the OOM just moves one stage
 * later. The per-area breakdown is keyed on the top 2 path segments — on a
 * one-directory-per-page tree at depth 2 that key IS the page, so the map's
 * cardinality grows with the offender population, not with a fixed number of
 * areas, and three O(groups) copies run on it (sortedGroups, byFeature, the
 * baseline JSON). Past GROUP_CAP the script folds the tail into `<other>`.
 * What must NOT move is the count the ratchet gates on: it is accumulated live
 * and is exact whether or not the breakdown was folded.
 */
describe('audit-spa-bundle-injection — offender groups past the breakdown cap', () => {
  // GROUP_CAP in scripts/audit-spa-bundle-injection.mjs. One offender per
  // top-2-segment directory, so PAGES distinct keys are minted.
  const GROUP_CAP = 5_000;
  const PAGES = GROUP_CAP + 200;
  let manyWorkdir: string;

  beforeAll(() => {
    manyWorkdir = fs.mkdtempSync(path.join(os.tmpdir(), 'spa-bundle-groups-'));
    for (let i = 0; i < PAGES; i++) {
      const dir = path.join(manyWorkdir, 'dist', `area-${i}`, 'p');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><h1>no bundle</h1></body></html>', 'utf8');
    }
  });

  afterAll(() => {
    fs.rmSync(manyWorkdir, { recursive: true, force: true });
  });

  it('keeps the exact count while bounding the breakdown', () => {
    const { stdout } = run(manyWorkdir);
    expect(counters(stdout).scanned).toBe(PAGES);
    // The ratchet's number, unaffected by the fold.
    expect(offenders(stdout)).toBe(PAGES);

    const report = JSON.parse(
      fs.readFileSync(path.join(REPORTS_DIR, 'spa-bundle-injection.json'), 'utf8'),
    );
    const featureKeys = Object.keys(report.byFeature);
    expect(featureKeys.length).toBeLessThanOrEqual(GROUP_CAP + 1);
    expect(featureKeys).toContain('<other>');
    expect(report.byFeatureTruncated).toBe(true);
    expect(report.offendersTotal).toBe(PAGES);
    // The folded tail is accounted for, not dropped.
    const summed = featureKeys.reduce((acc, k) => acc + report.byFeature[k], 0);
    expect(summed).toBe(PAGES);
  });

  /**
   * WHICH keys survive the fold must not depend on the walk (follow-up of
   * #7679): discovery order is LIFO plus inline descent past
   * DIR_STACK_HIGH_WATER, so it depends on how the 24 walkers interleave. When
   * the retained set follows arrival order, two runs over the same dist/ can
   * publish two different byFeature breakdowns and the per-area numbers stop
   * being comparable run over run. The retained set is the GROUP_CAP smallest
   * keys in UTF-16 code-unit order — a function of the key SET alone, which
   * this test computes independently from the fixture.
   */
  it('retains the GROUP_CAP smallest keys, not the first ones discovered', () => {
    run(manyWorkdir);
    const report = JSON.parse(
      fs.readFileSync(path.join(REPORTS_DIR, 'spa-bundle-injection.json'), 'utf8'),
    );

    const allKeys = Array.from({ length: PAGES }, (_, i) => `area-${i}/p`).sort();
    const expected = allKeys.slice(0, GROUP_CAP);
    const retained = Object.keys(report.byFeature).filter((k) => k !== '<other>').sort();
    expect(retained).toEqual(expected);

    // Retained buckets hold every hit of their key, not a partial count: a key
    // evicted to make room is never re-minted, so no count is split in two.
    for (const key of retained) expect(report.byFeature[key]).toBe(1);
    expect(report.byFeature['<other>']).toBe(PAGES - GROUP_CAP);
  });

  it('emits the same byFeature keys in the same order across two runs', () => {
    run(manyWorkdir);
    const first = JSON.parse(
      fs.readFileSync(path.join(REPORTS_DIR, 'spa-bundle-injection.json'), 'utf8'),
    );

    run(manyWorkdir);
    const second = JSON.parse(
      fs.readFileSync(path.join(REPORTS_DIR, 'spa-bundle-injection.json'), 'utf8'),
    );

    expect(Object.keys(second.byFeature)).toEqual(Object.keys(first.byFeature));
  });

  /**
   * The regression branch's per-group delta is `count - baseline.groups[key]`,
   * and that subtraction only means something when both runs put the key in the
   * same bucket. The GROUP_CAP fold breaks that for two kinds of key (follow-up
   * of #7679), and both used to print a wrong number in silence:
   *
   *   • `<other>` — this run folds the tail of ITS key set, the baseline folded
   *     the tail of a different one (or, as here, was not folded at all and has
   *     no `<other>` entry, so the lookup reads 0 and the whole fold is
   *     reported as a `+count` regression of a single "area");
   *   • any key ABSENT from a folded baseline — absent is "0 offenders then" OR
   *     "inside the baseline's own `<other>` then", and the file cannot tell
   *     the two apart, so reading it as 0 invents a regression.
   *
   * Both now print `baseline=n/a, delta=n/a` with the reason. Comparable keys
   * keep their exact numeric delta.
   */
  it('prints no delta for <other> against an unfolded baseline, and keeps it for the comparable keys', () => {
    // The pinned baseline (total=5, groups={}) is well under PAGES, so this run
    // takes the regression branch — the only one that prints per-group deltas.
    const { stdout } = run(manyWorkdir);
    expect(stdout).toMatch(/regression: \d+ files missing the SPA bundle/);

    const otherLine = stdout.split('\n').find((l) => l.includes('× <other>'));
    expect(otherLine).toBeDefined();
    expect(otherLine).toContain('baseline=n/a, delta=n/a: overflow bucket');
    // The bug being fixed: `<other>` reported as a +200 regression of one area.
    expect(otherLine).not.toMatch(/delta=[+-]?\d/);

    // A retained key is a homologous bucket — its exact delta is unchanged.
    expect(stdout).toMatch(/× area-\d+\/p {2}\(baseline=0, delta=\+1\)/);
  });

  it('prints no delta for a key that a FOLDED baseline can only report as "0 or <other>"', () => {
    const original = fs.readFileSync(BASELINE, 'utf8');
    try {
      // A baseline that was itself folded. EVEN-indexed keys are real entries;
      // odd-indexed ones are either genuinely absent or inside its `<other>`,
      // and the file cannot say which. Half and half because the regression
      // branch only prints the top REGRESSION_GROUPS_SHOWN groups and every
      // fixture key ties at count 1, so which keys land in that slice is not
      // fixed — this way the slice contains both kinds whatever it holds.
      const foldedGroups: Record<string, number> = { '<other>': 4 };
      for (let i = 0; i < PAGES; i += 2) foldedGroups[`area-${i}/p`] = 1;
      fs.writeFileSync(
        BASELINE,
        JSON.stringify({
          total: 5,
          groups: foldedGroups,
          byFeatureTruncated: true,
          groupCap: GROUP_CAP,
        }),
        'utf8',
      );
      const { stdout } = run(manyWorkdir);
      expect(stdout).toMatch(/regression: \d+ files missing the SPA bundle/);

      // Absent from a folded baseline → no delta, with the reason.
      expect(stdout).toMatch(
        /× area-\d+\/p {2}\(baseline=n\/a, delta=n\/a: absent from a folded baseline/,
      );
      // Present in it → still compared exactly (1 offender now, 1 then).
      expect(stdout).toMatch(/× area-\d+\/p {2}\(baseline=1, delta=0\)/);
      // And every shown key that carries a delta is one the baseline knows.
      for (const line of stdout.split('\n')) {
        const m = line.match(/× (area-\d+\/p) {2}\(baseline=(\d+),/);
        if (m) expect(foldedGroups[m[1]]).toBe(Number(m[2]));
      }
      // And the footer says the breakdown carries un-comparable buckets.
      expect(stdout).toMatch(/group\(s\) above carry no delta/);
    } finally {
      fs.writeFileSync(BASELINE, original, 'utf8');
    }
  });
});
