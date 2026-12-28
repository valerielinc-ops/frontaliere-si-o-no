#!/usr/bin/env node
/**
 * Dedicated Storz Medical AG crawler runner.
 *
 * Uses the standard crawler template with the Storz Medical AG parser.
 * All fetch/parse logic lives in ./lib/storzmedical-com-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllStorzmedicalComJobs,
  isStorzmedicalComJob,
  isTrustedDomain,
  STORZMEDICAL_COM_KEY,
  STORZMEDICAL_COM_COMPANY_NAME,
} from './lib/storzmedical-com-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: STORZMEDICAL_COM_KEY,
  companyLabel: STORZMEDICAL_COM_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllStorzmedicalComJobs,
  isCompanyJob: isStorzmedicalComJob,
  isTrustedDomain,
  defaultSourceLang: 'it',
}).catch((err) => {
  console.error(`❌ Storz Medical AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
