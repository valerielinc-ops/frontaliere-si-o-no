#!/usr/bin/env node
/**
 * Dedicated Heitzmann AG crawler runner.
 *
 * Uses the standard crawler template with the Heitzmann AG parser.
 * All fetch/parse logic lives in ./lib/heitzmann-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllHeitzmannChJobs,
  isHeitzmannChJob,
  isTrustedDomain,
  HEITZMANN_CH_KEY,
  HEITZMANN_CH_COMPANY_NAME,
} from './lib/heitzmann-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: HEITZMANN_CH_KEY,
  companyLabel: HEITZMANN_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllHeitzmannChJobs,
  isCompanyJob: isHeitzmannChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Heitzmann AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
