#!/usr/bin/env node
/**
 * Dedicated Gemeindeverwaltung, Politische Gemeinde Wattwil crawler runner.
 *
 * Uses the standard crawler template with the Gemeindeverwaltung, Politische Gemeinde Wattwil parser.
 * All fetch/parse logic lives in ./lib/wattwil-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllWattwilChJobs,
  isWattwilChJob,
  isTrustedDomain,
  WATTWIL_CH_KEY,
  WATTWIL_CH_COMPANY_NAME,
} from './lib/wattwil-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: WATTWIL_CH_KEY,
  companyLabel: WATTWIL_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllWattwilChJobs,
  isCompanyJob: isWattwilChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Gemeindeverwaltung, Politische Gemeinde Wattwil crawler failed: ${err?.message || err}`);
  process.exit(1);
});
