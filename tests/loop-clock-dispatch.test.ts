import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import {
  LOOP_CLOCK_CLOUD_SCHEDULE,
  LOOP_CLOCK_ENTRIES,
  LOOP_CLOCK_TICK_MINUTES,
  LoopClockDispatchError,
  dispatchLoopClock,
  dueLoopClockEntries,
  loopClockOffsetMinutes,
  loopClockSlot,
} from '../functions/src/loopClockDispatch.js';
import { dueGenerationSlotEntries } from '../functions/src/generationSlotSchedule.js';
import { LOOP_CLOCK_CORPUS_PAUSED, LOOP_CLOCK_GENERATION_PAUSED } from '../functions/src/loopClockCorpusPause.js';
import {
  LOOP_CLOCK_CORPUS_REPOSITORY,
  LOOP_CLOCK_INPUT,
  LOOP_CLOCK_RUN_MARKER_PREFIX,
  loopClockInputValue,
  loopClockRunMarker,
} from '../functions/src/loopClockTable.js';
import {
  EMPTY_RUN_LIST_RETRY_DELAYS_MS,
  LOOP_CLOCK_DOWN_ISSUE_TITLE,
  assessLoopClockFreshness,
  listDispatchRuns,
  loopClockRunLimit,
  runLoopClockHealth,
  selectLoopClockRun,
} from '../scripts/ci/loop-clock-health.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const repoConfig = async () => ({ pat: 'test-token', owner: 'owner', repo: 'repo' });

function tickForEntries(entries: readonly { id: string }[]) {
  const start = Date.parse('2026-10-07T00:00:00Z');
  for (let step = 0; step <= 24 * 60 / LOOP_CLOCK_TICK_MINUTES; step += 1) {
    const tick = new Date(start + step * LOOP_CLOCK_TICK_MINUTES * 60_000);
    const due = dueLoopClockEntries(tick, entries);
    if (due.length === entries.length) return tick;
  }
  throw new Error('nessun tick comune trovato');
}

function customEntry(id: string, repo: 'site' | 'corpus' = 'site') {
  return { id, repo, workflow: `${id}.yml`, everyMinutes: LOOP_CLOCK_TICK_MINUTES };
}

describe('loop clock table and cadence', () => {
  it('dispatches the nightly section restage hourly on the corpus with dry_run off', () => {
    const entry = LOOP_CLOCK_ENTRIES.find((candidate) => candidate.workflow === 'fast-publish-section-nightly.yml');
    expect(entry).toMatchObject({ repo: 'corpus', everyMinutes: 60, inputs: { dry_run: 'false' } });
  });

  it('keeps a frozen table with unique ids and cadences on the scheduler grid', () => {
    expect(Object.isFrozen(LOOP_CLOCK_ENTRIES)).toBe(true);
    expect(LOOP_CLOCK_ENTRIES.every((entry) => Object.isFrozen(entry))).toBe(true);
    const ids = LOOP_CLOCK_ENTRIES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(LOOP_CLOCK_ENTRIES.every((entry) => entry.everyMinutes % LOOP_CLOCK_TICK_MINUTES === 0)).toBe(true);
  });

  it('keeps the runtime reliability watchdog on the external clock', () => {
    expect(LOOP_CLOCK_ENTRIES).toContainEqual({
      id: 'site-runtime-reliability-watch',
      repo: 'site',
      workflow: 'runtime-reliability-watch.yml',
      everyMinutes: 30,
      introducedAt: '2026-10-08T06:00:00Z',
    });
  });

  it('keeps the hourly revenue monitor on the external clock', () => {
    expect(LOOP_CLOCK_ENTRIES).toContainEqual({
      id: 'site-revenue-signal-monitor',
      repo: 'site',
      workflow: 'revenue-signal-monitor.yml',
      everyMinutes: 60,
      introducedAt: '2026-10-07T16:50:03Z',
    });
  });

  it('keeps the hourly AdSense snapshots on the external clock', () => {
    expect(LOOP_CLOCK_ENTRIES).toContainEqual({
      id: 'site-adsense-hourly-monitor',
      repo: 'site',
      workflow: 'adsense-hourly-monitor.yml',
      everyMinutes: 60,
      introducedAt: '2026-10-31T12:00:00Z',
    });
  });

  it('keeps event description rewriting on the hourly external clock', () => {
    expect(LOOP_CLOCK_ENTRIES).toContainEqual({
      id: 'site-event-description-rewrite',
      repo: 'site',
      workflow: 'event-description-rewrite.yml',
      everyMinutes: 60,
    });
  });

  it('owns the two generator slots by nominal UTC time with a bounded late-recovery window', () => {
    const frontaliere = dueGenerationSlotEntries('2026-11-06T10:10:00Z')[0];
    const svizzera = dueGenerationSlotEntries('2026-11-06T10:40:00Z')[0];
    expect(frontaliere).toMatchObject({ workflow: 'generate-article.yml', everyMinutes: 60 });
    expect(svizzera).toMatchObject({ workflow: 'generate-article.yml', everyMinutes: 60 });
    expect(dueGenerationSlotEntries('2026-11-06T10:10:00Z').map((entry) => entry.generationSlot)).toEqual(['frontaliere']);
    expect(dueGenerationSlotEntries('2026-11-06T10:20:00Z').map((entry) => entry.generationSlot)).toEqual(['frontaliere']);
    expect(dueGenerationSlotEntries('2026-11-06T10:25:00Z')).toEqual([]);
    expect(dueGenerationSlotEntries('2026-11-06T10:40:00Z').map((entry) => entry.generationSlot)).toEqual(['svizzera']);
  });

  it('keeps Instagram Insights autonomy on the daily external clock with apply enabled', () => {
    expect(LOOP_CLOCK_ENTRIES).toContainEqual({
      id: 'site-instagram-insights-autonomy',
      repo: 'site',
      workflow: 'instagram-insights-snapshot.yml',
      everyMinutes: 1440,
      inputs: { apply: 'true' },
    });
  });

  it('runs social explainer videos daily at 08:25 UTC on the external clock', () => {
    const entry = LOOP_CLOCK_ENTRIES.find(({ id }) => id === 'site-social-video-cadence')!;
    expect(entry).toMatchObject({
      repo: 'site',
      workflow: 'social-explainer-video.yml',
      everyMinutes: 1440,
      introducedAt: '2026-12-19T08:25:00Z',
    });
    expect(entry.inputs).toEqual({ dry_run: 'false' });
    expect(loopClockOffsetMinutes(entry)).toBe(505);
  });

  it('retries social explainer videos at 09:30 UTC, before the robot\'s 11:30 Zurich window', () => {
    const entry = LOOP_CLOCK_ENTRIES.find(({ id }) => id === 'site-social-video-before-window')!;
    expect(entry).toMatchObject({
      repo: 'site',
      workflow: 'social-explainer-video.yml',
      everyMinutes: 1440,
      introducedAt: '2026-12-20T09:30:00Z',
    });
    expect(entry.inputs).toEqual({ dry_run: 'false' });
    // after the 08:25 slot, and with time to build two videos (about 35 min) before 10:30 UTC
    expect(loopClockOffsetMinutes(entry)).toBe(570);
  });

  it('retries social explainer videos daily at 12:40 UTC on the external clock', () => {
    const entry = LOOP_CLOCK_ENTRIES.find(({ id }) => id === 'site-social-video-recover')!;
    expect(entry).toMatchObject({
      repo: 'site',
      workflow: 'social-explainer-video.yml',
      everyMinutes: 1440,
      introducedAt: '2026-12-19T12:40:00Z',
    });
    expect(entry.inputs).toEqual({ dry_run: 'false' });
    expect(loopClockOffsetMinutes(entry)).toBe(760);
  });

  // A field nothing reads is a promise nobody keeps. `introducedAt` is read by
  // the observer and stays optional: an entry without it is dated from the
  // history of this table (#12284).
  it('carries in an entry only the fields the dispatcher or the observer read', () => {
    const read = new Set(['id', 'repo', 'workflow', 'everyMinutes', 'condition', 'inputs', 'introducedAt']);
    const unread = LOOP_CLOCK_ENTRIES.flatMap((entry) => (
      Object.keys(entry).filter((field) => !read.has(field)).map((field) => `${entry.id}.${field}`)
    ));
    expect(unread).toEqual([]);
  });

  it('keeps both corpus triage schedules on the dedicated sweep workflow', () => {
    expect(LOOP_CLOCK_ENTRIES.filter(({ id }) => id.startsWith('corpus-triage-'))).toEqual([
      { id: 'corpus-triage-pending', repo: 'corpus', workflow: 'issue-triage-sweep.yml', everyMinutes: 10, condition: 'untriaged-issues' },
      { id: 'corpus-triage-sweep', repo: 'corpus', workflow: 'issue-triage-sweep.yml', everyMinutes: 240 },
    ]);
  });

  it('aligns every entry to a tick and visits the whole table over its longest period', () => {
    const observed = new Set<string>();
    const longestCadence = Math.max(...LOOP_CLOCK_ENTRIES.map((entry) => entry.everyMinutes));
    const start = Date.parse('2026-10-07T00:00:00Z');
    for (let step = 0; step <= longestCadence / LOOP_CLOCK_TICK_MINUTES; step += 1) {
      const tick = new Date(start + step * LOOP_CLOCK_TICK_MINUTES * 60_000);
      for (const entry of dueLoopClockEntries(tick)) observed.add(entry.id);
    }
    expect([...observed].sort()).toEqual(LOOP_CLOCK_ENTRIES.map((entry) => entry.id).sort());
    expect(LOOP_CLOCK_CLOUD_SCHEDULE).toBe('*/5 * * * *');
  });

  it('treats a tick that lands inside a slot as that slot', () => {
    const slot = Date.parse('2026-10-07T00:05:00Z');
    const onGrid = dueLoopClockEntries(new Date(slot)).map((entry) => entry.id);
    for (const lateBySeconds of [1, 59, 61, 150, 299]) {
      const late = dueLoopClockEntries(new Date(slot + lateBySeconds * 1000)).map((entry) => entry.id);
      expect(late).toEqual(onGrid);
    }
    const nextSlot = dueLoopClockEntries(new Date(slot + 300_000)).map((entry) => entry.id);
    const everyTick = LOOP_CLOCK_ENTRIES.filter((entry) => entry.everyMinutes === LOOP_CLOCK_TICK_MINUTES);
    expect(everyTick).toEqual([]);
    expect(nextSlot).not.toEqual(onGrid);
  });

  it('points every site entry to a dispatchable workflow without required inputs', () => {
    for (const entry of LOOP_CLOCK_ENTRIES.filter((candidate) => candidate.repo === 'site')) {
      const workflowPath = `${root}/.github/workflows/${entry.workflow}`;
      expect(existsSync(workflowPath), entry.workflow).toBe(true);
      const workflow = YAML.parse(readFileSync(workflowPath, 'utf8')) as {
        on?: { workflow_dispatch?: { inputs?: Record<string, { required?: boolean }> } };
      };
      const trigger = workflow.on?.workflow_dispatch;
      expect(trigger, `${entry.workflow} workflow_dispatch`).toBeDefined();
      const inputs = Object.values(trigger?.inputs ?? {});
      expect(inputs.some((input) => input.required === true), entry.workflow).toBe(false);
    }
  });

  // An undeclared dispatch input is a 422 for the whole dispatch, and a
  // workflow without the run-name marker would look stale to the observer
  // for ever: both are properties of the workflow file, so they are pinned here.
  it('lets every site workflow accept the marker input, name the run after it and take the entry inputs', () => {
    type DispatchInput = { type?: string; required?: boolean; options?: string[] };
    for (const entry of LOOP_CLOCK_ENTRIES.filter((candidate) => candidate.repo === 'site')) {
      const workflow = YAML.parse(readFileSync(`${root}/.github/workflows/${entry.workflow}`, 'utf8')) as {
        'run-name'?: string;
        on?: { workflow_dispatch?: { inputs?: Record<string, DispatchInput> } };
      };
      const declared = workflow.on?.workflow_dispatch?.inputs ?? {};
      expect(declared[LOOP_CLOCK_INPUT], `${entry.workflow} ${LOOP_CLOCK_INPUT}`).toMatchObject({ type: 'string', required: false });

      const runName = String(workflow['run-name'] ?? '');
      expect(runName, entry.workflow).toContain(`${LOOP_CLOCK_RUN_MARKER_PREFIX}{0}]`);
      expect(runName, entry.workflow).toContain(`inputs.${LOOP_CLOCK_INPUT}`);
      expect(runName, entry.workflow).toContain("github.event_name == 'workflow_dispatch'");

      for (const [name, value] of Object.entries((entry as { inputs?: Record<string, string> }).inputs ?? {})) {
        expect(declared[name], `${entry.workflow} input ${name}`).toBeDefined();
        if (declared[name].options) expect(declared[name].options, `${entry.workflow} ${name}`).toContain(value);
      }
    }
  });

  it('builds the marker the run-name carries from the entry id and the slot minute', () => {
    const entry = customEntry('marker-entry');
    const slot = loopClockSlot('2026-10-07T10:52:41Z');
    expect(slot.toISOString()).toBe('2026-10-07T10:50:00.000Z');
    const value = loopClockInputValue(entry, slot);
    expect(value).toBe('marker-entry@2026-10-07T10:50Z');
    expect(`Some workflow ${LOOP_CLOCK_RUN_MARKER_PREFIX}${value}]`).toContain(loopClockRunMarker(entry));
    // An id that is a prefix of another must not match the longer one.
    expect(`${LOOP_CLOCK_RUN_MARKER_PREFIX}marker-entry-two@2026-10-07T10:50Z]`).not.toContain(loopClockRunMarker(entry));
    expect(() => loopClockInputValue({ id: 'Not A Slug' }, slot)).toThrow(TypeError);
  });

  it('keeps verified autoclose enabled by default for the follow-up drainer', () => {
    const workflow = YAML.parse(readFileSync(`${root}/.github/workflows/followup-drainer.yml`, 'utf8'));
    expect(workflow.on.workflow_dispatch.inputs.no_autoclose).toMatchObject({
      type: 'choice',
      required: false,
      default: '0',
      options: ['0', '1'],
    });
  });
});

describe('loop clock dispatch', () => {
  it('dispatches the follow-up drainer every 20 minutes with site authorization and only the marker input', async () => {
    const entry = LOOP_CLOCK_ENTRIES.find((candidate) => candidate.id === 'site-followup-drainer');
    expect(entry).toEqual({
      id: 'site-followup-drainer',
      repo: 'site',
      workflow: 'followup-drainer.yml',
      everyMinutes: 20,
      introducedAt: '2026-11-26T18:00:00Z',
    });
    if (!entry) throw new Error('Missing clock entry: site-followup-drainer');
    const tick = tickForEntries([entry]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const report = await dispatchLoopClock({
      scheduledAt: tick,
      entries: [entry],
      fetchImpl,
      getRepoConfigImpl: repoConfig,
      getRemoteConfigValueImpl: async () => '',
    });

    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({ id: entry.id, dispatched: true, status: 204 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe(`https://api.github.com/repos/owner/repo/actions/workflows/${entry.workflow}/dispatches`);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      ref: 'main',
      inputs: { [LOOP_CLOCK_INPUT]: loopClockInputValue(entry, loopClockSlot(tick)) },
    });
  });

  it('sends the inputs an entry declares next to the marker and refuses an entry that redefines it', async () => {
    const entry = { ...customEntry('entry-with-inputs'), inputs: { mode: 'failures' } };
    const tick = tickForEntries([entry]);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    await dispatchLoopClock({
      scheduledAt: tick,
      entries: [entry],
      fetchImpl,
      getRepoConfigImpl: repoConfig,
      getRemoteConfigValueImpl: async () => '',
    });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).inputs).toEqual({
      mode: 'failures',
      [LOOP_CLOCK_INPUT]: loopClockInputValue(entry, loopClockSlot(tick)),
    });

    const hijack = { ...customEntry('entry-redefining-marker'), inputs: { [LOOP_CLOCK_INPUT]: 'forged' } };
    let refused: unknown;
    try {
      await dispatchLoopClock({ entries: [hijack], fetchImpl, getRepoConfigImpl: repoConfig, getRemoteConfigValueImpl: async () => '' });
    } catch (error) {
      refused = error;
    }
    expect((refused as Error)?.name).toBe('TypeError');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('continues after one failed dispatch and fails only after all due entries settle', async () => {
    const entries = [customEntry('failure-first'), customEntry('failure-second')];
    const tick = tickForEntries(entries);
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response('secret-token denied', { status: 403 })
        : new Response(null, { status: 204 });
    });

    let caught: unknown;
    try {
      await dispatchLoopClock({
        scheduledAt: tick,
        entries,
        fetchImpl,
        getRepoConfigImpl: repoConfig,
        getRemoteConfigValueImpl: async () => '',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(LoopClockDispatchError);
    const error = caught as LoopClockDispatchError;
    expect(fetchImpl).toHaveBeenCalledTimes(entries.length);
    expect(error.results.find((result) => result.id === entries[0].id)).toMatchObject({ failed: true });
    expect(error.results.find((result) => result.id === entries[1].id)).toMatchObject({ dispatched: true });
    expect(JSON.stringify(error)).not.toContain('secret-token');
  });

  it.each([
    { count: 0, expected: 'condition_no_untriaged_issues', dispatches: false },
    { count: 2, expected: 'condition_untriaged_issues', dispatches: true },
  ])('applies the untriaged condition for $count pending issue(s)', async ({ count, expected, dispatches }) => {
    const entry = { ...customEntry(`condition-${count}`), condition: 'untriaged-issues' };
    const tick = tickForEntries([entry]);
    const issues = Array.from({ length: count }, (_, index) => ({
      number: index + 1,
      created_at: `2026-10-07T0${index}:00:00Z`,
      labels: [],
    }));
    const fetchImpl = vi.fn(async (url: string) => url.includes('/issues?')
      ? new Response(JSON.stringify(issues), { status: 200 })
      : new Response(null, { status: 204 }));
    const report = await dispatchLoopClock({
      scheduledAt: tick,
      entries: [entry],
      fetchImpl,
      getRepoConfigImpl: repoConfig,
      getRemoteConfigValueImpl: async () => '',
    });

    expect(report.results[0]).toMatchObject({
      id: entry.id,
      ...(dispatches ? { condition: expected } : { reason: expected }),
    });
    expect(report.results[0].dispatched).toBe(dispatches);
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('/dispatches'))).toBe(dispatches);
  });

  it('filters the current issue listing instead of trusting search-index labels', async () => {
    const entry = { ...customEntry('condition-current-listing'), condition: 'untriaged-issues' };
    const tick = tickForEntries([entry]);
    const fetchImpl = vi.fn(async (url: string) => url.includes('/issues?')
      ? new Response(JSON.stringify([
        { number: 1, pull_request: { url: 'https://example.invalid/pr/1' }, labels: [] },
        { number: 2, created_at: '2026-10-07T00:00:00Z', labels: [{ name: 'agent:triaged' }] },
      ]), { status: 200 })
      : new Response(null, { status: 204 }));

    const report = await dispatchLoopClock({
      scheduledAt: tick,
      entries: [entry],
      fetchImpl,
      getRepoConfigImpl: repoConfig,
      getRemoteConfigValueImpl: async () => '',
    });

    expect(report.results[0]).toMatchObject({
      id: entry.id,
      dispatched: false,
      reason: 'condition_no_untriaged_issues',
    });
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('/dispatches'))).toBe(false);
  });

  it('dispatches anyway when the current issue listing fails', async () => {
    const entry = { ...customEntry('condition-search-failed'), condition: 'untriaged-issues' };
    const tick = tickForEntries([entry]);
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/issues?')) throw new Error('listing failed: secret-token');
      return new Response(null, { status: 204 });
    });
    const report = await dispatchLoopClock({
      scheduledAt: tick,
      entries: [entry],
      fetchImpl,
      getRepoConfigImpl: repoConfig,
      getRemoteConfigValueImpl: async () => '',
    });

    expect(report.results[0]).toMatchObject({ dispatched: true, condition: 'condition_lookup_failed' });
    expect(JSON.stringify(report)).not.toContain('secret-token');
  });

  it('keeps the corpus follow-up drainer on the clock every 20 minutes with only the marker input', () => {
    const entry = LOOP_CLOCK_ENTRIES.find((candidate) => candidate.id === 'corpus-followup-drainer');
    expect(entry).toEqual({
      id: 'corpus-followup-drainer',
      repo: 'corpus',
      workflow: 'followup-drainer.yml',
      everyMinutes: 20,
      introducedAt: '2026-11-28T21:00:00Z',
    });
  });

  it.each([
    {
      id: 'corpus-section-page-reconcile',
      workflow: 'reconcile-section-pages.yml',
      inputs: { dry_run: 'false', retry_pending: 'true' },
      offset: 65,
    },
    {
      id: 'corpus-article-shard-reconcile',
      workflow: 'reconcile-article-shards.yml',
      inputs: { dry_run: 'false' },
      offset: 95,
    },
  ])('dispatches $id on its due tick with the declared inputs', async ({ id, workflow, inputs, offset }) => {
    const entry = LOOP_CLOCK_ENTRIES.find((candidate) => candidate.id === id);
    expect(entry).toEqual({
      id,
      repo: 'corpus',
      workflow,
      everyMinutes: 120,
      introducedAt: '2026-11-21T12:05:00Z',
      inputs,
    });
    if (!entry) throw new Error(`Missing clock entry: ${id}`);
    expect(loopClockOffsetMinutes(entry)).toBe(offset);

    const tick = tickForEntries([entry]);
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
    const report = await dispatchLoopClock({
      scheduledAt: tick,
      entries: [entry],
      fetchImpl,
      getRepoConfigImpl: repoConfig,
      getRemoteConfigValueImpl: async (key: string) => key === 'GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART' ? 'corpus-test-token' : '',
      corpusPaused: false,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`https://api.github.com/repos/${LOOP_CLOCK_CORPUS_REPOSITORY}/actions/workflows/${workflow}/dispatches`);
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer corpus-test-token');
    expect(JSON.parse(String(init.body))).toEqual({
      ref: 'main',
      inputs: { ...inputs, loop_clock: `${id}@${tick.toISOString().slice(0, 16)}Z` },
    });
    expect(report).toMatchObject({
      dueCount: 1,
      results: [{ id, dispatched: true, status: 204 }],
      warnings: [],
    });
  });

  it('fails the tick when the corpus token is missing, after the site entries were dispatched', async () => {
    const entries = [customEntry('site-with-token'), customEntry('corpus-without-token', 'corpus')];
    const tick = tickForEntries(entries);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    let caught: unknown;
    try {
      await dispatchLoopClock({
        scheduledAt: tick,
        entries,
        fetchImpl,
        getRepoConfigImpl: repoConfig,
        getRemoteConfigValueImpl: async () => '',
        corpusPaused: false,
      });
    } catch (error) {
      caught = error;
    }

    const error = caught as LoopClockDispatchError;
    expect(error?.name).toBe('LoopClockDispatchError');
    expect(error.results.find((result) => result.id === entries[0].id)).toMatchObject({ dispatched: true });
    expect(error.results.find((result) => result.id === entries[1].id)).toMatchObject({
      dispatched: false,
      failed: true,
      reason: 'corpus_token_missing',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports a corpus-only tick without its token as a failed dispatch', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('no request may leave without a token'); });
    let caught: unknown;
    try {
      await dispatchLoopClock({
        entries: [{ id: 'corpus-only', repo: 'corpus', workflow: 'x.yml', everyMinutes: 5 }],
        fetchImpl,
        getRemoteConfigValueImpl: async () => '',
        corpusPaused: false,
      });
    } catch (error) {
      caught = error;
    }
    const error = caught as LoopClockDispatchError;
    expect(error?.name).toBe('LoopClockDispatchError');
    expect(error.results[0].failed).toBe(true);
    expect(error.results[0].reason).toBe('corpus_token_missing');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  describe('corpus pause', () => {
    const corpusEntry = { ...customEntry('corpus-paused-entry', 'corpus'), everyMinutes: 5 };
    const siteEntry = customEntry('site-running-entry');

    it('keeps legacy corpus entries paused until the Forgejo path is qualified', () => {
      expect(LOOP_CLOCK_CORPUS_PAUSED).toBe(true);
      expect(LOOP_CLOCK_GENERATION_PAUSED).toBe(true);
    });

    it('sends no request to the corpus, reads no corpus token and still dispatches site entries', async () => {
      const entries = [siteEntry, corpusEntry];
      const tick = tickForEntries(entries);
      const urls: string[] = [];
      const fetchImpl = vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(null, { status: 204 });
      });
      const reads: string[] = [];
      const report = await dispatchLoopClock({
        scheduledAt: tick,
        entries,
        fetchImpl,
        getRepoConfigImpl: repoConfig,
        getRemoteConfigValueImpl: async (key: string) => {
          reads.push(key);
          return '';
        },
        includeGenerationSlots: true,
        corpusPaused: true,
      });
      expect(reads).not.toContain('GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART');
      expect(urls.some((url) => url.includes(LOOP_CLOCK_CORPUS_REPOSITORY))).toBe(false);
      expect(urls).toEqual([`https://api.github.com/repos/owner/repo/actions/workflows/${siteEntry.workflow}/dispatches`]);
      expect(report.corpusPaused).toBe(true);
      expect(report.results).toEqual([expect.objectContaining({ id: siteEntry.id, dispatched: true })]);
      expect(report.warnings).toEqual([]);
    });

    it('checks an editorial slot while recurring corpus workflows are paused', async () => {
      const scheduledAt = '2026-11-06T10:10:00Z';
      const [slot] = dueGenerationSlotEntries(scheduledAt);
      const fetchImpl = vi.fn(async (url: string) => url.includes('canton-generation-slots.json')
        ? new Response(null, { status: 404 })
        : Response.json({ encoding: 'base64', content: Buffer.from('name: Contract missing').toString('base64') }));
      const report = await dispatchLoopClock({
        scheduledAt,
        entries: [corpusEntry],
        fetchImpl,
        getRemoteConfigValueImpl: async (key: string) => key === 'GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART'
          ? 'corpus-test-token'
          : '',
        includeGenerationSlots: true,
        corpusPaused: true,
        generationPaused: false,
      });

      expect(report).toMatchObject({ corpusPaused: true, dueCount: 1 });
      expect(report.results).toEqual([expect.objectContaining({
        id: slot.id,
        dispatched: false,
        reason: expect.stringMatching(/^shadow:/),
      })]);
      expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
        `https://api.github.com/repos/${LOOP_CLOCK_CORPUS_REPOSITORY}/contents/generator/data/canton-generation-slots.json?ref=main`,
        `https://api.github.com/repos/${LOOP_CLOCK_CORPUS_REPOSITORY}/contents/.github/workflows/${slot.workflow}?ref=main`,
      ]);
    });

    it('is not a failure when only corpus entries are due', async () => {
      const fetchImpl = vi.fn(async () => { throw new Error('no request may be made'); });
      const reads: string[] = [];
      const report = await dispatchLoopClock({
        entries: [corpusEntry],
        fetchImpl,
        getRemoteConfigValueImpl: async (key: string) => { reads.push(key); return ''; },
        includeGenerationSlots: true,
        corpusPaused: true,
      });
      expect(report).toMatchObject({ corpusPaused: true, dueCount: 0, results: [] });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(reads).not.toContain('GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART');
    });

    it('does not report the pause when it is off, and the corpus entry dispatches as before', async () => {
      const tick = tickForEntries([corpusEntry]);
      const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
      const report = await dispatchLoopClock({
        scheduledAt: tick,
        entries: [corpusEntry],
        fetchImpl,
        getRemoteConfigValueImpl: async (key: string) => (key === 'GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART' ? 'corpus-test-token' : ''),
        corpusPaused: false,
      });
      expect(report).not.toHaveProperty('corpusPaused');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  it('honours a single-id and wildcard Remote Config switch', async () => {
    const entries = [customEntry('disabled-one'), customEntry('enabled-two')];
    const tick = tickForEntries(entries);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const oneDisabled = await dispatchLoopClock({
      scheduledAt: tick,
      entries,
      fetchImpl,
      getRepoConfigImpl: repoConfig,
      getRemoteConfigValueImpl: async (key: string) => key === 'LOOP_CLOCK_DISABLED' ? entries[0].id : '',
    });
    expect(oneDisabled.results.find((result) => result.id === entries[0].id)).toMatchObject({ reason: 'disabled' });
    expect(oneDisabled.results.find((result) => result.id === entries[1].id)).toMatchObject({ dispatched: true });

    fetchImpl.mockClear();
    const wildcard = await dispatchLoopClock({
      scheduledAt: tick,
      entries,
      fetchImpl,
      getRepoConfigImpl: repoConfig,
      getRemoteConfigValueImpl: async (key: string) => key === 'LOOP_CLOCK_DISABLED' ? '*' : '',
    });
    expect(wildcard.results.every((result) => result.reason === 'disabled')).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('loop clock observer', () => {
  it('uses the three-cadence threshold with a sixty-minute floor', () => {
    expect(assessLoopClockFreshness({
      now: '2026-10-07T03:01:00Z',
      lastRunAt: '2026-10-07T00:00:00Z',
      everyMinutes: 30,
    })).toMatchObject({ stale: true, thresholdMinutes: 90 });
    expect(assessLoopClockFreshness({
      now: '2026-10-07T01:01:00Z',
      lastRunAt: '2026-10-07T00:00:00Z',
      everyMinutes: 10,
    })).toMatchObject({ stale: true, thresholdMinutes: 60 });
  });

  const NOW = '2026-10-07T12:00:00Z';
  const minutesAgo = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();
  const clockRun = (entry: { id: string }, minutes: number, extra: Record<string, unknown> = {}) => ({
    createdAt: minutesAgo(minutes),
    databaseId: 1000 + minutes,
    url: `https://example.invalid/runs/${1000 + minutes}`,
    event: 'workflow_dispatch',
    headBranch: 'main',
    displayTitle: `Workflow ${LOOP_CLOCK_RUN_MARKER_PREFIX}${loopClockInputValue(entry, minutesAgo(minutes))}]`,
    ...extra,
  });
  const otherRun = (minutes: number, extra: Record<string, unknown> = {}) => ({
    createdAt: minutesAgo(minutes),
    databaseId: 5000 + minutes,
    url: `https://example.invalid/runs/${5000 + minutes}`,
    event: 'workflow_dispatch',
    headBranch: 'main',
    displayTitle: 'Workflow',
    ...extra,
  });
  const observe = (entries: Parameters<typeof runLoopClockHealth>[0]['entries'], runs: unknown[], options = {}) => {
    const createIssueImpl = vi.fn(async () => ({ number: 1 }));
    const resolveIssueImpl = vi.fn(async () => ({ resolved: 0 }));
    const listRunsImpl = vi.fn(async () => runs);
    return runLoopClockHealth({
      now: NOW,
      entries,
      repository: 'owner/site',
      listRunsImpl,
      untriagedIssuesImpl: async () => ({ count: 3, oldestCreatedAt: minutesAgo(600) }),
      // The table of these cases has not changed for a month, unless one says otherwise.
      tableChangedAtImpl: async () => Date.parse(minutesAgo(30 * 24 * 60)),
      createIssueImpl,
      resolveIssueImpl,
      // The cases below observe the corpus entries; the pause has its own cases.
      corpusPaused: false,
      ...options,
    }).then((report) => ({ report, createIssueImpl, resolveIssueImpl, listRunsImpl }));
  };

  it('observes the event-description rewrite marker as its own hourly entry', () => {
    const entry = LOOP_CLOCK_ENTRIES.find((candidate) => candidate.id === 'site-event-description-rewrite');
    expect(entry).toBeDefined();
    const run = clockRun(entry!, 30);
    expect(selectLoopClockRun([run], entry!)).toBe(run);
    expect(assessLoopClockFreshness({ now: NOW, lastRunAt: run.createdAt, everyMinutes: entry!.everyMinutes }))
      .toMatchObject({ stale: false, thresholdMinutes: 180 });
  });

  it('counts only a workflow_dispatch on main that carries the marker of the entry', () => {
    const entry = { ...customEntry('picked'), everyMinutes: 30 };
    const sibling = { ...customEntry('picked-sibling'), everyMinutes: 30 };
    const wanted = clockRun(entry, 40);
    const runs = [
      otherRun(1),
      otherRun(2, { event: 'schedule' }),
      otherRun(3, { event: 'issues', displayTitle: 'An issue title' }),
      clockRun(sibling, 4),
      clockRun(entry, 5, { headBranch: 'some-branch' }),
      clockRun(entry, 6, { event: 'schedule' }),
      clockRun(entry, 7, { createdAt: 'not-a-date' }),
      clockRun(entry, 90),
      wanted,
    ];
    expect(selectLoopClockRun(runs, entry)).toBe(wanted);
    expect(selectLoopClockRun([otherRun(1)], entry)).toBeNull();
    expect(selectLoopClockRun(undefined as unknown as unknown[], entry)).toBeNull();
  });

  it('reads the Actions collection directly and paginates from its total count', () => {
    const entry = customEntry('api-listed');
    const apiRun = (id: number, createdAt: string) => ({
      id,
      created_at: createdAt,
      html_url: `https://example.invalid/runs/${id}`,
      event: 'workflow_dispatch',
      head_branch: 'main',
      display_title: `Workflow ${LOOP_CLOCK_RUN_MARKER_PREFIX}${loopClockInputValue(entry, createdAt)}]`,
    });
    const pages = [
      { total_count: 101, workflow_runs: Array.from({ length: 100 }, (_, index) => apiRun(index + 1, minutesAgo(index + 1))) },
      { total_count: 101, workflow_runs: [apiRun(101, minutesAgo(101))] },
    ];
    let page = 0;
    const ghImpl = vi.fn(() => JSON.stringify(pages[page++]));

    const rows = listDispatchRuns('owner/site', entry.workflow, 101, 720, ghImpl);

    expect(rows).toHaveLength(101);
    expect(rows[100]).toMatchObject({
      databaseId: 101,
      createdAt: minutesAgo(101),
      headBranch: 'main',
      displayTitle: expect.stringContaining(loopClockRunMarker(entry)),
    });
    expect(ghImpl).toHaveBeenCalledTimes(2);
    const firstCall = ghImpl.mock.calls[0][0] as string[];
    const secondCall = ghImpl.mock.calls[1][0] as string[];
    expect(firstCall[0]).toBe('api');
    expect(firstCall[1]).toContain('event=workflow_dispatch');
    expect(firstCall[1]).not.toContain('branch=main');
    expect(firstCall[1]).not.toContain('created=');
    expect(firstCall[1]).toContain('per_page=100');
    expect(firstCall[1]).toContain('page=1');
    expect(secondCall[1]).toContain('page=2');
  });

  it('defaults to workflow_dispatch when the gh implementation is passed directly', () => {
    const entry = customEntry('direct-gh-seam');
    const createdAt = minutesAgo(1);
    const run = {
      id: 1,
      created_at: createdAt,
      html_url: 'https://example.invalid/runs/1',
      event: 'workflow_dispatch',
      head_branch: 'main',
      display_title: `Workflow ${LOOP_CLOCK_RUN_MARKER_PREFIX}${loopClockInputValue(entry, createdAt)}]`,
    };
    const ghImpl = vi.fn(() => JSON.stringify({ total_count: 1, workflow_runs: [run] }));

    const rows = listDispatchRuns('owner/site', entry.workflow, 10, 720, ghImpl);

    expect(rows).toHaveLength(1);
    expect((ghImpl.mock.calls[0][0] as string[])[1]).toContain('event=workflow_dispatch');
  });

  it('omits the event filter for an explicit unfiltered read in options', () => {
    const calls: string[][] = [];
    listDispatchRuns('owner/site', 'unfiltered.yml', 10, 720, {
      event: null,
      ghImpl: (args: string[]) => {
        calls.push(args);
        return JSON.stringify({ total_count: 0, workflow_runs: [] });
      },
      sleep: () => {},
      warn: () => {},
    });

    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('api');
    expect(calls[0][1]).not.toContain('event=');
  });

  it('filters schedule rows out of the unfiltered fallback after bounded retries', () => {
    const entry = customEntry('api-fallback');
    const createdAt = minutesAgo(2);
    const unrelatedRun = {
      id: 2,
      created_at: createdAt,
      html_url: 'https://example.invalid/runs/2',
      event: 'schedule',
      head_branch: 'main',
      display_title: `Workflow ${LOOP_CLOCK_RUN_MARKER_PREFIX}${loopClockInputValue(entry, createdAt)}]`,
    };
    const delays: number[] = [];
    const warnings: string[] = [];
    const ghImpl = vi.fn((args: string[]) => {
      const endpoint = args[1] ?? '';
      if (endpoint.includes('event=workflow_dispatch')) return JSON.stringify({ total_count: 0, workflow_runs: [] });
      return JSON.stringify({ total_count: 1, workflow_runs: [unrelatedRun] });
    });

    const rows = listDispatchRuns('owner/site', entry.workflow, 10, 720, {
      ghImpl,
      sleep: (delayMs: number) => delays.push(delayMs),
      warn: (message: string) => warnings.push(message),
    });

    expect(rows).toEqual([]);
    expect(ghImpl).toHaveBeenCalledTimes(6);
    expect(ghImpl.mock.calls.filter(([args]) => (args[1] ?? '').includes('event=workflow_dispatch'))).toHaveLength(3);
    expect(ghImpl.mock.calls.filter(([args]) => !(args[1] ?? '').includes('event=workflow_dispatch'))).toHaveLength(3);
    expect(delays).toEqual(EMPTY_RUN_LIST_RETRY_DELAYS_MS);
    expect(warnings).toHaveLength(EMPTY_RUN_LIST_RETRY_DELAYS_MS.length);
  });

  it('re-reads empty Actions collections before treating a marked dispatch as absent', () => {
    const entry = { ...customEntry('visibility-race'), everyMinutes: 30 };
    const createdAt = minutesAgo(5);
    const apiRun = {
      id: 1,
      created_at: createdAt,
      html_url: 'https://example.invalid/runs/1',
      event: 'workflow_dispatch',
      head_branch: 'main',
      display_title: `Workflow ${LOOP_CLOCK_RUN_MARKER_PREFIX}${loopClockInputValue(entry, createdAt)}]`,
    };
    const unrelatedRun = {
      id: 2,
      created_at: minutesAgo(6),
      html_url: 'https://example.invalid/runs/2',
      event: 'schedule',
      head_branch: 'main',
      display_title: 'Scheduled workflow',
    };
    const empty = JSON.stringify({ total_count: 0, workflow_runs: [] });
    let eventReads = 0;
    const delays: number[] = [];
    const warnings: string[] = [];
    const rows = listDispatchRuns('owner/site', entry.workflow, 10, 720, {
      ghImpl: (args: string[]) => {
        if (!(args[1] ?? '').includes('event=workflow_dispatch')) {
          return JSON.stringify({ total_count: 1, workflow_runs: [unrelatedRun] });
        }
        eventReads += 1;
        return eventReads === 1
          ? empty
          : JSON.stringify({ total_count: 1, workflow_runs: [apiRun] });
      },
      sleep: (delayMs: number) => delays.push(delayMs),
      warn: (message: string) => warnings.push(message),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ databaseId: 1, headBranch: 'main' });
    expect(eventReads).toBe(2);
    expect(delays).toEqual([EMPTY_RUN_LIST_RETRY_DELAYS_MS[0]]);
    expect(warnings).toHaveLength(1);
  });

  it('keeps a genuinely empty Actions listing empty after bounded retries', () => {
    const empty = JSON.stringify({ total_count: 0, workflow_runs: [] });
    const calls: string[][] = [];
    const delays: number[] = [];
    const rows = listDispatchRuns('owner/site', 'never-ran.yml', 10, 720, {
      ghImpl: (args: string[]) => {
        calls.push(args);
        return empty;
      },
      sleep: (delayMs: number) => delays.push(delayMs),
      warn: () => {},
    });

    expect(rows).toEqual([]);
    expect(calls).toHaveLength(2 * (EMPTY_RUN_LIST_RETRY_DELAYS_MS.length + 1));
    expect(delays).toEqual([...EMPTY_RUN_LIST_RETRY_DELAYS_MS]);
  });

  it('fails closed when the Actions page is shorter than its reported collection', () => {
    expect(() => listDispatchRuns(
      'owner/site',
      'incomplete.yml',
      10,
      720,
      () => JSON.stringify({ total_count: 10, workflow_runs: [] }),
    )).toThrow('workflow run response incomplete');
  });

  it('fails closed when an Actions page contains malformed workflow runs', () => {
    const malformedRuns = [
      [null],
      [{ id: 1, event: 'workflow_dispatch', head_branch: 'main', display_title: 'Clock' }],
      [{ id: 1, created_at: minutesAgo(1), head_branch: 'main', display_title: 'Clock' }],
    ];

    for (const workflow_runs of malformedRuns) {
      expect(() => listDispatchRuns(
        'owner/site',
        'malformed.yml',
        10,
        720,
        () => JSON.stringify({ total_count: 1, workflow_runs }),
      )).toThrow('workflow run response invalid');
    }
  });

  it('declares an entry stale when only non-clock runs are recent', async () => {
    const entry = { ...customEntry('clock-dead'), everyMinutes: 30 };
    const { report, createIssueImpl, resolveIssueImpl } = await observe([entry], [
      otherRun(1),
      otherRun(2, { event: 'issues', displayTitle: 'An issue title' }),
      otherRun(3, { event: 'schedule' }),
      clockRun(entry, 200),
    ]);
    expect(report.results[0]).toMatchObject({ id: entry.id, state: 'stale', reason: 'run_older_than_threshold' });
    expect(createIssueImpl).toHaveBeenCalledTimes(1);
    expect(resolveIssueImpl).not.toHaveBeenCalled();
  });

  it('confirms a missing marker with an alternate listing before judging it stale', async () => {
    const established = { ...customEntry('clock-established'), everyMinutes: 30 };
    const entry = { ...customEntry('clock-fallback'), everyMinutes: 30 };
    const listRunsImpl = vi.fn(async (
      _repository: string,
      workflow: string,
      _limit: number,
      _windowMinutes: number,
      event?: string | null,
    ) => {
      if (workflow === established.workflow) return [clockRun(established, 5)];
      return event === null ? [clockRun(entry, 5)] : [otherRun(1)];
    });
    const { report, createIssueImpl } = await observe([established, entry], [], { listRunsImpl });

    expect(report.results.find((result) => result.id === entry.id)).toMatchObject({ state: 'healthy' });
    expect(createIssueImpl).not.toHaveBeenCalled();
    expect(listRunsImpl.mock.calls.some((call) => call[1] === entry.workflow && call[4] === null)).toBe(true);
  });

  it('keeps an unconfirmed absence inconclusive instead of opening a stale issue', async () => {
    const established = { ...customEntry('clock-established-for-failure'), everyMinutes: 30 };
    const entry = { ...customEntry('clock-fallback-failure'), everyMinutes: 30 };
    const listRunsImpl = vi.fn(async (
      _repository: string,
      workflow: string,
      _limit: number,
      _windowMinutes: number,
      event?: string | null,
    ) => {
      if (workflow === established.workflow) return [clockRun(established, 5)];
      if (event === null) throw new Error('alternate Actions listing unavailable');
      return [otherRun(1)];
    });
    const { report, createIssueImpl } = await observe([established, entry], [], { listRunsImpl });

    expect(report.results.find((result) => result.id === entry.id)).toMatchObject({
      state: 'inconclusive',
      reason: 'run_listing_unconfirmed',
    });
    expect(report.errors).toBe(1);
    expect(createIssueImpl).not.toHaveBeenCalled();
  });

  // One fault, one issue: with every entry silent the clock itself is down.
  it('raises a single issue when no entry at all has a dispatch inside its threshold', async () => {
    const entries = [
      { ...customEntry('down-a'), everyMinutes: 15 },
      { ...customEntry('down-b'), everyMinutes: 60 },
      { ...customEntry('down-c', 'corpus'), everyMinutes: 240 },
    ];
    const [a, b, c] = entries;
    const { report, createIssueImpl, resolveIssueImpl } = await observe(entries, [
      otherRun(1),
      clockRun(a, 300),
      clockRun(b, 400),
      clockRun(c, 2000),
    ]);
    expect(report.clockDown).toBe(true);
    expect(report.results.map((result) => result.state)).toEqual(['stale', 'stale', 'stale']);
    expect(createIssueImpl).toHaveBeenCalledTimes(1);
    const issue = (createIssueImpl.mock.calls[0] as unknown as [{ title: string; description: string }])[0];
    expect(issue.title).toBe(LOOP_CLOCK_DOWN_ISSUE_TITLE);
    for (const entry of entries) expect(issue.description).toContain(`\`${entry.id}\``);
    expect(issue.description).toContain(minutesAgo(300));
    expect(resolveIssueImpl).not.toHaveBeenCalled();

    // One entry alive again: the clock works, the silent ones are their own fault.
    const partial = await observe(entries, [clockRun(a, 5), clockRun(b, 400), clockRun(c, 2000)]);
    expect(partial.report.clockDown).toBe(false);
    expect(partial.createIssueImpl.mock.calls.map((call) => (call as unknown as [{ title: string }])[0].title)).toEqual([
      `Loop clock stale: ${b.id}`,
      `Loop clock stale: ${c.id}`,
    ]);
    expect(partial.resolveIssueImpl.mock.calls.map((call) => (call as unknown as [string])[0])).toEqual([
      `Loop clock stale: ${a.id}`,
      LOOP_CLOCK_DOWN_ISSUE_TITLE,
    ]);
  });

  it('raises one issue, not one per entry, for a clock that never dispatched anything', async () => {
    const entries = [
      { ...customEntry('never-a'), everyMinutes: 30 },
      { ...customEntry('never-b', 'corpus'), everyMinutes: 60 },
    ];
    const { report, createIssueImpl, resolveIssueImpl } = await observe(entries, [otherRun(1), otherRun(2, { event: 'schedule' })]);
    expect(report.clockSeenSince).toBeNull();
    expect(report.results.map((result) => [result.id, result.state, result.reason])).toEqual([
      ['never-a', 'stale', 'clock_never_dispatched'],
      ['never-b', 'stale', 'clock_never_dispatched'],
    ]);
    expect(createIssueImpl).toHaveBeenCalledTimes(1);
    const issue = (createIssueImpl.mock.calls[0] as unknown as [{ title: string; description: string }])[0];
    expect(issue.title).toBe(LOOP_CLOCK_DOWN_ISSUE_TITLE);
    expect(issue.description).toContain('never-a');
    expect(issue.description).toContain(`never-b\` → ${LOOP_CLOCK_CORPUS_REPOSITORY}`);
    expect(resolveIssueImpl).not.toHaveBeenCalled();
  });

  it('does not date the clock from a marker that names no table entry', async () => {
    const entry = { ...customEntry('dated-entry'), everyMinutes: 30 };
    const probe = clockRun({ id: 'hand-made-probe' }, 400);
    const { report, createIssueImpl } = await observe([entry], [probe, otherRun(1)]);
    expect(report.clockSeenSince).toBeNull();
    expect(report.results[0]).toMatchObject({ state: 'stale', reason: 'clock_never_dispatched' });
    expect((createIssueImpl.mock.calls[0] as unknown as [{ title: string }])[0].title).toBe(LOOP_CLOCK_DOWN_ISSUE_TITLE);
  });

  // First hours after a deploy: the clock is alive, but an entry every 240
  // minutes has not had its first slot yet. Reporting it would open issues
  // that close by themselves a few hours later.
  it('gives no verdict on an entry whose first slot the young clock cannot have reached', async () => {
    const fast = { ...customEntry('young-fast'), everyMinutes: 15 };
    const slow = { ...customEntry('young-slow'), everyMinutes: 240 };
    const runsOf = (workflow: string) => (workflow === fast.workflow ? [clockRun(fast, 20), clockRun(fast, 5)] : [otherRun(3)]);
    const young = await observe([fast, slow], [], {
      listRunsImpl: vi.fn(async (_repository: string, workflow: string) => runsOf(workflow)),
    });
    expect(young.report.clockSeenSince).toBe(minutesAgo(20));
    expect(young.report.results.find((result) => result.id === fast.id)).toMatchObject({ state: 'healthy' });
    expect(young.report.results.find((result) => result.id === slow.id)).toMatchObject({
      state: 'too_early',
      reason: 'clock_younger_than_threshold',
    });
    expect(young.createIssueImpl).not.toHaveBeenCalled();

    // Same entry once the clock has been dispatching for longer than its threshold.
    const old = await observe([fast, slow], [], {
      listRunsImpl: vi.fn(async (_repository: string, workflow: string) => (
        workflow === fast.workflow ? [clockRun(fast, 800), clockRun(fast, 5)] : [otherRun(3)]
      )),
    });
    expect(old.report.results.find((result) => result.id === slow.id)).toMatchObject({
      state: 'stale',
      reason: 'no_marked_run_observed',
    });
    expect(old.createIssueImpl).toHaveBeenCalledTimes(1);
    expect((old.createIssueImpl.mock.calls[0] as unknown as [{ title: string }])[0].title).toBe(`Loop clock stale: ${slow.id}`);
  });

  // An entry that joins a running clock cannot have had its first slot yet. The
  // observer dates it from the last change of the table, read from the history.
  describe('an entry that joined the running clock', () => {
    const established = { ...customEntry('established'), everyMinutes: 15 };
    const newcomer = { ...customEntry('newcomer'), everyMinutes: 60 };
    const runsOf = (extra: unknown[] = []) => vi.fn(async (_repository: string, workflow: string) => (
      workflow === established.workflow
        ? [clockRun(established, 400), clockRun(established, 5)]
        : [otherRun(1), ...extra]
    ));
    const verdictOf = (report: { results: Array<{ id: string }> }, entry: { id: string }) => (
      report.results.find((result) => result.id === entry.id)
    );

    it('is not called stale before the table that carries it is one threshold old', async () => {
      const tableChangedAtImpl = vi.fn(async () => Date.parse(minutesAgo(30)));
      const young = await observe([established, newcomer], [], { listRunsImpl: runsOf(), tableChangedAtImpl });

      expect(verdictOf(young.report, established)).toMatchObject({ state: 'healthy' });
      expect(verdictOf(young.report, newcomer)).toMatchObject({
        state: 'too_early',
        reason: 'table_younger_than_threshold',
      });
      expect(young.report.tableChangedAt).toBe(minutesAgo(30));
      expect(young.createIssueImpl).not.toHaveBeenCalled();
      expect(tableChangedAtImpl).toHaveBeenCalledWith('owner/site');
    });

    it('is called stale once the table has stood unchanged for a whole threshold', async () => {
      const old = await observe([established, newcomer], [], {
        listRunsImpl: runsOf(),
        tableChangedAtImpl: async () => Date.parse(minutesAgo(200)),
      });

      expect(verdictOf(old.report, newcomer)).toMatchObject({ state: 'stale', reason: 'no_marked_run_observed' });
      expect(old.createIssueImpl).toHaveBeenCalledTimes(1);
      expect((old.createIssueImpl.mock.calls[0] as unknown as [{ title: string }])[0].title).toBe(`Loop clock stale: ${newcomer.id}`);
    });

    // 2026-10-07: the entry reached main at 22:22:51Z, its first slot was due
    // at 23:10Z, and the observer opened «Loop clock stale» at 22:30:45Z.
    it('replays #12284: eight minutes after the merge nothing is owed, and the first dispatch makes it healthy', async () => {
      const eightMinutesIn = await observe([established, newcomer], [], {
        listRunsImpl: runsOf(),
        tableChangedAtImpl: async () => Date.parse(minutesAgo(8)),
      });
      expect(verdictOf(eightMinutesIn.report, newcomer)).toMatchObject({ state: 'too_early' });
      expect(eightMinutesIn.createIssueImpl).not.toHaveBeenCalled();
      expect(eightMinutesIn.report.errors).toBe(0);

      const tableChangedAtImpl = vi.fn(async () => Date.parse(minutesAgo(48)));
      const afterTheFirstSlot = await observe([established, newcomer], [], {
        listRunsImpl: runsOf([clockRun(newcomer, 1)]),
        tableChangedAtImpl,
      });
      expect(verdictOf(afterTheFirstSlot.report, newcomer)).toMatchObject({ state: 'healthy' });
      expect(afterTheFirstSlot.resolveIssueImpl).toHaveBeenCalledWith(
        `Loop clock stale: ${newcomer.id}`,
        expect.objectContaining({ workflow: 'loop-clock-health' }),
      );
      // Every entry has a dispatch of its own: the history is not read at all.
      expect(tableChangedAtImpl).not.toHaveBeenCalled();
      expect(afterTheFirstSlot.report.tableChangedAt).toBeNull();
    });

    it('reads the history once, whatever the number of entries without a dispatch', async () => {
      const second = { ...customEntry('second-newcomer'), everyMinutes: 30 };
      const tableChangedAtImpl = vi.fn(async () => Date.parse(minutesAgo(10)));
      const report = await observe([established, newcomer, second], [], { listRunsImpl: runsOf(), tableChangedAtImpl });

      expect(verdictOf(report.report, newcomer)).toMatchObject({ state: 'too_early' });
      expect(verdictOf(report.report, second)).toMatchObject({ state: 'too_early' });
      expect(tableChangedAtImpl).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['cannot be read', async () => { throw new Error('API unavailable'); }],
      ['is not a date', async () => Number.NaN],
    ])('gets no verdict of absence when the history of the table %s', async (_label, tableChangedAtImpl) => {
      const blind = await observe([established, newcomer], [], { listRunsImpl: runsOf(), tableChangedAtImpl });

      expect(verdictOf(blind.report, newcomer)).toMatchObject({
        state: 'inconclusive',
        reason: 'table_history_unavailable',
      });
      expect(blind.report.errors).toBe(1);
      expect(blind.createIssueImpl).not.toHaveBeenCalled();
      // The entry with its own dispatch is judged all the same.
      expect(verdictOf(blind.report, established)).toMatchObject({ state: 'healthy' });
    });

    // The inputs the review of this change asked about: the entry of the
    // runtime watchdog declares a date ahead of its merge.
    it('applies a declared date first: nothing is owed to the watchdog entry at 23:30Z, nor read from the history', async () => {
      const watchdog = { ...customEntry('site-runtime-reliability-watch'), everyMinutes: 30, introducedAt: '2026-10-08T06:00:00Z' };
      const markedAt = (entry: { id: string }, iso: string) => ({
        createdAt: iso,
        databaseId: 1,
        url: 'https://example.invalid/runs/1',
        event: 'workflow_dispatch',
        headBranch: 'main',
        displayTitle: `Workflow ${LOOP_CLOCK_RUN_MARKER_PREFIX}${loopClockInputValue(entry, iso)}]`,
      });
      const observeAt = (now: string) => {
        const createIssueImpl = vi.fn(async () => ({ number: 1 }));
        const tableChangedAtImpl = vi.fn(async () => Date.parse('2026-10-07T22:22:51Z'));
        return runLoopClockHealth({
          now,
          entries: [established, watchdog],
          repository: 'owner/site',
          listRunsImpl: async (_repository: string, workflow: string) => (
            workflow === established.workflow
              ? [markedAt(established, new Date(Date.parse(now) - 600 * 60_000).toISOString()), markedAt(established, new Date(Date.parse(now) - 5 * 60_000).toISOString())]
              : []
          ),
          untriagedIssuesImpl: async () => ({ count: 0 }),
          tableChangedAtImpl,
          createIssueImpl,
          resolveIssueImpl: async () => ({ resolved: 0 }),
        }).then((report) => ({ report, createIssueImpl, tableChangedAtImpl }));
      };

      const asked = await observeAt('2026-10-07T23:30:00Z');
      expect(verdictOf(asked.report, watchdog)).toMatchObject({
        state: 'too_early',
        reason: 'entry_younger_than_threshold',
      });
      expect(asked.createIssueImpl).not.toHaveBeenCalled();
      expect(asked.tableChangedAtImpl).not.toHaveBeenCalled();

      // One threshold after the declared date the entry is owed its
      // dispatches like any other.
      const later = await observeAt('2026-10-08T07:31:00Z');
      expect(verdictOf(later.report, watchdog)).toMatchObject({ state: 'stale', reason: 'no_marked_run_observed' });
      expect(later.createIssueImpl).toHaveBeenCalledTimes(1);
    });

    it('keeps the later of a declared date and the last change of the table', async () => {
      const declaredLongAgo = { ...newcomer, introducedAt: minutesAgo(600) };
      const sheltered = await observe([established, declaredLongAgo], [], {
        listRunsImpl: runsOf(),
        tableChangedAtImpl: async () => Date.parse(minutesAgo(8)),
      });
      expect(verdictOf(sheltered.report, declaredLongAgo)).toMatchObject({
        state: 'too_early',
        reason: 'table_younger_than_threshold',
      });

      const unreadable = await observe([established, { ...newcomer, introducedAt: 'soon' }], [], { listRunsImpl: runsOf() });
      expect(verdictOf(unreadable.report, newcomer)).toMatchObject({
        state: 'inconclusive',
        reason: 'entry_introduced_at_unreadable',
      });
    });

    it('does not shelter a clock that never dispatched, or one younger than the entry threshold', async () => {
      const tableChangedAtImpl = vi.fn(async () => Date.parse(minutesAgo(5)));

      const never = await observe([established, newcomer], [otherRun(3)], { tableChangedAtImpl });
      expect(never.report.clockDown).toBe(true);
      expect(never.createIssueImpl).toHaveBeenCalledTimes(1);

      const young = await observe([established, newcomer], [], {
        listRunsImpl: vi.fn(async (_repository: string, workflow: string) => (
          workflow === established.workflow ? [clockRun(established, 20), clockRun(established, 5)] : [otherRun(1)]
        )),
        tableChangedAtImpl,
      });
      expect(verdictOf(young.report, newcomer)).toMatchObject({
        state: 'too_early',
        reason: 'clock_younger_than_threshold',
      });
      expect(tableChangedAtImpl).not.toHaveBeenCalled();
    });
  });

  it('keeps an entry healthy on its own marked dispatch and resolves its issue', async () => {
    const entry = { ...customEntry('clock-alive'), everyMinutes: 30 };
    const { report, createIssueImpl, resolveIssueImpl } = await observe([entry], [otherRun(1), clockRun(entry, 35)]);
    expect(report.results[0]).toMatchObject({ id: entry.id, state: 'healthy' });
    expect(report.errors).toBe(0);
    expect(createIssueImpl).not.toHaveBeenCalled();
    expect(resolveIssueImpl.mock.calls.map((call) => (call as unknown as [string])[0])).toEqual([
      `Loop clock stale: ${entry.id}`,
      LOOP_CLOCK_DOWN_ISSUE_TITLE,
    ]);
  });

  it('judges two entries of one workflow separately and reads that workflow once', async () => {
    const pending = { id: 'shared-pending', repo: 'site' as const, workflow: 'shared.yml', everyMinutes: 10 };
    const sweep = { id: 'shared-sweep', repo: 'site' as const, workflow: 'shared.yml', everyMinutes: 240 };
    const { report, listRunsImpl } = await observe([pending, sweep], [clockRun(pending, 5), clockRun(sweep, 900)]);
    expect(report.results.find((result) => result.id === pending.id)).toMatchObject({ state: 'healthy' });
    expect(report.results.find((result) => result.id === sweep.id)).toMatchObject({ state: 'stale' });
    expect(listRunsImpl).toHaveBeenCalledTimes(1);
    expect(listRunsImpl.mock.calls[0]).toEqual(['owner/site', 'shared.yml', loopClockRunLimit([pending, sweep]), 720]);
    // 720-minute window: 72 pending + 3 sweep dispatches, plus room for manual ones.
    expect(loopClockRunLimit([pending, sweep])).toBe(72 + 3 + 50);
    // Every workflow is read as far back as the widest threshold of the table.
    expect(loopClockRunLimit([pending], 720)).toBe(72 + 50);
  });

  it('observes the corpus entries on the corpus repository', async () => {
    const site = { ...customEntry('site-alive'), everyMinutes: 30 };
    const corpus = { ...customEntry('corpus-silent', 'corpus'), everyMinutes: 60 };
    const listRunsImpl = vi.fn(async (repository: string) => (
      repository === LOOP_CLOCK_CORPUS_REPOSITORY ? [otherRun(1)] : [clockRun(site, 500), clockRun(site, 10)]
    ));
    const { report, createIssueImpl } = await observe([site, corpus], [], { listRunsImpl });
    expect(listRunsImpl.mock.calls.map((call) => call[0])).toEqual([
      'owner/site',
      LOOP_CLOCK_CORPUS_REPOSITORY,
      LOOP_CLOCK_CORPUS_REPOSITORY,
    ]);
    expect(report.results.find((result) => result.id === site.id)).toMatchObject({ state: 'healthy' });
    expect(report.results.find((result) => result.id === corpus.id)).toMatchObject({ state: 'stale' });
    expect(createIssueImpl).toHaveBeenCalledTimes(1);
    const issue = (createIssueImpl.mock.calls[0] as unknown as [{ title: string; description: string }])[0];
    expect(issue.title).toBe(`Loop clock stale: ${corpus.id}`);
    expect(issue.description).toContain(LOOP_CLOCK_CORPUS_REPOSITORY);
  });

  it('paused: never reads the corpus and opens no delay issue for its entries, site stays observed', async () => {
    const site = { ...customEntry('site-alive'), everyMinutes: 30 };
    const siteSilent = { ...customEntry('site-silent'), everyMinutes: 60 };
    const corpus = { ...customEntry('corpus-silent', 'corpus'), everyMinutes: 60 };
    const listRunsImpl = vi.fn(async (repository: string) => {
      if (repository === LOOP_CLOCK_CORPUS_REPOSITORY) throw new Error('corpus must not be read');
      return [clockRun(site, 500), clockRun(site, 10)];
    });
    const untriagedIssuesImpl = vi.fn(async () => ({ count: 3, oldestCreatedAt: minutesAgo(600) }));
    const pendingCorpus = { ...customEntry('corpus-pending', 'corpus'), everyMinutes: 10, condition: 'untriaged-issues' };
    const { report, createIssueImpl } = await observe(
      [site, siteSilent, corpus, pendingCorpus],
      [],
      { listRunsImpl, untriagedIssuesImpl, corpusPaused: true },
    );
    expect(listRunsImpl.mock.calls.map((call) => call[0]).every((repository) => repository === 'owner/site')).toBe(true);
    expect(untriagedIssuesImpl).not.toHaveBeenCalled();
    expect(report.results.map((result) => result.id).sort()).toEqual([site.id, siteSilent.id].sort());
    expect(report.results.find((result) => result.id === site.id)).toMatchObject({ state: 'healthy' });
    expect(report.results.find((result) => result.id === siteSilent.id)).toMatchObject({ state: 'stale' });
    const titles = createIssueImpl.mock.calls.map((call) => (call as unknown as [{ title: string }])[0].title);
    expect(titles).toEqual([`Loop clock stale: ${siteSilent.id}`]);
  });

  it('gives no verdict when the page read ends inside the threshold window', async () => {
    const entry = { ...customEntry('window-truncated'), everyMinutes: 30 };
    const limit = loopClockRunLimit([entry]);
    const fullPage = Array.from({ length: limit }, (_, index) => otherRun(index + 1));
    const { report, createIssueImpl, resolveIssueImpl } = await observe([entry], fullPage);
    expect(report.results[0]).toMatchObject({ id: entry.id, state: 'inconclusive', reason: 'run_window_truncated' });
    expect(report.errors).toBe(1);
    expect(createIssueImpl).not.toHaveBeenCalled();
    expect(resolveIssueImpl).not.toHaveBeenCalled();
  });

  it('does not expect a conditional entry while its condition is false', async () => {
    const entry = { ...customEntry('conditional-idle'), everyMinutes: 10, condition: 'untriaged-issues' };
    const { report, createIssueImpl, resolveIssueImpl, listRunsImpl } = await observe([entry], [], {
      untriagedIssuesImpl: async () => ({ count: 0, oldestCreatedAt: null }),
    });
    expect(report.results[0]).toMatchObject({ id: entry.id, state: 'not_due' });
    expect(listRunsImpl).not.toHaveBeenCalled();
    expect(createIssueImpl).not.toHaveBeenCalled();
    expect(resolveIssueImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps a conditional entry inconclusive when the oldest issue date is unreadable', async () => {
    const entry = { ...customEntry('conditional-unknown-date'), everyMinutes: 10, condition: 'untriaged-issues' };
    const { report, createIssueImpl, resolveIssueImpl, listRunsImpl } = await observe([entry], [], {
      untriagedIssuesImpl: async () => ({ count: 1, oldestCreatedAt: null }),
    });
    expect(report.results[0]).toMatchObject({
      id: entry.id,
      state: 'inconclusive',
      reason: 'condition_oldest_created_at_missing',
    });
    expect(report.errors).toBe(1);
    expect(listRunsImpl).not.toHaveBeenCalled();
    expect(createIssueImpl).not.toHaveBeenCalled();
    expect(resolveIssueImpl).not.toHaveBeenCalled();
  });

  // The dispatcher checks the condition on its own tick: an issue opened a
  // minute before the observer runs has not met one yet.
  it('owes a conditional dispatch only once an untriaged issue has waited a whole threshold', async () => {
    const entry = { ...customEntry('conditional-owed'), everyMinutes: 10, condition: 'untriaged-issues' };
    const steady = { ...customEntry('conditional-steady'), everyMinutes: 30 };
    const runs = [clockRun(steady, 900), clockRun(steady, 10), clockRun(entry, 400)];

    const fresh = await observe([entry, steady], runs, {
      untriagedIssuesImpl: async () => ({ count: 1, oldestCreatedAt: minutesAgo(4) }),
    });
    expect(fresh.report.results.find((result) => result.id === entry.id)).toMatchObject({
      state: 'too_early',
      reason: 'untriaged_issues_newer_than_threshold',
    });
    expect(fresh.createIssueImpl).not.toHaveBeenCalled();

    const waiting = await observe([entry, steady], runs, {
      untriagedIssuesImpl: async () => ({ count: 1, oldestCreatedAt: minutesAgo(61) }),
    });
    expect(waiting.report.results.find((result) => result.id === entry.id)).toMatchObject({ state: 'stale' });
    expect(waiting.createIssueImpl).toHaveBeenCalledTimes(1);

    const unreadable = await observe([entry, steady], runs, {
      untriagedIssuesImpl: async () => { throw new Error('search unavailable'); },
    });
    expect(unreadable.report.results.find((result) => result.id === entry.id)).toMatchObject({
      state: 'inconclusive',
      reason: 'condition_lookup_failed',
    });
    expect(unreadable.report.errors).toBe(1);
    expect(unreadable.createIssueImpl).not.toHaveBeenCalled();
  });

  it('runs as a second step of the existing heartbeat workflow', () => {
    const workflow = readFileSync(`${root}/.github/workflows/orchestrator-heartbeat.yml`, 'utf8');
    const observer = readFileSync(`${root}/scripts/ci/loop-clock-health.mjs`, 'utf8');
    expect(workflow).toContain('node scripts/ci/loop-clock-health.mjs');
    expect(workflow).toContain('if: always()');
    expect(observer).toContain('createGithubIssue');
    expect(observer).toContain('resolveGithubIssue');
  });

  // The heartbeat job checks out a hand-written list of files, not the
  // repository: an import added to one of its scripts and not to that list is
  // an ERR_MODULE_NOT_FOUND on the runner, on every run, behind green tests.
  it('checks out every file the heartbeat scripts import, transitively', () => {
    const workflow = YAML.parse(readFileSync(`${root}/.github/workflows/orchestrator-heartbeat.yml`, 'utf8')) as {
      jobs: Record<string, { steps: Array<{ uses?: string; run?: string; with?: Record<string, string> }> }>;
    };
    const steps = workflow.jobs.heartbeat.steps;
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    const checkedOut = new Set(String(checkout?.with?.['sparse-checkout'] ?? '').split('\n').map((line) => line.trim()).filter(Boolean));
    const entrypoints = steps.flatMap((step) => [...String(step.run ?? '').matchAll(/\bnode\s+(scripts\/[\w./-]+\.mjs)/g)].map((match) => match[1]));
    expect(entrypoints).toEqual(expect.arrayContaining(['scripts/ci/orchestrator-heartbeat.mjs', 'scripts/ci/loop-clock-health.mjs']));

    const closure = new Set<string>();
    const queue = [...entrypoints];
    while (queue.length > 0) {
      const file = queue.pop() as string;
      if (closure.has(file)) continue;
      closure.add(file);
      const source = readFileSync(`${root}/${file}`, 'utf8');
      for (const match of source.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
        queue.push(posix.normalize(posix.join(posix.dirname(file), match[1])));
      }
    }
    expect([...closure].filter((file) => !checkedOut.has(file)).sort()).toEqual([]);
  });
});
