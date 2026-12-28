#!/usr/bin/env node
/**
 * Dedicated IMT Information Management Technology AG crawler runner.
 *
 * Uses the standard crawler template with the IMT Information Management Technology AG parser.
 * All fetch/parse logic lives in ./lib/imt-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllImtChJobs,
  isImtChJob,
  isTrustedDomain,
  IMT_CH_KEY,
  IMT_CH_COMPANY_NAME,
} from './lib/imt-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: IMT_CH_KEY,
  companyLabel: IMT_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllImtChJobs,
  isCompanyJob: isImtChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ IMT Information Management Technology AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
