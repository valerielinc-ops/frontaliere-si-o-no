#!/usr/bin/env node
/**
 * Dedicated VisilabGroup SA crawler runner.
 *
 * Uses the standard crawler template with the VisilabGroup SA parser.
 * All fetch/parse logic lives in ./lib/visilabgroup-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllVisilabgroupChJobs,
  isVisilabgroupChJob,
  isTrustedDomain,
  VISILABGROUP_CH_KEY,
  VISILABGROUP_CH_COMPANY_NAME,
} from './lib/visilabgroup-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: VISILABGROUP_CH_KEY,
  companyLabel: VISILABGROUP_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllVisilabgroupChJobs,
  isCompanyJob: isVisilabgroupChJob,
  isTrustedDomain,
  defaultSourceLang: 'en',
}).catch((err) => {
  console.error(`❌ VisilabGroup SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
