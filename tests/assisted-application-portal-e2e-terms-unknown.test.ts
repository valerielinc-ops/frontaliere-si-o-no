import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  buildAdeccoTermsUnknownMarker,
  countFakeApplicationSubmissionSinks,
  fakePortal,
  inspectFakeApplicationSubmissionSinks,
  isExpectedAdeccoTermsUnknownMarker,
} from '../scripts/assisted-application/portal-e2e.mjs';

const cleanObservation = {
  terms_checked: true,
  title_selected: false,
  marketing_checked: false,
  submit_attempted: false,
};

type Reply = { status: number; body: string };

function request(port: number, path: string, body = '', method = 'POST'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: body ? {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      } : undefined,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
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
  return sendObservation(port, {
    sequence,
    event: finalButtonClicked ? 'final-button-click' : sequence === 1 ? 'initial' : 'change',
    ...fields,
    final_button_clicked: finalButtonClicked,
  });
}

async function sendObservation(port: number, observation: unknown): Promise<Reply> {
  return request(port, '/adecco-observe', JSON.stringify(observation));
}

async function seal(port: number, expectedObservations: number, postSealEvents = 0): Promise<Reply> {
  return request(port, '/adecco-seal', JSON.stringify({ expectedObservations, postSealEvents }));
}

async function finalize(port: number, expectedObservations: number, flushSucceeded = true): Promise<Reply> {
  const sealReply = await seal(port, expectedObservations);
  return request(port, '/adecco-finalize', JSON.stringify({
    expectedObservations,
    flushSucceeded,
    sealed: sealReply.status === 204,
    postSealEvents: 0,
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
        marker: {
          scenario: 'terms-title-unknown',
          terms_checked: true,
          title: 'unknown',
          marketing_checked: false,
          submit_attempted: false,
        },
        finalButtonClicks: 0,
        observerSubmitAttempts: 0,
        submitAttempts: 0,
        fakeApplicationSubmissions: 0,
        registrationRequests: 0,
      });
      expect(isExpectedAdeccoTermsUnknownMarker(completion.marker)).toBe(true);

      expect((await observe(port, 2, cleanObservation, true)).status).toBe(409);
      expect((await request(port, '/adecco-submit')).status).toBe(409);
      expect(portal.state.adeccoTermsTitleUnknown.marker).toEqual(completion.marker);
      expect(portal.state.adeccoTermsTitleUnknown.finalButtonClicks).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.lateSubmitAttempts).toBe(1);
    });
  });

  it('marks a final-button click and a real submit attempt as a failed no-submit marker', async () => {
    await withFakePortal(async (portal, port) => {
      expect((await observe(port, 1)).status).toBe(204);
      expect((await observe(port, 2, { ...cleanObservation, submit_attempted: true }, true)).status).toBe(204);
      const clickCompletion = JSON.parse((await finalize(port, 2)).body);
      expect(clickCompletion.marker.submit_attempted).toBe(true);
      expect(clickCompletion.finalButtonClicks).toBe(1);
      expect(isExpectedAdeccoTermsUnknownMarker(clickCompletion.marker)).toBe(false);

      const second = fakePortal();
      await new Promise<void>((resolve) => second.server.listen(0, '127.0.0.1', resolve));
      const secondPort = (second.server.address() as AddressInfo).port;
      try {
        expect((await observe(secondPort, 1)).status).toBe(204);
        expect((await request(secondPort, '/adecco-submit')).status).toBe(200);
        const submitCompletion = JSON.parse((await finalize(secondPort, 1)).body);
        expect(submitCompletion.marker.submit_attempted).toBe(true);
        expect(submitCompletion.submitAttempts).toBe(1);
        expect(isExpectedAdeccoTermsUnknownMarker(submitCompletion.marker)).toBe(false);
      } finally {
        await new Promise<void>((resolve, reject) => second.server.close((error) => error ? reject(error) : resolve()));
      }
      expect(portal.state.adeccoTermsTitleUnknown.marker?.submit_attempted).toBe(true);
    });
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
    expect(marker.submit_attempted).toBe(true);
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
      expect(completion.marker.submit_attempted).toBe(true);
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
      expect(completion.marker.submit_attempted).toBe(true);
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
        expect(completion.marker.submit_attempted).toBe(true);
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
      expect((await request(port, '/adecco-submit')).status).toBe(409);
      const completion = JSON.parse((await request(port, '/adecco-finalize', JSON.stringify({
        expectedObservations: 1,
        flushSucceeded: true,
        sealed: true,
        postSealEvents: 0,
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
      }))).body);
      expect(completion.observerIntakeSealed).toBe(true);
      expect(completion.observerPostSealEvents).toBe(1);
      expect(completion.terminal).toBe(false);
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
      expect(completion.marker.submit_attempted).toBe(true);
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
