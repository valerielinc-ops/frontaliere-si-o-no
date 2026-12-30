#!/usr/bin/env node
/** Daily reader for public AI-TI20 notices in the Ticino official gazette. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllFoglioUfficialeTiJobs,
  isFoglioUfficialeTiJob,
  isTrustedFoglioUfficialeTiDomain,
  validateFoglioUfficialeTiSnapshot,
  FOGLIO_UFFICIALE_TI_KEY,
  FOGLIO_UFFICIALE_TI_NAME,
} from './lib/foglio-ufficiale-ti-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: FOGLIO_UFFICIALE_TI_KEY,
  companyLabel: FOGLIO_UFFICIALE_TI_NAME,
  root: ROOT,
  fetchJobs: ({ existingJobs }) => fetchAllFoglioUfficialeTiJobs({ root: ROOT, existingJobs }),
  validateAuthoritativeSnapshot: validateFoglioUfficialeTiSnapshot,
  isCompanyJob: isFoglioUfficialeTiJob,
  isTrustedDomain: isTrustedFoglioUfficialeTiDomain,
  defaultSourceLang: 'it',
  // A notice keeps its address when only the wording of its title changes.
  preserveExistingSlugs: true,
}).catch((error) => {
  console.error(`❌ ${FOGLIO_UFFICIALE_TI_NAME} crawler failed: ${error?.message || error}`);
  process.exitCode = 1;
});
