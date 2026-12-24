import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { applyGenerationSummaryAbsence, parseCrawlerGenerationLedger } from '../scripts/check-crawler-health.mjs';
import { restrictExpectedCrawlers } from '../scripts/ci/crawler-group-launcher.mjs';
import { createCrawlerGenerationLedgerEntry, finalizeCrawlerGroup, memberCrawlStateDir, readCrawlerGenerationLedger, readMemberCrawlOutcomes, validateCrawlerGenerationLedgerEntry } from '../scripts/crawler-group-generation-finalizer.mjs';
import { digestDocument, validateGroupTerminalManifest } from '../scripts/lib/crawler-generation-contract.mjs';
import { CLOUD_RUN_CALLER_REPOSITORY } from '../scripts/lib/crawler-generation-ledger.mjs';
import { MAX_RECEIPT_BYTES, createCrawlerGenerationReceipt } from '../scripts/lib/crawler-generation-receipt.mjs';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function fixtureRepository() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-finalizer-'));
  const remote = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  const receiptsDir = path.join(root, 'receipts');
  fs.mkdirSync(receiptsDir);
  execFileSync('git', ['init', '--bare', remote]);
  execFileSync('git', ['clone', remote, work]);
  git(work, ['config', 'user.name', 'Test']);
  git(work, ['config', 'user.email', 'test@example.invalid']);
  git(work, ['checkout', '-b', 'main']);
  const slice = 'data/jobs/by-crawler/acme.json';
  fs.mkdirSync(path.join(work, path.dirname(slice)), { recursive: true });
  fs.writeFileSync(path.join(work, slice), '{"jobs":[{"id":"one"}]}\n');
  git(work, ['add', slice]);
  git(work, ['commit', '-m', 'fixture']);
  git(work, ['push', '-u', 'origin', 'main']);
  return { root, remote, work, receiptsDir, slice, initial: git(work, ['rev-parse', 'HEAD']) };
}

function writeReceipt(fixture: ReturnType<typeof fixtureRepository>, receipt: object) {
  const crawlerId = String((receipt as { crawlerId?: string }).crawlerId || 'acme');
  fs.writeFileSync(path.join(fixture.receiptsDir, `${crawlerId}.json`), `${JSON.stringify(receipt)}\n`);
}

function receiptFor(
  fixture: ReturnType<typeof fixtureRepository>,
  paths: string[],
  outcome = 'pushed',
  commit?: string,
  generationToken = '9001-2',
  crawlerId = 'acme',
) {
  return createCrawlerGenerationReceipt({
    cwd: fixture.work, generationToken, crawlerId, outcome,
    commit: commit ?? git(fixture.work, ['rev-parse', 'HEAD']), remoteBaseCommit: fixture.initial, paths,
  });
}

function baseInput(fixture: ReturnType<typeof fixtureRepository>) {
  return {
    cwd: fixture.work, group: '01', generationToken: '9001-2',
    callerRepository: 'nanakokyobashi-rgb/frontaliere-articles', callerRunId: '12345', callerRunAttempt: 2,
    waitOutcome: 'success', checkedAt: '2026-08-31T08:00:00.000Z',
    remoteRepository: 'valerielinc-ops/frontaliere-si-o-no', remoteName: 'origin', remoteRef: 'refs/heads/main',
    expectedCrawlers: [{ crawlerId: 'acme', primarySlice: fixture.slice }], receiptsDir: fixture.receiptsDir,
    ledgerPath: 'data/crawler-generation-ledger.jsonl',
  };
}

describe('crawler group generation finalizer', () => {
  it('attests the single selected Cloud Run member and reports no absence for its non-due sibling', () => {
    const fixture = fixtureRepository();
    const input = {
      ...baseInput(fixture),
      callerRepository: CLOUD_RUN_CALLER_REPOSITORY,
      callerRunId: '9001',
    };
    const roster = [
      ...input.expectedCrawlers,
      { crawlerId: 'not-due', primarySlice: 'data/jobs/by-crawler/not-due.json' },
    ];
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const previous = createCrawlerGenerationLedgerEntry(finalizeCrawlerGroup(input));
    const { expectedCrawlerIds: _ids, digest: _digest, ...previousRecord } = previous;
    const legacy = { ...previousRecord, schemaVersion: 1 };
    const ledgerFile = path.join(fixture.work, input.ledgerPath);
    fs.writeFileSync(ledgerFile, `${JSON.stringify({ ...legacy, digest: digestDocument(legacy) })}\n`);

    const selected = JSON.parse(restrictExpectedCrawlers(JSON.stringify(roster), ['acme']));
    fs.rmSync(path.join(fixture.receiptsDir, 'acme.json'));
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial, '9002-2'));
    const manifest = finalizeCrawlerGroup({
      ...input,
      callerRunId: '9002',
      generationToken: '9002-2',
      checkedAt: '2026-08-31T12:00:00.000Z',
      expectedCrawlers: selected,
    });

    const [older, latest] = readCrawlerGenerationLedger(fixture.work);
    expect(manifest.valid).toBe(true);
    expect(older.schemaVersion).toBe(1);
    expect(latest).toMatchObject({
      schemaVersion: 2,
      manifestDigest: manifest.digest,
      expectedCrawlerIds: ['acme'],
    });
    expect(validateCrawlerGenerationLedgerEntry({
      ...latest,
      expectedCrawlerIds: ['acme', 'not-due'],
    }).errors).toContain('digest_mismatch');

    const observations = [
      { slug: 'acme', generatedAt: '2026-08-31T11:00:00.000Z' },
      { slug: 'not-due', generatedAt: '2026-08-31T07:00:00.000Z' },
    ];
    const ledgerEntries = parseCrawlerGenerationLedger(fs.readFileSync(ledgerFile, 'utf8'));
    expect(applyGenerationSummaryAbsence(observations, {
      groups: { '01': roster.map(({ crawlerId }) => crawlerId) },
      ledgerEntries,
    })).toEqual({ observations, absent: [] });
  });

  it('preserves the Nestlé slice when a current group-23 sibling has no receipt', () => {
    const fixture = fixtureRepository();
    const workflow = fs.readFileSync(
      path.join(process.cwd(), '.github/workflows/crawler-group-23-logic.yml'),
      'utf8',
    );
    const rosterMatch = workflow.match(/^[ \t]*CRAWLER_GENERATION_EXPECTED_CRAWLERS:[ \t]*'([^'\r\n]+)'[ \t]*$/m);
    if (!rosterMatch) throw new Error('current group-23 crawler roster is missing');
    const expectedCrawlers = JSON.parse(rosterMatch[1]) as Array<{ crawlerId: string; primarySlice: string }>;
    const nestle = expectedCrawlers.find((crawler) => crawler.crawlerId === 'nestle');
    expect(nestle).toBeDefined();
    expect(expectedCrawlers.length).toBeGreaterThan(1);

    const generationToken = '9936-20260926';
    fs.mkdirSync(path.dirname(path.join(fixture.work, nestle!.primarySlice)), { recursive: true });
    fs.writeFileSync(path.join(fixture.work, nestle!.primarySlice), '{"jobs":[{"id":"nestle"}]}\n');
    git(fixture.work, ['add', nestle!.primarySlice]);
    git(fixture.work, ['commit', '-m', 'Nestlé crawler succeeded']);
    const nestleCommit = git(fixture.work, ['rev-parse', 'HEAD']);
    git(fixture.work, ['push', 'origin', 'main']);
    writeReceipt(fixture, receiptFor(
      fixture,
      [nestle!.primarySlice],
      'pushed',
      nestleCommit,
      generationToken,
      'nestle',
    ));

    const manifest = finalizeCrawlerGroup({
      ...baseInput(fixture),
      group: '23',
      generationToken,
      waitOutcome: 'failure',
      expectedCrawlers,
    });

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toEqual(expect.arrayContaining(['receipt_missing', 'wait_failed']));
    expect(manifest.slices).toEqual(expect.arrayContaining([
      expect.objectContaining({
        crawlerId: 'nestle',
        path: nestle!.primarySlice,
        persisted: true,
      }),
    ]));
    expect(manifest.verifiedCrawlers).toBe(1);
  });

  it('appends a digest-bound durable record without replacing prior runs', () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const first = finalizeCrawlerGroup(baseInput(fixture));
    const second = finalizeCrawlerGroup({ ...baseInput(fixture), checkedAt: '2026-08-31T08:01:00.000Z' });
    const entries = readCrawlerGenerationLedger(fixture.work, 'data/crawler-generation-ledger.jsonl');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual(createCrawlerGenerationLedgerEntry(first));
    expect(entries[1]).toEqual(createCrawlerGenerationLedgerEntry(second));
    expect(entries.every((entry) => validateCrawlerGenerationLedgerEntry(entry).valid)).toBe(true);
    expect(entries[0].manifestDigest).not.toBe(entries[1].manifestDigest);
  });

  it('blocks readiness but still returns a diagnostic manifest after ledger history fails validation', () => {
    const fixture = fixtureRepository();
    const ledger = path.join(fixture.work, 'data/crawler-generation-ledger.jsonl');
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    fs.writeFileSync(ledger, '{broken}\n');
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const manifest = finalizeCrawlerGroup(baseInput(fixture));
    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('ledger_persistence_failed');
    expect(validateGroupTerminalManifest(manifest).valid).toBe(true);
    const { digest, ...payload } = manifest;
    expect(digest).toBe(digestDocument(payload));
    const diagnosticEntry = createCrawlerGenerationLedgerEntry(manifest);
    expect(diagnosticEntry.manifestDigest).toBe(digest);
    expect(validateCrawlerGenerationLedgerEntry(diagnosticEntry)).toEqual({ valid: true, errors: [] });
    expect(fs.readFileSync(ledger, 'utf8')).toBe('{broken}\n');
  });
  it('verifies the receipt commit and remote tip while ignoring a deliberately stale workspace', () => {
    const fixture = fixtureRepository();
    fs.writeFileSync(path.join(fixture.work, fixture.slice), '{"jobs":[{"id":"pushed"}]}\n');
    git(fixture.work, ['add', fixture.slice]);
    git(fixture.work, ['commit', '-m', 'crawler']);
    const pushedCommit = git(fixture.work, ['rev-parse', 'HEAD']);
    git(fixture.work, ['push', 'origin', 'main']);
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'pushed', pushedCommit));
    fs.writeFileSync(path.join(fixture.work, fixture.slice), '{"jobs":[{"id":"stale-worktree"}]}\n');
    const before = fs.readFileSync(path.join(fixture.work, fixture.slice));

    const manifest = finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(true);
    expect(manifest.slices[0]).toMatchObject({ path: fixture.slice, crawlerId: 'acme', receiptCommit: pushedCommit, persisted: true });
    expect(validateGroupTerminalManifest(manifest)).toEqual({ valid: true, errors: [] });
    expect(fs.readFileSync(path.join(fixture.work, fixture.slice))).toEqual(before);
  });

  it('covers full multi-file receipts and records explicit absence without inventing a slice', () => {
    const fixture = fixtureRepository();
    const secondSlice = 'data/jobs/by-crawler/acme-extra.json';
    const absentSlice = 'data/jobs/by-crawler/acme-retired.json';
    fs.writeFileSync(path.join(fixture.work, secondSlice), '{"jobs":[]}\n');
    git(fixture.work, ['add', secondSlice]);
    git(fixture.work, ['commit', '-m', 'multi-slice']);
    git(fixture.work, ['push', 'origin', 'main']);
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice, secondSlice, absentSlice]));

    const manifest = finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(true);
    expect(manifest.slices.map((slice: { path: string }) => slice.path)).toEqual([fixture.slice, secondSlice, absentSlice].sort());
    expect(manifest.slices.find((slice: { path: string }) => slice.path === absentSlice)).toMatchObject({ state: 'absent', sha256: null, remoteSha256: null, persisted: true });
  });

  it.each([
    ['missing', (_fixture: ReturnType<typeof fixtureRepository>) => undefined, 'receipt_missing'],
    ['corrupt', (fixture: ReturnType<typeof fixtureRepository>) => fs.writeFileSync(path.join(fixture.receiptsDir, 'acme.json'), '{broken'), 'receipt_invalid'],
    ['oversized', (fixture: ReturnType<typeof fixtureRepository>) => fs.writeFileSync(
      path.join(fixture.receiptsDir, 'acme.json'),
      `{"padding":"${'x'.repeat(MAX_RECEIPT_BYTES)}"}`,
    ), 'receipt_invalid'],
    ['failed', (fixture: ReturnType<typeof fixtureRepository>) => {
      fs.writeFileSync(path.join(fixture.work, fixture.slice), '{"jobs":[{"id":"not-pushed"}]}\n');
      git(fixture.work, ['add', fixture.slice]);
      git(fixture.work, ['commit', '-m', 'failed push candidate']);
      writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'failed'));
    }, 'receipt_failed'],
  ])('fails closed for %s receipt', (_label, arrange, reason) => {
    const fixture = fixtureRepository();
    arrange(fixture);
    const manifest = finalizeCrawlerGroup(baseInput(fixture));
    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain(reason);
    expect(validateGroupTerminalManifest(manifest).valid).toBe(true);
  });

  it('detects a later remote mutation of a receipt-owned slice', () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const other = path.join(fixture.root, 'other');
    execFileSync('git', ['clone', '--branch', 'main', fixture.remote, other]);
    git(other, ['config', 'user.name', 'Other']);
    git(other, ['config', 'user.email', 'other@example.invalid']);
    fs.writeFileSync(path.join(other, fixture.slice), '{"jobs":[{"id":"concurrent"}]}\n');
    git(other, ['add', fixture.slice]);
    git(other, ['commit', '-m', 'concurrent mutation']);
    git(other, ['push', 'origin', 'main']);

    const manifest = finalizeCrawlerGroup(baseInput(fixture));
    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('slice_hash_mismatch');

    // Un membro del commit intermedio si osserva al suo commit: la scrittura successiva non e' una consegna persa.
    // Vale solo per lui: un altro id nell'elenco non copre `acme`.
    expect(finalizeCrawlerGroup({ ...baseInput(fixture), earlyCrawlerIds: ['sibling'] }).reasons).toContain('slice_hash_mismatch');
    expect(finalizeCrawlerGroup({ ...baseInput(fixture), earlyCrawlerIds: ['acme'] }).reasons).toEqual([]);
  });

  it('rejects a forged receipt whose claimed base is not the commit parent', () => {
    const fixture = fixtureRepository();
    fs.writeFileSync(path.join(fixture.work, fixture.slice), '{"jobs":[{"id":"pushed"}]}\n');
    git(fixture.work, ['add', fixture.slice]);
    git(fixture.work, ['commit', '-m', 'crawler']);
    git(fixture.work, ['push', 'origin', 'main']);
    const real = receiptFor(fixture, [fixture.slice]);
    const { digest: _digest, ...payload } = { ...real, remoteBaseCommit: 'f'.repeat(40) };
    writeReceipt(fixture, { ...payload, digest: digestDocument(payload) });

    const manifest = finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('receipt_blob_mismatch');
  });

  it('rejects a valid receipt copied from a different generation directory', () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial, '9001-1'));

    const manifest = finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toEqual(expect.arrayContaining(['receipt_invalid', 'receipt_missing']));
    expect(manifest.verifiedCrawlers).toBe(0);
    expect(manifest.receiptEvidence).toEqual([]);
  });

  it('rejects a legacy receipt with no generation token in the token-bound finalizer', () => {
    const fixture = fixtureRepository();
    const current = receiptFor(fixture, [fixture.slice], 'noop', fixture.initial);
    const { digest: _digest, generationToken: _generationToken, ...legacyPayload } = current;
    const legacy = { ...legacyPayload, schemaVersion: 1 };
    writeReceipt(fixture, { ...legacy, digest: digestDocument(legacy) });

    const manifest = finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toEqual(expect.arrayContaining(['receipt_invalid', 'receipt_missing']));
    expect(manifest.verifiedCrawlers).toBe(0);
  });

  it('tags a group dispatched without its own generation token distinctly from a bad receipt', () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));

    const manifest = finalizeCrawlerGroup({ ...baseInput(fixture), generationToken: null });

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('generation_token_missing');
    expect(manifest.reasons).not.toContain('receipt_invalid');
    expect(manifest.generationToken).toBeNull();
    expect(validateGroupTerminalManifest(manifest).valid).toBe(false);
    const [entry] = readCrawlerGenerationLedger(fixture.work, 'data/crawler-generation-ledger.jsonl');
    expect(entry.valid).toBe(false);
    expect(validateCrawlerGenerationLedgerEntry(entry)).toEqual({ valid: true, errors: [] });
  });

  it('records wait and bounded non-interactive fetch failures without changing data', () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const before = fs.readFileSync(path.join(fixture.work, fixture.slice));
    fs.renameSync(fixture.remote, `${fixture.remote}.offline`);
    const manifest = finalizeCrawlerGroup({
      ...baseInput(fixture), waitOutcome: 'failure', log: () => {}, remoteFetch: { sleep: () => {} },
    });
    expect(manifest.reasons).toEqual(expect.arrayContaining(['wait_failed', 'remote_fetch_failed']));
    expect(fs.readFileSync(path.join(fixture.work, fixture.slice))).toEqual(before);
  });

  describe('remote main fetch', () => {
    function pushedReceipt(fixture: ReturnType<typeof fixtureRepository>) {
      fs.writeFileSync(path.join(fixture.work, fixture.slice), '{"jobs":[{"id":"pushed"}]}\n');
      git(fixture.work, ['add', fixture.slice]);
      git(fixture.work, ['commit', '-m', 'crawler']);
      const commit = git(fixture.work, ['rev-parse', 'HEAD']);
      git(fixture.work, ['push', 'origin', 'main']);
      writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'pushed', commit));
      return commit;
    }

    function pushUnrelatedCommits(fixture: ReturnType<typeof fixtureRepository>, count: number) {
      const other = path.join(fixture.root, 'other');
      execFileSync('git', ['clone', '--branch', 'main', fixture.remote, other]);
      git(other, ['config', 'user.name', 'Other']);
      git(other, ['config', 'user.email', 'other@example.invalid']);
      for (let index = 0; index < count; index += 1) {
        fs.writeFileSync(path.join(other, `unrelated-${index}.txt`), `${index}\n`);
        git(other, ['add', '.']);
        git(other, ['commit', '-m', `unrelated ${index}`]);
      }
      git(other, ['push', 'origin', 'main']);
    }

    it('retries a fetch that fails once and then succeeds, without weakening the verdict', () => {
      const fixture = fixtureRepository();
      pushedReceipt(fixture);
      fs.renameSync(fixture.remote, `${fixture.remote}.offline`);
      const logged: string[] = [];
      const waits: number[] = [];

      const manifest = finalizeCrawlerGroup({
        ...baseInput(fixture),
        log: (line: string) => logged.push(line),
        remoteFetch: {
          backoffMs: [7, 9],
          sleep: (ms: number) => { waits.push(ms); fs.renameSync(`${fixture.remote}.offline`, fixture.remote); },
        },
      });

      expect(manifest.valid).toBe(true);
      expect(manifest.reasons).toEqual([]);
      expect(waits).toEqual([7]);
      expect(logged.filter((line) => line.includes('remote fetch failed'))).toHaveLength(1);
      expect(logged.some((line) => /remote fetch ok .*attempt=2\/3/.test(line))).toBe(true);
    });

    it('keeps remote_fetch_failed after bounded attempts and records the step, attempts and git stderr', () => {
      const fixture = fixtureRepository();
      pushedReceipt(fixture);
      fs.renameSync(fixture.remote, `${fixture.remote}.offline`);
      const logged: string[] = [];
      const waits: number[] = [];

      const manifest = finalizeCrawlerGroup({
        ...baseInput(fixture),
        log: (line: string) => logged.push(line),
        remoteFetch: { backoffMs: [3, 4], sleep: (ms: number) => { waits.push(ms); } },
      });

      expect(manifest.valid).toBe(false);
      expect(manifest.reasons).toContain('remote_fetch_failed');
      expect(validateGroupTerminalManifest(manifest).valid).toBe(true);
      expect(waits).toEqual([3, 4]);
      const attempts = logged.filter((line) => line.includes('remote fetch failed'));
      expect(attempts).toHaveLength(3);
      expect(attempts[0]).toMatch(/attempt=1\/3 after \d+ms: exit=\d+; git: .*(does not appear to be a git repository|fatal)/);
      expect(logged.some((line) => line.includes('step=remote_fetch failed') && line.includes('group=01'))).toBe(true);
      const [entry] = readCrawlerGenerationLedger(fixture.work, 'data/crawler-generation-ledger.jsonl');
      expect(entry.valid).toBe(false);
    });

    it('reports a timed-out fetch as a timeout and still fails closed', () => {
      const fixture = fixtureRepository();
      pushedReceipt(fixture);
      const logged: string[] = [];

      const manifest = finalizeCrawlerGroup({
        ...baseInput(fixture),
        log: (line: string) => logged.push(line),
        remoteFetch: { attemptTimeoutMs: 1, maxAttempts: 2, backoffMs: [0], sleep: () => {} },
      });

      expect(manifest.valid).toBe(false);
      expect(manifest.reasons).toContain('remote_fetch_failed');
      expect(logged.filter((line) => line.includes('remote fetch failed') && line.includes('timed out'))).toHaveLength(2);
    });

    it('stops retrying when the total fetch budget is spent', () => {
      const fixture = fixtureRepository();
      pushedReceipt(fixture);
      fs.renameSync(fixture.remote, `${fixture.remote}.offline`);
      let clock = 0;
      const logged: string[] = [];

      const manifest = finalizeCrawlerGroup({
        ...baseInput(fixture),
        log: (line: string) => logged.push(line),
        remoteFetch: {
          totalBudgetMs: 100, backoffMs: [60, 60], now: () => clock, sleep: (ms: number) => { clock += ms; },
        },
      });

      expect(manifest.reasons).toContain('remote_fetch_failed');
      expect(logged.filter((line) => line.includes('remote fetch failed'))).toHaveLength(2);
    });

    function finalizeWithFetchTrace(input: ReturnType<typeof baseInput>) {
      const trace = path.join(path.dirname(input.receiptsDir), 'git-trace.jsonl');
      vi.stubEnv('GIT_TRACE2_EVENT', trace);
      try {
        const manifest = finalizeCrawlerGroup({ ...input, log: () => {} });
        const fetches = fs.readFileSync(trace, 'utf8').trim().split('\n')
          .map((line) => JSON.parse(line))
          .filter((event) => event.event === 'start' && event.argv[1] === 'fetch')
          .map((event) => event.argv.slice(1));
        return { manifest, fetches };
      } finally {
        vi.unstubAllEnvs();
      }
    }

    it('deepens only when the plain fetch leaves the receipt commit unreachable', () => {
      const fixture = fixtureRepository();
      pushedReceipt(fixture);
      pushUnrelatedCommits(fixture, 6);
      const shallow = path.join(fixture.root, 'shallow');
      git(fixture.root, ['clone', '--branch', 'main', '--depth=2', `file://${fixture.remote}`, shallow]);

      const { manifest, fetches } = finalizeWithFetchTrace({ ...baseInput(fixture), cwd: shallow });

      expect(fetches).toEqual([
        ['fetch', '--no-tags', 'origin', 'main'],
        ['fetch', '--no-tags', '--depth=400', 'origin', 'main'],
      ]);
      expect(manifest.valid).toBe(true);
      expect(manifest.reasons).toEqual([]);
    });

    it('fetches without depth and stops when the receipt is already reachable', () => {
      const fixture = fixtureRepository();
      pushedReceipt(fixture);

      const { manifest, fetches } = finalizeWithFetchTrace(baseInput(fixture));

      expect(fetches).toEqual([['fetch', '--no-tags', 'origin', 'main']]);
      expect(manifest.valid).toBe(true);
    });

    it('never writes credentials from git stderr or the error text into the log', async () => {
      const { redactForLog } = await import('../scripts/crawler-group-generation-finalizer.mjs');
      const token = `ghp_${'a1B2'.repeat(6)}`;
      const redacted = redactForLog(
        `fatal: unable to access 'https://x-access-token:${token}@github.com/o/r.git/' ${token} github_pat_${'Z9'.repeat(12)}`,
      );
      expect(redacted).not.toContain(token);
      expect(redacted).not.toContain('github_pat_');
      expect(redacted).toContain('https://***@github.com/o/r.git/');
    });
  });

  it.each(['failure', 'cancelled'])('preserves the terminal job status %s and fails closed', (waitOutcome) => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));

    const manifest = finalizeCrawlerGroup({ ...baseInput(fixture), waitOutcome });

    expect(manifest.waitOutcome).toBe(waitOutcome);
    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('wait_failed');
    expect(validateGroupTerminalManifest(manifest)).toEqual({ valid: true, errors: [] });
  });
});

describe('member crawl outcomes', () => {
  function stateDir(files: Record<string, string>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-generation-state-'));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    return dir;
  }

  it('maps the crawl exit file to an outcome and treats everything else as unknown', () => {
    const dir = stateDir({
      'ok.crawl-exit': '0\n',
      'failed.crawl-exit': '1\n',
      'timeout.crawl-exit': '124',
      'shutdown.crawl-exit': '143\n',
      'empty.crawl-exit': '',
      'text.crawl-exit': 'abc\n',
      'negative.crawl-exit': '-1\n',
      'out-of-range.crawl-exit': '256\n',
      'two-lines.crawl-exit': '0\n1\n',
      'padded.crawl-exit': ' 1\n',
    });
    fs.mkdirSync(path.join(dir, 'directory.crawl-exit'));
    fs.symlinkSync(path.join(dir, 'failed.crawl-exit'), path.join(dir, 'link.crawl-exit'));
    expect(readMemberCrawlOutcomes(dir, [
      'ok', 'failed', 'timeout', 'shutdown', 'empty', 'text', 'negative', 'out-of-range', 'two-lines', 'padded',
      'directory', 'link', 'absent',
    ])).toEqual({
      ok: 'crawl_ok', failed: 'crawl_failed', timeout: 'crawl_failed', shutdown: 'systemic',
      empty: 'unknown', text: 'unknown', negative: 'unknown', 'out-of-range': 'unknown', 'two-lines': 'unknown',
      padded: 'unknown', directory: 'unknown', link: 'unknown', absent: 'unknown',
    });
  });

  it('never reads the whole-member status file as a crawl outcome', () => {
    const dir = stateDir({ 'acme.status': '1\n' });
    expect(readMemberCrawlOutcomes(dir, ['acme'])).toEqual({ acme: 'unknown' });
  });

  it('uses a valid watchdog marker only when the crawl-exit signal is absent', () => {
    const dir = stateDir({
      'timed-out.watchdog': '20\n',
      'late-success.crawl-exit': '0\n',
      'late-success.watchdog': '20\n',
      'invalid-exit.crawl-exit': 'not-an-exit\n',
      'invalid-exit.watchdog': '20\n',
      'invalid-marker.watchdog': '0\n',
    });
    expect(readMemberCrawlOutcomes(dir, [
      'timed-out', 'late-success', 'invalid-exit', 'invalid-marker', 'absent',
    ])).toEqual({
      'timed-out': 'crawl_failed',
      'late-success': 'crawl_ok',
      'invalid-exit': 'unknown',
      'invalid-marker': 'unknown',
      absent: 'unknown',
    });
  });

  it('ignores identities that are not roster crawler ids and a missing directory', () => {
    const dir = stateDir({ 'ok.crawl-exit': '1\n' });
    expect(readMemberCrawlOutcomes(dir, ['../ok', 'sub/ok', '', null as never])).toEqual({});
    expect(readMemberCrawlOutcomes(path.join(dir, 'missing'), ['ok'])).toEqual({ ok: 'unknown' });
    expect(readMemberCrawlOutcomes(dir, undefined as never)).toEqual({});
  });

  it('reads from the directory the generated group workflow writes member state to', () => {
    const workflow = fs.readFileSync(path.join(process.cwd(), '.github/workflows/crawler-group-23-logic.yml'), 'utf8');
    expect(workflow).toContain('CRAWLER_GENERATION_GROUP: "23"');
    // The shared launcher (installed once per workflow) writes `<state_dir>/<slug>.status`
    // under the group directory the finalizer reads.
    expect(workflow).toContain('state_dir="$RUNNER_TEMP/crawler-generation/group-23"');
    expect(workflow).toContain('status_file="$state_dir/$s.status"');
    expect(memberCrawlStateDir('/runner/temp', '23')).toBe('/runner/temp/crawler-generation/group-23');
  });

  it('threads the outcomes into the manifest and persists a wait_failed-only ledger record', () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const expectedCrawlers = [
      { crawlerId: 'acme', primarySlice: fixture.slice },
      { crawlerId: 'beta', primarySlice: 'data/jobs/by-crawler/beta.json' },
      { crawlerId: 'gamma', primarySlice: 'data/jobs/by-crawler/gamma.json' },
    ];
    const runnerTemp = path.join(fixture.root, 'runner-temp');
    const input = { ...baseInput(fixture), waitOutcome: 'failure', expectedCrawlers, runnerTemp };
    const dir = memberCrawlStateDir(runnerTemp, input.group);
    fs.mkdirSync(dir, { recursive: true });
    const gammaReceipt = () => {
      const file = path.join(fixture.work, 'data/jobs/by-crawler/gamma.json');
      fs.writeFileSync(file, '{"jobs":[]}\n');
      git(fixture.work, ['add', 'data/jobs/by-crawler/gamma.json']);
      git(fixture.work, ['commit', '-m', 'gamma']);
      git(fixture.work, ['push', 'origin', 'main']);
      const receipt = createCrawlerGenerationReceipt({
        cwd: fixture.work, generationToken: '9001-2', crawlerId: 'gamma', outcome: 'pushed',
        commit: git(fixture.work, ['rev-parse', 'HEAD']), remoteBaseCommit: fixture.initial,
        paths: ['data/jobs/by-crawler/gamma.json'],
      });
      writeReceipt(fixture, receipt);
    };
    gammaReceipt();

    // No exit file means no attested member failure.
    expect(finalizeCrawlerGroup(input).reasons).toEqual(['receipt_missing', 'wait_failed']);
    expect(readCrawlerGenerationLedger(fixture.work).at(-1)).toMatchObject({ schemaVersion: 2 });
    expect(readCrawlerGenerationLedger(fixture.work).at(-1)).not.toHaveProperty('failedCrawlerIds');

    // The finalizer selects only roster members and disregards a successful exit.
    fs.writeFileSync(path.join(dir, 'acme.crawl-exit'), '0\n');
    fs.writeFileSync(path.join(dir, 'beta.crawl-exit'), '1\n');
    fs.writeFileSync(path.join(dir, 'off-roster.crawl-exit'), '1\n');
    const manifest = finalizeCrawlerGroup(input);
    expect(manifest.reasons).toEqual(['wait_failed']);
    expect(validateGroupTerminalManifest(manifest)).toEqual({ valid: true, errors: [] });
    const ledger = readCrawlerGenerationLedger(fixture.work);
    expect(ledger.at(-1)).toMatchObject({
      schemaVersion: 3, failedCrawlerIds: ['beta'], valid: false, reasons: ['wait_failed'],
    });
    expect(validateCrawlerGenerationLedgerEntry(ledger.at(-1))).toEqual({ valid: true, errors: [] });

    // A succeeded crawl without receipt stays a delivery loss.
    fs.writeFileSync(path.join(dir, 'beta.crawl-exit'), '0\n');
    expect(finalizeCrawlerGroup(input).reasons).toEqual(['receipt_missing', 'wait_failed']);
    expect(readCrawlerGenerationLedger(fixture.work).at(-1)).toMatchObject({ schemaVersion: 2 });
    expect(readCrawlerGenerationLedger(fixture.work).at(-1)).not.toHaveProperty('failedCrawlerIds');
  });
});
