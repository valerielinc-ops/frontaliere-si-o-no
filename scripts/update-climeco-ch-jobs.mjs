#!/usr/bin/env node
/**
 * Dedicated Climeco AG crawler runner.
 *
 * Uses the standard crawler template with the Climeco AG parser.
 * All fetch/parse logic lives in ./lib/climeco-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllClimecoChJobs,
  isClimecoChJob,
  isTrustedDomain,
  CLIMECO_CH_KEY,
  CLIMECO_CH_COMPANY_NAME,
} from './lib/climeco-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: CLIMECO_CH_KEY,
  companyLabel: CLIMECO_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllClimecoChJobs,
  isCompanyJob: isClimecoChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Climeco AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
