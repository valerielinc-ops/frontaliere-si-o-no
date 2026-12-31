// @vitest-environment node
/**
 * #24237 — un ripristino fallito della guardia dei dati deve aprire la issue
 * lo stesso, e dire che il file è ancora rotto. Passi veri del workflow.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { buildDataIntegrityReport } from '../scripts/ci/data-integrity-report.mjs';
import { cleanEnv, content, createGuardDataRepo, DATA_FILE as FILE, MB, ROOT } from './helpers/guardDataRepo';

const RESTORE_STEP = 'Restore truncated files';
const ISSUE_STEP = 'Open the urgent issue';

type Step = { name?: string; id?: string; if?: string; run?: string; env?: Record<string, string>; 'timeout-minutes'?: number };
const workflow = YAML.parse(readFileSync(join(ROOT, '.github/workflows/guard-data-integrity.yml'), 'utf8')) as {
  jobs: { guard: { 'timeout-minutes': number; steps: Step[] } };
};
const step = (name: string) => {
  const found = workflow.jobs.guard.steps.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`Passo assente nel workflow: ${name}`);
  return found;
};

let repo: ReturnType<typeof createGuardDataRepo>;
beforeEach(() => { repo = createGuardDataRepo(); });
afterEach(() => repo.remove());

describe('ripristino respinto fino all\'ultimo tentativo', () => {
  it('apre lo stesso la issue e dice che il file non è stato ripristinato', () => {
    const base = repo.push({ [FILE]: content(2 * MB) });
    const after = repo.push({ [FILE]: content(50) });
    // Script veri, tranne il push (sempre respinto) e l'invio della issue.
    for (const file of ['scripts/ci/restore-data-integrity-files.mjs', 'scripts/ci/data-integrity-report.mjs']) {
      mkdirSync(dirname(join(repo.path, file)), { recursive: true });
      symlinkSync(join(ROOT, file), join(repo.path, file));
    }
    mkdirSync(join(repo.path, 'scripts/lib'), { recursive: true });
    writeFileSync(join(repo.path, 'scripts/lib/git-push-with-retry.sh'), 'echo "Failed to push after 40 attempts"; exit 1\n');
    writeFileSync(join(repo.path, 'scripts/lib/github-issue-creator.mjs'), 'import { writeFileSync } from "node:fs";\nwriteFileSync("issue.json", JSON.stringify(process.argv.slice(2)));\n');

    const env = { ...cleanEnv, BEFORE: base, AFTER: after, VIOLATIONS: JSON.stringify(repo.detect(base, after)), RUN_URL: 'https://example.invalid/run' };
    const run = (name: string, extra: Record<string, string> = {}) => spawnSync('bash', ['-c', String(step(name).run).replaceAll('${{ github.workflow }}', 'Guard')], {
      cwd: repo.path, encoding: 'utf8', env: { ...env, ...extra },
    });

    const restore = run(RESTORE_STEP);
    expect(restore.stdout).toContain('Failed to push after 40 attempts');
    expect(restore.status).not.toBe(0);
    expect(existsSync(join(repo.path, 'issue.json'))).toBe(false);

    const openedIssue = (outcome: string) => {
      expect(run(ISSUE_STEP, { RESTORE_OUTCOME: outcome }).status).toBe(0);
      const args = JSON.parse(readFileSync(join(repo.path, 'issue.json'), 'utf8')) as string[];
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
    expect(steps.indexOf(step(RESTORE_STEP))).toBeLessThan(steps.indexOf(step(ISSUE_STEP)));
    for (const name of [ISSUE_STEP, 'Fail the run (so the revert is visible)']) {
      expect(step(name).if).toMatch(/^always\(\) && steps\.detect\.outcome == 'success' && /);
    }
    expect(step(ISSUE_STEP).env?.RESTORE_OUTCOME).toBe('${{ steps.restore.outcome }}');
    expect(step(RESTORE_STEP).run).not.toContain('--max-attempts');
    // Anche coi tre passi lunghi al loro tetto restano almeno 10 minuti per
    // preparazione e confronto: il job non scade prima di aprire la issue.
    const caps = [steps[0], step(RESTORE_STEP), step(ISSUE_STEP)].map((capped) => capped['timeout-minutes'] ?? Infinity);
    expect(caps.reduce((sum, cap) => sum + cap, 10)).toBeLessThanOrEqual(workflow.jobs.guard['timeout-minutes']);
  });

  it('il testo distingue ripristinato e non ripristinato e nomina il push giusto', () => {
    const violations = [{ file: FILE, prevBytes: 2 * MB, newBytes: 50, shrinkPct: 100 }];
    const restored = buildDataIntegrityReport({ violations, before: 'base', after: 'dopo', restored: true });
    expect(restored).not.toContain('NON');
    expect(restored).toContain('ultimo contenuto buono: `base`');
    expect(restored).toContain('push da controllare: dopo');
    expect(buildDataIntegrityReport({ violations, before: 'base', after: 'dopo', restored: false })).toContain('NON ripristinato');

    const several = buildDataIntegrityReport({ violations: [{ ...violations[0], restoreRef: 'buono', culprit: 'colpevole' }], before: 'base', after: 'dopo', restored: true });
    expect(several).toContain('ultimo contenuto buono: `buono`');
    expect(several).toContain('push da controllare: colpevole');
  });
});
