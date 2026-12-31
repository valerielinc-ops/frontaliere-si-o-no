#!/usr/bin/env node
/**
 * Dedicated Arizona Pool AG crawler runner.
 *
 * Uses the standard crawler template with the Arizona Pool AG parser.
 * All fetch/parse logic lives in ./lib/arizonapool-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllArizonapoolChJobs,
  isArizonapoolChJob,
  isTrustedDomain,
  ARIZONAPOOL_CH_KEY,
  ARIZONAPOOL_CH_COMPANY_NAME,
} from './lib/arizonapool-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: ARIZONAPOOL_CH_KEY,
  companyLabel: ARIZONAPOOL_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllArizonapoolChJobs,
  isCompanyJob: isArizonapoolChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Arizona Pool AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
