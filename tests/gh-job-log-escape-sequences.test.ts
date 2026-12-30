import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadJobPeakRss } from '../scripts/monitor-job-alert-resources.mjs';

// gh 2.98 and later refuse a text response that carries terminal escape
// sequences, and Actions logs are full of colour codes.
const FAKE_GH = `#!/bin/sh
case " $* " in
  *" --allow-escape-sequences "*) printf '\\033[36;1mnode\\033[0m\\nPlan batch 1 memory (sampled max): heap 512.0 MiB, RSS 2048.5 MiB\\n' ;;
  *) echo 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' >&2; exit 1 ;;
esac
`;

describe('Actions job logs read through gh', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
    writeFileSync(path.join(dir, 'gh'), FAKE_GH);
    chmodSync(path.join(dir, 'gh'), 0o755);
    vi.stubEnv('PATH', `${dir}${path.delimiter}${process.env.PATH}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('measures the job alert memory from a coloured log', async () => {
    await expect(downloadJobPeakRss('repos/o/r/actions/jobs/1/logs')).resolves.toBe(2048.5);
  });

  it('asks for the escape sequences in every script that downloads a job log', () => {
    const root = path.resolve('scripts');
    const readers = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(?:mjs|js|ts|sh)$/.test(file))
      .map((file) => ({ file, source: readFileSync(path.join(root, file), 'utf8') }))
      .filter(({ source }) => /jobs\/\$\{[^}]+\}?[^\n]*\/logs[`'"]/.test(source));
    expect(readers.length).toBeGreaterThanOrEqual(5);
    expect(readers.filter(({ source }) => !source.includes("'--allow-escape-sequences'")).map(({ file }) => file)).toEqual([]);
  });
});
