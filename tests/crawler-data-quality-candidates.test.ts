import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  auditCycle,
  attributeRetranslationMatches,
  attributeRetranslationDelta,
  buildCrawlerDataQualityReport,
  executeIssuePacket,
  GH_ACTION_TIMEOUT_MS,
  loadOpenIssues,
  materializeIssuePacket,
  OPEN_ISSUES_LIMIT,
  planIssueActions,
  readSlices,
} from '../scripts/ci/crawler-data-quality-candidates.mjs';

function worstCaseReport() {
  return buildCrawlerDataQualityReport({
    generatedAt: '2026-09-01T00:00:00.000Z',
    windowDays: 15,
    runUrl: 'https://github.com/acme/site/actions/runs/12345',
    fileCount: 5,
    jobCount: 10,
    commitCount: 7,
    contamination: {
      moved: 2,
      affected: [{ file: 'a.json', moved: 2 }],
    },
    duplicates: [{
      file: 'b.json',
      stableId: 'num:123456',
      count: 2,
      slugs: ['first', 'second'],
    }],
    translation: {
      baselineCommit: 'abc123',
      baselineCount: 100,
      currentCount: 140,
      delta: 40,
    },
    housekeeping: {
      emptyLocaleBuckets: [{ file: 'c.json', id: 'job-c', locale: 'fr' }],
      staleActive: [{ file: 'd.json', id: 'job-d', crawledAt: '2026-01-01T00:00:00.000Z' }],
    },
  });
}

function cleanReport() {
  return buildCrawlerDataQualityReport({
    generatedAt: '2026-12-20T12:00:00.000Z',
    windowDays: 15,
    runUrl: 'https://github.com/acme/site/actions/runs/12345',
    sourceRef: 'refs/heads/main',
    fileCount: 2,
    jobCount: 3,
    commitCount: 1,
    contamination: { moved: 0, affected: [] },
    duplicates: [],
    translation: null,
    housekeeping: {
      emptyLocaleBuckets: [],
      staleActive: [],
      heartbeatlessActive: { total: 1, active: 1, heartbeatless: 0, byCrawler: [] },
    },
  });
}

describe('bounded weekly crawler data-quality candidates (#6787)', () => {
  it('caps the complete worst case at five evidence-backed findings', () => {
    const report = worstCaseReport();

    expect(report.findings).toHaveLength(5);
    expect(report.findings.map((finding) => finding.key)).toEqual([
      'previous-slug-cross-job-contamination',
      'duplicate-stable-id-divergent-slugs',
      'needs-retranslation-backlog-growth',
      'empty-previous-slug-locale-buckets',
      'active-records-stale-over-60-days',
    ]);
    expect(report.cap).toBe(5);
  });

  it('plans exactly one deterministic create/comment action per finding', () => {
    const report = worstCaseReport();
    const first = report.findings[0];
    const second = report.findings[1];
    const openIssues = [
      { number: 91, title: 'different', body: `<!-- crawler-data-quality:${first.key} -->` },
      { number: 92, title: second.title, body: 'legacy issue without marker' },
    ];

    const actions = planIssueActions(report, openIssues);

    expect(actions).toHaveLength(5);
    expect(actions.map((action) => action.kind)).toEqual([
      'comment', 'comment', 'create', 'create', 'create',
    ]);
    expect(actions[0]).toMatchObject({ issueNumber: 91, bodyFile: '/tmp/crawler-data-quality-issue-1.md' });
    expect(actions[1]).toMatchObject({ issueNumber: 92, bodyFile: '/tmp/crawler-data-quality-issue-2.md' });
    expect(planIssueActions(report, openIssues)).toEqual(actions);
  });

  it('materializes five unique multiline bodies idempotently without slot editing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-packet-'));
    const outputPath = path.join(root, 'packet.json');
    const report = worstCaseReport();
    const openIssues = [{
      number: 91,
      title: 'different',
      body: `<!-- crawler-data-quality:${report.findings[0].key} -->`,
    }];

    const first = materializeIssuePacket(report, openIssues, { outputPath, bodyDir: root });
    const snapshot = fs.readdirSync(root).sort().map((file) => [
      file,
      fs.readFileSync(path.join(root, file), 'utf8'),
    ]);
    const second = materializeIssuePacket(report, openIssues, { outputPath, bodyDir: root });
    const rerun = fs.readdirSync(root).sort().map((file) => [
      file,
      fs.readFileSync(path.join(root, file), 'utf8'),
    ]);

    expect(second).toEqual(first);
    expect(rerun).toEqual(snapshot);
    expect(first.actions).toHaveLength(5);
    for (let index = 1; index <= 5; index += 1) {
      const body = fs.readFileSync(path.join(root, `crawler-data-quality-issue-${index}.md`), 'utf8');
      expect(body).toContain(`<!-- crawler-data-quality:${report.findings[index - 1].key} -->`);
      expect(body).toContain('\n## Evidenza deterministica\n');
      expect(body).toContain('https://github.com/acme/site/actions/runs/12345');
    }
  });

  it('performs zero issue mutations and writes no body when there are no findings', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-empty-'));
    const outputPath = path.join(root, 'packet.json');
    const report = cleanReport();

    const packet = materializeIssuePacket(report, [], { outputPath, bodyDir: root });

    expect(packet.actions).toEqual([]);
    expect(packet.scheduling).toEqual({
      totalFindings: 0,
      actionCursor: 0,
      alreadyHandledThisCycle: 0,
      deferredFindings: 0,
    });
    expect(fs.readdirSync(root).sort()).toEqual(['packet.json']);
  });

  it('closes only the marked stale-active issue after a complete zero measurement', () => {
    const report = cleanReport();
    const staleMarker = '<!-- crawler-data-quality:active-records-stale-over-60-days -->';
    const staleIssue = { number: 21738, title: 'different', body: staleMarker, comments: [] };
    const unrelatedIssue = {
      number: 21739,
      title: '[data-quality] housekeeping: record attivi non ricrawlati da 60 giorni',
      body: '<!-- crawler-data-quality:active-records-without-crawledAt -->',
      comments: [],
    };

    expect(planIssueActions(report, [staleIssue, unrelatedIssue])).toEqual([{
      index: 1,
      key: 'active-records-stale-over-60-days',
      kind: 'close',
      issueNumber: 21738,
      reason: 'completed',
      comment: expect.stringContaining(report.runUrl),
    }]);
    expect(planIssueActions(report, [unrelatedIssue])).toEqual([]);
    expect(planIssueActions(report, [staleIssue, { ...staleIssue, number: 21740 }])).toEqual([]);
    expect(planIssueActions({ ...report, sourceRef: 'refs/heads/feature/audit-preview' }, [staleIssue])).toEqual([]);

    const incomplete = {
      ...report,
      metrics: { ...report.metrics, staleActiveRecords: null },
    };
    expect(planIssueActions(incomplete, [staleIssue])).toEqual([]);

    const staleAgain = {
      ...report,
      metrics: { ...report.metrics, staleActiveRecords: 1 },
      findings: [{
        key: 'active-records-stale-over-60-days',
        title: '[data-quality] housekeeping: record attivi non ricrawlati da 60 giorni',
      }],
    };
    expect(planIssueActions(staleAgain, [staleIssue]).map((action) => action.kind)).toEqual(['comment']);
  });

  it('accepts a valid empty slice and rejects malformed census shapes before measuring zero', () => {
    const validRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-valid-empty-'));
    try {
      fs.writeFileSync(path.join(validRoot, 'empty.json'), JSON.stringify({ jobs: [] }));
      expect(readSlices(validRoot)).toMatchObject([{ file: 'empty.json', jobs: [] }]);
    } finally {
      fs.rmSync(validRoot, { recursive: true, force: true });
    }

    const malformedSlices = [
      { file: 'missing-jobs.json', value: { records: [] } },
      { file: 'non-array-jobs.json', value: { jobs: {} } },
      { file: 'invalid-job-record.json', value: { jobs: [null] } },
    ];
    for (const { file, value } of malformedSlices) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-malformed-'));
      try {
        fs.writeFileSync(path.join(root, file), JSON.stringify(value));
        expect(() => readSlices(root)).toThrow(`Invalid crawler slice ${file}`);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it('materializes zero-measurement closure within the existing five-mutation cap', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-resolve-cap-'));
    const report = {
      ...cleanReport(),
      findings: Array.from({ length: 6 }, (_, index) => ({
        key: `remaining-finding-${index + 1}`,
        title: `[data-quality] test: remaining finding ${index + 1}`,
        category: 'test',
        summary: 'synthetic finding for cap coverage',
        evidence: ['measured fixture'],
        affectedFiles: [],
        nextStep: 'Inspect the fixture',
      })),
    };
    const staleIssue = {
      number: 21738,
      title: 'stale active record finding',
      body: '<!-- crawler-data-quality:active-records-stale-over-60-days -->',
    };

    const packet = materializeIssuePacket(report, [staleIssue], {
      outputPath: path.join(root, 'packet.json'),
      bodyDir: root,
    });

    expect(packet.actions).toHaveLength(5);
    expect(packet.actions[0]).toMatchObject({ kind: 'close', issueNumber: 21738 });
    expect(packet.actions.filter((action) => action.kind === 'create')).toHaveLength(4);
    expect(packet.scheduling).toMatchObject({ totalFindings: 6, deferredFindings: 2 });
    expect(fs.readdirSync(root).filter((file) => file.endsWith('.md'))).toHaveLength(4);
  });

  it('re-checks the issue state before closing and records the measured evidence', () => {
    const report = cleanReport();
    const action = planIssueActions(report, [{
      number: 21738,
      title: 'stale active record finding',
      body: '<!-- crawler-data-quality:active-records-stale-over-60-days -->',
    }])[0];
    const calls: string[][] = [];
    const openRunner = (_command: string, args: string[]) => {
      calls.push(args);
      return args[0] === 'issue' && args[1] === 'view'
        ? { status: 0, stdout: 'OPEN\n', stderr: '' }
        : { status: 0, stdout: 'closed', stderr: '' };
    };

    expect(executeIssuePacket({ actions: [action] }, openRunner)).toEqual({
      attempted: 1,
      created: 0,
      commented: 0,
      closed: 1,
      skipped: 0,
    });
    expect(calls).toEqual([
      ['issue', 'view', '21738', '--json', 'state', '-q', '.state'],
      [
        'issue', 'close', '21738', '--reason', 'completed', '--comment', action.comment,
      ],
    ]);
    expect(action.comment).toContain('0 record attivi oltre 60 giorni');
    expect(action.comment).toContain('refs/heads/main');
    expect(action.comment).toContain(report.runUrl);

    const closedCalls: string[][] = [];
    const closedRunner = (_command: string, args: string[]) => {
      closedCalls.push(args);
      return { status: 0, stdout: 'CLOSED\n', stderr: '' };
    };
    expect(executeIssuePacket({ actions: [action] }, closedRunner)).toMatchObject({
      closed: 0,
      skipped: 1,
    });
    expect(closedCalls).toHaveLength(1);
  });

  it('rotates more than five findings deterministically so none starves', () => {
    const base = worstCaseReport();
    const findings = Array.from({ length: 7 }, (_, index) => ({
      ...base.findings[index % base.findings.length],
      key: `finding-${index + 1}`,
      title: `[data-quality] test: finding ${index + 1}`,
    }));
    const firstWeek = { ...base, generatedAt: '2026-09-01T00:00:00.000Z', findings };
    const first = planIssueActions(firstWeek, []);
    const repeat = planIssueActions(firstWeek, []);
    const weeklyActions = Array.from({ length: 7 }, (_, week) => planIssueActions({
      ...firstWeek,
      generatedAt: new Date(Date.parse(firstWeek.generatedAt) + (week * 7 * 24 * 60 * 60 * 1000))
        .toISOString(),
    }, []));

    expect(first).toHaveLength(5);
    expect(repeat).toEqual(first);
    expect(weeklyActions.every((actions) => actions.length === 5)).toBe(true);
    expect(new Set(weeklyActions.flat().map((action) => action.key))).toEqual(
      new Set(findings.map((finding) => finding.key)),
    );
  });

  it('makes same-week create/comment retries idempotent after partial failure', () => {
    const report = worstCaseReport();
    const first = report.findings[0];
    const marker = `<!-- crawler-data-quality:${first.key} -->`;
    const cycle = `<!-- crawler-data-quality-cycle:${auditCycle(report.generatedAt).key} -->`;

    const createdInThisRun = planIssueActions(report, [{
      number: 101,
      title: first.title,
      body: `${marker}\n${cycle}\nRun: ${report.runUrl}`,
      comments: [],
    }]);
    const commentedInThisRun = planIssueActions(report, [{
      number: 101,
      title: first.title,
      body: marker,
      comments: [{ body: `${marker}\n${cycle}\n🔁 Run: ${report.runUrl}` }],
    }]);

    expect(createdInThisRun.map((action) => action.key)).not.toContain(first.key);
    expect(commentedInThisRun.map((action) => action.key)).not.toContain(first.key);
    expect(createdInThisRun).toHaveLength(4);
    expect(commentedInThisRun).toHaveLength(4);

    const nextWeek = planIssueActions({
      ...report,
      generatedAt: new Date(Date.parse(report.generatedAt) + (7 * 24 * 60 * 60 * 1000)).toISOString(),
    }, [{ number: 101, title: first.title, body: `${marker}\n${cycle}`, comments: [] }]);
    expect(nextWeek.find((action) => action.key === first.key)?.kind).toBe('comment');
  });

  it('uses the same Monday-UTC ISO week for dedup markers and rotation cursors', () => {
    const base = worstCaseReport();
    const findings = Array.from({ length: 7 }, (_, index) => ({
      ...base.findings[index % base.findings.length],
      key: `iso-finding-${index + 1}`,
      title: `[data-quality] test: ISO finding ${index + 1}`,
    }));
    const sunday = { ...base, generatedAt: '2026-09-06T23:59:59.999Z', findings };
    const monday = { ...base, generatedAt: '2026-09-07T00:00:00.000Z', findings };
    const sundayCycle = auditCycle(sunday.generatedAt);
    const mondayCycle = auditCycle(monday.generatedAt);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-iso-week-'));
    const sundayPacket = materializeIssuePacket(sunday, [], {
      outputPath: path.join(root, 'sunday.json'),
      bodyDir: root,
    });
    const sundayBody = fs.readFileSync(sundayPacket.actions[0].bodyFile, 'utf8');
    const mondayBodyDir = path.join(root, 'monday');
    const mondayPacket = materializeIssuePacket(monday, [], {
      outputPath: path.join(root, 'monday.json'),
      bodyDir: mondayBodyDir,
    });
    const mondayBody = fs.readFileSync(mondayPacket.actions[0].bodyFile, 'utf8');
    const mondayCursor = mondayCycle.ordinal % findings.length;

    expect(sundayCycle.key).toBe('2026-W36');
    expect(Number.isSafeInteger(sundayCycle.ordinal)).toBe(true);
    expect(mondayCycle.key).toBe('2026-W37');
    expect(mondayCycle.ordinal).toBe(sundayCycle.ordinal + 1);
    expect(sundayBody).toContain(`<!-- crawler-data-quality-cycle:${sundayCycle.key} -->`);
    expect(sundayPacket.scheduling.actionCursor).toBe(sundayCycle.ordinal % findings.length);
    expect(mondayBody).toContain(`<!-- crawler-data-quality-cycle:${mondayCycle.key} -->`);
    expect(mondayPacket.scheduling.actionCursor).toBe(mondayCursor);
    expect(planIssueActions(monday, [
      {
        number: 101,
        title: findings[mondayCursor].title,
        body: `<!-- crawler-data-quality:${findings[mondayCursor].key} -->\n`
          + `<!-- crawler-data-quality-cycle:${sundayCycle.key} -->`,
        comments: [],
      },
    ])[0]).toMatchObject({ key: findings[mondayCursor].key, kind: 'comment' });
  });

  it('keeps ISO week identity stable across the calendar-year boundary', () => {
    expect(auditCycle('2026-12-31T23:59:59.999Z').key).toBe('2026-W53');
    expect(auditCycle('2027-01-01T00:00:00.000Z').key).toBe('2026-W53');
    expect(auditCycle('2027-01-04T00:00:00.000Z').key).toBe('2027-W01');
  });

  it('fails closed before mutations when the open-issue inventory reaches its cap', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-inventory-'));
    const inventoryPath = (count: number) => {
      const file = path.join(root, `open-${count}.json`);
      fs.writeFileSync(file, JSON.stringify(Array.from({ length: count }, (_, index) => ({
        number: index + 1,
        title: `issue ${index + 1}`,
        body: '',
        comments: [],
      }))));
      return file;
    };

    expect(OPEN_ISSUES_LIMIT).toBe(100);
    expect(loadOpenIssues(inventoryPath(99), OPEN_ISSUES_LIMIT)).toHaveLength(99);
    for (const count of [100, 101]) {
      let mutations = 0;
      expect(() => {
        const packet = materializeIssuePacket(
          worstCaseReport(),
          loadOpenIssues(inventoryPath(count), OPEN_ISSUES_LIMIT),
          { outputPath: path.join(root, `packet-${count}.json`), bodyDir: root },
        );
        executeIssuePacket(packet, () => {
          mutations += 1;
          return { status: 0, stdout: '', stderr: '' };
        });
      }).toThrow(`reached its fetch cap (${count}/${OPEN_ISSUES_LIMIT})`);
      expect(mutations).toBe(0);
      expect(fs.existsSync(path.join(root, `packet-${count}.json`))).toBe(false);
    }
  });

  it('executes serially and stops before later gh mutations after the first failure', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-executor-'));
    const report = worstCaseReport();
    const packet = materializeIssuePacket(report, [], {
      outputPath: path.join(root, 'packet.json'),
      bodyDir: root,
    });
    const calls: string[][] = [];
    const runner = (_command: string, args: string[]) => {
      calls.push(args);
      return calls.length === 2
        ? { status: 1, stderr: 'simulated gh failure', stdout: '' }
        : { status: 0, stderr: '', stdout: 'ok' };
    };

    expect(() => executeIssuePacket(packet, runner)).toThrow(/gh action 2 failed/);
    expect(calls).toHaveLength(2);
    expect(calls[0].slice(0, 2)).toEqual(['issue', 'create']);
  });

  it('re-checks issue state immediately before commenting and skips a closed target (#6940 item 2)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-stale-dedup-'));
    const report = worstCaseReport();
    const first = report.findings[0];
    const marker = `<!-- crawler-data-quality:${first.key} -->`;
    const openIssues = [{ number: 101, title: 'different', body: marker, comments: [] }];
    const packet = materializeIssuePacket(report, openIssues, {
      outputPath: path.join(root, 'packet.json'),
      bodyDir: root,
    });
    expect(packet.actions[0]).toMatchObject({ kind: 'comment', issueNumber: 101 });

    const calls: string[][] = [];
    const runner = (_command: string, args: string[]) => {
      calls.push(args);
      if (args[0] === 'issue' && args[1] === 'view') return { status: 0, stdout: 'CLOSED\n', stderr: '' };
      return { status: 0, stdout: 'ok', stderr: '' };
    };

    const result = executeIssuePacket(packet, runner);

    expect(calls[0]).toEqual(['issue', 'view', '101', '--json', 'state', '-q', '.state']);
    expect(calls).toHaveLength(packet.actions.length);
    expect(calls.filter((call) => call[0] === 'issue' && call[1] === 'comment')).toHaveLength(0);
    expect(result.commented).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.created).toBe(4);
  });

  it('comments when the re-checked issue is still open (#6940 item 2)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-fresh-dedup-'));
    const report = worstCaseReport();
    const first = report.findings[0];
    const marker = `<!-- crawler-data-quality:${first.key} -->`;
    const openIssues = [{ number: 101, title: 'different', body: marker, comments: [] }];
    const packet = materializeIssuePacket(report, openIssues, {
      outputPath: path.join(root, 'packet.json'),
      bodyDir: root,
    });

    const calls: string[][] = [];
    const runner = (_command: string, args: string[]) => {
      calls.push(args);
      if (args[0] === 'issue' && args[1] === 'view') return { status: 0, stdout: 'OPEN\n', stderr: '' };
      return { status: 0, stdout: 'ok', stderr: '' };
    };

    const result = executeIssuePacket(packet, runner);

    expect(calls[1]).toEqual(['issue', 'comment', '101', '--body-file', packet.actions[0].bodyFile]);
    expect(result.commented).toBe(1);
    expect(result.skipped).toBe(0);
  });

  it('stops the run when the pre-comment state check itself fails (#6940 item 2)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-check-fail-'));
    const report = worstCaseReport();
    const first = report.findings[0];
    const marker = `<!-- crawler-data-quality:${first.key} -->`;
    const openIssues = [{ number: 101, title: 'different', body: marker, comments: [] }];
    const packet = materializeIssuePacket(report, openIssues, {
      outputPath: path.join(root, 'packet.json'),
      bodyDir: root,
    });

    const runner = (_command: string, args: string[]) => (
      args[0] === 'issue' && args[1] === 'view'
        ? { status: 1, stdout: '', stderr: 'simulated gh view failure' }
        : { status: 0, stdout: 'ok', stderr: '' }
    );

    expect(() => executeIssuePacket(packet, runner)).toThrow(/gh state check for issue #101 failed/);
  });

  it('executes an empty packet without invoking gh', () => {
    let calls = 0;
    const result = executeIssuePacket({ actions: [] }, () => {
      calls += 1;
      return { status: 0, stderr: '', stdout: '' };
    });

    expect(result).toEqual({ attempted: 0, created: 0, commented: 0, closed: 0, skipped: 0 });
    expect(calls).toBe(0);
  });

  it('treats a timed-out killed gh process as terminal and redacts its output', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-quality-timeout-'));
    const packet = materializeIssuePacket(worstCaseReport(), [], {
      outputPath: path.join(root, 'packet.json'),
      bodyDir: root,
    });
    let calls = 0;
    let message = '';
    try {
      executeIssuePacket(packet, () => {
        calls += 1;
        const fakeCredential = ['ghp', 'do_not_leak_this_token'].join('_');
        return {
          status: null,
          signal: 'SIGTERM',
          error: new Error(`ETIMEDOUT ${fakeCredential}`),
          stderr: 'Bearer do-not-leak',
          stdout: '',
        };
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(GH_ACTION_TIMEOUT_MS).toBe(120_000);
    const executorSource = fs.readFileSync(
      path.resolve(process.cwd(), 'scripts/ci/crawler-data-quality-candidates.mjs'),
      'utf8',
    );
    expect(executorSource).toContain('timeout: GH_ACTION_TIMEOUT_MS');
    expect(executorSource).toContain("killSignal: 'SIGTERM'");
    expect(calls).toBe(1);
    expect(message).toContain('status=null, signal=SIGTERM');
    expect(message).toContain('[redacted-token]');
    expect(message).not.toContain('do_not_leak_this_token');
    expect(message).not.toContain('do-not-leak');
  });

  it('does not flag normal translation drift below max(25, 5% baseline)', () => {
    const report = buildCrawlerDataQualityReport({
      generatedAt: '2026-09-01T00:00:00.000Z',
      windowDays: 15,
      runUrl: 'https://github.com/acme/site/actions/runs/12345',
      fileCount: 1,
      jobCount: 1,
      commitCount: 1,
      contamination: { moved: 0, affected: [] },
      duplicates: [],
      translation: { baselineCommit: 'abc123', baselineCount: 1_000, currentCount: 1_049, delta: 49 },
      housekeeping: { emptyLocaleBuckets: [], staleActive: [] },
    });

    expect(report.findings).toEqual([]);
  });

  it('reports active records without crawledAt as a freshness-contract finding (target 0)', () => {
    const base = {
      generatedAt: '2026-09-01T00:00:00.000Z',
      windowDays: 15,
      runUrl: 'https://github.com/acme/site/actions/runs/12345',
      fileCount: 2,
      jobCount: 5,
      commitCount: 1,
      contamination: { moved: 0, affected: [] },
      duplicates: [],
      translation: null,
    };
    const report = buildCrawlerDataQualityReport({
      ...base,
      housekeeping: {
        emptyLocaleBuckets: [],
        staleActive: [],
        heartbeatlessActive: {
          total: 5,
          active: 4,
          heartbeatless: 3,
          byCrawler: [{ crawler: 'galenica', heartbeatless: 3, active: 3 }],
        },
      },
    });
    const finding = report.findings.find((entry) => entry.key === 'active-records-without-crawledAt');
    expect(finding?.category).toBe('freshness-contract');
    expect(finding?.affectedFiles).toEqual(['data/jobs/by-crawler/galenica.json']);
    expect(report.metrics.heartbeatlessActiveRecords).toBe(3);

    const clean = buildCrawlerDataQualityReport({
      ...base,
      housekeeping: {
        emptyLocaleBuckets: [],
        staleActive: [],
        heartbeatlessActive: { total: 5, active: 4, heartbeatless: 0, byCrawler: [] },
      },
    });
    expect(clean.findings.map((entry) => entry.key)).not.toContain('active-records-without-crawledAt');
    expect(clean.metrics.heartbeatlessActiveRecords).toBe(0);
  });

  it('attributes queue movement to crawler slices without changing the aggregate gate', () => {
    expect(attributeRetranslationDelta(
      { 'seco-jobroom.json': 300, 'drained.json': 10 },
      { 'seco-jobroom.json': 150, 'drained.json': 90 },
    )).toEqual([
      { file: 'seco-jobroom.json', baseline: 150, current: 300, delta: 150 },
      { file: 'drained.json', baseline: 90, current: 10, delta: -80 },
    ]);

    const report = buildCrawlerDataQualityReport({
      generatedAt: '2026-09-01T00:00:00.000Z',
      windowDays: 15,
      runUrl: 'https://github.com/acme/site/actions/runs/12345',
      fileCount: 2,
      jobCount: 2,
      commitCount: 1,
      contamination: { moved: 0, affected: [] },
      duplicates: [],
      translation: {
        baselineCommit: 'abc123',
        baselineCount: 100,
        currentCount: 140,
        delta: 40,
        byCrawler: {
          baseline: { 'seco-jobroom.json': 10 },
          current: { 'seco-jobroom.json': 50 },
        },
      },
      housekeeping: { emptyLocaleBuckets: [], staleActive: [] },
    });

    const finding = report.findings.find((entry) => entry.key === 'needs-retranslation-backlog-growth');
    expect(finding?.evidence).toContain('seco-jobroom.json: baseline=10, HEAD=50, delta=+40');
    expect(finding?.affectedFiles).toContain('data/jobs/by-crawler/seco-jobroom.json');
    expect(report.metrics.needsRetranslationMovementByCrawler).toEqual([
      { file: 'seco-jobroom.json', baseline: 10, current: 50, delta: 40 },
    ]);
  });

  it('parses git grep baseline output after the commit prefix', () => {
    expect(attributeRetranslationMatches([
      '3256a46:data/jobs/by-crawler/fachkraft.json:12:  "needsRetranslation": true,',
      '3256a46:data/jobs/by-crawler/fachkraft.json:24:  "needsRetranslation": true,',
      '3256a46:data/jobs/by-crawler/stadt-zuerich.json:8:  "needsRetranslation": true,',
      'otherref:data/jobs/by-crawler/ignored.json:4:  "needsRetranslation": true,',
      'malformed baseline line',
    ].join('\n'), '3256a46')).toEqual({
      'fachkraft.json': 2,
      'stadt-zuerich.json': 1,
    });
  });

  it('degrades gracefully when no baseline commit is found (shallow checkout), instead of throwing', () => {
    const report = buildCrawlerDataQualityReport({
      generatedAt: '2026-09-01T00:00:00.000Z',
      windowDays: 15,
      runUrl: 'https://github.com/acme/site/actions/runs/12345',
      fileCount: 5,
      jobCount: 10,
      commitCount: 7,
      contamination: { moved: 2, affected: [{ file: 'a.json', moved: 2 }] },
      duplicates: [],
      translation: null,
      housekeeping: { emptyLocaleBuckets: [], staleActive: [] },
    });

    expect(report.findings.map((finding) => finding.key)).toEqual([
      'previous-slug-cross-job-contamination',
    ]);
    expect(report.metrics.needsRetranslationBaseline).toBeNull();
    expect(report.metrics.needsRetranslationCurrent).toBeNull();
    expect(report.metrics.needsRetranslationDelta).toBeNull();
    expect(report.metrics.needsRetranslationBaselineUnavailable).toBe(true);
  });
});
