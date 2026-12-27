#!/usr/bin/env node
/**
 * Dedicated Talmatch GmbH crawler runner.
 *
 * Uses the standard crawler template with the Talmatch GmbH parser.
 * All fetch/parse logic lives in ./lib/talmatch-com-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllTalmatchComJobs,
  isTalmatchComJob,
  isTrustedDomain,
  TALMATCH_COM_KEY,
  TALMATCH_COM_COMPANY_NAME,
} from './lib/talmatch-com-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: TALMATCH_COM_KEY,
  companyLabel: TALMATCH_COM_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllTalmatchComJobs,
  isCompanyJob: isTalmatchComJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Talmatch GmbH crawler failed: ${err?.message || err}`);
  process.exit(1);
});
