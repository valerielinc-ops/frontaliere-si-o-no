/** Firestore coordination shared by issue-fix, the drainer and PR repair. */
import { readFileSync } from 'node:fs';
import { createJwtAssertion, DEFAULT_CLOUD_PROJECT_ID, GOOGLE_TOKEN_URL } from '../lib/global-data-pipeline-lease.mjs';

export const QUOTA_FLOOR_LEASE_TTL_SEC = 6 * 60 * 60;
const KINDS = ['repair', 'issue-fix'];
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,254}$/u;
const REQUEST_TIMEOUT_MS = 5000;
const TRANSACTION_RETRY_BASE_MS = 40;
const TRANSACTION_RETRY_JITTER_MS = 40;

function validToken(value) {
  return typeof value === 'string' && TOKEN.test(value);
}

export function quotaFloorLeaseOwner({ kind, subject, runId = 'manual', attempt = '0' } = {}) {
  if (![kind, subject, runId, attempt].every(validToken)) throw new Error('invalid quota floor owner context');
  return `${kind}:${subject}:${runId}:${attempt}`;
}

async function request(url, options) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) {
    const commitError = response.status === 400 && url.endsWith(':commit')
      ? await response.json().catch(() => null)
      : null;
    throw Object.assign(new Error(`HTTP ${response.status}`), {
      status: response.status,
      commitConflict: ['FAILED_PRECONDITION', 'ABORTED'].includes(commitError?.error?.status),
    });
  }
  return response.json();
}

async function accessToken(env) {
  const path = env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!path) throw new Error('quota floor credentials missing');
  const credentials = JSON.parse(readFileSync(path, 'utf8'));
  if (credentials.type !== 'service_account' || credentials.project_id !== DEFAULT_CLOUD_PROJECT_ID) {
    throw new Error('quota floor credentials invalid');
  }
  const { access_token: token } = await request(GOOGLE_TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: createJwtAssertion(credentials),
    }),
  });
  if (typeof token !== 'string' || !token) throw new Error('quota floor credential exchange failed');
  return token;
}

function activeLeases(document, nowSec) {
  if (document === null) return [];
  if (document.fields?.version?.integerValue !== '1' || !document.updateTime) {
    throw new Error('invalid quota floor document');
  }
  const entries = JSON.parse(document.fields?.leases?.stringValue ?? '');
  if (!Array.isArray(entries)) throw new Error('invalid quota floor leases');
  const subjects = new Set();
  for (const lease of entries) {
    if (!lease || !KINDS.includes(lease.kind) || !validToken(lease.subject) || !validToken(lease.owner)
      || !lease.owner.startsWith(`${lease.kind}:${lease.subject}:`)
      || !Number.isSafeInteger(lease.expiresAt) || lease.expiresAt <= 0) {
      throw new Error('invalid quota floor lease');
    }
    const key = `${lease.kind}:${lease.subject}`;
    if (subjects.has(key)) throw new Error('duplicate quota floor subject');
    subjects.add(key);
  }
  return entries.filter((entry) => entry.expiresAt > nowSec);
}

export async function transactQuotaFloor({
  repo, kind, subject, owner, ttlSec = QUOTA_FLOOR_LEASE_TTL_SEC,
  action = 'acquire', env = process.env, nowSec = Math.floor(Date.now() / 1000),
  evaluate, dryRun = false,
} = {}) {
  try {
    if (!/^[\w.-]+\/[\w.-]+$/u.test(repo ?? '') || !KINDS.includes(kind)
      || !validToken(subject) || !validToken(owner) || !owner.startsWith(`${kind}:${subject}:`)
      || !['acquire', 'reserve', 'release'].includes(action)
      || !Number.isSafeInteger(nowSec) || nowSec <= 0
      || !Number.isSafeInteger(ttlSec) || ttlSec <= 0 || !Number.isSafeInteger(nowSec + ttlSec)) {
      throw new Error('invalid quota floor transaction context');
    }
    const token = await accessToken(env);
    const root = `projects/${DEFAULT_CLOUD_PROJECT_ID}/databases/(default)/documents`;
    const base = `https://firestore.googleapis.com/v1/${root}`;
    const path = `ci_leases/quota-floor-${Buffer.from(repo.toLowerCase()).toString('hex')}`;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const post = (verb, body) => request(`${base}:${verb}`, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let transaction;
      let committed = false;
      let retry = false;
      try {
        ({ transaction } = await post('beginTransaction', { options: { readWrite: {} } }));
        if (typeof transaction !== 'string' || !transaction) throw new Error('transaction missing');
        let document = null;
        try {
          document = await request(`${base}/${path}?transaction=${encodeURIComponent(transaction)}`, { headers });
        } catch (error) {
          if (error.status !== 404) throw error;
        }
        const leases = activeLeases(document, nowSec);
        const existing = leases.find((entry) => entry.kind === kind && entry.subject === subject);
        const otherOwner = existing && existing.owner !== owner;
        let result;
        if (action === 'release') {
          if (!existing) return { ok: true, owner, reason: 'no active subject lease' };
          if (otherOwner) return { ok: false, reason: 'quota floor release owner mismatch' };
          if (dryRun) return { ok: true, owner, reason: 'dry-run release preview' };
          result = { ok: true, owner, reason: 'lease released' };
        } else {
          const drainerReservation = kind === 'issue-fix'
            && existing?.owner.startsWith(`${kind}:${subject}:drainer-`);
          // Drainer runs share one concurrency group. A later reserve can
          // recover a reservation left between commit and label promotion.
          const mayAdopt = drainerReservation && ['acquire', 'reserve'].includes(action);
          if (otherOwner && !mayAdopt) return { ok: false, reason: 'quota floor subject owned by another run' };
          const decision = evaluate?.(leases);
          if (decision && decision.admit !== true) return { ok: false, decision, reason: decision.reason };
          if (existing && !otherOwner) return { ok: true, owner, existing: true, decision, reason: 'existing lease reused' };
          if (dryRun) return { ok: true, owner, decision, reason: 'dry-run lease preview' };
          result = { ok: true, owner, acquired: true, reused: Boolean(existing), decision,
            reason: existing ? 'drainer reservation adopted' : 'new lease acquired' };
        }
        const next = leases.filter((entry) => entry !== existing);
        if (action !== 'release') next.push({ kind, subject, owner, expiresAt: nowSec + ttlSec });
        const response = await post('commit', { transaction, writes: [{
          update: { name: `${root}/${path}`, fields: {
            version: { integerValue: '1' }, leases: { stringValue: JSON.stringify(next) },
          } },
          currentDocument: document ? { updateTime: document.updateTime } : { exists: false },
        }] });
        if (!response.writeResults?.[0]?.updateTime) throw new Error('Firestore commit receipt missing');
        committed = true;
        return result;
      } catch (error) {
        const contended = [409, 412].includes(error.status) || error.commitConflict === true;
        if (attempt === 2 || !contended) throw error;
        retry = true;
      } finally {
        if (transaction && !committed) {
          try { await post('rollback', { transaction }); } catch { /* Firestore expires the transaction. */ }
        }
      }
      if (retry) {
        const backoffMs = TRANSACTION_RETRY_BASE_MS * (2 ** attempt)
          + Math.floor(Math.random() * TRANSACTION_RETRY_JITTER_MS);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }
  } catch (error) {
    // Do not emit URL, document contents or authentication responses on public CI.
    return { ok: false, reason: `quota floor Firestore transaction unavailable${error.status ? ` (HTTP ${error.status})` : ''}` };
  }
  return { ok: false, reason: 'quota floor transaction contention' };
}

/**
 * Fairness is pure so peer reservation cannot drift between the drainer and tests.
 * @param {{nowHour?: number, reservedHours?: string, peerQueue?: number, peerQueueMin?: number}} [options]
 */
export function quotaFloorFairnessDecision({ nowHour, reservedHours = '', peerQueue, peerQueueMin = 10 } = {}) {
  const hour = Number(nowHour);
  const queue = peerQueue === null || peerQueue === undefined || peerQueue === '' ? NaN : Number(peerQueue);
  const minimum = peerQueueMin === null || peerQueueMin === undefined || peerQueueMin === '' ? NaN : Number(peerQueueMin);
  const rawHours = String(reservedHours ?? '').trim();
  const hourTokens = rawHours ? rawHours.split(',').map((value) => value.trim()) : [];
  const hours = hourTokens.map((value) => Number(value));
  if (!Number.isInteger(hour) || hour < 0 || hour > 23
    || !Number.isSafeInteger(queue) || queue < 0
    || !Number.isSafeInteger(minimum) || minimum < 1
    || hourTokens.some((value, index) => !/^\d+$/.test(value)
      || !Number.isSafeInteger(hours[index]) || hours[index] < 0 || hours[index] > 23)) {
    return { ok: false, hold: true, reason: 'fairness telemetry malformed' };
  }
  const hold = hours.includes(hour) && queue >= minimum;
  return {
    ok: true,
    hold,
    reason: hold ? `peer queue ${queue} reaches fairness floor ${minimum}` : 'peer fairness window not active',
    hour,
    peerQueue: queue,
    peerQueueMin: minimum,
  };
}
