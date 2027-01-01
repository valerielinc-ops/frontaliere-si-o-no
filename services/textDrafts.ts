/**
 * What a person is writing in a long field, kept in this browser until it is saved.
 *
 * A reload, a closed tab, an expired link, a language change or iOS dropping a page in the background
 * must not cost them their words. One entry per form (`textDraftScope`), with an end: it goes when the
 * save succeeds, or after DRAFT_TTL_MS. Never used for files, `localOnly` documents, payment data or
 * answers the server marks as sensitive: the caller keeps those in memory only.
 */

const PREFIX = 'ft_text_draft:';
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type TextDraft = Record<string, unknown>;
type Stored = { v: 1; at: number; fields: TextDraft };

// Storage blocked or full: the words survive a remount (a language change) at least.
const memory = new Map<string, Stored>();

/** Short and not reversible: an order id or a signed link never rests in the storage key. */
function digest(text: string): string {
  let high = 0xdeadbeef;
  let low = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  return (4294967296 * (2097151 & low) + (high >>> 0)).toString(36);
}

/** The key of one form: its kind, and whatever tells one person's form from another's (never stored as it is). */
export function textDraftScope(kind: string, ...parts: Array<string | number | null | undefined>): string {
  const known = parts.filter((part) => part !== null && part !== undefined && String(part) !== '').map(String);
  return known.length ? `${kind}:${digest(known.join(' '))}` : kind;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function parse(raw: string | null, nowMs: number): Stored | null {
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as Stored;
    const valid = stored?.v === 1 && stored.fields && typeof stored.fields === 'object' && !Array.isArray(stored.fields)
      && Number.isFinite(stored.at) && nowMs - stored.at < DRAFT_TTL_MS && stored.at - nowMs < DRAFT_TTL_MS;
    return valid ? stored : null;
  } catch {
    return null;
  }
}

/** Remove the drafts nobody came back for. Called on every write: a browser never holds an expired one for long. */
function prune(store: Storage, nowMs: number): void {
  for (let index = store.length - 1; index >= 0; index -= 1) {
    const key = store.key(index);
    if (key?.startsWith(PREFIX) && !parse(store.getItem(key), nowMs)) store.removeItem(key);
  }
}

export function readTextDraft(scope: string, nowMs = Date.now()): TextDraft {
  const store = storage();
  try {
    const stored = parse(store?.getItem(PREFIX + scope) ?? null, nowMs);
    if (stored) return stored.fields;
  } catch {
    // Reading refused: what this page remembers is all there is.
  }
  const remembered = memory.get(scope);
  return remembered && nowMs - remembered.at < DRAFT_TTL_MS ? remembered.fields : {};
}

/**
 * Change some fields of a draft and leave the others as another tab wrote them. `null`, `undefined` and ''
 * remove a field; a draft with no field left is removed.
 * @returns false when only this page holds the text (storage blocked or full)
 */
export function patchTextDraft(scope: string, patch: TextDraft, nowMs = Date.now()): boolean {
  const fields = { ...readTextDraft(scope, nowMs) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '') delete fields[key];
    else fields[key] = value;
  }
  const store = storage();
  const empty = Object.keys(fields).length === 0;
  const next: Stored = { v: 1, at: nowMs, fields };
  // Only what the storage refuses is remembered here: a draft another tab saved and removed must not come back.
  memory.delete(scope);
  try {
    if (store) {
      if (empty) store.removeItem(PREFIX + scope);
      else store.setItem(PREFIX + scope, JSON.stringify(next));
      prune(store, nowMs);
      return true;
    }
  } catch {
    // Full or blocked: below.
  }
  if (!empty) memory.set(scope, next);
  return empty;
}

export function clearTextDraft(scope: string): void {
  memory.delete(scope);
  try {
    storage()?.removeItem(PREFIX + scope);
  } catch {
    // Nothing was stored either.
  }
}

/** Every draft of this browser: an explicit logout leaves no one's words behind. */
export function clearAllTextDrafts(): void {
  memory.clear();
  try {
    const store = storage();
    if (!store) return;
    for (let index = store.length - 1; index >= 0; index -= 1) {
      const key = store.key(index);
      if (key?.startsWith(PREFIX)) store.removeItem(key);
    }
  } catch {
    // Nothing was stored either.
  }
}
