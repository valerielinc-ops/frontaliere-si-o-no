/**
 * What the build writes at the top of a job hub: the short answer («In Ticino
 * ci sono 1'320 offerte…») and, on a town page, the H1 and the description with
 * the fields that have the most jobs there. The app replaces the static page, so
 * without this the reader, and a crawler that runs the app, would lose them.
 *
 * Read when this module loads, not at the first render: index.tsx loads
 * JobBoard before React clears the static page, and on a town page the first
 * render finds it already gone.
 */
export interface StaticHubHead {
  /** Path of the page they were served on, with a trailing slash. */
  path: string;
  heading: string;
  description: string;
}

function readLanding(): { path: string; html: string; head: StaticHubHead | null } | null {
  if (typeof document === 'undefined') return null;
  const main = document.querySelector('main.seo-static-content');
  if (!main) return null;
  const heading = main.querySelector('h1')?.textContent?.trim();
  const description = main.querySelector('[data-hub-lede]')?.textContent?.trim();
  return {
    path: window.location.pathname,
    html: main.querySelector('[data-hub-answer]')?.innerHTML ?? '',
    head: heading && description
      ? { path: window.location.pathname.replace(/\/?$/, '/'), heading, description }
      : null,
  };
}

const landing = readLanding();

/** HTML of the answer of the page the visit started on, or '' on any other address. */
export function staticHubAnswer(): string {
  return landing?.path === window.location.pathname ? landing.html : '';
}

/** H1 and description of the town page the visit started on, if it did on one; the caller checks the `path`. */
export function staticHubHead(): StaticHubHead | null {
  return landing?.head ?? null;
}
