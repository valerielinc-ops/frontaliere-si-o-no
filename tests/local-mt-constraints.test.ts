import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const CONSTRAINTS = 'scripts/local-mt-constraints.txt';
const WORKFLOW_DIRS = ['.github/workflows', '.github/corpus-workflows'];

function read(file: string): string {
  return readFileSync(join(ROOT, file), 'utf8');
}

describe('Argos Translate Python dependency pins', () => {
  it('installs argostranslate under the constraints file in every workflow', () => {
    let installCount = 0;
    for (const dir of WORKFLOW_DIRS) {
      const entries = readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !/\.ya?ml$/.test(entry.name)) continue;

        const file = join(entry.parentPath, entry.name);
        const lines = readFileSync(file, 'utf8').split('\n');
        for (const [index, line] of lines.entries()) {
          if (!/pip install\b/.test(line) || !line.includes('argostranslate')) continue;

          installCount++;
          expect(line, `${file}:${index + 1}`).toContain(`-c ${CONSTRAINTS}`);
        }
      }
    }
    expect(installCount).toBeGreaterThanOrEqual(5);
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
