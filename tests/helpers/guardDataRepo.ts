/**
 * Repository git di prova per i test della guardia dei dati (#24237): i file
 * passano da git vero e dagli script veri, senza toccare questo checkout.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '../..');
export const MB = 1_000_000;
export const DATA_FILE = 'data/seo-404-compat-paths.json';

// Le variabili GIT_* di un hook (pre-push) punterebbero git al repo vero.
export const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));

export const content = (bytes: number, letter = 'x') => `${letter.repeat(bytes - 1)}\n`;

export function createGuardDataRepo() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'guardia-dati-')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: path, encoding: 'utf8', env: cleanEnv }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'prova');
  git('config', 'user.email', 'prova@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  return {
    path,
    git,
    /** Un commit su main coi file dati; ne restituisce lo SHA. */
    push(files: Record<string, string>, message = 'push') {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(path, file)), { recursive: true });
        writeFileSync(join(path, file), text);
        git('add', '--', file);
      }
      git('commit', '-q', '-m', message);
      return git('rev-parse', 'HEAD');
    },
    detect: (before: string, after: string, ...flags: string[]) => JSON.parse(execFileSync(
      process.execPath,
      [join(ROOT, 'scripts/ci/guard-data-integrity.mjs'), ...flags, before, after],
      { cwd: path, encoding: 'utf8', env: cleanEnv },
    )),
    restore(before: string, violations: unknown[]) {
      execFileSync(process.execPath, [join(ROOT, 'scripts/ci/restore-data-integrity-files.mjs')], {
        cwd: path, env: { ...cleanEnv, BEFORE: before, VIOLATIONS: JSON.stringify(violations) }, stdio: 'ignore',
      });
    },
    remove: () => rmSync(path, { recursive: true, force: true }),
  };
}
