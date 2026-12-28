#!/usr/bin/env node
/**
 * Dedicated Stellenprofis Zürich AG crawler runner.
 *
 * Uses the standard crawler template with the Stellenprofis Zürich AG parser.
 * All fetch/parse logic lives in ./lib/stellen-profis-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllStellenProfisChJobs,
  isStellenProfisChJob,
  isTrustedDomain,
  STELLEN_PROFIS_CH_KEY,
  STELLEN_PROFIS_CH_COMPANY_NAME,
} from './lib/stellen-profis-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: STELLEN_PROFIS_CH_KEY,
  companyLabel: STELLEN_PROFIS_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllStellenProfisChJobs,
  isCompanyJob: isStellenProfisChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Stellenprofis Zürich AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
