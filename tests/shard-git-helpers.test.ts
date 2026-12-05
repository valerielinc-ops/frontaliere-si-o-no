// Runtime (not just regex) coverage for scripts/lib/shard-git-helpers.sh
// (issue #4881, defects A/B). The bug these helpers fix was NOT visible to a
// regex-on-source-text assertion: `[ -f "$stage/.shard-deploys" ]` reads as
// perfectly reasonable bash, but is ALWAYS false against a
// `git clone --filter=blob:none --no-checkout` clone, because --no-checkout
// never materializes ANY working-tree file (see `git help clone`). Only
// actually running the helper against a real blobless clone proves the fix —
// see the first `describe` block below, which is the direct regression test
// for that latent defect.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync, execSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — runtime-neutral Worker helper has no separate declarations.
import { ticinoTreeBucket } from '../infra/cloudflare-worker/ticino-tree-bucket.js';
import corpusIdentity from '../scripts/lib/corpus-identity.json';

const HELPERS =
  process.env.SHARD_GIT_HELPERS_PATH || join(process.cwd(), 'scripts/lib/shard-git-helpers.sh');

function sh(cmd: string, cwd?: string): string {
  return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

// Runs one or more statements with shard-git-helpers.sh sourced. Statements
// may reference any of its functions directly.
// `env -u` keeps the PAT fallback (shard_pat_push) deterministic: a developer
// shell with GITHUB_PAT exported would otherwise make these tests take a
// different branch than CI does.
function runHelperScript(
  statements: string,
  timeoutMs = 10_000,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return execSync(
    `env -u GITHUB_PAT -u SHARD_PUSH_PAT bash -c 'set -uo pipefail; source "${HELPERS}"; ${statements}'`,
    {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
      env,
    },
  ).trim();
}

function gitIdentity(dir: string) {
  sh(`git -C "${dir}" config user.email test@example.com`);
  sh(`git -C "${dir}" config user.name "Test User"`);
}

describe('shard-git-helpers.sh (runtime, temp git fixtures)', () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'shard-git-helpers-'));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  describe('shard_read_counter', () => {
    // This is the direct regression test for the latent defect: both
    // push-section-shard.sh and push-locale-shard.sh read their bookkeeping
    // counters from a --no-checkout clone via `[ -f "$stage/.shard-deploys" ]`
    // — always false — so dcount/prev_n were always read as 0.
    let bare: string;
    let clone: string;

    beforeAll(() => {
      bare = join(root, 'counter-remote.git');
      sh(`git init -q --bare -b main "${bare}"`);

      const seed = join(root, 'counter-seed');
      sh(`mkdir -p "${seed}"`);
      writeFileSync(join(seed, 'index.html'), '<html>seed</html>');
      writeFileSync(join(seed, '.shard-deploys'), '3');
      writeFileSync(join(seed, '.shard-filecount'), '7');
      sh('git init -q -b main', seed);
      gitIdentity(seed);
      sh('git add -A', seed);
      sh('git commit -qm seed', seed);
      sh(`git push -q "${bare}" main`, seed);

      clone = join(root, 'counter-clone');
      sh(`git clone -q --depth 1 --filter=blob:none --no-checkout "${bare}" "${clone}"`);
    });

    it('clone under --no-checkout materializes NO working-tree file', () => {
      // Confirms the premise of the bug: a bare `[ -f ... ]` check against
      // this clone can never see the counter file.
      expect(existsSync(join(clone, '.shard-deploys'))).toBe(false);
      expect(existsSync(join(clone, 'index.html'))).toBe(false);
    });

    it('reads .shard-deploys via git-plumbing regardless of missing checkout', () => {
      const val = runHelperScript(`shard_read_counter "${clone}" .shard-deploys`);
      expect(val).toBe('3');
    });

    it('reads .shard-filecount via git-plumbing regardless of missing checkout', () => {
      const val = runHelperScript(`shard_read_counter "${clone}" .shard-filecount`);
      expect(val).toBe('7');
    });

    it('defaults to 0 for a path absent at HEAD', () => {
      const val = runHelperScript(`shard_read_counter "${clone}" .does-not-exist`);
      expect(val).toBe('0');
    });

    it('defaults to 0 for a clone with no commits yet (first push)', () => {
      const emptyBare = join(root, 'counter-empty-remote.git');
      sh(`git init -q --bare -b main "${emptyBare}"`);
      const emptyClone = join(root, 'counter-empty-clone');
      // No prior commit exists — this mirrors push-section-shard.sh's
      // "no prior clone (first push / transient)" branch, where the clone
      // itself fails and prev_n/dcount stay at their 0 default. Exercise the
      // function directly against a repo with zero commits (HEAD unresolved).
      sh(`git init -q -b main "${emptyClone}"`);
      const val = runHelperScript(`shard_read_counter "${emptyClone}" .shard-deploys`);
      expect(val).toBe('0');
    });

    it('fails closed when the tree lists a marker whose blob cannot be lazy-fetched', () => {
      const fakeGitDir = join(root, 'fake-git-bin');
      const fakeGit = join(fakeGitDir, 'git');
      sh(`mkdir -p "${fakeGitDir}"`);
      const realGit = sh('command -v git');
      writeFileSync(
        fakeGit,
        `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = "HEAD:.shard-deploys" ]; then exit 1; fi\ndone\nexec "${realGit}" "$@"\n`,
      );
      chmodSync(fakeGit, 0o755);

      const output = runHelperScript(
        `shard_read_counter "${clone}" .shard-deploys 2>&1; echo "RC=$?"`,
        10_000,
        { ...process.env, PATH: `${fakeGitDir}:${process.env.PATH || ''}` },
      );
      expect(output).toContain('marker .shard-deploys is listed at HEAD but its blob is unreadable');
      expect(output).toContain('RC=1');
    });
  });

  it('full shard overlays flatten when either marker lazy-fetch fails', () => {
    for (const script of ['scripts/lib/push-section-shard.sh', 'scripts/lib/push-locale-shard.sh']) {
      const source = readFileSync(join(process.cwd(), script), 'utf8');
      expect(source).toContain('if ! dcount="$(shard_read_counter "$stage" .shard-deploys)"');
      expect(source).toContain('marker lazy-fetch failed');
      expect(source).toContain('shard_orphan_init "$stage"');
    }
  });

  it('both shard pushers verify every source path after staging, not only the file count', () => {
    for (const script of ['scripts/lib/push-section-shard.sh', 'scripts/lib/push-locale-shard.sh']) {
      const source = readFileSync(join(process.cwd(), script), 'utf8');
      expect(source).toContain('shard_assert_source_paths_indexed');
      expect(source).toContain('source path integrity check failed');
    }
  });

  it('anchors the locale build directory before changing into the staging repo', () => {
    const source = readFileSync(join(process.cwd(), 'scripts/lib/push-locale-shard.sh'), 'utf8');
    const resolvedDist = source.indexOf('dist_dir="$(cd -- "$dist_dir" && pwd)"');
    const firstPush = source.indexOf('push_shard "$loc"');

    expect(resolvedDist).toBeGreaterThan(-1);
    expect(firstPush).toBeGreaterThan(resolvedDist);
    expect(source).toContain('locale shard source directory');
  });

  describe('shard_orphan_init', () => {
    it('creates a fresh repo on branch main with zero commits', () => {
      const dir = join(root, 'orphan-init-target');
      sh(`mkdir -p "${dir}"`);
      runHelperScript(`shard_orphan_init "${dir}"`);
      // symbolic-ref (not rev-parse --abbrev-ref) is the correct probe here:
      // HEAD is an unborn branch (no commit yet), and `rev-parse --abbrev-ref
      // HEAD` fails to resolve an unborn HEAD ("ambiguous argument 'HEAD'").
      expect(sh(`git -C "${dir}" symbolic-ref --short HEAD`)).toBe('main');
      expect(() => sh(`git -C "${dir}" rev-parse HEAD`)).toThrow();
    });
  });

  describe('manifest tombstone cross-check', () => {
    function stageWithFiles(name: string, files: Record<string, string>): string {
      const stage = join(root, name);
      sh(`mkdir -p "${stage}"`);
      sh('git init -q -b main', stage);
      gitIdentity(stage);
      for (const [relativePath, content] of Object.entries(files)) {
        const target = join(stage, relativePath);
        sh(`mkdir -p "${join(target, '..')}"`);
        writeFileSync(target, content);
      }
      sh('git add -A', stage);
      sh('git commit -qm seed', stage);
      return stage;
    }

    function removeStale(
      stage: string,
      payload: string,
      removed: string,
      manifestPayload = payload,
    ): string {
      return runHelperScript(
        `SHARD_DELTA_REMOVED_FILES=0; SHARD_DELTA_CONTENT_CHANGES=0; `
          + `SHARD_DELTA_REASON=''; shard_delta_remove_stale_payload_paths "${stage}" en "${payload}" "${removed}" 1 "${manifestPayload}" 2>&1; `
          + 'rc=$?; echo "RC=$rc REASON=$SHARD_DELTA_REASON"',
      );
    }

    it('tratta come no-op un tombstone ancora rappresentato dal payload corrente', () => {
      const stage = stageWithFiles('tombstone-live-stage', {
        'en/jobs/job/index.html': '<html>replacement route</html>',
      });
      const payload = join(root, 'tombstone-live-payload');
      const removed = join(root, 'tombstone-live-removed');
      const manifestPayload = join(root, 'tombstone-live-manifest-payload');
      writeFileSync(payload, 'jobs/job/index.html\0');
      writeFileSync(removed, 'en/jobs/job/\0');
      writeFileSync(manifestPayload, 'jobs/job/index.html\0');

      const output = removeStale(stage, payload, removed, manifestPayload);
      expect(output).toContain('manifest tombstone no-op');
      expect(output).toContain('target already absent or retained by current payload');
      expect(output).toContain('RC=0 REASON=');
      expect(output).not.toContain('cross-check failed');
    });

    it('tratta come no-op un tombstone il cui target non è nell’indice precedente', () => {
      const stage = stageWithFiles('tombstone-absent-stage', {
        'en/jobs/other/index.html': '<html>other</html>',
      });
      const payload = join(root, 'tombstone-absent-payload');
      const removed = join(root, 'tombstone-absent-removed');
      const manifestPayload = join(root, 'tombstone-absent-manifest-payload');
      // The current payload has a route related to the tombstone, but the
      // seeded HEAD does not. This is the production-shaped false fallback:
      // current payload membership alone must not turn an absent tombstone
      // target into a cross-check failure.
      writeFileSync(payload, 'jobs/gone/index.html\0');
      writeFileSync(removed, 'en/jobs/gone/\0');
      writeFileSync(manifestPayload, '');

      const output = removeStale(stage, payload, removed, manifestPayload);
      expect(output).toContain('manifest tombstone no-op');
      expect(output).toContain('en/jobs/gone');
      expect(output).toContain('reason=absent from indexed HEAD');
      expect(output).toContain('RC=0 REASON=');
    });

    it('tratta il payload live non coperto dal manifest come overlay unmanifested', () => {
      const stage = stageWithFiles('tombstone-unmanifested-stage', {
        'en/jobs/job/index.html': '<html>orphan route</html>',
      });
      const payload = join(root, 'tombstone-unmanifested-payload');
      const removed = join(root, 'tombstone-unmanifested-removed');
      const manifestPayload = join(root, 'tombstone-unmanifested-manifest-payload');
      writeFileSync(payload, 'jobs/job/index.html\0');
      writeFileSync(removed, 'en/jobs/job/\0');
      writeFileSync(manifestPayload, '');

      const output = removeStale(stage, payload, removed, manifestPayload);
      expect(output).toContain('manifest tombstone no-op');
      expect(output).toContain('reason=retained by current unmanifested payload; source overlay will replace it');
      expect(output).toContain('RC=0 REASON=');
      expect(output).not.toContain('cross-check failed');
    });

    it('fa fallback se un file unchanged non è presente nell’indice HEAD', () => {
      const stage = stageWithFiles('unchanged-missing-stage', {
        'en/jobs/other/index.html': '<html>other</html>',
      });
      const unchanged = join(root, 'unchanged-missing-files');
      writeFileSync(unchanged, 'jobs/gone/index.html\0');

      const output = runHelperScript(
        `SHARD_DELTA_REASON=''; shard_delta_check_unchanged_payload_paths "${stage}" en "${unchanged}" 2>&1; `
          + 'rc=$?; echo "RC=$rc REASON=$SHARD_DELTA_REASON"',
      );
      expect(output).toContain('unchanged payload check failed: missing=1');
      expect(output).toContain('missing path=en/jobs/gone/index.html reason=absent from indexed HEAD');
      expect(output).toContain('RC=1 REASON=unchanged payload missing from indexed HEAD');
    });

    it('rifiuta un overlay quando il conteggio è salvo ma manca una route esatta', () => {
      const stage = stageWithFiles('source-path-missing-stage', {
        'en/jobs/kept/index.html': '<html>kept</html>',
        'en/jobs/extra/index.html': '<html>extra</html>',
      });
      const source = join(root, 'source-path-missing-source');
      sh(`mkdir -p "${join(source, 'jobs/kept')}" "${join(source, 'jobs/gone')}"`);
      writeFileSync(join(source, 'jobs/kept/index.html'), '<html>kept</html>');
      writeFileSync(join(source, 'jobs/gone/index.html'), '<html>gone</html>');

      const output = runHelperScript(
        `SHARD_DELTA_REASON=''; shard_assert_source_paths_indexed "${stage}" "${source}" en test-shard 2>&1; `
          + 'rc=$?; echo "RC=$rc REASON=$SHARD_DELTA_REASON"',
      );
      expect(output).toContain('test-shard source path integrity failed: missing=1');
      expect(output).toContain('missing path=en/jobs/gone/index.html');
      expect(output).toContain('RC=1 REASON=source payload path missing from indexed tree');
    });

    it('accetta tutti i path della sorgente anche quando lo shard ha file extra', () => {
      const stage = stageWithFiles('source-path-complete-stage', {
        'en/jobs/kept/index.html': '<html>kept</html>',
        'en/jobs/gone/index.html': '<html>gone</html>',
        'en/jobs/extra/index.html': '<html>extra</html>',
      });
      const source = join(root, 'source-path-complete-source');
      sh(`mkdir -p "${join(source, 'jobs/kept')}" "${join(source, 'jobs/gone')}"`);
      writeFileSync(join(source, 'jobs/kept/index.html'), '<html>kept</html>');
      writeFileSync(join(source, 'jobs/gone/index.html'), '<html>gone</html>');

      const output = runHelperScript(
        `SHARD_DELTA_REASON=''; shard_assert_source_paths_indexed "${stage}" "${source}" en test-shard; `
          + 'echo "RC=$? REASON=$SHARD_DELTA_REASON"',
      );
      expect(output).toBe('RC=0 REASON=');
    });

    it('accetta i path canonici quando l’indice usa il fan-out fisico di Ticino', () => {
      const prefix = 'cerca-lavoro-ticino';
      const entry = 'Ir-Job-123';
      const stage = stageWithFiles('ticino-source-path-stage', {
        [`${prefix}/index.html`]: '<html>section</html>',
        [`${prefix}/_tree/${ticinoTreeBucket(entry)}/${entry}/index.html`]: '<html>job</html>',
      });
      const source = join(root, 'ticino-source-path-source');
      sh(`mkdir -p "${join(source, entry)}"`);
      writeFileSync(join(source, 'index.html'), '<html>section</html>');
      writeFileSync(join(source, entry, 'index.html'), '<html>job</html>');

      const output = runHelperScript(
        `cd "${stage}"; SHARD_DELTA_REASON=''; shard_assert_source_paths_indexed "${stage}" "${source}" "${prefix}" test-shard ticino-hash-v1; `
          + 'echo "RC=$? REASON=$SHARD_DELTA_REASON"',
      );
      expect(output).toBe('RC=0 REASON=');
    });

    it('accetta i path canonici quando l’indice usa il fan-out fisico di Zurigo', () => {
      const prefix = 'de/jobs-in-zurich';
      const entry = 'Ir-Job-123';
      const stage = stageWithFiles('zurigo-source-path-stage', {
        [`${prefix}/index.html`]: '<html>section</html>',
        [`${prefix}/_tree/${ticinoTreeBucket(entry)}/${entry}/index.html`]: '<html>job</html>',
      });
      const source = join(root, 'zurigo-source-path-source');
      sh(`mkdir -p "${join(source, entry)}"`);
      writeFileSync(join(source, 'index.html'), '<html>section</html>');
      writeFileSync(join(source, entry, 'index.html'), '<html>job</html>');

      const output = runHelperScript(
        `cd "${stage}"; SHARD_DELTA_REASON=''; shard_assert_source_paths_indexed "${stage}" "${source}" "${prefix}" test-shard zurigo-hash-v1; `
          + 'echo "RC=$? REASON=$SHARD_DELTA_REASON"',
      );
      expect(output).toBe('RC=0 REASON=');
    });

    it('fallisce chiuso se manca l’inventario dei file coperti dal manifest', () => {
      const stage = stageWithFiles('tombstone-missing-inventory-stage', {
        'en/jobs/job/index.html': '<html>route</html>',
      });
      const payload = join(root, 'tombstone-missing-inventory-payload');
      const removed = join(root, 'tombstone-missing-inventory-removed');
      const manifestPayload = join(root, 'tombstone-missing-inventory-manifest-payload');
      writeFileSync(payload, 'jobs/job/index.html\0');
      writeFileSync(removed, 'en/jobs/job/\0');

      const output = removeStale(stage, payload, removed, manifestPayload);
      expect(output).toContain('RC=1 REASON=manifest-covered payload inventory missing');
    });
  });

  describe('shard_orphan_flatten_and_push', () => {
    let bare: string;

    beforeAll(() => {
      bare = join(root, 'flatten-remote.git');
      sh(`git init -q --bare -b main "${bare}"`);

      // Seed the remote with 3 separate commits so the test can prove the
      // flatten genuinely collapses history to 1, not merely that a push
      // succeeds.
      const seed = join(root, 'flatten-seed');
      sh(`mkdir -p "${seed}"`);
      sh('git init -q -b main', seed);
      gitIdentity(seed);
      for (let i = 1; i <= 3; i++) {
        writeFileSync(join(seed, `v${i}.txt`), `version ${i}`);
        sh('git add -A', seed);
        sh(`git commit -qm "commit ${i}"`, seed);
      }
      sh(`git push -q "${bare}" main`, seed);
      expect(sh(`git ls-remote "${bare}" main`)).not.toBe('');
    });

    it('flattens to a single orphan commit, resets .shard-deploys to 1, and pushes the staged content', () => {
      const stage = join(root, 'flatten-stage');
      sh(`mkdir -p "${stage}"`);
      writeFileSync(join(stage, 'page.html'), '<html>final content</html>');

      const rc = runHelperScript(
        `shard_orphan_flatten_and_push "${stage}" "${bare}" "flatten test commit" "test-label"; echo $?`,
      );
      expect(rc.split('\n').pop()).toBe('0');

      const verify = join(root, 'flatten-verify');
      sh(`git clone -q "${bare}" "${verify}"`);
      expect(sh(`git -C "${verify}" rev-list --count HEAD`)).toBe('1');
      expect(sh(`cat "${join(verify, '.shard-deploys')}"`)).toBe('1');
      expect(sh(`cat "${join(verify, 'page.html')}"`)).toBe('<html>final content</html>');
      // The pre-existing v1/v2/v3.txt files from the seeded history must be
      // GONE — a real flatten replaces the tree, it doesn't merge onto it.
      expect(existsSync(join(verify, 'v1.txt'))).toBe(false);
    });
  });

  describe('shard_push_with_retry', () => {
    it('succeeds immediately against a reachable repo (no retry needed)', () => {
      const bare = join(root, 'retry-ok-remote.git');
      sh(`git init -q --bare -b main "${bare}"`);
      const stage = join(root, 'retry-ok-stage');
      sh(`mkdir -p "${stage}"`);
      sh('git init -q -b main', stage);
      gitIdentity(stage);
      writeFileSync(join(stage, 'f.txt'), 'ok');
      sh('git add -A', stage);
      sh('git commit -qm ok', stage);

      const rc = runHelperScript(
        `shard_push_with_retry "${stage}" "${bare}" main test-label; echo $?`,
      );
      expect(rc).toBe('0');
    });

    it('retries 3 times with backoff then reports failure against an unreachable repo', () => {
      const stage = join(root, 'retry-fail-stage');
      sh(`mkdir -p "${stage}"`);
      sh('git init -q -b main', stage);
      gitIdentity(stage);
      writeFileSync(join(stage, 'f.txt'), 'x');
      sh('git add -A', stage);
      sh('git commit -qm x', stage);

      // 5s + 10s backoff between the 3 attempts is intentional (mirrors the
      // production retry cadence unchanged) — this single test genuinely
      // takes >=15s wall-clock, accepted for real (not inferred) proof the
      // loop runs all 3 attempts and returns non-zero.
      const out = execSync(
        `env -u GITHUB_PAT -u SHARD_PUSH_PAT bash -c 'set -uo pipefail; source "${HELPERS}"; ` +
          `shard_push_with_retry "${stage}" "/nonexistent/path/repo.git" main unreachable-label; echo "RC=$?"'`,
        { encoding: 'utf8', timeout: 25_000 },
      );
      expect(out).toMatch(/push attempt 1\/3 failed/);
      expect(out).toMatch(/push attempt 2\/3 failed/);
      expect(out).not.toMatch(/push attempt 3\/3 failed/); // no retry logged after the last attempt
      expect(out).toContain('RC=1');
      // An unreachable remote is NOT an auth failure: the retries must still run
      // (the classifier deliberately ignores git's generic "correct access
      // rights" tail, which git prints here too).
      expect(out).not.toMatch(/auth failure \(not transient\)/);
    }, 30_000);

    it('classifies a GitHub object-size rejection as permanent and never falls back to PAT', () => {
      const sshRejecting = join(root, 'object-limit-ssh-remote.git');
      const patRemote = join(root, 'object-limit-pat-remote.git');
      const sshAttempts = join(root, 'object-limit-ssh.attempts');
      const patAttempts = join(root, 'object-limit-pat.attempts');
      const reasonFile = join(root, 'object-limit-fail-reason');
      sh(`git init -q --bare -b main "${sshRejecting}"`);
      sh(`git init -q --bare -b main "${patRemote}"`);
      writeFileSync(sshAttempts, '0');
      writeFileSync(patAttempts, '0');
      writeFileSync(
        join(sshRejecting, 'hooks/pre-receive'),
        '#!/bin/sh\n' +
          `attempts=$(cat "${sshAttempts}")\n` +
          'attempts=$((attempts + 1))\n' +
          `printf '%s' "$attempts" > "${sshAttempts}"\n` +
          'echo "fatal: non-blob object size limit exceeded (tree 628cdcdb1f39807b81c60cec2278a1552a64be95 is 52462972 bytes)" >&2\n' +
          'exit 1\n',
        { mode: 0o755 },
      );
      writeFileSync(
        join(patRemote, 'hooks/pre-receive'),
        '#!/bin/sh\n' +
          `attempts=$(cat "${patAttempts}")\n` +
          'attempts=$((attempts + 1))\n' +
          `printf '%s' "$attempts" > "${patAttempts}"\n` +
          'exit 0\n',
        { mode: 0o755 },
      );
      const stage = join(root, 'object-limit-stage');
      sh(`mkdir -p "${stage}"`);
      sh('git init -q -b main', stage);
      gitIdentity(stage);
      writeFileSync(join(stage, 'f.txt'), 'object limit');
      sh('git add -A', stage);
      sh('git commit -qm object-limit', stage);
      sh(
        `git -C "${stage}" config url."${sshRejecting}".insteadOf git@github.com:owner/frontaliere-object-limit.git`,
      );
      sh(
        `git -C "${stage}" config url."${patRemote}".insteadOf https://github.com/owner/frontaliere-object-limit.git`,
      );

      const out = runHelperScript(
        `SHARD_PUSH_RETRY_DELAY=0 SHARD_PUSH_PAT=dummy-token SHARD_PUSH_FAIL_REASON_FILE="${reasonFile}" ` +
          `shard_push_with_retry "${stage}" "git@github.com:owner/frontaliere-object-limit.git" main object-limit 2>&1; echo "RC=$?"`,
        20_000,
      );
      expect(out).toContain('RC=3');
      expect(out).toMatch(/::error::.*GitHub.*size limit.*permanent.*not transient/);
      expect(out).toContain('non-blob object size limit exceeded');
      expect(out).not.toContain('retrying over HTTPS with a PAT');
      expect(sh(`cat "${sshAttempts}"`)).toBe('1');
      expect(sh(`cat "${patAttempts}"`)).toBe('0');
      expect(readFileSync(reasonFile, 'utf8').trim()).toBe('GitHub remote object/tree size limit');
    }, 25_000);

    it('continua a ritentare un rifiuto remoto non classificato come limite oggetti', () => {
      const bare = join(root, 'generic-reject-remote.git');
      const attemptsFile = join(root, 'generic-reject.attempts');
      sh(`git init -q --bare -b main "${bare}"`);
      writeFileSync(attemptsFile, '0');
      writeFileSync(
        join(bare, 'hooks/pre-receive'),
        '#!/bin/sh\n' +
          `attempts=$(cat "${attemptsFile}")\n` +
          'attempts=$((attempts + 1))\n' +
          `printf '%s' "$attempts" > "${attemptsFile}"\n` +
          'echo "pre-receive hook declined" >&2\n' +
          'exit 1\n',
        { mode: 0o755 },
      );
      const stage = join(root, 'generic-reject-stage');
      sh(`mkdir -p "${stage}"`);
      sh('git init -q -b main', stage);
      gitIdentity(stage);
      writeFileSync(join(stage, 'f.txt'), 'generic refusal');
      sh('git add -A', stage);
      sh('git commit -qm generic-refusal', stage);

      const out = runHelperScript(
        `SHARD_PUSH_RETRY_DELAY=0 shard_push_with_retry "${stage}" "${bare}" main generic-reject; echo "RC=$?"`,
        20_000,
      );
      expect(out).toMatch(/push attempt 1\/3 failed/);
      expect(out).toMatch(/push attempt 2\/3 failed/);
      expect(out).toContain('RC=1');
      expect(sh(`cat "${attemptsFile}"`)).toBe('3');
    }, 25_000);
  });

  describe('shard_report_largest_tree', () => {
    function treeFixture(name: string): string {
      const repo = join(root, name);
      const deep = join(repo, 'deep/canton');
      sh(`mkdir -p "${deep}"`);
      for (let i = 0; i < 64; i += 1) {
        writeFileSync(join(deep, `page-${String(i).padStart(3, '0')}.html`), `<p>${i}</p>`);
      }
      writeFileSync(join(repo, 'root.txt'), 'root');
      sh('git init -q -b main', repo);
      gitIdentity(repo);
      sh('git add -A', repo);
      sh('git commit -qm tree-fixture', repo);
      return repo;
    }

    it('riporta bytes e percorso dell’albero più grande, includendo la radice', () => {
      const repo = treeFixture('largest-tree-repo');
      const tree = sh(`git -C "${repo}" rev-parse HEAD:deep/canton`);
      const bytes = sh(`git -C "${repo}" cat-file -s "${tree}"`);
      const out = runHelperScript(
        `shard_report_largest_tree "${repo}" HEAD observer; echo "RC=$?"`,
      );
      expect(out).toContain(`observer: largest tree ${bytes} bytes at deep/canton`);
      expect(out).toMatch(/\([0-9]+\.[0-9]+% of the remote tree limit\)/);
      expect(out).toContain('RC=0');
    });

    it('rifiuta prima del push quando la soglia configurata è raggiunta', () => {
      const repo = treeFixture('largest-tree-reject-repo');
      const tree = sh(`git -C "${repo}" rev-parse HEAD:deep/canton`);
      const bytes = sh(`git -C "${repo}" cat-file -s "${tree}"`);
      const bare = join(root, 'largest-tree-reject-remote.git');
      const attempts = join(root, 'largest-tree-reject.attempts');
      const reasonFile = join(root, 'largest-tree-reject-reason');
      sh(`git init -q --bare -b main "${bare}"`);
      writeFileSync(attempts, '0');
      writeFileSync(
        join(bare, 'hooks/pre-receive'),
        '#!/bin/sh\n' +
          `attempts=$(cat "${attempts}")\n` +
          'attempts=$((attempts + 1))\n' +
          `printf '%s' "$attempts" > "${attempts}"\n` +
          'exit 0\n',
        { mode: 0o755 },
      );
      const out = runHelperScript(
        `SHARD_REMOTE_TREE_REJECT_BYTES=${bytes} SHARD_PUSH_FAIL_REASON_FILE="${reasonFile}" ` +
          `tree_rc=0; shard_report_largest_tree "${repo}" HEAD observer || tree_rc=$?; ` +
          'if [ "$tree_rc" -eq 0 ]; then git -C "' + repo + '" push "' + bare + '" HEAD:main; else echo PUSH_SKIPPED; fi; ' +
          'echo "TREE_RC=$tree_rc"',
      );
      expect(out).toContain('TREE_RC=3');
      expect(out).toContain('PUSH_SKIPPED');
      expect(sh(`cat "${attempts}"`)).toBe('0');
      expect(readFileSync(reasonFile, 'utf8').trim()).toContain('GitHub remote object/tree size limit');
    });

    it('funziona su un commit-tree con un blob mancante', () => {
      const repo = treeFixture('largest-tree-blobless-repo');
      const index = join(root, 'largest-tree-blobless.index');
      const missingSha = sh(`printf '%s' missing | git -C "${repo}" hash-object -w --stdin`);
      sh(`GIT_INDEX_FILE="${index}" git -C "${repo}" read-tree HEAD`);
      sh(
        `GIT_INDEX_FILE="${index}" git -C "${repo}" update-index --add --cacheinfo 100644,${missingSha},deep/canton/missing.html`,
      );
      const tree = sh(`GIT_INDEX_FILE="${index}" git -C "${repo}" write-tree --missing-ok`);
      const commit = sh(
        `GIT_AUTHOR_NAME="Test User" GIT_AUTHOR_EMAIL=test@example.com ` +
          `GIT_COMMITTER_NAME="Test User" GIT_COMMITTER_EMAIL=test@example.com ` +
          `git -C "${repo}" commit-tree "${tree}" -p HEAD -m blobless`,
      );
      rmSync(join(repo, '.git/objects', missingSha.slice(0, 2), missingSha.slice(2)), { force: true });
      const out = runHelperScript(
        `shard_report_largest_tree "${repo}" "${commit}" blobless; echo "RC=$?"`,
      );
      expect(out).toMatch(/blobless: largest tree [0-9]+ bytes at deep\/canton \(/);
      expect(out).toContain('RC=0');
    });
  });

  // ── PAT fallback (incident 2026-07-30, deploy run 30522223432) ────────────
  // uri-it's deploy key had no write access on its shard repo. Every deploy
  // burned 3 SSH retries + the orphan-flatten self-heal against the same
  // hopeless credential, emitted a ::warning::, and left the shard 3 days
  // stale behind a green run.
  describe('auth-failure classification + PAT fallback', () => {
    // A bare repo whose pre-receive hook reproduces GitHub's exact refusal, so
    // the classifier is tested against the real string, not a paraphrase.
    function rejectingRemote(name: string, message: string): string {
      const bare = join(root, `${name}.git`);
      sh(`git init -q --bare -b main "${bare}"`);
      const hook = join(bare, 'hooks/pre-receive');
      writeFileSync(hook, `#!/bin/sh\necho "${message}" >&2\nexit 1\n`, { mode: 0o755 });
      return bare;
    }

    function flakyRemote(name: string, message: string, failures: number) {
      const bare = join(root, `${name}.git`);
      const attemptsFile = join(root, `${name}.attempts`);
      sh(`git init -q --bare -b main "${bare}"`);
      writeFileSync(attemptsFile, '0');
      const hook = join(bare, 'hooks/pre-receive');
      writeFileSync(
        hook,
        `#!/bin/sh\n` +
          `attempts=$(cat "${attemptsFile}")\n` +
          `attempts=$((attempts + 1))\n` +
          `printf '%s' "$attempts" > "${attemptsFile}"\n` +
          `if [ "$attempts" -le ${failures} ]; then echo "${message}" >&2; exit 1; fi\n` +
          'exit 0\n',
        { mode: 0o755 },
      );
      return { bare, attemptsFile };
    }

    function stageWithCommit(name: string): string {
      const stage = join(root, name);
      sh(`mkdir -p "${stage}"`);
      sh('git init -q -b main', stage);
      gitIdentity(stage);
      writeFileSync(join(stage, 'f.txt'), name);
      sh('git add -A', stage);
      sh('git commit -qm x', stage);
      return stage;
    }

    it('maps GitHub SSH remotes to their HTTPS equivalent and rejects anything else', () => {
      const out = runHelperScript(
        'shard_https_push_url "git@github.com:owner/frontaliere-uri-it.git"; echo; ' +
          'shard_https_push_url "ssh://git@github.com/owner/repo.git"; echo; ' +
          'shard_https_push_url "https://github.com/owner/repo.git"; echo; ' +
          'shard_https_push_url "/local/path/repo.git" || echo "REFUSED"',
      );
      expect(out.split('\n')).toEqual([
        'https://github.com/owner/frontaliere-uri-it.git',
        'https://github.com/owner/repo.git',
        'https://github.com/owner/repo.git',
        'REFUSED',
      ]);
    });

    it('selects GITHUB_PAT for the site-owned shards, with an explicit override first', () => {
      const out = runHelperScript(
        'GITHUB_PAT=site-token; ' +
          'echo "$(shard_push_token_for_repo "git@github.com:valerielinc-ops/frontaliere-uri-en.git")"; ' +
          'echo "$(shard_push_token_for_repo "https://github.com/valerielinc-ops/frontaliere-vaud-de.git")"; ' +
          'SHARD_PUSH_PAT=explicit-token; ' +
          'echo "$(shard_push_token_for_repo "git@github.com:valerielinc-ops/frontaliere-uri-en.git")"',
      );
      expect(out.split('\n')).toEqual(['site-token', 'site-token', 'explicit-token']);
    });

    it('never falls back to a per-account PAT of the former corpus owner', () => {
      const out = runHelperScript(
        'GITHUB_PAT=site-token; GITHUB_PAT_NANAKO=stale-token; ' +
          'echo "$(shard_push_token_for_repo "git@github.com:valerielinc-ops/frontaliere-uri-en.git")"',
      );
      expect(out).toBe('site-token');
    });

    it('recognises the editorial shards of the corpus identity owner, and only those', () => {
      const owner = corpusIdentity.articleShardOwner;
      const out = runHelperScript(
        `for r in git@github.com:${owner}/frontaliere-articolifrontaliere-it.git ` +
          `https://github.com/${owner}/frontaliere-articolisvizzera-fr.git ` +
          `git@github.com:${owner}/frontaliere-uri-it.git ` +
          'git@github.com:valerielinc-ops/frontaliere-articolifrontaliere-it.git; do ' +
          'if shard_uses_editorial_server_auth "$r"; then echo yes; else echo no; fi; done',
      );
      expect(out.split('\n')).toEqual(['yes', 'yes', 'no', 'no']);
    });

    it('classifies the real uri-it refusal as auth and a torn connection as transient', () => {
      // Fixtures written from Node, not bash: the helper runner wraps its
      // statements in single quotes, so a quoted printf inside would be mangled.
      const authLog = join(root, 'classify-auth.log');
      const transientLog = join(root, 'classify-transient.log');
      const http2Log = join(root, 'classify-http2-transient.log');
      const commitRefsRulesLog = join(root, 'classify-commit-refs-rules-transient.log');
      writeFileSync(
        authLog,
        'ERROR: Permission to owner/frontaliere-uri-it.git denied to deploy key\n' +
          'fatal: Could not read from remote repository.\n',
      );
      writeFileSync(transientLog, 'fatal: early EOF\nfatal: index-pack failed\n');
      writeFileSync(
        http2Log,
        'error: RPC failed; curl 92 HTTP/2 stream 3 was not closed cleanly: INTERNAL_ERROR\n',
      );
      writeFileSync(commitRefsRulesLog, 'remote: fatal error in commit_refs_rules\n');
      const out = runHelperScript(
        `shard_push_error_is_auth "${authLog}" && echo AUTH; ` +
          `shard_push_error_is_auth "${transientLog}" || echo TRANSIENT; ` +
          `shard_push_error_is_transient "${http2Log}" && echo HTTP2; ` +
          `shard_push_error_is_transient "${commitRefsRulesLog}" && echo COMMIT_REFS_RULES`,
      );
      expect(out.split('\n')).toEqual(['AUTH', 'TRANSIENT', 'HTTP2', 'COMMIT_REFS_RULES']);
      const reasons = runHelperScript(
        `shard_push_failure_reason "${authLog}"; echo; ` +
          `shard_push_failure_reason "${transientLog}"`,
      );
      expect(reasons.split('\n')).toEqual([
        'deploy-key authentication/authorization failure',
        'transient SSH transport failure',
      ]);
    });

    it('classifies all supported GitHub object-size refusals, but not transport/auth noise', () => {
      const logs = [
        'remote: fatal: non-blob object size limit exceeded (tree deadbeef is 52462972 bytes)\n',
        "remote: error: exceeds GitHub's file size limit\n",
        'remote: error: GH001: Large files detected\n',
        'remote: fatal: pack exceeds maximum allowed size\n',
      ];
      const paths = logs.map((content, index) => {
        const path = join(root, `object-limit-class-${index}.log`);
        writeFileSync(path, content);
        return path;
      });
      const earlyEof = join(root, 'object-limit-early-eof.log');
      const permissionDenied = join(root, 'object-limit-permission-denied.log');
      writeFileSync(earlyEof, 'fatal: early EOF\n');
      writeFileSync(permissionDenied, 'Permission denied (publickey)\n');
      const out = runHelperScript(
        paths.map((path) => `shard_push_error_is_remote_object_limit "${path}" && echo YES || echo NO`).join('; ') +
          `; shard_push_error_is_remote_object_limit "${earlyEof}" && echo YES || echo NO; ` +
          `shard_push_error_is_remote_object_limit "${permissionDenied}" && echo YES || echo NO; ` +
          `shard_push_failure_reason "${paths[0]}"`,
      );
      expect(out.split('\n')).toEqual(['YES', 'YES', 'YES', 'YES', 'NO', 'NO', 'GitHub remote object/tree size limit']);
    });

    it('short-circuits the SSH retries on an auth refusal instead of burning all 3', () => {
      const bare = rejectingRemote(
        'auth-reject-remote',
        'ERROR: Permission to owner/frontaliere-uri-it.git denied to deploy key',
      );
      const stage = stageWithCommit('auth-reject-stage');
      const out = runHelperScript(
        `SHARD_PUSH_RETRY_DELAY=0 shard_push_with_retry "${stage}" "${bare}" main uri-it; echo "RC=$?"`,
        20_000,
      );
      expect(out).toMatch(/auth failure \(not transient\)/);
      expect(out).not.toMatch(/push attempt 1\/3 failed/); // never retried the dead key
      // No PAT in the environment ⇒ the fallback declines loudly rather than
      // pretending the push worked.
      expect(out).toMatch(/no SHARD_PUSH_PAT\/GITHUB_PAT/);
      expect(out).toContain('RC=1');
    }, 25_000);

    it('still retries and reaches the fallback when called BARE under an active set -e', () => {
      // The retry loop's push is a bare command whose status is read with $?,
      // not an `if` condition, so errexit would abort the caller's subshell on
      // attempt 1 if the push were not in an OR list — zero retries, no
      // fallback, no return value. No caller is exposed today (the pushers use
      // `if`; compact-article-shard-history.sh's `( set -e … ) || rc=$?`
      // suppresses errexit throughout the subshell), which is exactly why this
      // needs pinning: the shape is one refactor away from live.
      const stage = stageWithCommit('errexit-stage');
      // errexit ACTIVE around the bare call — push-section-shard.sh's subshell
      // shape, the one where it is not suppressed.
      // NOTE the `;` — a subshell placed inside an AND-OR list (`( … ) || x`)
      // has errexit suppressed throughout, so that spelling would assert
      // nothing. Standalone subshell + `$?` afterwards keeps errexit live.
      const out = execSync(
        `env -u GITHUB_PAT -u SHARD_PUSH_PAT bash -c 'source "${HELPERS}"; ` +
          `( set -e; SHARD_PUSH_RETRY_DELAY=0 shard_push_with_retry "${stage}" "/nonexistent/repo.git" main errexit-label ); ` +
          `echo "RC=$?"' 2>/dev/null`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000 },
      );
      // Every retry must have run before the failure propagated — the bug this
      // pins is the FIRST push aborting the subshell with zero retries.
      expect(out).toMatch(/push attempt 1\/3 failed/);
      expect(out).toMatch(/push attempt 2\/3 failed/);
      expect(out).toMatch(/no SHARD_PUSH_PAT\/GITHUB_PAT/); // fallback still reached
      expect(out).toContain('RC=1');
    }, 25_000);

    it('declines the fallback (instead of guessing) when the remote is not a github.com URL', () => {
      const bare = rejectingRemote(
        'nonhub-reject-remote',
        'ERROR: Permission to owner/repo.git denied to deploy key',
      );
      const stage = stageWithCommit('nonhub-reject-stage');
      const out = execSync(
        `env -u GITHUB_PAT SHARD_PUSH_PAT=dummy-token bash -c 'set -uo pipefail; source "${HELPERS}"; ` +
          `SHARD_PUSH_RETRY_DELAY=0 shard_push_with_retry "${stage}" "${bare}" main odd-remote; echo "RC=$?"'`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000 },
      );
      expect(out).toMatch(/cannot derive an HTTPS URL/);
      expect(out).toContain('RC=1');
    }, 25_000);

    it('recovers the push over HTTPS with a PAT when the deploy key is refused', () => {
      // Same shape as production: SSH-style push refused for auth, then the
      // fallback re-pushes to the HTTPS URL. `url.<base>.insteadOf` remaps
      // github.com to a local bare repo so the whole path is exercised offline.
      const refused = rejectingRemote(
        'pat-fallback-refused',
        'ERROR: Permission to owner/frontaliere-uri-it.git denied to deploy key',
      );
      const accepting = join(root, 'pat-fallback-accepting.git');
      sh(`git init -q --bare -b main "${accepting}"`);
      const stage = stageWithCommit('pat-fallback-stage');
      // Both legs are remapped to local bare repos, so the test stays offline:
      // the SSH spelling resolves to the repo that refuses, the HTTPS spelling
      // (what shard_https_push_url derives) to the one that accepts.
      sh(
        `git -C "${stage}" config url."${refused}".insteadOf git@github.com:owner/frontaliere-uri-it.git`,
      );
      sh(
        `git -C "${stage}" config url."${accepting}".insteadOf https://github.com/owner/frontaliere-uri-it.git`,
      );

      const out = execSync(
        `env -u GITHUB_PAT SHARD_PUSH_PAT=dummy-token bash -c 'set -uo pipefail; source "${HELPERS}"; ` +
          `SHARD_PUSH_RETRY_DELAY=0 shard_push_with_retry "${stage}" "git@github.com:owner/frontaliere-uri-it.git" main uri-it; echo "RC=$?"'`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000 },
      );
      expect(out).toMatch(/auth failure \(not transient\)/);
      expect(out).toMatch(/retrying over HTTPS with a PAT/);
      expect(out).toContain('RC=0');
      expect(out).toMatch(/pushed via the PAT fallback/);
      expect(sh(`git -C "${accepting}" rev-list --count main`)).toBe('1');
      // The only place the token may appear is the `::add-mask::` directive
      // itself — that IS the mechanism that hides it from the Actions log.
      expect(out).toContain('::add-mask::dummy-token');
      expect(out.replace(/::add-mask::.*\n?/g, '')).not.toContain('dummy-token');
    }, 25_000);

    it('retries a transient GitHub PAT failure and succeeds', () => {
      const refused = rejectingRemote(
        'pat-fallback-transient-ssh',
        'ERROR: Permission to owner/frontaliere-uri-it.git denied to deploy key',
      );
      const flaky = flakyRemote('pat-fallback-transient-https', 'remote: Internal Server Error', 2);
      const stage = stageWithCommit('pat-fallback-transient-stage');
      sh(
        `git -C "${stage}" config url."${refused}".insteadOf git@github.com:owner/frontaliere-uri-it.git`,
      );
      sh(
        `git -C "${stage}" config url."${flaky.bare}".insteadOf https://github.com/owner/frontaliere-uri-it.git`,
      );

      const out = execSync(
        `env -u GITHUB_PAT SHARD_PUSH_PAT=dummy-token bash -c 'set -uo pipefail; source "${HELPERS}"; ` +
          `SHARD_PUSH_RETRY_DELAY=0 SHARD_PAT_RETRY_DELAY=0.5 shard_push_with_retry "${stage}" "git@github.com:owner/frontaliere-uri-it.git" main uri-it; echo "RC=$?"'`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000 },
      );
      expect(out).toMatch(/PAT push attempt 1\/3 failed with a transient remote\/transport error/);
      expect(out).toMatch(/PAT push attempt 2\/3 failed with a transient remote\/transport error/);
      expect(out).toMatch(/pushed via the PAT fallback/);
      expect(out).toContain('RC=0');
      expect(sh(`cat "${flaky.attemptsFile}"`)).toBe('3');
      expect(sh(`git -C "${flaky.bare}" rev-list --count main`)).toBe('1');
    }, 25_000);

    it('does not retry a PAT authorization failure', () => {
      const refused = rejectingRemote(
        'pat-fallback-permanent-ssh',
        'ERROR: Permission to owner/frontaliere-uri-it.git denied to deploy key',
      );
      const denied = rejectingRemote('pat-fallback-permanent-https', 'remote: 403 Forbidden');
      const stage = stageWithCommit('pat-fallback-permanent-stage');
      sh(
        `git -C "${stage}" config url."${refused}".insteadOf git@github.com:owner/frontaliere-uri-it.git`,
      );
      sh(
        `git -C "${stage}" config url."${denied}".insteadOf https://github.com/owner/frontaliere-uri-it.git`,
      );

      const out = execSync(
        `env -u GITHUB_PAT SHARD_PUSH_PAT=dummy-token bash -c 'set -uo pipefail; source "${HELPERS}"; ` +
          `SHARD_PUSH_RETRY_DELAY=0 SHARD_PAT_RETRY_DELAY=0 shard_push_with_retry "${stage}" "git@github.com:owner/frontaliere-uri-it.git" main uri-it; echo "RC=$?"'`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000 },
      );
      expect(out).not.toMatch(/PAT push attempt [12]\/3/);
      expect(out).toMatch(/PAT fallback push also failed/);
      expect(out).toContain('RC=1');
    }, 25_000);

    it('recovers a torn SSH connection without falsely declaring the deploy key broken', () => {
      const refused = rejectingRemote(
        'pat-fallback-transport',
        'send-pack: unexpected disconnect while reading sideband packet\nfatal: the remote end hung up unexpectedly',
      );
      const accepting = join(root, 'pat-fallback-transport-accepting.git');
      sh(`git init -q --bare -b main "${accepting}"`);
      const stage = stageWithCommit('pat-fallback-transport-stage');
      sh(
        `git -C "${stage}" config url."${refused}".insteadOf git@github.com:owner/frontaliere-uri-it.git`,
      );
      sh(
        `git -C "${stage}" config url."${accepting}".insteadOf https://github.com/owner/frontaliere-uri-it.git`,
      );

      const out = execSync(
        `env -u GITHUB_PAT SHARD_PUSH_PAT=dummy-token bash -c 'set -uo pipefail; source "${HELPERS}"; ` +
          `SHARD_PUSH_RETRY_DELAY=0 shard_push_with_retry "${stage}" "git@github.com:owner/frontaliere-uri-it.git" main uri-it; echo "RC=$?"'`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000 },
      );
      expect(out).toMatch(/push attempt 1\/3 failed/);
      expect(out).toMatch(/push attempt 2\/3 failed/);
      expect(out).toMatch(/retrying over HTTPS with a PAT after transient SSH transport failure/);
      expect(out).toMatch(/pushed via the PAT fallback after transient SSH transport failure/);
      expect(out).not.toMatch(/deploy key for this shard is broken/);
      expect(out).toContain('RC=0');
      expect(sh(`git -C "${accepting}" rev-list --count main`)).toBe('1');
    }, 25_000);
  });
});

// The publishers source this file through a path RELATIVE to the repository
// root and then `cd` into a staging clone before calling its functions.
// Resolving BASH_SOURCE[0] inside a function re-reads that relative path
// against the clone ("cd: scripts/lib: No such file or directory", then
// "Cannot find module '/corpus-identity.mjs'"). These tests source the file the
// same way, move away, and call the functions that locate a sibling module.
describe('shard-git-helpers.sh sibling modules after a cd', () => {
  const helpersRel = 'scripts/lib/shard-git-helpers.sh';
  const helpersDir = realpathSync(join(process.cwd(), 'scripts/lib'));
  let elsewhere: string;

  beforeAll(() => {
    elsewhere = mkdtempSync(join(tmpdir(), 'shard-helpers-cwd-'));
  });

  afterAll(() => {
    rmSync(elsewhere, { recursive: true, force: true });
  });

  function runFromElsewhere(statements: string): string {
    return execFileSync(
      'bash',
      ['-c', `set -uo pipefail; source "${helpersRel}"; cd "${elsewhere}"; ${statements}`],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10_000,
        env: { ...process.env, CORPUS_ARTICLE_SHARD_OWNER: '' },
      },
    ).trim();
  }

  it('does not re-derive the helper directory from BASH_SOURCE inside a function', () => {
    const uses = readFileSync(join(process.cwd(), helpersRel), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#') && line.includes('BASH_SOURCE'));
    expect(uses).toEqual([
      'SHARD_GIT_HELPERS_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"',
    ]);
  });

  it('keeps SHARD_GIT_HELPERS_DIR absolute after a relative source and a cd', () => {
    const dir = runFromElsewhere('printf "%s" "$SHARD_GIT_HELPERS_DIR"');
    expect(isAbsolute(dir)).toBe(true);
    expect(realpathSync(dir)).toBe(helpersDir);
  });

  it('shard_article_shard_owner finds corpus-identity.mjs after a cd', () => {
    expect(runFromElsewhere('shard_article_shard_owner')).toBe(corpusIdentity.articleShardOwner);
  });

  it('shard_use_editorial_https_credentials points at an existing absolute helper after a cd', () => {
    const helper = runFromElsewhere(
      'shard_use_editorial_https_credentials; printf "%s" "$EDITORIAL_CREDENTIAL_HELPER"',
    );
    expect(isAbsolute(helper)).toBe(true);
    expect(existsSync(helper)).toBe(true);
    expect(relative(helpersDir, realpathSync(helper))).toBe('editorial-shard-git-credential.mjs');
  });
});
