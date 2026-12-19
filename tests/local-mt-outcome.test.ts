import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  MAX_FAILED_SHARE,
  MIN_JUDGED_REQUESTS,
  evaluateLocalMtOutcome,
  judgeLocalMtOutcome,
  parseLocalMtOutcome,
  OUTCOME_PROCESS_ID,
  recordLocalMtDone,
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

  it('does not let a healthy pass hide a broken one (reviewer acceptance case)', () => {
    const spawn = evaluateLocalMtOutcome([
      { requests: 1, ok: 1, failed: 0 },
      { requests: 1000, ok: 0, failed: 0, reason: 'spawn-error' },
    ]);
    expect(spawn.verdict).toBe('fail');
    expect(spawn.failed).toBe(1000);
    expect(evaluateLocalMtOutcome([
      { requests: 5000, ok: 4990, failed: 10 },
      { requests: 300, ok: 0, failed: 0, reason: 'worker-exit-1' },
    ]).verdict).toBe('fail');
  });

  it('fails any crash of the pass, and a worker error counts as failures even on a small batch', () => {
    expect(evaluateLocalMtOutcome([{ requests: 0, ok: 0, failed: 0, reason: 'crashed' }]).verdict).toBe('fail');
    const small = evaluateLocalMtOutcome([
      { requests: 9, ok: 0, failed: 0, reason: 'spawn-error' },
      { requests: 2, ok: 2, failed: 0 },
    ]);
    expect(small.failed).toBe(9);
    expect(small.verdict).toBe('skip');
  });

  it('keeps the legitimate no-work reasons verde', () => {
    expect(evaluateLocalMtOutcome([{ requests: 0, ok: 0, failed: 0, reason: 'no-batch' }]).verdict).toBe('skip');
    expect(evaluateLocalMtOutcome([{ requests: 0, ok: 0, failed: 0, reason: 'dry-run' }]).verdict).toBe('skip');
    expect(evaluateLocalMtOutcome([{ requests: 6000, ok: 2500, failed: 20, reason: 'timeout' }]).verdict).toBe('pass');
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
    const { entries, malformed } = parseLocalMtOutcome(fs.readFileSync(file, 'utf-8'));
    expect(malformed).toBe(0);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ requests: 10, ok: 9, failed: 1, reason: 'timeout' });
  });

  it('counts malformed lines instead of silently dropping them', () => {
    const parsed = parseLocalMtOutcome('not json\n{"requests":5,"ok":5,"failed":0}\n\n[1]\n{"requests":"x"}\n');
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.malformed).toBe(3);
  });

  const run = (arg?: string, env: Record<string, string> = {}) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/check-local-mt-outcome.mjs'), ...(arg ? [arg] : [])], {
    encoding: 'utf-8',
    env: { PATH: process.env.PATH ?? '', ...env },
  });
  const ledger = (name: string, lines: unknown[]) => {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n');
    return file;
  };
  const zero20 = { requests: 20, ok: 0, failed: 20, reason: 'completed' };

  it('exits 1 when the ledger is missing and a pass ran (unwritable path, reviewer acceptance case)', () => {
    const unwritable = path.join(tmp, 'no-such-dir', 'ledger.jsonl');
    expect(recordLocalMtOutcome(zero20, { LOCAL_MT_OUTCOME_PATH: unwritable })).toBe(false);
    const result = run(unwritable);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('::error title=Argos non traduce::');
    expect(run(undefined, { LOCAL_MT_OUTCOME_PATH: unwritable }).status).toBe(1);
    expect(run('', {}).status).toBe(1);
  });

  it('exits 1 on a ledger of only malformed lines, or an empty one (reviewer acceptance case)', () => {
    expect(run(ledger('garbage.jsonl', ['not json', '{broken', '[1,2]'])).status).toBe(1);
    expect(run(ledger('empty.jsonl', [])).status).toBe(1);
  });

  it('exits 1 when any line is malformed even if a valid one is healthy', () => {
    expect(run(ledger('mixed.jsonl', [{ requests: 9828, ok: 9814, failed: 14 }, 'half a line'])).status).toBe(1);
  });

  it('exits 1 when fewer lines than mop-up passes were recorded', () => {
    const file = ledger('one-of-two.jsonl', [{ requests: 9828, ok: 9814, failed: 14 }]);
    expect(run(file, { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'success' }).status).toBe(1);
    expect(run(file, { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'skipped' }).status).toBe(0);
  });

  it('exits 1 with an error annotation when Argos translated nothing', () => {
    const result = run(ledger('zero.jsonl', [{ requests: 8638, ok: 0, failed: 8638, reason: 'completed' }]));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('::error title=Argos non traduce::');
  });

  it('exits 1 on the reviewer case: a healthy pass 2a hiding a spawn failure of 1000 requests', () => {
    const file = ledger('hidden.jsonl', [
      { requests: 1, ok: 1, failed: 0, reason: 'completed' },
      { requests: 1000, ok: 0, failed: 0, reason: 'spawn-error' },
    ]);
    expect(run(file, { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'success' }).status).toBe(1);
  });

  it('exits 0 on a healthy ledger', () => {
    const file = ledger('ok.jsonl', [{ requests: 9828, ok: 9814, failed: 14, reason: 'completed' }]);
    expect(run(file).status).toBe(0);
  });

  describe('Argos legitimately not running stays verde and distinguishable', () => {
    it('every mop-up pass skipped (skip_translate, LOCAL_MT_DISABLE) needs no ledger', () => {
      const missing = path.join(tmp, 'never-written.jsonl');
      const result = run(missing, { LOCAL_MT_BULK_OUTCOME: 'skipped', LOCAL_MT_MOPUP_OUTCOME: 'skipped' });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('skipped');
      expect(judgeLocalMtOutcome({ text: null, expectedPasses: 0 }).status).toBe('skipped');
    });

    it('only the Argos-first pass disabled (TRANSLATE_ARGOS_FIRST_DISABLE): one line is enough', () => {
      const file = ledger('second-only.jsonl', [{ requests: 40, ok: 38, failed: 2, reason: 'completed' }]);
      expect(run(file, { LOCAL_MT_BULK_OUTCOME: 'skipped', LOCAL_MT_MOPUP_OUTCOME: 'success' }).status).toBe(0);
    });

    it('nothing queued, dry run and exhausted budget write a skip line and stay verde', () => {
      for (const reason of ['no-batch', 'dry-run']) {
        const file = ledger(`empty-${reason}.jsonl`, [{ requests: 0, ok: 0, failed: 0, reason }]);
        const result = run(file, { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'skipped' });
        expect(result.status, reason).toBe(0);
      }
    });

    it('a crash after the worker succeeded (slice write exception) is red: 20 successes then crashed', () => {
      const file = ledger('write-crash.jsonl', [
        { requests: 20, ok: 20, failed: 0, reason: 'completed' },
        { requests: 0, ok: 0, failed: 0, reason: 'crashed' },
      ]);
      expect(run(file, { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'skipped' }).status).toBe(1);
      expect(evaluateLocalMtOutcome([
        { requests: 20, ok: 20, failed: 0, reason: 'completed' },
        { requests: 0, ok: 0, failed: 0, reason: 'crashed' },
      ]).verdict).toBe('fail');
    });

    it('a pass without its closing line is rejected: worker line ok, slice write throws, crash row not appendable (reviewer acceptance case)', () => {
      const proc = 'proc-a';
      const file = ledger('no-done.jsonl', [{ requests: 20, ok: 20, failed: 0, reason: 'completed', event: 'result', proc }]);
      const result = run(file, { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'skipped' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('senza riga di chiusura');
      expect(judgeLocalMtOutcome({ text: fs.readFileSync(file, 'utf-8'), expectedPasses: 1 }).status).toBe('invalid-proof');
    });

    it('a closed pass is accepted, and a closing line alone (no result) is not', () => {
      const proc = 'proc-b';
      const closed = ledger('closed.jsonl', [
        { requests: 20, ok: 20, failed: 0, reason: 'completed', event: 'result', proc },
        { requests: 0, ok: 0, failed: 0, reason: 'done', event: 'done', proc },
      ]);
      expect(run(closed, { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'skipped' }).status).toBe(0);
      const doneOnly = ledger('done-only.jsonl', [{ requests: 0, ok: 0, failed: 0, reason: 'done', event: 'done', proc }]);
      expect(run(doneOnly).status).toBe(1);
    });

    it('counts one pass per process and checks closure per process', () => {
      const lines = [
        { requests: 30, ok: 30, failed: 0, reason: 'completed', event: 'result', proc: 'p1' },
        { requests: 0, ok: 0, failed: 0, reason: 'done', event: 'done', proc: 'p1' },
        { requests: 50, ok: 50, failed: 0, reason: 'completed', event: 'result', proc: 'p2' },
      ];
      expect(run(ledger('p1-closed-p2-open.jsonl', lines), { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'success' }).status).toBe(1);
      expect(run(ledger('p1-closed-p2-closed.jsonl', [...lines, { requests: 0, ok: 0, failed: 0, reason: 'done', event: 'done', proc: 'p2' }]), { LOCAL_MT_BULK_OUTCOME: 'success', LOCAL_MT_MOPUP_OUTCOME: 'success' }).status).toBe(0);
    });

    it('records a result and a closing line under the same process id', () => {
      const file = path.join(tmp, 'same-proc.jsonl');
      const env = { LOCAL_MT_OUTCOME_PATH: file };
      expect(recordLocalMtOutcome({ requests: 25, ok: 25, failed: 0 }, env)).toBe(true);
      expect(recordLocalMtDone(env)).toBe(true);
      const { entries } = parseLocalMtOutcome(fs.readFileSync(file, 'utf-8'));
      expect(entries.map((entry) => entry.event)).toEqual(['result', 'done']);
      expect(new Set(entries.map((entry) => entry.proc))).toEqual(new Set([OUTCOME_PROCESS_ID]));
      expect(judgeLocalMtOutcome({ text: fs.readFileSync(file, 'utf-8'), expectedPasses: 1 }).exitCode).toBe(0);
    });

    it('the mop-up closes the pass only after runMopup, in the try block, and records crashes in the catch', () => {
      const source = read('scripts/local-mt-mopup.mjs');
      const start = source.indexOf('await runMopup(');
      const done = source.indexOf('recordLocalMtDone()', start);
      const catchAt = source.indexOf('} catch (err) {', start);
      expect(done).toBeGreaterThan(start);
      expect(done).toBeLessThan(catchAt);
      expect(source.slice(catchAt, source.indexOf('} finally {', start))).not.toContain('recordLocalMtDone');
    });

    it('the mop-up records the crash unconditionally, also after its worker line', () => {
      const source = read('scripts/local-mt-mopup.mjs');
      const catchBlock = source.slice(source.indexOf('} catch (err) {', source.indexOf('await runMopup(')), source.indexOf('} finally {', source.indexOf('await runMopup(')));
      expect(catchBlock).toContain("recordOutcome({ requests: 0, ok: 0, failed: 0, reason: 'crashed' })");
      expect(catchBlock).not.toContain('if (!outcomeAttempted)');
    });

    it('a failed append of the worker verdict is not hidden by the zero-request fallback nor closed with done', () => {
      const source = read('scripts/local-mt-mopup.mjs');
      const head = source.slice(0, source.indexOf('const __filename'));
      // Any failed append flags the ledger as lost; an attempted (even failed) append blocks the fallback.
      expect(head).toContain('outcomeAttempted = true;');
      expect(head).toMatch(/if \(!written\) outcomeLost = true;/);
      const start = source.indexOf('await runMopup(');
      const tryBody = source.slice(start, source.indexOf('} catch (err) {', start));
      expect(tryBody).toContain('if (!outcomeAttempted) recordOutcome(');
      expect(tryBody).not.toContain('outcomeRecorded');
      expect(tryBody).toMatch(/if \(outcomeLost\) \{[\s\S]*?process\.exitCode = 1;\s*\} else recordLocalMtDone\(\);/);
      expect(tryBody).toContain("recordLocalMtOutcome({ requests: 0, ok: 0, failed: 0, reason: 'crashed' })");
    });

    it('the ledger left by that failure (fallback row without done) is rejected', () => {
      const file = ledger('lost-worker-row.jsonl', [{ requests: 0, ok: 0, failed: 0, reason: 'no-batch', proc: 'p1' }]);
      expect(run(file).status).toBe(1);
    });

    it('a crash of the pass is not a legitimate skip', () => {
      const file = ledger('crash.jsonl', [{ requests: 0, ok: 0, failed: 0, reason: 'crashed' }]);
      expect(run(file).status).toBe(1);
    });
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
    // The mop-up outcomes tell the guard which passes owed a ledger line; the
    // workflow-level `if` on the step carries skip_translate and LOCAL_MT_DISABLE.
    expect(block).toContain('LOCAL_MT_BULK_OUTCOME: ${{ steps.local_mt_bulk.outcome }}');
    expect(block).toContain('LOCAL_MT_MOPUP_OUTCOME: ${{ steps.local_mt_mopup.outcome }}');
    expect(block).toContain("inputs.skip_translate != true && vars.LOCAL_MT_DISABLE != '1'");
    expect(text).toMatch(/- name: "Phase 2a: Local MT bulk translate \(Argos\)"\n\s+id: local_mt_bulk\n/);
    expect(text).toMatch(/- name: "Phase 2c mop-up: local MT \(Argos Translate, in-process\)"\n\s+id: local_mt_mopup\n/);
    expect(block).not.toMatch(/^\s*continue-on-error:/m);
    expect(block).toContain('if: always() && !cancelled()');
  });
});
