#!/usr/bin/env node
/**
 * Dedicated Infra Haustechnik GmbH crawler runner.
 *
 * Uses the standard crawler template with the Infra Haustechnik GmbH parser.
 * All fetch/parse logic lives in ./lib/infrahaustechnik-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllInfrahaustechnikChJobs,
  isInfrahaustechnikChJob,
  isTrustedDomain,
  INFRAHAUSTECHNIK_CH_KEY,
  INFRAHAUSTECHNIK_CH_COMPANY_NAME,
} from './lib/infrahaustechnik-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: INFRAHAUSTECHNIK_CH_KEY,
  companyLabel: INFRAHAUSTECHNIK_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllInfrahaustechnikChJobs,
  isCompanyJob: isInfrahaustechnikChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Infra Haustechnik GmbH crawler failed: ${err?.message || err}`);
  process.exit(1);
});
