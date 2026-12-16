#!/usr/bin/env node
/**
 * Dedicated swenex - swiss energy exchange Ltd crawler runner.
 *
 * Uses the standard crawler template with the swenex - swiss energy exchange Ltd parser.
 * All fetch/parse logic lives in ./lib/swenex-swiss-energy-exchange-ltd-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllSwenexSwissEnergyExchangeLtdJobs,
  isSwenexSwissEnergyExchangeLtdJob,
  isTrustedDomain,
  SWENEX_SWISS_ENERGY_EXCHANGE_LTD_KEY,
  SWENEX_SWISS_ENERGY_EXCHANGE_LTD_COMPANY_NAME,
} from './lib/swenex-swiss-energy-exchange-ltd-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: SWENEX_SWISS_ENERGY_EXCHANGE_LTD_KEY,
  companyLabel: SWENEX_SWISS_ENERGY_EXCHANGE_LTD_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllSwenexSwissEnergyExchangeLtdJobs,
  isCompanyJob: isSwenexSwissEnergyExchangeLtdJob,
  isTrustedDomain,
  defaultSourceLang: 'en',
}).catch((err) => {
  console.error(`❌ swenex - swiss energy exchange Ltd crawler failed: ${err?.message || err}`);
  process.exit(1);
});
