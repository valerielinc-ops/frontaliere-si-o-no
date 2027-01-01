import { describe, expect, it } from 'vitest';
import {
  acquireQuotaFloorLease,
  cleanupQuotaFloorLedger,
  parseQuotaFloorLedger,
  quotaFloorFairnessDecision,
  quotaFloorLeaseDecision,
  quotaFloorLeaseExpiry,
  quotaFloorLeaseMarker,
  quotaFloorLeaseOwner,
  quotaFloorReleaseMarker,
  QUOTA_FLOOR_CLEANUP_MAX_DELETES,
  QUOTA_FLOOR_CLEANUP_THRESHOLD,
  QUOTA_FLOOR_LEDGER_ISSUE,
  readQuotaFloorLedger,
  releaseQuotaFloorLease,
} from '../scripts/ci/quota-floor-lease.mjs';
import { quotaFloorLeaseAdmission } from '../scripts/ci/check-quota-backoff.mjs';

describe('shared quota-floor lease ledger', () => {
  const lease = quotaFloorLeaseMarker({
    kind: 'issue-fix',
    subject: 'issue-123',
    owner: 'issue-fix:issue-123:run-1:1',
    expiresAt: 2_000,
  });

  it('counts only unexpired, unreleased leases', () => {
    const ledger = parseQuotaFloorLedger([
      [{ id: 1, body: lease }],
      [{ id: 2, body: quotaFloorReleaseMarker('issue-fix:issue-123:run-1:1') }],
      [{ id: 3, body: quotaFloorLeaseMarker({
        kind: 'repair', subject: 'pr-456', owner: 'repair:pr-456:run-2:1', expiresAt: 999,
      }) }],
    ], { nowSec: 1_000 });

    expect(ledger).toMatchObject({
      ok: true,
      activeCounts: { repair: 0, 'issue-fix': 0 },
    });
    expect(ledger.activeLeases).toEqual([]);
    expect(ledger.leases).toHaveLength(2);
  });

  it('fails closed on an invalid marker instead of treating it as an empty ledger', () => {
    const ledger = parseQuotaFloorLedger([
      { body: '<!-- QUOTA_FLOOR_LEASE v1 kind=repair subject=pr-1 owner=bad value -->' },
    ], { nowSec: 1_000 });
    expect(ledger.ok).toBe(false);
    expect(ledger.activeLeases).toEqual([]);
  });

  it('fails closed when an owner is reused for a second active lease', () => {
    const duplicate = quotaFloorLeaseMarker({
      kind: 'repair',
      subject: 'pr-456',
      owner: 'repair:pr-456:run-1:1',
      expiresAt: 3_000,
    });
    const ledger = parseQuotaFloorLedger([
      { body: quotaFloorLeaseMarker({
        kind: 'repair', subject: 'pr-123', owner: 'repair:pr-456:run-1:1', expiresAt: 2_000,
      }) },
      { body: duplicate },
    ], { nowSec: 1_000 });
    expect(ledger.ok).toBe(false);
    expect(ledger.activeLeases).toEqual([]);
  });

  it('reuses one subject lease and rejects ambiguous concurrent reservations', () => {
    const first = parseQuotaFloorLedger([{ body: lease }], { nowSec: 1_000 });
    expect(quotaFloorLeaseDecision(first, { kind: 'issue-fix', subject: 'issue-123' }))
      .toMatchObject({ admit: true, existing: { owner: 'issue-fix:issue-123:run-1:1' } });

    const second = parseQuotaFloorLedger([
      { body: lease },
      { body: quotaFloorLeaseMarker({
        kind: 'issue-fix', subject: 'issue-123', owner: 'issue-fix:issue-123:run-2:1', expiresAt: 3_000,
      }) },
    ], { nowSec: 1_000 });
    expect(quotaFloorLeaseDecision(second, { kind: 'issue-fix', subject: 'issue-123' }))
      .toMatchObject({ admit: false, reason: 'multiple active quota floor leases for subject' });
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

  it('posts one lease comment and deletes that exact comment on release', () => {
    const commands: string[][] = [];
    const owner = quotaFloorLeaseOwner({ kind: 'repair', subject: 'pr-9', runId: 'run-9', attempt: '1' });
    const acquired = acquireQuotaFloorLease({
      repo: 'owner/repo', kind: 'repair', subject: 'pr-9', owner, expiresAt: quotaFloorLeaseExpiry(1_000, 60),
      runCommand: (args) => { commands.push(args); return JSON.stringify({ id: 91 }); },
    });
    const released = releaseQuotaFloorLease({
      repo: 'owner/repo', owner, commentId: acquired.commentId,
      runCommand: (args) => { commands.push(args); },
    });
    expect(acquired.ok).toBe(true);
    expect(released.ok).toBe(true);
    expect(commands).toEqual([
      [
        'api', '--method', 'POST', `repos/owner/repo/issues/${QUOTA_FLOOR_LEDGER_ISSUE}/comments`, '--raw-field',
        `body=${acquired.marker}`,
      ],
      [
        'api', '--method', 'DELETE', 'repos/owner/repo/issues/comments/91',
      ],
    ]);
  });

  it('fails closed when GitHub does not return the created comment id', () => {
    expect(acquireQuotaFloorLease({
      repo: 'owner/repo', kind: 'repair', subject: 'pr-9',
      owner: 'repair:pr-9:run-9:1', expiresAt: 2_000,
      runCommand: () => '{}',
    })).toMatchObject({ ok: false, reason: expect.stringContaining('commentId') });
  });

  it('does not release a reservation reused from another run', () => {
    const winnerOwner = quotaFloorLeaseOwner({ kind: 'issue-fix', subject: 'issue-123', runId: 'winner', attempt: '1' });
    const marker = quotaFloorLeaseMarker({ kind: 'issue-fix', subject: 'issue-123', owner: winnerOwner, expiresAt: 2_000 });
    const commands: string[][] = [];
    const runJson = () => [{ id: 1, body: marker }];

    expect(quotaFloorLeaseAdmission({
      required: true,
      action: 'acquire',
      kind: 'issue-fix',
      repo: 'owner/repo',
      subject: 'issue-123',
      nowSec: 1_000,
      runId: 'loser',
      attempt: '1',
      runJson,
      runCommand: (args) => { commands.push(args); },
    })).toMatchObject({ admit: true, acquired: false, owned: false, reused: true, owner: winnerOwner });
    expect(commands).toHaveLength(0);

    expect(quotaFloorLeaseAdmission({
      required: true,
      action: 'release',
      kind: 'issue-fix',
      repo: 'owner/repo',
      subject: 'issue-123',
      owner: winnerOwner,
      nowSec: 1_000,
      runId: 'loser',
      attempt: '1',
      runJson,
      runCommand: (args) => { commands.push(args); },
    })).toMatchObject({ admit: false, reason: 'quota floor release owner mismatch' });
    expect(commands).toHaveLength(0);
  });

  it('gates provider work and releases only a lease acquired by the current run', () => {
    const owner = quotaFloorLeaseOwner({ kind: 'issue-fix', subject: 'issue-123', runId: 'run-1', attempt: '1' });
    const marker = quotaFloorLeaseMarker({ kind: 'issue-fix', subject: 'issue-123', owner, expiresAt: 2_000 });
    const commands: string[][] = [];

    expect(quotaFloorLeaseAdmission({
      required: true,
      action: 'acquire',
      kind: 'issue-fix',
      repo: 'owner/repo',
      subject: 'issue-123',
      nowSec: 1_000,
      runId: 'run-1',
      attempt: '1',
      runJson: () => [],
      runCommand: (args) => { commands.push(args); return JSON.stringify({ id: 77 }); },
    })).toMatchObject({ admit: true, acquired: true, owned: true, reused: false, owner });
    expect(commands).toHaveLength(1);

    expect(quotaFloorLeaseAdmission({
      required: true,
      action: 'release',
      kind: 'issue-fix',
      repo: 'owner/repo',
      subject: 'issue-123',
      owner,
      nowSec: 1_000,
      runId: 'run-1',
      attempt: '1',
      runJson: () => [{ id: 1, body: marker }],
      runCommand: (args) => { commands.push(args); },
    })).toMatchObject({ admit: true, reason: 'lease released' });
    expect(commands).toHaveLength(2);
    expect(commands[1]).toEqual(['api', '--method', 'DELETE', 'repos/owner/repo/issues/comments/1']);

    expect(quotaFloorLeaseAdmission({
      required: true,
      action: 'release',
      kind: 'issue-fix',
      repo: 'owner/repo',
      subject: 'issue-123',
      owner: 'issue-fix:issue-123:other:1',
      nowSec: 1_000,
      runJson: () => [{ id: 1, body: marker }],
    })).toMatchObject({ admit: false, reason: 'quota floor release owner mismatch' });
  });
});

type LedgerComment = {
  id: number;
  created_at: string;
  body: string;
  user: { login: string; type: string };
};

const GITHUB_COMMENT_CAP = 2_500;
const NOW_SEC = 1_800_000_000;
const HOUR = 3_600;

/**
 * Registro con lo stesso comportamento osservato su GitHub: oltre il tetto il
 * POST risponde 403, la lettura è paginata dal commento più vecchio.
 */
function fakeLedger(comments: LedgerComment[], { onDelete }: { onDelete?: (id: number) => void } = {}) {
  const state = { comments: [...comments], deleted: [] as number[], posted: [] as string[], attempts: 0 };
  let nextId = 9_000_000;
  const runJson = (args: string[]) => {
    const url = new URL(args.find((arg) => arg.startsWith('repos/')) || '', 'https://api.github.com/');
    const since = url.searchParams.get('since');
    const perPage = Number(url.searchParams.get('per_page') || 30);
    const rows = state.comments.filter((row) => !since || Date.parse(row.created_at) >= Date.parse(since));
    const pages: LedgerComment[][] = [];
    for (let i = 0; i < rows.length; i += perPage) pages.push(rows.slice(i, i + perPage));
    return pages.length ? pages : [[]];
  };
  const runCommand = (args: string[]) => {
    if (args[2] === 'DELETE') {
      const id = Number(args[3].split('/').pop());
      state.attempts += 1;
      onDelete?.(id);
      const index = state.comments.findIndex((row) => row.id === id);
      if (index < 0) throw new Error('Command failed: gh api\ngh: Not Found (HTTP 404)');
      state.comments.splice(index, 1);
      state.deleted.push(id);
      return '';
    }
    if (state.comments.length >= GITHUB_COMMENT_CAP) {
      throw new Error('gh: Commenting is disabled on issues with more than 2500 comments (HTTP 403)');
    }
    const body = args[args.length - 1].replace(/^body=/, '');
    state.posted.push(body);
    nextId += 1;
    state.comments.push(row(nextId, body, { ageSec: 0 }));
    return JSON.stringify({ id: nextId });
  };
  return { state, runJson, runCommand };
}

function row(id: number, body: string, { ageSec = 48 * HOUR, login = 'frontaliere-automation[bot]', type = 'Bot' } = {}): LedgerComment {
  return { id, created_at: new Date((NOW_SEC - ageSec) * 1000).toISOString(), body, user: { login, type } };
}

function leaseRow(id: number, expiresAt: number, options: { ageSec?: number; login?: string; type?: string } = {}) {
  return row(id, quotaFloorLeaseMarker({
    kind: 'issue-fix', subject: `issue-${id}`, owner: `issue-fix:issue-${id}:drainer-1:1`, expiresAt,
  }), options);
}

const expiredRows = (count: number, firstId = 1_000) =>
  Array.from({ length: count }, (_, index) => leaseRow(firstId + index, NOW_SEC - 24 * HOUR));

let ledgerRepo = 0;
function acquireThroughLedger(ledger: ReturnType<typeof fakeLedger>, { repo = `owner/repo-${ledgerRepo += 1}`, subject = 'issue-new' } = {}) {
  const read = readQuotaFloorLedger({ repo, nowSec: NOW_SEC, runJson: ledger.runJson });
  const acquired = acquireQuotaFloorLease({
    repo, kind: 'issue-fix', subject, owner: `issue-fix:${subject}:run-1:1`, expiresAt: NOW_SEC + 6 * HOUR,
    runCommand: ledger.runCommand,
  });
  return { repo, read, acquired };
}

describe('pulizia del registro quota-floor', () => {
  it('col registro pieno pulisce i lease scaduti più vecchi e poi acquisisce', () => {
    const ledger = fakeLedger(expiredRows(GITHUB_COMMENT_CAP));
    const { acquired } = acquireThroughLedger(ledger);

    expect(acquired).toMatchObject({ ok: true });
    expect(ledger.state.posted).toHaveLength(1);
    const deleted = ledger.state.deleted;
    expect(deleted.length).toBeGreaterThan(0);
    expect(deleted.length).toBeLessThanOrEqual(QUOTA_FLOOR_CLEANUP_MAX_DELETES);
    expect(deleted).toEqual(deleted.map((_, index) => 1_000 + index));
  });

  it('rientra sotto la soglia in poche esecuzioni e poi non elimina più nulla', () => {
    const ledger = fakeLedger(expiredRows(GITHUB_COMMENT_CAP));
    let runs = 0;
    while (ledger.state.comments.length > QUOTA_FLOOR_CLEANUP_THRESHOLD && runs < 50) {
      runs += 1;
      expect(acquireThroughLedger(ledger, { subject: `issue-run-${runs}` }).acquired.ok).toBe(true);
    }
    expect(runs).toBeLessThanOrEqual(12);
    const deleted = ledger.state.deleted.length;
    expect(acquireThroughLedger(ledger, { subject: 'issue-after' }).acquired.ok).toBe(true);
    expect(ledger.state.deleted).toHaveLength(deleted);
  });

  it('sotto la soglia non tocca il registro', () => {
    const ledger = fakeLedger(expiredRows(QUOTA_FLOOR_CLEANUP_THRESHOLD));
    expect(acquireThroughLedger(ledger).acquired.ok).toBe(true);
    expect(ledger.state.attempts).toBe(0);
  });

  it('non elimina mai un lease attivo o scaduto da troppo poco', () => {
    const kept = [
      leaseRow(1, NOW_SEC + HOUR, { ageSec: 5 * HOUR }),
      leaseRow(2, NOW_SEC - 60, { ageSec: 6 * HOUR + 60 }),
    ];
    const ledger = fakeLedger([...kept, ...expiredRows(GITHUB_COMMENT_CAP - kept.length)]);
    expect(acquireThroughLedger(ledger).acquired.ok).toBe(true);
    expect(ledger.state.deleted.length).toBeGreaterThan(0);
    expect(ledger.state.comments.map((comment) => comment.id)).toEqual(expect.arrayContaining([1, 2]));
  });

  it('non elimina mai un commento estraneo o di un altro autore', () => {
    const old = NOW_SEC - 24 * HOUR;
    const marker = leaseRow(4, old).body;
    const kept = [
      row(1, 'Commento umano'),
      row(2, '<!-- NATIVE_AUTO_MERGE_LEASE: {"version":1} -->'),
      row(3, `Cito il marker: ${marker}`),
      leaseRow(4, old, { login: 'valerielinc-ops', type: 'User' }),
      leaseRow(5, old, { login: 'github-actions[bot]' }),
      { ...leaseRow(6, old), user: undefined as unknown as LedgerComment['user'] },
      leaseRow(7, old, { type: 'User' }),
    ];
    const ledger = fakeLedger([...kept, ...expiredRows(GITHUB_COMMENT_CAP - kept.length)]);
    expect(acquireThroughLedger(ledger).acquired.ok).toBe(true);
    expect(ledger.state.deleted.length).toBeGreaterThan(0);
    expect(ledger.state.deleted.filter((id) => id <= 7)).toEqual([]);
  });

  it('elimina il lease rilasciato ma tiene il suo rilascio finché il lease è nel registro', () => {
    const releasedOwner = 'issue-fix:issue-1:drainer-1:1';
    const ledger = fakeLedger([
      leaseRow(1, NOW_SEC + HOUR, { ageSec: 5 * HOUR }),
      row(2, quotaFloorReleaseMarker(releasedOwner)),
      row(3, quotaFloorReleaseMarker('issue-fix:issue-77:drainer-1:1')),
      ...expiredRows(QUOTA_FLOOR_CLEANUP_THRESHOLD),
    ]);
    acquireThroughLedger(ledger);
    expect(ledger.state.deleted).toEqual(expect.arrayContaining([1, 3]));
    expect(ledger.state.deleted).not.toContain(2);
  });

  it('tollera il 404 di un commento già eliminato da una esecuzione concorrente', () => {
    const ledger = fakeLedger(expiredRows(GITHUB_COMMENT_CAP));
    const repo = 'owner/repo-concurrent';
    readQuotaFloorLedger({ repo, nowSec: NOW_SEC, runJson: ledger.runJson });
    ledger.state.comments.splice(0, 5);
    const acquired = acquireQuotaFloorLease({
      repo, kind: 'issue-fix', subject: 'issue-new', owner: 'issue-fix:issue-new:run-1:1', expiresAt: NOW_SEC + HOUR,
      runCommand: ledger.runCommand,
    });
    expect(acquired.ok).toBe(true);
    expect(ledger.state.attempts).toBe(ledger.state.deleted.length + 5);
  });

  it('se la pulizia fallisce non acquisisce il lease, neanche al tentativo successivo dello stesso processo', () => {
    // 2.000 commenti: il POST riuscirebbe, quindi il rifiuto viene dalla pulizia.
    const ledger = fakeLedger(expiredRows(2_000), {
      onDelete: () => { throw new Error('gh: Resource not accessible by integration (HTTP 403)'); },
    });
    const { repo, acquired } = acquireThroughLedger(ledger);
    expect(acquired).toMatchObject({ ok: false, reason: expect.stringContaining('HTTP 403') });
    expect(acquireQuotaFloorLease({
      repo, kind: 'issue-fix', subject: 'issue-2', owner: 'issue-fix:issue-2:run-1:1', expiresAt: NOW_SEC + HOUR,
      runCommand: ledger.runCommand,
    }).ok).toBe(false);
    expect(ledger.state.attempts).toBe(1);
    expect(ledger.state.posted).toEqual([]);
  });

  it('esegue un solo lotto per processo anche con più lease da acquisire', () => {
    const ledger = fakeLedger(expiredRows(GITHUB_COMMENT_CAP));
    const { repo } = acquireThroughLedger(ledger);
    const afterFirst = ledger.state.attempts;
    expect(acquireQuotaFloorLease({
      repo, kind: 'issue-fix', subject: 'issue-2', owner: 'issue-fix:issue-2:run-1:1', expiresAt: NOW_SEC + HOUR,
      runCommand: ledger.runCommand,
    }).ok).toBe(true);
    expect(ledger.state.attempts).toBe(afterFirst);
  });

  it('si ferma al tempo massimo senza trattarlo come un errore', () => {
    const ledger = fakeLedger(expiredRows(2_000));
    let clock = 0;
    const result = cleanupQuotaFloorLedger({
      repo: 'owner/repo', comments: ledger.state.comments.slice(), nowSec: NOW_SEC, maxMs: 1_000,
      clockMs: () => { clock += 300; return clock; },
      runCommand: ledger.runCommand,
    });
    expect(result).toMatchObject({ ok: true });
    expect(result.deleted).toBeGreaterThan(0);
    expect(result.deleted).toBeLessThan(5);
  });

  it('vede il lease attivo anche se una pulizia concorrente sposta le pagine durante la lettura', () => {
    const active = leaseRow(8_000, NOW_SEC + HOUR, { ageSec: 5 * HOUR });
    const shifted = [expiredRows(30, 1_000), expiredRows(30, 1_031)];
    const ledger = readQuotaFloorLedger({
      repo: 'owner/repo-shift',
      nowSec: NOW_SEC,
      runJson: (args) => (args.some((arg) => arg.includes('since=')) ? [[active]] : shifted),
    });
    expect(ledger.ok).toBe(true);
    expect(ledger.activeLeases.map((lease) => lease.commentId)).toEqual([8_000]);
  });
});
