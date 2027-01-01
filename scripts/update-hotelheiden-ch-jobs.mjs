#!/usr/bin/env node
/**
 * Dedicated Bar Acht crawler runner.
 *
 * Uses the standard crawler template with the Bar Acht parser.
 * All fetch/parse logic lives in ./lib/hotelheiden-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllHotelheidenChJobs,
  isHotelheidenChJob,
  isTrustedDomain,
  HOTELHEIDEN_CH_KEY,
  HOTELHEIDEN_CH_COMPANY_NAME,
} from './lib/hotelheiden-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: HOTELHEIDEN_CH_KEY,
  companyLabel: HOTELHEIDEN_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllHotelheidenChJobs,
  isCompanyJob: isHotelheidenChJob,
  isTrustedDomain,
  defaultSourceLang: 'en',
}).catch((err) => {
  console.error(`❌ Bar Acht crawler failed: ${err?.message || err}`);
  process.exit(1);
});
