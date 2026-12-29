#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  MERCK_EMPLOYER,
  MERCK_KEY,
  fetchAllMerckJobs,
  isMerckJob,
  isMerckTrustedDomain,
} from './lib/merck-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: MERCK_KEY,
  companyLabel: MERCK_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllMerckJobs,
  isCompanyJob: isMerckJob,
  isTrustedDomain: isMerckTrustedDomain,
  defaultSourceLang: 'en',
}).catch((error) => {
  console.error(`❌ Merck crawler failed: ${error?.message || error}`);
  process.exit(1);
});
