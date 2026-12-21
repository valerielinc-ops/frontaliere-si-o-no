import { execFile } from 'node:child_process';
import { appendFile, lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

const run = promisify(execFile);
const prefix = 'prospector-overture-';
const indexVariable = 'PROSPECTOR_OVERTURE_INDEX_PATH';

async function prepareIndex(path) {
  const { stdout } = await run(process.execPath, ['scripts/prospect-prepare-overture.mjs', path], {
    timeout: 600_000,
    killSignal: 'SIGKILL',
    maxBuffer: 16 * 1024,
  });
  return JSON.parse(stdout);
}

export async function prepareOvertureForJob(env, prepare = prepareIndex) {
  const started = Date.now();
  await appendFile(env.GITHUB_ENV, `${indexVariable}=\n`);
  if (env.PROSPECTOR_OVERTURE_INDEX_ENABLED !== 'true') return { outcome: 'disabled' };

  try {
    const root = await realpath(env.RUNNER_TEMP);
    if (/[\r\n]/u.test(root)) throw new Error('Percorso temporaneo non valido');
    const directory = await mkdtemp(join(root, prefix));
    try {
      await appendFile(env.GITHUB_OUTPUT, `directory=${directory}\n`);
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    const path = join(directory, 'places.sqlite');
    const result = await prepare(path);
    if (result?.outcome !== 'ready') {
      return {
        outcome: 'unavailable',
        reason: /^[a-z_]{1,40}$/u.test(result?.reason ?? '') ? result.reason : 'invalid_result',
        transferred: Number.isSafeInteger(result?.transferred) ? result.transferred : null,
        durationMs: Date.now() - started,
      };
    }
    if (result.path !== path || !['current', 'previous'].includes(result.slot)
      || !/^\d+$/u.test(result.generation) || !Number.isSafeInteger(result.transferred)
      || result.transferred < 0) throw new Error('Esito preparatore non valido');
    const file = await lstat(path);
    if (!file.isFile() || file.size === 0 || file.size !== result.dbBytes
      || await realpath(path) !== path) throw new Error('Indice non valido');
    await appendFile(env.GITHUB_ENV, `${indexVariable}=${path}\n`);
    return {
      outcome: 'ready',
      slot: result.slot,
      generation: result.generation,
      transferred: result.transferred,
      dbBytes: file.size,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return { outcome: 'unavailable', reason: error.killed ? 'prepare_timeout' : 'prepare_failed',
      durationMs: Date.now() - started };
  }
}

export async function cleanupOvertureForJob(env) {
  const directory = env.OVERTURE_JOB_DIRECTORY;
  if (!directory) return;
  const root = await realpath(env.RUNNER_TEMP);
  if (dirname(directory) !== root || !basename(directory).startsWith(prefix)
    || !/^[A-Za-z0-9]{6}$/u.test(basename(directory).slice(prefix.length))) {
    throw new Error('Directory Overture fuori dallo scratch del giro');
  }
  await rm(directory, { recursive: true, force: true });
  await appendFile(env.GITHUB_ENV, `${indexVariable}=\n`);
}

if (isInvokedDirectly(import.meta.url)) {
  if (process.argv[2] === '--cleanup') await cleanupOvertureForJob(process.env);
  else console.log('Overture job:', JSON.stringify(await prepareOvertureForJob(process.env)));
}
