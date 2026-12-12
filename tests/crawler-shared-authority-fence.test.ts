import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const suite = fileURLToPath(new URL('../functions/src/crawlerAuthorityFence.test.js', import.meta.url));

it('checks the native crawler authority fence and the existing scheduler entrypoint', () => {
  expect(() => execFileSync(process.execPath, ['--test', suite], {
    encoding: 'utf8',
    timeout: 15_000,
  })).not.toThrow();
}, 20_000);
