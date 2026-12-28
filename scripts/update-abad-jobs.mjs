#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  ABAD_EMPLOYER,
  ABAD_KEY,
  fetchAllAbadJobs,
  isAbadJob,
  isAbadTrustedDomain,
} from './lib/abad-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: ABAD_KEY,
  companyLabel: ABAD_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllAbadJobs,
  isCompanyJob: isAbadJob,
  isTrustedDomain: isAbadTrustedDomain,
  defaultSourceLang: 'it',
}).catch((error) => {
  console.error(`❌ ABAD crawler failed: ${error?.message || error}`);
  process.exit(1);
});
