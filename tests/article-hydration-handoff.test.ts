// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  adoptCalculatorScopeNotice,
  adoptStaticFallbackIntoRoot,
  CALCULATOR_SCOPE_NOTICE_ID,
  afterRootCrossfade,
  pendingArticleSlug,
  isStaticArticleReadyForTakeover,
  removeOwnedStaticSnapshot,
  scheduleOwnedStaticSnapshotRemoval,
  shouldKeepStaticFallbackOutsideRoot,
  shouldAdoptStaticFallbackIntoRoot,
  staticArticleFallbackRouteKey,
} from '@/services/staticFallbackHandoff';
import {
  __resetStaticArticleFallback,
  hasStaticArticleFallback,
  isStaticArticleFallbackInDocument,
  stashStaticArticleFallback,
} from '@/services/staticArticleFallback';
import { judgeStaticHandoff, type HandoffRecord, type HandoffState } from './helpers/staticHandoffProbe';
import { shouldWaitForStaticArticleLcp } from '@/services/initialPaintBootstrap';

const ARTICLE_HTML = `
  <div id="root"><div class="ft-hdr-reserve"></div></div>
  <main class="seo-static-content">
    <article class="ft-blog-article">
      <h1>Articolo statico</h1>
      <p>Corpo statico visibile.</p>
    </article>
  </main>
  <div id="footer-root"></div>`;

describe('static article hydration handoff', () => {
  beforeEach(() => {
    document.body.innerHTML = ARTICLE_HTML;
  });

  it('keeps an unresolved article outside #root from the first handoff decision', () => {
    const root = document.getElementById('root')!;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    const route = { activeTab: 'blog' as const, blogSlug: 'articolo-statico' };

    expect(pendingArticleSlug(route)).toEqual({ section: 'frontaliere', slug: 'articolo-statico' });
    expect(shouldKeepStaticFallbackOutsideRoot(route, 'article', true)).toBe(true);
    expect(staticArticleFallbackRouteKey(route, 'it')).toBe('frontaliere:articolo-statico:it');

    const shouldAdopt = shouldAdoptStaticFallbackIntoRoot(route, false, 'article', true);
    if (shouldAdopt) adoptStaticFallbackIntoRoot(root, fallback);

    expect(shouldAdopt).toBe(false);
    expect(document.querySelector('main.seo-static-content article.ft-blog-article')).not.toBeNull();
    expect(root.contains(fallback)).toBe(false);
  });

  it('keeps a known article static until the SPA signals readiness', () => {
    const route = { activeTab: 'blog' as const, blogArticle: 'articolo-noto' };

    expect(pendingArticleSlug(route)).toBeNull();
    expect(shouldKeepStaticFallbackOutsideRoot(route, 'article', true)).toBe(true);
    expect(shouldAdoptStaticFallbackIntoRoot(route, false, 'article', true)).toBe(false);
  });

  it('leaves the fallback available when adoption is not safe', () => {
    const route = { activeTab: 'blog' as const, blogSlug: 'articolo-statico' };

    expect(shouldAdoptStaticFallbackIntoRoot(route, false, 'article', false)).toBe(true);
    expect(shouldAdoptStaticFallbackIntoRoot(route, true, 'article', true)).toBe(false);
    expect(shouldAdoptStaticFallbackIntoRoot({ activeTab: 'blog', staticOverlay: true }, false, 'generic', true)).toBe(false);
  });

  it('does not release the static article when the SPA view never becomes renderable', () => {
    const base = {
      deferUntilReady: true,
      blogReady: true,
      bodyReady: true,
      articlePresent: true,
      title: 'Titolo articolo',
      titleKey: 'blog.article.noto.title',
    };

    expect(isStaticArticleReadyForTakeover({ ...base, bodySegmentCount: 0 })).toBe(false);
    expect(isStaticArticleReadyForTakeover({ ...base, title: base.titleKey, bodySegmentCount: 1 })).toBe(false);
    expect(isStaticArticleReadyForTakeover({ ...base, bodySegmentCount: 1 })).toBe(true);
  });

  it('keeps a canton topic snapshot outside #root, like an article snapshot', () => {
    const root = document.getElementById('root')!;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    const route = { activeTab: 'blog' as const, blogSection: 'canton-ti' as const, cantonTopic: 'fisco' };

    expect(shouldKeepStaticFallbackOutsideRoot(route, 'canton-topic', true)).toBe(true);
    expect(shouldAdoptStaticFallbackIntoRoot(route, false, 'canton-topic', true)).toBe(false);
    expect(root.contains(fallback)).toBe(false);
  });

  it('keeps ordinary SPA takeover routes on the existing adoption path', () => {
    const root = document.getElementById('root')!;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    const route = { activeTab: 'job-board' as const };

    expect(shouldAdoptStaticFallbackIntoRoot(route, false)).toBe(true);
    adoptStaticFallbackIntoRoot(root, fallback);

    expect(root.contains(fallback)).toBe(true);
    expect(root.querySelector('article.ft-blog-article')).not.toBeNull();
  });
});

describe('frontaliere article first-render work', () => {
  const navigationSource = readFileSync(resolve(__dirname, '../hooks/useNavigationState.ts'), 'utf8');
  const appSource = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');
  const entrySource = readFileSync(resolve(__dirname, '../index.tsx'), 'utf8');
  const jobBoardSource = readFileSync(resolve(__dirname, '../components/community/JobBoard.tsx'), 'utf8');
  const blogArticlesSource = readFileSync(resolve(__dirname, '../components/community/BlogArticles.tsx'), 'utf8');
  const prefetchSource = readFileSync(resolve(__dirname, '../services/prefetch.ts'), 'utf8');
  const seoHelpersSource = readFileSync(resolve(__dirname, '../hooks/seoHelpers.ts'), 'utf8');
  const articleEmitterSource = readFileSync(resolve(__dirname, '../packages/articles/engine/ogPagesPlugin.ts'), 'utf8');
  const newsletterSource = readFileSync(resolve(__dirname, '../components/community/Newsletter.tsx'), 'utf8');
  const newsletterPopupSource = readFileSync(resolve(__dirname, '../components/community/NewsletterPopup.tsx'), 'utf8');

  it('waits for the static article LCP before importing the React runtime on mobile', () => {
    expect(shouldWaitForStaticArticleLcp(390)).toBe(true);
    expect(shouldWaitForStaticArticleLcp(1024)).toBe(false);
    expect(entrySource).toContain("const STATIC_ARTICLE_LCP_SELECTOR = 'main.seo-static-content article.ft-blog-article'");
    const articleGate = entrySource.indexOf('if (shouldWaitForArticleStaticLcp)');
    const reactImport = entrySource.indexOf("import('react')");
    expect(articleGate).toBeGreaterThanOrEqual(0);
    expect(entrySource.indexOf('largestContentfulPaintSelector: STATIC_ARTICLE_LCP_SELECTOR', articleGate)).toBeGreaterThan(articleGate);
    expect(reactImport).toBeGreaterThan(articleGate);
  });

  it('keeps the bare Ticino job-board snapshot outside #root on the sub-desktop LCP path', () => {
    const route = { activeTab: 'job-board' as const, jobBoardCanton: 'TI' };
    expect(shouldKeepStaticFallbackOutsideRoot(route, 'job-board', true)).toBe(true);
    expect(shouldAdoptStaticFallbackIntoRoot(route, false, 'job-board', true)).toBe(false);
    expect(shouldKeepStaticFallbackOutsideRoot(
      route,
      'job-board',
      true,
      { keepJobBoardOutsideRoot: true },
    )).toBe(true);
    expect(shouldKeepStaticFallbackOutsideRoot(
      route,
      'job-board',
      true,
      { keepJobBoardOutsideRoot: false },
    )).toBe(false);
    expect(shouldAdoptStaticFallbackIntoRoot(
      route,
      false,
      'job-board',
      true,
      { keepJobBoardOutsideRoot: false },
    )).toBe(true);
    expect(shouldKeepStaticFallbackOutsideRoot({ ...route, jobSlug: 'offerta' }, 'job-board', true)).toBe(false);
    expect(shouldKeepStaticFallbackOutsideRoot({ ...route, staticOverlay: true }, 'job-board', true)).toBe(false);
    expect(entrySource).toContain("fallback?.classList.contains('job-board-static-content')");
    expect(entrySource).toContain('keepJobBoardOutsideRoot: keepJobBoardSnapshotOutsideRoot');
    expect(appSource).not.toContain('onInitialContentReady=');
    expect(appSource).toContain('keepJobBoardOutsideRoot: keepJobBoardSnapshotOutsideRoot');
    expect(appSource).toContain('staticSnapshotOwnsBody = articleStaticFallback || cantonTopicStaticFallback || jobBoardStaticFallback');
    expect(appSource).toContain('fallback={staticSnapshotOwnsBody ? null : <StaticPagePending fallback={<LazyFallback />} />}');
    // Not at first paint on the snapshot: only after the reader has acted on it.
    expect(appSource).toContain('{(!jobBoardStaticFallback || jobBoardSnapshotEngaged) && <SafeLazy boundary="job-save-mount"><JobSaveMount /></SafeLazy>}');
    expect(appSource).toContain("const [jobBoardSnapshotEngaged, setJobBoardSnapshotEngaged] = useState(false);");
    expect(appSource).toContain("const events = ['pointerdown', 'wheel', 'keydown'] as const;");
    expect(jobBoardSource).toContain('onInitialContentReady();');
    expect(jobBoardSource).toMatch(/\|\|\s*page\s*>\s*1\s*\|\|\s*pendingListReturnRef\.current\b/);
    expect(appSource).toContain('onBoardRequested={openJobBoardFromSnapshot}');
    expect(appSource).toContain('snapshotReleased={jobBoardSnapshotReadyPath === contextualPath}');
    expect(appSource).toContain('{jobBoardStaticFallback && <JobBoardSnapshotActions onOpen={openJobBoardFromSnapshot}');
  });

  it('keeps every bare canton and aggregate snapshot outside #root (#17215)', () => {
    for (const jobBoardCanton of ['_AGGREGATE_', 'ZH']) {
      const route = { activeTab: 'job-board' as const, jobBoardCanton };

      expect(shouldKeepStaticFallbackOutsideRoot(route, 'job-board', true)).toBe(true);
      expect(shouldAdoptStaticFallbackIntoRoot(route, false, 'job-board', true)).toBe(false);
    }

    const cityRoute = {
      activeTab: 'job-board' as const,
      jobBoardCanton: 'ZH',
      jobBoardCity: 'zurich',
    };
    expect(shouldKeepStaticFallbackOutsideRoot(cityRoute, 'job-board', true)).toBe(false);
    expect(shouldKeepStaticFallbackOutsideRoot({
      ...cityRoute,
      jobBoardCity: undefined,
      jobBoardSector: 'infermieri' as const,
      staticOverlay: true,
    }, 'job-board', true)).toBe(false);
  });

  it('leaves the complete static article in charge without resolving or mounting a duplicate body', () => {
    expect(navigationSource).toMatch(/const initialFrontaliereStaticArticle = initialKeepsStaticArticle/);
    expect(navigationSource).toMatch(/\|\| initialFrontaliereStaticArticle/);
    expect(navigationSource).toMatch(/if \(!initialFrontaliereStaticArticle\s*&&[\s\S]{0,180}?preloadBlogData\(\)/);
    expect(navigationSource).toMatch(/if \(!initialFrontaliereStaticArticle\) resolvePendingArticle\(r, initialRoute\.locale\)/);
    expect(navigationSource).toMatch(/!pendingArticleSlug\(route\) && !staticFrontaliereArticleOwnsBody/);
    expect(appSource).toContain('{!staticOverlay && (');
  });

  it('warms article modules on reader interaction or when related links are reached', () => {
    expect(navigationSource).toContain('main.seo-static-content article.ft-blog-article [data-article-related]');
    expect(navigationSource).toContain("window.addEventListener('pointerdown', onInteraction");
    expect(navigationSource).toContain("window.addEventListener('keydown', onInteraction");
    expect(navigationSource).not.toContain("window.addEventListener('load', onLoad");
    expect(navigationSource).not.toContain('scheduleIdleTakeover');
    expect(navigationSource).toContain("document.addEventListener('focusin', onRelatedIntent, true)");
    expect(prefetchSource).toContain("() => import('@/components/community/BlogArticles')");
    expect(prefetchSource).not.toContain('loadBlogMeta');
    expect(prefetchSource).not.toContain('preloadBlogData');
    expect(articleEmitterSource).toContain('data-article-related="true"');
    expect(articleEmitterSource).not.toContain("stableChunkFile('blog-meta-it')");
    expect(articleEmitterSource).not.toContain('blogMetaItChunk');
  });

  it('hydrates article lists from the complete localized index without eager registry or slug chunks', () => {
    expect(blogArticlesSource).toContain('fetchCompleteArticleIndex(section as');
    const articlesPromiseAt = blogArticlesSource.indexOf('const articlesPromise: Promise<');
    const detailBranchAt = blogArticlesSource.indexOf(': selectedArticle', articlesPromiseAt);
    const completeIndexBranchAt = blogArticlesSource.indexOf(': fetchCompleteArticleIndex', detailBranchAt);
    expect(detailBranchAt).toBeGreaterThan(articlesPromiseAt);
    expect(completeIndexBranchAt).toBeGreaterThan(detailBranchAt);
    expect(blogArticlesSource.slice(detailBranchAt, completeIndexBranchAt)).toContain('loadArticleRegistry(section)');
    expect(blogArticlesSource).not.toMatch(/import\s*\{\s*ARTICLES\s*\}\s*from\s*['"]@\/data\/blog-articles-data/);
    expect(blogArticlesSource).toContain("import('@/data/blog-articles-data')");
    expect(blogArticlesSource).toContain("selectedArticle ? loadBlogMeta(section) : Promise.resolve()");
    expect(appSource).not.toContain("import('@/services/i18n').then(m => m.loadBlogMeta())");
    expect(appSource).not.toContain("import('@/services/router').then(m => m.preloadBlogData())");
    expect(navigationSource).toContain("r.blogSection === undefined || r.blogSection === 'frontaliere'");
    expect(navigationSource).toContain('&& (r.blogSlug || r.blogArticle)');
    expect(seoHelpersSource).toMatch(/if \(section === 'blog'\) \{\s*runUpdate\(\);/);
  });

  it('keeps the mutable article index off detail routes and loads it for archive lists', () => {
    const detailGuard = blogArticlesSource.indexOf('if (selectedArticle) {', blogArticlesSource.indexOf('setBlogReady(true);'));
    const overlayFetch = blogArticlesSource.indexOf('void fetchArticleOverlay(section, getLocale(), data.length', detailGuard);
    expect(detailGuard).toBeGreaterThanOrEqual(0);
    expect(overlayFetch).toBeGreaterThan(detailGuard);
    expect(blogArticlesSource.slice(detailGuard, overlayFetch)).toContain("setRegistryAttemptState({ key: requestRegistryKey, status: 'complete' });");
    expect(blogArticlesSource).toMatch(/\}, \[section, locale, registryRetry, selectedArticle, buildArticleRoute\]\);/);
  });

  it('does not invoke automatic One Tap on article detail routes', () => {
    expect(appSource).toContain('const isArticleDetailForAuth = activeTab === \'blog\'');
    expect(appSource).toMatch(/if \(isArticleDetailForAuth\) \{[\s\S]{0,180}?cancelOneTap\(\);/);
    expect(appSource).toContain('deferGoogleButtonUntilIntent={isArticleDetailForAuth}');
    expect(newsletterSource).toContain('user || deferGoogleButtonUntilIntent');
    expect(newsletterSource).toContain('{!deferGoogleButtonUntilIntent && <div');
    expect(newsletterSource).toContain('await googleSignIn()');
    expect(newsletterPopupSource).toContain('deferGoogleButtonUntilIntent || !visible');
    expect(newsletterPopupSource).toContain('await googleSignIn(NEWSLETTER_POPUP_AUTH_ATTRIBUTION)');
    expect(appSource).toContain('googleSignIn');
  });
});

describe('a static article that is on the page, and one that is only stashed', () => {
  beforeEach(() => {
    document.body.innerHTML = ARTICLE_HTML;
  });
  afterEach(() => {
    __resetStaticArticleFallback();
    document.body.innerHTML = '';
  });

  it('tells the live node outside #root from the detached clone', () => {
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    stashStaticArticleFallback(fallback, window.location.pathname);
    expect(isStaticArticleFallbackInDocument()).toBe(true);

    // Removed on the way out of the page: there is still something to
    // restore, but nothing on screen for the SPA view to wait behind.
    fallback.remove();
    expect(hasStaticArticleFallback()).toBe(true);
    expect(isStaticArticleFallbackInDocument()).toBe(false);
  });

  it('does not count a node React owns, nor the article of another URL', () => {
    const root = document.getElementById('root')!;
    const fallback = document.querySelector<HTMLElement>('main.seo-static-content')!;
    stashStaticArticleFallback(fallback, window.location.pathname);
    expect(isStaticArticleFallbackInDocument('/articoli-frontaliere/un-altro-articolo/')).toBe(false);

    root.appendChild(fallback);
    expect(isStaticArticleFallbackInDocument()).toBe(false);
  });

  it('takes an owned snapshot out with the rail grid it sits in', () => {
    document.body.innerHTML = `
      <div id="root"></div>
      <div class="ft-rail-grid">
        <aside id="rail-left-root"></aside>
        <main class="seo-static-content"><h1>Hub tematico</h1></main>
        <aside id="rail-right-root"></aside>
      </div>
      <div id="footer-root"></div>`;
    removeOwnedStaticSnapshot(document.querySelector('main.seo-static-content')!);
    expect(document.querySelector('.ft-rail-grid')).toBeNull();
    expect(document.getElementById('footer-root')).not.toBeNull();

    document.body.innerHTML = ARTICLE_HTML;
    removeOwnedStaticSnapshot(document.querySelector('main.seo-static-content')!);
    expect(document.querySelector('main.seo-static-content')).toBeNull();
    expect(document.getElementById('root')).not.toBeNull();
  });

  it('keeps a job-board rail footprint for two frames before removing the duplicate', () => {
    document.body.innerHTML = `
      <div id="root"></div>
      <div class="ft-rail-grid">
        <main class="seo-static-content job-board-static-content"><h1>Offerte</h1></main>
      </div>`;
    const snapshot = document.querySelector<HTMLElement>('main.job-board-static-content')!;
    const frames: Array<() => void> = [];
    const cancel = scheduleOwnedStaticSnapshotRemoval(snapshot, {
      requestFrame: (callback) => {
        frames.push(callback);
        return frames.length;
      },
      cancelFrame: () => {},
    });
    const rail = document.querySelector<HTMLElement>('.ft-rail-grid')!;

    expect(rail.style.visibility).toBe('hidden');
    expect(frames).toHaveLength(1);
    frames.shift()!();
    expect(document.querySelector('.ft-rail-grid')).toBe(rail);
    expect(frames).toHaveLength(1);
    frames.shift()!();
    expect(document.querySelector('.ft-rail-grid')).toBeNull();

    cancel();
  });

  it('restores the rail visibility when a pending release is cancelled', () => {
    document.body.innerHTML = `
      <div class="ft-rail-grid">
        <main class="seo-static-content job-board-static-content"></main>
      </div>`;
    const snapshot = document.querySelector<HTMLElement>('main.job-board-static-content')!;
    const frames: Array<() => void> = [];
    const cancel = scheduleOwnedStaticSnapshotRemoval(snapshot, {
      requestFrame: (callback) => {
        frames.push(callback);
        return frames.length;
      },
      cancelFrame: () => {},
    });
    const rail = document.querySelector<HTMLElement>('.ft-rail-grid')!;

    cancel();
    expect(rail.style.visibility).toBe('');
    frames.shift()?.();
    expect(document.querySelector('.ft-rail-grid')).toBe(rail);
  });
});

describe('releasing a snapshot around the mount fade of #root', () => {
  beforeEach(() => {
    document.body.innerHTML = ARTICLE_HTML;
  });

  const frames = () => {
    const queue: Array<() => void> = [];
    return { schedule: (callback: () => void) => { queue.push(callback); }, next: () => queue.shift()?.(), pending: () => queue.length };
  };

  it('releases at once when #root is not fading', () => {
    let released = 0;
    const clock = frames();
    afterRootCrossfade(() => { released += 1; }, { schedule: clock.schedule });
    expect(released).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  it('waits while #root is transparent, and releases on the frame it is opaque again', () => {
    const root = document.getElementById('root')!;
    root.style.opacity = '0';
    let released = 0;
    const clock = frames();
    afterRootCrossfade(() => { released += 1; }, { schedule: clock.schedule, now: () => 0 });
    expect(released).toBe(0);

    clock.next();
    expect(released).toBe(0);

    root.style.opacity = '1';
    clock.next();
    expect(released).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  it('does not hold the snapshot forever behind a #root that never comes back', () => {
    document.getElementById('root')!.style.opacity = '0';
    let released = 0;
    let now = 0;
    const clock = frames();
    afterRootCrossfade(() => { released += 1; }, { schedule: clock.schedule, now: () => now, waitMs: 1000 });
    now = 999;
    clock.next();
    expect(released).toBe(0);
    now = 1000;
    clock.next();
    expect(released).toBe(1);
  });
});

describe('the verdict of the live handoff probe', () => {
  const state = (t: number, partial: Partial<HandoffState>): HandoffState => ({
    t, snapshot: 'none', snapshotTop: null, spaTop: null, spaMainPainted: false, ...partial,
  });
  const record = (states: HandoffState[], settled = true): HandoffRecord => ({
    states, title: 'Titolo', samples: 100, longestSampleGapMs: 20, settled, endedAt: states[states.length - 1].t + 1500, layoutShift: 0,
  });

  it('passes a snapshot that stays put until the SPA copy replaces it in one frame', () => {
    const verdict = judgeStaticHandoff(record([
      state(400, { snapshot: 'outside-visible', snapshotTop: 120 }),
      state(1500, { snapshot: 'outside-visible', snapshotTop: 121 }),
      state(2800, { snapshot: 'none', spaTop: 495, spaMainPainted: true }),
    ]));
    expect(verdict.violations).toEqual([]);
    expect(verdict).toMatchObject({ firstSnapshotMs: 400, swapMs: 2800, gapMs: 0, bothMs: 0, snapshotShiftPx: 1 });
  });

  it('fails the handoff this guard was written for: adopted into #root, then gone', () => {
    // What production did before the fix. `#root article` matched the adopted
    // static article, which is how the first probe went green on it.
    const verdict = judgeStaticHandoff(record([
      state(800, { snapshot: 'outside-visible', snapshotTop: 120 }),
      state(1100, { snapshot: 'inside-visible', snapshotTop: 120 }),
      state(1180, { snapshot: 'inside-hidden' }),
      state(1230, { snapshot: 'none' }),
      state(1950, { snapshot: 'none', spaTop: 495, spaMainPainted: true }),
    ]));
    expect(verdict.gapMs).toBe(770);
    expect(verdict.violations).toEqual([
      'the static snapshot was moved inside #root, where the first React render replaces it',
      'neither the static snapshot nor the SPA copy was on screen for 770 ms',
    ]);
  });

  it('fails a title that flashes for a frame and disappears again', () => {
    const verdict = judgeStaticHandoff(record([
      state(800, { snapshot: 'outside-visible', snapshotTop: 120 }),
      state(1200, { snapshot: 'none' }),
      state(1600, { snapshot: 'none', spaTop: 170, spaMainPainted: true }),
      state(1620, { snapshot: 'none', spaMainPainted: true }),
      state(1950, { snapshot: 'none', spaTop: 495, spaMainPainted: true }),
    ]));
    expect(verdict.swapMs).toBe(1950);
    expect(verdict.gapMs).toBe(730);
  });

  it('fails the SPA <main> painted above a snapshot it pushed down', () => {
    const verdict = judgeStaticHandoff(record([
      state(475, { snapshot: 'outside-visible', snapshotTop: 121 }),
      state(2302, { snapshot: 'outside-visible', snapshotTop: 229, spaMainPainted: true }),
      state(2788, { snapshot: 'outside-hidden', spaTop: 495, spaMainPainted: true }),
    ]));
    expect(verdict.violations).toEqual([
      'the SPA <main> was painted for 486 ms while the static snapshot owned the page',
      'the static snapshot moved by 108 px while it was on screen',
    ]);
  });

  it('fails both copies on screen at once, a page with no snapshot, and an SPA that never settles', () => {
    expect(judgeStaticHandoff(record([
      state(400, { snapshot: 'outside-visible', snapshotTop: 160 }),
      state(2640, { snapshot: 'outside-visible', snapshotTop: 160, spaTop: 238 }),
      state(2700, { snapshot: 'none', spaTop: 238, spaMainPainted: true }),
    ])).violations).toEqual(['the static snapshot and the SPA copy were both on screen for 60 ms']);

    expect(judgeStaticHandoff(record([
      state(900, { snapshot: 'none', spaTop: 238, spaMainPainted: true }),
    ])).violations).toEqual(['the static snapshot was never on screen: there was nothing to hand off']);

    expect(judgeStaticHandoff(record([
      state(400, { snapshot: 'outside-visible', snapshotTop: 120 }),
    ], false)).violations).toEqual(['the SPA never settled on its own copy within the time limit']);
  });

  it('accepts an opted-in, stable static snapshot when version skew blocks the SPA copy', () => {
    const versionSkewFallback = record([
      state(400, { snapshot: 'outside-visible', snapshotTop: 120 }),
      state(30_000, { snapshot: 'outside-visible', snapshotTop: 121 }),
    ], false);

    expect(judgeStaticHandoff(versionSkewFallback).violations).toEqual([
      'the SPA never settled on its own copy within the time limit',
    ]);
    expect(judgeStaticHandoff(versionSkewFallback, { allowStableSnapshot: true })).toMatchObject({
      swapMs: null,
      gapMs: 0,
      bothMs: 0,
      spaMainOverSnapshotMs: 0,
      snapshotShiftPx: 1,
      violations: [],
    });

    const snapshotReturnedAfterSpa = record([
      state(400, { snapshot: 'outside-visible', snapshotTop: 120 }),
      state(1200, { snapshot: 'none', spaTop: 180, spaMainPainted: true }),
      state(30_000, { snapshot: 'outside-visible', snapshotTop: 121 }),
    ], false);
    expect(judgeStaticHandoff(snapshotReturnedAfterSpa, { allowStableSnapshot: true }).violations).toEqual([
      'the SPA never settled on its own copy within the time limit',
    ]);
  });
});

it('keeps the first-painted calculator notice when the loading shell leaves', () => {
  const shell = document.createElement('div');
  const notice = document.createElement('p');
  notice.id = CALCULATOR_SCOPE_NOTICE_ID;
  notice.textContent = 'Calculator scope';
  shell.append(notice);
  const root = document.createElement('div');
  const host = document.createElement('div');
  host.setAttribute('data-calculator-scope-host', '');
  // The invisible copy that holds the place of the notice under the shell.
  host.append(document.createElement('p'));
  root.append(host);
  adoptCalculatorScopeNotice(shell, root);
  expect(shell.childElementCount).toBe(0);
  expect(host.firstElementChild).toBe(notice);
  expect(host.childElementCount).toBe(1);
});
