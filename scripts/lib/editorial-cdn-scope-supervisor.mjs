import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const SYSTEMD_RUN = '/usr/bin/systemd-run';
const SYSTEMCTL = '/usr/bin/systemctl';
const START_LIMIT_MS = 15_000;
const SCOPE_LIMIT_SECONDS = 90 * 60;
const STOP_LIMIT_SECONDS = 10;
// Protect against a hard-killed controller leaving a live child cgroup.
export const CDN_SYSTEMD_LEASE_MS = (SCOPE_LIMIT_SECONDS + STOP_LIMIT_SECONDS + 60) * 1000 + START_LIMIT_MS;
const GATE = 'IFS= read -r gate && [ "$gate" = run ] || exit 125; exec "$@"';

async function showGroup(unit) {
  try {
    const { stdout } = await execute(SYSTEMCTL, [
      '--user', 'show', '--value', '--property=ControlGroup', unit,
    ], { timeout: 2000 });
    const group = stdout.trim();
    if (group.endsWith(`/${unit}`) && /^\/[a-zA-Z0-9_./@:-]+$/u.test(group) && !group.split('/').includes('..')) {
      const eventsFile = `/sys/fs/cgroup${group}/cgroup.events`;
      const state = (await readFile(eventsFile, 'utf8')).split('\n');
      if (state.includes('populated 1')) return eventsFile;
    }
  } catch {
    // The registration can still be in flight.
  }
  return null;
}

async function scopeIsDrained(eventsFile) {
  try {
    return (await readFile(eventsFile, 'utf8')).split('\n').includes('populated 0');
  } catch (error) {
    // A removed cgroup cannot retain processes. Other failures are
    // inconclusive and must keep the publisher scope fenced.
    return error.code === 'ENOENT';
  }
}

async function drainScope(unit, eventsFile) {
  while (!(await scopeIsDrained(eventsFile))) {
    try {
      await execute(SYSTEMCTL, ['--user', 'stop', unit], { timeout: 16_000 });
    } catch {
      // An unconfirmed stop cannot settle the caller or release its lease.
      // Recheck the kernel state, then retry if there are surviving processes.
    }
    await pause(100);
  }
}

/** Linux user-systemd supervisor for an explicitly qualified runner. */
export async function runPublisherInSystemdScope({ command, args, env, signal }) {
  signal?.throwIfAborted();
  const unit = `frontaliere-cdn-${randomUUID()}.scope`;
  const child = spawn(SYSTEMD_RUN, [
    '--user', '--scope', '--quiet', '--unit', unit,
    '--property=KillMode=control-group', '--property=TimeoutStopSec=10s',
    '--property=RuntimeMaxSec=90min', '--', '/bin/bash', '-c', GATE, 'scope', command, ...args,
  ], { env, stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.on('error', () => { /* The child result handles a closed launch pipe. */ });
  let settled = false;
  const completion = new Promise((resolve) => {
    child.once('error', () => { settled = true; resolve({ code: 125, signal: null }); });
    child.once('close', (code, childSignal) => {
      settled = true;
      resolve({ code: code ?? 125, signal: childSignal });
    });
  });
  const startDeadline = Date.now() + START_LIMIT_MS;
  let eventsFile;
  while (!eventsFile && !settled && !signal?.aborted && Date.now() < startDeadline) {
    eventsFile = await showGroup(unit);
    if (!eventsFile) await pause(50);
  }
  if (!eventsFile || settled || signal?.aborted) {
    child.stdin.end();
    await completion;
    if (eventsFile) await drainScope(unit, eventsFile);
    signal?.throwIfAborted();
    throw new Error('Editorial publisher subprocess did not establish a verified systemd cgroup');
  }

  let cancellation;
  const stop = () => { cancellation ??= drainScope(unit, eventsFile); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    if (signal?.aborted) {
      child.stdin.end();
      stop();
    } else {
      child.stdin.end('run\n');
    }
    const result = await completion;
    stop();
    await cancellation;
    return signal?.aborted ? { code: 143, signal: 'SIGTERM' } : result;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
