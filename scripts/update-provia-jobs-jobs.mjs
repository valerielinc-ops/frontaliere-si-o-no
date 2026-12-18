#!/usr/bin/env node
/**
 * Dedicated Provia Executive GmbH crawler runner.
 *
 * Uses the standard crawler template with the Provia Executive GmbH parser.
 * All fetch/parse logic lives in ./lib/provia-jobs-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllProviaJobsJobs,
  isProviaJobsJob,
  isTrustedDomain,
  PROVIA_JOBS_KEY,
  PROVIA_JOBS_COMPANY_NAME,
} from './lib/provia-jobs-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: PROVIA_JOBS_KEY,
  companyLabel: PROVIA_JOBS_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllProviaJobsJobs,
  isCompanyJob: isProviaJobsJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Provia Executive GmbH crawler failed: ${err?.message || err}`);
  process.exit(1);
});
