#!/usr/bin/env node
/**
 * Dedicated PflegeLeben AG crawler runner.
 *
 * Uses the standard crawler template with the PflegeLeben AG parser.
 * All fetch/parse logic lives in ./lib/pflegeleben-ch-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllPflegelebenChJobs,
  isPflegelebenChJob,
  isTrustedDomain,
  PFLEGELEBEN_CH_KEY,
  PFLEGELEBEN_CH_COMPANY_NAME,
} from './lib/pflegeleben-ch-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: PFLEGELEBEN_CH_KEY,
  companyLabel: PFLEGELEBEN_CH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllPflegelebenChJobs,
  isCompanyJob: isPflegelebenChJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ PflegeLeben AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
