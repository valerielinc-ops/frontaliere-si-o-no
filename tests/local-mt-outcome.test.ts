import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  MAX_FAILED_SHARE,
  MIN_JUDGED_REQUESTS,
  evaluateLocalMtOutcome,
  parseLocalMtOutcome,
  recordLocalMtOutcome,
} from '../scripts/lib/local-mt-outcome.mjs';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

describe('evaluateLocalMtOutcome', () => {
  it('fails a run where Argos translated nothing (the 2026-12-18 and 2026-12-19 runs)', () => {
    expect(evaluateLocalMtOutcome([{ requests: 8638, ok: 0, failed: 8638 }]).verdict).toBe('fail');
    expect(evaluateLocalMtOutcome([{ requests: 12080, ok: 0, failed: 12080 }]).verdict).toBe('fail');
  });

  it('passes a healthy run (9814 ok, 14 failed)', () => {
    const result = evaluateLocalMtOutcome([{ requests: 9828, ok: 9814, failed: 14 }]);
    expect(result.verdict).toBe('pass');
    expect(result.failedShare).toBeLessThan(0.01);
  });

  it('fails when more than half of the answered requests failed, passes at exactly half', () => {
    expect(evaluateLocalMtOutcome([{ requests: 100, ok: 49, failed: 51 }]).verdict).toBe('fail');
    expect(evaluateLocalMtOutcome([{ requests: 100, ok: 50, failed: 50 }]).verdict).toBe('pass');
    expect(MAX_FAILED_SHARE).toBe(0.5);
  });

  it('adds up the 2a and 2c passes before judging', () => {
    const result = evaluateLocalMtOutcome([
      { requests: 5000, ok: 4000, failed: 10 },
      { requests: 30, ok: 0, failed: 30 },
    ]);
    expect(result.verdict).toBe('pass');
    expect(result.requests).toBe(5030);
  });

  it('does not count unanswered requests as failures (time budget stops the worker on purpose)', () => {
    expect(evaluateLocalMtOutcome([{ requests: 6000, ok: 2500, failed: 20, reason: 'timeout' }]).verdict).toBe('pass');
  });

  it('fails a worker that died before answering anything', () => {
    expect(evaluateLocalMtOutcome([{ requests: 400, ok: 0, failed: 0, reason: 'worker-exit-1' }]).verdict).toBe('fail');
  });

  it('skips when there is nothing, or too little, to judge', () => {
    expect(evaluateLocalMtOutcome([]).verdict).toBe('skip');
    expect(evaluateLocalMtOutcome([{ requests: 0, ok: 0, failed: 0 }]).verdict).toBe('skip');
    expect(evaluateLocalMtOutcome([{ requests: MIN_JUDGED_REQUESTS - 1, ok: 0, failed: MIN_JUDGED_REQUESTS - 1 }]).verdict).toBe('skip');
    expect(evaluateLocalMtOutcome([{ requests: MIN_JUDGED_REQUESTS, ok: 0, failed: MIN_JUDGED_REQUESTS }]).verdict).toBe('fail');
  });
});

describe('outcome ledger and CLI', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'local-mt-outcome-'));

  it('writes nothing without LOCAL_MT_OUTCOME_PATH and appends JSONL with it', () => {
    expect(recordLocalMtOutcome({ requests: 3, ok: 3, failed: 0 }, {})).toBe(false);
    const file = path.join(tmp, 'ledger.jsonl');
    expect(recordLocalMtOutcome({ requests: 40, ok: 0, failed: 40 }, { LOCAL_MT_OUTCOME_PATH: file })).toBe(true);
    expect(recordLocalMtOutcome({ requests: 10, ok: 9, failed: 1, reason: 'timeout' }, { LOCAL_MT_OUTCOME_PATH: file })).toBe(true);
    const entries = parseLocalMtOutcome(fs.readFileSync(file, 'utf-8'));
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ requests: 10, ok: 9, failed: 1, reason: 'timeout' });
  });

  it('ignores unreadable lines', () => {
    expect(parseLocalMtOutcome('not json\n{"requests":5,"ok":5,"failed":0}\n\n[1]\n')).toHaveLength(2);
  });

  const run = (arg?: string) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/check-local-mt-outcome.mjs'), ...(arg ? [arg] : [])], {
    encoding: 'utf-8',
    env: { ...process.env, LOCAL_MT_OUTCOME_PATH: '', GITHUB_STEP_SUMMARY: '' },
  });

  it('exits 0 without a ledger (Argos did not run)', () => {
    expect(run(path.join(tmp, 'missing.jsonl')).status).toBe(0);
    expect(run().status).toBe(0);
  });

  it('exits 1 with an error annotation when Argos translated nothing', () => {
    const file = path.join(tmp, 'zero.jsonl');
    fs.writeFileSync(file, `${JSON.stringify({ requests: 8638, ok: 0, failed: 8638, reason: 'completed' })}\n`);
    const result = run(file);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('::error title=Argos non traduce::');
  });

  it('exits 0 on a healthy ledger', () => {
    const file = path.join(tmp, 'ok.jsonl');
    fs.writeFileSync(file, `${JSON.stringify({ requests: 9828, ok: 9814, failed: 14, reason: 'completed' })}\n`);
    expect(run(file).status).toBe(0);
  });
});

describe('workflow and dependency contract', () => {
  const constraints = read('scripts/local-mt-constraints.txt');
  const pins = constraints.split('\n').filter((line) => line.trim() && !line.startsWith('#'));

  it('pins every Argos dependency exactly, with torch below the 2.16.0 that broke stanza loading', () => {
    expect(pins.length).toBeGreaterThan(30);
    for (const line of pins) expect(line).toMatch(/^[A-Za-z0-9_.-]+==[0-9][A-Za-z0-9_.+!-]*$/);
    expect(pins).toContain('torch==2.15.0');
    expect(pins).toContain('stanza==1.10.1');
    expect(pins).toContain('argostranslate==1.11.0');
  });

  it('installs argostranslate with the constraints file in every workflow that installs it', () => {
    for (const file of [
      '.github/workflows/translate-pending-site.yml',
      '.github/workflows/translate-pending.yml',
      '.github/workflows/translate-pending-logic.yml',
      '.github/workflows/local-mt-bench.yml',
      '.github/corpus-workflows/translate-pending.yml',
    ]) {
      const text = read(file);
      expect(text, file).toContain('pip install --quiet -c scripts/local-mt-constraints.txt argostranslate==1.11.0');
      expect(text, file).not.toMatch(/pip install --quiet argostranslate==/);
    }
  });

  it('records the outcome in both mop-up steps and fails the run after the work is committed', () => {
    const text = read('.github/workflows/translate-pending-site.yml');
    const mopups = text.split('\n      - name: ').filter((block) => block.includes('node scripts/local-mt-mopup.mjs'));
    expect(mopups).toHaveLength(2);
    for (const block of mopups) expect(block).toContain('LOCAL_MT_OUTCOME_PATH: ${{ runner.temp }}/local-mt-outcome.jsonl');

    const guard = text.indexOf('- name: Fail the run when Argos translated nothing');
    expect(guard).toBeGreaterThan(-1);
    expect(text.indexOf('- name: Commit translations')).toBeLessThan(guard);
    expect(text.indexOf('- name: Record durable translation completeness handoff')).toBeLessThan(guard);
    expect(guard).toBeLessThan(text.indexOf('- name: Report failure to GitHub Issues'));
    const block = text.slice(guard, text.indexOf('- name: Report failure to GitHub Issues'));
    expect(block).toContain('node scripts/ci/check-local-mt-outcome.mjs');
    expect(block).not.toMatch(/^\s*continue-on-error:/m);
    expect(block).toContain('if: always() && !cancelled()');
  });
});
