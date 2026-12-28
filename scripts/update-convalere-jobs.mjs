#!/usr/bin/env node
/**
 * Dedicated Convalere AG crawler runner.
 *
 * Uses the standard crawler template with the Convalere AG parser.
 * All fetch/parse logic lives in ./lib/convalere-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllConvalereJobs,
  isConvalereJob,
  isTrustedDomain,
  CONVALERE_KEY,
  CONVALERE_COMPANY_NAME,
} from './lib/convalere-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: CONVALERE_KEY,
  companyLabel: CONVALERE_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllConvalereJobs,
  isCompanyJob: isConvalereJob,
  isTrustedDomain,
  defaultSourceLang: 'en',
}).catch((err) => {
  console.error(`❌ Convalere AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
