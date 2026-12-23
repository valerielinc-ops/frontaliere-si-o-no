/**
 * The short answer the build writes at the top of a job hub («In Ticino ci sono
 * 1'320 offerte…»). The app replaces the static page, so without this the
 * reader, and a crawler that runs the app, would lose it.
 */
let landing: { path: string; html: string } | null | undefined;

/** HTML of the answer of the page the visit started on, or '' on any other address. */
export function staticHubAnswer(): string {
  if (typeof document === 'undefined') return '';
  if (landing === undefined) {
    const node = document.querySelector('main.seo-static-content [data-hub-answer]');
    landing = node ? { path: window.location.pathname, html: node.innerHTML } : null;
  }
  return landing?.path === window.location.pathname ? landing.html : '';
}
