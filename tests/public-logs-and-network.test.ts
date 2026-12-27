// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { redactAddresses } from '../scripts/lib/public-log-redaction.mjs';
import { RECORD_APPLICATION_INTENT_URL } from '../services/functionsBase';
import { incrementPublicCounter } from '../services/firestorePublicCounter';

const ROOT = path.resolve(__dirname, '..');
const GUARD = 'scripts/lib/public-log-redaction.mjs';
/** Prints counts only; the loop workflows check out its files one by one. */
const COUNTS_ONLY = ['scripts/ci/export-loop-outcomes.mjs'];
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const isFile = (file: string) => existsSync(path.join(ROOT, file)) && statSync(path.join(ROOT, file)).isFile();

/** Static relative imports: a dynamic one can run after the first line is printed. */
const imports = new Map<string, string[]>();
function importsOf(file: string): string[] {
  let found = imports.get(file);
  if (!found) {
    found = [...read(file).matchAll(/(?:from\s+|^import\s+)['"](\.[^'"]+)['"]/gm)]
      .map(([, spec]) => path.posix.join(path.posix.dirname(file), spec))
      .map((target) => [target, `${target}.ts`, `${target}.mjs`, `${target}.js`].find(isFile))
      .filter((target): target is string => Boolean(target));
    imports.set(file, found);
  }
  return found;
}
function loadsGuard(file: string): boolean {
  const seen = new Set([file]);
  for (const current of seen) {
    if (current === GUARD) return true;
    for (const next of importsOf(current)) seen.add(next);
  }
  return false;
}

// This repository and its Actions logs are public.
describe('addresses in workflow logs', () => {
  const run = (env: Record<string, string>) => {
    const { stdout, stderr, status } = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import '${path.join(ROOT, GUARD)}';
      console.log('✉️ %s (it)', 'anna.rossi+lavoro@example.com');
      console.log('https://example.org/disiscrivi/?email=léa.b%40example.ch&token=x');
      await Promise.reject(new Error('550 <Uno@Example.co.uk>: user is over quota'));
    `], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' });
    return { stdout, stderr, status };
  };

  it('leave the process redacted inside Actions only, the error that ends it included', () => {
    const inActions = run({ GITHUB_ACTIONS: 'true' });
    expect(inActions.stdout).toContain('✉️ <email-redacted> (it)');
    expect(inActions.stdout).toContain('?email=<email-redacted>&token=x');
    expect(inActions.stderr).toContain('550 <<email-redacted>>: user is over quota');
    expect(inActions.stderr).not.toContain('Example.co.uk');
    expect(inActions.status).toBe(1);

    const elsewhere = run({});
    expect(elsewhere.stdout).toContain('anna.rossi+lavoro@example.com');
    expect(elsewhere.status).toBe(1);
  });

  it('are found in provider errors and left alone in package versions', () => {
    expect(redactAddresses('550 <Uno@Example.co.uk>: user is over quota')).toBe('550 <<email-redacted>>: user is over quota');
    expect(redactAddresses('stream-json@1.9.1 @types/node')).toBe('stream-json@1.9.1 @types/node');
  });

  it('are redacted by every workflow script that reads people or sends mail', () => {
    const workflows = readdirSync(path.join(ROOT, '.github/workflows'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.ya?ml$/iu.test(entry.name))
      .map((entry) => read(`.github/workflows/${entry.name}`))
      .join('\n');
    const scripts = [...new Set([...workflows.matchAll(/\bnode (?:--\S+ )*(scripts\/[\w./-]+\.mjs)/g)].map(([, file]) => file))].filter(isFile);
    const handlesPeople = scripts.filter((file) => {
      const source = read(file);
      return /newsletter_subscribers|job_alerts|sendEmail|getUserByEmail|listUsers|fromEmail|c\.Email\b/.test(source)
        && /console\.|process\.std(?:out|err)/.test(source);
    });
    expect(handlesPeople.length).toBeGreaterThan(20);
    expect(handlesPeople.filter((file) => !loadsGuard(file))).toEqual(COUNTS_ONLY);
  });
});

describe('test network', () => {
  it('never reaches a production function', async () => {
    await expect(fetch(RECORD_APPLICATION_INTENT_URL, { method: 'POST' })).rejects.toThrow('blocked in tests');
  });

  it('never writes a view counter into the production database', async () => {
    // A collection the rules deny: if the guard ever lets this through, nothing is written.
    await expect(incrementPublicCounter('test_guard_probe', 'probe', { lastViewed: new Date() }))
      .rejects.toThrow('blocked in tests');
  });
});
