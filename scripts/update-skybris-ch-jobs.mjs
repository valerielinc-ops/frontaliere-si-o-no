#!/usr/bin/env node
/**
 * Dedicated skybris gmbh crawler runner.
 *
 * Uses the standard crawler template with the skybris gmbh parser.
 * All fetch/parse logic lives in ./lib/skybris-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllSkybrisChJobs,
  isSkybrisChJob,
  isTrustedDomain,
  SKYBRIS_CH_KEY,
  SKYBRIS_CH_COMPANY_NAME,
} from './lib/skybris-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: SKYBRIS_CH_KEY,
  companyLabel: SKYBRIS_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllSkybrisChJobs,
  isCompanyJob: isSkybrisChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ skybris gmbh crawler failed: ${err?.message || err}`);
  process.exit(1);
});
