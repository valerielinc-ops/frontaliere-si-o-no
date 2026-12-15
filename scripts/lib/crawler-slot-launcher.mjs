import { GROUP_IDS, validateCrawlerGenerationSentinel } from './crawler-generation-contract.mjs';

/** Adapt the exact wave function to one privately admitted scheduler delivery. */
export function createCrawlerSlotLauncher({ runWave, admittedWave }) {
  return async (message, authorizeLaunch) => {
    const { generationToken, checkpointPath, dispatch, sleep } = await admittedWave(message);
    authorizeLaunch();
    let firstPost = true;
    let refused;
    const post = async (request) => {
      if (firstPost) {
        try {
          authorizeLaunch();
        } catch (error) {
          refused = error;
          throw error;
        }
        firstPost = false;
      }
      return dispatch(request);
    };
    const wait = async (milliseconds) => {
      if (refused) throw refused;
      if (sleep) await sleep(milliseconds);
      else await new Promise((resolve) => setTimeout(resolve, milliseconds));
    };
    const result = await runWave({
      generationToken,
      checkpointPath,
      dispatch: post,
      sleep: wait,
      corpusCodeCommit: message.corpusCodeCommit,
      siteCodeCommit: message.siteCodeCommit,
      shadowReady: true,
      delayMs: 60_000,
      groupIds: GROUP_IDS,
    });
    const valid = validateCrawlerGenerationSentinel(result, GROUP_IDS).valid;
    if (!valid || result.generationToken !== generationToken
        || result.corpusCodeCommit !== message.corpusCodeCommit || result.siteCodeCommit !== message.siteCodeCommit
        || GROUP_IDS.some((group) => !result.groups[group].runId)) {
      throw new Error('Crawler wave did not submit the exact cohort');
    }
    return result;
  };
}

/**
 * Read the station's immutable first-attempt cohort from independent custody.
 * This runs after launch acknowledgement. It does not authorize a transition
 * or substitute for the station's independently verified native sentinel.
 */
export async function readHeldStationCrawlerCohort({ message, admission, readHeldReceipt }) {
  const { groups, generation } = admission ?? {};
  if (!groups || Object.keys(groups).length !== GROUP_IDS.length
    || !GROUP_IDS.every((group) => Object.hasOwn(groups, group))
    || admission.siteCodeCommit !== message.siteCodeCommit
    || admission.corpusCodeCommit !== message.corpusCodeCommit
    || admission.slotIso !== message.slotIso) throw new Error('Held station cohort does not match the admitted slot');
  const { stationCrawlerJobIdentity } = await import('../check-crawler-generation-token.mjs');
  const { readHeldStationTerminalReceipt } = await import('./crawler-station-terminal-receipt.mjs');
  const runIds = new Set();
  const admitted = GROUP_IDS.map((group) => {
    const { identity, expectedDigest } = groups[group] ?? {};
    const canonical = stationCrawlerJobIdentity({
      CRAWLER_GENERATION_TOKEN: generation,
      CRAWLER_STATION_REPOSITORY_ID: String(identity?.repositoryId ?? ''),
      CRAWLER_STATION_WORKFLOW_REF: identity?.workflow,
      GITHUB_REPOSITORY: identity?.repository,
      GITHUB_RUN_ID: identity?.runId,
      GITHUB_RUN_ATTEMPT: String(identity?.attempt ?? ''),
      GITHUB_EVENT_NAME: identity?.event,
      GITHUB_REF: identity?.ref,
      GITHUB_SHA: admission.corpusCodeCommit,
    }, group, admission.siteCodeCommit);
    if (!identity || Object.keys(identity).length !== Object.keys(canonical).length
      || !Object.entries(canonical).every(([key, value]) => Object.hasOwn(identity, key) && identity[key] === value)
      || runIds.has(canonical.runId)) throw new Error('Unproven or duplicate station terminal group');
    runIds.add(canonical.runId);
    return { group, identity: canonical, expectedDigest };
  });
  const receipts = {};
  for (const { group, identity, expectedDigest } of admitted) {
    receipts[group] = await readHeldStationTerminalReceipt({ identity, expectedDigest, readHeldReceipt });
  }
  return receipts;
}
