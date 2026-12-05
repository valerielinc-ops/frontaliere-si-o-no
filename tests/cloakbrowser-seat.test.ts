/**
 * Who may use the shared CloakBrowser seat (owner decision 2026-12-05): the
 * assisted application first. The crawler reads the assisted workflow's run
 * state and takes the seat only on a positive "no run live".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASSISTED_RUN_MAX_AGE_MS,
  assistedPriorityState,
  hasLiveAssistedRun,
  watchAssistedPriority,
} from '../scripts/lib/cloakbrowser-seat.mjs';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();
const run = (status: string, ageMin: number) => ({ status, created_at: minutesAgo(ageMin), run_started_at: minutesAgo(ageMin) });

function fetchOf(runs: unknown[] | Error | number) {
  return vi.fn(async () => {
    if (runs instanceof Error) throw runs;
    if (typeof runs === 'number') return { ok: false, status: runs, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ workflow_runs: runs }) };
  });
}

afterEach(() => vi.useRealTimers());

describe('hasLiveAssistedRun', () => {
  it('counts queued and running runs only while younger than the workflow timeout', () => {
    expect(hasLiveAssistedRun([run('in_progress', 10)], NOW)).toBe(true);
    expect(hasLiveAssistedRun([run('queued', 1)], NOW)).toBe(true);
    expect(hasLiveAssistedRun([run('completed', 1)], NOW)).toBe(false);
    // A ghost "queued" run, older than timeout + margin, holds nobody off.
    expect(hasLiveAssistedRun([run('queued', ASSISTED_RUN_MAX_AGE_MS / 60_000 + 1)], NOW)).toBe(false);
    expect(hasLiveAssistedRun([{ status: 'in_progress' }], NOW)).toBe(false);
    expect(hasLiveAssistedRun(undefined, NOW)).toBe(false);
  });
});

describe('assistedPriorityState', () => {
  const env = { GH_TOKEN: 'ghp_testtoken' };
  const base = { env, now: () => NOW };

  it('is idle when no assisted run is live and active when one is', async () => {
    expect(await assistedPriorityState({ ...base, fetchImpl: fetchOf([run('completed', 5)]) as never })).toBe('idle');
    expect(await assistedPriorityState({ ...base, fetchImpl: fetchOf([run('completed', 5), run('in_progress', 2)]) as never })).toBe('active');
  });

  it('reads the assisted workflow of the site with the token, never logging it', async () => {
    const fetchImpl = fetchOf([]);
    const lines: string[] = [];
    await assistedPriorityState({ ...base, fetchImpl: fetchImpl as never, log: (l: string) => lines.push(l) });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(url).toContain('/repos/valerielinc-ops/frontaliere-si-o-no/actions/workflows/assisted-application-agent.yml/runs');
    expect(init.headers.Authorization).toBe('Bearer ghp_testtoken');
    expect(lines.join('\n')).not.toContain('ghp_testtoken');
  });

  it('reads GH_TOKEN or GITHUB_TOKEN, never the GITHUB_PAT Remote Config secret', async () => {
    const touched: string[] = [];
    const guarded = (values: Record<string, string>) => new Proxy(values, {
      get(target, name) { touched.push(String(name)); return target[name as string]; },
    });
    const viaGithubToken = fetchOf([]);
    await assistedPriorityState({ env: guarded({ GITHUB_TOKEN: 'ghs_builtin' }), fetchImpl: viaGithubToken as never, now: () => NOW });
    expect((viaGithubToken.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers.Authorization).toBe('Bearer ghs_builtin');
    // A PAT alone is not a token for this module: no signal, no seat.
    const patOnly = fetchOf([]);
    expect(await assistedPriorityState({ env: guarded({ GITHUB_PAT: 'ghp_secret' }), fetchImpl: patOnly as never, now: () => NOW })).toBe('unknown');
    expect(patOnly).not.toHaveBeenCalled();
    expect(touched).not.toContain('GITHUB_PAT');
  });

  it.each([
    ['no token', { env: {}, fetchImpl: fetchOf([]) }],
    ['a GitHub error', { env, fetchImpl: fetchOf(403) }],
    ['a network failure', { env, fetchImpl: fetchOf(new Error('fetch failed')) }],
  ])('is unknown, not idle, on %s', async (_name, options) => {
    const lines: string[] = [];
    expect(await assistedPriorityState({ now: () => NOW, ...(options as object), log: (l: string) => lines.push(l) } as never)).toBe('unknown');
    expect(lines.join('\n')).not.toContain('ghp_testtoken');
  });

  it('asks GitHub once within a few seconds, and again afterwards', async () => {
    const fetchImpl = fetchOf([]);
    let now = NOW;
    const options = { env, fetchImpl: fetchImpl as never, now: () => now };
    await assistedPriorityState(options);
    await assistedPriorityState(options);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 30_000;
    await assistedPriorityState(options);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not remember an unreadable answer', async () => {
    const fetchImpl = fetchOf(500);
    const options = { env, fetchImpl: fetchImpl as never, now: () => NOW };
    await assistedPriorityState(options);
    await assistedPriorityState(options);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('watchAssistedPriority', () => {
  it('stops watching a browser that is already gone', async () => {
    vi.useFakeTimers();
    const browser = { isConnected: () => false, close: vi.fn(async () => {}) };
    const readState = vi.fn(async () => 'active');
    watchAssistedPriority(browser, { readState, intervalMs: 100 });
    await vi.advanceTimersByTimeAsync(500);
    expect(readState).not.toHaveBeenCalled();
    expect(browser.close).not.toHaveBeenCalled();
  });

  it('closes the browser once on an active run, and only then', async () => {
    vi.useFakeTimers();
    const browser = { isConnected: () => true, close: vi.fn(async () => {}) };
    const readState = vi.fn(async () => 'idle');
    watchAssistedPriority(browser, { readState, intervalMs: 100, log: () => {} });
    await vi.advanceTimersByTimeAsync(300);
    expect(browser.close).not.toHaveBeenCalled();
    readState.mockResolvedValue('active');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it('can be stopped', async () => {
    vi.useFakeTimers();
    const browser = { isConnected: () => true, close: vi.fn(async () => {}) };
    const stop = watchAssistedPriority(browser, { readState: async () => 'active', intervalMs: 100 });
    stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(browser.close).not.toHaveBeenCalled();
  });
});
