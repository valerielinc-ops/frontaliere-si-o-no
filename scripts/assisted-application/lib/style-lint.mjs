import { ASSISTED_APPLICATIONS_COLLECTION } from '../../../functions/src/assistedApplicationConstants.js';

const MAX_PREVIOUS_ORDERS = 8;
const MAX_PREVIOUS_CHARS = 8000;

/**
 * The letters and e-mail bodies of the same candidate's earlier applications, to look for sentences repeated
 * between them (assistedApplicationStyleLint.js). Read only for the comparison in memory, never stored or
 * logged. Fail-open: any error means "no earlier texts" and the check goes on without them.
 */
export async function previousApplicationTexts({ db, order, orderId, limit = MAX_PREVIOUS_ORDERS }) {
  if (!db || !order?.userId) return [];
  try {
    const snapshot = await db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('userId', '==', order.userId).limit(limit + 1).get();
    const texts = await Promise.all((snapshot.docs || [])
      .filter((doc) => doc.id !== orderId)
      .filter((doc) => !doc.data()?.retentionPurgingAt && !doc.data()?.retentionPurgedAt && !doc.data()?.retentionPayloadPurgedAt)
      .slice(0, limit)
      .map(async (doc) => {
        const draft = (await doc.ref.collection('ai_drafts').doc('current').get()).data();
        return [draft?.coverLetter?.text, draft?.applicationEmail?.body]
          .map((text) => String(text || '').slice(0, MAX_PREVIOUS_CHARS)).filter(Boolean);
      }));
    return texts.flat();
  } catch {
    return [];
  }
}
