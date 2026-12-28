import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'vitest';
import { CORPUS_OBSERVER_FILES } from '../scripts/lib/crawler-contract-observers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const WORKFLOW_PATH = path.join(ROOT, '.github/workflows/reattest-crawler-contract.yml');
const WORKFLOW = fs.readFileSync(WORKFLOW_PATH, 'utf8');

describe('crawler contract reattestation workflow', () => {
  it('runs required PR checks and delegates the merge to native auto-merge', () => {
    assert.match(WORKFLOW, /git commit -m "ci: reattest crawler contract to landed main"/);
    assert.doesNotMatch(WORKFLOW, /reattest crawler contract to landed main \[skip ci\]/);
    assert.match(WORKFLOW, /gh pr merge "\$pr_number"[\s\S]*?--auto --squash --delete-branch --match-head-commit "\$head_sha"/);
    assert.doesNotMatch(WORKFLOW, /\n\s+--admin(?:\s|$)/);
  });

  it('verifies the observer bytes before rewriting lineage, including when the contract copy is elsewhere', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reattest-observers-'));
    try {
      const observerDir = path.join(root, 'export');
      const contractPath = path.join(root, 'candidate.json');
      const oldCommit = '1'.repeat(40);
      const newCommit = '2'.repeat(40);
      const observers = CORPUS_OBSERVER_FILES.map(({ source, target }) => {
        const file = path.join(observerDir, source);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const content = `fixture for ${source}\n`;
        fs.writeFileSync(file, content);
        return { source, target, sha256: createHash('sha256').update(content).digest('hex') };
      });
      const fixture = {
        sourceCommit: oldCommit,
        artifactObservation: { sourceCommit: oldCommit },
        crawlerRosterCardinality: { sourceCommit: oldCommit },
        observers,
      };
      const before = JSON.stringify(fixture);
      fs.writeFileSync(contractPath, before);
      const reattest = () => spawnSync(process.execPath, [
        path.join(ROOT, 'scripts/ci/reattest-crawler-contract.mjs'),
        '--path', contractPath, '--observer-dir', observerDir, '--source-commit', newCommit, '--write',
      ], { encoding: 'utf8' });

      const mismatchedFile = path.join(observerDir, observers[0].source);
      const originalPayload = fs.readFileSync(mismatchedFile);
      fs.appendFileSync(mismatchedFile, 'unattested change');
      const rejected = reattest();
      assert.equal(rejected.status, 1);
      assert.match(rejected.stderr, /content does not match transport contract/);
      assert.equal(fs.readFileSync(contractPath, 'utf8'), before);

      fs.writeFileSync(mismatchedFile, originalPayload);
      const accepted = reattest();
      assert.equal(accepted.status, 0, accepted.stderr);
      const result = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
      assert.equal(result.sourceCommit, newCommit);
      assert.deepEqual(result.observers, observers);
    } finally {
      fs.rmSync(root, { force: true, recursive: true });
    }
  });
});
