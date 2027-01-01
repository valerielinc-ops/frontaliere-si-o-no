#!/usr/bin/env node
/**
 * Dedicated averecura crawler runner.
 *
 * Uses the standard crawler template with the averecura parser.
 * All fetch/parse logic lives in ./lib/averecura-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllAverecuraJobs,
  isAverecuraJob,
  isTrustedDomain,
  AVERECURA_KEY,
  AVERECURA_COMPANY_NAME,
} from './lib/averecura-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: AVERECURA_KEY,
  companyLabel: AVERECURA_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllAverecuraJobs,
  isCompanyJob: isAverecuraJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
  preserveExistingOnIncompleteDetail: true,
}).catch((err) => {
  console.error(`❌ averecura crawler failed: ${err?.message || err}`);
  process.exit(1);
});
