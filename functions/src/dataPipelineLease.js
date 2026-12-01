import { allowGenerationClaimRequest, verifyGithubActionsIdToken } from './githubActionsOidc.js';
import { LOOP_CLOCK_CORPUS_REPOSITORY } from './loopClockTable.js';

const LEASE_AUDIENCE = 'https://europe-west6-frontaliere-ticino.cloudfunctions.net/claimDataPipelineLease';
const WORKFLOW_PREFIX = `${LOOP_CLOCK_CORPUS_REPOSITORY}/.github/workflows/`;
const MAIN_SUFFIX = '@refs/heads/main';

const LEASE_DOCUMENT = 'ci_leases/jobs-data-pipeline';
const LEASE_DURATION_MS = 60 * 60 * 1000;
const GROUP_LEASE_DURATION_MS = 6 * LEASE_DURATION_MS;
const GROUP_WORKFLOW = /^crawler-group-(0[1-9]|[1-9]\d)\.yml$/u;

function asIsoString(value) {
  if (typeof value === 'string') return value;
  if (typeof value?.toDate === 'function') return value.toDate().toISOString();
  return '';
}

function readLease(snapshot) {
  const data = snapshot.data();
  return {
    owner: String(data.owner ?? ''),
    repo: String(data.repo ?? ''),
    workflow: String(data.workflow ?? ''),
    runId: String(data.runId ?? ''),
    acquiredAt: asIsoString(data.acquiredAt),
    heartbeatAt: asIsoString(data.heartbeatAt),
    expiresAt: asIsoString(data.expiresAt),
  };
}

function blockedLease(current, owner, now) {
  if (!current) return null;
  const heldUntil = Date.parse(current.expiresAt);
  if (!Number.isFinite(heldUntil)) {
    return { acquired: false, released: false, busy: true, reason: 'malformed_expiry', expiresAt: null, holder: current };
  }
  if (current.owner !== owner && heldUntil > now) {
    return { acquired: false, released: false, busy: true, reason: 'active_owner', expiresAt: heldUntil, holder: current };
  }
  return null;
}

/** Apply one lease operation for an already authenticated workflow run. */
export async function transactDataPipelineLease(db, action, { repository, workflow, runId, runAttempt }, now = Date.now(), scope = 'global') {
  if (action !== 'acquire' && action !== 'renew' && action !== 'release') throw new Error('invalid_lease_action');
  const owner = [repository, workflow, runId, runAttempt].join(':');
  const group = GROUP_WORKFLOW.exec(workflow)?.[1];
  if (scope !== 'global' && (scope !== 'group' || !group)) throw new Error('invalid_lease_scope');
  const document = db.doc(scope === 'group' ? `ci_leases/crawler-group-live-${group}` : LEASE_DOCUMENT);
  const durationMs = scope === 'group' ? GROUP_LEASE_DURATION_MS : LEASE_DURATION_MS;
  if (action === 'acquire') {
    const snapshot = await document.get();
    const blocked = blockedLease(snapshot.exists ? readLease(snapshot) : null, owner, now);
    if (blocked) return blocked;
  }

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(document);
    const current = snapshot.exists ? readLease(snapshot) : null;

    if (action === 'release') {
      if (!current) return { acquired: false, released: true, busy: false, alreadyReleased: true };
      if (current.owner !== owner) {
        return { acquired: false, released: false, busy: false, notOwner: true, contended: true, holder: current };
      }
      transaction.delete(document);
      return { acquired: false, released: true, busy: false };
    }

    if (action === 'renew' && (current?.owner !== owner || !(Date.parse(current.expiresAt) > now))) {
      return { acquired: false, released: false, busy: true, reason: 'lease_lost' };
    }

    const blocked = blockedLease(current, owner, now);
    if (blocked) return blocked;

    const expiresAt = now + durationMs;
    transaction.set(document, {
      owner,
      repo: repository,
      workflow,
      runId,
      acquiredAt: new Date(action === 'renew' ? current.acquiredAt : now),
      heartbeatAt: new Date(now),
      expiresAt: new Date(expiresAt),
    });
    return { acquired: true, released: false, busy: false, expiresAt };
  });
}

function isCrawlerWorkflowRef(ref) {
  return typeof ref === 'string' && ref.startsWith(WORKFLOW_PREFIX) && ref.endsWith(MAIN_SUFFIX)
    && GROUP_WORKFLOW.test(ref.slice(WORKFLOW_PREFIX.length, -MAIN_SUFFIX.length));
}

export async function handleDataPipelineLease(req, res, getDb) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, reason: 'method_not_allowed' });
    return;
  }
  // A full batch of 25 groups can poll four times per minute. Allow that
  // traffic even if the platform reports one shared proxy address.
  if (!allowGenerationClaimRequest(req, { limit: 180 })) {
    res.status(429).json({ ok: false, reason: 'rate_limited' });
    return;
  }
  const authorization = typeof req.get === 'function' ? req.get('authorization') : req.headers?.authorization;
  const token = typeof authorization === 'string' ? authorization.match(/^Bearer (.+)$/u)?.[1] : null;
  const claims = await verifyGithubActionsIdToken(token, {
    audience: LEASE_AUDIENCE,
    allowedWorkflowRef: isCrawlerWorkflowRef,
  });
  if (!claims || !/^\d{1,8}$/u.test(String(claims.run_attempt ?? ''))) {
    res.status(401).json({ ok: false, reason: 'unauthorized' });
    return;
  }
  const { action, scope = 'global' } = req.body ?? {};
  if (action !== 'acquire' && action !== 'renew' && action !== 'release') {
    res.status(400).json({ ok: false, reason: 'invalid_lease_action' });
    return;
  }

  if (scope !== 'global' && scope !== 'group') {
    res.status(400).json({ ok: false, reason: 'invalid_lease_scope' });
    return;
  }

  try {
    const result = await transactDataPipelineLease(getDb(), action, {
      repository: claims.repository,
      workflow: claims.workflow_ref.slice(WORKFLOW_PREFIX.length, -MAIN_SUFFIX.length),
      runId: String(claims.run_id),
      runAttempt: String(claims.run_attempt),
    }, Date.now(), scope);
    res.status(200).json(result);
  } catch {
    res.status(503).json({ ok: false, reason: 'lease_service_unavailable' });
  }
}
