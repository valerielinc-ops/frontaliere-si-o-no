import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RECORD_APPLICATION_INTENT_URL } from '../services/functionsBase';

const SCRIPTS = path.resolve(__dirname, '../scripts');
const senders = readdirSync(SCRIPTS).filter((name) => /^(?:send|newsletter|blast|job-alert)-.*\.mjs$/.test(name));

describe('email senders', () => {
  // This repository and its Actions logs are public.
  it.each(senders)('%s prints no recipient address', (name) => {
    const offenders = readFileSync(path.join(SCRIPTS, name), 'utf8').split('\n')
      .filter((line) => /console\.\w+\(/.test(line))
      .filter((line) => /\$\{(?:[\w[\]]+\.)*(?:email|TARGET_EMAIL\w*|TEST_EMAIL|targetEmail|to\[0\])\}/.test(line));
    expect(offenders).toEqual([]);
  });
});

describe('test network', () => {
  it('never reaches a production function', async () => {
    await expect(fetch(RECORD_APPLICATION_INTENT_URL, { method: 'POST' })).rejects.toThrow('blocked in tests');
  });
});
