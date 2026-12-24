#!/usr/bin/env node
/**
 * Dedicated Chrampfcheibe Dommen Nadig AG crawler runner.
 *
 * Uses the standard crawler template with the Chrampfcheibe Dommen Nadig AG parser.
 * All fetch/parse logic lives in ./lib/chrampfcheibe-ch-2-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllChrampfcheibeCh2Jobs,
  isChrampfcheibeCh2Job,
  isTrustedDomain,
  CHRAMPFCHEIBE_CH_2_KEY,
  CHRAMPFCHEIBE_CH_2_COMPANY_NAME,
} from './lib/chrampfcheibe-ch-2-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: CHRAMPFCHEIBE_CH_2_KEY,
  companyLabel: CHRAMPFCHEIBE_CH_2_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllChrampfcheibeCh2Jobs,
  isCompanyJob: isChrampfcheibeCh2Job,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Chrampfcheibe Dommen Nadig AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
