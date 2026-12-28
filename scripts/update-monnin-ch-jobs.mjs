#!/usr/bin/env node
/**
 * Dedicated MONNIN SA crawler runner.
 *
 * Uses the standard crawler template with the MONNIN SA parser.
 * All fetch/parse logic lives in ./lib/monnin-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllMonninChJobs,
  isMonninChJob,
  isTrustedDomain,
  MONNIN_CH_KEY,
  MONNIN_CH_COMPANY_NAME,
} from './lib/monnin-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: MONNIN_CH_KEY,
  companyLabel: MONNIN_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllMonninChJobs,
  isCompanyJob: isMonninChJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ MONNIN SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
