/**
 * What the served HTML shows must still be there after the SPA takes over.
 *
 * Measured on production, 2026-12-23, phone viewport, HTML → 6 s later:
 *   /articoli-frontaliere/              68 article links → 7, H1 «Guida Frontaliere»
 *   /guida-frontaliere/mappa-confine/   44 links → 7, five FAQ → none, another H1
 *   /tasse-e-pensione/festivita-ticino/ 1960 words → 321, two H1
 *   active job detail                   no H1 while the session check was pending
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, Suspense, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FrontierGuide from '@/components/guide/FrontierGuide';
import {
  StaticOfferLinks, StaticPageBody, StaticPageFrameProvider, StaticPageHeading, StaticPagePending, StaticPageTool, StaticPageView,
  TitledSection, ToolSuspense, ToolTitle, useServedPageFrame,
} from '@/components/shared/StaticPageFrame';
import {
  captureStaticPageFrame, isReleasedStaticPage, keepReadingPosition, measureStaticAds, releaseStaticMainFromRoot,
  staticPageFrameFor, staticPageFrameKind, type StaticPageFrame,
} from '@/services/staticPageFrame';
import { ARTICLE_HUB_CARD_LIMIT } from '@/packages/articles/engine/shared/articleHubCardBudget.mjs';
import { isAdsRepromptPageLoading } from '@/services/adsConsentReprompt';
import { buildPath, parsePath } from '@/services/router';
import * as popupQueue from '@/services/popupQueue';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SITE_NAV = '<nav class="s-eazYqN"><a href="/">Simulatore Fiscale</a> | <a href="/faq/">FAQ</a></nav>';
const VARIANTS = '<nav class="seo-locale-variants"><a href="/en/x/">English</a></nav>';
const RESERVED = '<div style="height:38rem"></div>';
const FAQ = '<section><h2>Domande frequenti</h2><dl><dt>Chi paga?</dt><dd>Il lavoratore. <a href="/fonte/">Fonte</a></dd><dt>Quando?</dt><dd>A giugno.</dd></dl></section>';

const toolPage = `<div id="root"><main id="main-content"><div class="s-wWmcGm">${RESERVED}<article><h1 class="s-lHdmvf">Scadenze fiscali 2026</h1><p class="s-zvDmuv">Date utili in una riga.</p><div class="s-body"><h2>Calendario</h2><p>Testo con <a href="/guida/">un link</a>.</p>${FAQ}</div></article>${RESERVED}${SITE_NAV}</div>${VARIANTS}</main></div>`;
const hubPage = `<div id="root"><div class="ft-hdr-reserve"></div><main class="seo-static-content"><div class="s-wWmcGm"><article><h1 class="s-lHdmvf">Articoli Frontaliere 2026</h1><p class="s-zvDmuv">Guide pratiche.</p>${FAQ}</article><h2 class="s-sXAwQz">Articoli</h2><div class="ssg-article-grid"><a href="/articoli-frontaliere/a/">A</a><a href="/articoli-frontaliere/b/">B</a></div>${SITE_NAV}</div></main></div>`;
const dossierPage = `<div id="root"><main id="main-content"><div class="guide-dossier-page guide-dossier-static"><header class="guide-dossier-hero"><h1>Mappa dei comuni di confine</h1><img src="/x.webp" alt="" width="10" height="10"></header><nav class="guide-dossier-index"><a href="#faq">FAQ</a></nav><script>window.x=1</script><article class="guide-dossier-copy"><p>Testo.</p>${FAQ}</article>${SITE_NAV}</div>${VARIANTS}</main></div>`;
const landingPage = `<div id="root"><div class="ft-hdr-reserve"></div><main class="seo-static-content"><div class="s-mgGJ2k"><nav aria-label="breadcrumb"><a href="/">Home</a></nav><header><p>Simulatore</p><h1>Cambio residenza</h1><p>Conviene?</p></header><div class="tiles">12 mesi</div>${FAQ}</div></main></div>`;
const jobPage = '<div id="root"><div class="ft-hdr-reserve"></div><main class="seo-static-content static-job-page"><section class="hero"><h1>Custode</h1></section><a class="mab-cta" href="https://example.org/apply">Vai alla candidatura</a><section data-job-description-full><p>Compiti e requisiti.</p></section><ul><li><a href="/cerca-lavoro-ticino/altro/">Altro</a></li><li class="ft-infeed-ad"><ins class="adsbygoogle"></ins></li><li><ins data-ft-static-ad-pending></ins></li></ul></main></div>';

const tool = { activeTab: 'fisco', fiscoSubTab: 'calendar' } as const;
const hub = { activeTab: 'blog' } as const;
const job = { activeTab: 'job-board', jobSlug: 'custode' } as const;

const rootElement = () => document.getElementById('root') as HTMLElement;
const h1s = () => Array.from(document.querySelectorAll('h1'), (node) => node.textContent);
const links = (selector = 'a[href]') => document.querySelectorAll(`#root ${selector}`).length;
const faqs = () => document.querySelectorAll('#root dt').length;

let mounted: Root | null = null;
const seedJob = (value: unknown) => {
  (window as unknown as { __JOB_SEED__?: unknown }).__JOB_SEED__ = value;
};

/** The takeover as App.tsx composes it, with a view that resolves on demand. */
function takeOver(frame: StaticPageFrame | null, view: ReactNode) {
  let ready = false;
  let release: () => void = () => {};
  const chunk = new Promise<void>((done) => { release = () => { ready = true; done(); }; });
  const LazyView = () => {
    if (!ready) throw chunk;
    return <>{view}</>;
  };
  mounted = createRoot(rootElement());
  act(() => mounted!.render(
    <StaticPageFrameProvider value={frame}>
      <StaticPageHeading />
      <Suspense fallback={<StaticPagePending fallback={<p data-skeleton>…</p>} />}>
        <LazyView />
        <StaticPageBody />
      </Suspense>
    </StaticPageFrameProvider>,
  ));
  return () => act(async () => { release(); await chunk; });
}

afterEach(() => {
  act(() => mounted?.unmount());
  mounted = null;
  seedJob(undefined);
  document.body.innerHTML = '';
});

describe('static page frame — tool pages', () => {
  it('keeps the served H1, FAQ and links while the tool loads and after it', async () => {
    document.body.innerHTML = toolPage;
    const servedH1 = document.querySelector('h1');
    const frame = captureStaticPageFrame(rootElement(), tool, '/tasse-e-pensione/scadenze-fiscali/');

    const ready = takeOver(frame, (
      <TitledSection title={<h1>Fisco e Tasse</h1>}>
        <ToolSuspense fallback={<p data-skeleton>…</p>}>
          <ToolTitle className="t">Il calendario</ToolTitle>
        </ToolSuspense>
      </TitledSection>
    ));
    expect(h1s()).toEqual(['Scadenze fiscali 2026']);
    expect(faqs()).toBe(2);
    expect(document.querySelector('[data-skeleton]')).toBeNull();

    await ready();
    expect(h1s()).toEqual(['Scadenze fiscali 2026']);
    expect(document.querySelector('h1')).toBe(servedH1);
    expect(document.querySelector('h2.t')?.textContent).toBe('Il calendario');
    expect(faqs()).toBe(2);
    expect(links()).toBe(3); // in-text link, FAQ source, locale variant
    expect(document.querySelectorAll('.s-body')).toHaveLength(1);
    // Heading, then the tool, then the copy.
    const order = Array.from(document.querySelectorAll('h1, h2.t, .s-body'), (node) => node.className);
    expect(order).toEqual(['s-lHdmvf', 't', 's-body']);
  });

  it('counts as a page still loading, like the skeleton it replaces', async () => {
    // The consent message must not open over an access form about to appear.
    document.body.innerHTML = toolPage;
    const ready = takeOver(captureStaticPageFrame(rootElement(), tool, '/tasse-e-pensione/scadenze-fiscali/'), null);
    expect(isAdsRepromptPageLoading(document)).toBe(true);
    await ready();
    expect(isAdsRepromptPageLoading(document)).toBe(false);
  });

  it('keeps most of a screen for a tool, and only its own height for a short one', () => {
    document.body.innerHTML = toolPage;
    const frame = captureStaticPageFrame(rootElement(), tool, '/tasse-e-pensione/scadenze-fiscali/');
    const space = (view: string, on: StaticPageFrame | null = frame) => {
      act(() => mounted?.unmount());
      mounted = createRoot(document.body.appendChild(document.createElement('div')));
      act(() => mounted!.render(
        <StaticPageFrameProvider value={on}><StaticPageTool view={view}><i data-tool /></StaticPageTool></StaticPageFrameProvider>,
      ));
      return document.querySelector('[data-tool]')!.parentElement!.className;
    };
    expect(space('stats')).toBe('min-h-[70svh]');
    // Never more than the others: 70svh on a small window, its own height on a tall one.
    for (const short of ['forum', 'tool-of-week', 'salary-quiz', 'weekly-digest', 'frontaliere-wizard', 'permit-quiz', 'direct-employers']) {
      expect(space(short), short).toMatch(/^min-h-\[min\(70svh,\d+px\)\] sm:min-h-\[min\(70svh,\d+px\)\]$/);
    }
    expect(space('forum', null)).toBe('contents');
  });

  it('drops the space reserved for the tool and the page-wide link dump', () => {
    document.body.innerHTML = toolPage;
    const frame = captureStaticPageFrame(rootElement(), tool, '/tasse-e-pensione/scadenze-fiscali/');
    takeOver(frame, null);
    expect(document.querySelector('.s-eazYqN')).toBeNull();
    expect(document.querySelector('[style*="38rem"]')).toBeNull();
  });

  it('keeps the whole guide cover on top and its copy below', async () => {
    document.body.innerHTML = dossierPage;
    const frame = captureStaticPageFrame(
      rootElement(), { activeTab: 'guida', guidaSubTab: 'border-map' }, '/guida-frontaliere/mappa-confine/',
    );
    await takeOver(frame, <TitledSection title={<h1>Scegli il valico</h1>}><p>mappa</p></TitledSection>)();
    expect(h1s()).toEqual(['Mappa dei comuni di confine']);
    expect(faqs()).toBe(2);
    expect(document.querySelector('[data-static-page="heading"] .guide-dossier-index')).not.toBeNull();
    expect(document.querySelector('[data-static-page="body"] .guide-dossier-copy')).not.toBeNull();
  });

  it('keeps breadcrumb and header of a landing on top, its data and FAQ below', async () => {
    document.body.innerHTML = landingPage;
    const frame = captureStaticPageFrame(
      rootElement(), { activeTab: 'calculator', calcolatoreSubTab: 'residency' }, '/calcola-stipendio/simula-cambio-residenza/',
    );
    await takeOver(frame, <p data-tool>tool</p>)();
    expect(h1s()).toEqual(['Cambio residenza']);
    const order = Array.from(document.querySelectorAll('[aria-label], h1, [data-tool], .tiles, dl'), (node) => node.tagName);
    expect(order).toEqual(['NAV', 'H1', 'P', 'DIV', 'DL']);
  });

  it('survives a second loading state of the same page', async () => {
    document.body.innerHTML = toolPage;
    const frame = captureStaticPageFrame(rootElement(), tool, '/tasse-e-pensione/scadenze-fiscali/')!;
    let pending: Promise<void> | null = null;
    const View = () => {
      if (pending) throw pending;
      return <p>tool</p>;
    };
    const tree = () => (
      <StaticPageFrameProvider value={frame}>
        <StaticPageHeading />
        <Suspense fallback={<StaticPagePending fallback={null} />}><View /><StaticPageBody /></Suspense>
      </StaticPageFrameProvider>
    );
    mounted = createRoot(rootElement());
    act(() => mounted!.render(tree()));
    let done: () => void = () => {};
    pending = new Promise((ok) => { done = ok; });
    act(() => mounted!.render(tree()));
    expect(document.querySelector('[data-static-page="pending-body"] dt')).not.toBeNull();
    await act(async () => { const chunk = pending; pending = null; done(); await chunk; });
    expect(document.querySelector('[data-static-page="body"] dt')).not.toBeNull();
    expect(faqs()).toBe(2);
  });

  it('leaves the views as they were on a page without a frame', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    await takeOver(null, (
      <TitledSection title={<h1>Fisco e Tasse</h1>}><ToolTitle>Il calendario</ToolTitle></TitledSection>
    ))();
    expect(h1s()).toEqual(['Fisco e Tasse']);
    act(() => mounted!.render(<ToolTitle>Confronto banche</ToolTitle>));
    expect(h1s()).toEqual(['Confronto banche']);
  });

  it('keeps the line being read when the tool appears above it', () => {
    document.body.innerHTML = '<div id="h"></div><div id="b"></div>';
    const heading = document.getElementById('h')!;
    const body = document.getElementById('b')!;
    const rect = (top: number, bottom: number) => () => ({ top, bottom }) as DOMRect;
    const scrolled: number[] = [];
    window.scrollBy = ((options: ScrollToOptions) => { scrolled.push(options.top ?? 0); }) as typeof window.scrollBy;
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 900 });
    heading.getBoundingClientRect = rect(-900, -700);
    body.getBoundingClientRect = rect(-100, 2000);
    expect(keepReadingPosition(body, heading)).toBe(600);
    // Still at the top of the page: the tool is what the reader came for.
    heading.getBoundingClientRect = rect(0, 200);
    expect(keepReadingPosition(body, heading)).toBe(0);
    expect(scrolled).toEqual([600]);
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  });
});

describe('static page frame — article hubs', () => {
  it('shows the served cards until the live list replaces them, never a skeleton', async () => {
    document.body.innerHTML = hubPage;
    const frame = captureStaticPageFrame(rootElement(), hub, '/articoli-frontaliere/');
    const ready = takeOver(frame, <StaticPageView fallback={<p data-skeleton>…</p>} />);
    expect(links('a[href^="/articoli-frontaliere/"]')).toBe(2);
    await ready();
    expect(h1s()).toEqual(['Articoli Frontaliere 2026']);
    expect(links('a[href^="/articoli-frontaliere/"]')).toBe(2);
    expect(document.querySelector('[data-skeleton]')).toBeNull();
    expect(faqs()).toBe(2);

    act(() => mounted!.render(
      <StaticPageFrameProvider value={frame}>
        <StaticPageHeading />
        <div>{['a', 'b'].map((id) => <a key={id} href={`/articoli-frontaliere/${id}/`}>{id}</a>)}</div>
        <StaticPageBody />
      </StaticPageFrameProvider>,
    ));
    expect(document.querySelector('.ssg-article-grid')).toBeNull();
    expect(links('a[href^="/articoli-frontaliere/"]')).toBe(2);
    expect(faqs()).toBe(2);
  });

  it('lists as many articles as the served hub', () => {
    const source = readFileSync(resolve(__dirname, '../components/community/BlogArticles.tsx'), 'utf8');
    expect(source).toMatch(/const ARTICLES_PER_PAGE = ARTICLE_HUB_CARD_LIMIT;/);
    expect(source).not.toContain('gridRevealCount');
    expect(ARTICLE_HUB_CARD_LIMIT).toBeGreaterThanOrEqual(16);
  });
});

describe('static page frame — active job detail', () => {
  const waiting = (frame: StaticPageFrame | null) => {
    mounted = createRoot(rootElement());
    act(() => mounted!.render(
      <StaticPageFrameProvider value={frame}>
        <StaticPageView fallback={<p data-skeleton>…</p>} />
      </StaticPageFrameProvider>,
    ));
  };

  it('keeps H1, text and related offers while the session is being checked', () => {
    seedJob({ slug: 'custode' });
    document.body.innerHTML = jobPage;
    const frame = captureStaticPageFrame(rootElement(), job, '/cerca-lavoro-ticino/custode/');
    // Until the takeover the units of the served page stay where the visitor sees them.
    const unit = document.querySelector<HTMLElement>('ins.adsbygoogle')!;
    Object.defineProperty(unit, 'offsetHeight', { value: 280 });
    measureStaticAds();
    expect(unit.isConnected).toBe(true);
    waiting(frame);
    expect(h1s()).toEqual(['Custode']);
    expect(document.querySelector('[data-job-description-full]')?.textContent).toContain('Compiti e requisiti.');
    expect(links('a[href="/cerca-lavoro-ticino/altro/"]')).toBe(1);
    expect(document.querySelector('[data-skeleton]')).toBeNull();
    // The takeover destroys them, as it has always done, and keeps their space.
    expect(document.querySelector('ins')).toBeNull();
    expect(document.querySelector<HTMLElement>('.ft-infeed-ad > div')?.style.minHeight).toBe('280px');
  });


  const offerPage = jobPage.replace('</main>',
    '<section class="related"><h2>Annunci correlati</h2><ul class="rul"><li class="rj"><a href="/cerca-lavoro-ticino/bagnino/">Bagnino</a></li></ul></section>'
    + '<section class="related" data-relevant-articles="1"><a href="/articoli-ticino/uno/">Articolo</a></section>'
    + '<nav class="fn"><a href="/cerca-lavoro-ticino/">Cerca lavoro in Ticino</a></nav></main>');

  it.each([
    ['gives back the served related offers and section links a board without a listing lost', false, 1],
    ['leaves the list to a board that computed its own, and keeps the section links', true, 0],
  ])('%s', (_name, hasRelatedOffers, offers) => {
    seedJob({ slug: 'custode' });
    document.body.innerHTML = offerPage;
    const frame = captureStaticPageFrame(rootElement(), job, '/cerca-lavoro-ticino/custode/');
    // The served offer is on screen first, then the access form takes its place.
    waiting(frame);
    act(() => mounted!.render(
      <StaticPageFrameProvider value={frame}>
        <div id="job-auth-gate" />
        <StaticOfferLinks hasRelatedOffers={hasRelatedOffers} />
      </StaticPageFrameProvider>,
    ));
    expect(links('a[href="/cerca-lavoro-ticino/bagnino/"]')).toBe(offers);
    expect(links('a[href="/cerca-lavoro-ticino/"]')).toBe(1);
    expect(links('a[href="/articoli-ticino/uno/"]')).toBe(0);
    expect(document.querySelector('[data-page-loading]')).toBeNull();
    const gate = document.getElementById('job-auth-gate')!;
    for (const link of document.querySelectorAll('#root a')) {
      expect(gate.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('places the served links after the access form, in both views of the offer', () => {
    const board = readFileSync(resolve(__dirname, '../components/community/JobBoard.tsx'), 'utf8');
    const uses = [...board.matchAll(/<StaticOfferLinks /g)].map((match) => match.index);
    expect(uses).toHaveLength(2);
    expect(uses[0]).toBeGreaterThan(board.indexOf('id="job-auth-gate"'));
  });

  it('keeps the skeleton on a page that seeds no active offer (expired, removed)', () => {
    document.body.innerHTML = jobPage;
    const frame = captureStaticPageFrame(rootElement(), job, '/cerca-lavoro-ticino/custode/');
    expect(frame).toBeNull();
    waiting(frame);
    expect(document.querySelector('[data-skeleton]')).not.toBeNull();
  });
});

describe('static page frame — guide welcome banner', () => {
  const guide = `<div id="root"><main id="main-content"><div class="s-wWmcGm"><article><h1 class="s-lHdmvf">Scuole per frontalieri</h1><p class="s-zvDmuv">Dall'asilo alle superiori.</p>${FAQ}</article></div></main></div>`;
  const route = { activeTab: 'vita', vitaSubTab: 'schools' } as const;

  // The banner is a queued popup: it asked for its slot and pushed the tool
  // down 166px about 3s after load (CLS 0.10-0.15 on /vivere-in-ticino/*).
  it.each([
    ['stays out of a page that already has its served title', true, 0],
    ['still welcomes on a guide opened inside the app', false, 1],
  ])('%s', (_name, served, slots) => {
    localStorage.clear();
    document.body.innerHTML = guide;
    const frame = served
      ? captureStaticPageFrame(rootElement(), route, '/vivere-in-ticino/scuole-svizzera-italiana/')
      : null;
    if (served) expect(frame?.heading).toBeTruthy();
    const slot = vi.spyOn(popupQueue, 'requestSlot');
    mounted = createRoot(rootElement());
    act(() => mounted!.render(
      <StaticPageFrameProvider value={frame}>
        <FrontierGuide activeSection="schools" />
      </StaticPageFrameProvider>,
    ));
    expect(slot.mock.calls.filter(([id]) => id === 'guide-banner')).toHaveLength(slots);
    slot.mockRestore();
  });
});

describe('static page frame — ad units', () => {
  it('leaves the units Auto Ads placed in the served copy until the takeover, and no hole after it', async () => {
    document.body.innerHTML = toolPage;
    const auto = document.createElement('div');
    auto.className = 'google-auto-placed';
    auto.innerHTML = '<ins class="adsbygoogle"></ins>';
    document.querySelector('.s-body h2')!.after(auto);
    const frame = captureStaticPageFrame(rootElement(), tool, '/tasse-e-pensione/scadenze-fiscali/');
    measureStaticAds();
    expect(auto.isConnected).toBe(true);
    const finish = takeOver(frame, <p>Strumento</p>);
    await finish();
    expect(document.querySelector('.google-auto-placed, ins.adsbygoogle')).toBeNull();
    expect(document.querySelector('.s-body h2')!.nextElementSibling?.textContent).toContain('Testo con');
  });
});

describe('static page frame — ownership', () => {
  it('belongs to the page it was served with', () => {
    document.body.innerHTML = toolPage;
    captureStaticPageFrame(rootElement(), tool, '/tasse-e-pensione/scadenze-fiscali');
    expect(staticPageFrameFor('/tasse-e-pensione/scadenze-fiscali/')).not.toBeNull();
    expect(staticPageFrameFor('/tasse-e-pensione/')).toBeNull();
  });

  it('leaves with the view, before the URL follows, and comes back with it', () => {
    document.body.innerHTML = toolPage;
    const path = '/tasse-e-pensione/scadenze-fiscali/';
    captureStaticPageFrame(rootElement(), tool, path);
    const Page = ({ view, url }: { view: string; url: string }) => (
      <StaticPageFrameProvider value={useServedPageFrame(url, view)}>
        <StaticPageHeading />
        <TitledSection title={<h1>Fisco</h1>}><p>{view}</p></TitledSection>
        <StaticPageBody />
      </StaticPageFrameProvider>
    );
    mounted = createRoot(rootElement());
    const show = (view: string, url: string) => act(() => mounted!.render(<Page view={view} url={url} />));
    show('calendar', path);
    expect(h1s()).toEqual(['Scadenze fiscali 2026']);
    show('withholding', path); // the click: state first, the URL still the old one
    expect(h1s()).toEqual(['Fisco']);
    expect(faqs()).toBe(0);
    show('withholding', '/tasse-e-pensione/aliquote/');
    expect(h1s()).toEqual(['Fisco']);
    show('calendar', path); // back
    expect(h1s()).toEqual(['Scadenze fiscali 2026']);
    expect(faqs()).toBe(2);
  });

  it('drops from the copy the blocks the view prints from the same records', () => {
    document.body.innerHTML = toolPage.replace('</h1>', '</h1><p>Lede.</p><section><h2 id="official-withholding-tables-title">Tabelle</h2></section>');
    const frame = captureStaticPageFrame(rootElement(), tool, '/tasse-e-pensione/scadenze-fiscali/');
    const text = (nodes?: readonly Node[]) => nodes?.map((node) => node.textContent).join('|') ?? '';
    expect(text(frame?.body?.nodes)).toContain('Tabelle');
    expect(text(frame?.bodyAfterView?.nodes)).not.toContain('Tabelle');
    expect(frame?.bodyAfterView?.nodes.length).toBe((frame?.body?.nodes.length ?? 0) - 1);
  });

  it('follows the router when a section index takes the URL of its default tool', () => {
    document.body.innerHTML = toolPage;
    const { route, locale } = parsePath('/compara-servizi/');
    captureStaticPageFrame(rootElement(), route, '/compara-servizi/', buildPath(route, locale));
    expect(buildPath(route, locale)).not.toBe('/compara-servizi/');
    expect(staticPageFrameFor('/compara-servizi/')).not.toBeNull();
    expect(staticPageFrameFor(buildPath(route, locale))).not.toBeNull();
  });

  it.each([
    ['/tasse-e-pensione/scadenze-fiscali/', 'tool'],
    ['/tasse-e-pensione/festivita-ticino/', 'tool'],
    ['/guida-frontaliere/', 'tool'],
    ['/guida-frontaliere/mappa-confine/', 'tool'],
    ['/vivere-in-ticino/comuni-di-frontiera/', 'tool'],
    ['/calcola-stipendio/simula-cambio-residenza/', 'tool'],
    ['/compara-servizi/cambio-franco-euro/', 'tool'],
    ['/statistiche/disoccupazione-svizzera/', 'tool'],
    ['/calcolo-tredicesima-frontaliere/', 'tool'],
    ['/buongiorno-frontaliere/', 'tool'],
    ['/glossario-frontaliere/', 'tool'],
    ['/contattaci/', 'tool'],
    ['/pubblica-offerta-gratuita/', 'tool'],
    ['/aziende-candidature-spontanee/', 'tool'],
    ['/articoli-frontaliere/', 'article-hub'],
    ['/articoli-svizzera/', 'article-hub'],
    // No frame: own handoff, own copy in React, or nothing served to keep.
    ['/', null],
    ['/calcola-stipendio/', null],
    ['/privacy/', null],
    ['/chi-siamo/', null],
    ['/cerca-lavoro-ticino/', null],
    ['/guida-tassazione-frontalieri-2026/', null],
  ])('%s → %s', (path, kind) => {
    const parsed = parsePath(path);
    expect(parsed.notFoundPath).toBeUndefined();
    expect(staticPageFrameKind(parsed.route)).toBe(kind);
  });

  it('gives React a new #root above the copy of an overlay page', () => {
    document.body.innerHTML = `${toolPage}<div id="footer-root"></div>`;
    const main = document.querySelector<HTMLElement>('#root > main')!;
    const appRoot = releaseStaticMainFromRoot(rootElement())!;
    expect(rootElement()).toBe(appRoot);
    expect(document.querySelectorAll('#root')).toHaveLength(1);
    mounted = createRoot(appRoot);
    act(() => mounted!.render(<header>menu</header>));
    expect(h1s()).toEqual(['Scadenze fiscali 2026']);
    expect(main.matches('main.seo-static-content')).toBe(true);
    // Laid out as it was served: the grid and padding of that class would move the text (CLS 0.13).
    expect(main.style.cssText).toBe('display: block; max-width: none; padding: 0px;');
    expect(appRoot.contains(main)).toBe(false);
    expect(appRoot.nextElementSibling).toBe(main.parentElement);
    // The wrapper moves down by the header while its content does not: it must have no box of its own.
    expect(main.parentElement?.style.display).toBe('contents');
    expect(main.parentElement?.nextElementSibling?.id).toBe('footer-root');
    // The box reserved for the tool under the article: no tool comes on an overlay page.
    expect(main.querySelector('article + div:empty')).toBeNull();
    // App.tsx puts the section menu after that copy, on this page only.
    expect(isReleasedStaticPage(window.location.pathname)).toBe(true);
    expect(isReleasedStaticPage('/altra-pagina/')).toBe(false);
  });

  it('never moves the ad units of that copy, which would reload them empty', () => {
    document.body.innerHTML = `${toolPage.replace('<main', '<div class="ft-hdr-reserve"></div><ins class="adsbygoogle" data-adsbygoogle-status="done"></ins><main')}<div id="footer-root"></div>`;
    document.querySelector('.s-body')!.insertAdjacentHTML('beforeend', '<div class="google-auto-placed"><ins class="adsbygoogle" data-adsbygoogle-status="done"><iframe></iframe></ins></div><ins class="adsbygoogle" id="in-attesa"></ins>');
    const units = Array.from(document.querySelectorAll('.google-auto-placed, ins'));
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { childList: true, subtree: true });
    const appRoot = releaseStaticMainFromRoot(rootElement())!;
    mounted = createRoot(appRoot);
    act(() => mounted!.render(<header>menu</header>));
    // A node that moves is a node removed, wherever it lands.
    const removed = observer.takeRecords().flatMap((record) => Array.from(record.removedNodes));
    observer.disconnect();
    expect(units).toHaveLength(4);
    for (const unit of units) {
      expect(unit.isConnected).toBe(true);
      expect(removed.some((node) => node.contains(unit))).toBe(false);
    }
    // Neither header space is left: the served one went with the old root, the new one when React drew the header.
    expect(document.querySelectorAll('.ft-hdr-reserve')).toHaveLength(0);
  });

  it('gives the tools a title that yields to the H1 of the page', () => {
    // A raw <h1> in one of these views is a second H1 on its own page.
    const views = [
      'calculator/PayslipSimulator', 'calculator/TfrCalculator', 'calculator/WhatIfSimulator',
      'comparators/BankComparison', 'comparators/CurrencyExchange', 'comparators/HealthInsurance',
      'comparators/JobComparator', 'comparators/MortgageComparison', 'community/CommunityForum',
      'fisco/NewFrontierTaxSimHub', 'fisco/PensionPlanner', 'fisco/Pillar3Simulator', 'fisco/TaxCalendar',
      'fisco/WithholdingRatesHub', 'guide/ContractsGuide', 'pages/FuelPriceStats', 'pages/Glossary', 'pages/Sindacati',
      'pages/SiteMapPage', 'vita/MorningDashboard', 'vita/TicineseDialect', 'vita/TicinoCompanies',
    ];
    const raw = views.filter((view) => /<h1\s+className/.test(
      readFileSync(resolve(__dirname, `../components/${view}.tsx`), 'utf8'),
    ));
    expect(raw).toEqual([]);
  });
});
