import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  quotaFloorFairnessDecision, transactQuotaFloor,
} from '../scripts/ci/quota-floor-lease.mjs';
import { quotaFloorLeaseAdmission } from '../scripts/ci/check-quota-backoff.mjs';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    readFileSync: (path: string, encoding: 'utf8') => path === 'mock-credential-file'
      ? '{"type":"service_account","project_id":"frontaliere-ticino"}'
      : fs.readFileSync(path, encoding),
  };
});
vi.mock('../scripts/lib/global-data-pipeline-lease.mjs', () => ({
  DEFAULT_CLOUD_PROJECT_ID: 'frontaliere-ticino',
  GOOGLE_TOKEN_URL: 'https://oauth2.googleapis.com/token',
  createJwtAssertion: () => 'mock-signed-assertion',
}));

describe('shared quota-floor lease ledger', () => {
  const owner = 'issue-fix:issue-123:run-1:1';
  const candidate = { repo: 'owner/repo', kind: 'issue-fix', subject: 'issue-123', owner, nowSec: 1_000 };
  const admission = { ...candidate, required: true, runId: 'run-1', attempt: '1' };
  let update = 0;
  let entries: unknown[];
  let commits: unknown[][];
  let malformed = false;
  let missingReceipt = false;

  beforeEach(() => {
    entries = [];
    commits = [];
    update = 0;
    malformed = false;
    missingReceipt = false;
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', 'mock-credential-file');
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
      if (input.startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'mock' });
      if (input.endsWith(':beginTransaction')) return Response.json({ transaction: 'mock-tx' });
      if (input.endsWith(':rollback')) return Response.json({});
      if (input.endsWith(':commit')) {
        const payload = JSON.parse(String(init.body));
        expect(payload.transaction).toBe('mock-tx');
        const [write] = payload.writes;
        expect(write.currentDocument).toEqual(update > 0 ? { updateTime: String(update) } : { exists: false });
        entries = JSON.parse(write.update.fields.leases.stringValue);
        commits.push(entries);
        update += 1;
        return Response.json(missingReceipt ? {} : { writeResults: [{ updateTime: String(update) }] });
      }
      expect(input).toContain('?transaction=mock-tx');
      if (update === 0) return Response.json({}, { status: 404 });
      return Response.json({
        updateTime: String(update),
        fields: { version: { integerValue: '1' }, leases: { stringValue: malformed ? 'bad JSON' : JSON.stringify(entries) } },
      });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('counts only unexpired leases', async () => {
    update = 1;
    entries = [{ kind: 'repair', subject: 'pr-456', owner: 'repair:pr-456:run-2:1', expiresAt: 999 }];
    expect(await transactQuotaFloor({ ...candidate, ttlSec: 60, evaluate: (leases: unknown[]) => {
      expect(leases).toEqual([]);
      return { admit: true, reason: 'quota available' };
    } })).toMatchObject({ ok: true, acquired: true });
    expect(entries).toEqual([{ kind: candidate.kind, subject: candidate.subject, owner, expiresAt: 1_060 }]);
  });

  it('fails closed on a malformed Firestore document', async () => {
    update = 1;
    malformed = true;
    expect(await transactQuotaFloor(candidate)).toMatchObject({ ok: false });
    expect(commits).toHaveLength(0);
  });

  it('fails closed when an owner is reused for a different subject', async () => {
    update = 1;
    entries = [{ kind: 'repair', subject: 'pr-456', owner: 'repair:pr-123:run-1:1', expiresAt: 2_000 }];
    expect(await transactQuotaFloor(candidate)).toMatchObject({ ok: false });
    expect(commits).toHaveLength(0);
  });

  it('reuses one subject lease and rejects ambiguous reservations', async () => {
    await transactQuotaFloor(candidate);
    expect(await transactQuotaFloor(candidate)).toMatchObject({ ok: true, existing: true, owner });
    entries = [...entries, { kind: candidate.kind, subject: candidate.subject, owner, expiresAt: 3_000 }];
    expect(await transactQuotaFloor(candidate)).toMatchObject({ ok: false });
    expect(commits).toHaveLength(1);
  });

  it('keeps the peer fairness rule deterministic and fail-closed', () => {
    expect(quotaFloorFairnessDecision({ nowHour: 7, reservedHours: '7', peerQueue: 10, peerQueueMin: 10 }))
      .toMatchObject({ ok: true, hold: true });
    expect(quotaFloorFairnessDecision({ nowHour: 8, reservedHours: '7', peerQueue: 99, peerQueueMin: 10 }).hold)
      .toBe(false);
    expect(quotaFloorFairnessDecision({ nowHour: 7, reservedHours: '7', peerQueue: null, peerQueueMin: 10 }))
      .toMatchObject({ ok: false, hold: true });
    expect(quotaFloorFairnessDecision({ nowHour: 7, reservedHours: '7,not-an-hour', peerQueue: 10, peerQueueMin: 10 }))
      .toMatchObject({ ok: false, hold: true });
  });

  it('writes one lease and removes it by matching owner', async () => {
    expect(await transactQuotaFloor(candidate)).toMatchObject({ ok: true, acquired: true });
    expect(await transactQuotaFloor({ ...candidate, action: 'release' })).toMatchObject({ ok: true });
    expect(commits).toHaveLength(2);
    expect(entries).toEqual([]);
  });

  it('fails closed when Firestore does not return a commit receipt', async () => {
    missingReceipt = true;
    expect(await transactQuotaFloor(candidate)).toMatchObject({ ok: false });
  });

  it('does not release a lease owned by another run', async () => {
    await transactQuotaFloor(candidate);
    const loser = { ...admission, runId: 'loser' };
    expect(await quotaFloorLeaseAdmission(loser)).toMatchObject({ admit: false });
    expect(await quotaFloorLeaseAdmission({ ...loser, action: 'release' })).toMatchObject({ admit: false });
    expect(commits).toHaveLength(1);
  });

  it('adopts a drainer reservation and releases it from the admitted run', async () => {
    const drainerOwner = 'issue-fix:issue-123:drainer-123:1';
    await transactQuotaFloor({ ...candidate, owner: drainerOwner, action: 'reserve' });
    expect(await quotaFloorLeaseAdmission(admission)).toMatchObject({ admit: true, acquired: true, owned: true, reused: true, owner });
    expect(await transactQuotaFloor({ ...candidate, owner: drainerOwner, action: 'release' })).toMatchObject({ ok: false });
    expect(await quotaFloorLeaseAdmission({ ...admission, action: 'release' })).toMatchObject({ admit: true, reason: 'lease released' });
    expect(commits).toHaveLength(3);
    expect(entries).toEqual([]);
  });
});
