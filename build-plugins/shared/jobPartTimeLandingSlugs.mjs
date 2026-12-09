import cantonSlugFile from '../../data/canton-url-slugs.json' with { type: 'json' };
import municipalitiesFile from '../../data/canton-municipalities.json' with { type: 'json' };
import { createJobPartTimeLandingMatcher } from './jobPartTimeLandingSlugsCore.mjs';

export { LEGACY_JOB_PART_TIME_LANDING_SLUGS } from './jobPartTimeLandingSlugsCore.mjs';

export const {
  getJobPartTimeLandingSlug,
  isJobPartTimeLandingSlug,
  isJobBoardPartTimeLandingPath,
} = createJobPartTimeLandingMatcher(cantonSlugFile, municipalitiesFile);
