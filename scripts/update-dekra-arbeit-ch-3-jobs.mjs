#!/usr/bin/env node
/**
 * Dedicated DEKRA Arbeit Schweiz AG crawler runner.
 *
 * Uses the standard crawler template with the DEKRA Arbeit Schweiz AG parser.
 * All fetch/parse logic lives in ./lib/dekra-arbeit-ch-3-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllDekraArbeitCh3Jobs,
  isDekraArbeitCh3Job,
  isTrustedDomain,
  DEKRA_ARBEIT_CH_3_KEY,
  DEKRA_ARBEIT_CH_3_COMPANY_NAME,
} from './lib/dekra-arbeit-ch-3-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: DEKRA_ARBEIT_CH_3_KEY,
  companyLabel: DEKRA_ARBEIT_CH_3_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllDekraArbeitCh3Jobs,
  isCompanyJob: isDekraArbeitCh3Job,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ DEKRA Arbeit Schweiz AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
