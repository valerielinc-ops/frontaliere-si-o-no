/**
 * The build emits more static pages than `parsePath()` has patterns for. An URL
 * it does not recognise used to be a missing page by definition, so the app
 * replaced a complete, indexable page (H1, copy, canonical) with the not-found
 * view and then with the calculator.
 *
 * The document itself says whether the server had that page: its canonical is
 * the URL on screen and its `<main>` has an H1. The 404 bridge and the home
 * shell declare another canonical, so a missing page stays missing.
 */
const normalize = (path: string): string => (path.endsWith('/') ? path : `${path}/`);

export function readServedStaticPath(doc: Document, location: Pick<Location, 'pathname' | 'origin'>): string | null {
  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href');
  const h1 = doc.querySelector('main.seo-static-content h1, main.cluster-seo-prose h1, #root > main h1');
  if (!canonical || !h1?.textContent?.trim()) return null;
  try {
    const path = normalize(new URL(canonical, location.origin).pathname);
    return path === normalize(location.pathname) ? path : null;
  } catch {
    return null;
  }
}

/**
 * Read once, when the router is first loaded: later on the canonical and the
 * body belong to the app, not to the served document.
 */
let servedPath = typeof document === 'undefined' || typeof window === 'undefined'
  ? null
  : readServedStaticPath(document, window.location);

/** Whether the document was served as the static page of this very URL. */
export function isServedStaticPage(pathname: string): boolean {
  return servedPath !== null && normalize(pathname) === servedPath;
}

/** Test seam: re-read the document as a fresh page load would. */
export function rereadServedStaticPage(): void {
  servedPath = readServedStaticPath(document, window.location);
}
