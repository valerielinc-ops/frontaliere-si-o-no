// @vitest-environment node
/**
 * #24237 — la guardia dei dati quando main si muove in fretta: la base del
 * confronto è l'ultimo commit controllato davvero, così i push delle
 * esecuzioni annullate vengono controllati lo stesso.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { DETECT_STEP, MAX_ATTEMPTS, RESTORE_STEP, resolveGuardBaseline } from '../scripts/ci/resolve-guard-baseline.mjs';
import { cleanEnv, content, createGuardDataRepo, DATA_FILE as FILE, MB, ROOT } from './helpers/guardDataRepo';

type Run = { id: number; conclusion: string | null; head_sha: string; created_at?: string };
const CHECKED = { [DETECT_STEP]: 'success', [RESTORE_STEP]: 'skipped' };
const RESTORED = { [DETECT_STEP]: 'success', [RESTORE_STEP]: 'success' };
const NOT_RESTORED = { [DETECT_STEP]: 'success', [RESTORE_STEP]: 'failure' };
const NOT_CHECKED = { [DETECT_STEP]: 'failure', [RESTORE_STEP]: 'skipped' };
const NEVER_STARTED = { [DETECT_STEP]: 'skipped', [RESTORE_STEP]: 'skipped' };

describe('la base del confronto è l\'ultimo commit controllato davvero', () => {
  /** Le esecuzioni verdi hanno fatto il confronto, salvo indicazione in `steps`. */
  const baseline = (runs: Run[], steps: Record<number, Record<string, string>> = {}, ancestors = runs.map((run) => run.head_sha)) => resolveGuardBaseline({
    eventBefore: 'evento', after: 'dopo', runId: 99,
    listRuns: () => runs,
    stepConclusions: (id) => steps[Number(id)] ?? CHECKED,
    isAncestor: (sha) => ancestors.includes(sha),
  });
  const green = (id: number): Run => ({ id, conclusion: 'success', head_sha: `c${id}` });
  const red = (id: number): Run => ({ id, conclusion: 'failure', head_sha: `c${id}` });
  /** `count` esecuzioni rosse con lo stesso esito, dalla 9 in giù, e la verde 1. */
  const redsThenGreen = (count: number, outcome: Record<string, string>) => {
    const reds = Array.from({ length: count }, (_, n) => red(9 - n));
    return baseline([...reds, green(1)], Object.fromEntries(reds.map((run) => [run.id, outcome])));
  };

  it('salta le esecuzioni annullate, saltate, in corso e se stessa', () => {
    expect(baseline([
      { id: 99, conclusion: 'success', head_sha: 'dopo' },
      { id: 5, conclusion: 'cancelled', head_sha: 'c5' },
      { id: 4, conclusion: 'skipped', head_sha: 'c4' },
      { id: 3, conclusion: null, head_sha: 'c3' },
      green(2),
    ])).toMatchObject({ before: 'c2' });
  });

  it('non si fida di un\'esecuzione verde che non ha fatto il confronto', () => {
    expect(baseline([green(3), green(2), green(1)], { 3: {}, 2: NEVER_STARTED })).toMatchObject({ before: 'c1' });
  });

  it('sceglie la più recente per data, non per posizione nella risposta', () => {
    expect(baseline([
      { id: 1, conclusion: 'success', head_sha: 'vecchio', created_at: '2026-12-29T08:00:00Z' },
      { id: 2, conclusion: 'success', head_sha: 'recente', created_at: '2026-12-31T08:00:00Z' },
    ])).toMatchObject({ before: 'recente' });
  });

  it('non parte da un commit che non precede quello da controllare', () => {
    expect(baseline([green(5), green(4)], {}, ['c4'])).toMatchObject({ before: 'c4' });
  });

  it('un rosso vale solo se il confronto è stato fatto e il file ripristinato', () => {
    expect(redsThenGreen(1, RESTORED)).toMatchObject({ before: 'c9' });
    expect(redsThenGreen(1, NOT_RESTORED)).toMatchObject({ before: 'c1' });
    expect(redsThenGreen(1, NOT_CHECKED)).toMatchObject({ before: 'c1' });
  });

  it('dopo tre ripristini falliti va avanti: la issue urgente è già aperta', () => {
    expect(redsThenGreen(MAX_ATTEMPTS - 1, NOT_RESTORED)).toMatchObject({ before: 'c1' });
    expect(redsThenGreen(MAX_ATTEMPTS, NOT_RESTORED)).toMatchObject({ before: 'c9' });
  });

  it('dopo tre confronti falliti si ferma: quei push non li ha visti nessuno', () => {
    expect(redsThenGreen(MAX_ATTEMPTS - 1, NOT_CHECKED)).toMatchObject({ before: 'c1' });
    const blocked = redsThenGreen(MAX_ATTEMPTS, NOT_CHECKED);
    expect(blocked).toEqual({ blockedBy: [9, 8, 7].map((id) => expect.objectContaining({ id })) });
    // Rieseguita con successo l'ultima fallita, la guardia riprende da lì.
    expect(baseline([green(9), red(8), red(7), green(1)], { 8: NOT_CHECKED, 7: NOT_CHECKED })).toMatchObject({ before: 'c9' });
  });

  it('le esecuzioni ferme prima del confronto non contano come tentativi', () => {
    expect(redsThenGreen(MAX_ATTEMPTS + 2, NEVER_STARTED)).toMatchObject({ before: 'c1' });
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

describe('lo script del workflow', () => {
  let repo: ReturnType<typeof createGuardDataRepo> | undefined;
  afterEach(() => repo?.remove());

  /** Script vero con un `gh` finto che risponde coi file dati. */
  function run(shas: { runs: Run[]; steps: Record<number, Record<string, string>>; before: string; after: string }) {
    const bin = join(repo!.path, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'runs.json'), JSON.stringify({ workflow_runs: shas.runs }));
    for (const [id, steps] of Object.entries(shas.steps)) {
      writeFileSync(join(bin, `${id}.json`), JSON.stringify({ jobs: [{ steps: Object.entries(steps).map(([name, conclusion]) => ({ name, conclusion })) }] }));
    }
    writeFileSync(join(bin, 'gh'), `#!/bin/bash\ncase "$4" in */workflows/*) cat "${bin}/runs.json" ;; *) id="\${4#*/runs/}"; cat "${bin}/\${id%%/*}.json" ;; esac\n`);
    chmodSync(join(bin, 'gh'), 0o755);
    const output = join(repo!.path, 'uscita.txt');
    writeFileSync(output, '');
    const result = spawnSync(process.execPath, [join(ROOT, 'scripts/ci/resolve-guard-baseline.mjs')], {
      cwd: repo!.path, encoding: 'utf8',
      env: { ...cleanEnv, PATH: `${bin}:${process.env.PATH}`, GH_REPO: 'prova/prova', EVENT_BEFORE: shas.before, AFTER: shas.after, GITHUB_RUN_ID: '99', GITHUB_OUTPUT: output },
    });
    return { status: result.status, stderr: result.stderr, output: readFileSync(output, 'utf8') };
  }

  it('scrive la base, e dopo tre confronti falliti esce rosso senza scriverla', () => {
    repo = createGuardDataRepo();
    const shas = [1, 2, 3, 4, 5].map((n) => repo!.push({ [FILE]: content(100 + n) }));
    const runs = (conclusion: string) => [
      ...[4, 3, 2].map((n) => ({ id: n, conclusion, head_sha: shas[n - 1] })),
      { id: 1, conclusion: 'success', head_sha: shas[0] },
    ];
    const steps = (outcome: Record<string, string>) => ({ 1: CHECKED, 2: outcome, 3: outcome, 4: outcome });

    const checked = run({ runs: runs('success'), steps: steps(CHECKED), before: shas[3], after: shas[4] });
    expect(checked).toMatchObject({ status: 0, output: `before=${shas[3]}\n` });

    const blocked = run({ runs: runs('failure'), steps: steps(NOT_CHECKED), before: shas[3], after: shas[4] });
    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toBe('');
    expect(blocked.stderr).toContain('riesegui l\'esecuzione 4');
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
      stepConclusions: () => CHECKED,
      isAncestor: () => true,
    }) as { before: string };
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
