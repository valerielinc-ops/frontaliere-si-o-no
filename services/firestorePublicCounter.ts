/**
 * Add one view to a public counter over REST, without the SDK.
 *
 * The write is the one `setDoc(ref, { ...fields, views: increment(1) }, { merge: true })`
 * sends: `fields` through the mask, `views` as a server-side transform, both
 * creating the document when it is missing. Same security rules as the SDK.
 * It exists for the reason in firestorePublicRead.ts: a job page loaded the whole
 * Firestore client, and kept its write channel open, to add one to a number.
 *
 * Throws on a denied or failed request; the caller decides whether that matters.
 * `keepalive` lets the request finish when the reader leaves the page.
 */
import { DOCUMENTS_BASE, PROJECT_ID } from '@/services/firestorePublicRead';

export async function incrementPublicCounter(collection: string, id: string, fields: Record<string, string | Date>): Promise<void> {
  const response = await fetch(`${DOCUMENTS_BASE}:commit`, {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [{
        update: {
          name: `projects/${PROJECT_ID}/databases/(default)/documents/${collection}/${id}`,
          fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [
            key,
            value instanceof Date ? { timestampValue: value.toISOString() } : { stringValue: value },
          ])),
        },
        updateMask: { fieldPaths: Object.keys(fields) },
        updateTransforms: [{ fieldPath: 'views', increment: { integerValue: '1' } }],
      }],
    }),
  });
  if (!response.ok) throw new Error(`counter ${response.status}`);
}
