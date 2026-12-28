// @vitest-environment node
//
// Regression coverage for issue #4887 — "previousSlugs writer regression".
//
// The "Recover Lost previousSlugs" monitor kept reporting 45-383 silently
// dropped previousSlugs entries per run (threshold 10) and blamed a crawler
// bypass of addPreviousSlugForLocale/captureLostSlugs. No .mjs writer was at
// fault: the loss happens AFTER node exits, inside git-commit-data.sh's JSON
// 3-way merge.
//
// commit_isolated_from_worktree() resolves `base_sha` once from the job's
// checkout HEAD and deliberately never fast-forwards it, so a workflow that
// invokes the script several times in one job (translate-pending.yml commits
// translations, then title fixes, then regenerated slugs) merges its later
// commits against a base that is already one-or-more of its own commits old.
// mergeArrayByDelta()'s multiset semantics then reads that stale base as
// intent:
//
//   • entries on remote but not in the stale base look like local additions
//     and get appended again      → duplicates injected;
//   • the next writer's `new Set` normalisation then reads as
//     `count_base - count_local` intentional removals → the merge DELETES
//     those slugs from remote.
//
// Both halves are fixed by giving the append-only SEO registries their real
// semantics: an ordered set union of remote and local that ignores base.
//
// Every fixture below is built from RELATIVE dates only (no calendar
// literals) so the suite can never rot.

import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve, dirname, relative } from 'node:path';
import { digestDocument } from '../scripts/lib/crawler-generation-contract.mjs';
import { writeCompatPaths, readCompatPathsStrict, COMPAT_SHARD_COUNT, compatShardFile } from '../scripts/lib/compat-paths-store.mjs';
import { localeRouteKeys } from '../scripts/lib/expired-jobs-archive.mjs';
import { SLUG_REGISTRY_CORRECTIONS } from '../scripts/lib/slug-registry-corrections.mjs';
import { getPreviousSlugsForLocale } from '../scripts/lib/dedicated-crawler-common.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT_PATH = resolve(ROOT, 'scripts/lib/git-commit-data.sh');

// The script uses `declare -A` (associative arrays), requiring bash 4+.
const BASH_BIN = ['/opt/homebrew/bin/bash', '/usr/local/bin/bash'].find(existsSync) ?? 'bash';

const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString();

interface Harness {
  originDir: string;
  repoDir: string;
  otherDir: string;
}

function initHarness(): Harness {
  const originDir = mkdtempSync(join(tmpdir(), 'gcd-appendonly-origin-'));
  const repoDir = mkdtempSync(join(tmpdir(), 'gcd-appendonly-repo-'));
  const otherDir = mkdtempSync(join(tmpdir(), 'gcd-appendonly-other-'));
  execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', originDir]);
  execFileSync('git', ['clone', '-q', originDir, repoDir]);
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
  return { originDir, repoDir, otherDir };
}

function writeJson(dir: string, relPath: string, value: unknown): void {
  mkdirSync(dirname(join(dir, relPath)), { recursive: true });
  writeFileSync(join(dir, relPath), `${JSON.stringify(value, null, 2)}\n`);
}

function commitAndPush(dir: string, message: string): void {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir });
  execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: dir });
}

/** Simulates the OTHER writer that pushed to origin/main after our checkout. */
function pushFromConcurrentWriter(
  h: Harness,
  mutate: (cloneDir: string) => void,
  message: string,
): void {
  const clone = join(h.otherDir, `clone-${Math.random().toString(36).slice(2, 8)}`);
  execFileSync('git', ['clone', '-q', h.originDir, clone]);
  execFileSync('git', ['config', 'user.email', 'other@example.com'], { cwd: clone });
  execFileSync('git', ['config', 'user.name', 'Other'], { cwd: clone });
  mutate(clone);
  commitAndPush(clone, message);
}

function runScript(h: Harness, extraPaths: string[], sliceFile?: string): void {
  execFileSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'test commit', ...extraPaths], {
    cwd: h.repoDir,
    env: {
      ...process.env,
      ...(sliceFile ? { JOBS_SLICE_FILE: sliceFile } : {}),
      SKIP_AI_TRANSLATION: '1',
      SLUG_HISTORY_SUMMARY_FILE: join(h.repoDir, 'no-such-slug-history-summary.txt'),
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      GITHUB_RUN_ID: '',
      GITHUB_REPOSITORY: '',
      GITHUB_OUTPUT: '',
    },
  });
}
function runLegacyScript(h: Harness, extraPaths: string[]): string {
  return execFileSync(BASH_BIN, [SCRIPT_PATH, 'test commit', ...extraPaths], {
    cwd: h.repoDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      JOBS_SLICE_FILE: '',
      DATA_PIPELINE_LEASE: '0',
      SKIP_AI_TRANSLATION: '1',
      SLUG_HISTORY_SUMMARY_FILE: join(h.repoDir, 'no-such-slug-history-summary.txt'),
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      GITHUB_RUN_ID: '',
      GITHUB_REPOSITORY: '',
      GITHUB_OUTPUT: '',
    },
  });
}
function runExtraOnlyScript(h: Harness, extraPaths: string[]): void {
  execFileSync(BASH_BIN, [SCRIPT_PATH, '--extra-only', 'record generation ledger', ...extraPaths], {
    cwd: h.repoDir,
    env: { ...process.env, SKIP_AI_TRANSLATION: '1', SLUG_HISTORY_SUMMARY_FILE: join(h.repoDir, 'none.txt'), GH_TOKEN: '', GITHUB_TOKEN: '', GITHUB_RUN_ID: '', GITHUB_REPOSITORY: '', GITHUB_OUTPUT: '' },
  });
}

function runScratchPeakMeasurement(skipPerFileCleanup: boolean): number {
  const h = initHarness();
  const shimDir = mkdtempSync(join(tmpdir(), 'gcd-scratch-peak-shim-'));
  const metricsLog = join(shimDir, 'metrics.tsv');
  const realRm = execFileSync('which', ['rm'], { encoding: 'utf8' }).trim();
  const rmShim = join(shimDir, 'rm');
  const pathOne = 'data/jobs/expired/by-crawler/first.json';
  const pathTwo = 'data/jobs/expired/by-crawler/second.json';
  writeFileSync(
    rmShim,
    `#!/bin/bash
set -u
real_rm=${JSON.stringify(realRm)}
metrics_log=${JSON.stringify(metricsLog)}
skip_cleanup=${JSON.stringify(skipPerFileCleanup ? '1' : '0')}
total_bytes=0
for merge_dir in /tmp/crawler-commit-merge.*; do
  [ -d "$merge_dir" ] || continue
  # \`-sk\`, not \`-sb\`: the latter is GNU only, and on macOS every peak read 0.
  kib=$(du -sk -- "$merge_dir" 2>/dev/null | awk '{print $1}')
  bytes=$(( \${kib:-0} * 1024 ))
  total_bytes=$((total_bytes + \${bytes:-0}))
done
printf '%s\\t%s\\n' "$(date +%s%N)" "$total_bytes" >> "$metrics_log"
if [ "$skip_cleanup" = '1' ]; then
  cleanup_paths=0
  for arg in "$@"; do
    case "$arg" in
      /tmp/crawler-commit-merge.*/*) cleanup_paths=$((cleanup_paths + 1)) ;;
    esac
  done
  if [ "$cleanup_paths" -ge 5 ]; then exit 0; fi
fi
exec "$real_rm" "$@"
`,
    { mode: 0o755 },
  );

  try {
    for (const [path, crawler] of [[pathOne, 'first'], [pathTwo, 'second']] as const) {
      writeJson(h.repoDir, path, [{ crawler, phase: 'base' }]);
    }
    commitAndPush(h.repoDir, 'seed scratch peak benchmark');
    for (const [path, crawler] of [[pathOne, 'first'], [pathTwo, 'second']] as const) {
      writeJson(h.repoDir, path, [{ crawler, phase: 'updated' }]);
    }

    const result = spawnSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'scratch peak benchmark'], {
      cwd: h.repoDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
        JOBS_SLICE_FILE: '',
        DATA_PIPELINE_LEASE: '0',
        SKIP_AI_TRANSLATION: '1',
        SLUG_HISTORY_SUMMARY_FILE: join(h.repoDir, 'no-such-slug-history-summary.txt'),
        GH_TOKEN: '',
        GITHUB_TOKEN: '',
        GITHUB_RUN_ID: '',
        GITHUB_REPOSITORY: '',
        GITHUB_OUTPUT: '',
      },
    });
    const output = `${result.stdout}${result.stderr}`;
    expect(result.status, output).toBe(0);

    const peaks = readFileSync(metricsLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => Number(line.split('\t')[1]));
    expect(peaks.length).toBeGreaterThan(0);
    return Math.max(...peaks);
  } finally {
    cleanup(h);
    rmSync(shimDir, { recursive: true, force: true });
  }
}

/** Reads a file back from origin/main — i.e. what was actually pushed. */
function readFromOrigin<T>(h: Harness, relPath: string): T {
  const out = execFileSync('git', ['show', `main:${relPath}`], {
    cwd: h.originDir,
    encoding: 'utf8',
    // Real crawler slices can exceed Node's 1 MiB default (acme.json is
    // currently ~1.4 MiB). The test must inspect the complete JSON, not turn a
    // valid large slice into an unrelated ENOBUFS failure.
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(out) as T;
}
function readLedgerFromOrigin(h: Harness, relPath: string): unknown[] {
  return execFileSync('git', ['show', `main:${relPath}`], { cwd: h.originDir, encoding: 'utf8' }).trim().split('\n').map((line) => JSON.parse(line));
}
function ledgerEntry(runId: string) {
  const payload = { schemaVersion: 1, group: '01', generationToken: '9001-2', callerRepository: 'nanakokyobashi-rgb/frontaliere-articles', callerRunId: runId, callerRunAttempt: 1, checkedAt: daysAgo(1), remoteCommit: 'a'.repeat(40), manifestDigest: `sha256:${runId.padStart(64, '0')}`, valid: false, reasons: ['wait_failed'] };
  return { ...payload, digest: digestDocument(payload) };
}

function cleanup(h: Harness): void {
  for (const d of [h.originDir, h.repoDir, h.otherDir]) rmSync(d, { recursive: true, force: true });
}

interface JobRecord {
  url: string;
  slug: string;
  crawledAt: string;
  previousSlugs: string[];
  previousSlugsByLocale: Record<string, string[]>;
}

function job(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    url: 'https://example.ch/jobs/acme-1',
    slug: 'operaio-acme-lugano',
    crawledAt: daysAgo(1),
    previousSlugs: [],
    previousSlugsByLocale: {},
    ...overrides,
  };
}

const SLICE = 'data/jobs/by-crawler/acme.json';

describe('git-commit-data.sh 3-way merge — append-only slug/path registries (#4887)', () => {
  it('canonicalizes expired routes after a successful stash pop', () => {
    const h = initHarness();
    const expiredSlice = 'data/jobs/expired/by-crawler/fachkraft.json';
    const expiredEntry = (slug: string, expiredAt: string) => ({
      companyKey: 'fachkraft',
      canton: 'TI',
      slug,
      slugByLocale: { it: slug, de: `${slug}-de` },
      previousSlugs: ['shared-fachkraft-route'],
      previousSlugsByLocale: {
        it: ['shared-fachkraft-route'],
        de: ['shared-fachkraft-route'],
      },
      expiredAt,
    });

    try {
      writeJson(h.repoDir, expiredSlice, []);
      commitAndPush(h.repoDir, 'seed expired archive');
      pushFromConcurrentWriter(
        h,
        (dir) => writeFileSync(join(dir, 'remote-only.txt'), 'remote change\n'),
        'remote non-conflicting update',
      );

      writeJson(h.repoDir, expiredSlice, [
        expiredEntry('fachkraft-older', daysAgo(5)),
        expiredEntry('fachkraft-newer', daysAgo(1)),
      ]);

      const output = runLegacyScript(h, [expiredSlice]);
      const published = readFromOrigin<Array<{ slug: string }>>(h, expiredSlice);
      expect(published).toHaveLength(1);
      expect(published[0].slug).toBe('fachkraft-newer');
      expect(output).toContain(`canonicalized expired archive slice ${expiredSlice}`);
    } finally {
      cleanup(h);
    }
  });

  it('does not leave the served slug in its own locale history after the union', () => {
    const h = initHarness();
    const slice = 'data/jobs/by-crawler/acme.json';
    const job = (de: string, previousDe: string[]) => ({
      url: 'https://jobs.example.test/acme/1',
      id: 'acme-1',
      slug: 'ruolo-acme',
      slugByLocale: { it: 'ruolo-acme', de },
      ...(previousDe.length > 0
        ? { previousSlugs: previousDe, previousSlugsByLocale: { de: previousDe } }
        : {}),
    });
    const doc = (row: unknown) => ({ crawlerKey: 'acme', jobs: [row] });

    try {
      writeJson(h.repoDir, slice, doc(job('rolle-acme', [])));
      commitAndPush(h.repoDir, 'seed slice');
      // The other writer renamed the German slug; ours still has the old one
      // current and the new one as history.
      pushFromConcurrentWriter(
        h,
        (dir) => writeJson(dir, slice, doc(job('rolle-100-acme', ['rolle-acme']))),
        'rename',
      );
      writeJson(h.repoDir, slice, doc(job('rolle-acme', ['rolle-100-acme'])));

      runScript(h, [], slice);

      const [merged] = readFromOrigin<{ jobs: Array<ReturnType<typeof job>> }>(h, slice).jobs;
      const active = merged.slugByLocale.de;
      const history = merged.previousSlugsByLocale?.de ?? [];
      expect(history).not.toContain(active);
      expect(merged.previousSlugs ?? []).not.toContain(active);
      expect([active, ...history].sort()).toEqual(['rolle-100-acme', 'rolle-acme']);
    } finally {
      cleanup(h);
    }
  });

  it('re-canonicalizes expired routes after a concurrent 3-way slice merge', () => {
    const h = initHarness();
    const expiredSlice = 'data/jobs/expired/by-crawler/fachkraft.json';
    const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
    const expiredEntry = (slug: string, expiredAt: string) => ({
      companyKey: 'fachkraft',
      canton: 'TI',
      slug,
      slugByLocale: { it: slug, de: `${slug}-de` },
      previousSlugs: ['shared-fachkraft-route'],
      previousSlugsByLocale: {
        it: ['shared-fachkraft-route'],
        de: ['shared-fachkraft-route'],
      },
      expiredAt,
    });

    try {
      // The checkout base is empty. Two writers independently add different
      // current slugs that still claim the same historical route.
      writeJson(h.repoDir, expiredSlice, []);
      commitAndPush(h.repoDir, 'seed expired archive');
      const older = expiredEntry('fachkraft-older', daysAgo(5));
      const newer = expiredEntry('fachkraft-newer', daysAgo(1));
      pushFromConcurrentWriter(h, (dir) => writeJson(dir, expiredSlice, [older]), 'remote expired archive update');
      writeJson(h.repoDir, expiredSlice, [newer]);

      runScript(h, [], expiredSlice);

      const published = readFromOrigin<typeof older[]>(h, expiredSlice);
      expect(published).toHaveLength(1);
      expect(published[0].slug).toBe('fachkraft-newer');
      const routes = [...localeRouteKeys(published[0])];
      expect(new Set(routes).size).toBe(routes.length);
      expect(routes).toContain('/cerca-lavoro-ticino/fachkraft-older');
      expect(routes).toContain('/de/jobs-im-tessin/fachkraft-older-de');
      expect(routes).toContain('/cerca-lavoro-ticino/shared-fachkraft-route');
      expect(routes).toContain('/de/jobs-im-tessin/shared-fachkraft-route');
    } finally {
      cleanup(h);
    }
  });

  it('releases per-file isolated scratch while processing multiple expired slices', () => {
    const h = initHarness();
    const shimDir = mkdtempSync(join(tmpdir(), 'gcd-scratch-shim-'));
    const rmLog = join(shimDir, 'rm.log');
    const realRm = execFileSync('which', ['rm'], { encoding: 'utf8' }).trim();
    const rmShim = join(shimDir, 'rm');
    writeFileSync(
      rmShim,
      `#!/bin/bash
for arg in "$@"; do
  case "$arg" in
    *crawler-commit-merge.*/*)
      printf '%s\\n' "$arg" >> ${JSON.stringify(rmLog)}
      ;;
  esac
done
exec ${JSON.stringify(realRm)} "$@"
`,
      { mode: 0o755 },
    );

    const expiredPath = (crawler: string) => `data/jobs/expired/by-crawler/${crawler}.json`;
    try {
      for (const crawler of ['first', 'second']) writeJson(h.repoDir, expiredPath(crawler), [{ crawler, phase: 'base' }]);
      commitAndPush(h.repoDir, 'seed expired slices');
      for (const crawler of ['first', 'second']) writeJson(h.repoDir, expiredPath(crawler), [{ crawler, phase: 'updated' }]);

      const result = spawnSync(BASH_BIN, [SCRIPT_PATH, '--slice-only', 'scratch cleanup test'], {
        cwd: h.repoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
          JOBS_SLICE_FILE: '',
          DATA_PIPELINE_LEASE: '0',
          SKIP_AI_TRANSLATION: '1',
          SLUG_HISTORY_SUMMARY_FILE: join(h.repoDir, 'no-such-slug-history-summary.txt'),
          GH_TOKEN: '',
          GITHUB_TOKEN: '',
          GITHUB_RUN_ID: '',
          GITHUB_REPOSITORY: '',
          GITHUB_OUTPUT: '',
        },
      });
      const output = `${result.stdout}${result.stderr}`;
      expect(result.status, output).toBe(0);

      const removals = readFileSync(rmLog, 'utf8').split('\n').filter(Boolean);
      const firstRemoval = removals.findIndex((entry) => entry.endsWith('/candidate/data/jobs/expired/by-crawler/first.json'));
      const secondRemoval = removals.findIndex((entry) => entry.endsWith('/candidate/data/jobs/expired/by-crawler/second.json'));
      expect(firstRemoval).toBeGreaterThanOrEqual(0);
      expect(secondRemoval).toBeGreaterThan(firstRemoval);
    } finally {
      cleanup(h);
      rmSync(shimDir, { recursive: true, force: true });
    }
  });

  it('keeps peak per-file scratch below the retention baseline for the same batch', () => {
    const before = runScratchPeakMeasurement(true);
    const after = runScratchPeakMeasurement(false);
    console.log(`[scratch-peak] same 2-slice expired batch: before=${before} after=${after} bytes`);
    expect(after).toBeLessThan(before);
  });

  it('preserves concurrent crawler generation ledger appends', () => {
    const h = initHarness();
    const ledger = 'data/crawler-generation-ledger.jsonl';
    try {
      const base = ledgerEntry('1001');
      mkdirSync(dirname(join(h.repoDir, ledger)), { recursive: true });
      writeFileSync(join(h.repoDir, ledger), `${JSON.stringify(base)}\n`);
      commitAndPush(h.repoDir, 'seed ledger');
      const remote = ledgerEntry('1002');
      pushFromConcurrentWriter(h, (dir) => writeFileSync(join(dir, ledger), `${JSON.stringify(base)}\n${JSON.stringify(remote)}\n`), 'remote generation ledger append');
      const local = ledgerEntry('1003');
      writeFileSync(join(h.repoDir, ledger), `${JSON.stringify(base)}\n${JSON.stringify(local)}\n`);
      runExtraOnlyScript(h, [ledger]);
      const merged = readLedgerFromOrigin(h, ledger) as Array<{ callerRunId: string }>;
      expect(merged.map((entry) => entry.callerRunId)).toEqual(['1001', '1002', '1003']);
    } finally { cleanup(h); }
  });
  it('commits the first non-empty ledger when HEAD has no baseline path', () => {
    const h = initHarness();
    const ledger = 'data/crawler-generation-ledger.jsonl';
    try {
      writeFileSync(join(h.repoDir, 'README.md'), 'seed\n');
      commitAndPush(h.repoDir, 'seed non-ledger history');
      mkdirSync(dirname(join(h.repoDir, ledger)), { recursive: true });
      writeFileSync(join(h.repoDir, ledger), `${JSON.stringify(ledgerEntry('1001'))}\n`);

      runExtraOnlyScript(h, [ledger]);

      expect(readLedgerFromOrigin(h, ledger)).toHaveLength(1);
    } finally { cleanup(h); }
  });
  it('fails closed before pushing when an existing ledger baseline blob is unreadable', () => {
    const h = initHarness();
    const ledger = 'data/crawler-generation-ledger.jsonl';
    const shimDir = mkdtempSync(join(tmpdir(), 'gcd-ledger-git-shim-'));
    try {
      const base = ledgerEntry('1001');
      mkdirSync(dirname(join(h.repoDir, ledger)), { recursive: true });
      writeFileSync(join(h.repoDir, ledger), `${JSON.stringify(base)}\n`);
      commitAndPush(h.repoDir, 'seed ledger');
      const baselineBlob = execFileSync('git', ['rev-parse', `HEAD:${ledger}`], {
        cwd: h.repoDir,
        encoding: 'utf8',
      }).trim();
      writeFileSync(join(h.repoDir, ledger), `${JSON.stringify(base)}\n${JSON.stringify(ledgerEntry('1002'))}\n`);
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      writeFileSync(join(shimDir, 'git'), `#!/bin/bash
if [ "$1" = "cat-file" ] && [ "$2" = "-e" ] && [ "\${3:-}" = "$GIT_SPY_FAIL_OBJECT" ]; then
  echo "fatal: simulated missing ledger baseline blob" >&2
  exit 128
fi
exec "$GIT_REAL" "$@"
`, { mode: 0o755 });
      const before = execFileSync('git', ['rev-parse', 'main'], { cwd: h.originDir, encoding: 'utf8' }).trim();
      const result = spawnSync(BASH_BIN, [SCRIPT_PATH, '--extra-only', 'record generation ledger', ledger], {
        cwd: h.repoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${shimDir}${delimiter}${process.env.PATH ?? ''}`,
          GIT_REAL: realGit,
          GIT_SPY_FAIL_OBJECT: `${baselineBlob}^{blob}`,
          SKIP_AI_TRANSLATION: '1',
          SLUG_HISTORY_SUMMARY_FILE: join(h.repoDir, 'none.txt'),
          GH_TOKEN: '',
          GITHUB_TOKEN: '',
          GITHUB_RUN_ID: '',
          GITHUB_REPOSITORY: '',
          GITHUB_OUTPUT: '',
          MAX_PUSH_ATTEMPTS: '1',
        },
      });

      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(1);
      expect(`${result.stdout}\n${result.stderr}`).toContain('ledger baseline blob');
      expect(execFileSync('git', ['rev-parse', 'main'], { cwd: h.originDir, encoding: 'utf8' }).trim()).toBe(before);
    } finally {
      cleanup(h);
      rmSync(shimDir, { recursive: true, force: true });
    }
  });
  it('stages only the explicit ledger path in extra-only mode', () => {
    const h = initHarness();
    const ledger = 'data/crawler-generation-ledger.jsonl';
    try {
      const base = ledgerEntry('1001');
      mkdirSync(dirname(join(h.repoDir, ledger)), { recursive: true });
      writeFileSync(join(h.repoDir, ledger), `${JSON.stringify(base)}\n`);
      commitAndPush(h.repoDir, 'seed ledger');
      writeFileSync(join(h.repoDir, ledger), `${JSON.stringify(base)}\n${JSON.stringify(ledgerEntry('1002'))}\n`);
      writeJson(h.repoDir, SLICE, [job({ previousSlugs: ['sibling-only'] })]);

      runExtraOnlyScript(h, [ledger]);

      expect(readLedgerFromOrigin(h, ledger)).toHaveLength(2);
      expect(() => execFileSync('git', ['cat-file', '-e', `main:${SLICE}`], { cwd: h.originDir })).toThrow();
    } finally { cleanup(h); }
  });
  it('does not publish a brand-new zero-byte crawler generation ledger', () => {
    const h = initHarness();
    const ledger = 'data/crawler-generation-ledger.jsonl';
    try {
      writeFileSync(join(h.repoDir, 'README.md'), 'seed\n');
      commitAndPush(h.repoDir, 'seed non-ledger history');
      mkdirSync(dirname(join(h.repoDir, ledger)), { recursive: true });
      writeFileSync(join(h.repoDir, ledger), '');

      runExtraOnlyScript(h, [ledger]);

      expect(() => execFileSync('git', ['cat-file', '-e', `main:${ledger}`], { cwd: h.originDir })).toThrow();
      expect(readFileSync(join(h.repoDir, ledger), 'utf8')).toBe('');
    } finally { cleanup(h); }
  });
  it('unions previousSlugs instead of reading a deduped local array as intentional removals', () => {
    const h = initHarness();
    try {
      // Stale merge base: the job's checkout HEAD, carrying DUPLICATED entries
      // left behind by an earlier merge cycle (42 logical slugs stored twice).
      const historical = Array.from({ length: 8 }, (_, i) => `vecchio-slug-${i}`);
      writeJson(h.repoDir, SLICE, [job({ previousSlugs: [...historical, ...historical] })]);
      commitAndPush(h.repoDir, 'seed');

      // Concurrent writer normalised the array on origin/main: one copy each.
      pushFromConcurrentWriter(
        h,
        (dir) => writeJson(dir, SLICE, [job({ previousSlugs: [...historical] })]),
        'other writer: normalise previousSlugs',
      );

      // Our own worktree ALSO deduped (every writer funnels through
      // capSlugArray/`new Set`) and appended one freshly-renamed slug.
      writeJson(h.repoDir, SLICE, [
        job({ previousSlugs: [...historical, 'slug-appena-rinominato'] }),
      ]);

      runScript(h, [SLICE], SLICE);

      const merged = readFromOrigin<JobRecord[]>(h, SLICE);
      expect(merged).toHaveLength(1);
      // Pre-fix: mergeArrayByDelta computed removals = count_base(2) -
      // count_local(1) = 1 per fingerprint and deleted every historical slug
      // from remote, leaving only the new one.
      for (const slug of historical) {
        expect(merged[0].previousSlugs).toContain(slug);
      }
      expect(merged[0].previousSlugs).toContain('slug-appena-rinominato');
      // Set semantics: no duplicates survive the merge either, so the
      // inject-duplicates → read-dedupe-as-removal cycle cannot restart.
      expect(new Set(merged[0].previousSlugs).size).toBe(merged[0].previousSlugs.length);
    } finally {
      cleanup(h);
    }
  });

  it('never drops a previousSlug that only the concurrent writer knows about', () => {
    const h = initHarness();
    try {
      writeJson(h.repoDir, SLICE, [job({ previousSlugs: ['slug-base'] })]);
      commitAndPush(h.repoDir, 'seed');

      pushFromConcurrentWriter(
        h,
        (dir) => writeJson(dir, SLICE, [job({ previousSlugs: ['slug-base', 'solo-remoto'] })]),
        'other writer: rename captured on origin/main',
      );

      // Our stale snapshot never saw `solo-remoto`; it adds its own.
      writeJson(h.repoDir, SLICE, [job({ previousSlugs: ['slug-base', 'solo-locale'] })]);

      runScript(h, [SLICE], SLICE);

      const merged = readFromOrigin<JobRecord[]>(h, SLICE);
      expect(merged[0].previousSlugs).toEqual(
        expect.arrayContaining(['slug-base', 'solo-remoto', 'solo-locale']),
      );
    } finally {
      cleanup(h);
    }
  });

  it('applies the same set semantics per locale in previousSlugsByLocale', () => {
    const h = initHarness();
    try {
      const seed = ['alt-de-1', 'alt-de-2'];
      writeJson(h.repoDir, SLICE, [
        job({ previousSlugsByLocale: { de: [...seed, ...seed], en: ['old-en'] } }),
      ]);
      commitAndPush(h.repoDir, 'seed');

      pushFromConcurrentWriter(
        h,
        (dir) =>
          writeJson(dir, SLICE, [
            job({ previousSlugsByLocale: { de: [...seed], en: ['old-en', 'old-en-remote'] } }),
          ]),
        'other writer: locale slug regen',
      );

      writeJson(h.repoDir, SLICE, [
        job({ previousSlugsByLocale: { de: [...seed, 'alt-de-3'], en: ['old-en'] } }),
      ]);

      runScript(h, [SLICE], SLICE);

      const merged = readFromOrigin<JobRecord[]>(h, SLICE);
      expect(merged[0].previousSlugsByLocale.de).toEqual(
        expect.arrayContaining([...seed, 'alt-de-3']),
      );
      expect(new Set(merged[0].previousSlugsByLocale.de).size).toBe(
        merged[0].previousSlugsByLocale.de.length,
      );
      // The concurrent writer's EN capture must survive our stale EN snapshot.
      expect(merged[0].previousSlugsByLocale.en).toEqual(
        expect.arrayContaining(['old-en', 'old-en-remote']),
      );
    } finally {
      cleanup(h);
    }
  });

  // Sibling class (Non-Negotiable #6): the same stale-base multiset delta runs
  // over every append-only registry this script commits. data/seo-404-compat
  // has a `merge=compat-shard` set-union driver in .gitattributes, but that
  // only covers the REBASE path — the grouped-isolated commit path never
  // rebases and reaches merge_json_3way instead.
  it('unions data/seo-404-compat shard paths (grouped-isolated path has no merge driver)', () => {
    const h = initHarness();
    const compatShardPaths = Array.from({ length: COMPAT_SHARD_COUNT }, (_, index) =>
      relative(h.repoDir, compatShardFile(index, h.repoDir)),
    );
    const compatManifestPath = 'data/seo-404-compat/manifest.json';
    const compatStorePaths = [...compatShardPaths, compatManifestPath];
    try {
      const seeded = ['/cerca-lavoro-ticino/a', '/cerca-lavoro-ticino/b'];
      writeCompatPaths({ source: 'test', lastUpdated: '2026-11-15', paths: seeded }, h.repoDir);
      commitAndPush(h.repoDir, 'seed');

      pushFromConcurrentWriter(
        h,
        (dir) => writeCompatPaths({
          source: 'test',
          lastUpdated: '2026-11-15',
          paths: [...seeded, '/cerca-lavoro-ticino/remoto'],
        }, dir),
        'discover-404s: new compat path',
      );

      writeCompatPaths({
        source: 'test',
        lastUpdated: '2026-11-15',
        paths: [...seeded, '/cerca-lavoro-ticino/locale'],
      }, h.repoDir);

      runScript(h, compatStorePaths);

      const all = compatShardPaths.flatMap((shardPath) =>
        readFromOrigin<{ paths: string[] }>(h, shardPath).paths,
      );
      expect(all).toEqual(
        expect.arrayContaining([...seeded, '/cerca-lavoro-ticino/remoto', '/cerca-lavoro-ticino/locale']),
      );
      expect(new Set(all).size).toBe(all.length);

      const manifest = readFromOrigin<{ totalPaths: number }>(h, compatManifestPath);
      expect(manifest.totalPaths).toBe(all.length);

      const strictDir = mkdtempSync(join(tmpdir(), 'gcd-compat-'));
      try {
        for (const shardPath of compatShardPaths) {
          writeJson(strictDir, shardPath, readFromOrigin(h, shardPath));
        }
        writeJson(strictDir, compatManifestPath, manifest);
        expect(() => readCompatPathsStrict(strictDir)).not.toThrow();
      } finally {
        rmSync(strictDir, { recursive: true, force: true });
      }
    } finally {
      cleanup(h);
    }
  });

  it('unions the root-level data/orphan-indexed-job-slugs.json registry', () => {
    const h = initHarness();
    const REGISTRY = 'data/orphan-indexed-job-slugs.json';
    try {
      const seeded = ['case-anziani', 'educatori'];
      writeJson(h.repoDir, REGISTRY, [...seeded, ...seeded]);
      commitAndPush(h.repoDir, 'seed');

      pushFromConcurrentWriter(
        h,
        (dir) => writeJson(dir, REGISTRY, [...seeded, 'nurses']),
        'sync-gsc-orphans: new orphan slug',
      );

      writeJson(h.repoDir, REGISTRY, [...seeded, 'logistica']);

      runScript(h, [REGISTRY]);

      const merged = readFromOrigin<string[]>(h, REGISTRY);
      expect(merged).toEqual(expect.arrayContaining([...seeded, 'nurses', 'logistica']));
      expect(new Set(merged).size).toBe(merged.length);
    } finally {
      cleanup(h);
    }
  });

  // Guard the blast radius: ordinary arrays must keep delta semantics, so a
  // crawler that genuinely drops a stale record still drops it.
  it('keeps multiset delta semantics for ordinary (non-registry) arrays', () => {
    const h = initHarness();
    const FILE = 'data/jobs/by-crawler/tags.json';
    try {
      writeJson(h.repoDir, FILE, [
        { url: 'https://example.ch/jobs/acme-1', tags: ['a', 'b', 'c'], crawledAt: daysAgo(2) },
      ]);
      commitAndPush(h.repoDir, 'seed');

      pushFromConcurrentWriter(
        h,
        (dir) =>
          writeJson(dir, FILE, [
            { url: 'https://example.ch/jobs/acme-1', tags: ['a', 'b', 'c', 'd'], crawledAt: daysAgo(1) },
          ]),
        'other writer: new tag',
      );

      // Local intentionally retires tag "b".
      writeJson(h.repoDir, FILE, [
        { url: 'https://example.ch/jobs/acme-1', tags: ['a', 'c'], crawledAt: daysAgo(1) },
      ]);

      runScript(h, [FILE], FILE);

      const merged = readFromOrigin<Array<{ tags: string[] }>>(h, FILE);
      expect(merged[0].tags).not.toContain('b');
      expect(merged[0].tags).toEqual(expect.arrayContaining(['a', 'c', 'd']));
    } finally {
      cleanup(h);
    }
  });

  it('refuses a catastrophic crawler-slice shrink at the isolated commit boundary', () => {
    const h = initHarness();
    try {
      const large = 'x'.repeat(700_000);
      writeJson(h.repoDir, SLICE, [
        { ...job({ url: 'https://example.ch/jobs/acme-1' }), description: large },
        { ...job({ url: 'https://example.ch/jobs/acme-2' }), description: large },
      ]);
      commitAndPush(h.repoDir, 'seed large crawler slice');

      writeJson(h.repoDir, SLICE, [
        { ...job({ url: 'https://example.ch/jobs/acme-1' }), description: 'short' },
      ]);

      expect(() => runScript(h, [SLICE], SLICE)).toThrow();
      expect(readFromOrigin<JobRecord[]>(h, SLICE)).toHaveLength(2);
    } finally {
      cleanup(h);
    }
  });

  it('allows only the proven Swiss Re foreign-listing prune at that boundary', () => {
    const h = initHarness();
    const swissReSlice = 'data/jobs/by-crawler/swiss-re.json';
    try {
      const large = 'x'.repeat(700_000);
      writeJson(h.repoDir, swissReSlice, [
        { url: 'https://jobs.swissre.com/bratislava', companyKey: 'swiss-re', location: 'Bratislava, SK', description: large },
        { url: 'https://jobs.swissre.com/mexico-city', companyKey: 'swiss-re', location: 'Mexico City, MX', description: large },
      ]);
      commitAndPush(h.repoDir, 'seed Swiss Re global listing');

      writeJson(h.repoDir, swissReSlice, [
        { url: 'https://jobs.swissre.com/zurich', companyKey: 'swiss-re', location: 'Zurich, CH', description: 'short' },
      ]);

      runScript(h, [swissReSlice], swissReSlice);
      expect(readFromOrigin<Array<{ location: string }>>(h, swissReSlice)).toEqual([
        expect.objectContaining({ location: 'Zurich, CH' }),
      ]);
    } finally {
      cleanup(h);
    }
  });
});

it('keeps the attested Vitrea hospitality removals through an overlapping three-way publish', () => {
  const h = initHarness();
  const slice = 'data/jobs/by-crawler/vitrea-gesundheit.json';
  try {
    const correction = SLUG_REGISTRY_CORRECTIONS.find(({ key }) => key === 'id|onlyfy.jobs|7fucdjp7605ic6xi6wk5yn527vbbrr9')!;
    const historical = Object.fromEntries(Object.entries(correction.locales).map(([locale, route]) => [locale, String(route!.from)]));
    const canonical = Object.fromEntries(Object.entries(correction.locales).map(([locale, route]) => [locale, route!.to]));
    const mpa = {
      ...job({
        url: 'https://vamed-ag-ch.onlyfy.jobs/de/job/7fucdjp7605ic6xi6wk5yn527vbbrr9',
        slug: canonical.it,
        previousSlugsByLocale: { it: ['assistente-medico-vitrea-dussnang'] },
        previousSlugs: ['assistente-medico-vitrea-dussnang'],
      }),
      id: 'vitrea-gesundheit-0496669fb737',
      canton: 'TG',
      slugByLocale: canonical,
    };
    const contaminated = { ...mpa, slug: historical.it, slugByLocale: historical };
    const denylistPath = 'data/prev-slug-restore-denylist.json';
    writeJson(h.repoDir, slice, { jobs: [contaminated] });
    writeFileSync(join(h.repoDir, denylistPath), readFileSync(join(ROOT, denylistPath)));
    commitAndPush(h.repoDir, 'seed contaminated canonicals');
    pushFromConcurrentWriter(h, (dir) => writeJson(dir, slice, {
      jobs: [{
        ...contaminated,
        previousSlugs: [...mpa.previousSlugs, ...Object.values(historical)],
      }],
    }), 'stale writer brings back foreign history');

    writeJson(h.repoDir, slice, { jobs: [mpa] });
    runScript(h, [], slice);
    const published = readFromOrigin<{ jobs: JobRecord[] }>(h, slice).jobs;
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      id: mpa.id,
      slug: mpa.slug,
      slugByLocale: canonical,
      previousSlugs: mpa.previousSlugs,
      previousSlugsByLocale: mpa.previousSlugsByLocale,
    });
  } finally {
    cleanup(h);
  }
});

describe('git-commit-data.sh preserved slugs never narrow a flat-only route', () => {
  const ACTIVE_IT = 'magazziniere-turno-serale-acme-lugano';
  const ACTIVE_OTHER = 'lagermitarbeiter-spaetschicht-acme-lugano';
  const OLD_IT = 'addetto-magazzino-serale-acme-lugano';
  const OLD_EN = 'evening-warehouse-clerk-acme-lugano';
  const OLD_FR = 'magasinier-du-soir-acme-lugano';
  const NEW_IT = 'magazziniere-notte-acme-lugano';
  const OLD_SLUGS = [ACTIVE_OTHER, OLD_IT, OLD_EN, OLD_FR];

  const withBuckets = () => job({
    slug: ACTIVE_IT,
    slugByLocale: { it: ACTIVE_IT, en: ACTIVE_OTHER, de: ACTIVE_OTHER, fr: ACTIVE_OTHER },
    previousSlugs: [...OLD_SLUGS],
    previousSlugsByLocale: { it: [ACTIVE_OTHER, OLD_IT], en: [OLD_EN], fr: [OLD_FR] },
  });
  // The incoming writer keeps three old slugs only in the flat array, where
  // each one is served under all four locales.
  const flatOnly = () => job({
    ...withBuckets(),
    previousSlugs: [...OLD_SLUGS, NEW_IT],
    previousSlugsByLocale: { it: [ACTIVE_OTHER, NEW_IT] },
  });

  const publishedJob = (h: Harness): JobRecord => readFromOrigin<{ jobs: JobRecord[] }>(h, SLICE).jobs[0];
  const missing = (expected: Set<string>, actual: Set<string>): string[] =>
    [...expected].filter((route) => !actual.has(route));

  function publish(base: JobRecord, local: JobRecord, remote?: JobRecord): Harness {
    const h = initHarness();
    writeJson(h.repoDir, SLICE, { jobs: [base] });
    commitAndPush(h.repoDir, 'seed slice');
    pushFromConcurrentWriter(
      h,
      (dir) => {
        if (remote) writeJson(dir, SLICE, { jobs: [remote] });
        else writeFileSync(join(dir, 'remote-only.txt'), 'remote change\n');
      },
      'concurrent writer',
    );
    writeJson(h.repoDir, SLICE, { jobs: [local] });
    runScript(h, [], SLICE);
    return h;
  }

  it('keeps every locale of a slug the incoming result holds flat-only', () => {
    const h = publish(withBuckets(), flatOnly());
    try {
      expect(missing(localeRouteKeys(flatOnly()), localeRouteKeys(publishedJob(h)))).toEqual([]);
    } finally {
      cleanup(h);
    }
  });

  it('keeps them when the merge result is the remote side (local equals base)', () => {
    const h = publish(withBuckets(), withBuckets(), flatOnly());
    try {
      expect(missing(localeRouteKeys(flatOnly()), localeRouteKeys(publishedJob(h)))).toEqual([]);
    } finally {
      cleanup(h);
    }
  });

  it('keeps them through a field-by-field merge when the history arrays do not conflict', () => {
    const h = publish(withBuckets(), flatOnly(), { ...withBuckets(), crawledAt: daysAgo(0) });
    try {
      expect(missing(localeRouteKeys(flatOnly()), localeRouteKeys(publishedJob(h)))).toEqual([]);
    } finally {
      cleanup(h);
    }
  });

  it('does not count a bucket for an unsupported locale as attribution', () => {
    const history = (previousSlugsByLocale: Record<string, string[]>) =>
      job({ slug: ACTIVE_IT, previousSlugs: [OLD_IT], previousSlugsByLocale });
    // Remote equals base, so the merge result is the local record.
    const h = publish(history({ en: [OLD_IT] }), history({ es: [OLD_IT] }));
    try {
      const published = publishedJob(h);
      for (const locale of ['it', 'en', 'de', 'fr']) {
        expect(getPreviousSlugsForLocale(published, locale)).toContain(OLD_IT);
      }
      expect(published.previousSlugsByLocale).toEqual({ es: [OLD_IT] });
    } finally {
      cleanup(h);
    }
  });

  it('still restores the bucket when it is the only evidence left for that slug', () => {
    // The stale writer dropped the history entirely: the buckets only survive
    // on the other side and must be banked back.
    const dropped = job({ ...withBuckets(), previousSlugs: [], previousSlugsByLocale: {} });
    const h = publish(withBuckets(), dropped);
    try {
      const published = publishedJob(h);
      // `it:<ACTIVE_OTHER>` is skipped by the older "active in any locale" rule,
      // with or without the flat-only check.
      expect(missing(localeRouteKeys(withBuckets()), localeRouteKeys(published))).toEqual([`unresolved:${JSON.stringify(['it', ACTIVE_OTHER])}`]);
      expect(published.previousSlugsByLocale.it).toEqual([OLD_IT]);
      expect(published.previousSlugsByLocale.en).toEqual([OLD_EN]);
      expect(published.previousSlugsByLocale.fr).toEqual([OLD_FR]);
    } finally {
      cleanup(h);
    }
  });
});
