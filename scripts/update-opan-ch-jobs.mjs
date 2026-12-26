#!/usr/bin/env node
/**
 * Dedicated OPAN concept SA crawler runner.
 *
 * Uses the standard crawler template with the OPAN concept SA parser.
 * All fetch/parse logic lives in ./lib/opan-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllOpanChJobs,
  isOpanChJob,
  isTrustedDomain,
  OPAN_CH_KEY,
  OPAN_CH_COMPANY_NAME,
} from './lib/opan-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: OPAN_CH_KEY,
  companyLabel: OPAN_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllOpanChJobs,
  isCompanyJob: isOpanChJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ OPAN concept SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
