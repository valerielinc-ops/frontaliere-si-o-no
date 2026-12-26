#!/usr/bin/env node
/**
 * Dedicated OMNIA PEOPLE AG crawler runner.
 *
 * Uses the standard crawler template with the OMNIA PEOPLE AG parser.
 * All fetch/parse logic lives in ./lib/omniapeople-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllOmniapeopleChJobs,
  isOmniapeopleChJob,
  isTrustedDomain,
  OMNIAPEOPLE_CH_KEY,
  OMNIAPEOPLE_CH_COMPANY_NAME,
} from './lib/omniapeople-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: OMNIAPEOPLE_CH_KEY,
  companyLabel: OMNIAPEOPLE_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllOmniapeopleChJobs,
  isCompanyJob: isOmniapeopleChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ OMNIA PEOPLE AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
