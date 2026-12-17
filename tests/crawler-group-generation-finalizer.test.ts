import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { createCrawlerGenerationLedgerEntry, finalizeCrawlerGroup, memberCrawlStateDir, readCrawlerGenerationLedger, readMemberCrawlOutcomes, validateCrawlerGenerationLedgerEntry } from '../scripts/crawler-group-generation-finalizer.mjs';
import { digestDocument, validateGroupTerminalManifest } from '../scripts/lib/crawler-generation-contract.mjs';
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

async function withGitFetchFailure<T>(
  root: string,
  { failures, message }: { failures: number; message: string },
  operation: () => Promise<T>,
) {
  const wrapperDir = path.join(root, 'git-wrapper');
  const counterPath = path.join(root, 'git-fetch-attempts');
  fs.mkdirSync(wrapperDir);
  const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  const wrapperPath = path.join(wrapperDir, 'git');
  fs.writeFileSync(wrapperPath, `#!/bin/sh
if [ "$1" = fetch ]; then
  attempts=0
  if [ -f ${quote(counterPath)} ]; then attempts=$(cat ${quote(counterPath)}); fi
  attempts=$((attempts + 1))
  printf '%s\\n' "$attempts" > ${quote(counterPath)}
  if [ "$attempts" -le ${failures} ]; then
    printf '%s\\n' ${quote(`fatal: unable to access 'https://github.com/example/repo.git/': ${message}`)} >&2
    exit 128
  fi
fi
PATH=\${PATH#*:} exec git "$@"
`, { mode: 0o700 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${wrapperDir}:${originalPath ?? ''}`;
  try {
    const result = await operation();
    return { result, attempts: Number(fs.readFileSync(counterPath, 'utf8').trim()) };
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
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
  it('preserves the Nestlé slice when a current group-23 sibling has no receipt', async () => {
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

    const manifest = await finalizeCrawlerGroup({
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

  it('appends a digest-bound durable record without replacing prior runs', async () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const first = await finalizeCrawlerGroup(baseInput(fixture));
    const second = await finalizeCrawlerGroup({ ...baseInput(fixture), checkedAt: '2026-08-31T08:01:00.000Z' });
    const entries = readCrawlerGenerationLedger(fixture.work, 'data/crawler-generation-ledger.jsonl');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual(createCrawlerGenerationLedgerEntry(first));
    expect(entries[1]).toEqual(createCrawlerGenerationLedgerEntry(second));
    expect(entries.every((entry) => validateCrawlerGenerationLedgerEntry(entry).valid)).toBe(true);
    expect(entries[0].manifestDigest).not.toBe(entries[1].manifestDigest);
  });

  it('blocks readiness but still returns a diagnostic manifest after ledger history fails validation', async () => {
    const fixture = fixtureRepository();
    const ledger = path.join(fixture.work, 'data/crawler-generation-ledger.jsonl');
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    fs.writeFileSync(ledger, '{broken}\n');
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const manifest = await finalizeCrawlerGroup(baseInput(fixture));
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
  it('verifies the receipt commit and remote tip while ignoring a deliberately stale workspace', async () => {
    const fixture = fixtureRepository();
    fs.writeFileSync(path.join(fixture.work, fixture.slice), '{"jobs":[{"id":"pushed"}]}\n');
    git(fixture.work, ['add', fixture.slice]);
    git(fixture.work, ['commit', '-m', 'crawler']);
    const pushedCommit = git(fixture.work, ['rev-parse', 'HEAD']);
    git(fixture.work, ['push', 'origin', 'main']);
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'pushed', pushedCommit));
    fs.writeFileSync(path.join(fixture.work, fixture.slice), '{"jobs":[{"id":"stale-worktree"}]}\n');
    const before = fs.readFileSync(path.join(fixture.work, fixture.slice));

    const manifest = await finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(true);
    expect(manifest.slices[0]).toMatchObject({ path: fixture.slice, crawlerId: 'acme', receiptCommit: pushedCommit, persisted: true });
    expect(validateGroupTerminalManifest(manifest)).toEqual({ valid: true, errors: [] });
    expect(fs.readFileSync(path.join(fixture.work, fixture.slice))).toEqual(before);
  });

  it('covers full multi-file receipts and records explicit absence without inventing a slice', async () => {
    const fixture = fixtureRepository();
    const secondSlice = 'data/jobs/by-crawler/acme-extra.json';
    const absentSlice = 'data/jobs/by-crawler/acme-retired.json';
    fs.writeFileSync(path.join(fixture.work, secondSlice), '{"jobs":[]}\n');
    git(fixture.work, ['add', secondSlice]);
    git(fixture.work, ['commit', '-m', 'multi-slice']);
    git(fixture.work, ['push', 'origin', 'main']);
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice, secondSlice, absentSlice]));

    const manifest = await finalizeCrawlerGroup(baseInput(fixture));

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
  ])('fails closed for %s receipt', async (_label, arrange, reason) => {
    const fixture = fixtureRepository();
    arrange(fixture);
    const manifest = await finalizeCrawlerGroup(baseInput(fixture));
    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain(reason);
    expect(validateGroupTerminalManifest(manifest).valid).toBe(true);
  });

  it('detects a later remote mutation of a receipt-owned slice', async () => {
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

    const manifest = await finalizeCrawlerGroup(baseInput(fixture));
    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('slice_hash_mismatch');
  });

  it('rejects a forged receipt whose claimed base is not the commit parent', async () => {
    const fixture = fixtureRepository();
    fs.writeFileSync(path.join(fixture.work, fixture.slice), '{"jobs":[{"id":"pushed"}]}\n');
    git(fixture.work, ['add', fixture.slice]);
    git(fixture.work, ['commit', '-m', 'crawler']);
    git(fixture.work, ['push', 'origin', 'main']);
    const real = receiptFor(fixture, [fixture.slice]);
    const { digest: _digest, ...payload } = { ...real, remoteBaseCommit: 'f'.repeat(40) };
    writeReceipt(fixture, { ...payload, digest: digestDocument(payload) });

    const manifest = await finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('receipt_blob_mismatch');
  });

  it('rejects a valid receipt copied from a different generation directory', async () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial, '9001-1'));

    const manifest = await finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toEqual(expect.arrayContaining(['receipt_invalid', 'receipt_missing']));
    expect(manifest.verifiedCrawlers).toBe(0);
    expect(manifest.receiptEvidence).toEqual([]);
  });

  it('rejects a legacy receipt with no generation token in the token-bound finalizer', async () => {
    const fixture = fixtureRepository();
    const current = receiptFor(fixture, [fixture.slice], 'noop', fixture.initial);
    const { digest: _digest, generationToken: _generationToken, ...legacyPayload } = current;
    const legacy = { ...legacyPayload, schemaVersion: 1 };
    writeReceipt(fixture, { ...legacy, digest: digestDocument(legacy) });

    const manifest = await finalizeCrawlerGroup(baseInput(fixture));

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toEqual(expect.arrayContaining(['receipt_invalid', 'receipt_missing']));
    expect(manifest.verifiedCrawlers).toBe(0);
  });

  it('tags a group dispatched without its own generation token distinctly from a bad receipt', async () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));

    const manifest = await finalizeCrawlerGroup({ ...baseInput(fixture), generationToken: null });

    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('generation_token_missing');
    expect(manifest.reasons).not.toContain('receipt_invalid');
    expect(manifest.generationToken).toBeNull();
    expect(validateGroupTerminalManifest(manifest).valid).toBe(false);
    const [entry] = readCrawlerGenerationLedger(fixture.work, 'data/crawler-generation-ledger.jsonl');
    expect(entry.valid).toBe(false);
    expect(validateCrawlerGenerationLedgerEntry(entry)).toEqual({ valid: true, errors: [] });
  });

  it('records wait and bounded non-interactive fetch failures without changing data', async () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const before = fs.readFileSync(path.join(fixture.work, fixture.slice));
    fs.renameSync(fixture.remote, `${fixture.remote}.offline`);
    const manifest = await finalizeCrawlerGroup({ ...baseInput(fixture), waitOutcome: 'failure' });
    expect(manifest.reasons).toEqual(expect.arrayContaining(['wait_failed', 'remote_fetch_failed']));
    expect(manifest.reasons).not.toContain('slice_hash_mismatch');
    expect(fs.readFileSync(path.join(fixture.work, fixture.slice))).toEqual(before);
  });

  it('recovers the finalizer after a transient remote fetch failure', async () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));

    const { result: manifest, attempts } = await withGitFetchFailure(
      fixture.root,
      { failures: 1, message: 'Could not resolve host: github.com' },
      () => finalizeCrawlerGroup(baseInput(fixture)),
    );

    expect(attempts).toBe(2);
    expect(manifest.valid).toBe(true);
    expect(manifest.reasons).toEqual([]);
    expect(manifest.slices[0]).toMatchObject({ path: fixture.slice, persisted: true });
  });

  it('does not retry a remote fetch timeout or turn it into a valid manifest', async () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));

    const { result: manifest, attempts } = await withGitFetchFailure(
      fixture.root,
      { failures: 3, message: 'Operation timed out' },
      () => finalizeCrawlerGroup(baseInput(fixture)),
    );

    expect(attempts).toBe(1);
    expect(manifest.valid).toBe(false);
    expect(manifest.reasons).toContain('remote_fetch_failed');
    expect(manifest.reasons).not.toContain('slice_hash_mismatch');
  });

  it.each(['failure', 'cancelled'])('preserves the terminal job status %s and fails closed', async (waitOutcome) => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));

    const manifest = await finalizeCrawlerGroup({ ...baseInput(fixture), waitOutcome });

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

  it('threads the outcomes into the manifest and persists a wait_failed-only ledger record', async () => {
    const fixture = fixtureRepository();
    writeReceipt(fixture, receiptFor(fixture, [fixture.slice], 'noop', fixture.initial));
    const expectedCrawlers = [
      { crawlerId: 'acme', primarySlice: fixture.slice },
      { crawlerId: 'beta', primarySlice: 'data/jobs/by-crawler/beta.json' },
      { crawlerId: 'gamma', primarySlice: 'data/jobs/by-crawler/gamma.json' },
    ];
    const input = { ...baseInput(fixture), waitOutcome: 'failure', expectedCrawlers };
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

    const today = await finalizeCrawlerGroup(input);
    expect(today.reasons).toEqual(['receipt_missing', 'wait_failed']);

    const dir = stateDir({ 'acme.crawl-exit': '0\n', 'beta.crawl-exit': '1\n', 'gamma.crawl-exit': '0\n' });
    const manifest = await finalizeCrawlerGroup({
      ...input, memberCrawlOutcomes: readMemberCrawlOutcomes(dir, expectedCrawlers.map((entry) => entry.crawlerId)),
    });
    expect(manifest.reasons).toEqual(['wait_failed']);
    expect(validateGroupTerminalManifest(manifest)).toEqual({ valid: true, errors: [] });
    const ledger = readCrawlerGenerationLedger(fixture.work);
    expect(ledger.at(-1)).toMatchObject({ valid: false, reasons: ['wait_failed'] });
    expect(validateCrawlerGenerationLedgerEntry(ledger.at(-1))).toEqual({ valid: true, errors: [] });

    // A succeeded crawl without receipt stays a delivery loss.
    const lost = stateDir({ 'acme.crawl-exit': '0\n', 'beta.crawl-exit': '0\n', 'gamma.crawl-exit': '0\n' });
    expect((await finalizeCrawlerGroup({
      ...input, memberCrawlOutcomes: readMemberCrawlOutcomes(lost, expectedCrawlers.map((entry) => entry.crawlerId)),
    })).reasons).toEqual(['receipt_missing', 'wait_failed']);
  });
});
