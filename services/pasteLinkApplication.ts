import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import { getPublicConfigValue } from './firebase';
import { useLocale } from './i18n';
import { getPasteLinkApplicationPath } from './router';

/** «Incolla link»: `on` links the page and opens its endpoints; the server reads the same key. Off by default. */
export const PASTE_LINK_APPLICATION_RC_KEY = 'PASTE_LINK_APPLICATION';

/** The order the candidate comes back to after paying, from the page's own query string. */
export function readPasteLinkOrderId(search: string): string | null {
  const value = new URLSearchParams(search || '').get('assisted_application_order_id');
  return value && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
}

export type PasteLinkSwitch = 'loading' | 'on' | 'off';

/** The switch as Remote Config answers it: `loading` until it does; any other value or an error is `off`. */
export function usePasteLinkApplicationSwitch(): PasteLinkSwitch {
  const [state, setState] = useState<PasteLinkSwitch>('loading');
  useEffect(() => {
    let cancelled = false;
    try {
      Promise.resolve(getPublicConfigValue(PASTE_LINK_APPLICATION_RC_KEY))
        .then((value) => { if (!cancelled) setState(String(value ?? '').trim().toLowerCase() === 'on' ? 'on' : 'off'); })
        .catch(() => { if (!cancelled) setState('off'); });
    } catch {
      // A read that cannot even start counts as «off».
      setState('off');
    }
    return () => { cancelled = true; };
  }, []);
  return state;
}

/** True only once Remote Config says `on`; every doubt (loading, error, off) is false, so nothing links to the page. */
export function usePasteLinkApplicationEnabled(): boolean {
  return usePasteLinkApplicationSwitch() === 'on';
}

/** Where a link to the page sits: one value per surface, sent as `placement` on the GA4 click event. */
export type PasteLinkPlacement = 'concierge_page' | 'job_list' | 'offer_card' | 'footer_menu';

/** The click, through the same funnel event shape as the page itself. The module loads on click: no weight on pages that never show a link. */
export function trackPasteLinkEntryClick(placement: PasteLinkPlacement): Promise<void> {
  return import('./assistedApplicationExperiment')
    .then(({ trackAssistedApplicationEvent }) => {
      trackAssistedApplicationEvent('paste_link_entry_clicked', {
        variant: 'control', jobId: 'paste_link', companyId: 'paste_link', source: 'paste_link', placement, details: placement,
      });
    })
    .catch(() => { /* telemetry never blocks the candidate */ });
}

/**
 * What a link to the page needs once the switch is `on`: the path in the current language and a click handler that
 * records the click before a plain navigation (at most 400 ms; modified clicks open as usual). Call it only from a
 * component that is rendered after `usePasteLinkApplicationEnabled()` is true: with the switch off nothing here runs
 * (no locale read, no path).
 */
export function usePasteLinkEntry(placement: PasteLinkPlacement) {
  const [locale] = useLocale();
  const href = getPasteLinkApplicationPath(locale);
  const onClick = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    const tracked = trackPasteLinkEntryClick(placement);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void Promise.race([tracked, new Promise<void>((resolve) => { setTimeout(resolve, 400); })])
      .then(() => { window.location.assign(href); });
  }, [placement, href]);
  return { href, onClick };
}

const PENDING_LINK_KEY = 'paste_link_pending';
const PENDING_LINK_MAX = 500;

function storage(): Storage | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

/** Keep the pasted link while the candidate signs in (the sign-in may leave the page and come back). */
export function savePendingPasteLink(link: string): void {
  const value = String(link || '').trim().slice(0, PENDING_LINK_MAX);
  try { if (value) storage()?.setItem(PENDING_LINK_KEY, value); } catch { /* private mode: the link is pasted again */ }
}

/** The link kept before the sign-in, or an empty string. */
export function readPendingPasteLink(): string {
  try { return String(storage()?.getItem(PENDING_LINK_KEY) || '').trim().slice(0, PENDING_LINK_MAX); } catch { return ''; }
}

/** Forget it once its preview has an answer. */
export function clearPendingPasteLink(): void {
  try { storage()?.removeItem(PENDING_LINK_KEY); } catch { /* nothing to forget */ }
}
