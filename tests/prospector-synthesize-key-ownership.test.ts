import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  root: '',
  prospectorDir: '',
  ledgerFile: '',
  productionKeys: new Set<string>(),
  appendLedger: vi.fn(),
  familyRecovery: vi.fn(() => []),
  legacyRecovery: vi.fn(() => []),
  store: { version: 1, candidates: {}, rejectedTombstones: {} } as any,
}));

vi.mock('../scripts/lib/prospector/config.mjs', async (importOriginal) => {
  const original = await importOriginal<typeof import('../scripts/lib/prospector/config.mjs')>();
  return {
    ...original,
    get ROOT() { return state.root; },
    get PROSPECTOR_DIR() { return state.prospectorDir; },
  };
});

vi.mock('../scripts/lib/prospector/coverage.mjs', () => ({
  loadCoverage: () => ({ keys: state.productionKeys }),
}));

vi.mock('../scripts/lib/prospector/candidate-store.mjs', () => ({
  loadCandidates: () => state.store,
  saveCandidates: vi.fn(),
  setStatus: vi.fn((store, key, status, patch = {}) => {
    Object.assign(store.candidates[key], patch, { status });
    return store.candidates[key];
  }),
  byStatus: (store, status) => Object.values(store.candidates).filter((candidate: any) => candidate.status === status),
  isSynthesisRetryDue: () => true,
  scheduleSynthesisRetry: () => null,
  statusCounts: () => ({}),
  resolveCandidateKey: (_store, key) => key,
  startLedgerPhase: vi.fn(),
  finishLedgerPhase: vi.fn(),
  recordCandidateAttempt: vi.fn(),
  appendLedger: state.appendLedger,
  requeueLegacyNoVacancyCandidates: state.legacyRecovery,
  requeueRejectedPlatformCandidates: state.familyRecovery,
  requeueMiskeyedCandidate: (store, key) => {
    const candidate = store.candidates[key];
    if (!candidate) return null;
    candidate.status = 'traced';
    delete candidate.crawlerKey;
    return candidate;
  },
}));

vi.mock('../scripts/lib/prospector/synthesize.mjs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../scripts/lib/prospector/synthesize.mjs')>(),
  synthesizeSpec: vi.fn(async () => ({ spec: null, reason: 'fixture', vacancies: [] })),
}));

describe('prospect-synthesize crawler-key ownership', () => {
  const originalArgv = process.argv;
  const originalLog = console.log;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'prospector-key-ownership-root-'));
    state.prospectorDir = path.join(state.root, 'data', 'prospector');
    state.ledgerFile = path.join(state.root, 'ledger.jsonl');
    fs.writeFileSync(state.ledgerFile, '');
    state.appendLedger.mockImplementation((event) => {
      fs.appendFileSync(state.ledgerFile, JSON.stringify(event) + '\n');
    });
    state.productionKeys = new Set();
    fs.mkdirSync(path.join(state.prospectorDir, 'crawlers'), { recursive: true });
    fs.writeFileSync(
      path.join(state.prospectorDir, 'crawlers', 'my.json'),
      JSON.stringify({ companyName: 'unselected employer' }),
    );
    state.store = {
      version: 1,
      candidates: {
        deferred: {
          key: 'deferred',
          status: 'traced',
          crawlerKey: 'my',
          tenantHost: 'my.jobalino.ch',
          name: 'Deferred Employer',
          domain: 'deferred.ch',
        },
        selected: {
          key: 'selected',
          status: 'promoted',
          crawlerKey: 'my',
          tenantHost: 'my.jobalino.ch',
          name: 'Selected Employer',
          domain: 'selected.ch',
        },
      },
      rejectedTombstones: {},
    };
    process.argv = ['node', 'scripts/prospect-synthesize.mjs', '--limit=1'];
    console.log = vi.fn();
  });

  afterEach(() => {
    process.argv = originalArgv;
    console.log = originalLog;
    vi.resetModules();
    fs.rmSync(state.root, { recursive: true, force: true });
  });

  it('keeps the old spec for an unselected live candidate at --limit=1', async () => {
    await import('../scripts/prospect-synthesize.mjs');

    expect(fs.existsSync(path.join(state.prospectorDir, 'crawlers', 'my.json'))).toBe(true);
    expect(state.store.candidates.deferred.crawlerKey).toBe('my');
    expect(state.store.candidates.selected.crawlerKey).toBeUndefined();
  });

  it('spends the only available slot on rekeying before family and legacy recovery', async () => {
    state.store.candidates.selected.sources = ['seco', 'tenant:jobalino.ch', 'seco'];
    await import('../scripts/prospect-synthesize.mjs');

    expect(state.familyRecovery).toHaveBeenCalledWith(state.store, expect.objectContaining({ limit: 0 }));
    expect(state.legacyRecovery).not.toHaveBeenCalled();
    const events = fs.readFileSync(state.ledgerFile, 'utf8').trim().split('\n').map((row) => JSON.parse(row));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      eventType: 'synthesis_attempt_started',
      key: 'selected',
      sources: ['seco', 'tenant:jobalino.ch'],
      attemptId: expect.any(String),
    });
    expect(events[1]).toMatchObject({
      eventType: 'p9_attempt_finished',
      phase: 'synthesize',
      attemptId: events[0].attemptId,
    });
    expect(Object.keys(events[1]).sort()).toEqual([
      'at', 'attemptId', 'browserMs', 'category', 'durationMs', 'eventType', 'httpStatus',
      'networkMs', 'phase', 'politeFetchCount', 'politeFetchMs', 'waitMs',
    ]);
  });

  it('simulates synthesis without adding an attempt to the ledger', async () => {
    process.argv.push('--dry-run');
    const { synthesizeSpec } = await import('../scripts/lib/prospector/synthesize.mjs');
    await import('../scripts/prospect-synthesize.mjs');

    expect(synthesizeSpec).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'selected' }));
    expect(state.appendLedger).not.toHaveBeenCalled();
    expect(fs.readFileSync(state.ledgerFile, 'utf8')).toBe('');
  });

  it('does not rekey a live candidate when its production spec is malformed', async () => {
    state.productionKeys = new Set(['my']);
    fs.writeFileSync(path.join(state.prospectorDir, 'crawlers', 'my.json'), '{');

    await import('../scripts/prospect-synthesize.mjs');

    expect(state.store.candidates.deferred.crawlerKey).toBe('my');
    expect(state.store.candidates.selected.crawlerKey).toBe('my');
    expect(fs.readFileSync(path.join(state.prospectorDir, 'crawlers', 'my.json'), 'utf8')).toBe('{');
  });
});
