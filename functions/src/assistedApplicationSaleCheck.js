/**
 * «Is this ad still open?», asked before an assisted application is sold (owner decision 2026-12-31: a closed ad
 * is not sold). Candidates had paid for ads the employer had already taken down, and the application could never leave.
 *
 * The proof is the one that ends an application after the payment: the posting's own word
 * (assistedApplicationLiveness.js postingSaysClosed, assistedApplicationEmployerWithdrawal.js), that is HTTP 404/410,
 * the page's own closure statement or error address, the ATS's own answer. An empty page, an anti-bot page, a
 * 403/429, a network error, our dataset without the job, or no answer within SALE_POSTING_LOOK_MS prove nothing:
 * the sale goes on as before. A wrong «closed» costs a sale and a right one saves a refund request, so any doubt sells.
 *
 * Every way to a payment form asks here: the checkout (board, pasted link, candidate proposal), the card
 * registration of «paga dopo», the resume of an unpaid order. The spontaneous checkout reads its channel instead.
 */
import { isExternalPostingId } from './lib/externalPostingId.js';
import { lookWithin } from './lib/lookWithin.js';
import { checkPostingLiveness, postingSaysClosed, resolvePostingAddressOf } from './assistedApplicationLiveness.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';

/** Remote Config switch, on by default: only an explicit `off`, `false` or `0` stops the check, without a deploy. */
export const SALE_POSTING_CHECK_RC_KEY = 'ASSISTED_APPLICATION_SALE_POSTING_CHECK';
/** The most a candidate waits for the ad's page. The callers start the look next to their other reads. */
export const SALE_POSTING_LOOK_MS = 3_500;
const SWITCHED_OFF = new Set(['off', 'false', '0']);

async function isSalePostingCheckEnabled(read) {
  try {
    return !SWITCHED_OFF.has(String(await read(SALE_POSTING_CHECK_RC_KEY) ?? '').trim().toLowerCase());
  } catch {
    return true;
  }
}

async function closureCodeOf(order, { fetchImpl, resolve }) {
  const codeAt = async (postingUrl) => {
    const liveness = await checkPostingLiveness({ order, posting: { postingUrl }, fetchImpl, resolve, readDataset: false });
    return postingSaysClosed(liveness) ? liveness.page.code : '';
  };
  const code = await codeAt(order.jobUrl);
  // A pasted link has no other address.
  if (!code || isExternalPostingId(order.jobId)) return code;
  // The page that sells can be older than the ad's address: an address we no longer publish proves nothing.
  const published = await resolvePostingAddressOf(null, order, { fetchImpl, resolve });
  return published === order.jobUrl ? code : codeAt(published);
}

/**
 * The ad says it is closed, read now. Never rejects, never outlasts `lookMs`: false is also «not known».
 * @param {{jobId?:string, jobUrl?:string}} order
 * @param {{entry:string, readSwitch?:Function, fetchImpl?:Function, resolve?:Function, lookMs?:number}} options
 *   `entry`: which way to the payment asked, for the log line that counts the sales not made
 * @returns {Promise<boolean>}
 */
export async function postingClosedForSale(order, {
  entry, readSwitch = getRemoteConfigValue, fetchImpl = fetch, resolve, lookMs = SALE_POSTING_LOOK_MS,
} = {}) {
  if (!order?.jobUrl) return false;
  const code = await lookWithin(
    async () => await isSalePostingCheckEnabled(readSwitch) && closureCodeOf(order, { fetchImpl, resolve }),
    lookMs,
  );
  if (!code) return false;
  // Counted from the log: which entry and which proof, never the order, the ad or the candidate.
  console.log(`[assistedApplicationSale] not sold, posting closed entry=${entry} code=${code}`);
  return true;
}
