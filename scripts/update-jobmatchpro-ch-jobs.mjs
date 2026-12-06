#!/usr/bin/env node
/**
 * Dedicated JobMatch Pro Sàrl crawler runner.
 *
 * Uses the standard crawler template with the JobMatch Pro Sàrl parser.
 * All fetch/parse logic lives in ./lib/jobmatchpro-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllJobmatchproChJobs,
  isJobmatchproChJob,
  isTrustedDomain,
  JOBMATCHPRO_CH_KEY,
  JOBMATCHPRO_CH_COMPANY_NAME,
} from './lib/jobmatchpro-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: JOBMATCHPRO_CH_KEY,
  companyLabel: JOBMATCHPRO_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllJobmatchproChJobs,
  isCompanyJob: isJobmatchproChJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ JobMatch Pro Sàrl crawler failed: ${err?.message || err}`);
  process.exit(1);
});
