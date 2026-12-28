#!/usr/bin/env node
/**
 * Dedicated Pataki GmbH crawler runner.
 *
 * Uses the standard crawler template with the Pataki GmbH parser.
 * All fetch/parse logic lives in ./lib/mein-wab-kurs-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllMeinWabKursChJobs,
  isMeinWabKursChJob,
  isTrustedDomain,
  MEIN_WAB_KURS_CH_KEY,
  MEIN_WAB_KURS_CH_COMPANY_NAME,
} from './lib/mein-wab-kurs-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: MEIN_WAB_KURS_CH_KEY,
  companyLabel: MEIN_WAB_KURS_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllMeinWabKursChJobs,
  isCompanyJob: isMeinWabKursChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Pataki GmbH crawler failed: ${err?.message || err}`);
  process.exit(1);
});
