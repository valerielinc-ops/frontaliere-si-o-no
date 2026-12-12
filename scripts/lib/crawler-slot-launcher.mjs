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
