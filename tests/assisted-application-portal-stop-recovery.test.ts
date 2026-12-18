import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  canPersistPortalStopRecovery,
  consumePortalStopRecovery,
  persistPortalStopRecovery,
  portalPassFrom,
  portalPassRecord,
  portalStopRecoveryKeyFromTitle,
  redactStopReport,
  stopIssue,
} from '../scripts/assisted-application/lib/portal/stop-report.mjs';
import { readPortalPass, reportPortalOutcome } from '../scripts/assisted-application/report-portal-stop.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'assisted-application-portal-stop-'));
  tempDirs.push(dir);
  return dir;
}

function writeJson(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value));
}

function pass(host: string, overrides: Record<string, unknown> = {}) {
  return {
    host,
    channel: 'successfactors',
    mode: 'submit',
    step: 7,
    stage: 'submitted',
    round: 2,
    ...overrides,
  };
}

function stop(host: string, path = '/career', reason = 'account') {
  return {
    host,
    path,
    reason,
    channel: 'successfactors',
    step: 3,
    recoveryReady: true,
    buttons: [],
    fields: [],
    errors: [],
    agent: [],
  };
}

const runUrl = 'https://github.com/example/repo/actions/runs/123';
const orderId = 'order-123';

function memorySubmissionStore(initial: unknown = null) {
  let record = initial === null ? {} : { portalStopRecovery: initial };
  let documentExists = true;
  let version = 0;
  let retries = 0;
  const ref = { path: 'assisted_applications/order-123/automation/submission' };
  const db = {
    runTransaction: async (callback: (transaction: any) => Promise<unknown>) => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        let readVersion: number | null = null;
        const writes: Array<{ target: unknown; patch: Record<string, unknown> }> = [];
        const transaction = {
          get: async (target: unknown) => {
            if (target !== ref) return { exists: false, data: () => ({}) };
            readVersion ??= version;
            if (!documentExists) return { exists: false, data: () => ({}) };
            const snapshot = { ...record };
            return { exists: true, data: () => ({ ...snapshot }) };
          },
          set: (target: unknown, patch: Record<string, unknown>) => writes.push({ target, patch }),
        };
        const result = await callback(transaction);
        if (readVersion !== null && readVersion !== version) {
          retries += 1;
          continue;
        }
        for (const write of writes) {
          if (write.target === ref) {
            record = { ...record, ...write.patch };
            documentExists = true;
          }
        }
        if (writes.length) version += 1;
        return result;
      }
      throw new Error('memory_transaction_contention');
    },
  };
  return {
    db,
    ref,
    read: () => ({ ...record }),
    retries: () => retries,
    removeDocument: () => { documentExists = false; record = {}; version += 1; },
  };
}

function recoveryCallbacks(recovery: unknown, consume = vi.fn(() => true)) {
  return {
    readPendingRecovery: vi.fn(async () => ({ recovery })),
    consumeRecovery: consume,
  };
}

describe('recupero delle issue portal-stop', () => {
  it('serializza una sola receipt candidate-free per posting_mismatch', () => {
    const candidate = 'Maria-Rossi';
    const raw = {
      host: 'jobs.example',
      path: `/de/job/${candidate}`,
      reason: 'posting_mismatch',
      channel: 'employer_site',
      step: 1,
      buttons: ['Jetzt bewerben'],
      fields: [],
      errors: [],
      agent: [],
      receipt: {
        url: `https://jobs.example/de/job/${candidate}?candidate=${candidate}#apply`,
        cta: {
          label: `Jetzt bewerben — ${candidate} https://jobs.example/private/${candidate}`,
          fingerprint: `sha256:${'a'.repeat(64)}`,
          candidate,
        },
        binding: { status: 'bound', via: 'posting_route', candidate, url: `https://jobs.example/${candidate}` },
        decision: { result: 'mismatch', via: 'form_posting_match', candidate },
      },
    };

    const clean = redactStopReport(raw, [candidate]);
    expect([clean.receipt].filter(Boolean)).toHaveLength(1);
    expect(clean.receipt).toEqual({
      path: '/de/job/*',
      cta: {
        label: 'Jetzt bewerben — [dato del candidato] [url]',
        fingerprint: `sha256:${'a'.repeat(64)}`,
      },
      binding: { status: 'bound', via: 'posting_route' },
      decision: { result: 'mismatch', via: 'form_posting_match' },
    });
    expect(redactStopReport(clean)).toEqual(clean);

    const serialized = JSON.stringify(clean);
    expect(serialized).not.toContain(candidate);
    expect(serialized).not.toContain('https://');
    expect(serialized).not.toContain('candidate=');
    const issue = stopIssue(clean);
    expect(issue.description).toContain('### Receipt candidate-free');
    expect(issue.description).toContain('`/de/job/*`');
    expect(issue.description).not.toContain(candidate);
    expect(issue.description).not.toContain('https://jobs.example');
  });

  it('non crea recovery key per reason code non allowlisted', () => {
    const issue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'unknown_reason')));
    expect(issue).not.toHaveProperty('recoveryKey');
    expect(issue.title).toMatch(/^\[portal-stop-unclassified\] \[source-key:[a-f0-9]{64}\]/u);
    expect(issue.dedupKey).toMatch(/^\[portal-stop-unclassified\] \[source-key:[a-f0-9]{64}\] /u);
    expect(issue.title).not.toContain('unknown_reason');
    expect(issue.description).not.toContain('unknown_reason');
    expect(issue.description).toContain('classificazione automatica non disponibile');
    expect(issue.description).toContain('verificare manualmente l’evidenza del run');
  });

  it('non pubblica un titolo keyed se il pending Firestore non è stato confermato', () => {
    const issue = stopIssue({ ...redactStopReport(stop('career5.successfactors.eu', '/career', 'account')), recoveryReady: false });
    expect(issue).not.toHaveProperty('recoveryKey');
    expect(issue.title).toMatch(/^\[portal-stop-unclassified\] /u);
    expect(issue.description).toContain('classificazione automatica non disponibile');
  });

  it('tiene la recovery key prima dell’host anche quando il titolo viene troncato a 200 caratteri', () => {
    const longHost = [ 'a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61) ].join('.');
    expect(longHost).toHaveLength(253);
    const issue = stopIssue(redactStopReport(stop(longHost, '/apply', 'account')));
    expect(issue.title).toHaveLength(200);
    expect(issue.title).toBe(`[portal-stop] [recovery-key:${issue.recoveryKey}] ${longHost}: account del portale su /apply`.slice(0, 200));
    expect(portalStopRecoveryKeyFromTitle(issue.title)).toBe(issue.recoveryKey);
    expect(portalStopRecoveryKeyFromTitle(`${issue.title} [recovery-key:${issue.recoveryKey}]`)).toBe('');
    expect(portalStopRecoveryKeyFromTitle(`[portal-stop] ${longHost}: [recovery-key:${issue.recoveryKey}] old order`)).toBe('');
  });

  it('un dry-run può preparare il recupero per un submit successivo ma non produce un pass chiudibile', async () => {
    const issue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career/12345', 'account')));
    expect(canPersistPortalStopRecovery({ mode: 'dry_run', key: issue.recoveryKey, round: 2, submissionRef: {} })).toBe(true);
    expect(canPersistPortalStopRecovery({ mode: 'submit', key: issue.recoveryKey, round: 2, submissionRef: {} })).toBe(true);
    expect(canPersistPortalStopRecovery({ mode: 'draft', key: issue.recoveryKey, round: 2, submissionRef: {} })).toBe(false);
    expect(canPersistPortalStopRecovery({ mode: 'dry_run', key: issue.recoveryKey, round: 2 })).toBe(false);

    const store = memorySubmissionStore();
    expect(await persistPortalStopRecovery({ db: store.db, submissionRef: store.ref, key: issue.recoveryKey, round: 2 })).toBe(true);
    const pendingRecovery = store.read().portalStopRecovery;
    const dryPass = portalPassFrom({
      applyUrl: 'https://career5.successfactors.eu/career/12345',
      channel: 'successfactors',
      event: { type: 'dry_run_ready' },
      evidence: { steps: [{}, {}], finalButton: { label: 'Invia' } },
      dryRun: true,
      pendingRecovery,
      round: 2,
    });
    expect(dryPass).toMatchObject({ stage: 'final_review' });
    expect(dryPass).not.toHaveProperty('portalStopKey');

    const submitPass = portalPassFrom({
      applyUrl: 'https://career5.successfactors.eu/career/12345',
      channel: 'successfactors',
      event: { type: 'submit_succeeded' },
      evidence: { finalUrl: 'https://career5.successfactors.eu/confirmation', steps: [{}, {}] },
      dryRun: false,
      pendingRecovery,
      round: 2,
    });
    expect(submitPass).toMatchObject({ stage: 'submitted', portalStopKey: issue.recoveryKey, round: 2 });
  });

  it('crea in modo transazionale il record submission assente al primo dry-run', async () => {
    const key = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career/12345', 'account'))).recoveryKey;
    const store = memorySubmissionStore();
    store.removeDocument();
    expect(await persistPortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 1 })).toBe(true);
    expect(store.read()).toEqual({ portalStopRecovery: { key, round: 1 } });
  });

  it('persist key transazionalmente senza sovrascrivere stop diversi e avanza solo il round dello stesso stop', async () => {
    const key = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account'))).recoveryKey;
    const otherKey = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'portal_needs_candidate'))).recoveryKey;
    const store = memorySubmissionStore();

    const results = await Promise.all([
      persistPortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 1 }),
      persistPortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 1 }),
    ]);
    expect(results).toEqual([true, true]);
    expect(store.retries()).toBeGreaterThan(0);
    expect(store.read()).toEqual({ portalStopRecovery: { key, round: 1 } });
    expect(await persistPortalStopRecovery({ db: store.db, submissionRef: store.ref, key: otherKey, round: 2 })).toBe(false);
    expect(await persistPortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 0 })).toBe(false);
    expect(await persistPortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 3 })).toBe(true);
    expect(await persistPortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 2 })).toBe(false);
    expect(store.read()).toEqual({ portalStopRecovery: { key, round: 3 } });
    expect(JSON.stringify(store.read())).not.toContain('/career');
  });

  it('consuma il pending con compare-and-set esatto e tollera la redelivery dopo il consume', async () => {
    const key = 'a'.repeat(64);
    const store = memorySubmissionStore({ key, round: 2 });
    expect(await consumePortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 1 })).toBe(false);
    expect(await consumePortalStopRecovery({ db: store.db, submissionRef: store.ref, key: 'b'.repeat(64), round: 2 })).toBe(false);
    expect(store.read()).toEqual({ portalStopRecovery: { key, round: 2 } });
    expect(await consumePortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 2 })).toBe(true);
    expect(store.read()).toEqual({ portalStopRecovery: null });
    expect(await consumePortalStopRecovery({ db: store.db, submissionRef: store.ref, key, round: 2 })).toBe(true);
  });

  it('non inventa una decisione di mismatch da una receipt incompleta o incoerente', () => {
    const base = {
      host: 'jobs.example', path: '/de/job/*', reason: 'posting_mismatch', channel: 'employer_site', step: 1,
      buttons: [], fields: [], errors: [], agent: [],
      receipt: {
        path: '/de/job/*',
        cta: { label: 'Jetzt bewerben', fingerprint: 'b'.repeat(64) },
        binding: { status: 'bound', via: 'posting_route' },
        decision: { result: 'match', via: 'form_posting_match' },
      },
    };
    expect(redactStopReport(base)).not.toHaveProperty('receipt');
    expect(redactStopReport({ ...base, receipt: { ...base.receipt, decision: undefined } })).not.toHaveProperty('receipt');
  });

  it('emette il pass solo dopo il segnale del runner e lo scrive senza dati personali', () => {
    const submitted = portalPassFrom({
      applyUrl: 'https://career5.successfactors.eu/career/apply/123',
      channel: 'successfactors',
      event: { type: 'submit_succeeded' },
      evidence: { finalUrl: 'https://career5.successfactors.eu/confirmation', steps: [{}, {}, {}] },
      dryRun: false,
      round: 2,
    });
    expect(submitted).toEqual({ host: 'career5.successfactors.eu', channel: 'successfactors', step: 3, stage: 'submitted', round: 2 });
    expect(portalPassFrom({
      applyUrl: 'https://career5.successfactors.eu/career/apply/123',
      channel: 'successfactors',
      event: { type: 'dry_run_ready' },
      evidence: { finalButton: { label: 'Invia' }, steps: [{}, {}, {}, {}] },
      dryRun: true,
      round: 2,
    })).toMatchObject({ host: 'career5.successfactors.eu', step: 4, stage: 'final_review' });
    expect(portalPassFrom({
      applyUrl: 'https://career5.successfactors.eu/career/apply/123',
      channel: 'successfactors',
      event: { type: 'submit_failed' },
      evidence: { steps: [{}, {}] },
      dryRun: false,
    })).toBeNull();

    const dir = fixture();
    const file = join(dir, 'portal-pass.json');
    writeFileSync(file, JSON.stringify(portalPassRecord(submitted, 'submit')));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ host: 'career5.successfactors.eu', channel: 'successfactors', mode: 'submit', step: 3, stage: 'submitted', round: 2 });
    expect(readPortalPass(file)).toEqual(expect.objectContaining({ host: 'career5.successfactors.eu', mode: 'submit' }));
  });

  it('serializza e rilegge una chiave issue esatta senza valori di route', () => {
    const issue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career/12345', 'account')));
    const marker = portalPassRecord(pass('career5.successfactors.eu', { portalStopKey: issue.recoveryKey }), 'submit');
    const dir = fixture();
    const file = join(dir, 'portal-pass.json');
    writeJson(file, marker);
    expect(marker.portalStopKey).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(marker)).not.toContain('/career');
    expect(readPortalPass(file)).toEqual(expect.objectContaining({ portalStopKey: issue.recoveryKey }));
    writeJson(file, { ...marker, portalStopKey: 'not-a-hash' });
    expect(readPortalPass(file)).toBeNull();
  });

  it('collega stop, submission pending, pass sulla route esatta, issue e consume CAS', async () => {
    const cleanStop = redactStopReport(stop('career5.successfactors.eu', '/career/12345', 'account'));
    const issue = stopIssue(cleanStop);
    const store = memorySubmissionStore();
    const submissionRef = store.ref;
    expect(await persistPortalStopRecovery({ db: store.db, submissionRef, key: issue.recoveryKey, round: 2 })).toBe(true);
    expect(store.read()).toEqual({ portalStopRecovery: { key: issue.recoveryKey, round: 2 } });

    const success = {
      channel: 'successfactors',
      event: { type: 'submit_succeeded' },
      evidence: { finalUrl: 'https://career5.successfactors.eu/confirmation', steps: [{}, {}] },
      dryRun: false,
      pendingRecovery: store.read().portalStopRecovery,
      round: 2,
    };
    const routeMismatch = portalPassFrom({ applyUrl: 'https://career5.successfactors.eu/quick-apply/99', ...success });
    expect(routeMismatch).not.toHaveProperty('portalStopKey');
    const staleRound = portalPassFrom({ applyUrl: 'https://career5.successfactors.eu/career/67890', ...success, round: 3 });
    expect(staleRound).not.toHaveProperty('portalStopKey');
    for (const applyUrl of [
      'http://career5.successfactors.eu/career/67890',
      'https://user@career5.successfactors.eu/career/67890',
      'https://career5.successfactors.eu/career/67890#other',
    ]) {
      expect(portalPassFrom({ applyUrl, ...success })).not.toHaveProperty('portalStopKey');
    }
    const submitted = portalPassFrom({ applyUrl: 'https://career5.successfactors.eu/career/67890', ...success });
    expect(submitted).toMatchObject({ portalStopKey: issue.recoveryKey, round: 2, stage: 'submitted' });

    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    writeJson(portalPass, portalPassRecord(submitted!, 'submit'));
    const marker = readPortalPass(portalPass);
    expect(marker).toMatchObject({ portalStopKey: issue.recoveryKey, round: 2 });
    const consumeRecovery = vi.fn((input) => consumePortalStopRecovery(input));
    const result = await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      readPendingRecovery: async () => ({ db: store.db, submissionRef, recovery: store.read().portalStopRecovery }),
      findOpenIssues: async () => [{ number: 22, title: issue.title }],
      findClosedIssues: async () => [],
      resolveIssueByNumber: async () => ({ persisted: true }),
      consumeRecovery,
      createIssue: vi.fn(),
    });
    expect(result).toMatchObject({ action: 'recovered', closed: 1, consumed: true });
    expect(consumeRecovery).toHaveBeenCalledWith(expect.objectContaining({ key: issue.recoveryKey, round: 2 }));
    expect(store.read()).toEqual({ portalStopRecovery: null });
    expect(JSON.stringify(marker)).not.toContain('/career');
  });

  it('consuma in modo idempotente se la issue era già chiusa prima del CAS precedente', async () => {
    const issue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account')));
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    writeJson(portalPass, pass('career5.successfactors.eu', { portalStopKey: issue.recoveryKey }));
    const recovery = recoveryCallbacks({ key: issue.recoveryKey, round: 2 });
    const resolveIssueByNumber = vi.fn();
    const result = await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      findOpenIssues: vi.fn(() => []),
      findClosedIssues: vi.fn(() => [
        { number: 21, title: issue.title },
        { number: 22, title: issue.title },
      ]),
      resolveIssueByNumber,
      createIssue: vi.fn(),
      ...recovery,
    });
    expect(result).toMatchObject({ action: 'recovered', closed: 0, alreadyClosed: true, consumed: true });
    expect(resolveIssueByNumber).not.toHaveBeenCalled();
    expect(recovery.consumeRecovery).toHaveBeenCalledTimes(1);
  });

  it('chiude l’unica issue aperta anche se esistono generazioni chiuse della stessa key', async () => {
    const issue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account')));
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    writeJson(portalPass, pass('career5.successfactors.eu', { portalStopKey: issue.recoveryKey }));
    const recovery = recoveryCallbacks({ key: issue.recoveryKey, round: 2 });
    const resolveIssueByNumber = vi.fn(async () => ({ persisted: true }));

    const result = await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      findOpenIssues: vi.fn(() => [{ number: 31, title: issue.title }]),
      findClosedIssues: vi.fn(() => [
        { number: 29, title: issue.title },
        { number: 30, title: issue.title },
      ]),
      resolveIssueByNumber,
      createIssue: vi.fn(),
      ...recovery,
    });

    expect(result).toMatchObject({ action: 'recovered', closed: 1, consumed: true });
    expect(resolveIssueByNumber).toHaveBeenCalledWith(31, expect.objectContaining({ expectedTitle: issue.title }));
  });

  it('resta fail-closed quando ci sono più issue aperte con la stessa key', async () => {
    const issue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account')));
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    writeJson(portalPass, pass('career5.successfactors.eu', { portalStopKey: issue.recoveryKey }));
    const recovery = recoveryCallbacks({ key: issue.recoveryKey, round: 2 });
    const resolveIssueByNumber = vi.fn();

    const result = await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      findOpenIssues: vi.fn(() => [
        { number: 31, title: issue.title },
        { number: 32, title: issue.title },
      ]),
      findClosedIssues: vi.fn(() => [{ number: 29, title: issue.title }]),
      resolveIssueByNumber,
      createIssue: vi.fn(),
      ...recovery,
    });

    expect(result).toMatchObject({ action: 'recovered', closed: 0, skipped: 'multiple-matching-open-issues' });
    expect(resolveIssueByNumber).not.toHaveBeenCalled();
    expect(recovery.consumeRecovery).not.toHaveBeenCalled();
  });

  it('non cerca né consuma se la submission è passata a un round più nuovo', async () => {
    const issue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account')));
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    writeJson(portalPass, pass('career5.successfactors.eu', { portalStopKey: issue.recoveryKey, round: 2 }));
    const recovery = recoveryCallbacks({ key: issue.recoveryKey, round: 3 });
    const findOpenIssues = vi.fn(() => [{ number: 23, title: issue.title }]);
    const resolveIssueByNumber = vi.fn();

    const result = await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      findOpenIssues,
      findClosedIssues: vi.fn(() => []),
      resolveIssueByNumber,
      createIssue: vi.fn(),
      ...recovery,
    });

    expect(result).toMatchObject({ action: 'recovered', closed: 0, skipped: 'recovery-record-mismatch' });
    expect(findOpenIssues).not.toHaveBeenCalled();
    expect(resolveIssueByNumber).not.toHaveBeenCalled();
    expect(recovery.consumeRecovery).not.toHaveBeenCalled();
  });

  it('non consuma la key quando il resolve non persiste la chiusura', async () => {
    const issue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account')));
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    writeJson(portalPass, pass('career5.successfactors.eu', { portalStopKey: issue.recoveryKey }));
    const recovery = recoveryCallbacks({ key: issue.recoveryKey, round: 2 });

    const result = await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      findOpenIssues: vi.fn(() => [{ number: 24, title: issue.title }]),
      findClosedIssues: vi.fn(() => []),
      resolveIssueByNumber: vi.fn(async () => ({ persisted: false, skipped: 'not-open' })),
      createIssue: vi.fn(),
      ...recovery,
    });

    expect(result).toMatchObject({ action: 'recovered', closed: 0 });
    expect(recovery.consumeRecovery).not.toHaveBeenCalled();
  });

  it('chiude solo la issue con la stessa chiave, non altre issue dello stesso host o reason', async () => {
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    const targetIssue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account')));
    const otherRoute = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/quick-apply', 'account')));
    const otherReason = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'portal_needs_candidate')));
    writeJson(portalPass, pass('career5.successfactors.eu', { portalStopKey: targetIssue.recoveryKey }));
    const findOpenIssues = vi.fn(() => ([
      { number: 11914, title: targetIssue.title, url: 'issue-url' },
      { number: 11915, title: otherRoute.title, url: 'issue-url' },
      { number: 11916, title: otherReason.title, url: 'issue-url' },
    ]));
    const resolveIssueByNumber = vi.fn((_issueNumber: number, _context: { preface?: string }) => ({ number: 11914, persisted: true }));

    const recovery = recoveryCallbacks({ key: targetIssue.recoveryKey, round: 2 });
    await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      findOpenIssues,
      findClosedIssues: vi.fn(() => []),
      resolveIssueByNumber,
      createIssue: vi.fn(),
      ...recovery,
    });

    expect(findOpenIssues).toHaveBeenCalledWith(`[portal-stop] [recovery-key:${targetIssue.recoveryKey}] `);
    expect(resolveIssueByNumber).toHaveBeenCalledWith(11914, expect.objectContaining({
      expectedTitle: targetIssue.title,
      runUrl,
      preface: expect.stringContaining('career5.successfactors.eu'),
    }));
    expect(resolveIssueByNumber.mock.calls[0][1].preface).toContain('submit');
    expect(resolveIssueByNumber.mock.calls[0][1].preface).toContain('7');
    expect(recovery.consumeRecovery).toHaveBeenCalledWith(expect.objectContaining({ key: targetIssue.recoveryKey, round: 2 }));
  });

  it('non chiude l’host B quando il pass riguarda l’host A', async () => {
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    const hostAIssue = stopIssue(redactStopReport(stop('host-a.example', '/apply', 'account')));
    const hostBIssue = stopIssue(redactStopReport(stop('host-b.example', '/apply', 'account')));
    writeJson(portalPass, pass('host-a.example', { portalStopKey: hostAIssue.recoveryKey }));
    const resolveIssueByNumber = vi.fn(() => ({ persisted: true }));

    const recovery = recoveryCallbacks({ key: hostAIssue.recoveryKey, round: 2 });
    await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      findOpenIssues: vi.fn(() => [
        { number: 10, title: hostAIssue.title },
        { number: 11, title: hostBIssue.title },
      ]),
      findClosedIssues: vi.fn(() => []),
      resolveIssueByNumber,
      createIssue: vi.fn(),
      ...recovery,
    });

    expect(resolveIssueByNumber).toHaveBeenCalledTimes(1);
    expect(resolveIssueByNumber).toHaveBeenCalledWith(10, expect.any(Object));
  });

  it('non cerca né chiude issue portal-stop quando il marker non porta una recovery key', async () => {
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    writeJson(portalPass, pass('career5.successfactors.eu'));
    const findOpenIssues = vi.fn(() => [{ number: 10, title: '[portal-stop] career5.successfactors.eu: legacy issue' }]);
    const resolveIssueByNumber = vi.fn();

    const result = await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      runUrl,
      findOpenIssues,
      resolveIssueByNumber,
      createIssue: vi.fn(),
    });

    expect(result).toMatchObject({ action: 'recovered', closed: 0, skipped: 'missing-recovery-key' });
    expect(findOpenIssues).not.toHaveBeenCalled();
    expect(resolveIssueByNumber).not.toHaveBeenCalled();
  });

  it('non chiude lo stesso host quando la run ha prodotto uno stop report', async () => {
    const dir = fixture();
    const stopReport = join(dir, 'portal-stop.json');
    const portalPass = join(dir, 'portal-pass.json');
    writeJson(stopReport, stop('career5.successfactors.eu'));
    writeJson(portalPass, pass('career5.successfactors.eu'));
    const createIssue = vi.fn(async () => ({ number: 120, persisted: true }));
    const resolveIssueByNumber = vi.fn();

    await reportPortalOutcome({
      stopReportFile: stopReport,
      portalPassFile: portalPass,
      runUrl,
      findOpenIssues: vi.fn(),
      resolveIssueByNumber,
      createIssue,
    });

    expect(createIssue).toHaveBeenCalledTimes(1);
    expect(resolveIssueByNumber).not.toHaveBeenCalled();
  });

  it('senza stop report né portal pass non effettua chiamate', async () => {
    const dir = fixture();
    const findOpenIssues = vi.fn();
    const resolveIssueByNumber = vi.fn();
    const createIssue = vi.fn();

    await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: join(dir, 'missing-pass.json'),
      runUrl,
      findOpenIssues,
      resolveIssueByNumber,
      createIssue,
    });

    expect(findOpenIssues).not.toHaveBeenCalled();
    expect(resolveIssueByNumber).not.toHaveBeenCalled();
    expect(createIssue).not.toHaveBeenCalled();
  });

  it('resta fail-closed quando più issue portano la stessa chiave esatta', async () => {
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    const targetIssue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account')));
    writeJson(portalPass, pass('career5.successfactors.eu', { portalStopKey: targetIssue.recoveryKey }));
    const resolveIssueByNumber = vi.fn(() => ({ persisted: true }));
    const issues = [
      { number: 12092, title: targetIssue.title },
      { number: 11914, title: targetIssue.title },
      { number: 11917, title: stopIssue(redactStopReport(stop('career5.successfactors.eu', '/other', 'account'))).title },
    ];

    const recovery = recoveryCallbacks({ key: targetIssue.recoveryKey, round: 2 });
    await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      orderId,
      runUrl,
      findOpenIssues: vi.fn(() => issues),
      findClosedIssues: vi.fn(() => [{ number: 11913, title: targetIssue.title }]),
      resolveIssueByNumber,
      createIssue: vi.fn(),
      ...recovery,
    });

    expect(resolveIssueByNumber).not.toHaveBeenCalled();
    expect(recovery.consumeRecovery).not.toHaveBeenCalled();
  });
});
