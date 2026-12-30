#!/usr/bin/env node
/**
 * Dedicated Habisreutinger Gebäudehülle GmbH crawler runner.
 *
 * Uses the standard crawler template with the Habisreutinger Gebäudehülle GmbH parser.
 * All fetch/parse logic lives in ./lib/habisreutinger-swiss-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllHabisreutingerSwissJobs,
  isHabisreutingerSwissJob,
  isTrustedDomain,
  HABISREUTINGER_SWISS_KEY,
  HABISREUTINGER_SWISS_COMPANY_NAME,
} from './lib/habisreutinger-swiss-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: HABISREUTINGER_SWISS_KEY,
  companyLabel: HABISREUTINGER_SWISS_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllHabisreutingerSwissJobs,
  isCompanyJob: isHabisreutingerSwissJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Habisreutinger Gebäudehülle GmbH crawler failed: ${err?.message || err}`);
  process.exit(1);
});
