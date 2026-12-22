#!/usr/bin/env node
/**
 * Dedicated p4b ag crawler runner.
 *
 * Uses the standard crawler template with the p4b ag parser.
 * All fetch/parse logic lives in ./lib/p4b-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllP4bChJobs,
  isP4bChJob,
  isTrustedDomain,
  P4B_CH_KEY,
  P4B_CH_COMPANY_NAME,
} from './lib/p4b-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: P4B_CH_KEY,
  companyLabel: P4B_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllP4bChJobs,
  isCompanyJob: isP4bChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ p4b ag crawler failed: ${err?.message || err}`);
  process.exit(1);
});
