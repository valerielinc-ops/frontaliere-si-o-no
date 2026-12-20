#!/usr/bin/env node
/**
 * Dedicated H2R SA crawler runner.
 *
 * Uses the standard crawler template with the H2R SA parser.
 * All fetch/parse logic lives in ./lib/h2r-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllH2rChJobs,
  isH2rChJob,
  isTrustedDomain,
  H2R_CH_KEY,
  H2R_CH_COMPANY_NAME,
} from './lib/h2r-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: H2R_CH_KEY,
  companyLabel: H2R_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllH2rChJobs,
  isCompanyJob: isH2rChJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ H2R SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
