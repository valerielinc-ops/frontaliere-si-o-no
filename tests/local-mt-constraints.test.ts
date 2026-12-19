import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const CONSTRAINTS = 'scripts/local-mt-constraints.txt';
const WORKFLOWS = [
  '.github/workflows/translate-pending-site.yml',
  '.github/workflows/translate-pending-logic.yml',
  '.github/workflows/translate-pending.yml',
  '.github/corpus-workflows/translate-pending.yml',
  '.github/workflows/local-mt-bench.yml',
];

function read(file: string): string {
  return readFileSync(join(ROOT, file), 'utf8');
}

describe('Argos Translate Python dependency pins', () => {
  it.each(WORKFLOWS)('%s installs argostranslate under the constraints file', (file) => {
    const installs = read(file)
      .split('\n')
      .filter((line) => /pip install\b/.test(line) && line.includes('argostranslate=='));
    expect(installs.length).toBeGreaterThan(0);
    for (const line of installs) {
      expect(line).toContain(`-c ${CONSTRAINTS}`);
    }
  });

  it('pins torch to a version whose stanza checkpoints still load', () => {
    const lines = read(CONSTRAINTS).split('\n').map((line) => line.trim());
    expect(lines).toContain('torch==2.15.0');
  });

  it('pins every dependency as name==version', () => {
    const entries = read(CONSTRAINTS)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*==[0-9][A-Za-z0-9.+!-]*$/);
    }
  });
});
