#!/usr/bin/env node
/**
 * Dedicated ViCOLLECTIVE AG crawler runner.
 *
 * Uses the standard crawler template with the ViCOLLECTIVE AG parser.
 * All fetch/parse logic lives in ./lib/vicollective-ag-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllVicollectiveAgJobs,
  isVicollectiveAgJob,
  isTrustedDomain,
  VICOLLECTIVE_AG_KEY,
  VICOLLECTIVE_AG_COMPANY_NAME,
} from './lib/vicollective-ag-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: VICOLLECTIVE_AG_KEY,
  companyLabel: VICOLLECTIVE_AG_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllVicollectiveAgJobs,
  isCompanyJob: isVicollectiveAgJob,
  isTrustedDomain,
  defaultSourceLang: 'en',
}).catch((err) => {
  console.error(`❌ ViCOLLECTIVE AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
