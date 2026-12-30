#!/usr/bin/env node
/**
 * Dedicated moreno-placements.ch crawler runner.
 *
 * Uses the standard crawler template with the moreno-placements.ch parser.
 * All fetch/parse logic lives in ./lib/moreno-placements-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllMorenoPlacementsChJobs,
  isMorenoPlacementsChJob,
  isTrustedDomain,
  MORENO_PLACEMENTS_CH_KEY,
  MORENO_PLACEMENTS_CH_COMPANY_NAME,
} from './lib/moreno-placements-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: MORENO_PLACEMENTS_CH_KEY,
  companyLabel: MORENO_PLACEMENTS_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllMorenoPlacementsChJobs,
  isCompanyJob: isMorenoPlacementsChJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ moreno-placements.ch crawler failed: ${err?.message || err}`);
  process.exit(1);
});
