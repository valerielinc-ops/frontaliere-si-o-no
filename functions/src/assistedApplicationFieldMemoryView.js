/**
 * What the portal runner noted about how each portal's controls take a value, read for the owner panel and the
 * admin extension (the same admin endpoint and sign-in: GET ?view=fieldMemory).
 *
 * The runner writes one document per portal host (scripts/assisted-application/lib/portal/field-memory.mjs):
 * `methods` (per control type, which way of filling kept the value and which did not, with counters) and
 * `failures` (host, control type, the question's label with no candidate value in it, cause, how many times, last
 * time). Server-only collection: no Firestore rule matches it, so clients are denied and only this endpoint reads it.
 *
 * Pure builder + one read, so the test feeds it plain documents.
 */

export const FIELD_MEMORY_COLLECTION = 'assisted_application_field_memory';

const MAX_HOSTS = 300;
const MAX_FAILURES = 100;
const MAX_NOTES = 200;

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const count = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Math.floor(Number(value)) : 0);
const millis = (value) => {
  if (typeof value === 'number') return value;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  return 0;
};

/**
 * @param {Array<{id?: string, data: () => object}>} docs
 * @returns {{failures: Array<{host:string, control:string, label:string, cause:string, count:number, lastAt:number}>,
 *   notes: Array<{host:string, control:string, method:string, ok:number, fail:number}>}}
 */
export function buildFieldMemoryView(docs = []) {
  const failures = [];
  const notes = [];
  for (const doc of docs) {
    const data = typeof doc?.data === 'function' ? doc.data() || {} : {};
    const host = text(data.host || doc.id, 200);
    for (const entry of Array.isArray(data.failures) ? data.failures : []) {
      failures.push({
        host,
        control: text(entry?.fp, 80),
        label: text(entry?.label, 80),
        cause: text(entry?.cause, 60),
        count: count(entry?.count),
        lastAt: millis(entry?.last),
      });
    }
    for (const entry of Array.isArray(data.methods) ? data.methods : []) {
      notes.push({
        host, control: text(entry?.fp, 80), method: text(entry?.method, 30), ok: count(entry?.ok), fail: count(entry?.fail),
      });
    }
  }
  // The work queue: most frequent first, the latest first among equals.
  failures.sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.host.localeCompare(b.host));
  notes.sort((a, b) => (b.ok + b.fail) - (a.ok + a.fail) || a.host.localeCompare(b.host));
  return { failures: failures.slice(0, MAX_FAILURES), notes: notes.slice(0, MAX_NOTES) };
}

/** GET ?view=fieldMemory → the failing-field queue and the notes. */
export async function handleFieldMemoryView(db) {
  const snapshot = await db.collection(FIELD_MEMORY_COLLECTION).limit(MAX_HOSTS).get();
  return { status: 200, body: { ok: true, ...buildFieldMemoryView(snapshot.docs || []), partial: (snapshot.docs || []).length >= MAX_HOSTS } };
}
