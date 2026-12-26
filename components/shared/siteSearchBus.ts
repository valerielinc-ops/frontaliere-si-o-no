/**
 * Lets a page open the site search that lives in the header.
 *
 * The header mounts `SiteSearch` lazily, so a request made before it exists is
 * held until it subscribes, and dropped if the person has changed page by then.
 */

const OPEN_EVENT = 'ft:open-site-search';
/** Address of the page that asked, while nobody has answered yet. */
let pendingOn: string | null = null;

export function openSiteSearch(): void {
  pendingOn = window.location.pathname;
  window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

/** Subscribe the search dialog; returns the unsubscribe function. */
export function onOpenSiteSearch(open: () => void): () => void {
  const handle = () => {
    pendingOn = null;
    open();
  };
  window.addEventListener(OPEN_EVENT, handle);
  if (pendingOn === window.location.pathname) handle();
  else pendingOn = null;
  return () => window.removeEventListener(OPEN_EVENT, handle);
}
