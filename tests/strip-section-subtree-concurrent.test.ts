/**
 * Equivalence + race guard for the CONCURRENT section strip.
 *
 * deploy.yml's "Strip section subtrees" steps used to walk the sections one at a
 * time; they now fan out over the shared bounded-parallel driver (cap 4). Two
 * things have to hold for that to be a pure scheduling change, and both are
 * asserted here against the REAL scripts on a throwaway dist:
 *
 *   1. The resulting tree is identical to the sequential one. It is, because the
 *      section subtrees are disjoint by construction (section-shard-slugs.json
 *      maps each section to its own URL slug) and `rm -rf` of disjoint paths
 *      commutes — this test is what keeps that true if a slug ever nests.
 *
 *   2. The per-locale stripped-file TALLY is identical. This is the part a naive
 *      parallelisation gets wrong: the tally used to be a read-modify-write of
 *      one shared file, which loses updates under concurrency. It is not a
 *      cosmetic counter — push-locale-shard.sh adds it back to reconstruct the
 *      pre-strip shard size, so an under-count reads a PLANNED section split as
 *      a >50% partial-build regression, the shrink guard refuses the push, and
 *      that locale freezes on a stale shard (incident jul20). The first draft of
 *      this change used `flock` and this test caught it under-reporting 920/1000
 *      on a host without util-linux — hence the per-section tally files that
 *      shipped instead.
 *
 * The parallel case is run repeatedly: a lost update is a race, and a single
 * green pass proves nothing about one.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SLUGS = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'scripts/lib/section-shard-slugs.json'), 'utf8'),
) as Record<string, Record<string, string> | string>;

// The DEPLOYABLE set, from the same single source the workflow fans out over —
// not `Object.keys(SLUGS)`. The slugs file also carries the two `articoli*`
// sections, which deploy-shard-sections.sh excludes; seeding the fixture from
// the raw key list would leave their subtrees unstripped and make the tally
// look short by exactly their file count.
const SECTIONS = execFileSync('bash', ['scripts/lib/deploy-shard-sections.sh'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  encoding: 'utf8',
})
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean);

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* gone */
    }
  }
});

/** Fixture dist: every IT section subtree at an uneven size, plus a tree that must survive. */
function makeFixture(): { tmp: string; distDir: string; runnerTemp: string; total: number } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'strip-sections-'));
  tmpDirs.push(tmp);
  const distDir = path.join(tmp, 'dist');
  const runnerTemp = path.join(tmp, 'runner-temp');
  fs.mkdirSync(runnerTemp, { recursive: true });

  let total = 0;
  SECTIONS.forEach((section, i) => {
    const sub = (SLUGS[section] as Record<string, string>).it;
    // Uneven, like the real sections (ticino ~300k vs glarona ~6k): a balanced
    // fixture would hide a scheduling bug behind lockstep timing.
    const n = 3 + ((i * 7) % 17);
    for (let k = 0; k < n; k++) {
      const d = path.join(distDir, sub, `p${k}`);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'index.html'), 'x');
      total++;
    }
    fs.writeFileSync(path.join(runnerTemp, `shard-ok-${section}-it`), '');
  });
  fs.mkdirSync(path.join(distDir, 'calcolatore'), { recursive: true });
  fs.writeFileSync(path.join(distDir, 'calcolatore', 'index.html'), 'keep');
  fs.writeFileSync(path.join(distDir, 'sitemap.xml'), '<urlset/>');

  return { tmp, distDir, runnerTemp, total };
}

function liveEnv(runnerTemp: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, RUNNER_TEMP: runnerTemp };
  for (const s of SECTIONS) env[`${s.toUpperCase()}_SHARD_LIVE`] = 'true';
  return env;
}

function runBash(script: string, env: NodeJS.ProcessEnv): void {
  execFileSync('bash', ['-c', script], { cwd: REPO_ROOT, env, stdio: 'pipe' });
}

const SEQUENTIAL = `
set -uo pipefail
for s in $(bash scripts/lib/deploy-shard-sections.sh); do
  bash scripts/lib/strip-section-subtree.sh "$s" it "$TARGET"
done
bash scripts/lib/tally-stripped-sections.sh it >/dev/null
`;

// Byte-for-byte the shape deploy.yml runs (driver, cap, ordering, tally fold).
const PARALLEL = `
set -uo pipefail
source scripts/lib/bounded-parallel.sh
strip_one() { bash scripts/lib/strip-section-subtree.sh "$1" it "$TARGET"; }
order="$(bp_section_order "$TARGET" it)" || order="$(bash scripts/lib/deploy-shard-sections.sh)"
export BP_FAILED_FILE="$RUNNER_TEMP/shard-strip-failed-it.txt"
bp_run_bounded 4 strip_one $order || true
bash scripts/lib/tally-stripped-sections.sh it >/dev/null
`;

function survivors(distDir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(distDir, p));
    }
  };
  if (fs.existsSync(distDir)) walk(distDir);
  return out.sort();
}

function tally(runnerTemp: string): string {
  return fs.readFileSync(path.join(runnerTemp, 'shard-stripped-it'), 'utf8');
}

function fileCount(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    n += e.isDirectory() ? fileCount(full) : 1;
  }
  return n;
}

describe('concurrent section strip is a pure scheduling change', () => {
  it('leaves the same tree and the same tally as the sequential strip', () => {
    const seq = makeFixture();
    runBash(SEQUENTIAL, { ...liveEnv(seq.runnerTemp), TARGET: seq.distDir });

    const par = makeFixture();
    runBash(PARALLEL, { ...liveEnv(par.runnerTemp), TARGET: par.distDir });

    expect(survivors(par.distDir)).toEqual(survivors(seq.distDir));
    // Only the non-section content survives.
    expect(survivors(seq.distDir)).toEqual(['calcolatore/index.html', 'sitemap.xml']);
    expect(tally(par.runnerTemp)).toBe(tally(seq.runnerTemp));
    expect(Number(tally(par.runnerTemp))).toBe(seq.total);
  });

  it('tallies exactly the files removed by one section strip', () => {
    const f = makeFixture();
    const section = 'ticino';
    const sub = (SLUGS[section] as Record<string, string>).it;
    const sectionDir = path.join(f.distDir, sub);
    const before = fileCount(sectionDir);

    runBash(`bash scripts/lib/strip-section-subtree.sh ${section} it "$TARGET"`, {
      ...liveEnv(f.runnerTemp),
      TARGET: f.distDir,
    });

    expect(fileCount(sectionDir)).toBe(0);
    expect(Number(tally(f.runnerTemp))).toBe(before);
  });

  it('reports the identical tally on every repeat (a lost update is a race)', () => {
    const expected: string[] = [];
    for (let i = 0; i < 5; i++) {
      const f = makeFixture();
      runBash(PARALLEL, { ...liveEnv(f.runnerTemp), TARGET: f.distDir });
      expected.push(`${tally(f.runnerTemp)}/${f.total}`);
    }
    expect(new Set(expected).size).toBe(1);
    expect(expected[0].split('/')[0]).toBe(expected[0].split('/')[1]);
  });

  it('still keeps a section in dist when its push left no ok-marker', () => {
    const f = makeFixture();
    // Simulate one failed push: ticino must survive the strip, everything else goes.
    fs.rmSync(path.join(f.runnerTemp, 'shard-ok-ticino-it'));
    runBash(PARALLEL, { ...liveEnv(f.runnerTemp), TARGET: f.distDir });

    const ticinoSub = (SLUGS.ticino as Record<string, string>).it;
    const left = survivors(f.distDir);
    expect(left.some((p) => p.startsWith(`${ticinoSub}/`))).toBe(true);
    const otherSub = (SLUGS.glarona as Record<string, string>).it;
    expect(left.some((p) => p.startsWith(`${otherSub}/`))).toBe(false);
  });
});

/**
 * en/de/fr: a section subtree left in the locale dist after a failed section
 * push is not a fallback — the Worker reads a section path from the section
 * origin only (measured 2026-10-08: /de/jobs-im-tessin/ is 200 on the apex and
 * on origin-ticino-de, 404 on origin-de). It only inflated the locale shard:
 * the rejected ticino-de push left 573k files in dist/de and GitHub then
 * refused the `de` shard too, freezing the whole locale (runs 37728960699 and
 * 37754770528).
 */
describe('non-IT strip does not keep an unreachable copy after a failed section push', () => {
  function makeLocaleFixture(loc: 'en' | 'de' | 'fr') {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'strip-locale-'));
    tmpDirs.push(tmp);
    const distDir = path.join(tmp, 'dist');
    const runnerTemp = path.join(tmp, 'runner-temp');
    fs.mkdirSync(runnerTemp, { recursive: true });
    const counts: Record<string, number> = {};
    for (const section of ['ticino', 'glarona']) {
      const sub = (SLUGS[section] as Record<string, string>)[loc];
      const n = section === 'ticino' ? 6 : 2;
      for (let k = 0; k < n; k++) {
        const d = path.join(distDir, loc, sub, `p${k}`);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'index.html'), 'x');
      }
      counts[section] = n;
    }
    fs.writeFileSync(path.join(distDir, loc, 'index.html'), 'locale home');
    // glarona pushed fine, ticino was rejected: no ok-marker for it.
    fs.writeFileSync(path.join(runnerTemp, `shard-ok-glarona-${loc}`), '');
    return { distDir, runnerTemp, counts };
  }

  const stripBoth = (loc: string) => `
set -uo pipefail
bash scripts/lib/strip-section-subtree.sh ticino ${loc} "$TARGET"
bash scripts/lib/strip-section-subtree.sh glarona ${loc} "$TARGET"
bash scripts/lib/tally-stripped-sections.sh ${loc} >/dev/null
`;

  for (const loc of ['en', 'de', 'fr'] as const) {
    it(`${loc}: strips the rejected section, keeps the rest of the locale, and tallies both`, () => {
      const f = makeLocaleFixture(loc);
      runBash(stripBoth(loc), { ...liveEnv(f.runnerTemp), TARGET: f.distDir });

      expect(survivors(f.distDir)).toEqual([`${loc}/index.html`]);
      // The tally must include the failed section too: push-locale-shard.sh's
      // shrink guard rebuilds the pre-strip size from it.
      const tallied = Number(fs.readFileSync(path.join(f.runnerTemp, `shard-stripped-${loc}`), 'utf8'));
      expect(tallied).toBe(f.counts.ticino + f.counts.glarona);
    });
  }

  it('NEGATIVE CASE — a section that is not LIVE yet is still kept (seed phase), marker or not', () => {
    const f = makeLocaleFixture('de');
    const env = { ...liveEnv(f.runnerTemp), TARGET: f.distDir, TICINO_SHARD_LIVE: 'false' };
    runBash(stripBoth('de'), env);

    const ticinoSub = (SLUGS.ticino as Record<string, string>).de;
    const left = survivors(f.distDir);
    expect(left.filter((p) => p.startsWith(`de/${ticinoSub}/`))).toHaveLength(f.counts.ticino);
  });
});

/**
 * Unlinking ~2 million files took 450 s of the `en` tail (publish run
 * 51608154898). With enough free space the subtree is renamed out of dist
 * instead. dist and the tally must not be able to tell the difference.
 */
describe('strip by rename (SECTION_STRIP_MOVE_MIN_FREE_GIB)', () => {
  /** A `df` that reports the same filesystem and `availKb` free, whatever the host has. */
  function fakeDf(tmp: string, body: string): string {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'df'), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    return `${bin}:${process.env.PATH}`;
  }
  const dfOutput = (fsName: string, availKb: number) =>
    `echo "Filesystem 1024-blocks Used Available Capacity Mounted"; echo "${fsName} 151000000 1 ${availKb} 1% /"`;
  const GIB = 1048576;

  function strip(dfBody: string, extra: NodeJS.ProcessEnv = {}) {
    const f = makeFixture();
    const workspace = path.join(f.tmp, 'runner-workspace');
    fs.mkdirSync(workspace);
    runBash(PARALLEL, {
      ...liveEnv(f.runnerTemp),
      TARGET: f.distDir,
      PATH: fakeDf(f.tmp, dfBody),
      RUNNER_WORKSPACE: workspace,
      SECTION_STRIP_MOVE_MIN_FREE_GIB: '40',
      ...extra,
    });
    // Same dist and same tally in every case below, renamed or deleted.
    expect(survivors(f.distDir)).toEqual(['calcolatore/index.html', 'sitemap.xml']);
    expect(Number(tally(f.runnerTemp))).toBe(f.total);
    return { ...f, moved: fileCount(path.join(workspace, 'stripped-subtrees-it')) };
  }

  it('renames every subtree out of dist, and never into RUNNER_TEMP, which the runner empties', () => {
    const f = strip(dfOutput('/dev/root', 40 * GIB));
    expect(f.moved).toBe(f.total);
    expect(fs.existsSync(path.join(f.runnerTemp, 'stripped-subtrees-it'))).toBe(false);
  });

  it('reuses the count the push saved, and walks the subtree when that count is unusable', () => {
    const PATH_BODY = dfOutput('/dev/root', 40 * GIB);
    const run = (saved: string | null, pushed = true) => {
      const f = makeFixture();
      const workspace = path.join(f.tmp, 'runner-workspace');
      fs.mkdirSync(workspace);
      const sub = `en/${(SLUGS.ticino as Record<string, string>).en}`;
      fs.mkdirSync(path.join(f.distDir, sub), { recursive: true });
      for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(f.distDir, sub, `${n}.html`), 'x');
      if (pushed) fs.writeFileSync(path.join(f.runnerTemp, 'shard-ok-ticino-en'), '');
      if (saved !== null) fs.writeFileSync(path.join(f.runnerTemp, 'shard-srcn-ticino-en'), saved);
      runBash('bash scripts/lib/strip-section-subtree.sh ticino en "$TARGET"', {
        ...liveEnv(f.runnerTemp),
        TARGET: f.distDir,
        PATH: fakeDf(f.tmp, PATH_BODY),
        RUNNER_WORKSPACE: workspace,
        SECTION_STRIP_MOVE_MIN_FREE_GIB: '40',
      });
      expect(fs.existsSync(path.join(f.distDir, sub))).toBe(false);
      return fs.readFileSync(path.join(f.runnerTemp, 'shard-stripped-en'), 'utf8');
    };
    expect(run('7')).toBe('7');
    expect(run(null)).toBe('3');
    expect(run('')).toBe('3');
    expect(run('0')).toBe('3');
    expect(run('7', false)).toBe('3');
  });

  it('deletes as before when space is short, unreadable or on another filesystem', () => {
    expect(strip(dfOutput('/dev/root', 40 * GIB - 1)).moved).toBe(0);
    expect(strip('exit 1').moved).toBe(0);
    expect(strip(`case "$2" in *runner-workspace*) n=/dev/sdb1 ;; *) n=/dev/root ;; esac; ${dfOutput('$n', 90 * GIB)}`).moved).toBe(0);
  });

  it('deletes as before without the variable or without a runner workspace', () => {
    expect(strip(dfOutput('/dev/root', 90 * GIB), { SECTION_STRIP_MOVE_MIN_FREE_GIB: '' }).moved).toBe(0);
    expect(strip(dfOutput('/dev/root', 90 * GIB), { RUNNER_WORKSPACE: '' }).moved).toBe(0);
  });

  it('deletes as before when the rename itself fails', () => {
    const f = makeFixture();
    const workspace = path.join(f.tmp, 'runner-workspace');
    fs.mkdirSync(workspace);
    const PATH = fakeDf(f.tmp, dfOutput('/dev/root', 90 * GIB));
    fs.writeFileSync(path.join(f.tmp, 'bin', 'mv'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    runBash(PARALLEL, {
      ...liveEnv(f.runnerTemp),
      TARGET: f.distDir,
      PATH,
      RUNNER_WORKSPACE: workspace,
      SECTION_STRIP_MOVE_MIN_FREE_GIB: '40',
    });
    expect(survivors(f.distDir)).toEqual(['calcolatore/index.html', 'sitemap.xml']);
    expect(Number(tally(f.runnerTemp))).toBe(f.total);
    expect(fileCount(path.join(workspace, 'stripped-subtrees-it'))).toBe(0);
  });
});
