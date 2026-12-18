#!/usr/bin/env node
/**
 * Dedicated formacomm Sàrl crawler runner.
 *
 * Uses the standard crawler template with the formacomm Sàrl parser.
 * All fetch/parse logic lives in ./lib/formacomm-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllFormacommChJobs,
  isFormacommChJob,
  isTrustedDomain,
  FORMACOMM_CH_KEY,
  FORMACOMM_CH_COMPANY_NAME,
} from './lib/formacomm-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: FORMACOMM_CH_KEY,
  companyLabel: FORMACOMM_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllFormacommChJobs,
  isCompanyJob: isFormacommChJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => {
  console.error(`❌ formacomm Sàrl crawler failed: ${err?.message || err}`);
  process.exit(1);
});
