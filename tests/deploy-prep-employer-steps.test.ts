/**
 * deploy.yml `prep`: the employer-profiles snapshot and the weekly-employers
 * list are built side by side in one step. These cases run the step's real
 * shell with a fake `node`: both scripts start, they overlap, and a failure of
 * either one fails the step after both have finished.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';

const ROOT = resolve(import.meta.dirname, '..');
const PROFILES = 'build-employer-profiles.mjs';
const WEEKLY = 'refresh-weekly-employers-top-pairs.mjs';

const steps = (YAML.parse(readFileSync(join(ROOT, '.github/workflows/deploy.yml'), 'utf8')) as {
  jobs: { prep: { steps: Array<{ name?: string; run?: string }> } };
}).jobs.prep.steps;
const index = (needle: string) => steps.findIndex((step) => String(step.run ?? '').includes(needle));

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'prep-employers-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** Each fake script leaves a marker, then waits for the other's: only an overlap ends `met`. */
function runStep(failing: string[] = []) {
  const fakeNode = join(dir, 'node');
  writeFileSync(fakeNode, `#!/bin/bash
me="$(basename "$1")"
[ "$me" = "${PROFILES}" ] && other="${WEEKLY}" || other="${PROFILES}"
touch "$MARKS/$me.started"
for _ in $(seq 1 100); do [ -e "$MARKS/$other.started" ] && touch "$MARKS/$me.met" && break; sleep 0.1; done
echo "ran $me"
case " $FAILING " in *" $me "*) exit 7 ;; esac
`);
  chmodSync(fakeNode, 0o755);
  const result = spawnSync('bash', ['-e', '-c', steps[index(PROFILES)].run!], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      BACKGROUND_STEP_DIR: dir,
      MARKS: dir,
      FAILING: failing.join(' '),
    },
  });
  return { ...result, marks: readdirSync(dir) };
}

describe('deploy prep: employer-profiles and weekly-employers in one step', () => {
  it('runs each script once, after the housekeeping that writes data/jobs.json', () => {
    expect(index(PROFILES)).toBeGreaterThan(index('scripts/cleanup-jobs.mjs'));
    expect(index(WEEKLY)).toBe(index(PROFILES));
    for (const script of [PROFILES, WEEKLY]) {
      expect(steps.filter((step) => String(step.run ?? '').includes(script))).toHaveLength(1);
    }
  });

  it('overlaps the two scripts and prints both logs', () => {
    const result = runStep();
    expect(result.status, result.stderr).toBe(0);
    expect(result.marks).toEqual(expect.arrayContaining([`${PROFILES}.met`, `${WEEKLY}.met`]));
    expect(result.stdout).toContain(`ran ${PROFILES}`);
    expect(result.stdout).toContain(`ran ${WEEKLY}`);
  });

  it.each([[[PROFILES]], [[WEEKLY]], [[PROFILES, WEEKLY]]])('fails when %s fails, after both have finished', (failing) => {
    const result = runStep(failing as string[]);
    expect(result.status).toBe(7);
    expect(result.stdout).toContain(`ran ${PROFILES}`);
    expect(result.stdout).toContain(`ran ${WEEKLY}`);
  });
});
