#!/usr/bin/env node
/**
 * Dedicated Work4You AG crawler runner.
 *
 * Uses the standard crawler template with the Work4You AG parser.
 * All fetch/parse logic lives in ./lib/work4youag-ch-work4youag-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllWork4youagChWork4youagChJobs,
  isWork4youagChWork4youagChJob,
  isTrustedDomain,
  WORK4YOUAG_CH_WORK4YOUAG_CH_KEY,
  WORK4YOUAG_CH_WORK4YOUAG_CH_COMPANY_NAME,
} from './lib/work4youag-ch-work4youag-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: WORK4YOUAG_CH_WORK4YOUAG_CH_KEY,
  companyLabel: WORK4YOUAG_CH_WORK4YOUAG_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllWork4youagChWork4youagChJobs,
  isCompanyJob: isWork4youagChWork4youagChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Work4You AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
