#!/usr/bin/env node
/**
 * Dedicated 4B AG crawler runner.
 *
 * Uses the standard crawler template with the 4B AG parser.
 * All fetch/parse logic lives in ./lib/4-b-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllC4BChJobs,
  isC4BChJob,
  isTrustedDomain,
  FOUR_B_CH_KEY,
  FOUR_B_CH_COMPANY_NAME,
} from './lib/4-b-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: FOUR_B_CH_KEY,
  companyLabel: FOUR_B_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllC4BChJobs,
  isCompanyJob: isC4BChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ 4B AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
