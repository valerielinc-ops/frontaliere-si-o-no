// @vitest-environment jsdom
/**
 * React #185 is thrown into whichever catch runs the next setState: the GA4
 * `exception` description must keep that catching point, for this error only.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

const LOOP = 'Minified React error #185; visit https://react.dev/errors/185 for the full message';

describe('analytics.ts — exception description for React #185', () => {
  let describeError: (message: string, apiEndpoint?: string) => string;

  beforeAll(async () => {
    const { Analytics } = await vi.importActual<typeof import('@/services/analytics')>('@/services/analytics');
    const capture = (await import('@/services/posthog')).captureEvent as unknown as ReturnType<typeof vi.fn>;
    describeError = (message, apiEndpoint) => {
      capture.mockClear();
      Analytics.trackAppError('api_error', { message, apiEndpoint });
      return capture.mock.calls.find(([name]) => name === 'exception')?.[1].description;
    };
  });

  it('keeps the endpoint within GA4\'s 100-char cap', () => {
    const description = describeError(`[jobBoard.loadJobs.shards] ${LOOP}`, 'jobBoard.loadJobs.shards');
    expect(description.slice(0, 100)).toContain('[api_error] @jobBoard.loadJobs.shards React#185: Maximum update depth');
  });

  it('leaves other errors, and a #185 with no endpoint, unchanged', () => {
    expect(describeError('[jobBoard.x] boom', 'jobBoard.x')).toBe('[api_error] boom');
    expect(describeError('[jobBoard.x] Minified React error #310; visit', 'jobBoard.x')).not.toContain('@jobBoard.x');
    expect(describeError(LOOP)).toBe('[api_error] React#185: Maximum update depth exceeded (infinite re-render loop)');
  });
});
