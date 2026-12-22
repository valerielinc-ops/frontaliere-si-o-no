#!/usr/bin/env node
/**
 * Dedicated p3b ag crawler runner.
 *
 * Uses the standard crawler template with the p3b ag parser.
 * All fetch/parse logic lives in ./lib/p3b-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllP3bChJobs,
  isP3bChJob,
  isTrustedDomain,
  P3B_CH_KEY,
  P3B_CH_COMPANY_NAME,
} from './lib/p3b-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: P3B_CH_KEY,
  companyLabel: P3B_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllP3bChJobs,
  isCompanyJob: isP3bChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
  // Openings first published under the agency's city now say "Region Bern" or
  // "Raum Bern": the corrected place must not move their public URL.
  preserveExistingSlugs: true,
}).catch((err) => {
  console.error(`❌ p3b ag crawler failed: ${err?.message || err}`);
  process.exit(1);
});
