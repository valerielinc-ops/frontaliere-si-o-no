// Esegue la CLI HyperFrames pinnata (0.10.46) senza installare nulla di globale.
// Ordine: HYPERFRAMES_BIN → node_modules locale del kit (npm ci --prefix) → npx pinnato.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HYPERFRAMES_VERSION = '0.10.46';
const KIT_DIR = fileURLToPath(new URL('../', import.meta.url));

export function resolveHyperframes(env = process.env) {
  if (env.HYPERFRAMES_BIN) return { cmd: env.HYPERFRAMES_BIN, args: [], via: 'env' };
  const local = path.join(KIT_DIR, 'node_modules', '.bin', 'hyperframes');
  if (existsSync(local)) return { cmd: local, args: [], via: 'local' };
  return { cmd: 'npx', args: ['--yes', `hyperframes@${HYPERFRAMES_VERSION}`], via: 'npx' };
}

/** Variabili che spengono telemetria e controlli di aggiornamento (sempre, mai opzionali). */
export function hfEnv(extra = {}, base = process.env) {
  return { ...base, HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1', ...extra };
}

export function run(cmd, args, { cwd, env, timeoutMs = 600000, onStdout, onStderr, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = ''; let done = false;
    const timer = setTimeout(() => { if (!done) { child.kill('SIGKILL'); reject(new Error(`timeout (${timeoutMs} ms): ${cmd} ${args.slice(0, 3).join(' ')}`)); } }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; onStdout?.(String(d)); });
    child.stderr.on('data', (d) => { stderr += d; onStderr?.(String(d)); });
    child.on('error', (e) => { clearTimeout(timer); done = true; reject(e); });
    child.on('close', (code) => { clearTimeout(timer); done = true; resolve({ code, stdout, stderr }); });
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

export async function runHyperframes(args, { cwd, env, ...rest } = {}) {
  const { cmd, args: pre } = resolveHyperframes(env ?? process.env);
  return run(cmd, [...pre, ...args], { cwd, env: hfEnv({}, env ?? process.env), ...rest });
}
