import { describe, expect, it, vi } from 'vitest';

import { MODEL_CALL_LIMITS, ScriptTimeError, createModelCaller, isTimeoutLike } from '../scripts/lib/social-explainer-model-calls.mjs';
import { makeArticleGenerator } from '../scripts/post-social-explainer.mjs';

const CODEX = 'codex-cli/gpt-6-luna';
const MIN = 60_000;

/** A clock the test moves by hand. */
const clock = () => { let t = 1_000_000; return { now: () => t, advance: (ms: number) => { t += ms; } }; };

/** callLLM double: each step says how long the call takes, which model answers, or that it fails. */
function router(clk: ReturnType<typeof clock>, steps: Array<{ ms: number; model?: string; fail?: string }>) {
  const calls: Array<Record<string, unknown>> = [];
  const callLLM = vi.fn(async (_messages: unknown, opts: Record<string, any>) => {
    calls.push(opts);
    const step = steps.shift() ?? { ms: 30_000, model: 'nvidia/qwen' };
    // the router stops the call at the caller's absolute deadline, like the Codex lane does
    const room = opts.deadlineMs - clk.now();
    if (step.ms > room) {
      clk.advance(room);
      throw new Error('Codex auth broker execution timed out after 360s');
    }
    clk.advance(step.ms);
    if (step.fail) throw new Error(step.fail);
    opts.modelUsedRef.model = step.model ?? CODEX;
    return '{"ok":true}';
  });
  return { callLLM, calls };
}
const caller = (clk: ReturnType<typeof clock>, steps: Parameters<typeof router>[1], extra = {}) => {
  const r = router(clk, steps);
  const ask = createModelCaller({ callLLM: r.callLLM, codexModel: CODEX, now: clk.now, ...extra });
  return { ask, ...r };
};

describe('the limits come from the measures of the first real run', () => {
  it('a Codex call has 6 minutes (1.3 times the longest measured: 4:28), the script 22, Codex 15 in all', () => {
    expect(MODEL_CALL_LIMITS).toMatchObject({ codexCallMs: 6 * MIN, codexTotalMs: 15 * MIN, scriptTotalMs: 22 * MIN, reserveCallMs: 5 * MIN });
    expect(MODEL_CALL_LIMITS.codexCallMs / (4 * MIN + 28_000)).toBeGreaterThan(1.2);
    expect(MODEL_CALL_LIMITS.codexCallMs).toBeLessThan(10 * MIN); // the stuck call of the run lasted 10:00
  });

  it('recognises the router\'s timeout wordings', () => {
    for (const m of ['Codex CLI timed out after 600000ms', 'skipped — wall-clock deadline exceeded (timeout)', 'hard cap: no response', 'aborted']) expect(isTimeoutLike(new Error(m))).toBe(true);
    expect(isTimeoutLike(new Error('HTTP 402 Insufficient credits'))).toBe(false);
  });
});

describe('Codex stays the first model, with a deadline the router honours', () => {
  it('the first call goes to Codex with an ABSOLUTE deadline of 6 minutes (opts.timeout alone is ignored by the Codex lane)', async () => {
    const clk = clock();
    const { ask, calls } = caller(clk, [{ ms: 3 * MIN }]);
    const started = clk.now();
    await ask([{ role: 'user', content: 'x' }], { slug: 'a', round: 0, purpose: 'write' });
    expect(calls[0].deadlineMs).toBe(started + 6 * MIN);
    expect(calls[0].excludeModels).toBeUndefined();
    expect(calls[0]).toMatchObject({ jsonMode: true, temperature: 0.3, maxTokens: 3500 });
  });

  it('a review is asked at temperature 0 with more room', async () => {
    const clk = clock();
    const { ask, calls } = caller(clk, [{ ms: MIN }]);
    await ask([], { purpose: 'verify' });
    expect(calls[0]).toMatchObject({ temperature: 0, maxTokens: 6000 });
  });

  it('a Codex call stuck past its 6 minutes is cut there, and the same call is answered by a reserve inside 5 minutes', async () => {
    const clk = clock();
    const { ask, calls } = caller(clk, [{ ms: 10 * MIN }, { ms: 40_000, model: 'nvidia/qwen/qwen4-35b-a3b' }]);
    const started = clk.now();
    const text = await ask([], { slug: 'a', purpose: 'write' });
    expect(text).toBe('{"ok":true}');
    expect(clk.now() - started).toBe(6 * MIN + 40_000); // not the 10 minutes of the run
    expect(calls).toHaveLength(2);
    expect(calls[1].excludeModels).toEqual([CODEX]);
    expect(calls[1].deadlineMs).toBe(started + 6 * MIN + 5 * MIN);
    expect(calls[1].timeout).toBe(MODEL_CALL_LIMITS.reserveRequestMs);
  });

  it('after one Codex timeout Codex is not asked again in this script', async () => {
    const clk = clock();
    const { ask, calls } = caller(clk, [{ ms: 10 * MIN }, { ms: 30_000, model: 'r1' }, { ms: 30_000, model: 'r2' }]);
    await ask([], { purpose: 'write' });
    await ask([], { purpose: 'verify' });
    expect(calls).toHaveLength(3);
    expect(calls[2].excludeModels).toEqual([CODEX]);
    expect(ask.state.codexOff).toBe(true);
  });

  it('Codex time adds up: past 15 minutes in all the reserves answer, and the call that crosses the limit gets only what is left', async () => {
    const clk = clock();
    const { ask, calls } = caller(clk, [
      { ms: 4.5 * MIN }, { ms: 4.5 * MIN }, { ms: 4.5 * MIN }, // 13.5 minutes of Codex
      { ms: 3 * MIN }, // the fourth gets 1.5 minutes: cut
      { ms: 30_000, model: 'reserve' },
    ]);
    for (let i = 0; i < 3; i += 1) await ask([], { purpose: 'write' });
    expect(ask.state.codexSpentMs).toBe(13.5 * MIN);
    const before = clk.now();
    await ask([], { purpose: 'write' });
    expect(calls[3].deadlineMs - before).toBe(1.5 * MIN);
    expect(calls[4].excludeModels).toEqual([CODEX]);
    expect(ask.state.codexOff).toBe(true);
  });

  it('a Codex that is not allowed (budget used) is never asked: the reserves answer from the first call', async () => {
    const clk = clock();
    const { ask, calls } = caller(clk, [{ ms: 20_000, model: 'reserve' }], { codexAllowed: () => false });
    await ask([], { purpose: 'write' });
    expect(calls).toHaveLength(1);
    expect(calls[0].excludeModels).toEqual([CODEX]);
  });

  it('a real failure of the whole chain (not a timeout) goes up to the caller: no second walk of the chain', async () => {
    const clk = clock();
    const { ask, calls } = caller(clk, [{ ms: 5_000, fail: 'All models failed: HTTP 402' }]);
    await expect(ask([], { purpose: 'write' })).rejects.toThrow(/402/);
    expect(calls).toHaveLength(1);
  });

  it('a Codex call that fails in a few seconds and is answered by a reserve inside the router does not count as Codex time', async () => {
    const clk = clock();
    const { ask } = caller(clk, [{ ms: 40_000, model: 'nvidia/qwen' }]);
    await ask([], { purpose: 'write' });
    expect(ask.state.codexSpentMs).toBe(0);
    expect(ask.state.codexOff).toBe(false);
  });
});

describe('the script has 22 minutes in all', () => {
  it('past them no model is called at all', async () => {
    const clk = clock();
    const { ask, callLLM } = caller(clk, [{ ms: 6 * MIN }, { ms: 5 * MIN, model: 'r' }, { ms: 5 * MIN, model: 'r' }, { ms: 5 * MIN, model: 'r' }]);
    await ask([], { purpose: 'write' });  // 6 (a reserve answers: Codex time is separate)
    await ask([], { purpose: 'write' });  // 11
    await ask([], { purpose: 'write' });  // 16
    await ask([], { purpose: 'write' });  // 21
    clk.advance(2 * MIN);                  // 23
    await expect(ask([], { purpose: 'verify' })).rejects.toBeInstanceOf(ScriptTimeError);
    expect(callLLM).toHaveBeenCalledTimes(4);
  });

  it('the last call is cut at the end of the script, never later', async () => {
    const clk = clock();
    const { ask, calls } = caller(clk, [{ ms: 5 * MIN, model: 'r' }, { ms: 5 * MIN, model: 'r' }, { ms: 5 * MIN, model: 'r' }, { ms: 5 * MIN, model: 'r' }, { ms: 5 * MIN, model: 'r' }], { codexAllowed: () => false });
    const started = clk.now();
    for (let i = 0; i < 4; i += 1) await ask([], { purpose: 'write' }); // 20 minutes
    await expect(ask([], { purpose: 'write' }).then(() => 'answered')).rejects.toThrow(/timed out/);
    expect(calls[4].deadlineMs).toBe(started + 22 * MIN);
    expect(clk.now()).toBe(started + 22 * MIN);
  });
});

describe('makeArticleGenerator wires the policy to the router and the day\'s Codex reservation', () => {
  it('reserves Codex once, then calls with the deadline; with the budget used it goes to the reserves', async () => {
    const clk = clock();
    const r = router(clk, [{ ms: MIN }, { ms: 30_000, model: 'r' }]);
    const load = async () => ({ callLLM: r.callLLM, AI_MODELS: { CODEX_CLI_PRIMARY: CODEX } });
    const reserve = vi.fn(async () => ({ allowed: true, count: 1, limit: 10 }));
    const generate = makeArticleGenerator({ day: '2026-12-16', env: { GITHUB_REPOSITORY: 'o/r' }, log: () => {}, load, reserve, now: clk.now });
    await generate([], { slug: 's', purpose: 'write' });
    await generate([], { slug: 's', purpose: 'verify' });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledWith({ invocationId: 'o/r/explainer-article/2026-12-16' });
    expect(r.calls[0].deadlineMs).toBeDefined();

    const clk2 = clock();
    const r2 = router(clk2, [{ ms: 20_000, model: 'r' }]);
    const generate2 = makeArticleGenerator({ day: 'd', env: {}, log: () => {}, load: async () => ({ callLLM: r2.callLLM, AI_MODELS: { CODEX_CLI_PRIMARY: CODEX } }), reserve: async () => ({ allowed: false, count: 10, limit: 10 }), now: clk2.now });
    await generate2([], { purpose: 'write' });
    expect(r2.calls[0].excludeModels).toEqual([CODEX]);
  });

  it('a reservation that cannot be verified sends the call to the reserves', async () => {
    const clk = clock();
    const r = router(clk, [{ ms: 20_000, model: 'r' }]);
    const generate = makeArticleGenerator({ day: 'd', env: {}, log: () => {}, load: async () => ({ callLLM: r.callLLM, AI_MODELS: { CODEX_CLI_PRIMARY: CODEX } }), reserve: async () => { throw new Error('firestore down'); }, now: clk.now });
    await generate([], { purpose: 'write' });
    expect(r.calls[0].excludeModels).toEqual([CODEX]);
  });
});
