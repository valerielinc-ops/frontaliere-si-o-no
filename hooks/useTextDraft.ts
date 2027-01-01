import { useCallback, useEffect, useRef } from 'react';
import { clearTextDraft, patchTextDraft, readTextDraft, type TextDraft } from '@/services/textDrafts';

const WRITE_DELAY_MS = 300;

/**
 * Keeps `fields` in this browser while they are being written (services/textDrafts.ts) and gives back, once per
 * form, what an interrupted visit left. Written shortly after the last key and at once when the page is hidden:
 * iOS gives no other notice before it drops a page in the background.
 *
 * @param scope the form's key, null while it is not known (nothing is read or written)
 * @param fields what to keep now: a field that is empty or no longer here leaves the draft, one this form never
 *   showed stays as it was found
 * @param onRestore called once per scope with the stored fields, when there are any
 * @returns clear: the save succeeded, the draft goes now
 */
export function useTextDraft(scope: string | null, fields: TextDraft, onRestore: (stored: TextDraft) => void): { clear: () => void } {
  const latest = useRef(fields);
  latest.current = fields;
  const restore = useRef(onRestore);
  restore.current = onRestore;
  // What the storage holds of this form, field by field.
  const written = useRef<Record<string, string>>({});
  const ready = useRef<string | null>(null);
  const signature = JSON.stringify(fields);

  useEffect(() => {
    if (!scope) return;
    // What the form starts with is not something the person wrote: only a change is kept.
    written.current = entriesOf(latest.current);
    ready.current = scope;
    const stored = readTextDraft(scope);
    if (Object.keys(stored).length) restore.current(stored);
  }, [scope]);

  const flush = useCallback(() => {
    if (!scope || ready.current !== scope) return;
    const now = entriesOf(latest.current);
    const patch: TextDraft = {};
    for (const key of Object.keys(now)) if (now[key] !== written.current[key]) patch[key] = latest.current[key];
    for (const key of Object.keys(written.current)) if (!(key in now)) patch[key] = null;
    if (!Object.keys(patch).length) return;
    written.current = now;
    patchTextDraft(scope, patch);
  }, [scope]);

  useEffect(() => {
    if (!scope || ready.current !== scope) return undefined;
    // A field seen here is this form's to remove, even one restored and saved before the next write.
    for (const key of Object.keys(entriesOf(latest.current))) written.current[key] ??= '';
    const timer = window.setTimeout(flush, WRITE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [scope, signature, flush]);

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHide);
      // Leaving the form (another page of the site, a language change) keeps the last keys too.
      flush();
    };
  }, [flush]);

  const clear = useCallback(() => {
    if (!scope) return;
    clearTextDraft(scope);
    // The fields may hold the saved words until the form is emptied: they are not a change to keep.
    written.current = entriesOf(latest.current);
  }, [scope]);

  return { clear };
}

function entriesOf(fields: TextDraft): Record<string, string> {
  return Object.fromEntries(Object.entries(fields)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([key, value]) => [key, JSON.stringify(value)]));
}
