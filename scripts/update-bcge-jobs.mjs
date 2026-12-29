#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  BCGE_EMPLOYER,
  BCGE_KEY,
  fetchAllBcgeJobs,
  isBcgeJob,
  isBcgeTrustedDomain,
} from './lib/bcge-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: BCGE_KEY,
  companyLabel: BCGE_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllBcgeJobs,
  isCompanyJob: isBcgeJob,
  isTrustedDomain: isBcgeTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((error) => {
  console.error(`❌ BCGE crawler failed: ${error?.message || error}`);
  process.exit(1);
});
