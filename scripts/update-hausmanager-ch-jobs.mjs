#!/usr/bin/env node
/**
 * Dedicated Paul Hegglin GmbH für Liegenschaftenunterhalt und Hauswartungen crawler runner.
 *
 * Uses the standard crawler template with the Paul Hegglin GmbH für Liegenschaftenunterhalt und Hauswartungen parser.
 * All fetch/parse logic lives in ./lib/hausmanager-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllHausmanagerChJobs,
  isHausmanagerChJob,
  isTrustedDomain,
  HAUSMANAGER_CH_KEY,
  HAUSMANAGER_CH_COMPANY_NAME,
} from './lib/hausmanager-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: HAUSMANAGER_CH_KEY,
  companyLabel: HAUSMANAGER_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllHausmanagerChJobs,
  isCompanyJob: isHausmanagerChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Paul Hegglin GmbH für Liegenschaftenunterhalt und Hauswartungen crawler failed: ${err?.message || err}`);
  process.exit(1);
});
