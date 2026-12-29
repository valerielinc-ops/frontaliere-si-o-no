/**
 * Static page frame: what the served HTML already shows, kept through and after
 * the SPA takeover.
 *
 * `createRoot().render()` clears `#root`, so a page whose React view is only a
 * tool (tax calendar, border map, comparators…) lost everything else the static
 * HTML carries: its H1 was replaced by a generic section title, the FAQ, the
 * data tables and the in-text links were gone. The same happened to the article
 * hubs (69 article links in the HTML, 5 after hydration) and, for as long as
 * the session check takes, to the active job detail (a skeleton with no H1).
 *
 * index.tsx captures the frame right before the first render; App.tsx puts the
 * SAME DOM nodes back, in the same commit that clears `#root`:
 *   - `heading` stays on top and owns the only H1 of the document;
 *   - `view` is what React re-renders itself (the article cards, the job
 *     detail): it stands in for the component until its chunk and data are
 *     ready, so there is no skeleton where real content already was;
 *   - `body` (copy, FAQ, tables, links) follows the view for good.
 *
 * Nodes, not an HTML string: nothing is parsed twice, image requests are not
 * repeated and the text is byte for byte the one the crawler read.
 *
 * The frame is bound to the page it was served with. After a client-side
 * navigation there is none for the new page and every view renders as before.
 */
import type { AppRoute } from '@/services/router';

export type StaticPageFrameKind = 'tool' | 'article-hub' | 'job-detail';

export interface StaticPagePart {
  nodes: readonly Node[];
  /** Classes of the static wrapper the nodes were styled in. */
  className: string;
}

export interface StaticPageFrame {
  kind: StaticPageFrameKind;
  /** The served URL and the one the router rewrites it to for the same view. */
  paths: readonly string[];
  heading: StaticPagePart | null;
  view: StaticPagePart | null;
  body: StaticPagePart | null;
  /** `body` without the blocks the view prints itself: what stays once it is there. */
  bodyAfterView: StaticPagePart | null;
  /**
   * Job detail only: copies of the served related offers and of the links to
   * their sections, for the view that has no listing to compute them from.
   */
  relatedOffers?: StaticPagePart | null;
  offerLinks?: StaticPagePart | null;
  /**
   * Job detail in the V11 trial only: the half the build gave this page
   * (build-plugins/shared/similarTopSection.ts) and, in `test`, a copy of the
   * three offers served right after the description.
   */
  similarTopGroup?: 'test' | 'control' | null;
  similarTop?: StaticPagePart | null;
}

type CapturedParts = Pick<StaticPageFrame, 'heading' | 'view' | 'body'>
  & Partial<Pick<StaticPageFrame, 'relatedOffers' | 'offerLinks' | 'similarTopGroup' | 'similarTop'>>;

const normalizePath = (path: string): string => (path.endsWith('/') ? path : `${path}/`);

/**
 * Single-tool pages whose served copy (how it works, FAQ, sources) has no React
 * counterpart. Explicit by design: the legal, author and methodology pages
 * render the same copy in React, so keeping the static text there would print
 * it twice.
 */
const STANDALONE_TOOL_TABS: ReadonlySet<AppRoute['activeTab']> = new Set([
  'morning', 'dialetto', 'contracts', 'tfr-calculator', 'permit-quiz', 'frontaliere-wizard',
  'tredicesima', 'weekly-digest', 'tool-of-week', 'sindacati', 'gamification', 'forum', 'feedback',
  'sitemap', 'glossario', 'direct-employers', 'permanent-employers', 'contact',
]);

/** Served blocks a view prints from the same records: keeping them would show them twice. */
function blocksInView(route: AppRoute): string | null {
  if (route.activeTab === 'confronti' && route.confrontiSubTab === 'banks') return '*';
  if (route.activeTab === 'fisco') return '#official-withholding-tables-title';
  return null;
}

function withoutBlocks(body: StaticPagePart | null, selector: string | null): StaticPagePart | null {
  if (!body || !selector) return body;
  return part(
    body.nodes.filter((node) => !(isElement(node) && (node.matches(selector) || node.querySelector(selector)))),
    body.className,
  );
}

/** Which routes carry a frame, and which kind. */
export function staticPageFrameKind(route: AppRoute): StaticPageFrameKind | null {
  if (route.staticOverlay) return null;
  switch (route.activeTab) {
    case 'confronti':
    case 'fisco':
    case 'guida':
    case 'stats':
      return 'tool';
    case 'vita':
      return route.pharmacyPath ? null : 'tool';
    case 'calculator':
      // The calculator index keeps its own above-the-fold and SEO blocks.
      return route.calcolatoreSubTab && route.calcolatoreSubTab !== 'calculator' ? 'tool' : null;
    case 'blog': {
      const isDetail = route.blogSlug || route.blogArticle || route.swissSlug || route.swissArticle
        || route.cantonSlug || route.cantonArticle || route.cantonTopic;
      return isDetail || route.blogSection?.startsWith('canton-') ? null : 'article-hub';
    }
    case 'job-board':
      return route.jobSlug ? 'job-detail' : null;
    default:
      return STANDALONE_TOOL_TABS.has(route.activeTab) ? 'tool' : null;
  }
}

/** The static `<main>` of the served page: outside `#root`, or inside it. */
export function findStaticMain(root: HTMLElement): HTMLElement | null {
  const outside = root.ownerDocument.querySelector<HTMLElement>('main.seo-static-content, main.cluster-seo-prose');
  return outside ?? root.querySelector<HTMLElement>(':scope > main#main-content');
}

const isElement = (node: Node): node is HTMLElement => node.nodeType === 1;

/** Page-wide link dump under the static copy: the footer already carries it. */
const STATIC_SITE_NAV_SELECTOR = 'nav.s-eazYqN';
const ARTICLE_GRID_SELECTOR = '.ssg-article-grid';
/** The last one is a unit the static loader parks, class off, until it nears the screen. */
const AD_SELECTOR = '.google-auto-placed, ins.adsbygoogle, ins[data-ft-static-ad-pending]';
const MEDIA_SELECTOR = 'img, picture, svg, video, iframe, canvas, input, button';

/** Empty boxes the build emits to reserve the space of the interactive tool. */
const isReservedBox = (element: HTMLElement): boolean => element.tagName === 'DIV'
  && !element.textContent?.trim()
  && !element.querySelector(MEDIA_SELECTOR);

function meaningful(nodes: readonly Node[]): Node[] {
  return nodes.filter((node) => (isElement(node)
    ? !isReservedBox(node) && !node.matches(`${STATIC_SITE_NAV_SELECTOR}, script, ${AD_SELECTOR}`)
    : node.nodeType === 3 && !!node.textContent?.trim()));
}

const part = (nodes: readonly Node[], className: string): StaticPagePart | null =>
  (nodes.length > 0 ? { nodes, className } : null);

/** Everything of `<main>` around the shell: related links, partner boxes, language versions. */
function aroundShell(main: HTMLElement, shell: HTMLElement): Node[] {
  const nodes: Node[] = [];
  for (let inner = shell; inner !== main && inner.parentElement; inner = inner.parentElement) {
    nodes.push(...meaningful(Array.from(inner.parentElement.childNodes)).filter((node) => node !== inner));
  }
  return nodes;
}

function captureDossier(main: HTMLElement, dossier: HTMLElement): CapturedParts | null {
  const children = meaningful(Array.from(dossier.childNodes));
  const copyAt = children.findIndex((node) => isElement(node) && node.matches('.guide-dossier-copy'));
  if (copyAt <= 0) return null;
  const body = [...children.slice(copyAt), ...aroundShell(main, dossier)];
  return {
    heading: part(children.slice(0, copyAt), dossier.className),
    view: null,
    body: part(body, dossier.className),
  };
}

/**
 * Pages that open with an `<article>` (H1, lede, copy) followed by a card grid
 * or by nothing, and pages that open with a `<header>` followed by the data.
 */
function captureArticlePage(main: HTMLElement, h1: HTMLElement): CapturedParts | null {
  const article = h1.closest<HTMLElement>('article');
  const opening = article && main.contains(article) ? article : h1.closest<HTMLElement>('header');
  const shell = opening?.parentElement;
  if (!opening || !shell || !main.contains(shell)) return null;

  const siblings = meaningful(Array.from(shell.childNodes));
  const openingAt = siblings.indexOf(opening);
  const before = siblings.slice(0, openingAt);
  const after = siblings.slice(openingAt + 1);
  if (opening !== article) {
    return {
      heading: part([...before, opening], shell.className),
      view: null,
      body: part([...after, ...aroundShell(main, shell)], shell.className),
    };
  }

  const copy = meaningful(Array.from(article.childNodes));
  const h1At = copy.indexOf(h1);
  if (h1At < 0) return null;
  // The one-line lede is the paragraph the build prints right under the H1.
  const lede = copy[h1At + 1];
  const headingEnd = lede && isElement(lede) && lede.tagName === 'P' ? h1At + 2 : h1At + 1;

  // Article hubs: the card grid is the list the React view re-renders, so it
  // stands in for it while loading and leaves when the live list is there.
  const gridAt = after.findIndex((node) => isElement(node) && node.matches(ARTICLE_GRID_SELECTOR));
  return {
    heading: part([...before, ...copy.slice(0, headingEnd)], shell.className),
    view: part(after.slice(0, gridAt + 1), shell.className),
    body: part([...copy.slice(headingEnd), ...after.slice(gridAt + 1), ...aroundShell(main, shell)], shell.className),
  };
}

/** Only an ACTIVE offer: the served page seeds its record for the SPA. */
function captureJobDetail(main: HTMLElement): CapturedParts | null {
  const view = main.ownerDocument.defaultView as (Window & { __JOB_SEED__?: unknown }) | null;
  if (!main.classList.contains('static-job-page') || !view?.__JOB_SEED__) return null;
  return {
    heading: null,
    view: part(Array.from(main.childNodes), main.className),
    body: null,
    // Copies: the originals are part of `view`, which React replaces as a whole.
    relatedOffers: copyOf(main, 'section.related:not([data-relevant-articles])'),
    offerLinks: copyOf(main, 'nav.fn'),
    ...captureSimilarTop(main),
  };
}

/** Outside the trial there is nothing to read and the frame stays as it was. */
function captureSimilarTop(main: HTMLElement): Pick<CapturedParts, 'similarTopGroup' | 'similarTop'> {
  const group = main.dataset.similarTop;
  if (group === 'control') return { similarTopGroup: group };
  const similarTop = group === 'test' ? copyOf(main, 'section.similar-top') : null;
  return similarTop ? { similarTopGroup: 'test', similarTop } : {};
}

/** A detached copy of one served block. */
function copyOf(main: HTMLElement, selector: string): StaticPagePart | null {
  const block = main.querySelector(selector);
  return block ? part([block.cloneNode(true)], '') : null;
}

let current: StaticPageFrame | null = null;
let releasedPath: string | null = null;

/**
 * Read the frame of the served page. Nothing on the page changes: the nodes,
 * ad units included, stay where they are painted until App.tsx mounts them.
 */
export function captureStaticPageFrame(
  root: HTMLElement,
  route: AppRoute,
  ...paths: string[]
): StaticPageFrame | null {
  current = null;
  const kind = staticPageFrameKind(route);
  const main = kind ? findStaticMain(root) : null;
  const h1 = main?.querySelector<HTMLElement>('h1');
  if (!kind || !main || !h1?.textContent?.trim()) return null;

  const dossier = main.querySelector<HTMLElement>('.guide-dossier-static');
  const parts = kind === 'job-detail'
    ? captureJobDetail(main)
    : dossier
      ? captureDossier(main, dossier)
      : captureArticlePage(main, h1);
  if (!parts || !(parts.view || parts.body)) return null;
  current = {
    kind,
    paths: paths.map(normalizePath),
    ...parts,
    bodyAfterView: withoutBlocks(parts.body, blocksInView(route)),
  };
  return current;
}

/** The captured frame, only for the page it was served with. */
export function staticPageFrameFor(pathname: string): StaticPageFrame | null {
  return current?.paths.includes(normalizePath(pathname)) ? current : null;
}

/** Height each ad unit of the `view` part had on the served page. */
const viewAdHeights = new WeakMap<Element, number>();

/**
 * Call right before the first render, the last moment the served page is laid
 * out: `view` is replaced as a whole in a moment and keeps its geometry until
 * then. Heading and copy stay for good, where an empty box would be a hole.
 */
export function measureStaticAds(): void {
  for (const node of current?.view?.nodes ?? []) {
    if (!isElement(node)) continue;
    const ads = node.matches(AD_SELECTOR) ? [node] : node.querySelectorAll<HTMLElement>(AD_SELECTOR);
    for (const ad of ads) viewAdHeights.set(ad, ad.offsetHeight);
  }
}

/** Take an ad unit away and leave its height, so that nothing around it moves. */
function leaveAdSpace(ad: HTMLElement, height: number | undefined): void {
  if (!height) {
    ad.remove();
    return;
  }
  const reserve = ad.ownerDocument.createElement('div');
  reserve.setAttribute('aria-hidden', 'true');
  reserve.style.minHeight = `${height}px`;
  ad.replaceWith(reserve);
}

/**
 * Move the captured nodes into a container React renders empty, without the ad
 * units of the served page. They leave here, in the commit that clears `#root`
 * and not a moment earlier: that commit has always destroyed them, and they
 * cannot be moved, because re-attaching an ad iframe reloads it and an unfilled
 * `<ins>` would take the request of the unit the React view mounts. The page's
 * ads are the ones Auto Ads and the React view place from here on.
 */
export function mountStaticPagePart(container: HTMLElement, staticPart: StaticPagePart): void {
  const fragment = container.ownerDocument.createDocumentFragment();
  fragment.append(...staticPart.nodes);
  for (const ad of fragment.querySelectorAll<HTMLElement>(AD_SELECTOR)) leaveAdSpace(ad, viewAdHeights.get(ad));
  container.replaceChildren(fragment);
}

/**
 * The view appears between the heading and the copy. A reader already past the
 * heading keeps the line they were on instead of being pushed up by its height.
 */
export function keepReadingPosition(body: HTMLElement, heading: Element | null): number {
  const view = body.ownerDocument.defaultView;
  if (!view || !heading || view.scrollY <= 0) return 0;
  const headingBottom = heading.getBoundingClientRect().bottom;
  if (headingBottom >= 0) return 0;
  const delta = body.getBoundingClientRect().top - headingBottom;
  if (delta <= 0) return 0;
  view.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior });
  return delta;
}

/**
 * A `staticOverlay` page whose copy was emitted INSIDE `#root`: the SPA draws no
 * main for it, so the first render would leave the page empty. App.tsx expects
 * the body of an overlay page after `#root`.
 *
 * The copy does not move: React gets a new `#root` above it, returned here, and
 * the served one stays as a plain wrapper. An ad iframe reloads empty as soon as
 * its node is moved, and only Chromium has a way around that (`moveBefore`).
 */
export function releaseStaticMainFromRoot(root: HTMLElement): HTMLElement | null {
  releasedPath = null;
  const main = root.querySelector<HTMLElement>(':scope > main#main-content');
  if (!main || !main.textContent?.trim()) return null;
  main.removeAttribute('id');
  main.classList.add('seo-static-content');
  // That class is laid out as a grid with its own padding, for pages emitted
  // next to #root: this copy already has its box inside and must not move.
  Object.assign(main.style, { display: 'block', maxWidth: 'none', padding: '0' });
  // The space kept for a tool these pages do not have: a blank card 38rem tall.
  for (const box of main.querySelectorAll<HTMLElement>('article + div:empty')) {
    if (box.style.height) box.remove();
  }
  // What React would have cleared around the copy, the header space first of all.
  for (const node of Array.from(root.children)) {
    if (node !== main && !node.matches(AD_SELECTOR)) node.remove();
  }
  const appRoot = root.ownerDocument.createElement('div');
  const reserve = root.ownerDocument.createElement('div');
  reserve.className = 'ft-hdr-reserve';
  reserve.setAttribute('aria-hidden', 'true');
  appRoot.append(reserve);
  root.removeAttribute('id');
  // Its box began under the header space it reserved itself: without one, only
  // the copy counts as painted, and the copy stays at the same height (CLS 0.066).
  root.style.display = 'contents';
  appRoot.id = 'root';
  root.before(appRoot);
  releasedPath = normalizePath(root.ownerDocument.location.pathname);
  return appRoot;
}

/**
 * The page `releaseStaticMainFromRoot` left the copy of: it is on screen right
 * under the header, so whatever React adds between the two pushes it down.
 */
export function isReleasedStaticPage(pathname: string): boolean {
  return releasedPath === normalizePath(pathname);
}
