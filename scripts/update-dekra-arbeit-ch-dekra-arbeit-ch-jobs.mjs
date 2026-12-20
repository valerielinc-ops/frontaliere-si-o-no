#!/usr/bin/env node
/**
 * Dedicated DEKRA Arbeit Schweiz AG crawler runner.
 *
 * Uses the standard crawler template with the DEKRA Arbeit Schweiz AG parser.
 * All fetch/parse logic lives in ./lib/dekra-arbeit-ch-dekra-arbeit-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllDekraArbeitChDekraArbeitChJobs,
  isDekraArbeitChDekraArbeitChJob,
  isTrustedDomain,
  DEKRA_ARBEIT_CH_DEKRA_ARBEIT_CH_KEY,
  DEKRA_ARBEIT_CH_DEKRA_ARBEIT_CH_COMPANY_NAME,
} from './lib/dekra-arbeit-ch-dekra-arbeit-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: DEKRA_ARBEIT_CH_DEKRA_ARBEIT_CH_KEY,
  companyLabel: DEKRA_ARBEIT_CH_DEKRA_ARBEIT_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllDekraArbeitChDekraArbeitChJobs,
  isCompanyJob: isDekraArbeitChDekraArbeitChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ DEKRA Arbeit Schweiz AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
