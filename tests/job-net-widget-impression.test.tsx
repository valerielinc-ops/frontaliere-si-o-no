/**
 * `job_net_widget_impression` means «the box was on screen», once per ad.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JobNetWidgetImpression from '@/components/community/JobNetWidgetImpression';
import { resetCaptureImpressionClaimsForTests } from '@/hooks/useCaptureImpression';
import { Analytics } from '@/services/analytics';

vi.mock(import('@/services/botPatterns'), async (importOriginal) => ({
  ...(await importOriginal()),
  isLikelyBot: () => false,
}));

const observers = new Map<Element, (ratio: number) => void>();

class FakeObserver {
  constructor(private cb: IntersectionObserverCallback) {}
  observe(node: Element) {
    observers.set(node, (ratio) => this.cb(
      [{ isIntersecting: ratio > 0, intersectionRatio: ratio, target: node } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    ));
  }
  disconnect() {}
}

const scrollTo = (node: Element | null, ratio: number) => act(() => observers.get(node as Element)?.(ratio));

describe('JobNetWidgetImpression', () => {
  // Analytics is mocked for the whole suite (tests/setup-common.ts).
  const impression = vi.mocked(Analytics.trackJobNetWidgetImpression);

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    impression.mockClear();
  });

  afterEach(() => {
    cleanup();
    observers.clear();
    resetCaptureImpressionClaimsForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const box = (id: string) => (
    <>
      <JobNetWidgetImpression jobId={id} jobKey={`id|${id}`}><p>mobile</p></JobNetWidgetImpression>
      <JobNetWidgetImpression jobId={id} jobKey={`id|${id}`}><p>desktop</p></JobNetWidgetImpression>
    </>
  );

  it('waits for the box to be visible and counts an ad once across its slots', () => {
    const { container, rerender } = render(box('a'));
    const [mobile, desktop] = [...container.children];
    expect(impression).not.toHaveBeenCalled();
    scrollTo(mobile, 0.1);
    expect(impression).not.toHaveBeenCalled();
    scrollTo(mobile, 1);
    scrollTo(desktop, 1);
    expect(impression.mock.calls).toEqual([['a']]);

    rerender(box('b'));
    expect(impression).toHaveBeenCalledTimes(1);
    scrollTo(mobile, 1);
    expect(impression.mock.calls).toEqual([['a'], ['b']]);
  });

  it('is the only source of the event on the job board', () => {
    const board = readFileSync(resolve(__dirname, '..', 'components/community/JobBoard.tsx'), 'utf8');
    expect(board).not.toContain('trackJobNetWidgetImpression(');
    expect(board).toContain('<JobNetWidgetImpression jobId={selectedJob.id} jobKey={buildListingDedupKey(selectedJob)}>');
  });
});
