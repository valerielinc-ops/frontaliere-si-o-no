#!/usr/bin/env node
/**
 * Dedicated Kobot Personal GmbH crawler runner.
 *
 * Uses the standard crawler template with the Kobot Personal GmbH parser.
 * All fetch/parse logic lives in ./lib/kobot-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllKobotChJobs,
  isKobotChJob,
  isTrustedDomain,
  KOBOT_CH_KEY,
  KOBOT_CH_COMPANY_NAME,
} from './lib/kobot-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: KOBOT_CH_KEY,
  companyLabel: KOBOT_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllKobotChJobs,
  isCompanyJob: isKobotChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Kobot Personal GmbH crawler failed: ${err?.message || err}`);
  process.exit(1);
});
