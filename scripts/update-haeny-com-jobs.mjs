#!/usr/bin/env node
/**
 * Dedicated Häny AG crawler runner.
 *
 * Uses the standard crawler template with the Häny AG parser.
 * All fetch/parse logic lives in ./lib/haeny-com-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllHaenyComJobs,
  isHaenyComJob,
  isTrustedDomain,
  HAENY_COM_KEY,
  HAENY_COM_COMPANY_NAME,
} from './lib/haeny-com-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: HAENY_COM_KEY,
  companyLabel: HAENY_COM_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllHaenyComJobs,
  isCompanyJob: isHaenyComJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Häny AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
