#!/usr/bin/env node
/**
 * Dedicated IM Sibold GmbH crawler runner.
 *
 * Uses the standard crawler template with the IM Sibold GmbH parser.
 * All fetch/parse logic lives in ./lib/im-sibold-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllImSiboldChJobs,
  isImSiboldChJob,
  isTrustedDomain,
  IM_SIBOLD_CH_KEY,
  IM_SIBOLD_CH_COMPANY_NAME,
} from './lib/im-sibold-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: IM_SIBOLD_CH_KEY,
  companyLabel: IM_SIBOLD_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllImSiboldChJobs,
  isCompanyJob: isImSiboldChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ IM Sibold GmbH crawler failed: ${err?.message || err}`);
  process.exit(1);
});
