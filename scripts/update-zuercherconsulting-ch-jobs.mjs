#!/usr/bin/env node
/**
 * Dedicated ZÜRCHER Consulting crawler runner.
 *
 * Uses the standard crawler template with the ZÜRCHER Consulting parser.
 * All fetch/parse logic lives in ./lib/zuercherconsulting-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllZuercherconsultingChJobs,
  isZuercherconsultingChJob,
  isTrustedDomain,
  ZUERCHERCONSULTING_CH_KEY,
  ZUERCHERCONSULTING_CH_COMPANY_NAME,
} from './lib/zuercherconsulting-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: ZUERCHERCONSULTING_CH_KEY,
  companyLabel: ZUERCHERCONSULTING_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllZuercherconsultingChJobs,
  isCompanyJob: isZuercherconsultingChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ ZÜRCHER Consulting crawler failed: ${err?.message || err}`);
  process.exit(1);
});
