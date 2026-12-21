import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanupOvertureForJob, prepareOvertureForJob } from '../scripts/prospect-overture-job.mjs';

let root: string;
let env: Record<string, string>;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'overture-job-test-')));
  env = {
    RUNNER_TEMP: root,
    GITHUB_ENV: join(root, 'env'),
    GITHUB_OUTPUT: join(root, 'output'),
    PROSPECTOR_OVERTURE_INDEX_ENABLED: 'true',
  };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const emptyIndex = 'PROSPECTOR_OVERTURE_INDEX_PATH=\n';
async function outputDirectory() {
  return (await readFile(env.GITHUB_OUTPUT, 'utf8')).trimEnd().slice('directory='.length);
}

describe('Overture job preparation', () => {
  it('does not prepare an index unless explicitly enabled', async () => {
    delete env.PROSPECTOR_OVERTURE_INDEX_ENABLED;
    const prepare = vi.fn();
    expect(await prepareOvertureForJob(env, prepare)).toEqual({ outcome: 'disabled' });
    expect(prepare).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual(['env']);
    expect(await readFile(env.GITHUB_ENV, 'utf8')).toBe(emptyIndex);
  });

  it.each(['current', 'previous'])('exports one verified %s index and removes it after Trace', async (slot) => {
    const prepare = vi.fn(async (path: string) => {
      expect(await outputDirectory()).toBe(join(path, '..'));
      await writeFile(path, 'fixture');
      return { outcome: 'ready', path, slot, generation: '123', transferred: 8, dbBytes: 7 };
    });
    expect(await prepareOvertureForJob(env, prepare)).toMatchObject({
      outcome: 'ready', slot, generation: '123', transferred: 8, dbBytes: 7,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    const directory = await outputDirectory();
    expect(await readFile(env.GITHUB_ENV, 'utf8')).toBe(emptyIndex
      + `PROSPECTOR_OVERTURE_INDEX_PATH=${join(directory, 'places.sqlite')}\n`);
    await cleanupOvertureForJob({ ...env, OVERTURE_JOB_DIRECTORY: directory });
    expect(await readdir(root)).toEqual(['env', 'output']);
    expect(await readFile(env.GITHUB_ENV, 'utf8')).toMatch(/PROSPECTOR_OVERTURE_INDEX_PATH=\n$/u);
  });

  it.each(['unavailable', 'timeout', 'different file', 'missing', 'symlink'])(
    'keeps the index unset and registers cleanup for %s',
    async (failure) => {
      const prepare = vi.fn(async (path: string) => {
        if (failure === 'timeout') throw Object.assign(new Error('timeout'), { killed: true });
        if (failure === 'unavailable') return { outcome: 'unavailable', reason: 'pointer_read_failed' };
        if (failure === 'symlink') await symlink(env.GITHUB_ENV, path);
        return { outcome: 'ready', slot: 'current', generation: '123', transferred: 8, dbBytes: 7,
          path: failure === 'different file' ? env.GITHUB_ENV : path };
      });
      expect(await prepareOvertureForJob(env, prepare)).toMatchObject({ outcome: 'unavailable' });
      expect(await readFile(env.GITHUB_ENV, 'utf8')).toBe(emptyIndex);
      await cleanupOvertureForJob({ ...env, OVERTURE_JOB_DIRECTORY: await outputDirectory() });
      expect(await readdir(root)).toEqual(['env', 'output']);
    },
  );

  it('refuses to clean up paths other than the private job directory', async () => {
    await expect(cleanupOvertureForJob({ ...env, OVERTURE_JOB_DIRECTORY: root })).rejects.toThrow();
  });

  it('runs once after install, lets both stages inherit the result, and always cleans up', async () => {
    const workflow = await readFile('.github/workflows/prospector-loop.yml', 'utf8');
    expect(workflow.match(/run: node scripts\/prospect-overture-job\.mjs\n/gu)).toHaveLength(1);
    expect(workflow).toMatch(/name: Install dependencies[\s\S]*id: overture[\s\S]*name: Discover[\s\S]*name: Trace[\s\S]*name: Clean up Overture index\n\s+if: always\(\)/u);
  });
});

describe('Overture Remote Config scope', () => {
  const key = 'PROSPECTOR_OVERTURE_INDEX_ENABLED';

  function loadFixture(args: string[], expectedServer: boolean, value: string | null, status = 200) {
    const fixture = `
      globalThis.fetch = async (url) => {
        const prefix = 'https://firebaseremoteconfig.googleapis.com/v1/projects/fixture';
        const expected = prefix + (${expectedServer} ? '/namespaces/firebase-server' : '') + '/remoteConfig';
        if (String(url) !== expected) throw new Error('unexpected namespace ' + url);
        console.log('fixture fetched');
        const value = ${JSON.stringify(value)};
        return Response.json(value === null ? {} : { parameters: {
          ${key}: { defaultValue: { value } },
        } }, { status: ${status} });
      };
    `;
    return execFileSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(fixture),
      'scripts/load-rc-env.mjs', ...args,
    ], {
      env: { ...env, GITHUB_ACTIONS: 'true', PROSPECTOR_OVERTURE_INDEX_ENABLED: '',
        REMOTE_CONFIG_ACCESS_TOKEN: 'fixture', REMOTE_CONFIG_PROJECT_ID: 'fixture' },
      encoding: 'utf8',
    });
  }

  it('ignores the opt-in in the client template', async () => {
    await writeFile(env.GITHUB_ENV, '');
    expect(loadFixture([], false, 'true')).toContain('fixture fetched');
    expect(await readFile(env.GITHUB_ENV, 'utf8')).toBe('');
  });

  it.each([
    ['true', 200, 'true'],
    ['false', 200, 'false'],
    [null, 200, 'false'],
    ['TRUE', 200, 'false'],
    ['true\nINJECTED=yes', 200, 'false'],
    ['true', 403, 'false'],
  ] as const)('exports only the exact server opt-in, value %s and status %s',
    async (value, status, expected) => {
      expect(loadFixture([`--only-env=${key}`], true, value, status)).toContain('fixture fetched');
      expect(await readFile(env.GITHUB_ENV, 'utf8')).toBe(`${key}=${expected}\n`);
    },
  );
});
