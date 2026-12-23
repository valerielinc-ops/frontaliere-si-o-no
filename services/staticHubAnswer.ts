/**
 * The short answer the build writes at the top of a job hub («In Ticino ci sono
 * 1'320 offerte…»). The app replaces the static page, so without this the
 * reader, and a crawler that runs the app, would lose it.
 *
 * Read when this module loads, not at the first render: index.tsx loads
 * JobBoard before React clears the static page, and on a town page the first
 * render finds it already gone.
 */
function readLanding(): { path: string; html: string } | null {
  if (typeof document === 'undefined') return null;
  const node = document.querySelector('main.seo-static-content [data-hub-answer]');
  return node ? { path: window.location.pathname, html: node.innerHTML } : null;
}

const landing = readLanding();

/** HTML of the answer of the page the visit started on, or '' on any other address. */
export function staticHubAnswer(): string {
  return landing && landing.path === window.location.pathname ? landing.html : '';
}
