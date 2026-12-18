/**
 * Per-order e-mail alias of the automated assisted application (owner
 * decision 2026-09-30: "alias ovunque"). The employer sees
 * `nome.cognome.xxxx@candidature.frontaliereticino.ch` (the candidate's name
 * and 4 random characters, so it reads as a person's address and still cannot
 * be guessed from the name alone) in portal forms and as the Reply-To of
 * e-mail applications; without a name, `c-<10 chars>@…` as before. The phone
 * number stays the candidate's.
 * With the Remote Config switch ASSISTED_APPLICATION_CANDIDATE_IDENTITY on, a
 * new order gets instead the candidate's own address (`mario.rossi@…`, owner
 * decision 2026-12-17; format in lib/candidateAddress.js), shared by their
 * orders: assistedApplicationInboundMatch.js tells the orders apart.
 * Every employer message therefore reaches our Email Worker, which hands it
 * to assistedApplicationInbound.js: classified, stored, forwarded to the
 * candidate with Reply-To set to the recruiter.
 *
 * Cloudflare Email Routing has a catch-all only for the apex domain, and a
 * subdomain routes only literal addresses (developers.cloudflare.com
 * email-service/configuration/subdomains). So each alias gets its own
 * literal rule → worker, created when the flow starts and deleted by the
 * 90-day retention. The apex catch-all (human inbox) is never touched.
 */

import { createHash, randomBytes } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { ASSISTED_APPLICATIONS_COLLECTION } from './assistedApplicationConstants.js';
import { getRemoteConfigValue } from './remoteConfigSecrets.js';
import { CANDIDATE_MAX_HOMONYM, candidateLocalPart, isCandidateLocalPart } from './lib/candidateAddress.js';

export const ALIAS_DOMAIN = 'candidature.frontaliereticino.ch';
export const ALIASES_COLLECTION = 'assisted_application_aliases';
/** One address per candidate (owner decision 2026-12-17): `{userId}` → address, rule, state. */
export const IDENTITIES_COLLECTION = 'assisted_application_identities';
/** Remote Config switch: `on` gives new orders the candidate's own address; anything else = per-order aliases. */
export const CANDIDATE_IDENTITY_FLAG = 'ASSISTED_APPLICATION_CANDIDATE_IDENTITY';
const RULE_LEASE_MS = 60_000;
import { EMAIL_WORKER_NAME } from './emailWorkerName.js';

export { EMAIL_WORKER_NAME };
const ZONE_NAME = 'frontaliereticino.ch';
const CF_API = 'https://api.cloudflare.com/client/v4';
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
// `c-xxxxxxxxxx` (no name) or `nome.cognome.xxxx`: up to four name parts,
// letters and inner hyphens, then 4 random characters. Mirrored in the Email
// Worker (infra/cloudflare-email-worker/stop-reply-handler.js, isAssistedAlias).
const LOCAL_PART_RE = /^(?:c-[a-z2-9]{10}|[a-z]+(?:-[a-z]+)*(?:\.[a-z]+(?:-[a-z]+)*){0,3}\.[a-z2-9]{4})$/;
const MAX_LOCAL_PART = 40;
const MAX_NAME_PART = 30;
const GERMAN_LETTERS = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };

/** "Luigi D'Angelo-Müller" → "luigi.dangelo-mueller"; '' when no letter is left. */
export function aliasNamePart(name) {
  const parts = String(name || '')
    .toLowerCase()
    .replace(/[äöüß]/g, (letter) => GERMAN_LETTERS[letter])
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`´]/g, '')
    .split(/[^a-z-]+/)
    .map((part) => part.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean);
  if (!parts.length) return '';
  // First name and surname particles (de, van der…) up to four parts; a
  // longer name keeps its first and last part.
  let chosen = parts.length > 4 ? [parts[0], parts[parts.length - 1]] : parts;
  if (chosen.join('.').length > MAX_NAME_PART) chosen = [parts[0], parts[parts.length - 1]];
  const joined = chosen.join('.');
  return joined.length > MAX_NAME_PART ? joined.slice(0, MAX_NAME_PART).replace(/[.-]+$/, '') : joined;
}

function randomChars(bytes, count) {
  let out = '';
  for (const byte of bytes.subarray(0, count)) out += ALPHABET[byte % ALPHABET.length];
  return out;
}

export function newAliasLocalPart(bytes = randomBytes(10), name = '') {
  const namePart = aliasNamePart(name);
  if (namePart) return `${namePart}.${randomChars(bytes, 4)}`;
  return `c-${randomChars(bytes, 10)}`;
}

/** The local part when `address` is one of our aliases, else ''. */
export function aliasLocalPart(address) {
  const value = String(address || '').trim().toLowerCase();
  const [local, domain] = value.split('@');
  if (domain !== ALIAS_DOMAIN) return '';
  if (String(local || '').length <= MAX_LOCAL_PART && LOCAL_PART_RE.test(local || '')) return local;
  return isCandidateLocalPart(local) ? local : '';
}

export function aliasAddress(localPart) {
  return `${localPart}@${ALIAS_DOMAIN}`;
}

/** Cloudflare Email Routing client (rules of the apex zone), Remote Config credentials. */
export function cloudflareEmailRouting({ fetchImpl = fetch, read = getRemoteConfigValue } = {}) {
  let zonePromise = null;
  const token = async () => {
    const value = String(await read('CF_API_TOKEN') || '').trim();
    if (!value) throw new Error('cf_token_missing');
    return value;
  };
  const call = async (path, init = {}) => {
    const response = await fetchImpl(`${CF_API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || json.success === false) {
      throw new Error(`cf_${response.status}:${String(json.errors?.[0]?.message || '').slice(0, 120)}`);
    }
    return json.result;
  };
  const zoneId = async () => {
    zonePromise ||= (async () => {
      const configured = String(await read('CF_ZONE_ID') || '').trim();
      if (configured) return configured;
      const zones = await call(`/zones?name=${encodeURIComponent(ZONE_NAME)}`);
      if (!zones?.[0]?.id) throw new Error('cf_zone_not_found');
      return zones[0].id;
    })();
    return zonePromise;
  };
  return {
    async createRule(address, name) {
      const result = await call(`/zones/${await zoneId()}/email/routing/rules`, {
        method: 'POST',
        body: JSON.stringify({
          name: name.slice(0, 100),
          enabled: true,
          matchers: [{ type: 'literal', field: 'to', value: address }],
          actions: [{ type: 'worker', value: [EMAIL_WORKER_NAME] }],
        }),
      });
      return result?.tag || result?.id || null;
    },
    async deleteRule(ruleId) {
      await call(`/zones/${await zoneId()}/email/routing/rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' });
    },
  };
}

/** The switch is read per call: Remote Config caches it for minutes, and `off` must mean today's behaviour. */
export async function candidateIdentityEnabled(read = getRemoteConfigValue) {
  try {
    return String(await read(CANDIDATE_IDENTITY_FLAG) || '').trim().toLowerCase() === 'on';
  } catch {
    return false;
  }
}

/** Hash that remembers who an address belonged to, without keeping who that was. */
export function candidateHash(userId) {
  return createHash('sha256').update(`candidate-identity:${String(userId)}`).digest('hex').slice(0, 32);
}

/**
 * The candidate's address, reserved once per user (idempotent, also for two
 * orders at the same time: the identity and the address row are written in one
 * transaction). A "taken" row of the same candidate is theirs again; one of
 * anybody else is never reused. Returns null when the name gives no readable
 * address: the order keeps the random form.
 */
async function reserveCandidateIdentity({ db, userId, name, nowMs }) {
  const identityRef = db.collection(IDENTITIES_COLLECTION).doc(String(userId));
  const mine = candidateHash(userId);
  for (let n = 1; n <= CANDIDATE_MAX_HOMONYM; n += 1) {
    const localPart = candidateLocalPart(name, n);
    if (!localPart) return null;
    const aliasRef = db.collection(ALIASES_COLLECTION).doc(localPart);
    let reserved = null;
    await db.runTransaction(async (transaction) => {
      reserved = null; // a retried transaction must not keep a pick of an earlier attempt
      const [identity, row] = await Promise.all([transaction.get(identityRef), transaction.get(aliasRef)]);
      if (identity.exists) {
        reserved = { localPart: String(identity.data()?.localPart || ''), existing: true };
        return;
      }
      const taken = row.exists ? row.data() || {} : null;
      if (taken && !(taken.status === 'taken' && taken.candidateHash === mine)) return;
      transaction.set(aliasRef, { scope: 'candidate', userId: String(userId), createdAt: nowMs, ruleId: null });
      transaction.set(identityRef, { localPart, status: 'pending', createdAt: nowMs });
      reserved = { localPart, existing: false };
    });
    if (reserved?.localPart) return reserved.localPart;
  }
  return null;
}

/** Create the routing rule once: a short lease keeps two orders from creating it twice. */
async function activateCandidateIdentity({ db, userId, localPart, cf, nowMs }) {
  const identityRef = db.collection(IDENTITIES_COLLECTION).doc(String(userId));
  const aliasRef = db.collection(ALIASES_COLLECTION).doc(localPart);
  let claimed = false;
  let active = false;
  await db.runTransaction(async (transaction) => {
    claimed = false;
    active = false;
    const identity = (await transaction.get(identityRef)).data() || {};
    if (identity.status === 'active') { active = true; return; }
    if (Number(identity.ruleLeaseUntil || 0) > nowMs) return;
    transaction.set(identityRef, { ruleLeaseUntil: nowMs + RULE_LEASE_MS }, { merge: true });
    claimed = true;
  });
  if (active || !claimed) {
    const identity = (await identityRef.get()).data();
    return identity?.status === 'active' ? identity : null;
  }
  try {
    const ruleId = await cf.createRule(aliasAddress(localPart), `assisted-application candidate ${candidateHash(userId).slice(0, 8)}`);
    const ruleCreatedAt = Date.now();
    const identity = { status: 'active', ruleId, activatedAt: ruleCreatedAt, ruleCreatedAt, ruleLeaseUntil: null };
    await db.runTransaction(async (transaction) => {
      transaction.set(aliasRef, { ruleId, activatedAt: ruleCreatedAt, ruleCreatedAt }, { merge: true });
      transaction.set(identityRef, identity, { merge: true });
    });
    return identity;
  } catch (error) {
    await identityRef.set({ ruleLeaseUntil: null }, { merge: true }).catch(() => {});
    console.error('[assistedApplicationAlias] candidate routing rule not created', error instanceof Error ? error.message : String(error));
    return false;
  }
}

async function ensureCandidateAlias({ db, orderRef, orderId, userId, candidateName, cf, nowMs }) {
  const localPart = await reserveCandidateIdentity({ db, userId, name: candidateName, nowMs });
  if (!localPart) return null;
  const address = aliasAddress(localPart);
  const identity = await activateCandidateIdentity({ db, userId, localPart, cf, nowMs });
  const active = Boolean(identity);
  await orderRef.set({
    candidateAlias: {
      address, active, scope: 'candidate', createdAt: nowMs,
      ...(active ? { activatedAt: identity.activatedAt ?? nowMs, updatedAt: FieldValue.serverTimestamp() } : {}),
      ...(identity?.ruleCreatedAt ? { ruleCreatedAt: identity.ruleCreatedAt } : {}),
    },
  }, { merge: true });
  return { address, active };
}

/**
 * Give the order its alias (idempotent). The alias is `active` only once its
 * routing rule exists: before that the runner keeps using the candidate's own
 * address, so no employer message can be lost.
 * With the Remote Config switch on, a new order gets the candidate's own
 * address (one per person, shared by their orders, `scope: 'candidate'`); an
 * order that already has an alias keeps it, whichever kind.
 * @returns {Promise<{address:string, active:boolean}>}
 */
export async function ensureOrderAlias({ db, orderId, cf = cloudflareEmailRouting(), nowMs = Date.now(), read = getRemoteConfigValue }) {
  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId));
  const snapshot = await orderRef.get();
  const current = snapshot.data()?.candidateAlias;
  const candidateName = snapshot.data()?.applicantName || snapshot.data()?.customerName || '';
  if (current?.address && current.active) return { address: current.address, active: true };

  const userId = String(snapshot.data()?.userId || '');
  const keepsCandidateScope = current?.scope === 'candidate';
  if (userId && (keepsCandidateScope || (!current?.address && await candidateIdentityEnabled(read)))) {
    const candidate = await ensureCandidateAlias({ db, orderRef, orderId, userId, candidateName, cf, nowMs });
    if (candidate) return candidate;
    if (keepsCandidateScope) return { address: current.address, active: false };
  }

  let localPart = aliasLocalPart(current?.address);
  if (!localPart) {
    for (let attempt = 0; attempt < 5 && !localPart; attempt += 1) {
      const candidate = newAliasLocalPart(randomBytes(10), candidateName);
      const aliasRef = db.collection(ALIASES_COLLECTION).doc(candidate);
      await db.runTransaction(async (transaction) => {
        localPart = null; // a retried transaction must not keep a candidate an earlier attempt picked
        const existing = await transaction.get(aliasRef);
        if (existing.exists) return;
        transaction.set(aliasRef, { orderId: String(orderId), createdAt: nowMs, ruleId: null });
        transaction.set(orderRef, { candidateAlias: { address: aliasAddress(candidate), active: false, createdAt: nowMs } }, { merge: true });
        localPart = candidate;
      });
    }
    if (!localPart) throw new Error('alias_collision');
  }
  const address = aliasAddress(localPart);
  try {
    const ruleId = await cf.createRule(address, `assisted-application ${orderId}`);
    const ruleCreatedAt = Date.now();
    await db.runTransaction(async (transaction) => {
      transaction.set(db.collection(ALIASES_COLLECTION).doc(localPart), { ruleId, activatedAt: ruleCreatedAt, ruleCreatedAt }, { merge: true });
      transaction.set(orderRef, { candidateAlias: { address, active: true, activatedAt: ruleCreatedAt, ruleCreatedAt, updatedAt: FieldValue.serverTimestamp() } }, { merge: true });
    });
    return { address, active: true };
  } catch (error) {
    console.error('[assistedApplicationAlias] routing rule not created', orderId, error instanceof Error ? error.message : String(error));
    return { address, active: false };
  }
}

/** The order of a per-order alias (the candidate's own address belongs to no single order). */
export async function orderIdForAlias(db, address) {
  const target = await aliasTarget(db, address);
  return target?.kind === 'order' ? target.orderId : null;
}

/**
 * Who an address belongs to: `{kind:'order', orderId}` for a per-order alias,
 * `{kind:'candidate', userId, localPart}` for a candidate's own address, null
 * for anything unknown (a "taken" address included: its owner's data is gone).
 */
export async function aliasTarget(db, address) {
  const localPart = aliasLocalPart(address);
  if (!localPart) return null;
  const snapshot = await db.collection(ALIASES_COLLECTION).doc(localPart).get();
  if (!snapshot.exists) return null;
  const row = snapshot.data() || {};
  if (row.scope === 'candidate') return row.userId && row.status !== 'taken' ? { kind: 'candidate', userId: String(row.userId), localPart } : null;
  return row.orderId ? { kind: 'order', orderId: String(row.orderId) } : null;
}

/**
 * Retention: remove the routing rule and the alias mapping. The candidate's
 * own address goes only with their last order that holds it (the retention
 * window of each order is its own, so that is 90 days after the last one
 * closed); what stays is a "taken" row with the candidate's hash, no personal
 * data, so the address never passes to somebody else.
 * @returns {Promise<boolean>} whether an alias of this order was handled
 */
export async function removeOrderAlias({ db, order, orderId = '', cf = cloudflareEmailRouting(), bucket = null, nowMs = Date.now() }) {
  const localPart = aliasLocalPart(order?.candidateAlias?.address);
  if (!localPart) return false;
  const aliasRef = db.collection(ALIASES_COLLECTION).doc(localPart);
  const snapshot = await aliasRef.get();
  const row = snapshot.data() || {};
  if (row.scope === 'candidate') {
    const userId = String(row.userId || order?.userId || '');
    if (!userId) return true;
    const siblings = await db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('userId', '==', userId).get();
    const stillHolds = (siblings.docs || []).some((doc) => doc.id !== String(orderId)
      && !doc.data()?.retentionPurgedAt && doc.data()?.candidateAlias?.scope === 'candidate' && doc.data()?.candidateAlias?.address);
    if (stillHolds) return true;
    if (row.ruleId) await cf.deleteRule(row.ruleId);
    const { purgeUnmatchedForCandidate } = await import('./assistedApplicationUnmatchedInbox.js');
    await purgeUnmatchedForCandidate({ db, bucket, userId });
    // The candidate's portal accounts and leases go with the identity (assistedApplicationPortalDeposit.js).
    const { deleteCandidateDeposit } = await import('./assistedApplicationPortalDeposit.js');
    await deleteCandidateDeposit({ db, userId });
    await aliasRef.set({ scope: 'candidate', status: 'taken', candidateHash: candidateHash(userId), takenAt: nowMs });
    await db.collection(IDENTITIES_COLLECTION).doc(userId).delete();
    return true;
  }
  if (row.ruleId) await cf.deleteRule(row.ruleId);
  await aliasRef.delete();
  return true;
}
