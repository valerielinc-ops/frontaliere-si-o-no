#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  SCUDO_EMPLOYER,
  SCUDO_KEY,
  fetchAllScudoJobs,
  isScudoJob,
  isScudoTrustedDomain,
} from './lib/scudo-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: SCUDO_KEY,
  companyLabel: SCUDO_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllScudoJobs,
  isCompanyJob: isScudoJob,
  isTrustedDomain: isScudoTrustedDomain,
  defaultSourceLang: 'it',
}).catch((error) => {
  console.error(`❌ SCuDo crawler failed: ${error?.message || error}`);
  process.exit(1);
});
