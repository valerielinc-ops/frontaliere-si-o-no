#!/usr/bin/env node
/**
 * Dedicated Sigma Suisse SA crawler runner.
 *
 * Uses the standard crawler template with the Sigma Suisse SA parser.
 * All fetch/parse logic lives in ./lib/sigma-tech-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllSigmaTechJobs,
  isSigmaTechJob,
  isTrustedDomain,
  SIGMA_TECH_KEY,
  SIGMA_TECH_COMPANY_NAME,
} from './lib/sigma-tech-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: SIGMA_TECH_KEY,
  companyLabel: SIGMA_TECH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllSigmaTechJobs,
  isCompanyJob: isSigmaTechJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ Sigma Suisse SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
