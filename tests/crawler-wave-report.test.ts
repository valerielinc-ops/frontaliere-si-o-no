import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// `gh` finto: instrada per sotto-comando, cosi' un solo mock simula «nessuna issue aperta», «issue canonica aperta», ecc.
const execFileSync = vi.fn();
const bodyFiles = new Map<string, string>();
vi.mock('node:child_process', () => {
  const mock = {
    execFileSync: (...args: unknown[]) => {
      const a = args[1] as string[] | undefined;
      const i = a?.indexOf('--body-file') ?? -1;
      if (a && i >= 0 && a[i + 1]) bodyFiles.set(a[i + 1], fs.readFileSync(a[i + 1], 'utf8'));
      return execFileSync(...args);
    },
  };
  return { ...mock, default: mock };
});

const mod = await import('../scripts/ci/crawler-wave-report.mjs');
const { rewriteCloudRunRunUrls } = await import('../scripts/lib/github-issue-creator.mjs');

const ENV = {
  GH_TOKEN: 'x', GH_REPO: 'valerielinc-ops/frontaliere-si-o-no', CLOUD_RUN_EXECUTION: 'crawler-wave-abc12', CLOUD_RUN_TASK_INDEX: '2',
  WAVE_SITE_COMMIT: 'a'.repeat(40),
};
const quiet = () => {};

function ghCalls(): string[][] {
  return execFileSync.mock.calls.filter((c) => c[0] === 'gh').map((c) => {
    const args = [...(c[1] as string[])];
    const i = args.indexOf('--body-file');
    if (i >= 0) args.splice(i, 2, '--body', bodyFiles.get(args[i + 1]) ?? '');
    return args;
  });
}

async function run(result: any, opts: any = {}) {
  const created: any[] = [];
  const out = await mod.reportGroupOutcome({
    group: '03', result: { mode: 'commit', ...result }, mode: 'commit', env: ENV, log: quiet,
    create: async (r: any) => { created.push(r); return { number: 1, persisted: true }; }, ...opts,
  });
  return { out, created };
}

beforeEach(() => { execFileSync.mockReset(); bodyFiles.clear(); delete process.env.GH_REPO; });

describe('titolo e destinazione', () => {
  it('conserva il titolo storico del workflow di gruppo', () => {
    expect(mod.groupIssueTitle('3')).toBe('Workflow Failure: Crawler Group 03 (sparse cross-repo execution)');
    expect(() => mod.groupIssueTitle('26')).toThrow();
    expect(mod.SITE_ISSUE_REPOSITORY).toBe('valerielinc-ops/frontaliere-si-o-no');
  });
});

describe('ogni innesco di gruppo apre/commenta la issue canonica', () => {
  const cases: Array<[string, any, string, boolean]> = [
    ['shared-launcher', { ok: false, phase: 'shared-launcher', exitCode: 1 }, 'shared-setup', false],
    ['gap-check (exit 6)', { ok: false, phase: 'gap-check', exitCode: 6 }, 'runner-gap', true],
    ['before-commit', { ok: false, phase: 'before-commit', exitCode: 1 }, 'before-commit', false],
    ['commit 42 contesa', { ok: false, phase: 'commit', exitCode: 42 }, 'commit-contention', false],
    ['commit 44 lease', { ok: false, phase: 'commit', exitCode: 44 }, 'commit-contention', false],
    ['commit 143', { ok: false, phase: 'commit', exitCode: 143 }, 'commit-sigterm', false],
    ['commit 43', { ok: false, phase: 'commit', exitCode: 43 }, 'commit-failed', false],
    ['finalizer', { ok: false, phase: 'finalizer', exitCode: 1 }, 'finalizer-failed', true],
    ['ledger', { ok: false, phase: 'ledger', exitCode: 1 }, 'ledger-failed', false],
    ['stati mancanti', { ok: true, aggregate: { success_count: '28', failure_count: '0', missing_count: '2', systemic_count: '0' } }, 'missing-status', false],
    ['sistemici 143', { ok: true, aggregate: { success_count: '29', failure_count: '0', missing_count: '0', systemic_count: '2' } }, 'systemic-143', false],
    ['meta dei membri falliti', { ok: true, aggregate: { success_count: '15', failure_count: '15', missing_count: '0', systemic_count: '0' } }, 'majority-failed', false],
  ];
  for (const [name, result, code, immediate] of cases) {
    it(`${name} -> ${code}`, async () => {
      const { out, created } = await run(result);
      expect(out.reported).toBe(true);
      expect(created).toHaveLength(1);
      const r = created[0];
      expect(r.title).toBe('Workflow Failure: Crawler Group 03 (sparse cross-repo execution)');
      expect(r.labels).toEqual(['Bug']);
      expect(r.priority).toBe(2);
      expect(r.workflow).toBe('Crawler Group 03 (sparse cross-repo execution)');
      expect(r.consecutiveGate).toBe(immediate ? -1 : 3);
      expect(r.description).toContain(`\`${code}\``);
      expect(r.description).toContain('crawler-wave-abc12');
    });
  }

  it('una minoranza di membri falliti NON apre l\'issue di gruppo (ci sono quelle per membro)', async () => {
    const { out, created } = await run({ ok: true, aggregate: { success_count: '28', failure_count: '2', missing_count: '0', systemic_count: '0' } });
    expect(out).toMatchObject({ reported: false, reason: 'no-group-fault' });
    expect(created).toHaveLength(0);
  });

  it('un gruppo consegnato e sano non segnala niente', async () => {
    const { out } = await run({ ok: true, aggregate: { success_count: '31', failure_count: '0', missing_count: '0', systemic_count: '0' } });
    expect(out.reason).toBe('no-group-fault');
  });
});

describe('ledger valid:false', () => {
  const dirWith = (manifest: object) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cwr-'));
    fs.mkdirSync(path.join(d, 'crawler-generation'));
    fs.writeFileSync(path.join(d, 'crawler-generation', 'crawler-group-03-terminal.json'), JSON.stringify(manifest));
    return d;
  };
  it('wait_failed da solo e\' accettato (published_partial): nessuna issue', async () => {
    const stateDir = dirWith({ valid: false, reasons: ['wait_failed'] });
    const { out } = await run({ ok: true }, { stateDir });
    expect(out.reason).toBe('no-group-fault');
  });
  it('un motivo diverso apre l\'issue, senza gate, e lo elenca', async () => {
    const stateDir = dirWith({ valid: false, reasons: ['wait_failed', 'receipt_missing', 'slice_hash_mismatch'] });
    const { out, created } = await run({ ok: true }, { stateDir });
    expect(out.reported).toBe(true);
    expect(created[0].consecutiveGate).toBe(-1);
    expect(created[0].description).toContain('receipt_missing, slice_hash_mismatch');
  });
  it('valid:true non segnala', async () => {
    const stateDir = dirWith({ valid: true, reasons: [] });
    expect((await run({ ok: true }, { stateDir })).out.reason).toBe('no-group-fault');
  });
});

describe('rilancio mirato (CRAWLER_RUNNER_ONLY_MEMBERS)', () => {
  const TARGETED = { ...ENV, CRAWLER_RUNNER_ONLY_MEMBERS: 'bcge,citta-di-locarno' };
  const agg = (success: number, failed: number, missing = 0, systemic = 0) => ({
    success_count: String(success), failure_count: String(failed), missing_count: String(missing), systemic_count: String(systemic),
  });
  // `exits`: uscita del crawl per membro (`<id>.crawl-exit`); `receipts`: membri con ricevuta nel manifest terminale.
  const stateWith = (exits: Record<string, number | null>, receipts: string[], reasons = ['receipt_missing', 'wait_failed']) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cwr-'));
    const group = path.join(d, 'crawler-generation', 'group-03');
    fs.mkdirSync(group, { recursive: true });
    for (const [id, exit] of Object.entries(exits)) if (exit !== null) fs.writeFileSync(path.join(group, `${id}.crawl-exit`), `${exit}\n`);
    fs.writeFileSync(path.join(d, 'crawler-generation', 'crawler-group-03-terminal.json'), JSON.stringify({
      valid: false, reasons, expectedCrawlerIds: Object.keys(exits), receiptEvidence: receipts.map((crawlerId) => ({ crawlerId })),
    }));
    return d;
  };

  it.each([
    ['1 su 1 (crawler-wave-fhtw8)', { bcge: 1 }, [], agg(0, 1)],
    ['1 su 2 (crawler-wave-mfc4j)', { bcge: 1, 'citta-di-locarno': 0 }, ['citta-di-locarno'], agg(1, 1)],
  ])('un solo membro fallito, %s: nessun guasto di gruppo', async (_name, exits, receipts, aggregate) => {
    const { out, created } = await run({ ok: true, aggregate }, { env: TARGETED, stateDir: stateWith(exits, receipts) });
    expect(out).toMatchObject({ reported: false, reason: 'no-group-fault' });
    expect(created).toHaveLength(0);
  });

  it.each([
    ['di un membro riuscito', { bcge: 1, 'citta-di-locarno': 0 }],
    ['di un membro senza esito del crawl', { bcge: 1, 'citta-di-locarno': null }],
    ['di un membro interrotto da SIGTERM', { bcge: 1, 'citta-di-locarno': 143 }],
  ])('la ricevuta mancante %s resta un guasto', async (_name, exits) => {
    const { out, created } = await run({ ok: true, aggregate: agg(1, 1) }, { env: TARGETED, stateDir: stateWith(exits, []) });
    expect(out.reported).toBe(true);
    expect(created[0].consecutiveGate).toBe(-1);
    expect(created[0].description).toContain('motivi non accettati: receipt_missing');
    expect(created[0].description).not.toContain('majority-failed');
  });

  it('gli altri motivi del ledger restano un guasto e receipt_missing spiegato non li accompagna', async () => {
    const stateDir = stateWith({ bcge: 1 }, [], ['receipt_missing', 'remote_fetch_failed', 'wait_failed']);
    const { created } = await run({ ok: true, aggregate: agg(0, 1) }, { env: TARGETED, stateDir });
    expect(created[0].description).toContain('motivi non accettati: remote_fetch_failed');
  });

  it('un manifest senza elenco dei membri non spiega niente: receipt_missing resta un guasto', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cwr-'));
    fs.mkdirSync(path.join(d, 'crawler-generation'));
    fs.writeFileSync(path.join(d, 'crawler-generation', 'crawler-group-03-terminal.json'), JSON.stringify({ valid: false, reasons: ['receipt_missing', 'wait_failed'] }));
    expect((await run({ ok: true }, { env: TARGETED, stateDir: d })).out.reported).toBe(true);
  });

  it.each([['stati mancanti', agg(0, 2, 1), 'missing-status'], ['esiti sistemici', agg(0, 2, 0, 1), 'systemic-143']])(
    'con %s la maggioranza fallita resta segnalata', async (_name, aggregate, code) => {
      const { created } = await run({ ok: true, aggregate }, { env: TARGETED });
      expect(created[0].description).toContain(`\`${code}\``);
      expect(created[0].description).toContain('`majority-failed`');
    });

  it('un guasto di consegna resta segnalato', async () => {
    const { created } = await run({ ok: false, phase: 'commit', exitCode: 43, aggregate: agg(0, 1) }, { env: TARGETED });
    expect(created[0].description).toContain('`commit-failed`');
    expect(created[0].description).not.toContain('`majority-failed`');
  });

  it.each([['assente', ENV], ['vuota', { ...ENV, CRAWLER_RUNNER_ONLY_MEMBERS: ' ' }]])(
    'ondata completa (variabile %s): stessi dati, guasto di gruppo come prima', async (_name, env) => {
      const stateDir = stateWith({ bcge: 1, 'citta-di-locarno': 0 }, ['citta-di-locarno']);
      const { created } = await run({ ok: true, aggregate: agg(1, 1) }, { env, stateDir });
      expect(created[0].consecutiveGate).toBe(-1);
      expect(created[0].description).toContain('motivi non accettati: receipt_missing');
      expect(created[0].description).toContain('`majority-failed`');
    });
});

describe('lacune dello sparse', () => {
  it('il corpo elenca i path di gaps-NN.json', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cwr-'));
    fs.writeFileSync(path.join(d, 'gaps-03.json'), JSON.stringify({ gaps: [{ kind: 'file', path: 'data/x.json' }, 'dir scripts/y'] }));
    const { created } = await run({ ok: false, phase: 'gap-check', exitCode: 6 }, { stateDir: d });
    expect(created[0].description).toContain('file data/x.json');
    expect(created[0].description).toContain('dir scripts/y');
    expect(created[0].description).toContain('2 path mancanti');
  });
});

describe('shadow, dry-run e fail-open', () => {
  it('in shadow non si apre nulla e non si chiama il creatore', async () => {
    const create = vi.fn();
    const out = await mod.reportGroupOutcome({ group: '03', result: { ok: false, phase: 'commit', exitCode: 1 }, mode: 'shadow', env: ENV, create, log: quiet });
    expect(out).toMatchObject({ reported: false, reason: 'shadow-mode' });
    expect(create).not.toHaveBeenCalled();
  });
  it('--dry-run stampa repo, titolo, label e corpo senza chiamare l\'API', async () => {
    const create = vi.fn();
    const lines: string[] = [];
    const out = await mod.reportGroupOutcome({ group: '03', result: { ok: false, phase: 'gap-check', exitCode: 6 }, mode: 'commit', env: ENV, dryRun: true, create, log: (l: string) => lines.push(l) });
    expect(out.reason).toBe('dry-run');
    expect(create).not.toHaveBeenCalled();
    const text = lines.join('\n');
    expect(text).toContain('valerielinc-ops/frontaliere-si-o-no');
    expect(text).toContain('Workflow Failure: Crawler Group 03');
    expect(text).toContain('priority:2 Bug');
    expect(execFileSync).not.toHaveBeenCalled();
  });
  it('senza token non apre nulla; con repo diverso non apre nulla', async () => {
    const create = vi.fn();
    const base = { group: '03', result: { ok: false, phase: 'commit', exitCode: 1 }, mode: 'commit', create, log: quiet };
    expect((await mod.reportGroupOutcome({ ...base, env: {} })).reason).toBe('no-token');
    expect((await mod.reportGroupOutcome({ ...base, env: { ...ENV, GH_REPO: 'consolatoliechtenstein-art/frontaliere-articles' } })).reason).toBe('wrong-repo');
    expect(create).not.toHaveBeenCalled();
  });
  it('ENABLE_FAILURE_REPORT=false spegne tutto', async () => {
    const create = vi.fn();
    const out = await mod.reportGroupOutcome({ group: '03', result: { ok: false, phase: 'commit', exitCode: 1 }, mode: 'commit', env: { ...ENV, ENABLE_FAILURE_REPORT: 'false' }, create, log: quiet });
    expect(out.reason).toBe('disabled');
  });
  it('un errore del creatore non propaga (fail-open)', async () => {
    const out = await mod.reportGroupOutcome({ group: '03', result: { ok: false, phase: 'commit', exitCode: 1 }, mode: 'commit', env: ENV, create: async () => { throw new Error('boom'); }, log: quiet });
    expect(out).toMatchObject({ reported: false, reason: 'error' });
  });
});

describe('dedup col creatore reale (gh finto)', () => {
  it('gap-check con issue canonica aperta: commento 🔁, nessuna issue nuova', async () => {
    const title = 'Workflow Failure: Crawler Group 03 (sparse cross-repo execution)';
    execFileSync.mockImplementation((_c: string, args: string[]) => {
      if (args[0] === 'issue' && args[1] === 'list') {
        return JSON.stringify([{ number: 77, title, state: 'OPEN', url: 'https://github.com/o/r/issues/77', labels: [] }]);
      }
      return '';
    });
    process.env.GH_REPO = ENV.GH_REPO;
    const out = await mod.reportGroupOutcome({ group: '03', result: { ok: false, phase: 'gap-check', exitCode: 6 }, mode: 'commit', env: ENV, log: quiet });
    expect(out.reported).toBe(true);
    const calls = ghCalls();
    expect(calls.filter((a) => a[0] === 'issue' && a[1] === 'create')).toHaveLength(0);
    const comment = calls.find((a) => a[0] === 'issue' && a[1] === 'comment');
    expect(comment?.[2]).toBe('77');
    expect(comment?.[comment.indexOf('--body') + 1]).toContain('🔁');
  });
  it('commit 42 alla prima occorrenza: gate -> ledger, nessuna issue di gruppo', async () => {
    execFileSync.mockImplementation((_c: string, args: string[]) => {
      if (args[0] === 'issue' && args[1] === 'list') return '[]';
      if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/o/r/issues/42';
      return '';
    });
    process.env.GH_REPO = ENV.GH_REPO;
    await mod.reportGroupOutcome({ group: '03', result: { ok: false, phase: 'commit', exitCode: 42 }, mode: 'commit', env: ENV, log: quiet });
    const creates = ghCalls().filter((a) => a[0] === 'issue' && a[1] === 'create');
    expect(creates).toHaveLength(1);
    expect(creates[0][creates[0].indexOf('--title') + 1]).toBe('Crawler transient failures (rolling ledger)');
  });
});

describe('link di esecuzione', () => {
  it('riscrive il finto link github.com/cloud-run:... nella console, con l\'id d\'ondata', () => {
    const text = rewriteCloudRunRunUrls('**Run:** https://github.com/cloud-run:frontaliere-ticino/crawler-wave/actions/runs/178123456789012345 ok');
    expect(text).toContain('https://console.cloud.google.com/run/jobs/details/europe-west6/crawler-wave/executions?project=frontaliere-ticino');
    expect(text).toContain('ondata 178123456789012345');
    expect(text).not.toContain('github.com/cloud-run');
    expect(rewriteCloudRunRunUrls('https://github.com/o/r/actions/runs/1')).toBe('https://github.com/o/r/actions/runs/1');
  });
});

describe('link delle issue quando l\'ondata gira sulla VM spot', () => {
  const VM_ENV = { ...ENV, CRAWLER_WAVE_RUNTIME: 'vm', CRAWLER_VM_INSTANCE: 'crawler-vm', CRAWLER_VM_ZONE: 'europe-west6-a', CLOUD_RUN_EXECUTION: 'crawler-wave-hu1zn' };
  const faults = [{ code: 'missing-status', immediate: false, summary: 'x' }];

  it('il corpo del gruppo punta alla pagina della VM e ai log dell\'ondata, non alla console Cloud Run', () => {
    const report = mod.buildGroupReport({ group: '07', result: { phase: 'aggregato', exitCode: 1 }, faults, env: VM_ENV });
    expect(report.description).toContain('https://console.cloud.google.com/compute/instancesDetail/zones/europe-west6-a/instances/crawler-vm?project=frontaliere-ticino');
    expect(report.description).toContain('gs://frontaliere-ticino-crawler/vm/waves/crawler-wave-hu1zn/logs/');
    expect(report.description).toContain('sulla VM spot');
    expect(report.description).not.toContain('console.cloud.google.com/run/');
  });

  it('senza le variabili della VM il link resta quello della console Cloud Run (nessuna regressione)', () => {
    const report = mod.buildGroupReport({ group: '07', result: { phase: 'aggregato', exitCode: 1 }, faults, env: ENV });
    expect(report.description).toContain('console.cloud.google.com/run/jobs/executions/details/europe-west6/crawler-wave-abc12/tasks');
    expect(report.description).toContain('sul Cloud Run Job');
  });

  it('il link Run: dei membri (rewriteCloudRunRunUrls) segue lo stesso criterio', () => {
    const text = 'Run: https://github.com/cloud-run:frontaliere-ticino/crawler-wave/actions/runs/179734388629955731';
    expect(rewriteCloudRunRunUrls(text, VM_ENV)).toContain('instancesDetail/zones/europe-west6-a/instances/crawler-vm');
    expect(rewriteCloudRunRunUrls(text, VM_ENV)).toContain('crawler-wave-hu1zn');
    expect(rewriteCloudRunRunUrls(text, {})).toContain('console.cloud.google.com/run/jobs/details/europe-west6/crawler-wave/executions');
  });

  it('valori strani nelle variabili non finiscono nell\'URL', () => {
    const loc = mod.buildGroupReport({ group: '07', result: {}, faults, env: { ...VM_ENV, CRAWLER_VM_ZONE: 'x/../y?z', CRAWLER_VM_INSTANCE: 'A b' } });
    expect(loc.description).toContain('zones/europe-west6-a/instances/crawler-vm');
  });
});
