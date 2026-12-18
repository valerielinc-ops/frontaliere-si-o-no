/**
 * Where the people of «Chi contattare in azienda» live: `{order}/automation/contacts`, next to the order's other
 * private documents, so the order's retention purge removes them with it (assistedApplicationRetention.js).
 * The opposition list is a separate server-only collection keyed by a hash of name and company.
 *
 * Nothing here logs a name or a message.
 */
import { contactView, contactsMode, exclusionKey } from './applicationContactsCore.js';

export const CONTACTS_DOC_ID = 'contacts';
export const CONTACTS_EXCLUSIONS_COLLECTION = 'application_contacts_exclusions';
/** A search a crashed process left running is claimable again after this long. */
export const CONTACTS_LEASE_MS = 15 * 60 * 1000;
/** One try and one more: a failure is retried by the next run of the same order, never in a loop. */
export const CONTACTS_MAX_ATTEMPTS = 2;

const CONTACTS_EVIDENCE_VERSION = 2;

const ASSISTED_APPLICATIONS = 'assisted_applications';

export function contactsRefFor(db, orderId) {
  return db.collection(ASSISTED_APPLICATIONS).doc(orderId).collection('automation').doc(CONTACTS_DOC_ID);
}

/**
 * Take the right to search for this order, once. Not claimable: a search that finished (people found or none), one
 * still inside its lease, one that failed and used its attempts.
 * @returns {Promise<{claimed:boolean, reason?:string, attempt?:number}>}
 */
export async function claimContactsSearch({ db, orderId, mode, nowMs = Date.now() }) {
  const ref = contactsRefFor(db, orderId);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() || {} : {};
    if (current.status === 'done' || current.status === 'none') return { claimed: false, reason: 'already_searched' };
    if (current.status === 'running' && nowMs - Number(current.claimedAt || 0) < CONTACTS_LEASE_MS) return { claimed: false, reason: 'running' };
    const attempts = Number(current.attempts) || 0;
    if (attempts >= CONTACTS_MAX_ATTEMPTS) return { claimed: false, reason: 'attempts_exhausted' };
    transaction.set(ref, { status: 'running', mode, claimedAt: nowMs, attempts: attempts + 1, contacts: [] });
    return { claimed: true, attempt: attempts + 1 };
  });
}

/** The search ended: the people kept (possibly none). */
export async function finishContactsSearch({ db, orderId, contacts, nowMs = Date.now() }) {
  await contactsRefFor(db, orderId).set({
    status: contacts.length ? 'done' : 'none', evidenceVersion: CONTACTS_EVIDENCE_VERSION, searchedAt: nowMs, contacts, claimedAt: null,
  }, { merge: true });
}

/** The search broke before an answer: the attempt stays counted, the next run may try once more. */
export async function failContactsSearch({ db, orderId, code = 'search_failed', nowMs = Date.now() }) {
  await contactsRefFor(db, orderId).set({
    status: 'failed', failedAt: nowMs, failure: String(code).replace(/[^A-Za-z0-9_:.-]/g, '_').slice(0, 60), claimedAt: null,
  }, { merge: true });
}

/** The exclusion keys among these people, read by key: the list is never listed. */
export async function excludedKeysOf(db, names, company) {
  const keys = [...new Set((names || []).map((name) => exclusionKey(name, company)).filter(Boolean))];
  const reads = await Promise.all(keys.map(async (key) => ({ key, snapshot: await db.collection(CONTACTS_EXCLUSIONS_COLLECTION).doc(key).get() })));
  return new Set(reads.filter(({ snapshot }) => snapshot.exists).map(({ key }) => key));
}

/** Put a person on the opposition list (for the owner's CLI). Idempotent. */
export async function excludeContact({ db, name, company, nowMs = Date.now() }) {
  const key = exclusionKey(name, company);
  if (!key) return { ok: false, reason: 'name_or_company_invalid' };
  await db.collection(CONTACTS_EXCLUSIONS_COLLECTION).doc(key).set({ createdAt: nowMs }, { merge: true });
  return { ok: true };
}

/**
 * What the order's page shows: null when the feature is off or in shadow, or nothing is worth saying yet;
 * `{status:'searching'}` while a search runs; otherwise the people (already filtered through the opposition list
 * again, so an objection removes a person who was saved before it).
 */
export async function loadContactsView({ db, orderId, order, mode }) {
  if (mode !== 'on') return null;
  const snapshot = await contactsRefFor(db, orderId).get();
  if (!snapshot.exists) return null;
  const data = snapshot.data() || {};
  if (data.status === 'running') return { status: 'searching' };
  if (data.status !== 'done' && data.status !== 'none') return null;
  const company = String(order?.companyName || '');
  const stored = data.evidenceVersion === CONTACTS_EVIDENCE_VERSION && Array.isArray(data.contacts) ? data.contacts : [];
  const excluded = await excludedKeysOf(db, stored.map((contact) => contact?.name), company);
  const contacts = stored.map((contact) => contactView(contact, { company, excluded })).filter(Boolean);
  return { status: 'done', contacts, searchedAt: Number(data.searchedAt) || null };
}

/**
 * The page's block for a sent order: nothing for any other state. The switch is read from Remote Config inside the
 * Cloud Functions (`readConfig` replaces it in tests); a failed read leaves the block out and never breaks the page.
 */
export async function companyContactsFor({ db, orderId, order, state, readConfig = null }) {
  if (state !== 'submitted') return null;
  try {
    const read = readConfig || (async (key) => (await import('./remoteConfigSecrets.js')).getRemoteConfigValue(key));
    const mode = await contactsMode({ env: {}, read });
    return await loadContactsView({ db, orderId, order, mode });
  } catch {
    return null;
  }
}
