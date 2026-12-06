#!/usr/bin/env node
/**
 * Dedicated Verein Berner Tagesschulen crawler runner.
 *
 * Uses the standard crawler template with the Verein Berner Tagesschulen parser.
 * All fetch/parse logic lives in ./lib/bernertagesschulen-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllBernertagesschulenChJobs,
  isBernertagesschulenChJob,
  isTrustedDomain,
  BERNERTAGESSCHULEN_CH_KEY,
  BERNERTAGESSCHULEN_CH_COMPANY_NAME,
} from './lib/bernertagesschulen-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: BERNERTAGESSCHULEN_CH_KEY,
  companyLabel: BERNERTAGESSCHULEN_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllBernertagesschulenChJobs,
  isCompanyJob: isBernertagesschulenChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Verein Berner Tagesschulen crawler failed: ${err?.message || err}`);
  process.exit(1);
});
