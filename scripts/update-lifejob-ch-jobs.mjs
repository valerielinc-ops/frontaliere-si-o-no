#!/usr/bin/env node
/**
 * Dedicated Lifejob AG crawler runner.
 *
 * Uses the standard crawler template with the Lifejob AG parser.
 * All fetch/parse logic lives in ./lib/lifejob-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllLifejobChJobs,
  isLifejobChJob,
  isTrustedDomain,
  LIFEJOB_CH_KEY,
  LIFEJOB_CH_COMPANY_NAME,
} from './lib/lifejob-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: LIFEJOB_CH_KEY,
  companyLabel: LIFEJOB_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllLifejobChJobs,
  isCompanyJob: isLifejobChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Lifejob AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
