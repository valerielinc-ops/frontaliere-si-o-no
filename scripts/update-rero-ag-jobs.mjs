#!/usr/bin/env node
/**
 * Dedicated RERO AG crawler runner.
 *
 * Uses the standard crawler template with the RERO AG parser.
 * All fetch/parse logic lives in ./lib/rero-ag-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllReroAgJobs,
  isReroAgJob,
  isTrustedDomain,
  RERO_AG_KEY,
  RERO_AG_COMPANY_NAME,
} from './lib/rero-ag-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: RERO_AG_KEY,
  companyLabel: RERO_AG_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllReroAgJobs,
  isCompanyJob: isReroAgJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ RERO AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
