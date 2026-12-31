// @vitest-environment node
/**
 * #24237 — la guardia dei dati quando main si muove in fretta: la base del
 * confronto è l'ultimo commit controllato davvero, così i push delle
 * esecuzioni annullate vengono controllati lo stesso.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { DETECT_STEP, MAX_UNFINISHED_RUNS, RESTORE_STEP, resolveGuardBaseline } from '../scripts/ci/resolve-guard-baseline.mjs';
import { content, createGuardDataRepo, DATA_FILE as FILE, MB, ROOT } from './helpers/guardDataRepo';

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

  it.each([
    ['ripristini falliti', { [DETECT_STEP]: 'success', [RESTORE_STEP]: 'failure' }],
    ['confronti fermati dal tetto', { [DETECT_STEP]: 'failure', [RESTORE_STEP]: 'skipped' }],
  ])('dopo tre %s va avanti, e lo segnala, invece di ritentare per sempre', (_, outcome) => {
    const runs = Array.from({ length: MAX_UNFINISHED_RUNS }, (__, n) => ({ id: 9 - n, conclusion: 'failure', head_sha: `c${9 - n}` }));
    const steps = Object.fromEntries(runs.map((run) => [run.id, outcome]));
    const older = { id: 1, conclusion: 'success', head_sha: 'c1' };
    expect(baseline([...runs, older], steps)).toMatchObject({ before: 'c9', gaveUp: true });
    expect(baseline([...runs.slice(1), older], steps)).toEqual({ before: 'c1', source: expect.any(String) });
  });

  it('le esecuzioni fallite prima del confronto non fanno perdere i push', () => {
    const runs = Array.from({ length: MAX_UNFINISHED_RUNS + 2 }, (_, n) => ({ id: 9 - n, conclusion: 'failure', head_sha: `c${9 - n}` }));
    const steps = Object.fromEntries(runs.map((run) => [run.id, { [DETECT_STEP]: 'skipped', [RESTORE_STEP]: 'skipped' }]));
    expect(baseline([...runs, { id: 1, conclusion: 'success', head_sha: 'c1' }], steps).before).toBe('c1');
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

describe('dal push annullato alla violazione', () => {
  let repo: ReturnType<typeof createGuardDataRepo> | undefined;
  afterEach(() => repo?.remove());

  it('segnala il troncamento di un push la cui esecuzione è stata annullata', () => {
    repo = createGuardDataRepo();
    const inspected = repo.push({ [FILE]: content(2 * MB) }, 'controllato');
    const truncated = repo.push({ [FILE]: content(50) }, 'tronca, run annullata');
    const after = repo.push({ 'data/altro.json': content(80) }, 'terzo push');
    // Il confronto di prima, col solo push che ha avviato la run, non vede niente.
    expect(repo.detect(truncated, after)).toEqual([]);

    const { before } = resolveGuardBaseline({
      eventBefore: truncated, after, runId: 3,
      listRuns: () => [
        { id: 2, conclusion: 'cancelled', head_sha: truncated },
        { id: 1, conclusion: 'success', head_sha: inspected },
      ],
      stepConclusions: () => ({}),
      isAncestor: () => true,
    });
    expect(repo.detect(before, after)).toEqual([expect.objectContaining({ file: FILE, newBytes: 50, culprit: truncated })]);
  });

  it('il workflow sceglie la base prima del confronto e la usa in tutti i passi', () => {
    const workflow = YAML.parse(readFileSync(join(ROOT, '.github/workflows/guard-data-integrity.yml'), 'utf8')) as {
      permissions: Record<string, string>;
      jobs: { guard: { steps: Array<{ name?: string; id?: string; env?: Record<string, string> }> } };
    };
    const steps = workflow.jobs.guard.steps;
    const names = steps.map((step) => step.name);
    expect(steps.find((step) => step.id === 'baseline')?.name).toBe('Resolve the last inspected commit');
    expect(names.indexOf('Resolve the last inspected commit')).toBeLessThan(names.indexOf(DETECT_STEP));
    for (const name of [DETECT_STEP, RESTORE_STEP, 'Open the urgent issue']) {
      expect(steps.find((step) => step.name === name)?.env?.BEFORE).toBe('${{ steps.baseline.outputs.before }}');
    }
    expect(workflow.permissions.actions).toBe('read');
  });
});
