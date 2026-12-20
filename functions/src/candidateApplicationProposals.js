import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CONCIERGE_ELIGIBILITY_VERSION, normalizeConciergeJobRecord, preflightExistingCvEligibility } from './applicationConciergeEligibility.js';
import { conciergeMatchingWork, explicitlyClosedJob, fetchConciergeJobIndex, rankConciergeJobs, rankingFeaturesForJob } from './applicationConciergeMatching.js';
import { APPLICATION_CONCIERGE_MATCHING_VERSION, APPLICATION_CONCIERGE_SERVICES_COLLECTION } from './applicationConciergeConstants.js';
import { readCandidateProposalCvEvidence } from './candidateCvProfile.js';
import { loadCandidateAnswerEvidence } from './assistedApplicationAnswerEvidence.js';
import { fetchActiveJobIdIndex } from './assistedApplicationActiveJobIndex.js';
import { JOB_ACTIVE_IDS_URL } from './assistedApplicationAiJob.js';
import { readAssistedPublicJob } from './assistedApplicationJobCard.js';
import { ASSISTED_APPLICATIONS_COLLECTION, isAssistedApplicationOrderActive } from './assistedApplicationConstants.js';
import { hasProfileImportAuthorization, PROFILE_APPLICATION_IMPORT_VERSION } from './candidateProfileApplicationImport.js';
import { candidateJobIdentityUrl as jobIdentityUrl, isCandidateProposalId } from './candidateProposalLink.js';
import { createEmployerLedger } from './lib/employerCap.js';
import { timestampMillis } from './applicationConciergeConstants.js';

const MAX_ELIGIBILITY_CHECKS_PER_PASS = 12;
export const CANDIDATE_PROPOSAL_WORKER_SECONDS = 540;
export const CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS = 10 * 60_000;
const WORKER_LEASE_MS = CANDIDATE_PROPOSAL_WORKER_SECONDS * 1000 + 60_000;
const MAX_REFRESH_ATTEMPTS = 3;
const EMPLOYER_CAP_WINDOW_MS = 30 * 86_400_000;

/**
 * Posti gia' occupati per datore negli ultimi 30 giorni: la proposta in corso,
 * quelle inviate per e-mail (non scartate) e le candidature accettate e pagate.
 * Un annuncio conta una volta sola anche se compare in piu' elenchi.
 */
export function candidateEmployerLedger(profileRecord, orders, nowMs) {
  const ledger = createEmployerLedger();
  const countedJobs = new Set();
  const declined = profileRecord?.declinedApplicationProposals || {};
  const since = nowMs - EMPLOYER_CAP_WINDOW_MS;
  const take = (jobId, job, at) => {
    if (!jobId || countedJobs.has(jobId) || !(at > since)) return;
    countedJobs.add(jobId);
    ledger.add(job);
  };
  const proposals = [profileRecord?.currentApplicationProposal,
    ...Object.values(profileRecord?.emailedApplicationProposals || {})];
  for (const proposal of proposals) {
    if (proposal && !declined[proposal.proposalId]) take(proposal.jobId, proposal, Number(proposal.verifiedAt));
  }
  for (const order of orders || []) {
    // An application paid at sending (card registered, not yet charged) takes one of the employer's places too.
    if (isAssistedApplicationOrderActive(order)) {
      take(order.jobId, { company: order.companyName }, timestampMillis(order.paidAt ?? order.authorizedAt ?? order.createdAt));
    }
  }
  return { ledger, countedJobs };
}

export function candidateApplicationFeedback(orders, previousFeedback) {
  const chosen = orders.filter(order => isAssistedApplicationOrderActive(order)
    && (order.jobId || order.jobUrl)).map(order => ({
    jobId: order.jobId,
    jobUrl: order.jobUrl,
    title: order.jobTitle,
    company: order.companyName,
    location: order.jobLocation,
    status: 'accepted',
    acceptedAt: order.paidAt ?? order.createdAt,
  }));
  const decisions = previousFeedback.filter(entry => ['accepted', 'declined'].includes(entry.status) && !entry.withdrawnAt);
  const exclusions = new Set();
  const feedback = [];
  for (const entry of [...chosen, ...decisions]) {
    const keys = [entry.jobId && `id:${entry.jobId}`, jobIdentityUrl(entry.jobUrl)].filter(Boolean);
    if (keys.length && !keys.some(key => exclusions.has(key))) feedback.push(entry);
    for (const key of keys) exclusions.add(key);
  }
  return { feedback, excludes: (job, url) => exclusions.has(`id:${job.id}`)
    || exclusions.has(jobIdentityUrl(url)) || exclusions.has(jobIdentityUrl(job.canonicalUrl)) };
}

export async function selectCandidateApplicationProposal({
  db, userId, profileRecord, jobs, jobsNormalized = false, orders, previousFeedback = [], nowMs = Date.now(),
  evaluate = preflightExistingCvEligibility, readCv = readCandidateProposalCvEvidence, signal = null,
}) {
  const empty = { proposal: null, scan: null };
  if (profileRecord?.userId !== userId || !hasProfileImportAuthorization(profileRecord)) return empty;
  const evidenceProfile = await readCv({ userId, profileRecord });
  if (!evidenceProfile) return empty;
  const profile = { ...evidenceProfile };
  for (const field of ['skills', 'languages', 'experienceSummary', 'previousPositions']) {
    if (!profileRecord.cvFieldDecisions?.[field] && Array.isArray(profileRecord.profile?.[field])) {
      profile[field] = [...new Set([...(profile[field] || []), ...profileRecord.profile[field]])];
    }
  }

  const { feedback, excludes } = candidateApplicationFeedback(orders, [
    ...previousFeedback, ...Object.values(profileRecord.declinedApplicationProposals || {}),
  ]);
  // Tetto per datore: chi ha gia' il massimo di proposte aperte o accettate non
  // entra nel ranking, quindi non consuma controlli di idoneita'. Un annuncio
  // gia' contato resta ammesso, cosi' la proposta in corso non si perde.
  const { ledger: employerLedger, countedJobs } = candidateEmployerLedger(profileRecord, orders, nowMs);
  const readAnswers = await loadCandidateAnswerEvidence({ db, profileRecord, userId, nowMs });
  const candidateAnswerEvidence = readAnswers({}, { purpose: 'matching' }).answerEvidence;
  const matchingJobs = jobsNormalized ? jobs : jobs.map(normalizeConciergeJobRecord);
  const ranked = rankConciergeJobs({
    jobs: matchingJobs,
    profile,
    candidateLocation: profile.municipality || '',
    matchSignals: { candidateAnswerEvidence },
    feedback,
    nowMs,
    include: (job, url) => Boolean(job.id && job.title && job.company && jobIdentityUrl(url) && !excludes(job, url)
      && (countedJobs.has(job.id) || employerLedger.room(job))),
  });
  const distinctUrls = new Set();
  const distinctIds = new Set();
  const candidates = ranked.filter(({ job, url, reasons, evidenceStrength }) => {
    const identity = jobIdentityUrl(url);
    if (!identity || !evidenceStrength || !reasons.length || distinctUrls.has(identity) || distinctIds.has(job.id)) return false;
    distinctUrls.add(identity);
    distinctIds.add(job.id);
    return true;
  });
  if (!candidates.length) return empty;

  const context = createHash('sha256').update(JSON.stringify([
    APPLICATION_CONCIERGE_MATCHING_VERSION, CONCIERGE_ELIGIBILITY_VERSION, profile, candidateAnswerEvidence, feedback,
  ])).digest('hex');
  const previousScan = profileRecord.applicationProposalScan;
  const cursor = previousScan?.context === context ? previousScan.cursor : '';
  const existing = profileRecord.currentApplicationProposal;
  const current = candidates.find(({ job, url }) => job.id === existing?.jobId
    && jobIdentityUrl(url) === jobIdentityUrl(existing?.jobUrl));
  const priority = current ? [current.url] : [];
  // Preserve the best previously verified offer by rechecking it first. On
  // later passes also check the current top result while the frontier advances.
  if (cursor && candidates[0] !== current) priority.push(candidates[0].url);
  const { work, cursorUrls, frontier } = conciergeMatchingWork(candidates, new Set(priority), cursor);
  const position = new Map(candidates.map((entry, index) => [entry.url, index]));
  let lastChecked = cursor;
  let best = null;
  let bestPosition = Infinity;
  let aborted = false;
  for (const candidate of work.slice(0, MAX_ELIGIBILITY_CHECKS_PER_PASS)) {
    if (signal?.aborted) {
      aborted = true;
      break;
    }
    const { job, url } = candidate;
    const index = position.get(url);
    if (index >= bestPosition) continue;
    let result;
    try {
      result = await evaluate({ db, userId, job: { ...job, url }, usePrivateCv: true, verifiedProfile: evidenceProfile,
        background: true, signal });
    } catch (error) {
      if (signal?.aborted) {
        aborted = true;
        break;
      }
      if (!['eligibility_invalid_json', 'eligibility_provider_unavailable'].includes(error?.message)) throw error;
      // An unavailable check cannot establish compatibility. The cursor wraps
      // on later passes so this listing can be tried again.
      result = { status: 'unverified', reason: 'analysis_unavailable' };
    }
    if (result.status === 'unverified' && result.reason === 'profile_not_ready') return empty;
    if (result.status === 'compatible') {
      best = { candidate, gaps: result.gaps ?? [] };
      bestPosition = index;
    }
    if (cursorUrls.has(url)) lastChecked = url;
  }

  // An interruption before the first completed check is retryable. Otherwise
  // persist only completed work and let the next pass pick up at this cursor.
  if (aborted && !best && lastChecked === cursor) signal.throwIfAborted();
  const scan = { context, cursor: lastChecked === frontier.at(-1)?.url ? '' : lastChecked };
  if (!best) return { proposal: null, scan };
  const { job, url, score, reasons, reasonDetails } = best.candidate;
  const proposal = {
    jobId: job.id,
    jobUrl: url,
    title: job.title,
    company: job.company,
    companyKey: job.companyKey || null,
    location: job.location,
    score,
    reasons,
    reasonDetails,
    gaps: best.gaps,
    validThrough: job.validThrough ?? null,
    validThroughSource: job.validThroughSource ?? null,
    rankingFeatures: rankingFeaturesForJob(job),
    verifiedAt: nowMs,
  };
  return { proposal, scan };
}

function freezeCandidateJobIndexValue(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const nested of Object.values(value)) freezeCandidateJobIndexValue(nested, seen);
  return Object.freeze(value);
}

/**
 * Normalize the public index once per refresh batch, then share this immutable
 * snapshot across profile workers. Candidate-specific ranking and matching
 * state remains local to each worker.
 */
export function createCandidateProposalJobIndexSnapshot(jobs) {
  if (!Array.isArray(jobs)) throw new Error('candidate_proposal_job_index_invalid_shape');
  return Object.freeze(jobs.map(job => freezeCandidateJobIndexValue(normalizeConciergeJobRecord(job))));
}

export async function collectCandidateApplicationHistory({ db, userId }) {
  const [orders, services] = await Promise.all([
    db.collection(ASSISTED_APPLICATIONS_COLLECTION).where('userId', '==', userId).get(),
    db.collection(APPLICATION_CONCIERGE_SERVICES_COLLECTION).where('userId', '==', userId).get(),
  ]);
  const proposalSnapshots = await Promise.all(services.docs
    .filter(doc => doc.data()?.userId === userId)
    .map(doc => doc.ref.collection('proposals').get()));
  return {
    orders: orders.docs.map(doc => doc.data()).filter(order => order?.userId === userId),
    previousFeedback: proposalSnapshots.flatMap(snapshot => snapshot.docs.map(doc => doc.data())),
  };
}

function canRefreshProfile(profile, userId) {
  return profile?.userId === userId && profile.profileDeletedAt == null
    && profile.profileDeletionPending !== true && hasProfileImportAuthorization(profile);
}

export function isCandidateProposalRefreshEligible(profile, userId) {
  return canRefreshProfile(profile, userId);
}

function sameProposalSchedule(current, observed) {
  if (Object.is(current, observed)) return true;
  const currentMillis = current instanceof Date ? current.getTime() : current?.toMillis?.();
  const observedMillis = observed instanceof Date ? observed.getTime() : observed?.toMillis?.();
  if (Number.isSafeInteger(currentMillis) && currentMillis === observedMillis) return true;
  return isDeepStrictEqual(current, observed);
}

export async function retireIneligibleCandidateProposalRefresh({
  db, userId, scheduledAt, now = Date.now, force = false,
}) {
  const ref = db.collection('user_cv_profiles').doc(userId);
  return db.runTransaction(async tx => {
    const profile = (await tx.get(ref)).data();
    const refresh = profile?.proposalRefresh;
    if (!sameProposalSchedule(refresh?.scheduledAt, scheduledAt)
      || !['pending', 'working', 'deferred'].includes(refresh.status)
      || (refresh.status === 'working' && refresh.leaseUntil > now())
      || (refresh.status === 'deferred' && refresh.retryAfter > now())) return false;
    if (!force && canRefreshProfile(profile, userId)) return false;
    const proposalRefresh = {
      attempts: Number.isSafeInteger(refresh.attempts) ? refresh.attempts : 0,
      status: 'failed',
    };
    if (refresh.scheduledAt !== undefined) proposalRefresh.scheduledAt = refresh.scheduledAt;
    tx.update(ref, { proposalRefresh });
    return true;
  });
}

export async function queueCandidateApplicationProposals({ db, scheduledAt, now = Date.now }) {
  if (!Number.isSafeInteger(scheduledAt)) throw new Error('candidate_proposal_invalid_schedule');
  const profiles = await db.collection('user_cv_profiles')
    .where('applicationImportAuthorization.version', '==', PROFILE_APPLICATION_IMPORT_VERSION).get();
  const stats = { queued: 0, failed: 0 };
  const pending = profiles.docs.values();
  const enqueue = async () => {
    for (const snapshot of pending) {
      try {
        const queued = await db.runTransaction(async tx => {
          const profile = (await tx.get(snapshot.ref)).data();
          if (!canRefreshProfile(profile, snapshot.id)) return false;
          const current = profile.proposalRefresh;
          if ((Number.isSafeInteger(current?.scheduledAt) && current.scheduledAt >= scheduledAt)
            || (current?.status === 'working' && current.leaseUntil > now())) return false;

          tx.update(snapshot.ref, { proposalRefresh: { scheduledAt, attempts: 0, status: 'pending' } });
          return true;
        });
        if (queued) stats.queued += 1;
      } catch {
        stats.failed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: 12 }, enqueue));
  return stats;
}

export async function runCandidateApplicationProposal({
  db, userId, scheduledAt, fetchIndex = fetchConciergeJobIndex, loadJobIndex = null,
  select = selectCandidateApplicationProposal, deliver = async () => false, now = Date.now,
  signal = AbortSignal.timeout((CANDIDATE_PROPOSAL_WORKER_SECONDS - 60) * 1000),
}) {
  const ref = db.collection('user_cv_profiles').doc(userId);
  const leaseId = randomUUID();
  const ownsLease = profile => profile?.proposalRefresh?.scheduledAt === scheduledAt
    && profile.proposalRefresh.leaseId === leaseId;
  const claim = await db.runTransaction(async tx => {
    const profile = (await tx.get(ref)).data();
    const request = profile?.proposalRefresh;
    if (!canRefreshProfile(profile, userId) || request?.scheduledAt !== scheduledAt
      || request.status === 'done' || request.status === 'failed') return 'stale';
    if (request.status === 'deferred' && request.retryAfter > now()) return 'deferred';
    if (request.status === 'working' && request.leaseUntil > now()) return 'busy';
    if (request.attempts >= MAX_REFRESH_ATTEMPTS) {
      tx.update(ref, { proposalRefresh: { scheduledAt, attempts: request.attempts, status: 'failed' } });
      return 'failed';
    }
    const attempts = request.attempts + 1;
    tx.update(ref, { proposalRefresh: {
      scheduledAt, attempts, status: 'working', leaseId, leaseUntil: now() + WORKER_LEASE_MS,
    } });
    return attempts;
  });
  // Firestore can redeliver an event while the previous invocation is still
  // running. Retry until that invocation finishes or its lease expires.
  if (claim === 'busy') throw new Error('candidate_proposal_worker_busy');
  if (claim === 'deferred') return { status: 'deferred', proposed: false, emailed: false };
  if (typeof claim !== 'number') return { status: claim, proposed: false, emailed: false };
  const attempt = claim;

  try {
    const snapshot = await ref.get();
    const profileRecord = snapshot.data();
    if (!canRefreshProfile(profileRecord, userId) || !ownsLease(profileRecord)) {
      return { status: 'stale', proposed: false, emailed: false };
    }
    const [history, jobs] = await Promise.all([
      collectCandidateApplicationHistory({ db, userId }),
      typeof loadJobIndex === 'function'
        ? loadJobIndex()
        : fetchIndex(undefined, signal).then(createCandidateProposalJobIndexSnapshot),
    ]);
    const { proposal, scan } = await select({
      db, userId, profileRecord, jobs, jobsNormalized: true, nowMs: now(), signal, ...history,
    });
    const selected = await db.runTransaction(async tx => {
      const current = await tx.get(ref);
      const profile = current.data();
      if (!canRefreshProfile(profile, userId) || !ownsLease(profile)) return undefined;
      // Candidate edits, a decline or removal of the CV invalidate the
      // eligibility evidence that was read before the external checks.
      if (current.updateTime?.toMillis() !== snapshot.updateTime?.toMillis()) {
        throw new Error('candidate_proposal_profile_changed');
      }
      const previous = profile.currentApplicationProposal;
      const reuseId = previous?.jobId === proposal?.jobId && previous?.jobUrl === proposal?.jobUrl;
      const updated = proposal ? { ...proposal, proposalId: (reuseId && previous.proposalId) || randomUUID() } : null;
      tx.update(ref, { currentApplicationProposal: updated, applicationProposalScan: scan });
      return updated;
    });
    if (selected === undefined) return { status: 'stale', proposed: false, emailed: false };
    const emailed = Boolean(selected && profileRecord.proposalEmail?.enabled === true
      && await deliver({ userId, proposal: selected, scheduledAt }));
    await db.runTransaction(async tx => {
      if (ownsLease((await tx.get(ref)).data())) {
        tx.update(ref, { proposalRefresh: { scheduledAt, attempts: attempt, status: 'done' } });
      }
    });
    return { status: 'done', proposed: Boolean(selected), emailed };
  } catch (error) {
    const isAbortError = error === signal?.reason || error?.name === 'AbortError' || error?.name === 'TimeoutError';
    const budgetAborted = signal?.aborted === true && isAbortError;
    // A scheduler deadline is a deferral, not a failed profile attempt.
    const status = budgetAborted ? 'deferred' : attempt < MAX_REFRESH_ATTEMPTS ? 'pending' : 'failed';
    const attempts = budgetAborted ? attempt - 1 : attempt;
    const released = await db.runTransaction(async tx => {
      if (!ownsLease((await tx.get(ref)).data())) return false;
      tx.update(ref, { proposalRefresh: {
        scheduledAt, attempts, status,
        ...(budgetAborted ? { retryAfter: now() + CANDIDATE_PROPOSAL_REFRESH_DEFERRED_RETRY_MS } : {}),
      } });
      return true;
    });
    if (released && budgetAborted) return { status: 'deferred', proposed: false, emailed: false };
    if (released && status === 'pending') throw error;
    return { status: released ? 'failed' : 'stale', proposed: false, emailed: false };
  }
}

function profileProposal(profile, id) {
  return profile?.currentApplicationProposal?.proposalId === id
    ? profile.currentApplicationProposal : profile?.emailedApplicationProposals?.[id];
}

export async function declineCandidateApplicationProposal({ db, userId, proposalId, nowMs = Date.now() }) {
  if (!userId || !isCandidateProposalId(proposalId)) return { declined: false };
  const ref = db.collection('user_cv_profiles').doc(userId);
  return db.runTransaction(async tx => {
    const profile = (await tx.get(ref)).data();
    if (profile?.userId !== userId || !hasProfileImportAuthorization(profile)) return { declined: false };
    if (profile.declinedApplicationProposals?.[proposalId]) return { declined: true };
    const proposal = profileProposal(profile, proposalId);
    if (proposal?.proposalId !== proposalId) return { declined: false };
    const { jobId, jobUrl, rankingFeatures } = proposal;
    tx.update(ref, {
      [`declinedApplicationProposals.${proposalId}`]: {
        jobId, jobUrl, rankingFeatures: rankingFeatures ?? null, status: 'declined', declinedAt: nowMs,
      },
      ...(profile.currentApplicationProposal?.proposalId === proposalId ? { currentApplicationProposal: null } : {}),
    });
    return { declined: true };
  });
}

export async function resolveCandidateProposalCheckout({
  db, userId, proposalId, nowMs = Date.now(), fetchImpl = fetch,
}) {
  if (!isCandidateProposalId(proposalId)) return null;
  const profile = (await db.collection('user_cv_profiles').doc(userId).get()).data();
  const proposal = profileProposal(profile, proposalId);
  if (!canRefreshProfile(profile, userId) || proposal?.proposalId !== proposalId
    || profile.declinedApplicationProposals?.[proposalId] || !jobIdentityUrl(proposal.jobUrl)) return null;

  // Detail files outlive archived jobs. Require both current membership and
  // the exact public job detail rather than parsing the full ranking corpus.
  const activeIds = await fetchActiveJobIdIndex(JOB_ACTIVE_IDS_URL, { fetchImpl, nowMs });
  if (!activeIds) throw new Error('candidate_proposal_active_index_unavailable');
  if (!activeIds.has(proposal.jobId)) return null;
  const job = await readAssistedPublicJob({ jobId: proposal.jobId, jobUrl: proposal.jobUrl, fetchImpl });
  if (!job || explicitlyClosedJob(job, nowMs)
    || (job.validThroughSource !== 'source' && explicitlyClosedJob(proposal, nowMs))) return null;

  const { orders, previousFeedback } = await collectCandidateApplicationHistory({ db, userId });
  const { excludes } = candidateApplicationFeedback(orders, [
    ...previousFeedback, ...Object.values(profile.declinedApplicationProposals || {}),
  ]);
  if (excludes({ id: proposal.jobId }, proposal.jobUrl)) return null;
  return {
    id: proposal.jobId,
    url: proposal.jobUrl,
    title: job.titleByLocale?.it || proposal.title,
    company: job.company || proposal.company,
    companyKey: job.companyKey || proposal.companyKey || '',
    location: job.addressLocality || proposal.location,
  };
}
