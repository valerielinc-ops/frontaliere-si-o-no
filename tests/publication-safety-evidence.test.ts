import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPublicationSafetyEvidence } from '../scripts/lib/publication-safety-evidence.mjs';

describe('publication safety failure evidence', () => {
  let directory: string;
  let prefix: string;

  beforeEach(() => {
    directory = mkdtempSync(path.join(os.tmpdir(), 'publication-safety-evidence-'));
    prefix = path.join(directory, 'vitest');
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('uses completed Vitest failure names and excludes the successful drainer noise', () => {
    writeFileSync(`${prefix}-suite.json`, JSON.stringify({
      testResults: [
        {
          name: path.join(directory, 'tests/safety.test.ts'),
          status: 'failed',
          assertionResults: [
            { status: 'failed', fullName: 'publication keeps the canonical route' },
            { status: 'passed', fullName: 'irrelevant passing test' },
          ],
        },
        { name: path.join(directory, 'tests/startup.test.ts'), status: 'failed', assertionResults: [] },
      ],
    }));
    writeFileSync(`${prefix}-suite.log`, 'unrelated raw suite details');
    writeFileSync(`${prefix}-drainer.log`, 'fatal: Not a valid object name');
    const evidence = buildPublicationSafetyEvidence(prefix, '1', '0', directory);
    expect(evidence).toContain('suite=1 drainer=0');
    expect(evidence).toContain('tests/safety.test.ts > publication keeps the canonical route');
    expect(evidence).toContain('tests/startup.test.ts');
    expect(evidence).not.toMatch(/fatal|unrelated raw|irrelevant passing/);
  });

  it.each([undefined, '{'])('falls back to the failing invocation log if its JSON is %s', (report) => {
    if (report !== undefined) writeFileSync(`${prefix}-drainer.json`, report);
    writeFileSync(`${prefix}-suite.log`, 'fatal: expected suite fixture');
    writeFileSync(`${prefix}-drainer.log`, 'Error: Vitest exited before creating report');
    const evidence = buildPublicationSafetyEvidence(prefix, '0', '1', directory);
    expect(evidence).toContain('suite=0 drainer=1');
    expect(evidence).toContain('Vitest exited before creating report');
    expect(evidence).not.toContain('expected suite fixture');
  });

  it('isolates the started invocation when a timeout leaves statuses unset', () => {
    writeFileSync(`${prefix}-suite.log`, 'timeout during suite');
    const evidence = buildPublicationSafetyEvidence(prefix, '', '', directory);
    expect(evidence).toContain('suite=unknown drainer=unknown');
    expect(evidence).toContain('timeout during suite');
    expect(evidence).not.toContain('Vitest drainer evidence');
  });
});
