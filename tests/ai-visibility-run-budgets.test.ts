import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #7489 item 3. The per-run budgets of check-ai-visibility.mjs live in
 * module state: provider request caps and `retryBudgetLeftMs` (cumulative sleep
 * between retries, keyed per platform). "Per run" only holds if a run clears
 * them on entry — the original OpenRouter cap was reset, but the retry budget
 * was not, so a second run in the SAME process inherited the first run's spent
 * waiting and gave up on the first transient failure without retrying.
 *
 * The report never writes to disk here: runCheck() appends to the committed
 * history file, which a test must not touch.
 */
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile), writeFile: vi.fn(), appendFile: vi.fn(), mkdir: vi.fn() };
});

const { readFile } = await import('node:fs/promises');

const {
  GROQ_MAX_REQUESTS,
  OPENROUTER_MAX_REQUESTS,
  fetchWithRetry,
  loadPreviousReport,
  queryGroq,
  queryOpenRouter,
  resetRunBudgets,
  runCheck,
  UNMEASURED_GROQ_BUDGET_CAP,
} = await import('../scripts/check-ai-visibility.mjs');

/** Run every sleep instantly — the budgets are still charged for the wait. */
const skipSleeps = () => {
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
    fn();
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout);
};

const answer = () => new Response(JSON.stringify({
  choices: [{
    message: {
      content: 'Ecco alcune risorse utili.',
      annotations: [{
        type: 'url_citation',
        url_citation: { url: 'https://frontaliereticino.ch/', title: 'Frontaliere Ticino' },
      }],
    },
  }],
}), { status: 200 });

/** Transient failure with the longest honoured wait — burns the budget fast. */
const rateLimited = () => new Response('slow down', {
  status: 429,
  headers: { 'retry-after': '60' },
});

beforeEach(() => {
  vi.stubEnv('PERPLEXITY_API_KEY', '');
  vi.stubEnv('GROQ_API_KEY', '');
  vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test');
  vi.stubEnv('AI_VISIBILITY_OPENROUTER_DISABLED', '');
  skipSleeps();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  resetRunBudgets();
});

describe('a run starts with its full budgets, whatever the previous run spent', () => {
  it('resets the Groq request cap when runCheck starts', async () => {
    vi.stubEnv('GROQ_API_KEY', 'gsk-test');
    vi.stubEnv('OPENROUTER_API_KEY', '');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer());

    for (let i = 0; i < GROQ_MAX_REQUESTS; i++) await queryGroq(`q${i}`);
    expect(await queryGroq('before reset')).toEqual(UNMEASURED_GROQ_BUDGET_CAP);

    const callsBeforeRun = fetchMock.mock.calls.length;
    const report = await runCheck();

    expect(fetchMock.mock.calls.length - callsBeforeRun).toBe(20);
    expect(report.meta.platformsChecked).toContain('groq');
    expect(report.meta.queriesChecked).toBe(20);
  });

  it('retries a transient failure in a second runCheck() in the same process', async () => {
    // Run 1: burn both module budgets — the metered cap and the retry waiting.
    vi.spyOn(globalThis, 'fetch').mockImplementation(rateLimited as unknown as typeof fetch);
    for (let i = 0; i < 12; i++) await fetchWithRetry('X', 'https://x.test', {});
    for (let i = 0; i < OPENROUTER_MAX_REQUESTS + 2; i++) await queryOpenRouter(`q${i}`);

    // Run 2: the first query trips a transient 429, every later one answers.
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((() => {
      calls += 1;
      return Promise.resolve(calls === 1 ? rateLimited() : answer());
    }) as unknown as typeof fetch);

    const report = await runCheck();

    // A fresh retry budget pays for the second attempt, so the first query is
    // measured. With the budget inherited from run 1 there is no second
    // attempt and the query is recorded as an unreachable platform.
    expect(report.results[0].platforms.openrouter).toMatchObject({ checked: true });

    // That retry is an emitted HTTP request, so it is charged to the metered
    // cap like any other: the cap still holds run-wide (it was reset too), and
    // it is the LAST query that goes unmeasured, not the first one that failed.
    expect(calls).toBe(OPENROUTER_MAX_REQUESTS);
    expect(report.results.at(-1).platforms.openrouter).toMatchObject({
      checked: false,
      unmeasured: 'openrouter-per-run-cap',
    });
  });
});

it('sospende OpenRouter dopo un 402 e confronta solo le piattaforme che hanno risposto', async () => {
  vi.stubEnv('GROQ_API_KEY', 'gsk-test');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url =>
    String(url).includes('openrouter.ai') ? new Response('no credits', { status: 402 }) : answer());
  const fetchMock = vi.mocked(fetch);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const history = vi.mocked(readFile);
  history.mockResolvedValueOnce(JSON.stringify({
    date: '2026-09-01',
    score: 20,
    queriesChecked: 20,
    platformsAnswered: ['chatgpt', 'gemini'],
  }));

  const report = await runCheck();
  expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('openrouter.ai'))).toHaveLength(1);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(report.results[1].platforms.openrouter).toMatchObject({
    checked: false, unmeasured: 'openrouter-no-credit',
  });
  expect(report.meta.platformsAnswered).toEqual(['groq']);
  expect(report.trend).toBeUndefined();

  history.mockResolvedValueOnce(JSON.stringify({
    date: '2026-12-01', score: 10, queriesChecked: 20, platformsAnswered: ['openrouter', 'groq'],
  }));
  await expect(loadPreviousReport('2027-01-01', ['groq', 'openrouter']))
    .resolves.toMatchObject({ previousScore: 10 });
});

it('marca come non misurate le domande oltre il limite di 25 minuti', async () => {
  vi.stubEnv('GROQ_API_KEY', 'gsk-test');
  vi.stubEnv('OPENROUTER_API_KEY', '');
  vi.useFakeTimers();
  const started = Date.now();
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    if (vi.mocked(fetch).mock.calls.length === 2) vi.setSystemTime(started + 25 * 60_000);
    return answer();
  });

  const report = await runCheck();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(report.meta.queriesChecked).toBe(1);
  expect(report.results.slice(1).every(result => !result.checkedByAny)).toBe(true);
  expect(report.results[19].platforms.groq).toMatchObject({
    checked: false, unmeasured: 'run-time-limit',
  });
});
