// @vitest-environment jsdom
/**
 * #8868 — CLS on /cerca-lavoro-ticino/ (field p75 0.13–0.14).
 *
 * Playwright layout-shift attribution against production (4x CPU, 1.6 Mbps,
 * 2026-09-24) found two shifts in the static → SPA handoff, both outside
 * JobBoard itself:
 *
 * 1. `body:has(.seo-footer-block) #root { min-height: 100vh }` (index.css)
 *    flips on only when the parser reaches `aside#jb-seo-block`, the LAST
 *    element of the ~150KB document. On a slow connection the static listing
 *    is already painted, so #root jumps from its 80px header reserve to 100vh
 *    and throws the static sub-nav + listing below the fold: 0.58 (desktop).
 * 2. index.tsx moved the body-level fallback into #root but left the
 *    body-direct `nav.seo-hub-subnav` behind, so the sub-nav jumped from under
 *    the header to below the listing: 0.106 (desktop).
 *
 * The fixtures mirror the production HTML skeleton of the hub page.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  INITIAL_CONTENTFUL_PAINT_TIMEOUT_MS,
  INITIAL_LARGEST_CONTENTFUL_PAINT_TIMEOUT_MS,
  INITIAL_PAINT_FRAME_TIMEOUT_MS,
  LARGEST_CONTENTFUL_PAINT_QUIET_TIMEOUT_MS,
  shouldWaitForJobBoardLcp,
  shouldWaitForStaticArticleLcp,
  type InitialPaintBootstrapEnv,
  waitForInitialPaintOpportunity,
} from '@/services/initialPaintBootstrap';
import {
  adoptStaticFallbackIntoRoot,
  claimStaticSnapshot,
  preserveRootForPaint,
  shouldKeepStaticFallbackOutsideRoot,
  shouldKeepStaticRootVisible,
  STATIC_HANDOFF_PRESERVE_MARK,
  STATIC_SNAPSHOT_OWNER_ATTR,
} from '@/services/staticFallbackHandoff';
import type { AppRoute } from '@/services/router';

const ROOT = resolve(__dirname, '..');

/** Selector of every index.css rule that reserves `min-height: 100vh` on #root. */
function rootViewportReserveSelectors(): string[] {
  const css = readFileSync(resolve(ROOT, 'index.css'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = rule.exec(css); m; m = rule.exec(css)) {
    const selector = m[1].replace(/\s+/g, ' ').trim();
    if (/#root$/.test(selector) && /min-height\s*:\s*100vh/.test(m[2])) out.push(selector);
  }
  return out;
}

const JOB_BOARD_HUB_BODY = `
  <div id="root"><div class="ft-hdr-reserve" aria-hidden="true"></div></div>
  <nav class="seo-hub-subnav border-t border-edge bg-surface" data-hub="job-board"><a href="/x/">x</a></nav>
  <div class="ft-rail-grid xlw:grid">
    <aside id="rail-left-root" class="ft-rail-aside"></aside>
    <main class="seo-static-content"><h1>Offerte di lavoro in Ticino</h1></main>
    <aside id="rail-right-root" class="ft-rail-aside"></aside>
  </div>
  <div id="footer-root"></div>
  <aside class="job-archive-cta" id="jb-archive-cta"></aside>
  <aside id="jb-seo-block" class="seo-footer-block"></aside>`;

const JOB_BOARD_ROOT_HUB_BODY = `
  <div id="root">
    <div class="ft-hdr-reserve" aria-hidden="true"></div>
    <main class="seo-static-content job-board-static-hub"><h1>Offerte di lavoro in Ticino</h1></main>
  </div>
  <div id="footer-root"></div>
  <aside id="jb-seo-block" class="seo-footer-block"></aside>`;

const HOMEPAGE_BODY = `
  <div id="root"><main id="main-content"><h1>Frontaliere Ticino</h1></main></div>
  <div id="footer-root"></div>
  <aside id="hp-seo-block" class="seo-footer-block"></aside>`;

const STATIC_OVERLAY_HUB_BODY = `
  <div id="root"><div class="ft-hdr-reserve"></div></div>
  <div class="ft-rail-grid"><main class="seo-static-content"><h1>Hub</h1></main></div>
  <div id="footer-root"></div>`;

describe('initial SPA bootstrap — mobile first paint', () => {
  it('waits for static SEO content to paint before importing the React runtime', async () => {
    const entry = readFileSync(resolve(ROOT, 'index.tsx'), 'utf-8');
    const paintBootstrap = readFileSync(resolve(ROOT, 'services/initialPaintBootstrap.ts'), 'utf-8');
    const paintGate = entry.indexOf('await waitForInitialPaintOpportunity({');
    expect(paintGate).toBeGreaterThanOrEqual(0);
    expect(entry).toContain('waitForContentfulPaint: homeCritical || hasPreRenderedPaintContent()');
    expect(entry).toContain('main.seo-static-content, main.cluster-seo-prose');
    expect(entry).toContain('const homeCritical = isHomeCriticalPath(window.location.pathname);');
    expect(entry).toContain('JOB_BOARD_STATIC_CONTENT_SELECTOR');
    expect(paintBootstrap).toContain('main.seo-static-content.job-board-static-hub');
    expect(paintBootstrap).toContain('main.seo-static-content.job-board-static-content');
    expect(paintBootstrap).toContain('main.seo-static-content[data-sector-hub]');
    expect(entry).toContain('JOB_BOARD_CONSENT_LCP_SELECTOR');
    expect(entry).toContain('shouldWaitForJobBoardLcp');
    const jobBoardLcpGate = entry.indexOf('if (shouldWaitForJobBoardStaticLcp)');
    expect(jobBoardLcpGate).toBeGreaterThan(paintGate);
    expect(entry.indexOf('largestContentfulPaintSelector: jobBoardLcpSelector')).toBeGreaterThan(jobBoardLcpGate);
    expect(entry.indexOf('largestContentfulPaintSelector: jobBoardLcpSelector')).toBeLessThan(entry.indexOf("import('react')"));
    const articleLcpGate = entry.indexOf('if (shouldWaitForArticleStaticLcp)');
    expect(articleLcpGate).toBeGreaterThan(jobBoardLcpGate);
    expect(entry.indexOf('largestContentfulPaintSelector: STATIC_ARTICLE_LCP_SELECTOR')).toBeGreaterThan(articleLcpGate);
    expect(entry.indexOf('largestContentfulPaintSelector: STATIC_ARTICLE_LCP_SELECTOR')).toBeLessThan(entry.indexOf("import('react')"));
    expect(paintBootstrap).toContain('largest-contentful-paint');
    expect(entry.indexOf("import('react')")).toBeGreaterThan(paintGate);
    expect(entry.indexOf("import('react-dom/client')")).toBeGreaterThan(paintGate);
    const staticHeadImport = entry.indexOf("await import('./services/seo/staticHeadAuthority')");
    const preloadRecoveryListener = entry.indexOf("window.addEventListener('vite:preloadError'");
    expect(staticHeadImport).toBeGreaterThan(paintGate);
    expect(preloadRecoveryListener).toBeGreaterThan(paintGate);
    expect(preloadRecoveryListener).toBeLessThan(staticHeadImport);
    expect(staticHeadImport).toBeLessThan(entry.indexOf("import('react')"));
    expect(entry).not.toMatch(/^import \{ captureStaticHead \} from/m);
    expect(entry).not.toMatch(/^import\s+(?:React|ReactDOM)\b/m);

    const fallbackReveal = entry.indexOf("fallback.style.removeProperty('display')");
    const handoffPaint = entry.indexOf('await waitForFirstPaint();', fallbackReveal);
    const jobBoardImport = entry.indexOf("await import('@/components/community/JobBoard')");
    expect(fallbackReveal).toBeGreaterThan(paintGate);
    expect(handoffPaint).toBeGreaterThan(fallbackReveal);
    expect(jobBoardImport).toBeGreaterThan(handoffPaint);
    const jobBoardPreload = entry.indexOf("import('@/components/community/JobBoard').catch(() => null)");
    expect(jobBoardPreload).toBeGreaterThan(entry.indexOf('const staticFirstPaint ='));
    expect(jobBoardPreload).toBeLessThan(entry.indexOf('if (homeCritical && i18n)'));
    expect(entry).toContain("import('@/components/calculator/InputCard').catch(() => null)");

    const frames: FrameRequestCallback[] = [];
    let timerCallback: (() => void) | undefined;
    let clearedTimer = false;
    const ready = waitForInitialPaintOpportunity({}, {
      visible: () => true,
      hasContentfulPaint: () => false,
      observeContentfulPaint: () => null,
      requestFrame: (callback) => {
        frames.push(callback);
        return frames.length;
      },
      setTimer: (callback, ms) => {
        expect(ms).toBe(INITIAL_PAINT_FRAME_TIMEOUT_MS);
        timerCallback = callback;
        return 1;
      },
      clearTimer: () => { clearedTimer = true; },
    });
    let settled = false;
    void ready.then(() => { settled = true; });

    frames.shift()?.(16);
    await Promise.resolve();
    expect(settled).toBe(false);
    frames.shift()?.(32);
    await ready;

    expect(settled).toBe(true);
    expect(clearedTimer).toBe(true);
    expect(timerCallback).toBeTypeOf('function');
  });

  it('keeps the static article LCP wait for sub-desktop viewports only', () => {
    expect(shouldWaitForJobBoardLcp(375)).toBe(true);
    expect(shouldWaitForJobBoardLcp(1023)).toBe(true);
    expect(shouldWaitForJobBoardLcp(1024)).toBe(false);
    expect(shouldWaitForJobBoardLcp(1440)).toBe(false);
    expect(shouldWaitForStaticArticleLcp(375)).toBe(true);
    expect(shouldWaitForStaticArticleLcp(1023)).toBe(true);
    expect(shouldWaitForStaticArticleLcp(1024)).toBe(false);
    expect(shouldWaitForStaticArticleLcp(1440)).toBe(false);
  });

  it('waits for its selected static LCP candidate and ignores an unrelated CMP candidate', async () => {
    let reportLcp: ((element: Element | null) => void) | undefined;
    let quietTimerCallback: (() => void) | undefined;
    let deadlineTimerCallback: (() => void) | undefined;
    let stopped = false;
    const env: InitialPaintBootstrapEnv = {
      visible: () => true,
      hasContentfulPaint: () => false,
      observeContentfulPaint: () => null,
      hasLargestContentfulPaint: () => false,
      observeLargestContentfulPaint: (callback) => {
        reportLcp = callback;
        return () => { stopped = true; };
      },
      requestFrame: () => { throw new Error('LCP observer owns this wait'); },
      setTimer: (callback, ms) => {
        if (ms === INITIAL_LARGEST_CONTENTFUL_PAINT_TIMEOUT_MS) deadlineTimerCallback = callback;
        if (ms === LARGEST_CONTENTFUL_PAINT_QUIET_TIMEOUT_MS) quietTimerCallback = callback;
        return ms;
      },
      clearTimer: () => {},
    };
    document.body.innerHTML = `
      <main class="seo-static-content"><article class="ft-blog-article"><p id="static-candidate">Articolo statico</p></article></main>
      <main class="seo-static-content job-board-static-content"><p id="generic-candidate">Svizzera</p></main>
      <div class="fc-footer"><p id="cmp-candidate">Consent</p></div>`;
    const staticCandidate = document.getElementById('static-candidate')!;
    const genericCandidate = document.getElementById('generic-candidate')!;
    const cmpCandidate = document.getElementById('cmp-candidate')!;

    const ready = waitForInitialPaintOpportunity({
      waitForLargestContentfulPaint: true,
      largestContentfulPaintSelector: 'main.seo-static-content article.ft-blog-article',
    }, env);
    expect(deadlineTimerCallback).toBeTypeOf('function');
    reportLcp?.(cmpCandidate);
    expect(quietTimerCallback).toBeUndefined();
    reportLcp?.(staticCandidate);
    expect(quietTimerCallback).toBeTypeOf('function');
    reportLcp?.(genericCandidate);
    expect(quietTimerCallback).toBeTypeOf('function');
    quietTimerCallback?.();
    await expect(ready).resolves.toBeUndefined();
    expect(stopped).toBe(true);
  });

  it('bounds the paint wait when animation frames do not arrive', async () => {
    let timerCallback: (() => void) | undefined;
    const ready = waitForInitialPaintOpportunity({}, {
      visible: () => true,
      hasContentfulPaint: () => false,
      observeContentfulPaint: () => null,
      requestFrame: () => 1,
      setTimer: (callback) => {
        timerCallback = callback;
        return 1;
      },
      clearTimer: () => {},
    });
    timerCallback?.();
    await expect(ready).resolves.toBeUndefined();
  });

  it('waits for a buffered first-contentful-paint entry on prerendered pages', async () => {
    let reportPaint: (() => void) | undefined;
    let stopObserving = false;
    let timerCallback: (() => void) | undefined;
    let clearedTimer = false;
    const env: InitialPaintBootstrapEnv = {
      visible: () => true,
      hasContentfulPaint: () => false,
      observeContentfulPaint: (callback) => {
        reportPaint = callback;
        return () => { stopObserving = true; };
      },
      requestFrame: () => { throw new Error('FCP routes should not fall back to animation frames'); },
      setTimer: (callback, ms) => {
        expect(ms).toBe(INITIAL_CONTENTFUL_PAINT_TIMEOUT_MS);
        timerCallback = callback;
        return 1;
      },
      clearTimer: () => { clearedTimer = true; },
    };

    const ready = waitForInitialPaintOpportunity({ waitForContentfulPaint: true }, env);
    expect(reportPaint).toBeTypeOf('function');
    expect(timerCallback).toBeTypeOf('function');
    reportPaint?.();
    await expect(ready).resolves.toBeUndefined();
    expect(clearedTimer).toBe(true);
    expect(stopObserving).toBe(true);
  });

  it('does not wait or install an observer when FCP has already happened', async () => {
    const env: InitialPaintBootstrapEnv = {
      visible: () => true,
      hasContentfulPaint: () => true,
      observeContentfulPaint: () => { throw new Error('FCP is already available'); },
      requestFrame: () => { throw new Error('FCP is already available'); },
      setTimer: () => { throw new Error('FCP is already available'); },
      clearTimer: () => {},
    };

    await expect(waitForInitialPaintOpportunity({ waitForContentfulPaint: true }, env)).resolves.toBeUndefined();
  });

  it('releases the SPA bootstrap when prerendered content never reaches FCP', async () => {
    let timerCallback: (() => void) | undefined;
    let stopObserving = false;
    const env: InitialPaintBootstrapEnv = {
      visible: () => true,
      hasContentfulPaint: () => false,
      observeContentfulPaint: () => () => { stopObserving = true; },
      requestFrame: () => { throw new Error('An active FCP observer owns this wait'); },
      setTimer: (callback, ms) => {
        expect(ms).toBe(INITIAL_CONTENTFUL_PAINT_TIMEOUT_MS);
        timerCallback = callback;
        return 1;
      },
      clearTimer: () => {},
    };

    const ready = waitForInitialPaintOpportunity({ waitForContentfulPaint: true }, env);
    timerCallback?.();
    await expect(ready).resolves.toBeUndefined();
    expect(stopObserving).toBe(true);
  });

  it('keeps the short bounded frame fallback when PerformanceObserver is unavailable', async () => {
    const frames: FrameRequestCallback[] = [];
    let timerCallback: (() => void) | undefined;
    const env: InitialPaintBootstrapEnv = {
      visible: () => true,
      hasContentfulPaint: () => false,
      observeContentfulPaint: () => null,
      requestFrame: (callback) => { frames.push(callback); return frames.length; },
      setTimer: (callback, ms) => {
        expect(ms).toBe(INITIAL_PAINT_FRAME_TIMEOUT_MS);
        timerCallback = callback;
        return 1;
      },
      clearTimer: () => {},
    };

    const ready = waitForInitialPaintOpportunity({ waitForContentfulPaint: true }, env);
    frames.shift()?.(16);
    frames.shift()?.(32);
    await expect(ready).resolves.toBeUndefined();
    expect(timerCallback).toBeTypeOf('function');
  });

});

describe('#root 100vh reservation (index.css) — #8868', () => {
  it('has exactly one reservation rule, scoped to pages with a footer SEO block', () => {
    const selectors = rootViewportReserveSelectors();
    expect(selectors).toHaveLength(1);
    expect(selectors[0]).toContain(':has(.seo-footer-block)');
  });

  it('stays OFF on the job-board hub while its static fallback sits outside #root', () => {
    document.body.innerHTML = JOB_BOARD_HUB_BODY;
    for (const selector of rootViewportReserveSelectors()) {
      expect(
        document.querySelector(selector),
        `\`${selector}\` reserves 100vh on #root of /cerca-lavoro-ticino/: the footer block is parsed last, ` +
          'so the reservation flips on after the static listing painted and pushes it below the fold (CLS 0.58).',
      ).toBeNull();
    }
  });

  it('keeps the reserve available when the job-board static hub is already in #root', () => {
    document.body.innerHTML = JOB_BOARD_ROOT_HUB_BODY;
    for (const selector of rootViewportReserveSelectors()) {
      expect(document.querySelector(selector)).toBe(document.getElementById('root'));
    }
  });

  it('stays OFF when the fallback is a body-direct main without the rail wrapper', () => {
    document.body.innerHTML = `
      <div id="root"><div class="ft-hdr-reserve"></div></div>
      <main class="cluster-seo-prose"><h1>Cluster</h1></main>
      <aside id="jb-seo-block" class="seo-footer-block"></aside>`;
    for (const selector of rootViewportReserveSelectors()) {
      expect(document.querySelector(selector)).toBeNull();
    }
  });

  it('stays ON for the homepage, whose prerendered content lives inside #root', () => {
    document.body.innerHTML = HOMEPAGE_BODY;
    for (const selector of rootViewportReserveSelectors()) {
      expect(document.querySelector(selector)).toBe(document.getElementById('root'));
    }
  });

  it('stays OFF on staticOverlay hubs without a footer SEO block (#2236)', () => {
    document.body.innerHTML = STATIC_OVERLAY_HUB_BODY;
    for (const selector of rootViewportReserveSelectors()) {
      expect(document.querySelector(selector)).toBeNull();
    }
  });
});

describe('adoptStaticFallbackIntoRoot — #8868', () => {
  beforeEach(() => {
    document.body.innerHTML = JOB_BOARD_HUB_BODY;
  });

  it('moves the body-level hub sub-nav with the fallback, in painted order', () => {
    const root = document.getElementById('root')!;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    const subnav = document.querySelector<HTMLElement>('nav.seo-hub-subnav')!;

    const adopted = adoptStaticFallbackIntoRoot(root, fallback);

    expect(adopted.subnav).toBe(subnav);
    expect(Array.from(root.children).map((el) => el.classList[0])).toEqual([
      'ft-hdr-reserve',
      'seo-hub-subnav',
      'seo-static-content',
    ]);
    expect(document.querySelector('body > nav.seo-hub-subnav')).toBeNull();
  });

  it('hides the emptied rail wrapper and clears a stale display on the fallback', () => {
    const root = document.getElementById('root')!;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    fallback.style.setProperty('display', 'none', 'important');
    const railWrap = document.querySelector<HTMLElement>('.ft-rail-grid')!;

    const adopted = adoptStaticFallbackIntoRoot(root, fallback);

    expect(adopted.railWrap).toBe(railWrap);
    expect(railWrap.style.display).toBe('none');
    expect(fallback.style.getPropertyValue('display')).toBe('');
  });

  it('does not move a static fallback that is already inside #root', () => {
    document.body.innerHTML = `
      <div id="root">
        <div class="ft-hdr-reserve"></div>
        <main class="seo-static-content job-board-static-hub"></main>
        <div data-after-fallback></div>
      </div>`;
    const root = document.getElementById('root')!;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;

    const adopted = adoptStaticFallbackIntoRoot(root, fallback);

    expect(adopted).toEqual({ subnav: null, railWrap: null });
    expect(root.children[0].className).toBe('ft-hdr-reserve');
    expect(root.children[1]).toBe(fallback);
    expect(root.children[2].hasAttribute('data-after-fallback')).toBe(true);
  });

  it('leaves a sub-nav that is not between #root and the fallback where it is', () => {
    document.body.innerHTML = `
      <div id="root"><div class="ft-hdr-reserve"></div></div>
      <div class="ft-rail-grid"><main class="seo-static-content"></main></div>
      <nav class="seo-hub-subnav"></nav>`;
    const root = document.getElementById('root')!;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;

    const adopted = adoptStaticFallbackIntoRoot(root, fallback);

    expect(adopted.subnav).toBeNull();
    expect(document.querySelector('body > nav.seo-hub-subnav')).not.toBeNull();
    expect(Array.from(root.children).map((el) => el.classList[0])).toEqual(['ft-hdr-reserve', 'seo-static-content']);
  });

  it('is the handoff index.tsx actually runs', () => {
    const entry = readFileSync(resolve(ROOT, 'index.tsx'), 'utf-8');
    expect(entry).toContain('adoptStaticFallbackIntoRoot(rootElement, fallback)');
    expect(entry).not.toMatch(/rootElement\.appendChild\(fallback\)/);
  });
});

describe('static job-board root visibility — issue 13044', () => {
  it('recognizes the prerendered JobBoard snapshot inside or outside #root', () => {
    document.body.innerHTML = JOB_BOARD_ROOT_HUB_BODY;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;

    expect(shouldKeepStaticRootVisible(fallback)).toBe(true);

    document.body.innerHTML = `
      <div id="root"><div class="ft-hdr-reserve"></div></div>
      <main class="seo-static-content job-board-static-hub job-board-static-content"></main>`;
    const outsideFallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    expect(shouldKeepStaticRootVisible(outsideFallback)).toBe(true);

    document.body.innerHTML = JOB_BOARD_HUB_BODY;
    const genericFallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    expect(shouldKeepStaticRootVisible(genericFallback)).toBe(false);
  });

  it('reserves the painted height without applying the opacity crossfade', () => {
    document.body.innerHTML = JOB_BOARD_ROOT_HUB_BODY;
    const root = document.getElementById('root')!;
    Object.defineProperty(root, 'offsetHeight', { configurable: true, value: 480 });
    const perf = { mark: vi.fn() };

    preserveRootForPaint(root, perf);

    expect(root.style.minHeight).toBe('480px');
    expect(root.style.opacity).toBe('');
    expect(root.style.transition).toBe('');
    expect(perf.mark).toHaveBeenCalledWith(STATIC_HANDOFF_PRESERVE_MARK);
  });

  it('keeps the JobBoard root visible through mobile and desktop handoff', () => {
    const entry = readFileSync(resolve(ROOT, 'index.tsx'), 'utf-8');
    expect(entry).toContain('keepStaticRootVisible = staticHandoff.shouldKeepStaticRootVisible(fallback)');
    expect(entry).toContain('staticHandoff.preserveRootForPaint(rootElement)');
    expect(entry).toContain('if (keepStaticRootVisible) {');
    expect(entry).toContain('staticHandoff.hideRootForCrossfade(rootElement)');
    expect(entry).toContain('if (!keepStaticRootVisible) {');
    expect(entry).not.toContain('crossfadeStaticRoot');
  });

  it('keeps the long job-board SEO snapshot outside #root on desktop until the catalog is ready', () => {
    const entry = readFileSync(resolve(ROOT, 'index.tsx'), 'utf-8');
    const app = readFileSync(resolve(ROOT, 'App.tsx'), 'utf-8');
    const route = { activeTab: 'job-board', jobBoardCanton: 'TI' } as AppRoute;

    expect(entry).toMatch(
      /const keepJobBoardSnapshotOutsideRoot = parsedRoute\.activeTab === 'job-board'\s*\|\|\s*shouldWaitForJobBoardLcp\(window\.innerWidth\);/,
    );
    expect(app).toMatch(
      /const keepJobBoardSnapshotOutsideRoot = typeof window === 'undefined'\s*\|\| activeTab === 'job-board'\s*\|\|\s*openedNarrow;/,
    );
    // Same rule as the entry, with the width read once instead of at every render.
    expect(app).toMatch(/const \[openedNarrow\] = useState\(\(\) => typeof window === 'undefined' \|\| shouldWaitForJobBoardLcp\(window\.innerWidth\)\);/);
    expect(shouldKeepStaticFallbackOutsideRoot(
      route,
      'job-board',
      true,
      { keepJobBoardOutsideRoot: true },
    )).toBe(true);
  });
});

describe('static → SPA job-board geometry — #9815', () => {
  const appSource = readFileSync(resolve(ROOT, 'App.tsx'), 'utf-8');
  const jobSource = readFileSync(resolve(ROOT, 'build-plugins/jobsSeoPagesPlugin.ts'), 'utf-8');
  const hubSource = readFileSync(resolve(ROOT, 'build-plugins/staticPagesPlugin.ts'), 'utf-8');
  const guttersSource = readFileSync(resolve(ROOT, 'build-plugins/shared/railGutters.ts'), 'utf-8');
  const spaRailSource = readFileSync(resolve(ROOT, 'components/shared/useRailGridCollapse.ts'), 'utf-8');
  const criticalSource = readFileSync(resolve(ROOT, 'build-plugins/shared/criticalCss.ts'), 'utf-8');
  const indexCssSource = readFileSync(resolve(ROOT, 'index.css'), 'utf-8');

  it('keeps the static detail and the hydrated detail on the same three-column rail contract', () => {
    expect(spaRailSource).toContain('ft-rail-grid-x xl:grid xl:max-xlw:grid-cols-[');
    expect(spaRailSource).toContain('ft-rail-aside-x hidden xl:max-xlw:block');
    expect(jobSource).toContain('class="ft-rail-grid ft-rail-grid-x xl:grid xl:max-xlw:grid-cols-[');
    expect(jobSource).toContain('class="ft-rail-aside ft-rail-aside-x hidden xl:max-xlw:block');
    expect(jobSource).toContain('grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6');
    expect(criticalSource).toContain('main.seo-static-content.static-job-page');
    expect(indexCssSource).toContain('main.seo-static-content.static-job-page');
  });

  it('uses the job-board rail variant for the static hub, not the legacy 160px-only wrapper', () => {
    expect(guttersSource).toContain("'job-board'");
    expect(guttersSource).toContain('ft-rail-grid-x job-board-static-rail-shell xl:grid');
    expect(guttersSource).toContain('ft-rail-aside ft-rail-aside-x hidden xl:max-xlw:block');
    expect(guttersSource).toContain('job-board-static-rail-shell');
    expect(hubSource).toContain('railGutters(');
    expect(hubSource).toContain("const isJobBoardHub = hubChromeSpec?.hubKey === 'job-board';");
    expect(hubSource).toContain('job-board-static-top-stack');
    expect(hubSource).toContain('job-board-top-banner-reserve');
    expect(hubSource).toContain('class="static-job-rail-center"');
    expect(hubSource).toContain("isJobBoardHub ? 'job-board' : 'default'");
  });

  it('keeps the job-board static hub main outside #root until results are ready', () => {
    const bodySection = hubSource.slice(hubSource.indexOf('const bodySection ='));
    expect(bodySection).toContain('${rootShell(hasSpaBundle)}\n${staticHubMainHtml}');
    expect(bodySection).not.toContain('rootShell(hasSpaBundle, staticHubMainHtml)');
    const jobBoardBranch = bodySection.slice(bodySection.indexOf('isJobBoardHub'));
    const nonJobBranch = jobBoardBranch.indexOf(': `${rootShell(hasSpaBundle)}');
    expect(jobBoardBranch.slice(0, nonJobBranch)).not.toContain("${isJobBoardHub ? '' : railGridOpen}");
    expect(hubSource).toContain("'seo-static-content job-board-static-hub job-board-static-content'");
  });

  it('keeps the mobile static rail in flow for two frames during ownership release', () => {
    expect(appSource).toContain('scheduleOwnedStaticSnapshotRemoval');
    expect(appSource).toContain('jobBoardSnapshotShouldDelayRemoval');
    expect(appSource).toContain('cancelPendingSnapshotReleases');
    expect(readFileSync(resolve(ROOT, 'services/staticFallbackHandoff.ts'), 'utf-8'))
      .toContain('let framesRemaining = 2');
  });

  // The SPA listing enters the flow above the snapshot, which leaves two frames
  // later: anchored to it, a phone scrolled by 300px landed at 4365px.
  it('takes the owned snapshot and its rail wrapper out of scroll anchoring', () => {
    document.body.innerHTML = `
      <div id="root"></div>
      <div class="ft-rail-grid"><aside></aside><main class="seo-static-content job-board-static-content">x</main></div>
      <main class="seo-static-content" id="bare">y</main>`;
    const railed = document.querySelector<HTMLElement>('.ft-rail-grid > main')!;
    const bare = document.getElementById('bare')!;

    claimStaticSnapshot(railed);
    claimStaticSnapshot(bare);

    expect(railed.hasAttribute(STATIC_SNAPSHOT_OWNER_ATTR)).toBe(true);
    expect(railed.parentElement!.getAttribute('style')).toContain('overflow-anchor: none');
    expect(bare.getAttribute('style')).toContain('overflow-anchor: none');
    expect(appSource).toContain('claimStaticSnapshot(staticMain)');
  });

  it('derives the static cap and centering from the hydrated job-board main contract', () => {
    // Read the class from the <main> itself: the menu entry branches on the same tab.
    const mainClass = appSource.match(/<main id="main-content" tabIndex[\s\S]*?activeTab === 'job-board'\s*\?\s*'([^']+)'/)?.[1];
    const maxWidthPx = mainClass?.match(/!max-w-\[(\d+)px\]/)?.[1];
    expect(maxWidthPx, 'the job-board branch must declare a pixel max-width').toBeTruthy();
    expect(appSource).toMatch(/<main id="main-content"[^>]*mx-auto/);

    const expectCenteredCapped = (source: string, selector: string, separator: string) => {
      const rule = source.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
      expect(rule, `${selector} must have an explicit static rule`).toContain(`max-width:${separator}${maxWidthPx}px`);
      expect(rule).toContain(`margin-inline:${separator}auto`);
    };

    for (const selector of ['main\\.seo-static-content\\.static-job-page', 'main\\.seo-static-content\\.job-board-static-hub']) {
      expectCenteredCapped(indexCssSource, selector, ' ');
      expectCenteredCapped(criticalSource, selector, '');
    }

    expect(indexCssSource).toMatch(
      new RegExp(`\\.ft-rail-grid\\.ft-rail-grid-x\\s*\\{[^}]*max-width:\\s*${maxWidthPx}px[^}]*margin-inline:\\s*auto`),
    );
    expect(criticalSource).toMatch(
      new RegExp(`\\.ft-rail-grid\\.ft-rail-grid-x\\{[^}]*max-width:${maxWidthPx}px;margin-inline:auto`),
    );
  });

  it('portals the job-board footer through the explicit footer-root handoff target', () => {
    expect(appSource).toContain("activeTab === 'job-board'");
    expect(appSource).toContain("document.getElementById('footer-root')");
    expect(appSource).toContain('footerPortalTarget ? createPortal(footerJsx, footerPortalTarget) : footerJsx');
  });
});
