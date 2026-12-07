import { randomUUID } from 'node:crypto';
import { normalizeConciergeJobRecord, preflightExistingCvEligibility } from './applicationConciergeEligibility.js';
import { explicitlyClosedJob, fetchConciergeJobIndex, rankConciergeJobs, rankingFeaturesForJob } from './applicationConciergeMatching.js';
import { APPLICATION_CONCIERGE_SERVICES_COLLECTION } from './applicationConciergeConstants.js';
import { readCandidateProposalCvEvidence } from './candidateCvProfile.js';
import { loadCandidateAnswerEvidence } from './assistedApplicationAnswerEvidence.js';
import { ASSISTED_APPLICATIONS_COLLECTION } from './assistedApplicationConstants.js';
import { hasProfileImportAuthorization, PROFILE_APPLICATION_IMPORT_VERSION } from './candidateProfileApplicationImport.js';

const MAX_ELIGIBILITY_CHECKS_PER_PASS = 12;

function jobIdentityUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.href;
  } catch {
    return '';
  }
}

export function candidateApplicationFeedback(orders, previousFeedback) {
  const chosen = orders.filter(order => order.paymentStatus === 'paid'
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
  db, userId, profileRecord, jobs, orders, previousFeedback = [], nowMs = Date.now(),
  evaluate = preflightExistingCvEligibility, readCv = readCandidateProposalCvEvidence,
}) {
  if (profileRecord?.userId !== userId || !hasProfileImportAuthorization(profileRecord)) return null;
  const evidenceProfile = await readCv({ userId, profileRecord });
  if (!evidenceProfile) return null;
  const profile = { ...evidenceProfile };
  for (const field of ['skills', 'languages', 'experienceSummary', 'previousPositions']) {
    if (!profileRecord.cvFieldDecisions?.[field] && Array.isArray(profileRecord.profile?.[field])) {
      profile[field] = [...new Set([...(profile[field] || []), ...profileRecord.profile[field]])];
    }
  }

  const { feedback, excludes } = candidateApplicationFeedback(orders, [
    ...previousFeedback, ...Object.values(profileRecord.declinedApplicationProposals || {}),
  ]);
  const readAnswers = await loadCandidateAnswerEvidence({ db, profileRecord, userId, nowMs });
  const candidateAnswerEvidence = readAnswers({}, { purpose: 'matching' }).answerEvidence;
  const ranked = rankConciergeJobs({
    jobs: jobs.map(normalizeConciergeJobRecord),
    profile,
    candidateLocation: profile.municipality || '',
    matchSignals: { candidateAnswerEvidence },
    feedback,
    nowMs,
    include: (job, url) => Boolean(job.id && job.title && job.company && jobIdentityUrl(url) && !excludes(job, url)),
  });
  const checked = new Set();
  const checkedIds = new Set();
  for (const { job, url, score, reasons, reasonDetails, evidenceStrength } of ranked) {
    if (!evidenceStrength || !reasons.length) continue;
    const identity = jobIdentityUrl(url);
    if (checked.has(identity) || checkedIds.has(job.id)) continue;
    if (checked.size >= MAX_ELIGIBILITY_CHECKS_PER_PASS) break;
    checked.add(identity);
    checkedIds.add(job.id);
    const result = await evaluate({ db, userId, job: { ...job, url }, usePrivateCv: true, verifiedProfile: evidenceProfile });
    if (result.status !== 'compatible') continue;
    return {
      jobId: job.id,
      jobUrl: url,
      title: job.title,
      company: job.company,
      location: job.location,
      score,
      reasons,
      reasonDetails,
      gaps: result.gaps ?? [],
      validThrough: job.validThrough ?? null,
      validThroughSource: job.validThroughSource ?? null,
      rankingFeatures: rankingFeaturesForJob(job),
      verifiedAt: nowMs,
    };
  }
  return null;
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

export async function refreshCandidateApplicationProposals({ db, nowMs = Date.now(), fetchIndex = fetchConciergeJobIndex, deliver = async () => false }) {
  const profiles = await db.collection('user_cv_profiles')
    .where('applicationImportAuthorization.version', '==', PROFILE_APPLICATION_IMPORT_VERSION).get();
  const stats = { evaluated: 0, proposed: 0, emailed: 0, failed: 0 };
  if (profiles.empty) return stats;
  const jobs = await fetchIndex();
  const pending = profiles.docs.values();
  const worker = async () => {
    for (const snapshot of pending) {
      try {
        const profileRecord = snapshot.data();
        if (!hasProfileImportAuthorization(profileRecord)) continue;
        const userId = snapshot.id;
        const history = await collectCandidateApplicationHistory({ db, userId });
        const proposal = await selectCandidateApplicationProposal({ db, userId, profileRecord, jobs, nowMs, ...history });
        const updated = await db.runTransaction(async tx => {
          const current = await tx.get(snapshot.ref);
          if (!current.exists || current.updateTime?.toMillis() !== snapshot.updateTime?.toMillis()) return false;
          const previous = current.data()?.currentApplicationProposal;
          const proposalId = previous?.jobId === proposal?.jobId && previous?.jobUrl === proposal?.jobUrl
            ? previous?.proposalId : null;
          const selected = proposal ? { ...proposal, proposalId: proposalId || randomUUID() } : null;
          tx.update(snapshot.ref, { currentApplicationProposal: selected });
          return selected;
        });
        stats.evaluated += 1;
        if (updated) {
          stats.proposed += 1;
          if (profileRecord.proposalEmail?.enabled === true && await deliver({ userId, proposal: updated })) stats.emailed += 1;
        }
      } catch {
        stats.failed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return stats;
}


function validProposalId(id) {
  return typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
}

function profileProposal(profile, id) {
  return profile?.currentApplicationProposal?.proposalId === id
    ? profile.currentApplicationProposal : profile?.emailedApplicationProposals?.[id];
}

export async function declineCandidateApplicationProposal({ db, userId, proposalId, nowMs = Date.now() }) {
  if (!userId || !validProposalId(proposalId)) return { declined: false };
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

export async function resolveCandidateProposalCheckout({ db, userId, proposalId, nowMs = Date.now(),
  fetchIndex = fetchConciergeJobIndex }) {
  if (!validProposalId(proposalId)) return null;
  const profile = (await db.collection('user_cv_profiles').doc(userId).get()).data();
  const proposal = profileProposal(profile, proposalId);
  if (profile?.userId !== userId || !hasProfileImportAuthorization(profile) || proposal?.proposalId !== proposalId
    || profile.declinedApplicationProposals?.[proposalId]) return null;
  const jobs = (await fetchIndex()).map(normalizeConciergeJobRecord);
  const { orders, previousFeedback } = await collectCandidateApplicationHistory({ db, userId });
  const { excludes } = candidateApplicationFeedback(orders, [
    ...previousFeedback, ...Object.values(profile.declinedApplicationProposals || {}),
  ]);
  const identity = jobIdentityUrl(proposal.jobUrl);
  if (!identity) return null;
  const candidates = jobs.filter(job => job.id === proposal.jobId && jobIdentityUrl(job.applyUrl || job.url) === identity);
  if (candidates.length !== 1) return null;
  const job = candidates[0];
  if (explicitlyClosedJob(job, nowMs) || excludes(job, proposal.jobUrl)) return null;
  return { ...job, url: proposal.jobUrl };
}
