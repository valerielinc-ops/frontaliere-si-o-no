import { useEffect, useState } from 'react';
import { getPublicConfigValue } from './firebase';

/** «Incolla link»: `on` links the page and opens its endpoints; the server reads the same key. Off by default. */
export const PASTE_LINK_APPLICATION_RC_KEY = 'PASTE_LINK_APPLICATION';

/** The order the candidate comes back to after paying, from the page's own query string. */
export function readPasteLinkOrderId(search: string): string | null {
  const value = new URLSearchParams(search || '').get('assisted_application_order_id');
  return value && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
}

/** True only once Remote Config says `on`; every doubt (loading, error, off) is false, so nothing links to the page. */
export function usePasteLinkApplicationEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getPublicConfigValue(PASTE_LINK_APPLICATION_RC_KEY)
      .then((value) => { if (!cancelled) setEnabled(String(value ?? '').trim().toLowerCase() === 'on'); })
      .catch(() => { if (!cancelled) setEnabled(false); });
    return () => { cancelled = true; };
  }, []);
  return enabled;
}
