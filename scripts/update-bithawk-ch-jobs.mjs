#!/usr/bin/env node
/**
 * Dedicated BitHawk AG crawler runner.
 *
 * Uses the standard crawler template with the BitHawk AG parser.
 * All fetch/parse logic lives in ./lib/bithawk-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllBithawkChJobs,
  isBithawkChJob,
  isTrustedDomain,
  BITHAWK_CH_KEY,
  BITHAWK_CH_COMPANY_NAME,
} from './lib/bithawk-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: BITHAWK_CH_KEY,
  companyLabel: BITHAWK_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllBithawkChJobs,
  isCompanyJob: isBithawkChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ BitHawk AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
