#!/usr/bin/env node
/**
 * Dedicated Corealis Consulting AG crawler runner.
 *
 * Uses the standard crawler template with the Corealis Consulting AG parser.
 * All fetch/parse logic lives in ./lib/corealis-consulting-ag-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllCorealisConsultingAgJobs,
  isCorealisConsultingAgJob,
  isTrustedDomain,
  COREALIS_CONSULTING_AG_KEY,
  COREALIS_CONSULTING_AG_COMPANY_NAME,
} from './lib/corealis-consulting-ag-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: COREALIS_CONSULTING_AG_KEY,
  companyLabel: COREALIS_CONSULTING_AG_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllCorealisConsultingAgJobs,
  isCompanyJob: isCorealisConsultingAgJob,
  isTrustedDomain,
  defaultSourceLang: 'en',
}).catch((err) => {
  console.error(`❌ Corealis Consulting AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
