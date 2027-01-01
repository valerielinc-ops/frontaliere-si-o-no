#!/usr/bin/env node
/**
 * Dedicated Les Elfes Int. SA crawler runner.
 *
 * Uses the standard crawler template with the Les Elfes Int. SA parser.
 * All fetch/parse logic lives in ./lib/leselfes-com-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllLeselfesComJobs,
  isLeselfesComJob,
  isTrustedDomain,
  LESELFES_COM_KEY,
  LESELFES_COM_COMPANY_NAME,
} from './lib/leselfes-com-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: LESELFES_COM_KEY,
  companyLabel: LESELFES_COM_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllLeselfesComJobs,
  isCompanyJob: isLeselfesComJob,
  isTrustedDomain,
  defaultSourceLang: 'it',
}).catch((err) => {
  console.error(`❌ Les Elfes Int. SA crawler failed: ${err?.message || err}`);
  process.exit(1);
});
