#!/usr/bin/env node
/**
 * Dedicated L-Agence SA crawler runner.
 *
 * Uses the standard crawler template with the L-Agence SA parser.
 * All fetch/parse logic lives in ./lib/l-agence-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllLAgenceChJobs,
  isLAgenceChJob,
  isTrustedDomain,
  L_AGENCE_CH_KEY,
  L_AGENCE_CH_COMPANY_NAME,
} from './lib/l-agence-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: L_AGENCE_CH_KEY,
  companyLabel: L_AGENCE_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllLAgenceChJobs,
  isCompanyJob: isLAgenceChJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ L-Agence SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
