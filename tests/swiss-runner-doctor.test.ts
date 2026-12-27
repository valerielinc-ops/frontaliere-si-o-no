// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  BLOCK_ISSUE_AFTER_MS,
  BLOCK_ISSUE_REPEAT_MS,
  CHECK_ORDER,
  CODE_MAX_AGE_MS,
  DISK_BLOCK_BYTES,
  DISK_WARN_BYTES,
  DOCTOR_SUMMARY_EVERY_MS,
  LOGIN_DEAD_AFTER_MS,
  LOGIN_RENEW_AFTER_MS,
  SIGNAL_BLOCK_MS,
  blockIssueBody,
  buildContext,
  formatDoctorReport,
  heartbeatDoctor,
  heartbeatSummary,
  main,
  runDoctor,
  doctorJson,
} from '../scripts/dev/swiss-runner-doctor.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = resolve(ROOT, 'scripts/dev/install-swiss-runner.sh');
const now = Date.UTC(2026, 11, 17, 9, 0, 0);
const dirs: string[] = [];
const tmp = () => { const dir = mkdtempSync(join(tmpdir(), 'swiss-doctor-')); dirs.push(dir); return dir; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const ctx = { site: '/fixture/site', home: '/fixture/home', label: 'ch.fixture.runner', nowMs: now,
  installScript: '/fixture/site/scripts/dev/install-swiss-runner.sh', saFile: '/fixture/home/sa.json',
  logFile: '/fixture/home/logs/swiss-runner.log', plist: '/fixture/home/plist', stateDir: '/fixture/home/state' };

// Healthy facts for every check; a test overrides the one it is about.
const healthy: Record<string, any> = {
  service: { loaded: true, plistExists: true, state: 'waiting', lastExit: 0 },
  code: { branch: 'main', head: 'abcdef123456', originKnown: true, behind: 0, headCommittedAt: now - 3_600_000, dirtyCode: 0 },
  codex_login: { exists: true, parsed: true, hasRefreshToken: true, hasApiKey: false, lastRefreshMs: now - 86_400_000 },
  service_account: { exists: true, readable: true, valid: true },
  remote_config: { ok: true },
  egress: { country: 'CH' },
  chrome: { kind: 'system', runs: true },
  fonts: { missing: [], total: 2 },
  disk: { freeBytes: 40 * 1024 ** 3 },
  signal: { runnerIdKnown: true, at: now - 60_000 },
};
const probesWith = (overrides: Record<string, any> = {}) => Object.fromEntries(
  CHECK_ORDER.map((id) => [id, async () => (id in overrides ? (typeof overrides[id] === 'function' ? overrides[id]() : overrides[id]) : healthy[id])]),
);
const check = (result: any, id: string) => result.checks.find((entry: any) => entry.id === id);

describe('doctor: one probe per block', () => {
  it('a healthy Mac has no blocker and exit 0', async () => {
    const result = await runDoctor({ probes: probesWith(), ctx });
    expect(result.ok).toBe(true);
    expect(result.firstBlock).toBeNull();
    expect(result.checks.map((entry: any) => entry.id)).toEqual([...CHECK_ORDER]);
    expect(result.checks.every((entry: any) => entry.status === 'ok')).toBe(true);
  });

  const blockers: Array<[string, Record<string, any>, RegExp]> = [
    ['service', { loaded: false, plistExists: false }, /non è installato/],
    ['service', { loaded: false, plistExists: true }, /non è caricato/],
    ['code', { ...healthy.code, dirtyCode: 3 }, /3 file di codice modificati/],
    ['code', { ...healthy.code, behind: 4, headCommittedAt: now - CODE_MAX_AGE_MS - 3_600_000 }, /indietro di 4 commit.*fermo/],
    ['codex_login', { exists: false }, /assente/],
    ['codex_login', { exists: true, parsed: false }, /illeggibile/],
    ['codex_login', { exists: true, parsed: true, hasRefreshToken: false, hasApiKey: false }, /senza credenziali/],
    ['codex_login', { ...healthy.codex_login, lastRefreshMs: now - LOGIN_DEAD_AFTER_MS - 86_400_000 }, /probabilmente scaduto/],
    ['service_account', { exists: false }, /assente/],
    ['service_account', { exists: true, readable: false }, /non leggibile/],
    ['service_account', { exists: true, readable: true, valid: false }, /non valido/],
    ['remote_config', { ok: false, code: 'timeout' }, /non raggiungibile \(timeout\)/],
    ['egress', { country: 'IT' }, /uscita di rete in IT, serve CH/],
    ['egress', { country: null }, /non determinabile/],
    ['chrome', { kind: null }, /né Chromium.*né Google Chrome/],
    ['chrome', { kind: 'system', runs: false }, /non parte/],
    ['fonts', { missing: ['functions/assets/fonts/SourceSans3-Bold.ttf'], total: 2 }, /1 font su 2 mancanti/],
    ['disk', { freeBytes: DISK_BLOCK_BYTES - 1 }, /quasi finito/],
    ['signal', { runnerIdKnown: true, at: now - SIGNAL_BLOCK_MS - 60_000 }, /ultimo segnale 11 min fa/],
    ['signal', { runnerIdKnown: true, at: null }, /nessun segnale/],
  ];
  it.each(blockers)('%s: %j is a blocco with its own line and a fix', async (id, facts, summary) => {
    const result = await runDoctor({ probes: probesWith({ [id]: facts }), ctx });
    const entry = check(result, id);
    expect(entry.status).toBe('blocco');
    expect(entry.summary).toMatch(summary);
    expect(entry.fix).toBeTruthy();
    expect(result.ok).toBe(false);
    expect(result.firstBlock).toMatchObject({ id, summary: entry.summary });
  });

  const warnings: Array<[string, Record<string, any>, RegExp]> = [
    ['service', { ...healthy.service, lastExit: 1 }, /codice 1/],
    ['code', { ...healthy.code, branch: 'feature' }, /ramo/],
    ['code', { ...healthy.code, originKnown: false }, /origin\/main non noto/],
    ['code', { ...healthy.code, behind: 2 }, /indietro di 2 commit/],
    ['codex_login', { ...healthy.codex_login, lastRefreshMs: now - LOGIN_RENEW_AFTER_MS - 86_400_000 }, /si rinnova/],
    ['codex_login', { ...healthy.codex_login, lastRefreshMs: null }, /scadenza non verificabile/],
    ['disk', { freeBytes: DISK_WARN_BYTES - 1 }, /poco spazio/],
    ['signal', { runnerIdKnown: true, at: now - 6 * 60_000 }, /6 min fa/],
    ['signal', { runnerIdKnown: false }, /mai girato/],
  ];
  it.each(warnings)('%s: %j is an avviso, not a blocker', async (id, facts, summary) => {
    const result = await runDoctor({ probes: probesWith({ [id]: facts }), ctx });
    expect(check(result, id)).toMatchObject({ status: 'avviso' });
    expect(check(result, id).summary).toMatch(summary);
    expect(result.ok).toBe(true);
    expect(result.firstBlock).toBeNull();
  });

  it('a login with an API key and no refresh token is fine', async () => {
    const result = await runDoctor({ probes: probesWith({ codex_login: { exists: true, parsed: true, hasApiKey: true, hasRefreshToken: false } }), ctx });
    expect(check(result, 'codex_login').status).toBe('ok');
  });
});

describe('doctor: priority and robustness', () => {
  it('names first the most upstream blocker, whatever the order they finish in', async () => {
    const slow = async () => { await new Promise((done) => setTimeout(done, 20)); return { loaded: false, plistExists: false }; };
    const result = await runDoctor({
      probes: probesWith({ service: slow, codex_login: { exists: false }, egress: { country: 'IT' }, disk: { freeBytes: 1 } }),
      ctx,
    });
    expect(result.checks.filter((entry: any) => entry.status === 'blocco').map((entry: any) => entry.id)).toEqual(['service', 'codex_login', 'egress', 'disk']);
    expect(result.firstBlock?.id).toBe('service');
    expect(formatDoctorReport(result).split('\n')[0]).toMatch(/^Primo blocco: service — /);

    const withoutService = await runDoctor({ probes: probesWith({ codex_login: { exists: false }, egress: { country: 'IT' } }), ctx });
    expect(withoutService.firstBlock?.id).toBe('codex_login');
  });

  it('a probe that throws, or never answers, is an avviso, never a crash nor a blocker', async () => {
    const result = await runDoctor({
      probes: probesWith({
        chrome: () => { throw Object.assign(new Error('boom /secret/path'), { code: 'EBOOM' }); },
        egress: () => new Promise(() => {}),
      }),
      ctx,
      timeoutMs: 30,
    });
    expect(check(result, 'chrome')).toEqual({ id: 'chrome', status: 'avviso', summary: 'controllo non riuscito (EBOOM)' });
    expect(check(result, 'egress')).toEqual({ id: 'egress', status: 'avviso', summary: 'controllo non riuscito (timeout)' });
    expect(result.ok).toBe(true);
  });

  it('an evaluator that cannot read the facts is an avviso too', async () => {
    const result = await runDoctor({ probes: probesWith({ fonts: null }), ctx });
    expect(check(result, 'fonts').status).toBe('avviso');
  });

  it('does not try Remote Config nor the signal behind a blocked service account', async () => {
    const remoteConfig = vi.fn(async () => ({ ok: true }));
    const signal = vi.fn(async () => healthy.signal);
    const result = await runDoctor({ probes: probesWith({ service_account: { exists: false }, remote_config: remoteConfig, signal }), ctx });
    expect(remoteConfig).not.toHaveBeenCalled();
    expect(signal).not.toHaveBeenCalled();
    expect(check(result, 'remote_config').status).toBe('avviso');
    expect(result.firstBlock?.id).toBe('service_account');
  });

  it('leaves out a skipped check altogether', async () => {
    const signal = vi.fn(async () => healthy.signal);
    const result = await runDoctor({ probes: probesWith({ signal }), ctx, skip: ['signal'] });
    expect(signal).not.toHaveBeenCalled();
    expect(result.checks.map((entry: any) => entry.id)).not.toContain('signal');
  });
});

describe('doctor: output', () => {
  it('--json carries the blocker first, every check and the exit code 1; no blocker is exit 0', async () => {
    const out: string[] = [];
    const code = await main(['--json'], { write: (text: string) => out.push(text), probes: probesWith({ egress: { country: 'DE' } }), env: { SWISS_RUNNER_SITE: '/fixture/site', HOME: '/fixture/home' } });
    expect(code).toBe(1);
    const json = JSON.parse(out.join(''));
    expect(json).toMatchObject({ ok: false, firstBlock: { id: 'egress' } });
    expect(json.checks).toHaveLength(CHECK_ORDER.length);
    expect(typeof json.checkedAtIso).toBe('string');

    const healthyOut: string[] = [];
    const healthyCliProbes = probesWith({
      signal: { runnerIdKnown: true, at: Date.now() - 60_000 },
    });
    expect(await main([], { write: (text: string) => healthyOut.push(text), probes: healthyCliProbes, env: { SWISS_RUNNER_SITE: '/fixture/site' } })).toBe(0);
    expect(healthyOut.join('')).toMatch(/^Nessun blocco\./);
  });

  it('prints one line per check with its fix under the blockers and warnings', async () => {
    const result = await runDoctor({ probes: probesWith({ codex_login: { exists: false }, disk: { freeBytes: DISK_WARN_BYTES - 1 } }), ctx });
    const text = formatDoctorReport(result);
    expect(text).toMatch(/✖ blocco codex_login\s+login Codex assente/);
    expect(text).toMatch(/→ codex login/);
    expect(text).toMatch(/⚠ avviso disk/);
    expect(text).toMatch(/✔ ok\s+service/);
  });

  it('the heartbeat summary has no fix command, no path and no secret-shaped field', async () => {
    const result = await runDoctor({ probes: probesWith({ remote_config: { ok: false, code: 'exit_1' } }), ctx });
    const summary = heartbeatSummary(result);
    expect(summary).toEqual({ ok: false, firstBlock: { id: 'remote_config', summary: 'Remote Config non raggiungibile (exit_1)' }, checkedAt: now });
    expect(JSON.stringify(summary)).not.toMatch(/\/fixture|\/Users|\.json/);
    // every summary line, for every blocker above, stays path-free
    for (const entry of (await runDoctor({ probes: probesWith({ service: { loaded: false }, code: { ...healthy.code, dirtyCode: 1 }, disk: { freeBytes: 1 } }), ctx })).checks) {
      expect(entry.summary).not.toMatch(/\/fixture|\/Users|\/home\//);
    }
    expect(doctorJson(result).checks).toHaveLength(CHECK_ORDER.length);
  });

  it('builds its context from the same environment the installer uses', () => {
    const built = buildContext({ env: { SWISS_RUNNER_SITE: '/s', SWISS_RUNNER_SA: '/s/sa.json', SWISS_RUNNER_LOG_DIR: '/logs', SWISS_RUNNER_STATE_DIR: '/state' }, home: '/h', nowMs: now });
    expect(built).toMatchObject({ site: '/s', saFile: '/s/sa.json', logFile: '/logs/swiss-runner.log', stateDir: '/state', label: 'ch.frontaliere.swiss-runner', plist: '/h/Library/LaunchAgents/ch.frontaliere.swiss-runner.plist' });
  });
});

describe('doctor: the summary of the heartbeat and the issue of a long blocker', () => {
  const blocked = (id = 'egress') => ({ probes: probesWith({ [id]: id === 'egress' ? { country: 'IT' } : { exists: false } }) });
  const setup = () => {
    const stateDir = tmp();
    const report = vi.fn(async () => true);
    const call = (at: number, probes: any = probesWith(), extra: Record<string, unknown> = {}) => heartbeatDoctor({
      stateDir, site: '/fixture/site', nowMs: at, ctx: { ...ctx, stateDir }, probes, report, env: {}, ...extra,
    } as any);
    return { stateDir, report, call };
  };

  it('runs the checks at most every 30 minutes and reuses the summary in between', async () => {
    const { call } = setup();
    const probe = vi.fn(async () => healthy.egress);
    const first = await call(now, probesWith({ egress: probe }));
    expect(first).toEqual({ ok: true, firstBlock: null, checkedAt: now });
    await call(now + 2 * 60_000, probesWith({ egress: probe }));
    await call(now + DOCTOR_SUMMARY_EVERY_MS - 1, probesWith({ egress: probe }));
    expect(probe).toHaveBeenCalledTimes(1);
    const later = await call(now + DOCTOR_SUMMARY_EVERY_MS, probesWith({ egress: probe }));
    expect(probe).toHaveBeenCalledTimes(2);
    expect(later?.checkedAt).toBe(now + DOCTOR_SUMMARY_EVERY_MS);
  });

  it('never runs the check on the runner\'s own signal', async () => {
    const { call } = setup();
    const signal = vi.fn(async () => healthy.signal);
    await call(now, probesWith({ signal }));
    expect(signal).not.toHaveBeenCalled();
  });

  it('opens one issue after the blocker has lasted 30 minutes, not before, and not again for the same blocker', async () => {
    const { call, report } = setup();
    const summary = await call(now, blocked().probes);
    expect(summary).toMatchObject({ ok: false, firstBlock: { id: 'egress' } });
    expect(report).not.toHaveBeenCalled();
    await call(now + BLOCK_ISSUE_AFTER_MS - 1, blocked().probes); // cached: no new run
    expect(report).not.toHaveBeenCalled();
    await call(now + BLOCK_ISSUE_AFTER_MS, blocked().probes);
    expect(report).toHaveBeenCalledTimes(1);
    const args = (report.mock.calls[0] as any)[0];
    expect(args.body).toMatch(/Primo blocco:\*\* `egress`/);
    expect(args.site).toBe('/fixture/site');
    await call(now + 2 * BLOCK_ISSUE_AFTER_MS, blocked().probes);
    expect(report).toHaveBeenCalledTimes(1);
    // still blocked a day after the report: one more comment, not a flood
    await call(now + BLOCK_ISSUE_AFTER_MS + BLOCK_ISSUE_REPEAT_MS, blocked().probes);
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('a blocker that changes id keeps its clock; a recovery resets it', async () => {
    const { call, report } = setup();
    await call(now, blocked('egress').probes);
    await call(now + DOCTOR_SUMMARY_EVERY_MS, blocked('codex_login').probes);
    expect(report).toHaveBeenCalledTimes(1);
    expect((report.mock.calls[0] as any)[0].body).toMatch(/`codex_login`/);
    await call(now + 2 * DOCTOR_SUMMARY_EVERY_MS, probesWith());
    await call(now + 3 * DOCTOR_SUMMARY_EVERY_MS, blocked('egress').probes);
    await call(now + 4 * DOCTOR_SUMMARY_EVERY_MS - 1, blocked('egress').probes);
    expect(report).toHaveBeenCalledTimes(1);
    await call(now + 4 * DOCTOR_SUMMARY_EVERY_MS, blocked('egress').probes);
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('a report that fails is tried again at the next run of the checks, and never breaks the heartbeat', async () => {
    const { call } = setup();
    const report = vi.fn().mockRejectedValueOnce(new Error('gh down')).mockResolvedValue(true);
    await call(now, blocked().probes, { report });
    const failed = await call(now + DOCTOR_SUMMARY_EVERY_MS, blocked().probes, { report });
    expect(failed).toMatchObject({ ok: false });
    expect(report).toHaveBeenCalledTimes(1);
    await call(now + 2 * DOCTOR_SUMMARY_EVERY_MS, blocked().probes, { report });
    expect(report).toHaveBeenCalledTimes(2);
    await call(now + 3 * DOCTOR_SUMMARY_EVERY_MS, blocked().probes, { report });
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('a doctor that itself fails gives no summary instead of throwing', async () => {
    const { call } = setup();
    expect(await call(now, probesWith(), { runChecks: async () => { throw new Error('x'); } })).toBeNull();
  });

  it('the issue body names the blocker and the checks, with no local path in the table', () => {
    const body = blockIssueBody({
      result: { firstBlock: { id: 'egress', summary: 'uscita di rete in IT, serve CH', fix: 'curl -s https://ipinfo.io/country' }, checks: [{ id: 'egress', status: 'blocco', summary: 'uscita di rete in IT, serve CH' }] },
      blockedSince: now, runnerId: 'swiss-abcd1234',
    });
    expect(body).toMatch(/swiss-abcd1234/);
    expect(body).toMatch(/\| egress \| blocco \| uscita di rete in IT, serve CH \|/);
  });
});

describe('install-swiss-runner.sh doctor', () => {
  it('is wired in the usage and rejects an unknown option with exit 2 before probing anything', () => {
    const bad = spawnSync('bash', [SCRIPT, 'doctor', '--nope'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HOME: tmp() } });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/opzione non valida: --nope/);
    const usage = spawnSync('bash', [SCRIPT, 'nonsense'], { cwd: ROOT, encoding: 'utf8' });
    expect(usage.stderr).toMatch(/doctor \[--json\]/);
  });

  it('stays compatible with bash 3.2 syntax (no associative arrays, no case-conversion expansions)', () => {
    const source = readFileSync(SCRIPT, 'utf8').split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    expect(source).not.toMatch(/declare -A|\$\{[A-Za-z_]+(,,|\^\^)\}/);
    execFileSync('bash', ['-n', SCRIPT]);
  });
});
