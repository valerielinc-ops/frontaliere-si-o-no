// @vitest-environment node
/**
 * Registro dei workflow ritirati (`scripts/ci/retired-workflows.json`).
 *
 * Il closer chiude solo su una run verde: un workflow ritirato non ne avrà mai più una e
 * la sua issue resta aperta per sempre. Il registro la chiude `not planned`, ma solo con
 * DUE prove insieme: la voce registrata e lo stato disattivato (o assente) letto dall'API.
 * Lo stato da solo non basta: `send-daily-brief.yml` è spento per scelta del proprietario,
 * non ritirato. Nel dubbio la issue resta aperta.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  decideRetiredWorkflowClose,
  readRetiredWorkflows,
  retiredWorkflowEntryForRun,
  retiredWorkflowNote,
  retiredWorkflowState,
} from '../scripts/ci/close-recovered-failure-issues.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLOSER = path.join(ROOT, 'scripts', 'ci', 'close-recovered-failure-issues.mjs');
const SCANNER = path.join(ROOT, 'scripts', 'ci', 'scan-unreported-failures.mjs');

type Entry = { name: string; path: string; reason: string; replacement: string; issueTitles: string[] };
type Workflow = { id?: number; name: string; path: string; state: string };

const REGISTRY = readRetiredWorkflows() as Entry[];
const LOOP_CLOCK = REGISTRY.find((e) => e.path.endsWith('/sync-loop-clock-to-corpus.yml'))!;
const CORPUS_RERENDER = REGISTRY.find((e) => e.path.endsWith('/rerender-article-corpus.yml'))!;
const DAILY_BRIEF = { name: 'Send Daily Brief Email', path: '.github/workflows/send-daily-brief.yml' };
const OTHER: Workflow = { id: 1, name: 'tests', path: '.github/workflows/tests.yml', state: 'active' };
const wf = (entry: { name: string; path: string }, state: string, id = 2): Workflow => ({ id, name: entry.name, path: entry.path, state });

describe('il registro', () => {
  it('ogni voce è completa e i titoli non si sovrappongono fra voci', () => {
    expect(REGISTRY.length).toBeGreaterThan(0);
    const titles = REGISTRY.flatMap((e) => e.issueTitles);
    expect(new Set(titles).size).toBe(titles.length);
    for (const entry of REGISTRY) {
      for (const field of ['name', 'path', 'reason', 'replacement'] as const) {
        expect(entry[field]?.trim(), `${entry.path}: ${field}`).toBeTruthy();
      }
      expect(entry.issueTitles).toEqual(expect.arrayContaining([
        `CI Failure: ${entry.name}`, `Workflow Failure: ${entry.name}`,
      ]));
    }
  });

  it('il nome coincide col `name:` del YAML, quando il file esiste ancora', () => {
    for (const entry of REGISTRY) {
      const file = path.join(ROOT, entry.path);
      if (!fs.existsSync(file)) continue;
      expect(/^name: (.+)$/m.exec(fs.readFileSync(file, 'utf8'))?.[1].trim(), entry.path).toBe(entry.name);
    }
  });

  it('un workflow spento senza sostituto verificato non è registrato', () => {
    const paths = REGISTRY.map((e) => e.path);
    for (const file of ['send-daily-brief.yml', 'rerender-article-hubs.yml', 'compact-article-shard-history.yml']) {
      expect(paths, file).not.toContain(`.github/workflows/${file}`);
    }
  });

  it('un file assente o malformato vale registro vuoto: non si chiude niente', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-registry-'));
    try {
      expect(readRetiredWorkflows(path.join(dir, 'manca.json'))).toEqual([]);
      const broken = path.join(dir, 'rotto.json');
      for (const content of ['{', '{}', '{"workflows":[{"name":"x","path":"y"}]}']) {
        fs.writeFileSync(broken, content);
        expect(readRetiredWorkflows(broken), content).toEqual([]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('retiredWorkflowState', () => {
  it.each(['disabled_manually', 'disabled_inactivity', 'deleted'])('%s → retired', (state) => {
    expect(retiredWorkflowState(LOOP_CLOCK, [OTHER, wf(LOOP_CLOCK, state)])).toBe('retired');
  });

  it('assente da un elenco letto → retired', () => {
    expect(retiredWorkflowState(LOOP_CLOCK, [OTHER])).toBe('retired');
  });

  it('attivo, anche solo sotto lo stesso nome in un altro file → active', () => {
    expect(retiredWorkflowState(LOOP_CLOCK, [wf(LOOP_CLOCK, 'active')])).toBe('active');
    const renamed = { ...wf(LOOP_CLOCK, 'active', 3), path: '.github/workflows/nuovo.yml' };
    expect(retiredWorkflowState(LOOP_CLOCK, [wf(LOOP_CLOCK, 'disabled_manually'), renamed])).toBe('active');
  });

  it('elenco illeggibile, vuoto o stato sconosciuto → unknown', () => {
    expect(retiredWorkflowState(LOOP_CLOCK, null)).toBe('unknown');
    expect(retiredWorkflowState(LOOP_CLOCK, [])).toBe('unknown');
    expect(retiredWorkflowState(LOOP_CLOCK, [wf(LOOP_CLOCK, 'boh')])).toBe('unknown');
  });
});

describe('decideRetiredWorkflowClose', () => {
  const decide = (title: string, workflows: Workflow[] | null, labels: string[] = []) => decideRetiredWorkflowClose({
    issue: { title, labels }, registry: REGISTRY, workflows,
  });
  const title = `CI Failure: ${LOOP_CLOCK.name}`;

  it('registrato + disattivato → close-not-planned', () => {
    expect(decide(title, [wf(LOOP_CLOCK, 'disabled_manually')])).toMatchObject({
      action: 'close-not-planned', reason: 'retired-workflow', entry: LOOP_CLOCK,
    });
  });

  it('registrato + attivo → keep; API illeggibile → keep; pin del proprietario → keep', () => {
    expect(decide(title, [wf(LOOP_CLOCK, 'active')])).toMatchObject({ action: 'keep', reason: 'retired-workflow-active' });
    expect(decide(title, null)).toMatchObject({ action: 'keep', reason: 'retired-workflow-state-unknown' });
    expect(decide(title, [wf(LOOP_CLOCK, 'disabled_manually')], ['keep-open'])).toMatchObject({ action: 'keep', reason: 'pinned' });
  });

  it('disattivato ma non registrato, o titolo solo simile → nessuna decisione', () => {
    expect(decide(`CI Failure: ${DAILY_BRIEF.name}`, [wf(DAILY_BRIEF, 'disabled_manually')])).toBeNull();
    expect(decide(`${title} Preview`, [wf(LOOP_CLOCK, 'disabled_manually')])).toBeNull();
    expect(decide('rerender-article-hubs (svizzera) failed', [OTHER])).toBeNull();
  });

  it('il commento dice motivo e sostituto', () => {
    const note = retiredWorkflowNote(LOOP_CLOCK);
    expect(note).toContain(LOOP_CLOCK.reason);
    expect(note).toContain(LOOP_CLOCK.replacement);
  });
});

describe('retiredWorkflowEntryForRun', () => {
  it('trova la voce per path o per nome, non per un altro workflow', () => {
    expect(retiredWorkflowEntryForRun({ path: LOOP_CLOCK.path }, REGISTRY)).toBe(LOOP_CLOCK);
    expect(retiredWorkflowEntryForRun({ name: LOOP_CLOCK.name }, REGISTRY)).toBe(LOOP_CLOCK);
    expect(retiredWorkflowEntryForRun(DAILY_BRIEF, REGISTRY)).toBeNull();
    expect(retiredWorkflowEntryForRun({ name: null, path: null }, REGISTRY)).toBeNull();
  });
});

// ── I due script veri, con un `gh` finto sul PATH ──────────────────────────────────────
describe('passata reale con gh finto', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-workflows-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'bin');
  const statePath = path.join(tmp, 'state.json');
  const callsPath = path.join(tmp, 'calls.jsonl');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify(args) + '\\n');
const state = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const tsv = (rows) => out(rows.map((r) => r.join('\\t')).join('\\n'));
const key = args.slice(0, 2).join(' ');
const api = args[0] === 'api' ? args[1] : '';
if (key === 'issue list') out(args.includes('open') ? state.issues.filter((i) => !state.closed.includes(i.number)) : []);
else if (key === 'issue close') {
  state.closed.push(Number(args[2]));
  fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(state));
} else if (key === 'issue view') out({ state: state.closed.includes(Number(args[2])) ? 'CLOSED' : 'OPEN', body: '', comments: [] });
else if (key === 'run list') out(state.runs.map((r) => ({
  databaseId: r.id, status: 'completed', conclusion: 'failure', createdAt: r.at, headBranch: 'main',
})));
else if (api.includes('/actions/workflows?')) {
  if (!state.workflows) process.exit(1);
  if (args.includes('--slurp')) out([{ total_count: state.total ?? state.workflows.length, workflows: state.workflows }]);
  else tsv(state.workflows.map((w) => [w.id, w.name, w.path, w.state, '2026-01-01T00:00:00Z']));
} else if (api.includes('/actions/runs?created=')) tsv(state.runs.map((r) => [
  r.id, r.workflowId, 'schedule', 'main', 'failure', r.at, r.at, 'https://github.com/o/r/actions/runs/' + r.id, r.path, 'abc',
]));
else if (/\\/jobs/.test(api)) out({ total_count: 0, jobs: [] });
else if (/\\/comments/.test(api) || api.includes('/issues?')) out([]);
else if (/\\/actions\\/workflows\\/\\d+\\/runs/.test(api)) out('');
else process.exit(1);
`, { mode: 0o755 });

  const issue = (number: number, title: string) => ({
    number, title, body: '', labels: [], createdAt: '2026-11-29T08:21:47Z', updatedAt: '2026-11-29T08:21:47Z',
  });
  type State = { issues: object[]; workflows: Workflow[] | null; total?: number; runs?: object[] };
  function pass(script: string, state: State, args: string[] = [], env: Record<string, string> = {}) {
    fs.writeFileSync(statePath, JSON.stringify({ closed: [], runs: [], ...state }));
    fs.rmSync(callsPath, { force: true });
    const base: Record<string, string | undefined> = { ...process.env };
    for (const name of Object.keys(base)) {
      if (/^(CLOSE_RECOVERED_|CRAWLER_RUN_|UNREPORTED_|GITHUB_STEP_SUMMARY|ENABLE_FAILURE_REPORT|CORPUS_)/.test(name)) delete base[name];
    }
    const result = spawnSync(process.execPath, [script, ...args], {
      env: { ...base, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_REPO: 'o/r', FAKE_STATE: statePath, FAKE_CALLS: callsPath, ...env },
      encoding: 'utf8',
    });
    const calls: string[][] = fs.readFileSync(callsPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    return {
      result,
      calls,
      closes: calls.filter((c) => c[0] === 'issue' && c[1] === 'close'),
      closed: JSON.parse(fs.readFileSync(statePath, 'utf8')).closed as number[],
    };
  }

  const issues = [
    issue(1, `CI Failure: ${LOOP_CLOCK.name}`),
    issue(2, 'rerender-article-corpus (svizzera) failed'),
    issue(3, `CI Failure: ${DAILY_BRIEF.name}`),
    issue(4, 'Una issue qualsiasi'),
  ];
  const disabled = [
    OTHER, wf(LOOP_CLOCK, 'disabled_manually', 2), wf(CORPUS_RERENDER, 'disabled_manually', 3),
    wf(DAILY_BRIEF, 'disabled_manually', 4),
  ];

  beforeEach(() => fs.rmSync(callsPath, { force: true }));

  it('chiude `not planned` le issue registrate e disattivate, con motivo e sostituto; le altre restano', () => {
    const { result, closes, closed } = pass(CLOSER, { issues, workflows: disabled });
    expect(result.status, result.stderr).toBe(0);
    expect(closed).toEqual([1, 2]);
    const args = closes[0];
    expect(args[args.indexOf('--reason') + 1]).toBe('not planned');
    expect(args[args.indexOf('--comment') + 1]).toContain(LOOP_CLOCK.replacement);
  });

  it('in --dry-run non scrive niente e registra il verdetto', () => {
    const out = path.join(tmp, 'verdicts.json');
    const { result, closed } = pass(CLOSER, { issues, workflows: disabled }, ['--dry-run', '--verdicts-out', out]);
    expect(result.status, result.stderr).toBe(0);
    expect(closed).toEqual([]);
    const verdicts = JSON.parse(fs.readFileSync(out, 'utf8'));
    expect(verdicts.filter((v: { reason: string }) => v.reason === 'retired-workflow').map((v: { number: number }) => v.number)).toEqual([1, 2]);
    expect(verdicts.find((v: { number: number }) => v.number === 3).action).toBe('keep');
  });

  it('ENABLE_FAILURE_REPORT=false → nessuna chiusura', () => {
    expect(pass(CLOSER, { issues, workflows: disabled }, [], { ENABLE_FAILURE_REPORT: 'false' }).closed).toEqual([]);
  });

  it('registrato ma attivo → non chiude e lo segnala', () => {
    const { result, closed } = pass(CLOSER, { issues, workflows: [wf(LOOP_CLOCK, 'active', 2), wf(CORPUS_RERENDER, 'active', 3)] });
    expect(result.status, result.stderr).toBe(0);
    expect(closed).toEqual([]);
    expect(`${result.stdout}${result.stderr}`).toMatch(new RegExp(`::warning::.*#1 .*${LOOP_CLOCK.path.replaceAll('.', '\\.')}`));
  });

  it('stato illeggibile o elenco troncato → non chiude', () => {
    expect(pass(CLOSER, { issues, workflows: null }).closed).toEqual([]);
    // Un elenco incompleto non prova che il workflow sia assente.
    expect(pass(CLOSER, { issues, workflows: [OTHER], total: 200 }).closed).toEqual([]);
  });

  it('senza issue registrate non spende la lettura dei workflow', () => {
    const { calls } = pass(CLOSER, { issues: [issues[2]], workflows: disabled });
    expect(calls.filter((c) => String(c[1]).includes('/actions/workflows?'))).toEqual([]);
  });

  describe('scan-unreported-failures', () => {
    const at = new Date(Date.now() - 3600_000).toISOString();
    const red = (id: number, workflowId: number, entry: { path: string }) => ({ id, workflowId, path: entry.path, at });
    const scan = (workflows: Workflow[], runs: object[]) => pass(SCANNER, { issues: [], workflows, runs }, ['--dry-run']);

    it('ignora la run rossa di un registrato disattivato, non quella di un disattivato fuori registro', () => {
      const { result } = scan(disabled, [red(10, 2, LOOP_CLOCK), red(11, 4, DAILY_BRIEF)]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain(`aprirebbe "CI Failure: ${LOOP_CLOCK.name}"`);
      expect(result.stdout).toContain(`aprirebbe "CI Failure: ${DAILY_BRIEF.name}"`);
    });

    it('un registrato tornato attivo resta segnalabile', () => {
      const { result } = scan([wf(LOOP_CLOCK, 'active', 2)], [red(10, 2, LOOP_CLOCK)]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`aprirebbe "CI Failure: ${LOOP_CLOCK.name}"`);
    });
  });
});
