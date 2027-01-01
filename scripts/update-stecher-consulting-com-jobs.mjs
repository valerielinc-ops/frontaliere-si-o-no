#!/usr/bin/env node
/**
 * Dedicated Stecher Consulting crawler runner.
 *
 * Uses the standard crawler template with the Stecher Consulting parser.
 * All fetch/parse logic lives in ./lib/stecher-consulting-com-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllStecherConsultingComJobs,
  isStecherConsultingComJob,
  isTrustedDomain,
  STECHER_CONSULTING_COM_KEY,
  STECHER_CONSULTING_COM_COMPANY_NAME,
} from './lib/stecher-consulting-com-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: STECHER_CONSULTING_COM_KEY,
  companyLabel: STECHER_CONSULTING_COM_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllStecherConsultingComJobs,
  isCompanyJob: isStecherConsultingComJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Stecher Consulting crawler failed: ${err?.message || err}`);
  process.exit(1);
});
