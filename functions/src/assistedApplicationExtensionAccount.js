/**
 * Portal accounts of an order Valerie completes with the fill extension.
 *
 * Some portals (SuccessFactors: Hirslanden, Coop, ...) ask to create an
 * account before the application, behind a visible CAPTCHA the robot cannot
 * pass. Valerie solves it in her browser, but two things stay out of her hands:
 * the password of the new account, and the e-mail the portal then sends to the
 * order's alias (a link or a one-time code). Both go through the same store the
 * robot uses (`automation/accounts`, or the candidate's deposit):
 *
 *   automationPortalAccount          → the alias + a random password stored
 *                                       encrypted as a `pending` account BEFORE
 *                                       the form is filled. The inbound handler
 *                                       keeps the portal's mail from the
 *                                       candidate only when such an account
 *                                       waits for it (assistedApplicationInbound.js).
 *   automationAccountVerification    → the link or code of that e-mail, once it
 *                                       arrived, for the extension to open/type.
 *   automationPortalAccountVerified  → the portal accepted it: the account is
 *                                       verified (a later run signs in).
 *
 * The password is only ever returned to the verified owner, to be typed by the
 * extension into the portal's own form; it is never logged.
 */
import { randomBytes } from 'node:crypto';
import { decryptJson, encryptJson, runKeyFrom } from './lib/evidenceCrypto.js';
import { aliasLocalPart } from './assistedApplicationAlias.js';
import { orderUsesCandidateDeposit, portalAccountsRefFor } from './assistedApplicationPortalDeposit.js';
import { portalAccountHostKey } from './lib/applicationExistsReconciliation.js';
import { exactPortalVerificationUrl } from './assistedApplicationPortalSites.js';
import { ASSISTED_APPLICATIONS_COLLECTION } from './assistedApplicationConstants.js';

export class ExtensionAccountError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,198}[a-z0-9])?$/;

/** The portal host the extension reports (its page's hostname), or a typed error. */
export function portalHostOf(value) {
  const host = String(value || '').trim().toLowerCase();
  if (!HOST_RE.test(host) || !host.includes('.')) throw new ExtensionAccountError('invalid_host', 400);
  return host;
}

/**
 * 16 characters: the shortest limit among the portals seen (SuccessFactors
 * refuses more than 18) with one of each class the usual policies ask for.
 */
export function newExtensionPortalPassword(bytes = randomBytes(24)) {
  const core = bytes.toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
  if (core.length < 12) throw new ExtensionAccountError('password_entropy', 500);
  return `${core}Aa7!`;
}

async function loadAccounts(db, orderId, transaction = null) {
  const read = (ref) => transaction ? transaction.get(ref) : ref.get();
  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId));
  const order = (await read(orderRef)).data() || {};
  const ref = await portalAccountsRefFor({ db, orderId, order });
  const accounts = (await read(ref)).data() || {};
  return { order, ref, accounts, orderRef };
}

const entriesOfHost = (accounts, host) => Object.entries(accounts || {})
  .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value) && String(value.host || '').toLowerCase() === host);

async function readKey(runKey) {
  const rawKey = runKey ? await runKey() : '';
  if (!rawKey) throw new ExtensionAccountError('run_key_missing', 500);
  return runKeyFrom(rawKey);
}

/**
 * The account Valerie types into the portal's registration or sign-in form.
 * Idempotent: the same call again returns the same credential, so a reload of
 * the portal tab never creates a second password.
 * @returns {Promise<{host:string,email:string,password:string,status:string,created:boolean,createdAt:number|null,verifiedAt:number|null}>}
 */
export async function prepareExtensionAccount({ db, orderId, host: rawHost, runKey, nowMs = Date.now() }) {
  const host = portalHostOf(rawHost);
  const key = await readKey(runKey);
  // Concurrent queues can load the same order. Firestore retries the losing
  // transaction against the committed account before returning its credentials.
  return db.runTransaction(async (transaction) => {
    const { order, ref, accounts } = await loadAccounts(db, orderId, transaction);
    const matches = entriesOfHost(accounts, host);
    // Two records for one host: the inbound handler binds nothing to it (currentPendingPortalAccount).
    if (matches.length > 1) throw new ExtensionAccountError('ambiguous_account', 409);
    const [entryKey, entry] = matches[0] || [];
    if (entry && entry.status !== 'discarded') {
      if (!entry.passwordEnc) throw new ExtensionAccountError('account_exists_unknown_password', 409);
      const { password } = decryptJson(entry.passwordEnc, key);
      return {
        host, email: String(entry.email || ''), password, status: String(entry.status || ''), created: false,
        createdAt: Number(entry.createdAt) || null, verifiedAt: Number(entry.verifiedAt) || null,
      };
    }
    const email = String(order.candidateAlias?.address || '').trim().toLowerCase();
    if (!aliasLocalPart(email)) throw new ExtensionAccountError('no_alias', 409);
    const password = newExtensionPortalPassword();
    transaction.set(ref, {
      [entryKey || portalAccountHostKey(host)]: {
        host,
        email,
        passwordEnc: encryptJson({ password }, key),
        status: 'pending',
        createdAt: nowMs,
        verifiedAt: null,
        lastSignInAt: null,
        createdVia: 'owner_extension',
        ...(orderUsesCandidateDeposit(order) ? { operationOrderId: String(orderId), operationAt: nowMs } : {}),
      },
    }, { merge: true });
    return { host, email, password, status: 'pending', created: true, createdAt: nowMs, verifiedAt: null };
  });
}

/**
 * What the portal's e-mail to the alias holds for the pending account of this
 * host: the newest verification message the inbound handler bound to it, as a
 * link (exact host of the account) or a one-time code.
 * @returns {Promise<{known:boolean, verified:boolean, url:string, code:string, messageId:string, receivedAt:number|null, createdAt:number|null}>}
 */
export async function accountVerificationFor({ db, orderId, host: rawHost }) {
  const host = portalHostOf(rawHost);
  const { accounts, orderRef } = await loadAccounts(db, orderId);
  const matches = entriesOfHost(accounts, host);
  const entry = matches.length === 1 ? matches[0][1] : null;
  const none = { known: Boolean(entry && entry.status !== 'discarded' && entry.passwordEnc), verified: false, url: '', code: '', messageId: '', receivedAt: null, createdAt: Number(entry?.createdAt) || null };
  if (!entry || entry.status === 'discarded') return none;
  if (entry.verifiedAt != null) return { ...none, verified: true };
  const since = Number(entry.createdAt) || 0;
  const millis = (value) => (typeof value?.toMillis === 'function' ? value.toMillis() : Number(value) || 0);
  const inbox = await orderRef.collection('inbox').get();
  const newest = inbox.docs
    .map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
    .filter((item) => item.category === 'verification' && millis(item.receivedAt) >= since
      && String(item.portalVerificationHost || '').toLowerCase() === host)
    .map((item) => ({
      id: item.id,
      receivedAt: millis(item.receivedAt),
      url: exactPortalVerificationUrl(String(item.verificationUrl || ''), host),
      code: /^[\x21-\x7e]{3,32}$/.test(String(item.verificationCode || '')) ? String(item.verificationCode) : '',
    }))
    .filter((item) => item.url || item.code)
    .sort((a, b) => b.receivedAt - a.receivedAt)[0];
  return newest ? { ...none, url: newest.url, code: newest.code, messageId: newest.id, receivedAt: newest.receivedAt } : none;
}

/**
 * The portal accepted the verification (the link opened, the code typed): the
 * account is verified, as the robot's own run records it (account.mjs mark()).
 * @returns {Promise<{ok:true, verifiedAt:number}>}
 */
export async function markExtensionAccountVerified({ db, orderId, host: rawHost, nowMs = Date.now() }) {
  const host = portalHostOf(rawHost);
  return db.runTransaction(async (transaction) => {
    const { ref, accounts } = await loadAccounts(db, orderId, transaction);
    const matches = entriesOfHost(accounts, host);
    if (matches.length !== 1) throw new ExtensionAccountError('no_account', 404);
    const [entryKey, entry] = matches[0];
    if (!entry.passwordEnc || entry.status === 'discarded') throw new ExtensionAccountError('no_account', 404);
    if (entry.verifiedAt != null) return { ok: true, verifiedAt: Number(entry.verifiedAt) };
    transaction.set(ref, {
      [entryKey]: {
        status: 'created',
        verifiedAt: nowMs,
        lastGoodPasswordEnc: entry.passwordEnc,
        lastGoodAt: nowMs,
      },
    }, { merge: true });
    return { ok: true, verifiedAt: nowMs };
  });
}
