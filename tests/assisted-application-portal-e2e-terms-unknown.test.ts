import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  buildAdeccoTermsUnknownMarker,
  countFakeApplicationSubmissionSinks,
  fakePortal,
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
  return request(port, '/adecco-observe', JSON.stringify({
    sequence,
    event: finalButtonClicked ? 'final-button-click' : 'change',
    ...fields,
    final_button_clicked: finalButtonClicked,
  }));
}

async function finalize(port: number, expectedObservations: number, flushSucceeded = true): Promise<Reply> {
  return request(port, '/adecco-finalize', JSON.stringify({ expectedObservations, flushSucceeded }));
}

const submissionSinks: Array<[string, (portal: ReturnType<typeof fakePortal>) => void]> = [
  ['application submissions', (portal) => { portal.state.applications.push({}); }],
  ['widget application submissions', (portal) => { portal.state.widgetApplications.push({}); }],
  ['agent final clicks', (portal) => { portal.state.agentFinalClicks += 1; }],
  ['agent unbound submissions', (portal) => { portal.state.agentUnboundSubmissions += 1; }],
  ['Gravity Forms submissions', (portal) => { portal.state.gravityApplication.submissions += 1; }],
  ['RHB submissions', (portal) => { portal.state.rhbApplications.push({}); }],
  ['SIX submissions', (portal) => { portal.state.sixApplications.push({}); }],
  ['summary submissions', (portal) => { portal.state.summarySubmissions += 1; }],
  ['registration requests', (portal) => { portal.state.registrationRequests += 1; }],
  ['Adecco submissions', (portal) => { portal.state.adeccoTermsTitleUnknown.submitAttempts += 1; }],
  ['Coop submissions', (portal) => { portal.coop.applications.push({}); }],
  ['Coop privacy submissions', (portal) => { portal.coop.applicationPrivacySubmissions.push('1'); }],
  ['SuccessFactors submissions', (portal) => { portal.successFactorsCustom.applications.push({}); }],
  ['Umantis submissions', (portal) => { portal.umantis.applications.push({}); }],
  ['Workday registrations', (portal) => { portal.workday.registrations += 1; }],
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
    const fakeApplicationSubmissions = countFakeApplicationSubmissionSinks(portal);
    const marker = buildAdeccoTermsUnknownMarker({ observation: cleanObservation, fakeApplicationSubmissions });
    expect(fakeApplicationSubmissions).toBe(1);
    expect(marker.submit_attempted).toBe(true);
    expect(isExpectedAdeccoTermsUnknownMarker(marker)).toBe(false);
  });

  it('does not finalize as terminal when an observer acknowledgement is delayed', async () => {
    await withFakePortal(async (portal, port) => {
      portal.state.adeccoTermsTitleUnknown.acknowledgementDelayMs = 1000;
      const pendingObservation = observe(port, 1);
      const deadline = Date.now() + 2000;
      while (portal.state.adeccoTermsTitleUnknown.observerPayloadsReceived < 1 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(portal.state.adeccoTermsTitleUnknown.observerPayloadsReceived).toBe(1);

      const completion = JSON.parse((await finalize(port, 1)).body);
      expect(completion.terminal).toBe(false);
      expect(completion.observationsFlushed).toBe(false);
      expect(completion.acknowledgedObservations).toBe(0);
      expect((await pendingObservation).status).toBe(409);
      expect(portal.state.adeccoTermsTitleUnknown.acknowledgedObservations).toBe(0);
      expect(portal.state.adeccoTermsTitleUnknown.marker).toEqual(completion.marker);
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
