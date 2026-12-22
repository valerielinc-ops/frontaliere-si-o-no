import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditBorderWaitWindow } from '../scripts/audit-border-wait-window.mjs';

const FROM = '2026-12-22T00:00:00Z';
const TO = '2027-01-05T00:00:00Z';
const MIRRORS = ['data/border-wait-current.json', 'public/data/border-wait-current.json'];
let cwd: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const slotAt = (hour: number) => new Date(Date.parse(FROM) + hour * 3600_000).toISOString();

function snapshot(hour: number, runId: string, runAttempt = '1') {
  const updatedAt = new Date(Date.parse(slotAt(hour)) + 120_000).toISOString();
  return {
    updatedAt,
    collectionRun: {
      slotUtc: slotAt(hour), runId, runAttempt, sourceSha: 'a'.repeat(40),
      measurementStartedAt: slotAt(hour), batchLastUpdate: updatedAt,
    },
    perCrossing: {
      fresh: { lastUpdate: updatedAt, waitQuality: 'live', crossingProvider: 'tomtom', waitTimeMinutes: 0 },
      stale: { lastUpdate: FROM, waitQuality: 'live', crossingProvider: 'here', waitTimeMinutes: 2 },
      static: { lastUpdate: updatedAt, waitQuality: 'unavailable', crossingProvider: 'tomtom', waitTimeMinutes: 0 },
    },
  };
}

function commit(hour: number, left: unknown, right: unknown = left) {
  MIRRORS.forEach((name, index) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), JSON.stringify(index === 0 ? left : right));
  });
  git('add', '--', ...MIRRORS);
  const when = new Date(Date.parse(slotAt(hour)) + 300_000).toISOString();
  execFileSync('git', ['commit', '-qm', 'snapshot fixture'], {
    cwd, env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
  });
  return git('rev-parse', 'HEAD');
}

const audit = (asOf: string) => auditBorderWaitWindow({ cwd, ref: 'HEAD', from: FROM, to: TO, asOf });

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'audit-border-wait-window-'));
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('rendiconto Git valichi', () => {
  it('conta una copia live a zero, separa stantie, statiche e slot futuri', () => {
    const first = commit(5, snapshot(5, '100'));
    const second = snapshot(6, '101');
    second.perCrossing.fresh.waitQuality = 'unavailable';
    commit(6, second);
    const report = audit(slotAt(7));
    expect(report).toMatchObject({ expectedSlots: 96, requiredQualifiedSlots: 87,
      counts: { qualified: 1, 'observed-unqualified': 1, ambiguous: 0, missing: 1, future: 93 } });
    expect(report.slots[0].evidence).toMatchObject([
      { commit: first, batchCrossings: 2, qualifiedCrossings: 1, byProvider: { tomtom: 1 } },
    ]);
    expect(audit(TO).counts).toMatchObject({ missing: 94, future: 0 });
  });

  it('mantiene una sola prova per blob e rende ambigui i tentativi concorrenti', () => {
    const original = snapshot(5, '100');
    const first = commit(5, original);
    commit(6, snapshot(6, '101'));
    commit(7, original);
    expect(audit(slotAt(8)).slots[0].evidence.map(item => item.commit)).toEqual([first]);
    const conflict = commit(8, snapshot(5, '100', '2'));
    const report = audit(slotAt(9));
    expect(report.slots[0]).toMatchObject({ status: 'ambiguous', evidence: [{ commit: first }, { commit: conflict }] });
    expect(report.counts.qualified).toBe(1);
  });

  it('esclude mirror discordanti e snapshot senza provenienza, con cutoff del commit', () => {
    commit(5, snapshot(5, '100'), { ...snapshot(5, '100'), extra: true });
    commit(6, { updatedAt: slotAt(6), perCrossing: {} });
    commit(7, snapshot(7, '102'));
    expect(audit(slotAt(7))).toMatchObject({ counts: { ambiguous: 1, missing: 2, qualified: 0 },
      skipped: { missingOrDifferentMirrors: 1, missingOrInvalidProvenance: 1 } });
    expect(audit(slotAt(8)).counts.qualified).toBe(1);
  });
});
