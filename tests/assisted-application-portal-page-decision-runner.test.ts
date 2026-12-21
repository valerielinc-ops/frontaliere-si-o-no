import { beforeEach, describe, expect, it, vi } from 'vitest';
// The runner's stop on a page the rules cannot name, with the decision model's reading (use `portal_page`).
// Pages, names and numbers are invented. Shape of the harness: assisted-application-portal-stage-runner.test.ts.
const state = vi.hoisted(() => ({ snapshot: null as any }));
vi.mock('../scripts/assisted-application/lib/portal/fields.mjs', async importOriginal => ({
  ...await importOriginal<any>(), extractFields: vi.fn(async () => state.snapshot), registerPortalChannelType: vi.fn(),
}));
vi.mock('../scripts/assisted-application/lib/portal/plan.mjs', async importOriginal => ({
  ...await importOriginal<any>(), planPage: vi.fn(async () => ({ actions: [], missingRequired: [] })),
}));
vi.mock('../scripts/assisted-application/lib/portal/diagnostics.mjs', async importOriginal => ({
  ...await importOriginal<any>(), startPortalDiagnostics: () => ({ data: {}, currentAttempt: () => 1, installFetchObserver: async () => {},
    beginAttempt: async () => {}, beforeClick: () => {}, afterClick: () => {}, beforeSubmit: async () => {},
    finalClick: () => {}, challengeAfterClick: () => false, afterSubmit: async () => {}, finish: async () => {} }),
}));
import { analyze, render } from '../scripts/assisted-application/readiness-report.mjs';
import { portalShadowPageKey, submitViaPortal } from '../scripts/assisted-application/lib/portal/portal.mjs';

const title = 'Infrastructure Strategy Manager';
const profileUrl = 'https://careers.example/Careers/ApplicationConfirmation?jobId=42';
const reviewUrl = 'https://careers.example/Careers/ApplicationReview?jobId=42';
// The page that stops today with `application_stage_unknown`: an Apply control without a destination the runner owns.
const unknownPage = () => ({
  url: profileUrl, title, heading: title,
  text: `${title}. Since you have already submitted your personal information, the application process will be simpler.`,
  fields: [], buttons: [{ id: 'unknown', text: 'Apply' }], errors: [], captcha: false, passwordVisible: false,
});

function fixture(decide: any, onShadowSinkResult?: (saved: boolean) => void, decisionRound?: number, decisionDb?: object) {
  state.snapshot = unknownPage();
  const guard = vi.fn(async () => {});
  const click = vi.fn(async () => {});
  const page: any = {
    url: () => state.snapshot.url, title: async () => title, frames: () => [page], mainFrame: () => page,
    goto: vi.fn(async () => ({ status: () => 200 })), content: async () => '',
    evaluate: async (fn: Function) => {
      const source = String(fn);
      if (source.includes('navigator.userAgent')) return 'Chrome';
      if (source.includes("querySelectorAll('h1,")) return [title];
      return source.includes('document.body') ? state.snapshot.text : false;
    },
    waitForLoadState: async () => {}, waitForTimeout: async () => {}, screenshot: async () => Buffer.from('fixture'),
    getByRole: () => ({ count: async () => 0, filter: () => ({ first: () => ({ waitFor: async () => { throw new Error('not visible'); } }) }) }),
    locator: () => ({ count: async () => 0, first: () => ({ getAttribute: async () => null, click, evaluate: async () => ({ ok: true }) }) }),
  };
  const browser = { newContext: async () => ({ route: async () => {}, waitForEvent: async () => null, newPage: async () => page, close: async () => {} }), close: async () => {}, version: () => '151' };
  const run = () => submitViaPortal({
    applyUrl: profileUrl, channelType: undefined, job: { title }, language: 'en',
    candidate: { identity: { fullName: 'Anna Beispiel' }, profile: {} }, files: {}, codex: vi.fn(), launch: async () => browser,
    onBeforeSubmit: guard, decisionDb, decisionRef: 'order_1', ...(decisionRound === undefined ? {} : { decisionRound }),
    ...(decide ? { decisionDeps: { decide, onShadowSinkResult } } : {}),
  });
  return { run, guard, click };
}

const answers = (state: string, sent: boolean, confidence = 0.97) => ({
  state: { answer: state, confidence, provider: 'openai' },
  sent: { answer: sent, confidence, provider: 'openai' },
});

beforeEach(() => { vi.clearAllMocks(); });

describe('the runner stops on a page it cannot name', () => {
  it('without the model (off) it stops as before', async () => {
    const f = fixture(null);
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(result.evidence.pageDecision).toBeUndefined();
  });

  it.each([
    ['login', false, 'account'],
    ['captcha', false, 'captcha'],
    ['error', false, 'portal_refused'],
  ])('a page the model reads as %s stops with the more precise cause %s', async (read, sent, cause) => {
    const decide = vi.fn(async () => answers(read, sent));
    const f = fixture(decide);
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: cause });
    expect(result.evidence.pageDecision).toMatchObject({ state: read, cause });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('a page read as «already sent» is a lead for the proofs, never an outcome', async () => {
    const decide = vi.fn(async () => answers('submitted', true, 0.99));
    const f = fixture(decide);
    const result = await f.run();
    expect(result.event.type).toBe('submit_handoff');
    expect(result.event.reason).toBe('application_stage_unknown');
    expect(result.evidence.pageDecision).toMatchObject({ state: 'submitted', proof: false });
    expect(result.evidence.finalOutcomes || []).not.toContain('confirmed');
    expect(f.click).not.toHaveBeenCalled();
  });

  it.each([
    ['a disagreement', async () => answers('submitted', false)],
    ['a doubt', async () => ({ state: { answer: null, reason: 'below_threshold' }, sent: { answer: null, reason: 'below_threshold' } })],
    ['a model that fails', async () => { throw new Error('boom'); }],
  ])('%s keeps today’s cause', async (_label, decide) => {
    const f = fixture(vi.fn(decide as any));
    const result = await f.run();
    expect(result.event).toMatchObject({ type: 'submit_handoff', reason: 'application_stage_unknown' });
    expect(result.evidence.pageDecision).toBeUndefined();
  });

  it('a page read as a form is planned once more instead of stopping, and the model is asked once for the page', async () => {
    const decide = vi.fn(async () => answers('form', false));
    const f = fixture(decide);
    const result = await f.run();
    expect(result.event.type).toBe('submit_handoff');
    // The page was planned once more (a second step) instead of stopping at once, and is not offered a second time.
    expect(result.evidence.steps[0].pageDecision).toMatchObject({ state: 'form' });
    expect(result.evidence.steps.length).toBeGreaterThan(1);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(f.guard).not.toHaveBeenCalled();
    expect(f.click).not.toHaveBeenCalled();
  });

  it('never gives the model the candidate’s name', async () => {
    const decide = vi.fn(async () => answers('closed', false));
    const f = fixture(decide);
    await f.run();
    const input = (decide.mock.calls as any)[0][0];
    expect(input.use).toBe('portal_page');
    expect(input.ref).toBe('order_1');
    expect(JSON.stringify(await input.known())).toContain('Anna Beispiel');
  });

  it.each([true, false])('stores a privacy-safe shadow sink result (%s) in encrypted-run evidence', async (saved) => {
    const sinkId = '00000000-0000-4000-8000-000000000001';
    const decide = vi.fn(async (_input: any, deps: any) => {
      deps.onShadowSinkResult(saved, sinkId);
      return answers('closed', false);
    });
    const observer = vi.fn();
    const result = await fixture(decide, observer).run();
    expect(result.evidence.readinessTelemetry).toEqual({
      version: 2,
      shadowSinkSuccess: saved ? 1 : 0,
      shadowSinkFailure: saved ? 0 : 1,
      sinkResults: [{ sinkId, saved }],
    });
    expect(result.evidence.decisionSinkCorrelationVersion).toBe(1);
    expect(observer).toHaveBeenCalledExactlyOnceWith(saved, sinkId);
  });

  it.each([true, false])('reports the actual decision-model write with a runner database (%s)', async (hasDb) => {
    const { decide } = await import('../functions/src/lib/decisionModel.js');
    const records: any[] = [];
    const create = vi.fn(async (record) => { records.push(record); });
    const collection = vi.fn(() => ({ doc: () => ({ create }) }));
    const result = await fixture((input: any, deps: any) => decide(input, {
      ...deps,
      env: { DECISION_USE_PORTAL_PAGE: 'shadow', DECISION_API_ENABLED: '1', DECISION_API_KEY: 'test-key' },
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ answers: [
          { name: 'state', choice: 'form', confidence: 0.96 },
          { name: 'sent', probability: 0.02 },
          { name: 'evidence', choice: 'none', confidence: 0.98 },
        ] }),
      }),
    }), undefined, 1, hasDb ? { collection } : undefined).run();

    expect(create).toHaveBeenCalledTimes(hasDb ? 3 : 0);
    const report = analyze({ records, attempts: [{ at: Date.now(), evidence: result.evidence }] });
    expect(render(report, {})).toContain(hasDb ? 'sink ok 1, falliti 0' : 'sink ok 0, falliti 1');
  });

  it('keeps the persisted identity for a successful duplicate retry in encrypted-run evidence', async () => {
    const sinkId = '00000000-0000-4000-8000-000000000011';
    const persistedSinkId = '00000000-0000-4000-8000-000000000010';
    const decide = vi.fn(async (_input: any, deps: any) => {
      deps.onShadowSinkResult(true, sinkId, persistedSinkId);
      return answers('closed', false);
    });
    const observer = vi.fn();
    const result = await fixture(decide, observer).run();
    expect(result.evidence.readinessTelemetry.sinkResults).toEqual([
      { sinkId, saved: true, duplicateOf: persistedSinkId },
    ]);
    expect(observer).toHaveBeenCalledExactlyOnceWith(true, sinkId, persistedSinkId);
  });

  it('counts sink results from deferred shadow-page reads in encrypted-run evidence', async () => {
    let sinkCount = 0;
    const decide = vi.fn(async (_input: any, deps: any) => {
      sinkCount++;
      const sinkId = `00000000-0000-4000-8000-${String(sinkCount).padStart(12, '0')}`;
      deps.onShadowSinkResult(true, sinkId);
      return answers('closed', false);
    });
    const result = await fixture(decide, vi.fn(), 1).run();
    expect(decide.mock.calls.length).toBeGreaterThan(1);
    expect(result.evidence.readinessTelemetry.shadowSinkSuccess).toBe(decide.mock.calls.length);
    expect(result.evidence.readinessTelemetry.sinkResults).toHaveLength(decide.mock.calls.length);
  });
});

describe('portal shadow page keys', () => {
  const key = (query: string, text = 'Answer the questions') =>
    portalShadowPageKey('fixture-order', 'fixture-round', new URL(`https://wizard.example/apply/?${query}`), { shadowText: text });

  it('distinguishes wizard steps by query or by structural text', () => {
    expect(key('step=2')).not.toBe(key('step=3'));
    expect(key('step=2')).not.toBe(key('step=2', 'Confirm the answers'));
  });

  it('ignores tracking, session tokens and query ordering', () => {
    const original = key('step=2&job=2&api_token=first&session_id=one&utm_source=mail');
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    expect(key('job=2&step=2&API_TOKEN=second&SESSION_ID=two&_cache=2&request=AbCDefGH12345678&trace=12345678-1234-1234-1234-123456789abc', 'Answer  the questions')).toBe(original);
  });
});
