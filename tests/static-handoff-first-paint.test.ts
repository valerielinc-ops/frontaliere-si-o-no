// @vitest-environment jsdom
/**
 * Issue 11666 — mobile FCP/LCP of /cerca-lavoro-ticino/ (and /) was bimodal.
 *
 * On SPA-takeover routes (router `staticOverlay` falsy) the mount in index.tsx
 * moves the static HTML into #root and fades #root to `opacity: 0` before React
 * renders. When that hide ran before the browser's first frame, nothing was
 * painted until React had rendered: observed first paint 1.3-2.4 s instead of
 * ~0.3 s, simulated mobile FCP 8-13 s instead of 4.6 s (Lighthouse runs of
 * 2026-10-02..05). The mount now waits for one presented frame of the static
 * HTML (a first-contentful-paint timing entry; bounded, and skipped for hidden documents)
 * before the first hide. Runner traces (run 37337515121): first main frame at
 * 1.27-1.37 s, hide at ~1.0 s, first contentful paint at 2.29-2.36 s.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  STATIC_FIRST_PAINT_TIMEOUT_MS,
  STATIC_HANDOFF_HIDE_MARK,
  hideRootForCrossfade,
  waitForStaticFirstPaint,
} from '@/services/staticFallbackHandoff';
import {
  HOMEPAGE_CONTENT_HANDOFF_TIMEOUT_MS,
  waitForHomepageContentHandoff,
} from '@/services/initialPaintBootstrap';

const ROOT = resolve(__dirname, '..');

/** Hand-driven paint observer and timer, so paint and time are explicit. */
function fakePaint(alreadyPainted = false) {
  const listeners: Array<() => void> = [];
  const timers: Array<{ cb: () => void; ms: number }> = [];
  let unsubscribed = 0;
  let entries: Array<{ name: string }> = alreadyPainted
    ? [{ name: 'first-contentful-paint' }]
    : [];
  return {
    paintEntries: () => entries,
    observePaint: (cb: () => void) => { listeners.push(cb); return () => { unsubscribed += 1; }; },
    setTimer: (cb: () => void, ms: number) => { timers.push({ cb, ms }); },
    paint: (name: string = 'first-contentful-paint') => {
      entries = [...entries, { name }];
      for (const cb of [...listeners]) cb();
    },
    fireTimers: () => { for (const t of timers.splice(0)) t.cb(); },
    timers,
    unsubscribed: () => unsubscribed,
  };
}

async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  return done;
}

const visible = { visibilityState: 'visible' } as const;

describe('waitForStaticFirstPaint', () => {
  it('waits for first-contentful-paint and ignores an earlier non-contentful paint', async () => {
    const f = fakePaint();
    const wait = waitForStaticFirstPaint({ doc: visible, ...f });

    expect(await settled(wait)).toBe(false);
    f.paint('first-paint');
    expect(await settled(wait)).toBe(false);
    f.paint('first-contentful-paint');
    expect(await settled(wait)).toBe(true);
    expect(f.unsubscribed()).toBe(1);
  });

  it('resolves at once when the static HTML has already painted', async () => {
    const f = fakePaint(true);
    expect(await settled(waitForStaticFirstPaint({ doc: visible, ...f }))).toBe(true);
    expect(f.timers).toEqual([]);
  });

  it('is bounded by the timeout when no paint comes', async () => {
    const f = fakePaint();
    const wait = waitForStaticFirstPaint({ doc: visible, ...f });

    expect(f.timers.map((t) => t.ms)).toEqual([STATIC_FIRST_PAINT_TIMEOUT_MS]);
    expect(await settled(wait)).toBe(false);
    f.fireTimers();
    expect(await settled(wait)).toBe(true);
  });

  it('does not wait in a hidden document (background tab, prerender: nothing paints)', async () => {
    const f = fakePaint();
    const observePaint = vi.fn(f.observePaint);
    const wait = waitForStaticFirstPaint({ doc: { visibilityState: 'hidden' }, ...f, observePaint });

    expect(await settled(wait)).toBe(true);
    expect(observePaint).not.toHaveBeenCalled();
  });
});

describe('hideRootForCrossfade', () => {
  it('reserves the painted height, marks the hide, then fades #root out', () => {
    document.body.innerHTML = '<div id="root"><main class="seo-static-content"><p>offerte</p></main></div>';
    const root = document.getElementById('root')!;
    Object.defineProperty(root, 'offsetHeight', { configurable: true, value: 640 });
    const order: string[] = [];
    const perf = {
      mark: vi.fn((name: string) => {
        order.push(`mark:${name}:opacity=${root.style.opacity || 'unset'}`);
        return undefined as unknown as PerformanceMark;
      }),
    };

    hideRootForCrossfade(root, perf);

    expect(root.style.minHeight).toBe('640px');
    expect(root.style.opacity).toBe('0');
    expect(order).toEqual([`mark:${STATIC_HANDOFF_HIDE_MARK}:opacity=unset`]);
  });
});

describe('homepage shell handoff', () => {
  it('keeps the fixed shell until the hydrated calculator heading exists', async () => {
    document.body.innerHTML = `
      <div id="root"><main id="main-content"><h1 id="homepage-static-h1">static</h1></main></div>`;
    const root = document.getElementById('root')!;
    let notifyMutation: (() => void) | undefined;
    let stopObserving = false;
    let timerCallback: (() => void) | undefined;
    let clearedTimer = false;

    const ready = waitForHomepageContentHandoff(root, {
      observeMutations: (_target, callback) => {
        notifyMutation = callback;
        return () => { stopObserving = true; };
      },
      setTimer: (callback, ms) => {
        expect(ms).toBe(HOMEPAGE_CONTENT_HANDOFF_TIMEOUT_MS);
        timerCallback = callback;
        return 1;
      },
      clearTimer: () => { clearedTimer = true; },
    });

    let settled = false;
    void ready.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    root.innerHTML = '<main id="main-content"><h1>Calcolatore pronto</h1></main>';
    notifyMutation?.();
    await ready;

    expect(settled).toBe(true);
    expect(clearedTimer).toBe(true);
    expect(stopObserving).toBe(true);
    expect(timerCallback).toBeTypeOf('function');
  });

  it('releases the shell on the bounded timeout when the heading never commits', async () => {
    const root = document.createElement('div');
    let timerCallback: (() => void) | undefined;
    const ready = waitForHomepageContentHandoff(root, {
      observeMutations: () => () => {},
      setTimer: (callback) => {
        timerCallback = callback;
        return 1;
      },
      clearTimer: () => {},
    });

    timerCallback?.();
    await expect(ready).resolves.toBeUndefined();
  });
});

describe('index.tsx mount order', () => {
  const entry = readFileSync(resolve(ROOT, 'index.tsx'), 'utf-8');
  const mountApp = entry.slice(entry.indexOf('const mountApp = async'));

  it('paints the adopted JobBoard fallback before module evaluation and keeps legacy handoff order', () => {
    const awaitAt = mountApp.indexOf('await staticFirstPaint');
    const startAt = mountApp.indexOf('waitForStaticFirstPaint()');
    const warmAt = mountApp.indexOf("await import('@/components/community/JobBoard')");
    const adoptAt = mountApp.indexOf('adoptStaticFallbackIntoRoot(rootElement, fallback)');
    const paintAt = mountApp.indexOf('await waitForFirstPaint()', adoptAt);
    const hideAt = mountApp.indexOf('hideRootForCrossfade(rootElement)');

    expect(startAt).toBeGreaterThan(-1);
    expect(awaitAt).toBeGreaterThan(startAt);
    expect(adoptAt).toBeGreaterThan(awaitAt);
    expect(paintAt).toBeGreaterThan(adoptAt);
    expect(warmAt).toBeGreaterThan(paintAt);
    expect(adoptAt).toBeLessThan(warmAt);
    expect(hideAt).toBeGreaterThan(awaitAt);
    expect(hideAt).toBeGreaterThan(warmAt);
    expect(mountApp.slice(awaitAt, adoptAt)).toContain("const isJobBoardRoute = parsedRoute.activeTab === 'job-board'");
    expect(mountApp.slice(adoptAt, paintAt)).toContain('if (isJobBoardRoute)');
  });

  it('hides #root only through hideRootForCrossfade (no direct opacity 0 that skips the mark)', () => {
    expect(entry).not.toMatch(/rootElement\.style\.opacity\s*=\s*['"]0['"]/);
  });

  it('keeps the homepage loading shell until the hydrated heading is ready', () => {
    const paintAt = mountApp.lastIndexOf('await waitForFirstPaint();');
    const handoffAt = mountApp.indexOf('await waitForHomepageContentHandoff(rootElement);');
    const adoptNoticeAt = mountApp.indexOf('staticHandoff.adoptCalculatorScopeNotice(loadingShell, rootElement);');
    const removeShellAt = mountApp.indexOf('loadingShell.remove();');

    expect(paintAt).toBeGreaterThan(-1);
    expect(handoffAt).toBeGreaterThan(paintAt);
    expect(adoptNoticeAt).toBeGreaterThan(handoffAt);
    expect(removeShellAt).toBeGreaterThan(adoptNoticeAt);
    const guardAt = mountApp.lastIndexOf('if (homeCritical && !staticPage)', handoffAt);
    expect(guardAt).toBeGreaterThan(paintAt);
    expect(guardAt).toBeLessThan(handoffAt);
  });
});
