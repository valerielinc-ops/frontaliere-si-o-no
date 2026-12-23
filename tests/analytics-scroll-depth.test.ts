// @vitest-environment jsdom
/**
 * `scroll_depth`: 25/50/75/100, each once per page, also when a scroll event
 * jumps past the exact value.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const captured: Array<{ name: string; params: Record<string, unknown> }> = [];

vi.mock(import('@/services/posthog'), async (importOriginal) => ({
  ...(await importOriginal()),
  captureEvent: (name: string, params?: Record<string, unknown>) => {
    captured.push({ name, params: params ?? {} });
  },
}));

// The suite mocks analytics globally; this file exercises the real listener.
const { Analytics } = await vi.importActual<typeof import('@/services/analytics')>('@/services/analytics');

const VIEWPORT = 800;
const DOC_HEIGHT = 1800; // 1000 px of scrollable distance

function scrollToPercent(percent: number): void {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: percent * 10 });
  window.dispatchEvent(new Event('scroll'));
}

const depths = () => captured
  .filter((e) => e.name === 'scroll_depth')
  .map((e) => e.params.percent_scrolled);

describe('scroll_depth', () => {
  beforeAll(() => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: VIEWPORT });
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: DOC_HEIGHT });
    Analytics.init();
  });

  afterAll(() => {
    delete (document.documentElement as unknown as Record<string, unknown>).scrollHeight;
  });

  it('fires every threshold crossed, once per page', () => {
    Analytics.trackPageView('/pagina-uno/');
    scrollToPercent(10);
    expect(depths()).toEqual([]);
    scrollToPercent(27);
    expect(depths()).toEqual([25]);
    scrollToPercent(81);
    expect(depths()).toEqual([25, 50, 75]);
    scrollToPercent(30);
    scrollToPercent(81);
    scrollToPercent(100);
    scrollToPercent(100);
    expect(depths()).toEqual([25, 50, 75, 100]);

    captured.length = 0;
    Analytics.trackPageView('/pagina-due/');
    scrollToPercent(52);
    expect(depths()).toEqual([25, 50]);
  });
});
