/**
 * Keeps the shard's static article recoverable after the CLS handoff has eaten it.
 *
 * `index.tsx` moves `<main class="seo-static-content">` INSIDE `#root` before
 * `createRoot().render()`, so React replaces it in place instead of collapsing
 * ~800px of external content (issue #886/#855). That is the right trade for a
 * page the SPA can actually render — and it is exactly why an article the
 * bundle does not know ends up destroyed rather than merely hidden: measured in
 * Chromium on 2026-08-04, after hydration `document.querySelector('main.seo-static-content')`
 * on /articoli-frontaliere/poste-italiane-consulenti-finanziari-varese/ returns
 * null and the only h1 left on the page is "Guida Frontaliere".
 *
 * So before the move, article pages stash a detached clone here. Nothing about
 * the handoff changes for the pages it was built for; the clone simply gives
 * the runtime resolver something to put back when it turns out the SPA cannot
 * render this article after all.
 *
 * THE STASH BELONGS TO ONE URL, and every accessor here enforces that.
 * There is exactly one stash per document and it survives client-side
 * navigation, so without the check it answers for pages it knows nothing
 * about. Measured in production 2026-08-09: a visitor who landed on
 * /articoli-frontaliere/bollettino-frontaliere-2026-08-09/ and then moved to an
 * article the bundle did not know got the BOLLETTINO's body published under the
 * other article's id — correct title and excerpt from the corpus index, the
 * daily brief underneath ("Buongiorno, è domenica 9 agosto 2026…"). Both
 * consumers meant "the static article OF THE PAGE I AM ON"; nothing made them
 * say so, so both were wrong on the same navigation.
 */

let stashed: HTMLElement | null = null;
let originalStaticArticle: HTMLElement | null = null;
/** The path `stashed` was taken from. `null` only while nothing is stashed. */
let stashedPath: string | null = null;
/** Set only when the served document supplied one matching canonical before hydration. */
let stashedPublishedLocale: string | null = null;

/** Trailing slash, query and hash carry no article identity. */
export function normalizeArticlePath(path: string): string {
  const bare = String(path || '').split('?')[0].split('#')[0];
  return bare.length > 1 && bare.endsWith('/') ? bare.slice(0, -1) : bare;
}

function currentPath(): string {
  return typeof window !== 'undefined' && window.location
    ? normalizeArticlePath(window.location.pathname)
    : '';
}

export function publishedArticleDocumentLocale(doc: Document, expected: URL): string | null {
  const canonicals = Array.from(doc.head.querySelectorAll<HTMLLinkElement>('link[rel]'))
    .filter((link) => link.rel.toLowerCase().split(/\s+/).includes('canonical'));
  const href = canonicals[0]?.getAttribute('href');
  if (canonicals.length !== 1 || !href) return null;
  try {
    const baseHref = doc.querySelector('base[href]')?.getAttribute('href');
    const canonical = new URL(href, baseHref ? new URL(baseHref, expected) : expected);
    return canonical.origin === expected.origin && !canonical.search && !canonical.hash
      && normalizeArticlePath(canonical.pathname) === normalizeArticlePath(expected.pathname)
      ? doc.documentElement.lang || null
      : null;
  } catch {
    return null;
  }
}

function readPublishedLocale(expectedPath: string): string | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  try {
    const expected = new URL(expectedPath, window.location.origin);
    return expected.origin === window.location.origin ? publishedArticleDocumentLocale(document, expected) : null;
  } catch {
    return null;
  }
}

/**
 * Called by the entry, immediately before the fallback is moved into `#root`.
 *
 * `path` defaults to the document's own URL, which is the only page whose HTML
 * the shard can have served — the parameter exists so callers can be explicit
 * and so tests can stage a stash without touching `location`.
 */
export function stashStaticArticleFallback(fallback: HTMLElement, path?: string): void {
  const clone = fallback.cloneNode(true) as HTMLElement;
  clone.style.removeProperty('display');
  stashed = clone;
  originalStaticArticle = fallback;
  stashedPath = normalizeArticlePath(path ?? currentPath());
  stashedPublishedLocale = readPublishedLocale(stashedPath);
}

/** The original snapshot, with article identity established by the served head. */
export function publishedStaticArticleFallback(
  expectedPath: string,
  locale: string,
  owner: HTMLElement,
): HTMLElement | null {
  return (owner === originalStaticArticle || owner === stashed)
    && stashedPath === normalizeArticlePath(expectedPath) && stashedPublishedLocale === locale
    ? stashed
    : null;
}

/** The path the stashed article was served at, for callers that must compare. */
export function staticArticleFallbackPath(): string | null {
  return stashedPath;
}

/**
 * The static article element for `expectedPath` (default: the current URL),
 * wherever it currently is: still in the document if the handoff left it alone,
 * otherwise the stashed clone. `null` when this page never had one — a
 * client-side arrival, or a URL with no shard page — AND null when what we hold
 * came from a different URL, which is the only answer that cannot mislead.
 */
export function staticArticleFallback(expectedPath?: string): HTMLElement | null {
  const want = normalizeArticlePath(expectedPath ?? currentPath());
  // Applies to the live node too: it is the landing document's static content,
  // so a client-side navigation leaves it describing the page we came FROM.
  if (stashedPath !== null && stashedPath !== want) return null;
  if (typeof document !== 'undefined') {
    const root = document.getElementById('root');
    const live = document.querySelector<HTMLElement>('main.seo-static-content');
    // A live node still INSIDE #root is on borrowed time — React owns that
    // subtree and will drop it on the next render. Only a node outside it can
    // be relied on, and the stash covers the rest.
    if (live && !root?.contains(live)) return live;
  }
  return stashed;
}

/** True when there is a correct article to fall back to FOR THIS PAGE. */
export function hasStaticArticleFallback(expectedPath?: string): boolean {
  return !!staticArticleFallback(expectedPath)?.querySelector('article.ft-blog-article');
}

/**
 * True while the static article OF THIS PAGE is in the document, outside `#root`.
 *
 * Narrower than {@link hasStaticArticleFallback}, which is also satisfied by the
 * detached clone. "There is something to restore" and "it is on the page right
 * now" are different questions: a caller that keeps the SPA view back until its
 * article is ready needs the second, or a visitor who returns to the landing URL
 * with the back button — live node long removed, clone still stashed — would
 * look at an empty page instead of the loading state.
 */
export function isStaticArticleFallbackInDocument(expectedPath?: string): boolean {
  if (typeof document === 'undefined') return false;
  const el = staticArticleFallback(expectedPath);
  if (!el?.isConnected || !el.querySelector('article.ft-blog-article')) return false;
  return !document.getElementById('root')?.contains(el);
}

/**
 * Put the static article back on screen, outside `#root` where the SPA's
 * overlay mode expects it. Idempotent; `false` means there was nothing to
 * restore and the caller must NOT switch to overlay mode — that would leave a
 * blank page, which is worse than anything this module exists to prevent.
 */
export function restoreStaticArticleFallback(expectedPath?: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const el = staticArticleFallback(expectedPath);
  if (!el?.querySelector('article.ft-blog-article')) return false;
  el.style.removeProperty('display');
  if (!document.body.contains(el) || document.getElementById('root')?.contains(el)) {
    // The overlay footer is portalled into this sibling and must stay below
    // the article, including when React has already replaced the live node.
    const footer = document.getElementById('footer-root');
    document.body.insertBefore(el, footer?.parentElement === document.body ? footer : null);
  }
  return true;
}

/** Test seam. */
export function __resetStaticArticleFallback(): void {
  stashed = null;
  originalStaticArticle = null;
  stashedPath = null;
  stashedPublishedLocale = null;
}
