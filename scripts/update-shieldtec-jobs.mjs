#!/usr/bin/env node
/**
 * Dedicated SHIELDTEC AG crawler runner.
 *
 * Uses the standard crawler template with the SHIELDTEC AG parser.
 * All fetch/parse logic lives in ./lib/shieldtec-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllShieldtecJobs,
  isShieldtecJob,
  isTrustedDomain,
  SHIELDTEC_KEY,
  SHIELDTEC_COMPANY_NAME,
} from './lib/shieldtec-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: SHIELDTEC_KEY,
  companyLabel: SHIELDTEC_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllShieldtecJobs,
  isCompanyJob: isShieldtecJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ SHIELDTEC AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
