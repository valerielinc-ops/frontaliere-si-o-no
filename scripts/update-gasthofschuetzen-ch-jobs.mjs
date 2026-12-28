#!/usr/bin/env node
/**
 * Dedicated Gasthof zum Schützen crawler runner.
 *
 * Uses the standard crawler template with the Gasthof zum Schützen parser.
 * All fetch/parse logic lives in ./lib/gasthofschuetzen-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllGasthofschuetzenChJobs,
  isGasthofschuetzenChJob,
  isTrustedDomain,
  GASTHOFSCHUETZEN_CH_KEY,
  GASTHOFSCHUETZEN_CH_COMPANY_NAME,
} from './lib/gasthofschuetzen-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: GASTHOFSCHUETZEN_CH_KEY,
  companyLabel: GASTHOFSCHUETZEN_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllGasthofschuetzenChJobs,
  isCompanyJob: isGasthofschuetzenChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Gasthof zum Schützen crawler failed: ${err?.message || err}`);
  process.exit(1);
});
