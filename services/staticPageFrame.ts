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
}

type CapturedParts = Pick<StaticPageFrame, 'heading' | 'view' | 'body'>;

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
const AD_SELECTOR = '.google-auto-placed, ins.adsbygoogle';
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
  };
}

let current: StaticPageFrame | null = null;

/**
 * Read the frame of the served page. The nodes stay where they are painted
 * until App.tsx mounts them; only their ad containers are released here, while
 * their height can still be measured.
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
  // `view` is replaced as a whole in a moment: keep its geometry until then.
  // Heading and copy stay for good, where an empty box would be a hole.
  parts.view?.nodes.forEach((node) => releaseStaticAds(node, true));
  for (const kept of [parts.heading, parts.body]) kept?.nodes.forEach((node) => releaseStaticAds(node, false));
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

export function resetStaticPageFrame(): void {
  current = null;
}

/**
 * Drop ad containers from nodes about to be re-attached. Re-attaching an ad
 * iframe reloads it, and an unfilled `<ins>` would take the request of the
 * unit the React view mounts. The takeover has always destroyed these units:
 * the page's ads are the ones Auto Ads and the React view place afterwards.
 */
function releaseStaticAds(node: Node, keepSpace: boolean): void {
  if (!isElement(node)) return;
  for (const ad of Array.from(node.querySelectorAll<HTMLElement>(AD_SELECTOR))) {
    const height = keepSpace ? ad.offsetHeight : 0;
    if (height > 0) {
      const reserve = node.ownerDocument.createElement('div');
      reserve.setAttribute('aria-hidden', 'true');
      reserve.style.minHeight = `${height}px`;
      ad.replaceWith(reserve);
    } else {
      ad.remove();
    }
  }
}

/** Move the captured nodes into a container React renders empty. */
export function mountStaticPagePart(container: HTMLElement, staticPart: StaticPagePart): void {
  container.replaceChildren(...staticPart.nodes);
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
 * main for it, so the first render would leave the page empty. Move the static
 * main next to `#root`, where App.tsx expects the body of an overlay page.
 */
export function releaseStaticMainFromRoot(root: HTMLElement): HTMLElement | null {
  const main = root.querySelector<HTMLElement>(':scope > main#main-content');
  if (!main || !main.textContent?.trim()) return null;
  main.removeAttribute('id');
  main.classList.add('seo-static-content');
  const reserve = root.ownerDocument.createElement('div');
  reserve.className = 'ft-hdr-reserve';
  reserve.setAttribute('aria-hidden', 'true');
  root.prepend(reserve);
  root.after(main);
  return main;
}
