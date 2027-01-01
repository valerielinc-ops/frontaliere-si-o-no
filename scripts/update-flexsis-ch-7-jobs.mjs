#!/usr/bin/env node
/**
 * Dedicated Flexsis SA crawler runner.
 *
 * Uses the standard crawler template with the Flexsis SA parser.
 * All fetch/parse logic lives in ./lib/flexsis-ch-7-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllFlexsisCh7Jobs,
  isFlexsisCh7Job,
  isTrustedDomain,
  FLEXSIS_CH_7_KEY,
  FLEXSIS_CH_7_COMPANY_NAME,
} from './lib/flexsis-ch-7-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: FLEXSIS_CH_7_KEY,
  companyLabel: FLEXSIS_CH_7_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllFlexsisCh7Jobs,
  isCompanyJob: isFlexsisCh7Job,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ Flexsis SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
