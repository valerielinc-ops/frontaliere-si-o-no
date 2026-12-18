import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { portalPassFrom, portalPassRecord, redactStopReport, stopIssue } from '../scripts/assisted-application/lib/portal/stop-report.mjs';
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
    buttons: [],
    fields: [],
    errors: [],
    agent: [],
  };
}

const runUrl = 'https://github.com/example/repo/actions/runs/123';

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
    expect(issue.title).not.toContain('[recovery-key:');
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
    });
    expect(submitted).toEqual({ host: 'career5.successfactors.eu', channel: 'successfactors', step: 3, stage: 'submitted' });
    expect(portalPassFrom({
      applyUrl: 'https://career5.successfactors.eu/career/apply/123',
      channel: 'successfactors',
      event: { type: 'dry_run_ready' },
      evidence: { finalButton: { label: 'Invia' }, steps: [{}, {}, {}, {}] },
      dryRun: true,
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
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ host: 'career5.successfactors.eu', channel: 'successfactors', mode: 'submit', step: 3, stage: 'submitted' });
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
    const resolveIssueByNumber = vi.fn(() => ({ number: 11914, persisted: true }));

    await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      runUrl,
      findOpenIssues,
      resolveIssueByNumber,
      createIssue: vi.fn(),
    });

    expect(findOpenIssues).toHaveBeenCalledWith('[portal-stop] career5.successfactors.eu:');
    expect(resolveIssueByNumber).toHaveBeenCalledWith(11914, expect.objectContaining({
      expectedTitle: targetIssue.title,
      runUrl,
      preface: expect.stringContaining('career5.successfactors.eu'),
    }));
    expect(resolveIssueByNumber.mock.calls[0][1].preface).toContain('submit');
    expect(resolveIssueByNumber.mock.calls[0][1].preface).toContain('7');
  });

  it('non chiude l’host B quando il pass riguarda l’host A', async () => {
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    const hostAIssue = stopIssue(redactStopReport(stop('host-a.example', '/apply', 'account')));
    const hostBIssue = stopIssue(redactStopReport(stop('host-b.example', '/apply', 'account')));
    writeJson(portalPass, pass('host-a.example', { portalStopKey: hostAIssue.recoveryKey }));
    const resolveIssueByNumber = vi.fn(() => ({ persisted: true }));

    await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      runUrl,
      findOpenIssues: vi.fn(() => [
        { number: 10, title: hostAIssue.title },
        { number: 11, title: hostBIssue.title },
      ]),
      resolveIssueByNumber,
      createIssue: vi.fn(),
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

  it('chiude duplicati solo della stessa chiave esatta, non tutte le issue dello stesso host', async () => {
    const dir = fixture();
    const portalPass = join(dir, 'portal-pass.json');
    const targetIssue = stopIssue(redactStopReport(stop('career5.successfactors.eu', '/career', 'account')));
    writeJson(portalPass, pass('career5.successfactors.eu', {
      mode: 'dry_run', stage: 'final_review', step: 9, portalStopKey: targetIssue.recoveryKey,
    }));
    const resolveIssueByNumber = vi.fn(() => ({ persisted: true }));
    const issues = [
      { number: 12092, title: targetIssue.title },
      { number: 11914, title: targetIssue.title },
      { number: 11917, title: stopIssue(redactStopReport(stop('career5.successfactors.eu', '/other', 'account'))).title },
    ];

    await reportPortalOutcome({
      stopReportFile: join(dir, 'missing-stop.json'),
      portalPassFile: portalPass,
      runUrl,
      findOpenIssues: vi.fn(() => issues),
      resolveIssueByNumber,
      createIssue: vi.fn(),
    });

    expect(resolveIssueByNumber).toHaveBeenCalledTimes(2);
    expect(resolveIssueByNumber.mock.calls.map(([number]) => number)).toEqual([12092, 11914]);
    for (const [, options] of resolveIssueByNumber.mock.calls) {
      expect(options.preface).toContain('dry_run');
      expect(options.preface).toContain('final_review');
      expect(options.preface).toContain('9');
    }
  });
});
