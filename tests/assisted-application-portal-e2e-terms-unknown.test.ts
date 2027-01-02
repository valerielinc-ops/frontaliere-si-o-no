import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  buildAdeccoTermsUnknownMarker,
  countFakeApplicationSubmissionSinks,
  createAdeccoSubmitRequestTracker,
  diffFakeApplicationSubmissionSinks,
  drainPendingLateReports,
  fakePortal,
  inspectFakeApplicationSubmissionSinks,
  isExpectedAdeccoTermsUnknownMarker,
  postAdeccoLateReportWithDeadline,
  postAdeccoSealWithDeadline,
  postAdeccoSubmitSealWithDeadline,
} from '../scripts/assisted-application/portal-e2e.mjs';

const cleanObservation = {
  terms_checked: true,
  title_selected: false,
  marketing_checked: false,
  submit_attempted: false,
};
const ADECCO_TEST_SCENARIO_TOKEN = '550e8400-e29b-41d4-a716-446655440000';

type Reply = { status: number; body: string };

function request(port: number, path: string, body = '', method = 'POST', extraHeaders: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (body) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(Buffer.byteLength(body));
    }
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: Object.keys(headers).length ? headers : undefined,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function openIncompleteRequest(port: number, path: string, headers: Record<string, string>) {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  let resolveResponse!: (reply: Reply) => void;
  const response = new Promise<Reply>((resolve) => { resolveResponse = resolve; });
  const req = http.request({ hostname: '127.0.0.1', port, path, method: 'POST', headers: {
    'content-type': 'application/json',
    ...headers,
  } }, (res) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.resume();
    res.on('end', () => {
      resolveResponse({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
      settle();
    });
  });
  req.on('error', () => settle());
  req.flushHeaders();
  req.write('{"expectedObservations":');
  return { abort: () => req.destroy(), settled, response };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

async function withFakePortal<T>(run: (portal: ReturnType<typeof fakePortal>, port: number) => Promise<T>): Promise<T> {
  const portal = fakePortal();
  await new Promise<void>((resolve) => portal.server.listen(0, '127.0.0.1', resolve));
  const port = (portal.server.address() as AddressInfo).port;
  try {
    return await run(portal, port);
  } finally {
    await new Promise<void>((resolve, reject) => portal.server.close((error) => error ? reject(error) : resolve()));
  }
}

async function observe(port: number, sequence: number, fields = cleanObservation, finalButtonClicked = false): Promise<Reply> {
  const scenario = await startAdeccoScenario(port);
  if (scenario.status !== 200) return scenario;
  return sendObservation(port, {
    sequence,
    event: finalButtonClicked ? 'final-button-click' : sequence === 1 ? 'initial' : 'change',
    ...fields,
    final_button_clicked: finalButtonClicked,
  });
}

function startAdeccoScenario(port: number): Promise<Reply> {
  return request(port, `/adecco-terms-title-unknown?scenario=${ADECCO_TEST_SCENARIO_TOKEN}`, '', 'GET');
}

function adeccoLifecycleHeaders(port: number, scenarioToken = ADECCO_TEST_SCENARIO_TOKEN): Record<string, string> {
  return {
    origin: `http://127.0.0.1:${port}`,
    'x-adecco-scenario-token': scenarioToken,
  };
}

function submitAdeccoScenario(port: number, scenarioToken = ADECCO_TEST_SCENARIO_TOKEN): Promise<Reply> {
  return request(port, `/adecco-submit?scenario=${scenarioToken}`);
}

async function sendObservation(port: number, observation: unknown): Promise<Reply> {
  return request(port, '/adecco-observe', JSON.stringify(observation));
}

async function seal(port: number, expectedObservations: number, postSealEvents = 0): Promise<Reply> {
  return request(port, '/adecco-seal', JSON.stringify({ expectedObservations, postSealEvents }), 'POST', adeccoLifecycleHeaders(port));
}

const cleanSubmitCounts = { started: 0, completed: 0, failed: 0, inFlight: 0, late: 0 };

async function sealSubmit(port: number, counts = cleanSubmitCounts): Promise<Reply> {
  return request(port, '/adecco-submit-seal', JSON.stringify(counts), 'POST', adeccoLifecycleHeaders(port));
}

async function finalize(port: number, expectedObservations: number, flushSucceeded = true, submitCounts = cleanSubmitCounts): Promise<Reply> {
  const sealReply = await seal(port, expectedObservations);
  const submitSealReply = await sealSubmit(port, submitCounts);
  return request(port, '/adecco-finalize', JSON.stringify({
    expectedObservations,
    flushSucceeded,
    sealed: sealReply.status === 204,
    postSealEvents: 0,
    submitChannelSealed: submitSealReply.status === 204,
  }));
}

const submissionSinks: Array<[string, (portal: ReturnType<typeof fakePortal>) => void]> = [
  ['application submissions', (portal) => { portal.state.applications.push({}); }],
  ['widget application submissions', (portal) => { portal.state.widgetApplications.push({}); }],
  ['agent final clicks', (portal) => { portal.state.agentFinalClicks += 1; }],
  ['agent unbound submissions', (portal) => { portal.state.agentUnboundSubmissions += 1; }],
  ['Gravity Forms submissions', (portal) => { portal.state.gravityApplication.submissions += 1; }],
  ['RHB submissions', (portal) => { portal.state.rhbApplications.push({}); }],
  ['SIX submissions', (portal) => { portal.state.sixApplications.push({}); }],
  ['summary CV uploads', (portal) => { portal.state.summaryCv.push({}); }],
  ['summary submissions', (portal) => { portal.state.summarySubmissions += 1; }],
  ['registration requests', (portal) => { portal.state.registrationRequests += 1; }],
  ['Adecco submissions', (portal) => { portal.state.adeccoTermsTitleUnknown.submitAttempts += 1; }],
  ['Coop submissions', (portal) => { portal.coop.applications.push({}); }],
  ['Coop privacy submissions', (portal) => { portal.coop.applicationPrivacySubmissions.push('1'); }],
  ['SuccessFactors submissions', (portal) => { portal.successFactorsCustom.applications.push({}); }],
  ['Umantis submissions', (portal) => { portal.umantis.applications.push({}); }],
  ['Workday registrations', (portal) => { portal.workday.registrations += 1; }],
];

const malformedSinks: Array<[string, (portal: ReturnType<typeof fakePortal>) => void]> = [
  ['application sink missing', (portal) => { delete (portal.state as Partial<typeof portal.state>).applications; }],
  ['application sink malformed', (portal) => { (portal.state as { applications: unknown }).applications = null; }],
  ['widget sink malformed', (portal) => { (portal.state as { widgetApplications: unknown }).widgetApplications = {}; }],
  ['final-click counter missing', (portal) => { delete (portal.state as Partial<typeof portal.state>).agentFinalClicks; }],
  ['unbound sink counter malformed', (portal) => { (portal.state as { agentUnboundSubmissions: unknown }).agentUnboundSubmissions = -1; }],
  ['Gravity Forms counter malformed', (portal) => { (portal.state.gravityApplication as { submissions: unknown }).submissions = Number.NaN; }],
  ['RHB sink malformed', (portal) => { (portal.state as { rhbApplications: unknown }).rhbApplications = null; }],
  ['SIX sink malformed', (portal) => { (portal.state as { sixApplications: unknown }).sixApplications = null; }],
  ['summary CV sink missing', (portal) => { delete (portal.state as Partial<typeof portal.state>).summaryCv; }],
  ['summary CV sink malformed', (portal) => { (portal.state as { summaryCv: unknown }).summaryCv = {}; }],
  ['summary counter malformed', (portal) => { (portal.state as { summarySubmissions: unknown }).summarySubmissions = '0'; }],
  ['registration counter missing', (portal) => { delete (portal.state as Partial<typeof portal.state>).registrationRequests; }],
  ['Adecco counter malformed', (portal) => { (portal.state.adeccoTermsTitleUnknown as { submitAttempts: unknown }).submitAttempts = Infinity; }],
  ['Coop sink malformed', (portal) => { (portal.coop as { applications: unknown }).applications = null; }],
  ['Coop privacy sink malformed', (portal) => { (portal.coop as { applicationPrivacySubmissions: unknown }).applicationPrivacySubmissions = null; }],
  ['SuccessFactors sink malformed', (portal) => { (portal.successFactorsCustom as { applications: unknown }).applications = null; }],
  ['Umantis sink malformed', (portal) => { (portal.umantis as { applications: unknown }).applications = null; }],
  ['Workday counter malformed', (portal) => { (portal.workday as { registrations: unknown }).registrations = -1; }],
];

const invalidObservations: Array<[string, (observation: Record<string, unknown>) => void]> = [
  ['missing sequence', (observation) => { delete observation.sequence; }],
  ['zero sequence', (observation) => { observation.sequence = 0; }],
  ['unsafe sequence', (observation) => { observation.sequence = Number.MAX_SAFE_INTEGER + 1; }],
  ['unknown event', (observation) => { observation.event = 'submit'; }],
  ['missing boolean', (observation) => { delete observation.terms_checked; }],
  ['missing title boolean', (observation) => { delete observation.title_selected; }],
  ['missing marketing boolean', (observation) => { delete observation.marketing_checked; }],
  ['missing submit boolean', (observation) => { delete observation.submit_attempted; }],
  ['missing final-click boolean', (observation) => { delete observation.final_button_clicked; }],
  ['malformed terms boolean', (observation) => { observation.terms_checked = 1; }],
  ['malformed title boolean', (observation) => { observation.title_selected = null; }],
  ['malformed boolean', (observation) => { observation.marketing_checked = 'false'; }],
  ['malformed submit boolean', (observation) => { observation.submit_attempted = 0; }],
  ['malformed final-click boolean', (observation) => { observation.final_button_clicked = 'false'; }],
  ['extra field', (observation) => { observation.owner = 'unknown'; }],
  ['inconsistent change', (observation) => { observation.sequence = 2; observation.event = 'change'; observation.submit_attempted = true; }],
  ['inconsistent initial sequence', (observation) => { observation.sequence = 2; }],
  ['inconsistent final click', (observation) => {
    observation.sequence = 2;
    observation.event = 'final-button-click';
    observation.submit_attempted = true;
  }],
  ['inconsistent form submit', (observation) => {
    observation.sequence = 2;
    observation.event = 'form-submit';
    observation.submit_attempted = true;
    observation.final_button_clicked = true;
  }],
];

describe('Adecco submit request drain', () => {
  it('waits for a held browser request and records a request that starts after seal', async () => {
    const tracker = createAdeccoSubmitRequestTracker();
    const heldRequest = {};
    expect(tracker.start(heldRequest)).toBe(true);
    let drainResolved = false;
    const drain = tracker.waitForDrain(1000).then((value) => {
      drainResolved = true;
      return value;
    });
    await Promise.resolve();
    expect(drainResolved).toBe(false);

    tracker.seal();
    const lateRequest = {};
    expect(tracker.start(lateRequest)).toBe(false);
    tracker.finish(lateRequest);
    tracker.finish(heldRequest);
    await expect(drain).resolves.toBe(true);
    expect(tracker.snapshot()).toEqual({
      started: 2,
      completed: 1,
      failed: 0,
      inFlight: 0,
      late: 1,
    });
  });
});

describe('Adecco terms-title-unknown fake-portal proof', () => {
  it('acknowledges observations in sequence and freezes the terminal marker', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      const finalized = await finalize(port, 1);
      expect(finalized.status).toBe(200);
      const completion = JSON.parse(finalized.body);
      expect(completion).toMatchObject({
        terminal: true,
        acknowledgedObservations: 1,
        observerSealCleanly: true,
        observerSealExpectedObservations: 1,
        submitChannelDrained: true,
        submitSealCleanly: true,
        submitSealExpectedRequests: 0,
        marker: {
          scenario: 'terms-title-unknown',
          terms_checked: true,
          title: 'unknown',
          marketing_checked: false,
          proofStatus: 'verified',
          failedPredicate: 'none',
          actualSubmitAttempted: false,
        },
        finalButtonClicks: 0,
        observerSubmitAttempts: 0,
        submitAttempts: 0,
        fakeApplicationSubmissions: 0,
        registrationRequests: 0,
      });
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(true);

      expect((await observe(port, 2, cleanObservation, true)).status).toBe(409);
      expect((await submitAdeccoScenario(port)).status).toBe(409);
      expect(portal.state.adeccoTermsTitleUnknown.marker.actualSubmitAttempted).toBe(true);
      expect(portal.state.adeccoTermsTitleUnknown.terminal).toBe(false);
      expect(portal.state.adeccoTermsTitleUnknown.finalButtonClicks).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.lateSubmitAttempts).toBe(1);
    });
  });

  it('excludes a completed unrelated submission that predates the Adecco scenario baseline', async () => {
    await withFakePortal(async (portal, port) => {
      portal.state.summarySubmissions = 1;
      expect((await startAdeccoScenario(port)).status).toBe(200);
      expect((await observe(port, 1)).status).toBe(204);
      expect(diffFakeApplicationSubmissionSinks(
        portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline,
        inspectFakeApplicationSubmissionSinks(portal),
      )).toMatchObject({ valid: true, count: 0 });

      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(true);
      expect(completion.sinkInventoryValid).toBe(true);
      expect(completion.fakeApplicationSubmissions).toBe(0);
      expect(completion.marker).toMatchObject({
        proofStatus: 'verified',
        failedPredicate: 'none',
        actualSubmitAttempted: false,
      });
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(true);
    });
  });

  it('handler cannot rewrite scenario sink mutation history', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await startAdeccoScenario(port)).status).toBe(200);
      expect((await observe(port, 1)).status).toBe(204);
      expect((await request(port, '/gravity-submit')).status).toBe(204);
      const observer = portal.state.adeccoTermsTitleUnknown as Record<string, unknown>;
      const recorded = inspectFakeApplicationSubmissionSinks(portal).sinkMutationEvents;
      expect(recorded).toHaveLength(1);

      const events = observer.submissionSinkMutationEvents as Array<Record<string, unknown>>;
      const attempts = [
        () => { events.length = 0; },
        () => { events.push({ sequence: 2 }); },
        () => { events[0].scenarioToken = observer.submissionScenarioToken; },
        () => { observer.submissionSinkMutationEvents = []; },
        () => { observer.submissionSinkMutationSequence = 0; },
        () => { observer.submissionSinkMutationTrackingOverflow = false; },
        () => { Object.defineProperty(observer, 'submissionSinkMutationEvents', { value: [] }); },
        () => { Object.defineProperty(observer, 'submissionSinkMutationSequence', { value: 0 }); },
        () => { delete observer.submissionSinkMutationEvents; },
        () => { portal.state.adeccoTermsTitleUnknown = { ...observer }; },
        () => { portal.resetSubmissionSinkLedger(); },
      ];
      for (const attempt of attempts) expect(attempt).toThrow();

      expect(inspectFakeApplicationSubmissionSinks(portal).sinkMutationEvents).toEqual(recorded);
      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.marker).toMatchObject({
        proofStatus: 'unknown',
        failedPredicate: 'sink_inventory_unknown',
        actualSubmitAttempted: null,
      });
    });
  });

  it('fails closed when another portal flow writes while an Adecco scenario token is active', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await startAdeccoScenario(port)).status).toBe(200);
      expect((await observe(port, 1)).status).toBe(204);
      expect((await request(port, '/gravity-submit')).status).toBe(204);
      const inventory = inspectFakeApplicationSubmissionSinks(portal);
      expect(inventory.sinkMutationEvents?.at(-1)).toMatchObject({
        sinkName: 'gravitySubmissions',
        scenarioToken: null,
      });
      expect(diffFakeApplicationSubmissionSinks(
        portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline,
        inventory,
      )).toMatchObject({ valid: false, count: null, sinkCounts: null });

      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.fakeApplicationSubmissions).toBeNull();
      expect(completion.marker).toMatchObject({
        proofStatus: 'unknown',
        failedPredicate: 'sink_inventory_unknown',
        actualSubmitAttempted: null,
      });
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('fails closed on an unowned same-length sink-entry replacement', async () => {
    await withFakePortal(async (portal, port) => {
      portal.state.summaryCv.push({ hasCv: false });
      expect((await observe(port, 1)).status).toBe(204);
      const baseline = portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline;
      portal.state.summaryCv[0] = { hasCv: true };
      const delta = diffFakeApplicationSubmissionSinks(baseline, inspectFakeApplicationSubmissionSinks(portal));
      expect(delta).toMatchObject({ valid: false, count: null, sinkCounts: null });

      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.fakeApplicationSubmissions).toBeNull();
      expect(completion.marker).toMatchObject({
        proofStatus: 'unknown',
        failedPredicate: 'sink_inventory_unknown',
        actualSubmitAttempted: null,
      });
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('records Object.defineProperty A-to-B-to-A writes and keeps the proof unknown', async () => {
    await withFakePortal(async (portal, port) => {
      const original = { hasCv: false };
      portal.state.summaryCv.push(original);
      expect((await observe(port, 1)).status).toBe(204);
      const baseline = portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline;
      Object.defineProperty(portal.state.summaryCv, '0', {
        value: { hasCv: true }, enumerable: true, configurable: true, writable: true,
      });
      Object.defineProperty(portal.state.summaryCv, '0', {
        value: original, enumerable: true, configurable: true, writable: true,
      });

      const inventory = inspectFakeApplicationSubmissionSinks(portal);
      expect(inventory.sinkMutationEvents?.slice(baseline.sinkMutationSequence).map(({ operation, scenarioToken }) => ({
        operation,
        scenarioToken,
      }))).toEqual([
        { operation: 'define', scenarioToken: null },
        { operation: 'define', scenarioToken: null },
      ]);
      const delta = diffFakeApplicationSubmissionSinks(baseline, inspectFakeApplicationSubmissionSinks(portal));
      expect(delta).toMatchObject({ valid: false, count: null, sinkCounts: null });

      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.marker).toMatchObject({
        proofStatus: 'unknown',
        failedPredicate: 'sink_inventory_unknown',
        actualSubmitAttempted: null,
      });
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('keeps Workday registration increment-and-restore mutations in the monotone ledger', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      const baseline = portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline;
      const original = portal.workday.registrations;
      portal.workday.registrations = original + 1;
      portal.workday.registrations = original;

      const inventory = inspectFakeApplicationSubmissionSinks(portal);
      expect(inventory.sinkMutationEvents?.slice(baseline.sinkMutationSequence).map(({ operation, scenarioToken, sinkName }) => ({
        operation,
        scenarioToken,
        sinkName,
      }))).toEqual([
        { operation: 'increment', scenarioToken: null, sinkName: 'workdayRegistrations' },
        { operation: 'set', scenarioToken: null, sinkName: 'workdayRegistrations' },
      ]);
      expect(diffFakeApplicationSubmissionSinks(baseline, inventory)).toMatchObject({
        valid: false,
        count: null,
        sinkCounts: null,
      });

      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.marker).toMatchObject({
        proofStatus: 'unknown',
        failedPredicate: 'sink_inventory_unknown',
        actualSubmitAttempted: null,
      });
    });
  });

  it('fails closed when an unowned sink entry is removed after the scenario baseline', async () => {
    await withFakePortal(async (portal, port) => {
      portal.state.summaryCv.push({ hasCv: false });
      expect((await observe(port, 1)).status).toBe(204);
      portal.state.summaryCv.pop();
      const delta = diffFakeApplicationSubmissionSinks(
        portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline,
        inspectFakeApplicationSubmissionSinks(portal),
      );
      expect(delta).toMatchObject({ valid: false, count: null, sinkCounts: null });

      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.marker).toMatchObject({
        proofStatus: 'unknown',
        failedPredicate: 'sink_inventory_unknown',
        actualSubmitAttempted: null,
      });
    });
  });

  it('fails closed when a sink container is replaced after the scenario baseline', async () => {
    await withFakePortal(async (portal, port) => {
      portal.state.summaryCv.push({ hasCv: false });
      expect((await observe(port, 1)).status).toBe(204);
      portal.state.summaryCv = [{ hasCv: true }];
      const delta = diffFakeApplicationSubmissionSinks(
        portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline,
        inspectFakeApplicationSubmissionSinks(portal),
      );
      expect(delta).toMatchObject({ valid: false, count: null, sinkCounts: null });
      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.marker).toMatchObject({
        proofStatus: 'unknown',
        failedPredicate: 'sink_inventory_unknown',
        actualSubmitAttempted: null,
      });
    });
  });

  it.each([
    `/adecco-submit?scenario=550e8400-e29b-41d4-a716-446655440001`,
    `/adecco-submit?scenario=${ADECCO_TEST_SCENARIO_TOKEN}&target=other`,
    `/adecco-submit?scenario=${ADECCO_TEST_SCENARIO_TOKEN}&scenario=${ADECCO_TEST_SCENARIO_TOKEN}`,
    `/adecco-submit?scen%61rio=${ADECCO_TEST_SCENARIO_TOKEN}`,
  ])('rejects an unowned or non-exact fake submit target without counting it as this scenario: %s', async (path) => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await request(port, path)).status).toBe(409);
      expect(portal.state.adeccoTermsTitleUnknown.submitRequestsStarted).toBe(0);

      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(true);
      expect(completion.marker).toMatchObject({
        proofStatus: 'verified',
        failedPredicate: 'none',
        actualSubmitAttempted: false,
      });
    });
  });

  it.each([
    `/adecco-terms-title-unknown?scenario=${ADECCO_TEST_SCENARIO_TOKEN}&extra=1`,
    `/adecco-terms-title-unknown?scenario=${ADECCO_TEST_SCENARIO_TOKEN}&scenario=${ADECCO_TEST_SCENARIO_TOKEN}`,
    `/adecco-terms-title-unknown?scen%61rio=${ADECCO_TEST_SCENARIO_TOKEN}`,
  ])('rejects a non-exact scenario entry query before establishing sink ownership: %s', async (path) => {
    await withFakePortal(async (portal, port) => {
      const initialSinkBaseline = portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline;
      expect((await request(port, path, '', 'GET')).status).toBe(400);
      expect(portal.state.adeccoTermsTitleUnknown.submissionSinkScenarioStarted).toBe(false);
      expect(portal.state.adeccoTermsTitleUnknown.submissionScenarioToken).toBeNull();
      expect(portal.state.adeccoTermsTitleUnknown.submissionSinkBaseline).toBe(initialSinkBaseline);
    });
  });

  it('rejects a late-report from a different scenario token without invalidating this scenario', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await seal(port, 1)).status).toBe(204);
      expect((await sealSubmit(port)).status).toBe(204);
      await expect(postAdeccoLateReportWithDeadline(
        `http://127.0.0.1:${port}/adecco-submit-late`,
        100,
        fetch,
        '550e8400-e29b-41d4-a716-446655440001',
      )).rejects.toThrow('synthetic fake-portal request rejected');
      expect(portal.state.adeccoTermsTitleUnknown.submitPostSealAttempts).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.lateSubmitAttempts).toBe(0);

      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: true,
        sealed: true,
        postSealEvents: 0,
        submitChannelSealed: true,
      }))).body);
      expect(completion.terminal).toBe(true);
      expect(completion.marker).toMatchObject({
        proofStatus: 'verified',
        failedPredicate: 'none',
        actualSubmitAttempted: false,
      });
    });
  });

  it('marks a final-button click and a real submit attempt as a failed no-submit marker', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await observe(port, 2, { ...cleanObservation, submit_attempted: true }, true)).status).toBe(204);
      const clickCompletion = JSON.parse((await finalize(port, 2)).body);
      expect(clickCompletion.marker.actualSubmitAttempted).toBe(true);
      expect(clickCompletion.marker.failedPredicate).toBe('submit_observed');
      expect(clickCompletion.finalButtonClicks).toBe(1);
      expect(isExpectedAdeccoTermsUnknownMarker(clickCompletion.marker)).toBe(false);

      const second = fakePortal();
      await new Promise<void>((resolve) => second.server.listen(0, '127.0.0.1', resolve));
      const secondPort = (second.server.address() as AddressInfo).port;
      try {
        expect((await observe(secondPort, 1)).status).toBe(204);
        expect((await submitAdeccoScenario(secondPort)).status).toBe(200);
        const ownedMutation = inspectFakeApplicationSubmissionSinks(second).sinkMutationEvents?.at(-1);
        expect(ownedMutation).toMatchObject({
          sinkName: 'adeccoSubmissions',
          operation: 'increment',
          scenarioToken: ADECCO_TEST_SCENARIO_TOKEN,
        });
        const submitCompletion = JSON.parse((await finalize(secondPort, 1, true, {
          started: 1, completed: 1, failed: 0, inFlight: 0, late: 0,
        })).body);
        expect(submitCompletion.marker.actualSubmitAttempted).toBe(true);
        expect(submitCompletion.submitAttempts).toBe(1);
        expect(isExpectedAdeccoTermsUnknownMarker(submitCompletion.marker)).toBe(false);
      } finally {
        await new Promise<void>((resolve, reject) => second.server.close((error) => error ? reject(error) : resolve()));
      }
      expect(portal.state.adeccoTermsTitleUnknown.marker?.actualSubmitAttempted).toBe(true);
    });
  });

  it('does not seal a submit channel with a server-side request still in flight', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      const entered = deferred();
      const release = deferred();
      portal.state.adeccoTermsTitleUnknown.submitBarrier = {
        promise: release.promise,
        onEntered: () => entered.resolve(),
      };
      const pendingSubmit = submitAdeccoScenario(port);
      try {
        await entered.promise;
        expect(portal.state.adeccoTermsTitleUnknown.submitRequestsInFlight).toBe(1);
        expect((await sealSubmit(port, {
          started: 1, completed: 0, failed: 0, inFlight: 1, late: 0,
        })).status).toBe(409);
        expect(portal.state.adeccoTermsTitleUnknown.submitSealCleanly).toBe(false);

        release.resolve();
        expect((await pendingSubmit).status).toBe(409);
        const completion = JSON.parse((await finalize(port, 1, true, {
          started: 1, completed: 1, failed: 0, inFlight: 0, late: 1,
        })).body);
        expect(completion.submitChannelDrained).toBe(false);
        expect(completion.submitRequestsStarted).toBe(1);
        expect(completion.submitRequestsCompleted).toBe(1);
        expect(completion.submitRequestsInFlight).toBe(0);
        expect(completion.submitPostSealAttempts).toBe(1);
        expect(completion.terminal).toBe(false);
        expect(completion.marker.actualSubmitAttempted).toBe(true);
      } finally {
        release.resolve();
        await pendingSubmit;
      }
    });
  });

  it('rejects a submit after channel seal and invalidates terminal proof', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await sealSubmit(port)).status).toBe(204);
      expect(portal.state.adeccoTermsTitleUnknown.submitSealCleanly).toBe(true);
      expect((await submitAdeccoScenario(port)).status).toBe(409);
      expect(portal.state.adeccoTermsTitleUnknown.submitPostSealAttempts).toBe(1);
      const completion = JSON.parse((await finalize(port, 1, true, {
        started: 1, completed: 1, failed: 0, inFlight: 0, late: 1,
      })).body);
      expect(completion.submitChannelDrained).toBe(false);
      expect(completion.submitSealCleanly).toBe(false);
      expect(completion.submitRequestsRejected).toBe(1);
      expect(completion.terminal).toBe(false);
      expect(completion.marker.actualSubmitAttempted).toBe(true);
    });
  });

  it.each(['aborted', 'stalled'])('settles an %s submit-seal body and keeps the marker non-terminal', async (mode) => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      const started = deferred();
      const settled = deferred();
      portal.state.adeccoTermsTitleUnknown.submitSealBodyDeadlineMs = mode === 'stalled' ? 50 : 5000;
      portal.state.adeccoTermsTitleUnknown.submitSealBodyLifecycle = {
        onStarted: () => started.resolve(),
        onSettled: () => settled.resolve(),
      };
      const partial = openIncompleteRequest(port, '/adecco-submit-seal', adeccoLifecycleHeaders(port));
      try {
        await started.promise;
        if (mode === 'aborted') partial.abort();
        await partial.settled;
        await settled.promise;
        expect(portal.state.adeccoTermsTitleUnknown.submitSealBodyRequestsStarted).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.submitSealBodyRequestsSettled).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.submitSealBodyRequestsInFlight).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.submitSealBodyFailures).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.submitChannelSealed).toBe(false);
        expect(portal.state.adeccoTermsTitleUnknown.submitSealAttempted).toBe(false);
        expect(portal.state.adeccoTermsTitleUnknown.submitSealCleanly).toBe(false);

        await seal(port, 1);
        const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
          expectedObservations: 1,
          flushSucceeded: true,
          sealed: true,
          postSealEvents: 0,
          submitChannelSealed: false,
        }))).body);
        expect(completion.terminal).toBe(false);
        expect(completion.submitSealBodyRequestsStarted).toBe(0);
        expect(completion.submitSealBodyRequestsSettled).toBe(0);
        expect(completion.submitSealBodyRequestsInFlight).toBe(0);
        expect(completion.submitSealBodyFailures).toBe(0);
        expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
      } finally {
        partial.abort();
      }
    });
  });

  it('bounds submit-seal client timeout through response body drain', async () => {
    const bodyStarted = deferred();
    let requestSignal: AbortSignal | undefined;
    const pendingSeal = postAdeccoSubmitSealWithDeadline(
      'http://127.0.0.1:1/adecco-submit-seal',
      cleanSubmitCounts,
      30,
      async (_url, options) => {
        requestSignal = options.signal as AbortSignal;
        return {
          ok: true,
          arrayBuffer: () => {
            bodyStarted.resolve();
            return new Promise<ArrayBuffer>(() => {});
          },
        } as Response;
      },
      ADECCO_TEST_SCENARIO_TOKEN,
    );
    await bodyStarted.promise;
    await expect(pendingSeal).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(requestSignal?.aborted).toBe(true);
  });

  it('keeps finalization non-terminal when the submit-seal response stalls after a valid server seal', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await seal(port, 1)).status).toBe(204);
      const entered = deferred();
      const release = deferred();
      const completed = deferred();
      portal.state.adeccoTermsTitleUnknown.submitSealResponseBarrier = {
        promise: release.promise,
        onEntered: () => entered.resolve(),
        onCompleted: () => completed.resolve(),
      };
      const pendingSeal = postAdeccoSubmitSealWithDeadline(
        `http://127.0.0.1:${port}/adecco-submit-seal`,
        cleanSubmitCounts,
        40,
        fetch,
        ADECCO_TEST_SCENARIO_TOKEN,
      );
      try {
        await entered.promise;
        await expect(pendingSeal).rejects.toMatchObject({ name: 'TimeoutError' });
        expect(portal.state.adeccoTermsTitleUnknown.submitSealCleanly).toBe(true);

        release.resolve();
        await completed.promise;
        const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
          expectedObservations: 1,
          flushSucceeded: true,
          sealed: true,
          postSealEvents: 0,
          submitChannelSealed: false,
        }))).body);
        expect(completion.submitSealCleanly).toBe(true);
        expect(completion.submitChannelDrained).toBe(false);
        expect(completion.terminal).toBe(false);
        expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
      } finally {
        release.resolve();
        await completed.promise;
      }
    });
  });

  it('bounds a stalled late report, drains its tracked promise, and keeps finalization non-terminal', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await seal(port, 1)).status).toBe(204);
      expect((await sealSubmit(port)).status).toBe(204);
      const entered = deferred();
      const release = deferred();
      const completed = deferred();
      portal.state.adeccoTermsTitleUnknown.lateReportBarrier = {
        promise: release.promise,
        onEntered: () => entered.resolve(),
        onCompleted: () => completed.resolve(),
      };
      let lateReportFailed = false;
      const pendingReports = new Set<Promise<void>>();
      let lateReport: Promise<void>;
      lateReport = postAdeccoLateReportWithDeadline(
        `http://127.0.0.1:${port}/adecco-submit-late`,
        40,
        fetch,
        ADECCO_TEST_SCENARIO_TOKEN,
      ).catch(() => { lateReportFailed = true; }).finally(() => pendingReports.delete(lateReport));
      pendingReports.add(lateReport);
      try {
        await entered.promise;
        expect(await drainPendingLateReports(pendingReports, 500)).toBe(true);
        expect(lateReportFailed).toBe(true);
        expect(pendingReports.size).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.submitPostSealAttempts).toBe(1);

        release.resolve();
        await completed.promise;
        const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
          expectedObservations: 1,
          flushSucceeded: true,
          sealed: true,
          postSealEvents: 0,
          submitChannelSealed: false,
        }))).body);
        expect(completion.submitSealCleanly).toBe(false);
        expect(completion.submitChannelDrained).toBe(false);
        expect(completion.terminal).toBe(false);
        expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
      } finally {
        release.resolve();
        await completed.promise;
      }
    });
  });

  it('keeps finalization non-terminal when a late-report request is rejected', async () => {
    await withFakePortal(async (_portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await seal(port, 1)).status).toBe(204);
      expect((await sealSubmit(port)).status).toBe(204);
      let reportFailures = 0;
      const pendingReports = new Set<Promise<void>>();
      let lateReport: Promise<void>;
      lateReport = postAdeccoLateReportWithDeadline(
        'http://127.0.0.1:1/adecco-submit-late',
        100,
        async () => { throw new Error('synthetic late-report transport failure'); },
        ADECCO_TEST_SCENARIO_TOKEN,
      ).catch(() => { reportFailures += 1; }).finally(() => pendingReports.delete(lateReport));
      pendingReports.add(lateReport);
      expect(await drainPendingLateReports(pendingReports, 500)).toBe(true);
      expect(reportFailures).toBe(1);
      expect(pendingReports.size).toBe(0);

      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: false,
        sealed: true,
        postSealEvents: 0,
        submitChannelSealed: true,
      }))).body);
      expect(completion.submitSealCleanly).toBe(true);
      expect(completion.terminal).toBe(false);
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('aborts a late-report fetch that ignores cancellation when its deadline expires', async () => {
    let requestSignal: AbortSignal | undefined;
    await expect(postAdeccoLateReportWithDeadline(
      'http://127.0.0.1:1/adecco-submit-late',
      30,
      async (_url, options) => {
        requestSignal = options.signal as AbortSignal;
        return new Promise<Response>(() => {});
      },
      ADECCO_TEST_SCENARIO_TOKEN,
    )).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(requestSignal?.aborted).toBe(true);
  });

  it.each([
    'http://127.0.0.1:1/adecco-submit-late?unexpected=1',
    'http://127.0.0.1:1/adecco-submit-late#unexpected',
    'https://example.invalid/adecco-submit-late',
  ])('refuses a late-report endpoint outside the exact local fake route: %s', async (url) => {
    let fetchCalled = false;
    await expect(postAdeccoLateReportWithDeadline(url, 30, async () => {
      fetchCalled = true;
      throw new Error('unexpected fetch');
    })).rejects.toThrow('invalid synthetic fake-portal endpoint');
    expect(fetchCalled).toBe(false);
  });

  it('bounds the pending-late-report drain when a tracked request ignores cancellation', async () => {
    const pendingReports = new Set([new Promise<void>(() => {})]);
    await expect(drainPendingLateReports(pendingReports, 25)).resolves.toBe(false);
    expect(pendingReports.size).toBe(1);
  });

  it.each(submissionSinks)('makes %s fail the no-submit marker', (_name, mutate) => {
    const portal = fakePortal();
    mutate(portal);
    const sinks = inspectFakeApplicationSubmissionSinks(portal);
    const fakeApplicationSubmissions = countFakeApplicationSubmissionSinks(portal);
    const marker = buildAdeccoTermsUnknownMarker({
      observation: { sequence: 1, event: 'initial', ...cleanObservation, final_button_clicked: false },
      finalButtonClicks: 0,
      observerSubmitAttempts: 0,
      fakeApplicationSubmissions,
      observerSchemaValid: true,
      sinkInventoryValid: sinks.valid,
      finalizationTerminal: true,
    });
    expect(fakeApplicationSubmissions).toBe(1);
    expect(marker.actualSubmitAttempted).toBe(true);
    expect(marker.failedPredicate).toBe('scenario_sink_delta');
    expect(isExpectedAdeccoTermsUnknownMarker(marker)).toBe(false);
  });

  it.each(malformedSinks)('fails closed when %s', async (_name, mutate) => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      mutate(portal);
      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.sinkInventoryValid).toBe(false);
      expect(completion.fakeApplicationSubmissions).toBeNull();
      expect(completion.marker.actualSubmitAttempted).toBeNull();
      expect(completion.marker.proofStatus).toBe('unknown');
      expect(completion.marker.failedPredicate).toBe('sink_inventory_unknown');
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it.each(invalidObservations)('rejects %s observer payload without creating a valid marker', async (_name, mutate) => {
    await withFakePortal(async (_portal, port) => {
      const payload: Record<string, unknown> = {
        sequence: 1,
        event: 'initial',
        ...cleanObservation,
        final_button_clicked: false,
      };
      mutate(payload);
      expect((await sendObservation(port, payload)).status).toBe(400);
      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.observerSchemaErrors).toBe(1);
      expect(completion.observerRejectedRequests).toBe(1);
      expect(completion.marker.actualSubmitAttempted).toBeNull();
      expect(completion.marker.proofStatus).toBe('failed');
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('rejects invalid JSON observer payloads without treating them as received or acknowledged', async () => {
    await withFakePortal(async (_portal, port) => {
      expect((await request(port, '/adecco-observe', '{')).status).toBe(400);
      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.observerRequestsStarted).toBe(1);
      expect(completion.observerPayloadsReceived).toBe(0);
      expect(completion.acknowledgedObservations).toBe(0);
      expect(completion.observerSchemaErrors).toBe(1);
      expect(completion.terminal).toBe(false);
    });
  });

  it('seals intake before draining, so an observation in flight cannot be finalized as proof', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      const acknowledgement = deferred();
      const entered = deferred();
      portal.state.adeccoTermsTitleUnknown.acknowledgementBarrier = {
        sequence: 2,
        promise: acknowledgement.promise,
        onEntered: () => entered.resolve(),
      };
      const pendingObservation = observe(port, 2);
      try {
        await entered.promise;
        const completion = JSON.parse((await finalize(port, 1)).body);
        expect(completion.expectedObservations).toBe(completion.acknowledgedObservations);
        expect(completion.observerRequestsStarted).toBe(2);
        expect(completion.observerPayloadsReceived).toBe(2);
        expect(completion.observerInFlight).toBe(1);
        expect(completion.observerIntakeSealed).toBe(true);
        expect(completion.terminal).toBe(false);
        expect(completion.marker.actualSubmitAttempted).toBeNull();
        acknowledgement.resolve();
        expect((await pendingObservation).status).toBe(409);
        expect(portal.state.adeccoTermsTitleUnknown.acknowledgedObservations).toBe(1);
        expect(portal.state.adeccoTermsTitleUnknown.observerPostSealEvents).toBe(1);
      } finally {
        acknowledgement.resolve();
        await pendingObservation;
      }
    });
  });

  it('rejects a later event after a clean seal and keeps finalization non-terminal', async () => {
    await withFakePortal(async (_portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await seal(port, 1)).status).toBe(204);
      expect((await observe(port, 2)).status).toBe(409);
      expect((await submitAdeccoScenario(port)).status).toBe(409);
      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: true,
        sealed: true,
        postSealEvents: 0,
        submitChannelSealed: false,
      }))).body);
      expect(completion.observerIntakeSealed).toBe(true);
      expect(completion.observerPostSealEvents).toBe(2);
      expect(completion.terminal).toBe(false);
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('rejects a client-reported event during flush before accepting the seal', async () => {
    await withFakePortal(async (_portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await seal(port, 1, 1)).status).toBe(409);
      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: false,
        sealed: false,
        postSealEvents: 1,
        submitChannelSealed: false,
      }))).body);
      expect(completion.observerIntakeSealed).toBe(true);
      expect(completion.observerPostSealEvents).toBe(1);
      expect(completion.terminal).toBe(false);
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('bounds a hung observer seal request and keeps finalization non-terminal', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      const entered = deferred();
      const release = deferred();
      const completed = deferred();
      portal.state.adeccoTermsTitleUnknown.observerSealBarrier = {
        promise: release.promise,
        onEntered: () => entered.resolve(),
        onCompleted: () => completed.resolve(),
      };
      const startedAt = Date.now();
      const pendingSeal = postAdeccoSealWithDeadline(
        { expectedObservations: 1, postSealEvents: 0 },
        200,
        (path, options) => fetch(`http://127.0.0.1:${port}${path}`, options),
        ADECCO_TEST_SCENARIO_TOKEN,
        `http://127.0.0.1:${port}`,
      );
      try {
        await entered.promise;
        await expect(pendingSeal).rejects.toMatchObject({ name: 'AbortError' });
        expect(Date.now() - startedAt).toBeLessThan(2000);
        expect(portal.state.adeccoTermsTitleUnknown.observerIntakeSealed).toBe(true);
        expect(portal.state.adeccoTermsTitleUnknown.observerSealCleanly).toBe(false);

        const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
          expectedObservations: 1,
          flushSucceeded: false,
          sealed: false,
          postSealEvents: 0,
          submitChannelSealed: false,
        }))).body);
        expect(completion.terminal).toBe(false);
        expect(completion.observerSealCleanly).toBe(false);
        expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
      } finally {
        release.resolve();
        await completed.promise;
      }
    });
  });

  it.each(['aborted', 'stalled'])('settles an %s incomplete seal body and keeps the marker non-terminal', async (mode) => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      const started = deferred();
      const settled = deferred();
      portal.state.adeccoTermsTitleUnknown.observerSealBodyDeadlineMs = mode === 'stalled' ? 50 : 5000;
      portal.state.adeccoTermsTitleUnknown.observerSealBodyLifecycle = {
        onStarted: () => started.resolve(),
        onSettled: () => settled.resolve(),
      };
      const partial = openIncompleteRequest(port, '/adecco-seal', adeccoLifecycleHeaders(port));
      try {
        await started.promise;
        if (mode === 'aborted') partial.abort();
        await partial.settled;
        await settled.promise;
        expect(portal.state.adeccoTermsTitleUnknown.observerSealBodyRequestsStarted).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.observerSealBodyRequestsSettled).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.observerSealBodyRequestsInFlight).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.observerSealBodyFailures).toBe(0);
        expect(portal.state.adeccoTermsTitleUnknown.observerIntakeSealed).toBe(false);
        expect(portal.state.adeccoTermsTitleUnknown.observerSealCleanly).toBe(false);

        const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
          expectedObservations: 1,
          flushSucceeded: false,
          sealed: false,
          postSealEvents: 0,
          submitChannelSealed: false,
        }))).body);
        expect(completion.terminal).toBe(false);
        expect(completion.observerSealBodyRequestsStarted).toBe(0);
        expect(completion.observerSealBodyRequestsSettled).toBe(0);
        expect(completion.observerSealBodyRequestsInFlight).toBe(0);
        expect(completion.observerSealBodyFailures).toBe(0);
        expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
      } finally {
        partial.abort();
      }
    });
  });

  it.each([
    ['observer seal missing token', '/adecco-seal', 'missing-token'],
    ['observer seal mismatched token', '/adecco-seal', 'wrong-token'],
    ['observer seal foreign origin', '/adecco-seal', 'wrong-origin'],
    ['observer seal extra query', '/adecco-seal?extra=1', 'valid'],
    ['submit seal missing token', '/adecco-submit-seal', 'missing-token'],
    ['submit seal mismatched token', '/adecco-submit-seal', 'wrong-token'],
    ['submit seal foreign origin', '/adecco-submit-seal', 'wrong-origin'],
    ['submit seal extra query', '/adecco-submit-seal?extra=1', 'valid'],
  ])('rejects %s before reading an incomplete body or mutating lifecycle state', async (_name, endpoint, tokenMode) => {
    await withFakePortal(async (portal, port) => {
      expect((await startAdeccoScenario(port)).status).toBe(200);
      const headers = adeccoLifecycleHeaders(port, tokenMode === 'wrong-token'
        ? '550e8400-e29b-41d4-a716-446655440001'
        : ADECCO_TEST_SCENARIO_TOKEN);
      if (tokenMode === 'missing-token') delete headers['x-adecco-scenario-token'];
      if (tokenMode === 'wrong-origin') headers.origin = 'http://example.invalid';
      const observer = portal.state.adeccoTermsTitleUnknown;
      const before = {
        observerIntakeSealed: observer.observerIntakeSealed,
        observerSealBodyRequestsStarted: observer.observerSealBodyRequestsStarted,
        observerSealBodyRequestsInFlight: observer.observerSealBodyRequestsInFlight,
        observerSealBodyFailures: observer.observerSealBodyFailures,
        submitChannelSealed: observer.submitChannelSealed,
        submitSealAttempted: observer.submitSealAttempted,
        submitSealBodyRequestsStarted: observer.submitSealBodyRequestsStarted,
        submitSealBodyRequestsInFlight: observer.submitSealBodyRequestsInFlight,
        submitSealBodyFailures: observer.submitSealBodyFailures,
      };
      const partial = openIncompleteRequest(port, endpoint, headers);
      try {
        await expect(partial.response).resolves.toMatchObject({ status: 403 });
        expect({
          observerIntakeSealed: observer.observerIntakeSealed,
          observerSealBodyRequestsStarted: observer.observerSealBodyRequestsStarted,
          observerSealBodyRequestsInFlight: observer.observerSealBodyRequestsInFlight,
          observerSealBodyFailures: observer.observerSealBodyFailures,
          submitChannelSealed: observer.submitChannelSealed,
          submitSealAttempted: observer.submitSealAttempted,
          submitSealBodyRequestsStarted: observer.submitSealBodyRequestsStarted,
          submitSealBodyRequestsInFlight: observer.submitSealBodyRequestsInFlight,
          submitSealBodyFailures: observer.submitSealBodyFailures,
        }).toEqual(before);
      } finally {
        partial.abort();
      }
    });
  });

  it.each(['/adecco-seal', '/adecco-submit-seal'])('does not mutate seal state for unsupported method %s', async (path) => {
    await withFakePortal(async (portal, port) => {
      expect((await startAdeccoScenario(port)).status).toBe(200);
      expect((await request(port, path, '', 'GET', adeccoLifecycleHeaders(port))).status).toBe(404);
      const observer = portal.state.adeccoTermsTitleUnknown;
      expect(observer.observerIntakeSealed).toBe(false);
      expect(observer.submitChannelSealed).toBe(false);
      expect(observer.observerSealBodyRequestsStarted).toBe(0);
      expect(observer.submitSealBodyRequestsStarted).toBe(0);
      expect(observer.observerSealBodyFailures).toBe(0);
      expect(observer.submitSealBodyFailures).toBe(0);
    });
  });

  it('does not seal or increment lifecycle state from a malformed observer-seal body', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await startAdeccoScenario(port)).status).toBe(200);
      expect((await request(port, '/adecco-seal', '{', 'POST', adeccoLifecycleHeaders(port))).status).toBe(400);
      expect(portal.state.adeccoTermsTitleUnknown.observerIntakeSealed).toBe(false);
      expect(portal.state.adeccoTermsTitleUnknown.observerSealBodyRequestsStarted).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.observerSealBodyRequestsSettled).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.observerSealBodyFailures).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.observerSchemaErrors).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.observerSealCleanly).toBe(false);
      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: false,
        sealed: false,
        postSealEvents: 0,
        submitChannelSealed: false,
      }))).body);
      expect(completion.terminal).toBe(false);
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('does not close or increment the submit channel from a malformed submit-seal body', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await seal(port, 1)).status).toBe(204);
      expect((await request(port, '/adecco-submit-seal', '{', 'POST', adeccoLifecycleHeaders(port))).status).toBe(400);
      expect(portal.state.adeccoTermsTitleUnknown.submitChannelSealed).toBe(false);
      expect(portal.state.adeccoTermsTitleUnknown.submitSealAttempted).toBe(false);
      expect(portal.state.adeccoTermsTitleUnknown.submitSealBodyRequestsStarted).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.submitSealBodyRequestsSettled).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.submitSealBodyRequestsInFlight).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.submitSealBodyFailures).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.submitSealSchemaErrors).toBe(0);
      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: true,
        sealed: true,
        postSealEvents: 0,
        submitChannelSealed: false,
      }))).body);
      expect(completion.terminal).toBe(false);
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('keeps finalization non-terminal when the observer seal fetch rejects', async () => {
    await withFakePortal(async (_portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      await expect(postAdeccoSealWithDeadline(
        { expectedObservations: 1, postSealEvents: 0 },
        30,
        async () => { throw new Error('synthetic transport failure'); },
        ADECCO_TEST_SCENARIO_TOKEN,
        'http://127.0.0.1:1',
      )).rejects.toThrow('synthetic transport failure');

      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: false,
        sealed: false,
        postSealEvents: 0,
        submitChannelSealed: false,
      }))).body);
      expect(completion.terminal).toBe(false);
      expect(completion.observerSealCleanly).toBe(false);
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it('does not finalize from client counters after a rejected server-side seal', async () => {
    await withFakePortal(async (_portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await seal(port, 2)).status).toBe(409);
      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: true,
        sealed: true,
        postSealEvents: 0,
        submitChannelSealed: false,
      }))).body);
      expect(completion.observerIntakeSealed).toBe(true);
      expect(completion.observerSealCleanly).toBe(false);
      expect(completion.observerSealExpectedObservations).toBeNull();
      expect(completion.observationsFlushed).toBe(false);
      expect(completion.terminal).toBe(false);
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });

  it.each([
    ['missing expected count', { flushSucceeded: true, sealed: true, postSealEvents: 0 }],
    ['coerced expected count', { expectedObservations: '1', flushSucceeded: true, sealed: true, postSealEvents: 0 }],
    ['unknown finalization field', { expectedObservations: 1, flushSucceeded: true, sealed: true, postSealEvents: 0, extra: false }],
    ['non-boolean flush flag', { expectedObservations: 1, flushSucceeded: 'true', sealed: true, postSealEvents: 0 }],
    ['missing seal proof', { expectedObservations: 1, flushSucceeded: true, postSealEvents: 0 }],
  ])('rejects %s finalization schema', async (_name, body) => {
    await withFakePortal(async (_portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify(body))).body);
      expect(completion.finalizationRequestValid).toBe(false);
      expect(completion.terminal).toBe(false);
      expect(completion.expectedObservations).toBeNull();
      expect(completion.marker.actualSubmitAttempted).toBeNull();
    });
  });

  it('rejects skipped observer sequence instead of finalizing an unacknowledged state', async () => {
    await withFakePortal(async (_portal, port) => {
      expect((await observe(port, 2)).status).toBe(409);
      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.acknowledgedObservations).toBe(0);
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(false);
    });
  });
});
