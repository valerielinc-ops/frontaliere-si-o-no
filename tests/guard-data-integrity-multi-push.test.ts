// @vitest-environment node
/**
 * #24237 — la guardia dei dati quando main si muove in fretta: i push delle
 * esecuzioni annullate vanno controllati lo stesso, e un ripristino fallito
 * deve aprire la issue. Git vero, passi veri del workflow.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { buildDataIntegrityReport } from '../scripts/ci/data-integrity-report.mjs';
import { DETECT_STEP, MAX_UNRESTORED_RETRIES, RESTORE_STEP, resolveGuardBaseline } from '../scripts/ci/resolve-guard-baseline.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const FILE = 'data/seo-404-compat-paths.json';
const OTHER = 'data/altro.json';
const MB = 1_000_000;

type Step = { name?: string; id?: string; if?: string; run?: string; env?: Record<string, string>; 'timeout-minutes'?: number };
const workflow = YAML.parse(readFileSync(join(ROOT, '.github/workflows/guard-data-integrity.yml'), 'utf8')) as {
  permissions: Record<string, string>;
  jobs: { guard: { 'timeout-minutes': number; steps: Step[] } };
};
const step = (name: string) => {
  const found = workflow.jobs.guard.steps.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`Passo assente nel workflow: ${name}`);
  return found;
};

let repo: string;
// Le variabili GIT_* di un hook (pre-push) punterebbero git al repo vero.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: cleanEnv }).trim();
const content = (bytes: number, letter = 'x') => `${letter.repeat(bytes - 1)}\n`;
function push(files: Record<string, string>, message = 'push') {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
    git('add', '--', file);
  }
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}
const detect = (before: string, after: string, ...flags: string[]) => JSON.parse(execFileSync(
  process.execPath,
  [join(ROOT, 'scripts/ci/guard-data-integrity.mjs'), ...flags, before, after],
  { cwd: repo, encoding: 'utf8', env: cleanEnv },
));

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'guardia-dati-')));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'prova');
  git('config', 'user.email', 'prova@example.invalid');
  git('config', 'commit.gpgsign', 'false');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('la base del confronto è l\'ultimo commit controllato davvero', () => {
  const baseline = (
    runs: Array<{ id: number; conclusion: string | null; head_sha: string; created_at?: string }>,
    steps: Record<number, Record<string, string>> = {},
    ancestors: string[] = runs.map((run) => run.head_sha),
  ) => resolveGuardBaseline({
    eventBefore: 'evento', after: 'dopo', runId: 99,
    listRuns: () => runs,
    stepConclusions: (id) => steps[Number(id)] ?? {},
    isAncestor: (sha) => ancestors.includes(sha),
  });

  it('salta le esecuzioni annullate, saltate, in corso e se stessa', () => {
    expect(baseline([
      { id: 99, conclusion: 'success', head_sha: 'dopo' },
      { id: 5, conclusion: 'cancelled', head_sha: 'c5' },
      { id: 4, conclusion: 'skipped', head_sha: 'c4' },
      { id: 3, conclusion: null, head_sha: 'c3' },
      { id: 2, conclusion: 'success', head_sha: 'c2' },
    ]).before).toBe('c2');
  });

  it('sceglie la più recente per data, non per posizione nella risposta', () => {
    expect(baseline([
      { id: 1, conclusion: 'success', head_sha: 'vecchio', created_at: '2026-12-29T08:00:00Z' },
      { id: 2, conclusion: 'success', head_sha: 'recente', created_at: '2026-12-31T08:00:00Z' },
    ]).before).toBe('recente');
  });

  it('non parte da un commit che non precede quello da controllare', () => {
    expect(baseline([
      { id: 5, conclusion: 'success', head_sha: 'futuro' },
      { id: 4, conclusion: 'success', head_sha: 'c4' },
    ], {}, ['c4']).before).toBe('c4');
  });

  it('un rosso vale solo se il confronto è stato fatto e il file ripristinato', () => {
    const older = { id: 1, conclusion: 'success', head_sha: 'c1' };
    const red = { id: 2, conclusion: 'failure', head_sha: 'c2' };
    expect(baseline([red, older], { 2: { [DETECT_STEP]: 'success', [RESTORE_STEP]: 'success' } }).before).toBe('c2');
    expect(baseline([red, older], { 2: { [DETECT_STEP]: 'success', [RESTORE_STEP]: 'failure' } }).before).toBe('c1');
    expect(baseline([red, older], { 2: { [DETECT_STEP]: 'skipped' } }).before).toBe('c1');
  });

  it('dopo tre ripristini falliti di fila va avanti invece di ritentare per sempre', () => {
    const runs = Array.from({ length: MAX_UNRESTORED_RETRIES }, (_, n) => ({ id: 9 - n, conclusion: 'failure', head_sha: `c${9 - n}` }));
    const steps = Object.fromEntries(runs.map((run) => [run.id, { [DETECT_STEP]: 'success', [RESTORE_STEP]: 'failure' }]));
    expect(baseline([...runs, { id: 1, conclusion: 'success', head_sha: 'c1' }], steps).before).toBe('c9');
    expect(baseline([...runs.slice(1), { id: 1, conclusion: 'success', head_sha: 'c1' }], steps).before).toBe('c1');
  });

  it('senza uno storico leggibile usa il push che ha avviato la run, e lo scrive', () => {
    expect(baseline([])).toEqual({ before: 'evento', source: expect.stringContaining('github.event.before') });
    expect(resolveGuardBaseline({
      eventBefore: 'evento', after: 'dopo', runId: 1,
      listRuns: () => { throw new Error('HTTP 502'); },
      stepConclusions: () => ({}),
      isAncestor: () => true,
    })).toEqual({ before: 'evento', source: expect.stringContaining('HTTP 502') });
  });
});

describe('più push nello stesso confronto', () => {
  it('segnala il troncamento del push annullato e ripristina l\'ultimo contenuto buono', () => {
    const inspected = push({ [FILE]: content(2 * MB) }, 'controllato');
    const good = push({ [FILE]: content(2.1 * MB, 'b') }, 'cresce, run annullata');
    const truncated = push({ [FILE]: content(50) }, 'tronca, run annullata');
    const after = push({ [OTHER]: content(80) }, 'terzo push');

    // Il confronto di prima, col solo push che ha avviato la run, non vede niente.
    expect(detect(truncated, after)).toEqual([]);

    const { before } = resolveGuardBaseline({
      eventBefore: truncated, after, runId: 4,
      listRuns: () => [
        { id: 3, conclusion: 'cancelled', head_sha: truncated },
        { id: 2, conclusion: 'cancelled', head_sha: good },
        { id: 1, conclusion: 'success', head_sha: inspected },
      ],
      stepConclusions: () => ({}),
      isAncestor: () => true,
    });
    const violations = detect(before, after);
    expect(violations).toEqual([expect.objectContaining({ file: FILE, prevBytes: 2.1 * MB, newBytes: 50, restoreRef: good, culprit: truncated })]);

    execFileSync(process.execPath, [join(ROOT, 'scripts/ci/restore-data-integrity-files.mjs')], {
      cwd: repo, env: { ...cleanEnv, BEFORE: before, VIOLATIONS: JSON.stringify(violations) }, stdio: 'ignore',
    });
    expect(git('diff', '--cached', '--name-only')).toBe(FILE);
    expect(git('rev-parse', `:${FILE}`)).toBe(git('rev-parse', `${good}:${FILE}`));
  });

  it('vede anche un file cresciuto e troncato dentro l\'intervallo', () => {
    const base = push({ [FILE]: content(1.2 * MB) });
    const grown = push({ [FILE]: content(6 * MB) });
    const after = push({ [FILE]: content(1 * MB) });
    // Rispetto alla base il calo è del 17%: da solo non basta a segnalarlo.
    expect(detect(base, after)).toEqual([expect.objectContaining({ prevBytes: 6 * MB, restoreRef: grown })]);
    expect(detect(base, after)[0]).not.toHaveProperty('culprit');
  });

  it('non segnala un file già tornato intero, né cambia il giudizio di --fail-closed', () => {
    const base = push({ [FILE]: content(2 * MB) });
    push({ [FILE]: content(50) });
    const after = push({ [FILE]: content(2 * MB, 'c') });
    expect(detect(base, after)).toEqual([]);

    const grown = push({ [FILE]: content(8 * MB) });
    const settled = push({ [FILE]: content(2 * MB) });
    expect(detect(after, settled)).toEqual([expect.objectContaining({ restoreRef: grown })]);
    expect(detect(after, settled, '--fail-closed')).toEqual([]);
  });

  it('con un push solo il risultato è quello di prima', () => {
    const base = push({ [FILE]: content(2 * MB) });
    const after = push({ [FILE]: content(50) });
    expect(detect(base, after)).toEqual([{ file: FILE, prevBytes: 2 * MB, newBytes: 50, shrinkPct: 100 }]);
  });
});

describe('ripristino respinto fino all\'ultimo tentativo', () => {
  it('apre lo stesso la issue e dice che il file non è stato ripristinato', () => {
    const base = push({ [FILE]: content(2 * MB) });
    const after = push({ [FILE]: content(50) });
    // Script veri, tranne il push (sempre respinto) e l'invio della issue.
    const real = ['scripts/ci/restore-data-integrity-files.mjs', 'scripts/ci/data-integrity-report.mjs'];
    for (const file of real) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      symlinkSync(join(ROOT, file), join(repo, file));
    }
    mkdirSync(join(repo, 'scripts/lib'), { recursive: true });
    writeFileSync(join(repo, 'scripts/lib/git-push-with-retry.sh'), 'echo "Failed to push after 40 attempts"; exit 1\n');
    writeFileSync(join(repo, 'scripts/lib/github-issue-creator.mjs'), 'import { writeFileSync } from "node:fs";\nwriteFileSync("issue.json", JSON.stringify(process.argv.slice(2)));\n');

    const env = { ...cleanEnv, BEFORE: base, AFTER: after, VIOLATIONS: JSON.stringify(detect(base, after)), RUN_URL: 'https://example.invalid/run' };
    const run = (name: string, extra: Record<string, string> = {}) => spawnSync('bash', ['-c', String(step(name).run).replaceAll('${{ github.workflow }}', 'Guard')], {
      cwd: repo, encoding: 'utf8', env: { ...env, ...extra },
    });

    const restore = run(RESTORE_STEP);
    expect(restore.stdout).toContain('Failed to push after 40 attempts');
    expect(restore.status).not.toBe(0);
    expect(existsSync(join(repo, 'issue.json'))).toBe(false);

    const openedIssue = (outcome: string) => {
      expect(run('Open the urgent issue', { RESTORE_OUTCOME: outcome }).status).toBe(0);
      const args = JSON.parse(readFileSync(join(repo, 'issue.json'), 'utf8')) as string[];
      return { title: args[args.indexOf('--title') + 1], body: args[args.indexOf('--description') + 1] };
    };
    expect(openedIssue('success').title).toBe('Data integrity: troncamento catastrofico auto-revertato');
    // `skipped` e `cancelled` (tetto del passo) non sono un ripristino.
    expect(openedIssue('cancelled').title).toBe('Data integrity: troncamento catastrofico NON ripristinato');
    const { title, body } = openedIssue('failure');
    expect(title).toBe('Data integrity: troncamento catastrofico NON ripristinato');
    expect(body).toContain('I file NON sono stati ripristinati');
    expect(body).toContain(FILE);
    expect(body).toContain(base);
  });

  it('il workflow apre la issue ed esce rosso anche dopo un ripristino fallito', () => {
    const steps = workflow.jobs.guard.steps;
    const at = (name: string) => steps.indexOf(step(name));
    expect(at('Resolve the last inspected commit')).toBeLessThan(at(DETECT_STEP));
    expect(at(RESTORE_STEP)).toBeLessThan(at('Open the urgent issue'));
    for (const name of ['Open the urgent issue', 'Fail the run (so the revert is visible)']) {
      expect(step(name).if).toMatch(/^always\(\) && steps\.detect\.outcome == 'success' && /);
    }
    expect(step('Open the urgent issue').env?.RESTORE_OUTCOME).toBe('${{ steps.restore.outcome }}');
    expect(step(DETECT_STEP).env?.BEFORE).toBe('${{ steps.baseline.outputs.before }}');
    expect(step(RESTORE_STEP).run).not.toContain('--max-attempts');
    // Il tetto del passo lascia al job il tempo di aprire la issue.
    const checkout = steps[0]['timeout-minutes'] ?? 0;
    expect(checkout + (step(RESTORE_STEP)['timeout-minutes'] ?? Infinity)).toBeLessThan(workflow.jobs.guard['timeout-minutes']);
    expect(workflow.permissions.actions).toBe('read');
  });

  it('il testo distingue ripristinato e non ripristinato e nomina il push giusto', () => {
    const violations = [{ file: FILE, prevBytes: 2 * MB, newBytes: 50, shrinkPct: 100, restoreRef: 'buono', culprit: 'colpevole' }];
    const restored = buildDataIntegrityReport({ violations, before: 'base', after: 'dopo', restored: true });
    expect(restored).not.toContain('NON');
    expect(restored).toContain('ultimo contenuto buono: `buono`');
    expect(restored).toContain('push da controllare: colpevole');
    expect(buildDataIntegrityReport({ violations, before: 'base', after: 'dopo', restored: false })).toContain('NON ripristinato');
  });
});
