#!/usr/bin/env node
/**
 * Dedicated Arlewo AG crawler runner.
 *
 * Uses the standard crawler template with the Arlewo AG parser.
 * All fetch/parse logic lives in ./lib/arlewo-ag-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllArlewoAgJobs,
  isArlewoAgJob,
  isTrustedDomain,
  ARLEWO_AG_KEY,
  ARLEWO_AG_COMPANY_NAME,
} from './lib/arlewo-ag-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: ARLEWO_AG_KEY,
  companyLabel: ARLEWO_AG_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllArlewoAgJobs,
  isCompanyJob: isArlewoAgJob,
  isTrustedDomain,
  defaultSourceLang: 'en',
}).catch((err) => {
  console.error(`❌ Arlewo AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
