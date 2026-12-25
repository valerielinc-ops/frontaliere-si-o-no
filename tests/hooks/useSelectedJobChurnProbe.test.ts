// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHURN_LIMIT, CHURN_WINDOW_MS, useSelectedJobChurnProbe } from '@/hooks/useSelectedJobChurnProbe';
import { reportCaughtError } from '@/services/errorReporter';

vi.mock('@/services/errorReporter', () => ({ reportCaughtError: vi.fn() }));

const jobs: unknown[] = [];
const unscopedJobs: unknown[] = [];
const job = () => ({ id: 'example-id', slug: 'example-slug' });

function mountProbe() {
  return renderHook((props) => useSelectedJobChurnProbe(props.selectedJob, props.jobs, unscopedJobs), {
    initialProps: { selectedJob: job(), jobs },
  });
}

describe('useSelectedJobChurnProbe', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(reportCaughtError).mockClear();
  });

  it('reports once per mount above the threshold, naming the sources that moved', () => {
    const { rerender } = mountProbe();
    for (let i = 0; i < CHURN_LIMIT * 3; i++) rerender({ selectedJob: job(), jobs: [] });

    expect(reportCaughtError).toHaveBeenCalledTimes(1);
    const [error, context] = vi.mocked(reportCaughtError).mock.calls[0];
    expect((error as Error).message).toBe('selectedJob loop >50/5s jobs=51 unscopedJobs=0 id=0 slug=0');
    expect(context).toBe('jobBoard.selectedJobChurn');
  });

  it('stays silent at the threshold and when the same object is kept', () => {
    const { rerender } = mountProbe();
    let selectedJob = job();
    for (let i = 0; i < CHURN_LIMIT; i++) rerender({ selectedJob: (selectedJob = job()), jobs });
    for (let i = 0; i < CHURN_LIMIT; i++) rerender({ selectedJob, jobs: [] });

    expect(reportCaughtError).not.toHaveBeenCalled();
  });

  it('stays silent when the changes are spread over more than the window', () => {
    const { rerender } = mountProbe();
    for (let i = 0; i < CHURN_LIMIT * 3; i++) {
      vi.advanceTimersByTime(CHURN_WINDOW_MS / 10);
      rerender({ selectedJob: job(), jobs });
    }

    expect(reportCaughtError).not.toHaveBeenCalled();
  });
});
