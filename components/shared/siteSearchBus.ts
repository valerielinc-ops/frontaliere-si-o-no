/**
 * Lets a page open the site search that lives in the header.
 *
 * The header mounts `SiteSearch` lazily, so a request made before it exists is
 * held until it subscribes.
 */

const OPEN_EVENT = 'ft:open-site-search';
let pending = false;

export function openSiteSearch(): void {
  pending = true;
  window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

/** Subscribe the search dialog; returns the unsubscribe function. */
export function onOpenSiteSearch(open: () => void): () => void {
  const handle = () => {
    pending = false;
    open();
  };
  window.addEventListener(OPEN_EVENT, handle);
  if (pending) handle();
  return () => window.removeEventListener(OPEN_EVENT, handle);
}
