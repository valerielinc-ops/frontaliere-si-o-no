#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  AMB_BELLINZONA_EMPLOYER,
  AMB_BELLINZONA_KEY,
  fetchAllAmbBellinzonaJobs,
  isAmbBellinzonaJob,
  isAmbBellinzonaTrustedDomain,
} from './lib/amb-bellinzona-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: AMB_BELLINZONA_KEY,
  companyLabel: AMB_BELLINZONA_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllAmbBellinzonaJobs,
  isCompanyJob: isAmbBellinzonaJob,
  isTrustedDomain: isAmbBellinzonaTrustedDomain,
  defaultSourceLang: 'it',
}).catch((error) => {
  console.error(`❌ AMB crawler failed: ${error?.message || error}`);
  process.exit(1);
});
