/**
 * What we sent to an employer for an order, kept on the order (`outboundMail`,
 * the last few): the Message-IDs of those mails, the recipient and the subject.
 * On the candidate's own address the employer's reply is tied back to its order
 * from these (assistedApplicationInboundMatch.js, road a). Message-IDs, an
 * address of the employer and a subject: nothing of the candidate's own.
 * Deleted with the order's other data at retention.
 */

import { ASSISTED_APPLICATIONS_COLLECTION } from './assistedApplicationConstants.js';
import { normalizeMessageId } from './assistedApplicationInboundMatch.js';

const KEEP = 12;

/**
 * @param {{messageIds?:string[], to?:string, subject?:string, at?:number}} entry
 * @returns {Promise<boolean>} whether the entry is on the order (best effort: never throws)
 */
export async function recordOutboundMail(db, orderId, entry) {
  const messageIds = [...new Set((entry?.messageIds || []).map(normalizeMessageId).filter(Boolean))];
  const to = String(entry?.to || '').trim().toLowerCase().slice(0, 320);
  if (!orderId || (!messageIds.length && !to)) return false;
  const item = { messageIds, to, subject: String(entry?.subject || '').slice(0, 300), at: Number(entry?.at) || Date.now() };
  try {
    const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId));
    await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(ref)).data() || {};
      const list = Array.isArray(current.outboundMail) ? current.outboundMail : [];
      // A replayed event keeps one entry.
      if (list.some((known) => known?.at === item.at && known?.to === item.to && known?.subject === item.subject)) return;
      transaction.set(ref, { outboundMail: [...list, item].slice(-KEEP) }, { merge: true });
    });
    return true;
  } catch (error) {
    console.warn('[assistedApplicationOutboundMail] not recorded', orderId, error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** The facts of `order.outboundMail` the matcher reads. */
export function outboundFacts(order) {
  const list = Array.isArray(order?.outboundMail) ? order.outboundMail : [];
  return {
    outboundIds: list.flatMap((item) => (Array.isArray(item?.messageIds) ? item.messageIds : [])).map(normalizeMessageId).filter(Boolean),
    outbound: list.map((item) => ({ to: item?.to || '', subject: item?.subject || '' })),
  };
}
