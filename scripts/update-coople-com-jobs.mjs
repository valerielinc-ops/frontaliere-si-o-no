#!/usr/bin/env node
/**
 * Dedicated Coople AG crawler runner.
 *
 * Uses the standard crawler template with the Coople AG parser.
 * All fetch/parse logic lives in ./lib/coople-com-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllCoopleComJobs,
  isCoopleComJob,
  isTrustedDomain,
  COOPLE_COM_KEY,
  COOPLE_COM_COMPANY_NAME,
} from './lib/coople-com-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: COOPLE_COM_KEY,
  companyLabel: COOPLE_COM_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllCoopleComJobs,
  isCompanyJob: isCoopleComJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Coople AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
