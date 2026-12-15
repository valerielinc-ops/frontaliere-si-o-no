import { createSharedCrawlerFence, slotMessage } from '../../functions/src/crawlerAuthorityFence.js';
import {
  observeCrawlerGeneration, selectBoundArtifact, validateBoundCrawlerRun, validateBoundSentinelRun,
} from '../crawler-generation-observer.mjs';
import {
  CALLER_REPOSITORY, GROUP_IDS, MAX_SENTINEL_BYTES, SITE_REPOSITORY,
  crawlerGenerationSentinelWorkflowIdentity, digestDocument, validateCrawlerGenerationRoster, validateCrawlerGenerationSentinel,
} from './crawler-generation-contract.mjs';
import { createSentinelSetBinding, validateCrawlerGenerationObserverReport } from './crawler-generation-observer-report.mjs';

const workflow = 'orchestrate-crawlers.yml';
const parentPath = '.github/workflows/' + workflow;
const sha256 = /^sha256:[0-9a-f]{64}$/;
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const runId = (value) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sameSource = (value, source) => value.siteCodeCommit === source.siteCodeCommit
  && value.corpusCodeCommit === source.corpusCodeCommit;

function requireProof(value, reason) {
  if (!value) throw new Error(reason);
}

function checkAdmission(admission, claimKey, source) {
  const { parent, sentinel, groupAttempts } = admission ?? {};
  requireProof(admission?.authority === 'cloud' && sameSource(admission, source)
    && runId(parent?.id) && positive(parent.attempt)
    && positive(parent.actorId) && positive(parent.triggeringActorId)
    && runId(sentinel?.id) && positive(sentinel.attempt) && positive(sentinel.artifactId)
    && sha256.test(sentinel.digest ?? '') && sha256.test(admission.evidenceDigest ?? '')
    && sha256.test(admission.rosterDigest ?? '')
    && groupAttempts && Object.keys(groupAttempts).length === GROUP_IDS.length
    && GROUP_IDS.every((group) => Object.hasOwn(groupAttempts, group) && positive(groupAttempts[group])),
  'invalid cloud terminal admission');
  const canonical = slotMessage({
    ...admission, scheduledAt: admission.slotIso,
  });
  requireProof(canonical.slotIso === admission.slotIso && claimKey === workflow + '_' + canonical.slotIso,
    'terminal admission names a different slot');
}

function checkParent(run, admission) {
  const createdAt = Date.parse(run?.created_at);
  requireProof(String(run?.id ?? '') === admission.parent.id && run?.run_attempt === admission.parent.attempt
    && run?.repository?.full_name === SITE_REPOSITORY && run?.head_repository?.full_name === SITE_REPOSITORY
    && run?.actor?.id === admission.parent.actorId && run?.triggering_actor?.id === admission.parent.triggeringActorId
    && (run?.path === parentPath || run?.path === parentPath + '@main')
    && run?.head_branch === 'main' && run?.event === 'workflow_dispatch'
    && run?.head_sha === admission.siteCodeCommit
    && run?.display_title === 'Orchestrate Job Crawlers [cloud-scheduler ' + admission.slotIso + ']'
    && createdAt >= Date.parse(admission.slotIso) && createdAt < admission.expiresAtMs
    && run?.status === 'completed' && run?.conclusion === 'success', 'unproven terminal scheduler parent');
}

function checkFinishedRun(run, attempt) {
  requireProof(run?.run_attempt === attempt && run?.status === 'completed' && run?.conclusion === 'success',
    'terminal run attempt unavailable or changed');
}

/**
 * Local operator adapter. The protected control plane supplies readAdmission and
 * acquireRerunHold. The latter must hold provider rerun ingress for this generation
 * until the returned lease is released, and honor abort during acquisition. Provider
 * callbacks use exact-ID authenticated reads; readArtifact returns the parsed
 * bytes of the supplied provider artifact.
 * No HTTP endpoint, timer, credential discovery or scheduler wiring is created here.
 */
export function createCloudCrawlerTerminalReconciler({
  db, source, readAdmission, acquireRerunHold, readRun, listRunArtifacts, readArtifact, prepareSource,
  roster, now = Date.now, timeoutMs = 90_000,
}) {
  requireProof([readAdmission, acquireRerunHold, readRun, listRunArtifacts, readArtifact, prepareSource]
    .every((callback) => typeof callback === 'function')
    && positive(timeoutMs) && timeoutMs <= 90_000, 'incomplete terminal reconciler configuration');

  async function verify(admission, snapshot, signal) {
    signal.throwIfAborted();
    requireProof(snapshot.authority === 'cloud' && snapshot.epoch === admission.epoch
      && snapshot.slotIso === admission.slotIso && sameSource(snapshot, admission),
    'terminal authority does not match the reserved claim');
    requireProof(validateCrawlerGenerationRoster(roster, GROUP_IDS).valid
      && digestDocument(roster) === admission.rosterDigest, 'unapproved terminal crawler roster');
    const generationToken = admission.parent.id + '-' + admission.parent.attempt;
    const checkParentRun = async () => checkParent(
      await readRun(SITE_REPOSITORY, admission.parent.id, signal), admission,
    );
    const checkSentinelRun = async () => {
      const run = await readRun(CALLER_REPOSITORY, admission.sentinel.id, signal);
      validateBoundSentinelRun(run, generationToken, admission.sentinel.id, admission.corpusCodeCommit);
      checkFinishedRun(run, admission.sentinel.attempt);
    };
    await checkParentRun();
    await checkSentinelRun();
    const binding = crawlerGenerationSentinelWorkflowIdentity(
      generationToken, admission.sentinel.id, admission.corpusCodeCommit,
    );
    const listCorpusArtifacts = (id) => listRunArtifacts(CALLER_REPOSITORY, id, signal);
    const artifact = selectBoundArtifact(await listCorpusArtifacts(binding.runId), binding);
    requireProof(artifact.id === admission.sentinel.artifactId, 'unapproved sentinel artifact');
    const readCorpusArtifact = (item, name, limit) => readArtifact(CALLER_REPOSITORY, item, name, limit, signal);
    const sentinel = await readCorpusArtifact(artifact, 'crawler-generation-sentinel.json', MAX_SENTINEL_BYTES);
    requireProof(validateCrawlerGenerationSentinel(sentinel, GROUP_IDS).valid
      && sentinel.generationToken === generationToken && sentinel.digest === admission.sentinel.digest
      && sameSource(sentinel, admission), 'unapproved terminal sentinel');
    const byRunId = new Map(GROUP_IDS.map((group) => [sentinel.groups[group].runId, group]));
    requireProof(!byRunId.has(null) && !byRunId.has(admission.sentinel.id), 'incomplete or conflicting sentinel members');
    const getRun = async (id) => {
      const group = byRunId.get(id);
      requireProof(group, 'observer requested a run outside the admitted cohort');
      const run = await readRun(CALLER_REPOSITORY, id, signal);
      checkFinishedRun(run, admission.groupAttempts[group]);
      return run;
    };
    const report = await observeCrawlerGeneration({
      sentinels: [sentinel], roster, evaluatedAt: new Date(now()).toISOString(),
      getRun, listRunArtifacts: listCorpusArtifacts, readArtifact: readCorpusArtifact,
      prepareSource: (manifests, boundSentinel) => prepareSource(manifests, boundSentinel, signal),
    });
    requireProof(report.observer.status === 'ready' && report.evidenceDigest === admission.evidenceDigest
      && validateCrawlerGenerationObserverReport(report, {
        ...source, generationToken, sentinelDigest: sentinel.digest, groupIds: GROUP_IDS,
        ...createSentinelSetBinding([sentinel]),
      }).valid, 'observer did not prove the admitted terminal generation');
    // Recheck every attempt after reading the artifacts and source. The operator
    // must also fence provider rerun ingress while making the Firestore transition.
    await checkParentRun();
    await checkSentinelRun();
    for (const [id, group] of byRunId) validateBoundCrawlerRun(await getRun(id), sentinel.groups[group]);
    signal.throwIfAborted();
    return true;
  }

  return async function reconcile(claimKey) {
    requireProof(typeof claimKey === 'string' && claimKey.startsWith(workflow + '_'), 'invalid terminal claim key');
    const controller = new AbortController();
    const acquisition = new AbortController();
    let lease;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('terminal provider read timed out');
        if (!lease) acquisition.abort(error);
        controller.abort(error);
        reject(error);
      }, timeoutMs);
    });
    const { signal } = controller;
    try {
      const admission = structuredClone(await Promise.race([readAdmission(claimKey, signal), deadline]));
      checkAdmission(admission, claimKey, source);
      const acquire = async () => {
        signal.throwIfAborted();
        const granted = await acquireRerunHold(structuredClone(admission), acquisition.signal);
        requireProof(typeof granted?.release === 'function', 'provider reruns are not held');
        if (signal.aborted) {
          await granted.release();
          signal.throwIfAborted();
        }
        return granted;
      };
      lease = await Promise.race([acquire(), deadline]);
      signal.throwIfAborted();
      const fence = createSharedCrawlerFence({
        db, source, now,
        verifyProviderTerminal: ({ snapshot }) => verify(admission, snapshot, signal),
      });
      // Never race the Firestore transaction or release the provider guard
      // early once a commit is in flight. The fence bounds only its reads.
      await fence.finishFromProvider(claimKey, { id: digestDocument(admission) }, { signal });
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (lease) await lease.release();
      else acquisition.abort();
    }
  };
}
