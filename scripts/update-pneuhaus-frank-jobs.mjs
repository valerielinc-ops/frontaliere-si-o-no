#!/usr/bin/env node
/**
 * Dedicated Pneuhaus Frank crawler runner.
 *
 * Uses the standard crawler template with the Pneuhaus Frank parser.
 * All fetch/parse logic lives in ./lib/pneuhaus-frank-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllPneuhausFrankJobs,
  isPneuhausFrankJob,
  isTrustedDomain,
  PNEUHAUS_FRANK_KEY,
  PNEUHAUS_FRANK_COMPANY_NAME,
} from './lib/pneuhaus-frank-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: PNEUHAUS_FRANK_KEY,
  companyLabel: PNEUHAUS_FRANK_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllPneuhausFrankJobs,
  isCompanyJob: isPneuhausFrankJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Pneuhaus Frank crawler failed: ${err?.message || err}`);
  process.exit(1);
});
