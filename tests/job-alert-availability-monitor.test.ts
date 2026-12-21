import { describe, expect, it, vi } from 'vitest';
import {
  evaluateJobAlertAvailability,
  recordJobAlertAvailability,
  syncJobAlertAvailabilityIssue,
} from '../scripts/lib/job-alert-availability-monitor.mjs';

const day = '2026-12-19';
const sample = { day, complete: true, subscribersEvaluated: 120, emailsAccepted: 60, measuredAt: `${day}T05:30:00Z` };
const history = [100, 10, 90, 110, 150, 100, 101].map((subscribersWithNewJobs) => ({
  complete: true, subscribersWithNewJobs,
}));

describe('job-alert availability monitor', () => {
  it('alarms on zero even without a baseline', () => {
    expect(evaluateJobAlertAvailability({ ...sample, subscribersWithNewJobs: 0 }, []))
      .toEqual({ status: 'alarm', median: null });
  });

  it('uses the seven-day median with a strict 20% threshold', () => {
    expect(evaluateJobAlertAvailability({ ...sample, subscribersWithNewJobs: 19 }, history))
      .toEqual({ status: 'alarm', median: 100 });
    expect(evaluateJobAlertAvailability({ ...sample, subscribersWithNewJobs: 20 }, history))
      .toEqual({ status: 'normal', median: 100 });
  });

  it('does not open or close on incomplete data or an immature baseline', () => {
    expect(evaluateJobAlertAvailability({ ...sample, complete: false, subscribersWithNewJobs: 0 }, history).status)
      .toBe('incomplete');
    expect(evaluateJobAlertAvailability({ ...sample, subscribersWithNewJobs: 20 }, history.slice(1)).status)
      .toBe('baseline-pending');
  });

  it('keeps the first measurement and reports a zero only once on rerun', async () => {
    let stored: Record<string, unknown> | undefined;
    const ref = {
      get: vi.fn(async () => ({ data: () => stored })),
      create: vi.fn(async (value) => { stored = value; }),
      update: vi.fn(async (value) => { stored = { ...stored, ...value }; }),
    };
    const collection = {
      doc: vi.fn(() => ref),
      orderBy: vi.fn().mockReturnThis(),
      startAt: vi.fn().mockReturnThis(),
      endBefore: vi.fn().mockReturnThis(),
      get: vi.fn(async () => ({ docs: [] })),
    };
    const db = { collection: vi.fn(() => collection) };
    const open = vi.fn(async () => ({ number: 42, persisted: true }));
    const syncIssue = vi.fn(async (row) => syncJobAlertAvailabilityIssue(row, { findOpen: () => [], open }));
    const first = await recordJobAlertAvailability(db, { ...sample, subscribersWithNewJobs: 0 }, { syncIssue });
    const retry = await recordJobAlertAvailability(db, { ...sample, subscribersWithNewJobs: 80 }, { syncIssue });
    expect(first).toMatchObject({ status: 'alarm', issueOutcome: { action: 'reported', issueNumber: 42 } });
    expect(retry).toEqual(first);
    expect(open).toHaveBeenCalledTimes(1);
    expect(ref.create).toHaveBeenCalledTimes(1);
    expect(collection.startAt).toHaveBeenCalledWith('2026-12-12');
    expect(collection.endBefore).toHaveBeenCalledWith(day);
  });

  it('reuses an open alarm and closes it when the count recovers', async () => {
    const open = vi.fn();
    const close = vi.fn(async () => ({ persisted: true }));
    const findOpen = (title: string) => [{ number: 42, title }];
    const deps = { findOpen, open, close };
    expect(await syncJobAlertAvailabilityIssue({ status: 'alarm' }, deps))
      .toEqual({ action: 'already-open', issueNumber: 42 });
    expect(await syncJobAlertAvailabilityIssue({ status: 'normal' }, deps)).toEqual({ action: 'closed' });
    expect(open).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
