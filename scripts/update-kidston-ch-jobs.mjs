#!/usr/bin/env node
/**
 * Dedicated Kidston People GmbH crawler runner.
 *
 * Uses the standard crawler template with the Kidston People GmbH parser.
 * All fetch/parse logic lives in ./lib/kidston-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllKidstonChJobs,
  isKidstonChJob,
  isTrustedDomain,
  KIDSTON_CH_KEY,
  KIDSTON_CH_COMPANY_NAME,
} from './lib/kidston-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: KIDSTON_CH_KEY,
  companyLabel: KIDSTON_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllKidstonChJobs,
  isCompanyJob: isKidstonChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Kidston People GmbH crawler failed: ${err?.message || err}`);
  process.exit(1);
});
