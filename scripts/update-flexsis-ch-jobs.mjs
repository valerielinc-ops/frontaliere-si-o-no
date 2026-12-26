#!/usr/bin/env node
/**
 * Dedicated Flexsis SA crawler runner.
 *
 * Uses the standard crawler template with the Flexsis SA parser.
 * All fetch/parse logic lives in ./lib/flexsis-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllFlexsisChJobs,
  isFlexsisChJob,
  isTrustedDomain,
  FLEXSIS_CH_KEY,
  FLEXSIS_CH_COMPANY_NAME,
} from './lib/flexsis-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: FLEXSIS_CH_KEY,
  companyLabel: FLEXSIS_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllFlexsisChJobs,
  isCompanyJob: isFlexsisChJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ Flexsis SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
