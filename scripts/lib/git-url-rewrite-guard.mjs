import { spawnSync } from 'node:child_process';

const INSTEAD_OF_CONFIG_KEY = /^url\..+\.insteadof$/iu;
const CONFIG_READ_TIMEOUT_MS = 5_000;
const CONFIG_READ_KILL_SIGNAL = 'SIGKILL';
// Node applies maxBuffer separately to stdout and stderr, so the combined cap is 2 MiB.
const CONFIG_MAX_BUFFER_BYTES_PER_STREAM = 1024 * 1024;

/**
 * Refuse a source URL that Git would rewrite before a corpus request starts.
 * `git clone` applies `url.*.insteadOf`, so checking only the URL's literal
 * host does not prove which server receives the request.
 */
export function assertNoGitUrlRewrite(
  remote,
  { cwd = process.cwd(), env = process.env, spawnSyncImpl = spawnSync } = {},
) {
  const selectedRemote = typeof remote === 'string' ? remote.trim() : '';
  if (!selectedRemote) {
    throw new Error('cannot verify Git URL rewrite configuration for corpus source');
  }

  const result = spawnSyncImpl(
    'git',
    ['config', '--null', '--get-regexp', '^url\\..*\\.insteadof$'],
    {
      cwd,
      env,
      encoding: 'utf8',
      maxBuffer: CONFIG_MAX_BUFFER_BYTES_PER_STREAM,
      timeout: CONFIG_READ_TIMEOUT_MS,
      killSignal: CONFIG_READ_KILL_SIGNAL,
    },
  );
  const output = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr.trim() : '';

  if (result.error) {
    throw new Error('cannot verify Git URL rewrite configuration for corpus source');
  }
  if (result.status === 1 && output === '' && stderr === '') return;
  if (result.status !== 0 || !output.endsWith('\0')) {
    throw new Error('cannot verify Git URL rewrite configuration for corpus source');
  }

  for (const record of output.slice(0, -1).split('\0')) {
    const separator = record.indexOf('\n');
    if (separator <= 0) {
      throw new Error('cannot verify Git URL rewrite configuration for corpus source');
    }
    const key = record.slice(0, separator);
    if (!INSTEAD_OF_CONFIG_KEY.test(key)) {
      throw new Error('cannot verify Git URL rewrite configuration for corpus source');
    }
    const prefix = record.slice(separator + 1);
    if (selectedRemote.startsWith(prefix)) {
      throw new Error('Git URL rewrite applies to corpus source; refusing access');
    }
  }
}
